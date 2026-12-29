import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { err, ok } from "../domain/result";
import type { EntityId, IsoTimestamp, MediaMimeType } from "../domain/types";
import {
  type BlueprintMediaStore,
  cleanupOrphanedMedia,
  IndexedDbBlueprintMediaStore,
  InMemoryBlueprintMediaStore,
} from "./blueprintMediaStore";
import {
  CASAOPS_DB_VERSION,
  IndexedDbStorageAdapter,
  STORE_MEDIA,
} from "./indexedDbStorageAdapter";

const FIXED_TIME: IsoTimestamp = "2026-07-01T12:00:00.000Z";

async function sha256OfBytes(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function makeSyntheticPngBytes(seed: number): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(16);
  const bytes = new Uint8Array(buffer);
  // Minimal synthetic byte sequence starting with PNG signature bytes
  bytes.set([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    seed,
    seed + 1,
    seed + 2,
    seed + 3,
    1,
    2,
    3,
    4,
  ]);
  return bytes;
}

async function readBlobAsBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read Blob"));
    reader.readAsArrayBuffer(blob);
  });
}

function createNamedError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

function runContractSuite(
  name: string,
  factory: (clock?: () => IsoTimestamp) => BlueprintMediaStore,
): void {
  describe(`${name} (BlueprintMediaStore contract)`, () => {
    it("AC-14: round-trips put, get, has, listIds, and delete with exact Blob bytes", async () => {
      const store = factory(() => FIXED_TIME);
      const bytesA = makeSyntheticPngBytes(10);
      const shaA = await sha256OfBytes(bytesA);
      const bytesB = makeSyntheticPngBytes(20);
      const shaB = await sha256OfBytes(bytesB);

      expect(await store.listIds()).toEqual(ok([]));
      expect(await store.has("media-b")).toEqual(ok(false));
      expect(await store.get("media-b")).toEqual(ok(null));

      const putB = await store.put(
        { id: "media-b", sha256: shaB, mime: "image/webp" },
        new Blob([bytesB], { type: "image/webp" }),
      );
      expect(putB.ok).toBe(true);
      if (putB.ok) {
        expect(putB.value.id).toBe("media-b");
        expect(putB.value.sha256).toBe(shaB);
        expect(putB.value.mime).toBe("image/webp");
        expect(putB.value.byte_size).toBe(bytesB.byteLength);
        expect(putB.value.stored_at).toBe(FIXED_TIME);
      }

      const putA = await store.put(
        { id: "media-a", sha256: shaA, mime: "image/png" },
        new Blob([bytesA], { type: "image/png" }),
      );
      expect(putA.ok).toBe(true);

      expect(await store.has("media-a")).toEqual(ok(true));
      expect(await store.has("media-b")).toEqual(ok(true));
      expect(await store.listIds()).toEqual(ok(["media-a", "media-b"]));

      const gotA = await store.get("media-a");
      expect(gotA.ok).toBe(true);
      if (gotA.ok && gotA.value !== null) {
        expect(gotA.value.id).toBe("media-a");
        expect(gotA.value.sha256).toBe(shaA);
        expect(gotA.value.mime).toBe("image/png");
        expect(gotA.value.byte_size).toBe(bytesA.byteLength);
        expect(gotA.value.stored_at).toBe(FIXED_TIME);
        const storedBytes = await readBlobAsBytes(gotA.value.blob);
        expect(Array.from(storedBytes)).toEqual(Array.from(bytesA));
      }

      expect(await store.delete("media-a")).toEqual(ok(undefined));
      // Deleting a non-existent ID is idempotent
      expect(await store.delete("media-a")).toEqual(ok(undefined));
      expect(await store.has("media-a")).toEqual(ok(false));
      expect(await store.get("media-a")).toEqual(ok(null));
      expect(await store.listIds()).toEqual(ok(["media-b"]));

      store.close();
    });

    it("AC-14: rejects HASH_MISMATCH without writing or clobbering existing data", async () => {
      const store = factory(() => FIXED_TIME);
      const bytes = makeSyntheticPngBytes(42);
      const actualSha = await sha256OfBytes(bytes);
      const wrongSha = "0".repeat(64);

      const badPut = await store.put(
        { id: "media-bad", sha256: wrongSha, mime: "image/png" },
        new Blob([bytes], { type: "image/png" }),
      );
      expect(badPut.ok).toBe(false);
      if (!badPut.ok) {
        expect(badPut.error.code).toBe("HASH_MISMATCH");
        expect(badPut.error.expected_sha256).toBe(wrongSha);
        expect(badPut.error.actual_sha256).toBe(actualSha);
      }
      expect(await store.has("media-bad")).toEqual(ok(false));
      expect(await store.get("media-bad")).toEqual(ok(null));

      // Write a valid record, then attempt to overwrite with a mismatched hash
      const goodPut = await store.put(
        { id: "media-good", sha256: actualSha, mime: "image/png" },
        new Blob([bytes], { type: "image/png" }),
      );
      expect(goodPut.ok).toBe(true);

      const otherBytes = makeSyntheticPngBytes(99);
      const overwriteBad = await store.put(
        { id: "media-good", sha256: actualSha, mime: "image/png" },
        new Blob([otherBytes], { type: "image/png" }),
      );
      expect(overwriteBad.ok).toBe(false);
      if (!overwriteBad.ok) {
        expect(overwriteBad.error.code).toBe("HASH_MISMATCH");
      }

      // Existing record remains intact
      const stillGood = await store.get("media-good");
      expect(stillGood.ok).toBe(true);
      if (stillGood.ok && stillGood.value !== null) {
        const readBack = await readBlobAsBytes(stillGood.value.blob);
        expect(Array.from(readBack)).toEqual(Array.from(bytes));
      }

      store.close();
    });

    it("validates media IDs, SHA-256 format, MIME type, non-empty Blob, and clock timestamps", async () => {
      const store = factory(() => FIXED_TIME);
      const bytes = makeSyntheticPngBytes(5);
      const sha = await sha256OfBytes(bytes);
      const blob = new Blob([bytes], { type: "image/png" });

      const emptyId = await store.put({ id: "   ", sha256: sha, mime: "image/png" }, blob);
      expect(emptyId.ok).toBe(false);
      if (!emptyId.ok) expect(emptyId.error.code).toBe("INVALID_MEDIA");

      const paddedId = await store.put({ id: " media-1 ", sha256: sha, mime: "image/png" }, blob);
      expect(paddedId.ok).toBe(false);
      if (!paddedId.ok) expect(paddedId.error.code).toBe("INVALID_MEDIA");

      const badHash = await store.put({ id: "media-1", sha256: "ABC", mime: "image/png" }, blob);
      expect(badHash.ok).toBe(false);
      if (!badHash.ok) expect(badHash.error.code).toBe("INVALID_MEDIA");

      const badMime = await store.put(
        { id: "media-1", sha256: sha, mime: "image/gif" as MediaMimeType },
        blob,
      );
      expect(badMime.ok).toBe(false);
      if (!badMime.ok) expect(badMime.error.code).toBe("INVALID_MEDIA");

      const emptyBlob = await store.put(
        { id: "media-1", sha256: sha, mime: "image/png" },
        new Blob([], { type: "image/png" }),
      );
      expect(emptyBlob.ok).toBe(false);
      if (!emptyBlob.ok) expect(emptyBlob.error.code).toBe("INVALID_MEDIA");

      const invalidGet = await store.get("");
      expect(invalidGet.ok).toBe(false);
      if (!invalidGet.ok) expect(invalidGet.error.code).toBe("INVALID_MEDIA");

      const invalidHas = await store.has("\u0000bad");
      expect(invalidHas.ok).toBe(false);
      if (!invalidHas.ok) expect(invalidHas.error.code).toBe("INVALID_MEDIA");

      const invalidDel = await store.delete(" bad ");
      expect(invalidDel.ok).toBe(false);
      if (!invalidDel.ok) expect(invalidDel.error.code).toBe("INVALID_MEDIA");

      store.close();

      // Invalid clock timestamp
      const badClockStore = factory(() => "not-a-timestamp");
      const badClockRes = await badClockStore.put(
        { id: "media-1", sha256: sha, mime: "image/png" },
        blob,
      );
      expect(badClockRes.ok).toBe(false);
      if (!badClockRes.ok) expect(badClockRes.error.code).toBe("INVALID_MEDIA");
      badClockStore.close();
    });

    it("returns STORAGE_UNAVAILABLE after close()", async () => {
      const store = factory(() => FIXED_TIME);
      store.close();
      store.close(); // idempotent

      const bytes = makeSyntheticPngBytes(7);
      const sha = await sha256OfBytes(bytes);

      const putRes = await store.put(
        { id: "m-1", sha256: sha, mime: "image/jpeg" },
        new Blob([bytes], { type: "image/jpeg" }),
      );
      expect(putRes.ok).toBe(false);
      if (!putRes.ok) expect(putRes.error.code).toBe("STORAGE_UNAVAILABLE");

      const getRes = await store.get("m-1");
      expect(getRes.ok).toBe(false);
      if (!getRes.ok) expect(getRes.error.code).toBe("STORAGE_UNAVAILABLE");

      const hasRes = await store.has("m-1");
      expect(hasRes.ok).toBe(false);
      if (!hasRes.ok) expect(hasRes.error.code).toBe("STORAGE_UNAVAILABLE");

      const listRes = await store.listIds();
      expect(listRes.ok).toBe(false);
      if (!listRes.ok) expect(listRes.error.code).toBe("STORAGE_UNAVAILABLE");

      const delRes = await store.delete("m-1");
      expect(delRes.ok).toBe(false);
      if (!delRes.ok) expect(delRes.error.code).toBe("STORAGE_UNAVAILABLE");
    });
  });
}

runContractSuite(
  "InMemoryBlueprintMediaStore",
  (clock) => new InMemoryBlueprintMediaStore({ clock }),
);
runContractSuite("IndexedDbBlueprintMediaStore", (clock) => {
  const idb = new IDBFactory();
  return new IndexedDbBlueprintMediaStore({
    indexedDB: idb,
    dbName: "casaops-media-contract-test",
    clock,
  });
});

describe("IndexedDbBlueprintMediaStore lifecycle & error handling", () => {
  it("AC-14: upgrades an existing v1 DB to v2, creates media store, and preserves snapshots/meta untouched", async () => {
    const idb = new IDBFactory();
    const dbName = "casaops-media-v1-upgrade";

    // Seed a v1 database with snapshots, meta, and attachments stores
    await new Promise<void>((resolve, reject) => {
      const req = idb.open(dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore("snapshots");
        db.createObjectStore("meta");
        db.createObjectStore("attachments");
      };
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(["snapshots", "meta"], "readwrite");
        tx.objectStore("snapshots").put({ marker: "v1-snapshot" }, "current");
        tx.objectStore("meta").put({ revision: 7 }, "state");
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onabort = () => {
          db.close();
          reject(tx.error);
        };
      };
    });

    const mediaStore = new IndexedDbBlueprintMediaStore({
      indexedDB: idb,
      dbName,
      clock: () => FIXED_TIME,
    });
    const bytes = makeSyntheticPngBytes(12);
    const sha = await sha256OfBytes(bytes);

    const putRes = await mediaStore.put(
      { id: "floor-1-img", sha256: sha, mime: "image/png" },
      new Blob([bytes], { type: "image/png" }),
    );
    expect(putRes.ok).toBe(true);
    mediaStore.close();

    // Verify all 4 stores exist at v2 and v1 records are completely intact
    const inspection = await new Promise<{
      stores: string[];
      version: number;
      snapshot: unknown;
      meta: unknown;
    }>((resolve, reject) => {
      const req = idb.open(dbName, CASAOPS_DB_VERSION);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(["snapshots", "meta", STORE_MEDIA], "readonly");
        let snapshot: unknown;
        let meta: unknown;
        tx.objectStore("snapshots").get("current").onsuccess = (ev) => {
          snapshot = (ev.target as IDBRequest).result;
        };
        tx.objectStore("meta").get("state").onsuccess = (ev) => {
          meta = (ev.target as IDBRequest).result;
        };
        tx.oncomplete = () => {
          const stores = Array.from(db.objectStoreNames).sort();
          const version = db.version;
          db.close();
          resolve({ stores, version, snapshot, meta });
        };
      };
    });

    expect(inspection.version).toBe(2);
    expect(inspection.stores).toEqual(["attachments", "media", "meta", "snapshots"]);
    expect(inspection.snapshot).toEqual({ marker: "v1-snapshot" });
    expect(inspection.meta).toEqual({ revision: 7 });
  });

  it("AC-14: handles onversionchange cleanly so cross-tab upgrades never hang", async () => {
    const idb = new IDBFactory();
    const dbName = "casaops-media-versionchange";

    const mediaStore = new IndexedDbBlueprintMediaStore({
      indexedDB: idb,
      dbName,
      dbVersion: 2,
      clock: () => FIXED_TIME,
    });
    expect(await mediaStore.listIds()).toEqual(ok([]));

    // Opening at v3 triggers onversionchange on mediaStore's open connection; must NOT block
    const upgradedVersion = await new Promise<number>((resolve, reject) => {
      const req = idb.open(dbName, 3);
      req.onblocked = () => reject(new Error("Upgrade was blocked by open mediaStore connection"));
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const ver = db.version;
        db.close();
        resolve(ver);
      };
    });

    expect(upgradedVersion).toBe(3);
    mediaStore.close();
  });

  it("creates all 4 stores on fresh open so IndexedDbStorageAdapter shares the same DB cleanly", async () => {
    const idb = new IDBFactory();
    const dbName = "casaops-shared-db";

    const mediaStore = new IndexedDbBlueprintMediaStore({
      indexedDB: idb,
      dbName,
      clock: () => FIXED_TIME,
    });
    expect(await mediaStore.listIds()).toEqual(ok([]));

    const storage = new IndexedDbStorageAdapter<{ readonly label: string }>({
      indexedDB: idb,
      dbName,
      validatePayload: (raw) => {
        if (typeof raw === "object" && raw !== null && "label" in raw) {
          return ok(raw as { readonly label: string });
        }
        return err([{ code: "INVALID_TYPE", path: "", message: "Invalid" }]);
      },
    });
    const loaded = await storage.load();
    expect(loaded.ok).toBe(true);

    storage.close();
    mediaStore.close();
  });

  it("maps QuotaExceededError, unavailable IndexedDB, and aborted transactions cleanly", async () => {
    const unavailableStore = new IndexedDbBlueprintMediaStore({
      indexedDB: null as unknown as IDBFactory,
    });
    const unavailRes = await unavailableStore.listIds();
    expect(unavailRes.ok).toBe(false);
    if (!unavailRes.ok) expect(unavailRes.error.code).toBe("STORAGE_UNAVAILABLE");

    const quotaIdb = {
      open: () => {
        const req = {
          error: createNamedError("QuotaExceededError", "Disk full"),
          onerror: null as ((ev: Event) => void) | null,
          onsuccess: null,
          onupgradeneeded: null,
        };
        queueMicrotask(() => req.onerror?.(new Event("error")));
        return req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const quotaStore = new IndexedDbBlueprintMediaStore({ indexedDB: quotaIdb });
    const quotaRes = await quotaStore.listIds();
    expect(quotaRes.ok).toBe(false);
    if (!quotaRes.ok) expect(quotaRes.error.code).toBe("QUOTA_EXCEEDED");

    const abortIdb = {
      open: () => {
        const fakeDb = {
          close: vi.fn(),
          onversionchange: null,
          onclose: null,
          transaction: () => {
            const tx = {
              error: createNamedError("AbortError", "Aborted"),
              oncomplete: null as (() => void) | null,
              onabort: null as (() => void) | null,
              onerror: null as (() => void) | null,
              objectStore: () => ({
                getAllKeys: () => {
                  const getReq = {
                    error: createNamedError("AbortError", "Aborted"),
                    onsuccess: null,
                    onerror: null as (() => void) | null,
                  };
                  queueMicrotask(() => {
                    getReq.onerror?.();
                    tx.onabort?.();
                  });
                  return getReq;
                },
              }),
            };
            return tx;
          },
        };
        const req = {
          result: fakeDb,
          onsuccess: null as (() => void) | null,
          onerror: null,
          onupgradeneeded: null,
        };
        queueMicrotask(() => req.onsuccess?.());
        return req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const abortStore = new IndexedDbBlueprintMediaStore({ indexedDB: abortIdb });
    const abortRes = await abortStore.listIds();
    expect(abortRes.ok).toBe(false);
    if (!abortRes.ok) expect(abortRes.error.code).toBe("TRANSACTION_ABORTED");
    abortStore.close();
  });

  it("falls back deterministically to pure-TS SHA-256 when Web Crypto subtle is unavailable", async () => {
    const bytes = makeSyntheticPngBytes(77);
    const expectedSha = await sha256OfBytes(bytes);

    const originalCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", {
      value: undefined,
      configurable: true,
    });
    try {
      const store = new InMemoryBlueprintMediaStore({ clock: () => FIXED_TIME });
      const res = await store.put(
        { id: "m-fallback", sha256: expectedSha, mime: "image/png" },
        new Blob([bytes], { type: "image/png" }),
      );
      expect(res.ok).toBe(true);
      store.close();
    } finally {
      Object.defineProperty(globalThis, "crypto", {
        value: originalCrypto,
        configurable: true,
      });
    }
  });

  it("handles onblocked timeout, silent open hang timeout, and close() cancellation while closing late handles", async () => {
    interface FakeOpenReq {
      result: { close: ReturnType<typeof vi.fn>; onversionchange: null; onclose: null };
      onblocked: (() => void) | null;
      onsuccess: (() => void) | null;
      onerror: null;
      onupgradeneeded: null;
    }

    // 1) onblocked timeout closes any late-arriving IDBDatabase handle
    const lateCloseBlocked = vi.fn();
    const blockedHolder: { req: FakeOpenReq | null } = { req: null };
    const blockedIdb = {
      open: () => {
        blockedHolder.req = {
          result: { close: lateCloseBlocked, onversionchange: null, onclose: null },
          onblocked: null,
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null,
        };
        queueMicrotask(() => blockedHolder.req?.onblocked?.());
        return blockedHolder.req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const blockedStore = new IndexedDbBlueprintMediaStore({
      indexedDB: blockedIdb,
      openBlockedTimeoutMs: 25,
      openTimeoutMs: 500,
    });
    const blockedRes = await blockedStore.listIds();
    expect(blockedRes.ok).toBe(false);
    if (!blockedRes.ok) {
      expect(blockedRes.error.code).toBe("STORAGE_UNAVAILABLE");
      expect(blockedRes.error.message).toMatch(/blocked/i);
    }
    // Late onsuccess fires after timeout -> must immediately close the handle
    blockedHolder.req?.onsuccess?.();
    expect(lateCloseBlocked).toHaveBeenCalledTimes(1);
    blockedStore.close();

    // 2) Silent open hang (no onsuccess/onerror/onblocked) times out and closes late handle
    const lateCloseSilent = vi.fn();
    const silentHolder: { req: FakeOpenReq | null } = { req: null };
    const silentHangIdb = {
      open: () => {
        silentHolder.req = {
          result: { close: lateCloseSilent, onversionchange: null, onclose: null },
          onblocked: null,
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null,
        };
        return silentHolder.req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const silentStore = new IndexedDbBlueprintMediaStore({
      indexedDB: silentHangIdb,
      openTimeoutMs: 25,
    });
    const silentRes = await silentStore.listIds();
    expect(silentRes.ok).toBe(false);
    if (!silentRes.ok) {
      expect(silentRes.error.code).toBe("STORAGE_UNAVAILABLE");
      expect(silentRes.error.message).toMatch(/timed out/i);
    }
    silentHolder.req?.onsuccess?.();
    expect(lateCloseSilent).toHaveBeenCalledTimes(1);
    silentStore.close();

    // 3) close() cancels pending open immediately and closes any late handle
    const lateCloseCanceled = vi.fn();
    const pendingHolder: { req: FakeOpenReq | null } = { req: null };
    const pendingIdb = {
      open: () => {
        pendingHolder.req = {
          result: { close: lateCloseCanceled, onversionchange: null, onclose: null },
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null,
          onblocked: null,
        };
        return pendingHolder.req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const cancelStore = new IndexedDbBlueprintMediaStore({
      indexedDB: pendingIdb,
      openTimeoutMs: 5000,
    });
    const pendingPromise = cancelStore.listIds();
    cancelStore.close();
    const cancelRes = await pendingPromise;
    expect(cancelRes.ok).toBe(false);
    if (!cancelRes.ok) expect(cancelRes.error.code).toBe("STORAGE_UNAVAILABLE");
    pendingHolder.req?.onsuccess?.();
    expect(lateCloseCanceled).toHaveBeenCalledTimes(1);
  });

  it("aborts stalled transactions on transactionTimeoutMs and releases cached IDB handle on visibilitychange/freeze/pagehide", async () => {
    // 1) Stalled transaction times out, aborts tx, and closes cached DB
    const abortFn = vi.fn();
    const closeStalledDb = vi.fn();
    const stalledTxIdb = {
      open: () => {
        const fakeDb = {
          close: closeStalledDb,
          onversionchange: null,
          onclose: null,
          transaction: () => ({
            abort: abortFn,
            error: null,
            oncomplete: null,
            onabort: null,
            onerror: null,
            objectStore: () => ({
              getAllKeys: () => ({ onsuccess: null, onerror: null }),
            }),
          }),
        };
        const req = {
          result: fakeDb,
          onsuccess: null as (() => void) | null,
          onerror: null,
          onupgradeneeded: null,
          onblocked: null,
        };
        queueMicrotask(() => req.onsuccess?.());
        return req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const txTimeoutStore = new IndexedDbBlueprintMediaStore({
      indexedDB: stalledTxIdb,
      transactionTimeoutMs: 25,
    });
    const txRes = await txTimeoutStore.listIds();
    expect(txRes.ok).toBe(false);
    if (!txRes.ok) {
      expect(txRes.error.code).toBe("TRANSACTION_ABORTED");
      expect(txRes.error.message).toMatch(/timed out/i);
    }
    expect(abortFn).toHaveBeenCalledTimes(1);
    expect(closeStalledDb).toHaveBeenCalledTimes(1);
    txTimeoutStore.close();

    // 2) Background lifecycle events (visibilitychange hidden, freeze, pagehide) release cached IDB handle
    const realIdb = new IDBFactory();
    let openCount = 0;
    const closeSpies: ReturnType<typeof vi.fn>[] = [];
    const trackedIdb = {
      open: (name: string, version?: number) => {
        openCount += 1;
        const req = realIdb.open(name, version);
        req.addEventListener("success", () => {
          const db = req.result;
          const origClose = db.close.bind(db);
          const spy = vi.fn(() => origClose());
          closeSpies.push(spy);
          db.close = spy;
        });
        return req;
      },
    } as unknown as IDBFactory;

    const lifecycleStore = new IndexedDbBlueprintMediaStore({
      indexedDB: trackedIdb,
      dbName: "casaops-media-lifecycle",
      clock: () => FIXED_TIME,
    });
    expect(await lifecycleStore.listIds()).toEqual(ok([]));
    expect(openCount).toBe(1);

    // visibilitychange -> hidden releases idle connection
    const origVisDesc = Object.getOwnPropertyDescriptor(document, "visibilityState");
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(closeSpies[0]).toHaveBeenCalledTimes(1);

    // Restore visible -> next op transparently reopens
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(await lifecycleStore.listIds()).toEqual(ok([]));
    expect(openCount).toBe(2);

    // freeze releases handle; next op reopens
    document.dispatchEvent(new Event("freeze"));
    expect(closeSpies[1]).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event("resume"));
    expect(await lifecycleStore.listIds()).toEqual(ok([]));
    expect(openCount).toBe(3);

    // pagehide releases handle
    window.dispatchEvent(new Event("pagehide"));
    expect(closeSpies[2]).toHaveBeenCalledTimes(1);

    if (origVisDesc !== undefined) {
      Object.defineProperty(document, "visibilityState", origVisDesc);
    }
    lifecycleStore.close();
  });
});

describe("cleanupOrphanedMedia", () => {
  it("AC-14: deletes only IDs absent from BOTH referencedIds and retainedUndoIds", async () => {
    const store = new InMemoryBlueprintMediaStore({ clock: () => FIXED_TIME });

    for (const [idx, id] of [
      "m-orphan-b",
      "m-referenced",
      "m-undo",
      "m-both",
      "m-orphan-a",
    ].entries()) {
      const bytes = makeSyntheticPngBytes(idx + 1);
      const sha = await sha256OfBytes(bytes);
      const res = await store.put(
        { id, sha256: sha, mime: "image/png" },
        new Blob([bytes], { type: "image/png" }),
      );
      expect(res.ok).toBe(true);
    }

    const referenced = new Set<EntityId>(["m-referenced", "m-both"]);
    const retainedUndo = new Set<EntityId>(["m-undo", "m-both"]);

    const cleanupRes = await cleanupOrphanedMedia(store, referenced, retainedUndo);
    expect(cleanupRes).toEqual(ok({ deleted_ids: ["m-orphan-a", "m-orphan-b"] }));

    expect(await store.listIds()).toEqual(ok(["m-both", "m-referenced", "m-undo"]));
    store.close();
  });

  it("propagates store errors from listIds and delete", async () => {
    const closedStore = new InMemoryBlueprintMediaStore();
    closedStore.close();

    const listErr = await cleanupOrphanedMedia(closedStore, new Set(), new Set());
    expect(listErr.ok).toBe(false);
    if (!listErr.ok) expect(listErr.error.code).toBe("STORAGE_UNAVAILABLE");

    const failingDeleteStore: BlueprintMediaStore = {
      put: async () => err({ code: "STORAGE_UNAVAILABLE", message: "unused" }),
      get: async () => ok(null),
      has: async () => ok(false),
      listIds: async () => ok(["orphan-1"]),
      delete: async () => err({ code: "TRANSACTION_ABORTED", message: "Delete failed" }),
      close: () => {},
    };

    const delErr = await cleanupOrphanedMedia(failingDeleteStore, new Set(), new Set());
    expect(delErr.ok).toBe(false);
    if (!delErr.ok) expect(delErr.error.code).toBe("TRANSACTION_ABORTED");
  });
});

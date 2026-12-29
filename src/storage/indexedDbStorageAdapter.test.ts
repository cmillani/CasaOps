import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { canonicalStringify } from "../domain/backupFreshness";
import { err, ok, type Result } from "../domain/result";
import {
  type PayloadNormalizer,
  SCHEMA_VERSION,
  type SnapshotEnvelope,
  type SnapshotValidationIssue,
} from "../domain/snapshot";
import type { SnapshotMigrationRegistry } from "../domain/snapshotMigration";
import type { SyncWatermark } from "../domain/syncState";
import { sha256Hex } from "./checksum";
import {
  CASAOPS_DB_NAME,
  CASAOPS_DB_VERSION,
  IndexedDbStorageAdapter,
  STORE_MEDIA,
} from "./indexedDbStorageAdapter";
import type { StorageChangeEvent, StorageError } from "./storageAdapter";

interface SyntheticPayload {
  readonly label: string;
  readonly items: readonly {
    readonly id: string;
    readonly title: string;
    readonly status: "open" | "done";
  }[];
  readonly notes: string | null;
}

interface SyntheticSummary {
  readonly item_count: number;
  readonly label: string;
}

function validateSyntheticPayload(
  raw: unknown,
): Result<SyntheticPayload, readonly SnapshotValidationIssue[]> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return err([{ code: "INVALID_TYPE", path: "", message: "Payload must be an object." }]);
  }
  const obj = raw as Record<string, unknown>;
  const issues: SnapshotValidationIssue[] = [];
  if (typeof obj.label !== "string" || obj.label.length === 0) {
    issues.push({
      code: "INVALID_FIELD",
      path: "label",
      message: "label must be a non-empty string.",
    });
  }
  if (!Array.isArray(obj.items)) {
    issues.push({ code: "INVALID_FIELD", path: "items", message: "items must be an array." });
  } else {
    for (let i = 0; i < obj.items.length; i += 1) {
      const item = obj.items[i] as Record<string, unknown> | null;
      if (typeof item !== "object" || item === null) {
        issues.push({
          code: "INVALID_TYPE",
          path: `items[${i}]`,
          message: "Item must be an object.",
        });
        continue;
      }
      if (typeof item.id !== "string" || typeof item.title !== "string") {
        issues.push({
          code: "INVALID_FIELD",
          path: `items[${i}]`,
          message: "Item requires string id and title.",
        });
      }
      if (item.status !== "open" && item.status !== "done") {
        issues.push({
          code: "INVALID_FIELD",
          path: `items[${i}].status`,
          message: "Item status must be open or done.",
        });
      }
    }
  }
  if (obj.notes !== null && typeof obj.notes !== "string") {
    issues.push({ code: "INVALID_FIELD", path: "notes", message: "notes must be string or null." });
  }

  if (issues.length > 0) {
    return err(issues);
  }
  return ok(raw as SyntheticPayload);
}

function summarizeSyntheticPayload(payload: SyntheticPayload): SyntheticSummary {
  return {
    item_count: payload.items.length,
    label: payload.label,
  };
}

function makeSnapshot(
  overrides?: Partial<{
    schema_version: number;
    exported_at: string;
    label: string;
    items: SyntheticPayload["items"];
    notes: string | null;
  }>,
): SnapshotEnvelope<SyntheticPayload> {
  return {
    schema_version: overrides?.schema_version ?? SCHEMA_VERSION,
    exported_at: overrides?.exported_at ?? "2026-04-01T10:00:00.000Z",
    payload: {
      label: overrides?.label ?? "Synthetic Project Alpha",
      items: overrides?.items ?? [{ id: "t-1", title: "Paint hallway", status: "open" }],
      notes: overrides?.notes !== undefined ? overrides.notes : null,
    },
  };
}

function createNamedError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

/**
 * Wraps an `IDBFactory` so tests can deterministically intercept opened `IDBDatabase.transaction()`
 * calls without mutating global prototypes.
 */
function wrapIdbFactory(
  baseFactory: IDBFactory,
  onTransaction: (
    tx: IDBTransaction,
    storeNames: string | Iterable<string>,
    mode?: IDBTransactionMode,
  ) => void,
): IDBFactory {
  return {
    open(name: string, version?: number): IDBOpenDBRequest {
      const req = baseFactory.open(name, version);
      req.addEventListener("success", () => {
        const db = req.result;
        const origTx = db.transaction.bind(db);
        db.transaction = ((storeNames: string | Iterable<string>, mode?: IDBTransactionMode) => {
          const tx = origTx(storeNames, mode);
          onTransaction(tx, storeNames, mode);
          return tx;
        }) as IDBDatabase["transaction"];
      });
      return req;
    },
  } as unknown as IDBFactory;
}

function interceptGetResult(
  store: IDBObjectStore,
  targetKey: string,
  transform: (value: unknown) => unknown,
): void {
  const origGet = store.get.bind(store);
  store.get = ((key: IDBValidKey) => {
    const req = origGet(key);
    if (key === targetKey) {
      req.addEventListener("success", () => {
        const transformed = transform(req.result);
        Object.defineProperty(req, "result", {
          configurable: true,
          value: transformed,
        });
      });
    }
    return req;
  }) as IDBObjectStore["get"];
}

class MockBroadcastBus {
  private readonly channels = new Map<string, Set<MockBroadcastChannel>>();

  readonly factory = (name: string): BroadcastChannel => {
    const channel = new MockBroadcastChannel(name, this);
    let set = this.channels.get(name);
    if (!set) {
      set = new Set();
      this.channels.set(name, set);
    }
    set.add(channel);
    return channel as unknown as BroadcastChannel;
  };

  dispatch(sender: MockBroadcastChannel, data: unknown): void {
    const peers = this.channels.get(sender.name);
    if (!peers) {
      return;
    }
    for (const peer of peers) {
      if (peer === sender || peer.closed) {
        continue;
      }
      const event = { data: structuredClone(data) } as MessageEvent;
      peer.onmessage?.(event);
    }
  }

  remove(channel: MockBroadcastChannel): void {
    this.channels.get(channel.name)?.delete(channel);
  }
}

class MockBroadcastChannel {
  onmessage: ((ev: MessageEvent) => unknown) | null = null;
  closed = false;

  constructor(
    readonly name: string,
    private readonly bus: MockBroadcastBus,
  ) {}

  postMessage(message: unknown): void {
    if (this.closed) {
      throw createNamedError("InvalidStateError", "Channel closed");
    }
    this.bus.dispatch(this, message);
  }

  close(): void {
    this.closed = true;
    this.bus.remove(this);
  }
}

async function rawPut(
  idb: IDBFactory,
  dbName: string,
  storeName: "snapshots" | "meta",
  key: string,
  value: unknown,
  dbVersion = CASAOPS_DB_VERSION,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const openReq = idb.open(dbName, dbVersion);
    openReq.onupgradeneeded = () => {
      const db = openReq.result;
      if (!db.objectStoreNames.contains("snapshots")) db.createObjectStore("snapshots");
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
      if (!db.objectStoreNames.contains("attachments")) db.createObjectStore("attachments");
      if (dbVersion >= 2 && !db.objectStoreNames.contains(STORE_MEDIA)) {
        db.createObjectStore(STORE_MEDIA);
      }
    };
    openReq.onerror = () => reject(openReq.error);
    openReq.onsuccess = () => {
      const db = openReq.result;
      const tx = db.transaction([storeName], "readwrite");
      tx.objectStore(storeName).put(value, key);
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
}

async function rawGet(
  idb: IDBFactory,
  dbName: string,
  storeName: "snapshots" | "meta",
  key: string,
  dbVersion = CASAOPS_DB_VERSION,
): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    const openReq = idb.open(dbName, dbVersion);
    openReq.onerror = () => reject(openReq.error);
    openReq.onsuccess = () => {
      const db = openReq.result;
      const tx = db.transaction([storeName], "readonly");
      const req = tx.objectStore(storeName).get(key);
      let result: unknown;
      req.onsuccess = () => {
        result = req.result;
      };
      tx.oncomplete = () => {
        db.close();
        resolve(result);
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

async function listObjectStores(
  idb: IDBFactory,
  dbName: string,
  dbVersion = CASAOPS_DB_VERSION,
): Promise<string[]> {
  return new Promise<string[]>((resolve, reject) => {
    const openReq = idb.open(dbName, dbVersion);
    openReq.onerror = () => reject(openReq.error);
    openReq.onsuccess = () => {
      const db = openReq.result;
      const names = Array.from(db.objectStoreNames);
      db.close();
      resolve(names);
    };
  });
}

describe("IndexedDbStorageAdapter", () => {
  describe("AC-2: Persistent round-trip fidelity & isolation", () => {
    it("persists across close and reopen and preserves lossless export -> clear -> commitImport -> load", async () => {
      const idb = new IDBFactory();
      const adapter1 = new IndexedDbStorageAdapter<SyntheticPayload, SyntheticSummary>({
        indexedDB: idb,
        dbName: "casaops-test-ac2",
        validatePayload: validateSyntheticPayload,
        summarizePayload: summarizeSyntheticPayload,
        clock: () => "2026-04-02T12:00:00.000Z",
        localDateClock: () => "2026-04-02",
      });

      expect(adapter1.persistence_mode).toBe("persistent");

      const input = makeSnapshot({
        label: "Kitchen Refresh",
        items: [
          { id: "i-1", title: "Measure counter", status: "done" },
          { id: "i-2", title: "Order tiles", status: "open" },
        ],
        notes: "Keep synthetic fixtures only",
      });
      const mutableInput = structuredClone(input);

      const saved = await adapter1.save(mutableInput, { now: "2026-04-02T12:00:00.000Z" });
      expect(saved.ok).toBe(true);
      if (!saved.ok) return;
      expect(saved.value.changed).toBe(true);
      expect(saved.value.revision).toBe(1);
      const originalChecksum = saved.value.meta.payload_checksum;
      expect(originalChecksum).toMatch(/^[a-f0-9]{64}$/);

      // Mutate caller's object to prove deep-clone isolation
      (mutableInput.payload as { label: string }).label = "MUTATED";

      adapter1.close();

      // Reopen a brand new adapter against the same IDBFactory
      const adapter2 = new IndexedDbStorageAdapter<SyntheticPayload, SyntheticSummary>({
        indexedDB: idb,
        dbName: "casaops-test-ac2",
        validatePayload: validateSyntheticPayload,
        summarizePayload: summarizeSyntheticPayload,
        clock: () => "2026-04-03T09:00:00.000Z",
        localDateClock: () => "2026-04-03",
      });

      const loaded = await adapter2.load();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.value.snapshot).toEqual(input);
      expect(loaded.value.meta.revision).toBe(1);
      expect(loaded.value.meta.payload_checksum).toBe(originalChecksum);

      // Export -> verify zero BackupMetadata leakage
      const exported = await adapter2.exportJson({
        now: "2026-04-03T09:15:00.000Z",
        local_date: "2026-04-03",
      });
      expect(exported.ok).toBe(true);
      if (!exported.ok) return;
      expect(exported.value.metadata_updated).toBe(true);
      expect(exported.value.filename).toBe("casaops-backup-2026-04-03.json");
      const parsedExport = JSON.parse(exported.value.json) as Record<string, unknown>;
      expect(Object.keys(parsedExport).sort()).toEqual([
        "exported_at",
        "payload",
        "schema_version",
      ]);

      // Clear -> verify post-clear revision handoff -> commitImport -> load
      const cleared = await adapter2.clear({ expected_revision: 1 });
      expect(cleared.ok).toBe(true);

      const afterClear = await adapter2.load();
      expect(afterClear.ok).toBe(true);
      if (!afterClear.ok) return;
      expect(afterClear.value.snapshot).toBeNull();
      expect(afterClear.value.meta.revision).toBe(2);

      const committed = await adapter2.commitImport(exported.value.json, {
        expected_revision: 2,
        now: "2026-04-03T09:30:00.000Z",
      });
      expect(committed.ok).toBe(true);
      if (!committed.ok) return;
      expect(committed.value.meta.payload_checksum).toBe(originalChecksum);
      expect(committed.value.meta.revision).toBe(3);

      const finalLoad = await adapter2.load();
      expect(finalLoad.ok).toBe(true);
      if (!finalLoad.ok) return;
      expect(finalLoad.value.snapshot?.payload).toEqual(input.payload);
      expect(finalLoad.value.meta.payload_checksum).toBe(originalChecksum);

      adapter2.close();
    });
  });

  describe("AC-4: Corrupt data non-wipe, raw recovery & metadata self-healing", () => {
    it("does not wipe corrupt records, supports raw recovery (including BigInt/null/primitives), and self-heals corrupt metadata", async () => {
      const idb = new IDBFactory();
      const dbName = "casaops-test-ac4";

      // Seed corrupt current record and corrupt meta
      await rawPut(idb, dbName, "snapshots", "current", {
        envelope: {
          schema_version: SCHEMA_VERSION,
          exported_at: "2026-04-01T00:00:00.000Z",
          payload: { label: "", items: "not-an-array", notes: 42 },
        },
        saved_at: "2026-04-01T00:00:00.000Z",
      });
      await rawPut(idb, dbName, "meta", "state", {
        revision: Number.NaN,
        unexported_change_count: -5,
      });

      const adapter = new IndexedDbStorageAdapter<SyntheticPayload, SyntheticSummary>({
        indexedDB: idb,
        dbName,
        validatePayload: validateSyntheticPayload,
        summarizePayload: summarizeSyntheticPayload,
        clock: () => "2026-04-04T10:00:00.000Z",
        localDateClock: () => "2026-04-04",
      });

      // load() reports CORRUPT_STORED_DATA without wiping IndexedDB
      const loaded = await adapter.load();
      expect(loaded.ok).toBe(false);
      if (!loaded.ok) {
        expect(loaded.error.code).toBe("CORRUPT_STORED_DATA");
        expect(loaded.error.issues?.some((i) => i.path.startsWith("payload."))).toBe(true);
      }

      // Raw record is still intact and recoverable
      const rawExport = await adapter.exportRawStoredJson({ local_date: "2026-04-04" });
      expect(rawExport.ok).toBe(true);
      if (rawExport.ok) {
        expect(rawExport.value.filename).toBe("casaops-raw-recovery-2026-04-04.json");
        expect(rawExport.value.json).toContain("not-an-array");
      }

      // getMetadata() self-heals deterministically (never NaN)
      const meta = await adapter.getMetadata();
      expect(meta.ok).toBe(true);
      if (meta.ok) {
        expect(Number.isSafeInteger(meta.value.revision)).toBe(true);
        expect(meta.value.revision).toBe(1);
        expect(meta.value.unexported_change_count).toBe(1);
      }

      // Seed an existing valid pre_import_backup to prove recovery import won't overwrite it with corrupt data
      const priorBackup = {
        envelope: makeSnapshot({ label: "Saved Before Corruption" }),
        saved_at: "2026-03-31T10:00:00.000Z",
        kind: "pre_import_backup",
        original_revision: 5,
        original_first_modified_at: null,
        original_last_modified_at: "2026-03-31T10:00:00.000Z",
        original_last_exported_at: null,
        original_unexported_change_count: 0,
        original_nudge_dismissed_at: null,
        original_nudge_dismissed_change_count: null,
      };
      await rawPut(idb, dbName, "snapshots", "pre_import_backup", priorBackup);

      const recoveryJson = JSON.stringify(makeSnapshot({ label: "Clean Recovery Backup" }));
      const preview = await adapter.previewImport(recoveryJson);
      expect(preview.ok).toBe(true);
      if (preview.ok) {
        expect(preview.value.current_state).toBe("corrupt");
        expect(preview.value.has_existing_data).toBe(true);
        expect(preview.value.will_create_pre_import_backup).toBe(false);
        expect(preview.value.is_incoming_older_than_current).toBe(false);
      }

      const committed = await adapter.commitImport(recoveryJson, {
        now: "2026-04-04T10:05:00.000Z",
      });
      expect(committed.ok).toBe(true);
      if (committed.ok) {
        expect(committed.value.pre_import_backup_saved).toBe(false);
        expect(committed.value.snapshot.payload.label).toBe("Clean Recovery Backup");
      }

      // Prior valid pre_import_backup was NOT overwritten with corrupt data
      const backupSummary = await adapter.getPreImportBackupSummary();
      expect(backupSummary.ok).toBe(true);
      if (backupSummary.ok) {
        expect(backupSummary.value?.summary?.label).toBe("Saved Before Corruption");
      }

      // Test raw export with BigInt and null values
      await rawPut(idb, dbName, "snapshots", "current", {
        envelope: { big: BigInt("9007199254740993"), nested: null },
      });
      const bigRaw = await adapter.exportRawStoredJson({ local_date: "2026-04-04" });
      expect(bigRaw.ok).toBe(true);
      if (bigRaw.ok) {
        expect(bigRaw.value.json).toContain("9007199254740993");
      }

      await rawPut(idb, dbName, "snapshots", "current", null);
      const nullRaw = await adapter.exportRawStoredJson({ local_date: "2026-04-04" });
      expect(nullRaw.ok).toBe(true);
      if (nullRaw.ok) {
        expect(nullRaw.value.json).toBe("null");
      }

      adapter.close();
    });

    it("returns NOT_FOUND from exportRawStoredJson when current key is absent and computes accurate is_incoming_older_than_current", async () => {
      const idb = new IDBFactory();
      const adapter = new IndexedDbStorageAdapter<SyntheticPayload, SyntheticSummary>({
        indexedDB: idb,
        dbName: "casaops-test-ac4-older",
        validatePayload: validateSyntheticPayload,
        summarizePayload: summarizeSyntheticPayload,
        clock: () => "2026-04-10T12:00:00.000Z",
        localDateClock: () => "2026-04-10",
      });

      const missingRaw = await adapter.exportRawStoredJson();
      expect(missingRaw.ok).toBe(false);
      if (!missingRaw.ok) {
        expect(missingRaw.error.code).toBe("NOT_FOUND");
      }

      // Import a stale backup from March 1 on April 10 (unmodified import: unexported=0, last_exported=null)
      const staleMarch = JSON.stringify(
        makeSnapshot({ label: "March Backup", exported_at: "2026-03-01T10:00:00.000Z" }),
      );
      const commitStale = await adapter.commitImport(staleMarch, {
        now: "2026-04-10T12:00:00.000Z",
      });
      expect(commitStale.ok).toBe(true);

      // Replacing accidental stale import with newer April 5 backup must NOT warn "older"
      const newerApril = JSON.stringify(
        makeSnapshot({ label: "April Backup", exported_at: "2026-04-05T10:00:00.000Z" }),
      );
      const previewNewer = await adapter.previewImport(newerApril);
      expect(previewNewer.ok).toBe(true);
      if (previewNewer.ok) {
        expect(previewNewer.value.is_incoming_older_than_current).toBe(false);
        expect(previewNewer.value.is_identical_to_current).toBe(false);
      }

      // Identical import -> is_identical_to_current = true, is_incoming_older = false
      const previewIdentical = await adapter.previewImport(staleMarch);
      expect(previewIdentical.ok).toBe(true);
      if (previewIdentical.ok) {
        expect(previewIdentical.value.is_identical_to_current).toBe(true);
        expect(previewIdentical.value.is_incoming_older_than_current).toBe(false);
      }

      // Older Feb backup -> is_incoming_older_than_current = true
      const olderFeb = JSON.stringify(
        makeSnapshot({ label: "Feb Backup", exported_at: "2026-02-15T10:00:00.000Z" }),
      );
      const previewOlder = await adapter.previewImport(olderFeb);
      expect(previewOlder.ok).toBe(true);
      if (previewOlder.ok) {
        expect(previewOlder.value.is_incoming_older_than_current).toBe(true);
      }

      adapter.close();
    });
  });

  describe("AC-5: Atomic commitImport, reversible undo/redo, freshness restoration & cleanup", () => {
    it("atomically captures pre_import_backup, restores exact freshness on undo/redo, cleans up post_restore_redo on save, and supports clearPreImportBackup", async () => {
      const idb = new IDBFactory();
      const bus = new MockBroadcastBus();
      const adapterA = new IndexedDbStorageAdapter<SyntheticPayload, SyntheticSummary>({
        indexedDB: idb,
        dbName: "casaops-test-ac5",
        validatePayload: validateSyntheticPayload,
        summarizePayload: summarizeSyntheticPayload,
        broadcastChannelFactory: bus.factory,
        tabId: "tab-a",
      });
      const adapterB = new IndexedDbStorageAdapter<SyntheticPayload, SyntheticSummary>({
        indexedDB: idb,
        dbName: "casaops-test-ac5",
        validatePayload: validateSyntheticPayload,
        summarizePayload: summarizeSyntheticPayload,
        broadcastChannelFactory: bus.factory,
        tabId: "tab-b",
      });

      const eventsB: StorageChangeEvent[] = [];
      adapterB.subscribe((e) => eventsB.push(e));

      // Build rich prior freshness state: save -> export -> 2 more saves -> dismiss nudge
      const snap1 = makeSnapshot({ label: "State 1" });
      await adapterA.save(snap1, { now: "2026-04-01T08:00:00.000Z" });
      await adapterA.exportJson({ now: "2026-04-01T09:00:00.000Z", local_date: "2026-04-01" });
      await adapterA.save(makeSnapshot({ label: "State 2" }), { now: "2026-04-02T10:00:00.000Z" });
      await adapterA.save(makeSnapshot({ label: "State 3" }), { now: "2026-04-03T11:00:00.000Z" });
      await adapterA.dismissBackupNudge("2026-04-03T12:00:00.000Z");

      const metaBeforeImport = await adapterA.getMetadata();
      expect(metaBeforeImport.ok).toBe(true);
      if (!metaBeforeImport.ok) return;
      expect(metaBeforeImport.value.revision).toBe(3);
      expect(metaBeforeImport.value.first_modified_at).toBe("2026-04-02T10:00:00.000Z");
      expect(metaBeforeImport.value.last_modified_at).toBe("2026-04-03T11:00:00.000Z");
      expect(metaBeforeImport.value.last_exported_at).toBe("2026-04-01T09:00:00.000Z");
      expect(metaBeforeImport.value.unexported_change_count).toBe(2);
      expect(metaBeforeImport.value.nudge_dismissed_at).toBe("2026-04-03T12:00:00.000Z");
      expect(metaBeforeImport.value.nudge_dismissed_change_count).toBe(2);

      // Invalid import leaves everything untouched
      const badImport = await adapterA.commitImport("{not valid json");
      expect(badImport.ok).toBe(false);
      if (!badImport.ok) expect(badImport.error.code).toBe("INVALID_JSON");

      // Valid commitImport
      const importedJson = JSON.stringify(makeSnapshot({ label: "Imported State" }));
      const imported = await adapterA.commitImport(importedJson, {
        expected_revision: 3,
        now: "2026-04-04T14:00:00.000Z",
      });
      expect(imported.ok).toBe(true);
      if (!imported.ok) return;
      expect(imported.value.pre_import_backup_saved).toBe(true);
      expect(imported.value.meta.revision).toBe(4);
      expect(imported.value.meta.first_modified_at).toBeNull();
      expect(imported.value.meta.unexported_change_count).toBe(0);

      // Verify pre-import backup summary
      const summary1 = await adapterA.getPreImportBackupSummary();
      expect(summary1.ok).toBe(true);
      if (!summary1.ok) return;
      expect(summary1.value?.kind).toBe("pre_import_backup");
      expect(summary1.value?.original_revision).toBe(3);
      expect(summary1.value?.original_unexported_change_count).toBe(2);
      expect(summary1.value?.summary?.label).toBe("State 3");

      // Saving a new edit while slot is "pre_import_backup" MUST preserve the slot
      const saveAfterImport = await adapterA.save(makeSnapshot({ label: "Imported + Edit 1" }), {
        now: "2026-04-04T15:00:00.000Z",
      });
      expect(saveAfterImport.ok).toBe(true);
      const summaryStillThere = await adapterA.getPreImportBackupSummary();
      expect(summaryStillThere.ok).toBe(true);
      if (summaryStillThere.ok) {
        expect(summaryStillThere.value?.kind).toBe("pre_import_backup");
      }

      // Undo import (restorePreImportBackup) -> restores exact freshness & swaps to "post_restore_redo"
      const undone = await adapterA.restorePreImportBackup({
        expected_revision: 5,
        now: "2026-04-04T16:00:00.000Z",
      });
      expect(undone.ok).toBe(true);
      if (!undone.ok) return;
      expect(undone.value.snapshot.payload.label).toBe("State 3");
      expect(undone.value.restored_from_kind).toBe("pre_import_backup");
      expect(undone.value.swapped_backup_kind).toBe("post_restore_redo");
      expect(undone.value.meta.revision).toBe(6);
      expect(undone.value.meta.first_modified_at).toBe("2026-04-02T10:00:00.000Z");
      expect(undone.value.meta.last_modified_at).toBe("2026-04-03T11:00:00.000Z");
      expect(undone.value.meta.last_exported_at).toBe("2026-04-01T09:00:00.000Z");
      expect(undone.value.meta.unexported_change_count).toBe(2);
      expect(undone.value.meta.nudge_dismissed_at).toBe("2026-04-03T12:00:00.000Z");
      expect(undone.value.meta.nudge_dismissed_change_count).toBe(2);

      // Redo (restorePreImportBackup again) -> toggles back to "pre_import_backup"
      const redone = await adapterA.restorePreImportBackup({ now: "2026-04-04T16:05:00.000Z" });
      expect(redone.ok).toBe(true);
      if (!redone.ok) return;
      expect(redone.value.snapshot.payload.label).toBe("Imported + Edit 1");
      expect(redone.value.restored_from_kind).toBe("post_restore_redo");
      expect(redone.value.swapped_backup_kind).toBe("pre_import_backup");
      expect(redone.value.meta.revision).toBe(7);

      // Undo once more so slot is "post_restore_redo", then save() -> MUST auto-clear redo slot!
      await adapterA.restorePreImportBackup({ now: "2026-04-04T16:10:00.000Z" });
      const redoSummary = await adapterA.getPreImportBackupSummary();
      expect(redoSummary.ok && redoSummary.value?.kind).toBe("post_restore_redo");

      const saveClearsRedo = await adapterA.save(makeSnapshot({ label: "Fresh Divergent Edit" }), {
        now: "2026-04-04T16:15:00.000Z",
      });
      expect(saveClearsRedo.ok).toBe(true);
      const afterRedoAutoClear = await adapterA.getPreImportBackupSummary();
      expect(afterRedoAutoClear.ok).toBe(true);
      if (afterRedoAutoClear.ok) {
        expect(afterRedoAutoClear.value).toBeNull();
      }

      // Now create another pre_import_backup via importJson() and clear it manually
      const imported2 = await adapterA.importJson(
        JSON.stringify(makeSnapshot({ label: "Second Import" })),
      );
      expect(imported2.ok).toBe(true);
      const metaPreClearBackup = await adapterA.getMetadata();
      expect(metaPreClearBackup.ok).toBe(true);
      if (!metaPreClearBackup.ok) return;
      const revBeforeClearBackup = metaPreClearBackup.value.revision;

      eventsB.length = 0;
      const clearedBackup = await adapterA.clearPreImportBackup();
      expect(clearedBackup.ok).toBe(true);

      // Revision unchanged, broadcast emitted once
      const metaPostClearBackup = await adapterA.getMetadata();
      expect(metaPostClearBackup.ok && metaPostClearBackup.value.revision).toBe(
        revBeforeClearBackup,
      );
      expect(eventsB).toEqual([
        {
          type: "METADATA_UPDATED",
          source_tab_id: "tab-a",
          revision: revBeforeClearBackup,
          cause: "pre_import_backup_cleared",
        },
      ]);

      // Second clearPreImportBackup is idempotent and does NOT broadcast again
      eventsB.length = 0;
      const clearedAgain = await adapterA.clearPreImportBackup();
      expect(clearedAgain.ok).toBe(true);
      expect(eventsB).toEqual([]);

      adapterA.close();
      adapterB.close();
    });

    it("retries restorePreImportBackup when backup slot changes concurrently and handles exhausted retries or corrupt backup metadata", async () => {
      const baseIdb = new IDBFactory();
      const dbName = "casaops-test-ac5-race";

      let mutatedCount = 0;
      const wrappedIdb = wrapIdbFactory(baseIdb, (tx, _storeNames, mode) => {
        if (mode === "readwrite" && mutatedCount === 0) {
          mutatedCount += 1;
          interceptGetResult(tx.objectStore("snapshots"), "pre_import_backup", (val) => {
            if (val && typeof val === "object") {
              return { ...(val as Record<string, unknown>), saved_at: "2026-04-05T09:59:59.000Z" };
            }
            return val;
          });
        }
      });

      // Seed using base factory so wrap only intercepts restore
      const seeder = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: baseIdb,
        dbName,
        validatePayload: validateSyntheticPayload,
        clock: () => "2026-04-05T10:00:00.000Z",
      });
      await seeder.save(makeSnapshot({ label: "Original" }), { now: "2026-04-05T08:00:00.000Z" });
      await seeder.commitImport(JSON.stringify(makeSnapshot({ label: "Imported" })), {
        now: "2026-04-05T09:00:00.000Z",
      });
      seeder.close();

      const adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: wrappedIdb,
        dbName,
        validatePayload: validateSyntheticPayload,
        clock: () => "2026-04-05T10:00:00.000Z",
      });

      const restored = await adapter.restorePreImportBackup({ now: "2026-04-05T10:00:00.000Z" });
      expect(restored.ok).toBe(true);
      if (restored.ok) {
        expect(restored.value.snapshot.payload.label).toBe("Original");
      }
      expect(mutatedCount).toBe(1);
      adapter.close();

      // Corrupt pre_import_backup metadata -> CORRUPT_STORED_DATA
      await rawPut(baseIdb, dbName, "snapshots", "pre_import_backup", {
        envelope: makeSnapshot({ label: "Valid Envelope Bad Backup Meta" }),
        saved_at: "2026-04-05T09:00:00.000Z",
        kind: "invalid_kind",
      });
      const checkCorrupt = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: baseIdb,
        dbName,
        validatePayload: validateSyntheticPayload,
      });
      const badSummary = await checkCorrupt.getPreImportBackupSummary();
      expect(badSummary.ok).toBe(false);
      if (!badSummary.ok) expect(badSummary.error.code).toBe("CORRUPT_STORED_DATA");
      const badRestore = await checkCorrupt.restorePreImportBackup();
      expect(badRestore.ok).toBe(false);
      if (!badRestore.ok) expect(badRestore.error.code).toBe("CORRUPT_STORED_DATA");
      checkCorrupt.close();
    });
  });

  describe("AC-6: Unified migration pipeline, load() race guard, pre_migration_backup & forward-version safety", () => {
    const v1ToV2Migrations: SnapshotMigrationRegistry = [
      {
        from_version: 1,
        to_version: 2,
        migrate(payload) {
          const obj = payload as Record<string, unknown>;
          return ok({
            ...obj,
            label: `${String(obj.label ?? "")} [v2]`,
          });
        },
      },
    ];

    it("migrates v1 -> v2 on load, stores pre_migration_backup, clears it on clear(), and blocks stale v1 tabs from overwriting v2", async () => {
      const idb = new IDBFactory();
      const dbName = "casaops-test-ac6";
      const bus = new MockBroadcastBus();

      const v1Adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName,
        schemaVersion: 1,
        validatePayload: validateSyntheticPayload,
        broadcastChannelFactory: bus.factory,
        tabId: "v1-tab",
      });

      await v1Adapter.save(makeSnapshot({ schema_version: 1, label: "Legacy Home" }), {
        now: "2026-04-01T10:00:00.000Z",
      });

      const v2Adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName,
        schemaVersion: 2,
        migrations: v1ToV2Migrations,
        validatePayload: validateSyntheticPayload,
        broadcastChannelFactory: bus.factory,
        tabId: "v2-tab",
        clock: () => "2026-04-02T10:00:00.000Z",
      });

      const v1Events: StorageChangeEvent[] = [];
      v1Adapter.subscribe((e) => v1Events.push(e));

      const loadedV2 = await v2Adapter.load();
      expect(loadedV2.ok).toBe(true);
      if (!loadedV2.ok) return;
      expect(loadedV2.value.migrated_from_version).toBe(1);
      expect(loadedV2.value.snapshot?.schema_version).toBe(2);
      expect(loadedV2.value.snapshot?.payload.label).toBe("Legacy Home [v2]");
      expect(loadedV2.value.meta.revision).toBe(2);

      // Broadcasted migration update
      expect(v1Events).toContainEqual({
        type: "SNAPSHOT_UPDATED",
        source_tab_id: "v2-tab",
        revision: 2,
        cause: "migration",
      });

      // Internal pre_migration_backup exists with raw v1 envelope
      const preMig = (await rawGet(idb, dbName, "snapshots", "pre_migration_backup")) as
        | Record<string, unknown>
        | undefined;
      expect(preMig).toBeDefined();
      expect(preMig?.from_version).toBe(1);
      expect(preMig?.original_revision).toBe(1);

      // Stale v1 tab is blocked from reading or overwriting v2 data
      const v1Load = await v1Adapter.load();
      expect(v1Load.ok).toBe(false);
      if (!v1Load.ok) {
        expect(v1Load.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
        expect(v1Load.error.found_version).toBe(2);
        expect(v1Load.error.supported_version).toBe(1);
      }

      const v1Save = await v1Adapter.save(
        makeSnapshot({ schema_version: 1, label: "Stale Write" }),
      );
      expect(v1Save.ok).toBe(false);
      if (!v1Save.ok) {
        expect(v1Save.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
      }

      const v1Preview = await v1Adapter.previewImport(
        JSON.stringify(makeSnapshot({ schema_version: 1, label: "V1 Import" })),
      );
      expect(v1Preview.ok).toBe(true);
      if (v1Preview.ok) {
        expect(v1Preview.value.current_state).toBe("unsupported_version");
        expect(v1Preview.value.current_schema_version).toBe(2);
      }

      const v1Commit = await v1Adapter.commitImport(
        JSON.stringify(makeSnapshot({ schema_version: 1, label: "V1 Import" })),
      );
      expect(v1Commit.ok).toBe(false);
      if (!v1Commit.ok) {
        expect(v1Commit.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
      }

      // Also verify v1 restorePreImportBackup cannot overwrite v2 current
      await rawPut(idb, dbName, "snapshots", "pre_import_backup", {
        envelope: makeSnapshot({ schema_version: 1, label: "Old V1 Backup" }),
        saved_at: "2026-04-01T10:00:00.000Z",
        kind: "pre_import_backup",
        original_revision: 1,
        original_first_modified_at: null,
        original_last_modified_at: "2026-04-01T10:00:00.000Z",
        original_last_exported_at: null,
        original_unexported_change_count: 0,
        original_nudge_dismissed_at: null,
        original_nudge_dismissed_change_count: null,
      });
      const v1Restore = await v1Adapter.restorePreImportBackup();
      expect(v1Restore.ok).toBe(false);
      if (!v1Restore.ok) {
        expect(v1Restore.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
      }

      // clear() deletes current, pre_import_backup, AND pre_migration_backup
      const cleared = await v2Adapter.clear({ expected_revision: 2 });
      expect(cleared.ok).toBe(true);
      expect(await rawGet(idb, dbName, "snapshots", "pre_migration_backup")).toBeUndefined();

      v1Adapter.close();
      v2Adapter.close();
    });

    it("guards load() migration with optimistic liveMeta.revision check and retries on concurrent tab edit", async () => {
      const baseIdb = new IDBFactory();
      const dbName = "casaops-test-ac6-race";

      const v1Adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: baseIdb,
        dbName,
        schemaVersion: 1,
        validatePayload: validateSyntheticPayload,
      });
      await v1Adapter.save(makeSnapshot({ schema_version: 1, label: "V1 Data" }), {
        now: "2026-04-01T10:00:00.000Z",
      });
      v1Adapter.close();

      let intercepted = false;
      const wrappedIdb = wrapIdbFactory(baseIdb, (tx, _storeNames, mode) => {
        if (!intercepted && mode === "readwrite") {
          intercepted = true;
          interceptGetResult(tx.objectStore("meta"), "state", (val) => {
            if (val && typeof val === "object") {
              return { ...(val as Record<string, unknown>), revision: 99 };
            }
            return val;
          });
        }
      });

      const v2TabB = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: wrappedIdb,
        dbName,
        schemaVersion: 2,
        migrations: v1ToV2Migrations,
        validatePayload: validateSyntheticPayload,
        clock: () => "2026-04-02T10:01:00.000Z",
      });

      const result = await v2TabB.load();
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.migrated_from_version).toBe(1);
        expect(result.value.snapshot?.payload.label).toBe("V1 Data [v2]");
      }
      expect(intercepted).toBe(true);
      v2TabB.close();
    });

    it("returns REVISION_CONFLICT when load() migration retries are exhausted and prefixes migration_failed issues with payload.", async () => {
      const baseIdb = new IDBFactory();
      const dbName = "casaops-test-ac6-exhausted";

      await rawPut(baseIdb, dbName, "snapshots", "current", {
        envelope: makeSnapshot({ schema_version: 1, label: "Race Target" }),
        saved_at: "2026-04-01T10:00:00.000Z",
      });
      await rawPut(baseIdb, dbName, "meta", "state", {
        revision: 1,
        first_modified_at: "2026-04-01T10:00:00.000Z",
        last_modified_at: "2026-04-01T10:00:00.000Z",
        last_exported_at: null,
        unexported_change_count: 1,
        nudge_dismissed_at: null,
        nudge_dismissed_change_count: null,
        payload_checksum: "0".repeat(64),
      });

      const alwaysDriftIdb = wrapIdbFactory(baseIdb, (tx, _storeNames, mode) => {
        if (mode === "readwrite") {
          interceptGetResult(tx.objectStore("meta"), "state", (val) => {
            if (val && typeof val === "object") {
              return { ...(val as Record<string, unknown>), revision: 42 };
            }
            return val;
          });
        }
      });

      const adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: alwaysDriftIdb,
        dbName,
        schemaVersion: 2,
        migrations: v1ToV2Migrations,
        validatePayload: validateSyntheticPayload,
      });

      const exhausted = await adapter.load();
      expect(exhausted.ok).toBe(false);
      if (!exhausted.ok) {
        expect(exhausted.error.code).toBe("REVISION_CONFLICT");
        expect(exhausted.error.expected_revision).toBe(1);
        expect(exhausted.error.actual_revision).toBe(42);
      }
      adapter.close();

      // Verify migration_failed prefixes payload-relative issues
      const failingMigrations: SnapshotMigrationRegistry = [
        {
          from_version: 1,
          to_version: 2,
          migrate() {
            return err([
              {
                code: "INVALID_FIELD",
                path: "items[0].title",
                message: "Bad title",
              },
            ]);
          },
        },
      ];

      const failingAdapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: baseIdb,
        dbName,
        schemaVersion: 2,
        migrations: failingMigrations,
        validatePayload: validateSyntheticPayload,
      });

      const failedLoad = await failingAdapter.load();
      expect(failedLoad.ok).toBe(false);
      if (!failedLoad.ok) {
        expect(failedLoad.error.code).toBe("MIGRATION_FAILED");
        expect(failedLoad.error.issues?.[0]?.path).toBe("payload.items[0].title");
      }

      // Verify lean seed normalization runs BEFORE v1 -> v2 migration
      const normalizer: PayloadNormalizer = (raw) => {
        const obj = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
        return {
          payload: {
            label: obj.label,
            items: obj.items ?? [],
            notes: obj.notes ?? null,
          },
          defaults_applied: obj.notes === undefined || obj.items === undefined,
          issues: [],
        };
      };

      const normV2Adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: new IDBFactory(),
        dbName: "casaops-test-ac6-norm",
        schemaVersion: 2,
        migrations: v1ToV2Migrations,
        normalizePayload: normalizer,
        validatePayload: validateSyntheticPayload,
      });

      const leanSeed = JSON.stringify({
        schema_version: 1,
        exported_at: "2026-04-01T10:00:00.000Z",
        payload: { label: "Lean Seed" },
      });
      const committedLean = await normV2Adapter.commitImport(leanSeed);
      expect(committedLean.ok).toBe(true);
      if (committedLean.ok) {
        expect(committedLean.value.normalized_defaults_applied).toBe(true);
        expect(committedLean.value.migrated_from_version).toBe(1);
        expect(committedLean.value.snapshot.payload.label).toBe("Lean Seed [v2]");
        expect(committedLean.value.snapshot.payload.notes).toBeNull();
      }

      failingAdapter.close();
      normV2Adapter.close();
    });
  });

  describe("AC-7: Best-effort exportJson, record_export: false, markExported, dismissBackupNudge & no-op save", () => {
    it("enforces maxJsonBytes, skips no-op save, supports record_export: false, markExported, and dismissBackupNudge", async () => {
      const idb = new IDBFactory();
      const adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName: "casaops-test-ac7",
        maxJsonBytes: 512,
        validatePayload: validateSyntheticPayload,
        clock: () => "2026-04-06T10:00:00.000Z",
        localDateClock: () => "2026-04-06",
      });

      // markExported on empty DB -> NOT_FOUND
      const emptyMark = await adapter.markExported();
      expect(emptyMark.ok).toBe(false);
      if (!emptyMark.ok) expect(emptyMark.error.code).toBe("NOT_FOUND");

      const tooBig = makeSnapshot({ label: "X".repeat(600) });
      const bigSave = await adapter.save(tooBig);
      expect(bigSave.ok).toBe(false);
      if (!bigSave.ok) {
        expect(bigSave.error.code).toBe("PAYLOAD_TOO_LARGE");
      }

      const snap = makeSnapshot({ label: "Compact Plan" });
      const firstSave = await adapter.save(snap, { now: "2026-04-06T09:00:00.000Z" });
      expect(firstSave.ok && firstSave.value.changed).toBe(true);

      // Stale expected_revision on save -> REVISION_CONFLICT
      const conflictSave = await adapter.save(makeSnapshot({ label: "Conflict" }), {
        expected_revision: 0,
      });
      expect(conflictSave.ok).toBe(false);
      if (!conflictSave.ok) {
        expect(conflictSave.error.code).toBe("REVISION_CONFLICT");
        expect(conflictSave.error.expected_revision).toBe(0);
        expect(conflictSave.error.actual_revision).toBe(1);
      }

      // No-op save skips write and unexported_change_count increment
      const noopSave = await adapter.save(snap, { now: "2026-04-06T09:05:00.000Z" });
      expect(noopSave.ok).toBe(true);
      if (noopSave.ok) {
        expect(noopSave.value.changed).toBe(false);
        expect(noopSave.value.revision).toBe(1);
        expect(noopSave.value.meta.unexported_change_count).toBe(1);
      }

      // exportJson({ record_export: false }) leaves metadata untouched
      const previewExport = await adapter.exportJson({
        now: "2026-04-06T09:10:00.000Z",
        local_date: "2026-04-06",
        record_export: false,
      });
      expect(previewExport.ok).toBe(true);
      if (previewExport.ok) {
        expect(previewExport.value.metadata_updated).toBe(false);
        expect(previewExport.value.meta.unexported_change_count).toBe(1);
        expect(previewExport.value.meta.last_exported_at).toBeNull();
      }

      // markExported with wrong expected_revision -> metadata_updated: false
      const staleMark = await adapter.markExported({
        expected_revision: 99,
        now: "2026-04-06T09:15:00.000Z",
      });
      expect(staleMark.ok).toBe(true);
      if (staleMark.ok) {
        expect(staleMark.value.metadata_updated).toBe(false);
      }

      // markExported with matching revision -> resets freshness without bumping revision
      const goodMark = await adapter.markExported({
        expected_revision: 1,
        now: "2026-04-06T09:15:00.000Z",
      });
      expect(goodMark.ok).toBe(true);
      if (goodMark.ok) {
        expect(goodMark.value.metadata_updated).toBe(true);
        expect(goodMark.value.meta.revision).toBe(1);
        expect(goodMark.value.meta.unexported_change_count).toBe(0);
        expect(goodMark.value.meta.last_exported_at).toBe("2026-04-06T09:15:00.000Z");
      }

      // dismissBackupNudge when unexported_change_count === 0 is a clean no-op
      const noopDismiss = await adapter.dismissBackupNudge("2026-04-06T09:20:00.000Z");
      expect(noopDismiss.ok).toBe(true);
      if (noopDismiss.ok) {
        expect(noopDismiss.value.nudge_dismissed_at).toBeNull();
      }

      adapter.close();
    });

    it("returns metadata_updated: false on exportJson when concurrent revision drifts or meta write hits QuotaExceededError", async () => {
      const baseIdb = new IDBFactory();
      const dbName = "casaops-test-ac7-best-effort";

      const seeder = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: baseIdb,
        dbName,
        validatePayload: validateSyntheticPayload,
      });
      await seeder.save(makeSnapshot({ label: "Urgent Data" }), {
        now: "2026-04-06T09:00:00.000Z",
      });
      seeder.close();

      // 1) Simulate concurrent revision drift before export's readwrite meta update
      const driftIdb = wrapIdbFactory(baseIdb, (tx, _storeNames, mode) => {
        if (mode === "readwrite") {
          interceptGetResult(tx.objectStore("meta"), "state", (val) => {
            if (val && typeof val === "object") {
              return { ...(val as Record<string, unknown>), revision: 5 };
            }
            return val;
          });
        }
      });

      const driftAdapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: driftIdb,
        dbName,
        validatePayload: validateSyntheticPayload,
      });
      const exported = await driftAdapter.exportJson({
        now: "2026-04-06T10:00:00.000Z",
        local_date: "2026-04-06",
      });
      expect(exported.ok).toBe(true);
      if (exported.ok) {
        expect(exported.value.metadata_updated).toBe(false);
        expect(exported.value.meta.revision).toBe(5);
        expect(exported.value.json).toContain("Urgent Data");
      }
      driftAdapter.close();

      // 2) Simulate QuotaExceededError on export's readwrite meta write
      const quotaIdb = wrapIdbFactory(baseIdb, (tx, _storeNames, mode) => {
        if (mode === "readwrite") {
          const metaStore = tx.objectStore("meta");
          metaStore.put = (() => {
            const fakeReq = {
              error: createNamedError("QuotaExceededError", "Disk full"),
              onerror: null as ((ev: Event) => void) | null,
              onsuccess: null as ((ev: Event) => void) | null,
            };
            queueMicrotask(() => {
              fakeReq.onerror?.(new Event("error"));
              tx.abort();
            });
            return fakeReq as unknown as IDBRequest<IDBValidKey>;
          }) as IDBObjectStore["put"];
        }
      });

      const quotaAdapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: quotaIdb,
        dbName,
        validatePayload: validateSyntheticPayload,
      });

      const exportedUnderQuota = await quotaAdapter.exportJson({
        now: "2026-04-06T10:05:00.000Z",
        local_date: "2026-04-06",
      });
      expect(exportedUnderQuota.ok).toBe(true);
      if (exportedUnderQuota.ok) {
        expect(exportedUnderQuota.value.metadata_updated).toBe(false);
        expect(exportedUnderQuota.value.json).toContain("Urgent Data");
      }

      // markExported also returns metadata_updated: false under QuotaExceededError
      const markedUnderQuota = await quotaAdapter.markExported({
        now: "2026-04-06T10:06:00.000Z",
      });
      expect(markedUnderQuota.ok).toBe(true);
      if (markedUnderQuota.ok) {
        expect(markedUnderQuota.value.metadata_updated).toBe(false);
      }

      quotaAdapter.close();
    });
  });

  describe("AC-8: BroadcastChannel, onversionchange, VersionError & onblocked timeout lifecycle", () => {
    it("broadcasts across tabs without self-echoes, handles throwing BroadcastChannel factory gracefully, and supports idempotent unsubscribe", async () => {
      const idb = new IDBFactory();
      const bus = new MockBroadcastBus();

      const tabA = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName: "casaops-test-ac8-bc",
        validatePayload: validateSyntheticPayload,
        broadcastChannelFactory: bus.factory,
        tabId: "tab-a",
      });
      const tabB = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName: "casaops-test-ac8-bc",
        validatePayload: validateSyntheticPayload,
        broadcastChannelFactory: bus.factory,
        tabId: "tab-b",
      });

      const eventsA: StorageChangeEvent[] = [];
      const eventsB: StorageChangeEvent[] = [];
      tabA.subscribe((e) => eventsA.push(e));
      const unsubB = tabB.subscribe((e) => eventsB.push(e));
      // Throwing listener does not break delivery to other listeners
      tabB.subscribe(() => {
        throw new Error("Listener failure");
      });

      await tabA.save(makeSnapshot({ label: "Broadcast Check" }), {
        now: "2026-04-07T10:00:00.000Z",
      });
      await tabA.clear({ expected_revision: 1 });

      expect(eventsA).toEqual([]);
      expect(eventsB).toEqual([
        { type: "SNAPSHOT_UPDATED", source_tab_id: "tab-a", revision: 1, cause: "save" },
        { type: "STORAGE_CLEARED", source_tab_id: "tab-a", revision: 2 },
      ]);

      // Idempotent unsubscribe
      unsubB();
      unsubB();
      eventsB.length = 0;
      await tabA.save(makeSnapshot({ label: "After Unsub" }), {
        now: "2026-04-07T10:05:00.000Z",
      });
      expect(eventsB).toEqual([]);

      // Throwing BroadcastChannel factory degrades gracefully
      const resilient = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName: "casaops-test-ac8-bc",
        validatePayload: validateSyntheticPayload,
        broadcastChannelFactory: () => {
          throw new Error("BroadcastChannel disabled");
        },
      });
      const loaded = await resilient.load();
      expect(loaded.ok).toBe(true);

      tabA.close();
      tabB.close();
      resilient.close();
    });

    it("handles db.onversionchange by closing handle, notifying local listeners directly, and maps VersionError to DATABASE_VERSION_MISMATCH", async () => {
      const idb = new IDBFactory();
      const dbName = "casaops-test-ac8-version";

      const v1Adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName,
        dbVersion: 1,
        validatePayload: validateSyntheticPayload,
      });

      const localEvents: StorageChangeEvent[] = [];
      v1Adapter.subscribe((e) => localEvents.push(e));

      // Open v1 connection
      const saveV1 = await v1Adapter.save(makeSnapshot({ label: "V1 Handle" }), {
        now: "2026-04-07T11:00:00.000Z",
      });
      expect(saveV1.ok).toBe(true);

      // Opening v2 triggers onversionchange on v1Adapter's open handle!
      const v2Adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName,
        dbVersion: 2,
        validatePayload: validateSyntheticPayload,
      });
      const loadV2 = await v2Adapter.load();
      expect(loadV2.ok).toBe(true);
      if (loadV2.ok) {
        expect(loadV2.value.snapshot?.payload.label).toBe("V1 Handle");
      }

      // v1Adapter received local DATABASE_VERSION_CHANGE event (not filtered by source_tab_id)
      expect(localEvents).toContainEqual({
        type: "DATABASE_VERSION_CHANGE",
        old_version: 1,
        new_version: 2,
      });

      // Subsequent operation on v1Adapter tries to reopen v1 against v2 DB -> VersionError -> DATABASE_VERSION_MISMATCH
      const mismatch = await v1Adapter.load();
      expect(mismatch.ok).toBe(false);
      if (!mismatch.ok) {
        expect(mismatch.error.code).toBe("DATABASE_VERSION_MISMATCH");
        expect(mismatch.error.cause_name).toBe("VersionError");
      }

      v1Adapter.close();
      v2Adapter.close();
    });

    it("resolves UPGRADE_BLOCKED after openBlockedTimeoutMs and immediately closes any late-arriving IDBDatabase handle", async () => {
      vi.useFakeTimers();
      try {
        interface FakeOpenReq {
          onblocked: ((ev: Event) => void) | null;
          onsuccess: ((ev: Event) => void) | null;
          onerror: ((ev: Event) => void) | null;
          onupgradeneeded: ((ev: Event) => void) | null;
          result: IDBDatabase;
          error: Error | null;
        }
        const holder: { req: FakeOpenReq | null } = { req: null };

        const lateCloseSpy = vi.fn();
        const fakeLateDb = {
          close: lateCloseSpy,
          onversionchange: null,
          onclose: null,
          objectStoreNames: { contains: () => true },
        } as unknown as IDBDatabase;

        const mockIdb = {
          open: vi.fn(() => {
            const req: FakeOpenReq = {
              onblocked: null,
              onsuccess: null,
              onerror: null,
              onupgradeneeded: null,
              result: fakeLateDb,
              error: null,
            };
            holder.req = req;
            queueMicrotask(() => {
              req.onblocked?.(new Event("blocked"));
            });
            return req as unknown as IDBOpenDBRequest;
          }),
        } as unknown as IDBFactory;

        const adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
          indexedDB: mockIdb,
          dbName: "casaops-test-ac8-blocked",
          dbVersion: 2,
          openBlockedTimeoutMs: 500,
          validatePayload: validateSyntheticPayload,
        });

        const loadPromise = adapter.load();
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(500);

        const result = await loadPromise;
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("UPGRADE_BLOCKED");
        }

        // Now simulate the other tab finally releasing the DB so onsuccess fires late
        expect(holder.req).not.toBeNull();
        holder.req?.onsuccess?.(new Event("success"));

        // Late-arriving IDBDatabase handle MUST be closed immediately so it never leaks as a zombie blocker!
        expect(lateCloseSpy).toHaveBeenCalledTimes(1);

        adapter.close();
      } finally {
        vi.useRealTimers();
      }
    });

    it("clears onblocked timer when open succeeds before timeout, handles new_version: null onversionchange, and cancels timer cleanly on close()", async () => {
      vi.useFakeTimers();
      try {
        interface FakeOpenReq {
          onblocked: ((ev: Event) => void) | null;
          onsuccess: ((ev: Event) => void) | null;
          onerror: ((ev: Event) => void) | null;
          onupgradeneeded: ((ev: Event) => void) | null;
          result: IDBDatabase;
          error: Error | null;
        }

        // Part A: onblocked fires then onsuccess arrives before timeout -> timer cleared, handle opens, then onversionchange(newVersion=null)
        const holderA: { req: FakeOpenReq | null } = { req: null };
        const fakeDbA = {
          close: vi.fn(),
          onversionchange: null as ((ev: IDBVersionChangeEvent) => void) | null,
          onclose: null as (() => void) | null,
          transaction: () => {
            const tx = {
              oncomplete: null as (() => void) | null,
              onerror: null as (() => void) | null,
              onabort: null as (() => void) | null,
              error: null,
              objectStore: () => ({
                get: () => {
                  const req = {
                    result: undefined,
                    error: null,
                    onsuccess: null as (() => void) | null,
                    onerror: null as (() => void) | null,
                  };
                  queueMicrotask(() => req.onsuccess?.());
                  return req;
                },
              }),
            };
            queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()));
            return tx;
          },
        } as unknown as IDBDatabase;

        const mockIdbA = {
          open: vi.fn(() => {
            const req: FakeOpenReq = {
              onblocked: null,
              onsuccess: null,
              onerror: null,
              onupgradeneeded: null,
              result: fakeDbA,
              error: null,
            };
            holderA.req = req;
            queueMicrotask(() => {
              req.onblocked?.(new Event("blocked"));
            });
            return req as unknown as IDBOpenDBRequest;
          }),
        } as unknown as IDBFactory;

        const adapterA = new IndexedDbStorageAdapter<SyntheticPayload>({
          indexedDB: mockIdbA,
          dbName: "casaops-unblocked-before-timeout",
          openBlockedTimeoutMs: 1000,
          validatePayload: validateSyntheticPayload,
        });
        const eventsA: StorageChangeEvent[] = [];
        adapterA.subscribe((e) => eventsA.push(e));

        const loadA = adapterA.load();
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(200);
        holderA.req?.onsuccess?.(new Event("success"));
        const resA = await loadA;
        expect(resA.ok).toBe(true);

        // Trigger onversionchange with newVersion === null (DB deleted) — listener remains registered
        fakeDbA.onversionchange?.({
          oldVersion: 1,
          newVersion: null,
        } as IDBVersionChangeEvent);
        expect(eventsA).toEqual([
          { type: "DATABASE_VERSION_CHANGE", old_version: 1, new_version: null },
        ]);
        adapterA.close();

        // Part B: close() cancels blocked timer and closes late handle
        const lateCloseSpy = vi.fn();
        const fakeLateDb = {
          close: lateCloseSpy,
          onversionchange: null,
          onclose: null,
        } as unknown as IDBDatabase;

        const holderB: { req: FakeOpenReq | null } = { req: null };
        const mockIdbB = {
          open: vi.fn(() => {
            const req: FakeOpenReq = {
              onblocked: null,
              onsuccess: null,
              onerror: null,
              onupgradeneeded: null,
              result: fakeLateDb,
              error: null,
            };
            holderB.req = req;
            queueMicrotask(() => {
              req.onblocked?.(new Event("blocked"));
            });
            return req as unknown as IDBOpenDBRequest;
          }),
        } as unknown as IDBFactory;

        const adapterB = new IndexedDbStorageAdapter<SyntheticPayload>({
          indexedDB: mockIdbB,
          dbName: "casaops-test-ac8-close-blocked",
          openBlockedTimeoutMs: 3000,
          validatePayload: validateSyntheticPayload,
        });

        const loadPromise = adapterB.load();
        await Promise.resolve();
        adapterB.close();

        const res = await loadPromise;
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("STORAGE_UNAVAILABLE");
        }

        holderB.req?.onsuccess?.(new Event("success"));
        expect(lateCloseSpy).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("resolves STORAGE_TIMEOUT when indexedDB.open hangs silently without onblocked, closes any late handle, and retries cleanly", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        interface FakeOpenReq {
          onblocked: ((ev: Event) => void) | null;
          onsuccess: ((ev: Event) => void) | null;
          onerror: ((ev: Event) => void) | null;
          onupgradeneeded: ((ev: IDBVersionChangeEvent) => void) | null;
          result: IDBDatabase;
          error: DOMException | null;
        }

        const lateCloseSpy = vi.fn();
        const lateDb = {
          close: lateCloseSpy,
          onversionchange: null,
          onclose: null,
        } as unknown as IDBDatabase;

        const realIdb = new IDBFactory();
        let attempt = 0;
        const firstHolder: { req: FakeOpenReq | null } = { req: null };
        const mockIdb = {
          open: vi.fn((name: string, version?: number) => {
            attempt += 1;
            if (attempt === 1) {
              const req: FakeOpenReq = {
                onblocked: null,
                onsuccess: null,
                onerror: null,
                onupgradeneeded: null,
                result: lateDb,
                error: null,
              };
              firstHolder.req = req;
              // Never fires onblocked, onsuccess, or onerror — mimics Chrome Android frozen-tab hang
              return req as unknown as IDBOpenDBRequest;
            }
            return realIdb.open(name, version);
          }),
        } as unknown as IDBFactory;

        const adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
          indexedDB: mockIdb,
          dbName: "casaops-test-silent-open-hang",
          openTimeoutMs: 1200,
          validatePayload: validateSyntheticPayload,
        });

        const firstLoad = adapter.load();
        await vi.advanceTimersByTimeAsync(1200);
        const firstRes = await firstLoad;

        expect(firstRes.ok).toBe(false);
        if (!firstRes.ok) {
          expect(firstRes.error.code).toBe("STORAGE_TIMEOUT");
          expect(firstRes.error.message).toContain("1200ms");
        }

        // Late-arriving handle from the timed-out open must be closed immediately
        firstHolder.req?.onsuccess?.(new Event("success"));
        expect(lateCloseSpy).toHaveBeenCalledTimes(1);

        // Retry after switching to real timers must open cleanly (dbPromise was cleared)
        vi.useRealTimers();
        const retryRes = await adapter.load();
        expect(retryRes.ok).toBe(true);
        if (retryRes.ok) {
          expect(retryRes.value.snapshot).toBeNull();
        }
        adapter.close();
      } finally {
        vi.useRealTimers();
      }
    });

    it("resolves STORAGE_TIMEOUT when an IndexedDB read or write transaction stalls, aborts tx, evicts cached DB, and retries cleanly", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const abortSpy = vi.fn();
        const closeStalledDbSpy = vi.fn();
        const stalledTx = {
          oncomplete: null as ((ev: Event) => void) | null,
          onerror: null as ((ev: Event) => void) | null,
          onabort: null as ((ev: Event) => void) | null,
          error: null,
          abort: abortSpy,
          objectStore: () => ({
            get: () => ({ onsuccess: null, onerror: null, result: undefined }),
            getKey: () => ({ onsuccess: null, onerror: null, result: undefined }),
            put: () => ({ onsuccess: null, onerror: null }),
            delete: () => ({ onsuccess: null, onerror: null }),
          }),
        };
        const txSpy = vi.fn(() => stalledTx);
        const stalledDb = {
          close: closeStalledDbSpy,
          onversionchange: null,
          onclose: null,
          transaction: txSpy,
        } as unknown as IDBDatabase;

        const realIdb = new IDBFactory();
        let openCount = 0;
        const mockIdb = {
          open: vi.fn((name: string, version?: number) => {
            openCount += 1;
            if (openCount === 1 || openCount === 2) {
              const req = {
                onblocked: null,
                onsuccess: null as ((ev: Event) => void) | null,
                onerror: null,
                onupgradeneeded: null,
                result: stalledDb,
                error: null,
              };
              queueMicrotask(() => {
                req.onsuccess?.(new Event("success"));
              });
              return req as unknown as IDBOpenDBRequest;
            }
            return realIdb.open(name, version);
          }),
        } as unknown as IDBFactory;

        const adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
          indexedDB: mockIdb,
          dbName: "casaops-test-tx-hang",
          transactionTimeoutMs: 800,
          validatePayload: validateSyntheticPayload,
        });

        // 1. Stalled readonly transaction on load()
        const loadPromise = adapter.load();
        await vi.waitFor(() => expect(txSpy).toHaveBeenCalledTimes(1));
        await vi.advanceTimersByTimeAsync(800);
        const loadRes = await loadPromise;
        expect(loadRes.ok).toBe(false);
        if (!loadRes.ok) {
          expect(loadRes.error.code).toBe("STORAGE_TIMEOUT");
        }
        expect(abortSpy).toHaveBeenCalledTimes(1);
        expect(closeStalledDbSpy).toHaveBeenCalledTimes(1);

        // 2. Stalled readwrite transaction on save() (wait for async sha256Hex + openDatabase first)
        const savePromise = adapter.save(makeSnapshot({ label: "Stalled Save" }));
        await vi.waitFor(() => expect(txSpy).toHaveBeenCalledTimes(2));
        await vi.advanceTimersByTimeAsync(800);
        const saveRes = await savePromise;
        expect(saveRes.ok).toBe(false);
        if (!saveRes.ok) {
          expect(saveRes.error.code).toBe("STORAGE_TIMEOUT");
        }
        expect(abortSpy).toHaveBeenCalledTimes(2);
        expect(closeStalledDbSpy).toHaveBeenCalledTimes(2);

        // 3. Cached DB was evicted, so next call opens a fresh healthy connection
        vi.useRealTimers();
        const healthySave = await adapter.save(makeSnapshot({ label: "Healthy Save" }));
        expect(healthySave.ok).toBe(true);
        adapter.close();
      } finally {
        vi.useRealTimers();
      }
    });

    it("releases cached IDBDatabase handle on visibilitychange (hidden), freeze, and pagehide, then transparently reopens on next op", async () => {
      const realIdb = new IDBFactory();
      const closeSpies: Array<ReturnType<typeof vi.fn>> = [];
      let openCount = 0;

      const wrappedIdb = {
        open: vi.fn((name: string, version?: number) => {
          openCount += 1;
          const req = realIdb.open(name, version);
          req.addEventListener("success", () => {
            const db = req.result;
            const origClose = db.close.bind(db);
            const spy = vi.fn(() => origClose());
            db.close = spy;
            closeSpies.push(spy);
          });
          return req;
        }),
      } as unknown as IDBFactory;

      const adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: wrappedIdb,
        dbName: "casaops-test-lifecycle-release",
        validatePayload: validateSyntheticPayload,
      });

      const originalVisibilityDescriptor = Object.getOwnPropertyDescriptor(
        document,
        "visibilityState",
      );
      const setVisibility = (state: "visible" | "hidden") => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: state,
        });
      };

      try {
        // Initial save opens handle #1
        const s1 = await adapter.save(makeSnapshot({ label: "Lifecycle Alpha" }));
        expect(s1.ok).toBe(true);
        expect(openCount).toBe(1);
        expect(closeSpies[0]).not.toHaveBeenCalled();

        // Hide tab -> idle connection #1 is released immediately
        setVisibility("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
        expect(closeSpies[0]).toHaveBeenCalledTimes(1);

        // Become visible and load -> transparently reopens handle #2
        setVisibility("visible");
        document.dispatchEvent(new Event("visibilitychange"));
        const l1 = await adapter.load();
        expect(l1.ok).toBe(true);
        expect(openCount).toBe(2);
        expect(closeSpies[1]).not.toHaveBeenCalled();

        // Freeze event -> releases handle #2
        document.dispatchEvent(new Event("freeze"));
        expect(closeSpies[1]).toHaveBeenCalledTimes(1);

        // Next load reopens handle #3 and keeps it open while visible (freeze did not poison releaseWhenIdle)
        const l2 = await adapter.load();
        expect(l2.ok).toBe(true);
        expect(openCount).toBe(3);
        expect(closeSpies[2]).not.toHaveBeenCalled();

        // Pagehide event -> releases handle #3
        window.dispatchEvent(new Event("pagehide"));
        expect(closeSpies[2]).toHaveBeenCalledTimes(1);

        // Verify data survived all releases intact
        const l3 = await adapter.load();
        expect(l3.ok).toBe(true);
        if (l3.ok) {
          expect(l3.value.snapshot?.payload.label).toBe("Lifecycle Alpha");
        }

        adapter.close();
      } finally {
        if (originalVisibilityDescriptor !== undefined) {
          Object.defineProperty(document, "visibilityState", originalVisibilityDescriptor);
        } else {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "visible",
          });
        }
      }
    });

    it("defers IDBDatabase release until active operations finish when visibilitychange (hidden) fires mid-op", async () => {
      const closeSpy = vi.fn();
      const txGate: { complete: (() => void) | null } = { complete: null };
      const pendingTx = {
        oncomplete: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
        onabort: null as ((ev: Event) => void) | null,
        error: null,
        abort: vi.fn(),
        objectStore: () => ({
          get: () => {
            const req = {
              onsuccess: null as ((ev: Event) => void) | null,
              onerror: null,
              result: undefined,
            };
            queueMicrotask(() => {
              req.onsuccess?.(new Event("success"));
            });
            return req;
          },
        }),
      };
      const fakeDb = {
        close: closeSpy,
        onversionchange: null,
        onclose: null,
        transaction: vi.fn(() => {
          txGate.complete = () => {
            pendingTx.oncomplete?.(new Event("complete"));
          };
          return pendingTx;
        }),
      } as unknown as IDBDatabase;

      const mockIdb = {
        open: vi.fn(() => {
          const req = {
            onblocked: null,
            onsuccess: null as ((ev: Event) => void) | null,
            onerror: null,
            onupgradeneeded: null,
            result: fakeDb,
            error: null,
          };
          queueMicrotask(() => {
            req.onsuccess?.(new Event("success"));
          });
          return req as unknown as IDBOpenDBRequest;
        }),
      } as unknown as IDBFactory;

      const adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: mockIdb,
        dbName: "casaops-test-deferred-release",
        validatePayload: validateSyntheticPayload,
      });

      const originalVisibilityDescriptor = Object.getOwnPropertyDescriptor(
        document,
        "visibilityState",
      );
      const setVisibility = (state: "visible" | "hidden") => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: state,
        });
      };

      try {
        const loadPromise = adapter.load();
        await vi.waitFor(() => expect(txGate.complete).not.toBeNull());

        // Tab becomes hidden while load() is still active -> must NOT close handle mid-op
        setVisibility("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
        expect(closeSpy).not.toHaveBeenCalled();

        // Once the active op completes, runSafe finally releases the handle immediately
        txGate.complete?.();
        const res = await loadPromise;
        expect(res.ok).toBe(true);
        expect(closeSpy).toHaveBeenCalledTimes(1);

        adapter.close();
      } finally {
        if (originalVisibilityDescriptor !== undefined) {
          Object.defineProperty(document, "visibilityState", originalVisibilityDescriptor);
        } else {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "visible",
          });
        }
      }
    });

    it("clears blockedTimer when onupgradeneeded begins after onblocked so active upgrades finish cleanly", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const fakeDb = {
          close: vi.fn(),
          onversionchange: null,
          onclose: null,
          objectStoreNames: { contains: () => true },
          transaction: vi.fn(() => {
            const tx = {
              oncomplete: null as ((ev: Event) => void) | null,
              onerror: null,
              onabort: null,
              error: null,
              abort: vi.fn(),
              objectStore: () => ({
                get: () => {
                  const req = {
                    onsuccess: null as ((ev: Event) => void) | null,
                    onerror: null,
                    result: undefined,
                  };
                  queueMicrotask(() => req.onsuccess?.(new Event("success")));
                  return req;
                },
              }),
            };
            queueMicrotask(() => tx.oncomplete?.(new Event("complete")));
            return tx;
          }),
        } as unknown as IDBDatabase;

        interface FakeOpenReq {
          onblocked: ((ev: Event) => void) | null;
          onsuccess: ((ev: Event) => void) | null;
          onerror: ((ev: Event) => void) | null;
          onupgradeneeded: ((ev: IDBVersionChangeEvent) => void) | null;
          result: IDBDatabase;
          error: DOMException | null;
        }
        const holder: { req: FakeOpenReq | null } = { req: null };
        const mockIdb = {
          open: vi.fn(() => {
            const req: FakeOpenReq = {
              onblocked: null,
              onsuccess: null,
              onerror: null,
              onupgradeneeded: null,
              result: fakeDb,
              error: null,
            };
            holder.req = req;
            return req as unknown as IDBOpenDBRequest;
          }),
        } as unknown as IDBFactory;

        const adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
          indexedDB: mockIdb,
          dbName: "casaops-test-blocked-to-upgrade",
          openBlockedTimeoutMs: 500,
          openTimeoutMs: 2000,
          transactionTimeoutMs: 3000,
          validatePayload: validateSyntheticPayload,
        });

        const loadPromise = adapter.load();
        // Blocking tab initially blocks open -> arms 500ms blockedTimer
        holder.req?.onblocked?.(new Event("blocked"));
        await vi.advanceTimersByTimeAsync(200);
        // Blocking tab closes -> onupgradeneeded begins (must clear blockedTimer!)
        holder.req?.onupgradeneeded?.({} as IDBVersionChangeEvent);
        // Advance past original 500ms blockedTimer -> must NOT fail with UPGRADE_BLOCKED
        await vi.advanceTimersByTimeAsync(600);
        holder.req?.onsuccess?.(new Event("success"));

        const res = await loadPromise;
        expect(res.ok).toBe(true);
        adapter.close();
      } finally {
        vi.useRealTimers();
      }
    });

    it("rejects invalid openTimeoutMs and transactionTimeoutMs options with INVALID_INPUT", async () => {
      const badOpen = new IndexedDbStorageAdapter<SyntheticPayload>({
        validatePayload: validateSyntheticPayload,
        openTimeoutMs: 0,
      });
      const badTx = new IndexedDbStorageAdapter<SyntheticPayload>({
        validatePayload: validateSyntheticPayload,
        transactionTimeoutMs: -50,
      });

      const r1 = await badOpen.load();
      const r2 = await badTx.load();
      expect(r1.ok).toBe(false);
      expect(r2.ok).toBe(false);
      if (!r1.ok) expect(r1.error.code).toBe("INVALID_INPUT");
      if (!r2.ok) expect(r2.error.code).toBe("INVALID_INPUT");
      badOpen.close();
      badTx.close();
    });

    it("covers save schema/payload validation, clear & commitImport & restore edge cases, and onupgradeneeded quota error", async () => {
      const idb = new IDBFactory();
      const dbName = "casaops-test-edge-cases";

      const adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName,
        schemaVersion: 2,
        validatePayload: validateSyntheticPayload,
      });

      // save() rejects older schema_version < 2, newer schema_version > 2, and invalid payload
      const olderSave = await adapter.save(makeSnapshot({ schema_version: 1 }));
      expect(olderSave.ok).toBe(false);
      if (!olderSave.ok) expect(olderSave.error.code).toBe("INVALID_SNAPSHOT");

      const newerSave = await adapter.save(makeSnapshot({ schema_version: 3 }));
      expect(newerSave.ok).toBe(false);
      if (!newerSave.ok) expect(newerSave.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");

      const badPayloadSave = await adapter.save(makeSnapshot({ schema_version: 2, label: "" }));
      expect(badPayloadSave.ok).toBe(false);
      if (!badPayloadSave.ok) {
        expect(badPayloadSave.error.code).toBe("INVALID_SNAPSHOT");
        expect(badPayloadSave.error.issues?.[0]?.path).toBe("payload.label");
      }

      // exportJson & restorePreImportBackup on empty DB -> NOT_FOUND
      const emptyExport = await adapter.exportJson();
      expect(emptyExport.ok).toBe(false);
      if (!emptyExport.ok) expect(emptyExport.error.code).toBe("NOT_FOUND");

      const emptyRestore = await adapter.restorePreImportBackup();
      expect(emptyRestore.ok).toBe(false);
      if (!emptyRestore.ok) expect(emptyRestore.error.code).toBe("NOT_FOUND");

      // dismissBackupNudge on empty DB -> clean no-op
      const emptyDismiss = await adapter.dismissBackupNudge("2026-04-08T10:00:00.000Z");
      expect(emptyDismiss.ok).toBe(true);
      if (emptyDismiss.ok) expect(emptyDismiss.value.nudge_dismissed_at).toBeNull();

      // Save valid v2 snapshot -> clear with wrong revision -> REVISION_CONFLICT
      await adapter.save(makeSnapshot({ schema_version: 2, label: "V2 Valid" }), {
        now: "2026-04-08T10:00:00.000Z",
      });
      const conflictClear = await adapter.clear({ expected_revision: 99 });
      expect(conflictClear.ok).toBe(false);
      if (!conflictClear.ok) expect(conflictClear.error.code).toBe("REVISION_CONFLICT");

      // commitImport with skip_pre_import_backup: true -> pre_import_backup_saved: false
      const skipped = await adapter.commitImport(
        JSON.stringify(makeSnapshot({ schema_version: 2, label: "Skipped Backup" })),
        { expected_revision: 1, skip_pre_import_backup: true, now: "2026-04-08T10:05:00.000Z" },
      );
      expect(skipped.ok).toBe(true);
      if (skipped.ok) expect(skipped.value.pre_import_backup_saved).toBe(false);

      // commitImport with wrong expected_revision -> REVISION_CONFLICT
      const conflictImport = await adapter.commitImport(
        JSON.stringify(makeSnapshot({ schema_version: 2, label: "Conflict Import" })),
        { expected_revision: 99 },
      );
      expect(conflictImport.ok).toBe(false);
      if (!conflictImport.ok) expect(conflictImport.error.code).toBe("REVISION_CONFLICT");

      // Create valid backup, then corrupt current -> restorePreImportBackup succeeds with swapped_backup_kind: null
      await adapter.commitImport(
        JSON.stringify(makeSnapshot({ schema_version: 2, label: "After Valid" })),
        { now: "2026-04-08T10:10:00.000Z" },
      );
      await rawPut(idb, dbName, "snapshots", "current", "corrupt-current-string");

      const conflictRestore = await adapter.restorePreImportBackup({ expected_revision: 99 });
      expect(conflictRestore.ok).toBe(false);
      if (!conflictRestore.ok) expect(conflictRestore.error.code).toBe("REVISION_CONFLICT");

      const restoredOverCorrupt = await adapter.restorePreImportBackup({
        now: "2026-04-08T10:15:00.000Z",
      });
      expect(restoredOverCorrupt.ok).toBe(true);
      if (restoredOverCorrupt.ok) {
        expect(restoredOverCorrupt.value.swapped_backup_kind).toBeNull();
        expect(restoredOverCorrupt.value.snapshot.payload.label).toBe("Skipped Backup");
      }

      adapter.close();

      // onupgradeneeded throwing QuotaExceededError maps to QUOTA_EXCEEDED
      const upgradeQuotaIdb = {
        open: () => {
          const fakeTx = { abort: vi.fn(), error: createNamedError("AbortError", "Aborted") };
          const req = {
            result: {
              objectStoreNames: { contains: () => false },
              createObjectStore: () => {
                throw createNamedError("QuotaExceededError", "Upgrade quota full");
              },
            },
            transaction: fakeTx,
            error: createNamedError("AbortError", "Aborted"),
            onupgradeneeded: null as ((ev: Event) => void) | null,
            onerror: null as ((ev: Event) => void) | null,
            onsuccess: null,
            onblocked: null,
          };
          queueMicrotask(() => {
            req.onupgradeneeded?.(new Event("upgradeneeded"));
            req.onerror?.(new Event("error"));
          });
          return req as unknown as IDBOpenDBRequest;
        },
      } as unknown as IDBFactory;

      const upgradeErrAdapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: upgradeQuotaIdb,
        dbName: "upgrade-quota",
        validatePayload: validateSyntheticPayload,
      });
      const upgradeRes = await upgradeErrAdapter.load();
      expect(upgradeRes.ok).toBe(false);
      if (!upgradeRes.ok) {
        expect(upgradeRes.error.code).toBe("QUOTA_EXCEEDED");
      }
      upgradeErrAdapter.close();
    });
  });

  describe("AC-9 & AC-14: v1 -> v2 upgrade with media store, complete error mapping & invalid inputs", () => {
    it("idempotently creates snapshots, meta, attachments on v1 and adds media store on v2 while preserving existing data", async () => {
      expect(CASAOPS_DB_NAME).toBe("casaops");
      expect(CASAOPS_DB_VERSION).toBe(2);
      expect(STORE_MEDIA).toBe("media");

      const idb = new IDBFactory();
      const dbName = "casaops-test-ac9-stores";

      const v1 = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName,
        dbVersion: 1,
        validatePayload: validateSyntheticPayload,
        clock: () => "2026-04-10T10:00:00.000Z",
      });
      const savedV1 = await v1.save(makeSnapshot({ label: "Preserved Across V2 Upgrade" }));
      expect(savedV1.ok).toBe(true);
      v1.close();

      const storesV1 = (await listObjectStores(idb, dbName, 1)).sort();
      expect(storesV1).toEqual(["attachments", "meta", "snapshots"]);

      // Upgrading v1 -> v2 creates "media" store while keeping existing snapshots, meta, and attachments untouched
      const v2 = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName,
        dbVersion: CASAOPS_DB_VERSION,
        validatePayload: validateSyntheticPayload,
      });
      const loadedV2 = await v2.load();
      expect(loadedV2.ok).toBe(true);
      if (loadedV2.ok) {
        expect(loadedV2.value.snapshot?.payload.label).toBe("Preserved Across V2 Upgrade");
        expect(loadedV2.value.meta.revision).toBe(1);
      }
      v2.close();

      const storesV2 = (await listObjectStores(idb, dbName, CASAOPS_DB_VERSION)).sort();
      expect(storesV2).toEqual(["attachments", "media", "meta", "snapshots"]);

      // Re-upgrading to v3 is idempotent
      const v3 = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName,
        dbVersion: 3,
        validatePayload: validateSyntheticPayload,
      });
      expect((await v3.load()).ok).toBe(true);
      v3.close();

      const storesV3 = (await listObjectStores(idb, dbName, 3)).sort();
      expect(storesV3).toEqual(["attachments", "media", "meta", "snapshots"]);
    });

    it("maps QuotaExceededError on openRequest, request.error, and tx.error to QUOTA_EXCEEDED", async () => {
      // 1) openRequest.error === QuotaExceededError
      const quotaOpenIdb = {
        open: () => {
          const req = {
            error: createNamedError("QuotaExceededError", "Open quota exceeded"),
            onerror: null as ((ev: Event) => void) | null,
            onsuccess: null,
            onupgradeneeded: null,
            onblocked: null,
          };
          queueMicrotask(() => req.onerror?.(new Event("error")));
          return req as unknown as IDBOpenDBRequest;
        },
      } as unknown as IDBFactory;

      const openQuotaAdapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: quotaOpenIdb,
        dbName: "quota-open",
        validatePayload: validateSyntheticPayload,
      });
      const openQuotaRes = await openQuotaAdapter.load();
      expect(openQuotaRes.ok).toBe(false);
      if (!openQuotaRes.ok) {
        expect(openQuotaRes.error.code).toBe("QUOTA_EXCEEDED");
      }
      openQuotaAdapter.close();

      // 2) request.error === QuotaExceededError while tx.error === AbortError
      const baseIdb1 = new IDBFactory();
      const reqQuotaIdb = wrapIdbFactory(baseIdb1, (tx, _storeNames, mode) => {
        if (mode === "readwrite") {
          const snapshotsStore = tx.objectStore("snapshots");
          snapshotsStore.put = (() => {
            const fakeReq = {
              error: createNamedError("QuotaExceededError", "Request quota full"),
              onerror: null as ((ev: Event) => void) | null,
              onsuccess: null,
            };
            queueMicrotask(() => {
              fakeReq.onerror?.(new Event("error"));
              tx.abort();
            });
            return fakeReq as unknown as IDBRequest<IDBValidKey>;
          }) as IDBObjectStore["put"];
        }
      });

      const reqQuotaAdapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: reqQuotaIdb,
        dbName: "quota-req",
        validatePayload: validateSyntheticPayload,
      });
      const res1 = await reqQuotaAdapter.save(makeSnapshot({ label: "Hit Request Quota" }));
      expect(res1.ok).toBe(false);
      if (!res1.ok) {
        expect(res1.error.code).toBe("QUOTA_EXCEEDED");
        expect(res1.error.cause_name).toBe("QuotaExceededError");
      }
      reqQuotaAdapter.close();

      // 3) tx.error === QuotaExceededError (without request.error)
      const baseIdb2 = new IDBFactory();
      const txQuotaIdb = wrapIdbFactory(baseIdb2, (tx, _storeNames, mode) => {
        if (mode === "readwrite") {
          const metaStore = tx.objectStore("meta");
          const origPut = metaStore.put.bind(metaStore);
          metaStore.put = ((value: unknown, key?: IDBValidKey) => {
            const req = origPut(value, key);
            Object.defineProperty(tx, "error", {
              configurable: true,
              get: () => createNamedError("QuotaExceededError", "Tx quota full"),
            });
            queueMicrotask(() => tx.abort());
            return req;
          }) as IDBObjectStore["put"];
        }
      });

      const txQuotaAdapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: txQuotaIdb,
        dbName: "quota-tx",
        validatePayload: validateSyntheticPayload,
      });
      const res2 = await txQuotaAdapter.save(makeSnapshot({ label: "Hit Tx Quota" }));
      expect(res2.ok).toBe(false);
      if (!res2.ok) {
        expect(res2.error.code).toBe("QUOTA_EXCEEDED");
      }
      txQuotaAdapter.close();
    });

    it("maps missing indexedDB, SecurityError, InvalidStateError, UnknownError, NotFoundError, post-close, and non-quota AbortError accurately", async () => {
      // Missing indexedDB (explicit null)
      const missingAdapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: null as unknown as IDBFactory,
        validatePayload: validateSyntheticPayload,
      });
      const missingRes = await missingAdapter.load();
      expect(missingRes.ok).toBe(false);
      if (!missingRes.ok) expect(missingRes.error.code).toBe("STORAGE_UNAVAILABLE");

      // Open errors: SecurityError, InvalidStateError, UnknownError, NotFoundError
      for (const errName of [
        "SecurityError",
        "InvalidStateError",
        "UnknownError",
        "NotFoundError",
      ]) {
        const failingIdb = {
          open: () => {
            throw createNamedError(errName, `Simulated ${errName}`);
          },
        } as unknown as IDBFactory;

        const adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
          indexedDB: failingIdb,
          validatePayload: validateSyntheticPayload,
        });
        const res = await adapter.load();
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("STORAGE_UNAVAILABLE");
          expect(res.error.cause_name).toBe(errName);
        }
      }

      // Non-quota AbortError on transaction -> TRANSACTION_ABORTED
      const baseIdb = new IDBFactory();
      const abortIdb = wrapIdbFactory(baseIdb, (tx, _storeNames, mode) => {
        if (mode === "readwrite") {
          const snapStore = tx.objectStore("snapshots");
          const origPut = snapStore.put.bind(snapStore);
          snapStore.put = ((val: unknown, key?: IDBValidKey) => {
            const req = origPut(val, key);
            queueMicrotask(() => tx.abort());
            return req;
          }) as IDBObjectStore["put"];
        }
      });

      const abortAdapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: abortIdb,
        dbName: "casaops-test-ac9-abort",
        validatePayload: validateSyntheticPayload,
      });
      const aborted = await abortAdapter.save(makeSnapshot({ label: "Will Abort" }));
      expect(aborted.ok).toBe(false);
      if (!aborted.ok) {
        expect(aborted.error.code).toBe("TRANSACTION_ABORTED");
      }

      // Post-close returns STORAGE_UNAVAILABLE
      abortAdapter.close();
      const postClose = await abortAdapter.getMetadata();
      expect(postClose.ok).toBe(false);
      if (!postClose.ok) {
        expect(postClose.error.code).toBe("STORAGE_UNAVAILABLE");
      }
    });

    it("returns INVALID_INPUT for invalid config options and invalid call arguments without ever rejecting", async () => {
      const badConfigs: Array<Record<string, unknown>> = [
        { validatePayload: validateSyntheticPayload, dbName: "   " },
        { validatePayload: validateSyntheticPayload, dbVersion: 0 },
        { validatePayload: validateSyntheticPayload, openBlockedTimeoutMs: -10 },
        { validatePayload: validateSyntheticPayload, schemaVersion: 0 },
        { validatePayload: validateSyntheticPayload, maxJsonBytes: 0 },
        { validatePayload: validateSyntheticPayload, tabId: "" },
        { validatePayload: "not-a-fn" },
        { validatePayload: validateSyntheticPayload, broadcastChannelFactory: "bad" },
      ];

      for (const cfg of badConfigs) {
        const badAdapter = new IndexedDbStorageAdapter<SyntheticPayload>(
          cfg as unknown as ConstructorParameters<
            typeof IndexedDbStorageAdapter<SyntheticPayload>
          >[0],
        );
        const res = await badAdapter.load();
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_INPUT");
        }
      }

      const idb = new IDBFactory();
      const adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName: "casaops-test-ac9-args",
        validatePayload: validateSyntheticPayload,
      });

      const badChecks: Array<Promise<Result<unknown, StorageError>>> = [
        adapter.save(makeSnapshot(), { expected_revision: -1 }),
        adapter.save(makeSnapshot(), { now: "not-a-timestamp" }),
        adapter.clear({ expected_revision: 1.5 }),
        adapter.dismissBackupNudge("bad-ts"),
        adapter.exportJson({ local_date: "2026/04/01" }),
        adapter.exportJson({ record_export: "yes" as unknown as boolean }),
        adapter.exportRawStoredJson({ local_date: "99-99-99" }),
        adapter.markExported({ expected_revision: -2 }),
        adapter.previewImport(123 as unknown as string),
        adapter.commitImport(null as unknown as string),
        adapter.commitImport("{}", { skip_pre_import_backup: "no" as unknown as boolean }),
        adapter.restorePreImportBackup({ expected_revision: Number.NaN }),
      ];

      for (const check of badChecks) {
        const res = await check;
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_INPUT");
        }
      }

      adapter.close();
    });
  });

  describe("Client-Side Sync Storage Hooks (AC-3, AC-5, AC-6)", () => {
    function makePartialWatermark(
      overrides?: Partial<Omit<SyncWatermark, "synced_local_revision" | "synced_payload_checksum">>,
    ): Omit<SyncWatermark, "synced_local_revision" | "synced_payload_checksum"> {
      return {
        household_id: overrides?.household_id ?? "hh-demo-01",
        household_name: overrides?.household_name ?? "Demo Household",
        base_sync_revision: overrides?.base_sync_revision ?? 3,
        last_synced_at: overrides?.last_synced_at ?? "2026-06-01T12:00:00.000Z",
        last_synced_by_uid:
          overrides?.last_synced_by_uid !== undefined
            ? overrides.last_synced_by_uid
            : "uid-member-a",
        last_synced_by_label:
          overrides?.last_synced_by_label !== undefined
            ? overrides.last_synced_by_label
            : "Member A",
      };
    }

    async function putRawMetaValue(
      idb: IDBFactory,
      dbName: string,
      key: string,
      value: unknown,
    ): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        const openReq = idb.open(dbName, CASAOPS_DB_VERSION);
        openReq.onerror = () => reject(openReq.error ?? new Error("Failed to open IDB"));
        openReq.onsuccess = () => {
          const db = openReq.result;
          const tx = db.transaction(["meta"], "readwrite");
          tx.objectStore("meta").put(value, key);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error ?? new Error("Failed to write meta key"));
          };
        };
      });
    }

    async function getDbVersion(idb: IDBFactory, dbName: string): Promise<number> {
      return new Promise<number>((resolve, reject) => {
        const openReq = idb.open(dbName);
        openReq.onerror = () => reject(openReq.error ?? new Error("Failed to open IDB"));
        openReq.onsuccess = () => {
          const db = openReq.result;
          const version = db.version;
          db.close();
          resolve(version);
        };
      });
    }

    it("AC-3: uses CASAOPS_DB_VERSION and self-heals corrupt sync_watermark to null without harming local data", async () => {
      const idb = new IDBFactory();
      const dbName = "casaops-test-sync-selfheal";
      const adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName,
        validatePayload: validateSyntheticPayload,
        clock: () => "2026-06-01T10:00:00.000Z",
      });

      const emptyWm = await adapter.getSyncWatermark();
      expect(emptyWm).toEqual(ok(null));

      const saved = await adapter.save(makeSnapshot({ label: "Local Plan" }));
      expect(saved.ok).toBe(true);
      adapter.close();

      expect(await getDbVersion(idb, dbName)).toBe(CASAOPS_DB_VERSION);

      const corruptValues: unknown[] = [
        "corrupt-string",
        42,
        { household_id: "", household_name: "Demo", base_sync_revision: 1 },
        {
          household_id: "hh-demo-01",
          household_name: "Demo",
          base_sync_revision: -1,
          synced_local_revision: 1,
          synced_payload_checksum: null,
          last_synced_at: "2026-06-01T10:00:00.000Z",
          last_synced_by_uid: null,
          last_synced_by_label: null,
        },
        {
          household_id: "hh-demo-01",
          household_name: "Demo",
          base_sync_revision: 1,
          synced_local_revision: 1,
          synced_payload_checksum: "not-a-sha256",
          last_synced_at: "2026-06-01T10:00:00.000Z",
          last_synced_by_uid: null,
          last_synced_by_label: null,
        },
      ];

      for (const corrupt of corruptValues) {
        await putRawMetaValue(idb, dbName, "sync_watermark", corrupt);
        const reopened = new IndexedDbStorageAdapter<SyntheticPayload>({
          indexedDB: idb,
          dbName,
          validatePayload: validateSyntheticPayload,
        });
        const wm = await reopened.getSyncWatermark();
        expect(wm).toEqual(ok(null));

        // Local household snapshot remains intact
        const loaded = await reopened.load();
        expect(loaded.ok).toBe(true);
        if (loaded.ok) {
          expect(loaded.value.snapshot?.payload.label).toBe("Local Plan");
        }
        reopened.close();
      }
    });

    it("AC-3: applyRemoteSnapshot atomically writes remote snapshot, bumps revision, mirrors meta, computes checksum pre-tx, and broadcasts remote_sync", async () => {
      const idb = new IDBFactory();
      const bus = new MockBroadcastBus();
      const eventsLog: string[] = [];

      const wrappedIdb = wrapIdbFactory(idb, (_tx, _stores, mode) => {
        if (mode === "readwrite") {
          eventsLog.push("tx:readwrite:open");
        }
      });

      const tabA = new IndexedDbStorageAdapter<SyntheticPayload, SyntheticSummary>({
        indexedDB: wrappedIdb,
        dbName: "casaops-test-sync-apply-clean",
        validatePayload: validateSyntheticPayload,
        summarizePayload: summarizeSyntheticPayload,
        broadcastChannelFactory: bus.factory,
        tabId: "tab-a",
        clock: () => "2026-06-01T12:05:00.000Z",
      });
      const tabB = new IndexedDbStorageAdapter<SyntheticPayload, SyntheticSummary>({
        indexedDB: idb,
        dbName: "casaops-test-sync-apply-clean",
        validatePayload: validateSyntheticPayload,
        summarizePayload: summarizeSyntheticPayload,
        broadcastChannelFactory: bus.factory,
        tabId: "tab-b",
      });

      const eventsA: StorageChangeEvent[] = [];
      const eventsB: StorageChangeEvent[] = [];
      tabA.subscribe((e) => eventsA.push(e));
      tabB.subscribe((e) => eventsB.push(e));

      const remoteSnap = makeSnapshot({
        label: "Cloud Household Snapshot",
        exported_at: "2026-06-01T11:55:00.000Z",
        items: [{ id: "t-cloud", title: "Order tile samples", status: "open" }],
      });
      const expectedChecksum = await sha256Hex(canonicalStringify(remoteSnap.payload));

      // Spy on crypto.subtle.digest if available to prove checksum completes BEFORE readwrite tx opens
      const subtle = globalThis.crypto?.subtle;
      const digestSpy =
        subtle !== undefined
          ? vi.spyOn(subtle, "digest").mockImplementation(async (algo, data) => {
              eventsLog.push("crypto:digest:start");
              const res = await SubtleCrypto.prototype.digest.call(subtle, algo, data);
              eventsLog.push("crypto:digest:end");
              return res;
            })
          : null;

      const applied = await tabA.applyRemoteSnapshot(
        remoteSnap,
        makePartialWatermark({ base_sync_revision: 7, last_synced_at: "2026-06-01T12:00:00.000Z" }),
        {
          expected_local_revision: 0,
          save_pre_import_backup: true,
          now: "2026-06-01T12:05:00.000Z",
        },
      );

      digestSpy?.mockRestore();

      expect(applied.ok).toBe(true);
      if (!applied.ok) return;

      if (digestSpy !== null) {
        const digestEndIdx = eventsLog.indexOf("crypto:digest:end");
        const txOpenIdx = eventsLog.indexOf("tx:readwrite:open");
        expect(digestEndIdx).toBeGreaterThanOrEqual(0);
        expect(txOpenIdx).toBeGreaterThan(digestEndIdx);
      }

      // Empty store had no displaced local data, so pre_import_backup_saved is false
      expect(applied.value.pre_import_backup_saved).toBe(false);
      expect(applied.value.meta.revision).toBe(1);
      expect(applied.value.meta.unexported_change_count).toBe(1);
      expect(applied.value.meta.first_modified_at).toBe("2026-06-01T12:05:00.000Z");
      expect(applied.value.meta.last_modified_at).toBe("2026-06-01T12:05:00.000Z");
      expect(applied.value.meta.nudge_dismissed_at).toBeNull();
      expect(applied.value.meta.nudge_dismissed_change_count).toBeNull();
      expect(applied.value.meta.base_sync_revision).toBe(7);
      expect(applied.value.meta.last_synced_at).toBe("2026-06-01T12:00:00.000Z");
      expect(applied.value.meta.payload_checksum).toBe(expectedChecksum);
      expect(applied.value.watermark).toEqual({
        household_id: "hh-demo-01",
        household_name: "Demo Household",
        base_sync_revision: 7,
        synced_local_revision: 1,
        synced_payload_checksum: expectedChecksum,
        last_synced_at: "2026-06-01T12:00:00.000Z",
        last_synced_by_uid: "uid-member-a",
        last_synced_by_label: "Member A",
      });

      const persistedWm = await tabB.getSyncWatermark();
      expect(persistedWm).toEqual(ok(applied.value.watermark));

      const loadedB = await tabB.load();
      expect(loadedB.ok).toBe(true);
      if (loadedB.ok) {
        expect(loadedB.value.snapshot?.payload.label).toBe("Cloud Household Snapshot");
        expect(loadedB.value.meta.revision).toBe(1);
        expect(loadedB.value.meta.base_sync_revision).toBe(7);
      }

      // Broadcast reaches sibling tabB only (no self-echo on tabA)
      expect(eventsA).toHaveLength(0);
      expect(eventsB).toEqual([
        {
          type: "SNAPSHOT_UPDATED",
          source_tab_id: "tab-a",
          revision: 1,
          cause: "remote_sync",
        },
      ]);

      tabA.close();
      tabB.close();
    });

    it("AC-3, AC-5 & AC-10: applyRemoteSnapshot saves displaced local snapshot to pre_import_backup iff save_pre_import_backup is true, preserves backup freshness/nudge metadata, and honors expected_local_revision", async () => {
      const idb = new IDBFactory();
      const adapter = new IndexedDbStorageAdapter<SyntheticPayload, SyntheticSummary>({
        indexedDB: idb,
        dbName: "casaops-test-sync-apply-backup",
        validatePayload: validateSyntheticPayload,
        summarizePayload: summarizeSyntheticPayload,
      });

      const localSnap = makeSnapshot({ label: "Local Displaced Work" });
      const saved = await adapter.save(localSnap, { now: "2026-06-01T09:00:00.000Z" });
      expect(saved.ok).toBe(true);
      if (!saved.ok) return;
      expect(saved.value.revision).toBe(1);

      // Dismiss nudge after local edit so we can verify remote pulls preserve dismissal metadata
      const dismissed = await adapter.dismissBackupNudge("2026-06-01T09:30:00.000Z");
      expect(dismissed.ok).toBe(true);

      // Optimistic conflict: wrong expected_local_revision aborts cleanly without side effects
      const conflictRes = await adapter.applyRemoteSnapshot(
        makeSnapshot({ label: "Conflicting Cloud" }),
        makePartialWatermark({ base_sync_revision: 4 }),
        { expected_local_revision: 0, save_pre_import_backup: true },
      );
      expect(conflictRes.ok).toBe(false);
      if (!conflictRes.ok) {
        expect(conflictRes.error.code).toBe("REVISION_CONFLICT");
        expect(conflictRes.error.expected_revision).toBe(0);
        expect(conflictRes.error.actual_revision).toBe(1);
      }
      expect(await adapter.getSyncWatermark()).toEqual(ok(null));
      expect(await adapter.getPreImportBackupSummary()).toEqual(ok(null));

      // Apply remote WITH save_pre_import_backup: true
      const cloudSnap1 = makeSnapshot({ label: "Cloud Overwrite V1" });
      const appliedWithBackup = await adapter.applyRemoteSnapshot(
        cloudSnap1,
        makePartialWatermark({ base_sync_revision: 4 }),
        {
          expected_local_revision: 1,
          save_pre_import_backup: true,
          now: "2026-06-01T10:00:00.000Z",
        },
      );
      expect(appliedWithBackup.ok).toBe(true);
      if (!appliedWithBackup.ok) return;
      expect(appliedWithBackup.value.pre_import_backup_saved).toBe(true);
      expect(appliedWithBackup.value.meta.revision).toBe(2);
      expect(appliedWithBackup.value.meta.unexported_change_count).toBe(2);
      expect(appliedWithBackup.value.meta.first_modified_at).toBe("2026-06-01T09:00:00.000Z");
      expect(appliedWithBackup.value.meta.last_modified_at).toBe("2026-06-01T10:00:00.000Z");
      expect(appliedWithBackup.value.meta.nudge_dismissed_at).toBe("2026-06-01T09:30:00.000Z");
      expect(appliedWithBackup.value.meta.nudge_dismissed_change_count).toBe(1);

      const backupSummary = await adapter.getPreImportBackupSummary();
      expect(backupSummary.ok).toBe(true);
      if (backupSummary.ok) {
        expect(backupSummary.value?.kind).toBe("pre_import_backup");
        expect(backupSummary.value?.original_revision).toBe(1);
        expect(backupSummary.value?.summary?.label).toBe("Local Displaced Work");
      }

      // Clean background pull with save_pre_import_backup: false leaves existing pre_import_backup intact
      // and continues incrementing unexported_change_count while preserving first_modified_at & nudge_dismissed_*
      const cloudSnap2 = makeSnapshot({ label: "Cloud Background Pull V2" });
      const appliedNoBackup = await adapter.applyRemoteSnapshot(
        cloudSnap2,
        makePartialWatermark({ base_sync_revision: 5 }),
        {
          expected_local_revision: 2,
          save_pre_import_backup: false,
          now: "2026-06-01T11:00:00.000Z",
        },
      );
      expect(appliedNoBackup.ok).toBe(true);
      if (!appliedNoBackup.ok) return;
      expect(appliedNoBackup.value.pre_import_backup_saved).toBe(false);
      expect(appliedNoBackup.value.meta.revision).toBe(3);
      expect(appliedNoBackup.value.meta.unexported_change_count).toBe(3);
      expect(appliedNoBackup.value.meta.first_modified_at).toBe("2026-06-01T09:00:00.000Z");
      expect(appliedNoBackup.value.meta.last_modified_at).toBe("2026-06-01T11:00:00.000Z");
      expect(appliedNoBackup.value.meta.nudge_dismissed_at).toBe("2026-06-01T09:30:00.000Z");
      expect(appliedNoBackup.value.meta.nudge_dismissed_change_count).toBe(1);

      // Restoring pre_import_backup recovers the displaced local work
      const restored = await adapter.restorePreImportBackup({ now: "2026-06-01T11:30:00.000Z" });
      expect(restored.ok).toBe(true);
      if (restored.ok) {
        expect(restored.value.snapshot.payload.label).toBe("Local Displaced Work");
        expect(restored.value.restored_from_kind).toBe("pre_import_backup");
      }

      adapter.close();
    });

    it("AC-6: applyRemoteSnapshot migrates older remote snapshots and rejects newer/invalid/malformed snapshots or invalid watermarks without mutating local storage", async () => {
      const idb = new IDBFactory();
      const v1ToV2: SnapshotMigrationRegistry = [
        {
          from_version: 1,
          to_version: 2,
          migrate(payload: unknown) {
            const p = payload as SyntheticPayload;
            if (p.label === "FAIL_MIGRATION") {
              return err([
                {
                  code: "MIGRATION_STEP_FAILED",
                  path: "label",
                  message: "Forced migration failure",
                },
              ]);
            }
            return ok({ ...p, notes: `migrated:${p.notes ?? "none"}` });
          },
        },
      ];

      const adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName: "casaops-test-sync-migrate",
        validatePayload: validateSyntheticPayload,
        migrations: v1ToV2,
        schemaVersion: 2,
        maxJsonBytes: 4096,
      });

      // Seed valid v2 local data
      const seed = await adapter.save(makeSnapshot({ schema_version: 2, label: "Local V2" }));
      expect(seed.ok).toBe(true);

      // 1. Reject schema_version > supported (v3)
      const newerRes = await adapter.applyRemoteSnapshot(
        makeSnapshot({ schema_version: 3, label: "Future V3" }),
        makePartialWatermark(),
      );
      expect(newerRes.ok).toBe(false);
      if (!newerRes.ok) {
        expect(newerRes.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
        expect(newerRes.error.found_version).toBe(3);
        expect(newerRes.error.supported_version).toBe(2);
      }

      // 2. Reject invalid payload
      const invalidPayloadRes = await adapter.applyRemoteSnapshot(
        makeSnapshot({ schema_version: 2, label: "" }),
        makePartialWatermark(),
      );
      expect(invalidPayloadRes.ok).toBe(false);
      if (!invalidPayloadRes.ok) {
        expect(invalidPayloadRes.error.code).toBe("INVALID_SNAPSHOT");
      }

      // 3. Reject failed migration
      const failMigRes = await adapter.applyRemoteSnapshot(
        makeSnapshot({ schema_version: 1, label: "FAIL_MIGRATION" }),
        makePartialWatermark(),
      );
      expect(failMigRes.ok).toBe(false);
      if (!failMigRes.ok) {
        expect(failMigRes.error.code).toBe("MIGRATION_FAILED");
      }

      // 4. Reject invalid watermark input (blank id & non-object)
      const badWmRes = await adapter.applyRemoteSnapshot(
        makeSnapshot({ schema_version: 2, label: "Valid V2" }),
        makePartialWatermark({ household_id: "   " }),
      );
      expect(badWmRes.ok).toBe(false);
      if (!badWmRes.ok) {
        expect(badWmRes.error.code).toBe("INVALID_INPUT");
      }

      const nullWmRes = await adapter.applyRemoteSnapshot(
        makeSnapshot({ schema_version: 2, label: "Valid V2" }),
        null as unknown as Omit<SyncWatermark, "synced_local_revision" | "synced_payload_checksum">,
      );
      expect(nullWmRes.ok).toBe(false);
      if (!nullWmRes.ok) {
        expect(nullWmRes.error.code).toBe("INVALID_INPUT");
      }

      // 4b. Reject oversized payload
      const oversizedRes = await adapter.applyRemoteSnapshot(
        makeSnapshot({ schema_version: 2, label: "Oversized", notes: "x".repeat(5000) }),
        makePartialWatermark(),
      );
      expect(oversizedRes.ok).toBe(false);
      if (!oversizedRes.ok) {
        expect(oversizedRes.error.code).toBe("PAYLOAD_TOO_LARGE");
      }

      // Verify local storage was never mutated by any rejected call
      const afterRejects = await adapter.load();
      expect(afterRejects.ok).toBe(true);
      if (afterRejects.ok) {
        expect(afterRejects.value.snapshot?.payload.label).toBe("Local V2");
        expect(afterRejects.value.meta.revision).toBe(1);
      }
      expect(await adapter.getSyncWatermark()).toEqual(ok(null));

      // 5. Migrate older v1 remote snapshot cleanly before validation & checksum
      const olderRemote = makeSnapshot({ schema_version: 1, label: "Remote V1", notes: "v1-note" });
      const migratedApplied = await adapter.applyRemoteSnapshot(
        olderRemote,
        makePartialWatermark({ base_sync_revision: 9 }),
      );
      expect(migratedApplied.ok).toBe(true);
      if (!migratedApplied.ok) return;

      expect(migratedApplied.value.snapshot.schema_version).toBe(2);
      expect(migratedApplied.value.snapshot.payload.notes).toBe("migrated:v1-note");
      const migratedChecksum = await sha256Hex(
        canonicalStringify(migratedApplied.value.snapshot.payload),
      );
      expect(migratedApplied.value.watermark.synced_payload_checksum).toBe(migratedChecksum);
      expect(migratedApplied.value.meta.payload_checksum).toBe(migratedChecksum);

      adapter.close();
    });

    it("AC-3: updateSyncWatermark updates/clears watermark atomically without bumping revision or unexported_change_count and broadcasts sync_watermark_updated", async () => {
      const idb = new IDBFactory();
      const bus = new MockBroadcastBus();
      const tabA = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName: "casaops-test-sync-update-wm",
        validatePayload: validateSyntheticPayload,
        broadcastChannelFactory: bus.factory,
        tabId: "tab-a",
      });
      const tabB = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName: "casaops-test-sync-update-wm",
        validatePayload: validateSyntheticPayload,
        broadcastChannelFactory: bus.factory,
        tabId: "tab-b",
      });

      const eventsA: StorageChangeEvent[] = [];
      const eventsB: StorageChangeEvent[] = [];
      tabA.subscribe((e) => eventsA.push(e));
      tabB.subscribe((e) => eventsB.push(e));

      const saved = await tabA.save(makeSnapshot({ label: "Local Edits" }), {
        now: "2026-06-01T10:00:00.000Z",
      });
      expect(saved.ok).toBe(true);
      if (!saved.ok) return;
      const checksum = saved.value.meta.payload_checksum;
      eventsB.length = 0;

      const wm: SyncWatermark = {
        household_id: "hh-demo-01",
        household_name: "Demo Household",
        base_sync_revision: 12,
        synced_local_revision: 1,
        synced_payload_checksum: checksum,
        last_synced_at: "2026-06-01T10:15:00.000Z",
        last_synced_by_uid: "uid-member-a",
        last_synced_by_label: "Member A",
      };

      // Wrong expected_local_revision -> REVISION_CONFLICT
      const conflict = await tabA.updateSyncWatermark(wm, { expected_local_revision: 99 });
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.error.code).toBe("REVISION_CONFLICT");
        expect(conflict.error.expected_revision).toBe(99);
        expect(conflict.error.actual_revision).toBe(1);
      }

      // Invalid watermark -> INVALID_INPUT
      const invalidWm = await tabA.updateSyncWatermark({ ...wm, base_sync_revision: -5 });
      expect(invalidWm.ok).toBe(false);
      if (!invalidWm.ok) {
        expect(invalidWm.error.code).toBe("INVALID_INPUT");
      }

      // Valid update does NOT bump revision or unexported_change_count
      const updated = await tabA.updateSyncWatermark(wm, { expected_local_revision: 1 });
      expect(updated.ok).toBe(true);
      if (!updated.ok) return;
      expect(updated.value.revision).toBe(1);
      expect(updated.value.unexported_change_count).toBe(1);
      expect(updated.value.base_sync_revision).toBe(12);
      expect(updated.value.last_synced_at).toBe("2026-06-01T10:15:00.000Z");

      expect(await tabB.getSyncWatermark()).toEqual(ok(wm));
      const metaAfterSet = await tabB.getMetadata();
      expect(metaAfterSet.ok).toBe(true);
      if (metaAfterSet.ok) {
        expect(metaAfterSet.value.revision).toBe(1);
        expect(metaAfterSet.value.base_sync_revision).toBe(12);
        expect(metaAfterSet.value.last_synced_at).toBe("2026-06-01T10:15:00.000Z");
      }
      expect(eventsA).toHaveLength(0);
      expect(eventsB).toEqual([
        {
          type: "METADATA_UPDATED",
          source_tab_id: "tab-a",
          revision: 1,
          cause: "sync_watermark_updated",
        },
      ]);

      // Clearing watermark with null removes sync_watermark, sets base_sync_revision: null, preserves last_synced_at
      eventsB.length = 0;
      const cleared = await tabA.updateSyncWatermark(null, { expected_local_revision: 1 });
      expect(cleared.ok).toBe(true);
      if (!cleared.ok) return;
      expect(cleared.value.revision).toBe(1);
      expect(cleared.value.unexported_change_count).toBe(1);
      expect(cleared.value.base_sync_revision).toBeNull();
      expect(cleared.value.last_synced_at).toBe("2026-06-01T10:15:00.000Z");

      const metaAfterClear = await tabB.getMetadata();
      expect(metaAfterClear.ok).toBe(true);
      if (metaAfterClear.ok) {
        expect(metaAfterClear.value.base_sync_revision).toBeNull();
        expect(metaAfterClear.value.last_synced_at).toBe("2026-06-01T10:15:00.000Z");
      }

      expect(await tabB.getSyncWatermark()).toEqual(ok(null));
      expect(eventsB).toEqual([
        {
          type: "METADATA_UPDATED",
          source_tab_id: "tab-a",
          revision: 1,
          cause: "sync_watermark_updated",
        },
      ]);

      tabA.close();
      tabB.close();
    });

    it("AC-5: savePreImportBackup persists validated/migrated displaced snapshot without mutating current or revision and broadcasts pre_import_backup_saved", async () => {
      const idb = new IDBFactory();
      const bus = new MockBroadcastBus();
      const v1ToV2: SnapshotMigrationRegistry = [
        {
          from_version: 1,
          to_version: 2,
          migrate(payload: unknown) {
            const p = payload as SyntheticPayload;
            return ok({ ...p, notes: `migrated-backup:${p.notes ?? "none"}` });
          },
        },
      ];

      const tabA = new IndexedDbStorageAdapter<SyntheticPayload, SyntheticSummary>({
        indexedDB: idb,
        dbName: "casaops-test-sync-save-backup",
        validatePayload: validateSyntheticPayload,
        summarizePayload: summarizeSyntheticPayload,
        migrations: v1ToV2,
        schemaVersion: 2,
        broadcastChannelFactory: bus.factory,
        tabId: "tab-a",
      });
      const tabB = new IndexedDbStorageAdapter<SyntheticPayload, SyntheticSummary>({
        indexedDB: idb,
        dbName: "casaops-test-sync-save-backup",
        validatePayload: validateSyntheticPayload,
        summarizePayload: summarizeSyntheticPayload,
        migrations: v1ToV2,
        schemaVersion: 2,
        broadcastChannelFactory: bus.factory,
        tabId: "tab-b",
      });

      const eventsB: StorageChangeEvent[] = [];
      tabB.subscribe((e) => eventsB.push(e));

      const savedLocal = await tabA.save(
        makeSnapshot({ schema_version: 2, label: "Kept Local Version" }),
        { now: "2026-06-01T09:00:00.000Z" },
      );
      expect(savedLocal.ok).toBe(true);
      eventsB.length = 0;

      // Rejects invalid & unsupported-version snapshots without mutating backup slot
      const badBackup = await tabA.savePreImportBackup(
        makeSnapshot({ schema_version: 2, label: "" }),
      );
      expect(badBackup.ok).toBe(false);
      if (!badBackup.ok) {
        expect(badBackup.error.code).toBe("INVALID_SNAPSHOT");
      }

      const futureBackup = await tabA.savePreImportBackup(
        makeSnapshot({ schema_version: 3, label: "Future Cloud" }),
      );
      expect(futureBackup.ok).toBe(false);
      if (!futureBackup.ok) {
        expect(futureBackup.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
      }

      // Save displaced v1 cloud snapshot -> migrated to v2, stored in pre_import_backup
      const displacedCloud = makeSnapshot({
        schema_version: 1,
        label: "Displaced Cloud Copy",
        exported_at: "2026-06-01T09:30:00.000Z",
        notes: "cloud",
      });
      const saveBackupRes = await tabA.savePreImportBackup(displacedCloud, {
        now: "2026-06-01T10:00:00.000Z",
      });
      expect(saveBackupRes).toEqual(ok(undefined));

      // Current snapshot & revision remain completely unchanged
      const loaded = await tabA.load();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) {
        expect(loaded.value.snapshot?.payload.label).toBe("Kept Local Version");
        expect(loaded.value.meta.revision).toBe(1);
        expect(loaded.value.meta.unexported_change_count).toBe(1);
      }

      // Broadcasted to sibling tab
      expect(eventsB).toEqual([
        {
          type: "METADATA_UPDATED",
          source_tab_id: "tab-a",
          revision: 1,
          cause: "pre_import_backup_saved",
        },
      ]);

      // Summary & Restore Previous Data work symmetrically
      const summary = await tabB.getPreImportBackupSummary();
      expect(summary.ok).toBe(true);
      if (summary.ok) {
        expect(summary.value?.kind).toBe("pre_import_backup");
        expect(summary.value?.saved_at).toBe("2026-06-01T10:00:00.000Z");
        expect(summary.value?.summary?.label).toBe("Displaced Cloud Copy");
      }

      const restored = await tabB.restorePreImportBackup({ now: "2026-06-01T10:05:00.000Z" });
      expect(restored.ok).toBe(true);
      if (restored.ok) {
        expect(restored.value.snapshot.schema_version).toBe(2);
        expect(restored.value.snapshot.payload.label).toBe("Displaced Cloud Copy");
        expect(restored.value.snapshot.payload.notes).toBe("migrated-backup:cloud");
        expect(restored.value.swapped_backup_kind).toBe("post_restore_redo");
      }

      tabA.close();
      tabB.close();
    });

    it("AC-3: clear() atomically removes sync_watermark inside the same transaction and handles post-close errors", async () => {
      const idb = new IDBFactory();
      const adapter = new IndexedDbStorageAdapter<SyntheticPayload>({
        indexedDB: idb,
        dbName: "casaops-test-sync-clear",
        validatePayload: validateSyntheticPayload,
      });

      const applied = await adapter.applyRemoteSnapshot(
        makeSnapshot({ label: "Synced State" }),
        makePartialWatermark({ base_sync_revision: 2 }),
      );
      expect(applied.ok).toBe(true);
      expect((await adapter.getSyncWatermark()).ok).toBe(true);

      // Failed clear (revision conflict) preserves sync_watermark
      const failedClear = await adapter.clear({ expected_revision: 99 });
      expect(failedClear.ok).toBe(false);
      const stillPresent = await adapter.getSyncWatermark();
      expect(stillPresent.ok && stillPresent.value?.base_sync_revision).toBe(2);

      // Successful clear deletes sync_watermark atomically
      const cleared = await adapter.clear({ expected_revision: 1 });
      expect(cleared).toEqual(ok(undefined));
      expect(await adapter.getSyncWatermark()).toEqual(ok(null));

      // Invalid option args return INVALID_INPUT
      const badArgs = await Promise.all([
        adapter.applyRemoteSnapshot(makeSnapshot(), makePartialWatermark(), {
          save_pre_import_backup: "yes" as unknown as boolean,
        }),
        adapter.applyRemoteSnapshot(makeSnapshot(), makePartialWatermark(), {
          expected_local_revision: -1,
        }),
        adapter.applyRemoteSnapshot(
          makeSnapshot(),
          makePartialWatermark(),
          "bad" as unknown as Record<string, unknown>,
        ),
        adapter.updateSyncWatermark(null, "bad" as unknown as Record<string, unknown>),
        adapter.updateSyncWatermark(null, { expected_local_revision: -2 }),
        adapter.savePreImportBackup(makeSnapshot(), "bad" as unknown as Record<string, unknown>),
        adapter.savePreImportBackup(makeSnapshot(), { now: "not-iso" }),
      ]);
      for (const res of badArgs) {
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_INPUT");
        }
      }

      // Post-close returns STORAGE_UNAVAILABLE for all 4 sync methods
      adapter.close();
      const postClose = await Promise.all([
        adapter.getSyncWatermark(),
        adapter.applyRemoteSnapshot(makeSnapshot(), makePartialWatermark()),
        adapter.updateSyncWatermark(null),
        adapter.savePreImportBackup(makeSnapshot()),
      ]);
      for (const res of postClose) {
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("STORAGE_UNAVAILABLE");
        }
      }
    });
  });
});

import { describe, expect, it } from "vitest";
import { createEmptyGraph } from "../domain/graph";
import { err, ok } from "../domain/result";
import {
  createSnapshotEnvelope,
  type SnapshotEnvelope,
  validateSnapshotEnvelope,
} from "../domain/snapshot";
import type {
  CasaOpsGraph,
  EntityId,
  FloorPlan,
  IsoTimestamp,
  MediaMimeType,
} from "../domain/types";
import {
  buildExportEnvelopeWithMedia,
  estimateMediaExport,
  hydrateImportedMedia,
  importMediaOnlyFromBackupJson,
  MEDIA_EXPORT_MAX_BYTES,
  MEDIA_EXPORT_WARN_BYTES,
} from "./blueprintBackupMedia";
import {
  type BlueprintMediaStore,
  InMemoryBlueprintMediaStore,
  type StoredMediaRecord,
} from "./blueprintMediaStore";

const FIXED_TIME: IsoTimestamp = "2026-07-02T09:00:00.000Z";

async function sha256OfBytes(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function makeImageBytes(length: number, seed: number): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < length; i += 1) {
    bytes[i] = (seed + i * 31) & 0xff;
  }
  return bytes;
}

function makeFloorPlan(
  id: EntityId,
  mediaId: EntityId,
  sha256: string,
  byteSize: number,
  mime: MediaMimeType = "image/png",
  order = 0,
): FloorPlan {
  return {
    id,
    label: `Synthetic Floor ${id}`,
    order,
    media: {
      id: mediaId,
      sha256,
      mime,
      width: 1200,
      height: 900,
      byte_size: byteSize,
    },
  };
}

function makeGraphWithFloors(floors: readonly FloorPlan[]): CasaOpsGraph {
  return {
    ...createEmptyGraph(),
    floor_plans: floors,
  };
}

function createSyntheticSizeMediaStore(
  records: ReadonlyMap<
    EntityId,
    { readonly sha256: string; readonly mime: MediaMimeType; readonly byte_size: number }
  >,
): BlueprintMediaStore {
  return {
    put: async () => err({ code: "STORAGE_UNAVAILABLE", message: "unused" }),
    get: async (mediaId) => {
      const meta = records.get(mediaId);
      if (meta === undefined) {
        return ok(null);
      }
      const record: StoredMediaRecord = {
        id: mediaId,
        sha256: meta.sha256,
        mime: meta.mime,
        byte_size: meta.byte_size,
        blob: new Blob([new Uint8Array([1, 2, 3])], { type: meta.mime }),
        stored_at: FIXED_TIME,
      };
      return ok(record);
    },
    has: async (mediaId) => ok(records.has(mediaId)),
    listIds: async () => ok([...records.keys()].sort()),
    delete: async () => ok(undefined),
    close: () => {},
  };
}

describe("estimateMediaExport", () => {
  it("AC-14: computes local media bytes, base64 estimate, and missing_floor_count accurately", async () => {
    const store = new InMemoryBlueprintMediaStore({ clock: () => FIXED_TIME });
    const bytes1 = makeImageBytes(300, 1);
    const sha1 = await sha256OfBytes(bytes1);
    const bytes2 = makeImageBytes(500, 2);
    const sha2 = await sha256OfBytes(bytes2);

    await store.put(
      { id: "m-1", sha256: sha1, mime: "image/png" },
      new Blob([bytes1], { type: "image/png" }),
    );

    const floor1 = makeFloorPlan("f-1", "m-1", sha1, bytes1.byteLength, "image/png", 0);
    const floor2 = makeFloorPlan("f-2", "m-2", sha2, bytes2.byteLength, "image/jpeg", 1);
    const floor3 = makeFloorPlan("f-3", "m-3", "a".repeat(64), 100, "image/webp", 2);

    const planRes = await estimateMediaExport([floor1, floor2, floor3], store);
    expect(planRes.ok).toBe(true);
    if (planRes.ok) {
      expect(planRes.value).toEqual({
        local_media_ids: ["m-1"],
        missing_floor_count: 2,
        total_media_bytes: 300,
        estimated_encoded_bytes: 400, // ceil(300/3)*4
        status: "ok",
      });
    }
    store.close();
  });

  it("AC-14: classifies 25 MB warning and 100 MB hard limit boundaries", async () => {
    const sha = "c".repeat(64);

    // Exactly 25 MB -> ok
    const storeOk = createSyntheticSizeMediaStore(
      new Map([["m-ok", { sha256: sha, mime: "image/png", byte_size: MEDIA_EXPORT_WARN_BYTES }]]),
    );
    const okRes = await estimateMediaExport(
      [makeFloorPlan("f-1", "m-ok", sha, MEDIA_EXPORT_WARN_BYTES)],
      storeOk,
    );
    expect(okRes.ok).toBe(true);
    if (okRes.ok) expect(okRes.value.status).toBe("ok");

    // 25 MB + 1 byte -> warn_large
    const warnBytes = MEDIA_EXPORT_WARN_BYTES + 1;
    const storeWarn = createSyntheticSizeMediaStore(
      new Map([["m-warn", { sha256: sha, mime: "image/png", byte_size: warnBytes }]]),
    );
    const warnRes = await estimateMediaExport(
      [makeFloorPlan("f-1", "m-warn", sha, warnBytes)],
      storeWarn,
    );
    expect(warnRes.ok).toBe(true);
    if (warnRes.ok) expect(warnRes.value.status).toBe("warn_large");

    // 100 MB + 1 byte -> too_large
    const tooLargeBytes = MEDIA_EXPORT_MAX_BYTES + 1;
    const storeTooLarge = createSyntheticSizeMediaStore(
      new Map([["m-big", { sha256: sha, mime: "image/png", byte_size: tooLargeBytes }]]),
    );
    const tooLargeRes = await estimateMediaExport(
      [makeFloorPlan("f-1", "m-big", sha, tooLargeBytes)],
      storeTooLarge,
    );
    expect(tooLargeRes.ok).toBe(true);
    if (tooLargeRes.ok) expect(tooLargeRes.value.status).toBe("too_large");
  });
});

describe("buildExportEnvelopeWithMedia", () => {
  it("AC-14: omits media cleanly when includeFloorPlans is false", async () => {
    const store = new InMemoryBlueprintMediaStore({ clock: () => FIXED_TIME });
    const bytes = makeImageBytes(64, 3);
    const sha = await sha256OfBytes(bytes);
    await store.put(
      { id: "m-1", sha256: sha, mime: "image/png" },
      new Blob([bytes], { type: "image/png" }),
    );

    const graph = makeGraphWithFloors([makeFloorPlan("f-1", "m-1", sha, bytes.byteLength)]);
    const envelope: SnapshotEnvelope<CasaOpsGraph> = createSnapshotEnvelope(graph, FIXED_TIME, {
      "m-1": { mime: "image/png", sha256: sha, data_base64: "AQID" },
    });

    const built = await buildExportEnvelopeWithMedia(envelope, store, { includeFloorPlans: false });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect("media" in built.value.envelope).toBe(false);
      expect(built.value.included_media_count).toBe(0);
      expect(built.value.missing_floor_count).toBe(0);
      expect(built.value.total_media_bytes).toBe(0);
      expect(built.value.warn_large).toBe(false);
    }
    store.close();
  });

  it("AC-14: embeds hash-verified base64 media, reports missing_floor_count, and passes v2 envelope validation", async () => {
    const store = new InMemoryBlueprintMediaStore({ clock: () => FIXED_TIME });
    const bytes1 = makeImageBytes(128, 7);
    const sha1 = await sha256OfBytes(bytes1);
    const missingSha = "d".repeat(64);

    await store.put(
      { id: "m-1", sha256: sha1, mime: "image/png" },
      new Blob([bytes1], { type: "image/png" }),
    );

    const floor1 = makeFloorPlan("f-1", "m-1", sha1, bytes1.byteLength, "image/png", 0);
    const floor2 = makeFloorPlan("f-2", "m-missing", missingSha, 512, "image/jpeg", 1);
    const envelope = createSnapshotEnvelope(makeGraphWithFloors([floor1, floor2]), FIXED_TIME);

    const built = await buildExportEnvelopeWithMedia(envelope, store, { includeFloorPlans: true });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.value.included_media_count).toBe(1);
      expect(built.value.missing_floor_count).toBe(1);
      expect(built.value.total_media_bytes).toBe(128);
      expect(built.value.warn_large).toBe(false);
      expect(built.value.envelope.media?.["m-1"]?.sha256).toBe(sha1);
      expect(built.value.envelope.media?.["m-missing"]).toBeUndefined();

      // Exported JSON passes strict v2 envelope validation
      const parsed: unknown = JSON.parse(JSON.stringify(built.value.envelope));
      expect(validateSnapshotEnvelope(parsed).ok).toBe(true);
    }
    store.close();
  });

  it("AC-14: refuses exports exceeding 100 MB with MEDIA_EXPORT_TOO_LARGE and warns above 25 MB", async () => {
    const sha = "e".repeat(64);
    const tooLargeBytes = MEDIA_EXPORT_MAX_BYTES + 10;
    const storeTooLarge = createSyntheticSizeMediaStore(
      new Map([["m-huge", { sha256: sha, mime: "image/png", byte_size: tooLargeBytes }]]),
    );
    const envTooLarge = createSnapshotEnvelope(
      makeGraphWithFloors([makeFloorPlan("f-1", "m-huge", sha, tooLargeBytes)]),
      FIXED_TIME,
    );

    const refused = await buildExportEnvelopeWithMedia(envTooLarge, storeTooLarge, {
      includeFloorPlans: true,
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe("MEDIA_EXPORT_TOO_LARGE");
      if (refused.error.code === "MEDIA_EXPORT_TOO_LARGE") {
        expect(refused.error.total_media_bytes).toBe(tooLargeBytes);
        expect(refused.error.max_bytes).toBe(MEDIA_EXPORT_MAX_BYTES);
      }
    }

    // Warn above 25 MB with matching small actual blob bytes (verifying hash + warn_large flag)
    const realBytes = makeImageBytes(32, 9);
    const realSha = await sha256OfBytes(realBytes);
    const warnSize = MEDIA_EXPORT_WARN_BYTES + 1;
    const storeWarn: BlueprintMediaStore = {
      put: async () => err({ code: "STORAGE_UNAVAILABLE", message: "unused" }),
      get: async (id) =>
        id === "m-warn"
          ? ok({
              id: "m-warn",
              sha256: realSha,
              mime: "image/png",
              byte_size: warnSize,
              blob: new Blob([realBytes], { type: "image/png" }),
              stored_at: FIXED_TIME,
            })
          : ok(null),
      has: async (id) => ok(id === "m-warn"),
      listIds: async () => ok(["m-warn"]),
      delete: async () => ok(undefined),
      close: () => {},
    };
    const envWarn = createSnapshotEnvelope(
      makeGraphWithFloors([makeFloorPlan("f-1", "m-warn", realSha, warnSize)]),
      FIXED_TIME,
    );
    const warned = await buildExportEnvelopeWithMedia(envWarn, storeWarn, {
      includeFloorPlans: true,
    });
    expect(warned.ok).toBe(true);
    if (warned.ok) {
      expect(warned.value.warn_large).toBe(true);
      expect(warned.value.total_media_bytes).toBe(warnSize);
    }
  });
});

describe("hydrateImportedMedia", () => {
  it("AC-14: hydrates valid media and degrades gracefully on missing or hash-mismatched entries", async () => {
    const exportStore = new InMemoryBlueprintMediaStore({ clock: () => FIXED_TIME });
    const bytes1 = makeImageBytes(96, 11);
    const sha1 = await sha256OfBytes(bytes1);
    const bytes2 = makeImageBytes(80, 22);
    const sha2 = await sha256OfBytes(bytes2);
    const tamperedBytes = makeImageBytes(80, 99);
    const missingSha = "f".repeat(64);

    await exportStore.put(
      { id: "m-1", sha256: sha1, mime: "image/png" },
      new Blob([bytes1], { type: "image/png" }),
    );
    await exportStore.put(
      { id: "m-tampered", sha256: await sha256OfBytes(tamperedBytes), mime: "image/png" },
      new Blob([tamperedBytes], { type: "image/png" }),
    );

    const exportEnv1 = await buildExportEnvelopeWithMedia(
      createSnapshotEnvelope(
        makeGraphWithFloors([makeFloorPlan("f-1", "m-1", sha1, bytes1.byteLength)]),
        FIXED_TIME,
      ),
      exportStore,
      { includeFloorPlans: true },
    );
    const exportEnvTampered = await buildExportEnvelopeWithMedia(
      createSnapshotEnvelope(
        makeGraphWithFloors([
          makeFloorPlan(
            "f-t",
            "m-tampered",
            await sha256OfBytes(tamperedBytes),
            tamperedBytes.byteLength,
          ),
        ]),
        FIXED_TIME,
      ),
      exportStore,
      { includeFloorPlans: true },
    );
    expect(exportEnv1.ok && exportEnvTampered.ok).toBe(true);
    if (!exportEnv1.ok || !exportEnvTampered.ok) return;

    const validBase64 = exportEnv1.value.envelope.media?.["m-1"]?.data_base64 ?? "";
    const tamperedBase64 =
      exportEnvTampered.value.envelope.media?.["m-tampered"]?.data_base64 ?? "";

    const incomingEnvelope: SnapshotEnvelope<CasaOpsGraph> = createSnapshotEnvelope(
      makeGraphWithFloors([
        makeFloorPlan("f-ok", "m-1", sha1, bytes1.byteLength, "image/png", 0),
        makeFloorPlan("f-bad-hash", "m-2", sha2, bytes2.byteLength, "image/png", 1),
        makeFloorPlan("f-missing", "m-3", missingSha, 50, "image/webp", 2),
        makeFloorPlan("f-bad-b64", "m-4", sha1, bytes1.byteLength, "image/png", 3),
      ]),
      FIXED_TIME,
      {
        "m-1": { mime: "image/png", sha256: sha1, data_base64: validBase64 },
        "m-2": { mime: "image/png", sha256: sha2, data_base64: tamperedBase64 },
        "m-4": { mime: "image/png", sha256: sha1, data_base64: "%%%not-base64%%%" },
        "m-extra-unreferenced": { mime: "image/png", sha256: sha1, data_base64: validBase64 },
      },
    );

    const importStore = new InMemoryBlueprintMediaStore({ clock: () => FIXED_TIME });
    const hydrated = await hydrateImportedMedia(incomingEnvelope, importStore);
    expect(hydrated.ok).toBe(true);
    if (hydrated.ok) {
      expect(hydrated.value.imported_ids).toEqual(["m-1"]);
      expect(hydrated.value.missing_or_mismatched_floor_ids).toEqual([
        "f-bad-hash",
        "f-missing",
        "f-bad-b64",
      ]);
    }

    expect(await importStore.listIds()).toEqual(ok(["m-1"]));
    exportStore.close();
    importStore.close();
  });
});

describe("importMediaOnlyFromBackupJson", () => {
  it("AC-14: ignores payload, writes only hash-matching entries under current FloorPlan.media.id, and reports skipped counts", async () => {
    const sourceStore = new InMemoryBlueprintMediaStore({ clock: () => FIXED_TIME });
    const bytesA = makeImageBytes(100, 1);
    const shaA = await sha256OfBytes(bytesA);
    const bytesB = makeImageBytes(120, 2);
    const shaB = await sha256OfBytes(bytesB);
    const bytesUnmatched = makeImageBytes(60, 3);
    const shaUnmatched = await sha256OfBytes(bytesUnmatched);

    await sourceStore.put(
      { id: "backup-id-a", sha256: shaA, mime: "image/png" },
      new Blob([bytesA], { type: "image/png" }),
    );
    await sourceStore.put(
      { id: "backup-id-b", sha256: shaB, mime: "image/jpeg" },
      new Blob([bytesB], { type: "image/jpeg" }),
    );
    await sourceStore.put(
      { id: "backup-id-u", sha256: shaUnmatched, mime: "image/webp" },
      new Blob([bytesUnmatched], { type: "image/webp" }),
    );

    const exported = await buildExportEnvelopeWithMedia(
      createSnapshotEnvelope(
        makeGraphWithFloors([
          makeFloorPlan("fb-1", "backup-id-a", shaA, bytesA.byteLength, "image/png", 0),
          makeFloorPlan("fb-2", "backup-id-b", shaB, bytesB.byteLength, "image/jpeg", 1),
          makeFloorPlan(
            "fb-3",
            "backup-id-u",
            shaUnmatched,
            bytesUnmatched.byteLength,
            "image/webp",
            2,
          ),
        ]),
        FIXED_TIME,
      ),
      sourceStore,
      { includeFloorPlans: true },
    );
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    // Tamper with backup-id-b's base64 bytes while keeping declared shaB
    const backupJson = JSON.stringify({
      schema_version: 2,
      exported_at: FIXED_TIME,
      payload: { deliberately_invalid_payload: true }, // MUST be ignored completely!
      media: {
        "backup-id-a": exported.value.envelope.media?.["backup-id-a"],
        "backup-id-b": {
          mime: "image/jpeg",
          sha256: shaB,
          data_base64: exported.value.envelope.media?.["backup-id-a"]?.data_base64, // wrong bytes for shaB
        },
        "backup-id-u": exported.value.envelope.media?.["backup-id-u"],
      },
    });

    // Current device has DIFFERENT media IDs ("local-media-a", "local-media-b") matching shaA and shaB
    const currentFloors: readonly FloorPlan[] = [
      makeFloorPlan("f-local-1", "local-media-a", shaA, bytesA.byteLength, "image/png", 0),
      makeFloorPlan("f-local-2", "local-media-b", shaB, bytesB.byteLength, "image/jpeg", 1),
    ];

    const targetStore = new InMemoryBlueprintMediaStore({ clock: () => FIXED_TIME });
    const res = await importMediaOnlyFromBackupJson(backupJson, currentFloors, targetStore);
    expect(res).toEqual(
      ok({
        imported_count: 1,
        skipped_unmatched_count: 1,
        skipped_invalid_hash_count: 1,
      }),
    );

    // Stored under the current FloorPlan's media.id ("local-media-a"), NOT "backup-id-a"
    expect(await targetStore.listIds()).toEqual(ok(["local-media-a"]));
    const stored = await targetStore.get("local-media-a");
    expect(stored.ok).toBe(true);
    if (stored.ok && stored.value !== null) {
      expect(stored.value.sha256).toBe(shaA);
    }

    sourceStore.close();
    targetStore.close();
  });

  it("AC-14: rejects malformed JSON and invalid media sections strictly", async () => {
    const store = new InMemoryBlueprintMediaStore({ clock: () => FIXED_TIME });

    const badJson = await importMediaOnlyFromBackupJson("{not-json", [], store);
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) expect(badJson.error.code).toBe("INVALID_JSON");

    const missingMedia = await importMediaOnlyFromBackupJson(
      JSON.stringify({ schema_version: 2, exported_at: FIXED_TIME, payload: {} }),
      [],
      store,
    );
    expect(missingMedia.ok).toBe(false);
    if (!missingMedia.ok) expect(missingMedia.error.code).toBe("INVALID_BACKUP_MEDIA");

    const v1WithMedia = await importMediaOnlyFromBackupJson(
      JSON.stringify({ schema_version: 1, exported_at: FIXED_TIME, payload: {}, media: {} }),
      [],
      store,
    );
    expect(v1WithMedia.ok).toBe(false);
    if (!v1WithMedia.ok) expect(v1WithMedia.error.code).toBe("INVALID_BACKUP_MEDIA");

    const unknownKey = await importMediaOnlyFromBackupJson(
      JSON.stringify({
        schema_version: 2,
        media: {
          "m-1": {
            mime: "image/png",
            sha256: "a".repeat(64),
            data_base64: "AQID",
            extra_field: true,
          },
        },
      }),
      [],
      store,
    );
    expect(unknownKey.ok).toBe(false);
    if (!unknownKey.ok) expect(unknownKey.error.code).toBe("INVALID_BACKUP_MEDIA");

    const badMime = await importMediaOnlyFromBackupJson(
      JSON.stringify({
        schema_version: 2,
        media: {
          "m-1": {
            mime: "image/svg+xml",
            sha256: "a".repeat(64),
            data_base64: "AQID",
          },
        },
      }),
      [],
      store,
    );
    expect(badMime.ok).toBe(false);
    if (!badMime.ok) expect(badMime.error.code).toBe("INVALID_BACKUP_MEDIA");

    const arrayRoot = await importMediaOnlyFromBackupJson("[]", [], store);
    expect(arrayRoot.ok).toBe(false);
    if (!arrayRoot.ok) expect(arrayRoot.error.code).toBe("INVALID_BACKUP_MEDIA");

    const badSha = await importMediaOnlyFromBackupJson(
      JSON.stringify({
        schema_version: 2,
        media: { "m-1": { mime: "image/png", sha256: "NOTHEX", data_base64: "AQID" } },
      }),
      [],
      store,
    );
    expect(badSha.ok).toBe(false);
    if (!badSha.ok) expect(badSha.error.code).toBe("INVALID_BACKUP_MEDIA");

    const emptyBase64 = await importMediaOnlyFromBackupJson(
      JSON.stringify({
        schema_version: 2,
        media: { "m-1": { mime: "image/png", sha256: "a".repeat(64), data_base64: "   " } },
      }),
      [],
      store,
    );
    expect(emptyBase64.ok).toBe(false);
    if (!emptyBase64.ok) expect(emptyBase64.error.code).toBe("INVALID_BACKUP_MEDIA");

    store.close();
  });

  it("AC-14: detects corrupted local Blob on export, deduplicates shared media IDs, and propagates quota errors on hydrate/import", async () => {
    const bytes = makeImageBytes(50, 5);
    const sha = await sha256OfBytes(bytes);
    const wrongBytes = makeImageBytes(50, 6);

    // Corrupted stored blob (stored record claims sha, but blob bytes differ) -> HASH_MISMATCH on export
    const corruptStore: BlueprintMediaStore = {
      put: async () => err({ code: "QUOTA_EXCEEDED", message: "Quota full" }),
      get: async (id) =>
        id === "m-corrupt"
          ? ok({
              id: "m-corrupt",
              sha256: sha,
              mime: "image/png",
              byte_size: wrongBytes.byteLength,
              blob: new Blob([wrongBytes], { type: "image/png" }),
              stored_at: FIXED_TIME,
            })
          : ok(null),
      has: async (id) => ok(id === "m-corrupt"),
      listIds: async () => ok(["m-corrupt"]),
      delete: async () => ok(undefined),
      close: () => {},
    };

    const envCorrupt = createSnapshotEnvelope(
      makeGraphWithFloors([makeFloorPlan("f-1", "m-corrupt", sha, wrongBytes.byteLength)]),
      FIXED_TIME,
    );
    const corruptExport = await buildExportEnvelopeWithMedia(envCorrupt, corruptStore, {
      includeFloorPlans: true,
    });
    expect(corruptExport.ok).toBe(false);
    if (!corruptExport.ok) expect(corruptExport.error.code).toBe("HASH_MISMATCH");

    // Deduplicate two floors referencing the same media.id in estimateMediaExport
    const goodStore = new InMemoryBlueprintMediaStore({ clock: () => FIXED_TIME });
    await goodStore.put(
      { id: "m-shared", sha256: sha, mime: "image/png" },
      new Blob([bytes], { type: "image/png" }),
    );
    const dupEstimate = await estimateMediaExport(
      [
        makeFloorPlan("f-1", "m-shared", sha, bytes.byteLength, "image/png", 0),
        makeFloorPlan("f-2", "m-shared", sha, bytes.byteLength, "image/png", 1),
      ],
      goodStore,
    );
    expect(dupEstimate.ok).toBe(true);
    if (dupEstimate.ok) {
      expect(dupEstimate.value.local_media_ids).toEqual(["m-shared"]);
      expect(dupEstimate.value.total_media_bytes).toBe(bytes.byteLength);
      expect(dupEstimate.value.missing_floor_count).toBe(0);
    }

    // Build a valid export, then verify hydrateImportedMedia & importMediaOnlyFromBackupJson propagate QUOTA_EXCEEDED
    const validExport = await buildExportEnvelopeWithMedia(
      createSnapshotEnvelope(
        makeGraphWithFloors([makeFloorPlan("f-1", "m-shared", sha, bytes.byteLength)]),
        FIXED_TIME,
      ),
      goodStore,
      { includeFloorPlans: true },
    );
    expect(validExport.ok).toBe(true);
    if (!validExport.ok) return;

    const hydrateQuota = await hydrateImportedMedia(validExport.value.envelope, corruptStore);
    expect(hydrateQuota.ok).toBe(false);
    if (!hydrateQuota.ok) expect(hydrateQuota.error.code).toBe("QUOTA_EXCEEDED");

    const mediaOnlyQuota = await importMediaOnlyFromBackupJson(
      JSON.stringify(validExport.value.envelope),
      [makeFloorPlan("f-1", "m-target-a", sha, bytes.byteLength)],
      corruptStore,
    );
    expect(mediaOnlyQuota.ok).toBe(false);
    if (!mediaOnlyQuota.ok) expect(mediaOnlyQuota.error.code).toBe("QUOTA_EXCEEDED");

    // Multiple floors sharing the same sha256 with distinct local media IDs both get populated
    const multiTargetStore = new InMemoryBlueprintMediaStore({ clock: () => FIXED_TIME });
    const multiImport = await importMediaOnlyFromBackupJson(
      JSON.stringify(validExport.value.envelope),
      [
        makeFloorPlan("f-1", "m-target-a", sha, bytes.byteLength, "image/png", 0),
        makeFloorPlan("f-2", "m-target-b", sha, bytes.byteLength, "image/png", 1),
      ],
      multiTargetStore,
    );
    expect(multiImport).toEqual(
      ok({
        imported_count: 2,
        skipped_unmatched_count: 0,
        skipped_invalid_hash_count: 0,
      }),
    );
    expect(await multiTargetStore.listIds()).toEqual(ok(["m-target-a", "m-target-b"]));

    goodStore.close();
    multiTargetStore.close();
  });

  it("AC-14: encodes and decodes multi-chunk (>30 KiB) floor plan images accurately across btoa and pure fallback", async () => {
    // 31,000 bytes crosses multiple 12 KiB chunks with non-multiple-of-3 trailing bytes
    const largeBytes = makeImageBytes(31_000, 17);
    const largeSha = await sha256OfBytes(largeBytes);
    const store = new InMemoryBlueprintMediaStore({ clock: () => FIXED_TIME });
    await store.put(
      { id: "m-large", sha256: largeSha, mime: "image/png" },
      new Blob([largeBytes], { type: "image/png" }),
    );
    const env = createSnapshotEnvelope(
      makeGraphWithFloors([makeFloorPlan("f-large", "m-large", largeSha, largeBytes.byteLength)]),
      FIXED_TIME,
    );

    const exportedBtoa = await buildExportEnvelopeWithMedia(env, store, {
      includeFloorPlans: true,
    });
    expect(exportedBtoa.ok).toBe(true);
    if (!exportedBtoa.ok) return;

    // Also test pure-TS chunked fallback when globalThis.btoa is absent
    const originalBtoa = globalThis.btoa;
    Object.defineProperty(globalThis, "btoa", { value: undefined, configurable: true });
    let exportedFallbackBase64 = "";
    try {
      const exportedFallback = await buildExportEnvelopeWithMedia(env, store, {
        includeFloorPlans: true,
      });
      expect(exportedFallback.ok).toBe(true);
      if (exportedFallback.ok) {
        exportedFallbackBase64 =
          exportedFallback.value.envelope.media?.["m-large"]?.data_base64 ?? "";
      }
    } finally {
      Object.defineProperty(globalThis, "btoa", { value: originalBtoa, configurable: true });
    }

    expect(exportedFallbackBase64).toBe(
      exportedBtoa.value.envelope.media?.["m-large"]?.data_base64,
    );

    const targetStore = new InMemoryBlueprintMediaStore({ clock: () => FIXED_TIME });
    const hydrated = await hydrateImportedMedia(exportedBtoa.value.envelope, targetStore);
    expect(hydrated).toEqual(
      ok({ imported_ids: ["m-large"], missing_or_mismatched_floor_ids: [] }),
    );
    const restored = await targetStore.get("m-large");
    expect(restored.ok).toBe(true);
    if (restored.ok && restored.value !== null) {
      expect(restored.value.byte_size).toBe(largeBytes.byteLength);
      expect(restored.value.sha256).toBe(largeSha);
    }

    store.close();
    targetStore.close();
  });
});

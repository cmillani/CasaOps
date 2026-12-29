import { describe, expect, it, vi } from "vitest";
import { type BackupMetadata, canonicalStringify } from "../domain/backupFreshness";
import { err, ok, type Result } from "../domain/result";
import {
  createSnapshotEnvelope,
  type PayloadNormalizer,
  SCHEMA_VERSION,
  type SnapshotEnvelope,
  type SnapshotValidationIssue,
  type StructuredPayloadValidator,
} from "../domain/snapshot";
import type { SnapshotMigrationRegistry } from "../domain/snapshotMigration";
import type { SyncWatermark } from "../domain/syncState";
import { sha256Hex } from "./checksum";
import { InMemoryStorageAdapter, type InMemoryStorageBackingStore } from "./memoryStorageAdapter";
import type { StorageAdapterConfig } from "./storageAdapter";

interface DemoPayloadV1 {
  readonly spaces: readonly string[];
  readonly notes?: string;
}

interface DemoPayloadV2 {
  readonly spaces: readonly string[];
  readonly notes: string;
  readonly migrated_tag: string;
}

interface DemoSummary {
  readonly space_count: number;
  readonly first_space: string | null;
}

const validateDemoPayloadV1: StructuredPayloadValidator<DemoPayloadV1> = (
  value: unknown,
): Result<DemoPayloadV1, readonly SnapshotValidationIssue[]> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return err([
      {
        code: "INVALID_TYPE",
        path: "",
        message: "Payload must be a plain object.",
      },
    ]);
  }
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.spaces) || !record.spaces.every((item) => typeof item === "string")) {
    return err([
      {
        code: "INVALID_TYPE",
        path: "spaces",
        message: "Payload spaces must be an array of strings.",
      },
    ]);
  }
  if (record.notes !== undefined && typeof record.notes !== "string") {
    return err([
      {
        code: "INVALID_TYPE",
        path: "notes",
        message: "Payload notes must be a string when present.",
      },
    ]);
  }
  return ok({
    spaces: [...record.spaces],
    ...(record.notes !== undefined ? { notes: record.notes } : {}),
  });
};

const validateDemoPayloadV2: StructuredPayloadValidator<DemoPayloadV2> = (
  value: unknown,
): Result<DemoPayloadV2, readonly SnapshotValidationIssue[]> => {
  const v1Result = validateDemoPayloadV1(value);
  if (!v1Result.ok) {
    return v1Result;
  }
  const record = value as Record<string, unknown>;
  const issues: SnapshotValidationIssue[] = [];
  if (typeof record.notes !== "string") {
    issues.push({
      code: "MISSING_REQUIRED_FIELD",
      path: "notes",
      message: "v2 payload requires notes string.",
    });
  }
  if (typeof record.migrated_tag !== "string") {
    issues.push({
      code: "MISSING_REQUIRED_FIELD",
      path: "migrated_tag",
      message: "v2 payload requires migrated_tag string.",
    });
  }
  if (issues.length > 0) {
    return err(issues);
  }
  return ok({
    spaces: [...v1Result.value.spaces],
    notes: record.notes as string,
    migrated_tag: record.migrated_tag as string,
  });
};

const normalizeLeanDemoV1: PayloadNormalizer = (rawPayload) => {
  if (typeof rawPayload !== "object" || rawPayload === null || Array.isArray(rawPayload)) {
    return { payload: rawPayload, defaults_applied: false, issues: [] };
  }
  const record = rawPayload as Record<string, unknown>;
  const issues: SnapshotValidationIssue[] = [];
  let defaultsApplied = false;
  const next: Record<string, unknown> = { ...record };

  if ("due_date" in record) {
    issues.push({
      code: "UNKNOWN_FIELD",
      path: "due_date",
      message: 'Unknown field "due_date".',
      allowed_fields: ["spaces", "notes"],
    });
  }
  if (next.notes === undefined) {
    next.notes = "default-note";
    defaultsApplied = true;
  }

  return { payload: next, defaults_applied: defaultsApplied, issues };
};

const summarizeDemoV1 = (payload: DemoPayloadV1): DemoSummary => ({
  space_count: payload.spaces.length,
  first_space: payload.spaces[0] ?? null,
});

const summarizeDemoV2 = (payload: DemoPayloadV2): DemoSummary => ({
  space_count: payload.spaces.length,
  first_space: payload.spaces[0] ?? null,
});

const v1ToV2Migrations: SnapshotMigrationRegistry = [
  {
    from_version: 1,
    to_version: 2,
    migrate(payload: unknown) {
      if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
        return err([
          {
            code: "MIGRATION_STEP_FAILED",
            path: "spaces",
            message: "Cannot migrate non-object payload.",
          },
        ]);
      }
      const record = payload as Record<string, unknown>;
      if (record.notes === "FAIL_MIGRATION") {
        return err([
          {
            code: "MIGRATION_STEP_FAILED",
            path: "notes",
            message: "Intentional migration step failure on notes.",
          },
        ]);
      }
      return ok({
        spaces: Array.isArray(record.spaces) ? [...record.spaces] : [],
        notes: typeof record.notes === "string" ? record.notes : "",
        migrated_tag: "from-v1",
      });
    },
  },
];

function createBackingStore(): InMemoryStorageBackingStore {
  return {
    snapshots: new Map<string, unknown>(),
    meta: new Map<string, unknown>(),
  };
}

function createV1Adapter(
  overrides: Partial<StorageAdapterConfig<DemoPayloadV1, DemoSummary>> = {},
  backingStore?: InMemoryStorageBackingStore,
): InMemoryStorageAdapter<DemoPayloadV1, DemoSummary> {
  return new InMemoryStorageAdapter<DemoPayloadV1, DemoSummary>(
    {
      schemaVersion: 1,
      validatePayload: validateDemoPayloadV1,
      summarizePayload: summarizeDemoV1,
      clock: () => "2026-05-01T12:00:00.000Z",
      localDateClock: () => "2026-05-01",
      ...overrides,
    },
    backingStore,
  );
}

function createV2Adapter(
  overrides: Partial<StorageAdapterConfig<DemoPayloadV2, DemoSummary>> = {},
  backingStore?: InMemoryStorageBackingStore,
): InMemoryStorageAdapter<DemoPayloadV2, DemoSummary> {
  return new InMemoryStorageAdapter<DemoPayloadV2, DemoSummary>(
    {
      validatePayload: validateDemoPayloadV2,
      summarizePayload: summarizeDemoV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
      clock: () => "2026-05-02T12:00:00.000Z",
      localDateClock: () => "2026-05-02",
      ...overrides,
    },
    backingStore,
  );
}

function makeV1Snapshot(
  spaces: string[],
  exportedAt = "2026-05-01T10:00:00.000Z",
  notes?: string,
): SnapshotEnvelope<DemoPayloadV1> {
  return {
    schema_version: 1,
    exported_at: exportedAt,
    payload: { spaces, ...(notes !== undefined ? { notes } : {}) },
  };
}

describe("InMemoryStorageAdapter", () => {
  describe("AC-2: Lossless round-trip & deep-cloning isolation", () => {
    it("round-trips save -> exportJson -> clear -> commitImport -> load with identical checksum and zero metadata leakage", async () => {
      const adapter = createV1Adapter();
      const snapshot = makeV1Snapshot(
        ["Kitchen", "Garage", "Bath 1"],
        "2026-05-01T09:00:00.000Z",
        "Synthetic renovation notes",
      );

      const saved = await adapter.save(snapshot, { now: "2026-05-01T10:00:00.000Z" });
      expect(saved.ok).toBe(true);
      if (!saved.ok) return;
      expect(saved.value.changed).toBe(true);
      expect(saved.value.revision).toBe(1);
      const originalChecksum = saved.value.meta.payload_checksum;
      expect(originalChecksum).toMatch(/^[0-9a-f]{64}$/);

      const exported = await adapter.exportJson({
        now: "2026-05-01T11:00:00.000Z",
        local_date: "2026-05-01",
      });
      expect(exported.ok).toBe(true);
      if (!exported.ok) return;
      expect(exported.value.filename).toBe("casaops-backup-2026-05-01.json");
      expect(exported.value.exported_at).toBe("2026-05-01T11:00:00.000Z");
      expect(exported.value.metadata_updated).toBe(true);

      const parsedExport = JSON.parse(exported.value.json) as Record<string, unknown>;
      expect(Object.keys(parsedExport).sort()).toEqual([
        "exported_at",
        "payload",
        "schema_version",
      ]);
      expect("revision" in parsedExport).toBe(false);
      expect("unexported_change_count" in parsedExport).toBe(false);

      const cleared = await adapter.clear({ expected_revision: 1 });
      expect(cleared.ok).toBe(true);

      const imported = await adapter.commitImport(exported.value.json, {
        expected_revision: 2,
        now: "2026-05-01T12:00:00.000Z",
      });
      expect(imported.ok).toBe(true);
      if (!imported.ok) return;
      expect(imported.value.meta.payload_checksum).toBe(originalChecksum);
      expect(imported.value.meta.revision).toBe(3);

      const loaded = await adapter.load();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.value.snapshot).toEqual({
        schema_version: 1,
        exported_at: "2026-05-01T11:00:00.000Z",
        payload: snapshot.payload,
      });
      expect(loaded.value.meta.payload_checksum).toBe(originalChecksum);
      expect(loaded.value.migrated_from_version).toBeNull();
    });

    it("deep-clones snapshots on save, load, commitImport, importJson, and restorePreImportBackup", async () => {
      const adapter = createV1Adapter();
      const mutableSpaces = ["Kitchen"];
      const snapshot = makeV1Snapshot(mutableSpaces, "2026-05-01T09:00:00.000Z");

      const saveRes = await adapter.save(snapshot);
      expect(saveRes.ok).toBe(true);
      mutableSpaces.push("MutatedAfterSave");

      const loaded1 = await adapter.load();
      expect(loaded1.ok).toBe(true);
      if (!loaded1.ok || loaded1.value.snapshot === null) return;
      expect(loaded1.value.snapshot.payload.spaces).toEqual(["Kitchen"]);
      (loaded1.value.snapshot.payload.spaces as string[]).push("MutatedAfterLoad");

      const loaded2 = await adapter.load();
      expect(loaded2.ok).toBe(true);
      if (!loaded2.ok || loaded2.value.snapshot === null) return;
      expect(loaded2.value.snapshot.payload.spaces).toEqual(["Kitchen"]);

      const importJsonStr = JSON.stringify(makeV1Snapshot(["Patio"], "2026-05-01T11:00:00.000Z"));
      const imported = await adapter.importJson(importJsonStr);
      expect(imported.ok).toBe(true);
      if (!imported.ok) return;
      (imported.value.payload.spaces as string[]).push("MutatedAfterImport");

      const loaded3 = await adapter.load();
      expect(loaded3.ok).toBe(true);
      if (!loaded3.ok || loaded3.value.snapshot === null) return;
      expect(loaded3.value.snapshot.payload.spaces).toEqual(["Patio"]);

      const restored = await adapter.restorePreImportBackup();
      expect(restored.ok).toBe(true);
      if (!restored.ok) return;
      (restored.value.snapshot.payload.spaces as string[]).push("MutatedAfterRestore");

      const loaded4 = await adapter.load();
      expect(loaded4.ok).toBe(true);
      if (!loaded4.ok || loaded4.value.snapshot === null) return;
      expect(loaded4.value.snapshot.payload.spaces).toEqual(["Kitchen"]);
    });
  });

  describe("AC-4: Two-phase import preview, corrupt-record non-wipe, self-healing meta & raw export", () => {
    it("previewImport executes zero mutations and computes accurate summaries and older-than-current flags", async () => {
      const adapter = createV1Adapter();

      // Empty store preview
      const initialJson = JSON.stringify(makeV1Snapshot(["Kitchen"], "2026-05-01T08:00:00.000Z"));
      const previewEmpty = await adapter.previewImport(initialJson);
      expect(previewEmpty.ok).toBe(true);
      if (!previewEmpty.ok) return;
      expect(previewEmpty.value).toMatchObject({
        incoming_schema_version: 1,
        migrated_from_version: null,
        incoming_exported_at: "2026-05-01T08:00:00.000Z",
        incoming_summary: { space_count: 1, first_space: "Kitchen" },
        normalized_defaults_applied: false,
        current_state: "empty",
        current_schema_version: null,
        current_revision: 0,
        current_last_modified_at: null,
        current_snapshot_exported_at: null,
        current_last_exported_at: null,
        current_unexported_change_count: 0,
        current_summary: null,
        has_existing_data: false,
        is_identical_to_current: false,
        is_incoming_older_than_current: false,
        will_create_pre_import_backup: false,
      });

      // Verify zero mutation
      const loadedStillEmpty = await adapter.load();
      expect(loadedStillEmpty.ok && loadedStillEmpty.value.snapshot).toBeNull();

      // Commit an accidental stale import (exported_at May 1, imported on May 10)
      const staleImport = await adapter.commitImport(initialJson, {
        now: "2026-05-10T10:00:00.000Z",
      });
      expect(staleImport.ok).toBe(true);

      // Replacing unmodified stale import with a newer backup (May 5) MUST NOT flag as older
      const newerBackupJson = JSON.stringify(
        makeV1Snapshot(["Kitchen", "Garage"], "2026-05-05T08:00:00.000Z"),
      );
      const previewNewer = await adapter.previewImport(newerBackupJson);
      expect(previewNewer.ok).toBe(true);
      if (!previewNewer.ok) return;
      expect(previewNewer.value.is_incoming_older_than_current).toBe(false);
      expect(previewNewer.value.is_identical_to_current).toBe(false);
      expect(previewNewer.value.will_create_pre_import_backup).toBe(true);
      expect(previewNewer.value.current_summary).toEqual({
        space_count: 1,
        first_space: "Kitchen",
      });
      expect(previewNewer.value.incoming_summary).toEqual({
        space_count: 2,
        first_space: "Kitchen",
      });

      // Previewing an even older backup (Apr 25) against unmodified May 1 import flags older
      const olderBackupJson = JSON.stringify(
        makeV1Snapshot(["OldRoom"], "2026-04-25T08:00:00.000Z"),
      );
      const previewOlder = await adapter.previewImport(olderBackupJson);
      expect(previewOlder.ok).toBe(true);
      if (!previewOlder.ok) return;
      expect(previewOlder.value.is_incoming_older_than_current).toBe(true);

      // Identical payload is never flagged older
      const identicalDiffTimestamp = JSON.stringify(
        makeV1Snapshot(["Kitchen"], "2026-04-01T00:00:00.000Z"),
      );
      const previewIdentical = await adapter.previewImport(identicalDiffTimestamp);
      expect(previewIdentical.ok).toBe(true);
      if (!previewIdentical.ok) return;
      expect(previewIdentical.value.is_identical_to_current).toBe(true);
      expect(previewIdentical.value.is_incoming_older_than_current).toBe(false);

      // Once locally edited (save), compares against current_last_modified_at
      await adapter.save(makeV1Snapshot(["Kitchen", "Deck"], "2026-05-01T08:00:00.000Z"), {
        now: "2026-05-10T12:00:00.000Z",
      });
      const previewAfterEdit = await adapter.previewImport(newerBackupJson);
      expect(previewAfterEdit.ok).toBe(true);
      if (!previewAfterEdit.ok) return;
      expect(previewAfterEdit.value.current_unexported_change_count).toBe(1);
      expect(previewAfterEdit.value.is_incoming_older_than_current).toBe(true);
    });

    it("handles corrupt stored data without wiping, preserves valid meta, and recovers cleanly via commitImport", async () => {
      const store = createBackingStore();
      const adapter = createV1Adapter({}, store);

      // Seed valid snapshot and create a pre-import backup first
      await adapter.save(makeV1Snapshot(["Original"]), { now: "2026-05-01T08:00:00.000Z" });
      await adapter.commitImport(
        JSON.stringify(makeV1Snapshot(["Imported"], "2026-05-01T09:00:00.000Z")),
        { now: "2026-05-01T09:30:00.000Z" },
      );
      await adapter.save(makeV1Snapshot(["Edited"]), { now: "2026-05-01T10:00:00.000Z" });

      // Corrupt "current" record while meta["state"] stays valid
      store.snapshots.set("current", {
        envelope: {
          schema_version: 1,
          exported_at: "2026-05-01T10:00:00.000Z",
          payload: { spaces: [123] },
        },
        saved_at: "2026-05-01T10:00:00.000Z",
      });

      const loadRes = await adapter.load();
      expect(loadRes.ok).toBe(false);
      if (!loadRes.ok) {
        expect(loadRes.error.code).toBe("CORRUPT_STORED_DATA");
        expect(loadRes.error.issues?.[0]?.path).toBe("payload.spaces");
      }
      // Must NOT wipe corrupt record
      expect(store.snapshots.has("current")).toBe(true);

      const exportRes = await adapter.exportJson();
      expect(exportRes.ok).toBe(false);
      if (!exportRes.ok) {
        expect(exportRes.error.code).toBe("CORRUPT_STORED_DATA");
      }

      const recoveryJson = JSON.stringify(
        makeV1Snapshot(["Recovered"], "2026-05-01T11:00:00.000Z"),
      );
      const previewRes = await adapter.previewImport(recoveryJson);
      expect(previewRes.ok).toBe(true);
      if (!previewRes.ok) return;
      expect(previewRes.value.current_state).toBe("corrupt");
      expect(previewRes.value.has_existing_data).toBe(true);
      expect(previewRes.value.will_create_pre_import_backup).toBe(false);
      expect(previewRes.value.current_unexported_change_count).toBe(1);
      expect(previewRes.value.current_last_modified_at).toBe("2026-05-01T10:00:00.000Z");

      const commitRes = await adapter.commitImport(recoveryJson, {
        now: "2026-05-01T11:30:00.000Z",
      });
      expect(commitRes.ok).toBe(true);
      if (!commitRes.ok) return;
      expect(commitRes.value.pre_import_backup_saved).toBe(false);

      // Prior valid pre_import_backup must NOT have been overwritten with corrupt data
      const backupSummary = await adapter.getPreImportBackupSummary();
      expect(backupSummary.ok).toBe(true);
      if (!backupSummary.ok) return;
      expect(backupSummary.value?.summary).toEqual({
        space_count: 1,
        first_space: "Original",
      });
    });

    it("self-heals missing or corrupt metadata deterministically across read and write paths", async () => {
      const store = createBackingStore();
      const adapter = createV1Adapter({}, store);

      await adapter.save(makeV1Snapshot(["Kitchen"]), { now: "2026-05-01T08:00:00.000Z" });
      await adapter.save(makeV1Snapshot(["Kitchen", "Hall"]), { now: "2026-05-01T09:00:00.000Z" });

      // Corrupt meta["state"] while preserving valid revision=2
      store.meta.set("state", {
        revision: 2,
        first_modified_at: "not-a-timestamp",
        unexported_change_count: Number.NaN,
      });

      const metaRes = await adapter.getMetadata();
      expect(metaRes.ok).toBe(true);
      if (!metaRes.ok) return;
      expect(metaRes.value.revision).toBe(2);
      expect(metaRes.value.last_modified_at).toBe("2026-05-01T09:00:00.000Z");
      expect(metaRes.value.unexported_change_count).toBe(1);
      expect(metaRes.value.payload_checksum).toMatch(/^[0-9a-f]{64}$/);

      // Saving identical payload while meta is corrupt MUST NOT no-op skip (healed === true)
      const saveSame = await adapter.save(makeV1Snapshot(["Kitchen", "Hall"]), {
        expected_revision: 2,
        now: "2026-05-01T10:00:00.000Z",
      });
      expect(saveSame.ok).toBe(true);
      if (!saveSame.ok) return;
      expect(saveSame.value.changed).toBe(true);
      expect(saveSame.value.revision).toBe(3);

      // Missing meta on empty DB heals to revision 0
      store.snapshots.clear();
      store.meta.set("state", "corrupt-primitive");
      const emptyMeta = await adapter.getMetadata();
      expect(emptyMeta.ok).toBe(true);
      if (!emptyMeta.ok) return;
      expect(emptyMeta.value.revision).toBe(0);
      expect(emptyMeta.value.last_modified_at).toBeNull();
    });

    it("exportRawStoredJson returns NOT_FOUND when empty and safely serializes null, primitives, BigInt, and circular records", async () => {
      const store = createBackingStore();
      const adapter = createV1Adapter({}, store);

      const missingRes = await adapter.exportRawStoredJson();
      expect(missingRes.ok).toBe(false);
      if (!missingRes.ok) {
        expect(missingRes.error.code).toBe("NOT_FOUND");
      }

      // Null record
      store.snapshots.set("current", null);
      const nullRes = await adapter.exportRawStoredJson({ local_date: "2026-05-03" });
      expect(nullRes.ok).toBe(true);
      if (!nullRes.ok) return;
      expect(nullRes.value.filename).toBe("casaops-raw-recovery-2026-05-03.json");
      expect(nullRes.value.json).toBe("null");

      // Primitive record
      store.snapshots.set("current", "corrupt-string");
      const primRes = await adapter.exportRawStoredJson();
      expect(primRes.ok).toBe(true);
      if (!primRes.ok) return;
      expect(primRes.value.json).toBe('"corrupt-string"');

      // BigInt + circular + shared non-circular reference inside envelope
      const shared = { tag: "shared" };
      const cyclic: Record<string, unknown> = {
        big: 9007199254740993n,
        a: shared,
        b: shared,
      };
      cyclic.self = cyclic;
      store.snapshots.set("current", { envelope: cyclic });

      const cyclicRes = await adapter.exportRawStoredJson({ local_date: "2026-05-04" });
      expect(cyclicRes.ok).toBe(true);
      if (!cyclicRes.ok) return;
      const parsed = JSON.parse(cyclicRes.value.json) as Record<string, unknown>;
      expect(parsed.big).toBe("9007199254740993");
      expect(parsed.self).toBe("[Circular]");
      expect(parsed.a).toEqual({ tag: "shared" });
      expect(parsed.b).toEqual({ tag: "shared" });
      expect(cyclicRes.value.byte_size).toBeGreaterThan(0);
    });
  });

  describe("AC-5: Reversible pre-import backup, freshness restoration, redo cleanup & clearPreImportBackup", () => {
    it("swaps pre_import_backup <-> post_restore_redo symmetrically and restores exact freshness metadata", async () => {
      const adapter = createV1Adapter();

      // Build rich prior freshness state
      await adapter.save(makeV1Snapshot(["V1-A"]), { now: "2026-05-01T08:00:00.000Z" });
      await adapter.exportJson({ now: "2026-05-01T09:00:00.000Z", local_date: "2026-05-01" });
      await adapter.save(makeV1Snapshot(["V1-B"]), { now: "2026-05-02T10:00:00.000Z" });
      await adapter.save(makeV1Snapshot(["V1-C"]), { now: "2026-05-02T11:00:00.000Z" });
      await adapter.dismissBackupNudge("2026-05-02T12:00:00.000Z");

      const beforeImportMeta = await adapter.getMetadata();
      expect(beforeImportMeta.ok).toBe(true);
      if (!beforeImportMeta.ok) return;
      expect(beforeImportMeta.value).toMatchObject({
        revision: 3,
        first_modified_at: "2026-05-02T10:00:00.000Z",
        last_modified_at: "2026-05-02T11:00:00.000Z",
        last_exported_at: "2026-05-01T09:00:00.000Z",
        unexported_change_count: 2,
        nudge_dismissed_at: "2026-05-02T12:00:00.000Z",
        nudge_dismissed_change_count: 2,
      });

      // Commit import over valid data -> creates pre_import_backup
      const imported = await adapter.commitImport(
        JSON.stringify(makeV1Snapshot(["Imported-D"], "2026-05-03T08:00:00.000Z")),
        { now: "2026-05-03T09:00:00.000Z" },
      );
      expect(imported.ok).toBe(true);
      if (!imported.ok) return;
      expect(imported.value.pre_import_backup_saved).toBe(true);
      expect(imported.value.meta.revision).toBe(4);

      const summary1 = await adapter.getPreImportBackupSummary();
      expect(summary1.ok).toBe(true);
      if (!summary1.ok) return;
      expect(summary1.value).toMatchObject({
        kind: "pre_import_backup",
        saved_at: "2026-05-03T09:00:00.000Z",
        original_revision: 3,
        original_last_modified_at: "2026-05-02T11:00:00.000Z",
        original_unexported_change_count: 2,
        summary: { space_count: 1, first_space: "V1-C" },
      });

      // First restore: restores V1-C and swaps Imported-D into post_restore_redo
      const restore1 = await adapter.restorePreImportBackup({
        expected_revision: 4,
        now: "2026-05-03T10:00:00.000Z",
      });
      expect(restore1.ok).toBe(true);
      if (!restore1.ok) return;
      expect(restore1.value.restored_from_kind).toBe("pre_import_backup");
      expect(restore1.value.swapped_backup_kind).toBe("post_restore_redo");
      expect(restore1.value.snapshot.payload.spaces).toEqual(["V1-C"]);
      expect(restore1.value.meta).toMatchObject({
        revision: 5,
        first_modified_at: "2026-05-02T10:00:00.000Z",
        last_modified_at: "2026-05-02T11:00:00.000Z",
        last_exported_at: "2026-05-01T09:00:00.000Z",
        unexported_change_count: 2,
        nudge_dismissed_at: "2026-05-02T12:00:00.000Z",
        nudge_dismissed_change_count: 2,
      });

      const summary2 = await adapter.getPreImportBackupSummary();
      expect(summary2.ok && summary2.value?.kind).toBe("post_restore_redo");

      // Second restore (redo): restores Imported-D and swaps V1-C back into pre_import_backup
      const restore2 = await adapter.restorePreImportBackup({
        expected_revision: 5,
        now: "2026-05-03T11:00:00.000Z",
      });
      expect(restore2.ok).toBe(true);
      if (!restore2.ok) return;
      expect(restore2.value.restored_from_kind).toBe("post_restore_redo");
      expect(restore2.value.swapped_backup_kind).toBe("pre_import_backup");
      expect(restore2.value.snapshot.payload.spaces).toEqual(["Imported-D"]);
      expect(restore2.value.meta).toMatchObject({
        revision: 6,
        first_modified_at: null,
        last_modified_at: "2026-05-03T09:00:00.000Z",
        last_exported_at: null,
        unexported_change_count: 0,
      });
    });

    it("auto-deletes post_restore_redo on real save while preserving pre_import_backup, and clearPreImportBackup is idempotent", async () => {
      const adapter = createV1Adapter();

      await adapter.save(makeV1Snapshot(["Initial"]), { now: "2026-05-01T08:00:00.000Z" });
      await adapter.commitImport(
        JSON.stringify(makeV1Snapshot(["Imported"], "2026-05-01T09:00:00.000Z")),
        { now: "2026-05-01T09:00:00.000Z" },
      );

      // Real save while kind === "pre_import_backup" MUST preserve the backup
      await adapter.save(makeV1Snapshot(["Imported-Edited"]), { now: "2026-05-01T10:00:00.000Z" });
      const preserved = await adapter.getPreImportBackupSummary();
      expect(preserved.ok && preserved.value?.kind).toBe("pre_import_backup");

      // Restore -> now backup kind is "post_restore_redo"
      await adapter.restorePreImportBackup({ now: "2026-05-01T11:00:00.000Z" });
      const redoBeforeNoop = await adapter.getPreImportBackupSummary();
      expect(redoBeforeNoop.ok && redoBeforeNoop.value?.kind).toBe("post_restore_redo");

      // No-op save MUST NOT clear post_restore_redo
      const noopSave = await adapter.save(makeV1Snapshot(["Initial"]), {
        now: "2026-05-01T11:30:00.000Z",
      });
      expect(noopSave.ok && noopSave.value.changed).toBe(false);
      const redoAfterNoop = await adapter.getPreImportBackupSummary();
      expect(redoAfterNoop.ok && redoAfterNoop.value?.kind).toBe("post_restore_redo");

      // Real save MUST auto-delete post_restore_redo
      const realSave = await adapter.save(makeV1Snapshot(["Initial-NewEdit"]), {
        now: "2026-05-01T12:00:00.000Z",
      });
      expect(realSave.ok && realSave.value.changed).toBe(true);
      const afterCleanup = await adapter.getPreImportBackupSummary();
      expect(afterCleanup).toEqual(ok(null));

      // clearPreImportBackup is idempotent and does not bump revision
      await adapter.commitImport(
        JSON.stringify(makeV1Snapshot(["SecondImport"], "2026-05-01T13:00:00.000Z")),
        { now: "2026-05-01T13:00:00.000Z" },
      );
      const revBeforeClear = await adapter.getMetadata();
      expect(revBeforeClear.ok).toBe(true);
      if (!revBeforeClear.ok) return;

      expect(await adapter.clearPreImportBackup()).toEqual(ok(undefined));
      expect(await adapter.clearPreImportBackup()).toEqual(ok(undefined));
      expect(await adapter.getPreImportBackupSummary()).toEqual(ok(null));

      const revAfterClear = await adapter.getMetadata();
      expect(revAfterClear.ok && revAfterClear.value.revision).toBe(revBeforeClear.value.revision);

      // Restoring when none exists returns NOT_FOUND
      const restoreMissing = await adapter.restorePreImportBackup();
      expect(restoreMissing.ok).toBe(false);
      if (!restoreMissing.ok) {
        expect(restoreMissing.error.code).toBe("NOT_FOUND");
      }
    });

    it("supports skip_pre_import_backup and drops backup slot when restoring over corrupt current", async () => {
      const store = createBackingStore();
      const adapter = createV1Adapter({}, store);

      await adapter.save(makeV1Snapshot(["KeepMe"]), { now: "2026-05-01T08:00:00.000Z" });
      const skipRes = await adapter.commitImport(
        JSON.stringify(makeV1Snapshot(["Skipped"], "2026-05-01T09:00:00.000Z")),
        { skip_pre_import_backup: true, now: "2026-05-01T09:00:00.000Z" },
      );
      expect(skipRes.ok && skipRes.value.pre_import_backup_saved).toBe(false);
      expect(await adapter.getPreImportBackupSummary()).toEqual(ok(null));

      // Create valid backup, then corrupt current
      await adapter.commitImport(
        JSON.stringify(makeV1Snapshot(["Replaced"], "2026-05-01T10:00:00.000Z")),
        { now: "2026-05-01T10:00:00.000Z" },
      );
      store.snapshots.set("current", { envelope: "broken" });

      const restoreOverCorrupt = await adapter.restorePreImportBackup({
        now: "2026-05-01T11:00:00.000Z",
      });
      expect(restoreOverCorrupt.ok).toBe(true);
      if (!restoreOverCorrupt.ok) return;
      expect(restoreOverCorrupt.value.swapped_backup_kind).toBeNull();
      expect(restoreOverCorrupt.value.snapshot.payload.spaces).toEqual(["Skipped"]);
      expect(await adapter.getPreImportBackupSummary()).toEqual(ok(null));
    });
  });

  describe("AC-6: Unified migration pipeline, pre_migration_backup, issue prefixing & forward-version blocking", () => {
    it("migrates across load, exportJson (read-only), previewImport, commitImport, getPreImportBackupSummary, and restorePreImportBackup", async () => {
      const store = createBackingStore();
      const v1 = createV1Adapter({}, store);
      const v2 = createV2Adapter({ normalizePayload: normalizeLeanDemoV1 }, store);

      // Save v1 data via v1 adapter
      await v1.save(makeV1Snapshot(["Kitchen"], "2026-05-01T08:00:00.000Z", "v1-note"), {
        now: "2026-05-01T08:30:00.000Z",
      });

      // 1. exportJson on v2 migrates in-memory WITHOUT mutating stored v1 record
      const exported = await v2.exportJson({
        now: "2026-05-02T08:00:00.000Z",
        local_date: "2026-05-02",
        record_export: false,
      });
      expect(exported.ok).toBe(true);
      if (!exported.ok) return;
      const exportedEnvelope = JSON.parse(exported.value.json) as SnapshotEnvelope<DemoPayloadV2>;
      expect(exportedEnvelope.schema_version).toBe(2);
      expect(exportedEnvelope.payload.migrated_tag).toBe("from-v1");
      expect(store.snapshots.has("pre_migration_backup")).toBe(false);
      expect(
        (store.snapshots.get("current") as { envelope: { schema_version: number } }).envelope
          .schema_version,
      ).toBe(1);

      // 2. previewImport of lean v1 seed normalizes BEFORE migrating v1 -> v2
      const leanV1Seed = JSON.stringify({
        schema_version: 1,
        exported_at: "2026-05-01T09:00:00.000Z",
        payload: { spaces: ["Garage"] },
      });
      const preview = await v2.previewImport(leanV1Seed);
      expect(preview.ok).toBe(true);
      if (!preview.ok) return;
      expect(preview.value.incoming_schema_version).toBe(1);
      expect(preview.value.migrated_from_version).toBe(1);
      expect(preview.value.normalized_defaults_applied).toBe(true);
      expect(preview.value.current_state).toBe("valid");
      expect(preview.value.current_schema_version).toBe(1);

      // 3. load() migrates v1 -> v2, saves pre_migration_backup, preserves freshness, bumps revision
      const loaded = await v2.load();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok || loaded.value.snapshot === null) return;
      expect(loaded.value.migrated_from_version).toBe(1);
      expect(loaded.value.snapshot.schema_version).toBe(2);
      expect(loaded.value.snapshot.payload).toEqual({
        spaces: ["Kitchen"],
        notes: "v1-note",
        migrated_tag: "from-v1",
      });
      expect(loaded.value.meta.revision).toBe(2);
      expect(loaded.value.meta.unexported_change_count).toBe(1);
      expect(store.snapshots.has("pre_migration_backup")).toBe(true);

      // 4. commitImport of lean v1 seed normalizes + migrates
      const committed = await v2.commitImport(leanV1Seed, {
        now: "2026-05-02T09:00:00.000Z",
      });
      expect(committed.ok).toBe(true);
      if (!committed.ok) return;
      expect(committed.value.migrated_from_version).toBe(1);
      expect(committed.value.normalized_defaults_applied).toBe(true);
      expect(committed.value.snapshot.payload).toEqual({
        spaces: ["Garage"],
        notes: "default-note",
        migrated_tag: "from-v1",
      });

      // 5. v1 pre_import_backup inspected and restored cleanly on v2 adapter
      store.snapshots.set("pre_import_backup", {
        envelope: makeV1Snapshot(["OldV1"], "2026-05-01T07:00:00.000Z", "backup-v1"),
        saved_at: "2026-05-01T07:30:00.000Z",
        kind: "pre_import_backup",
        original_revision: 1,
        original_first_modified_at: "2026-05-01T07:30:00.000Z",
        original_last_modified_at: "2026-05-01T07:30:00.000Z",
        original_last_exported_at: null,
        original_unexported_change_count: 1,
        original_nudge_dismissed_at: null,
        original_nudge_dismissed_change_count: null,
      });

      const backupSummary = await v2.getPreImportBackupSummary();
      expect(backupSummary.ok).toBe(true);
      if (!backupSummary.ok) return;
      expect(backupSummary.value?.summary).toEqual({ space_count: 1, first_space: "OldV1" });

      const restored = await v2.restorePreImportBackup({ now: "2026-05-02T10:00:00.000Z" });
      expect(restored.ok).toBe(true);
      if (!restored.ok) return;
      expect(restored.value.migrated_from_version).toBe(1);
      expect(restored.value.snapshot.schema_version).toBe(2);
      expect(restored.value.snapshot.payload).toEqual({
        spaces: ["OldV1"],
        notes: "backup-v1",
        migrated_tag: "from-v1",
      });

      // 6. clear() deletes current, pre_import_backup, AND pre_migration_backup
      expect(store.snapshots.has("pre_migration_backup")).toBe(true);
      const cleared = await v2.clear();
      expect(cleared.ok).toBe(true);
      expect(store.snapshots.size).toBe(0);
    });

    it("prefixes payload-relative migration_failed issues with payload.* across stored-record paths", async () => {
      const store = createBackingStore();
      const v1 = createV1Adapter({}, store);
      const v2 = createV2Adapter({}, store);

      await v1.save(makeV1Snapshot(["Kitchen"], "2026-05-01T08:00:00.000Z", "FAIL_MIGRATION"));

      const loadErr = await v2.load();
      expect(loadErr.ok).toBe(false);
      if (!loadErr.ok) {
        expect(loadErr.error.code).toBe("MIGRATION_FAILED");
        expect(loadErr.error.issues?.[0]?.path).toBe("payload.notes");
      }

      const exportErr = await v2.exportJson();
      expect(exportErr.ok).toBe(false);
      if (!exportErr.ok) {
        expect(exportErr.error.code).toBe("MIGRATION_FAILED");
        expect(exportErr.error.issues?.[0]?.path).toBe("payload.notes");
      }

      // Also on pre_import_backup
      store.snapshots.set("pre_import_backup", {
        envelope: makeV1Snapshot(["Kitchen"], "2026-05-01T08:00:00.000Z", "FAIL_MIGRATION"),
        saved_at: "2026-05-01T08:00:00.000Z",
        kind: "pre_import_backup",
        original_revision: 1,
        original_first_modified_at: null,
        original_last_modified_at: null,
        original_last_exported_at: null,
        original_unexported_change_count: 0,
        original_nudge_dismissed_at: null,
        original_nudge_dismissed_change_count: null,
      });

      const summaryErr = await v2.getPreImportBackupSummary();
      expect(summaryErr.ok).toBe(false);
      if (!summaryErr.ok) {
        expect(summaryErr.error.code).toBe("MIGRATION_FAILED");
        expect(summaryErr.error.issues?.[0]?.path).toBe("payload.notes");
      }

      const restoreErr = await v2.restorePreImportBackup();
      expect(restoreErr.ok).toBe(false);
      if (!restoreErr.ok) {
        expect(restoreErr.error.code).toBe("MIGRATION_FAILED");
        expect(restoreErr.error.issues?.[0]?.path).toBe("payload.notes");
      }
    });

    it("blocks stale v1 adapter from overwriting v2 data on save, commitImport, and restorePreImportBackup", async () => {
      const store = createBackingStore();
      const v1 = createV1Adapter({}, store);
      const v2 = createV2Adapter({}, store);

      const v2Snapshot: SnapshotEnvelope<DemoPayloadV2> = {
        schema_version: 2,
        exported_at: "2026-05-02T08:00:00.000Z",
        payload: { spaces: ["Kitchen"], notes: "v2", migrated_tag: "native" },
      };
      const savedV2 = await v2.save(v2Snapshot);
      expect(savedV2.ok).toBe(true);

      // Seed a valid v1 backup so restorePreImportBackup reaches the current-state check
      store.snapshots.set("pre_import_backup", {
        envelope: makeV1Snapshot(["OldV1"]),
        saved_at: "2026-05-01T08:00:00.000Z",
        kind: "pre_import_backup",
        original_revision: 0,
        original_first_modified_at: null,
        original_last_modified_at: null,
        original_last_exported_at: null,
        original_unexported_change_count: 0,
        original_nudge_dismissed_at: null,
        original_nudge_dismissed_change_count: null,
      });

      // Read paths report UNSUPPORTED_SCHEMA_VERSION / unsupported_version
      const loadRes = await v1.load();
      expect(loadRes.ok).toBe(false);
      if (!loadRes.ok) {
        expect(loadRes.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
        expect(loadRes.error.found_version).toBe(2);
        expect(loadRes.error.supported_version).toBe(1);
      }

      const previewRes = await v1.previewImport(JSON.stringify(makeV1Snapshot(["Incoming"])));
      expect(previewRes.ok).toBe(true);
      if (!previewRes.ok) return;
      expect(previewRes.value.current_state).toBe("unsupported_version");
      expect(previewRes.value.current_schema_version).toBe(2);

      // Write paths are all blocked
      const saveBlocked = await v1.save(makeV1Snapshot(["OverwriteAttempt"]));
      expect(saveBlocked.ok).toBe(false);
      if (!saveBlocked.ok) {
        expect(saveBlocked.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
      }

      const importBlocked = await v1.commitImport(
        JSON.stringify(makeV1Snapshot(["OverwriteAttempt"])),
      );
      expect(importBlocked.ok).toBe(false);
      if (!importBlocked.ok) {
        expect(importBlocked.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
      }

      const restoreBlocked = await v1.restorePreImportBackup();
      expect(restoreBlocked.ok).toBe(false);
      if (!restoreBlocked.ok) {
        expect(restoreBlocked.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
      }

      // Downgrade check: v2 adapter rejects saving a v1 snapshot
      const downgradeSave = await v2.save({
        schema_version: 1,
        exported_at: "2026-05-02T08:00:00.000Z",
        payload: { spaces: ["Kitchen"], notes: "v2", migrated_tag: "native" },
      });
      expect(downgradeSave.ok).toBe(false);
      if (!downgradeSave.ok) {
        expect(downgradeSave.error.code).toBe("INVALID_SNAPSHOT");
      }

      // v2 data remains completely untouched
      const verifyV2 = await v2.load();
      expect(verifyV2.ok && verifyV2.value.snapshot?.payload.spaces).toEqual(["Kitchen"]);
    });
  });

  describe("AC-7: maxJsonBytes, no-op save, import freshness reset, deferred export & nudge dismiss", () => {
    it("enforces maxJsonBytes on save, previewImport, and commitImport", async () => {
      const adapter = createV1Adapter({ maxJsonBytes: 120 });
      const bigSnapshot = makeV1Snapshot(["A".repeat(200)]);

      const saveRes = await adapter.save(bigSnapshot);
      expect(saveRes.ok).toBe(false);
      if (!saveRes.ok) {
        expect(saveRes.error.code).toBe("PAYLOAD_TOO_LARGE");
        expect(saveRes.error.max_bytes).toBe(120);
        expect(saveRes.error.byte_size).toBeGreaterThan(120);
      }

      const rawBig = JSON.stringify(bigSnapshot);
      const previewRes = await adapter.previewImport(rawBig);
      expect(previewRes.ok).toBe(false);
      if (!previewRes.ok) {
        expect(previewRes.error.code).toBe("PAYLOAD_TOO_LARGE");
      }

      const commitRes = await adapter.commitImport(rawBig);
      expect(commitRes.ok).toBe(false);
      if (!commitRes.ok) {
        expect(commitRes.error.code).toBe("PAYLOAD_TOO_LARGE");
      }
    });

    it("skips no-op saves regardless of key order, sets first_modified_at=null on commitImport, and supports record_export=false, markExported, and dismissBackupNudge", async () => {
      const adapter = createV1Adapter();

      // commitImport sets first_modified_at: null, unexported_change_count: 0, last_exported_at: null
      const committed = await adapter.commitImport(
        JSON.stringify(makeV1Snapshot(["Kitchen"], "2026-05-01T08:00:00.000Z", "note")),
        { now: "2026-05-01T09:00:00.000Z" },
      );
      expect(committed.ok).toBe(true);
      if (!committed.ok) return;
      expect(committed.value.meta).toMatchObject({
        revision: 1,
        first_modified_at: null,
        last_modified_at: "2026-05-01T09:00:00.000Z",
        last_exported_at: null,
        unexported_change_count: 0,
        nudge_dismissed_at: null,
        nudge_dismissed_change_count: null,
      });

      // dismissBackupNudge is a clean no-op when unexported_change_count === 0
      const noopDismiss = await adapter.dismissBackupNudge("2026-05-01T09:30:00.000Z");
      expect(noopDismiss.ok && noopDismiss.value.nudge_dismissed_at).toBeNull();

      // No-op save with same payload (even with different object key order)
      const sameDifferentKeyOrder: SnapshotEnvelope<DemoPayloadV1> = {
        schema_version: 1,
        exported_at: "2026-05-01T10:00:00.000Z",
        payload: { notes: "note", spaces: ["Kitchen"] },
      };
      const noopSave = await adapter.save(sameDifferentKeyOrder, {
        now: "2026-05-01T10:00:00.000Z",
      });
      expect(noopSave.ok).toBe(true);
      if (!noopSave.ok) return;
      expect(noopSave.value.changed).toBe(false);
      expect(noopSave.value.revision).toBe(1);
      expect(noopSave.value.meta.unexported_change_count).toBe(0);

      // First real edit sets first_modified_at and increments unexported_change_count
      const edit1 = await adapter.save(makeV1Snapshot(["Kitchen", "Yard"]), {
        now: "2026-05-05T10:00:00.000Z",
      });
      expect(edit1.ok).toBe(true);
      if (!edit1.ok) return;
      expect(edit1.value.changed).toBe(true);
      expect(edit1.value.revision).toBe(2);
      expect(edit1.value.meta.first_modified_at).toBe("2026-05-05T10:00:00.000Z");
      expect(edit1.value.meta.unexported_change_count).toBe(1);

      // dismissBackupNudge updates snooze fields without bumping revision
      const dismissed = await adapter.dismissBackupNudge("2026-05-05T11:00:00.000Z");
      expect(dismissed.ok).toBe(true);
      if (!dismissed.ok) return;
      expect(dismissed.value.revision).toBe(2);
      expect(dismissed.value.nudge_dismissed_at).toBe("2026-05-05T11:00:00.000Z");
      expect(dismissed.value.nudge_dismissed_change_count).toBe(1);

      // exportJson with record_export: false leaves metadata unchanged
      const deferredExport = await adapter.exportJson({
        now: "2026-05-05T12:00:00.000Z",
        local_date: "2026-05-05",
        record_export: false,
      });
      expect(deferredExport.ok).toBe(true);
      if (!deferredExport.ok) return;
      expect(deferredExport.value.metadata_updated).toBe(false);
      expect(deferredExport.value.meta.unexported_change_count).toBe(1);

      // markExported with stale expected_revision returns metadata_updated: false
      const staleMark = await adapter.markExported({
        expected_revision: 1,
        now: "2026-05-05T12:05:00.000Z",
      });
      expect(staleMark.ok).toBe(true);
      if (!staleMark.ok) return;
      expect(staleMark.value.metadata_updated).toBe(false);
      expect(staleMark.value.meta.unexported_change_count).toBe(1);

      // markExported with matching expected_revision resets freshness without bumping revision
      const matchedMark = await adapter.markExported({
        expected_revision: 2,
        now: "2026-05-05T12:10:00.000Z",
      });
      expect(matchedMark.ok).toBe(true);
      if (!matchedMark.ok) return;
      expect(matchedMark.value.metadata_updated).toBe(true);
      expect(matchedMark.value.meta).toMatchObject({
        revision: 2,
        first_modified_at: null,
        last_exported_at: "2026-05-05T12:10:00.000Z",
        unexported_change_count: 0,
        nudge_dismissed_at: null,
        nudge_dismissed_change_count: null,
      });
    });

    it("returns NOT_FOUND from markExported when store is empty", async () => {
      const adapter = createV1Adapter();
      const res = await adapter.markExported();
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("NOT_FOUND");
      }
    });
  });

  describe("AC-8: Post-clear revision handoff & optimistic REVISION_CONFLICT checks", () => {
    it("increments revision on clear, preserves it in load(), and enforces expected_revision across all write methods", async () => {
      const adapter = createV1Adapter();

      await adapter.save(makeV1Snapshot(["Room 1"]), { expected_revision: 0 });
      await adapter.commitImport(JSON.stringify(makeV1Snapshot(["Room 2"])), {
        expected_revision: 1,
      });

      // Stale expected_revision fails atomically on save, commitImport, restorePreImportBackup, clear
      const saveConflict = await adapter.save(makeV1Snapshot(["Room 3"]), {
        expected_revision: 1,
      });
      expect(saveConflict.ok).toBe(false);
      if (!saveConflict.ok) {
        expect(saveConflict.error).toMatchObject({
          code: "REVISION_CONFLICT",
          expected_revision: 1,
          actual_revision: 2,
        });
      }

      const importConflict = await adapter.commitImport(
        JSON.stringify(makeV1Snapshot(["Room 3"])),
        { expected_revision: 0 },
      );
      expect(importConflict.ok).toBe(false);
      if (!importConflict.ok) {
        expect(importConflict.error).toMatchObject({
          code: "REVISION_CONFLICT",
          expected_revision: 0,
          actual_revision: 2,
        });
      }

      const restoreConflict = await adapter.restorePreImportBackup({ expected_revision: 1 });
      expect(restoreConflict.ok).toBe(false);
      if (!restoreConflict.ok) {
        expect(restoreConflict.error).toMatchObject({
          code: "REVISION_CONFLICT",
          expected_revision: 1,
          actual_revision: 2,
        });
      }

      const clearConflict = await adapter.clear({ expected_revision: 1 });
      expect(clearConflict.ok).toBe(false);
      if (!clearConflict.ok) {
        expect(clearConflict.error).toMatchObject({
          code: "REVISION_CONFLICT",
          expected_revision: 1,
          actual_revision: 2,
        });
      }

      // Clear with matching revision bumps revision to 3
      const clearOk = await adapter.clear({ expected_revision: 2 });
      expect(clearOk).toEqual(ok(undefined));

      const afterClear = await adapter.load();
      expect(afterClear.ok).toBe(true);
      if (!afterClear.ok) return;
      expect(afterClear.value.snapshot).toBeNull();
      expect(afterClear.value.meta.revision).toBe(3);
      expect(afterClear.value.meta.last_modified_at).toBeNull();
      expect(afterClear.value.meta.payload_checksum).toBeNull();

      // Subsequent save succeeds using revision returned by load()
      const nextSave = await adapter.save(makeV1Snapshot(["Fresh"]), { expected_revision: 3 });
      expect(nextSave.ok && nextSave.value.revision).toBe(4);
    });
  });

  describe("AC-9: Volatile mode, subscribe/close lifecycle, input validation & never-reject invariant", () => {
    it("exposes volatile persistence_mode, idempotent subscribe/unsubscribe without self-echo, and STORAGE_UNAVAILABLE after close()", async () => {
      const adapter = createV1Adapter();
      expect(adapter.persistence_mode).toBe("volatile");

      const listener = vi.fn();
      const unsubscribe = adapter.subscribe(listener);
      await adapter.save(makeV1Snapshot(["Kitchen"]));
      expect(listener).not.toHaveBeenCalled();

      // Unsubscribe is idempotent
      unsubscribe();
      unsubscribe();

      // Close is idempotent
      adapter.close();
      adapter.close();

      const validJson = JSON.stringify(makeV1Snapshot(["Kitchen"]));
      const calls = await Promise.all([
        adapter.load(),
        adapter.save(makeV1Snapshot(["Kitchen"])),
        adapter.clear(),
        adapter.getMetadata(),
        adapter.dismissBackupNudge(),
        adapter.exportJson(),
        adapter.markExported(),
        adapter.exportRawStoredJson(),
        adapter.previewImport(validJson),
        adapter.commitImport(validJson),
        adapter.importJson(validJson),
        adapter.getPreImportBackupSummary(),
        adapter.restorePreImportBackup(),
        adapter.clearPreImportBackup(),
      ]);

      for (const result of calls) {
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("STORAGE_UNAVAILABLE");
        }
      }
    });

    it("returns INVALID_INPUT for invalid config and invalid method arguments without ever rejecting", async () => {
      const badSchemaAdapter = createV1Adapter({ schemaVersion: 0 });
      const badSchemaLoad = await badSchemaAdapter.load();
      expect(badSchemaLoad.ok).toBe(false);
      if (!badSchemaLoad.ok) {
        expect(badSchemaLoad.error.code).toBe("INVALID_INPUT");
      }

      const badMaxBytesAdapter = createV1Adapter({ maxJsonBytes: -10 });
      const badMaxBytesMeta = await badMaxBytesAdapter.getMetadata();
      expect(badMaxBytesMeta.ok).toBe(false);
      if (!badMaxBytesMeta.ok) {
        expect(badMaxBytesMeta.error.code).toBe("INVALID_INPUT");
      }

      const adapter = createV1Adapter();
      const validSnapshot = makeV1Snapshot(["Kitchen"]);
      const validJson = JSON.stringify(validSnapshot);

      const invalidChecks = await Promise.all([
        adapter.save(validSnapshot, { expected_revision: -1 }),
        adapter.save(validSnapshot, { expected_revision: 1.5 }),
        adapter.save(validSnapshot, { now: "not-a-timestamp" }),
        adapter.clear({ expected_revision: Number.NaN }),
        adapter.dismissBackupNudge("2026-05-01"),
        adapter.exportJson({ now: "bad-ts" }),
        adapter.exportJson({ local_date: "2026-99-99" }),
        adapter.markExported({ expected_revision: -5 }),
        adapter.markExported({ now: "bad" }),
        adapter.exportRawStoredJson({ local_date: "not-a-date" }),
        adapter.commitImport(validJson, { expected_revision: -1 }),
        adapter.commitImport(validJson, { now: "bad" }),
        adapter.restorePreImportBackup({ expected_revision: -1 }),
        adapter.restorePreImportBackup({ now: "bad" }),
        adapter.previewImport(123 as unknown as string),
        adapter.commitImport(null as unknown as string),
      ]);

      for (const res of invalidChecks) {
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_INPUT");
        }
      }

      // Throwing clock or validator still resolves to Result err instead of rejecting
      const throwingClockAdapter = createV1Adapter({
        clock: () => {
          throw new Error("Clock exploded");
        },
      });
      const clockErr = await throwingClockAdapter.save(validSnapshot);
      expect(clockErr.ok).toBe(false);
      if (!clockErr.ok) {
        expect(clockErr.error.code).toBe("INVALID_INPUT");
      }
    });

    it("rejects malformed JSON, invalid snapshot envelopes, and corrupt pre_import_backup metadata cleanly", async () => {
      const store = createBackingStore();
      const adapter = createV1Adapter({ normalizePayload: normalizeLeanDemoV1 }, store);

      const badJson = await adapter.previewImport("{bad json");
      expect(badJson.ok).toBe(false);
      if (!badJson.ok) {
        expect(badJson.error.code).toBe("INVALID_JSON");
      }

      // Normalization issue + payload validation issue reported together in one pass
      const combinedIssues = await adapter.commitImport(
        JSON.stringify({
          schema_version: 1,
          exported_at: "2026-05-01T08:00:00.000Z",
          payload: { due_date: "2026-06-01", spaces: [42] },
        }),
      );
      expect(combinedIssues.ok).toBe(false);
      if (!combinedIssues.ok) {
        expect(combinedIssues.error.code).toBe("INVALID_SNAPSHOT");
        const paths = combinedIssues.error.issues?.map((i) => i.path);
        expect(paths).toContain("payload.due_date");
        expect(paths).toContain("payload.spaces");
      }

      // Corrupt pre_import_backup metadata field (invalid kind)
      store.snapshots.set("pre_import_backup", {
        envelope: makeV1Snapshot(["ValidEnvelope"]),
        saved_at: "2026-05-01T08:00:00.000Z",
        kind: "invalid_kind",
        original_revision: 1,
        original_first_modified_at: null,
        original_last_modified_at: null,
        original_last_exported_at: null,
        original_unexported_change_count: 0,
        original_nudge_dismissed_at: null,
        original_nudge_dismissed_change_count: null,
      });

      const corruptSummary = await adapter.getPreImportBackupSummary();
      expect(corruptSummary.ok).toBe(false);
      if (!corruptSummary.ok) {
        expect(corruptSummary.error.code).toBe("CORRUPT_STORED_DATA");
      }

      // Preserve optional sync fields in BackupMetadata across save/export
      store.snapshots.clear();
      store.meta.set("state", {
        revision: 0,
        first_modified_at: null,
        last_modified_at: null,
        last_exported_at: null,
        unexported_change_count: 0,
        nudge_dismissed_at: null,
        nudge_dismissed_change_count: null,
        payload_checksum: null,
        base_sync_revision: 7,
        last_synced_at: "2026-05-01T07:00:00.000Z",
      } satisfies BackupMetadata);

      const savedWithSync = await adapter.save(makeV1Snapshot(["SyncSpace"]));
      expect(savedWithSync.ok).toBe(true);
      if (!savedWithSync.ok) return;
      expect(savedWithSync.value.meta.base_sync_revision).toBe(7);
      expect(savedWithSync.value.meta.last_synced_at).toBe("2026-05-01T07:00:00.000Z");
    });

    it("uses default clocks and null summaries when optional config fields are omitted, and validates incoming save envelopes and payloads", async () => {
      const adapter = new InMemoryStorageAdapter<DemoPayloadV1>({
        validatePayload: validateDemoPayloadV1,
      });

      expect(await adapter.exportJson()).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND" },
      });
      expect(await adapter.dismissBackupNudge()).toMatchObject({
        ok: true,
        value: { last_modified_at: null, nudge_dismissed_at: null },
      });

      const badEnvelopeSave = await adapter.save({
        schema_version: SCHEMA_VERSION,
        exported_at: "not-a-timestamp",
        payload: { spaces: ["Kitchen"] },
      });
      expect(badEnvelopeSave.ok).toBe(false);
      if (!badEnvelopeSave.ok) {
        expect(badEnvelopeSave.error.code).toBe("INVALID_SNAPSHOT");
      }

      const futureVersionSave = await adapter.save({
        schema_version: 9,
        exported_at: "2026-05-01T10:00:00.000Z",
        payload: { spaces: ["Kitchen"] },
      });
      expect(futureVersionSave.ok).toBe(false);
      if (!futureVersionSave.ok) {
        expect(futureVersionSave.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
        expect(futureVersionSave.error.found_version).toBe(9);
      }

      const badPayloadSave = await adapter.save({
        schema_version: SCHEMA_VERSION,
        exported_at: "2026-05-01T10:00:00.000Z",
        payload: { spaces: [123] } as unknown as DemoPayloadV1,
      });
      expect(badPayloadSave.ok).toBe(false);
      if (!badPayloadSave.ok) {
        expect(badPayloadSave.error.code).toBe("INVALID_SNAPSHOT");
        expect(badPayloadSave.error.issues?.[0]?.path).toBe("payload.spaces");
      }

      // Default clocks work seamlessly for save, exportJson, previewImport, commitImport, and raw export
      const saved = await adapter.save(
        createSnapshotEnvelope({ spaces: ["Attic"] }, "2026-05-01T10:00:00.000Z"),
      );
      expect(saved.ok).toBe(true);

      const exported = await adapter.exportJson();
      expect(exported.ok).toBe(true);
      if (!exported.ok) return;
      expect(exported.value.filename).toMatch(/^casaops-backup-\d{4}-\d{2}-\d{2}\.json$/);

      const preview = await adapter.previewImport(exported.value.json);
      expect(preview.ok).toBe(true);
      if (!preview.ok) return;
      expect(preview.value.incoming_summary).toBeNull();
      expect(preview.value.current_summary).toBeNull();

      const rawExport = await adapter.exportRawStoredJson();
      expect(rawExport.ok).toBe(true);
      if (!rawExport.ok) return;
      expect(rawExport.value.filename).toMatch(/^casaops-raw-recovery-\d{4}-\d{2}-\d{2}\.json$/);

      const badImportJson = await adapter.importJson("{broken");
      expect(badImportJson.ok).toBe(false);
      if (!badImportJson.ok) {
        expect(badImportJson.error.code).toBe("INVALID_JSON");
      }
    });

    it("deterministically detects concurrent revision drift during exportJson without failing or wiping fresh edits", async () => {
      const store = createBackingStore();
      const adapter = createV1Adapter({}, store);
      await adapter.save(makeV1Snapshot(["Initial"]), { now: "2026-05-01T08:00:00.000Z" });

      const originalDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
      let releaseFirstDigest: (() => void) | undefined;
      let firstDigestEntered: (() => void) | undefined;
      const firstDigestStarted = new Promise<void>((resolve) => {
        firstDigestEntered = resolve;
      });
      let digestCalls = 0;

      const digestSpy = vi
        .spyOn(globalThis.crypto.subtle, "digest")
        .mockImplementation(async (algorithm, data) => {
          digestCalls += 1;
          if (digestCalls === 1) {
            firstDigestEntered?.();
            await new Promise<void>((resolve) => {
              releaseFirstDigest = resolve;
            });
          }
          return originalDigest(algorithm, data);
        });

      try {
        const exportPromise = adapter.exportJson({
          now: "2026-05-01T09:00:00.000Z",
          local_date: "2026-05-01",
        });
        await firstDigestStarted;

        // Concurrent save completes while exportJson is suspended awaiting its digest
        const saveRes = await adapter.save(makeV1Snapshot(["ConcurrentEdit"]), {
          now: "2026-05-01T09:00:01.000Z",
        });
        expect(saveRes.ok).toBe(true);
        if (!saveRes.ok) return;
        expect(saveRes.value.revision).toBe(2);
        expect(saveRes.value.meta.unexported_change_count).toBe(2);

        releaseFirstDigest?.();
        const exportRes = await exportPromise;
        expect(exportRes.ok).toBe(true);
        if (!exportRes.ok) return;

        expect(exportRes.value.json).toContain("Initial");
        expect(exportRes.value.revision).toBe(1);
        expect(exportRes.value.metadata_updated).toBe(false);
        expect(exportRes.value.meta.revision).toBe(2);
        expect(exportRes.value.meta.unexported_change_count).toBe(2);
        expect(exportRes.value.meta.last_exported_at).toBeNull();

        const metaAfter = await adapter.getMetadata();
        expect(metaAfter.ok).toBe(true);
        if (!metaAfter.ok) return;
        expect(metaAfter.value.revision).toBe(2);
        expect(metaAfter.value.unexported_change_count).toBe(2);
        expect(metaAfter.value.last_exported_at).toBeNull();
      } finally {
        releaseFirstDigest?.();
        digestSpy.mockRestore();
      }
    });

    it("does not overwrite concurrent clear() or regress concurrent save() during dismissBackupNudge()", async () => {
      const store = createBackingStore();
      const adapter = createV1Adapter({}, store);
      await adapter.save(makeV1Snapshot(["Initial"]), { now: "2026-05-01T08:00:00.000Z" });

      // Race 1: dismissBackupNudge yields on microtask while clear() completes synchronously
      const dismissDuringClear = adapter.dismissBackupNudge("2026-05-01T09:00:00.000Z");
      const clearRes = await adapter.clear();
      const dismissRes1 = await dismissDuringClear;

      expect(clearRes).toEqual(ok(undefined));
      expect(dismissRes1.ok).toBe(true);
      if (!dismissRes1.ok) return;
      expect(dismissRes1.value.revision).toBe(2);
      expect(dismissRes1.value.last_modified_at).toBeNull();
      expect(dismissRes1.value.nudge_dismissed_at).toBeNull();

      const metaAfterClear = await adapter.getMetadata();
      expect(metaAfterClear.ok).toBe(true);
      if (!metaAfterClear.ok) return;
      expect(metaAfterClear.value.revision).toBe(2);
      expect(metaAfterClear.value.last_modified_at).toBeNull();
      expect(metaAfterClear.value.nudge_dismissed_at).toBeNull();

      // Race 2: healed-meta dismissBackupNudge suspended on digest while save() advances revision
      await adapter.save(makeV1Snapshot(["BeforeRace"]), { now: "2026-05-01T09:10:00.000Z" });
      store.meta.set("state", { revision: 3, unexported_change_count: Number.NaN });

      const originalDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
      let releaseFirstDigest: (() => void) | undefined;
      let firstDigestEntered: (() => void) | undefined;
      const firstDigestStarted = new Promise<void>((resolve) => {
        firstDigestEntered = resolve;
      });
      let digestCalls = 0;

      const digestSpy = vi
        .spyOn(globalThis.crypto.subtle, "digest")
        .mockImplementation(async (algorithm, data) => {
          digestCalls += 1;
          if (digestCalls === 1) {
            firstDigestEntered?.();
            await new Promise<void>((resolve) => {
              releaseFirstDigest = resolve;
            });
          }
          return originalDigest(algorithm, data);
        });

      try {
        const dismissPromise = adapter.dismissBackupNudge("2026-05-01T10:00:00.000Z");
        await firstDigestStarted;

        const saveRes = await adapter.save(makeV1Snapshot(["AfterRace"]), {
          now: "2026-05-01T09:30:00.000Z",
        });
        expect(saveRes.ok).toBe(true);
        if (!saveRes.ok) return;
        expect(saveRes.value.revision).toBe(4);
        expect(saveRes.value.meta.unexported_change_count).toBe(2);

        releaseFirstDigest?.();
        const dismissRes2 = await dismissPromise;
        expect(dismissRes2.ok).toBe(true);
        if (!dismissRes2.ok) return;
        expect(dismissRes2.value.revision).toBe(4);
        expect(dismissRes2.value.unexported_change_count).toBe(2);
        expect(dismissRes2.value.nudge_dismissed_at).toBe("2026-05-01T10:00:00.000Z");
        expect(dismissRes2.value.nudge_dismissed_change_count).toBe(2);

        const metaAfterSave = await adapter.getMetadata();
        expect(metaAfterSave.ok).toBe(true);
        if (!metaAfterSave.ok) return;
        expect(metaAfterSave.value.revision).toBe(4);
        expect(metaAfterSave.value.payload_checksum).toBe(saveRes.value.meta.payload_checksum);
      } finally {
        releaseFirstDigest?.();
        digestSpy.mockRestore();
      }
    });

    it("guards markExported({ expected_revision }) against concurrent save() and clear() across awaits", async () => {
      const store = createBackingStore();
      const adapter = createV1Adapter({}, store);
      await adapter.save(makeV1Snapshot(["Initial"]), { now: "2026-05-01T08:00:00.000Z" });
      store.meta.set("state", { revision: 1, unexported_change_count: Number.NaN });

      const originalDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
      let releaseFirstDigest: (() => void) | undefined;
      let firstDigestEntered: (() => void) | undefined;
      const firstDigestStarted = new Promise<void>((resolve) => {
        firstDigestEntered = resolve;
      });
      let digestCalls = 0;

      const digestSpy = vi
        .spyOn(globalThis.crypto.subtle, "digest")
        .mockImplementation(async (algorithm, data) => {
          digestCalls += 1;
          if (digestCalls === 1) {
            firstDigestEntered?.();
            await new Promise<void>((resolve) => {
              releaseFirstDigest = resolve;
            });
          }
          return originalDigest(algorithm, data);
        });

      try {
        const markPromise = adapter.markExported({
          expected_revision: 1,
          now: "2026-05-01T09:00:00.000Z",
        });
        await firstDigestStarted;

        // Concurrent save advances revision from 1 -> 2 before markExported resumes
        const saveRes = await adapter.save(makeV1Snapshot(["ConcurrentSave"]), {
          now: "2026-05-01T08:30:00.000Z",
        });
        expect(saveRes.ok).toBe(true);
        if (!saveRes.ok) return;
        expect(saveRes.value.revision).toBe(2);
        expect(saveRes.value.meta.unexported_change_count).toBe(2);

        releaseFirstDigest?.();
        const markRes = await markPromise;
        expect(markRes.ok).toBe(true);
        if (!markRes.ok) return;
        expect(markRes.value.metadata_updated).toBe(false);
        expect(markRes.value.meta.revision).toBe(2);
        expect(markRes.value.meta.unexported_change_count).toBe(2);
        expect(markRes.value.meta.last_exported_at).toBeNull();

        const metaAfter = await adapter.getMetadata();
        expect(metaAfter.ok).toBe(true);
        if (!metaAfter.ok) return;
        expect(metaAfter.value.revision).toBe(2);
        expect(metaAfter.value.unexported_change_count).toBe(2);
        expect(metaAfter.value.last_exported_at).toBeNull();
      } finally {
        releaseFirstDigest?.();
        digestSpy.mockRestore();
      }

      // Concurrent clear during markExported microtask resolves cleanly to NOT_FOUND
      const markDuringClear = adapter.markExported({ expected_revision: 2 });
      const clearRes = await adapter.clear();
      const markClearRes = await markDuringClear;
      expect(clearRes).toEqual(ok(undefined));
      expect(markClearRes.ok).toBe(false);
      if (!markClearRes.ok) {
        expect(markClearRes.error.code).toBe("NOT_FOUND");
      }
    });

    it("handles throwing validators/clocks and malformed options/config without ever rejecting", async () => {
      const badConfigs = [
        null as unknown as StorageAdapterConfig<DemoPayloadV1>,
        { validatePayload: "nope" as unknown as StructuredPayloadValidator<DemoPayloadV1> },
        {
          validatePayload: validateDemoPayloadV1,
          normalizePayload: "nope" as unknown as PayloadNormalizer,
        },
        {
          validatePayload: validateDemoPayloadV1,
          migrations: "nope" as unknown as SnapshotMigrationRegistry,
        },
        {
          validatePayload: validateDemoPayloadV1,
          summarizePayload: "nope" as unknown as (p: DemoPayloadV1) => DemoSummary,
        },
        { validatePayload: validateDemoPayloadV1, clock: "nope" as unknown as () => string },
        {
          validatePayload: validateDemoPayloadV1,
          localDateClock: "nope" as unknown as () => string,
        },
      ];

      for (const cfg of badConfigs) {
        const badAdapter = new InMemoryStorageAdapter(cfg);
        const res = await badAdapter.load();
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_INPUT");
        }
      }

      const throwingValidatorAdapter = createV1Adapter({
        validatePayload: () => {
          throw new Error("Validator crash");
        },
      });
      const validatorErr = await throwingValidatorAdapter.save(makeV1Snapshot(["Room"]));
      expect(validatorErr.ok).toBe(false);
      if (!validatorErr.ok) {
        expect(validatorErr.error.code).toBe("STORAGE_UNAVAILABLE");
        expect(validatorErr.error.cause_name).toBe("Error");
      }

      const throwingLocalDateAdapter = createV1Adapter({
        localDateClock: () => {
          throw new Error("Date clock crash");
        },
      });
      const dateErr = await throwingLocalDateAdapter.exportRawStoredJson();
      expect(dateErr.ok).toBe(false);
      if (!dateErr.ok) {
        expect(dateErr.error.code).toBe("INVALID_INPUT");
      }

      const adapter = createV1Adapter();
      const validJson = JSON.stringify(makeV1Snapshot(["Room"]));
      const malformedOptionResults = await Promise.all([
        adapter.save(makeV1Snapshot(["Room"]), "bad" as unknown as { expected_revision?: number }),
        adapter.clear("bad" as unknown as { expected_revision?: number }),
        adapter.exportJson("bad" as unknown as { record_export?: boolean }),
        adapter.exportJson({ record_export: "yes" as unknown as boolean }),
        adapter.markExported("bad" as unknown as { expected_revision?: number }),
        adapter.exportRawStoredJson("bad" as unknown as { local_date?: string }),
        adapter.commitImport(validJson, "bad" as unknown as { skip_pre_import_backup?: boolean }),
        adapter.commitImport(validJson, { skip_pre_import_backup: "yes" as unknown as boolean }),
        adapter.restorePreImportBackup("bad" as unknown as { expected_revision?: number }),
      ]);

      for (const res of malformedOptionResults) {
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_INPUT");
        }
      }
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

    it("AC-3: getSyncWatermark returns null when empty and self-heals corrupt watermarks without corrupting local data", async () => {
      const store = createBackingStore();
      const adapter = createV1Adapter({}, store);

      expect(await adapter.getSyncWatermark()).toEqual(ok(null));
      await adapter.save(makeV1Snapshot(["Living Room"], "2026-06-01T08:00:00.000Z"));

      const corruptRecords: unknown[] = [
        "bad-value",
        123,
        { household_id: "   ", household_name: "Demo" },
        {
          household_id: "hh-demo-01",
          household_name: "Demo",
          base_sync_revision: 1,
          synced_local_revision: 1,
          synced_payload_checksum: "INVALID_HEX",
          last_synced_at: "2026-06-01T08:00:00.000Z",
          last_synced_by_uid: null,
          last_synced_by_label: null,
        },
      ];

      for (const corrupt of corruptRecords) {
        store.meta.set("sync_watermark", corrupt);
        expect(await adapter.getSyncWatermark()).toEqual(ok(null));
        const loaded = await adapter.load();
        expect(loaded.ok && loaded.value.snapshot?.payload.spaces).toEqual(["Living Room"]);
      }
    });

    it("AC-3, AC-5 & AC-10: applyRemoteSnapshot tracks backup freshness on fresh storage and preserves first_modified_at & nudge_dismissed_* across remote pulls", async () => {
      // Fresh storage: applyRemoteSnapshot initializes first_modified_at and unexported_change_count = 1
      const freshAdapter = createV1Adapter();
      const freshPull = await freshAdapter.applyRemoteSnapshot(
        makeV1Snapshot(["Entryway"], "2026-06-01T08:00:00.000Z"),
        makePartialWatermark({ base_sync_revision: 1 }),
        {
          expected_local_revision: 0,
          save_pre_import_backup: true,
          now: "2026-06-01T08:05:00.000Z",
        },
      );
      expect(freshPull.ok).toBe(true);
      if (!freshPull.ok) return;
      expect(freshPull.value.pre_import_backup_saved).toBe(false);
      expect(freshPull.value.meta.revision).toBe(1);
      expect(freshPull.value.meta.unexported_change_count).toBe(1);
      expect(freshPull.value.meta.first_modified_at).toBe("2026-06-01T08:05:00.000Z");
      expect(freshPull.value.meta.last_modified_at).toBe("2026-06-01T08:05:00.000Z");
      expect(freshPull.value.meta.nudge_dismissed_at).toBeNull();
      expect(freshPull.value.meta.nudge_dismissed_change_count).toBeNull();

      const adapter = createV1Adapter();

      const localSnap = makeV1Snapshot(["Kitchen"], "2026-06-01T09:00:00.000Z", "local");
      const saved = await adapter.save(localSnap, { now: "2026-06-01T09:00:00.000Z" });
      expect(saved.ok).toBe(true);

      // Dismiss nudge after local edit so we can verify remote pulls preserve dismissal metadata
      const dismissed = await adapter.dismissBackupNudge("2026-06-01T09:30:00.000Z");
      expect(dismissed.ok).toBe(true);

      // Optimistic conflict
      const conflict = await adapter.applyRemoteSnapshot(
        makeV1Snapshot(["Cloud Room"]),
        makePartialWatermark({ base_sync_revision: 4 }),
        { expected_local_revision: 0, save_pre_import_backup: true },
      );
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.error.code).toBe("REVISION_CONFLICT");
        expect(conflict.error.expected_revision).toBe(0);
        expect(conflict.error.actual_revision).toBe(1);
      }
      expect(await adapter.getSyncWatermark()).toEqual(ok(null));

      // Apply remote with save_pre_import_backup: true
      const cloudSnap = makeV1Snapshot(["Garage", "Attic"], "2026-06-01T10:00:00.000Z", "cloud");
      const expectedChecksum = await sha256Hex(canonicalStringify(cloudSnap.payload));
      const applied = await adapter.applyRemoteSnapshot(
        cloudSnap,
        makePartialWatermark({ base_sync_revision: 4, last_synced_at: "2026-06-01T10:05:00.000Z" }),
        {
          expected_local_revision: 1,
          save_pre_import_backup: true,
          now: "2026-06-01T10:06:00.000Z",
        },
      );

      expect(applied.ok).toBe(true);
      if (!applied.ok) return;

      expect(applied.value.pre_import_backup_saved).toBe(true);
      expect(applied.value.meta.revision).toBe(2);
      expect(applied.value.meta.unexported_change_count).toBe(2);
      expect(applied.value.meta.first_modified_at).toBe("2026-06-01T09:00:00.000Z");
      expect(applied.value.meta.last_modified_at).toBe("2026-06-01T10:06:00.000Z");
      expect(applied.value.meta.nudge_dismissed_at).toBe("2026-06-01T09:30:00.000Z");
      expect(applied.value.meta.nudge_dismissed_change_count).toBe(1);
      expect(applied.value.meta.base_sync_revision).toBe(4);
      expect(applied.value.meta.last_synced_at).toBe("2026-06-01T10:05:00.000Z");
      expect(applied.value.meta.payload_checksum).toBe(expectedChecksum);
      expect(applied.value.watermark).toEqual({
        household_id: "hh-demo-01",
        household_name: "Demo Household",
        base_sync_revision: 4,
        synced_local_revision: 2,
        synced_payload_checksum: expectedChecksum,
        last_synced_at: "2026-06-01T10:05:00.000Z",
        last_synced_by_uid: "uid-member-a",
        last_synced_by_label: "Member A",
      });

      expect(await adapter.getSyncWatermark()).toEqual(ok(applied.value.watermark));

      // Clean pull with save_pre_import_backup: false preserves existing pre_import_backup
      // and keeps incrementing unexported_change_count while preserving first_modified_at & nudge_dismissed_*
      const cloudSnap2 = makeV1Snapshot(["Patio"], "2026-06-01T11:00:00.000Z", "cloud-2");
      const applied2 = await adapter.applyRemoteSnapshot(
        cloudSnap2,
        makePartialWatermark({ base_sync_revision: 5 }),
        {
          expected_local_revision: 2,
          save_pre_import_backup: false,
          now: "2026-06-01T11:05:00.000Z",
        },
      );
      expect(applied2.ok).toBe(true);
      if (!applied2.ok) return;
      expect(applied2.value.pre_import_backup_saved).toBe(false);
      expect(applied2.value.meta.revision).toBe(3);
      expect(applied2.value.meta.unexported_change_count).toBe(3);
      expect(applied2.value.meta.first_modified_at).toBe("2026-06-01T09:00:00.000Z");
      expect(applied2.value.meta.last_modified_at).toBe("2026-06-01T11:05:00.000Z");
      expect(applied2.value.meta.nudge_dismissed_at).toBe("2026-06-01T09:30:00.000Z");
      expect(applied2.value.meta.nudge_dismissed_change_count).toBe(1);

      // Displaced local snapshot is restorable from pre_import_backup
      const summary = await adapter.getPreImportBackupSummary();
      expect(summary.ok && summary.value?.kind).toBe("pre_import_backup");
      expect(summary.ok && summary.value?.summary?.first_space).toBe("Kitchen");

      const restored = await adapter.restorePreImportBackup();
      expect(restored.ok && restored.value.snapshot.payload.spaces).toEqual(["Kitchen"]);
    });

    it("AC-6: applyRemoteSnapshot migrates older remote snapshots and rejects invalid/newer/failed-migration inputs without mutation", async () => {
      const adapter = createV2Adapter({ maxJsonBytes: 4096 });
      const v2Seed: SnapshotEnvelope<DemoPayloadV2> = {
        schema_version: 2,
        exported_at: "2026-06-01T08:00:00.000Z",
        payload: { spaces: ["Base"], notes: "ok", migrated_tag: "seed" },
      };
      expect((await adapter.save(v2Seed)).ok).toBe(true);

      // Newer schema version rejected
      const futureRes = await adapter.applyRemoteSnapshot(
        {
          schema_version: 3,
          exported_at: "2026-06-01T09:00:00.000Z",
          payload: { spaces: ["Future"], notes: "ok", migrated_tag: "v3" },
        },
        makePartialWatermark(),
      );
      expect(futureRes.ok).toBe(false);
      if (!futureRes.ok) {
        expect(futureRes.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
        expect(futureRes.error.found_version).toBe(3);
      }

      // Migration failure rejected
      const failMig = await adapter.applyRemoteSnapshot(
        makeV1Snapshot(
          ["Room"],
          "2026-06-01T09:00:00.000Z",
          "FAIL_MIGRATION",
        ) as unknown as SnapshotEnvelope<DemoPayloadV2>,
        makePartialWatermark(),
      );
      expect(failMig.ok).toBe(false);
      if (!failMig.ok) {
        expect(failMig.error.code).toBe("MIGRATION_FAILED");
      }

      // Invalid payload rejected
      const invalidPayload = await adapter.applyRemoteSnapshot(
        {
          schema_version: 2,
          exported_at: "2026-06-01T09:00:00.000Z",
          payload: { spaces: [123 as unknown as string], notes: "ok", migrated_tag: "x" },
        },
        makePartialWatermark(),
      );
      expect(invalidPayload.ok).toBe(false);
      if (!invalidPayload.ok) {
        expect(invalidPayload.error.code).toBe("INVALID_SNAPSHOT");
      }

      // Invalid watermark rejected (blank name & non-object)
      const invalidWm = await adapter.applyRemoteSnapshot(
        v2Seed,
        makePartialWatermark({ household_name: "" }),
      );
      expect(invalidWm.ok).toBe(false);
      if (!invalidWm.ok) {
        expect(invalidWm.error.code).toBe("INVALID_INPUT");
      }

      const nullWm = await adapter.applyRemoteSnapshot(
        v2Seed,
        null as unknown as Omit<SyncWatermark, "synced_local_revision" | "synced_payload_checksum">,
      );
      expect(nullWm.ok).toBe(false);
      if (!nullWm.ok) {
        expect(nullWm.error.code).toBe("INVALID_INPUT");
      }

      // Oversized payload rejected
      const oversized = await adapter.applyRemoteSnapshot(
        {
          schema_version: 2,
          exported_at: "2026-06-01T09:00:00.000Z",
          payload: { spaces: ["Huge"], notes: "x".repeat(5000), migrated_tag: "big" },
        },
        makePartialWatermark(),
      );
      expect(oversized.ok).toBe(false);
      if (!oversized.ok) {
        expect(oversized.error.code).toBe("PAYLOAD_TOO_LARGE");
      }

      // Local state still untouched
      const loadedBefore = await adapter.load();
      expect(loadedBefore.ok && loadedBefore.value.meta.revision).toBe(1);
      expect(await adapter.getSyncWatermark()).toEqual(ok(null));

      // Older v1 remote snapshot migrates cleanly to v2
      const migrated = await adapter.applyRemoteSnapshot(
        makeV1Snapshot(
          ["Migrated Room"],
          "2026-06-01T09:30:00.000Z",
          "v1",
        ) as unknown as SnapshotEnvelope<DemoPayloadV2>,
        makePartialWatermark({ base_sync_revision: 6 }),
      );
      expect(migrated.ok).toBe(true);
      if (!migrated.ok) return;
      expect(migrated.value.snapshot.schema_version).toBe(2);
      expect(migrated.value.snapshot.payload.migrated_tag).toBe("from-v1");
      const expectedChecksum = await sha256Hex(canonicalStringify(migrated.value.snapshot.payload));
      expect(migrated.value.watermark.synced_payload_checksum).toBe(expectedChecksum);
    });

    it("AC-3: updateSyncWatermark updates and clears watermark without bumping revision or unexported_change_count", async () => {
      const adapter = createV1Adapter();
      const saved = await adapter.save(makeV1Snapshot(["Hallway"]), {
        now: "2026-06-01T09:00:00.000Z",
      });
      expect(saved.ok).toBe(true);
      if (!saved.ok) return;

      const wm: SyncWatermark = {
        household_id: "hh-demo-01",
        household_name: "Demo Household",
        base_sync_revision: 8,
        synced_local_revision: 1,
        synced_payload_checksum: saved.value.meta.payload_checksum,
        last_synced_at: "2026-06-01T09:30:00.000Z",
        last_synced_by_uid: "uid-member-a",
        last_synced_by_label: "Member A",
      };

      const conflict = await adapter.updateSyncWatermark(wm, { expected_local_revision: 5 });
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.error.code).toBe("REVISION_CONFLICT");
      }

      const badWm = await adapter.updateSyncWatermark({ ...wm, last_synced_at: "invalid" });
      expect(badWm.ok).toBe(false);
      if (!badWm.ok) {
        expect(badWm.error.code).toBe("INVALID_INPUT");
      }

      const updated = await adapter.updateSyncWatermark(wm, { expected_local_revision: 1 });
      expect(updated.ok).toBe(true);
      if (!updated.ok) return;
      expect(updated.value.revision).toBe(1);
      expect(updated.value.unexported_change_count).toBe(1);
      expect(updated.value.base_sync_revision).toBe(8);
      expect(updated.value.last_synced_at).toBe("2026-06-01T09:30:00.000Z");
      expect(await adapter.getSyncWatermark()).toEqual(ok(wm));
      const metaAfterSet = await adapter.getMetadata();
      expect(metaAfterSet.ok && metaAfterSet.value.base_sync_revision).toBe(8);
      expect(metaAfterSet.ok && metaAfterSet.value.last_synced_at).toBe("2026-06-01T09:30:00.000Z");

      // Clear watermark with null preserves last_synced_at and sets base_sync_revision: null
      const cleared = await adapter.updateSyncWatermark(null, { expected_local_revision: 1 });
      expect(cleared.ok).toBe(true);
      if (!cleared.ok) return;
      expect(cleared.value.revision).toBe(1);
      expect(cleared.value.unexported_change_count).toBe(1);
      expect(cleared.value.base_sync_revision).toBeNull();
      expect(cleared.value.last_synced_at).toBe("2026-06-01T09:30:00.000Z");
      expect(await adapter.getSyncWatermark()).toEqual(ok(null));
      const metaAfterClear = await adapter.getMetadata();
      expect(metaAfterClear.ok && metaAfterClear.value.base_sync_revision).toBeNull();
      expect(metaAfterClear.ok && metaAfterClear.value.last_synced_at).toBe(
        "2026-06-01T09:30:00.000Z",
      );
    });

    it("AC-5: savePreImportBackup persists validated/migrated snapshot without touching current or revision", async () => {
      const adapter = createV2Adapter();
      const localV2: SnapshotEnvelope<DemoPayloadV2> = {
        schema_version: 2,
        exported_at: "2026-06-01T08:00:00.000Z",
        payload: { spaces: ["Kept Local"], notes: "local", migrated_tag: "seed" },
      };
      expect((await adapter.save(localV2, { now: "2026-06-01T08:00:00.000Z" })).ok).toBe(true);

      const badBackup = await adapter.savePreImportBackup({
        schema_version: 3,
        exported_at: "2026-06-01T09:00:00.000Z",
        payload: { spaces: ["Future"], notes: "x", migrated_tag: "v3" },
      });
      expect(badBackup.ok).toBe(false);
      if (!badBackup.ok) {
        expect(badBackup.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
      }

      const v1Cloud = makeV1Snapshot(
        ["Displaced Cloud"],
        "2026-06-01T09:15:00.000Z",
        "cloud-notes",
      ) as unknown as SnapshotEnvelope<DemoPayloadV2>;
      const savedBackup = await adapter.savePreImportBackup(v1Cloud, {
        now: "2026-06-01T09:20:00.000Z",
      });
      expect(savedBackup).toEqual(ok(undefined));

      // Current & revision unchanged
      const loaded = await adapter.load();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) {
        expect(loaded.value.snapshot?.payload.spaces).toEqual(["Kept Local"]);
        expect(loaded.value.meta.revision).toBe(1);
      }

      const summary = await adapter.getPreImportBackupSummary();
      expect(summary.ok).toBe(true);
      if (summary.ok) {
        expect(summary.value?.kind).toBe("pre_import_backup");
        expect(summary.value?.summary?.first_space).toBe("Displaced Cloud");
      }

      const restored = await adapter.restorePreImportBackup();
      expect(restored.ok).toBe(true);
      if (restored.ok) {
        expect(restored.value.snapshot.payload.spaces).toEqual(["Displaced Cloud"]);
        expect(restored.value.snapshot.payload.migrated_tag).toBe("from-v1");
      }
    });

    it("AC-3: clear() removes sync_watermark atomically and all 4 sync methods honor close() and option validation", async () => {
      const adapter = createV1Adapter();
      const applied = await adapter.applyRemoteSnapshot(
        makeV1Snapshot(["Deck"]),
        makePartialWatermark({ base_sync_revision: 2 }),
      );
      expect(applied.ok).toBe(true);

      // Failed clear leaves watermark intact
      const conflictClear = await adapter.clear({ expected_revision: 99 });
      expect(conflictClear.ok).toBe(false);
      const wmAfterFailedClear = await adapter.getSyncWatermark();
      expect(wmAfterFailedClear.ok && wmAfterFailedClear.value?.base_sync_revision).toBe(2);

      // Successful clear removes watermark
      expect(await adapter.clear({ expected_revision: 1 })).toEqual(ok(undefined));
      expect(await adapter.getSyncWatermark()).toEqual(ok(null));

      // Malformed options return INVALID_INPUT
      const badCalls = await Promise.all([
        adapter.applyRemoteSnapshot(
          makeV1Snapshot(["Deck"]),
          makePartialWatermark(),
          "bad" as unknown as Record<string, unknown>,
        ),
        adapter.applyRemoteSnapshot(makeV1Snapshot(["Deck"]), makePartialWatermark(), {
          save_pre_import_backup: "true" as unknown as boolean,
        }),
        adapter.updateSyncWatermark(null, "bad" as unknown as Record<string, unknown>),
        adapter.savePreImportBackup(
          makeV1Snapshot(["Deck"]),
          "bad" as unknown as Record<string, unknown>,
        ),
        adapter.savePreImportBackup(makeV1Snapshot(["Deck"]), { now: "not-a-ts" }),
      ]);
      for (const res of badCalls) {
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_INPUT");
        }
      }

      // Post-close returns STORAGE_UNAVAILABLE
      adapter.close();
      const postClose = await Promise.all([
        adapter.getSyncWatermark(),
        adapter.applyRemoteSnapshot(makeV1Snapshot(["Deck"]), makePartialWatermark()),
        adapter.updateSyncWatermark(null),
        adapter.savePreImportBackup(makeV1Snapshot(["Deck"])),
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

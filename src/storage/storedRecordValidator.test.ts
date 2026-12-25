import { describe, expect, it, vi } from "vitest";
import { canonicalStringify } from "../domain/backupFreshness";
import { err, ok, type Result } from "../domain/result";
import type {
  PayloadNormalizer,
  SnapshotValidationIssue,
  StructuredPayloadValidator,
} from "../domain/snapshot";
import type { SnapshotMigrationRegistry } from "../domain/snapshotMigration";
import type { IsoDate, IsoTimestamp } from "../domain/types";
import { sha256HexSync } from "./checksum";
import {
  isIncomingOlderThanCurrent,
  isPlainObject,
  readAndValidateStoredRecord,
  runImportValidationPipeline,
  safeSerializeRawRecord,
  validateExpectedRevision,
  validateOptionalLocalDate,
  validateOptionalTimestamp,
  validateStoredRecordSync,
} from "./storedRecordValidator";

interface SyntheticPayloadV2 {
  readonly version_tag: "v2";
  readonly project_name: string;
  readonly tasks: readonly string[];
}

const validateSyntheticPayloadV2: StructuredPayloadValidator<SyntheticPayloadV2> = (
  payload: unknown,
): Result<SyntheticPayloadV2, readonly SnapshotValidationIssue[]> => {
  if (!isPlainObject(payload)) {
    return err([{ code: "INVALID_TYPE", path: "", message: "Payload must be an object." }]);
  }
  const issues: SnapshotValidationIssue[] = [];
  if (payload.version_tag !== "v2") {
    issues.push({
      code: "INVALID_VERSION_TAG",
      path: "version_tag",
      message: 'Expected version_tag "v2".',
    });
  }
  if (typeof payload.project_name !== "string" || payload.project_name.trim().length === 0) {
    issues.push({
      code: "MISSING_PROJECT_NAME",
      path: "project_name",
      message: "project_name must be a non-empty string.",
    });
  }
  if (!Array.isArray(payload.tasks) || !payload.tasks.every((t) => typeof t === "string")) {
    issues.push({
      code: "INVALID_TASKS",
      path: "tasks",
      message: "tasks must be an array of strings.",
    });
  }
  if (issues.length > 0) {
    return err(issues);
  }
  return ok({
    version_tag: "v2",
    project_name: payload.project_name as string,
    tasks: payload.tasks as readonly string[],
  });
};

const v1ToV2Migrations: SnapshotMigrationRegistry = [
  {
    from_version: 1,
    to_version: 2,
    migrate: (payload) => {
      if (!isPlainObject(payload)) {
        return err([{ code: "MIGRATION_BAD_SHAPE", path: "", message: "Expected v1 object." }]);
      }
      if (payload.trigger_migration_fail === true) {
        return err([
          {
            code: "MIGRATION_STEP_REJECTED",
            path: "tasks[0]",
            message: "Task cannot be migrated to v2.",
          },
        ]);
      }
      return ok({
        ...payload,
        version_tag: "v2",
        tasks: Array.isArray(payload.tasks) ? payload.tasks : [],
      });
    },
  },
];

describe("isPlainObject", () => {
  it("accepts plain object literals and Object.create(null) while rejecting primitives, arrays, and class instances", () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject({ a: 1 })).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject(undefined)).toBe(false);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject("str")).toBe(false);
    expect(isPlainObject(42)).toBe(false);
    expect(isPlainObject(new Date())).toBe(false);
    expect(isPlainObject(new Map())).toBe(false);
  });
});

describe("validateStoredRecordSync & readAndValidateStoredRecord (AC-4, AC-6)", () => {
  const exportedAt = "2026-04-10T12:00:00.000Z" as IsoTimestamp;
  const savedAt = "2026-04-10T12:05:00.000Z" as IsoTimestamp;

  it('classifies undefined record as "empty"', async () => {
    const syncResult = validateStoredRecordSync(undefined, {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
    });
    expect(syncResult).toEqual({ state: "empty" });

    const asyncResult = await readAndValidateStoredRecord(undefined, {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
    });
    expect(asyncResult).toEqual({ state: "empty" });
  });

  it('classifies non-plain-object records (including null, arrays, primitives) as "corrupt"', () => {
    for (const bad of [null, "broken", 123, ["not-a-record"], new Date()]) {
      const result = validateStoredRecordSync(bad, {
        validatePayload: validateSyntheticPayloadV2,
        migrations: v1ToV2Migrations,
        schemaVersion: 2,
      });
      expect(result.state).toBe("corrupt");
      if (result.state === "corrupt") {
        expect(result.issues).toEqual([
          {
            code: "CORRUPT_STORED_DATA",
            path: "snapshot",
            message: "Stored snapshot record is not a plain object.",
          },
        ]);
      }
    }
  });

  it('classifies future schema_version envelopes as "unsupported_version"', () => {
    const record = {
      envelope: {
        schema_version: 5,
        exported_at: exportedAt,
        payload: { future_field: true },
        extra_future_key: "allowed-for-future-version",
      },
      saved_at: savedAt,
    };

    const result = validateStoredRecordSync(record, {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
    });

    expect(result.state).toBe("unsupported_version");
    if (result.state === "unsupported_version") {
      expect(result.found_version).toBe(5);
      expect(result.supported_version).toBe(2);
      expect(result.issues.length).toBeGreaterThan(0);
    }
  });

  it('classifies invalid envelope shape as "corrupt"', () => {
    const record = {
      envelope: {
        schema_version: 2,
        exported_at: "not-a-timestamp",
        payload: { version_tag: "v2", project_name: "Kitchen", tasks: [] },
      },
      saved_at: savedAt,
    };

    const result = validateStoredRecordSync(record, {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
    });

    expect(result.state).toBe("corrupt");
    if (result.state === "corrupt") {
      expect(result.issues[0]?.code).toBe("INVALID_TIMESTAMP");
    }
  });

  it("migrates stored v1 record to v2 without running seed normalization and preserves saved_at", async () => {
    const record = {
      envelope: {
        schema_version: 1,
        exported_at: exportedAt,
        payload: {
          project_name: "Deck Refresh",
          tasks: ["Buy stain"],
        },
      },
      saved_at: savedAt,
    };

    const syncResult = validateStoredRecordSync(record, {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
    });

    expect(syncResult.state).toBe("valid");
    if (syncResult.state === "valid") {
      expect(syncResult.migrated_from_version).toBe(1);
      expect(syncResult.saved_at).toBe(savedAt);
      expect(syncResult.snapshot.schema_version).toBe(2);
      expect(syncResult.snapshot.exported_at).toBe(exportedAt);
      expect(syncResult.snapshot.payload).toEqual({
        version_tag: "v2",
        project_name: "Deck Refresh",
        tasks: ["Buy stain"],
      });
    }

    const asyncResult = await readAndValidateStoredRecord(record, {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
    });

    expect(asyncResult.state).toBe("valid");
    if (asyncResult.state === "valid") {
      expect(asyncResult.checksum).toBe(
        sha256HexSync(
          canonicalStringify({
            version_tag: "v2",
            project_name: "Deck Refresh",
            tasks: ["Buy stain"],
          }),
        ),
      );
    }
  });

  it("falls back saved_at to envelope.exported_at when stored saved_at is missing or invalid", () => {
    const missingSavedAt = {
      envelope: {
        schema_version: 2,
        exported_at: exportedAt,
        payload: { version_tag: "v2", project_name: "Attic", tasks: [] },
      },
    };
    const invalidSavedAt = {
      envelope: {
        schema_version: 2,
        exported_at: exportedAt,
        payload: { version_tag: "v2", project_name: "Attic", tasks: [] },
      },
      saved_at: "2026-02-30T10:00:00Z",
    };

    const res1 = validateStoredRecordSync(missingSavedAt, {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
    });
    const res2 = validateStoredRecordSync(invalidSavedAt, {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
    });

    expect(res1.state).toBe("valid");
    expect(res2.state).toBe("valid");
    if (res1.state === "valid" && res2.state === "valid") {
      expect(res1.saved_at).toBe(exportedAt);
      expect(res2.saved_at).toBe(exportedAt);
      expect(res1.migrated_from_version).toBeNull();
    }
  });

  it('classifies migration failure or invalid registry as "migration_failed"', () => {
    const failingRecord = {
      envelope: {
        schema_version: 1,
        exported_at: exportedAt,
        payload: {
          project_name: "Roof",
          tasks: ["Inspect"],
          trigger_migration_fail: true,
        },
      },
      saved_at: savedAt,
    };

    const failedStep = validateStoredRecordSync(failingRecord, {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
    });

    expect(failedStep.state).toBe("migration_failed");
    if (failedStep.state === "migration_failed") {
      expect(failedStep.from_version).toBe(1);
      expect(failedStep.to_version).toBe(2);
      expect(failedStep.issues[0]?.code).toBe("MIGRATION_STEP_REJECTED");
    }

    const badRegistry = validateStoredRecordSync(
      {
        envelope: {
          schema_version: 1,
          exported_at: exportedAt,
          payload: { project_name: "Roof", tasks: [] },
        },
        saved_at: savedAt,
      },
      {
        validatePayload: validateSyntheticPayloadV2,
        migrations: [
          {
            from_version: 1,
            to_version: 3, // invalid jump
            migrate: (p) => ok(p),
          },
        ],
        schemaVersion: 2,
      },
    );

    expect(badRegistry.state).toBe("migration_failed");
  });

  it('classifies payload validation errors as "corrupt" with payload-prefixed issue paths', () => {
    const record = {
      envelope: {
        schema_version: 2,
        exported_at: exportedAt,
        payload: {
          version_tag: "v2",
          project_name: "",
          tasks: "not-an-array",
        },
      },
      saved_at: savedAt,
    };

    const result = validateStoredRecordSync(record, {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
    });

    expect(result.state).toBe("corrupt");
    if (result.state === "corrupt") {
      expect(result.issues.map((i) => i.path)).toEqual(["payload.project_name", "payload.tasks"]);
    }
  });
});

describe("runImportValidationPipeline (AC-3, AC-6)", () => {
  const exportedAt = "2026-04-12T08:30:00.000Z" as IsoTimestamp;

  it("rejects payloads exceeding maxJsonBytes using UTF-8 byte length before JSON parsing", async () => {
    const rawJson = `{"emoji":"${"🏠".repeat(10)}"}`; // 🏠 is 4 UTF-8 bytes
    const result = await runImportValidationPipeline(rawJson, {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
      maxJsonBytes: 30,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("PAYLOAD_TOO_LARGE");
      expect(result.error.byte_size).toBeGreaterThan(30);
      expect(result.error.max_bytes).toBe(30);
    }
  });

  it("rejects malformed JSON with INVALID_JSON", async () => {
    const result = await runImportValidationPipeline("{invalid json", {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
      maxJsonBytes: 1024,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_JSON");
    }
  });

  it("rejects future schema_version with UNSUPPORTED_SCHEMA_VERSION", async () => {
    const rawJson = JSON.stringify({
      schema_version: 9,
      exported_at: exportedAt,
      payload: { anything: true },
    });

    const result = await runImportValidationPipeline(rawJson, {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
      maxJsonBytes: 4096,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
      expect(result.error.found_version).toBe(9);
      expect(result.error.supported_version).toBe(2);
    }
  });

  it("rejects invalid envelope structure with INVALID_SNAPSHOT", async () => {
    const rawJson = JSON.stringify({
      schema_version: 2,
      exported_at: exportedAt,
      payload: { version_tag: "v2", project_name: "Bath", tasks: [] },
      unexpected_root_key: true,
    });

    const result = await runImportValidationPipeline(rawJson, {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
      maxJsonBytes: 4096,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_SNAPSHOT");
      expect(result.error.issues?.[0]?.code).toBe("UNKNOWN_ENVELOPE_FIELD");
    }
  });

  it("runs normalizePayload BEFORE migration and returns checksum + migration metadata on success", async () => {
    const callOrder: string[] = [];

    const normalizer: PayloadNormalizer = (payload, ctx) => {
      callOrder.push(`normalize:${ctx.source_version}:${ctx.exported_at}`);
      const obj = isPlainObject(payload) ? payload : {};
      return {
        payload: {
          ...obj,
          tasks: Array.isArray(obj.tasks) ? obj.tasks : ["Default synthetic task"],
        },
        defaults_applied: !Array.isArray(obj.tasks),
        issues: [],
      };
    };

    const migrations: SnapshotMigrationRegistry = [
      {
        from_version: 1,
        to_version: 2,
        migrate: (payload) => {
          callOrder.push("migrate:1->2");
          if (!isPlainObject(payload)) {
            return err("Expected object");
          }
          return ok({
            ...payload,
            version_tag: "v2",
          });
        },
      },
    ];

    const rawJson = JSON.stringify({
      schema_version: 1,
      exported_at: exportedAt,
      payload: {
        project_name: "Garage Organization",
      },
    });

    const result = await runImportValidationPipeline(rawJson, {
      validatePayload: validateSyntheticPayloadV2,
      normalizePayload: normalizer,
      migrations,
      schemaVersion: 2,
      maxJsonBytes: 4096,
    });

    expect(callOrder).toEqual([`normalize:1:${exportedAt}`, "migrate:1->2"]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.incoming_schema_version).toBe(1);
      expect(result.value.migrated_from_version).toBe(1);
      expect(result.value.normalized_defaults_applied).toBe(true);
      expect(result.value.snapshot.schema_version).toBe(2);
      expect(result.value.snapshot.payload).toEqual({
        version_tag: "v2",
        project_name: "Garage Organization",
        tasks: ["Default synthetic task"],
      });
      expect(result.value.checksum).toBe(
        sha256HexSync(canonicalStringify(result.value.snapshot.payload)),
      );
    }
  });

  it("combines normalization issues and payload validation issues in one pass without short-circuiting", async () => {
    const normalizer: PayloadNormalizer = (payload) => ({
      payload,
      defaults_applied: false,
      issues: [
        {
          code: "UNKNOWN_FIELD",
          path: "due_date",
          message: 'Unknown field "due_date".',
          allowed_fields: ["follow_up_date"],
        },
      ],
    });

    const rawJson = JSON.stringify({
      schema_version: 2,
      exported_at: exportedAt,
      payload: {
        version_tag: "v2",
        project_name: "",
        tasks: [],
      },
    });

    const result = await runImportValidationPipeline(rawJson, {
      validatePayload: validateSyntheticPayloadV2,
      normalizePayload: normalizer,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
      maxJsonBytes: 4096,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_SNAPSHOT");
      expect(result.error.issues).toEqual([
        {
          code: "UNKNOWN_FIELD",
          path: "payload.due_date",
          message: 'Unknown field "due_date".',
          allowed_fields: ["follow_up_date"],
        },
        {
          code: "MISSING_PROJECT_NAME",
          path: "payload.project_name",
          message: "project_name must be a non-empty string.",
        },
      ]);
    }
  });

  it("fails with INVALID_SNAPSHOT when normalizer reports issues even if payload validator passes", async () => {
    const normalizer: PayloadNormalizer = (payload) => ({
      payload,
      defaults_applied: false,
      issues: [
        {
          code: "UNKNOWN_FIELD",
          path: "typo_field",
          message: 'Unknown field "typo_field".',
        },
      ],
    });

    const rawJson = JSON.stringify({
      schema_version: 2,
      exported_at: exportedAt,
      payload: {
        version_tag: "v2",
        project_name: "Porch",
        tasks: ["Paint railing"],
      },
    });

    const result = await runImportValidationPipeline(rawJson, {
      validatePayload: validateSyntheticPayloadV2,
      normalizePayload: normalizer,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
      maxJsonBytes: 4096,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_SNAPSHOT");
      expect(result.error.issues).toHaveLength(1);
      expect(result.error.issues?.[0]?.path).toBe("payload.typo_field");
    }
  });

  it("combines normalization issues and migration failure issues without short-circuiting", async () => {
    const normalizer: PayloadNormalizer = (payload) => ({
      payload,
      defaults_applied: false,
      issues: [
        {
          code: "UNKNOWN_FIELD",
          path: "extra_typo",
          message: 'Unknown field "extra_typo".',
        },
      ],
    });

    const rawJson = JSON.stringify({
      schema_version: 1,
      exported_at: exportedAt,
      payload: {
        project_name: "Patio",
        tasks: ["Order pavers"],
        trigger_migration_fail: true,
      },
    });

    const result = await runImportValidationPipeline(rawJson, {
      validatePayload: validateSyntheticPayloadV2,
      normalizePayload: normalizer,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
      maxJsonBytes: 4096,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("MIGRATION_FAILED");
      expect(result.error.issues).toEqual([
        {
          code: "UNKNOWN_FIELD",
          path: "payload.extra_typo",
          message: 'Unknown field "extra_typo".',
        },
        {
          code: "MIGRATION_STEP_REJECTED",
          path: "payload.tasks[0]",
          message: "Task cannot be migrated to v2.",
        },
      ]);
    }
  });
});

describe("safeSerializeRawRecord (AC-4)", () => {
  it("extracts record.envelope when present and non-undefined, otherwise serializes record directly", () => {
    const wrapped = {
      envelope: { schema_version: 1, payload: { name: "Synthetic" } },
      saved_at: "2026-04-10T00:00:00.000Z",
    };
    expect(JSON.parse(safeSerializeRawRecord(wrapped))).toEqual(wrapped.envelope);

    const undefinedEnvelope = {
      envelope: undefined,
      saved_at: "2026-04-10T00:00:00.000Z",
    };
    expect(JSON.parse(safeSerializeRawRecord(undefinedEnvelope))).toEqual({
      saved_at: "2026-04-10T00:00:00.000Z",
    });

    const nullEnvelope = {
      envelope: null,
      saved_at: "2026-04-10T00:00:00.000Z",
    };
    expect(safeSerializeRawRecord(nullEnvelope)).toBe("null");
  });

  it("handles undefined, null, primitives, and BigInt safely without throwing", () => {
    expect(safeSerializeRawRecord(undefined)).toBe("null");
    expect(safeSerializeRawRecord(null)).toBe("null");
    expect(safeSerializeRawRecord("raw-corrupt-text")).toBe('"raw-corrupt-text"');
    expect(safeSerializeRawRecord(42)).toBe("42");
    expect(safeSerializeRawRecord(true)).toBe("true");
    expect(safeSerializeRawRecord(9007199254740993n)).toBe('"9007199254740993"');
    expect(JSON.parse(safeSerializeRawRecord({ count: 12345678901234567890n }))).toEqual({
      count: "12345678901234567890",
    });
  });

  it('replaces circular references with "[Circular]" while preserving non-cyclic shared object references', () => {
    const shared = { label: "shared-node", count: 2 };
    const cyclic: Record<string, unknown> = {
      first: shared,
      second: shared,
      nested: { again: shared },
    };
    cyclic.self = cyclic;

    const parsed = JSON.parse(safeSerializeRawRecord({ envelope: cyclic })) as Record<
      string,
      unknown
    >;

    expect(parsed.first).toEqual({ label: "shared-node", count: 2 });
    expect(parsed.second).toEqual({ label: "shared-node", count: 2 });
    expect(parsed.nested).toEqual({ again: { label: "shared-node", count: 2 } });
    expect(parsed.self).toBe("[Circular]");
  });

  it("handles mutually cyclic arrays and nested objects cleanly", () => {
    const nodeA: Record<string, unknown> = { id: "A" };
    const nodeB: Record<string, unknown> = { id: "B", backToA: nodeA };
    nodeA.next = [nodeB];

    const parsed = JSON.parse(safeSerializeRawRecord(nodeA)) as {
      id: string;
      next: { id: string; backToA: string }[];
    };

    expect(parsed).toEqual({
      id: "A",
      next: [{ id: "B", backToA: "[Circular]" }],
    });
  });
});

describe("isIncomingOlderThanCurrent (AC-4)", () => {
  const t1 = "2026-04-01T10:00:00.000Z" as IsoTimestamp;
  const t2 = "2026-04-05T10:00:00.000Z" as IsoTimestamp;
  const t3 = "2026-04-10T10:00:00.000Z" as IsoTimestamp;

  it('returns false when current_state !== "valid" or is_identical_to_current is true', () => {
    for (const state of ["empty", "corrupt", "unsupported_version", "migration_failed"] as const) {
      expect(
        isIncomingOlderThanCurrent({
          current_state: state,
          is_identical_to_current: false,
          incoming_exported_at: t1,
          current_unexported_change_count: 5,
          current_last_exported_at: null,
          current_snapshot_exported_at: t3,
          current_last_modified_at: t3,
        }),
      ).toBe(false);
    }

    expect(
      isIncomingOlderThanCurrent({
        current_state: "valid",
        is_identical_to_current: true,
        incoming_exported_at: t1,
        current_unexported_change_count: 5,
        current_last_exported_at: t2,
        current_snapshot_exported_at: t2,
        current_last_modified_at: t3,
      }),
    ).toBe(false);
  });

  it("compares against current_snapshot_exported_at for unmodified imported snapshots (unexported=0 & last_exported_at=null)", () => {
    // Stale backup imported at t3 (last_modified_at=t3), whose own exported_at is t1.
    // Replacing it with a newer backup exported at t2 should NOT warn as older!
    expect(
      isIncomingOlderThanCurrent({
        current_state: "valid",
        is_identical_to_current: false,
        incoming_exported_at: t2,
        current_unexported_change_count: 0,
        current_last_exported_at: null,
        current_snapshot_exported_at: t1,
        current_last_modified_at: t3,
      }),
    ).toBe(false);

    // Replacing a t2 imported snapshot with an older t1 backup SHOULD warn as older.
    expect(
      isIncomingOlderThanCurrent({
        current_state: "valid",
        is_identical_to_current: false,
        incoming_exported_at: t1,
        current_unexported_change_count: 0,
        current_last_exported_at: null,
        current_snapshot_exported_at: t2,
        current_last_modified_at: t3,
      }),
    ).toBe(true);

    // Equal timestamps are NOT older.
    expect(
      isIncomingOlderThanCurrent({
        current_state: "valid",
        is_identical_to_current: false,
        incoming_exported_at: t2,
        current_unexported_change_count: 0,
        current_last_exported_at: null,
        current_snapshot_exported_at: t2,
        current_last_modified_at: t3,
      }),
    ).toBe(false);
  });

  it("compares against current_last_modified_at when data was locally edited or locally exported", () => {
    // Locally edited (unexported_change_count > 0)
    expect(
      isIncomingOlderThanCurrent({
        current_state: "valid",
        is_identical_to_current: false,
        incoming_exported_at: t2,
        current_unexported_change_count: 2,
        current_last_exported_at: null,
        current_snapshot_exported_at: t1,
        current_last_modified_at: t3,
      }),
    ).toBe(true);

    // Locally exported (last_exported_at !== null)
    expect(
      isIncomingOlderThanCurrent({
        current_state: "valid",
        is_identical_to_current: false,
        incoming_exported_at: t2,
        current_unexported_change_count: 0,
        current_last_exported_at: t3,
        current_snapshot_exported_at: t1,
        current_last_modified_at: t3,
      }),
    ).toBe(true);

    // Incoming newer than last_modified_at
    expect(
      isIncomingOlderThanCurrent({
        current_state: "valid",
        is_identical_to_current: false,
        incoming_exported_at: t3,
        current_unexported_change_count: 1,
        current_last_exported_at: t2,
        current_snapshot_exported_at: t1,
        current_last_modified_at: t2,
      }),
    ).toBe(false);

    // Null reference timestamp safely returns false
    expect(
      isIncomingOlderThanCurrent({
        current_state: "valid",
        is_identical_to_current: false,
        incoming_exported_at: t1,
        current_unexported_change_count: 1,
        current_last_exported_at: null,
        current_snapshot_exported_at: t2,
        current_last_modified_at: null,
      }),
    ).toBe(false);
  });
});

describe("input validators (AC-9)", () => {
  it("validateExpectedRevision accepts undefined and non-negative safe integers, rejects negatives/floats/NaN/Infinity", () => {
    expect(validateExpectedRevision(undefined)).toEqual(ok(undefined));
    expect(validateExpectedRevision(0)).toEqual(ok(0));
    expect(validateExpectedRevision(42)).toEqual(ok(42));

    for (const bad of [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      const res = validateExpectedRevision(bad);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_INPUT");
      }
    }
  });

  it("validateOptionalTimestamp validates provided timestamp or fallback and rejects invalid ISO timestamps", () => {
    const fallback = vi.fn(() => "2026-04-15T09:00:00.000Z" as IsoTimestamp);
    expect(validateOptionalTimestamp(undefined, fallback)).toEqual(
      ok("2026-04-15T09:00:00.000Z" as IsoTimestamp),
    );
    expect(fallback).toHaveBeenCalledTimes(1);

    const provided = "2026-04-15T11:30:00+02:00" as IsoTimestamp;
    expect(validateOptionalTimestamp(provided, fallback)).toEqual(ok(provided));
    expect(fallback).toHaveBeenCalledTimes(1);

    for (const bad of [
      "not-a-timestamp",
      "2026-02-29T10:00:00Z", // 2026 is not a leap year
      "2026-04-15", // date only, missing time/tz
    ]) {
      const res = validateOptionalTimestamp(bad as IsoTimestamp, fallback);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_INPUT");
      }
    }
  });

  it("validateOptionalLocalDate validates provided Gregorian date or fallback and rejects impossible calendar dates", () => {
    const fallback = vi.fn(() => "2026-04-15" as IsoDate);
    expect(validateOptionalLocalDate(undefined, fallback)).toEqual(ok("2026-04-15" as IsoDate));
    expect(fallback).toHaveBeenCalledTimes(1);

    expect(validateOptionalLocalDate("2024-02-29" as IsoDate, fallback)).toEqual(
      ok("2024-02-29" as IsoDate),
    );
    expect(fallback).toHaveBeenCalledTimes(1);

    for (const bad of [
      "2026-02-29",
      "2026-04-31",
      "2026/04/15",
      "invalid-date",
      123 as unknown as IsoDate,
    ]) {
      const res = validateOptionalLocalDate(bad as IsoDate, fallback);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_INPUT");
      }
    }

    const nonStringTs = validateOptionalTimestamp(
      42 as unknown as IsoTimestamp,
      () => "2026-04-15T09:00:00.000Z" as IsoTimestamp,
    );
    expect(nonStringTs.ok).toBe(false);
    if (!nonStringTs.ok) {
      expect(nonStringTs.error.code).toBe("INVALID_INPUT");
    }
  });
});

describe("additional pipeline and sync purity invariants", () => {
  const exportedAt = "2026-04-12T08:30:00.000Z" as IsoTimestamp;

  it("validateStoredRecordSync never invokes crypto.subtle.digest (safe inside IDB readwrite tx)", () => {
    const digestSpy = vi.fn();
    vi.stubGlobal("crypto", { subtle: { digest: digestSpy } });

    try {
      const result = validateStoredRecordSync(
        {
          envelope: {
            schema_version: 2,
            exported_at: exportedAt,
            payload: { version_tag: "v2", project_name: "Sync Safe", tasks: ["Task A"] },
          },
          saved_at: exportedAt,
        },
        {
          validatePayload: validateSyntheticPayloadV2,
          migrations: v1ToV2Migrations,
          schemaVersion: 2,
        },
      );

      expect(result.state).toBe("valid");
      expect(digestSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("readAndValidateStoredRecord passes through non-valid states without hashing", async () => {
    const corrupt = await readAndValidateStoredRecord(null, {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
    });
    expect(corrupt.state).toBe("corrupt");

    const unsupported = await readAndValidateStoredRecord(
      {
        envelope: { schema_version: 9, exported_at: exportedAt, payload: {} },
        saved_at: exportedAt,
      },
      {
        validatePayload: validateSyntheticPayloadV2,
        migrations: v1ToV2Migrations,
        schemaVersion: 2,
      },
    );
    expect(unsupported.state).toBe("unsupported_version");
  });

  it("runImportValidationPipeline works without normalizePayload on current schema version", async () => {
    const rawJson = JSON.stringify({
      schema_version: 2,
      exported_at: exportedAt,
      payload: { version_tag: "v2", project_name: "Fence", tasks: ["Measure"] },
    });

    const result = await runImportValidationPipeline(rawJson, {
      validatePayload: validateSyntheticPayloadV2,
      migrations: v1ToV2Migrations,
      schemaVersion: 2,
      maxJsonBytes: 4096,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.incoming_schema_version).toBe(2);
      expect(result.value.migrated_from_version).toBeNull();
      expect(result.value.normalized_defaults_applied).toBe(false);
    }
  });

  it("isIncomingOlderThanCurrent compares UTC instants across timezone offsets and handles invalid timestamps safely", () => {
    expect(
      isIncomingOlderThanCurrent({
        current_state: "valid",
        is_identical_to_current: false,
        incoming_exported_at: "2026-04-10T10:00:00+02:00" as IsoTimestamp, // 08:00Z
        current_unexported_change_count: 0,
        current_last_exported_at: null,
        current_snapshot_exported_at: "2026-04-10T09:00:00.000Z" as IsoTimestamp, // 09:00Z
        current_last_modified_at: "2026-04-10T12:00:00.000Z" as IsoTimestamp,
      }),
    ).toBe(true);

    expect(
      isIncomingOlderThanCurrent({
        current_state: "valid",
        is_identical_to_current: false,
        incoming_exported_at: "invalid" as IsoTimestamp,
        current_unexported_change_count: 1,
        current_last_exported_at: null,
        current_snapshot_exported_at: exportedAt,
        current_last_modified_at: exportedAt,
      }),
    ).toBe(false);
  });

  it("safeSerializeRawRecord returns 'null' for non-JSON-serializable top-level values like Symbol", () => {
    expect(safeSerializeRawRecord(Symbol("synthetic"))).toBe("null");
  });
});

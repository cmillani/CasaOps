import { describe, expect, it, vi } from "vitest";
import { err, ok } from "./result";
import { SCHEMA_VERSION, type SnapshotEnvelope } from "./snapshot";
import {
  CASAOPS_SNAPSHOT_MIGRATIONS,
  migrateSnapshot,
  migrateSnapshotEnvelope,
  type SnapshotMigrationRegistry,
} from "./snapshotMigration";

function makeEnvelope(
  schemaVersion: number,
  payload: unknown = { items: [] },
  exportedAt = "2026-05-01T12:00:00.000Z",
): SnapshotEnvelope<unknown> {
  return {
    schema_version: schemaVersion,
    exported_at: exportedAt,
    payload,
  };
}

describe("migrateSnapshotEnvelope (AC-1, AC-2 & AC-6)", () => {
  it("registers the v1 -> v2 and v2 -> v3 migration steps in CASAOPS_SNAPSHOT_MIGRATIONS", () => {
    expect(SCHEMA_VERSION).toBe(3);
    expect(CASAOPS_SNAPSHOT_MIGRATIONS).toHaveLength(2);
    expect(CASAOPS_SNAPSHOT_MIGRATIONS[0]?.from_version).toBe(1);
    expect(CASAOPS_SNAPSHOT_MIGRATIONS[0]?.to_version).toBe(2);
    expect(CASAOPS_SNAPSHOT_MIGRATIONS[1]?.from_version).toBe(2);
    expect(CASAOPS_SNAPSHOT_MIGRATIONS[1]?.to_version).toBe(3);
  });

  it("AC-1: migrates a v1 snapshot to v3 with empty fixtures, targets, floor_plans, regions without mutating input, and is idempotent on v3", () => {
    const v1Payload = Object.freeze({
      spaces: Object.freeze({
        s1: Object.freeze({
          id: "s1",
          title: "Kitchen",
          description: "",
          parent_id: null,
          created_at: "2026-05-01T12:00:00Z",
          updated_at: "2026-05-01T12:00:00Z",
        }),
      }),
      gates: Object.freeze({}),
      deliverables: Object.freeze({}),
      tasks: Object.freeze({}),
      bundles: Object.freeze({}),
      contacts: Object.freeze({}),
      edges: Object.freeze({
        depends_on: Object.freeze([]),
        fulfills: Object.freeze([]),
        advances: Object.freeze([]),
        in_space: Object.freeze([]),
        in_bundle: Object.freeze([]),
        has_contact: Object.freeze([]),
      }),
      timeline: Object.freeze([]),
      reference_specs: Object.freeze([]),
      cancellation_reviews: Object.freeze([]),
    });
    const v1Envelope = makeEnvelope(1, v1Payload, "2026-05-01T12:00:00Z");

    const migrated = migrateSnapshot(v1Envelope);
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;

    expect(migrated.value.migrated_from_version).toBe(1);
    expect(migrated.value.envelope.schema_version).toBe(3);
    expect(migrated.value.envelope.exported_at).toBe("2026-05-01T12:00:00Z");
    expect(migrated.value.envelope.payload).toEqual({
      ...v1Payload,
      fixtures: {},
      edges: {
        ...v1Payload.edges,
        targets: [],
      },
      floor_plans: [],
      regions: [],
    });

    // Re-running on v3 is a pure idempotent no-op
    const secondPass = migrateSnapshot(migrated.value.envelope);
    expect(secondPass.ok).toBe(true);
    if (!secondPass.ok) return;
    expect(secondPass.value.migrated_from_version).toBeNull();
    expect(secondPass.value.envelope).toBe(migrated.value.envelope);
  });

  it("AC-1: rejects non-object v1 payloads cleanly during v1 -> v2 migration", () => {
    const result = migrateSnapshot(makeEnvelope(1, "corrupted-payload"));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("MIGRATION_FAILED");
      expect(result.error.from_version).toBe(1);
      expect(result.error.to_version).toBe(2);
    }
  });

  it("preserves optional envelope media across multi-version migrations", () => {
    const media = {
      m1: { mime: "image/png" as const, sha256: "a".repeat(64), data_base64: "iVBORw0KGgo=" },
    };
    const envelope: SnapshotEnvelope<unknown> = {
      schema_version: 2,
      exported_at: "2026-05-01T12:00:00Z",
      payload: { ok: true },
      media,
    };
    const registry: SnapshotMigrationRegistry = [
      { from_version: 2, to_version: 3, migrate: (p) => ok(p) },
    ];
    const result = migrateSnapshotEnvelope(envelope, registry, 3);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.envelope.schema_version).toBe(3);
    expect(result.value.envelope.media).toEqual(media);
  });

  it("migrates v2 payloads to v3 idempotently without mutating input, defaulting missing scheduled_date to null while preserving valid values and malformed entries", () => {
    const originalTaskNoDate = Object.freeze({
      id: "t1",
      title: "Patch drywall",
      status: "todo",
      priority: "P2",
      ball_in_court: "me",
      due_date: "2026-05-01", // unknown field must remain for seedNormalization
    });
    const originalTaskWithDate = Object.freeze({
      id: "t2",
      title: "Plumber visit",
      status: "todo",
      priority: "P1",
      ball_in_court: "external",
      scheduled_date: "2026-05-14",
    });
    const originalPayload = Object.freeze({
      spaces: Object.freeze({ s1: Object.freeze({ title: "Bath 1" }) }),
      tasks: Object.freeze({
        t1: originalTaskNoDate,
        t2: originalTaskWithDate,
        t3_malformed: "not-an-object",
        t4_null: null,
      }),
    });

    const v2Envelope = makeEnvelope(2, originalPayload);
    const migrated = migrateSnapshotEnvelope(v2Envelope, CASAOPS_SNAPSHOT_MIGRATIONS);
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;

    expect(migrated.value.migrated_from_version).toBe(2);
    expect(migrated.value.envelope.schema_version).toBe(3);
    expect(migrated.value.envelope.exported_at).toBe(v2Envelope.exported_at);
    expect(migrated.value.envelope.payload).not.toBe(originalPayload);

    const migratedPayload = migrated.value.envelope.payload as Record<string, unknown>;
    const migratedTasks = migratedPayload.tasks as Record<
      string,
      Record<string, unknown> | unknown
    >;
    expect(migratedTasks).not.toBe(originalPayload.tasks);
    expect(migratedTasks.t1).toEqual({
      id: "t1",
      title: "Patch drywall",
      status: "todo",
      priority: "P2",
      ball_in_court: "me",
      due_date: "2026-05-01",
      scheduled_date: null,
    });
    expect(migratedTasks.t2).toEqual({
      id: "t2",
      title: "Plumber visit",
      status: "todo",
      priority: "P1",
      ball_in_court: "external",
      scheduled_date: "2026-05-14",
    });
    expect(migratedTasks.t3_malformed).toBe("not-an-object");
    expect(migratedTasks.t4_null).toBeNull();

    // Idempotency: re-running the v2 -> v3 step on already-migrated payload is a no-op
    const step = CASAOPS_SNAPSHOT_MIGRATIONS[1];
    expect(step).toBeDefined();
    if (step !== undefined) {
      const rerun = step.migrate(migrated.value.envelope.payload, {
        exported_at: v2Envelope.exported_at,
      });
      expect(rerun).toEqual({ ok: true, value: migrated.value.envelope.payload });
    }

    // Non-plain payload and non-plain tasks map are left untouched for downstream validators
    for (const badPayload of [null, [], "invalid", { tasks: [] }, { tasks: null }, {}]) {
      const res = migrateSnapshotEnvelope(makeEnvelope(2, badPayload), CASAOPS_SNAPSHOT_MIGRATIONS);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.value.envelope.schema_version).toBe(3);
        expect(res.value.envelope.payload).toEqual(badPayload);
      }
    }
  });

  it("returns envelope unmodified with migrated_from_version null when already at targetVersion", () => {
    const envelope = makeEnvelope(SCHEMA_VERSION, { spaces: { s1: { title: "Kitchen" } } });
    const result = migrateSnapshotEnvelope(envelope, CASAOPS_SNAPSHOT_MIGRATIONS);

    expect(result).toEqual({
      ok: true,
      value: {
        envelope,
        migrated_from_version: null,
      },
    });
    if (result.ok) {
      expect(result.value.envelope).toBe(envelope);
    }
  });

  it("rejects envelopes newer than targetVersion with UNSUPPORTED_SCHEMA_VERSION", () => {
    const result = migrateSnapshotEnvelope(makeEnvelope(3), CASAOPS_SNAPSHOT_MIGRATIONS, 2);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
      expect(result.error.found_version).toBe(3);
      expect(result.error.supported_version).toBe(2);
      expect(result.error.issues[0]?.path).toBe("schema_version");
    }
  });

  it("validates registry integrity before executing migrations", () => {
    const invalidRegistries: readonly SnapshotMigrationRegistry[] = [
      // Non-positive from_version
      [{ from_version: 0, to_version: 1, migrate: (p) => ok(p) }],
      // Non-integer from_version
      [{ from_version: 1.5, to_version: 2.5, migrate: (p) => ok(p) }],
      // Non-contiguous to_version
      [{ from_version: 1, to_version: 3, migrate: (p) => ok(p) }],
      // Duplicate from_version
      [
        { from_version: 1, to_version: 2, migrate: (p) => ok(p) },
        { from_version: 1, to_version: 2, migrate: (p) => ok(p) },
      ],
    ];

    for (const registry of invalidRegistries) {
      const result = migrateSnapshotEnvelope(makeEnvelope(1), registry, 1);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("INVALID_MIGRATION_REGISTRY");
        expect(result.error.issues).toHaveLength(1);
      }
    }
  });

  it("rejects invalid targetVersion", () => {
    const result = migrateSnapshotEnvelope(makeEnvelope(1), [], 0);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_MIGRATION_REGISTRY");
    }
  });

  it("chains sequential steps, preserves exported_at verbatim, and does not mutate input", () => {
    const originalPayload = Object.freeze({ count: 1, tags: Object.freeze(["seed"]) });
    const exportedAt = "2026-04-15T08:30:00-03:00";
    const envelope = makeEnvelope(1, originalPayload, exportedAt);

    const registry: SnapshotMigrationRegistry = [
      {
        from_version: 2,
        to_version: 3,
        migrate: (payload, ctx) => {
          const obj = payload as { count: number; added_at: string };
          return ok({ ...obj, count: obj.count + 10, verified_at: ctx.exported_at });
        },
      },
      {
        from_version: 1,
        to_version: 2,
        migrate: (payload, ctx) => {
          const obj = payload as { count: number };
          return ok({ ...obj, count: obj.count + 1, added_at: ctx.exported_at });
        },
      },
    ];

    const result = migrateSnapshotEnvelope(envelope, registry, 3);
    expect(result).toEqual({
      ok: true,
      value: {
        envelope: {
          schema_version: 3,
          exported_at: exportedAt,
          payload: {
            count: 12,
            tags: ["seed"],
            added_at: exportedAt,
            verified_at: exportedAt,
          },
        },
        migrated_from_version: 1,
      },
    });
    expect(originalPayload).toEqual({ count: 1, tags: ["seed"] });
  });

  it("returns MIGRATION_FAILED when an intermediate step is missing", () => {
    const registry: SnapshotMigrationRegistry = [
      { from_version: 1, to_version: 2, migrate: (p) => ok(p) },
      { from_version: 3, to_version: 4, migrate: (p) => ok(p) },
    ];

    const result = migrateSnapshotEnvelope(makeEnvelope(1), registry, 4);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("MIGRATION_FAILED");
      expect(result.error.from_version).toBe(2);
      expect(result.error.to_version).toBe(3);
      expect(result.error.message).toContain("v2");
      expect(result.error.message).toContain("v3");
    }
  });

  it("converts string step errors into a payload-relative issue at path '' and halts immediately", () => {
    const step2Spy = vi.fn((p: unknown) => ok(p));
    const registry: SnapshotMigrationRegistry = [
      {
        from_version: 1,
        to_version: 2,
        migrate: () => err("Legacy tasks table is malformed."),
      },
      {
        from_version: 2,
        to_version: 3,
        migrate: step2Spy,
      },
    ];

    const result = migrateSnapshotEnvelope(makeEnvelope(1), registry, 3);
    expect(step2Spy).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false,
      error: {
        code: "MIGRATION_FAILED",
        message: "Legacy tasks table is malformed.",
        from_version: 1,
        to_version: 2,
        issues: [
          {
            code: "MIGRATION_FAILED",
            path: "",
            message: "Legacy tasks table is malformed.",
          },
        ],
      },
    });
  });

  it("preserves structured SnapshotValidationIssue[] step errors", () => {
    const registry: SnapshotMigrationRegistry = [
      {
        from_version: 1,
        to_version: 2,
        migrate: () =>
          err([
            {
              code: "LEGACY_FIELD_CONFLICT",
              path: "tasks.t1.status",
              message: "Cannot migrate unknown task status.",
            },
          ]),
      },
    ];

    const result = migrateSnapshotEnvelope(makeEnvelope(1), registry, 2);
    expect(result).toEqual({
      ok: false,
      error: {
        code: "MIGRATION_FAILED",
        message: "Cannot migrate unknown task status.",
        from_version: 1,
        to_version: 2,
        issues: [
          {
            code: "LEGACY_FIELD_CONFLICT",
            path: "tasks.t1.status",
            message: "Cannot migrate unknown task status.",
          },
        ],
      },
    });
  });

  it("rejects envelopes with invalid non-positive schema_version", () => {
    const result = migrateSnapshotEnvelope(makeEnvelope(0), [], 1);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("MIGRATION_FAILED");
    }
  });

  it("synthesizes a fallback issue when a migration step returns an empty issue array", () => {
    const registry: SnapshotMigrationRegistry = [
      {
        from_version: 1,
        to_version: 2,
        migrate: () => err([]),
      },
    ];

    const result = migrateSnapshotEnvelope(makeEnvelope(1), registry, 2);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("MIGRATION_FAILED");
      expect(result.error.from_version).toBe(1);
      expect(result.error.to_version).toBe(2);
      expect(result.error.issues).toHaveLength(1);
      expect(result.error.issues[0]?.path).toBe("");
    }
  });
});

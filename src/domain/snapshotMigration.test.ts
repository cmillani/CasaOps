import { describe, expect, it, vi } from "vitest";
import { err, ok } from "./result";
import { SCHEMA_VERSION, type SnapshotEnvelope } from "./snapshot";
import {
  CASAOPS_SNAPSHOT_MIGRATIONS,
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

describe("migrateSnapshotEnvelope (AC-6)", () => {
  it("exports an empty v1 CASAOPS_SNAPSHOT_MIGRATIONS registry", () => {
    expect(CASAOPS_SNAPSHOT_MIGRATIONS).toEqual([]);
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

import { describe, expect, it } from "vitest";
import {
  type BackupMetadata,
  canonicalStringify,
  DEFAULT_BACKUP_NUDGE_THRESHOLDS,
  evaluateBackupFreshness,
  formatBackupFilename,
  formatRawRecoveryFilename,
  formatSnapshotForExport,
  resolveBackupMetadata,
  utf8ByteLength,
  validateBackupMetadata,
} from "./backupFreshness";
import { createSnapshotEnvelope } from "./snapshot";

const VALID_CHECKSUM = "a".repeat(64);

function makeMeta(overrides: Partial<BackupMetadata> = {}): BackupMetadata {
  return {
    revision: 1,
    first_modified_at: "2026-05-01T10:00:00Z",
    last_modified_at: "2026-05-01T10:00:00Z",
    last_exported_at: null,
    unexported_change_count: 1,
    nudge_dismissed_at: null,
    nudge_dismissed_change_count: null,
    payload_checksum: VALID_CHECKSUM,
    ...overrides,
  };
}

describe("evaluateBackupFreshness (AC-7)", () => {
  it("exposes default thresholds of 25 changes and 7 days", () => {
    expect(DEFAULT_BACKUP_NUDGE_THRESHOLDS).toEqual({
      max_unexported_changes: 25,
      max_days_since_export: 7,
    });
  });

  it("returns empty status when last_modified_at is null", () => {
    const meta = makeMeta({
      revision: 0,
      first_modified_at: null,
      last_modified_at: null,
      last_exported_at: null,
      unexported_change_count: 0,
      payload_checksum: null,
    });

    const result = evaluateBackupFreshness(meta, "2026-05-10T10:00:00Z");
    expect(result).toEqual({
      ok: true,
      value: {
        status: "empty",
        persistence_mode: "persistent",
        unexported_changes: 0,
        baseline_at: null,
        last_exported_at: null,
        last_modified_at: null,
        days_since_baseline: 0,
        should_nudge: false,
        nudge_reason: null,
      },
    });
  });

  it("returns up_to_date with no nudge when unexported_change_count is 0", () => {
    const meta = makeMeta({
      first_modified_at: null,
      last_modified_at: "2026-05-01T10:00:00Z",
      last_exported_at: "2026-05-02T10:00:00Z",
      unexported_change_count: 0,
    });

    const result = evaluateBackupFreshness(meta, "2026-05-20T10:00:00Z");
    expect(result).toEqual({
      ok: true,
      value: {
        status: "up_to_date",
        persistence_mode: "persistent",
        unexported_changes: 0,
        baseline_at: "2026-05-02T10:00:00Z",
        last_exported_at: "2026-05-02T10:00:00Z",
        last_modified_at: "2026-05-01T10:00:00Z",
        days_since_baseline: 18,
        should_nudge: false,
        nudge_reason: null,
      },
    });
  });

  it("triggers persistent nudges at 25 changes, 7 days, or both", () => {
    // Below both thresholds (24 changes, 6 days)
    const below = evaluateBackupFreshness(
      makeMeta({
        first_modified_at: "2026-05-01T10:00:00Z",
        unexported_change_count: 24,
      }),
      "2026-05-07T10:00:00Z",
    );
    expect(below.ok && below.value.should_nudge).toBe(false);
    expect(below.ok && below.value.nudge_reason).toBe(null);

    // Change count only (25 changes, 2 days)
    const byChanges = evaluateBackupFreshness(
      makeMeta({
        first_modified_at: "2026-05-01T10:00:00Z",
        unexported_change_count: 25,
      }),
      "2026-05-03T10:00:00Z",
    );
    expect(byChanges.ok && byChanges.value.should_nudge).toBe(true);
    expect(byChanges.ok && byChanges.value.nudge_reason).toBe("change_count");

    // Days elapsed only (3 changes, 7 days)
    const byDays = evaluateBackupFreshness(
      makeMeta({
        first_modified_at: "2026-05-01T10:00:00Z",
        unexported_change_count: 3,
      }),
      "2026-05-08T10:00:00Z",
    );
    expect(byDays.ok && byDays.value.should_nudge).toBe(true);
    expect(byDays.ok && byDays.value.nudge_reason).toBe("days_elapsed");
    expect(byDays.ok && byDays.value.days_since_baseline).toBe(7);

    // Both thresholds met
    const both = evaluateBackupFreshness(
      makeMeta({
        last_exported_at: "2026-05-01T10:00:00Z",
        unexported_change_count: 30,
      }),
      "2026-05-10T10:00:00Z",
    );
    expect(both.ok && both.value.should_nudge).toBe(true);
    expect(both.ok && both.value.nudge_reason).toBe("both");
    expect(both.ok && both.value.baseline_at).toBe("2026-05-01T10:00:00Z");
  });

  it("honors persistent nudge dismissal snooze and re-triggers after threshold deltas", () => {
    const dismissedMeta = makeMeta({
      first_modified_at: "2026-05-01T10:00:00Z",
      unexported_change_count: 26,
      nudge_dismissed_at: "2026-05-09T10:00:00Z",
      nudge_dismissed_change_count: 25,
    });

    // 1 edit and 1 day since dismiss -> still snoozed
    const snoozed = evaluateBackupFreshness(dismissedMeta, "2026-05-10T10:00:00Z");
    expect(snoozed.ok && snoozed.value.should_nudge).toBe(false);
    expect(snoozed.ok && snoozed.value.nudge_reason).toBe(null);

    // 7 days since dismiss -> re-triggers by days_elapsed
    const retriggeredDays = evaluateBackupFreshness(dismissedMeta, "2026-05-16T10:00:00Z");
    expect(retriggeredDays.ok && retriggeredDays.value.should_nudge).toBe(true);
    expect(retriggeredDays.ok && retriggeredDays.value.nudge_reason).toBe("days_elapsed");

    // 25 additional edits since dismiss -> re-triggers by change_count
    const retriggeredChanges = evaluateBackupFreshness(
      { ...dismissedMeta, unexported_change_count: 50 },
      "2026-05-10T10:00:00Z",
    );
    expect(retriggeredChanges.ok && retriggeredChanges.value.should_nudge).toBe(true);
    expect(retriggeredChanges.ok && retriggeredChanges.value.nudge_reason).toBe("change_count");
  });

  it("nudges immediately in volatile storage mode on >= 1 edit and re-triggers on next edit or days elapsed after dismiss", () => {
    const firstEdit = evaluateBackupFreshness(
      makeMeta({ unexported_change_count: 1 }),
      "2026-05-01T10:05:00Z",
      { persistence_mode: "volatile" },
    );
    expect(firstEdit.ok && firstEdit.value.persistence_mode).toBe("volatile");
    expect(firstEdit.ok && firstEdit.value.should_nudge).toBe(true);
    expect(firstEdit.ok && firstEdit.value.nudge_reason).toBe("volatile_storage");

    // Dismissed at 1 edit -> stays quiet while count remains 1 and within days threshold
    const dismissed = makeMeta({
      unexported_change_count: 1,
      nudge_dismissed_at: "2026-05-01T10:06:00Z",
      nudge_dismissed_change_count: 1,
    });
    const quiet = evaluateBackupFreshness(dismissed, "2026-05-02T10:06:00Z", {
      persistence_mode: "volatile",
    });
    expect(quiet.ok && quiet.value.should_nudge).toBe(false);
    expect(quiet.ok && quiet.value.nudge_reason).toBe(null);

    // Any new edit (+1) immediately re-warns
    const nextEdit = evaluateBackupFreshness(
      { ...dismissed, unexported_change_count: 2 },
      "2026-05-01T10:07:00Z",
      { persistence_mode: "volatile" },
    );
    expect(nextEdit.ok && nextEdit.value.should_nudge).toBe(true);
    expect(nextEdit.ok && nextEdit.value.nudge_reason).toBe("volatile_storage");

    // Or max_days_since_export elapsed since dismiss re-warns
    const agedVolatile = evaluateBackupFreshness(dismissed, "2026-05-08T10:06:00Z", {
      persistence_mode: "volatile",
    });
    expect(agedVolatile.ok && agedVolatile.value.should_nudge).toBe(true);
    expect(agedVolatile.ok && agedVolatile.value.nudge_reason).toBe("volatile_storage");
  });

  it("clamps days_since_baseline and daysSinceDismiss at >= 0 on backward clock jumps", () => {
    const meta = makeMeta({
      first_modified_at: "2026-05-10T12:00:00Z",
      last_modified_at: "2026-05-10T12:00:00Z",
      unexported_change_count: 5,
      nudge_dismissed_at: "2026-05-12T12:00:00Z",
      nudge_dismissed_change_count: 5,
    });

    const result = evaluateBackupFreshness(meta, "2026-05-01T12:00:00Z");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.days_since_baseline).toBe(0);
      expect(result.value.should_nudge).toBe(false);
    }
  });

  it("rejects invalid now/metadata timestamps and invalid thresholds", () => {
    const badNow = evaluateBackupFreshness(makeMeta(), "2026-02-29T10:00:00Z");
    expect(badNow.ok).toBe(false);
    if (!badNow.ok) {
      expect(badNow.error.code).toBe("INVALID_TIMESTAMP");
    }

    const badMetaTs = evaluateBackupFreshness(
      makeMeta({ first_modified_at: "not-a-timestamp" }),
      "2026-05-02T10:00:00Z",
    );
    expect(badMetaTs.ok).toBe(false);
    if (!badMetaTs.ok) {
      expect(badMetaTs.error.code).toBe("INVALID_TIMESTAMP");
    }

    for (const thresholds of [
      { max_unexported_changes: 0 },
      { max_unexported_changes: -5 },
      { max_unexported_changes: 1.5 },
      { max_days_since_export: 0 },
      { max_days_since_export: Number.NaN },
    ]) {
      const badThreshold = evaluateBackupFreshness(makeMeta(), "2026-05-02T10:00:00Z", {
        thresholds,
      });
      expect(badThreshold.ok).toBe(false);
      if (!badThreshold.ok) {
        expect(badThreshold.error.code).toBe("INVALID_THRESHOLD");
      }
    }
  });
});

describe("validateBackupMetadata & resolveBackupMetadata (AC-4)", () => {
  it("validates well-formed metadata including optional Phase 2 sync fields", () => {
    const raw = {
      ...makeMeta(),
      base_sync_revision: 3,
      last_synced_at: "2026-05-01T11:00:00Z",
    };
    const result = validateBackupMetadata(raw);
    expect(result).toEqual({ ok: true, value: raw });
  });

  it("rejects corrupt metadata fields", () => {
    expect(validateBackupMetadata(null).ok).toBe(false);
    expect(validateBackupMetadata([]).ok).toBe(false);
    expect(validateBackupMetadata(makeMeta({ revision: -1 })).ok).toBe(false);
    expect(validateBackupMetadata(makeMeta({ revision: Number.NaN })).ok).toBe(false);
    expect(validateBackupMetadata(makeMeta({ unexported_change_count: -1 })).ok).toBe(false);
    expect(validateBackupMetadata(makeMeta({ payload_checksum: "UPPERCASE".repeat(8) })).ok).toBe(
      false,
    );
    expect(validateBackupMetadata(makeMeta({ payload_checksum: "abc" })).ok).toBe(false);
    expect(validateBackupMetadata(makeMeta({ last_exported_at: "2026-02-29T00:00:00Z" })).ok).toBe(
      false,
    );
    expect(validateBackupMetadata({ ...makeMeta(), base_sync_revision: -2 }).ok).toBe(false);
    expect(validateBackupMetadata({ ...makeMeta(), last_synced_at: "invalid" }).ok).toBe(false);
  });

  it("returns healed: false when metadata is valid and consistent with snapshot presence", () => {
    const meta = makeMeta();
    const resolved = resolveBackupMetadata({
      rawMeta: meta,
      hasCurrentSnapshot: true,
      fallbackTimestamp: "2026-05-01T10:00:00Z",
      computedChecksum: VALID_CHECKSUM,
    });
    expect(resolved).toEqual({ meta, healed: false });
  });

  it("heals corrupt metadata while preserving valid revision and avoiding false up_to_date", () => {
    const resolved = resolveBackupMetadata({
      rawMeta: { revision: 7, unexported_change_count: "corrupt" },
      hasCurrentSnapshot: true,
      fallbackTimestamp: "2026-05-03T12:00:00Z",
      computedChecksum: VALID_CHECKSUM,
    });

    expect(resolved).toEqual({
      healed: true,
      meta: {
        revision: 7,
        first_modified_at: "2026-05-03T12:00:00Z",
        last_modified_at: "2026-05-03T12:00:00Z",
        last_exported_at: null,
        unexported_change_count: 1,
        nudge_dismissed_at: null,
        nudge_dismissed_change_count: null,
        payload_checksum: VALID_CHECKSUM,
      },
    });
  });

  it("defaults revision deterministically to 1 with snapshot or 0 without snapshot when missing/corrupt", () => {
    const withSnapshot = resolveBackupMetadata({
      rawMeta: undefined,
      hasCurrentSnapshot: true,
      fallbackTimestamp: null,
      computedChecksum: null,
    });
    expect(withSnapshot).toEqual({
      healed: true,
      meta: {
        revision: 1,
        first_modified_at: null,
        last_modified_at: null,
        last_exported_at: null,
        unexported_change_count: 0,
        nudge_dismissed_at: null,
        nudge_dismissed_change_count: null,
        payload_checksum: null,
      },
    });

    const emptyDb = resolveBackupMetadata({
      rawMeta: { revision: Number.NaN },
      hasCurrentSnapshot: false,
      fallbackTimestamp: null,
      computedChecksum: null,
    });
    expect(emptyDb).toEqual({
      healed: true,
      meta: {
        revision: 0,
        first_modified_at: null,
        last_modified_at: null,
        last_exported_at: null,
        unexported_change_count: 0,
        nudge_dismissed_at: null,
        nudge_dismissed_change_count: null,
        payload_checksum: null,
      },
    });
  });

  it("heals metadata that contradicts snapshot presence", () => {
    // No snapshot present, yet metadata claims last_modified_at & checksum exist
    const staleWhenEmpty = resolveBackupMetadata({
      rawMeta: makeMeta({ revision: 4 }),
      hasCurrentSnapshot: false,
      fallbackTimestamp: null,
      computedChecksum: null,
    });
    expect(staleWhenEmpty.healed).toBe(true);
    expect(staleWhenEmpty.meta.revision).toBe(4);
    expect(staleWhenEmpty.meta.last_modified_at).toBe(null);
    expect(staleWhenEmpty.meta.payload_checksum).toBe(null);
    expect(staleWhenEmpty.meta.unexported_change_count).toBe(0);

    // Snapshot present with fallbackTimestamp, yet metadata claims last_modified_at is null
    const emptyWhenSnapshotExists = resolveBackupMetadata({
      rawMeta: makeMeta({
        revision: 2,
        first_modified_at: null,
        last_modified_at: null,
        unexported_change_count: 0,
        payload_checksum: null,
      }),
      hasCurrentSnapshot: true,
      fallbackTimestamp: "2026-05-04T09:00:00Z",
      computedChecksum: VALID_CHECKSUM,
    });
    expect(emptyWhenSnapshotExists.healed).toBe(true);
    expect(emptyWhenSnapshotExists.meta.revision).toBe(2);
    expect(emptyWhenSnapshotExists.meta.last_modified_at).toBe("2026-05-04T09:00:00Z");
    expect(emptyWhenSnapshotExists.meta.unexported_change_count).toBe(1);
  });
});

describe("pure export formatters, canonicalStringify & utf8ByteLength (AC-1, AC-7)", () => {
  it("formats valid backup and raw recovery filenames and rejects invalid dates", () => {
    expect(formatBackupFilename("2026-05-14")).toEqual({
      ok: true,
      value: "casaops-backup-2026-05-14.json",
    });
    expect(formatRawRecoveryFilename("2026-05-14")).toEqual({
      ok: true,
      value: "casaops-raw-recovery-2026-05-14.json",
    });

    const badBackup = formatBackupFilename("2026-02-29");
    expect(badBackup.ok).toBe(false);
    if (!badBackup.ok) {
      expect(badBackup.error.code).toBe("INVALID_DATE");
    }

    const badRecovery = formatRawRecoveryFilename("not-a-date");
    expect(badRecovery.ok).toBe(false);
    if (!badRecovery.ok) {
      expect(badRecovery.error.code).toBe("INVALID_DATE");
    }
  });

  it("formats snapshot envelopes with 2-space pretty JSON and accurate UTF-8 byte_size", () => {
    const snapshot = createSnapshotEnvelope({ title: "Kitchen 🏠" }, "2026-05-14T15:30:00Z");
    const result = formatSnapshotForExport(snapshot, "2026-05-14");

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.filename).toBe("casaops-backup-2026-05-14.json");
      expect(result.value.exported_at).toBe("2026-05-14T15:30:00Z");
      expect(result.value.json).toBe(JSON.stringify(snapshot, null, 2));
      expect(result.value.byte_size).toBe(utf8ByteLength(result.value.json));
      expect(result.value.byte_size).toBeGreaterThan(result.value.json.length);
    }

    const badDate = formatSnapshotForExport(snapshot, "2026-13-01");
    expect(badDate.ok).toBe(false);
    if (!badDate.ok) {
      expect(badDate.error.code).toBe("INVALID_DATE");
    }

    const badTimestamp = formatSnapshotForExport(
      createSnapshotEnvelope({ title: "Kitchen" }, "2026-02-29T15:30:00Z"),
      "2026-05-14",
    );
    expect(badTimestamp.ok).toBe(false);
    if (!badTimestamp.ok) {
      expect(badTimestamp.error.code).toBe("INVALID_TIMESTAMP");
    }
  });

  it("canonicalizes objects recursively by UTF-16 code units, preserves array order, and omits undefined", () => {
    const a = {
      z: 1,
      a: [
        { b: 2, a: 1, skipped: undefined },
        { B: "upper", a: "lower" },
      ],
      m: null,
      u: undefined,
      flag: true,
    };
    const b = {
      flag: true,
      m: null,
      a: [
        { a: 1, b: 2 },
        { a: "lower", B: "upper" },
      ],
      z: 1,
    };

    expect(canonicalStringify(a)).toBe(canonicalStringify(b));
    expect(canonicalStringify(a)).toBe(
      '{"a":[{"a":1,"b":2},{"B":"upper","a":"lower"}],"flag":true,"m":null,"z":1}',
    );
    expect(canonicalStringify([1, undefined, Number.NaN, Number.POSITIVE_INFINITY])).toBe(
      "[1,null,null,null]",
    );
    expect(canonicalStringify(null)).toBe("null");
    expect(canonicalStringify(undefined)).toBe("null");
    expect(canonicalStringify(() => {})).toBe("null");
    expect(canonicalStringify({ keep: "yes", fn: () => {}, sym: Symbol("x") })).toBe(
      '{"keep":"yes"}',
    );
    expect(canonicalStringify("hello")).toBe('"hello"');
    expect(canonicalStringify(-0)).toBe("0");
  });

  it("handles fallback baselines, null dismiss change counts, and non-string metadata timestamps", () => {
    // up_to_date without last_exported_at falls back to last_modified_at
    const importedNoExport = evaluateBackupFreshness(
      makeMeta({
        first_modified_at: null,
        last_modified_at: "2026-05-01T10:00:00Z",
        last_exported_at: null,
        unexported_change_count: 0,
      }),
      "2026-05-03T10:00:00Z",
    );
    expect(importedNoExport.ok && importedNoExport.value.baseline_at).toBe("2026-05-01T10:00:00Z");

    // unexported_changes with null first_modified_at and null last_exported_at falls back to last_modified_at
    const noFirstMod = evaluateBackupFreshness(
      makeMeta({
        first_modified_at: null,
        last_modified_at: "2026-05-01T10:00:00Z",
        last_exported_at: null,
        unexported_change_count: 2,
        nudge_dismissed_at: "2026-05-02T10:00:00Z",
        nudge_dismissed_change_count: null,
      }),
      "2026-05-03T10:00:00Z",
      { persistence_mode: "volatile" },
    );
    expect(noFirstMod.ok && noFirstMod.value.baseline_at).toBe("2026-05-01T10:00:00Z");
    expect(noFirstMod.ok && noFirstMod.value.should_nudge).toBe(true);

    // Additional invalid metadata shapes
    expect(validateBackupMetadata({ ...makeMeta(), first_modified_at: 12345 }).ok).toBe(false);
    expect(validateBackupMetadata({ ...makeMeta(), last_modified_at: "bad" }).ok).toBe(false);
    expect(validateBackupMetadata({ ...makeMeta(), nudge_dismissed_at: "bad" }).ok).toBe(false);
    expect(validateBackupMetadata({ ...makeMeta(), nudge_dismissed_change_count: -1 }).ok).toBe(
      false,
    );
    expect(
      validateBackupMetadata({ ...makeMeta(), base_sync_revision: null, last_synced_at: null }).ok,
    ).toBe(true);
  });

  it("computes exact UTF-8 byte lengths purely via ES2023 code units including surrogates", () => {
    expect(utf8ByteLength("")).toBe(0);
    expect(utf8ByteLength("CasaOps")).toBe(7); // 1-byte ASCII
    expect(utf8ByteLength("éπ")).toBe(4); // 2 + 2 bytes (0x0080..0x07FF)
    expect(utf8ByteLength("€中")).toBe(6); // 3 + 3 bytes (0x0800..0xFFFF)
    expect(utf8ByteLength("🏠")).toBe(4); // valid surrogate pair (U+1F3E0)
    expect(utf8ByteLength("Aé€🏠")).toBe(1 + 2 + 3 + 4);
    expect(utf8ByteLength("\uD83D")).toBe(3); // lone high surrogate -> U+FFFD
    expect(utf8ByteLength("\uD83Da")).toBe(4); // lone high surrogate + 'a' -> 3 + 1
    expect(utf8ByteLength("\uDFE0")).toBe(3); // lone low surrogate -> U+FFFD
  });
});

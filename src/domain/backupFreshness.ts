import { err, ok, type Result } from "./result";
import type { SnapshotEnvelope } from "./snapshot";
import { validateIsoDate, validateIsoTimestamp } from "./temporal";
import type { IsoDate, IsoTimestamp } from "./types";

export type PersistenceMode = "persistent" | "volatile";

export interface BackupMetadata {
  readonly revision: number;
  readonly first_modified_at: IsoTimestamp | null;
  readonly last_modified_at: IsoTimestamp | null;
  readonly last_exported_at: IsoTimestamp | null;
  readonly unexported_change_count: number;
  readonly nudge_dismissed_at: IsoTimestamp | null;
  readonly nudge_dismissed_change_count: number | null;
  readonly payload_checksum: string | null;
  readonly base_sync_revision?: number | null;
  readonly last_synced_at?: IsoTimestamp | null;
}

export interface BackupNudgeThresholds {
  readonly max_unexported_changes: number;
  readonly max_days_since_export: number;
}

export const DEFAULT_BACKUP_NUDGE_THRESHOLDS: BackupNudgeThresholds = {
  max_unexported_changes: 25,
  max_days_since_export: 7,
};

export type BackupFreshnessStatus = "empty" | "up_to_date" | "unexported_changes";
export type BackupNudgeReason =
  "change_count" | "days_elapsed" | "both" | "volatile_storage" | null;

export interface BackupFreshnessState {
  readonly status: BackupFreshnessStatus;
  readonly persistence_mode: PersistenceMode;
  readonly unexported_changes: number;
  readonly baseline_at: IsoTimestamp | null;
  readonly last_exported_at: IsoTimestamp | null;
  readonly last_modified_at: IsoTimestamp | null;
  readonly days_since_baseline: number;
  readonly should_nudge: boolean;
  readonly nudge_reason: BackupNudgeReason;
}

export interface EvaluateBackupFreshnessOptions {
  readonly thresholds?: Partial<BackupNudgeThresholds>;
  readonly persistence_mode?: PersistenceMode;
}

export interface FormattedSnapshotExport {
  readonly json: string;
  readonly filename: string;
  readonly exported_at: IsoTimestamp;
  readonly byte_size: number;
}

const MS_PER_DAY = 86_400_000;
const SHA256_LOWER_HEX_REGEX = /^[0-9a-f]{64}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function validateNullableTimestamp(
  value: unknown,
  fieldName: string,
): Result<IsoTimestamp | null, string> {
  if (value === null) {
    return ok(null);
  }
  if (typeof value !== "string") {
    return err(`Field "${fieldName}" must be an ISO timestamp string or null.`);
  }
  const res = validateIsoTimestamp(value);
  if (!res.ok) {
    return err(`Field "${fieldName}": ${res.error.message}`);
  }
  return ok(res.value);
}

function wholeDaysBetween(earlier: IsoTimestamp, later: IsoTimestamp): number {
  const diffMs = Date.parse(later) - Date.parse(earlier);
  return Math.max(0, Math.floor(diffMs / MS_PER_DAY));
}

export function evaluateBackupFreshness(
  meta: BackupMetadata,
  now: IsoTimestamp,
  options?: EvaluateBackupFreshnessOptions,
): Result<
  BackupFreshnessState,
  { readonly code: "INVALID_TIMESTAMP" | "INVALID_THRESHOLD"; readonly message: string }
> {
  const nowResult = validateIsoTimestamp(now);
  if (!nowResult.ok) {
    return err({ code: "INVALID_TIMESTAMP", message: nowResult.error.message });
  }

  for (const [field, ts] of [
    ["first_modified_at", meta.first_modified_at],
    ["last_modified_at", meta.last_modified_at],
    ["last_exported_at", meta.last_exported_at],
    ["nudge_dismissed_at", meta.nudge_dismissed_at],
  ] as const) {
    if (ts !== null) {
      const tsRes = validateIsoTimestamp(ts);
      if (!tsRes.ok) {
        return err({
          code: "INVALID_TIMESTAMP",
          message: `Invalid metadata ${field}: ${tsRes.error.message}`,
        });
      }
    }
  }

  const maxUnexportedChanges =
    options?.thresholds?.max_unexported_changes ??
    DEFAULT_BACKUP_NUDGE_THRESHOLDS.max_unexported_changes;
  const maxDaysSinceExport =
    options?.thresholds?.max_days_since_export ??
    DEFAULT_BACKUP_NUDGE_THRESHOLDS.max_days_since_export;

  if (!isPositiveSafeInteger(maxUnexportedChanges)) {
    return err({
      code: "INVALID_THRESHOLD",
      message: "Threshold max_unexported_changes must be a positive safe integer.",
    });
  }
  if (!isPositiveSafeInteger(maxDaysSinceExport)) {
    return err({
      code: "INVALID_THRESHOLD",
      message: "Threshold max_days_since_export must be a positive safe integer.",
    });
  }

  const persistenceMode: PersistenceMode = options?.persistence_mode ?? "persistent";

  // 1. Empty DB
  if (meta.last_modified_at === null) {
    return ok({
      status: "empty",
      persistence_mode: persistenceMode,
      unexported_changes: 0,
      baseline_at: null,
      last_exported_at: meta.last_exported_at,
      last_modified_at: null,
      days_since_baseline: 0,
      should_nudge: false,
      nudge_reason: null,
    });
  }

  // 2. Up to Date
  if (meta.unexported_change_count <= 0) {
    const baselineAt = meta.last_exported_at ?? meta.last_modified_at;
    return ok({
      status: "up_to_date",
      persistence_mode: persistenceMode,
      unexported_changes: 0,
      baseline_at: baselineAt,
      last_exported_at: meta.last_exported_at,
      last_modified_at: meta.last_modified_at,
      days_since_baseline: wholeDaysBetween(baselineAt, nowResult.value),
      should_nudge: false,
      nudge_reason: null,
    });
  }

  // 3. Unexported Changes
  const baselineAt = meta.last_exported_at ?? meta.first_modified_at ?? meta.last_modified_at;
  const daysSinceBaseline = wholeDaysBetween(baselineAt, nowResult.value);

  if (persistenceMode === "volatile") {
    if (meta.nudge_dismissed_at === null) {
      return ok({
        status: "unexported_changes",
        persistence_mode: persistenceMode,
        unexported_changes: meta.unexported_change_count,
        baseline_at: baselineAt,
        last_exported_at: meta.last_exported_at,
        last_modified_at: meta.last_modified_at,
        days_since_baseline: daysSinceBaseline,
        should_nudge: true,
        nudge_reason: "volatile_storage",
      });
    }

    const changesSinceDismiss = Math.max(
      0,
      meta.unexported_change_count - (meta.nudge_dismissed_change_count ?? 0),
    );
    const daysSinceDismiss = wholeDaysBetween(meta.nudge_dismissed_at, nowResult.value);
    const shouldNudge = changesSinceDismiss >= 1 || daysSinceDismiss >= maxDaysSinceExport;

    return ok({
      status: "unexported_changes",
      persistence_mode: persistenceMode,
      unexported_changes: meta.unexported_change_count,
      baseline_at: baselineAt,
      last_exported_at: meta.last_exported_at,
      last_modified_at: meta.last_modified_at,
      days_since_baseline: daysSinceBaseline,
      should_nudge: shouldNudge,
      nudge_reason: shouldNudge ? "volatile_storage" : null,
    });
  }

  let byChanges: boolean;
  let byDays: boolean;
  if (meta.nudge_dismissed_at === null) {
    byChanges = meta.unexported_change_count >= maxUnexportedChanges;
    byDays = daysSinceBaseline >= maxDaysSinceExport;
  } else {
    const changesSinceDismiss = Math.max(
      0,
      meta.unexported_change_count - (meta.nudge_dismissed_change_count ?? 0),
    );
    const daysSinceDismiss = wholeDaysBetween(meta.nudge_dismissed_at, nowResult.value);
    byChanges = changesSinceDismiss >= maxUnexportedChanges;
    byDays = daysSinceDismiss >= maxDaysSinceExport;
  }

  const shouldNudge = byChanges || byDays;
  const nudgeReason: BackupNudgeReason =
    byChanges && byDays ? "both" : byChanges ? "change_count" : byDays ? "days_elapsed" : null;

  return ok({
    status: "unexported_changes",
    persistence_mode: persistenceMode,
    unexported_changes: meta.unexported_change_count,
    baseline_at: baselineAt,
    last_exported_at: meta.last_exported_at,
    last_modified_at: meta.last_modified_at,
    days_since_baseline: daysSinceBaseline,
    should_nudge: shouldNudge,
    nudge_reason: nudgeReason,
  });
}

export function validateBackupMetadata(raw: unknown): Result<BackupMetadata, string> {
  if (!isPlainObject(raw)) {
    return err("BackupMetadata must be a non-null plain object.");
  }

  const revision = raw.revision;
  if (!isNonNegativeSafeInteger(revision)) {
    return err("BackupMetadata revision must be a non-negative safe integer.");
  }

  const firstModifiedAt = validateNullableTimestamp(raw.first_modified_at, "first_modified_at");
  if (!firstModifiedAt.ok) {
    return firstModifiedAt;
  }

  const lastModifiedAt = validateNullableTimestamp(raw.last_modified_at, "last_modified_at");
  if (!lastModifiedAt.ok) {
    return lastModifiedAt;
  }

  const lastExportedAt = validateNullableTimestamp(raw.last_exported_at, "last_exported_at");
  if (!lastExportedAt.ok) {
    return lastExportedAt;
  }

  const unexportedChangeCount = raw.unexported_change_count;
  if (!isNonNegativeSafeInteger(unexportedChangeCount)) {
    return err("BackupMetadata unexported_change_count must be a non-negative safe integer.");
  }

  const nudgeDismissedAt = validateNullableTimestamp(raw.nudge_dismissed_at, "nudge_dismissed_at");
  if (!nudgeDismissedAt.ok) {
    return nudgeDismissedAt;
  }

  const nudgeDismissedChangeCount = raw.nudge_dismissed_change_count;
  if (nudgeDismissedChangeCount !== null && !isNonNegativeSafeInteger(nudgeDismissedChangeCount)) {
    return err(
      "BackupMetadata nudge_dismissed_change_count must be a non-negative safe integer or null.",
    );
  }

  const payloadChecksum = raw.payload_checksum;
  if (
    payloadChecksum !== null &&
    (typeof payloadChecksum !== "string" || !SHA256_LOWER_HEX_REGEX.test(payloadChecksum))
  ) {
    return err(
      "BackupMetadata payload_checksum must be a 64-character lowercase hex string or null.",
    );
  }

  let baseSyncRevision: number | null | undefined;
  if (raw.base_sync_revision !== undefined) {
    if (raw.base_sync_revision !== null && !isNonNegativeSafeInteger(raw.base_sync_revision)) {
      return err("BackupMetadata base_sync_revision must be a non-negative safe integer or null.");
    }
    baseSyncRevision = raw.base_sync_revision;
  }

  let lastSyncedAt: IsoTimestamp | null | undefined;
  if (raw.last_synced_at !== undefined) {
    const validatedSync = validateNullableTimestamp(raw.last_synced_at, "last_synced_at");
    if (!validatedSync.ok) {
      return validatedSync;
    }
    lastSyncedAt = validatedSync.value;
  }

  const meta: BackupMetadata = {
    revision,
    first_modified_at: firstModifiedAt.value,
    last_modified_at: lastModifiedAt.value,
    last_exported_at: lastExportedAt.value,
    unexported_change_count: unexportedChangeCount,
    nudge_dismissed_at: nudgeDismissedAt.value,
    nudge_dismissed_change_count: nudgeDismissedChangeCount,
    payload_checksum: payloadChecksum,
    ...(baseSyncRevision !== undefined ? { base_sync_revision: baseSyncRevision } : {}),
    ...(lastSyncedAt !== undefined ? { last_synced_at: lastSyncedAt } : {}),
  };

  return ok(meta);
}

export function resolveBackupMetadata(input: {
  readonly rawMeta: unknown;
  readonly hasCurrentSnapshot: boolean;
  readonly fallbackTimestamp: IsoTimestamp | null;
  readonly computedChecksum: string | null;
}): { readonly meta: BackupMetadata; readonly healed: boolean } {
  const validated = validateBackupMetadata(input.rawMeta);
  if (validated.ok) {
    const meta = validated.value;
    const isConsistent = input.hasCurrentSnapshot
      ? input.fallbackTimestamp === null || meta.last_modified_at !== null
      : meta.last_modified_at === null && meta.payload_checksum === null;

    if (isConsistent) {
      return { meta, healed: false };
    }
  }

  const preservedRevision =
    isPlainObject(input.rawMeta) && isNonNegativeSafeInteger(input.rawMeta.revision)
      ? input.rawMeta.revision
      : input.hasCurrentSnapshot
        ? 1
        : 0;

  if (!input.hasCurrentSnapshot) {
    return {
      meta: {
        revision: preservedRevision,
        first_modified_at: null,
        last_modified_at: null,
        last_exported_at: null,
        unexported_change_count: 0,
        nudge_dismissed_at: null,
        nudge_dismissed_change_count: null,
        payload_checksum: null,
      },
      healed: true,
    };
  }

  const validFallbackTimestamp =
    input.fallbackTimestamp !== null && validateIsoTimestamp(input.fallbackTimestamp).ok
      ? input.fallbackTimestamp
      : null;

  return {
    meta: {
      revision: preservedRevision,
      first_modified_at: validFallbackTimestamp,
      last_modified_at: validFallbackTimestamp,
      last_exported_at: null,
      unexported_change_count: validFallbackTimestamp !== null ? 1 : 0,
      nudge_dismissed_at: null,
      nudge_dismissed_change_count: null,
      payload_checksum: input.computedChecksum,
    },
    healed: true,
  };
}

export function formatBackupFilename(
  localDate: IsoDate,
): Result<string, { readonly code: "INVALID_DATE"; readonly message: string }> {
  const dateResult = validateIsoDate(localDate);
  if (!dateResult.ok) {
    return err({ code: "INVALID_DATE", message: dateResult.error.message });
  }
  return ok(`casaops-backup-${dateResult.value}.json`);
}

export function formatRawRecoveryFilename(
  localDate: IsoDate,
): Result<string, { readonly code: "INVALID_DATE"; readonly message: string }> {
  const dateResult = validateIsoDate(localDate);
  if (!dateResult.ok) {
    return err({ code: "INVALID_DATE", message: dateResult.error.message });
  }
  return ok(`casaops-raw-recovery-${dateResult.value}.json`);
}

export function formatSnapshotForExport<TPayload>(
  snapshot: SnapshotEnvelope<TPayload>,
  localDate: IsoDate,
): Result<
  FormattedSnapshotExport,
  { readonly code: "INVALID_DATE" | "INVALID_TIMESTAMP"; readonly message: string }
> {
  const filenameResult = formatBackupFilename(localDate);
  if (!filenameResult.ok) {
    return filenameResult;
  }

  const timestampResult = validateIsoTimestamp(snapshot.exported_at);
  if (!timestampResult.ok) {
    return err({ code: "INVALID_TIMESTAMP", message: timestampResult.error.message });
  }

  const json = JSON.stringify(
    {
      schema_version: snapshot.schema_version,
      exported_at: timestampResult.value,
      payload: snapshot.payload,
    },
    null,
    2,
  );

  return ok({
    json,
    filename: filenameResult.value,
    exported_at: timestampResult.value,
    byte_size: utf8ByteLength(json),
  });
}

function compareUtf16(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function canonicalStringify(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }

  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }

  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : "null";
  }

  if (typeof value === "string") {
    return JSON.stringify(value);
  }

  if (typeof value !== "object") {
    return "null";
  }

  if (Array.isArray(value)) {
    const items = value.map((item) => canonicalStringify(item));
    return `[${items.join(",")}]`;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort(compareUtf16);
  const parts: string[] = [];

  for (const key of keys) {
    const propValue = record[key];
    if (
      propValue === undefined ||
      typeof propValue === "function" ||
      typeof propValue === "symbol"
    ) {
      continue;
    }
    parts.push(`${JSON.stringify(key)}:${canonicalStringify(propValue)}`);
  }

  return `{${parts.join(",")}}`;
}

export function utf8ByteLength(value: string): number {
  let bytes = 0;

  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }

  return bytes;
}

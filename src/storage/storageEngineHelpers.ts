import type { BackupMetadata } from "../domain/backupFreshness";
import { err, ok, type Result } from "../domain/result";
import { prefixPayloadIssues } from "../domain/snapshot";
import { type SyncWatermark, validateSyncWatermark } from "../domain/syncState";
import { validateIsoTimestamp } from "../domain/temporal";
import type { IsoDate, IsoTimestamp } from "../domain/types";
import { isNonNegativeSafeInteger, isPositiveSafeInteger } from "./indexedDbConnectionManager";
import type { StorageAdapterConfig, StorageError, StorageErrorCode } from "./storageAdapter";
import {
  isPlainObject,
  type PreImportBackupKind,
  type StoredRecordValidationAsyncResult,
} from "./storedRecordValidator";

export const DEFAULT_MAX_JSON_BYTES = 10 * 1024 * 1024;
export const MAX_MIGRATION_RETRIES = 2;

export const SNAPSHOT_KEY_CURRENT = "current";
export const SNAPSHOT_KEY_PRE_IMPORT_BACKUP = "pre_import_backup";
export const SNAPSHOT_KEY_PRE_MIGRATION_BACKUP = "pre_migration_backup";
export const META_KEY_STATE = "state";
export const META_KEY_SYNC_WATERMARK = "sync_watermark";

export const BEST_EFFORT_EXPORT_ERROR_CODES = new Set<StorageErrorCode>([
  "QUOTA_EXCEEDED",
  "STORAGE_UNAVAILABLE",
  "TRANSACTION_ABORTED",
  "DATABASE_VERSION_MISMATCH",
  "UPGRADE_BLOCKED",
  "STORAGE_TIMEOUT",
]);

export interface ValidatedPreImportBackupMeta {
  readonly kind: PreImportBackupKind;
  readonly saved_at: IsoTimestamp;
  readonly original_revision: number;
  readonly original_first_modified_at: IsoTimestamp | null;
  readonly original_last_modified_at: IsoTimestamp | null;
  readonly original_last_exported_at: IsoTimestamp | null;
  readonly original_unexported_change_count: number;
  readonly original_nudge_dismissed_at: IsoTimestamp | null;
  readonly original_nudge_dismissed_change_count: number | null;
}

export function defaultClock(): IsoTimestamp {
  return new Date().toISOString();
}

export function defaultLocalDateClock(): IsoDate {
  const now = new Date();
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function isOptionsObjectOrUndefined(value: unknown): boolean {
  return value === undefined || isPlainObject(value);
}

export function validateBaseStorageConfig<TPayload, TSummary>(
  config: StorageAdapterConfig<TPayload, TSummary>,
  configLabel = "StorageAdapterConfig",
): StorageError | null {
  if (typeof config !== "object" || config === null) {
    return {
      code: "INVALID_INPUT",
      message: `${configLabel} must be a non-null object.`,
    };
  }
  if (typeof config.validatePayload !== "function") {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.validatePayload must be a function.",
    };
  }
  if (config.normalizePayload !== undefined && typeof config.normalizePayload !== "function") {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.normalizePayload must be a function when provided.",
    };
  }
  if (config.migrations !== undefined && !Array.isArray(config.migrations)) {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.migrations must be an array when provided.",
    };
  }
  if (config.summarizePayload !== undefined && typeof config.summarizePayload !== "function") {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.summarizePayload must be a function when provided.",
    };
  }
  if (config.schemaVersion !== undefined && !isPositiveSafeInteger(config.schemaVersion)) {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.schemaVersion must be a positive safe integer.",
    };
  }
  if (config.maxJsonBytes !== undefined && !isPositiveSafeInteger(config.maxJsonBytes)) {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.maxJsonBytes must be a positive safe integer.",
    };
  }
  if (config.clock !== undefined && typeof config.clock !== "function") {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.clock must be a function when provided.",
    };
  }
  if (config.localDateClock !== undefined && typeof config.localDateClock !== "function") {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.localDateClock must be a function when provided.",
    };
  }
  return null;
}

export function cloneMeta(meta: BackupMetadata): BackupMetadata {
  return {
    revision: meta.revision,
    first_modified_at: meta.first_modified_at,
    last_modified_at: meta.last_modified_at,
    last_exported_at: meta.last_exported_at,
    unexported_change_count: meta.unexported_change_count,
    nudge_dismissed_at: meta.nudge_dismissed_at,
    nudge_dismissed_change_count: meta.nudge_dismissed_change_count,
    payload_checksum: meta.payload_checksum,
    ...(meta.base_sync_revision !== undefined
      ? { base_sync_revision: meta.base_sync_revision }
      : {}),
    ...(meta.last_synced_at !== undefined ? { last_synced_at: meta.last_synced_at } : {}),
  };
}

export function preserveOptionalSyncFields(
  meta: BackupMetadata,
): Pick<BackupMetadata, "base_sync_revision" | "last_synced_at"> {
  return {
    ...(meta.base_sync_revision !== undefined
      ? { base_sync_revision: meta.base_sync_revision }
      : {}),
    ...(meta.last_synced_at !== undefined ? { last_synced_at: meta.last_synced_at } : {}),
  };
}

export function cloneSyncWatermark(watermark: SyncWatermark): SyncWatermark {
  return {
    household_id: watermark.household_id,
    household_name: watermark.household_name,
    base_sync_revision: watermark.base_sync_revision,
    synced_local_revision: watermark.synced_local_revision,
    synced_payload_checksum: watermark.synced_payload_checksum,
    last_synced_at: watermark.last_synced_at,
    last_synced_by_uid: watermark.last_synced_by_uid,
    last_synced_by_label: watermark.last_synced_by_label,
  };
}

export function validatePartialSyncWatermark(
  raw: unknown,
): Result<Omit<SyncWatermark, "synced_local_revision" | "synced_payload_checksum">, StorageError> {
  if (!isPlainObject(raw)) {
    return err({
      code: "INVALID_INPUT",
      message: "SyncWatermark must be a non-null plain object.",
    });
  }
  const validated = validateSyncWatermark({
    ...raw,
    synced_local_revision: 0,
    synced_payload_checksum: null,
  });
  if (!validated.ok) {
    return err({
      code: "INVALID_INPUT",
      message: validated.error,
    });
  }
  return ok({
    household_id: validated.value.household_id,
    household_name: validated.value.household_name,
    base_sync_revision: validated.value.base_sync_revision,
    last_synced_at: validated.value.last_synced_at,
    last_synced_by_uid: validated.value.last_synced_by_uid,
    last_synced_by_label: validated.value.last_synced_by_label,
  });
}

export function extractFallbackTimestamp(record: unknown): IsoTimestamp | null {
  if (!isPlainObject(record)) {
    return null;
  }
  if (typeof record.saved_at === "string") {
    const savedAt = validateIsoTimestamp(record.saved_at);
    if (savedAt.ok) {
      return savedAt.value;
    }
  }
  if (isPlainObject(record.envelope) && typeof record.envelope.exported_at === "string") {
    const exportedAt = validateIsoTimestamp(record.envelope.exported_at);
    if (exportedAt.ok) {
      return exportedAt.value;
    }
  }
  return null;
}

function validateNullableIsoTimestamp(value: unknown): Result<IsoTimestamp | null, string> {
  if (value === null) {
    return ok(null);
  }
  if (typeof value !== "string") {
    return err("Expected ISO timestamp string or null.");
  }
  const result = validateIsoTimestamp(value);
  if (!result.ok) {
    return err(result.error.message);
  }
  return ok(result.value);
}

export function validatePreImportBackupMetadata(
  record: unknown,
): Result<ValidatedPreImportBackupMeta, StorageError> {
  const corrupt = (message: string): Result<ValidatedPreImportBackupMeta, StorageError> =>
    err({
      code: "CORRUPT_STORED_DATA",
      message,
      issues: [{ code: "CORRUPT_STORED_DATA", path: "pre_import_backup", message }],
    });

  if (!isPlainObject(record)) {
    return corrupt("Stored pre-import backup record is not a plain object.");
  }

  const kind = record.kind;
  if (kind !== "pre_import_backup" && kind !== "post_restore_redo") {
    return corrupt("Stored pre-import backup record has an invalid kind.");
  }

  if (typeof record.saved_at !== "string") {
    return corrupt("Stored pre-import backup record is missing a valid saved_at timestamp.");
  }
  const savedAt = validateIsoTimestamp(record.saved_at);
  if (!savedAt.ok) {
    return corrupt(`Stored pre-import backup saved_at is invalid: ${savedAt.error.message}`);
  }

  if (!isNonNegativeSafeInteger(record.original_revision)) {
    return corrupt("Stored pre-import backup original_revision must be a non-negative integer.");
  }

  const originalFirst = validateNullableIsoTimestamp(record.original_first_modified_at);
  if (!originalFirst.ok) {
    return corrupt(`Stored pre-import backup original_first_modified_at: ${originalFirst.error}`);
  }

  const originalLast = validateNullableIsoTimestamp(record.original_last_modified_at);
  if (!originalLast.ok) {
    return corrupt(`Stored pre-import backup original_last_modified_at: ${originalLast.error}`);
  }

  const originalExported = validateNullableIsoTimestamp(record.original_last_exported_at);
  if (!originalExported.ok) {
    return corrupt(`Stored pre-import backup original_last_exported_at: ${originalExported.error}`);
  }

  if (!isNonNegativeSafeInteger(record.original_unexported_change_count)) {
    return corrupt(
      "Stored pre-import backup original_unexported_change_count must be a non-negative integer.",
    );
  }

  const originalDismissedAt = validateNullableIsoTimestamp(record.original_nudge_dismissed_at);
  if (!originalDismissedAt.ok) {
    return corrupt(
      `Stored pre-import backup original_nudge_dismissed_at: ${originalDismissedAt.error}`,
    );
  }

  const originalDismissedCount = record.original_nudge_dismissed_change_count;
  if (originalDismissedCount !== null && !isNonNegativeSafeInteger(originalDismissedCount)) {
    return corrupt(
      "Stored pre-import backup original_nudge_dismissed_change_count must be a non-negative integer or null.",
    );
  }

  return ok({
    kind,
    saved_at: savedAt.value,
    original_revision: record.original_revision,
    original_first_modified_at: originalFirst.value,
    original_last_modified_at: originalLast.value,
    original_last_exported_at: originalExported.value,
    original_unexported_change_count: record.original_unexported_change_count,
    original_nudge_dismissed_at: originalDismissedAt.value,
    original_nudge_dismissed_change_count: originalDismissedCount,
  });
}

export function mapNonValidRecordToError<TPayload>(
  validated: Exclude<StoredRecordValidationAsyncResult<TPayload>, { readonly state: "valid" }>,
  notFoundMessage: string,
): StorageError {
  switch (validated.state) {
    case "empty":
      return {
        code: "NOT_FOUND",
        message: notFoundMessage,
      };
    case "corrupt":
      return {
        code: "CORRUPT_STORED_DATA",
        message: validated.message,
        issues: validated.issues,
      };
    case "unsupported_version":
      return {
        code: "UNSUPPORTED_SCHEMA_VERSION",
        message: validated.message,
        issues: validated.issues,
        found_version: validated.found_version,
        supported_version: validated.supported_version,
      };
    case "migration_failed":
      return {
        code: "MIGRATION_FAILED",
        message: validated.message,
        issues: prefixPayloadIssues(validated.issues),
      };
  }
}

import {
  type BackupMetadata,
  canonicalStringify,
  formatRawRecoveryFilename,
  formatSnapshotForExport,
  type PersistenceMode,
  resolveBackupMetadata,
  utf8ByteLength,
} from "../domain/backupFreshness";
import { err, ok, type Result } from "../domain/result";
import {
  type PayloadNormalizer,
  prefixPayloadIssues,
  SCHEMA_VERSION,
  type SnapshotEnvelope,
  type StructuredPayloadValidator,
  validateSnapshotEnvelope,
} from "../domain/snapshot";
import {
  migrateSnapshotEnvelope,
  type SnapshotMigrationRegistry,
} from "../domain/snapshotMigration";
import { type SyncWatermark, validateSyncWatermark } from "../domain/syncState";
import { validateIsoTimestamp } from "../domain/temporal";
import type { IsoDate, IsoTimestamp } from "../domain/types";
import { sha256Hex } from "./checksum";
import type {
  ApplyRemoteSnapshotOptions,
  ApplyRemoteSnapshotResult,
  ClearOptions,
  CommitImportOptions,
  CommitImportResult,
  ExportedBackup,
  ExportOptions,
  ImportPreview,
  LoadSnapshotResult,
  MarkExportedOptions,
  MarkExportedResult,
  PreImportBackupSummary,
  RawExportOptions,
  RawRecoveryExport,
  RestoreBackupResult,
  SaveOptions,
  SavePreImportBackupOptions,
  SaveResult,
  StorageAdapter,
  StorageAdapterConfig,
  StorageChangeListener,
  StorageError,
  UpdateSyncWatermarkOptions,
} from "./storageAdapter";
import {
  isIncomingOlderThanCurrent,
  isPlainObject,
  type PreImportBackupKind,
  readAndValidateStoredRecord,
  runImportValidationPipeline,
  type StoredPreImportBackupRecord,
  type StoredPreMigrationBackupRecord,
  type StoredRecordValidationAsyncResult,
  type StoredRecordValidationOptions,
  type StoredSnapshotRecord,
  safeSerializeRawRecord,
  validateExpectedRevision,
  validateOptionalLocalDate,
  validateOptionalTimestamp,
  validateStoredRecordSync,
} from "./storedRecordValidator";

const DEFAULT_MAX_JSON_BYTES = 10 * 1024 * 1024;
const MAX_CONCURRENT_RETRIES = 2;

const SNAPSHOT_KEY_CURRENT = "current";
const SNAPSHOT_KEY_PRE_IMPORT_BACKUP = "pre_import_backup";
const SNAPSHOT_KEY_PRE_MIGRATION_BACKUP = "pre_migration_backup";
const META_KEY_STATE = "state";
const META_KEY_SYNC_WATERMARK = "sync_watermark";

/**
 * Shared in-memory object-store maps mirroring IndexedDB's `snapshots` and `meta` stores.
 * Optional injection supports multi-version adapter handoff and recovery testing.
 */
export interface InMemoryStorageBackingStore {
  readonly snapshots: Map<string, unknown>;
  readonly meta: Map<string, unknown>;
}

interface ValidatedPreImportBackupMeta {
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

function defaultClock(): IsoTimestamp {
  return new Date().toISOString();
}

function defaultLocalDateClock(): IsoDate {
  const now = new Date();
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function cloneMeta(meta: BackupMetadata): BackupMetadata {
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

function preserveOptionalSyncFields(
  meta: BackupMetadata,
): Pick<BackupMetadata, "base_sync_revision" | "last_synced_at"> {
  return {
    ...(meta.base_sync_revision !== undefined
      ? { base_sync_revision: meta.base_sync_revision }
      : {}),
    ...(meta.last_synced_at !== undefined ? { last_synced_at: meta.last_synced_at } : {}),
  };
}

function cloneSyncWatermark(watermark: SyncWatermark): SyncWatermark {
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

function validatePartialSyncWatermark(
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

function extractFallbackTimestamp(record: unknown): IsoTimestamp | null {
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

function validatePreImportBackupMetadata(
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

function mapNonValidRecordToError<TPayload>(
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

function validateConfig<TPayload, TSummary>(
  config: StorageAdapterConfig<TPayload, TSummary>,
): StorageError | null {
  if (typeof config !== "object" || config === null) {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig must be a non-null object.",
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

function isOptionsObjectOrUndefined(value: unknown): boolean {
  return value === undefined || isPlainObject(value);
}

/**
 * Full-parity volatile in-memory StorageAdapter implementation for tests and
 * graceful degradation when persistent IndexedDB storage is unavailable.
 */
export class InMemoryStorageAdapter<TPayload, TSummary = unknown>
  implements StorageAdapter<TPayload, TSummary>
{
  readonly persistence_mode: PersistenceMode = "volatile";

  private readonly snapshots: Map<string, unknown>;
  private readonly metaStore: Map<string, unknown>;
  private readonly listeners = new Set<StorageChangeListener>();
  private readonly configError: StorageError | null;

  private readonly validatePayloadFn: StructuredPayloadValidator<TPayload>;
  private readonly normalizePayloadFn?: PayloadNormalizer;
  private readonly migrations: SnapshotMigrationRegistry;
  private readonly summarizePayloadFn?: (payload: TPayload) => TSummary;
  private readonly schemaVersion: number;
  private readonly maxJsonBytes: number;
  private readonly clockFn: () => IsoTimestamp;
  private readonly localDateClockFn: () => IsoDate;

  private closed = false;

  constructor(
    config: StorageAdapterConfig<TPayload, TSummary>,
    backingStore?: InMemoryStorageBackingStore,
  ) {
    this.snapshots = backingStore?.snapshots ?? new Map<string, unknown>();
    this.metaStore = backingStore?.meta ?? new Map<string, unknown>();
    this.configError = validateConfig(config);

    const safeConfig =
      typeof config === "object" && config !== null
        ? config
        : ({} as Partial<StorageAdapterConfig<TPayload, TSummary>>);

    this.validatePayloadFn =
      typeof safeConfig.validatePayload === "function"
        ? safeConfig.validatePayload
        : () => err([{ code: "INVALID_TYPE", path: "", message: "Invalid payload validator." }]);
    if (typeof safeConfig.normalizePayload === "function") {
      this.normalizePayloadFn = safeConfig.normalizePayload;
    }
    this.migrations = Array.isArray(safeConfig.migrations) ? safeConfig.migrations : [];
    if (typeof safeConfig.summarizePayload === "function") {
      this.summarizePayloadFn = safeConfig.summarizePayload;
    }
    this.schemaVersion = isPositiveSafeInteger(safeConfig.schemaVersion)
      ? safeConfig.schemaVersion
      : SCHEMA_VERSION;
    this.maxJsonBytes = isPositiveSafeInteger(safeConfig.maxJsonBytes)
      ? safeConfig.maxJsonBytes
      : DEFAULT_MAX_JSON_BYTES;
    this.clockFn = typeof safeConfig.clock === "function" ? safeConfig.clock : defaultClock;
    this.localDateClockFn =
      typeof safeConfig.localDateClock === "function"
        ? safeConfig.localDateClock
        : defaultLocalDateClock;
  }

  private getValidationOptions(): StoredRecordValidationOptions<TPayload> {
    return {
      validatePayload: this.validatePayloadFn,
      migrations: this.migrations,
      schemaVersion: this.schemaVersion,
    };
  }

  private checkReady(): StorageError | null {
    if (this.closed) {
      return {
        code: "STORAGE_UNAVAILABLE",
        message: "Storage adapter has been closed.",
      };
    }
    return this.configError;
  }

  private async runSafe<T>(
    operation: () => Promise<Result<T, StorageError>>,
  ): Promise<Result<T, StorageError>> {
    const preflight = this.checkReady();
    if (preflight !== null) {
      return err(preflight);
    }
    try {
      return await operation();
    } catch (error) {
      const causeName = error instanceof Error ? error.name : undefined;
      const message =
        error instanceof Error ? error.message : "Unexpected storage adapter failure.";
      return err({
        code: "STORAGE_UNAVAILABLE",
        message,
        ...(causeName !== undefined ? { cause_name: causeName } : {}),
      });
    }
  }

  private resolveTimestamp(now?: IsoTimestamp): Result<IsoTimestamp, StorageError> {
    try {
      const result = validateOptionalTimestamp(now, this.clockFn);
      if (!result.ok) {
        return err({ code: "INVALID_INPUT", message: result.error.message });
      }
      return ok(result.value);
    } catch (error) {
      const causeName = error instanceof Error ? error.name : undefined;
      const message =
        error instanceof Error ? error.message : "Failed to resolve ISO timestamp from clock.";
      return err({
        code: "INVALID_INPUT",
        message,
        ...(causeName !== undefined ? { cause_name: causeName } : {}),
      });
    }
  }

  private resolveLocalDate(localDate?: IsoDate): Result<IsoDate, StorageError> {
    try {
      const result = validateOptionalLocalDate(localDate, this.localDateClockFn);
      if (!result.ok) {
        return err({ code: "INVALID_INPUT", message: result.error.message });
      }
      return ok(result.value);
    } catch (error) {
      const causeName = error instanceof Error ? error.name : undefined;
      const message =
        error instanceof Error ? error.message : "Failed to resolve local date from clock.";
      return err({
        code: "INVALID_INPUT",
        message,
        ...(causeName !== undefined ? { cause_name: causeName } : {}),
      });
    }
  }

  private async resolveCurrentMetaWithHealing(): Promise<{
    readonly meta: BackupMetadata;
    readonly healed: boolean;
    readonly hasCurrentSnapshot: boolean;
  }> {
    const rawCurrent = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
    const rawMeta = this.metaStore.get(META_KEY_STATE);
    const hasCurrentSnapshot = rawCurrent !== undefined;
    const preliminary = resolveBackupMetadata({
      rawMeta,
      hasCurrentSnapshot,
      fallbackTimestamp: extractFallbackTimestamp(rawCurrent),
      computedChecksum: null,
    });

    if (!preliminary.healed || !hasCurrentSnapshot) {
      return {
        meta: preliminary.meta,
        healed: preliminary.healed,
        hasCurrentSnapshot,
      };
    }

    const validated = await readAndValidateStoredRecord(rawCurrent, this.getValidationOptions());
    const resolved = resolveBackupMetadata({
      rawMeta,
      hasCurrentSnapshot: validated.state !== "empty",
      fallbackTimestamp:
        validated.state === "valid" ? validated.saved_at : extractFallbackTimestamp(rawCurrent),
      computedChecksum: validated.state === "valid" ? validated.checksum : null,
    });

    return {
      meta: resolved.meta,
      healed: resolved.healed,
      hasCurrentSnapshot: validated.state !== "empty",
    };
  }

  async load(): Promise<Result<LoadSnapshotResult<TPayload>, StorageError>> {
    return this.runSafe<LoadSnapshotResult<TPayload>>(async () => {
      let lastReadRevision = 0;
      let lastLiveRevision = 0;

      for (let attempt = 0; attempt <= MAX_CONCURRENT_RETRIES; attempt += 1) {
        if (this.closed) {
          return err({
            code: "STORAGE_UNAVAILABLE",
            message: "Storage adapter has been closed.",
          });
        }

        const rawCurrent = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
        const rawMeta = this.metaStore.get(META_KEY_STATE);
        const validated = await readAndValidateStoredRecord(
          rawCurrent,
          this.getValidationOptions(),
        );

        const resolved = resolveBackupMetadata({
          rawMeta,
          hasCurrentSnapshot: validated.state !== "empty",
          fallbackTimestamp:
            validated.state === "valid" ? validated.saved_at : extractFallbackTimestamp(rawCurrent),
          computedChecksum: validated.state === "valid" ? validated.checksum : null,
        });

        if (validated.state === "empty") {
          return ok({
            snapshot: null,
            meta: cloneMeta(resolved.meta),
            migrated_from_version: null,
          });
        }

        if (validated.state !== "valid") {
          return err(mapNonValidRecordToError(validated, "No snapshot is currently stored."));
        }

        if (validated.migrated_from_version === null) {
          return ok({
            snapshot: structuredClone(validated.snapshot),
            meta: cloneMeta(resolved.meta),
            migrated_from_version: null,
          });
        }

        const nowResult = this.resolveTimestamp();
        if (!nowResult.ok) {
          return nowResult;
        }
        const now = nowResult.value;

        if (this.closed) {
          return err({
            code: "STORAGE_UNAVAILABLE",
            message: "Storage adapter has been closed.",
          });
        }

        // Optimistic race guard: verify live revision did not advance during async checksum
        const liveCurrent = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
        const liveRawMeta = this.metaStore.get(META_KEY_STATE);
        const liveResolved = resolveBackupMetadata({
          rawMeta: liveRawMeta,
          hasCurrentSnapshot: liveCurrent !== undefined,
          fallbackTimestamp:
            liveCurrent !== undefined ? extractFallbackTimestamp(liveCurrent) : null,
          computedChecksum: validated.checksum,
        });

        lastReadRevision = resolved.meta.revision;
        lastLiveRevision = liveResolved.meta.revision;

        if (liveCurrent === undefined || liveResolved.meta.revision !== resolved.meta.revision) {
          continue;
        }

        const rawEnvelope = isPlainObject(liveCurrent) ? liveCurrent.envelope : liveCurrent;
        const preMigrationBackup: StoredPreMigrationBackupRecord = {
          envelope: structuredClone(rawEnvelope),
          saved_at: now,
          original_revision: liveResolved.meta.revision,
          from_version: validated.migrated_from_version,
        };
        this.snapshots.set(SNAPSHOT_KEY_PRE_MIGRATION_BACKUP, preMigrationBackup);

        const preservedSavedAt = extractFallbackTimestamp(liveCurrent) ?? now;
        const migratedRecord: StoredSnapshotRecord = {
          envelope: structuredClone(validated.snapshot),
          saved_at: preservedSavedAt,
        };
        this.snapshots.set(SNAPSHOT_KEY_CURRENT, migratedRecord);

        const nextRevision = liveResolved.meta.revision + 1;
        const updatedMeta: BackupMetadata = {
          ...liveResolved.meta,
          revision: nextRevision,
          payload_checksum: validated.checksum,
        };
        this.metaStore.set(META_KEY_STATE, updatedMeta);

        return ok({
          snapshot: structuredClone(validated.snapshot),
          meta: cloneMeta(updatedMeta),
          migrated_from_version: validated.migrated_from_version,
        });
      }

      return err({
        code: "REVISION_CONFLICT",
        message: "Concurrent modification prevented completing snapshot migration.",
        expected_revision: lastReadRevision,
        actual_revision: lastLiveRevision,
      });
    });
  }

  async getMetadata(): Promise<Result<BackupMetadata, StorageError>> {
    return this.runSafe(async () => {
      const resolved = await this.resolveCurrentMetaWithHealing();
      return ok(cloneMeta(resolved.meta));
    });
  }

  async save(
    snapshot: SnapshotEnvelope<TPayload>,
    options?: SaveOptions,
  ): Promise<Result<SaveResult, StorageError>> {
    return this.runSafe<SaveResult>(async () => {
      if (!isOptionsObjectOrUndefined(options)) {
        return err({
          code: "INVALID_INPUT",
          message: "SaveOptions must be a plain object when provided.",
        });
      }

      const expectedRevisionResult = validateExpectedRevision(options?.expected_revision);
      if (!expectedRevisionResult.ok) {
        return err(expectedRevisionResult.error);
      }
      const expectedRevision = expectedRevisionResult.value;

      const nowResult = this.resolveTimestamp(options?.now);
      if (!nowResult.ok) {
        return nowResult;
      }
      const now = nowResult.value;

      const envelopeResult = validateSnapshotEnvelope(snapshot, this.schemaVersion);
      if (!envelopeResult.ok) {
        if (envelopeResult.error.code === "UNSUPPORTED_SCHEMA_VERSION") {
          return err({
            code: "UNSUPPORTED_SCHEMA_VERSION",
            message: envelopeResult.error.message,
            issues: envelopeResult.error.issues,
            ...(envelopeResult.error.found_version !== undefined
              ? { found_version: envelopeResult.error.found_version }
              : {}),
            ...(envelopeResult.error.supported_version !== undefined
              ? { supported_version: envelopeResult.error.supported_version }
              : {}),
          });
        }
        return err({
          code: "INVALID_SNAPSHOT",
          message: envelopeResult.error.message,
          issues: envelopeResult.error.issues,
        });
      }

      if (envelopeResult.value.schema_version < this.schemaVersion) {
        const message = `Cannot save snapshot with older schema_version ${envelopeResult.value.schema_version}; adapter requires version ${this.schemaVersion}.`;
        return err({
          code: "INVALID_SNAPSHOT",
          message,
          issues: [
            {
              code: "INVALID_SCHEMA_VERSION",
              path: "schema_version",
              message,
            },
          ],
        });
      }

      const payloadResult = this.validatePayloadFn(envelopeResult.value.payload);
      if (!payloadResult.ok) {
        const prefixed = prefixPayloadIssues(payloadResult.error);
        return err({
          code: "INVALID_SNAPSHOT",
          message: prefixed[0]?.message ?? "Snapshot payload failed validation.",
          issues: prefixed,
        });
      }

      const cleanEnvelope: SnapshotEnvelope<TPayload> = {
        schema_version: envelopeResult.value.schema_version,
        exported_at: envelopeResult.value.exported_at,
        payload: payloadResult.value,
      };

      const serialized = JSON.stringify(cleanEnvelope);
      const byteSize = utf8ByteLength(serialized);
      if (byteSize > this.maxJsonBytes) {
        return err({
          code: "PAYLOAD_TOO_LARGE",
          message: `Snapshot payload size (${byteSize} bytes) exceeds maximum allowed size (${this.maxJsonBytes} bytes).`,
          byte_size: byteSize,
          max_bytes: this.maxJsonBytes,
        });
      }

      const payloadChecksum = await sha256Hex(canonicalStringify(cleanEnvelope.payload));

      if (this.closed) {
        return err({
          code: "STORAGE_UNAVAILABLE",
          message: "Storage adapter has been closed.",
        });
      }

      // Atomic synchronous state transition
      const existing = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
      const existingBackup = this.snapshots.get(SNAPSHOT_KEY_PRE_IMPORT_BACKUP);
      const rawMeta = this.metaStore.get(META_KEY_STATE);

      const resolved = resolveBackupMetadata({
        rawMeta,
        hasCurrentSnapshot: existing !== undefined,
        fallbackTimestamp: extractFallbackTimestamp(existing),
        computedChecksum: null,
      });

      if (expectedRevision !== undefined && resolved.meta.revision !== expectedRevision) {
        return err({
          code: "REVISION_CONFLICT",
          message: `Expected revision ${expectedRevision}, but current revision is ${resolved.meta.revision}.`,
          expected_revision: expectedRevision,
          actual_revision: resolved.meta.revision,
        });
      }

      if (
        isPlainObject(existing) &&
        isPlainObject(existing.envelope) &&
        typeof existing.envelope.schema_version === "number" &&
        Number.isSafeInteger(existing.envelope.schema_version) &&
        existing.envelope.schema_version > this.schemaVersion
      ) {
        const foundVersion = existing.envelope.schema_version;
        return err({
          code: "UNSUPPORTED_SCHEMA_VERSION",
          message: `Cannot overwrite stored snapshot with newer schema_version ${foundVersion} using adapter supporting version ${this.schemaVersion}.`,
          found_version: foundVersion,
          supported_version: this.schemaVersion,
        });
      }

      if (
        isPlainObject(existing) &&
        isPlainObject(existing.envelope) &&
        existing.envelope.schema_version === cleanEnvelope.schema_version &&
        !resolved.healed &&
        payloadChecksum === resolved.meta.payload_checksum
      ) {
        return ok({
          revision: resolved.meta.revision,
          meta: cloneMeta(resolved.meta),
          changed: false,
        });
      }

      const nextRecord: StoredSnapshotRecord = {
        envelope: structuredClone(cleanEnvelope),
        saved_at: now,
      };
      this.snapshots.set(SNAPSHOT_KEY_CURRENT, nextRecord);

      if (isPlainObject(existingBackup) && existingBackup.kind === "post_restore_redo") {
        this.snapshots.delete(SNAPSHOT_KEY_PRE_IMPORT_BACKUP);
      }

      const nextRevision = resolved.meta.revision + 1;
      const updatedMeta: BackupMetadata = {
        revision: nextRevision,
        first_modified_at:
          resolved.meta.unexported_change_count === 0
            ? now
            : (resolved.meta.first_modified_at ?? now),
        last_modified_at: now,
        last_exported_at: resolved.meta.last_exported_at,
        unexported_change_count: resolved.meta.unexported_change_count + 1,
        nudge_dismissed_at: resolved.meta.nudge_dismissed_at,
        nudge_dismissed_change_count: resolved.meta.nudge_dismissed_change_count,
        payload_checksum: payloadChecksum,
        ...preserveOptionalSyncFields(resolved.meta),
      };
      this.metaStore.set(META_KEY_STATE, updatedMeta);

      return ok({
        revision: nextRevision,
        meta: cloneMeta(updatedMeta),
        changed: true,
      });
    });
  }

  async clear(options?: ClearOptions): Promise<Result<void, StorageError>> {
    return this.runSafe<void>(async () => {
      if (!isOptionsObjectOrUndefined(options)) {
        return err({
          code: "INVALID_INPUT",
          message: "ClearOptions must be a plain object when provided.",
        });
      }

      const expectedRevisionResult = validateExpectedRevision(options?.expected_revision);
      if (!expectedRevisionResult.ok) {
        return err(expectedRevisionResult.error);
      }
      const expectedRevision = expectedRevisionResult.value;

      const rawCurrent = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
      const rawMeta = this.metaStore.get(META_KEY_STATE);
      const resolved = resolveBackupMetadata({
        rawMeta,
        hasCurrentSnapshot: rawCurrent !== undefined,
        fallbackTimestamp: extractFallbackTimestamp(rawCurrent),
        computedChecksum: null,
      });

      if (expectedRevision !== undefined && resolved.meta.revision !== expectedRevision) {
        return err({
          code: "REVISION_CONFLICT",
          message: `Expected revision ${expectedRevision}, but current revision is ${resolved.meta.revision}.`,
          expected_revision: expectedRevision,
          actual_revision: resolved.meta.revision,
        });
      }

      this.snapshots.delete(SNAPSHOT_KEY_CURRENT);
      this.snapshots.delete(SNAPSHOT_KEY_PRE_IMPORT_BACKUP);
      this.snapshots.delete(SNAPSHOT_KEY_PRE_MIGRATION_BACKUP);
      this.metaStore.delete(META_KEY_SYNC_WATERMARK);

      const clearedMeta: BackupMetadata = {
        revision: resolved.meta.revision + 1,
        first_modified_at: null,
        last_modified_at: null,
        last_exported_at: null,
        unexported_change_count: 0,
        nudge_dismissed_at: null,
        nudge_dismissed_change_count: null,
        payload_checksum: null,
      };
      this.metaStore.set(META_KEY_STATE, clearedMeta);

      return ok(undefined);
    });
  }

  async dismissBackupNudge(now?: IsoTimestamp): Promise<Result<BackupMetadata, StorageError>> {
    return this.runSafe(async () => {
      const nowResult = this.resolveTimestamp(now);
      if (!nowResult.ok) {
        return nowResult;
      }
      const validatedNow = nowResult.value;

      const initialCurrent = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
      const resolved = await this.resolveCurrentMetaWithHealing();

      if (this.closed) {
        return err({
          code: "STORAGE_UNAVAILABLE",
          message: "Storage adapter has been closed.",
        });
      }

      const liveCurrent = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
      const liveRawMeta = this.metaStore.get(META_KEY_STATE);
      const liveMeta = resolveBackupMetadata({
        rawMeta: liveRawMeta,
        hasCurrentSnapshot: liveCurrent !== undefined,
        fallbackTimestamp: liveCurrent !== undefined ? extractFallbackTimestamp(liveCurrent) : null,
        computedChecksum:
          liveCurrent !== undefined && liveCurrent === initialCurrent
            ? resolved.meta.payload_checksum
            : null,
      }).meta;

      if (liveMeta.last_modified_at === null || liveMeta.unexported_change_count === 0) {
        return ok(cloneMeta(liveMeta));
      }

      const updatedMeta: BackupMetadata = {
        ...liveMeta,
        nudge_dismissed_at: validatedNow,
        nudge_dismissed_change_count: liveMeta.unexported_change_count,
      };
      this.metaStore.set(META_KEY_STATE, updatedMeta);

      return ok(cloneMeta(updatedMeta));
    });
  }

  async exportJson(options?: ExportOptions): Promise<Result<ExportedBackup, StorageError>> {
    return this.runSafe<ExportedBackup>(async () => {
      if (!isOptionsObjectOrUndefined(options)) {
        return err({
          code: "INVALID_INPUT",
          message: "ExportOptions must be a plain object when provided.",
        });
      }

      if (options?.record_export !== undefined && typeof options.record_export !== "boolean") {
        return err({
          code: "INVALID_INPUT",
          message: "ExportOptions.record_export must be a boolean when provided.",
        });
      }

      const nowResult = this.resolveTimestamp(options?.now);
      if (!nowResult.ok) {
        return nowResult;
      }
      const now = nowResult.value;

      const localDateResult = this.resolveLocalDate(options?.local_date);
      if (!localDateResult.ok) {
        return localDateResult;
      }
      const localDate = localDateResult.value;

      const rawCurrent = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
      const rawMeta = this.metaStore.get(META_KEY_STATE);
      const validated = await readAndValidateStoredRecord(rawCurrent, this.getValidationOptions());

      if (validated.state !== "valid") {
        return err(
          mapNonValidRecordToError(validated, "No snapshot is currently stored to export."),
        );
      }

      const readMeta = resolveBackupMetadata({
        rawMeta,
        hasCurrentSnapshot: true,
        fallbackTimestamp: validated.saved_at,
        computedChecksum: validated.checksum,
      }).meta;

      const formatted = formatSnapshotForExport(
        {
          schema_version: validated.snapshot.schema_version,
          exported_at: now,
          payload: validated.snapshot.payload,
        },
        localDate,
      );
      if (!formatted.ok) {
        return err({
          code: "INVALID_INPUT",
          message: formatted.error.message,
        });
      }

      if (options?.record_export === false) {
        return ok({
          json: formatted.value.json,
          filename: formatted.value.filename,
          exported_at: formatted.value.exported_at,
          revision: readMeta.revision,
          byte_size: formatted.value.byte_size,
          meta: cloneMeta(readMeta),
          metadata_updated: false,
        });
      }

      if (this.closed) {
        return ok({
          json: formatted.value.json,
          filename: formatted.value.filename,
          exported_at: formatted.value.exported_at,
          revision: readMeta.revision,
          byte_size: formatted.value.byte_size,
          meta: cloneMeta(readMeta),
          metadata_updated: false,
        });
      }

      const liveCurrent = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
      const liveRawMeta = this.metaStore.get(META_KEY_STATE);
      const liveMeta = resolveBackupMetadata({
        rawMeta: liveRawMeta,
        hasCurrentSnapshot: liveCurrent !== undefined,
        fallbackTimestamp: liveCurrent !== undefined ? extractFallbackTimestamp(liveCurrent) : null,
        computedChecksum: liveCurrent !== undefined ? validated.checksum : null,
      }).meta;

      if (liveCurrent === undefined || liveMeta.revision !== readMeta.revision) {
        return ok({
          json: formatted.value.json,
          filename: formatted.value.filename,
          exported_at: formatted.value.exported_at,
          revision: readMeta.revision,
          byte_size: formatted.value.byte_size,
          meta: cloneMeta(liveMeta),
          metadata_updated: false,
        });
      }

      const updatedMeta: BackupMetadata = {
        ...liveMeta,
        first_modified_at: null,
        last_exported_at: now,
        unexported_change_count: 0,
        nudge_dismissed_at: null,
        nudge_dismissed_change_count: null,
        payload_checksum: liveMeta.payload_checksum ?? validated.checksum,
      };
      this.metaStore.set(META_KEY_STATE, updatedMeta);

      return ok({
        json: formatted.value.json,
        filename: formatted.value.filename,
        exported_at: formatted.value.exported_at,
        revision: readMeta.revision,
        byte_size: formatted.value.byte_size,
        meta: cloneMeta(updatedMeta),
        metadata_updated: true,
      });
    });
  }

  async markExported(
    options?: MarkExportedOptions,
  ): Promise<Result<MarkExportedResult, StorageError>> {
    return this.runSafe<MarkExportedResult>(async () => {
      if (!isOptionsObjectOrUndefined(options)) {
        return err({
          code: "INVALID_INPUT",
          message: "MarkExportedOptions must be a plain object when provided.",
        });
      }

      const expectedRevisionResult = validateExpectedRevision(options?.expected_revision);
      if (!expectedRevisionResult.ok) {
        return err(expectedRevisionResult.error);
      }
      const expectedRevision = expectedRevisionResult.value;

      const nowResult = this.resolveTimestamp(options?.now);
      if (!nowResult.ok) {
        return nowResult;
      }
      const now = nowResult.value;

      const initialCurrent = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
      if (initialCurrent === undefined) {
        return err({
          code: "NOT_FOUND",
          message: "No snapshot is currently stored to mark as exported.",
        });
      }

      const resolved = await this.resolveCurrentMetaWithHealing();

      if (this.closed) {
        return err({
          code: "STORAGE_UNAVAILABLE",
          message: "Storage adapter has been closed.",
        });
      }

      const liveCurrent = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
      if (liveCurrent === undefined) {
        return err({
          code: "NOT_FOUND",
          message: "No snapshot is currently stored to mark as exported.",
        });
      }

      const liveRawMeta = this.metaStore.get(META_KEY_STATE);
      const liveMeta = resolveBackupMetadata({
        rawMeta: liveRawMeta,
        hasCurrentSnapshot: true,
        fallbackTimestamp: extractFallbackTimestamp(liveCurrent),
        computedChecksum: liveCurrent === initialCurrent ? resolved.meta.payload_checksum : null,
      }).meta;

      if (expectedRevision !== undefined && liveMeta.revision !== expectedRevision) {
        return ok({
          meta: cloneMeta(liveMeta),
          metadata_updated: false,
        });
      }

      const updatedMeta: BackupMetadata = {
        ...liveMeta,
        first_modified_at: null,
        last_exported_at: now,
        unexported_change_count: 0,
        nudge_dismissed_at: null,
        nudge_dismissed_change_count: null,
      };
      this.metaStore.set(META_KEY_STATE, updatedMeta);

      return ok({
        meta: cloneMeta(updatedMeta),
        metadata_updated: true,
      });
    });
  }

  async exportRawStoredJson(
    options?: RawExportOptions,
  ): Promise<Result<RawRecoveryExport, StorageError>> {
    return this.runSafe<RawRecoveryExport>(async () => {
      if (!isOptionsObjectOrUndefined(options)) {
        return err({
          code: "INVALID_INPUT",
          message: "RawExportOptions must be a plain object when provided.",
        });
      }

      const localDateResult = this.resolveLocalDate(options?.local_date);
      if (!localDateResult.ok) {
        return localDateResult;
      }
      const localDate = localDateResult.value;

      if (!this.snapshots.has(SNAPSHOT_KEY_CURRENT)) {
        return err({
          code: "NOT_FOUND",
          message: "No snapshot record is currently stored.",
        });
      }

      const rawRecord = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
      const json = safeSerializeRawRecord(rawRecord);
      const filenameResult = formatRawRecoveryFilename(localDate);
      if (!filenameResult.ok) {
        return err({
          code: "INVALID_INPUT",
          message: filenameResult.error.message,
        });
      }

      return ok({
        json,
        filename: filenameResult.value,
        byte_size: utf8ByteLength(json),
      });
    });
  }

  async previewImport(rawJson: string): Promise<Result<ImportPreview<TSummary>, StorageError>> {
    return this.runSafe(async () => {
      if (typeof rawJson !== "string") {
        return err({
          code: "INVALID_INPUT",
          message: "rawJson must be a string.",
        });
      }

      const pipelineResult = await runImportValidationPipeline(rawJson, {
        ...this.getValidationOptions(),
        ...(this.normalizePayloadFn !== undefined
          ? { normalizePayload: this.normalizePayloadFn }
          : {}),
        maxJsonBytes: this.maxJsonBytes,
      });

      if (!pipelineResult.ok) {
        return err(pipelineResult.error);
      }

      const validatedImport = pipelineResult.value;
      const incomingSummary =
        this.summarizePayloadFn !== undefined
          ? this.summarizePayloadFn(structuredClone(validatedImport.snapshot.payload))
          : null;

      const rawCurrent = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
      const rawMeta = this.metaStore.get(META_KEY_STATE);
      const currentValidated = await readAndValidateStoredRecord(
        rawCurrent,
        this.getValidationOptions(),
      );

      const hasExistingData = currentValidated.state !== "empty";
      const currentMeta = resolveBackupMetadata({
        rawMeta,
        hasCurrentSnapshot: hasExistingData,
        fallbackTimestamp:
          currentValidated.state === "valid"
            ? currentValidated.saved_at
            : extractFallbackTimestamp(rawCurrent),
        computedChecksum: currentValidated.state === "valid" ? currentValidated.checksum : null,
      }).meta;

      const currentSchemaVersion =
        currentValidated.state === "valid"
          ? (currentValidated.migrated_from_version ?? currentValidated.snapshot.schema_version)
          : currentValidated.state === "unsupported_version"
            ? currentValidated.found_version
            : null;

      const currentSnapshotExportedAt =
        currentValidated.state === "valid" ? currentValidated.snapshot.exported_at : null;

      const currentSummary =
        currentValidated.state === "valid" && this.summarizePayloadFn !== undefined
          ? this.summarizePayloadFn(structuredClone(currentValidated.snapshot.payload))
          : null;

      const isIdenticalToCurrent =
        currentValidated.state === "valid" &&
        currentValidated.checksum === validatedImport.checksum;

      const isIncomingOlder = isIncomingOlderThanCurrent({
        current_state: currentValidated.state,
        is_identical_to_current: isIdenticalToCurrent,
        incoming_exported_at: validatedImport.snapshot.exported_at,
        current_unexported_change_count: currentMeta.unexported_change_count,
        current_last_exported_at: currentMeta.last_exported_at,
        current_snapshot_exported_at: currentSnapshotExportedAt,
        current_last_modified_at: currentMeta.last_modified_at,
      });

      return ok({
        incoming_schema_version: validatedImport.incoming_schema_version,
        migrated_from_version: validatedImport.migrated_from_version,
        incoming_exported_at: validatedImport.snapshot.exported_at,
        incoming_summary: incomingSummary,
        incoming_checksum: validatedImport.checksum,
        normalized_defaults_applied: validatedImport.normalized_defaults_applied,
        current_state: currentValidated.state,
        current_schema_version: currentSchemaVersion,
        current_revision: currentMeta.revision,
        current_last_modified_at: currentMeta.last_modified_at,
        current_snapshot_exported_at: currentSnapshotExportedAt,
        current_last_exported_at: currentMeta.last_exported_at,
        current_unexported_change_count: currentMeta.unexported_change_count,
        current_summary: currentSummary,
        has_existing_data: hasExistingData,
        is_identical_to_current: isIdenticalToCurrent,
        is_incoming_older_than_current: isIncomingOlder,
        will_create_pre_import_backup: currentValidated.state === "valid",
      });
    });
  }

  async commitImport(
    rawJson: string,
    options?: CommitImportOptions,
  ): Promise<Result<CommitImportResult<TPayload>, StorageError>> {
    return this.runSafe<CommitImportResult<TPayload>>(async () => {
      if (typeof rawJson !== "string") {
        return err({
          code: "INVALID_INPUT",
          message: "rawJson must be a string.",
        });
      }

      if (!isOptionsObjectOrUndefined(options)) {
        return err({
          code: "INVALID_INPUT",
          message: "CommitImportOptions must be a plain object when provided.",
        });
      }

      if (
        options?.skip_pre_import_backup !== undefined &&
        typeof options.skip_pre_import_backup !== "boolean"
      ) {
        return err({
          code: "INVALID_INPUT",
          message: "CommitImportOptions.skip_pre_import_backup must be a boolean when provided.",
        });
      }

      const expectedRevisionResult = validateExpectedRevision(options?.expected_revision);
      if (!expectedRevisionResult.ok) {
        return err(expectedRevisionResult.error);
      }
      const expectedRevision = expectedRevisionResult.value;

      const nowResult = this.resolveTimestamp(options?.now);
      if (!nowResult.ok) {
        return nowResult;
      }
      const now = nowResult.value;

      const pipelineResult = await runImportValidationPipeline(rawJson, {
        ...this.getValidationOptions(),
        ...(this.normalizePayloadFn !== undefined
          ? { normalizePayload: this.normalizePayloadFn }
          : {}),
        maxJsonBytes: this.maxJsonBytes,
      });

      if (!pipelineResult.ok) {
        return err(pipelineResult.error);
      }
      const validatedImport = pipelineResult.value;

      if (this.closed) {
        return err({
          code: "STORAGE_UNAVAILABLE",
          message: "Storage adapter has been closed.",
        });
      }

      // Atomic synchronous state transition
      const existing = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
      const rawMeta = this.metaStore.get(META_KEY_STATE);
      const existingValidated = validateStoredRecordSync(existing, this.getValidationOptions());

      const currentMeta = resolveBackupMetadata({
        rawMeta,
        hasCurrentSnapshot: existingValidated.state !== "empty",
        fallbackTimestamp:
          existingValidated.state === "valid"
            ? existingValidated.saved_at
            : extractFallbackTimestamp(existing),
        computedChecksum: null,
      }).meta;

      if (expectedRevision !== undefined && currentMeta.revision !== expectedRevision) {
        return err({
          code: "REVISION_CONFLICT",
          message: `Expected revision ${expectedRevision}, but current revision is ${currentMeta.revision}.`,
          expected_revision: expectedRevision,
          actual_revision: currentMeta.revision,
        });
      }

      if (existingValidated.state === "unsupported_version") {
        return err({
          code: "UNSUPPORTED_SCHEMA_VERSION",
          message: existingValidated.message,
          issues: existingValidated.issues,
          found_version: existingValidated.found_version,
          supported_version: existingValidated.supported_version,
        });
      }

      let preImportBackupSaved = false;
      if (existingValidated.state === "valid" && options?.skip_pre_import_backup !== true) {
        const existingEnvelope = isPlainObject(existing)
          ? existing.envelope
          : existingValidated.snapshot;
        const backupRecord: StoredPreImportBackupRecord = {
          envelope: structuredClone(existingEnvelope),
          saved_at: now,
          kind: "pre_import_backup",
          original_revision: currentMeta.revision,
          original_first_modified_at: currentMeta.first_modified_at,
          original_last_modified_at: currentMeta.last_modified_at,
          original_last_exported_at: currentMeta.last_exported_at,
          original_unexported_change_count: currentMeta.unexported_change_count,
          original_nudge_dismissed_at: currentMeta.nudge_dismissed_at,
          original_nudge_dismissed_change_count: currentMeta.nudge_dismissed_change_count,
        };
        this.snapshots.set(SNAPSHOT_KEY_PRE_IMPORT_BACKUP, backupRecord);
        preImportBackupSaved = true;
      }

      const nextRecord: StoredSnapshotRecord = {
        envelope: structuredClone(validatedImport.snapshot),
        saved_at: now,
      };
      this.snapshots.set(SNAPSHOT_KEY_CURRENT, nextRecord);

      const nextRevision = currentMeta.revision + 1;
      const updatedMeta: BackupMetadata = {
        revision: nextRevision,
        first_modified_at: null,
        last_modified_at: now,
        last_exported_at: null,
        unexported_change_count: 0,
        nudge_dismissed_at: null,
        nudge_dismissed_change_count: null,
        payload_checksum: validatedImport.checksum,
        ...preserveOptionalSyncFields(currentMeta),
      };
      this.metaStore.set(META_KEY_STATE, updatedMeta);

      return ok({
        snapshot: structuredClone(validatedImport.snapshot),
        meta: cloneMeta(updatedMeta),
        migrated_from_version: validatedImport.migrated_from_version,
        normalized_defaults_applied: validatedImport.normalized_defaults_applied,
        pre_import_backup_saved: preImportBackupSaved,
      });
    });
  }

  async importJson(rawJson: string): Promise<Result<SnapshotEnvelope<TPayload>, StorageError>> {
    const committed = await this.commitImport(rawJson);
    if (!committed.ok) {
      return committed;
    }
    return ok(committed.value.snapshot);
  }

  async getPreImportBackupSummary(): Promise<
    Result<PreImportBackupSummary<TSummary> | null, StorageError>
  > {
    return this.runSafe<PreImportBackupSummary<TSummary> | null>(async () => {
      const rawBackup = this.snapshots.get(SNAPSHOT_KEY_PRE_IMPORT_BACKUP);
      const validated = await readAndValidateStoredRecord(rawBackup, this.getValidationOptions());

      if (validated.state === "empty") {
        return ok(null);
      }

      if (validated.state !== "valid") {
        return err(
          mapNonValidRecordToError(validated, "No pre-import backup is currently stored."),
        );
      }

      const backupMetaResult = validatePreImportBackupMetadata(rawBackup);
      if (!backupMetaResult.ok) {
        return backupMetaResult;
      }
      const backupMeta = backupMetaResult.value;

      const summary =
        this.summarizePayloadFn !== undefined
          ? this.summarizePayloadFn(structuredClone(validated.snapshot.payload))
          : null;

      return ok({
        kind: backupMeta.kind,
        saved_at: backupMeta.saved_at,
        original_revision: backupMeta.original_revision,
        original_exported_at: validated.snapshot.exported_at,
        original_last_modified_at: backupMeta.original_last_modified_at,
        original_unexported_change_count: backupMeta.original_unexported_change_count,
        summary,
      });
    });
  }

  async restorePreImportBackup(
    options?: SaveOptions,
  ): Promise<Result<RestoreBackupResult<TPayload>, StorageError>> {
    return this.runSafe<RestoreBackupResult<TPayload>>(async () => {
      if (!isOptionsObjectOrUndefined(options)) {
        return err({
          code: "INVALID_INPUT",
          message: "SaveOptions must be a plain object when provided.",
        });
      }

      const expectedRevisionResult = validateExpectedRevision(options?.expected_revision);
      if (!expectedRevisionResult.ok) {
        return err(expectedRevisionResult.error);
      }
      const expectedRevision = expectedRevisionResult.value;

      const nowResult = this.resolveTimestamp(options?.now);
      if (!nowResult.ok) {
        return nowResult;
      }
      const now = nowResult.value;

      for (let attempt = 0; attempt <= MAX_CONCURRENT_RETRIES; attempt += 1) {
        if (this.closed) {
          return err({
            code: "STORAGE_UNAVAILABLE",
            message: "Storage adapter has been closed.",
          });
        }

        const rawBackup = this.snapshots.get(SNAPSHOT_KEY_PRE_IMPORT_BACKUP);
        const validatedBackup = await readAndValidateStoredRecord(
          rawBackup,
          this.getValidationOptions(),
        );

        if (validatedBackup.state !== "valid") {
          return err(
            mapNonValidRecordToError(
              validatedBackup,
              "No pre-import backup is available to restore.",
            ),
          );
        }

        const backupMetaResult = validatePreImportBackupMetadata(rawBackup);
        if (!backupMetaResult.ok) {
          return backupMetaResult;
        }
        const backupMeta = backupMetaResult.value;

        if (this.closed) {
          return err({
            code: "STORAGE_UNAVAILABLE",
            message: "Storage adapter has been closed.",
          });
        }

        // Verify backup slot did not change concurrently during async checksum
        const liveRawBackup = this.snapshots.get(SNAPSHOT_KEY_PRE_IMPORT_BACKUP);
        if (liveRawBackup === undefined) {
          return err({
            code: "NOT_FOUND",
            message: "No pre-import backup is available to restore.",
          });
        }
        const liveBackupMeta = validatePreImportBackupMetadata(liveRawBackup);
        if (
          !liveBackupMeta.ok ||
          liveBackupMeta.value.saved_at !== backupMeta.saved_at ||
          liveBackupMeta.value.original_revision !== backupMeta.original_revision
        ) {
          continue;
        }

        const existingCurrent = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
        const rawMeta = this.metaStore.get(META_KEY_STATE);
        const existingValidated = validateStoredRecordSync(
          existingCurrent,
          this.getValidationOptions(),
        );

        const currentMeta = resolveBackupMetadata({
          rawMeta,
          hasCurrentSnapshot: existingValidated.state !== "empty",
          fallbackTimestamp:
            existingValidated.state === "valid"
              ? existingValidated.saved_at
              : extractFallbackTimestamp(existingCurrent),
          computedChecksum: null,
        }).meta;

        if (expectedRevision !== undefined && currentMeta.revision !== expectedRevision) {
          return err({
            code: "REVISION_CONFLICT",
            message: `Expected revision ${expectedRevision}, but current revision is ${currentMeta.revision}.`,
            expected_revision: expectedRevision,
            actual_revision: currentMeta.revision,
          });
        }

        if (existingValidated.state === "unsupported_version") {
          return err({
            code: "UNSUPPORTED_SCHEMA_VERSION",
            message: existingValidated.message,
            issues: existingValidated.issues,
            found_version: existingValidated.found_version,
            supported_version: existingValidated.supported_version,
          });
        }

        let swappedBackupKind: PreImportBackupKind | null = null;
        if (existingValidated.state === "valid") {
          const toggledKind: PreImportBackupKind =
            backupMeta.kind === "pre_import_backup" ? "post_restore_redo" : "pre_import_backup";
          const currentEnvelope = isPlainObject(existingCurrent)
            ? existingCurrent.envelope
            : existingValidated.snapshot;
          const swappedRecord: StoredPreImportBackupRecord = {
            envelope: structuredClone(currentEnvelope),
            saved_at: now,
            kind: toggledKind,
            original_revision: currentMeta.revision,
            original_first_modified_at: currentMeta.first_modified_at,
            original_last_modified_at: currentMeta.last_modified_at,
            original_last_exported_at: currentMeta.last_exported_at,
            original_unexported_change_count: currentMeta.unexported_change_count,
            original_nudge_dismissed_at: currentMeta.nudge_dismissed_at,
            original_nudge_dismissed_change_count: currentMeta.nudge_dismissed_change_count,
          };
          this.snapshots.set(SNAPSHOT_KEY_PRE_IMPORT_BACKUP, swappedRecord);
          swappedBackupKind = toggledKind;
        } else {
          this.snapshots.delete(SNAPSHOT_KEY_PRE_IMPORT_BACKUP);
        }

        const restoredRecord: StoredSnapshotRecord = {
          envelope: structuredClone(validatedBackup.snapshot),
          saved_at: backupMeta.original_last_modified_at ?? now,
        };
        this.snapshots.set(SNAPSHOT_KEY_CURRENT, restoredRecord);

        const nextRevision = currentMeta.revision + 1;
        const updatedMeta: BackupMetadata = {
          revision: nextRevision,
          first_modified_at: backupMeta.original_first_modified_at,
          last_modified_at: backupMeta.original_last_modified_at,
          last_exported_at: backupMeta.original_last_exported_at,
          unexported_change_count: backupMeta.original_unexported_change_count,
          nudge_dismissed_at: backupMeta.original_nudge_dismissed_at,
          nudge_dismissed_change_count: backupMeta.original_nudge_dismissed_change_count,
          payload_checksum: validatedBackup.checksum,
          ...preserveOptionalSyncFields(currentMeta),
        };
        this.metaStore.set(META_KEY_STATE, updatedMeta);

        return ok({
          snapshot: structuredClone(validatedBackup.snapshot),
          meta: cloneMeta(updatedMeta),
          migrated_from_version: validatedBackup.migrated_from_version,
          restored_from_kind: backupMeta.kind,
          swapped_backup_kind: swappedBackupKind,
        });
      }

      return err({
        code: "REVISION_CONFLICT",
        message: "Concurrent modification prevented restoring the pre-import backup.",
      });
    });
  }

  async clearPreImportBackup(): Promise<Result<void, StorageError>> {
    return this.runSafe(async () => {
      this.snapshots.delete(SNAPSHOT_KEY_PRE_IMPORT_BACKUP);
      return ok(undefined);
    });
  }

  private validateIncomingSnapshot(
    snapshot: SnapshotEnvelope<TPayload>,
  ): Result<SnapshotEnvelope<TPayload>, StorageError> {
    const envelopeResult = validateSnapshotEnvelope(snapshot, this.schemaVersion);
    if (!envelopeResult.ok) {
      if (envelopeResult.error.code === "UNSUPPORTED_SCHEMA_VERSION") {
        return err({
          code: "UNSUPPORTED_SCHEMA_VERSION",
          message: envelopeResult.error.message,
          issues: envelopeResult.error.issues,
          ...(envelopeResult.error.found_version !== undefined
            ? { found_version: envelopeResult.error.found_version }
            : {}),
          ...(envelopeResult.error.supported_version !== undefined
            ? { supported_version: envelopeResult.error.supported_version }
            : {}),
        });
      }
      return err({
        code: "INVALID_SNAPSHOT",
        message: envelopeResult.error.message,
        issues: envelopeResult.error.issues,
      });
    }

    const migrationResult = migrateSnapshotEnvelope(
      envelopeResult.value,
      this.migrations,
      this.schemaVersion,
    );
    if (!migrationResult.ok) {
      if (migrationResult.error.code === "UNSUPPORTED_SCHEMA_VERSION") {
        return err({
          code: "UNSUPPORTED_SCHEMA_VERSION",
          message: migrationResult.error.message,
          issues: migrationResult.error.issues,
          ...(migrationResult.error.found_version !== undefined
            ? { found_version: migrationResult.error.found_version }
            : {}),
          ...(migrationResult.error.supported_version !== undefined
            ? { supported_version: migrationResult.error.supported_version }
            : {}),
        });
      }
      return err({
        code: "MIGRATION_FAILED",
        message: migrationResult.error.message,
        issues: prefixPayloadIssues(migrationResult.error.issues),
      });
    }

    const payloadResult = this.validatePayloadFn(migrationResult.value.envelope.payload);
    if (!payloadResult.ok) {
      const prefixed = prefixPayloadIssues(payloadResult.error);
      return err({
        code: "INVALID_SNAPSHOT",
        message: prefixed[0]?.message ?? "Snapshot payload failed validation.",
        issues: prefixed,
      });
    }

    const cleanEnvelope: SnapshotEnvelope<TPayload> = {
      schema_version: migrationResult.value.envelope.schema_version,
      exported_at: migrationResult.value.envelope.exported_at,
      payload: payloadResult.value,
    };

    const serialized = JSON.stringify(cleanEnvelope);
    const byteSize = utf8ByteLength(serialized);
    if (byteSize > this.maxJsonBytes) {
      return err({
        code: "PAYLOAD_TOO_LARGE",
        message: `Snapshot payload size (${byteSize} bytes) exceeds maximum allowed size (${this.maxJsonBytes} bytes).`,
        byte_size: byteSize,
        max_bytes: this.maxJsonBytes,
      });
    }

    return ok(cleanEnvelope);
  }

  async getSyncWatermark(): Promise<Result<SyncWatermark | null, StorageError>> {
    return this.runSafe<SyncWatermark | null>(async () => {
      const rawWatermark = this.metaStore.get(META_KEY_SYNC_WATERMARK);
      if (rawWatermark === undefined || rawWatermark === null) {
        return ok(null);
      }

      const validated = validateSyncWatermark(rawWatermark);
      if (!validated.ok) {
        // Self-heal corrupt or malformed watermark records to null without harming household data
        return ok(null);
      }

      return ok(cloneSyncWatermark(validated.value));
    });
  }

  async applyRemoteSnapshot(
    snapshot: SnapshotEnvelope<TPayload>,
    watermark: Omit<SyncWatermark, "synced_local_revision" | "synced_payload_checksum">,
    options?: ApplyRemoteSnapshotOptions,
  ): Promise<Result<ApplyRemoteSnapshotResult<TPayload>, StorageError>> {
    return this.runSafe<ApplyRemoteSnapshotResult<TPayload>>(async () => {
      if (!isOptionsObjectOrUndefined(options)) {
        return err({
          code: "INVALID_INPUT",
          message: "ApplyRemoteSnapshotOptions must be a plain object when provided.",
        });
      }

      if (
        options?.save_pre_import_backup !== undefined &&
        typeof options.save_pre_import_backup !== "boolean"
      ) {
        return err({
          code: "INVALID_INPUT",
          message:
            "ApplyRemoteSnapshotOptions.save_pre_import_backup must be a boolean when provided.",
        });
      }

      const expectedRevisionResult = validateExpectedRevision(options?.expected_local_revision);
      if (!expectedRevisionResult.ok) {
        return err(expectedRevisionResult.error);
      }
      const expectedLocalRevision = expectedRevisionResult.value;

      const nowResult = this.resolveTimestamp(options?.now);
      if (!nowResult.ok) {
        return nowResult;
      }
      const now = nowResult.value;

      const partialWatermarkResult = validatePartialSyncWatermark(watermark);
      if (!partialWatermarkResult.ok) {
        return partialWatermarkResult;
      }
      const partialWatermark = partialWatermarkResult.value;

      const validatedSnapshotResult = this.validateIncomingSnapshot(snapshot);
      if (!validatedSnapshotResult.ok) {
        return validatedSnapshotResult;
      }
      const cleanEnvelope = validatedSnapshotResult.value;

      const payloadChecksum = await sha256Hex(canonicalStringify(cleanEnvelope.payload));

      if (this.closed) {
        return err({
          code: "STORAGE_UNAVAILABLE",
          message: "Storage adapter has been closed.",
        });
      }

      // Atomic synchronous state transition
      const existing = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
      const rawMeta = this.metaStore.get(META_KEY_STATE);
      const existingValidated = validateStoredRecordSync(existing, this.getValidationOptions());

      const currentMeta = resolveBackupMetadata({
        rawMeta,
        hasCurrentSnapshot: existingValidated.state !== "empty",
        fallbackTimestamp:
          existingValidated.state === "valid"
            ? existingValidated.saved_at
            : extractFallbackTimestamp(existing),
        computedChecksum: null,
      }).meta;

      if (expectedLocalRevision !== undefined && currentMeta.revision !== expectedLocalRevision) {
        return err({
          code: "REVISION_CONFLICT",
          message: `Expected local revision ${expectedLocalRevision}, but current revision is ${currentMeta.revision}.`,
          expected_revision: expectedLocalRevision,
          actual_revision: currentMeta.revision,
        });
      }

      if (existingValidated.state === "unsupported_version") {
        return err({
          code: "UNSUPPORTED_SCHEMA_VERSION",
          message: existingValidated.message,
          issues: existingValidated.issues,
          found_version: existingValidated.found_version,
          supported_version: existingValidated.supported_version,
        });
      }

      let preImportBackupSaved = false;
      if (options?.save_pre_import_backup === true && existingValidated.state === "valid") {
        const existingEnvelope = isPlainObject(existing)
          ? existing.envelope
          : existingValidated.snapshot;
        const backupRecord: StoredPreImportBackupRecord = {
          envelope: structuredClone(existingEnvelope),
          saved_at: now,
          kind: "pre_import_backup",
          original_revision: currentMeta.revision,
          original_first_modified_at: currentMeta.first_modified_at,
          original_last_modified_at: currentMeta.last_modified_at,
          original_last_exported_at: currentMeta.last_exported_at,
          original_unexported_change_count: currentMeta.unexported_change_count,
          original_nudge_dismissed_at: currentMeta.nudge_dismissed_at,
          original_nudge_dismissed_change_count: currentMeta.nudge_dismissed_change_count,
        };
        this.snapshots.set(SNAPSHOT_KEY_PRE_IMPORT_BACKUP, backupRecord);
        preImportBackupSaved = true;
      }

      const nextRecord: StoredSnapshotRecord = {
        envelope: structuredClone(cleanEnvelope),
        saved_at: now,
      };
      this.snapshots.set(SNAPSHOT_KEY_CURRENT, nextRecord);

      const nextRevision = currentMeta.revision + 1;
      const updatedMeta: BackupMetadata = {
        revision: nextRevision,
        first_modified_at:
          currentMeta.unexported_change_count === 0 ? now : (currentMeta.first_modified_at ?? now),
        last_modified_at: now,
        last_exported_at: currentMeta.last_exported_at,
        unexported_change_count: currentMeta.unexported_change_count + 1,
        nudge_dismissed_at: currentMeta.nudge_dismissed_at,
        nudge_dismissed_change_count: currentMeta.nudge_dismissed_change_count,
        payload_checksum: payloadChecksum,
        base_sync_revision: partialWatermark.base_sync_revision,
        last_synced_at: partialWatermark.last_synced_at,
      };
      this.metaStore.set(META_KEY_STATE, updatedMeta);

      const nextWatermark: SyncWatermark = {
        household_id: partialWatermark.household_id,
        household_name: partialWatermark.household_name,
        base_sync_revision: partialWatermark.base_sync_revision,
        synced_local_revision: nextRevision,
        synced_payload_checksum: payloadChecksum,
        last_synced_at: partialWatermark.last_synced_at,
        last_synced_by_uid: partialWatermark.last_synced_by_uid,
        last_synced_by_label: partialWatermark.last_synced_by_label,
      };
      this.metaStore.set(META_KEY_SYNC_WATERMARK, cloneSyncWatermark(nextWatermark));

      return ok({
        snapshot: structuredClone(cleanEnvelope),
        meta: cloneMeta(updatedMeta),
        watermark: cloneSyncWatermark(nextWatermark),
        pre_import_backup_saved: preImportBackupSaved,
      });
    });
  }

  async updateSyncWatermark(
    watermark: SyncWatermark | null,
    options?: UpdateSyncWatermarkOptions,
  ): Promise<Result<BackupMetadata, StorageError>> {
    return this.runSafe<BackupMetadata>(async () => {
      if (!isOptionsObjectOrUndefined(options)) {
        return err({
          code: "INVALID_INPUT",
          message: "UpdateSyncWatermarkOptions must be a plain object when provided.",
        });
      }

      const expectedRevisionResult = validateExpectedRevision(options?.expected_local_revision);
      if (!expectedRevisionResult.ok) {
        return err(expectedRevisionResult.error);
      }
      const expectedLocalRevision = expectedRevisionResult.value;

      let validatedWatermark: SyncWatermark | null = null;
      if (watermark !== null) {
        const validated = validateSyncWatermark(watermark);
        if (!validated.ok) {
          return err({
            code: "INVALID_INPUT",
            message: validated.error,
          });
        }
        validatedWatermark = cloneSyncWatermark(validated.value);
      }

      const initialCurrent = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
      const resolved = await this.resolveCurrentMetaWithHealing();

      if (this.closed) {
        return err({
          code: "STORAGE_UNAVAILABLE",
          message: "Storage adapter has been closed.",
        });
      }

      const liveCurrent = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
      const liveRawMeta = this.metaStore.get(META_KEY_STATE);
      const liveMeta = resolveBackupMetadata({
        rawMeta: liveRawMeta,
        hasCurrentSnapshot: liveCurrent !== undefined,
        fallbackTimestamp: liveCurrent !== undefined ? extractFallbackTimestamp(liveCurrent) : null,
        computedChecksum:
          liveCurrent !== undefined && liveCurrent === initialCurrent
            ? resolved.meta.payload_checksum
            : null,
      }).meta;

      if (expectedLocalRevision !== undefined && liveMeta.revision !== expectedLocalRevision) {
        return err({
          code: "REVISION_CONFLICT",
          message: `Expected local revision ${expectedLocalRevision}, but current revision is ${liveMeta.revision}.`,
          expected_revision: expectedLocalRevision,
          actual_revision: liveMeta.revision,
        });
      }

      let updatedMeta: BackupMetadata;
      if (validatedWatermark !== null) {
        this.metaStore.set(META_KEY_SYNC_WATERMARK, cloneSyncWatermark(validatedWatermark));
        updatedMeta = {
          ...liveMeta,
          base_sync_revision: validatedWatermark.base_sync_revision,
          last_synced_at: validatedWatermark.last_synced_at,
        };
      } else {
        this.metaStore.delete(META_KEY_SYNC_WATERMARK);
        updatedMeta = {
          ...liveMeta,
          base_sync_revision: null,
        };
      }
      this.metaStore.set(META_KEY_STATE, updatedMeta);

      return ok(cloneMeta(updatedMeta));
    });
  }

  async savePreImportBackup(
    snapshot: SnapshotEnvelope<TPayload>,
    options?: SavePreImportBackupOptions,
  ): Promise<Result<void, StorageError>> {
    return this.runSafe<void>(async () => {
      if (!isOptionsObjectOrUndefined(options)) {
        return err({
          code: "INVALID_INPUT",
          message: "SavePreImportBackupOptions must be a plain object when provided.",
        });
      }

      const nowResult = this.resolveTimestamp(options?.now);
      if (!nowResult.ok) {
        return nowResult;
      }
      const now = nowResult.value;

      const validatedSnapshotResult = this.validateIncomingSnapshot(snapshot);
      if (!validatedSnapshotResult.ok) {
        return validatedSnapshotResult;
      }
      const cleanEnvelope = validatedSnapshotResult.value;

      const rawCurrent = this.snapshots.get(SNAPSHOT_KEY_CURRENT);
      const rawMeta = this.metaStore.get(META_KEY_STATE);
      const currentMeta = resolveBackupMetadata({
        rawMeta,
        hasCurrentSnapshot: rawCurrent !== undefined,
        fallbackTimestamp: extractFallbackTimestamp(rawCurrent),
        computedChecksum: null,
      }).meta;

      const backupRecord: StoredPreImportBackupRecord = {
        envelope: structuredClone(cleanEnvelope),
        saved_at: now,
        kind: "pre_import_backup",
        original_revision: currentMeta.revision,
        original_first_modified_at: null,
        original_last_modified_at: cleanEnvelope.exported_at,
        original_last_exported_at: null,
        original_unexported_change_count: 0,
        original_nudge_dismissed_at: null,
        original_nudge_dismissed_change_count: null,
      };
      this.snapshots.set(SNAPSHOT_KEY_PRE_IMPORT_BACKUP, backupRecord);

      return ok(undefined);
    });
  }

  subscribe(listener: StorageChangeListener): () => void {
    if (!this.closed && typeof listener === "function") {
      this.listeners.add(listener);
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  close(): void {
    this.closed = true;
    this.listeners.clear();
  }
}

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
import type { IsoDate, IsoTimestamp } from "../domain/types";
import { sha256Hex } from "./checksum";
import { isPositiveSafeInteger } from "./indexedDbConnectionManager";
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
  BEST_EFFORT_EXPORT_ERROR_CODES,
  cloneMeta,
  cloneSyncWatermark,
  DEFAULT_MAX_JSON_BYTES,
  defaultClock,
  defaultLocalDateClock,
  extractFallbackTimestamp,
  isOptionsObjectOrUndefined,
  MAX_MIGRATION_RETRIES,
  mapNonValidRecordToError,
  preserveOptionalSyncFields,
  SNAPSHOT_KEY_CURRENT,
  SNAPSHOT_KEY_PRE_IMPORT_BACKUP,
  SNAPSHOT_KEY_PRE_MIGRATION_BACKUP,
  validatePartialSyncWatermark,
  validatePreImportBackupMetadata,
} from "./storageEngineHelpers";
import {
  isIncomingOlderThanCurrent,
  isPlainObject,
  type PreImportBackupKind,
  readAndValidateStoredRecord,
  runImportValidationPipeline,
  type StoredPreImportBackupRecord,
  type StoredPreMigrationBackupRecord,
  type StoredRecordValidationOptions,
  type StoredSnapshotRecord,
  safeSerializeRawRecord,
  validateExpectedRevision,
  validateOptionalLocalDate,
  validateOptionalTimestamp,
  validateStoredRecordSync,
} from "./storedRecordValidator";

export interface AtomicWriteReads {
  readonly rawCurrent: unknown;
  readonly rawPreImportBackup: unknown;
  readonly hasPreImportBackup: boolean;
  readonly rawMeta: unknown;
}

export interface AtomicWriteStores {
  readonly putSnapshot: (key: string, value: unknown) => void;
  readonly deleteSnapshot: (key: string) => void;
  readonly putMeta: (value: BackupMetadata) => void;
  readonly putSyncWatermark: (value: SyncWatermark) => void;
  readonly deleteSyncWatermark: () => void;
}

export type WriteTxDecision<T> =
  | { readonly action: "commit"; readonly value: T }
  | { readonly action: "noop"; readonly value: T }
  | { readonly action: "abort"; readonly outcome: Result<T, StorageError> };

export type StorageMutationBroadcastPayload =
  | {
      readonly type: "SNAPSHOT_UPDATED";
      readonly revision: number;
      readonly cause: "save" | "import" | "restore_pre_import" | "migration" | "remote_sync";
    }
  | {
      readonly type: "METADATA_UPDATED";
      readonly revision: number;
      readonly cause:
        | "export"
        | "nudge_dismissed"
        | "pre_import_backup_cleared"
        | "sync_watermark_updated"
        | "pre_import_backup_saved";
    }
  | {
      readonly type: "STORAGE_CLEARED";
      readonly revision: number;
    };

export interface StorageTransactionDriver {
  readonly persistence_mode: PersistenceMode;
  runSafe<T>(operation: () => Promise<Result<T, StorageError>>): Promise<Result<T, StorageError>>;
  readSnapshotAndMeta(): Promise<
    Result<{ readonly rawCurrent: unknown; readonly rawMeta: unknown }, StorageError>
  >;
  readSnapshotSlotWithPresence(
    key: string,
  ): Promise<Result<{ readonly exists: boolean; readonly value: unknown }, StorageError>>;
  readSyncWatermark(): Promise<Result<unknown, StorageError>>;
  runAtomicWriteTransaction<T>(
    decide: (reads: AtomicWriteReads, stores: AtomicWriteStores) => WriteTxDecision<T>,
  ): Promise<Result<T, StorageError>>;
  notifyMutation(payload: StorageMutationBroadcastPayload): void;
  subscribe(listener: StorageChangeListener): () => void;
  close(): void;
}

/**
 * Backend-agnostic storage engine implementing the full StorageAdapter contract
 * (checksum validation, metadata healing, optimistic concurrency guards, bounded
 * migration retries, backup freshness, import/export, pre-import rollback, and sync watermarks)
 * over a minimal atomic transaction driver.
 */
export class StorageEngine<TPayload, TSummary = unknown>
  implements StorageAdapter<TPayload, TSummary>
{
  readonly persistence_mode: PersistenceMode;

  private readonly driver: StorageTransactionDriver;
  private readonly validatePayloadFn: StructuredPayloadValidator<TPayload>;
  private readonly normalizePayloadFn?: PayloadNormalizer;
  private readonly migrations: SnapshotMigrationRegistry;
  private readonly summarizePayloadFn?: (payload: TPayload) => TSummary;
  private readonly schemaVersion: number;
  private readonly maxJsonBytes: number;
  private readonly clockFn: () => IsoTimestamp;
  private readonly localDateClockFn: () => IsoDate;

  constructor(config: StorageAdapterConfig<TPayload, TSummary>, driver: StorageTransactionDriver) {
    this.driver = driver;
    this.persistence_mode = driver.persistence_mode;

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

  private async resolveCurrentMetaWithHealing(): Promise<
    Result<
      {
        readonly meta: BackupMetadata;
        readonly healed: boolean;
        readonly hasCurrentSnapshot: boolean;
      },
      StorageError
    >
  > {
    const readRes = await this.driver.readSnapshotAndMeta();
    if (!readRes.ok) {
      return readRes;
    }

    const { rawCurrent, rawMeta } = readRes.value;
    const hasCurrentSnapshot = rawCurrent !== undefined;
    const preliminary = resolveBackupMetadata({
      rawMeta,
      hasCurrentSnapshot,
      fallbackTimestamp: extractFallbackTimestamp(rawCurrent),
      computedChecksum: null,
    });

    if (!preliminary.healed || !hasCurrentSnapshot) {
      return ok({
        meta: preliminary.meta,
        healed: preliminary.healed,
        hasCurrentSnapshot,
      });
    }

    const validated = await readAndValidateStoredRecord(rawCurrent, this.getValidationOptions());
    const resolved = resolveBackupMetadata({
      rawMeta,
      hasCurrentSnapshot: validated.state !== "empty",
      fallbackTimestamp:
        validated.state === "valid" ? validated.saved_at : extractFallbackTimestamp(rawCurrent),
      computedChecksum: validated.state === "valid" ? validated.checksum : null,
    });

    return ok({
      meta: resolved.meta,
      healed: resolved.healed,
      hasCurrentSnapshot: validated.state !== "empty",
    });
  }

  async load(): Promise<Result<LoadSnapshotResult<TPayload>, StorageError>> {
    return this.driver.runSafe<LoadSnapshotResult<TPayload>>(async () => {
      let lastReadRevision = 0;
      let lastLiveRevision = 0;

      for (let attempt = 0; attempt <= MAX_MIGRATION_RETRIES; attempt += 1) {
        const readRes = await this.driver.readSnapshotAndMeta();
        if (!readRes.ok) {
          return readRes;
        }

        const { rawCurrent, rawMeta } = readRes.value;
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

        const migratedFromVersion = validated.migrated_from_version;
        const migratedSnapshot = validated.snapshot;
        const migratedChecksum = validated.checksum;

        type MigrationTxOutcome =
          | { readonly retried: true; readonly liveRevision: number }
          | { readonly retried: false; readonly updatedMeta: BackupMetadata };

        const writeRes = await this.driver.runAtomicWriteTransaction<MigrationTxOutcome>(
          (reads, stores) => {
            const liveResolved = resolveBackupMetadata({
              rawMeta: reads.rawMeta,
              hasCurrentSnapshot: reads.rawCurrent !== undefined,
              fallbackTimestamp:
                reads.rawCurrent !== undefined ? extractFallbackTimestamp(reads.rawCurrent) : null,
              computedChecksum: migratedChecksum,
            });

            if (
              reads.rawCurrent === undefined ||
              liveResolved.meta.revision !== resolved.meta.revision
            ) {
              return {
                action: "abort",
                outcome: ok({
                  retried: true,
                  liveRevision: liveResolved.meta.revision,
                }),
              };
            }

            const rawEnvelope = isPlainObject(reads.rawCurrent)
              ? reads.rawCurrent.envelope
              : reads.rawCurrent;
            const preMigrationBackup: StoredPreMigrationBackupRecord = {
              envelope: structuredClone(rawEnvelope),
              saved_at: now,
              original_revision: liveResolved.meta.revision,
              from_version: migratedFromVersion,
            };
            stores.putSnapshot(SNAPSHOT_KEY_PRE_MIGRATION_BACKUP, preMigrationBackup);

            const preservedSavedAt = extractFallbackTimestamp(reads.rawCurrent) ?? now;
            const migratedRecord: StoredSnapshotRecord = {
              envelope: structuredClone(migratedSnapshot),
              saved_at: preservedSavedAt,
            };
            stores.putSnapshot(SNAPSHOT_KEY_CURRENT, migratedRecord);

            const nextRevision = liveResolved.meta.revision + 1;
            const updatedMeta: BackupMetadata = {
              ...liveResolved.meta,
              revision: nextRevision,
              payload_checksum: migratedChecksum,
            };
            stores.putMeta(updatedMeta);

            return {
              action: "commit",
              value: { retried: false, updatedMeta },
            };
          },
        );

        if (!writeRes.ok) {
          return writeRes;
        }

        if (writeRes.value.retried) {
          lastReadRevision = resolved.meta.revision;
          lastLiveRevision = writeRes.value.liveRevision;
          continue;
        }

        this.driver.notifyMutation({
          type: "SNAPSHOT_UPDATED",
          revision: writeRes.value.updatedMeta.revision,
          cause: "migration",
        });

        return ok({
          snapshot: structuredClone(migratedSnapshot),
          meta: cloneMeta(writeRes.value.updatedMeta),
          migrated_from_version: migratedFromVersion,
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
    return this.driver.runSafe(async () => {
      const resolved = await this.resolveCurrentMetaWithHealing();
      if (!resolved.ok) {
        return resolved;
      }
      return ok(cloneMeta(resolved.value.meta));
    });
  }

  async save(
    snapshot: SnapshotEnvelope<TPayload>,
    options?: SaveOptions,
  ): Promise<Result<SaveResult, StorageError>> {
    return this.driver.runSafe<SaveResult>(async () => {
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

      // Compute checksum BEFORE opening any IndexedDB readwrite transaction (Transaction Purity Rule)
      const payloadChecksum = await sha256Hex(canonicalStringify(cleanEnvelope.payload));

      const writeRes = await this.driver.runAtomicWriteTransaction<SaveResult>((reads, stores) => {
        const existing = reads.rawCurrent;
        const existingBackup = reads.rawPreImportBackup;
        const resolved = resolveBackupMetadata({
          rawMeta: reads.rawMeta,
          hasCurrentSnapshot: existing !== undefined,
          fallbackTimestamp: extractFallbackTimestamp(existing),
          computedChecksum: null,
        });

        if (expectedRevision !== undefined && resolved.meta.revision !== expectedRevision) {
          return {
            action: "abort",
            outcome: err({
              code: "REVISION_CONFLICT",
              message: `Expected revision ${expectedRevision}, but current revision is ${resolved.meta.revision}.`,
              expected_revision: expectedRevision,
              actual_revision: resolved.meta.revision,
            }),
          };
        }

        if (
          isPlainObject(existing) &&
          isPlainObject(existing.envelope) &&
          typeof existing.envelope.schema_version === "number" &&
          Number.isSafeInteger(existing.envelope.schema_version) &&
          existing.envelope.schema_version > this.schemaVersion
        ) {
          const foundVersion = existing.envelope.schema_version;
          return {
            action: "abort",
            outcome: err({
              code: "UNSUPPORTED_SCHEMA_VERSION",
              message: `Cannot overwrite stored snapshot with newer schema_version ${foundVersion} using adapter supporting version ${this.schemaVersion}.`,
              found_version: foundVersion,
              supported_version: this.schemaVersion,
            }),
          };
        }

        if (
          isPlainObject(existing) &&
          isPlainObject(existing.envelope) &&
          existing.envelope.schema_version === cleanEnvelope.schema_version &&
          !resolved.healed &&
          payloadChecksum === resolved.meta.payload_checksum
        ) {
          return {
            action: "noop",
            value: {
              revision: resolved.meta.revision,
              meta: cloneMeta(resolved.meta),
              changed: false,
            },
          };
        }

        const nextRecord: StoredSnapshotRecord = {
          envelope: structuredClone(cleanEnvelope),
          saved_at: now,
        };
        stores.putSnapshot(SNAPSHOT_KEY_CURRENT, nextRecord);

        if (isPlainObject(existingBackup) && existingBackup.kind === "post_restore_redo") {
          stores.deleteSnapshot(SNAPSHOT_KEY_PRE_IMPORT_BACKUP);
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
        stores.putMeta(updatedMeta);

        return {
          action: "commit",
          value: {
            revision: nextRevision,
            meta: cloneMeta(updatedMeta),
            changed: true,
          },
        };
      });

      if (!writeRes.ok) {
        return writeRes;
      }

      if (writeRes.value.changed) {
        this.driver.notifyMutation({
          type: "SNAPSHOT_UPDATED",
          revision: writeRes.value.revision,
          cause: "save",
        });
      }

      return writeRes;
    });
  }

  async clear(options?: ClearOptions): Promise<Result<void, StorageError>> {
    return this.driver.runSafe<void>(async () => {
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

      const writeRes = await this.driver.runAtomicWriteTransaction<number>((reads, stores) => {
        const resolved = resolveBackupMetadata({
          rawMeta: reads.rawMeta,
          hasCurrentSnapshot: reads.rawCurrent !== undefined,
          fallbackTimestamp: extractFallbackTimestamp(reads.rawCurrent),
          computedChecksum: null,
        });

        if (expectedRevision !== undefined && resolved.meta.revision !== expectedRevision) {
          return {
            action: "abort",
            outcome: err({
              code: "REVISION_CONFLICT",
              message: `Expected revision ${expectedRevision}, but current revision is ${resolved.meta.revision}.`,
              expected_revision: expectedRevision,
              actual_revision: resolved.meta.revision,
            }),
          };
        }

        stores.deleteSnapshot(SNAPSHOT_KEY_CURRENT);
        stores.deleteSnapshot(SNAPSHOT_KEY_PRE_IMPORT_BACKUP);
        stores.deleteSnapshot(SNAPSHOT_KEY_PRE_MIGRATION_BACKUP);
        stores.deleteSyncWatermark();

        const nextRevision = resolved.meta.revision + 1;
        const clearedMeta: BackupMetadata = {
          revision: nextRevision,
          first_modified_at: null,
          last_modified_at: null,
          last_exported_at: null,
          unexported_change_count: 0,
          nudge_dismissed_at: null,
          nudge_dismissed_change_count: null,
          payload_checksum: null,
        };
        stores.putMeta(clearedMeta);

        return {
          action: "commit",
          value: nextRevision,
        };
      });

      if (!writeRes.ok) {
        return writeRes;
      }

      this.driver.notifyMutation({
        type: "STORAGE_CLEARED",
        revision: writeRes.value,
      });

      return ok(undefined);
    });
  }

  async dismissBackupNudge(now?: IsoTimestamp): Promise<Result<BackupMetadata, StorageError>> {
    return this.driver.runSafe(async () => {
      const nowResult = this.resolveTimestamp(now);
      if (!nowResult.ok) {
        return nowResult;
      }
      const validatedNow = nowResult.value;

      const healedPreRead = await this.resolveCurrentMetaWithHealing();
      if (!healedPreRead.ok) {
        return healedPreRead;
      }

      const writeRes = await this.driver.runAtomicWriteTransaction<{
        readonly changed: boolean;
        readonly meta: BackupMetadata;
      }>((reads, stores) => {
        const liveMeta = resolveBackupMetadata({
          rawMeta: reads.rawMeta,
          hasCurrentSnapshot: reads.rawCurrent !== undefined,
          fallbackTimestamp:
            reads.rawCurrent !== undefined ? extractFallbackTimestamp(reads.rawCurrent) : null,
          computedChecksum:
            reads.rawCurrent !== undefined ? healedPreRead.value.meta.payload_checksum : null,
        }).meta;

        if (liveMeta.last_modified_at === null || liveMeta.unexported_change_count === 0) {
          return {
            action: "noop",
            value: { changed: false, meta: cloneMeta(liveMeta) },
          };
        }

        const updatedMeta: BackupMetadata = {
          ...liveMeta,
          nudge_dismissed_at: validatedNow,
          nudge_dismissed_change_count: liveMeta.unexported_change_count,
        };
        stores.putMeta(updatedMeta);

        return {
          action: "commit",
          value: { changed: true, meta: cloneMeta(updatedMeta) },
        };
      });

      if (!writeRes.ok) {
        return writeRes;
      }

      if (writeRes.value.changed) {
        this.driver.notifyMutation({
          type: "METADATA_UPDATED",
          revision: writeRes.value.meta.revision,
          cause: "nudge_dismissed",
        });
      }

      return ok(writeRes.value.meta);
    });
  }

  async exportJson(options?: ExportOptions): Promise<Result<ExportedBackup, StorageError>> {
    return this.driver.runSafe<ExportedBackup>(async () => {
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

      const readRes = await this.driver.readSnapshotAndMeta();
      if (!readRes.ok) {
        return readRes;
      }

      const { rawCurrent, rawMeta } = readRes.value;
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

      const buildBackupResult = (
        meta: BackupMetadata,
        metadataUpdated: boolean,
      ): ExportedBackup => ({
        json: formatted.value.json,
        filename: formatted.value.filename,
        exported_at: formatted.value.exported_at,
        revision: readMeta.revision,
        byte_size: formatted.value.byte_size,
        meta: cloneMeta(meta),
        metadata_updated: metadataUpdated,
      });

      if (options?.record_export === false) {
        return ok(buildBackupResult(readMeta, false));
      }

      // Best-effort metadata update: never withhold exported JSON on concurrent drift or write failure

      const writeRes = await this.driver.runAtomicWriteTransaction<{
        readonly updated: boolean;
        readonly meta: BackupMetadata;
      }>((reads, stores) => {
        const liveMeta = resolveBackupMetadata({
          rawMeta: reads.rawMeta,
          hasCurrentSnapshot: reads.rawCurrent !== undefined,
          fallbackTimestamp:
            reads.rawCurrent !== undefined ? extractFallbackTimestamp(reads.rawCurrent) : null,
          computedChecksum: reads.rawCurrent !== undefined ? validated.checksum : null,
        }).meta;

        if (reads.rawCurrent === undefined || liveMeta.revision !== readMeta.revision) {
          return {
            action: "noop",
            value: { updated: false, meta: cloneMeta(liveMeta) },
          };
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
        stores.putMeta(updatedMeta);

        return {
          action: "commit",
          value: { updated: true, meta: cloneMeta(updatedMeta) },
        };
      });

      if (!writeRes.ok) {
        if (BEST_EFFORT_EXPORT_ERROR_CODES.has(writeRes.error.code)) {
          return ok(buildBackupResult(readMeta, false));
        }
        return writeRes;
      }

      if (writeRes.value.updated) {
        this.driver.notifyMutation({
          type: "METADATA_UPDATED",
          revision: readMeta.revision,
          cause: "export",
        });
      }

      return ok(buildBackupResult(writeRes.value.meta, writeRes.value.updated));
    });
  }

  async markExported(
    options?: MarkExportedOptions,
  ): Promise<Result<MarkExportedResult, StorageError>> {
    return this.driver.runSafe<MarkExportedResult>(async () => {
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

      const healedPreRead = await this.resolveCurrentMetaWithHealing();
      if (!healedPreRead.ok) {
        return healedPreRead;
      }

      if (!healedPreRead.value.hasCurrentSnapshot) {
        return err({
          code: "NOT_FOUND",
          message: "No snapshot is currently stored to mark as exported.",
        });
      }

      const readMeta = healedPreRead.value.meta;

      const writeRes = await this.driver.runAtomicWriteTransaction<MarkExportedResult>(
        (reads, stores) => {
          if (reads.rawCurrent === undefined) {
            return {
              action: "abort",
              outcome: err({
                code: "NOT_FOUND",
                message: "No snapshot is currently stored to mark as exported.",
              }),
            };
          }

          const liveMeta = resolveBackupMetadata({
            rawMeta: reads.rawMeta,
            hasCurrentSnapshot: true,
            fallbackTimestamp: extractFallbackTimestamp(reads.rawCurrent),
            computedChecksum: readMeta.payload_checksum,
          }).meta;

          if (expectedRevision !== undefined && liveMeta.revision !== expectedRevision) {
            return {
              action: "noop",
              value: { meta: cloneMeta(liveMeta), metadata_updated: false },
            };
          }

          const updatedMeta: BackupMetadata = {
            ...liveMeta,
            first_modified_at: null,
            last_exported_at: now,
            unexported_change_count: 0,
            nudge_dismissed_at: null,
            nudge_dismissed_change_count: null,
          };
          stores.putMeta(updatedMeta);

          return {
            action: "commit",
            value: { meta: cloneMeta(updatedMeta), metadata_updated: true },
          };
        },
      );

      if (!writeRes.ok) {
        if (BEST_EFFORT_EXPORT_ERROR_CODES.has(writeRes.error.code)) {
          return ok({ meta: cloneMeta(readMeta), metadata_updated: false });
        }
        return writeRes;
      }

      if (writeRes.value.metadata_updated) {
        this.driver.notifyMutation({
          type: "METADATA_UPDATED",
          revision: writeRes.value.meta.revision,
          cause: "export",
        });
      }

      return writeRes;
    });
  }

  async exportRawStoredJson(
    options?: RawExportOptions,
  ): Promise<Result<RawRecoveryExport, StorageError>> {
    return this.driver.runSafe<RawRecoveryExport>(async () => {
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

      const slotRes = await this.driver.readSnapshotSlotWithPresence(SNAPSHOT_KEY_CURRENT);
      if (!slotRes.ok) {
        return slotRes;
      }

      if (!slotRes.value.exists) {
        return err({
          code: "NOT_FOUND",
          message: "No snapshot record is currently stored.",
        });
      }

      const json = safeSerializeRawRecord(slotRes.value.value);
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
    return this.driver.runSafe(async () => {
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

      const readRes = await this.driver.readSnapshotAndMeta();
      if (!readRes.ok) {
        return readRes;
      }

      const { rawCurrent, rawMeta } = readRes.value;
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
    return this.driver.runSafe<CommitImportResult<TPayload>>(async () => {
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

      // Full validation + checksum BEFORE opening readwrite transaction (Transaction Purity Rule)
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

      const validationOptions = this.getValidationOptions();
      const skipBackup = options?.skip_pre_import_backup === true;

      const writeRes = await this.driver.runAtomicWriteTransaction<CommitImportResult<TPayload>>(
        (reads, stores) => {
          const existing = reads.rawCurrent;
          const existingValidated = validateStoredRecordSync(existing, validationOptions);

          const currentMeta = resolveBackupMetadata({
            rawMeta: reads.rawMeta,
            hasCurrentSnapshot: existingValidated.state !== "empty",
            fallbackTimestamp:
              existingValidated.state === "valid"
                ? existingValidated.saved_at
                : extractFallbackTimestamp(existing),
            computedChecksum: null,
          }).meta;

          if (expectedRevision !== undefined && currentMeta.revision !== expectedRevision) {
            return {
              action: "abort",
              outcome: err({
                code: "REVISION_CONFLICT",
                message: `Expected revision ${expectedRevision}, but current revision is ${currentMeta.revision}.`,
                expected_revision: expectedRevision,
                actual_revision: currentMeta.revision,
              }),
            };
          }

          if (existingValidated.state === "unsupported_version") {
            return {
              action: "abort",
              outcome: err({
                code: "UNSUPPORTED_SCHEMA_VERSION",
                message: existingValidated.message,
                issues: existingValidated.issues,
                found_version: existingValidated.found_version,
                supported_version: existingValidated.supported_version,
              }),
            };
          }

          let preImportBackupSaved = false;
          if (existingValidated.state === "valid" && !skipBackup) {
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
            stores.putSnapshot(SNAPSHOT_KEY_PRE_IMPORT_BACKUP, backupRecord);
            preImportBackupSaved = true;
          }

          const nextRecord: StoredSnapshotRecord = {
            envelope: structuredClone(validatedImport.snapshot),
            saved_at: now,
          };
          stores.putSnapshot(SNAPSHOT_KEY_CURRENT, nextRecord);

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
          stores.putMeta(updatedMeta);

          return {
            action: "commit",
            value: {
              snapshot: structuredClone(validatedImport.snapshot),
              meta: cloneMeta(updatedMeta),
              migrated_from_version: validatedImport.migrated_from_version,
              normalized_defaults_applied: validatedImport.normalized_defaults_applied,
              pre_import_backup_saved: preImportBackupSaved,
            },
          };
        },
      );

      if (!writeRes.ok) {
        return writeRes;
      }

      this.driver.notifyMutation({
        type: "SNAPSHOT_UPDATED",
        revision: writeRes.value.meta.revision,
        cause: "import",
      });

      return writeRes;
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
    return this.driver.runSafe<PreImportBackupSummary<TSummary> | null>(async () => {
      const slotRes = await this.driver.readSnapshotSlotWithPresence(
        SNAPSHOT_KEY_PRE_IMPORT_BACKUP,
      );
      if (!slotRes.ok) {
        return slotRes;
      }

      const rawBackup = slotRes.value.exists ? slotRes.value.value : undefined;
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
    return this.driver.runSafe<RestoreBackupResult<TPayload>>(async () => {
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

      const validationOptions = this.getValidationOptions();

      for (let attempt = 0; attempt <= MAX_MIGRATION_RETRIES; attempt += 1) {
        const slotRes = await this.driver.readSnapshotSlotWithPresence(
          SNAPSHOT_KEY_PRE_IMPORT_BACKUP,
        );
        if (!slotRes.ok) {
          return slotRes;
        }

        const rawBackup = slotRes.value.exists ? slotRes.value.value : undefined;
        // Pre-validate and compute checksum BEFORE opening readwrite transaction
        const validatedBackup = await readAndValidateStoredRecord(rawBackup, validationOptions);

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

        type RestoreTxOutcome =
          | { readonly retried: true }
          | { readonly retried: false; readonly result: RestoreBackupResult<TPayload> };

        const writeRes = await this.driver.runAtomicWriteTransaction<RestoreTxOutcome>(
          (reads, stores) => {
            if (!reads.hasPreImportBackup || reads.rawPreImportBackup === undefined) {
              return {
                action: "abort",
                outcome: err({
                  code: "NOT_FOUND",
                  message: "No pre-import backup is available to restore.",
                }),
              };
            }

            const liveBackupMeta = validatePreImportBackupMetadata(reads.rawPreImportBackup);
            if (
              !liveBackupMeta.ok ||
              liveBackupMeta.value.saved_at !== backupMeta.saved_at ||
              liveBackupMeta.value.original_revision !== backupMeta.original_revision
            ) {
              return {
                action: "abort",
                outcome: ok({ retried: true }),
              };
            }

            const existingCurrent = reads.rawCurrent;
            const existingValidated = validateStoredRecordSync(existingCurrent, validationOptions);

            const currentMeta = resolveBackupMetadata({
              rawMeta: reads.rawMeta,
              hasCurrentSnapshot: existingValidated.state !== "empty",
              fallbackTimestamp:
                existingValidated.state === "valid"
                  ? existingValidated.saved_at
                  : extractFallbackTimestamp(existingCurrent),
              computedChecksum: null,
            }).meta;

            if (expectedRevision !== undefined && currentMeta.revision !== expectedRevision) {
              return {
                action: "abort",
                outcome: err({
                  code: "REVISION_CONFLICT",
                  message: `Expected revision ${expectedRevision}, but current revision is ${currentMeta.revision}.`,
                  expected_revision: expectedRevision,
                  actual_revision: currentMeta.revision,
                }),
              };
            }

            if (existingValidated.state === "unsupported_version") {
              return {
                action: "abort",
                outcome: err({
                  code: "UNSUPPORTED_SCHEMA_VERSION",
                  message: existingValidated.message,
                  issues: existingValidated.issues,
                  found_version: existingValidated.found_version,
                  supported_version: existingValidated.supported_version,
                }),
              };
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
              stores.putSnapshot(SNAPSHOT_KEY_PRE_IMPORT_BACKUP, swappedRecord);
              swappedBackupKind = toggledKind;
            } else {
              stores.deleteSnapshot(SNAPSHOT_KEY_PRE_IMPORT_BACKUP);
            }

            const restoredRecord: StoredSnapshotRecord = {
              envelope: structuredClone(validatedBackup.snapshot),
              saved_at: backupMeta.original_last_modified_at ?? now,
            };
            stores.putSnapshot(SNAPSHOT_KEY_CURRENT, restoredRecord);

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
            stores.putMeta(updatedMeta);

            return {
              action: "commit",
              value: {
                retried: false,
                result: {
                  snapshot: structuredClone(validatedBackup.snapshot),
                  meta: cloneMeta(updatedMeta),
                  migrated_from_version: validatedBackup.migrated_from_version,
                  restored_from_kind: backupMeta.kind,
                  swapped_backup_kind: swappedBackupKind,
                },
              },
            };
          },
        );

        if (!writeRes.ok) {
          return writeRes;
        }

        if (writeRes.value.retried) {
          continue;
        }

        this.driver.notifyMutation({
          type: "SNAPSHOT_UPDATED",
          revision: writeRes.value.result.meta.revision,
          cause: "restore_pre_import",
        });

        return ok(writeRes.value.result);
      }

      return err({
        code: "REVISION_CONFLICT",
        message: "Concurrent modification prevented restoring the pre-import backup.",
      });
    });
  }

  async clearPreImportBackup(): Promise<Result<void, StorageError>> {
    return this.driver.runSafe(async () => {
      const writeRes = await this.driver.runAtomicWriteTransaction<{
        readonly existed: boolean;
        readonly revision: number;
      }>((reads, stores) => {
        const currentMeta = resolveBackupMetadata({
          rawMeta: reads.rawMeta,
          hasCurrentSnapshot: reads.rawCurrent !== undefined,
          fallbackTimestamp: extractFallbackTimestamp(reads.rawCurrent),
          computedChecksum: null,
        }).meta;

        if (!reads.hasPreImportBackup) {
          return {
            action: "noop",
            value: { existed: false, revision: currentMeta.revision },
          };
        }

        stores.deleteSnapshot(SNAPSHOT_KEY_PRE_IMPORT_BACKUP);
        return {
          action: "commit",
          value: { existed: true, revision: currentMeta.revision },
        };
      });

      if (!writeRes.ok) {
        return writeRes;
      }

      if (writeRes.value.existed) {
        this.driver.notifyMutation({
          type: "METADATA_UPDATED",
          revision: writeRes.value.revision,
          cause: "pre_import_backup_cleared",
        });
      }

      return ok(undefined);
    });
  }

  async getSyncWatermark(): Promise<Result<SyncWatermark | null, StorageError>> {
    return this.driver.runSafe<SyncWatermark | null>(async () => {
      const readRes = await this.driver.readSyncWatermark();
      if (!readRes.ok) {
        return readRes;
      }

      const rawWatermark = readRes.value;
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
    return this.driver.runSafe<ApplyRemoteSnapshotResult<TPayload>>(async () => {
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

      // Full envelope validation, migration, payload validation & SHA-256 BEFORE opening readwrite tx
      const validatedSnapshotResult = this.validateIncomingSnapshot(snapshot);
      if (!validatedSnapshotResult.ok) {
        return validatedSnapshotResult;
      }
      const cleanEnvelope = validatedSnapshotResult.value;

      const payloadChecksum = await sha256Hex(canonicalStringify(cleanEnvelope.payload));

      const validationOptions = this.getValidationOptions();
      const savePreImportBackup = options?.save_pre_import_backup === true;

      const writeRes = await this.driver.runAtomicWriteTransaction<
        ApplyRemoteSnapshotResult<TPayload>
      >((reads, stores) => {
        const existing = reads.rawCurrent;
        const existingValidated = validateStoredRecordSync(existing, validationOptions);

        const currentMeta = resolveBackupMetadata({
          rawMeta: reads.rawMeta,
          hasCurrentSnapshot: existingValidated.state !== "empty",
          fallbackTimestamp:
            existingValidated.state === "valid"
              ? existingValidated.saved_at
              : extractFallbackTimestamp(existing),
          computedChecksum: null,
        }).meta;

        if (expectedLocalRevision !== undefined && currentMeta.revision !== expectedLocalRevision) {
          return {
            action: "abort",
            outcome: err({
              code: "REVISION_CONFLICT",
              message: `Expected local revision ${expectedLocalRevision}, but current revision is ${currentMeta.revision}.`,
              expected_revision: expectedLocalRevision,
              actual_revision: currentMeta.revision,
            }),
          };
        }

        if (existingValidated.state === "unsupported_version") {
          return {
            action: "abort",
            outcome: err({
              code: "UNSUPPORTED_SCHEMA_VERSION",
              message: existingValidated.message,
              issues: existingValidated.issues,
              found_version: existingValidated.found_version,
              supported_version: existingValidated.supported_version,
            }),
          };
        }

        let preImportBackupSaved = false;
        if (savePreImportBackup && existingValidated.state === "valid") {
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
          stores.putSnapshot(SNAPSHOT_KEY_PRE_IMPORT_BACKUP, backupRecord);
          preImportBackupSaved = true;
        }

        const nextRecord: StoredSnapshotRecord = {
          envelope: structuredClone(cleanEnvelope),
          saved_at: now,
        };
        stores.putSnapshot(SNAPSHOT_KEY_CURRENT, nextRecord);

        const nextRevision = currentMeta.revision + 1;
        const updatedMeta: BackupMetadata = {
          revision: nextRevision,
          first_modified_at:
            currentMeta.unexported_change_count === 0
              ? now
              : (currentMeta.first_modified_at ?? now),
          last_modified_at: now,
          last_exported_at: currentMeta.last_exported_at,
          unexported_change_count: currentMeta.unexported_change_count + 1,
          nudge_dismissed_at: currentMeta.nudge_dismissed_at,
          nudge_dismissed_change_count: currentMeta.nudge_dismissed_change_count,
          payload_checksum: payloadChecksum,
          base_sync_revision: partialWatermark.base_sync_revision,
          last_synced_at: partialWatermark.last_synced_at,
        };
        stores.putMeta(updatedMeta);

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
        stores.putSyncWatermark(nextWatermark);

        return {
          action: "commit",
          value: {
            snapshot: structuredClone(cleanEnvelope),
            meta: cloneMeta(updatedMeta),
            watermark: cloneSyncWatermark(nextWatermark),
            pre_import_backup_saved: preImportBackupSaved,
          },
        };
      });

      if (!writeRes.ok) {
        return writeRes;
      }

      this.driver.notifyMutation({
        type: "SNAPSHOT_UPDATED",
        revision: writeRes.value.meta.revision,
        cause: "remote_sync",
      });

      return writeRes;
    });
  }

  async updateSyncWatermark(
    watermark: SyncWatermark | null,
    options?: UpdateSyncWatermarkOptions,
  ): Promise<Result<BackupMetadata, StorageError>> {
    return this.driver.runSafe<BackupMetadata>(async () => {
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

      const healedPreRead = await this.resolveCurrentMetaWithHealing();
      if (!healedPreRead.ok) {
        return healedPreRead;
      }

      const writeRes = await this.driver.runAtomicWriteTransaction<BackupMetadata>(
        (reads, stores) => {
          const liveMeta = resolveBackupMetadata({
            rawMeta: reads.rawMeta,
            hasCurrentSnapshot: reads.rawCurrent !== undefined,
            fallbackTimestamp:
              reads.rawCurrent !== undefined ? extractFallbackTimestamp(reads.rawCurrent) : null,
            computedChecksum:
              reads.rawCurrent !== undefined ? healedPreRead.value.meta.payload_checksum : null,
          }).meta;

          if (expectedLocalRevision !== undefined && liveMeta.revision !== expectedLocalRevision) {
            return {
              action: "abort",
              outcome: err({
                code: "REVISION_CONFLICT",
                message: `Expected local revision ${expectedLocalRevision}, but current revision is ${liveMeta.revision}.`,
                expected_revision: expectedLocalRevision,
                actual_revision: liveMeta.revision,
              }),
            };
          }

          let updatedMeta: BackupMetadata;
          if (validatedWatermark !== null) {
            stores.putSyncWatermark(cloneSyncWatermark(validatedWatermark));
            updatedMeta = {
              ...liveMeta,
              base_sync_revision: validatedWatermark.base_sync_revision,
              last_synced_at: validatedWatermark.last_synced_at,
            };
          } else {
            stores.deleteSyncWatermark();
            updatedMeta = {
              ...liveMeta,
              base_sync_revision: null,
            };
          }
          stores.putMeta(updatedMeta);

          return {
            action: "commit",
            value: cloneMeta(updatedMeta),
          };
        },
      );

      if (!writeRes.ok) {
        return writeRes;
      }

      this.driver.notifyMutation({
        type: "METADATA_UPDATED",
        revision: writeRes.value.revision,
        cause: "sync_watermark_updated",
      });

      return writeRes;
    });
  }

  async savePreImportBackup(
    snapshot: SnapshotEnvelope<TPayload>,
    options?: SavePreImportBackupOptions,
  ): Promise<Result<void, StorageError>> {
    return this.driver.runSafe<void>(async () => {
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

      const writeRes = await this.driver.runAtomicWriteTransaction<number>((reads, stores) => {
        const currentMeta = resolveBackupMetadata({
          rawMeta: reads.rawMeta,
          hasCurrentSnapshot: reads.rawCurrent !== undefined,
          fallbackTimestamp: extractFallbackTimestamp(reads.rawCurrent),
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
        stores.putSnapshot(SNAPSHOT_KEY_PRE_IMPORT_BACKUP, backupRecord);

        return {
          action: "commit",
          value: currentMeta.revision,
        };
      });

      if (!writeRes.ok) {
        return writeRes;
      }

      this.driver.notifyMutation({
        type: "METADATA_UPDATED",
        revision: writeRes.value,
        cause: "pre_import_backup_saved",
      });

      return ok(undefined);
    });
  }

  subscribe(listener: StorageChangeListener): () => void {
    return this.driver.subscribe(listener);
  }

  close(): void {
    this.driver.close();
  }
}

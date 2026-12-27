import type { BackupMetadata, PersistenceMode } from "../domain/backupFreshness";
import type { Result } from "../domain/result";
import type {
  PayloadNormalizer,
  SnapshotEnvelope,
  SnapshotValidationIssue,
  StructuredPayloadValidator,
} from "../domain/snapshot";
import type { SnapshotMigrationRegistry } from "../domain/snapshotMigration";
import type { SyncWatermark } from "../domain/syncState";
import type { IsoDate, IsoTimestamp } from "../domain/types";
import type { CurrentStorageState, PreImportBackupKind } from "./storedRecordValidator";

export type { CurrentStorageState, PreImportBackupKind };

export type StorageErrorCode =
  | "NOT_FOUND"
  | "INVALID_INPUT"
  | "INVALID_JSON"
  | "INVALID_SNAPSHOT"
  | "UNSUPPORTED_SCHEMA_VERSION"
  | "MIGRATION_FAILED"
  | "PAYLOAD_TOO_LARGE"
  | "REVISION_CONFLICT"
  | "CORRUPT_STORED_DATA"
  | "QUOTA_EXCEEDED"
  | "STORAGE_UNAVAILABLE"
  | "DATABASE_VERSION_MISMATCH"
  | "UPGRADE_BLOCKED"
  | "STORAGE_TIMEOUT"
  | "TRANSACTION_ABORTED";

export interface StorageError {
  readonly code: StorageErrorCode;
  readonly message: string;
  readonly issues?: readonly SnapshotValidationIssue[];
  readonly expected_revision?: number;
  readonly actual_revision?: number;
  readonly byte_size?: number;
  readonly max_bytes?: number;
  readonly found_version?: number;
  readonly supported_version?: number;
  readonly cause_name?: string;
}

export interface LoadSnapshotResult<TPayload> {
  readonly snapshot: SnapshotEnvelope<TPayload> | null;
  readonly meta: BackupMetadata;
  readonly migrated_from_version: number | null;
}

export interface SaveOptions {
  readonly expected_revision?: number;
  readonly now?: IsoTimestamp;
}

export interface SaveResult {
  readonly revision: number;
  readonly meta: BackupMetadata;
  readonly changed: boolean;
}

export interface ExportOptions {
  readonly now?: IsoTimestamp;
  readonly local_date?: IsoDate;
  readonly record_export?: boolean;
}

export interface ExportedBackup {
  readonly json: string;
  readonly filename: string;
  readonly exported_at: IsoTimestamp;
  readonly revision: number;
  readonly byte_size: number;
  readonly meta: BackupMetadata;
  readonly metadata_updated: boolean;
}

export interface MarkExportedOptions {
  readonly expected_revision?: number;
  readonly now?: IsoTimestamp;
}

export interface MarkExportedResult {
  readonly meta: BackupMetadata;
  readonly metadata_updated: boolean;
}

export interface RawExportOptions {
  readonly local_date?: IsoDate;
}

export interface RawRecoveryExport {
  readonly json: string;
  readonly filename: string;
  readonly byte_size: number;
}

export interface ImportPreview<TSummary = unknown> {
  readonly incoming_schema_version: number;
  readonly migrated_from_version: number | null;
  readonly incoming_exported_at: IsoTimestamp;
  readonly incoming_summary: TSummary | null;
  readonly incoming_checksum: string;
  readonly normalized_defaults_applied: boolean;
  readonly current_state: CurrentStorageState;
  readonly current_schema_version: number | null;
  readonly current_revision: number;
  readonly current_last_modified_at: IsoTimestamp | null;
  readonly current_snapshot_exported_at: IsoTimestamp | null;
  readonly current_last_exported_at: IsoTimestamp | null;
  readonly current_unexported_change_count: number;
  readonly current_summary: TSummary | null;
  readonly has_existing_data: boolean;
  readonly is_identical_to_current: boolean;
  readonly is_incoming_older_than_current: boolean;
  readonly will_create_pre_import_backup: boolean;
}

export interface CommitImportOptions {
  readonly expected_revision?: number;
  readonly now?: IsoTimestamp;
  readonly skip_pre_import_backup?: boolean;
}

export interface CommitImportResult<TPayload> {
  readonly snapshot: SnapshotEnvelope<TPayload>;
  readonly meta: BackupMetadata;
  readonly migrated_from_version: number | null;
  readonly normalized_defaults_applied: boolean;
  readonly pre_import_backup_saved: boolean;
}

export interface PreImportBackupSummary<TSummary = unknown> {
  readonly kind: PreImportBackupKind;
  readonly saved_at: IsoTimestamp;
  readonly original_revision: number;
  readonly original_exported_at: IsoTimestamp;
  readonly original_last_modified_at: IsoTimestamp | null;
  readonly original_unexported_change_count: number;
  readonly summary: TSummary | null;
}

export interface RestoreBackupResult<TPayload> {
  readonly snapshot: SnapshotEnvelope<TPayload>;
  readonly meta: BackupMetadata;
  readonly migrated_from_version: number | null;
  readonly restored_from_kind: PreImportBackupKind;
  readonly swapped_backup_kind: PreImportBackupKind | null;
}

export interface ClearOptions {
  readonly expected_revision?: number;
}

export interface ApplyRemoteSnapshotOptions {
  readonly expected_local_revision?: number;
  readonly save_pre_import_backup?: boolean;
  readonly now?: IsoTimestamp;
}

export interface ApplyRemoteSnapshotResult<TPayload> {
  readonly snapshot: SnapshotEnvelope<TPayload>;
  readonly meta: BackupMetadata;
  readonly watermark: SyncWatermark;
  readonly pre_import_backup_saved: boolean;
}

export interface UpdateSyncWatermarkOptions {
  readonly expected_local_revision?: number;
}

export interface SavePreImportBackupOptions {
  readonly now?: IsoTimestamp;
}

export type StorageChangeEvent =
  | {
      readonly type: "SNAPSHOT_UPDATED";
      readonly source_tab_id: string;
      readonly revision: number;
      readonly cause: "save" | "import" | "restore_pre_import" | "migration" | "remote_sync";
    }
  | {
      readonly type: "METADATA_UPDATED";
      readonly source_tab_id: string;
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
      readonly source_tab_id: string;
      readonly revision: number;
    }
  | {
      readonly type: "DATABASE_VERSION_CHANGE";
      readonly old_version: number;
      readonly new_version: number | null;
    };

export type StorageChangeListener = (event: StorageChangeEvent) => void;

/**
 * Pluggable persistence boundary isolating storage engines (IndexedDB, in-memory, etc.)
 * from domain and UI code.
 */
export interface StorageAdapter<TPayload, TSummary = unknown> {
  readonly persistence_mode: PersistenceMode;

  load(): Promise<Result<LoadSnapshotResult<TPayload>, StorageError>>;
  save(
    snapshot: SnapshotEnvelope<TPayload>,
    options?: SaveOptions,
  ): Promise<Result<SaveResult, StorageError>>;
  clear(options?: ClearOptions): Promise<Result<void, StorageError>>;

  getMetadata(): Promise<Result<BackupMetadata, StorageError>>;
  dismissBackupNudge(now?: IsoTimestamp): Promise<Result<BackupMetadata, StorageError>>;

  exportJson(options?: ExportOptions): Promise<Result<ExportedBackup, StorageError>>;
  markExported(options?: MarkExportedOptions): Promise<Result<MarkExportedResult, StorageError>>;
  exportRawStoredJson(options?: RawExportOptions): Promise<Result<RawRecoveryExport, StorageError>>;

  previewImport(rawJson: string): Promise<Result<ImportPreview<TSummary>, StorageError>>;
  commitImport(
    rawJson: string,
    options?: CommitImportOptions,
  ): Promise<Result<CommitImportResult<TPayload>, StorageError>>;
  importJson(rawJson: string): Promise<Result<SnapshotEnvelope<TPayload>, StorageError>>;

  getPreImportBackupSummary(): Promise<
    Result<PreImportBackupSummary<TSummary> | null, StorageError>
  >;
  restorePreImportBackup(
    options?: SaveOptions,
  ): Promise<Result<RestoreBackupResult<TPayload>, StorageError>>;
  clearPreImportBackup(): Promise<Result<void, StorageError>>;

  getSyncWatermark(): Promise<Result<SyncWatermark | null, StorageError>>;
  applyRemoteSnapshot(
    snapshot: SnapshotEnvelope<TPayload>,
    watermark: Omit<SyncWatermark, "synced_local_revision" | "synced_payload_checksum">,
    options?: ApplyRemoteSnapshotOptions,
  ): Promise<Result<ApplyRemoteSnapshotResult<TPayload>, StorageError>>;
  updateSyncWatermark(
    watermark: SyncWatermark | null,
    options?: UpdateSyncWatermarkOptions,
  ): Promise<Result<BackupMetadata, StorageError>>;
  savePreImportBackup(
    snapshot: SnapshotEnvelope<TPayload>,
    options?: SavePreImportBackupOptions,
  ): Promise<Result<void, StorageError>>;

  subscribe(listener: StorageChangeListener): () => void;
  close(): void;
}

export interface StorageAdapterConfig<TPayload, TSummary = unknown> {
  readonly validatePayload: StructuredPayloadValidator<TPayload>;
  readonly normalizePayload?: PayloadNormalizer;
  readonly migrations?: SnapshotMigrationRegistry;
  readonly summarizePayload?: (payload: TPayload) => TSummary;
  readonly schemaVersion?: number;
  readonly maxJsonBytes?: number;
  readonly clock?: () => IsoTimestamp;
  readonly localDateClock?: () => IsoDate;
}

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
  StorageChangeEvent,
  StorageChangeListener,
  StorageError,
  StorageErrorCode,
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

export const CASAOPS_DB_NAME = "casaops";
export const CASAOPS_DB_VERSION = 2;
export const STORE_MEDIA = "media";

const DEFAULT_DB_NAME = CASAOPS_DB_NAME;
const DEFAULT_DB_VERSION = CASAOPS_DB_VERSION;
const DEFAULT_OPEN_BLOCKED_TIMEOUT_MS = 3000;
const DEFAULT_OPEN_TIMEOUT_MS = 5000;
const DEFAULT_TRANSACTION_TIMEOUT_MS = 10000;
const DEFAULT_MAX_JSON_BYTES = 10 * 1024 * 1024;
const MAX_MIGRATION_RETRIES = 2;

const STORE_SNAPSHOTS = "snapshots";
const STORE_META = "meta";
const STORE_ATTACHMENTS = "attachments";

const SNAPSHOT_KEY_CURRENT = "current";
const SNAPSHOT_KEY_PRE_IMPORT_BACKUP = "pre_import_backup";
const SNAPSHOT_KEY_PRE_MIGRATION_BACKUP = "pre_migration_backup";
const META_KEY_STATE = "state";
const META_KEY_SYNC_WATERMARK = "sync_watermark";

const BEST_EFFORT_EXPORT_ERROR_CODES = new Set<StorageErrorCode>([
  "QUOTA_EXCEEDED",
  "STORAGE_UNAVAILABLE",
  "TRANSACTION_ABORTED",
  "DATABASE_VERSION_MISMATCH",
  "UPGRADE_BLOCKED",
  "STORAGE_TIMEOUT",
]);

let fallbackTabIdCounter = 0;

export interface IndexedDbStorageAdapterOptions<TPayload, TSummary = unknown>
  extends StorageAdapterConfig<TPayload, TSummary> {
  readonly dbName?: string;
  readonly dbVersion?: number;
  readonly openBlockedTimeoutMs?: number;
  readonly openTimeoutMs?: number;
  readonly transactionTimeoutMs?: number;
  readonly indexedDB?: IDBFactory;
  readonly broadcastChannelFactory?: (name: string) => BroadcastChannel;
  readonly tabId?: string;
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

type WriteTxDecision<T> =
  | { readonly action: "commit"; readonly value: T }
  | { readonly action: "noop"; readonly value: T }
  | { readonly action: "abort"; readonly outcome: Result<T, StorageError> };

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

function generateTabId(): string {
  try {
    if (
      typeof globalThis !== "undefined" &&
      globalThis.crypto !== undefined &&
      typeof globalThis.crypto.randomUUID === "function"
    ) {
      return globalThis.crypto.randomUUID();
    }
  } catch {
    // Fallback to deterministic local counter if crypto.randomUUID is unavailable
  }
  fallbackTabIdCounter += 1;
  return `casaops-tab-${Date.now()}-${fallbackTabIdCounter}`;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isOptionsObjectOrUndefined(value: unknown): boolean {
  return value === undefined || isPlainObject(value);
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

function extractErrorName(error: unknown): string | undefined {
  if (error !== null && typeof error === "object" && "name" in error) {
    const name = (error as { readonly name: unknown }).name;
    if (typeof name === "string" && name.length > 0) {
      return name;
    }
  }
  return undefined;
}

function extractErrorMessage(error: unknown, fallback: string): string {
  if (error !== null && typeof error === "object" && "message" in error) {
    const message = (error as { readonly message: unknown }).message;
    if (typeof message === "string" && message.length > 0) {
      return message;
    }
  }
  return fallback;
}

function mapIdbError(
  requestError: unknown,
  txError: unknown,
  context: "open" | "transaction",
): StorageError {
  const reqName = extractErrorName(requestError);
  const txName = extractErrorName(txError);

  if (reqName === "QuotaExceededError" || txName === "QuotaExceededError") {
    const source = reqName === "QuotaExceededError" ? requestError : txError;
    return {
      code: "QUOTA_EXCEEDED",
      message: extractErrorMessage(source, "Browser storage quota exceeded."),
      cause_name: "QuotaExceededError",
    };
  }

  const primary = requestError ?? txError;
  const primaryName = extractErrorName(primary);
  const fallbackMessage =
    context === "open"
      ? "IndexedDB could not be opened."
      : "IndexedDB transaction failed or was aborted.";
  const message = extractErrorMessage(primary, fallbackMessage);

  if (primaryName === "VersionError") {
    return {
      code: "DATABASE_VERSION_MISMATCH",
      message,
      cause_name: "VersionError",
    };
  }

  if (
    primaryName === "SecurityError" ||
    primaryName === "InvalidStateError" ||
    primaryName === "UnknownError" ||
    primaryName === "NotFoundError"
  ) {
    return {
      code: "STORAGE_UNAVAILABLE",
      message,
      cause_name: primaryName,
    };
  }

  if (
    primaryName === "AbortError" ||
    primaryName === "TransactionInactiveError" ||
    primaryName === "ConstraintError" ||
    primaryName === "DataError" ||
    primaryName === "ReadOnlyError"
  ) {
    return {
      code: "TRANSACTION_ABORTED",
      message,
      cause_name: primaryName,
    };
  }

  return {
    code: context === "open" ? "STORAGE_UNAVAILABLE" : "TRANSACTION_ABORTED",
    message,
    ...(primaryName !== undefined ? { cause_name: primaryName } : {}),
  };
}

function parseBroadcastEvent(raw: unknown): StorageChangeEvent | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  if (typeof raw.source_tab_id !== "string" || !isNonNegativeSafeInteger(raw.revision)) {
    return null;
  }
  if (
    raw.type === "SNAPSHOT_UPDATED" &&
    (raw.cause === "save" ||
      raw.cause === "import" ||
      raw.cause === "restore_pre_import" ||
      raw.cause === "migration" ||
      raw.cause === "remote_sync")
  ) {
    return {
      type: "SNAPSHOT_UPDATED",
      source_tab_id: raw.source_tab_id,
      revision: raw.revision,
      cause: raw.cause,
    };
  }
  if (
    raw.type === "METADATA_UPDATED" &&
    (raw.cause === "export" ||
      raw.cause === "nudge_dismissed" ||
      raw.cause === "pre_import_backup_cleared" ||
      raw.cause === "sync_watermark_updated" ||
      raw.cause === "pre_import_backup_saved")
  ) {
    return {
      type: "METADATA_UPDATED",
      source_tab_id: raw.source_tab_id,
      revision: raw.revision,
      cause: raw.cause,
    };
  }
  if (raw.type === "STORAGE_CLEARED") {
    return {
      type: "STORAGE_CLEARED",
      source_tab_id: raw.source_tab_id,
      revision: raw.revision,
    };
  }
  return null;
}

function validateOptions<TPayload, TSummary>(
  options: IndexedDbStorageAdapterOptions<TPayload, TSummary>,
): StorageError | null {
  if (typeof options !== "object" || options === null) {
    return {
      code: "INVALID_INPUT",
      message: "IndexedDbStorageAdapterOptions must be a non-null object.",
    };
  }
  if (typeof options.validatePayload !== "function") {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.validatePayload must be a function.",
    };
  }
  if (options.normalizePayload !== undefined && typeof options.normalizePayload !== "function") {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.normalizePayload must be a function when provided.",
    };
  }
  if (options.migrations !== undefined && !Array.isArray(options.migrations)) {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.migrations must be an array when provided.",
    };
  }
  if (options.summarizePayload !== undefined && typeof options.summarizePayload !== "function") {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.summarizePayload must be a function when provided.",
    };
  }
  if (options.schemaVersion !== undefined && !isPositiveSafeInteger(options.schemaVersion)) {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.schemaVersion must be a positive safe integer.",
    };
  }
  if (options.maxJsonBytes !== undefined && !isPositiveSafeInteger(options.maxJsonBytes)) {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.maxJsonBytes must be a positive safe integer.",
    };
  }
  if (options.clock !== undefined && typeof options.clock !== "function") {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.clock must be a function when provided.",
    };
  }
  if (options.localDateClock !== undefined && typeof options.localDateClock !== "function") {
    return {
      code: "INVALID_INPUT",
      message: "StorageAdapterConfig.localDateClock must be a function when provided.",
    };
  }
  if (
    options.dbName !== undefined &&
    (typeof options.dbName !== "string" || options.dbName.trim().length === 0)
  ) {
    return {
      code: "INVALID_INPUT",
      message: "IndexedDbStorageAdapterOptions.dbName must be a non-empty string when provided.",
    };
  }
  if (options.dbVersion !== undefined && !isPositiveSafeInteger(options.dbVersion)) {
    return {
      code: "INVALID_INPUT",
      message: "IndexedDbStorageAdapterOptions.dbVersion must be a positive safe integer.",
    };
  }
  if (
    options.openBlockedTimeoutMs !== undefined &&
    !isPositiveSafeInteger(options.openBlockedTimeoutMs)
  ) {
    return {
      code: "INVALID_INPUT",
      message:
        "IndexedDbStorageAdapterOptions.openBlockedTimeoutMs must be a positive safe integer.",
    };
  }
  if (options.openTimeoutMs !== undefined && !isPositiveSafeInteger(options.openTimeoutMs)) {
    return {
      code: "INVALID_INPUT",
      message: "IndexedDbStorageAdapterOptions.openTimeoutMs must be a positive safe integer.",
    };
  }
  if (
    options.transactionTimeoutMs !== undefined &&
    !isPositiveSafeInteger(options.transactionTimeoutMs)
  ) {
    return {
      code: "INVALID_INPUT",
      message:
        "IndexedDbStorageAdapterOptions.transactionTimeoutMs must be a positive safe integer.",
    };
  }
  if (
    options.broadcastChannelFactory !== undefined &&
    typeof options.broadcastChannelFactory !== "function"
  ) {
    return {
      code: "INVALID_INPUT",
      message:
        "IndexedDbStorageAdapterOptions.broadcastChannelFactory must be a function when provided.",
    };
  }
  if (
    options.tabId !== undefined &&
    (typeof options.tabId !== "string" || options.tabId.trim().length === 0)
  ) {
    return {
      code: "INVALID_INPUT",
      message: "IndexedDbStorageAdapterOptions.tabId must be a non-empty string when provided.",
    };
  }
  return null;
}

/**
 * Persistent browser IndexedDB implementation of StorageAdapter featuring atomic whole-snapshot
 * transactions, multi-tab BroadcastChannel coordination, PWA upgrade lifecycle handling,
 * optimistic concurrency guards, and best-effort backup export resilience.
 */
export class IndexedDbStorageAdapter<TPayload, TSummary = unknown>
  implements StorageAdapter<TPayload, TSummary>
{
  readonly persistence_mode: PersistenceMode = "persistent";

  private readonly configError: StorageError | null;
  private readonly validatePayloadFn: StructuredPayloadValidator<TPayload>;
  private readonly normalizePayloadFn?: PayloadNormalizer;
  private readonly migrations: SnapshotMigrationRegistry;
  private readonly summarizePayloadFn?: (payload: TPayload) => TSummary;
  private readonly schemaVersion: number;
  private readonly maxJsonBytes: number;
  private readonly clockFn: () => IsoTimestamp;
  private readonly localDateClockFn: () => IsoDate;

  private readonly dbName: string;
  private readonly dbVersion: number;
  private readonly openBlockedTimeoutMs: number;
  private readonly openTimeoutMs: number;
  private readonly transactionTimeoutMs: number;
  private readonly hasExplicitIndexedDb: boolean;
  private readonly explicitIndexedDb: IDBFactory | null | undefined;
  private readonly tabId: string;

  private readonly listeners = new Set<StorageChangeListener>();
  private readonly pendingCancelCallbacks = new Set<() => void>();
  private channel: BroadcastChannel | null = null;
  private db: IDBDatabase | null = null;
  private dbPromise: Promise<Result<IDBDatabase, StorageError>> | null = null;
  private activeOpCount = 0;
  private releaseWhenIdle = false;
  private removeLifecycleListeners: (() => void) | null = null;
  private closed = false;

  constructor(options: IndexedDbStorageAdapterOptions<TPayload, TSummary>) {
    this.configError = validateOptions(options);

    const safeOptions =
      typeof options === "object" && options !== null
        ? options
        : ({} as Partial<IndexedDbStorageAdapterOptions<TPayload, TSummary>>);

    this.validatePayloadFn =
      typeof safeOptions.validatePayload === "function"
        ? safeOptions.validatePayload
        : () => err([{ code: "INVALID_TYPE", path: "", message: "Invalid payload validator." }]);
    if (typeof safeOptions.normalizePayload === "function") {
      this.normalizePayloadFn = safeOptions.normalizePayload;
    }
    this.migrations = Array.isArray(safeOptions.migrations) ? safeOptions.migrations : [];
    if (typeof safeOptions.summarizePayload === "function") {
      this.summarizePayloadFn = safeOptions.summarizePayload;
    }
    this.schemaVersion = isPositiveSafeInteger(safeOptions.schemaVersion)
      ? safeOptions.schemaVersion
      : SCHEMA_VERSION;
    this.maxJsonBytes = isPositiveSafeInteger(safeOptions.maxJsonBytes)
      ? safeOptions.maxJsonBytes
      : DEFAULT_MAX_JSON_BYTES;
    this.clockFn = typeof safeOptions.clock === "function" ? safeOptions.clock : defaultClock;
    this.localDateClockFn =
      typeof safeOptions.localDateClock === "function"
        ? safeOptions.localDateClock
        : defaultLocalDateClock;

    this.dbName =
      typeof safeOptions.dbName === "string" && safeOptions.dbName.trim().length > 0
        ? safeOptions.dbName
        : DEFAULT_DB_NAME;
    this.dbVersion = isPositiveSafeInteger(safeOptions.dbVersion)
      ? safeOptions.dbVersion
      : DEFAULT_DB_VERSION;
    this.openBlockedTimeoutMs = isPositiveSafeInteger(safeOptions.openBlockedTimeoutMs)
      ? safeOptions.openBlockedTimeoutMs
      : DEFAULT_OPEN_BLOCKED_TIMEOUT_MS;
    this.openTimeoutMs = isPositiveSafeInteger(safeOptions.openTimeoutMs)
      ? safeOptions.openTimeoutMs
      : DEFAULT_OPEN_TIMEOUT_MS;
    this.transactionTimeoutMs = isPositiveSafeInteger(safeOptions.transactionTimeoutMs)
      ? safeOptions.transactionTimeoutMs
      : DEFAULT_TRANSACTION_TIMEOUT_MS;

    this.hasExplicitIndexedDb = "indexedDB" in safeOptions && safeOptions.indexedDB !== undefined;
    this.explicitIndexedDb = safeOptions.indexedDB;
    this.tabId =
      typeof safeOptions.tabId === "string" && safeOptions.tabId.trim().length > 0
        ? safeOptions.tabId
        : generateTabId();

    if (this.configError === null) {
      this.initBroadcastChannel(safeOptions.broadcastChannelFactory);
      this.initLifecycleListeners();
    }
  }

  private isDocumentHidden(): boolean {
    return (
      typeof globalThis !== "undefined" &&
      typeof globalThis.document !== "undefined" &&
      globalThis.document.visibilityState === "hidden"
    );
  }

  private releaseCachedConnection(): void {
    const dbToClose = this.db;
    this.db = null;
    this.dbPromise = null;
    if (dbToClose !== null) {
      try {
        dbToClose.close();
      } catch {
        // Ignore IDBDatabase close failures during lifecycle release
      }
    }
  }

  private initLifecycleListeners(): void {
    if (typeof globalThis === "undefined") {
      return;
    }

    const doc =
      typeof globalThis.document !== "undefined" &&
      typeof globalThis.document.addEventListener === "function"
        ? globalThis.document
        : null;
    const win =
      typeof globalThis.window !== "undefined" &&
      typeof globalThis.window.addEventListener === "function"
        ? globalThis.window
        : null;

    if (doc === null && win === null) {
      return;
    }

    const handleVisibilityChange = (): void => {
      if (this.closed) {
        return;
      }
      if (this.isDocumentHidden()) {
        if (this.activeOpCount === 0) {
          this.releaseCachedConnection();
        } else {
          this.releaseWhenIdle = true;
        }
      } else {
        this.releaseWhenIdle = false;
      }
    };

    const handleBackgroundFreeze = (): void => {
      if (this.closed) {
        return;
      }
      // W3C IndexedDB spec guarantees db.close() lets already-started transactions finish
      // while immediately releasing the handle so mobile browser freeze/bfcache won't stall other tabs.
      if (this.db !== null) {
        this.releaseCachedConnection();
      }
      this.releaseWhenIdle = this.activeOpCount > 0;
    };

    const handleResume = (): void => {
      if (this.closed) {
        return;
      }
      this.releaseWhenIdle = false;
    };

    doc?.addEventListener("visibilitychange", handleVisibilityChange);
    doc?.addEventListener("freeze", handleBackgroundFreeze);
    doc?.addEventListener("resume", handleResume);
    win?.addEventListener("pagehide", handleBackgroundFreeze);
    win?.addEventListener("pageshow", handleResume);

    this.removeLifecycleListeners = () => {
      doc?.removeEventListener("visibilitychange", handleVisibilityChange);
      doc?.removeEventListener("freeze", handleBackgroundFreeze);
      doc?.removeEventListener("resume", handleResume);
      win?.removeEventListener("pagehide", handleBackgroundFreeze);
      win?.removeEventListener("pageshow", handleResume);
    };
  }

  private initBroadcastChannel(factory?: (name: string) => BroadcastChannel): void {
    const channelName = `casaops-storage:${this.dbName}`;
    try {
      if (typeof factory === "function") {
        this.channel = factory(channelName);
      } else if (
        typeof globalThis !== "undefined" &&
        typeof globalThis.BroadcastChannel === "function"
      ) {
        this.channel = new globalThis.BroadcastChannel(channelName);
      }
    } catch {
      this.channel = null;
      return;
    }

    if (this.channel !== null) {
      this.channel.onmessage = (event: MessageEvent) => {
        if (this.closed) {
          return;
        }
        const parsed = parseBroadcastEvent(event.data);
        if (parsed === null || parsed.type === "DATABASE_VERSION_CHANGE") {
          return;
        }
        if (parsed.source_tab_id === this.tabId) {
          return;
        }
        this.emitLocalEvent(parsed);
      };
    }
  }

  private emitLocalEvent(event: StorageChangeEvent): void {
    if (this.closed) {
      return;
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // Isolate listener failures so other subscribers and storage operations continue safely
      }
    }
  }

  private postBroadcast(
    event: Exclude<StorageChangeEvent, { readonly type: "DATABASE_VERSION_CHANGE" }>,
  ): void {
    if (this.closed || this.channel === null) {
      return;
    }
    try {
      this.channel.postMessage(event);
    } catch {
      // Ignore postMessage failures on detached/closed channels
    }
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
    this.activeOpCount += 1;
    try {
      return await operation();
    } catch (error) {
      return err(mapIdbError(error, null, "open"));
    } finally {
      this.activeOpCount -= 1;
      if (
        this.activeOpCount === 0 &&
        !this.closed &&
        (this.releaseWhenIdle || this.isDocumentHidden())
      ) {
        this.releaseWhenIdle = false;
        this.releaseCachedConnection();
      }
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
      const causeName = extractErrorName(error);
      const message = extractErrorMessage(error, "Failed to resolve ISO timestamp from clock.");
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
      const causeName = extractErrorName(error);
      const message = extractErrorMessage(error, "Failed to resolve local date from clock.");
      return err({
        code: "INVALID_INPUT",
        message,
        ...(causeName !== undefined ? { cause_name: causeName } : {}),
      });
    }
  }

  private resolveIndexedDbFactory(): IDBFactory | null {
    const candidate = this.hasExplicitIndexedDb
      ? this.explicitIndexedDb
      : typeof globalThis !== "undefined"
        ? globalThis.indexedDB
        : undefined;
    if (
      candidate === null ||
      candidate === undefined ||
      typeof candidate !== "object" ||
      typeof candidate.open !== "function"
    ) {
      return null;
    }
    return candidate;
  }

  private clearCachedConnection(targetDb?: IDBDatabase): void {
    if (targetDb === undefined || this.db === targetDb) {
      this.db = null;
    }
    this.dbPromise = null;
  }

  private openDatabase(): Promise<Result<IDBDatabase, StorageError>> {
    if (this.closed) {
      return Promise.resolve(
        err({
          code: "STORAGE_UNAVAILABLE",
          message: "Storage adapter has been closed.",
        }),
      );
    }

    if (this.db !== null) {
      return Promise.resolve(ok(this.db));
    }

    if (this.dbPromise !== null) {
      return this.dbPromise;
    }

    const idbFactory = this.resolveIndexedDbFactory();
    if (idbFactory === null) {
      return Promise.resolve(
        err({
          code: "STORAGE_UNAVAILABLE",
          message: "IndexedDB is not available in this environment.",
        }),
      );
    }

    let openRequest: IDBOpenDBRequest;
    try {
      openRequest = idbFactory.open(this.dbName, this.dbVersion);
    } catch (error) {
      return Promise.resolve(err(mapIdbError(error, null, "open")));
    }

    const openPromise = new Promise<Result<IDBDatabase, StorageError>>((resolve) => {
      let settled = false;
      let timedOutOrClosed = false;
      let blockedTimer: ReturnType<typeof setTimeout> | null = null;
      let openTimer: ReturnType<typeof setTimeout> | null = null;
      let upgradeError: unknown = null;

      const clearBlockedTimer = (): void => {
        if (blockedTimer !== null) {
          clearTimeout(blockedTimer);
          blockedTimer = null;
        }
      };

      const clearOpenTimer = (): void => {
        if (openTimer !== null) {
          clearTimeout(openTimer);
          openTimer = null;
        }
      };

      const armOpenTimer = (durationMs: number): void => {
        clearOpenTimer();
        openTimer = setTimeout(() => {
          openTimer = null;
          if (settled) {
            return;
          }
          timedOutOrClosed = true;
          finish(
            err({
              code: "STORAGE_TIMEOUT",
              message: `Opening IndexedDB "${this.dbName}" v${this.dbVersion} timed out after ${durationMs}ms.`,
            }),
          );
        }, durationMs);
      };

      const cancelOnClose = (): void => {
        timedOutOrClosed = true;
        clearBlockedTimer();
        clearOpenTimer();
        finish(
          err({
            code: "STORAGE_UNAVAILABLE",
            message: "Storage adapter has been closed.",
          }),
        );
      };

      const finish = (result: Result<IDBDatabase, StorageError>): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearBlockedTimer();
        clearOpenTimer();
        this.pendingCancelCallbacks.delete(cancelOnClose);
        if (!result.ok && this.dbPromise === openPromise) {
          this.dbPromise = null;
        }
        resolve(result);
      };

      this.pendingCancelCallbacks.add(cancelOnClose);
      armOpenTimer(this.openTimeoutMs);

      openRequest.onupgradeneeded = () => {
        clearBlockedTimer();
        if (!settled && !timedOutOrClosed && !this.closed) {
          armOpenTimer(Math.max(this.openTimeoutMs, this.transactionTimeoutMs));
        }
        try {
          const upgradeDb = openRequest.result;
          if (!upgradeDb.objectStoreNames.contains(STORE_SNAPSHOTS)) {
            upgradeDb.createObjectStore(STORE_SNAPSHOTS);
          }
          if (!upgradeDb.objectStoreNames.contains(STORE_META)) {
            upgradeDb.createObjectStore(STORE_META);
          }
          if (!upgradeDb.objectStoreNames.contains(STORE_ATTACHMENTS)) {
            upgradeDb.createObjectStore(STORE_ATTACHMENTS);
          }
          if (this.dbVersion >= 2 && !upgradeDb.objectStoreNames.contains(STORE_MEDIA)) {
            upgradeDb.createObjectStore(STORE_MEDIA);
          }
        } catch (error) {
          upgradeError = error;
          try {
            openRequest.transaction?.abort();
          } catch {
            // Transaction may already be aborting
          }
        }
      };

      openRequest.onblocked = () => {
        if (settled || timedOutOrClosed || this.closed) {
          return;
        }
        clearOpenTimer();
        if (blockedTimer !== null) {
          return;
        }
        blockedTimer = setTimeout(() => {
          blockedTimer = null;
          if (settled) {
            return;
          }
          timedOutOrClosed = true;
          finish(
            err({
              code: "UPGRADE_BLOCKED",
              message: `Opening IndexedDB "${this.dbName}" v${this.dbVersion} was blocked for ${this.openBlockedTimeoutMs}ms by another open connection.`,
            }),
          );
        }, this.openBlockedTimeoutMs);
      };

      openRequest.onsuccess = () => {
        clearBlockedTimer();
        clearOpenTimer();
        const openedDb = openRequest.result;

        if (settled || timedOutOrClosed || this.closed) {
          try {
            openedDb.close();
          } catch {
            // Ignore close failure on late handle
          }
          if (!settled) {
            finish(
              err({
                code: "STORAGE_UNAVAILABLE",
                message: "Storage adapter has been closed.",
              }),
            );
          }
          return;
        }

        openedDb.onversionchange = (event: IDBVersionChangeEvent) => {
          try {
            openedDb.close();
          } catch {
            // Ignore close failure during versionchange
          }
          this.clearCachedConnection(openedDb);
          this.emitLocalEvent({
            type: "DATABASE_VERSION_CHANGE",
            old_version: event.oldVersion,
            new_version: event.newVersion,
          });
        };

        openedDb.onclose = () => {
          this.clearCachedConnection(openedDb);
        };

        this.db = openedDb;
        finish(ok(openedDb));
      };

      openRequest.onerror = () => {
        clearBlockedTimer();
        clearOpenTimer();
        const reqErr = upgradeError ?? openRequest.error;
        const txErr = openRequest.transaction?.error ?? null;
        finish(err(mapIdbError(reqErr, txErr, "open")));
      };
    });

    this.dbPromise = openPromise;
    return openPromise;
  }

  private createTransactionTimeoutGuard<T>(
    db: IDBDatabase,
    tx: IDBTransaction,
    finish: (result: Result<T, StorageError>) => void,
  ): () => void {
    let txTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = (): void => {
      if (txTimer !== null) {
        clearTimeout(txTimer);
        txTimer = null;
      }
      this.pendingCancelCallbacks.delete(cancelOnClose);
    };

    const cancelOnClose = (): void => {
      cleanup();
      finish(
        err({
          code: "STORAGE_UNAVAILABLE",
          message: "Storage adapter has been closed.",
        }),
      );
      try {
        tx.abort();
      } catch {
        // Ignore abort failure during adapter close
      }
    };

    this.pendingCancelCallbacks.add(cancelOnClose);
    txTimer = setTimeout(() => {
      txTimer = null;
      this.pendingCancelCallbacks.delete(cancelOnClose);
      this.clearCachedConnection(db);
      finish(
        err({
          code: "STORAGE_TIMEOUT",
          message: `IndexedDB transaction on "${this.dbName}" timed out after ${this.transactionTimeoutMs}ms.`,
        }),
      );
      try {
        tx.abort();
      } catch {
        // Ignore abort failure on stalled transaction
      }
      try {
        db.close();
      } catch {
        // Ignore close failure on stalled handle
      }
    }, this.transactionTimeoutMs);

    return cleanup;
  }

  private readSnapshotAndMeta(
    db: IDBDatabase,
  ): Promise<Result<{ readonly rawCurrent: unknown; readonly rawMeta: unknown }, StorageError>> {
    return new Promise((resolve) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction([STORE_SNAPSHOTS, STORE_META], "readonly");
      } catch (error) {
        if (extractErrorName(error) === "InvalidStateError") {
          this.clearCachedConnection(db);
        }
        resolve(err(mapIdbError(error, null, "transaction")));
        return;
      }

      let settled = false;
      let rawCurrent: unknown;
      let rawMeta: unknown;
      let requestError: unknown = null;
      let clearTxGuard: () => void = () => {};

      const finish = (
        result: Result<{ readonly rawCurrent: unknown; readonly rawMeta: unknown }, StorageError>,
      ): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTxGuard();
        resolve(result);
      };

      clearTxGuard = this.createTransactionTimeoutGuard(db, tx, finish);

      const recordReqError = (errObj: unknown): void => {
        if (requestError === null || extractErrorName(errObj) === "QuotaExceededError") {
          requestError = errObj;
        }
      };

      tx.oncomplete = () => {
        finish(ok({ rawCurrent, rawMeta }));
      };
      tx.onerror = () => {
        recordReqError(tx.error);
      };
      tx.onabort = () => {
        finish(err(mapIdbError(requestError, tx.error, "transaction")));
      };

      try {
        const snapshotsStore = tx.objectStore(STORE_SNAPSHOTS);
        const metaStore = tx.objectStore(STORE_META);

        const currentReq = snapshotsStore.get(SNAPSHOT_KEY_CURRENT);
        currentReq.onsuccess = () => {
          rawCurrent = currentReq.result;
        };
        currentReq.onerror = () => {
          recordReqError(currentReq.error);
        };

        const metaReq = metaStore.get(META_KEY_STATE);
        metaReq.onsuccess = () => {
          rawMeta = metaReq.result;
        };
        metaReq.onerror = () => {
          recordReqError(metaReq.error);
        };
      } catch (error) {
        try {
          tx.abort();
        } catch {
          // Ignore abort failure
        }
        finish(err(mapIdbError(error, tx.error, "transaction")));
      }
    });
  }

  private readSnapshotSlotWithPresence(
    db: IDBDatabase,
    key: string,
  ): Promise<Result<{ readonly exists: boolean; readonly value: unknown }, StorageError>> {
    return new Promise((resolve) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction([STORE_SNAPSHOTS], "readonly");
      } catch (error) {
        if (extractErrorName(error) === "InvalidStateError") {
          this.clearCachedConnection(db);
        }
        resolve(err(mapIdbError(error, null, "transaction")));
        return;
      }

      let settled = false;
      let exists = false;
      let value: unknown;
      let requestError: unknown = null;
      let clearTxGuard: () => void = () => {};

      const finish = (
        result: Result<{ readonly exists: boolean; readonly value: unknown }, StorageError>,
      ): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTxGuard();
        resolve(result);
      };

      clearTxGuard = this.createTransactionTimeoutGuard(db, tx, finish);

      const recordReqError = (errObj: unknown): void => {
        if (requestError === null || extractErrorName(errObj) === "QuotaExceededError") {
          requestError = errObj;
        }
      };

      tx.oncomplete = () => {
        finish(ok({ exists, value }));
      };
      tx.onerror = () => {
        recordReqError(tx.error);
      };
      tx.onabort = () => {
        finish(err(mapIdbError(requestError, tx.error, "transaction")));
      };

      try {
        const snapshotsStore = tx.objectStore(STORE_SNAPSHOTS);

        const keyReq = snapshotsStore.getKey(key);
        keyReq.onsuccess = () => {
          exists = keyReq.result !== undefined;
        };
        keyReq.onerror = () => {
          recordReqError(keyReq.error);
        };

        const valReq = snapshotsStore.get(key);
        valReq.onsuccess = () => {
          value = valReq.result;
        };
        valReq.onerror = () => {
          recordReqError(valReq.error);
        };
      } catch (error) {
        try {
          tx.abort();
        } catch {
          // Ignore abort failure
        }
        finish(err(mapIdbError(error, tx.error, "transaction")));
      }
    });
  }

  private readSyncWatermark(db: IDBDatabase): Promise<Result<unknown, StorageError>> {
    return new Promise((resolve) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction([STORE_META], "readonly");
      } catch (error) {
        if (extractErrorName(error) === "InvalidStateError") {
          this.clearCachedConnection(db);
        }
        resolve(err(mapIdbError(error, null, "transaction")));
        return;
      }

      let settled = false;
      let rawWatermark: unknown;
      let requestError: unknown = null;
      let clearTxGuard: () => void = () => {};

      const finish = (result: Result<unknown, StorageError>): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTxGuard();
        resolve(result);
      };

      clearTxGuard = this.createTransactionTimeoutGuard(db, tx, finish);

      const recordReqError = (errObj: unknown): void => {
        if (requestError === null || extractErrorName(errObj) === "QuotaExceededError") {
          requestError = errObj;
        }
      };

      tx.oncomplete = () => {
        finish(ok(rawWatermark));
      };
      tx.onerror = () => {
        recordReqError(tx.error);
      };
      tx.onabort = () => {
        finish(err(mapIdbError(requestError, tx.error, "transaction")));
      };

      try {
        const metaStore = tx.objectStore(STORE_META);
        const wmReq = metaStore.get(META_KEY_SYNC_WATERMARK);
        wmReq.onsuccess = () => {
          rawWatermark = wmReq.result;
        };
        wmReq.onerror = () => {
          recordReqError(wmReq.error);
        };
      } catch (error) {
        try {
          tx.abort();
        } catch {
          // Ignore abort failure
        }
        finish(err(mapIdbError(error, tx.error, "transaction")));
      }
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

  /**
   * Executes a single atomic `readwrite` transaction on `["snapshots", "meta"]`.
   * Reads `snapshots["current"]`, `snapshots["pre_import_backup"]`, `pre_import_backup` key presence,
   * and `meta["state"]`, then invokes `decide` synchronously inside the IDB callback chain so no
   * async microtasks or Web Crypto awaits ever occur while the transaction is open.
   */
  private runAtomicWriteTransaction<T>(
    db: IDBDatabase,
    decide: (
      reads: {
        readonly rawCurrent: unknown;
        readonly rawPreImportBackup: unknown;
        readonly hasPreImportBackup: boolean;
        readonly rawMeta: unknown;
      },
      stores: {
        readonly putSnapshot: (key: string, value: unknown) => void;
        readonly deleteSnapshot: (key: string) => void;
        readonly putMeta: (value: BackupMetadata) => void;
        readonly putSyncWatermark: (value: SyncWatermark) => void;
        readonly deleteSyncWatermark: () => void;
      },
    ) => WriteTxDecision<T>,
  ): Promise<Result<T, StorageError>> {
    return new Promise((resolve) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction([STORE_SNAPSHOTS, STORE_META], "readwrite");
      } catch (error) {
        if (extractErrorName(error) === "InvalidStateError") {
          this.clearCachedConnection(db);
        }
        resolve(err(mapIdbError(error, null, "transaction")));
        return;
      }

      let settled = false;
      let requestError: unknown = null;
      let intentionalOutcome: Result<T, StorageError> | null = null;
      let commitValue:
        | { readonly hasValue: true; readonly value: T }
        | { readonly hasValue: false } = { hasValue: false };

      let rawCurrent: unknown;
      let rawPreImportBackup: unknown;
      let hasPreImportBackup = false;
      let rawMeta: unknown;
      let remainingReads = 4;
      let clearTxGuard: () => void = () => {};

      const finish = (result: Result<T, StorageError>): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTxGuard();
        resolve(result);
      };

      clearTxGuard = this.createTransactionTimeoutGuard(db, tx, finish);

      const recordReqError = (errObj: unknown): void => {
        if (requestError === null || extractErrorName(errObj) === "QuotaExceededError") {
          requestError = errObj;
        }
      };

      tx.oncomplete = () => {
        if (commitValue.hasValue) {
          finish(ok(commitValue.value));
          return;
        }
        if (intentionalOutcome !== null) {
          finish(intentionalOutcome);
          return;
        }
        finish(
          err({
            code: "TRANSACTION_ABORTED",
            message: "Transaction completed without producing a result.",
          }),
        );
      };

      tx.onerror = () => {
        recordReqError(tx.error);
      };

      tx.onabort = () => {
        if (intentionalOutcome !== null) {
          finish(intentionalOutcome);
          return;
        }
        finish(err(mapIdbError(requestError, tx.error, "transaction")));
      };

      let snapshotsStore: IDBObjectStore;
      let metaStore: IDBObjectStore;
      try {
        snapshotsStore = tx.objectStore(STORE_SNAPSHOTS);
        metaStore = tx.objectStore(STORE_META);
      } catch (error) {
        try {
          tx.abort();
        } catch {
          // Ignore abort failure
        }
        finish(err(mapIdbError(error, tx.error, "transaction")));
        return;
      }

      const trackWriteRequest = (req: IDBRequest): void => {
        req.onerror = () => {
          recordReqError(req.error);
        };
      };

      const onReadCompleted = (): void => {
        remainingReads -= 1;
        if (remainingReads > 0 || settled) {
          return;
        }
        try {
          const decision = decide(
            { rawCurrent, rawPreImportBackup, hasPreImportBackup, rawMeta },
            {
              putSnapshot: (key, value) => {
                trackWriteRequest(snapshotsStore.put(value, key));
              },
              deleteSnapshot: (key) => {
                trackWriteRequest(snapshotsStore.delete(key));
              },
              putMeta: (value) => {
                trackWriteRequest(metaStore.put(value, META_KEY_STATE));
              },
              putSyncWatermark: (value) => {
                trackWriteRequest(metaStore.put(value, META_KEY_SYNC_WATERMARK));
              },
              deleteSyncWatermark: () => {
                trackWriteRequest(metaStore.delete(META_KEY_SYNC_WATERMARK));
              },
            },
          );

          if (decision.action === "abort") {
            intentionalOutcome = decision.outcome;
            try {
              tx.abort();
            } catch {
              finish(decision.outcome);
            }
            return;
          }

          commitValue = { hasValue: true, value: decision.value };
        } catch (error) {
          recordReqError(error);
          try {
            tx.abort();
          } catch {
            finish(err(mapIdbError(error, tx.error, "transaction")));
          }
        }
      };

      try {
        const currentReq = snapshotsStore.get(SNAPSHOT_KEY_CURRENT);
        currentReq.onsuccess = () => {
          rawCurrent = currentReq.result;
          onReadCompleted();
        };
        currentReq.onerror = () => {
          recordReqError(currentReq.error);
        };

        const backupReq = snapshotsStore.get(SNAPSHOT_KEY_PRE_IMPORT_BACKUP);
        backupReq.onsuccess = () => {
          rawPreImportBackup = backupReq.result;
          onReadCompleted();
        };
        backupReq.onerror = () => {
          recordReqError(backupReq.error);
        };

        const backupKeyReq = snapshotsStore.getKey(SNAPSHOT_KEY_PRE_IMPORT_BACKUP);
        backupKeyReq.onsuccess = () => {
          hasPreImportBackup = backupKeyReq.result !== undefined;
          onReadCompleted();
        };
        backupKeyReq.onerror = () => {
          recordReqError(backupKeyReq.error);
        };

        const metaReq = metaStore.get(META_KEY_STATE);
        metaReq.onsuccess = () => {
          rawMeta = metaReq.result;
          onReadCompleted();
        };
        metaReq.onerror = () => {
          recordReqError(metaReq.error);
        };
      } catch (error) {
        recordReqError(error);
        try {
          tx.abort();
        } catch {
          // Ignore abort failure
        }
        finish(err(mapIdbError(error, tx.error, "transaction")));
      }
    });
  }

  private async resolveCurrentMetaWithHealing(db: IDBDatabase): Promise<
    Result<
      {
        readonly meta: BackupMetadata;
        readonly healed: boolean;
        readonly hasCurrentSnapshot: boolean;
      },
      StorageError
    >
  > {
    const readRes = await this.readSnapshotAndMeta(db);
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
    return this.runSafe<LoadSnapshotResult<TPayload>>(async () => {
      let lastReadRevision = 0;
      let lastLiveRevision = 0;

      for (let attempt = 0; attempt <= MAX_MIGRATION_RETRIES; attempt += 1) {
        const dbRes = await this.openDatabase();
        if (!dbRes.ok) {
          return dbRes;
        }

        const readRes = await this.readSnapshotAndMeta(dbRes.value);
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

        const writeDbRes = await this.openDatabase();
        if (!writeDbRes.ok) {
          return writeDbRes;
        }

        const migratedFromVersion = validated.migrated_from_version;
        const migratedSnapshot = validated.snapshot;
        const migratedChecksum = validated.checksum;

        type MigrationTxOutcome =
          | { readonly retried: true; readonly liveRevision: number }
          | { readonly retried: false; readonly updatedMeta: BackupMetadata };

        const writeRes = await this.runAtomicWriteTransaction<MigrationTxOutcome>(
          writeDbRes.value,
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

        this.postBroadcast({
          type: "SNAPSHOT_UPDATED",
          source_tab_id: this.tabId,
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
    return this.runSafe(async () => {
      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }
      const resolved = await this.resolveCurrentMetaWithHealing(dbRes.value);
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

      // Compute checksum BEFORE opening any IndexedDB readwrite transaction (Transaction Purity Rule)
      const payloadChecksum = await sha256Hex(canonicalStringify(cleanEnvelope.payload));

      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }

      const writeRes = await this.runAtomicWriteTransaction<SaveResult>(
        dbRes.value,
        (reads, stores) => {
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
        },
      );

      if (!writeRes.ok) {
        return writeRes;
      }

      if (writeRes.value.changed) {
        this.postBroadcast({
          type: "SNAPSHOT_UPDATED",
          source_tab_id: this.tabId,
          revision: writeRes.value.revision,
          cause: "save",
        });
      }

      return writeRes;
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

      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }

      const writeRes = await this.runAtomicWriteTransaction<number>(
        dbRes.value,
        (reads, stores) => {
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
        },
      );

      if (!writeRes.ok) {
        return writeRes;
      }

      this.postBroadcast({
        type: "STORAGE_CLEARED",
        source_tab_id: this.tabId,
        revision: writeRes.value,
      });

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

      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }

      const healedPreRead = await this.resolveCurrentMetaWithHealing(dbRes.value);
      if (!healedPreRead.ok) {
        return healedPreRead;
      }

      const writeDbRes = await this.openDatabase();
      if (!writeDbRes.ok) {
        return writeDbRes;
      }

      const writeRes = await this.runAtomicWriteTransaction<{
        readonly changed: boolean;
        readonly meta: BackupMetadata;
      }>(writeDbRes.value, (reads, stores) => {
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
        this.postBroadcast({
          type: "METADATA_UPDATED",
          source_tab_id: this.tabId,
          revision: writeRes.value.meta.revision,
          cause: "nudge_dismissed",
        });
      }

      return ok(writeRes.value.meta);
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

      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }

      const readRes = await this.readSnapshotAndMeta(dbRes.value);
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
      const writeDbRes = await this.openDatabase();
      if (!writeDbRes.ok) {
        if (BEST_EFFORT_EXPORT_ERROR_CODES.has(writeDbRes.error.code)) {
          return ok(buildBackupResult(readMeta, false));
        }
        return writeDbRes;
      }

      const writeRes = await this.runAtomicWriteTransaction<{
        readonly updated: boolean;
        readonly meta: BackupMetadata;
      }>(writeDbRes.value, (reads, stores) => {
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
        this.postBroadcast({
          type: "METADATA_UPDATED",
          source_tab_id: this.tabId,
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

      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }

      const healedPreRead = await this.resolveCurrentMetaWithHealing(dbRes.value);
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

      const writeDbRes = await this.openDatabase();
      if (!writeDbRes.ok) {
        if (BEST_EFFORT_EXPORT_ERROR_CODES.has(writeDbRes.error.code)) {
          return ok({ meta: cloneMeta(readMeta), metadata_updated: false });
        }
        return writeDbRes;
      }

      const writeRes = await this.runAtomicWriteTransaction<MarkExportedResult>(
        writeDbRes.value,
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
        this.postBroadcast({
          type: "METADATA_UPDATED",
          source_tab_id: this.tabId,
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

      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }

      const slotRes = await this.readSnapshotSlotWithPresence(dbRes.value, SNAPSHOT_KEY_CURRENT);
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

      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }

      const readRes = await this.readSnapshotAndMeta(dbRes.value);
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

      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }

      const validationOptions = this.getValidationOptions();
      const skipBackup = options?.skip_pre_import_backup === true;

      const writeRes = await this.runAtomicWriteTransaction<CommitImportResult<TPayload>>(
        dbRes.value,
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

      this.postBroadcast({
        type: "SNAPSHOT_UPDATED",
        source_tab_id: this.tabId,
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
    return this.runSafe<PreImportBackupSummary<TSummary> | null>(async () => {
      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }

      const slotRes = await this.readSnapshotSlotWithPresence(
        dbRes.value,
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

      const validationOptions = this.getValidationOptions();

      for (let attempt = 0; attempt <= MAX_MIGRATION_RETRIES; attempt += 1) {
        const dbRes = await this.openDatabase();
        if (!dbRes.ok) {
          return dbRes;
        }

        const slotRes = await this.readSnapshotSlotWithPresence(
          dbRes.value,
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

        const writeDbRes = await this.openDatabase();
        if (!writeDbRes.ok) {
          return writeDbRes;
        }

        type RestoreTxOutcome =
          | { readonly retried: true }
          | { readonly retried: false; readonly result: RestoreBackupResult<TPayload> };

        const writeRes = await this.runAtomicWriteTransaction<RestoreTxOutcome>(
          writeDbRes.value,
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

        this.postBroadcast({
          type: "SNAPSHOT_UPDATED",
          source_tab_id: this.tabId,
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
    return this.runSafe(async () => {
      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }

      const writeRes = await this.runAtomicWriteTransaction<{
        readonly existed: boolean;
        readonly revision: number;
      }>(dbRes.value, (reads, stores) => {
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
        this.postBroadcast({
          type: "METADATA_UPDATED",
          source_tab_id: this.tabId,
          revision: writeRes.value.revision,
          cause: "pre_import_backup_cleared",
        });
      }

      return ok(undefined);
    });
  }

  async getSyncWatermark(): Promise<Result<SyncWatermark | null, StorageError>> {
    return this.runSafe<SyncWatermark | null>(async () => {
      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }

      const readRes = await this.readSyncWatermark(dbRes.value);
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

      // Full envelope validation, migration, payload validation & SHA-256 BEFORE opening readwrite tx
      const validatedSnapshotResult = this.validateIncomingSnapshot(snapshot);
      if (!validatedSnapshotResult.ok) {
        return validatedSnapshotResult;
      }
      const cleanEnvelope = validatedSnapshotResult.value;

      const payloadChecksum = await sha256Hex(canonicalStringify(cleanEnvelope.payload));

      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }

      const validationOptions = this.getValidationOptions();
      const savePreImportBackup = options?.save_pre_import_backup === true;

      const writeRes = await this.runAtomicWriteTransaction<ApplyRemoteSnapshotResult<TPayload>>(
        dbRes.value,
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

          if (
            expectedLocalRevision !== undefined &&
            currentMeta.revision !== expectedLocalRevision
          ) {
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
        },
      );

      if (!writeRes.ok) {
        return writeRes;
      }

      this.postBroadcast({
        type: "SNAPSHOT_UPDATED",
        source_tab_id: this.tabId,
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

      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }

      const healedPreRead = await this.resolveCurrentMetaWithHealing(dbRes.value);
      if (!healedPreRead.ok) {
        return healedPreRead;
      }

      const writeDbRes = await this.openDatabase();
      if (!writeDbRes.ok) {
        return writeDbRes;
      }

      const writeRes = await this.runAtomicWriteTransaction<BackupMetadata>(
        writeDbRes.value,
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

      this.postBroadcast({
        type: "METADATA_UPDATED",
        source_tab_id: this.tabId,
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

      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }

      const writeRes = await this.runAtomicWriteTransaction<number>(
        dbRes.value,
        (reads, stores) => {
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
        },
      );

      if (!writeRes.ok) {
        return writeRes;
      }

      this.postBroadcast({
        type: "METADATA_UPDATED",
        source_tab_id: this.tabId,
        revision: writeRes.value,
        cause: "pre_import_backup_saved",
      });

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
    this.releaseWhenIdle = false;

    if (this.removeLifecycleListeners !== null) {
      this.removeLifecycleListeners();
      this.removeLifecycleListeners = null;
    }

    for (const cancel of [...this.pendingCancelCallbacks]) {
      cancel();
    }
    this.pendingCancelCallbacks.clear();

    if (this.channel !== null) {
      try {
        this.channel.close();
      } catch {
        // Ignore BroadcastChannel close failures
      }
      this.channel = null;
    }

    if (this.db !== null) {
      try {
        this.db.close();
      } catch {
        // Ignore IDBDatabase close failures
      }
      this.db = null;
    }
    this.dbPromise = null;
    this.listeners.clear();
  }
}

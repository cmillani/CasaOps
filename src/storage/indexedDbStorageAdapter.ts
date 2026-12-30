import type { BackupMetadata, PersistenceMode } from "../domain/backupFreshness";
import { err, ok, type Result } from "../domain/result";
import type { SyncWatermark } from "../domain/syncState";
import {
  CASAOPS_DB_NAME,
  CASAOPS_DB_VERSION,
  ensureCasaOpsObjectStores,
  extractErrorMessage,
  extractErrorName,
  IndexedDbConnectionManager,
  isNonNegativeSafeInteger,
  isPositiveSafeInteger,
  STORE_MEDIA,
  STORE_META,
  STORE_SNAPSHOTS,
} from "./indexedDbConnectionManager";
import type {
  StorageAdapterConfig,
  StorageChangeEvent,
  StorageChangeListener,
  StorageError,
} from "./storageAdapter";
import {
  type AtomicWriteReads,
  type AtomicWriteStores,
  StorageEngine,
  type StorageMutationBroadcastPayload,
  type StorageTransactionDriver,
  type WriteTxDecision,
} from "./storageEngine";
import {
  META_KEY_STATE,
  META_KEY_SYNC_WATERMARK,
  SNAPSHOT_KEY_CURRENT,
  SNAPSHOT_KEY_PRE_IMPORT_BACKUP,
  validateBaseStorageConfig,
} from "./storageEngineHelpers";
import { isPlainObject } from "./storedRecordValidator";

export { CASAOPS_DB_NAME, CASAOPS_DB_VERSION, STORE_MEDIA };

const DEFAULT_DB_NAME = CASAOPS_DB_NAME;
const DEFAULT_DB_VERSION = CASAOPS_DB_VERSION;
const DEFAULT_OPEN_BLOCKED_TIMEOUT_MS = 3000;
const DEFAULT_OPEN_TIMEOUT_MS = 5000;
const DEFAULT_TRANSACTION_TIMEOUT_MS = 10000;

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
  const baseError = validateBaseStorageConfig(options, "IndexedDbStorageAdapterOptions");
  if (baseError !== null) {
    return baseError;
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

class IdbTransactionDriver implements StorageTransactionDriver {
  readonly persistence_mode: PersistenceMode = "persistent";

  private readonly configError: StorageError | null;
  private readonly dbName: string;
  private readonly tabId: string;
  private readonly connection: IndexedDbConnectionManager<StorageError>;
  private readonly listeners = new Set<StorageChangeListener>();
  private channel: BroadcastChannel | null = null;

  constructor(
    options: Partial<IndexedDbStorageAdapterOptions<unknown, unknown>>,
    configError: StorageError | null,
  ) {
    this.configError = configError;
    this.dbName =
      typeof options.dbName === "string" && options.dbName.trim().length > 0
        ? options.dbName
        : DEFAULT_DB_NAME;
    this.tabId =
      typeof options.tabId === "string" && options.tabId.trim().length > 0
        ? options.tabId
        : generateTabId();

    this.connection = new IndexedDbConnectionManager<StorageError>({
      dbName: this.dbName,
      dbVersion: isPositiveSafeInteger(options.dbVersion) ? options.dbVersion : DEFAULT_DB_VERSION,
      openBlockedTimeoutMs: isPositiveSafeInteger(options.openBlockedTimeoutMs)
        ? options.openBlockedTimeoutMs
        : DEFAULT_OPEN_BLOCKED_TIMEOUT_MS,
      openTimeoutMs: isPositiveSafeInteger(options.openTimeoutMs)
        ? options.openTimeoutMs
        : DEFAULT_OPEN_TIMEOUT_MS,
      transactionTimeoutMs: isPositiveSafeInteger(options.transactionTimeoutMs)
        ? options.transactionTimeoutMs
        : DEFAULT_TRANSACTION_TIMEOUT_MS,
      hasExplicitIndexedDb: "indexedDB" in options && options.indexedDB !== undefined,
      explicitIndexedDb: options.indexedDB,
      attachLifecycleListeners: configError === null,
      onUpgradeNeeded: ensureCasaOpsObjectStores,
      onVersionChange: (event) => {
        this.emitLocalEvent({
          type: "DATABASE_VERSION_CHANGE",
          old_version: event.oldVersion,
          new_version: event.newVersion,
        });
      },
      errors: {
        closed: () => ({
          code: "STORAGE_UNAVAILABLE",
          message: "Storage adapter has been closed.",
        }),
        unavailable: () => ({
          code: "STORAGE_UNAVAILABLE",
          message: "IndexedDB is not available in this environment.",
        }),
        openTimeout: (dbName, dbVersion, durationMs) => ({
          code: "STORAGE_TIMEOUT",
          message: `Opening IndexedDB "${dbName}" v${dbVersion} timed out after ${durationMs}ms.`,
        }),
        upgradeBlocked: (dbName, dbVersion, durationMs) => ({
          code: "UPGRADE_BLOCKED",
          message: `Opening IndexedDB "${dbName}" v${dbVersion} was blocked for ${durationMs}ms by another open connection.`,
        }),
        transactionTimeout: (dbName, durationMs) => ({
          code: "STORAGE_TIMEOUT",
          message: `IndexedDB transaction on "${dbName}" timed out after ${durationMs}ms.`,
        }),
        mapError: mapIdbError,
      },
    });

    if (configError === null) {
      this.initBroadcastChannel(options.broadcastChannelFactory);
    }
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
        if (this.connection.isClosed()) {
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
    if (this.connection.isClosed()) {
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

  runSafe<T>(operation: () => Promise<Result<T, StorageError>>): Promise<Result<T, StorageError>> {
    return this.connection.trackOperation(this.configError, operation);
  }

  private async runReadonlyTx<T>(
    storeNames: readonly string[],
    enqueue: (tx: IDBTransaction, recordReqError: (errObj: unknown) => void) => () => T,
  ): Promise<Result<T, StorageError>> {
    const dbRes = await this.connection.openDatabase();
    if (!dbRes.ok) {
      return dbRes;
    }
    const db = dbRes.value;

    return new Promise((resolve) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction(storeNames, "readonly");
      } catch (error) {
        if (extractErrorName(error) === "InvalidStateError") {
          this.connection.clearCachedConnection(db);
        }
        resolve(err(mapIdbError(error, null, "transaction")));
        return;
      }

      let settled = false;
      let requestError: unknown = null;
      let clearTxGuard: () => void = () => {};

      const finish = (result: Result<T, StorageError>): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTxGuard();
        resolve(result);
      };

      clearTxGuard = this.connection.createTransactionTimeoutGuard(db, tx, finish);

      const recordReqError = (errObj: unknown): void => {
        if (requestError === null || extractErrorName(errObj) === "QuotaExceededError") {
          requestError = errObj;
        }
      };

      let readResult: () => T;
      tx.oncomplete = () => {
        finish(ok(readResult()));
      };
      tx.onerror = () => {
        recordReqError(tx.error);
      };
      tx.onabort = () => {
        finish(err(mapIdbError(requestError, tx.error, "transaction")));
      };

      try {
        readResult = enqueue(tx, recordReqError);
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

  readSnapshotAndMeta(): Promise<
    Result<{ readonly rawCurrent: unknown; readonly rawMeta: unknown }, StorageError>
  > {
    return this.runReadonlyTx([STORE_SNAPSHOTS, STORE_META], (tx, recordReqError) => {
      let rawCurrent: unknown;
      let rawMeta: unknown;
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

      return () => ({ rawCurrent, rawMeta });
    });
  }

  readSnapshotSlotWithPresence(
    key: string,
  ): Promise<Result<{ readonly exists: boolean; readonly value: unknown }, StorageError>> {
    return this.runReadonlyTx([STORE_SNAPSHOTS], (tx, recordReqError) => {
      let exists = false;
      let value: unknown;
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

      return () => ({ exists, value });
    });
  }

  readSyncWatermark(): Promise<Result<unknown, StorageError>> {
    return this.runReadonlyTx([STORE_META], (tx, recordReqError) => {
      let rawWatermark: unknown;
      const wmReq = tx.objectStore(STORE_META).get(META_KEY_SYNC_WATERMARK);
      wmReq.onsuccess = () => {
        rawWatermark = wmReq.result;
      };
      wmReq.onerror = () => {
        recordReqError(wmReq.error);
      };
      return () => rawWatermark;
    });
  }

  /**
   * Executes a single atomic `readwrite` transaction on `["snapshots", "meta"]`.
   * Reads all required slots and invokes `decide` synchronously inside the IDB callback chain so
   * zero async microtasks or Web Crypto awaits ever occur while the transaction is open.
   */
  async runAtomicWriteTransaction<T>(
    decide: (reads: AtomicWriteReads, stores: AtomicWriteStores) => WriteTxDecision<T>,
  ): Promise<Result<T, StorageError>> {
    const dbRes = await this.connection.openDatabase();
    if (!dbRes.ok) {
      return dbRes;
    }
    const db = dbRes.value;

    return new Promise((resolve) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction([STORE_SNAPSHOTS, STORE_META], "readwrite");
      } catch (error) {
        if (extractErrorName(error) === "InvalidStateError") {
          this.connection.clearCachedConnection(db);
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

      clearTxGuard = this.connection.createTransactionTimeoutGuard(db, tx, finish);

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
              putMeta: (value: BackupMetadata) => {
                trackWriteRequest(metaStore.put(value, META_KEY_STATE));
              },
              putSyncWatermark: (value: SyncWatermark) => {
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

  notifyMutation(payload: StorageMutationBroadcastPayload): void {
    if (this.connection.isClosed() || this.channel === null) {
      return;
    }
    const event: Exclude<StorageChangeEvent, { readonly type: "DATABASE_VERSION_CHANGE" }> = {
      ...payload,
      source_tab_id: this.tabId,
    };
    try {
      this.channel.postMessage(event);
    } catch {
      // Ignore postMessage failures on detached/closed channels
    }
  }

  subscribe(listener: StorageChangeListener): () => void {
    if (!this.connection.isClosed() && typeof listener === "function") {
      this.listeners.add(listener);
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  close(): void {
    this.connection.close();
    if (this.channel !== null) {
      try {
        this.channel.close();
      } catch {
        // Ignore BroadcastChannel close failures
      }
      this.channel = null;
    }
    this.listeners.clear();
  }
}

/**
 * Persistent browser IndexedDB implementation of StorageAdapter featuring atomic whole-snapshot
 * transactions, multi-tab BroadcastChannel coordination, PWA upgrade lifecycle handling,
 * optimistic concurrency guards, and best-effort backup export resilience.
 */
export class IndexedDbStorageAdapter<TPayload, TSummary = unknown> extends StorageEngine<
  TPayload,
  TSummary
> {
  constructor(options: IndexedDbStorageAdapterOptions<TPayload, TSummary>) {
    const configError = validateOptions(options);
    const safeOptions =
      typeof options === "object" && options !== null
        ? options
        : ({} as Partial<IndexedDbStorageAdapterOptions<TPayload, TSummary>>);
    super(
      options,
      new IdbTransactionDriver(
        safeOptions as Partial<IndexedDbStorageAdapterOptions<unknown, unknown>>,
        configError,
      ),
    );
  }
}

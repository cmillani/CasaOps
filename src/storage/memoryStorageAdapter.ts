import type { BackupMetadata, PersistenceMode } from "../domain/backupFreshness";
import { err, ok, type Result } from "../domain/result";
import type { SyncWatermark } from "../domain/syncState";
import type { StorageAdapterConfig, StorageChangeListener, StorageError } from "./storageAdapter";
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

export interface InMemoryStorageBackingStore {
  readonly snapshots: Map<string, unknown>;
  readonly meta: Map<string, unknown>;
}

function safeClone<T>(value: T): T {
  if (value === undefined || value === null || typeof value !== "object") {
    return value;
  }
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

type BufferedWriteOp =
  | { readonly kind: "put_snapshot"; readonly key: string; readonly value: unknown }
  | { readonly kind: "delete_snapshot"; readonly key: string }
  | { readonly kind: "put_meta"; readonly value: BackupMetadata }
  | { readonly kind: "put_watermark"; readonly value: SyncWatermark }
  | { readonly kind: "delete_watermark" };

class MemoryTransactionDriver implements StorageTransactionDriver {
  readonly persistence_mode: PersistenceMode = "volatile";

  private readonly snapshots: Map<string, unknown>;
  private readonly metaStore: Map<string, unknown>;
  private readonly listeners = new Set<StorageChangeListener>();
  private readonly configError: StorageError | null;
  private closed = false;

  constructor(configError: StorageError | null, backingStore?: InMemoryStorageBackingStore) {
    this.configError = configError;
    this.snapshots = backingStore?.snapshots ?? new Map<string, unknown>();
    this.metaStore = backingStore?.meta ?? new Map<string, unknown>();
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

  async runSafe<T>(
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

  readSnapshotAndMeta(): Promise<
    Result<{ readonly rawCurrent: unknown; readonly rawMeta: unknown }, StorageError>
  > {
    const preflight = this.checkReady();
    if (preflight !== null) {
      return Promise.resolve(err(preflight));
    }
    return Promise.resolve(
      ok({
        rawCurrent: safeClone(this.snapshots.get(SNAPSHOT_KEY_CURRENT)),
        rawMeta: safeClone(this.metaStore.get(META_KEY_STATE)),
      }),
    );
  }

  readSnapshotSlotWithPresence(
    key: string,
  ): Promise<Result<{ readonly exists: boolean; readonly value: unknown }, StorageError>> {
    const preflight = this.checkReady();
    if (preflight !== null) {
      return Promise.resolve(err(preflight));
    }
    return Promise.resolve(
      ok({
        exists: this.snapshots.has(key),
        value: safeClone(this.snapshots.get(key)),
      }),
    );
  }

  readSyncWatermark(): Promise<Result<unknown, StorageError>> {
    const preflight = this.checkReady();
    if (preflight !== null) {
      return Promise.resolve(err(preflight));
    }
    return Promise.resolve(ok(safeClone(this.metaStore.get(META_KEY_SYNC_WATERMARK))));
  }

  runAtomicWriteTransaction<T>(
    decide: (reads: AtomicWriteReads, stores: AtomicWriteStores) => WriteTxDecision<T>,
  ): Promise<Result<T, StorageError>> {
    const preflight = this.checkReady();
    if (preflight !== null) {
      return Promise.resolve(err(preflight));
    }

    const ops: BufferedWriteOp[] = [];
    const reads: AtomicWriteReads = {
      rawCurrent: safeClone(this.snapshots.get(SNAPSHOT_KEY_CURRENT)),
      rawPreImportBackup: safeClone(this.snapshots.get(SNAPSHOT_KEY_PRE_IMPORT_BACKUP)),
      hasPreImportBackup: this.snapshots.has(SNAPSHOT_KEY_PRE_IMPORT_BACKUP),
      rawMeta: safeClone(this.metaStore.get(META_KEY_STATE)),
    };

    const stores: AtomicWriteStores = {
      putSnapshot: (key, value) => {
        ops.push({ kind: "put_snapshot", key, value: safeClone(value) });
      },
      deleteSnapshot: (key) => {
        ops.push({ kind: "delete_snapshot", key });
      },
      putMeta: (value) => {
        ops.push({ kind: "put_meta", value: safeClone(value) });
      },
      putSyncWatermark: (value) => {
        ops.push({ kind: "put_watermark", value: safeClone(value) });
      },
      deleteSyncWatermark: () => {
        ops.push({ kind: "delete_watermark" });
      },
    };

    const decision = decide(reads, stores);
    if (decision.action === "abort") {
      return Promise.resolve(decision.outcome);
    }

    if (decision.action === "commit") {
      for (const op of ops) {
        switch (op.kind) {
          case "put_snapshot":
            this.snapshots.set(op.key, op.value);
            break;
          case "delete_snapshot":
            this.snapshots.delete(op.key);
            break;
          case "put_meta":
            this.metaStore.set(META_KEY_STATE, op.value);
            break;
          case "put_watermark":
            this.metaStore.set(META_KEY_SYNC_WATERMARK, op.value);
            break;
          case "delete_watermark":
            this.metaStore.delete(META_KEY_SYNC_WATERMARK);
            break;
        }
      }
    }

    return Promise.resolve(ok(decision.value));
  }

  notifyMutation(_payload: StorageMutationBroadcastPayload): void {
    // InMemoryStorageAdapter is single-tab volatile storage (no self-echo to local subscribers).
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

/**
 * Volatile in-memory fallback implementation of StorageAdapter (also used in unit tests and
 * private-browsing fallback) sharing the canonical StorageEngine with IndexedDbStorageAdapter.
 */
export class InMemoryStorageAdapter<TPayload, TSummary = unknown> extends StorageEngine<
  TPayload,
  TSummary
> {
  constructor(
    config: StorageAdapterConfig<TPayload, TSummary>,
    backingStore?: InMemoryStorageBackingStore,
  ) {
    const configError = validateBaseStorageConfig(config, "StorageAdapterConfig");
    super(config, new MemoryTransactionDriver(configError, backingStore));
  }
}

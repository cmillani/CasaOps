import { err, ok, type Result } from "../domain";

export const CASAOPS_DB_NAME = "casaops";
export const CASAOPS_DB_VERSION = 2;
export const STORE_SNAPSHOTS = "snapshots";
export const STORE_META = "meta";
export const STORE_ATTACHMENTS = "attachments";
export const STORE_MEDIA = "media";

export function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function extractErrorName(error: unknown): string | undefined {
  if (error instanceof Error) {
    return error.name;
  }
  if (typeof error === "object" && error !== null && "name" in error) {
    const raw = (error as { readonly name?: unknown }).name;
    return typeof raw === "string" ? raw : undefined;
  }
  return undefined;
}

export function extractErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    const raw = (error as { readonly message?: unknown }).message;
    if (typeof raw === "string" && raw.trim().length > 0) {
      return raw;
    }
  }
  return fallback;
}

/**
 * Ensures the canonical CasaOps IndexedDB object stores exist during `onupgradeneeded`.
 */
export function ensureCasaOpsObjectStores(upgradeDb: IDBDatabase, dbVersion: number): void {
  if (!upgradeDb.objectStoreNames.contains(STORE_SNAPSHOTS)) {
    upgradeDb.createObjectStore(STORE_SNAPSHOTS);
  }
  if (!upgradeDb.objectStoreNames.contains(STORE_META)) {
    upgradeDb.createObjectStore(STORE_META);
  }
  if (!upgradeDb.objectStoreNames.contains(STORE_ATTACHMENTS)) {
    upgradeDb.createObjectStore(STORE_ATTACHMENTS);
  }
  if (dbVersion >= 2 && !upgradeDb.objectStoreNames.contains(STORE_MEDIA)) {
    upgradeDb.createObjectStore(STORE_MEDIA);
  }
}

export interface IndexedDbConnectionErrorFactory<TError> {
  readonly closed: () => TError;
  readonly unavailable: () => TError;
  readonly openTimeout: (dbName: string, dbVersion: number, durationMs: number) => TError;
  readonly upgradeBlocked: (dbName: string, dbVersion: number, durationMs: number) => TError;
  readonly transactionTimeout: (dbName: string, durationMs: number) => TError;
  readonly mapError: (
    requestError: unknown,
    txError: unknown,
    context: "open" | "transaction",
  ) => TError;
}

export interface IndexedDbConnectionManagerConfig<TError> {
  readonly dbName: string;
  readonly dbVersion: number;
  readonly openBlockedTimeoutMs: number;
  readonly openTimeoutMs: number;
  readonly transactionTimeoutMs: number;
  readonly hasExplicitIndexedDb: boolean;
  readonly explicitIndexedDb: IDBFactory | undefined;
  readonly attachLifecycleListeners: boolean;
  readonly onUpgradeNeeded: (db: IDBDatabase, dbVersion: number) => void;
  readonly onVersionChange?: (event: IDBVersionChangeEvent) => void;
  readonly errors: IndexedDbConnectionErrorFactory<TError>;
}

/**
 * Shared IndexedDB connection lifecycle manager for CasaOps storage adapters and media stores.
 * Handles cached handle reuse, open/upgrade/blocked/transaction hang timeouts, `versionchange`
 * coordination, mobile background/freeze connection release (`visibilitychange`, `freeze`,
 * `pagehide`, `resume`, `pageshow`), and idempotent teardown.
 */
export class IndexedDbConnectionManager<TError> {
  private readonly dbName: string;
  private readonly dbVersion: number;
  private readonly openBlockedTimeoutMs: number;
  private readonly openTimeoutMs: number;
  private readonly transactionTimeoutMs: number;
  private readonly hasExplicitIndexedDb: boolean;
  private readonly explicitIndexedDb: IDBFactory | undefined;
  private readonly onUpgradeNeeded: (db: IDBDatabase, dbVersion: number) => void;
  private readonly onVersionChange?: (event: IDBVersionChangeEvent) => void;
  private readonly errors: IndexedDbConnectionErrorFactory<TError>;

  private readonly pendingCancelCallbacks = new Set<() => void>();
  private db: IDBDatabase | null = null;
  private dbPromise: Promise<Result<IDBDatabase, TError>> | null = null;
  private activeOpCount = 0;
  private releaseWhenIdle = false;
  private removeLifecycleListeners: (() => void) | null = null;
  private closed = false;

  constructor(config: IndexedDbConnectionManagerConfig<TError>) {
    this.dbName = config.dbName;
    this.dbVersion = config.dbVersion;
    this.openBlockedTimeoutMs = config.openBlockedTimeoutMs;
    this.openTimeoutMs = config.openTimeoutMs;
    this.transactionTimeoutMs = config.transactionTimeoutMs;
    this.hasExplicitIndexedDb = config.hasExplicitIndexedDb;
    this.explicitIndexedDb = config.explicitIndexedDb;
    this.onUpgradeNeeded = config.onUpgradeNeeded;
    if (config.onVersionChange !== undefined) {
      this.onVersionChange = config.onVersionChange;
    }
    this.errors = config.errors;

    if (config.attachLifecycleListeners) {
      this.initLifecycleListeners();
    }
  }

  isClosed(): boolean {
    return this.closed;
  }

  private isDocumentHidden(): boolean {
    return (
      typeof globalThis !== "undefined" &&
      typeof globalThis.document !== "undefined" &&
      globalThis.document.visibilityState === "hidden"
    );
  }

  private releaseCachedConnection(): void {
    const handle = this.db;
    this.db = null;
    this.dbPromise = null;
    if (handle !== null) {
      try {
        handle.close();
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

  clearCachedConnection(targetDb?: IDBDatabase): void {
    if (targetDb === undefined || this.db === targetDb) {
      this.db = null;
      this.dbPromise = null;
    }
  }

  async trackOperation<T>(
    preflightError: TError | null,
    operation: () => Promise<Result<T, TError>>,
  ): Promise<Result<T, TError>> {
    if (this.closed) {
      return err(this.errors.closed());
    }
    if (preflightError !== null) {
      return err(preflightError);
    }

    this.activeOpCount += 1;
    try {
      return await operation();
    } catch (error) {
      return err(this.errors.mapError(error, null, "open"));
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

  openDatabase(): Promise<Result<IDBDatabase, TError>> {
    if (this.closed) {
      return Promise.resolve(err(this.errors.closed()));
    }

    if (this.db !== null) {
      return Promise.resolve(ok(this.db));
    }

    if (this.dbPromise !== null) {
      return this.dbPromise;
    }

    const idbFactory = this.resolveIndexedDbFactory();
    if (idbFactory === null) {
      return Promise.resolve(err(this.errors.unavailable()));
    }

    let openRequest: IDBOpenDBRequest;
    try {
      openRequest = idbFactory.open(this.dbName, this.dbVersion);
    } catch (error) {
      return Promise.resolve(err(this.errors.mapError(error, null, "open")));
    }

    const openPromise = new Promise<Result<IDBDatabase, TError>>((resolve) => {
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
          finish(err(this.errors.openTimeout(this.dbName, this.dbVersion, durationMs)));
        }, durationMs);
      };

      const cancelOnClose = (): void => {
        timedOutOrClosed = true;
        clearBlockedTimer();
        clearOpenTimer();
        finish(err(this.errors.closed()));
      };

      const finish = (result: Result<IDBDatabase, TError>): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearBlockedTimer();
        clearOpenTimer();
        this.pendingCancelCallbacks.delete(cancelOnClose);
        if (this.dbPromise === openPromise) {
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
          this.onUpgradeNeeded(openRequest.result, this.dbVersion);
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
            err(this.errors.upgradeBlocked(this.dbName, this.dbVersion, this.openBlockedTimeoutMs)),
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
            finish(err(this.errors.closed()));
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
          this.onVersionChange?.(event);
        };

        openedDb.onclose = () => {
          this.clearCachedConnection(openedDb);
        };

        if (this.db !== null && this.db !== openedDb) {
          try {
            this.db.close();
          } catch {
            // Ignore close failure on superseded handle
          }
        }
        this.db = openedDb;
        finish(ok(openedDb));
      };

      openRequest.onerror = () => {
        clearBlockedTimer();
        clearOpenTimer();
        const reqErr = upgradeError ?? openRequest.error;
        const txErr = openRequest.transaction?.error ?? null;
        finish(err(this.errors.mapError(reqErr, txErr, "open")));
      };
    });

    this.dbPromise = openPromise;
    return openPromise;
  }

  createTransactionTimeoutGuard<T>(
    db: IDBDatabase,
    tx: IDBTransaction,
    finish: (result: Result<T, TError>) => void,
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
      finish(err(this.errors.closed()));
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
      finish(err(this.errors.transactionTimeout(this.dbName, this.transactionTimeoutMs)));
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

  close(): void {
    this.closed = true;
    this.releaseWhenIdle = false;

    if (this.removeLifecycleListeners !== null) {
      try {
        this.removeLifecycleListeners();
      } catch {
        // Ignore lifecycle listener teardown failures
      }
      this.removeLifecycleListeners = null;
    }

    for (const cancel of [...this.pendingCancelCallbacks]) {
      try {
        cancel();
      } catch {
        // Ignore cancel callback failures during teardown
      }
    }
    this.pendingCancelCallbacks.clear();

    this.releaseCachedConnection();
  }
}

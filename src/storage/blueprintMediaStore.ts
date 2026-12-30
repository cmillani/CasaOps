import { err, ok, type Result } from "../domain/result";
import { validateEntityId } from "../domain/snapshot";
import { validateIsoTimestamp } from "../domain/temporal";
import type { EntityId, IsoTimestamp, MediaMimeType, MediaRef } from "../domain/types";
import { sha256BytesHex } from "./checksum";
import {
  CASAOPS_DB_NAME,
  CASAOPS_DB_VERSION,
  ensureCasaOpsObjectStores,
  extractErrorMessage,
  extractErrorName,
  IndexedDbConnectionManager,
  isPositiveSafeInteger,
  STORE_MEDIA,
} from "./indexedDbConnectionManager";

const DEFAULT_OPEN_BLOCKED_TIMEOUT_MS = 3000;
const DEFAULT_OPEN_TIMEOUT_MS = 5000;
const DEFAULT_TRANSACTION_TIMEOUT_MS = 10000;

const SHA256_LOWER_HEX_REGEX = /^[0-9a-f]{64}$/;
const ALLOWED_MEDIA_MIMES: ReadonlySet<string> = new Set<MediaMimeType>([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

export interface StoredMediaRecord {
  readonly id: EntityId;
  readonly sha256: string;
  readonly mime: MediaMimeType;
  readonly byte_size: number;
  readonly blob: Blob;
  readonly stored_at: IsoTimestamp;
}

export type MediaStoreErrorCode =
  | "HASH_MISMATCH"
  | "INVALID_MEDIA"
  | "QUOTA_EXCEEDED"
  | "STORAGE_UNAVAILABLE"
  | "TRANSACTION_ABORTED";

export interface MediaStoreError {
  readonly code: MediaStoreErrorCode;
  readonly message: string;
  readonly expected_sha256?: string;
  readonly actual_sha256?: string;
}

export interface BlueprintMediaStore {
  put(
    ref: Pick<MediaRef, "id" | "sha256" | "mime">,
    blob: Blob,
  ): Promise<Result<StoredMediaRecord, MediaStoreError>>;
  get(mediaId: EntityId): Promise<Result<StoredMediaRecord | null, MediaStoreError>>;
  has(mediaId: EntityId): Promise<Result<boolean, MediaStoreError>>;
  listIds(): Promise<Result<readonly EntityId[], MediaStoreError>>;
  delete(mediaId: EntityId): Promise<Result<void, MediaStoreError>>;
  close(): void;
}

function defaultClock(): IsoTimestamp {
  return new Date().toISOString();
}

let cachedCanStructuredCloneBlob: boolean | null = null;

/**
 * Probes once using a 1-byte Blob whether `structuredClone` preserves same-realm `Blob`
 * instances in this runtime (true in all browsers; false in jsdom under Node `structuredClone`).
 */
function canStructuredCloneSameRealmBlob(): boolean {
  if (cachedCanStructuredCloneBlob !== null) {
    return cachedCanStructuredCloneBlob;
  }
  if (typeof globalThis.structuredClone !== "function" || typeof Blob === "undefined") {
    cachedCanStructuredCloneBlob = false;
    return false;
  }
  try {
    const probe = new Blob([new Uint8Array([0])], { type: "application/octet-stream" });
    const cloned: unknown = globalThis.structuredClone(probe);
    cachedCanStructuredCloneBlob = cloned instanceof Blob;
  } catch {
    cachedCanStructuredCloneBlob = false;
  }
  return cachedCanStructuredCloneBlob;
}

function isBlobLike(value: unknown): value is Blob {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  if (typeof Blob !== "undefined" && value instanceof Blob) {
    return true;
  }
  const tag = Object.prototype.toString.call(value);
  return (
    (tag === "[object Blob]" || tag === "[object File]") &&
    typeof (value as { readonly size?: unknown }).size === "number" &&
    typeof (value as { readonly arrayBuffer?: unknown }).arrayBuffer === "function"
  );
}

/**
 * Reads raw binary bytes from a Blob across browsers and jsdom test environments.
 */
export async function readBlobBytes(
  blob: Blob,
): Promise<Result<Uint8Array<ArrayBuffer>, MediaStoreError>> {
  if (!isBlobLike(blob)) {
    return err({
      code: "INVALID_MEDIA",
      message: "Media payload must be a valid Blob.",
    });
  }

  try {
    if (typeof blob.arrayBuffer === "function") {
      const ab = await blob.arrayBuffer();
      const buffer = new ArrayBuffer(ab.byteLength);
      const view = new Uint8Array(buffer);
      view.set(new Uint8Array(ab));
      return ok(view);
    }
    const ab = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) {
          resolve(reader.result);
        } else {
          reject(new Error("FileReader did not produce an ArrayBuffer."));
        }
      };
      reader.onerror = () => reject(reader.error ?? new Error("Failed to read Blob bytes."));
      reader.readAsArrayBuffer(blob);
    });
    const buffer = new ArrayBuffer(ab.byteLength);
    const view = new Uint8Array(buffer);
    view.set(new Uint8Array(ab));
    return ok(view);
  } catch (error) {
    return err({
      code: "INVALID_MEDIA",
      message: extractErrorMessage(error, "Failed to read media Blob bytes."),
    });
  }
}

function validateStrictMediaId(mediaId: unknown): Result<EntityId, MediaStoreError> {
  if (typeof mediaId !== "string") {
    return err({
      code: "INVALID_MEDIA",
      message: "Media identifier must be a non-empty string.",
    });
  }
  const idRes = validateEntityId(mediaId);
  if (!idRes.ok || idRes.value !== mediaId) {
    return err({
      code: "INVALID_MEDIA",
      message: !idRes.ok
        ? idRes.error.message
        : `Media identifier "${mediaId}" must not have leading or trailing whitespace.`,
    });
  }
  return ok(mediaId);
}

function resolveClockTimestamp(clock: () => IsoTimestamp): Result<IsoTimestamp, MediaStoreError> {
  let raw: unknown;
  try {
    raw = clock();
  } catch (error) {
    return err({
      code: "INVALID_MEDIA",
      message: extractErrorMessage(error, "Failed to read media store timestamp."),
    });
  }
  if (typeof raw !== "string") {
    return err({
      code: "INVALID_MEDIA",
      message: "Media store clock must return an ISO-8601 timestamp string.",
    });
  }
  const tsRes = validateIsoTimestamp(raw);
  if (!tsRes.ok) {
    return err({
      code: "INVALID_MEDIA",
      message: tsRes.error.message,
    });
  }
  return ok(tsRes.value);
}

async function prepareValidatedRecord(
  ref: Pick<MediaRef, "id" | "sha256" | "mime">,
  blob: Blob,
  clock: () => IsoTimestamp,
): Promise<
  Result<
    { readonly record: StoredMediaRecord; readonly bytes: Uint8Array<ArrayBuffer> },
    MediaStoreError
  >
> {
  if (typeof ref !== "object" || ref === null) {
    return err({
      code: "INVALID_MEDIA",
      message: "Media reference must be a non-null object.",
    });
  }

  const idRes = validateStrictMediaId(ref.id);
  if (!idRes.ok) {
    return idRes;
  }

  if (typeof ref.sha256 !== "string" || !SHA256_LOWER_HEX_REGEX.test(ref.sha256)) {
    return err({
      code: "INVALID_MEDIA",
      message: "Media sha256 must be a 64-character lowercase hex string.",
    });
  }

  if (typeof ref.mime !== "string" || !ALLOWED_MEDIA_MIMES.has(ref.mime)) {
    return err({
      code: "INVALID_MEDIA",
      message: "Media mime must be one of image/png, image/jpeg, or image/webp.",
    });
  }

  const bytesRes = await readBlobBytes(blob);
  if (!bytesRes.ok) {
    return bytesRes;
  }
  const bytes = bytesRes.value;
  if (bytes.byteLength === 0) {
    return err({
      code: "INVALID_MEDIA",
      message: "Media Blob must not be empty.",
    });
  }

  const storedAtRes = resolveClockTimestamp(clock);
  if (!storedAtRes.ok) {
    return storedAtRes;
  }

  const actualSha256 = await sha256BytesHex(bytes);
  if (actualSha256 !== ref.sha256) {
    return err({
      code: "HASH_MISMATCH",
      message: `Media "${ref.id}" SHA-256 mismatch: expected ${ref.sha256}, computed ${actualSha256}.`,
      expected_sha256: ref.sha256,
      actual_sha256: actualSha256,
    });
  }

  const normalizedBlob = new Blob([bytes], { type: ref.mime });
  return ok({
    bytes,
    record: {
      id: idRes.value,
      sha256: actualSha256,
      mime: ref.mime,
      byte_size: bytes.byteLength,
      blob: normalizedBlob,
      stored_at: storedAtRes.value,
    },
  });
}

function mapMediaIdbError(
  requestError: unknown,
  txError: unknown,
  context: "open" | "transaction",
): MediaStoreError {
  const reqName = extractErrorName(requestError);
  const txName = extractErrorName(txError);

  if (reqName === "QuotaExceededError" || txName === "QuotaExceededError") {
    const source = reqName === "QuotaExceededError" ? requestError : txError;
    return {
      code: "QUOTA_EXCEEDED",
      message: extractErrorMessage(source, "Browser storage quota exceeded."),
    };
  }

  const primary = requestError ?? txError;
  const primaryName = extractErrorName(primary);
  const fallbackMessage =
    context === "open"
      ? "IndexedDB media store could not be opened."
      : "IndexedDB media store transaction failed or was aborted.";
  const message = extractErrorMessage(primary, fallbackMessage);

  if (
    primaryName === "SecurityError" ||
    primaryName === "InvalidStateError" ||
    primaryName === "UnknownError" ||
    primaryName === "NotFoundError" ||
    primaryName === "VersionError"
  ) {
    return {
      code: "STORAGE_UNAVAILABLE",
      message,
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
    };
  }

  return {
    code: context === "open" ? "STORAGE_UNAVAILABLE" : "TRANSACTION_ABORTED",
    message,
  };
}

interface RawStoredMediaRow {
  readonly id?: unknown;
  readonly sha256?: unknown;
  readonly mime?: unknown;
  readonly byte_size?: unknown;
  readonly blob?: unknown;
  readonly bytes?: unknown;
  readonly stored_at?: unknown;
}

function hydrateStoredMediaRow(
  mediaId: EntityId,
  raw: unknown,
): Result<StoredMediaRecord, MediaStoreError> {
  if (typeof raw !== "object" || raw === null) {
    return err({
      code: "INVALID_MEDIA",
      message: `Stored media record "${mediaId}" is corrupt.`,
    });
  }
  const row = raw as RawStoredMediaRow;
  if (
    row.id !== mediaId ||
    typeof row.sha256 !== "string" ||
    !SHA256_LOWER_HEX_REGEX.test(row.sha256) ||
    typeof row.mime !== "string" ||
    !ALLOWED_MEDIA_MIMES.has(row.mime) ||
    !isPositiveSafeInteger(row.byte_size) ||
    typeof row.stored_at !== "string" ||
    !validateIsoTimestamp(row.stored_at).ok
  ) {
    return err({
      code: "INVALID_MEDIA",
      message: `Stored media record "${mediaId}" failed schema validation.`,
    });
  }

  const mime = row.mime as MediaMimeType;
  let blob: Blob;
  if (isBlobLike(row.blob)) {
    blob = row.blob;
  } else if (ArrayBuffer.isView(row.bytes)) {
    const src = new Uint8Array(row.bytes.buffer, row.bytes.byteOffset, row.bytes.byteLength);
    const buffer = new ArrayBuffer(src.byteLength);
    new Uint8Array(buffer).set(src);
    blob = new Blob([buffer], { type: mime });
  } else if (
    row.bytes instanceof ArrayBuffer ||
    Object.prototype.toString.call(row.bytes) === "[object ArrayBuffer]"
  ) {
    const src = new Uint8Array(row.bytes as ArrayBuffer);
    const buffer = new ArrayBuffer(src.byteLength);
    new Uint8Array(buffer).set(src);
    blob = new Blob([buffer], { type: mime });
  } else {
    return err({
      code: "INVALID_MEDIA",
      message: `Stored media record "${mediaId}" is missing binary Blob data.`,
    });
  }

  return ok({
    id: mediaId,
    sha256: row.sha256,
    mime,
    byte_size: row.byte_size,
    blob,
    stored_at: row.stored_at,
  });
}

export class IndexedDbBlueprintMediaStore implements BlueprintMediaStore {
  private readonly clock: () => IsoTimestamp;
  private readonly configError: MediaStoreError | null;
  private readonly connection: IndexedDbConnectionManager<MediaStoreError>;

  constructor(options?: {
    readonly dbName?: string;
    readonly dbVersion?: number;
    readonly openBlockedTimeoutMs?: number;
    readonly openTimeoutMs?: number;
    readonly transactionTimeoutMs?: number;
    readonly indexedDB?: IDBFactory;
    readonly clock?: () => IsoTimestamp;
  }) {
    if (
      options?.dbName !== undefined &&
      (typeof options.dbName !== "string" || options.dbName.trim().length === 0)
    ) {
      this.configError = {
        code: "INVALID_MEDIA",
        message: "IndexedDbBlueprintMediaStore dbName must be a non-empty string.",
      };
    } else if (options?.dbVersion !== undefined && !isPositiveSafeInteger(options.dbVersion)) {
      this.configError = {
        code: "INVALID_MEDIA",
        message: "IndexedDbBlueprintMediaStore dbVersion must be a positive safe integer.",
      };
    } else if (
      options?.openBlockedTimeoutMs !== undefined &&
      !isPositiveSafeInteger(options.openBlockedTimeoutMs)
    ) {
      this.configError = {
        code: "INVALID_MEDIA",
        message:
          "IndexedDbBlueprintMediaStore openBlockedTimeoutMs must be a positive safe integer.",
      };
    } else if (
      options?.openTimeoutMs !== undefined &&
      !isPositiveSafeInteger(options.openTimeoutMs)
    ) {
      this.configError = {
        code: "INVALID_MEDIA",
        message: "IndexedDbBlueprintMediaStore openTimeoutMs must be a positive safe integer.",
      };
    } else if (
      options?.transactionTimeoutMs !== undefined &&
      !isPositiveSafeInteger(options.transactionTimeoutMs)
    ) {
      this.configError = {
        code: "INVALID_MEDIA",
        message:
          "IndexedDbBlueprintMediaStore transactionTimeoutMs must be a positive safe integer.",
      };
    } else {
      this.configError = null;
    }

    this.clock = options?.clock ?? defaultClock;
    this.connection = new IndexedDbConnectionManager<MediaStoreError>({
      dbName: options?.dbName ?? CASAOPS_DB_NAME,
      dbVersion: options?.dbVersion ?? CASAOPS_DB_VERSION,
      openBlockedTimeoutMs: options?.openBlockedTimeoutMs ?? DEFAULT_OPEN_BLOCKED_TIMEOUT_MS,
      openTimeoutMs: options?.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS,
      transactionTimeoutMs: options?.transactionTimeoutMs ?? DEFAULT_TRANSACTION_TIMEOUT_MS,
      hasExplicitIndexedDb:
        options !== undefined && "indexedDB" in options && options.indexedDB !== undefined,
      explicitIndexedDb: options?.indexedDB,
      attachLifecycleListeners: this.configError === null,
      onUpgradeNeeded: ensureCasaOpsObjectStores,
      errors: {
        closed: () => ({
          code: "STORAGE_UNAVAILABLE",
          message: "Media store has been closed.",
        }),
        unavailable: () => ({
          code: "STORAGE_UNAVAILABLE",
          message: "IndexedDB is not available in this environment.",
        }),
        openTimeout: (dbName, dbVersion, durationMs) => ({
          code: "STORAGE_UNAVAILABLE",
          message: `Opening IndexedDB "${dbName}" v${dbVersion} timed out after ${durationMs}ms.`,
        }),
        upgradeBlocked: (dbName, dbVersion, durationMs) => ({
          code: "STORAGE_UNAVAILABLE",
          message: `Opening IndexedDB "${dbName}" v${dbVersion} was blocked for ${durationMs}ms by another open connection.`,
        }),
        transactionTimeout: (dbName, durationMs) => ({
          code: "TRANSACTION_ABORTED",
          message: `IndexedDB media transaction on "${dbName}" timed out after ${durationMs}ms.`,
        }),
        mapError: mapMediaIdbError,
      },
    });
  }

  async put(
    ref: Pick<MediaRef, "id" | "sha256" | "mime">,
    blob: Blob,
  ): Promise<Result<StoredMediaRecord, MediaStoreError>> {
    return this.runSafe(async () => {
      // Compute and verify SHA-256 BEFORE opening the IndexedDB readwrite transaction.
      const prepared = await prepareValidatedRecord(ref, blob, this.clock);
      if (!prepared.ok) {
        return prepared;
      }

      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }
      const db = dbRes.value;
      const { record, bytes } = prepared.value;
      const payloadToStore = this.buildPersistableRecord(record, bytes);

      return new Promise<Result<StoredMediaRecord, MediaStoreError>>((resolve) => {
        let settled = false;
        let requestError: unknown = null;
        let cleanupGuard: (() => void) | null = null;
        const finish = (result: Result<StoredMediaRecord, MediaStoreError>): void => {
          if (!settled) {
            settled = true;
            cleanupGuard?.();
            cleanupGuard = null;
            resolve(result);
          }
        };

        try {
          const tx = db.transaction([STORE_MEDIA], "readwrite");
          cleanupGuard = this.createTransactionTimeoutGuard(db, tx, finish);
          const store = tx.objectStore(STORE_MEDIA);
          const req = store.put(payloadToStore, record.id);

          req.onerror = () => {
            requestError = req.error;
          };
          tx.oncomplete = () => {
            finish(ok(record));
          };
          tx.onabort = () => {
            finish(err(mapMediaIdbError(requestError, tx.error, "transaction")));
          };
          tx.onerror = () => {
            finish(err(mapMediaIdbError(requestError, tx.error, "transaction")));
          };
        } catch (error) {
          finish(err(mapMediaIdbError(error, null, "transaction")));
        }
      });
    });
  }

  async get(mediaId: EntityId): Promise<Result<StoredMediaRecord | null, MediaStoreError>> {
    return this.runSafe(async () => {
      const idRes = validateStrictMediaId(mediaId);
      if (!idRes.ok) {
        return idRes;
      }

      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }
      const db = dbRes.value;

      return new Promise<Result<StoredMediaRecord | null, MediaStoreError>>((resolve) => {
        let settled = false;
        let requestError: unknown = null;
        let rawValue: unknown;
        let cleanupGuard: (() => void) | null = null;
        const finish = (result: Result<StoredMediaRecord | null, MediaStoreError>): void => {
          if (!settled) {
            settled = true;
            cleanupGuard?.();
            cleanupGuard = null;
            resolve(result);
          }
        };

        try {
          const tx = db.transaction([STORE_MEDIA], "readonly");
          cleanupGuard = this.createTransactionTimeoutGuard(db, tx, finish);
          const req = tx.objectStore(STORE_MEDIA).get(idRes.value);
          req.onsuccess = () => {
            rawValue = req.result;
          };
          req.onerror = () => {
            requestError = req.error;
          };
          tx.oncomplete = () => {
            if (rawValue === undefined) {
              finish(ok(null));
              return;
            }
            finish(hydrateStoredMediaRow(idRes.value, rawValue));
          };
          tx.onabort = () => {
            finish(err(mapMediaIdbError(requestError, tx.error, "transaction")));
          };
          tx.onerror = () => {
            finish(err(mapMediaIdbError(requestError, tx.error, "transaction")));
          };
        } catch (error) {
          finish(err(mapMediaIdbError(error, null, "transaction")));
        }
      });
    });
  }

  async has(mediaId: EntityId): Promise<Result<boolean, MediaStoreError>> {
    return this.runSafe(async () => {
      const idRes = validateStrictMediaId(mediaId);
      if (!idRes.ok) {
        return idRes;
      }

      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }
      const db = dbRes.value;

      return new Promise<Result<boolean, MediaStoreError>>((resolve) => {
        let settled = false;
        let requestError: unknown = null;
        let foundKey: unknown;
        let cleanupGuard: (() => void) | null = null;
        const finish = (result: Result<boolean, MediaStoreError>): void => {
          if (!settled) {
            settled = true;
            cleanupGuard?.();
            cleanupGuard = null;
            resolve(result);
          }
        };

        try {
          const tx = db.transaction([STORE_MEDIA], "readonly");
          cleanupGuard = this.createTransactionTimeoutGuard(db, tx, finish);
          const req = tx.objectStore(STORE_MEDIA).getKey(idRes.value);
          req.onsuccess = () => {
            foundKey = req.result;
          };
          req.onerror = () => {
            requestError = req.error;
          };
          tx.oncomplete = () => {
            finish(ok(foundKey !== undefined));
          };
          tx.onabort = () => {
            finish(err(mapMediaIdbError(requestError, tx.error, "transaction")));
          };
          tx.onerror = () => {
            finish(err(mapMediaIdbError(requestError, tx.error, "transaction")));
          };
        } catch (error) {
          finish(err(mapMediaIdbError(error, null, "transaction")));
        }
      });
    });
  }

  async listIds(): Promise<Result<readonly EntityId[], MediaStoreError>> {
    return this.runSafe(async () => {
      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }
      const db = dbRes.value;

      return new Promise<Result<readonly EntityId[], MediaStoreError>>((resolve) => {
        let settled = false;
        let requestError: unknown = null;
        let rawKeys: IDBValidKey[] = [];
        let cleanupGuard: (() => void) | null = null;
        const finish = (result: Result<readonly EntityId[], MediaStoreError>): void => {
          if (!settled) {
            settled = true;
            cleanupGuard?.();
            cleanupGuard = null;
            resolve(result);
          }
        };

        try {
          const tx = db.transaction([STORE_MEDIA], "readonly");
          cleanupGuard = this.createTransactionTimeoutGuard(db, tx, finish);
          const req = tx.objectStore(STORE_MEDIA).getAllKeys();
          req.onsuccess = () => {
            rawKeys = Array.isArray(req.result) ? req.result : [];
          };
          req.onerror = () => {
            requestError = req.error;
          };
          tx.oncomplete = () => {
            const ids = rawKeys.filter((key): key is string => typeof key === "string").sort();
            finish(ok(ids));
          };
          tx.onabort = () => {
            finish(err(mapMediaIdbError(requestError, tx.error, "transaction")));
          };
          tx.onerror = () => {
            finish(err(mapMediaIdbError(requestError, tx.error, "transaction")));
          };
        } catch (error) {
          finish(err(mapMediaIdbError(error, null, "transaction")));
        }
      });
    });
  }

  async delete(mediaId: EntityId): Promise<Result<void, MediaStoreError>> {
    return this.runSafe(async () => {
      const idRes = validateStrictMediaId(mediaId);
      if (!idRes.ok) {
        return idRes;
      }

      const dbRes = await this.openDatabase();
      if (!dbRes.ok) {
        return dbRes;
      }
      const db = dbRes.value;

      return new Promise<Result<void, MediaStoreError>>((resolve) => {
        let settled = false;
        let requestError: unknown = null;
        let cleanupGuard: (() => void) | null = null;
        const finish = (result: Result<void, MediaStoreError>): void => {
          if (!settled) {
            settled = true;
            cleanupGuard?.();
            cleanupGuard = null;
            resolve(result);
          }
        };

        try {
          const tx = db.transaction([STORE_MEDIA], "readwrite");
          cleanupGuard = this.createTransactionTimeoutGuard(db, tx, finish);
          const req = tx.objectStore(STORE_MEDIA).delete(idRes.value);
          req.onerror = () => {
            requestError = req.error;
          };
          tx.oncomplete = () => {
            finish(ok(undefined));
          };
          tx.onabort = () => {
            finish(err(mapMediaIdbError(requestError, tx.error, "transaction")));
          };
          tx.onerror = () => {
            finish(err(mapMediaIdbError(requestError, tx.error, "transaction")));
          };
        } catch (error) {
          finish(err(mapMediaIdbError(error, null, "transaction")));
        }
      });
    });
  }

  close(): void {
    this.connection.close();
  }

  private async runSafe<T>(
    operation: () => Promise<Result<T, MediaStoreError>>,
  ): Promise<Result<T, MediaStoreError>> {
    return this.connection.trackOperation(this.configError, operation);
  }

  private buildPersistableRecord(
    record: StoredMediaRecord,
    bytes: Uint8Array<ArrayBuffer>,
  ): Record<string, unknown> {
    if (canStructuredCloneSameRealmBlob()) {
      return {
        id: record.id,
        sha256: record.sha256,
        mime: record.mime,
        byte_size: record.byte_size,
        blob: record.blob,
        stored_at: record.stored_at,
      };
    }
    return {
      id: record.id,
      sha256: record.sha256,
      mime: record.mime,
      byte_size: record.byte_size,
      bytes,
      stored_at: record.stored_at,
    };
  }

  private createTransactionTimeoutGuard<T>(
    db: IDBDatabase,
    tx: IDBTransaction,
    finish: (result: Result<T, MediaStoreError>) => void,
  ): () => void {
    return this.connection.createTransactionTimeoutGuard(db, tx, finish);
  }

  private openDatabase(): Promise<Result<IDBDatabase, MediaStoreError>> {
    return this.connection.openDatabase();
  }
}

export class InMemoryBlueprintMediaStore implements BlueprintMediaStore {
  private readonly records = new Map<EntityId, StoredMediaRecord>();
  private readonly clock: () => IsoTimestamp;
  private closed = false;

  constructor(options?: { readonly clock?: () => IsoTimestamp }) {
    this.clock = options?.clock ?? defaultClock;
  }

  async put(
    ref: Pick<MediaRef, "id" | "sha256" | "mime">,
    blob: Blob,
  ): Promise<Result<StoredMediaRecord, MediaStoreError>> {
    if (this.closed) {
      return err({
        code: "STORAGE_UNAVAILABLE",
        message: "Media store has been closed.",
      });
    }

    const prepared = await prepareValidatedRecord(ref, blob, this.clock);
    if (!prepared.ok) {
      return prepared;
    }

    if (this.closed) {
      return err({
        code: "STORAGE_UNAVAILABLE",
        message: "Media store has been closed.",
      });
    }

    this.records.set(prepared.value.record.id, prepared.value.record);
    return ok(prepared.value.record);
  }

  async get(mediaId: EntityId): Promise<Result<StoredMediaRecord | null, MediaStoreError>> {
    if (this.closed) {
      return err({
        code: "STORAGE_UNAVAILABLE",
        message: "Media store has been closed.",
      });
    }

    const idRes = validateStrictMediaId(mediaId);
    if (!idRes.ok) {
      return idRes;
    }

    return ok(this.records.get(idRes.value) ?? null);
  }

  async has(mediaId: EntityId): Promise<Result<boolean, MediaStoreError>> {
    if (this.closed) {
      return err({
        code: "STORAGE_UNAVAILABLE",
        message: "Media store has been closed.",
      });
    }

    const idRes = validateStrictMediaId(mediaId);
    if (!idRes.ok) {
      return idRes;
    }

    return ok(this.records.has(idRes.value));
  }

  async listIds(): Promise<Result<readonly EntityId[], MediaStoreError>> {
    if (this.closed) {
      return err({
        code: "STORAGE_UNAVAILABLE",
        message: "Media store has been closed.",
      });
    }

    return ok([...this.records.keys()].sort());
  }

  async delete(mediaId: EntityId): Promise<Result<void, MediaStoreError>> {
    if (this.closed) {
      return err({
        code: "STORAGE_UNAVAILABLE",
        message: "Media store has been closed.",
      });
    }

    const idRes = validateStrictMediaId(mediaId);
    if (!idRes.ok) {
      return idRes;
    }

    this.records.delete(idRes.value);
    return ok(undefined);
  }

  close(): void {
    this.closed = true;
    this.records.clear();
  }
}

export async function cleanupOrphanedMedia(
  store: BlueprintMediaStore,
  referencedIds: ReadonlySet<EntityId>,
  retainedUndoIds: ReadonlySet<EntityId>,
): Promise<Result<{ readonly deleted_ids: readonly EntityId[] }, MediaStoreError>> {
  const listRes = await store.listIds();
  if (!listRes.ok) {
    return listRes;
  }

  const deletedIds: EntityId[] = [];
  for (const id of [...listRes.value].sort()) {
    if (referencedIds.has(id) || retainedUndoIds.has(id)) {
      continue;
    }
    const deleteRes = await store.delete(id);
    if (!deleteRes.ok) {
      return deleteRes;
    }
    deletedIds.push(id);
  }

  return ok({ deleted_ids: deletedIds });
}

import { err, ok, type Result } from "../domain/result";
import { validateEntityId } from "../domain/snapshot";
import { validateIsoTimestamp } from "../domain/temporal";
import type { EntityId, IsoTimestamp, MediaMimeType, MediaRef } from "../domain/types";
import { CASAOPS_DB_NAME, CASAOPS_DB_VERSION, STORE_MEDIA } from "./indexedDbStorageAdapter";

const STORE_SNAPSHOTS = "snapshots";
const STORE_META = "meta";
const STORE_ATTACHMENTS = "attachments";

const SHA256_LOWER_HEX_REGEX = /^[0-9a-f]{64}$/;
const ALLOWED_MEDIA_MIMES: ReadonlySet<string> = new Set<MediaMimeType>([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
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

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function wordToHex(word: number): string {
  return (word >>> 0).toString(16).padStart(8, "0");
}

function bytesToLowerHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return hex;
}

function sha256BytesSync(bytes: Uint8Array): string {
  const byteLen = bytes.length;
  const blockCount = Math.floor((byteLen + 9 + 63) / 64);
  const padded = new Uint8Array(blockCount * 64);
  padded.set(bytes);
  padded[byteLen] = 0x80;

  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  const bitLenHigh = Math.floor(byteLen / 0x20000000);
  const bitLenLow = (byteLen << 3) >>> 0;
  view.setUint32(padded.length - 8, bitLenHigh, false);
  view.setUint32(padded.length - 4, bitLenLow, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }

    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return (
    wordToHex(h0) +
    wordToHex(h1) +
    wordToHex(h2) +
    wordToHex(h3) +
    wordToHex(h4) +
    wordToHex(h5) +
    wordToHex(h6) +
    wordToHex(h7)
  );
}

/**
 * Computes a 64-character lowercase SHA-256 hex digest for raw binary bytes using Web Crypto
 * when available, falling back deterministically to pure TypeScript FIPS 180-4.
 */
export async function computeBytesSha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle !== undefined && typeof subtle.digest === "function") {
    try {
      const buffer = new ArrayBuffer(bytes.byteLength);
      const copy = new Uint8Array(buffer);
      copy.set(bytes);
      const digest = await subtle.digest("SHA-256", copy);
      return bytesToLowerHex(new Uint8Array(digest));
    } catch {
      return sha256BytesSync(bytes);
    }
  }
  return sha256BytesSync(bytes);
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

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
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

  const actualSha256 = await computeBytesSha256Hex(bytes);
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
  private readonly dbName: string;
  private readonly dbVersion: number;
  private readonly hasExplicitIndexedDb: boolean;
  private readonly explicitIndexedDb: IDBFactory | undefined;
  private readonly clock: () => IsoTimestamp;
  private readonly configError: MediaStoreError | null;

  private db: IDBDatabase | null = null;
  private dbPromise: Promise<Result<IDBDatabase, MediaStoreError>> | null = null;
  private closed = false;

  constructor(options?: {
    readonly dbName?: string;
    readonly dbVersion?: number;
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
    } else {
      this.configError = null;
    }

    this.dbName = options?.dbName ?? CASAOPS_DB_NAME;
    this.dbVersion = options?.dbVersion ?? CASAOPS_DB_VERSION;
    this.hasExplicitIndexedDb = options !== undefined && "indexedDB" in options;
    this.explicitIndexedDb = options?.indexedDB;
    this.clock = options?.clock ?? defaultClock;
  }

  async put(
    ref: Pick<MediaRef, "id" | "sha256" | "mime">,
    blob: Blob,
  ): Promise<Result<StoredMediaRecord, MediaStoreError>> {
    const preflight = this.checkReady();
    if (preflight !== null) {
      return err(preflight);
    }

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

    // Store native Blob when structuredClone supports it (all browsers); fall back to raw bytes
    // if a test runtime's Blob cannot be structured-cloned by fake-indexeddb.
    const payloadToStore = this.buildPersistableRecord(record, bytes);

    return new Promise<Result<StoredMediaRecord, MediaStoreError>>((resolve) => {
      let settled = false;
      let requestError: unknown = null;
      const finish = (result: Result<StoredMediaRecord, MediaStoreError>): void => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      try {
        const tx = db.transaction([STORE_MEDIA], "readwrite");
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
  }

  async get(mediaId: EntityId): Promise<Result<StoredMediaRecord | null, MediaStoreError>> {
    const preflight = this.checkReady();
    if (preflight !== null) {
      return err(preflight);
    }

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
      const finish = (result: Result<StoredMediaRecord | null, MediaStoreError>): void => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      try {
        const tx = db.transaction([STORE_MEDIA], "readonly");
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
  }

  async has(mediaId: EntityId): Promise<Result<boolean, MediaStoreError>> {
    const preflight = this.checkReady();
    if (preflight !== null) {
      return err(preflight);
    }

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
      const finish = (result: Result<boolean, MediaStoreError>): void => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      try {
        const tx = db.transaction([STORE_MEDIA], "readonly");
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
  }

  async listIds(): Promise<Result<readonly EntityId[], MediaStoreError>> {
    const preflight = this.checkReady();
    if (preflight !== null) {
      return err(preflight);
    }

    const dbRes = await this.openDatabase();
    if (!dbRes.ok) {
      return dbRes;
    }
    const db = dbRes.value;

    return new Promise<Result<readonly EntityId[], MediaStoreError>>((resolve) => {
      let settled = false;
      let requestError: unknown = null;
      let rawKeys: IDBValidKey[] = [];
      const finish = (result: Result<readonly EntityId[], MediaStoreError>): void => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      try {
        const tx = db.transaction([STORE_MEDIA], "readonly");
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
  }

  async delete(mediaId: EntityId): Promise<Result<void, MediaStoreError>> {
    const preflight = this.checkReady();
    if (preflight !== null) {
      return err(preflight);
    }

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
      const finish = (result: Result<void, MediaStoreError>): void => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      try {
        const tx = db.transaction([STORE_MEDIA], "readwrite");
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
  }

  close(): void {
    this.closed = true;
    const handle = this.db;
    this.db = null;
    this.dbPromise = null;
    if (handle !== null) {
      try {
        handle.close();
      } catch {
        // Ignore close errors during teardown
      }
    }
  }

  private checkReady(): MediaStoreError | null {
    if (this.closed) {
      return {
        code: "STORAGE_UNAVAILABLE",
        message: "Media store has been closed.",
      };
    }
    return this.configError;
  }

  private buildPersistableRecord(
    record: StoredMediaRecord,
    bytes: Uint8Array<ArrayBuffer>,
  ): Record<string, unknown> {
    if (typeof globalThis.structuredClone === "function") {
      try {
        const cloned: unknown = globalThis.structuredClone(record.blob);
        if (typeof Blob !== "undefined" && cloned instanceof Blob) {
          return {
            id: record.id,
            sha256: record.sha256,
            mime: record.mime,
            byte_size: record.byte_size,
            blob: record.blob,
            stored_at: record.stored_at,
          };
        }
      } catch {
        // Fallback for non-cloneable test Blob implementations (e.g., jsdom Blob under Node structuredClone)
      }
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

  private openDatabase(): Promise<Result<IDBDatabase, MediaStoreError>> {
    if (this.closed) {
      return Promise.resolve(
        err({
          code: "STORAGE_UNAVAILABLE",
          message: "Media store has been closed.",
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
      return Promise.resolve(err(mapMediaIdbError(error, null, "open")));
    }

    const openPromise = new Promise<Result<IDBDatabase, MediaStoreError>>((resolve) => {
      let settled = false;
      let upgradeError: unknown = null;

      const finish = (result: Result<IDBDatabase, MediaStoreError>): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (!result.ok && this.dbPromise === openPromise) {
          this.dbPromise = null;
        }
        resolve(result);
      };

      openRequest.onupgradeneeded = () => {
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

      openRequest.onsuccess = () => {
        const openedDb = openRequest.result;
        if (this.closed) {
          try {
            openedDb.close();
          } catch {
            // Ignore close failure on late handle
          }
          finish(
            err({
              code: "STORAGE_UNAVAILABLE",
              message: "Media store has been closed.",
            }),
          );
          return;
        }

        openedDb.onversionchange = () => {
          try {
            openedDb.close();
          } catch {
            // Ignore close failure during versionchange
          }
          this.clearCachedConnection(openedDb);
        };

        openedDb.onclose = () => {
          this.clearCachedConnection(openedDb);
        };

        this.db = openedDb;
        finish(ok(openedDb));
      };

      openRequest.onerror = () => {
        const reqErr = upgradeError ?? openRequest.error;
        const txErr = openRequest.transaction?.error ?? null;
        finish(err(mapMediaIdbError(reqErr, txErr, "open")));
      };
    });

    this.dbPromise = openPromise;
    return openPromise;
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

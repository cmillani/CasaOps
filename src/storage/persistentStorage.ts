export type PersistentStorageOutcome = "granted" | "denied" | "unsupported";

export type StorageEstimateResult =
  | {
      readonly supported: true;
      readonly usage_bytes: number | null;
      readonly quota_bytes: number | null;
      readonly usage_ratio: number | null;
    }
  | { readonly supported: false };

function getNavigatorStorage(): StorageManager | null {
  try {
    if (typeof navigator === "undefined" || navigator === null) {
      return null;
    }
    const storage = navigator.storage;
    if (storage === undefined || storage === null || typeof storage !== "object") {
      return null;
    }
    return storage;
  } catch {
    return null;
  }
}

function toValidNonNegativeBytes(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Requests browser persistent storage permission without ever throwing or blocking startup.
 */
export async function requestPersistentStorage(): Promise<PersistentStorageOutcome> {
  try {
    const storage = getNavigatorStorage();
    if (storage === null || typeof storage.persist !== "function") {
      return "unsupported";
    }
    const result: unknown = await storage.persist();
    if (typeof result !== "boolean") {
      return "unsupported";
    }
    return result ? "granted" : "denied";
  } catch {
    return "unsupported";
  }
}

/**
 * Checks whether browser persistent storage is currently granted without ever throwing.
 */
export async function isStoragePersisted(): Promise<boolean | "unsupported"> {
  try {
    const storage = getNavigatorStorage();
    if (storage === null || typeof storage.persisted !== "function") {
      return "unsupported";
    }
    const result: unknown = await storage.persisted();
    if (typeof result !== "boolean") {
      return "unsupported";
    }
    return result;
  } catch {
    return "unsupported";
  }
}

/**
 * Reads browser storage usage and quota estimates safely, computing usage_ratio only when both
 * values are finite non-negative numbers and quota > 0.
 */
export async function getStorageEstimate(): Promise<StorageEstimateResult> {
  try {
    const storage = getNavigatorStorage();
    if (storage === null || typeof storage.estimate !== "function") {
      return { supported: false };
    }
    const estimate: unknown = await storage.estimate();
    if (estimate === null || typeof estimate !== "object") {
      return { supported: false };
    }
    const record = estimate as { readonly usage?: unknown; readonly quota?: unknown };
    const usage_bytes = toValidNonNegativeBytes(record.usage);
    const quota_bytes = toValidNonNegativeBytes(record.quota);
    const rawRatio =
      usage_bytes !== null && quota_bytes !== null && quota_bytes > 0
        ? usage_bytes / quota_bytes
        : null;
    const usage_ratio = rawRatio !== null && Number.isFinite(rawRatio) ? rawRatio : null;

    return {
      supported: true,
      usage_bytes,
      quota_bytes,
      usage_ratio,
    };
  } catch {
    return { supported: false };
  }
}

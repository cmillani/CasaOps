import type { Result, SnapshotEnvelope } from "../domain";

export interface StorageError {
  readonly code: "NOT_FOUND" | "INVALID_JSON" | "INVALID_SNAPSHOT" | "STORAGE_UNAVAILABLE";
  readonly message: string;
}

/**
 * Pluggable persistence boundary isolating storage engines (IndexedDB, in-memory, etc.)
 * from domain and UI code.
 */
export interface StorageAdapter<TPayload> {
  load(): Promise<Result<SnapshotEnvelope<TPayload> | null, StorageError>>;
  save(snapshot: SnapshotEnvelope<TPayload>): Promise<Result<void, StorageError>>;
  clear(): Promise<Result<void, StorageError>>;
  exportJson(): Promise<Result<string, StorageError>>;
  importJson(rawJson: string): Promise<Result<SnapshotEnvelope<TPayload>, StorageError>>;
}

import { err, ok, type Result, type SnapshotEnvelope, validateSnapshotEnvelope } from "../domain";
import type { StorageAdapter, StorageError } from "./storageAdapter";

/**
 * In-memory StorageAdapter reference implementation for tests and baseline workflows
 * prior to the IndexedDB adapter implementation.
 */
export class InMemoryStorageAdapter<TPayload> implements StorageAdapter<TPayload> {
  private current: SnapshotEnvelope<TPayload> | null = null;

  async load(): Promise<Result<SnapshotEnvelope<TPayload> | null, StorageError>> {
    if (this.current === null) {
      return ok(null);
    }
    return ok(structuredClone(this.current));
  }

  async save(snapshot: SnapshotEnvelope<TPayload>): Promise<Result<void, StorageError>> {
    this.current = structuredClone(snapshot);
    return ok(undefined);
  }

  async clear(): Promise<Result<void, StorageError>> {
    this.current = null;
    return ok(undefined);
  }

  async exportJson(): Promise<Result<string, StorageError>> {
    if (this.current === null) {
      return err({
        code: "NOT_FOUND",
        message: "No snapshot is currently stored to export.",
      });
    }
    return ok(JSON.stringify(this.current, null, 2));
  }

  async importJson(rawJson: string): Promise<Result<SnapshotEnvelope<TPayload>, StorageError>> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return err({
        code: "INVALID_JSON",
        message: "Imported content is not valid JSON.",
      });
    }

    const validated = validateSnapshotEnvelope(parsed);
    if (!validated.ok) {
      return err({
        code: "INVALID_SNAPSHOT",
        message: validated.error.message,
      });
    }

    const typedEnvelope = validated.value as SnapshotEnvelope<TPayload>;
    this.current = structuredClone(typedEnvelope);
    return ok(structuredClone(typedEnvelope));
  }
}

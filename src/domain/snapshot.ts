import { err, ok, type Result } from "./result";

/**
 * Current persisted snapshot schema version for JSON export/import and local storage.
 */
export const SCHEMA_VERSION = 1 as const;

export type EntityId = string;

export interface EntityIdValidationError {
  readonly code: "EMPTY_ID" | "INVALID_CHARACTERS";
  readonly message: string;
}

export interface SnapshotEnvelope<TPayload> {
  readonly schema_version: number;
  readonly exported_at: string;
  readonly payload: TPayload;
}

export interface SnapshotValidationError {
  readonly code:
    | "INVALID_ENVELOPE"
    | "INVALID_SCHEMA_VERSION"
    | "UNSUPPORTED_SCHEMA_VERSION"
    | "INVALID_TIMESTAMP"
    | "MISSING_PAYLOAD";
  readonly message: string;
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function validateEntityId(value: string): Result<EntityId, EntityIdValidationError> {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return err({
      code: "EMPTY_ID",
      message: "Entity identifier must not be empty.",
    });
  }
  if (hasControlCharacter(trimmed)) {
    return err({
      code: "INVALID_CHARACTERS",
      message: "Entity identifier must not contain control characters.",
    });
  }
  return ok(trimmed);
}

export function createSnapshotEnvelope<TPayload>(
  payload: TPayload,
  exportedAt: string,
): SnapshotEnvelope<TPayload> {
  return {
    schema_version: SCHEMA_VERSION,
    exported_at: exportedAt,
    payload,
  };
}

export function validateSnapshotEnvelope(
  input: unknown,
): Result<SnapshotEnvelope<unknown>, SnapshotValidationError> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return err({
      code: "INVALID_ENVELOPE",
      message: "Snapshot must be a non-null JSON object.",
    });
  }

  const record = input as Record<string, unknown>;
  const version = record.schema_version;

  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return err({
      code: "INVALID_SCHEMA_VERSION",
      message: "Snapshot schema_version must be a positive integer.",
    });
  }

  if (version > SCHEMA_VERSION) {
    return err({
      code: "UNSUPPORTED_SCHEMA_VERSION",
      message: `Snapshot schema_version ${version} is newer than supported version ${SCHEMA_VERSION}.`,
    });
  }

  const exportedAt = record.exported_at;
  if (
    typeof exportedAt !== "string" ||
    exportedAt.trim() === "" ||
    Number.isNaN(Date.parse(exportedAt))
  ) {
    return err({
      code: "INVALID_TIMESTAMP",
      message: "Snapshot exported_at must be a valid ISO-8601 timestamp string.",
    });
  }

  const payload = record.payload;
  if (payload === undefined || payload === null) {
    return err({
      code: "MISSING_PAYLOAD",
      message: "Snapshot payload must be defined.",
    });
  }

  return ok({
    schema_version: version,
    exported_at: exportedAt,
    payload,
  });
}

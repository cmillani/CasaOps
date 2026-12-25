import { err, ok, type Result } from "./result";
import { validateIsoTimestamp } from "./temporal";
import type { IsoTimestamp } from "./types";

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
  readonly exported_at: IsoTimestamp;
  readonly payload: TPayload;
}

export interface SnapshotValidationIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
  readonly allowed_fields?: readonly string[];
  readonly cycle?: unknown;
  readonly cycle_node_ids?: readonly EntityId[];
}

export type PayloadValidator<TPayload> = (payload: unknown) => Result<TPayload, string>;

export type StructuredPayloadValidator<TPayload> = (
  payload: unknown,
) => Result<TPayload, readonly SnapshotValidationIssue[]>;

export interface NormalizationContext {
  readonly exported_at: IsoTimestamp;
  readonly source_version: number;
}

export interface NormalizedPayloadResult {
  readonly payload: unknown;
  readonly defaults_applied: boolean;
  readonly issues: readonly SnapshotValidationIssue[];
}

export type PayloadNormalizer = (
  payload: unknown,
  ctx: NormalizationContext,
) => NormalizedPayloadResult;

export interface SnapshotValidationError {
  readonly code:
    | "INVALID_ENVELOPE"
    | "INVALID_SCHEMA_VERSION"
    | "UNSUPPORTED_SCHEMA_VERSION"
    | "INVALID_TIMESTAMP"
    | "MISSING_PAYLOAD"
    | "INVALID_PAYLOAD";
  readonly message: string;
  readonly issues: readonly SnapshotValidationIssue[];
  readonly found_version?: number;
  readonly supported_version?: number;
}

const ALLOWED_ENVELOPE_FIELDS = ["schema_version", "exported_at", "payload"] as const;
const ALLOWED_ENVELOPE_FIELD_SET: ReadonlySet<string> = new Set(ALLOWED_ENVELOPE_FIELDS);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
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
  exportedAt: IsoTimestamp,
): SnapshotEnvelope<TPayload> {
  return {
    schema_version: SCHEMA_VERSION,
    exported_at: exportedAt,
    payload,
  };
}

export function prefixPayloadIssues(
  issues: readonly SnapshotValidationIssue[],
): readonly SnapshotValidationIssue[] {
  return issues.map((issue) => {
    let prefixedPath: string;
    if (issue.path.length === 0) {
      prefixedPath = "payload";
    } else if (issue.path.startsWith("[")) {
      prefixedPath = `payload${issue.path}`;
    } else {
      prefixedPath = `payload.${issue.path}`;
    }
    return {
      ...issue,
      path: prefixedPath,
    };
  });
}

export function adaptStringPayloadValidator<TPayload>(
  validator: PayloadValidator<TPayload>,
): StructuredPayloadValidator<TPayload> {
  return (payload: unknown): Result<TPayload, readonly SnapshotValidationIssue[]> => {
    const result = validator(payload);
    if (result.ok) {
      return result;
    }
    return err([
      {
        code: "INVALID_PAYLOAD",
        path: "",
        message: result.error,
      },
    ]);
  };
}

export function validateSnapshotEnvelope(
  input: unknown,
  maxSupportedVersion: number = SCHEMA_VERSION,
): Result<SnapshotEnvelope<unknown>, SnapshotValidationError> {
  // 1. Plain object check
  if (!isPlainObject(input)) {
    const message = "Snapshot must be a non-null JSON object.";
    return err({
      code: "INVALID_ENVELOPE",
      message,
      issues: [{ code: "INVALID_ENVELOPE", path: "", message }],
    });
  }

  // 2. schema_version type/range check
  const version = input.schema_version;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    const message = "Snapshot schema_version must be a positive safe integer.";
    return err({
      code: "INVALID_SCHEMA_VERSION",
      message,
      issues: [{ code: "INVALID_SCHEMA_VERSION", path: "schema_version", message }],
    });
  }

  // 3. Future-version check (BEFORE top-level key allowlist)
  if (version > maxSupportedVersion) {
    const message = `Snapshot schema_version ${version} is newer than supported version ${maxSupportedVersion}.`;
    return err({
      code: "UNSUPPORTED_SCHEMA_VERSION",
      message,
      found_version: version,
      supported_version: maxSupportedVersion,
      issues: [{ code: "UNSUPPORTED_SCHEMA_VERSION", path: "schema_version", message }],
    });
  }

  // 4. Strict top-level key allowlist
  const unknownKeys = Object.keys(input).filter((key) => !ALLOWED_ENVELOPE_FIELD_SET.has(key));
  if (unknownKeys.length > 0) {
    const issues: SnapshotValidationIssue[] = unknownKeys.map((key) => ({
      code: "UNKNOWN_ENVELOPE_FIELD",
      path: key,
      allowed_fields: ALLOWED_ENVELOPE_FIELDS,
      message: `Unknown envelope field "${key}". Allowed fields: ${ALLOWED_ENVELOPE_FIELDS.join(", ")}.`,
    }));
    return err({
      code: "INVALID_ENVELOPE",
      message: `Snapshot envelope contains unexpected top-level field(s): ${unknownKeys.join(", ")}.`,
      issues,
    });
  }

  // 5. exported_at strict Gregorian check
  const exportedAt = input.exported_at;
  if (typeof exportedAt !== "string") {
    const message = "Snapshot exported_at must be a valid ISO-8601 timestamp string.";
    return err({
      code: "INVALID_TIMESTAMP",
      message,
      issues: [{ code: "INVALID_TIMESTAMP", path: "exported_at", message }],
    });
  }

  const timestampResult = validateIsoTimestamp(exportedAt);
  if (!timestampResult.ok) {
    return err({
      code: "INVALID_TIMESTAMP",
      message: timestampResult.error.message,
      issues: [
        {
          code: "INVALID_TIMESTAMP",
          path: "exported_at",
          message: timestampResult.error.message,
        },
      ],
    });
  }

  // 6. payload presence check
  const payload = input.payload;
  if (payload === undefined || payload === null) {
    const message = "Snapshot payload must be defined.";
    return err({
      code: "MISSING_PAYLOAD",
      message,
      issues: [{ code: "MISSING_PAYLOAD", path: "payload", message }],
    });
  }

  return ok({
    schema_version: version,
    exported_at: timestampResult.value,
    payload,
  });
}

export function validateStructuredSnapshotEnvelope<TPayload>(
  input: unknown,
  validatePayload: StructuredPayloadValidator<TPayload>,
  maxSupportedVersion: number = SCHEMA_VERSION,
): Result<SnapshotEnvelope<TPayload>, SnapshotValidationError> {
  const envelopeResult = validateSnapshotEnvelope(input, maxSupportedVersion);
  if (!envelopeResult.ok) {
    return envelopeResult;
  }

  const payloadResult = validatePayload(envelopeResult.value.payload);
  if (!payloadResult.ok) {
    const prefixedIssues = prefixPayloadIssues(payloadResult.error);
    const firstIssue = prefixedIssues[0];
    const message = firstIssue?.message ?? "Snapshot payload failed validation.";
    return err({
      code: "INVALID_PAYLOAD",
      message,
      issues: prefixedIssues,
    });
  }

  return ok({
    schema_version: envelopeResult.value.schema_version,
    exported_at: envelopeResult.value.exported_at,
    payload: payloadResult.value,
  });
}

export function validateTypedSnapshotEnvelope<TPayload>(
  input: unknown,
  validatePayload: PayloadValidator<TPayload>,
  maxSupportedVersion: number = SCHEMA_VERSION,
): Result<SnapshotEnvelope<TPayload>, SnapshotValidationError> {
  return validateStructuredSnapshotEnvelope(
    input,
    adaptStringPayloadValidator(validatePayload),
    maxSupportedVersion,
  );
}

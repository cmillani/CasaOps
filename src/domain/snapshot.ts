import { err, ok, type Result } from "./result";
import { validateIsoTimestamp } from "./temporal";
import type { IsoTimestamp, MediaMimeType } from "./types";

/**
 * Current persisted snapshot schema version for JSON export/import and local storage.
 */
export const SCHEMA_VERSION = 3 as const;

export type EntityId = string;

export interface EntityIdValidationError {
  readonly code: "EMPTY_ID" | "INVALID_CHARACTERS";
  readonly message: string;
}

export interface SnapshotMediaEntry {
  readonly mime: MediaMimeType;
  readonly sha256: string;
  readonly data_base64: string;
}

export type SnapshotMediaMap = Readonly<Record<EntityId, SnapshotMediaEntry>>;

export interface SnapshotEnvelope<TPayload> {
  readonly schema_version: number;
  readonly exported_at: IsoTimestamp;
  readonly payload: TPayload;
  readonly media?: SnapshotMediaMap;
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

const ALLOWED_V1_ENVELOPE_FIELDS = ["schema_version", "exported_at", "payload"] as const;
const ALLOWED_V1_ENVELOPE_FIELD_SET: ReadonlySet<string> = new Set(ALLOWED_V1_ENVELOPE_FIELDS);

const ALLOWED_V2_ENVELOPE_FIELDS = ["schema_version", "exported_at", "payload", "media"] as const;
const ALLOWED_V2_ENVELOPE_FIELD_SET: ReadonlySet<string> = new Set(ALLOWED_V2_ENVELOPE_FIELDS);

const ALLOWED_MEDIA_ENTRY_FIELDS = ["data_base64", "mime", "sha256"] as const;
const ALLOWED_MEDIA_ENTRY_FIELD_SET: ReadonlySet<string> = new Set(ALLOWED_MEDIA_ENTRY_FIELDS);

const ALLOWED_MEDIA_MIME_SET: ReadonlySet<string> = new Set<MediaMimeType>([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

const SHA256_LOWER_HEX_REGEX = /^[0-9a-f]{64}$/;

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

function setOwnEntry<T>(record: Record<EntityId, T>, key: EntityId, value: T): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function validateSnapshotMediaMap(
  rawMedia: unknown,
): Result<SnapshotMediaMap, readonly SnapshotValidationIssue[]> {
  if (!isPlainObject(rawMedia)) {
    return err([
      {
        code: "INVALID_ENVELOPE",
        path: "media",
        message: "Snapshot media must be a non-null JSON object map.",
      },
    ]);
  }

  const issues: SnapshotValidationIssue[] = [];
  const validated: Record<EntityId, SnapshotMediaEntry> = {};

  for (const mediaId of Object.keys(rawMedia).sort()) {
    const basePath = `media.${mediaId}`;
    const idRes = validateEntityId(mediaId);
    if (!idRes.ok || idRes.value !== mediaId) {
      issues.push({
        code: "INVALID_ENVELOPE",
        path: basePath,
        message: !idRes.ok
          ? idRes.error.message
          : `Media identifier "${mediaId}" must not have leading or trailing whitespace.`,
      });
      continue;
    }

    const rawEntry = rawMedia[mediaId];
    if (!isPlainObject(rawEntry)) {
      issues.push({
        code: "INVALID_ENVELOPE",
        path: basePath,
        message: `Snapshot media entry at "${basePath}" must be a non-null JSON object.`,
      });
      continue;
    }

    const startIssueCount = issues.length;
    for (const key of Object.keys(rawEntry).sort()) {
      if (!ALLOWED_MEDIA_ENTRY_FIELD_SET.has(key)) {
        issues.push({
          code: "UNKNOWN_ENVELOPE_FIELD",
          path: `${basePath}.${key}`,
          allowed_fields: ALLOWED_MEDIA_ENTRY_FIELDS,
          message: `Unknown media entry field "${key}" at "${basePath}.${key}". Allowed fields: ${ALLOWED_MEDIA_ENTRY_FIELDS.join(", ")}.`,
        });
      }
    }

    const mime = rawEntry.mime;
    if (typeof mime !== "string" || !ALLOWED_MEDIA_MIME_SET.has(mime)) {
      issues.push({
        code: "INVALID_ENVELOPE",
        path: `${basePath}.mime`,
        message: `Media entry "${mediaId}" mime must be one of image/png, image/jpeg, or image/webp.`,
      });
    }

    const sha256 = rawEntry.sha256;
    if (typeof sha256 !== "string" || !SHA256_LOWER_HEX_REGEX.test(sha256)) {
      issues.push({
        code: "INVALID_ENVELOPE",
        path: `${basePath}.sha256`,
        message: `Media entry "${mediaId}" sha256 must be a 64-character lowercase hex string.`,
      });
    }

    const dataBase64 = rawEntry.data_base64;
    if (typeof dataBase64 !== "string" || dataBase64.trim().length === 0) {
      issues.push({
        code: "INVALID_ENVELOPE",
        path: `${basePath}.data_base64`,
        message: `Media entry "${mediaId}" data_base64 must be a non-empty string.`,
      });
    }

    if (
      issues.length === startIssueCount &&
      typeof mime === "string" &&
      typeof sha256 === "string" &&
      typeof dataBase64 === "string"
    ) {
      setOwnEntry(validated, mediaId, {
        mime: mime as MediaMimeType,
        sha256,
        data_base64: dataBase64,
      });
    }
  }

  if (issues.length > 0) {
    return err(issues);
  }

  return ok(validated);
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
  media?: SnapshotMediaMap,
): SnapshotEnvelope<TPayload> {
  return {
    schema_version: SCHEMA_VERSION,
    exported_at: exportedAt,
    payload,
    ...(media !== undefined ? { media } : {}),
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

  // 4. Strict top-level key allowlist (v1 excludes "media"; v2+ accepts optional "media")
  const allowedFields = version >= 2 ? ALLOWED_V2_ENVELOPE_FIELDS : ALLOWED_V1_ENVELOPE_FIELDS;
  const allowedFieldSet =
    version >= 2 ? ALLOWED_V2_ENVELOPE_FIELD_SET : ALLOWED_V1_ENVELOPE_FIELD_SET;
  const unknownKeys = Object.keys(input).filter((key) => !allowedFieldSet.has(key));
  if (unknownKeys.length > 0) {
    const issues: SnapshotValidationIssue[] = unknownKeys.map((key) => ({
      code: "UNKNOWN_ENVELOPE_FIELD",
      path: key,
      allowed_fields: allowedFields,
      message: `Unknown envelope field "${key}". Allowed fields: ${allowedFields.join(", ")}.`,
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

  // 7. Optional v2+ media map strict validation
  let validatedMedia: SnapshotMediaMap | undefined;
  if (version >= 2 && Object.hasOwn(input, "media") && input.media !== undefined) {
    const mediaResult = validateSnapshotMediaMap(input.media);
    if (!mediaResult.ok) {
      const firstIssue = mediaResult.error[0];
      return err({
        code: "INVALID_ENVELOPE",
        message: firstIssue?.message ?? "Snapshot media failed validation.",
        issues: mediaResult.error,
      });
    }
    validatedMedia = mediaResult.value;
  }

  return ok({
    schema_version: version,
    exported_at: timestampResult.value,
    payload,
    ...(validatedMedia !== undefined ? { media: validatedMedia } : {}),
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
    ...(envelopeResult.value.media !== undefined ? { media: envelopeResult.value.media } : {}),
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

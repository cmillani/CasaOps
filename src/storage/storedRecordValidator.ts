import { canonicalStringify, utf8ByteLength } from "../domain/backupFreshness";
import { err, ok, type Result } from "../domain/result";
import {
  type PayloadNormalizer,
  prefixPayloadIssues,
  type SnapshotEnvelope,
  type SnapshotValidationIssue,
  type StructuredPayloadValidator,
  validateSnapshotEnvelope,
} from "../domain/snapshot";
import {
  migrateSnapshotEnvelope,
  type SnapshotMigrationRegistry,
} from "../domain/snapshotMigration";
import { validateIsoDate, validateIsoTimestamp } from "../domain/temporal";
import type { IsoDate, IsoTimestamp } from "../domain/types";
import { sha256Hex } from "./checksum";

export type CurrentStorageState =
  "empty" | "valid" | "corrupt" | "unsupported_version" | "migration_failed";

export type PreImportBackupKind = "pre_import_backup" | "post_restore_redo";

export interface StoredSnapshotRecord {
  readonly envelope: unknown;
  readonly saved_at: IsoTimestamp;
}

export interface StoredPreImportBackupRecord {
  readonly envelope: unknown;
  readonly saved_at: IsoTimestamp;
  readonly kind: PreImportBackupKind;
  readonly original_revision: number;
  readonly original_first_modified_at: IsoTimestamp | null;
  readonly original_last_modified_at: IsoTimestamp | null;
  readonly original_last_exported_at: IsoTimestamp | null;
  readonly original_unexported_change_count: number;
  readonly original_nudge_dismissed_at: IsoTimestamp | null;
  readonly original_nudge_dismissed_change_count: number | null;
}

export interface StoredPreMigrationBackupRecord {
  readonly envelope: unknown;
  readonly saved_at: IsoTimestamp;
  readonly original_revision: number;
  readonly from_version: number;
}

export interface StoredRecordValidationOptions<TPayload> {
  readonly validatePayload: StructuredPayloadValidator<TPayload>;
  readonly migrations: SnapshotMigrationRegistry;
  readonly schemaVersion: number;
}

export type StoredRecordValidationSyncResult<TPayload> =
  | { readonly state: "empty" }
  | {
      readonly state: "valid";
      readonly snapshot: SnapshotEnvelope<TPayload>;
      readonly migrated_from_version: number | null;
      readonly saved_at: IsoTimestamp;
    }
  | {
      readonly state: "corrupt";
      readonly message: string;
      readonly issues: readonly SnapshotValidationIssue[];
    }
  | {
      readonly state: "unsupported_version";
      readonly message: string;
      readonly issues: readonly SnapshotValidationIssue[];
      readonly found_version: number;
      readonly supported_version: number;
    }
  | {
      readonly state: "migration_failed";
      readonly message: string;
      readonly issues: readonly SnapshotValidationIssue[];
      readonly from_version?: number;
      readonly to_version?: number;
    };

export type StoredRecordValidationAsyncResult<TPayload> =
  | Exclude<StoredRecordValidationSyncResult<TPayload>, { readonly state: "valid" }>
  | {
      readonly state: "valid";
      readonly snapshot: SnapshotEnvelope<TPayload>;
      readonly migrated_from_version: number | null;
      readonly saved_at: IsoTimestamp;
      readonly checksum: string;
    };

export interface ImportPipelineOptions<TPayload> extends StoredRecordValidationOptions<TPayload> {
  readonly normalizePayload?: PayloadNormalizer;
  readonly maxJsonBytes: number;
}

export interface ValidatedImportPayload<TPayload> {
  readonly snapshot: SnapshotEnvelope<TPayload>;
  readonly incoming_schema_version: number;
  readonly migrated_from_version: number | null;
  readonly normalized_defaults_applied: boolean;
  readonly checksum: string;
}

export interface ImportPipelineError {
  readonly code:
    | "PAYLOAD_TOO_LARGE"
    | "INVALID_JSON"
    | "INVALID_SNAPSHOT"
    | "UNSUPPORTED_SCHEMA_VERSION"
    | "MIGRATION_FAILED";
  readonly message: string;
  readonly issues?: readonly SnapshotValidationIssue[];
  readonly byte_size?: number;
  readonly max_bytes?: number;
  readonly found_version?: number;
  readonly supported_version?: number;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Synchronous pure classifier for already-stored records.
 * Safe to invoke inside open IndexedDB `readwrite` transactions (never awaits Web Crypto)
 * and never runs seed normalization on already-persisted records.
 */
export function validateStoredRecordSync<TPayload>(
  record: unknown,
  options: StoredRecordValidationOptions<TPayload>,
): StoredRecordValidationSyncResult<TPayload> {
  if (record === undefined) {
    return { state: "empty" };
  }

  if (!isPlainObject(record)) {
    const message = "Stored snapshot record is not a plain object.";
    return {
      state: "corrupt",
      message,
      issues: [{ code: "CORRUPT_STORED_DATA", path: "snapshot", message }],
    };
  }

  const envelopeResult = validateSnapshotEnvelope(record.envelope, options.schemaVersion);
  if (!envelopeResult.ok) {
    if (envelopeResult.error.code === "UNSUPPORTED_SCHEMA_VERSION") {
      return {
        state: "unsupported_version",
        message: envelopeResult.error.message,
        issues: envelopeResult.error.issues,
        found_version: envelopeResult.error.found_version ?? options.schemaVersion + 1,
        supported_version: envelopeResult.error.supported_version ?? options.schemaVersion,
      };
    }
    return {
      state: "corrupt",
      message: envelopeResult.error.message,
      issues: envelopeResult.error.issues,
    };
  }

  let savedAt: IsoTimestamp = envelopeResult.value.exported_at;
  if (typeof record.saved_at === "string") {
    const savedAtResult = validateIsoTimestamp(record.saved_at);
    if (savedAtResult.ok) {
      savedAt = savedAtResult.value;
    }
  }

  const migrationResult = migrateSnapshotEnvelope(
    envelopeResult.value,
    options.migrations,
    options.schemaVersion,
  );
  if (!migrationResult.ok) {
    if (migrationResult.error.code === "UNSUPPORTED_SCHEMA_VERSION") {
      return {
        state: "unsupported_version",
        message: migrationResult.error.message,
        issues: migrationResult.error.issues,
        found_version: migrationResult.error.found_version ?? envelopeResult.value.schema_version,
        supported_version: migrationResult.error.supported_version ?? options.schemaVersion,
      };
    }
    return {
      state: "migration_failed",
      message: migrationResult.error.message,
      issues: migrationResult.error.issues,
      ...(migrationResult.error.from_version !== undefined
        ? { from_version: migrationResult.error.from_version }
        : {}),
      ...(migrationResult.error.to_version !== undefined
        ? { to_version: migrationResult.error.to_version }
        : {}),
    };
  }

  const payloadResult = options.validatePayload(migrationResult.value.envelope.payload);
  if (!payloadResult.ok) {
    const prefixedIssues = prefixPayloadIssues(payloadResult.error);
    const message = prefixedIssues[0]?.message ?? "Stored snapshot payload failed validation.";
    return {
      state: "corrupt",
      message,
      issues: prefixedIssues,
    };
  }

  return {
    state: "valid",
    snapshot: {
      schema_version: migrationResult.value.envelope.schema_version,
      exported_at: migrationResult.value.envelope.exported_at,
      payload: payloadResult.value,
    },
    migrated_from_version: migrationResult.value.migrated_from_version,
    saved_at: savedAt,
  };
}

/**
 * Async stored-record validation wrapper for read paths outside `readwrite` transactions.
 * Computes the canonical payload SHA-256 checksum when the record is valid.
 */
export async function readAndValidateStoredRecord<TPayload>(
  record: unknown,
  options: StoredRecordValidationOptions<TPayload>,
): Promise<StoredRecordValidationAsyncResult<TPayload>> {
  const result = validateStoredRecordSync(record, options);
  if (result.state !== "valid") {
    return result;
  }

  const checksum = await sha256Hex(canonicalStringify(result.snapshot.payload));
  return {
    ...result,
    checksum,
  };
}

/**
 * Shared zero-mutation import validation pipeline:
 * 1. UTF-8 byte size check
 * 2. JSON.parse
 * 3. Envelope validation
 * 4. Optional seed normalization (runs BEFORE migration)
 * 5. Schema migration
 * 6. Structured payload validation (combining normalization + downstream issues without short-circuiting)
 * 7. Canonical payload SHA-256 checksum
 */
export async function runImportValidationPipeline<TPayload>(
  rawJson: string,
  options: ImportPipelineOptions<TPayload>,
): Promise<Result<ValidatedImportPayload<TPayload>, ImportPipelineError>> {
  const byteSize = utf8ByteLength(rawJson);
  if (byteSize > options.maxJsonBytes) {
    return err({
      code: "PAYLOAD_TOO_LARGE",
      message: `Import payload size (${byteSize} bytes) exceeds maximum allowed size (${options.maxJsonBytes} bytes).`,
      byte_size: byteSize,
      max_bytes: options.maxJsonBytes,
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Invalid JSON syntax.";
    return err({
      code: "INVALID_JSON",
      message: `Import file is not valid JSON: ${detail}`,
    });
  }

  const envelopeResult = validateSnapshotEnvelope(parsed, options.schemaVersion);
  if (!envelopeResult.ok) {
    if (envelopeResult.error.code === "UNSUPPORTED_SCHEMA_VERSION") {
      return err({
        code: "UNSUPPORTED_SCHEMA_VERSION",
        message: envelopeResult.error.message,
        issues: envelopeResult.error.issues,
        ...(envelopeResult.error.found_version !== undefined
          ? { found_version: envelopeResult.error.found_version }
          : {}),
        ...(envelopeResult.error.supported_version !== undefined
          ? { supported_version: envelopeResult.error.supported_version }
          : {}),
      });
    }
    return err({
      code: "INVALID_SNAPSHOT",
      message: envelopeResult.error.message,
      issues: envelopeResult.error.issues,
    });
  }

  const incomingSchemaVersion = envelopeResult.value.schema_version;

  let normalizedPayload: unknown = envelopeResult.value.payload;
  let normalizedDefaultsApplied = false;
  let normIssues: readonly SnapshotValidationIssue[] = [];

  if (options.normalizePayload !== undefined) {
    const normResult = options.normalizePayload(envelopeResult.value.payload, {
      exported_at: envelopeResult.value.exported_at,
      source_version: incomingSchemaVersion,
    });
    normalizedPayload = normResult.payload;
    normalizedDefaultsApplied = normResult.defaults_applied;
    normIssues = normResult.issues;
  }

  const migrationResult = migrateSnapshotEnvelope(
    {
      ...envelopeResult.value,
      payload: normalizedPayload,
    },
    options.migrations,
    options.schemaVersion,
  );

  if (!migrationResult.ok) {
    const combinedIssues = [
      ...prefixPayloadIssues(normIssues),
      ...prefixPayloadIssues(migrationResult.error.issues),
    ];

    if (migrationResult.error.code === "UNSUPPORTED_SCHEMA_VERSION") {
      return err({
        code: "UNSUPPORTED_SCHEMA_VERSION",
        message: migrationResult.error.message,
        issues: combinedIssues,
        ...(migrationResult.error.found_version !== undefined
          ? { found_version: migrationResult.error.found_version }
          : {}),
        ...(migrationResult.error.supported_version !== undefined
          ? { supported_version: migrationResult.error.supported_version }
          : {}),
      });
    }

    return err({
      code: "MIGRATION_FAILED",
      message: migrationResult.error.message,
      issues: combinedIssues,
    });
  }

  const payloadResult = options.validatePayload(migrationResult.value.envelope.payload);
  if (normIssues.length > 0 || !payloadResult.ok) {
    const combinedIssues = [
      ...prefixPayloadIssues(normIssues),
      ...(payloadResult.ok ? [] : prefixPayloadIssues(payloadResult.error)),
    ];
    const message = combinedIssues[0]?.message ?? "Imported snapshot payload failed validation.";
    return err({
      code: "INVALID_SNAPSHOT",
      message,
      issues: combinedIssues,
    });
  }

  const checksum = await sha256Hex(canonicalStringify(payloadResult.value));

  return ok({
    snapshot: {
      schema_version: migrationResult.value.envelope.schema_version,
      exported_at: migrationResult.value.envelope.exported_at,
      payload: payloadResult.value,
    },
    incoming_schema_version: incomingSchemaVersion,
    migrated_from_version: migrationResult.value.migrated_from_version,
    normalized_defaults_applied: normalizedDefaultsApplied,
    checksum,
  });
}

/**
 * Safely serializes an arbitrary stored record (extracting `.envelope` when present and defined)
 * without throwing on `undefined`, `null`, primitives, `BigInt`, or circular references, while
 * preserving non-cyclic shared object references via an ancestor stack.
 */
export function safeSerializeRawRecord(record: unknown): string {
  const target: unknown =
    isPlainObject(record) && "envelope" in record && record.envelope !== undefined
      ? record.envelope
      : record;

  const ancestors: object[] = [];

  function replacer(this: unknown, _key: string, value: unknown): unknown {
    if (typeof value === "bigint") {
      return value.toString();
    }

    if (typeof value !== "object" || value === null) {
      return value;
    }

    while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) {
      ancestors.pop();
    }

    if (ancestors.includes(value)) {
      return "[Circular]";
    }

    ancestors.push(value);
    return value;
  }

  const serialized = JSON.stringify(target, replacer, 2);
  return serialized === undefined ? "null" : serialized;
}

export function validateExpectedRevision(
  value: number | undefined,
): Result<number | undefined, { readonly code: "INVALID_INPUT"; readonly message: string }> {
  if (value === undefined) {
    return ok(undefined);
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return err({
      code: "INVALID_INPUT",
      message: "expected_revision must be a non-negative safe integer.",
    });
  }
  return ok(value);
}

export function validateOptionalTimestamp(
  value: IsoTimestamp | undefined,
  fallback: () => IsoTimestamp,
): Result<IsoTimestamp, { readonly code: "INVALID_INPUT"; readonly message: string }> {
  const candidate: unknown = value === undefined ? fallback() : value;
  if (typeof candidate !== "string") {
    return err({
      code: "INVALID_INPUT",
      message: "Timestamp must be a valid ISO-8601 timestamp string.",
    });
  }
  const result = validateIsoTimestamp(candidate);
  if (!result.ok) {
    return err({
      code: "INVALID_INPUT",
      message: result.error.message,
    });
  }
  return ok(result.value);
}

export function validateOptionalLocalDate(
  value: IsoDate | undefined,
  fallback: () => IsoDate,
): Result<IsoDate, { readonly code: "INVALID_INPUT"; readonly message: string }> {
  const candidate: unknown = value === undefined ? fallback() : value;
  if (typeof candidate !== "string") {
    return err({
      code: "INVALID_INPUT",
      message: "Local date must be a valid YYYY-MM-DD ISO date string.",
    });
  }
  const result = validateIsoDate(candidate);
  if (!result.ok) {
    return err({
      code: "INVALID_INPUT",
      message: result.error.message,
    });
  }
  return ok(result.value);
}

export function isIncomingOlderThanCurrent(input: {
  readonly current_state: CurrentStorageState;
  readonly is_identical_to_current: boolean;
  readonly incoming_exported_at: IsoTimestamp;
  readonly current_unexported_change_count: number;
  readonly current_last_exported_at: IsoTimestamp | null;
  readonly current_snapshot_exported_at: IsoTimestamp | null;
  readonly current_last_modified_at: IsoTimestamp | null;
}): boolean {
  if (input.current_state !== "valid" || input.is_identical_to_current) {
    return false;
  }

  const referenceTimestamp =
    input.current_unexported_change_count === 0 && input.current_last_exported_at === null
      ? input.current_snapshot_exported_at
      : input.current_last_modified_at;

  if (referenceTimestamp === null) {
    return false;
  }

  const incomingMs = Date.parse(input.incoming_exported_at);
  const referenceMs = Date.parse(referenceTimestamp);

  if (Number.isNaN(incomingMs) || Number.isNaN(referenceMs)) {
    return false;
  }

  return incomingMs < referenceMs;
}

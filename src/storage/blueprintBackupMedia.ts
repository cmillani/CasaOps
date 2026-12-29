import { err, ok, type Result } from "../domain/result";
import {
  type SnapshotEnvelope,
  type SnapshotMediaEntry,
  type SnapshotMediaMap,
  validateEntityId,
} from "../domain/snapshot";
import type { CasaOpsGraph, EntityId, FloorPlan, MediaMimeType } from "../domain/types";
import {
  type BlueprintMediaStore,
  type MediaStoreError,
  type MediaStoreErrorCode,
  readBlobBytes,
  type StoredMediaRecord,
} from "./blueprintMediaStore";
import { sha256BytesHex } from "./checksum";

export const MEDIA_EXPORT_WARN_BYTES = 25 * 1024 * 1024;
export const MEDIA_EXPORT_MAX_BYTES = 100 * 1024 * 1024;

export interface MediaExportPlan {
  readonly local_media_ids: readonly EntityId[];
  readonly missing_floor_count: number;
  readonly total_media_bytes: number;
  readonly estimated_encoded_bytes: number;
  readonly status: "ok" | "warn_large" | "too_large";
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_LOOKUP: ReadonlyMap<number, number> = (() => {
  const map = new Map<number, number>();
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    map.set(BASE64_ALPHABET.charCodeAt(i), i);
  }
  return map;
})();

const ALLOWED_MEDIA_ENTRY_FIELDS: ReadonlySet<string> = new Set(["data_base64", "mime", "sha256"]);
const ALLOWED_MEDIA_MIMES: ReadonlySet<string> = new Set<MediaMimeType>([
  "image/png",
  "image/jpeg",
  "image/webp",
]);
const SHA256_LOWER_HEX_REGEX = /^[0-9a-f]{64}$/;

// 12 KiB chunk size: divisible by 3 (zero intermediate base64 padding) and safe under JS engine argument limits.
const BASE64_ENCODE_CHUNK_BYTES = 12 * 1024;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function setOwnEntry<T>(record: Record<EntityId, T>, key: EntityId, value: T): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function bytesToBase64PureChunk(bytes: Uint8Array): string {
  const outLen = Math.ceil(bytes.length / 3) * 4;
  const codes = new Array<number>(outLen);
  let outIdx = 0;
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = has2 ? (bytes[i + 2] ?? 0) : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    codes[outIdx] = BASE64_ALPHABET.charCodeAt((triplet >>> 18) & 0x3f);
    codes[outIdx + 1] = BASE64_ALPHABET.charCodeAt((triplet >>> 12) & 0x3f);
    codes[outIdx + 2] = has1 ? BASE64_ALPHABET.charCodeAt((triplet >>> 6) & 0x3f) : 61;
    codes[outIdx + 3] = has2 ? BASE64_ALPHABET.charCodeAt(triplet & 0x3f) : 61;
    outIdx += 4;
  }
  return String.fromCharCode(...codes);
}

function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return "";
  }
  const hasBtoa = typeof globalThis.btoa === "function";
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += BASE64_ENCODE_CHUNK_BYTES) {
    const slice = bytes.subarray(
      offset,
      Math.min(offset + BASE64_ENCODE_CHUNK_BYTES, bytes.length),
    );
    if (hasBtoa) {
      parts.push(globalThis.btoa(String.fromCharCode(...slice)));
    } else {
      parts.push(bytesToBase64PureChunk(slice));
    }
  }
  return parts.join("");
}

function decodeBase64ToBytes(rawBase64: string): Uint8Array<ArrayBuffer> | null {
  const cleaned = rawBase64.replace(/[\r\n\t ]+/g, "");
  if (cleaned.length === 0 || cleaned.length % 4 !== 0) {
    return null;
  }

  let padding = 0;
  if (cleaned.endsWith("==")) {
    padding = 2;
  } else if (cleaned.endsWith("=")) {
    padding = 1;
  }

  const outputLength = (cleaned.length / 4) * 3 - padding;
  if (outputLength < 0) {
    return null;
  }

  const buffer = new ArrayBuffer(outputLength);
  const out = new Uint8Array(buffer);
  let outOffset = 0;

  for (let i = 0; i < cleaned.length; i += 4) {
    const isLastQuad = i + 4 === cleaned.length;
    const ch0 = cleaned.charCodeAt(i);
    const ch1 = cleaned.charCodeAt(i + 1);
    const ch2 = cleaned.charCodeAt(i + 2);
    const ch3 = cleaned.charCodeAt(i + 3);

    const v0 = BASE64_LOOKUP.get(ch0);
    const v1 = BASE64_LOOKUP.get(ch1);
    if (v0 === undefined || v1 === undefined) {
      return null;
    }

    const pad2 = ch2 === 61; // '='
    const pad3 = ch3 === 61; // '='

    if (pad2 && (!isLastQuad || !pad3)) {
      return null;
    }
    if (pad3 && !isLastQuad) {
      return null;
    }

    const v2 = pad2 ? 0 : BASE64_LOOKUP.get(ch2);
    const v3 = pad3 ? 0 : BASE64_LOOKUP.get(ch3);
    if (v2 === undefined || v3 === undefined) {
      return null;
    }

    const triplet = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outOffset] = (triplet >>> 16) & 0xff;
    outOffset += 1;
    if (!pad2) {
      out[outOffset] = (triplet >>> 8) & 0xff;
      outOffset += 1;
    }
    if (!pad3) {
      out[outOffset] = triplet & 0xff;
      outOffset += 1;
    }
  }

  return out;
}

function estimatedBase64ByteLength(rawByteSize: number): number {
  return Math.ceil(rawByteSize / 3) * 4;
}

function classifyMediaExportStatus(totalBytes: number): MediaExportPlan["status"] {
  if (totalBytes > MEDIA_EXPORT_MAX_BYTES) {
    return "too_large";
  }
  if (totalBytes > MEDIA_EXPORT_WARN_BYTES) {
    return "warn_large";
  }
  return "ok";
}

function stripEnvelopeMedia(
  envelope: SnapshotEnvelope<CasaOpsGraph>,
): SnapshotEnvelope<CasaOpsGraph> {
  return {
    schema_version: envelope.schema_version,
    exported_at: envelope.exported_at,
    payload: envelope.payload,
  };
}

async function resolveLocalFloorMedia(
  floorPlans: readonly FloorPlan[],
  mediaStore: BlueprintMediaStore,
): Promise<
  Result<
    {
      readonly localRecords: ReadonlyMap<EntityId, StoredMediaRecord>;
      readonly missingFloorCount: number;
    },
    MediaStoreError
  >
> {
  const fetchedById = new Map<EntityId, StoredMediaRecord | null>();
  const localRecords = new Map<EntityId, StoredMediaRecord>();
  let missingFloorCount = 0;

  for (const floor of floorPlans) {
    const mediaId = floor.media.id;
    let record: StoredMediaRecord | null;
    if (fetchedById.has(mediaId)) {
      record = fetchedById.get(mediaId) ?? null;
    } else {
      const getRes = await mediaStore.get(mediaId);
      if (!getRes.ok) {
        return getRes;
      }
      record = getRes.value;
      fetchedById.set(mediaId, record);
    }

    if (record === null || record.sha256 !== floor.media.sha256) {
      missingFloorCount += 1;
      continue;
    }

    if (!localRecords.has(mediaId)) {
      localRecords.set(mediaId, record);
    }
  }

  return ok({
    localRecords,
    missingFloorCount,
  });
}

export async function estimateMediaExport(
  floorPlans: readonly FloorPlan[],
  mediaStore: BlueprintMediaStore,
): Promise<Result<MediaExportPlan, MediaStoreError>> {
  const resolved = await resolveLocalFloorMedia(floorPlans, mediaStore);
  if (!resolved.ok) {
    return resolved;
  }

  const localIds = [...resolved.value.localRecords.keys()].sort();
  let totalMediaBytes = 0;
  let estimatedEncodedBytes = 0;

  for (const id of localIds) {
    const record = resolved.value.localRecords.get(id);
    if (record !== undefined) {
      totalMediaBytes += record.byte_size;
      estimatedEncodedBytes += estimatedBase64ByteLength(record.byte_size);
    }
  }

  return ok({
    local_media_ids: localIds,
    missing_floor_count: resolved.value.missingFloorCount,
    total_media_bytes: totalMediaBytes,
    estimated_encoded_bytes: estimatedEncodedBytes,
    status: classifyMediaExportStatus(totalMediaBytes),
  });
}

export async function buildExportEnvelopeWithMedia(
  envelope: SnapshotEnvelope<CasaOpsGraph>,
  mediaStore: BlueprintMediaStore,
  options: { readonly includeFloorPlans: boolean },
): Promise<
  Result<
    {
      readonly envelope: SnapshotEnvelope<CasaOpsGraph>;
      readonly missing_floor_count: number;
      readonly included_media_count: number;
      readonly total_media_bytes: number;
      readonly warn_large: boolean;
    },
    | MediaStoreError
    | {
        readonly code: "MEDIA_EXPORT_TOO_LARGE";
        readonly message: string;
        readonly total_media_bytes: number;
        readonly max_bytes: number;
      }
  >
> {
  const baseEnvelope = stripEnvelopeMedia(envelope);
  if (!options.includeFloorPlans) {
    return ok({
      envelope: baseEnvelope,
      missing_floor_count: 0,
      included_media_count: 0,
      total_media_bytes: 0,
      warn_large: false,
    });
  }

  const resolved = await resolveLocalFloorMedia(envelope.payload.floor_plans, mediaStore);
  if (!resolved.ok) {
    return resolved;
  }

  const sortedIds = [...resolved.value.localRecords.keys()].sort();
  let totalMediaBytes = 0;
  for (const id of sortedIds) {
    const record = resolved.value.localRecords.get(id);
    if (record !== undefined) {
      totalMediaBytes += record.byte_size;
    }
  }

  if (totalMediaBytes > MEDIA_EXPORT_MAX_BYTES) {
    return err({
      code: "MEDIA_EXPORT_TOO_LARGE",
      message: `Floor plan media size (${totalMediaBytes} bytes) exceeds the ${MEDIA_EXPORT_MAX_BYTES}-byte export limit. Export without floor plans instead.`,
      total_media_bytes: totalMediaBytes,
      max_bytes: MEDIA_EXPORT_MAX_BYTES,
    });
  }

  const mediaMap: Record<EntityId, SnapshotMediaEntry> = {};
  for (const id of sortedIds) {
    const record = resolved.value.localRecords.get(id);
    if (record === undefined) {
      continue;
    }
    const bytesRes = await readBlobBytes(record.blob);
    if (!bytesRes.ok) {
      return bytesRes;
    }
    const bytes = bytesRes.value;
    const actualSha256 = await sha256BytesHex(bytes);
    if (actualSha256 !== record.sha256) {
      return err({
        code: "HASH_MISMATCH",
        message: `Stored media "${record.id}" failed SHA-256 verification during export.`,
        expected_sha256: record.sha256,
        actual_sha256: actualSha256,
      });
    }

    setOwnEntry(mediaMap, record.id, {
      mime: record.mime,
      sha256: record.sha256,
      data_base64: bytesToBase64(bytes),
    });
  }

  const includedCount = sortedIds.length;
  const outputEnvelope: SnapshotEnvelope<CasaOpsGraph> =
    includedCount > 0 ? { ...baseEnvelope, media: mediaMap } : baseEnvelope;

  return ok({
    envelope: outputEnvelope,
    missing_floor_count: resolved.value.missingFloorCount,
    included_media_count: includedCount,
    total_media_bytes: totalMediaBytes,
    warn_large: totalMediaBytes > MEDIA_EXPORT_WARN_BYTES,
  });
}

export async function hydrateImportedMedia(
  envelope: SnapshotEnvelope<CasaOpsGraph>,
  mediaStore: BlueprintMediaStore,
): Promise<
  Result<
    {
      readonly imported_ids: readonly EntityId[];
      readonly missing_or_mismatched_floor_ids: readonly EntityId[];
    },
    MediaStoreError
  >
> {
  const mediaMap = envelope.media;
  const importedIds = new Set<EntityId>();
  const missingOrMismatchedFloorIds: EntityId[] = [];

  for (const floor of envelope.payload.floor_plans) {
    const ref = floor.media;
    const entry =
      mediaMap !== undefined && Object.hasOwn(mediaMap, ref.id) ? mediaMap[ref.id] : undefined;

    if (entry === undefined || entry.sha256 !== ref.sha256 || entry.mime !== ref.mime) {
      missingOrMismatchedFloorIds.push(floor.id);
      continue;
    }

    const decoded = decodeBase64ToBytes(entry.data_base64);
    if (decoded === null || decoded.byteLength === 0) {
      missingOrMismatchedFloorIds.push(floor.id);
      continue;
    }

    const actualSha256 = await sha256BytesHex(decoded);
    if (actualSha256 !== ref.sha256) {
      missingOrMismatchedFloorIds.push(floor.id);
      continue;
    }

    if (!importedIds.has(ref.id)) {
      const putRes = await mediaStore.put(
        { id: ref.id, sha256: ref.sha256, mime: ref.mime },
        new Blob([decoded], { type: ref.mime }),
      );
      if (!putRes.ok) {
        if (putRes.error.code === "HASH_MISMATCH" || putRes.error.code === "INVALID_MEDIA") {
          missingOrMismatchedFloorIds.push(floor.id);
          continue;
        }
        return putRes;
      }
      importedIds.add(ref.id);
    }
  }

  return ok({
    imported_ids: [...importedIds].sort(),
    missing_or_mismatched_floor_ids: missingOrMismatchedFloorIds,
  });
}

function validateStrictBackupMediaMap(
  rawMedia: unknown,
): Result<SnapshotMediaMap, { readonly code: "INVALID_BACKUP_MEDIA"; readonly message: string }> {
  if (!isPlainObject(rawMedia)) {
    return err({
      code: "INVALID_BACKUP_MEDIA",
      message: "Backup file must contain a valid top-level media object map.",
    });
  }

  const validated: Record<EntityId, SnapshotMediaEntry> = {};

  for (const mediaId of Object.keys(rawMedia).sort()) {
    const idRes = validateEntityId(mediaId);
    if (!idRes.ok || idRes.value !== mediaId) {
      return err({
        code: "INVALID_BACKUP_MEDIA",
        message: `Invalid media identifier "${mediaId}" in backup media section.`,
      });
    }

    const rawEntry = rawMedia[mediaId];
    if (!isPlainObject(rawEntry)) {
      return err({
        code: "INVALID_BACKUP_MEDIA",
        message: `Backup media entry "${mediaId}" must be a non-null JSON object.`,
      });
    }

    for (const key of Object.keys(rawEntry)) {
      if (!ALLOWED_MEDIA_ENTRY_FIELDS.has(key)) {
        return err({
          code: "INVALID_BACKUP_MEDIA",
          message: `Backup media entry "${mediaId}" contains unknown field "${key}".`,
        });
      }
    }

    const mime = rawEntry.mime;
    if (typeof mime !== "string" || !ALLOWED_MEDIA_MIMES.has(mime)) {
      return err({
        code: "INVALID_BACKUP_MEDIA",
        message: `Backup media entry "${mediaId}" has an unsupported mime type.`,
      });
    }

    const sha256 = rawEntry.sha256;
    if (typeof sha256 !== "string" || !SHA256_LOWER_HEX_REGEX.test(sha256)) {
      return err({
        code: "INVALID_BACKUP_MEDIA",
        message: `Backup media entry "${mediaId}" must have a valid 64-character lowercase hex sha256.`,
      });
    }

    const dataBase64 = rawEntry.data_base64;
    if (typeof dataBase64 !== "string" || dataBase64.trim().length === 0) {
      return err({
        code: "INVALID_BACKUP_MEDIA",
        message: `Backup media entry "${mediaId}" must have a non-empty data_base64 string.`,
      });
    }

    setOwnEntry(validated, mediaId, {
      mime: mime as MediaMimeType,
      sha256,
      data_base64: dataBase64,
    });
  }

  return ok(validated);
}

export async function importMediaOnlyFromBackupJson(
  rawJson: string,
  currentFloorPlans: readonly FloorPlan[],
  mediaStore: BlueprintMediaStore,
): Promise<
  Result<
    {
      readonly imported_count: number;
      readonly skipped_unmatched_count: number;
      readonly skipped_invalid_hash_count: number;
    },
    {
      readonly code: "INVALID_JSON" | "INVALID_BACKUP_MEDIA" | MediaStoreErrorCode;
      readonly message: string;
    }
  >
> {
  if (typeof rawJson !== "string") {
    return err({
      code: "INVALID_JSON",
      message: "Backup input must be a JSON string.",
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return err({
      code: "INVALID_JSON",
      message: "Backup file is not valid JSON.",
    });
  }

  if (!isPlainObject(parsed)) {
    return err({
      code: "INVALID_BACKUP_MEDIA",
      message: "Backup JSON root must be a non-null JSON object.",
    });
  }

  if (Object.hasOwn(parsed, "schema_version")) {
    const version = parsed.schema_version;
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 2) {
      return err({
        code: "INVALID_BACKUP_MEDIA",
        message: "Media entries are only valid on schema_version 2 or newer backups.",
      });
    }
  }

  if (!Object.hasOwn(parsed, "media") || parsed.media === undefined) {
    return err({
      code: "INVALID_BACKUP_MEDIA",
      message: "Backup file does not contain a top-level media section.",
    });
  }

  const mediaRes = validateStrictBackupMediaMap(parsed.media);
  if (!mediaRes.ok) {
    return mediaRes;
  }

  const floorsBySha256 = new Map<string, FloorPlan[]>();
  for (const floor of currentFloorPlans) {
    const list = floorsBySha256.get(floor.media.sha256);
    if (list !== undefined) {
      list.push(floor);
    } else {
      floorsBySha256.set(floor.media.sha256, [floor]);
    }
  }

  let importedCount = 0;
  let skippedUnmatchedCount = 0;
  let skippedInvalidHashCount = 0;
  const writtenMediaIds = new Set<EntityId>();

  for (const backupMediaId of Object.keys(mediaRes.value).sort()) {
    const entry = mediaRes.value[backupMediaId];
    if (entry === undefined) {
      continue;
    }

    const matchingFloors = floorsBySha256.get(entry.sha256);
    if (matchingFloors === undefined || matchingFloors.length === 0) {
      skippedUnmatchedCount += 1;
      continue;
    }

    const decoded = decodeBase64ToBytes(entry.data_base64);
    if (decoded === null || decoded.byteLength === 0) {
      skippedInvalidHashCount += 1;
      continue;
    }

    const actualSha256 = await sha256BytesHex(decoded);
    if (actualSha256 !== entry.sha256) {
      skippedInvalidHashCount += 1;
      continue;
    }

    for (const floor of matchingFloors) {
      if (writtenMediaIds.has(floor.media.id)) {
        continue;
      }
      const putRes = await mediaStore.put(
        { id: floor.media.id, sha256: floor.media.sha256, mime: floor.media.mime },
        new Blob([decoded], { type: floor.media.mime }),
      );
      if (!putRes.ok) {
        return err({
          code: putRes.error.code,
          message: putRes.error.message,
        });
      }
      writtenMediaIds.add(floor.media.id);
      importedCount += 1;
    }
  }

  return ok({
    imported_count: importedCount,
    skipped_unmatched_count: skippedUnmatchedCount,
    skipped_invalid_hash_count: skippedInvalidHashCount,
  });
}

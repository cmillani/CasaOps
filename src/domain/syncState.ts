import { canonicalStringify, utf8ByteLength } from "./backupFreshness";
import { compareStringsDeterministic } from "./graph";
import { err, ok, type Result } from "./result";
import { validateIsoTimestamp } from "./temporal";
import type { CasaOpsGraph, EntityId, IsoTimestamp } from "./types";

export const CLOUD_SYNC_WARN_BYTES = 720_000;
export const MAX_CLOUD_SYNC_BYTES = 900_000;
export const MAX_SYNC_ACTOR_LABEL_LENGTH = 60;
export const DEFAULT_SYNC_ACTOR_LABEL = "Household Member";

export type CloudSyncSizeStatus = "ok" | "warning" | "too_large";

export type CloudSyncSizeResult =
  | { readonly status: "ok"; readonly byte_size: number }
  | {
      readonly status: "warning";
      readonly byte_size: number;
      readonly warn_bytes: number;
      readonly max_bytes: number;
    }
  | {
      readonly status: "too_large";
      readonly byte_size: number;
      readonly max_bytes: number;
    };

export type SyncStatus =
  | "unconfigured"
  | "local_only"
  | "connecting"
  | "access_pending"
  | "household_select"
  | "initial_link"
  | "synced"
  | "syncing"
  | "offline_pending"
  | "conflict"
  | "error";

export interface SyncWatermark {
  readonly household_id: string;
  readonly household_name: string;
  readonly base_sync_revision: number;
  readonly synced_local_revision: number;
  readonly synced_payload_checksum: string | null;
  readonly last_synced_at: IsoTimestamp;
  readonly last_synced_by_uid: string | null;
  readonly last_synced_by_label: string | null;
}

export type SyncErrorCode =
  | "NOT_CONFIGURED"
  | "AUTH_CANCELLED"
  | "AUTH_POPUP_BLOCKED"
  | "AUTH_FAILED"
  | "PERMISSION_DENIED"
  | "HOUSEHOLD_NOT_FOUND"
  | "OFFLINE"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "REMOTE_CONFLICT"
  | "INVALID_REMOTE_SNAPSHOT"
  | "UNSUPPORTED_REMOTE_SCHEMA"
  | "SCHEMA_DOWNGRADE_BLOCKED"
  | "PAYLOAD_TOO_LARGE_FOR_SYNC"
  | "LOCAL_STORAGE_ERROR";

export interface SyncError {
  readonly code: SyncErrorCode;
  readonly message: string;
  readonly remote_revision?: number;
  readonly expected_remote_revision?: number;
  readonly byte_size?: number;
  readonly max_bytes?: number;
  readonly found_version?: number;
  readonly supported_version?: number;
}

export interface LocalSyncSnapshotInfo {
  readonly has_data: boolean;
  readonly is_unmodified_demo: boolean;
  readonly local_revision: number;
  readonly payload_checksum: string | null;
}

export interface RemoteSyncSnapshotInfo {
  readonly exists: boolean;
  readonly remote_revision: number;
  readonly payload_checksum: string | null;
}

export type SyncDecision =
  | { readonly action: "noop" }
  | {
      readonly action: "fast_forward_watermark";
      readonly target_remote_revision: number;
      readonly clear_unmodified_demo?: boolean;
    }
  | { readonly action: "pull_remote"; readonly replace_unmodified_demo: boolean }
  | { readonly action: "push_local"; readonly expected_remote_revision: number }
  | {
      readonly action: "prompt_initial_link";
      readonly reason: "local_only_upload" | "both_have_data" | "remote_reset_upload";
    }
  | { readonly action: "conflict"; readonly remote_revision: number };

export type DiffEntityKind =
  "task" | "deliverable" | "gate" | "space" | "bundle" | "contact" | "fixture";

export interface DiffItemHighlight {
  readonly id: EntityId;
  readonly entity_kind: DiffEntityKind;
  readonly label: string;
}

export interface DiffHighlightBucket {
  readonly total: number;
  readonly items: readonly DiffItemHighlight[];
}

export interface GraphDiffSummary {
  readonly only_in_local: DiffHighlightBucket;
  readonly only_in_remote: DiffHighlightBucket;
  readonly modified_in_both: DiffHighlightBucket;
  readonly edge_diff: {
    readonly only_in_local: number;
    readonly only_in_remote: number;
  };
  readonly note_diff: {
    readonly only_in_local: number;
    readonly only_in_remote: number;
  };
  readonly has_non_entity_changes: boolean;
}

const SHA256_LOWER_HEX_REGEX = /^[0-9a-f]{64}$/;
const DEFAULT_MAX_DIFF_ITEMS_PER_BUCKET = 5;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function compareDiffItemHighlights(a: DiffItemHighlight, b: DiffItemHighlight): number {
  const kindCmp = compareStringsDeterministic(a.entity_kind, b.entity_kind);
  if (kindCmp !== 0) {
    return kindCmp;
  }
  const labelCmp = compareStringsDeterministic(a.label, b.label);
  if (labelCmp !== 0) {
    return labelCmp;
  }
  return compareStringsDeterministic(a.id, b.id);
}

function buildDiffBucket(
  items: readonly DiffItemHighlight[],
  maxPerBucket: number,
): DiffHighlightBucket {
  const sorted = [...items].sort(compareDiffItemHighlights);
  return {
    total: sorted.length,
    items: sorted.slice(0, maxPerBucket),
  };
}

function diffEntityRecord<TEntity>(
  entityKind: DiffEntityKind,
  localMap: Readonly<Record<EntityId, TEntity>>,
  remoteMap: Readonly<Record<EntityId, TEntity>>,
  getLabel: (entity: TEntity) => string,
  onlyInLocal: DiffItemHighlight[],
  onlyInRemote: DiffItemHighlight[],
  modifiedInBoth: DiffItemHighlight[],
): void {
  for (const id of Object.keys(localMap)) {
    const localEntity = localMap[id];
    if (localEntity === undefined) {
      continue;
    }
    if (!Object.hasOwn(remoteMap, id)) {
      onlyInLocal.push({
        id,
        entity_kind: entityKind,
        label: getLabel(localEntity),
      });
      continue;
    }
    const remoteEntity = remoteMap[id];
    if (
      remoteEntity !== undefined &&
      canonicalStringify(localEntity) !== canonicalStringify(remoteEntity)
    ) {
      modifiedInBoth.push({
        id,
        entity_kind: entityKind,
        label: getLabel(localEntity),
      });
    }
  }

  for (const id of Object.keys(remoteMap)) {
    if (Object.hasOwn(localMap, id)) {
      continue;
    }
    const remoteEntity = remoteMap[id];
    if (remoteEntity === undefined) {
      continue;
    }
    onlyInRemote.push({
      id,
      entity_kind: entityKind,
      label: getLabel(remoteEntity),
    });
  }
}

function countCanonicalArrayDiff<T>(
  localItems: readonly T[],
  remoteItems: readonly T[],
): { readonly only_in_local: number; readonly only_in_remote: number } {
  const counts = new Map<string, number>();

  for (const item of localItems) {
    const key = canonicalStringify(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  for (const item of remoteItems) {
    const key = canonicalStringify(item);
    counts.set(key, (counts.get(key) ?? 0) - 1);
  }

  let onlyInLocal = 0;
  let onlyInRemote = 0;

  for (const delta of counts.values()) {
    if (delta > 0) {
      onlyInLocal += delta;
    } else if (delta < 0) {
      onlyInRemote += -delta;
    }
  }

  return {
    only_in_local: onlyInLocal,
    only_in_remote: onlyInRemote,
  };
}

/**
 * Pure deterministic 4-state sync action evaluator covering Initial Link (Case A),
 * Remote Reset / Revision Regression Guard (Step B0), and Steady-State Sync (Step B1).
 */
export function evaluateSyncAction(input: {
  readonly household_id: string;
  readonly watermark: SyncWatermark | null;
  readonly local: LocalSyncSnapshotInfo;
  readonly remote: RemoteSyncSnapshotInfo;
}): SyncDecision {
  const { household_id, watermark, local, remote } = input;

  // Case A — Initial Link
  if (watermark === null || watermark.household_id !== household_id) {
    if (!local.has_data) {
      if (!remote.exists) {
        return {
          action: "fast_forward_watermark",
          target_remote_revision: 0,
          clear_unmodified_demo: local.is_unmodified_demo,
        };
      }
      return {
        action: "pull_remote",
        replace_unmodified_demo: local.is_unmodified_demo,
      };
    }

    if (!remote.exists) {
      return {
        action: "prompt_initial_link",
        reason: "local_only_upload",
      };
    }

    if (local.payload_checksum !== null && local.payload_checksum === remote.payload_checksum) {
      return {
        action: "fast_forward_watermark",
        target_remote_revision: remote.remote_revision,
      };
    }

    return {
      action: "prompt_initial_link",
      reason: "both_have_data",
    };
  }

  // Case B — Steady-State Sync
  const localDirty =
    local.local_revision !== watermark.synced_local_revision &&
    local.payload_checksum !== watermark.synced_payload_checksum;
  const checksumsMatch =
    (local.payload_checksum !== null && local.payload_checksum === remote.payload_checksum) ||
    (!local.has_data && !remote.exists);

  // Step B0 — Remote Reset / Revision Regression Guard (evaluated FIRST)
  if (
    watermark.base_sync_revision > 0 &&
    (!remote.exists || remote.remote_revision < watermark.base_sync_revision)
  ) {
    if (!remote.exists) {
      if (!local.has_data) {
        return {
          action: "fast_forward_watermark",
          target_remote_revision: 0,
        };
      }
      return {
        action: "prompt_initial_link",
        reason: "remote_reset_upload",
      };
    }

    if (checksumsMatch) {
      return {
        action: "fast_forward_watermark",
        target_remote_revision: remote.remote_revision,
      };
    }

    return {
      action: "conflict",
      remote_revision: remote.remote_revision,
    };
  }

  // Step B1 — Normal Steady-State Table
  const remoteChanged = remote.exists && remote.remote_revision > watermark.base_sync_revision;

  if (!localDirty && !remoteChanged) {
    return { action: "noop" };
  }

  if (checksumsMatch) {
    return {
      action: "fast_forward_watermark",
      target_remote_revision: remote.remote_revision,
    };
  }

  if (!localDirty && remoteChanged) {
    return {
      action: "pull_remote",
      replace_unmodified_demo: false,
    };
  }

  if (localDirty && !remoteChanged) {
    return {
      action: "push_local",
      expected_remote_revision: watermark.base_sync_revision,
    };
  }

  return {
    action: "conflict",
    remote_revision: remote.remote_revision,
  };
}

/**
 * Pure 2-way read-only graph diff summary across entities, edges, notes, specs,
 * and cancellation reviews for readable conflict comparison dialogs.
 */
export function computeGraphDiffSummary(
  local: CasaOpsGraph,
  remote: CasaOpsGraph,
  maxPerBucket: number = DEFAULT_MAX_DIFF_ITEMS_PER_BUCKET,
): GraphDiffSummary {
  const limit = Number.isFinite(maxPerBucket)
    ? Math.max(0, Math.floor(maxPerBucket))
    : DEFAULT_MAX_DIFF_ITEMS_PER_BUCKET;

  const onlyInLocal: DiffItemHighlight[] = [];
  const onlyInRemote: DiffItemHighlight[] = [];
  const modifiedInBoth: DiffItemHighlight[] = [];

  diffEntityRecord(
    "task",
    local.tasks,
    remote.tasks,
    (entity) => entity.title,
    onlyInLocal,
    onlyInRemote,
    modifiedInBoth,
  );
  diffEntityRecord(
    "deliverable",
    local.deliverables,
    remote.deliverables,
    (entity) => entity.title,
    onlyInLocal,
    onlyInRemote,
    modifiedInBoth,
  );
  diffEntityRecord(
    "gate",
    local.gates,
    remote.gates,
    (entity) => entity.title,
    onlyInLocal,
    onlyInRemote,
    modifiedInBoth,
  );
  diffEntityRecord(
    "space",
    local.spaces,
    remote.spaces,
    (entity) => entity.title,
    onlyInLocal,
    onlyInRemote,
    modifiedInBoth,
  );
  diffEntityRecord(
    "bundle",
    local.bundles,
    remote.bundles,
    (entity) => entity.title,
    onlyInLocal,
    onlyInRemote,
    modifiedInBoth,
  );
  diffEntityRecord(
    "contact",
    local.contacts,
    remote.contacts,
    (entity) => entity.name,
    onlyInLocal,
    onlyInRemote,
    modifiedInBoth,
  );
  diffEntityRecord(
    "fixture",
    local.fixtures,
    remote.fixtures,
    (entity) => entity.title,
    onlyInLocal,
    onlyInRemote,
    modifiedInBoth,
  );

  const edgeDiffs = [
    countCanonicalArrayDiff(local.edges.depends_on, remote.edges.depends_on),
    countCanonicalArrayDiff(local.edges.fulfills, remote.edges.fulfills),
    countCanonicalArrayDiff(local.edges.advances, remote.edges.advances),
    countCanonicalArrayDiff(local.edges.in_space, remote.edges.in_space),
    countCanonicalArrayDiff(local.edges.in_bundle, remote.edges.in_bundle),
    countCanonicalArrayDiff(local.edges.has_contact, remote.edges.has_contact),
    countCanonicalArrayDiff(local.edges.targets, remote.edges.targets),
  ];

  const edgeDiff = {
    only_in_local: edgeDiffs.reduce((acc, item) => acc + item.only_in_local, 0),
    only_in_remote: edgeDiffs.reduce((acc, item) => acc + item.only_in_remote, 0),
  };

  const timelineDiff = countCanonicalArrayDiff(local.timeline, remote.timeline);
  const specDiff = countCanonicalArrayDiff(local.reference_specs, remote.reference_specs);
  const noteDiff = {
    only_in_local: timelineDiff.only_in_local + specDiff.only_in_local,
    only_in_remote: timelineDiff.only_in_remote + specDiff.only_in_remote,
  };

  const cancellationReviewDiff = countCanonicalArrayDiff(
    local.cancellation_reviews,
    remote.cancellation_reviews,
  );
  const floorPlanDiff = countCanonicalArrayDiff(local.floor_plans, remote.floor_plans);
  const regionDiff = countCanonicalArrayDiff(local.regions, remote.regions);

  const hasNonEntityChanges =
    edgeDiff.only_in_local > 0 ||
    edgeDiff.only_in_remote > 0 ||
    noteDiff.only_in_local > 0 ||
    noteDiff.only_in_remote > 0 ||
    cancellationReviewDiff.only_in_local > 0 ||
    cancellationReviewDiff.only_in_remote > 0 ||
    floorPlanDiff.only_in_local > 0 ||
    floorPlanDiff.only_in_remote > 0 ||
    regionDiff.only_in_local > 0 ||
    regionDiff.only_in_remote > 0;

  return {
    only_in_local: buildDiffBucket(onlyInLocal, limit),
    only_in_remote: buildDiffBucket(onlyInRemote, limit),
    modified_in_both: buildDiffBucket(modifiedInBoth, limit),
    edge_diff: edgeDiff,
    note_diff: noteDiff,
    has_non_entity_changes: hasNonEntityChanges,
  };
}

/**
 * Classifies canonical payload UTF-8 byte size against Cloud Sync warning and hard ceilings.
 */
export function classifyCloudSyncPayloadSize(
  canonicalPayloadJson: string,
  options?: { readonly warnBytes?: number; readonly maxBytes?: number },
): CloudSyncSizeResult {
  const warnBytes = options?.warnBytes ?? CLOUD_SYNC_WARN_BYTES;
  const maxBytes = options?.maxBytes ?? MAX_CLOUD_SYNC_BYTES;
  const byteSize = utf8ByteLength(canonicalPayloadJson);

  if (byteSize > maxBytes) {
    return {
      status: "too_large",
      byte_size: byteSize,
      max_bytes: maxBytes,
    };
  }

  if (byteSize > warnBytes) {
    return {
      status: "warning",
      byte_size: byteSize,
      warn_bytes: warnBytes,
      max_bytes: maxBytes,
    };
  }

  return {
    status: "ok",
    byte_size: byteSize,
  };
}

/**
 * Strips ASCII control characters (\x00-\x1F, \x7F), collapses whitespace, trims,
 * clamps safely to 60 characters without splitting surrogate pairs, and falls back
 * to "Household Member".
 */
export function sanitizeSyncActorLabel(raw: string | null | undefined): string {
  if (typeof raw !== "string") {
    return DEFAULT_SYNC_ACTOR_LABEL;
  }

  let stripped = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      continue;
    }
    stripped += raw[i];
  }

  const collapsed = stripped.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) {
    return DEFAULT_SYNC_ACTOR_LABEL;
  }

  let clamped = collapsed;
  if (clamped.length > MAX_SYNC_ACTOR_LABEL_LENGTH) {
    let end = MAX_SYNC_ACTOR_LABEL_LENGTH;
    const trailingCode = clamped.charCodeAt(end - 1);
    if (trailingCode >= 0xd800 && trailingCode <= 0xdbff) {
      end -= 1;
    }
    clamped = clamped.slice(0, end).trim();
  }

  return clamped.length > 0 ? clamped : DEFAULT_SYNC_ACTOR_LABEL;
}

/**
 * Validates a persisted SyncWatermark record strictly.
 */
export function validateSyncWatermark(raw: unknown): Result<SyncWatermark, string> {
  if (!isPlainObject(raw)) {
    return err("SyncWatermark must be a non-null plain object.");
  }

  const householdId = raw.household_id;
  if (typeof householdId !== "string" || householdId.trim().length === 0) {
    return err("SyncWatermark household_id must be a non-empty string.");
  }

  const householdName = raw.household_name;
  if (typeof householdName !== "string" || householdName.trim().length === 0) {
    return err("SyncWatermark household_name must be a non-empty string.");
  }

  const baseSyncRevision = raw.base_sync_revision;
  if (!isNonNegativeSafeInteger(baseSyncRevision)) {
    return err("SyncWatermark base_sync_revision must be a non-negative safe integer.");
  }

  const syncedLocalRevision = raw.synced_local_revision;
  if (!isNonNegativeSafeInteger(syncedLocalRevision)) {
    return err("SyncWatermark synced_local_revision must be a non-negative safe integer.");
  }

  const syncedPayloadChecksum = raw.synced_payload_checksum;
  if (
    syncedPayloadChecksum !== null &&
    (typeof syncedPayloadChecksum !== "string" ||
      !SHA256_LOWER_HEX_REGEX.test(syncedPayloadChecksum))
  ) {
    return err(
      "SyncWatermark synced_payload_checksum must be a 64-character lowercase hex string or null.",
    );
  }

  const rawLastSyncedAt = raw.last_synced_at;
  if (typeof rawLastSyncedAt !== "string") {
    return err("SyncWatermark last_synced_at must be an ISO timestamp string.");
  }
  const lastSyncedAt = validateIsoTimestamp(rawLastSyncedAt);
  if (!lastSyncedAt.ok) {
    return err(`SyncWatermark last_synced_at: ${lastSyncedAt.error.message}`);
  }

  const lastSyncedByUid = raw.last_synced_by_uid;
  if (lastSyncedByUid !== null && typeof lastSyncedByUid !== "string") {
    return err("SyncWatermark last_synced_by_uid must be a string or null.");
  }

  const lastSyncedByLabel = raw.last_synced_by_label;
  if (lastSyncedByLabel !== null && typeof lastSyncedByLabel !== "string") {
    return err("SyncWatermark last_synced_by_label must be a string or null.");
  }

  return ok({
    household_id: householdId,
    household_name: householdName,
    base_sync_revision: baseSyncRevision,
    synced_local_revision: syncedLocalRevision,
    synced_payload_checksum: syncedPayloadChecksum,
    last_synced_at: lastSyncedAt.value,
    last_synced_by_uid: lastSyncedByUid,
    last_synced_by_label: lastSyncedByLabel,
  });
}

/**
 * Suppresses local backup nag indicators only while Cloud Sync is cleanly synced.
 */
export function shouldSuppressLocalBackupNudge(syncStatus: SyncStatus): boolean {
  return syncStatus === "synced";
}

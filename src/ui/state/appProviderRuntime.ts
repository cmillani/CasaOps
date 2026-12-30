import type React from "react";
import {
  type BackupMetadata,
  type CasaOpsGraph,
  type DerivedGraphState,
  type DomainError,
  deriveGraphState,
  type EntityId,
  getEntityTitle,
  getEntityType,
  type IsoDate,
  type IsoTimestamp,
  type MutationContext,
  type PersistenceMode,
  type ReminderPreferences,
  type Result,
  type TransitionStatusOutput,
} from "../../domain";
import type {
  BlueprintMediaStore,
  CasaOpsPayloadSummary,
  PreImportBackupSummary,
  ReminderDailyLedger,
  StorageAdapter,
  StorageError,
} from "../../storage";
import type { useHashRouter } from "../routing/hashRouter";
import type {
  AtomicCommitResult,
  BootStatus,
  PendingDialogState,
  RefinementPromotionAction,
  RefinementState,
  RestoredRefinementNote,
  RestoredTimelineDraft,
  UnsavedState,
} from "./context";
import type { DemoFlagRecord } from "./sampleHousehold";

export interface UndoSnapshot {
  readonly previousGraph: CasaOpsGraph;
  readonly label: string;
  readonly reopenEntityIdOnUndo?: EntityId;
  readonly suppressRefinementBarOnUndo?: boolean;
  readonly restoredTimelineDraftOnUndo?: {
    readonly entityId: EntityId;
    readonly text: string;
  };
  readonly preNoteGraph?: CasaOpsGraph;
  readonly undoneNoteText?: string;
}

export interface CommitMutationFeedback {
  readonly undoLabel: string | null;
  readonly preserveRefinementChain?: boolean;
  readonly suppressRefinementBar?: boolean;
  readonly reopenEntityIdOnUndo?: EntityId;
  readonly restoredTimelineDraftOnUndo?: {
    readonly entityId: EntityId;
    readonly text: string;
  };
  readonly noteUndoSlot?: {
    readonly preNoteGraph: CasaOpsGraph;
    readonly undoneNoteText: string;
  };
  readonly clearNoteUndoSlot?: boolean;
  readonly localDeletedIds?: readonly EntityId[];
  readonly refinement: Omit<RefinementState, "id" | "canUndo" | "undoLabel"> | null;
}

export type CommitGraphMutationFn = <TOutput extends { readonly graph: CasaOpsGraph }>(
  mutate: (
    graph: CasaOpsGraph,
    ctx: MutationContext,
    currentToday: IsoDate,
  ) => Result<TOutput, DomainError>,
  buildFeedback: (output: TOutput, previousGraph: CasaOpsGraph) => CommitMutationFeedback,
  options?: { readonly suppressDomainErrorNotice?: boolean },
) => Promise<AtomicCommitResult<TOutput>>;

export type LoadFromAdapterFn = (
  adapter: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>,
  options?: {
    readonly isExternalSync?: boolean;
    readonly suppressExternalSyncToast?: boolean;
    readonly clearDemoFlag?: boolean;
  },
) => Promise<CasaOpsGraph | null>;

export type RefreshPreImportSummaryFn = (
  adapter: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>,
) => Promise<PreImportBackupSummary<CasaOpsPayloadSummary> | null>;

export interface CasaOpsProviderRuntime {
  readonly router: ReturnType<typeof useHashRouter>;
  readonly activeStorageRef: React.MutableRefObject<
    StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>
  >;
  readonly mediaStoreRef: React.MutableRefObject<BlueprintMediaStore>;
  readonly clockRef: React.MutableRefObject<() => IsoTimestamp>;
  readonly localDateClockRef: React.MutableRefObject<(() => IsoDate) | undefined>;
  readonly idGeneratorRef: React.MutableRefObject<() => EntityId>;
  readonly downloadFileRef: React.MutableRefObject<(filename: string, content: string) => void>;
  readonly effectiveGraphRef: React.MutableRefObject<CasaOpsGraph>;
  readonly revisionRef: React.MutableRefObject<number>;
  readonly metaRef: React.MutableRefObject<BackupMetadata>;
  readonly bootStatusRef: React.MutableRefObject<BootStatus>;
  readonly unsavedStateRef: React.MutableRefObject<UnsavedState | null>;
  readonly databaseVersionChangedRef: React.MutableRefObject<boolean>;
  readonly todayRef: React.MutableRefObject<IsoDate>;
  readonly preImportBackupRef: React.MutableRefObject<PreImportBackupSummary<CasaOpsPayloadSummary> | null>;
  readonly refinementRef: React.MutableRefObject<RefinementState | null>;
  readonly drawerStackRef: React.MutableRefObject<readonly EntityId[]>;
  readonly routeInspectIdRef: React.MutableRefObject<EntityId | null>;
  readonly routeCalendarStartRef: React.MutableRefObject<IsoDate | null>;
  readonly reminderSettingsOpenRef: React.MutableRefObject<boolean>;
  readonly reminderSettingsTriggerRefCurrent: React.MutableRefObject<
    React.RefObject<HTMLElement | null>
  >;
  readonly fallbackReminderTriggerRef: React.RefObject<HTMLElement | null>;
  readonly undoSnapshotRef: React.MutableRefObject<UndoSnapshot | null>;
  readonly pendingMediaPutIdsRef: React.MutableRefObject<Set<EntityId>>;
  readonly restoredTimelineSeqRef: React.MutableRefObject<number>;
  readonly restoredRefinementNoteSeqRef: React.MutableRefObject<number>;
  readonly loadSeqRef: React.MutableRefObject<number>;
  readonly mountedRef: React.MutableRefObject<boolean>;
  readonly setBootStatus: React.Dispatch<React.SetStateAction<BootStatus>>;
  readonly setBootError: React.Dispatch<React.SetStateAction<StorageError | null>>;
  readonly setPersistedGraph: React.Dispatch<React.SetStateAction<CasaOpsGraph>>;
  readonly setRevision: React.Dispatch<React.SetStateAction<number>>;
  readonly setMeta: React.Dispatch<React.SetStateAction<BackupMetadata>>;
  readonly setUnsavedState: React.Dispatch<React.SetStateAction<UnsavedState | null>>;
  readonly setErrorNotice: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setDemoFlag: React.Dispatch<React.SetStateAction<DemoFlagRecord | null>>;
  readonly setIsDemoBannerDismissed: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setPreImportBackup: React.Dispatch<
    React.SetStateAction<PreImportBackupSummary<CasaOpsPayloadSummary> | null>
  >;
  readonly setLocalEditSeq: React.Dispatch<React.SetStateAction<number>>;
  readonly setLastExternalSyncSeq: React.Dispatch<React.SetStateAction<number>>;
  readonly setLastLocalDeletedIds: React.Dispatch<React.SetStateAction<readonly EntityId[]>>;
  readonly setDeleteEntityModalId: React.Dispatch<React.SetStateAction<EntityId | null>>;
  readonly setRefinement: React.Dispatch<React.SetStateAction<RefinementState | null>>;
  readonly setIsRefinementNoteFocused: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setRestoredTimelineDraft: React.Dispatch<
    React.SetStateAction<RestoredTimelineDraft | null>
  >;
  readonly setRestoredRefinementNote: React.Dispatch<
    React.SetStateAction<RestoredRefinementNote | null>
  >;
  readonly setPendingDialog: React.Dispatch<React.SetStateAction<PendingDialogState | null>>;
  readonly setReminderPrefs: React.Dispatch<React.SetStateAction<ReminderPreferences>>;
  readonly setReminderLedger: React.Dispatch<React.SetStateAction<ReminderDailyLedger>>;
  readonly setReminderSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setReminderSettingsTriggerRef: React.Dispatch<
    React.SetStateAction<React.RefObject<HTMLElement | null>>
  >;
  readonly bumpMediaRevision: () => void;
  readonly sweepOrphanedMedia: () => Promise<void>;
  readonly nextRefinementId: () => number;
  readonly pruneForGraph: (nextGraph: CasaOpsGraph) => void;
  readonly refreshPreImportSummary: RefreshPreImportSummaryFn;
  readonly loadFromAdapter: LoadFromAdapterFn;
  readonly makeMutationContext: (now: IsoTimestamp) => MutationContext;
  readonly commitGraphMutation: CommitGraphMutationFn;
  readonly closeInspectEntity: () => void;
}

export const DEFAULT_REFINEMENT_AUTO_DISMISS_MS = 8000;

export const EMPTY_BACKUP_METADATA: BackupMetadata = {
  revision: 0,
  first_modified_at: null,
  last_modified_at: null,
  last_exported_at: null,
  unexported_change_count: 0,
  nudge_dismissed_at: null,
  nudge_dismissed_change_count: null,
  payload_checksum: null,
};

export const DATABASE_VERSION_CHANGE_MESSAGE =
  "CasaOps was updated in another tab. Reload this page to continue safely.";

export const REVISION_CONFLICT_MESSAGE =
  "Another tab updated your household data. View refreshed — please review and retry your change.";

export const UNSUPPORTED_SCHEMA_WRITE_MESSAGE =
  "Stored data belongs to a newer version of CasaOps — reload the app to update before making changes.";

export function defaultClock(): IsoTimestamp {
  return new Date().toISOString();
}

let fallbackIdCounter = 0;

export function defaultIdGenerator(): EntityId {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  fallbackIdCounter += 1;
  return `casaops_${Date.now()}_${fallbackIdCounter}`;
}

export function defaultDownloadFile(filename: string, content: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    return;
  }
  const blob = new Blob([content], { type: "application/json;charset=utf-8" });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(objectUrl);
}

export async function defaultCopyText(text: string): Promise<boolean> {
  if (
    typeof navigator === "undefined" ||
    navigator.clipboard === undefined ||
    typeof navigator.clipboard.writeText !== "function"
  ) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function isGraphEmpty(graph: CasaOpsGraph): boolean {
  return (
    Object.keys(graph.spaces).length === 0 &&
    Object.keys(graph.gates).length === 0 &&
    Object.keys(graph.deliverables).length === 0 &&
    Object.keys(graph.tasks).length === 0 &&
    Object.keys(graph.bundles).length === 0 &&
    Object.keys(graph.contacts).length === 0
  );
}

export function resolveLoadedBootStatus(graph: CasaOpsGraph, mode: PersistenceMode): BootStatus {
  const empty = isGraphEmpty(graph);
  if (mode === "volatile") {
    return empty ? "volatile_empty" : "volatile_ready";
  }
  return empty ? "empty" : "ready";
}

export function mapBootErrorToStatus(code: StorageError["code"]): BootStatus {
  switch (code) {
    case "CORRUPT_STORED_DATA":
      return "recovery_corrupt";
    case "UNSUPPORTED_SCHEMA_VERSION":
      return "recovery_unsupported";
    case "MIGRATION_FAILED":
      return "recovery_migration_failed";
    case "UPGRADE_BLOCKED":
    case "DATABASE_VERSION_MISMATCH":
      return "recovery_upgrade_blocked";
    case "STORAGE_TIMEOUT":
      return "recovery_timeout";
    default:
      return "recovery_corrupt";
  }
}

export function formatDomainError(error: DomainError): string {
  return error.cycle?.message ?? error.message;
}

export function deriveSafeGraphState(graph: CasaOpsGraph, today: IsoDate): DerivedGraphState {
  const result = deriveGraphState(graph, today);
  if (result.ok) {
    return result.value;
  }
  const fallback = deriveGraphState(graph, "1970-01-01");
  if (fallback.ok) {
    return fallback.value;
  }
  throw new Error(`Failed to derive graph state: ${result.error.message}`);
}

export function buildTransitionPromotions(
  output: TransitionStatusOutput,
  entityId: EntityId,
  baseSummary: string,
): { readonly summary: string; readonly promotions: readonly RefinementPromotionAction[] } {
  const nextGraph = output.graph;
  const promotions: RefinementPromotionAction[] = [];
  let summary = baseSummary;

  const firstPromotedId = output.promoted_ready_ids[0];
  if (firstPromotedId !== undefined) {
    const promotedType = getEntityType(nextGraph, firstPromotedId);
    const promotedTitle = getEntityTitle(nextGraph, firstPromotedId) ?? firstPromotedId;
    if (promotedType === "deliverable") {
      summary = `${baseSummary} · All steps for ${promotedTitle} are done`;
      promotions.push({
        label: "Mark Deliverable Done",
        kind: "complete_entity",
        entityId: firstPromotedId,
      });
    } else if (promotedType === "task") {
      summary = `${baseSummary} · All steps for ${promotedTitle} are done`;
      promotions.push({
        label: "Mark Parent Done",
        kind: "complete_entity",
        entityId: firstPromotedId,
      });
    } else if (promotedType === "gate") {
      summary = `${baseSummary} · ${promotedTitle} is ready to unlock`;
      promotions.push({
        label: "Unlock Gate",
        kind: "unlock_gate",
        entityId: firstPromotedId,
      });
    }
  }

  const firstPassiveGateId = output.passive_gates_without_advances_ids[0];
  if (firstPassiveGateId !== undefined) {
    const gateTitle = getEntityTitle(nextGraph, firstPassiveGateId) ?? firstPassiveGateId;
    if (promotions.length === 0) {
      summary = `${baseSummary} · Gate ${gateTitle} is still locked`;
    }
    promotions.push({
      label: "Unlock Gate",
      kind: "unlock_gate",
      entityId: firstPassiveGateId,
    });
  }

  const firstReturnedParentId = output.returned_to_leaf_parent_ids[0];
  if (firstReturnedParentId !== undefined) {
    const parentTitle = getEntityTitle(nextGraph, firstReturnedParentId) ?? firstReturnedParentId;
    if (promotions.length === 0) {
      summary = `${baseSummary} · All subtasks canceled — ${parentTitle} returned to active`;
    }
    promotions.push(
      {
        label: "+ Add Step",
        kind: "add_step",
        entityId: firstReturnedParentId,
      },
      {
        label: "Cancel Parent",
        kind: "cancel_entity",
        entityId: firstReturnedParentId,
      },
    );
  }

  if (output.open_advances_task_ids.length > 0) {
    const count = output.open_advances_task_ids.length;
    if (promotions.length === 0) {
      summary = `${baseSummary} · ${count} advancing action(s) still open`;
    }
    promotions.push({
      label: "Inspect",
      kind: "inspect_entity",
      entityId,
    });
  }

  return { summary, promotions };
}

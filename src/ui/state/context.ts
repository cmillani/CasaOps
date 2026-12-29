import { createContext, useContext, useEffect, useState } from "react";
import type {
  BackupFreshnessState,
  BackupMetadata,
  BulkWireGateToBundleOutput,
  BundleContactRole,
  BundleKind,
  CancellationImpact,
  CasaOpsGraph,
  DeferralImpact,
  DeleteChildrenPolicy,
  DerivedGraphState,
  DomainError,
  EntityId,
  ExecutionType,
  GateBallInCourt,
  IsoDate,
  IsoTimestamp,
  MutationContext,
  PersistenceMode,
  Priority,
  Result,
  UpdateBundlePatch,
  UpdateContactPatch,
  UpdateDeliverablePatch,
  UpdateGatePatch,
  UpdateReferenceSpecPatch,
  UpdateSpacePatch,
  UpdateTaskPatch,
} from "../../domain";
import type {
  CasaOpsPayloadSummary,
  ImportPreview,
  PreImportBackupSummary,
  StorageAdapter,
  StorageError,
  SyncAdapter,
  SyncCoordinatorOptions,
} from "../../storage";
import type {
  CaptureContext,
  CaptureEntityType,
  CaptureSourceView,
  PendingContactDraft,
} from "../capture/types";
import type { ExploreUiSessionState } from "../explore/sessionState";
import type { FocusUiSessionState } from "../focus/filters";
import type { BatchRelationshipEdge } from "../pickers/relationshipBatch";
import type {
  AppRoute,
  ExplorePerspective,
  FocusSegment,
  GraphViewMode,
  NavigateToGraphOptions,
  PrimaryPillar,
} from "../routing/hashRouter";

export type { CaptureContext, CaptureEntityType, CaptureSourceView, PendingContactDraft };

export type BootStatus =
  | "loading"
  | "empty"
  | "ready"
  | "volatile_empty"
  | "volatile_ready"
  | "recovery_corrupt"
  | "recovery_unsupported"
  | "recovery_migration_failed"
  | "recovery_upgrade_blocked"
  | "recovery_timeout";

export type DrawerScrollTarget =
  | "blocks-unlocks"
  | "contacts"
  | "cancellation-review"
  | "advances-actions"
  | "activity-timeline"
  | null;

export type UnsavedStateReason = "QUOTA_EXCEEDED" | "STORAGE_UNAVAILABLE" | "STORAGE_TIMEOUT";

export interface UnsavedState {
  readonly graph: CasaOpsGraph;
  readonly pendingRemoteRevision: number | null;
  readonly reason?: UnsavedStateReason;
}

export interface UnsavedStateCopy {
  readonly bannerMessage: string;
  readonly conflictBannerMessage: string;
  readonly headerAriaLabel: string;
  readonly menuLead: string;
}

export function getUnsavedStateCopy(reason?: UnsavedStateReason): UnsavedStateCopy {
  switch (reason) {
    case "STORAGE_TIMEOUT":
      return {
        bannerMessage:
          "Local browser storage stopped responding — close other CasaOps tabs, then retry saving or download an unsaved backup.",
        conflictBannerMessage:
          "Local browser storage stopped responding, and another tab saved newer changes — download an unsaved backup or discard & reload.",
        headerAriaLabel: "Unsaved — local browser storage not responding, backup needed",
        menuLead: "Local browser storage is not responding",
      };
    case "STORAGE_UNAVAILABLE":
      return {
        bannerMessage:
          "Browser storage is unavailable — download an unsaved backup to keep your latest change.",
        conflictBannerMessage:
          "Browser storage is unavailable, and another tab saved newer changes — download an unsaved backup or discard & reload.",
        headerAriaLabel: "Unsaved — browser storage is unavailable, backup needed",
        menuLead: "Browser storage is unavailable",
      };
    default:
      return {
        bannerMessage: "Browser storage is full — your latest change is not saved locally.",
        conflictBannerMessage:
          "Browser storage is full, and another tab saved newer changes — download an unsaved backup or discard & reload.",
        headerAriaLabel: "Unsaved — browser storage is full, backup needed",
        menuLead: "Browser storage is full",
      };
  }
}

export interface CaptureProviderContract {
  readonly openCapture: (context?: CaptureContext) => void;
}

export interface BulkWireModalState {
  readonly gateId?: EntityId;
  readonly bundleId?: EntityId;
}

export type CreateEntityModalState =
  | { readonly kind: "space"; readonly parentSpaceId?: EntityId | null }
  | { readonly kind: "bundle" }
  | {
      readonly kind: "contact";
      readonly autoLinkEntityId?: EntityId;
      readonly autoLinkRole?: BundleContactRole | null;
    };

export interface SpecsPreviewTarget {
  readonly entityType: "task" | "deliverable";
  readonly entityId: EntityId;
}

export interface RestoredTimelineDraft {
  readonly entityId: EntityId;
  readonly text: string;
  readonly seq: number;
}

export interface RestoredRefinementNote {
  readonly text: string;
  readonly seq: number;
}

export interface RefinementPromotionAction {
  readonly label: string;
  readonly kind:
    | "complete_entity"
    | "unlock_gate"
    | "add_step"
    | "cancel_entity"
    | "inspect_entity"
    | "open_entity"
    | "set_gate_turn"
    | "restore_pre_import"
    | "reject_other_candidates";
  readonly entityId?: EntityId;
  readonly gateTurn?: GateBallInCourt;
  readonly bundleId?: EntityId;
  readonly candidateContactIds?: readonly EntityId[];
}

export interface RefinementState {
  readonly id: number;
  readonly summary: string;
  readonly targetEntityId: EntityId | null;
  readonly targetEntityType: "task" | "gate" | "deliverable" | null;
  readonly showDatePresets: boolean;
  readonly showNoteAction: boolean;
  readonly noteActionLabel?: string | null;
  readonly canUndo: boolean;
  readonly undoLabel: string | null;
  readonly canUndoNote?: boolean;
  readonly flipUndoLabel?: string | null;
  readonly promotions: readonly RefinementPromotionAction[];
}

export interface AtomicCommitFeedback {
  readonly undoLabel: string | null;
  readonly suppressRefinementBar?: boolean;
  readonly reopenEntityIdOnUndo?: EntityId;
  readonly refinement: Omit<RefinementState, "id" | "canUndo" | "undoLabel"> | null;
}

export type AtomicCommitResult<TOutput> =
  | { readonly ok: true; readonly output: TOutput }
  | { readonly ok: false; readonly domainError?: DomainError; readonly message: string };

export type PendingDialogState =
  | { readonly kind: "defer"; readonly entityId: EntityId; readonly impact: DeferralImpact }
  | { readonly kind: "cancel"; readonly entityId: EntityId; readonly impact: CancellationImpact }
  | { readonly kind: "empty_deliverable_done"; readonly entityId: EntityId }
  | { readonly kind: "rollback"; readonly unexportedChangeCount: number }
  | {
      readonly kind: "clear_all";
      readonly unexportedChangeCount: number;
      readonly isUnmodifiedDemo: boolean;
    }
  | { readonly kind: "discard_unsaved" };

export type CommitImportStage = "exporting_safety_copy" | "saving_local";

export interface QuickSearchOpenOptions {
  readonly focusRecentlyCompleted?: boolean;
}

export interface CasaOpsRuntimeDependencies {
  readonly storage: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
  readonly fallbackStorageFactory?: () => StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
  readonly syncAdapter?: SyncAdapter<CasaOpsGraph>;
  readonly syncCoordinatorOptions?: Pick<
    SyncCoordinatorOptions,
    "debounceMs" | "requestTimeoutMs" | "retryBackoffMs" | "cloudSizeThresholds"
  >;
  readonly clock?: () => IsoTimestamp;
  readonly localDateClock?: () => IsoDate;
  readonly idGenerator?: () => EntityId;
  readonly refinementAutoDismissMs?: number;
  readonly downloadFile?: (filename: string, content: string) => void;
  readonly copyText?: (text: string) => Promise<boolean>;
  readonly onViewInGraph?: (entityId: EntityId) => void;
  readonly onExpandDiscovery?: (taskId: EntityId) => void;
}

export interface CasaOpsAppContextValue {
  readonly bootStatus: BootStatus;
  readonly bootError: StorageError | null;
  readonly activeStorage: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary> | null;
  readonly localEditSeq: number;
  readonly graph: CasaOpsGraph;
  readonly derived: DerivedGraphState;
  readonly today: IsoDate;
  readonly clock: () => IsoTimestamp;
  readonly idGenerator: () => EntityId;
  readonly revision: number;
  readonly meta: BackupMetadata;
  readonly freshness: BackupFreshnessState;
  readonly persistenceMode: PersistenceMode;
  readonly isEmpty: boolean;
  readonly unsavedState: UnsavedState | null;
  readonly databaseVersionChanged: boolean;
  readonly errorNotice: string | null;
  readonly dismissErrorNotice: () => void;
  readonly isDemoActive: boolean;
  readonly isDemoBannerDismissed: boolean;
  readonly isUnmodifiedDemo: boolean;
  readonly dismissDemoBanner: () => void;
  readonly preImportBackup: PreImportBackupSummary<CasaOpsPayloadSummary> | null;
  readonly route: AppRoute;
  readonly drawerStack: readonly EntityId[];
  readonly graphFocusStack: readonly EntityId[];
  readonly drawerScrollTarget: DrawerScrollTarget;
  readonly isDrawerDirty: boolean;
  readonly setDrawerDirty: (dirty: boolean) => void;
  readonly lastExternalSyncSeq: number;
  readonly lastLocalDeletedIds: readonly EntityId[];
  readonly navigatePillar: (pillar: PrimaryPillar) => void;
  readonly navigateFocusSegment: (segment: FocusSegment) => void;
  readonly navigateExplorePerspective: (perspective: ExplorePerspective) => void;
  readonly navigateToGraph: (options?: NavigateToGraphOptions) => void;
  readonly pushGraphFocus: (entityId: EntityId) => void;
  readonly popGraphFocus: () => void;
  readonly setGraphFocus: (
    entityId: EntityId | null,
    options?: { readonly replace?: boolean; readonly clearStack?: boolean },
  ) => void;
  readonly setGraphMode: (
    mode: GraphViewMode | null,
    options?: { readonly replace?: boolean },
  ) => void;
  readonly pruneGraphFocusIds: (exists: (id: EntityId) => boolean) => {
    readonly removedFocusId: EntityId | null;
    readonly nextFocusId: EntityId | null;
  };
  readonly inspectEntity: (entityId: EntityId, scrollTarget?: DrawerScrollTarget) => void;
  readonly pushInspectEntity: (entityId: EntityId, scrollTarget?: DrawerScrollTarget) => void;
  readonly popInspectEntity: () => void;
  readonly closeInspectEntity: () => void;
  readonly clearDrawerScrollTarget: () => void;
  readonly focusSession: FocusUiSessionState;
  readonly updateFocusSession: (
    updater: (prev: FocusUiSessionState) => FocusUiSessionState,
  ) => void;
  readonly exploreSession: ExploreUiSessionState;
  readonly updateExploreSession: (
    updater: (prev: ExploreUiSessionState) => ExploreUiSessionState,
  ) => void;
  readonly filterFocusToSpace: (spaceId: EntityId) => void;
  readonly quickSearchOpen: boolean;
  readonly quickSearchOptions: QuickSearchOpenOptions;
  readonly openQuickSearch: (options?: QuickSearchOpenOptions) => void;
  readonly closeQuickSearch: () => void;
  readonly importModalOpen: boolean;
  readonly openImportModal: () => void;
  readonly closeImportModal: () => void;
  readonly captureContext: CaptureContext | null;
  readonly openCapture: (context?: CaptureContext) => void;
  readonly closeCapture: () => void;
  readonly discoveryExpansionTaskId: EntityId | null;
  readonly openDiscoveryExpansion: (taskId: EntityId) => void;
  readonly closeDiscoveryExpansion: () => void;
  readonly hasLayer4ModalOpen: boolean;
  readonly bulkWireModal: BulkWireModalState | null;
  readonly openBulkWireModal: (state?: BulkWireModalState) => void;
  readonly closeBulkWireModal: () => void;
  readonly deleteEntityModalId: EntityId | null;
  readonly openDeleteEntityModal: (entityId: EntityId) => void;
  readonly closeDeleteEntityModal: () => void;
  readonly createModal: CreateEntityModalState | null;
  readonly openCreateModal: (state: CreateEntityModalState) => void;
  readonly closeCreateModal: () => void;
  readonly specsPreviewTarget: SpecsPreviewTarget | null;
  readonly openSpecsPreview: (target: SpecsPreviewTarget) => void;
  readonly closeSpecsPreview: () => void;
  readonly refinement: RefinementState | null;
  readonly refinementAutoDismissMs: number;
  readonly dismissRefinement: () => void;
  readonly isRefinementNoteFocused: boolean;
  readonly setRefinementNoteFocused: (focused: boolean) => void;
  readonly restoredTimelineDraft: RestoredTimelineDraft | null;
  readonly clearRestoredTimelineDraft: () => void;
  readonly restoredRefinementNote: RestoredRefinementNote | null;
  readonly clearRestoredRefinementNote: () => void;
  readonly pendingDialog: PendingDialogState | null;
  readonly closePendingDialog: () => void;
  readonly copyText: (text: string) => Promise<boolean>;
  readonly onViewInGraph?: (entityId: EntityId) => void;
  readonly onExpandDiscovery?: (taskId: EntityId) => void;
  readonly commitAtomicGraphChange: <TOutput extends { readonly graph: CasaOpsGraph }>(
    mutate: (
      graph: CasaOpsGraph,
      ctx: MutationContext,
      currentToday: IsoDate,
    ) => Result<TOutput, DomainError>,
    buildFeedback: (output: TOutput, previousGraph: CasaOpsGraph) => AtomicCommitFeedback,
  ) => Promise<AtomicCommitResult<TOutput>>;
  readonly completeOrUnlock: (
    entityId: EntityId,
    options?: { readonly skipEmptyDeliverableConfirm?: boolean },
  ) => Promise<boolean>;
  readonly setTaskOrDeliverableInProgress: (
    entityId: EntityId,
    inProgress: boolean,
  ) => Promise<boolean>;
  readonly reopenEntity: (entityId: EntityId) => Promise<boolean>;
  readonly handOffEntity: (entityId: EntityId) => Promise<boolean>;
  readonly takeTurnEntity: (entityId: EntityId) => Promise<boolean>;
  readonly setEntityBallInCourt: (
    entityId: EntityId,
    owner: GateBallInCourt,
    options?: {
      readonly preserveFollowUpDate?: boolean;
      readonly preserveRefinementChain?: boolean;
    },
  ) => Promise<boolean>;
  readonly setEntityParent: (childId: EntityId, parentId: EntityId | null) => Promise<boolean>;
  readonly updateCheckInDates: (
    targets: readonly { readonly id: EntityId; readonly entityType: "task" | "gate" }[],
    followUpDate: IsoDate | null,
    options?: { readonly preserveRefinementChain?: boolean },
  ) => Promise<boolean>;
  readonly updateGateUnlockDate: (gateId: EntityId, unlockDate: IsoDate | null) => Promise<boolean>;
  readonly switchDiscoveryFulfillsToPrerequisite: (
    discoveryTaskId: EntityId,
    deliverableId: EntityId,
    options?: { readonly suppressRefinementBar?: boolean },
  ) => Promise<AtomicCommitResult<{ readonly graph: CasaOpsGraph }>>;
  readonly unlinkDiscoveryFulfills: (
    discoveryTaskId: EntityId,
    deliverableId: EntityId,
    options?: { readonly suppressRefinementBar?: boolean },
  ) => Promise<AtomicCommitResult<{ readonly graph: CasaOpsGraph }>>;
  readonly addNoteToEntity: (
    entityId: EntityId,
    text: string,
    options?: { readonly source?: "timeline" | "refinement_bar" },
  ) => Promise<boolean>;
  readonly undoRefinementNote: () => Promise<boolean>;
  readonly dismissCancellationReviewItem: (
    entityId: EntityId,
    canceledPrereqId: EntityId,
  ) => Promise<boolean>;
  readonly dismissAllCancellationReviews: (entityId: EntityId) => Promise<boolean>;
  readonly resumeDeferredTargets: (targetIds: readonly EntityId[]) => Promise<boolean>;
  readonly requestDeferEntity: (entityId: EntityId) => Promise<boolean>;
  readonly confirmDeferEntity: (entityId: EntityId) => Promise<boolean>;
  readonly requestCancelEntity: (entityId: EntityId) => Promise<boolean>;
  readonly confirmCancelEntity: (entityId: EntityId) => Promise<boolean>;
  readonly linkContactToEntity: (
    entityId: EntityId,
    contactId: EntityId,
    role?: BundleContactRole | null,
  ) => Promise<boolean>;
  readonly unlinkContactFromEntity: (entityId: EntityId, contactId: EntityId) => Promise<boolean>;
  readonly updateBundleVendorRole: (
    bundleId: EntityId,
    contactId: EntityId,
    role: BundleContactRole,
  ) => Promise<boolean>;
  readonly rejectOtherBundleCandidates: (
    bundleId: EntityId,
    candidateContactIds: readonly EntityId[],
  ) => Promise<boolean>;
  readonly updateEntityTitle: (entityId: EntityId, nextTitle: string) => Promise<boolean>;
  readonly updateSpaceFields: (spaceId: EntityId, patch: UpdateSpacePatch) => Promise<boolean>;
  readonly updateGateFields: (gateId: EntityId, patch: UpdateGatePatch) => Promise<boolean>;
  readonly updateDeliverableFields: (
    deliverableId: EntityId,
    patch: UpdateDeliverablePatch,
  ) => Promise<boolean>;
  readonly updateTaskFields: (taskId: EntityId, patch: UpdateTaskPatch) => Promise<boolean>;
  readonly updateBundleFields: (bundleId: EntityId, patch: UpdateBundlePatch) => Promise<boolean>;
  readonly updateContactFields: (
    contactId: EntityId,
    patch: UpdateContactPatch,
  ) => Promise<boolean>;
  readonly addDependencyEdge: (fromId: EntityId, toId: EntityId) => Promise<boolean>;
  readonly removeDependencyEdge: (fromId: EntityId, toId: EntityId) => Promise<boolean>;
  readonly addFulfillsEdge: (taskId: EntityId, deliverableId: EntityId) => Promise<boolean>;
  readonly removeFulfillsEdge: (taskId: EntityId, deliverableId: EntityId) => Promise<boolean>;
  readonly addAdvancesEdge: (taskId: EntityId, gateId: EntityId) => Promise<boolean>;
  readonly removeAdvancesEdge: (taskId: EntityId, gateId: EntityId) => Promise<boolean>;
  readonly addInSpaceEdge: (entityId: EntityId, spaceId: EntityId) => Promise<boolean>;
  readonly removeInSpaceEdge: (entityId: EntityId, spaceId: EntityId) => Promise<boolean>;
  readonly addInBundleEdge: (entityId: EntityId, bundleId: EntityId) => Promise<boolean>;
  readonly removeInBundleEdge: (entityId: EntityId, bundleId: EntityId) => Promise<boolean>;
  readonly addRelationshipEdges: (
    edges: readonly BatchRelationshipEdge[],
    feedback: {
      readonly summary: string;
      readonly undoLabel: string;
      readonly targetEntityId: EntityId | null;
      readonly targetEntityType?: "task" | "gate" | "deliverable" | null;
    },
  ) => Promise<boolean>;
  readonly addSpaceSpec: (
    spaceId: EntityId,
    input: {
      readonly kind: "note" | "link";
      readonly label: string;
      readonly value: string;
    },
  ) => Promise<boolean>;
  readonly updateSpaceSpec: (specId: EntityId, patch: UpdateReferenceSpecPatch) => Promise<boolean>;
  readonly removeSpaceSpec: (specId: EntityId) => Promise<boolean>;
  readonly commitBulkWireGateToBundle: (
    gateId: EntityId,
    bundleId: EntityId,
    targetIds: readonly EntityId[],
  ) => Promise<
    | { readonly ok: true; readonly output: BulkWireGateToBundleOutput }
    | { readonly ok: false; readonly message: string }
  >;
  readonly deleteEntityWithPolicy: (
    entityId: EntityId,
    policy: DeleteChildrenPolicy,
  ) => Promise<
    | { readonly ok: true; readonly deletedIds: readonly EntityId[] }
    | { readonly ok: false; readonly message: string }
  >;
  readonly createSpaceEntity: (input: {
    readonly title: string;
    readonly description?: string;
    readonly parentId?: EntityId | null;
  }) => Promise<
    | { readonly ok: true; readonly entityId: EntityId }
    | { readonly ok: false; readonly message: string }
  >;
  readonly createBundleEntity: (input: {
    readonly title: string;
    readonly kind: BundleKind;
    readonly description?: string;
    readonly notes?: string;
  }) => Promise<
    | { readonly ok: true; readonly entityId: EntityId }
    | { readonly ok: false; readonly message: string }
  >;
  readonly createContactEntity: (input: {
    readonly name: string;
    readonly roleOrTrade?: string;
    readonly phone?: string;
    readonly email?: string;
    readonly notes?: string;
    readonly autoLink?: {
      readonly entityId: EntityId;
      readonly role?: BundleContactRole | null;
    };
  }) => Promise<
    | { readonly ok: true; readonly entityId: EntityId }
    | { readonly ok: false; readonly message: string }
  >;
  readonly createFallbackEntity: (input: {
    readonly entityType: "task" | "deliverable" | "gate";
    readonly title: string;
    readonly priority: Priority;
    readonly executionType?: ExecutionType | null;
    readonly ballInCourt?: GateBallInCourt;
    readonly unlockDate?: IsoDate | null;
    readonly fulfillsDeliverableId?: EntityId | null;
    readonly parentTaskId?: EntityId | null;
    readonly parentGateId?: EntityId | null;
    readonly advancesGateId?: EntityId | null;
    readonly spaceId?: EntityId | null;
    readonly bundleId?: EntityId | null;
    readonly contactId?: EntityId | null;
    readonly dependsOnDeliverableId?: EntityId | null;
  }) => Promise<
    | { readonly ok: true; readonly entityId: EntityId }
    | { readonly ok: false; readonly message: string }
  >;
  readonly undoLastAction: () => Promise<boolean>;
  readonly loadSampleHousehold: () => Promise<boolean>;
  readonly exportBackupJson: () => Promise<boolean>;
  readonly exportRawRecoveryJson: () => Promise<boolean>;
  readonly dismissBackupNudge: () => Promise<void>;
  readonly previewImportJson: (
    rawJson: string,
  ) => Promise<Result<ImportPreview<CasaOpsPayloadSummary>, StorageError>>;
  readonly commitImportJson: (
    rawJson: string,
    options: {
      readonly expectedRevision: number;
      readonly exportCurrentFirst: boolean;
      readonly onStageChange?: (stage: CommitImportStage) => void;
    },
  ) => Promise<
    | { readonly ok: true; readonly preImportBackupSaved: boolean }
    | { readonly ok: false; readonly error: StorageError }
  >;
  readonly requestRestorePreImportBackup: (options?: {
    readonly forceConfirm?: boolean;
  }) => Promise<boolean>;
  readonly confirmRestorePreImportBackup: () => Promise<boolean>;
  readonly clearSampleData: () => Promise<boolean>;
  readonly requestClearLocalData: () => void;
  readonly confirmClearLocalData: () => Promise<boolean>;
  readonly retrySaveUnsaved: () => Promise<boolean>;
  readonly downloadUnsavedBackup: () => boolean;
  readonly requestDiscardUnsaved: () => void;
  readonly confirmDiscardUnsaved: () => Promise<boolean>;
  readonly reloadFromStorage: (options?: {
    readonly metadataOnly?: boolean;
    readonly clearDemoFlag?: boolean;
    readonly isExternalSync?: boolean;
    readonly suppressExternalSyncToast?: boolean;
  }) => Promise<void>;
}

export const CasaOpsAppContext = createContext<CasaOpsAppContextValue | null>(null);

export function useCasaOpsApp(): CasaOpsAppContextValue {
  const ctx = useContext(CasaOpsAppContext);
  if (ctx === null) {
    throw new Error("useCasaOpsApp must be used within a CasaOpsAppProvider");
  }
  return ctx;
}

const DESKTOP_MEDIA_QUERY = "(min-width: 768px)";

function readIsDesktop(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

export function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(readIsDesktop);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mediaQuery = window.matchMedia(DESKTOP_MEDIA_QUERY);
    setIsDesktop(mediaQuery.matches);

    const handleChange = (event: MediaQueryListEvent) => {
      setIsDesktop(event.matches);
    };

    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", handleChange);
      return () => {
        mediaQuery.removeEventListener("change", handleChange);
      };
    }

    if (typeof mediaQuery.addListener === "function") {
      mediaQuery.addListener(handleChange);
      return () => {
        mediaQuery.removeListener(handleChange);
      };
    }

    return undefined;
  }, []);

  return isDesktop;
}

import type React from "react";
import { createContext, useContext, useEffect, useState } from "react";
import type {
  applyMapLink,
  BackupFreshnessState,
  BackupMetadata,
  BulkWireGateToBundleOutput,
  BundleContactRole,
  BundleKind,
  CalendarCard,
  CancellationImpact,
  CasaOpsGraph,
  DeferralImpact,
  DeleteChildrenPolicy,
  DeleteEntityOptions,
  DerivedGraphState,
  DomainError,
  EntityId,
  ExecutionType,
  GateBallInCourt,
  IsoDate,
  IsoTimestamp,
  MediaRef,
  MutationContext,
  NormalizedPoint,
  PersistenceMode,
  PlannedBlueprintImport,
  Priority,
  RegionKind,
  ReminderEvaluation,
  ReminderPreferences,
  Result,
  RoomBindingChoice,
  UmbrellaSpaceChoice,
  UpdateBundlePatch,
  UpdateContactPatch,
  UpdateDeliverablePatch,
  UpdateFixturePatch,
  UpdateGatePatch,
  UpdateReferenceSpecPatch,
  UpdateSpacePatch,
  UpdateTaskPatch,
} from "../../domain";
import type {
  BlueprintMediaStore,
  CasaOpsPayloadSummary,
  ImportPreview,
  MediaExportPlan,
  PreImportBackupSummary,
  ReminderDailyLedger,
  StorageAdapter,
  StorageError,
  SyncAdapter,
  SyncCoordinatorOptions,
} from "../../storage";
import type { LoadedPlanImage } from "../blueprint/planMediaLoader";
import type { CalendarRescheduleRequest } from "../calendar/CalendarReschedulePopover";
import type {
  CaptureContext,
  CaptureEntityType,
  CaptureSourceView,
  PendingContactDraft,
} from "../capture/types";
import type { ExploreUiSessionState } from "../explore/sessionState";
import type { FocusUiSessionState } from "../focus/filters";
import type { BatchRelationshipEdge } from "../pickers/relationshipBatch";
import type { BrowserNotificationPermissionState } from "../reminders/ReminderSettingsPopover";
import type {
  AppRoute,
  ExplorePerspective,
  FocusMode,
  FocusSegment,
  GraphViewMode,
  NavigateToBlueprintMapOptions,
  NavigateToCalendarOptions,
  NavigateToGraphOptions,
  PrimaryPillar,
} from "../routing/hashRouter";

export type {
  CaptureContext,
  CaptureEntityType,
  CaptureSourceView,
  FocusMode,
  PendingContactDraft,
};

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
    | "reject_other_candidates"
    | "jump_calendar_date";
  readonly entityId?: EntityId;
  readonly gateTurn?: GateBallInCourt;
  readonly bundleId?: EntityId;
  readonly candidateContactIds?: readonly EntityId[];
  readonly calendarDate?: IsoDate;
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
  readonly mediaStore?: BlueprintMediaStore;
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

export type ImportBackupModalMode = "full" | "media_only";

export interface CasaOpsAppContextValue {
  readonly bootStatus: BootStatus;
  readonly bootError: StorageError | null;
  readonly activeStorage: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary> | null;
  readonly mediaStore: BlueprintMediaStore;
  readonly mediaRevision: number;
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
  readonly navigateFocusQueues: () => void;
  readonly navigateFocusCalendar: (options?: NavigateToCalendarOptions) => void;
  readonly setCalendarStart: (
    start: IsoDate | null,
    options?: { readonly replace?: boolean },
  ) => void;
  readonly navigateExplorePerspective: (perspective: ExplorePerspective) => void;
  readonly navigateToBlueprintMap: (options?: NavigateToBlueprintMapOptions) => void;
  readonly navigateToSpacesList: (options?: { readonly replace?: boolean }) => void;
  readonly blueprintPickEntityId: EntityId | null;
  readonly startLinkOnMap: (entityId: EntityId) => void;
  readonly clearLinkOnMap: () => void;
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
  readonly importModalMode: ImportBackupModalMode;
  readonly openImportModal: () => void;
  readonly openImportMediaOnlyModal: () => void;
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
    spaceOptions?: Omit<DeleteEntityOptions, "children_policy">,
  ) => Promise<
    | { readonly ok: true; readonly deletedIds: readonly EntityId[] }
    | { readonly ok: false; readonly message: string }
  >;
  readonly updateFixtureFields: (
    fixtureId: EntityId,
    patch: UpdateFixturePatch,
  ) => Promise<boolean>;
  readonly addTargetsEdge: (deliverableId: EntityId, fixtureId: EntityId) => Promise<boolean>;
  readonly removeTargetsEdge: (deliverableId: EntityId, fixtureId: EntityId) => Promise<boolean>;
  readonly putBlueprintMedia: (
    ref: Pick<MediaRef, "id" | "sha256" | "mime">,
    blob: Blob,
  ) => Promise<boolean>;
  readonly addBlueprintFloor: (input: {
    readonly loadedImage: LoadedPlanImage;
    readonly label: string;
    readonly order: number;
    readonly umbrellaSpace: UmbrellaSpaceChoice;
    readonly importPlan: PlannedBlueprintImport | null;
  }) => Promise<
    | { readonly ok: true; readonly floorId: EntityId }
    | { readonly ok: false; readonly message: string }
  >;
  readonly replaceBlueprintFloorMedia: (
    floorId: EntityId,
    loadedImage: LoadedPlanImage,
    isSameHash: boolean,
  ) => Promise<
    | { readonly ok: true; readonly flaggedCount: number; readonly isSameHash: boolean }
    | { readonly ok: false; readonly message: string }
  >;
  readonly applyBlueprintDetection: (
    importPlan: PlannedBlueprintImport,
  ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
  readonly renameBlueprintFloor: (floorId: EntityId, label: string) => Promise<boolean>;
  readonly reorderBlueprintFloors: (orderedFloorIds: readonly EntityId[]) => Promise<boolean>;
  readonly deleteBlueprintFloor: (floorId: EntityId) => Promise<boolean>;
  readonly confirmBlueprintRegion: (regionId: EntityId, spaceId?: EntityId) => Promise<boolean>;
  readonly rejectBlueprintRegion: (regionId: EntityId) => Promise<boolean>;
  readonly keepBlueprintRegion: (regionId: EntityId) => Promise<boolean>;
  readonly acceptAllBlueprintReview: (floorId?: EntityId) => Promise<
    | {
        readonly ok: true;
        readonly confirmedCount: number;
        readonly keptCount: number;
        readonly skippedNeedsSpaceCount: number;
      }
    | { readonly ok: false; readonly message: string }
  >;
  readonly updateBlueprintRegionGeometry: (
    regionId: EntityId,
    polygon: readonly NormalizedPoint[],
  ) => Promise<boolean>;
  readonly updateBlueprintRegionMeta: (
    regionId: EntityId,
    patch: {
      readonly label?: string;
      readonly kind?: RegionKind;
      readonly bound_entity_id?: EntityId | null;
    },
  ) => Promise<boolean>;
  readonly deleteBlueprintRegion: (regionId: EntityId) => Promise<boolean>;
  readonly createDrawnBlueprintRoom: (
    floorId: EntityId,
    polygon: readonly NormalizedPoint[],
    label: string,
    choice: RoomBindingChoice,
  ) => Promise<
    | { readonly ok: true; readonly regionId: EntityId }
    | { readonly ok: false; readonly message: string }
  >;
  readonly createDrawnBlueprintComponent: (
    floorId: EntityId,
    polygon: readonly NormalizedPoint[],
    title: string,
    spaceId: EntityId,
  ) => Promise<
    | { readonly ok: true; readonly regionId: EntityId; readonly fixtureId: EntityId }
    | { readonly ok: false; readonly message: string }
  >;
  readonly bindBlueprintRoomToSpace: (
    regionId: EntityId,
    choice: RoomBindingChoice,
  ) => Promise<boolean>;
  readonly createFixtureForBlueprintRegion: (
    regionId: EntityId,
    title: string,
    spaceId: EntityId,
  ) => Promise<boolean>;
  readonly moveBlueprintFixtureToSpace: (
    fixtureId: EntityId,
    spaceId: EntityId,
  ) => Promise<boolean>;
  readonly applyBlueprintMapLink: (
    input: Parameters<typeof applyMapLink>[1],
    summaryOverride?: string,
  ) => Promise<
    | { readonly ok: true; readonly createdDeliverableId?: EntityId }
    | { readonly ok: false; readonly message: string }
  >;
  readonly addBlueprintWorkOnFixture: (input: {
    readonly fixture_id: EntityId;
    readonly task_title: string;
    readonly deliverable_id?: EntityId;
    readonly new_deliverable_title?: string;
  }) => Promise<
    | {
        readonly ok: true;
        readonly taskId: EntityId;
        readonly deliverableId: EntityId;
        readonly createdDeliverable: boolean;
      }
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
  readonly estimateBackupMediaExport: () => Promise<MediaExportPlan | null>;
  readonly exportBackupJson: (options?: {
    readonly includeFloorPlans?: boolean;
  }) => Promise<boolean>;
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
  readonly importMediaOnlyJson: (rawJson: string) => Promise<
    | {
        readonly ok: true;
        readonly importedCount: number;
        readonly skippedUnmatchedCount: number;
        readonly skippedInvalidHashCount: number;
      }
    | { readonly ok: false; readonly message: string }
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
  readonly reminderPrefs: ReminderPreferences;
  readonly reminderLedger: ReminderDailyLedger;
  readonly reminderEvaluation: ReminderEvaluation;
  readonly reminderPermission: BrowserNotificationPermissionState;
  readonly reminderStatusMessage: string | null;
  readonly reminderSettingsOpen: boolean;
  readonly reminderSettingsTriggerRef: React.RefObject<HTMLElement | null>;
  readonly openReminderSettings: (triggerRef?: React.RefObject<HTMLElement | null>) => void;
  readonly closeReminderSettings: () => void;
  readonly updateReminderPrefs: (patch: Partial<ReminderPreferences>) => void;
  readonly toggleBrowserAlerts: (nextEnabled: boolean) => Promise<void>;
  readonly sendTestBrowserAlert: () => void;
  readonly dismissDailyReminderBanner: () => void;
  readonly setInitialSyncLoading: (loading: boolean) => void;
  readonly rescheduleCalendarCard: (request: CalendarRescheduleRequest) => Promise<boolean>;
  readonly scheduleExistingTask: (taskId: EntityId, date: IsoDate) => Promise<boolean>;
  readonly clearCalendarCheckIn: (card: CalendarCard) => Promise<boolean>;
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

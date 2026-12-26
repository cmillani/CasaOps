import { createContext, useContext, useEffect, useState } from "react";
import type {
  BackupFreshnessState,
  BackupMetadata,
  CancellationImpact,
  CasaOpsGraph,
  DeferralImpact,
  DerivedGraphState,
  EntityId,
  ExecutionType,
  GateBallInCourt,
  IsoDate,
  IsoTimestamp,
  PersistenceMode,
  Priority,
  Result,
} from "../../domain";
import type {
  CasaOpsPayloadSummary,
  ImportPreview,
  PreImportBackupSummary,
  StorageAdapter,
  StorageError,
} from "../../storage";
import type { FocusUiSessionState } from "../focus/filters";
import type { AppRoute, FocusSegment, PrimaryPillar } from "../routing/hashRouter";

export type BootStatus =
  | "loading"
  | "empty"
  | "ready"
  | "volatile_empty"
  | "volatile_ready"
  | "recovery_corrupt"
  | "recovery_unsupported"
  | "recovery_migration_failed"
  | "recovery_upgrade_blocked";

export type DrawerScrollTarget = "blocks-unlocks" | "contacts" | "cancellation-review" | null;

export interface UnsavedState {
  readonly graph: CasaOpsGraph;
  readonly pendingRemoteRevision: number | null;
}

export interface CaptureContext {
  readonly initialEntityType?: "task" | "deliverable" | "gate" | "contact";
  readonly defaultBallInCourt?: GateBallInCourt;
  readonly fulfillsDeliverableId?: EntityId;
  readonly parentTaskId?: EntityId;
  readonly spaceId?: EntityId;
  readonly bundleId?: EntityId;
  readonly contactId?: EntityId;
}

export interface CaptureProviderContract {
  readonly openCapture: (context?: CaptureContext) => void;
}

export interface RefinementPromotionAction {
  readonly label: string;
  readonly kind:
    | "complete_entity"
    | "unlock_gate"
    | "add_step"
    | "cancel_entity"
    | "inspect_entity"
    | "restore_pre_import";
  readonly entityId?: EntityId;
}

export interface RefinementState {
  readonly id: number;
  readonly summary: string;
  readonly targetEntityId: EntityId | null;
  readonly targetEntityType: "task" | "gate" | "deliverable" | null;
  readonly showDatePresets: boolean;
  readonly showNoteAction: boolean;
  readonly canUndo: boolean;
  readonly undoLabel: string | null;
  readonly promotions: readonly RefinementPromotionAction[];
}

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

export interface QuickSearchOpenOptions {
  readonly focusRecentlyCompleted?: boolean;
}

export interface CasaOpsRuntimeDependencies {
  readonly storage: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
  readonly fallbackStorageFactory?: () => StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
  readonly clock?: () => IsoTimestamp;
  readonly localDateClock?: () => IsoDate;
  readonly idGenerator?: () => EntityId;
  readonly refinementAutoDismissMs?: number;
  readonly downloadFile?: (filename: string, content: string) => void;
  readonly onViewInGraph?: (entityId: EntityId) => void;
}

export interface CasaOpsAppContextValue {
  readonly bootStatus: BootStatus;
  readonly bootError: StorageError | null;
  readonly graph: CasaOpsGraph;
  readonly derived: DerivedGraphState;
  readonly today: IsoDate;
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
  readonly drawerScrollTarget: DrawerScrollTarget;
  readonly navigatePillar: (pillar: PrimaryPillar) => void;
  readonly navigateFocusSegment: (segment: FocusSegment) => void;
  readonly inspectEntity: (entityId: EntityId, scrollTarget?: DrawerScrollTarget) => void;
  readonly pushInspectEntity: (entityId: EntityId, scrollTarget?: DrawerScrollTarget) => void;
  readonly popInspectEntity: () => void;
  readonly closeInspectEntity: () => void;
  readonly clearDrawerScrollTarget: () => void;
  readonly focusSession: FocusUiSessionState;
  readonly updateFocusSession: (
    updater: (prev: FocusUiSessionState) => FocusUiSessionState,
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
  readonly refinement: RefinementState | null;
  readonly refinementAutoDismissMs: number;
  readonly dismissRefinement: () => void;
  readonly isRefinementNoteFocused: boolean;
  readonly setRefinementNoteFocused: (focused: boolean) => void;
  readonly pendingDialog: PendingDialogState | null;
  readonly closePendingDialog: () => void;
  readonly onViewInGraph?: (entityId: EntityId) => void;
  readonly completeOrUnlock: (
    entityId: EntityId,
    options?: { readonly skipEmptyDeliverableConfirm?: boolean },
  ) => Promise<boolean>;
  readonly reopenEntity: (entityId: EntityId) => Promise<boolean>;
  readonly handOffEntity: (entityId: EntityId) => Promise<boolean>;
  readonly takeTurnEntity: (entityId: EntityId) => Promise<boolean>;
  readonly updateCheckInDates: (
    targets: readonly { readonly id: EntityId; readonly entityType: "task" | "gate" }[],
    followUpDate: IsoDate | null,
    options?: { readonly preserveRefinementChain?: boolean },
  ) => Promise<boolean>;
  readonly addNoteToEntity: (entityId: EntityId, text: string) => Promise<boolean>;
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
  readonly linkContactToEntity: (entityId: EntityId, contactId: EntityId) => Promise<boolean>;
  readonly unlinkContactFromEntity: (entityId: EntityId, contactId: EntityId) => Promise<boolean>;
  readonly updateEntityTitle: (entityId: EntityId, nextTitle: string) => Promise<boolean>;
  readonly createFallbackEntity: (input: {
    readonly entityType: "task" | "deliverable" | "gate";
    readonly title: string;
    readonly priority: Priority;
    readonly executionType?: ExecutionType | null;
    readonly ballInCourt?: GateBallInCourt;
    readonly unlockDate?: IsoDate | null;
    readonly fulfillsDeliverableId?: EntityId | null;
    readonly parentTaskId?: EntityId | null;
    readonly spaceId?: EntityId | null;
    readonly bundleId?: EntityId | null;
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
    options: { readonly expectedRevision: number; readonly exportCurrentFirst: boolean },
  ) => Promise<
    | { readonly ok: true; readonly preImportBackupSaved: boolean }
    | { readonly ok: false; readonly error: StorageError }
  >;
  readonly requestRestorePreImportBackup: () => Promise<boolean>;
  readonly confirmRestorePreImportBackup: () => Promise<boolean>;
  readonly clearSampleData: () => Promise<boolean>;
  readonly requestClearLocalData: () => void;
  readonly confirmClearLocalData: () => Promise<boolean>;
  readonly retrySaveUnsaved: () => Promise<boolean>;
  readonly downloadUnsavedBackup: () => boolean;
  readonly requestDiscardUnsaved: () => void;
  readonly confirmDiscardUnsaved: () => Promise<boolean>;
  readonly reloadFromStorage: () => Promise<void>;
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

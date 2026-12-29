import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type AnyNodeStatus,
  acceptAllReviewRegions,
  addAdvances,
  addDependency,
  addFloorPlan,
  addFulfills,
  addHasContact,
  addInBundle,
  addInSpace,
  addIsoDays,
  addReferenceSpec,
  addTargets,
  addTimelineNote,
  addWorkOnFixture,
  applyMapLink,
  type BackupFreshnessState,
  type BackupMetadata,
  type BulkWireGateToBundleOutput,
  type BundleContactRole,
  type BundleKind,
  buildBrowserNotificationBatch,
  bulkWireGateToBundle,
  type CalendarCard,
  type CasaOpsGraph,
  commitBlueprintImport,
  confirmRegion,
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createFixture,
  createGate,
  createRegion,
  createSnapshotEnvelope,
  createSpace,
  createTask,
  type DeleteChildrenPolicy,
  type DeleteEntityOptions,
  type DerivedGraphState,
  type DomainError,
  deleteEntity,
  deleteFloorPlan,
  deleteRegion,
  deriveGraphState,
  dismissCancellationReview,
  type EntityId,
  type ExecutionType,
  err,
  evaluateBackupFreshness,
  evaluateReminders,
  flipBallInCourt,
  formatSnapshotForExport,
  type GateBallInCourt,
  getEntityTitle,
  getEntityType,
  getOwnRecordValue,
  hasEntityId,
  type IsoDate,
  type IsoTimestamp,
  keepReviewedRegion,
  type MediaRef,
  type MutationContext,
  moveFixtureToSpace,
  type NormalizedPoint,
  ok,
  type PersistenceMode,
  type PlannedBlueprintImport,
  type Priority,
  type RegionKind,
  type ReminderPreferences,
  type Result,
  type RoomBindingChoice,
  referencedMediaIds,
  rejectSuggestedRegion,
  removeAdvances,
  removeDependency,
  removeFulfills,
  removeHasContact,
  removeInBundle,
  removeInSpace,
  removeReferenceSpec,
  removeTargets,
  renameFloorPlan,
  reorderFloorPlans,
  replaceFloorPlanMedia,
  setParent,
  simulateCancellationImpact,
  simulateDeferralImpact,
  type TransitionStatusOutput,
  transitionStatus,
  type UmbrellaSpaceChoice,
  type UpdateBundlePatch,
  type UpdateContactPatch,
  type UpdateDeliverablePatch,
  type UpdateFixturePatch,
  type UpdateGatePatch,
  type UpdateReferenceSpecPatch,
  type UpdateSpacePatch,
  type UpdateTaskPatch,
  updateBundle,
  updateBundleContactRole,
  updateContact,
  updateDeliverable,
  updateFixture,
  updateGate,
  updateReferenceSpec,
  updateRegionGeometry,
  updateRegionMetadata,
  updateSpace,
  updateTask,
} from "../../domain";
import {
  type BlueprintMediaStore,
  buildExportEnvelopeWithMedia,
  type CasaOpsPayloadSummary,
  cleanupOrphanedMedia,
  clearReminderLedger,
  createCasaOpsMemoryStorage,
  estimateMediaExport,
  hydrateImportedMedia,
  type ImportPreview,
  InMemoryBlueprintMediaStore,
  importMediaOnlyFromBackupJson,
  type MediaExportPlan,
  type PreImportBackupSummary,
  type ReminderDailyLedger,
  readReminderLedger,
  readReminderPreferences,
  type StorageAdapter,
  type StorageError,
  writeReminderLedger,
  writeReminderPreferences,
} from "../../storage";
import type { LoadedPlanImage } from "../blueprint/planMediaLoader";
import type { CalendarRescheduleRequest } from "../calendar/CalendarReschedulePopover";
import {
  type ExploreUiSessionState,
  loadExploreSessionState,
  pruneExploreSessionState,
  saveExploreSessionState,
} from "../explore/sessionState";
import {
  clearDoNowFilters,
  type FocusUiSessionState,
  loadFocusSessionState,
  pruneFocusFilters,
  saveFocusSessionState,
} from "../focus/filters";
import { formatShortDate } from "../format/dates";
import { BALL_IN_COURT_LABELS, BUNDLE_CONTACT_ROLE_LABELS } from "../format/labels";
import {
  applyRelationshipEdgeBatch,
  type BatchRelationshipEdge,
} from "../pickers/relationshipBatch";
import { useRemindersLifecycle } from "../reminders/useRemindersLifecycle";
import { useHashRouter } from "../routing/hashRouter";
import {
  type AtomicCommitFeedback,
  type AtomicCommitResult,
  type BootStatus,
  type BulkWireModalState,
  type CaptureContext,
  CasaOpsAppContext,
  type CasaOpsAppContextValue,
  type CasaOpsRuntimeDependencies,
  type CommitImportStage,
  type CreateEntityModalState,
  type DrawerScrollTarget,
  getUnsavedStateCopy,
  type ImportBackupModalMode,
  type PendingDialogState,
  type QuickSearchOpenOptions,
  type RefinementPromotionAction,
  type RefinementState,
  type RestoredRefinementNote,
  type RestoredTimelineDraft,
  type SpecsPreviewTarget,
  type UnsavedState,
  useIsDesktop,
} from "./context";
import { seedSampleBlueprintMedia } from "./sampleBlueprintImages";
import {
  buildSampleHouseholdGraph,
  type DemoFlagRecord,
  readDemoFlag,
  writeDemoFlag,
} from "./sampleHousehold";
import { useTodayDate } from "./useTodayDate";

export interface CasaOpsAppProviderProps {
  readonly dependencies: CasaOpsRuntimeDependencies;
  readonly children: React.ReactNode;
}

interface UndoSnapshot {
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

const DEFAULT_REFINEMENT_AUTO_DISMISS_MS = 8000;

const EMPTY_BACKUP_METADATA: BackupMetadata = {
  revision: 0,
  first_modified_at: null,
  last_modified_at: null,
  last_exported_at: null,
  unexported_change_count: 0,
  nudge_dismissed_at: null,
  nudge_dismissed_change_count: null,
  payload_checksum: null,
};

const DATABASE_VERSION_CHANGE_MESSAGE =
  "CasaOps was updated in another tab. Reload this page to continue safely.";

const REVISION_CONFLICT_MESSAGE =
  "Another tab updated your household data. View refreshed — please review and retry your change.";

const UNSUPPORTED_SCHEMA_WRITE_MESSAGE =
  "Stored data belongs to a newer version of CasaOps — reload the app to update before making changes.";

function defaultClock(): IsoTimestamp {
  return new Date().toISOString();
}

let fallbackIdCounter = 0;

function defaultIdGenerator(): EntityId {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  fallbackIdCounter += 1;
  return `casaops_${Date.now()}_${fallbackIdCounter}`;
}

function defaultDownloadFile(filename: string, content: string): void {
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

async function defaultCopyText(text: string): Promise<boolean> {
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

function isGraphEmpty(graph: CasaOpsGraph): boolean {
  return (
    Object.keys(graph.spaces).length === 0 &&
    Object.keys(graph.gates).length === 0 &&
    Object.keys(graph.deliverables).length === 0 &&
    Object.keys(graph.tasks).length === 0 &&
    Object.keys(graph.bundles).length === 0 &&
    Object.keys(graph.contacts).length === 0
  );
}

function resolveLoadedBootStatus(graph: CasaOpsGraph, mode: PersistenceMode): BootStatus {
  const empty = isGraphEmpty(graph);
  if (mode === "volatile") {
    return empty ? "volatile_empty" : "volatile_ready";
  }
  return empty ? "empty" : "ready";
}

function mapBootErrorToStatus(code: StorageError["code"]): BootStatus {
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

function formatDomainError(error: DomainError): string {
  return error.cycle?.message ?? error.message;
}

function deriveSafeGraphState(graph: CasaOpsGraph, today: IsoDate): DerivedGraphState {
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

function buildTransitionPromotions(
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

export function CasaOpsAppProvider({
  dependencies,
  children,
}: CasaOpsAppProviderProps): React.JSX.Element {
  const clock = dependencies.clock ?? defaultClock;
  const idGenerator = dependencies.idGenerator ?? defaultIdGenerator;
  const downloadFile = dependencies.downloadFile ?? defaultDownloadFile;
  const copyTextImpl = dependencies.copyText ?? defaultCopyText;
  const refinementAutoDismissMs =
    dependencies.refinementAutoDismissMs ?? DEFAULT_REFINEMENT_AUTO_DISMISS_MS;

  const today = useTodayDate(dependencies.localDateClock);
  const isDesktop = useIsDesktop();
  const router = useHashRouter();

  const [activeStorage, setActiveStorage] = useState<
    StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>
  >(() => dependencies.storage);
  const [bootStatus, setBootStatus] = useState<BootStatus>("loading");
  const [bootError, setBootError] = useState<StorageError | null>(null);
  const [persistedGraph, setPersistedGraph] = useState<CasaOpsGraph>(() => createEmptyGraph());
  const [revision, setRevision] = useState<number>(0);
  const [meta, setMeta] = useState<BackupMetadata>(EMPTY_BACKUP_METADATA);
  const [unsavedState, setUnsavedState] = useState<UnsavedState | null>(null);
  const [databaseVersionChanged, setDatabaseVersionChanged] = useState<boolean>(false);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [demoFlag, setDemoFlag] = useState<DemoFlagRecord | null>(() => readDemoFlag());
  const [isDemoBannerDismissed, setIsDemoBannerDismissed] = useState<boolean>(false);
  const [preImportBackup, setPreImportBackup] =
    useState<PreImportBackupSummary<CasaOpsPayloadSummary> | null>(null);
  const [drawerScrollTarget, setDrawerScrollTarget] = useState<DrawerScrollTarget>(null);
  const [isDrawerDirty, setIsDrawerDirty] = useState<boolean>(false);
  const [lastExternalSyncSeq, setLastExternalSyncSeq] = useState<number>(0);
  const [localEditSeq, setLocalEditSeq] = useState<number>(0);
  const [lastLocalDeletedIds, setLastLocalDeletedIds] = useState<readonly EntityId[]>([]);
  const [focusSession, setFocusSession] = useState<FocusUiSessionState>(() =>
    loadFocusSessionState(),
  );
  const [exploreSession, setExploreSession] = useState<ExploreUiSessionState>(() =>
    loadExploreSessionState(),
  );
  const [quickSearchOpen, setQuickSearchOpen] = useState<boolean>(false);
  const [quickSearchOptions, setQuickSearchOptions] = useState<QuickSearchOpenOptions>({});
  const [importModalOpen, setImportModalOpen] = useState<boolean>(false);
  const [importModalMode, setImportModalMode] = useState<ImportBackupModalMode>("full");
  const [blueprintPickEntityId, setBlueprintPickEntityId] = useState<EntityId | null>(null);
  const [mediaRevision, setMediaRevision] = useState<number>(0);
  const [captureContext, setCaptureContext] = useState<CaptureContext | null>(null);
  const [discoveryExpansionTaskId, setDiscoveryExpansionTaskId] = useState<EntityId | null>(null);
  const [bulkWireModal, setBulkWireModal] = useState<BulkWireModalState | null>(null);
  const [deleteEntityModalId, setDeleteEntityModalId] = useState<EntityId | null>(null);
  const [createModal, setCreateModal] = useState<CreateEntityModalState | null>(null);
  const [specsPreviewTarget, setSpecsPreviewTarget] = useState<SpecsPreviewTarget | null>(null);
  const [refinement, setRefinement] = useState<RefinementState | null>(null);
  const [isRefinementNoteFocused, setIsRefinementNoteFocused] = useState<boolean>(false);
  const [restoredTimelineDraft, setRestoredTimelineDraft] = useState<RestoredTimelineDraft | null>(
    null,
  );
  const [restoredRefinementNote, setRestoredRefinementNote] =
    useState<RestoredRefinementNote | null>(null);
  const [pendingDialog, setPendingDialog] = useState<PendingDialogState | null>(null);
  const [reminderPrefs, setReminderPrefs] = useState<ReminderPreferences>(() =>
    readReminderPreferences(),
  );
  const [reminderLedger, setReminderLedger] = useState<ReminderDailyLedger>(() =>
    readReminderLedger(today),
  );
  const [isInitialSyncLoading, setInitialSyncLoading] = useState<boolean>(false);
  const fallbackReminderTriggerRef = useRef<HTMLElement | null>(null);
  const [reminderSettingsOpen, setReminderSettingsOpen] = useState<boolean>(false);
  const [reminderSettingsTriggerRef, setReminderSettingsTriggerRef] = useState<
    React.RefObject<HTMLElement | null>
  >(fallbackReminderTriggerRef);

  const ownedDefaultMediaStoreRef = useRef<BlueprintMediaStore | null>(null);
  if (dependencies.mediaStore === undefined && ownedDefaultMediaStoreRef.current === null) {
    ownedDefaultMediaStoreRef.current = new InMemoryBlueprintMediaStore({ clock });
  }
  const activeMediaStore: BlueprintMediaStore =
    dependencies.mediaStore ?? (ownedDefaultMediaStoreRef.current as BlueprintMediaStore);
  const mediaStoreRef = useRef<BlueprintMediaStore>(activeMediaStore);
  mediaStoreRef.current = activeMediaStore;

  const bumpMediaRevision = useCallback(() => {
    setMediaRevision((prev) => prev + 1);
  }, []);

  // Sync refs so async callbacks and subscription listeners always see current state
  const activeStorageRef = useRef(activeStorage);
  activeStorageRef.current = activeStorage;
  const fallbackCreatedInternallyRef = useRef<StorageAdapter<
    CasaOpsGraph,
    CasaOpsPayloadSummary
  > | null>(null);
  const hasSwitchedToFallbackRef = useRef<boolean>(false);
  const clockRef = useRef(clock);
  clockRef.current = clock;
  const localDateClockRef = useRef(dependencies.localDateClock);
  localDateClockRef.current = dependencies.localDateClock;
  const fallbackFactoryRef = useRef(dependencies.fallbackStorageFactory);
  fallbackFactoryRef.current = dependencies.fallbackStorageFactory;
  const idGeneratorRef = useRef(idGenerator);
  idGeneratorRef.current = idGenerator;
  const downloadFileRef = useRef(downloadFile);
  downloadFileRef.current = downloadFile;
  const copyTextRef = useRef(copyTextImpl);
  copyTextRef.current = copyTextImpl;

  const effectiveGraph = unsavedState !== null ? unsavedState.graph : persistedGraph;
  const effectiveGraphRef = useRef(effectiveGraph);
  effectiveGraphRef.current = effectiveGraph;
  const revisionRef = useRef(revision);
  revisionRef.current = revision;
  const metaRef = useRef(meta);
  metaRef.current = meta;
  const bootStatusRef = useRef(bootStatus);
  bootStatusRef.current = bootStatus;
  const unsavedStateRef = useRef(unsavedState);
  unsavedStateRef.current = unsavedState;
  const databaseVersionChangedRef = useRef(databaseVersionChanged);
  databaseVersionChangedRef.current = databaseVersionChanged;
  const todayRef = useRef(today);
  todayRef.current = today;
  const isDesktopRef = useRef(isDesktop);
  isDesktopRef.current = isDesktop;
  const preImportBackupRef = useRef(preImportBackup);
  preImportBackupRef.current = preImportBackup;
  const refinementRef = useRef(refinement);
  refinementRef.current = refinement;
  const drawerStackRef = useRef(router.drawerStack);
  drawerStackRef.current = router.drawerStack;
  const routeInspectIdRef = useRef(router.route.inspectId);
  routeInspectIdRef.current = router.route.inspectId;
  const routeCalendarStartRef = useRef(router.route.calendarStart);
  routeCalendarStartRef.current = router.route.calendarStart;
  const reminderSettingsOpenRef = useRef(reminderSettingsOpen);
  reminderSettingsOpenRef.current = reminderSettingsOpen;
  const reminderSettingsTriggerRefCurrent = useRef(reminderSettingsTriggerRef);
  reminderSettingsTriggerRefCurrent.current = reminderSettingsTriggerRef;

  const undoSnapshotRef = useRef<UndoSnapshot | null>(null);
  const pendingMediaPutIdsRef = useRef<Set<EntityId>>(new Set());
  const refinementSeqRef = useRef<number>(0);
  const restoredTimelineSeqRef = useRef<number>(0);
  const restoredRefinementNoteSeqRef = useRef<number>(0);
  const loadSeqRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);
  const pruneInspectIdsRef = useRef(router.pruneInspectIds);
  pruneInspectIdsRef.current = router.pruneInspectIds;

  const sweepOrphanedMedia = useCallback(async () => {
    const targetGraph = effectiveGraphRef.current;
    const retainedIds = new Set<EntityId>(pendingMediaPutIdsRef.current);
    if (undoSnapshotRef.current !== null) {
      for (const id of referencedMediaIds(undoSnapshotRef.current.previousGraph)) {
        retainedIds.add(id);
      }
    }
    const rollbackMediaIds = preImportBackupRef.current?.summary?.referenced_media_ids;
    if (rollbackMediaIds !== undefined) {
      for (const id of rollbackMediaIds) {
        retainedIds.add(id);
      }
    }
    const res = await cleanupOrphanedMedia(
      mediaStoreRef.current,
      referencedMediaIds(targetGraph),
      retainedIds,
    );
    if (mountedRef.current && res.ok && res.value.deleted_ids.length > 0) {
      bumpMediaRevision();
    }
  }, [bumpMediaRevision]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (fallbackCreatedInternallyRef.current !== null) {
        fallbackCreatedInternallyRef.current.close();
        fallbackCreatedInternallyRef.current = null;
      }
      if (ownedDefaultMediaStoreRef.current !== null) {
        ownedDefaultMediaStoreRef.current.close();
        ownedDefaultMediaStoreRef.current = null;
      }
    };
  }, []);

  const nextRefinementId = useCallback((): number => {
    refinementSeqRef.current += 1;
    return refinementSeqRef.current;
  }, []);

  const pruneForGraph = useCallback((nextGraph: CasaOpsGraph) => {
    setFocusSession((prev) => {
      const pruned = pruneFocusFilters(prev, nextGraph);
      if (pruned !== prev) {
        saveFocusSessionState(pruned);
      }
      return pruned;
    });
    setExploreSession((prev) => {
      const pruned = pruneExploreSessionState(prev, nextGraph);
      if (pruned !== prev) {
        saveExploreSessionState(pruned);
      }
      return pruned;
    });
    pruneInspectIdsRef.current((id) => hasEntityId(nextGraph, id));
  }, []);

  const refreshPreImportSummary = useCallback(
    async (adapter: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>) => {
      const summaryRes = await adapter.getPreImportBackupSummary();
      if (!mountedRef.current) {
        return null;
      }
      if (summaryRes.ok) {
        preImportBackupRef.current = summaryRes.value;
        setPreImportBackup(summaryRes.value);
        return summaryRes.value;
      }
      return null;
    },
    [],
  );

  const loadFromAdapter = useCallback(
    async (
      adapter: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>,
      options?: {
        readonly isExternalSync?: boolean;
        readonly suppressExternalSyncToast?: boolean;
        readonly clearDemoFlag?: boolean;
      },
    ): Promise<CasaOpsGraph | null> => {
      if (unsavedStateRef.current !== null) {
        return null;
      }

      const seq = ++loadSeqRef.current;
      const loaded = await adapter.load();
      if (!mountedRef.current || seq !== loadSeqRef.current || unsavedStateRef.current !== null) {
        return null;
      }

      if (!loaded.ok) {
        if (loaded.error.code === "STORAGE_UNAVAILABLE" && !hasSwitchedToFallbackRef.current) {
          hasSwitchedToFallbackRef.current = true;
          const fallback =
            fallbackFactoryRef.current !== undefined
              ? fallbackFactoryRef.current()
              : createCasaOpsMemoryStorage({
                  clock: clockRef.current,
                  ...(localDateClockRef.current !== undefined
                    ? { localDateClock: localDateClockRef.current }
                    : {}),
                });
          if (fallbackFactoryRef.current === undefined) {
            fallbackCreatedInternallyRef.current = fallback;
          }
          activeStorageRef.current = fallback;
          setActiveStorage(fallback);
          return loadFromAdapter(fallback);
        }

        const recoveryStatus = mapBootErrorToStatus(loaded.error.code);
        bootStatusRef.current = recoveryStatus;
        setBootStatus(recoveryStatus);
        setBootError(loaded.error);
        return null;
      }

      const nextGraph = loaded.value.snapshot?.payload ?? createEmptyGraph();
      const nextMeta = loaded.value.meta;
      const nextRevision = nextMeta.revision;
      const nextStatus = resolveLoadedBootStatus(nextGraph, adapter.persistence_mode);

      setPersistedGraph(nextGraph);
      effectiveGraphRef.current = nextGraph;
      setRevision(nextRevision);
      revisionRef.current = nextRevision;
      setMeta(nextMeta);
      metaRef.current = nextMeta;
      setBootError(null);
      bootStatusRef.current = nextStatus;
      setBootStatus(nextStatus);

      if (options?.clearDemoFlag === true || isGraphEmpty(nextGraph)) {
        writeDemoFlag(null);
        setDemoFlag(null);
        setIsDemoBannerDismissed(false);
      } else {
        setDemoFlag(readDemoFlag());
      }

      pruneForGraph(nextGraph);

      if (options?.isExternalSync === true) {
        setLastExternalSyncSeq((prev) => prev + 1);
        setLastLocalDeletedIds((prev) => (prev.length === 0 ? prev : []));
        undoSnapshotRef.current = null;
        if (options.suppressExternalSyncToast === true) {
          setErrorNotice(null);
          const activeRefinement = refinementRef.current;
          if (activeRefinement !== null) {
            const clearedUndo: RefinementState = {
              ...activeRefinement,
              canUndo: false,
              undoLabel: null,
              canUndoNote: false,
              flipUndoLabel: null,
            };
            refinementRef.current = clearedUndo;
            setRefinement(clearedUndo);
          }
        } else {
          const activeRefinement = refinementRef.current;
          if (
            activeRefinement?.showNoteAction &&
            activeRefinement.targetEntityId !== null &&
            hasEntityId(nextGraph, activeRefinement.targetEntityId)
          ) {
            const preserved: RefinementState = {
              ...activeRefinement,
              canUndo: false,
              undoLabel: null,
              canUndoNote: false,
              flipUndoLabel: null,
            };
            refinementRef.current = preserved;
            setRefinement(preserved);
          } else {
            const notice: RefinementState = {
              id: nextRefinementId(),
              summary: "Updated from another tab",
              targetEntityId: null,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              canUndo: false,
              undoLabel: null,
              canUndoNote: false,
              flipUndoLabel: null,
              promotions: [],
            };
            refinementRef.current = notice;
            setRefinement(notice);
          }
        }
      }

      await refreshPreImportSummary(adapter);
      void sweepOrphanedMedia();
      return nextGraph;
    },
    [nextRefinementId, pruneForGraph, refreshPreImportSummary, sweepOrphanedMedia],
  );

  // Initial boot load
  useEffect(() => {
    void loadFromAdapter(activeStorageRef.current);
  }, [loadFromAdapter]);

  // External multi-tab event subscription
  useEffect(() => {
    const unsubscribe = activeStorage.subscribe((event) => {
      if (!mountedRef.current) {
        return;
      }

      if (event.type === "SNAPSHOT_UPDATED" && event.cause === "remote_sync") {
        if (unsavedStateRef.current !== null) {
          return;
        }
        void loadFromAdapter(activeStorage, {
          isExternalSync: true,
          suppressExternalSyncToast: true,
          clearDemoFlag: true,
        });
        return;
      }

      if (event.type === "SNAPSHOT_UPDATED" || event.type === "STORAGE_CLEARED") {
        if (unsavedStateRef.current !== null) {
          const nextUnsaved: UnsavedState = {
            ...unsavedStateRef.current,
            pendingRemoteRevision: event.revision,
          };
          unsavedStateRef.current = nextUnsaved;
          setUnsavedState(nextUnsaved);
          setErrorNotice(getUnsavedStateCopy(nextUnsaved.reason).conflictBannerMessage);
          return;
        }
        void loadFromAdapter(activeStorage, { isExternalSync: true });
        return;
      }

      if (event.type === "METADATA_UPDATED") {
        void (async () => {
          const metaRes = await activeStorage.getMetadata();
          if (!mountedRef.current) {
            return;
          }
          if (metaRes.ok) {
            metaRef.current = metaRes.value;
            setMeta(metaRes.value);
          }
          await refreshPreImportSummary(activeStorage);
        })();
        return;
      }

      if (event.type === "DATABASE_VERSION_CHANGE") {
        databaseVersionChangedRef.current = true;
        setDatabaseVersionChanged(true);
        setErrorNotice(DATABASE_VERSION_CHANGE_MESSAGE);
      }
    });

    return () => {
      unsubscribe();
    };
  }, [activeStorage, loadFromAdapter, refreshPreImportSummary]);

  const makeMutationContext = useCallback(
    (now: IsoTimestamp): MutationContext => ({
      now,
      nextId: () => idGeneratorRef.current(),
    }),
    [],
  );

  const commitGraphMutation = useCallback(
    async <TOutput extends { readonly graph: CasaOpsGraph }>(
      mutate: (
        graph: CasaOpsGraph,
        ctx: MutationContext,
        currentToday: IsoDate,
      ) => Result<TOutput, DomainError>,
      buildFeedback: (
        output: TOutput,
        previousGraph: CasaOpsGraph,
      ) => {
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
      },
      options?: { readonly suppressDomainErrorNotice?: boolean },
    ): Promise<AtomicCommitResult<TOutput>> => {
      if (databaseVersionChangedRef.current) {
        setErrorNotice(DATABASE_VERSION_CHANGE_MESSAGE);
        return { ok: false, message: DATABASE_VERSION_CHANGE_MESSAGE };
      }

      if (bootStatusRef.current === "recovery_unsupported") {
        setErrorNotice(UNSUPPORTED_SCHEMA_WRITE_MESSAGE);
        return { ok: false, message: UNSUPPORTED_SCHEMA_WRITE_MESSAGE };
      }

      const now = clockRef.current();
      const currentToday = todayRef.current;
      const previousGraph = effectiveGraphRef.current;
      const ctx = makeMutationContext(now);
      const mutated = mutate(previousGraph, ctx, currentToday);

      if (!mutated.ok) {
        const message = formatDomainError(mutated.error);
        if (options?.suppressDomainErrorNotice !== true) {
          setErrorNotice(message);
        }
        return { ok: false, domainError: mutated.error, message };
      }

      const nextGraph = mutated.value.graph;
      const adapter = activeStorageRef.current;
      const saved = await adapter.save(createSnapshotEnvelope(nextGraph, now), {
        expected_revision: revisionRef.current,
        now,
      });

      if (!mountedRef.current) {
        return { ok: false, message: "Operation aborted." };
      }

      if (!saved.ok) {
        if (
          saved.error.code === "QUOTA_EXCEEDED" ||
          saved.error.code === "STORAGE_UNAVAILABLE" ||
          saved.error.code === "STORAGE_TIMEOUT"
        ) {
          const nextUnsaved: UnsavedState = {
            graph: nextGraph,
            pendingRemoteRevision: unsavedStateRef.current?.pendingRemoteRevision ?? null,
            reason: saved.error.code,
          };
          unsavedStateRef.current = nextUnsaved;
          effectiveGraphRef.current = nextGraph;
          setUnsavedState(nextUnsaved);
          const nextStatus = resolveLoadedBootStatus(nextGraph, adapter.persistence_mode);
          bootStatusRef.current = nextStatus;
          setBootStatus(nextStatus);
          const storageMessage = getUnsavedStateCopy(saved.error.code).bannerMessage;
          setErrorNotice(storageMessage);
          return { ok: false, message: storageMessage };
        }

        if (saved.error.code === "REVISION_CONFLICT") {
          undoSnapshotRef.current = null;
          if (refinementRef.current !== null) {
            const clearedUndo: RefinementState = {
              ...refinementRef.current,
              canUndo: false,
              undoLabel: null,
              canUndoNote: false,
              flipUndoLabel: null,
            };
            refinementRef.current = clearedUndo;
            setRefinement(clearedUndo);
          }

          if (unsavedStateRef.current !== null) {
            const nextUnsaved: UnsavedState = {
              ...unsavedStateRef.current,
              graph: nextGraph,
              pendingRemoteRevision:
                saved.error.actual_revision ?? unsavedStateRef.current.pendingRemoteRevision,
            };
            unsavedStateRef.current = nextUnsaved;
            effectiveGraphRef.current = nextGraph;
            setUnsavedState(nextUnsaved);
            const conflictMessage = getUnsavedStateCopy(nextUnsaved.reason).conflictBannerMessage;
            setErrorNotice(conflictMessage);
            return { ok: false, message: conflictMessage };
          }

          await loadFromAdapter(adapter);
          setErrorNotice(REVISION_CONFLICT_MESSAGE);
          return { ok: false, message: REVISION_CONFLICT_MESSAGE };
        }

        setErrorNotice(saved.error.message);
        return { ok: false, message: saved.error.message };
      }

      loadSeqRef.current += 1;
      unsavedStateRef.current = null;
      setUnsavedState(null);
      setPersistedGraph(nextGraph);
      effectiveGraphRef.current = nextGraph;
      revisionRef.current = saved.value.revision;
      setRevision(saved.value.revision);
      metaRef.current = saved.value.meta;
      setMeta(saved.value.meta);
      setLocalEditSeq((prev) => prev + 1);
      setErrorNotice(null);

      const nextStatus = resolveLoadedBootStatus(nextGraph, adapter.persistence_mode);
      bootStatusRef.current = nextStatus;
      setBootStatus(nextStatus);

      pruneForGraph(nextGraph);

      const feedback = buildFeedback(mutated.value, previousGraph);
      if (feedback.localDeletedIds !== undefined) {
        setLastLocalDeletedIds(feedback.localDeletedIds);
      } else {
        setLastLocalDeletedIds((prev) => (prev.length === 0 ? prev : []));
      }
      const shouldPreserveChain =
        feedback.preserveRefinementChain === true && undoSnapshotRef.current !== null;

      if (shouldPreserveChain && undoSnapshotRef.current !== null) {
        if (feedback.noteUndoSlot !== undefined) {
          undoSnapshotRef.current = {
            ...undoSnapshotRef.current,
            preNoteGraph: feedback.noteUndoSlot.preNoteGraph,
            undoneNoteText: feedback.noteUndoSlot.undoneNoteText,
          };
        } else if (feedback.clearNoteUndoSlot === true) {
          const {
            preNoteGraph: _unusedPreNote,
            undoneNoteText: _unusedNoteText,
            ...baseSnapshot
          } = undoSnapshotRef.current;
          undoSnapshotRef.current = baseSnapshot;
        }
      } else if (feedback.undoLabel !== null) {
        undoSnapshotRef.current = {
          previousGraph,
          label: feedback.undoLabel,
          ...(feedback.reopenEntityIdOnUndo !== undefined
            ? { reopenEntityIdOnUndo: feedback.reopenEntityIdOnUndo }
            : {}),
          ...(feedback.suppressRefinementBar === true ? { suppressRefinementBarOnUndo: true } : {}),
          ...(feedback.restoredTimelineDraftOnUndo !== undefined
            ? { restoredTimelineDraftOnUndo: feedback.restoredTimelineDraftOnUndo }
            : {}),
        };
      } else {
        undoSnapshotRef.current = null;
      }

      if (feedback.suppressRefinementBar !== true && feedback.refinement !== null) {
        const nextRefinement: RefinementState = {
          ...feedback.refinement,
          id: nextRefinementId(),
          canUndo: undoSnapshotRef.current !== null,
          undoLabel: undoSnapshotRef.current?.label ?? null,
        };
        refinementRef.current = nextRefinement;
        setRefinement(nextRefinement);
      } else {
        refinementRef.current = null;
        setRefinement(null);
        setIsRefinementNoteFocused(false);
        setRestoredRefinementNote(null);
      }

      void sweepOrphanedMedia();

      return { ok: true, output: mutated.value };
    },
    [loadFromAdapter, makeMutationContext, nextRefinementId, pruneForGraph, sweepOrphanedMedia],
  );

  const commitAtomicGraphChange = useCallback(
    <TOutput extends { readonly graph: CasaOpsGraph }>(
      mutate: (
        graph: CasaOpsGraph,
        ctx: MutationContext,
        currentToday: IsoDate,
      ) => Result<TOutput, DomainError>,
      buildFeedback: (output: TOutput, previousGraph: CasaOpsGraph) => AtomicCommitFeedback,
    ): Promise<AtomicCommitResult<TOutput>> =>
      commitGraphMutation(mutate, buildFeedback, { suppressDomainErrorNotice: true }),
    [commitGraphMutation],
  );

  // Navigation & Drawer wrappers
  const inspectEntity = useCallback(
    (entityId: EntityId, scrollTarget?: DrawerScrollTarget) => {
      setDrawerScrollTarget(scrollTarget ?? null);
      router.openInspect(entityId);
    },
    [router],
  );

  const pushInspectEntity = useCallback(
    (entityId: EntityId, scrollTarget?: DrawerScrollTarget) => {
      setDrawerScrollTarget(scrollTarget ?? null);
      router.pushInspect(entityId);
    },
    [router],
  );

  const popInspectEntity = useCallback(() => {
    setDrawerScrollTarget(null);
    router.popInspect();
  }, [router]);

  const closeInspectEntity = useCallback(() => {
    setDrawerScrollTarget(null);
    router.closeInspect();
  }, [router]);

  const clearDrawerScrollTarget = useCallback(() => {
    setDrawerScrollTarget(null);
  }, []);

  const startLinkOnMap = useCallback(
    (entityId: EntityId) => {
      setBlueprintPickEntityId(entityId);
      setDrawerScrollTarget(null);
      router.navigateToBlueprintMap({ closeInspect: true });
    },
    [router],
  );

  const clearLinkOnMap = useCallback(() => {
    setBlueprintPickEntityId(null);
  }, []);

  // Focus session state
  const updateFocusSession = useCallback(
    (updater: (prev: FocusUiSessionState) => FocusUiSessionState) => {
      setFocusSession((prev) => {
        const next = updater(prev);
        if (next !== prev) {
          saveFocusSessionState(next);
        }
        return next;
      });
    },
    [],
  );

  const updateExploreSession = useCallback(
    (updater: (prev: ExploreUiSessionState) => ExploreUiSessionState) => {
      setExploreSession((prev) => {
        const next = updater(prev);
        if (next !== prev) {
          saveExploreSessionState(next);
        }
        return next;
      });
    },
    [],
  );

  const filterFocusToSpace = useCallback(
    (spaceId: EntityId) => {
      updateFocusSession((prev) => ({
        ...prev,
        doNow: {
          ...clearDoNowFilters(prev.doNow),
          spaceIds: [spaceId],
        },
      }));
      router.navigateFocusSegment("do-now");
      if (!isDesktopRef.current) {
        closeInspectEntity();
      }
    },
    [closeInspectEntity, router, updateFocusSession],
  );

  // Modals & notices
  const dismissErrorNotice = useCallback(() => setErrorNotice(null), []);
  const dismissDemoBanner = useCallback(() => setIsDemoBannerDismissed(true), []);
  const openQuickSearch = useCallback((options?: QuickSearchOpenOptions) => {
    setQuickSearchOptions(options ?? {});
    setQuickSearchOpen(true);
  }, []);
  const closeQuickSearch = useCallback(() => setQuickSearchOpen(false), []);
  const openImportModal = useCallback(() => {
    setImportModalMode("full");
    setImportModalOpen(true);
  }, []);
  const openImportMediaOnlyModal = useCallback(() => {
    setImportModalMode("media_only");
    setImportModalOpen(true);
  }, []);
  const closeImportModal = useCallback(() => {
    setImportModalOpen(false);
    setImportModalMode("full");
  }, []);
  const openCapture = useCallback((context?: CaptureContext) => {
    setCaptureContext(context ?? {});
  }, []);
  const closeCapture = useCallback(() => setCaptureContext(null), []);
  const openDiscoveryExpansion = useCallback((taskId: EntityId) => {
    setDiscoveryExpansionTaskId(taskId);
  }, []);
  const closeDiscoveryExpansion = useCallback(() => setDiscoveryExpansionTaskId(null), []);
  const openBulkWireModal = useCallback((state?: BulkWireModalState) => {
    setBulkWireModal(state ?? {});
  }, []);
  const closeBulkWireModal = useCallback(() => setBulkWireModal(null), []);
  const openDeleteEntityModal = useCallback((entityId: EntityId) => {
    setDeleteEntityModalId(entityId);
  }, []);
  const closeDeleteEntityModal = useCallback(() => setDeleteEntityModalId(null), []);
  const openCreateModal = useCallback((state: CreateEntityModalState) => {
    setCreateModal(state);
  }, []);
  const closeCreateModal = useCallback(() => setCreateModal(null), []);
  const openSpecsPreview = useCallback((target: SpecsPreviewTarget) => {
    setSpecsPreviewTarget(target);
  }, []);
  const closeSpecsPreview = useCallback(() => setSpecsPreviewTarget(null), []);
  const clearRestoredTimelineDraft = useCallback(() => setRestoredTimelineDraft(null), []);
  const clearRestoredRefinementNote = useCallback(() => setRestoredRefinementNote(null), []);
  const dismissRefinement = useCallback(() => {
    refinementRef.current = null;
    undoSnapshotRef.current = null;
    setRefinement(null);
    setIsRefinementNoteFocused(false);
    setRestoredRefinementNote(null);
    void sweepOrphanedMedia();
  }, [sweepOrphanedMedia]);
  const closePendingDialog = useCallback(() => setPendingDialog(null), []);
  const copyText = useCallback((text: string) => copyTextRef.current(text), []);
  const getClock = useCallback((): IsoTimestamp => clockRef.current(), []);
  const getNextId = useCallback((): EntityId => idGeneratorRef.current(), []);

  // 1-Tap & Drawer Mutations
  const completeOrUnlock = useCallback(
    async (
      entityId: EntityId,
      options?: { readonly skipEmptyDeliverableConfirm?: boolean },
    ): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const entityType = getEntityType(currentGraph, entityId);
      if (entityType !== "task" && entityType !== "deliverable" && entityType !== "gate") {
        return false;
      }

      if (entityType === "deliverable" && options?.skipEmptyDeliverableConfirm !== true) {
        const currentDerived = deriveSafeGraphState(currentGraph, todayRef.current);
        const needsStep = currentDerived.queues.needs_next_action.some(
          (entry) => entry.entity_id === entityId && entry.reason === "no_delivery_step_yet",
        );
        if (needsStep) {
          setPendingDialog({ kind: "empty_deliverable_done", entityId });
          return false;
        }
      }

      setPendingDialog((prev) =>
        prev?.kind === "empty_deliverable_done" && prev.entityId === entityId ? null : prev,
      );

      const title = getEntityTitle(currentGraph, entityId) ?? entityId;
      const nextStatus: AnyNodeStatus = entityType === "gate" ? "unlocked" : "done";
      const baseSummary = entityType === "gate" ? `Unlocked ${title}` : `Completed ${title}`;
      const undoLabel = entityType === "gate" ? `Unlock ${title}` : `Complete ${title}`;

      const result = await commitGraphMutation(
        (g, ctx, currentToday) => transitionStatus(g, entityId, nextStatus, ctx, currentToday),
        (output) => {
          const { summary, promotions } = buildTransitionPromotions(output, entityId, baseSummary);
          return {
            undoLabel,
            refinement: {
              summary,
              targetEntityId: entityId,
              targetEntityType: entityType,
              showDatePresets: false,
              showNoteAction: false,
              promotions,
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const setTaskOrDeliverableInProgress = useCallback(
    async (entityId: EntityId, inProgress: boolean): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const entityType = getEntityType(currentGraph, entityId);
      if (entityType !== "task" && entityType !== "deliverable") {
        return false;
      }
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;
      const nextStatus: AnyNodeStatus = inProgress
        ? "in_progress"
        : entityType === "task"
          ? "todo"
          : "planned";
      const summary = inProgress
        ? `Started "${title}"`
        : entityType === "task"
          ? `Moved "${title}" back to To Do`
          : `Moved "${title}" back to Planned`;
      const undoLabel = inProgress
        ? `Start ${title}`
        : `Move ${title} back to ${entityType === "task" ? "To Do" : "Planned"}`;

      const result = await commitGraphMutation(
        (g, ctx, currentToday) => transitionStatus(g, entityId, nextStatus, ctx, currentToday),
        () => ({
          undoLabel,
          refinement: {
            summary,
            targetEntityId: entityId,
            targetEntityType: entityType,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const reopenEntity = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const entityType = getEntityType(currentGraph, entityId);
      if (entityType !== "task" && entityType !== "deliverable" && entityType !== "gate") {
        return false;
      }

      const title = getEntityTitle(currentGraph, entityId) ?? entityId;
      const nextStatus: AnyNodeStatus =
        entityType === "gate" ? "locked" : entityType === "deliverable" ? "planned" : "todo";

      const result = await commitGraphMutation(
        (g, ctx, currentToday) => transitionStatus(g, entityId, nextStatus, ctx, currentToday),
        (output) => {
          const autoTitles = output.auto_reopened_ids.map(
            (id) => getEntityTitle(output.graph, id) ?? id,
          );
          const summary =
            autoTitles.length > 0
              ? `Reopened ${title} (also reopened ${autoTitles.join(", ")})`
              : `Reopened ${title}`;
          return {
            undoLabel: `Reopen ${title}`,
            refinement: {
              summary,
              targetEntityId: entityId,
              targetEntityType: entityType,
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const handOffEntity = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const entityType = getEntityType(currentGraph, entityId);
      if (entityType !== "task" && entityType !== "gate") {
        return false;
      }
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;

      const result = await commitGraphMutation(
        (g, ctx) => flipBallInCourt(g, entityId, "external", ctx),
        () => ({
          undoLabel: `Hand off ${title}`,
          refinement: {
            summary: `Handed off ${title}`,
            targetEntityId: entityId,
            targetEntityType: entityType,
            showDatePresets: true,
            showNoteAction: true,
            noteActionLabel: `+ Note on "${title}"`,
            canUndoNote: false,
            flipUndoLabel: "Undo Flip",
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const takeTurnEntity = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const entityType = getEntityType(currentGraph, entityId);
      if (entityType !== "task" && entityType !== "gate") {
        return false;
      }
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;

      const result = await commitGraphMutation(
        (g, ctx) => {
          if (entityType === "gate") {
            const gate = g.gates[entityId];
            if (gate !== undefined && gate.ball_in_court === "none") {
              return flipBallInCourt(g, entityId, "me", ctx, {
                follow_up_date: gate.follow_up_date,
              });
            }
          }
          return flipBallInCourt(g, entityId, "me", ctx);
        },
        (output, previousGraph) => {
          const prevFollowUpDate =
            entityType === "gate"
              ? (previousGraph.gates[entityId]?.follow_up_date ?? null)
              : (previousGraph.tasks[entityId]?.follow_up_date ?? null);
          const nextFollowUpDate =
            entityType === "gate"
              ? (output.graph.gates[entityId]?.follow_up_date ?? null)
              : (output.graph.tasks[entityId]?.follow_up_date ?? null);
          const followUpCleared = prevFollowUpDate !== null && nextFollowUpDate === null;

          return {
            undoLabel: `Move ${title} to My Turn`,
            refinement: {
              summary: followUpCleared
                ? `Moved "${title}" to My Turn (check-in cleared)`
                : `Moved "${title}" to My Turn`,
              targetEntityId: entityId,
              targetEntityType: entityType,
              showDatePresets: false,
              showNoteAction: true,
              noteActionLabel: `+ Note on "${title}"`,
              canUndoNote: false,
              flipUndoLabel: "Undo Flip",
              promotions: [],
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const updateCheckInDates = useCallback(
    async (
      targets: readonly { readonly id: EntityId; readonly entityType: "task" | "gate" }[],
      followUpDate: IsoDate | null,
      options?: { readonly preserveRefinementChain?: boolean },
    ): Promise<boolean> => {
      const seen = new Set<EntityId>();
      const uniqueTargets = targets.filter((target) => {
        if (seen.has(target.id)) {
          return false;
        }
        seen.add(target.id);
        return true;
      });
      if (uniqueTargets.length === 0) {
        return false;
      }

      const preserveChain = options?.preserveRefinementChain === true;

      const result = await commitGraphMutation(
        (g, ctx) => {
          let nextGraph = g;
          for (const target of uniqueTargets) {
            const updated =
              target.entityType === "task"
                ? updateTask(nextGraph, target.id, { follow_up_date: followUpDate }, ctx)
                : updateGate(nextGraph, target.id, { follow_up_date: followUpDate }, ctx);
            if (!updated.ok) {
              return updated;
            }
            nextGraph = updated.value.graph;
          }
          return ok({ graph: nextGraph });
        },
        (output) => {
          const firstTarget = uniqueTargets[0];
          const firstTitle =
            firstTarget !== undefined
              ? (getEntityTitle(output.graph, firstTarget.id) ?? firstTarget.id)
              : "";
          const summary =
            uniqueTargets.length === 1
              ? followUpDate !== null
                ? `Check-in set to ${followUpDate} · ${firstTitle}`
                : `Cleared check-in · ${firstTitle}`
              : followUpDate !== null
                ? `Updated check-in to ${followUpDate} for ${uniqueTargets.length} items`
                : `Cleared check-in for ${uniqueTargets.length} items`;

          const activeRefinement = refinementRef.current;
          if (preserveChain && activeRefinement !== null) {
            return {
              undoLabel: undoSnapshotRef.current?.label ?? "Update check-in",
              preserveRefinementChain: true,
              clearNoteUndoSlot: true,
              refinement: {
                summary,
                targetEntityId: activeRefinement.targetEntityId,
                targetEntityType: activeRefinement.targetEntityType,
                showDatePresets: activeRefinement.showDatePresets,
                showNoteAction: activeRefinement.showNoteAction,
                ...(activeRefinement.noteActionLabel !== undefined
                  ? { noteActionLabel: activeRefinement.noteActionLabel }
                  : {}),
                canUndoNote: false,
                ...(activeRefinement.flipUndoLabel !== undefined
                  ? { flipUndoLabel: activeRefinement.flipUndoLabel }
                  : {}),
                promotions: activeRefinement.promotions,
              },
            };
          }

          return {
            undoLabel:
              uniqueTargets.length === 1 ? `Update check-in for ${firstTitle}` : "Update check-in",
            refinement: {
              summary,
              targetEntityId: uniqueTargets.length === 1 ? (firstTarget?.id ?? null) : null,
              targetEntityType:
                uniqueTargets.length === 1 ? (firstTarget?.entityType ?? null) : null,
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const addNoteToEntity = useCallback(
    async (
      entityId: EntityId,
      text: string,
      options?: { readonly source?: "timeline" | "refinement_bar" },
    ): Promise<boolean> => {
      const trimmed = text.trim();
      if (trimmed.length === 0) {
        return false;
      }

      const currentGraph = effectiveGraphRef.current;
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;
      const source = options?.source;
      const activeRefinement = refinementRef.current;
      const isRefinementBarChain =
        (source === "refinement_bar" && undoSnapshotRef.current !== null) ||
        (source === undefined &&
          activeRefinement !== null &&
          activeRefinement.targetEntityId === entityId &&
          undoSnapshotRef.current !== null);

      const result = await commitGraphMutation(
        (g, ctx) => addTimelineNote(g, entityId, trimmed, ctx),
        (_output, previousGraph) => {
          if (isRefinementBarChain) {
            return {
              undoLabel: undoSnapshotRef.current?.label ?? `Add note to ${title}`,
              preserveRefinementChain: true,
              noteUndoSlot: {
                preNoteGraph: previousGraph,
                undoneNoteText: trimmed,
              },
              refinement: {
                summary: `Note added to "${title}"`,
                targetEntityId: activeRefinement?.targetEntityId ?? entityId,
                targetEntityType: activeRefinement?.targetEntityType ?? null,
                showDatePresets: activeRefinement?.showDatePresets ?? false,
                showNoteAction: false,
                noteActionLabel: activeRefinement?.noteActionLabel ?? `+ Note on "${title}"`,
                canUndoNote: true,
                flipUndoLabel: activeRefinement?.flipUndoLabel ?? null,
                promotions: activeRefinement?.promotions ?? [],
              },
            };
          }

          return {
            undoLabel: `Add note to ${title}`,
            ...(source === "timeline"
              ? { restoredTimelineDraftOnUndo: { entityId, text: trimmed } }
              : {}),
            refinement: {
              summary: `Note added to "${title}"`,
              targetEntityId: entityId,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              canUndoNote: false,
              flipUndoLabel: null,
              promotions: [],
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const undoRefinementNote = useCallback(async (): Promise<boolean> => {
    const snapshot = undoSnapshotRef.current;
    if (snapshot === null || snapshot.preNoteGraph === undefined) {
      return false;
    }

    const preNoteGraph = snapshot.preNoteGraph;
    const restoredText = snapshot.undoneNoteText ?? "";
    const activeRefinement = refinementRef.current;

    const result = await commitGraphMutation(
      () => ok({ graph: preNoteGraph }),
      () => ({
        undoLabel: snapshot.label,
        preserveRefinementChain: true,
        clearNoteUndoSlot: true,
        refinement: {
          summary: "Note undone",
          targetEntityId: activeRefinement?.targetEntityId ?? null,
          targetEntityType: activeRefinement?.targetEntityType ?? null,
          showDatePresets: activeRefinement?.showDatePresets ?? false,
          showNoteAction: true,
          noteActionLabel: activeRefinement?.noteActionLabel ?? null,
          canUndoNote: false,
          flipUndoLabel: activeRefinement?.flipUndoLabel ?? null,
          promotions: activeRefinement?.promotions ?? [],
        },
      }),
    );

    if (result.ok) {
      restoredRefinementNoteSeqRef.current += 1;
      setRestoredRefinementNote({
        text: restoredText,
        seq: restoredRefinementNoteSeqRef.current,
      });
    }
    return result.ok;
  }, [commitGraphMutation]);

  const dismissCancellationReviewItem = useCallback(
    async (entityId: EntityId, canceledPrereqId: EntityId): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const matchingReviews = currentGraph.cancellation_reviews.filter(
        (review) =>
          review.dependent_id === entityId &&
          review.canceled_prerequisite_id === canceledPrereqId &&
          review.dismissed_at === null,
      );
      if (matchingReviews.length === 0) {
        return false;
      }

      const result = await commitGraphMutation(
        (g, ctx) => {
          let nextGraph = g;
          for (const review of matchingReviews) {
            const dismissed = dismissCancellationReview(nextGraph, review.id, ctx);
            if (!dismissed.ok) {
              return dismissed;
            }
            nextGraph = dismissed.value.graph;
          }
          return ok({ graph: nextGraph });
        },
        () => ({
          undoLabel: "Dismiss review",
          refinement: {
            summary: "Review dismissed",
            targetEntityId: entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const dismissAllCancellationReviews = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const activeReviews = currentGraph.cancellation_reviews.filter(
        (review) => review.dependent_id === entityId && review.dismissed_at === null,
      );
      if (activeReviews.length === 0) {
        return false;
      }

      const result = await commitGraphMutation(
        (g, ctx) => {
          let nextGraph = g;
          for (const review of activeReviews) {
            const dismissed = dismissCancellationReview(nextGraph, review.id, ctx);
            if (!dismissed.ok) {
              return dismissed;
            }
            nextGraph = dismissed.value.graph;
          }
          return ok({ graph: nextGraph });
        },
        () => ({
          undoLabel: "Dismiss reviews",
          refinement: {
            summary:
              activeReviews.length === 1
                ? "Review dismissed"
                : `Dismissed ${activeReviews.length} reviews`,
            targetEntityId: entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const resumeDeferredTargets = useCallback(
    async (targetIds: readonly EntityId[]): Promise<boolean> => {
      const uniqueIds = Array.from(new Set(targetIds));
      if (uniqueIds.length === 0) {
        return false;
      }

      const result = await commitGraphMutation(
        (g, ctx, currentToday) => {
          let nextGraph = g;
          for (const id of uniqueIds) {
            const entityType = getEntityType(nextGraph, id);
            if (entityType !== "task" && entityType !== "deliverable") {
              return err({
                code: "INVALID_STATUS_TRANSITION",
                message: `Cannot resume entity "${id}": only deferred tasks and deliverables can be resumed.`,
              });
            }
            const targetStatus: AnyNodeStatus = entityType === "task" ? "todo" : "planned";
            const transitioned = transitionStatus(nextGraph, id, targetStatus, ctx, currentToday);
            if (!transitioned.ok) {
              return transitioned;
            }
            nextGraph = transitioned.value.graph;
          }
          return ok({ graph: nextGraph });
        },
        (output) => {
          const firstId = uniqueIds[0];
          const firstTitle =
            firstId !== undefined ? (getEntityTitle(output.graph, firstId) ?? firstId) : "";
          const summary =
            uniqueIds.length === 1
              ? `Resumed ${firstTitle}`
              : `Resumed ${uniqueIds.length} deferred items`;
          return {
            undoLabel:
              uniqueIds.length === 1 ? `Resume ${firstTitle}` : `Resume ${uniqueIds.length} items`,
            refinement: {
              summary,
              targetEntityId: uniqueIds.length === 1 ? (firstId ?? null) : null,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const confirmDeferEntity = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      setPendingDialog((prev) =>
        prev?.kind === "defer" && prev.entityId === entityId ? null : prev,
      );
      const currentGraph = effectiveGraphRef.current;
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;
      const task = currentGraph.tasks[entityId];
      const hasCalendarDates =
        task !== undefined && (task.scheduled_date !== null || task.follow_up_date !== null);

      const result = await commitGraphMutation(
        (g, ctx, currentToday) => transitionStatus(g, entityId, "deferred", ctx, currentToday),
        () => ({
          undoLabel: `Defer ${title}`,
          refinement: {
            summary: hasCalendarDates
              ? `${title} — Deferred — hidden from Calendar and reminders until resumed.`
              : `Deferred ${title}`,
            targetEntityId: entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const requestDeferEntity = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      const impactRes = simulateDeferralImpact(
        effectiveGraphRef.current,
        entityId,
        todayRef.current,
      );
      if (!impactRes.ok) {
        setErrorNotice(formatDomainError(impactRes.error));
        return false;
      }
      if (!impactRes.value.has_active_impact) {
        return confirmDeferEntity(entityId);
      }
      setPendingDialog({ kind: "defer", entityId, impact: impactRes.value });
      return false;
    },
    [confirmDeferEntity],
  );

  const confirmCancelEntity = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      setPendingDialog((prev) =>
        prev?.kind === "cancel" && prev.entityId === entityId ? null : prev,
      );
      const currentGraph = effectiveGraphRef.current;
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;

      const result = await commitGraphMutation(
        (g, ctx, currentToday) => transitionStatus(g, entityId, "canceled", ctx, currentToday),
        (output) => {
          const { summary, promotions } = buildTransitionPromotions(
            output,
            entityId,
            `Canceled ${title}`,
          );
          return {
            undoLabel: `Cancel ${title}`,
            refinement: {
              summary,
              targetEntityId: entityId,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              promotions,
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const requestCancelEntity = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      const impactRes = simulateCancellationImpact(
        effectiveGraphRef.current,
        entityId,
        todayRef.current,
      );
      if (!impactRes.ok) {
        setErrorNotice(formatDomainError(impactRes.error));
        return false;
      }
      const totalDirectDependents =
        impactRes.value.direct_dependents_becoming_unblocked_ids.length +
        impactRes.value.direct_dependents_remaining_blocked_ids.length +
        impactRes.value.deferred_direct_dependent_ids.length;
      if (totalDirectDependents === 0) {
        return confirmCancelEntity(entityId);
      }
      setPendingDialog({ kind: "cancel", entityId, impact: impactRes.value });
      return false;
    },
    [confirmCancelEntity],
  );

  const setEntityBallInCourt = useCallback(
    async (
      entityId: EntityId,
      owner: GateBallInCourt,
      options?: {
        readonly preserveFollowUpDate?: boolean;
        readonly preserveRefinementChain?: boolean;
      },
    ): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const entityType = getEntityType(currentGraph, entityId);
      if (entityType !== "task" && entityType !== "gate") {
        return false;
      }
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;
      const ownerLabel = BALL_IN_COURT_LABELS[owner];
      const preserveChain = options?.preserveRefinementChain === true;

      const result = await commitGraphMutation(
        (g, ctx) => {
          const currentFollowUpDate =
            entityType === "gate"
              ? (g.gates[entityId]?.follow_up_date ?? null)
              : (g.tasks[entityId]?.follow_up_date ?? null);
          const prevOwner =
            entityType === "gate"
              ? (g.gates[entityId]?.ball_in_court ?? null)
              : (g.tasks[entityId]?.ball_in_court ?? null);
          const isGateMeNone =
            entityType === "gate" &&
            ((prevOwner === "me" && owner === "none") || (prevOwner === "none" && owner === "me"));

          if (isGateMeNone || options?.preserveFollowUpDate === true) {
            return flipBallInCourt(g, entityId, owner, ctx, {
              follow_up_date: currentFollowUpDate,
            });
          }
          return flipBallInCourt(g, entityId, owner, ctx);
        },
        (output, previousGraph) => {
          const prevFollowUpDate =
            entityType === "gate"
              ? (previousGraph.gates[entityId]?.follow_up_date ?? null)
              : (previousGraph.tasks[entityId]?.follow_up_date ?? null);
          const nextFollowUpDate =
            entityType === "gate"
              ? (output.graph.gates[entityId]?.follow_up_date ?? null)
              : (output.graph.tasks[entityId]?.follow_up_date ?? null);
          const followUpCleared = prevFollowUpDate !== null && nextFollowUpDate === null;
          const summary = followUpCleared
            ? `Moved "${title}" to ${ownerLabel} (check-in cleared)`
            : `Moved "${title}" to ${ownerLabel}`;

          return {
            undoLabel:
              preserveChain && undoSnapshotRef.current !== null
                ? undoSnapshotRef.current.label
                : `Set ${title} to ${ownerLabel}`,
            ...(preserveChain ? { preserveRefinementChain: true, clearNoteUndoSlot: true } : {}),
            refinement: {
              summary,
              targetEntityId: entityId,
              targetEntityType: entityType,
              showDatePresets: owner === "external",
              showNoteAction: true,
              noteActionLabel: `+ Note on "${title}"`,
              canUndoNote: false,
              flipUndoLabel: "Undo Flip",
              promotions: [],
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const updateGateUnlockDate = useCallback(
    async (gateId: EntityId, unlockDate: IsoDate | null): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const gate = currentGraph.gates[gateId];
      if (gate === undefined) {
        return false;
      }
      const title = gate.title;

      const result = await commitGraphMutation(
        (g, ctx) => updateGate(g, gateId, { unlock_date: unlockDate }, ctx),
        (output) => {
          const updatedGate = output.graph.gates[gateId];
          const currentTurn = updatedGate?.ball_in_court ?? gate.ball_in_court;
          const currentToday = todayRef.current;

          if (unlockDate !== null && unlockDate > currentToday && currentTurn !== "none") {
            return {
              undoLabel: `Update unlock date for ${title}`,
              refinement: {
                summary: `Updated unlock date for "${title}"`,
                targetEntityId: gateId,
                targetEntityType: "gate",
                showDatePresets: false,
                showNoteAction: false,
                promotions: [
                  {
                    kind: "set_gate_turn",
                    entityId: gateId,
                    gateTurn: "none",
                    label: "Switch to Passive / Date-Driven",
                  },
                ],
              },
            };
          }

          if (unlockDate === null && currentTurn === "none") {
            return {
              undoLabel: `Update unlock date for ${title}`,
              refinement: {
                summary: "Unlock date cleared — gate is now in Passive Watch",
                targetEntityId: gateId,
                targetEntityType: "gate",
                showDatePresets: false,
                showNoteAction: false,
                promotions: [
                  {
                    kind: "set_gate_turn",
                    entityId: gateId,
                    gateTurn: "me",
                    label: "Switch to My Turn",
                  },
                ],
              },
            };
          }

          return {
            undoLabel: `Update unlock date for ${title}`,
            refinement: {
              summary:
                unlockDate !== null
                  ? `Updated unlock date for "${title}"`
                  : `Cleared unlock date for "${title}"`,
              targetEntityId: gateId,
              targetEntityType: "gate",
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const switchDiscoveryFulfillsToPrerequisite = useCallback(
    async (
      discoveryTaskId: EntityId,
      deliverableId: EntityId,
      options?: { readonly suppressRefinementBar?: boolean },
    ): Promise<AtomicCommitResult<{ readonly graph: CasaOpsGraph }>> =>
      commitAtomicGraphChange(
        (g) => {
          const removed = removeFulfills(g, discoveryTaskId, deliverableId);
          if (!removed.ok) {
            return removed;
          }
          const added = addDependency(removed.value.graph, deliverableId, discoveryTaskId);
          if (!added.ok) {
            return added;
          }
          return ok({ graph: added.value.graph });
        },
        (_output, previousGraph) => {
          const discoveryTitle = getEntityTitle(previousGraph, discoveryTaskId) ?? discoveryTaskId;
          const deliverableTitle = getEntityTitle(previousGraph, deliverableId) ?? deliverableId;
          const suppressBar = options?.suppressRefinementBar === true;
          return {
            undoLabel: `Switch "${discoveryTitle}" to prerequisite for "${deliverableTitle}"`,
            ...(suppressBar ? { suppressRefinementBar: true } : {}),
            refinement: suppressBar
              ? null
              : {
                  summary: `Switched "${discoveryTitle}" to prerequisite for "${deliverableTitle}"`,
                  targetEntityId: discoveryTaskId,
                  targetEntityType: "task",
                  showDatePresets: false,
                  showNoteAction: false,
                  promotions: [],
                },
          };
        },
      ),
    [commitAtomicGraphChange],
  );

  const unlinkDiscoveryFulfills = useCallback(
    async (
      discoveryTaskId: EntityId,
      deliverableId: EntityId,
      options?: { readonly suppressRefinementBar?: boolean },
    ): Promise<AtomicCommitResult<{ readonly graph: CasaOpsGraph }>> =>
      commitAtomicGraphChange(
        (g) => {
          const removed = removeFulfills(g, discoveryTaskId, deliverableId);
          if (!removed.ok) {
            return removed;
          }
          return ok({ graph: removed.value.graph });
        },
        (_output, previousGraph) => {
          const discoveryTitle = getEntityTitle(previousGraph, discoveryTaskId) ?? discoveryTaskId;
          const deliverableTitle = getEntityTitle(previousGraph, deliverableId) ?? deliverableId;
          const suppressBar = options?.suppressRefinementBar === true;
          return {
            undoLabel: `Unlink "${discoveryTitle}" from "${deliverableTitle}"`,
            ...(suppressBar ? { suppressRefinementBar: true } : {}),
            refinement: suppressBar
              ? null
              : {
                  summary: `Unlinked "${discoveryTitle}" from "${deliverableTitle}"`,
                  targetEntityId: discoveryTaskId,
                  targetEntityType: "task",
                  showDatePresets: false,
                  showNoteAction: false,
                  promotions: [],
                },
          };
        },
      ),
    [commitAtomicGraphChange],
  );

  const setEntityParent = useCallback(
    async (childId: EntityId, parentId: EntityId | null): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const title = getEntityTitle(currentGraph, childId) ?? childId;
      const parentTitle =
        parentId !== null ? (getEntityTitle(currentGraph, parentId) ?? parentId) : null;

      const result = await commitGraphMutation(
        (g, ctx) => setParent(g, childId, parentId, ctx),
        () => ({
          undoLabel: `Move ${title}`,
          refinement: {
            summary:
              parentTitle !== null
                ? `Moved ${title} under ${parentTitle}`
                : `Moved ${title} to top level`,
            targetEntityId: childId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const linkContactToEntity = useCallback(
    async (
      entityId: EntityId,
      contactId: EntityId,
      role?: BundleContactRole | null,
    ): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const contactName = currentGraph.contacts[contactId]?.name ?? contactId;
      const resolvedRole: BundleContactRole | null =
        role !== undefined
          ? role
          : getEntityType(currentGraph, entityId) === "bundle"
            ? "candidate"
            : null;
      const result = await commitGraphMutation(
        (g) => addHasContact(g, entityId, contactId, resolvedRole),
        () => ({
          undoLabel: `Link ${contactName}`,
          refinement: {
            summary: `Linked ${contactName}`,
            targetEntityId: entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const unlinkContactFromEntity = useCallback(
    async (entityId: EntityId, contactId: EntityId): Promise<boolean> => {
      const contactName = effectiveGraphRef.current.contacts[contactId]?.name ?? contactId;
      const result = await commitGraphMutation(
        (g) => removeHasContact(g, entityId, contactId),
        () => ({
          undoLabel: `Unlink ${contactName}`,
          refinement: {
            summary: `Unlinked ${contactName}`,
            targetEntityId: entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const updateBundleVendorRole = useCallback(
    async (bundleId: EntityId, contactId: EntityId, role: BundleContactRole): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const contactName = currentGraph.contacts[contactId]?.name ?? contactId;
      const roleLabel = BUNDLE_CONTACT_ROLE_LABELS[role];
      const hadSelectedBefore = currentGraph.edges.has_contact.some(
        (edge) => edge.entity_id === bundleId && edge.role === "selected",
      );
      const otherCandidateIds = currentGraph.edges.has_contact
        .filter(
          (edge) =>
            edge.entity_id === bundleId &&
            edge.contact_id !== contactId &&
            (edge.role === "candidate" || edge.role === null),
        )
        .map((edge) => edge.contact_id);

      const result = await commitGraphMutation(
        (g) => updateBundleContactRole(g, bundleId, contactId, role),
        () => {
          const promotions: RefinementPromotionAction[] =
            role === "selected" && !hadSelectedBefore && otherCandidateIds.length > 0
              ? [
                  {
                    label: `Mark other ${otherCandidateIds.length} candidate(s) as Rejected`,
                    kind: "reject_other_candidates",
                    bundleId,
                    candidateContactIds: otherCandidateIds,
                  },
                ]
              : [];

          return {
            undoLabel: `Mark ${contactName} as ${roleLabel}`,
            refinement: {
              summary: `Marked ${contactName} as ${roleLabel}`,
              targetEntityId: bundleId,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              promotions,
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const rejectOtherBundleCandidates = useCallback(
    async (bundleId: EntityId, candidateContactIds: readonly EntityId[]): Promise<boolean> => {
      const uniqueIds = Array.from(new Set(candidateContactIds));
      if (uniqueIds.length === 0) {
        return false;
      }

      const result = await commitGraphMutation(
        (g) => {
          let nextGraph = g;
          for (const contactId of uniqueIds) {
            const updated = updateBundleContactRole(nextGraph, bundleId, contactId, "rejected");
            if (!updated.ok) {
              return updated;
            }
            nextGraph = updated.value.graph;
          }
          return ok({ graph: nextGraph });
        },
        () => ({
          undoLabel: "Reject other candidates",
          refinement: {
            summary: `Marked ${uniqueIds.length} candidate(s) as Rejected`,
            targetEntityId: bundleId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const updateEntityTitle = useCallback(
    async (entityId: EntityId, nextTitle: string): Promise<boolean> => {
      const trimmed = nextTitle.trim();
      if (trimmed.length === 0) {
        setErrorNotice("Title cannot be empty.");
        return false;
      }

      const entityType = getEntityType(effectiveGraphRef.current, entityId);
      if (entityType === null) {
        return false;
      }

      const result = await commitGraphMutation(
        (g, ctx): Result<{ readonly graph: CasaOpsGraph }, DomainError> => {
          switch (entityType) {
            case "task":
              return updateTask(g, entityId, { title: trimmed }, ctx);
            case "deliverable":
              return updateDeliverable(g, entityId, { title: trimmed }, ctx);
            case "gate":
              return updateGate(g, entityId, { title: trimmed }, ctx);
            case "space":
              return updateSpace(g, entityId, { title: trimmed }, ctx);
            case "bundle":
              return updateBundle(g, entityId, { title: trimmed }, ctx);
            case "contact":
              return updateContact(g, entityId, { name: trimmed }, ctx);
            case "fixture":
              return updateFixture(g, entityId, { title: trimmed }, ctx);
          }
        },
        () => ({
          undoLabel: "Update title",
          refinement: {
            summary: "Updated title",
            targetEntityId: entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const updateSpaceFields = useCallback(
    async (spaceId: EntityId, patch: UpdateSpacePatch): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, spaceId) ?? spaceId;
      const result = await commitGraphMutation(
        (g, ctx) => updateSpace(g, spaceId, patch, ctx),
        () => ({
          undoLabel: `Update ${title}`,
          refinement: {
            summary: `Updated ${title}`,
            targetEntityId: spaceId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const updateGateFields = useCallback(
    async (gateId: EntityId, patch: UpdateGatePatch): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, gateId) ?? gateId;
      const result = await commitGraphMutation(
        (g, ctx) => updateGate(g, gateId, patch, ctx),
        () => ({
          undoLabel: `Update ${title}`,
          refinement: {
            summary: `Updated ${title}`,
            targetEntityId: gateId,
            targetEntityType: "gate",
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const updateDeliverableFields = useCallback(
    async (deliverableId: EntityId, patch: UpdateDeliverablePatch): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, deliverableId) ?? deliverableId;
      const result = await commitGraphMutation(
        (g, ctx) => updateDeliverable(g, deliverableId, patch, ctx),
        () => ({
          undoLabel: `Update ${title}`,
          refinement: {
            summary: `Updated ${title}`,
            targetEntityId: deliverableId,
            targetEntityType: "deliverable",
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const updateTaskFields = useCallback(
    async (taskId: EntityId, patch: UpdateTaskPatch): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, taskId) ?? taskId;
      const result = await commitGraphMutation(
        (g, ctx) => updateTask(g, taskId, patch, ctx),
        () => ({
          undoLabel: `Update ${title}`,
          refinement: {
            summary: `Updated ${title}`,
            targetEntityId: taskId,
            targetEntityType: "task",
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const updateBundleFields = useCallback(
    async (bundleId: EntityId, patch: UpdateBundlePatch): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, bundleId) ?? bundleId;
      const result = await commitGraphMutation(
        (g, ctx) => updateBundle(g, bundleId, patch, ctx),
        () => ({
          undoLabel: `Update ${title}`,
          refinement: {
            summary: `Updated ${title}`,
            targetEntityId: bundleId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const updateContactFields = useCallback(
    async (contactId: EntityId, patch: UpdateContactPatch): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, contactId) ?? contactId;
      const result = await commitGraphMutation(
        (g, ctx) => updateContact(g, contactId, patch, ctx),
        () => ({
          undoLabel: `Update ${title}`,
          refinement: {
            summary: `Updated ${title}`,
            targetEntityId: contactId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const addDependencyEdge = useCallback(
    async (fromId: EntityId, toId: EntityId): Promise<boolean> => {
      const result = await commitGraphMutation(
        (g) => addDependency(g, fromId, toId),
        () => ({
          undoLabel: "Add blocker link",
          refinement: {
            summary: "Added blocker link",
            targetEntityId: fromId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const removeDependencyEdge = useCallback(
    async (fromId: EntityId, toId: EntityId): Promise<boolean> => {
      const result = await commitGraphMutation(
        (g) => removeDependency(g, fromId, toId),
        () => ({
          undoLabel: "Remove blocker link",
          refinement: {
            summary: "Removed blocker link",
            targetEntityId: fromId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const addFulfillsEdge = useCallback(
    async (taskId: EntityId, deliverableId: EntityId): Promise<boolean> => {
      const result = await commitGraphMutation(
        (g) => addFulfills(g, taskId, deliverableId),
        () => ({
          undoLabel: "Link delivery step",
          refinement: {
            summary: "Linked delivery step",
            targetEntityId: deliverableId,
            targetEntityType: "deliverable",
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const removeFulfillsEdge = useCallback(
    async (taskId: EntityId, deliverableId: EntityId): Promise<boolean> => {
      const result = await commitGraphMutation(
        (g) => removeFulfills(g, taskId, deliverableId),
        () => ({
          undoLabel: "Unlink delivery step",
          refinement: {
            summary: "Unlinked delivery step",
            targetEntityId: deliverableId,
            targetEntityType: "deliverable",
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const addAdvancesEdge = useCallback(
    async (taskId: EntityId, gateId: EntityId): Promise<boolean> => {
      const result = await commitGraphMutation(
        (g) => addAdvances(g, taskId, gateId),
        () => ({
          undoLabel: "Link advancing action",
          refinement: {
            summary: "Linked advancing action",
            targetEntityId: gateId,
            targetEntityType: "gate",
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const removeAdvancesEdge = useCallback(
    async (taskId: EntityId, gateId: EntityId): Promise<boolean> => {
      const result = await commitGraphMutation(
        (g) => removeAdvances(g, taskId, gateId),
        () => ({
          undoLabel: "Unlink advancing action",
          refinement: {
            summary: "Unlinked advancing action",
            targetEntityId: gateId,
            targetEntityType: "gate",
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const addInSpaceEdge = useCallback(
    async (entityId: EntityId, spaceId: EntityId): Promise<boolean> => {
      const spaceTitle = getEntityTitle(effectiveGraphRef.current, spaceId) ?? spaceId;
      const result = await commitGraphMutation(
        (g) => addInSpace(g, entityId, spaceId),
        () => ({
          undoLabel: `Add to ${spaceTitle}`,
          refinement: {
            summary: `Added to ${spaceTitle}`,
            targetEntityId: entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const removeInSpaceEdge = useCallback(
    async (entityId: EntityId, spaceId: EntityId): Promise<boolean> => {
      const spaceTitle = getEntityTitle(effectiveGraphRef.current, spaceId) ?? spaceId;
      const result = await commitGraphMutation(
        (g) => removeInSpace(g, entityId, spaceId),
        () => ({
          undoLabel: `Remove from ${spaceTitle}`,
          refinement: {
            summary: `Removed from ${spaceTitle}`,
            targetEntityId: entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const addInBundleEdge = useCallback(
    async (entityId: EntityId, bundleId: EntityId): Promise<boolean> => {
      const bundleTitle = getEntityTitle(effectiveGraphRef.current, bundleId) ?? bundleId;
      const result = await commitGraphMutation(
        (g) => addInBundle(g, entityId, bundleId),
        () => ({
          undoLabel: `Add to ${bundleTitle}`,
          refinement: {
            summary: `Added to ${bundleTitle}`,
            targetEntityId: entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const removeInBundleEdge = useCallback(
    async (entityId: EntityId, bundleId: EntityId): Promise<boolean> => {
      const bundleTitle = getEntityTitle(effectiveGraphRef.current, bundleId) ?? bundleId;
      const result = await commitGraphMutation(
        (g) => removeInBundle(g, entityId, bundleId),
        () => ({
          undoLabel: `Remove from ${bundleTitle}`,
          refinement: {
            summary: `Removed from ${bundleTitle}`,
            targetEntityId: entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const addRelationshipEdges = useCallback(
    async (
      edges: readonly BatchRelationshipEdge[],
      feedback: {
        readonly summary: string;
        readonly undoLabel: string;
        readonly targetEntityId: EntityId | null;
        readonly targetEntityType?: "task" | "gate" | "deliverable" | null;
      },
    ): Promise<boolean> => {
      if (edges.length === 0) {
        return true;
      }
      const result = await commitGraphMutation(
        (g) => applyRelationshipEdgeBatch(g, edges),
        () => ({
          undoLabel: feedback.undoLabel,
          refinement: {
            summary: feedback.summary,
            targetEntityId: feedback.targetEntityId,
            targetEntityType: feedback.targetEntityType ?? null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const addSpaceSpec = useCallback(
    async (
      spaceId: EntityId,
      input: {
        readonly kind: "note" | "link";
        readonly label: string;
        readonly value: string;
      },
    ): Promise<boolean> => {
      const result = await commitGraphMutation(
        (g, ctx) =>
          addReferenceSpec(
            g,
            {
              entity_id: spaceId,
              kind: input.kind,
              label: input.label,
              value: input.value,
            },
            ctx,
          ),
        () => ({
          undoLabel: `Add spec ${input.label.trim()}`,
          refinement: {
            summary: `Added spec ${input.label.trim()}`,
            targetEntityId: spaceId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const updateSpaceSpec = useCallback(
    async (specId: EntityId, patch: UpdateReferenceSpecPatch): Promise<boolean> => {
      const existing = effectiveGraphRef.current.reference_specs.find((s) => s.id === specId);
      const label = patch.label?.trim() || existing?.label || "spec";
      const result = await commitGraphMutation(
        (g, ctx) => updateReferenceSpec(g, specId, patch, ctx),
        () => ({
          undoLabel: `Update ${label}`,
          refinement: {
            summary: `Updated ${label}`,
            targetEntityId: existing?.entity_id ?? null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const removeSpaceSpec = useCallback(
    async (specId: EntityId): Promise<boolean> => {
      const existing = effectiveGraphRef.current.reference_specs.find((s) => s.id === specId);
      const label = existing?.label ?? "spec";
      const result = await commitGraphMutation(
        (g) => removeReferenceSpec(g, specId),
        () => ({
          undoLabel: `Delete ${label}`,
          refinement: {
            summary: `Deleted ${label}`,
            targetEntityId: existing?.entity_id ?? null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const commitBulkWireGateToBundle = useCallback(
    async (
      gateId: EntityId,
      bundleId: EntityId,
      targetIds: readonly EntityId[],
    ): Promise<
      | { readonly ok: true; readonly output: BulkWireGateToBundleOutput }
      | { readonly ok: false; readonly message: string }
    > => {
      const currentGraph = effectiveGraphRef.current;
      const gateTitle = getEntityTitle(currentGraph, gateId) ?? gateId;
      const bundleTitle = getEntityTitle(currentGraph, bundleId) ?? bundleId;
      let domainErrorMessage: string | null = null;

      const result = await commitGraphMutation(
        (g, ctx) => {
          const wired = bulkWireGateToBundle(g, gateId, bundleId, targetIds, ctx);
          if (!wired.ok) {
            domainErrorMessage = formatDomainError(wired.error);
          }
          return wired;
        },
        (output) => ({
          undoLabel: `Link ${gateTitle} to ${bundleTitle}`,
          refinement: {
            summary: `Linked ${gateTitle} to ${output.wired_ids.length} item(s) in ${bundleTitle}`,
            targetEntityId: bundleId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );

      if (!result.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not link gate to bundle." };
      }
      return { ok: true, output: result.output };
    },
    [commitGraphMutation],
  );

  const deleteEntityWithPolicy = useCallback(
    async (
      entityId: EntityId,
      policy: DeleteChildrenPolicy,
      spaceOptions?: Omit<DeleteEntityOptions, "children_policy">,
    ): Promise<
      | { readonly ok: true; readonly deletedIds: readonly EntityId[] }
      | { readonly ok: false; readonly message: string }
    > => {
      const currentGraph = effectiveGraphRef.current;
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;
      const prevStack = drawerStackRef.current;
      const prevInspect = routeInspectIdRef.current;
      const hadInspectBefore = prevStack.length > 0 || prevInspect !== null;
      let domainErrorMessage: string | null = null;

      const result = await commitGraphMutation(
        (g, ctx) => {
          const deleted = deleteEntity(g, entityId, ctx, {
            children_policy: policy,
            ...(spaceOptions ?? {}),
          });
          if (!deleted.ok) {
            domainErrorMessage = formatDomainError(deleted.error);
          }
          return deleted;
        },
        (output) => {
          const deletedSet = new Set(output.deleted_ids);
          const remainingStack = prevStack.filter((id) => !deletedSet.has(id));
          const closedDrawer =
            hadInspectBefore &&
            remainingStack.length === 0 &&
            (prevInspect === null || deletedSet.has(prevInspect));

          const nestedCount = Math.max(0, output.deleted_ids.length - 1);
          const summary =
            nestedCount > 0
              ? `Deleted ${title} and ${nestedCount} nested ${nestedCount === 1 ? "item" : "items"}`
              : `Deleted ${title}`;

          return {
            undoLabel: `Delete ${title}`,
            ...(closedDrawer ? { reopenEntityIdOnUndo: entityId } : {}),
            localDeletedIds: output.deleted_ids,
            refinement: {
              summary,
              targetEntityId: null,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );

      if (!result.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not delete item." };
      }
      setDeleteEntityModalId((prev) => (prev === entityId ? null : prev));
      return { ok: true, deletedIds: result.output.deleted_ids };
    },
    [commitGraphMutation],
  );

  // Fixture, TARGETS, and Blueprint Map mutations
  const updateFixtureFields = useCallback(
    async (fixtureId: EntityId, patch: UpdateFixturePatch): Promise<boolean> => {
      const title =
        getOwnRecordValue(effectiveGraphRef.current.fixtures, fixtureId)?.title ?? fixtureId;
      const result = await commitGraphMutation(
        (g, ctx) => updateFixture(g, fixtureId, patch, ctx),
        () => ({
          undoLabel: `Update ${title}`,
          refinement: {
            summary: `Updated ${title}`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const addTargetsEdge = useCallback(
    async (deliverableId: EntityId, fixtureId: EntityId): Promise<boolean> => {
      const delivTitle = getEntityTitle(effectiveGraphRef.current, deliverableId) ?? deliverableId;
      const fixtureTitle =
        getOwnRecordValue(effectiveGraphRef.current.fixtures, fixtureId)?.title ?? fixtureId;
      const result = await commitGraphMutation(
        (g) => addTargets(g, deliverableId, fixtureId),
        () => ({
          undoLabel: `Link ${fixtureTitle}`,
          refinement: {
            summary: `Linked ${delivTitle} to ${fixtureTitle}`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const removeTargetsEdge = useCallback(
    async (deliverableId: EntityId, fixtureId: EntityId): Promise<boolean> => {
      const fixtureTitle =
        getOwnRecordValue(effectiveGraphRef.current.fixtures, fixtureId)?.title ?? fixtureId;
      const result = await commitGraphMutation(
        (g) => removeTargets(g, deliverableId, fixtureId),
        () => ({
          undoLabel: `Unlink from ${fixtureTitle}`,
          refinement: {
            summary: `Unlinked from ${fixtureTitle}`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const putBlueprintMedia = useCallback(
    async (ref: Pick<MediaRef, "id" | "sha256" | "mime">, blob: Blob): Promise<boolean> => {
      const putRes = await mediaStoreRef.current.put(ref, blob);
      if (!putRes.ok) {
        setErrorNotice(putRes.error.message);
        return false;
      }
      bumpMediaRevision();
      return true;
    },
    [bumpMediaRevision],
  );

  const addBlueprintFloor = useCallback(
    async (input: {
      readonly loadedImage: LoadedPlanImage;
      readonly label: string;
      readonly order: number;
      readonly umbrellaSpace: UmbrellaSpaceChoice;
      readonly importPlan: PlannedBlueprintImport | null;
    }): Promise<
      | { readonly ok: true; readonly floorId: EntityId }
      | { readonly ok: false; readonly message: string }
    > => {
      const pendingId = input.loadedImage.media.id;
      pendingMediaPutIdsRef.current.add(pendingId);
      try {
        const putRes = await mediaStoreRef.current.put(
          {
            id: pendingId,
            sha256: input.loadedImage.media.sha256,
            mime: input.loadedImage.media.mime,
          },
          input.loadedImage.blob,
        );
        if (!putRes.ok) {
          setErrorNotice(putRes.error.message);
          return { ok: false, message: putRes.error.message };
        }
        bumpMediaRevision();

        let domainErrorMessage: string | null = null;
        const result = await commitGraphMutation(
          (g, ctx) => {
            if (input.importPlan !== null) {
              const committed = commitBlueprintImport(g, input.importPlan, ctx);
              if (!committed.ok) {
                domainErrorMessage = formatDomainError(committed.error);
                return committed;
              }
              const firstFloorId = committed.value.created_floor_ids[0];
              if (firstFloorId === undefined) {
                return err({ code: "INVALID_FIELD", message: "No floor plan was created." });
              }
              return ok({ graph: committed.value.graph, floorId: firstFloorId });
            }

            let nextGraph = g;
            let spaceId: EntityId | undefined;
            if (input.umbrellaSpace.mode === "create_space") {
              const spRes = createSpace(nextGraph, { title: input.umbrellaSpace.title }, ctx);
              if (!spRes.ok) {
                domainErrorMessage = formatDomainError(spRes.error);
                return spRes;
              }
              nextGraph = spRes.value.graph;
              spaceId = spRes.value.entity.id;
            } else if (input.umbrellaSpace.mode === "bind_existing") {
              spaceId = input.umbrellaSpace.space_id;
            }

            const floorRes = addFloorPlan(
              nextGraph,
              {
                label: input.label,
                order: input.order,
                ...(spaceId !== undefined ? { space_id: spaceId } : {}),
                media: input.loadedImage.media,
              },
              ctx,
            );
            if (!floorRes.ok) {
              domainErrorMessage = formatDomainError(floorRes.error);
              return floorRes;
            }
            return ok({ graph: floorRes.value.graph, floorId: floorRes.value.floor_plan.id });
          },
          () => ({
            undoLabel: `Add floor ${input.label}`,
            refinement: {
              summary: `Added floor "${input.label}"`,
              targetEntityId: null,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          }),
        );

        if (!result.ok) {
          return { ok: false, message: domainErrorMessage ?? "Could not add floor plan." };
        }
        return { ok: true, floorId: result.output.floorId };
      } finally {
        pendingMediaPutIdsRef.current.delete(pendingId);
      }
    },
    [bumpMediaRevision, commitGraphMutation],
  );

  const replaceBlueprintFloorMedia = useCallback(
    async (
      floorId: EntityId,
      loadedImage: LoadedPlanImage,
      isSameHash: boolean,
    ): Promise<
      | { readonly ok: true; readonly flaggedCount: number; readonly isSameHash: boolean }
      | { readonly ok: false; readonly message: string }
    > => {
      const existingFloor = effectiveGraphRef.current.floor_plans.find((f) => f.id === floorId);
      if (existingFloor === undefined) {
        return { ok: false, message: "Floor plan not found." };
      }

      if (isSameHash || existingFloor.media.sha256 === loadedImage.media.sha256) {
        // Spec §5.4: Same image re-uploaded -> storage-only operation, zero graph mutation
        const putRes = await mediaStoreRef.current.put(
          {
            id: existingFloor.media.id,
            sha256: existingFloor.media.sha256,
            mime: existingFloor.media.mime,
          },
          loadedImage.blob,
        );
        if (!putRes.ok) {
          setErrorNotice(putRes.error.message);
          return { ok: false, message: putRes.error.message };
        }
        bumpMediaRevision();
        const notice: RefinementState = {
          id: nextRefinementId(),
          summary: `Restored plan image for "${existingFloor.label}"`,
          targetEntityId: null,
          targetEntityType: null,
          showDatePresets: false,
          showNoteAction: false,
          canUndo: false,
          undoLabel: null,
          promotions: [],
        };
        refinementRef.current = notice;
        setRefinement(notice);
        return { ok: true, flaggedCount: 0, isSameHash: true };
      }

      const pendingId = loadedImage.media.id;
      pendingMediaPutIdsRef.current.add(pendingId);
      try {
        const putRes = await mediaStoreRef.current.put(
          {
            id: pendingId,
            sha256: loadedImage.media.sha256,
            mime: loadedImage.media.mime,
          },
          loadedImage.blob,
        );
        if (!putRes.ok) {
          setErrorNotice(putRes.error.message);
          return { ok: false, message: putRes.error.message };
        }
        bumpMediaRevision();

        let domainErrorMessage: string | null = null;
        const result = await commitGraphMutation(
          (g, ctx) => {
            const res = replaceFloorPlanMedia(g, floorId, loadedImage.media, ctx);
            if (!res.ok) {
              domainErrorMessage = formatDomainError(res.error);
            }
            return res;
          },
          (output) => ({
            undoLabel: `Replace ${existingFloor.label} plan`,
            refinement: {
              summary:
                output.flagged_region_count > 0
                  ? `Replaced plan for "${existingFloor.label}" — ${output.flagged_region_count} ${output.flagged_region_count === 1 ? "region needs" : "regions need"} review`
                  : `Replaced plan image for "${existingFloor.label}"`,
              targetEntityId: null,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          }),
        );

        if (!result.ok) {
          return { ok: false, message: domainErrorMessage ?? "Could not replace plan image." };
        }
        return {
          ok: true,
          flaggedCount: result.output.flagged_region_count,
          isSameHash: false,
        };
      } finally {
        pendingMediaPutIdsRef.current.delete(pendingId);
      }
    },
    [bumpMediaRevision, commitGraphMutation, nextRefinementId],
  );

  const applyBlueprintDetection = useCallback(
    async (
      importPlan: PlannedBlueprintImport,
    ): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> => {
      let domainErrorMessage: string | null = null;
      const result = await commitGraphMutation(
        (g, ctx) => {
          const res = commitBlueprintImport(g, importPlan, ctx);
          if (!res.ok) {
            domainErrorMessage = formatDomainError(res.error);
          }
          return res;
        },
        () => ({
          undoLabel: "Apply detection file",
          refinement: {
            summary: "Applied detection file",
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!result.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not apply detection file." };
      }
      return { ok: true };
    },
    [commitGraphMutation],
  );

  const renameBlueprintFloor = useCallback(
    async (floorId: EntityId, label: string): Promise<boolean> => {
      const res = await commitGraphMutation(
        (g) => renameFloorPlan(g, floorId, label),
        () => ({
          undoLabel: `Rename floor to ${label.trim()}`,
          refinement: {
            summary: `Renamed floor to "${label.trim()}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const reorderBlueprintFloors = useCallback(
    async (orderedFloorIds: readonly EntityId[]): Promise<boolean> => {
      const res = await commitGraphMutation(
        (g) => reorderFloorPlans(g, orderedFloorIds),
        () => ({
          undoLabel: "Reorder floors",
          refinement: {
            summary: "Updated floor order",
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const deleteBlueprintFloor = useCallback(
    async (floorId: EntityId): Promise<boolean> => {
      const floorLabel =
        effectiveGraphRef.current.floor_plans.find((f) => f.id === floorId)?.label ?? "floor";
      const res = await commitGraphMutation(
        (g) => deleteFloorPlan(g, floorId),
        () => ({
          undoLabel: `Delete floor ${floorLabel}`,
          refinement: {
            summary: `Deleted floor "${floorLabel}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const confirmBlueprintRegion = useCallback(
    async (regionId: EntityId, spaceId?: EntityId): Promise<boolean> => {
      const label =
        effectiveGraphRef.current.regions.find((r) => r.id === regionId)?.label ?? "region";
      const res = await commitGraphMutation(
        (g, ctx) =>
          confirmRegion(
            g,
            regionId,
            spaceId !== undefined ? { space_id: spaceId } : undefined,
            ctx,
          ),
        () => ({
          undoLabel: `Confirm ${label}`,
          refinement: {
            summary: `Confirmed "${label}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const rejectBlueprintRegion = useCallback(
    async (regionId: EntityId): Promise<boolean> => {
      const label =
        effectiveGraphRef.current.regions.find((r) => r.id === regionId)?.label ?? "region";
      const res = await commitGraphMutation(
        (g) => rejectSuggestedRegion(g, regionId),
        () => ({
          undoLabel: `Reject ${label}`,
          refinement: {
            summary: `Rejected "${label}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const keepBlueprintRegion = useCallback(
    async (regionId: EntityId): Promise<boolean> => {
      const label =
        effectiveGraphRef.current.regions.find((r) => r.id === regionId)?.label ?? "region";
      const res = await commitGraphMutation(
        (g) => keepReviewedRegion(g, regionId),
        () => ({
          undoLabel: `Keep ${label}`,
          refinement: {
            summary: `Kept "${label}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const acceptAllBlueprintReview = useCallback(
    async (
      floorId?: EntityId,
    ): Promise<
      | {
          readonly ok: true;
          readonly confirmedCount: number;
          readonly keptCount: number;
          readonly skippedNeedsSpaceCount: number;
        }
      | { readonly ok: false; readonly message: string }
    > => {
      let domainErrorMessage: string | null = null;
      const res = await commitGraphMutation(
        (g, ctx) => {
          const accepted = acceptAllReviewRegions(g, floorId, ctx);
          if (!accepted.ok) {
            domainErrorMessage = formatDomainError(accepted.error);
          }
          return accepted;
        },
        (output) => {
          const doneCount = output.confirmed_count + output.kept_count;
          const skippedCount = output.skipped_needs_space_region_ids.length;
          const summary =
            skippedCount > 0
              ? `Reviewed ${doneCount} ${doneCount === 1 ? "region" : "regions"} · ${skippedCount} need a room`
              : `Reviewed ${doneCount} ${doneCount === 1 ? "region" : "regions"}`;
          return {
            undoLabel: "Accept all reviewed regions",
            refinement: {
              summary,
              targetEntityId: null,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );
      if (!res.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not accept review queue." };
      }
      return {
        ok: true,
        confirmedCount: res.output.confirmed_count,
        keptCount: res.output.kept_count,
        skippedNeedsSpaceCount: res.output.skipped_needs_space_region_ids.length,
      };
    },
    [commitGraphMutation],
  );

  const updateBlueprintRegionGeometry = useCallback(
    async (regionId: EntityId, polygon: readonly NormalizedPoint[]): Promise<boolean> => {
      const label =
        effectiveGraphRef.current.regions.find((r) => r.id === regionId)?.label ?? "region";
      const res = await commitGraphMutation(
        (g) => updateRegionGeometry(g, regionId, polygon),
        () => ({
          undoLabel: `Edit ${label} shape`,
          refinement: {
            summary: `Updated "${label}" shape`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const updateBlueprintRegionMeta = useCallback(
    async (
      regionId: EntityId,
      patch: {
        readonly label?: string;
        readonly kind?: RegionKind;
        readonly bound_entity_id?: EntityId | null;
      },
    ): Promise<boolean> => {
      const label =
        effectiveGraphRef.current.regions.find((r) => r.id === regionId)?.label ?? "region";
      const res = await commitGraphMutation(
        (g) => updateRegionMetadata(g, regionId, patch),
        () => ({
          undoLabel: `Update ${label}`,
          refinement: {
            summary: `Updated "${patch.label?.trim() || label}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const deleteBlueprintRegion = useCallback(
    async (regionId: EntityId): Promise<boolean> => {
      const label =
        effectiveGraphRef.current.regions.find((r) => r.id === regionId)?.label ?? "region";
      const res = await commitGraphMutation(
        (g) => deleteRegion(g, regionId),
        () => ({
          undoLabel: `Delete region ${label}`,
          refinement: {
            summary: `Deleted region "${label}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const createDrawnBlueprintRoom = useCallback(
    async (
      floorId: EntityId,
      polygon: readonly NormalizedPoint[],
      label: string,
      choice: RoomBindingChoice,
    ): Promise<
      | { readonly ok: true; readonly regionId: EntityId }
      | { readonly ok: false; readonly message: string }
    > => {
      let domainErrorMessage: string | null = null;
      const res = await commitGraphMutation(
        (g, ctx) => {
          let nextGraph = g;
          let boundSpaceId: EntityId | undefined;
          const floor = nextGraph.floor_plans.find((f) => f.id === floorId);
          if (choice.mode === "bind_existing") {
            boundSpaceId = choice.space_id;
          } else if (choice.mode === "create_space") {
            const spRes = createSpace(
              nextGraph,
              {
                title: choice.title,
                ...(floor?.space_id !== undefined ? { parent_id: floor.space_id } : {}),
              },
              ctx,
            );
            if (!spRes.ok) {
              domainErrorMessage = formatDomainError(spRes.error);
              return spRes;
            }
            nextGraph = spRes.value.graph;
            boundSpaceId = spRes.value.entity.id;
          }
          const regRes = createRegion(
            nextGraph,
            {
              floor_id: floorId,
              kind: "room",
              polygon,
              label,
              ...(boundSpaceId !== undefined ? { bound_entity_id: boundSpaceId } : {}),
            },
            ctx,
          );
          if (!regRes.ok) {
            domainErrorMessage = formatDomainError(regRes.error);
            return regRes;
          }
          return ok({ graph: regRes.value.graph, regionId: regRes.value.region.id });
        },
        () => ({
          undoLabel: `Draw room ${label}`,
          refinement: {
            summary: `Added room "${label}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!res.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not create room region." };
      }
      return { ok: true, regionId: res.output.regionId };
    },
    [commitGraphMutation],
  );

  const createDrawnBlueprintComponent = useCallback(
    async (
      floorId: EntityId,
      polygon: readonly NormalizedPoint[],
      title: string,
      spaceId: EntityId,
    ): Promise<
      | { readonly ok: true; readonly regionId: EntityId; readonly fixtureId: EntityId }
      | { readonly ok: false; readonly message: string }
    > => {
      let domainErrorMessage: string | null = null;
      const res = await commitGraphMutation(
        (g, ctx) => {
          const fixRes = createFixture(
            g,
            {
              title,
              kind: "other",
              space_id: spaceId,
            },
            ctx,
          );
          if (!fixRes.ok) {
            domainErrorMessage = formatDomainError(fixRes.error);
            return fixRes;
          }
          const regRes = createRegion(
            fixRes.value.graph,
            {
              floor_id: floorId,
              kind: "component",
              polygon,
              label: title,
              bound_entity_id: fixRes.value.entity.id,
            },
            ctx,
          );
          if (!regRes.ok) {
            domainErrorMessage = formatDomainError(regRes.error);
            return regRes;
          }
          return ok({
            graph: regRes.value.graph,
            regionId: regRes.value.region.id,
            fixtureId: fixRes.value.entity.id,
          });
        },
        () => ({
          undoLabel: `Add component ${title}`,
          refinement: {
            summary: `Added component "${title}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!res.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not create component." };
      }
      return { ok: true, regionId: res.output.regionId, fixtureId: res.output.fixtureId };
    },
    [commitGraphMutation],
  );

  const bindBlueprintRoomToSpace = useCallback(
    async (regionId: EntityId, choice: RoomBindingChoice): Promise<boolean> => {
      const region = effectiveGraphRef.current.regions.find((r) => r.id === regionId);
      const label = region?.label ?? "room";
      const res = await commitGraphMutation(
        (g, ctx) => {
          let nextGraph = g;
          let targetSpaceId: EntityId | null = null;
          const floor = nextGraph.floor_plans.find((f) => f.id === region?.floor_id);
          if (choice.mode === "bind_existing") {
            targetSpaceId = choice.space_id;
          } else if (choice.mode === "create_space") {
            const spRes = createSpace(
              nextGraph,
              {
                title: choice.title,
                ...(floor?.space_id !== undefined ? { parent_id: floor.space_id } : {}),
              },
              ctx,
            );
            if (!spRes.ok) {
              return spRes;
            }
            nextGraph = spRes.value.graph;
            targetSpaceId = spRes.value.entity.id;
          }
          return updateRegionMetadata(nextGraph, regionId, { bound_entity_id: targetSpaceId });
        },
        () => ({
          undoLabel: `Bind ${label}`,
          refinement: {
            summary: `Bound "${label}" to space`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const createFixtureForBlueprintRegion = useCallback(
    async (regionId: EntityId, title: string, spaceId: EntityId): Promise<boolean> => {
      const res = await commitGraphMutation(
        (g, ctx) => {
          const fixRes = createFixture(g, { title, kind: "other", space_id: spaceId }, ctx);
          if (!fixRes.ok) {
            return fixRes;
          }
          return updateRegionMetadata(fixRes.value.graph, regionId, {
            label: title,
            bound_entity_id: fixRes.value.entity.id,
          });
        },
        () => ({
          undoLabel: `Create fixture ${title}`,
          refinement: {
            summary: `Created fixture "${title}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const moveBlueprintFixtureToSpace = useCallback(
    async (fixtureId: EntityId, spaceId: EntityId): Promise<boolean> => {
      const fixtureTitle =
        getOwnRecordValue(effectiveGraphRef.current.fixtures, fixtureId)?.title ?? fixtureId;
      const spaceTitle =
        getOwnRecordValue(effectiveGraphRef.current.spaces, spaceId)?.title ?? spaceId;
      const res = await commitGraphMutation(
        (g, ctx) => moveFixtureToSpace(g, fixtureId, spaceId, ctx),
        () => ({
          undoLabel: `Move ${fixtureTitle} to ${spaceTitle}`,
          refinement: {
            summary: `Moved "${fixtureTitle}" to ${spaceTitle}`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const applyBlueprintMapLink = useCallback(
    async (
      input: Parameters<typeof applyMapLink>[1],
      summaryOverride?: string,
    ): Promise<
      | { readonly ok: true; readonly createdDeliverableId?: EntityId }
      | { readonly ok: false; readonly message: string }
    > => {
      let domainErrorMessage: string | null = null;
      const res = await commitGraphMutation(
        (g, ctx) => {
          const applied = applyMapLink(g, input, ctx);
          if (!applied.ok) {
            domainErrorMessage = formatDomainError(applied.error);
          }
          return applied;
        },
        () => ({
          undoLabel: "Link on map",
          refinement: {
            summary: summaryOverride ?? "Linked on map",
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!res.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not link item on map." };
      }
      return {
        ok: true,
        ...(res.output.created_deliverable_id !== undefined
          ? { createdDeliverableId: res.output.created_deliverable_id }
          : {}),
      };
    },
    [commitGraphMutation],
  );

  const addBlueprintWorkOnFixture = useCallback(
    async (input: {
      readonly fixture_id: EntityId;
      readonly task_title: string;
      readonly deliverable_id?: EntityId;
      readonly new_deliverable_title?: string;
    }): Promise<
      | {
          readonly ok: true;
          readonly taskId: EntityId;
          readonly deliverableId: EntityId;
          readonly createdDeliverable: boolean;
        }
      | { readonly ok: false; readonly message: string }
    > => {
      const fixtureTitle =
        getOwnRecordValue(effectiveGraphRef.current.fixtures, input.fixture_id)?.title ?? "fixture";
      let domainErrorMessage: string | null = null;
      const res = await commitGraphMutation(
        (g, ctx) => {
          const added = addWorkOnFixture(g, input, ctx);
          if (!added.ok) {
            domainErrorMessage = formatDomainError(added.error);
          }
          return added;
        },
        (output) => ({
          undoLabel: `Add work on ${fixtureTitle}`,
          refinement: {
            summary: output.created_deliverable
              ? `Added "${input.task_title.trim()}" on ${fixtureTitle}`
              : `Added "${input.task_title.trim()}" to ${fixtureTitle}`,
            targetEntityId: output.task_id,
            targetEntityType: "task",
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!res.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not add work on fixture." };
      }
      return {
        ok: true,
        taskId: res.output.task_id,
        deliverableId: res.output.deliverable_id,
        createdDeliverable: res.output.created_deliverable,
      };
    },
    [commitGraphMutation],
  );

  const createSpaceEntity = useCallback(
    async (input: {
      readonly title: string;
      readonly description?: string;
      readonly parentId?: EntityId | null;
    }): Promise<
      | { readonly ok: true; readonly entityId: EntityId }
      | { readonly ok: false; readonly message: string }
    > => {
      const trimmedTitle = input.title.trim();
      if (trimmedTitle.length === 0) {
        return { ok: false, message: "Title is required." };
      }
      let domainErrorMessage: string | null = null;
      const result = await commitGraphMutation(
        (g, ctx) => {
          const created = createSpace(
            g,
            {
              title: trimmedTitle,
              ...(input.description !== undefined ? { description: input.description } : {}),
              parent_id: input.parentId ?? null,
            },
            ctx,
          );
          if (!created.ok) {
            domainErrorMessage = formatDomainError(created.error);
            return created;
          }
          return ok({ graph: created.value.graph, entityId: created.value.entity.id });
        },
        (output) => ({
          undoLabel: `Create ${trimmedTitle}`,
          refinement: {
            summary: `Created ${trimmedTitle}`,
            targetEntityId: output.entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!result.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not create space." };
      }
      return { ok: true, entityId: result.output.entityId };
    },
    [commitGraphMutation],
  );

  const createBundleEntity = useCallback(
    async (input: {
      readonly title: string;
      readonly kind: BundleKind;
      readonly description?: string;
      readonly notes?: string;
    }): Promise<
      | { readonly ok: true; readonly entityId: EntityId }
      | { readonly ok: false; readonly message: string }
    > => {
      const trimmedTitle = input.title.trim();
      if (trimmedTitle.length === 0) {
        return { ok: false, message: "Title is required." };
      }
      let domainErrorMessage: string | null = null;
      const result = await commitGraphMutation(
        (g, ctx) => {
          const created = createBundle(
            g,
            {
              title: trimmedTitle,
              kind: input.kind,
              ...(input.description !== undefined ? { description: input.description } : {}),
              ...(input.notes !== undefined ? { notes: input.notes } : {}),
            },
            ctx,
          );
          if (!created.ok) {
            domainErrorMessage = formatDomainError(created.error);
            return created;
          }
          return ok({ graph: created.value.graph, entityId: created.value.entity.id });
        },
        (output) => ({
          undoLabel: `Create ${trimmedTitle}`,
          refinement: {
            summary: `Created ${trimmedTitle}`,
            targetEntityId: output.entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!result.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not create bundle." };
      }
      return { ok: true, entityId: result.output.entityId };
    },
    [commitGraphMutation],
  );

  const createContactEntity = useCallback(
    async (input: {
      readonly name: string;
      readonly roleOrTrade?: string;
      readonly phone?: string;
      readonly email?: string;
      readonly notes?: string;
      readonly autoLink?: {
        readonly entityId: EntityId;
        readonly role?: BundleContactRole | null;
      };
    }): Promise<
      | { readonly ok: true; readonly entityId: EntityId }
      | { readonly ok: false; readonly message: string }
    > => {
      const trimmedName = input.name.trim();
      if (trimmedName.length === 0) {
        return { ok: false, message: "Name is required." };
      }
      let domainErrorMessage: string | null = null;
      const result = await commitGraphMutation(
        (g, ctx) => {
          const created = createContact(
            g,
            {
              name: trimmedName,
              ...(input.roleOrTrade !== undefined ? { role_or_trade: input.roleOrTrade } : {}),
              ...(input.phone !== undefined ? { phone: input.phone } : {}),
              ...(input.email !== undefined ? { email: input.email } : {}),
              ...(input.notes !== undefined ? { notes: input.notes } : {}),
            },
            ctx,
          );
          if (!created.ok) {
            domainErrorMessage = formatDomainError(created.error);
            return created;
          }
          let nextGraph = created.value.graph;
          const createdId = created.value.entity.id;

          if (input.autoLink !== undefined) {
            const targetType = getEntityType(nextGraph, input.autoLink.entityId);
            const resolvedRole: BundleContactRole | null =
              input.autoLink.role !== undefined
                ? input.autoLink.role
                : targetType === "bundle"
                  ? "candidate"
                  : null;
            const linked = addHasContact(
              nextGraph,
              input.autoLink.entityId,
              createdId,
              resolvedRole,
            );
            if (!linked.ok) {
              domainErrorMessage = formatDomainError(linked.error);
              return linked;
            }
            nextGraph = linked.value.graph;
          }

          return ok({ graph: nextGraph, entityId: createdId });
        },
        (output) => ({
          undoLabel: `Create ${trimmedName}`,
          refinement: {
            summary: `Created ${trimmedName}`,
            targetEntityId: output.entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!result.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not create contact." };
      }
      return { ok: true, entityId: result.output.entityId };
    },
    [commitGraphMutation],
  );

  const createFallbackEntity = useCallback(
    async (input: {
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
    }): Promise<
      | { readonly ok: true; readonly entityId: EntityId }
      | { readonly ok: false; readonly message: string }
    > => {
      const trimmedTitle = input.title.trim();
      if (trimmedTitle.length === 0) {
        return { ok: false, message: "Title is required." };
      }

      let domainErrorMessage: string | null = null;
      const result = await commitGraphMutation(
        (g, ctx) => {
          let nextGraph = g;
          let createdId: EntityId;

          if (input.entityType === "task") {
            const created = createTask(
              nextGraph,
              {
                title: trimmedTitle,
                priority: input.priority,
                execution_type: input.executionType ?? null,
                ball_in_court: input.ballInCourt === "external" ? "external" : "me",
                parent_id: input.parentTaskId ?? null,
              },
              ctx,
            );
            if (!created.ok) {
              domainErrorMessage = formatDomainError(created.error);
              return created;
            }
            nextGraph = created.value.graph;
            createdId = created.value.entity.id;
          } else if (input.entityType === "deliverable") {
            const created = createDeliverable(
              nextGraph,
              {
                title: trimmedTitle,
                priority: input.priority,
              },
              ctx,
            );
            if (!created.ok) {
              domainErrorMessage = formatDomainError(created.error);
              return created;
            }
            nextGraph = created.value.graph;
            createdId = created.value.entity.id;
          } else {
            const created = createGate(
              nextGraph,
              {
                title: trimmedTitle,
                priority: input.priority,
                ball_in_court: input.ballInCourt ?? "external",
                unlock_date: input.unlockDate ?? null,
                parent_id: input.parentGateId ?? null,
              },
              ctx,
            );
            if (!created.ok) {
              domainErrorMessage = formatDomainError(created.error);
              return created;
            }
            nextGraph = created.value.graph;
            createdId = created.value.entity.id;
          }

          if (
            input.entityType === "task" &&
            input.fulfillsDeliverableId !== undefined &&
            input.fulfillsDeliverableId !== null
          ) {
            const wired = addFulfills(nextGraph, createdId, input.fulfillsDeliverableId);
            if (!wired.ok) {
              domainErrorMessage = formatDomainError(wired.error);
              return wired;
            }
            nextGraph = wired.value.graph;
          }

          if (
            input.entityType === "task" &&
            input.dependsOnDeliverableId !== undefined &&
            input.dependsOnDeliverableId !== null
          ) {
            const wired = addDependency(nextGraph, input.dependsOnDeliverableId, createdId);
            if (!wired.ok) {
              domainErrorMessage = formatDomainError(wired.error);
              return wired;
            }
            nextGraph = wired.value.graph;
          }

          if (
            input.entityType === "task" &&
            input.advancesGateId !== undefined &&
            input.advancesGateId !== null
          ) {
            const wired = addAdvances(nextGraph, createdId, input.advancesGateId);
            if (!wired.ok) {
              domainErrorMessage = formatDomainError(wired.error);
              return wired;
            }
            nextGraph = wired.value.graph;
          }

          if (
            (input.entityType === "task" || input.entityType === "deliverable") &&
            input.spaceId !== undefined &&
            input.spaceId !== null
          ) {
            const wired = addInSpace(nextGraph, createdId, input.spaceId);
            if (!wired.ok) {
              domainErrorMessage = formatDomainError(wired.error);
              return wired;
            }
            nextGraph = wired.value.graph;
          }

          if (
            (input.entityType === "task" || input.entityType === "deliverable") &&
            input.bundleId !== undefined &&
            input.bundleId !== null
          ) {
            const wired = addInBundle(nextGraph, createdId, input.bundleId);
            if (!wired.ok) {
              domainErrorMessage = formatDomainError(wired.error);
              return wired;
            }
            nextGraph = wired.value.graph;
          }

          if (
            (input.entityType === "task" || input.entityType === "gate") &&
            input.contactId !== undefined &&
            input.contactId !== null
          ) {
            const wired = addHasContact(nextGraph, createdId, input.contactId, null);
            if (!wired.ok) {
              domainErrorMessage = formatDomainError(wired.error);
              return wired;
            }
            nextGraph = wired.value.graph;
          }

          return ok({ graph: nextGraph, entityId: createdId });
        },
        (output) => ({
          undoLabel: `Create ${trimmedTitle}`,
          refinement: {
            summary: `Created ${trimmedTitle}`,
            targetEntityId: output.entityId,
            targetEntityType: input.entityType,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );

      if (!result.ok) {
        return {
          ok: false,
          message: domainErrorMessage ?? "Could not save item.",
        };
      }
      return { ok: true, entityId: result.output.entityId };
    },
    [commitGraphMutation],
  );

  const undoLastAction = useCallback(async (): Promise<boolean> => {
    const snapshot = undoSnapshotRef.current;
    if (snapshot === null) {
      return false;
    }

    const suppressBar = snapshot.suppressRefinementBarOnUndo === true;
    const result = await commitGraphMutation(
      () => ok({ graph: snapshot.previousGraph }),
      () => ({
        undoLabel: null,
        ...(suppressBar ? { suppressRefinementBar: true } : {}),
        refinement: suppressBar
          ? null
          : {
              summary: "Undone",
              targetEntityId: null,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
      }),
    );
    if (result.ok) {
      if (snapshot.reopenEntityIdOnUndo !== undefined) {
        router.openInspect(snapshot.reopenEntityIdOnUndo);
      }
      if (snapshot.restoredTimelineDraftOnUndo !== undefined) {
        restoredTimelineSeqRef.current += 1;
        setRestoredTimelineDraft({
          entityId: snapshot.restoredTimelineDraftOnUndo.entityId,
          text: snapshot.restoredTimelineDraftOnUndo.text,
          seq: restoredTimelineSeqRef.current,
        });
      }
    }
    return result.ok;
  }, [commitGraphMutation, router]);

  // Sample household, Backup, Import, Rollback & Clear
  const loadSampleHousehold = useCallback(async (): Promise<boolean> => {
    if (databaseVersionChangedRef.current) {
      setErrorNotice(DATABASE_VERSION_CHANGE_MESSAGE);
      return false;
    }

    if (bootStatusRef.current === "recovery_unsupported") {
      setErrorNotice(UNSUPPORTED_SCHEMA_WRITE_MESSAGE);
      return false;
    }

    const now = clockRef.current();
    const sampleGraph = buildSampleHouseholdGraph(todayRef.current, now);
    const adapter = activeStorageRef.current;
    const saved = await adapter.save(createSnapshotEnvelope(sampleGraph, now), {
      expected_revision: revisionRef.current,
      now,
    });

    if (!mountedRef.current) {
      return false;
    }

    if (!saved.ok) {
      if (saved.error.code === "REVISION_CONFLICT") {
        await loadFromAdapter(adapter);
        setErrorNotice(REVISION_CONFLICT_MESSAGE);
      } else {
        setErrorNotice(saved.error.message);
      }
      return false;
    }

    loadSeqRef.current += 1;
    unsavedStateRef.current = null;
    setUnsavedState(null);
    setPersistedGraph(sampleGraph);
    effectiveGraphRef.current = sampleGraph;
    revisionRef.current = saved.value.revision;
    setRevision(saved.value.revision);
    metaRef.current = saved.value.meta;
    setMeta(saved.value.meta);
    setErrorNotice(null);
    undoSnapshotRef.current = null;
    refinementRef.current = null;
    setRefinement(null);

    const nextStatus = resolveLoadedBootStatus(sampleGraph, adapter.persistence_mode);
    bootStatusRef.current = nextStatus;
    setBootStatus(nextStatus);

    const flagRecord: DemoFlagRecord = { revision: saved.value.revision };
    writeDemoFlag(flagRecord);
    setDemoFlag(flagRecord);
    setIsDemoBannerDismissed(false);

    pruneForGraph(sampleGraph);
    await seedSampleBlueprintMedia(mediaStoreRef.current);
    if (mountedRef.current) {
      bumpMediaRevision();
      await sweepOrphanedMedia();
    }
    return true;
  }, [bumpMediaRevision, loadFromAdapter, pruneForGraph, sweepOrphanedMedia]);

  const downloadUnsavedBackup = useCallback((): boolean => {
    const dirty = unsavedStateRef.current;
    if (dirty === null) {
      return false;
    }
    const formatted = formatSnapshotForExport(
      createSnapshotEnvelope(dirty.graph, clockRef.current()),
      todayRef.current,
    );
    if (!formatted.ok) {
      setErrorNotice(formatted.error.message);
      return false;
    }
    downloadFileRef.current(formatted.value.filename, formatted.value.json);
    return true;
  }, []);

  const estimateBackupMediaExport = useCallback(async (): Promise<MediaExportPlan | null> => {
    const floorPlans = effectiveGraphRef.current.floor_plans;
    if (floorPlans.length === 0) {
      return null;
    }
    const res = await estimateMediaExport(floorPlans, mediaStoreRef.current);
    if (!res.ok) {
      return null;
    }
    return res.value;
  }, []);

  const exportBackupJson = useCallback(
    async (options?: { readonly includeFloorPlans?: boolean }): Promise<boolean> => {
      const includeFloorPlans = options?.includeFloorPlans ?? true;

      if (unsavedStateRef.current !== null) {
        const okDownload = downloadUnsavedBackup();
        if (okDownload) {
          const notice: RefinementState = {
            id: nextRefinementId(),
            summary: "Backup downloaded",
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            canUndo: false,
            undoLabel: null,
            promotions: [],
          };
          refinementRef.current = notice;
          setRefinement(notice);
        }
        return okDownload;
      }

      const currentGraph = effectiveGraphRef.current;
      const now = clockRef.current();
      let mediaEnvelopeJson: string | null = null;
      let mediaFilename: string | null = null;
      let missingFloorCount = 0;

      if (includeFloorPlans && currentGraph.floor_plans.length > 0) {
        const envelope = createSnapshotEnvelope(currentGraph, now);
        const built = await buildExportEnvelopeWithMedia(envelope, mediaStoreRef.current, {
          includeFloorPlans: true,
        });
        if (!mountedRef.current) {
          return false;
        }
        if (!built.ok) {
          setErrorNotice(built.error.message);
          return false;
        }
        missingFloorCount = built.value.missing_floor_count;
        if (built.value.included_media_count > 0) {
          const formatted = formatSnapshotForExport(built.value.envelope, todayRef.current);
          if (!formatted.ok) {
            setErrorNotice(formatted.error.message);
            return false;
          }
          mediaEnvelopeJson = JSON.stringify(built.value.envelope, null, 2);
          mediaFilename = formatted.value.filename;
        }
      }

      const adapter = activeStorageRef.current;
      const exported = await adapter.exportJson({
        now,
        local_date: todayRef.current,
      });

      if (!mountedRef.current) {
        return false;
      }

      if (!exported.ok) {
        setErrorNotice(exported.error.message);
        return false;
      }

      downloadFileRef.current(
        mediaFilename ?? exported.value.filename,
        mediaEnvelopeJson ?? exported.value.json,
      );
      metaRef.current = exported.value.meta;
      setMeta(exported.value.meta);
      revisionRef.current = exported.value.revision;
      setRevision(exported.value.revision);

      const skippedSuffix =
        missingFloorCount > 0
          ? ` (${missingFloorCount} floor ${missingFloorCount === 1 ? "image was" : "images were"} not on this device and skipped)`
          : "";
      const notice: RefinementState = {
        id: nextRefinementId(),
        summary: exported.value.metadata_updated
          ? `Backup downloaded${skippedSuffix}`
          : `Backup downloaded${skippedSuffix} — local backup timestamp will update on next save`,
        targetEntityId: null,
        targetEntityType: null,
        showDatePresets: false,
        showNoteAction: false,
        canUndo: false,
        undoLabel: null,
        promotions: [],
      };
      refinementRef.current = notice;
      setRefinement(notice);
      return true;
    },
    [downloadUnsavedBackup, nextRefinementId],
  );

  const exportRawRecoveryJson = useCallback(async (): Promise<boolean> => {
    const adapter = activeStorageRef.current;
    const exported = await adapter.exportRawStoredJson({ local_date: todayRef.current });
    if (!mountedRef.current) {
      return false;
    }
    if (!exported.ok) {
      setErrorNotice(exported.error.message);
      return false;
    }
    downloadFileRef.current(exported.value.filename, exported.value.json);
    return true;
  }, []);

  const dismissBackupNudge = useCallback(async (): Promise<void> => {
    const res = await activeStorageRef.current.dismissBackupNudge(clockRef.current());
    if (mountedRef.current && res.ok) {
      metaRef.current = res.value;
      setMeta(res.value);
    }
  }, []);

  const previewImportJson = useCallback(
    async (
      rawJson: string,
    ): Promise<Result<ImportPreview<CasaOpsPayloadSummary>, StorageError>> => {
      return activeStorageRef.current.previewImport(rawJson);
    },
    [],
  );

  const commitImportJson = useCallback(
    async (
      rawJson: string,
      options: {
        readonly expectedRevision: number;
        readonly exportCurrentFirst: boolean;
        readonly onStageChange?: (stage: CommitImportStage) => void;
      },
    ): Promise<
      | { readonly ok: true; readonly preImportBackupSaved: boolean }
      | { readonly ok: false; readonly error: StorageError }
    > => {
      if (databaseVersionChangedRef.current) {
        const error: StorageError = {
          code: "DATABASE_VERSION_MISMATCH",
          message: DATABASE_VERSION_CHANGE_MESSAGE,
        };
        setErrorNotice(error.message);
        return { ok: false, error };
      }

      if (bootStatusRef.current === "recovery_unsupported") {
        const error: StorageError = {
          code: "UNSUPPORTED_SCHEMA_VERSION",
          message: UNSUPPORTED_SCHEMA_WRITE_MESSAGE,
        };
        setErrorNotice(error.message);
        return { ok: false, error };
      }

      const adapter = activeStorageRef.current;
      const now = clockRef.current();

      if (options.exportCurrentFirst) {
        options.onStageChange?.("exporting_safety_copy");
        const exported = await adapter.exportJson({ now, local_date: todayRef.current });
        if (!mountedRef.current) {
          return {
            ok: false,
            error: { code: "TRANSACTION_ABORTED", message: "Import aborted." },
          };
        }
        if (!exported.ok) {
          setErrorNotice(exported.error.message);
          return { ok: false, error: exported.error };
        }
        downloadFileRef.current(exported.value.filename, exported.value.json);
        metaRef.current = exported.value.meta;
        setMeta(exported.value.meta);
      }

      options.onStageChange?.("saving_local");
      const committed = await adapter.commitImport(rawJson, {
        expected_revision: options.expectedRevision,
        now,
      });

      if (!mountedRef.current) {
        return {
          ok: false,
          error: { code: "TRANSACTION_ABORTED", message: "Import aborted." },
        };
      }

      if (!committed.ok) {
        if (committed.error.code === "REVISION_CONFLICT") {
          await loadFromAdapter(adapter);
          setErrorNotice(
            "Data changed in another tab — preview refreshed. Review and confirm again.",
          );
        } else {
          setErrorNotice(committed.error.message);
        }
        return { ok: false, error: committed.error };
      }

      loadSeqRef.current += 1;
      const nextGraph = committed.value.snapshot.payload;
      unsavedStateRef.current = null;
      setUnsavedState(null);
      setPersistedGraph(nextGraph);
      effectiveGraphRef.current = nextGraph;
      revisionRef.current = committed.value.meta.revision;
      setRevision(committed.value.meta.revision);
      metaRef.current = committed.value.meta;
      setMeta(committed.value.meta);
      setBootError(null);
      setErrorNotice(null);

      const nextStatus = resolveLoadedBootStatus(nextGraph, adapter.persistence_mode);
      bootStatusRef.current = nextStatus;
      setBootStatus(nextStatus);

      writeDemoFlag(null);
      setDemoFlag(null);
      setIsDemoBannerDismissed(false);
      undoSnapshotRef.current = null;
      setLastExternalSyncSeq((prev) => prev + 1);
      setLastLocalDeletedIds((prev) => (prev.length === 0 ? prev : []));
      pruneForGraph(nextGraph);
      await refreshPreImportSummary(adapter);

      // Hydrate hash-verified media entries if present (missing/mismatched keep graph and show placeholder)
      let hydratedCount = 0;
      if (committed.value.snapshot.media !== undefined) {
        const hydrated = await hydrateImportedMedia(
          committed.value.snapshot,
          mediaStoreRef.current,
        );
        if (hydrated.ok) {
          hydratedCount = hydrated.value.imported_ids.length;
        }
      } else if (nextGraph.floor_plans.length > 0) {
        const mediaRes = await importMediaOnlyFromBackupJson(
          rawJson,
          nextGraph.floor_plans,
          mediaStoreRef.current,
        );
        if (mediaRes.ok) {
          hydratedCount = mediaRes.value.imported_count;
        }
      }
      if (mountedRef.current && hydratedCount > 0) {
        bumpMediaRevision();
      }
      if (mountedRef.current) {
        void sweepOrphanedMedia();
      }

      const promotions: RefinementPromotionAction[] = committed.value.pre_import_backup_saved
        ? [{ label: "Restore Previous Data", kind: "restore_pre_import" }]
        : [];
      const notice: RefinementState = {
        id: nextRefinementId(),
        summary: "Backup imported",
        targetEntityId: null,
        targetEntityType: null,
        showDatePresets: false,
        showNoteAction: false,
        canUndo: false,
        undoLabel: null,
        promotions,
      };
      refinementRef.current = notice;
      setRefinement(notice);

      return { ok: true, preImportBackupSaved: committed.value.pre_import_backup_saved };
    },
    [
      bumpMediaRevision,
      loadFromAdapter,
      nextRefinementId,
      pruneForGraph,
      refreshPreImportSummary,
      sweepOrphanedMedia,
    ],
  );

  const importMediaOnlyJson = useCallback(
    async (
      rawJson: string,
    ): Promise<
      | {
          readonly ok: true;
          readonly importedCount: number;
          readonly skippedUnmatchedCount: number;
          readonly skippedInvalidHashCount: number;
        }
      | { readonly ok: false; readonly message: string }
    > => {
      // Storage-only operation: never mutates the graph or produces a sync write (spec §7.3)
      const result = await importMediaOnlyFromBackupJson(
        rawJson,
        effectiveGraphRef.current.floor_plans,
        mediaStoreRef.current,
      );
      if (!mountedRef.current) {
        return { ok: false, message: "Import aborted." };
      }
      if (!result.ok) {
        return { ok: false, message: result.error.message };
      }
      if (result.value.imported_count > 0) {
        bumpMediaRevision();
      }
      const imported = result.value.imported_count;
      const skipped =
        result.value.skipped_unmatched_count + result.value.skipped_invalid_hash_count;
      const notice: RefinementState = {
        id: nextRefinementId(),
        summary:
          skipped > 0
            ? `Imported ${imported} floor ${imported === 1 ? "image" : "images"} (${skipped} skipped)`
            : `Imported ${imported} floor ${imported === 1 ? "image" : "images"}`,
        targetEntityId: null,
        targetEntityType: null,
        showDatePresets: false,
        showNoteAction: false,
        canUndo: false,
        undoLabel: null,
        promotions: [],
      };
      refinementRef.current = notice;
      setRefinement(notice);
      return {
        ok: true,
        importedCount: result.value.imported_count,
        skippedUnmatchedCount: result.value.skipped_unmatched_count,
        skippedInvalidHashCount: result.value.skipped_invalid_hash_count,
      };
    },
    [bumpMediaRevision, nextRefinementId],
  );

  const confirmRestorePreImportBackup = useCallback(async (): Promise<boolean> => {
    if (databaseVersionChangedRef.current) {
      setErrorNotice(DATABASE_VERSION_CHANGE_MESSAGE);
      return false;
    }

    if (bootStatusRef.current === "recovery_unsupported") {
      setErrorNotice(UNSUPPORTED_SCHEMA_WRITE_MESSAGE);
      return false;
    }

    setPendingDialog((prev) => (prev?.kind === "rollback" ? null : prev));
    const adapter = activeStorageRef.current;
    const restored = await adapter.restorePreImportBackup({
      expected_revision: revisionRef.current,
      now: clockRef.current(),
    });

    if (!mountedRef.current) {
      return false;
    }

    if (!restored.ok) {
      if (restored.error.code === "REVISION_CONFLICT") {
        await loadFromAdapter(adapter);
        setErrorNotice(REVISION_CONFLICT_MESSAGE);
      } else {
        setErrorNotice(restored.error.message);
      }
      return false;
    }

    loadSeqRef.current += 1;
    const nextGraph = restored.value.snapshot.payload;
    unsavedStateRef.current = null;
    setUnsavedState(null);
    setPersistedGraph(nextGraph);
    effectiveGraphRef.current = nextGraph;
    revisionRef.current = restored.value.meta.revision;
    setRevision(restored.value.meta.revision);
    metaRef.current = restored.value.meta;
    setMeta(restored.value.meta);
    setBootError(null);
    setErrorNotice(null);
    undoSnapshotRef.current = null;

    const nextStatus = resolveLoadedBootStatus(nextGraph, adapter.persistence_mode);
    bootStatusRef.current = nextStatus;
    setBootStatus(nextStatus);

    setLastExternalSyncSeq((prev) => prev + 1);
    setLastLocalDeletedIds((prev) => (prev.length === 0 ? prev : []));
    pruneForGraph(nextGraph);
    await refreshPreImportSummary(adapter);
    if (mountedRef.current) {
      bumpMediaRevision();
      void sweepOrphanedMedia();
    }

    const notice: RefinementState = {
      id: nextRefinementId(),
      summary:
        restored.value.restored_from_kind === "pre_import_backup"
          ? "Previous data restored"
          : "Imported backup re-applied",
      targetEntityId: null,
      targetEntityType: null,
      showDatePresets: false,
      showNoteAction: false,
      canUndo: false,
      undoLabel: null,
      promotions: [],
    };
    refinementRef.current = notice;
    setRefinement(notice);
    return true;
  }, [
    bumpMediaRevision,
    loadFromAdapter,
    nextRefinementId,
    pruneForGraph,
    refreshPreImportSummary,
    sweepOrphanedMedia,
  ]);

  const requestRestorePreImportBackup = useCallback(
    async (options?: { readonly forceConfirm?: boolean }): Promise<boolean> => {
      if (databaseVersionChangedRef.current) {
        setErrorNotice(DATABASE_VERSION_CHANGE_MESSAGE);
        return false;
      }

      if (bootStatusRef.current === "recovery_unsupported") {
        setErrorNotice(UNSUPPORTED_SCHEMA_WRITE_MESSAGE);
        return false;
      }

      const summary =
        preImportBackupRef.current ?? (await refreshPreImportSummary(activeStorageRef.current));
      if (summary === null) {
        return false;
      }

      if (
        options?.forceConfirm === true ||
        (summary.kind === "pre_import_backup" && metaRef.current.unexported_change_count > 0)
      ) {
        setPendingDialog({
          kind: "rollback",
          unexportedChangeCount: metaRef.current.unexported_change_count,
        });
        return false;
      }

      return confirmRestorePreImportBackup();
    },
    [confirmRestorePreImportBackup, refreshPreImportSummary],
  );

  const confirmClearLocalData = useCallback(async (): Promise<boolean> => {
    if (databaseVersionChangedRef.current) {
      setErrorNotice(DATABASE_VERSION_CHANGE_MESSAGE);
      return false;
    }

    if (bootStatusRef.current === "recovery_unsupported") {
      setErrorNotice(UNSUPPORTED_SCHEMA_WRITE_MESSAGE);
      return false;
    }

    setPendingDialog((prev) => (prev?.kind === "clear_all" ? null : prev));
    const adapter = activeStorageRef.current;
    const isRecoveryClear =
      bootStatusRef.current === "recovery_corrupt" ||
      bootStatusRef.current === "recovery_migration_failed";

    const cleared = isRecoveryClear
      ? await adapter.clear()
      : await adapter.clear({ expected_revision: revisionRef.current });

    if (!mountedRef.current) {
      return false;
    }

    if (!cleared.ok) {
      if (cleared.error.code === "REVISION_CONFLICT") {
        await loadFromAdapter(adapter);
        setErrorNotice(REVISION_CONFLICT_MESSAGE);
      } else {
        setErrorNotice(cleared.error.message);
      }
      return false;
    }

    loadSeqRef.current += 1;
    unsavedStateRef.current = null;
    setUnsavedState(null);
    undoSnapshotRef.current = null;
    refinementRef.current = null;
    setRefinement(null);
    setErrorNotice(null);
    writeDemoFlag(null);
    setDemoFlag(null);
    setIsDemoBannerDismissed(false);
    clearReminderLedger();
    setReminderLedger({
      date: todayRef.current,
      notified_keys: [],
      banner_dismissed: false,
    });

    await loadFromAdapter(adapter);
    return true;
  }, [loadFromAdapter]);

  const isEmpty = useMemo(() => isGraphEmpty(effectiveGraph), [effectiveGraph]);
  const isDemoActive = demoFlag !== null && !isEmpty;
  const isUnmodifiedDemo =
    demoFlag !== null && !isEmpty && revision === demoFlag.revision && unsavedState === null;

  const requestClearLocalData = useCallback(() => {
    setPendingDialog({
      kind: "clear_all",
      unexportedChangeCount: metaRef.current.unexported_change_count,
      isUnmodifiedDemo,
    });
  }, [isUnmodifiedDemo]);

  const clearSampleData = useCallback(async (): Promise<boolean> => {
    if (isUnmodifiedDemo) {
      return confirmClearLocalData();
    }
    setPendingDialog({
      kind: "clear_all",
      unexportedChangeCount: metaRef.current.unexported_change_count,
      isUnmodifiedDemo: false,
    });
    return false;
  }, [confirmClearLocalData, isUnmodifiedDemo]);

  // QUOTA_EXCEEDED Dirty-State Recovery Actions
  const retrySaveUnsaved = useCallback(async (): Promise<boolean> => {
    const dirty = unsavedStateRef.current;
    if (dirty === null) {
      return false;
    }
    if (databaseVersionChangedRef.current) {
      setErrorNotice(DATABASE_VERSION_CHANGE_MESSAGE);
      return false;
    }

    const now = clockRef.current();
    const adapter = activeStorageRef.current;
    const saved = await adapter.save(createSnapshotEnvelope(dirty.graph, now), {
      expected_revision: revisionRef.current,
      now,
    });

    if (!mountedRef.current) {
      return false;
    }

    if (!saved.ok) {
      if (saved.error.code === "REVISION_CONFLICT") {
        const nextUnsaved: UnsavedState = {
          ...dirty,
          pendingRemoteRevision: saved.error.actual_revision ?? dirty.pendingRemoteRevision,
        };
        unsavedStateRef.current = nextUnsaved;
        setUnsavedState(nextUnsaved);
        setErrorNotice(getUnsavedStateCopy(nextUnsaved.reason).conflictBannerMessage);
      } else if (
        saved.error.code === "QUOTA_EXCEEDED" ||
        saved.error.code === "STORAGE_UNAVAILABLE" ||
        saved.error.code === "STORAGE_TIMEOUT"
      ) {
        const nextUnsaved: UnsavedState = {
          ...dirty,
          reason: saved.error.code,
        };
        unsavedStateRef.current = nextUnsaved;
        setUnsavedState(nextUnsaved);
        setErrorNotice(getUnsavedStateCopy(saved.error.code).bannerMessage);
      } else {
        setErrorNotice(saved.error.message);
      }
      return false;
    }

    loadSeqRef.current += 1;
    unsavedStateRef.current = null;
    setUnsavedState(null);
    setPersistedGraph(dirty.graph);
    effectiveGraphRef.current = dirty.graph;
    revisionRef.current = saved.value.revision;
    setRevision(saved.value.revision);
    metaRef.current = saved.value.meta;
    setMeta(saved.value.meta);
    setLocalEditSeq((prev) => prev + 1);
    setErrorNotice(null);

    const nextStatus = resolveLoadedBootStatus(dirty.graph, adapter.persistence_mode);
    bootStatusRef.current = nextStatus;
    setBootStatus(nextStatus);

    const notice: RefinementState = {
      id: nextRefinementId(),
      summary: "Saved locally",
      targetEntityId: null,
      targetEntityType: null,
      showDatePresets: false,
      showNoteAction: false,
      canUndo: false,
      undoLabel: null,
      promotions: [],
    };
    refinementRef.current = notice;
    setRefinement(notice);
    return true;
  }, [nextRefinementId]);

  const requestDiscardUnsaved = useCallback(() => {
    setPendingDialog({ kind: "discard_unsaved" });
  }, []);

  const confirmDiscardUnsaved = useCallback(async (): Promise<boolean> => {
    setPendingDialog((prev) => (prev?.kind === "discard_unsaved" ? null : prev));
    unsavedStateRef.current = null;
    setUnsavedState(null);
    undoSnapshotRef.current = null;
    setErrorNotice(null);
    await loadFromAdapter(activeStorageRef.current);
    return true;
  }, [loadFromAdapter]);

  const reloadFromStorage = useCallback(
    async (options?: {
      readonly metadataOnly?: boolean;
      readonly clearDemoFlag?: boolean;
      readonly isExternalSync?: boolean;
      readonly suppressExternalSyncToast?: boolean;
    }): Promise<void> => {
      if (options?.metadataOnly === true) {
        const adapter = activeStorageRef.current;
        const metaRes = await adapter.getMetadata();
        if (!mountedRef.current) {
          return;
        }
        if (metaRes.ok && metaRes.value.revision >= metaRef.current.revision) {
          metaRef.current = metaRes.value;
          setMeta(metaRes.value);
        }
        await refreshPreImportSummary(adapter);
        return;
      }

      if (options?.clearDemoFlag === true) {
        writeDemoFlag(null);
        setDemoFlag(null);
        setIsDemoBannerDismissed(false);
      }
      await loadFromAdapter(activeStorageRef.current, {
        ...(options?.clearDemoFlag === true ? { clearDemoFlag: true } : {}),
        ...(options?.isExternalSync === true ? { isExternalSync: true } : {}),
        ...(options?.suppressExternalSyncToast === true ? { suppressExternalSyncToast: true } : {}),
      });
    },
    [loadFromAdapter, refreshPreImportSummary],
  );

  // Derived graph & freshness memoization
  const derived = useMemo(
    () => deriveSafeGraphState(effectiveGraph, today),
    [effectiveGraph, today],
  );
  const persistenceMode: PersistenceMode = activeStorage.persistence_mode;

  const freshness = useMemo<BackupFreshnessState>(() => {
    void today;
    const evaluated = evaluateBackupFreshness(meta, clockRef.current(), {
      persistence_mode: persistenceMode,
    });
    if (evaluated.ok) {
      return evaluated.value;
    }
    return {
      status: "up_to_date",
      persistence_mode: persistenceMode,
      unexported_changes: meta.unexported_change_count,
      baseline_at: meta.last_exported_at ?? meta.first_modified_at,
      last_exported_at: meta.last_exported_at,
      last_modified_at: meta.last_modified_at,
      days_since_baseline: 0,
      should_nudge: false,
      nudge_reason: null,
    };
  }, [meta, persistenceMode, today]);

  // Auto-reset reminder daily ledger on local midnight rollover
  useEffect(() => {
    setReminderLedger((prev) => {
      if (prev.date === today) {
        return prev;
      }
      return readReminderLedger(today);
    });
  }, [today]);

  const updateReminderPrefs = useCallback((patch: Partial<ReminderPreferences>) => {
    setReminderPrefs((prev) => {
      const next: ReminderPreferences = { ...prev, ...patch };
      writeReminderPreferences(next);
      return next;
    });
  }, []);

  const updateReminderLedger = useCallback((next: ReminderDailyLedger) => {
    writeReminderLedger(next);
    setReminderLedger(next);
  }, []);

  const dismissDailyReminderBanner = useCallback(() => {
    setReminderLedger((prev) => {
      const base: ReminderDailyLedger =
        prev.date === todayRef.current
          ? prev
          : { date: todayRef.current, notified_keys: [], banner_dismissed: false };
      const next: ReminderDailyLedger = { ...base, banner_dismissed: true };
      writeReminderLedger(next);
      return next;
    });
  }, []);

  const openReminderSettings = useCallback((triggerRef?: React.RefObject<HTMLElement | null>) => {
    const nextTrigger = triggerRef ?? fallbackReminderTriggerRef;
    if (
      reminderSettingsOpenRef.current &&
      reminderSettingsTriggerRefCurrent.current === nextTrigger
    ) {
      setReminderSettingsOpen(false);
      return;
    }
    setReminderSettingsTriggerRef(nextTrigger);
    setReminderSettingsOpen(true);
  }, []);

  const closeReminderSettings = useCallback(() => {
    setReminderSettingsOpen(false);
  }, []);

  const reminderEvaluation = useMemo(
    () => evaluateReminders(effectiveGraph, derived, today, reminderPrefs),
    [effectiveGraph, derived, today, reminderPrefs],
  );

  const isGraphReadyForReminders =
    (bootStatus === "ready" || bootStatus === "volatile_ready") && !isEmpty;

  const navigateToCalendarFromReminder = useCallback(
    (inspectEntityId?: EntityId) => {
      router.navigateFocusCalendar({
        start: null,
        inspectId: inspectEntityId ?? null,
      });
    },
    [router.navigateFocusCalendar],
  );

  const remindersLifecycle = useRemindersLifecycle({
    today,
    isGraphReady: isGraphReadyForReminders,
    isInitialSyncLoading,
    evaluation: reminderEvaluation,
    preferences: reminderPrefs,
    ledger: reminderLedger,
    onLedgerChange: updateReminderLedger,
    onUpdatePreferences: updateReminderPrefs,
    buildBatch: buildBrowserNotificationBatch,
    onNavigateToCalendar: navigateToCalendarFromReminder,
  });

  const rescheduleCalendarCard = useCallback(
    async (request: CalendarRescheduleRequest): Promise<boolean> => {
      const { card, target, nextDate } = request;
      const currentGraph = effectiveGraphRef.current;
      const title = getEntityTitle(currentGraph, card.entity_id) ?? card.title;

      const result = await commitGraphMutation(
        (g, ctx): Result<{ readonly graph: CasaOpsGraph }, DomainError> => {
          if (card.entity_type === "task") {
            const patch: UpdateTaskPatch =
              target === "both"
                ? { scheduled_date: nextDate, follow_up_date: nextDate }
                : target === "follow_up"
                  ? { follow_up_date: nextDate }
                  : { scheduled_date: nextDate };
            return updateTask(g, card.entity_id, patch, ctx);
          }

          const patch: UpdateGatePatch =
            target === "both"
              ? { unlock_date: nextDate, follow_up_date: nextDate }
              : target === "follow_up"
                ? { follow_up_date: nextDate }
                : { unlock_date: nextDate };
          return updateGate(g, card.entity_id, patch, ctx);
        },
        (output) => {
          const currentToday = todayRef.current;
          const visibleStart = routeCalendarStartRef.current ?? currentToday;
          const visibleEnd = addIsoDays(visibleStart, 6);
          const formattedDate = nextDate !== null ? formatShortDate(nextDate, currentToday) : null;
          const isOffWeek = nextDate !== null && (nextDate < visibleStart || nextDate > visibleEnd);

          const promotions: RefinementPromotionAction[] = [];
          if (isOffWeek && nextDate !== null && formattedDate !== null) {
            promotions.push({
              label: `View ${formattedDate}`,
              kind: "jump_calendar_date",
              calendarDate: nextDate,
            });
          }

          if (
            nextDate === null &&
            card.entity_type === "gate" &&
            (target === "primary" || target === "both")
          ) {
            const updatedGate = output.graph.gates[card.entity_id];
            if (
              updatedGate !== undefined &&
              updatedGate.status === "locked" &&
              updatedGate.ball_in_court === "none" &&
              updatedGate.unlock_date === null
            ) {
              return {
                undoLabel: `Clear unlock date for ${title}`,
                refinement: {
                  summary: `Cleared unlock date for "${title}" — gate stays locked in Passive Watch`,
                  targetEntityId: card.entity_id,
                  targetEntityType: "gate",
                  showDatePresets: false,
                  showNoteAction: false,
                  promotions,
                },
              };
            }
          }

          const summary =
            formattedDate !== null
              ? `Moved "${title}" to ${formattedDate}`
              : target === "follow_up"
                ? `Cleared check-in for "${title}"`
                : `Cleared date for "${title}"`;

          return {
            undoLabel:
              formattedDate !== null
                ? `Move ${title} to ${formattedDate}`
                : `Clear date for ${title}`,
            refinement: {
              summary,
              targetEntityId: card.entity_id,
              targetEntityType: card.entity_type,
              showDatePresets: false,
              showNoteAction: false,
              promotions,
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const scheduleExistingTask = useCallback(
    async (taskId: EntityId, date: IsoDate): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, taskId) ?? taskId;
      const result = await commitGraphMutation(
        (g, ctx) => updateTask(g, taskId, { scheduled_date: date }, ctx),
        () => {
          const currentToday = todayRef.current;
          const visibleStart = routeCalendarStartRef.current ?? currentToday;
          const visibleEnd = addIsoDays(visibleStart, 6);
          const formattedDate = formatShortDate(date, currentToday);
          const isOffWeek = date < visibleStart || date > visibleEnd;
          const promotions: RefinementPromotionAction[] = isOffWeek
            ? [
                {
                  label: `View ${formattedDate}`,
                  kind: "jump_calendar_date",
                  calendarDate: date,
                },
              ]
            : [];
          return {
            undoLabel: `Schedule ${title}`,
            refinement: {
              summary: `Scheduled "${title}" for ${formattedDate}`,
              targetEntityId: taskId,
              targetEntityType: "task",
              showDatePresets: false,
              showNoteAction: false,
              promotions,
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const clearCalendarCheckIn = useCallback(
    async (card: CalendarCard): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, card.entity_id) ?? card.title;
      const result = await commitGraphMutation(
        (g, ctx): Result<{ readonly graph: CasaOpsGraph }, DomainError> =>
          card.entity_type === "task"
            ? updateTask(g, card.entity_id, { follow_up_date: null }, ctx)
            : updateGate(g, card.entity_id, { follow_up_date: null }, ctx),
        () => ({
          undoLabel: `Clear check-in for ${title}`,
          refinement: {
            summary: `Cleared check-in date for "${title}" — item stays open`,
            targetEntityId: card.entity_id,
            targetEntityType: card.entity_type,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const hasLayer4ModalOpen = captureContext !== null || discoveryExpansionTaskId !== null;
  const resolvedOnExpandDiscovery = dependencies.onExpandDiscovery ?? openDiscoveryExpansion;

  const contextValue = useMemo<CasaOpsAppContextValue>(
    () => ({
      bootStatus,
      bootError,
      activeStorage,
      mediaStore: activeMediaStore,
      mediaRevision,
      localEditSeq,
      graph: effectiveGraph,
      derived,
      today,
      clock: getClock,
      idGenerator: getNextId,
      revision,
      meta,
      freshness,
      persistenceMode,
      isEmpty,
      unsavedState,
      databaseVersionChanged,
      errorNotice,
      dismissErrorNotice,
      isDemoActive,
      isDemoBannerDismissed,
      isUnmodifiedDemo,
      dismissDemoBanner,
      preImportBackup,
      route: router.route,
      drawerStack: router.drawerStack,
      graphFocusStack: router.graphFocusStack,
      drawerScrollTarget,
      isDrawerDirty,
      setDrawerDirty: setIsDrawerDirty,
      lastExternalSyncSeq,
      lastLocalDeletedIds,
      navigatePillar: router.navigatePillar,
      navigateFocusSegment: router.navigateFocusSegment,
      navigateFocusQueues: router.navigateFocusQueues,
      navigateFocusCalendar: router.navigateFocusCalendar,
      setCalendarStart: router.setCalendarStart,
      navigateExplorePerspective: router.navigateExplorePerspective,
      navigateToBlueprintMap: router.navigateToBlueprintMap,
      navigateToSpacesList: router.navigateToSpacesList,
      blueprintPickEntityId,
      startLinkOnMap,
      clearLinkOnMap,
      navigateToGraph: router.navigateToGraph,
      pushGraphFocus: router.pushGraphFocus,
      popGraphFocus: router.popGraphFocus,
      setGraphFocus: router.setGraphFocus,
      setGraphMode: router.setGraphMode,
      pruneGraphFocusIds: router.pruneGraphFocusIds,
      inspectEntity,
      pushInspectEntity,
      popInspectEntity,
      closeInspectEntity,
      clearDrawerScrollTarget,
      focusSession,
      updateFocusSession,
      exploreSession,
      updateExploreSession,
      filterFocusToSpace,
      quickSearchOpen,
      quickSearchOptions,
      openQuickSearch,
      closeQuickSearch,
      importModalOpen,
      importModalMode,
      openImportModal,
      openImportMediaOnlyModal,
      closeImportModal,
      captureContext,
      openCapture,
      closeCapture,
      discoveryExpansionTaskId,
      openDiscoveryExpansion,
      closeDiscoveryExpansion,
      hasLayer4ModalOpen,
      bulkWireModal,
      openBulkWireModal,
      closeBulkWireModal,
      deleteEntityModalId,
      openDeleteEntityModal,
      closeDeleteEntityModal,
      createModal,
      openCreateModal,
      closeCreateModal,
      specsPreviewTarget,
      openSpecsPreview,
      closeSpecsPreview,
      refinement,
      refinementAutoDismissMs,
      dismissRefinement,
      isRefinementNoteFocused,
      setRefinementNoteFocused: setIsRefinementNoteFocused,
      restoredTimelineDraft,
      clearRestoredTimelineDraft,
      restoredRefinementNote,
      clearRestoredRefinementNote,
      pendingDialog,
      closePendingDialog,
      copyText,
      ...(dependencies.onViewInGraph !== undefined
        ? { onViewInGraph: dependencies.onViewInGraph }
        : {}),
      onExpandDiscovery: resolvedOnExpandDiscovery,
      commitAtomicGraphChange,
      completeOrUnlock,
      setTaskOrDeliverableInProgress,
      reopenEntity,
      handOffEntity,
      takeTurnEntity,
      setEntityBallInCourt,
      setEntityParent,
      updateCheckInDates,
      updateGateUnlockDate,
      switchDiscoveryFulfillsToPrerequisite,
      unlinkDiscoveryFulfills,
      addNoteToEntity,
      undoRefinementNote,
      dismissCancellationReviewItem,
      dismissAllCancellationReviews,
      resumeDeferredTargets,
      requestDeferEntity,
      confirmDeferEntity,
      requestCancelEntity,
      confirmCancelEntity,
      linkContactToEntity,
      unlinkContactFromEntity,
      updateBundleVendorRole,
      rejectOtherBundleCandidates,
      updateEntityTitle,
      updateSpaceFields,
      updateGateFields,
      updateDeliverableFields,
      updateTaskFields,
      updateBundleFields,
      updateContactFields,
      addDependencyEdge,
      removeDependencyEdge,
      addFulfillsEdge,
      removeFulfillsEdge,
      addAdvancesEdge,
      removeAdvancesEdge,
      addInSpaceEdge,
      removeInSpaceEdge,
      addInBundleEdge,
      removeInBundleEdge,
      addRelationshipEdges,
      addSpaceSpec,
      updateSpaceSpec,
      removeSpaceSpec,
      commitBulkWireGateToBundle,
      deleteEntityWithPolicy,
      updateFixtureFields,
      addTargetsEdge,
      removeTargetsEdge,
      putBlueprintMedia,
      addBlueprintFloor,
      replaceBlueprintFloorMedia,
      applyBlueprintDetection,
      renameBlueprintFloor,
      reorderBlueprintFloors,
      deleteBlueprintFloor,
      confirmBlueprintRegion,
      rejectBlueprintRegion,
      keepBlueprintRegion,
      acceptAllBlueprintReview,
      updateBlueprintRegionGeometry,
      updateBlueprintRegionMeta,
      deleteBlueprintRegion,
      createDrawnBlueprintRoom,
      createDrawnBlueprintComponent,
      bindBlueprintRoomToSpace,
      createFixtureForBlueprintRegion,
      moveBlueprintFixtureToSpace,
      applyBlueprintMapLink,
      addBlueprintWorkOnFixture,
      createSpaceEntity,
      createBundleEntity,
      createContactEntity,
      createFallbackEntity,
      undoLastAction,
      loadSampleHousehold,
      estimateBackupMediaExport,
      exportBackupJson,
      exportRawRecoveryJson,
      dismissBackupNudge,
      previewImportJson,
      commitImportJson,
      importMediaOnlyJson,
      requestRestorePreImportBackup,
      confirmRestorePreImportBackup,
      clearSampleData,
      requestClearLocalData,
      confirmClearLocalData,
      retrySaveUnsaved,
      downloadUnsavedBackup,
      requestDiscardUnsaved,
      confirmDiscardUnsaved,
      reloadFromStorage,
      reminderPrefs,
      reminderLedger,
      reminderEvaluation,
      reminderPermission: remindersLifecycle.permission,
      reminderStatusMessage: remindersLifecycle.statusMessage,
      reminderSettingsOpen,
      reminderSettingsTriggerRef,
      openReminderSettings,
      closeReminderSettings,
      updateReminderPrefs,
      toggleBrowserAlerts: remindersLifecycle.toggleBrowserAlerts,
      sendTestBrowserAlert: remindersLifecycle.sendTestBrowserAlert,
      dismissDailyReminderBanner,
      setInitialSyncLoading,
      rescheduleCalendarCard,
      scheduleExistingTask,
      clearCalendarCheckIn,
    }),
    [
      acceptAllBlueprintReview,
      activeMediaStore,
      activeStorage,
      addAdvancesEdge,
      addBlueprintFloor,
      addBlueprintWorkOnFixture,
      addDependencyEdge,
      addFulfillsEdge,
      addInBundleEdge,
      addInSpaceEdge,
      addNoteToEntity,
      addRelationshipEdges,
      addSpaceSpec,
      addTargetsEdge,
      applyBlueprintDetection,
      applyBlueprintMapLink,
      bindBlueprintRoomToSpace,
      blueprintPickEntityId,
      bootError,
      bootStatus,
      bulkWireModal,
      captureContext,
      clearCalendarCheckIn,
      clearDrawerScrollTarget,
      clearLinkOnMap,
      clearRestoredRefinementNote,
      clearRestoredTimelineDraft,
      clearSampleData,
      closeBulkWireModal,
      closeCapture,
      closeCreateModal,
      closeDeleteEntityModal,
      closeDiscoveryExpansion,
      closeImportModal,
      closeInspectEntity,
      closePendingDialog,
      closeQuickSearch,
      closeReminderSettings,
      closeSpecsPreview,
      commitAtomicGraphChange,
      commitBulkWireGateToBundle,
      commitImportJson,
      completeOrUnlock,
      confirmBlueprintRegion,
      confirmCancelEntity,
      confirmClearLocalData,
      confirmDeferEntity,
      confirmDiscardUnsaved,
      confirmRestorePreImportBackup,
      copyText,
      createBundleEntity,
      createContactEntity,
      createDrawnBlueprintComponent,
      createDrawnBlueprintRoom,
      createFallbackEntity,
      createFixtureForBlueprintRegion,
      createModal,
      createSpaceEntity,
      databaseVersionChanged,
      deleteBlueprintFloor,
      deleteBlueprintRegion,
      deleteEntityModalId,
      deleteEntityWithPolicy,
      dependencies.onViewInGraph,
      derived,
      discoveryExpansionTaskId,
      dismissAllCancellationReviews,
      dismissBackupNudge,
      dismissCancellationReviewItem,
      dismissDailyReminderBanner,
      dismissDemoBanner,
      dismissErrorNotice,
      dismissRefinement,
      downloadUnsavedBackup,
      drawerScrollTarget,
      effectiveGraph,
      errorNotice,
      estimateBackupMediaExport,
      exploreSession,
      exportBackupJson,
      exportRawRecoveryJson,
      filterFocusToSpace,
      focusSession,
      freshness,
      getClock,
      getNextId,
      handOffEntity,
      hasLayer4ModalOpen,
      importMediaOnlyJson,
      importModalMode,
      importModalOpen,
      inspectEntity,
      isDemoActive,
      isDemoBannerDismissed,
      isDrawerDirty,
      isEmpty,
      isRefinementNoteFocused,
      isUnmodifiedDemo,
      keepBlueprintRegion,
      lastExternalSyncSeq,
      lastLocalDeletedIds,
      linkContactToEntity,
      loadSampleHousehold,
      localEditSeq,
      mediaRevision,
      meta,
      moveBlueprintFixtureToSpace,
      openBulkWireModal,
      openCapture,
      openCreateModal,
      openDeleteEntityModal,
      openDiscoveryExpansion,
      openImportMediaOnlyModal,
      openImportModal,
      openQuickSearch,
      openReminderSettings,
      openSpecsPreview,
      pendingDialog,
      persistenceMode,
      popInspectEntity,
      preImportBackup,
      previewImportJson,
      pushInspectEntity,
      putBlueprintMedia,
      quickSearchOpen,
      quickSearchOptions,
      refinement,
      refinementAutoDismissMs,
      rejectBlueprintRegion,
      rejectOtherBundleCandidates,
      reloadFromStorage,
      reminderEvaluation,
      reminderLedger,
      reminderPrefs,
      reminderSettingsOpen,
      reminderSettingsTriggerRef,
      remindersLifecycle.permission,
      remindersLifecycle.sendTestBrowserAlert,
      remindersLifecycle.statusMessage,
      remindersLifecycle.toggleBrowserAlerts,
      removeAdvancesEdge,
      removeDependencyEdge,
      removeFulfillsEdge,
      removeInBundleEdge,
      removeInSpaceEdge,
      removeSpaceSpec,
      removeTargetsEdge,
      renameBlueprintFloor,
      reorderBlueprintFloors,
      reopenEntity,
      replaceBlueprintFloorMedia,
      requestCancelEntity,
      requestClearLocalData,
      requestDeferEntity,
      requestDiscardUnsaved,
      requestRestorePreImportBackup,
      rescheduleCalendarCard,
      resolvedOnExpandDiscovery,
      restoredRefinementNote,
      restoredTimelineDraft,
      resumeDeferredTargets,
      retrySaveUnsaved,
      revision,
      router.drawerStack,
      router.graphFocusStack,
      router.navigateExplorePerspective,
      router.navigateFocusCalendar,
      router.navigateFocusQueues,
      router.navigateFocusSegment,
      router.navigatePillar,
      router.navigateToBlueprintMap,
      router.navigateToGraph,
      router.navigateToSpacesList,
      router.popGraphFocus,
      router.pruneGraphFocusIds,
      router.pushGraphFocus,
      router.route,
      router.setCalendarStart,
      router.setGraphFocus,
      router.setGraphMode,
      scheduleExistingTask,
      setEntityBallInCourt,
      setEntityParent,
      setTaskOrDeliverableInProgress,
      specsPreviewTarget,
      startLinkOnMap,
      switchDiscoveryFulfillsToPrerequisite,
      takeTurnEntity,
      today,
      undoLastAction,
      undoRefinementNote,
      unlinkContactFromEntity,
      unlinkDiscoveryFulfills,
      unsavedState,
      updateBlueprintRegionGeometry,
      updateBlueprintRegionMeta,
      updateBundleFields,
      updateBundleVendorRole,
      updateCheckInDates,
      updateContactFields,
      updateDeliverableFields,
      updateEntityTitle,
      updateExploreSession,
      updateFixtureFields,
      updateFocusSession,
      updateGateFields,
      updateGateUnlockDate,
      updateReminderPrefs,
      updateSpaceFields,
      updateSpaceSpec,
      updateTaskFields,
    ],
  );

  return <CasaOpsAppContext.Provider value={contextValue}>{children}</CasaOpsAppContext.Provider>;
}

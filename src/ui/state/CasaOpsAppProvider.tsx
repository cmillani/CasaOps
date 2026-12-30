import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type BackupFreshnessState,
  type BackupMetadata,
  buildBrowserNotificationBatch,
  type CasaOpsGraph,
  createEmptyGraph,
  createSnapshotEnvelope,
  type DomainError,
  type EntityId,
  evaluateBackupFreshness,
  evaluateReminders,
  hasEntityId,
  type IsoDate,
  type IsoTimestamp,
  type MutationContext,
  type PersistenceMode,
  type ReminderPreferences,
  type Result,
  referencedMediaIds,
} from "../../domain";
import {
  type BlueprintMediaStore,
  type CasaOpsPayloadSummary,
  cleanupOrphanedMedia,
  createCasaOpsMemoryStorage,
  InMemoryBlueprintMediaStore,
  type PreImportBackupSummary,
  type ReminderDailyLedger,
  readReminderLedger,
  readReminderPreferences,
  type StorageAdapter,
  type StorageError,
} from "../../storage";
import { OccurrenceNotePopoverHost } from "../components/OccurrenceNotePopover";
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
import { useRemindersLifecycle } from "../reminders/useRemindersLifecycle";
import { useHashRouter } from "../routing/hashRouter";
import {
  type CasaOpsProviderRuntime,
  DATABASE_VERSION_CHANGE_MESSAGE,
  DEFAULT_REFINEMENT_AUTO_DISMISS_MS,
  defaultClock,
  defaultCopyText,
  defaultDownloadFile,
  defaultIdGenerator,
  deriveSafeGraphState,
  EMPTY_BACKUP_METADATA,
  formatDomainError,
  isGraphEmpty,
  mapBootErrorToStatus,
  REVISION_CONFLICT_MESSAGE,
  resolveLoadedBootStatus,
  UNSUPPORTED_SCHEMA_WRITE_MESSAGE,
  type UndoSnapshot,
} from "./appProviderRuntime";
import {
  type AtomicCommitFeedback,
  type AtomicCommitResult,
  type BootStatus,
  type BulkWireModalState,
  type CaptureContext,
  CasaOpsAppContext,
  type CasaOpsAppContextValue,
  type CasaOpsRuntimeDependencies,
  type CreateEntityModalState,
  type DrawerScrollTarget,
  getUnsavedStateCopy,
  type ImportBackupModalMode,
  type PendingDialogState,
  type QuickSearchOpenOptions,
  type RefinementState,
  type RestoredRefinementNote,
  type RestoredTimelineDraft,
  type SpecsPreviewTarget,
  type UnsavedState,
  useIsDesktop,
} from "./context";
import { type DemoFlagRecord, readDemoFlag, writeDemoFlag } from "./sampleHousehold";
import { useBackupAndStorageActions } from "./useBackupAndStorageActions";
import { useBlueprintActions } from "./useBlueprintActions";
import { useCalendarAndReminderActions } from "./useCalendarAndReminderActions";
import { useEntityCrudActions } from "./useEntityCrudActions";
import { useRecurrenceActions } from "./useRecurrenceActions";
import { useTodayDate } from "./useTodayDate";
import { useWorkflowActions } from "./useWorkflowActions";

function clearRefinementUndoFlags(state: RefinementState): RefinementState {
  return { ...state, canUndo: false, undoLabel: null, canUndoNote: false, flipUndoLabel: null };
}

export interface CasaOpsAppProviderProps {
  readonly dependencies: CasaOpsRuntimeDependencies;
  readonly children: React.ReactNode;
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
    const retainedIds = new Set<EntityId>([
      ...pendingMediaPutIdsRef.current,
      ...(undoSnapshotRef.current !== null
        ? referencedMediaIds(undoSnapshotRef.current.previousGraph)
        : []),
      ...(preImportBackupRef.current?.summary?.referenced_media_ids ?? []),
    ]);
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
            const clearedUndo = clearRefinementUndoFlags(activeRefinement);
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
            const preserved = clearRefinementUndoFlags(activeRefinement);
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
            const clearedUndo = clearRefinementUndoFlags(refinementRef.current);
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

  const runtime: CasaOpsProviderRuntime = {
    router,
    activeStorageRef,
    mediaStoreRef,
    clockRef,
    localDateClockRef,
    idGeneratorRef,
    downloadFileRef,
    effectiveGraphRef,
    revisionRef,
    metaRef,
    bootStatusRef,
    unsavedStateRef,
    databaseVersionChangedRef,
    todayRef,
    preImportBackupRef,
    refinementRef,
    drawerStackRef,
    routeInspectIdRef,
    routeCalendarStartRef,
    reminderSettingsOpenRef,
    reminderSettingsTriggerRefCurrent,
    fallbackReminderTriggerRef,
    undoSnapshotRef,
    pendingMediaPutIdsRef,
    restoredTimelineSeqRef,
    restoredRefinementNoteSeqRef,
    loadSeqRef,
    mountedRef,
    setBootStatus,
    setBootError,
    setPersistedGraph,
    setRevision,
    setMeta,
    setUnsavedState,
    setErrorNotice,
    setDemoFlag,
    setIsDemoBannerDismissed,
    setPreImportBackup,
    setLocalEditSeq,
    setLastExternalSyncSeq,
    setLastLocalDeletedIds,
    setDeleteEntityModalId,
    setRefinement,
    setIsRefinementNoteFocused,
    setRestoredTimelineDraft,
    setRestoredRefinementNote,
    setPendingDialog,
    setReminderPrefs,
    setReminderLedger,
    setReminderSettingsOpen,
    setReminderSettingsTriggerRef,
    bumpMediaRevision,
    sweepOrphanedMedia,
    nextRefinementId,
    pruneForGraph,
    refreshPreImportSummary,
    loadFromAdapter,
    makeMutationContext,
    commitGraphMutation,
    closeInspectEntity,
  };

  const isEmpty = useMemo(() => isGraphEmpty(effectiveGraph), [effectiveGraph]);
  const isDemoActive = demoFlag !== null && !isEmpty;
  const isUnmodifiedDemo =
    demoFlag !== null && !isEmpty && revision === demoFlag.revision && unsavedState === null;

  const {
    completeOrUnlock,
    setTaskOrDeliverableInProgress,
    reopenEntity,
    handOffEntity,
    takeTurnEntity,
    updateCheckInDates,
    addNoteToEntity,
    undoRefinementNote,
    dismissCancellationReviewItem,
    dismissAllCancellationReviews,
    resumeDeferredTargets,
    confirmDeferEntity,
    requestDeferEntity,
    confirmCancelEntity,
    requestCancelEntity,
    setEntityBallInCourt,
    updateGateUnlockDate,
    switchDiscoveryFulfillsToPrerequisite,
    unlinkDiscoveryFulfills,
    undoLastAction,
  } = useWorkflowActions(runtime, commitAtomicGraphChange);

  const {
    setEntityParent,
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
    createSpaceEntity,
    createBundleEntity,
    createContactEntity,
  } = useEntityCrudActions(runtime);

  const {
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
  } = useBlueprintActions(runtime);

  const {
    loadSampleHousehold,
    downloadUnsavedBackup,
    estimateBackupMediaExport,
    exportBackupJson,
    exportRawRecoveryJson,
    dismissBackupNudge,
    previewImportJson,
    commitImportJson,
    importMediaOnlyJson,
    confirmRestorePreImportBackup,
    requestRestorePreImportBackup,
    confirmClearLocalData,
    requestClearLocalData,
    clearSampleData,
    retrySaveUnsaved,
    requestDiscardUnsaved,
    confirmDiscardUnsaved,
    reloadFromStorage,
  } = useBackupAndStorageActions(runtime, isUnmodifiedDemo);

  const {
    updateReminderPrefs,
    updateReminderLedger,
    dismissDailyReminderBanner,
    openReminderSettings,
    closeReminderSettings,
    navigateToCalendarFromReminder,
    rescheduleCalendarCard,
    scheduleExistingTask,
    clearCalendarCheckIn,
  } = useCalendarAndReminderActions(runtime);
  const recurrence = useRecurrenceActions(runtime);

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

  const reminderEvaluation = useMemo(
    () => evaluateReminders(effectiveGraph, derived, today, reminderPrefs),
    [effectiveGraph, derived, today, reminderPrefs],
  );

  const isGraphReadyForReminders =
    (bootStatus === "ready" || bootStatus === "volatile_ready") && !isEmpty;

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
      navigateFocusRoutines: router.navigateFocusRoutines,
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
      ...recurrence.actions,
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
      recurrence.actions,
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
      router.navigateFocusRoutines,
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

  return (
    <CasaOpsAppContext.Provider value={contextValue}>
      {children}
      <OccurrenceNotePopoverHost
        graph={effectiveGraph}
        target={recurrence.occurrenceNoteTarget}
        onEditNote={recurrence.actions.editRecurringOccurrenceNote}
        onClose={recurrence.closeOccurrenceNotePopover}
      />
    </CasaOpsAppContext.Provider>
  );
}

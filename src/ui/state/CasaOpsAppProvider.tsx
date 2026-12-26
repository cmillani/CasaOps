import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type AnyNodeStatus,
  addFulfills,
  addHasContact,
  addInBundle,
  addInSpace,
  addTimelineNote,
  type BackupFreshnessState,
  type BackupMetadata,
  type CasaOpsGraph,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSnapshotEnvelope,
  createTask,
  type DerivedGraphState,
  type DomainError,
  deriveGraphState,
  dismissCancellationReview,
  type EntityId,
  type ExecutionType,
  err,
  evaluateBackupFreshness,
  flipBallInCourt,
  formatSnapshotForExport,
  type GateBallInCourt,
  getEntityTitle,
  getEntityType,
  hasEntityId,
  type IsoDate,
  type IsoTimestamp,
  type MutationContext,
  ok,
  type PersistenceMode,
  type Priority,
  type Result,
  removeHasContact,
  simulateCancellationImpact,
  simulateDeferralImpact,
  type TransitionStatusOutput,
  transitionStatus,
  updateBundle,
  updateContact,
  updateDeliverable,
  updateGate,
  updateSpace,
  updateTask,
} from "../../domain";
import {
  type CasaOpsPayloadSummary,
  createCasaOpsMemoryStorage,
  type ImportPreview,
  type PreImportBackupSummary,
  type StorageAdapter,
  type StorageError,
} from "../../storage";
import {
  clearDoNowFilters,
  type FocusUiSessionState,
  loadFocusSessionState,
  pruneFocusFilters,
  saveFocusSessionState,
} from "../focus/filters";
import { useHashRouter } from "../routing/hashRouter";
import {
  type BootStatus,
  type CaptureContext,
  CasaOpsAppContext,
  type CasaOpsAppContextValue,
  type CasaOpsRuntimeDependencies,
  type DrawerScrollTarget,
  type PendingDialogState,
  type QuickSearchOpenOptions,
  type RefinementPromotionAction,
  type RefinementState,
  type UnsavedState,
  useIsDesktop,
} from "./context";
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

const UNSAVED_REMOTE_CONFLICT_MESSAGE =
  "Another tab saved newer changes while storage was full — download an unsaved backup or discard & reload.";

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
  const [focusSession, setFocusSession] = useState<FocusUiSessionState>(() =>
    loadFocusSessionState(),
  );
  const [quickSearchOpen, setQuickSearchOpen] = useState<boolean>(false);
  const [quickSearchOptions, setQuickSearchOptions] = useState<QuickSearchOpenOptions>({});
  const [importModalOpen, setImportModalOpen] = useState<boolean>(false);
  const [captureContext, setCaptureContext] = useState<CaptureContext | null>(null);
  const [refinement, setRefinement] = useState<RefinementState | null>(null);
  const [isRefinementNoteFocused, setIsRefinementNoteFocused] = useState<boolean>(false);
  const [pendingDialog, setPendingDialog] = useState<PendingDialogState | null>(null);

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

  const undoSnapshotRef = useRef<UndoSnapshot | null>(null);
  const refinementSeqRef = useRef<number>(0);
  const loadSeqRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);
  const pruneInspectIdsRef = useRef(router.pruneInspectIds);
  pruneInspectIdsRef.current = router.pruneInspectIds;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (fallbackCreatedInternallyRef.current !== null) {
        fallbackCreatedInternallyRef.current.close();
        fallbackCreatedInternallyRef.current = null;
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
      options?: { readonly isExternalSync?: boolean },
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

      if (isGraphEmpty(nextGraph)) {
        writeDemoFlag(null);
        setDemoFlag(null);
        setIsDemoBannerDismissed(false);
      } else {
        setDemoFlag(readDemoFlag());
      }

      pruneForGraph(nextGraph);

      if (options?.isExternalSync === true) {
        undoSnapshotRef.current = null;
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
            promotions: [],
          };
          refinementRef.current = notice;
          setRefinement(notice);
        }
      }

      await refreshPreImportSummary(adapter);
      return nextGraph;
    },
    [nextRefinementId, pruneForGraph, refreshPreImportSummary],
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

      if (event.type === "SNAPSHOT_UPDATED" || event.type === "STORAGE_CLEARED") {
        if (unsavedStateRef.current !== null) {
          const nextUnsaved: UnsavedState = {
            ...unsavedStateRef.current,
            pendingRemoteRevision: event.revision,
          };
          unsavedStateRef.current = nextUnsaved;
          setUnsavedState(nextUnsaved);
          setErrorNotice(
            "Browser storage is full, and another tab saved newer changes — download an unsaved backup or discard & reload.",
          );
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
        readonly refinement: Omit<RefinementState, "id" | "canUndo" | "undoLabel"> | null;
      },
    ): Promise<{ readonly ok: true; readonly output: TOutput } | { readonly ok: false }> => {
      if (databaseVersionChangedRef.current) {
        setErrorNotice(DATABASE_VERSION_CHANGE_MESSAGE);
        return { ok: false };
      }

      if (bootStatusRef.current === "recovery_unsupported") {
        setErrorNotice(UNSUPPORTED_SCHEMA_WRITE_MESSAGE);
        return { ok: false };
      }

      const now = clockRef.current();
      const currentToday = todayRef.current;
      const previousGraph = effectiveGraphRef.current;
      const ctx = makeMutationContext(now);
      const mutated = mutate(previousGraph, ctx, currentToday);

      if (!mutated.ok) {
        setErrorNotice(formatDomainError(mutated.error));
        return { ok: false };
      }

      const nextGraph = mutated.value.graph;
      const adapter = activeStorageRef.current;
      const saved = await adapter.save(createSnapshotEnvelope(nextGraph, now), {
        expected_revision: revisionRef.current,
        now,
      });

      if (!mountedRef.current) {
        return { ok: false };
      }

      if (!saved.ok) {
        if (saved.error.code === "QUOTA_EXCEEDED" || saved.error.code === "STORAGE_UNAVAILABLE") {
          const nextUnsaved: UnsavedState = {
            graph: nextGraph,
            pendingRemoteRevision: unsavedStateRef.current?.pendingRemoteRevision ?? null,
          };
          unsavedStateRef.current = nextUnsaved;
          effectiveGraphRef.current = nextGraph;
          setUnsavedState(nextUnsaved);
          const nextStatus = resolveLoadedBootStatus(nextGraph, adapter.persistence_mode);
          bootStatusRef.current = nextStatus;
          setBootStatus(nextStatus);
          setErrorNotice(
            saved.error.code === "QUOTA_EXCEEDED"
              ? "Browser storage is full — your latest change is not saved locally."
              : "Browser storage is unavailable — download an unsaved backup to keep your latest change.",
          );
          return { ok: false };
        }

        if (saved.error.code === "REVISION_CONFLICT") {
          undoSnapshotRef.current = null;
          if (refinementRef.current !== null) {
            const clearedUndo: RefinementState = {
              ...refinementRef.current,
              canUndo: false,
              undoLabel: null,
            };
            refinementRef.current = clearedUndo;
            setRefinement(clearedUndo);
          }

          if (unsavedStateRef.current !== null) {
            const nextUnsaved: UnsavedState = {
              graph: nextGraph,
              pendingRemoteRevision:
                saved.error.actual_revision ?? unsavedStateRef.current.pendingRemoteRevision,
            };
            unsavedStateRef.current = nextUnsaved;
            effectiveGraphRef.current = nextGraph;
            setUnsavedState(nextUnsaved);
            setErrorNotice(UNSAVED_REMOTE_CONFLICT_MESSAGE);
            return { ok: false };
          }

          await loadFromAdapter(adapter);
          setErrorNotice(REVISION_CONFLICT_MESSAGE);
          return { ok: false };
        }

        setErrorNotice(saved.error.message);
        return { ok: false };
      }

      unsavedStateRef.current = null;
      setUnsavedState(null);
      setPersistedGraph(nextGraph);
      effectiveGraphRef.current = nextGraph;
      revisionRef.current = saved.value.revision;
      setRevision(saved.value.revision);
      metaRef.current = saved.value.meta;
      setMeta(saved.value.meta);
      setErrorNotice(null);

      const nextStatus = resolveLoadedBootStatus(nextGraph, adapter.persistence_mode);
      bootStatusRef.current = nextStatus;
      setBootStatus(nextStatus);

      pruneForGraph(nextGraph);

      const feedback = buildFeedback(mutated.value, previousGraph);
      const shouldPreserveChain =
        feedback.preserveRefinementChain === true && undoSnapshotRef.current !== null;

      if (!shouldPreserveChain) {
        if (feedback.undoLabel !== null) {
          undoSnapshotRef.current = { previousGraph, label: feedback.undoLabel };
        } else {
          undoSnapshotRef.current = null;
        }
      }

      if (feedback.refinement !== null) {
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
      }

      return { ok: true, output: mutated.value };
    },
    [loadFromAdapter, makeMutationContext, nextRefinementId, pruneForGraph],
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
  const openImportModal = useCallback(() => setImportModalOpen(true), []);
  const closeImportModal = useCallback(() => setImportModalOpen(false), []);
  const openCapture = useCallback((context?: CaptureContext) => {
    setCaptureContext(context ?? {});
  }, []);
  const closeCapture = useCallback(() => setCaptureContext(null), []);
  const dismissRefinement = useCallback(() => {
    refinementRef.current = null;
    setRefinement(null);
    setIsRefinementNoteFocused(false);
  }, []);
  const closePendingDialog = useCallback(() => setPendingDialog(null), []);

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
        (g, ctx) => flipBallInCourt(g, entityId, "me", ctx),
        () => ({
          undoLabel: `Move ${title} to My Turn`,
          refinement: {
            summary: `Moved ${title} to My Turn`,
            targetEntityId: entityId,
            targetEntityType: entityType,
            showDatePresets: false,
            showNoteAction: true,
            promotions: [],
          },
        }),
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
              refinement: {
                summary,
                targetEntityId: activeRefinement.targetEntityId,
                targetEntityType: activeRefinement.targetEntityType,
                showDatePresets: activeRefinement.showDatePresets,
                showNoteAction: activeRefinement.showNoteAction,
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
    async (entityId: EntityId, text: string): Promise<boolean> => {
      const trimmed = text.trim();
      if (trimmed.length === 0) {
        return false;
      }

      const currentGraph = effectiveGraphRef.current;
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;
      const activeRefinement = refinementRef.current;
      const isSameRefinementChain =
        activeRefinement !== null &&
        activeRefinement.targetEntityId === entityId &&
        undoSnapshotRef.current !== null;

      const result = await commitGraphMutation(
        (g, ctx) => addTimelineNote(g, entityId, trimmed, ctx),
        () => {
          if (isSameRefinementChain && activeRefinement !== null) {
            return {
              undoLabel: undoSnapshotRef.current?.label ?? `Add note to ${title}`,
              preserveRefinementChain: true,
              refinement: {
                summary: `Note added · ${title}`,
                targetEntityId: activeRefinement.targetEntityId,
                targetEntityType: activeRefinement.targetEntityType,
                showDatePresets: activeRefinement.showDatePresets,
                showNoteAction: activeRefinement.showNoteAction,
                promotions: activeRefinement.promotions,
              },
            };
          }

          return {
            undoLabel: `Add note to ${title}`,
            refinement: {
              summary: `Note added · ${title}`,
              targetEntityId: entityId,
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

      const result = await commitGraphMutation(
        (g, ctx, currentToday) => transitionStatus(g, entityId, "deferred", ctx, currentToday),
        () => ({
          undoLabel: `Defer ${title}`,
          refinement: {
            summary: `Deferred ${title}`,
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

  const linkContactToEntity = useCallback(
    async (entityId: EntityId, contactId: EntityId): Promise<boolean> => {
      const contactName = effectiveGraphRef.current.contacts[contactId]?.name ?? contactId;
      const result = await commitGraphMutation(
        (g) => addHasContact(g, entityId, contactId, null),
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
      readonly spaceId?: EntityId | null;
      readonly bundleId?: EntityId | null;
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

    const result = await commitGraphMutation(
      () => ok({ graph: snapshot.previousGraph }),
      () => ({
        undoLabel: null,
        refinement: {
          summary: "Undone",
          targetEntityId: null,
          targetEntityType: null,
          showDatePresets: false,
          showNoteAction: false,
          promotions: [],
        },
      }),
    );
    return result.ok;
  }, [commitGraphMutation]);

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
    return true;
  }, [loadFromAdapter, pruneForGraph]);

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

  const exportBackupJson = useCallback(async (): Promise<boolean> => {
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

    const adapter = activeStorageRef.current;
    const exported = await adapter.exportJson({
      now: clockRef.current(),
      local_date: todayRef.current,
    });

    if (!mountedRef.current) {
      return false;
    }

    if (!exported.ok) {
      setErrorNotice(exported.error.message);
      return false;
    }

    downloadFileRef.current(exported.value.filename, exported.value.json);
    metaRef.current = exported.value.meta;
    setMeta(exported.value.meta);
    revisionRef.current = exported.value.revision;
    setRevision(exported.value.revision);

    const notice: RefinementState = {
      id: nextRefinementId(),
      summary: exported.value.metadata_updated
        ? "Backup downloaded"
        : "Backup downloaded — local backup timestamp will update on next save",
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
  }, [downloadUnsavedBackup, nextRefinementId]);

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
      options: { readonly expectedRevision: number; readonly exportCurrentFirst: boolean },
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
      pruneForGraph(nextGraph);
      await refreshPreImportSummary(adapter);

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
    [loadFromAdapter, nextRefinementId, pruneForGraph, refreshPreImportSummary],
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

    pruneForGraph(nextGraph);
    await refreshPreImportSummary(adapter);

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
  }, [loadFromAdapter, nextRefinementId, pruneForGraph, refreshPreImportSummary]);

  const requestRestorePreImportBackup = useCallback(async (): Promise<boolean> => {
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

    if (summary.kind === "pre_import_backup" && metaRef.current.unexported_change_count > 0) {
      setPendingDialog({
        kind: "rollback",
        unexportedChangeCount: metaRef.current.unexported_change_count,
      });
      return false;
    }

    return confirmRestorePreImportBackup();
  }, [confirmRestorePreImportBackup, refreshPreImportSummary]);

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

    unsavedStateRef.current = null;
    setUnsavedState(null);
    undoSnapshotRef.current = null;
    refinementRef.current = null;
    setRefinement(null);
    setErrorNotice(null);
    writeDemoFlag(null);
    setDemoFlag(null);
    setIsDemoBannerDismissed(false);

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
        setErrorNotice(UNSAVED_REMOTE_CONFLICT_MESSAGE);
      } else {
        setErrorNotice(saved.error.message);
      }
      return false;
    }

    unsavedStateRef.current = null;
    setUnsavedState(null);
    setPersistedGraph(dirty.graph);
    effectiveGraphRef.current = dirty.graph;
    revisionRef.current = saved.value.revision;
    setRevision(saved.value.revision);
    metaRef.current = saved.value.meta;
    setMeta(saved.value.meta);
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

  const reloadFromStorage = useCallback(async (): Promise<void> => {
    await loadFromAdapter(activeStorageRef.current);
  }, [loadFromAdapter]);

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

  const contextValue = useMemo<CasaOpsAppContextValue>(
    () => ({
      bootStatus,
      bootError,
      graph: effectiveGraph,
      derived,
      today,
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
      drawerScrollTarget,
      navigatePillar: router.navigatePillar,
      navigateFocusSegment: router.navigateFocusSegment,
      inspectEntity,
      pushInspectEntity,
      popInspectEntity,
      closeInspectEntity,
      clearDrawerScrollTarget,
      focusSession,
      updateFocusSession,
      filterFocusToSpace,
      quickSearchOpen,
      quickSearchOptions,
      openQuickSearch,
      closeQuickSearch,
      importModalOpen,
      openImportModal,
      closeImportModal,
      captureContext,
      openCapture,
      closeCapture,
      refinement,
      refinementAutoDismissMs,
      dismissRefinement,
      isRefinementNoteFocused,
      setRefinementNoteFocused: setIsRefinementNoteFocused,
      pendingDialog,
      closePendingDialog,
      ...(dependencies.onViewInGraph !== undefined
        ? { onViewInGraph: dependencies.onViewInGraph }
        : {}),
      completeOrUnlock,
      reopenEntity,
      handOffEntity,
      takeTurnEntity,
      updateCheckInDates,
      addNoteToEntity,
      dismissCancellationReviewItem,
      dismissAllCancellationReviews,
      resumeDeferredTargets,
      requestDeferEntity,
      confirmDeferEntity,
      requestCancelEntity,
      confirmCancelEntity,
      linkContactToEntity,
      unlinkContactFromEntity,
      updateEntityTitle,
      createFallbackEntity,
      undoLastAction,
      loadSampleHousehold,
      exportBackupJson,
      exportRawRecoveryJson,
      dismissBackupNudge,
      previewImportJson,
      commitImportJson,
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
    }),
    [
      addNoteToEntity,
      bootError,
      bootStatus,
      captureContext,
      clearDrawerScrollTarget,
      clearSampleData,
      closeCapture,
      closeImportModal,
      closeInspectEntity,
      closePendingDialog,
      closeQuickSearch,
      commitImportJson,
      completeOrUnlock,
      confirmCancelEntity,
      confirmClearLocalData,
      confirmDeferEntity,
      confirmDiscardUnsaved,
      confirmRestorePreImportBackup,
      createFallbackEntity,
      databaseVersionChanged,
      dependencies.onViewInGraph,
      derived,
      dismissAllCancellationReviews,
      dismissBackupNudge,
      dismissCancellationReviewItem,
      dismissDemoBanner,
      dismissErrorNotice,
      dismissRefinement,
      downloadUnsavedBackup,
      drawerScrollTarget,
      effectiveGraph,
      errorNotice,
      exportBackupJson,
      exportRawRecoveryJson,
      filterFocusToSpace,
      focusSession,
      freshness,
      handOffEntity,
      importModalOpen,
      inspectEntity,
      isDemoActive,
      isDemoBannerDismissed,
      isEmpty,
      isRefinementNoteFocused,
      isUnmodifiedDemo,
      linkContactToEntity,
      loadSampleHousehold,
      meta,
      openCapture,
      openImportModal,
      openQuickSearch,
      pendingDialog,
      persistenceMode,
      popInspectEntity,
      preImportBackup,
      previewImportJson,
      pushInspectEntity,
      quickSearchOpen,
      quickSearchOptions,
      refinement,
      refinementAutoDismissMs,
      reloadFromStorage,
      reopenEntity,
      requestCancelEntity,
      requestClearLocalData,
      requestDeferEntity,
      requestDiscardUnsaved,
      requestRestorePreImportBackup,
      resumeDeferredTargets,
      retrySaveUnsaved,
      revision,
      router.drawerStack,
      router.navigateFocusSegment,
      router.navigatePillar,
      router.route,
      takeTurnEntity,
      today,
      undoLastAction,
      unlinkContactFromEntity,
      unsavedState,
      updateCheckInDates,
      updateEntityTitle,
      updateFocusSession,
    ],
  );

  return <CasaOpsAppContext.Provider value={contextValue}>{children}</CasaOpsAppContext.Provider>;
}

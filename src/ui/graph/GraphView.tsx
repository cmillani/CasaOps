import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type CasaOpsGraph, type EntityId, isResolvedNode } from "../../domain";
import type { GraphViewMode } from "../routing/hashRouter";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import {
  applyGroupAsScopeFilter,
  clearGraphScopeFilters,
  loadGraphFilterState,
  pruneGraphFilters,
  saveGraphFilterState,
} from "./filters";
import { computeBottleneckIds, computeFocusHighlight, getTopBottlenecks } from "./focus";
import styles from "./GraphView.module.css";
import { LineageView } from "./LineageView";
import { projectGraphCanvas } from "./projection";
import type { GraphFilterState } from "./types";

const LazyGraphCanvas = React.lazy(() => import("./GraphCanvas"));

export interface GraphViewProps {
  readonly forceMode?: GraphViewMode;
}

interface GraphToastItem {
  readonly id: string;
  readonly kind: "external_delete" | "filter_pruned" | "standalone_auto_hide";
  readonly message: string;
  readonly actionLabel?: string;
}

function buildTitleMap(graph: CasaOpsGraph): Map<EntityId, string> {
  const map = new Map<EntityId, string>();
  for (const space of Object.values(graph.spaces)) {
    map.set(space.id, space.title);
  }
  for (const gate of Object.values(graph.gates)) {
    map.set(gate.id, gate.title);
  }
  for (const deliverable of Object.values(graph.deliverables)) {
    map.set(deliverable.id, deliverable.title);
  }
  for (const task of Object.values(graph.tasks)) {
    map.set(task.id, task.title);
  }
  for (const bundle of Object.values(graph.bundles)) {
    map.set(bundle.id, bundle.title);
  }
  for (const contact of Object.values(graph.contacts)) {
    map.set(contact.id, contact.name);
  }
  return map;
}

function buildResolvedBlockableMap(graph: CasaOpsGraph): Map<EntityId, boolean> {
  const map = new Map<EntityId, boolean>();
  for (const id of Object.keys(graph.gates)) {
    map.set(id, isResolvedNode(graph, id));
  }
  for (const id of Object.keys(graph.deliverables)) {
    map.set(id, isResolvedNode(graph, id));
  }
  for (const id of Object.keys(graph.tasks)) {
    map.set(id, isResolvedNode(graph, id));
  }
  return map;
}

export function GraphView(props?: GraphViewProps): React.JSX.Element {
  const {
    graph,
    derived,
    today,
    route,
    drawerStack,
    graphFocusStack,
    isDrawerDirty,
    lastExternalSyncSeq,
    lastLocalDeletedIds,
    refinement,
    navigatePillar,
    pushGraphFocus,
    popGraphFocus,
    setGraphFocus,
    setGraphMode,
    pruneGraphFocusIds,
    inspectEntity,
    closeInspectEntity,
    openCapture,
    undoLastAction,
  } = useCasaOpsApp();

  const isDesktop = useIsDesktop();
  const effectiveMode: GraphViewMode =
    props?.forceMode ?? route.graphMode ?? (isDesktop ? "canvas" : "lineage");

  const [filters, setFilters] = useState<GraphFilterState>(() => loadGraphFilterState());
  const [pinnedCompletedId, setPinnedCompletedId] = useState<EntityId | null>(null);
  const [toasts, setToasts] = useState<readonly GraphToastItem[]>([]);

  const toastSeqRef = useRef(0);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  const pinnedCompletedIdRef = useRef(pinnedCompletedId);
  pinnedCompletedIdRef.current = pinnedCompletedId;

  const lastKnownTitlesRef = useRef<Map<EntityId, string> | null>(null);
  if (lastKnownTitlesRef.current === null) {
    lastKnownTitlesRef.current = buildTitleMap(graph);
  }

  const prevResolvedMapRef = useRef<Map<EntityId, boolean> | null>(null);
  if (prevResolvedMapRef.current === null) {
    prevResolvedMapRef.current = buildResolvedBlockableMap(graph);
  }

  const lastHandledExternalSyncSeqRef = useRef<number>(lastExternalSyncSeq);
  const prevFocusIdRef = useRef<EntityId | null>(route.graphFocusId);
  const prevInspectIdRef = useRef<EntityId | null>(route.inspectId);

  const dismissToast = useCallback((toastId: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== toastId));
  }, []);

  const pushToast = useCallback(
    (
      kind: GraphToastItem["kind"],
      message: string,
      options?: { readonly actionLabel?: string },
    ) => {
      const id = `graph_toast_${++toastSeqRef.current}`;
      const nextItem: GraphToastItem = {
        id,
        kind,
        message,
        ...(options?.actionLabel !== undefined ? { actionLabel: options.actionLabel } : {}),
      };
      setToasts((prev) => [...prev.filter((item) => item.kind !== kind), nextItem]);
    },
    [],
  );

  // Persist GraphFilterState to sessionStorage (AC-3)
  useEffect(() => {
    saveGraphFilterState(filters);
  }, [filters]);

  // Dismiss standalone auto-hide toast once user explicitly chooses showStandalone
  useEffect(() => {
    if (filters.showStandalone !== null) {
      setToasts((prev) => prev.filter((item) => item.kind !== "standalone_auto_hide"));
    }
  }, [filters.showStandalone]);

  // Ephemeral completion pinning (AC-10)
  useEffect(() => {
    const nextResolvedMap = buildResolvedBlockableMap(graph);
    const prevResolvedMap = prevResolvedMapRef.current ?? nextResolvedMap;

    const currentPinned = pinnedCompletedIdRef.current;

    if (filters.showResolved) {
      if (currentPinned !== null) {
        setPinnedCompletedId(null);
      }
    } else {
      // Detect unresolved -> resolved transition on focused or inspected blockable node
      const candidates: EntityId[] = [];
      if (route.graphFocusId !== null) {
        candidates.push(route.graphFocusId);
      }
      if (route.inspectId !== null && route.inspectId !== route.graphFocusId) {
        candidates.push(route.inspectId);
      }

      let newlyPinned: EntityId | null = null;
      for (const candidateId of candidates) {
        const wasResolved = prevResolvedMap.get(candidateId);
        const isNowResolved = nextResolvedMap.get(candidateId);
        if (wasResolved === false && isNowResolved === true) {
          newlyPinned = candidateId;
          break;
        }
      }

      if (newlyPinned !== null) {
        setPinnedCompletedId(newlyPinned);
      } else if (currentPinned !== null) {
        // Clear if deleted or reopened/undone
        const stillExists = nextResolvedMap.has(currentPinned);
        const stillResolved = nextResolvedMap.get(currentPinned) === true;
        if (!stillExists || !stillResolved) {
          setPinnedCompletedId(null);
        }
      }
    }

    prevResolvedMapRef.current = nextResolvedMap;
  }, [graph, route.graphFocusId, route.inspectId, filters.showResolved]);

  // Clear completion pin when focusing a different node or exiting Focus Mode
  useEffect(() => {
    if (prevFocusIdRef.current !== route.graphFocusId) {
      prevFocusIdRef.current = route.graphFocusId;
      if (
        pinnedCompletedIdRef.current !== null &&
        route.graphFocusId !== pinnedCompletedIdRef.current
      ) {
        setPinnedCompletedId(null);
      }
    }
  }, [route.graphFocusId]);

  // Local vs External Deletion Recovery + stale ?focus= normalization (AC-1, AC-10)
  useEffect(() => {
    const currentTitles = buildTitleMap(graph);
    const prevTitles = lastKnownTitlesRef.current ?? currentTitles;
    const isExternalSync = lastExternalSyncSeq > lastHandledExternalSyncSeqRef.current;
    const localDeletedSet = new Set<EntityId>(lastLocalDeletedIds);
    const entityExists = (id: EntityId): boolean => currentTitles.has(id);

    // 1. Prune Scope filters referencing deleted entities
    const { next: nextFilters, removedIds: removedFilterIds } = pruneGraphFilters(
      filtersRef.current,
      graph,
    );
    if (removedFilterIds.length > 0) {
      setFilters(nextFilters);
    }

    // 2. Prune graphFocusStack and stale/deleted graphFocusId
    const { removedFocusId } = pruneGraphFocusIds(entityExists);
    if (removedFocusId !== null && effectiveMode === "canvas") {
      // On Desktop Map, always clear ?focus= via replaceState when the focused entity is removed
      setGraphFocus(null, { replace: true, clearStack: true });
    }

    // 3. Emit named calm recovery toasts ONLY for external deletions (defer local deletes to #11 Undo bar)
    if (isExternalSync) {
      const externallyDeletedIds: EntityId[] = [];
      for (const [id] of prevTitles.entries()) {
        if (!currentTitles.has(id) && !localDeletedSet.has(id)) {
          externallyDeletedIds.push(id);
        }
      }

      const extFilterIds = removedFilterIds.filter((id) => !localDeletedSet.has(id));
      const extFilterSet = new Set<EntityId>(extFilterIds);

      const prevInspectId = prevInspectIdRef.current;
      const primaryDeletedId: EntityId | null =
        removedFocusId !== null &&
        !localDeletedSet.has(removedFocusId) &&
        prevTitles.has(removedFocusId)
          ? removedFocusId
          : prevInspectId !== null &&
              !currentTitles.has(prevInspectId) &&
              !localDeletedSet.has(prevInspectId) &&
              prevTitles.has(prevInspectId)
            ? prevInspectId
            : null;

      if (primaryDeletedId !== null) {
        const title = prevTitles.get(primaryDeletedId) ?? primaryDeletedId;
        pushToast("external_delete", `“${title}” was deleted — view updated`);
      } else {
        const nonFilterDeleted = externallyDeletedIds.filter((id) => !extFilterSet.has(id));
        if (nonFilterDeleted.length === 1) {
          const singleId = nonFilterDeleted[0];
          if (singleId !== undefined) {
            const title = prevTitles.get(singleId) ?? singleId;
            pushToast("external_delete", `“${title}” was deleted — view updated`);
          }
        } else if (nonFilterDeleted.length > 1) {
          pushToast(
            "external_delete",
            `${nonFilterDeleted.length} items were removed — view updated`,
          );
        }
      }

      if (extFilterIds.length > 0) {
        const names = extFilterIds.map((id) => prevTitles.get(id) ?? id);
        const filterNotice =
          names.length === 1
            ? `Removed deleted filter: ${names[0]}`
            : `Removed deleted filters: ${names.join(", ")}`;
        pushToast("filter_pruned", filterNotice);
      }
    }

    lastHandledExternalSyncSeqRef.current = lastExternalSyncSeq;
    lastKnownTitlesRef.current = currentTitles;
    prevInspectIdRef.current = route.inspectId;
  }, [
    graph,
    lastExternalSyncSeq,
    lastLocalDeletedIds,
    effectiveMode,
    route.inspectId,
    pruneGraphFocusIds,
    setGraphFocus,
    pushToast,
  ]);

  const totalBlockableCount =
    Object.keys(graph.gates).length +
    Object.keys(graph.deliverables).length +
    Object.keys(graph.tasks).length;

  const bottleneckIds = useMemo(() => computeBottleneckIds(graph, derived), [graph, derived]);
  const bottlenecksAll = useMemo(
    () => getTopBottlenecks(graph, derived, today, { needsMyActionOnly: false }),
    [graph, derived, today],
  );
  const bottlenecksMine = useMemo(
    () => getTopBottlenecks(graph, derived, today, { needsMyActionOnly: true }),
    [graph, derived, today],
  );

  const projection = useMemo(
    () =>
      projectGraphCanvas(graph, derived, filters, today, {
        focusId: route.graphFocusId,
        pinnedCompletedId,
      }),
    [graph, derived, filters, today, route.graphFocusId, pinnedCompletedId],
  );

  const focusHighlight = useMemo(
    () =>
      route.graphFocusId !== null
        ? computeFocusHighlight(graph, derived, route.graphFocusId, projection, {
            showResolved: filters.showResolved,
          })
        : null,
    [graph, derived, route.graphFocusId, projection, filters.showResolved],
  );

  // 0 -> >= 1 edge onboarding transition toast (AC-3)
  const prevVisibleEdgeCountRef = useRef<number>(projection.totalVisibleEdgeCount);
  useEffect(() => {
    const prevCount = prevVisibleEdgeCountRef.current;
    const nextCount = projection.totalVisibleEdgeCount;
    if (
      effectiveMode === "canvas" &&
      filters.showStandalone === null &&
      prevCount === 0 &&
      nextCount >= 1 &&
      projection.autoHiddenStandaloneCount > 0
    ) {
      const count = projection.autoHiddenStandaloneCount;
      const message = count === 1 ? "1 unlinked item hidden" : `${count} unlinked items hidden`;
      pushToast("standalone_auto_hide", message, { actionLabel: "Show standalone" });
    }
    prevVisibleEdgeCountRef.current = nextCount;
  }, [
    effectiveMode,
    filters.showStandalone,
    projection.totalVisibleEdgeCount,
    projection.autoHiddenStandaloneCount,
    pushToast,
  ]);

  const handleUpdateFilters = useCallback(
    (updater: (prev: GraphFilterState) => GraphFilterState) => {
      setFilters(updater);
    },
    [],
  );

  const handleClearScopeFilters = useCallback(() => {
    setFilters((prev) => clearGraphScopeFilters(prev));
  }, []);

  const handleFilterToGroup = useCallback(
    (groupId: EntityId) => {
      setFilters((prev) => applyGroupAsScopeFilter(prev, graph, groupId));
    },
    [graph],
  );

  const handleSelectFocusCanvas = useCallback(
    (entityId: EntityId) => {
      if (entityId !== pinnedCompletedIdRef.current) {
        setPinnedCompletedId(null);
      }
      setGraphFocus(entityId);
    },
    [setGraphFocus],
  );

  const handleClearFocus = useCallback(() => {
    setPinnedCompletedId(null);
    setGraphFocus(null, { clearStack: true });
  }, [setGraphFocus]);

  const handlePushFocusLineage = useCallback(
    (entityId: EntityId) => {
      if (entityId !== pinnedCompletedIdRef.current) {
        setPinnedCompletedId(null);
      }
      pushGraphFocus(entityId);
    },
    [pushGraphFocus],
  );

  const handlePopFocusLineage = useCallback(() => {
    setPinnedCompletedId(null);
    popGraphFocus();
  }, [popGraphFocus]);

  const handleInspectEntity = useCallback(
    (entityId: EntityId) => {
      inspectEntity(entityId);
    },
    [inspectEntity],
  );

  const handleSwitchToChain = useCallback(() => {
    setGraphMode("lineage");
  }, [setGraphMode]);

  const handleSwitchToMap = useCallback(() => {
    setGraphMode("canvas");
  }, [setGraphMode]);

  const handleUndoPinned = useCallback(() => {
    void undoLastAction();
  }, [undoLastAction]);

  const handleShowResolved = useCallback(() => {
    setPinnedCompletedId(null);
    setFilters((prev) => ({ ...prev, showResolved: true }));
  }, []);

  const handleShowStandaloneFromToast = useCallback(
    (toastId: string) => {
      setFilters((prev) => ({ ...prev, showStandalone: true }));
      dismissToast(toastId);
    },
    [dismissToast],
  );

  const handleOpenCapture = useCallback(() => {
    openCapture();
  }, [openCapture]);

  const handleBackToFocus = useCallback(() => {
    navigatePillar("focus");
  }, [navigatePillar]);

  const hasRefinementBar = refinement !== null;
  const toastStackClassName = [
    styles.toastStack,
    !isDesktop
      ? hasRefinementBar
        ? styles.toastStackMobileAboveRefinement
        : styles.toastStackMobile
      : hasRefinementBar
        ? styles.toastStackAboveRefinement
        : "",
  ]
    .filter(Boolean)
    .join(" ");

  const toastRegion =
    toasts.length > 0 ? (
      <div className={toastStackClassName} role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={styles.toast}>
            <span className={styles.toastMessage}>{toast.message}</span>
            {toast.kind === "standalone_auto_hide" && toast.actionLabel !== undefined && (
              <>
                <span className={styles.toastSeparator} aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  className={styles.toastActionBtn}
                  onClick={() => handleShowStandaloneFromToast(toast.id)}
                >
                  {toast.actionLabel}
                </button>
              </>
            )}
            <button
              type="button"
              className={styles.toastDismissBtn}
              aria-label="Dismiss notice"
              onClick={() => dismissToast(toast.id)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
    ) : null;

  // Empty household (0 blockable nodes): skip loading React Flow altogether (AC-10)
  if (totalBlockableCount === 0) {
    return (
      <div className={styles.root}>
        <section className={styles.emptyState} aria-label="Empty dependency map">
          <h2 className={styles.emptyTitle}>No items to map yet</h2>
          <p className={styles.emptyBody}>
            Capture your first task, deliverable, or gate to map dependencies and spot blockers.
          </p>
          <div className={styles.emptyActions}>
            <button type="button" className={styles.primaryBtn} onClick={handleOpenCapture}>
              + Capture First Item
            </button>
            <button type="button" className={styles.secondaryBtn} onClick={handleBackToFocus}>
              Back to Focus
            </button>
          </div>
        </section>
        {toastRegion}
      </div>
    );
  }

  // Mobile default / explicit Chain mode: renders LineageView without loading React Flow chunk (AC-1, AC-10)
  if (effectiveMode === "lineage") {
    return (
      <div className={styles.root}>
        <LineageView
          graph={graph}
          derived={derived}
          today={today}
          focusId={route.graphFocusId ?? pinnedCompletedId}
          graphFocusStack={graphFocusStack}
          filters={filters}
          bottlenecksAll={bottlenecksAll}
          bottlenecksMine={bottlenecksMine}
          pinnedCompletedId={pinnedCompletedId}
          onPushFocus={handlePushFocusLineage}
          onPopFocus={handlePopFocusLineage}
          onSelectFocus={handlePushFocusLineage}
          onUpdateFilters={handleUpdateFilters}
          onInspectEntity={handleInspectEntity}
          onSwitchToMap={handleSwitchToMap}
          onUndoPinned={handleUndoPinned}
          onShowResolved={handleShowResolved}
          onOpenCapture={handleOpenCapture}
          onBackToFocus={handleBackToFocus}
        />
        {toastRegion}
      </div>
    );
  }

  // Desktop default / explicit Map mode: dynamically loads React Flow + Dagre chunk (AC-10)
  const showZeroEdgesTip = projection.totalVisibleEdgeCount === 0 && projection.nodes.length > 0;

  return (
    <div className={styles.root}>
      {showZeroEdgesTip && (
        <div className={styles.onboardingTip} role="status">
          No dependency links yet — open any item&apos;s Details &amp; Links to connect blockers
        </div>
      )}
      <Suspense
        fallback={
          <div className={styles.loadingState} role="status" aria-live="polite">
            <div className={styles.loadingToolbarSkeleton} />
            <div className={styles.loadingBody}>Loading dependency map…</div>
          </div>
        }
      >
        <LazyGraphCanvas
          graph={graph}
          derived={derived}
          today={today}
          projection={projection}
          focusHighlight={focusHighlight}
          bottleneckIds={bottleneckIds}
          bottlenecksAll={bottlenecksAll}
          bottlenecksMine={bottlenecksMine}
          filters={filters}
          isDesktop={isDesktop}
          pinnedCompletedId={pinnedCompletedId}
          hasRefinementBar={hasRefinementBar}
          isDrawerOpen={drawerStack.length > 0}
          drawerStackLength={drawerStack.length}
          isDrawerDirty={isDrawerDirty}
          onUpdateFilters={handleUpdateFilters}
          onClearScopeFilters={handleClearScopeFilters}
          onFilterToGroup={handleFilterToGroup}
          onSelectFocus={handleSelectFocusCanvas}
          onClearFocus={handleClearFocus}
          onInspectEntity={handleInspectEntity}
          onCloseInspect={closeInspectEntity}
          onSwitchToChain={handleSwitchToChain}
          onUndoPinned={handleUndoPinned}
          onShowResolved={handleShowResolved}
        />
      </Suspense>
      {toastRegion}
    </div>
  );
}

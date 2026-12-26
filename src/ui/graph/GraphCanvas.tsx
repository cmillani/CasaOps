import {
  type Edge,
  MarkerType,
  MiniMap,
  type Node,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  ViewportPortal,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CasaOpsGraph, DerivedGraphState, EntityId, IsoDate } from "../../domain";
import { computeFocusHighlight } from "./focus";
import styles from "./GraphCanvas.module.css";
import { GraphLegend, GraphLegendContent } from "./GraphLegend";
import { GraphNodeCard, type GraphNodeCardData } from "./GraphNodeCard";
import { buildIndentedSpaceOptions, GraphToolbar } from "./GraphToolbar";
import {
  buildConnectedLayoutMemoKey,
  buildShelfLayoutMemoKey,
  computeGraphLayout,
  resolveGraphKeyboardNavTarget,
} from "./layout";
import type {
  BottleneckItem,
  FocusHighlight,
  GraphEdgeViewModel,
  GraphFilterState,
  GraphKeyboardNavDirection,
  GraphProjectionResult,
} from "./types";

export interface GraphCanvasProps {
  readonly graph: CasaOpsGraph;
  readonly derived: DerivedGraphState;
  readonly today: IsoDate;
  readonly projection: GraphProjectionResult;
  readonly focusHighlight: FocusHighlight | null;
  readonly bottleneckIds: ReadonlySet<EntityId>;
  readonly bottlenecksAll: readonly BottleneckItem[];
  readonly bottlenecksMine: readonly BottleneckItem[];
  readonly filters: GraphFilterState;
  readonly isDesktop: boolean;
  readonly pinnedCompletedId: EntityId | null;
  readonly hasRefinementBar: boolean;
  readonly isDrawerOpen: boolean;
  readonly drawerStackLength: number;
  readonly isDrawerDirty: boolean;
  readonly onUpdateFilters: (updater: (prev: GraphFilterState) => GraphFilterState) => void;
  readonly onClearScopeFilters: () => void;
  readonly onFilterToGroup: (groupId: EntityId) => void;
  readonly onSelectFocus: (entityId: EntityId) => void;
  readonly onClearFocus: () => void;
  readonly onInspectEntity: (entityId: EntityId) => void;
  readonly onCloseInspect: () => void;
  readonly onSwitchToChain: () => void;
  readonly onUndoPinned: () => void;
  readonly onShowResolved: () => void;
}

const NODE_TYPES = {
  graphNode: GraphNodeCard,
} as const;

type MobileSheetKind = "filters" | "bottlenecks" | "display" | null;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function getAnimationDuration(ms: number): number {
  return prefersReducedMotion() ? 0 : ms;
}

function isEditableOrDialogTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  const tagName = target.tagName.toLowerCase();
  if (tagName === "input" || tagName === "textarea" || tagName === "select") {
    return true;
  }
  if (target.closest('[contenteditable=""], [contenteditable="true"]') !== null) {
    return true;
  }
  if (target.closest('[role="dialog"]') !== null) {
    return true;
  }
  return false;
}

function toggleId(ids: readonly EntityId[], id: EntityId): readonly EntityId[] {
  if (ids.includes(id)) {
    return ids.filter((item) => item !== id);
  }
  return [...ids, id];
}

function compareStrings(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

function buildEdgeStyle(
  edge: GraphEdgeViewModel,
  isHighlighted: boolean,
  isDimmed: boolean,
  isBottleneckEdge: boolean,
): Pick<Edge, "style" | "markerEnd"> {
  const opacity = isDimmed ? 0.18 : 1;

  if (edge.kind === "depends_on") {
    const stroke = isBottleneckEdge
      ? "var(--color-graph-bottleneck-ring, #a14a08)"
      : edge.isSourceResolved
        ? "var(--color-graph-edge-depends-resolved, #5a687c)"
        : "var(--color-graph-edge-depends, #334155)";
    return {
      style: {
        stroke,
        strokeWidth: isHighlighted ? 2.4 : 2,
        opacity,
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: stroke,
        width: 16,
        height: 16,
      },
    };
  }

  if (edge.kind === "fulfills") {
    const stroke = isBottleneckEdge
      ? "var(--color-graph-bottleneck-ring, #a14a08)"
      : "var(--color-graph-edge-fulfills, #0f766e)";
    return {
      style: {
        stroke,
        strokeWidth: isHighlighted ? 2.1 : 1.75,
        strokeDasharray: "6 4",
        opacity,
      },
      markerEnd: {
        type: MarkerType.Arrow,
        color: stroke,
        width: 16,
        height: 16,
      },
    };
  }

  if (edge.kind === "advances") {
    const stroke = isBottleneckEdge
      ? "var(--color-graph-bottleneck-ring, #a14a08)"
      : "var(--color-graph-edge-advances, #0369a1)";
    return {
      style: {
        stroke,
        strokeWidth: isHighlighted ? 2.1 : 1.75,
        strokeDasharray: "2 4",
        opacity,
      },
      markerEnd: {
        type: MarkerType.Arrow,
        color: stroke,
        width: 16,
        height: 16,
      },
    };
  }

  const stroke = "var(--color-graph-edge-parent, #6d28d9)";
  return {
    style: {
      stroke,
      strokeWidth: isHighlighted ? 1.8 : 1.5,
      opacity,
    },
    markerEnd: {
      type: MarkerType.Arrow,
      color: stroke,
      width: 12,
      height: 12,
    },
  };
}

function GraphCanvasInner(props: GraphCanvasProps): React.JSX.Element {
  const {
    graph,
    derived,
    projection,
    focusHighlight,
    bottleneckIds,
    bottlenecksAll,
    bottlenecksMine,
    filters,
    isDesktop,
    pinnedCompletedId,
    hasRefinementBar,
    isDrawerOpen,
    drawerStackLength,
    isDrawerDirty,
    onUpdateFilters,
    onClearScopeFilters,
    onFilterToGroup,
    onSelectFocus,
    onClearFocus,
    onInspectEntity,
    onCloseInspect,
    onSwitchToChain,
    onUndoPinned,
    onShowResolved,
  } = props;

  const reactFlow = useReactFlow<Node<GraphNodeCardData>, Edge>();
  const compact = !isDesktop;

  const [isZoomedOut, setIsZoomedOut] = useState(false);
  const [isLegendOpen, setIsLegendOpen] = useState(false);
  const [miniMapOverride, setMiniMapOverride] = useState<boolean | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<EntityId | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [tappedEdgeId, setTappedEdgeId] = useState<string | null>(null);
  const [mobilePreviewNodeId, setMobilePreviewNodeId] = useState<EntityId | null>(null);
  const [mobileSheet, setMobileSheet] = useState<MobileSheetKind>(null);
  const [mobileBottleneckTab, setMobileBottleneckTab] = useState<"all" | "mine">("all");
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  // Split useMemo layout computation: Focus, Bottlenecks, Drawer, Show Standalone, and pinnedCompletedId
  // NEVER trigger a Dagre connected layout recomputation.
  const projectionRef = useRef(projection);
  projectionRef.current = projection;

  const connectedKey = buildConnectedLayoutMemoKey(projection, compact);
  const connectedLayout = useMemo(() => {
    const current = projectionRef.current;
    return computeGraphLayout({ ...current, standaloneNodeIds: [] }, { compact });
  }, [connectedKey, compact]);

  const shelfKey = buildShelfLayoutMemoKey(
    projection,
    connectedLayout.connectedBounds.height,
    compact,
  );
  const layout = useMemo(() => {
    const current = projectionRef.current;
    if (current.standaloneNodeIds.length === 0) {
      return connectedLayout;
    }
    return computeGraphLayout(current, { compact });
  }, [connectedLayout, shelfKey, compact]);

  const showMiniMap = miniMapOverride ?? (isDesktop && projection.nodes.length >= 12);

  const flowNodes = useMemo<Node<GraphNodeCardData>[]>(() => {
    const nodes: Node<GraphNodeCardData>[] = [];
    for (const placed of layout.nodes) {
      const viewModel = projection.nodesById.get(placed.id);
      if (viewModel === undefined) {
        continue;
      }

      const focusRole =
        focusHighlight !== null ? (focusHighlight.nodeRoles.get(placed.id) ?? "dimmed") : null;
      const isFocusDimmed = focusRole === "dimmed";
      const isBottleneck = bottleneckIds.has(placed.id);
      const isBottleneckHighlighted =
        filters.highlightBottlenecks && isBottleneck && !isFocusDimmed;
      const isDimmed =
        focusHighlight !== null ? isFocusDimmed : filters.highlightBottlenecks && !isBottleneck;

      nodes.push({
        id: placed.id,
        type: "graphNode",
        position: { x: placed.x, y: placed.y },
        width: placed.width,
        height: placed.height,
        draggable: false,
        connectable: false,
        selectable: true,
        data: {
          viewModel,
          focusRole,
          isBottleneckHighlighted,
          isDimmed,
          isCompact: compact,
          isZoomedOut,
          isSelected: selectedNodeId === placed.id,
        },
      });
    }
    return nodes;
  }, [
    layout.nodes,
    projection.nodesById,
    focusHighlight,
    bottleneckIds,
    filters.highlightBottlenecks,
    compact,
    isZoomedOut,
    selectedNodeId,
  ]);

  const edgesById = useMemo(() => {
    const map = new Map<string, GraphEdgeViewModel>();
    for (const edge of projection.edges) {
      map.set(edge.id, edge);
    }
    return map;
  }, [projection.edges]);

  const flowEdges = useMemo<Edge[]>(() => {
    return projection.edges.map((edge) => {
      const isFocusHighlighted = focusHighlight?.highlightedEdgeIds.has(edge.id) ?? false;
      const isBottleneckEdge =
        filters.highlightBottlenecks &&
        bottleneckIds.has(edge.source) &&
        (focusHighlight === null || isFocusHighlighted);
      const isDimmed =
        focusHighlight !== null
          ? !isFocusHighlighted
          : filters.highlightBottlenecks && !bottleneckIds.has(edge.source);

      const visual = buildEdgeStyle(
        edge,
        isFocusHighlighted || isBottleneckEdge,
        isDimmed,
        isBottleneckEdge,
      );

      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: "smoothstep",
        focusable: true,
        ariaLabel: edge.tooltipText,
        ...visual,
      };
    });
  }, [projection.edges, focusHighlight, filters.highlightBottlenecks, bottleneckIds]);

  const fitFocusedSubgraph = useCallback(() => {
    if (focusHighlight === null) {
      void reactFlow.fitView({ padding: 0.16, duration: getAnimationDuration(250) });
      return;
    }
    const targetNodes: { id: EntityId }[] = [];
    for (const [id, role] of focusHighlight.nodeRoles.entries()) {
      if (role !== "dimmed") {
        targetNodes.push({ id });
      }
    }
    if (targetNodes.length > 0) {
      void reactFlow.fitView({
        nodes: targetNodes,
        padding: 0.2,
        duration: getAnimationDuration(250),
      });
    } else {
      void reactFlow.fitView({ padding: 0.16, duration: getAnimationDuration(250) });
    }
  }, [focusHighlight, reactFlow]);

  const jumpToShelf = useCallback(() => {
    if (layout.shelfOriginY === null || projection.standaloneNodeIds.length === 0) {
      return;
    }
    const shelfNodes = projection.standaloneNodeIds.map((id) => ({ id }));
    void reactFlow.fitView({
      nodes: shelfNodes,
      padding: 0.2,
      duration: getAnimationDuration(250),
    });
  }, [layout.shelfOriginY, projection.standaloneNodeIds, reactFlow]);

  // Mobile Map auto-fit focused subgraph on entry
  const mobileEntryFittedRef = useRef(false);
  useEffect(() => {
    if (!isDesktop && focusHighlight !== null && !mobileEntryFittedRef.current) {
      mobileEntryFittedRef.current = true;
      fitFocusedSubgraph();
    }
    if (isDesktop) {
      mobileEntryFittedRef.current = false;
    }
  }, [isDesktop, focusHighlight, fitFocusedSubgraph]);

  // Screen-reader polite announcements
  useEffect(() => {
    if (focusHighlight !== null) {
      setLiveAnnouncement(
        `Focused on ${focusHighlight.focusTitle}. Showing ${projection.counts.visibleCount} of ${projection.counts.totalBlockableCount} items.`,
      );
      return;
    }
    if (filters.highlightBottlenecks) {
      setLiveAnnouncement(
        `Bottlenecks highlight enabled. Showing ${projection.counts.visibleCount} of ${projection.counts.totalBlockableCount} items.`,
      );
      return;
    }
    setLiveAnnouncement(
      `Showing ${projection.counts.visibleCount} of ${projection.counts.totalBlockableCount} items.`,
    );
  }, [
    focusHighlight,
    filters.highlightBottlenecks,
    projection.counts.visibleCount,
    projection.counts.totalBlockableCount,
  ]);

  // Clear stale mobile preview if node disappears from projection
  const mobilePreviewNode =
    !isDesktop && mobilePreviewNodeId !== null
      ? (projection.nodesById.get(mobilePreviewNodeId) ?? null)
      : null;

  // Capture-phase Escape closes canvas-local overlays (mobile sheet, legend, edge tooltip,
  // mobile preview) BEFORE EntityInspectionDrawer or any other bubble-phase listener sees it.
  useEffect(() => {
    const handleCaptureEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      if (mobileSheet !== null) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setMobileSheet(null);
        return;
      }
      if (isLegendOpen) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setIsLegendOpen(false);
        return;
      }
      if (tappedEdgeId !== null) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setTappedEdgeId(null);
        return;
      }
      if (mobilePreviewNodeId !== null) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setMobilePreviewNodeId(null);
      }
    };

    window.addEventListener("keydown", handleCaptureEscape, true);
    return () => window.removeEventListener("keydown", handleCaptureEscape, true);
  }, [mobileSheet, isLegendOpen, tappedEdgeId, mobilePreviewNodeId]);

  // Keyboard navigation & shortcuts (AC-7)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      if (isEditableOrDialogTarget(event.target)) {
        return;
      }

      if (event.key === "Escape") {
        // Never bypass unsaved dirty-drawer guard or multi-step drawer stack;
        // EntityInspectionDrawer owns its own Escape when open & dirty or stacked.
        if (isDrawerOpen) {
          if (!isDrawerDirty && drawerStackLength <= 1) {
            event.preventDefault();
            onCloseInspect();
          }
          return;
        }
        if (focusHighlight !== null) {
          event.preventDefault();
          onClearFocus();
          setLiveAnnouncement("Exited focus mode.");
        }
        return;
      }

      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        void reactFlow.zoomIn({ duration: getAnimationDuration(180) });
        return;
      }

      if (event.key === "-") {
        event.preventDefault();
        void reactFlow.zoomOut({ duration: getAnimationDuration(180) });
        return;
      }

      if (event.key === "0") {
        event.preventDefault();
        void reactFlow.fitView({ padding: 0.16, duration: getAnimationDuration(250) });
        return;
      }

      if (event.key === "b" || event.key === "B") {
        event.preventDefault();
        onUpdateFilters((prev) => ({
          ...prev,
          highlightBottlenecks: !prev.highlightBottlenecks,
        }));
        return;
      }

      const directionMap: Readonly<Record<string, GraphKeyboardNavDirection>> = {
        ArrowLeft: "left",
        ArrowRight: "right",
        ArrowUp: "up",
        ArrowDown: "down",
      };
      const navDirection = directionMap[event.key];
      if (navDirection !== undefined) {
        event.preventDefault();
        const anchorId =
          selectedNodeId ??
          (focusHighlight?.focusKind === "single" ? focusHighlight.focusId : null) ??
          layout.nodes[0]?.id ??
          null;
        if (anchorId === null) {
          return;
        }
        const nextId = resolveGraphKeyboardNavTarget(
          layout,
          projection,
          graph,
          derived,
          anchorId,
          navDirection,
        );
        if (nextId !== null) {
          setSelectedNodeId(nextId);
          const nextNode = projection.nodesById.get(nextId);
          if (nextNode !== undefined) {
            setLiveAnnouncement(`Selected ${nextNode.title}, ${nextNode.statusLabel}`);
          }
        }
        return;
      }

      if ((event.key === "Enter" || event.key === " ") && selectedNodeId !== null) {
        if (
          event.target instanceof Element &&
          event.target.closest("button, a, [role='button']") !== null
        ) {
          return;
        }
        event.preventDefault();
        if (
          focusHighlight?.focusKind === "group" &&
          focusHighlight.memberIds.includes(selectedNodeId)
        ) {
          if (isDesktop) {
            onInspectEntity(selectedNodeId);
          } else {
            setMobilePreviewNodeId(selectedNodeId);
          }
        } else {
          onSelectFocus(selectedNodeId);
          if (isDesktop) {
            onInspectEntity(selectedNodeId);
          } else {
            setMobilePreviewNodeId(selectedNodeId);
          }
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    isDrawerOpen,
    isDrawerDirty,
    drawerStackLength,
    focusHighlight,
    selectedNodeId,
    layout,
    projection,
    graph,
    derived,
    isDesktop,
    reactFlow,
    onCloseInspect,
    onClearFocus,
    onUpdateFilters,
    onInspectEntity,
    onSelectFocus,
  ]);

  const handleNodeClick = useCallback(
    (_event: React.MouseEvent, node: Node<GraphNodeCardData>) => {
      setSelectedNodeId(node.id);
      setTappedEdgeId(null);

      const isGroupMember =
        focusHighlight?.focusKind === "group" && focusHighlight.memberIds.includes(node.id);

      if (isDesktop) {
        if (isGroupMember) {
          // Keep Group Focus active while inspecting a member
          onInspectEntity(node.id);
        } else {
          onSelectFocus(node.id);
          onInspectEntity(node.id);
        }
        return;
      }

      // Mobile Map: show non-blocking Bottom Node Preview Bar instead of full drawer directly
      setMobilePreviewNodeId(node.id);
      if (!isGroupMember) {
        onSelectFocus(node.id);
      }
    },
    [focusHighlight, isDesktop, onInspectEntity, onSelectFocus],
  );

  const handleNodeDoubleClick = useCallback(
    (_event: React.MouseEvent, node: Node<GraphNodeCardData>) => {
      setSelectedNodeId(node.id);
      onSelectFocus(node.id);
      const nextFocus = computeFocusHighlight(graph, derived, node.id, projection, {
        showResolved: filters.showResolved,
      });
      const targetNodes: { id: EntityId }[] = [];
      if (nextFocus !== null) {
        for (const [id, role] of nextFocus.nodeRoles.entries()) {
          if (role !== "dimmed") {
            targetNodes.push({ id });
          }
        }
      }
      void reactFlow.fitView({
        nodes: targetNodes.length > 0 ? targetNodes : [{ id: node.id }],
        padding: 0.2,
        duration: getAnimationDuration(250),
      });
    },
    [graph, derived, projection, filters.showResolved, onSelectFocus, reactFlow],
  );

  const handlePaneClick = useCallback(() => {
    setTappedEdgeId(null);
    setHoveredEdgeId(null);
    setMobilePreviewNodeId(null);
    if (focusHighlight !== null) {
      onClearFocus();
    }
    if (isDrawerOpen && drawerStackLength === 1 && !isDrawerDirty) {
      onCloseInspect();
    }
  }, [
    focusHighlight,
    isDrawerOpen,
    drawerStackLength,
    isDrawerDirty,
    onClearFocus,
    onCloseInspect,
  ]);

  const activeEdgeTooltip = useMemo(() => {
    const activeId = hoveredEdgeId ?? tappedEdgeId;
    if (activeId === null) {
      return null;
    }
    return edgesById.get(activeId)?.tooltipText ?? null;
  }, [hoveredEdgeId, tappedEdgeId, edgesById]);

  const miniMapNodeColor = useCallback((node: Node<GraphNodeCardData>): string => {
    const cardData = node.data;
    if (cardData.viewModel.visualState === "deferred_conflict") {
      return "var(--color-status-overdue-ink, #b91c1c)";
    }
    if (cardData.isBottleneckHighlighted) {
      return "var(--color-graph-bottleneck-ring, #a14a08)";
    }
    if (cardData.focusRole !== null && cardData.focusRole !== "dimmed") {
      return "var(--color-graph-focus-ring, #0369a1)";
    }
    if (cardData.viewModel.visualState === "upcoming_date") {
      return "var(--color-status-calendar-ink, #1d4ed8)";
    }
    return "var(--color-ink-muted, #475569)";
  }, []);

  const spaceOptions = useMemo(() => buildIndentedSpaceOptions(graph), [graph]);
  const bundleOptions = useMemo(
    () =>
      Object.values(graph.bundles).sort(
        (a, b) =>
          compareStrings(a.title.toLowerCase(), b.title.toLowerCase()) ||
          compareStrings(a.id, b.id),
      ),
    [graph.bundles],
  );
  const gateOptions = useMemo(
    () =>
      Object.values(graph.gates).sort(
        (a, b) =>
          compareStrings(a.title.toLowerCase(), b.title.toLowerCase()) ||
          compareStrings(a.id, b.id),
      ),
    [graph.gates],
  );
  const contactOptions = useMemo(
    () =>
      Object.values(graph.contacts).sort(
        (a, b) =>
          compareStrings(a.name.toLowerCase(), b.name.toLowerCase()) || compareStrings(a.id, b.id),
      ),
    [graph.contacts],
  );

  const standaloneTotalCount =
    projection.standaloneNodeIds.length + projection.counts.hiddenStandaloneCount;
  const isStandaloneShown =
    filters.showStandalone === true ||
    (filters.showStandalone === null &&
      projection.counts.hiddenStandaloneCount === 0 &&
      projection.standaloneNodeIds.length > 0);
  const mobileBottlenecks = mobileBottleneckTab === "all" ? bottlenecksAll : bottlenecksMine;

  const isMobileDensityBannerVisible =
    !isDesktop && focusHighlight === null && projection.nodes.length > 25;

  const initialFitViewOptions = useMemo(() => {
    if (!isDesktop && focusHighlight !== null) {
      const targetNodes: { id: EntityId }[] = [];
      for (const [id, role] of focusHighlight.nodeRoles.entries()) {
        if (role !== "dimmed") {
          targetNodes.push({ id });
        }
      }
      if (targetNodes.length > 0) {
        return { nodes: targetNodes, padding: 0.2, duration: 0 };
      }
    }
    return { padding: 0.16, duration: 0 };
  }, [isDesktop, focusHighlight]);

  return (
    <div className={styles.root} data-mode={isDesktop ? "desktop" : "mobile"}>
      {/* Screen-reader live region */}
      <div role="status" aria-live="polite" className={styles.srOnly}>
        {liveAnnouncement}
      </div>

      {isDesktop ? (
        <GraphToolbar
          graph={graph}
          derived={derived}
          projection={projection}
          focusHighlight={focusHighlight}
          filters={filters}
          bottlenecksAll={bottlenecksAll}
          bottlenecksMine={bottlenecksMine}
          pinnedCompletedId={pinnedCompletedId}
          onUpdateFilters={onUpdateFilters}
          onClearScopeFilters={onClearScopeFilters}
          onFilterToGroup={onFilterToGroup}
          onSelectFocus={onSelectFocus}
          onClearFocus={onClearFocus}
          onFitFocus={fitFocusedSubgraph}
          onJumpToShelf={jumpToShelf}
          onInspectEntity={onInspectEntity}
          onSwitchToChain={onSwitchToChain}
          onUndoPinned={onUndoPinned}
          onShowResolved={onShowResolved}
        />
      ) : (
        <>
          {/* Mobile 1-Row Top Bar (48px, zero overflow at 360px) */}
          <div className={styles.mobileTopBar} role="toolbar" aria-label="Mobile map controls">
            <button type="button" className={styles.mobileTopBtn} onClick={onSwitchToChain}>
              <span>← Chain</span>
            </button>
            <button
              type="button"
              className={`${styles.mobileTopBtn} ${projection.counts.activeScopeFilterCount > 0 ? styles.toolbarBtnActive : ""}`}
              onClick={() => setMobileSheet("filters")}
            >
              <span>Filters ({projection.counts.activeScopeFilterCount})</span>
            </button>
            <button
              type="button"
              className={`${styles.mobileTopBtn} ${filters.highlightBottlenecks ? styles.toolbarBtnActive : ""}`}
              onClick={() => setMobileSheet("bottlenecks")}
            >
              <span>Bottlenecks</span>
            </button>
            <button
              type="button"
              className={`${styles.mobileTopBtn} ${styles.mobileTopBtnIcon}`}
              aria-label="Display and legend"
              onClick={() => setMobileSheet("display")}
            >
              <span>⋯</span>
            </button>
          </div>

          {focusHighlight !== null && (
            <div className={styles.mobileSubBar}>
              <span>
                Focused: <strong>{focusHighlight.focusTitle}</strong>
              </span>
              <button type="button" className={styles.toolbarChip} onClick={onClearFocus}>
                Exit Focus
              </button>
            </div>
          )}

          {isMobileDensityBannerVisible && (
            <div className={styles.mobileDensityBanner} role="status">
              <span>
                Showing {projection.nodes.length} items — filter by room or switch back to Chain
              </span>
              <div className={styles.toolbarGroup}>
                <button
                  type="button"
                  className={styles.toolbarChip}
                  onClick={() => setMobileSheet("filters")}
                >
                  Filter
                </button>
                <button type="button" className={styles.toolbarChip} onClick={onSwitchToChain}>
                  ← Chain
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Main Canvas Area */}
      <div className={styles.canvasViewport}>
        {projection.nodes.length === 0 ? (
          <div className={styles.emptyState}>
            <h3 className={styles.emptyStateTitle}>No items match these filters</h3>
            <p className={styles.emptyStateBody}>
              Showing 0 of {projection.counts.totalBlockableCount} items. Clear active filters or
              adjust Display options to inspect more work.
            </p>
            <button type="button" className={styles.toolbarBtn} onClick={onClearScopeFilters}>
              Clear filters
            </button>
          </div>
        ) : (
          <ReactFlow
            nodes={flowNodes}
            edges={flowEdges}
            nodeTypes={NODE_TYPES}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable={true}
            onlyRenderVisibleElements={true}
            zoomOnDoubleClick={false}
            minZoom={0.25}
            maxZoom={1.75}
            fitView
            fitViewOptions={initialFitViewOptions}
            onMove={(_event, viewport) => {
              const nextZoomedOut = viewport.zoom < 0.55;
              setIsZoomedOut((prev) => (prev === nextZoomedOut ? prev : nextZoomedOut));
            }}
            onNodeClick={handleNodeClick}
            onNodeDoubleClick={handleNodeDoubleClick}
            onPaneClick={handlePaneClick}
            onEdgeMouseEnter={(_event, edge) => setHoveredEdgeId(edge.id)}
            onEdgeMouseLeave={() => setHoveredEdgeId(null)}
            onEdgeClick={(_event, edge) =>
              setTappedEdgeId((prev) => (prev === edge.id ? null : edge.id))
            }
          >
            {layout.shelfOriginY !== null && projection.standaloneNodeIds.length > 0 && (
              <ViewportPortal>
                <div
                  className={styles.shelfDivider}
                  style={{ top: `${Math.max(4, layout.shelfOriginY - 28)}px` }}
                >
                  Standalone items (no dependencies)
                </div>
              </ViewportPortal>
            )}

            {showMiniMap && (
              <MiniMap nodeColor={miniMapNodeColor} pannable zoomable ariaLabel="Graph minimap" />
            )}
          </ReactFlow>
        )}

        {/* Plain-English Edge Tooltip */}
        {activeEdgeTooltip !== null && (
          <div role="tooltip" data-testid="graph-edge-tooltip" className={styles.edgeTooltip}>
            {activeEdgeTooltip}
          </div>
        )}

        {/* Desktop Bottom-Left Collapsible Legend */}
        {isDesktop && (
          <GraphLegend isOpen={isLegendOpen} onToggle={() => setIsLegendOpen((prev) => !prev)} />
        )}

        {/* Bottom-Right Zoom & MiniMap Controls */}
        <div
          data-testid="graph-zoom-controls"
          data-has-preview={mobilePreviewNode !== null ? "true" : "false"}
          data-has-refinement={hasRefinementBar ? "true" : "false"}
          className={`${styles.zoomControls} ${!isDesktop ? styles.zoomControlsMobile : ""}`}
        >
          <button
            type="button"
            className={`${styles.controlBtn} ${!isDesktop ? styles.controlBtnTouch : ""}`}
            aria-label="Zoom in"
            title="Zoom in (+)"
            onClick={() => void reactFlow.zoomIn({ duration: getAnimationDuration(180) })}
          >
            +
          </button>
          <button
            type="button"
            className={`${styles.controlBtn} ${!isDesktop ? styles.controlBtnTouch : ""}`}
            aria-label="Zoom out"
            title="Zoom out (-)"
            onClick={() => void reactFlow.zoomOut({ duration: getAnimationDuration(180) })}
          >
            −
          </button>
          <button
            type="button"
            className={`${styles.controlBtn} ${!isDesktop ? styles.controlBtnTouch : ""}`}
            aria-label="Fit view"
            title="Fit view (0)"
            onClick={() =>
              void reactFlow.fitView({ padding: 0.16, duration: getAnimationDuration(250) })
            }
          >
            Fit
          </button>
          {isDesktop && (
            <button
              type="button"
              className={`${styles.controlBtn} ${showMiniMap ? styles.toolbarBtnActive : ""}`}
              aria-pressed={showMiniMap}
              aria-label="Toggle minimap"
              onClick={() => setMiniMapOverride(!showMiniMap)}
            >
              Map
            </button>
          )}
        </div>

        {/* Mobile Bottom Node Preview Bar */}
        {mobilePreviewNode !== null && (
          <div
            data-testid="mobile-node-preview-bar"
            className={`${styles.mobilePreviewBar} ${hasRefinementBar ? styles.mobilePreviewBarAboveRefinement : ""}`}
          >
            <div className={styles.mobilePreviewHeader}>
              <div>
                <div className={styles.mobilePreviewTitle}>{mobilePreviewNode.title}</div>
                <div className={styles.mobilePreviewMeta}>
                  <span className={styles.metaChip}>{mobilePreviewNode.statusLabel}</span>
                  {mobilePreviewNode.impactBadgeKind !== "none" &&
                    mobilePreviewNode.impactBadgeCount >= 1 && (
                      <span
                        className={
                          mobilePreviewNode.impactBadgeKind === "unlocks"
                            ? styles.impactBadgeUnlocks
                            : styles.impactBadgeHelps
                        }
                      >
                        {mobilePreviewNode.impactBadgeKind === "unlocks"
                          ? `Unlocks ${mobilePreviewNode.impactBadgeCount}`
                          : `Helps move ${mobilePreviewNode.impactBadgeCount}`}
                      </span>
                    )}
                </div>
              </div>
              <button
                type="button"
                className={`${styles.toolbarChip} ${styles.mobilePreviewActionBtn}`}
                aria-label="Close preview"
                onClick={() => setMobilePreviewNodeId(null)}
              >
                ×
              </button>
            </div>
            <div className={styles.mobilePreviewActions}>
              <button
                type="button"
                className={`${styles.toolbarBtn} ${styles.mobilePreviewActionBtn}`}
                onClick={() => onInspectEntity(mobilePreviewNode.id)}
              >
                Details &amp; Links
              </button>
              <button
                type="button"
                className={`${styles.toolbarBtn} ${styles.mobilePreviewActionBtn}`}
                onClick={() => {
                  onSelectFocus(mobilePreviewNode.id);
                  onSwitchToChain();
                }}
              >
                Open in Chain
              </button>
              {focusHighlight?.focusKind === "group" &&
                focusHighlight.memberIds.includes(mobilePreviewNode.id) && (
                  <button
                    type="button"
                    className={`${styles.toolbarChip} ${styles.mobilePreviewActionBtn}`}
                    onClick={() => onSelectFocus(mobilePreviewNode.id)}
                  >
                    Focus only this
                  </button>
                )}
            </div>
          </div>
        )}

        {/* Mobile Bottom Sheets */}
        {!isDesktop && mobileSheet !== null && (
          <div className={styles.mobileSheetBackdrop}>
            <button
              type="button"
              className={styles.mobileSheetBackdropBtn}
              aria-label="Close sheet"
              onClick={() => setMobileSheet(null)}
            />
            <section className={styles.mobileSheet} aria-label="Mobile map sheet">
              <div className={styles.mobileSheetHeader}>
                <h3 className={styles.mobileSheetTitle}>
                  {mobileSheet === "filters"
                    ? "Filters"
                    : mobileSheet === "bottlenecks"
                      ? "Top Bottlenecks"
                      : "Display & Legend"}
                </h3>
                <button
                  type="button"
                  className={styles.toolbarChip}
                  onClick={() => setMobileSheet(null)}
                >
                  Done
                </button>
              </div>

              {mobileSheet === "filters" && (
                <div>
                  <div className={styles.sheetSection}>
                    <h4 className={styles.sheetSectionLabel}>Space</h4>
                    <div className={styles.checkboxList}>
                      {spaceOptions.map((space) => (
                        <label
                          key={space.id}
                          className={styles.checkboxItem}
                          style={{ paddingLeft: `${space.depth * 14}px` }}
                        >
                          <input
                            type="checkbox"
                            checked={filters.spaceIds.includes(space.id)}
                            onChange={() =>
                              onUpdateFilters((prev) => ({
                                ...prev,
                                spaceIds: toggleId(prev.spaceIds, space.id),
                              }))
                            }
                          />
                          <span>{space.title}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                  <div className={styles.sheetSection}>
                    <h4 className={styles.sheetSectionLabel}>Bundle</h4>
                    <div className={styles.checkboxList}>
                      {bundleOptions.map((bundle) => (
                        <label key={bundle.id} className={styles.checkboxItem}>
                          <input
                            type="checkbox"
                            checked={filters.bundleIds.includes(bundle.id)}
                            onChange={() =>
                              onUpdateFilters((prev) => ({
                                ...prev,
                                bundleIds: toggleId(prev.bundleIds, bundle.id),
                              }))
                            }
                          />
                          <span>{bundle.title}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                  <div className={styles.sheetSection}>
                    <h4 className={styles.sheetSectionLabel}>Gate</h4>
                    <div className={styles.checkboxList}>
                      {gateOptions.map((gate) => (
                        <label key={gate.id} className={styles.checkboxItem}>
                          <input
                            type="checkbox"
                            checked={filters.gateIds.includes(gate.id)}
                            onChange={() =>
                              onUpdateFilters((prev) => ({
                                ...prev,
                                gateIds: toggleId(prev.gateIds, gate.id),
                              }))
                            }
                          />
                          <span>{gate.title}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                  <div className={styles.sheetSection}>
                    <h4 className={styles.sheetSectionLabel}>Contact</h4>
                    <div className={styles.checkboxList}>
                      {contactOptions.map((contact) => (
                        <label key={contact.id} className={styles.checkboxItem}>
                          <input
                            type="checkbox"
                            checked={filters.contactIds.includes(contact.id)}
                            onChange={() =>
                              onUpdateFilters((prev) => ({
                                ...prev,
                                contactIds: toggleId(prev.contactIds, contact.id),
                              }))
                            }
                          />
                          <span>{contact.name}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                  {projection.counts.activeScopeFilterCount > 0 && (
                    <button
                      type="button"
                      className={styles.toolbarBtn}
                      onClick={() => {
                        onClearScopeFilters();
                        setMobileSheet(null);
                      }}
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              )}

              {mobileSheet === "bottlenecks" && (
                <div>
                  <label className={styles.checkboxItem} style={{ marginBottom: 10 }}>
                    <input
                      type="checkbox"
                      checked={filters.highlightBottlenecks}
                      onChange={() =>
                        onUpdateFilters((prev) => ({
                          ...prev,
                          highlightBottlenecks: !prev.highlightBottlenecks,
                        }))
                      }
                    />
                    <span>Highlight on Map</span>
                  </label>
                  <fieldset className={styles.pillToggleGroup} aria-label="Bottleneck scope">
                    <button
                      type="button"
                      className={`${styles.pillToggleBtn} ${mobileBottleneckTab === "all" ? styles.pillToggleBtnActive : ""}`}
                      aria-pressed={mobileBottleneckTab === "all"}
                      onClick={() => setMobileBottleneckTab("all")}
                    >
                      All
                    </button>
                    <button
                      type="button"
                      className={`${styles.pillToggleBtn} ${mobileBottleneckTab === "mine" ? styles.pillToggleBtnActive : ""}`}
                      aria-pressed={mobileBottleneckTab === "mine"}
                      onClick={() => setMobileBottleneckTab("mine")}
                    >
                      Needs my action
                    </button>
                  </fieldset>
                  <div className={styles.bottleneckList}>
                    {mobileBottlenecks.length === 0 ? (
                      <div className={styles.focusBarSummary}>
                        No bottlenecks match this filter.
                      </div>
                    ) : (
                      mobileBottlenecks.slice(0, 5).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className={styles.bottleneckRow}
                          onClick={() => {
                            onSelectFocus(item.id);
                            setMobilePreviewNodeId(item.id);
                            setMobileSheet(null);
                          }}
                        >
                          <span className={styles.bottleneckRowTitle}>{item.title}</span>
                          <span className={styles.bottleneckRowMeta}>
                            <span className={styles.metaChip}>{item.statusLabel}</span>
                            <span
                              className={
                                item.impactBadgeKind === "unlocks"
                                  ? styles.impactBadgeUnlocks
                                  : styles.impactBadgeHelps
                              }
                            >
                              {item.impactBadgeKind === "unlocks"
                                ? `Unlocks ${item.totalBlastRadius}`
                                : `Helps move ${item.totalBlastRadius}`}
                            </span>
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}

              {mobileSheet === "display" && (
                <div>
                  <div className={styles.sheetSection}>
                    <div className={styles.toolbarCounter}>
                      Showing {projection.counts.visibleCount} of{" "}
                      {projection.counts.totalBlockableCount}
                    </div>
                  </div>
                  <div className={styles.sheetSection}>
                    <div className={styles.checkboxList}>
                      <label className={styles.checkboxItem}>
                        <input
                          type="checkbox"
                          checked={filters.showDeferred}
                          onChange={() =>
                            onUpdateFilters((prev) => ({
                              ...prev,
                              showDeferred: !prev.showDeferred,
                            }))
                          }
                        />
                        <span>Show Paused</span>
                      </label>
                      <label className={styles.checkboxItem}>
                        <input
                          type="checkbox"
                          checked={filters.showResolved}
                          onChange={() =>
                            onUpdateFilters((prev) => ({
                              ...prev,
                              showResolved: !prev.showResolved,
                            }))
                          }
                        />
                        <span>Show Resolved</span>
                      </label>
                      <label className={styles.checkboxItem}>
                        <input
                          type="checkbox"
                          checked={isStandaloneShown}
                          onChange={() =>
                            onUpdateFilters((prev) => ({
                              ...prev,
                              showStandalone: !isStandaloneShown,
                            }))
                          }
                        />
                        <span>Show Standalone ({standaloneTotalCount})</span>
                      </label>
                      {projection.standaloneNodeIds.length > 0 &&
                        projection.connectedNodeIds.length > 0 && (
                          <button
                            type="button"
                            className={styles.toolbarChip}
                            onClick={() => {
                              jumpToShelf();
                              setMobileSheet(null);
                            }}
                          >
                            Jump to shelf ({projection.standaloneNodeIds.length})
                          </button>
                        )}
                    </div>
                  </div>
                  <GraphLegendContent />
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

export function GraphCanvas(props: GraphCanvasProps): React.JSX.Element {
  return (
    <ReactFlowProvider>
      <GraphCanvasInner {...props} />
    </ReactFlowProvider>
  );
}

export default GraphCanvas;

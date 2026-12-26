import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type CasaOpsGraph,
  compareIds,
  compareStringsDeterministic,
  type DerivedBlockableBase,
  type DerivedGraphState,
  type EntityId,
  getNodeLineage,
  getOwnRecordValue,
  type IsoDate,
  type Priority,
} from "../../domain";
import { computeFocusHighlight } from "./focus";
import styles from "./LineageView.module.css";
import { projectGraphCanvas } from "./projection";
import type {
  BottleneckItem,
  GraphFilterState,
  GraphNodeViewModel,
  GraphNodeVisualState,
} from "./types";

export interface LineageViewProps {
  readonly graph: CasaOpsGraph;
  readonly derived: DerivedGraphState;
  readonly today: IsoDate;
  readonly focusId: EntityId | null;
  readonly graphFocusStack: readonly EntityId[];
  readonly filters: GraphFilterState;
  readonly bottlenecksAll: readonly BottleneckItem[];
  readonly bottlenecksMine: readonly BottleneckItem[];
  readonly pinnedCompletedId: EntityId | null;
  readonly onPushFocus: (entityId: EntityId) => void;
  readonly onPopFocus: () => void;
  readonly onSelectFocus: (entityId: EntityId) => void;
  readonly onUpdateFilters: (updater: (prev: GraphFilterState) => GraphFilterState) => void;
  readonly onInspectEntity: (entityId: EntityId) => void;
  readonly onSwitchToMap: () => void;
  readonly onUndoPinned: () => void;
  readonly onShowResolved: () => void;
  readonly onOpenCapture: () => void;
  readonly onBackToFocus: () => void;
}

type FocusSheetTab = "top" | "spaces" | "bundles" | "contacts" | "gates";
type DownstreamGrouping = "room" | "distance";
type BottleneckFilterMode = "all" | "mine";

interface InheritedCauseItem {
  readonly id: EntityId;
  readonly title: string;
  readonly kind: "deliverable" | "task";
}

interface GroupTarget {
  readonly id: EntityId;
  readonly kind: "space" | "bundle" | "contact";
  readonly label: string;
  readonly title: string;
}

const MONTH_ABBR = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const PRIORITY_RANK: Readonly<Record<Priority, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

const ALL_VISIBLE_FILTERS: GraphFilterState = {
  spaceIds: [],
  bundleIds: [],
  gateIds: [],
  contactIds: [],
  showDeferred: true,
  showResolved: true,
  showStandalone: true,
  highlightBottlenecks: false,
};

function parseIsoDateUtcMs(isoDate: IsoDate): number | null {
  const parts = isoDate.split("-");
  if (parts.length !== 3) {
    return null;
  }
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  return Date.UTC(year, month - 1, day);
}

function formatShortDate(isoDate: IsoDate): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) {
    return isoDate;
  }
  const monthName = MONTH_ABBR[Number(parts[1]) - 1];
  const day = Number(parts[2]);
  if (monthName === undefined || !Number.isInteger(day)) {
    return isoDate;
  }
  return `${monthName} ${day}`;
}

function formatDaysUntil(today: IsoDate, targetDate: IsoDate): string {
  const fromMs = parseIsoDateUtcMs(today);
  const toMs = parseIsoDateUtcMs(targetDate);
  if (fromMs === null || toMs === null) {
    return "";
  }
  const days = Math.round((toMs - fromMs) / 86_400_000);
  if (days <= 0) {
    return "Today";
  }
  return days === 1 ? "In 1 day" : `In ${days} days`;
}

function formatWaitDateBanner(today: IsoDate, unlockDate: IsoDate): string {
  const shortDate = formatShortDate(unlockDate);
  const inDays = formatDaysUntil(today, unlockDate);
  return inDays !== "" ? `Wait date · ${shortDate} · ${inDays}` : `Wait date · ${shortDate}`;
}

function formatSubGateCount(count: number): string {
  return count === 1 ? "Waiting on 1 sub-gate" : `Waiting on ${count} sub-gates`;
}

function getDerivedBlockableNode(
  derived: DerivedGraphState,
  entityId: EntityId,
): DerivedBlockableBase | undefined {
  return (
    getOwnRecordValue(derived.gates, entityId) ??
    getOwnRecordValue(derived.deliverables, entityId) ??
    getOwnRecordValue(derived.tasks, entityId)
  );
}

function getEntityDisplayTitle(graph: CasaOpsGraph, entityId: EntityId): string {
  return (
    getOwnRecordValue(graph.gates, entityId)?.title ??
    getOwnRecordValue(graph.deliverables, entityId)?.title ??
    getOwnRecordValue(graph.tasks, entityId)?.title ??
    getOwnRecordValue(graph.spaces, entityId)?.title ??
    getOwnRecordValue(graph.bundles, entityId)?.title ??
    getOwnRecordValue(graph.contacts, entityId)?.name ??
    entityId
  );
}

function resolveGroupTarget(graph: CasaOpsGraph, entityId: EntityId): GroupTarget | null {
  const space = getOwnRecordValue(graph.spaces, entityId);
  if (space !== undefined) {
    return { id: space.id, kind: "space", label: "Space", title: space.title };
  }
  const bundle = getOwnRecordValue(graph.bundles, entityId);
  if (bundle !== undefined) {
    return { id: bundle.id, kind: "bundle", label: "Bundle", title: bundle.title };
  }
  const contact = getOwnRecordValue(graph.contacts, entityId);
  if (contact !== undefined) {
    return { id: contact.id, kind: "contact", label: "Contact", title: contact.name };
  }
  return null;
}

function isNodeVisibleUnderFilters(node: GraphNodeViewModel, filters: GraphFilterState): boolean {
  if (node.isResolved) {
    return filters.showResolved;
  }
  if (node.isEffectivelyDeferred) {
    return filters.showDeferred || node.visualState === "deferred_conflict";
  }
  return true;
}

function statusPillClassName(visualState: GraphNodeVisualState, isOverdue = false): string {
  if (visualState === "waiting_external" && isOverdue) {
    return `${styles.statusPill} ${styles.state_waiting_overdue}`;
  }
  switch (visualState) {
    case "resolved":
      return `${styles.statusPill} ${styles.state_resolved}`;
    case "deferred_conflict":
      return `${styles.statusPill} ${styles.state_deferred_conflict}`;
    case "deferred":
      return `${styles.statusPill} ${styles.state_deferred}`;
    case "ready":
      return `${styles.statusPill} ${styles.state_ready}`;
    case "upcoming_date":
      return `${styles.statusPill} ${styles.state_upcoming_date}`;
    case "blocked":
      return `${styles.statusPill} ${styles.state_blocked}`;
    case "waiting_external":
      return `${styles.statusPill} ${styles.state_waiting_external}`;
    case "actionable":
      return `${styles.statusPill} ${styles.state_actionable}`;
  }
}

function formatEntityTypeLabel(node: GraphNodeViewModel): string {
  if (node.entityType === "gate") {
    return "Gate";
  }
  if (node.entityType === "deliverable") {
    return "Deliverable";
  }
  return node.executionType !== null ? `Task · ${node.executionLabel}` : "Task";
}

function expandDescendantSpaceIds(spaceId: EntityId, graph: CasaOpsGraph): ReadonlySet<EntityId> {
  const result = new Set<EntityId>([spaceId]);
  let added = true;
  while (added) {
    added = false;
    for (const space of Object.values(graph.spaces)) {
      if (space.parent_id !== null && result.has(space.parent_id) && !result.has(space.id)) {
        result.add(space.id);
        added = true;
      }
    }
  }
  return result;
}

function collectConnectedBlockableIds(graph: CasaOpsGraph): ReadonlySet<EntityId> {
  const connected = new Set<EntityId>();
  const isBlockable = (id: EntityId): boolean =>
    getOwnRecordValue(graph.gates, id) !== undefined ||
    getOwnRecordValue(graph.deliverables, id) !== undefined ||
    getOwnRecordValue(graph.tasks, id) !== undefined;

  for (const edge of graph.edges.depends_on) {
    if (isBlockable(edge.from_id) && isBlockable(edge.to_id)) {
      connected.add(edge.from_id);
      connected.add(edge.to_id);
    }
  }
  for (const edge of graph.edges.fulfills) {
    if (isBlockable(edge.task_id) && isBlockable(edge.deliverable_id)) {
      connected.add(edge.task_id);
      connected.add(edge.deliverable_id);
    }
  }
  for (const edge of graph.edges.advances) {
    if (isBlockable(edge.task_id) && isBlockable(edge.gate_id)) {
      connected.add(edge.task_id);
      connected.add(edge.gate_id);
    }
  }
  for (const task of Object.values(graph.tasks)) {
    if (task.parent_id !== null && isBlockable(task.parent_id)) {
      connected.add(task.id);
      connected.add(task.parent_id);
    }
  }
  for (const gate of Object.values(graph.gates)) {
    if (gate.parent_id !== null && isBlockable(gate.parent_id)) {
      connected.add(gate.id);
      connected.add(gate.parent_id);
    }
  }
  return connected;
}

function compareNodesByPriorityThenTitle(a: GraphNodeViewModel, b: GraphNodeViewModel): number {
  const rankDiff = PRIORITY_RANK[a.effectivePriority] - PRIORITY_RANK[b.effectivePriority];
  if (rankDiff !== 0) {
    return rankDiff;
  }
  const titleDiff = compareStringsDeterministic(a.title.toLowerCase(), b.title.toLowerCase());
  return titleDiff !== 0 ? titleDiff : compareIds(a.id, b.id);
}

function compareNodesByTitle(a: GraphNodeViewModel, b: GraphNodeViewModel): number {
  const titleDiff = compareStringsDeterministic(a.title.toLowerCase(), b.title.toLowerCase());
  return titleDiff !== 0 ? titleDiff : compareIds(a.id, b.id);
}

function pickPrimaryRootBlocker(
  roots: readonly GraphNodeViewModel[],
  directs: readonly GraphNodeViewModel[],
): GraphNodeViewModel | null {
  const candidates = roots.length > 0 ? roots : directs;
  if (candidates.length === 0) {
    return null;
  }
  const score = (node: GraphNodeViewModel): number => {
    if (node.visualState === "actionable" && node.statusLabel === "Actionable now") {
      return 0;
    }
    if (node.visualState === "deferred_conflict") {
      return 1;
    }
    if (node.visualState === "ready") {
      return 2;
    }
    if (node.visualState === "actionable") {
      return 3;
    }
    if (node.visualState === "waiting_external") {
      return 4;
    }
    return 5;
  };

  return (
    [...candidates].sort((a, b) => {
      const scoreDiff = score(a) - score(b);
      return scoreDiff !== 0 ? scoreDiff : compareNodesByPriorityThenTitle(a, b);
    })[0] ?? null
  );
}

export function LineageView(props: LineageViewProps): React.JSX.Element {
  const {
    graph,
    derived,
    today,
    focusId,
    graphFocusStack,
    filters,
    bottlenecksAll,
    bottlenecksMine,
    pinnedCompletedId,
    onPushFocus,
    onPopFocus,
    onSelectFocus,
    onUpdateFilters,
    onInspectEntity,
    onSwitchToMap,
    onUndoPinned,
    onShowResolved,
    onOpenCapture,
    onBackToFocus,
  } = props;

  const [isDisplaySheetOpen, setIsDisplaySheetOpen] = useState(false);
  const [isFocusSheetOpen, setIsFocusSheetOpen] = useState(false);
  const [focusSheetTab, setFocusSheetTab] = useState<FocusSheetTab>("top");
  const [bottleneckMode, setBottleneckMode] = useState<BottleneckFilterMode>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [sheetSpaceId, setSheetSpaceId] = useState<EntityId | "">("");
  const [sheetBundleId, setSheetBundleId] = useState<EntityId | "">("");
  const [downstreamGrouping, setDownstreamGrouping] = useState<DownstreamGrouping>("room");
  const [blockerExpandOverride, setBlockerExpandOverride] = useState<{
    readonly focusId: EntityId;
    readonly expanded: boolean;
  } | null>(null);

  const centerCardRef = useRef<HTMLElement | null>(null);
  const subGatesSectionRef = useRef<HTMLDivElement | null>(null);
  const prevEffectiveFocusRef = useRef<EntityId | null>(null);

  // Full lookup projection of all blockable nodes (zero domain duplication)
  const allNodesProjection = useMemo(
    () =>
      projectGraphCanvas(graph, derived, ALL_VISIBLE_FILTERS, today, {
        focusId,
        pinnedCompletedId,
      }),
    [graph, derived, today, focusId, pinnedCompletedId],
  );
  const allNodesById = allNodesProjection.nodesById;

  const connectedIds = useMemo(() => collectConnectedBlockableIds(graph), [graph]);

  // Smart Landing resolution when focusId === null
  const landingResolution = useMemo(() => {
    if (focusId !== null) {
      const blockable = allNodesById.get(focusId);
      if (blockable !== undefined) {
        return { kind: "node" as const, id: focusId, isTopBottleneckLanding: false };
      }
      const group = resolveGroupTarget(graph, focusId);
      if (group !== null) {
        return { kind: "group" as const, group, isTopBottleneckLanding: false };
      }
    }

    if (allNodesProjection.nodes.length === 0) {
      return { kind: "empty_graph" as const };
    }

    if (bottlenecksAll.length > 0) {
      const topId = bottlenecksAll[0]?.id;
      if (topId !== undefined && allNodesById.has(topId)) {
        return { kind: "node" as const, id: topId, isTopBottleneckLanding: true };
      }
    }

    if (connectedIds.size > 0) {
      const activeConnected = allNodesProjection.nodes
        .filter(
          (node) => connectedIds.has(node.id) && !node.isResolved && !node.isEffectivelyDeferred,
        )
        .sort(compareNodesByPriorityThenTitle);
      if (activeConnected[0] !== undefined) {
        return {
          kind: "node" as const,
          id: activeConnected[0].id,
          isTopBottleneckLanding: false,
        };
      }
      return { kind: "no_active_connected" as const };
    }

    return { kind: "no_chains" as const };
  }, [focusId, allNodesById, allNodesProjection.nodes, bottlenecksAll, connectedIds, graph]);

  const effectiveFocusId: EntityId | null =
    landingResolution.kind === "node"
      ? landingResolution.id
      : landingResolution.kind === "group"
        ? landingResolution.group.id
        : null;

  // Smoothly scroll Focused Card into view when re-centering on a new node
  useEffect(() => {
    if (
      effectiveFocusId !== null &&
      prevEffectiveFocusRef.current !== null &&
      prevEffectiveFocusRef.current !== effectiveFocusId
    ) {
      centerCardRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    }
    prevEffectiveFocusRef.current = effectiveFocusId;
  }, [effectiveFocusId]);

  // Global Escape handler for bottom sheets
  useEffect(() => {
    if (!isDisplaySheetOpen && !isFocusSheetOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setIsDisplaySheetOpen(false);
        setIsFocusSheetOpen(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isDisplaySheetOpen, isFocusSheetOpen]);

  // Group focus projection & highlight (only computed when focused on a Space, Bundle, or Contact)
  const groupSummaryData = useMemo(() => {
    if (landingResolution.kind !== "group") {
      return null;
    }
    const groupId = landingResolution.group.id;
    const groupProjection = projectGraphCanvas(
      graph,
      derived,
      {
        spaceIds: [],
        bundleIds: [],
        gateIds: [],
        contactIds: [],
        showDeferred: filters.showDeferred,
        showResolved: filters.showResolved,
        showStandalone: true,
        highlightBottlenecks: false,
      },
      today,
      { focusId: groupId, pinnedCompletedId },
    );
    const highlight = computeFocusHighlight(graph, derived, groupId, groupProjection, {
      showResolved: filters.showResolved,
    });
    if (highlight === null) {
      return null;
    }

    const externalBlockers: GraphNodeViewModel[] = [];
    for (const id of highlight.upstreamRootIds) {
      const node = allNodesById.get(id);
      if (node !== undefined && isNodeVisibleUnderFilters(node, filters)) {
        externalBlockers.push(node);
      }
    }
    externalBlockers.sort(compareNodesByPriorityThenTitle);

    const members: GraphNodeViewModel[] = [];
    for (const id of highlight.memberIds) {
      const node = groupProjection.nodesById.get(id);
      if (node !== undefined) {
        members.push(node);
      }
    }
    members.sort(compareNodesByPriorityThenTitle);

    const immediateSet = new Set<EntityId>(highlight.downstreamImmediateIds);
    const downstreamIds = [...highlight.downstreamImmediateIds, ...highlight.downstreamPartialIds];
    const externalDownstream: {
      readonly node: GraphNodeViewModel;
      readonly isImmediate: boolean;
    }[] = [];
    const seenDownstream = new Set<EntityId>();
    for (const id of downstreamIds) {
      if (seenDownstream.has(id)) {
        continue;
      }
      seenDownstream.add(id);
      const node = allNodesById.get(id);
      if (node !== undefined && isNodeVisibleUnderFilters(node, filters)) {
        externalDownstream.push({ node, isImmediate: immediateSet.has(id) });
      }
    }
    externalDownstream.sort((a, b) => compareNodesByPriorityThenTitle(a.node, b.node));

    return {
      group: landingResolution.group,
      externalBlockers,
      members,
      externalDownstream,
    };
  }, [landingResolution, graph, derived, filters, today, pinnedCompletedId, allNodesById]);

  // Space & Bundle membership helper for Focus… bottom sheet filtering
  const nodeMatchesSheetFilters = useMemo(() => {
    const expandedSpaces =
      sheetSpaceId !== "" ? expandDescendantSpaceIds(sheetSpaceId, graph) : null;

    return (node: GraphNodeViewModel): boolean => {
      if (expandedSpaces !== null) {
        let matchesSpace = node.spaceIds.some((id) => expandedSpaces.has(id));
        if (!matchesSpace && node.entityType === "gate") {
          for (const edge of graph.edges.advances) {
            if (edge.gate_id === node.id) {
              const advNode = allNodesById.get(edge.task_id);
              if (advNode?.spaceIds.some((id) => expandedSpaces.has(id))) {
                matchesSpace = true;
                break;
              }
            }
          }
          if (!matchesSpace) {
            for (const edge of graph.edges.depends_on) {
              if (edge.to_id === node.id) {
                const depNode = allNodesById.get(edge.from_id);
                if (depNode?.spaceIds.some((id) => expandedSpaces.has(id))) {
                  matchesSpace = true;
                  break;
                }
              }
            }
          }
        }
        if (!matchesSpace) {
          return false;
        }
      }

      if (sheetBundleId !== "") {
        let matchesBundle = node.bundleIds.includes(sheetBundleId);
        if (!matchesBundle && node.entityType === "gate") {
          for (const edge of graph.edges.advances) {
            if (edge.gate_id === node.id) {
              const advNode = allNodesById.get(edge.task_id);
              if (advNode?.bundleIds.includes(sheetBundleId)) {
                matchesBundle = true;
                break;
              }
            }
          }
          if (!matchesBundle) {
            for (const edge of graph.edges.depends_on) {
              if (edge.to_id === node.id) {
                const depNode = allNodesById.get(edge.from_id);
                if (depNode?.bundleIds.includes(sheetBundleId)) {
                  matchesBundle = true;
                  break;
                }
              }
            }
          }
        }
        if (!matchesBundle) {
          return false;
        }
      }

      return true;
    };
  }, [sheetSpaceId, sheetBundleId, graph, allNodesById]);

  const sortedSpaces = useMemo(
    () =>
      Object.values(graph.spaces).sort((a, b) => {
        const cmp = compareStringsDeterministic(a.title.toLowerCase(), b.title.toLowerCase());
        return cmp !== 0 ? cmp : compareIds(a.id, b.id);
      }),
    [graph.spaces],
  );

  const sortedBundles = useMemo(
    () =>
      Object.values(graph.bundles).sort((a, b) => {
        const cmp = compareStringsDeterministic(a.title.toLowerCase(), b.title.toLowerCase());
        return cmp !== 0 ? cmp : compareIds(a.id, b.id);
      }),
    [graph.bundles],
  );

  const sortedContacts = useMemo(
    () =>
      Object.values(graph.contacts).sort((a, b) => {
        const cmp = compareStringsDeterministic(a.name.toLowerCase(), b.name.toLowerCase());
        return cmp !== 0 ? cmp : compareIds(a.id, b.id);
      }),
    [graph.contacts],
  );

  const hasBackHistory = graphFocusStack.length > 1;
  const previousFocusId =
    graphFocusStack.length > 1 ? (graphFocusStack[graphFocusStack.length - 2] ?? null) : null;
  const previousFocusTitle =
    previousFocusId !== null ? getEntityDisplayTitle(graph, previousFocusId) : null;
  const hasDisplayOverrides = filters.showResolved || filters.showDeferred;

  const handleSelectFromSheet = (entityId: EntityId): void => {
    onSelectFocus(entityId);
    setIsFocusSheetOpen(false);
  };

  // Single-node 3-Band Chain calculation
  const focusedNode =
    landingResolution.kind === "node" ? (allNodesById.get(landingResolution.id) ?? null) : null;
  const focusedDerived =
    focusedNode !== null ? getDerivedBlockableNode(derived, focusedNode.id) : undefined;

  const singleNodeData = useMemo(() => {
    if (focusedNode === null || focusedDerived === undefined) {
      return null;
    }

    const nodeId = focusedNode.id;

    // 1. Upstream / Band 1 data
    const directOperationalIdSet = new Set<EntityId>();
    const inheritedCauses: InheritedCauseItem[] = [];
    const seenInheritedIds = new Set<EntityId>();
    let unlockDate: IsoDate | null = null;

    for (const reason of focusedDerived.blocking_reasons) {
      if (reason.kind === "depends_on") {
        directOperationalIdSet.add(reason.source_id);
      } else if (reason.kind === "inherited_from_deliverable") {
        if (!seenInheritedIds.has(reason.deliverable_id)) {
          seenInheritedIds.add(reason.deliverable_id);
          const deliv = getOwnRecordValue(graph.deliverables, reason.deliverable_id);
          if (deliv !== undefined) {
            inheritedCauses.push({ id: deliv.id, title: deliv.title, kind: "deliverable" });
          }
        }
      } else if (reason.kind === "inherited_from_parent_task") {
        if (!seenInheritedIds.has(reason.ancestor_id)) {
          seenInheritedIds.add(reason.ancestor_id);
          const parentTask = getOwnRecordValue(graph.tasks, reason.ancestor_id);
          if (parentTask !== undefined) {
            inheritedCauses.push({ id: parentTask.id, title: parentTask.title, kind: "task" });
          }
        }
      } else if (reason.kind === "unlock_date") {
        unlockDate = reason.unlock_date;
      }
    }

    // Collect direct DEPENDS_ON blockers (unresolved operational + resolved if showResolved)
    const directBlockerNodes: GraphNodeViewModel[] = [];
    const seenDirect = new Set<EntityId>();
    for (const edge of graph.edges.depends_on) {
      if (edge.from_id !== nodeId || seenDirect.has(edge.to_id)) {
        continue;
      }
      const blockerNode = allNodesById.get(edge.to_id);
      if (blockerNode === undefined) {
        continue;
      }
      const isOperational = directOperationalIdSet.has(blockerNode.id);
      if (isOperational || isNodeVisibleUnderFilters(blockerNode, filters)) {
        seenDirect.add(blockerNode.id);
        directBlockerNodes.push(blockerNode);
      }
    }
    directBlockerNodes.sort(compareNodesByPriorityThenTitle);

    const operationalDirectNodes = directBlockerNodes.filter((n) =>
      directOperationalIdSet.has(n.id),
    );

    const rootBlockerNodes: GraphNodeViewModel[] = [];
    const seenRoots = new Set<EntityId>();
    for (const rb of focusedDerived.root_blockers) {
      if (rb.node_id === nodeId || seenRoots.has(rb.node_id)) {
        continue;
      }
      const rbNode = allNodesById.get(rb.node_id);
      if (rbNode !== undefined) {
        seenRoots.add(rb.node_id);
        rootBlockerNodes.push(rbNode);
      }
    }
    rootBlockerNodes.sort(compareNodesByPriorityThenTitle);

    const hasMultiHopRoots = rootBlockerNodes.some((rb) => !directOperationalIdSet.has(rb.id));
    const operationalBlockerCount =
      operationalDirectNodes.length + inheritedCauses.length > 0
        ? operationalDirectNodes.length + inheritedCauses.length
        : focusedDerived.is_blocked && !focusedDerived.is_date_only_wait
          ? rootBlockerNodes.length
          : 0;
    const hasOperationalBlocker = operationalBlockerCount > 0;
    const isDualBlockedGate =
      focusedNode.entityType === "gate" && hasOperationalBlocker && unlockDate !== null;
    const lockedSubGateCount =
      focusedNode.entityType === "gate"
        ? (getOwnRecordValue(derived.gates, nodeId)?.locked_sub_gate_count ?? 0)
        : 0;

    const shouldStartCollapsed =
      operationalBlockerCount >= 2 ||
      isDualBlockedGate ||
      hasMultiHopRoots ||
      inheritedCauses.length > 0;

    const primaryRootBlocker = pickPrimaryRootBlocker(rootBlockerNodes, operationalDirectNodes);

    // 2. Band 2 contextual sub-lists (strictly separated from upstream & downstream)
    const executionSteps: GraphNodeViewModel[] = [];
    const subGates: { readonly node: GraphNodeViewModel; readonly isUnlocked: boolean }[] = [];
    const pushingActions: GraphNodeViewModel[] = [];
    const subtasks: GraphNodeViewModel[] = [];
    const deliversChips: GraphNodeViewModel[] = [];
    const pushesChips: GraphNodeViewModel[] = [];
    let parentChip: { readonly id: EntityId; readonly title: string } | null = null;

    if (focusedNode.entityType === "deliverable") {
      for (const edge of graph.edges.fulfills) {
        if (edge.deliverable_id === nodeId) {
          const stepNode = allNodesById.get(edge.task_id);
          if (stepNode !== undefined) {
            executionSteps.push(stepNode);
          }
        }
      }
      executionSteps.sort(compareNodesByTitle);
    } else if (focusedNode.entityType === "gate") {
      const gate = getOwnRecordValue(graph.gates, nodeId);
      if (gate?.parent_id !== null && gate !== undefined) {
        const parentGate = getOwnRecordValue(graph.gates, gate.parent_id);
        if (parentGate !== undefined) {
          parentChip = { id: parentGate.id, title: parentGate.title };
        }
      }
      for (const candidateGate of Object.values(graph.gates)) {
        if (candidateGate.parent_id === nodeId) {
          const subNode = allNodesById.get(candidateGate.id);
          if (subNode !== undefined) {
            subGates.push({ node: subNode, isUnlocked: candidateGate.status === "unlocked" });
          }
        }
      }
      subGates.sort((a, b) => compareNodesByTitle(a.node, b.node));

      for (const edge of graph.edges.advances) {
        if (edge.gate_id === nodeId) {
          const advNode = allNodesById.get(edge.task_id);
          if (advNode !== undefined) {
            pushingActions.push(advNode);
          }
        }
      }
      pushingActions.sort(compareNodesByTitle);
    } else {
      const task = getOwnRecordValue(graph.tasks, nodeId);
      if (task?.parent_id !== null && task !== undefined) {
        const parentTask = getOwnRecordValue(graph.tasks, task.parent_id);
        if (parentTask !== undefined) {
          parentChip = { id: parentTask.id, title: parentTask.title };
        }
      }
      for (const candidateTask of Object.values(graph.tasks)) {
        if (candidateTask.parent_id === nodeId) {
          const childNode = allNodesById.get(candidateTask.id);
          if (childNode !== undefined) {
            subtasks.push(childNode);
          }
        }
      }
      subtasks.sort(compareNodesByTitle);

      for (const edge of graph.edges.fulfills) {
        if (edge.task_id === nodeId) {
          const delivNode = allNodesById.get(edge.deliverable_id);
          if (delivNode !== undefined) {
            deliversChips.push(delivNode);
          }
        }
      }
      deliversChips.sort(compareNodesByTitle);

      for (const edge of graph.edges.advances) {
        if (edge.task_id === nodeId) {
          const gateNode = allNodesById.get(edge.gate_id);
          if (gateNode !== undefined) {
            pushesChips.push(gateNode);
          }
        }
      }
      pushesChips.sort(compareNodesByTitle);
    }

    // Room & Bundle chips for Band 2
    const spaceChips = focusedNode.spaceIds
      .map((id) => getOwnRecordValue(graph.spaces, id))
      .filter((s): s is NonNullable<typeof s> => s !== undefined);
    const bundleChips = focusedNode.bundleIds
      .map((id) => getOwnRecordValue(graph.bundles, id))
      .filter((b): b is NonNullable<typeof b> => b !== undefined);

    // 3. Band 3 Downstream data
    const directDownstreamSet = new Set<EntityId>();
    for (const edge of graph.edges.depends_on) {
      if (edge.to_id === nodeId) {
        directDownstreamSet.add(edge.from_id);
      }
    }
    for (const edge of graph.edges.fulfills) {
      if (edge.task_id === nodeId) {
        directDownstreamSet.add(edge.deliverable_id);
      }
    }
    for (const edge of graph.edges.advances) {
      if (edge.task_id === nodeId) {
        directDownstreamSet.add(edge.gate_id);
      }
    }
    if (focusedNode.entityType === "task") {
      const parentId = getOwnRecordValue(graph.tasks, nodeId)?.parent_id ?? null;
      if (parentId !== null) {
        directDownstreamSet.add(parentId);
      }
    } else if (focusedNode.entityType === "gate") {
      const parentId = getOwnRecordValue(graph.gates, nodeId)?.parent_id ?? null;
      if (parentId !== null) {
        directDownstreamSet.add(parentId);
      }
    }

    const immediateUnblockSet = new Set<EntityId>(focusedNode.blastRadius.immediately_unblocks_ids);
    const downstreamIdSet = new Set<EntityId>();

    if (focusedNode.isResolved) {
      const lineage = getNodeLineage(graph, derived, nodeId, {
        include_resolved: filters.showResolved,
      });
      if (lineage.ok) {
        for (const depId of lineage.value.downstream_transitive_dependent_ids) {
          downstreamIdSet.add(depId);
        }
      }
      // Also ensure direct dependents (e.g. if lineage omits resolved root edges) are included
      for (const directId of directDownstreamSet) {
        downstreamIdSet.add(directId);
      }
    } else {
      for (const depId of focusedNode.blastRadius.downstream_ids) {
        downstreamIdSet.add(depId);
      }
      if (filters.showResolved) {
        const lineage = getNodeLineage(graph, derived, nodeId, { include_resolved: true });
        if (lineage.ok) {
          for (const depId of lineage.value.downstream_transitive_dependent_ids) {
            downstreamIdSet.add(depId);
          }
        }
      }
    }
    downstreamIdSet.delete(nodeId);

    const downstreamNodes: GraphNodeViewModel[] = [];
    for (const depId of downstreamIdSet) {
      const depNode = allNodesById.get(depId);
      if (depNode !== undefined && isNodeVisibleUnderFilters(depNode, filters)) {
        downstreamNodes.push(depNode);
      }
    }
    downstreamNodes.sort(compareNodesByPriorityThenTitle);

    return {
      directBlockerNodes,
      inheritedCauses,
      unlockDate,
      rootBlockerNodes,
      hasMultiHopRoots,
      operationalBlockerCount,
      hasOperationalBlocker,
      isDualBlockedGate,
      lockedSubGateCount,
      shouldStartCollapsed,
      primaryRootBlocker,
      executionSteps,
      subGates,
      pushingActions,
      subtasks,
      deliversChips,
      pushesChips,
      parentChip,
      spaceChips,
      bundleChips,
      directDownstreamSet,
      immediateUnblockSet,
      downstreamNodes,
    };
  }, [focusedNode, focusedDerived, graph, derived, allNodesById, filters]);

  const isBlockersExpanded =
    focusedNode !== null && singleNodeData !== null
      ? blockerExpandOverride !== null && blockerExpandOverride.focusId === focusedNode.id
        ? blockerExpandOverride.expanded
        : !singleNodeData.shouldStartCollapsed
      : false;

  const toggleBlockersExpanded = (): void => {
    if (focusedNode === null || singleNodeData === null) {
      return;
    }
    setBlockerExpandOverride({
      focusId: focusedNode.id,
      expanded: !isBlockersExpanded,
    });
  };

  // Focus… sheet filtered collections
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const activeBottlenecks = bottleneckMode === "all" ? bottlenecksAll : bottlenecksMine;
  const filteredBottlenecks = useMemo(
    () =>
      activeBottlenecks.filter((item) => {
        if (normalizedQuery !== "" && !item.title.toLowerCase().includes(normalizedQuery)) {
          return false;
        }
        const node = allNodesById.get(item.id);
        return node !== undefined ? nodeMatchesSheetFilters(node) : true;
      }),
    [activeBottlenecks, normalizedQuery, allNodesById, nodeMatchesSheetFilters],
  );

  const visibleSheetBlockables = useMemo(
    () =>
      allNodesProjection.nodes
        .filter((node) => {
          if (!isNodeVisibleUnderFilters(node, filters)) {
            return false;
          }
          if (normalizedQuery !== "" && !node.title.toLowerCase().includes(normalizedQuery)) {
            return false;
          }
          return nodeMatchesSheetFilters(node);
        })
        .sort(compareNodesByPriorityThenTitle),
    [allNodesProjection.nodes, filters, normalizedQuery, nodeMatchesSheetFilters],
  );

  const visibleSheetGates = useMemo(
    () => visibleSheetBlockables.filter((node) => node.entityType === "gate"),
    [visibleSheetBlockables],
  );

  const hiddenFilterHint =
    !filters.showResolved && !filters.showDeferred
      ? "Paused/resolved hidden — toggle in ⋯"
      : !filters.showResolved
        ? "Resolved hidden — toggle in ⋯"
        : !filters.showDeferred
          ? "Paused hidden — toggle in ⋯"
          : null;

  const renderImpactBadge = (
    kind: "unlocks" | "helps_move" | "none",
    count: number,
  ): React.JSX.Element | null => {
    if (kind === "none" || count <= 0) {
      return null;
    }
    if (kind === "unlocks") {
      return <span className={styles.impactUnlocks}>Unlocks {count}</span>;
    }
    return <span className={styles.impactHelps}>Helps move {count}</span>;
  };

  const renderBand1 = (): React.JSX.Element | null => {
    if (focusedNode === null || singleNodeData === null) {
      return null;
    }

    const {
      hasOperationalBlocker,
      unlockDate,
      lockedSubGateCount,
      isDualBlockedGate,
      operationalBlockerCount,
      shouldStartCollapsed,
      primaryRootBlocker,
      hasMultiHopRoots,
      rootBlockerNodes,
      directBlockerNodes,
      inheritedCauses,
    } = singleNodeData;

    const handleScrollToSubGates = (): void => {
      subGatesSectionRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    };

    // Case 1: 0 operational blockers, 0 future unlock_date, 0 locked sub-gates
    if (!hasOperationalBlocker && unlockDate === null && lockedSubGateCount === 0) {
      return (
        <section className={styles.bandBlockedBy} aria-label="Blocked by">
          <span className={`${styles.calmPill} ${styles.notBlockedPill}`}>Not blocked</span>
        </section>
      );
    }

    // Case 2: Date-only Gate
    if (!hasOperationalBlocker && unlockDate !== null) {
      return (
        <section className={styles.bandBlockedBy} aria-label="Blocked by">
          <span className={`${styles.calmPill} ${styles.waitDatePill}`}>
            {formatWaitDateBanner(today, unlockDate)}
          </span>
          {lockedSubGateCount > 0 ? (
            <button
              type="button"
              className={styles.subGateJumpBtn}
              onClick={handleScrollToSubGates}
            >
              {formatSubGateCount(lockedSubGateCount)}
            </button>
          ) : null}
        </section>
      );
    }

    // Case 3: Unblocked umbrella Gate with locked sub-gates
    if (!hasOperationalBlocker && lockedSubGateCount > 0) {
      return (
        <section className={styles.bandBlockedBy} aria-label="Blocked by">
          <button type="button" className={styles.subGateJumpBtn} onClick={handleScrollToSubGates}>
            {formatSubGateCount(lockedSubGateCount)}
          </button>
        </section>
      );
    }

    const isSingleDirectNoDate =
      !shouldStartCollapsed &&
      directBlockerNodes.length === 1 &&
      inheritedCauses.length === 0 &&
      !isDualBlockedGate &&
      !hasMultiHopRoots;

    if (isSingleDirectNoDate && directBlockerNodes[0] !== undefined) {
      const onlyBlocker = directBlockerNodes[0];
      return (
        <section className={styles.bandBlockedBy} aria-label="Blocked by">
          <button
            type="button"
            className={styles.nodeRowBtn}
            onClick={() => onPushFocus(onlyBlocker.id)}
          >
            <span className={styles.subSectionLabel}>Blocked by</span>
            <span className={styles.nodeRowHeader}>
              <span className={styles.nodeRowTitle}>{onlyBlocker.title}</span>
              <span className={statusPillClassName(onlyBlocker.visualState, onlyBlocker.isOverdue)}>
                {onlyBlocker.statusLabel}
              </span>
            </span>
            <span className={styles.nodeRowMeta}>
              <span>{onlyBlocker.primarySpaceLabel}</span>
              {onlyBlocker.statusDetail !== null ? <span>{onlyBlocker.statusDetail}</span> : null}
            </span>
          </button>
          {lockedSubGateCount > 0 ? (
            <button
              type="button"
              className={styles.subGateJumpBtn}
              onClick={handleScrollToSubGates}
            >
              {formatSubGateCount(lockedSubGateCount)}
            </button>
          ) : null}
        </section>
      );
    }

    // Case 4: >= 1 operational blocker (including dual-blocked Gates & blocked umbrella Gates)
    const headerSummary =
      isDualBlockedGate && unlockDate !== null
        ? `Blocked by ${operationalBlockerCount} · Wait date ${formatShortDate(unlockDate)}`
        : primaryRootBlocker !== null
          ? `Blocked by ${operationalBlockerCount} · Start with: ${primaryRootBlocker.title} (${primaryRootBlocker.statusLabel})`
          : `Blocked by ${operationalBlockerCount}`;

    return (
      <section className={styles.bandBlockedBy} aria-label="Blocked by">
        <button
          type="button"
          className={styles.blockedToggleBtn}
          aria-expanded={isBlockersExpanded}
          onClick={toggleBlockersExpanded}
        >
          <span className={styles.blockedToggleText}>{headerSummary}</span>
          <span className={styles.blockedToggleCue} aria-hidden="true">
            {isBlockersExpanded ? "▴" : "▾"}
          </span>
        </button>

        {isBlockersExpanded ? (
          <div className={styles.expandedBlockers}>
            {hasMultiHopRoots && rootBlockerNodes.length > 0 ? (
              <div className={styles.rootBlockersBox}>
                <p className={styles.subSectionLabel}>Root blockers (Start here)</p>
                <div className={styles.nodeRowList}>
                  {rootBlockerNodes.map((rootNode) => (
                    <button
                      key={`root-${rootNode.id}`}
                      type="button"
                      className={styles.nodeRowBtn}
                      onClick={() => onPushFocus(rootNode.id)}
                    >
                      <span className={styles.nodeRowHeader}>
                        <span className={styles.nodeRowTitle}>{rootNode.title}</span>
                        <span
                          className={statusPillClassName(rootNode.visualState, rootNode.isOverdue)}
                        >
                          {rootNode.statusLabel}
                        </span>
                      </span>
                      <span className={styles.nodeRowMeta}>
                        <span>{rootNode.primarySpaceLabel}</span>
                        {rootNode.statusDetail !== null ? (
                          <span>{rootNode.statusDetail}</span>
                        ) : null}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {directBlockerNodes.length > 0 ? (
              <div className={styles.nodeRowList}>
                {directBlockerNodes.map((blocker) => (
                  <button
                    key={`direct-${blocker.id}`}
                    type="button"
                    className={styles.nodeRowBtn}
                    onClick={() => onPushFocus(blocker.id)}
                  >
                    <span className={styles.nodeRowHeader}>
                      <span className={styles.nodeRowTitle}>{blocker.title}</span>
                      <span className={statusPillClassName(blocker.visualState, blocker.isOverdue)}>
                        {blocker.statusLabel}
                      </span>
                    </span>
                    <span className={styles.nodeRowMeta}>
                      <span>{blocker.primarySpaceLabel}</span>
                      {blocker.statusDetail !== null ? <span>{blocker.statusDetail}</span> : null}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}

            {inheritedCauses.length > 0 ? (
              <div className={styles.nodeRowList}>
                {inheritedCauses.map((cause) => (
                  <button
                    key={`inherited-${cause.id}`}
                    type="button"
                    className={styles.nodeRowBtn}
                    onClick={() => onPushFocus(cause.id)}
                  >
                    <span className={styles.nodeRowTitle}>
                      {cause.kind === "deliverable"
                        ? `Blocked via Deliverable: ${cause.title}`
                        : `Blocked via Parent Task: ${cause.title}`}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}

            {isDualBlockedGate && unlockDate !== null ? (
              <div className={styles.waitDateCard}>{formatWaitDateBanner(today, unlockDate)}</div>
            ) : null}

            {lockedSubGateCount > 0 ? (
              <button
                type="button"
                className={styles.subGateJumpBtn}
                onClick={handleScrollToSubGates}
              >
                {formatSubGateCount(lockedSubGateCount)}
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
    );
  };

  const renderBand2 = (): React.JSX.Element | null => {
    if (focusedNode === null || singleNodeData === null) {
      return null;
    }

    const isPinned = pinnedCompletedId === focusedNode.id && focusedNode.isResolved;
    const immCount = focusedNode.blastRadius.immediately_unblocks_ids.length;
    const totalCount = focusedNode.blastRadius.total;
    const otherCount = Math.max(0, totalCount - immCount);
    const blastSummaryText =
      immCount > 0
        ? otherCount > 0
          ? `Unblocks ${immCount} right away · Helps move ${otherCount} others (${totalCount} total)`
          : `Unblocks ${immCount} right away`
        : totalCount > 0
          ? `Helps move ${totalCount} downstream`
          : null;

    const isHighPriority =
      focusedNode.effectivePriority === "P0" || focusedNode.effectivePriority === "P1";

    return (
      <section ref={centerCardRef} className={styles.centerCard} aria-label="Focused item">
        {isPinned ? (
          <div className={styles.pinnedBanner}>
            <div className={styles.pinnedBannerTop}>
              <span>Completed — pinned</span>
            </div>
            <div className={styles.pinnedActions}>
              {previousFocusTitle !== null ? (
                <button type="button" className={styles.inlineActionBtn} onClick={onPopFocus}>
                  ← Back to {previousFocusTitle}
                </button>
              ) : null}
              <button type="button" className={styles.inlineActionBtn} onClick={onUndoPinned}>
                Undo
              </button>
              <button type="button" className={styles.inlineActionBtn} onClick={onShowResolved}>
                Show resolved
              </button>
            </div>
          </div>
        ) : null}

        <div className={styles.metaRow}>
          <span className={styles.entityTypePill}>{formatEntityTypeLabel(focusedNode)}</span>
          <span
            className={`${styles.priorityPill} ${isHighPriority ? styles.priorityHigh : ""}`}
            title={
              focusedNode.isPriorityInherited && focusedNode.prioritySourceTitle !== null
                ? `Raised by ${focusedNode.prioritySourceTitle}`
                : undefined
            }
          >
            {focusedNode.isPriorityInherited
              ? `${focusedNode.effectivePriority} · raised`
              : focusedNode.effectivePriority}
          </span>
          <span className={statusPillClassName(focusedNode.visualState, focusedNode.isOverdue)}>
            {focusedNode.statusLabel}
          </span>
          {focusedNode.statusDetail !== null && !isPinned ? (
            <span className={styles.chipStatic}>{focusedNode.statusDetail}</span>
          ) : null}
        </div>

        <h2 className={styles.centerTitle}>{focusedNode.title}</h2>

        {focusedNode.isPriorityInherited && focusedNode.prioritySourceTitle !== null ? (
          <p className={styles.prioritySourceHint}>Raised by {focusedNode.prioritySourceTitle}</p>
        ) : null}

        {blastSummaryText !== null ? (
          <p className={styles.blastSummary}>{blastSummaryText}</p>
        ) : null}

        <div className={styles.chipRow}>
          {singleNodeData.spaceChips.length > 0 ? (
            singleNodeData.spaceChips.map((space) => (
              <button
                key={space.id}
                type="button"
                className={styles.chipBtn}
                onClick={() => onPushFocus(space.id)}
              >
                {space.title}
              </button>
            ))
          ) : (
            <span className={styles.chipStatic}>Any room</span>
          )}
          {singleNodeData.bundleChips.map((bundle) => (
            <button
              key={bundle.id}
              type="button"
              className={styles.chipBtn}
              onClick={() => onPushFocus(bundle.id)}
            >
              {bundle.title}
            </button>
          ))}
        </div>

        <div className={styles.primaryCtaRow}>
          <button
            type="button"
            className={styles.primaryCtaBtn}
            onClick={() => onInspectEntity(focusedNode.id)}
          >
            Details &amp; Links
          </button>
        </div>

        {/* Inline Contextual Sub-Lists (strictly separated from Upstream & Downstream) */}
        {focusedNode.entityType === "deliverable" ? (
          <div className={styles.contextSection}>
            <p className={styles.subSectionLabel}>
              Execution Steps ({singleNodeData.executionSteps.length})
            </p>
            {singleNodeData.executionSteps.length === 0 ? (
              <p className={styles.contextNote}>No execution steps yet</p>
            ) : (
              <div className={styles.nodeRowList}>
                {singleNodeData.executionSteps.map((step) => (
                  <button
                    key={step.id}
                    type="button"
                    className={styles.nodeRowBtn}
                    onClick={() => onPushFocus(step.id)}
                  >
                    <span className={styles.nodeRowHeader}>
                      <span className={styles.nodeRowTitle}>{step.title}</span>
                      <span className={statusPillClassName(step.visualState, step.isOverdue)}>
                        {step.statusLabel}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {focusedNode.entityType === "gate" ? (
          <>
            {singleNodeData.parentChip !== null ? (
              <div className={styles.contextSection}>
                <button
                  type="button"
                  className={styles.chipBtn}
                  onClick={() => {
                    if (singleNodeData.parentChip !== null) {
                      onPushFocus(singleNodeData.parentChip.id);
                    }
                  }}
                >
                  Part of: {singleNodeData.parentChip.title}
                </button>
              </div>
            ) : null}

            {singleNodeData.subGates.length > 0 ? (
              <div ref={subGatesSectionRef} className={styles.contextSection}>
                <p className={styles.subSectionLabel}>
                  Sub-gates ({singleNodeData.subGates.length})
                </p>
                <div className={styles.nodeRowList}>
                  {singleNodeData.subGates.map(({ node: subGate, isUnlocked }) => (
                    <button
                      key={subGate.id}
                      type="button"
                      className={styles.nodeRowBtn}
                      onClick={() => onPushFocus(subGate.id)}
                    >
                      <span className={styles.nodeRowHeader}>
                        <span className={styles.nodeRowTitle}>{subGate.title}</span>
                        <span
                          className={
                            isUnlocked
                              ? statusPillClassName("resolved")
                              : statusPillClassName("blocked")
                          }
                        >
                          {isUnlocked ? "Unlocked" : "Locked"}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {singleNodeData.pushingActions.length > 0 ? (
              <div className={styles.contextSection}>
                <p className={styles.subSectionLabel}>
                  Actions Pushing This Gate ({singleNodeData.pushingActions.length})
                </p>
                <p className={styles.contextNote}>Stays unblocked while Gate is locked</p>
                <div className={styles.nodeRowList}>
                  {singleNodeData.pushingActions.map((actionNode) => (
                    <button
                      key={actionNode.id}
                      type="button"
                      className={styles.nodeRowBtn}
                      onClick={() => onPushFocus(actionNode.id)}
                    >
                      <span className={styles.nodeRowHeader}>
                        <span className={styles.nodeRowTitle}>{actionNode.title}</span>
                        <span
                          className={statusPillClassName(
                            actionNode.visualState,
                            actionNode.isOverdue,
                          )}
                        >
                          {actionNode.statusLabel}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        ) : null}

        {focusedNode.entityType === "task" ? (
          <>
            {singleNodeData.parentChip !== null ||
            singleNodeData.deliversChips.length > 0 ||
            singleNodeData.pushesChips.length > 0 ? (
              <div className={styles.contextSection}>
                <div className={styles.chipRow}>
                  {singleNodeData.deliversChips.map((deliv) => (
                    <button
                      key={`delivers-${deliv.id}`}
                      type="button"
                      className={styles.chipBtn}
                      onClick={() => onPushFocus(deliv.id)}
                    >
                      Delivers: {deliv.title}
                    </button>
                  ))}
                  {singleNodeData.pushesChips.map((gate) => (
                    <button
                      key={`pushes-${gate.id}`}
                      type="button"
                      className={styles.chipBtn}
                      onClick={() => onPushFocus(gate.id)}
                    >
                      Pushes: {gate.title}
                    </button>
                  ))}
                  {singleNodeData.parentChip !== null ? (
                    <button
                      type="button"
                      className={styles.chipBtn}
                      onClick={() => {
                        if (singleNodeData.parentChip !== null) {
                          onPushFocus(singleNodeData.parentChip.id);
                        }
                      }}
                    >
                      Part of: {singleNodeData.parentChip.title}
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {singleNodeData.subtasks.length > 0 ? (
              <div className={styles.contextSection}>
                <p className={styles.subSectionLabel}>
                  Subtasks ({singleNodeData.subtasks.length})
                </p>
                <div className={styles.nodeRowList}>
                  {singleNodeData.subtasks.map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      className={styles.nodeRowBtn}
                      onClick={() => onPushFocus(sub.id)}
                    >
                      <span className={styles.nodeRowHeader}>
                        <span className={styles.nodeRowTitle}>{sub.title}</span>
                        <span className={statusPillClassName(sub.visualState, sub.isOverdue)}>
                          {sub.statusLabel}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        ) : null}
      </section>
    );
  };

  const renderDownstreamCard = (dep: GraphNodeViewModel): React.JSX.Element => {
    const isFocusedResolved = focusedNode?.isResolved === true;
    const isImmediate = singleNodeData?.immediateUnblockSet.has(dep.id) === true;

    let badgeLabel: string;
    let badgeClass: string;
    if (isFocusedResolved || dep.isResolved || dep.isEffectivelyDeferred) {
      badgeLabel = dep.statusLabel;
      badgeClass = statusPillClassName(dep.visualState, dep.isOverdue);
    } else if (isImmediate) {
      badgeLabel = "Unblocks right away";
      badgeClass = statusPillClassName("ready");
    } else {
      badgeLabel = "Still needs other blockers";
      badgeClass = statusPillClassName("blocked");
    }

    return (
      <button
        key={dep.id}
        type="button"
        className={styles.nodeRowBtn}
        onClick={() => onPushFocus(dep.id)}
      >
        <span className={styles.nodeRowHeader}>
          <span className={styles.nodeRowTitle}>{dep.title}</span>
          <span className={badgeClass}>{badgeLabel}</span>
        </span>
        <span className={styles.nodeRowMeta}>
          <span>{dep.primarySpaceLabel}</span>
          <span>{dep.effectivePriority}</span>
        </span>
      </button>
    );
  };

  const renderBand3 = (): React.JSX.Element | null => {
    if (focusedNode === null || singleNodeData === null) {
      return null;
    }

    const { downstreamNodes, directDownstreamSet } = singleNodeData;
    const immCount = focusedNode.blastRadius.immediately_unblocks_ids.length;
    const totalCount = downstreamNodes.length;

    const headerTitle =
      totalCount === 0
        ? "Unlocks"
        : focusedNode.isResolved
          ? `Downstream items (${totalCount})`
          : immCount > 0
            ? `Unlocks ${immCount} directly · ${totalCount} total`
            : `Helps move ${totalCount} downstream`;

    const groupedEntries: {
      readonly label: string;
      readonly items: readonly GraphNodeViewModel[];
    }[] = [];

    if (totalCount > 0) {
      if (downstreamGrouping === "room") {
        const byRoom = new Map<string, GraphNodeViewModel[]>();
        for (const dep of downstreamNodes) {
          const room = dep.primarySpaceLabel;
          const list = byRoom.get(room);
          if (list !== undefined) {
            list.push(dep);
          } else {
            byRoom.set(room, [dep]);
          }
        }
        const sortedRooms = [...byRoom.keys()].sort((a, b) => {
          if (a === "Any room" && b !== "Any room") {
            return 1;
          }
          if (b === "Any room" && a !== "Any room") {
            return -1;
          }
          return compareStringsDeterministic(a.toLowerCase(), b.toLowerCase());
        });
        for (const room of sortedRooms) {
          groupedEntries.push({ label: room, items: byRoom.get(room) ?? [] });
        }
      } else {
        const directItems = downstreamNodes.filter((dep) => directDownstreamSet.has(dep.id));
        const furtherItems = downstreamNodes.filter((dep) => !directDownstreamSet.has(dep.id));
        if (directItems.length > 0) {
          groupedEntries.push({ label: "Direct", items: directItems });
        }
        if (furtherItems.length > 0) {
          groupedEntries.push({ label: "Further Downstream", items: furtherItems });
        }
      }
    }

    return (
      <section className={styles.bandDownstream} aria-label="Downstream unlocks">
        <div className={styles.bandHeaderRow}>
          <h3 className={styles.bandHeading}>{headerTitle}</h3>
          {totalCount > 0 ? (
            <fieldset className={styles.segmentedToggle} aria-label="Group downstream items">
              <button
                type="button"
                className={`${styles.segmentedBtn} ${
                  downstreamGrouping === "room" ? styles.segmentedBtnActive : ""
                }`}
                aria-pressed={downstreamGrouping === "room"}
                onClick={() => setDownstreamGrouping("room")}
              >
                By Room
              </button>
              <button
                type="button"
                className={`${styles.segmentedBtn} ${
                  downstreamGrouping === "distance" ? styles.segmentedBtnActive : ""
                }`}
                aria-pressed={downstreamGrouping === "distance"}
                onClick={() => setDownstreamGrouping("distance")}
              >
                By Distance
              </button>
            </fieldset>
          ) : null}
        </div>

        {totalCount === 0 ? (
          <p className={styles.emptyNotice}>Nothing depends on this item yet</p>
        ) : (
          groupedEntries.map((group) => (
            <div key={group.label} className={styles.groupSection}>
              <h4 className={styles.groupHeading}>{group.label}</h4>
              <div className={styles.nodeRowList}>
                {group.items.map((dep) => renderDownstreamCard(dep))}
              </div>
            </div>
          ))
        )}
      </section>
    );
  };

  const renderGroupSummary = (): React.JSX.Element | null => {
    if (groupSummaryData === null) {
      return null;
    }
    const { group, externalBlockers, members, externalDownstream } = groupSummaryData;

    return (
      <>
        <section ref={centerCardRef} className={styles.centerCard} aria-label="Focused group">
          <div className={styles.metaRow}>
            <span className={styles.entityTypePill}>{group.label}</span>
          </div>
          <h2 className={styles.centerTitle}>{group.title}</h2>
          <div className={styles.primaryCtaRow}>
            <button
              type="button"
              className={styles.primaryCtaBtn}
              onClick={() => onInspectEntity(group.id)}
            >
              Details &amp; Links
            </button>
            <button type="button" className={styles.secondaryCtaBtn} onClick={onSwitchToMap}>
              Open Map
            </button>
          </div>
        </section>

        <section
          className={styles.summarySection}
          aria-label="External Blockers Holding This Group Back"
        >
          <h3 className={styles.bandHeading}>
            External Blockers Holding This Group Back ({externalBlockers.length})
          </h3>
          {externalBlockers.length === 0 ? (
            <p className={styles.emptyNotice}>No external blockers holding this group back</p>
          ) : (
            <div className={styles.nodeRowList}>
              {externalBlockers.map((blocker) => (
                <button
                  key={blocker.id}
                  type="button"
                  className={styles.nodeRowBtn}
                  onClick={() => onPushFocus(blocker.id)}
                >
                  <span className={styles.nodeRowHeader}>
                    <span className={styles.nodeRowTitle}>{blocker.title}</span>
                    <span className={statusPillClassName(blocker.visualState, blocker.isOverdue)}>
                      {blocker.statusLabel}
                    </span>
                  </span>
                  <span className={styles.nodeRowMeta}>
                    <span>{blocker.primarySpaceLabel}</span>
                    <span>{blocker.effectivePriority}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className={styles.summarySection} aria-label={`Items in ${group.title}`}>
          <h3 className={styles.bandHeading}>
            Items in {group.title} ({members.length})
          </h3>
          {members.length === 0 ? (
            <p className={styles.emptyNotice}>
              No visible items in this group
              {hiddenFilterHint !== null ? ` (${hiddenFilterHint})` : ""}
            </p>
          ) : (
            <div className={styles.nodeRowList}>
              {members.map((member) => (
                <button
                  key={member.id}
                  type="button"
                  className={styles.nodeRowBtn}
                  onClick={() => onPushFocus(member.id)}
                >
                  <span className={styles.nodeRowHeader}>
                    <span className={styles.nodeRowTitle}>{member.title}</span>
                    <span className={statusPillClassName(member.visualState, member.isOverdue)}>
                      {member.statusLabel}
                    </span>
                  </span>
                  <span className={styles.nodeRowMeta}>
                    <span>{formatEntityTypeLabel(member)}</span>
                    {renderImpactBadge(member.impactBadgeKind, member.impactBadgeCount)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section
          className={styles.summarySection}
          aria-label="Downstream Impact Outside This Group"
        >
          <h3 className={styles.bandHeading}>
            Downstream Impact Outside This Group ({externalDownstream.length})
          </h3>
          {externalDownstream.length === 0 ? (
            <p className={styles.emptyNotice}>No downstream items outside this group</p>
          ) : (
            <div className={styles.nodeRowList}>
              {externalDownstream.map(({ node: dep, isImmediate }) => (
                <button
                  key={dep.id}
                  type="button"
                  className={styles.nodeRowBtn}
                  onClick={() => onPushFocus(dep.id)}
                >
                  <span className={styles.nodeRowHeader}>
                    <span className={styles.nodeRowTitle}>{dep.title}</span>
                    <span
                      className={
                        dep.isResolved || dep.isEffectivelyDeferred
                          ? statusPillClassName(dep.visualState, dep.isOverdue)
                          : isImmediate
                            ? statusPillClassName("ready")
                            : statusPillClassName("blocked")
                      }
                    >
                      {dep.isResolved || dep.isEffectivelyDeferred
                        ? dep.statusLabel
                        : isImmediate
                          ? "Unblocks right away"
                          : "Still needs other blockers"}
                    </span>
                  </span>
                  <span className={styles.nodeRowMeta}>
                    <span>{dep.primarySpaceLabel}</span>
                    <span>{dep.effectivePriority}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      </>
    );
  };

  return (
    <div className={styles.root}>
      {/* Compact 1-Row Sticky Bar (48px height) */}
      <header className={styles.stickyBar}>
        {hasBackHistory ? (
          <button type="button" className={styles.barBtn} onClick={onPopFocus}>
            ← Back
          </button>
        ) : null}

        <button
          type="button"
          className={`${styles.barBtn} ${styles.focusTriggerBtn}`}
          aria-haspopup="dialog"
          aria-expanded={isFocusSheetOpen}
          onClick={() => setIsFocusSheetOpen(true)}
        >
          Focus…
        </button>

        <button type="button" className={styles.barBtn} onClick={onSwitchToMap}>
          Map
        </button>

        <button
          type="button"
          className={`${styles.barBtn} ${styles.displayBtn}`}
          aria-label="Display options"
          aria-haspopup="dialog"
          aria-expanded={isDisplaySheetOpen}
          data-active={hasDisplayOverrides ? "true" : "false"}
          onClick={() => setIsDisplaySheetOpen(true)}
        >
          ⋯{hasDisplayOverrides ? <span className={styles.activeDot} aria-hidden="true" /> : null}
        </button>
      </header>

      <main className={styles.content}>
        {landingResolution.kind === "node" && landingResolution.isTopBottleneckLanding ? (
          <div className={styles.contextTag}>
            <span>Top bottleneck · Tap Focus… to change</span>
          </div>
        ) : null}

        {landingResolution.kind === "node" ? (
          <>
            {renderBand1()}
            {renderBand2()}
            {renderBand3()}
          </>
        ) : null}

        {landingResolution.kind === "group" ? renderGroupSummary() : null}

        {landingResolution.kind === "no_chains" ? (
          <section className={styles.landingCard} aria-label="No dependency chains yet">
            <h2 className={styles.landingTitle}>No dependency chains yet</h2>
            <p className={styles.landingHint}>
              Open any item&apos;s Details &amp; Links to add what blocks it
            </p>
            <div className={styles.nodeRowList}>
              {allNodesProjection.nodes
                .filter((node) => isNodeVisibleUnderFilters(node, filters))
                .sort(compareNodesByPriorityThenTitle)
                .slice(0, 8)
                .map((node) => (
                  <button
                    key={node.id}
                    type="button"
                    className={styles.nodeRowBtn}
                    onClick={() => onSelectFocus(node.id)}
                  >
                    <span className={styles.nodeRowHeader}>
                      <span className={styles.nodeRowTitle}>{node.title}</span>
                      <span className={statusPillClassName(node.visualState, node.isOverdue)}>
                        {node.statusLabel}
                      </span>
                    </span>
                    <span className={styles.nodeRowMeta}>
                      <span>{node.primarySpaceLabel}</span>
                      <span>{node.effectivePriority}</span>
                    </span>
                  </button>
                ))}
            </div>
          </section>
        ) : null}

        {landingResolution.kind === "no_active_connected" ? (
          <section className={styles.landingCard} aria-label="No active dependency chains">
            <h2 className={styles.landingTitle}>No active chains visible</h2>
            <p className={styles.landingHint}>
              {hiddenFilterHint ?? "Pick an item or group to trace its chain."}
            </p>
            <button
              type="button"
              className={styles.primaryCtaBtn}
              onClick={() => setIsFocusSheetOpen(true)}
            >
              Focus…
            </button>
          </section>
        ) : null}

        {landingResolution.kind === "empty_graph" ? (
          <section className={styles.landingCard} aria-label="Empty workspace">
            <h2 className={styles.landingTitle}>Nothing to trace yet</h2>
            <p className={styles.landingHint}>
              Capture tasks, deliverables, or gates to see what blocks what.
            </p>
            <div className={styles.primaryCtaRow}>
              <button type="button" className={styles.primaryCtaBtn} onClick={onOpenCapture}>
                + Capture First Item
              </button>
              <button type="button" className={styles.secondaryCtaBtn} onClick={onBackToFocus}>
                Back to Focus
              </button>
            </div>
          </section>
        ) : null}
      </main>

      {/* Display Options Bottom Sheet (⋯) */}
      {isDisplaySheetOpen ? (
        <div className={styles.sheetBackdrop}>
          <button
            type="button"
            className={styles.sheetBackdropDismiss}
            aria-label="Dismiss display options"
            data-testid="lineage-display-backdrop"
            onClick={() => setIsDisplaySheetOpen(false)}
          />
          <div
            className={styles.sheetDialog}
            role="dialog"
            aria-modal="true"
            aria-label="Display options"
          >
            <div className={styles.sheetHeader}>
              <h2 className={styles.sheetTitle}>Display options</h2>
              <button
                type="button"
                className={styles.barBtn}
                onClick={() => setIsDisplaySheetOpen(false)}
              >
                Done
              </button>
            </div>

            <div className={styles.toggleRow}>
              <span>Show resolved</span>
              <button
                type="button"
                role="switch"
                aria-label="Show resolved"
                aria-checked={filters.showResolved}
                className={`${styles.switchBtn} ${filters.showResolved ? styles.switchBtnOn : ""}`}
                onClick={() =>
                  onUpdateFilters((prev) => ({ ...prev, showResolved: !prev.showResolved }))
                }
              >
                {filters.showResolved ? "On" : "Off"}
              </button>
            </div>

            <div className={styles.toggleRow}>
              <span>Show paused</span>
              <button
                type="button"
                role="switch"
                aria-label="Show paused"
                aria-checked={filters.showDeferred}
                className={`${styles.switchBtn} ${filters.showDeferred ? styles.switchBtnOn : ""}`}
                onClick={() =>
                  onUpdateFilters((prev) => ({ ...prev, showDeferred: !prev.showDeferred }))
                }
              >
                {filters.showDeferred ? "On" : "Off"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Focus… Node & Group Picker Bottom Sheet */}
      {isFocusSheetOpen ? (
        <div className={styles.sheetBackdrop}>
          <button
            type="button"
            className={styles.sheetBackdropDismiss}
            aria-label="Dismiss focus picker"
            data-testid="lineage-sheet-backdrop"
            onClick={() => setIsFocusSheetOpen(false)}
          />
          <div
            className={styles.sheetDialog}
            role="dialog"
            aria-modal="true"
            aria-label="Focus item or group"
          >
            <div className={styles.sheetHeader}>
              <h2 className={styles.sheetTitle}>Focus…</h2>
              <button
                type="button"
                className={styles.barBtn}
                onClick={() => setIsFocusSheetOpen(false)}
              >
                Close
              </button>
            </div>

            <input
              type="search"
              className={styles.searchInput}
              aria-label="Search items or groups"
              placeholder="Search items, spaces, bundles, contacts…"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />

            <div className={styles.filterRow}>
              <select
                className={styles.filterSelect}
                aria-label="Filter by Space"
                value={sheetSpaceId}
                onChange={(event) => setSheetSpaceId(event.target.value)}
              >
                <option value="">All Spaces</option>
                {sortedSpaces.map((space) => (
                  <option key={space.id} value={space.id}>
                    {space.title}
                  </option>
                ))}
              </select>

              <select
                className={styles.filterSelect}
                aria-label="Filter by Bundle"
                value={sheetBundleId}
                onChange={(event) => setSheetBundleId(event.target.value)}
              >
                <option value="">All Bundles</option>
                {sortedBundles.map((bundle) => (
                  <option key={bundle.id} value={bundle.id}>
                    {bundle.title}
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.tabList} role="tablist" aria-label="Focus categories">
              {(
                [
                  ["top", "Top"],
                  ["spaces", "Spaces"],
                  ["bundles", "Bundles"],
                  ["contacts", "Contacts"],
                  ["gates", "Gates"],
                ] as const
              ).map(([tabKey, tabLabel]) => (
                <button
                  key={tabKey}
                  type="button"
                  role="tab"
                  aria-selected={focusSheetTab === tabKey}
                  className={`${styles.tabBtn} ${
                    focusSheetTab === tabKey ? styles.tabBtnActive : ""
                  }`}
                  onClick={() => setFocusSheetTab(tabKey)}
                >
                  {tabLabel}
                </button>
              ))}
            </div>

            {focusSheetTab === "top" ? (
              <>
                <div className={styles.bandHeaderRow}>
                  <p className={styles.subSectionLabel}>Top Bottlenecks</p>
                  <fieldset className={styles.segmentedToggle} aria-label="Bottleneck filter">
                    <button
                      type="button"
                      className={`${styles.segmentedBtn} ${
                        bottleneckMode === "all" ? styles.segmentedBtnActive : ""
                      }`}
                      aria-pressed={bottleneckMode === "all"}
                      onClick={() => setBottleneckMode("all")}
                    >
                      All
                    </button>
                    <button
                      type="button"
                      className={`${styles.segmentedBtn} ${
                        bottleneckMode === "mine" ? styles.segmentedBtnActive : ""
                      }`}
                      aria-pressed={bottleneckMode === "mine"}
                      onClick={() => setBottleneckMode("mine")}
                    >
                      Needs my action
                    </button>
                  </fieldset>
                </div>

                {filteredBottlenecks.length === 0 ? (
                  <p className={styles.emptyNotice}>No matching bottlenecks</p>
                ) : (
                  <div className={styles.nodeRowList}>
                    {filteredBottlenecks.map((item) => (
                      <button
                        key={`bn-${item.id}`}
                        type="button"
                        className={styles.nodeRowBtn}
                        onClick={() => handleSelectFromSheet(item.id)}
                      >
                        <span className={styles.nodeRowHeader}>
                          <span className={styles.nodeRowTitle}>{item.title}</span>
                          <span className={statusPillClassName(item.visualState)}>
                            {item.statusLabel}
                          </span>
                        </span>
                        <span className={styles.nodeRowMeta}>
                          <span>{item.effectivePriority}</span>
                          {renderImpactBadge(item.impactBadgeKind, item.totalBlastRadius)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                {normalizedQuery !== "" || sheetSpaceId !== "" || sheetBundleId !== "" ? (
                  <>
                    <p className={styles.subSectionLabel}>
                      Matching items ({visibleSheetBlockables.length})
                    </p>
                    {visibleSheetBlockables.length === 0 ? (
                      <p className={styles.emptyNotice}>No matching items</p>
                    ) : (
                      <div className={styles.nodeRowList}>
                        {visibleSheetBlockables.map((node) => (
                          <button
                            key={`match-${node.id}`}
                            type="button"
                            className={styles.nodeRowBtn}
                            onClick={() => handleSelectFromSheet(node.id)}
                          >
                            <span className={styles.nodeRowHeader}>
                              <span className={styles.nodeRowTitle}>{node.title}</span>
                              <span
                                className={statusPillClassName(node.visualState, node.isOverdue)}
                              >
                                {node.statusLabel}
                              </span>
                            </span>
                            <span className={styles.nodeRowMeta}>
                              <span>{node.primarySpaceLabel}</span>
                              <span>{node.effectivePriority}</span>
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                ) : null}
              </>
            ) : null}

            {focusSheetTab === "spaces" ? (
              <div className={styles.nodeRowList}>
                {sortedSpaces
                  .filter(
                    (space) =>
                      (normalizedQuery === "" ||
                        space.title.toLowerCase().includes(normalizedQuery)) &&
                      (sheetSpaceId === "" || space.id === sheetSpaceId),
                  )
                  .map((space) => (
                    <button
                      key={space.id}
                      type="button"
                      className={styles.nodeRowBtn}
                      onClick={() => handleSelectFromSheet(space.id)}
                    >
                      <span className={styles.nodeRowTitle}>{space.title}</span>
                    </button>
                  ))}
              </div>
            ) : null}

            {focusSheetTab === "bundles" ? (
              <div className={styles.nodeRowList}>
                {sortedBundles
                  .filter(
                    (bundle) =>
                      (normalizedQuery === "" ||
                        bundle.title.toLowerCase().includes(normalizedQuery)) &&
                      (sheetBundleId === "" || bundle.id === sheetBundleId),
                  )
                  .map((bundle) => (
                    <button
                      key={bundle.id}
                      type="button"
                      className={styles.nodeRowBtn}
                      onClick={() => handleSelectFromSheet(bundle.id)}
                    >
                      <span className={styles.nodeRowTitle}>{bundle.title}</span>
                    </button>
                  ))}
              </div>
            ) : null}

            {focusSheetTab === "contacts" ? (
              <div className={styles.nodeRowList}>
                {sortedContacts
                  .filter(
                    (contact) =>
                      normalizedQuery === "" ||
                      contact.name.toLowerCase().includes(normalizedQuery),
                  )
                  .map((contact) => (
                    <button
                      key={contact.id}
                      type="button"
                      className={styles.nodeRowBtn}
                      onClick={() => handleSelectFromSheet(contact.id)}
                    >
                      <span className={styles.nodeRowTitle}>{contact.name}</span>
                    </button>
                  ))}
              </div>
            ) : null}

            {focusSheetTab === "gates" ? (
              visibleSheetGates.length === 0 ? (
                <p className={styles.emptyNotice}>No matching gates</p>
              ) : (
                <div className={styles.nodeRowList}>
                  {visibleSheetGates.map((gateNode) => (
                    <button
                      key={gateNode.id}
                      type="button"
                      className={styles.nodeRowBtn}
                      onClick={() => handleSelectFromSheet(gateNode.id)}
                    >
                      <span className={styles.nodeRowHeader}>
                        <span className={styles.nodeRowTitle}>{gateNode.title}</span>
                        <span
                          className={statusPillClassName(gateNode.visualState, gateNode.isOverdue)}
                        >
                          {gateNode.statusLabel}
                        </span>
                      </span>
                      <span className={styles.nodeRowMeta}>
                        <span>{gateNode.effectivePriority}</span>
                        {renderImpactBadge(gateNode.impactBadgeKind, gateNode.impactBadgeCount)}
                      </span>
                    </button>
                  ))}
                </div>
              )
            ) : null}

            {hiddenFilterHint !== null ? (
              <p className={styles.sheetFooterHint}>{hiddenFilterHint}</p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

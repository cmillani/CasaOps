import dagre from "@dagrejs/dagre";
import type {
  BlockableEntityType,
  CasaOpsGraph,
  DerivedGraphState,
  EntityId,
  Priority,
} from "../../domain";
import type {
  GraphEdgeViewModel,
  GraphKeyboardNavDirection,
  GraphLayoutResult,
  GraphNodeViewModel,
  GraphProjectionResult,
  LayoutOptions,
  PositionedGraphNode,
} from "./types";

export const GRAPH_NODE_DIMENSIONS = {
  desktop: { width: 248, height: 100 },
  compact: { width: 220, height: 92 },
} as const;

const MARGIN_X = 32;
const MARGIN_Y = 32;
const SHELF_GAP = 24;
const SHELF_OFFSET_Y = 56;
const COLUMN_TOLERANCE_PX = 2;
const MAX_CONNECTED_CACHE_SIZE = 16;

const ENTITY_TYPE_ORDER: Readonly<Record<BlockableEntityType, number>> = {
  gate: 0,
  deliverable: 1,
  task: 2,
};

const PRIORITY_ORDER: Readonly<Record<Priority, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

interface ConnectedLayoutCacheEntry {
  readonly nodes: readonly PositionedGraphNode[];
  readonly connectedBounds: { readonly width: number; readonly height: number };
}

const connectedLayoutCache = new Map<string, ConnectedLayoutCacheEntry>();

function getOwn<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function compareStrings(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

function compareNodesForLayout(a: GraphNodeViewModel, b: GraphNodeViewModel): number {
  const typeDiff = ENTITY_TYPE_ORDER[a.entityType] - ENTITY_TYPE_ORDER[b.entityType];
  if (typeDiff !== 0) {
    return typeDiff;
  }

  const priorityDiff = PRIORITY_ORDER[a.effectivePriority] - PRIORITY_ORDER[b.effectivePriority];
  if (priorityDiff !== 0) {
    return priorityDiff;
  }

  if (a.blastRadius.total !== b.blastRadius.total) {
    return b.blastRadius.total - a.blastRadius.total;
  }

  const titleDiff = compareStrings(a.title.toLowerCase(), b.title.toLowerCase());
  if (titleDiff !== 0) {
    return titleDiff;
  }

  return compareStrings(a.id, b.id);
}

function compareEdgesForLayout(a: GraphEdgeViewModel, b: GraphEdgeViewModel): number {
  return (
    compareStrings(a.source, b.source) ||
    compareStrings(a.target, b.target) ||
    compareStrings(a.kind, b.kind)
  );
}

export function buildConnectedLayoutMemoKey(
  projection: GraphProjectionResult,
  compact: boolean,
): string {
  const nodeKey = [...projection.connectedNodeIds].sort(compareStrings).join(",");
  const edgeKey = projection.edges
    .map((edge) => `${edge.source}->${edge.target}:${edge.kind}`)
    .sort(compareStrings)
    .join(",");
  return `${compact ? "compact" : "desktop"}|n:${nodeKey}|e:${edgeKey}`;
}

export function buildShelfLayoutMemoKey(
  projection: GraphProjectionResult,
  connectedBoundsHeight: number,
  compact: boolean,
): string {
  const standaloneKey = [...projection.standaloneNodeIds].sort(compareStrings).join(",");
  return `${compact ? "compact" : "desktop"}|h:${connectedBoundsHeight}|s:${standaloneKey}`;
}

function computeConnectedLayout(
  projection: GraphProjectionResult,
  compact: boolean,
): ConnectedLayoutCacheEntry {
  const connectedNodes: GraphNodeViewModel[] = [];
  for (const id of projection.connectedNodeIds) {
    const node = projection.nodesById.get(id);
    if (node !== undefined) {
      connectedNodes.push(node);
    }
  }

  if (connectedNodes.length === 0) {
    return {
      nodes: [],
      connectedBounds: { width: 0, height: 0 },
    };
  }

  const memoKey = buildConnectedLayoutMemoKey(projection, compact);
  const cached = connectedLayoutCache.get(memoKey);
  if (cached !== undefined) {
    return cached;
  }

  connectedNodes.sort(compareNodesForLayout);
  const connectedIdSet = new Set(connectedNodes.map((node) => node.id));
  const dimensions = compact ? GRAPH_NODE_DIMENSIONS.compact : GRAPH_NODE_DIMENSIONS.desktop;

  const dagreGraph = new dagre.graphlib.Graph();
  dagreGraph.setGraph({
    rankdir: "LR",
    ranker: "network-simplex",
    nodesep: compact ? 28 : 40,
    ranksep: compact ? 64 : 88,
    marginx: MARGIN_X,
    marginy: MARGIN_Y,
  });
  dagreGraph.setDefaultEdgeLabel(() => ({}));

  for (const node of connectedNodes) {
    dagreGraph.setNode(node.id, { width: dimensions.width, height: dimensions.height });
  }

  const sortedEdges = projection.edges
    .filter((edge) => connectedIdSet.has(edge.source) && connectedIdSet.has(edge.target))
    .sort(compareEdgesForLayout);

  for (const edge of sortedEdges) {
    dagreGraph.setEdge(edge.source, edge.target);
  }

  dagre.layout(dagreGraph);

  const positioned: PositionedGraphNode[] = [];
  let maxRight = 0;
  let maxBottom = 0;

  for (const node of connectedNodes) {
    const placed = dagreGraph.node(node.id);
    const x = Math.round(placed.x - dimensions.width / 2);
    const y = Math.round(placed.y - dimensions.height / 2);
    positioned.push({
      id: node.id,
      x,
      y,
      width: dimensions.width,
      height: dimensions.height,
      isStandalone: false,
    });
    maxRight = Math.max(maxRight, x + dimensions.width);
    maxBottom = Math.max(maxBottom, y + dimensions.height);
  }

  const graphLabel = dagreGraph.graph();
  const connectedBounds = {
    width: Math.max(Math.round(graphLabel.width ?? 0), maxRight + MARGIN_X),
    height: Math.max(Math.round(graphLabel.height ?? 0), maxBottom + MARGIN_Y),
  };

  const entry: ConnectedLayoutCacheEntry = {
    nodes: positioned,
    connectedBounds,
  };

  if (connectedLayoutCache.size >= MAX_CONNECTED_CACHE_SIZE) {
    const oldestKey = connectedLayoutCache.keys().next().value;
    if (oldestKey !== undefined) {
      connectedLayoutCache.delete(oldestKey);
    }
  }
  connectedLayoutCache.set(memoKey, entry);

  return entry;
}

export function computeGraphLayout(
  projection: GraphProjectionResult,
  options: LayoutOptions,
): GraphLayoutResult {
  const connected = computeConnectedLayout(projection, options.compact);
  const dimensions = options.compact
    ? GRAPH_NODE_DIMENSIONS.compact
    : GRAPH_NODE_DIMENSIONS.desktop;

  const standaloneNodes: GraphNodeViewModel[] = [];
  for (const id of projection.standaloneNodeIds) {
    const node = projection.nodesById.get(id);
    if (node !== undefined) {
      standaloneNodes.push(node);
    }
  }
  standaloneNodes.sort(compareNodesForLayout);

  if (standaloneNodes.length === 0) {
    return {
      nodes: [...connected.nodes],
      connectedBounds: { ...connected.connectedBounds },
      shelfOriginY: null,
      bounds: { ...connected.connectedBounds },
    };
  }

  const shelfOriginY =
    connected.nodes.length > 0 ? connected.connectedBounds.height + SHELF_OFFSET_Y : MARGIN_Y;
  const columns = options.compact ? 2 : 4;
  const shelfPositioned: PositionedGraphNode[] = [];
  let shelfMaxRight = 0;
  let shelfMaxBottom = 0;

  for (let index = 0; index < standaloneNodes.length; index += 1) {
    const node = standaloneNodes[index];
    if (node === undefined) {
      continue;
    }
    const col = index % columns;
    const row = Math.floor(index / columns);
    const x = MARGIN_X + col * (dimensions.width + SHELF_GAP);
    const y = shelfOriginY + row * (dimensions.height + SHELF_GAP);
    shelfPositioned.push({
      id: node.id,
      x,
      y,
      width: dimensions.width,
      height: dimensions.height,
      isStandalone: true,
    });
    shelfMaxRight = Math.max(shelfMaxRight, x + dimensions.width);
    shelfMaxBottom = Math.max(shelfMaxBottom, y + dimensions.height);
  }

  return {
    nodes: [...connected.nodes, ...shelfPositioned],
    connectedBounds: { ...connected.connectedBounds },
    shelfOriginY,
    bounds: {
      width: Math.max(connected.connectedBounds.width, shelfMaxRight + MARGIN_X),
      height: Math.max(connected.connectedBounds.height, shelfMaxBottom + MARGIN_Y),
    },
  };
}

function pickClosestHorizontally(
  candidates: readonly PositionedGraphNode[],
  current: PositionedGraphNode,
  preferClosestRightEdge: boolean,
): EntityId | null {
  if (candidates.length === 0) {
    return null;
  }
  const sorted = [...candidates].sort((a, b) => {
    const dyDiff = Math.abs(a.y - current.y) - Math.abs(b.y - current.y);
    if (dyDiff !== 0) {
      return dyDiff;
    }
    if (a.y !== b.y) {
      return a.y - b.y;
    }
    if (a.x !== b.x) {
      return preferClosestRightEdge ? b.x - a.x : a.x - b.x;
    }
    return compareStrings(a.id, b.id);
  });
  return sorted[0]?.id ?? null;
}

function isNodeResolved(derived: DerivedGraphState, nodeId: EntityId): boolean {
  const gate = getOwn(derived.gates, nodeId);
  if (gate !== undefined) {
    return gate.is_resolved;
  }
  const deliverable = getOwn(derived.deliverables, nodeId);
  if (deliverable !== undefined) {
    return deliverable.is_resolved;
  }
  const task = getOwn(derived.tasks, nodeId);
  return task?.is_resolved ?? false;
}

function collectInheritedUpstreamBlockerIds(
  derived: DerivedGraphState,
  currentNodeId: EntityId,
): readonly EntityId[] {
  const taskState = getOwn(derived.tasks, currentNodeId);
  if (taskState === undefined) {
    return [];
  }

  const relayIds = new Set<EntityId>();
  for (const reason of taskState.blocking_reasons) {
    if (reason.kind === "inherited_from_deliverable") {
      relayIds.add(reason.deliverable_id);
    } else if (reason.kind === "inherited_from_parent_task") {
      relayIds.add(reason.ancestor_id);
    }
  }
  if (relayIds.size === 0) {
    return [];
  }

  const result: EntityId[] = [];
  const seen = new Set<EntityId>([currentNodeId]);
  const pushId = (id: EntityId): void => {
    if (!seen.has(id) && !relayIds.has(id) && !isNodeResolved(derived, id)) {
      seen.add(id);
      result.push(id);
    }
  };

  // First include domain root blockers (canonical upstream root order)
  for (const rb of taskState.root_blockers) {
    pushId(rb.node_id);
  }

  // Also include unresolved depends_on sources from relaying deliverables/ancestors' derived blocking_reasons
  const visitedRelays = new Set<EntityId>();
  const relayQueue = [...relayIds];
  for (let relayId = relayQueue.shift(); relayId !== undefined; relayId = relayQueue.shift()) {
    if (visitedRelays.has(relayId)) {
      continue;
    }
    visitedRelays.add(relayId);

    const relayState =
      getOwn(derived.deliverables, relayId) ??
      getOwn(derived.tasks, relayId) ??
      getOwn(derived.gates, relayId);
    if (relayState === undefined) {
      continue;
    }

    for (const reason of relayState.blocking_reasons) {
      if (reason.kind === "depends_on") {
        pushId(reason.source_id);
      } else if (reason.kind === "inherited_from_deliverable") {
        relayIds.add(reason.deliverable_id);
        relayQueue.push(reason.deliverable_id);
      } else if (reason.kind === "inherited_from_parent_task") {
        relayIds.add(reason.ancestor_id);
        relayQueue.push(reason.ancestor_id);
      }
    }
  }

  return result;
}

export function resolveGraphKeyboardNavTarget(
  layout: GraphLayoutResult,
  projection: GraphProjectionResult,
  _graph: CasaOpsGraph,
  derived: DerivedGraphState,
  currentNodeId: EntityId,
  direction: GraphKeyboardNavDirection,
): EntityId | null {
  const posById = new Map<EntityId, PositionedGraphNode>();
  for (const node of layout.nodes) {
    posById.set(node.id, node);
  }

  const current = posById.get(currentNodeId);
  if (current === undefined) {
    return null;
  }

  if (direction === "up" || direction === "down") {
    const columnNodes = layout.nodes
      .filter((node) => Math.abs(node.x - current.x) <= COLUMN_TOLERANCE_PX)
      .sort((a, b) => a.y - b.y || compareStrings(a.id, b.id));
    const currentIndex = columnNodes.findIndex((node) => node.id === currentNodeId);
    if (currentIndex === -1) {
      return null;
    }
    const nextIndex = direction === "down" ? currentIndex + 1 : currentIndex - 1;
    return columnNodes[nextIndex]?.id ?? null;
  }

  if (current.isStandalone) {
    const sameRow = layout.nodes.filter(
      (node) => node.isStandalone && node.y === current.y && node.id !== currentNodeId,
    );
    if (direction === "right") {
      const right = sameRow.filter((node) => node.x > current.x).sort((a, b) => a.x - b.x);
      return right[0]?.id ?? null;
    }
    const left = sameRow.filter((node) => node.x < current.x).sort((a, b) => b.x - a.x);
    return left[0]?.id ?? null;
  }

  if (direction === "right") {
    const outgoingTargets: PositionedGraphNode[] = [];
    const seen = new Set<EntityId>();
    for (const edge of projection.edges) {
      if (edge.source !== currentNodeId || seen.has(edge.target)) {
        continue;
      }
      const targetPos = posById.get(edge.target);
      if (targetPos !== undefined && targetPos.x > current.x) {
        seen.add(edge.target);
        outgoingTargets.push(targetPos);
      }
    }
    return pickClosestHorizontally(outgoingTargets, current, false);
  }

  // direction === "left"
  const incomingDependsOn: PositionedGraphNode[] = [];
  const incomingOther: PositionedGraphNode[] = [];
  const seenIncoming = new Set<EntityId>();

  for (const edge of projection.edges) {
    if (edge.target !== currentNodeId || seenIncoming.has(edge.source)) {
      continue;
    }
    const sourcePos = posById.get(edge.source);
    if (sourcePos === undefined || sourcePos.x >= current.x) {
      continue;
    }
    seenIncoming.add(edge.source);
    if (edge.kind === "depends_on") {
      incomingDependsOn.push(sourcePos);
    } else {
      incomingOther.push(sourcePos);
    }
  }

  if (incomingDependsOn.length > 0) {
    return pickClosestHorizontally(incomingDependsOn, current, true);
  }

  // Inherited-blocked Task spatial invariant: jump to visible effective upstream blocker (never rightward to Deliverable/Parent)
  const inheritedBlockerIds = collectInheritedUpstreamBlockerIds(derived, currentNodeId);
  if (inheritedBlockerIds.length > 0) {
    const strictlyLeft: PositionedGraphNode[] = [];
    const sameColumn: PositionedGraphNode[] = [];
    for (const blockerId of inheritedBlockerIds) {
      const blockerPos = posById.get(blockerId);
      if (blockerPos === undefined) {
        continue;
      }
      if (blockerPos.x < current.x) {
        strictlyLeft.push(blockerPos);
      } else if (blockerPos.x === current.x) {
        sameColumn.push(blockerPos);
      }
    }
    if (strictlyLeft.length > 0) {
      return pickClosestHorizontally(strictlyLeft, current, true);
    }
    if (incomingOther.length > 0) {
      return pickClosestHorizontally(incomingOther, current, true);
    }
    if (sameColumn.length > 0) {
      return pickClosestHorizontally(sameColumn, current, true);
    }
    return null;
  }

  return pickClosestHorizontally(incomingOther, current, true);
}

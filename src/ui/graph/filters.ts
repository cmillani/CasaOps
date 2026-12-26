import {
  type CasaOpsGraph,
  type DerivedBlockableBase,
  type DerivedGraphState,
  type EntityId,
  getNodeLineage,
  getOwnRecordValue,
} from "../../domain";
import type { GraphFilterState, WidenedGroupNotice } from "./types";

export const GRAPH_SESSION_STORAGE_KEY = "casaops.ui.graph.v1";

export const DEFAULT_GRAPH_FILTER_STATE: GraphFilterState = {
  spaceIds: [],
  bundleIds: [],
  gateIds: [],
  contactIds: [],
  showDeferred: false,
  showResolved: false,
  showStandalone: null,
  highlightBottlenecks: false,
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeIdArray(value: unknown): readonly EntityId[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<EntityId>();
  const result: EntityId[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim() !== "" && !seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

function hydrateGraphFilterState(raw: unknown): GraphFilterState {
  if (!isPlainRecord(raw)) {
    return DEFAULT_GRAPH_FILTER_STATE;
  }

  return {
    spaceIds: sanitizeIdArray(raw.spaceIds),
    bundleIds: sanitizeIdArray(raw.bundleIds),
    gateIds: sanitizeIdArray(raw.gateIds),
    contactIds: sanitizeIdArray(raw.contactIds),
    showDeferred: typeof raw.showDeferred === "boolean" ? raw.showDeferred : false,
    showResolved: typeof raw.showResolved === "boolean" ? raw.showResolved : false,
    showStandalone: typeof raw.showStandalone === "boolean" ? raw.showStandalone : null,
    highlightBottlenecks:
      typeof raw.highlightBottlenecks === "boolean" ? raw.highlightBottlenecks : false,
  };
}

function resolveDefaultSessionStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function loadGraphFilterState(storage?: Storage | null): GraphFilterState {
  const target = storage === undefined ? resolveDefaultSessionStorage() : storage;
  if (target === null) {
    return DEFAULT_GRAPH_FILTER_STATE;
  }
  try {
    const raw = target.getItem(GRAPH_SESSION_STORAGE_KEY);
    if (raw === null) {
      return DEFAULT_GRAPH_FILTER_STATE;
    }
    return hydrateGraphFilterState(JSON.parse(raw));
  } catch {
    return DEFAULT_GRAPH_FILTER_STATE;
  }
}

export function saveGraphFilterState(state: GraphFilterState, storage?: Storage | null): void {
  const target = storage === undefined ? resolveDefaultSessionStorage() : storage;
  if (target === null) {
    return;
  }
  try {
    target.setItem(GRAPH_SESSION_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or restricted browsing errors
  }
}

function pruneIdList(
  ids: readonly EntityId[],
  record: Readonly<Record<EntityId, unknown>>,
  removedOut: EntityId[],
  seenRemoved: Set<EntityId>,
): readonly EntityId[] {
  const kept: EntityId[] = [];
  for (const id of ids) {
    if (getOwnRecordValue(record, id) !== undefined) {
      kept.push(id);
    } else if (!seenRemoved.has(id)) {
      seenRemoved.add(id);
      removedOut.push(id);
    }
  }
  return kept.length === ids.length ? ids : kept;
}

export function pruneGraphFilters(
  state: GraphFilterState,
  graph: CasaOpsGraph,
): { readonly next: GraphFilterState; readonly removedIds: readonly EntityId[] } {
  const removedIds: EntityId[] = [];
  const seenRemoved = new Set<EntityId>();

  const spaceIds = pruneIdList(state.spaceIds, graph.spaces, removedIds, seenRemoved);
  const bundleIds = pruneIdList(state.bundleIds, graph.bundles, removedIds, seenRemoved);
  const gateIds = pruneIdList(state.gateIds, graph.gates, removedIds, seenRemoved);
  const contactIds = pruneIdList(state.contactIds, graph.contacts, removedIds, seenRemoved);

  if (
    spaceIds === state.spaceIds &&
    bundleIds === state.bundleIds &&
    gateIds === state.gateIds &&
    contactIds === state.contactIds
  ) {
    return { next: state, removedIds: [] };
  }

  return {
    next: {
      ...state,
      spaceIds,
      bundleIds,
      gateIds,
      contactIds,
    },
    removedIds,
  };
}

export function countActiveGraphScopeFilters(state: GraphFilterState): number {
  return (
    state.spaceIds.length + state.bundleIds.length + state.gateIds.length + state.contactIds.length
  );
}

export function clearGraphScopeFilters(state: GraphFilterState): GraphFilterState {
  return {
    ...state,
    spaceIds: [],
    bundleIds: [],
    gateIds: [],
    contactIds: [],
    showStandalone: null,
  };
}

export function applyGroupAsScopeFilter(
  state: GraphFilterState,
  graph: CasaOpsGraph,
  groupId: EntityId,
): GraphFilterState {
  if (getOwnRecordValue(graph.spaces, groupId) !== undefined) {
    return {
      ...state,
      spaceIds: [groupId],
      bundleIds: [],
      gateIds: [],
      contactIds: [],
    };
  }
  if (getOwnRecordValue(graph.bundles, groupId) !== undefined) {
    return {
      ...state,
      spaceIds: [],
      bundleIds: [groupId],
      gateIds: [],
      contactIds: [],
    };
  }
  if (getOwnRecordValue(graph.contacts, groupId) !== undefined) {
    return {
      ...state,
      spaceIds: [],
      bundleIds: [],
      gateIds: [],
      contactIds: [groupId],
    };
  }
  return state;
}

export function resolveGroupInfo(
  graph: CasaOpsGraph,
  groupId: EntityId,
): WidenedGroupNotice | null {
  const space = getOwnRecordValue(graph.spaces, groupId);
  if (space !== undefined) {
    return { groupId: space.id, groupType: "space", groupTitle: space.title };
  }
  const bundle = getOwnRecordValue(graph.bundles, groupId);
  if (bundle !== undefined) {
    return { groupId: bundle.id, groupType: "bundle", groupTitle: bundle.title };
  }
  const contact = getOwnRecordValue(graph.contacts, groupId);
  if (contact !== undefined) {
    return { groupId: contact.id, groupType: "contact", groupTitle: contact.name };
  }
  return null;
}

export function expandSpaceIds(
  spaceIds: readonly EntityId[],
  graph: CasaOpsGraph,
): ReadonlySet<EntityId> {
  const expanded = new Set<EntityId>(spaceIds);
  if (expanded.size === 0) {
    return expanded;
  }

  const childrenByParent = new Map<EntityId, EntityId[]>();
  for (const space of Object.values(graph.spaces)) {
    if (space.parent_id !== null) {
      const list = childrenByParent.get(space.parent_id);
      if (list !== undefined) {
        list.push(space.id);
      } else {
        childrenByParent.set(space.parent_id, [space.id]);
      }
    }
  }

  const queue: EntityId[] = [...expanded];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      continue;
    }
    const children = childrenByParent.get(current);
    if (children !== undefined) {
      for (const childId of children) {
        if (!expanded.has(childId)) {
          expanded.add(childId);
          queue.push(childId);
        }
      }
    }
  }

  return expanded;
}

export function matchesSpaceSet(
  entityId: EntityId,
  expandedSpaces: ReadonlySet<EntityId>,
  graph: CasaOpsGraph,
  visiting: Set<EntityId> = new Set(),
  memo: Map<EntityId, boolean> = new Map(),
): boolean {
  const cached = memo.get(entityId);
  if (cached !== undefined) {
    return cached;
  }
  if (visiting.has(entityId)) {
    return false;
  }
  visiting.add(entityId);

  let matched = false;
  const deliverable = getOwnRecordValue(graph.deliverables, entityId);
  if (deliverable !== undefined) {
    matched = graph.edges.in_space.some(
      (edge) => edge.entity_id === entityId && expandedSpaces.has(edge.space_id),
    );
  } else {
    const task = getOwnRecordValue(graph.tasks, entityId);
    if (task !== undefined) {
      if (
        graph.edges.in_space.some(
          (edge) => edge.entity_id === entityId && expandedSpaces.has(edge.space_id),
        )
      ) {
        matched = true;
      }

      if (!matched) {
        const seenAncestors = new Set<EntityId>([entityId]);
        let parentId = task.parent_id;
        while (parentId !== null && !seenAncestors.has(parentId)) {
          seenAncestors.add(parentId);
          if (
            graph.edges.in_space.some(
              (edge) => edge.entity_id === parentId && expandedSpaces.has(edge.space_id),
            )
          ) {
            matched = true;
            break;
          }
          parentId = getOwnRecordValue(graph.tasks, parentId)?.parent_id ?? null;
        }
      }

      if (!matched) {
        for (const edge of graph.edges.fulfills) {
          if (edge.task_id !== entityId) {
            continue;
          }
          const fulfilled = getOwnRecordValue(graph.deliverables, edge.deliverable_id);
          if (
            fulfilled !== undefined &&
            fulfilled.status !== "canceled" &&
            matchesSpaceSet(fulfilled.id, expandedSpaces, graph, visiting, memo)
          ) {
            matched = true;
            break;
          }
        }
      }
    } else if (getOwnRecordValue(graph.gates, entityId) !== undefined) {
      for (const depEdge of graph.edges.depends_on) {
        if (
          depEdge.to_id === entityId &&
          matchesSpaceSet(depEdge.from_id, expandedSpaces, graph, visiting, memo)
        ) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        for (const advEdge of graph.edges.advances) {
          if (
            advEdge.gate_id === entityId &&
            matchesSpaceSet(advEdge.task_id, expandedSpaces, graph, visiting, memo)
          ) {
            matched = true;
            break;
          }
        }
      }
    }
  }

  visiting.delete(entityId);
  memo.set(entityId, matched);
  return matched;
}

export function matchesBundleSet(
  entityId: EntityId,
  bundleSet: ReadonlySet<EntityId>,
  graph: CasaOpsGraph,
  visiting: Set<EntityId> = new Set(),
  memo: Map<EntityId, boolean> = new Map(),
): boolean {
  const cached = memo.get(entityId);
  if (cached !== undefined) {
    return cached;
  }
  if (visiting.has(entityId)) {
    return false;
  }
  visiting.add(entityId);

  let matched = false;
  const deliverable = getOwnRecordValue(graph.deliverables, entityId);
  if (deliverable !== undefined) {
    matched = graph.edges.in_bundle.some(
      (edge) => edge.entity_id === entityId && bundleSet.has(edge.bundle_id),
    );
  } else {
    const task = getOwnRecordValue(graph.tasks, entityId);
    if (task !== undefined) {
      if (
        graph.edges.in_bundle.some(
          (edge) => edge.entity_id === entityId && bundleSet.has(edge.bundle_id),
        )
      ) {
        matched = true;
      }

      if (!matched) {
        const seenAncestors = new Set<EntityId>([entityId]);
        let parentId = task.parent_id;
        while (parentId !== null && !seenAncestors.has(parentId)) {
          seenAncestors.add(parentId);
          if (
            graph.edges.in_bundle.some(
              (edge) => edge.entity_id === parentId && bundleSet.has(edge.bundle_id),
            )
          ) {
            matched = true;
            break;
          }
          parentId = getOwnRecordValue(graph.tasks, parentId)?.parent_id ?? null;
        }
      }

      if (!matched) {
        for (const edge of graph.edges.fulfills) {
          if (edge.task_id !== entityId) {
            continue;
          }
          const fulfilled = getOwnRecordValue(graph.deliverables, edge.deliverable_id);
          if (
            fulfilled !== undefined &&
            fulfilled.status !== "canceled" &&
            matchesBundleSet(fulfilled.id, bundleSet, graph, visiting, memo)
          ) {
            matched = true;
            break;
          }
        }
      }
    } else if (getOwnRecordValue(graph.gates, entityId) !== undefined) {
      for (const depEdge of graph.edges.depends_on) {
        if (
          depEdge.to_id === entityId &&
          matchesBundleSet(depEdge.from_id, bundleSet, graph, visiting, memo)
        ) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        for (const advEdge of graph.edges.advances) {
          if (
            advEdge.gate_id === entityId &&
            matchesBundleSet(advEdge.task_id, bundleSet, graph, visiting, memo)
          ) {
            matched = true;
            break;
          }
        }
      }
    }
  }

  visiting.delete(entityId);
  memo.set(entityId, matched);
  return matched;
}

export function matchesContactSet(
  entityId: EntityId,
  contactSet: ReadonlySet<EntityId>,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): boolean {
  const gate = getOwnRecordValue(graph.gates, entityId);
  if (gate !== undefined) {
    const visitedGates = new Set<EntityId>();
    let currentGateId: EntityId | null = gate.id;
    while (currentGateId !== null && !visitedGates.has(currentGateId)) {
      visitedGates.add(currentGateId);
      const gateIdToCheck: EntityId = currentGateId;
      if (
        graph.edges.has_contact.some(
          (edge) =>
            edge.entity_id === gateIdToCheck &&
            edge.role !== "rejected" &&
            contactSet.has(edge.contact_id),
        )
      ) {
        return true;
      }
      currentGateId = getOwnRecordValue(graph.gates, gateIdToCheck)?.parent_id ?? null;
    }
    return false;
  }

  const task = getOwnRecordValue(graph.tasks, entityId);
  if (task !== undefined) {
    const fallback = getOwnRecordValue(derived.task_contact_fallbacks, entityId);
    if (fallback === undefined || fallback.kind === "none") {
      return false;
    }
    if (fallback.kind === "inherited_single_candidate") {
      return contactSet.has(fallback.contact_id);
    }
    return fallback.contact_ids.some((contactId) => contactSet.has(contactId));
  }

  const deliverable = getOwnRecordValue(graph.deliverables, entityId);
  if (deliverable !== undefined) {
    const bundleIds = graph.edges.in_bundle
      .filter((edge) => edge.entity_id === entityId)
      .map((edge) => edge.bundle_id);
    if (bundleIds.length === 0) {
      return false;
    }
    const bundleIdSet = new Set(bundleIds);
    return graph.edges.has_contact.some(
      (edge) =>
        bundleIdSet.has(edge.entity_id) &&
        edge.role !== "rejected" &&
        contactSet.has(edge.contact_id),
    );
  }

  return false;
}

export function resolveGateChainIds(
  gateIds: readonly EntityId[],
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  showResolved: boolean,
): ReadonlySet<EntityId> {
  const matched = new Set<EntityId>();
  if (gateIds.length === 0) {
    return matched;
  }

  const subGatesByParent = new Map<EntityId, EntityId[]>();
  for (const gate of Object.values(graph.gates)) {
    if (gate.parent_id !== null) {
      const list = subGatesByParent.get(gate.parent_id);
      if (list !== undefined) {
        list.push(gate.id);
      } else {
        subGatesByParent.set(gate.parent_id, [gate.id]);
      }
    }
  }

  for (const gateId of gateIds) {
    const rootGate = getOwnRecordValue(graph.gates, gateId);
    if (rootGate === undefined) {
      continue;
    }

    matched.add(gateId);

    // Ancestor umbrella gates (visited-guarded)
    const seenAncestors = new Set<EntityId>([gateId]);
    let parentId = rootGate.parent_id;
    while (parentId !== null && !seenAncestors.has(parentId)) {
      seenAncestors.add(parentId);
      if (getOwnRecordValue(graph.gates, parentId) !== undefined) {
        matched.add(parentId);
      }
      parentId = getOwnRecordValue(graph.gates, parentId)?.parent_id ?? null;
    }

    // Descendant sub-gates (BFS, visited-guarded)
    const seenSubGates = new Set<EntityId>([gateId]);
    const subQueue: EntityId[] = [gateId];
    while (subQueue.length > 0) {
      const cur = subQueue.shift();
      if (cur === undefined) {
        continue;
      }
      for (const childId of subGatesByParent.get(cur) ?? []) {
        if (!seenSubGates.has(childId)) {
          seenSubGates.add(childId);
          matched.add(childId);
          subQueue.push(childId);
        }
      }
    }

    // ADVANCES tasks pushing the selected Gate
    for (const advEdge of graph.edges.advances) {
      if (advEdge.gate_id === gateId) {
        matched.add(advEdge.task_id);
      }
    }

    // Downstream transitive dependents and upstream blockers via domain getNodeLineage
    const lineageResult = getNodeLineage(graph, derived, gateId, {
      include_resolved: showResolved,
    });
    if (!lineageResult.ok) {
      continue;
    }
    const lineage = lineageResult.value;
    for (const depId of lineage.downstream_direct_dependent_ids) {
      matched.add(depId);
    }
    for (const depId of lineage.downstream_transitive_dependent_ids) {
      matched.add(depId);
    }
    for (const rootBlocker of lineage.upstream_root_blockers) {
      matched.add(rootBlocker.node_id);
    }

    const upstreamVisited = new Set<EntityId>([gateId]);
    const upstreamQueue: EntityId[] = [...lineage.upstream_direct_blocker_ids];
    while (upstreamQueue.length > 0) {
      const cur = upstreamQueue.shift();
      if (cur === undefined || upstreamVisited.has(cur)) {
        continue;
      }
      upstreamVisited.add(cur);
      matched.add(cur);
      const curLineageResult = getNodeLineage(graph, derived, cur, {
        include_resolved: showResolved,
      });
      if (!curLineageResult.ok) {
        continue;
      }
      const curLineage = curLineageResult.value;
      for (const rb of curLineage.upstream_root_blockers) {
        matched.add(rb.node_id);
      }
      for (const nextUp of curLineage.upstream_direct_blocker_ids) {
        if (!upstreamVisited.has(nextUp)) {
          upstreamQueue.push(nextUp);
        }
      }
    }
  }

  return matched;
}

export function getDerivedBlockable(
  derived: DerivedGraphState,
  entityId: EntityId,
): DerivedBlockableBase | undefined {
  return (
    getOwnRecordValue(derived.gates, entityId) ??
    getOwnRecordValue(derived.deliverables, entityId) ??
    getOwnRecordValue(derived.tasks, entityId)
  );
}

export function getDeferredConflictCount(nodeId: EntityId, derived: DerivedGraphState): number {
  const entry = derived.queues.deferred.find((item) => item.entity_id === nodeId);
  return entry?.active_blocked_dependent_ids.length ?? 0;
}

export function resolveGroupMemberIds(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  groupId: EntityId,
  options?: { readonly includeResolved?: boolean; readonly includeDeferred?: boolean },
): ReadonlySet<EntityId> {
  const includeResolved = options?.includeResolved ?? false;
  const includeDeferred = options?.includeDeferred ?? false;

  const groupInfo = resolveGroupInfo(graph, groupId);
  if (groupInfo === null) {
    return new Set();
  }

  const allBlockableIds: EntityId[] = [
    ...Object.keys(graph.gates),
    ...Object.keys(graph.deliverables),
    ...Object.keys(graph.tasks),
  ];

  const expandedSpaces =
    groupInfo.groupType === "space" ? expandSpaceIds([groupId], graph) : new Set<EntityId>();
  const bundleSet =
    groupInfo.groupType === "bundle" ? new Set<EntityId>([groupId]) : new Set<EntityId>();
  const contactSet =
    groupInfo.groupType === "contact" ? new Set<EntityId>([groupId]) : new Set<EntityId>();

  const spaceMemo = new Map<EntityId, boolean>();
  const bundleMemo = new Map<EntityId, boolean>();
  const members = new Set<EntityId>();

  for (const id of allBlockableIds) {
    const derivedNode = getDerivedBlockable(derived, id);
    if (derivedNode === undefined) {
      continue;
    }
    if (derivedNode.is_resolved && !includeResolved) {
      continue;
    }
    if (
      !derivedNode.is_resolved &&
      derivedNode.is_effectively_deferred &&
      !includeDeferred &&
      getDeferredConflictCount(id, derived) === 0
    ) {
      continue;
    }

    let isMatch = false;
    if (groupInfo.groupType === "space") {
      isMatch = matchesSpaceSet(id, expandedSpaces, graph, new Set(), spaceMemo);
    } else if (groupInfo.groupType === "bundle") {
      isMatch = matchesBundleSet(id, bundleSet, graph, new Set(), bundleMemo);
    } else {
      isMatch = matchesContactSet(id, contactSet, graph, derived);
    }

    if (isMatch) {
      members.add(id);
    }
  }

  return members;
}

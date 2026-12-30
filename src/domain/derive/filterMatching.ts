import { compareIds, compareStringsDeterministic, getOwnRecordValue } from "../graph";
import type { CasaOpsGraph, DerivedGraphState, EntityId, Space } from "../types";

export interface SpaceTreeOption {
  readonly id: EntityId;
  readonly title: string;
  readonly depth: number;
}

export interface FilterMatchIndex {
  readonly graph: CasaOpsGraph;
  readonly inSpace: ReadonlyMap<EntityId, ReadonlySet<EntityId>>;
  readonly inBundle: ReadonlyMap<EntityId, ReadonlySet<EntityId>>;
  readonly fulfillsDeliverables: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly dependsOnDependents: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly advancesTasks: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly gateChildren: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly nonRejectedContacts: ReadonlyMap<EntityId, ReadonlySet<EntityId>>;
  readonly spaceChildren: ReadonlyMap<EntityId, readonly EntityId[]>;
}

function appendToListMap(map: Map<EntityId, EntityId[]>, key: EntityId, value: EntityId): void {
  const existing = map.get(key);
  if (existing !== undefined) {
    existing.push(value);
  } else {
    map.set(key, [value]);
  }
}

function addToSetMap(map: Map<EntityId, Set<EntityId>>, key: EntityId, value: EntityId): void {
  const existing = map.get(key);
  if (existing !== undefined) {
    existing.add(value);
  } else {
    map.set(key, new Set([value]));
  }
}

function hasAnyInSet(
  values: ReadonlySet<EntityId> | undefined,
  targets: ReadonlySet<EntityId>,
): boolean {
  if (values === undefined) {
    return false;
  }
  for (const id of values) {
    if (targets.has(id)) {
      return true;
    }
  }
  return false;
}

/**
 * Builds an indexed adjacency structure for fast, memoized Space/Bundle/Contact filter
 * matching shared across Calendar, Focus, Graph, and Explore views.
 */
export function createFilterMatchIndex(graph: CasaOpsGraph): FilterMatchIndex {
  const inSpace = new Map<EntityId, Set<EntityId>>();
  const inBundle = new Map<EntityId, Set<EntityId>>();
  const fulfillsDeliverables = new Map<EntityId, EntityId[]>();
  const dependsOnDependents = new Map<EntityId, EntityId[]>();
  const advancesTasks = new Map<EntityId, EntityId[]>();
  const gateChildren = new Map<EntityId, EntityId[]>();
  const nonRejectedContacts = new Map<EntityId, Set<EntityId>>();
  const spaceChildren = new Map<EntityId, EntityId[]>();

  for (const edge of graph.edges.in_space) {
    addToSetMap(inSpace, edge.entity_id, edge.space_id);
  }
  for (const edge of graph.edges.targets) {
    if (Object.hasOwn(graph.tasks, edge.entity_id)) {
      const fixture = getOwnRecordValue(graph.fixtures, edge.fixture_id);
      if (fixture !== undefined) {
        addToSetMap(inSpace, edge.entity_id, fixture.space_id);
      }
    }
  }
  for (const edge of graph.edges.in_bundle) {
    addToSetMap(inBundle, edge.entity_id, edge.bundle_id);
  }
  for (const edge of graph.edges.fulfills) {
    appendToListMap(fulfillsDeliverables, edge.task_id, edge.deliverable_id);
  }
  for (const edge of graph.edges.depends_on) {
    appendToListMap(dependsOnDependents, edge.to_id, edge.from_id);
  }
  for (const edge of graph.edges.advances) {
    appendToListMap(advancesTasks, edge.gate_id, edge.task_id);
  }
  for (const edge of graph.edges.has_contact) {
    if (edge.role !== "rejected") {
      addToSetMap(nonRejectedContacts, edge.entity_id, edge.contact_id);
    }
  }
  for (const gate of Object.values(graph.gates)) {
    if (gate.parent_id !== null) {
      appendToListMap(gateChildren, gate.parent_id, gate.id);
    }
  }
  for (const space of Object.values(graph.spaces)) {
    if (space.parent_id !== null) {
      appendToListMap(spaceChildren, space.parent_id, space.id);
    }
  }

  return {
    graph,
    inSpace,
    inBundle,
    fulfillsDeliverables,
    dependsOnDependents,
    advancesTasks,
    gateChildren,
    nonRejectedContacts,
    spaceChildren,
  };
}

/**
 * Expands selected Space IDs to include all transitive descendant Spaces (cycle-safe).
 */
export function expandSpaceFilterIds(
  graph: CasaOpsGraph,
  selectedSpaceIds: Iterable<EntityId>,
  index?: FilterMatchIndex,
): ReadonlySet<EntityId> {
  const expanded = new Set<EntityId>();
  const queue: EntityId[] = [];
  for (const id of selectedSpaceIds) {
    if (!expanded.has(id)) {
      expanded.add(id);
      if (getOwnRecordValue(graph.spaces, id) !== undefined) {
        queue.push(id);
      }
    }
  }
  if (queue.length === 0) {
    return expanded;
  }

  let childrenMap = index?.spaceChildren;
  if (childrenMap === undefined) {
    const built = new Map<EntityId, EntityId[]>();
    for (const space of Object.values(graph.spaces)) {
      if (space.parent_id !== null) {
        appendToListMap(built, space.parent_id, space.id);
      }
    }
    childrenMap = built;
  }

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      break;
    }
    for (const childId of childrenMap.get(current) ?? []) {
      if (!expanded.has(childId)) {
        expanded.add(childId);
        queue.push(childId);
      }
    }
  }

  return expanded;
}

/**
 * Canonical inclusive matcher for Space or Bundle membership across Tasks, Deliverables, and Gates:
 * - Deliverable: direct membership edge.
 * - Task: direct membership, any ancestor Task's direct membership, or any non-canceled
 *   FULFILLS Deliverable of the Task or its ancestor Tasks.
 * - Gate: any dependent (`DEPENDS_ON`), advancing Task (`ADVANCES`), or child sub-Gate matches.
 */
function matchesContainerSet(
  index: FilterMatchIndex,
  edgeMap: ReadonlyMap<EntityId, ReadonlySet<EntityId>>,
  entityId: EntityId,
  targetIds: ReadonlySet<EntityId>,
  visiting: Set<EntityId>,
  memo: Map<EntityId, boolean>,
): boolean {
  const cached = memo.get(entityId);
  if (cached !== undefined) {
    return cached;
  }
  if (visiting.has(entityId)) {
    return false;
  }
  visiting.add(entityId);

  const { graph } = index;
  let matched = false;

  if (hasAnyInSet(edgeMap.get(entityId), targetIds)) {
    matched = true;
  } else if (getOwnRecordValue(graph.deliverables, entityId) !== undefined) {
    matched = false;
  } else if (getOwnRecordValue(graph.tasks, entityId) !== undefined) {
    const seenAncestors = new Set<EntityId>();
    let currentTaskId: EntityId | null = entityId;
    while (currentTaskId !== null && !seenAncestors.has(currentTaskId)) {
      seenAncestors.add(currentTaskId);
      if (currentTaskId !== entityId && hasAnyInSet(edgeMap.get(currentTaskId), targetIds)) {
        matched = true;
        break;
      }
      for (const delivId of index.fulfillsDeliverables.get(currentTaskId) ?? []) {
        const deliverable = getOwnRecordValue(graph.deliverables, delivId);
        if (
          deliverable !== undefined &&
          deliverable.status !== "canceled" &&
          matchesContainerSet(index, edgeMap, delivId, targetIds, visiting, memo)
        ) {
          matched = true;
          break;
        }
      }
      if (matched) {
        break;
      }
      currentTaskId = getOwnRecordValue(graph.tasks, currentTaskId)?.parent_id ?? null;
    }
  } else if (getOwnRecordValue(graph.gates, entityId) !== undefined) {
    for (const dependentId of index.dependsOnDependents.get(entityId) ?? []) {
      if (matchesContainerSet(index, edgeMap, dependentId, targetIds, visiting, memo)) {
        matched = true;
        break;
      }
    }
    if (!matched) {
      for (const advTaskId of index.advancesTasks.get(entityId) ?? []) {
        if (matchesContainerSet(index, edgeMap, advTaskId, targetIds, visiting, memo)) {
          matched = true;
          break;
        }
      }
    }
    if (!matched) {
      for (const subGateId of index.gateChildren.get(entityId) ?? []) {
        if (matchesContainerSet(index, edgeMap, subGateId, targetIds, visiting, memo)) {
          matched = true;
          break;
        }
      }
    }
  }

  visiting.delete(entityId);
  memo.set(entityId, matched);
  return matched;
}

/**
 * Matches an entity against an expanded set of Space IDs using canonical inclusive traversal.
 */
export function matchesSpaceFilter(
  index: FilterMatchIndex,
  entityId: EntityId,
  expandedSpaceIds: ReadonlySet<EntityId>,
  memo: Map<EntityId, boolean> = new Map(),
): boolean {
  if (expandedSpaceIds.size === 0) {
    return true;
  }
  return matchesContainerSet(index, index.inSpace, entityId, expandedSpaceIds, new Set(), memo);
}

/**
 * Matches an entity against a set of Bundle IDs using canonical inclusive traversal.
 */
export function matchesBundleFilter(
  index: FilterMatchIndex,
  entityId: EntityId,
  bundleIds: ReadonlySet<EntityId>,
  memo: Map<EntityId, boolean> = new Map(),
): boolean {
  if (bundleIds.size === 0) {
    return true;
  }
  return matchesContainerSet(index, index.inBundle, entityId, bundleIds, new Set(), memo);
}

/**
 * Matches an entity against a set of Contact IDs using canonical Contact rules:
 * - Gate: non-rejected HAS_CONTACT on the gate or any ancestor umbrella gate.
 * - Task: derived `task_contact_fallbacks` (direct contacts or inherited single bundle candidate).
 * - Deliverable: non-rejected HAS_CONTACT on any Bundle containing the Deliverable.
 */
export function matchesContactFilter(
  index: FilterMatchIndex,
  derived: DerivedGraphState,
  entityId: EntityId,
  contactIds: ReadonlySet<EntityId>,
): boolean {
  if (contactIds.size === 0) {
    return true;
  }

  const { graph } = index;
  const gate = getOwnRecordValue(graph.gates, entityId);
  if (gate !== undefined) {
    const visitedGates = new Set<EntityId>();
    let currentGateId: EntityId | null = gate.id;
    while (currentGateId !== null && !visitedGates.has(currentGateId)) {
      visitedGates.add(currentGateId);
      if (hasAnyInSet(index.nonRejectedContacts.get(currentGateId), contactIds)) {
        return true;
      }
      currentGateId = getOwnRecordValue(graph.gates, currentGateId)?.parent_id ?? null;
    }
    return false;
  }

  if (getOwnRecordValue(graph.tasks, entityId) !== undefined) {
    const fallback = getOwnRecordValue(derived.task_contact_fallbacks, entityId);
    if (fallback === undefined || fallback.kind === "none") {
      return false;
    }
    if (fallback.kind === "inherited_single_candidate") {
      return contactIds.has(fallback.contact_id);
    }
    return fallback.contact_ids.some((contactId) => contactIds.has(contactId));
  }

  if (getOwnRecordValue(graph.deliverables, entityId) !== undefined) {
    const bundles = index.inBundle.get(entityId);
    if (bundles === undefined) {
      return false;
    }
    for (const bundleId of bundles) {
      if (hasAnyInSet(index.nonRejectedContacts.get(bundleId), contactIds)) {
        return true;
      }
    }
    return false;
  }

  return false;
}

/**
 * Deterministically flattens the Space hierarchy into indented tree options (title, id tie-break),
 * guarding against cyclic or dangling parent references.
 */
export function buildSpaceTreeOptions(graph: CasaOpsGraph): readonly SpaceTreeOption[] {
  const allSpaces = Object.values(graph.spaces);
  if (allSpaces.length === 0) {
    return [];
  }

  const sortSpaces = (list: Space[]): Space[] =>
    list.sort((a, b) => compareStringsDeterministic(a.title, b.title) || compareIds(a.id, b.id));

  const childrenByParent = new Map<EntityId | null, Space[]>();
  for (const space of allSpaces) {
    const parentKey =
      space.parent_id !== null && getOwnRecordValue(graph.spaces, space.parent_id) !== undefined
        ? space.parent_id
        : null;
    const bucket = childrenByParent.get(parentKey);
    if (bucket !== undefined) {
      bucket.push(space);
    } else {
      childrenByParent.set(parentKey, [space]);
    }
  }

  for (const bucket of childrenByParent.values()) {
    sortSpaces(bucket);
  }

  const options: SpaceTreeOption[] = [];
  const visited = new Set<EntityId>();

  const visit = (parentId: EntityId | null, depth: number): void => {
    for (const space of childrenByParent.get(parentId) ?? []) {
      if (visited.has(space.id)) {
        continue;
      }
      visited.add(space.id);
      options.push({ id: space.id, title: space.title, depth });
      visit(space.id, depth + 1);
    }
  };

  visit(null, 0);

  // Append any remaining spaces trapped in a malformed cycle at depth 0
  if (visited.size < allSpaces.length) {
    for (const space of sortSpaces([...allSpaces])) {
      if (!visited.has(space.id)) {
        visited.add(space.id);
        options.push({ id: space.id, title: space.title, depth: 0 });
      }
    }
  }

  return options;
}

/**
 * Shared pure text search matcher for Tasks (consumed by `buildRoutinesViewModel`
 * and `Explore -> Tasks`). Matches case-insensitively across `title`, `description`,
 * `reference_specs` (`label` & `value`), linked `Space`/`Fixture`/`Contact`/`Bundle`
 * titles (including inherited `TARGETS -> Fixture.space_id`), and `occurrence_completed`
 * / `occurrence_skipped` `event.note`.
 */
export function matchesTaskSearchQuery(
  graph: CasaOpsGraph,
  taskId: EntityId,
  rawQuery: string,
): boolean {
  const task = getOwnRecordValue(graph.tasks, taskId);
  if (task === undefined) {
    return false;
  }
  const needle = rawQuery.trim().toLowerCase();
  if (needle.length === 0) {
    return true;
  }

  const contains = (value: string | undefined): boolean =>
    value?.toLowerCase().includes(needle) ?? false;

  if (contains(task.title) || contains(task.description)) {
    return true;
  }

  for (const spec of graph.reference_specs) {
    if (spec.entity_id === taskId && (contains(spec.label) || contains(spec.value))) {
      return true;
    }
  }

  for (const edge of graph.edges.in_space) {
    if (edge.entity_id === taskId) {
      if (contains(getOwnRecordValue(graph.spaces, edge.space_id)?.title)) {
        return true;
      }
    }
  }

  for (const edge of graph.edges.targets) {
    if (edge.entity_id === taskId) {
      const fixture = getOwnRecordValue(graph.fixtures, edge.fixture_id);
      if (
        fixture !== undefined &&
        (contains(fixture.title) ||
          contains(getOwnRecordValue(graph.spaces, fixture.space_id)?.title))
      ) {
        return true;
      }
    }
  }

  for (const edge of graph.edges.in_bundle) {
    if (edge.entity_id === taskId) {
      if (contains(getOwnRecordValue(graph.bundles, edge.bundle_id)?.title)) {
        return true;
      }
    }
  }

  for (const edge of graph.edges.has_contact) {
    if (edge.entity_id === taskId && edge.role !== "rejected") {
      if (contains(getOwnRecordValue(graph.contacts, edge.contact_id)?.name)) {
        return true;
      }
    }
  }

  for (const entry of graph.timeline) {
    if (entry.entity_id !== taskId || entry.kind !== "system") {
      continue;
    }
    if (
      (entry.event.type === "occurrence_completed" || entry.event.type === "occurrence_skipped") &&
      contains(entry.event.note)
    ) {
      return true;
    }
  }

  return false;
}

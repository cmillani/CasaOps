import { buildPrecedenceGraph } from "./gprec";
import {
  compareIds,
  getEntityTitle,
  getOwnRecordValue,
  isResolvedDeliverable,
  isResolvedNode,
  isResolvedTask,
  rankPriority,
} from "./graph";
import { addIsoDays } from "./temporal";
import type {
  BlockableEntityType,
  CalendarEntryKind,
  CasaOpsGraph,
  DerivedGraphState,
  EntityId,
  ExecutionType,
  Gate,
  GateBallInCourt,
  IsoDate,
  Priority,
  RootBlockerKind,
  Task,
  TaskContactFallback,
} from "./types";

export type { CalendarEntryKind } from "./types";

export interface ScheduleDateConflict {
  readonly kind: "scheduled_before_gate_unlock" | "scheduled_before_task";
  readonly blocker_id: EntityId;
  readonly blocker_type: "gate" | "task";
  readonly blocker_title: string;
  readonly blocker_date: IsoDate;
  readonly recommended_clear_date: IsoDate;
  readonly additional_dated_conflict_count: number;
  readonly additional_blocker_count: number;
}

export interface BlockedCardContext {
  readonly blocker_id: EntityId;
  readonly blocker_type: BlockableEntityType;
  readonly blocker_title: string;
  readonly blocker_root_kind: RootBlockerKind;
  readonly additional_blocker_count: number;
}

export interface CalendarCard {
  readonly card_id: string;
  readonly entity_id: EntityId;
  readonly entity_type: "task" | "gate";
  readonly date: IsoDate;
  readonly primary_kind: CalendarEntryKind;
  readonly kinds: readonly CalendarEntryKind[];
  readonly title: string;
  readonly effective_priority: Priority;
  readonly is_priority_inherited: boolean;
  readonly blast_radius_total: number;
  readonly ball_in_court: GateBallInCourt;
  readonly execution_type: ExecutionType | null;
  readonly is_completed: boolean;
  readonly is_blocked: boolean;
  readonly is_ready_to_unlock: boolean;
  readonly open_child_count: number;
  readonly locked_sub_gate_count: number;
  readonly is_delegated_gate: boolean;
  readonly conflict: ScheduleDateConflict | null;
  readonly blocked_context: BlockedCardContext | null;
  readonly is_overdue: boolean;
  readonly is_today: boolean;
}

export interface CalendarDayColumn {
  readonly date: IsoDate;
  readonly is_today: boolean;
  readonly is_past: boolean;
  readonly overdue_on_date_count: number;
  readonly cards: readonly CalendarCard[];
}

export interface CalendarUpcomingPreview {
  readonly entity_id: EntityId;
  readonly title: string;
  readonly date: IsoDate;
  readonly primary_kind: CalendarEntryKind;
}

export interface CalendarBoundarySummary {
  readonly count: number;
  readonly nearest_date: IsoDate | null;
  readonly nearest_title: string | null;
  readonly preview_items: readonly CalendarUpcomingPreview[];
}

export interface CalendarFilters {
  readonly kind?: CalendarEntryKind | "all";
  readonly space_id?: EntityId | null;
  readonly bundle_id?: EntityId | null;
  readonly contact_id?: EntityId | null;
  readonly priority?: Priority | null;
  readonly conflicts_only?: boolean;
  readonly include_completed?: boolean;
}

export interface CalendarViewModel {
  readonly today: IsoDate;
  readonly window_start: IsoDate;
  readonly window_end: IsoDate;
  readonly window_days: number;
  readonly overdue: readonly CalendarCard[];
  readonly days: readonly CalendarDayColumn[];
  readonly earlier_in_window_gap: CalendarBoundarySummary;
  readonly further_ahead: CalendarBoundarySummary;
  readonly total_matching_dated_count: number;
  readonly total_unfiltered_dated_count: number;
  readonly total_conflict_count: number;
  readonly active_undated_task_count: number;
}

export interface RelatedCalendarEntities {
  readonly focused_card_id: string;
  readonly focused_entity_id: EntityId;
  readonly upstream_ids: readonly EntityId[];
  readonly downstream_ids: readonly EntityId[];
  readonly same_entity_card_ids: readonly string[];
}

interface ConflictAdjacency {
  readonly dependsOnTargets: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly fulfillsDeliverables: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly fulfillsTasks: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly taskChildren: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly gateChildren: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly advancesTasks: ReadonlyMap<EntityId, readonly EntityId[]>;
}

interface FilterAdjacency {
  readonly inSpace: ReadonlyMap<EntityId, ReadonlySet<EntityId>>;
  readonly inBundle: ReadonlyMap<EntityId, ReadonlySet<EntityId>>;
  readonly hasContact: ReadonlyMap<EntityId, ReadonlySet<EntityId>>;
  readonly fulfillsDeliverables: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly dependsOnDependents: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly advancesTasks: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly gateChildren: ReadonlyMap<EntityId, readonly EntityId[]>;
}

interface DatedBlockerCandidate {
  readonly id: EntityId;
  readonly type: "gate" | "task";
  readonly title: string;
  readonly date: IsoDate;
  readonly clear_date: IsoDate;
  readonly effective_priority: Priority;
}

const DEFAULT_WINDOW_DAYS = 7;
const MAX_BOUNDARY_PREVIEWS = 3;

function pushMapArray<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const existing = map.get(key);
  if (existing !== undefined) {
    existing.push(value);
  } else {
    map.set(key, [value]);
  }
}

function addMapSet<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  const existing = map.get(key);
  if (existing !== undefined) {
    existing.add(value);
  } else {
    map.set(key, new Set([value]));
  }
}

function expandSpaceSubtree(rootSpaceId: EntityId, graph: CasaOpsGraph): ReadonlySet<EntityId> {
  const expanded = new Set<EntityId>([rootSpaceId]);
  const childrenByParent = new Map<EntityId, EntityId[]>();
  for (const space of Object.values(graph.spaces)) {
    if (space.parent_id !== null) {
      pushMapArray(childrenByParent, space.parent_id, space.id);
    }
  }

  const queue: EntityId[] = [rootSpaceId];
  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    for (const childId of childrenByParent.get(current) ?? []) {
      if (!expanded.has(childId)) {
        expanded.add(childId);
        queue.push(childId);
      }
    }
  }

  return expanded;
}

function buildConflictAdjacency(graph: CasaOpsGraph): ConflictAdjacency {
  const dependsOnTargets = new Map<EntityId, EntityId[]>();
  for (const edge of graph.edges.depends_on) {
    pushMapArray(dependsOnTargets, edge.from_id, edge.to_id);
  }

  const fulfillsDeliverables = new Map<EntityId, EntityId[]>();
  const fulfillsTasks = new Map<EntityId, EntityId[]>();
  for (const edge of graph.edges.fulfills) {
    pushMapArray(fulfillsDeliverables, edge.task_id, edge.deliverable_id);
    pushMapArray(fulfillsTasks, edge.deliverable_id, edge.task_id);
  }

  const taskChildren = new Map<EntityId, EntityId[]>();
  for (const task of Object.values(graph.tasks)) {
    if (task.parent_id !== null) {
      pushMapArray(taskChildren, task.parent_id, task.id);
    }
  }

  const gateChildren = new Map<EntityId, EntityId[]>();
  for (const gate of Object.values(graph.gates)) {
    if (gate.parent_id !== null) {
      pushMapArray(gateChildren, gate.parent_id, gate.id);
    }
  }

  const advancesTasks = new Map<EntityId, EntityId[]>();
  for (const edge of graph.edges.advances) {
    pushMapArray(advancesTasks, edge.gate_id, edge.task_id);
  }

  return {
    dependsOnTargets,
    fulfillsDeliverables,
    fulfillsTasks,
    taskChildren,
    gateChildren,
    advancesTasks,
  };
}

function buildFilterAdjacency(
  graph: CasaOpsGraph,
  conflictAdj: ConflictAdjacency,
): FilterAdjacency {
  const inSpace = new Map<EntityId, Set<EntityId>>();
  for (const edge of graph.edges.in_space) {
    addMapSet(inSpace, edge.entity_id, edge.space_id);
  }

  const inBundle = new Map<EntityId, Set<EntityId>>();
  for (const edge of graph.edges.in_bundle) {
    addMapSet(inBundle, edge.entity_id, edge.bundle_id);
  }

  const hasContact = new Map<EntityId, Set<EntityId>>();
  for (const edge of graph.edges.has_contact) {
    if (edge.role === "rejected") {
      continue;
    }
    addMapSet(hasContact, edge.entity_id, edge.contact_id);
  }

  const dependsOnDependents = new Map<EntityId, EntityId[]>();
  for (const edge of graph.edges.depends_on) {
    pushMapArray(dependsOnDependents, edge.to_id, edge.from_id);
  }

  return {
    inSpace,
    inBundle,
    hasContact,
    fulfillsDeliverables: conflictAdj.fulfillsDeliverables,
    dependsOnDependents,
    advancesTasks: conflictAdj.advancesTasks,
    gateChildren: conflictAdj.gateChildren,
  };
}

function isBlockableId(graph: CasaOpsGraph, id: EntityId): boolean {
  return (
    Object.hasOwn(graph.gates, id) ||
    Object.hasOwn(graph.deliverables, id) ||
    Object.hasOwn(graph.tasks, id)
  );
}

function isActiveTaskStatus(status: Task["status"]): boolean {
  return status === "todo" || status === "in_progress";
}

function isNodeEffectivelyDeferred(derived: DerivedGraphState, id: EntityId): boolean {
  const derivedTask = getOwnRecordValue(derived.tasks, id);
  if (derivedTask !== undefined) {
    return derivedTask.is_effectively_deferred;
  }
  const derivedDeliverable = getOwnRecordValue(derived.deliverables, id);
  if (derivedDeliverable !== undefined) {
    return derivedDeliverable.is_effectively_deferred;
  }
  return false;
}

function rankCalendarKind(kind: CalendarEntryKind): number {
  switch (kind) {
    case "scheduled":
      return 0;
    case "gate_unlock":
      return 1;
    case "follow_up":
      return 2;
  }
}

function compareTextInsensitive(a: string, b: string): number {
  const aLower = a.toLowerCase();
  const bLower = b.toLowerCase();
  if (aLower !== bLower) {
    return aLower < bLower ? -1 : 1;
  }
  return 0;
}

function compareConflictCandidates(a: DatedBlockerCandidate, b: DatedBlockerCandidate): number {
  if (a.date !== b.date) {
    return a.date > b.date ? -1 : 1;
  }
  if (a.type !== b.type) {
    return a.type === "gate" ? -1 : 1;
  }
  const priorityDiff = rankPriority(a.effective_priority) - rankPriority(b.effective_priority);
  if (priorityDiff !== 0) {
    return priorityDiff;
  }
  return compareIds(a.id, b.id);
}

function computeScheduleConflictWithAdjacency(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  adjacency: ConflictAdjacency,
  taskId: EntityId,
): ScheduleDateConflict | null {
  const task = getOwnRecordValue(graph.tasks, taskId);
  const derivedTask = getOwnRecordValue(derived.tasks, taskId);
  if (
    task === undefined ||
    derivedTask === undefined ||
    !isActiveTaskStatus(task.status) ||
    derivedTask.is_effectively_deferred ||
    task.scheduled_date === null ||
    !derivedTask.is_blocked
  ) {
    return null;
  }

  const taskScheduledDate = task.scheduled_date;

  // Step 1: Collect ancestor tasks & unresolved fulfilled deliverables of {taskId} U ancestors
  const ancestorTaskIds: EntityId[] = [];
  const excludedTaskIds = new Set<EntityId>([taskId]);
  let cursorParentId = task.parent_id;
  while (cursorParentId !== null && !excludedTaskIds.has(cursorParentId)) {
    const parentTask = getOwnRecordValue(graph.tasks, cursorParentId);
    if (parentTask === undefined) {
      break;
    }
    excludedTaskIds.add(cursorParentId);
    ancestorTaskIds.push(cursorParentId);
    cursorParentId = parentTask.parent_id;
  }

  const seedFromIds = new Set<EntityId>([taskId, ...ancestorTaskIds]);
  for (const tId of [taskId, ...ancestorTaskIds]) {
    for (const delivId of adjacency.fulfillsDeliverables.get(tId) ?? []) {
      const deliverable = getOwnRecordValue(graph.deliverables, delivId);
      if (deliverable !== undefined && !isResolvedDeliverable(deliverable)) {
        seedFromIds.add(delivId);
      }
    }
  }

  // Step 2: Seed strictly from unresolved direct DEPENDS_ON targets of seedFromIds
  const visited = new Set<EntityId>(excludedTaskIds);
  const queue: EntityId[] = [];

  const enqueueIfUnresolved = (targetId: EntityId): void => {
    if (
      visited.has(targetId) ||
      !isBlockableId(graph, targetId) ||
      isResolvedNode(graph, targetId)
    ) {
      return;
    }
    visited.add(targetId);
    queue.push(targetId);
  };

  for (const fromId of seedFromIds) {
    for (const targetId of adjacency.dependsOnTargets.get(fromId) ?? []) {
      enqueueIfUnresolved(targetId);
    }
  }

  // Step 3: Walk upstream unresolved precedence edges, stopping inside effectively deferred nodes
  const candidates: DatedBlockerCandidate[] = [];

  for (let u = queue.shift(); u !== undefined; u = queue.shift()) {
    if (isNodeEffectivelyDeferred(derived, u)) {
      continue;
    }

    const gate = getOwnRecordValue(graph.gates, u);
    const uTask = gate === undefined ? getOwnRecordValue(graph.tasks, u) : undefined;
    const deliverable =
      gate === undefined && uTask === undefined
        ? getOwnRecordValue(graph.deliverables, u)
        : undefined;

    if (gate !== undefined && gate.status === "locked") {
      if (gate.unlock_date !== null && gate.unlock_date > taskScheduledDate) {
        const derivedGate = getOwnRecordValue(derived.gates, gate.id);
        candidates.push({
          id: gate.id,
          type: "gate",
          title: gate.title,
          date: gate.unlock_date,
          clear_date: gate.unlock_date,
          effective_priority: derivedGate?.effective_priority ?? gate.priority ?? "P3",
        });
      }
    } else if (uTask !== undefined && isActiveTaskStatus(uTask.status)) {
      if (uTask.scheduled_date !== null && uTask.scheduled_date > taskScheduledDate) {
        const derivedUTask = getOwnRecordValue(derived.tasks, uTask.id);
        candidates.push({
          id: uTask.id,
          type: "task",
          title: uTask.title,
          date: uTask.scheduled_date,
          clear_date: addIsoDays(uTask.scheduled_date, 1),
          effective_priority: derivedUTask?.effective_priority ?? uTask.priority,
        });
      }
    }

    // Direct DEPENDS_ON targets of u
    for (const targetId of adjacency.dependsOnTargets.get(u) ?? []) {
      enqueueIfUnresolved(targetId);
    }

    if (uTask !== undefined) {
      // Inherited DEPENDS_ON of u via unresolved ancestor tasks & unresolved fulfilled deliverables
      const seenTaskChain = new Set<EntityId>();
      let chainTaskId: EntityId | null = u;
      while (chainTaskId !== null && !seenTaskChain.has(chainTaskId)) {
        seenTaskChain.add(chainTaskId);
        const chainTask: Task | undefined = getOwnRecordValue(graph.tasks, chainTaskId);
        if (chainTask === undefined || isResolvedTask(chainTask)) {
          break;
        }
        if (chainTaskId !== u) {
          for (const targetId of adjacency.dependsOnTargets.get(chainTaskId) ?? []) {
            enqueueIfUnresolved(targetId);
          }
        }
        for (const delivId of adjacency.fulfillsDeliverables.get(chainTaskId) ?? []) {
          const deliv = getOwnRecordValue(graph.deliverables, delivId);
          if (deliv !== undefined && !isResolvedDeliverable(deliv)) {
            for (const targetId of adjacency.dependsOnTargets.get(delivId) ?? []) {
              enqueueIfUnresolved(targetId);
            }
          }
        }
        chainTaskId = chainTask.parent_id;
      }

      // Unresolved child tasks of u
      for (const childId of adjacency.taskChildren.get(u) ?? []) {
        enqueueIfUnresolved(childId);
      }
    } else if (deliverable !== undefined) {
      // Unresolved FULFILLS tasks of u
      for (const fTaskId of adjacency.fulfillsTasks.get(u) ?? []) {
        enqueueIfUnresolved(fTaskId);
      }
    } else if (gate !== undefined) {
      // Unresolved sub-gates & active ADVANCES tasks of u
      for (const subGateId of adjacency.gateChildren.get(u) ?? []) {
        enqueueIfUnresolved(subGateId);
      }
      for (const advTaskId of adjacency.advancesTasks.get(u) ?? []) {
        enqueueIfUnresolved(advTaskId);
      }
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort(compareConflictCandidates);
  const primary = candidates[0];
  if (primary === undefined) {
    return null;
  }

  let recommendedClearDate = primary.clear_date;
  const distinctBlockerIds = new Set<EntityId>();
  for (const rb of derivedTask.root_blockers) {
    distinctBlockerIds.add(rb.node_id);
  }
  for (const candidate of candidates) {
    if (candidate.clear_date > recommendedClearDate) {
      recommendedClearDate = candidate.clear_date;
    }
    distinctBlockerIds.add(candidate.id);
  }
  distinctBlockerIds.delete(primary.id);

  return {
    kind: primary.type === "gate" ? "scheduled_before_gate_unlock" : "scheduled_before_task",
    blocker_id: primary.id,
    blocker_type: primary.type,
    blocker_title: primary.title,
    blocker_date: primary.date,
    recommended_clear_date: recommendedClearDate,
    additional_dated_conflict_count: candidates.length - 1,
    additional_blocker_count: distinctBlockerIds.size,
  };
}

function isEligibleForScheduleConflict(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  taskId: EntityId,
): boolean {
  const task = getOwnRecordValue(graph.tasks, taskId);
  const derivedTask = getOwnRecordValue(derived.tasks, taskId);
  return (
    task !== undefined &&
    derivedTask !== undefined &&
    isActiveTaskStatus(task.status) &&
    !derivedTask.is_effectively_deferred &&
    task.scheduled_date !== null &&
    derivedTask.is_blocked
  );
}

export function createScheduleConflictEvaluator(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): (taskId: EntityId) => ScheduleDateConflict | null {
  let cachedAdjacency: ConflictAdjacency | null = null;
  return (taskId: EntityId): ScheduleDateConflict | null => {
    if (!isEligibleForScheduleConflict(graph, derived, taskId)) {
      return null;
    }
    if (cachedAdjacency === null) {
      cachedAdjacency = buildConflictAdjacency(graph);
    }
    return computeScheduleConflictWithAdjacency(graph, derived, cachedAdjacency, taskId);
  };
}

export function computeScheduleConflict(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  taskId: EntityId,
): ScheduleDateConflict | null {
  if (!isEligibleForScheduleConflict(graph, derived, taskId)) {
    return null;
  }
  const adjacency = buildConflictAdjacency(graph);
  return computeScheduleConflictWithAdjacency(graph, derived, adjacency, taskId);
}

function buildBlockedContext(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  taskId: EntityId,
): BlockedCardContext | null {
  const derivedTask = getOwnRecordValue(derived.tasks, taskId);
  if (derivedTask === undefined || derivedTask.root_blockers.length === 0) {
    return null;
  }
  const primary = derivedTask.root_blockers[0];
  if (primary === undefined) {
    return null;
  }
  const blockerTitle = getEntityTitle(graph, primary.node_id) ?? primary.node_id;
  return {
    blocker_id: primary.node_id,
    blocker_type: primary.entity_type,
    blocker_title: blockerTitle,
    blocker_root_kind: primary.kind,
    additional_blocker_count: Math.max(0, derivedTask.root_blockers.length - 1),
  };
}

function compareDayColumnCards(a: CalendarCard, b: CalendarCard): number {
  if (a.is_completed !== b.is_completed) {
    return a.is_completed ? 1 : -1;
  }
  const aHasConflict = a.conflict !== null;
  const bHasConflict = b.conflict !== null;
  if (aHasConflict !== bHasConflict) {
    return aHasConflict ? -1 : 1;
  }
  const kindDiff = rankCalendarKind(a.primary_kind) - rankCalendarKind(b.primary_kind);
  if (kindDiff !== 0) {
    return kindDiff;
  }
  const priorityDiff = rankPriority(a.effective_priority) - rankPriority(b.effective_priority);
  if (priorityDiff !== 0) {
    return priorityDiff;
  }
  if (a.blast_radius_total !== b.blast_radius_total) {
    return b.blast_radius_total - a.blast_radius_total;
  }
  return compareTextInsensitive(a.title, b.title) || compareIds(a.entity_id, b.entity_id);
}

function compareOverdueCards(a: CalendarCard, b: CalendarCard): number {
  const aHasConflict = a.conflict !== null;
  const bHasConflict = b.conflict !== null;
  if (aHasConflict !== bHasConflict) {
    return aHasConflict ? -1 : 1;
  }
  if (a.date !== b.date) {
    return a.date < b.date ? -1 : 1;
  }
  const kindDiff = rankCalendarKind(a.primary_kind) - rankCalendarKind(b.primary_kind);
  if (kindDiff !== 0) {
    return kindDiff;
  }
  const priorityDiff = rankPriority(a.effective_priority) - rankPriority(b.effective_priority);
  if (priorityDiff !== 0) {
    return priorityDiff;
  }
  if (a.blast_radius_total !== b.blast_radius_total) {
    return b.blast_radius_total - a.blast_radius_total;
  }
  return compareTextInsensitive(a.title, b.title) || compareIds(a.entity_id, b.entity_id);
}

function compareBoundaryCards(a: CalendarCard, b: CalendarCard): number {
  if (a.date !== b.date) {
    return a.date < b.date ? -1 : 1;
  }
  return compareDayColumnCards(a, b);
}

function buildBoundarySummary(cards: readonly CalendarCard[]): CalendarBoundarySummary {
  if (cards.length === 0) {
    return {
      count: 0,
      nearest_date: null,
      nearest_title: null,
      preview_items: [],
    };
  }

  const sorted = [...cards].sort(compareBoundaryCards);
  const nearest = sorted[0];
  return {
    count: sorted.length,
    nearest_date: nearest?.date ?? null,
    nearest_title: nearest?.title ?? null,
    preview_items: sorted.slice(0, MAX_BOUNDARY_PREVIEWS).map((card) => ({
      entity_id: card.entity_id,
      title: card.title,
      date: card.date,
      primary_kind: card.primary_kind,
    })),
  };
}

function matchesContactFallback(
  fallback: TaskContactFallback | undefined,
  contactId: EntityId,
): boolean {
  if (fallback === undefined) {
    return false;
  }
  switch (fallback.kind) {
    case "direct":
    case "inherited_selected":
    case "multiple_candidates":
      return fallback.contact_ids.includes(contactId);
    case "inherited_single_candidate":
      return fallback.contact_id === contactId;
    case "none":
      return false;
  }
}

function hasAnySpaceInSet(
  spaces: ReadonlySet<EntityId> | undefined,
  expandedSpaces: ReadonlySet<EntityId>,
): boolean {
  if (spaces === undefined) {
    return false;
  }
  for (const spaceId of spaces) {
    if (expandedSpaces.has(spaceId)) {
      return true;
    }
  }
  return false;
}

function entityIdMatchesSpaceSet(
  graph: CasaOpsGraph,
  filterAdj: FilterAdjacency,
  entityId: EntityId,
  expandedSpaces: ReadonlySet<EntityId>,
  visited: Set<EntityId>,
): boolean {
  if (visited.has(entityId)) {
    return false;
  }
  visited.add(entityId);

  if (hasAnySpaceInSet(filterAdj.inSpace.get(entityId), expandedSpaces)) {
    return true;
  }

  if (Object.hasOwn(graph.deliverables, entityId)) {
    return false;
  }

  const task = getOwnRecordValue(graph.tasks, entityId);
  if (task !== undefined) {
    const seenAncestors = new Set<EntityId>();
    let currentTaskId: EntityId | null = entityId;
    while (currentTaskId !== null && !seenAncestors.has(currentTaskId)) {
      seenAncestors.add(currentTaskId);
      if (
        currentTaskId !== entityId &&
        hasAnySpaceInSet(filterAdj.inSpace.get(currentTaskId), expandedSpaces)
      ) {
        return true;
      }
      for (const delivId of filterAdj.fulfillsDeliverables.get(currentTaskId) ?? []) {
        const deliverable = getOwnRecordValue(graph.deliverables, delivId);
        if (
          deliverable !== undefined &&
          deliverable.status !== "canceled" &&
          entityIdMatchesSpaceSet(graph, filterAdj, delivId, expandedSpaces, visited)
        ) {
          return true;
        }
      }
      const ancestorTask: Task | undefined = getOwnRecordValue(graph.tasks, currentTaskId);
      currentTaskId = ancestorTask?.parent_id ?? null;
    }
    return false;
  }

  if (Object.hasOwn(graph.gates, entityId)) {
    for (const dependentId of filterAdj.dependsOnDependents.get(entityId) ?? []) {
      if (entityIdMatchesSpaceSet(graph, filterAdj, dependentId, expandedSpaces, visited)) {
        return true;
      }
    }
    for (const advTaskId of filterAdj.advancesTasks.get(entityId) ?? []) {
      if (entityIdMatchesSpaceSet(graph, filterAdj, advTaskId, expandedSpaces, visited)) {
        return true;
      }
    }
    for (const subGateId of filterAdj.gateChildren.get(entityId) ?? []) {
      if (entityIdMatchesSpaceSet(graph, filterAdj, subGateId, expandedSpaces, visited)) {
        return true;
      }
    }
    return false;
  }

  return false;
}

function entityIdMatchesBundle(
  graph: CasaOpsGraph,
  filterAdj: FilterAdjacency,
  entityId: EntityId,
  bundleId: EntityId,
  visited: Set<EntityId>,
): boolean {
  if (visited.has(entityId)) {
    return false;
  }
  visited.add(entityId);

  if (filterAdj.inBundle.get(entityId)?.has(bundleId) === true) {
    return true;
  }

  if (Object.hasOwn(graph.deliverables, entityId)) {
    return false;
  }

  if (Object.hasOwn(graph.tasks, entityId)) {
    for (const delivId of filterAdj.fulfillsDeliverables.get(entityId) ?? []) {
      const deliverable = getOwnRecordValue(graph.deliverables, delivId);
      if (
        deliverable !== undefined &&
        deliverable.status !== "canceled" &&
        entityIdMatchesBundle(graph, filterAdj, delivId, bundleId, visited)
      ) {
        return true;
      }
    }
    return false;
  }

  if (Object.hasOwn(graph.gates, entityId)) {
    for (const dependentId of filterAdj.dependsOnDependents.get(entityId) ?? []) {
      if (entityIdMatchesBundle(graph, filterAdj, dependentId, bundleId, visited)) {
        return true;
      }
    }
    return false;
  }

  return false;
}

function entityMatchesContact(
  derived: DerivedGraphState,
  filterAdj: FilterAdjacency,
  card: CalendarCard,
  contactId: EntityId,
): boolean {
  if (filterAdj.hasContact.get(card.entity_id)?.has(contactId) === true) {
    return true;
  }
  if (card.entity_type !== "task") {
    return false;
  }
  const fallback = getOwnRecordValue(derived.task_contact_fallbacks, card.entity_id);
  return matchesContactFallback(fallback, contactId);
}

function matchesCalendarFilters(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  filterAdj: FilterAdjacency,
  expandedSpaces: ReadonlySet<EntityId> | null,
  card: CalendarCard,
  filters: CalendarFilters,
): boolean {
  if (filters.kind !== undefined && filters.kind !== "all" && !card.kinds.includes(filters.kind)) {
    return false;
  }
  if (
    expandedSpaces !== null &&
    !entityIdMatchesSpaceSet(graph, filterAdj, card.entity_id, expandedSpaces, new Set())
  ) {
    return false;
  }
  if (
    filters.bundle_id !== undefined &&
    filters.bundle_id !== null &&
    !entityIdMatchesBundle(graph, filterAdj, card.entity_id, filters.bundle_id, new Set())
  ) {
    return false;
  }
  if (
    filters.contact_id !== undefined &&
    filters.contact_id !== null &&
    !entityMatchesContact(derived, filterAdj, card, filters.contact_id)
  ) {
    return false;
  }
  if (
    filters.priority !== undefined &&
    filters.priority !== null &&
    card.effective_priority !== filters.priority
  ) {
    return false;
  }
  if (filters.conflicts_only === true && card.conflict === null) {
    return false;
  }
  return true;
}

function buildTaskCards(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  conflictAdj: ConflictAdjacency,
  task: Task,
  today: IsoDate,
  windowStart: IsoDate,
  windowEnd: IsoDate,
  includeCompleted: boolean,
): readonly CalendarCard[] {
  const derivedTask = getOwnRecordValue(derived.tasks, task.id);
  if (derivedTask === undefined) {
    return [];
  }

  const isActive = isActiveTaskStatus(task.status) && !derivedTask.is_effectively_deferred;
  const isCompleted = includeCompleted && task.status === "done";
  if (!isActive && !isCompleted) {
    return [];
  }

  const kindsByDate = new Map<IsoDate, CalendarEntryKind[]>();
  if (task.scheduled_date !== null) {
    pushMapArray(kindsByDate, task.scheduled_date, "scheduled");
  }
  if (task.follow_up_date !== null) {
    pushMapArray(kindsByDate, task.follow_up_date, "follow_up");
  }

  if (kindsByDate.size === 0) {
    return [];
  }

  let computedConflict: ScheduleDateConflict | null | undefined;
  const cards: CalendarCard[] = [];

  for (const [date, rawKinds] of kindsByDate.entries()) {
    if (isCompleted && (date < windowStart || date > windowEnd)) {
      continue;
    }
    const kinds = [...rawKinds].sort((a, b) => rankCalendarKind(a) - rankCalendarKind(b));
    const primaryKind = kinds[0];
    if (primaryKind === undefined) {
      continue;
    }

    const hasScheduled = kinds.includes("scheduled");
    let conflict: ScheduleDateConflict | null = null;
    let blockedContext: BlockedCardContext | null = null;

    if (!isCompleted && hasScheduled && derivedTask.is_blocked) {
      if (computedConflict === undefined) {
        computedConflict = computeScheduleConflictWithAdjacency(
          graph,
          derived,
          conflictAdj,
          task.id,
        );
      }
      conflict = computedConflict;
      if (conflict === null) {
        blockedContext = buildBlockedContext(graph, derived, task.id);
      }
    }

    cards.push({
      card_id: `${task.id}:${date}`,
      entity_id: task.id,
      entity_type: "task",
      date,
      primary_kind: primaryKind,
      kinds,
      title: task.title,
      effective_priority: derivedTask.effective_priority,
      is_priority_inherited: derivedTask.is_priority_inherited,
      blast_radius_total: derivedTask.blast_radius.total,
      ball_in_court: task.ball_in_court,
      execution_type: task.execution_type,
      is_completed: isCompleted,
      is_blocked: isCompleted ? false : derivedTask.is_blocked,
      is_ready_to_unlock: false,
      open_child_count: derivedTask.unresolved_child_count,
      locked_sub_gate_count: 0,
      is_delegated_gate: false,
      conflict,
      blocked_context: blockedContext,
      is_overdue: !isCompleted && date < today,
      is_today: date === today,
    });
  }

  return cards;
}

function buildGateCards(
  derived: DerivedGraphState,
  gate: Gate,
  today: IsoDate,
  windowStart: IsoDate,
  windowEnd: IsoDate,
  includeCompleted: boolean,
): readonly CalendarCard[] {
  const derivedGate = getOwnRecordValue(derived.gates, gate.id);
  if (derivedGate === undefined) {
    return [];
  }

  const isActive = gate.status === "locked";
  const isCompleted = includeCompleted && gate.status === "unlocked";
  if (!isActive && !isCompleted) {
    return [];
  }

  const kindsByDate = new Map<IsoDate, CalendarEntryKind[]>();
  if (gate.unlock_date !== null) {
    pushMapArray(kindsByDate, gate.unlock_date, "gate_unlock");
  }
  if (gate.follow_up_date !== null) {
    pushMapArray(kindsByDate, gate.follow_up_date, "follow_up");
  }

  if (kindsByDate.size === 0) {
    return [];
  }

  const cards: CalendarCard[] = [];
  for (const [date, rawKinds] of kindsByDate.entries()) {
    if (isCompleted && (date < windowStart || date > windowEnd)) {
      continue;
    }
    const kinds = [...rawKinds].sort((a, b) => rankCalendarKind(a) - rankCalendarKind(b));
    const primaryKind = kinds[0];
    if (primaryKind === undefined) {
      continue;
    }

    cards.push({
      card_id: `${gate.id}:${date}`,
      entity_id: gate.id,
      entity_type: "gate",
      date,
      primary_kind: primaryKind,
      kinds,
      title: gate.title,
      effective_priority: derivedGate.effective_priority,
      is_priority_inherited: derivedGate.is_priority_inherited,
      blast_radius_total: derivedGate.blast_radius.total,
      ball_in_court: gate.ball_in_court,
      execution_type: null,
      is_completed: isCompleted,
      is_blocked: isCompleted ? false : derivedGate.is_blocked,
      is_ready_to_unlock: !isCompleted && derivedGate.is_ready_to_unlock,
      open_child_count: 0,
      locked_sub_gate_count: derivedGate.locked_sub_gate_count,
      is_delegated_gate: derivedGate.is_delegated,
      conflict: null,
      blocked_context: null,
      is_overdue: !isCompleted && date < today,
      is_today: date === today,
    });
  }

  return cards;
}

export function buildCalendarViewModel(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  options: {
    readonly today: IsoDate;
    readonly window_start?: IsoDate;
    readonly window_days?: number;
    readonly filters?: CalendarFilters;
  },
): CalendarViewModel {
  const today = options.today;
  const windowStart = options.window_start ?? today;
  const windowDays = Math.max(1, Math.floor(options.window_days ?? DEFAULT_WINDOW_DAYS));
  const windowEnd = addIsoDays(windowStart, windowDays - 1);
  const filters = options.filters ?? {};
  const includeCompleted = filters.include_completed === true;

  const conflictAdj = buildConflictAdjacency(graph);
  const filterAdj = buildFilterAdjacency(graph, conflictAdj);
  const expandedSpaces =
    filters.space_id !== undefined && filters.space_id !== null
      ? expandSpaceSubtree(filters.space_id, graph)
      : null;

  const allCards: CalendarCard[] = [];
  let activeUndatedTaskCount = 0;

  for (const task of Object.values(graph.tasks)) {
    const derivedTask = getOwnRecordValue(derived.tasks, task.id);
    if (
      derivedTask !== undefined &&
      isActiveTaskStatus(task.status) &&
      !derivedTask.is_effectively_deferred &&
      task.scheduled_date === null &&
      task.follow_up_date === null
    ) {
      activeUndatedTaskCount += 1;
    }

    const taskCards = buildTaskCards(
      graph,
      derived,
      conflictAdj,
      task,
      today,
      windowStart,
      windowEnd,
      includeCompleted,
    );
    for (const card of taskCards) {
      allCards.push(card);
    }
  }

  for (const gate of Object.values(graph.gates)) {
    const gateCards = buildGateCards(
      derived,
      gate,
      today,
      windowStart,
      windowEnd,
      includeCompleted,
    );
    for (const card of gateCards) {
      allCards.push(card);
    }
  }

  const matchingCards = allCards.filter((card) =>
    matchesCalendarFilters(graph, derived, filterAdj, expandedSpaces, card, filters),
  );

  const overdue: CalendarCard[] = [];
  const earlierGap: CalendarCard[] = [];
  const furtherAhead: CalendarCard[] = [];
  const cardsByDay = new Map<IsoDate, CalendarCard[]>();
  const overdueCountByDate = new Map<IsoDate, number>();
  let totalConflictCount = 0;

  for (const card of matchingCards) {
    if (!card.is_completed && card.conflict !== null) {
      totalConflictCount += 1;
    }

    if (card.is_completed) {
      pushMapArray(cardsByDay, card.date, card);
      continue;
    }

    if (card.date < today) {
      overdue.push(card);
      overdueCountByDate.set(card.date, (overdueCountByDate.get(card.date) ?? 0) + 1);
    } else if (card.date < windowStart) {
      earlierGap.push(card);
    } else if (card.date <= windowEnd) {
      pushMapArray(cardsByDay, card.date, card);
    } else {
      furtherAhead.push(card);
    }
  }

  overdue.sort(compareOverdueCards);

  const days: CalendarDayColumn[] = [];
  for (let offset = 0; offset < windowDays; offset += 1) {
    const date = addIsoDays(windowStart, offset);
    const isPast = date < today;
    const dayCards = [...(cardsByDay.get(date) ?? [])].sort(compareDayColumnCards);
    days.push({
      date,
      is_today: date === today,
      is_past: isPast,
      overdue_on_date_count: isPast ? (overdueCountByDate.get(date) ?? 0) : 0,
      cards: dayCards,
    });
  }

  return {
    today,
    window_start: windowStart,
    window_end: windowEnd,
    window_days: windowDays,
    overdue,
    days,
    earlier_in_window_gap: buildBoundarySummary(earlierGap),
    further_ahead: buildBoundarySummary(furtherAhead),
    total_matching_dated_count: matchingCards.length,
    total_unfiltered_dated_count: allCards.length,
    total_conflict_count: totalConflictCount,
    active_undated_task_count: activeUndatedTaskCount,
  };
}

export function getRelatedCalendarEntityIds(
  graph: CasaOpsGraph,
  focusedCardId: string,
  focusedEntityId: EntityId,
  visibleCards: readonly { readonly card_id: string; readonly entity_id: EntityId }[],
): RelatedCalendarEntities {
  const gprec = buildPrecedenceGraph(graph);
  const visibleEntityIds = new Set<EntityId>();
  const sameEntityCardIds = new Set<string>();

  for (const card of visibleCards) {
    visibleEntityIds.add(card.entity_id);
    if (card.entity_id === focusedEntityId && card.card_id !== focusedCardId) {
      sameEntityCardIds.add(card.card_id);
    }
  }

  const collectReachable = (direction: "upstream" | "downstream"): readonly EntityId[] => {
    const visited = new Set<EntityId>([focusedEntityId]);
    const queue: EntityId[] = [focusedEntityId];
    const matched: EntityId[] = [];

    for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
      const edges =
        direction === "upstream"
          ? (gprec.incoming.get(current) ?? [])
          : (gprec.outgoing.get(current) ?? []);
      for (const edge of edges) {
        const neighborId = direction === "upstream" ? edge.from_id : edge.to_id;
        if (visited.has(neighborId)) {
          continue;
        }
        visited.add(neighborId);
        queue.push(neighborId);
        if (visibleEntityIds.has(neighborId)) {
          matched.push(neighborId);
        }
      }
    }

    matched.sort(compareIds);
    return matched;
  };

  return {
    focused_card_id: focusedCardId,
    focused_entity_id: focusedEntityId,
    upstream_ids: collectReachable("upstream"),
    downstream_ids: collectReachable("downstream"),
    same_entity_card_ids: [...sameEntityCardIds].sort(compareIds),
  };
}

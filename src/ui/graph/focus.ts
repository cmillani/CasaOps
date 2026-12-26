import {
  type BlockableEntityType,
  type CasaOpsGraph,
  type Deliverable,
  type DerivedDeliverableState,
  type DerivedGateState,
  type DerivedGraphState,
  type DerivedTaskState,
  type EntityId,
  type Gate,
  getNodeLineage,
  type IsoDate,
  type Priority,
  type Task,
} from "../../domain";
import type {
  BottleneckItem,
  FocusHighlight,
  FocusNodeRole,
  GraphEdgeKind,
  GraphNodeVisualState,
  GraphProjectionResult,
} from "./types";

const DEFAULT_TOP_BOTTLENECKS_LIMIT = 5;

const PRIORITY_RANK: Readonly<Record<Priority, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

type BlockableRecord =
  | { readonly entityType: "gate"; readonly entity: Gate; readonly state: DerivedGateState }
  | {
      readonly entityType: "deliverable";
      readonly entity: Deliverable;
      readonly state: DerivedDeliverableState;
    }
  | { readonly entityType: "task"; readonly entity: Task; readonly state: DerivedTaskState };

interface BottleneckLookupContext {
  readonly needsNextActionIds: ReadonlySet<EntityId>;
  readonly deferredConflictCountById: ReadonlyMap<EntityId, number>;
}

interface GraphAdjacency {
  readonly dependsOnTargets: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly fulfillsTasks: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly fulfillsDeliverables: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly advancesTasks: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly advancesGates: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly taskChildren: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly gateChildren: ReadonlyMap<EntityId, readonly EntityId[]>;
}

function getOwn<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function compareStrings(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

function edgeKey(source: EntityId, target: EntityId, kind: GraphEdgeKind): string {
  return `${kind}\0${source}\0${target}`;
}

function parseIsoDateUtcMs(date: IsoDate): number | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!parts) {
    return null;
  }
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  return Date.UTC(year, month - 1, day);
}

function daysBetween(fromDate: IsoDate, toDate: IsoDate): number {
  const fromMs = parseIsoDateUtcMs(fromDate);
  const toMs = parseIsoDateUtcMs(toDate);
  if (fromMs === null || toMs === null) {
    return 0;
  }
  return Math.round((toMs - fromMs) / 86_400_000);
}

function getBlockableRecord(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  nodeId: EntityId,
): BlockableRecord | null {
  const gate = getOwn(graph.gates, nodeId);
  if (gate !== undefined) {
    const state = getOwn(derived.gates, nodeId);
    return state !== undefined ? { entityType: "gate", entity: gate, state } : null;
  }

  const deliverable = getOwn(graph.deliverables, nodeId);
  if (deliverable !== undefined) {
    const state = getOwn(derived.deliverables, nodeId);
    return state !== undefined ? { entityType: "deliverable", entity: deliverable, state } : null;
  }

  const task = getOwn(graph.tasks, nodeId);
  if (task !== undefined) {
    const state = getOwn(derived.tasks, nodeId);
    return state !== undefined ? { entityType: "task", entity: task, state } : null;
  }

  return null;
}

function buildBottleneckLookupContext(derived: DerivedGraphState): BottleneckLookupContext {
  const needsNextActionIds = new Set<EntityId>();
  for (const entry of derived.queues.needs_next_action) {
    needsNextActionIds.add(entry.entity_id);
  }

  const deferredConflictCountById = new Map<EntityId, number>();
  for (const entry of derived.queues.deferred) {
    if (entry.active_blocked_dependent_ids.length > 0) {
      deferredConflictCountById.set(entry.entity_id, entry.active_blocked_dependent_ids.length);
    }
  }

  return { needsNextActionIds, deferredConflictCountById };
}

function isBottleneckRecord(record: BlockableRecord, context: BottleneckLookupContext): boolean {
  const { state } = record;
  if (state.is_resolved) {
    return false;
  }

  const deferredConflictCount = context.deferredConflictCountById.get(record.entity.id) ?? 0;
  if (state.is_effectively_deferred) {
    return deferredConflictCount > 0;
  }

  if (state.is_blocked || state.blast_radius.total < 1) {
    return false;
  }

  const inNeedsNextAction = context.needsNextActionIds.has(record.entity.id);

  if (record.entityType === "task") {
    if (record.state.unresolved_child_count > 0 && !inNeedsNextAction) {
      return false;
    }
    return true;
  }

  if (record.entityType === "deliverable") {
    if (record.state.unresolved_fulfills_count > 0 && !inNeedsNextAction) {
      return false;
    }
    return true;
  }

  if (record.state.locked_sub_gate_count > 0) {
    return false;
  }
  return true;
}

function resolveOverdueDays(
  graph: CasaOpsGraph,
  record: BlockableRecord,
  today: IsoDate,
): number | null {
  if (record.entityType === "gate") {
    if (record.entity.follow_up_date !== null && record.entity.follow_up_date <= today) {
      return Math.max(0, daysBetween(record.entity.follow_up_date, today));
    }
    return null;
  }

  if (record.entityType === "task") {
    let maxDays: number | null = null;
    if (record.entity.follow_up_date !== null && record.entity.follow_up_date <= today) {
      maxDays = Math.max(0, daysBetween(record.entity.follow_up_date, today));
    }
    for (const pushedGateId of record.state.overdue_pushed_gate_ids) {
      const pushedGate = getOwn(graph.gates, pushedGateId);
      const days =
        pushedGate !== undefined && pushedGate.follow_up_date !== null
          ? Math.max(0, daysBetween(pushedGate.follow_up_date, today))
          : 0;
      maxDays = maxDays === null ? days : Math.max(maxDays, days);
    }
    return maxDays;
  }

  return null;
}

function isNeedsMyActionRecord(
  graph: CasaOpsGraph,
  record: BlockableRecord,
  today: IsoDate,
  context: BottleneckLookupContext,
): boolean {
  if (!isBottleneckRecord(record, context)) {
    return false;
  }

  const nodeId = record.entity.id;
  const deferredConflictCount = context.deferredConflictCountById.get(nodeId) ?? 0;
  if (record.state.is_effectively_deferred && deferredConflictCount > 0) {
    return true;
  }

  if (context.needsNextActionIds.has(nodeId)) {
    return true;
  }

  if (resolveOverdueDays(graph, record, today) !== null) {
    return true;
  }

  if (record.entityType === "gate") {
    if (record.state.is_ready_to_unlock) {
      return true;
    }
    return record.entity.ball_in_court === "me";
  }

  if (record.entityType === "deliverable") {
    return record.state.is_ready_to_complete;
  }

  if (record.state.is_ready_to_complete) {
    return true;
  }
  return record.entity.ball_in_court === "me";
}

function resolveWaitingContactLabel(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  record: BlockableRecord,
): string | null {
  const directContactIds = graph.edges.has_contact
    .filter((edge) => edge.entity_id === record.entity.id)
    .map((edge) => edge.contact_id)
    .sort(compareStrings);

  for (const contactId of directContactIds) {
    const contact = getOwn(graph.contacts, contactId);
    if (contact !== undefined) {
      return contact.name;
    }
  }

  if (record.entityType === "task") {
    const fallback = getOwn(derived.task_contact_fallbacks, record.entity.id);
    if (fallback !== undefined) {
      if (fallback.kind === "direct" || fallback.kind === "inherited_selected") {
        for (const contactId of fallback.contact_ids) {
          const contact = getOwn(graph.contacts, contactId);
          if (contact !== undefined) {
            return contact.name;
          }
        }
      } else if (fallback.kind === "inherited_single_candidate") {
        const contact = getOwn(graph.contacts, fallback.contact_id);
        if (contact !== undefined) {
          return contact.name;
        }
      } else if (fallback.kind === "multiple_candidates") {
        return `${fallback.candidate_count} candidates`;
      }
    }
  }

  return null;
}

function describeBottleneckStatus(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  record: BlockableRecord,
  today: IsoDate,
  context: BottleneckLookupContext,
): { readonly visualState: GraphNodeVisualState; readonly statusLabel: string } {
  const nodeId = record.entity.id;
  const deferredConflictCount = context.deferredConflictCountById.get(nodeId) ?? 0;

  if (record.state.is_effectively_deferred && deferredConflictCount > 0) {
    return {
      visualState: "deferred_conflict",
      statusLabel: `Paused · Blocking ${deferredConflictCount}`,
    };
  }

  if (record.entityType === "gate" && record.state.is_ready_to_unlock) {
    return { visualState: "ready", statusLabel: "Ready to unlock" };
  }

  if (record.entityType !== "gate" && record.state.is_ready_to_complete) {
    return { visualState: "ready", statusLabel: "Ready to complete" };
  }

  if (context.needsNextActionIds.has(nodeId)) {
    return { visualState: "actionable", statusLabel: "Needs step" };
  }

  const overdueDays = resolveOverdueDays(graph, record, today);
  const isExternalWaiting =
    (record.entityType === "gate" && record.entity.ball_in_court === "external") ||
    (record.entityType === "task" && record.entity.ball_in_court === "external");

  if (isExternalWaiting) {
    if (overdueDays !== null) {
      return {
        visualState: "waiting_external",
        statusLabel: overdueDays > 0 ? `Overdue ${overdueDays}d` : "Follow-up due today",
      };
    }

    const contactName = resolveWaitingContactLabel(graph, derived, record);
    return {
      visualState: "waiting_external",
      statusLabel: contactName !== null ? `Waiting on ${contactName}` : "Waiting on external",
    };
  }

  if (record.entityType === "gate" && record.entity.ball_in_court === "none") {
    if (overdueDays !== null) {
      return {
        visualState: "actionable",
        statusLabel: overdueDays > 0 ? `Overdue ${overdueDays}d` : "Follow-up due today",
      };
    }
    return { visualState: "actionable", statusLabel: "Passive Watch" };
  }

  if (overdueDays !== null) {
    return {
      visualState: "actionable",
      statusLabel: overdueDays > 0 ? `Overdue ${overdueDays}d` : "Follow-up due today",
    };
  }

  return { visualState: "actionable", statusLabel: "Actionable now" };
}

function compareBottleneckItems(a: BottleneckItem, b: BottleneckItem): number {
  const aDirectTier = a.isDeferredConflict || a.immediatelyUnblocksCount > 0 ? 0 : 1;
  const bDirectTier = b.isDeferredConflict || b.immediatelyUnblocksCount > 0 ? 0 : 1;
  if (aDirectTier !== bDirectTier) {
    return aDirectTier - bDirectTier;
  }

  if (a.immediatelyUnblocksCount !== b.immediatelyUnblocksCount) {
    return b.immediatelyUnblocksCount - a.immediatelyUnblocksCount;
  }

  if (a.totalBlastRadius !== b.totalBlastRadius) {
    return b.totalBlastRadius - a.totalBlastRadius;
  }

  const priorityDiff = PRIORITY_RANK[a.effectivePriority] - PRIORITY_RANK[b.effectivePriority];
  if (priorityDiff !== 0) {
    return priorityDiff;
  }

  const titleDiff = compareStrings(a.title.toLowerCase(), b.title.toLowerCase());
  if (titleDiff !== 0) {
    return titleDiff;
  }

  return compareStrings(a.id, b.id);
}

export function isBottleneckNode(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  nodeId: EntityId,
): boolean {
  const record = getBlockableRecord(graph, derived, nodeId);
  if (record === null) {
    return false;
  }
  return isBottleneckRecord(record, buildBottleneckLookupContext(derived));
}

export function isNeedsMyActionBottleneck(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  nodeId: EntityId,
  today: IsoDate,
): boolean {
  const record = getBlockableRecord(graph, derived, nodeId);
  if (record === null) {
    return false;
  }
  return isNeedsMyActionRecord(graph, record, today, buildBottleneckLookupContext(derived));
}

export function computeBottleneckIds(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): ReadonlySet<EntityId> {
  const context = buildBottleneckLookupContext(derived);
  const result = new Set<EntityId>();

  const collect = (ids: readonly EntityId[]): void => {
    for (const id of ids) {
      const record = getBlockableRecord(graph, derived, id);
      if (record !== null && isBottleneckRecord(record, context)) {
        result.add(id);
      }
    }
  };

  collect(Object.keys(graph.gates));
  collect(Object.keys(graph.deliverables));
  collect(Object.keys(graph.tasks));
  return result;
}

export function getTopBottlenecks(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  today: IsoDate,
  options?: { readonly limit?: number; readonly needsMyActionOnly?: boolean },
): readonly BottleneckItem[] {
  const context = buildBottleneckLookupContext(derived);
  const needsMyActionOnly = options?.needsMyActionOnly ?? false;
  const limit = options?.limit ?? DEFAULT_TOP_BOTTLENECKS_LIMIT;
  if (limit <= 0) {
    return [];
  }

  const items: BottleneckItem[] = [];
  const allIds = [
    ...Object.keys(graph.gates),
    ...Object.keys(graph.deliverables),
    ...Object.keys(graph.tasks),
  ];

  for (const id of allIds) {
    const record = getBlockableRecord(graph, derived, id);
    if (record === null || !isBottleneckRecord(record, context)) {
      continue;
    }

    const needsMyAction = isNeedsMyActionRecord(graph, record, today, context);
    if (needsMyActionOnly && !needsMyAction) {
      continue;
    }

    const deferredConflictCount = context.deferredConflictCountById.get(id) ?? 0;
    const isDeferredConflict = record.state.is_effectively_deferred && deferredConflictCount > 0;
    const immediatelyUnblocksCount = record.state.blast_radius.immediately_unblocks_ids.length;
    const totalBlastRadius = record.state.blast_radius.total;
    const { visualState, statusLabel } = describeBottleneckStatus(
      graph,
      derived,
      record,
      today,
      context,
    );

    items.push({
      id,
      entityType: record.entityType,
      title: record.entity.title,
      visualState,
      statusLabel,
      effectivePriority: record.state.effective_priority,
      isDeferredConflict,
      immediatelyUnblocksCount,
      totalBlastRadius,
      impactBadgeKind: immediatelyUnblocksCount > 0 ? "unlocks" : "helps_move",
      needsMyAction,
    });
  }

  items.sort(compareBottleneckItems);
  return Number.isFinite(limit) ? items.slice(0, limit) : items;
}

function appendToMapArray(map: Map<EntityId, EntityId[]>, key: EntityId, value: EntityId): void {
  const existing = map.get(key);
  if (existing !== undefined) {
    existing.push(value);
  } else {
    map.set(key, [value]);
  }
}

function buildGraphAdjacency(graph: CasaOpsGraph): GraphAdjacency {
  const dependsOnTargets = new Map<EntityId, EntityId[]>();
  const fulfillsTasks = new Map<EntityId, EntityId[]>();
  const fulfillsDeliverables = new Map<EntityId, EntityId[]>();
  const advancesTasks = new Map<EntityId, EntityId[]>();
  const advancesGates = new Map<EntityId, EntityId[]>();
  const taskChildren = new Map<EntityId, EntityId[]>();
  const gateChildren = new Map<EntityId, EntityId[]>();

  for (const edge of graph.edges.depends_on) {
    appendToMapArray(dependsOnTargets, edge.from_id, edge.to_id);
  }
  for (const edge of graph.edges.fulfills) {
    appendToMapArray(fulfillsTasks, edge.deliverable_id, edge.task_id);
    appendToMapArray(fulfillsDeliverables, edge.task_id, edge.deliverable_id);
  }
  for (const edge of graph.edges.advances) {
    appendToMapArray(advancesTasks, edge.gate_id, edge.task_id);
    appendToMapArray(advancesGates, edge.task_id, edge.gate_id);
  }
  for (const task of Object.values(graph.tasks)) {
    if (task.parent_id !== null) {
      appendToMapArray(taskChildren, task.parent_id, task.id);
    }
  }
  for (const gate of Object.values(graph.gates)) {
    if (gate.parent_id !== null) {
      appendToMapArray(gateChildren, gate.parent_id, gate.id);
    }
  }

  return {
    dependsOnTargets,
    fulfillsTasks,
    fulfillsDeliverables,
    advancesTasks,
    advancesGates,
    taskChildren,
    gateChildren,
  };
}

function resolveFocusTarget(
  graph: CasaOpsGraph,
  focusId: EntityId,
):
  | {
      readonly focusKind: "single";
      readonly focusEntityType: BlockableEntityType;
      readonly focusTitle: string;
    }
  | {
      readonly focusKind: "group";
      readonly focusEntityType: "space" | "bundle" | "contact";
      readonly focusTitle: string;
    }
  | null {
  const gate = getOwn(graph.gates, focusId);
  if (gate !== undefined) {
    return { focusKind: "single", focusEntityType: "gate", focusTitle: gate.title };
  }

  const deliverable = getOwn(graph.deliverables, focusId);
  if (deliverable !== undefined) {
    return { focusKind: "single", focusEntityType: "deliverable", focusTitle: deliverable.title };
  }

  const task = getOwn(graph.tasks, focusId);
  if (task !== undefined) {
    return { focusKind: "single", focusEntityType: "task", focusTitle: task.title };
  }

  const space = getOwn(graph.spaces, focusId);
  if (space !== undefined) {
    return { focusKind: "group", focusEntityType: "space", focusTitle: space.title };
  }

  const bundle = getOwn(graph.bundles, focusId);
  if (bundle !== undefined) {
    return { focusKind: "group", focusEntityType: "bundle", focusTitle: bundle.title };
  }

  const contact = getOwn(graph.contacts, focusId);
  if (contact !== undefined) {
    return { focusKind: "group", focusEntityType: "contact", focusTitle: contact.name };
  }

  return null;
}

function isBlockableId(graph: CasaOpsGraph, id: EntityId): boolean {
  return (
    Object.hasOwn(graph.gates, id) ||
    Object.hasOwn(graph.deliverables, id) ||
    Object.hasOwn(graph.tasks, id)
  );
}

function expandSpaceOrBundleMembers(
  graph: CasaOpsGraph,
  adjacency: GraphAdjacency,
  directMatches: ReadonlySet<EntityId>,
): Set<EntityId> {
  const matchedDeliverables = new Set<EntityId>();
  const matchedTasks = new Set<EntityId>();
  const members = new Set<EntityId>();

  for (const deliverable of Object.values(graph.deliverables)) {
    if (directMatches.has(deliverable.id)) {
      matchedDeliverables.add(deliverable.id);
      members.add(deliverable.id);
    }
  }

  for (const task of Object.values(graph.tasks)) {
    let matches = directMatches.has(task.id);

    if (!matches) {
      const visited = new Set<EntityId>([task.id]);
      let ancestorId: EntityId | null = task.parent_id;
      while (ancestorId !== null && !visited.has(ancestorId)) {
        visited.add(ancestorId);
        if (directMatches.has(ancestorId)) {
          matches = true;
          break;
        }
        const ancestor: Task | undefined = getOwn(graph.tasks, ancestorId);
        ancestorId = ancestor?.parent_id ?? null;
      }
    }

    if (!matches) {
      for (const deliverableId of adjacency.fulfillsDeliverables.get(task.id) ?? []) {
        const deliverable = getOwn(graph.deliverables, deliverableId);
        if (
          deliverable !== undefined &&
          deliverable.status !== "canceled" &&
          matchedDeliverables.has(deliverableId)
        ) {
          matches = true;
          break;
        }
      }
    }

    if (matches) {
      matchedTasks.add(task.id);
      members.add(task.id);
    }
  }

  for (const gate of Object.values(graph.gates)) {
    let matches = directMatches.has(gate.id);

    if (!matches) {
      for (const advTaskId of adjacency.advancesTasks.get(gate.id) ?? []) {
        if (matchedTasks.has(advTaskId)) {
          matches = true;
          break;
        }
      }
    }

    if (!matches) {
      for (const depEdge of graph.edges.depends_on) {
        if (
          depEdge.to_id === gate.id &&
          (matchedDeliverables.has(depEdge.from_id) || matchedTasks.has(depEdge.from_id))
        ) {
          matches = true;
          break;
        }
      }
    }

    if (matches) {
      members.add(gate.id);
    }
  }

  return members;
}

function resolveDefaultGroupMemberIds(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  adjacency: GraphAdjacency,
  groupType: "space" | "bundle" | "contact",
  groupId: EntityId,
): Set<EntityId> {
  if (groupType === "space") {
    const spaceIds = new Set<EntityId>([groupId]);
    let added = true;
    while (added) {
      added = false;
      for (const space of Object.values(graph.spaces)) {
        if (space.parent_id !== null && spaceIds.has(space.parent_id) && !spaceIds.has(space.id)) {
          spaceIds.add(space.id);
          added = true;
        }
      }
    }
    const directMatches = new Set<EntityId>();
    for (const edge of graph.edges.in_space) {
      if (spaceIds.has(edge.space_id) && isBlockableId(graph, edge.entity_id)) {
        directMatches.add(edge.entity_id);
      }
    }
    return expandSpaceOrBundleMembers(graph, adjacency, directMatches);
  }

  if (groupType === "bundle") {
    const directMatches = new Set<EntityId>();
    for (const edge of graph.edges.in_bundle) {
      if (edge.bundle_id === groupId && isBlockableId(graph, edge.entity_id)) {
        directMatches.add(edge.entity_id);
      }
    }
    return expandSpaceOrBundleMembers(graph, adjacency, directMatches);
  }

  const members = new Set<EntityId>();
  const directGateContactIds = new Set<EntityId>();
  const matchedBundleIds = new Set<EntityId>();

  for (const edge of graph.edges.has_contact) {
    if (edge.contact_id !== groupId || edge.role === "rejected") {
      continue;
    }
    if (Object.hasOwn(graph.gates, edge.entity_id)) {
      directGateContactIds.add(edge.entity_id);
    } else if (Object.hasOwn(graph.deliverables, edge.entity_id)) {
      members.add(edge.entity_id);
    } else if (Object.hasOwn(graph.tasks, edge.entity_id)) {
      members.add(edge.entity_id);
    } else if (Object.hasOwn(graph.bundles, edge.entity_id)) {
      matchedBundleIds.add(edge.entity_id);
    }
  }

  // Gate matches via direct HAS_CONTACT or any Gate ancestor's HAS_CONTACT (visited-guarded)
  for (const gate of Object.values(graph.gates)) {
    const visited = new Set<EntityId>();
    let cursorId: EntityId | null = gate.id;
    while (cursorId !== null && !visited.has(cursorId)) {
      visited.add(cursorId);
      if (directGateContactIds.has(cursorId)) {
        members.add(gate.id);
        break;
      }
      const cursorGate: Gate | undefined = getOwn(graph.gates, cursorId);
      cursorId = cursorGate?.parent_id ?? null;
    }
  }

  // Deliverable matches via non-rejected Bundle contacts
  if (matchedBundleIds.size > 0) {
    for (const edge of graph.edges.in_bundle) {
      if (
        matchedBundleIds.has(edge.bundle_id) &&
        Object.hasOwn(graph.deliverables, edge.entity_id)
      ) {
        members.add(edge.entity_id);
      }
    }
  }

  // Task matches via derived.task_contact_fallbacks (never rejected)
  for (const [taskId, fallback] of Object.entries(derived.task_contact_fallbacks)) {
    if (!Object.hasOwn(graph.tasks, taskId)) {
      continue;
    }
    if (
      (fallback.kind === "direct" ||
        fallback.kind === "inherited_selected" ||
        fallback.kind === "multiple_candidates") &&
      fallback.contact_ids.includes(groupId)
    ) {
      members.add(taskId);
    } else if (fallback.kind === "inherited_single_candidate" && fallback.contact_id === groupId) {
      members.add(taskId);
    }
  }
  return members;
}

export function computeFocusHighlight(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  focusId: EntityId | null,
  projection: GraphProjectionResult,
  options?: {
    readonly showResolved?: boolean;
    readonly groupMemberIds?: ReadonlySet<EntityId>;
  },
): FocusHighlight | null {
  if (focusId === null) {
    return null;
  }

  const target = resolveFocusTarget(graph, focusId);
  if (target === null) {
    return null;
  }

  const showResolved = options?.showResolved ?? false;
  const adjacency = buildGraphAdjacency(graph);

  const memberSet = new Set<EntityId>();
  if (target.focusKind === "single") {
    memberSet.add(focusId);
  } else if (options?.groupMemberIds !== undefined) {
    for (const id of options.groupMemberIds) {
      if (isBlockableId(graph, id) && projection.nodesById.has(id)) {
        memberSet.add(id);
      }
    }
  } else {
    for (const id of resolveDefaultGroupMemberIds(
      graph,
      derived,
      adjacency,
      target.focusEntityType,
      focusId,
    )) {
      if (projection.nodesById.has(id)) {
        memberSet.add(id);
      }
    }
  }

  const memberIds = [...memberSet].sort(compareStrings);
  const upstreamRootSet = new Set<EntityId>();
  const inheritedBlockSourceSet = new Set<EntityId>();
  const upstreamChainSet = new Set<EntityId>();
  const executionContextSet = new Set<EntityId>();
  const downstreamImmediateSet = new Set<EntityId>();
  const downstreamPartialSet = new Set<EntityId>();

  const upstreamEdgeKeys = new Set<string>();
  const executionContextEdgeKeys = new Set<string>();

  for (const seedId of memberIds) {
    const seedRecord = getBlockableRecord(graph, derived, seedId);
    if (seedRecord === null) {
      continue;
    }

    // Seed domain root blockers verbatim (excluding focused seeds)
    for (const rootBlocker of seedRecord.state.root_blockers) {
      if (!memberSet.has(rootBlocker.node_id)) {
        upstreamRootSet.add(rootBlocker.node_id);
      }
    }

    // Upstream BFS backwards from seedId, mirroring src/domain/derive/core.ts computeRootBlockers
    const visited = new Set<EntityId>([seedId]);
    const queue: EntityId[] = [seedId];

    for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
      const currentRecord = getBlockableRecord(graph, derived, current);
      if (currentRecord === null) {
        continue;
      }

      if (current !== seedId && !memberSet.has(current)) {
        upstreamChainSet.add(current);
      }

      const enqueueUpstream = (nextId: EntityId): void => {
        if (!visited.has(nextId)) {
          visited.add(nextId);
          queue.push(nextId);
        }
      };

      // 1. Follow incoming DEPENDS_ON targets
      for (const depTargetId of adjacency.dependsOnTargets.get(current) ?? []) {
        const depRecord = getBlockableRecord(graph, derived, depTargetId);
        if (depRecord === null) {
          continue;
        }
        if (!showResolved && depRecord.state.is_resolved) {
          continue;
        }
        upstreamEdgeKeys.add(edgeKey(depTargetId, current, "depends_on"));
        enqueueUpstream(depTargetId);
      }

      // 2. Follow inherited blocking reasons (FULFILLS deliverable / ancestor Task)
      for (const reason of currentRecord.state.blocking_reasons) {
        if (reason.kind === "inherited_from_deliverable") {
          upstreamEdgeKeys.add(edgeKey(current, reason.deliverable_id, "fulfills"));
          if (!memberSet.has(reason.deliverable_id)) {
            inheritedBlockSourceSet.add(reason.deliverable_id);
          }
          enqueueUpstream(reason.deliverable_id);
        } else if (reason.kind === "inherited_from_parent_task") {
          const walked = new Set<EntityId>([current]);
          let cursor: EntityId | null = current;
          while (cursor !== null && cursor !== reason.ancestor_id) {
            const task: Task | undefined = getOwn(graph.tasks, cursor);
            const parentId: EntityId | null = task?.parent_id ?? null;
            if (parentId === null || walked.has(parentId)) {
              break;
            }
            walked.add(parentId);
            upstreamEdgeKeys.add(edgeKey(cursor, parentId, "parent_of"));
            if (!memberSet.has(parentId)) {
              inheritedBlockSourceSet.add(parentId);
            }
            enqueueUpstream(parentId);
            cursor = parentId;
          }
          if (!memberSet.has(reason.ancestor_id)) {
            inheritedBlockSourceSet.add(reason.ancestor_id);
          }
          enqueueUpstream(reason.ancestor_id);
        }
      }

      // 3. Unblocked upstream rollup recursion (matching core.ts computeRootBlockers)
      if (
        current !== seedId &&
        !currentRecord.state.is_resolved &&
        !currentRecord.state.is_effectively_deferred &&
        !currentRecord.state.is_blocked
      ) {
        if (currentRecord.entityType === "deliverable") {
          for (const taskId of adjacency.fulfillsTasks.get(current) ?? []) {
            const taskRecord = getBlockableRecord(graph, derived, taskId);
            if (taskRecord !== null && !taskRecord.state.is_resolved) {
              upstreamEdgeKeys.add(edgeKey(taskId, current, "fulfills"));
              enqueueUpstream(taskId);
            }
          }
        } else if (currentRecord.entityType === "task") {
          for (const childId of adjacency.taskChildren.get(current) ?? []) {
            const childRecord = getBlockableRecord(graph, derived, childId);
            if (childRecord !== null && !childRecord.state.is_resolved) {
              upstreamEdgeKeys.add(edgeKey(childId, current, "parent_of"));
              enqueueUpstream(childId);
            }
          }
        } else {
          for (const childId of adjacency.gateChildren.get(current) ?? []) {
            const childRecord = getBlockableRecord(graph, derived, childId);
            if (childRecord !== null && !childRecord.state.is_resolved) {
              upstreamEdgeKeys.add(edgeKey(childId, current, "parent_of"));
              enqueueUpstream(childId);
            }
          }
        }
      }
    }

    // 4. 1-hop Execution / Containment Context
    const addContext = (
      partnerId: EntityId,
      source: EntityId,
      targetId: EntityId,
      kind: GraphEdgeKind,
    ): void => {
      if (!memberSet.has(partnerId)) {
        executionContextSet.add(partnerId);
      }
      executionContextEdgeKeys.add(edgeKey(source, targetId, kind));
    };

    if (seedRecord.entityType === "deliverable") {
      for (const taskId of adjacency.fulfillsTasks.get(seedId) ?? []) {
        addContext(taskId, taskId, seedId, "fulfills");
      }
    } else if (seedRecord.entityType === "gate") {
      for (const taskId of adjacency.advancesTasks.get(seedId) ?? []) {
        addContext(taskId, taskId, seedId, "advances");
      }
      for (const childId of adjacency.gateChildren.get(seedId) ?? []) {
        addContext(childId, childId, seedId, "parent_of");
      }
      if (seedRecord.entity.parent_id !== null) {
        addContext(seedRecord.entity.parent_id, seedId, seedRecord.entity.parent_id, "parent_of");
      }
    } else {
      for (const childId of adjacency.taskChildren.get(seedId) ?? []) {
        addContext(childId, childId, seedId, "parent_of");
      }
      if (seedRecord.entity.parent_id !== null) {
        addContext(seedRecord.entity.parent_id, seedId, seedRecord.entity.parent_id, "parent_of");
      }
      for (const deliverableId of adjacency.fulfillsDeliverables.get(seedId) ?? []) {
        addContext(deliverableId, seedId, deliverableId, "fulfills");
      }
      for (const gateId of adjacency.advancesGates.get(seedId) ?? []) {
        addContext(gateId, seedId, gateId, "advances");
      }
    }

    // 5. Downstream Blast Radius verbatim from src/domain/
    for (const id of seedRecord.state.blast_radius.immediately_unblocks_ids) {
      if (!memberSet.has(id)) {
        downstreamImmediateSet.add(id);
      }
    }
    for (const id of seedRecord.state.blast_radius.downstream_ids) {
      if (!memberSet.has(id)) {
        downstreamPartialSet.add(id);
      }
    }
    if (showResolved) {
      const lineageResult = getNodeLineage(graph, derived, seedId, { include_resolved: true });
      if (lineageResult.ok) {
        for (const id of lineageResult.value.downstream_transitive_dependent_ids) {
          if (!memberSet.has(id)) {
            downstreamPartialSet.add(id);
          }
        }
      }
    }
  }

  for (const id of downstreamImmediateSet) {
    downstreamPartialSet.delete(id);
  }

  const downstreamAllSet = new Set<EntityId>([...downstreamImmediateSet, ...downstreamPartialSet]);

  const nodeRoles = new Map<EntityId, FocusNodeRole>();
  for (const node of projection.nodes) {
    const id = node.id;
    let role: FocusNodeRole = "dimmed";
    if (memberSet.has(id)) {
      role = "focused";
    } else if (upstreamRootSet.has(id)) {
      role = "upstream_root";
    } else if (inheritedBlockSourceSet.has(id)) {
      role = "inherited_block_source";
    } else if (upstreamChainSet.has(id)) {
      role = "upstream_chain";
    } else if (downstreamImmediateSet.has(id)) {
      role = "downstream_immediate";
    } else if (downstreamPartialSet.has(id)) {
      role = "downstream_partial";
    } else if (executionContextSet.has(id)) {
      role = "execution_context";
    }
    nodeRoles.set(id, role);
  }

  const highlightedEdgeIds = new Set<string>();
  for (const edge of projection.edges) {
    const sourceRole = nodeRoles.get(edge.source);
    const targetRole = nodeRoles.get(edge.target);
    if (
      sourceRole === undefined ||
      targetRole === undefined ||
      sourceRole === "dimmed" ||
      targetRole === "dimmed"
    ) {
      continue;
    }

    const key = edgeKey(edge.source, edge.target, edge.kind);
    const isUpstream = upstreamEdgeKeys.has(key);
    const isExecutionContext = executionContextEdgeKeys.has(key);
    const isInternalMemberEdge = memberSet.has(edge.source) && memberSet.has(edge.target);
    const isDownstreamEdge =
      (memberSet.has(edge.source) || downstreamAllSet.has(edge.source)) &&
      downstreamAllSet.has(edge.target);

    if (isUpstream || isExecutionContext || isInternalMemberEdge || isDownstreamEdge) {
      highlightedEdgeIds.add(edge.id);
    }
  }

  const upstreamRootIds = [...upstreamRootSet].sort(compareStrings);
  const downstreamImmediateIds = [...downstreamImmediateSet].sort(compareStrings);
  const downstreamPartialIds = [...downstreamPartialSet].sort(compareStrings);

  return {
    focusId,
    focusKind: target.focusKind,
    focusEntityType: target.focusEntityType,
    focusTitle: target.focusTitle,
    nodeRoles,
    highlightedEdgeIds,
    memberIds,
    upstreamRootIds,
    downstreamImmediateIds,
    downstreamPartialIds,
    externalBlockerCount: upstreamRootIds.length,
    externalDownstreamCount: downstreamImmediateIds.length + downstreamPartialIds.length,
  };
}

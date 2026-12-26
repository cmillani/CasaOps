import {
  type BlockableEntityType,
  type CasaOpsGraph,
  compareIds,
  compareStringsDeterministic,
  type DerivedBlockableBase,
  type DerivedGraphState,
  type EntityId,
  type ExecutionType,
  getNodeLineage,
  getOwnRecordValue,
  type IsoDate,
  type Priority,
  type Space,
} from "../../domain";
import {
  countActiveGraphScopeFilters,
  expandSpaceIds,
  getDeferredConflictCount,
  getDerivedBlockable,
  matchesBundleSet,
  matchesContactSet,
  matchesSpaceSet,
  resolveGateChainIds,
  resolveGroupInfo,
  resolveGroupMemberIds,
} from "./filters";
import type {
  GraphEdgeKind,
  GraphEdgeViewModel,
  GraphFilterState,
  GraphImpactBadgeKind,
  GraphNodeViewModel,
  GraphNodeVisualState,
  GraphProjectionResult,
  GraphScopeRole,
  InheritedBlockSourceInfo,
  WidenedGroupNotice,
} from "./types";

export interface ClassifiedNodeState {
  readonly visualState: GraphNodeVisualState;
  readonly statusLabel: string;
  readonly statusDetail: string | null;
  readonly isOverdue: boolean;
  readonly overdueDays: number | null;
  readonly waitDateLabel: string | null;
  readonly deferredConflictCount: number;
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

const MAX_CONTACT_NAME_LENGTH = 22;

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
  const monthIndex = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const monthName = MONTH_ABBR[monthIndex];
  if (monthName === undefined || !Number.isInteger(day)) {
    return isoDate;
  }
  return `${monthName} ${day}`;
}

function computeOverdueDays(followUpDate: IsoDate, today: IsoDate): number {
  const fromMs = parseIsoDateUtcMs(followUpDate);
  const toMs = parseIsoDateUtcMs(today);
  if (fromMs === null || toMs === null) {
    return 0;
  }
  return Math.max(0, Math.round((toMs - fromMs) / 86_400_000));
}

function truncateContactName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length <= MAX_CONTACT_NAME_LENGTH) {
    return trimmed;
  }
  return `${trimmed.slice(0, MAX_CONTACT_NAME_LENGTH - 1).trimEnd()}…`;
}

function formatWaitingContactLabel(contactIds: readonly EntityId[], graph: CasaOpsGraph): string {
  const names: string[] = [];
  const seen = new Set<EntityId>();
  for (const contactId of contactIds) {
    if (seen.has(contactId)) {
      continue;
    }
    seen.add(contactId);
    const contact = getOwnRecordValue(graph.contacts, contactId);
    if (contact !== undefined && contact.name.trim() !== "") {
      names.push(contact.name.trim());
    }
  }
  if (names.length === 0) {
    return "Waiting on external";
  }
  const primary = truncateContactName(names[0] ?? "");
  return names.length > 1 ? `Waiting on ${primary} +${names.length - 1}` : `Waiting on ${primary}`;
}

function resolveGateWaitingContactIds(gateId: EntityId, graph: CasaOpsGraph): readonly EntityId[] {
  const visited = new Set<EntityId>();
  let currentId: EntityId | null = gateId;
  while (currentId !== null && !visited.has(currentId)) {
    visited.add(currentId);
    const checkId: EntityId = currentId;
    const directIds = graph.edges.has_contact
      .filter((edge) => edge.entity_id === checkId && edge.role !== "rejected")
      .map((edge) => edge.contact_id)
      .sort(compareIds);
    if (directIds.length > 0) {
      return directIds;
    }
    currentId = getOwnRecordValue(graph.gates, checkId)?.parent_id ?? null;
  }
  return [];
}

function resolveTaskWaitingLabel(
  taskId: EntityId,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): string {
  const fallback = getOwnRecordValue(derived.task_contact_fallbacks, taskId);
  if (fallback === undefined || fallback.kind === "none") {
    return "Waiting on external";
  }
  if (fallback.kind === "inherited_single_candidate") {
    return formatWaitingContactLabel([fallback.contact_id], graph);
  }
  if (fallback.kind === "multiple_candidates") {
    return fallback.candidate_count > 1
      ? `Waiting on ${fallback.candidate_count} contacts`
      : formatWaitingContactLabel(fallback.contact_ids, graph);
  }
  return formatWaitingContactLabel(fallback.contact_ids, graph);
}

function getBlockableTitle(graph: CasaOpsGraph, entityId: EntityId): string | null {
  return (
    getOwnRecordValue(graph.gates, entityId)?.title ??
    getOwnRecordValue(graph.deliverables, entityId)?.title ??
    getOwnRecordValue(graph.tasks, entityId)?.title ??
    null
  );
}

function resolveInheritedBlockSource(
  graph: CasaOpsGraph,
  derivedNode: DerivedBlockableBase,
): InheritedBlockSourceInfo | null {
  for (const reason of derivedNode.blocking_reasons) {
    if (reason.kind === "inherited_from_deliverable") {
      const deliverable = getOwnRecordValue(graph.deliverables, reason.deliverable_id);
      if (deliverable !== undefined) {
        return { id: deliverable.id, title: deliverable.title, kind: "deliverable" };
      }
    }
    if (reason.kind === "inherited_from_parent_task") {
      const ancestor = getOwnRecordValue(graph.tasks, reason.ancestor_id);
      if (ancestor !== undefined) {
        return { id: ancestor.id, title: ancestor.title, kind: "task" };
      }
    }
  }
  return null;
}

function resolveWaitDateLabel(
  graph: CasaOpsGraph,
  gateId: EntityId,
  derivedNode: DerivedBlockableBase,
): string | null {
  for (const reason of derivedNode.blocking_reasons) {
    if (reason.kind === "unlock_date") {
      return `Wait date · ${formatShortDate(reason.unlock_date)}`;
    }
  }
  const gate = getOwnRecordValue(graph.gates, gateId);
  if (gate !== undefined && gate.unlock_date !== null && derivedNode.is_date_only_wait) {
    return `Wait date · ${formatShortDate(gate.unlock_date)}`;
  }
  return null;
}

function computeTaskOverdueInfo(
  taskId: EntityId,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  today: IsoDate,
): { readonly isOverdue: boolean; readonly overdueDays: number | null } {
  const task = getOwnRecordValue(graph.tasks, taskId);
  const derivedTask = getOwnRecordValue(derived.tasks, taskId);
  if (task === undefined || derivedTask === undefined) {
    return { isOverdue: false, overdueDays: null };
  }

  let isOverdue = false;
  let maxDays = 0;

  if (task.follow_up_date !== null && task.follow_up_date <= today) {
    isOverdue = true;
    maxDays = Math.max(maxDays, computeOverdueDays(task.follow_up_date, today));
  }

  if (derivedTask.overdue_pushed_gate_ids.length > 0) {
    isOverdue = true;
    for (const pushedGateId of derivedTask.overdue_pushed_gate_ids) {
      const pushedGate = getOwnRecordValue(graph.gates, pushedGateId);
      if (
        pushedGate !== undefined &&
        pushedGate.follow_up_date !== null &&
        pushedGate.follow_up_date <= today
      ) {
        maxDays = Math.max(maxDays, computeOverdueDays(pushedGate.follow_up_date, today));
      }
    }
  }

  return isOverdue
    ? { isOverdue: true, overdueDays: maxDays }
    : { isOverdue: false, overdueDays: null };
}

function computeGateOverdueInfo(
  gateId: EntityId,
  graph: CasaOpsGraph,
  today: IsoDate,
): { readonly isOverdue: boolean; readonly overdueDays: number | null } {
  const gate = getOwnRecordValue(graph.gates, gateId);
  if (gate === undefined || gate.follow_up_date === null || gate.follow_up_date > today) {
    return { isOverdue: false, overdueDays: null };
  }
  return {
    isOverdue: true,
    overdueDays: computeOverdueDays(gate.follow_up_date, today),
  };
}

function formatOverdueDetail(overdueDays: number | null): string | null {
  if (overdueDays === null) {
    return null;
  }
  return overdueDays === 0 ? "Overdue today" : `Overdue ${overdueDays}d`;
}

export function classifyGraphNodeVisualState(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  nodeId: EntityId,
  today: IsoDate,
  options?: { readonly pinnedCompletedId?: EntityId | null },
): ClassifiedNodeState {
  const gate = getOwnRecordValue(graph.gates, nodeId);
  const deliverable = getOwnRecordValue(graph.deliverables, nodeId);
  const task = getOwnRecordValue(graph.tasks, nodeId);

  const entityType: BlockableEntityType | null =
    gate !== undefined
      ? "gate"
      : deliverable !== undefined
        ? "deliverable"
        : task !== undefined
          ? "task"
          : null;

  const derivedGate = gate !== undefined ? getOwnRecordValue(derived.gates, nodeId) : undefined;
  const derivedDeliverable =
    deliverable !== undefined ? getOwnRecordValue(derived.deliverables, nodeId) : undefined;
  const derivedTask = task !== undefined ? getOwnRecordValue(derived.tasks, nodeId) : undefined;
  const derivedNode: DerivedBlockableBase | undefined =
    derivedGate ?? derivedDeliverable ?? derivedTask;

  if (entityType === null || derivedNode === undefined) {
    return {
      visualState: "actionable",
      statusLabel: "Actionable now",
      statusDetail: null,
      isOverdue: false,
      overdueDays: null,
      waitDateLabel: null,
      deferredConflictCount: 0,
    };
  }

  // Priority 1: resolved
  if (derivedNode.is_resolved) {
    const statusLabel =
      entityType === "gate"
        ? "Unlocked"
        : (deliverable?.status ?? task?.status) === "canceled"
          ? "Canceled"
          : "Done";
    return {
      visualState: "resolved",
      statusLabel,
      statusDetail: options?.pinnedCompletedId === nodeId ? "Pinned" : null,
      isOverdue: false,
      overdueDays: null,
      waitDateLabel: null,
      deferredConflictCount: 0,
    };
  }

  // Priority 2 & 3: deferred_conflict / deferred
  if (derivedNode.is_effectively_deferred) {
    const deferredConflictCount = getDeferredConflictCount(nodeId, derived);
    if (deferredConflictCount > 0) {
      return {
        visualState: "deferred_conflict",
        statusLabel: `Paused · Blocking ${deferredConflictCount}`,
        statusDetail: null,
        isOverdue: false,
        overdueDays: null,
        waitDateLabel: null,
        deferredConflictCount,
      };
    }
    return {
      visualState: "deferred",
      statusLabel: "Paused",
      statusDetail: null,
      isOverdue: false,
      overdueDays: null,
      waitDateLabel: null,
      deferredConflictCount: 0,
    };
  }

  // Priority 4: ready
  const isReady =
    derivedGate?.is_ready_to_unlock === true ||
    derivedDeliverable?.is_ready_to_complete === true ||
    derivedTask?.is_ready_to_complete === true;
  if (isReady) {
    return {
      visualState: "ready",
      statusLabel: "Ready",
      statusDetail: entityType === "gate" ? "Ready to unlock" : "Ready to complete",
      isOverdue: false,
      overdueDays: null,
      waitDateLabel: null,
      deferredConflictCount: 0,
    };
  }

  const waitDateLabel =
    entityType === "gate" ? resolveWaitDateLabel(graph, nodeId, derivedNode) : null;

  // Priority 5: upcoming_date (date-only wait Gate)
  if (entityType === "gate" && derivedNode.is_blocked && derivedNode.is_date_only_wait) {
    return {
      visualState: "upcoming_date",
      statusLabel: waitDateLabel ?? "Wait date",
      statusDetail: null,
      isOverdue: false,
      overdueDays: null,
      waitDateLabel,
      deferredConflictCount: 0,
    };
  }

  // Priority 6: blocked
  if (derivedNode.is_blocked) {
    const inheritedSource = resolveInheritedBlockSource(graph, derivedNode);
    const statusDetail =
      waitDateLabel !== null
        ? waitDateLabel
        : inheritedSource !== null
          ? `Blocked via ${inheritedSource.title}`
          : null;
    return {
      visualState: "blocked",
      statusLabel: "Blocked",
      statusDetail,
      isOverdue: false,
      overdueDays: null,
      waitDateLabel,
      deferredConflictCount: 0,
    };
  }

  // Priority 7a: waiting_external (strictly leaf non-rollup Task or Gate with ball_in_court === "external")
  if (
    entityType === "task" &&
    task !== undefined &&
    derivedTask !== undefined &&
    derivedTask.unresolved_child_count === 0 &&
    task.ball_in_court === "external"
  ) {
    const overdue = computeTaskOverdueInfo(nodeId, graph, derived, today);
    return {
      visualState: "waiting_external",
      statusLabel: resolveTaskWaitingLabel(nodeId, graph, derived),
      statusDetail: overdue.isOverdue ? formatOverdueDetail(overdue.overdueDays) : null,
      isOverdue: overdue.isOverdue,
      overdueDays: overdue.overdueDays,
      waitDateLabel: null,
      deferredConflictCount: 0,
    };
  }

  if (
    entityType === "gate" &&
    gate !== undefined &&
    derivedGate !== undefined &&
    derivedGate.locked_sub_gate_count === 0 &&
    gate.ball_in_court === "external"
  ) {
    const overdue = computeGateOverdueInfo(nodeId, graph, today);
    const contactIds = resolveGateWaitingContactIds(nodeId, graph);
    return {
      visualState: "waiting_external",
      statusLabel: formatWaitingContactLabel(contactIds, graph),
      statusDetail: overdue.isOverdue ? formatOverdueDetail(overdue.overdueDays) : null,
      isOverdue: overdue.isOverdue,
      overdueDays: overdue.overdueDays,
      waitDateLabel: null,
      deferredConflictCount: 0,
    };
  }

  // Priority 7b: actionable
  const isNeedsNextAction = derived.queues.needs_next_action.some(
    (entry) => entry.entity_id === nodeId,
  );
  if (isNeedsNextAction) {
    return {
      visualState: "actionable",
      statusLabel: "Needs step",
      statusDetail: null,
      isOverdue: false,
      overdueDays: null,
      waitDateLabel: null,
      deferredConflictCount: 0,
    };
  }

  if (entityType === "gate" && gate !== undefined && derivedGate !== undefined) {
    if (derivedGate.locked_sub_gate_count > 0) {
      return {
        visualState: "actionable",
        statusLabel: "In progress",
        statusDetail: null,
        isOverdue: false,
        overdueDays: null,
        waitDateLabel: null,
        deferredConflictCount: 0,
      };
    }

    const isPassiveWatch =
      derived.queues.passive_watch.includes(nodeId) || gate.ball_in_court === "none";
    const overdue = computeGateOverdueInfo(nodeId, graph, today);
    return {
      visualState: "actionable",
      statusLabel: isPassiveWatch ? "Passive Watch" : "Actionable now",
      statusDetail: overdue.isOverdue ? formatOverdueDetail(overdue.overdueDays) : null,
      isOverdue: overdue.isOverdue,
      overdueDays: overdue.overdueDays,
      waitDateLabel: null,
      deferredConflictCount: 0,
    };
  }

  if (entityType === "deliverable") {
    return {
      visualState: "actionable",
      statusLabel: "In progress",
      statusDetail: null,
      isOverdue: false,
      overdueDays: null,
      waitDateLabel: null,
      deferredConflictCount: 0,
    };
  }

  // Task (active rollup container or leaf ball_in_court === "me")
  if (derivedTask !== undefined && derivedTask.unresolved_child_count > 0) {
    return {
      visualState: "actionable",
      statusLabel: "In progress",
      statusDetail: null,
      isOverdue: false,
      overdueDays: null,
      waitDateLabel: null,
      deferredConflictCount: 0,
    };
  }

  const overdue = computeTaskOverdueInfo(nodeId, graph, derived, today);
  return {
    visualState: "actionable",
    statusLabel: "Actionable now",
    statusDetail: overdue.isOverdue ? formatOverdueDetail(overdue.overdueDays) : null,
    isOverdue: overdue.isOverdue,
    overdueDays: overdue.overdueDays,
    waitDateLabel: null,
    deferredConflictCount: 0,
  };
}

interface RawPlottedEdge {
  readonly id: string;
  readonly source: EntityId;
  readonly target: EntityId;
  readonly kind: GraphEdgeKind;
}

function collectRawPlottedEdges(
  graph: CasaOpsGraph,
  allBlockableSet: ReadonlySet<EntityId>,
): readonly RawPlottedEdge[] {
  const edges: RawPlottedEdge[] = [];
  const seenIds = new Set<string>();

  const pushEdge = (kind: GraphEdgeKind, source: EntityId, target: EntityId) => {
    if (!allBlockableSet.has(source) || !allBlockableSet.has(target)) {
      return;
    }
    const id = `${kind}:${source}->${target}`;
    if (seenIds.has(id)) {
      return;
    }
    seenIds.add(id);
    edges.push({ id, source, target, kind });
  };

  for (const dep of graph.edges.depends_on) {
    pushEdge("depends_on", dep.to_id, dep.from_id);
  }
  for (const ful of graph.edges.fulfills) {
    pushEdge("fulfills", ful.task_id, ful.deliverable_id);
  }
  for (const adv of graph.edges.advances) {
    pushEdge("advances", adv.task_id, adv.gate_id);
  }
  for (const task of Object.values(graph.tasks)) {
    if (task.parent_id !== null) {
      pushEdge("parent_of", task.id, task.parent_id);
    }
  }
  for (const gate of Object.values(graph.gates)) {
    if (gate.parent_id !== null) {
      pushEdge("parent_of", gate.id, gate.parent_id);
    }
  }

  edges.sort((a, b) => compareStringsDeterministic(a.id, b.id));
  return edges;
}

function formatExecutionLabel(
  entityType: BlockableEntityType,
  executionType: ExecutionType | null,
): string {
  if (entityType === "gate") {
    return "Gate";
  }
  if (entityType === "deliverable") {
    return "Deliverable";
  }
  switch (executionType) {
    case "diy":
      return "DIY";
    case "outreach":
      return "Outreach";
    case "purchase":
      return "Purchase";
    case "vendor":
      return "Vendor";
    case "coordination":
      return "Coordination";
    case "discovery":
      return "Discovery";
    case null:
      return "TBD";
  }
}

function compareSpaces(a: Space, b: Space): number {
  const titleCmp = compareStringsDeterministic(a.title, b.title);
  return titleCmp !== 0 ? titleCmp : compareIds(a.id, b.id);
}

function resolveNodeSpaces(
  entityId: EntityId,
  entityType: BlockableEntityType,
  graph: CasaOpsGraph,
): { readonly spaceIds: readonly EntityId[]; readonly primarySpaceLabel: string } {
  if (entityType === "gate") {
    return { spaceIds: [], primarySpaceLabel: "Any room" };
  }

  const collectDirectSpaceIds = (targetId: EntityId): EntityId[] => {
    const ids: EntityId[] = [];
    for (const edge of graph.edges.in_space) {
      if (
        edge.entity_id === targetId &&
        getOwnRecordValue(graph.spaces, edge.space_id) !== undefined
      ) {
        ids.push(edge.space_id);
      }
    }
    return ids;
  };

  let rawIds = collectDirectSpaceIds(entityId);

  if (rawIds.length === 0 && entityType === "task") {
    const task = getOwnRecordValue(graph.tasks, entityId);
    const seen = new Set<EntityId>([entityId]);
    let parentId = task?.parent_id ?? null;
    while (parentId !== null && !seen.has(parentId)) {
      seen.add(parentId);
      const ancestorSpaces = collectDirectSpaceIds(parentId);
      if (ancestorSpaces.length > 0) {
        rawIds = ancestorSpaces;
        break;
      }
      parentId = getOwnRecordValue(graph.tasks, parentId)?.parent_id ?? null;
    }

    if (rawIds.length === 0) {
      const fulfilledSpaces: EntityId[] = [];
      for (const edge of graph.edges.fulfills) {
        if (edge.task_id !== entityId) {
          continue;
        }
        const deliv = getOwnRecordValue(graph.deliverables, edge.deliverable_id);
        if (deliv !== undefined && deliv.status !== "canceled") {
          fulfilledSpaces.push(...collectDirectSpaceIds(deliv.id));
        }
      }
      rawIds = fulfilledSpaces;
    }
  }

  const uniqueSpaces: Space[] = [];
  const seenSpaceIds = new Set<EntityId>();
  for (const spaceId of rawIds) {
    if (seenSpaceIds.has(spaceId)) {
      continue;
    }
    seenSpaceIds.add(spaceId);
    const space = getOwnRecordValue(graph.spaces, spaceId);
    if (space !== undefined) {
      uniqueSpaces.push(space);
    }
  }

  uniqueSpaces.sort(compareSpaces);
  if (uniqueSpaces.length === 0) {
    return { spaceIds: [], primarySpaceLabel: "Any room" };
  }

  const first = uniqueSpaces[0];
  const primarySpaceLabel =
    first === undefined
      ? "Any room"
      : uniqueSpaces.length > 1
        ? `${first.title} +${uniqueSpaces.length - 1}`
        : first.title;

  return {
    spaceIds: uniqueSpaces.map((s) => s.id),
    primarySpaceLabel,
  };
}

function resolveNodeBundleIds(
  entityId: EntityId,
  entityType: BlockableEntityType,
  graph: CasaOpsGraph,
): readonly EntityId[] {
  if (entityType === "gate") {
    return [];
  }

  const collected = new Set<EntityId>();
  const addDirectBundles = (targetId: EntityId) => {
    for (const edge of graph.edges.in_bundle) {
      if (
        edge.entity_id === targetId &&
        getOwnRecordValue(graph.bundles, edge.bundle_id) !== undefined
      ) {
        collected.add(edge.bundle_id);
      }
    }
  };

  addDirectBundles(entityId);

  if (entityType === "task") {
    const task = getOwnRecordValue(graph.tasks, entityId);
    const seen = new Set<EntityId>([entityId]);
    let parentId = task?.parent_id ?? null;
    while (parentId !== null && !seen.has(parentId)) {
      seen.add(parentId);
      addDirectBundles(parentId);
      parentId = getOwnRecordValue(graph.tasks, parentId)?.parent_id ?? null;
    }

    for (const edge of graph.edges.fulfills) {
      if (edge.task_id !== entityId) {
        continue;
      }
      const deliv = getOwnRecordValue(graph.deliverables, edge.deliverable_id);
      if (deliv !== undefined && deliv.status !== "canceled") {
        addDirectBundles(deliv.id);
      }
    }
  }

  return Array.from(collected).sort(compareIds);
}

function collectPausedConflictPreservedIds(
  allBlockableIds: readonly EntityId[],
  derived: DerivedGraphState,
): ReadonlySet<EntityId> {
  const preserved = new Set<EntityId>();

  for (const entry of derived.queues.deferred) {
    if (entry.active_blocked_dependent_ids.length > 0) {
      preserved.add(entry.entity_id);
    }
  }

  // Also preserve any effectively-deferred node referenced in blocking_reasons or root_blockers of active nodes
  const maybePreserveDeferred = (refId: EntityId) => {
    const refDerived = getDerivedBlockable(derived, refId);
    if (refDerived !== undefined && !refDerived.is_resolved && refDerived.is_effectively_deferred) {
      preserved.add(refId);
    }
  };

  for (const id of allBlockableIds) {
    const derivedNode = getDerivedBlockable(derived, id);
    if (
      derivedNode === undefined ||
      derivedNode.is_resolved ||
      derivedNode.is_effectively_deferred
    ) {
      continue;
    }
    for (const reason of derivedNode.blocking_reasons) {
      if (reason.kind === "depends_on") {
        maybePreserveDeferred(reason.source_id);
      } else if (reason.kind === "inherited_from_parent_task") {
        maybePreserveDeferred(reason.ancestor_id);
      } else if (reason.kind === "inherited_from_deliverable") {
        maybePreserveDeferred(reason.deliverable_id);
      }
    }
    for (const rb of derivedNode.root_blockers) {
      maybePreserveDeferred(rb.node_id);
    }
  }

  return preserved;
}

function countHiddenUpstreamOutsideFilter(
  nodeId: EntityId,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  visibleIdSet: ReadonlySet<EntityId>,
): number {
  const hidden = new Set<EntityId>();
  const visited = new Set<EntityId>([nodeId]);
  const queue: EntityId[] = [nodeId];

  while (queue.length > 0) {
    const currentId = queue.shift();
    if (currentId === undefined) {
      continue;
    }
    const lineageResult = getNodeLineage(graph, derived, currentId, { include_resolved: false });
    const derivedCur = getDerivedBlockable(derived, currentId);

    const candidates: EntityId[] = [];
    if (lineageResult.ok) {
      candidates.push(...lineageResult.value.upstream_direct_blocker_ids);
      if (currentId !== nodeId) {
        for (const rb of lineageResult.value.upstream_root_blockers) {
          candidates.push(rb.node_id);
        }
      }
    }
    if (derivedCur !== undefined) {
      for (const reason of derivedCur.blocking_reasons) {
        if (reason.kind === "inherited_from_deliverable") {
          candidates.push(reason.deliverable_id);
        } else if (reason.kind === "inherited_from_parent_task") {
          candidates.push(reason.ancestor_id);
        }
      }
      if (currentId !== nodeId) {
        for (const rb of derivedCur.root_blockers) {
          candidates.push(rb.node_id);
        }
      }
    }

    for (const candidateId of candidates) {
      if (candidateId === nodeId || visited.has(candidateId)) {
        continue;
      }
      visited.add(candidateId);
      if (visibleIdSet.has(candidateId)) {
        continue;
      }
      const derivedCandidate = getDerivedBlockable(derived, candidateId);
      if (derivedCandidate === undefined || derivedCandidate.is_resolved) {
        continue;
      }
      hidden.add(candidateId);
      queue.push(candidateId);
    }
  }

  return hidden.size;
}

function resolveParentEdgeInheritedSourceTitle(
  sourceTaskId: EntityId,
  targetTaskId: EntityId,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): string | null {
  const derivedTask = getOwnRecordValue(derived.tasks, sourceTaskId);
  if (derivedTask === undefined) {
    return null;
  }

  const inheritedAncestorIds = new Set<EntityId>();
  for (const reason of derivedTask.blocking_reasons) {
    if (reason.kind === "inherited_from_parent_task") {
      inheritedAncestorIds.add(reason.ancestor_id);
    }
  }
  if (inheritedAncestorIds.size === 0) {
    return null;
  }

  const seen = new Set<EntityId>();
  let curId: EntityId | null = targetTaskId;
  while (curId !== null && !seen.has(curId)) {
    seen.add(curId);
    if (inheritedAncestorIds.has(curId)) {
      return getOwnRecordValue(graph.tasks, curId)?.title ?? null;
    }
    curId = getOwnRecordValue(graph.tasks, curId)?.parent_id ?? null;
  }

  return null;
}

function buildEdgeViewModel(
  edge: RawPlottedEdge,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): GraphEdgeViewModel {
  const sourceTitle = getBlockableTitle(graph, edge.source) ?? edge.source;
  const targetTitle = getBlockableTitle(graph, edge.target) ?? edge.target;
  const isSourceResolved = getDerivedBlockable(derived, edge.source)?.is_resolved === true;

  switch (edge.kind) {
    case "depends_on": {
      const tooltipText = isSourceResolved
        ? `Completed prerequisite of “${targetTitle}”`
        : `“${sourceTitle}” blocks “${targetTitle}”`;
      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        kind: edge.kind,
        legendLabel: "Blocks",
        tooltipText,
        isSourceResolved,
        carriesInheritedBlock: false,
      };
    }
    case "fulfills": {
      const derivedTask = getOwnRecordValue(derived.tasks, edge.source);
      const carriesInheritedBlock =
        derivedTask?.blocking_reasons.some(
          (reason) =>
            reason.kind === "inherited_from_deliverable" && reason.deliverable_id === edge.target,
        ) === true;
      const baseTooltip = `“${sourceTitle}” delivers “${targetTitle}”`;
      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        kind: edge.kind,
        legendLabel: "Delivers",
        tooltipText: carriesInheritedBlock
          ? `${baseTooltip} · Inherits block from “${targetTitle}”`
          : baseTooltip,
        isSourceResolved,
        carriesInheritedBlock,
      };
    }
    case "advances": {
      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        kind: edge.kind,
        legendLabel: "Pushes Gate",
        tooltipText: `“${sourceTitle}” pushes Gate “${targetTitle}” (stays unblocked while Gate is locked)`,
        isSourceResolved,
        carriesInheritedBlock: false,
      };
    }
    case "parent_of": {
      const inheritedTitle = resolveParentEdgeInheritedSourceTitle(
        edge.source,
        edge.target,
        graph,
        derived,
      );
      const carriesInheritedBlock = inheritedTitle !== null;
      const baseTooltip = `“${sourceTitle}” is part of “${targetTitle}”`;
      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        kind: edge.kind,
        legendLabel: "Part of",
        tooltipText: carriesInheritedBlock
          ? `${baseTooltip} · Inherits block from “${inheritedTitle}”`
          : baseTooltip,
        isSourceResolved,
        carriesInheritedBlock,
      };
    }
  }
}

export function projectGraphCanvas(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  filters: GraphFilterState,
  today: IsoDate,
  options?: {
    readonly focusId?: EntityId | null;
    readonly pinnedCompletedId?: EntityId | null;
  },
): GraphProjectionResult {
  const focusId = options?.focusId ?? null;
  const pinnedCompletedId = options?.pinnedCompletedId ?? null;

  const allBlockableIds: EntityId[] = [
    ...Object.keys(graph.gates),
    ...Object.keys(graph.deliverables),
    ...Object.keys(graph.tasks),
  ].sort(compareIds);
  const allBlockableSet = new Set<EntityId>(allBlockableIds);
  const totalBlockableCount = allBlockableIds.length;

  const rawEdges = collectRawPlottedEdges(graph, allBlockableSet);

  // Step 1: Base Status Filter
  const pausedConflictPreservedIds = collectPausedConflictPreservedIds(allBlockableIds, derived);
  const focusIsBlockable = focusId !== null && allBlockableSet.has(focusId);
  const pinnedIsBlockable = pinnedCompletedId !== null && allBlockableSet.has(pinnedCompletedId);

  const baseVisibleSet = new Set<EntityId>();
  let hiddenResolvedCount = 0;
  let hiddenDeferredCount = 0;

  for (const id of allBlockableIds) {
    const derivedNode = getDerivedBlockable(derived, id);
    if (derivedNode === undefined) {
      continue;
    }

    const isForced =
      (focusIsBlockable && focusId === id) || (pinnedIsBlockable && pinnedCompletedId === id);

    if (isForced) {
      baseVisibleSet.add(id);
      continue;
    }

    if (derivedNode.is_resolved) {
      if (filters.showResolved) {
        baseVisibleSet.add(id);
      } else {
        hiddenResolvedCount += 1;
      }
      continue;
    }

    if (derivedNode.is_effectively_deferred) {
      if (filters.showDeferred || pausedConflictPreservedIds.has(id)) {
        baseVisibleSet.add(id);
      } else {
        hiddenDeferredCount += 1;
      }
      continue;
    }

    baseVisibleSet.add(id);
  }

  // Step 2 & 3: Scope Filter Matching + Group Focus Non-Destructive Precedence
  const activeScopeFilterCount = countActiveGraphScopeFilters(filters);
  const focusedGroup: WidenedGroupNotice | null =
    focusId !== null && !focusIsBlockable ? resolveGroupInfo(graph, focusId) : null;

  const groupBaseMemberIds = new Set<EntityId>();
  if (focusedGroup !== null) {
    const rawGroupMembers = resolveGroupMemberIds(graph, derived, focusedGroup.groupId, {
      includeResolved: filters.showResolved,
      includeDeferred: filters.showDeferred,
    });
    for (const memberId of rawGroupMembers) {
      if (baseVisibleSet.has(memberId)) {
        groupBaseMemberIds.add(memberId);
      }
    }
  }

  const inScopeSet = new Set<EntityId>();
  const boundarySet = new Set<EntityId>();
  let scopeFilterWidenedForGroup: WidenedGroupNotice | null = null;

  if (activeScopeFilterCount === 0) {
    for (const id of baseVisibleSet) {
      inScopeSet.add(id);
    }
  } else {
    const expandedSpaces = expandSpaceIds(filters.spaceIds, graph);
    const bundleSet = new Set<EntityId>(filters.bundleIds);
    const contactSet = new Set<EntityId>(filters.contactIds);
    const gateChainSet = resolveGateChainIds(filters.gateIds, graph, derived, filters.showResolved);

    const spaceMemo = new Map<EntityId, boolean>();
    const bundleMemo = new Map<EntityId, boolean>();

    for (const id of baseVisibleSet) {
      if (
        filters.spaceIds.length > 0 &&
        !matchesSpaceSet(id, expandedSpaces, graph, new Set(), spaceMemo)
      ) {
        continue;
      }
      if (
        filters.bundleIds.length > 0 &&
        !matchesBundleSet(id, bundleSet, graph, new Set(), bundleMemo)
      ) {
        continue;
      }
      if (filters.gateIds.length > 0 && !gateChainSet.has(id)) {
        continue;
      }
      if (filters.contactIds.length > 0 && !matchesContactSet(id, contactSet, graph, derived)) {
        continue;
      }
      inScopeSet.add(id);
    }

    // Group Focus non-destructive widening if active Scope filters hide any Base-visible group member
    const widenedExecutionContextIds = new Set<EntityId>();
    if (focusedGroup !== null) {
      let hidesAnyMember = false;
      for (const memberId of groupBaseMemberIds) {
        if (!inScopeSet.has(memberId)) {
          hidesAnyMember = true;
          break;
        }
      }
      if (hidesAnyMember) {
        scopeFilterWidenedForGroup = focusedGroup;
        for (const memberId of groupBaseMemberIds) {
          inScopeSet.add(memberId);
        }
        // Include 1-hop execution_context (FULFILLS, ADVANCES, PARENT_OF) of group members
        for (const edge of rawEdges) {
          if (edge.kind === "depends_on") {
            continue;
          }
          if (groupBaseMemberIds.has(edge.source) && baseVisibleSet.has(edge.target)) {
            if (!inScopeSet.has(edge.target)) {
              widenedExecutionContextIds.add(edge.target);
            }
          }
          if (groupBaseMemberIds.has(edge.target) && baseVisibleSet.has(edge.source)) {
            if (!inScopeSet.has(edge.source)) {
              widenedExecutionContextIds.add(edge.source);
            }
          }
        }
        for (const ctxId of widenedExecutionContextIds) {
          boundarySet.add(ctxId);
        }
      }
    }

    // Step 4: Cross-Room / Cross-Scope 1-Hop Boundary Preservation
    const boundaryAnchorSet = new Set<EntityId>([...inScopeSet, ...widenedExecutionContextIds]);
    for (const edge of rawEdges) {
      if (boundaryAnchorSet.has(edge.source) && baseVisibleSet.has(edge.target)) {
        if (!inScopeSet.has(edge.target)) {
          boundarySet.add(edge.target);
        }
      }
      if (boundaryAnchorSet.has(edge.target) && baseVisibleSet.has(edge.source)) {
        if (!inScopeSet.has(edge.source)) {
          boundarySet.add(edge.source);
        }
      }
    }

    // Also preserve direct root_blockers of in_scope nodes via inherited blocking
    for (const id of inScopeSet) {
      const derivedNode = getDerivedBlockable(derived, id);
      if (derivedNode === undefined) {
        continue;
      }
      const hasInheritedBlocking = derivedNode.blocking_reasons.some(
        (reason) =>
          reason.kind === "inherited_from_deliverable" ||
          reason.kind === "inherited_from_parent_task",
      );
      if (!hasInheritedBlocking) {
        continue;
      }
      for (const rb of derivedNode.root_blockers) {
        if (baseVisibleSet.has(rb.node_id) && !inScopeSet.has(rb.node_id)) {
          boundarySet.add(rb.node_id);
        }
      }
    }

    // Keep pinnedCompletedId visible without promoting boundary nodes or pulling 2-hop neighbors
    if (
      pinnedIsBlockable &&
      pinnedCompletedId !== null &&
      baseVisibleSet.has(pinnedCompletedId) &&
      !inScopeSet.has(pinnedCompletedId)
    ) {
      boundarySet.add(pinnedCompletedId);
    }
  }

  const postScopeVisibleSet = new Set<EntityId>([...inScopeSet, ...boundarySet]);
  const hiddenOutOfScopeCount = baseVisibleSet.size - postScopeVisibleSet.size;

  // Step 5: Plotted Edges & Reversible Standalone Item Management
  const visibleRawEdges = rawEdges.filter(
    (edge) => postScopeVisibleSet.has(edge.source) && postScopeVisibleSet.has(edge.target),
  );
  const totalVisibleEdgeCount = visibleRawEdges.length;

  const degreeById = new Map<EntityId, number>();
  for (const edge of visibleRawEdges) {
    degreeById.set(edge.source, (degreeById.get(edge.source) ?? 0) + 1);
    degreeById.set(edge.target, (degreeById.get(edge.target) ?? 0) + 1);
  }

  const finalVisibleIds: EntityId[] = [];
  let hiddenStandaloneCount = 0;
  let autoHiddenStandaloneCount = 0;

  for (const id of allBlockableIds) {
    if (!postScopeVisibleSet.has(id)) {
      continue;
    }
    const isStandalone = (degreeById.get(id) ?? 0) === 0;
    if (!isStandalone) {
      finalVisibleIds.push(id);
      continue;
    }

    const isPinned = pinnedIsBlockable && pinnedCompletedId === id;
    const isProtectedForAutoHide =
      isPinned ||
      (focusIsBlockable && focusId === id) ||
      (focusedGroup !== null && groupBaseMemberIds.has(id));

    if (filters.showStandalone === true) {
      finalVisibleIds.push(id);
    } else if (filters.showStandalone === false) {
      if (isPinned) {
        finalVisibleIds.push(id);
      } else {
        hiddenStandaloneCount += 1;
      }
    } else {
      // showStandalone === null (auto)
      if (totalVisibleEdgeCount >= 1 && !isProtectedForAutoHide) {
        hiddenStandaloneCount += 1;
        autoHiddenStandaloneCount += 1;
      } else {
        finalVisibleIds.push(id);
      }
    }
  }

  const finalVisibleIdSet = new Set<EntityId>(finalVisibleIds);

  // Step 6: Build Node View-Models
  const nodes: GraphNodeViewModel[] = [];
  const nodesById = new Map<EntityId, GraphNodeViewModel>();
  const connectedNodeIds: EntityId[] = [];
  const standaloneNodeIds: EntityId[] = [];

  for (const id of finalVisibleIds) {
    const gate = getOwnRecordValue(graph.gates, id);
    const deliverable = getOwnRecordValue(graph.deliverables, id);
    const task = getOwnRecordValue(graph.tasks, id);
    const derivedNode = getDerivedBlockable(derived, id);

    if (derivedNode === undefined) {
      continue;
    }

    const entityType: BlockableEntityType =
      gate !== undefined ? "gate" : deliverable !== undefined ? "deliverable" : "task";
    const title = gate?.title ?? deliverable?.title ?? task?.title ?? id;
    const priority: Priority =
      gate !== undefined
        ? (gate.priority ?? derivedNode.effective_priority)
        : (deliverable?.priority ?? task?.priority ?? derivedNode.effective_priority);
    const executionType: ExecutionType | null = task !== undefined ? task.execution_type : null;

    const classified = classifyGraphNodeVisualState(graph, derived, id, today, {
      pinnedCompletedId,
    });
    const inheritedBlockSource = resolveInheritedBlockSource(graph, derivedNode);
    const { spaceIds, primarySpaceLabel } = resolveNodeSpaces(id, entityType, graph);
    const bundleIds = resolveNodeBundleIds(id, entityType, graph);

    const prioritySourceTitle =
      derivedNode.priority_source_id !== null
        ? getBlockableTitle(graph, derivedNode.priority_source_id)
        : null;

    let visibleDownstreamCount = 0;
    for (const downstreamId of derivedNode.blast_radius.downstream_ids) {
      if (finalVisibleIdSet.has(downstreamId)) {
        visibleDownstreamCount += 1;
      }
    }
    const hiddenDownstreamCount = Math.max(
      0,
      derivedNode.blast_radius.total - visibleDownstreamCount,
    );

    const impactBadgeKind: GraphImpactBadgeKind =
      derivedNode.blast_radius.total === 0
        ? "none"
        : derivedNode.blast_radius.immediately_unblocks_ids.length > 0
          ? "unlocks"
          : "helps_move";
    const impactBadgeCount = impactBadgeKind === "none" ? 0 : derivedNode.blast_radius.total;

    const scopeRole: GraphScopeRole = inScopeSet.has(id) ? "in_scope" : "boundary";
    const hiddenUpstreamOutsideFilterCount =
      scopeRole === "boundary"
        ? countHiddenUpstreamOutsideFilter(id, graph, derived, finalVisibleIdSet)
        : 0;

    const isStandalone = (degreeById.get(id) ?? 0) === 0;
    if (isStandalone) {
      standaloneNodeIds.push(id);
    } else {
      connectedNodeIds.push(id);
    }

    const viewModel: GraphNodeViewModel = {
      id,
      entityType,
      title,
      visualState: classified.visualState,
      statusLabel: classified.statusLabel,
      statusDetail: classified.statusDetail,
      isPinnedCompleted: pinnedCompletedId === id && derivedNode.is_resolved,
      priority,
      effectivePriority: derivedNode.effective_priority,
      isPriorityInherited: derivedNode.is_priority_inherited,
      prioritySourceTitle,
      executionType,
      executionLabel: formatExecutionLabel(entityType, executionType),
      isOverdue: classified.isOverdue,
      overdueDays: classified.overdueDays,
      waitDateLabel: classified.waitDateLabel,
      inheritedBlockSource,
      spaceIds,
      primarySpaceLabel,
      bundleIds,
      blastRadius: derivedNode.blast_radius,
      visibleDownstreamCount,
      hiddenDownstreamCount,
      impactBadgeKind,
      impactBadgeCount,
      scopeRole,
      hiddenUpstreamOutsideFilterCount,
      isStandalone,
      isResolved: derivedNode.is_resolved,
      isEffectivelyDeferred: derivedNode.is_effectively_deferred,
      deferredConflictCount: classified.deferredConflictCount,
    };

    nodes.push(viewModel);
    nodesById.set(id, viewModel);
  }

  // Step 7: Build Edge View-Models
  const edges: GraphEdgeViewModel[] = visibleRawEdges.map((edge) =>
    buildEdgeViewModel(edge, graph, derived),
  );

  return {
    nodes,
    edges,
    nodesById,
    counts: {
      visibleCount: nodes.length,
      totalBlockableCount,
      hiddenResolvedCount,
      hiddenDeferredCount,
      hiddenStandaloneCount,
      hiddenOutOfScopeCount,
      activeScopeFilterCount,
    },
    connectedNodeIds,
    standaloneNodeIds,
    totalVisibleEdgeCount,
    scopeFilterWidenedForGroup,
    autoHiddenStandaloneCount,
  };
}

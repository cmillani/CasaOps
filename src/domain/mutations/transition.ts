import { deriveGraphState } from "../derive";
import { getEffectiveUnresolvedDependencySources } from "../gprec";
import {
  buildGraphIndex,
  compareIds,
  compareStringsDeterministic,
  type GraphIndex,
  getEntity,
  getOwnRecordValue,
  isBlockableType,
  isResolvedGate,
  isResolvedNode,
  isResolvedTask,
  resolveAuxiliaryId,
  setOwnRecordValue,
} from "../graph";
import { err, ok, type Result } from "../result";
import { validateIsoDate, validateIsoTimestamp } from "../temporal";
import type {
  AnyNodeStatus,
  CancellationReview,
  CasaOpsGraph,
  Deliverable,
  DeliverableStatus,
  DerivedGraphState,
  DomainError,
  EntityId,
  Gate,
  GateStatus,
  IsoDate,
  IsoTimestamp,
  MutationContext,
  Task,
  TaskStatus,
  TimelineEntry,
  TransitionStatusOutput,
} from "../types";

type BlockableEntityLookup =
  | { readonly type: "gate"; readonly entity: Gate }
  | { readonly type: "deliverable"; readonly entity: Deliverable }
  | { readonly type: "task"; readonly entity: Task };

interface AutoReopenRecord {
  readonly id: EntityId;
  readonly entityType: "task" | "deliverable" | "gate";
  readonly fromStatus: AnyNodeStatus;
  readonly toStatus: AnyNodeStatus;
}

function isGateStatus(status: AnyNodeStatus): status is GateStatus {
  return status === "locked" || status === "unlocked";
}

function isDeliverableStatus(status: AnyNodeStatus): status is DeliverableStatus {
  return (
    status === "planned" ||
    status === "in_progress" ||
    status === "deferred" ||
    status === "done" ||
    status === "canceled"
  );
}

function isTaskStatus(status: AnyNodeStatus): status is TaskStatus {
  return (
    status === "todo" ||
    status === "in_progress" ||
    status === "deferred" ||
    status === "done" ||
    status === "canceled"
  );
}

function isResolvedStatus(status: AnyNodeStatus): boolean {
  return status === "done" || status === "canceled" || status === "unlocked";
}

function cloneRecord<T>(source: Readonly<Record<EntityId, T>>): Record<EntityId, T> {
  const copy: Record<EntityId, T> = {};
  for (const key of Object.keys(source)) {
    const value = getOwnRecordValue(source, key);
    if (value !== undefined) {
      setOwnRecordValue(copy, key, value);
    }
  }
  return copy;
}

function validateStatusForEntity(
  target: BlockableEntityLookup,
  nextStatus: AnyNodeStatus,
): DomainError | null {
  if (target.type === "gate" && !isGateStatus(nextStatus)) {
    return {
      code: "INVALID_STATUS_TRANSITION",
      entity_id: target.entity.id,
      message: `Status "${nextStatus}" is not valid for Gate "${target.entity.id}".`,
    };
  }
  if (target.type === "deliverable" && !isDeliverableStatus(nextStatus)) {
    return {
      code: "INVALID_STATUS_TRANSITION",
      entity_id: target.entity.id,
      message: `Status "${nextStatus}" is not valid for Deliverable "${target.entity.id}".`,
    };
  }
  if (target.type === "task" && !isTaskStatus(nextStatus)) {
    return {
      code: "INVALID_STATUS_TRANSITION",
      entity_id: target.entity.id,
      message: `Status "${nextStatus}" is not valid for Task "${target.entity.id}".`,
    };
  }
  if (target.type === "task" && target.entity.recurrence !== null && nextStatus === "done") {
    return {
      code: "INVALID_STATUS_TRANSITION",
      entity_id: target.entity.id,
      message: `Recurring task "${target.entity.id}" cannot transition to "done". Complete an occurrence or turn off recurrence first.`,
    };
  }
  return null;
}

function checkCompletionGuards(
  graph: CasaOpsGraph,
  index: GraphIndex,
  target: BlockableEntityLookup,
): DomainError | null {
  const entityId = target.entity.id;

  // First: containment guard
  if (target.type === "task") {
    const unresolvedChildren: EntityId[] = [];
    for (const childId of index.taskChildren.get(entityId) ?? []) {
      const child = getOwnRecordValue(graph.tasks, childId);
      if (child !== undefined && !isResolvedTask(child)) {
        unresolvedChildren.push(childId);
      }
    }
    if (unresolvedChildren.length > 0) {
      unresolvedChildren.sort(compareIds);
      return {
        code: "UNRESOLVED_CHILDREN",
        entity_id: entityId,
        child_ids: unresolvedChildren,
        message: `Task "${entityId}" cannot be marked done while direct child tasks remain unresolved.`,
      };
    }
  } else if (target.type === "deliverable") {
    const unresolvedFulfills: EntityId[] = [];
    for (const taskId of index.fulfillsTasks.get(entityId) ?? []) {
      const task = getOwnRecordValue(graph.tasks, taskId);
      if (task !== undefined && !isResolvedTask(task)) {
        unresolvedFulfills.push(taskId);
      }
    }
    if (unresolvedFulfills.length > 0) {
      unresolvedFulfills.sort(compareIds);
      return {
        code: "UNRESOLVED_FULFILLS_TASKS",
        entity_id: entityId,
        child_ids: unresolvedFulfills,
        message: `Deliverable "${entityId}" cannot be marked done while FULFILLS tasks remain unresolved.`,
      };
    }
  } else {
    const lockedSubGates: EntityId[] = [];
    for (const childId of index.gateChildren.get(entityId) ?? []) {
      const child = getOwnRecordValue(graph.gates, childId);
      if (child !== undefined && !isResolvedGate(child)) {
        lockedSubGates.push(childId);
      }
    }
    if (lockedSubGates.length > 0) {
      lockedSubGates.sort(compareIds);
      return {
        code: "LOCKED_SUB_GATES",
        entity_id: entityId,
        child_ids: lockedSubGates,
        message: `Gate "${entityId}" cannot be unlocked while direct sub-gates remain locked.`,
      };
    }
  }

  // Second: strict DEPENDS_ON blocker guard (including inherited blocking via G_prec)
  const blockingIds = getEffectiveUnresolvedDependencySources(graph, index, entityId);
  if (blockingIds.length > 0) {
    return {
      code: "BLOCKED_BY_DEPENDENCY",
      entity_id: entityId,
      blocking_ids: blockingIds,
      message: `Entity "${entityId}" is blocked by unresolved dependencies.`,
    };
  }

  return null;
}

function collectAutoReopenTargets(
  graph: CasaOpsGraph,
  index: GraphIndex,
  target: BlockableEntityLookup,
): readonly AutoReopenRecord[] {
  const records: AutoReopenRecord[] = [];
  const entityId = target.entity.id;

  if (target.type === "task") {
    const visited = new Set<EntityId>([entityId]);
    const newlyUnresolvedTaskIds: EntityId[] = [entityId];
    let currentParentId: EntityId | null = target.entity.parent_id;

    while (currentParentId !== null && !visited.has(currentParentId)) {
      visited.add(currentParentId);
      const parent = getOwnRecordValue(graph.tasks, currentParentId);
      if (parent === undefined || parent.status !== "done") {
        break;
      }
      records.push({
        id: parent.id,
        entityType: "task",
        fromStatus: "done",
        toStatus: "in_progress",
      });
      newlyUnresolvedTaskIds.push(parent.id);
      currentParentId = parent.parent_id;
    }

    const deliverableIds = new Set<EntityId>();
    for (const taskId of newlyUnresolvedTaskIds) {
      for (const delId of index.fulfillsDeliverables.get(taskId) ?? []) {
        const deliverable = getOwnRecordValue(graph.deliverables, delId);
        if (deliverable !== undefined && deliverable.status === "done") {
          deliverableIds.add(delId);
        }
      }
    }

    const sortedDeliverableIds = [...deliverableIds].sort(compareIds);
    for (const delId of sortedDeliverableIds) {
      records.push({
        id: delId,
        entityType: "deliverable",
        fromStatus: "done",
        toStatus: "in_progress",
      });
    }
  } else if (target.type === "gate") {
    const visited = new Set<EntityId>([entityId]);
    let currentParentId: EntityId | null = target.entity.parent_id;

    while (currentParentId !== null && !visited.has(currentParentId)) {
      visited.add(currentParentId);
      const parent = getOwnRecordValue(graph.gates, currentParentId);
      if (parent === undefined || parent.status !== "unlocked") {
        break;
      }
      records.push({
        id: parent.id,
        entityType: "gate",
        fromStatus: "unlocked",
        toStatus: "locked",
      });
      currentParentId = parent.parent_id;
    }
  }

  return records;
}

function computeOpenAdvancesTaskIds(
  nextGraph: CasaOpsGraph,
  index: GraphIndex,
  afterState: DerivedGraphState,
  gateId: EntityId,
): readonly EntityId[] {
  const seen = new Set<EntityId>();
  const qualifying: EntityId[] = [];

  for (const taskId of index.advancesTasks.get(gateId) ?? []) {
    if (seen.has(taskId)) {
      continue;
    }
    seen.add(taskId);

    const task = getOwnRecordValue(nextGraph.tasks, taskId);
    if (task === undefined || isResolvedTask(task)) {
      continue;
    }

    const targetGates = index.advancesGates.get(taskId) ?? [];
    const hasStillLockedGate = targetGates.some(
      (targetGateId) => getOwnRecordValue(nextGraph.gates, targetGateId)?.status === "locked",
    );
    if (!hasStillLockedGate) {
      qualifying.push(taskId);
    }
  }

  qualifying.sort((a, b) => {
    const aDeferred =
      getOwnRecordValue(afterState.tasks, a)?.is_effectively_deferred === true ? 1 : 0;
    const bDeferred =
      getOwnRecordValue(afterState.tasks, b)?.is_effectively_deferred === true ? 1 : 0;
    if (aDeferred !== bDeferred) {
      return aDeferred - bDeferred;
    }

    const aTitle = getOwnRecordValue(nextGraph.tasks, a)?.title ?? "";
    const bTitle = getOwnRecordValue(nextGraph.tasks, b)?.title ?? "";
    const titleCmp = compareStringsDeterministic(aTitle, bTitle);
    if (titleCmp !== 0) {
      return titleCmp;
    }

    return compareIds(a, b);
  });

  return qualifying;
}

function buildPrimaryTimelineEntry(
  id: EntityId,
  target: BlockableEntityLookup,
  nextStatus: AnyNodeStatus,
  now: IsoTimestamp,
  today: IsoDate,
): TimelineEntry {
  if (target.type === "gate" && target.entity.status === "locked" && nextStatus === "unlocked") {
    const earlyUnlock = target.entity.unlock_date !== null && target.entity.unlock_date > today;
    return {
      id,
      entity_id: target.entity.id,
      created_at: now,
      kind: "system",
      event: {
        type: "gate_unlocked",
        early_unlock: earlyUnlock,
      },
    };
  }

  return {
    id,
    entity_id: target.entity.id,
    created_at: now,
    kind: "system",
    event: {
      type: "status_changed",
      from_status: target.entity.status,
      to_status: nextStatus,
    },
  };
}

/**
 * Atomically transitions the lifecycle status of a Gate, Deliverable, or Task,
 * enforcing strict completion/unlocking guards, multi-hop containment auto-reopening,
 * cancellation review creation/cleanup, timeline logging, and follow-up promotion signals.
 */
export function transitionStatus(
  graph: CasaOpsGraph,
  entityId: EntityId,
  nextStatus: AnyNodeStatus,
  ctx: MutationContext,
  today: IsoDate,
): Result<TransitionStatusOutput, DomainError> {
  // 1. Validate temporal inputs, entity existence, entity type, and status domain
  const validatedToday = validateIsoDate(today);
  if (!validatedToday.ok) {
    return validatedToday;
  }
  const validatedNow = validateIsoTimestamp(ctx.now);
  if (!validatedNow.ok) {
    return validatedNow;
  }

  const found = getEntity(graph, entityId);
  if (found === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: entityId,
      message: `Entity "${entityId}" does not exist.`,
    });
  }

  if (found.type !== "gate" && found.type !== "deliverable" && found.type !== "task") {
    return err({
      code: "INVALID_STATUS_TRANSITION",
      entity_id: entityId,
      message: `Entity "${entityId}" of type "${found.type}" does not support lifecycle status transitions.`,
    });
  }

  const target: BlockableEntityLookup = found;
  const domainError = validateStatusForEntity(target, nextStatus);
  if (domainError !== null) {
    return err(domainError);
  }

  const currentStatus: AnyNodeStatus = target.entity.status;
  if (currentStatus === nextStatus) {
    return ok({
      graph,
      auto_reopened_ids: [],
      promoted_ready_ids: [],
      returned_to_leaf_parent_ids: [],
      passive_gates_without_advances_ids: [],
      open_advances_task_ids: [],
    });
  }

  const index = buildGraphIndex(graph);

  // 2. Completion / unlocking guards (containment first, DEPENDS_ON second)
  if (nextStatus === "done" || nextStatus === "unlocked") {
    const guardError = checkCompletionGuards(graph, index, target);
    if (guardError !== null) {
      return err(guardError);
    }
  }

  // 3. Collect multi-hop containment auto-reopening targets (resolved -> unresolved only)
  const autoReopenRecords: readonly AutoReopenRecord[] =
    isResolvedStatus(currentStatus) && !isResolvedStatus(nextStatus)
      ? collectAutoReopenTargets(graph, index, target)
      : [];

  // 4. Collect unresolved direct DEPENDS_ON dependents for cancellation side effects
  const canceledDependentIds: EntityId[] = [];
  if (nextStatus === "canceled") {
    const seenDeps = new Set<EntityId>();
    for (const depId of index.dependsOnDependents.get(entityId) ?? []) {
      if (depId === entityId || seenDeps.has(depId)) {
        continue;
      }
      seenDeps.add(depId);
      const depEntity = getEntity(graph, depId);
      if (depEntity !== null && isBlockableType(depEntity.type) && !isResolvedNode(graph, depId)) {
        canceledDependentIds.push(depId);
      }
    }
    canceledDependentIds.sort(compareIds);
  }

  // 5. Allocate all required timeline and cancellation_review IDs atomically
  const timelineIds = new Set<EntityId>(graph.timeline.map((entry) => entry.id));
  const reviewIds = new Set<EntityId>(graph.cancellation_reviews.map((review) => review.id));
  const newTimelineEntries: TimelineEntry[] = [];
  const newReviews: CancellationReview[] = [];

  const primaryTimelineIdRes = resolveAuxiliaryId(timelineIds, undefined, ctx, "timeline");
  if (!primaryTimelineIdRes.ok) {
    return primaryTimelineIdRes;
  }
  timelineIds.add(primaryTimelineIdRes.value);
  newTimelineEntries.push(
    buildPrimaryTimelineEntry(
      primaryTimelineIdRes.value,
      target,
      nextStatus,
      validatedNow.value,
      validatedToday.value,
    ),
  );

  for (const reopen of autoReopenRecords) {
    const reopenTimelineIdRes = resolveAuxiliaryId(timelineIds, undefined, ctx, "timeline");
    if (!reopenTimelineIdRes.ok) {
      return reopenTimelineIdRes;
    }
    timelineIds.add(reopenTimelineIdRes.value);
    newTimelineEntries.push({
      id: reopenTimelineIdRes.value,
      entity_id: reopen.id,
      created_at: validatedNow.value,
      kind: "system",
      event: {
        type: "auto_reopened",
        triggered_by_id: entityId,
        triggered_by_title: target.entity.title,
        from_status: reopen.fromStatus,
        to_status: reopen.toStatus,
      },
    });
  }

  for (const depId of canceledDependentIds) {
    const reviewIdRes = resolveAuxiliaryId(reviewIds, undefined, ctx, "cancellation_reviews");
    if (!reviewIdRes.ok) {
      return reviewIdRes;
    }
    reviewIds.add(reviewIdRes.value);
    newReviews.push({
      id: reviewIdRes.value,
      dependent_id: depId,
      canceled_prerequisite_id: entityId,
      canceled_at: validatedNow.value,
      dismissed_at: null,
    });

    const depTimelineIdRes = resolveAuxiliaryId(timelineIds, undefined, ctx, "timeline");
    if (!depTimelineIdRes.ok) {
      return depTimelineIdRes;
    }
    timelineIds.add(depTimelineIdRes.value);
    newTimelineEntries.push({
      id: depTimelineIdRes.value,
      entity_id: depId,
      created_at: validatedNow.value,
      kind: "system",
      event: {
        type: "prerequisite_canceled",
        prerequisite_id: entityId,
        prerequisite_title: target.entity.title,
      },
    });
  }

  // 6. Build immutable nextGraph with updated statuses, timestamps, timeline, and reviews
  let nextGates = graph.gates;
  let nextDeliverables = graph.deliverables;
  let nextTasks = graph.tasks;

  if (target.type === "gate" && isGateStatus(nextStatus)) {
    const gatesCopy = cloneRecord(nextGates);
    setOwnRecordValue(gatesCopy, entityId, {
      ...target.entity,
      status: nextStatus,
      updated_at: validatedNow.value,
    });
    nextGates = gatesCopy;
  } else if (target.type === "deliverable" && isDeliverableStatus(nextStatus)) {
    const deliverablesCopy = cloneRecord(nextDeliverables);
    setOwnRecordValue(deliverablesCopy, entityId, {
      ...target.entity,
      status: nextStatus,
      updated_at: validatedNow.value,
    });
    nextDeliverables = deliverablesCopy;
  } else if (target.type === "task" && isTaskStatus(nextStatus)) {
    const tasksCopy = cloneRecord(nextTasks);
    setOwnRecordValue(tasksCopy, entityId, {
      ...target.entity,
      status: nextStatus,
      updated_at: validatedNow.value,
    });
    nextTasks = tasksCopy;
  }

  if (autoReopenRecords.length > 0) {
    let mutableTasks: Record<EntityId, Task> | null = null;
    let mutableDeliverables: Record<EntityId, Deliverable> | null = null;
    let mutableGates: Record<EntityId, Gate> | null = null;

    for (const reopen of autoReopenRecords) {
      if (reopen.entityType === "task") {
        if (mutableTasks === null) {
          mutableTasks = cloneRecord(nextTasks);
        }
        const existing = getOwnRecordValue(mutableTasks, reopen.id);
        if (existing !== undefined) {
          setOwnRecordValue(mutableTasks, reopen.id, {
            ...existing,
            status: "in_progress",
            updated_at: validatedNow.value,
          });
        }
      } else if (reopen.entityType === "deliverable") {
        if (mutableDeliverables === null) {
          mutableDeliverables = cloneRecord(nextDeliverables);
        }
        const existing = getOwnRecordValue(mutableDeliverables, reopen.id);
        if (existing !== undefined) {
          setOwnRecordValue(mutableDeliverables, reopen.id, {
            ...existing,
            status: "in_progress",
            updated_at: validatedNow.value,
          });
        }
      } else {
        if (mutableGates === null) {
          mutableGates = cloneRecord(nextGates);
        }
        const existing = getOwnRecordValue(mutableGates, reopen.id);
        if (existing !== undefined) {
          setOwnRecordValue(mutableGates, reopen.id, {
            ...existing,
            status: "locked",
            updated_at: validatedNow.value,
          });
        }
      }
    }

    if (mutableTasks !== null) {
      nextTasks = mutableTasks;
    }
    if (mutableDeliverables !== null) {
      nextDeliverables = mutableDeliverables;
    }
    if (mutableGates !== null) {
      nextGates = mutableGates;
    }
  }

  const baseReviews =
    currentStatus === "canceled"
      ? graph.cancellation_reviews.filter((review) => review.canceled_prerequisite_id !== entityId)
      : graph.cancellation_reviews;
  const nextReviews = newReviews.length > 0 ? [...baseReviews, ...newReviews] : baseReviews;

  const nextGraph: CasaOpsGraph = {
    ...graph,
    gates: nextGates,
    deliverables: nextDeliverables,
    tasks: nextTasks,
    timeline: [...graph.timeline, ...newTimelineEntries],
    cancellation_reviews: nextReviews,
  };

  // 7. Compute before/after derived states for follow-up promotion signals
  const beforeResult = deriveGraphState(graph, validatedToday.value);
  if (!beforeResult.ok) {
    return beforeResult;
  }
  const afterResult = deriveGraphState(nextGraph, validatedToday.value);
  if (!afterResult.ok) {
    return afterResult;
  }

  const beforeState = beforeResult.value;
  const afterState = afterResult.value;

  const beforeReadySet = new Set(beforeState.queues.ready_to_complete_or_unlock);
  const promotedReadyIds = afterState.queues.ready_to_complete_or_unlock.filter(
    (id) => !beforeReadySet.has(id),
  );

  const returnedToLeafParentIds: EntityId[] = [];
  if (target.type === "task" && nextStatus === "canceled" && target.entity.parent_id !== null) {
    const parentId = target.entity.parent_id;
    const parentTask = getOwnRecordValue(nextGraph.tasks, parentId);
    const beforeParent = getOwnRecordValue(beforeState.tasks, parentId);
    const afterParent = getOwnRecordValue(afterState.tasks, parentId);
    if (
      parentTask !== undefined &&
      !isResolvedTask(parentTask) &&
      beforeParent !== undefined &&
      afterParent !== undefined &&
      beforeParent.unresolved_child_count > 0 &&
      afterParent.unresolved_child_count === 0 &&
      afterParent.done_child_count === 0
    ) {
      returnedToLeafParentIds.push(parentId);
    }
  }
  returnedToLeafParentIds.sort(compareIds);

  const afterPassiveWatchSet = new Set(afterState.queues.passive_watch);
  const passiveGatesWithoutAdvancesIds = Object.keys(nextGraph.gates)
    .filter((gateId) => {
      const beforeGate = getOwnRecordValue(beforeState.gates, gateId);
      return beforeGate?.is_delegated === true && afterPassiveWatchSet.has(gateId);
    })
    .sort(compareIds);

  const openAdvancesTaskIds =
    target.type === "gate" && currentStatus === "locked" && nextStatus === "unlocked"
      ? computeOpenAdvancesTaskIds(nextGraph, index, afterState, entityId)
      : [];

  return ok({
    graph: nextGraph,
    auto_reopened_ids: autoReopenRecords.map((record) => record.id),
    promoted_ready_ids: promotedReadyIds,
    returned_to_leaf_parent_ids: returnedToLeafParentIds,
    passive_gates_without_advances_ids: passiveGatesWithoutAdvancesIds,
    open_advances_task_ids: openAdvancesTaskIds,
  });
}

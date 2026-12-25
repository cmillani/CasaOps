import { deriveGraphState } from "../derive";
import {
  compareIds,
  getEntity,
  getOwnRecordValue,
  isResolvedDeliverable,
  isResolvedTask,
  setOwnRecordValue,
} from "../graph";
import { err, ok, type Result } from "../result";
import { validateIsoDate } from "../temporal";
import type {
  BlockedActiveDependentImpact,
  CancellationImpact,
  CasaOpsGraph,
  DeferralImpact,
  Deliverable,
  DerivedBlockableBase,
  DerivedGraphState,
  DomainError,
  EntityId,
  IsoDate,
  ParentTaskCancelOutcome,
  Task,
} from "../types";

function cloneRecordWithValue<T>(
  record: Readonly<Record<EntityId, T>>,
  key: EntityId,
  value: T,
): Readonly<Record<EntityId, T>> {
  const copy: Record<EntityId, T> = {};
  for (const [existingKey, existingValue] of Object.entries(record)) {
    setOwnRecordValue(copy, existingKey, existingValue);
  }
  setOwnRecordValue(copy, key, value);
  return copy;
}

function getBlockableDerived(
  state: DerivedGraphState,
  id: EntityId,
): DerivedBlockableBase | undefined {
  return (
    getOwnRecordValue(state.gates, id) ??
    getOwnRecordValue(state.deliverables, id) ??
    getOwnRecordValue(state.tasks, id)
  );
}

function collectNewlyBlockedActiveDependents(
  before: DerivedGraphState,
  after: DerivedGraphState,
  newlyDeferredSet: ReadonlySet<EntityId>,
): readonly BlockedActiveDependentImpact[] {
  const impacts: BlockedActiveDependentImpact[] = [];
  const collections: readonly [
    Readonly<Record<EntityId, DerivedBlockableBase>>,
    Readonly<Record<EntityId, DerivedBlockableBase>>,
  ][] = [
    [before.gates, after.gates],
    [before.deliverables, after.deliverables],
    [before.tasks, after.tasks],
  ];

  for (const [beforeCollection, afterCollection] of collections) {
    for (const [nodeId, afterState] of Object.entries(afterCollection)) {
      if (afterState.is_resolved || afterState.is_effectively_deferred) {
        continue;
      }

      const beforeState = getOwnRecordValue(beforeCollection, nodeId);
      const beforeDeferredBlockers = new Set<EntityId>();
      if (beforeState !== undefined) {
        for (const blocker of beforeState.root_blockers) {
          if (blocker.kind === "deferred_dependency") {
            beforeDeferredBlockers.add(blocker.node_id);
          }
        }
      }

      const newlyAddedBlockers = new Set<EntityId>();
      for (const blocker of afterState.root_blockers) {
        if (
          blocker.kind === "deferred_dependency" &&
          newlyDeferredSet.has(blocker.node_id) &&
          !beforeDeferredBlockers.has(blocker.node_id)
        ) {
          newlyAddedBlockers.add(blocker.node_id);
        }
      }

      if (newlyAddedBlockers.size > 0) {
        impacts.push({
          dependent_id: nodeId,
          deferred_blocker_ids: [...newlyAddedBlockers].sort(compareIds),
        });
      }
    }
  }

  impacts.sort((a, b) => compareIds(a.dependent_id, b.dependent_id));
  return impacts;
}

function deriveBeforeAfter(
  graph: CasaOpsGraph,
  simulatedGraph: CasaOpsGraph,
  today: IsoDate,
): Result<{ readonly before: DerivedGraphState; readonly after: DerivedGraphState }, DomainError> {
  const beforeResult = deriveGraphState(graph, today);
  if (!beforeResult.ok) {
    return beforeResult;
  }
  const afterResult = deriveGraphState(simulatedGraph, today);
  if (!afterResult.ok) {
    return afterResult;
  }
  return ok({ before: beforeResult.value, after: afterResult.value });
}

/**
 * Purely simulates setting `entity.status = "deferred"` on an unresolved,
 * non-deferred Task or Deliverable and computes the exact before-vs-after diff
 * without mutating `graph`.
 */
export function simulateDeferralImpact(
  graph: CasaOpsGraph,
  entityId: EntityId,
  today: IsoDate,
): Result<DeferralImpact, DomainError> {
  const validatedToday = validateIsoDate(today);
  if (!validatedToday.ok) {
    return validatedToday;
  }

  const found = getEntity(graph, entityId);
  if (found === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: entityId,
      message: `Entity "${entityId}" was not found.`,
    });
  }

  let simulatedGraph: CasaOpsGraph;
  if (found.type === "task") {
    if (isResolvedTask(found.entity) || found.entity.status === "deferred") {
      return err({
        code: "INVALID_STATUS_TRANSITION",
        entity_id: entityId,
        message: `Task "${entityId}" cannot be deferred from status "${found.entity.status}".`,
      });
    }
    const deferredTask: Task = { ...found.entity, status: "deferred" };
    simulatedGraph = {
      ...graph,
      tasks: cloneRecordWithValue(graph.tasks, entityId, deferredTask),
    };
  } else if (found.type === "deliverable") {
    if (isResolvedDeliverable(found.entity) || found.entity.status === "deferred") {
      return err({
        code: "INVALID_STATUS_TRANSITION",
        entity_id: entityId,
        message: `Deliverable "${entityId}" cannot be deferred from status "${found.entity.status}".`,
      });
    }
    const deferredDeliverable: Deliverable = { ...found.entity, status: "deferred" };
    simulatedGraph = {
      ...graph,
      deliverables: cloneRecordWithValue(graph.deliverables, entityId, deferredDeliverable),
    };
  } else {
    return err({
      code: "INVALID_STATUS_TRANSITION",
      entity_id: entityId,
      message: `Entity "${entityId}" of type "${found.type}" cannot be deferred.`,
    });
  }

  const derived = deriveBeforeAfter(graph, simulatedGraph, validatedToday.value);
  if (!derived.ok) {
    return derived;
  }
  const { before, after } = derived.value;

  const newlyEffectivelyDeferredTaskIds: EntityId[] = [];
  for (const [taskId, afterTask] of Object.entries(after.tasks)) {
    const beforeTask = getOwnRecordValue(before.tasks, taskId);
    if (
      taskId !== entityId &&
      beforeTask !== undefined &&
      !beforeTask.is_effectively_deferred &&
      afterTask.is_effectively_deferred
    ) {
      newlyEffectivelyDeferredTaskIds.push(taskId);
    }
  }
  newlyEffectivelyDeferredTaskIds.sort(compareIds);

  const newlyDeferredSet = new Set<EntityId>([entityId, ...newlyEffectivelyDeferredTaskIds]);
  const blockedActiveDependents = collectNewlyBlockedActiveDependents(
    before,
    after,
    newlyDeferredSet,
  );

  const stalledActiveDeliverableIds: EntityId[] = [];
  for (const [deliverableId, afterDeliverable] of Object.entries(after.deliverables)) {
    if (afterDeliverable.is_resolved || afterDeliverable.is_effectively_deferred) {
      continue;
    }
    const beforeDeliverable = getOwnRecordValue(before.deliverables, deliverableId);
    if (
      beforeDeliverable !== undefined &&
      beforeDeliverable.unresolved_fulfills_count >
        beforeDeliverable.deferred_fulfills_ids.length &&
      afterDeliverable.unresolved_fulfills_count > 0 &&
      afterDeliverable.unresolved_fulfills_count === afterDeliverable.deferred_fulfills_ids.length
    ) {
      stalledActiveDeliverableIds.push(deliverableId);
    }
  }
  stalledActiveDeliverableIds.sort(compareIds);

  const stalledActiveParentTaskIds: EntityId[] = [];
  for (const [taskId, afterTask] of Object.entries(after.tasks)) {
    if (afterTask.is_resolved || afterTask.is_effectively_deferred) {
      continue;
    }
    const beforeTask = getOwnRecordValue(before.tasks, taskId);
    if (
      beforeTask !== undefined &&
      beforeTask.unresolved_child_count > beforeTask.deferred_child_ids.length &&
      afterTask.unresolved_child_count > 0 &&
      afterTask.unresolved_child_count === afterTask.deferred_child_ids.length
    ) {
      stalledActiveParentTaskIds.push(taskId);
    }
  }
  stalledActiveParentTaskIds.sort(compareIds);

  const undelegatedLockedGateIds: EntityId[] = [];
  for (const [gateId, afterGate] of Object.entries(after.gates)) {
    if (afterGate.is_resolved) {
      continue;
    }
    const beforeGate = getOwnRecordValue(before.gates, gateId);
    if (beforeGate?.is_delegated && !afterGate.is_delegated) {
      undelegatedLockedGateIds.push(gateId);
    }
  }
  undelegatedLockedGateIds.sort(compareIds);

  const remainingActiveSharedTaskSet = new Set<EntityId>();
  if (found.type === "deliverable") {
    for (const edge of graph.edges.fulfills) {
      if (edge.deliverable_id !== entityId) {
        continue;
      }
      const afterTask = getOwnRecordValue(after.tasks, edge.task_id);
      if (afterTask !== undefined && !afterTask.is_resolved && !afterTask.is_effectively_deferred) {
        remainingActiveSharedTaskSet.add(edge.task_id);
      }
    }
  }
  const remainingActiveSharedTaskIds = [...remainingActiveSharedTaskSet].sort(compareIds);

  const hasActiveImpact =
    blockedActiveDependents.length > 0 ||
    stalledActiveDeliverableIds.length > 0 ||
    stalledActiveParentTaskIds.length > 0 ||
    undelegatedLockedGateIds.length > 0;

  return ok({
    newly_effectively_deferred_task_ids: newlyEffectivelyDeferredTaskIds,
    blocked_active_dependents: blockedActiveDependents,
    stalled_active_deliverable_ids: stalledActiveDeliverableIds,
    stalled_active_parent_task_ids: stalledActiveParentTaskIds,
    undelegated_locked_gate_ids: undelegatedLockedGateIds,
    remaining_active_shared_task_ids: remainingActiveSharedTaskIds,
    has_active_impact: hasActiveImpact,
  });
}

/**
 * Purely simulates setting `entity.status = "canceled"` on an unresolved Task
 * or Deliverable (including deferred items) without mutating `graph`.
 */
export function simulateCancellationImpact(
  graph: CasaOpsGraph,
  entityId: EntityId,
  today: IsoDate,
): Result<CancellationImpact, DomainError> {
  const validatedToday = validateIsoDate(today);
  if (!validatedToday.ok) {
    return validatedToday;
  }

  const found = getEntity(graph, entityId);
  if (found === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: entityId,
      message: `Entity "${entityId}" was not found.`,
    });
  }

  let simulatedGraph: CasaOpsGraph;
  if (found.type === "task") {
    if (isResolvedTask(found.entity)) {
      return err({
        code: "INVALID_STATUS_TRANSITION",
        entity_id: entityId,
        message: `Task "${entityId}" cannot be canceled from status "${found.entity.status}".`,
      });
    }
    const canceledTask: Task = { ...found.entity, status: "canceled" };
    simulatedGraph = {
      ...graph,
      tasks: cloneRecordWithValue(graph.tasks, entityId, canceledTask),
    };
  } else if (found.type === "deliverable") {
    if (isResolvedDeliverable(found.entity)) {
      return err({
        code: "INVALID_STATUS_TRANSITION",
        entity_id: entityId,
        message: `Deliverable "${entityId}" cannot be canceled from status "${found.entity.status}".`,
      });
    }
    const canceledDeliverable: Deliverable = { ...found.entity, status: "canceled" };
    simulatedGraph = {
      ...graph,
      deliverables: cloneRecordWithValue(graph.deliverables, entityId, canceledDeliverable),
    };
  } else {
    return err({
      code: "INVALID_STATUS_TRANSITION",
      entity_id: entityId,
      message: `Entity "${entityId}" of type "${found.type}" cannot be canceled.`,
    });
  }

  const derived = deriveBeforeAfter(graph, simulatedGraph, validatedToday.value);
  if (!derived.ok) {
    return derived;
  }
  const { before, after } = derived.value;

  const directDependentSet = new Set<EntityId>();
  for (const edge of graph.edges.depends_on) {
    if (edge.to_id === entityId) {
      directDependentSet.add(edge.from_id);
    }
  }
  const directDependentIds = [...directDependentSet].sort(compareIds);

  const directDependentsBecomingUnblockedIds: EntityId[] = [];
  const directDependentsRemainingBlockedIds: EntityId[] = [];
  const deferredDirectDependentIds: EntityId[] = [];

  for (const dependentId of directDependentIds) {
    if (dependentId === entityId) {
      continue;
    }
    const beforeDep = getBlockableDerived(before, dependentId);
    const afterDep = getBlockableDerived(after, dependentId);
    if (
      beforeDep === undefined ||
      afterDep === undefined ||
      beforeDep.is_resolved ||
      afterDep.is_resolved
    ) {
      continue;
    }
    if (beforeDep.is_effectively_deferred) {
      deferredDirectDependentIds.push(dependentId);
    } else if (beforeDep.is_blocked && !afterDep.is_blocked) {
      directDependentsBecomingUnblockedIds.push(dependentId);
    } else if (afterDep.is_blocked) {
      directDependentsRemainingBlockedIds.push(dependentId);
    }
  }

  const beforeTarget =
    found.type === "task"
      ? getOwnRecordValue(before.tasks, entityId)
      : getOwnRecordValue(before.deliverables, entityId);
  const transitiveDownstreamCount = beforeTarget?.blast_radius.total ?? 0;

  let parentTaskOutcome: ParentTaskCancelOutcome = "none";
  let parentTaskId: EntityId | null = null;
  let doneSiblingCount = 0;
  let canceledSiblingCount = 0;

  if (found.type === "task" && found.entity.parent_id !== null) {
    const parentTask = getOwnRecordValue(graph.tasks, found.entity.parent_id);
    if (parentTask !== undefined && !isResolvedTask(parentTask)) {
      const afterParent = getOwnRecordValue(after.tasks, parentTask.id);
      if (afterParent !== undefined) {
        parentTaskId = parentTask.id;
        doneSiblingCount = afterParent.done_child_count;
        canceledSiblingCount = afterParent.canceled_child_count;
        if (afterParent.unresolved_child_count === 0) {
          if (afterParent.is_ready_to_complete) {
            parentTaskOutcome = "ready_to_complete";
          } else if (doneSiblingCount === 0 && !afterParent.is_effectively_deferred) {
            parentTaskOutcome = "returned_to_leaf";
          }
        }
      }
    }
  }

  return ok({
    direct_dependents_becoming_unblocked_ids: directDependentsBecomingUnblockedIds,
    direct_dependents_remaining_blocked_ids: directDependentsRemainingBlockedIds,
    deferred_direct_dependent_ids: deferredDirectDependentIds,
    transitive_downstream_count: transitiveDownstreamCount,
    parent_task_outcome: parentTaskOutcome,
    parent_task_id: parentTaskId,
    done_sibling_count: doneSiblingCount,
    canceled_sibling_count: canceledSiblingCount,
  });
}

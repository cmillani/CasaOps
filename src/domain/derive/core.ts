import {
  getEffectiveUnresolvedDependencySources,
  type PrecedenceGraph,
  topologicalSortPrecedence,
} from "../gprec";
import {
  compareIds,
  type GraphIndex,
  getOwnRecordValue,
  isDeliveryExecutionType,
  isResolvedDeliverable,
  isResolvedGate,
  isResolvedTask,
  rankPriority,
  setOwnRecordValue,
} from "../graph";
import type {
  BlastRadius,
  BlockableEntityType,
  BlockingReason,
  CasaOpsGraph,
  DerivedBlockableBase,
  DerivedDeliverableState,
  DerivedGateState,
  DerivedTaskState,
  EntityId,
  IsoDate,
  Priority,
  RootBlocker,
  RootBlockerKind,
} from "../types";
import { createTaskRecurrenceDeriver, isRecurringTask } from "./recurrence";

export interface CoreDerivedState {
  readonly gates: Readonly<Record<EntityId, DerivedGateState>>;
  readonly deliverables: Readonly<Record<EntityId, DerivedDeliverableState>>;
  readonly tasks: Readonly<Record<EntityId, DerivedTaskState>>;
}

interface PriorityContribution {
  readonly priority: Priority;
  readonly source_id: EntityId;
}

const EMPTY_BLAST_RADIUS: BlastRadius = {
  total: 0,
  downstream_ids: [],
  immediately_unblocks_ids: [],
  partially_unblocks_ids: [],
};

function isBlockableNode(graph: CasaOpsGraph, id: EntityId): boolean {
  return (
    Object.hasOwn(graph.gates, id) ||
    Object.hasOwn(graph.deliverables, id) ||
    Object.hasOwn(graph.tasks, id)
  );
}

function buildTaskTopDownOrder(graph: CasaOpsGraph, index: GraphIndex): readonly EntityId[] {
  const allTasks = Object.values(graph.tasks).sort((a, b) => compareIds(a.id, b.id));
  const visited = new Set<EntityId>();
  const ordered: EntityId[] = [];

  const visitFrom = (rootId: EntityId): void => {
    const queue: EntityId[] = [rootId];
    visited.add(rootId);

    for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
      ordered.push(current);
      for (const childId of index.taskChildren.get(current) ?? []) {
        if (Object.hasOwn(graph.tasks, childId) && !visited.has(childId)) {
          visited.add(childId);
          queue.push(childId);
        }
      }
    }
  };

  for (const task of allTasks) {
    if (visited.has(task.id)) {
      continue;
    }
    if (task.parent_id === null || !Object.hasOwn(graph.tasks, task.parent_id)) {
      visitFrom(task.id);
    }
  }

  for (const task of allTasks) {
    if (!visited.has(task.id)) {
      visitFrom(task.id);
    }
  }

  return ordered;
}

function buildGatePostOrder(graph: CasaOpsGraph, index: GraphIndex): readonly EntityId[] {
  const allGates = Object.values(graph.gates).sort((a, b) => compareIds(a.id, b.id));
  const visited = new Set<EntityId>();
  const ordered: EntityId[] = [];

  const visitDfs = (gateId: EntityId): void => {
    visited.add(gateId);
    for (const childId of index.gateChildren.get(gateId) ?? []) {
      if (Object.hasOwn(graph.gates, childId) && !visited.has(childId)) {
        visitDfs(childId);
      }
    }
    ordered.push(gateId);
  };

  for (const gate of allGates) {
    if (visited.has(gate.id)) {
      continue;
    }
    if (gate.parent_id === null || !Object.hasOwn(graph.gates, gate.parent_id)) {
      visitDfs(gate.id);
    }
  }

  for (const gate of allGates) {
    if (!visited.has(gate.id)) {
      visitDfs(gate.id);
    }
  }

  return ordered;
}

function betterContribution(
  a: PriorityContribution | null,
  b: PriorityContribution | null,
  selfId: EntityId,
): PriorityContribution | null {
  if (a === null) {
    return b;
  }
  if (b === null) {
    return a;
  }

  const rankDiff = rankPriority(a.priority) - rankPriority(b.priority);
  if (rankDiff !== 0) {
    return rankDiff < 0 ? a : b;
  }

  const aIsOwn = a.source_id === selfId;
  const bIsOwn = b.source_id === selfId;
  if (aIsOwn !== bIsOwn) {
    return aIsOwn ? a : b;
  }

  return compareIds(a.source_id, b.source_id) <= 0 ? a : b;
}

function computeResolutionAndDeferral(
  graph: CasaOpsGraph,
  index: GraphIndex,
  taskTopDownOrder: readonly EntityId[],
): {
  readonly resolvedIds: ReadonlySet<EntityId>;
  readonly effectivelyDeferredIds: ReadonlySet<EntityId>;
  readonly deferredViaById: ReadonlyMap<EntityId, readonly EntityId[]>;
} {
  const resolvedIds = new Set<EntityId>();
  const effectivelyDeferredIds = new Set<EntityId>();
  const deferredViaById = new Map<EntityId, readonly EntityId[]>();

  for (const gate of Object.values(graph.gates)) {
    if (isResolvedGate(gate)) {
      resolvedIds.add(gate.id);
    }
    deferredViaById.set(gate.id, []);
  }

  for (const deliverable of Object.values(graph.deliverables)) {
    if (isResolvedDeliverable(deliverable)) {
      resolvedIds.add(deliverable.id);
    } else if (deliverable.status === "deferred") {
      effectivelyDeferredIds.add(deliverable.id);
    }
    deferredViaById.set(deliverable.id, []);
  }

  for (const task of Object.values(graph.tasks)) {
    if (isResolvedTask(task)) {
      resolvedIds.add(task.id);
    }
  }

  for (const taskId of taskTopDownOrder) {
    const task = getOwnRecordValue(graph.tasks, taskId);
    if (task === undefined || resolvedIds.has(taskId)) {
      deferredViaById.set(taskId, []);
      continue;
    }

    const causeSet = new Set<EntityId>();

    if (task.parent_id !== null) {
      const parent = getOwnRecordValue(graph.tasks, task.parent_id);
      if (
        parent !== undefined &&
        !resolvedIds.has(parent.id) &&
        effectivelyDeferredIds.has(parent.id)
      ) {
        if (parent.status === "deferred") {
          causeSet.add(parent.id);
        }
        for (const viaId of deferredViaById.get(parent.id) ?? []) {
          causeSet.add(viaId);
        }
      }
    }

    let hasActiveDeliverable = false;
    const deferredDeliverableIds: EntityId[] = [];
    for (const deliverableId of new Set(index.fulfillsDeliverables.get(taskId))) {
      const deliverable = getOwnRecordValue(graph.deliverables, deliverableId);
      if (deliverable === undefined) {
        continue;
      }
      if (deliverable.status === "planned" || deliverable.status === "in_progress") {
        hasActiveDeliverable = true;
      } else if (deliverable.status === "deferred") {
        deferredDeliverableIds.push(deliverableId);
      }
    }
    if (!hasActiveDeliverable) {
      for (const deliverableId of deferredDeliverableIds) {
        causeSet.add(deliverableId);
      }
    }

    const via = [...causeSet].sort(compareIds);
    deferredViaById.set(taskId, via);
    if (task.status === "deferred" || via.length > 0) {
      effectivelyDeferredIds.add(taskId);
    }
  }

  return { resolvedIds, effectivelyDeferredIds, deferredViaById };
}

function computeBlocking(
  graph: CasaOpsGraph,
  index: GraphIndex,
  resolvedIds: ReadonlySet<EntityId>,
  taskTopDownOrder: readonly EntityId[],
  today: IsoDate,
): {
  readonly blockedIds: ReadonlySet<EntityId>;
  readonly blockingReasonsById: ReadonlyMap<EntityId, readonly BlockingReason[]>;
} {
  const blockedIds = new Set<EntityId>();
  const blockingReasonsById = new Map<EntityId, readonly BlockingReason[]>();

  const collectDirectDependsOn = (nodeId: EntityId, reasons: BlockingReason[]): void => {
    for (const targetId of new Set(index.dependsOnTargets.get(nodeId))) {
      if (isBlockableNode(graph, targetId) && !resolvedIds.has(targetId)) {
        reasons.push({ kind: "depends_on", source_id: targetId });
      }
    }
  };

  for (const gate of Object.values(graph.gates)) {
    if (resolvedIds.has(gate.id)) {
      blockingReasonsById.set(gate.id, []);
      continue;
    }

    const reasons: BlockingReason[] = [];
    collectDirectDependsOn(gate.id, reasons);
    if (gate.unlock_date !== null && gate.unlock_date > today) {
      reasons.push({
        kind: "unlock_date",
        gate_id: gate.id,
        unlock_date: gate.unlock_date,
      });
    }
    blockingReasonsById.set(gate.id, reasons);
    if (reasons.length > 0) {
      blockedIds.add(gate.id);
    }
  }

  for (const deliverable of Object.values(graph.deliverables)) {
    if (resolvedIds.has(deliverable.id)) {
      blockingReasonsById.set(deliverable.id, []);
      continue;
    }

    const reasons: BlockingReason[] = [];
    collectDirectDependsOn(deliverable.id, reasons);
    blockingReasonsById.set(deliverable.id, reasons);
    if (reasons.length > 0) {
      blockedIds.add(deliverable.id);
    }
  }

  for (const taskId of taskTopDownOrder) {
    const task = getOwnRecordValue(graph.tasks, taskId);
    if (task === undefined || resolvedIds.has(taskId)) {
      blockingReasonsById.set(taskId, []);
      continue;
    }

    const reasons: BlockingReason[] = [];
    collectDirectDependsOn(taskId, reasons);

    const visitedAncestors = new Set<EntityId>([taskId]);
    let ancestorId = task.parent_id;
    while (ancestorId !== null && !visitedAncestors.has(ancestorId)) {
      visitedAncestors.add(ancestorId);
      const ancestor = getOwnRecordValue(graph.tasks, ancestorId);
      if (ancestor === undefined) {
        break;
      }
      if (blockedIds.has(ancestorId)) {
        reasons.push({ kind: "inherited_from_parent_task", ancestor_id: ancestorId });
      }
      ancestorId = ancestor.parent_id;
    }

    for (const deliverableId of new Set(index.fulfillsDeliverables.get(taskId))) {
      if (blockedIds.has(deliverableId)) {
        reasons.push({ kind: "inherited_from_deliverable", deliverable_id: deliverableId });
      }
    }

    blockingReasonsById.set(taskId, reasons);
    if (reasons.length > 0) {
      blockedIds.add(taskId);
    }
  }

  return { blockedIds, blockingReasonsById };
}

function getOwnPriority(graph: CasaOpsGraph, nodeId: EntityId): Priority | null {
  const gate = getOwnRecordValue(graph.gates, nodeId);
  if (gate !== undefined) {
    return gate.priority;
  }
  const deliverable = getOwnRecordValue(graph.deliverables, nodeId);
  if (deliverable !== undefined) {
    return deliverable.priority;
  }
  const task = getOwnRecordValue(graph.tasks, nodeId);
  return task !== undefined ? task.priority : null;
}

function computeEffectivePriorities(
  graph: CasaOpsGraph,
  index: GraphIndex,
  gprec: PrecedenceGraph,
  resolvedIds: ReadonlySet<EntityId>,
  effectivelyDeferredIds: ReadonlySet<EntityId>,
): {
  readonly effectivePriorityById: ReadonlyMap<EntityId, Priority>;
  readonly prioritySourceById: ReadonlyMap<EntityId, EntityId | null>;
  readonly inheritedPriorityIds: ReadonlySet<EntityId>;
} {
  const ownContribution = (nodeId: EntityId): PriorityContribution | null => {
    if (effectivelyDeferredIds.has(nodeId)) {
      return null;
    }
    const ownPriority = getOwnPriority(graph, nodeId);
    return ownPriority === null ? null : { priority: ownPriority, source_id: nodeId };
  };

  const topoOrder = topologicalSortPrecedence(gprec) ?? gprec.nodes;
  const reverseTopo = [...topoOrder].reverse();

  // Pass 1: Reverse G_prec topological order (includes gate_parent_of)
  const pass1 = new Map<EntityId, PriorityContribution | null>();
  for (const nodeId of reverseTopo) {
    if (resolvedIds.has(nodeId)) {
      continue;
    }
    let best = ownContribution(nodeId);
    if (!isRecurringTask(graph, nodeId)) {
      const isDeferred = effectivelyDeferredIds.has(nodeId);
      for (const edge of gprec.outgoing.get(nodeId) ?? []) {
        if (
          resolvedIds.has(edge.to_id) ||
          edge.relation === "inherited_blocking" ||
          isRecurringTask(graph, edge.to_id) ||
          (edge.relation === "advances" && isDeferred)
        ) {
          continue;
        }
        best = betterContribution(best, pass1.get(edge.to_id) ?? null, nodeId);
      }
    }
    pass1.set(nodeId, best);
  }

  // Upward Gate forest rollup (post-order on Gate forest)
  const rolledGate = new Map<EntityId, PriorityContribution | null>();
  for (const gateId of buildGatePostOrder(graph, index)) {
    if (resolvedIds.has(gateId)) {
      continue;
    }
    let best = pass1.get(gateId) ?? null;
    for (const childId of index.gateChildren.get(gateId) ?? []) {
      if (Object.hasOwn(graph.gates, childId) && !resolvedIds.has(childId)) {
        best = betterContribution(best, rolledGate.get(childId) ?? null, gateId);
      }
    }
    rolledGate.set(gateId, best);
  }

  // Pass 2: Reverse G_prec topological order strictly excluding gate_parent_of
  const pass2 = new Map<EntityId, PriorityContribution | null>();
  for (const nodeId of reverseTopo) {
    if (resolvedIds.has(nodeId)) {
      continue;
    }
    const isGate = Object.hasOwn(graph.gates, nodeId);
    let best = isGate ? (rolledGate.get(nodeId) ?? null) : ownContribution(nodeId);
    if (!isRecurringTask(graph, nodeId)) {
      const isDeferred = effectivelyDeferredIds.has(nodeId);
      for (const edge of gprec.outgoing.get(nodeId) ?? []) {
        if (
          resolvedIds.has(edge.to_id) ||
          edge.relation === "inherited_blocking" ||
          edge.relation === "gate_parent_of" ||
          isRecurringTask(graph, edge.to_id) ||
          (edge.relation === "advances" && isDeferred)
        ) {
          continue;
        }
        best = betterContribution(best, pass2.get(edge.to_id) ?? null, nodeId);
      }
    }
    pass2.set(nodeId, best);
  }

  // Finalization
  const effectivePriorityById = new Map<EntityId, Priority>();
  const prioritySourceById = new Map<EntityId, EntityId | null>();
  const inheritedPriorityIds = new Set<EntityId>();

  for (const nodeId of index.blockableIds) {
    const ownPriority = getOwnPriority(graph, nodeId);
    if (resolvedIds.has(nodeId)) {
      effectivePriorityById.set(nodeId, ownPriority ?? "P3");
      prioritySourceById.set(nodeId, null);
      continue;
    }

    const result = pass2.get(nodeId) ?? null;
    const effectivePriority = result !== null ? result.priority : (ownPriority ?? "P3");
    const prioritySourceId = result !== null ? result.source_id : null;

    effectivePriorityById.set(nodeId, effectivePriority);
    prioritySourceById.set(nodeId, prioritySourceId);

    if (
      prioritySourceId !== null &&
      prioritySourceId !== nodeId &&
      (ownPriority === null ||
        rankPriority(effectivePriority) < rankPriority(ownPriority) ||
        effectivelyDeferredIds.has(nodeId))
    ) {
      inheritedPriorityIds.add(nodeId);
    }
  }

  return {
    effectivePriorityById,
    prioritySourceById,
    inheritedPriorityIds,
  };
}

function computeRootBlockers(
  graph: CasaOpsGraph,
  index: GraphIndex,
  resolvedIds: ReadonlySet<EntityId>,
  effectivelyDeferredIds: ReadonlySet<EntityId>,
  blockedIds: ReadonlySet<EntityId>,
  effectivePriorityById: ReadonlyMap<EntityId, Priority>,
  today: IsoDate,
): {
  readonly rootBlockersById: ReadonlyMap<EntityId, readonly RootBlocker[]>;
  readonly dateOnlyWaitIds: ReadonlySet<EntityId>;
} {
  const effectiveSourcesCache = new Map<EntityId, readonly EntityId[]>();
  const getEffectiveSources = (nodeId: EntityId): readonly EntityId[] => {
    let cached = effectiveSourcesCache.get(nodeId);
    if (cached === undefined) {
      cached = getEffectiveUnresolvedDependencySources(graph, index, nodeId);
      effectiveSourcesCache.set(nodeId, cached);
    }
    return cached;
  };

  const rootBlockersById = new Map<EntityId, readonly RootBlocker[]>();
  const dateOnlyWaitIds = new Set<EntityId>();

  for (const nodeId of index.blockableIds) {
    if (!blockedIds.has(nodeId)) {
      rootBlockersById.set(nodeId, []);
      continue;
    }

    const dedup = new Map<string, RootBlocker>();
    const emit = (
      id: EntityId,
      entityType: BlockableEntityType,
      kind: RootBlockerKind,
      unlockDate: IsoDate | null,
    ): void => {
      const key = `${id}\0${kind}`;
      if (!dedup.has(key)) {
        dedup.set(key, {
          node_id: id,
          entity_type: entityType,
          kind,
          unlock_date: unlockDate,
        });
      }
    };

    const selfGate = getOwnRecordValue(graph.gates, nodeId);
    if (selfGate !== undefined && selfGate.unlock_date !== null && selfGate.unlock_date > today) {
      emit(nodeId, "gate", "unlock_date", selfGate.unlock_date);
    }

    const visited = new Set<EntityId>([nodeId]);
    const visit = (u: EntityId): void => {
      if (visited.has(u) || resolvedIds.has(u)) {
        return;
      }
      visited.add(u);

      const gate = getOwnRecordValue(graph.gates, u);
      const deliverable = gate === undefined ? getOwnRecordValue(graph.deliverables, u) : undefined;
      const task =
        gate === undefined && deliverable === undefined
          ? getOwnRecordValue(graph.tasks, u)
          : undefined;
      const entityType: BlockableEntityType | null =
        gate !== undefined
          ? "gate"
          : deliverable !== undefined
            ? "deliverable"
            : task !== undefined
              ? "task"
              : null;

      if (entityType === null) {
        return;
      }

      if (effectivelyDeferredIds.has(u)) {
        emit(u, entityType, "deferred_dependency", null);
        return;
      }

      const sources = getEffectiveSources(u);
      if (gate !== undefined && gate.unlock_date !== null && gate.unlock_date > today) {
        emit(u, "gate", "unlock_date", gate.unlock_date);
        for (const src of sources) {
          visit(src);
        }
        return;
      }

      if (sources.length > 0) {
        for (const src of sources) {
          visit(src);
        }
        return;
      }

      // Unblocked node: recurse through containment/fulfillment children if any
      if (task !== undefined) {
        const unresolvedChildren = (index.taskChildren.get(u) ?? []).filter(
          (childId) => Object.hasOwn(graph.tasks, childId) && !resolvedIds.has(childId),
        );
        if (unresolvedChildren.length > 0) {
          for (const childId of unresolvedChildren) {
            visit(childId);
          }
          return;
        }
        emit(
          u,
          "task",
          task.ball_in_court === "external" ? "external_task" : "actionable_task",
          null,
        );
        return;
      }

      if (deliverable !== undefined) {
        const unresolvedFulfills = (index.fulfillsTasks.get(u) ?? []).filter(
          (taskId) => Object.hasOwn(graph.tasks, taskId) && !resolvedIds.has(taskId),
        );
        if (unresolvedFulfills.length > 0) {
          for (const taskId of unresolvedFulfills) {
            visit(taskId);
          }
          return;
        }
        emit(u, "deliverable", "actionable_task", null);
        return;
      }

      const lockedSubGates = (index.gateChildren.get(u) ?? []).filter(
        (childId) => Object.hasOwn(graph.gates, childId) && !resolvedIds.has(childId),
      );
      if (lockedSubGates.length > 0) {
        for (const childId of lockedSubGates) {
          visit(childId);
        }
        return;
      }
      emit(u, "gate", "gate", null);
    };

    for (const src of getEffectiveSources(nodeId)) {
      visit(src);
    }

    const rootBlockers = [...dedup.values()].sort((a, b) => {
      const aIsDate = a.kind === "unlock_date" ? 1 : 0;
      const bIsDate = b.kind === "unlock_date" ? 1 : 0;
      if (aIsDate !== bIsDate) {
        return aIsDate - bIsDate;
      }
      const aRank = rankPriority(effectivePriorityById.get(a.node_id) ?? "P3");
      const bRank = rankPriority(effectivePriorityById.get(b.node_id) ?? "P3");
      if (aRank !== bRank) {
        return aRank - bRank;
      }
      return compareIds(a.node_id, b.node_id) || compareIds(a.kind, b.kind);
    });

    rootBlockersById.set(nodeId, rootBlockers);
    if (rootBlockers.length > 0 && rootBlockers.every((rb) => rb.kind === "unlock_date")) {
      dateOnlyWaitIds.add(nodeId);
    }
  }

  return { rootBlockersById, dateOnlyWaitIds };
}

function computeBlastRadiusMap(
  graph: CasaOpsGraph,
  index: GraphIndex,
  gprec: PrecedenceGraph,
  resolvedIds: ReadonlySet<EntityId>,
  effectivelyDeferredIds: ReadonlySet<EntityId>,
  blockedIds: ReadonlySet<EntityId>,
  today: IsoDate,
): ReadonlyMap<EntityId, BlastRadius> {
  const blastRadiusById = new Map<EntityId, BlastRadius>();

  for (const nodeId of index.blockableIds) {
    if (resolvedIds.has(nodeId)) {
      blastRadiusById.set(nodeId, EMPTY_BLAST_RADIUS);
      continue;
    }

    const visited = new Set<EntityId>([nodeId]);
    const queue: EntityId[] = [nodeId];

    for (let u = queue.shift(); u !== undefined; u = queue.shift()) {
      const uDeferred = effectivelyDeferredIds.has(u);
      for (const edge of gprec.outgoing.get(u) ?? []) {
        const v = edge.to_id;
        if (resolvedIds.has(v) || (edge.relation === "advances" && uDeferred)) {
          continue;
        }
        if (!visited.has(v)) {
          visited.add(v);
          queue.push(v);
        }
      }
    }

    const downstreamIds: EntityId[] = [];
    for (const candidateId of visited) {
      if (
        candidateId !== nodeId &&
        !resolvedIds.has(candidateId) &&
        !effectivelyDeferredIds.has(candidateId)
      ) {
        downstreamIds.push(candidateId);
      }
    }
    downstreamIds.sort(compareIds);

    if (downstreamIds.length === 0) {
      blastRadiusById.set(nodeId, EMPTY_BLAST_RADIUS);
      continue;
    }

    const hypoBlockedCache = new Map<EntityId, boolean>();
    const evaluating = new Set<EntityId>();

    const isBlockedWithoutNode = (targetId: EntityId): boolean => {
      if (targetId === nodeId || resolvedIds.has(targetId)) {
        return false;
      }
      const cached = hypoBlockedCache.get(targetId);
      if (cached !== undefined) {
        return cached;
      }
      if (evaluating.has(targetId)) {
        return false;
      }
      evaluating.add(targetId);

      let blocked = false;
      for (const depTarget of index.dependsOnTargets.get(targetId) ?? []) {
        if (
          depTarget !== nodeId &&
          isBlockableNode(graph, depTarget) &&
          !resolvedIds.has(depTarget)
        ) {
          blocked = true;
          break;
        }
      }

      if (!blocked) {
        const gate = getOwnRecordValue(graph.gates, targetId);
        if (gate !== undefined) {
          blocked = gate.unlock_date !== null && gate.unlock_date > today;
        } else {
          const task = getOwnRecordValue(graph.tasks, targetId);
          if (task !== undefined) {
            for (const deliverableId of index.fulfillsDeliverables.get(targetId) ?? []) {
              if (isBlockedWithoutNode(deliverableId)) {
                blocked = true;
                break;
              }
            }
            if (!blocked) {
              const visitedAncestors = new Set<EntityId>([targetId]);
              let ancestorId = task.parent_id;
              while (ancestorId !== null && !visitedAncestors.has(ancestorId)) {
                visitedAncestors.add(ancestorId);
                const ancestor = getOwnRecordValue(graph.tasks, ancestorId);
                if (ancestor === undefined) {
                  break;
                }
                if (isBlockedWithoutNode(ancestorId)) {
                  blocked = true;
                  break;
                }
                ancestorId = ancestor.parent_id;
              }
            }
          }
        }
      }

      evaluating.delete(targetId);
      hypoBlockedCache.set(targetId, blocked);
      return blocked;
    };

    const immediatelyUnblocksIds: EntityId[] = [];
    const partiallyUnblocksIds: EntityId[] = [];

    for (const downstreamId of downstreamIds) {
      if (blockedIds.has(downstreamId) && !isBlockedWithoutNode(downstreamId)) {
        immediatelyUnblocksIds.push(downstreamId);
      } else {
        partiallyUnblocksIds.push(downstreamId);
      }
    }

    blastRadiusById.set(nodeId, {
      total: downstreamIds.length,
      downstream_ids: downstreamIds,
      immediately_unblocks_ids: immediatelyUnblocksIds,
      partially_unblocks_ids: partiallyUnblocksIds,
    });
  }

  return blastRadiusById;
}

export function deriveCoreState(
  graph: CasaOpsGraph,
  index: GraphIndex,
  gprec: PrecedenceGraph,
  today: IsoDate,
): CoreDerivedState {
  const taskTopDownOrder = buildTaskTopDownOrder(graph, index);

  const { resolvedIds, effectivelyDeferredIds, deferredViaById } = computeResolutionAndDeferral(
    graph,
    index,
    taskTopDownOrder,
  );

  const { blockedIds, blockingReasonsById } = computeBlocking(
    graph,
    index,
    resolvedIds,
    taskTopDownOrder,
    today,
  );

  const { effectivePriorityById, prioritySourceById, inheritedPriorityIds } =
    computeEffectivePriorities(graph, index, gprec, resolvedIds, effectivelyDeferredIds);

  const { rootBlockersById, dateOnlyWaitIds } = computeRootBlockers(
    graph,
    index,
    resolvedIds,
    effectivelyDeferredIds,
    blockedIds,
    effectivePriorityById,
    today,
  );

  const blastRadiusById = computeBlastRadiusMap(
    graph,
    index,
    gprec,
    resolvedIds,
    effectivelyDeferredIds,
    blockedIds,
    today,
  );

  const buildBase = (id: EntityId): DerivedBlockableBase => ({
    id,
    is_resolved: resolvedIds.has(id),
    is_effectively_deferred: effectivelyDeferredIds.has(id),
    deferred_via_ids: deferredViaById.get(id) ?? [],
    is_blocked: blockedIds.has(id),
    blocking_reasons: blockingReasonsById.get(id) ?? [],
    root_blockers: rootBlockersById.get(id) ?? [],
    is_date_only_wait: dateOnlyWaitIds.has(id),
    effective_priority: effectivePriorityById.get(id) ?? "P3",
    priority_source_id: prioritySourceById.get(id) ?? null,
    is_priority_inherited: inheritedPriorityIds.has(id),
    blast_radius: blastRadiusById.get(id) ?? EMPTY_BLAST_RADIUS,
  });

  const isActiveUnblockedTask = (taskId: EntityId): boolean => {
    const task = getOwnRecordValue(graph.tasks, taskId);
    return (
      task !== undefined &&
      (task.status === "todo" || task.status === "in_progress") &&
      !effectivelyDeferredIds.has(taskId) &&
      !blockedIds.has(taskId)
    );
  };

  // Assemble DerivedGateState
  const gates: Record<EntityId, DerivedGateState> = {};
  for (const gate of Object.values(graph.gates).sort((a, b) => compareIds(a.id, b.id))) {
    const base = buildBase(gate.id);

    let unlockedSubGateCount = 0;
    let lockedSubGateCount = 0;
    for (const childId of new Set(index.gateChildren.get(gate.id))) {
      const childGate = getOwnRecordValue(graph.gates, childId);
      if (childGate === undefined) {
        continue;
      }
      if (childGate.status === "unlocked") {
        unlockedSubGateCount += 1;
      } else {
        lockedSubGateCount += 1;
      }
    }

    const isRollupUmbrella = unlockedSubGateCount + lockedSubGateCount >= 1;
    const isReadyToUnlock =
      gate.status === "locked" &&
      !base.is_blocked &&
      ((isRollupUmbrella && lockedSubGateCount === 0) ||
        (!isRollupUmbrella &&
          gate.ball_in_court === "none" &&
          gate.unlock_date !== null &&
          gate.unlock_date <= today));

    const delegatedSet = new Set<EntityId>();
    const visitedGateAncestors = new Set<EntityId>();
    let currentGateId: EntityId | null = gate.id;
    while (currentGateId !== null && !visitedGateAncestors.has(currentGateId)) {
      visitedGateAncestors.add(currentGateId);
      for (const taskId of index.advancesTasks.get(currentGateId) ?? []) {
        if (isActiveUnblockedTask(taskId)) {
          delegatedSet.add(taskId);
        }
      }
      const parentId: EntityId | null =
        getOwnRecordValue(graph.gates, currentGateId)?.parent_id ?? null;
      currentGateId = parentId !== null && Object.hasOwn(graph.gates, parentId) ? parentId : null;
    }
    const delegatedToTaskIds = [...delegatedSet].sort(compareIds);

    const isDelegated =
      gate.status === "locked" &&
      !base.is_blocked &&
      lockedSubGateCount === 0 &&
      !isReadyToUnlock &&
      delegatedToTaskIds.length > 0;

    setOwnRecordValue(gates, gate.id, {
      ...base,
      unlocked_sub_gate_count: unlockedSubGateCount,
      locked_sub_gate_count: lockedSubGateCount,
      delegated_to_task_ids: delegatedToTaskIds,
      is_delegated: isDelegated,
      is_ready_to_unlock: isReadyToUnlock,
      is_rollup_umbrella: isRollupUmbrella,
    });
  }

  // Assemble DerivedDeliverableState
  const deliverables: Record<EntityId, DerivedDeliverableState> = {};
  for (const deliverable of Object.values(graph.deliverables).sort((a, b) =>
    compareIds(a.id, b.id),
  )) {
    const base = buildBase(deliverable.id);

    let doneDeliveryTaskCount = 0;
    let donePrepTaskCount = 0;
    let canceledFulfillsCount = 0;
    let unresolvedFulfillsCount = 0;
    const deferredFulfillsSet = new Set<EntityId>();

    for (const taskId of new Set(index.fulfillsTasks.get(deliverable.id))) {
      const task = getOwnRecordValue(graph.tasks, taskId);
      if (task === undefined) {
        continue;
      }
      if (task.status === "done") {
        if (isDeliveryExecutionType(task.execution_type)) {
          doneDeliveryTaskCount += 1;
        } else {
          donePrepTaskCount += 1;
        }
      } else if (task.status === "canceled") {
        canceledFulfillsCount += 1;
      } else {
        unresolvedFulfillsCount += 1;
        if (effectivelyDeferredIds.has(taskId)) {
          deferredFulfillsSet.add(taskId);
        }
      }
    }

    const isReadyToComplete =
      !base.is_resolved &&
      !base.is_effectively_deferred &&
      !base.is_blocked &&
      unresolvedFulfillsCount === 0 &&
      doneDeliveryTaskCount >= 1;

    setOwnRecordValue(deliverables, deliverable.id, {
      ...base,
      done_delivery_task_count: doneDeliveryTaskCount,
      done_prep_task_count: donePrepTaskCount,
      canceled_fulfills_count: canceledFulfillsCount,
      unresolved_fulfills_count: unresolvedFulfillsCount,
      deferred_fulfills_ids: [...deferredFulfillsSet].sort(compareIds),
      is_ready_to_complete: isReadyToComplete,
    });
  }

  // Assemble DerivedTaskState
  const deriveRecurrence = createTaskRecurrenceDeriver(graph, today);
  const tasks: Record<EntityId, DerivedTaskState> = {};
  for (const task of Object.values(graph.tasks).sort((a, b) => compareIds(a.id, b.id))) {
    const base = buildBase(task.id);
    let doneChildCount = 0;
    let canceledChildCount = 0;
    let unresolvedChildCount = 0;
    const deferredChildSet = new Set<EntityId>();
    for (const childId of new Set(index.taskChildren.get(task.id))) {
      const child = getOwnRecordValue(graph.tasks, childId);
      if (child === undefined) continue;
      if (child.status === "done") doneChildCount += 1;
      else if (child.status === "canceled") canceledChildCount += 1;
      else {
        unresolvedChildCount += 1;
        if (effectivelyDeferredIds.has(childId)) deferredChildSet.add(childId);
      }
    }
    let overduePushedGateIds: readonly EntityId[] = [];
    if (isActiveUnblockedTask(task.id)) {
      const overdueSet = new Set<EntityId>();
      const visitedGates = new Set<EntityId>();
      const queue: EntityId[] = [];
      for (const gateId of index.advancesGates.get(task.id) ?? []) {
        const gate = getOwnRecordValue(graph.gates, gateId);
        if (gate !== undefined && gate.status === "locked" && !visitedGates.has(gateId)) {
          visitedGates.add(gateId);
          queue.push(gateId);
        }
      }
      for (
        let currentGateId = queue.shift();
        currentGateId !== undefined;
        currentGateId = queue.shift()
      ) {
        const currentGate = getOwnRecordValue(graph.gates, currentGateId);
        if (currentGate === undefined) continue;
        if (currentGate.follow_up_date !== null && currentGate.follow_up_date <= today) {
          overdueSet.add(currentGateId);
        }
        for (const subGateId of index.gateChildren.get(currentGateId) ?? []) {
          const subGate = getOwnRecordValue(graph.gates, subGateId);
          if (
            subGate !== undefined &&
            subGate.status === "locked" &&
            !visitedGates.has(subGateId)
          ) {
            visitedGates.add(subGateId);
            queue.push(subGateId);
          }
        }
      }
      overduePushedGateIds = [...overdueSet].sort(compareIds);
    }
    const isReadyToComplete =
      !base.is_resolved &&
      !base.is_effectively_deferred &&
      !base.is_blocked &&
      unresolvedChildCount === 0 &&
      doneChildCount >= 1;
    setOwnRecordValue(tasks, task.id, {
      ...base,
      done_child_count: doneChildCount,
      canceled_child_count: canceledChildCount,
      unresolved_child_count: unresolvedChildCount,
      deferred_child_ids: [...deferredChildSet].sort(compareIds),
      overdue_pushed_gate_ids: overduePushedGateIds,
      is_ready_to_complete: isReadyToComplete,
      ...deriveRecurrence(task, base),
    });
  }
  return { gates, deliverables, tasks };
}

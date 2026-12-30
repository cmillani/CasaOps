import { buildPrecedenceGraph } from "../gprec";
import {
  buildGraphIndex,
  compareIds,
  type GraphIndex,
  getEntity,
  getOwnRecordValue,
  isBlockableType,
  isResolvedNode,
  isResolvedTask,
  rankPriority,
  setOwnRecordValue,
} from "../graph";
import { err, ok, type Result } from "../result";
import type {
  BlockableEntityType,
  BundleRollup,
  CasaOpsGraph,
  DerivedBlockableBase,
  DerivedGraphState,
  DomainError,
  EntityId,
  NodeLineage,
  Priority,
  SpaceRollup,
} from "../types";
import type { CoreDerivedState } from "./core";
import { tallyRecurringTasks } from "./recurrence";

function collectSpaceSubtreeIds(index: GraphIndex, rootSpaceId: EntityId): ReadonlySet<EntityId> {
  const subtree = new Set<EntityId>([rootSpaceId]);
  const queue: EntityId[] = [rootSpaceId];

  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    for (const childId of index.spaceChildren.get(current) ?? []) {
      if (!subtree.has(childId)) {
        subtree.add(childId);
        queue.push(childId);
      }
    }
  }

  return subtree;
}

function isBlockableNode(graph: CasaOpsGraph, id: EntityId): boolean {
  return (
    Object.hasOwn(graph.gates, id) ||
    Object.hasOwn(graph.deliverables, id) ||
    Object.hasOwn(graph.tasks, id)
  );
}

/**
 * Computes deduplicated progress rollups for every Space across its descendant Space subtree.
 */
export function computeSpaceRollups(
  graph: CasaOpsGraph,
  index: GraphIndex,
  core: CoreDerivedState,
): Readonly<Record<EntityId, SpaceRollup>> {
  const rollups: Record<EntityId, SpaceRollup> = {};
  const sortedSpaces = Object.values(graph.spaces).sort((a, b) => compareIds(a.id, b.id));

  for (const space of sortedSpaces) {
    const subtree = collectSpaceSubtreeIds(index, space.id);
    const candidateIds = new Set<EntityId>();
    const recurringTaskIds = new Set<EntityId>();

    for (const spaceId of subtree) {
      for (const entityId of index.spaceEntities.get(spaceId) ?? []) {
        if (Object.hasOwn(graph.deliverables, entityId)) {
          candidateIds.add(entityId);
          continue;
        }

        const task = getOwnRecordValue(graph.tasks, entityId);
        if (task === undefined) {
          continue;
        }

        if (task.recurrence !== null) {
          recurringTaskIds.add(entityId);
          continue;
        }

        // Top-level standalone Task: 0 FULFILLS edges AND parent_id is null or not linked to any space in S
        const fulfillsCount = index.fulfillsDeliverables.get(entityId)?.length ?? 0;
        if (fulfillsCount > 0) {
          continue;
        }

        if (task.parent_id !== null) {
          const parentSpaces = index.entitySpaces.get(task.parent_id) ?? [];
          const parentInSubtree = parentSpaces.some((parentSpaceId) => subtree.has(parentSpaceId));
          if (parentInSubtree) {
            continue;
          }
        }

        candidateIds.add(entityId);
      }

      for (const fixtureId of index.spaceFixtures.get(spaceId) ?? []) {
        for (const taskId of index.fixtureTargetTasks.get(fixtureId) ?? []) {
          const task = getOwnRecordValue(graph.tasks, taskId);
          if (task !== undefined && task.recurrence !== null) {
            recurringTaskIds.add(taskId);
          }
        }
      }
    }

    let done = 0;
    let active = 0;
    let deferred = 0;
    let canceled = 0;

    for (const candidateId of candidateIds) {
      const deliverable = getOwnRecordValue(graph.deliverables, candidateId);
      if (deliverable !== undefined) {
        if (deliverable.status === "done") {
          done += 1;
        } else if (deliverable.status === "canceled") {
          canceled += 1;
        } else {
          const derived = getOwnRecordValue(core.deliverables, candidateId);
          if (derived?.is_effectively_deferred) {
            deferred += 1;
          } else {
            active += 1;
          }
        }
        continue;
      }

      const task = getOwnRecordValue(graph.tasks, candidateId);
      if (task !== undefined) {
        if (task.status === "done") {
          done += 1;
        } else if (task.status === "canceled") {
          canceled += 1;
        } else {
          const derived = getOwnRecordValue(core.tasks, candidateId);
          if (derived?.is_effectively_deferred) {
            deferred += 1;
          } else {
            active += 1;
          }
        }
      }
    }

    const recurringCounts = tallyRecurringTasks(recurringTaskIds, graph, core.tasks);

    setOwnRecordValue(rollups, space.id, {
      space_id: space.id,
      done,
      active,
      deferred,
      canceled,
      has_active_or_done: active + done > 0,
      ...recurringCounts,
    });
  }

  return rollups;
}

/**
 * Computes deduplicated progress and effective priority rollups for every Bundle.
 */
export function computeBundleRollups(
  graph: CasaOpsGraph,
  index: GraphIndex,
  core: CoreDerivedState,
): Readonly<Record<EntityId, BundleRollup>> {
  const rollups: Record<EntityId, BundleRollup> = {};
  const sortedBundles = Object.values(graph.bundles).sort((a, b) => compareIds(a.id, b.id));

  for (const bundle of sortedBundles) {
    const memberIds = new Set<EntityId>(index.bundleEntities.get(bundle.id) ?? []);
    const recurringTaskIds = new Set<EntityId>();

    let done = 0;
    let active = 0;
    let deferred = 0;
    let canceled = 0;
    let bestPriority: Priority | null = null;

    const considerActivePriority = (priority: Priority): void => {
      if (bestPriority === null || rankPriority(priority) < rankPriority(bestPriority)) {
        bestPriority = priority;
      }
    };

    for (const memberId of memberIds) {
      const deliverable = getOwnRecordValue(graph.deliverables, memberId);
      if (deliverable !== undefined) {
        if (deliverable.status === "done") {
          done += 1;
        } else if (deliverable.status === "canceled") {
          canceled += 1;
        } else {
          const derived = getOwnRecordValue(core.deliverables, memberId);
          if (derived?.is_effectively_deferred) {
            deferred += 1;
          } else {
            active += 1;
            considerActivePriority(derived?.effective_priority ?? deliverable.priority);
          }
        }
        continue;
      }

      const task = getOwnRecordValue(graph.tasks, memberId);
      if (task !== undefined) {
        if (task.recurrence !== null) {
          recurringTaskIds.add(memberId);
          continue;
        }
        if (task.status === "done") {
          done += 1;
        } else if (task.status === "canceled") {
          canceled += 1;
        } else {
          const derived = getOwnRecordValue(core.tasks, memberId);
          if (derived?.is_effectively_deferred) {
            deferred += 1;
          } else {
            active += 1;
            considerActivePriority(derived?.effective_priority ?? task.priority);
          }
        }
      }
    }

    const recurringCounts = tallyRecurringTasks(recurringTaskIds, graph, core.tasks);

    setOwnRecordValue(rollups, bundle.id, {
      bundle_id: bundle.id,
      done,
      active,
      deferred,
      canceled,
      has_active_or_done: active + done > 0,
      effective_priority: bestPriority,
      ...recurringCounts,
    });
  }

  return rollups;
}

function getDerivedBlockable(
  derived: DerivedGraphState,
  entityType: BlockableEntityType,
  nodeId: EntityId,
): DerivedBlockableBase | undefined {
  switch (entityType) {
    case "gate":
      return getOwnRecordValue(derived.gates, nodeId);
    case "deliverable":
      return getOwnRecordValue(derived.deliverables, nodeId);
    case "task":
      return getOwnRecordValue(derived.tasks, nodeId);
  }
}

function isNodeEffectivelyDeferred(derived: DerivedGraphState, id: EntityId): boolean {
  const node =
    getOwnRecordValue(derived.gates, id) ??
    getOwnRecordValue(derived.deliverables, id) ??
    getOwnRecordValue(derived.tasks, id);
  return node?.is_effectively_deferred ?? false;
}

/**
 * Computes upstream blockers, FULFILLS execution steps, and downstream direct/transitive
 * dependents for any blockable node (Gate, Deliverable, or Task).
 */
export function getNodeLineage(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  nodeId: EntityId,
  options?: { readonly include_resolved?: boolean },
): Result<NodeLineage, DomainError> {
  const found = getEntity(graph, nodeId);
  if (found === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: nodeId,
      message: `Entity "${nodeId}" was not found in the graph.`,
    });
  }

  if (!isBlockableType(found.type)) {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: nodeId,
      message: `Entity "${nodeId}" of type "${found.type}" is not a blockable node.`,
    });
  }

  const includeResolved = options?.include_resolved ?? false;
  const index = buildGraphIndex(graph);
  const gprec = buildPrecedenceGraph(graph, index);
  const derivedNode = getDerivedBlockable(derived, found.type, nodeId);

  const upstreamDirectSet = new Set<EntityId>();
  for (const targetId of index.dependsOnTargets.get(nodeId) ?? []) {
    if (
      targetId !== nodeId &&
      isBlockableNode(graph, targetId) &&
      (includeResolved || !isResolvedNode(graph, targetId))
    ) {
      upstreamDirectSet.add(targetId);
    }
  }

  const fulfillsTaskSet = new Set<EntityId>();
  if (found.type === "deliverable") {
    for (const taskId of index.fulfillsTasks.get(nodeId) ?? []) {
      const task = getOwnRecordValue(graph.tasks, taskId);
      if (task !== undefined && (includeResolved || !isResolvedTask(task))) {
        fulfillsTaskSet.add(taskId);
      }
    }
  }

  const downstreamDirectSet = new Set<EntityId>();
  for (const depId of index.dependsOnDependents.get(nodeId) ?? []) {
    if (
      depId !== nodeId &&
      isBlockableNode(graph, depId) &&
      (includeResolved || !isResolvedNode(graph, depId))
    ) {
      downstreamDirectSet.add(depId);
    }
  }

  const visited = new Set<EntityId>([nodeId]);
  const queue: EntityId[] = [nodeId];
  const downstreamTransitiveSet = new Set<EntityId>();

  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    const currentDeferred = isNodeEffectivelyDeferred(derived, current);
    for (const edge of gprec.outgoing.get(current) ?? []) {
      const nextId = edge.to_id;
      if (!includeResolved) {
        if (isResolvedNode(graph, nextId)) {
          continue;
        }
        if (edge.relation === "advances" && currentDeferred) {
          continue;
        }
      }
      if (!visited.has(nextId)) {
        visited.add(nextId);
        downstreamTransitiveSet.add(nextId);
        queue.push(nextId);
      }
    }
  }

  return ok({
    node_id: nodeId,
    entity_type: found.type,
    upstream_direct_blocker_ids: Array.from(upstreamDirectSet).sort(compareIds),
    upstream_root_blockers: [...(derivedNode?.root_blockers ?? [])],
    fulfills_task_ids: Array.from(fulfillsTaskSet).sort(compareIds),
    downstream_direct_dependent_ids: Array.from(downstreamDirectSet).sort(compareIds),
    downstream_transitive_dependent_ids: Array.from(downstreamTransitiveSet).sort(compareIds),
  });
}

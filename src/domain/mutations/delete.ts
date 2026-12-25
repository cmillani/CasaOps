import {
  buildGraphIndex,
  compareIds,
  type EntityLookup,
  getEntity,
  getOwnRecordValue,
  isResolvedGate,
  isResolvedTask,
  setOwnRecordValue,
} from "../graph";
import { err, ok, type Result } from "../result";
import { validateIsoTimestamp } from "../temporal";
import type {
  CasaOpsGraph,
  DeleteChildrenPolicy,
  DeleteEntityOutput,
  DeleteImpact,
  DomainError,
  EntityId,
  IsoTimestamp,
  MutationContext,
} from "../types";

export interface DeleteEntityOptions {
  readonly children_policy?: DeleteChildrenPolicy;
}

type DeletePlan =
  | {
      readonly allowed: false;
      readonly blocked_reason: "HAS_CHILDREN_DELETE_REJECTED";
      readonly found: EntityLookup;
      readonly directChildIds: readonly EntityId[];
      readonly impact: DeleteImpact;
    }
  | {
      readonly allowed: false;
      readonly blocked_reason: "CONTAINMENT_INCONSISTENCY";
      readonly found: EntityLookup;
      readonly targetParentId: EntityId;
      readonly offendingUnresolvedChildIds: readonly EntityId[];
      readonly impact: DeleteImpact;
    }
  | {
      readonly allowed: true;
      readonly found: EntityLookup;
      readonly parentId: EntityId | null;
      readonly impact: DeleteImpact;
    };

function isValidDeleteChildrenPolicy(value: unknown): value is DeleteChildrenPolicy {
  return value === "reject" || value === "reparent_to_parent" || value === "cascade";
}

function collectAffectedDependents(
  graph: CasaOpsGraph,
  deletedSet: ReadonlySet<EntityId>,
): readonly EntityId[] {
  const affected = new Set<EntityId>();
  for (const edge of graph.edges.depends_on) {
    if (deletedSet.has(edge.to_id) && !deletedSet.has(edge.from_id)) {
      affected.add(edge.from_id);
    }
  }
  return [...affected].sort(compareIds);
}

function collectCascadeIds(
  rootId: EntityId,
  childrenMap: ReadonlyMap<EntityId, readonly EntityId[]> | null,
): readonly EntityId[] {
  if (childrenMap === null) {
    return [rootId];
  }
  const visited = new Set<EntityId>([rootId]);
  const queue: EntityId[] = [rootId];
  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    for (const childId of childrenMap.get(current) ?? []) {
      if (!visited.has(childId)) {
        visited.add(childId);
        queue.push(childId);
      }
    }
  }
  return [...visited].sort(compareIds);
}

function computeRemovalCounts(
  graph: CasaOpsGraph,
  deletedSet: ReadonlySet<EntityId>,
): {
  readonly removed_edge_count: number;
  readonly removed_timeline_count: number;
  readonly removed_spec_count: number;
  readonly removed_cancellation_review_count: number;
} {
  let removedEdgeCount = 0;
  for (const edge of graph.edges.depends_on) {
    if (deletedSet.has(edge.from_id) || deletedSet.has(edge.to_id)) {
      removedEdgeCount += 1;
    }
  }
  for (const edge of graph.edges.fulfills) {
    if (deletedSet.has(edge.task_id) || deletedSet.has(edge.deliverable_id)) {
      removedEdgeCount += 1;
    }
  }
  for (const edge of graph.edges.advances) {
    if (deletedSet.has(edge.task_id) || deletedSet.has(edge.gate_id)) {
      removedEdgeCount += 1;
    }
  }
  for (const edge of graph.edges.in_space) {
    if (deletedSet.has(edge.entity_id) || deletedSet.has(edge.space_id)) {
      removedEdgeCount += 1;
    }
  }
  for (const edge of graph.edges.in_bundle) {
    if (deletedSet.has(edge.entity_id) || deletedSet.has(edge.bundle_id)) {
      removedEdgeCount += 1;
    }
  }
  for (const edge of graph.edges.has_contact) {
    if (deletedSet.has(edge.entity_id) || deletedSet.has(edge.contact_id)) {
      removedEdgeCount += 1;
    }
  }

  let removedTimelineCount = 0;
  for (const entry of graph.timeline) {
    if (deletedSet.has(entry.entity_id)) {
      removedTimelineCount += 1;
    }
  }

  let removedSpecCount = 0;
  for (const spec of graph.reference_specs) {
    if (deletedSet.has(spec.entity_id)) {
      removedSpecCount += 1;
    }
  }

  let removedCancellationReviewCount = 0;
  for (const review of graph.cancellation_reviews) {
    if (deletedSet.has(review.dependent_id) || deletedSet.has(review.canceled_prerequisite_id)) {
      removedCancellationReviewCount += 1;
    }
  }

  return {
    removed_edge_count: removedEdgeCount,
    removed_timeline_count: removedTimelineCount,
    removed_spec_count: removedSpecCount,
    removed_cancellation_review_count: removedCancellationReviewCount,
  };
}

function findReparentContainmentViolations(
  graph: CasaOpsGraph,
  found: EntityLookup,
  parentId: EntityId | null,
  directChildIds: readonly EntityId[],
): readonly EntityId[] {
  if (parentId === null || directChildIds.length === 0) {
    return [];
  }

  if (found.type === "task") {
    const grandparent = getOwnRecordValue(graph.tasks, parentId);
    if (grandparent !== undefined && grandparent.status === "done") {
      return directChildIds.filter((childId) => {
        const child = getOwnRecordValue(graph.tasks, childId);
        return child !== undefined && !isResolvedTask(child);
      });
    }
  } else if (found.type === "gate") {
    const grandparent = getOwnRecordValue(graph.gates, parentId);
    if (grandparent !== undefined && grandparent.status === "unlocked") {
      return directChildIds.filter((childId) => {
        const child = getOwnRecordValue(graph.gates, childId);
        return child !== undefined && !isResolvedGate(child);
      });
    }
  }

  return [];
}

function evaluateDeletePlan(
  graph: CasaOpsGraph,
  entityId: EntityId,
  options?: DeleteEntityOptions,
): Result<DeletePlan, DomainError> {
  const found = getEntity(graph, entityId);
  if (found === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: entityId,
      message: `Entity "${entityId}" was not found.`,
    });
  }

  const policy = options?.children_policy ?? "reject";
  if (!isValidDeleteChildrenPolicy(policy)) {
    return err({
      code: "INVALID_FIELD",
      entity_id: entityId,
      message: `Invalid children_policy "${String(policy)}". Expected "reject", "reparent_to_parent", or "cascade".`,
    });
  }

  const index = buildGraphIndex(graph);
  let parentId: EntityId | null = null;
  let childrenMap: ReadonlyMap<EntityId, readonly EntityId[]> | null = null;

  if (found.type === "space") {
    parentId = found.entity.parent_id;
    childrenMap = index.spaceChildren;
  } else if (found.type === "gate") {
    parentId = found.entity.parent_id;
    childrenMap = index.gateChildren;
  } else if (found.type === "task") {
    parentId = found.entity.parent_id;
    childrenMap = index.taskChildren;
  }

  const directChildIds: readonly EntityId[] =
    childrenMap === null ? [] : [...(childrenMap.get(entityId) ?? [])];

  if (policy === "reject" && directChildIds.length > 0) {
    return ok({
      allowed: false,
      blocked_reason: "HAS_CHILDREN_DELETE_REJECTED",
      found,
      directChildIds,
      impact: {
        allowed: false,
        blocked_reason: "HAS_CHILDREN_DELETE_REJECTED",
        deleted_ids: [],
        direct_child_ids: directChildIds,
        reparented_child_ids: [],
        affected_dependent_ids: collectAffectedDependents(graph, new Set([entityId])),
        removed_edge_count: 0,
        removed_timeline_count: 0,
        removed_spec_count: 0,
        removed_cancellation_review_count: 0,
      },
    });
  }

  if (policy === "reparent_to_parent") {
    const offendingUnresolvedChildIds = findReparentContainmentViolations(
      graph,
      found,
      parentId,
      directChildIds,
    );
    if (offendingUnresolvedChildIds.length > 0 && parentId !== null) {
      return ok({
        allowed: false,
        blocked_reason: "CONTAINMENT_INCONSISTENCY",
        found,
        targetParentId: parentId,
        offendingUnresolvedChildIds,
        impact: {
          allowed: false,
          blocked_reason: "CONTAINMENT_INCONSISTENCY",
          deleted_ids: [],
          direct_child_ids: directChildIds,
          reparented_child_ids: [],
          affected_dependent_ids: collectAffectedDependents(graph, new Set([entityId])),
          removed_edge_count: 0,
          removed_timeline_count: 0,
          removed_spec_count: 0,
          removed_cancellation_review_count: 0,
        },
      });
    }
  }

  const deletedIds: readonly EntityId[] =
    policy === "cascade" ? collectCascadeIds(entityId, childrenMap) : [entityId];
  const reparentedChildIds: readonly EntityId[] =
    policy === "reparent_to_parent" ? directChildIds : [];

  const deletedSet = new Set<EntityId>(deletedIds);
  const counts = computeRemovalCounts(graph, deletedSet);

  return ok({
    allowed: true,
    found,
    parentId,
    impact: {
      allowed: true,
      blocked_reason: null,
      deleted_ids: deletedIds,
      direct_child_ids: directChildIds,
      reparented_child_ids: reparentedChildIds,
      affected_dependent_ids: collectAffectedDependents(graph, deletedSet),
      ...counts,
    },
  });
}

function omitAndReparent<
  T extends {
    readonly id: EntityId;
    readonly parent_id: EntityId | null;
    readonly updated_at: IsoTimestamp;
  },
>(
  map: Readonly<Record<EntityId, T>>,
  deletedSet: ReadonlySet<EntityId>,
  reparentSet: ReadonlySet<EntityId>,
  nextParentId: EntityId | null,
  now: IsoTimestamp,
): Readonly<Record<EntityId, T>> {
  const next: Record<EntityId, T> = {};
  for (const [id, entity] of Object.entries(map)) {
    if (deletedSet.has(id)) {
      continue;
    }
    if (reparentSet.has(id)) {
      setOwnRecordValue(next, id, {
        ...entity,
        parent_id: nextParentId,
        updated_at: now,
      });
    } else {
      setOwnRecordValue(next, id, entity);
    }
  }
  return next;
}

function omitDeleted<T>(
  map: Readonly<Record<EntityId, T>>,
  deletedSet: ReadonlySet<EntityId>,
): Readonly<Record<EntityId, T>> {
  const next: Record<EntityId, T> = {};
  for (const [id, entity] of Object.entries(map)) {
    if (!deletedSet.has(id)) {
      setOwnRecordValue(next, id, entity);
    }
  }
  return next;
}

export function simulateDeleteImpact(
  graph: CasaOpsGraph,
  entityId: EntityId,
  options?: DeleteEntityOptions,
): Result<DeleteImpact, DomainError> {
  const evaluated = evaluateDeletePlan(graph, entityId, options);
  if (!evaluated.ok) {
    return evaluated;
  }
  return ok(evaluated.value.impact);
}

export function deleteEntity(
  graph: CasaOpsGraph,
  entityId: EntityId,
  ctx: MutationContext,
  options?: DeleteEntityOptions,
): Result<DeleteEntityOutput, DomainError> {
  const nowCheck = validateIsoTimestamp(ctx.now);
  if (!nowCheck.ok) {
    return nowCheck;
  }

  const evaluated = evaluateDeletePlan(graph, entityId, options);
  if (!evaluated.ok) {
    return evaluated;
  }

  const plan = evaluated.value;
  if (!plan.allowed) {
    if (plan.blocked_reason === "HAS_CHILDREN_DELETE_REJECTED") {
      return err({
        code: "HAS_CHILDREN_DELETE_REJECTED",
        entity_id: entityId,
        child_ids: plan.directChildIds,
        message: `Cannot delete ${plan.found.type} "${entityId}" because it has ${plan.directChildIds.length} direct child(ren): ${plan.directChildIds.join(", ")}.`,
      });
    }
    return err({
      code: "CONTAINMENT_INCONSISTENCY",
      entity_id: plan.targetParentId,
      child_ids: plan.offendingUnresolvedChildIds,
      message: `Cannot reparent unresolved child(ren) (${plan.offendingUnresolvedChildIds.join(", ")}) under resolved ${plan.found.type} "${plan.targetParentId}".`,
    });
  }

  const { found, parentId, impact } = plan;
  const deletedSet = new Set<EntityId>(impact.deleted_ids);
  const reparentSet = new Set<EntityId>(impact.reparented_child_ids);
  const now = nowCheck.value;

  const nextGraph: CasaOpsGraph = {
    spaces:
      found.type === "space"
        ? omitAndReparent(graph.spaces, deletedSet, reparentSet, parentId, now)
        : graph.spaces,
    gates:
      found.type === "gate"
        ? omitAndReparent(graph.gates, deletedSet, reparentSet, parentId, now)
        : graph.gates,
    deliverables:
      found.type === "deliverable"
        ? omitDeleted(graph.deliverables, deletedSet)
        : graph.deliverables,
    tasks:
      found.type === "task"
        ? omitAndReparent(graph.tasks, deletedSet, reparentSet, parentId, now)
        : graph.tasks,
    bundles: found.type === "bundle" ? omitDeleted(graph.bundles, deletedSet) : graph.bundles,
    contacts: found.type === "contact" ? omitDeleted(graph.contacts, deletedSet) : graph.contacts,
    edges: {
      depends_on: graph.edges.depends_on.filter(
        (edge) => !deletedSet.has(edge.from_id) && !deletedSet.has(edge.to_id),
      ),
      fulfills: graph.edges.fulfills.filter(
        (edge) => !deletedSet.has(edge.task_id) && !deletedSet.has(edge.deliverable_id),
      ),
      advances: graph.edges.advances.filter(
        (edge) => !deletedSet.has(edge.task_id) && !deletedSet.has(edge.gate_id),
      ),
      in_space: graph.edges.in_space.filter(
        (edge) => !deletedSet.has(edge.entity_id) && !deletedSet.has(edge.space_id),
      ),
      in_bundle: graph.edges.in_bundle.filter(
        (edge) => !deletedSet.has(edge.entity_id) && !deletedSet.has(edge.bundle_id),
      ),
      has_contact: graph.edges.has_contact.filter(
        (edge) => !deletedSet.has(edge.entity_id) && !deletedSet.has(edge.contact_id),
      ),
    },
    timeline: graph.timeline.filter((entry) => !deletedSet.has(entry.entity_id)),
    reference_specs: graph.reference_specs.filter((spec) => !deletedSet.has(spec.entity_id)),
    cancellation_reviews: graph.cancellation_reviews.filter(
      (review) =>
        !deletedSet.has(review.dependent_id) && !deletedSet.has(review.canceled_prerequisite_id),
    ),
  };

  return ok({
    graph: nextGraph,
    deleted_ids: impact.deleted_ids,
  });
}

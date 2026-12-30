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
  DeleteEntityOptions,
  DeleteEntityOutput,
  DeleteFixturesPolicy,
  DeleteImpact,
  DomainError,
  EntityId,
  Fixture,
  FloorPlan,
  InSpaceEdge,
  IsoTimestamp,
  MutationContext,
  Region,
} from "../types";
import { preserveTaskSpacesOnFixtureDelete } from "./recurrenceGuards";

export type { DeleteEntityOptions } from "../types";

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
      readonly allowed: false;
      readonly blocked_reason: "SPACE_HAS_FIXTURES";
      readonly found: EntityLookup;
      readonly affectedFixtureIds: readonly EntityId[];
      readonly impact: DeleteImpact;
    }
  | {
      readonly allowed: true;
      readonly found: EntityLookup;
      readonly parentId: EntityId | null;
      readonly fixturesPolicy: DeleteFixturesPolicy;
      readonly moveFixturesTo: EntityId | undefined;
      readonly nextInSpace: readonly InSpaceEdge[];
      readonly impact: DeleteImpact;
    };

function isValidDeleteChildrenPolicy(value: unknown): value is DeleteChildrenPolicy {
  return value === "reject" || value === "reparent_to_parent" || value === "cascade";
}

function isValidDeleteFixturesPolicy(value: unknown): value is DeleteFixturesPolicy {
  return value === "reject" || value === "move" || value === "delete";
}

function validateMoveTargetSpace(
  graph: CasaOpsGraph,
  targetSpaceId: EntityId,
  deletedSpaceSet: ReadonlySet<EntityId>,
  fieldName: "move_fixtures_to" | "move_items_to",
): Result<EntityId, DomainError> {
  const targetLookup = getEntity(graph, targetSpaceId);
  if (targetLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: targetSpaceId,
      message: `Target space "${targetSpaceId}" for ${fieldName} was not found.`,
    });
  }
  if (targetLookup.type !== "space") {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: targetSpaceId,
      message: `Target "${targetSpaceId}" for ${fieldName} must be a space, got ${targetLookup.type}.`,
    });
  }
  if (deletedSpaceSet.has(targetSpaceId)) {
    return err({
      code: "INVALID_FIELD",
      entity_id: targetSpaceId,
      message: `Target space "${targetSpaceId}" for ${fieldName} cannot be one of the deleted spaces.`,
    });
  }
  return ok(targetSpaceId);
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

function collectAffectedFixtures(
  graph: CasaOpsGraph,
  deletedSpaceSet: ReadonlySet<EntityId>,
): readonly EntityId[] {
  const affected: EntityId[] = [];
  for (const fixture of Object.values(graph.fixtures)) {
    if (deletedSpaceSet.has(fixture.space_id)) {
      affected.push(fixture.id);
    }
  }
  affected.sort(compareIds);
  return affected;
}

function collectUnboundRegionIds(
  graph: CasaOpsGraph,
  deletedSet: ReadonlySet<EntityId>,
): readonly EntityId[] {
  const unbound: EntityId[] = [];
  for (const region of graph.regions) {
    if (region.bound_entity_id !== undefined && deletedSet.has(region.bound_entity_id)) {
      unbound.push(region.id);
    }
  }
  unbound.sort(compareIds);
  return unbound;
}

function collectClearedFloorIds(
  graph: CasaOpsGraph,
  deletedSpaceSet: ReadonlySet<EntityId>,
): readonly EntityId[] {
  const cleared: EntityId[] = [];
  for (const floor of graph.floor_plans) {
    if (floor.space_id !== undefined && deletedSpaceSet.has(floor.space_id)) {
      cleared.push(floor.id);
    }
  }
  cleared.sort(compareIds);
  return cleared;
}

function computeNextInSpaceEdges(
  graph: CasaOpsGraph,
  deletedSet: ReadonlySet<EntityId>,
  moveItemsTo: EntityId | undefined,
): readonly InSpaceEdge[] {
  if (moveItemsTo === undefined) {
    return graph.edges.in_space.filter(
      (edge) => !deletedSet.has(edge.entity_id) && !deletedSet.has(edge.space_id),
    );
  }

  const seen = new Set<string>();
  const next: InSpaceEdge[] = [];

  for (const edge of graph.edges.in_space) {
    if (deletedSet.has(edge.entity_id)) {
      continue;
    }
    const targetSpaceId = deletedSet.has(edge.space_id) ? moveItemsTo : edge.space_id;
    const key = `${edge.entity_id}\0${targetSpaceId}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    next.push(
      targetSpaceId === edge.space_id
        ? edge
        : { entity_id: edge.entity_id, space_id: targetSpaceId },
    );
  }

  return next;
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
  nextInSpaceLength: number,
): {
  readonly removed_edge_count: number;
  readonly removed_timeline_count: number;
  readonly removed_spec_count: number;
  readonly removed_cancellation_review_count: number;
} {
  let removedEdgeCount = graph.edges.in_space.length - nextInSpaceLength;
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
  for (const edge of graph.edges.targets) {
    if (deletedSet.has(edge.entity_id) || deletedSet.has(edge.fixture_id)) {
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

  const fixturesPolicy = options?.fixtures_policy ?? "reject";
  if (!isValidDeleteFixturesPolicy(fixturesPolicy)) {
    return err({
      code: "INVALID_FIELD",
      entity_id: entityId,
      message: `Invalid fixtures_policy "${String(fixturesPolicy)}". Expected "reject", "move", or "delete".`,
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
    const singleSet = new Set([entityId]);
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
        affected_dependent_ids: collectAffectedDependents(graph, singleSet),
        affected_fixture_ids:
          found.type === "space" ? collectAffectedFixtures(graph, singleSet) : [],
        unbound_region_ids: collectUnboundRegionIds(graph, singleSet),
        cleared_floor_ids: found.type === "space" ? collectClearedFloorIds(graph, singleSet) : [],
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
          affected_fixture_ids: [],
          unbound_region_ids: [],
          cleared_floor_ids: [],
          removed_edge_count: 0,
          removed_timeline_count: 0,
          removed_spec_count: 0,
          removed_cancellation_review_count: 0,
        },
      });
    }
  }

  const deletedBaseIds: readonly EntityId[] =
    policy === "cascade" ? collectCascadeIds(entityId, childrenMap) : [entityId];
  const reparentedChildIds: readonly EntityId[] =
    policy === "reparent_to_parent" ? directChildIds : [];

  const deletedBaseSet = new Set<EntityId>(deletedBaseIds);
  let affectedFixtureIds: readonly EntityId[] = [];
  let moveFixturesTo: EntityId | undefined;
  let moveItemsTo: EntityId | undefined;

  if (found.type === "space") {
    affectedFixtureIds = collectAffectedFixtures(graph, deletedBaseSet);

    if (fixturesPolicy === "reject" && affectedFixtureIds.length > 0) {
      return ok({
        allowed: false,
        blocked_reason: "SPACE_HAS_FIXTURES",
        found,
        affectedFixtureIds,
        impact: {
          allowed: false,
          blocked_reason: "SPACE_HAS_FIXTURES",
          deleted_ids: [],
          direct_child_ids: directChildIds,
          reparented_child_ids: [],
          affected_dependent_ids: [],
          affected_fixture_ids: affectedFixtureIds,
          unbound_region_ids: collectUnboundRegionIds(graph, deletedBaseSet),
          cleared_floor_ids: collectClearedFloorIds(graph, deletedBaseSet),
          removed_edge_count: 0,
          removed_timeline_count: 0,
          removed_spec_count: 0,
          removed_cancellation_review_count: 0,
        },
      });
    }

    if (fixturesPolicy === "move") {
      if (options?.move_fixtures_to === undefined) {
        if (affectedFixtureIds.length > 0) {
          return err({
            code: "INVALID_FIELD",
            entity_id: entityId,
            message:
              'fixtures_policy "move" requires move_fixtures_to when affected spaces contain fixtures.',
          });
        }
      } else {
        const targetRes = validateMoveTargetSpace(
          graph,
          options.move_fixtures_to,
          deletedBaseSet,
          "move_fixtures_to",
        );
        if (!targetRes.ok) {
          return targetRes;
        }
        moveFixturesTo = targetRes.value;
      }
    }

    if (options?.move_items_to !== undefined) {
      const targetRes = validateMoveTargetSpace(
        graph,
        options.move_items_to,
        deletedBaseSet,
        "move_items_to",
      );
      if (!targetRes.ok) {
        return targetRes;
      }
      moveItemsTo = targetRes.value;
    }
  }

  const deletedIds: readonly EntityId[] =
    found.type === "space" && fixturesPolicy === "delete" && affectedFixtureIds.length > 0
      ? [...deletedBaseIds, ...affectedFixtureIds].sort(compareIds)
      : deletedBaseIds;

  const deletedSet = new Set<EntityId>(deletedIds);
  const baseNextInSpace = computeNextInSpaceEdges(graph, deletedSet, moveItemsTo);
  const nextInSpace = preserveTaskSpacesOnFixtureDelete(
    graph,
    deletedSet,
    baseNextInSpace,
    moveItemsTo,
  );
  const counts = computeRemovalCounts(graph, deletedSet, nextInSpace.length);
  const unboundRegionIds = collectUnboundRegionIds(graph, deletedSet);
  const clearedFloorIds =
    found.type === "space" ? collectClearedFloorIds(graph, deletedBaseSet) : [];

  return ok({
    allowed: true,
    found,
    parentId,
    fixturesPolicy,
    moveFixturesTo,
    nextInSpace,
    impact: {
      allowed: true,
      blocked_reason: null,
      deleted_ids: deletedIds,
      direct_child_ids: directChildIds,
      reparented_child_ids: reparentedChildIds,
      affected_dependent_ids: collectAffectedDependents(graph, deletedSet),
      affected_fixture_ids: affectedFixtureIds,
      unbound_region_ids: unboundRegionIds,
      cleared_floor_ids: clearedFloorIds,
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

function moveAffectedFixtures(
  map: Readonly<Record<EntityId, Fixture>>,
  affectedFixtureSet: ReadonlySet<EntityId>,
  targetSpaceId: EntityId,
  now: IsoTimestamp,
): Readonly<Record<EntityId, Fixture>> {
  const next: Record<EntityId, Fixture> = {};
  for (const [id, fixture] of Object.entries(map)) {
    if (affectedFixtureSet.has(id)) {
      setOwnRecordValue(next, id, {
        ...fixture,
        space_id: targetSpaceId,
        updated_at: now,
      });
    } else {
      setOwnRecordValue(next, id, fixture);
    }
  }
  return next;
}

function unbindDeletedRegions(
  regions: readonly Region[],
  unboundSet: ReadonlySet<EntityId>,
): readonly Region[] {
  if (unboundSet.size === 0) {
    return regions;
  }
  return regions.map((region) => {
    if (!unboundSet.has(region.id)) {
      return region;
    }
    const { bound_entity_id: _removed, ...rest } = region;
    return rest;
  });
}

function clearDeletedFloorSpaces(
  floorPlans: readonly FloorPlan[],
  clearedSet: ReadonlySet<EntityId>,
): readonly FloorPlan[] {
  if (clearedSet.size === 0) {
    return floorPlans;
  }
  return floorPlans.map((floor) => {
    if (!clearedSet.has(floor.id)) {
      return floor;
    }
    const { space_id: _removed, ...rest } = floor;
    return rest;
  });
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
    if (plan.blocked_reason === "SPACE_HAS_FIXTURES") {
      return err({
        code: "SPACE_HAS_FIXTURES",
        entity_id: entityId,
        fixture_ids: plan.affectedFixtureIds,
        message: `Cannot delete space "${entityId}" because ${plan.affectedFixtureIds.length} fixture(s) belong to it: ${plan.affectedFixtureIds.join(", ")}.`,
      });
    }
    return err({
      code: "CONTAINMENT_INCONSISTENCY",
      entity_id: plan.targetParentId,
      child_ids: plan.offendingUnresolvedChildIds,
      message: `Cannot reparent unresolved child(ren) (${plan.offendingUnresolvedChildIds.join(", ")}) under resolved ${plan.found.type} "${plan.targetParentId}".`,
    });
  }

  const { found, parentId, fixturesPolicy, moveFixturesTo, nextInSpace, impact } = plan;
  const deletedSet = new Set<EntityId>(impact.deleted_ids);
  const reparentSet = new Set<EntityId>(impact.reparented_child_ids);
  const unboundRegionSet = new Set<EntityId>(impact.unbound_region_ids);
  const clearedFloorSet = new Set<EntityId>(impact.cleared_floor_ids);
  const now = nowCheck.value;

  let nextFixtures = graph.fixtures;
  if (
    found.type === "fixture" ||
    (found.type === "space" &&
      fixturesPolicy === "delete" &&
      impact.affected_fixture_ids.length > 0)
  ) {
    nextFixtures = omitDeleted(graph.fixtures, deletedSet);
  } else if (
    found.type === "space" &&
    fixturesPolicy === "move" &&
    moveFixturesTo !== undefined &&
    impact.affected_fixture_ids.length > 0
  ) {
    nextFixtures = moveAffectedFixtures(
      graph.fixtures,
      new Set<EntityId>(impact.affected_fixture_ids),
      moveFixturesTo,
      now,
    );
  }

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
    fixtures: nextFixtures,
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
      in_space: nextInSpace,
      in_bundle: graph.edges.in_bundle.filter(
        (edge) => !deletedSet.has(edge.entity_id) && !deletedSet.has(edge.bundle_id),
      ),
      has_contact: graph.edges.has_contact.filter(
        (edge) => !deletedSet.has(edge.entity_id) && !deletedSet.has(edge.contact_id),
      ),
      targets: graph.edges.targets.filter(
        (edge) => !deletedSet.has(edge.entity_id) && !deletedSet.has(edge.fixture_id),
      ),
    },
    timeline: graph.timeline.filter((entry) => !deletedSet.has(entry.entity_id)),
    reference_specs: graph.reference_specs.filter((spec) => !deletedSet.has(spec.entity_id)),
    cancellation_reviews: graph.cancellation_reviews.filter(
      (review) =>
        !deletedSet.has(review.dependent_id) && !deletedSet.has(review.canceled_prerequisite_id),
    ),
    floor_plans: clearDeletedFloorSpaces(graph.floor_plans, clearedFloorSet),
    regions: unbindDeletedRegions(graph.regions, unboundRegionSet),
  };

  return ok({
    graph: nextGraph,
    deleted_ids: impact.deleted_ids,
  });
}

import { compareIds, compareStringsDeterministic, getEntity, getOwnRecordValue } from "../graph";
import { addFulfills, addInSpace, addTargets, createDeliverable } from "../mutations";
import { err, ok, type Result } from "../result";
import { checkCandidateEdge } from "../simulators/candidateEdge";
import type {
  CasaOpsGraph,
  CycleDiagnostic,
  Deliverable,
  DomainError,
  EntityId,
  MutationContext,
} from "../types";

export type MapLinkResolution =
  | { readonly action: "noop"; readonly reason: "already_linked" }
  | {
      readonly action: "rejected";
      readonly reason:
        | "unbound_region"
        | "suggested_region"
        | "entity_not_found"
        | "region_not_found"
        | "unsupported_entity_type"
        | "done_deliverable"
        | "cycle";
      readonly message: string;
      readonly cycle?: CycleDiagnostic;
    }
  | { readonly action: "add_in_space"; readonly entity_id: EntityId; readonly space_id: EntityId }
  | {
      readonly action: "add_targets";
      readonly entity_id: EntityId;
      /** @deprecated Temporary compatibility alias for BlueprintMapView until UI migration; equals `entity_id`. */
      readonly deliverable_id: EntityId;
      readonly fixture_id: EntityId;
    }
  | {
      readonly action: "add_fulfills";
      readonly task_id: EntityId;
      readonly deliverable_id: EntityId;
      readonly disclosure: string;
    }
  | {
      readonly action: "choose_fulfills";
      readonly task_id: EntityId;
      readonly fixture_id: EntityId;
      readonly candidate_deliverable_ids: readonly EntityId[];
      readonly disclosure: string;
    }
  | {
      readonly action: "prompt_create_or_room";
      readonly task_id: EntityId;
      readonly fixture_id: EntityId;
      readonly room_space_id: EntityId;
      readonly suggested_deliverable_title: string;
    };

function isOpenDeliverable(deliverable: Deliverable): boolean {
  return deliverable.status === "planned" || deliverable.status === "in_progress";
}

function sortDeliverablesMostRecentFirst(deliverables: readonly Deliverable[]): Deliverable[] {
  return [...deliverables].sort((a, b) => {
    const updatedDiff = compareStringsDeterministic(b.updated_at, a.updated_at);
    if (updatedDiff !== 0) return updatedDiff;
    return compareIds(a.id, b.id);
  });
}

export function resolveMapLink(
  graph: CasaOpsGraph,
  itemId: EntityId,
  regionId: EntityId,
): MapLinkResolution {
  const entity = getEntity(graph, itemId);
  if (entity === null) {
    return {
      action: "rejected",
      reason: "entity_not_found",
      message: `Entity "${itemId}" does not exist.`,
    };
  }
  if (entity.type !== "task" && entity.type !== "deliverable") {
    return {
      action: "rejected",
      reason: "unsupported_entity_type",
      message: `Only tasks and deliverables can be linked on the map, got "${entity.type}".`,
    };
  }

  const region = graph.regions.find((r) => r.id === regionId);
  if (region === undefined) {
    return {
      action: "rejected",
      reason: "region_not_found",
      message: `Region "${regionId}" does not exist.`,
    };
  }
  if (region.status === "suggested") {
    return {
      action: "rejected",
      reason: "suggested_region",
      message: `Confirm "${region.label}" before linking work to it.`,
    };
  }
  if (region.bound_entity_id === undefined) {
    return {
      action: "rejected",
      reason: "unbound_region",
      message: `Bind "${region.label}" before linking work to it.`,
    };
  }

  // Row 1 (Deliverable + Room) & Row 3 (Task + Room)
  if (region.kind === "room") {
    const spaceId = region.bound_entity_id;
    if (getOwnRecordValue(graph.spaces, spaceId) === undefined) {
      return {
        action: "rejected",
        reason: "unbound_region",
        message: `Room region "${region.label}" is not bound to an existing Space.`,
      };
    }
    const alreadyLinked = graph.edges.in_space.some(
      (edge) => edge.entity_id === itemId && edge.space_id === spaceId,
    );
    if (alreadyLinked) {
      return { action: "noop", reason: "already_linked" };
    }
    return { action: "add_in_space", entity_id: itemId, space_id: spaceId };
  }

  // Component region
  const fixtureId = region.bound_entity_id;
  const fixture = getOwnRecordValue(graph.fixtures, fixtureId);
  if (fixture === undefined) {
    return {
      action: "rejected",
      reason: "unbound_region",
      message: `Component region "${region.label}" is not bound to an existing Fixture.`,
    };
  }

  // Row 2 (Deliverable + Component)
  if (entity.type === "deliverable") {
    const alreadyLinked = graph.edges.targets.some(
      (edge) => edge.entity_id === itemId && edge.fixture_id === fixtureId,
    );
    if (alreadyLinked) {
      return { action: "noop", reason: "already_linked" };
    }
    return {
      action: "add_targets",
      entity_id: itemId,
      deliverable_id: itemId,
      fixture_id: fixtureId,
    };
  }

  // Recurring Task + Component -> direct TARGETS link without Deliverable prompt
  const task = entity.entity;
  if (task.recurrence !== null) {
    const alreadyLinked = graph.edges.targets.some(
      (edge) => edge.entity_id === task.id && edge.fixture_id === fixtureId,
    );
    if (alreadyLinked) {
      return { action: "noop", reason: "already_linked" };
    }
    return {
      action: "add_targets",
      entity_id: task.id,
      deliverable_id: task.id,
      fixture_id: fixtureId,
    };
  }

  // Row 4 & Row 5 (Non-recurring Task + Component)
  const openDeliverables: Deliverable[] = [];
  for (const edge of graph.edges.targets) {
    if (edge.fixture_id !== fixtureId) {
      continue;
    }
    const deliverable = getOwnRecordValue(graph.deliverables, edge.entity_id);
    if (deliverable !== undefined && isOpenDeliverable(deliverable)) {
      openDeliverables.push(deliverable);
    }
  }

  // Row 5: Component without open targeting deliverable
  if (openDeliverables.length === 0) {
    return {
      action: "prompt_create_or_room",
      task_id: task.id,
      fixture_id: fixtureId,
      room_space_id: fixture.space_id,
      suggested_deliverable_title: task.title,
    };
  }

  const orderedOpen = sortDeliverablesMostRecentFirst(openDeliverables);
  const unlinkedOpen = orderedOpen.filter(
    (d) => !graph.edges.fulfills.some((e) => e.task_id === task.id && e.deliverable_id === d.id),
  );

  if (unlinkedOpen.length === 0) {
    return { action: "noop", reason: "already_linked" };
  }

  // Row 4a: Exactly 1 open targeting deliverable
  if (orderedOpen.length === 1 && unlinkedOpen[0] !== undefined) {
    const target = unlinkedOpen[0];
    const check = checkCandidateEdge(graph, {
      type: "fulfills",
      task_id: task.id,
      deliverable_id: target.id,
    });
    if (!check.allowed) {
      if (check.code === "G_PREC_CYCLE") {
        return {
          action: "rejected",
          reason: "cycle",
          message: check.message,
          ...(check.cycle !== undefined ? { cycle: check.cycle } : {}),
        };
      }
      if (check.code === "CONTAINMENT_INCONSISTENCY") {
        return {
          action: "rejected",
          reason: "done_deliverable",
          message: check.message,
        };
      }
      return {
        action: "rejected",
        reason: "cycle",
        message: check.message,
      };
    }

    return {
      action: "add_fulfills",
      task_id: task.id,
      deliverable_id: target.id,
      disclosure: `${target.title} stays open until this task is done`,
    };
  }

  // Row 4b: Multiple open targeting deliverables -> multi-select picker
  const allowedCandidates: Deliverable[] = [];
  let firstCycle: { readonly message: string; readonly cycle?: CycleDiagnostic } | undefined;
  let firstDoneMessage: string | undefined;

  for (const candidate of unlinkedOpen) {
    const check = checkCandidateEdge(graph, {
      type: "fulfills",
      task_id: task.id,
      deliverable_id: candidate.id,
    });
    if (check.allowed) {
      allowedCandidates.push(candidate);
    } else if (check.code === "G_PREC_CYCLE" && firstCycle === undefined) {
      firstCycle = {
        message: check.message,
        ...(check.cycle !== undefined ? { cycle: check.cycle } : {}),
      };
    } else if (check.code === "CONTAINMENT_INCONSISTENCY" && firstDoneMessage === undefined) {
      firstDoneMessage = check.message;
    }
  }

  if (allowedCandidates.length === 0) {
    if (firstCycle !== undefined) {
      return {
        action: "rejected",
        reason: "cycle",
        message: firstCycle.message,
        ...(firstCycle.cycle !== undefined ? { cycle: firstCycle.cycle } : {}),
      };
    }
    return {
      action: "rejected",
      reason: "done_deliverable",
      message: firstDoneMessage ?? "Cannot link open task to completed deliverables.",
    };
  }

  return {
    action: "choose_fulfills",
    task_id: task.id,
    fixture_id: fixtureId,
    candidate_deliverable_ids: allowedCandidates.map((d) => d.id),
    disclosure: "Selected deliverables stay open until this task is done",
  };
}

export function applyMapLink(
  graph: CasaOpsGraph,
  input:
    | { readonly kind: "in_space"; readonly entity_id: EntityId; readonly space_id: EntityId }
    | { readonly kind: "targets"; readonly entity_id: EntityId; readonly fixture_id: EntityId }
    | {
        readonly kind: "targets";
        /** @deprecated Temporary compatibility alias for BlueprintMapView until UI migration. */
        readonly deliverable_id: EntityId;
        readonly fixture_id: EntityId;
      }
    | {
        readonly kind: "fulfills";
        readonly task_id: EntityId;
        readonly deliverable_ids: readonly EntityId[];
      }
    | {
        readonly kind: "create_and_link";
        readonly task_id: EntityId;
        readonly fixture_id: EntityId;
        readonly deliverable_title: string;
      },
  ctx: MutationContext,
): Result<
  { readonly graph: CasaOpsGraph; readonly created_deliverable_id?: EntityId },
  DomainError
> {
  switch (input.kind) {
    case "in_space": {
      const res = addInSpace(graph, input.entity_id, input.space_id);
      if (!res.ok) return res;
      return ok({ graph: res.value.graph });
    }
    case "targets": {
      const entityId = "entity_id" in input ? input.entity_id : input.deliverable_id;
      const res = addTargets(graph, entityId, input.fixture_id);
      if (!res.ok) return res;
      return ok({ graph: res.value.graph });
    }
    case "fulfills": {
      if (input.deliverable_ids.length === 0) {
        return err({
          code: "INVALID_FIELD",
          message: "Select at least one deliverable to link.",
        });
      }
      const uniqueIds = Array.from(new Set(input.deliverable_ids));
      let nextGraph = graph;
      for (const deliverableId of uniqueIds) {
        const res = addFulfills(nextGraph, input.task_id, deliverableId);
        if (!res.ok) {
          return res;
        }
        nextGraph = res.value.graph;
      }
      return ok({ graph: nextGraph });
    }
    case "create_and_link": {
      const task = getOwnRecordValue(graph.tasks, input.task_id);
      if (task === undefined) {
        return err({
          code: "ENTITY_NOT_FOUND",
          message: `Task "${input.task_id}" does not exist.`,
          entity_id: input.task_id,
        });
      }
      if (getOwnRecordValue(graph.fixtures, input.fixture_id) === undefined) {
        return err({
          code: "ENTITY_NOT_FOUND",
          message: `Fixture "${input.fixture_id}" does not exist.`,
          entity_id: input.fixture_id,
        });
      }
      const trimmedTitle = input.deliverable_title.trim();
      if (trimmedTitle.length === 0) {
        return err({
          code: "INVALID_FIELD",
          message: "Deliverable title cannot be empty.",
        });
      }

      const createdRes = createDeliverable(
        graph,
        { title: trimmedTitle, priority: task.priority },
        ctx,
      );
      if (!createdRes.ok) {
        return createdRes;
      }
      const deliverableId = createdRes.value.entity.id;

      const targetsRes = addTargets(createdRes.value.graph, deliverableId, input.fixture_id);
      if (!targetsRes.ok) {
        return targetsRes;
      }

      const fulfillsRes = addFulfills(targetsRes.value.graph, input.task_id, deliverableId);
      if (!fulfillsRes.ok) {
        return fulfillsRes;
      }

      return ok({
        graph: fulfillsRes.value.graph,
        created_deliverable_id: deliverableId,
      });
    }
  }
}

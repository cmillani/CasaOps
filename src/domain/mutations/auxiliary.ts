import {
  getEntity,
  hasEntityId,
  isResolvedGate,
  isResolvedTask,
  resolveAuxiliaryId,
} from "../graph";
import { err, ok, type Result } from "../result";
import {
  validateHttpUrl,
  validateIsoDate,
  validateIsoTimestamp,
  validateNonEmptyText,
} from "../temporal";
import type {
  AddReferenceSpecInput,
  CancellationReview,
  CasaOpsGraph,
  DomainError,
  EntityId,
  FlipBallInCourtOptions,
  GateBallInCourt,
  GraphMutationOutput,
  IsoDate,
  MutationContext,
  ReferenceSpec,
  TaskBallInCourt,
  TimelineEntry,
  UpdateReferenceSpecPatch,
} from "../types";

function isValidGateBallInCourt(value: unknown): value is GateBallInCourt {
  return value === "me" || value === "external" || value === "none";
}

function isValidReferenceSpecKind(value: unknown): value is ReferenceSpec["kind"] {
  return value === "note" || value === "link";
}

function collectTimelineIds(graph: CasaOpsGraph): Set<EntityId> {
  return new Set(graph.timeline.map((entry) => entry.id));
}

function collectReferenceSpecIds(graph: CasaOpsGraph): Set<EntityId> {
  return new Set(graph.reference_specs.map((spec) => spec.id));
}

function validateSpecValue(
  kind: ReferenceSpec["kind"],
  rawValue: string,
): Result<string, DomainError> {
  return kind === "link" ? validateHttpUrl(rawValue) : validateNonEmptyText(rawValue, "value");
}

export function flipBallInCourt(
  graph: CasaOpsGraph,
  entityId: EntityId,
  nextOwner: GateBallInCourt,
  ctx: MutationContext,
  options?: FlipBallInCourtOptions,
): Result<GraphMutationOutput, DomainError> {
  const nowCheck = validateIsoTimestamp(ctx.now);
  if (!nowCheck.ok) {
    return nowCheck;
  }

  const found = getEntity(graph, entityId);
  if (found === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: entityId,
      message: `Entity "${entityId}" was not found.`,
    });
  }

  if (found.type !== "task" && found.type !== "gate") {
    return err({
      code: "INVALID_STATUS_TRANSITION",
      entity_id: entityId,
      message: `Entity "${entityId}" of type "${found.type}" does not support ball-in-court ownership.`,
    });
  }

  const isResolved =
    found.type === "task" ? isResolvedTask(found.entity) : isResolvedGate(found.entity);
  if (isResolved) {
    return err({
      code: "INVALID_STATUS_TRANSITION",
      entity_id: entityId,
      message: `Cannot flip ball_in_court on resolved ${found.type} "${entityId}".`,
    });
  }

  if (!isValidGateBallInCourt(nextOwner)) {
    return err({
      code: "INVALID_FIELD",
      entity_id: entityId,
      message: `Invalid ball_in_court value "${String(nextOwner)}". Expected "me", "external", or "none".`,
    });
  }

  if (found.type === "task" && nextOwner === "none") {
    return err({
      code: "INVALID_STATUS_TRANSITION",
      entity_id: entityId,
      message: `Task "${entityId}" cannot set ball_in_court to "none".`,
    });
  }

  if (options?.follow_up_date !== undefined && options.follow_up_date !== null) {
    const dateCheck = validateIsoDate(options.follow_up_date);
    if (!dateCheck.ok) {
      return dateCheck;
    }
  }

  let validatedNote: string | undefined;
  if (options?.note !== undefined) {
    const noteCheck = validateNonEmptyText(options.note, "note");
    if (!noteCheck.ok) {
      return noteCheck;
    }
    validatedNote = noteCheck.value;
  }

  const currentOwner: GateBallInCourt = found.entity.ball_in_court;
  const currentFollowUpDate = found.entity.follow_up_date;
  const isActualFlip = nextOwner !== currentOwner;

  let nextFollowUpDate: IsoDate | null;
  if (options?.follow_up_date !== undefined) {
    nextFollowUpDate = options.follow_up_date;
  } else if (isActualFlip && (nextOwner === "me" || nextOwner === "none")) {
    nextFollowUpDate = null;
  } else {
    nextFollowUpDate = currentFollowUpDate;
  }

  const newEntries: TimelineEntry[] = [];
  if (isActualFlip || validatedNote !== undefined) {
    const existingTimelineIds = collectTimelineIds(graph);

    if (isActualFlip) {
      const flipEventId = resolveAuxiliaryId(existingTimelineIds, undefined, ctx, "timeline");
      if (!flipEventId.ok) {
        return flipEventId;
      }
      existingTimelineIds.add(flipEventId.value);
      newEntries.push({
        id: flipEventId.value,
        entity_id: entityId,
        created_at: ctx.now,
        kind: "system",
        event: {
          type: "ball_in_court_flipped",
          from_owner: currentOwner,
          to_owner: nextOwner,
        },
      });
    }

    if (validatedNote !== undefined) {
      const noteEntryId = resolveAuxiliaryId(existingTimelineIds, undefined, ctx, "timeline");
      if (!noteEntryId.ok) {
        return noteEntryId;
      }
      existingTimelineIds.add(noteEntryId.value);
      newEntries.push({
        id: noteEntryId.value,
        entity_id: entityId,
        created_at: ctx.now,
        kind: "note",
        text: validatedNote,
      });
    }
  }

  const entityChanged = isActualFlip || nextFollowUpDate !== currentFollowUpDate;
  if (!entityChanged && newEntries.length === 0) {
    return ok({ graph });
  }

  let nextGraph: CasaOpsGraph = graph;
  if (entityChanged) {
    if (found.type === "task") {
      const taskOwner: TaskBallInCourt = nextOwner === "external" ? "external" : "me";
      nextGraph = {
        ...nextGraph,
        tasks: {
          ...nextGraph.tasks,
          [entityId]: {
            ...found.entity,
            ball_in_court: taskOwner,
            follow_up_date: nextFollowUpDate,
            updated_at: ctx.now,
          },
        },
      };
    } else {
      nextGraph = {
        ...nextGraph,
        gates: {
          ...nextGraph.gates,
          [entityId]: {
            ...found.entity,
            ball_in_court: nextOwner,
            follow_up_date: nextFollowUpDate,
            updated_at: ctx.now,
          },
        },
      };
    }
  }

  if (newEntries.length > 0) {
    nextGraph = {
      ...nextGraph,
      timeline: [...nextGraph.timeline, ...newEntries],
    };
  }

  return ok({ graph: nextGraph });
}

export function dismissCancellationReview(
  graph: CasaOpsGraph,
  reviewId: EntityId,
  ctx: MutationContext,
): Result<GraphMutationOutput, DomainError> {
  const nowCheck = validateIsoTimestamp(ctx.now);
  if (!nowCheck.ok) {
    return nowCheck;
  }

  const existing = graph.cancellation_reviews.find((review) => review.id === reviewId);
  if (existing === undefined) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: reviewId,
      message: `Cancellation review "${reviewId}" was not found.`,
    });
  }

  if (existing.dismissed_at !== null) {
    return ok({ graph });
  }

  const updated: CancellationReview = {
    ...existing,
    dismissed_at: ctx.now,
  };

  return ok({
    graph: {
      ...graph,
      cancellation_reviews: graph.cancellation_reviews.map((review) =>
        review.id === reviewId ? updated : review,
      ),
    },
  });
}

export function addTimelineNote(
  graph: CasaOpsGraph,
  entityId: EntityId,
  text: string,
  ctx: MutationContext,
): Result<{ readonly graph: CasaOpsGraph; readonly entry: TimelineEntry }, DomainError> {
  const nowCheck = validateIsoTimestamp(ctx.now);
  if (!nowCheck.ok) {
    return nowCheck;
  }

  if (!hasEntityId(graph, entityId)) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: entityId,
      message: `Entity "${entityId}" was not found.`,
    });
  }

  const textCheck = validateNonEmptyText(text, "text");
  if (!textCheck.ok) {
    return textCheck;
  }

  const idResult = resolveAuxiliaryId(collectTimelineIds(graph), undefined, ctx, "timeline");
  if (!idResult.ok) {
    return idResult;
  }

  const entry: TimelineEntry = {
    id: idResult.value,
    entity_id: entityId,
    created_at: ctx.now,
    kind: "note",
    text: textCheck.value,
  };

  return ok({
    graph: {
      ...graph,
      timeline: [...graph.timeline, entry],
    },
    entry,
  });
}

export function addReferenceSpec(
  graph: CasaOpsGraph,
  input: AddReferenceSpecInput,
  ctx: MutationContext,
): Result<{ readonly graph: CasaOpsGraph; readonly spec: ReferenceSpec }, DomainError> {
  const nowCheck = validateIsoTimestamp(ctx.now);
  if (!nowCheck.ok) {
    return nowCheck;
  }

  if (!hasEntityId(graph, input.entity_id)) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: input.entity_id,
      message: `Entity "${input.entity_id}" was not found.`,
    });
  }

  if (!isValidReferenceSpecKind(input.kind)) {
    return err({
      code: "INVALID_FIELD",
      message: `Invalid reference spec kind "${String(input.kind)}". Expected "note" or "link".`,
    });
  }

  const labelCheck = validateNonEmptyText(input.label, "label");
  if (!labelCheck.ok) {
    return labelCheck;
  }

  const valueCheck = validateSpecValue(input.kind, input.value);
  if (!valueCheck.ok) {
    return valueCheck;
  }

  const idResult = resolveAuxiliaryId(
    collectReferenceSpecIds(graph),
    input.id,
    ctx,
    "reference_specs",
  );
  if (!idResult.ok) {
    return idResult;
  }

  const spec: ReferenceSpec = {
    id: idResult.value,
    entity_id: input.entity_id,
    kind: input.kind,
    label: labelCheck.value,
    value: valueCheck.value,
    created_at: ctx.now,
    updated_at: ctx.now,
  };

  return ok({
    graph: {
      ...graph,
      reference_specs: [...graph.reference_specs, spec],
    },
    spec,
  });
}

export function updateReferenceSpec(
  graph: CasaOpsGraph,
  specId: EntityId,
  patch: UpdateReferenceSpecPatch,
  ctx: MutationContext,
): Result<{ readonly graph: CasaOpsGraph; readonly spec: ReferenceSpec }, DomainError> {
  const nowCheck = validateIsoTimestamp(ctx.now);
  if (!nowCheck.ok) {
    return nowCheck;
  }

  const existing = graph.reference_specs.find((spec) => spec.id === specId);
  if (existing === undefined) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: specId,
      message: `Reference spec "${specId}" was not found.`,
    });
  }

  const nextKind = patch.kind !== undefined ? patch.kind : existing.kind;
  if (!isValidReferenceSpecKind(nextKind)) {
    return err({
      code: "INVALID_FIELD",
      entity_id: specId,
      message: `Invalid reference spec kind "${String(nextKind)}". Expected "note" or "link".`,
    });
  }

  const rawLabel = patch.label !== undefined ? patch.label : existing.label;
  const labelCheck = validateNonEmptyText(rawLabel, "label");
  if (!labelCheck.ok) {
    return labelCheck;
  }

  const rawValue = patch.value !== undefined ? patch.value : existing.value;
  const valueCheck = validateSpecValue(nextKind, rawValue);
  if (!valueCheck.ok) {
    return valueCheck;
  }

  const updatedSpec: ReferenceSpec = {
    ...existing,
    kind: nextKind,
    label: labelCheck.value,
    value: valueCheck.value,
    updated_at: ctx.now,
  };

  return ok({
    graph: {
      ...graph,
      reference_specs: graph.reference_specs.map((spec) =>
        spec.id === specId ? updatedSpec : spec,
      ),
    },
    spec: updatedSpec,
  });
}

export function removeReferenceSpec(
  graph: CasaOpsGraph,
  specId: EntityId,
): Result<GraphMutationOutput, DomainError> {
  const exists = graph.reference_specs.some((spec) => spec.id === specId);
  if (!exists) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: specId,
      message: `Reference spec "${specId}" was not found.`,
    });
  }

  return ok({
    graph: {
      ...graph,
      reference_specs: graph.reference_specs.filter((spec) => spec.id !== specId),
    },
  });
}

import { compareIds, type EntityLookup, getOwnRecordValue, isBlockableType } from "../graph";
import { validateRecurrenceRule } from "../recurrence";
import type { RecurrenceRule, RecurrenceWeekday } from "../recurrenceTypes";
import { err, ok, type Result } from "../result";
import type {
  CandidateEdge,
  CandidateEdgeCheck,
  CasaOpsGraph,
  DomainError,
  EntityId,
  Fixture,
  InSpaceEdge,
  Task,
  TaskStatus,
} from "../types";

const WEEKDAY_ORDER: Readonly<Record<RecurrenceWeekday, number>> = {
  mon: 0,
  tue: 1,
  wed: 2,
  thu: 3,
  fri: 4,
  sat: 5,
  sun: 6,
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Validates and normalizes an optional `Task.recurrence` write payload.
 * Canonicalizes `fixed_calendar` weekly `weekdays` into Monday-first (`mon..sun`) order
 * when all entries are valid and distinct before delegating strict validation to `validateRecurrenceRule`.
 */
function normalizeAndValidateRecurrenceInput(
  raw: unknown,
  fallback: RecurrenceRule | null,
): Result<RecurrenceRule | null, DomainError> {
  if (raw === undefined) {
    return ok(fallback);
  }
  if (raw === null) {
    return ok(null);
  }

  let candidate: unknown = raw;
  if (
    isPlainObject(raw) &&
    raw.mode === "fixed_calendar" &&
    raw.unit === "week" &&
    Array.isArray(raw.weekdays) &&
    raw.weekdays.length > 0
  ) {
    const rawWeekdays: readonly unknown[] = raw.weekdays;
    const seen = new Set<string>();
    let allValidDistinct = true;
    for (const item of rawWeekdays) {
      if (typeof item !== "string" || !Object.hasOwn(WEEKDAY_ORDER, item) || seen.has(item)) {
        allValidDistinct = false;
        break;
      }
      seen.add(item);
    }
    if (allValidDistinct) {
      const sortedWeekdays = [...(rawWeekdays as RecurrenceWeekday[])].sort(
        (a, b) => WEEKDAY_ORDER[a] - WEEKDAY_ORDER[b],
      );
      candidate = { ...raw, weekdays: sortedWeekdays };
    }
  }

  return validateRecurrenceRule(candidate);
}

/**
 * Enforces recurrence and containment invariants on `createTask`.
 */
export function validateCreateTaskGuards(
  recurrenceInput: unknown,
  status: TaskStatus,
  parentId: EntityId | null,
  parentEntity: Task | null,
  explicitId: EntityId | undefined,
  title: string,
): Result<RecurrenceRule | null, DomainError> {
  const recurrenceRes = normalizeAndValidateRecurrenceInput(recurrenceInput, null);
  if (!recurrenceRes.ok) {
    return recurrenceRes;
  }
  const recurrence = recurrenceRes.value;

  if (recurrence !== null && status === "done") {
    return err({
      code: "INVALID_STATUS_TRANSITION",
      ...(explicitId !== undefined ? { entity_id: explicitId } : {}),
      message: 'Recurring task cannot be created with status "done".',
    });
  }

  if (recurrence !== null && parentId !== null) {
    return err({
      code: "RECURRING_TASK_GRAPH_CONFLICT",
      ...(explicitId !== undefined ? { entity_id: explicitId } : {}),
      message: "Recurring task cannot have a parent task.",
    });
  }

  if (parentEntity !== null && parentEntity.recurrence !== null) {
    return err({
      code: "RECURRING_TASK_GRAPH_CONFLICT",
      entity_id: parentEntity.id,
      message: `Task cannot have recurring task "${parentEntity.id}" as its parent.`,
    });
  }

  if (
    parentEntity !== null &&
    parentEntity.status === "done" &&
    status !== "done" &&
    status !== "canceled"
  ) {
    return err({
      code: "CONTAINMENT_INCONSISTENCY",
      entity_id: parentEntity.id,
      message: `Cannot attach unresolved task "${title}" under completed parent task "${parentEntity.title}" (${parentEntity.id}).`,
    });
  }

  return ok(recurrence);
}

/**
 * Enforces recurrence structural & lifecycle invariants on `updateTask`.
 */
export function validateUpdateTaskRecurrence(
  graph: CasaOpsGraph,
  existing: Task,
  recurrencePatch: unknown,
): Result<RecurrenceRule | null, DomainError> {
  if (recurrencePatch === undefined) {
    return ok(existing.recurrence);
  }
  const recurrenceRes = normalizeAndValidateRecurrenceInput(recurrencePatch, existing.recurrence);
  if (!recurrenceRes.ok) {
    return recurrenceRes;
  }
  const nextRecurrence = recurrenceRes.value;
  if (nextRecurrence === null) {
    return ok(null);
  }

  if (existing.status === "done") {
    return err({
      code: "INVALID_STATUS_TRANSITION",
      entity_id: existing.id,
      message: `Completed task "${existing.id}" cannot become recurring while status is "done".`,
    });
  }

  if (existing.parent_id !== null) {
    return err({
      code: "RECURRING_TASK_GRAPH_CONFLICT",
      entity_id: existing.id,
      message: `Task "${existing.id}" cannot become recurring while it has a parent task.`,
    });
  }

  for (const task of Object.values(graph.tasks)) {
    if (task.parent_id === existing.id) {
      return err({
        code: "RECURRING_TASK_GRAPH_CONFLICT",
        entity_id: existing.id,
        message: `Task "${existing.id}" cannot become recurring while it has child tasks.`,
      });
    }
  }

  if (graph.edges.fulfills.some((edge) => edge.task_id === existing.id)) {
    return err({
      code: "RECURRING_TASK_GRAPH_CONFLICT",
      entity_id: existing.id,
      message: `Task "${existing.id}" cannot become recurring while linked to a deliverable via FULFILLS.`,
    });
  }

  if (graph.edges.advances.some((edge) => edge.task_id === existing.id)) {
    return err({
      code: "RECURRING_TASK_GRAPH_CONFLICT",
      entity_id: existing.id,
      message: `Task "${existing.id}" cannot become recurring while linked to a gate via ADVANCES.`,
    });
  }

  if (graph.edges.depends_on.some((edge) => edge.to_id === existing.id)) {
    return err({
      code: "RECURRING_TASK_GRAPH_CONFLICT",
      entity_id: existing.id,
      message: `Task "${existing.id}" cannot become recurring while other items depend on it.`,
    });
  }

  return ok(nextRecurrence);
}

/**
 * Enforces recurring sink invariants and `TARGETS`/`FULFILLS` mutual exclusion in `checkCandidateEdge`.
 */
export function checkCandidateEdgeRecurrenceAndTargets(
  graph: CasaOpsGraph,
  candidateEdge: CandidateEdge,
  subject: EntityLookup,
  target: EntityLookup,
): Extract<CandidateEdgeCheck, { readonly allowed: false }> | null {
  switch (candidateEdge.type) {
    case "depends_on":
      if (target.type === "task" && target.entity.recurrence !== null) {
        return {
          allowed: false,
          code: "RECURRING_TASK_GRAPH_CONFLICT",
          direction_hint: "invalid_endpoint",
          message: `Entity "${candidateEdge.from_id}" cannot depend on recurring task "${candidateEdge.to_id}".`,
        };
      }
      return null;

    case "fulfills":
      if (subject.type === "task" && subject.entity.recurrence !== null) {
        return {
          allowed: false,
          code: "RECURRING_TASK_GRAPH_CONFLICT",
          direction_hint: "invalid_endpoint",
          message: `Recurring task "${candidateEdge.task_id}" cannot have FULFILLS edges.`,
        };
      }
      if (graph.edges.targets.some((edge) => edge.entity_id === candidateEdge.task_id)) {
        return {
          allowed: false,
          code: "INVALID_EDGE_ENDPOINT",
          direction_hint: "invalid_endpoint",
          message:
            "Remove direct fixture links before linking this task to a renovation deliverable.",
        };
      }
      return null;

    case "advances":
      if (subject.type === "task" && subject.entity.recurrence !== null) {
        return {
          allowed: false,
          code: "RECURRING_TASK_GRAPH_CONFLICT",
          direction_hint: "invalid_endpoint",
          message: `Recurring task "${candidateEdge.task_id}" cannot have ADVANCES edges.`,
        };
      }
      return null;

    case "parent_of":
      if (subject.type === "task" && subject.entity.recurrence !== null) {
        return {
          allowed: false,
          code: "RECURRING_TASK_GRAPH_CONFLICT",
          direction_hint: "invalid_endpoint",
          message: `Recurring task "${candidateEdge.child_id}" cannot have a parent task.`,
        };
      }
      if (target.type === "task" && target.entity.recurrence !== null) {
        return {
          allowed: false,
          code: "RECURRING_TASK_GRAPH_CONFLICT",
          direction_hint: "invalid_endpoint",
          message: `Task "${candidateEdge.child_id}" cannot have recurring task "${candidateEdge.parent_id}" as its parent.`,
        };
      }
      return null;
  }
}

/**
 * Rejects discovery expansion on recurring tasks (`INVALID_DISCOVERY_EXPANSION`).
 */
export function checkDiscoveryTaskNotRecurring(task: Task): DomainError | null {
  if (task.recurrence !== null) {
    return {
      code: "INVALID_DISCOVERY_EXPANSION",
      message: `Recurring task "${task.id}" cannot be expanded via discovery.`,
      entity_id: task.id,
    };
  }
  return null;
}

/**
 * Validates an existing dependency target referenced by a discovery-spawned draft.
 */
export function validateDiscoveryDependsTarget(
  target: EntityLookup | null,
  targetId: EntityId,
): DomainError | null {
  if (target === null) {
    return {
      code: "ENTITY_NOT_FOUND",
      message: `Dependency target "${targetId}" not found.`,
      entity_id: targetId,
    };
  }
  if (!isBlockableType(target.type)) {
    return {
      code: "INVALID_EDGE_ENDPOINT",
      message: `Dependency target "${targetId}" is a "${target.type}", expected a blockable entity.`,
      entity_id: targetId,
    };
  }
  if (target.type === "task" && target.entity.recurrence !== null) {
    return {
      code: "RECURRING_TASK_GRAPH_CONFLICT",
      message: `Spawned item cannot depend on recurring task "${targetId}".`,
      entity_id: targetId,
    };
  }
  return null;
}

/**
 * Preserves room context for surviving Tasks targeting any deleted Fixture by materializing
 * `IN_SPACE(taskId, fallbackSpaceId)` unless the Task already has `IN_SPACE` or another surviving
 * `TARGETS` edge to a Fixture in `fallbackSpaceId`. Never writes dangling `IN_SPACE` edges.
 */
export function preserveTaskSpacesOnFixtureDelete(
  graph: CasaOpsGraph,
  deletedSet: ReadonlySet<EntityId>,
  baseNextInSpace: readonly InSpaceEdge[],
  moveItemsTo: EntityId | undefined,
): readonly InSpaceEdge[] {
  const deletedFixtureMap = new Map<EntityId, Fixture>();
  for (const id of deletedSet) {
    const fixture = getOwnRecordValue(graph.fixtures, id);
    if (fixture !== undefined) {
      deletedFixtureMap.set(id, fixture);
    }
  }
  if (deletedFixtureMap.size === 0) {
    return baseNextInSpace;
  }

  const existingInSpaceKeys = new Set<string>(
    baseNextInSpace.map((edge) => `${edge.entity_id}\0${edge.space_id}`),
  );

  const survivingTargetedSpaceKeys = new Set<string>();
  for (const edge of graph.edges.targets) {
    if (deletedSet.has(edge.entity_id) || deletedSet.has(edge.fixture_id)) {
      continue;
    }
    if (getOwnRecordValue(graph.tasks, edge.entity_id) === undefined) {
      continue;
    }
    const survivingFixture = getOwnRecordValue(graph.fixtures, edge.fixture_id);
    if (survivingFixture !== undefined && !deletedSet.has(survivingFixture.space_id)) {
      survivingTargetedSpaceKeys.add(`${edge.entity_id}\0${survivingFixture.space_id}`);
    }
  }

  const materialized: InSpaceEdge[] = [];
  for (const edge of graph.edges.targets) {
    const deletedFixture = deletedFixtureMap.get(edge.fixture_id);
    if (deletedFixture === undefined || deletedSet.has(edge.entity_id)) {
      continue;
    }
    if (getOwnRecordValue(graph.tasks, edge.entity_id) === undefined) {
      continue;
    }
    const fallbackSpaceId: EntityId | null = !deletedSet.has(deletedFixture.space_id)
      ? deletedFixture.space_id
      : moveItemsTo !== undefined && !deletedSet.has(moveItemsTo)
        ? moveItemsTo
        : null;
    if (fallbackSpaceId === null) {
      continue;
    }
    const pairKey = `${edge.entity_id}\0${fallbackSpaceId}`;
    if (existingInSpaceKeys.has(pairKey) || survivingTargetedSpaceKeys.has(pairKey)) {
      continue;
    }
    existingInSpaceKeys.add(pairKey);
    materialized.push({ entity_id: edge.entity_id, space_id: fallbackSpaceId });
  }

  if (materialized.length === 0) {
    return baseNextInSpace;
  }

  materialized.sort((a, b) => {
    const entityCmp = compareIds(a.entity_id, b.entity_id);
    return entityCmp !== 0 ? entityCmp : compareIds(a.space_id, b.space_id);
  });

  return [...baseNextInSpace, ...materialized];
}

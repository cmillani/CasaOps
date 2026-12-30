import { compareIds } from "./graph";
import { validateRecurrenceRule } from "./recurrence";
import type { RecurrenceRule, RecurrenceWeekday } from "./recurrenceTypes";
import type { SnapshotValidationIssue } from "./snapshot";
import { validateIsoDate } from "./temporal";
import type {
  CasaOpsGraph,
  EntityId,
  EntityType,
  FulfillsEdge,
  GraphValidationIssue,
  IsoDate,
  SystemTimelineEvent,
  TargetsEdge,
  TaskBallInCourt,
} from "./types";

const TASK_BALL_IN_COURT_SET: ReadonlySet<string> = new Set<TaskBallInCourt>(["me", "external"]);

const WEEKDAY_ORDER: Readonly<Record<RecurrenceWeekday, number>> = {
  mon: 0,
  tue: 1,
  wed: 2,
  thu: 3,
  fri: 4,
  sat: 5,
  sun: 6,
};

const RECURRENCE_ALLOWLISTS: Readonly<Record<string, readonly string[]>> = {
  after_completion: ["interval", "mode", "unit"],
  "fixed_calendar:day": ["anchor_date", "interval", "mode", "unit"],
  "fixed_calendar:week": ["anchor_date", "interval", "mode", "unit", "weekdays"],
  "fixed_calendar:month": ["anchor_date", "day_of_month", "interval", "mode", "unit"],
  "fixed_calendar:year": ["anchor_date", "day_of_month", "interval", "mode", "month", "unit"],
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function setOwnProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function validateRequiredIsoDate(
  value: unknown,
  path: string,
  issues: GraphValidationIssue[],
): IsoDate | null {
  if (typeof value !== "string") {
    issues.push({
      code: "INVALID_DATE",
      path,
      message: `Expected a YYYY-MM-DD ISO date string at "${path}".`,
    });
    return null;
  }
  const res = validateIsoDate(value);
  if (!res.ok) {
    issues.push({
      code: "INVALID_DATE",
      path,
      message: res.error.message,
    });
    return null;
  }
  return res.value;
}

function validateNullableIsoDate(
  value: unknown,
  path: string,
  issues: GraphValidationIssue[],
): IsoDate | null {
  if (value === null) {
    return null;
  }
  return validateRequiredIsoDate(value, path, issues);
}

/**
 * Validates `Task.recurrence` during `validateGraph`.
 */
export function validateTaskRecurrenceField(
  rawRecurrence: unknown,
  path: string,
  issues: GraphValidationIssue[],
): RecurrenceRule | null {
  if (rawRecurrence === null) {
    return null;
  }
  const result = validateRecurrenceRule(rawRecurrence);
  if (!result.ok) {
    issues.push({
      code: result.error.code,
      path,
      message: result.error.message,
    });
    return null;
  }
  return result.value;
}

/**
 * Validates `occurrence_completed` and `occurrence_skipped` system timeline events.
 */
export function validateOccurrenceTimelineEvent(
  rawEvent: Record<string, unknown>,
  eventType: "occurrence_completed" | "occurrence_skipped",
  path: string,
  issues: GraphValidationIssue[],
): SystemTimelineEvent | null {
  const startLen = issues.length;
  const dateField = eventType === "occurrence_completed" ? "completed_on" : "skipped_on";
  const actionDate = validateRequiredIsoDate(rawEvent[dateField], `${path}.${dateField}`, issues);
  const previousScheduledDate = validateNullableIsoDate(
    rawEvent.previous_scheduled_date,
    `${path}.previous_scheduled_date`,
    issues,
  );
  const nextScheduledDate = validateRequiredIsoDate(
    rawEvent.next_scheduled_date,
    `${path}.next_scheduled_date`,
    issues,
  );

  let previousBallInCourt: TaskBallInCourt | undefined;
  if (rawEvent.previous_ball_in_court !== undefined) {
    if (
      typeof rawEvent.previous_ball_in_court !== "string" ||
      !TASK_BALL_IN_COURT_SET.has(rawEvent.previous_ball_in_court)
    ) {
      issues.push({
        code: "INVALID_FIELD",
        path: `${path}.previous_ball_in_court`,
        message: `Invalid previous_ball_in_court value at "${path}.previous_ball_in_court".`,
      });
    } else {
      previousBallInCourt = rawEvent.previous_ball_in_court as TaskBallInCourt;
    }
  }

  let previousFollowUpDate: IsoDate | null | undefined;
  if (rawEvent.previous_follow_up_date !== undefined) {
    previousFollowUpDate = validateNullableIsoDate(
      rawEvent.previous_follow_up_date,
      `${path}.previous_follow_up_date`,
      issues,
    );
  }

  let note: string | undefined;
  if (rawEvent.note !== undefined) {
    if (typeof rawEvent.note !== "string" || rawEvent.note.trim().length === 0) {
      issues.push({
        code: "INVALID_FIELD",
        path: `${path}.note`,
        message: `Field "note" must be a non-empty string when present.`,
      });
    } else {
      note = rawEvent.note;
    }
  }

  if (issues.length !== startLen || actionDate === null || nextScheduledDate === null) {
    return null;
  }

  const optionalRecoveryFields = {
    ...(previousBallInCourt !== undefined ? { previous_ball_in_court: previousBallInCourt } : {}),
    ...(previousFollowUpDate !== undefined
      ? { previous_follow_up_date: previousFollowUpDate }
      : {}),
    ...(note !== undefined ? { note } : {}),
  };

  if (eventType === "occurrence_completed") {
    return {
      type: "occurrence_completed",
      completed_on: actionDate,
      previous_scheduled_date: previousScheduledDate,
      next_scheduled_date: nextScheduledDate,
      ...optionalRecoveryFields,
    };
  }

  return {
    type: "occurrence_skipped",
    skipped_on: actionDate,
    previous_scheduled_date: previousScheduledDate,
    next_scheduled_date: nextScheduledDate,
    ...optionalRecoveryFields,
  };
}

export type EndpointValidator = (
  rawId: unknown,
  allowedTypes: ReadonlySet<EntityType>,
  expectedDescription: string,
  path: string,
  entityTypes: ReadonlyMap<EntityId, EntityType>,
  issues: GraphValidationIssue[],
) => { readonly id: EntityId | null; readonly type: EntityType | null };

const TARGETS_SOURCE_TYPES: ReadonlySet<EntityType> = new Set<EntityType>(["deliverable", "task"]);
const FIXTURE_ONLY_TYPES: ReadonlySet<EntityType> = new Set<EntityType>(["fixture"]);

/**
 * Validates `edges.targets` (`Deliverable | standalone Task -> Fixture`), enforcing
 * duplicate detection and mutual exclusion with `edges.fulfills`.
 */
export function validateTargetsEdges(
  rawTargets: unknown,
  fulfills: readonly FulfillsEdge[],
  entityTypes: ReadonlyMap<EntityId, EntityType>,
  validateEndpoint: EndpointValidator,
  issues: GraphValidationIssue[],
): TargetsEdge[] {
  const targets: TargetsEdge[] = [];
  if (!Array.isArray(rawTargets)) {
    issues.push({
      code: "INVALID_FIELD",
      path: "edges.targets",
      message: `Field "edges.targets" must be an array.`,
    });
    return targets;
  }

  const tasksWithFulfills = new Set<EntityId>();
  for (const edge of fulfills) {
    tasksWithFulfills.add(edge.task_id);
  }

  const seen = new Set<string>();
  for (const [idx, raw] of rawTargets.entries()) {
    const basePath = `edges.targets[${idx}]`;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      issues.push({
        code: "INVALID_FIELD",
        path: basePath,
        message: `Edge at "${basePath}" must be a non-null JSON object.`,
      });
      continue;
    }
    const rawRec = raw as Record<string, unknown>;
    const entity = validateEndpoint(
      rawRec.entity_id,
      TARGETS_SOURCE_TYPES,
      "deliverable or task",
      `${basePath}.entity_id`,
      entityTypes,
      issues,
    );
    const fixture = validateEndpoint(
      rawRec.fixture_id,
      FIXTURE_ONLY_TYPES,
      "fixture",
      `${basePath}.fixture_id`,
      entityTypes,
      issues,
    );
    if (entity.id === null || fixture.id === null) {
      continue;
    }
    if (entity.type === "task" && tasksWithFulfills.has(entity.id)) {
      issues.push({
        code: "INVALID_EDGE_ENDPOINT",
        path: `${basePath}.entity_id`,
        message:
          "Tasks linked to a renovation deliverable reach fixtures through that deliverable.",
      });
      continue;
    }
    const key = `${entity.id}\0${fixture.id}`;
    if (seen.has(key)) {
      issues.push({
        code: "DUPLICATE_EDGE",
        path: basePath,
        message: `Duplicate targets edge from "${entity.id}" to "${fixture.id}".`,
      });
      continue;
    }
    seen.add(key);
    targets.push({ entity_id: entity.id, fixture_id: fixture.id });
  }

  return targets;
}

/**
 * Enforces recurring Task structural and lifecycle invariants across the graph:
 * - Never status === "done" while recurrence !== null (INVALID_STATUS_TRANSITION)
 * - No PARENT_OF (parent or child), FULFILLS, ADVANCES, or incoming DEPENDS_ON (RECURRING_TASK_GRAPH_CONFLICT)
 */
export function validateRecurringGraphInvariants(
  graph: CasaOpsGraph,
  issues: GraphValidationIssue[],
): void {
  const recurringTaskIds = new Set<EntityId>();
  const sortedTaskIds = Object.keys(graph.tasks).sort(compareIds);

  for (const id of sortedTaskIds) {
    const task = graph.tasks[id];
    if (task === undefined || task.recurrence === null) {
      continue;
    }
    recurringTaskIds.add(id);

    if (task.status === "done") {
      issues.push({
        code: "INVALID_STATUS_TRANSITION",
        path: `tasks.${id}.status`,
        message: `Recurring task "${id}" cannot have status "done". Complete an occurrence or turn off recurrence first.`,
      });
    }

    if (task.parent_id !== null) {
      issues.push({
        code: "RECURRING_TASK_GRAPH_CONFLICT",
        path: `tasks.${id}.parent_id`,
        message: `Recurring task "${id}" cannot have a parent task.`,
      });
    }
  }

  if (recurringTaskIds.size === 0) {
    return;
  }

  for (const id of sortedTaskIds) {
    const task = graph.tasks[id];
    if (task !== undefined && task.parent_id !== null && recurringTaskIds.has(task.parent_id)) {
      issues.push({
        code: "RECURRING_TASK_GRAPH_CONFLICT",
        path: `tasks.${id}.parent_id`,
        message: `Task "${id}" cannot have recurring task "${task.parent_id}" as its parent.`,
      });
    }
  }

  for (const [idx, edge] of graph.edges.fulfills.entries()) {
    if (recurringTaskIds.has(edge.task_id)) {
      issues.push({
        code: "RECURRING_TASK_GRAPH_CONFLICT",
        path: `edges.fulfills[${idx}]`,
        message: `Recurring task "${edge.task_id}" cannot have FULFILLS edges.`,
      });
    }
  }

  for (const [idx, edge] of graph.edges.advances.entries()) {
    if (recurringTaskIds.has(edge.task_id)) {
      issues.push({
        code: "RECURRING_TASK_GRAPH_CONFLICT",
        path: `edges.advances[${idx}]`,
        message: `Recurring task "${edge.task_id}" cannot have ADVANCES edges.`,
      });
    }
  }

  for (const [idx, edge] of graph.edges.depends_on.entries()) {
    if (recurringTaskIds.has(edge.to_id)) {
      issues.push({
        code: "RECURRING_TASK_GRAPH_CONFLICT",
        path: `edges.depends_on[${idx}]`,
        message: `Entity "${edge.from_id}" cannot depend on recurring task "${edge.to_id}".`,
      });
    }
  }
}

/**
 * Normalizes a Task's `recurrence` field during seed normalization:
 * - Strips unknown keys (emitting `UNKNOWN_FIELD` diagnostics with sorted allowed_fields)
 * - Normalizes `fixed_calendar` weekly `weekdays` into canonical `mon..sun` order when distinct valid tokens
 */
export function normalizeRecurrenceField(
  rawRecurrence: unknown,
  path: string,
  issues: SnapshotValidationIssue[],
): unknown {
  if (!isPlainObject(rawRecurrence)) {
    return rawRecurrence;
  }

  const mode = rawRecurrence.mode;
  const unit = rawRecurrence.unit;
  const variantKey =
    mode === "after_completion"
      ? "after_completion"
      : mode === "fixed_calendar" && typeof unit === "string"
        ? `fixed_calendar:${unit}`
        : null;
  const allowedFields = variantKey !== null ? RECURRENCE_ALLOWLISTS[variantKey] : undefined;

  if (allowedFields === undefined) {
    const clone: Record<string, unknown> = {};
    for (const key of Object.keys(rawRecurrence)) {
      setOwnProperty(clone, key, rawRecurrence[key]);
    }
    return clone;
  }

  const allowedSet = new Set(allowedFields);
  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(rawRecurrence).sort()) {
    if (!allowedSet.has(key)) {
      const issuePath = `${path}.${key}`;
      issues.push({
        code: "UNKNOWN_FIELD",
        path: issuePath,
        allowed_fields: allowedFields,
        message: `Unknown field "${key}" at "${issuePath}". Allowed fields: ${allowedFields.join(", ")}.`,
      });
      continue;
    }
    setOwnProperty(normalized, key, rawRecurrence[key]);
  }

  if (variantKey === "fixed_calendar:week" && Array.isArray(normalized.weekdays)) {
    const rawWeekdays: readonly unknown[] = normalized.weekdays;
    const seen = new Set<string>();
    let allValidDistinct = rawWeekdays.length > 0;
    for (const item of rawWeekdays) {
      if (typeof item !== "string" || !Object.hasOwn(WEEKDAY_ORDER, item) || seen.has(item)) {
        allValidDistinct = false;
        break;
      }
      seen.add(item);
    }
    if (allValidDistinct) {
      const sorted = [...(rawWeekdays as RecurrenceWeekday[])].sort(
        (a, b) => WEEKDAY_ORDER[a] - WEEKDAY_ORDER[b],
      );
      setOwnProperty(normalized, "weekdays", sorted);
    } else {
      setOwnProperty(normalized, "weekdays", [...rawWeekdays]);
    }
  }

  return normalized;
}

import { getOwnRecordValue } from "../graph";
import { RECURRING_LEAD_WINDOW_DAYS } from "../recurrence";
import { addIsoDays } from "../temporal";
import type {
  CasaOpsGraph,
  DerivedBlockableBase,
  DerivedTaskState,
  EntityId,
  IsoDate,
  RecurringUrgency,
  Task,
} from "../types";

export interface TaskOccurrenceStats {
  readonly last_completed_on: IsoDate | null;
  readonly occurrence_completion_count: number;
  readonly has_occurrence_history: boolean;
}

export interface TaskRecurrenceDerivedFields {
  readonly is_recurring: boolean;
  readonly is_within_recurring_lead_window: boolean;
  readonly recurring_urgency: RecurringUrgency | null;
  readonly last_completed_on: IsoDate | null;
  readonly occurrence_completion_count: number;
  readonly has_occurrence_history: boolean;
}

export interface RecurringTally {
  readonly recurring_total: number;
  readonly recurring_due_count: number;
  readonly recurring_overdue_count: number;
}

const MS_PER_DAY = 86_400_000;

/**
 * Computes exact signed day delta `to - from` for validated YYYY-MM-DD dates in UTC.
 */
export function diffIsoDays(from: IsoDate, to: IsoDate): number {
  const fromMs = Date.parse(`${from}T00:00:00Z`);
  const toMs = Date.parse(`${to}T00:00:00Z`);
  return Math.round((toMs - fromMs) / MS_PER_DAY);
}

export function isRecurringTask(graph: CasaOpsGraph, nodeId: EntityId): boolean {
  const task = getOwnRecordValue(graph.tasks, nodeId);
  return task !== undefined && task.recurrence !== null;
}

/**
 * Single linear scan over `graph.timeline` collecting occurrence completion counts,
 * latest `completed_on` date, and history presence for all tasks (including tasks
 * later retired or converted to one-time).
 */
function collectTaskOccurrenceStats(
  graph: CasaOpsGraph,
): ReadonlyMap<EntityId, TaskOccurrenceStats> {
  const stats = new Map<
    EntityId,
    { lastCompletedOn: IsoDate | null; count: number; hasHistory: boolean }
  >();

  for (const entry of graph.timeline) {
    if (entry.kind !== "system") {
      continue;
    }
    const { event } = entry;
    if (event.type !== "occurrence_completed" && event.type !== "occurrence_skipped") {
      continue;
    }
    let current = stats.get(entry.entity_id);
    if (current === undefined) {
      current = { lastCompletedOn: null, count: 0, hasHistory: true };
      stats.set(entry.entity_id, current);
    } else {
      current.hasHistory = true;
    }
    if (event.type === "occurrence_completed") {
      current.count += 1;
      if (current.lastCompletedOn === null || event.completed_on > current.lastCompletedOn) {
        current.lastCompletedOn = event.completed_on;
      }
    }
  }

  const result = new Map<EntityId, TaskOccurrenceStats>();
  for (const [taskId, entry] of stats.entries()) {
    result.set(taskId, {
      last_completed_on: entry.lastCompletedOn,
      occurrence_completion_count: entry.count,
      has_occurrence_history: entry.hasHistory,
    });
  }
  return result;
}

function deriveTaskRecurrenceState(
  task: Task,
  isBlocked: boolean,
  isEffectivelyDeferred: boolean,
  stats: TaskOccurrenceStats | undefined,
  today: IsoDate,
  leadWindowEnd: IsoDate,
): TaskRecurrenceDerivedFields {
  const isRecurring = task.recurrence !== null;
  const lastCompletedOn = stats?.last_completed_on ?? null;
  const occurrenceCompletionCount = stats?.occurrence_completion_count ?? 0;
  const hasOccurrenceHistory = stats?.has_occurrence_history ?? false;

  const isActiveUnblockedRecurring =
    isRecurring &&
    (task.status === "todo" || task.status === "in_progress") &&
    !isEffectivelyDeferred &&
    !isBlocked;

  if (!isActiveUnblockedRecurring) {
    return {
      is_recurring: isRecurring,
      is_within_recurring_lead_window: false,
      recurring_urgency: null,
      last_completed_on: lastCompletedOn,
      occurrence_completion_count: occurrenceCompletionCount,
      has_occurrence_history: hasOccurrenceHistory,
    };
  }

  let urgency: RecurringUrgency;
  if (task.scheduled_date === null) {
    urgency = "needs_schedule";
  } else if (task.scheduled_date < today) {
    urgency = "overdue";
  } else if (task.scheduled_date === today) {
    urgency = "due_today";
  } else if (task.scheduled_date <= leadWindowEnd) {
    urgency = "coming_up";
  } else {
    urgency = "far_future";
  }

  const isWithinLeadWindow = task.scheduled_date === null || task.scheduled_date <= leadWindowEnd;

  return {
    is_recurring: true,
    is_within_recurring_lead_window: isWithinLeadWindow,
    recurring_urgency: urgency,
    last_completed_on: lastCompletedOn,
    occurrence_completion_count: occurrenceCompletionCount,
    has_occurrence_history: hasOccurrenceHistory,
  };
}

export function createTaskRecurrenceDeriver(
  graph: CasaOpsGraph,
  today: IsoDate,
): (task: Task, base: DerivedBlockableBase) => TaskRecurrenceDerivedFields {
  const occurrenceStatsByTaskId = collectTaskOccurrenceStats(graph);
  const leadWindowEnd = addIsoDays(today, RECURRING_LEAD_WINDOW_DAYS);
  return (task: Task, base: DerivedBlockableBase): TaskRecurrenceDerivedFields =>
    deriveTaskRecurrenceState(
      task,
      base.is_blocked,
      base.is_effectively_deferred,
      occurrenceStatsByTaskId.get(task.id),
      today,
      leadWindowEnd,
    );
}

/**
 * Deduplicated tally of non-canceled recurring tasks for Space, Bundle, and Blueprint rollups.
 */
export function tallyRecurringTasks(
  taskIds: Iterable<EntityId>,
  graph: CasaOpsGraph,
  derivedTasks: Readonly<Record<EntityId, DerivedTaskState>>,
): RecurringTally {
  const seen = new Set<EntityId>();
  let recurringTotal = 0;
  let recurringDueCount = 0;
  let recurringOverdueCount = 0;

  for (const taskId of taskIds) {
    if (seen.has(taskId)) {
      continue;
    }
    const task = getOwnRecordValue(graph.tasks, taskId);
    if (
      task === undefined ||
      task.recurrence === null ||
      task.status === "canceled" ||
      task.status === "done"
    ) {
      continue;
    }
    seen.add(taskId);
    recurringTotal += 1;

    const urgency = getOwnRecordValue(derivedTasks, taskId)?.recurring_urgency ?? null;
    if (urgency === "overdue") {
      recurringDueCount += 1;
      recurringOverdueCount += 1;
    } else if (urgency === "due_today" || urgency === "needs_schedule") {
      recurringDueCount += 1;
    }
  }

  return {
    recurring_total: recurringTotal,
    recurring_due_count: recurringDueCount,
    recurring_overdue_count: recurringOverdueCount,
  };
}

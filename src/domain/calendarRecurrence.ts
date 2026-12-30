import type { CalendarCard } from "./calendar";
import { getOwnRecordValue } from "./graph";
import { formatRecurrenceSummary } from "./recurrence";
import type { CasaOpsGraph, DerivedGraphState, IsoDate, Task } from "./types";

export function formatTaskScheduleSummary(task: Task): string | null {
  return task.recurrence !== null ? formatRecurrenceSummary(task.recurrence) : null;
}

/**
 * Returns true when a blocked recurring task carries a past scheduled_date
 * that must be suppressed from Calendar overdue buckets and reminders.
 */
export function isBlockedRecurringPastScheduled(
  task: Task,
  isBlocked: boolean,
  today: IsoDate,
): boolean {
  return (
    task.recurrence !== null &&
    isBlocked &&
    task.scheduled_date !== null &&
    task.scheduled_date < today
  );
}

/**
 * Projects coalesced `occurrence_completed` timeline entries within `[windowStart, windowEnd]`
 * as muted completed Calendar cards (including paused, retired, or converted tasks).
 */
export function buildRecurringOccurrenceCards(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  today: IsoDate,
  windowStart: IsoDate,
  windowEnd: IsoDate,
): readonly CalendarCard[] {
  const seenKeys = new Set<string>();
  const cards: CalendarCard[] = [];

  for (const entry of graph.timeline) {
    if (entry.kind !== "system" || entry.event.type !== "occurrence_completed") {
      continue;
    }
    const completedOn = entry.event.completed_on;
    if (completedOn < windowStart || completedOn > windowEnd) {
      continue;
    }
    const task = getOwnRecordValue(graph.tasks, entry.entity_id);
    if (task === undefined) {
      continue;
    }
    const dedupeKey = `${task.id}\0${completedOn}`;
    if (seenKeys.has(dedupeKey)) {
      continue;
    }
    seenKeys.add(dedupeKey);

    const derivedTask = getOwnRecordValue(derived.tasks, task.id);
    cards.push({
      card_id: `${task.id}:completed:${completedOn}`,
      entity_id: task.id,
      entity_type: "task",
      date: completedOn,
      primary_kind: "scheduled",
      kinds: ["scheduled"],
      title: task.title,
      effective_priority: derivedTask?.effective_priority ?? task.priority,
      is_priority_inherited: derivedTask?.is_priority_inherited ?? false,
      blast_radius_total: derivedTask?.blast_radius.total ?? 0,
      ball_in_court: task.ball_in_court,
      execution_type: task.execution_type,
      is_completed: true,
      is_blocked: false,
      is_ready_to_unlock: false,
      open_child_count: derivedTask?.unresolved_child_count ?? 0,
      locked_sub_gate_count: 0,
      is_delegated_gate: false,
      conflict: null,
      blocked_context: null,
      is_overdue: false,
      is_today: completedOn === today,
      is_recurring: task.recurrence !== null,
      schedule_summary: formatTaskScheduleSummary(task),
      is_recurring_occurrence: true,
    });
  }

  return cards;
}

import { deriveGraphState } from "../derive";
import { getEffectiveUnresolvedDependencySources } from "../gprec";
import {
  buildGraphIndex,
  getOwnRecordValue,
  resolveAuxiliaryId,
  setOwnRecordValue,
} from "../graph";
import { computeNextRecurrenceDate } from "../recurrence";
import type {
  CompleteRecurringOccurrenceOptions,
  CreateRecurringWithInitialCompletionInput,
  RecurringCycleOutput,
  RevertOccurrenceOutput,
  SkipRecurringOccurrenceOptions,
} from "../recurrenceTypes";
import { err, ok, type Result } from "../result";
import { compareTimestamps, validateIsoDate, validateIsoTimestamp } from "../temporal";
import type {
  CasaOpsGraph,
  DomainError,
  EntityId,
  GraphMutationOutput,
  IsoDate,
  MutationContext,
  SystemTimelineEvent,
  Task,
  TimelineEntry,
} from "../types";
import { addDependency, addHasContact, addInBundle, addInSpace, addTargets } from "./edges";
import { createTask } from "./entities";

type OccurrenceEvent = Extract<
  SystemTimelineEvent,
  { readonly type: "occurrence_completed" | "occurrence_skipped" }
>;

type OccurrenceTimelineEntry = Extract<TimelineEntry, { readonly kind: "system" }> & {
  readonly event: OccurrenceEvent;
};

function isOccurrenceTimelineEntry(entry: TimelineEntry): entry is OccurrenceTimelineEntry {
  return (
    entry.kind === "system" &&
    (entry.event.type === "occurrence_completed" || entry.event.type === "occurrence_skipped")
  );
}

function withUpdatedTask(
  tasks: Readonly<Record<EntityId, Task>>,
  task: Task,
): Readonly<Record<EntityId, Task>> {
  const next: Record<EntityId, Task> = { ...tasks };
  setOwnRecordValue(next, task.id, task);
  return next;
}

function deduplicateIds(ids: readonly EntityId[] | undefined): readonly EntityId[] {
  if (ids === undefined || ids.length === 0) {
    return [];
  }
  const seen = new Set<EntityId>();
  const result: EntityId[] = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function validateOptionalNote(note: unknown, entityId?: EntityId): Result<string, DomainError> {
  if (note === undefined) {
    return ok("");
  }
  if (typeof note !== "string") {
    return err({
      code: "INVALID_FIELD",
      ...(entityId !== undefined ? { entity_id: entityId } : {}),
      message: 'Field "note" must be a string.',
    });
  }
  return ok(note.trim());
}

function executeRecurringCycle(
  graph: CasaOpsGraph,
  taskId: EntityId,
  today: IsoDate,
  action: "complete" | "skip",
  completedOn: IsoDate | undefined,
  note: unknown,
  ctx: MutationContext,
): Result<RecurringCycleOutput, DomainError> {
  const nowRes = validateIsoTimestamp(ctx.now);
  if (!nowRes.ok) {
    return nowRes;
  }
  const todayRes = validateIsoDate(today);
  if (!todayRes.ok) {
    return todayRes;
  }
  const validNow = nowRes.value;
  const validToday = todayRes.value;

  const task = getOwnRecordValue(graph.tasks, taskId);
  if (task === undefined) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: taskId,
      message: `Task "${taskId}" does not exist in the graph.`,
    });
  }

  if (task.recurrence === null) {
    return err({
      code: "INVALID_FIELD",
      entity_id: taskId,
      message: `Task "${taskId}" is not a recurring task.`,
    });
  }

  if (task.status !== "todo" && task.status !== "in_progress") {
    return err({
      code: "INVALID_STATUS_TRANSITION",
      entity_id: taskId,
      message: `Recurring task "${taskId}" with status "${task.status}" cannot be ${action === "complete" ? "completed" : "skipped"}.`,
    });
  }

  const noteRes = validateOptionalNote(note, taskId);
  if (!noteRes.ok) {
    return noteRes;
  }
  const trimmedNote = noteRes.value;

  let actionDate: IsoDate = validToday;
  if (action === "complete" && completedOn !== undefined) {
    const completedRes = validateIsoDate(completedOn);
    if (!completedRes.ok) {
      return completedRes;
    }
    if (completedRes.value > validToday) {
      return err({
        code: "INVALID_DATE",
        entity_id: taskId,
        message: `Completion date "${completedRes.value}" cannot be in the future relative to "${validToday}".`,
      });
    }
    actionDate = completedRes.value;
  }

  const derivedRes = deriveGraphState(graph, validToday);
  if (!derivedRes.ok) {
    return derivedRes;
  }
  const derivedTask = getOwnRecordValue(derivedRes.value.tasks, taskId);
  if (derivedTask?.is_blocked) {
    const blockingIds = getEffectiveUnresolvedDependencySources(
      graph,
      buildGraphIndex(graph),
      taskId,
    );
    return err({
      code: "BLOCKED_BY_DEPENDENCY",
      entity_id: taskId,
      blocking_ids: blockingIds,
      message: `Recurring task "${taskId}" is blocked by unresolved dependencies.`,
    });
  }

  const nextDateRes = computeNextRecurrenceDate(task.recurrence, {
    scheduled_date: task.scheduled_date,
    action_date: actionDate,
    action,
  });
  if (!nextDateRes.ok) {
    return nextDateRes;
  }
  const nextScheduledDate = nextDateRes.value;

  const existingTimelineIds = new Set<EntityId>(graph.timeline.map((entry) => entry.id));
  const timelineIdRes = resolveAuxiliaryId(existingTimelineIds, undefined, ctx, "timeline");
  if (!timelineIdRes.ok) {
    return timelineIdRes;
  }

  const sharedEventFields = {
    previous_scheduled_date: task.scheduled_date,
    next_scheduled_date: nextScheduledDate,
    previous_ball_in_court: task.ball_in_court,
    previous_follow_up_date: task.follow_up_date,
    ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
  };

  const event: OccurrenceEvent =
    action === "complete"
      ? {
          type: "occurrence_completed",
          completed_on: actionDate,
          ...sharedEventFields,
        }
      : {
          type: "occurrence_skipped",
          skipped_on: actionDate,
          ...sharedEventFields,
        };

  const timelineEntry: TimelineEntry = {
    id: timelineIdRes.value,
    entity_id: taskId,
    created_at: validNow,
    kind: "system",
    event,
  };

  const updatedTask: Task = {
    ...task,
    status: "todo",
    ball_in_court: "me",
    follow_up_date: null,
    scheduled_date: nextScheduledDate,
    updated_at: validNow,
  };

  const nextGraph: CasaOpsGraph = {
    ...graph,
    tasks: withUpdatedTask(graph.tasks, updatedTask),
    timeline: [...graph.timeline, timelineEntry],
  };

  return ok({
    graph: nextGraph,
    task: updatedTask,
    action_date: actionDate,
    previous_scheduled_date: task.scheduled_date,
    next_scheduled_date: nextScheduledDate,
    timeline_entry_id: timelineEntry.id,
  });
}

export function completeRecurringOccurrence(
  graph: CasaOpsGraph,
  taskId: EntityId,
  options: CompleteRecurringOccurrenceOptions,
  ctx: MutationContext,
): Result<RecurringCycleOutput, DomainError> {
  return executeRecurringCycle(
    graph,
    taskId,
    options.today,
    "complete",
    options.completed_on,
    options.note,
    ctx,
  );
}

export function skipRecurringOccurrence(
  graph: CasaOpsGraph,
  taskId: EntityId,
  options: SkipRecurringOccurrenceOptions,
  ctx: MutationContext,
): Result<RecurringCycleOutput, DomainError> {
  return executeRecurringCycle(graph, taskId, options.today, "skip", undefined, options.note, ctx);
}

export function createRecurringTaskWithInitialCompletion(
  graph: CasaOpsGraph,
  input: CreateRecurringWithInitialCompletionInput,
  ctx: MutationContext,
): Result<RecurringCycleOutput, DomainError> {
  const nowRes = validateIsoTimestamp(ctx.now);
  if (!nowRes.ok) {
    return nowRes;
  }
  const todayRes = validateIsoDate(input.today);
  if (!todayRes.ok) {
    return todayRes;
  }
  const validToday = todayRes.value;

  if (input.recurrence === null || input.recurrence === undefined) {
    return err({
      code: "INVALID_FIELD",
      message: "createRecurringTaskWithInitialCompletion requires a non-null recurrence rule.",
    });
  }

  let validCompletedOn: IsoDate = validToday;
  if (input.completed_on !== undefined) {
    const completedRes = validateIsoDate(input.completed_on);
    if (!completedRes.ok) {
      return completedRes;
    }
    if (completedRes.value > validToday) {
      return err({
        code: "INVALID_DATE",
        message: `Completion date "${completedRes.value}" cannot be in the future relative to "${validToday}".`,
      });
    }
    validCompletedOn = completedRes.value;
  }

  const noteRes = validateOptionalNote(input.completion_note);
  if (!noteRes.ok) {
    return noteRes;
  }

  const createdRes = createTask(graph, input, ctx);
  if (!createdRes.ok) {
    return createdRes;
  }

  let workingGraph = createdRes.value.graph;
  const taskId = createdRes.value.entity.id;

  for (const spaceId of deduplicateIds(input.space_ids)) {
    const res = addInSpace(workingGraph, taskId, spaceId);
    if (!res.ok) {
      return res;
    }
    workingGraph = res.value.graph;
  }

  for (const fixtureId of deduplicateIds(input.fixture_ids)) {
    const res = addTargets(workingGraph, taskId, fixtureId);
    if (!res.ok) {
      return res;
    }
    workingGraph = res.value.graph;
  }

  for (const bundleId of deduplicateIds(input.bundle_ids)) {
    const res = addInBundle(workingGraph, taskId, bundleId);
    if (!res.ok) {
      return res;
    }
    workingGraph = res.value.graph;
  }

  for (const contactId of deduplicateIds(input.contact_ids)) {
    const res = addHasContact(workingGraph, taskId, contactId, null);
    if (!res.ok) {
      return res;
    }
    workingGraph = res.value.graph;
  }

  for (const depId of deduplicateIds(input.depends_on_ids)) {
    const res = addDependency(workingGraph, taskId, depId);
    if (!res.ok) {
      return res;
    }
    workingGraph = res.value.graph;
  }

  return completeRecurringOccurrence(
    workingGraph,
    taskId,
    {
      today: validToday,
      completed_on: validCompletedOn,
      ...(noteRes.value.length > 0 ? { note: noteRes.value } : {}),
    },
    ctx,
  );
}

export function updateRecurringOccurrenceNote(
  graph: CasaOpsGraph,
  taskId: EntityId,
  entryId: EntityId,
  note: string | null,
  ctx: MutationContext,
): Result<GraphMutationOutput, DomainError> {
  const nowRes = validateIsoTimestamp(ctx.now);
  if (!nowRes.ok) {
    return nowRes;
  }

  const task = getOwnRecordValue(graph.tasks, taskId);
  if (task === undefined) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: taskId,
      message: `Task "${taskId}" does not exist in the graph.`,
    });
  }

  if (note !== null && typeof note !== "string") {
    return err({
      code: "INVALID_FIELD",
      entity_id: taskId,
      message: 'Field "note" must be a string or null.',
    });
  }
  const trimmedNote = note === null ? "" : note.trim();

  const entryIndex = graph.timeline.findIndex((entry) => entry.id === entryId);
  const existingEntry = entryIndex === -1 ? undefined : graph.timeline[entryIndex];
  if (existingEntry === undefined || existingEntry.entity_id !== taskId) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: entryId,
      message: `Occurrence timeline entry "${entryId}" was not found for task "${taskId}".`,
    });
  }

  if (!isOccurrenceTimelineEntry(existingEntry)) {
    return err({
      code: "INVALID_FIELD",
      entity_id: entryId,
      message: `Timeline entry "${entryId}" is not a recurring occurrence event.`,
    });
  }

  const { note: _prevNote, ...eventWithoutNote } = existingEntry.event;
  const nextEvent: OccurrenceEvent =
    trimmedNote.length > 0 ? { ...eventWithoutNote, note: trimmedNote } : eventWithoutNote;

  const updatedEntry: TimelineEntry = {
    ...existingEntry,
    event: nextEvent,
  };

  const nextTimeline = graph.timeline.map((entry, idx) =>
    idx === entryIndex ? updatedEntry : entry,
  );

  return ok({
    graph: {
      ...graph,
      timeline: nextTimeline,
    },
  });
}

export function revertLatestRecurringOccurrence(
  graph: CasaOpsGraph,
  taskId: EntityId,
  ctx: MutationContext,
): Result<RevertOccurrenceOutput, DomainError> {
  const nowRes = validateIsoTimestamp(ctx.now);
  if (!nowRes.ok) {
    return nowRes;
  }
  const validNow = nowRes.value;

  const task = getOwnRecordValue(graph.tasks, taskId);
  if (task === undefined) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: taskId,
      message: `Task "${taskId}" does not exist in the graph.`,
    });
  }

  let latestIndex = -1;
  let latestEntry: OccurrenceTimelineEntry | null = null;
  for (let idx = 0; idx < graph.timeline.length; idx += 1) {
    const entry = graph.timeline[idx];
    if (entry === undefined || entry.entity_id !== taskId || !isOccurrenceTimelineEntry(entry)) {
      continue;
    }
    if (latestEntry === null || compareTimestamps(entry.created_at, latestEntry.created_at) >= 0) {
      latestIndex = idx;
      latestEntry = entry;
    }
  }

  if (latestEntry === null || latestIndex === -1) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: taskId,
      message: `Task "${taskId}" has no recurring occurrence history entries to revert.`,
    });
  }

  const nextTimeline = graph.timeline.filter((_, idx) => idx !== latestIndex);
  const event = latestEntry.event;

  const shouldRestoreSchedule =
    task.recurrence !== null &&
    task.status !== "canceled" &&
    task.scheduled_date === event.next_scheduled_date;

  let updatedTask: Task = task;
  if (shouldRestoreSchedule) {
    const shouldRestoreOwnership = task.ball_in_court === "me" && task.follow_up_date === null;
    updatedTask = {
      ...task,
      scheduled_date: event.previous_scheduled_date,
      ...(shouldRestoreOwnership
        ? {
            ball_in_court: event.previous_ball_in_court ?? "me",
            follow_up_date: event.previous_follow_up_date ?? null,
          }
        : {}),
      updated_at: validNow,
    };
  }

  const nextGraph: CasaOpsGraph = {
    ...graph,
    tasks: shouldRestoreSchedule ? withUpdatedTask(graph.tasks, updatedTask) : graph.tasks,
    timeline: nextTimeline,
  };

  return ok({
    graph: nextGraph,
    task: updatedTask,
    removed_entry_id: latestEntry.id,
    restored_scheduled_date: shouldRestoreSchedule,
  });
}

import { useCallback, useMemo, useState } from "react";
import {
  addIsoDays,
  type CreateRecurringWithInitialCompletionInput,
  completeRecurringOccurrence,
  createRecurringTaskWithInitialCompletion,
  type EntityId,
  type GraphMutationOutput,
  getEntityTitle,
  getOwnRecordValue,
  type IsoDate,
  ok,
  type RecurringCycleOutput,
  type RevertOccurrenceOutput,
  revertLatestRecurringOccurrence,
  skipRecurringOccurrence,
  transitionStatus,
  updateRecurringOccurrenceNote,
  updateTask,
} from "../../domain";
import { formatShortDate } from "../format/dates";
import type { CasaOpsProviderRuntime } from "./appProviderRuntime";
import type { AtomicCommitResult, RefinementPromotionAction } from "./context";

export interface OccurrenceNotePopoverTarget {
  readonly taskId: EntityId;
  readonly entryId: EntityId;
  readonly initialNote?: string;
}

export interface RecurrenceActionsContract {
  readonly completeRecurringTask: (
    taskId: EntityId,
    options?: {
      readonly completed_on?: IsoDate;
      readonly note?: string;
      readonly viewDateOnToast?: boolean;
    },
  ) => Promise<AtomicCommitResult<RecurringCycleOutput>>;
  readonly skipRecurringTask: (
    taskId: EntityId,
    note?: string,
  ) => Promise<AtomicCommitResult<RecurringCycleOutput>>;
  readonly createRecurringTaskDoneToday: (
    input: Omit<CreateRecurringWithInitialCompletionInput, "today">,
  ) => Promise<AtomicCommitResult<RecurringCycleOutput>>;
  readonly editRecurringOccurrenceNote: (
    taskId: EntityId,
    entryId: EntityId,
    note: string | null,
  ) => Promise<AtomicCommitResult<GraphMutationOutput>>;
  readonly undoLatestRecurringOccurrence: (
    taskId: EntityId,
  ) => Promise<AtomicCommitResult<RevertOccurrenceOutput>>;
  readonly resumeOrReopenRoutine: (
    taskId: EntityId,
    nextScheduledDate: IsoDate | null,
  ) => Promise<AtomicCommitResult<GraphMutationOutput>>;
  readonly openOccurrenceNotePopover: (target: OccurrenceNotePopoverTarget) => void;
}

export interface UseRecurrenceActionsResult {
  readonly actions: RecurrenceActionsContract;
  readonly occurrenceNoteTarget: OccurrenceNotePopoverTarget | null;
  readonly closeOccurrenceNotePopover: () => void;
}

export function useRecurrenceActions(runtime: CasaOpsProviderRuntime): UseRecurrenceActionsResult {
  const { effectiveGraphRef, todayRef, routeCalendarStartRef, commitGraphMutation } = runtime;
  const [occurrenceNoteTarget, setOccurrenceNoteTarget] =
    useState<OccurrenceNotePopoverTarget | null>(null);

  const openOccurrenceNotePopover = useCallback((target: OccurrenceNotePopoverTarget) => {
    setOccurrenceNoteTarget(target);
  }, []);

  const closeOccurrenceNotePopover = useCallback(() => {
    setOccurrenceNoteTarget(null);
  }, []);

  const completeRecurringTask = useCallback<RecurrenceActionsContract["completeRecurringTask"]>(
    async (taskId, options) => {
      const title = getEntityTitle(effectiveGraphRef.current, taskId) ?? taskId;
      return commitGraphMutation(
        (g, ctx, currentToday) =>
          completeRecurringOccurrence(
            g,
            taskId,
            {
              today: currentToday,
              ...(options?.completed_on !== undefined
                ? { completed_on: options.completed_on }
                : {}),
              ...(options?.note !== undefined ? { note: options.note } : {}),
            },
            ctx,
          ),
        (output) => {
          const currentToday = todayRef.current;
          const nextDueText = formatShortDate(output.next_scheduled_date, currentToday);
          const promotions: RefinementPromotionAction[] = [
            {
              label: "Add note",
              kind: "add_occurrence_note",
              entityId: taskId,
              entryId: output.timeline_entry_id,
              ...(options?.note !== undefined ? { initialNote: options.note } : {}),
            },
          ];

          if (options?.viewDateOnToast === true) {
            const visibleStart = routeCalendarStartRef.current ?? currentToday;
            const visibleEnd = addIsoDays(visibleStart, 6);
            if (
              output.next_scheduled_date < visibleStart ||
              output.next_scheduled_date > visibleEnd
            ) {
              promotions.push({
                label: `View ${nextDueText}`,
                kind: "jump_calendar_date",
                calendarDate: output.next_scheduled_date,
              });
            }
          }

          return {
            undoLabel: `Mark ${title} done`,
            refinement: {
              summary: `Marked done · Next due ${nextDueText}`,
              targetEntityId: taskId,
              targetEntityType: "task",
              showDatePresets: false,
              showNoteAction: false,
              promotions,
            },
          };
        },
      );
    },
    [commitGraphMutation, effectiveGraphRef, routeCalendarStartRef, todayRef],
  );

  const skipRecurringTask = useCallback<RecurrenceActionsContract["skipRecurringTask"]>(
    async (taskId, note) => {
      const title = getEntityTitle(effectiveGraphRef.current, taskId) ?? taskId;
      return commitGraphMutation(
        (g, ctx, currentToday) =>
          skipRecurringOccurrence(
            g,
            taskId,
            {
              today: currentToday,
              ...(note !== undefined ? { note } : {}),
            },
            ctx,
          ),
        (output) => {
          const nextDueText = formatShortDate(output.next_scheduled_date, todayRef.current);
          return {
            undoLabel: `Skip ${title}`,
            refinement: {
              summary: `Skipped cycle · Next due ${nextDueText}`,
              targetEntityId: taskId,
              targetEntityType: "task",
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );
    },
    [commitGraphMutation, effectiveGraphRef, todayRef],
  );

  const createRecurringTaskDoneToday = useCallback<
    RecurrenceActionsContract["createRecurringTaskDoneToday"]
  >(
    async (input) =>
      commitGraphMutation(
        (g, ctx, currentToday) =>
          createRecurringTaskWithInitialCompletion(g, { ...input, today: currentToday }, ctx),
        (output) => {
          const nextDueText = formatShortDate(output.next_scheduled_date, todayRef.current);
          return {
            undoLabel: `Add ${output.task.title}`,
            refinement: {
              summary: `Marked done · Next due ${nextDueText}`,
              targetEntityId: output.task.id,
              targetEntityType: "task",
              showDatePresets: false,
              showNoteAction: false,
              promotions: [
                {
                  label: "Add note",
                  kind: "add_occurrence_note",
                  entityId: output.task.id,
                  entryId: output.timeline_entry_id,
                  ...(input.completion_note !== undefined
                    ? { initialNote: input.completion_note }
                    : {}),
                },
              ],
            },
          };
        },
      ),
    [commitGraphMutation, todayRef],
  );

  const editRecurringOccurrenceNote = useCallback<
    RecurrenceActionsContract["editRecurringOccurrenceNote"]
  >(
    async (taskId, entryId, note) => {
      const title = getEntityTitle(effectiveGraphRef.current, taskId) ?? taskId;
      return commitGraphMutation(
        (g, ctx) => updateRecurringOccurrenceNote(g, taskId, entryId, note, ctx),
        () => {
          const hasNote = note !== null && note.trim().length > 0;
          return {
            undoLabel: `Edit note on ${title}`,
            refinement: {
              summary: hasNote
                ? `Saved maintenance note for "${title}"`
                : `Cleared note for "${title}"`,
              targetEntityId: taskId,
              targetEntityType: "task",
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );
    },
    [commitGraphMutation, effectiveGraphRef],
  );

  const undoLatestRecurringOccurrence = useCallback<
    RecurrenceActionsContract["undoLatestRecurringOccurrence"]
  >(
    async (taskId) => {
      const title = getEntityTitle(effectiveGraphRef.current, taskId) ?? taskId;
      return commitGraphMutation(
        (g, ctx) => revertLatestRecurringOccurrence(g, taskId, ctx),
        (output) => {
          const restoredDue =
            output.restored_scheduled_date && output.task.scheduled_date !== null
              ? ` · Restored due ${formatShortDate(output.task.scheduled_date, todayRef.current)}`
              : output.restored_scheduled_date
                ? " · Restored due date"
                : " · Kept current due date";
          return {
            undoLabel: `Revert last cycle of ${title}`,
            refinement: {
              summary: `Undid last cycle for "${title}"${restoredDue}`,
              targetEntityId: taskId,
              targetEntityType: "task",
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );
    },
    [commitGraphMutation, effectiveGraphRef, todayRef],
  );

  const resumeOrReopenRoutine = useCallback<RecurrenceActionsContract["resumeOrReopenRoutine"]>(
    async (taskId, nextScheduledDate) => {
      const currentTask = getOwnRecordValue(effectiveGraphRef.current.tasks, taskId);
      const title = currentTask?.title ?? taskId;
      const wasRetired = currentTask?.status === "canceled";
      return commitGraphMutation(
        (g, ctx, currentToday) => {
          const transitioned = transitionStatus(g, taskId, "todo", ctx, currentToday);
          if (!transitioned.ok) {
            return transitioned;
          }
          const updatedTask = getOwnRecordValue(transitioned.value.graph.tasks, taskId);
          if (updatedTask !== undefined && updatedTask.scheduled_date !== nextScheduledDate) {
            const patched = updateTask(
              transitioned.value.graph,
              taskId,
              { scheduled_date: nextScheduledDate },
              ctx,
            );
            if (!patched.ok) {
              return patched;
            }
            return ok({ graph: patched.value.graph });
          }
          return ok({ graph: transitioned.value.graph });
        },
        () => {
          const verb = wasRetired ? "Reopened" : "Resumed";
          const dueSuffix =
            nextScheduledDate !== null
              ? ` · Next due ${formatShortDate(nextScheduledDate, todayRef.current)}`
              : "";
          return {
            undoLabel: `${wasRetired ? "Reopen" : "Resume"} ${title}`,
            refinement: {
              summary: `${verb} "${title}"${dueSuffix}`,
              targetEntityId: taskId,
              targetEntityType: "task",
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );
    },
    [commitGraphMutation, effectiveGraphRef, todayRef],
  );

  const actions = useMemo<RecurrenceActionsContract>(
    () => ({
      completeRecurringTask,
      skipRecurringTask,
      createRecurringTaskDoneToday,
      editRecurringOccurrenceNote,
      undoLatestRecurringOccurrence,
      resumeOrReopenRoutine,
      openOccurrenceNotePopover,
    }),
    [
      completeRecurringTask,
      skipRecurringTask,
      createRecurringTaskDoneToday,
      editRecurringOccurrenceNote,
      undoLatestRecurringOccurrence,
      resumeOrReopenRoutine,
      openOccurrenceNotePopover,
    ],
  );

  return {
    actions,
    occurrenceNoteTarget,
    closeOccurrenceNotePopover,
  };
}

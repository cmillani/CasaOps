import { Repeat } from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import {
  computeInitialRecurrenceDate,
  type DerivedTaskState,
  formatRecurrenceSummary,
  type RecurrenceRule,
  type Task,
  updateTask,
} from "../../../domain";
import { RecurrencePicker } from "../../components/RecurrencePicker";
import { useCasaOpsApp } from "../../state/context";
import drawerStyles from "../EntityInspectionDrawer.module.css";
import styles from "./InspectorRecurring.module.css";

export interface InspectorTaskRepeatRowProps {
  readonly task: Task;
  readonly derivedTask: DerivedTaskState | null;
  readonly isBusy: boolean;
}

export function InspectorTaskRepeatRow({
  task,
  derivedTask,
  isBusy,
}: InspectorTaskRepeatRowProps): React.JSX.Element {
  const { graph, today, commitAtomicGraphChange } = useCasaOpsApp();
  const [isOpen, setIsOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setIsOpen(false);
  }, [task.id]);

  // Exact plain-English inline explanations when a one-time task is structurally ineligible
  let ineligibleReason: string | null = null;
  if (task.recurrence === null) {
    if (graph.edges.fulfills.some((edge) => edge.task_id === task.id)) {
      ineligibleReason =
        "Tasks linked to a renovation item can't repeat. Unlink the renovation item below or create a separate routine.";
    } else if (graph.edges.advances.some((edge) => edge.task_id === task.id)) {
      ineligibleReason =
        "Tasks advancing an external hold can't repeat. Create a separate routine instead.";
    } else if (
      task.parent_id !== null ||
      Object.values(graph.tasks).some((candidate) => candidate.parent_id === task.id)
    ) {
      ineligibleReason =
        "Tasks with subtasks can't repeat. Move checklist steps into Description or create a separate routine.";
    } else if (graph.edges.depends_on.some((edge) => edge.to_id === task.id)) {
      ineligibleReason =
        "Other items are waiting on this task to finish once, so it can't repeat. Create a separate routine instead.";
    } else if (task.status === "done") {
      ineligibleReason =
        "Completed one-time tasks can't repeat. Reopen it first or create a separate routine.";
    }
  }

  const handleRuleChange = async (nextRule: RecurrenceRule | null) => {
    if (isBusy || isSaving) return;
    setIsSaving(true);
    try {
      await commitAtomicGraphChange(
        (currentGraph, ctx, currentToday) => {
          const isBlocked = derivedTask?.is_blocked === true;
          const shouldInitDate =
            task.recurrence === null &&
            nextRule !== null &&
            task.scheduled_date === null &&
            !isBlocked &&
            (task.status === "todo" || task.status === "in_progress");
          let nextScheduledDate = task.scheduled_date;
          if (shouldInitDate && nextRule !== null) {
            const initRes = computeInitialRecurrenceDate(nextRule, currentToday);
            if (initRes.ok) {
              nextScheduledDate = initRes.value;
            }
          }
          return updateTask(
            currentGraph,
            task.id,
            {
              recurrence: nextRule,
              ...(shouldInitDate ? { scheduled_date: nextScheduledDate } : {}),
            },
            ctx,
          );
        },
        () => {
          const summary =
            nextRule !== null
              ? `Set repeat on "${task.title}" (${formatRecurrenceSummary(nextRule)})`
              : `Converted "${task.title}" to a one-time task`;
          return {
            undoLabel: summary,
            refinement: {
              summary,
              targetEntityId: task.id,
              targetEntityType: "task",
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className={`${drawerStyles.metaItem} ${drawerStyles.fullWidthMeta} ${styles.repeatRow}`}>
      <div className={styles.repeatRowHeader}>
        <div className={drawerStyles.metaItem}>
          <span className={drawerStyles.metaLabel}>Repeat</span>
          <span className={drawerStyles.metaValue}>
            {task.recurrence !== null ? formatRecurrenceSummary(task.recurrence) : "Off (One-time)"}
          </span>
        </div>
        <button
          type="button"
          className={drawerStyles.compactButton}
          disabled={isBusy || isSaving || ineligibleReason !== null}
          aria-expanded={isOpen}
          onClick={() => setIsOpen((prev) => !prev)}
        >
          <Repeat size={14} aria-hidden="true" />
          <span>{isOpen ? "Close" : task.recurrence !== null ? "Edit repeat" : "Set repeat"}</span>
        </button>
      </div>

      {ineligibleReason !== null ? (
        <p className={styles.ineligibleNote} role="note">
          {ineligibleReason}
        </p>
      ) : null}

      {isOpen && ineligibleReason === null ? (
        <RecurrencePicker
          value={task.recurrence}
          scheduledDate={task.scheduled_date}
          today={today}
          onChange={(nextRule) => {
            void handleRuleChange(nextRule);
          }}
        />
      ) : null}
    </div>
  );
}

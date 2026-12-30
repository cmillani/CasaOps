import type React from "react";
import type { Task } from "../../domain";
import styles from "./TaskExplorerView.module.css";

export type TaskRecurrenceFilter = "all" | "one_time" | "recurring";

const OPTIONS: readonly { readonly value: TaskRecurrenceFilter; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "one_time", label: "One-Time" },
  { value: "recurring", label: "Recurring" },
];

export function matchesTaskRecurrenceFilter(task: Task, filter: TaskRecurrenceFilter): boolean {
  if (filter === "all") {
    return true;
  }
  return filter === "recurring" ? task.recurrence !== null : task.recurrence === null;
}

export interface TaskExplorerRecurrenceFilterProps {
  readonly value: TaskRecurrenceFilter;
  readonly onChange: (next: TaskRecurrenceFilter) => void;
}

export function TaskExplorerRecurrenceFilter({
  value,
  onChange,
}: TaskExplorerRecurrenceFilterProps): React.JSX.Element {
  return (
    <fieldset className={styles.segmented} aria-label="Task schedule type">
      {OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          className={`${styles.segmentButton} ${value === option.value ? styles.segmentActive : ""}`}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}

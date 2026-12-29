import type React from "react";
import { useEffect, useId, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  type CasaOpsGraph,
  type DerivedGraphState,
  type EntityId,
  type IsoDate,
  type Priority,
  validateIsoDate,
} from "../../domain";
import { addIsoDays } from "../../domain/temporal";
import { formatShortDate } from "../format/dates";
import styles from "./ScheduleExistingTaskSheet.module.css";

export interface ScheduleExistingTaskSheetProps {
  readonly isOpen: boolean;
  readonly graph: CasaOpsGraph;
  readonly derived: DerivedGraphState;
  readonly today: IsoDate;
  readonly onClose: () => void;
  readonly onSchedule: (taskId: EntityId, date: IsoDate) => Promise<boolean>;
}

const PRIORITY_RANK: Record<Priority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

function priorityClass(priority: Priority): string {
  switch (priority) {
    case "P0":
      return styles.priorityP0 ?? "";
    case "P1":
      return styles.priorityP1 ?? "";
    case "P2":
      return styles.priorityP2 ?? "";
    case "P3":
      return styles.priorityP3 ?? "";
  }
}

export function ScheduleExistingTaskSheet({
  isOpen,
  graph,
  derived,
  today,
  onClose,
  onSchedule,
}: ScheduleExistingTaskSheetProps): React.JSX.Element | null {
  const titleId = useId();
  const [query, setQuery] = useState("");
  const [selectedTaskId, setSelectedTaskId] = useState<EntityId | null>(null);
  const [chosenDate, setChosenDate] = useState<string>(today);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setQuery("");
      setSelectedTaskId(null);
      setChosenDate(today);
      setIsSubmitting(false);
    }
  }, [isOpen, today]);

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, onClose]);

  const undatedTasks = useMemo(() => {
    const items: { readonly id: EntityId; readonly title: string; readonly priority: Priority }[] =
      [];
    for (const task of Object.values(graph.tasks)) {
      const derivedTask = derived.tasks[task.id];
      if (
        derivedTask !== undefined &&
        (task.status === "todo" || task.status === "in_progress") &&
        !derivedTask.is_effectively_deferred &&
        task.scheduled_date === null &&
        task.follow_up_date === null
      ) {
        items.push({
          id: task.id,
          title: task.title,
          priority: derivedTask.effective_priority,
        });
      }
    }
    items.sort((a, b) => {
      const rankDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (rankDiff !== 0) {
        return rankDiff;
      }
      return a.title.localeCompare(b.title);
    });
    return items;
  }, [graph.tasks, derived.tasks]);

  const filteredTasks = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (normalized.length === 0) {
      return undatedTasks;
    }
    return undatedTasks.filter((item) => item.title.toLowerCase().includes(normalized));
  }, [undatedTasks, query]);

  if (!isOpen) {
    return null;
  }

  const selectedTask = undatedTasks.find((item) => item.id === selectedTaskId) ?? null;
  const tomorrow = addIsoDays(today, 1);
  const plus3d = addIsoDays(today, 3);
  const plus1w = addIsoDays(today, 7);

  const presets: readonly { readonly label: string; readonly date: IsoDate }[] = [
    { label: `Today (${formatShortDate(today, today)})`, date: today },
    { label: `Tomorrow (${formatShortDate(tomorrow, today)})`, date: tomorrow },
    { label: `+3d (${formatShortDate(plus3d, today)})`, date: plus3d },
    { label: `+1w (${formatShortDate(plus1w, today)})`, date: plus1w },
  ];

  const handleCommit = async (taskId: EntityId, date: IsoDate): Promise<void> => {
    if (isSubmitting) {
      return;
    }
    setIsSubmitting(true);
    try {
      const ok = await onSchedule(taskId, date);
      if (ok) {
        onClose();
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const isChosenDateValid = validateIsoDate(chosenDate).ok;

  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (selectedTaskId === null || !validateIsoDate(chosenDate).ok) {
      return;
    }
    void handleCommit(selectedTaskId, chosenDate);
  };

  return createPortal(
    <div className={styles.backdrop}>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className={styles.backdropScrim}
        onClick={onClose}
      />
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className={styles.sheet}>
        <div className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            Schedule Existing Task
          </h2>
          <button type="button" className={styles.closeButton} onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className={styles.body}>
          <input
            type="search"
            aria-label="Search undated tasks"
            placeholder="Search undated tasks..."
            className={styles.searchInput}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />

          {filteredTasks.length === 0 ? (
            <p className={styles.emptyText}>No matching undated tasks.</p>
          ) : (
            <ul className={styles.taskList}>
              {filteredTasks.map((item) => {
                const isSelected = item.id === selectedTaskId;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={`${styles.taskButton} ${
                        isSelected ? styles.taskButtonSelected : ""
                      }`}
                      aria-pressed={isSelected}
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => setSelectedTaskId(item.id)}
                    >
                      <span className={styles.taskTitle} title={item.title}>
                        {item.title}
                      </span>
                      <span className={`${styles.priorityBadge} ${priorityClass(item.priority)}`}>
                        {item.priority}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {selectedTask !== null && (
            <div className={styles.dateSection}>
              <p className={styles.selectedHint}>Pick a date for “{selectedTask.title}”</p>
              <div className={styles.presetGrid}>
                {presets.map((preset) => (
                  <button
                    key={preset.date}
                    type="button"
                    className={styles.presetButton}
                    disabled={isSubmitting}
                    onClick={() => {
                      void handleCommit(selectedTask.id, preset.date);
                    }}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <form className={styles.customForm} onSubmit={handleFormSubmit}>
                <input
                  type="date"
                  aria-label="Schedule date"
                  className={styles.dateInput}
                  value={chosenDate}
                  onChange={(event) => setChosenDate(event.target.value)}
                />
                <button
                  type="submit"
                  className={styles.scheduleButton}
                  disabled={isSubmitting || !isChosenDateValid}
                >
                  Schedule
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

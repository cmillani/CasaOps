import { Repeat } from "lucide-react";
import type React from "react";
import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  computeResumeRecurrenceDate,
  formatRecurrenceSummary,
  type IsoDate,
  type Task,
  validateIsoDate,
} from "../../domain";
import { formatShortDate } from "../format/dates";
import { useDismissiblePopover } from "../hooks/useDismissiblePopover";
import styles from "./RoutineCatchUpPopover.module.css";

export interface RoutineCatchUpPopoverProps {
  readonly task: Task;
  readonly today: IsoDate;
  readonly mode: "resume" | "reopen";
  readonly onConfirm: (scheduledDate: IsoDate | null) => void;
  readonly onClose: () => void;
}

export function RoutineCatchUpPopover({
  task,
  today,
  mode,
  onConfirm,
  onClose,
}: RoutineCatchUpPopoverProps): React.JSX.Element {
  const headingId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const recommendedResult =
    task.recurrence !== null ? computeResumeRecurrenceDate(task.recurrence, today) : null;
  const recommendedDate: IsoDate = recommendedResult?.ok ? recommendedResult.value : today;

  const [customDate, setCustomDate] = useState<string>(recommendedDate);

  useDismissiblePopover({
    isOpen: true,
    containerRef,
    portalContentRef: panelRef,
    onDismiss: onClose,
  });

  const hasPastPreservedDate = task.scheduled_date !== null && task.scheduled_date < today;
  const isCustomDateValid = validateIsoDate(customDate).ok;
  const headingText = mode === "resume" ? "Resume routine" : "Reopen routine";
  const recommendedLabel = formatShortDate(recommendedDate, today);
  const preservedLabel =
    task.scheduled_date !== null ? formatShortDate(task.scheduled_date, today) : null;
  const scheduleSummary =
    task.recurrence !== null ? formatRecurrenceSummary(task.recurrence) : null;

  const handleCustomSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!validateIsoDate(customDate).ok) {
      return;
    }
    onConfirm(customDate);
  };

  const dialog = (
    <div ref={containerRef} className={styles.backdrop}>
      <button
        type="button"
        className={styles.backdropScrim}
        aria-label={`Close ${headingText.toLowerCase()} dialog`}
        onClick={onClose}
      />
      <div
        ref={panelRef}
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
      >
        <div className={styles.header}>
          <div className={styles.headerText}>
            <h3 id={headingId} className={styles.heading}>
              {headingText}
            </h3>
            <p className={styles.taskTitle} title={task.title}>
              {task.title}
            </p>
            {scheduleSummary !== null ? (
              <span className={styles.schedulePill}>
                <Repeat size={12} aria-hidden="true" />
                <span>{scheduleSummary}</span>
              </span>
            ) : null}
          </div>
          <button
            type="button"
            className={styles.closeButton}
            aria-label={`Close ${headingText.toLowerCase()}`}
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <p className={styles.description}>
          {hasPastPreservedDate && preservedLabel !== null
            ? `This routine was due ${preservedLabel} (overdue). Pick when the next cycle should start.`
            : "Choose when the next cycle should start."}
        </p>

        <div className={styles.actionsColumn}>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={() => onConfirm(recommendedDate)}
          >
            Start next on {recommendedLabel}
          </button>

          {hasPastPreservedDate && task.scheduled_date !== null && preservedLabel !== null ? (
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => onConfirm(task.scheduled_date)}
            >
              Keep overdue ({preservedLabel})
            </button>
          ) : null}
        </div>

        <form className={styles.customForm} onSubmit={handleCustomSubmit}>
          <input
            type="date"
            aria-label="Custom start date"
            className={styles.dateInput}
            value={customDate}
            onChange={(event) => setCustomDate(event.target.value)}
          />
          <button type="submit" className={styles.applyButton} disabled={!isCustomDateValid}>
            Use custom date
          </button>
        </form>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(dialog, document.body) : dialog;
}

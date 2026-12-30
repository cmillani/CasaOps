import type React from "react";
import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  addIsoDays,
  type CasaOpsGraph,
  computeNextRecurrenceDate,
  type EntityId,
  getOwnRecordValue,
  type IsoDate,
  type Priority,
  type RoutineRow,
  validateIsoDate,
} from "../../domain";
import {
  formatResolvedPrereqList,
  RoutineSchedulePill,
  SetDueDatePopoverButton,
} from "../focus/DoNowRoutineHelpers";
import { formatShortDate } from "../format/dates";
import { useDismissiblePopover } from "../hooks/useDismissiblePopover";
import styles from "./RoutineRowCard.module.css";

export type RoutineSectionKind = "due" | "coming_up" | "waiting" | "paused" | "retired";

export interface RoutineRowCardProps {
  readonly row: RoutineRow;
  readonly section: RoutineSectionKind;
  readonly graph: CasaOpsGraph;
  readonly today: IsoDate;
  readonly onInspect: (entityId: EntityId) => void;
  readonly onMarkDone: (taskId: EntityId) => Promise<unknown>;
  readonly onSetDueDate: (taskId: EntityId, date: IsoDate) => Promise<unknown>;
  readonly onSkipCycle: (taskId: EntityId) => Promise<unknown>;
  readonly onPauseRoutine: (taskId: EntityId) => Promise<unknown>;
  readonly onResumeOrReopen: (taskId: EntityId, mode: "resume" | "reopen") => void;
}

function getPriorityClass(priority: Priority): string {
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

function getDuePill(
  row: RoutineRow,
  section: RoutineSectionKind,
  today: IsoDate,
): { readonly label: string; readonly className: string } | null {
  if (section === "paused") {
    return {
      label:
        row.scheduled_date !== null
          ? `Paused · ${formatShortDate(row.scheduled_date, today)}`
          : "Paused",
      className: styles.pillNeutral ?? "",
    };
  }
  if (section === "retired") {
    return { label: "Retired", className: styles.pillNeutral ?? "" };
  }
  if (section === "waiting" || row.is_blocked) {
    return row.scheduled_date !== null
      ? {
          label: `Scheduled · ${formatShortDate(row.scheduled_date, today)}`,
          className: styles.pillNeutral ?? "",
        }
      : null;
  }
  if (row.scheduled_date === null) {
    return { label: "Needs due date", className: styles.pillNudge ?? "" };
  }
  if (row.days_until_due !== null && row.days_until_due < 0) {
    return {
      label: `Overdue ${Math.abs(row.days_until_due)}d`,
      className: styles.pillOverdue ?? "",
    };
  }
  if (row.days_until_due === 0) {
    return { label: "Due today", className: styles.pillCalendar ?? "" };
  }
  if (row.days_until_due !== null && row.days_until_due > 0 && row.days_until_due <= 7) {
    const relative = row.days_until_due === 1 ? "In 1 day" : `In ${row.days_until_due} days`;
    return {
      label: `${relative} · ${formatShortDate(row.scheduled_date, today)}`,
      className: styles.pillNeutral ?? "",
    };
  }
  return {
    label: formatShortDate(row.scheduled_date, today),
    className: styles.pillNeutral ?? "",
  };
}

function RoutineRescheduleButton({
  row,
  today,
  onSetDueDate,
  onSkipCycle,
  onPauseRoutine,
}: {
  readonly row: RoutineRow;
  readonly today: IsoDate;
  readonly onSetDueDate: (date: IsoDate) => Promise<unknown>;
  readonly onSkipCycle: () => Promise<unknown>;
  readonly onPauseRoutine: () => Promise<unknown>;
}): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const [customDate, setCustomDate] = useState<string>(row.scheduled_date ?? today);
  const headingId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useDismissiblePopover({
    isOpen,
    containerRef,
    portalContentRef: panelRef,
    onDismiss: () => setIsOpen(false),
    returnFocusOnEscapeRef: triggerRef,
  });

  const nextSkipRes = computeNextRecurrenceDate(row.recurrence, {
    scheduled_date: row.scheduled_date,
    action_date: today,
    action: "skip",
  });
  const nextSkipLabel = nextSkipRes.ok ? formatShortDate(nextSkipRes.value, today) : null;
  const blockedReason = row.is_blocked
    ? `Waiting on ${row.primary_blocker_title ?? "prerequisite"}`
    : null;
  const tomorrow = addIsoDays(today, 1);
  const plus3d = addIsoDays(today, 3);
  const plus1w = addIsoDays(today, 7);
  const isCustomValid = validateIsoDate(customDate).ok;

  const commitDate = async (date: IsoDate) => {
    await onSetDueDate(date);
    setIsOpen(false);
  };

  const popover = isOpen ? (
    <div className={styles.popoverBackdrop}>
      <button
        type="button"
        className={styles.popoverScrim}
        aria-label="Close reschedule menu"
        onClick={() => setIsOpen(false)}
      />
      <div
        ref={panelRef}
        className={styles.popoverPanel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
      >
        <div className={styles.popoverHeader}>
          <h4 id={headingId} className={styles.popoverTitle}>
            Reschedule
          </h4>
          <button
            type="button"
            className={styles.actionSecondary}
            aria-label="Close reschedule"
            onClick={() => setIsOpen(false)}
          >
            ×
          </button>
        </div>

        <div className={styles.presetGrid}>
          {[
            { label: `Today (${formatShortDate(today, today)})`, date: today },
            { label: `Tomorrow (${formatShortDate(tomorrow, today)})`, date: tomorrow },
            { label: `+3d (${formatShortDate(plus3d, today)})`, date: plus3d },
            { label: `+1w (${formatShortDate(plus1w, today)})`, date: plus1w },
          ].map((preset) => (
            <button
              key={preset.date}
              type="button"
              className={styles.actionSecondary}
              onClick={() => {
                void commitDate(preset.date);
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <form
          className={styles.customDateForm}
          onSubmit={(event) => {
            event.preventDefault();
            if (validateIsoDate(customDate).ok) {
              void commitDate(customDate);
            }
          }}
        >
          <input
            type="date"
            aria-label="Custom due date"
            className={styles.dateInput}
            value={customDate}
            onChange={(event) => setCustomDate(event.target.value)}
          />
          <button type="submit" className={styles.actionPrimary} disabled={!isCustomValid}>
            Apply
          </button>
        </form>

        <hr className={styles.popoverDivider} />

        <button
          type="button"
          className={styles.actionSecondary}
          disabled={row.is_blocked}
          onClick={() => {
            void (async () => {
              await onSkipCycle();
              setIsOpen(false);
            })();
          }}
        >
          {nextSkipLabel !== null ? `Skip cycle (→ ${nextSkipLabel})` : "Skip cycle"}
        </button>
        {blockedReason !== null ? <p className={styles.disabledReason}>{blockedReason}</p> : null}

        <button
          type="button"
          className={styles.actionSecondary}
          onClick={() => {
            void (async () => {
              await onPauseRoutine();
              setIsOpen(false);
            })();
          }}
        >
          Pause routine
        </button>
      </div>
    </div>
  ) : null;

  return (
    <div ref={containerRef} className={styles.popoverAnchor}>
      <button
        ref={triggerRef}
        type="button"
        className={styles.actionSecondary}
        aria-expanded={isOpen}
        onClick={() => {
          setCustomDate(row.scheduled_date ?? today);
          setIsOpen((prev) => !prev);
        }}
      >
        Reschedule
      </button>
      {popover !== null && typeof document !== "undefined"
        ? createPortal(popover, document.body)
        : popover}
    </div>
  );
}

export function RoutineRowCard({
  row,
  section,
  graph,
  today,
  onInspect,
  onMarkDone,
  onSetDueDate,
  onSkipCycle,
  onPauseRoutine,
  onResumeOrReopen,
}: RoutineRowCardProps): React.JSX.Element {
  const duePill = getDuePill(row, section, today);
  const prereqCue =
    row.recurring_urgency === "needs_schedule"
      ? formatResolvedPrereqList(row.resolved_prerequisite_titles)
      : null;

  const fixtureChips = row.fixture_ids
    .map((id) => {
      const title = getOwnRecordValue(graph.fixtures, id)?.title;
      return title !== undefined ? { id, title } : null;
    })
    .filter((item): item is { readonly id: EntityId; readonly title: string } => item !== null);
  const spaceChips = row.space_ids
    .map((id) => {
      const title = getOwnRecordValue(graph.spaces, id)?.title;
      return title !== undefined ? { id, title } : null;
    })
    .filter((item): item is { readonly id: EntityId; readonly title: string } => item !== null);
  const bundleChips = row.bundle_ids
    .map((id) => {
      const title = getOwnRecordValue(graph.bundles, id)?.title;
      return title !== undefined ? { id, title } : null;
    })
    .filter((item): item is { readonly id: EntityId; readonly title: string } => item !== null);

  const checkInLabel =
    row.follow_up_date !== null ? `Check-in ${formatShortDate(row.follow_up_date, today)}` : null;

  return (
    <article className={styles.row} data-testid="routine-row" data-task-id={row.task_id}>
      <div className={styles.body}>
        <div className={styles.line1}>
          {duePill !== null ? (
            <span className={`${styles.pill} ${duePill.className}`}>
              <span className={styles.pillText}>{duePill.label}</span>
            </span>
          ) : null}
          <span className={`${styles.pill} ${getPriorityClass(row.priority)}`}>{row.priority}</span>
          {row.ball_in_court === "external" ? (
            <span className={`${styles.pill} ${styles.pillWaiting}`}>Waiting</span>
          ) : null}
          {row.ball_in_court === "external" && checkInLabel !== null ? (
            <span
              className={`${styles.pill} ${
                row.is_follow_up_overdue ? (styles.pillOverdue ?? "") : (styles.pillNeutral ?? "")
              }`}
            >
              <span className={styles.pillText}>{checkInLabel}</span>
            </span>
          ) : null}
        </div>

        <button
          type="button"
          className={styles.titleButton}
          title={row.title}
          onClick={() => onInspect(row.task_id)}
        >
          <span className={styles.titleText}>{row.title}</span>
        </button>

        <div className={styles.line3}>
          <RoutineSchedulePill recurrence={row.recurrence} summaryOverride={row.schedule_summary} />
          {fixtureChips.map((chip) => (
            <span key={`fixture:${chip.id}`} className={styles.contextChip} title={chip.title}>
              <span className={styles.pillText}>{chip.title}</span>
            </span>
          ))}
          {spaceChips.map((chip) => (
            <span key={`space:${chip.id}`} className={styles.contextChip} title={chip.title}>
              <span className={styles.pillText}>{chip.title}</span>
            </span>
          ))}
          {bundleChips.map((chip) => (
            <span key={`bundle:${chip.id}`} className={styles.contextChip} title={chip.title}>
              <span className={styles.pillText}>{chip.title}</span>
            </span>
          ))}
          {prereqCue !== null ? (
            <span className={styles.readyCue} title={prereqCue}>
              <span className={styles.pillText}>{prereqCue}</span>
            </span>
          ) : null}
          {row.last_completed_on !== null ? (
            <span className={styles.lastDone}>
              Last done {formatShortDate(row.last_completed_on, today)}
            </span>
          ) : null}
        </div>
      </div>

      <div className={styles.actionsZone}>
        {section === "due" && row.recurring_urgency === "needs_schedule" ? (
          <>
            <SetDueDatePopoverButton
              taskTitle={row.title}
              recurrence={row.recurrence}
              today={today}
              onSetDate={(date) => onSetDueDate(row.task_id, date)}
            />
            <button
              type="button"
              className={styles.actionSecondary}
              onClick={() => {
                void onMarkDone(row.task_id);
              }}
            >
              Mark done
            </button>
          </>
        ) : section === "due" || section === "coming_up" ? (
          <>
            <button
              type="button"
              className={styles.actionPrimary}
              onClick={() => {
                void onMarkDone(row.task_id);
              }}
            >
              Mark done
            </button>
            <RoutineRescheduleButton
              row={row}
              today={today}
              onSetDueDate={(date) => onSetDueDate(row.task_id, date)}
              onSkipCycle={() => onSkipCycle(row.task_id)}
              onPauseRoutine={() => onPauseRoutine(row.task_id)}
            />
          </>
        ) : section === "waiting" ? (
          <>
            {row.primary_blocker_id !== null ? (
              <button
                type="button"
                className={styles.blockerButton}
                title={`Waiting on ${row.primary_blocker_title ?? row.primary_blocker_id}`}
                onClick={() => {
                  if (row.primary_blocker_id !== null) {
                    onInspect(row.primary_blocker_id);
                  }
                }}
              >
                <span className={styles.pillText}>
                  Waiting on {row.primary_blocker_title ?? row.primary_blocker_id}
                </span>
              </button>
            ) : null}
            <RoutineRescheduleButton
              row={row}
              today={today}
              onSetDueDate={(date) => onSetDueDate(row.task_id, date)}
              onSkipCycle={() => onSkipCycle(row.task_id)}
              onPauseRoutine={() => onPauseRoutine(row.task_id)}
            />
          </>
        ) : section === "paused" ? (
          <button
            type="button"
            className={styles.actionPrimary}
            onClick={() => onResumeOrReopen(row.task_id, "resume")}
          >
            Resume
          </button>
        ) : (
          <button
            type="button"
            className={styles.actionSecondary}
            onClick={() => onResumeOrReopen(row.task_id, "reopen")}
          >
            Reopen
          </button>
        )}
      </div>
    </article>
  );
}

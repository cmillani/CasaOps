import { Check, MoreHorizontal, Pause, Repeat, RotateCcw, SkipForward, Trash2 } from "lucide-react";
import type React from "react";
import { useEffect, useId, useState } from "react";
import {
  computeInitialRecurrenceDate,
  computeNextRecurrenceDate,
  type DerivedTaskState,
  type EntityId,
  formatRecurrenceSummary,
  getEntityTitle,
  type IsoDate,
  isResolvedNode,
  type Task,
  validateIsoDate,
} from "../../../domain";
import { RoutineCatchUpPopover } from "../../components/RoutineCatchUpPopover";
import { formatShortDate } from "../../format/dates";
import { useCasaOpsApp } from "../../state/context";
import drawerStyles from "../EntityInspectionDrawer.module.css";
import styles from "./InspectorRecurring.module.css";
import { diffIsoDays } from "./inspectorHelpers";

export interface InspectorRecurringBannerProps {
  readonly task: Task;
  readonly derivedTask: DerivedTaskState | null;
  readonly isBusy: boolean;
  readonly onApplyInitialSchedule: (nextDate: IsoDate) => Promise<void>;
  readonly renderOverflowMenu: () => React.JSX.Element;
}

export function InspectorRecurringBanner({
  task,
  derivedTask,
  isBusy,
  onApplyInitialSchedule,
  renderOverflowMenu,
}: InspectorRecurringBannerProps): React.JSX.Element | null {
  const {
    graph,
    today,
    completeRecurringTask,
    skipRecurringTask,
    resumeOrReopenRoutine,
    requestDeferEntity,
    handOffEntity,
    takeTurnEntity,
  } = useCasaOpsApp();

  const [inlineMode, setInlineMode] = useState<"none" | "complete" | "skip">("none");
  const [doneOn, setDoneOn] = useState<string>(today);
  const [noteDraft, setNoteDraft] = useState("");
  const [initialDateDraft, setInitialDateDraft] = useState<string>(today);
  const [catchUpMode, setCatchUpMode] = useState<"resume" | "reopen" | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const idPrefix = useId();
  const doneOnId = `${idPrefix}-done-on`;
  const noteId = `${idPrefix}-note`;
  const firstDueId = `${idPrefix}-first-due`;

  useEffect(() => {
    setInlineMode("none");
    setDoneOn(today);
    setNoteDraft("");
    setInitialDateDraft(today);
    setCatchUpMode(null);
  }, [task.id, today]);

  const rule = task.recurrence;
  if (rule === null) {
    return null;
  }

  const isPaused = task.status === "deferred";
  const isRetired = task.status === "canceled";
  const isActive = !isPaused && !isRetired;
  const isBlocked = derivedTask?.is_blocked === true;
  const scheduleSummary = formatRecurrenceSummary(rule);
  const disabled = isBusy || submitting;

  const recommendedInitialResult = computeInitialRecurrenceDate(rule, today);
  const recommendedInitialDate: IsoDate = recommendedInitialResult.ok
    ? recommendedInitialResult.value
    : today;

  // Resolve completed prerequisites for calm needs_schedule copy
  const resolvedPrereqTitles = graph.edges.depends_on
    .filter((edge) => edge.from_id === task.id && isResolvedNode(graph, edge.to_id))
    .map((edge) => getEntityTitle(graph, edge.to_id))
    .filter((title): title is string => title !== null);

  // Due status badge
  let dueLabel: string;
  let dueClass = styles.duePill;
  if (isPaused) {
    dueLabel = "Paused";
    dueClass = `${styles.duePill} ${styles.duePillNeutral}`;
  } else if (isRetired) {
    dueLabel = "Retired";
    dueClass = `${styles.duePill} ${styles.duePillNeutral}`;
  } else if (isBlocked) {
    dueLabel =
      task.scheduled_date !== null
        ? `Blocked · ${formatShortDate(task.scheduled_date, today)}`
        : "Waiting on renovation";
    dueClass = `${styles.duePill} ${styles.duePillNeutral}`;
  } else if (task.scheduled_date === null) {
    dueLabel = "Needs due date";
    dueClass = `${styles.duePill} ${styles.duePillNeedsDate}`;
  } else if (task.scheduled_date < today) {
    const overdueDays = diffIsoDays(today, task.scheduled_date);
    dueLabel = `Overdue ${overdueDays}d`;
    dueClass = `${styles.duePill} ${styles.duePillOverdue}`;
  } else if (task.scheduled_date === today) {
    dueLabel = "Due today";
  } else {
    dueLabel = `Due ${formatShortDate(task.scheduled_date, today)}`;
  }

  const completionCount = derivedTask?.occurrence_completion_count ?? 0;
  const lastCompletedOn = derivedTask?.last_completed_on ?? null;

  const isDoneOnValid = validateIsoDate(doneOn).ok && doneOn <= today;
  const completeNextDue =
    inlineMode === "complete" && isDoneOnValid
      ? (() => {
          const res = computeNextRecurrenceDate(rule, {
            scheduled_date: task.scheduled_date,
            action_date: doneOn,
            action: "complete",
          });
          return res.ok ? res.value : null;
        })()
      : null;

  const skipNextDue =
    inlineMode === "skip"
      ? (() => {
          const res = computeNextRecurrenceDate(rule, {
            scheduled_date: task.scheduled_date,
            action_date: today,
            action: "skip",
          });
          return res.ok ? res.value : null;
        })()
      : null;

  const handleConfirmComplete = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isDoneOnValid || disabled) return;
    setSubmitting(true);
    try {
      const trimmed = noteDraft.trim();
      const res = await completeRecurringTask(task.id, {
        completed_on: doneOn,
        ...(trimmed !== "" ? { note: trimmed } : {}),
      });
      if (res.ok) {
        setInlineMode("none");
        setNoteDraft("");
        setDoneOn(today);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmSkip = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled) return;
    setSubmitting(true);
    try {
      const trimmed = noteDraft.trim();
      const res = await skipRecurringTask(task.id, trimmed !== "" ? trimmed : undefined);
      if (res.ok) {
        setInlineMode("none");
        setNoteDraft("");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleResumeOrReopenClick = (mode: "resume" | "reopen") => {
    if (task.scheduled_date === null || task.scheduled_date < today) {
      setCatchUpMode(mode);
      return;
    }
    void resumeOrReopenRoutine(task.id, task.scheduled_date);
  };

  return (
    <>
      <div className={styles.routineHeaderCues}>
        <span className={styles.routineSchedulePill}>
          <Repeat size={13} aria-hidden="true" />
          <span>{scheduleSummary}</span>
        </span>
        <span className={dueClass}>{dueLabel}</span>
        {completionCount > 0 && lastCompletedOn !== null ? (
          <span className={styles.historyCue}>
            Last done {formatShortDate(lastCompletedOn, today)} · {completionCount}{" "}
            {completionCount === 1 ? "time" : "times"}
          </span>
        ) : null}
      </div>

      {/* Active Action Bar */}
      {isActive ? (
        <div className={drawerStyles.actionBar}>
          <button
            type="button"
            className={drawerStyles.primaryButton}
            disabled={disabled || isBlocked}
            onClick={() => {
              setDoneOn(today);
              setNoteDraft("");
              setInlineMode((prev) => (prev === "complete" ? "none" : "complete"));
            }}
          >
            <Check size={16} aria-hidden="true" />
            <span>Mark done</span>
          </button>
          <button
            type="button"
            className={drawerStyles.secondaryButton}
            disabled={disabled || isBlocked}
            onClick={() => {
              setNoteDraft("");
              setInlineMode((prev) => (prev === "skip" ? "none" : "skip"));
            }}
          >
            <SkipForward size={15} aria-hidden="true" />
            <span>Skip cycle</span>
          </button>
          <button
            type="button"
            className={drawerStyles.secondaryButton}
            disabled={disabled}
            onClick={() => {
              void requestDeferEntity(task.id);
            }}
          >
            <Pause size={15} aria-hidden="true" />
            <span>Pause routine</span>
          </button>
          {task.ball_in_court === "me" ? (
            <button
              type="button"
              className={drawerStyles.secondaryButton}
              disabled={disabled}
              onClick={() => {
                void handOffEntity(task.id);
              }}
            >
              Hand Off
            </button>
          ) : (
            <button
              type="button"
              className={drawerStyles.secondaryButton}
              disabled={disabled}
              onClick={() => {
                void takeTurnEntity(task.id);
              }}
            >
              My Turn
            </button>
          )}
          {renderOverflowMenu()}
        </div>
      ) : (
        <div className={drawerStyles.actionBar}>{renderOverflowMenu()}</div>
      )}

      {/* Inline Mark Done Bar (keeps drawer open on save) */}
      {isActive && !isBlocked && inlineMode === "complete" ? (
        <form
          className={styles.inlineActionBar}
          aria-label="Log recurring completion"
          onSubmit={(event) => {
            void handleConfirmComplete(event);
          }}
        >
          <p className={styles.inlineBarTitle}>Log completion</p>
          <div className={styles.inlineBarRow}>
            <label htmlFor={doneOnId} className={styles.inlineFieldLabel}>
              <span>Done on</span>
              <input
                id={doneOnId}
                type="date"
                aria-label="Done on"
                max={today}
                className={drawerStyles.dateInput}
                value={doneOn}
                onChange={(event) => setDoneOn(event.target.value)}
              />
            </label>
          </div>
          {!isDoneOnValid ? (
            <p className={styles.errorText} role="alert">
              Completion date must be on or before today ({today}).
            </p>
          ) : completeNextDue !== null ? (
            <p className={styles.previewText} role="status">
              Next due: {formatShortDate(completeNextDue, today)}
            </p>
          ) : null}
          <label htmlFor={noteId} className={styles.inlineFieldLabel}>
            <span>Note (optional)</span>
            <input
              id={noteId}
              type="text"
              aria-label="Completion note"
              className={drawerStyles.textInput}
              value={noteDraft}
              onChange={(event) => setNoteDraft(event.target.value)}
              placeholder="Optional note for this cycle"
            />
          </label>
          <p className={drawerStyles.helperNote}>
            Store reusable part numbers or model specs in Description or Specs.
          </p>
          <div className={drawerStyles.actionBar}>
            <button
              type="submit"
              className={drawerStyles.primaryButton}
              disabled={disabled || !isDoneOnValid}
            >
              {doneOn === today ? `Confirm for today (${today})` : `Confirm for ${doneOn}`}
            </button>
            <button
              type="button"
              className={drawerStyles.secondaryButton}
              onClick={() => setInlineMode("none")}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {/* Inline Skip Cycle Bar */}
      {isActive && !isBlocked && inlineMode === "skip" ? (
        <form
          className={styles.inlineActionBar}
          aria-label="Skip recurring cycle"
          onSubmit={(event) => {
            void handleConfirmSkip(event);
          }}
        >
          <p className={styles.inlineBarTitle}>Skip this cycle</p>
          {skipNextDue !== null ? (
            <p className={styles.previewText} role="status">
              Next due: {formatShortDate(skipNextDue, today)}
            </p>
          ) : null}
          <label htmlFor={noteId} className={styles.inlineFieldLabel}>
            <span>Note (optional)</span>
            <input
              id={noteId}
              type="text"
              aria-label="Skip note"
              className={drawerStyles.textInput}
              value={noteDraft}
              onChange={(event) => setNoteDraft(event.target.value)}
              placeholder="Optional reason for skipping"
            />
          </label>
          <div className={drawerStyles.actionBar}>
            <button type="submit" className={drawerStyles.primaryButton} disabled={disabled}>
              Confirm skip
            </button>
            <button
              type="button"
              className={drawerStyles.secondaryButton}
              onClick={() => setInlineMode("none")}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {/* Active Unblocked Dateless (needs_schedule) Banner */}
      {isActive && !isBlocked && task.scheduled_date === null ? (
        <section
          aria-label="Needs first due date"
          className={`${drawerStyles.banner} ${drawerStyles.bannerReady}`}
        >
          <h3 className={drawerStyles.bannerTitle}>
            {resolvedPrereqTitles.length > 0
              ? `Ready — ${resolvedPrereqTitles.join(", ")} finished. Pick your first due date`
              : "Pick your first due date"}
          </h3>
          <div className={drawerStyles.actionBar}>
            <button
              type="button"
              className={drawerStyles.primaryButton}
              disabled={disabled}
              onClick={() => {
                void onApplyInitialSchedule(recommendedInitialDate);
              }}
            >
              Start {formatShortDate(recommendedInitialDate, today)}
            </button>
            <input
              id={firstDueId}
              type="date"
              aria-label="First due date"
              className={drawerStyles.dateInput}
              value={initialDateDraft}
              onChange={(event) => setInitialDateDraft(event.target.value)}
            />
            <button
              type="button"
              className={drawerStyles.secondaryButton}
              disabled={disabled || !validateIsoDate(initialDateDraft).ok}
              onClick={() => {
                if (validateIsoDate(initialDateDraft).ok) {
                  void onApplyInitialSchedule(initialDateDraft);
                }
              }}
            >
              Set date
            </button>
          </div>
        </section>
      ) : null}

      {/* Paused Banner */}
      {isPaused ? (
        <section
          aria-label="Paused routine status"
          className={`${drawerStyles.banner} ${drawerStyles.bannerWarning}`}
        >
          <p className={drawerStyles.bannerText}>
            Routine paused — hidden from Do Now, Calendar, and reminders.
          </p>
          <div className={drawerStyles.actionBar}>
            <button
              type="button"
              className={drawerStyles.primaryButton}
              disabled={disabled}
              onClick={() => handleResumeOrReopenClick("resume")}
            >
              Resume routine
            </button>
          </div>
        </section>
      ) : null}

      {/* Retired Banner */}
      {isRetired ? (
        <section aria-label="Retired routine status" className={drawerStyles.banner}>
          <p className={drawerStyles.bannerText}>
            Routine retired — past maintenance history is preserved.
          </p>
          <div className={drawerStyles.actionBar}>
            <button
              type="button"
              className={drawerStyles.primaryButton}
              disabled={disabled}
              onClick={() => handleResumeOrReopenClick("reopen")}
            >
              <RotateCcw size={15} aria-hidden="true" />
              <span>Reopen routine</span>
            </button>
          </div>
        </section>
      ) : null}

      {catchUpMode !== null ? (
        <RoutineCatchUpPopover
          task={task}
          today={today}
          mode={catchUpMode}
          onConfirm={(nextDate) => {
            setCatchUpMode(null);
            void resumeOrReopenRoutine(task.id, nextDate);
          }}
          onClose={() => setCatchUpMode(null)}
        />
      ) : null}
    </>
  );
}

export interface InspectorOverflowMenuProps {
  readonly entityId: EntityId;
  readonly entityTypeLabel: string;
  readonly canDeferOrCancel: boolean;
  readonly isDirectlyDeferred: boolean;
  readonly isRecurringTask: boolean;
  readonly isOverflowOpen: boolean;
  readonly setIsOverflowOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

export function InspectorOverflowMenu({
  entityId,
  entityTypeLabel,
  canDeferOrCancel,
  isDirectlyDeferred,
  isRecurringTask,
  isOverflowOpen,
  setIsOverflowOpen,
}: InspectorOverflowMenuProps): React.JSX.Element {
  const { requestDeferEntity, requestCancelEntity, openDeleteEntityModal, updateTaskFields } =
    useCasaOpsApp();

  return (
    <div className={drawerStyles.overflowWrapper}>
      <button
        type="button"
        className={drawerStyles.secondaryButton}
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={isOverflowOpen}
        onClick={() => setIsOverflowOpen((prev) => !prev)}
      >
        <MoreHorizontal size={18} aria-hidden="true" />
      </button>
      {isOverflowOpen && (
        <div role="menu" className={drawerStyles.overflowMenu}>
          {canDeferOrCancel && !isDirectlyDeferred && !isRecurringTask && (
            <button
              type="button"
              role="menuitem"
              className={drawerStyles.overflowMenuItem}
              onClick={() => {
                setIsOverflowOpen(false);
                void requestDeferEntity(entityId);
              }}
            >
              Pause (Defer)
            </button>
          )}
          {isRecurringTask && (
            <button
              type="button"
              role="menuitem"
              className={drawerStyles.overflowMenuItem}
              onClick={() => {
                setIsOverflowOpen(false);
                void updateTaskFields(entityId, { recurrence: null });
              }}
            >
              Convert to one-time task
            </button>
          )}
          {canDeferOrCancel && (
            <button
              type="button"
              role="menuitem"
              className={`${drawerStyles.overflowMenuItem} ${drawerStyles.overflowMenuDanger}`}
              onClick={() => {
                setIsOverflowOpen(false);
                void requestCancelEntity(entityId);
              }}
            >
              {isRecurringTask ? "Retire routine" : "Cancel"}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className={`${drawerStyles.overflowMenuItem} ${drawerStyles.overflowMenuDanger}`}
            onClick={() => {
              setIsOverflowOpen(false);
              openDeleteEntityModal(entityId);
            }}
          >
            <Trash2 size={15} aria-hidden="true" />
            <span>Delete {entityTypeLabel}</span>
          </button>
        </div>
      )}
    </div>
  );
}

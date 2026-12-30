import { Repeat } from "lucide-react";
import type React from "react";
import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type CasaOpsGraph,
  compareIds,
  compareStringsDeterministic,
  computeInitialRecurrenceDate,
  type EntityId,
  formatRecurrenceSummary,
  getEntityTitle,
  type IsoDate,
  isResolvedNode,
  type RecurrenceRule,
  type Task,
  type UpdateTaskPatch,
  validateIsoDate,
} from "../../domain";
import { formatShortDate } from "../format/dates";
import { useDismissiblePopover } from "../hooks/useDismissiblePopover";
import rowStyles from "../routines/RoutineRowCard.module.css";
import doNowStyles from "./DoNowSegment.module.css";

/**
 * Builds the task patch when setting a due date on a routine.
 * When scheduling a dateless (`scheduled_date === null`) `fixed_calendar` routine
 * for the first time, also snaps `recurrence.anchor_date` to `date` (§2.1).
 * Single-cycle shifts on already-dated routines touch `scheduled_date` only.
 */
export function buildInitialDueDatePatch(task: Task | undefined, date: IsoDate): UpdateTaskPatch {
  if (
    task !== undefined &&
    task.scheduled_date === null &&
    task.recurrence !== null &&
    task.recurrence.mode === "fixed_calendar"
  ) {
    return {
      scheduled_date: date,
      recurrence: { ...task.recurrence, anchor_date: date },
    };
  }
  return { scheduled_date: date };
}

export function RoutineSchedulePill({
  recurrence,
  summaryOverride,
}: {
  readonly recurrence: RecurrenceRule;
  readonly summaryOverride?: string;
}): React.JSX.Element {
  const label = summaryOverride ?? formatRecurrenceSummary(recurrence);
  return (
    <span className={`${rowStyles.pill} ${rowStyles.pillRoutine}`} title={label}>
      <Repeat size={12} aria-hidden="true" />
      <span className={rowStyles.pillText}>{label}</span>
    </span>
  );
}

export function getResolvedPrerequisiteCaption(
  taskId: EntityId,
  graph: CasaOpsGraph,
): string | null {
  const resolved: { readonly id: EntityId; readonly title: string }[] = [];
  const seen = new Set<EntityId>();
  for (const edge of graph.edges.depends_on) {
    if (edge.from_id !== taskId || seen.has(edge.to_id)) {
      continue;
    }
    seen.add(edge.to_id);
    if (isResolvedNode(graph, edge.to_id)) {
      const title = getEntityTitle(graph, edge.to_id);
      if (title !== null) {
        resolved.push({ id: edge.to_id, title });
      }
    }
  }
  if (resolved.length === 0) {
    return null;
  }
  resolved.sort((a, b) => compareStringsDeterministic(a.title, b.title) || compareIds(a.id, b.id));
  const first = resolved[0];
  if (first === undefined) {
    return null;
  }
  return resolved.length > 1
    ? `Ready — ${first.title} finished · +${resolved.length - 1} more`
    : `Ready — ${first.title} finished`;
}

export function formatResolvedPrereqList(titles: readonly string[]): string | null {
  const first = titles[0];
  if (first === undefined) {
    return null;
  }
  return titles.length > 1
    ? `Ready — ${first} finished · +${titles.length - 1} more`
    : `Ready — ${first} finished`;
}

export interface SetDueDatePopoverButtonProps {
  readonly taskTitle: string;
  readonly recurrence: RecurrenceRule;
  readonly today: IsoDate;
  readonly buttonClassName?: string;
  readonly onSetDate: (date: IsoDate) => Promise<unknown>;
}

export function SetDueDatePopoverButton({
  taskTitle,
  recurrence,
  today,
  buttonClassName,
  onSetDate,
}: SetDueDatePopoverButtonProps): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const headingId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const initialRes = computeInitialRecurrenceDate(recurrence, today);
  const recommendedDate: IsoDate = initialRes.ok ? initialRes.value : today;
  const [customDate, setCustomDate] = useState<string>(recommendedDate);
  const isCustomValid = validateIsoDate(customDate).ok;

  useDismissiblePopover({
    isOpen,
    containerRef,
    portalContentRef: panelRef,
    onDismiss: () => setIsOpen(false),
    returnFocusOnEscapeRef: triggerRef,
  });

  const handleChoose = async (date: IsoDate) => {
    await onSetDate(date);
    setIsOpen(false);
  };

  const popover = isOpen ? (
    <div className={rowStyles.popoverBackdrop}>
      <button
        type="button"
        className={rowStyles.popoverScrim}
        aria-label="Close set due date menu"
        onClick={() => setIsOpen(false)}
      />
      <div
        ref={panelRef}
        className={rowStyles.popoverPanel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
      >
        <div className={rowStyles.popoverHeader}>
          <h4 id={headingId} className={rowStyles.popoverTitle}>
            Set due date
          </h4>
          <button
            type="button"
            className={rowStyles.actionSecondary}
            aria-label="Close set due date"
            onClick={() => setIsOpen(false)}
          >
            ×
          </button>
        </div>
        <p className={rowStyles.disabledReason} title={taskTitle}>
          {taskTitle}
        </p>
        <button
          type="button"
          className={rowStyles.actionPrimary}
          onClick={() => {
            void handleChoose(recommendedDate);
          }}
        >
          Start {formatShortDate(recommendedDate, today)}
        </button>
        <form
          className={rowStyles.customDateForm}
          onSubmit={(event) => {
            event.preventDefault();
            if (validateIsoDate(customDate).ok) {
              void handleChoose(customDate);
            }
          }}
        >
          <input
            type="date"
            aria-label="Pick due date"
            className={rowStyles.dateInput}
            value={customDate}
            onChange={(event) => setCustomDate(event.target.value)}
          />
          <button type="submit" className={rowStyles.actionSecondary} disabled={!isCustomValid}>
            Apply
          </button>
        </form>
      </div>
    </div>
  ) : null;

  return (
    <div ref={containerRef} className={rowStyles.popoverAnchor}>
      <button
        ref={triggerRef}
        type="button"
        className={buttonClassName ?? rowStyles.actionPrimary}
        aria-expanded={isOpen}
        onClick={() => {
          setCustomDate(recommendedDate);
          setIsOpen((prev) => !prev);
        }}
      >
        Set due date
      </button>
      {popover !== null && typeof document !== "undefined"
        ? createPortal(popover, document.body)
        : popover}
    </div>
  );
}

export function UpcomingRoutinesFooter({
  count,
  onViewRoutines,
}: {
  readonly count: number;
  readonly onViewRoutines: () => void;
}): React.JSX.Element | null {
  if (count <= 0) {
    return null;
  }
  const noun = count === 1 ? "future routine" : "future routines";
  return (
    <div className={doNowStyles.footerRow}>
      <button type="button" className={doNowStyles.recentlyCompletedLink} onClick={onViewRoutines}>
        {count} {noun} scheduled later — View in Routines
      </button>
    </div>
  );
}

export function DoNowPrimaryActions({
  entityId,
  taskTitle,
  isGate,
  recurrence,
  needsSchedule,
  today,
  onCompleteOrUnlock,
  onCompleteRecurring,
  onSetDueDate,
}: {
  readonly entityId: EntityId;
  readonly taskTitle: string;
  readonly isGate: boolean;
  readonly recurrence: RecurrenceRule | null;
  readonly needsSchedule: boolean;
  readonly today: IsoDate;
  readonly onCompleteOrUnlock: (id: EntityId) => Promise<unknown>;
  readonly onCompleteRecurring: (id: EntityId) => Promise<unknown>;
  readonly onSetDueDate: (id: EntityId, date: IsoDate) => Promise<unknown>;
}): React.JSX.Element {
  if (recurrence !== null && needsSchedule) {
    return (
      <>
        <SetDueDatePopoverButton
          taskTitle={taskTitle}
          recurrence={recurrence}
          today={today}
          buttonClassName={doNowStyles.actionPrimary}
          onSetDate={(date) => onSetDueDate(entityId, date)}
        />
        <button
          type="button"
          className={doNowStyles.actionSecondary}
          onClick={() => {
            void onCompleteRecurring(entityId);
          }}
        >
          Mark done
        </button>
      </>
    );
  }
  if (recurrence !== null) {
    return (
      <button
        type="button"
        className={doNowStyles.actionPrimary}
        onClick={() => {
          void onCompleteRecurring(entityId);
        }}
      >
        Mark done
      </button>
    );
  }
  return (
    <button
      type="button"
      className={doNowStyles.actionPrimary}
      onClick={() => {
        void onCompleteOrUnlock(entityId);
      }}
    >
      {isGate ? "Unlock" : "Done"}
    </button>
  );
}

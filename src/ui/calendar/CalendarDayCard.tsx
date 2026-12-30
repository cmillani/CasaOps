import { GitBranch, Link2, Repeat } from "lucide-react";
import type React from "react";
import { useRef, useState } from "react";
import type { EntityId, IsoDate, Priority } from "../../domain";
import type { CalendarCard } from "../../domain/calendar";
import { formatShortDate } from "../format/dates";
import styles from "./CalendarDayCard.module.css";
import { CalendarRecurringActionPopover } from "./CalendarRecurringActionPopover";
import {
  CalendarReschedulePopover,
  type CalendarRescheduleRequest,
} from "./CalendarReschedulePopover";

export type RelatedCardHighlight = "focused" | "upstream" | "downstream" | "same" | "dimmed" | null;

export interface CalendarDayCardProps {
  readonly card: CalendarCard;
  readonly today: IsoDate;
  readonly spaceLabel: string | null;
  readonly contactLabel: string | null;
  readonly highlight: RelatedCardHighlight;
  readonly isPinned: boolean;
  readonly isRescheduleOpen: boolean;
  readonly onInspect: (entityId: EntityId) => void;
  readonly onInspectBlocker: (blockerId: EntityId) => void;
  readonly onHoverStart: (card: CalendarCard) => void;
  readonly onHoverEnd: () => void;
  readonly onTogglePin: (card: CalendarCard) => void;
  readonly onToggleReschedule: (cardId: string) => void;
  readonly onCloseReschedule: () => void;
  readonly onRescheduleSubmit: (request: CalendarRescheduleRequest) => Promise<boolean>;
  readonly onCompleteOrUnlock: (card: CalendarCard) => Promise<boolean>;
  readonly onClearCheckIn: (card: CalendarCard) => Promise<boolean>;
  readonly onViewInGraph: (entityId: EntityId) => void;
  readonly nextCompleteDate?: IsoDate | null;
  readonly nextSkipDate?: IsoDate | null;
  readonly onCompleteRecurring?: (card: CalendarCard) => Promise<boolean>;
  readonly onSkipRecurring?: (card: CalendarCard) => Promise<boolean>;
  readonly onPauseRoutine?: (card: CalendarCard) => Promise<boolean>;
  readonly showDateBadge?: boolean;
  readonly compact?: boolean;
}

function formatKindLabel(card: CalendarCard): string {
  const hasScheduled = card.kinds.includes("scheduled");
  const hasGateUnlock = card.kinds.includes("gate_unlock");
  const hasFollowUp = card.kinds.includes("follow_up");

  if (hasScheduled && hasFollowUp) {
    return "Scheduled · Check-in";
  }
  if (hasGateUnlock && hasFollowUp) {
    return "Gate Unlocks · Check-in";
  }
  if (card.primary_kind === "gate_unlock") {
    return "Gate Unlocks";
  }
  if (card.primary_kind === "follow_up") {
    return "Check-in";
  }
  return "Scheduled";
}

function getKindClass(card: CalendarCard): string {
  switch (card.primary_kind) {
    case "scheduled":
      return styles.kindScheduled ?? "";
    case "follow_up":
      return styles.kindFollowUp ?? "";
    case "gate_unlock":
      return styles.kindGateUnlock ?? "";
  }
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

function getHighlightClass(highlight: RelatedCardHighlight): string {
  switch (highlight) {
    case "focused":
      return styles.highlightFocused ?? "";
    case "upstream":
      return styles.highlightUpstream ?? "";
    case "downstream":
      return styles.highlightDownstream ?? "";
    case "same":
      return styles.highlightSame ?? "";
    case "dimmed":
      return styles.highlightDimmed ?? "";
    case null:
      return "";
  }
}

function getHighlightBadgeLabel(highlight: RelatedCardHighlight): string | null {
  switch (highlight) {
    case "upstream":
      return "Blocks this";
    case "downstream":
      return "Waits on this";
    case "same":
      return "Same item";
    default:
      return null;
  }
}

export function CalendarDayCard({
  card,
  today,
  spaceLabel,
  contactLabel,
  highlight,
  isPinned,
  isRescheduleOpen,
  onInspect,
  onInspectBlocker,
  onHoverStart,
  onHoverEnd,
  onTogglePin,
  onToggleReschedule,
  onCloseReschedule,
  onRescheduleSubmit,
  onCompleteOrUnlock,
  onClearCheckIn,
  onViewInGraph,
  nextCompleteDate = null,
  nextSkipDate = null,
  onCompleteRecurring,
  onSkipRecurring,
  onPauseRoutine,
  showDateBadge = false,
  compact = false,
}: CalendarDayCardProps): React.JSX.Element {
  const rescheduleContainerRef = useRef<HTMLDivElement | null>(null);
  const rescheduleTriggerRef = useRef<HTMLButtonElement | null>(null);
  const recurringActionContainerRef = useRef<HTMLDivElement | null>(null);
  const recurringActionTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [isActionBusy, setIsActionBusy] = useState(false);
  const [isRecurringActionOpen, setIsRecurringActionOpen] = useState(false);

  const isCheckInOnly = card.kinds.length === 1 && card.primary_kind === "follow_up";
  const isCoalescedRecurring =
    card.is_recurring && card.kinds.includes("scheduled") && card.kinds.includes("follow_up");
  const isFollowUpCard = card.kinds.includes("follow_up");
  const canDoneTask =
    !card.is_completed &&
    !isCheckInOnly &&
    card.entity_type === "task" &&
    card.open_child_count === 0 &&
    !card.is_blocked;
  const canUnlockGate =
    !card.is_completed && !isCheckInOnly && card.entity_type === "gate" && card.is_ready_to_unlock;

  const relationBadge = getHighlightBadgeLabel(highlight);

  const contextItems: { readonly key: string; readonly label: string; readonly ready?: boolean }[] =
    [];
  if (isFollowUpCard) {
    if (contactLabel !== null) {
      contextItems.push({ key: "contact", label: contactLabel });
    }
    if (spaceLabel !== null) {
      contextItems.push({ key: "space", label: spaceLabel });
    }
  } else {
    if (spaceLabel !== null) {
      contextItems.push({ key: "space", label: spaceLabel });
    }
    if (contactLabel !== null) {
      contextItems.push({ key: "contact", label: contactLabel });
    }
  }
  if (card.open_child_count > 0) {
    contextItems.push({
      key: "subtasks",
      label: `${card.open_child_count} ${card.open_child_count === 1 ? "subtask" : "subtasks"} open`,
    });
  }
  if (card.locked_sub_gate_count > 0) {
    contextItems.push({
      key: "subgates",
      label: `${card.locked_sub_gate_count} ${card.locked_sub_gate_count === 1 ? "sub-gate" : "sub-gates"} locked`,
    });
  }
  if (!card.is_completed && card.entity_type === "gate" && card.is_ready_to_unlock) {
    contextItems.push({ key: "ready", label: "Ready to unlock", ready: true });
  }

  let conflictLabel: string | null = null;
  if (card.conflict !== null) {
    const verb = card.conflict.kind === "scheduled_before_gate_unlock" ? "unlocks" : "scheduled";
    const base = `Blocked by ${card.conflict.blocker_title} (${verb} ${formatShortDate(card.conflict.blocker_date, today)})`;
    conflictLabel =
      card.conflict.additional_blocker_count > 0
        ? `${base} · +${card.conflict.additional_blocker_count} more`
        : base;
  }

  let waitingLabel: string | null = null;
  if (card.conflict === null && card.blocked_context !== null) {
    const base = `Waiting on ${card.blocked_context.blocker_title}`;
    waitingLabel =
      card.blocked_context.additional_blocker_count > 0
        ? `${base} · +${card.blocked_context.additional_blocker_count} more`
        : base;
  }

  const runSecondaryAction = async (fn: () => Promise<boolean>) => {
    if (isActionBusy) {
      return;
    }
    setIsActionBusy(true);
    try {
      await fn();
    } finally {
      setIsActionBusy(false);
    }
  };

  const completeRecurringHandler = onCompleteRecurring ?? onCompleteOrUnlock;

  const cardClassName = [
    styles.card,
    compact ? styles.cardCompact : "",
    card.is_completed ? styles.cardCompleted : "",
    !card.is_completed && card.is_overdue ? styles.cardOverdue : "",
    !card.is_completed && card.conflict !== null ? styles.cardConflict : "",
    getHighlightClass(highlight),
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <article
      className={cardClassName}
      data-card-id={card.card_id}
      data-highlight={highlight ?? undefined}
      onMouseEnter={() => onHoverStart(card)}
      onMouseLeave={onHoverEnd}
    >
      <div className={styles.metaRow}>
        <span className={`${styles.pill} ${getKindClass(card)}`}>
          <span className={styles.pillText}>{formatKindLabel(card)}</span>
        </span>
        <span className={`${styles.pill} ${getPriorityClass(card.effective_priority)}`}>
          {card.effective_priority}
        </span>
        {card.is_recurring && card.schedule_summary !== null && (
          <span className={`${styles.pill} ${styles.routinePill}`} title={card.schedule_summary}>
            <Repeat size={12} aria-hidden="true" />
            <span className={styles.pillText}>{card.schedule_summary}</span>
          </span>
        )}
        {card.blast_radius_total >= 2 && (
          <span className={`${styles.pill} ${styles.blastPill}`}>
            Unlocks {card.blast_radius_total}
          </span>
        )}
        {showDateBadge && (
          <span className={`${styles.pill} ${styles.datePill}`}>
            {formatShortDate(card.date, today)}
          </span>
        )}
        {card.is_completed && (
          <span className={`${styles.pill} ${styles.completedPill}`}>
            {card.is_recurring_occurrence
              ? "Routine done"
              : card.entity_type === "gate"
                ? "Unlocked"
                : "Done"}
          </span>
        )}
        {relationBadge !== null && (
          <span className={`${styles.pill} ${styles.relationPill}`}>{relationBadge}</span>
        )}
      </div>

      <button
        type="button"
        className={styles.titleButton}
        onClick={() => onInspect(card.entity_id)}
      >
        <span
          className={`${styles.titleText} ${card.is_completed ? styles.titleCompleted : ""}`}
          title={card.title}
        >
          {card.title}
        </span>
      </button>

      {contextItems.length > 0 && (
        <div className={styles.contextRow}>
          {contextItems.map((item) => (
            <span
              key={item.key}
              className={`${styles.contextChip} ${item.ready === true ? styles.readyChip : ""}`}
            >
              <span className={styles.pillText} title={item.label}>
                {item.label}
              </span>
            </span>
          ))}
        </div>
      )}

      {card.conflict !== null && conflictLabel !== null && (
        <button
          type="button"
          className={`${styles.blockerButton} ${styles.blockerConflict}`}
          onClick={(event) => {
            event.stopPropagation();
            if (card.conflict !== null) {
              onInspectBlocker(card.conflict.blocker_id);
            }
          }}
        >
          <span className={styles.blockerText} title={conflictLabel}>
            {conflictLabel}
          </span>
        </button>
      )}

      {card.conflict === null && card.blocked_context !== null && waitingLabel !== null && (
        <button
          type="button"
          className={`${styles.blockerButton} ${styles.blockerWaiting}`}
          onClick={(event) => {
            event.stopPropagation();
            if (card.blocked_context !== null) {
              onInspectBlocker(card.blocked_context.blocker_id);
            }
          }}
        >
          <span className={styles.blockerText} title={waitingLabel}>
            {waitingLabel}
          </span>
        </button>
      )}

      {!card.is_completed && (
        <div className={styles.actionsRow}>
          {canDoneTask && isCoalescedRecurring && (
            <div ref={recurringActionContainerRef} className={styles.rescheduleAnchor}>
              <button
                ref={recurringActionTriggerRef}
                type="button"
                className={`${styles.actionButton} ${styles.actionPrimary}`}
                aria-label={`Actions for ${card.title}`}
                aria-expanded={isRecurringActionOpen}
                disabled={isActionBusy}
                onClick={() => setIsRecurringActionOpen((prev) => !prev)}
              >
                Actions
              </button>
              <CalendarRecurringActionPopover
                card={card}
                today={today}
                nextCompleteDate={nextCompleteDate}
                isOpen={isRecurringActionOpen}
                containerRef={recurringActionContainerRef}
                triggerRef={recurringActionTriggerRef}
                onDismiss={() => setIsRecurringActionOpen(false)}
                onCompleteRecurring={completeRecurringHandler}
                onClearCheckIn={onClearCheckIn}
              />
            </div>
          )}

          {canDoneTask && !isCoalescedRecurring && (
            <button
              type="button"
              className={`${styles.actionButton} ${styles.actionPrimary}`}
              aria-label={`Mark ${card.title} done`}
              disabled={isActionBusy}
              onClick={() => {
                void runSecondaryAction(() =>
                  card.is_recurring ? completeRecurringHandler(card) : onCompleteOrUnlock(card),
                );
              }}
            >
              {card.is_recurring ? "Mark done" : "Done"}
            </button>
          )}

          {isCheckInOnly && (
            <button
              type="button"
              className={styles.actionButton}
              title="Clears this check-in date only — item stays open"
              aria-label={`Clear check-in for ${card.title}`}
              disabled={isActionBusy}
              onClick={() => {
                void runSecondaryAction(() => onClearCheckIn(card));
              }}
            >
              Clear check-in
            </button>
          )}

          {canUnlockGate && (
            <button
              type="button"
              className={`${styles.actionButton} ${styles.actionPrimary}`}
              aria-label={`Unlock ${card.title}`}
              disabled={isActionBusy}
              onClick={() => {
                void runSecondaryAction(() => onCompleteOrUnlock(card));
              }}
            >
              Unlock Gate
            </button>
          )}

          <div ref={rescheduleContainerRef} className={styles.rescheduleAnchor}>
            <button
              ref={rescheduleTriggerRef}
              type="button"
              data-testid="calendar-reschedule-btn"
              className={styles.actionButton}
              aria-label={`Reschedule ${card.title}`}
              aria-expanded={isRescheduleOpen}
              onClick={() => onToggleReschedule(card.card_id)}
            >
              Reschedule
            </button>
            <CalendarReschedulePopover
              card={card}
              today={today}
              isOpen={isRescheduleOpen}
              containerRef={rescheduleContainerRef}
              triggerRef={rescheduleTriggerRef}
              onDismiss={onCloseReschedule}
              onSubmit={onRescheduleSubmit}
              onViewInGraph={onViewInGraph}
              nextSkipDate={nextSkipDate}
              {...(onSkipRecurring !== undefined ? { onSkipRecurring } : {})}
              {...(onPauseRoutine !== undefined ? { onPauseRoutine } : {})}
            />
          </div>

          <div className={styles.iconActions}>
            <button
              type="button"
              className={`${styles.iconButton} ${isPinned ? styles.iconButtonActive : ""}`}
              aria-pressed={isPinned}
              title={isPinned ? "Unpin related items" : "Highlight related items"}
              aria-label={
                isPinned
                  ? `Unpin related items for ${card.title}`
                  : `Highlight related items for ${card.title}`
              }
              onClick={() => onTogglePin(card)}
            >
              <Link2 size={15} aria-hidden="true" />
            </button>

            <button
              type="button"
              className={styles.iconButton}
              title="View in Graph"
              aria-label={`View ${card.title} in Graph`}
              onClick={() => onViewInGraph(card.entity_id)}
            >
              <GitBranch size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

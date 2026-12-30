import type React from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type EntityId, type IsoDate, validateIsoDate } from "../../domain";
import type { CalendarCard } from "../../domain/calendar";
import { addIsoDays } from "../../domain/temporal";
import { formatShortDate } from "../format/dates";
import { useDismissiblePopover } from "../hooks/useDismissiblePopover";
import { useIsDesktop } from "../state/context";
import styles from "./CalendarReschedulePopover.module.css";

export type RescheduleTargetField = "primary" | "follow_up" | "both";

export interface CalendarRescheduleRequest {
  readonly card: CalendarCard;
  readonly target: RescheduleTargetField;
  readonly nextDate: IsoDate | null;
}

export interface CalendarReschedulePopoverProps {
  readonly card: CalendarCard;
  readonly today: IsoDate;
  readonly isOpen: boolean;
  readonly containerRef: React.RefObject<HTMLElement | null>;
  readonly triggerRef: React.RefObject<HTMLElement | null>;
  readonly onDismiss: () => void;
  readonly onSubmit: (request: CalendarRescheduleRequest) => Promise<boolean>;
  readonly onViewInGraph?: (entityId: EntityId) => void;
  readonly nextSkipDate?: IsoDate | null;
  readonly onSkipRecurring?: (card: CalendarCard) => Promise<boolean>;
  readonly onPauseRoutine?: (card: CalendarCard) => Promise<boolean>;
}

const POPOVER_WIDTH = 288;
const POPOVER_ESTIMATED_HEIGHT = 360;
const VIEWPORT_MARGIN = 8;

function getDefaultTarget(card: CalendarCard): RescheduleTargetField {
  if (card.kinds.length > 1) {
    return "primary";
  }
  return card.primary_kind === "follow_up" ? "follow_up" : "primary";
}

export function CalendarReschedulePopover({
  card,
  today,
  isOpen,
  containerRef,
  triggerRef,
  onDismiss,
  onSubmit,
  onViewInGraph,
  nextSkipDate = null,
  onSkipRecurring,
  onPauseRoutine,
}: CalendarReschedulePopoverProps): React.JSX.Element | null {
  const isDesktop = useIsDesktop();
  const isCoalesced = card.kinds.length > 1;
  const headingId = useId();
  const radioGroupName = useId();
  const portalContentRef = useRef<HTMLDivElement | null>(null);

  const [selectedTarget, setSelectedTarget] = useState<RescheduleTargetField>(() =>
    getDefaultTarget(card),
  );
  const [customDate, setCustomDate] = useState<string>(card.date);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [desktopPosition, setDesktopPosition] = useState<{
    readonly top: number;
    readonly left: number;
    readonly maxHeight: number;
  }>({ top: VIEWPORT_MARGIN, left: VIEWPORT_MARGIN, maxHeight: 784 });

  useEffect(() => {
    if (isOpen) {
      setSelectedTarget(getDefaultTarget(card));
      setCustomDate(card.date);
      setIsSubmitting(false);
    }
  }, [isOpen, card]);

  useLayoutEffect(() => {
    if (!isOpen || !isDesktop) {
      return;
    }
    const triggerEl = triggerRef.current;
    if (triggerEl === null) {
      return;
    }
    const rect = triggerEl.getBoundingClientRect();
    const viewportWidth = window.innerWidth || 1280;
    const viewportHeight = window.innerHeight || 800;
    const measuredRect = portalContentRef.current?.getBoundingClientRect();
    const measuredHeight =
      measuredRect !== undefined && measuredRect.height > 0
        ? measuredRect.height
        : POPOVER_ESTIMATED_HEIGHT;

    let left = rect.left;
    if (left + POPOVER_WIDTH > viewportWidth - VIEWPORT_MARGIN) {
      left = Math.max(VIEWPORT_MARGIN, rect.right - POPOVER_WIDTH);
    }
    left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(left, viewportWidth - POPOVER_WIDTH - VIEWPORT_MARGIN),
    );

    const spaceBelow = viewportHeight - rect.bottom - VIEWPORT_MARGIN;
    let top = rect.bottom + 6;
    if (spaceBelow < measuredHeight && rect.top > spaceBelow) {
      top = Math.max(VIEWPORT_MARGIN, rect.top - measuredHeight - 6);
    }
    const maxTop = Math.max(VIEWPORT_MARGIN, viewportHeight - VIEWPORT_MARGIN - measuredHeight);
    top = Math.max(VIEWPORT_MARGIN, Math.min(top, maxTop));
    const maxHeight = Math.max(160, viewportHeight - top - VIEWPORT_MARGIN);

    setDesktopPosition({ top, left, maxHeight });
  }, [isOpen, isDesktop, triggerRef]);

  useDismissiblePopover({
    isOpen: isOpen && isDesktop,
    containerRef,
    portalContentRef,
    onDismiss,
    returnFocusOnEscapeRef: triggerRef,
  });

  useEffect(() => {
    if (!isOpen || isDesktop) {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onDismiss();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, isDesktop, onDismiss, triggerRef]);

  if (!isOpen) {
    return null;
  }

  const activeTarget = isCoalesced ? selectedTarget : getDefaultTarget(card);
  const showGateClearReassurance =
    card.entity_type === "gate" && (activeTarget === "primary" || activeTarget === "both");
  const isCustomDateValid = validateIsoDate(customDate).ok;

  const tomorrow = addIsoDays(today, 1);
  const plus3d = addIsoDays(today, 3);
  const plus1w = addIsoDays(today, 7);

  const presets: readonly { readonly label: string; readonly date: IsoDate }[] = [
    { label: `Today (${formatShortDate(today, today)})`, date: today },
    { label: `Tomorrow (${formatShortDate(tomorrow, today)})`, date: tomorrow },
    { label: `+3d (${formatShortDate(plus3d, today)})`, date: plus3d },
    { label: `+1w (${formatShortDate(plus1w, today)})`, date: plus1w },
  ];

  const handleCommit = async (
    target: RescheduleTargetField,
    nextDate: IsoDate | null,
  ): Promise<void> => {
    if (isSubmitting) {
      return;
    }
    setIsSubmitting(true);
    try {
      const ok = await onSubmit({ card, target, nextDate });
      if (ok) {
        onDismiss();
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCustomSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!validateIsoDate(customDate).ok) {
      return;
    }
    void handleCommit(activeTarget, customDate);
  };

  const handleRecurringAction = async (fn: () => Promise<boolean>): Promise<void> => {
    if (isSubmitting) {
      return;
    }
    setIsSubmitting(true);
    try {
      const ok = await fn();
      if (ok) {
        onDismiss();
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const isRecurringScheduledTarget = card.is_recurring && activeTarget === "primary";
  const isRecurringBothTarget = card.is_recurring && activeTarget === "both";
  const blockerTitle =
    card.conflict?.blocker_title ?? card.blocked_context?.blocker_title ?? "prerequisite";
  const skipButtonLabel =
    nextSkipDate !== null ? `Skip cycle (→ ${formatShortDate(nextSkipDate, today)})` : "Skip cycle";

  const primaryFieldLabel = card.entity_type === "task" ? "Scheduled date" : "Unlock date";
  const clearButtonLabel = isCoalesced
    ? activeTarget === "both"
      ? "Clear both dates"
      : activeTarget === "follow_up"
        ? "Clear check-in date"
        : card.entity_type === "task"
          ? "Clear scheduled date"
          : "Clear unlock date"
    : "Clear date";

  const content = (
    <>
      <div className={styles.header}>
        <div className={styles.headerText}>
          <h3 id={headingId} className={styles.heading}>
            Reschedule
          </h3>
          <p className={styles.cardTitle} title={card.title}>
            {card.title}
          </p>
        </div>
        <button
          type="button"
          className={styles.closeButton}
          onClick={onDismiss}
          aria-label="Close reschedule menu"
        >
          ×
        </button>
      </div>

      {isCoalesced && (
        <fieldset className={styles.targetGroup}>
          <legend className={styles.targetLegend}>Which date to change</legend>
          <div className={styles.targetOptions} role="radiogroup" aria-label="Date field to change">
            {(
              [
                { value: "primary", label: primaryFieldLabel },
                { value: "follow_up", label: "Check-in date" },
                { value: "both", label: "Both" },
              ] as const
            ).map((option) => (
              <label
                key={option.value}
                className={`${styles.targetOption} ${
                  selectedTarget === option.value ? styles.targetOptionActive : ""
                }`}
              >
                <input
                  type="radio"
                  name={radioGroupName}
                  value={option.value}
                  checked={selectedTarget === option.value}
                  onChange={() => setSelectedTarget(option.value)}
                />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {card.conflict !== null && (
        <div className={styles.conflictBlock}>
          <p className={styles.conflictNote}>
            {card.conflict.kind === "scheduled_before_gate_unlock"
              ? `Held by: ${card.conflict.blocker_title} (opens ${formatShortDate(card.conflict.blocker_date, today)})`
              : `Blocked by: ${card.conflict.blocker_title} (scheduled ${formatShortDate(card.conflict.blocker_date, today)})`}
          </p>
          <button
            type="button"
            className={styles.conflictFixButton}
            disabled={isSubmitting}
            onClick={() => {
              if (card.conflict !== null) {
                void handleCommit("primary", card.conflict.recommended_clear_date);
              }
            }}
          >
            {card.conflict.kind === "scheduled_before_gate_unlock"
              ? `Move to unlock date (${formatShortDate(card.conflict.recommended_clear_date, today)})`
              : `Move after blocker (${formatShortDate(card.conflict.recommended_clear_date, today)})`}
          </button>
        </div>
      )}

      <div className={styles.presetGrid}>
        {presets.map((preset) => {
          const isCurrentDate = preset.date === card.date;
          return (
            <button
              key={preset.date}
              type="button"
              aria-current={isCurrentDate ? "date" : undefined}
              className={`${styles.presetButton} ${
                isCurrentDate ? styles.presetButtonCurrent : ""
              }`}
              disabled={isSubmitting}
              onClick={() => {
                void handleCommit(activeTarget, preset.date);
              }}
            >
              {isCurrentDate ? `${preset.label} (Current)` : preset.label}
            </button>
          );
        })}
      </div>

      {card.conflict !== null &&
        (() => {
          const conflict = card.conflict;
          if (!presets.some((preset) => preset.date < conflict.recommended_clear_date)) {
            return null;
          }
          return (
            <p className={styles.presetClashHint}>
              Dates before {formatShortDate(conflict.recommended_clear_date, today)} still clash
              with this {conflict.kind === "scheduled_before_gate_unlock" ? "hold" : "blocker"}.
            </p>
          );
        })()}

      <form className={styles.customForm} onSubmit={handleCustomSubmit}>
        <input
          type="date"
          aria-label="Custom date"
          className={styles.dateInput}
          value={customDate}
          onChange={(event) => setCustomDate(event.target.value)}
        />
        <button
          type="submit"
          className={styles.applyButton}
          disabled={isSubmitting || !isCustomDateValid}
        >
          Apply
        </button>
      </form>

      <div className={styles.clearSection}>
        {showGateClearReassurance && (
          <p className={styles.gateReassurance}>
            Removes the unlock date; the Gate stays locked (tracked in Focus → Waiting → Passive
            Watch if passive and dateless).
          </p>
        )}
        {isRecurringScheduledTarget && card.is_blocked && (
          <p className={styles.gateReassurance}>Waiting on {blockerTitle}</p>
        )}
        {isRecurringScheduledTarget && (
          <div className={styles.footerRow}>
            <button
              type="button"
              className={styles.graphLinkButton}
              disabled={isSubmitting || card.is_blocked || onSkipRecurring === undefined}
              title={card.is_blocked ? `Waiting on ${blockerTitle}` : undefined}
              onClick={() => {
                if (onSkipRecurring !== undefined) {
                  void handleRecurringAction(() => onSkipRecurring(card));
                }
              }}
            >
              {skipButtonLabel}
            </button>
            <button
              type="button"
              className={styles.clearButton}
              disabled={isSubmitting || card.is_blocked || onPauseRoutine === undefined}
              title={card.is_blocked ? `Waiting on ${blockerTitle}` : undefined}
              onClick={() => {
                if (onPauseRoutine !== undefined) {
                  void handleRecurringAction(() => onPauseRoutine(card));
                }
              }}
            >
              Pause routine
            </button>
          </div>
        )}
        <div className={styles.footerRow}>
          {!isRecurringScheduledTarget && !isRecurringBothTarget && (
            <button
              type="button"
              className={styles.clearButton}
              disabled={isSubmitting}
              onClick={() => {
                void handleCommit(activeTarget, null);
              }}
            >
              {clearButtonLabel}
            </button>
          )}
          {onViewInGraph !== undefined && (
            <button
              type="button"
              className={styles.graphLinkButton}
              onClick={() => {
                onViewInGraph(card.entity_id);
                onDismiss();
              }}
            >
              View in Graph
            </button>
          )}
        </div>
      </div>
    </>
  );

  if (!isDesktop) {
    return createPortal(
      <div className={styles.backdrop}>
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          className={styles.backdropScrim}
          onClick={onDismiss}
        />
        <div
          ref={portalContentRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={headingId}
          className={styles.sheetPanel}
        >
          {content}
        </div>
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div
      ref={portalContentRef}
      role="dialog"
      aria-labelledby={headingId}
      className={styles.desktopPopover}
      style={{
        top: desktopPosition.top,
        left: desktopPosition.left,
        maxHeight: desktopPosition.maxHeight,
      }}
    >
      {content}
    </div>,
    document.body,
  );
}

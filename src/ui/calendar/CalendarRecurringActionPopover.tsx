import type React from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type CasaOpsGraph,
  computeNextRecurrenceDate,
  getOwnRecordValue,
  type IsoDate,
} from "../../domain";
import type { CalendarCard } from "../../domain/calendar";
import { formatShortDate } from "../format/dates";
import { useDismissiblePopover } from "../hooks/useDismissiblePopover";
import { useIsDesktop } from "../state/context";
import styles from "./CalendarRecurringActionPopover.module.css";

export interface RecurringCardNextDates {
  readonly nextCompleteDate: IsoDate | null;
  readonly nextSkipDate: IsoDate | null;
}

export function computeRecurringCardNextDates(
  graph: CasaOpsGraph,
  card: CalendarCard,
  today: IsoDate,
): RecurringCardNextDates {
  if (!card.is_recurring || card.is_completed || card.entity_type !== "task") {
    return { nextCompleteDate: null, nextSkipDate: null };
  }
  const task = getOwnRecordValue(graph.tasks, card.entity_id);
  if (task === undefined || task.recurrence === null) {
    return { nextCompleteDate: null, nextSkipDate: null };
  }
  const completeRes = computeNextRecurrenceDate(task.recurrence, {
    action: "complete",
    action_date: today,
    scheduled_date: task.scheduled_date,
  });
  const skipRes = computeNextRecurrenceDate(task.recurrence, {
    action: "skip",
    action_date: today,
    scheduled_date: task.scheduled_date,
  });
  return {
    nextCompleteDate: completeRes.ok ? completeRes.value : null,
    nextSkipDate: skipRes.ok ? skipRes.value : null,
  };
}

export interface CalendarRecurringActionPopoverProps {
  readonly card: CalendarCard;
  readonly today: IsoDate;
  readonly nextCompleteDate: IsoDate | null;
  readonly isOpen: boolean;
  readonly containerRef: React.RefObject<HTMLElement | null>;
  readonly triggerRef: React.RefObject<HTMLElement | null>;
  readonly onDismiss: () => void;
  readonly onCompleteRecurring: (card: CalendarCard) => Promise<boolean>;
  readonly onClearCheckIn: (card: CalendarCard) => Promise<boolean>;
}

const POPOVER_WIDTH = 280;
const POPOVER_ESTIMATED_HEIGHT = 210;
const VIEWPORT_MARGIN = 8;

export function CalendarRecurringActionPopover({
  card,
  today,
  nextCompleteDate,
  isOpen,
  containerRef,
  triggerRef,
  onDismiss,
  onCompleteRecurring,
  onClearCheckIn,
}: CalendarRecurringActionPopoverProps): React.JSX.Element | null {
  const isDesktop = useIsDesktop();
  const headingId = useId();
  const portalContentRef = useRef<HTMLDivElement | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [desktopPosition, setDesktopPosition] = useState<{
    readonly top: number;
    readonly left: number;
  }>({ top: VIEWPORT_MARGIN, left: VIEWPORT_MARGIN });

  useEffect(() => {
    if (isOpen) {
      setIsBusy(false);
    }
  }, [isOpen]);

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
    setDesktopPosition({ top, left });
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
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, isDesktop, onDismiss, triggerRef]);

  if (!isOpen) {
    return null;
  }

  const runAction = async (fn: () => Promise<boolean>) => {
    if (isBusy) {
      return;
    }
    setIsBusy(true);
    try {
      const ok = await fn();
      if (ok) {
        onDismiss();
      }
    } finally {
      setIsBusy(false);
    }
  };

  const markDoneLabel =
    nextCompleteDate !== null
      ? `Mark done → ${formatShortDate(nextCompleteDate, today)}`
      : "Mark done";

  const content = (
    <>
      <div className={styles.header}>
        <div className={styles.headerText}>
          <h3 id={headingId} className={styles.heading}>
            Routine actions
          </h3>
          <p className={styles.cardTitle} title={card.title}>
            {card.title}
          </p>
        </div>
        <button
          type="button"
          className={styles.closeButton}
          onClick={onDismiss}
          aria-label="Close routine actions"
        >
          ×
        </button>
      </div>

      <div className={styles.optionList}>
        <button
          type="button"
          className={`${styles.optionButton} ${styles.optionPrimary}`}
          disabled={isBusy}
          onClick={() => {
            void runAction(() => onCompleteRecurring(card));
          }}
        >
          <span className={styles.optionLabel}>{markDoneLabel}</span>
          <span className={styles.optionHint}>
            Completes this cycle and clears today&apos;s check-in
          </span>
        </button>

        <button
          type="button"
          className={styles.optionButton}
          disabled={isBusy}
          onClick={() => {
            void runAction(() => onClearCheckIn(card));
          }}
        >
          <span className={styles.optionLabel}>Clear check-in only</span>
          <span className={styles.optionHint}>Leaves the scheduled visit intact</span>
        </button>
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
      style={{ top: desktopPosition.top, left: desktopPosition.left }}
    >
      {content}
    </div>,
    document.body,
  );
}

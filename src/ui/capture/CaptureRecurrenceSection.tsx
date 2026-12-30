import type React from "react";
import { useId } from "react";
import { type CasaOpsGraph, computeNextRecurrenceDate, type IsoDate } from "../../domain";
import { RecurrencePicker } from "../components/RecurrencePicker";
import { formatShortDate } from "../format/dates";
import styles from "./QuickCaptureDrawer.module.css";
import { type CaptureDraft, hasUnresolvedBlocker, setDraftRecurrence } from "./quickCaptureLogic";

const CAPTURE_BLOCKED_REPEAT_MESSAGE =
  "Only regular tasks (not tied to a renovation item or subtasks) can repeat — unlink it or create a separate routine.";

export interface CaptureRecurrenceSectionProps {
  readonly graph: CasaOpsGraph;
  readonly today: IsoDate;
  readonly draft: CaptureDraft;
  readonly setDraft: React.Dispatch<React.SetStateAction<CaptureDraft>>;
  readonly isRepeatPopoverOpen: boolean;
  readonly onCloseRepeatPopover: () => void;
  readonly isRepeatBlocked: boolean;
  readonly hideOffPreset?: boolean;
}

export function CaptureRecurrenceSection({
  graph,
  today,
  draft,
  setDraft,
  isRepeatPopoverOpen,
  onCloseRepeatPopover,
  isRepeatBlocked,
  hideOffPreset = false,
}: CaptureRecurrenceSectionProps): React.JSX.Element | null {
  const sectionId = useId();
  const alreadyDoneId = `${sectionId}-already-done`;
  const noteInputId = `${sectionId}-note`;

  if (draft.entityType !== "task") {
    return null;
  }

  const blockedByRenovation = hasUnresolvedBlocker(graph, draft.blockedByIds);

  const alreadyDoneNextDue: IsoDate | null =
    draft.recurrence !== null && draft.alreadyDoneToday && !blockedByRenovation
      ? (() => {
          const res = computeNextRecurrenceDate(draft.recurrence, {
            scheduled_date: null,
            action_date: today,
            action: "complete",
          });
          return res.ok ? res.value : null;
        })()
      : null;

  return (
    <>
      {isRepeatBlocked ? (
        <p className={styles.repeatBlockedNote} role="note">
          {CAPTURE_BLOCKED_REPEAT_MESSAGE}
        </p>
      ) : null}

      {isRepeatPopoverOpen && !isRepeatBlocked ? (
        <div className={styles.inlineRecurrenceWrap}>
          <RecurrencePicker
            value={draft.recurrence}
            scheduledDate={draft.isScheduledDateCustom ? draft.scheduledDate : null}
            today={today}
            hideOffPreset={hideOffPreset}
            onChange={(nextRule) => {
              setDraft((prev) => setDraftRecurrence(prev, nextRule, graph, today));
            }}
          />
          <div className={styles.dateControlRow}>
            <button
              type="button"
              className={styles.compactActionButton}
              onClick={onCloseRepeatPopover}
            >
              Done
            </button>
          </div>
        </div>
      ) : null}

      {draft.recurrence !== null && blockedByRenovation && draft.scheduledDate === null ? (
        <p className={styles.inlineHelper}>Optional while waiting on renovation</p>
      ) : null}

      {draft.recurrence !== null && !blockedByRenovation ? (
        <div className={styles.alreadyDoneBox}>
          <label htmlFor={alreadyDoneId} className={styles.alreadyDoneToggle}>
            <input
              id={alreadyDoneId}
              type="checkbox"
              checked={draft.alreadyDoneToday}
              onChange={(event) => {
                const checked = event.target.checked;
                setDraft((prev) => ({
                  ...prev,
                  alreadyDoneToday: checked,
                  initialCompletionNote: checked ? prev.initialCompletionNote : "",
                }));
              }}
            />
            <span>Already done today?</span>
          </label>

          {draft.alreadyDoneToday ? (
            <div className={styles.fieldGroup}>
              {alreadyDoneNextDue !== null ? (
                <p className={styles.alreadyDonePreview} role="status">
                  Logs done today · Next due {formatShortDate(alreadyDoneNextDue, today)}
                </p>
              ) : null}
              <input
                id={noteInputId}
                type="text"
                aria-label="Completion note"
                className={styles.textInput}
                value={draft.initialCompletionNote}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    initialCompletionNote: event.target.value,
                  }))
                }
                placeholder="Add note (optional) — tip: save reusable part numbers in Description or Specs"
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

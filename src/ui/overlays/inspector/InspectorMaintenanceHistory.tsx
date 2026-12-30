import { Pencil, RotateCcw } from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import type { EntityId, IsoDate } from "../../../domain";
import { formatShortDate } from "../../format/dates";
import { useCasaOpsApp } from "../../state/context";
import { orderEntityTimeline } from "../../timeline/timelineFormatting";
import drawerStyles from "../EntityInspectionDrawer.module.css";
import styles from "./InspectorRecurring.module.css";

export interface InspectorMaintenanceHistoryProps {
  readonly taskId: EntityId;
  readonly isBusy: boolean;
}

interface OccurrenceHistoryItem {
  readonly id: EntityId;
  readonly kind: "completed" | "skipped";
  readonly actionDate: IsoDate;
  readonly previousScheduledDate: IsoDate | null;
  readonly nextScheduledDate: IsoDate;
  readonly note: string | undefined;
}

export function InspectorMaintenanceHistory({
  taskId,
  isBusy,
}: InspectorMaintenanceHistoryProps): React.JSX.Element | null {
  const { graph, today, editRecurringOccurrenceNote, undoLatestRecurringOccurrence } =
    useCasaOpsApp();

  const [editingEntryId, setEditingEntryId] = useState<EntityId | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setEditingEntryId(null);
    setNoteDraft("");
  }, [taskId]);

  const orderedEntries = orderEntityTimeline(graph.timeline, taskId);
  const historyItems: OccurrenceHistoryItem[] = [];
  for (const entry of orderedEntries) {
    if (entry.kind !== "system") continue;
    if (entry.event.type === "occurrence_completed") {
      historyItems.push({
        id: entry.id,
        kind: "completed",
        actionDate: entry.event.completed_on,
        previousScheduledDate: entry.event.previous_scheduled_date,
        nextScheduledDate: entry.event.next_scheduled_date,
        note: entry.event.note,
      });
    } else if (entry.event.type === "occurrence_skipped") {
      historyItems.push({
        id: entry.id,
        kind: "skipped",
        actionDate: entry.event.skipped_on,
        previousScheduledDate: entry.event.previous_scheduled_date,
        nextScheduledDate: entry.event.next_scheduled_date,
        note: entry.event.note,
      });
    }
  }

  if (historyItems.length === 0) {
    return null;
  }

  const disabled = isBusy || submitting;

  const handleSaveNote = async (event: React.FormEvent<HTMLFormElement>, entryId: EntityId) => {
    event.preventDefault();
    if (disabled) return;
    setSubmitting(true);
    try {
      const trimmed = noteDraft.trim();
      const res = await editRecurringOccurrenceNote(
        taskId,
        entryId,
        trimmed === "" ? null : trimmed,
      );
      if (res.ok) {
        setEditingEntryId(null);
        setNoteDraft("");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleUndoLatest = async () => {
    if (disabled) return;
    setSubmitting(true);
    try {
      await undoLatestRecurringOccurrence(taskId);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className={drawerStyles.section} aria-label="Maintenance History">
      <div className={drawerStyles.sectionHeader}>
        <h3 className={drawerStyles.sectionTitle}>Maintenance History ({historyItems.length})</h3>
      </div>

      <div className={styles.historyList}>
        {historyItems.map((item, index) => {
          const isLatest = index === 0;
          const isEditing = editingEntryId === item.id;
          const scheduledText =
            item.previousScheduledDate !== null
              ? formatShortDate(item.previousScheduledDate, today)
              : "Unscheduled";
          const nextText = formatShortDate(item.nextScheduledDate, today);

          return (
            <div key={item.id} className={styles.historyItem}>
              <div className={styles.historyItemHeader}>
                <div className={styles.historyMeta}>
                  <span
                    className={item.kind === "completed" ? styles.badgeDone : styles.badgeSkipped}
                  >
                    {item.kind === "completed" ? "Done" : "Skipped"}
                  </span>
                  <span className={styles.historyDate}>
                    {formatShortDate(item.actionDate, today)} ({item.actionDate})
                  </span>
                </div>
                <div className={styles.historyActions}>
                  <button
                    type="button"
                    className={drawerStyles.compactButton}
                    disabled={disabled}
                    onClick={() => {
                      if (isEditing) {
                        setEditingEntryId(null);
                        setNoteDraft("");
                      } else {
                        setEditingEntryId(item.id);
                        setNoteDraft(item.note ?? "");
                      }
                    }}
                  >
                    <Pencil size={13} aria-hidden="true" />
                    <span>Edit note</span>
                  </button>
                  {isLatest ? (
                    <button
                      type="button"
                      className={drawerStyles.compactButton}
                      disabled={disabled}
                      onClick={() => {
                        void handleUndoLatest();
                      }}
                    >
                      <RotateCcw size={13} aria-hidden="true" />
                      <span>Undo last cycle</span>
                    </button>
                  ) : null}
                </div>
              </div>

              <p className={styles.historyCycleDetail}>
                Scheduled {scheduledText} → Next {nextText}
              </p>

              {item.note !== undefined && !isEditing ? (
                <p className={styles.historyNote}>{item.note}</p>
              ) : null}

              {isEditing ? (
                <form
                  className={drawerStyles.fieldForm}
                  onSubmit={(event) => {
                    void handleSaveNote(event, item.id);
                  }}
                >
                  <input
                    type="text"
                    aria-label="Edit occurrence note"
                    className={drawerStyles.textInput}
                    value={noteDraft}
                    onChange={(event) => setNoteDraft(event.target.value)}
                    placeholder="Add or clear note"
                  />
                  <div className={drawerStyles.actionBar}>
                    <button
                      type="submit"
                      className={drawerStyles.primaryButton}
                      disabled={disabled}
                    >
                      Save note
                    </button>
                    <button
                      type="button"
                      className={drawerStyles.secondaryButton}
                      onClick={() => {
                        setEditingEntryId(null);
                        setNoteDraft("");
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}

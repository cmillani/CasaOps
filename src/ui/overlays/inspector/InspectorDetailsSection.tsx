import { Calendar } from "lucide-react";
import type React from "react";
import type {
  BundleKind,
  DerivedGateState,
  DerivedTaskState,
  EntityId,
  EntityLookup,
  ExecutionType,
  IsoDate,
  Priority,
} from "../../../domain";
import { addIsoDays, formatCheckInDate, formatUnlockDate } from "../../format/dates";
import {
  BALL_IN_COURT_LABELS,
  BUNDLE_KIND_LABELS,
  EXECUTION_TYPE_LABELS,
  PRIORITY_LABELS,
} from "../../format/labels";
import { useCasaOpsApp } from "../../state/context";
import styles from "../EntityInspectionDrawer.module.css";
import { InspectorTaskRepeatRow } from "./InspectorTaskRepeatRow";
import {
  BUNDLE_KINDS,
  type ContactDraftState,
  type ContactDraftValues,
  EXECUTION_TYPES,
  ISO_DATE_RE,
  PRIORITIES,
  type TextDraftState,
} from "./inspectorHelpers";

export interface InspectorDetailsSectionProps {
  readonly entityId: EntityId;
  readonly lookup: EntityLookup;
  readonly derivedTask: DerivedTaskState | null;
  readonly derivedGate: DerivedGateState | null;
  readonly isResolved: boolean;
  readonly isBusy: boolean;
  readonly currentDescription: string | null;
  readonly currentBundleNotes: string | null;
  readonly currentContactDetails: ContactDraftValues | null;
  readonly descEditor: TextDraftState | null;
  readonly setDescEditor: React.Dispatch<React.SetStateAction<TextDraftState | null>>;
  readonly isDescDirty: boolean;
  readonly descRemoteChanged: boolean;
  readonly submitDescriptionEdit: (event: React.FormEvent<HTMLFormElement>) => Promise<void>;
  readonly notesEditor: TextDraftState | null;
  readonly setNotesEditor: React.Dispatch<React.SetStateAction<TextDraftState | null>>;
  readonly isNotesDirty: boolean;
  readonly notesRemoteChanged: boolean;
  readonly submitBundleNotesEdit: (event: React.FormEvent<HTMLFormElement>) => Promise<void>;
  readonly contactEditor: ContactDraftState | null;
  readonly setContactEditor: React.Dispatch<React.SetStateAction<ContactDraftState | null>>;
  readonly isContactDirty: boolean;
  readonly contactRemoteChanged: boolean;
  readonly submitContactDetailsEdit: (event: React.FormEvent<HTMLFormElement>) => Promise<void>;
  readonly isCheckInEditorOpen: boolean;
  readonly setIsCheckInEditorOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly applyCheckIn: (nextDate: string | null) => Promise<void>;
  readonly applyScheduledDate: (nextDate: IsoDate | null) => Promise<void>;
}

export function InspectorDetailsSection({
  entityId,
  lookup,
  derivedTask,
  derivedGate,
  isResolved,
  isBusy,
  currentDescription,
  currentBundleNotes,
  currentContactDetails,
  descEditor,
  setDescEditor,
  isDescDirty,
  descRemoteChanged,
  submitDescriptionEdit,
  notesEditor,
  setNotesEditor,
  isNotesDirty,
  notesRemoteChanged,
  submitBundleNotesEdit,
  contactEditor,
  setContactEditor,
  isContactDirty,
  contactRemoteChanged,
  submitContactDetailsEdit,
  isCheckInEditorOpen,
  setIsCheckInEditorOpen,
  applyCheckIn,
  applyScheduledDate,
}: InspectorDetailsSectionProps): React.JSX.Element | null {
  const {
    today,
    updateTaskFields,
    updateDeliverableFields,
    updateGateFields,
    updateBundleFields,
    setEntityBallInCourt,
    updateGateUnlockDate,
  } = useCasaOpsApp();

  if (lookup.type === "fixture") {
    return null;
  }

  const checkInEntityType = lookup.type === "task" || lookup.type === "gate" ? lookup.type : null;
  const currentFollowUpDate =
    lookup.type === "task" || lookup.type === "gate" ? lookup.entity.follow_up_date : null;

  return (
    <section className={styles.section}>
      <div className={styles.sectionHeader}>
        <h3 className={styles.sectionTitle}>Details</h3>
        {lookup.type === "contact" && contactEditor === null && currentContactDetails !== null && (
          <button
            type="button"
            className={styles.compactButton}
            onClick={() =>
              setContactEditor({
                baseline: currentContactDetails,
                draft: { ...currentContactDetails },
              })
            }
          >
            Edit Contact Details
          </button>
        )}
      </div>

      {/* Free-text Description editor for non-Contact entities */}
      {lookup.type !== "contact" && currentDescription !== null && (
        <div>
          {descEditor !== null ? (
            <form
              className={styles.fieldForm}
              onSubmit={(event) => {
                void submitDescriptionEdit(event);
              }}
            >
              {descRemoteChanged && (
                <div className={styles.staleBanner} role="status">
                  <p className={styles.staleBannerText}>
                    Updated in another tab — Save replaces the newer text, or Discard &amp; Load
                    Latest.
                  </p>
                  <div className={styles.titleEditActions}>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      onClick={() =>
                        setDescEditor({
                          baseline: currentDescription,
                          draft: currentDescription,
                        })
                      }
                    >
                      Discard &amp; Load Latest
                    </button>
                  </div>
                </div>
              )}
              <label className={styles.metaLabel} htmlFor={`desc-${entityId}`}>
                Description
              </label>
              <textarea
                id={`desc-${entityId}`}
                aria-label="Description"
                className={styles.textarea}
                value={descEditor.draft}
                onChange={(event) =>
                  setDescEditor((prev) =>
                    prev !== null ? { ...prev, draft: event.target.value } : prev,
                  )
                }
              />
              <div className={styles.titleEditActions}>
                <button
                  type="submit"
                  className={styles.primaryButton}
                  disabled={isBusy || (!isDescDirty && !descRemoteChanged)}
                >
                  Save
                </button>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => setDescEditor(null)}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <div className={styles.sectionHeader}>
              {currentDescription.trim() !== "" ? (
                <p className={styles.metaValue}>{currentDescription}</p>
              ) : (
                <span className={styles.mutedText}>No description yet.</span>
              )}
              <button
                type="button"
                className={styles.compactButton}
                aria-label="Edit description"
                onClick={() =>
                  setDescEditor({
                    baseline: currentDescription,
                    draft: currentDescription,
                  })
                }
              >
                {currentDescription.trim() !== "" ? "Edit description" : "+ Add description"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Structured Controls Grid (Immediate Commit + [Undo]) */}
      <div className={styles.metaGrid}>
        {(lookup.type === "task" || lookup.type === "deliverable" || lookup.type === "gate") && (
          <div className={styles.metaItem}>
            <label className={styles.metaLabel} htmlFor={`priority-${entityId}`}>
              Priority
            </label>
            <select
              id={`priority-${entityId}`}
              aria-label="Priority"
              className={styles.select}
              value={lookup.entity.priority ?? ""}
              disabled={isBusy}
              onChange={(event) => {
                const raw = event.target.value;
                if (lookup.type === "task") {
                  void updateTaskFields(entityId, { priority: raw as Priority });
                } else if (lookup.type === "deliverable") {
                  void updateDeliverableFields(entityId, { priority: raw as Priority });
                } else {
                  void updateGateFields(entityId, {
                    priority: raw === "" ? null : (raw as Priority),
                  });
                }
              }}
            >
              {lookup.type === "gate" && <option value="">None (Inherited)</option>}
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABELS[p].short}
                </option>
              ))}
            </select>
          </div>
        )}

        {lookup.type === "task" && (
          <>
            <div className={styles.metaItem}>
              <label className={styles.metaLabel} htmlFor={`exec-${entityId}`}>
                Execution Type
              </label>
              <select
                id={`exec-${entityId}`}
                aria-label="Execution Type"
                className={styles.select}
                value={lookup.entity.execution_type ?? ""}
                disabled={isBusy}
                onChange={(event) => {
                  const raw = event.target.value;
                  void updateTaskFields(entityId, {
                    execution_type: raw === "" ? null : (raw as ExecutionType),
                  });
                }}
              >
                <option value="">{EXECUTION_TYPE_LABELS.tbd}</option>
                {EXECUTION_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {EXECUTION_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            </div>

            <div className={`${styles.metaItem} ${styles.fullWidthMeta}`}>
              <span className={styles.metaLabel}>Turn</span>
              <fieldset className={styles.turnSegmentedControl} aria-label="Turn">
                {(["me", "external"] as const).map((owner) => {
                  const isActive = lookup.entity.ball_in_court === owner;
                  return (
                    <button
                      key={owner}
                      type="button"
                      aria-pressed={isActive}
                      disabled={isBusy || isResolved}
                      className={`${styles.turnSegmentButton} ${
                        isActive ? styles.turnSegmentButtonActive : ""
                      }`}
                      onClick={() => {
                        if (!isActive) {
                          void setEntityBallInCourt(entityId, owner);
                        }
                      }}
                    >
                      {BALL_IN_COURT_LABELS[owner]}
                    </button>
                  );
                })}
              </fieldset>
            </div>
          </>
        )}

        {lookup.type === "gate" && (
          <>
            <div className={`${styles.metaItem} ${styles.fullWidthMeta}`}>
              <span className={styles.metaLabel}>Turn</span>
              <fieldset className={styles.turnSegmentedControl} aria-label="Turn">
                {(["me", "external", "none"] as const).map((owner) => {
                  const isActive = lookup.entity.ball_in_court === owner;
                  return (
                    <button
                      key={owner}
                      type="button"
                      aria-pressed={isActive}
                      disabled={isBusy || isResolved}
                      className={`${styles.turnSegmentButton} ${
                        isActive ? styles.turnSegmentButtonActive : ""
                      }`}
                      onClick={() => {
                        if (isActive) {
                          return;
                        }
                        const currentOwner = lookup.entity.ball_in_court;
                        if (
                          (currentOwner === "me" && owner === "none") ||
                          (currentOwner === "none" && owner === "me")
                        ) {
                          void setEntityBallInCourt(entityId, owner, {
                            preserveFollowUpDate: true,
                          });
                        } else {
                          void setEntityBallInCourt(entityId, owner);
                        }
                      }}
                    >
                      {BALL_IN_COURT_LABELS[owner]}
                    </button>
                  );
                })}
              </fieldset>
              <span className={styles.helperNote}>Waits for date or outside event</span>
            </div>

            <div className={styles.metaItem}>
              <label className={styles.metaLabel} htmlFor={`unlock-date-${entityId}`}>
                Unlock Date
              </label>
              <div className={styles.actionBar}>
                <input
                  id={`unlock-date-${entityId}`}
                  type="date"
                  aria-label="Unlock Date"
                  className={styles.dateInput}
                  value={lookup.entity.unlock_date ?? ""}
                  disabled={isBusy || isResolved}
                  onChange={(event) => {
                    const val = event.target.value;
                    if (val === "") {
                      void updateGateUnlockDate(entityId, null);
                    } else if (ISO_DATE_RE.test(val)) {
                      void updateGateUnlockDate(entityId, val);
                    }
                  }}
                />
                {lookup.entity.unlock_date !== null && (
                  <button
                    type="button"
                    className={styles.compactButton}
                    disabled={isBusy || isResolved}
                    onClick={() => {
                      void updateGateUnlockDate(entityId, null);
                    }}
                  >
                    Clear date
                  </button>
                )}
              </div>
              {lookup.entity.unlock_date !== null && (
                <span className={styles.helperNote}>
                  {formatUnlockDate(lookup.entity.unlock_date, today).text}
                </span>
              )}
            </div>
          </>
        )}

        {lookup.type === "bundle" && (
          <div className={styles.metaItem}>
            <label className={styles.metaLabel} htmlFor={`bundle-kind-${entityId}`}>
              Bundle Type
            </label>
            <select
              id={`bundle-kind-${entityId}`}
              aria-label="Bundle Type"
              className={styles.select}
              value={lookup.entity.kind}
              disabled={isBusy}
              onChange={(event) => {
                void updateBundleFields(entityId, {
                  kind: event.target.value as BundleKind,
                });
              }}
            >
              {BUNDLE_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {BUNDLE_KIND_LABELS[kind]}
                </option>
              ))}
            </select>
          </div>
        )}

        {lookup.type === "task" && (
          <>
            <InspectorTaskRepeatRow
              task={lookup.entity}
              derivedTask={derivedTask}
              isBusy={isBusy}
            />
            {(() => {
              const isActiveUnblockedRecurring =
                lookup.entity.recurrence !== null &&
                derivedTask?.is_blocked !== true &&
                (lookup.entity.status === "todo" || lookup.entity.status === "in_progress");
              return (
                <div className={`${styles.metaItem} ${styles.fullWidthMeta}`}>
                  <label className={styles.metaLabel} htmlFor={`scheduled-date-${entityId}`}>
                    Scheduled Date
                  </label>
                  <div className={styles.actionBar}>
                    <input
                      id={`scheduled-date-${entityId}`}
                      type="date"
                      aria-label="Scheduled Date"
                      className={styles.dateInput}
                      value={lookup.entity.scheduled_date ?? ""}
                      disabled={isBusy || isResolved}
                      onChange={(event) => {
                        const val = event.target.value;
                        if (val === "" && !isActiveUnblockedRecurring)
                          void applyScheduledDate(null);
                        else if (ISO_DATE_RE.test(val)) void applyScheduledDate(val);
                      }}
                    />
                    {(
                      [
                        { label: "Today", date: today, aria: undefined },
                        { label: "Tomorrow", date: addIsoDays(today, 1), aria: undefined },
                        { label: "+1w", date: addIsoDays(today, 7), aria: "Schedule +1w" },
                      ] as const
                    ).map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        className={styles.compactButton}
                        aria-label={preset.aria}
                        disabled={isBusy || isResolved}
                        onClick={() => void applyScheduledDate(preset.date)}
                      >
                        {preset.label}
                      </button>
                    ))}
                    {lookup.entity.scheduled_date !== null && (
                      <button
                        type="button"
                        className={styles.compactButton}
                        aria-label="Clear scheduled date"
                        disabled={isBusy || isResolved || isActiveUnblockedRecurring}
                        onClick={() => void applyScheduledDate(null)}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <span className={styles.helperNote}>
                    {lookup.entity.recurrence?.mode === "fixed_calendar"
                      ? "Shifts this cycle only. Doing it early? Use Mark done directly so it advances to the next cycle."
                      : "Planned visit or work date — can still be prepped or finished early."}
                  </span>
                  {isActiveUnblockedRecurring && lookup.entity.scheduled_date !== null && (
                    <span className={styles.helperNote}>
                      Active routines need a due date — Skip cycle or Pause instead.
                    </span>
                  )}
                </div>
              );
            })()}
          </>
        )}

        {checkInEntityType !== null && (
          <div className={styles.metaItem}>
            <span className={styles.metaLabel}>Check-In Date</span>
            <div className={styles.actionBar}>
              <span className={styles.metaValue}>
                {currentFollowUpDate !== null
                  ? formatCheckInDate(currentFollowUpDate, today, "waiting").text
                  : "None set"}
              </span>
              <button
                type="button"
                className={styles.iconButton}
                aria-label="Edit check-in date"
                disabled={isBusy || isResolved}
                onClick={() => setIsCheckInEditorOpen((prev) => !prev)}
              >
                <Calendar size={15} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </div>

      {lookup.type === "gate" && derivedGate?.is_delegated === true && (
        <p className={styles.helperNote}>
          Tracked by action(s) below — update follow-ups there unless setting a gate reminder.
        </p>
      )}

      {/* Bundle Notes calm free-text editor */}
      {lookup.type === "bundle" && currentBundleNotes !== null && (
        <div>
          {notesEditor !== null ? (
            <form
              className={styles.fieldForm}
              onSubmit={(event) => {
                void submitBundleNotesEdit(event);
              }}
            >
              {notesRemoteChanged && (
                <div className={styles.staleBanner} role="status">
                  <p className={styles.staleBannerText}>
                    Updated in another tab — Save replaces the newer text, or Discard &amp; Load
                    Latest.
                  </p>
                  <div className={styles.titleEditActions}>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      onClick={() =>
                        setNotesEditor({
                          baseline: currentBundleNotes,
                          draft: currentBundleNotes,
                        })
                      }
                    >
                      Discard &amp; Load Latest
                    </button>
                  </div>
                </div>
              )}
              <label className={styles.metaLabel} htmlFor={`bundle-notes-${entityId}`}>
                Notes
              </label>
              <textarea
                id={`bundle-notes-${entityId}`}
                aria-label="Bundle notes"
                className={styles.textarea}
                value={notesEditor.draft}
                onChange={(event) =>
                  setNotesEditor((prev) =>
                    prev !== null ? { ...prev, draft: event.target.value } : prev,
                  )
                }
              />
              <div className={styles.titleEditActions}>
                <button
                  type="submit"
                  className={styles.primaryButton}
                  disabled={isBusy || (!isNotesDirty && !notesRemoteChanged)}
                >
                  Save
                </button>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => setNotesEditor(null)}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <div className={styles.sectionHeader}>
              <div className={styles.metaItem}>
                <span className={styles.metaLabel}>Notes</span>
                <span className={styles.metaValue}>
                  {currentBundleNotes.trim() !== "" ? currentBundleNotes : "No notes yet."}
                </span>
              </div>
              <button
                type="button"
                className={styles.compactButton}
                onClick={() =>
                  setNotesEditor({
                    baseline: currentBundleNotes,
                    draft: currentBundleNotes,
                  })
                }
              >
                {currentBundleNotes.trim() !== "" ? "Edit notes" : "+ Add notes"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Contact multi-field details display & calm editor */}
      {lookup.type === "contact" &&
        (contactEditor !== null && currentContactDetails !== null ? (
          <form
            className={styles.fieldForm}
            onSubmit={(event) => {
              void submitContactDetailsEdit(event);
            }}
          >
            {contactRemoteChanged && (
              <div className={styles.staleBanner} role="status">
                <p className={styles.staleBannerText}>
                  Updated in another tab — Save replaces the newer text, or Discard &amp; Load
                  Latest.
                </p>
                <div className={styles.titleEditActions}>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() =>
                      setContactEditor({
                        baseline: currentContactDetails,
                        draft: { ...currentContactDetails },
                      })
                    }
                  >
                    Discard &amp; Load Latest
                  </button>
                </div>
              </div>
            )}
            <div className={styles.formField}>
              <label className={styles.metaLabel} htmlFor={`contact-role-${entityId}`}>
                Role / Trade
              </label>
              <input
                id={`contact-role-${entityId}`}
                type="text"
                className={styles.textInput}
                value={contactEditor.draft.role_or_trade}
                onChange={(event) =>
                  setContactEditor((prev) =>
                    prev !== null
                      ? {
                          ...prev,
                          draft: { ...prev.draft, role_or_trade: event.target.value },
                        }
                      : prev,
                  )
                }
              />
            </div>
            <div className={styles.formField}>
              <label className={styles.metaLabel} htmlFor={`contact-phone-${entityId}`}>
                Phone
              </label>
              <input
                id={`contact-phone-${entityId}`}
                type="tel"
                className={styles.textInput}
                value={contactEditor.draft.phone}
                onChange={(event) =>
                  setContactEditor((prev) =>
                    prev !== null
                      ? { ...prev, draft: { ...prev.draft, phone: event.target.value } }
                      : prev,
                  )
                }
              />
            </div>
            <div className={styles.formField}>
              <label className={styles.metaLabel} htmlFor={`contact-email-${entityId}`}>
                Email
              </label>
              <input
                id={`contact-email-${entityId}`}
                type="email"
                className={styles.textInput}
                value={contactEditor.draft.email}
                onChange={(event) =>
                  setContactEditor((prev) =>
                    prev !== null
                      ? { ...prev, draft: { ...prev.draft, email: event.target.value } }
                      : prev,
                  )
                }
              />
            </div>
            <div className={styles.formField}>
              <label className={styles.metaLabel} htmlFor={`contact-notes-${entityId}`}>
                Notes
              </label>
              <textarea
                id={`contact-notes-${entityId}`}
                className={styles.textarea}
                value={contactEditor.draft.notes}
                onChange={(event) =>
                  setContactEditor((prev) =>
                    prev !== null
                      ? { ...prev, draft: { ...prev.draft, notes: event.target.value } }
                      : prev,
                  )
                }
              />
            </div>
            <div className={styles.titleEditActions}>
              <button
                type="submit"
                className={styles.primaryButton}
                disabled={isBusy || (!isContactDirty && !contactRemoteChanged)}
              >
                Save
              </button>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => setContactEditor(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <div className={styles.metaGrid}>
            {(
              [
                ["Role / Trade", lookup.entity.role_or_trade],
                ["Phone", lookup.entity.phone],
                ["Email", lookup.entity.email],
                ["Notes", lookup.entity.notes],
              ] as const
            )
              .filter(([, val]) => val.trim() !== "")
              .map(([label, val]) => (
                <div key={label} className={styles.metaItem}>
                  <span className={styles.metaLabel}>{label}</span>
                  <span className={styles.metaValue}>{val}</span>
                </div>
              ))}
          </div>
        ))}

      {isCheckInEditorOpen && checkInEntityType !== null && !isResolved && (
        <div className={styles.dateEditor}>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={isBusy}
            onClick={() => {
              void applyCheckIn(addIsoDays(today, 2));
            }}
          >
            +2d
          </button>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={isBusy}
            onClick={() => {
              void applyCheckIn(addIsoDays(today, 7));
            }}
          >
            +1w
          </button>
          <input
            type="date"
            aria-label="Check-in date"
            className={styles.dateInput}
            value={currentFollowUpDate ?? ""}
            onChange={(event) => {
              const value = event.target.value;
              if (ISO_DATE_RE.test(value)) {
                void applyCheckIn(value);
              }
            }}
          />
          {currentFollowUpDate !== null && (
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={isBusy}
              onClick={() => {
                void applyCheckIn(null);
              }}
            >
              Clear
            </button>
          )}
        </div>
      )}
    </section>
  );
}

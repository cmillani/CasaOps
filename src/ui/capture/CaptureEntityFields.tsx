import { ChevronDown, ChevronRight, Repeat } from "lucide-react";
import type React from "react";
import { useMemo } from "react";
import {
  type CasaOpsGraph,
  type ExecutionType,
  formatRecurrenceSummary,
  type GateBallInCourt,
  getEntityTitle,
  type IsoDate,
  type Priority,
} from "../../domain";
import { addIsoDays } from "../../domain/temporal";
import { formatShortDate } from "../format/dates";
import {
  BALL_IN_COURT_LABELS,
  EXECUTION_TYPE_HINTS,
  EXECUTION_TYPE_LABELS,
  PRIORITY_LABELS,
} from "../format/labels";
import type { CaptureContext } from "../state/context";
import { CaptureRecurrenceSection } from "./CaptureRecurrenceSection";
import type { ActiveInlinePopover, ActiveLayer5Picker } from "./captureViewHelpers";
import styles from "./QuickCaptureDrawer.module.css";
import {
  addDaysToIsoDate,
  type CaptureDraft,
  countCollapsedMoreOptions,
  makeInheritedKey,
  setDraftBallInCourt,
  setDraftScheduledDate,
  setDraftUnlockDate,
  switchDraftFulfillsToPrerequisite,
} from "./quickCaptureLogic";

const PRIORITIES: readonly Priority[] = ["P0", "P1", "P2", "P3"];

const EXECUTION_TYPE_OPTIONS: readonly (ExecutionType | null)[] = [
  null,
  "diy",
  "outreach",
  "purchase",
  "vendor",
  "coordination",
  "discovery",
];

const AUTO_PRIORITY_LABEL = "Auto (matches blocked items, or P3)";

export interface CaptureEntityFieldsProps {
  readonly drawerId: string;
  readonly graph: CasaOpsGraph;
  readonly today: IsoDate;
  readonly isDesktop: boolean;
  readonly captureContext: CaptureContext;
  readonly draft: CaptureDraft;
  readonly setDraft: React.Dispatch<React.SetStateAction<CaptureDraft>>;
  readonly inlinePopover: ActiveInlinePopover;
  readonly setInlinePopover: React.Dispatch<React.SetStateAction<ActiveInlinePopover>>;
  readonly moreExpanded: boolean;
  readonly setMoreExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  readonly descriptionExpanded: boolean;
  readonly setDescriptionExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  readonly onOpenContactPicker: () => void;
  readonly onOpenPicker: (picker: ActiveLayer5Picker) => void;
  readonly onSetGuardrailNote: (note: string) => void;
}

export function CaptureEntityFields({
  drawerId,
  graph,
  today,
  isDesktop,
  captureContext,
  draft,
  setDraft,
  inlinePopover,
  setInlinePopover,
  moreExpanded,
  setMoreExpanded,
  descriptionExpanded,
  setDescriptionExpanded,
  onOpenContactPicker,
  onOpenPicker,
  onSetGuardrailNote,
}: CaptureEntityFieldsProps): React.JSX.Element {
  const descInputId = `${drawerId}-desc`;
  const roleInputId = `${drawerId}-role`;
  const phoneInputId = `${drawerId}-phone`;
  const emailInputId = `${drawerId}-email`;
  const unlockDateId = `${drawerId}-unlock-date`;
  const checkInDateId = `${drawerId}-checkin-date`;
  const scheduledDateId = `${drawerId}-scheduled-date`;

  const effectiveTaskTurn: "me" | "external" = draft.ballInCourt === "external" ? "external" : "me";
  const showMobileCollapsedToggle = !isDesktop && draft.entityType !== "contact";
  const showSecondarySection = isDesktop || moreExpanded;
  const collapsedCount = useMemo(() => countCollapsedMoreOptions(draft), [draft]);

  const showTaskCheckInInCore =
    draft.entityType === "task" && (isDesktop || effectiveTaskTurn === "external");
  const showGateCheckInInCore =
    draft.entityType === "gate" && (isDesktop || draft.unlockDate !== null);

  const showFulfillsGuardrail =
    draft.entityType === "task" &&
    draft.fulfillsDeliverableId !== null &&
    (draft.executionType === "discovery" || draft.executionType === "outreach") &&
    !draft.fulfillsGuardrailDismissed;

  const fulfillsDeliverableTitle =
    draft.fulfillsDeliverableId !== null
      ? (getEntityTitle(graph, draft.fulfillsDeliverableId) ?? "Deliverable")
      : null;

  const priorityChipLabel =
    draft.entityType === "gate"
      ? draft.priority === null
        ? AUTO_PRIORITY_LABEL
        : PRIORITY_LABELS[draft.priority].full
      : PRIORITY_LABELS[draft.priority ?? "P2"].full;

  const typeChipLabel = EXECUTION_TYPE_LABELS[draft.executionType ?? "tbd"];

  const contactCount = draft.contactIds.length + draft.pendingContacts.length;
  const spaceCount = draft.spaceIds.length;
  const bundleCount = draft.bundleIds.length;
  const blockedByCount = draft.blockedByIds.length;

  const renderCheckInControl = () => (
    <div className={styles.fieldGroup}>
      <div className={styles.dateControlRow}>
        <div className={styles.dateFieldInline}>
          <label htmlFor={checkInDateId} className={styles.label}>
            Check-In Date
          </label>
          <input
            id={checkInDateId}
            type="date"
            className={styles.dateInput}
            value={draft.followUpDate ?? ""}
            onChange={(event) =>
              setDraft((prev) => ({
                ...prev,
                followUpDate: event.target.value !== "" ? event.target.value : null,
              }))
            }
          />
        </div>
        <button
          type="button"
          className={styles.compactActionButton}
          onClick={() =>
            setDraft((prev) => ({
              ...prev,
              followUpDate: addDaysToIsoDate(today, 2),
            }))
          }
        >
          +2d
        </button>
        <button
          type="button"
          className={styles.compactActionButton}
          onClick={() =>
            setDraft((prev) => ({
              ...prev,
              followUpDate: addDaysToIsoDate(today, 7),
            }))
          }
        >
          +1w
        </button>
        {draft.followUpDate !== null ? (
          <button
            type="button"
            className={styles.compactActionButton}
            aria-label="Clear check-in date"
            onClick={() => setDraft((prev) => ({ ...prev, followUpDate: null }))}
          >
            Clear
          </button>
        ) : null}
      </div>
      <p className={styles.inlineHelper}>Reminder date to follow up</p>
    </div>
  );

  const renderPriorityPopover = () => {
    if (inlinePopover !== "priority") return null;
    return (
      <fieldset className={styles.inlinePickerPanel} aria-label="Choose priority">
        {draft.entityType === "gate" ? (
          <button
            type="button"
            className={`${styles.inlineOptionButton} ${
              draft.priority === null ? styles.inlineOptionActive : ""
            }`}
            onClick={() => {
              setDraft((prev) => ({ ...prev, priority: null }));
              setInlinePopover(null);
            }}
          >
            <span>{AUTO_PRIORITY_LABEL}</span>
          </button>
        ) : null}
        {PRIORITIES.map((priority) => {
          const isActive =
            draft.entityType === "gate"
              ? draft.priority === priority
              : (draft.priority ?? "P2") === priority;
          return (
            <button
              key={priority}
              type="button"
              className={`${styles.inlineOptionButton} ${
                isActive ? styles.inlineOptionActive : ""
              }`}
              onClick={() => {
                setDraft((prev) => ({ ...prev, priority }));
                setInlinePopover(null);
              }}
            >
              <span>{PRIORITY_LABELS[priority].full}</span>
            </button>
          );
        })}
      </fieldset>
    );
  };

  const renderTypePopover = () => {
    if (inlinePopover !== "type" || draft.entityType !== "task") return null;
    return (
      <fieldset className={styles.inlinePickerPanel} aria-label="Choose execution type">
        {EXECUTION_TYPE_OPTIONS.map((opt) => {
          const key = opt ?? "tbd";
          const isActive = draft.executionType === opt;
          return (
            <button
              key={key}
              type="button"
              className={`${styles.inlineOptionButton} ${
                isActive ? styles.inlineOptionActive : ""
              }`}
              onClick={() => {
                setDraft((prev) => ({
                  ...prev,
                  executionType: opt,
                  fulfillsGuardrailDismissed:
                    opt === "discovery" || opt === "outreach"
                      ? false
                      : prev.fulfillsGuardrailDismissed,
                }));
                setInlinePopover(null);
              }}
            >
              <span>{EXECUTION_TYPE_LABELS[key]}</span>
              <span className={styles.optionHint}>{EXECUTION_TYPE_HINTS[key]}</span>
            </button>
          );
        })}
      </fieldset>
    );
  };

  const renderScheduledPopover = () => {
    if (inlinePopover !== "scheduled" || draft.entityType !== "task") return null;
    const todayIso = today;
    const tomorrowIso = addIsoDays(today, 1);
    const plus3dIso = addIsoDays(today, 3);
    const plus1wIso = addIsoDays(today, 7);
    const presets: readonly { readonly label: string; readonly iso: string }[] = [
      { label: `Today (${formatShortDate(todayIso, today)})`, iso: todayIso },
      { label: `Tomorrow (${formatShortDate(tomorrowIso, today)})`, iso: tomorrowIso },
      { label: `+3d (${formatShortDate(plus3dIso, today)})`, iso: plus3dIso },
      { label: `+1w (${formatShortDate(plus1wIso, today)})`, iso: plus1wIso },
    ];
    return (
      <fieldset className={styles.inlinePickerPanel} aria-label="Choose scheduled date">
        <p className={styles.inlineHelper}>
          Planned visit, work, or drop-off date — can still be done early
        </p>
        <div className={styles.scheduledPresetRow}>
          {presets.map((preset) => (
            <button
              key={preset.iso}
              type="button"
              className={`${styles.compactActionButton} ${
                draft.scheduledDate === preset.iso ? styles.chipButtonActive : ""
              }`}
              onClick={() => {
                setDraft((prev) => setDraftScheduledDate(prev, preset.iso));
                setInlinePopover(null);
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <div className={styles.dateControlRow}>
          <div className={styles.dateFieldInline}>
            <label htmlFor={scheduledDateId} className={styles.label}>
              Pick scheduled date
            </label>
            <input
              id={scheduledDateId}
              type="date"
              className={styles.dateInput}
              value={draft.scheduledDate ?? ""}
              onChange={(event) => {
                const val = event.target.value !== "" ? event.target.value : null;
                setDraft((prev) => {
                  const inheritedKey =
                    val === null &&
                    captureContext.initialScheduledDate !== undefined &&
                    captureContext.initialScheduledDate !== null &&
                    prev.scheduledDate === captureContext.initialScheduledDate
                      ? makeInheritedKey("scheduledDate", captureContext.initialScheduledDate)
                      : null;
                  return setDraftScheduledDate(prev, val, inheritedKey);
                });
              }}
            />
          </div>
          {draft.scheduledDate !== null ? (
            <button
              type="button"
              className={styles.compactActionButton}
              aria-label="Clear scheduled date"
              onClick={() => {
                setDraft((prev) => {
                  const inheritedKey =
                    captureContext.initialScheduledDate !== undefined &&
                    captureContext.initialScheduledDate !== null &&
                    prev.scheduledDate === captureContext.initialScheduledDate
                      ? makeInheritedKey("scheduledDate", captureContext.initialScheduledDate)
                      : null;
                  return setDraftScheduledDate(prev, null, inheritedKey);
                });
                setInlinePopover(null);
              }}
            >
              Clear
            </button>
          ) : null}
          <button
            type="button"
            className={styles.compactActionButton}
            onClick={() => setInlinePopover(null)}
          >
            Done
          </button>
        </div>
      </fieldset>
    );
  };

  const isRepeatBlocked =
    draft.entityType === "task" &&
    (draft.fulfillsDeliverableId !== null ||
      draft.advancesGateId !== null ||
      draft.parentTaskId !== null);
  const fixtureCount = draft.fixtureIds.length;
  const canPickFixture = draft.entityType === "task" && draft.fulfillsDeliverableId === null;

  return (
    <>
      {/* Contact tab stacked fields */}
      {draft.entityType === "contact" ? (
        <div className={styles.contactStack}>
          <div className={styles.fieldGroup}>
            <label htmlFor={roleInputId} className={styles.label}>
              Role / Trade
            </label>
            <input
              id={roleInputId}
              type="text"
              className={styles.textInput}
              value={draft.roleOrTrade}
              onChange={(event) =>
                setDraft((prev) => ({ ...prev, roleOrTrade: event.target.value }))
              }
              placeholder="e.g., Glazier, Electrician"
            />
          </div>
          <div className={styles.fieldGroup}>
            <label htmlFor={phoneInputId} className={styles.label}>
              Phone
            </label>
            <input
              id={phoneInputId}
              type="tel"
              className={styles.textInput}
              value={draft.phone}
              onChange={(event) => setDraft((prev) => ({ ...prev, phone: event.target.value }))}
              placeholder="Optional"
            />
          </div>
          <div className={styles.fieldGroup}>
            <label htmlFor={emailInputId} className={styles.label}>
              Email
            </label>
            <input
              id={emailInputId}
              type="email"
              className={styles.textInput}
              value={draft.email}
              onChange={(event) => setDraft((prev) => ({ ...prev, email: event.target.value }))}
              placeholder="Optional"
            />
          </div>
          <div className={styles.fieldGroup}>
            <label htmlFor={descInputId} className={styles.label}>
              Notes
            </label>
            <textarea
              id={descInputId}
              rows={2}
              className={styles.textarea}
              value={draft.description}
              onChange={(event) =>
                setDraft((prev) => ({ ...prev, description: event.target.value }))
              }
              placeholder="Optional notes"
            />
          </div>
        </div>
      ) : null}

      {/* Task Core Controls */}
      {draft.entityType === "task" ? (
        <div className={styles.inlineSection}>
          <fieldset className={styles.turnRow} aria-label="Turn">
            {(["me", "external"] as const).map((turn) => (
              <button
                key={turn}
                type="button"
                aria-pressed={effectiveTaskTurn === turn}
                className={`${styles.chipButton} ${
                  effectiveTaskTurn === turn ? styles.chipButtonActive : ""
                }`}
                onClick={() => setDraft((prev) => setDraftBallInCourt(prev, turn))}
              >
                {BALL_IN_COURT_LABELS[turn]}
              </button>
            ))}
          </fieldset>

          <div className={styles.chipsRow}>
            <button
              type="button"
              className={styles.chipButton}
              aria-expanded={inlinePopover === "priority"}
              onClick={() => setInlinePopover((prev) => (prev === "priority" ? null : "priority"))}
            >
              Priority: {priorityChipLabel}
            </button>
            <button
              type="button"
              className={styles.chipButton}
              aria-expanded={inlinePopover === "type"}
              onClick={() => setInlinePopover((prev) => (prev === "type" ? null : "type"))}
            >
              Type: {typeChipLabel}
            </button>
            <button
              type="button"
              className={`${styles.chipButton} ${
                draft.scheduledDate !== null ? styles.chipButtonActive : ""
              }`}
              aria-expanded={inlinePopover === "scheduled"}
              onClick={() =>
                setInlinePopover((prev) => (prev === "scheduled" ? null : "scheduled"))
              }
            >
              {draft.scheduledDate !== null
                ? `Scheduled: ${formatShortDate(draft.scheduledDate, today)}`
                : "Scheduled"}
            </button>
            <button
              type="button"
              disabled={isRepeatBlocked}
              className={`${styles.chipButton} ${
                draft.recurrence !== null ? styles.chipButtonRoutine : ""
              }`}
              aria-expanded={inlinePopover === "repeat"}
              onClick={() => setInlinePopover((prev) => (prev === "repeat" ? null : "repeat"))}
            >
              <Repeat size={14} aria-hidden="true" />
              <span>
                {draft.recurrence !== null
                  ? `Repeat: ${formatRecurrenceSummary(draft.recurrence)}`
                  : "Repeat"}
              </span>
            </button>
            {canPickFixture ? (
              <button
                type="button"
                className={`${styles.chipButton} ${
                  fixtureCount > 0 ? styles.chipButtonActive : ""
                }`}
                onClick={() => onOpenPicker("fixture")}
              >
                Fixture{fixtureCount > 0 ? ` (${fixtureCount})` : ""}
              </button>
            ) : null}
            <button
              type="button"
              className={`${styles.chipButton} ${contactCount > 0 ? styles.chipButtonActive : ""}`}
              onClick={onOpenContactPicker}
            >
              Contact{contactCount > 0 ? ` (${contactCount})` : ""}
            </button>
          </div>

          {renderPriorityPopover()}
          {renderTypePopover()}
          {renderScheduledPopover()}

          <CaptureRecurrenceSection
            graph={graph}
            today={today}
            draft={draft}
            setDraft={setDraft}
            isRepeatPopoverOpen={inlinePopover === "repeat"}
            onCloseRepeatPopover={() => setInlinePopover(null)}
            isRepeatBlocked={isRepeatBlocked}
            hideOffPreset={
              captureContext.initialRecurrence !== undefined ||
              captureContext.sourceView === "focus_routines"
            }
          />

          {/* FULFILLS vs Prerequisite Modeling Guardrail (AC-5) */}
          {showFulfillsGuardrail && fulfillsDeliverableTitle !== null ? (
            <div className={styles.guardrailCard} role="status">
              <p className={styles.guardrailText}>
                {`Research and quoting usually finish before a deliverable starts — link this as a prerequisite for "${fulfillsDeliverableTitle}" so "${fulfillsDeliverableTitle}"'s blockers don't hold it back?`}
              </p>
              <div className={styles.guardrailActions}>
                <button
                  type="button"
                  className={styles.compactActionButton}
                  onClick={() => {
                    const switched = switchDraftFulfillsToPrerequisite(draft, graph);
                    setDraft(switched.draft);
                    if (switched.removedBlockedByTitle !== null) {
                      onSetGuardrailNote(
                        `Removed "${switched.removedBlockedByTitle}" from Blocked By to prevent a circular wait`,
                      );
                    }
                  }}
                >
                  Switch to Prerequisite
                </button>
                <button
                  type="button"
                  className={styles.compactActionButton}
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      fulfillsGuardrailDismissed: true,
                    }))
                  }
                >
                  Keep as delivery step
                </button>
              </div>
            </div>
          ) : null}

          {showTaskCheckInInCore ? renderCheckInControl() : null}
        </div>
      ) : null}

      {/* Deliverable Core Controls */}
      {draft.entityType === "deliverable" ? (
        <div className={styles.inlineSection}>
          <div className={styles.chipsRow}>
            <button
              type="button"
              className={styles.chipButton}
              aria-expanded={inlinePopover === "priority"}
              onClick={() => setInlinePopover((prev) => (prev === "priority" ? null : "priority"))}
            >
              Priority: {priorityChipLabel}
            </button>
            <button
              type="button"
              className={`${styles.chipButton} ${spaceCount > 0 ? styles.chipButtonActive : ""}`}
              onClick={() => onOpenPicker("space")}
            >
              Space{spaceCount > 0 ? ` (${spaceCount})` : ""}
            </button>
          </div>
          {renderPriorityPopover()}
        </div>
      ) : null}

      {/* Gate Core Controls */}
      {draft.entityType === "gate" ? (
        <div className={styles.inlineSection}>
          <div className={styles.fieldGroup}>
            <div className={styles.dateControlRow}>
              <div className={styles.dateFieldInline}>
                <label htmlFor={unlockDateId} className={styles.label}>
                  Unlock Date
                </label>
                <input
                  id={unlockDateId}
                  type="date"
                  className={styles.dateInput}
                  value={draft.unlockDate ?? ""}
                  onChange={(event) => {
                    const val = event.target.value !== "" ? event.target.value : null;
                    setDraft((prev) => setDraftUnlockDate(prev, val, captureContext));
                  }}
                />
              </div>
              {draft.unlockDate !== null ? (
                <button
                  type="button"
                  className={styles.compactActionButton}
                  aria-label="Clear unlock date"
                  onClick={() => setDraft((prev) => setDraftUnlockDate(prev, null, captureContext))}
                >
                  Clear
                </button>
              ) : null}
            </div>
            <p className={styles.inlineHelper}>
              Date when an external hold or availability window opens — blocks dependent work until
              unlocked
            </p>
          </div>

          <fieldset className={styles.turnRow} aria-label="Turn">
            {(["me", "external", "none"] as readonly GateBallInCourt[]).map((turn) => (
              <button
                key={turn}
                type="button"
                aria-pressed={draft.ballInCourt === turn}
                className={`${styles.chipButton} ${
                  draft.ballInCourt === turn ? styles.chipButtonActive : ""
                }`}
                onClick={() => setDraft((prev) => setDraftBallInCourt(prev, turn))}
              >
                {BALL_IN_COURT_LABELS[turn]}
              </button>
            ))}
          </fieldset>
          {draft.ballInCourt === "none" ? (
            <p className={styles.inlineHelper}>Waits for date or outside event (no active turn)</p>
          ) : null}

          <div className={styles.chipsRow}>
            <button
              type="button"
              className={`${styles.chipButton} ${contactCount > 0 ? styles.chipButtonActive : ""}`}
              onClick={onOpenContactPicker}
            >
              Contact{contactCount > 0 ? ` (${contactCount})` : ""}
            </button>
          </div>

          {showGateCheckInInCore ? renderCheckInControl() : null}
        </div>
      ) : null}

      {/* Mobile (< 768px) Progressive Disclosure Toggle */}
      {showMobileCollapsedToggle ? (
        <button
          type="button"
          className={styles.moreToggle}
          aria-expanded={moreExpanded}
          onClick={() => setMoreExpanded((prev) => !prev)}
        >
          <span>{collapsedCount > 0 ? `More options (${collapsedCount})` : "+ More options"}</span>
          {moreExpanded ? (
            <ChevronDown size={16} aria-hidden="true" />
          ) : (
            <ChevronRight size={16} aria-hidden="true" />
          )}
        </button>
      ) : null}

      {/* Secondary Chips & Description */}
      {draft.entityType !== "contact" && showSecondarySection ? (
        <div className={styles.inlineSection}>
          <div className={styles.chipsRow}>
            {draft.entityType === "task" ? (
              <button
                type="button"
                className={`${styles.chipButton} ${spaceCount > 0 ? styles.chipButtonActive : ""}`}
                onClick={() => onOpenPicker("space")}
              >
                Space{spaceCount > 0 ? ` (${spaceCount})` : ""}
              </button>
            ) : null}

            {draft.entityType === "task" || draft.entityType === "deliverable" ? (
              <button
                type="button"
                className={`${styles.chipButton} ${bundleCount > 0 ? styles.chipButtonActive : ""}`}
                onClick={() => onOpenPicker("bundle")}
              >
                Bundle{bundleCount > 0 ? ` (${bundleCount})` : ""}
              </button>
            ) : null}

            {draft.entityType === "gate" ? (
              <button
                type="button"
                className={styles.chipButton}
                aria-expanded={inlinePopover === "priority"}
                onClick={() =>
                  setInlinePopover((prev) => (prev === "priority" ? null : "priority"))
                }
              >
                Priority: {priorityChipLabel}
              </button>
            ) : null}

            <button
              type="button"
              className={`${styles.chipButton} ${
                blockedByCount > 0 ? styles.chipButtonActive : ""
              }`}
              onClick={() => onOpenPicker("blocked_by")}
            >
              Blocked By{blockedByCount > 0 ? ` (${blockedByCount})` : ""}
            </button>
          </div>

          {draft.entityType === "gate" ? renderPriorityPopover() : null}

          {((draft.entityType === "task" && !showTaskCheckInInCore) ||
            (draft.entityType === "gate" && !showGateCheckInInCore)) &&
            renderCheckInControl()}

          {isDesktop && !descriptionExpanded && draft.description === "" ? (
            <div>
              <button
                type="button"
                className={styles.compactActionButton}
                onClick={() => setDescriptionExpanded(true)}
              >
                + Description
              </button>
            </div>
          ) : (
            <div className={styles.fieldGroup}>
              <label htmlFor={descInputId} className={styles.label}>
                Description
              </label>
              <textarea
                id={descInputId}
                rows={2}
                className={styles.textarea}
                value={draft.description}
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, description: event.target.value }))
                }
                placeholder="Optional details or links"
              />
            </div>
          )}
        </div>
      ) : null}
    </>
  );
}

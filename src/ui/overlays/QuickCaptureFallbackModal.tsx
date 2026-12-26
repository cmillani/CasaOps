import { X } from "lucide-react";
import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import {
  type EntityId,
  type ExecutionType,
  type GateBallInCourt,
  getEntityTitle,
  type Priority,
} from "../../domain";
import { BALL_IN_COURT_LABELS, EXECUTION_TYPE_LABELS, PRIORITY_LABELS } from "../format/labels";
import { type CaptureContext, useCasaOpsApp } from "../state/context";
import styles from "./QuickCaptureFallbackModal.module.css";

type FallbackEntityType = "task" | "deliverable" | "gate";

const ENTITY_TABS: readonly {
  readonly id: FallbackEntityType;
  readonly label: string;
  readonly hint: string;
}[] = [
  { id: "task", label: "Task", hint: "A concrete action to do, buy, or ask" },
  {
    id: "deliverable",
    label: "Deliverable",
    hint: "A physical outcome or installation in the house",
  },
  { id: "gate", label: "Gate", hint: "An external blocker, approval, or future unlock date" },
];

const PRIORITIES: readonly Priority[] = ["P0", "P1", "P2", "P3"];
const EXECUTION_TYPES: readonly ExecutionType[] = [
  "diy",
  "outreach",
  "purchase",
  "vendor",
  "coordination",
  "discovery",
];

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function resolveInitialEntityType(ctx: CaptureContext): FallbackEntityType {
  if (ctx.initialEntityType === "deliverable" || ctx.initialEntityType === "gate") {
    return ctx.initialEntityType;
  }
  return "task";
}

function resolveInitialTurn(
  entityType: FallbackEntityType,
  defaultTurn?: GateBallInCourt,
): GateBallInCourt {
  if (entityType === "gate") {
    return defaultTurn ?? "me";
  }
  return defaultTurn === "external" ? "external" : "me";
}

export function QuickCaptureFallbackModal(): React.JSX.Element | null {
  const { captureContext, closeCapture, createFallbackEntity, graph, pendingDialog } =
    useCasaOpsApp();

  const [entityType, setEntityType] = useState<FallbackEntityType>("task");
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<Priority>("P2");
  const [executionType, setExecutionType] = useState<ExecutionType | "">("");
  const [ballInCourt, setBallInCourt] = useState<GateBallInCourt>("me");
  const [unlockDate, setUnlockDate] = useState("");
  const [fulfillsDeliverableId, setFulfillsDeliverableId] = useState<EntityId | null>(null);
  const [deliverableLinkMode, setDeliverableLinkMode] = useState<"fulfills" | "depends_on">(
    "fulfills",
  );
  const [parentTaskId, setParentTaskId] = useState<EntityId | null>(null);
  const [parentGateId, setParentGateId] = useState<EntityId | null>(null);
  const [advancesGateId, setAdvancesGateId] = useState<EntityId | null>(null);
  const [spaceId, setSpaceId] = useState<EntityId | null>(null);
  const [bundleId, setBundleId] = useState<EntityId | null>(null);
  const [contactId, setContactId] = useState<EntityId | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const modalRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const lastCaptureContextRef = useRef<CaptureContext | null>(null);

  const headingId = useId();
  const titleInputId = useId();
  const prioritySelectId = useId();
  const executionSelectId = useId();
  const turnSelectId = useId();
  const unlockDateInputId = useId();

  // Initialize form state ONLY when captureContext opens or changes reference,
  // preserving typed drafts across external graph updates.
  useEffect(() => {
    if (captureContext === null) {
      lastCaptureContextRef.current = null;
      return;
    }
    if (lastCaptureContextRef.current === captureContext) {
      return;
    }
    lastCaptureContextRef.current = captureContext;

    const initialType = resolveInitialEntityType(captureContext);
    setEntityType(initialType);
    setTitle("");
    setPriority("P2");
    setExecutionType("");
    setBallInCourt(resolveInitialTurn(initialType, captureContext.defaultBallInCourt));
    setUnlockDate("");
    setFulfillsDeliverableId(captureContext.fulfillsDeliverableId ?? null);
    setDeliverableLinkMode("fulfills");
    setParentTaskId(captureContext.parentTaskId ?? null);
    setParentGateId(captureContext.parentGateId ?? null);
    setAdvancesGateId(captureContext.advancesGateId ?? null);
    setSpaceId(captureContext.spaceId ?? null);
    setBundleId(captureContext.bundleId ?? null);
    setContactId(captureContext.contactId ?? null);
    setErrorMessage(null);
    setIsSubmitting(false);
  }, [captureContext]);

  const isOpen = captureContext !== null;

  // Focus management and restoration.
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    titleInputRef.current?.focus();

    return () => {
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (target?.isConnected) {
        target.focus();
      }
    };
  }, [isOpen]);

  // Escape closes capture modal unless a higher-layer confirmation dialog is open.
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      if (pendingDialog !== null) {
        return;
      }
      event.preventDefault();
      closeCapture();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, pendingDialog, closeCapture]);

  if (captureContext === null) {
    return null;
  }

  const activeTab = ENTITY_TABS.find((tab) => tab.id === entityType) ?? ENTITY_TABS[0];

  const handleTabSwitch = (nextType: FallbackEntityType) => {
    setEntityType(nextType);
    setErrorMessage(null);
    if (nextType === "task" && ballInCourt === "none") {
      setBallInCourt("me");
    }
  };

  const handleExecutionTypeChange = (nextValue: ExecutionType | "") => {
    setExecutionType(nextValue);
    if (nextValue !== "discovery" && nextValue !== "outreach") {
      setDeliverableLinkMode("fulfills");
    }
  };

  const handleUnlockDateChange = (nextDate: string) => {
    setUnlockDate(nextDate);
    if (entityType === "gate" && nextDate.trim() !== "") {
      setBallInCourt("none");
    }
  };

  const handleTrapTab = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") {
      return;
    }
    const modalEl = modalRef.current;
    if (modalEl === null) {
      return;
    }
    const focusables = Array.from(modalEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (first === undefined || last === undefined) {
      return;
    }
    if (event.shiftKey) {
      if (document.activeElement === first || !modalEl.contains(document.activeElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !modalEl.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  };

  const showDiscoveryOutreachAdvisory =
    entityType === "task" &&
    fulfillsDeliverableId !== null &&
    (executionType === "discovery" || executionType === "outreach");

  const useBlockedByDeliverable =
    showDiscoveryOutreachAdvisory && deliverableLinkMode === "depends_on";

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedTitle = title.trim();
    if (trimmedTitle === "") {
      setErrorMessage("Please enter a title before saving.");
      titleInputRef.current?.focus();
      return;
    }

    setErrorMessage(null);
    setIsSubmitting(true);
    try {
      const result = await createFallbackEntity({
        entityType,
        title: trimmedTitle,
        priority,
        executionType: entityType === "task" ? (executionType === "" ? null : executionType) : null,
        ballInCourt:
          entityType === "deliverable"
            ? undefined
            : entityType === "task" && ballInCourt === "none"
              ? "me"
              : ballInCourt,
        unlockDate: entityType === "gate" ? (unlockDate.trim() === "" ? null : unlockDate) : null,
        fulfillsDeliverableId:
          entityType === "task" ? (useBlockedByDeliverable ? null : fulfillsDeliverableId) : null,
        parentTaskId: entityType === "task" ? parentTaskId : null,
        spaceId: entityType !== "gate" ? spaceId : null,
        bundleId: entityType !== "gate" ? bundleId : null,
        ...(entityType === "task" && useBlockedByDeliverable && fulfillsDeliverableId !== null
          ? { dependsOnDeliverableId: fulfillsDeliverableId }
          : {}),
        ...(entityType === "gate" && parentGateId !== null ? { parentGateId } : {}),
        ...(entityType === "task" && advancesGateId !== null ? { advancesGateId } : {}),
        ...(entityType !== "deliverable" && contactId !== null ? { contactId } : {}),
      });

      if (result.ok) {
        setTitle("");
        setUnlockDate("");
        setErrorMessage(null);
        closeCapture();
      } else {
        setErrorMessage(result.message);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const fulfillsTitle =
    entityType === "task" && fulfillsDeliverableId !== null
      ? getEntityTitle(graph, fulfillsDeliverableId)
      : null;
  const parentTaskTitle =
    entityType === "task" && parentTaskId !== null ? getEntityTitle(graph, parentTaskId) : null;
  const parentGateTitle =
    entityType === "gate" && parentGateId !== null ? getEntityTitle(graph, parentGateId) : null;
  const advancesGateTitle =
    entityType === "task" && advancesGateId !== null ? getEntityTitle(graph, advancesGateId) : null;
  const spaceTitle =
    entityType !== "gate" && spaceId !== null ? getEntityTitle(graph, spaceId) : null;
  const bundleTitle =
    entityType !== "gate" && bundleId !== null ? getEntityTitle(graph, bundleId) : null;
  const contactTitle =
    entityType !== "deliverable" && contactId !== null ? getEntityTitle(graph, contactId) : null;

  const hasContextChips =
    fulfillsTitle !== null ||
    parentTaskTitle !== null ||
    parentGateTitle !== null ||
    advancesGateTitle !== null ||
    spaceTitle !== null ||
    bundleTitle !== null ||
    contactTitle !== null;

  const turnHint =
    ballInCourt === "me"
      ? "You can act now"
      : ballInCourt === "external"
        ? "Waiting on someone else"
        : "Waits for date, no active owner";

  return (
    <div className={styles.backdrop}>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Dismiss overlay"
        className={styles.backdropButton}
        onClick={closeCapture}
      />
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
        className={styles.modal}
        onKeyDown={handleTrapTab}
      >
        <div className={styles.header}>
          <h2 id={headingId} className={styles.title}>
            Quick Capture
          </h2>
          <button
            type="button"
            className={styles.closeButton}
            aria-label="Close capture modal"
            onClick={closeCapture}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div role="tablist" aria-label="Item type" className={styles.tabList}>
          {ENTITY_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={entityType === tab.id}
              className={`${styles.tab} ${entityType === tab.id ? styles.tabActive : ""}`}
              onClick={() => handleTabSwitch(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab !== undefined && <p className={styles.entityHint}>{activeTab.hint}</p>}

        {hasContextChips && (
          <section className={styles.contextChips} aria-label="Inherited links">
            {fulfillsTitle !== null && (
              <span className={styles.contextChip}>
                <span>
                  {useBlockedByDeliverable
                    ? `Blocks: ${fulfillsTitle}`
                    : `Delivers: ${fulfillsTitle}`}
                </span>
                <button
                  type="button"
                  className={styles.chipRemoveButton}
                  aria-label={`Remove Delivers ${fulfillsTitle}`}
                  onClick={() => {
                    setFulfillsDeliverableId(null);
                    setDeliverableLinkMode("fulfills");
                  }}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </span>
            )}
            {parentTaskTitle !== null && (
              <span className={styles.contextChip}>
                <span>Part of: {parentTaskTitle}</span>
                <button
                  type="button"
                  className={styles.chipRemoveButton}
                  aria-label={`Remove Part of ${parentTaskTitle}`}
                  onClick={() => setParentTaskId(null)}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </span>
            )}
            {parentGateTitle !== null && (
              <span className={styles.contextChip}>
                <span>Part of: {parentGateTitle}</span>
                <button
                  type="button"
                  className={styles.chipRemoveButton}
                  aria-label={`Remove Part of ${parentGateTitle}`}
                  onClick={() => setParentGateId(null)}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </span>
            )}
            {advancesGateTitle !== null && (
              <span className={styles.contextChip}>
                <span>Pushes: {advancesGateTitle}</span>
                <button
                  type="button"
                  className={styles.chipRemoveButton}
                  aria-label={`Remove Pushes ${advancesGateTitle}`}
                  onClick={() => setAdvancesGateId(null)}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </span>
            )}
            {spaceTitle !== null && (
              <span className={styles.contextChip}>
                <span>Space: {spaceTitle}</span>
                <button
                  type="button"
                  className={styles.chipRemoveButton}
                  aria-label={`Remove Space ${spaceTitle}`}
                  onClick={() => setSpaceId(null)}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </span>
            )}
            {bundleTitle !== null && (
              <span className={styles.contextChip}>
                <span>Bundle: {bundleTitle}</span>
                <button
                  type="button"
                  className={styles.chipRemoveButton}
                  aria-label={`Remove Bundle ${bundleTitle}`}
                  onClick={() => setBundleId(null)}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </span>
            )}
            {contactTitle !== null && (
              <span className={styles.contextChip}>
                <span>Contact: {contactTitle}</span>
                <button
                  type="button"
                  className={styles.chipRemoveButton}
                  aria-label={`Remove Contact ${contactTitle}`}
                  onClick={() => setContactId(null)}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </span>
            )}
          </section>
        )}

        <form
          className={styles.form}
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          <div className={styles.field}>
            <label htmlFor={titleInputId} className={styles.label}>
              Title
            </label>
            <input
              ref={titleInputRef}
              id={titleInputId}
              type="text"
              className={styles.input}
              placeholder={
                entityType === "task"
                  ? "e.g., Request quotes from electrician"
                  : entityType === "deliverable"
                    ? "e.g., New kitchen countertop"
                    : "e.g., HOA architectural approval"
              }
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>

          <div className={styles.field}>
            <label htmlFor={prioritySelectId} className={styles.label}>
              Priority
            </label>
            <select
              id={prioritySelectId}
              className={styles.select}
              value={priority}
              onChange={(event) => setPriority(event.target.value as Priority)}
            >
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABELS[p].full}
                </option>
              ))}
            </select>
            <p className={styles.fieldHint}>How urgent or high-impact this item is</p>
          </div>

          {entityType === "task" && (
            <>
              <div className={styles.field}>
                <label htmlFor={executionSelectId} className={styles.label}>
                  Execution Type
                </label>
                <select
                  id={executionSelectId}
                  className={styles.select}
                  value={executionType}
                  onChange={(event) =>
                    handleExecutionTypeChange(
                      event.target.value === "" ? "" : (event.target.value as ExecutionType),
                    )
                  }
                >
                  <option value="">{EXECUTION_TYPE_LABELS.tbd} — Not decided yet</option>
                  {EXECUTION_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {EXECUTION_TYPE_LABELS[type]}
                    </option>
                  ))}
                </select>
                <p className={styles.fieldHint}>
                  How this step gets done (leave TBD if not decided yet)
                </p>

                {showDiscoveryOutreachAdvisory && (
                  <div
                    role="note"
                    style={{
                      marginTop: "var(--space-2)",
                      padding: "var(--space-3)",
                      borderRadius: "var(--radius-md)",
                      border: "1px solid var(--color-status-nudge-border)",
                      background: "var(--color-status-nudge-bg)",
                      color: "var(--color-status-nudge-ink)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "var(--space-2)",
                      fontSize: "0.8125rem",
                    }}
                  >
                    <p style={{ margin: 0, lineHeight: 1.45 }}>
                      Research and quote outreach usually run before a deliverable rather than
                      completing it.
                    </p>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>
                      <button
                        type="button"
                        aria-pressed={deliverableLinkMode === "depends_on"}
                        className={
                          deliverableLinkMode === "depends_on"
                            ? styles.primaryButton
                            : styles.secondaryButton
                        }
                        onClick={() => setDeliverableLinkMode("depends_on")}
                      >
                        Link as Blocked By instead
                      </button>
                      <button
                        type="button"
                        aria-pressed={deliverableLinkMode === "fulfills"}
                        className={
                          deliverableLinkMode === "fulfills"
                            ? styles.primaryButton
                            : styles.secondaryButton
                        }
                        onClick={() => setDeliverableLinkMode("fulfills")}
                      >
                        Keep as delivery step
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className={styles.field}>
                <label htmlFor={turnSelectId} className={styles.label}>
                  Turn
                </label>
                <select
                  id={turnSelectId}
                  className={styles.select}
                  value={ballInCourt === "none" ? "me" : ballInCourt}
                  onChange={(event) => setBallInCourt(event.target.value as GateBallInCourt)}
                >
                  <option value="me">{BALL_IN_COURT_LABELS.me} — You can act now</option>
                  <option value="external">
                    {BALL_IN_COURT_LABELS.external} — Waiting on someone else
                  </option>
                </select>
                <p className={styles.fieldHint}>{turnHint}</p>
              </div>
            </>
          )}

          {entityType === "gate" && (
            <>
              <div className={styles.field}>
                <label htmlFor={unlockDateInputId} className={styles.label}>
                  Unlock Date (optional)
                </label>
                <input
                  id={unlockDateInputId}
                  type="date"
                  className={styles.input}
                  value={unlockDate}
                  onChange={(event) => handleUnlockDateChange(event.target.value)}
                />
                <p className={styles.fieldHint}>
                  Setting an unlock date automatically switches Turn to Passive / Date-Driven
                </p>
              </div>

              <div className={styles.field}>
                <label htmlFor={turnSelectId} className={styles.label}>
                  Turn
                </label>
                <select
                  id={turnSelectId}
                  className={styles.select}
                  value={ballInCourt}
                  onChange={(event) => setBallInCourt(event.target.value as GateBallInCourt)}
                >
                  <option value="me">{BALL_IN_COURT_LABELS.me} — You can act now</option>
                  <option value="external">
                    {BALL_IN_COURT_LABELS.external} — Waiting on someone else
                  </option>
                  <option value="none">
                    {BALL_IN_COURT_LABELS.none} — Waits for date, no active owner
                  </option>
                </select>
                <p className={styles.fieldHint}>{turnHint}</p>
              </div>
            </>
          )}

          {errorMessage !== null && (
            <p role="alert" className={styles.errorAlert}>
              {errorMessage}
            </p>
          )}

          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={isSubmitting}
              onClick={closeCapture}
            >
              Cancel
            </button>
            <button type="submit" className={styles.primaryButton} disabled={isSubmitting}>
              Create {activeTab?.label ?? "Item"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

import { X } from "lucide-react";
import type React from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { EntityId } from "../../domain";
import { resolveFixtureAddWorkState } from "../blueprint/fixtureAddWork";
import { type CaptureContext, useCasaOpsApp } from "../state/context";
import styles from "./QuickCaptureDrawer.module.css";

export interface FixtureAddWorkCaptureContentProps {
  readonly captureContext: CaptureContext;
  readonly fixtureId: EntityId;
}

const NEW_DELIVERABLE_VALUE = "__new__";

export function FixtureAddWorkCaptureContent({
  captureContext,
  fixtureId,
}: FixtureAddWorkCaptureContentProps): React.JSX.Element | null {
  const { graph, derived, closeCapture, addBlueprintWorkOnFixture } = useCasaOpsApp();
  const titleId = useId();
  const taskInputId = useId();
  const deliverableSelectId = useId();
  const customDeliverableInputId = useId();
  const taskInputRef = useRef<HTMLInputElement | null>(null);

  const workState = useMemo(
    () => resolveFixtureAddWorkState(graph, derived, fixtureId),
    [derived, fixtureId, graph],
  );

  const [taskTitle, setTaskTitle] = useState("");
  const [selectedDeliverableValue, setSelectedDeliverableValue] = useState<string>(() => {
    if (workState === null || workState.defaultMode === "new_deliverable") {
      return NEW_DELIVERABLE_VALUE;
    }
    return workState.defaultDeliverableId ?? NEW_DELIVERABLE_VALUE;
  });
  const [customDeliverableTitle, setCustomDeliverableTitle] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    taskInputRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeCapture();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [closeCapture]);

  if (workState === null) {
    return null;
  }

  const trimmedTask = taskTitle.trim();
  const isNewDeliverable = selectedDeliverableValue === NEW_DELIVERABLE_VALUE;
  const resolvedNewDeliverableTitle =
    customDeliverableTitle.trim().length > 0 ? customDeliverableTitle.trim() : trimmedTask;

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (trimmedTask.length === 0 || isSubmitting) {
      setErrorMessage("Enter a task title.");
      return;
    }
    setIsSubmitting(true);
    setErrorMessage(null);

    const res = await addBlueprintWorkOnFixture({
      fixture_id: fixtureId,
      task_title: trimmedTask,
      ...(isNewDeliverable
        ? { new_deliverable_title: resolvedNewDeliverableTitle }
        : { deliverable_id: selectedDeliverableValue }),
    });

    setIsSubmitting(false);
    if (!res.ok) {
      setErrorMessage(res.message);
      return;
    }
    captureContext.onSaved?.(res.taskId, "task");
    closeCapture();
  };

  return (
    <div className={styles.backdrop} role="presentation">
      <button
        type="button"
        className={styles.backdropScrim}
        aria-label="Close Add work dialog"
        onClick={closeCapture}
      />
      <div
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className={styles.handleBarWrap} aria-hidden="true">
          <span className={styles.handleBar} />
        </div>
        <div className={styles.header}>
          <div className={styles.headerLeft}>
            <h2 id={titleId} className={styles.title}>
              Add work on {workState.fixture.title}
            </h2>
          </div>
          <div className={styles.headerRight}>
            <button
              type="button"
              className={styles.closeButton}
              aria-label="Close"
              onClick={closeCapture}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        <form onSubmit={(event) => void handleSave(event)}>
          <div className={styles.fixtureWorkBody}>
            <div>
              <label htmlFor={taskInputId} className={styles.fixtureTrackedLabel}>
                Task title
              </label>
              <input
                ref={taskInputRef}
                id={taskInputId}
                type="text"
                className={styles.titleInput}
                placeholder="e.g., Fix door seal"
                value={taskTitle}
                onChange={(event) => {
                  setTaskTitle(event.target.value);
                  if (errorMessage !== null) setErrorMessage(null);
                }}
              />
            </div>

            <div className={styles.fixtureTrackedRow}>
              <label htmlFor={deliverableSelectId} className={styles.fixtureTrackedLabel}>
                Tracked under:
              </label>
              {workState.openDeliverables.length === 0 ? (
                <span data-testid="fixture-tracked-under-summary">
                  New deliverable &ldquo;{resolvedNewDeliverableTitle || "from task title"}&rdquo; ▾
                </span>
              ) : (
                <>
                  <select
                    id={deliverableSelectId}
                    className={styles.fixtureTrackedSelect}
                    aria-label="Tracked under deliverable"
                    value={selectedDeliverableValue}
                    onChange={(event) => setSelectedDeliverableValue(event.target.value)}
                  >
                    {workState.openDeliverables.map((deliv) => (
                      <option key={deliv.id} value={deliv.id}>
                        {deliv.title}
                      </option>
                    ))}
                    <option value={NEW_DELIVERABLE_VALUE}>+ New deliverable…</option>
                  </select>
                  {!isNewDeliverable && (
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      onClick={() => setSelectedDeliverableValue(NEW_DELIVERABLE_VALUE)}
                    >
                      + New deliverable
                    </button>
                  )}
                </>
              )}
            </div>

            {isNewDeliverable && workState.openDeliverables.length > 0 && (
              <div>
                <label htmlFor={customDeliverableInputId} className={styles.fixtureTrackedLabel}>
                  New deliverable title
                </label>
                <input
                  id={customDeliverableInputId}
                  type="text"
                  className={styles.titleInput}
                  placeholder={trimmedTask || "Defaults to task title"}
                  value={customDeliverableTitle}
                  onChange={(event) => setCustomDeliverableTitle(event.target.value)}
                />
              </div>
            )}

            <p className={styles.fixtureTrackedHint}>
              {isNewDeliverable
                ? `Creates a deliverable targeting ${workState.fixture.title} and links this task to it in one undoable step.`
                : `Links this task to the selected deliverable targeting ${workState.fixture.title}.`}
            </p>

            {errorMessage !== null && (
              <p className={styles.fixtureError} role="alert">
                {errorMessage}
              </p>
            )}
          </div>

          <div className={styles.fixtureFooter}>
            <button type="button" className={styles.secondaryButton} onClick={closeCapture}>
              Cancel
            </button>
            <button
              type="submit"
              className={styles.primaryButton}
              disabled={trimmedTask.length === 0 || isSubmitting}
            >
              Save
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

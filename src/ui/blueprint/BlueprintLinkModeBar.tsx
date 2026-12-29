import type React from "react";
import { useEffect, useId, useState } from "react";
import { type CasaOpsGraph, type EntityId, getEntityTitle, getOwnRecordValue } from "../../domain";
import styles from "./BlueprintLinkModeBar.module.css";

export interface BlueprintLinkModeBarProps {
  readonly graph: CasaOpsGraph;
  readonly pickedEntityId: EntityId;
  readonly pendingPrompt:
    | {
        readonly kind: "choose_fulfills";
        readonly fixtureId: EntityId;
        readonly candidateDeliverableIds: readonly EntityId[];
        readonly disclosure: string;
      }
    | {
        readonly kind: "prompt_create_or_room";
        readonly fixtureId: EntityId;
        readonly roomSpaceId: EntityId;
        readonly suggestedTitle: string;
      }
    | null;
  readonly inlineError: string | null;
  readonly onConfirmFulfills: (deliverableIds: readonly EntityId[]) => void;
  readonly onConfirmCreateAndLink: (deliverableTitle: string) => void;
  readonly onConfirmLinkToRoom: (spaceId: EntityId) => void;
  readonly onDismissPrompt: () => void;
  readonly onCancel: () => void;
}

export function BlueprintLinkModeBar({
  graph,
  pickedEntityId,
  pendingPrompt,
  inlineError,
  onConfirmFulfills,
  onConfirmCreateAndLink,
  onConfirmLinkToRoom,
  onDismissPrompt,
  onCancel,
}: BlueprintLinkModeBarProps): React.JSX.Element {
  const titleInputId = useId();
  const [selectedDeliverableIds, setSelectedDeliverableIds] = useState<readonly EntityId[]>([]);
  const [deliverableTitle, setDeliverableTitle] = useState("");

  useEffect(() => {
    if (pendingPrompt?.kind === "choose_fulfills") {
      // Spec §6.6: multi-select FULFILLS picker always starts with nothing selected
      setSelectedDeliverableIds([]);
    } else if (pendingPrompt?.kind === "prompt_create_or_room") {
      setDeliverableTitle(pendingPrompt.suggestedTitle);
    }
  }, [pendingPrompt]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      if (pendingPrompt !== null) {
        onDismissPrompt();
      } else {
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [pendingPrompt, onDismissPrompt, onCancel]);

  const pickedTitle = getEntityTitle(graph, pickedEntityId) ?? pickedEntityId;

  const toggleDeliverable = (id: EntityId) => {
    setSelectedDeliverableIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const renderPromptModal = () => {
    if (pendingPrompt === null) {
      return null;
    }

    if (pendingPrompt.kind === "choose_fulfills") {
      const fixtureTitle =
        getOwnRecordValue(graph.fixtures, pendingPrompt.fixtureId)?.title ?? "this component";

      return (
        <div className={styles.modalBackdrop} role="presentation">
          <div
            className={styles.modalCard}
            role="dialog"
            aria-modal="true"
            aria-labelledby="blueprint-choose-fulfills-title"
          >
            <h3 id="blueprint-choose-fulfills-title" className={styles.modalTitle}>
              Link to work on {fixtureTitle}
            </h3>
            <p className={styles.disclosure}>{pendingPrompt.disclosure}</p>
            <div className={styles.candidateList}>
              {pendingPrompt.candidateDeliverableIds.map((delId) => {
                const deliverable = getOwnRecordValue(graph.deliverables, delId);
                const label = deliverable?.title ?? delId;
                const checked = selectedDeliverableIds.includes(delId);
                return (
                  <label key={delId} className={styles.candidateOption}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleDeliverable(delId)}
                    />
                    <span className={styles.candidateLabel} title={label}>
                      {label}
                    </span>
                  </label>
                );
              })}
            </div>
            <div className={styles.modalActions}>
              <button type="button" className={styles.secondaryBtn} onClick={onDismissPrompt}>
                Cancel
              </button>
              <button
                type="button"
                className={styles.primaryBtn}
                disabled={selectedDeliverableIds.length === 0}
                onClick={() => onConfirmFulfills(selectedDeliverableIds)}
              >
                Link selected ({selectedDeliverableIds.length})
              </button>
            </div>
          </div>
        </div>
      );
    }

    const fixtureTitle =
      getOwnRecordValue(graph.fixtures, pendingPrompt.fixtureId)?.title ?? "component";
    const roomTitle = getOwnRecordValue(graph.spaces, pendingPrompt.roomSpaceId)?.title ?? "Room";
    const trimmedTitle = deliverableTitle.trim();

    return (
      <div className={styles.modalBackdrop} role="presentation">
        <div
          className={styles.modalCard}
          role="dialog"
          aria-modal="true"
          aria-labelledby="blueprint-create-or-room-title"
        >
          <h3 id="blueprint-create-or-room-title" className={styles.modalTitle}>
            Track as work on {fixtureTitle}?
          </h3>
          <p className={styles.disclosure}>
            {trimmedTitle || pendingPrompt.suggestedTitle} stays open until this task is done
          </p>
          <div className={styles.fieldGroup}>
            <label htmlFor={titleInputId} className={styles.fieldLabel}>
              Deliverable title
            </label>
            <input
              id={titleInputId}
              type="text"
              className={styles.textInput}
              value={deliverableTitle}
              onChange={(event) => setDeliverableTitle(event.target.value)}
            />
          </div>
          <div className={styles.modalActions}>
            <button type="button" className={styles.secondaryBtn} onClick={onDismissPrompt}>
              Cancel
            </button>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => onConfirmLinkToRoom(pendingPrompt.roomSpaceId)}
            >
              Link to {roomTitle} instead
            </button>
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={trimmedTitle.length === 0}
              onClick={() => onConfirmCreateAndLink(trimmedTitle)}
            >
              Create &amp; link
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <>
      <section className={styles.banner} aria-label="Link on map mode">
        <div className={styles.bannerRow}>
          <div className={styles.bannerCopy}>
            <span className={styles.bannerTitle} title={pickedTitle}>
              Linking: {pickedTitle}
            </span>
            <span className={styles.bannerHint}>Tap a room or component on the map to link</span>
          </div>
          <button type="button" className={styles.cancelBtn} onClick={onCancel}>
            Cancel
          </button>
        </div>
        {inlineError !== null && (
          <p className={styles.errorAlert} role="alert">
            {inlineError}
          </p>
        )}
      </section>
      {renderPromptModal()}
    </>
  );
}

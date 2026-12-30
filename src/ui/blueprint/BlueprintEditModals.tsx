import type React from "react";
import { useId } from "react";
import { createPortal } from "react-dom";
import {
  type CasaOpsGraph,
  type EntityId,
  getOwnRecordValue,
  type NormalizedPoint,
  type Region,
  type RoomBindingChoice,
  type Space,
} from "../../domain";
import styles from "./BlueprintEditOverlay.module.css";
import { BlueprintSpaceSearchList } from "./BlueprintSpacePickerModal";

export type PendingDrawFinish =
  | { readonly kind: "room"; readonly polygon: readonly NormalizedPoint[] }
  | {
      readonly kind: "component";
      readonly polygon: readonly NormalizedPoint[];
      readonly defaultSpaceId: EntityId | null;
    }
  | null;

export interface BlueprintEditModalsProps {
  readonly graph: CasaOpsGraph;
  readonly allSpaces: readonly Space[];
  readonly pendingDeleteRegion: Region | null;
  readonly pendingFinish: PendingDrawFinish;
  readonly drawnLabel: string;
  readonly spaceSearch: string;
  readonly selectedSpaceId: EntityId | null;
  readonly onChangeDrawnLabel: (value: string) => void;
  readonly onChangeSpaceSearch: (value: string) => void;
  readonly onSelectSpaceId: (spaceId: EntityId) => void;
  readonly onDismissDelete: () => void;
  readonly onConfirmDelete: (regionId: EntityId) => void;
  readonly onCancelPendingFinish: () => void;
  readonly onCommitDrawnRoom: (
    polygon: readonly NormalizedPoint[],
    label: string,
    choice: RoomBindingChoice,
  ) => void;
  readonly onCommitDrawnComponent: (
    polygon: readonly NormalizedPoint[],
    title: string,
    spaceId: EntityId,
  ) => void;
}

export function BlueprintEditModals({
  graph,
  allSpaces,
  pendingDeleteRegion,
  pendingFinish,
  drawnLabel,
  spaceSearch,
  selectedSpaceId,
  onChangeDrawnLabel,
  onChangeSpaceSearch,
  onSelectSpaceId,
  onDismissDelete,
  onConfirmDelete,
  onCancelPendingFinish,
  onCommitDrawnRoom,
  onCommitDrawnComponent,
}: BlueprintEditModalsProps): React.JSX.Element | null {
  const roomLabelInputId = useId();
  const compTitleInputId = useId();

  if (pendingDeleteRegion === null && pendingFinish === null) {
    return null;
  }

  const modals = (
    <>
      {pendingDeleteRegion !== null && (
        <div className={styles.pickerBackdrop} role="presentation">
          <div
            className={styles.pickerCard}
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-delete-region-title"
          >
            <h3 id="confirm-delete-region-title" className={styles.pickerTitle}>
              Delete region &ldquo;{pendingDeleteRegion.label}&rdquo;?
            </h3>
            <p className={styles.confirmBody}>
              This removes the shape from the floor plan. The linked{" "}
              {pendingDeleteRegion.kind === "room" ? "Space" : "Fixture"} and all its tasks and
              deliverables are kept.
            </p>
            <div className={styles.pickerActions}>
              <button type="button" className={styles.secondaryBtn} onClick={onDismissDelete}>
                Cancel
              </button>
              <button
                type="button"
                className={styles.dangerBtn}
                onClick={() => onConfirmDelete(pendingDeleteRegion.id)}
              >
                Confirm delete
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingFinish !== null && pendingFinish.kind === "room" && (
        <div className={styles.pickerBackdrop} role="presentation">
          <div
            className={styles.pickerCard}
            role="dialog"
            aria-modal="true"
            aria-labelledby="draw-room-chooser-title"
          >
            <h3 id="draw-room-chooser-title" className={styles.pickerTitle}>
              Name &amp; bind room
            </h3>

            <div className={styles.fieldGroup}>
              <label htmlFor={roomLabelInputId} className={styles.fieldLabel}>
                Room label
              </label>
              <input
                id={roomLabelInputId}
                type="text"
                className={styles.textInput}
                placeholder="e.g., Kitchen"
                value={drawnLabel}
                onChange={(event) => onChangeDrawnLabel(event.target.value)}
              />
            </div>

            <BlueprintSpaceSearchList
              spaces={allSpaces}
              targetLabel={drawnLabel}
              query={spaceSearch}
              onQueryChange={onChangeSpaceSearch}
              placeholder="Search existing spaces..."
              searchAriaLabel="Search existing spaces"
              onSelectSpace={(space) => {
                const label = drawnLabel.trim() || space.title;
                onCommitDrawnRoom(pendingFinish.polygon, label, {
                  mode: "bind_existing",
                  space_id: space.id,
                });
              }}
            />

            <div className={styles.dividerBlock}>
              <div className={styles.pickerActions}>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={onCancelPendingFinish}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  disabled={drawnLabel.trim().length === 0}
                  onClick={() =>
                    onCommitDrawnRoom(pendingFinish.polygon, drawnLabel.trim(), {
                      mode: "unbound",
                    })
                  }
                >
                  Leave unbound
                </button>
                <button
                  type="button"
                  className={styles.primaryBtn}
                  disabled={drawnLabel.trim().length === 0}
                  onClick={() => {
                    const label = drawnLabel.trim();
                    onCommitDrawnRoom(pendingFinish.polygon, label, {
                      mode: "create_space",
                      title: label,
                    });
                  }}
                >
                  Create Space
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {pendingFinish !== null && pendingFinish.kind === "component" && (
        <div className={styles.pickerBackdrop} role="presentation">
          <div
            className={styles.pickerCard}
            role="dialog"
            aria-modal="true"
            aria-labelledby="draw-comp-chooser-title"
          >
            <h3 id="draw-comp-chooser-title" className={styles.pickerTitle}>
              New component
            </h3>

            <div className={styles.fieldGroup}>
              <label htmlFor={compTitleInputId} className={styles.fieldLabel}>
                Component title
              </label>
              <input
                id={compTitleInputId}
                type="text"
                className={styles.textInput}
                placeholder="e.g., Island Sink"
                value={drawnLabel}
                onChange={(event) => onChangeDrawnLabel(event.target.value)}
              />
            </div>

            <div className={styles.dividerBlock}>
              <span className={styles.fieldLabel}>
                {selectedSpaceId !== null
                  ? `Room: ${getOwnRecordValue(graph.spaces, selectedSpaceId)?.title ?? selectedSpaceId}`
                  : "Pick a room for this component"}
              </span>
              <BlueprintSpaceSearchList
                spaces={allSpaces}
                targetLabel={drawnLabel}
                query={spaceSearch}
                onQueryChange={onChangeSpaceSearch}
                selectedSpaceId={selectedSpaceId}
                onSelectSpace={(space) => onSelectSpaceId(space.id)}
              />
            </div>

            <div className={styles.pickerActions}>
              <button type="button" className={styles.secondaryBtn} onClick={onCancelPendingFinish}>
                Cancel
              </button>
              <button
                type="button"
                className={styles.primaryBtn}
                disabled={drawnLabel.trim().length === 0 || selectedSpaceId === null}
                onClick={() => {
                  if (selectedSpaceId === null) return;
                  onCommitDrawnComponent(pendingFinish.polygon, drawnLabel.trim(), selectedSpaceId);
                }}
              >
                Create component
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );

  return typeof document !== "undefined" ? createPortal(modals, document.body) : modals;
}

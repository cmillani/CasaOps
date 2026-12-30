import type React from "react";
import { useEffect, useId, useMemo, useState } from "react";
import {
  type CasaOpsGraph,
  type EntityId,
  type FloorPlan,
  getEntityTitle,
  getOwnRecordValue,
} from "../../domain";
import styles from "./BlueprintMapView.module.css";
import {
  type ExistingLinkPickerState,
  type FloorDialogState,
  getExistingLinkCandidates,
} from "./blueprintMapHelpers";

export interface BlueprintFloorDialogsProps {
  readonly graph: CasaOpsGraph;
  readonly sortedFloors: readonly FloorPlan[];
  readonly floorDialog: FloorDialogState;
  readonly existingLinkPicker: ExistingLinkPickerState;
  readonly onChangeFloorDialog: (next: FloorDialogState) => void;
  readonly onCloseExistingLinkPicker: () => void;
  readonly onRenameFloor: (floorId: EntityId, label: string) => Promise<boolean>;
  readonly onReorderFloors: (orderedIds: readonly EntityId[]) => Promise<boolean>;
  readonly onDeleteFloor: (floorId: EntityId) => Promise<boolean>;
  readonly onNavigateAfterDelete: (nextFloorId: EntityId) => void;
  readonly onAddInSpaceEdge: (entityId: EntityId, spaceId: EntityId) => Promise<boolean>;
  readonly onAddTargetsEdge: (deliverableId: EntityId, fixtureId: EntityId) => Promise<boolean>;
}

export function BlueprintFloorDialogs({
  graph,
  sortedFloors,
  floorDialog,
  existingLinkPicker,
  onChangeFloorDialog,
  onCloseExistingLinkPicker,
  onRenameFloor,
  onReorderFloors,
  onDeleteFloor,
  onNavigateAfterDelete,
  onAddInSpaceEdge,
  onAddTargetsEdge,
}: BlueprintFloorDialogsProps): React.JSX.Element {
  const renameInputId = useId();
  const pickerSearchId = useId();
  const [renameDraft, setRenameDraft] = useState<string>("");
  const [existingPickerSearch, setExistingPickerSearch] = useState<string>("");

  const renameTargetId = floorDialog?.kind === "rename" ? floorDialog.floor.id : null;
  const renameTargetLabel = floorDialog?.kind === "rename" ? floorDialog.floor.label : null;
  useEffect(() => {
    if (renameTargetId !== null && renameTargetLabel !== null) {
      setRenameDraft(renameTargetLabel);
    }
  }, [renameTargetId, renameTargetLabel]);

  useEffect(() => {
    if (existingLinkPicker !== null) {
      setExistingPickerSearch("");
    }
  }, [existingLinkPicker]);

  useEffect(() => {
    if (floorDialog === null && existingLinkPicker === null) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      if (existingLinkPicker !== null) {
        onCloseExistingLinkPicker();
      } else if (floorDialog !== null) {
        onChangeFloorDialog(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [existingLinkPicker, floorDialog, onChangeFloorDialog, onCloseExistingLinkPicker]);

  const existingLinkCandidates = useMemo(
    () => getExistingLinkCandidates(graph, existingLinkPicker, existingPickerSearch),
    [existingLinkPicker, existingPickerSearch, graph],
  );

  return (
    <>
      {floorDialog?.kind === "rename" && (
        <div className={styles.modalBackdrop} role="presentation">
          <form
            className={styles.modalCard}
            role="dialog"
            aria-modal="true"
            aria-label="Rename floor"
            onSubmit={(event) => {
              event.preventDefault();
              if (renameDraft.trim().length === 0) return;
              void onRenameFloor(floorDialog.floor.id, renameDraft).then((okRes) => {
                if (okRes) onChangeFloorDialog(null);
              });
            }}
          >
            <h3 className={styles.modalTitle}>Rename floor</h3>
            <label htmlFor={renameInputId} className={styles.modalText}>
              Floor name
            </label>
            <input
              id={renameInputId}
              type="text"
              className={styles.textInput}
              // biome-ignore lint/a11y/noAutofocus: Modal dialog places initial keyboard focus on its primary input.
              autoFocus
              value={renameDraft}
              onChange={(event) => setRenameDraft(event.target.value)}
            />
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondaryAction}
                onClick={() => onChangeFloorDialog(null)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className={styles.primaryAction}
                disabled={renameDraft.trim().length === 0}
              >
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {floorDialog?.kind === "reorder" && (
        <div className={styles.modalBackdrop} role="presentation">
          <div
            className={styles.modalCard}
            role="dialog"
            aria-modal="true"
            aria-label="Reorder floors"
          >
            <h3 className={styles.modalTitle}>Reorder floors</h3>
            <ul className={styles.reorderList}>
              {floorDialog.orderedIds.map((floorId, idx) => {
                const floor = sortedFloors.find((f) => f.id === floorId);
                return (
                  <li key={floorId} className={styles.reorderRow}>
                    <span className={styles.reorderLabel}>{floor?.label ?? floorId}</span>
                    <div className={styles.reorderButtons}>
                      <button
                        type="button"
                        className={styles.secondaryAction}
                        disabled={idx === 0}
                        aria-label={`Move ${floor?.label ?? floorId} up`}
                        onClick={() => {
                          const next = [...floorDialog.orderedIds];
                          const prevId = next[idx - 1];
                          const currId = next[idx];
                          if (prevId !== undefined && currId !== undefined) {
                            next[idx - 1] = currId;
                            next[idx] = prevId;
                            onChangeFloorDialog({ kind: "reorder", orderedIds: next });
                          }
                        }}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className={styles.secondaryAction}
                        disabled={idx === floorDialog.orderedIds.length - 1}
                        aria-label={`Move ${floor?.label ?? floorId} down`}
                        onClick={() => {
                          const next = [...floorDialog.orderedIds];
                          const nextId = next[idx + 1];
                          const currId = next[idx];
                          if (nextId !== undefined && currId !== undefined) {
                            next[idx + 1] = currId;
                            next[idx] = nextId;
                            onChangeFloorDialog({ kind: "reorder", orderedIds: next });
                          }
                        }}
                      >
                        ↓
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondaryAction}
                onClick={() => onChangeFloorDialog(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.primaryAction}
                onClick={() => {
                  void onReorderFloors(floorDialog.orderedIds).then((okRes) => {
                    if (okRes) onChangeFloorDialog(null);
                  });
                }}
              >
                Save order
              </button>
            </div>
          </div>
        </div>
      )}

      {floorDialog?.kind === "delete" && (
        <div className={styles.modalBackdrop} role="presentation">
          <div
            className={styles.modalCard}
            role="dialog"
            aria-modal="true"
            aria-label="Delete floor"
          >
            <h3 className={styles.modalTitle}>Delete "{floorDialog.floor.label}"?</h3>
            <p className={styles.modalText}>
              Regions and the floor plan image on this floor will be removed. Bound Spaces and
              Fixtures are kept.
            </p>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondaryAction}
                onClick={() => onChangeFloorDialog(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.dangerAction}
                onClick={() => {
                  const deletingId = floorDialog.floor.id;
                  void onDeleteFloor(deletingId).then((okRes) => {
                    if (okRes) {
                      onChangeFloorDialog(null);
                      const remaining = sortedFloors.filter((f) => f.id !== deletingId);
                      if (remaining[0] !== undefined) {
                        onNavigateAfterDelete(remaining[0].id);
                      }
                    }
                  });
                }}
              >
                Delete floor
              </button>
            </div>
          </div>
        </div>
      )}

      {existingLinkPicker !== null && (
        <div className={styles.pickerBackdrop} role="presentation">
          <div
            className={styles.modalCard}
            role="dialog"
            aria-modal="true"
            aria-label={
              existingLinkPicker.kind === "room"
                ? "Link existing item to room"
                : "Link existing deliverable to fixture"
            }
          >
            <h3 className={styles.modalTitle}>
              {existingLinkPicker.kind === "room"
                ? `Link existing item to ${getEntityTitle(graph, existingLinkPicker.spaceId) ?? "room"}`
                : `Link deliverable to ${getOwnRecordValue(graph.fixtures, existingLinkPicker.fixtureId)?.title ?? "fixture"}`}
            </h3>
            <input
              id={pickerSearchId}
              type="search"
              className={styles.textInput}
              // biome-ignore lint/a11y/noAutofocus: Modal dialog places initial keyboard focus on its search input.
              autoFocus
              placeholder="Filter items…"
              aria-label="Filter items to link"
              value={existingPickerSearch}
              onChange={(event) => setExistingPickerSearch(event.target.value)}
            />
            {existingLinkCandidates.length === 0 ? (
              <p className={styles.modalText}>No unlinked open items match.</p>
            ) : (
              <ul className={styles.pickerList}>
                {existingLinkCandidates.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={styles.pickerOptionButton}
                      onClick={() => {
                        if (existingLinkPicker.kind === "room") {
                          void onAddInSpaceEdge(item.id, existingLinkPicker.spaceId).then(
                            (okRes) => {
                              if (okRes) onCloseExistingLinkPicker();
                            },
                          );
                        } else {
                          void onAddTargetsEdge(item.id, existingLinkPicker.fixtureId).then(
                            (okRes) => {
                              if (okRes) onCloseExistingLinkPicker();
                            },
                          );
                        }
                      }}
                    >
                      <span className={styles.pickerOptionLabel}>{item.title}</span>
                      <span className={styles.pickerOptionKind}>{item.kindLabel}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondaryAction}
                onClick={onCloseExistingLinkPicker}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

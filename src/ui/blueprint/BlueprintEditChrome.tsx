import type React from "react";
import { useId } from "react";
import { createPortal } from "react-dom";
import type { CasaOpsGraph, EntityId, Fixture, Region, RegionKind } from "../../domain";
import styles from "./BlueprintEditOverlay.module.css";
import { BlueprintEditVertexBar } from "./BlueprintEditVertexBar";

export type DrawShapeMode = "polygon" | "rectangle";

export interface BlueprintEditChromeProps {
  readonly graph: CasaOpsGraph;
  readonly allFixtures: readonly Fixture[];
  readonly toolbarMountEl?: HTMLDivElement | null;
  readonly drawMode: RegionKind | null;
  readonly drawShape: DrawShapeMode;
  readonly snapEnabled: boolean;
  readonly draftVertexCount: number;
  readonly hasRectStartCorner: boolean;
  readonly inlineError: string | null;
  readonly canUndo: boolean;
  readonly selectedRegion: Region | undefined;
  readonly selectedVertexIndex: number | null;
  readonly canRemoveSelectedVertex: boolean;
  readonly metaLabel: string;
  readonly onChangeMetaLabel: (value: string) => void;
  readonly onStartDraw: (kind: RegionKind) => void;
  readonly onChangeDrawShape: (shape: DrawShapeMode) => void;
  readonly onToggleSnap: () => void;
  readonly onUndo?: () => void;
  readonly onUndoDraftPoint: () => void;
  readonly onFinishDrawing: () => void;
  readonly onCancelDrawing: () => void;
  readonly onNudgeSelectedVertex: (dxPx: number, dyPx: number) => void;
  readonly onRemoveSelectedVertex: () => void;
  readonly onClearSelectedVertex: () => void;
  readonly onUpdateRegionMeta: (
    regionId: EntityId,
    patch: {
      readonly label?: string;
      readonly kind?: RegionKind;
      readonly bound_entity_id?: EntityId | null;
    },
  ) => void;
  readonly onRequestDeleteRegion: (region: Region) => void;
}

export function BlueprintEditChrome({
  graph,
  allFixtures,
  toolbarMountEl,
  drawMode,
  drawShape,
  snapEnabled,
  draftVertexCount,
  hasRectStartCorner,
  inlineError,
  canUndo,
  selectedRegion,
  selectedVertexIndex,
  canRemoveSelectedVertex,
  metaLabel,
  onChangeMetaLabel,
  onStartDraw,
  onChangeDrawShape,
  onToggleSnap,
  onUndo,
  onUndoDraftPoint,
  onFinishDrawing,
  onCancelDrawing,
  onNudgeSelectedVertex,
  onRemoveSelectedVertex,
  onClearSelectedVertex,
  onUpdateRegionMeta,
  onRequestDeleteRegion,
}: BlueprintEditChromeProps): React.JSX.Element {
  const editLabelId = useId();
  const editKindId = useId();
  const editBindId = useId();

  const shapeSwitch = (
    <fieldset className={styles.shapeSwitch} aria-label="Draw shape">
      <button
        type="button"
        aria-pressed={drawShape === "polygon"}
        className={`${styles.shapeBtn} ${drawShape === "polygon" ? styles.shapeBtnActive : ""}`}
        onClick={() => onChangeDrawShape("polygon")}
      >
        Polygon
      </button>
      <button
        type="button"
        aria-pressed={drawShape === "rectangle"}
        className={`${styles.shapeBtn} ${drawShape === "rectangle" ? styles.shapeBtnActive : ""}`}
        onClick={() => onChangeDrawShape("rectangle")}
      >
        Rectangle
      </button>
    </fieldset>
  );

  const snapButton = (
    <button
      type="button"
      aria-pressed={snapEnabled}
      className={`${styles.toggleBtn} ${snapEnabled ? styles.snapBtnActive : ""}`}
      onClick={onToggleSnap}
    >
      {snapEnabled ? "Snap: On" : "Snap: Off"}
    </button>
  );

  const topChromeNode = (
    <div className={styles.topChrome}>
      <div className={styles.toolbar} role="toolbar" aria-label="Edit regions tools">
        {drawMode === null ? (
          <>
            <div className={styles.toolbarRow}>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => onStartDraw("room")}
              >
                Draw room
              </button>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => onStartDraw("component")}
              >
                Draw component
              </button>
              {onUndo !== undefined && (
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  disabled={!canUndo}
                  onClick={onUndo}
                >
                  Undo
                </button>
              )}
            </div>
            <div className={styles.toolbarRow}>
              {shapeSwitch}
              {snapButton}
            </div>
            <span className={`${styles.hintText} ${styles.idleHintText}`}>
              Select a region to drag corners, slide walls, or tap a midpoint to add a point.
            </span>
          </>
        ) : (
          <>
            {shapeSwitch}
            {snapButton}
            {drawShape === "rectangle" ? (
              <span className={styles.hintText}>
                Drawing {drawMode} rectangle:{" "}
                {hasRectStartCorner
                  ? "tap opposite corner to finish"
                  : "drag diagonally or tap two opposite corners"}
              </span>
            ) : (
              <>
                <span className={styles.hintText}>
                  Drawing {drawMode}: {draftVertexCount} point
                  {draftVertexCount === 1 ? "" : "s"} (tap first point or press Enter to finish)
                </span>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  disabled={draftVertexCount === 0}
                  onClick={onUndoDraftPoint}
                >
                  Undo point
                </button>
                <button type="button" className={styles.primaryBtn} onClick={onFinishDrawing}>
                  Finish
                </button>
              </>
            )}
            <button type="button" className={styles.secondaryBtn} onClick={onCancelDrawing}>
              Cancel
            </button>
          </>
        )}
      </div>

      {inlineError !== null && (
        <p className={styles.errorAlert} role="alert">
          {inlineError}
        </p>
      )}
    </div>
  );

  return (
    <>
      {toolbarMountEl !== undefined && toolbarMountEl !== null
        ? createPortal(topChromeNode, toolbarMountEl)
        : null}
      <div className={styles.chromeLayer}>
        {toolbarMountEl === undefined || toolbarMountEl === null ? topChromeNode : <div />}

        {selectedRegion !== undefined && drawMode === null && (
          <div>
            {selectedVertexIndex !== null && (
              <BlueprintEditVertexBar
                vertexIndex={selectedVertexIndex}
                vertexCount={selectedRegion.polygon.length}
                canRemove={canRemoveSelectedVertex}
                onNudge={onNudgeSelectedVertex}
                onRemoveVertex={onRemoveSelectedVertex}
                onDone={onClearSelectedVertex}
              />
            )}

            <section className={styles.inspectorBar} aria-label="Selected region properties">
              <div className={styles.fieldGroup}>
                <label htmlFor={editLabelId} className={styles.fieldLabel}>
                  Region label
                </label>
                <input
                  id={editLabelId}
                  type="text"
                  className={styles.textInput}
                  value={metaLabel}
                  onChange={(event) => onChangeMetaLabel(event.target.value)}
                />
              </div>
              <button
                type="button"
                className={styles.secondaryBtn}
                disabled={metaLabel.trim().length === 0}
                onClick={() => onUpdateRegionMeta(selectedRegion.id, { label: metaLabel.trim() })}
              >
                Save label
              </button>

              <div className={styles.fieldGroup}>
                <label htmlFor={editKindId} className={styles.fieldLabel}>
                  Region type
                </label>
                <select
                  id={editKindId}
                  className={styles.selectInput}
                  value={selectedRegion.kind}
                  onChange={(event) => {
                    const nextKind = event.target.value as RegionKind;
                    onUpdateRegionMeta(selectedRegion.id, {
                      kind: nextKind,
                      bound_entity_id: null,
                    });
                  }}
                >
                  <option value="room">Room</option>
                  <option value="component">Component</option>
                </select>
              </div>

              <div className={styles.fieldGroup}>
                <label htmlFor={editBindId} className={styles.fieldLabel}>
                  {selectedRegion.kind === "room" ? "Bound Space" : "Bound Fixture"}
                </label>
                <select
                  id={editBindId}
                  className={styles.selectInput}
                  value={selectedRegion.bound_entity_id ?? ""}
                  onChange={(event) => {
                    const val = event.target.value;
                    onUpdateRegionMeta(selectedRegion.id, {
                      bound_entity_id: val === "" ? null : val,
                    });
                  }}
                >
                  <option value="">Unbound</option>
                  {selectedRegion.kind === "room"
                    ? Object.values(graph.spaces).map((space) => (
                        <option key={space.id} value={space.id}>
                          {space.title}
                        </option>
                      ))
                    : allFixtures.map((fixture) => (
                        <option key={fixture.id} value={fixture.id}>
                          {fixture.title}
                        </option>
                      ))}
                </select>
              </div>

              <button
                type="button"
                className={styles.dangerBtn}
                onClick={() => onRequestDeleteRegion(selectedRegion)}
              >
                Delete region
              </button>
            </section>
          </div>
        )}
      </div>
    </>
  );
}

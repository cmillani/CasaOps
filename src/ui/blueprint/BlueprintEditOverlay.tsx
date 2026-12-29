import type React from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type CasaOpsGraph,
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  type FloorPlan,
  getOwnRecordValue,
  isErr,
  type NormalizedPoint,
  normalizeLabel,
  polygonCentroid,
  type Region,
  type RegionKind,
  type RoomBindingChoice,
  resolveFixtureSpace,
  validateNormalizedPolygon,
} from "../../domain";
import styles from "./BlueprintEditOverlay.module.css";
import { formatTransformCss, type ViewportTransform } from "./viewportEngine";

const DEFAULT_TRANSFORM: ViewportTransform = { tx: 0, ty: 0, scale: 1 };

export interface BlueprintEditOverlayProps {
  readonly graph: CasaOpsGraph;
  readonly floor: FloorPlan;
  readonly regions: readonly Region[];
  readonly selectedRegionId: EntityId | null;
  readonly planWidth: number;
  readonly planHeight: number;
  readonly transform?: ViewportTransform;
  readonly stageMountEl?: HTMLDivElement | null;
  readonly toolbarMountEl?: HTMLDivElement | null;
  readonly canUndo?: boolean;
  readonly onUndo?: () => void;
  readonly screenToNormalized: (clientX: number, clientY: number) => NormalizedPoint;
  readonly onCommitGeometry: (regionId: EntityId, polygon: readonly NormalizedPoint[]) => void;
  readonly onCreateDrawnRoom: (
    polygon: readonly NormalizedPoint[],
    label: string,
    choice: RoomBindingChoice,
  ) => void;
  readonly onCreateDrawnComponent: (
    polygon: readonly NormalizedPoint[],
    title: string,
    spaceId: EntityId,
  ) => void;
  readonly onUpdateRegionMeta: (
    regionId: EntityId,
    patch: {
      readonly label?: string;
      readonly kind?: RegionKind;
      readonly bound_entity_id?: EntityId | null;
    },
  ) => void;
  readonly onDeleteRegion: (regionId: EntityId) => void;
  readonly onSelectRegion: (regionId: EntityId | null) => void;
}

type DragSession =
  | {
      readonly kind: "vertex";
      readonly regionId: EntityId;
      readonly vertexIndex: number;
      readonly pointerId: number;
      readonly initialPolygon: readonly NormalizedPoint[];
    }
  | {
      readonly kind: "body";
      readonly regionId: EntityId;
      readonly pointerId: number;
      readonly startPoint: NormalizedPoint;
      readonly initialPolygon: readonly NormalizedPoint[];
    };

type PendingDrawFinish =
  | { readonly kind: "room"; readonly polygon: readonly NormalizedPoint[] }
  | {
      readonly kind: "component";
      readonly polygon: readonly NormalizedPoint[];
      readonly defaultSpaceId: EntityId | null;
    }
  | null;

function clamp01(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function clampPoint(pt: NormalizedPoint): NormalizedPoint {
  return [clamp01(pt[0]), clamp01(pt[1])];
}

function translatePolygonClamped(
  polygon: readonly NormalizedPoint[],
  dx: number,
  dy: number,
): readonly NormalizedPoint[] {
  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;
  for (const [x, y] of polygon) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const clampedDx = Math.max(-minX, Math.min(1 - maxX, dx));
  const clampedDy = Math.max(-minY, Math.min(1 - maxY, dy));
  return polygon.map(([x, y]) => [clamp01(x + clampedDx), clamp01(y + clampedDy)]);
}

function toSvgPoints(
  polygon: readonly NormalizedPoint[],
  planWidth: number,
  planHeight: number,
): string {
  return polygon.map(([x, y]) => `${x * planWidth},${y * planHeight}`).join(" ");
}

function truncateEditLabel(label: string): string {
  return label.length <= 18 ? label : `${label.slice(0, 17)}…`;
}

export function BlueprintEditOverlay({
  graph,
  floor,
  regions,
  selectedRegionId,
  planWidth,
  planHeight,
  transform,
  stageMountEl,
  toolbarMountEl,
  canUndo = false,
  onUndo,
  screenToNormalized,
  onCommitGeometry,
  onCreateDrawnRoom,
  onCreateDrawnComponent,
  onUpdateRegionMeta,
  onDeleteRegion,
  onSelectRegion,
}: BlueprintEditOverlayProps): React.JSX.Element {
  const effectiveTransform = transform ?? DEFAULT_TRANSFORM;
  const safeScale = Math.max(effectiveTransform.scale, 0.01);
  const invScale = 1 / safeScale;
  const vertexHitRadius = 22 * invScale;
  const vertexHandleRadius = 7 * invScale;
  const draftFirstHandleRadius = 9 * invScale;
  const draftHandleRadius = 6 * invScale;
  const regionStrokeWidth = 2 * invScale;
  const selectedStrokeWidth = 3 * invScale;
  const draftStrokeWidth = 2.5 * invScale;
  const draftDashArray = `${6 * invScale} ${4 * invScale}`;

  const editLabelId = useId();
  const editKindId = useId();
  const editBindId = useId();
  const roomLabelInputId = useId();
  const compTitleInputId = useId();

  const [drawMode, setDrawMode] = useState<RegionKind | null>(null);
  const [draftVertices, setDraftVertices] = useState<readonly NormalizedPoint[]>([]);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [pendingFinish, setPendingFinish] = useState<PendingDrawFinish>(null);
  const [pendingDeleteRegion, setPendingDeleteRegion] = useState<Region | null>(null);

  // Post-draw modal state
  const [drawnLabel, setDrawnLabel] = useState("");
  const [spaceSearch, setSpaceSearch] = useState("");
  const [selectedSpaceId, setSelectedSpaceId] = useState<EntityId | null>(null);

  // Selected region geometry drag state
  const [draftEditPolygon, setDraftEditPolygon] = useState<{
    readonly regionId: EntityId;
    readonly polygon: readonly NormalizedPoint[];
  } | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const draftEditPolygonRef = useRef<{
    readonly regionId: EntityId;
    readonly polygon: readonly NormalizedPoint[];
  } | null>(null);

  // Multi-touch pointer tracking while drawing (1 finger places vertices, 2 fingers pass through)
  const activePointersRef = useRef<Set<number>>(new Set());
  const multiTouchGestureRef = useRef(false);

  const selectedRegion = useMemo(
    () => (selectedRegionId === null ? undefined : regions.find((r) => r.id === selectedRegionId)),
    [regions, selectedRegionId],
  );

  const [metaLabel, setMetaLabel] = useState("");
  useEffect(() => {
    setMetaLabel(selectedRegion?.label ?? "");
  }, [selectedRegion?.id, selectedRegion?.label]);

  const finishDrawing = useCallback(
    (vertices: readonly NormalizedPoint[], mode: RegionKind) => {
      if (vertices.length < 3) {
        setInlineError("Add at least 3 vertices to finish the shape.");
        return;
      }
      const validation = validateNormalizedPolygon(vertices, "polygon");
      if (isErr(validation)) {
        setInlineError(validation.error[0]?.message ?? "Invalid polygon shape.");
        return;
      }

      setInlineError(null);
      setDrawMode(null);
      setDraftVertices([]);
      setSpaceSearch("");

      if (mode === "room") {
        setDrawnLabel("");
        setSelectedSpaceId(null);
        setPendingFinish({ kind: "room", polygon: vertices });
      } else {
        setDrawnLabel("");
        const resolved = resolveFixtureSpace(graph, { floor_id: floor.id, polygon: vertices });
        const defaultSpaceId = "space_id" in resolved ? resolved.space_id : null;
        setSelectedSpaceId(defaultSpaceId);
        setPendingFinish({ kind: "component", polygon: vertices, defaultSpaceId });
      }
    },
    [floor.id, graph],
  );

  const cancelPendingFinish = useCallback(() => {
    if (pendingFinish === null) return;
    setDrawMode(pendingFinish.kind);
    setDraftVertices(pendingFinish.polygon);
    setPendingFinish(null);
  }, [pendingFinish]);

  // Keyboard finish (Enter) / cancel (Escape) while drawing
  useEffect(() => {
    if (drawMode === null) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setDrawMode(null);
        setDraftVertices([]);
        setInlineError(null);
      } else if (event.key === "Enter") {
        event.preventDefault();
        finishDrawing(draftVertices, drawMode);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [drawMode, draftVertices, finishDrawing]);

  // Escape dismissal for post-draw room/component chooser modal (restores draft polygon)
  useEffect(() => {
    if (pendingFinish === null) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelPendingFinish();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [pendingFinish, cancelPendingFinish]);

  // Escape dismissal for delete-region confirmation dialog
  useEffect(() => {
    if (pendingDeleteRegion === null) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setPendingDeleteRegion(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [pendingDeleteRegion]);

  // Global window pointer move/up/cancel handlers for single-commit drag
  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const session = dragRef.current;
      if (session === null || session.pointerId !== event.pointerId) return;

      const pt = clampPoint(screenToNormalized(event.clientX, event.clientY));
      let nextPoly: readonly NormalizedPoint[];
      if (session.kind === "vertex") {
        nextPoly = session.initialPolygon.map((v, idx) => (idx === session.vertexIndex ? pt : v));
      } else {
        const dx = pt[0] - session.startPoint[0];
        const dy = pt[1] - session.startPoint[1];
        nextPoly = translatePolygonClamped(session.initialPolygon, dx, dy);
      }
      const nextDraft = { regionId: session.regionId, polygon: nextPoly };
      draftEditPolygonRef.current = nextDraft;
      setDraftEditPolygon(nextDraft);
    };

    const handlePointerUp = (event: PointerEvent) => {
      const session = dragRef.current;
      if (session === null || session.pointerId !== event.pointerId) return;

      dragRef.current = null;
      const latest = draftEditPolygonRef.current;
      draftEditPolygonRef.current = null;
      setDraftEditPolygon(null);

      if (latest === null || latest.regionId !== session.regionId) {
        return;
      }

      const validation = validateNormalizedPolygon(latest.polygon, "polygon");
      if (isErr(validation)) {
        setInlineError(validation.error[0]?.message ?? "Invalid polygon shape.");
        return;
      }

      setInlineError(null);
      onCommitGeometry(session.regionId, latest.polygon);
    };

    const handlePointerCancel = (event: PointerEvent) => {
      const session = dragRef.current;
      if (session === null || session.pointerId !== event.pointerId) return;

      dragRef.current = null;
      draftEditPolygonRef.current = null;
      setDraftEditPolygon(null);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
    };
  }, [screenToNormalized, onCommitGeometry]);

  const handleSvgPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (drawMode === null) return;
    if (event.button !== 0 && event.pointerType === "mouse") return;
    activePointersRef.current.add(event.pointerId);
    if (activePointersRef.current.size >= 2) {
      // Two fingers: pass through to pan/zoom, do not place vertices
      multiTouchGestureRef.current = true;
    }
  };

  const handleSvgPointerUp = (event: React.PointerEvent<SVGSVGElement>) => {
    if (drawMode === null) return;
    activePointersRef.current.delete(event.pointerId);

    if (multiTouchGestureRef.current) {
      if (activePointersRef.current.size === 0) {
        multiTouchGestureRef.current = false;
      }
      return;
    }

    if (event.button !== 0 && event.pointerType === "mouse") return;

    const pt = clampPoint(screenToNormalized(event.clientX, event.clientY));

    // Close polygon if tapping near first vertex (within 22 screen px) when >= 3 vertices exist
    const first = draftVertices[0];
    if (draftVertices.length >= 3 && first !== undefined) {
      const distScreenPx =
        Math.hypot((pt[0] - first[0]) * planWidth, (pt[1] - first[1]) * planHeight) * safeScale;
      if (distScreenPx <= 22) {
        finishDrawing(draftVertices, drawMode);
        return;
      }
    }

    setInlineError(null);
    setDraftVertices((prev) => [...prev, pt]);
  };

  const handleSvgPointerCancel = (event: React.PointerEvent<SVGSVGElement>) => {
    activePointersRef.current.delete(event.pointerId);
    if (activePointersRef.current.size === 0) {
      multiTouchGestureRef.current = false;
    }
  };

  const sortedSpaces = useMemo(() => {
    const normLabel = normalizeLabel(drawnLabel);
    const normQuery = normalizeLabel(spaceSearch);
    const list = Object.values(graph.spaces).filter((s) =>
      normQuery.length === 0 ? true : normalizeLabel(s.title).includes(normQuery),
    );
    list.sort((a, b) => {
      const aMatch = normLabel.length > 0 && normalizeLabel(a.title) === normLabel ? 0 : 1;
      const bMatch = normLabel.length > 0 && normalizeLabel(b.title) === normLabel ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      const cmp = compareStringsDeterministic(a.title.toLowerCase(), b.title.toLowerCase());
      return cmp !== 0 ? cmp : compareIds(a.id, b.id);
    });
    return list;
  }, [graph.spaces, drawnLabel, spaceSearch]);

  const allFixtures = useMemo(() => {
    const list = Object.values(graph.fixtures);
    list.sort((a, b) => {
      const cmp = compareStringsDeterministic(a.title.toLowerCase(), b.title.toLowerCase());
      return cmp !== 0 ? cmp : compareIds(a.id, b.id);
    });
    return list;
  }, [graph.fixtures]);

  const startVertexDrag = (
    event: React.PointerEvent<SVGCircleElement>,
    region: Region,
    vertexIndex: number,
  ) => {
    event.stopPropagation();
    dragRef.current = {
      kind: "vertex",
      regionId: region.id,
      vertexIndex,
      pointerId: event.pointerId,
      initialPolygon: region.polygon,
    };
  };

  const startBodyDrag = (event: React.PointerEvent<SVGPolygonElement>, region: Region) => {
    event.stopPropagation();
    if (region.id !== selectedRegionId) {
      onSelectRegion(region.id);
      return;
    }
    const startPoint = clampPoint(screenToNormalized(event.clientX, event.clientY));
    dragRef.current = {
      kind: "body",
      regionId: region.id,
      pointerId: event.pointerId,
      startPoint,
      initialPolygon: region.polygon,
    };
  };

  const editSvg = (
    <svg
      data-testid="blueprint-edit-svg"
      data-edit-draw={drawMode !== null ? "true" : undefined}
      className={
        drawMode !== null ? `${styles.svgLayer} ${styles.svgLayerDrawing}` : styles.svgLayer
      }
      viewBox={`0 0 ${planWidth} ${planHeight}`}
      width={planWidth}
      height={planHeight}
      onPointerDown={handleSvgPointerDown}
      onPointerUp={handleSvgPointerUp}
      onPointerCancel={handleSvgPointerCancel}
    >
      <title>Blueprint region editor overlay</title>
      {regions.map((region) => {
        const isSelected = region.id === selectedRegionId && drawMode === null;
        const activePoly =
          draftEditPolygon?.regionId === region.id ? draftEditPolygon.polygon : region.polygon;
        const centroid = polygonCentroid(activePoly);
        const displayLabel = truncateEditLabel(region.label);
        const labelPillWidth = Math.max(44, displayLabel.length * 7 + 14);

        return (
          <g key={region.id}>
            <polygon
              data-testid={`edit-region-${region.id}`}
              points={toSvgPoints(activePoly, planWidth, planHeight)}
              className={isSelected ? styles.regionPolygonSelected : styles.regionPolygon}
              strokeWidth={isSelected ? selectedStrokeWidth : regionStrokeWidth}
              onPointerDown={
                drawMode === null ? (event) => startBodyDrag(event, region) : undefined
              }
            />
            {centroid !== null && (
              <g
                transform={`translate(${centroid[0] * planWidth}, ${centroid[1] * planHeight}) scale(${invScale})`}
              >
                <rect
                  x={-labelPillWidth / 2}
                  y={-11}
                  width={labelPillWidth}
                  height={22}
                  rx={4}
                  className={styles.regionLabelPill}
                />
                <text x={0} y={4} textAnchor="middle" className={styles.regionLabelText}>
                  {displayLabel}
                </text>
              </g>
            )}
            {isSelected &&
              activePoly.map((vertex, idx) => {
                const cx = vertex[0] * planWidth;
                const cy = vertex[1] * planHeight;
                return (
                  <g key={`${region.id}-v-${idx}`}>
                    <circle
                      cx={cx}
                      cy={cy}
                      r={vertexHitRadius}
                      className={styles.vertexHitArea}
                      data-testid={`vertex-handle-${idx}`}
                      onPointerDown={(event) => startVertexDrag(event, region, idx)}
                    />
                    <circle
                      cx={cx}
                      cy={cy}
                      r={vertexHandleRadius}
                      strokeWidth={draftStrokeWidth}
                      className={styles.vertexHandle}
                      pointerEvents="none"
                    />
                  </g>
                );
              })}
          </g>
        );
      })}

      {drawMode !== null && draftVertices.length > 0 && (
        <g>
          <polyline
            points={toSvgPoints(draftVertices, planWidth, planHeight)}
            className={styles.draftPolyline}
            strokeWidth={draftStrokeWidth}
            strokeDasharray={draftDashArray}
          />
          {draftVertices.map((vertex, idx) => (
            <circle
              key={`draft-v-${idx}`}
              cx={vertex[0] * planWidth}
              cy={vertex[1] * planHeight}
              r={idx === 0 ? draftFirstHandleRadius : draftHandleRadius}
              strokeWidth={draftStrokeWidth}
              className={styles.vertexHandle}
            />
          ))}
        </g>
      )}
    </svg>
  );

  return (
    <div className={styles.overlayRoot}>
      {stageMountEl !== undefined && stageMountEl !== null ? (
        createPortal(editSvg, stageMountEl)
      ) : (
        <div className={styles.stageContainer}>
          <div
            data-testid="blueprint-edit-stage"
            className={styles.editStage}
            style={{
              width: planWidth,
              height: planHeight,
              transform: formatTransformCss(effectiveTransform),
            }}
          >
            {editSvg}
          </div>
        </div>
      )}

      {(() => {
        const topChromeNode = (
          <div className={styles.topChrome}>
            <div className={styles.toolbar} role="toolbar" aria-label="Edit regions tools">
              {drawMode === null ? (
                <>
                  <button
                    type="button"
                    className={styles.primaryBtn}
                    onClick={() => {
                      setInlineError(null);
                      setDraftVertices([]);
                      setDrawMode("room");
                    }}
                  >
                    Draw room
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => {
                      setInlineError(null);
                      setDraftVertices([]);
                      setDrawMode("component");
                    }}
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
                  <span className={styles.hintText}>
                    Select a region to move or drag its corner handles.
                  </span>
                </>
              ) : (
                <>
                  <span className={styles.hintText}>
                    Drawing {drawMode}: {draftVertices.length} point
                    {draftVertices.length === 1 ? "" : "s"} (tap first point or press Enter to
                    finish)
                  </span>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    disabled={draftVertices.length === 0}
                    onClick={() => {
                      setInlineError(null);
                      setDraftVertices((prev) => prev.slice(0, -1));
                    }}
                  >
                    Undo point
                  </button>
                  <button
                    type="button"
                    className={styles.primaryBtn}
                    onClick={() => finishDrawing(draftVertices, drawMode)}
                  >
                    Finish
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => {
                      setDrawMode(null);
                      setDraftVertices([]);
                      setInlineError(null);
                    }}
                  >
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
                      onChange={(event) => setMetaLabel(event.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    disabled={metaLabel.trim().length === 0}
                    onClick={() =>
                      onUpdateRegionMeta(selectedRegion.id, { label: metaLabel.trim() })
                    }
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
                    onClick={() => setPendingDeleteRegion(selectedRegion)}
                  >
                    Delete region
                  </button>
                </section>
              )}
            </div>
          </>
        );
      })()}

      {(() => {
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
                    {pendingDeleteRegion.kind === "room" ? "Space" : "Fixture"} and all its tasks
                    and deliverables are kept.
                  </p>
                  <div className={styles.pickerActions}>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      onClick={() => setPendingDeleteRegion(null)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className={styles.dangerBtn}
                      onClick={() => {
                        const regionId = pendingDeleteRegion.id;
                        setPendingDeleteRegion(null);
                        onDeleteRegion(regionId);
                      }}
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
                      onChange={(event) => setDrawnLabel(event.target.value)}
                    />
                  </div>

                  <input
                    type="search"
                    className={styles.textInput}
                    placeholder="Search existing spaces..."
                    aria-label="Search existing spaces"
                    value={spaceSearch}
                    onChange={(event) => setSpaceSearch(event.target.value)}
                  />

                  <div className={styles.spaceList}>
                    {sortedSpaces.map((space) => (
                      <button
                        key={space.id}
                        type="button"
                        className={styles.spaceOption}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => {
                          const label = drawnLabel.trim() || space.title;
                          const poly = pendingFinish.polygon;
                          setPendingFinish(null);
                          onCreateDrawnRoom(poly, label, {
                            mode: "bind_existing",
                            space_id: space.id,
                          });
                        }}
                      >
                        <span className={styles.spaceOptionLabel} title={space.title}>
                          {space.title}
                        </span>
                      </button>
                    ))}
                  </div>

                  <div className={styles.dividerBlock}>
                    <div className={styles.pickerActions}>
                      <button
                        type="button"
                        className={styles.secondaryBtn}
                        onClick={cancelPendingFinish}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className={styles.secondaryBtn}
                        disabled={drawnLabel.trim().length === 0}
                        onClick={() => {
                          const label = drawnLabel.trim();
                          const poly = pendingFinish.polygon;
                          setPendingFinish(null);
                          onCreateDrawnRoom(poly, label, { mode: "unbound" });
                        }}
                      >
                        Leave unbound
                      </button>
                      <button
                        type="button"
                        className={styles.primaryBtn}
                        disabled={drawnLabel.trim().length === 0}
                        onClick={() => {
                          const label = drawnLabel.trim();
                          const poly = pendingFinish.polygon;
                          setPendingFinish(null);
                          onCreateDrawnRoom(poly, label, { mode: "create_space", title: label });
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
                      onChange={(event) => setDrawnLabel(event.target.value)}
                    />
                  </div>

                  <div className={styles.dividerBlock}>
                    <span className={styles.fieldLabel}>
                      {selectedSpaceId !== null
                        ? `Room: ${getOwnRecordValue(graph.spaces, selectedSpaceId)?.title ?? selectedSpaceId}`
                        : "Pick a room for this component"}
                    </span>
                    <input
                      type="search"
                      className={styles.textInput}
                      placeholder="Search spaces..."
                      aria-label="Search spaces"
                      value={spaceSearch}
                      onChange={(event) => setSpaceSearch(event.target.value)}
                    />
                    <div className={styles.spaceList}>
                      {sortedSpaces.map((space) => (
                        <button
                          key={space.id}
                          type="button"
                          className={`${styles.spaceOption}${selectedSpaceId === space.id ? ` ${styles.spaceOptionSelected}` : ""}`}
                          onPointerDown={(event) => event.preventDefault()}
                          onClick={() => setSelectedSpaceId(space.id)}
                        >
                          <span className={styles.spaceOptionLabel} title={space.title}>
                            {space.title}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className={styles.pickerActions}>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      onClick={cancelPendingFinish}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className={styles.primaryBtn}
                      disabled={drawnLabel.trim().length === 0 || selectedSpaceId === null}
                      onClick={() => {
                        if (selectedSpaceId === null) return;
                        const title = drawnLabel.trim();
                        const poly = pendingFinish.polygon;
                        setPendingFinish(null);
                        onCreateDrawnComponent(poly, title, selectedSpaceId);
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
      })()}
    </div>
  );
}

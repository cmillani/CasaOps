import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type CasaOpsGraph,
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  type FloorPlan,
  isErr,
  type NormalizedPoint,
  type Region,
  type RegionKind,
  type RoomBindingChoice,
  resolveFixtureSpace,
  validateNormalizedPolygon,
} from "../../domain";
import { BlueprintEditChrome, type DrawShapeMode } from "./BlueprintEditChrome";
import { BlueprintEditLoupe } from "./BlueprintEditLoupe";
import { BlueprintEditModals, type PendingDrawFinish } from "./BlueprintEditModals";
import styles from "./BlueprintEditOverlay.module.css";
import { BlueprintEditSvgLayer } from "./BlueprintEditSvgLayer";
import { useBlueprintEditInteractions } from "./useBlueprintEditInteractions";
import {
  computeEditVisibleLabelRegionIds,
  formatTransformCss,
  type ViewportTransform,
} from "./viewportEngine";

const DEFAULT_TRANSFORM: ViewportTransform = { tx: 0, ty: 0, scale: 1 };

export interface BlueprintEditOverlayProps {
  readonly graph: CasaOpsGraph;
  readonly floor: FloorPlan;
  readonly regions: readonly Region[];
  readonly selectedRegionId: EntityId | null;
  readonly planWidth: number;
  readonly planHeight: number;
  readonly transform?: ViewportTransform;
  readonly baseFitScale?: number;
  readonly imageUrl?: string | null;
  readonly stageMountEl?: HTMLDivElement | null;
  readonly toolbarMountEl?: HTMLDivElement | null;
  readonly canUndo?: boolean;
  readonly onUndo?: () => void;
  readonly onLoupeActiveChange?: (active: boolean) => void;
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

export function BlueprintEditOverlay({
  graph,
  floor,
  regions,
  selectedRegionId,
  planWidth,
  planHeight,
  transform,
  baseFitScale,
  imageUrl = null,
  stageMountEl,
  toolbarMountEl,
  canUndo = false,
  onUndo,
  onLoupeActiveChange,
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
  const overlayRef = useRef<HTMLDivElement | null>(null);

  const [drawMode, setDrawMode] = useState<RegionKind | null>(null);
  const [drawShape, setDrawShape] = useState<DrawShapeMode>("polygon");
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [draftVertices, setDraftVertices] = useState<readonly NormalizedPoint[]>([]);
  const [rectStartCorner, setRectStartCorner] = useState<NormalizedPoint | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [pendingFinish, setPendingFinish] = useState<PendingDrawFinish>(null);
  const [pendingDeleteRegion, setPendingDeleteRegion] = useState<Region | null>(null);
  const [drawnLabel, setDrawnLabel] = useState("");
  const [spaceSearch, setSpaceSearch] = useState("");
  const [selectedSpaceId, setSelectedSpaceId] = useState<EntityId | null>(null);

  const selectedRegion = useMemo(
    () => (selectedRegionId === null ? undefined : regions.find((r) => r.id === selectedRegionId)),
    [regions, selectedRegionId],
  );

  const [metaLabel, setMetaLabel] = useState("");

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
      setRectStartCorner(null);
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

  const interactions = useBlueprintEditInteractions({
    regions,
    selectedRegionId,
    selectedRegion,
    planWidth,
    planHeight,
    safeScale,
    overlayRef,
    drawMode,
    drawShape,
    snapEnabled,
    draftVertices,
    rectStartCorner,
    setDraftVertices,
    setRectStartCorner,
    setInlineError,
    screenToNormalized,
    onCommitGeometry,
    onSelectRegion,
    onFinishDrawing: finishDrawing,
  });

  useEffect(() => {
    setMetaLabel(selectedRegion?.label ?? "");
    interactions.setSelectedVertexIndex(null);
  }, [selectedRegion?.id, selectedRegion?.label, interactions.setSelectedVertexIndex]);

  const selectedPolygonLength = selectedRegion?.polygon.length ?? 0;
  useEffect(() => {
    if (
      interactions.selectedVertexIndex !== null &&
      interactions.selectedVertexIndex >= selectedPolygonLength
    ) {
      interactions.setSelectedVertexIndex(null);
    }
  }, [
    selectedPolygonLength,
    interactions.selectedVertexIndex,
    interactions.setSelectedVertexIndex,
  ]);

  const isLoupeVisible = interactions.loupeState !== null;
  useEffect(() => {
    onLoupeActiveChange?.(isLoupeVisible);
    return () => {
      onLoupeActiveChange?.(false);
    };
  }, [isLoupeVisible, onLoupeActiveChange]);

  const cancelPendingFinish = useCallback(() => {
    if (pendingFinish === null) return;
    setDrawMode(pendingFinish.kind);
    setDraftVertices(pendingFinish.polygon);
    setDrawShape("polygon");
    setPendingFinish(null);
  }, [pendingFinish]);

  useEffect(() => {
    if (drawMode === null && pendingFinish === null && pendingDeleteRegion === null) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (pendingDeleteRegion !== null) {
          setPendingDeleteRegion(null);
        } else if (pendingFinish !== null) {
          cancelPendingFinish();
        } else if (drawMode !== null) {
          setDrawMode(null);
          setDraftVertices([]);
          setRectStartCorner(null);
          interactions.clearTransientFeedback();
          setInlineError(null);
        }
      } else if (event.key === "Enter" && drawMode !== null && drawShape === "polygon") {
        event.preventDefault();
        finishDrawing(draftVertices, drawMode);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    drawMode,
    drawShape,
    draftVertices,
    finishDrawing,
    pendingFinish,
    cancelPendingFinish,
    pendingDeleteRegion,
    interactions.clearTransientFeedback,
  ]);

  const allSpaces = useMemo(() => Object.values(graph.spaces), [graph.spaces]);
  const allFixtures = useMemo(() => {
    const list = Object.values(graph.fixtures);
    list.sort((a, b) => {
      const cmp = compareStringsDeterministic(a.title.toLowerCase(), b.title.toLowerCase());
      return cmp !== 0 ? cmp : compareIds(a.id, b.id);
    });
    return list;
  }, [graph.fixtures]);

  const editVisibleLabels = useMemo(
    () =>
      computeEditVisibleLabelRegionIds({
        regions,
        transform: effectiveTransform,
        baseFitScale: baseFitScale ?? safeScale,
        planWidth,
        planHeight,
        selectedRegionId,
        isInteracting: drawMode !== null || interactions.draftEditPolygon !== null,
      }),
    [
      regions,
      effectiveTransform,
      baseFitScale,
      safeScale,
      planWidth,
      planHeight,
      selectedRegionId,
      drawMode,
      interactions.draftEditPolygon,
    ],
  );

  const editSvg = (
    <BlueprintEditSvgLayer
      planWidth={planWidth}
      planHeight={planHeight}
      invScale={invScale}
      regions={regions}
      selectedRegionId={selectedRegionId}
      selectedVertexIndex={interactions.selectedVertexIndex}
      drawMode={drawMode}
      drawShape={drawShape}
      draftEditPolygon={interactions.draftEditPolygon}
      editVisibleLabels={editVisibleLabels}
      activeGuides={interactions.activeGuides}
      draftVertices={draftVertices}
      livePolyPreviewPoints={interactions.livePolyPreviewPoints}
      liveRectPreviewPoly={interactions.liveRectPreviewPoly}
      rectStartCorner={rectStartCorner}
      onSvgPointerDown={interactions.handleSvgPointerDown}
      onSvgPointerMove={interactions.handleSvgPointerMove}
      onSvgPointerUp={interactions.handleSvgPointerUp}
      onSvgPointerCancel={interactions.handleSvgPointerCancel}
      onStartBodyDrag={interactions.startBodyDrag}
      onStartVertexDrag={interactions.startVertexDrag}
      onStartEdgeDrag={interactions.startEdgeDrag}
    />
  );

  return (
    <div ref={overlayRef} className={styles.overlayRoot}>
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

      {interactions.loupeState !== null && (
        <BlueprintEditLoupe
          imageUrl={imageUrl}
          planWidth={planWidth}
          planHeight={planHeight}
          scale={safeScale}
          focalPoint={interactions.loupeState.focalPoint}
          placement={interactions.loupeState.placement}
          regions={regions}
          activeRegionId={interactions.draftEditPolygon?.regionId ?? selectedRegionId}
          activePolygon={interactions.draftEditPolygon?.polygon ?? null}
          draftPoints={
            drawShape === "rectangle"
              ? interactions.liveRectPreviewPoly
              : interactions.livePolyPreviewPoints
          }
          draftClosed={drawShape === "rectangle"}
          guides={interactions.activeGuides}
        />
      )}

      <BlueprintEditChrome
        graph={graph}
        allFixtures={allFixtures}
        toolbarMountEl={toolbarMountEl ?? null}
        drawMode={drawMode}
        drawShape={drawShape}
        snapEnabled={snapEnabled}
        draftVertexCount={draftVertices.length}
        hasRectStartCorner={rectStartCorner !== null}
        inlineError={inlineError}
        canUndo={canUndo}
        selectedRegion={selectedRegion}
        selectedVertexIndex={interactions.selectedVertexIndex}
        canRemoveSelectedVertex={interactions.canRemoveSelectedVertex}
        metaLabel={metaLabel}
        onChangeMetaLabel={setMetaLabel}
        onStartDraw={(kind) => {
          setInlineError(null);
          setDraftVertices([]);
          setRectStartCorner(null);
          interactions.setSelectedVertexIndex(null);
          interactions.clearTransientFeedback();
          setDrawMode(kind);
        }}
        onChangeDrawShape={(shape) => {
          setDrawShape(shape);
          setDraftVertices([]);
          setRectStartCorner(null);
          interactions.clearTransientFeedback();
          setInlineError(null);
        }}
        onToggleSnap={() => setSnapEnabled((prev) => !prev)}
        {...(onUndo !== undefined
          ? {
              onUndo: () => {
                interactions.setSelectedVertexIndex(null);
                onUndo();
              },
            }
          : {})}
        onUndoDraftPoint={() => {
          setInlineError(null);
          setDraftVertices((prev) => prev.slice(0, -1));
        }}
        onFinishDrawing={() => {
          if (drawMode !== null) finishDrawing(draftVertices, drawMode);
        }}
        onCancelDrawing={() => {
          setDrawMode(null);
          setDraftVertices([]);
          setRectStartCorner(null);
          interactions.clearTransientFeedback();
          setInlineError(null);
        }}
        onNudgeSelectedVertex={interactions.handleNudgeSelectedVertex}
        onRemoveSelectedVertex={interactions.handleRemoveSelectedVertex}
        onClearSelectedVertex={() => interactions.setSelectedVertexIndex(null)}
        onUpdateRegionMeta={onUpdateRegionMeta}
        onRequestDeleteRegion={setPendingDeleteRegion}
      />

      <BlueprintEditModals
        graph={graph}
        allSpaces={allSpaces}
        pendingDeleteRegion={pendingDeleteRegion}
        pendingFinish={pendingFinish}
        drawnLabel={drawnLabel}
        spaceSearch={spaceSearch}
        selectedSpaceId={selectedSpaceId}
        onChangeDrawnLabel={setDrawnLabel}
        onChangeSpaceSearch={setSpaceSearch}
        onSelectSpaceId={setSelectedSpaceId}
        onDismissDelete={() => setPendingDeleteRegion(null)}
        onConfirmDelete={(regionId) => {
          setPendingDeleteRegion(null);
          onDeleteRegion(regionId);
        }}
        onCancelPendingFinish={cancelPendingFinish}
        onCommitDrawnRoom={(poly, label, choice) => {
          setPendingFinish(null);
          onCreateDrawnRoom(poly, label, choice);
        }}
        onCommitDrawnComponent={(poly, title, spaceId) => {
          setPendingFinish(null);
          onCreateDrawnComponent(poly, title, spaceId);
        }}
      />
    </div>
  );
}

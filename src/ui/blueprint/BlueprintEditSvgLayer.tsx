import type React from "react";
import {
  type EntityId,
  type NormalizedPoint,
  polygonCentroid,
  type Region,
  type RegionKind,
  type SnapGuide,
} from "../../domain";
import type { DrawShapeMode } from "./BlueprintEditChrome";
import styles from "./BlueprintEditOverlay.module.css";
import { getRegionLabelMetrics } from "./viewportEngine";

export interface BlueprintEditSvgLayerProps {
  readonly planWidth: number;
  readonly planHeight: number;
  readonly invScale: number;
  readonly regions: readonly Region[];
  readonly selectedRegionId: EntityId | null;
  readonly selectedVertexIndex: number | null;
  readonly drawMode: RegionKind | null;
  readonly drawShape: DrawShapeMode;
  readonly draftEditPolygon: {
    readonly regionId: EntityId;
    readonly polygon: readonly NormalizedPoint[];
  } | null;
  readonly editVisibleLabels: ReadonlySet<EntityId>;
  readonly activeGuides: readonly SnapGuide[];
  readonly draftVertices: readonly NormalizedPoint[];
  readonly livePolyPreviewPoints: readonly NormalizedPoint[] | null;
  readonly liveRectPreviewPoly: readonly NormalizedPoint[] | null;
  readonly rectStartCorner: NormalizedPoint | null;
  readonly onSvgPointerDown: (event: React.PointerEvent<SVGSVGElement>) => void;
  readonly onSvgPointerMove: (event: React.PointerEvent<SVGSVGElement>) => void;
  readonly onSvgPointerUp: (event: React.PointerEvent<SVGSVGElement>) => void;
  readonly onSvgPointerCancel: (event: React.PointerEvent<SVGSVGElement>) => void;
  readonly onStartBodyDrag: (event: React.PointerEvent<SVGPolygonElement>, region: Region) => void;
  readonly onStartVertexDrag: (
    event: React.PointerEvent<SVGCircleElement>,
    region: Region,
    vertexIndex: number,
  ) => void;
  readonly onStartEdgeDrag: (
    event: React.PointerEvent<SVGCircleElement>,
    region: Region,
    edgeIndex: number,
  ) => void;
}

function toSvgPoints(
  polygon: readonly NormalizedPoint[],
  planWidth: number,
  planHeight: number,
): string {
  return polygon.map(([x, y]) => `${x * planWidth},${y * planHeight}`).join(" ");
}

export function BlueprintEditSvgLayer({
  planWidth,
  planHeight,
  invScale,
  regions,
  selectedRegionId,
  selectedVertexIndex,
  drawMode,
  drawShape,
  draftEditPolygon,
  editVisibleLabels,
  activeGuides,
  draftVertices,
  livePolyPreviewPoints,
  liveRectPreviewPoly,
  rectStartCorner,
  onSvgPointerDown,
  onSvgPointerMove,
  onSvgPointerUp,
  onSvgPointerCancel,
  onStartBodyDrag,
  onStartVertexDrag,
  onStartEdgeDrag,
}: BlueprintEditSvgLayerProps): React.JSX.Element {
  const vertexHitRadius = 22 * invScale;
  const vertexHandleRadius = 7 * invScale;
  const edgeHandleRadius = 6 * invScale;
  const draftFirstHandleRadius = 9 * invScale;
  const draftHandleRadius = 6 * invScale;
  const regionStrokeWidth = 2 * invScale;
  const selectedStrokeWidth = 3 * invScale;
  const draftStrokeWidth = 2.5 * invScale;
  const draftDashArray = `${6 * invScale} ${4 * invScale}`;

  return (
    <svg
      data-testid="blueprint-edit-svg"
      data-edit-draw={drawMode !== null ? "true" : undefined}
      className={
        drawMode !== null ? `${styles.svgLayer} ${styles.svgLayerDrawing}` : styles.svgLayer
      }
      viewBox={`0 0 ${planWidth} ${planHeight}`}
      width={planWidth}
      height={planHeight}
      onPointerDown={onSvgPointerDown}
      onPointerMove={onSvgPointerMove}
      onPointerUp={onSvgPointerUp}
      onPointerCancel={onSvgPointerCancel}
    >
      <title>Blueprint region editor overlay</title>
      {regions.map((region) => {
        const isSelected = region.id === selectedRegionId && drawMode === null;
        const activePoly =
          draftEditPolygon?.regionId === region.id ? draftEditPolygon.polygon : region.polygon;
        const centroid = polygonCentroid(activePoly);
        const showEditLabel = editVisibleLabels.has(region.id);
        const labelMetrics = getRegionLabelMetrics(region.label, region.kind);
        const isComp = region.kind === "component";

        return (
          <g key={region.id}>
            <polygon
              data-testid={`edit-region-${region.id}`}
              points={toSvgPoints(activePoly, planWidth, planHeight)}
              className={isSelected ? styles.regionPolygonSelected : styles.regionPolygon}
              strokeWidth={isSelected ? selectedStrokeWidth : regionStrokeWidth}
              onPointerDown={
                drawMode === null ? (event) => onStartBodyDrag(event, region) : undefined
              }
            />
            {centroid !== null && showEditLabel && (
              <g
                data-testid={`edit-region-label-${region.id}`}
                transform={`translate(${centroid[0] * planWidth}, ${centroid[1] * planHeight}) scale(${invScale})`}
              >
                <rect
                  x={-labelMetrics.width / 2}
                  y={-labelMetrics.height / 2}
                  width={labelMetrics.width}
                  height={labelMetrics.height}
                  rx={labelMetrics.rx}
                  className={isComp ? styles.componentLabelPill : styles.regionLabelPill}
                />
                <text
                  x={0}
                  y={isComp ? 3.5 : 4}
                  textAnchor="middle"
                  className={isComp ? styles.componentLabelText : styles.regionLabelText}
                >
                  {labelMetrics.text}
                </text>
              </g>
            )}
            {isSelected &&
              activePoly.map((vertex, idx) => {
                const next = activePoly[(idx + 1) % activePoly.length];
                if (next === undefined) return null;
                const mx = ((vertex[0] + next[0]) / 2) * planWidth;
                const my = ((vertex[1] + next[1]) / 2) * planHeight;
                const plusArm = 3 * invScale;
                return (
                  <g key={`${region.id}-edge-${idx}`}>
                    <circle
                      cx={mx}
                      cy={my}
                      r={vertexHitRadius * 0.85}
                      className={styles.edgeHitArea}
                      data-testid={`edge-handle-${idx}`}
                      onPointerDown={(event) => onStartEdgeDrag(event, region, idx)}
                    />
                    <circle
                      cx={mx}
                      cy={my}
                      r={edgeHandleRadius}
                      strokeWidth={regionStrokeWidth}
                      className={styles.edgeHandle}
                    />
                    <line
                      x1={mx - plusArm}
                      y1={my}
                      x2={mx + plusArm}
                      y2={my}
                      strokeWidth={1.5 * invScale}
                      className={styles.edgeHandlePlus}
                    />
                    <line
                      x1={mx}
                      y1={my - plusArm}
                      x2={mx}
                      y2={my + plusArm}
                      strokeWidth={1.5 * invScale}
                      className={styles.edgeHandlePlus}
                    />
                  </g>
                );
              })}
            {isSelected &&
              activePoly.map((vertex, idx) => {
                const cx = vertex[0] * planWidth;
                const cy = vertex[1] * planHeight;
                const isVertexSelected = selectedVertexIndex === idx;
                return (
                  <g key={`${region.id}-v-${idx}`}>
                    <circle
                      cx={cx}
                      cy={cy}
                      r={vertexHitRadius}
                      className={styles.vertexHitArea}
                      data-testid={`vertex-handle-${idx}`}
                      onPointerDown={(event) => onStartVertexDrag(event, region, idx)}
                    />
                    <circle
                      cx={cx}
                      cy={cy}
                      r={isVertexSelected ? vertexHandleRadius * 1.25 : vertexHandleRadius}
                      strokeWidth={draftStrokeWidth}
                      className={
                        isVertexSelected ? styles.vertexHandleSelected : styles.vertexHandle
                      }
                      pointerEvents="none"
                    />
                  </g>
                );
              })}
          </g>
        );
      })}

      {activeGuides.map((guide) =>
        guide.axis === "x" ? (
          <line
            key={`guide-x-${guide.value}`}
            data-testid="blueprint-snap-guide"
            data-axis="x"
            x1={guide.value * planWidth}
            y1={0}
            x2={guide.value * planWidth}
            y2={planHeight}
            className={styles.snapGuideLine}
            strokeWidth={1.75 * invScale}
            strokeDasharray={draftDashArray}
          />
        ) : (
          <line
            key={`guide-y-${guide.value}`}
            data-testid="blueprint-snap-guide"
            data-axis="y"
            x1={0}
            y1={guide.value * planHeight}
            x2={planWidth}
            y2={guide.value * planHeight}
            className={styles.snapGuideLine}
            strokeWidth={1.75 * invScale}
            strokeDasharray={draftDashArray}
          />
        ),
      )}

      {drawMode !== null && drawShape === "polygon" && livePolyPreviewPoints !== null && (
        <g>
          <polyline
            points={toSvgPoints(livePolyPreviewPoints, planWidth, planHeight)}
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

      {drawMode !== null && drawShape === "rectangle" && liveRectPreviewPoly !== null && (
        <polygon
          data-testid="blueprint-rect-preview"
          points={toSvgPoints(liveRectPreviewPoly, planWidth, planHeight)}
          className={styles.draftPreviewPolygon}
          strokeWidth={draftStrokeWidth}
          strokeDasharray={draftDashArray}
        />
      )}

      {drawMode !== null && drawShape === "rectangle" && rectStartCorner !== null && (
        <circle
          cx={rectStartCorner[0] * planWidth}
          cy={rectStartCorner[1] * planHeight}
          r={draftFirstHandleRadius}
          strokeWidth={draftStrokeWidth}
          className={styles.vertexHandle}
        />
      )}
    </svg>
  );
}

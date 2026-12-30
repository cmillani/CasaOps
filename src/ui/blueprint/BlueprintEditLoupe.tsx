import type React from "react";
import type { EntityId, NormalizedPoint, Region, SnapGuide } from "../../domain";
import styles from "./BlueprintEditLoupe.module.css";

const LOUPE_SIZE_PX = 116;
const LOUPE_MAGNIFICATION = 2.5;

export interface BlueprintEditLoupeProps {
  readonly imageUrl: string | null;
  readonly planWidth: number;
  readonly planHeight: number;
  readonly scale: number;
  readonly focalPoint: NormalizedPoint;
  readonly placement: "left" | "right";
  readonly regions: readonly Region[];
  readonly activeRegionId: EntityId | null;
  readonly activePolygon: readonly NormalizedPoint[] | null;
  readonly draftPoints: readonly NormalizedPoint[] | null;
  readonly draftClosed: boolean;
  readonly guides: readonly SnapGuide[];
}

function toPoints(
  polygon: readonly NormalizedPoint[],
  planWidth: number,
  planHeight: number,
): string {
  return polygon.map(([x, y]) => `${x * planWidth},${y * planHeight}`).join(" ");
}

export function BlueprintEditLoupe({
  imageUrl,
  planWidth,
  planHeight,
  scale,
  focalPoint,
  placement,
  regions,
  activeRegionId,
  activePolygon,
  draftPoints,
  draftClosed,
  guides,
}: BlueprintEditLoupeProps): React.JSX.Element {
  const effectiveScale = Math.max(0.05, scale) * LOUPE_MAGNIFICATION;
  const viewSpan = LOUPE_SIZE_PX / effectiveScale;
  const fx = focalPoint[0] * planWidth;
  const fy = focalPoint[1] * planHeight;
  const vx = fx - viewSpan / 2;
  const vy = fy - viewSpan / 2;
  const unit = 1 / effectiveScale;
  const crosshairHalf = 10 * unit;

  return (
    <div
      data-testid="blueprint-edit-loupe"
      data-placement={placement}
      aria-hidden="true"
      className={`${styles.loupe} ${placement === "left" ? styles.loupeLeft : styles.loupeRight}`}
    >
      <svg
        aria-hidden="true"
        className={styles.loupeSvg}
        viewBox={`${vx} ${vy} ${viewSpan} ${viewSpan}`}
        width={LOUPE_SIZE_PX}
        height={LOUPE_SIZE_PX}
      >
        {imageUrl !== null && (
          <image
            href={imageUrl}
            x={0}
            y={0}
            width={planWidth}
            height={planHeight}
            className={styles.planImage}
            preserveAspectRatio="none"
          />
        )}

        {regions.map((region) => {
          if (region.id === activeRegionId) return null;
          return (
            <polygon
              key={region.id}
              points={toPoints(region.polygon, planWidth, planHeight)}
              className={styles.neighborPolygon}
              strokeWidth={1.5 * unit}
            />
          );
        })}

        {activePolygon !== null && activePolygon.length >= 3 && (
          <polygon
            points={toPoints(activePolygon, planWidth, planHeight)}
            className={styles.activePolygon}
            strokeWidth={2 * unit}
          />
        )}

        {draftPoints !== null &&
          draftPoints.length >= 2 &&
          (draftClosed ? (
            <polygon
              points={toPoints(draftPoints, planWidth, planHeight)}
              className={styles.activePolygon}
              strokeWidth={2 * unit}
              strokeDasharray={`${5 * unit} ${3 * unit}`}
            />
          ) : (
            <polyline
              points={toPoints(draftPoints, planWidth, planHeight)}
              className={styles.activePolygon}
              strokeWidth={2 * unit}
              strokeDasharray={`${5 * unit} ${3 * unit}`}
            />
          ))}

        {guides.map((guide) =>
          guide.axis === "x" ? (
            <line
              key={`loupe-g-x-${guide.value}`}
              x1={guide.value * planWidth}
              y1={0}
              x2={guide.value * planWidth}
              y2={planHeight}
              className={styles.guideLine}
              strokeWidth={1.5 * unit}
              strokeDasharray={`${4 * unit} ${3 * unit}`}
            />
          ) : (
            <line
              key={`loupe-g-y-${guide.value}`}
              x1={0}
              y1={guide.value * planHeight}
              x2={planWidth}
              y2={guide.value * planHeight}
              className={styles.guideLine}
              strokeWidth={1.5 * unit}
              strokeDasharray={`${4 * unit} ${3 * unit}`}
            />
          ),
        )}

        <line
          x1={fx - crosshairHalf}
          y1={fy}
          x2={fx + crosshairHalf}
          y2={fy}
          className={styles.crosshair}
          strokeWidth={1.5 * unit}
        />
        <line
          x1={fx}
          y1={fy - crosshairHalf}
          x2={fx}
          y2={fy + crosshairHalf}
          className={styles.crosshair}
          strokeWidth={1.5 * unit}
        />
        <circle
          cx={fx}
          cy={fy}
          r={3.5 * unit}
          strokeWidth={1.5 * unit}
          className={styles.focalDot}
        />
      </svg>
    </div>
  );
}

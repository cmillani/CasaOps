import {
  type NormalizedBoundingBox,
  type NormalizedPoint,
  pointInPolygon,
  polygonArea,
  polygonBoundingBox,
  type Region,
} from "../../domain";

export interface ViewportTransform {
  readonly tx: number;
  readonly ty: number;
  readonly scale: number;
}

export interface ViewportInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export const MIN_HIT_TARGET_PX = 44;
export const SMALL_ROOM_LABEL_MIN_WIDTH_PX = 56;
export const SMALL_ROOM_LABEL_MIN_HEIGHT_PX = 24;
export const ROOM_FOCUS_MAX_ZOOM_MULTIPLIER = 2;
export const COMPONENT_FOCUS_MAX_ZOOM_MULTIPLIER = 2.6;
export const MIN_ZOOM_SCALE_MULTIPLIER = 0.5;
export const MAX_ZOOM_SCALE_MULTIPLIER = 8;

const FOCUS_BREATHING_RATIO = 0.86;
const MIN_SCALE_FLOOR = 1e-4;

export function computeFitTransform(params: {
  readonly containerWidth: number;
  readonly containerHeight: number;
  readonly planWidth: number;
  readonly planHeight: number;
  readonly normalizedBox?: NormalizedBoundingBox;
  readonly insets?: Partial<ViewportInsets>;
  readonly maxZoomMultiplier?: number;
}): ViewportTransform {
  const {
    containerWidth,
    containerHeight,
    planWidth,
    planHeight,
    normalizedBox,
    insets,
    maxZoomMultiplier,
  } = params;

  if (
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(containerHeight) ||
    !Number.isFinite(planWidth) ||
    !Number.isFinite(planHeight) ||
    containerWidth <= 0 ||
    containerHeight <= 0 ||
    planWidth <= 0 ||
    planHeight <= 0
  ) {
    return { tx: 0, ty: 0, scale: 1 };
  }

  const left = Math.max(0, insets?.left ?? 0);
  const right = Math.max(0, insets?.right ?? 0);
  const top = Math.max(0, insets?.top ?? 0);
  const bottom = Math.max(0, insets?.bottom ?? 0);

  const availWidth = Math.max(1, containerWidth - left - right);
  const availHeight = Math.max(1, containerHeight - top - bottom);

  const baseFitScale = Math.max(
    MIN_SCALE_FLOOR,
    Math.min(availWidth / planWidth, availHeight / planHeight),
  );

  if (normalizedBox === undefined) {
    const tx = left + (availWidth - planWidth * baseFitScale) / 2;
    const ty = top + (availHeight - planHeight * baseFitScale) / 2;
    return { tx, ty, scale: baseFitScale };
  }

  const boxWidthPx = Math.max(MIN_SCALE_FLOOR, normalizedBox.width) * planWidth;
  const boxHeightPx = Math.max(MIN_SCALE_FLOOR, normalizedBox.height) * planHeight;
  const rawScale = Math.min(
    (availWidth * FOCUS_BREATHING_RATIO) / boxWidthPx,
    (availHeight * FOCUS_BREATHING_RATIO) / boxHeightPx,
  );

  const maxAllowedScale =
    maxZoomMultiplier !== undefined && maxZoomMultiplier > 0
      ? baseFitScale * maxZoomMultiplier
      : baseFitScale * MAX_ZOOM_SCALE_MULTIPLIER;

  const scale = Math.max(MIN_SCALE_FLOOR, Math.min(rawScale, maxAllowedScale));
  const boxCenterX = ((normalizedBox.min_x + normalizedBox.max_x) / 2) * planWidth;
  const boxCenterY = ((normalizedBox.min_y + normalizedBox.max_y) / 2) * planHeight;
  const targetCenterX = left + availWidth / 2;
  const targetCenterY = top + availHeight / 2;

  return {
    tx: targetCenterX - boxCenterX * scale,
    ty: targetCenterY - boxCenterY * scale,
    scale,
  };
}

export function screenToNormalizedPoint(
  clientX: number,
  clientY: number,
  containerRect: DOMRect,
  transform: ViewportTransform,
  planWidth: number,
  planHeight: number,
): NormalizedPoint {
  if (planWidth <= 0 || planHeight <= 0 || transform.scale <= 0) {
    return [0, 0];
  }
  const localX = clientX - containerRect.left;
  const localY = clientY - containerRect.top;
  const planX = (localX - transform.tx) / transform.scale;
  const planY = (localY - transform.ty) / transform.scale;
  return [planX / planWidth, planY / planHeight];
}

export function normalizedBoxScreenSize(
  box: NormalizedBoundingBox,
  transform: ViewportTransform,
  planWidth: number,
  planHeight: number,
): { readonly width: number; readonly height: number } {
  const safeScale = Math.max(0, transform.scale);
  return {
    width: Math.max(0, box.width) * Math.max(0, planWidth) * safeScale,
    height: Math.max(0, box.height) * Math.max(0, planHeight) * safeScale,
  };
}

export function zoomTransformAroundPoint(
  transform: ViewportTransform,
  targetScale: number,
  focalLocalX: number,
  focalLocalY: number,
  minScale: number,
  maxScale: number,
): ViewportTransform {
  const clampedScale = Math.max(minScale, Math.min(maxScale, targetScale));
  const safeCurrentScale = Math.max(MIN_SCALE_FLOOR, transform.scale);
  const planX = (focalLocalX - transform.tx) / safeCurrentScale;
  const planY = (focalLocalY - transform.ty) / safeCurrentScale;
  return {
    tx: focalLocalX - planX * clampedScale,
    ty: focalLocalY - planY * clampedScale,
    scale: clampedScale,
  };
}

export function unionBoundingBoxes(
  boxes: readonly NormalizedBoundingBox[],
): NormalizedBoundingBox | undefined {
  if (boxes.length === 0) {
    return undefined;
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const box of boxes) {
    if (box.min_x < minX) minX = box.min_x;
    if (box.min_y < minY) minY = box.min_y;
    if (box.max_x > maxX) maxX = box.max_x;
    if (box.max_y > maxY) maxY = box.max_y;
  }

  return {
    min_x: minX,
    min_y: minY,
    max_x: maxX,
    max_y: maxY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

export function formatTransformCss(transform: ViewportTransform): string {
  return `translate3d(${transform.tx}px, ${transform.ty}px, 0) scale(${transform.scale})`;
}

export function findHitCandidatesAtPoint(
  regions: readonly Region[],
  localX: number,
  localY: number,
  transform: ViewportTransform,
  planWidth: number,
  planHeight: number,
  minHitPx: number = MIN_HIT_TARGET_PX,
): readonly Region[] {
  if (planWidth <= 0 || planHeight <= 0 || transform.scale <= 0) {
    return [];
  }
  const normalizedPoint: NormalizedPoint = [
    (localX - transform.tx) / transform.scale / planWidth,
    (localY - transform.ty) / transform.scale / planHeight,
  ];

  const hits: Array<{ readonly region: Region; readonly area: number }> = [];

  for (const region of regions) {
    if (region.polygon.length < 3) {
      continue;
    }
    const exactHit = pointInPolygon(normalizedPoint, region.polygon);
    let expandedHit = exactHit;

    if (!expandedHit) {
      const bbox = polygonBoundingBox(region.polygon);
      if (bbox !== null) {
        const minScreenX = bbox.min_x * planWidth * transform.scale + transform.tx;
        const maxScreenX = bbox.max_x * planWidth * transform.scale + transform.tx;
        const minScreenY = bbox.min_y * planHeight * transform.scale + transform.ty;
        const maxScreenY = bbox.max_y * planHeight * transform.scale + transform.ty;
        const width = maxScreenX - minScreenX;
        const height = maxScreenY - minScreenY;
        if (width < minHitPx || height < minHitPx) {
          const padX = Math.max(0, (minHitPx - width) / 2);
          const padY = Math.max(0, (minHitPx - height) / 2);
          if (
            localX >= minScreenX - padX &&
            localX <= maxScreenX + padX &&
            localY >= minScreenY - padY &&
            localY <= maxScreenY + padY
          ) {
            expandedHit = true;
          }
        }
      }
    }

    if (expandedHit) {
      hits.push({ region, area: polygonArea(region.polygon) });
    }
  }

  hits.sort((a, b) => {
    const diff = a.area - b.area;
    if (Math.abs(diff) > 1e-12) {
      return diff;
    }
    return a.region.id.localeCompare(b.region.id);
  });

  return hits.map((entry) => entry.region);
}

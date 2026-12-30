import {
  type EntityId,
  type NormalizedBoundingBox,
  type NormalizedPoint,
  pointInPolygon,
  polygonArea,
  polygonBoundingBox,
  polygonCentroid,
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
const SMALL_ROOM_LABEL_MIN_WIDTH_PX = 56;
const SMALL_ROOM_LABEL_MIN_HEIGHT_PX = 24;
const COMPONENT_LABEL_MIN_WIDTH_PX = 44;
const COMPONENT_LABEL_MIN_HEIGHT_PX = 22;
const COMPONENT_LABEL_ZOOM_MULTIPLIER = 1.65;
const ROOM_LABEL_MAX_CHARS = 18;
const COMPONENT_LABEL_MAX_CHARS = 14;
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

export interface LabelPillMetrics {
  readonly text: string;
  readonly width: number;
  readonly height: number;
  readonly rx: number;
}

export function getRegionLabelMetrics(label: string, kind: Region["kind"]): LabelPillMetrics {
  if (kind === "component") {
    const text =
      label.length <= COMPONENT_LABEL_MAX_CHARS
        ? label
        : `${label.slice(0, COMPONENT_LABEL_MAX_CHARS - 1)}…`;
    return {
      text,
      width: Math.max(40, Math.round(text.length * 6.4 + 14)),
      height: 17,
      rx: 8.5,
    };
  }
  const text =
    label.length <= ROOM_LABEL_MAX_CHARS ? label : `${label.slice(0, ROOM_LABEL_MAX_CHARS - 1)}…`;
  return {
    text,
    width: Math.max(44, text.length * 7 + 14),
    height: 22,
    rx: 4,
  };
}

export function computeRegionLabelAnchors(
  regions: readonly Region[],
  planWidth: number,
  planHeight: number,
): ReadonlyMap<EntityId, NormalizedPoint> {
  const componentCentroids: NormalizedPoint[] = [];
  for (const region of regions) {
    if (region.kind === "component") {
      componentCentroids.push(polygonCentroid(region.polygon));
    }
  }

  const anchors = new Map<EntityId, NormalizedPoint>();
  for (const region of regions) {
    const centroid = polygonCentroid(region.polygon);
    if (region.kind !== "room" || componentCentroids.length === 0) {
      anchors.set(region.id, centroid);
      continue;
    }

    const innerComponents = componentCentroids.filter((pt) => pointInPolygon(pt, region.polygon));
    if (innerComponents.length === 0) {
      anchors.set(region.id, centroid);
      continue;
    }

    const bbox = polygonBoundingBox(region.polygon);
    const midX = (bbox.min_x + bbox.max_x) / 2;
    const rawCandidates: readonly NormalizedPoint[] = [
      centroid,
      [midX, bbox.min_y + bbox.height * 0.22],
      [midX, bbox.max_y - bbox.height * 0.25],
      [bbox.min_x + bbox.width * 0.3, bbox.min_y + bbox.height * 0.25],
      [bbox.max_x - bbox.width * 0.3, bbox.min_y + bbox.height * 0.25],
      [bbox.min_x + bbox.width * 0.3, bbox.max_y - bbox.height * 0.25],
      [bbox.max_x - bbox.width * 0.3, bbox.max_y - bbox.height * 0.25],
    ];
    const candidates = rawCandidates.filter((pt) => pointInPolygon(pt, region.polygon));

    let bestPoint = centroid;
    let bestMinDist = -1;
    for (const cand of candidates) {
      let minDist = Number.POSITIVE_INFINITY;
      for (const comp of innerComponents) {
        const dist = Math.hypot((cand[0] - comp[0]) * planWidth, (cand[1] - comp[1]) * planHeight);
        if (dist < minDist) {
          minDist = dist;
        }
      }
      if (minDist > bestMinDist + 1) {
        bestMinDist = minDist;
        bestPoint = cand;
      }
    }
    anchors.set(region.id, bestPoint);
  }

  return anchors;
}

interface ScreenRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

function rectsOverlap(a: ScreenRect, b: ScreenRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export function computeVisibleLabelRegionIds(params: {
  readonly regions: readonly Region[];
  readonly transform: ViewportTransform;
  readonly baseFitScale: number;
  readonly planWidth: number;
  readonly planHeight: number;
  readonly focusKind: "none" | "room" | "component" | "item";
  readonly focusedRegionIds: ReadonlySet<EntityId>;
  readonly dimmedRegionIds?: ReadonlySet<EntityId>;
  readonly openCountByRegionId: Readonly<Record<EntityId, number>>;
  readonly anchorByRegionId: ReadonlyMap<EntityId, NormalizedPoint>;
}): ReadonlySet<EntityId> {
  const {
    regions,
    transform,
    baseFitScale,
    planWidth,
    planHeight,
    focusKind,
    focusedRegionIds,
    dimmedRegionIds,
    openCountByRegionId,
    anchorByRegionId,
  } = params;

  const zoomRatio = transform.scale / Math.max(MIN_SCALE_FLOOR, baseFitScale);

  interface Candidate {
    readonly region: Region;
    readonly isFocused: boolean;
    readonly isDimmed: boolean;
    readonly openCount: number;
    readonly area: number;
    readonly rect: ScreenRect;
  }

  const candidates: Candidate[] = [];
  const collisionPadPx = 2;

  for (const region of regions) {
    const isFocused = focusedRegionIds.has(region.id);
    const isDimmed = dimmedRegionIds?.has(region.id) === true;
    const bbox = polygonBoundingBox(region.polygon);
    const screenSize = normalizedBoxScreenSize(bbox, transform, planWidth, planHeight);

    let eligible = isFocused;
    if (!eligible) {
      if (region.kind === "room") {
        eligible =
          screenSize.width >= SMALL_ROOM_LABEL_MIN_WIDTH_PX &&
          screenSize.height >= SMALL_ROOM_LABEL_MIN_HEIGHT_PX;
      } else if (focusKind === "room") {
        eligible = true;
      } else {
        eligible =
          zoomRatio >= COMPONENT_LABEL_ZOOM_MULTIPLIER &&
          screenSize.width >= COMPONENT_LABEL_MIN_WIDTH_PX &&
          screenSize.height >= COMPONENT_LABEL_MIN_HEIGHT_PX;
      }
    }

    if (!eligible) {
      continue;
    }

    const anchor = anchorByRegionId.get(region.id) ?? polygonCentroid(region.polygon);
    const metrics = getRegionLabelMetrics(region.label, region.kind);
    const sx = anchor[0] * planWidth * transform.scale + transform.tx;
    const sy = anchor[1] * planHeight * transform.scale + transform.ty;
    const halfW = metrics.width / 2 + collisionPadPx;
    const halfH = metrics.height / 2 + collisionPadPx;

    candidates.push({
      region,
      isFocused,
      isDimmed,
      openCount: openCountByRegionId[region.id] ?? 0,
      area: polygonArea(region.polygon),
      rect: {
        left: sx - halfW,
        top: sy - halfH,
        right: sx + halfW,
        bottom: sy + halfH,
      },
    });
  }

  candidates.sort((a, b) => {
    if (a.isFocused !== b.isFocused) return a.isFocused ? -1 : 1;
    if (a.region.kind !== b.region.kind) return a.region.kind === "room" ? -1 : 1;
    if (a.openCount !== b.openCount) return b.openCount - a.openCount;
    if (Math.abs(a.area - b.area) > 1e-12) return b.area - a.area;
    return a.region.id.localeCompare(b.region.id);
  });

  const visible = new Set<EntityId>();
  const placedRoomRects: ScreenRect[] = [];
  const placedComponentRects: ScreenRect[] = [];

  for (const cand of candidates) {
    const mustKeep = cand.isFocused || cand.region.kind === "room";
    if (!mustKeep) {
      const collidesComponent = placedComponentRects.some((placed) =>
        rectsOverlap(placed, cand.rect),
      );
      const collidesRoom =
        focusKind !== "room" && placedRoomRects.some((placed) => rectsOverlap(placed, cand.rect));
      if (collidesComponent || collidesRoom) {
        continue;
      }
    }
    visible.add(cand.region.id);
    if (!cand.isDimmed) {
      if (cand.region.kind === "room") {
        placedRoomRects.push(cand.rect);
      } else {
        placedComponentRects.push(cand.rect);
      }
    }
  }

  return visible;
}

export function partitionRegionsByFocus(params: {
  readonly regions: readonly Region[];
  readonly hasExploreFocus: boolean;
  readonly focusKind: "none" | "room" | "component" | "item";
  readonly focusRegionId?: EntityId;
  readonly focusedComponentParentRoomId?: EntityId;
  readonly highlightedItemRegionIds: ReadonlySet<EntityId>;
}): {
  readonly backgroundRegions: readonly Region[];
  readonly foregroundRegions: readonly Region[];
  readonly dimmedRegionIds: ReadonlySet<EntityId>;
} {
  const {
    regions,
    hasExploreFocus,
    focusKind,
    focusRegionId,
    focusedComponentParentRoomId,
    highlightedItemRegionIds,
  } = params;
  if (!hasExploreFocus) {
    return { backgroundRegions: [], foregroundRegions: regions, dimmedRegionIds: new Set() };
  }
  const backgroundRegions: Region[] = [];
  const foregroundRegions: Region[] = [];
  const dimmedRegionIds = new Set<EntityId>();
  for (const region of regions) {
    const isForeground =
      focusKind === "room"
        ? region.id === focusRegionId || region.kind === "component"
        : focusKind === "component"
          ? region.id === focusRegionId || focusedComponentParentRoomId === region.id
          : focusKind === "item"
            ? highlightedItemRegionIds.has(region.id)
            : true;
    if (isForeground) {
      foregroundRegions.push(region);
    } else {
      backgroundRegions.push(region);
      dimmedRegionIds.add(region.id);
    }
  }
  return { backgroundRegions, foregroundRegions, dimmedRegionIds };
}

export function computeEditVisibleLabelRegionIds(params: {
  readonly regions: readonly Region[];
  readonly transform: ViewportTransform;
  readonly baseFitScale: number;
  readonly planWidth: number;
  readonly planHeight: number;
  readonly selectedRegionId: EntityId | null;
  readonly isInteracting: boolean;
}): ReadonlySet<EntityId> {
  const {
    regions,
    transform,
    baseFitScale,
    planWidth,
    planHeight,
    selectedRegionId,
    isInteracting,
  } = params;

  const visible = new Set<EntityId>();
  if (isInteracting) {
    return visible;
  }

  const zoomRatio = transform.scale / Math.max(MIN_SCALE_FLOOR, baseFitScale);

  for (const region of regions) {
    if (region.id === selectedRegionId) {
      visible.add(region.id);
      continue;
    }
    const bbox = polygonBoundingBox(region.polygon);
    const screenSize = normalizedBoxScreenSize(bbox, transform, planWidth, planHeight);
    if (region.kind === "room") {
      if (
        screenSize.width >= SMALL_ROOM_LABEL_MIN_WIDTH_PX &&
        screenSize.height >= SMALL_ROOM_LABEL_MIN_HEIGHT_PX
      ) {
        visible.add(region.id);
      }
    } else if (
      zoomRatio >= COMPONENT_LABEL_ZOOM_MULTIPLIER &&
      screenSize.width >= COMPONENT_LABEL_MIN_WIDTH_PX &&
      screenSize.height >= COMPONENT_LABEL_MIN_HEIGHT_PX
    ) {
      visible.add(region.id);
    }
  }

  return visible;
}

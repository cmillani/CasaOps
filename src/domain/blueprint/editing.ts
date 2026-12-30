import { validateNormalizedPolygon } from "../blueprintGeometry";
import { isOk } from "../result";
import type { NormalizedPoint } from "../types";

const AXIS_ALIGNED_EPS = 1e-6;
const SELF_TIE_BIAS = 1e-7;

export type SnapAxis = "x" | "y";
export type SnapSource = "self" | "neighbor";

export interface SnapGuide {
  readonly axis: SnapAxis;
  readonly value: number;
  readonly source: SnapSource;
}

export interface SnapResult {
  readonly point: NormalizedPoint;
  readonly guides: readonly SnapGuide[];
  readonly snappedX: boolean;
  readonly snappedY: boolean;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

export function clampNormalizedPoint(point: NormalizedPoint): NormalizedPoint {
  return [clamp01(point[0]), clamp01(point[1])];
}

function findBestAxisSnap(
  coord: number,
  tolerance: number,
  selfValues: readonly number[],
  neighborValues: readonly number[],
): { readonly value: number; readonly source: SnapSource } | null {
  if (tolerance <= 0) {
    return null;
  }
  let bestDist = tolerance;
  let best: { readonly value: number; readonly source: SnapSource } | null = null;

  for (const candidate of selfValues) {
    const dist = Math.abs(coord - candidate);
    if (dist <= bestDist) {
      bestDist = dist;
      best = { value: clamp01(candidate), source: "self" };
    }
  }

  for (const candidate of neighborValues) {
    const dist = Math.abs(coord - candidate);
    // Prefer self-alignment on ties
    const threshold = best?.source === "self" ? bestDist - SELF_TIE_BIAS : bestDist;
    if (dist < threshold || (best === null && dist <= bestDist)) {
      bestDist = dist;
      best = { value: clamp01(candidate), source: "neighbor" };
    }
  }

  return best;
}

export function snapPointToGeometry(params: {
  readonly point: NormalizedPoint;
  readonly selfReferencePoints: readonly NormalizedPoint[];
  readonly neighborPolygons: readonly (readonly NormalizedPoint[])[];
  readonly toleranceX: number;
  readonly toleranceY: number;
}): SnapResult {
  const { point, selfReferencePoints, neighborPolygons, toleranceX, toleranceY } = params;
  const clamped = clampNormalizedPoint(point);

  const selfXs: number[] = [];
  const selfYs: number[] = [];
  for (const [sx, sy] of selfReferencePoints) {
    selfXs.push(sx);
    selfYs.push(sy);
  }

  const neighborXs: number[] = [];
  const neighborYs: number[] = [];
  for (const poly of neighborPolygons) {
    for (const [nx, ny] of poly) {
      neighborXs.push(nx);
      neighborYs.push(ny);
    }
  }

  const snapX = findBestAxisSnap(clamped[0], toleranceX, selfXs, neighborXs);
  const snapY = findBestAxisSnap(clamped[1], toleranceY, selfYs, neighborYs);

  const guides: SnapGuide[] = [];
  if (snapX !== null) {
    guides.push({ axis: "x", value: snapX.value, source: snapX.source });
  }
  if (snapY !== null) {
    guides.push({ axis: "y", value: snapY.value, source: snapY.source });
  }

  return {
    point: [snapX?.value ?? clamped[0], snapY?.value ?? clamped[1]],
    guides,
    snappedX: snapX !== null,
    snappedY: snapY !== null,
  };
}

export function buildRectanglePolygon(
  cornerA: NormalizedPoint,
  cornerB: NormalizedPoint,
): readonly NormalizedPoint[] | null {
  const a = clampNormalizedPoint(cornerA);
  const b = clampNormalizedPoint(cornerB);
  const minX = Math.min(a[0], b[0]);
  const maxX = Math.max(a[0], b[0]);
  const minY = Math.min(a[1], b[1]);
  const maxY = Math.max(a[1], b[1]);
  const polygon: readonly NormalizedPoint[] = [
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
  ];
  const validation = validateNormalizedPolygon(polygon, "polygon");
  return isOk(validation) ? validation.value : null;
}

export function dragPolygonEdge(params: {
  readonly polygon: readonly NormalizedPoint[];
  readonly edgeIndex: number;
  readonly delta: NormalizedPoint;
  readonly neighborPolygons?: readonly (readonly NormalizedPoint[])[];
  readonly snap?: { readonly toleranceX: number; readonly toleranceY: number };
}): { readonly polygon: readonly NormalizedPoint[]; readonly guides: readonly SnapGuide[] } {
  const { polygon, edgeIndex, delta, neighborPolygons = [], snap } = params;
  const n = polygon.length;
  if (n < 3 || edgeIndex < 0 || edgeIndex >= n) {
    return { polygon, guides: [] };
  }
  const nextIndex = (edgeIndex + 1) % n;
  const a = polygon[edgeIndex];
  const b = polygon[nextIndex];
  if (a === undefined || b === undefined) {
    return { polygon, guides: [] };
  }

  const ex = b[0] - a[0];
  const ey = b[1] - a[1];
  const edgeLen = Math.hypot(ex, ey);
  if (edgeLen <= AXIS_ALIGNED_EPS) {
    return { polygon, guides: [] };
  }

  const nx = -ey / edgeLen;
  const ny = ex / edgeLen;
  const proj = delta[0] * nx + delta[1] * ny;
  let moveX = proj * nx;
  let moveY = proj * ny;

  // Clamp parallel motion so both endpoints stay inside [0, 1]
  const clampFactor = (coordA: number, coordB: number, move: number): number => {
    if (move > 0) {
      return Math.min(move, 1 - Math.max(coordA, coordB));
    }
    if (move < 0) {
      return Math.max(move, -Math.min(coordA, coordB));
    }
    return 0;
  };

  const isHorizontal = Math.abs(ey) <= AXIS_ALIGNED_EPS;
  const isVertical = Math.abs(ex) <= AXIS_ALIGNED_EPS;
  const guides: SnapGuide[] = [];

  if (isHorizontal) {
    moveX = 0;
    moveY = clampFactor(a[1], b[1], moveY);
    if (snap !== undefined) {
      const targetY = clamp01(a[1] + moveY);
      const selfYs: number[] = [];
      for (let i = 0; i < n; i += 1) {
        if (i !== edgeIndex && i !== nextIndex) {
          const pt = polygon[i];
          if (pt !== undefined) selfYs.push(pt[1]);
        }
      }
      const neighborYs: number[] = [];
      for (const poly of neighborPolygons) {
        for (const [, py] of poly) {
          neighborYs.push(py);
        }
      }
      const snapped = findBestAxisSnap(targetY, snap.toleranceY, selfYs, neighborYs);
      if (snapped !== null) {
        moveY = snapped.value - a[1];
        guides.push({ axis: "y", value: snapped.value, source: snapped.source });
      }
    }
  } else if (isVertical) {
    moveY = 0;
    moveX = clampFactor(a[0], b[0], moveX);
    if (snap !== undefined) {
      const targetX = clamp01(a[0] + moveX);
      const selfXs: number[] = [];
      for (let i = 0; i < n; i += 1) {
        if (i !== edgeIndex && i !== nextIndex) {
          const pt = polygon[i];
          if (pt !== undefined) selfXs.push(pt[0]);
        }
      }
      const neighborXs: number[] = [];
      for (const poly of neighborPolygons) {
        for (const [px] of poly) {
          neighborXs.push(px);
        }
      }
      const snapped = findBestAxisSnap(targetX, snap.toleranceX, selfXs, neighborXs);
      if (snapped !== null) {
        moveX = snapped.value - a[0];
        guides.push({ axis: "x", value: snapped.value, source: snapped.source });
      }
    }
  } else {
    // Diagonal edge: clamp scalar offset t along normal so both endpoints stay inside [0, 1]
    let minT = Number.NEGATIVE_INFINITY;
    let maxT = Number.POSITIVE_INFINITY;
    for (const [px, py] of [a, b] as const) {
      if (Math.abs(nx) > AXIS_ALIGNED_EPS) {
        const t0 = (0 - px) / nx;
        const t1 = (1 - px) / nx;
        minT = Math.max(minT, Math.min(t0, t1));
        maxT = Math.min(maxT, Math.max(t0, t1));
      }
      if (Math.abs(ny) > AXIS_ALIGNED_EPS) {
        const t0 = (0 - py) / ny;
        const t1 = (1 - py) / ny;
        minT = Math.max(minT, Math.min(t0, t1));
        maxT = Math.min(maxT, Math.max(t0, t1));
      }
    }
    const clampedProj = Math.max(minT, Math.min(maxT, proj));
    moveX = clampedProj * nx;
    moveY = clampedProj * ny;
  }

  const nextPolygon = polygon.map((pt, idx): NormalizedPoint => {
    if (idx === edgeIndex || idx === nextIndex) {
      return [clamp01(pt[0] + moveX), clamp01(pt[1] + moveY)];
    }
    return pt;
  });

  return { polygon: nextPolygon, guides };
}

export function insertPolygonVertexAtEdgeMidpoint(
  polygon: readonly NormalizedPoint[],
  edgeIndex: number,
): readonly NormalizedPoint[] {
  const n = polygon.length;
  if (n < 3 || edgeIndex < 0 || edgeIndex >= n) {
    return polygon;
  }
  const a = polygon[edgeIndex];
  const b = polygon[(edgeIndex + 1) % n];
  if (a === undefined || b === undefined) {
    return polygon;
  }
  const midpoint: NormalizedPoint = [clamp01((a[0] + b[0]) / 2), clamp01((a[1] + b[1]) / 2)];
  return [...polygon.slice(0, edgeIndex + 1), midpoint, ...polygon.slice(edgeIndex + 1)];
}

export function removePolygonVertex(
  polygon: readonly NormalizedPoint[],
  vertexIndex: number,
): readonly NormalizedPoint[] | null {
  const n = polygon.length;
  if (n <= 3 || vertexIndex < 0 || vertexIndex >= n) {
    return null;
  }
  const candidate = [...polygon.slice(0, vertexIndex), ...polygon.slice(vertexIndex + 1)];
  const validation = validateNormalizedPolygon(candidate, "polygon");
  return isOk(validation) ? validation.value : null;
}

export function nudgePolygonVertex(
  polygon: readonly NormalizedPoint[],
  vertexIndex: number,
  dx: number,
  dy: number,
): readonly NormalizedPoint[] {
  if (vertexIndex < 0 || vertexIndex >= polygon.length) {
    return polygon;
  }
  return polygon.map(
    (pt, idx): NormalizedPoint =>
      idx === vertexIndex ? [clamp01(pt[0] + dx), clamp01(pt[1] + dy)] : pt,
  );
}

export function translatePolygonClamped(
  polygon: readonly NormalizedPoint[],
  dx: number,
  dy: number,
): readonly NormalizedPoint[] {
  if (polygon.length === 0) {
    return polygon;
  }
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
  return polygon.map(([x, y]): NormalizedPoint => [clamp01(x + clampedDx), clamp01(y + clampedDy)]);
}

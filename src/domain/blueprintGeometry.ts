import { err, ok, type Result } from "./result";
import type { GraphValidationIssue, NormalizedPoint } from "./types";

export const MIN_POLYGON_AREA = 1e-6;

const GEOMETRY_EPS = 1e-12;

export interface NormalizedBoundingBox {
  readonly min_x: number;
  readonly min_y: number;
  readonly max_x: number;
  readonly max_y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Shared label normalization helper: Unicode NFKD, strip combining diacritics,
 * lowercase, trim, and collapse internal whitespace.
 */
export function normalizeLabel(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

function orient(a: NormalizedPoint, b: NormalizedPoint, c: NormalizedPoint): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function pointsEqual(a: NormalizedPoint, b: NormalizedPoint): boolean {
  return Math.abs(a[0] - b[0]) <= GEOMETRY_EPS && Math.abs(a[1] - b[1]) <= GEOMETRY_EPS;
}

function isPointOnSegment(
  point: NormalizedPoint,
  segStart: NormalizedPoint,
  segEnd: NormalizedPoint,
): boolean {
  if (Math.abs(orient(segStart, segEnd, point)) > GEOMETRY_EPS) {
    return false;
  }
  const minX = Math.min(segStart[0], segEnd[0]) - GEOMETRY_EPS;
  const maxX = Math.max(segStart[0], segEnd[0]) + GEOMETRY_EPS;
  const minY = Math.min(segStart[1], segEnd[1]) - GEOMETRY_EPS;
  const maxY = Math.max(segStart[1], segEnd[1]) + GEOMETRY_EPS;
  return point[0] >= minX && point[0] <= maxX && point[1] >= minY && point[1] <= maxY;
}

function segmentsIntersect(
  a: NormalizedPoint,
  b: NormalizedPoint,
  c: NormalizedPoint,
  d: NormalizedPoint,
): boolean {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);

  if (
    ((o1 > GEOMETRY_EPS && o2 < -GEOMETRY_EPS) || (o1 < -GEOMETRY_EPS && o2 > GEOMETRY_EPS)) &&
    ((o3 > GEOMETRY_EPS && o4 < -GEOMETRY_EPS) || (o3 < -GEOMETRY_EPS && o4 > GEOMETRY_EPS))
  ) {
    return true;
  }

  if (Math.abs(o1) <= GEOMETRY_EPS && isPointOnSegment(c, a, b)) return true;
  if (Math.abs(o2) <= GEOMETRY_EPS && isPointOnSegment(d, a, b)) return true;
  if (Math.abs(o3) <= GEOMETRY_EPS && isPointOnSegment(a, c, d)) return true;
  if (Math.abs(o4) <= GEOMETRY_EPS && isPointOnSegment(b, c, d)) return true;

  return false;
}

export function polygonSignedArea(polygon: readonly NormalizedPoint[]): number {
  const n = polygon.length;
  if (n < 3) {
    return 0;
  }
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const curr = polygon[i];
    const next = polygon[(i + 1) % n];
    if (curr === undefined || next === undefined) {
      continue;
    }
    sum += curr[0] * next[1] - next[0] * curr[1];
  }
  return sum / 2;
}

export function polygonArea(polygon: readonly NormalizedPoint[]): number {
  return Math.abs(polygonSignedArea(polygon));
}

export function isSimplePolygon(polygon: readonly NormalizedPoint[]): boolean {
  const n = polygon.length;
  if (n < 3) {
    return false;
  }

  for (let i = 0; i < n; i += 1) {
    const p = polygon[i];
    if (p === undefined || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
      return false;
    }
  }

  // Reject duplicate or pinched vertices (covers zero-length edges too)
  for (let i = 0; i < n; i += 1) {
    const pi = polygon[i];
    if (pi === undefined) return false;
    for (let j = i + 1; j < n; j += 1) {
      const pj = polygon[j];
      if (pj === undefined || pointsEqual(pi, pj)) {
        return false;
      }
    }
  }

  // Reject adjacent-edge fold-back spikes (180-degree retracing)
  for (let i = 0; i < n; i += 1) {
    const prev = polygon[(i - 1 + n) % n];
    const curr = polygon[i];
    const next = polygon[(i + 1) % n];
    if (prev === undefined || curr === undefined || next === undefined) {
      return false;
    }
    if (Math.abs(orient(prev, curr, next)) <= GEOMETRY_EPS) {
      const dot =
        (prev[0] - curr[0]) * (next[0] - curr[0]) + (prev[1] - curr[1]) * (next[1] - curr[1]);
      if (dot > GEOMETRY_EPS) {
        return false;
      }
    }
  }

  // Reject any intersection or touching between non-adjacent edges
  for (let i = 0; i < n; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % n];
    if (a === undefined || b === undefined) return false;
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) {
        continue; // adjacent closing edge
      }
      const c = polygon[j];
      const d = polygon[(j + 1) % n];
      if (c === undefined || d === undefined) return false;
      if (segmentsIntersect(a, b, c, d)) {
        return false;
      }
    }
  }

  return true;
}

export function validateNormalizedPolygon(
  polygon: unknown,
  path: string,
): Result<readonly NormalizedPoint[], readonly GraphValidationIssue[]> {
  if (!Array.isArray(polygon)) {
    return err([
      {
        code: "INVALID_POLYGON",
        path,
        message: `Polygon at "${path}" must be an array of normalized [x, y] points.`,
      },
    ]);
  }

  const issues: GraphValidationIssue[] = [];
  if (polygon.length < 3) {
    issues.push({
      code: "INVALID_POLYGON",
      path,
      message: `Polygon at "${path}" must contain at least 3 points.`,
    });
  }

  const points: NormalizedPoint[] = [];
  for (const [idx, rawPoint] of polygon.entries()) {
    const pointPath = `${path}[${idx}]`;
    if (!Array.isArray(rawPoint) || rawPoint.length !== 2) {
      issues.push({
        code: "INVALID_POLYGON",
        path: pointPath,
        message: `Point at "${pointPath}" must be a [x, y] tuple.`,
      });
      continue;
    }

    const x: unknown = rawPoint[0];
    const y: unknown = rawPoint[1];
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      x < 0 ||
      x > 1 ||
      y < 0 ||
      y > 1
    ) {
      issues.push({
        code: "INVALID_POLYGON",
        path: pointPath,
        message: `Point at "${pointPath}" coordinates must be finite numbers in [0, 1].`,
      });
      continue;
    }

    points.push([x, y]);
  }

  if (issues.length === 0) {
    if (!isSimplePolygon(points)) {
      issues.push({
        code: "INVALID_POLYGON",
        path,
        message: `Polygon at "${path}" must be simple (non self-intersecting).`,
      });
    } else if (polygonArea(points) <= MIN_POLYGON_AREA) {
      issues.push({
        code: "INVALID_POLYGON",
        path,
        message: `Polygon at "${path}" must have area greater than ${MIN_POLYGON_AREA}.`,
      });
    }
  }

  if (issues.length > 0) {
    return err(issues);
  }

  return ok(points);
}

export function polygonCentroid(polygon: readonly NormalizedPoint[]): NormalizedPoint {
  const n = polygon.length;
  if (n === 0) {
    return [0, 0];
  }

  const signedArea = polygonSignedArea(polygon);
  if (Math.abs(signedArea) <= GEOMETRY_EPS) {
    let sumX = 0;
    let sumY = 0;
    for (const [x, y] of polygon) {
      sumX += x;
      sumY += y;
    }
    return [sumX / n, sumY / n];
  }

  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i += 1) {
    const curr = polygon[i];
    const next = polygon[(i + 1) % n];
    if (curr === undefined || next === undefined) {
      continue;
    }
    const cross = curr[0] * next[1] - next[0] * curr[1];
    cx += (curr[0] + next[0]) * cross;
    cy += (curr[1] + next[1]) * cross;
  }

  const factor = 1 / (6 * signedArea);
  return [cx * factor, cy * factor];
}

export function pointInPolygon(
  point: NormalizedPoint,
  polygon: readonly NormalizedPoint[],
): boolean {
  const n = polygon.length;
  if (n < 3) {
    return false;
  }

  // Inclusive boundary check
  for (let i = 0; i < n; i += 1) {
    const curr = polygon[i];
    const next = polygon[(i + 1) % n];
    if (curr !== undefined && next !== undefined && isPointOnSegment(point, curr, next)) {
      return true;
    }
  }

  let inside = false;
  const [px, py] = point;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const pi = polygon[i];
    const pj = polygon[j];
    if (pi === undefined || pj === undefined) {
      continue;
    }
    const [xi, yi] = pi;
    const [xj, yj] = pj;
    const intersects = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) {
      inside = !inside;
    }
  }

  return inside;
}

export function polygonBoundingBox(polygon: readonly NormalizedPoint[]): NormalizedBoundingBox {
  if (polygon.length === 0) {
    return {
      min_x: 0,
      min_y: 0,
      max_x: 0,
      max_y: 0,
      width: 0,
      height: 0,
    };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [x, y] of polygon) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }

  return {
    min_x: minX,
    min_y: minY,
    max_x: maxX,
    max_y: maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

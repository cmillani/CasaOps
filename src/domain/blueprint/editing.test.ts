import { describe, expect, it } from "vitest";
import type { NormalizedPoint } from "../types";
import {
  buildRectanglePolygon,
  dragPolygonEdge,
  insertPolygonVertexAtEdgeMidpoint,
  nudgePolygonVertex,
  removePolygonVertex,
  snapPointToGeometry,
  translatePolygonClamped,
} from "./editing";

describe("blueprint editing pure geometry (#146, #100)", () => {
  describe("snapPointToGeometry", () => {
    it("snaps X and Y independently to sibling vertices (90-degree orthogonal alignment)", () => {
      const res = snapPointToGeometry({
        point: [0.405, 0.096],
        selfReferencePoints: [
          [0.1, 0.1],
          [0.4, 0.4],
        ],
        neighborPolygons: [],
        toleranceX: 0.015,
        toleranceY: 0.015,
      });

      expect(res.point[0]).toBeCloseTo(0.4, 6);
      expect(res.point[1]).toBeCloseTo(0.1, 6);
      expect(res.snappedX).toBe(true);
      expect(res.snappedY).toBe(true);
      expect(res.guides).toEqual([
        { axis: "x", value: 0.4, source: "self" },
        { axis: "y", value: 0.1, source: "self" },
      ]);
    });

    it("snaps to neighboring region vertices for shared walls and prefers self on tie", () => {
      const neighbor: readonly NormalizedPoint[] = [
        [0.48, 0.1],
        [0.8, 0.1],
        [0.8, 0.5],
        [0.48, 0.5],
      ];
      const res = snapPointToGeometry({
        point: [0.476, 0.104],
        selfReferencePoints: [[0.1, 0.1]],
        neighborPolygons: [neighbor],
        toleranceX: 0.01,
        toleranceY: 0.01,
      });

      expect(res.point[0]).toBeCloseTo(0.48, 6);
      expect(res.point[1]).toBeCloseTo(0.1, 6);
      expect(res.guides).toEqual([
        { axis: "x", value: 0.48, source: "neighbor" },
        { axis: "y", value: 0.1, source: "self" },
      ]);
    });

    it("leaves point untouched (clamped to [0, 1]) when outside snap tolerance", () => {
      const res = snapPointToGeometry({
        point: [1.05, -0.02],
        selfReferencePoints: [[0.5, 0.5]],
        neighborPolygons: [],
        toleranceX: 0.01,
        toleranceY: 0.01,
      });

      expect(res.point).toEqual([1, 0]);
      expect(res.snappedX).toBe(false);
      expect(res.snappedY).toBe(false);
      expect(res.guides).toEqual([]);
    });
  });

  describe("buildRectanglePolygon (#100)", () => {
    it("normalizes any diagonal corner order into a clockwise 4-vertex polygon clamped to [0, 1]", () => {
      const poly = buildRectanglePolygon([0.6, 0.5], [0.2, 0.15]);
      expect(poly).toEqual([
        [0.2, 0.15],
        [0.6, 0.15],
        [0.6, 0.5],
        [0.2, 0.5],
      ]);

      const clamped = buildRectanglePolygon([-0.1, -0.2], [1.2, 0.3]);
      expect(clamped).toEqual([
        [0, 0],
        [1, 0],
        [1, 0.3],
        [0, 0.3],
      ]);
    });

    it("returns null for degenerate or tiny rectangles", () => {
      expect(buildRectanglePolygon([0.2, 0.2], [0.2, 0.5])).toBeNull();
      expect(buildRectanglePolygon([0.2, 0.2], [0.2001, 0.2001])).toBeNull();
    });
  });

  describe("dragPolygonEdge", () => {
    const rect: readonly NormalizedPoint[] = [
      [0.1, 0.1],
      [0.4, 0.1],
      [0.4, 0.4],
      [0.1, 0.4],
    ];

    it("slides a vertical edge strictly horizontally and clamps within [0, 1]", () => {
      const res = dragPolygonEdge({
        polygon: rect,
        edgeIndex: 1, // right wall: (0.4, 0.1) -> (0.4, 0.4)
        delta: [0.05, 0.2], // perpendicular component is +0.05 in X; Y component ignored
      });
      expect(res.polygon[1]?.[0]).toBeCloseTo(0.45, 6);
      expect(res.polygon[1]?.[1]).toBeCloseTo(0.1, 6);
      expect(res.polygon[2]?.[0]).toBeCloseTo(0.45, 6);
      expect(res.polygon[2]?.[1]).toBeCloseTo(0.4, 6);

      const clamped = dragPolygonEdge({
        polygon: rect,
        edgeIndex: 1,
        delta: [0.9, 0],
      });
      expect(clamped.polygon[1]?.[0]).toBeCloseTo(1, 6);
      expect(clamped.polygon[2]?.[0]).toBeCloseTo(1, 6);
    });

    it("slides a horizontal edge strictly vertically and snaps to a neighbor wall", () => {
      const neighbor: readonly NormalizedPoint[] = [
        [0.5, 0.12],
        [0.8, 0.12],
        [0.8, 0.4],
        [0.5, 0.4],
      ];
      const res = dragPolygonEdge({
        polygon: rect,
        edgeIndex: 0, // top wall: y = 0.1 -> moving by +0.016 -> 0.116 -> snaps to 0.12
        delta: [0.04, 0.016],
        neighborPolygons: [neighbor],
        snap: { toleranceX: 0.01, toleranceY: 0.01 },
      });

      expect(res.polygon[0]?.[1]).toBeCloseTo(0.12, 6);
      expect(res.polygon[1]?.[1]).toBeCloseTo(0.12, 6);
      expect(res.guides).toEqual([{ axis: "y", value: 0.12, source: "neighbor" }]);
    });

    it("slides a diagonal edge along its unit normal and guards out-of-range edge indices", () => {
      const tri: readonly NormalizedPoint[] = [
        [0.2, 0.2],
        [0.6, 0.6],
        [0.2, 0.6],
      ];
      const res = dragPolygonEdge({
        polygon: tri,
        edgeIndex: 0, // diagonal from (0.2,0.2) to (0.6,0.6), normal is (-1/sqrt2, 1/sqrt2)
        delta: [0.1, -0.1],
      });
      expect(res.polygon[0]?.[0]).toBeCloseTo(0.3, 6);
      expect(res.polygon[0]?.[1]).toBeCloseTo(0.1, 6);
      expect(res.polygon[1]?.[0]).toBeCloseTo(0.7, 6);
      expect(res.polygon[1]?.[1]).toBeCloseTo(0.5, 6);

      const invalid = dragPolygonEdge({ polygon: tri, edgeIndex: 99, delta: [0.1, 0.1] });
      expect(invalid.polygon).toEqual(tri);
      expect(invalid.guides).toEqual([]);
    });
  });

  describe("insertPolygonVertexAtEdgeMidpoint & removePolygonVertex", () => {
    const rect: readonly NormalizedPoint[] = [
      [0.1, 0.1],
      [0.5, 0.1],
      [0.5, 0.5],
      [0.1, 0.5],
    ];

    it("inserts a vertex at the exact midpoint of any edge including closing edge", () => {
      const inserted = insertPolygonVertexAtEdgeMidpoint(rect, 3);
      expect(inserted).toHaveLength(5);
      expect(inserted[4]).toEqual([0.1, 0.3]);

      expect(insertPolygonVertexAtEdgeMidpoint(rect, -1)).toEqual(rect);
    });

    it("removes a vertex when >= 4 vertices remain valid, and refuses <= 3 vertices or invalid removal", () => {
      const fivePt: readonly NormalizedPoint[] = [
        [0.1, 0.1],
        [0.3, 0.1],
        [0.5, 0.1],
        [0.5, 0.5],
        [0.1, 0.5],
      ];
      const removed = removePolygonVertex(fivePt, 1);
      expect(removed).toEqual(rect);

      // Triangle cannot remove a vertex
      const tri: readonly NormalizedPoint[] = [
        [0.1, 0.1],
        [0.5, 0.1],
        [0.5, 0.5],
      ];
      expect(removePolygonVertex(tri, 0)).toBeNull();
      expect(removePolygonVertex(fivePt, 99)).toBeNull();
    });
  });

  describe("nudgePolygonVertex & translatePolygonClamped", () => {
    const rect: readonly NormalizedPoint[] = [
      [0.1, 0.1],
      [0.4, 0.1],
      [0.4, 0.4],
      [0.1, 0.4],
    ];

    it("nudges a single vertex clamped to [0, 1] and ignores out-of-range index", () => {
      const nudged = nudgePolygonVertex(rect, 0, -0.2, 0.05);
      expect(nudged[0]?.[0]).toBeCloseTo(0, 6);
      expect(nudged[0]?.[1]).toBeCloseTo(0.15, 6);
      expect(nudged[1]).toEqual([0.4, 0.1]);
      expect(nudgePolygonVertex(rect, 99, 0.1, 0.1)).toEqual(rect);
    });

    it("snaps a vertical edge to a neighbor vertical wall", () => {
      const neighbor: readonly NormalizedPoint[] = [
        [0.45, 0.1],
        [0.8, 0.1],
        [0.8, 0.4],
        [0.45, 0.4],
      ];
      const res = dragPolygonEdge({
        polygon: rect,
        edgeIndex: 1,
        delta: [0.046, 0],
        neighborPolygons: [neighbor],
        snap: { toleranceX: 0.01, toleranceY: 0.01 },
      });
      expect(res.polygon[1]?.[0]).toBeCloseTo(0.45, 6);
      expect(res.polygon[2]?.[0]).toBeCloseTo(0.45, 6);
      expect(res.guides).toEqual([{ axis: "x", value: 0.45, source: "neighbor" }]);
    });

    it("translates entire polygon rigidly clamped to [0, 1]", () => {
      const moved = translatePolygonClamped(rect, 0.8, -0.5);
      expect(moved[0]?.[0]).toBeCloseTo(0.7, 6);
      expect(moved[0]?.[1]).toBeCloseTo(0, 6);
      expect(moved[2]?.[0]).toBeCloseTo(1, 6);
      expect(moved[2]?.[1]).toBeCloseTo(0.3, 6);
      expect(translatePolygonClamped([], 0.1, 0.1)).toEqual([]);
    });
  });
});

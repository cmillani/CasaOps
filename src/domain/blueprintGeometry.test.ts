import { describe, expect, it } from "vitest";
import {
  isSimplePolygon,
  MIN_POLYGON_AREA,
  normalizeLabel,
  pointInPolygon,
  polygonArea,
  polygonBoundingBox,
  polygonCentroid,
  polygonSignedArea,
  validateNormalizedPolygon,
} from "./blueprintGeometry";
import type { NormalizedPoint } from "./types";

describe("blueprintGeometry", () => {
  describe("normalizeLabel", () => {
    it("normalizes Unicode NFKD, strips diacritics, lowercases, trims, and collapses whitespace", () => {
      expect(normalizeLabel("  Café   Château\t\n1  ")).toBe("cafe chateau 1");
      expect(normalizeLabel("São Paulo — Bath 1")).toBe("sao paulo — bath 1");
      expect(normalizeLabel("KITCHEN")).toBe("kitchen");
      expect(normalizeLabel("   ")).toBe("");
      expect(normalizeLabel("e\u0301clair")).toBe("eclair");
    });
  });

  describe("polygonSignedArea and polygonArea", () => {
    const unitSquareCcw: readonly NormalizedPoint[] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    const unitSquareCw: readonly NormalizedPoint[] = [
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 0],
    ];
    const lShape: readonly NormalizedPoint[] = [
      [0, 0],
      [0.6, 0],
      [0.6, 0.2],
      [0.2, 0.2],
      [0.2, 0.6],
      [0, 0.6],
    ];

    it("computes signed area and positive area for convex and concave polygons", () => {
      expect(polygonSignedArea(unitSquareCcw)).toBeCloseTo(1, 10);
      expect(polygonSignedArea(unitSquareCw)).toBeCloseTo(-1, 10);
      expect(polygonArea(unitSquareCcw)).toBeCloseTo(1, 10);
      expect(polygonArea(unitSquareCw)).toBeCloseTo(1, 10);
      // L-shape area: 0.6*0.2 + 0.2*0.4 = 0.12 + 0.08 = 0.2
      expect(polygonArea(lShape)).toBeCloseTo(0.2, 10);
    });

    it("returns 0 for polygons with fewer than 3 points", () => {
      expect(polygonSignedArea([])).toBe(0);
      expect(
        polygonSignedArea([
          [0, 0],
          [1, 1],
        ]),
      ).toBe(0);
      expect(polygonArea([[0.5, 0.5]])).toBe(0);
    });
  });

  describe("isSimplePolygon", () => {
    it("accepts convex and concave simple polygons", () => {
      expect(
        isSimplePolygon([
          [0.1, 0.1],
          [0.5, 0.1],
          [0.5, 0.5],
          [0.1, 0.5],
        ]),
      ).toBe(true);
      expect(
        isSimplePolygon([
          [0, 0],
          [0.6, 0],
          [0.6, 0.2],
          [0.2, 0.2],
          [0.2, 0.6],
          [0, 0.6],
        ]),
      ).toBe(true);
      // Collinear midpoint along an edge going forward is still non-self-intersecting
      expect(
        isSimplePolygon([
          [0, 0],
          [0.5, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ]),
      ).toBe(true);
    });

    it("rejects self-intersecting bowties, pinched vertices, fold-backs, collinear lines, and <3 points", () => {
      // Bowtie (figure-8)
      expect(
        isSimplePolygon([
          [0, 0],
          [1, 1],
          [1, 0],
          [0, 1],
        ]),
      ).toBe(false);
      // Pinched duplicate vertex
      expect(
        isSimplePolygon([
          [0, 0],
          [0.5, 0],
          [0.5, 0.5],
          [0, 0.5],
          [0.5, 0.5],
          [0, 1],
        ]),
      ).toBe(false);
      // Edge touches non-adjacent vertex
      expect(
        isSimplePolygon([
          [0, 0],
          [1, 0],
          [1, 1],
          [0.5, 0],
          [0, 1],
        ]),
      ).toBe(false);
      // Fold-back spike on adjacent edges
      expect(
        isSimplePolygon([
          [0, 0],
          [0.8, 0],
          [0.4, 0],
          [0, 0.8],
        ]),
      ).toBe(false);
      // Collinear degenerate line
      expect(
        isSimplePolygon([
          [0, 0],
          [0.5, 0.5],
          [1, 1],
        ]),
      ).toBe(false);
      // Too few points
      expect(
        isSimplePolygon([
          [0, 0],
          [1, 0],
        ]),
      ).toBe(false);
      // Non-finite coordinates
      expect(
        isSimplePolygon([
          [0, 0],
          [Number.NaN, 0],
          [0, 1],
        ]),
      ).toBe(false);
    });
  });

  describe("validateNormalizedPolygon", () => {
    it("accepts valid normalized convex and concave polygons including boundary [0, 1]", () => {
      const square: readonly NormalizedPoint[] = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ];
      const res = validateNormalizedPolygon(square, "regions[0].polygon");
      expect(res).toEqual({ ok: true, value: square });
    });

    it("rejects non-arrays, <3 vertices, malformed points, and out-of-range coordinates with INVALID_POLYGON", () => {
      const nonArray = validateNormalizedPolygon("not-a-polygon", "regions[0].polygon");
      expect(nonArray.ok).toBe(false);
      if (!nonArray.ok) {
        expect(nonArray.error[0]?.code).toBe("INVALID_POLYGON");
        expect(nonArray.error[0]?.path).toBe("regions[0].polygon");
      }

      const tooFew = validateNormalizedPolygon(
        [
          [0, 0],
          [1, 1],
        ],
        "regions[0].polygon",
      );
      expect(tooFew.ok).toBe(false);
      if (!tooFew.ok) {
        expect(tooFew.error[0]?.code).toBe("INVALID_POLYGON");
      }

      const badPoints = validateNormalizedPolygon(
        [[-0.1, 0], [0.5, 1.2], [Number.NaN, 0.5], "bad"],
        "regions[1].polygon",
      );
      expect(badPoints.ok).toBe(false);
      if (!badPoints.ok) {
        expect(badPoints.error.every((issue) => issue.code === "INVALID_POLYGON")).toBe(true);
        expect(badPoints.error.map((issue) => issue.path)).toEqual([
          "regions[1].polygon[0]",
          "regions[1].polygon[1]",
          "regions[1].polygon[2]",
          "regions[1].polygon[3]",
        ]);
      }
    });

    it("rejects self-intersecting and degenerate tiny-area polygons (<= MIN_POLYGON_AREA)", () => {
      expect(MIN_POLYGON_AREA).toBe(1e-6);

      const bowtie = validateNormalizedPolygon(
        [
          [0, 0],
          [1, 1],
          [1, 0],
          [0, 1],
        ],
        "regions[0].polygon",
      );
      expect(bowtie.ok).toBe(false);
      if (!bowtie.ok) {
        expect(bowtie.error[0]?.code).toBe("INVALID_POLYGON");
        expect(bowtie.error[0]?.path).toBe("regions[0].polygon");
      }

      // Area = 0.5 * 0.001 * 0.001 = 5e-7 <= 1e-6
      const tiny = validateNormalizedPolygon(
        [
          [0.1, 0.1],
          [0.101, 0.1],
          [0.1, 0.101],
        ],
        "regions[2].polygon",
      );
      expect(tiny.ok).toBe(false);
      if (!tiny.ok) {
        expect(tiny.error[0]?.code).toBe("INVALID_POLYGON");
        expect(tiny.error[0]?.path).toBe("regions[2].polygon");
      }
    });
  });

  describe("polygonCentroid", () => {
    it("computes exact area-weighted centroid independent of winding order", () => {
      const square: readonly NormalizedPoint[] = [
        [0.2, 0.4],
        [0.6, 0.4],
        [0.6, 0.8],
        [0.2, 0.8],
      ];
      const [cx, cy] = polygonCentroid(square);
      expect(cx).toBeCloseTo(0.4, 10);
      expect(cy).toBeCloseTo(0.6, 10);

      const [rcx, rcy] = polygonCentroid([...square].reverse());
      expect(rcx).toBeCloseTo(0.4, 10);
      expect(rcy).toBeCloseTo(0.6, 10);

      // L-shape: bottom rect [0..0.6]x[0..0.2] (area 0.12, centroid (0.3, 0.1))
      //        + top rect [0..0.2]x[0.2..0.6] (area 0.08, centroid (0.1, 0.4))
      // combined centroid: x = (0.12*0.3 + 0.08*0.1)/0.2 = 0.22, y = (0.12*0.1 + 0.08*0.4)/0.2 = 0.22
      const lShape: readonly NormalizedPoint[] = [
        [0, 0],
        [0.6, 0],
        [0.6, 0.2],
        [0.2, 0.2],
        [0.2, 0.6],
        [0, 0.6],
      ];
      const [lx, ly] = polygonCentroid(lShape);
      expect(lx).toBeCloseTo(0.22, 10);
      expect(ly).toBeCloseTo(0.22, 10);
    });

    it("falls back safely on degenerate or empty polygons", () => {
      expect(polygonCentroid([])).toEqual([0, 0]);
      const [dx, dy] = polygonCentroid([
        [0, 0],
        [0.5, 0],
        [1, 0],
      ]);
      expect(dx).toBeCloseTo(0.5, 10);
      expect(dy).toBeCloseTo(0, 10);
    });
  });

  describe("pointInPolygon", () => {
    const lShape: readonly NormalizedPoint[] = [
      [0, 0],
      [0.6, 0],
      [0.6, 0.2],
      [0.2, 0.2],
      [0.2, 0.6],
      [0, 0.6],
    ];

    it("handles interior, exterior, concave notch, and boundary points", () => {
      expect(pointInPolygon([0.1, 0.1], lShape)).toBe(true);
      expect(pointInPolygon([0.5, 0.1], lShape)).toBe(true);
      expect(pointInPolygon([0.1, 0.5], lShape)).toBe(true);
      // Concave cutout notch
      expect(pointInPolygon([0.4, 0.4], lShape)).toBe(false);
      // Outside
      expect(pointInPolygon([0.8, 0.8], lShape)).toBe(false);
      // On boundary edge and vertex
      expect(pointInPolygon([0.3, 0], lShape)).toBe(true);
      expect(pointInPolygon([0.2, 0.2], lShape)).toBe(true);
      // Degenerate polygon
      expect(pointInPolygon([0.1, 0.1], [])).toBe(false);
    });
  });

  describe("polygonBoundingBox", () => {
    it("computes min/max/width/height accurately", () => {
      expect(
        polygonBoundingBox([
          [0.1, 0.2],
          [0.7, 0.3],
          [0.4, 0.9],
        ]),
      ).toEqual({
        min_x: 0.1,
        min_y: 0.2,
        max_x: 0.7,
        max_y: 0.9,
        width: expect.closeTo(0.6, 10),
        height: expect.closeTo(0.7, 10),
      });
      expect(polygonBoundingBox([])).toEqual({
        min_x: 0,
        min_y: 0,
        max_x: 0,
        max_y: 0,
        width: 0,
        height: 0,
      });
    });
  });
});

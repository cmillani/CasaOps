import { describe, expect, it } from "vitest";
import type { NormalizedBoundingBox, Region } from "../../domain";
import {
  computeFitTransform,
  findHitCandidatesAtPoint,
  normalizedBoxScreenSize,
  screenToNormalizedPoint,
  unionBoundingBoxes,
  zoomTransformAroundPoint,
} from "./viewportEngine";

function makeDomRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

describe("viewportEngine", () => {
  describe("computeFitTransform", () => {
    it("fits a full floor plan centered inside a wider container", () => {
      const transform = computeFitTransform({
        containerWidth: 1000,
        containerHeight: 500,
        planWidth: 800,
        planHeight: 800,
      });

      expect(transform.scale).toBeCloseTo(500 / 800, 5);
      expect(transform.tx).toBeCloseTo((1000 - 500) / 2, 5);
      expect(transform.ty).toBeCloseTo(0, 5);
    });

    it("accounts for top and bottom insets when fitting the floor", () => {
      const transform = computeFitTransform({
        containerWidth: 360,
        containerHeight: 800,
        planWidth: 1000,
        planHeight: 1000,
        insets: { top: 80, bottom: 320 },
      });

      // Available area: 360 x 400 -> limited by width 360
      expect(transform.scale).toBeCloseTo(0.36, 5);
      expect(transform.tx).toBeCloseTo(0, 5);
      // Centered vertically inside [80, 480] -> 80 + (400 - 360) / 2 = 100
      expect(transform.ty).toBeCloseTo(100, 5);
    });

    it("caps room fly-to zoom at maxZoomMultiplier = 2x base fit", () => {
      const base = computeFitTransform({
        containerWidth: 800,
        containerHeight: 600,
        planWidth: 1000,
        planHeight: 750,
      });
      const tinyRoom: NormalizedBoundingBox = {
        min_x: 0.4,
        min_y: 0.4,
        max_x: 0.45,
        max_y: 0.45,
        width: 0.05,
        height: 0.05,
      };

      const fit = computeFitTransform({
        containerWidth: 800,
        containerHeight: 600,
        planWidth: 1000,
        planHeight: 750,
        normalizedBox: tinyRoom,
        maxZoomMultiplier: 2,
      });

      expect(fit.scale).toBeCloseTo(base.scale * 2, 5);
      // Center of room (0.425 * 1000, 0.425 * 750) maps to container center (400, 300)
      const cx = 0.425 * 1000 * fit.scale + fit.tx;
      const cy = 0.425 * 750 * fit.scale + fit.ty;
      expect(cx).toBeCloseTo(400, 3);
      expect(cy).toBeCloseTo(300, 3);
    });

    it("caps component fly-to zoom at maxZoomMultiplier = 2.6x base fit", () => {
      const base = computeFitTransform({
        containerWidth: 800,
        containerHeight: 600,
        planWidth: 1000,
        planHeight: 750,
      });
      const tinyComponent: NormalizedBoundingBox = {
        min_x: 0.2,
        min_y: 0.2,
        max_x: 0.22,
        max_y: 0.22,
        width: 0.02,
        height: 0.02,
      };

      const fit = computeFitTransform({
        containerWidth: 800,
        containerHeight: 600,
        planWidth: 1000,
        planHeight: 750,
        normalizedBox: tinyComponent,
        maxZoomMultiplier: 2.6,
      });

      expect(fit.scale).toBeCloseTo(base.scale * 2.6, 5);
    });

    it("returns a safe identity fallback when container or plan dimensions are zero", () => {
      expect(
        computeFitTransform({
          containerWidth: 0,
          containerHeight: 600,
          planWidth: 1000,
          planHeight: 800,
        }),
      ).toEqual({ tx: 0, ty: 0, scale: 1 });
    });
  });

  describe("screenToNormalizedPoint", () => {
    it("inverts screen client coordinates accurately into normalized [0, 1] space", () => {
      const rect = makeDomRect(40, 60, 800, 600);
      const transform = { tx: 100, ty: 50, scale: 0.5 };
      const planWidth = 1000;
      const planHeight = 800;

      // Forward projection of (0.25, 0.5):
      // localX = 100 + 0.25 * 1000 * 0.5 = 225 -> clientX = 40 + 225 = 265
      // localY = 50 + 0.5 * 800 * 0.5 = 250 -> clientY = 60 + 250 = 310
      const point = screenToNormalizedPoint(265, 310, rect, transform, planWidth, planHeight);

      expect(point[0]).toBeCloseTo(0.25, 6);
      expect(point[1]).toBeCloseTo(0.5, 6);
    });
  });

  describe("normalizedBoxScreenSize", () => {
    it("computes screen dimensions and reflects zoom scaling", () => {
      const box: NormalizedBoundingBox = {
        min_x: 0.1,
        min_y: 0.1,
        max_x: 0.15,
        max_y: 0.13,
        width: 0.05,
        height: 0.03,
      };
      const overview = normalizedBoxScreenSize(box, { tx: 0, ty: 0, scale: 0.5 }, 1000, 1000);
      expect(overview.width).toBeCloseTo(25, 5);
      expect(overview.height).toBeCloseTo(15, 5);

      const zoomed = normalizedBoxScreenSize(box, { tx: 0, ty: 0, scale: 2 }, 1000, 1000);
      expect(zoomed.width).toBeCloseTo(100, 5);
      expect(zoomed.height).toBeCloseTo(60, 5);
    });
  });

  describe("zoomTransformAroundPoint & unionBoundingBoxes", () => {
    it("keeps the focal screen point anchored when zooming", () => {
      const initial = { tx: 50, ty: 30, scale: 1 };
      const focalX = 300;
      const focalY = 200;
      const next = zoomTransformAroundPoint(initial, 2, focalX, focalY, 0.25, 8);

      // Plan point under focal before zoom: (300 - 50) / 1 = 250, (200 - 30) / 1 = 170
      // After zoom: 250 * 2 + next.tx === 300, 170 * 2 + next.ty === 200
      expect(250 * next.scale + next.tx).toBeCloseTo(focalX, 5);
      expect(170 * next.scale + next.ty).toBeCloseTo(focalY, 5);
    });

    it("unions multiple normalized bounding boxes", () => {
      const union = unionBoundingBoxes([
        { min_x: 0.1, min_y: 0.2, max_x: 0.3, max_y: 0.4, width: 0.2, height: 0.2 },
        { min_x: 0.5, min_y: 0.1, max_x: 0.8, max_y: 0.7, width: 0.3, height: 0.6 },
      ]);
      expect(union?.min_x).toBeCloseTo(0.1, 6);
      expect(union?.min_y).toBeCloseTo(0.1, 6);
      expect(union?.max_x).toBeCloseTo(0.8, 6);
      expect(union?.max_y).toBeCloseTo(0.7, 6);
      expect(union?.width).toBeCloseTo(0.7, 6);
      expect(union?.height).toBeCloseTo(0.6, 6);
      expect(unionBoundingBoxes([])).toBeUndefined();
    });
  });

  describe("findHitCandidatesAtPoint (AC-12 >= 44x44px hit areas & overlap order)", () => {
    it("expands small polygons to 44x44px on screen and orders overlapping hits smallest-first", () => {
      const largeRoom: Region = {
        id: "reg_room",
        floor_id: "floor_1",
        kind: "room",
        label: "Kitchen",
        status: "confirmed",
        polygon: [
          [0.1, 0.1],
          [0.5, 0.1],
          [0.5, 0.5],
          [0.1, 0.5],
        ],
      };
      const smallFixture: Region = {
        id: "reg_sink",
        floor_id: "floor_1",
        kind: "component",
        label: "Sink",
        status: "confirmed",
        polygon: [
          [0.2, 0.2],
          [0.21, 0.2],
          [0.21, 0.21],
          [0.2, 0.21],
        ],
      };

      const transform = { tx: 0, ty: 0, scale: 1 };
      const planWidth = 1000;
      const planHeight = 1000;
      // Sink is at 200..210px (10x10px). Center is (205, 205).
      // Expanded 44x44 hit area spans 183..227px.
      // Tapping at (222, 205) is outside sink polygon (210px) but inside its 44x44px hit box AND inside Kitchen!
      const hits = findHitCandidatesAtPoint(
        [largeRoom, smallFixture],
        222,
        205,
        transform,
        planWidth,
        planHeight,
      );

      expect(hits.map((region) => region.id)).toEqual(["reg_sink", "reg_room"]);
    });

    it("does NOT expand hit area for large concave L-shaped rooms so empty notches miss", () => {
      const lShapedRoom: Region = {
        id: "reg_l_room",
        floor_id: "floor_1",
        kind: "room",
        label: "L-Shaped Hall",
        status: "confirmed",
        // Covers [0.1..0.5, 0.1..0.2] and [0.1..0.2, 0.1..0.5] -> top-right [0.25..0.5, 0.25..0.5] is empty notch!
        polygon: [
          [0.1, 0.1],
          [0.5, 0.1],
          [0.5, 0.2],
          [0.2, 0.2],
          [0.2, 0.5],
          [0.1, 0.5],
        ],
      };

      const transform = { tx: 0, ty: 0, scale: 1 };
      // Tapping inside the empty notch (350, 350) is inside the bounding box [100..500, 100..500]
      // but outside the concave polygon; since room is 400x400px (>= 44px), it must NOT hit!
      expect(findHitCandidatesAtPoint([lShapedRoom], 350, 350, transform, 1000, 1000)).toEqual([]);

      // Tapping inside the horizontal arm (350, 150) hits the room
      expect(
        findHitCandidatesAtPoint([lShapedRoom], 350, 150, transform, 1000, 1000).map((r) => r.id),
      ).toEqual(["reg_l_room"]);
    });
  });
});

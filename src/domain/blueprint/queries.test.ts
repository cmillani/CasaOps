import { describe, expect, it } from "vitest";
import { deriveGraphState } from "../derive";
import { createEmptyGraph } from "../graph";
import {
  addDependency,
  addFulfills,
  addInSpace,
  addTargets,
  createDeliverable,
  createFixture,
  createGate,
  createSpace,
  createTask,
  transitionStatus,
} from "../mutations";
import type { CasaOpsGraph, MediaRef, NormalizedPoint, Region } from "../types";
import {
  getEntityRegions,
  getFixtureRoomMismatchWarnings,
  getFloorUnroomedFixtures,
  getRegionRollup,
  getUnmappedOpenItems,
  polygonOverlapArea,
  referencedMediaIds,
  resolveFixtureSpace,
  sortRegionsReadingOrder,
} from "./queries";

const NOW = "2026-06-01T10:00:00Z";
const TODAY = "2026-06-01";

function makeCtx() {
  let seq = 1;
  return {
    now: NOW,
    nextId: () => `id-${seq++}`,
  };
}

function hexSha(seed: string): string {
  let hex = "";
  for (let i = 0; i < seed.length; i += 1) {
    hex += seed.charCodeAt(i).toString(16).padStart(2, "0");
  }
  return hex.padEnd(64, "0").slice(0, 64);
}

function makeMedia(id: string, width = 2000, height = 1000): MediaRef {
  return {
    id,
    sha256: hexSha(id),
    mime: "image/png",
    width,
    height,
    byte_size: 12345,
  };
}

function rect(x1: number, y1: number, x2: number, y2: number): readonly NormalizedPoint[] {
  return [
    [x1, y1],
    [x2, y1],
    [x2, y2],
    [x1, y2],
  ];
}

function unwrap<T>(
  res: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown },
): T {
  if (!res.ok) {
    throw new Error(`Expected ok result, got error: ${JSON.stringify(res.error)}`);
  }
  return res.value;
}

describe("polygonOverlapArea", () => {
  it("computes exact overlap area for convex rectangles and handles disjoint/touching polygons", () => {
    const a = rect(0.1, 0.1, 0.5, 0.5);
    const b = rect(0.3, 0.3, 0.7, 0.7);
    expect(polygonOverlapArea(a, b)).toBeCloseTo(0.04, 10);

    // Disjoint
    const c = rect(0.6, 0.6, 0.9, 0.9);
    expect(polygonOverlapArea(a, c)).toBe(0);

    // Touching along an edge only
    const d = rect(0.5, 0.1, 0.8, 0.5);
    expect(polygonOverlapArea(a, d)).toBe(0);

    // Degenerate / < 3 points
    expect(polygonOverlapArea([], a)).toBe(0);
    expect(
      polygonOverlapArea(
        [
          [0.1, 0.1],
          [0.2, 0.2],
        ],
        a,
      ),
    ).toBe(0);
  });

  it("computes exact overlap area for concave L-shaped polygons regardless of winding order", () => {
    // Concave L-shape: 0.4 x 0.4 square minus top-right 0.2 x 0.2 notch (area = 0.12)
    const lShapeCCW: readonly NormalizedPoint[] = [
      [0.1, 0.1],
      [0.5, 0.1],
      [0.5, 0.3],
      [0.3, 0.3],
      [0.3, 0.5],
      [0.1, 0.5],
    ];
    const lShapeCW = [...lShapeCCW].reverse();

    // Box completely inside the concave notch -> 0 overlap!
    const notchBox = rect(0.32, 0.32, 0.48, 0.48);
    expect(polygonOverlapArea(lShapeCCW, notchBox)).toBe(0);
    expect(polygonOverlapArea(lShapeCW, notchBox)).toBe(0);

    // Box covering entire L-shape bounding box -> exact area 0.12
    const fullBox = rect(0.1, 0.1, 0.5, 0.5);
    expect(polygonOverlapArea(lShapeCCW, fullBox)).toBeCloseTo(0.12, 10);
    expect(polygonOverlapArea(lShapeCW, fullBox)).toBeCloseTo(0.12, 10);

    // Box overlapping both arms partially: [0.2, 0.2] to [0.4, 0.4]
    // Inside L-shape: bottom-left [0.2..0.4, 0.2..0.3] (0.02) + top-left [0.2..0.3, 0.3..0.4] (0.01) = 0.03
    const partialBox = rect(0.2, 0.2, 0.4, 0.4);
    expect(polygonOverlapArea(lShapeCCW, partialBox)).toBeCloseTo(0.03, 10);
  });
});

describe("getRegionRollup (AC-5)", () => {
  it("aggregates room direct items, fixture deliverables, and fulfilling tasks with deduplication and priority", () => {
    const ctx = makeCtx();
    let g = createEmptyGraph();
    const kitchen = unwrap(createSpace(g, { id: "s-kitchen", title: "Kitchen" }, ctx));
    g = kitchen.graph;

    const fridge = unwrap(
      createFixture(
        g,
        { id: "f-fridge", title: "Fridge", kind: "appliance", space_id: "s-kitchen" },
        ctx,
      ),
    );
    g = fridge.graph;

    // Gate that blocks one deliverable
    const permit = unwrap(
      createGate(g, { id: "g-permit", title: "Permit", status: "locked" }, ctx),
    );
    g = permit.graph;

    // Deliverable D1 targets Fridge AND is also IN_SPACE Kitchen (must deduplicate!)
    g = unwrap(
      createDeliverable(g, { id: "d-seal", title: "Replace seal", priority: "P1" }, ctx),
    ).graph;
    g = unwrap(addTargets(g, "d-seal", "f-fridge")).graph;
    g = unwrap(addInSpace(g, "d-seal", "s-kitchen")).graph;

    // Task T1 fulfills D1 (actionable P0) AND is also IN_SPACE Kitchen (must deduplicate!)
    g = unwrap(
      createTask(
        g,
        { id: "t-order-seal", title: "Order seal", priority: "P0", ball_in_court: "me" },
        ctx,
      ),
    ).graph;
    g = unwrap(addFulfills(g, "t-order-seal", "d-seal")).graph;
    g = unwrap(addInSpace(g, "t-order-seal", "s-kitchen")).graph;

    // Task T2 directly in Kitchen, waiting on external vendor (P2)
    g = unwrap(
      createTask(
        g,
        {
          id: "t-quote",
          title: "Await contractor quote",
          priority: "P2",
          ball_in_court: "external",
        },
        ctx,
      ),
    ).graph;
    g = unwrap(addInSpace(g, "t-quote", "s-kitchen")).graph;

    // Deliverable D2 directly in Kitchen, blocked by permit (P2)
    g = unwrap(
      createDeliverable(g, { id: "d-cabinets", title: "Install cabinets", priority: "P2" }, ctx),
    ).graph;
    g = unwrap(addInSpace(g, "d-cabinets", "s-kitchen")).graph;
    g = unwrap(addDependency(g, "d-cabinets", "g-permit")).graph;

    // Deferred deliverable D3 + task T3 (effectively deferred via D3)
    g = unwrap(
      createDeliverable(
        g,
        { id: "d-backsplash", title: "Tile backsplash", priority: "P0", status: "deferred" },
        ctx,
      ),
    ).graph;
    g = unwrap(addInSpace(g, "d-backsplash", "s-kitchen")).graph;
    g = unwrap(createTask(g, { id: "t-pick-tile", title: "Pick tile", priority: "P0" }, ctx)).graph;
    g = unwrap(addFulfills(g, "t-pick-tile", "d-backsplash")).graph;

    // Done and canceled items must be excluded completely
    g = unwrap(createTask(g, { id: "t-done", title: "Measure wall", priority: "P0" }, ctx)).graph;
    g = unwrap(addInSpace(g, "t-done", "s-kitchen")).graph;
    g = unwrap(transitionStatus(g, "t-done", "done", ctx, TODAY)).graph;

    g = unwrap(createTask(g, { id: "t-canceled", title: "Old idea", priority: "P0" }, ctx)).graph;
    g = unwrap(addInSpace(g, "t-canceled", "s-kitchen")).graph;
    g = unwrap(transitionStatus(g, "t-canceled", "canceled", ctx, TODAY)).graph;

    // Attach floor & regions (room confirmed + needs_review, component confirmed, suggested room)
    const graphWithMap: CasaOpsGraph = {
      ...g,
      floor_plans: [{ id: "fl-1", label: "Ground", order: 0, media: makeMedia("m-1") }],
      regions: [
        {
          id: "reg-kitchen",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.5, 0.5),
          label: "Kitchen",
          status: "confirmed",
          needs_review: true,
          bound_entity_id: "s-kitchen",
        },
        {
          id: "reg-fridge",
          floor_id: "fl-1",
          kind: "component",
          polygon: rect(0.12, 0.12, 0.2, 0.2),
          label: "Fridge",
          status: "confirmed",
          bound_entity_id: "f-fridge",
        },
        {
          id: "reg-suggested",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.6, 0.1, 0.9, 0.5),
          label: "Kitchen Alt",
          status: "suggested",
          bound_entity_id: "s-kitchen",
        },
      ],
    };

    const derived = unwrap(deriveGraphState(graphWithMap, TODAY));

    // Room rollup (confirmed + needs_review still contributes!)
    // Open items: d-seal, t-order-seal, t-quote, d-cabinets => 4
    // Actionable: t-order-seal => 1
    // Blocked: d-cabinets => 1
    // Waiting: t-quote => 1
    // Deferred: d-backsplash (direct) + t-pick-tile (effective) => 2
    // Highest priority among open: P0 (from t-order-seal, propagated to d-seal too)
    const zeroRec = { recurring_total: 0, recurring_due_count: 0, recurring_overdue_count: 0 };
    expect(getRegionRollup(graphWithMap, derived, "reg-kitchen")).toEqual({
      open: 4,
      actionable: 1,
      blocked: 1,
      waiting: 1,
      deferred: 2,
      highest_priority: "P0",
      ...zeroRec,
    });

    // Component rollup: d-seal + t-order-seal => open 2, actionable 1, blocked 0, waiting 0, deferred 0, P0
    expect(getRegionRollup(graphWithMap, derived, "reg-fridge")).toEqual({
      open: 2,
      actionable: 1,
      blocked: 0,
      waiting: 0,
      deferred: 0,
      highest_priority: "P0",
      ...zeroRec,
    });

    // Suggested region returns all zeroes and no highest_priority
    expect(getRegionRollup(graphWithMap, derived, "reg-suggested")).toEqual({
      open: 0,
      actionable: 0,
      blocked: 0,
      waiting: 0,
      deferred: 0,
      ...zeroRec,
    });

    // Unknown region returns zeroes
    expect(getRegionRollup(graphWithMap, derived, "reg-missing")).toEqual({
      open: 0,
      actionable: 0,
      blocked: 0,
      waiting: 0,
      deferred: 0,
      ...zeroRec,
    });
  });
});

describe("getEntityRegions (AC-8) & getUnmappedOpenItems (AC-10)", () => {
  it("resolves confirmed regions across floors including via FULFILLS and excludes suggested regions", () => {
    const ctx = makeCtx();
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "s-kitchen", title: "Kitchen" }, ctx)).graph;
    g = unwrap(createSpace(g, { id: "s-attic", title: "Attic" }, ctx)).graph;
    g = unwrap(
      createFixture(
        g,
        { id: "f-sink", title: "Sink", kind: "plumbing_fixture", space_id: "s-kitchen" },
        ctx,
      ),
    ).graph;

    g = unwrap(
      createDeliverable(g, { id: "d-plumbing", title: "Fix sink drain", priority: "P1" }, ctx),
    ).graph;
    g = unwrap(addTargets(g, "d-plumbing", "f-sink")).graph;
    g = unwrap(addInSpace(g, "d-plumbing", "s-attic")).graph;

    g = unwrap(createTask(g, { id: "t-pipe", title: "Buy P-trap", priority: "P2" }, ctx)).graph;
    g = unwrap(addFulfills(g, "t-pipe", "d-plumbing")).graph;

    // Unmapped open items
    g = unwrap(
      createTask(g, { id: "t-unmapped-b", title: "Beta task", priority: "P2" }, ctx),
    ).graph;
    g = unwrap(
      createTask(g, { id: "t-unmapped-a", title: "Alpha task", priority: "P0" }, ctx),
    ).graph;
    g = unwrap(
      createDeliverable(g, { id: "d-unmapped-a", title: "Alpha deliv", priority: "P2" }, ctx),
    ).graph;
    // Deferred and done unmapped items should NOT appear in getUnmappedOpenItems
    g = unwrap(
      createTask(g, { id: "t-deferred", title: "Later", status: "deferred", priority: "P0" }, ctx),
    ).graph;
    g = unwrap(createTask(g, { id: "t-done", title: "Finished", priority: "P0" }, ctx)).graph;
    g = unwrap(transitionStatus(g, "t-done", "done", ctx, TODAY)).graph;

    const graphWithMap: CasaOpsGraph = {
      ...g,
      floor_plans: [
        { id: "fl-1", label: "Ground", order: 0, media: makeMedia("m-1") },
        { id: "fl-2", label: "Upper", order: 1, media: makeMedia("m-2") },
      ],
      regions: [
        {
          id: "reg-sink",
          floor_id: "fl-1",
          kind: "component",
          polygon: rect(0.2, 0.2, 0.3, 0.3),
          label: "Sink",
          status: "confirmed",
          bound_entity_id: "f-sink",
        },
        {
          id: "reg-attic",
          floor_id: "fl-2",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.8, 0.8),
          label: "Attic",
          status: "confirmed",
          bound_entity_id: "s-attic",
        },
        {
          id: "reg-kitchen-suggested",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.5, 0.5),
          label: "Kitchen",
          status: "suggested",
          bound_entity_id: "s-kitchen",
        },
      ],
    };

    // Task inherits both reg-sink (floor 1) and reg-attic (floor 2) via FULFILLS
    expect(getEntityRegions(graphWithMap, "t-pipe").map((r) => r.id)).toEqual([
      "reg-sink",
      "reg-attic",
    ]);
    expect(getEntityRegions(graphWithMap, "d-plumbing").map((r) => r.id)).toEqual([
      "reg-sink",
      "reg-attic",
    ]);
    expect(getEntityRegions(graphWithMap, "s-kitchen")).toEqual([]);

    const derived = unwrap(deriveGraphState(graphWithMap, TODAY));
    expect(getUnmappedOpenItems(graphWithMap, derived)).toEqual([
      { id: "t-unmapped-a", type: "task", effective_priority: "P0", title: "Alpha task" },
      { id: "d-unmapped-a", type: "deliverable", effective_priority: "P2", title: "Alpha deliv" },
      { id: "t-unmapped-b", type: "task", effective_priority: "P2", title: "Beta task" },
    ]);
  });
});

describe("resolveFixtureSpace, getFloorUnroomedFixtures (AC-10) & getFixtureRoomMismatchWarnings", () => {
  it("resolves space by centroid (smallest area tie-breaker), then largest overlap, then umbrella space, then needs_space", () => {
    const ctx = makeCtx();
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "s-ground", title: "Ground Floor" }, ctx)).graph;
    g = unwrap(
      createSpace(g, { id: "s-living", title: "Living Room", parent_id: "s-ground" }, ctx),
    ).graph;
    g = unwrap(
      createSpace(g, { id: "s-nook", title: "Reading Nook", parent_id: "s-living" }, ctx),
    ).graph;
    g = unwrap(
      createSpace(g, { id: "s-hall", title: "Hallway", parent_id: "s-ground" }, ctx),
    ).graph;

    const graphWithFloors: CasaOpsGraph = {
      ...g,
      floor_plans: [
        { id: "fl-1", label: "Ground", order: 0, space_id: "s-ground", media: makeMedia("m-1") },
        { id: "fl-2", label: "Garage", order: 1, media: makeMedia("m-2") },
      ],
      regions: [
        {
          id: "reg-living",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.6, 0.6), // area 0.25
          label: "Living Room",
          status: "confirmed",
          bound_entity_id: "s-living",
        },
        {
          id: "reg-nook",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.3, 0.3), // area 0.04 (nested inside Living)
          label: "Reading Nook",
          status: "confirmed",
          bound_entity_id: "s-nook",
        },
        {
          id: "reg-hall",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.7, 0.1, 0.9, 0.6),
          label: "Hallway",
          status: "confirmed",
          bound_entity_id: "s-hall",
        },
      ],
    };

    // 1. Centroid inside both Living and Nook -> smallest area wins (Nook)
    expect(
      resolveFixtureSpace(graphWithFloors, {
        floor_id: "fl-1",
        polygon: rect(0.15, 0.15, 0.25, 0.25),
      }),
    ).toEqual({ space_id: "s-nook" });

    // 2. Centroid in the gap (0.65, 0.3), overlaps Living slightly (0.58..0.60) and Hall more (0.70..0.75)
    expect(
      resolveFixtureSpace(graphWithFloors, {
        floor_id: "fl-1",
        polygon: rect(0.58, 0.2, 0.75, 0.4),
      }),
    ).toEqual({ space_id: "s-hall" });

    // 3. Outside all rooms on fl-1 -> falls back to floor umbrella space
    expect(
      resolveFixtureSpace(graphWithFloors, { floor_id: "fl-1", polygon: rect(0.1, 0.8, 0.2, 0.9) }),
    ).toEqual({ space_id: "s-ground" });

    // 4. Outside all rooms on fl-2 (no umbrella space) -> needs_space
    expect(
      resolveFixtureSpace(graphWithFloors, { floor_id: "fl-2", polygon: rect(0.1, 0.1, 0.2, 0.2) }),
    ).toEqual({ needs_space: true });
  });

  it("identifies unroomed fixtures and emits non-blocking FIXTURE_ROOM_MISMATCH warnings", () => {
    const ctx = makeCtx();
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "s-ground", title: "Ground" }, ctx)).graph;
    g = unwrap(
      createSpace(g, { id: "s-kitchen", title: "Kitchen", parent_id: "s-ground" }, ctx),
    ).graph;
    g = unwrap(createSpace(g, { id: "s-bath", title: "Bath", parent_id: "s-ground" }, ctx)).graph;
    g = unwrap(
      createFixture(
        g,
        { id: "f-mismatched", title: "Oven", kind: "appliance", space_id: "s-bath" },
        ctx,
      ),
    ).graph;
    g = unwrap(
      createFixture(
        g,
        { id: "f-unroomed", title: "Exterior Tap", kind: "plumbing_fixture", space_id: "s-ground" },
        ctx,
      ),
    ).graph;
    g = unwrap(
      createFixture(
        g,
        { id: "f-ok", title: "Sink", kind: "plumbing_fixture", space_id: "s-kitchen" },
        ctx,
      ),
    ).graph;

    const graphWithMap: CasaOpsGraph = {
      ...g,
      floor_plans: [
        { id: "fl-1", label: "Ground", order: 0, space_id: "s-ground", media: makeMedia("m-1") },
      ],
      regions: [
        {
          id: "reg-kitchen",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.5, 0.5),
          label: "Kitchen",
          status: "confirmed",
          bound_entity_id: "s-kitchen",
        },
        {
          id: "reg-oven",
          floor_id: "fl-1",
          kind: "component",
          polygon: rect(0.15, 0.15, 0.25, 0.25),
          label: "Oven",
          status: "confirmed",
          bound_entity_id: "f-mismatched",
        },
        {
          id: "reg-sink",
          floor_id: "fl-1",
          kind: "component",
          polygon: rect(0.3, 0.3, 0.4, 0.4),
          label: "Sink",
          status: "confirmed",
          bound_entity_id: "f-ok",
        },
        {
          id: "reg-tap",
          floor_id: "fl-1",
          kind: "component",
          polygon: rect(0.8, 0.8, 0.9, 0.9),
          label: "Exterior Tap",
          status: "confirmed",
          bound_entity_id: "f-unroomed",
        },
      ],
    };

    expect(getFloorUnroomedFixtures(graphWithMap, "fl-1").map((f) => f.id)).toEqual(["f-unroomed"]);
    expect(getFixtureRoomMismatchWarnings(graphWithMap)).toEqual([
      {
        code: "FIXTURE_ROOM_MISMATCH",
        fixture_id: "f-mismatched",
        region_id: "reg-oven",
        current_space_id: "s-bath",
        expected_space_id: "s-kitchen",
        message: expect.stringContaining("Oven"),
      },
    ]);
  });
});

describe("referencedMediaIds (AC-14) & sortRegionsReadingOrder (AC-16)", () => {
  it("returns set of MediaRef ids referenced by current floor plans", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      floor_plans: [
        { id: "fl-1", label: "Ground", order: 0, media: makeMedia("media-a") },
        { id: "fl-2", label: "Upper", order: 1, media: makeMedia("media-b") },
      ],
    };
    const ids = referencedMediaIds(graph);
    expect([...ids]).toEqual(["media-a", "media-b"]);
  });

  it("sorts regions deterministically by polygon centroid (y then x, id tie-breaker) without mutating input", () => {
    const regions: readonly Region[] = [
      {
        id: "r-bottom-right",
        floor_id: "fl-1",
        kind: "room",
        polygon: rect(0.6, 0.6, 0.9, 0.9), // centroid (0.75, 0.75)
        label: "BR",
        status: "confirmed",
      },
      {
        id: "r-top-right",
        floor_id: "fl-1",
        kind: "room",
        polygon: rect(0.6, 0.1, 0.9, 0.4), // centroid (0.75, 0.25)
        label: "TR",
        status: "confirmed",
      },
      {
        id: "r-comp-in-tl",
        floor_id: "fl-1",
        kind: "component",
        polygon: rect(0.15, 0.15, 0.25, 0.25), // centroid (0.20, 0.20)
        label: "Comp",
        status: "confirmed",
      },
      {
        id: "r-top-left",
        floor_id: "fl-1",
        kind: "room",
        polygon: rect(0.1, 0.1, 0.4, 0.4), // centroid (0.25, 0.25)
        label: "TL",
        status: "confirmed",
      },
      {
        id: "r-bottom-left",
        floor_id: "fl-1",
        kind: "room",
        polygon: rect(0.1, 0.6, 0.4, 0.9), // centroid (0.25, 0.75)
        label: "BL",
        status: "confirmed",
      },
    ];
    const sorted = sortRegionsReadingOrder(regions);
    expect(sorted.map((r) => r.id)).toEqual([
      "r-comp-in-tl",
      "r-top-left",
      "r-top-right",
      "r-bottom-left",
      "r-bottom-right",
    ]);
    // Input array was not mutated
    expect(regions[0]?.id).toBe("r-bottom-right");

    // Centroid order differs from bounding-box min_y order for bottom-heavy L-shape vs offset box:
    // L-shape has min_y = 0.05 (smaller bbox min_y), but its bulk sits at y in [0.5, 0.8] -> centroid y > 0.5
    // Small offset box sits at y in [0.2, 0.3] (larger bbox min_y = 0.2), centroid y = 0.25 -> must sort FIRST
    const lShapeBottomHeavy: readonly NormalizedPoint[] = [
      [0.1, 0.05],
      [0.2, 0.05],
      [0.2, 0.5],
      [0.6, 0.5],
      [0.6, 0.8],
      [0.1, 0.8],
    ];
    const offsetRegions: readonly Region[] = [
      {
        id: "r-l-shape",
        floor_id: "fl-1",
        kind: "room",
        polygon: lShapeBottomHeavy,
        label: "Hall L",
        status: "confirmed",
      },
      {
        id: "r-upper-nook",
        floor_id: "fl-1",
        kind: "room",
        polygon: rect(0.7, 0.2, 0.9, 0.3),
        label: "Upper Nook",
        status: "confirmed",
      },
    ];
    expect(sortRegionsReadingOrder(offsetRegions).map((r) => r.id)).toEqual([
      "r-upper-nook",
      "r-l-shape",
    ]);
  });

  it("handles collinear vertices, equal-area/overlap tie-breakers, partial overlap rooming, and empty/dangling rollups", () => {
    // Collinear vertices on rectangle edge + zero-area degenerate triangle
    const withCollinear: readonly NormalizedPoint[] = [
      [0.1, 0.1],
      [0.3, 0.1],
      [0.5, 0.1],
      [0.5, 0.5],
      [0.1, 0.5],
    ];
    expect(polygonOverlapArea(withCollinear, rect(0.2, 0.2, 0.4, 0.4))).toBeCloseTo(0.04, 10);
    expect(
      polygonOverlapArea(
        [
          [0.1, 0.1],
          [0.2, 0.2],
          [0.3, 0.3],
        ],
        rect(0.0, 0.0, 1.0, 1.0),
      ),
    ).toBe(0);

    // Concave U-shape vs concave L-shape
    const uShape: readonly NormalizedPoint[] = [
      [0.1, 0.1],
      [0.7, 0.1],
      [0.7, 0.6],
      [0.5, 0.6],
      [0.5, 0.3],
      [0.3, 0.3],
      [0.3, 0.6],
      [0.1, 0.6],
    ];
    // Notch in U-shape is [0.3..0.5, 0.3..0.6] -> overlap with rectangle strictly inside notch is 0
    expect(polygonOverlapArea(uShape, rect(0.32, 0.32, 0.48, 0.58))).toBe(0);
    // Overlap with full bounding box equals U-shape area = 0.6*0.5 - 0.2*0.3 = 0.30 - 0.06 = 0.24
    expect(polygonOverlapArea(uShape, rect(0.1, 0.1, 0.7, 0.6))).toBeCloseTo(0.24, 10);

    const ctx = makeCtx();
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "s-a", title: "Alpha" }, ctx)).graph;
    g = unwrap(createSpace(g, { id: "s-b", title: "Beta" }, ctx)).graph;
    g = unwrap(
      createFixture(
        g,
        { id: "f-edge", title: "Edge Pipe", kind: "plumbing_fixture", space_id: "s-a" },
        ctx,
      ),
    ).graph;
    g = unwrap(
      createFixture(g, { id: "f-out-b", title: "Zeta", kind: "other", space_id: "s-a" }, ctx),
    ).graph;
    g = unwrap(
      createFixture(g, { id: "f-out-a", title: "Alpha", kind: "other", space_id: "s-a" }, ctx),
    ).graph;

    // Effectively deferred task & tie-breaking unmapped items
    g = unwrap(
      createDeliverable(g, { id: "d-def", title: "Def", status: "deferred", priority: "P1" }, ctx),
    ).graph;
    g = unwrap(createTask(g, { id: "t-eff-def", title: "Eff Def", priority: "P1" }, ctx)).graph;
    g = unwrap(addFulfills(g, "t-eff-def", "d-def")).graph;
    g = unwrap(createTask(g, { id: "t-tie-2", title: "same", priority: "P1" }, ctx)).graph;
    g = unwrap(createTask(g, { id: "t-tie-1", title: "Same", priority: "P1" }, ctx)).graph;
    g = unwrap(createTask(g, { id: "t-tie-3", title: "Same", priority: "P1" }, ctx)).graph;

    const graphWithEdgeCases: CasaOpsGraph = {
      ...g,
      floor_plans: [{ id: "fl-1", label: "Ground", order: 0, media: makeMedia("m-1") }],
      regions: [
        // Equal-area overlapping rooms for deterministic centroid tie-breaker (reg-a < reg-b)
        {
          id: "reg-b",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.4, 0.4),
          label: "Beta",
          status: "confirmed",
          bound_entity_id: "s-b",
        },
        {
          id: "reg-a",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.4, 0.4),
          label: "Alpha",
          status: "confirmed",
          bound_entity_id: "s-a",
        },
        // Unbound & dangling regions for rollup zero checks
        {
          id: "reg-dangling-room",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.6, 0.6, 0.7, 0.7),
          label: "Ghost Room",
          status: "confirmed",
          bound_entity_id: "s-missing",
        },
        {
          id: "reg-dangling-comp",
          floor_id: "fl-1",
          kind: "component",
          polygon: rect(0.6, 0.6, 0.7, 0.7),
          label: "Ghost Comp",
          status: "confirmed",
          bound_entity_id: "f-missing",
        },
        // Partially overlapping fixture (centroid at 0.42 outside [0.1..0.4], overlap > 0) -> NOT unroomed!
        {
          id: "reg-edge-pipe",
          floor_id: "fl-1",
          kind: "component",
          polygon: rect(0.38, 0.2, 0.46, 0.3),
          label: "Edge Pipe",
          status: "confirmed",
          bound_entity_id: "f-edge",
        },
        // Two unroomed fixtures for deterministic sort
        {
          id: "reg-out-b",
          floor_id: "fl-1",
          kind: "component",
          polygon: rect(0.8, 0.8, 0.85, 0.85),
          label: "Zeta",
          status: "confirmed",
          bound_entity_id: "f-out-b",
        },
        {
          id: "reg-out-a",
          floor_id: "fl-1",
          kind: "component",
          polygon: rect(0.86, 0.86, 0.9, 0.9),
          label: "Alpha",
          status: "confirmed",
          bound_entity_id: "f-out-a",
        },
      ],
    };

    const derived = unwrap(deriveGraphState(graphWithEdgeCases, TODAY));
    expect(getRegionRollup(graphWithEdgeCases, derived, "reg-dangling-room").open).toBe(0);
    expect(getRegionRollup(graphWithEdgeCases, derived, "reg-dangling-comp").open).toBe(0);

    // Equal-area centroid tie -> reg-a wins over reg-b
    expect(
      resolveFixtureSpace(graphWithEdgeCases, {
        floor_id: "fl-1",
        polygon: rect(0.2, 0.2, 0.3, 0.3),
      }),
    ).toEqual({
      space_id: "s-a",
    });
    // Equal-overlap tie -> reg-a wins over reg-b
    expect(
      resolveFixtureSpace(graphWithEdgeCases, {
        floor_id: "fl-1",
        polygon: rect(0.38, 0.2, 0.46, 0.3),
      }),
    ).toEqual({
      space_id: "s-a",
    });

    // Edge Pipe partially overlaps room -> NOT unroomed; Alpha & Zeta are unroomed and sorted
    expect(getFloorUnroomedFixtures(graphWithEdgeCases, "fl-1").map((f) => f.id)).toEqual([
      "f-out-a",
      "f-out-b",
    ]);
    // No mismatch warnings because f-edge's centroid is outside rooms and f-out-* are outside rooms
    expect(getFixtureRoomMismatchWarnings(graphWithEdgeCases)).toEqual([]);

    // Unmapped excludes effectively deferred t-eff-def and sorts ties deterministically
    expect(getUnmappedOpenItems(graphWithEdgeCases, derived).map((i) => i.id)).toEqual([
      "t-tie-1",
      "t-tie-3",
      "t-tie-2",
    ]);

    // Reading order tie-breakers: identical bbox -> room before component, then label, then id
    const tied: readonly Region[] = [
      {
        id: "z-comp",
        floor_id: "fl-1",
        kind: "component",
        polygon: rect(0.1, 0.1, 0.2, 0.2),
        label: "A",
        status: "confirmed",
      },
      {
        id: "b-room",
        floor_id: "fl-1",
        kind: "room",
        polygon: rect(0.1, 0.1, 0.2, 0.2),
        label: "A",
        status: "confirmed",
      },
      {
        id: "a-room",
        floor_id: "fl-1",
        kind: "room",
        polygon: rect(0.1, 0.1, 0.2, 0.2),
        label: "A",
        status: "confirmed",
      },
    ];
    expect(sortRegionsReadingOrder(tied).map((r) => r.id)).toEqual(["a-room", "b-room", "z-comp"]);
  });
});

describe("Blueprint Recurring Maintenance Integration (AC-3, AC-5)", () => {
  const RULE = { mode: "after_completion", interval: 1, unit: "month" } as const;

  it("computes deduplicated recurring counters on room & component regions without inflating renovation counts and resolves Task TARGETS in getEntityRegions", () => {
    const ctx = makeCtx();
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "s-kitchen", title: "Kitchen" }, ctx)).graph;
    g = unwrap(
      createFixture(
        g,
        { id: "f-fridge", title: "Fridge", kind: "appliance", space_id: "s-kitchen" },
        ctx,
      ),
    ).graph;
    g = unwrap(
      createDeliverable(g, { id: "d-open", title: "Fix Fridge Door", priority: "P2" }, ctx),
    ).graph;
    g = unwrap(addTargets(g, "d-open", "f-fridge")).graph;

    const mkRecTask = (
      id: string,
      title: string,
      overrides: Partial<CasaOpsGraph["tasks"][string]> = {},
    ) => ({
      id,
      title,
      description: "",
      parent_id: null,
      execution_type: "diy" as const,
      status: "todo" as const,
      priority: "P0" as const,
      ball_in_court: "me" as const,
      follow_up_date: null,
      scheduled_date: null,
      recurrence: RULE,
      created_at: NOW,
      updated_at: NOW,
      ...overrides,
    });

    const graphWithMap: CasaOpsGraph = {
      ...g,
      tasks: {
        ...g.tasks,
        // Overdue routine linked via BOTH IN_SPACE(s-kitchen) and TARGETS(f-fridge) -> counted once!
        "t-rec-od": mkRecTask("t-rec-od", "Clean Fridge Coils", { scheduled_date: "2026-05-25" }),
        // Needs-schedule routine targeting f-fridge -> counts in recurring_due_count, NOT overdue
        "t-rec-needs": mkRecTask("t-rec-needs", "Swap Water Filter", { scheduled_date: null }),
        // Blocked routine targeting f-fridge -> counts in recurring_total only
        "t-rec-blocked": mkRecTask("t-rec-blocked", "Wipe Seal", { scheduled_date: "2026-05-20" }),
        // Paused routine in Kitchen only -> counts in room recurring_total only, NOT deferred
        "t-rec-paused": mkRecTask("t-rec-paused", "Deep Clean Oven", {
          status: "deferred",
          scheduled_date: "2026-05-01",
        }),
        // Retired routine targeting f-fridge -> excluded from all counters
        "t-rec-retired": mkRecTask("t-rec-retired", "Old Routine", {
          status: "canceled",
          scheduled_date: "2026-05-01",
        }),
      },
      edges: {
        ...g.edges,
        depends_on: [{ from_id: "t-rec-blocked", to_id: "d-open" }],
        in_space: [
          { entity_id: "t-rec-od", space_id: "s-kitchen" },
          { entity_id: "t-rec-paused", space_id: "s-kitchen" },
        ],
        targets: [
          ...g.edges.targets,
          { entity_id: "t-rec-od", fixture_id: "f-fridge" },
          { entity_id: "t-rec-needs", fixture_id: "f-fridge" },
          { entity_id: "t-rec-blocked", fixture_id: "f-fridge" },
          { entity_id: "t-rec-retired", fixture_id: "f-fridge" },
        ],
      },
      floor_plans: [{ id: "fl-1", label: "Ground", order: 0, media: makeMedia("m-1") }],
      regions: [
        {
          id: "reg-kitchen",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.6, 0.6),
          label: "Kitchen",
          status: "confirmed",
          bound_entity_id: "s-kitchen",
        },
        {
          id: "reg-fridge",
          floor_id: "fl-1",
          kind: "component",
          polygon: rect(0.15, 0.15, 0.25, 0.25),
          label: "Fridge",
          status: "confirmed",
          bound_entity_id: "f-fridge",
        },
      ],
    };

    const derived = unwrap(deriveGraphState(graphWithMap, TODAY));

    // Renovation counts must ONLY reflect d-open (P2), NOT P0 recurring tasks!
    expect(getRegionRollup(graphWithMap, derived, "reg-fridge")).toEqual({
      open: 1,
      actionable: 0,
      blocked: 0,
      waiting: 0,
      deferred: 0,
      highest_priority: "P2",
      recurring_total: 3, // t-rec-od, t-rec-needs, t-rec-blocked (excludes retired)
      recurring_due_count: 2, // t-rec-od + t-rec-needs
      recurring_overdue_count: 1, // t-rec-od only
    });

    expect(getRegionRollup(graphWithMap, derived, "reg-kitchen")).toEqual({
      open: 1,
      actionable: 0,
      blocked: 0,
      waiting: 0,
      deferred: 0,
      highest_priority: "P2",
      recurring_total: 4, // t-rec-od (deduped), t-rec-needs, t-rec-blocked, t-rec-paused
      recurring_due_count: 2,
      recurring_overdue_count: 1,
    });

    // getEntityRegions resolves direct TARGETS component region for a Task
    expect(getEntityRegions(graphWithMap, "t-rec-needs").map((r) => r.id)).toEqual(["reg-fridge"]);
    // Task with both IN_SPACE and TARGETS resolves both regions
    expect(getEntityRegions(graphWithMap, "t-rec-od").map((r) => r.id)).toEqual([
      "reg-kitchen",
      "reg-fridge",
    ]);
  });
});

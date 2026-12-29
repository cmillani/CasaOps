import { describe, expect, it } from "vitest";
import { createEmptyGraph } from "../graph";
import {
  addTargets,
  createDeliverable,
  createFixture,
  createSpace,
  transitionStatus,
} from "../mutations";
import type { CasaOpsGraph, MediaRef, NormalizedPoint } from "../types";
import { validateGraph } from "../validate";
import {
  ASPECT_RATIO_REVIEW_THRESHOLD,
  acceptAllReviewRegions,
  addFloorPlan,
  addWorkOnFixture,
  confirmRegion,
  createRegion,
  deleteFloorPlan,
  deleteRegion,
  keepReviewedRegion,
  moveFixtureToSpace,
  rejectSuggestedRegion,
  renameFloorPlan,
  reorderFloorPlans,
  replaceFloorPlanMedia,
  updateRegionGeometry,
  updateRegionMetadata,
} from "./mutations";

const NOW = "2026-06-01T10:00:00Z";

function makeCtx() {
  let seq = 1;
  return {
    now: NOW,
    nextId: () => `mut-${seq++}`,
  };
}

function hexSha(seed: string): string {
  let hex = "";
  for (let i = 0; i < seed.length; i += 1) {
    hex += seed.charCodeAt(i).toString(16).padStart(2, "0");
  }
  return hex.padEnd(64, "0").slice(0, 64);
}

function makeMedia(id: string, width = 2000, height = 1000, sha256 = hexSha(id)): MediaRef {
  return {
    id,
    sha256,
    mime: "image/png",
    width,
    height,
    byte_size: 20000,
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
    throw new Error(`Expected ok, got err: ${JSON.stringify(res.error)}`);
  }
  return res.value;
}

describe("floor plan lifecycle & media replacement (AC-13)", () => {
  it("adds, renames, reorders, and deletes floor plans cleanly", () => {
    const ctx = makeCtx();
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "s-ground", title: "Ground" }, ctx)).graph;

    const f1 = unwrap(
      addFloorPlan(
        g,
        { id: "fl-1", label: "Ground Floor", space_id: "s-ground", media: makeMedia("m-1") },
        ctx,
      ),
    );
    g = f1.graph;
    expect(f1.floor_plan.order).toBe(0);

    const f2 = unwrap(
      addFloorPlan(g, { id: "fl-2", label: "Upper Floor", media: makeMedia("m-2") }, ctx),
    );
    g = f2.graph;
    expect(f2.floor_plan.order).toBe(1);

    g = unwrap(renameFloorPlan(g, "fl-2", "Second Floor")).graph;
    expect(g.floor_plans.find((f) => f.id === "fl-2")?.label).toBe("Second Floor");

    g = unwrap(reorderFloorPlans(g, ["fl-2", "fl-1"])).graph;
    expect(g.floor_plans.map((f) => [f.id, f.order])).toEqual([
      ["fl-2", 0],
      ["fl-1", 1],
    ]);

    // Add a region on fl-1 and delete fl-1 -> removes region, keeps space, reports removed media
    g = unwrap(
      createRegion(
        g,
        {
          id: "r-1",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.4, 0.4),
          label: "Hall",
          bound_entity_id: "s-ground",
        },
        ctx,
      ),
    ).graph;
    const del = unwrap(deleteFloorPlan(g, "fl-1"));
    expect(del.removed_media_id).toBe("m-1");
    expect(del.graph.floor_plans.map((f) => f.id)).toEqual(["fl-2"]);
    expect(del.graph.regions).toEqual([]);
    expect(del.graph.spaces["s-ground"]).toBeDefined();
    expect(validateGraph(del.graph).ok).toBe(true);
  });

  it("flags needs_review on replaceFloorPlanMedia ONLY when aspect ratio changes by > 2% and is no-op on same sha256", () => {
    expect(ASPECT_RATIO_REVIEW_THRESHOLD).toBe(0.02);
    const ctx = makeCtx();
    let g = createEmptyGraph();
    g = unwrap(
      addFloorPlan(
        g,
        { id: "fl-1", label: "Ground", media: makeMedia("m-1", 2000, 1000, hexSha("same")) },
        ctx,
      ),
    ).graph;
    g = unwrap(
      createRegion(
        g,
        {
          id: "r-1",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.4, 0.4),
          label: "Room 1",
        },
        ctx,
      ),
    ).graph;
    expect(validateGraph(g).ok).toBe(true);

    // 1. Same sha256 -> no graph mutation, nothing flagged
    const sameRes = unwrap(
      replaceFloorPlanMedia(g, "fl-1", makeMedia("m-reupload", 2000, 1000, hexSha("same")), ctx),
    );
    expect(sameRes.flagged_for_review).toBe(false);
    expect(sameRes.flagged_region_count).toBe(0);
    expect(sameRes.graph).toBe(g);

    // 2. Ratio delta = exactly 2% (2040/1000 vs 2000/1000 -> |2.04 - 2.0| / 2.0 = 0.02, NOT > 0.02) -> nothing flagged
    const withinRes = unwrap(
      replaceFloorPlanMedia(g, "fl-1", makeMedia("m-2", 2040, 1000, hexSha("m-2")), ctx),
    );
    expect(withinRes.flagged_for_review).toBe(false);
    expect(withinRes.flagged_region_count).toBe(0);
    expect(withinRes.graph.floor_plans[0]?.replaced_at).toBe(NOW);
    expect(withinRes.graph.regions[0]?.needs_review).toBeUndefined();
    expect(validateGraph(withinRes.graph).ok).toBe(true);

    // 3. Ratio delta > 2% (2100/1000 vs 2000/1000 -> 5% change) -> flags all regions and captures inverse patch data
    const overRes = unwrap(
      replaceFloorPlanMedia(g, "fl-1", makeMedia("m-3", 2100, 1000, hexSha("m-3")), ctx),
    );
    expect(overRes.flagged_for_review).toBe(true);
    expect(overRes.flagged_region_count).toBe(1);
    expect(overRes.previous_media.id).toBe("m-1");
    expect(overRes.previous_needs_review_by_region).toEqual({ "r-1": undefined });
    expect(overRes.graph.regions[0]?.needs_review).toBe(true);
    expect(validateGraph(overRes.graph).ok).toBe(true);
  });
});

describe("edit mode & region mutations (AC-12)", () => {
  it("creates confirmed regions, clears needs_review on geometry edit, updates metadata, and deletes region keeping bound entity", () => {
    const ctx = makeCtx();
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "s-kitchen", title: "Kitchen" }, ctx)).graph;
    g = unwrap(createSpace(g, { id: "s-dining", title: "Dining" }, ctx)).graph;
    g = unwrap(
      addFloorPlan(g, { id: "fl-1", label: "Ground", media: makeMedia("m-1") }, ctx),
    ).graph;

    const created = unwrap(
      createRegion(
        g,
        {
          id: "reg-1",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.4, 0.4),
          label: "Kitchen",
          bound_entity_id: "s-kitchen",
        },
        ctx,
      ),
    );
    expect(created.region.status).toBe("confirmed");
    expect(created.region.confidence).toBeUndefined();
    g = created.graph;
    expect(validateGraph(g).ok).toBe(true);

    // Duplicate space binding on same floor rejected
    const dup = createRegion(
      g,
      {
        id: "reg-2",
        floor_id: "fl-1",
        kind: "room",
        polygon: rect(0.5, 0.5, 0.8, 0.8),
        label: "Kitchen 2",
        bound_entity_id: "s-kitchen",
      },
      ctx,
    );
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error.code).toBe("DUPLICATE_SPACE_REGION_BINDING");

    // Flag needs_review via media replacement, then updateRegionGeometry clears needs_review
    g = unwrap(
      replaceFloorPlanMedia(g, "fl-1", makeMedia("m-wide", 3000, 1000, hexSha("wide")), ctx),
    ).graph;
    expect(g.regions[0]?.needs_review).toBe(true);

    g = unwrap(updateRegionGeometry(g, "reg-1", rect(0.12, 0.12, 0.45, 0.45))).graph;
    expect(g.regions[0]?.needs_review).toBeUndefined();
    expect(g.regions[0]?.polygon).toEqual(rect(0.12, 0.12, 0.45, 0.45));
    expect(validateGraph(g).ok).toBe(true);

    // Update metadata: rename & rebind, then unbind, then change kind
    g = unwrap(
      updateRegionMetadata(g, "reg-1", { label: "Dining Room", bound_entity_id: "s-dining" }),
    ).graph;
    expect(g.regions[0]?.label).toBe("Dining Room");
    expect(g.regions[0]?.bound_entity_id).toBe("s-dining");
    expect(validateGraph(g).ok).toBe(true);

    g = unwrap(updateRegionMetadata(g, "reg-1", { kind: "component" })).graph;
    expect(g.regions[0]?.kind).toBe("component");
    expect(g.regions[0]?.bound_entity_id).toBeUndefined();
    expect(validateGraph(g).ok).toBe(true);

    // Delete region keeps Space intact
    g = unwrap(deleteRegion(g, "reg-1")).graph;
    expect(g.regions).toEqual([]);
    expect(g.spaces["s-dining"]).toBeDefined();
    expect(validateGraph(g).ok).toBe(true);
  });
});

describe("detection review mutations (AC-11)", () => {
  it("confirms suggested regions (creating fixtures or requiring Space picker), rejects suggestions, keeps needs_review, and accepts all", () => {
    const ctx = makeCtx();
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "s-kitchen", title: "Kitchen" }, ctx)).graph;

    const base: CasaOpsGraph = {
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
          id: "reg-fridge-sug",
          floor_id: "fl-1",
          kind: "component",
          polygon: rect(0.15, 0.15, 0.25, 0.25),
          label: "Fridge",
          status: "suggested",
        },
        {
          id: "reg-orphan-sug",
          floor_id: "fl-1",
          kind: "component",
          polygon: rect(0.7, 0.7, 0.8, 0.8),
          label: "Mystery Sensor",
          status: "suggested",
        },
        {
          id: "reg-reject-me",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.7, 0.1, 0.9, 0.3),
          label: "Noise",
          status: "suggested",
        },
      ],
    };

    // Confirming needs_space component without space_id fails
    const failConfirm = confirmRegion(base, "reg-orphan-sug", undefined, ctx);
    expect(failConfirm.ok).toBe(false);

    // Confirming needs_space component WITH explicit space_id succeeds and creates Fixture
    const explicitConfirm = unwrap(
      confirmRegion(
        base,
        "reg-orphan-sug",
        { space_id: "s-kitchen", fixture_kind: "electrical" },
        ctx,
      ),
    );
    expect(explicitConfirm.created_fixture_id).toBeDefined();
    if (explicitConfirm.created_fixture_id) {
      expect(explicitConfirm.graph.fixtures[explicitConfirm.created_fixture_id]?.kind).toBe(
        "electrical",
      );
      expect(explicitConfirm.graph.fixtures[explicitConfirm.created_fixture_id]?.space_id).toBe(
        "s-kitchen",
      );
    }

    // Reject suggested region works; rejecting confirmed region fails
    const afterReject = unwrap(rejectSuggestedRegion(base, "reg-reject-me"));
    expect(afterReject.graph.regions.find((r) => r.id === "reg-reject-me")).toBeUndefined();
    expect(rejectSuggestedRegion(base, "reg-kitchen").ok).toBe(false);

    // Keep reviewed region clears needs_review
    const afterKeep = unwrap(keepReviewedRegion(base, "reg-kitchen"));
    expect(
      afterKeep.graph.regions.find((r) => r.id === "reg-kitchen")?.needs_review,
    ).toBeUndefined();

    // Accept all: keeps reg-kitchen (1), confirms reg-fridge-sug (creates Fridge in Kitchen) & reg-reject-me (2), skips reg-orphan-sug (needs_space)
    const acceptAll = unwrap(acceptAllReviewRegions(base, "fl-1", ctx));
    expect(acceptAll.kept_count).toBe(1);
    expect(acceptAll.confirmed_count).toBe(2);
    expect(acceptAll.skipped_needs_space_region_ids).toEqual(["reg-orphan-sug"]);
    expect(
      acceptAll.graph.regions.find((r) => r.id === "reg-kitchen")?.needs_review,
    ).toBeUndefined();
    expect(acceptAll.graph.regions.find((r) => r.id === "reg-fridge-sug")?.status).toBe(
      "confirmed",
    );
    expect(acceptAll.graph.regions.find((r) => r.id === "reg-orphan-sug")?.status).toBe(
      "suggested",
    );
    expect(validateGraph(acceptAll.graph).ok).toBe(true);
  });
});

describe("moveFixtureToSpace & addWorkOnFixture (AC-7)", () => {
  it("moves a fixture to another space and atomically adds work creating or reusing a deliverable", () => {
    const ctx = makeCtx();
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "s-kitchen", title: "Kitchen" }, ctx)).graph;
    g = unwrap(createSpace(g, { id: "s-pantry", title: "Pantry" }, ctx)).graph;
    g = unwrap(
      createFixture(
        g,
        { id: "f-fridge", title: "Fridge", kind: "appliance", space_id: "s-pantry" },
        ctx,
      ),
    ).graph;

    // Move fixture to Kitchen
    g = unwrap(moveFixtureToSpace(g, "f-fridge", "s-kitchen", ctx)).graph;
    expect(g.fixtures["f-fridge"]?.space_id).toBe("s-kitchen");
    expect(validateGraph(g).ok).toBe(true);

    // 1. Add work with no deliverable_id -> creates new deliverable + TARGETS + task + FULFILLS
    const work1 = unwrap(
      addWorkOnFixture(g, { fixture_id: "f-fridge", task_title: "Fix door seal" }, ctx),
    );
    expect(work1.created_deliverable).toBe(true);
    expect(work1.graph.deliverables[work1.deliverable_id]?.title).toBe("Fix door seal");
    expect(work1.graph.tasks[work1.task_id]?.title).toBe("Fix door seal");
    expect(
      work1.graph.edges.targets.some(
        (e) => e.deliverable_id === work1.deliverable_id && e.fixture_id === "f-fridge",
      ),
    ).toBe(true);
    expect(
      work1.graph.edges.fulfills.some(
        (e) => e.task_id === work1.task_id && e.deliverable_id === work1.deliverable_id,
      ),
    ).toBe(true);
    expect(validateGraph(work1.graph).ok).toBe(true);

    // 2. Add work reusing existing open deliverable -> does not create new deliverable
    const work2 = unwrap(
      addWorkOnFixture(
        work1.graph,
        {
          fixture_id: "f-fridge",
          task_title: "Measure gasket",
          deliverable_id: work1.deliverable_id,
        },
        ctx,
      ),
    );
    expect(work2.created_deliverable).toBe(false);
    expect(work2.deliverable_id).toBe(work1.deliverable_id);
    expect(
      work2.graph.edges.fulfills.some(
        (e) => e.task_id === work2.task_id && e.deliverable_id === work1.deliverable_id,
      ),
    ).toBe(true);
    expect(validateGraph(work2.graph).ok).toBe(true);

    // 3. Reject adding work to a done deliverable (atomic failure)
    let gDone = unwrap(createDeliverable(g, { id: "d-done", title: "Old repair" }, ctx)).graph;
    gDone = unwrap(addTargets(gDone, "d-done", "f-fridge")).graph;
    gDone = unwrap(transitionStatus(gDone, "d-done", "done", ctx, "2026-06-01")).graph;
    const failDone = addWorkOnFixture(
      gDone,
      { fixture_id: "f-fridge", task_title: "New task", deliverable_id: "d-done" },
      ctx,
    );
    expect(failDone.ok).toBe(false);
    if (!failDone.ok) {
      expect(failDone.error.code).toBe("CONTAINMENT_INCONSISTENCY");
    }

    // 4. Reusing existing deliverable that does not yet target fixture adds TARGETS edge automatically
    const gLooseDeliv = unwrap(
      createDeliverable(g, { id: "d-loose", title: "General maintenance" }, ctx),
    ).graph;
    const work3 = unwrap(
      addWorkOnFixture(
        gLooseDeliv,
        { fixture_id: "f-fridge", task_title: "Clean coils", deliverable_id: "d-loose" },
        ctx,
      ),
    );
    expect(work3.created_deliverable).toBe(false);
    expect(
      work3.graph.edges.targets.some(
        (e) => e.deliverable_id === "d-loose" && e.fixture_id === "f-fridge",
      ),
    ).toBe(true);

    // 5. Explicit new_deliverable_title & validation errors
    const work4 = unwrap(
      addWorkOnFixture(
        g,
        {
          fixture_id: "f-fridge",
          task_title: "Order hose",
          new_deliverable_title: "Replace water line",
        },
        ctx,
      ),
    );
    expect(work4.graph.deliverables[work4.deliverable_id]?.title).toBe("Replace water line");
    expect(addWorkOnFixture(g, { fixture_id: "f-missing", task_title: "X" }, ctx).ok).toBe(false);
    expect(addWorkOnFixture(g, { fixture_id: "f-fridge", task_title: "   " }, ctx).ok).toBe(false);
    expect(
      addWorkOnFixture(
        g,
        { fixture_id: "f-fridge", task_title: "X", deliverable_id: "d-missing" },
        ctx,
      ).ok,
    ).toBe(false);
    expect(
      addWorkOnFixture(
        g,
        { fixture_id: "f-fridge", task_title: "X", new_deliverable_title: "   " },
        ctx,
      ).ok,
    ).toBe(false);
    expect(moveFixtureToSpace(g, "f-missing", "s-kitchen", ctx).ok).toBe(false);
  });

  it("enforces all validation guards across floor, region, and review mutations", () => {
    const ctx = makeCtx();
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "s-1", title: "Room 1" }, ctx)).graph;
    g = unwrap(
      createFixture(g, { id: "f-1", title: "Lamp", kind: "lighting", space_id: "s-1" }, ctx),
    ).graph;
    g = unwrap(
      createFixture(g, { id: "f-2", title: "Sconce", kind: "lighting", space_id: "s-1" }, ctx),
    ).graph;

    // addFloorPlan guards (including strict 64-char lowercase hex sha256 & remote validation)
    expect(addFloorPlan(g, { label: "  ", media: makeMedia("m-1") }, ctx).ok).toBe(false);
    expect(
      addFloorPlan(g, { label: "Ground", space_id: "s-missing", media: makeMedia("m-1") }, ctx).ok,
    ).toBe(false);
    expect(addFloorPlan(g, { label: "Ground", order: -1, media: makeMedia("m-1") }, ctx).ok).toBe(
      false,
    );
    expect(
      addFloorPlan(g, { label: "Ground", media: { ...makeMedia("m-1"), sha256: "" } }, ctx).ok,
    ).toBe(false);
    expect(
      addFloorPlan(
        g,
        { label: "Ground", media: { ...makeMedia("m-1"), sha256: "not-64-hex" } },
        ctx,
      ).ok,
    ).toBe(false);
    expect(
      addFloorPlan(
        g,
        { label: "Ground", media: { ...makeMedia("m-1"), sha256: "A".repeat(64) } },
        ctx,
      ).ok,
    ).toBe(false);
    expect(
      addFloorPlan(
        g,
        {
          label: "Ground",
          media: { ...makeMedia("m-1"), remote: { provider: "firebase_storage", path: "   " } },
        },
        ctx,
      ).ok,
    ).toBe(false);
    expect(
      addFloorPlan(g, { label: "Ground", media: { ...makeMedia("m-1"), width: 0 } }, ctx).ok,
    ).toBe(false);
    expect(
      addFloorPlan(g, { label: "Ground", media: { ...makeMedia("m-1"), height: -5 } }, ctx).ok,
    ).toBe(false);
    expect(
      addFloorPlan(g, { label: "Ground", media: { ...makeMedia("m-1"), byte_size: 0 } }, ctx).ok,
    ).toBe(false);
    expect(addFloorPlan(g, { label: "Ground", media: makeMedia("m-1") }, { now: NOW }).ok).toBe(
      false,
    ); // missing nextId

    const fl1 = unwrap(
      addFloorPlan(
        g,
        {
          label: "Ground",
          media: {
            ...makeMedia("m-1"),
            remote: { provider: "firebase_storage", path: "households/h1/media/m-1.png" },
          },
        },
        ctx,
      ),
    );
    g = fl1.graph;
    expect(validateGraph(g).ok).toBe(true);
    const fl2 = unwrap(
      addFloorPlan(g, { id: "fl-2", label: "Upper", media: makeMedia("m-2") }, ctx),
    );
    g = fl2.graph;
    expect(addFloorPlan(g, { id: "fl-2", label: "Dup", media: makeMedia("m-3") }, ctx).ok).toBe(
      false,
    );
    // Duplicate FloorPlan.order rejected
    const dupOrderRes = addFloorPlan(
      g,
      { id: "fl-3", label: "Attic", order: 0, media: makeMedia("m-3") },
      ctx,
    );
    expect(dupOrderRes.ok).toBe(false);
    if (!dupOrderRes.ok) expect(dupOrderRes.error.code).toBe("INVALID_FIELD");

    // rename / reorder / delete / replace guards
    expect(renameFloorPlan(g, "fl-missing", "New").ok).toBe(false);
    expect(renameFloorPlan(g, "fl-2", "   ").ok).toBe(false);
    expect(reorderFloorPlans(g, ["fl-2"]).ok).toBe(false);
    expect(reorderFloorPlans(g, ["fl-2", "fl-missing"]).ok).toBe(false);
    expect(reorderFloorPlans(g, ["fl-2", "fl-2"]).ok).toBe(false);
    expect(deleteFloorPlan(g, "fl-missing").ok).toBe(false);
    expect(replaceFloorPlanMedia(g, "fl-missing", makeMedia("m-3"), ctx).ok).toBe(false);
    expect(replaceFloorPlanMedia(g, "fl-2", makeMedia("m-3"), { now: "bad-ts" }).ok).toBe(false);
    expect(replaceFloorPlanMedia(g, "fl-2", { ...makeMedia("m-3"), sha256: "short" }, ctx).ok).toBe(
      false,
    );

    // createRegion / duplicate fixture across floors / geometry / metadata / delete guards
    expect(
      createRegion(
        g,
        { floor_id: "fl-missing", kind: "room", polygon: rect(0.1, 0.1, 0.2, 0.2), label: "R" },
        ctx,
      ).ok,
    ).toBe(false);
    expect(
      createRegion(
        g,
        { floor_id: "fl-2", kind: "room", polygon: rect(0.1, 0.1, 0.2, 0.2), label: "  " },
        ctx,
      ).ok,
    ).toBe(false);
    expect(
      createRegion(g, { floor_id: "fl-2", kind: "room", polygon: [[0.1, 0.1]], label: "R" }, ctx)
        .ok,
    ).toBe(false);
    expect(
      createRegion(
        g,
        {
          floor_id: "fl-2",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.2, 0.2),
          label: "R",
          bound_entity_id: "s-missing",
        },
        ctx,
      ).ok,
    ).toBe(false);
    expect(
      createRegion(
        g,
        {
          floor_id: "fl-2",
          kind: "component",
          polygon: rect(0.1, 0.1, 0.2, 0.2),
          label: "C",
          bound_entity_id: "f-missing",
        },
        ctx,
      ).ok,
    ).toBe(false);

    g = unwrap(
      createRegion(
        g,
        {
          id: "reg-lamp",
          floor_id: fl1.floor_plan.id,
          kind: "component",
          polygon: rect(0.1, 0.1, 0.2, 0.2),
          label: "Lamp",
          bound_entity_id: "f-1",
        },
        ctx,
      ),
    ).graph;
    // Duplicate fixture binding on ANOTHER floor rejected!
    const dupFix = createRegion(
      g,
      {
        id: "reg-lamp-2",
        floor_id: "fl-2",
        kind: "component",
        polygon: rect(0.1, 0.1, 0.2, 0.2),
        label: "Lamp 2",
        bound_entity_id: "f-1",
      },
      ctx,
    );
    expect(dupFix.ok).toBe(false);
    if (!dupFix.ok) expect(dupFix.error.code).toBe("DUPLICATE_FIXTURE_REGION_BINDING");

    expect(updateRegionGeometry(g, "reg-missing", rect(0.1, 0.1, 0.2, 0.2)).ok).toBe(false);
    expect(updateRegionGeometry(g, "reg-lamp", [[0.1, 0.1]]).ok).toBe(false);
    expect(updateRegionMetadata(g, "reg-missing", { label: "X" }).ok).toBe(false);
    expect(updateRegionMetadata(g, "reg-lamp", { label: "  " }).ok).toBe(false);
    // Unbind via null
    const unbound = unwrap(updateRegionMetadata(g, "reg-lamp", { bound_entity_id: null }));
    expect(unbound.graph.regions[0]?.bound_entity_id).toBeUndefined();
    expect(deleteRegion(g, "reg-missing").ok).toBe(false);

    // Review mutation guards
    expect(confirmRegion(g, "reg-missing", undefined, ctx).ok).toBe(false);
    expect(confirmRegion(g, "reg-lamp", undefined, ctx).ok).toBe(true); // already confirmed -> no-op
    expect(rejectSuggestedRegion(g, "reg-missing").ok).toBe(false);
    expect(keepReviewedRegion(g, "reg-missing").ok).toBe(false);
    expect(acceptAllReviewRegions(g, "fl-missing", ctx).ok).toBe(false);

    // Pre-bound suggested component referencing already-bound fixture f-1 must be rejected
    const withDuplicatePrebound: CasaOpsGraph = {
      ...g,
      regions: [
        ...g.regions,
        {
          id: "reg-sug-dup-comp",
          floor_id: "fl-2",
          kind: "component",
          polygon: rect(0.2, 0.2, 0.3, 0.3),
          label: "Dup Lamp",
          status: "suggested",
          bound_entity_id: "f-1",
        },
      ],
    };
    const dupPreboundConfirm = confirmRegion(
      withDuplicatePrebound,
      "reg-sug-dup-comp",
      undefined,
      ctx,
    );
    expect(dupPreboundConfirm.ok).toBe(false);
    if (!dupPreboundConfirm.ok) {
      expect(dupPreboundConfirm.error.code).toBe("DUPLICATE_FIXTURE_REGION_BINDING");
    }

    // Confirming a suggested component pre-bound to distinct fixture f-2 + acceptAll across all floors
    const withSuggestedBound: CasaOpsGraph = {
      ...g,
      regions: [
        ...g.regions,
        {
          id: "reg-sug-room",
          floor_id: "fl-2",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.5, 0.5),
          label: "Room",
          status: "suggested",
          bound_entity_id: "s-1",
        },
        {
          id: "reg-sug-comp-bound",
          floor_id: "fl-2",
          kind: "component",
          polygon: rect(0.2, 0.2, 0.3, 0.3),
          label: "Prebound",
          status: "suggested",
          bound_entity_id: "f-2",
        },
      ],
    };
    expect(
      confirmRegion(withSuggestedBound, "reg-sug-room", { space_id: "s-missing" }, ctx).ok,
    ).toBe(false);
    const acceptAll = unwrap(acceptAllReviewRegions(withSuggestedBound, undefined, ctx));
    expect(acceptAll.confirmed_count).toBe(2);
    expect(acceptAll.skipped_needs_space_region_ids).toEqual([]);
    expect(validateGraph(acceptAll.graph).ok).toBe(true);
  });
});

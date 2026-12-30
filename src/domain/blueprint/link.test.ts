import { describe, expect, it } from "vitest";
import { createEmptyGraph } from "../graph";
import {
  addDependency,
  addFulfills,
  addInSpace,
  addTargets,
  createDeliverable,
  createFixture,
  createSpace,
  createTask,
  transitionStatus,
} from "../mutations";
import type { CasaOpsGraph, MediaRef, NormalizedPoint } from "../types";
import { applyMapLink, resolveMapLink } from "./link";

const NOW = "2026-06-01T10:00:00Z";

function makeCtx() {
  let seq = 1;
  return {
    now: NOW,
    nextId: () => `link-${seq++}`,
  };
}

function hexSha(seed: string): string {
  let hex = "";
  for (let i = 0; i < seed.length; i += 1) {
    hex += seed.charCodeAt(i).toString(16).padStart(2, "0");
  }
  return hex.padEnd(64, "0").slice(0, 64);
}

function makeMedia(id: string): MediaRef {
  return {
    id,
    sha256: hexSha(id),
    mime: "image/png",
    width: 1000,
    height: 800,
    byte_size: 10000,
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

function buildBaseGraph(): CasaOpsGraph {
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
    createFixture(
      g,
      { id: "f-sink", title: "Sink", kind: "plumbing_fixture", space_id: "s-kitchen" },
      ctx,
    ),
  ).graph;
  g = unwrap(
    createFixture(
      g,
      { id: "f-oven", title: "Oven", kind: "appliance", space_id: "s-kitchen" },
      ctx,
    ),
  ).graph;
  g = unwrap(createDeliverable(g, { id: "d-fridge-1", title: "Fix fridge seal" }, ctx)).graph;
  g = unwrap(addTargets(g, "d-fridge-1", "f-fridge")).graph;

  g = unwrap(createDeliverable(g, { id: "d-oven-1", title: "Calibrate oven" }, ctx)).graph;
  g = unwrap(createDeliverable(g, { id: "d-oven-2", title: "Replace oven rack" }, ctx)).graph;
  g = unwrap(addTargets(g, "d-oven-1", "f-oven")).graph;
  g = unwrap(addTargets(g, "d-oven-2", "f-oven")).graph;

  g = unwrap(createDeliverable(g, { id: "d-loose", title: "Paint ceiling" }, ctx)).graph;
  g = unwrap(createTask(g, { id: "t-loose", title: "Order gasket" }, ctx)).graph;

  return {
    ...g,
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
        polygon: rect(0.12, 0.12, 0.2, 0.2),
        label: "Fridge",
        status: "confirmed",
        bound_entity_id: "f-fridge",
      },
      {
        id: "reg-sink",
        floor_id: "fl-1",
        kind: "component",
        polygon: rect(0.25, 0.12, 0.35, 0.2),
        label: "Sink",
        status: "confirmed",
        bound_entity_id: "f-sink",
      },
      {
        id: "reg-oven",
        floor_id: "fl-1",
        kind: "component",
        polygon: rect(0.4, 0.12, 0.5, 0.2),
        label: "Oven",
        status: "confirmed",
        bound_entity_id: "f-oven",
      },
      {
        id: "reg-unbound",
        floor_id: "fl-1",
        kind: "room",
        polygon: rect(0.7, 0.1, 0.9, 0.4),
        label: "Porch",
        status: "confirmed",
      },
      {
        id: "reg-suggested",
        floor_id: "fl-1",
        kind: "room",
        polygon: rect(0.7, 0.5, 0.9, 0.8),
        label: "Pantry",
        status: "suggested",
        bound_entity_id: "s-kitchen",
      },
    ],
  };
}

describe("resolveMapLink & applyMapLink (AC-9)", () => {
  it("handles all five rows of the §6.6 link table", () => {
    const ctx = makeCtx();
    const g = buildBaseGraph();

    // Row 1: Deliverable + Room -> add_in_space
    expect(resolveMapLink(g, "d-loose", "reg-kitchen")).toEqual({
      action: "add_in_space",
      entity_id: "d-loose",
      space_id: "s-kitchen",
    });
    const afterRow1 = unwrap(
      applyMapLink(g, { kind: "in_space", entity_id: "d-loose", space_id: "s-kitchen" }, ctx),
    );
    expect(resolveMapLink(afterRow1.graph, "d-loose", "reg-kitchen")).toEqual({
      action: "noop",
      reason: "already_linked",
    });

    // Row 2: Deliverable + Component -> add_targets
    expect(resolveMapLink(g, "d-loose", "reg-sink")).toEqual({
      action: "add_targets",
      entity_id: "d-loose",
      fixture_id: "f-sink",
    });
    const afterRow2 = unwrap(
      applyMapLink(g, { kind: "targets", entity_id: "d-loose", fixture_id: "f-sink" }, ctx),
    );
    expect(resolveMapLink(afterRow2.graph, "d-loose", "reg-sink")).toEqual({
      action: "noop",
      reason: "already_linked",
    });

    // Row 3: Task + Room -> add_in_space
    expect(resolveMapLink(g, "t-loose", "reg-kitchen")).toEqual({
      action: "add_in_space",
      entity_id: "t-loose",
      space_id: "s-kitchen",
    });

    // Row 4a: Task + Component with 1 open targeting deliverable -> add_fulfills with disclosure
    const row4a = resolveMapLink(g, "t-loose", "reg-fridge");
    expect(row4a).toEqual({
      action: "add_fulfills",
      task_id: "t-loose",
      deliverable_id: "d-fridge-1",
      disclosure: "Fix fridge seal stays open until this task is done",
    });

    // Row 4b: Task + Component with 2+ open targeting deliverables -> choose_fulfills
    const row4b = resolveMapLink(g, "t-loose", "reg-oven");
    expect(row4b.action).toBe("choose_fulfills");
    if (row4b.action === "choose_fulfills") {
      expect(row4b.candidate_deliverable_ids).toHaveLength(2);
      expect(row4b.candidate_deliverable_ids).toEqual(
        expect.arrayContaining(["d-oven-1", "d-oven-2"]),
      );
    }
    const afterMulti = unwrap(
      applyMapLink(
        g,
        { kind: "fulfills", task_id: "t-loose", deliverable_ids: ["d-oven-1", "d-oven-2"] },
        ctx,
      ),
    );
    expect(afterMulti.graph.edges.fulfills).toHaveLength(2);
    expect(resolveMapLink(afterMulti.graph, "t-loose", "reg-oven")).toEqual({
      action: "noop",
      reason: "already_linked",
    });

    // Row 5: Task + Component without open targeting deliverable -> prompt_create_or_room
    expect(resolveMapLink(g, "t-loose", "reg-sink")).toEqual({
      action: "prompt_create_or_room",
      task_id: "t-loose",
      fixture_id: "f-sink",
      room_space_id: "s-kitchen",
      suggested_deliverable_title: "Order gasket",
    });

    const afterCreate = unwrap(
      applyMapLink(
        g,
        {
          kind: "create_and_link",
          task_id: "t-loose",
          fixture_id: "f-sink",
          deliverable_title: "Fix sink gasket",
        },
        ctx,
      ),
    );
    expect(afterCreate.created_deliverable_id).toBeDefined();
    expect(
      afterCreate.graph.edges.targets.some(
        (e) => e.entity_id === afterCreate.created_deliverable_id && e.fixture_id === "f-sink",
      ),
    ).toBe(true);
    expect(
      afterCreate.graph.edges.fulfills.some(
        (e) => e.task_id === "t-loose" && e.deliverable_id === afterCreate.created_deliverable_id,
      ),
    ).toBe(true);
  });

  it("rejects unbound/suggested regions, invalid entities, G_prec cycles, and done deliverables", () => {
    const ctx = makeCtx();
    let g = buildBaseGraph();

    expect(resolveMapLink(g, "t-loose", "reg-unbound")).toMatchObject({
      action: "rejected",
      reason: "unbound_region",
    });
    expect(resolveMapLink(g, "t-loose", "reg-suggested")).toMatchObject({
      action: "rejected",
      reason: "suggested_region",
    });
    expect(resolveMapLink(g, "missing-id", "reg-kitchen")).toMatchObject({
      action: "rejected",
      reason: "entity_not_found",
    });
    expect(resolveMapLink(g, "t-loose", "missing-reg")).toMatchObject({
      action: "rejected",
      reason: "region_not_found",
    });
    expect(resolveMapLink(g, "s-kitchen", "reg-kitchen")).toMatchObject({
      action: "rejected",
      reason: "unsupported_entity_type",
    });

    // G_prec cycle: if t-loose depends_on d-fridge-1, then t-loose FULFILLS d-fridge-1 creates a cycle!
    const gCycle = unwrap(addDependency(g, "d-fridge-1", "t-loose")).graph;
    const cycleRes = resolveMapLink(gCycle, "t-loose", "reg-fridge");
    expect(cycleRes.action).toBe("rejected");
    if (cycleRes.action === "rejected") {
      expect(cycleRes.reason).toBe("cycle");
      expect(cycleRes.cycle).toBeDefined();
    }
    const applyCycle = applyMapLink(
      gCycle,
      { kind: "fulfills", task_id: "t-loose", deliverable_ids: ["d-fridge-1"] },
      ctx,
    );
    expect(applyCycle.ok).toBe(false);
    if (!applyCycle.ok) {
      expect(applyCycle.error.code).toBe("G_PREC_CYCLE");
    }

    // Done deliverable cannot accept an open task via applyMapLink (never silently reopens)
    g = unwrap(transitionStatus(g, "d-fridge-1", "done", ctx, "2026-06-01")).graph;
    const applyDone = applyMapLink(
      g,
      { kind: "fulfills", task_id: "t-loose", deliverable_ids: ["d-fridge-1"] },
      ctx,
    );
    expect(applyDone.ok).toBe(false);
    if (!applyDone.ok) {
      expect(applyDone.error.code).toBe("CONTAINMENT_INCONSISTENCY");
    }
    // And resolveMapLink on reg-fridge now has 0 open targeting deliverables -> prompt_create_or_room
    expect(resolveMapLink(g, "t-loose", "reg-fridge").action).toBe("prompt_create_or_room");

    // Verify existing in_space no-op for task
    const gWithInSpace = unwrap(addInSpace(g, "t-loose", "s-kitchen")).graph;
    expect(resolveMapLink(gWithInSpace, "t-loose", "reg-kitchen")).toEqual({
      action: "noop",
      reason: "already_linked",
    });
    // Verify already fulfilled single deliverable returns noop
    const gWithFulfills = unwrap(addFulfills(buildBaseGraph(), "t-loose", "d-fridge-1")).graph;
    expect(resolveMapLink(gWithFulfills, "t-loose", "reg-fridge")).toEqual({
      action: "noop",
      reason: "already_linked",
    });

    // Dangling bound_entity_id on room or component region -> unbound_region
    const danglingGraph: CasaOpsGraph = {
      ...buildBaseGraph(),
      regions: [
        {
          id: "reg-dangling-room",
          floor_id: "fl-1",
          kind: "room",
          polygon: rect(0.1, 0.1, 0.2, 0.2),
          label: "Ghost Room",
          status: "confirmed",
          bound_entity_id: "s-missing",
        },
        {
          id: "reg-dangling-comp",
          floor_id: "fl-1",
          kind: "component",
          polygon: rect(0.3, 0.3, 0.4, 0.4),
          label: "Ghost Fixture",
          status: "confirmed",
          bound_entity_id: "f-missing",
        },
      ],
    };
    expect(resolveMapLink(danglingGraph, "t-loose", "reg-dangling-room")).toMatchObject({
      action: "rejected",
      reason: "unbound_region",
    });
    expect(resolveMapLink(danglingGraph, "t-loose", "reg-dangling-comp")).toMatchObject({
      action: "rejected",
      reason: "unbound_region",
    });

    // Multi-deliverable fixture where ALL candidates would cycle -> rejected with cycle
    let gMultiCycle = buildBaseGraph();
    gMultiCycle = unwrap(addDependency(gMultiCycle, "d-oven-1", "t-loose")).graph;
    gMultiCycle = unwrap(addDependency(gMultiCycle, "d-oven-2", "t-loose")).graph;
    const multiCycleRes = resolveMapLink(gMultiCycle, "t-loose", "reg-oven");
    expect(multiCycleRes).toMatchObject({ action: "rejected", reason: "cycle" });

    // applyMapLink validation errors
    const base = buildBaseGraph();
    expect(
      applyMapLink(base, { kind: "fulfills", task_id: "t-loose", deliverable_ids: [] }, ctx).ok,
    ).toBe(false);
    expect(
      applyMapLink(
        base,
        {
          kind: "create_and_link",
          task_id: "missing-t",
          fixture_id: "f-sink",
          deliverable_title: "X",
        },
        ctx,
      ).ok,
    ).toBe(false);
    expect(
      applyMapLink(
        base,
        {
          kind: "create_and_link",
          task_id: "t-loose",
          fixture_id: "missing-f",
          deliverable_title: "X",
        },
        ctx,
      ).ok,
    ).toBe(false);
    expect(
      applyMapLink(
        base,
        {
          kind: "create_and_link",
          task_id: "t-loose",
          fixture_id: "f-sink",
          deliverable_title: "   ",
        },
        ctx,
      ).ok,
    ).toBe(false);
    expect(
      applyMapLink(base, { kind: "in_space", entity_id: "missing", space_id: "s-kitchen" }, ctx).ok,
    ).toBe(false);
    expect(
      applyMapLink(base, { kind: "targets", entity_id: "missing", fixture_id: "f-sink" }, ctx).ok,
    ).toBe(false);
  });

  it("links recurring tasks directly to confirmed Component Fixture regions via add_targets (AC-3)", () => {
    const ctx = makeCtx();
    const base = buildBaseGraph();
    const baseTask = base.tasks["t-loose"];
    if (baseTask === undefined) {
      throw new Error("Missing t-loose fixture");
    }
    const g: CasaOpsGraph = {
      ...base,
      tasks: {
        ...base.tasks,
        "t-rec": {
          ...baseTask,
          id: "t-rec",
          title: "Clean Fridge Coils",
          recurrence: { mode: "after_completion", interval: 6, unit: "month" },
        },
      },
    };

    // Recurring task + Component with existing open deliverable STILL resolves directly to add_targets (no FULFILLS)
    const res = resolveMapLink(g, "t-rec", "reg-fridge");
    expect(res).toEqual({
      action: "add_targets",
      entity_id: "t-rec",
      fixture_id: "f-fridge",
    });

    // Recurring task + Component without open deliverable ALSO resolves directly to add_targets (no prompt_create_or_room)
    expect(resolveMapLink(g, "t-rec", "reg-sink")).toEqual({
      action: "add_targets",
      entity_id: "t-rec",
      fixture_id: "f-sink",
    });

    // applyMapLink links the recurring task directly via TARGETS without creating any Deliverable
    const beforeDeliverableCount = Object.keys(g.deliverables).length;
    const appliedRecurring = unwrap(
      applyMapLink(g, { kind: "targets", entity_id: "t-rec", fixture_id: "f-fridge" }, ctx),
    );
    expect(appliedRecurring.created_deliverable_id).toBeUndefined();
    expect(Object.keys(appliedRecurring.graph.deliverables)).toHaveLength(beforeDeliverableCount);
    expect(
      appliedRecurring.graph.edges.targets.some(
        (e) => e.entity_id === "t-rec" && e.fixture_id === "f-fridge",
      ),
    ).toBe(true);

    // Already targeting f-fridge -> noop already_linked
    expect(resolveMapLink(appliedRecurring.graph, "t-rec", "reg-fridge")).toEqual({
      action: "noop",
      reason: "already_linked",
    });

    // applyMapLink accepts entity_id on targets kind for deliverables as well
    const appliedDeliverable = unwrap(
      applyMapLink(g, { kind: "targets", entity_id: "d-loose", fixture_id: "f-sink" }, ctx),
    );
    expect(
      appliedDeliverable.graph.edges.targets.some(
        (e) => e.entity_id === "d-loose" && e.fixture_id === "f-sink",
      ),
    ).toBe(true);
  });
});

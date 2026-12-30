import { describe, expect, it } from "vitest";
import { deriveGraphState } from "../derive";
import { createEmptyGraph } from "../graph";
import {
  addAdvances,
  addDependency,
  addFulfills,
  addHasContact,
  addInBundle,
  addInSpace,
} from "../mutations/edges";
import {
  createBundle,
  createContact,
  createDeliverable,
  createGate,
  createSpace,
  createTask,
} from "../mutations/entities";
import { transitionStatus } from "../mutations/transition";
import type { CasaOpsGraph } from "../types";
import {
  buildSpaceTreeOptions,
  createFilterMatchIndex,
  expandSpaceFilterIds,
  matchesBundleFilter,
  matchesContactFilter,
  matchesSpaceFilter,
  matchesTaskSearchQuery,
} from "./filterMatching";

const NOW = "2026-05-01T10:00:00Z";
const TODAY = "2026-05-01";

function buildFilterFixtureGraph() {
  let g = createEmptyGraph();
  let seq = 0;
  const ctx = { now: NOW, nextId: () => `aux_${++seq}` };

  const must = <T extends { readonly graph: CasaOpsGraph }>(res: {
    readonly ok: boolean;
    readonly value?: T;
    readonly error?: { readonly message: string };
  }): CasaOpsGraph => {
    if (!res.ok || res.value === undefined) {
      throw new Error(res.error?.message ?? "Unexpected domain error");
    }
    return res.value.graph;
  };

  // Spaces: Home -> Kitchen -> Pantry, and Garage
  g = must(createSpace(g, { id: "sp_home", title: "Home" }, ctx));
  g = must(createSpace(g, { id: "sp_kitchen", title: "Kitchen", parent_id: "sp_home" }, ctx));
  g = must(createSpace(g, { id: "sp_pantry", title: "Pantry", parent_id: "sp_kitchen" }, ctx));
  g = must(createSpace(g, { id: "sp_garage", title: "Garage" }, ctx));

  // Bundles
  g = must(createBundle(g, { id: "bd_elec", title: "Electrical", kind: "vendor_quote" }, ctx));
  g = must(createBundle(g, { id: "bd_plumb", title: "Plumbing", kind: "vendor_quote" }, ctx));

  // Contacts
  g = must(createContact(g, { id: "ct_alice", name: "Alice" }, ctx));
  g = must(createContact(g, { id: "ct_bob", name: "Bob" }, ctx));
  g = must(createContact(g, { id: "ct_rej", name: "Rejected" }, ctx));

  // Deliverables
  g = must(createDeliverable(g, { id: "dl_active", title: "Kitchen Outlets" }, ctx));
  g = must(createDeliverable(g, { id: "dl_canceled", title: "Canceled Island" }, ctx));
  g = must(createDeliverable(g, { id: "dl_garage", title: "Garage Panel" }, ctx));
  g = must(transitionStatus(g, "dl_canceled", "canceled", ctx, TODAY));

  // Tasks: parent fulfills dl_active; child inherits via ancestor task's fulfilled deliverable & bundle
  g = must(
    createTask(g, { id: "tk_parent", title: "Rough-In Wiring", execution_type: "vendor" }, ctx),
  );
  g = must(
    createTask(
      g,
      { id: "tk_child", title: "Pull Conduit", execution_type: "vendor", parent_id: "tk_parent" },
      ctx,
    ),
  );
  g = must(
    createTask(g, { id: "tk_direct_space", title: "Direct Pantry", execution_type: "diy" }, ctx),
  );
  g = must(
    createTask(
      g,
      {
        id: "tk_child_of_direct",
        title: "Shelf Brackets",
        execution_type: "diy",
        parent_id: "tk_direct_space",
      },
      ctx,
    ),
  );
  g = must(
    createTask(g, { id: "tk_canceled_ful", title: "Canceled Child", execution_type: "diy" }, ctx),
  );
  g = must(
    createTask(g, { id: "tk_adv", title: "Submit Permit Packet", execution_type: "outreach" }, ctx),
  );
  g = must(createTask(g, { id: "tk_orphan", title: "Unlinked Task", execution_type: "diy" }, ctx));

  // Gates: umbrella -> sub-gate -> dependent / advancing task
  g = must(
    createGate(g, { id: "gt_umbrella", title: "City Approvals", ball_in_court: "external" }, ctx),
  );
  g = must(
    createGate(
      g,
      { id: "gt_sub", title: "Electrical Permit", parent_id: "gt_umbrella", ball_in_court: "me" },
      ctx,
    ),
  );
  g = must(
    createGate(g, { id: "gt_adv_only", title: "Inspection Slot", ball_in_court: "me" }, ctx),
  );
  g = must(createGate(g, { id: "gt_unlinked", title: "Other Gate", ball_in_court: "me" }, ctx));

  // Wire Spaces & Bundles
  g = must(addInSpace(g, "dl_active", "sp_kitchen"));
  g = must(addInSpace(g, "dl_canceled", "sp_kitchen"));
  g = must(addInSpace(g, "dl_garage", "sp_garage"));
  g = must(addInSpace(g, "tk_direct_space", "sp_pantry"));
  g = must(addInSpace(g, "tk_adv", "sp_garage"));

  g = must(addInBundle(g, "dl_active", "bd_elec"));
  g = must(addInBundle(g, "dl_canceled", "bd_elec"));
  g = must(addInBundle(g, "tk_direct_space", "bd_plumb"));
  g = must(addInBundle(g, "tk_adv", "bd_elec"));

  // Wire Fulfills / DependsOn / Advances
  g = must(addFulfills(g, "tk_parent", "dl_active"));
  g = must(addFulfills(g, "tk_canceled_ful", "dl_canceled"));
  g = must(addDependency(g, "dl_active", "gt_sub"));
  g = must(addAdvances(g, "tk_adv", "gt_adv_only"));

  // Wire Contacts
  g = must(addHasContact(g, "gt_umbrella", "ct_alice", null));
  g = must(addHasContact(g, "bd_elec", "ct_bob", "candidate"));
  g = must(addHasContact(g, "bd_elec", "ct_rej", "rejected"));
  g = must(addHasContact(g, "tk_direct_space", "ct_alice", null));

  const derivedRes = deriveGraphState(g, TODAY);
  if (!derivedRes.ok) {
    throw new Error(derivedRes.error.message);
  }
  return { graph: g, derived: derivedRes.value };
}

describe("filterMatching", () => {
  it("expands selected spaces transitively and preserves unknown space IDs so filtering stays active", () => {
    const { graph } = buildFilterFixtureGraph();
    const index = createFilterMatchIndex(graph);

    expect(expandSpaceFilterIds(graph, ["sp_home"], index)).toEqual(
      new Set(["sp_home", "sp_kitchen", "sp_pantry"]),
    );
    expect(expandSpaceFilterIds(graph, ["sp_kitchen"])).toEqual(
      new Set(["sp_kitchen", "sp_pantry"]),
    );
    const missingSet = expandSpaceFilterIds(graph, ["sp_missing"], index);
    expect(missingSet).toEqual(new Set(["sp_missing"]));
    expect(matchesSpaceFilter(index, "dl_active", missingSet)).toBe(false);
  });

  it("matches spaces inclusively across deliverables, ancestor tasks' fulfilled deliverables, advancing tasks, and sub-gates", () => {
    const { graph } = buildFilterFixtureGraph();
    const index = createFilterMatchIndex(graph);
    const kitchenSet = expandSpaceFilterIds(graph, ["sp_kitchen"], index);
    const garageSet = expandSpaceFilterIds(graph, ["sp_garage"], index);

    // Empty filter always matches
    expect(matchesSpaceFilter(index, "tk_orphan", new Set())).toBe(true);

    // Deliverable direct match & mismatch
    expect(matchesSpaceFilter(index, "dl_active", kitchenSet)).toBe(true);
    expect(matchesSpaceFilter(index, "dl_garage", kitchenSet)).toBe(false);

    // Task direct space, inherited ancestor space, and inherited via ancestor task's fulfilled deliverable
    expect(matchesSpaceFilter(index, "tk_direct_space", kitchenSet)).toBe(true);
    expect(matchesSpaceFilter(index, "tk_child_of_direct", kitchenSet)).toBe(true);
    expect(matchesSpaceFilter(index, "tk_parent", kitchenSet)).toBe(true);
    expect(matchesSpaceFilter(index, "tk_child", kitchenSet)).toBe(true);

    // Canceled fulfilled deliverable does NOT confer space match
    expect(matchesSpaceFilter(index, "tk_canceled_ful", kitchenSet)).toBe(false);

    // Gate matches via dependent deliverable, via sub-gate (umbrella -> sub -> dl_active), and via advancing task
    expect(matchesSpaceFilter(index, "gt_sub", kitchenSet)).toBe(true);
    expect(matchesSpaceFilter(index, "gt_umbrella", kitchenSet)).toBe(true);
    expect(matchesSpaceFilter(index, "gt_adv_only", garageSet)).toBe(true);
    expect(matchesSpaceFilter(index, "gt_unlinked", kitchenSet)).toBe(false);
    expect(matchesSpaceFilter(index, "unknown_id", kitchenSet)).toBe(false);
  });

  it("matches bundles inclusively across deliverables, ancestor tasks, advancing tasks, and sub-gates", () => {
    const { graph } = buildFilterFixtureGraph();
    const index = createFilterMatchIndex(graph);
    const elecSet = new Set(["bd_elec"]);
    const plumbSet = new Set(["bd_plumb"]);

    expect(matchesBundleFilter(index, "tk_orphan", new Set())).toBe(true);
    expect(matchesBundleFilter(index, "dl_active", elecSet)).toBe(true);
    expect(matchesBundleFilter(index, "tk_parent", elecSet)).toBe(true);
    expect(matchesBundleFilter(index, "tk_child", elecSet)).toBe(true);
    expect(matchesBundleFilter(index, "tk_child_of_direct", plumbSet)).toBe(true);
    expect(matchesBundleFilter(index, "tk_canceled_ful", elecSet)).toBe(false);
    expect(matchesBundleFilter(index, "gt_sub", elecSet)).toBe(true);
    expect(matchesBundleFilter(index, "gt_umbrella", elecSet)).toBe(true);
    expect(matchesBundleFilter(index, "gt_adv_only", elecSet)).toBe(true);
    expect(matchesBundleFilter(index, "gt_unlinked", elecSet)).toBe(false);
  });

  it("matches contacts across gates (with ancestor inheritance), tasks (derived fallback), and deliverables (bundle contacts), excluding rejected roles", () => {
    const { graph, derived } = buildFilterFixtureGraph();
    const index = createFilterMatchIndex(graph);

    expect(matchesContactFilter(index, derived, "tk_orphan", new Set())).toBe(true);
    // Gate inherits umbrella contact
    expect(matchesContactFilter(index, derived, "gt_umbrella", new Set(["ct_alice"]))).toBe(true);
    expect(matchesContactFilter(index, derived, "gt_sub", new Set(["ct_alice"]))).toBe(true);
    expect(matchesContactFilter(index, derived, "gt_sub", new Set(["ct_bob"]))).toBe(false);

    // Task direct contact & inherited single bundle candidate
    expect(matchesContactFilter(index, derived, "tk_direct_space", new Set(["ct_alice"]))).toBe(
      true,
    );
    expect(matchesContactFilter(index, derived, "tk_adv", new Set(["ct_bob"]))).toBe(true);
    expect(matchesContactFilter(index, derived, "tk_adv", new Set(["ct_rej"]))).toBe(false);
    expect(matchesContactFilter(index, derived, "tk_orphan", new Set(["ct_alice"]))).toBe(false);

    // Deliverable inherits non-rejected bundle contacts
    expect(matchesContactFilter(index, derived, "dl_active", new Set(["ct_bob"]))).toBe(true);
    expect(matchesContactFilter(index, derived, "dl_active", new Set(["ct_rej"]))).toBe(false);
    expect(matchesContactFilter(index, derived, "dl_garage", new Set(["ct_bob"]))).toBe(false);
    expect(matchesContactFilter(index, derived, "unknown_id", new Set(["ct_bob"]))).toBe(false);
  });

  it("builds deterministic depth-ordered space tree options and handles cyclic/dangling parents", () => {
    const { graph } = buildFilterFixtureGraph();
    expect(buildSpaceTreeOptions(graph)).toEqual([
      { id: "sp_garage", title: "Garage", depth: 0 },
      { id: "sp_home", title: "Home", depth: 0 },
      { id: "sp_kitchen", title: "Kitchen", depth: 1 },
      { id: "sp_pantry", title: "Pantry", depth: 2 },
    ]);

    expect(buildSpaceTreeOptions(createEmptyGraph())).toEqual([]);

    // Malformed cycle safety check
    const homeSpace = graph.spaces.sp_home;
    expect(homeSpace).toBeDefined();
    if (homeSpace === undefined) {
      throw new Error("Expected sp_home fixture");
    }
    const cyclicGraph: CasaOpsGraph = {
      ...graph,
      spaces: {
        sp_a: {
          ...homeSpace,
          id: "sp_a",
          title: "Alpha",
          parent_id: "sp_b",
        },
        sp_b: {
          ...homeSpace,
          id: "sp_b",
          title: "Beta",
          parent_id: "sp_a",
        },
      },
    };
    expect(buildSpaceTreeOptions(cyclicGraph)).toEqual([
      { id: "sp_a", title: "Alpha", depth: 0 },
      { id: "sp_b", title: "Beta", depth: 0 },
    ]);
  });

  it("inherits read-only Space context from TARGETS -> Fixture.space_id in matchesSpaceFilter (AC-3)", () => {
    const { graph } = buildFilterFixtureGraph();
    const withFixtureTarget: CasaOpsGraph = {
      ...graph,
      fixtures: {
        fx_pantry_fridge: {
          id: "fx_pantry_fridge",
          title: "Beverage Cooler",
          kind: "appliance",
          space_id: "sp_pantry",
          created_at: NOW,
          updated_at: NOW,
        },
      },
      edges: {
        ...graph.edges,
        targets: [{ entity_id: "tk_orphan", fixture_id: "fx_pantry_fridge" }],
      },
    };

    const index = createFilterMatchIndex(withFixtureTarget);
    const homeSet = expandSpaceFilterIds(withFixtureTarget, ["sp_home"], index);
    const kitchenSet = expandSpaceFilterIds(withFixtureTarget, ["sp_kitchen"], index);
    const pantrySet = expandSpaceFilterIds(withFixtureTarget, ["sp_pantry"], index);
    const garageSet = expandSpaceFilterIds(withFixtureTarget, ["sp_garage"], index);

    expect(matchesSpaceFilter(index, "tk_orphan", pantrySet)).toBe(true);
    expect(matchesSpaceFilter(index, "tk_orphan", kitchenSet)).toBe(true);
    expect(matchesSpaceFilter(index, "tk_orphan", homeSet)).toBe(true);
    expect(matchesSpaceFilter(index, "tk_orphan", garageSet)).toBe(false);
  });

  it("matchesTaskSearchQuery searches title, description, reference_specs, linked entities (including inherited Fixture space), and occurrence notes (AC-7)", () => {
    const { graph } = buildFilterFixtureGraph();
    const taskBase = graph.tasks.tk_orphan;
    if (taskBase === undefined) {
      throw new Error("Missing tk_orphan");
    }
    const richGraph: CasaOpsGraph = {
      ...graph,
      fixtures: {
        fx_ac: {
          id: "fx_ac",
          title: "Heat Pump Mini-Split",
          kind: "appliance",
          space_id: "sp_pantry",
          created_at: NOW,
          updated_at: NOW,
        },
      },
      tasks: {
        ...graph.tasks,
        tk_orphan: {
          ...taskBase,
          title: "Clean AC Filters",
          description: "Rinse washable mesh screen",
          recurrence: { mode: "after_completion", interval: 1, unit: "month" },
        },
      },
      edges: {
        ...graph.edges,
        targets: [{ entity_id: "tk_orphan", fixture_id: "fx_ac" }],
        in_bundle: [...graph.edges.in_bundle, { entity_id: "tk_orphan", bundle_id: "bd_plumb" }],
        has_contact: [
          ...graph.edges.has_contact,
          { entity_id: "tk_orphan", contact_id: "ct_alice", role: null },
          { entity_id: "tk_orphan", contact_id: "ct_rej", role: "rejected" },
        ],
      },
      reference_specs: [
        {
          id: "rs_1",
          entity_id: "tk_orphan",
          kind: "note",
          label: "Filter Cartridge",
          value: "MERV-13 20x25",
          created_at: NOW,
          updated_at: NOW,
        },
      ],
      timeline: [
        {
          id: "tl_done",
          entity_id: "tk_orphan",
          created_at: NOW,
          kind: "system",
          event: {
            type: "occurrence_completed",
            completed_on: "2026-04-20",
            previous_scheduled_date: "2026-04-20",
            next_scheduled_date: "2026-05-20",
            note: "Found minor dust buildup near louver",
          },
        },
        {
          id: "tl_skip",
          entity_id: "tk_orphan",
          created_at: NOW,
          kind: "system",
          event: {
            type: "occurrence_skipped",
            skipped_on: "2026-03-20",
            previous_scheduled_date: "2026-03-20",
            next_scheduled_date: "2026-04-20",
            note: "Away during spring trip",
          },
        },
      ],
    };

    expect(matchesTaskSearchQuery(richGraph, "tk_orphan", "   ")).toBe(true);
    expect(matchesTaskSearchQuery(richGraph, "missing_task", "")).toBe(false);
    expect(matchesTaskSearchQuery(richGraph, "tk_orphan", "clean ac")).toBe(true);
    expect(matchesTaskSearchQuery(richGraph, "tk_orphan", "washable mesh")).toBe(true);
    expect(matchesTaskSearchQuery(richGraph, "tk_orphan", "cartridge")).toBe(true);
    expect(matchesTaskSearchQuery(richGraph, "tk_orphan", "merv-13")).toBe(true);
    expect(matchesTaskSearchQuery(richGraph, "tk_orphan", "mini-split")).toBe(true);
    // Inherited space from TARGETS -> Fixture.space_id
    expect(matchesTaskSearchQuery(richGraph, "tk_orphan", "pantry")).toBe(true);
    // Linked bundle and non-rejected contact
    expect(matchesTaskSearchQuery(richGraph, "tk_orphan", "plumbing")).toBe(true);
    expect(matchesTaskSearchQuery(richGraph, "tk_orphan", "alice")).toBe(true);
    expect(matchesTaskSearchQuery(richGraph, "tk_orphan", "rejected")).toBe(false);
    // Occurrence completed & skipped notes
    expect(matchesTaskSearchQuery(richGraph, "tk_orphan", "louver")).toBe(true);
    expect(matchesTaskSearchQuery(richGraph, "tk_orphan", "spring trip")).toBe(true);
    expect(matchesTaskSearchQuery(richGraph, "tk_orphan", "nonexistent token")).toBe(false);
  });
});

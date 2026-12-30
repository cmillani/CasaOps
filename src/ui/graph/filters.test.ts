import { describe, expect, it, vi } from "vitest";
import type {
  Bundle,
  CasaOpsGraph,
  Contact,
  Deliverable,
  DerivedDeliverableState,
  DerivedGateState,
  DerivedGraphState,
  DerivedTaskState,
  EntityId,
  Gate,
  Space,
  Task,
  TaskContactFallback,
} from "../../domain";
import {
  applyGroupAsScopeFilter,
  clearGraphScopeFilters,
  countActiveGraphScopeFilters,
  DEFAULT_GRAPH_FILTER_STATE,
  GRAPH_SESSION_STORAGE_KEY,
  loadGraphFilterState,
  pruneGraphFilters,
  resolveGroupMemberIds,
  saveGraphFilterState,
} from "./filters";
import type { GraphFilterState } from "./types";

const NOW = "2026-05-01T10:00:00Z";
const TODAY = "2026-05-01";

function makeSpace(id: EntityId, title: string, parent_id: EntityId | null = null): Space {
  return {
    id,
    title,
    description: "",
    parent_id,
    created_at: NOW,
    updated_at: NOW,
  };
}

function makeBundle(id: EntityId, title: string): Bundle {
  return {
    id,
    title,
    description: "",
    kind: "vendor_quote",
    notes: "",
    created_at: NOW,
    updated_at: NOW,
  };
}

function makeContact(id: EntityId, name: string): Contact {
  return {
    id,
    name,
    role_or_trade: "Contractor",
    phone: "",
    email: "",
    notes: "",
    created_at: NOW,
    updated_at: NOW,
  };
}

function makeGate(id: EntityId, title: string, overrides: Partial<Gate> = {}): Gate {
  return {
    id,
    title,
    description: "",
    parent_id: null,
    status: "locked",
    unlock_date: null,
    ball_in_court: "external",
    follow_up_date: null,
    priority: "P1",
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeDeliverable(
  id: EntityId,
  title: string,
  overrides: Partial<Deliverable> = {},
): Deliverable {
  return {
    id,
    title,
    description: "",
    status: "planned",
    priority: "P1",
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeTask(id: EntityId, title: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title,
    description: "",
    parent_id: null,
    execution_type: "diy",
    status: "todo",
    priority: "P2",
    ball_in_court: "me",
    follow_up_date: null,
    scheduled_date: null,
    recurrence: null,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeDerivedGate(
  id: EntityId,
  overrides: Partial<DerivedGateState> = {},
): DerivedGateState {
  return {
    id,
    is_resolved: false,
    is_effectively_deferred: false,
    deferred_via_ids: [],
    is_blocked: false,
    blocking_reasons: [],
    root_blockers: [],
    is_date_only_wait: false,
    effective_priority: "P1",
    priority_source_id: null,
    is_priority_inherited: false,
    blast_radius: {
      total: 0,
      downstream_ids: [],
      immediately_unblocks_ids: [],
      partially_unblocks_ids: [],
    },
    unlocked_sub_gate_count: 0,
    locked_sub_gate_count: 0,
    delegated_to_task_ids: [],
    is_delegated: false,
    is_ready_to_unlock: false,
    is_rollup_umbrella: false,
    ...overrides,
  };
}

function makeDerivedDeliverable(
  id: EntityId,
  overrides: Partial<DerivedDeliverableState> = {},
): DerivedDeliverableState {
  return {
    id,
    is_resolved: false,
    is_effectively_deferred: false,
    deferred_via_ids: [],
    is_blocked: false,
    blocking_reasons: [],
    root_blockers: [],
    is_date_only_wait: false,
    effective_priority: "P1",
    priority_source_id: null,
    is_priority_inherited: false,
    blast_radius: {
      total: 0,
      downstream_ids: [],
      immediately_unblocks_ids: [],
      partially_unblocks_ids: [],
    },
    done_delivery_task_count: 0,
    done_prep_task_count: 0,
    canceled_fulfills_count: 0,
    unresolved_fulfills_count: 0,
    deferred_fulfills_ids: [],
    is_ready_to_complete: false,
    ...overrides,
  };
}

function makeDerivedTask(
  id: EntityId,
  overrides: Partial<DerivedTaskState> = {},
): DerivedTaskState {
  return {
    id,
    is_resolved: false,
    is_effectively_deferred: false,
    deferred_via_ids: [],
    is_blocked: false,
    blocking_reasons: [],
    root_blockers: [],
    is_date_only_wait: false,
    effective_priority: "P2",
    priority_source_id: null,
    is_priority_inherited: false,
    blast_radius: {
      total: 0,
      downstream_ids: [],
      immediately_unblocks_ids: [],
      partially_unblocks_ids: [],
    },
    done_child_count: 0,
    canceled_child_count: 0,
    unresolved_child_count: 0,
    deferred_child_ids: [],
    overdue_pushed_gate_ids: [],
    is_ready_to_complete: false,
    is_recurring: false,
    is_within_recurring_lead_window: false,
    recurring_urgency: null,
    last_completed_on: null,
    occurrence_completion_count: 0,
    has_occurrence_history: false,
    ...overrides,
  };
}

function makeGraph(
  partial: Omit<Partial<CasaOpsGraph>, "edges"> & {
    readonly edges?: Partial<CasaOpsGraph["edges"]>;
  } = {},
): CasaOpsGraph {
  const { edges, ...rest } = partial;
  return {
    spaces: {},
    gates: {},
    deliverables: {},
    tasks: {},
    bundles: {},
    contacts: {},
    fixtures: {},
    timeline: [],
    reference_specs: [],
    cancellation_reviews: [],
    floor_plans: [],
    regions: [],
    ...rest,
    edges: {
      depends_on: [],
      fulfills: [],
      advances: [],
      in_space: [],
      in_bundle: [],
      has_contact: [],
      targets: [],
      ...edges,
    },
  };
}

function makeDerived(
  graph: CasaOpsGraph,
  overrides: {
    gates?: Record<EntityId, Partial<DerivedGateState>>;
    deliverables?: Record<EntityId, Partial<DerivedDeliverableState>>;
    tasks?: Record<EntityId, Partial<DerivedTaskState>>;
    task_contact_fallbacks?: Record<EntityId, TaskContactFallback>;
    deferredQueue?: DerivedGraphState["queues"]["deferred"];
  } = {},
): DerivedGraphState {
  const gates: Record<EntityId, DerivedGateState> = {};
  for (const gate of Object.values(graph.gates)) {
    gates[gate.id] = makeDerivedGate(gate.id, {
      is_resolved: gate.status === "unlocked",
      ...overrides.gates?.[gate.id],
    });
  }
  const deliverables: Record<EntityId, DerivedDeliverableState> = {};
  for (const deliverable of Object.values(graph.deliverables)) {
    deliverables[deliverable.id] = makeDerivedDeliverable(deliverable.id, {
      is_resolved: deliverable.status === "done" || deliverable.status === "canceled",
      is_effectively_deferred: deliverable.status === "deferred",
      ...overrides.deliverables?.[deliverable.id],
    });
  }
  const tasks: Record<EntityId, DerivedTaskState> = {};
  const fallbacks: Record<EntityId, TaskContactFallback> = {};
  for (const task of Object.values(graph.tasks)) {
    tasks[task.id] = makeDerivedTask(task.id, {
      is_resolved: task.status === "done" || task.status === "canceled",
      is_effectively_deferred: task.status === "deferred",
      ...overrides.tasks?.[task.id],
    });
    fallbacks[task.id] = overrides.task_contact_fallbacks?.[task.id] ?? { kind: "none" };
  }
  return {
    today: TODAY,
    gates,
    deliverables,
    tasks,
    queues: {
      ready_to_complete_or_unlock: [],
      needs_next_action: [],
      prerequisite_canceled_review: [],
      actionable_now: [],
      waiting_on_third_parties: [],
      upcoming_dates: [],
      upcoming_routines: [],
      passive_watch: [],
      blocked: [],
      deferred: overrides.deferredQueue ?? [],
    },
    focus_badges: {
      passive_watch_overdue_count: 0,
      waiting_overdue_count: 0,
      deferred_conflict_count: 0,
    },
    space_rollups: {},
    bundle_rollups: {},
    task_contact_fallbacks: fallbacks,
  };
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("graph filters — session storage & state helpers", () => {
  it("uses the versioned session storage key and safe defaults", () => {
    expect(GRAPH_SESSION_STORAGE_KEY).toBe("casaops.ui.graph.v1");
    expect(DEFAULT_GRAPH_FILTER_STATE).toEqual({
      spaceIds: [],
      bundleIds: [],
      gateIds: [],
      contactIds: [],
      showDeferred: false,
      showResolved: false,
      showStandalone: null,
      highlightBottlenecks: false,
    });
  });

  it("saves and loads GraphFilterState via sessionStorage and sanitizes invalid payloads", () => {
    const storage = createMemoryStorage();
    const state: GraphFilterState = {
      spaceIds: ["sp-1"],
      bundleIds: ["bn-1"],
      gateIds: ["gt-1"],
      contactIds: ["ct-1"],
      showDeferred: true,
      showResolved: true,
      showStandalone: false,
      highlightBottlenecks: true,
    };

    saveGraphFilterState(state, storage);
    expect(loadGraphFilterState(storage)).toEqual(state);

    // Corrupt JSON falls back cleanly
    storage.setItem(GRAPH_SESSION_STORAGE_KEY, "{not-valid-json");
    expect(loadGraphFilterState(storage)).toEqual(DEFAULT_GRAPH_FILTER_STATE);

    // Partial / malformed payload sanitizes duplicates, blanks, and invalid booleans
    storage.setItem(
      GRAPH_SESSION_STORAGE_KEY,
      JSON.stringify({
        spaceIds: ["sp-1", "sp-1", "", 42, "sp-2"],
        bundleIds: "not-an-array",
        gateIds: ["gt-1"],
        contactIds: [],
        showDeferred: "yes",
        showResolved: true,
        showStandalone: "auto",
        highlightBottlenecks: 1,
      }),
    );
    expect(loadGraphFilterState(storage)).toEqual({
      spaceIds: ["sp-1", "sp-2"],
      bundleIds: [],
      gateIds: ["gt-1"],
      contactIds: [],
      showDeferred: false,
      showResolved: true,
      showStandalone: null,
      highlightBottlenecks: false,
    });
  });

  it("handles storage access exceptions without throwing", () => {
    const failingStorage = {
      getItem: vi.fn(() => {
        throw new Error("SecurityError");
      }),
      setItem: vi.fn(() => {
        throw new Error("QuotaExceededError");
      }),
    } as unknown as Storage;

    expect(loadGraphFilterState(failingStorage)).toEqual(DEFAULT_GRAPH_FILTER_STATE);
    expect(() => saveGraphFilterState(DEFAULT_GRAPH_FILTER_STATE, failingStorage)).not.toThrow();
    expect(loadGraphFilterState(null)).toEqual(DEFAULT_GRAPH_FILTER_STATE);
    expect(() => saveGraphFilterState(DEFAULT_GRAPH_FILTER_STATE, null)).not.toThrow();
  });

  it("counts active scope filters separately from display toggles", () => {
    expect(countActiveGraphScopeFilters(DEFAULT_GRAPH_FILTER_STATE)).toBe(0);
    expect(
      countActiveGraphScopeFilters({
        ...DEFAULT_GRAPH_FILTER_STATE,
        showDeferred: true,
        showResolved: true,
        showStandalone: true,
        highlightBottlenecks: true,
      }),
    ).toBe(0);
    expect(
      countActiveGraphScopeFilters({
        ...DEFAULT_GRAPH_FILTER_STATE,
        spaceIds: ["sp-1", "sp-2"],
        bundleIds: ["bn-1"],
        gateIds: ["gt-1"],
        contactIds: ["ct-1"],
      }),
    ).toBe(5);
  });

  it("clears scope filters and resets showStandalone to null while preserving other display toggles", () => {
    const state: GraphFilterState = {
      spaceIds: ["sp-1"],
      bundleIds: ["bn-1"],
      gateIds: ["gt-1"],
      contactIds: ["ct-1"],
      showDeferred: true,
      showResolved: true,
      showStandalone: false,
      highlightBottlenecks: true,
    };

    expect(clearGraphScopeFilters(state)).toEqual({
      spaceIds: [],
      bundleIds: [],
      gateIds: [],
      contactIds: [],
      showDeferred: true,
      showResolved: true,
      showStandalone: null,
      highlightBottlenecks: true,
    });
  });

  it("prunes deleted entity IDs and preserves state reference when unchanged", () => {
    const graph = makeGraph({
      spaces: { "sp-1": makeSpace("sp-1", "Bath 1") },
      bundles: { "bn-1": makeBundle("bn-1", "Glazing Combo") },
      gates: { "gt-1": makeGate("gt-1", "Permit") },
      contacts: { "ct-1": makeContact("ct-1", "Alex Rivera") },
    });

    const cleanState: GraphFilterState = {
      ...DEFAULT_GRAPH_FILTER_STATE,
      spaceIds: ["sp-1"],
      bundleIds: ["bn-1"],
      gateIds: ["gt-1"],
      contactIds: ["ct-1"],
    };
    const unchanged = pruneGraphFilters(cleanState, graph);
    expect(unchanged.next).toBe(cleanState);
    expect(unchanged.removedIds).toEqual([]);

    const staleState: GraphFilterState = {
      ...DEFAULT_GRAPH_FILTER_STATE,
      spaceIds: ["sp-1", "sp-deleted"],
      bundleIds: ["bn-deleted"],
      gateIds: ["gt-deleted", "gt-1"],
      contactIds: ["ct-deleted"],
    };
    const pruned = pruneGraphFilters(staleState, graph);
    expect(pruned.next).toEqual({
      ...DEFAULT_GRAPH_FILTER_STATE,
      spaceIds: ["sp-1"],
      bundleIds: [],
      gateIds: ["gt-1"],
      contactIds: [],
    });
    expect(pruned.removedIds).toEqual(["sp-deleted", "bn-deleted", "gt-deleted", "ct-deleted"]);
  });

  it("applyGroupAsScopeFilter replaces all scope dimensions and preserves all display toggles", () => {
    const graph = makeGraph({
      spaces: { "sp-1": makeSpace("sp-1", "Bath 1") },
      bundles: { "bn-1": makeBundle("bn-1", "Glazing Combo") },
      contacts: { "ct-1": makeContact("ct-1", "Alex Rivera") },
    });
    const baseState: GraphFilterState = {
      spaceIds: ["sp-1"],
      bundleIds: ["bn-1"],
      gateIds: ["gt-1"],
      contactIds: ["ct-1"],
      showDeferred: true,
      showResolved: false,
      showStandalone: true,
      highlightBottlenecks: true,
    };

    expect(applyGroupAsScopeFilter(baseState, graph, "sp-1")).toEqual({
      ...baseState,
      spaceIds: ["sp-1"],
      bundleIds: [],
      gateIds: [],
      contactIds: [],
    });
    expect(applyGroupAsScopeFilter(baseState, graph, "bn-1")).toEqual({
      ...baseState,
      spaceIds: [],
      bundleIds: ["bn-1"],
      gateIds: [],
      contactIds: [],
    });
    expect(applyGroupAsScopeFilter(baseState, graph, "ct-1")).toEqual({
      ...baseState,
      spaceIds: [],
      bundleIds: [],
      gateIds: [],
      contactIds: ["ct-1"],
    });
    expect(applyGroupAsScopeFilter(baseState, graph, "unknown-id")).toBe(baseState);
  });
});

describe("graph filters — resolveGroupMemberIds (AC-3 scope parity)", () => {
  it("resolves Space members across spatial subtrees, Task ancestors, non-canceled Deliverables, and dependent/ADVANCES Gates", () => {
    const graph = makeGraph({
      spaces: {
        "sp-floor": makeSpace("sp-floor", "Upper Floor"),
        "sp-bath": makeSpace("sp-bath", "Bath 1", "sp-floor"),
        "sp-kitchen": makeSpace("sp-kitchen", "Kitchen"),
      },
      deliverables: {
        "dl-shower": makeDeliverable("dl-shower", "Shower Enclosure"),
        "dl-canceled": makeDeliverable("dl-canceled", "Canceled Fixture", { status: "canceled" }),
        "dl-kitchen": makeDeliverable("dl-kitchen", "Kitchen Island"),
      },
      tasks: {
        "tk-parent": makeTask("tk-parent", "Tile Prep"),
        "tk-child": makeTask("tk-child", "Buy Grout", { parent_id: "tk-parent" }),
        "tk-fulfills": makeTask("tk-fulfills", "Install Shower"),
        "tk-canceled-fulfills": makeTask("tk-canceled-fulfills", "Old Prep"),
        "tk-advances": makeTask("tk-advances", "Call Inspector"),
        "tk-resolved": makeTask("tk-resolved", "Done Task", { status: "done" }),
        "tk-deferred": makeTask("tk-deferred", "Paused Task", { status: "deferred" }),
        "tk-deferred-conflict": makeTask("tk-deferred-conflict", "Paused Conflict", {
          status: "deferred",
        }),
      },
      gates: {
        "gt-dep": makeGate("gt-dep", "Plumbing Inspection"),
        "gt-adv": makeGate("gt-adv", "Permit Approval"),
        "gt-other": makeGate("gt-other", "Kitchen Permit"),
      },
      edges: {
        depends_on: [{ from_id: "dl-shower", to_id: "gt-dep" }],
        fulfills: [
          { task_id: "tk-fulfills", deliverable_id: "dl-shower" },
          { task_id: "tk-canceled-fulfills", deliverable_id: "dl-canceled" },
        ],
        advances: [{ task_id: "tk-advances", gate_id: "gt-adv" }],
        in_space: [
          { entity_id: "dl-shower", space_id: "sp-bath" },
          { entity_id: "dl-canceled", space_id: "sp-bath" },
          { entity_id: "dl-kitchen", space_id: "sp-kitchen" },
          { entity_id: "tk-parent", space_id: "sp-bath" },
          { entity_id: "tk-advances", space_id: "sp-bath" },
          { entity_id: "tk-resolved", space_id: "sp-bath" },
          { entity_id: "tk-deferred", space_id: "sp-bath" },
          { entity_id: "tk-deferred-conflict", space_id: "sp-bath" },
        ],
        in_bundle: [],
        has_contact: [],
      },
    });
    const derived = makeDerived(graph, {
      deferredQueue: [
        {
          entity_id: "tk-deferred-conflict",
          entity_type: "task",
          active_blocked_dependent_ids: ["dl-shower"],
        },
        {
          entity_id: "tk-deferred",
          entity_type: "task",
          active_blocked_dependent_ids: [],
        },
      ],
    });

    const defaultMembers = resolveGroupMemberIds(graph, derived, "sp-floor");
    expect(Array.from(defaultMembers).sort()).toEqual([
      "dl-shower",
      "gt-adv",
      "gt-dep",
      "tk-advances",
      "tk-child",
      "tk-deferred-conflict",
      "tk-fulfills",
      "tk-parent",
    ]);

    const withAll = resolveGroupMemberIds(graph, derived, "sp-floor", {
      includeResolved: true,
      includeDeferred: true,
    });
    expect(withAll.has("tk-resolved")).toBe(true);
    expect(withAll.has("tk-deferred")).toBe(true);
    expect(withAll.has("dl-canceled")).toBe(true);
    // Task linked ONLY to a canceled deliverable does not inherit its space
    expect(withAll.has("tk-canceled-fulfills")).toBe(false);
    expect(withAll.has("dl-kitchen")).toBe(false);
    expect(withAll.has("gt-other")).toBe(false);
  });

  it("resolves Bundle members with full Space-parity (Task ancestor chain + ADVANCES Gates)", () => {
    const graph = makeGraph({
      bundles: {
        "bn-glazing": makeBundle("bn-glazing", "Glazing Combo"),
      },
      deliverables: {
        "dl-shower": makeDeliverable("dl-shower", "Shower Enclosure"),
      },
      tasks: {
        "tk-parent": makeTask("tk-parent", "Measure Glass"),
        "tk-sub": makeTask("tk-sub", "Verify Clearance", { parent_id: "tk-parent" }),
        "tk-fulfills": makeTask("tk-fulfills", "Install Glass"),
        "tk-adv": makeTask("tk-adv", "Chase Glazing Lead"),
        "tk-unrelated": makeTask("tk-unrelated", "Unrelated Task"),
      },
      gates: {
        "gt-dep": makeGate("gt-dep", "Lead Time Gate"),
        "gt-adv": makeGate("gt-adv", "Vendor Quote Gate"),
      },
      edges: {
        depends_on: [{ from_id: "dl-shower", to_id: "gt-dep" }],
        fulfills: [{ task_id: "tk-fulfills", deliverable_id: "dl-shower" }],
        advances: [{ task_id: "tk-adv", gate_id: "gt-adv" }],
        in_space: [],
        in_bundle: [
          { entity_id: "dl-shower", bundle_id: "bn-glazing" },
          { entity_id: "tk-parent", bundle_id: "bn-glazing" },
          { entity_id: "tk-adv", bundle_id: "bn-glazing" },
        ],
        has_contact: [],
      },
    });
    const derived = makeDerived(graph);

    const members = resolveGroupMemberIds(graph, derived, "bn-glazing");
    expect(Array.from(members).sort()).toEqual([
      "dl-shower",
      "gt-adv",
      "gt-dep",
      "tk-adv",
      "tk-fulfills",
      "tk-parent",
      "tk-sub",
    ]);
  });

  it("resolves Contact members including Gate ancestor HAS_CONTACT inheritance, task fallbacks, and non-rejected Bundle contacts", () => {
    const graph = makeGraph({
      contacts: {
        "ct-vendor": makeContact("ct-vendor", "Northstar Utility"),
        "ct-rejected": makeContact("ct-rejected", "Declined Bid Co"),
      },
      bundles: {
        "bn-combo": makeBundle("bn-combo", "Utility Combo"),
      },
      gates: {
        "gt-umbrella": makeGate("gt-umbrella", "Utility Activation"),
        "gt-phase-1": makeGate("gt-phase-1", "Phase 1 Meter", { parent_id: "gt-umbrella" }),
        "gt-phase-2": makeGate("gt-phase-2", "Phase 2 Energize", { parent_id: "gt-phase-1" }),
        "gt-rejected": makeGate("gt-rejected", "Rejected Gate"),
      },
      deliverables: {
        "dl-panel": makeDeliverable("dl-panel", "Panel Upgrade"),
      },
      tasks: {
        "tk-direct": makeTask("tk-direct", "Call Utility"),
        "tk-single-cand": makeTask("tk-single-cand", "Send Photos"),
        "tk-multi-cand": makeTask("tk-multi-cand", "Compare Quotes"),
        "tk-none": makeTask("tk-none", "Clean Closet"),
      },
      edges: {
        depends_on: [],
        fulfills: [],
        advances: [],
        in_space: [],
        in_bundle: [{ entity_id: "dl-panel", bundle_id: "bn-combo" }],
        has_contact: [
          { entity_id: "gt-umbrella", contact_id: "ct-vendor", role: null },
          { entity_id: "gt-rejected", contact_id: "ct-vendor", role: "rejected" },
          { entity_id: "bn-combo", contact_id: "ct-vendor", role: "selected" },
          { entity_id: "bn-combo", contact_id: "ct-rejected", role: "rejected" },
        ],
      },
    });
    const derived = makeDerived(graph, {
      task_contact_fallbacks: {
        "tk-direct": { kind: "direct", contact_ids: ["ct-vendor"] },
        "tk-single-cand": {
          kind: "inherited_single_candidate",
          contact_id: "ct-vendor",
          bundle_id: "bn-combo",
        },
        "tk-multi-cand": {
          kind: "multiple_candidates",
          candidate_count: 2,
          contact_ids: ["ct-vendor", "ct-other"],
          bundle_ids: ["bn-combo"],
        },
        "tk-none": { kind: "none" },
      },
    });

    const vendorMembers = resolveGroupMemberIds(graph, derived, "ct-vendor");
    expect(Array.from(vendorMembers).sort()).toEqual([
      "dl-panel",
      "gt-phase-1",
      "gt-phase-2",
      "gt-umbrella",
      "tk-direct",
      "tk-multi-cand",
      "tk-single-cand",
    ]);

    const rejectedMembers = resolveGroupMemberIds(graph, derived, "ct-rejected");
    expect(Array.from(rejectedMembers)).toEqual([]);
    expect(Array.from(resolveGroupMemberIds(graph, derived, "unknown-group"))).toEqual([]);
  });

  it("guards against parent_id cycles in spaces, tasks, and gates and works with default window.sessionStorage", () => {
    const graph = makeGraph({
      spaces: {
        "sp-a": makeSpace("sp-a", "A", "sp-b"),
        "sp-b": makeSpace("sp-b", "B", "sp-a"),
      },
      tasks: {
        "tk-a": makeTask("tk-a", "Task A", { parent_id: "tk-b" }),
        "tk-b": makeTask("tk-b", "Task B", { parent_id: "tk-a" }),
      },
      gates: {
        "gt-a": makeGate("gt-a", "Gate A", { parent_id: "gt-b" }),
        "gt-b": makeGate("gt-b", "Gate B", { parent_id: "gt-a" }),
      },
      contacts: {
        "ct-1": makeContact("ct-1", "Sam Taylor"),
      },
      bundles: {
        "bn-1": makeBundle("bn-1", "Bundle A"),
      },
    });
    const derived = makeDerived(graph);

    expect(resolveGroupMemberIds(graph, derived, "sp-a").size).toBe(0);
    expect(resolveGroupMemberIds(graph, derived, "bn-1").size).toBe(0);
    expect(resolveGroupMemberIds(graph, derived, "ct-1").size).toBe(0);

    // Exercise default window.sessionStorage path
    const state: GraphFilterState = {
      ...DEFAULT_GRAPH_FILTER_STATE,
      spaceIds: ["sp-a"],
      showStandalone: true,
    };
    saveGraphFilterState(state);
    expect(loadGraphFilterState()).toEqual(state);
    window.sessionStorage.removeItem(GRAPH_SESSION_STORAGE_KEY);
    expect(loadGraphFilterState()).toEqual(DEFAULT_GRAPH_FILTER_STATE);
  });
});

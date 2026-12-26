import { describe, expect, it } from "vitest";
import {
  type BundleContactRole,
  type CasaOpsGraph,
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSpace,
  createTask,
  type DerivedGraphState,
  deriveGraphState,
  type EntityId,
  type IsoDate,
  type MutationContext,
} from "../../domain";
import {
  computeBottleneckIds,
  computeFocusHighlight,
  getTopBottlenecks,
  isBottleneckNode,
  isNeedsMyActionBottleneck,
} from "./focus";
import type {
  GraphEdgeKind,
  GraphEdgeViewModel,
  GraphNodeViewModel,
  GraphProjectionResult,
} from "./types";

const TODAY: IsoDate = "2026-05-10";
const CTX: MutationContext = { now: "2026-05-01T10:00:00Z" };

function unwrap<T>(
  result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: unknown },
): T {
  if (!result.ok) {
    throw new Error(`Expected ok result, got: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

function unwrapGraph(
  result:
    | { readonly ok: true; readonly value: { readonly graph: CasaOpsGraph } }
    | { readonly ok: false; readonly error: unknown },
): CasaOpsGraph {
  return unwrap(result).graph;
}

function addDependsOnEdge(
  g: CasaOpsGraph,
  from_id: EntityId,
  to_id: EntityId,
  _ctx: MutationContext,
): { readonly ok: true; readonly value: { readonly graph: CasaOpsGraph } } {
  return {
    ok: true,
    value: {
      graph: {
        ...g,
        edges: { ...g.edges, depends_on: [...g.edges.depends_on, { from_id, to_id }] },
      },
    },
  };
}

function addFulfillsEdge(
  g: CasaOpsGraph,
  task_id: EntityId,
  deliverable_id: EntityId,
  _ctx: MutationContext,
): { readonly ok: true; readonly value: { readonly graph: CasaOpsGraph } } {
  return {
    ok: true,
    value: {
      graph: {
        ...g,
        edges: { ...g.edges, fulfills: [...g.edges.fulfills, { task_id, deliverable_id }] },
      },
    },
  };
}

function addAdvancesEdge(
  g: CasaOpsGraph,
  task_id: EntityId,
  gate_id: EntityId,
  _ctx: MutationContext,
): { readonly ok: true; readonly value: { readonly graph: CasaOpsGraph } } {
  return {
    ok: true,
    value: {
      graph: {
        ...g,
        edges: { ...g.edges, advances: [...g.edges.advances, { task_id, gate_id }] },
      },
    },
  };
}

function addInSpaceEdge(
  g: CasaOpsGraph,
  entity_id: EntityId,
  space_id: EntityId,
  _ctx: MutationContext,
): { readonly ok: true; readonly value: { readonly graph: CasaOpsGraph } } {
  return {
    ok: true,
    value: {
      graph: {
        ...g,
        edges: { ...g.edges, in_space: [...g.edges.in_space, { entity_id, space_id }] },
      },
    },
  };
}

function addInBundleEdge(
  g: CasaOpsGraph,
  entity_id: EntityId,
  bundle_id: EntityId,
  _ctx: MutationContext,
): { readonly ok: true; readonly value: { readonly graph: CasaOpsGraph } } {
  return {
    ok: true,
    value: {
      graph: {
        ...g,
        edges: { ...g.edges, in_bundle: [...g.edges.in_bundle, { entity_id, bundle_id }] },
      },
    },
  };
}

function addHasContactEdge(
  g: CasaOpsGraph,
  entity_id: EntityId,
  contact_id: EntityId,
  role: BundleContactRole | null,
  _ctx: MutationContext,
): { readonly ok: true; readonly value: { readonly graph: CasaOpsGraph } } {
  return {
    ok: true,
    value: {
      graph: {
        ...g,
        edges: {
          ...g.edges,
          has_contact: [...g.edges.has_contact, { entity_id, contact_id, role }],
        },
      },
    },
  };
}

function buildProjection(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  options?: {
    readonly includeResolved?: boolean;
    readonly includeDeferred?: boolean;
    readonly includeIds?: ReadonlySet<EntityId>;
  },
): GraphProjectionResult {
  const includeResolved = options?.includeResolved ?? false;
  const includeDeferred = options?.includeDeferred ?? true;
  const nodes: GraphNodeViewModel[] = [];

  const pushNode = (id: EntityId, entityType: "gate" | "deliverable" | "task"): void => {
    if (options?.includeIds && !options.includeIds.has(id)) {
      return;
    }
    const entity =
      entityType === "gate"
        ? graph.gates[id]
        : entityType === "deliverable"
          ? graph.deliverables[id]
          : graph.tasks[id];
    const state =
      entityType === "gate"
        ? derived.gates[id]
        : entityType === "deliverable"
          ? derived.deliverables[id]
          : derived.tasks[id];
    if (!entity || !state) {
      return;
    }
    if (!includeResolved && state.is_resolved) {
      return;
    }
    if (!includeDeferred && state.is_effectively_deferred) {
      return;
    }

    const priority =
      entityType === "gate"
        ? (graph.gates[id]?.priority ?? state.effective_priority)
        : entityType === "deliverable"
          ? (graph.deliverables[id]?.priority ?? "P2")
          : (graph.tasks[id]?.priority ?? "P2");

    nodes.push({
      id,
      entityType,
      title: entity.title,
      visualState: state.is_resolved
        ? "resolved"
        : state.is_effectively_deferred
          ? "deferred"
          : state.is_blocked
            ? "blocked"
            : "actionable",
      statusLabel: "Actionable now",
      statusDetail: null,
      isPinnedCompleted: false,
      priority,
      effectivePriority: state.effective_priority,
      isPriorityInherited: state.is_priority_inherited,
      prioritySourceTitle: null,
      executionType: entityType === "task" ? (graph.tasks[id]?.execution_type ?? null) : null,
      executionLabel: "Task",
      isOverdue: false,
      overdueDays: null,
      waitDateLabel: null,
      inheritedBlockSource: null,
      spaceIds: [],
      primarySpaceLabel: "Any room",
      bundleIds: [],
      blastRadius: state.blast_radius,
      visibleDownstreamCount: state.blast_radius.total,
      hiddenDownstreamCount: 0,
      impactBadgeKind:
        state.blast_radius.immediately_unblocks_ids.length > 0
          ? "unlocks"
          : state.blast_radius.total > 0
            ? "helps_move"
            : "none",
      impactBadgeCount: state.blast_radius.total,
      scopeRole: "in_scope",
      hiddenUpstreamOutsideFilterCount: 0,
      isStandalone: false,
      isResolved: state.is_resolved,
      isEffectivelyDeferred: state.is_effectively_deferred,
      deferredConflictCount: 0,
    });
  };

  for (const id of Object.keys(graph.gates)) {
    pushNode(id, "gate");
  }
  for (const id of Object.keys(graph.deliverables)) {
    pushNode(id, "deliverable");
  }
  for (const id of Object.keys(graph.tasks)) {
    pushNode(id, "task");
  }

  const visibleIds = new Set(nodes.map((n) => n.id));
  const edges: GraphEdgeViewModel[] = [];
  const addEdge = (source: EntityId, target: EntityId, kind: GraphEdgeKind): void => {
    if (!visibleIds.has(source) || !visibleIds.has(target)) {
      return;
    }
    edges.push({
      id: `${kind}:${source}->${target}`,
      source,
      target,
      kind,
      legendLabel: kind,
      tooltipText: kind,
      isSourceResolved: false,
      carriesInheritedBlock: false,
    });
  };

  for (const e of graph.edges.depends_on) {
    addEdge(e.to_id, e.from_id, "depends_on");
  }
  for (const e of graph.edges.fulfills) {
    addEdge(e.task_id, e.deliverable_id, "fulfills");
  }
  for (const e of graph.edges.advances) {
    addEdge(e.task_id, e.gate_id, "advances");
  }
  for (const t of Object.values(graph.tasks)) {
    if (t.parent_id !== null) {
      addEdge(t.id, t.parent_id, "parent_of");
    }
  }
  for (const g of Object.values(graph.gates)) {
    if (g.parent_id !== null) {
      addEdge(g.id, g.parent_id, "parent_of");
    }
  }

  const connectedSet = new Set<EntityId>();
  for (const e of edges) {
    connectedSet.add(e.source);
    connectedSet.add(e.target);
  }
  const finalNodes = nodes.map((n) => ({
    ...n,
    isStandalone: !connectedSet.has(n.id),
  }));
  const nodesById = new Map(finalNodes.map((n) => [n.id, n]));

  return {
    nodes: finalNodes,
    edges,
    nodesById,
    counts: {
      visibleCount: finalNodes.length,
      totalBlockableCount:
        Object.keys(graph.gates).length +
        Object.keys(graph.deliverables).length +
        Object.keys(graph.tasks).length,
      hiddenResolvedCount: 0,
      hiddenDeferredCount: 0,
      hiddenStandaloneCount: 0,
      hiddenOutOfScopeCount: 0,
      activeScopeFilterCount: 0,
    },
    connectedNodeIds: finalNodes.filter((n) => !n.isStandalone).map((n) => n.id),
    standaloneNodeIds: finalNodes.filter((n) => n.isStandalone).map((n) => n.id),
    totalVisibleEdgeCount: edges.length,
    scopeFilterWidenedForGroup: null,
    autoHiddenStandaloneCount: 0,
  };
}

describe("focus.ts — Bottleneck leverage & ranking (AC-6)", () => {
  it("excludes blocked intermediates, future wait-date gates, standalone P0/P1, and active delegating rollups", () => {
    let g = createEmptyGraph();
    // 1. Leaf actionable blocker -> intermediate blocked task -> downstream deliverable
    g = unwrapGraph(
      createTask(g, { id: "t-leaf", title: "Measure Window Frame", priority: "P2" }, CTX),
    );
    g = unwrapGraph(
      createTask(g, { id: "t-mid", title: "Order Custom Glass", priority: "P1" }, CTX),
    );
    g = unwrapGraph(
      createDeliverable(g, { id: "d-end", title: "Kitchen Window Installed", priority: "P1" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "t-mid", "t-leaf", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-end", "t-mid", CTX));

    // 2. Future wait-date gate blocking a deliverable -> strictly excluded
    g = unwrapGraph(
      createGate(
        g,
        {
          id: "g-future",
          title: "Permit Waiting Period",
          unlock_date: "2026-06-01",
          ball_in_court: "none",
        },
        CTX,
      ),
    );
    g = unwrapGraph(
      createDeliverable(g, { id: "d-wait", title: "Deck Framing", priority: "P0" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "d-wait", "g-future", CTX));

    // 3. Standalone P0 task (blast_radius.total === 0) -> strictly excluded
    g = unwrapGraph(
      createTask(
        g,
        { id: "t-solo-p0", title: "Replace Smoke Detector Battery", priority: "P0" },
        CTX,
      ),
    );

    // 4. Active delegating rollups with downstream work -> strictly excluded while their leaves are included
    g = unwrapGraph(
      createDeliverable(g, { id: "d-rollup", title: "Electrical Rough-In", priority: "P1" }, CTX),
    );
    g = unwrapGraph(
      createTask(
        g,
        {
          id: "t-fulfill",
          title: "Pull Lighting Circuits",
          execution_type: "vendor",
          priority: "P2",
        },
        CTX,
      ),
    );
    g = unwrapGraph(addFulfillsEdge(g, "t-fulfill", "d-rollup", CTX));
    g = unwrapGraph(
      createDeliverable(g, { id: "d-after-elec", title: "Drywall Patching", priority: "P2" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "d-after-elec", "d-rollup", CTX));

    g = unwrapGraph(
      createTask(g, { id: "t-parent-rollup", title: "Prep Garage Floor", priority: "P2" }, CTX),
    );
    g = unwrapGraph(
      createTask(
        g,
        {
          id: "t-child-leaf",
          title: "Degrease Concrete",
          parent_id: "t-parent-rollup",
          priority: "P2",
        },
        CTX,
      ),
    );
    g = unwrapGraph(
      createDeliverable(g, { id: "d-epoxy", title: "Epoxy Coating", priority: "P2" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "d-epoxy", "t-parent-rollup", CTX));

    g = unwrapGraph(createGate(g, { id: "g-umbrella", title: "All Inspections Cleared" }, CTX));
    g = unwrapGraph(
      createGate(
        g,
        {
          id: "g-sub",
          title: "Plumbing Inspection",
          parent_id: "g-umbrella",
          ball_in_court: "external",
        },
        CTX,
      ),
    );
    g = unwrapGraph(
      createDeliverable(
        g,
        { id: "d-close-walls", title: "Close Utility Wall", priority: "P2" },
        CTX,
      ),
    );
    g = unwrapGraph(addDependsOnEdge(g, "d-close-walls", "g-umbrella", CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const bottleneckIds = computeBottleneckIds(g, derived);

    // Included leaf blockers
    expect(isBottleneckNode(g, derived, "t-leaf")).toBe(true);
    expect(isBottleneckNode(g, derived, "t-fulfill")).toBe(true);
    expect(isBottleneckNode(g, derived, "t-child-leaf")).toBe(true);
    expect(isBottleneckNode(g, derived, "g-sub")).toBe(true);

    // Excluded blocked intermediate, future wait-date gate, standalone P0, active delegating rollups
    expect(isBottleneckNode(g, derived, "t-mid")).toBe(false);
    expect(isBottleneckNode(g, derived, "d-end")).toBe(false);
    expect(isBottleneckNode(g, derived, "g-future")).toBe(false);
    expect(isBottleneckNode(g, derived, "t-solo-p0")).toBe(false);
    expect(isBottleneckNode(g, derived, "d-rollup")).toBe(false);
    expect(isBottleneckNode(g, derived, "t-parent-rollup")).toBe(false);
    expect(isBottleneckNode(g, derived, "g-umbrella")).toBe(false);

    expect(bottleneckIds.has("t-leaf")).toBe(true);
    expect(bottleneckIds.has("d-rollup")).toBe(false);
    expect(bottleneckIds.has("g-future")).toBe(false);
    expect(isBottleneckNode(g, derived, "missing-id")).toBe(false);
  });

  it("retains deferred_conflict, ready rollups, needs_next_action stalled rollups, and ADVANCES tasks", () => {
    let g = createEmptyGraph();

    // Deferred conflict: paused deliverable actively blocking a live task
    g = unwrapGraph(
      createDeliverable(
        g,
        { id: "d-paused", title: "Outdoor Lighting Spec", status: "deferred", priority: "P2" },
        CTX,
      ),
    );
    g = unwrapGraph(
      createTask(g, { id: "t-live", title: "Wire Patio Fixtures", priority: "P1" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "t-live", "d-paused", CTX));

    // Deferred without active dependents -> excluded
    g = unwrapGraph(
      createDeliverable(
        g,
        { id: "d-paused-clean", title: "Garden Bench", status: "deferred", priority: "P3" },
        CTX,
      ),
    );

    // Ready-to-complete deliverable (delivery step done) blocking downstream work
    g = unwrapGraph(
      createDeliverable(g, { id: "d-ready", title: "Cabinet Millwork", priority: "P2" }, CTX),
    );
    g = unwrapGraph(
      createTask(
        g,
        {
          id: "t-ready-step",
          title: "Install Base Cabinets",
          execution_type: "vendor",
          status: "done",
          priority: "P2",
        },
        CTX,
      ),
    );
    g = unwrapGraph(addFulfillsEdge(g, "t-ready-step", "d-ready", CTX));
    g = unwrapGraph(
      createDeliverable(g, { id: "d-counter", title: "Quartz Countertop", priority: "P2" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "d-counter", "d-ready", CTX));

    // Ready-to-unlock umbrella gate (sub-gate unlocked) blocking downstream work
    g = unwrapGraph(createGate(g, { id: "g-ready-umbrella", title: "Utility Approvals" }, CTX));
    g = unwrapGraph(
      createGate(
        g,
        { id: "g-sub-done", title: "Gas Check", parent_id: "g-ready-umbrella", status: "unlocked" },
        CTX,
      ),
    );
    g = unwrapGraph(
      createTask(g, { id: "t-after-util", title: "Commission Boiler", priority: "P1" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "t-after-util", "g-ready-umbrella", CTX));

    // Stalled deliverable (in needs_next_action because its only fulfills step is deferred)
    g = unwrapGraph(
      createDeliverable(g, { id: "d-stalled", title: "Tile Delivery", priority: "P2" }, CTX),
    );
    g = unwrapGraph(
      createTask(
        g,
        { id: "t-stalled-step", title: "Order Floor Tile", status: "deferred", priority: "P2" },
        CTX,
      ),
    );
    g = unwrapGraph(addFulfillsEdge(g, "t-stalled-step", "d-stalled", CTX));
    g = unwrapGraph(
      createTask(g, { id: "t-grout", title: "Lay Bathroom Tile", priority: "P2" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "t-grout", "d-stalled", CTX));

    // Stalled parent task (in needs_next_action because its only child is deferred)
    g = unwrapGraph(
      createTask(g, { id: "t-stalled-parent", title: "Finish Trim Prep", priority: "P2" }, CTX),
    );
    g = unwrapGraph(
      createTask(
        g,
        {
          id: "t-stalled-child",
          title: "Sand Baseboards",
          parent_id: "t-stalled-parent",
          status: "deferred",
          priority: "P2",
        },
        CTX,
      ),
    );
    g = unwrapGraph(
      createTask(g, { id: "t-paint-trim", title: "Paint Trim", priority: "P2" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "t-paint-trim", "t-stalled-parent", CTX));

    // Locked gate + ADVANCES task
    g = unwrapGraph(
      createGate(
        g,
        { id: "g-permit", title: "HOA Window Approval", ball_in_court: "external" },
        CTX,
      ),
    );
    g = unwrapGraph(
      createTask(
        g,
        {
          id: "t-adv",
          title: "Submit HOA Packet",
          execution_type: "outreach",
          ball_in_court: "me",
        },
        CTX,
      ),
    );
    g = unwrapGraph(addAdvancesEdge(g, "t-adv", "g-permit", CTX));
    g = unwrapGraph(
      createDeliverable(g, { id: "d-win", title: "Install New Windows", priority: "P1" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "d-win", "g-permit", CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));

    expect(isBottleneckNode(g, derived, "d-paused")).toBe(true);
    expect(isBottleneckNode(g, derived, "d-paused-clean")).toBe(false);
    expect(isBottleneckNode(g, derived, "d-ready")).toBe(true);
    expect(isBottleneckNode(g, derived, "g-ready-umbrella")).toBe(true);
    expect(isBottleneckNode(g, derived, "d-stalled")).toBe(true);
    expect(isBottleneckNode(g, derived, "t-stalled-parent")).toBe(true);
    expect(isBottleneckNode(g, derived, "g-permit")).toBe(true);
    expect(isBottleneckNode(g, derived, "t-adv")).toBe(true);
  });

  it("ranks locked Gates and deferred conflicts strictly ahead of ADVANCES tasks and applies tie-breakers", () => {
    let g = createEmptyGraph();

    // Locked Gate unblocking 2 downstream items, pushed by an ADVANCES task (blast_radius.total = 3, immediately_unblocks = 0)
    g = unwrapGraph(
      createGate(g, { id: "g-hoa", title: "HOA Approval", ball_in_court: "external" }, CTX),
    );
    g = unwrapGraph(
      createTask(
        g,
        {
          id: "t-hoa-adv",
          title: "Follow Up With HOA",
          execution_type: "outreach",
          ball_in_court: "me",
        },
        CTX,
      ),
    );
    g = unwrapGraph(addAdvancesEdge(g, "t-hoa-adv", "g-hoa", CTX));
    g = unwrapGraph(
      createDeliverable(g, { id: "d-a", title: "Siding Repair", priority: "P1" }, CTX),
    );
    g = unwrapGraph(
      createDeliverable(g, { id: "d-b", title: "Exterior Paint", priority: "P1" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "d-a", "g-hoa", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-b", "g-hoa", CTX));

    // Two tie-breaker direct unlockers (each unlocks 1 downstream item, same total=1, P2)
    g = unwrapGraph(createTask(g, { id: "t-z", title: "beta task", priority: "P2" }, CTX));
    g = unwrapGraph(createTask(g, { id: "t-a", title: "Alpha Task", priority: "P2" }, CTX));
    g = unwrapGraph(createTask(g, { id: "t-a2", title: "alpha task", priority: "P2" }, CTX));
    g = unwrapGraph(createTask(g, { id: "t-dep-1", title: "Dep 1", priority: "P2" }, CTX));
    g = unwrapGraph(createTask(g, { id: "t-dep-2", title: "Dep 2", priority: "P2" }, CTX));
    g = unwrapGraph(createTask(g, { id: "t-dep-3", title: "Dep 3", priority: "P2" }, CTX));
    g = unwrapGraph(addDependsOnEdge(g, "t-dep-1", "t-z", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "t-dep-2", "t-a", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "t-dep-3", "t-a2", CTX));

    // P0 direct unlocker unlocking 1 item -> beats P2 direct unlockers with 1 item
    g = unwrapGraph(
      createTask(g, { id: "t-p0", title: "Shutoff Valve Check", priority: "P0" }, CTX),
    );
    g = unwrapGraph(
      createTask(g, { id: "t-dep-p0", title: "Replace Main Valve", priority: "P0" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "t-dep-p0", "t-p0", CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const ranked = getTopBottlenecks(g, derived, TODAY, { limit: 10 });
    const rankedIds = ranked.map((item) => item.id);

    // g-hoa (2 immediate) > t-p0 (1 immediate, P0) > t-a ("Alpha Task", id "t-a") > t-a2 ("alpha task", id "t-a2") > t-z ("beta task") > t-hoa-adv (0 immediate, total 3)
    expect(rankedIds).toEqual(["g-hoa", "t-p0", "t-a", "t-a2", "t-z", "t-hoa-adv"]);

    const gateItem = ranked[0];
    const advItem = ranked[5];
    expect(gateItem?.impactBadgeKind).toBe("unlocks");
    expect(gateItem?.immediatelyUnblocksCount).toBe(2);
    expect(advItem?.impactBadgeKind).toBe("helps_move");
    expect(advItem?.immediatelyUnblocksCount).toBe(0);
    expect(advItem?.totalBlastRadius).toBe(3);

    // Default limit is 5
    expect(getTopBottlenecks(g, derived, TODAY)).toHaveLength(5);
    expect(getTopBottlenecks(g, derived, TODAY, { limit: 0 })).toEqual([]);
  });

  it("filters Needs my action correctly while hiding on-track external waits and passive watches", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(createContact(g, { id: "c-vendor", name: "North Glazing Co" }, CTX));

    // 1. On-track Waiting on Contact gate (follow_up_date in future) -> HIDDEN in needsMyActionOnly
    g = unwrapGraph(
      createGate(
        g,
        {
          id: "g-ontrack",
          title: "Glazing Fabrication",
          ball_in_court: "external",
          follow_up_date: "2026-05-20",
        },
        CTX,
      ),
    );
    g = unwrapGraph(addHasContactEdge(g, "g-ontrack", "c-vendor", null, CTX));
    g = unwrapGraph(createTask(g, { id: "t-after-ontrack", title: "Install Glass" }, CTX));
    g = unwrapGraph(addDependsOnEdge(g, "t-after-ontrack", "g-ontrack", CTX));

    // 2. On-track Passive Watch gate (ball_in_court: "none", no overdue follow-up) -> HIDDEN
    g = unwrapGraph(
      createGate(
        g,
        { id: "g-watch", title: "Seasonal Dry Spell", ball_in_court: "none", follow_up_date: null },
        CTX,
      ),
    );
    g = unwrapGraph(createTask(g, { id: "t-after-watch", title: "Seal Driveway" }, CTX));
    g = unwrapGraph(addDependsOnEdge(g, "t-after-watch", "g-watch", CTX));

    // 3. Overdue Waiting on Contact gate (follow_up_date < today) -> SHOWN
    g = unwrapGraph(
      createGate(
        g,
        {
          id: "g-overdue",
          title: "Structural Stamp",
          ball_in_court: "external",
          follow_up_date: "2026-05-07",
        },
        CTX,
      ),
    );
    g = unwrapGraph(createTask(g, { id: "t-after-overdue", title: "Order Steel Beam" }, CTX));
    g = unwrapGraph(addDependsOnEdge(g, "t-after-overdue", "g-overdue", CTX));

    // 4. ADVANCES task with ball_in_court === "me" pushing on-track gate -> SHOWN
    g = unwrapGraph(
      createTask(
        g,
        {
          id: "t-my-adv",
          title: "Confirm Glass Dimensions",
          execution_type: "outreach",
          ball_in_court: "me",
        },
        CTX,
      ),
    );
    g = unwrapGraph(addAdvancesEdge(g, "t-my-adv", "g-ontrack", CTX));

    // 5. Deferred conflict -> SHOWN
    g = unwrapGraph(
      createDeliverable(
        g,
        { id: "d-conflict", title: "Pantry Shelving", status: "deferred", priority: "P2" },
        CTX,
      ),
    );
    g = unwrapGraph(createTask(g, { id: "t-after-conflict", title: "Install Pantry Door" }, CTX));
    g = unwrapGraph(addDependsOnEdge(g, "t-after-conflict", "d-conflict", CTX));

    // 6. Deliverable with no_delivery_step_yet (needs_next_action) -> SHOWN
    g = unwrapGraph(
      createDeliverable(g, { id: "d-no-step", title: "Vanity Selection", priority: "P2" }, CTX),
    );
    g = unwrapGraph(createTask(g, { id: "t-after-vanity", title: "Mount Mirror" }, CTX));
    g = unwrapGraph(addDependsOnEdge(g, "t-after-vanity", "d-no-step", CTX));

    // 7. External task with overdue_pushed_gate_ids -> SHOWN
    g = unwrapGraph(
      createTask(
        g,
        {
          id: "t-ext-overdue-gate",
          title: "Await Engineer Signoff",
          ball_in_court: "external",
          follow_up_date: "2026-05-25",
        },
        CTX,
      ),
    );
    g = unwrapGraph(addAdvancesEdge(g, "t-ext-overdue-gate", "g-overdue", CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));

    expect(isNeedsMyActionBottleneck(g, derived, "g-ontrack", TODAY)).toBe(false);
    expect(isNeedsMyActionBottleneck(g, derived, "g-watch", TODAY)).toBe(false);
    expect(isNeedsMyActionBottleneck(g, derived, "g-overdue", TODAY)).toBe(true);
    expect(isNeedsMyActionBottleneck(g, derived, "t-my-adv", TODAY)).toBe(true);
    expect(isNeedsMyActionBottleneck(g, derived, "d-conflict", TODAY)).toBe(true);
    expect(isNeedsMyActionBottleneck(g, derived, "d-no-step", TODAY)).toBe(true);
    expect(isNeedsMyActionBottleneck(g, derived, "t-ext-overdue-gate", TODAY)).toBe(true);
    expect(isNeedsMyActionBottleneck(g, derived, "missing", TODAY)).toBe(false);

    const all = getTopBottlenecks(g, derived, TODAY, { limit: 20 });
    const myAction = getTopBottlenecks(g, derived, TODAY, { limit: 20, needsMyActionOnly: true });

    expect(all.find((i) => i.id === "g-ontrack")).toMatchObject({
      visualState: "waiting_external",
      statusLabel: "Waiting on North Glazing Co",
    });
    expect(all.find((i) => i.id === "g-watch")).toMatchObject({
      visualState: "actionable",
      statusLabel: "Passive Watch",
    });
    expect(all.find((i) => i.id === "g-overdue")).toMatchObject({
      visualState: "waiting_external",
      statusLabel: "Overdue 3d",
    });
    expect(all.find((i) => i.id === "d-conflict")?.statusLabel).toBe("Paused · Blocking 1");
    expect(all.find((i) => i.id === "d-no-step")?.statusLabel).toBe("Needs step");
    expect(all.find((i) => i.id === "t-my-adv")?.statusLabel).toBe("Actionable now");

    const myIds = new Set(myAction.map((i) => i.id));
    expect(myIds.has("g-ontrack")).toBe(false);
    expect(myIds.has("g-watch")).toBe(false);
    expect(myIds.has("g-overdue")).toBe(true);
    expect(myIds.has("t-my-adv")).toBe(true);
    expect(myIds.has("d-conflict")).toBe(true);
    expect(myIds.has("d-no-step")).toBe(true);
    expect(myIds.has("t-ext-overdue-gate")).toBe(true);
  });

  it("returns empty array when no bottlenecks exist", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(createTask(g, { id: "t-solo", title: "Clean Gutters", priority: "P1" }, CTX));
    const derived = unwrap(deriveGraphState(g, TODAY));
    expect(getTopBottlenecks(g, derived, TODAY)).toEqual([]);
  });
});

describe("focus.ts — Focus Mode subgraph resolution (AC-5)", () => {
  it("returns null for null focusId or unknown entity", () => {
    const g = createEmptyGraph();
    const derived = unwrap(deriveGraphState(g, TODAY));
    const proj = buildProjection(g, derived);
    expect(computeFocusHighlight(g, derived, null, proj)).toBeNull();
    expect(computeFocusHighlight(g, derived, "unknown", proj)).toBeNull();
  });

  it("highlights inherited_block_source across FULFILLS and true upstream root blocker", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(
      createTask(
        g,
        { id: "t-glaze", title: "Request Glazing Quotes", execution_type: "outreach" },
        CTX,
      ),
    );
    g = unwrapGraph(
      createDeliverable(g, { id: "d-shower", title: "Shower Enclosure", priority: "P1" }, CTX),
    );
    g = unwrapGraph(
      createTask(
        g,
        { id: "t-install", title: "Install Shower Enclosure", execution_type: "vendor" },
        CTX,
      ),
    );
    g = unwrapGraph(
      createTask(g, { id: "t-unrelated", title: "Paint Hallway", execution_type: "diy" }, CTX),
    );

    g = unwrapGraph(addDependsOnEdge(g, "d-shower", "t-glaze", CTX));
    g = unwrapGraph(addFulfillsEdge(g, "t-install", "d-shower", CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const proj = buildProjection(g, derived);
    const focus = computeFocusHighlight(g, derived, "t-install", proj);

    expect(focus).not.toBeNull();
    expect(focus?.focusKind).toBe("single");
    expect(focus?.focusEntityType).toBe("task");
    expect(focus?.nodeRoles.get("t-install")).toBe("focused");
    expect(focus?.nodeRoles.get("d-shower")).toBe("inherited_block_source");
    expect(focus?.nodeRoles.get("t-glaze")).toBe("upstream_root");
    expect(focus?.nodeRoles.get("t-unrelated")).toBe("dimmed");
    expect(focus?.upstreamRootIds).toEqual(["t-glaze"]);
    expect(focus?.highlightedEdgeIds.has("fulfills:t-install->d-shower")).toBe(true);
    expect(focus?.highlightedEdgeIds.has("depends_on:t-glaze->d-shower")).toBe(true);
  });

  it("highlights inherited_block_source across Task PARENT_OF chain", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(createGate(g, { id: "g-access", title: "Site Access Cleared" }, CTX));
    g = unwrapGraph(createTask(g, { id: "t-parent", title: "Rewire Subpanel" }, CTX));
    g = unwrapGraph(
      createTask(g, { id: "t-child", title: "Label Breakers", parent_id: "t-parent" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "t-parent", "g-access", CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const proj = buildProjection(g, derived);
    const focus = computeFocusHighlight(g, derived, "t-child", proj);

    expect(focus?.nodeRoles.get("t-child")).toBe("focused");
    expect(focus?.nodeRoles.get("t-parent")).toBe("inherited_block_source");
    expect(focus?.nodeRoles.get("g-access")).toBe("upstream_root");
    expect(focus?.highlightedEdgeIds.has("parent_of:t-child->t-parent")).toBe(true);
    expect(focus?.highlightedEdgeIds.has("depends_on:g-access->t-parent")).toBe(true);
  });

  it("recurses into unresolved FULFILLS tasks, child Tasks, and locked sub-Gates of unblocked upstream rollups", () => {
    let g = createEmptyGraph();

    // Unblocked Deliverable rollup with unresolved FULFILLS leaf
    g = unwrapGraph(
      createDeliverable(g, { id: "d-prep", title: "Wall Prep", priority: "P2" }, CTX),
    );
    g = unwrapGraph(
      createTask(g, { id: "t-prep-leaf", title: "Patch Plaster", execution_type: "diy" }, CTX),
    );
    g = unwrapGraph(addFulfillsEdge(g, "t-prep-leaf", "d-prep", CTX));

    // Unblocked parent Task rollup with unresolved child Task leaf
    g = unwrapGraph(createTask(g, { id: "t-parent", title: "Prep Flooring" }, CTX));
    g = unwrapGraph(
      createTask(g, { id: "t-child", title: "Level Subfloor", parent_id: "t-parent" }, CTX),
    );

    // Unblocked umbrella Gate with locked sub-Gate leaf
    g = unwrapGraph(createGate(g, { id: "g-umb", title: "Final Signoffs" }, CTX));
    g = unwrapGraph(
      createGate(g, { id: "g-sub-locked", title: "Electrical Signoff", parent_id: "g-umb" }, CTX),
    );

    // Focused downstream node depending on all three unblocked rollups
    g = unwrapGraph(
      createDeliverable(g, { id: "d-target", title: "Move-In Ready", priority: "P0" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "d-target", "d-prep", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-target", "t-parent", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-target", "g-umb", CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const proj = buildProjection(g, derived);
    const focus = computeFocusHighlight(g, derived, "d-target", proj);

    // Every domain root blocker is tagged upstream_root (never dimmed!)
    const domainRootIds =
      derived.deliverables["d-target"]?.root_blockers.map((rb) => rb.node_id) ?? [];
    expect(domainRootIds.sort()).toEqual(["g-sub-locked", "t-child", "t-prep-leaf"]);

    for (const rootId of domainRootIds) {
      expect(focus?.nodeRoles.get(rootId)).toBe("upstream_root");
    }

    // Intermediate unblocked rollups are upstream_chain
    expect(focus?.nodeRoles.get("d-prep")).toBe("upstream_chain");
    expect(focus?.nodeRoles.get("t-parent")).toBe("upstream_chain");
    expect(focus?.nodeRoles.get("g-umb")).toBe("upstream_chain");

    // Both rollup-to-target AND leaf-to-rollup edges are highlighted
    expect(focus?.highlightedEdgeIds.has("fulfills:t-prep-leaf->d-prep")).toBe(true);
    expect(focus?.highlightedEdgeIds.has("depends_on:d-prep->d-target")).toBe(true);
    expect(focus?.highlightedEdgeIds.has("parent_of:t-child->t-parent")).toBe(true);
    expect(focus?.highlightedEdgeIds.has("depends_on:t-parent->d-target")).toBe(true);
    expect(focus?.highlightedEdgeIds.has("parent_of:g-sub-locked->g-umb")).toBe(true);
    expect(focus?.highlightedEdgeIds.has("depends_on:g-umb->d-target")).toBe(true);
  });

  it("highlights execution_context, immediate/partial blast radius, and avoids unrelated lateral edges", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(createGate(g, { id: "g-main", title: "Plumbing Permit" }, CTX));
    g = unwrapGraph(
      createTask(g, { id: "t-adv", title: "Call Inspector", execution_type: "outreach" }, CTX),
    );
    g = unwrapGraph(addAdvancesEdge(g, "t-adv", "g-main", CTX));

    g = unwrapGraph(
      createDeliverable(g, { id: "d-imm", title: "Rough Plumbing", priority: "P1" }, CTX),
    );
    g = unwrapGraph(
      createDeliverable(g, { id: "d-part", title: "Tile Floor", priority: "P2" }, CTX),
    );
    g = unwrapGraph(createTask(g, { id: "t-other-blocker", title: "Pick Floor Tile" }, CTX));

    g = unwrapGraph(addDependsOnEdge(g, "d-imm", "g-main", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-part", "d-imm", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-part", "t-other-blocker", CTX));

    // Also test lateral edge between two execution_context tasks on a Deliverable
    g = unwrapGraph(
      createDeliverable(g, { id: "d-focus", title: "Kitchen Sink", priority: "P2" }, CTX),
    );
    g = unwrapGraph(createTask(g, { id: "t-step-1", title: "Buy Faucet" }, CTX));
    g = unwrapGraph(createTask(g, { id: "t-step-2", title: "Install Faucet" }, CTX));
    g = unwrapGraph(addFulfillsEdge(g, "t-step-1", "d-focus", CTX));
    g = unwrapGraph(addFulfillsEdge(g, "t-step-2", "d-focus", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "t-step-2", "t-step-1", CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const proj = buildProjection(g, derived);

    const gateFocus = computeFocusHighlight(g, derived, "g-main", proj);
    expect(gateFocus?.nodeRoles.get("g-main")).toBe("focused");
    expect(gateFocus?.nodeRoles.get("t-adv")).toBe("execution_context");
    expect(gateFocus?.nodeRoles.get("d-imm")).toBe("downstream_immediate");
    expect(gateFocus?.nodeRoles.get("d-part")).toBe("downstream_partial");
    expect(gateFocus?.nodeRoles.get("t-other-blocker")).toBe("dimmed");
    expect(gateFocus?.downstreamImmediateIds).toEqual(["d-imm"]);
    expect(gateFocus?.downstreamPartialIds).toEqual(["d-part"]);
    expect(gateFocus?.highlightedEdgeIds.has("advances:t-adv->g-main")).toBe(true);
    expect(gateFocus?.highlightedEdgeIds.has("depends_on:g-main->d-imm")).toBe(true);
    expect(gateFocus?.highlightedEdgeIds.has("depends_on:d-imm->d-part")).toBe(true);
    expect(gateFocus?.highlightedEdgeIds.has("depends_on:t-other-blocker->d-part")).toBe(false);

    const delivFocus = computeFocusHighlight(g, derived, "d-focus", proj);
    expect(delivFocus?.nodeRoles.get("t-step-1")).toBe("execution_context");
    expect(delivFocus?.nodeRoles.get("t-step-2")).toBe("execution_context");
    expect(delivFocus?.highlightedEdgeIds.has("fulfills:t-step-1->d-focus")).toBe(true);
    expect(delivFocus?.highlightedEdgeIds.has("fulfills:t-step-2->d-focus")).toBe(true);
    // Lateral edge between two execution_context siblings is NOT highlighted
    expect(delivFocus?.highlightedEdgeIds.has("depends_on:t-step-1->t-step-2")).toBe(false);
  });

  it("includes resolved upstream and downstream nodes when showResolved is true", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(
      createGate(g, { id: "g-done", title: "Design Approved", status: "unlocked" }, CTX),
    );
    g = unwrapGraph(
      createDeliverable(g, { id: "d-cur", title: "Cabinet Order", priority: "P2" }, CTX),
    );
    g = unwrapGraph(
      createTask(g, { id: "t-done-after", title: "Archive Spec", status: "done" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "d-cur", "g-done", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "t-done-after", "d-cur", CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const proj = buildProjection(g, derived, { includeResolved: true });
    const focus = computeFocusHighlight(g, derived, "d-cur", proj, { showResolved: true });

    expect(focus?.nodeRoles.get("g-done")).toBe("upstream_chain");
    expect(focus?.nodeRoles.get("t-done-after")).toBe("downstream_partial");
    expect(focus?.highlightedEdgeIds.has("depends_on:g-done->d-cur")).toBe(true);
    expect(focus?.highlightedEdgeIds.has("depends_on:d-cur->t-done-after")).toBe(true);
  });

  it("supports Group Focus for Space, Bundle, and Contact with execution_context and external counts", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(createSpace(g, { id: "s-bath", title: "Primary Bath" }, CTX));
    g = unwrapGraph(
      createBundle(g, { id: "b-glaze", title: "Glazing Package", kind: "vendor_quote" }, CTX),
    );
    g = unwrapGraph(createContact(g, { id: "c-alex", name: "Alex Mercer" }, CTX));

    g = unwrapGraph(createGate(g, { id: "g-ext-block", title: "Water Shutoff Permit" }, CTX));
    g = unwrapGraph(
      createDeliverable(g, { id: "d-bath-1", title: "Vanity Install", priority: "P1" }, CTX),
    );
    g = unwrapGraph(createTask(g, { id: "t-bath-step", title: "Mount Vanity Basin" }, CTX));
    g = unwrapGraph(
      createDeliverable(g, { id: "d-ext-down", title: "Final Clean", priority: "P2" }, CTX),
    );
    g = unwrapGraph(createTask(g, { id: "t-other", title: "Mow Lawn" }, CTX));

    g = unwrapGraph(addInSpaceEdge(g, "d-bath-1", "s-bath", CTX));
    g = unwrapGraph(addInBundleEdge(g, "d-bath-1", "b-glaze", CTX));
    g = unwrapGraph(addHasContactEdge(g, "g-ext-block", "c-alex", null, CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-bath-1", "g-ext-block", CTX));
    g = unwrapGraph(addFulfillsEdge(g, "t-bath-step", "d-bath-1", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-ext-down", "d-bath-1", CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const proj = buildProjection(g, derived);

    const spaceFocus = computeFocusHighlight(g, derived, "s-bath", proj, {
      groupMemberIds: new Set(["d-bath-1"]),
    });
    expect(spaceFocus?.focusKind).toBe("group");
    expect(spaceFocus?.focusEntityType).toBe("space");
    expect(spaceFocus?.focusTitle).toBe("Primary Bath");
    expect(spaceFocus?.memberIds).toEqual(["d-bath-1"]);
    expect(spaceFocus?.nodeRoles.get("d-bath-1")).toBe("focused");
    // 1-hop FULFILLS execution_context of member is NOT dimmed
    expect(spaceFocus?.nodeRoles.get("t-bath-step")).toBe("execution_context");
    expect(spaceFocus?.nodeRoles.get("g-ext-block")).toBe("upstream_root");
    expect(spaceFocus?.nodeRoles.get("d-ext-down")).toBe("downstream_immediate");
    expect(spaceFocus?.nodeRoles.get("t-other")).toBe("dimmed");
    expect(spaceFocus?.externalBlockerCount).toBe(1);
    expect(spaceFocus?.externalDownstreamCount).toBe(1);

    // Default Space focus without groupMemberIds inherits FULFILLS step and directly blocking Gate per Spec §3.3 Step 2
    const defaultSpaceFocus = computeFocusHighlight(g, derived, "s-bath", proj);
    expect(defaultSpaceFocus?.memberIds).toEqual(["d-bath-1", "g-ext-block", "t-bath-step"]);
    expect(defaultSpaceFocus?.externalBlockerCount).toBe(0);
    expect(defaultSpaceFocus?.externalDownstreamCount).toBe(1);

    // Bundle focus with explicit groupMemberIds
    const bundleFocus = computeFocusHighlight(g, derived, "b-glaze", proj, {
      groupMemberIds: new Set(["d-bath-1", "t-bath-step"]),
    });
    expect(bundleFocus?.focusKind).toBe("group");
    expect(bundleFocus?.focusEntityType).toBe("bundle");
    expect(bundleFocus?.nodeRoles.get("d-bath-1")).toBe("focused");
    expect(bundleFocus?.nodeRoles.get("t-bath-step")).toBe("focused");
    expect(bundleFocus?.highlightedEdgeIds.has("fulfills:t-bath-step->d-bath-1")).toBe(true);

    // Contact focus fallback
    const contactFocus = computeFocusHighlight(g, derived, "c-alex", proj);
    expect(contactFocus?.focusKind).toBe("group");
    expect(contactFocus?.focusEntityType).toBe("contact");
    expect(contactFocus?.focusTitle).toBe("Alex Mercer");
    expect(contactFocus?.memberIds).toEqual(["g-ext-block"]);
    expect(contactFocus?.nodeRoles.get("g-ext-block")).toBe("focused");
    expect(contactFocus?.nodeRoles.get("d-bath-1")).toBe("downstream_immediate");
  });

  it("handles contact fallbacks, follow-up due today, overdue Passive Watch, ready statuses, and blocked/deferred upstream rollups", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(createSpace(g, { id: "s-root", title: "Upstairs" }, CTX));
    g = unwrapGraph(
      createSpace(g, { id: "s-child", title: "Guest Bath", parent_id: "s-root" }, CTX),
    );
    g = unwrapGraph(
      createBundle(g, { id: "b-sel", title: "Plumbing Bid", kind: "vendor_quote" }, CTX),
    );
    g = unwrapGraph(
      createBundle(g, { id: "b-one", title: "Single Quote", kind: "vendor_quote" }, CTX),
    );
    g = unwrapGraph(
      createBundle(g, { id: "b-multi", title: "Multi Quote", kind: "vendor_quote" }, CTX),
    );
    g = unwrapGraph(createContact(g, { id: "c-1", name: "Rivera Plumbing" }, CTX));
    g = unwrapGraph(createContact(g, { id: "c-2", name: "Summit Tile" }, CTX));
    g = unwrapGraph(createContact(g, { id: "c-3", name: "Oak Electric" }, CTX));

    g = unwrapGraph(addHasContactEdge(g, "b-sel", "c-1", "selected", CTX));
    g = unwrapGraph(addHasContactEdge(g, "b-one", "c-2", "candidate", CTX));
    g = unwrapGraph(addHasContactEdge(g, "b-multi", "c-2", "candidate", CTX));
    g = unwrapGraph(addHasContactEdge(g, "b-multi", "c-3", "candidate", CTX));

    // External tasks exercising each task_contact_fallbacks branch
    g = unwrapGraph(
      createTask(
        g,
        {
          id: "t-fb-sel",
          title: "Confirm Valve Quote",
          ball_in_court: "external",
          follow_up_date: "2026-05-20",
        },
        CTX,
      ),
    );
    g = unwrapGraph(
      createTask(
        g,
        {
          id: "t-fb-one",
          title: "Confirm Tile Lead Time",
          ball_in_court: "external",
          follow_up_date: "2026-05-20",
        },
        CTX,
      ),
    );
    g = unwrapGraph(
      createTask(
        g,
        {
          id: "t-fb-multi",
          title: "Collect Wire Quotes",
          ball_in_court: "external",
          follow_up_date: "2026-05-20",
        },
        CTX,
      ),
    );
    g = unwrapGraph(
      createTask(
        g,
        {
          id: "t-fb-none",
          title: "Wait On Delivery",
          ball_in_court: "external",
          follow_up_date: "2026-05-20",
        },
        CTX,
      ),
    );
    g = unwrapGraph(
      createTask(
        g,
        {
          id: "t-due-today",
          title: "Call Inspector Today",
          ball_in_court: "me",
          follow_up_date: TODAY,
        },
        CTX,
      ),
    );
    g = unwrapGraph(
      createGate(
        g,
        {
          id: "g-watch-overdue",
          title: "Seasonal Rain Window",
          ball_in_court: "none",
          follow_up_date: "2026-05-08",
        },
        CTX,
      ),
    );
    g = unwrapGraph(addInBundleEdge(g, "t-fb-sel", "b-sel", CTX));
    g = unwrapGraph(addInBundleEdge(g, "t-fb-one", "b-one", CTX));
    g = unwrapGraph(addInBundleEdge(g, "t-fb-multi", "b-multi", CTX));
    g = unwrapGraph(addInSpaceEdge(g, "t-fb-sel", "s-child", CTX));

    g = unwrapGraph(
      createDeliverable(g, { id: "d-sink", title: "Sink Ready", priority: "P1" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "d-sink", "t-fb-sel", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-sink", "t-fb-one", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-sink", "t-fb-multi", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-sink", "t-fb-none", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-sink", "t-due-today", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-sink", "g-watch-overdue", CTX));

    // Ready-to-complete deliverable & ready-to-unlock gate
    g = unwrapGraph(
      createDeliverable(g, { id: "d-ready", title: "Subfloor Done", priority: "P2" }, CTX),
    );
    g = unwrapGraph(
      createTask(
        g,
        { id: "t-subfloor", title: "Install Plywood", execution_type: "diy", status: "done" },
        CTX,
      ),
    );
    g = unwrapGraph(addFulfillsEdge(g, "t-subfloor", "d-ready", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-sink", "d-ready", CTX));

    g = unwrapGraph(
      createGate(
        g,
        {
          id: "g-ready",
          title: "Access Cleared",
          unlock_date: "2026-05-01",
          ball_in_court: "none",
        },
        CTX,
      ),
    );
    g = unwrapGraph(addDependsOnEdge(g, "d-sink", "g-ready", CTX));

    // Deferred upstream blocker does NOT recurse into its FULFILLS child
    g = unwrapGraph(
      createDeliverable(
        g,
        { id: "d-def-up", title: "Custom Mirror", status: "deferred", priority: "P2" },
        CTX,
      ),
    );
    g = unwrapGraph(createTask(g, { id: "t-def-step", title: "Order Mirror Glass" }, CTX));
    g = unwrapGraph(addFulfillsEdge(g, "t-def-step", "d-def-up", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-sink", "d-def-up", CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const all = getTopBottlenecks(g, derived, TODAY, { limit: Number.POSITIVE_INFINITY });

    expect(all.find((i) => i.id === "t-fb-sel")?.statusLabel).toBe("Waiting on Rivera Plumbing");
    expect(all.find((i) => i.id === "t-fb-one")?.statusLabel).toBe("Waiting on Summit Tile");
    expect(all.find((i) => i.id === "t-fb-multi")?.statusLabel).toBe("Waiting on 2 candidates");
    expect(all.find((i) => i.id === "t-fb-none")).toMatchObject({
      visualState: "waiting_external",
      statusLabel: "Waiting on external",
    });
    expect(all.find((i) => i.id === "t-due-today")?.statusLabel).toBe("Follow-up due today");
    expect(all.find((i) => i.id === "g-watch-overdue")).toMatchObject({
      visualState: "actionable",
      statusLabel: "Overdue 2d",
      needsMyAction: true,
    });
    expect(all.find((i) => i.id === "d-ready")?.statusLabel).toBe("Ready to complete");
    expect(all.find((i) => i.id === "d-ready")?.needsMyAction).toBe(true);
    expect(all.find((i) => i.id === "g-ready")?.statusLabel).toBe("Ready to unlock");
    expect(all.find((i) => i.id === "g-ready")?.needsMyAction).toBe(true);

    const proj = buildProjection(g, derived);
    // Descendant Space focus picks up member in child space
    const rootSpaceFocus = computeFocusHighlight(g, derived, "s-root", proj);
    expect(rootSpaceFocus?.memberIds).toEqual(["t-fb-sel"]);

    // Default Bundle focus resolves in_bundle members
    const bundleFocus = computeFocusHighlight(g, derived, "b-sel", proj);
    expect(bundleFocus?.memberIds).toEqual(["t-fb-sel"]);

    // Default Contact focus resolves via task_contact_fallbacks (selected + single + multi)
    const c1Focus = computeFocusHighlight(g, derived, "c-1", proj);
    expect(c1Focus?.memberIds).toEqual(["t-fb-sel"]);
    const c2Focus = computeFocusHighlight(g, derived, "c-2", proj);
    expect(c2Focus?.memberIds).toEqual(["t-fb-multi", "t-fb-one"]);

    // Deferred upstream blocker is upstream_root while its fulfills task stays dimmed
    const sinkFocus = computeFocusHighlight(g, derived, "d-sink", proj);
    expect(sinkFocus?.nodeRoles.get("d-def-up")).toBe("upstream_root");
    expect(sinkFocus?.nodeRoles.get("t-def-step")).toBe("dimmed");
  });

  it("resolves default Group Focus members with Spec §3.3 Step 2 inheritance parity for Space, Bundle, and Contact", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(createSpace(g, { id: "s-kitchen", title: "Kitchen" }, CTX));
    g = unwrapGraph(
      createBundle(g, { id: "b-cabinets", title: "Cabinet Package", kind: "vendor_quote" }, CTX),
    );
    g = unwrapGraph(createContact(g, { id: "c-wood", name: "Cedar Millwork" }, CTX));
    g = unwrapGraph(createContact(g, { id: "c-rejected", name: "Declined Bidder" }, CTX));

    // Deliverable in Space & Bundle; active fulfilling task + canceled deliverable whose task must NOT inherit
    g = unwrapGraph(
      createDeliverable(g, { id: "d-cab", title: "Upper Cabinets", priority: "P1" }, CTX),
    );
    g = unwrapGraph(
      createDeliverable(
        g,
        { id: "d-canceled", title: "Canceled Pantry", status: "canceled", priority: "P2" },
        CTX,
      ),
    );
    g = unwrapGraph(createTask(g, { id: "t-hang", title: "Hang Upper Cabinets" }, CTX));
    g = unwrapGraph(createTask(g, { id: "t-old-pantry", title: "Old Pantry Step" }, CTX));

    // Task parent/child inheritance in Space & Bundle
    g = unwrapGraph(createTask(g, { id: "t-prep-parent", title: "Prep Kitchen Wall" }, CTX));
    g = unwrapGraph(
      createTask(
        g,
        { id: "t-prep-child", title: "Locate Wall Studs", parent_id: "t-prep-parent" },
        CTX,
      ),
    );

    // Gates matched via direct DEPENDS_ON dependent and via ADVANCES task
    g = unwrapGraph(createGate(g, { id: "g-dep", title: "Paint Cured" }, CTX));
    g = unwrapGraph(createGate(g, { id: "g-adv", title: "Cabinet Delivery Confirmed" }, CTX));

    // Umbrella Gate + sub-Gate for Contact ancestor HAS_CONTACT inheritance
    g = unwrapGraph(createGate(g, { id: "g-umb-contact", title: "Millwork Signoffs" }, CTX));
    g = unwrapGraph(
      createGate(
        g,
        { id: "g-sub-contact", title: "Finish Sample Approved", parent_id: "g-umb-contact" },
        CTX,
      ),
    );

    g = unwrapGraph(addInSpaceEdge(g, "d-cab", "s-kitchen", CTX));
    g = unwrapGraph(addInSpaceEdge(g, "d-canceled", "s-kitchen", CTX));
    g = unwrapGraph(addInSpaceEdge(g, "t-prep-parent", "s-kitchen", CTX));

    g = unwrapGraph(addInBundleEdge(g, "d-cab", "b-cabinets", CTX));
    g = unwrapGraph(addInBundleEdge(g, "t-prep-parent", "b-cabinets", CTX));

    g = unwrapGraph(addFulfillsEdge(g, "t-hang", "d-cab", CTX));
    g = unwrapGraph(addFulfillsEdge(g, "t-old-pantry", "d-canceled", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-cab", "g-dep", CTX));
    g = unwrapGraph(addAdvancesEdge(g, "t-prep-child", "g-adv", CTX));

    g = unwrapGraph(addHasContactEdge(g, "b-cabinets", "c-wood", "selected", CTX));
    g = unwrapGraph(addHasContactEdge(g, "b-cabinets", "c-rejected", "rejected", CTX));
    g = unwrapGraph(addHasContactEdge(g, "g-umb-contact", "c-wood", null, CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const proj = buildProjection(g, derived);

    // Space inheritance: direct deliverable + non-canceled FULFILLS task + parent/child task + DEPENDS_ON gate + ADVANCES gate (excludes t-old-pantry from canceled deliverable)
    const spaceFocus = computeFocusHighlight(g, derived, "s-kitchen", proj);
    expect(spaceFocus?.memberIds).toEqual([
      "d-cab",
      "g-adv",
      "g-dep",
      "t-hang",
      "t-prep-child",
      "t-prep-parent",
    ]);

    // Bundle full Space-parity inheritance
    const bundleFocus = computeFocusHighlight(g, derived, "b-cabinets", proj);
    expect(bundleFocus?.memberIds).toEqual([
      "d-cab",
      "g-adv",
      "g-dep",
      "t-hang",
      "t-prep-child",
      "t-prep-parent",
    ]);

    // Contact inheritance: Gate ancestor HAS_CONTACT (g-umb-contact -> g-sub-contact), Deliverable via non-rejected Bundle (d-cab), and Tasks via task_contact_fallbacks (t-hang via d-cab bundle, t-prep-parent via direct bundle)
    const woodFocus = computeFocusHighlight(g, derived, "c-wood", proj);
    expect(woodFocus?.memberIds).toEqual([
      "d-cab",
      "g-sub-contact",
      "g-umb-contact",
      "t-hang",
      "t-prep-parent",
    ]);

    // Rejected Bundle contact matches NO deliverables or tasks
    const rejectedFocus = computeFocusHighlight(g, derived, "c-rejected", proj);
    expect(rejectedFocus?.memberIds).toEqual([]);
  });

  it("restricts Group Focus memberSet to visible projection nodes so hidden resolved/deferred members do not inflate counts or highlight phantom chains", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(createSpace(g, { id: "s-patio", title: "Patio" }, CTX));

    // Visible active member
    g = unwrapGraph(
      createDeliverable(g, { id: "d-patio-live", title: "Pour Patio Pad", priority: "P1" }, CTX),
    );
    // Hidden resolved member and hidden deferred member
    g = unwrapGraph(
      createTask(
        g,
        { id: "t-patio-done", title: "Clear Patio Brush", status: "done", priority: "P2" },
        CTX,
      ),
    );
    g = unwrapGraph(
      createDeliverable(
        g,
        { id: "d-patio-paused", title: "Pergola Frame", status: "deferred", priority: "P2" },
        CTX,
      ),
    );

    // External blocker & downstream attached ONLY to the hidden deferred member
    g = unwrapGraph(createTask(g, { id: "t-phantom-up", title: "Order Cedar Posts" }, CTX));
    g = unwrapGraph(createTask(g, { id: "t-phantom-down", title: "Stain Pergola" }, CTX));

    g = unwrapGraph(addInSpaceEdge(g, "d-patio-live", "s-patio", CTX));
    g = unwrapGraph(addInSpaceEdge(g, "t-patio-done", "s-patio", CTX));
    g = unwrapGraph(addInSpaceEdge(g, "d-patio-paused", "s-patio", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-patio-paused", "t-phantom-up", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "t-phantom-down", "d-patio-paused", CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    // Projection hides resolved and deferred items
    const proj = buildProjection(g, derived, {
      includeResolved: false,
      includeDeferred: false,
    });

    const defaultFocus = computeFocusHighlight(g, derived, "s-patio", proj);
    expect(defaultFocus?.memberIds).toEqual(["d-patio-live"]);
    expect(defaultFocus?.externalBlockerCount).toBe(0);
    expect(defaultFocus?.externalDownstreamCount).toBe(0);
    expect(defaultFocus?.nodeRoles.get("t-phantom-up")).toBe("dimmed");
    expect(defaultFocus?.nodeRoles.get("t-phantom-down")).toBe("dimmed");

    // Same invariant when caller passes explicit groupMemberIds including hidden nodes
    const explicitFocus = computeFocusHighlight(g, derived, "s-patio", proj, {
      groupMemberIds: new Set(["d-patio-live", "t-patio-done", "d-patio-paused"]),
    });
    expect(explicitFocus?.memberIds).toEqual(["d-patio-live"]);
    expect(explicitFocus?.externalBlockerCount).toBe(0);
    expect(explicitFocus?.externalDownstreamCount).toBe(0);
    expect(explicitFocus?.nodeRoles.get("t-phantom-up")).toBe("dimmed");
    expect(explicitFocus?.nodeRoles.get("t-phantom-down")).toBe("dimmed");
  });
});

import dagre from "@dagrejs/dagre";
import { describe, expect, it, vi } from "vitest";
import {
  type CasaOpsGraph,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createTask,
  type DerivedGraphState,
  deriveGraphState,
  type EntityId,
  type IsoDate,
  type MutationContext,
} from "../../domain";
import {
  buildConnectedLayoutMemoKey,
  buildShelfLayoutMemoKey,
  computeGraphLayout,
  GRAPH_NODE_DIMENSIONS,
  resolveGraphKeyboardNavTarget,
} from "./layout";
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

function buildProjection(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  options?: {
    readonly reverseOrder?: boolean;
    readonly showStandalone?: boolean;
    readonly includeResolved?: boolean;
    readonly includeIds?: ReadonlySet<EntityId>;
  },
): GraphProjectionResult {
  const showStandalone = options?.showStandalone ?? true;
  const includeResolved = options?.includeResolved ?? false;
  const rawNodes: GraphNodeViewModel[] = [];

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
    if (!entity || !state || (!includeResolved && state.is_resolved)) {
      return;
    }

    rawNodes.push({
      id,
      entityType,
      title: entity.title,
      visualState: state.is_blocked ? "blocked" : "actionable",
      statusLabel: "Actionable now",
      statusDetail: null,
      isPinnedCompleted: false,
      priority: state.effective_priority,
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
      impactBadgeKind: "none",
      impactBadgeCount: 0,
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

  const visibleIds = new Set(rawNodes.map((n) => n.id));
  const rawEdges: GraphEdgeViewModel[] = [];
  const addEdge = (source: EntityId, target: EntityId, kind: GraphEdgeKind): void => {
    if (!visibleIds.has(source) || !visibleIds.has(target)) {
      return;
    }
    rawEdges.push({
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
  for (const e of rawEdges) {
    connectedSet.add(e.source);
    connectedSet.add(e.target);
  }

  const orderedNodes = (options?.reverseOrder ? [...rawNodes].reverse() : rawNodes)
    .map((n) => ({ ...n, isStandalone: !connectedSet.has(n.id) }))
    .filter((n) => showStandalone || !n.isStandalone);
  const orderedEdges = options?.reverseOrder ? [...rawEdges].reverse() : rawEdges;
  const nodesById = new Map(orderedNodes.map((n) => [n.id, n]));

  return {
    nodes: orderedNodes,
    edges: orderedEdges,
    nodesById,
    counts: {
      visibleCount: orderedNodes.length,
      totalBlockableCount: rawNodes.length,
      hiddenResolvedCount: 0,
      hiddenDeferredCount: 0,
      hiddenStandaloneCount: showStandalone ? 0 : rawNodes.length - orderedNodes.length,
      hiddenOutOfScopeCount: 0,
      activeScopeFilterCount: 0,
    },
    connectedNodeIds: orderedNodes.filter((n) => !n.isStandalone).map((n) => n.id),
    standaloneNodeIds: orderedNodes.filter((n) => n.isStandalone).map((n) => n.id),
    totalVisibleEdgeCount: orderedEdges.length,
    scopeFilterWidenedForGroup: null,
    autoHiddenStandaloneCount: 0,
  };
}

describe("layout.ts — Deterministic Dagre layout, shelf & split memoization (AC-4)", () => {
  it("exports frozen desktop and compact card dimensions", () => {
    expect(GRAPH_NODE_DIMENSIONS.desktop).toEqual({ width: 248, height: 100 });
    expect(GRAPH_NODE_DIMENSIONS.compact).toEqual({ width: 220, height: 92 });
  });

  it("places prerequisites strictly left of dependents and produces identical coordinates regardless of input order", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(createGate(g, { id: "g-1", title: "Permit Approved" }, CTX));
    g = unwrapGraph(
      createDeliverable(g, { id: "d-1", title: "Framing Complete", priority: "P1" }, CTX),
    );
    g = unwrapGraph(createTask(g, { id: "t-1", title: "Install Drywall", priority: "P2" }, CTX));
    g = unwrapGraph(createTask(g, { id: "t-2", title: "Prime Walls", priority: "P2" }, CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-1", "g-1", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "t-1", "d-1", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "t-2", "t-1", CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const projForward = buildProjection(g, derived, { reverseOrder: false });
    const projReverse = buildProjection(g, derived, { reverseOrder: true });

    const layoutForward = computeGraphLayout(projForward, { compact: false });
    const layoutReverse = computeGraphLayout(projReverse, { compact: false });

    expect(layoutForward).toEqual(layoutReverse);
    expect(layoutForward.shelfOriginY).toBeNull();

    const byId = new Map(layoutForward.nodes.map((n) => [n.id, n]));
    const g1 = byId.get("g-1");
    const d1 = byId.get("d-1");
    const t1 = byId.get("t-1");
    const t2 = byId.get("t-2");

    if (!g1 || !d1 || !t1 || !t2) {
      throw new Error("Expected all 4 connected nodes to be laid out");
    }

    // Strict left-to-right monotonic precedence
    expect(g1.x).toBeLessThan(d1.x);
    expect(d1.x).toBeLessThan(t1.x);
    expect(t1.x).toBeLessThan(t2.x);

    // Coordinates are rounded integers with desktop dimensions
    for (const node of layoutForward.nodes) {
      expect(Number.isInteger(node.x)).toBe(true);
      expect(Number.isInteger(node.y)).toBe(true);
      expect(node.width).toBe(248);
      expect(node.height).toBe(100);
      expect(node.isStandalone).toBe(false);
    }

    // Compact layout uses smaller node sizes and tighter spacing
    const compactLayout = computeGraphLayout(projForward, { compact: true });
    expect(compactLayout.nodes[0]?.width).toBe(220);
    expect(compactLayout.nodes[0]?.height).toBe(92);
    expect(compactLayout.connectedBounds.width).toBeLessThan(layoutForward.connectedBounds.width);
  });

  it("arranges standalone nodes in a 4-col desktop / 2-col mobile shelf 56px below connectedBounds", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(createGate(g, { id: "g-conn", title: "Permit" }, CTX));
    g = unwrapGraph(createTask(g, { id: "t-conn", title: "Start Framing" }, CTX));
    g = unwrapGraph(addDependsOnEdge(g, "t-conn", "g-conn", CTX));

    // 5 standalone items to wrap onto 2 rows on Desktop (4 cols) and 3 rows on Mobile (2 cols)
    g = unwrapGraph(createTask(g, { id: "s-1", title: "Solo Task A", priority: "P0" }, CTX));
    g = unwrapGraph(createTask(g, { id: "s-2", title: "Solo Task B", priority: "P1" }, CTX));
    g = unwrapGraph(createTask(g, { id: "s-3", title: "Solo Task C", priority: "P2" }, CTX));
    g = unwrapGraph(createTask(g, { id: "s-4", title: "Solo Task D", priority: "P2" }, CTX));
    g = unwrapGraph(createTask(g, { id: "s-5", title: "Solo Task E", priority: "P3" }, CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const proj = buildProjection(g, derived, { showStandalone: true });

    const desktop = computeGraphLayout(proj, { compact: false });
    const desktopShelfY = desktop.connectedBounds.height + 56;
    expect(desktop.shelfOriginY).toBe(desktopShelfY);
    const desktopShelf = desktop.nodes.filter((n) => n.isStandalone);
    expect(desktopShelf).toHaveLength(5);

    // Row 0: 4 items at shelfOriginY, spaced by 248 + 24 = 272
    expect(desktopShelf[0]?.x).toBe(32);
    expect(desktopShelf[0]?.y).toBe(desktopShelfY);
    expect(desktopShelf[3]?.x).toBe(32 + 3 * (248 + 24));
    expect(desktopShelf[3]?.y).toBe(desktopShelfY);
    // Row 1: 5th item wraps to col 0 at shelfOriginY + 100 + 24
    expect(desktopShelf[4]?.x).toBe(32);
    expect(desktopShelf[4]?.y).toBe(desktopShelfY + 100 + 24);

    const mobile = computeGraphLayout(proj, { compact: true });
    const mobileShelfY = mobile.connectedBounds.height + 56;
    expect(mobile.shelfOriginY).toBe(mobileShelfY);
    const mobileShelf = mobile.nodes.filter((n) => n.isStandalone);
    // 2 columns on mobile: index 2 wraps to row 1 col 0
    expect(mobileShelf[0]?.x).toBe(32);
    expect(mobileShelf[1]?.x).toBe(32 + 220 + 24);
    expect(mobileShelf[2]?.x).toBe(32);
    expect(mobileShelf[2]?.y).toBe(mobileShelfY + 92 + 24);
  });

  it("places standalone-only graphs starting at (32, 32) without invoking Dagre", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(createTask(g, { id: "solo-a", title: "Clean Attic", priority: "P2" }, CTX));
    g = unwrapGraph(createTask(g, { id: "solo-b", title: "Oil Hinges", priority: "P3" }, CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const proj = buildProjection(g, derived, { showStandalone: true });

    const spy = vi.spyOn(dagre, "layout");
    const layout = computeGraphLayout(proj, { compact: false });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();

    expect(layout.connectedBounds).toEqual({ width: 0, height: 0 });
    expect(layout.shelfOriginY).toBe(32);
    expect(layout.nodes[0]).toMatchObject({ id: "solo-a", x: 32, y: 32, isStandalone: true });
    expect(layout.nodes[1]).toMatchObject({
      id: "solo-b",
      x: 32 + 248 + 24,
      y: 32,
      isStandalone: true,
    });
  });

  it("maintains split memo keys and skips Dagre relayout when toggling Show Standalone", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(createGate(g, { id: "g-memo", title: "Utility Hookup" }, CTX));
    g = unwrapGraph(createTask(g, { id: "t-memo", title: "Test Circuit" }, CTX));
    g = unwrapGraph(addDependsOnEdge(g, "t-memo", "g-memo", CTX));
    g = unwrapGraph(createTask(g, { id: "s-memo", title: "Standalone Errand" }, CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const projWithoutStandalone = buildProjection(g, derived, { showStandalone: false });
    const projWithStandalone = buildProjection(g, derived, { showStandalone: true });

    // Connected memo key is identical across Show Standalone toggle & reversed order
    const keyA = buildConnectedLayoutMemoKey(projWithoutStandalone, false);
    const keyB = buildConnectedLayoutMemoKey(projWithStandalone, false);
    const keyRev = buildConnectedLayoutMemoKey(
      buildProjection(g, derived, { showStandalone: true, reverseOrder: true }),
      false,
    );
    expect(keyA).toBe(keyB);
    expect(keyA).toBe(keyRev);
    expect(buildConnectedLayoutMemoKey(projWithoutStandalone, true)).not.toBe(keyA);

    // Shelf memo key changes when standalone nodes or connectedBoundsHeight change
    expect(buildShelfLayoutMemoKey(projWithoutStandalone, 200, false)).not.toBe(
      buildShelfLayoutMemoKey(projWithStandalone, 200, false),
    );
    expect(buildShelfLayoutMemoKey(projWithStandalone, 200, false)).not.toBe(
      buildShelfLayoutMemoKey(projWithStandalone, 300, false),
    );

    const spy = vi.spyOn(dagre, "layout");
    const layout1 = computeGraphLayout(projWithoutStandalone, { compact: false });
    const layout2 = computeGraphLayout(projWithStandalone, { compact: false });

    // Dagre runs only once for the connected DAG; Show Standalone reuses connected coordinates
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();

    const conn1 = layout1.nodes.filter((n) => !n.isStandalone);
    const conn2 = layout2.nodes.filter((n) => !n.isStandalone);
    expect(conn2).toEqual(conn1);
  });
});

describe("layout.ts — Keyboard spatial navigation (AC-7)", () => {
  it("jumps ArrowLeft on inherited-blocked Task to effective upstream blocker and NEVER rightward to Deliverable", () => {
    // 1-hop headline scenario: Request Glazing Quotes -> Shower Enclosure <- Install Shower Enclosure
    let g1 = createEmptyGraph();
    g1 = unwrapGraph(createTask(g1, { id: "t-glaze", title: "Request Glazing Quotes" }, CTX));
    g1 = unwrapGraph(
      createDeliverable(g1, { id: "d-shower", title: "Shower Enclosure", priority: "P1" }, CTX),
    );
    g1 = unwrapGraph(createTask(g1, { id: "t-install", title: "Install Shower Enclosure" }, CTX));
    g1 = unwrapGraph(addDependsOnEdge(g1, "d-shower", "t-glaze", CTX));
    g1 = unwrapGraph(addFulfillsEdge(g1, "t-install", "d-shower", CTX));

    const derived1 = unwrap(deriveGraphState(g1, TODAY));
    const proj1 = buildProjection(g1, derived1);
    const layout1 = computeGraphLayout(proj1, { compact: false });

    const leftTarget1 = resolveGraphKeyboardNavTarget(
      layout1,
      proj1,
      g1,
      derived1,
      "t-install",
      "left",
    );
    expect(leftTarget1).toBe("t-glaze");
    expect(leftTarget1).not.toBe("d-shower");

    // Multi-hop scenario where root blocker is strictly to the left (x < current.x)
    let g2 = createEmptyGraph();
    g2 = unwrapGraph(createGate(g2, { id: "g-root", title: "Bathroom Permit" }, CTX));
    g2 = unwrapGraph(createTask(g2, { id: "t-mid-quote", title: "Request Glazing Quotes" }, CTX));
    g2 = unwrapGraph(
      createDeliverable(g2, { id: "d-shower-2", title: "Shower Enclosure", priority: "P1" }, CTX),
    );
    g2 = unwrapGraph(createTask(g2, { id: "t-install-2", title: "Install Shower Enclosure" }, CTX));
    g2 = unwrapGraph(addDependsOnEdge(g2, "t-mid-quote", "g-root", CTX));
    g2 = unwrapGraph(addDependsOnEdge(g2, "d-shower-2", "t-mid-quote", CTX));
    g2 = unwrapGraph(addFulfillsEdge(g2, "t-install-2", "d-shower-2", CTX));

    const derived2 = unwrap(deriveGraphState(g2, TODAY));
    const proj2 = buildProjection(g2, derived2);
    const layout2 = computeGraphLayout(proj2, { compact: false });
    const pos2 = new Map(layout2.nodes.map((n) => [n.id, n]));

    const leftTarget2 = resolveGraphKeyboardNavTarget(
      layout2,
      proj2,
      g2,
      derived2,
      "t-install-2",
      "left",
    );
    expect(leftTarget2).toBe("g-root");
    const rootPos = pos2.get("g-root");
    const installPos = pos2.get("t-install-2");
    if (!rootPos || !installPos) {
      throw new Error("Expected g-root and t-install-2 positions");
    }
    expect(rootPos.x).toBeLessThan(installPos.x);

    // If upstream blocker is filtered out, ArrowLeft returns null (NEVER jumps rightward to Deliverable)
    const projFiltered = buildProjection(g1, derived1, {
      includeIds: new Set(["d-shower", "t-install"]),
    });
    const layoutFiltered = computeGraphLayout(projFiltered, { compact: false });
    expect(
      resolveGraphKeyboardNavTarget(
        layoutFiltered,
        projFiltered,
        g1,
        derived1,
        "t-install",
        "left",
      ),
    ).toBeNull();
  });

  it("jumps ArrowLeft on inherited-blocked child Task to effective upstream blocker, never rightward to parent Task", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(createGate(g, { id: "g-power", title: "Power Shutoff Window" }, CTX));
    g = unwrapGraph(createTask(g, { id: "t-parent", title: "Upgrade Subpanel" }, CTX));
    g = unwrapGraph(
      createTask(g, { id: "t-child", title: "Torque Lugs", parent_id: "t-parent" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "t-parent", "g-power", CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const proj = buildProjection(g, derived);
    const layout = computeGraphLayout(proj, { compact: false });

    const leftTarget = resolveGraphKeyboardNavTarget(layout, proj, g, derived, "t-child", "left");
    expect(leftTarget).toBe("g-power");
    expect(leftTarget).not.toBe("t-parent");
  });

  it("navigates ArrowRight, ArrowLeft, ArrowDown, ArrowUp across columns and standalone shelf", () => {
    let g = createEmptyGraph();
    g = unwrapGraph(createGate(g, { id: "g-a", title: "Alpha Gate" }, CTX));
    g = unwrapGraph(createGate(g, { id: "g-b", title: "Beta Gate" }, CTX));
    g = unwrapGraph(
      createDeliverable(g, { id: "d-join", title: "Combined Work", priority: "P1" }, CTX),
    );
    g = unwrapGraph(addDependsOnEdge(g, "d-join", "g-a", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-join", "g-b", CTX));

    // Two standalone items on the shelf
    g = unwrapGraph(createTask(g, { id: "s-left", title: "Shelf Left", priority: "P1" }, CTX));
    g = unwrapGraph(createTask(g, { id: "s-right", title: "Shelf Right", priority: "P2" }, CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const proj = buildProjection(g, derived, { showStandalone: true });
    const layout = computeGraphLayout(proj, { compact: false });

    // ArrowRight follows outgoing edge
    expect(resolveGraphKeyboardNavTarget(layout, proj, g, derived, "g-a", "right")).toBe("d-join");
    expect(resolveGraphKeyboardNavTarget(layout, proj, g, derived, "d-join", "right")).toBeNull();

    // ArrowLeft follows incoming edge
    const leftFromJoin = resolveGraphKeyboardNavTarget(layout, proj, g, derived, "d-join", "left");
    expect(["g-a", "g-b"]).toContain(leftFromJoin);

    // ArrowDown / ArrowUp move within the same layout column (including down into standalone shelf)
    const pos = new Map(layout.nodes.map((n) => [n.id, n]));
    const posA = pos.get("g-a");
    const posB = pos.get("g-b");
    if (!posA || !posB) {
      throw new Error("Expected g-a and g-b positions");
    }
    expect(posA.x).toBe(posB.x);
    const [topGateId, bottomGateId] = posA.y < posB.y ? ["g-a", "g-b"] : ["g-b", "g-a"];

    expect(resolveGraphKeyboardNavTarget(layout, proj, g, derived, topGateId, "down")).toBe(
      bottomGateId,
    );
    expect(resolveGraphKeyboardNavTarget(layout, proj, g, derived, bottomGateId, "up")).toBe(
      topGateId,
    );
    expect(resolveGraphKeyboardNavTarget(layout, proj, g, derived, topGateId, "up")).toBeNull();
    expect(resolveGraphKeyboardNavTarget(layout, proj, g, derived, bottomGateId, "down")).toBe(
      "s-left",
    );
    expect(resolveGraphKeyboardNavTarget(layout, proj, g, derived, "s-left", "up")).toBe(
      bottomGateId,
    );

    // Standalone shelf horizontal navigation
    expect(resolveGraphKeyboardNavTarget(layout, proj, g, derived, "s-left", "right")).toBe(
      "s-right",
    );
    expect(resolveGraphKeyboardNavTarget(layout, proj, g, derived, "s-right", "left")).toBe(
      "s-left",
    );
    expect(resolveGraphKeyboardNavTarget(layout, proj, g, derived, "s-left", "left")).toBeNull();
    expect(resolveGraphKeyboardNavTarget(layout, proj, g, derived, "s-right", "right")).toBeNull();

    // Unknown node returns null
    expect(resolveGraphKeyboardNavTarget(layout, proj, g, derived, "missing", "right")).toBeNull();
  });

  it("handles empty projections, deterministic shelf tie-breaking, and incoming non-depends_on navigation", () => {
    const empty = createEmptyGraph();
    const emptyDerived = unwrap(deriveGraphState(empty, TODAY));
    const emptyProj = buildProjection(empty, emptyDerived);
    const emptyLayout = computeGraphLayout(emptyProj, { compact: false });

    expect(emptyLayout).toEqual({
      nodes: [],
      connectedBounds: { width: 0, height: 0 },
      shelfOriginY: null,
      bounds: { width: 0, height: 0 },
    });

    // Shelf ordering: gate -> deliverable -> task, P0 -> P3, case-insensitive title, id
    let g = createEmptyGraph();
    g = unwrapGraph(createTask(g, { id: "t-2", title: "beta", priority: "P2" }, CTX));
    g = unwrapGraph(createTask(g, { id: "t-1", title: "Alpha", priority: "P2" }, CTX));
    g = unwrapGraph(createDeliverable(g, { id: "d-1", title: "Cabinetry", priority: "P1" }, CTX));
    g = unwrapGraph(createGate(g, { id: "g-1", title: "Inspection" }, CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const proj = buildProjection(g, derived, { showStandalone: true });
    const shelfLayout = computeGraphLayout(proj, { compact: false });
    expect(shelfLayout.nodes.map((n) => n.id)).toEqual(["g-1", "d-1", "t-1", "t-2"]);

    // Deliverable ArrowLeft navigates to its incoming FULFILLS task
    let g2 = createEmptyGraph();
    g2 = unwrapGraph(
      createDeliverable(g2, { id: "d-bath", title: "Bath Vanity", priority: "P1" }, CTX),
    );
    g2 = unwrapGraph(createTask(g2, { id: "t-vanity", title: "Install Vanity" }, CTX));
    g2 = unwrapGraph(addFulfillsEdge(g2, "t-vanity", "d-bath", CTX));
    const derived2 = unwrap(deriveGraphState(g2, TODAY));
    const proj2 = buildProjection(g2, derived2);
    const layout2 = computeGraphLayout(proj2, { compact: false });
    expect(resolveGraphKeyboardNavTarget(layout2, proj2, g2, derived2, "d-bath", "left")).toBe(
      "t-vanity",
    );
  });

  it("never jumps ArrowLeft on an inherited-blocked Task to an already-resolved prerequisite when Show Resolved is ON", () => {
    let g = createEmptyGraph();
    // Completed prerequisite chain on the far left (x < t-install.x)
    g = unwrapGraph(
      createGate(g, { id: "g-done-pre", title: "Old Permit Cleared", status: "unlocked" }, CTX),
    );
    g = unwrapGraph(
      createTask(g, { id: "t-done-pre", title: "Measure Bathroom", status: "done" }, CTX),
    );
    // Real unresolved blocker
    g = unwrapGraph(createTask(g, { id: "t-open-pre", title: "Approve Glazing Quote" }, CTX));
    // Relaying Deliverable blocked by t-open-pre (and linked to already-done t-done-pre)
    g = unwrapGraph(
      createDeliverable(g, { id: "d-shower-res", title: "Shower Enclosure", priority: "P1" }, CTX),
    );
    g = unwrapGraph(createTask(g, { id: "t-install-res", title: "Install Shower Enclosure" }, CTX));

    g = unwrapGraph(addDependsOnEdge(g, "t-done-pre", "g-done-pre", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-shower-res", "t-done-pre", CTX));
    g = unwrapGraph(addDependsOnEdge(g, "d-shower-res", "t-open-pre", CTX));
    g = unwrapGraph(addFulfillsEdge(g, "t-install-res", "d-shower-res", CTX));

    const derived = unwrap(deriveGraphState(g, TODAY));
    const proj = buildProjection(g, derived, { includeResolved: true });
    const layout = computeGraphLayout(proj, { compact: false });

    // Even though t-done-pre is visible (Show Resolved ON), ArrowLeft jumps strictly to unresolved t-open-pre
    const leftTarget = resolveGraphKeyboardNavTarget(
      layout,
      proj,
      g,
      derived,
      "t-install-res",
      "left",
    );
    expect(leftTarget).toBe("t-open-pre");
    expect(leftTarget).not.toBe("t-done-pre");
    expect(leftTarget).not.toBe("g-done-pre");

    // If the only unresolved blocker is hidden while the resolved prerequisite remains visible, ArrowLeft returns null
    const projOnlyResolved = buildProjection(g, derived, {
      includeResolved: true,
      includeIds: new Set(["g-done-pre", "t-done-pre", "d-shower-res", "t-install-res"]),
    });
    const layoutOnlyResolved = computeGraphLayout(projOnlyResolved, { compact: false });
    expect(
      resolveGraphKeyboardNavTarget(
        layoutOnlyResolved,
        projOnlyResolved,
        g,
        derived,
        "t-install-res",
        "left",
      ),
    ).toBeNull();
  });
});

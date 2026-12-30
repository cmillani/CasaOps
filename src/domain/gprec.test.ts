import { describe, expect, it } from "vitest";
import {
  buildPrecedenceGraph,
  checkContainmentConsistency,
  checkForestCycles,
  computeInheritDescendants,
  detectPrecedenceCycle,
  getEffectiveUnresolvedDependencySources,
  topologicalSortPrecedence,
} from "./gprec";
import { buildGraphIndex, createEmptyGraph } from "./graph";
import type { CasaOpsGraph, Deliverable, Gate, Space, Task } from "./types";

const NOW = "2026-04-01T12:00:00Z";

function makeSpace(id: string, overrides: Partial<Space> = {}): Space {
  return {
    id,
    title: `Space ${id}`,
    description: "",
    parent_id: null,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeGate(id: string, overrides: Partial<Gate> = {}): Gate {
  return {
    id,
    title: `Gate ${id}`,
    description: "",
    parent_id: null,
    status: "locked",
    unlock_date: null,
    ball_in_court: "none",
    follow_up_date: null,
    priority: null,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeDeliverable(id: string, overrides: Partial<Deliverable> = {}): Deliverable {
  return {
    id,
    title: `Deliverable ${id}`,
    description: "",
    status: "planned",
    priority: "P2",
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeTask(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: `Task ${id}`,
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

function withGraph(patch: {
  spaces?: Record<string, Space>;
  gates?: Record<string, Gate>;
  deliverables?: Record<string, Deliverable>;
  tasks?: Record<string, Task>;
  depends_on?: readonly { from_id: string; to_id: string }[];
  fulfills?: readonly { task_id: string; deliverable_id: string }[];
  advances?: readonly { task_id: string; gate_id: string }[];
}): CasaOpsGraph {
  const base = createEmptyGraph();
  return {
    ...base,
    spaces: patch.spaces ?? base.spaces,
    gates: patch.gates ?? base.gates,
    deliverables: patch.deliverables ?? base.deliverables,
    tasks: patch.tasks ?? base.tasks,
    edges: {
      ...base.edges,
      depends_on: patch.depends_on ?? base.edges.depends_on,
      fulfills: patch.fulfills ?? base.edges.fulfills,
      advances: patch.advances ?? base.edges.advances,
    },
  };
}

describe("checkForestCycles (AC-3)", () => {
  it("returns no errors for an empty graph and valid multi-level forests", () => {
    expect(checkForestCycles(createEmptyGraph())).toEqual([]);

    const graph = withGraph({
      spaces: {
        S_ROOT: makeSpace("S_ROOT"),
        S_CHILD: makeSpace("S_CHILD", { parent_id: "S_ROOT" }),
        S_GRAND: makeSpace("S_GRAND", { parent_id: "S_CHILD" }),
      },
      tasks: {
        T_ROOT: makeTask("T_ROOT"),
        T_CHILD: makeTask("T_CHILD", { parent_id: "T_ROOT" }),
      },
      gates: {
        G_ROOT: makeGate("G_ROOT"),
        G_CHILD: makeGate("G_CHILD", { parent_id: "G_ROOT" }),
      },
    });

    expect(checkForestCycles(graph)).toEqual([]);
  });

  it("detects self-parenting independently in Space, Task, and Gate forests", () => {
    const graph = withGraph({
      spaces: {
        S1: makeSpace("S1", { parent_id: "S1" }),
      },
      tasks: {
        T1: makeTask("T1", { parent_id: "T1" }),
      },
      gates: {
        G1: makeGate("G1", { parent_id: "G1" }),
      },
    });

    const errors = checkForestCycles(graph);
    expect(errors).toHaveLength(3);
    expect(
      errors.map((e) => ({
        kind: e.kind,
        entity_type: e.entity_type,
        node_id: e.node_id,
        cycle_node_ids: e.cycle_node_ids,
      })),
    ).toEqual([
      { kind: "self_reference", entity_type: "space", node_id: "S1", cycle_node_ids: ["S1", "S1"] },
      { kind: "self_reference", entity_type: "task", node_id: "T1", cycle_node_ids: ["T1", "T1"] },
      { kind: "self_reference", entity_type: "gate", node_id: "G1", cycle_node_ids: ["G1", "G1"] },
    ]);
  });

  it("reports multi-hop forest cycles once with closed loop starting at lexicographically smallest ID", () => {
    const graph = withGraph({
      spaces: {
        S_0: makeSpace("S_0", { parent_id: "S_C" }),
        S_C: makeSpace("S_C", { parent_id: "S_A" }),
        S_A: makeSpace("S_A", { parent_id: "S_B" }),
        S_B: makeSpace("S_B", { parent_id: "S_C" }),
      },
      tasks: {
        T_2: makeTask("T_2", { parent_id: "T_1" }),
        T_1: makeTask("T_1", { parent_id: "T_2" }),
      },
      gates: {
        G_Z: makeGate("G_Z", { parent_id: "G_M" }),
        G_M: makeGate("G_M", { parent_id: "G_A" }),
        G_A: makeGate("G_A", { parent_id: "G_Z" }),
      },
    });

    const errors = checkForestCycles(graph);
    expect(errors).toHaveLength(3);
    expect(errors[0]).toMatchObject({
      kind: "cycle",
      entity_type: "space",
      node_id: "S_A",
      cycle_node_ids: ["S_A", "S_B", "S_C", "S_A"],
    });
    expect(errors[1]).toMatchObject({
      kind: "cycle",
      entity_type: "task",
      node_id: "T_1",
      cycle_node_ids: ["T_1", "T_2", "T_1"],
    });
    expect(errors[2]).toMatchObject({
      kind: "cycle",
      entity_type: "gate",
      node_id: "G_A",
      cycle_node_ids: ["G_A", "G_Z", "G_M", "G_A"],
    });
  });

  it("handles tails leading into self-loops and sorts multiple cycles canonically", () => {
    const graph = withGraph({
      tasks: {
        T_A: makeTask("T_A", { parent_id: "T_Z" }),
        T_Z: makeTask("T_Z", { parent_id: "T_Z" }),
        T_B: makeTask("T_B", { parent_id: "T_B" }),
      },
    });

    const errors = checkForestCycles(graph);
    expect(
      errors.map((e) => ({ kind: e.kind, node_id: e.node_id, cycle_node_ids: e.cycle_node_ids })),
    ).toEqual([
      { kind: "self_reference", node_id: "T_B", cycle_node_ids: ["T_B", "T_B"] },
      { kind: "self_reference", node_id: "T_Z", cycle_node_ids: ["T_Z", "T_Z"] },
    ]);
  });

  it("ignores dangling and cross-type parent_id links for fault tolerance", () => {
    const graph = withGraph({
      spaces: {
        S1: makeSpace("S1", { parent_id: "T1" }),
        S2: makeSpace("S2", { parent_id: "MISSING_SPACE" }),
      },
      tasks: {
        T1: makeTask("T1", { parent_id: "S1" }),
      },
      gates: {
        G1: makeGate("G1", { parent_id: "NON_EXISTENT" }),
      },
    });

    expect(checkForestCycles(graph)).toEqual([]);
  });
});

describe("computeInheritDescendants", () => {
  it("computes multi-hop via_path for Deliverable and Task roots in deterministic BFS order", () => {
    const graph = withGraph({
      deliverables: {
        D1: makeDeliverable("D1"),
      },
      tasks: {
        T_B: makeTask("T_B"),
        T_A: makeTask("T_A"),
        T_A1: makeTask("T_A1", { parent_id: "T_A" }),
        T_A2: makeTask("T_A2", { parent_id: "T_A" }),
        T_A1_SUB: makeTask("T_A1_SUB", { parent_id: "T_A1" }),
      },
      fulfills: [
        { task_id: "T_B", deliverable_id: "D1" },
        { task_id: "T_A", deliverable_id: "D1" },
      ],
    });
    const index = buildGraphIndex(graph);

    expect(computeInheritDescendants(graph, index, "D1")).toEqual([
      { task_id: "T_A", via_path: ["D1"] },
      { task_id: "T_B", via_path: ["D1"] },
      { task_id: "T_A1", via_path: ["D1", "T_A"] },
      { task_id: "T_A2", via_path: ["D1", "T_A"] },
      { task_id: "T_A1_SUB", via_path: ["D1", "T_A", "T_A1"] },
    ]);

    expect(computeInheritDescendants(graph, index, "T_A")).toEqual([
      { task_id: "T_A1", via_path: ["T_A"] },
      { task_id: "T_A2", via_path: ["T_A"] },
      { task_id: "T_A1_SUB", via_path: ["T_A", "T_A1"] },
    ]);
  });

  it("deduplicates tasks that both directly fulfill a Deliverable and are child of another fulfilling task", () => {
    const graph = withGraph({
      deliverables: { D1: makeDeliverable("D1") },
      tasks: {
        T_PARENT: makeTask("T_PARENT"),
        T_CHILD: makeTask("T_CHILD", { parent_id: "T_PARENT" }),
      },
      fulfills: [
        { task_id: "T_PARENT", deliverable_id: "D1" },
        { task_id: "T_CHILD", deliverable_id: "D1" },
      ],
    });
    const index = buildGraphIndex(graph);

    expect(computeInheritDescendants(graph, index, "D1")).toEqual([
      { task_id: "T_CHILD", via_path: ["D1"] },
      { task_id: "T_PARENT", via_path: ["D1"] },
    ]);
  });

  it("returns empty array for Gates, non-blockable entities, and unknown IDs", () => {
    const graph = withGraph({
      spaces: { S1: makeSpace("S1") },
      gates: {
        G_PARENT: makeGate("G_PARENT"),
        G_CHILD: makeGate("G_CHILD", { parent_id: "G_PARENT" }),
      },
      tasks: {
        T_ADV: makeTask("T_ADV"),
      },
      advances: [{ task_id: "T_ADV", gate_id: "G_PARENT" }],
    });
    const index = buildGraphIndex(graph);

    expect(computeInheritDescendants(graph, index, "G_PARENT")).toEqual([]);
    expect(computeInheritDescendants(graph, index, "S1")).toEqual([]);
    expect(computeInheritDescendants(graph, index, "UNKNOWN")).toEqual([]);
  });

  it("terminates safely on malformed Task forest cycles and ignores dangling fulfills task IDs", () => {
    const graph = withGraph({
      deliverables: { D1: makeDeliverable("D1") },
      tasks: {
        T1: makeTask("T1", { parent_id: "T2" }),
        T2: makeTask("T2", { parent_id: "T1" }),
        T_SELF: makeTask("T_SELF", { parent_id: "T_SELF" }),
      },
      fulfills: [
        { task_id: "T1", deliverable_id: "D1" },
        { task_id: "GHOST_TASK", deliverable_id: "D1" },
      ],
    });
    const index = buildGraphIndex(graph);

    expect(computeInheritDescendants(graph, index, "T1")).toEqual([
      { task_id: "T2", via_path: ["T1"] },
    ]);
    expect(computeInheritDescendants(graph, index, "T_SELF")).toEqual([]);
    expect(computeInheritDescendants(graph, index, "D1")).toEqual([
      { task_id: "T1", via_path: ["D1"] },
      { task_id: "T2", via_path: ["D1", "T1"] },
    ]);
  });
});

describe("buildPrecedenceGraph", () => {
  it("constructs all 6 relation types with deterministic sorting and skips invalid endpoints", () => {
    const graph = withGraph({
      spaces: { S1: makeSpace("S1") },
      gates: {
        G_PARENT: makeGate("G_PARENT"),
        G_CHILD: makeGate("G_CHILD", { parent_id: "G_PARENT" }),
      },
      deliverables: {
        D1: makeDeliverable("D1"),
      },
      tasks: {
        T_ADV: makeTask("T_ADV"),
        T_PARENT: makeTask("T_PARENT"),
        T_CHILD: makeTask("T_CHILD", { parent_id: "T_PARENT" }),
      },
      depends_on: [
        { from_id: "D1", to_id: "G_PARENT" },
        { from_id: "D1", to_id: "G_PARENT" }, // duplicate in malformed graph
        { from_id: "D1", to_id: "S1" }, // invalid non-blockable target
        { from_id: "GHOST", to_id: "G_PARENT" }, // dangling source
      ],
      fulfills: [
        { task_id: "T_PARENT", deliverable_id: "D1" },
        { task_id: "GHOST", deliverable_id: "D1" },
      ],
      advances: [
        { task_id: "T_ADV", gate_id: "G_CHILD" },
        { task_id: "T_ADV", gate_id: "GHOST_GATE" },
      ],
    });

    const gprec = buildPrecedenceGraph(graph);
    expect(gprec.nodes).toEqual(["D1", "G_CHILD", "G_PARENT", "T_ADV", "T_CHILD", "T_PARENT"]);

    // G_PARENT -> D1 (depends_on), G_PARENT -> T_PARENT (inherited_blocking), G_PARENT -> T_CHILD (inherited_blocking)
    expect(gprec.outgoing.get("G_PARENT")).toEqual([
      { from_id: "G_PARENT", to_id: "D1", relation: "depends_on", via_path: [] },
      {
        from_id: "G_PARENT",
        to_id: "T_CHILD",
        relation: "inherited_blocking",
        via_path: ["D1", "T_PARENT"],
      },
      {
        from_id: "G_PARENT",
        to_id: "T_PARENT",
        relation: "inherited_blocking",
        via_path: ["D1"],
      },
    ]);

    expect(gprec.outgoing.get("T_CHILD")).toEqual([
      { from_id: "T_CHILD", to_id: "T_PARENT", relation: "task_parent_of", via_path: [] },
    ]);
    expect(gprec.outgoing.get("T_PARENT")).toEqual([
      { from_id: "T_PARENT", to_id: "D1", relation: "fulfills", via_path: [] },
    ]);
    expect(gprec.outgoing.get("G_CHILD")).toEqual([
      { from_id: "G_CHILD", to_id: "G_PARENT", relation: "gate_parent_of", via_path: [] },
    ]);
    expect(gprec.outgoing.get("T_ADV")).toEqual([
      { from_id: "T_ADV", to_id: "G_CHILD", relation: "advances", via_path: [] },
    ]);
    expect(gprec.incoming.get("D1")).toEqual([
      { from_id: "G_PARENT", to_id: "D1", relation: "depends_on", via_path: [] },
      { from_id: "T_PARENT", to_id: "D1", relation: "fulfills", via_path: [] },
    ]);
  });

  it("sorts parallel edges between the same pair by relation and via_path", () => {
    const graph = withGraph({
      deliverables: {
        D_A: makeDeliverable("D_A"),
        D_B: makeDeliverable("D_B"),
      },
      tasks: {
        T_SHARED: makeTask("T_SHARED"),
        T_BLOCKER: makeTask("T_BLOCKER"),
      },
      fulfills: [
        { task_id: "T_SHARED", deliverable_id: "D_B" },
        { task_id: "T_SHARED", deliverable_id: "D_A" },
      ],
      depends_on: [
        { from_id: "D_B", to_id: "T_BLOCKER" },
        { from_id: "D_A", to_id: "T_BLOCKER" },
        { from_id: "T_SHARED", to_id: "T_BLOCKER" },
      ],
    });

    const gprec = buildPrecedenceGraph(graph, buildGraphIndex(graph));
    expect(gprec.incoming.get("T_SHARED")).toEqual([
      { from_id: "T_BLOCKER", to_id: "T_SHARED", relation: "depends_on", via_path: [] },
      {
        from_id: "T_BLOCKER",
        to_id: "T_SHARED",
        relation: "inherited_blocking",
        via_path: ["D_A"],
      },
      {
        from_id: "T_BLOCKER",
        to_id: "T_SHARED",
        relation: "inherited_blocking",
        via_path: ["D_B"],
      },
    ]);
  });
});

describe("detectPrecedenceCycle (AC-4)", () => {
  it("returns null on a valid acyclic graph with diamonds and inheritance", () => {
    const graph = withGraph({
      gates: {
        G_PLAN: makeGate("G_PLAN", { title: "Architectural Plan" }),
      },
      deliverables: {
        D_SHOWER: makeDeliverable("D_SHOWER", { title: "Shower Enclosure" }),
      },
      tasks: {
        T_PREP: makeTask("T_PREP", { title: "Prep Wall" }),
        T_INSTALL: makeTask("T_INSTALL", { title: "Install Glass" }),
        T_SEAL: makeTask("T_SEAL", { title: "Seal Edges", parent_id: "T_INSTALL" }),
      },
      depends_on: [
        { from_id: "D_SHOWER", to_id: "G_PLAN" },
        { from_id: "T_INSTALL", to_id: "T_PREP" },
      ],
      fulfills: [{ task_id: "T_INSTALL", deliverable_id: "D_SHOWER" }],
    });

    const gprec = buildPrecedenceGraph(graph);
    expect(detectPrecedenceCycle(graph, gprec)).toBeNull();
  });

  it("detects direct DEPENDS_ON cycles with existing_precedence_conflict hint", () => {
    const graph = withGraph({
      tasks: {
        T1: makeTask("T1", { title: "Pour Slab" }),
        T2: makeTask("T2", { title: "Cure Concrete" }),
        T3: makeTask("T3", { title: "Lay Tile" }),
      },
      depends_on: [
        { from_id: "T2", to_id: "T1" },
        { from_id: "T3", to_id: "T2" },
        { from_id: "T1", to_id: "T3" },
      ],
    });

    const diag = detectPrecedenceCycle(graph, buildPrecedenceGraph(graph));
    expect(diag).not.toBeNull();
    expect(diag?.hint_code).toBe("existing_precedence_conflict");
    expect(diag?.steps).toEqual([
      { from_id: "T1", to_id: "T2", relation: "depends_on", via_path: [] },
      { from_id: "T2", to_id: "T3", relation: "depends_on", via_path: [] },
      { from_id: "T3", to_id: "T1", relation: "depends_on", via_path: [] },
    ]);
    expect(diag?.steps[diag.steps.length - 1]?.to_id).toBe(diag?.steps[0]?.from_id);
    expect(diag?.message).toContain("Pour Slab");
    expect(diag?.message).toContain("Cure Concrete");
    expect(diag?.message).toContain("Lay Tile");
  });

  it("detects 1-step inherited-blocking self-loop (T --FULFILLS--> D --DEPENDS_ON--> T)", () => {
    const graph = withGraph({
      deliverables: {
        D_SHOWER: makeDeliverable("D_SHOWER", { title: "Shower Glass" }),
      },
      tasks: {
        T_MEASURE: makeTask("T_MEASURE", { title: "Measure Opening" }),
      },
      fulfills: [{ task_id: "T_MEASURE", deliverable_id: "D_SHOWER" }],
      depends_on: [{ from_id: "D_SHOWER", to_id: "T_MEASURE" }],
    });

    const diag = detectPrecedenceCycle(graph, buildPrecedenceGraph(graph));
    expect(diag).not.toBeNull();
    expect(diag?.steps).toEqual([
      {
        from_id: "T_MEASURE",
        to_id: "T_MEASURE",
        relation: "inherited_blocking",
        via_path: ["D_SHOWER"],
      },
    ]);
    expect(diag?.hint_code).toBe("use_depends_on_instead_of_fulfills");
    expect(diag?.message).toContain("Measure Opening");
    expect(diag?.message).toContain("Shower Glass");
  });

  it("detects multi-hop via_path Task PARENT_OF cycle with use_depends_on_instead_of_parent_of hint", () => {
    const graph = withGraph({
      tasks: {
        T_PARENT: makeTask("T_PARENT", { title: "Paint Living Room" }),
        T_CHILD: makeTask("T_CHILD", { title: "Prime Walls", parent_id: "T_PARENT" }),
        T_GRAND: makeTask("T_GRAND", { title: "Mask Baseboards", parent_id: "T_CHILD" }),
      },
      depends_on: [{ from_id: "T_PARENT", to_id: "T_GRAND" }],
    });

    const diag = detectPrecedenceCycle(graph, buildPrecedenceGraph(graph));
    expect(diag).not.toBeNull();
    expect(diag?.hint_code).toBe("use_depends_on_instead_of_parent_of");
    expect(diag?.steps).toEqual([
      {
        from_id: "T_GRAND",
        to_id: "T_GRAND",
        relation: "inherited_blocking",
        via_path: ["T_PARENT", "T_CHILD"],
      },
    ]);
    expect(diag?.message).toContain("Mask Baseboards");
    expect(diag?.message).toContain("Paint Living Room");
    expect(diag?.message).toContain("Prime Walls");
  });

  it("detects multi-step cycle involving task_parent_of with use_depends_on_instead_of_parent_of hint", () => {
    const graph = withGraph({
      tasks: {
        T_A_CHILD: makeTask("T_A_CHILD", { title: "Install Fixtures", parent_id: "T_B_PARENT" }),
        T_B_PARENT: makeTask("T_B_PARENT", { title: "Electrical Rough-In" }),
        T_C_OTHER: makeTask("T_C_OTHER", { title: "Inspection" }),
      },
      depends_on: [
        { from_id: "T_C_OTHER", to_id: "T_B_PARENT" },
        { from_id: "T_A_CHILD", to_id: "T_C_OTHER" },
      ],
    });

    const diag = detectPrecedenceCycle(graph, buildPrecedenceGraph(graph));
    expect(diag).not.toBeNull();
    expect(diag?.hint_code).toBe("use_depends_on_instead_of_parent_of");
    expect(diag?.steps[diag.steps.length - 1]?.to_id).toBe(diag?.steps[0]?.from_id);
    expect(diag?.steps.some((s) => s.relation === "task_parent_of")).toBe(true);
  });

  it("detects shared-FULFILLS deadlock with use_depends_on_instead_of_fulfills hint", () => {
    const graph = withGraph({
      deliverables: {
        D1: makeDeliverable("D1", { title: "Kitchen Counters" }),
        D2: makeDeliverable("D2", { title: "Backsplash Tile" }),
      },
      tasks: {
        T_SHARED: makeTask("T_SHARED", { title: "Seal Counter & Tile" }),
      },
      fulfills: [
        { task_id: "T_SHARED", deliverable_id: "D1" },
        { task_id: "T_SHARED", deliverable_id: "D2" },
      ],
      depends_on: [
        { from_id: "D2", to_id: "D1" },
        { from_id: "D1", to_id: "D2" },
      ],
    });

    const diag = detectPrecedenceCycle(graph, buildPrecedenceGraph(graph));
    expect(diag).not.toBeNull();
    // D1 <-> D2 direct depends_on deadlock (or through T_SHARED)
    expect(diag?.steps[diag.steps.length - 1]?.to_id).toBe(diag?.steps[0]?.from_id);

    // Asymmetric shared-FULFILLS deadlock where T_SHARED fulfills D1 and D2, and D2 depends on D1:
    // T_SHARED -> D1 (fulfills) -> T_SHARED (inherited_blocking via [D2])
    const sharedDeadlock = withGraph({
      deliverables: {
        D1: makeDeliverable("D1", { title: "Kitchen Counters" }),
        D2: makeDeliverable("D2", { title: "Backsplash Tile" }),
      },
      tasks: {
        T_SHARED: makeTask("T_SHARED", { title: "Seal Counter & Tile" }),
      },
      fulfills: [
        { task_id: "T_SHARED", deliverable_id: "D1" },
        { task_id: "T_SHARED", deliverable_id: "D2" },
      ],
      depends_on: [{ from_id: "D2", to_id: "D1" }],
    });

    const sharedDiag = detectPrecedenceCycle(sharedDeadlock, buildPrecedenceGraph(sharedDeadlock));
    expect(sharedDiag).not.toBeNull();
    expect(sharedDiag?.hint_code).toBe("use_depends_on_instead_of_fulfills");
    expect(sharedDiag?.steps).toEqual([
      {
        from_id: "D1",
        to_id: "T_SHARED",
        relation: "inherited_blocking",
        via_path: ["D2"],
      },
      {
        from_id: "T_SHARED",
        to_id: "D1",
        relation: "fulfills",
        via_path: [],
      },
    ]);
  });

  it("prioritizes use_depends_on_instead_of_fulfills over task_parent_of when Deliverable bridge is present", () => {
    const graph = withGraph({
      deliverables: {
        D1: makeDeliverable("D1", { title: "Cabinetry" }),
      },
      tasks: {
        T_PARENT: makeTask("T_PARENT", { title: "Install Cabinets" }),
        T_CHILD: makeTask("T_CHILD", { title: "Level Base", parent_id: "T_PARENT" }),
      },
      fulfills: [{ task_id: "T_PARENT", deliverable_id: "D1" }],
      depends_on: [{ from_id: "D1", to_id: "T_CHILD" }],
    });

    const diag = detectPrecedenceCycle(graph, buildPrecedenceGraph(graph));
    expect(diag).not.toBeNull();
    expect(diag?.hint_code).toBe("use_depends_on_instead_of_fulfills");
    expect(diag?.steps).toEqual([
      {
        from_id: "T_CHILD",
        to_id: "T_CHILD",
        relation: "inherited_blocking",
        via_path: ["D1", "T_PARENT"],
      },
    ]);
  });

  it("detects ADVANCES loop with existing_precedence_conflict hint", () => {
    const graph = withGraph({
      gates: {
        G_FIBER: makeGate("G_FIBER", { title: "Fiber Active" }),
      },
      tasks: {
        T_TICKET: makeTask("T_TICKET", { title: "Open ISP Ticket" }),
      },
      advances: [{ task_id: "T_TICKET", gate_id: "G_FIBER" }],
      depends_on: [{ from_id: "T_TICKET", to_id: "G_FIBER" }],
    });

    const diag = detectPrecedenceCycle(graph, buildPrecedenceGraph(graph));
    expect(diag).not.toBeNull();
    expect(diag?.hint_code).toBe("existing_precedence_conflict");
    expect(diag?.steps).toEqual([
      { from_id: "G_FIBER", to_id: "T_TICKET", relation: "depends_on", via_path: [] },
      { from_id: "T_TICKET", to_id: "G_FIBER", relation: "advances", via_path: [] },
    ]);
    expect(diag?.message).toContain("Fiber Active");
    expect(diag?.message).toContain("Open ISP Ticket");
  });

  it("detects Gate PARENT_OF + DEPENDS_ON cycle and handles empty titles gracefully", () => {
    const graph = withGraph({
      gates: {
        G_CHILD: makeGate("G_CHILD", { title: "", parent_id: "G_PARENT" }),
        G_PARENT: makeGate("G_PARENT", { title: "Master Permit" }),
      },
      depends_on: [{ from_id: "G_CHILD", to_id: "G_PARENT" }],
    });

    const diag = detectPrecedenceCycle(graph, buildPrecedenceGraph(graph));
    expect(diag).not.toBeNull();
    expect(diag?.hint_code).toBe("existing_precedence_conflict");
    expect(diag?.message).toContain("G_CHILD");
    expect(diag?.message).toContain("Master Permit");
  });
  it("detects direct 1-step self-loop with empty via_path", () => {
    const graph = withGraph({
      tasks: {
        T_LOOP: makeTask("T_LOOP", { title: "Self Dependent Task" }),
      },
      depends_on: [{ from_id: "T_LOOP", to_id: "T_LOOP" }],
    });

    const diag = detectPrecedenceCycle(graph, buildPrecedenceGraph(graph));
    expect(diag).not.toBeNull();
    expect(diag?.hint_code).toBe("existing_precedence_conflict");
    expect(diag?.steps).toEqual([
      { from_id: "T_LOOP", to_id: "T_LOOP", relation: "depends_on", via_path: [] },
    ]);
    expect(diag?.message).toContain("Self Dependent Task");
  });
});

describe("topologicalSortPrecedence", () => {
  it("returns empty array for an empty graph", () => {
    const gprec = buildPrecedenceGraph(createEmptyGraph());
    expect(topologicalSortPrecedence(gprec)).toEqual([]);
  });

  it("returns canonical lexicographically smallest topological order for acyclic graphs including parallel edges", () => {
    const dag = withGraph({
      gates: {
        G_A: makeGate("G_A"),
      },
      deliverables: {
        D_B: makeDeliverable("D_B"),
      },
      tasks: {
        T_C: makeTask("T_C"),
        T_A: makeTask("T_A"),
      },
      advances: [{ task_id: "T_C", gate_id: "G_A" }],
      depends_on: [
        { from_id: "G_A", to_id: "T_C" }, // parallel edge T_C -> G_A alongside advances
        { from_id: "D_B", to_id: "G_A" },
      ],
    });

    const gprec = buildPrecedenceGraph(dag);
    expect(topologicalSortPrecedence(gprec)).toEqual(["T_A", "T_C", "G_A", "D_B"]);

    const selfLoopGraph = withGraph({
      deliverables: { D_B: makeDeliverable("D_B") },
      tasks: { T_C: makeTask("T_C") },
      fulfills: [{ task_id: "T_C", deliverable_id: "D_B" }],
      depends_on: [{ from_id: "D_B", to_id: "T_C" }],
    });
    expect(topologicalSortPrecedence(buildPrecedenceGraph(selfLoopGraph))).toBeNull();
  });

  it("returns null on direct cycles and self-loops", () => {
    const cyclic = withGraph({
      tasks: {
        T1: makeTask("T1"),
        T2: makeTask("T2"),
      },
      depends_on: [
        { from_id: "T1", to_id: "T2" },
        { from_id: "T2", to_id: "T1" },
      ],
    });
    expect(topologicalSortPrecedence(buildPrecedenceGraph(cyclic))).toBeNull();
  });
});

describe("checkContainmentConsistency", () => {
  it("returns no violations for consistent graphs including canceled children and done nodes with open DEPENDS_ON", () => {
    const graph = withGraph({
      gates: {
        G_PARENT: makeGate("G_PARENT", { status: "unlocked" }),
        G_CHILD: makeGate("G_CHILD", { status: "unlocked", parent_id: "G_PARENT" }),
        G_OPEN_DEP: makeGate("G_OPEN_DEP", { status: "locked" }),
      },
      deliverables: {
        D_DONE: makeDeliverable("D_DONE", { status: "done" }),
        D_CANCELED: makeDeliverable("D_CANCELED", { status: "canceled" }),
      },
      tasks: {
        T_ADV_OPEN: makeTask("T_ADV_OPEN", { status: "todo" }),
        T_FULFILL_DONE: makeTask("T_FULFILL_DONE", { status: "done" }),
        T_FULFILL_CANCELED: makeTask("T_FULFILL_CANCELED", { status: "canceled" }),
        T_FULFILL_OPEN_ON_CANCELED_D: makeTask("T_FULFILL_OPEN_ON_CANCELED_D", { status: "todo" }),
        T_PARENT_DONE: makeTask("T_PARENT_DONE", { status: "done" }),
        T_CHILD_DONE: makeTask("T_CHILD_DONE", { status: "done", parent_id: "T_PARENT_DONE" }),
        T_CHILD_CANCELED: makeTask("T_CHILD_CANCELED", {
          status: "canceled",
          parent_id: "T_PARENT_DONE",
        }),
        T_PARENT_CANCELED: makeTask("T_PARENT_CANCELED", { status: "canceled" }),
        T_CHILD_OF_CANCELED: makeTask("T_CHILD_OF_CANCELED", {
          status: "in_progress",
          parent_id: "T_PARENT_CANCELED",
        }),
      },
      advances: [{ task_id: "T_ADV_OPEN", gate_id: "G_PARENT" }],
      fulfills: [
        { task_id: "T_FULFILL_DONE", deliverable_id: "D_DONE" },
        { task_id: "T_FULFILL_CANCELED", deliverable_id: "D_DONE" },
        { task_id: "T_FULFILL_OPEN_ON_CANCELED_D", deliverable_id: "D_CANCELED" },
      ],
      depends_on: [{ from_id: "D_DONE", to_id: "G_OPEN_DEP" }],
    });

    expect(checkContainmentConsistency(graph)).toEqual([]);
  });

  it("reports violations for done Tasks, done Deliverables, and unlocked Gates with unresolved children", () => {
    const graph = withGraph({
      gates: {
        G_PARENT: makeGate("G_PARENT", { status: "unlocked", title: "Permit Bundle" }),
        G_SUB_B: makeGate("G_SUB_B", { status: "locked", parent_id: "G_PARENT" }),
        G_SUB_A: makeGate("G_SUB_A", { status: "locked", parent_id: "G_PARENT" }),
      },
      deliverables: {
        D_DONE: makeDeliverable("D_DONE", { status: "done", title: "Shower" }),
      },
      tasks: {
        T_FULFILL_DEFERRED: makeTask("T_FULFILL_DEFERRED", { status: "deferred" }),
        T_FULFILL_TODO: makeTask("T_FULFILL_TODO", { status: "todo" }),
        T_PARENT: makeTask("T_PARENT", { status: "done", title: "Paint" }),
        T_CHILD_IN_PROGRESS: makeTask("T_CHILD_IN_PROGRESS", {
          status: "in_progress",
          parent_id: "T_PARENT",
        }),
        T_CHILD_DEFERRED: makeTask("T_CHILD_DEFERRED", {
          status: "deferred",
          parent_id: "T_PARENT",
        }),
      },
      fulfills: [
        { task_id: "T_FULFILL_TODO", deliverable_id: "D_DONE" },
        { task_id: "T_FULFILL_DEFERRED", deliverable_id: "D_DONE" },
      ],
    });

    const violations = checkContainmentConsistency(graph, buildGraphIndex(graph));
    expect(violations).toHaveLength(3);
    expect(violations[0]).toMatchObject({
      entity_id: "G_PARENT",
      entity_type: "gate",
      child_ids: ["G_SUB_A", "G_SUB_B"],
    });
    expect(violations[1]).toMatchObject({
      entity_id: "D_DONE",
      entity_type: "deliverable",
      child_ids: ["T_FULFILL_DEFERRED", "T_FULFILL_TODO"],
    });
    expect(violations[2]).toMatchObject({
      entity_id: "T_PARENT",
      entity_type: "task",
      child_ids: ["T_CHILD_DEFERRED", "T_CHILD_IN_PROGRESS"],
    });
  });
});

describe("getEffectiveUnresolvedDependencySources", () => {
  it("resolves direct, Task-ancestor, and multi-hop FULFILLS Deliverable blockers without duplicates", () => {
    const graph = withGraph({
      spaces: { S1: makeSpace("S1") },
      gates: {
        G_LOCKED: makeGate("G_LOCKED", { status: "locked" }),
        G_UNLOCKED: makeGate("G_UNLOCKED", { status: "unlocked" }),
      },
      deliverables: {
        D_A: makeDeliverable("D_A", { status: "planned" }),
        D_B: makeDeliverable("D_B", { status: "in_progress" }),
        D_DONE: makeDeliverable("D_DONE", { status: "done" }),
      },
      tasks: {
        T_BLOCKER_OPEN: makeTask("T_BLOCKER_OPEN", { status: "in_progress" }),
        T_BLOCKER_DONE: makeTask("T_BLOCKER_DONE", { status: "done" }),
        T_BLOCKER_CANCELED: makeTask("T_BLOCKER_CANCELED", { status: "canceled" }),
        T_GRANDPARENT: makeTask("T_GRANDPARENT"),
        T_PARENT: makeTask("T_PARENT", { parent_id: "T_GRANDPARENT" }),
        T_LEAF: makeTask("T_LEAF", { parent_id: "T_PARENT" }),
      },
      fulfills: [
        { task_id: "T_GRANDPARENT", deliverable_id: "D_A" },
        { task_id: "T_LEAF", deliverable_id: "D_B" },
      ],
      depends_on: [
        { from_id: "D_A", to_id: "G_LOCKED" },
        { from_id: "D_A", to_id: "G_UNLOCKED" },
        { from_id: "D_B", to_id: "T_BLOCKER_OPEN" },
        { from_id: "D_B", to_id: "G_LOCKED" }, // overlap with D_A
        { from_id: "T_PARENT", to_id: "D_DONE" },
        { from_id: "T_PARENT", to_id: "T_BLOCKER_DONE" },
        { from_id: "T_LEAF", to_id: "T_BLOCKER_CANCELED" },
        { from_id: "T_LEAF", to_id: "S1" }, // invalid non-blockable target ignored
        { from_id: "T_LEAF", to_id: "MISSING" }, // dangling target ignored
      ],
    });
    const index = buildGraphIndex(graph);

    expect(getEffectiveUnresolvedDependencySources(graph, index, "T_LEAF")).toEqual([
      "G_LOCKED",
      "T_BLOCKER_OPEN",
    ]);
    expect(getEffectiveUnresolvedDependencySources(graph, index, "D_A")).toEqual(["G_LOCKED"]);
    expect(getEffectiveUnresolvedDependencySources(graph, index, "S1")).toEqual([]);
    expect(getEffectiveUnresolvedDependencySources(graph, index, "UNKNOWN")).toEqual([]);
  });

  it("does not inherit blocking across Gate PARENT_OF or ADVANCES", () => {
    const graph = withGraph({
      gates: {
        G_BLOCKER: makeGate("G_BLOCKER", { status: "locked" }),
        G_PARENT: makeGate("G_PARENT", { status: "locked" }),
        G_CHILD: makeGate("G_CHILD", { status: "locked", parent_id: "G_PARENT" }),
      },
      tasks: {
        T_ADV: makeTask("T_ADV", { status: "todo" }),
      },
      depends_on: [{ from_id: "G_PARENT", to_id: "G_BLOCKER" }],
      advances: [{ task_id: "T_ADV", gate_id: "G_PARENT" }],
    });
    const index = buildGraphIndex(graph);

    expect(getEffectiveUnresolvedDependencySources(graph, index, "G_PARENT")).toEqual([
      "G_BLOCKER",
    ]);
    expect(getEffectiveUnresolvedDependencySources(graph, index, "G_CHILD")).toEqual([]);
    expect(getEffectiveUnresolvedDependencySources(graph, index, "T_ADV")).toEqual([]);
  });

  it("is visited-guarded against malformed Task parent cycles", () => {
    const graph = withGraph({
      gates: { G1: makeGate("G1", { status: "locked" }) },
      tasks: {
        T1: makeTask("T1", { parent_id: "T2" }),
        T2: makeTask("T2", { parent_id: "T1" }),
      },
      depends_on: [{ from_id: "T2", to_id: "G1" }],
    });
    const index = buildGraphIndex(graph);

    expect(getEffectiveUnresolvedDependencySources(graph, index, "T1")).toEqual(["G1"]);
    expect(getEffectiveUnresolvedDependencySources(graph, index, "T2")).toEqual(["G1"]);
  });
});

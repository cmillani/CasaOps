import { describe, expect, it } from "vitest";
import {
  buildTestGraph,
  createSyntheticDomainModelGraph,
  DEFAULT_TODAY,
  makeDeliverable,
  makeGate,
  makeTask,
} from "../../test/domainFixtures";
import { buildPrecedenceGraph } from "../gprec";
import { buildGraphIndex } from "../graph";
import type { CasaOpsGraph, IsoDate } from "../types";
import { type CoreDerivedState, deriveCoreState } from "./core";

function runCore(graph: CasaOpsGraph, today: IsoDate = DEFAULT_TODAY): CoreDerivedState {
  const index = buildGraphIndex(graph);
  const gprec = buildPrecedenceGraph(graph, index);
  return deriveCoreState(graph, index, gprec, today);
}

describe("deriveCoreState — §5.1 Resolution & Top-Down Effective Deferral (AC-5)", () => {
  it("marks resolved nodes as resolved, non-deferred, unblocked, zero blast radius, and non-inherited priority", () => {
    const graph = buildTestGraph({
      gates: [
        makeGate("G_OPEN", { status: "unlocked", unlock_date: "2026-06-01", priority: null }),
        makeGate("G_OPEN_P1", { status: "unlocked", priority: "P1" }),
      ],
      deliverables: [
        makeDeliverable("D_DONE", { status: "done", priority: "P1" }),
        makeDeliverable("D_CANCELED", { status: "canceled", priority: "P2" }),
      ],
      tasks: [
        makeTask("T_DONE", { status: "done", priority: "P0" }),
        makeTask("T_CANCELED", { status: "canceled", priority: "P3" }),
        makeTask("T_OPEN_BLOCKER", { status: "todo", priority: "P0" }),
      ],
      edges: {
        depends_on: [
          { from_id: "G_OPEN", to_id: "T_OPEN_BLOCKER" },
          { from_id: "D_DONE", to_id: "T_OPEN_BLOCKER" },
          { from_id: "T_DONE", to_id: "T_OPEN_BLOCKER" },
          { from_id: "T_OPEN_BLOCKER", to_id: "T_CANCELED" },
        ],
      },
    });

    const core = runCore(graph);

    expect(core.gates.G_OPEN).toMatchObject({
      id: "G_OPEN",
      is_resolved: true,
      is_effectively_deferred: false,
      deferred_via_ids: [],
      is_blocked: false,
      blocking_reasons: [],
      root_blockers: [],
      is_date_only_wait: false,
      effective_priority: "P3",
      priority_source_id: null,
      is_priority_inherited: false,
      blast_radius: {
        total: 0,
        downstream_ids: [],
        immediately_unblocks_ids: [],
        partially_unblocks_ids: [],
      },
      is_delegated: false,
      is_ready_to_unlock: false,
    });
    expect(core.gates.G_OPEN_P1?.effective_priority).toBe("P1");

    expect(core.deliverables.D_DONE).toMatchObject({
      is_resolved: true,
      is_effectively_deferred: false,
      deferred_via_ids: [],
      is_blocked: false,
      blocking_reasons: [],
      root_blockers: [],
      is_date_only_wait: false,
      effective_priority: "P1",
      priority_source_id: null,
      is_priority_inherited: false,
      is_ready_to_complete: false,
    });
    expect(core.deliverables.D_CANCELED?.is_resolved).toBe(true);

    expect(core.tasks.T_DONE).toMatchObject({
      is_resolved: true,
      is_effectively_deferred: false,
      deferred_via_ids: [],
      is_blocked: false,
      blocking_reasons: [],
      root_blockers: [],
      is_date_only_wait: false,
      effective_priority: "P0",
      priority_source_id: null,
      is_priority_inherited: false,
      is_ready_to_complete: false,
      overdue_pushed_gate_ids: [],
    });
    expect(core.tasks.T_CANCELED?.is_resolved).toBe(true);
    // Resolved blocker T_CANCELED does not block T_OPEN_BLOCKER
    expect(core.tasks.T_OPEN_BLOCKER?.is_blocked).toBe(false);
  });

  it("propagates effective deferral top-down from deferred Tasks, deferred Deliverables, and subtasks of effectively-deferred FULFILLS tasks", () => {
    const graph = buildTestGraph({
      gates: [makeGate("G1", { status: "locked" })],
      deliverables: [
        makeDeliverable("D_DEF_1", { status: "deferred" }),
        makeDeliverable("D_DEF_2", { status: "deferred" }),
        makeDeliverable("D_ACTIVE", { status: "in_progress" }),
        makeDeliverable("D_DONE", { status: "done" }),
      ],
      tasks: [
        makeTask("T_DIR_DEF", { status: "deferred" }),
        makeTask("T_CHILD_OF_DEF", { parent_id: "T_DIR_DEF", status: "todo" }),
        makeTask("T_GRANDCHILD_OF_DEF", { parent_id: "T_CHILD_OF_DEF", status: "in_progress" }),
        makeTask("T_RESOLVED_UNDER_DEF", { parent_id: "T_DIR_DEF", status: "done" }),
        // Fulfills only deferred deliverables (+ a done deliverable)
        makeTask("T_FULFILLS_DEF", { status: "todo" }),
        // Subtask of an effectively-deferred FULFILLS task (status = todo, no direct FULFILLS edge)
        makeTask("T_SUB_OF_FULFILLS_DEF", { parent_id: "T_FULFILLS_DEF", status: "todo" }),
        makeTask("T_GRANDSUB_OF_FULFILLS_DEF", {
          parent_id: "T_SUB_OF_FULFILLS_DEF",
          status: "todo",
        }),
        // Fulfills both a deferred and an active deliverable -> stays ACTIVE
        makeTask("T_SHARED_ACTIVE", { status: "todo" }),
        makeTask("T_SUB_OF_SHARED_ACTIVE", { parent_id: "T_SHARED_ACTIVE", status: "todo" }),
        // Combined ancestor + deliverable causes + direct deferral
        makeTask("T_COMBINED", { parent_id: "T_DIR_DEF", status: "deferred" }),
      ],
      edges: {
        fulfills: [
          { task_id: "T_FULFILLS_DEF", deliverable_id: "D_DEF_1" },
          { task_id: "T_FULFILLS_DEF", deliverable_id: "D_DONE" },
          { task_id: "T_SHARED_ACTIVE", deliverable_id: "D_DEF_1" },
          { task_id: "T_SHARED_ACTIVE", deliverable_id: "D_ACTIVE" },
          { task_id: "T_COMBINED", deliverable_id: "D_DEF_2" },
        ],
      },
    });

    const core = runCore(graph);

    expect(core.gates.G1?.is_effectively_deferred).toBe(false);
    expect(core.gates.G1?.deferred_via_ids).toEqual([]);

    expect(core.deliverables.D_DEF_1?.is_effectively_deferred).toBe(true);
    expect(core.deliverables.D_DEF_1?.deferred_via_ids).toEqual([]);
    expect(core.deliverables.D_ACTIVE?.is_effectively_deferred).toBe(false);

    expect(core.tasks.T_DIR_DEF?.is_effectively_deferred).toBe(true);
    expect(core.tasks.T_DIR_DEF?.deferred_via_ids).toEqual([]);

    expect(core.tasks.T_CHILD_OF_DEF?.is_effectively_deferred).toBe(true);
    expect(core.tasks.T_CHILD_OF_DEF?.deferred_via_ids).toEqual(["T_DIR_DEF"]);

    expect(core.tasks.T_GRANDCHILD_OF_DEF?.is_effectively_deferred).toBe(true);
    expect(core.tasks.T_GRANDCHILD_OF_DEF?.deferred_via_ids).toEqual(["T_DIR_DEF"]);

    expect(core.tasks.T_RESOLVED_UNDER_DEF?.is_effectively_deferred).toBe(false);
    expect(core.tasks.T_RESOLVED_UNDER_DEF?.deferred_via_ids).toEqual([]);

    // Subtasks of effectively-deferred FULFILLS task point strictly to directly deferred D_DEF_1
    expect(core.tasks.T_FULFILLS_DEF?.is_effectively_deferred).toBe(true);
    expect(core.tasks.T_FULFILLS_DEF?.deferred_via_ids).toEqual(["D_DEF_1"]);
    expect(core.tasks.T_SUB_OF_FULFILLS_DEF?.is_effectively_deferred).toBe(true);
    expect(core.tasks.T_SUB_OF_FULFILLS_DEF?.deferred_via_ids).toEqual(["D_DEF_1"]);
    expect(core.tasks.T_GRANDSUB_OF_FULFILLS_DEF?.is_effectively_deferred).toBe(true);
    expect(core.tasks.T_GRANDSUB_OF_FULFILLS_DEF?.deferred_via_ids).toEqual(["D_DEF_1"]);

    // Shared task fulfilling >= 1 active deliverable stays active along with its children
    expect(core.tasks.T_SHARED_ACTIVE?.is_effectively_deferred).toBe(false);
    expect(core.tasks.T_SHARED_ACTIVE?.deferred_via_ids).toEqual([]);
    expect(core.tasks.T_SUB_OF_SHARED_ACTIVE?.is_effectively_deferred).toBe(false);
    expect(core.tasks.T_SUB_OF_SHARED_ACTIVE?.deferred_via_ids).toEqual([]);

    // Union of ancestor and deliverable causes, sorted & deduplicated, excluding self
    expect(core.tasks.T_COMBINED?.is_effectively_deferred).toBe(true);
    expect(core.tasks.T_COMBINED?.deferred_via_ids).toEqual(["D_DEF_2", "T_DIR_DEF"]);
  });
});

describe("deriveCoreState — §5.2 Computed & Inherited Blocking + Root Blockers (AC-6)", () => {
  it("computes direct DEPENDS_ON, future unlock_date, multi-hop inherited blocking, and non-inheritance on Gate PARENT_OF and ADVANCES", () => {
    const graph = buildTestGraph({
      gates: [
        makeGate("G_PARENT", { status: "locked", unlock_date: "2026-05-01" }),
        makeGate("G_SUB", { status: "locked", parent_id: "G_PARENT", unlock_date: null }),
        makeGate("G_TODAY", { status: "locked", unlock_date: DEFAULT_TODAY }),
        makeGate("G_PAST", { status: "locked", unlock_date: "2026-04-01" }),
      ],
      deliverables: [makeDeliverable("D_WORK", { status: "planned", priority: "P1" })],
      tasks: [
        makeTask("T_ADV_PARENT", { status: "todo", ball_in_court: "me" }),
        makeTask("T_DELIVERY", { status: "todo", ball_in_court: "me" }),
        makeTask("T_SUB_1", { parent_id: "T_DELIVERY", status: "todo", ball_in_court: "me" }),
        makeTask("T_SUB_2", { parent_id: "T_SUB_1", status: "todo", ball_in_court: "me" }),
      ],
      edges: {
        depends_on: [{ from_id: "D_WORK", to_id: "G_PARENT" }],
        fulfills: [{ task_id: "T_DELIVERY", deliverable_id: "D_WORK" }],
        advances: [{ task_id: "T_ADV_PARENT", gate_id: "G_PARENT" }],
      },
    });

    const core = runCore(graph, DEFAULT_TODAY);

    // Future unlock_date blocks G_PARENT and is a date-only wait
    expect(core.gates.G_PARENT?.is_blocked).toBe(true);
    expect(core.gates.G_PARENT?.blocking_reasons).toEqual([
      { kind: "unlock_date", gate_id: "G_PARENT", unlock_date: "2026-05-01" },
    ]);
    expect(core.gates.G_PARENT?.root_blockers).toEqual([
      { node_id: "G_PARENT", entity_type: "gate", kind: "unlock_date", unlock_date: "2026-05-01" },
    ]);
    expect(core.gates.G_PARENT?.is_date_only_wait).toBe(true);

    // Gate never inherits blocking from parent Gate
    expect(core.gates.G_SUB?.is_blocked).toBe(false);
    expect(core.gates.G_SUB?.blocking_reasons).toEqual([]);

    // unlock_date <= today does not block
    expect(core.gates.G_TODAY?.is_blocked).toBe(false);
    expect(core.gates.G_PAST?.is_blocked).toBe(false);

    // ADVANCES never inherits blocking from locked/blocked Gate
    expect(core.tasks.T_ADV_PARENT?.is_blocked).toBe(false);
    expect(core.tasks.T_ADV_PARENT?.blocking_reasons).toEqual([]);

    // Multi-hop: T_SUB_2 -> T_SUB_1 -> T_DELIVERY --FULFILLS--> D_WORK --DEPENDS_ON--> G_PARENT
    expect(core.deliverables.D_WORK?.is_blocked).toBe(true);
    expect(core.deliverables.D_WORK?.blocking_reasons).toEqual([
      { kind: "depends_on", source_id: "G_PARENT" },
    ]);
    expect(core.deliverables.D_WORK?.is_date_only_wait).toBe(true);

    expect(core.tasks.T_DELIVERY?.is_blocked).toBe(true);
    expect(core.tasks.T_DELIVERY?.blocking_reasons).toEqual([
      { kind: "inherited_from_deliverable", deliverable_id: "D_WORK" },
    ]);
    expect(core.tasks.T_DELIVERY?.root_blockers).toEqual([
      { node_id: "G_PARENT", entity_type: "gate", kind: "unlock_date", unlock_date: "2026-05-01" },
    ]);
    expect(core.tasks.T_DELIVERY?.is_date_only_wait).toBe(true);

    expect(core.tasks.T_SUB_1?.is_blocked).toBe(true);
    expect(core.tasks.T_SUB_1?.blocking_reasons).toEqual([
      { kind: "inherited_from_parent_task", ancestor_id: "T_DELIVERY" },
    ]);
    expect(core.tasks.T_SUB_1?.root_blockers).toEqual([
      { node_id: "G_PARENT", entity_type: "gate", kind: "unlock_date", unlock_date: "2026-05-01" },
    ]);
    expect(core.tasks.T_SUB_1?.is_date_only_wait).toBe(true);

    expect(core.tasks.T_SUB_2?.is_blocked).toBe(true);
    expect(core.tasks.T_SUB_2?.blocking_reasons).toEqual([
      { kind: "inherited_from_parent_task", ancestor_id: "T_SUB_1" },
      { kind: "inherited_from_parent_task", ancestor_id: "T_DELIVERY" },
    ]);
    expect(core.tasks.T_SUB_2?.root_blockers).toEqual([
      { node_id: "G_PARENT", entity_type: "gate", kind: "unlock_date", unlock_date: "2026-05-01" },
    ]);
  });

  it("handles dual-blocked Gates exposing both unlock_date and transitive dependency root blockers", () => {
    const graph = buildTestGraph({
      gates: [makeGate("G_DUAL", { status: "locked", unlock_date: "2026-06-01", priority: "P1" })],
      tasks: [makeTask("T_PREP", { status: "todo", ball_in_court: "me", priority: "P2" })],
      deliverables: [makeDeliverable("D_DOWNSTREAM", { status: "planned", priority: "P0" })],
      edges: {
        depends_on: [
          { from_id: "G_DUAL", to_id: "T_PREP" },
          { from_id: "D_DOWNSTREAM", to_id: "G_DUAL" },
        ],
      },
    });

    const core = runCore(graph);

    expect(core.gates.G_DUAL?.is_blocked).toBe(true);
    expect(core.gates.G_DUAL?.blocking_reasons).toEqual([
      { kind: "depends_on", source_id: "T_PREP" },
      { kind: "unlock_date", gate_id: "G_DUAL", unlock_date: "2026-06-01" },
    ]);
    // Non-date kinds sort before unlock_date
    expect(core.gates.G_DUAL?.root_blockers).toEqual([
      { node_id: "T_PREP", entity_type: "task", kind: "actionable_task", unlock_date: null },
      { node_id: "G_DUAL", entity_type: "gate", kind: "unlock_date", unlock_date: "2026-06-01" },
    ]);
    expect(core.gates.G_DUAL?.is_date_only_wait).toBe(false);

    // Downstream dependent also sees both causes
    expect(core.deliverables.D_DOWNSTREAM?.root_blockers).toEqual([
      { node_id: "T_PREP", entity_type: "task", kind: "actionable_task", unlock_date: null },
      { node_id: "G_DUAL", entity_type: "gate", kind: "unlock_date", unlock_date: "2026-06-01" },
    ]);
    expect(core.deliverables.D_DOWNSTREAM?.is_date_only_wait).toBe(false);
  });

  it("classifies all 5 RootBlockerKinds, recurses through unblocked containers, deduplicates diamonds, and sorts deterministically", () => {
    const graph = buildTestGraph({
      gates: [
        makeGate("G_DATE", { status: "locked", unlock_date: "2026-07-01" }),
        makeGate("G_UMBRELLA", { status: "locked", unlock_date: null }),
        makeGate("G_LEAF_LOCKED", {
          status: "locked",
          parent_id: "G_UMBRELLA",
          ball_in_court: "external",
        }),
        makeGate("G_LEAF_UNLOCKED", { status: "unlocked", parent_id: "G_UMBRELLA" }),
        // Umbrella with future unlock_date stops at unlock_date rather than recursing into children
        makeGate("G_DATE_UMBRELLA", { status: "locked", unlock_date: "2026-08-01" }),
        makeGate("G_CHILD_OF_DATE", { status: "locked", parent_id: "G_DATE_UMBRELLA" }),
      ],
      deliverables: [
        makeDeliverable("D_TARGET", { status: "planned", priority: "P2" }),
        makeDeliverable("D_LEAF_DELIV", { status: "planned", priority: "P0" }),
        makeDeliverable("D_WITH_TASKS", { status: "planned", priority: "P1" }),
        makeDeliverable("D_DEFERRED", { status: "deferred", priority: "P0" }),
        makeDeliverable("D_ON_DATE_UMBRELLA", { status: "planned", priority: "P2" }),
      ],
      tasks: [
        makeTask("T_PARENT_CONTAINER", { status: "todo", priority: "P2", ball_in_court: "me" }),
        makeTask("T_CHILD_EXT", {
          parent_id: "T_PARENT_CONTAINER",
          status: "todo",
          priority: "P1",
          ball_in_court: "external",
        }),
        makeTask("T_CHILD_ME", {
          parent_id: "T_PARENT_CONTAINER",
          status: "todo",
          priority: "P0",
          ball_in_court: "me",
        }),
        makeTask("T_FULFILLS_WORK", { status: "todo", priority: "P2", ball_in_court: "me" }),
        makeTask("T_UNDER_DEFERRED_DEPENDENCY", {
          status: "todo",
          priority: "P0",
          ball_in_court: "me",
        }),
      ],
      edges: {
        depends_on: [
          { from_id: "D_TARGET", to_id: "G_DATE" },
          { from_id: "D_TARGET", to_id: "G_UMBRELLA" },
          { from_id: "D_TARGET", to_id: "D_LEAF_DELIV" },
          { from_id: "D_TARGET", to_id: "D_WITH_TASKS" },
          { from_id: "D_TARGET", to_id: "T_PARENT_CONTAINER" },
          { from_id: "D_TARGET", to_id: "D_DEFERRED" },
          // Diamond path to T_CHILD_ME
          { from_id: "T_FULFILLS_WORK", to_id: "T_CHILD_ME" },
          // D_DEFERRED depends on T_UNDER_DEFERRED_DEPENDENCY, which must NOT be traversed past D_DEFERRED
          { from_id: "D_DEFERRED", to_id: "T_UNDER_DEFERRED_DEPENDENCY" },
          { from_id: "D_ON_DATE_UMBRELLA", to_id: "G_DATE_UMBRELLA" },
        ],
        fulfills: [{ task_id: "T_FULFILLS_WORK", deliverable_id: "D_WITH_TASKS" }],
      },
    });

    const core = runCore(graph);

    // Check root blockers on D_TARGET:
    // - Non-date kinds first, ordered by effective_priority (P0 -> P1 -> P2), then node_id:
    //   P0: D_LEAF_DELIV (deliverable, actionable_task), T_CHILD_ME (task, actionable_task)
    //   P1: T_CHILD_EXT (task, external_task)
    //   P2: D_DEFERRED (deliverable, deferred_dependency - inherits P2 from D_TARGET),
    //       G_LEAF_LOCKED (gate, gate - inherits P2 from G_UMBRELLA <- D_TARGET)
    // - Date kind last:
    //   G_DATE (gate, unlock_date)
    // Note: T_FULFILLS_WORK is blocked by T_CHILD_ME, so traversal recurses to T_CHILD_ME (deduplicated!).
    // Note: T_UNDER_DEFERRED_DEPENDENCY is NOT included because traversal stops at D_DEFERRED.
    expect(core.deliverables.D_TARGET?.root_blockers).toEqual([
      {
        node_id: "D_LEAF_DELIV",
        entity_type: "deliverable",
        kind: "actionable_task",
        unlock_date: null,
      },
      { node_id: "T_CHILD_ME", entity_type: "task", kind: "actionable_task", unlock_date: null },
      { node_id: "T_CHILD_EXT", entity_type: "task", kind: "external_task", unlock_date: null },
      {
        node_id: "D_DEFERRED",
        entity_type: "deliverable",
        kind: "deferred_dependency",
        unlock_date: null,
      },
      { node_id: "G_LEAF_LOCKED", entity_type: "gate", kind: "gate", unlock_date: null },
      { node_id: "G_DATE", entity_type: "gate", kind: "unlock_date", unlock_date: "2026-07-01" },
    ]);
    expect(core.deliverables.D_TARGET?.is_date_only_wait).toBe(false);

    // Date-blocked umbrella stops at unlock_date
    expect(core.deliverables.D_ON_DATE_UMBRELLA?.root_blockers).toEqual([
      {
        node_id: "G_DATE_UMBRELLA",
        entity_type: "gate",
        kind: "unlock_date",
        unlock_date: "2026-08-01",
      },
    ]);
    expect(core.deliverables.D_ON_DATE_UMBRELLA?.is_date_only_wait).toBe(true);
  });
});

describe("deriveCoreState — §5.3 Two-Pass Effective Priority Propagation (AC-9)", () => {
  it("rolls locked sub-gate urgency up to parent Gate, its ADVANCES tasks, and upstream prerequisites WITHOUT leaking sideways into sibling sub-gates", () => {
    const graph = buildTestGraph({
      gates: [
        makeGate("G_ROOT", { status: "locked", priority: null }),
        makeGate("G_MID", { status: "locked", parent_id: "G_ROOT", priority: null }),
        makeGate("G_PHASE_A", { status: "locked", parent_id: "G_MID", priority: null }),
        makeGate("G_PHASE_B", { status: "locked", parent_id: "G_MID", priority: null }),
        makeGate("G_SIBLING_TOP", { status: "locked", parent_id: "G_ROOT", priority: null }),
        makeGate("G_UNLOCKED_P0", { status: "unlocked", parent_id: "G_ROOT", priority: "P0" }),
      ],
      deliverables: [makeDeliverable("D_URGENT", { status: "planned", priority: "P0" })],
      tasks: [
        makeTask("T_PUSH_ROOT", { status: "todo", priority: "P3" }),
        makeTask("T_ROOT_PREREQ", { status: "todo", priority: "P3" }),
      ],
      edges: {
        depends_on: [
          { from_id: "D_URGENT", to_id: "G_PHASE_A" },
          { from_id: "G_ROOT", to_id: "T_ROOT_PREREQ" },
        ],
        advances: [{ task_id: "T_PUSH_ROOT", gate_id: "G_ROOT" }],
      },
    });

    const core = runCore(graph);

    // G_PHASE_A -> G_MID -> G_ROOT -> T_PUSH_ROOT & T_ROOT_PREREQ all get P0 from D_URGENT
    expect(core.gates.G_PHASE_A).toMatchObject({
      effective_priority: "P0",
      priority_source_id: "D_URGENT",
      is_priority_inherited: true,
    });
    expect(core.gates.G_MID).toMatchObject({
      effective_priority: "P0",
      priority_source_id: "D_URGENT",
      is_priority_inherited: true,
    });
    expect(core.gates.G_ROOT).toMatchObject({
      effective_priority: "P0",
      priority_source_id: "D_URGENT",
      is_priority_inherited: true,
    });
    expect(core.tasks.T_PUSH_ROOT).toMatchObject({
      effective_priority: "P0",
      priority_source_id: "D_URGENT",
      is_priority_inherited: true,
    });
    expect(core.tasks.T_ROOT_PREREQ).toMatchObject({
      effective_priority: "P0",
      priority_source_id: "D_URGENT",
      is_priority_inherited: true,
    });

    // Sibling sub-gates MUST NOT receive sideways leakage; fall back to P3
    expect(core.gates.G_PHASE_B).toMatchObject({
      effective_priority: "P3",
      priority_source_id: null,
      is_priority_inherited: false,
    });
    expect(core.gates.G_SIBLING_TOP).toMatchObject({
      effective_priority: "P3",
      priority_source_id: null,
      is_priority_inherited: false,
    });
  });

  it("propagates explicit parent Gate priority downward to child Gates and obeys tie-breaking rules", () => {
    const graph = buildTestGraph({
      gates: [
        makeGate("G_EXPLICIT", { status: "locked", priority: "P1" }),
        makeGate("G_CHILD", { status: "locked", parent_id: "G_EXPLICIT", priority: null }),
      ],
      deliverables: [
        makeDeliverable("D_A", { status: "planned", priority: "P1" }),
        makeDeliverable("D_B", { status: "planned", priority: "P1" }),
      ],
      tasks: [
        // Own P1 beats inherited P1 from D_A (even though "D_A" < "T_OWN_P1")
        makeTask("T_OWN_P1", { status: "todo", priority: "P1" }),
        // Own P2 loses to inherited P1; tie between D_A and D_B goes to lexicographically smallest "D_A"
        makeTask("T_INHERIT_TIE", { status: "todo", priority: "P2" }),
      ],
      edges: {
        depends_on: [
          { from_id: "D_A", to_id: "T_OWN_P1" },
          { from_id: "D_A", to_id: "T_INHERIT_TIE" },
          { from_id: "D_B", to_id: "T_INHERIT_TIE" },
        ],
      },
    });

    const core = runCore(graph);

    expect(core.gates.G_EXPLICIT).toMatchObject({
      effective_priority: "P1",
      priority_source_id: "G_EXPLICIT",
      is_priority_inherited: false,
    });
    expect(core.gates.G_CHILD).toMatchObject({
      effective_priority: "P1",
      priority_source_id: "G_EXPLICIT",
      is_priority_inherited: true,
    });
    expect(core.tasks.T_OWN_P1).toMatchObject({
      effective_priority: "P1",
      priority_source_id: "T_OWN_P1",
      is_priority_inherited: false,
    });
    expect(core.tasks.T_INHERIT_TIE).toMatchObject({
      effective_priority: "P1",
      priority_source_id: "D_A",
      is_priority_inherited: true,
    });
  });

  it("stops deferred nodes from injecting own priority and stops deferred ADVANCES from relaying Gate priority, while relaying active downstream urgency across blocking edges", () => {
    const graph = buildTestGraph({
      gates: [makeGate("G_P0", { status: "locked", priority: "P0" })],
      deliverables: [makeDeliverable("D_ACTIVE_P1", { status: "planned", priority: "P1" })],
      tasks: [
        // Deferred P0 task with no active dependents -> keeps own P0 fallback, does NOT push P0 to T_PRE_OF_DEF
        makeTask("T_DEF_ISOLATED", { status: "deferred", priority: "P0" }),
        makeTask("T_PRE_OF_DEF", { status: "todo", priority: "P3" }),
        // Deferred ADVANCES task on P0 gate -> does NOT relay G_P0 priority to itself or its prerequisite
        makeTask("T_DEF_ADV", { status: "deferred", priority: "P2" }),
        makeTask("T_PRE_OF_DEF_ADV", { status: "todo", priority: "P3" }),
        // Deferred P0 task blocking active P1 deliverable -> relays D_ACTIVE_P1 (P1) to itself and upstream prerequisite
        makeTask("T_DEF_BLOCKING", { status: "deferred", priority: "P0" }),
        makeTask("T_PRE_OF_DEF_BLOCKING", { status: "todo", priority: "P3" }),
      ],
      edges: {
        depends_on: [
          { from_id: "T_DEF_ISOLATED", to_id: "T_PRE_OF_DEF" },
          { from_id: "T_DEF_ADV", to_id: "T_PRE_OF_DEF_ADV" },
          { from_id: "D_ACTIVE_P1", to_id: "T_DEF_BLOCKING" },
          { from_id: "T_DEF_BLOCKING", to_id: "T_PRE_OF_DEF_BLOCKING" },
        ],
        advances: [{ task_id: "T_DEF_ADV", gate_id: "G_P0" }],
      },
    });

    const core = runCore(graph);

    expect(core.tasks.T_DEF_ISOLATED).toMatchObject({
      effective_priority: "P0",
      priority_source_id: null,
      is_priority_inherited: false,
    });
    expect(core.tasks.T_PRE_OF_DEF).toMatchObject({
      effective_priority: "P3",
      priority_source_id: "T_PRE_OF_DEF",
      is_priority_inherited: false,
    });

    expect(core.tasks.T_DEF_ADV).toMatchObject({
      effective_priority: "P2",
      priority_source_id: null,
      is_priority_inherited: false,
    });
    expect(core.tasks.T_PRE_OF_DEF_ADV).toMatchObject({
      effective_priority: "P3",
      priority_source_id: "T_PRE_OF_DEF_ADV",
      is_priority_inherited: false,
    });

    // Deferred node blocking active P1 deliverable relays P1 (is_priority_inherited: true)
    expect(core.tasks.T_DEF_BLOCKING).toMatchObject({
      effective_priority: "P1",
      priority_source_id: "D_ACTIVE_P1",
      is_priority_inherited: true,
    });
    expect(core.tasks.T_PRE_OF_DEF_BLOCKING).toMatchObject({
      effective_priority: "P1",
      priority_source_id: "D_ACTIVE_P1",
      is_priority_inherited: true,
    });
  });

  it("does not leak a FULFILLS task's higher priority across inherited_blocking edges into a Deliverable's prerequisite", () => {
    const graph = buildTestGraph({
      gates: [makeGate("G_PRE", { status: "locked", priority: null })],
      deliverables: [makeDeliverable("D_P2", { status: "planned", priority: "P2" })],
      tasks: [makeTask("T_FULFILLS_P0", { status: "todo", priority: "P0" })],
      edges: {
        depends_on: [{ from_id: "D_P2", to_id: "G_PRE" }],
        fulfills: [{ task_id: "T_FULFILLS_P0", deliverable_id: "D_P2" }],
      },
    });

    const core = runCore(graph);

    expect(core.gates.G_PRE).toMatchObject({
      effective_priority: "P2",
      priority_source_id: "D_P2",
      is_priority_inherited: true,
    });
    expect(core.tasks.T_FULFILLS_P0).toMatchObject({
      effective_priority: "P0",
      priority_source_id: "T_FULFILLS_P0",
      is_priority_inherited: false,
    });
  });
});

describe("deriveCoreState — §5.4 Blast Radius Simulation (AC-10)", () => {
  it("computes immediate vs partial unblocks across DEPENDS_ON, FULFILLS, Task PARENT_OF, ADVANCES, and deferred edges", () => {
    const graph = buildTestGraph({
      gates: [
        makeGate("G_PLAN", { status: "locked" }),
        makeGate("G_OTHER", { status: "locked" }),
        makeGate("G_FIBER", { status: "locked" }),
        makeGate("G_DUAL", { status: "locked", unlock_date: "2026-06-01" }),
      ],
      deliverables: [
        makeDeliverable("D_SHOWER", { status: "planned" }),
        makeDeliverable("D_TWO_BLOCKERS", { status: "planned" }),
        makeDeliverable("D_CHAIN", { status: "planned" }),
        makeDeliverable("D_ROUTER", { status: "planned" }),
        makeDeliverable("D_DEF_BRIDGE", { status: "deferred" }),
        makeDeliverable("D_AFTER_DEF", { status: "planned" }),
      ],
      tasks: [
        makeTask("T_INSTALL", { status: "todo" }),
        makeTask("T_INSTALL_SUB", { parent_id: "T_INSTALL", status: "todo" }),
        makeTask("T_TICKET", { status: "todo" }),
        makeTask("T_DEF_ADV", { status: "deferred" }),
        makeTask("T_PRE_OF_DEF_ADV", { status: "todo" }),
        makeTask("T_PREP_DUAL", { status: "todo" }),
        makeTask("T_BEFORE_DEF_BRIDGE", { status: "todo" }),
      ],
      edges: {
        depends_on: [
          { from_id: "D_SHOWER", to_id: "G_PLAN" },
          { from_id: "D_TWO_BLOCKERS", to_id: "G_PLAN" },
          { from_id: "D_TWO_BLOCKERS", to_id: "G_OTHER" },
          { from_id: "D_CHAIN", to_id: "D_SHOWER" },
          { from_id: "D_ROUTER", to_id: "G_FIBER" },
          { from_id: "G_DUAL", to_id: "T_PREP_DUAL" },
          { from_id: "T_DEF_ADV", to_id: "T_PRE_OF_DEF_ADV" },
          { from_id: "D_DEF_BRIDGE", to_id: "T_BEFORE_DEF_BRIDGE" },
          { from_id: "D_AFTER_DEF", to_id: "D_DEF_BRIDGE" },
        ],
        fulfills: [{ task_id: "T_INSTALL", deliverable_id: "D_SHOWER" }],
        advances: [
          { task_id: "T_TICKET", gate_id: "G_FIBER" },
          { task_id: "T_DEF_ADV", gate_id: "G_FIBER" },
        ],
      },
    });

    const core = runCore(graph);

    // G_PLAN immediately unblocks D_SHOWER, T_INSTALL (FULFILLS), T_INSTALL_SUB (child of T_INSTALL);
    // partially unblocks D_CHAIN (still depends on D_SHOWER) and D_TWO_BLOCKERS (still depends on G_OTHER).
    expect(core.gates.G_PLAN?.blast_radius).toEqual({
      total: 5,
      downstream_ids: ["D_CHAIN", "D_SHOWER", "D_TWO_BLOCKERS", "T_INSTALL", "T_INSTALL_SUB"],
      immediately_unblocks_ids: ["D_SHOWER", "T_INSTALL", "T_INSTALL_SUB"],
      partially_unblocks_ids: ["D_CHAIN", "D_TWO_BLOCKERS"],
    });

    // T_TICKET --ADVANCES--> G_FIBER does not auto-unlock G_FIBER
    expect(core.tasks.T_TICKET?.blast_radius).toEqual({
      total: 2,
      downstream_ids: ["D_ROUTER", "G_FIBER"],
      immediately_unblocks_ids: [],
      partially_unblocks_ids: ["D_ROUTER", "G_FIBER"],
    });

    // Deferred ADVANCES task skips its ADVANCES edge; its prerequisite also skips that edge
    expect(core.tasks.T_DEF_ADV?.blast_radius).toEqual({
      total: 0,
      downstream_ids: [],
      immediately_unblocks_ids: [],
      partially_unblocks_ids: [],
    });
    expect(core.tasks.T_PRE_OF_DEF_ADV?.blast_radius).toEqual({
      total: 0,
      downstream_ids: [],
      immediately_unblocks_ids: [],
      partially_unblocks_ids: [],
    });

    // Dual-blocked G_DUAL remains blocked by unlock_date when only T_PREP_DUAL resolves
    expect(core.tasks.T_PREP_DUAL?.blast_radius).toEqual({
      total: 1,
      downstream_ids: ["G_DUAL"],
      immediately_unblocks_ids: [],
      partially_unblocks_ids: ["G_DUAL"],
    });

    // Traversal passes through deferred DEPENDS_ON node D_DEF_BRIDGE (excluded from downstream_ids) to D_AFTER_DEF
    expect(core.tasks.T_BEFORE_DEF_BRIDGE?.blast_radius).toEqual({
      total: 1,
      downstream_ids: ["D_AFTER_DEF"],
      immediately_unblocks_ids: [],
      partially_unblocks_ids: ["D_AFTER_DEF"],
    });
    // Deferred D_DEF_BRIDGE itself still computes blast_radius for its active dependent
    expect(core.deliverables.D_DEF_BRIDGE?.blast_radius).toEqual({
      total: 1,
      downstream_ids: ["D_AFTER_DEF"],
      immediately_unblocks_ids: ["D_AFTER_DEF"],
      partially_unblocks_ids: [],
    });
  });

  it("skips resolved nodes during blast radius traversal", () => {
    const graph = buildTestGraph({
      deliverables: [
        makeDeliverable("D_DONE_MID", { status: "done" }),
        makeDeliverable("D_AFTER_DONE", { status: "planned" }),
      ],
      tasks: [makeTask("T_START", { status: "todo" })],
      edges: {
        depends_on: [
          { from_id: "D_DONE_MID", to_id: "T_START" },
          { from_id: "D_AFTER_DONE", to_id: "D_DONE_MID" },
        ],
      },
    });

    const core = runCore(graph);
    expect(core.tasks.T_START?.blast_radius).toEqual({
      total: 0,
      downstream_ids: [],
      immediately_unblocks_ids: [],
      partially_unblocks_ids: [],
    });
  });
});

describe("deriveCoreState — Completion Metadata, Gate Delegation & Overdue Pushed Gates", () => {
  it("computes Task and Deliverable completion metadata and is_ready_to_complete rules", () => {
    const graph = buildTestGraph({
      deliverables: [
        makeDeliverable("D_READY", { status: "in_progress" }),
        makeDeliverable("D_PREP_ONLY", { status: "in_progress" }),
        makeDeliverable("D_WITH_DEFERRED", { status: "planned" }),
      ],
      tasks: [
        // Parent task with done + canceled children -> ready to complete
        makeTask("T_PARENT_READY", { status: "in_progress" }),
        makeTask("T_C_DONE", { parent_id: "T_PARENT_READY", status: "done" }),
        makeTask("T_C_CANCELED", { parent_id: "T_PARENT_READY", status: "canceled" }),
        // Parent task with only canceled children -> NOT ready (returns to leaf)
        makeTask("T_PARENT_ALL_CANCELED", { status: "todo" }),
        makeTask("T_C_ONLY_CANCELED", { parent_id: "T_PARENT_ALL_CANCELED", status: "canceled" }),
        // Parent task with deferred child -> NOT ready, records deferred_child_ids
        makeTask("T_PARENT_WITH_DEF", { status: "todo" }),
        makeTask("T_C_DEF", { parent_id: "T_PARENT_WITH_DEF", status: "deferred" }),
        // Deliverable tasks
        makeTask("T_DELIV_VENDOR", { status: "done", execution_type: "vendor" }),
        makeTask("T_DELIV_OUTREACH", { status: "done", execution_type: "outreach" }),
        makeTask("T_DELIV_NULL", { status: "done", execution_type: null }),
        makeTask("T_DELIV_CANCELED", { status: "canceled", execution_type: "diy" }),
        makeTask("T_DELIV_DEF", { status: "deferred", execution_type: "purchase" }),
      ],
      edges: {
        fulfills: [
          { task_id: "T_DELIV_VENDOR", deliverable_id: "D_READY" },
          { task_id: "T_DELIV_OUTREACH", deliverable_id: "D_READY" },
          { task_id: "T_DELIV_CANCELED", deliverable_id: "D_READY" },
          { task_id: "T_DELIV_OUTREACH", deliverable_id: "D_PREP_ONLY" },
          { task_id: "T_DELIV_NULL", deliverable_id: "D_PREP_ONLY" },
          { task_id: "T_DELIV_DEF", deliverable_id: "D_WITH_DEFERRED" },
        ],
      },
    });

    const core = runCore(graph);

    expect(core.tasks.T_PARENT_READY).toMatchObject({
      done_child_count: 1,
      canceled_child_count: 1,
      unresolved_child_count: 0,
      deferred_child_ids: [],
      is_ready_to_complete: true,
    });
    expect(core.tasks.T_PARENT_ALL_CANCELED).toMatchObject({
      done_child_count: 0,
      canceled_child_count: 1,
      unresolved_child_count: 0,
      deferred_child_ids: [],
      is_ready_to_complete: false,
    });
    expect(core.tasks.T_PARENT_WITH_DEF).toMatchObject({
      done_child_count: 0,
      canceled_child_count: 0,
      unresolved_child_count: 1,
      deferred_child_ids: ["T_C_DEF"],
      is_ready_to_complete: false,
    });

    expect(core.deliverables.D_READY).toMatchObject({
      done_delivery_task_count: 1,
      done_prep_task_count: 1,
      canceled_fulfills_count: 1,
      unresolved_fulfills_count: 0,
      deferred_fulfills_ids: [],
      is_ready_to_complete: true,
    });
    // Prep-only (outreach + null) does NOT make deliverable ready to complete
    expect(core.deliverables.D_PREP_ONLY).toMatchObject({
      done_delivery_task_count: 0,
      done_prep_task_count: 2,
      canceled_fulfills_count: 0,
      unresolved_fulfills_count: 0,
      deferred_fulfills_ids: [],
      is_ready_to_complete: false,
    });
    expect(core.deliverables.D_WITH_DEFERRED).toMatchObject({
      done_delivery_task_count: 0,
      done_prep_task_count: 0,
      canceled_fulfills_count: 0,
      unresolved_fulfills_count: 1,
      deferred_fulfills_ids: ["T_DELIV_DEF"],
      is_ready_to_complete: false,
    });
  });

  it("computes Gate umbrella flags, is_ready_to_unlock, ancestor delegation, and Task.overdue_pushed_gate_ids", () => {
    const graph = buildTestGraph({
      gates: [
        // Umbrella with 1 locked sub-gate + 1 unlocked sub-gate
        makeGate("G_UMBRELLA", {
          status: "locked",
          ball_in_court: "none",
          follow_up_date: "2026-04-10", // overdue
        }),
        makeGate("G_SUB_LOCKED", {
          status: "locked",
          parent_id: "G_UMBRELLA",
          ball_in_court: "external",
          follow_up_date: DEFAULT_TODAY, // overdue (<= today)
        }),
        makeGate("G_SUB_FUTURE_FU", {
          status: "locked",
          parent_id: "G_UMBRELLA",
          ball_in_court: "external",
          follow_up_date: "2026-04-20", // not overdue
        }),
        makeGate("G_SUB_UNLOCKED", {
          status: "unlocked",
          parent_id: "G_UMBRELLA",
          follow_up_date: "2026-04-01", // unlocked, ignored
        }),
        // Umbrella with all sub-gates unlocked -> ready to unlock
        makeGate("G_UMBRELLA_READY", { status: "locked", ball_in_court: "none" }),
        makeGate("G_CHILD_DONE", { status: "unlocked", parent_id: "G_UMBRELLA_READY" }),
        // Umbrella with all sub-gates unlocked BUT future unlock_date -> blocked, NOT ready to unlock
        makeGate("G_UMBRELLA_FUTURE", {
          status: "locked",
          ball_in_court: "none",
          unlock_date: "2026-05-01",
        }),
        makeGate("G_CHILD_DONE_2", { status: "unlocked", parent_id: "G_UMBRELLA_FUTURE" }),
        // Leaf gate with ball_in_court: "none" & unlock_date <= today -> ready to unlock (not delegated even with ADVANCES)
        makeGate("G_LEAF_DATE_READY", {
          status: "locked",
          ball_in_court: "none",
          unlock_date: DEFAULT_TODAY,
        }),
        // Leaf gate with ball_in_court: "external" & unlock_date <= today -> NOT ready to unlock
        makeGate("G_LEAF_EXT_DATE", {
          status: "locked",
          ball_in_court: "external",
          unlock_date: "2026-04-01",
        }),
      ],
      tasks: [
        makeTask("T_PUSH_ACTIVE", { status: "in_progress", ball_in_court: "external" }),
        makeTask("T_PUSH_DEFERRED", { status: "deferred", ball_in_court: "me" }),
        makeTask("T_PUSH_BLOCKED", { status: "todo", ball_in_court: "me" }),
        makeTask("T_BLOCKER", { status: "todo", ball_in_court: "me" }),
      ],
      edges: {
        depends_on: [{ from_id: "T_PUSH_BLOCKED", to_id: "T_BLOCKER" }],
        advances: [
          { task_id: "T_PUSH_ACTIVE", gate_id: "G_UMBRELLA" },
          { task_id: "T_PUSH_DEFERRED", gate_id: "G_UMBRELLA" },
          { task_id: "T_PUSH_BLOCKED", gate_id: "G_UMBRELLA" },
          { task_id: "T_PUSH_ACTIVE", gate_id: "G_LEAF_DATE_READY" },
        ],
      },
    });

    const core = runCore(graph, DEFAULT_TODAY);

    // G_UMBRELLA: 1 unlocked, 2 locked -> umbrella, not ready, not delegated (has locked sub-gates)
    expect(core.gates.G_UMBRELLA).toMatchObject({
      unlocked_sub_gate_count: 1,
      locked_sub_gate_count: 2,
      is_rollup_umbrella: true,
      is_ready_to_unlock: false,
      delegated_to_task_ids: ["T_PUSH_ACTIVE"],
      is_delegated: false,
    });

    // G_SUB_LOCKED inherits ancestor delegation from G_UMBRELLA
    expect(core.gates.G_SUB_LOCKED).toMatchObject({
      unlocked_sub_gate_count: 0,
      locked_sub_gate_count: 0,
      is_rollup_umbrella: false,
      is_ready_to_unlock: false,
      delegated_to_task_ids: ["T_PUSH_ACTIVE"],
      is_delegated: true,
    });

    // Umbrella ready to unlock vs future-date umbrella
    expect(core.gates.G_UMBRELLA_READY).toMatchObject({
      unlocked_sub_gate_count: 1,
      locked_sub_gate_count: 0,
      is_rollup_umbrella: true,
      is_ready_to_unlock: true,
    });
    expect(core.gates.G_UMBRELLA_FUTURE).toMatchObject({
      unlocked_sub_gate_count: 1,
      locked_sub_gate_count: 0,
      is_rollup_umbrella: true,
      is_blocked: true,
      is_ready_to_unlock: false,
    });

    // Leaf gate ready to unlock suppresses is_delegated
    expect(core.gates.G_LEAF_DATE_READY).toMatchObject({
      is_ready_to_unlock: true,
      delegated_to_task_ids: ["T_PUSH_ACTIVE"],
      is_delegated: false,
    });
    expect(core.gates.G_LEAF_EXT_DATE?.is_ready_to_unlock).toBe(false);

    // overdue_pushed_gate_ids on active unblocked T_PUSH_ACTIVE includes G_UMBRELLA and descendant G_SUB_LOCKED
    expect(core.tasks.T_PUSH_ACTIVE?.overdue_pushed_gate_ids).toEqual([
      "G_SUB_LOCKED",
      "G_UMBRELLA",
    ]);
    // Deferred or blocked tasks always have []
    expect(core.tasks.T_PUSH_DEFERRED?.overdue_pushed_gate_ids).toEqual([]);
    expect(core.tasks.T_PUSH_BLOCKED?.overdue_pushed_gate_ids).toEqual([]);
  });
});

describe("deriveCoreState — Synthetic Domain Model Graph (docs/domain-model.md §7)", () => {
  it("matches every derived state invariant in §7", () => {
    const graph = createSyntheticDomainModelGraph();
    const core = runCore(graph, DEFAULT_TODAY);

    // T_QUOTE: unblocked, inherits P1 from D_SHOWER (lexicographically before D_SKYLIGHT)
    expect(core.tasks.T_QUOTE).toMatchObject({
      is_blocked: false,
      effective_priority: "P1",
      priority_source_id: "D_SHOWER",
      is_priority_inherited: true,
      blast_radius: {
        total: 5,
        downstream_ids: ["D_GUTTER", "D_MIRROR", "D_SHOWER", "D_SKYLIGHT", "T_INSTALL_SHOWER"],
        immediately_unblocks_ids: ["D_SHOWER", "D_SKYLIGHT", "T_INSTALL_SHOWER"],
        partially_unblocks_ids: ["D_GUTTER", "D_MIRROR"],
      },
    });

    // T_INSTALL_SHOWER: inherits blocking from D_SHOWER and P1 from D_SHOWER
    expect(core.tasks.T_INSTALL_SHOWER).toMatchObject({
      is_blocked: true,
      blocking_reasons: [{ kind: "inherited_from_deliverable", deliverable_id: "D_SHOWER" }],
      root_blockers: [
        { node_id: "T_QUOTE", entity_type: "task", kind: "actionable_task", unlock_date: null },
      ],
      effective_priority: "P1",
      priority_source_id: "D_SHOWER",
      is_priority_inherited: true,
    });

    // D_GUTTER: transitively blocked by D_SKYLIGHT <- T_QUOTE
    expect(core.deliverables.D_GUTTER).toMatchObject({
      is_blocked: true,
      blocking_reasons: [{ kind: "depends_on", source_id: "D_SKYLIGHT" }],
      root_blockers: [
        { node_id: "T_QUOTE", entity_type: "task", kind: "actionable_task", unlock_date: null },
      ],
    });

    // G_PLAN_BATH rolls P2 up to G_PLAN
    expect(core.gates.G_PLAN_BATH).toMatchObject({
      is_blocked: false,
      effective_priority: "P2",
      priority_source_id: "D_MIRROR",
      is_priority_inherited: true,
    });
    expect(core.gates.G_PLAN).toMatchObject({
      is_blocked: false,
      is_rollup_umbrella: true,
      locked_sub_gate_count: 1,
      effective_priority: "P2",
      priority_source_id: "D_MIRROR",
      is_priority_inherited: true,
    });

    // T_TICKET: unblocked via ADVANCES, delegates G_FIBER, keeps own P2 (G_FIBER has no priority -> P3 fallback)
    expect(core.tasks.T_TICKET).toMatchObject({
      is_blocked: false,
      effective_priority: "P2",
      priority_source_id: "T_TICKET",
      is_priority_inherited: false,
      blast_radius: {
        total: 1,
        downstream_ids: ["G_FIBER"],
        immediately_unblocks_ids: [],
        partially_unblocks_ids: ["G_FIBER"],
      },
    });
    expect(core.gates.G_FIBER).toMatchObject({
      is_blocked: false,
      effective_priority: "P3",
      priority_source_id: null,
      is_priority_inherited: false,
      delegated_to_task_ids: ["T_TICKET"],
      is_delegated: true,
    });
  });

  it("handles empty graphs, Task PARENT_OF priority propagation, root-blocker tie-breaking, and multi-ancestor blast radius simulation", () => {
    // Empty graph
    const emptyCore = runCore(buildTestGraph());
    expect(emptyCore).toEqual({ gates: {}, deliverables: {}, tasks: {} });

    // Multi-ancestor blast radius + FULFILLS cache hit + root-blocker tie-breaking
    const graph = buildTestGraph({
      gates: [
        makeGate("G_X", { status: "locked", priority: "P2" }),
        makeGate("G_OTHER", { status: "locked", priority: "P2" }),
        makeGate("G_DATE_A", { status: "locked", unlock_date: "2026-06-01", priority: "P1" }),
        makeGate("G_DATE_B", { status: "locked", unlock_date: "2026-07-01", priority: "P1" }),
      ],
      deliverables: [
        makeDeliverable("D_SHARED", { status: "planned", priority: "P2" }),
        makeDeliverable("D_MULTI_DATE", { status: "planned", priority: "P2" }),
      ],
      tasks: [
        // Parent P0 propagates down to child & grandchild
        makeTask("T_ANC_P0", { status: "todo", priority: "P0" }),
        makeTask("T_CHILD", { parent_id: "T_ANC_P0", status: "todo", priority: "P3" }),
        makeTask("T_GRANDCHILD", { parent_id: "T_CHILD", status: "todo", priority: "P3" }),
        // Sibling child also fulfilling D_SHARED so hypoBlockedCache hits D_SHARED and T_ANC_P0
        makeTask("T_CHILD_2", { parent_id: "T_ANC_P0", status: "todo", priority: "P2" }),
        // Unblocked parent task with deferred child -> root blocker emits deferred_dependency
        makeTask("T_UNBLOCKED_PARENT", { status: "todo", priority: "P2" }),
        makeTask("T_DEF_CHILD", {
          parent_id: "T_UNBLOCKED_PARENT",
          status: "deferred",
          priority: "P2",
        }),
        makeTask("T_WAITS_ON_STALLED_PARENT", { status: "todo", priority: "P2" }),
      ],
      edges: {
        depends_on: [
          { from_id: "T_ANC_P0", to_id: "G_OTHER" },
          { from_id: "D_SHARED", to_id: "G_X" },
          { from_id: "D_SHARED", to_id: "G_OTHER" },
          { from_id: "T_CHILD", to_id: "G_X" },
          { from_id: "D_MULTI_DATE", to_id: "G_DATE_B" },
          { from_id: "D_MULTI_DATE", to_id: "G_DATE_A" },
          { from_id: "T_WAITS_ON_STALLED_PARENT", to_id: "T_UNBLOCKED_PARENT" },
        ],
        fulfills: [
          { task_id: "T_CHILD", deliverable_id: "D_SHARED" },
          { task_id: "T_CHILD_2", deliverable_id: "D_SHARED" },
        ],
      },
    });

    const core = runCore(graph, DEFAULT_TODAY);

    // Task PARENT_OF priority propagation: T_CHILD & T_GRANDCHILD inherit P0 from T_ANC_P0
    expect(core.tasks.T_CHILD).toMatchObject({
      effective_priority: "P0",
      priority_source_id: "T_ANC_P0",
      is_priority_inherited: true,
    });
    expect(core.tasks.T_GRANDCHILD).toMatchObject({
      effective_priority: "P0",
      priority_source_id: "T_ANC_P0",
      is_priority_inherited: true,
    });

    // Resolving G_X alone cannot unblock D_SHARED, T_ANC_P0, T_CHILD, T_CHILD_2, or T_GRANDCHILD because G_OTHER still blocks T_ANC_P0 and D_SHARED
    expect(core.gates.G_X?.blast_radius).toEqual({
      total: 5,
      downstream_ids: ["D_SHARED", "T_ANC_P0", "T_CHILD", "T_CHILD_2", "T_GRANDCHILD"],
      immediately_unblocks_ids: [],
      partially_unblocks_ids: ["D_SHARED", "T_ANC_P0", "T_CHILD", "T_CHILD_2", "T_GRANDCHILD"],
    });

    // Two unlock_date root blockers of equal priority sort deterministically by node_id
    expect(core.deliverables.D_MULTI_DATE?.root_blockers).toEqual([
      { node_id: "G_DATE_A", entity_type: "gate", kind: "unlock_date", unlock_date: "2026-06-01" },
      { node_id: "G_DATE_B", entity_type: "gate", kind: "unlock_date", unlock_date: "2026-07-01" },
    ]);
    expect(core.deliverables.D_MULTI_DATE?.is_date_only_wait).toBe(true);

    // Unblocked parent task with deferred child surfaces deferred_dependency
    expect(core.tasks.T_WAITS_ON_STALLED_PARENT?.root_blockers).toEqual([
      {
        node_id: "T_DEF_CHILD",
        entity_type: "task",
        kind: "deferred_dependency",
        unlock_date: null,
      },
    ]);
  });

  it("remains visited-guarded and terminates cleanly even if given cyclic task/gate parent chains", () => {
    const graph = buildTestGraph({
      gates: [
        makeGate("G_CYC_1", { status: "locked", parent_id: "G_CYC_2" }),
        makeGate("G_CYC_2", { status: "locked", parent_id: "G_CYC_1" }),
      ],
      tasks: [
        makeTask("T_CYC_1", { status: "todo", parent_id: "T_CYC_2" }),
        makeTask("T_CYC_2", { status: "todo", parent_id: "T_CYC_1" }),
      ],
    });

    const core = runCore(graph, DEFAULT_TODAY);
    expect(core.gates.G_CYC_1?.effective_priority).toBe("P3");
    expect(core.tasks.T_CYC_1?.is_blocked).toBe(false);
  });
});

describe("deriveCoreState — Recurring Maintenance State & Priority Isolation (AC-2)", () => {
  const MONTHLY_RULE = {
    mode: "after_completion",
    interval: 1,
    unit: "month",
  } as const;

  it("isolates recurring task priority from propagating upstream over outgoing DEPENDS_ON", () => {
    const graph = buildTestGraph({
      gates: [makeGate("G_PERMIT", { status: "locked", priority: null })],
      deliverables: [makeDeliverable("D_HVAC", { status: "planned", priority: "P3" })],
      tasks: [
        makeTask("T_REC_P0", {
          status: "todo",
          priority: "P0",
          recurrence: MONTHLY_RULE,
          scheduled_date: null,
        }),
        makeTask("T_REC_DEFERRED", {
          status: "deferred",
          priority: "P0",
          recurrence: MONTHLY_RULE,
        }),
      ],
      edges: {
        depends_on: [
          { from_id: "T_REC_P0", to_id: "D_HVAC" },
          { from_id: "T_REC_DEFERRED", to_id: "D_HVAC" },
          { from_id: "D_HVAC", to_id: "G_PERMIT" },
        ],
      },
    });

    const core = runCore(graph, "2026-05-10");

    // Recurring P0 must NOT elevate D_HVAC or G_PERMIT above P3
    expect(core.deliverables.D_HVAC?.effective_priority).toBe("P3");
    expect(core.deliverables.D_HVAC?.is_priority_inherited).toBe(false);
    expect(core.gates.G_PERMIT?.effective_priority).toBe("P3");
    expect(core.gates.G_PERMIT?.priority_source_id).toBe("D_HVAC");

    // Recurring task keeps its own priority and never inherits
    expect(core.tasks.T_REC_P0?.effective_priority).toBe("P0");
    expect(core.tasks.T_REC_P0?.priority_source_id).toBe("T_REC_P0");
    expect(core.tasks.T_REC_P0?.is_priority_inherited).toBe(false);
    expect(core.tasks.T_REC_P0?.is_blocked).toBe(true);

    expect(core.tasks.T_REC_DEFERRED?.effective_priority).toBe("P0");
    expect(core.tasks.T_REC_DEFERRED?.is_priority_inherited).toBe(false);
  });

  it("derives recurring_urgency and is_within_recurring_lead_window across all lifecycle and date states", () => {
    const today = "2026-05-10";
    const graph = buildTestGraph({
      deliverables: [makeDeliverable("D_OPEN", { status: "planned", priority: "P2" })],
      tasks: [
        makeTask("T_NEEDS_SCHED", { recurrence: MONTHLY_RULE, scheduled_date: null }),
        makeTask("T_OVERDUE", { recurrence: MONTHLY_RULE, scheduled_date: "2026-05-09" }),
        makeTask("T_TODAY", { recurrence: MONTHLY_RULE, scheduled_date: "2026-05-10" }),
        makeTask("T_COMING_1D", { recurrence: MONTHLY_RULE, scheduled_date: "2026-05-11" }),
        makeTask("T_COMING_7D", { recurrence: MONTHLY_RULE, scheduled_date: "2026-05-17" }),
        makeTask("T_FAR_8D", { recurrence: MONTHLY_RULE, scheduled_date: "2026-05-18" }),
        makeTask("T_IN_PROGRESS_FAR", {
          status: "in_progress",
          recurrence: MONTHLY_RULE,
          scheduled_date: "2026-06-01",
        }),
        makeTask("T_BLOCKED", { recurrence: MONTHLY_RULE, scheduled_date: "2026-05-01" }),
        makeTask("T_PAUSED", {
          status: "deferred",
          recurrence: MONTHLY_RULE,
          scheduled_date: "2026-05-01",
        }),
        makeTask("T_RETIRED", {
          status: "canceled",
          recurrence: MONTHLY_RULE,
          scheduled_date: "2026-05-01",
        }),
        makeTask("T_ONE_TIME", { recurrence: null, scheduled_date: "2026-05-10" }),
      ],
      edges: {
        depends_on: [{ from_id: "T_BLOCKED", to_id: "D_OPEN" }],
      },
    });

    const core = runCore(graph, today);

    expect(core.tasks.T_NEEDS_SCHED).toMatchObject({
      is_recurring: true,
      is_within_recurring_lead_window: true,
      recurring_urgency: "needs_schedule",
    });
    expect(core.tasks.T_OVERDUE).toMatchObject({
      is_recurring: true,
      is_within_recurring_lead_window: true,
      recurring_urgency: "overdue",
    });
    expect(core.tasks.T_TODAY).toMatchObject({
      is_recurring: true,
      is_within_recurring_lead_window: true,
      recurring_urgency: "due_today",
    });
    expect(core.tasks.T_COMING_1D).toMatchObject({
      is_recurring: true,
      is_within_recurring_lead_window: true,
      recurring_urgency: "coming_up",
    });
    expect(core.tasks.T_COMING_7D).toMatchObject({
      is_recurring: true,
      is_within_recurring_lead_window: true,
      recurring_urgency: "coming_up",
    });
    expect(core.tasks.T_FAR_8D).toMatchObject({
      is_recurring: true,
      is_within_recurring_lead_window: false,
      recurring_urgency: "far_future",
    });
    expect(core.tasks.T_IN_PROGRESS_FAR).toMatchObject({
      is_recurring: true,
      is_within_recurring_lead_window: false,
      recurring_urgency: "far_future",
    });
    expect(core.tasks.T_BLOCKED).toMatchObject({
      is_recurring: true,
      is_within_recurring_lead_window: false,
      recurring_urgency: null,
    });
    expect(core.tasks.T_PAUSED).toMatchObject({
      is_recurring: true,
      is_within_recurring_lead_window: false,
      recurring_urgency: null,
    });
    expect(core.tasks.T_RETIRED).toMatchObject({
      is_recurring: true,
      is_within_recurring_lead_window: false,
      recurring_urgency: null,
    });
    expect(core.tasks.T_ONE_TIME).toMatchObject({
      is_recurring: false,
      is_within_recurring_lead_window: false,
      recurring_urgency: null,
    });
  });

  it("computes last_completed_on, occurrence_completion_count, and has_occurrence_history even after conversion or retirement", () => {
    const graph = buildTestGraph({
      tasks: [
        makeTask("T_CONVERTED", { recurrence: null, status: "todo" }),
        makeTask("T_SKIP_ONLY", { recurrence: MONTHLY_RULE, status: "canceled" }),
        makeTask("T_NO_HIST", { recurrence: MONTHLY_RULE, status: "todo" }),
      ],
      timeline: [
        {
          id: "tl-1",
          entity_id: "T_CONVERTED",
          created_at: "2026-04-01T10:00:00Z",
          kind: "system",
          event: {
            type: "occurrence_completed",
            completed_on: "2026-04-15",
            previous_scheduled_date: "2026-04-15",
            next_scheduled_date: "2026-05-15",
          },
        },
        {
          // Backdated earlier entry logged later in timeline; max completed_on must still be 2026-04-15
          id: "tl-2",
          entity_id: "T_CONVERTED",
          created_at: "2026-04-20T10:00:00Z",
          kind: "system",
          event: {
            type: "occurrence_completed",
            completed_on: "2026-03-10",
            previous_scheduled_date: "2026-03-10",
            next_scheduled_date: "2026-04-10",
          },
        },
        {
          id: "tl-3",
          entity_id: "T_SKIP_ONLY",
          created_at: "2026-04-05T10:00:00Z",
          kind: "system",
          event: {
            type: "occurrence_skipped",
            skipped_on: "2026-04-05",
            previous_scheduled_date: "2026-04-05",
            next_scheduled_date: "2026-05-05",
          },
        },
      ],
    });

    const core = runCore(graph, "2026-05-10");

    expect(core.tasks.T_CONVERTED).toMatchObject({
      is_recurring: false,
      last_completed_on: "2026-04-15",
      occurrence_completion_count: 2,
      has_occurrence_history: true,
    });
    expect(core.tasks.T_SKIP_ONLY).toMatchObject({
      is_recurring: true,
      last_completed_on: null,
      occurrence_completion_count: 0,
      has_occurrence_history: true,
    });
    expect(core.tasks.T_NO_HIST).toMatchObject({
      last_completed_on: null,
      occurrence_completion_count: 0,
      has_occurrence_history: false,
    });
  });
});

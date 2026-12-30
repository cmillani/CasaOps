import { describe, expect, it } from "vitest";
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
import { DEFAULT_GRAPH_FILTER_STATE } from "./filters";
import { classifyGraphNodeVisualState, projectGraphCanvas } from "./projection";
import type { GraphFilterState } from "./types";

const NOW = "2026-05-10T10:00:00Z";
const TODAY = "2026-05-10";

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
    role_or_trade: "Vendor",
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
    queues?: Partial<DerivedGraphState["queues"]>;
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
      deferred: [],
      ...overrides.queues,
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

describe("classifyGraphNodeVisualState (AC-2 8-state priority order)", () => {
  it("classifies resolved, pinned, deferred_conflict, deferred, ready, and upcoming_date in strict priority order", () => {
    const graph = makeGraph({
      gates: {
        "gt-unlocked": makeGate("gt-unlocked", "Permit", { status: "unlocked" }),
        "gt-ready": makeGate("gt-ready", "Ready Gate"),
        "gt-date": makeGate("gt-date", "Utility Window", { unlock_date: "2026-06-05" }),
        "gt-dual": makeGate("gt-dual", "Dual Gate", { unlock_date: "2026-06-15" }),
      },
      deliverables: {
        "dl-done": makeDeliverable("dl-done", "Done Outcome", { status: "done" }),
        "dl-canceled": makeDeliverable("dl-canceled", "Canceled Outcome", { status: "canceled" }),
        "dl-ready": makeDeliverable("dl-ready", "Ready Outcome"),
      },
      tasks: {
        "tk-conflict": makeTask("tk-conflict", "Paused Blocker", { status: "deferred" }),
        "tk-paused": makeTask("tk-paused", "Paused Leaf", { status: "deferred" }),
        "tk-inherited": makeTask("tk-inherited", "Install Shower"),
      },
    });
    const derived = makeDerived(graph, {
      gates: {
        "gt-ready": { is_ready_to_unlock: true },
        "gt-date": {
          is_blocked: true,
          is_date_only_wait: true,
          blocking_reasons: [
            { kind: "unlock_date", gate_id: "gt-date", unlock_date: "2026-06-05" },
          ],
        },
        "gt-dual": {
          is_blocked: true,
          is_date_only_wait: false,
          blocking_reasons: [
            { kind: "depends_on", source_id: "tk-conflict" },
            { kind: "unlock_date", gate_id: "gt-dual", unlock_date: "2026-06-15" },
          ],
        },
      },
      deliverables: {
        "dl-ready": { is_ready_to_complete: true },
      },
      tasks: {
        "tk-inherited": {
          is_blocked: true,
          blocking_reasons: [{ kind: "inherited_from_deliverable", deliverable_id: "dl-ready" }],
        },
      },
      queues: {
        deferred: [
          {
            entity_id: "tk-conflict",
            entity_type: "task",
            active_blocked_dependent_ids: ["gt-dual", "dl-ready"],
          },
          {
            entity_id: "tk-paused",
            entity_type: "task",
            active_blocked_dependent_ids: [],
          },
        ],
      },
    });

    expect(classifyGraphNodeVisualState(graph, derived, "gt-unlocked", TODAY)).toMatchObject({
      visualState: "resolved",
      statusLabel: "Unlocked",
      statusDetail: null,
    });
    expect(
      classifyGraphNodeVisualState(graph, derived, "dl-done", TODAY, {
        pinnedCompletedId: "dl-done",
      }),
    ).toMatchObject({
      visualState: "resolved",
      statusLabel: "Done",
      statusDetail: "Pinned",
    });
    expect(classifyGraphNodeVisualState(graph, derived, "dl-canceled", TODAY)).toMatchObject({
      visualState: "resolved",
      statusLabel: "Canceled",
    });

    expect(classifyGraphNodeVisualState(graph, derived, "tk-conflict", TODAY)).toMatchObject({
      visualState: "deferred_conflict",
      statusLabel: "Paused · Blocking 2",
      deferredConflictCount: 2,
    });
    expect(classifyGraphNodeVisualState(graph, derived, "tk-paused", TODAY)).toMatchObject({
      visualState: "deferred",
      statusLabel: "Paused",
      deferredConflictCount: 0,
    });

    expect(classifyGraphNodeVisualState(graph, derived, "gt-ready", TODAY)).toMatchObject({
      visualState: "ready",
      statusLabel: "Ready",
    });
    expect(classifyGraphNodeVisualState(graph, derived, "dl-ready", TODAY)).toMatchObject({
      visualState: "ready",
      statusLabel: "Ready",
    });

    expect(classifyGraphNodeVisualState(graph, derived, "gt-date", TODAY)).toMatchObject({
      visualState: "upcoming_date",
      statusLabel: "Wait date · Jun 5",
      waitDateLabel: "Wait date · Jun 5",
    });

    expect(classifyGraphNodeVisualState(graph, derived, "gt-dual", TODAY)).toMatchObject({
      visualState: "blocked",
      statusLabel: "Blocked",
      waitDateLabel: "Wait date · Jun 15",
      statusDetail: "Wait date · Jun 15",
    });

    expect(classifyGraphNodeVisualState(graph, derived, "tk-inherited", TODAY)).toMatchObject({
      visualState: "blocked",
      statusLabel: "Blocked",
      statusDetail: "Blocked via Ready Outcome",
    });
  });

  it("classifies waiting_external (with contact fallback & overdue cues) and routes active rollups to actionable In progress", () => {
    const graph = makeGraph({
      contacts: {
        "ct-1": makeContact("ct-1", "Alex Rivera"),
        "ct-long": makeContact("ct-long", "Metropolitan Municipal Utility Inspection Department"),
      },
      gates: {
        "gt-wait": makeGate("gt-wait", "Inspection Gate", {
          ball_in_court: "external",
          follow_up_date: "2026-05-07",
        }),
        "gt-rollup": makeGate("gt-rollup", "Umbrella Utility", {
          ball_in_court: "external",
        }),
        "gt-watch": makeGate("gt-watch", "Passive Gate", {
          ball_in_court: "none",
          follow_up_date: "2026-05-08",
        }),
      },
      deliverables: {
        "dl-active": makeDeliverable("dl-active", "Shower Enclosure"),
        "dl-needs-step": makeDeliverable("dl-needs-step", "Kitchen Cabinets"),
      },
      tasks: {
        "tk-wait-fallback": makeTask("tk-wait-fallback", "Await Glazing Quote", {
          ball_in_court: "external",
        }),
        "tk-wait-overdue-gate": makeTask("tk-wait-overdue-gate", "Follow Up Ticket", {
          ball_in_court: "external",
        }),
        "tk-wait-none": makeTask("tk-wait-none", "Await Reply", {
          ball_in_court: "external",
        }),
        "tk-rollup": makeTask("tk-rollup", "Parent Vendor Work", {
          ball_in_court: "external",
        }),
        "tk-me": makeTask("tk-me", "Request Quotes", {
          ball_in_court: "me",
        }),
      },
      edges: {
        depends_on: [],
        fulfills: [],
        advances: [],
        in_space: [],
        in_bundle: [],
        has_contact: [{ entity_id: "gt-wait", contact_id: "ct-1", role: null }],
      },
    });
    const derived = makeDerived(graph, {
      gates: {
        "gt-rollup": { locked_sub_gate_count: 2, is_rollup_umbrella: true },
      },
      tasks: {
        "tk-wait-overdue-gate": { overdue_pushed_gate_ids: ["gt-wait"] },
        "tk-rollup": { unresolved_child_count: 1 },
      },
      task_contact_fallbacks: {
        "tk-wait-fallback": {
          kind: "inherited_selected",
          contact_ids: ["ct-long"],
          bundle_ids: ["bn-1"],
        },
        "tk-wait-overdue-gate": { kind: "direct", contact_ids: ["ct-1"] },
        "tk-wait-none": { kind: "none" },
      },
      queues: {
        needs_next_action: [
          {
            entity_id: "dl-needs-step",
            entity_type: "deliverable",
            reason: "no_delivery_step_yet",
          },
        ],
        passive_watch: ["gt-watch"],
      },
    });

    // Gate waiting on direct contact with overdue follow_up_date
    expect(classifyGraphNodeVisualState(graph, derived, "gt-wait", TODAY)).toMatchObject({
      visualState: "waiting_external",
      statusLabel: "Waiting on Alex Rivera",
      isOverdue: true,
      overdueDays: 3,
    });

    // Task waiting on long contact name truncated cleanly
    const longContactState = classifyGraphNodeVisualState(
      graph,
      derived,
      "tk-wait-fallback",
      TODAY,
    );
    expect(longContactState.visualState).toBe("waiting_external");
    expect(longContactState.statusLabel.startsWith("Waiting on ")).toBe(true);
    expect(longContactState.statusLabel.endsWith("…")).toBe(true);
    expect(longContactState.isOverdue).toBe(false);

    // Task with overdue_pushed_gate_ids surfaces overdue cue
    expect(
      classifyGraphNodeVisualState(graph, derived, "tk-wait-overdue-gate", TODAY),
    ).toMatchObject({
      visualState: "waiting_external",
      statusLabel: "Waiting on Alex Rivera",
      isOverdue: true,
      overdueDays: 3,
    });

    // Task with no contact falls back to "Waiting on external"
    expect(classifyGraphNodeVisualState(graph, derived, "tk-wait-none", TODAY)).toMatchObject({
      visualState: "waiting_external",
      statusLabel: "Waiting on external",
      isOverdue: false,
    });

    // Active rollup containers NEVER route to waiting_external
    expect(classifyGraphNodeVisualState(graph, derived, "gt-rollup", TODAY)).toMatchObject({
      visualState: "actionable",
      statusLabel: "In progress",
    });
    expect(classifyGraphNodeVisualState(graph, derived, "tk-rollup", TODAY)).toMatchObject({
      visualState: "actionable",
      statusLabel: "In progress",
    });

    // Actionable variants
    expect(classifyGraphNodeVisualState(graph, derived, "tk-me", TODAY)).toMatchObject({
      visualState: "actionable",
      statusLabel: "Actionable now",
    });
    expect(classifyGraphNodeVisualState(graph, derived, "dl-needs-step", TODAY)).toMatchObject({
      visualState: "actionable",
      statusLabel: "Needs step",
    });
    expect(classifyGraphNodeVisualState(graph, derived, "dl-active", TODAY)).toMatchObject({
      visualState: "actionable",
      statusLabel: "In progress",
    });
    expect(classifyGraphNodeVisualState(graph, derived, "gt-watch", TODAY)).toMatchObject({
      visualState: "actionable",
      statusLabel: "Passive Watch",
      isOverdue: true,
      overdueDays: 2,
    });
  });
});

describe("projectGraphCanvas (AC-2, AC-3, AC-5, AC-10)", () => {
  it("projects strictly blockable nodes and all 4 edge types oriented Prerequisite -> Dependent with inherited-block cues and impact badges", () => {
    const graph = makeGraph({
      spaces: { "sp-bath": makeSpace("sp-bath", "Bath 1") },
      bundles: { "bn-1": makeBundle("bn-1", "Glazing Combo") },
      contacts: { "ct-1": makeContact("ct-1", "Alex Rivera") },
      gates: {
        "gt-umbrella": makeGate("gt-umbrella", "Utility Service"),
        "gt-sub": makeGate("gt-sub", "Meter Set", { parent_id: "gt-umbrella" }),
      },
      deliverables: {
        "dl-shower": makeDeliverable("dl-shower", "Shower Enclosure"),
      },
      tasks: {
        "tk-quotes": makeTask("tk-quotes", "Request Glazing Quotes", {
          execution_type: "outreach",
        }),
        "tk-install": makeTask("tk-install", "Install Shower Enclosure", {
          execution_type: "vendor",
        }),
        "tk-sub": makeTask("tk-sub", "Seal Edges", {
          parent_id: "tk-install",
          execution_type: "diy",
        }),
        "tk-push": makeTask("tk-push", "Follow Up Utility Ticket", {
          execution_type: "coordination",
        }),
      },
      edges: {
        depends_on: [{ from_id: "dl-shower", to_id: "tk-quotes" }],
        fulfills: [{ task_id: "tk-install", deliverable_id: "dl-shower" }],
        advances: [{ task_id: "tk-push", gate_id: "gt-sub" }],
        in_space: [{ entity_id: "dl-shower", space_id: "sp-bath" }],
        in_bundle: [{ entity_id: "dl-shower", bundle_id: "bn-1" }],
        has_contact: [{ entity_id: "gt-umbrella", contact_id: "ct-1", role: null }],
      },
    });
    const derived = makeDerived(graph, {
      deliverables: {
        "dl-shower": {
          is_blocked: true,
          blocking_reasons: [{ kind: "depends_on", source_id: "tk-quotes" }],
          root_blockers: [
            {
              node_id: "tk-quotes",
              entity_type: "task",
              kind: "actionable_task",
              unlock_date: null,
            },
          ],
        },
      },
      tasks: {
        "tk-quotes": {
          blast_radius: {
            total: 3,
            downstream_ids: ["dl-shower", "tk-install", "tk-sub"],
            immediately_unblocks_ids: ["dl-shower"],
            partially_unblocks_ids: ["tk-install", "tk-sub"],
          },
        },
        "tk-install": {
          is_blocked: true,
          unresolved_child_count: 1,
          blocking_reasons: [{ kind: "inherited_from_deliverable", deliverable_id: "dl-shower" }],
          root_blockers: [
            {
              node_id: "tk-quotes",
              entity_type: "task",
              kind: "actionable_task",
              unlock_date: null,
            },
          ],
        },
        "tk-sub": {
          is_blocked: true,
          blocking_reasons: [{ kind: "inherited_from_parent_task", ancestor_id: "tk-install" }],
          root_blockers: [
            {
              node_id: "tk-quotes",
              entity_type: "task",
              kind: "actionable_task",
              unlock_date: null,
            },
          ],
        },
        "tk-push": {
          blast_radius: {
            total: 2,
            downstream_ids: ["gt-sub", "gt-umbrella"],
            immediately_unblocks_ids: [],
            partially_unblocks_ids: ["gt-sub", "gt-umbrella"],
          },
        },
      },
    });

    const result = projectGraphCanvas(graph, derived, DEFAULT_GRAPH_FILTER_STATE, TODAY);

    // Never plots Space, Bundle, or Contact
    expect(result.nodes.map((n) => n.id)).not.toContain("sp-bath");
    expect(result.nodes.map((n) => n.id)).not.toContain("bn-1");
    expect(result.nodes.map((n) => n.id)).not.toContain("ct-1");
    expect(result.counts.totalBlockableCount).toBe(7);
    expect(result.counts.visibleCount).toBe(7);

    // Verify all 4 edge types oriented Prerequisite -> Dependent
    const dependsEdge = result.edges.find((e) => e.kind === "depends_on");
    expect(dependsEdge).toMatchObject({
      source: "tk-quotes",
      target: "dl-shower",
      legendLabel: "Blocks",
      tooltipText: "“Request Glazing Quotes” blocks “Shower Enclosure”",
      isSourceResolved: false,
      carriesInheritedBlock: false,
    });

    const fulfillsEdge = result.edges.find((e) => e.kind === "fulfills");
    expect(fulfillsEdge).toMatchObject({
      source: "tk-install",
      target: "dl-shower",
      legendLabel: "Delivers",
      carriesInheritedBlock: true,
      tooltipText:
        "“Install Shower Enclosure” delivers “Shower Enclosure” · Inherits block from “Shower Enclosure”",
    });

    const advancesEdge = result.edges.find((e) => e.kind === "advances");
    expect(advancesEdge).toMatchObject({
      source: "tk-push",
      target: "gt-sub",
      legendLabel: "Pushes Gate",
      tooltipText:
        "“Follow Up Utility Ticket” pushes Gate “Meter Set” (stays unblocked while Gate is locked)",
      carriesInheritedBlock: false,
    });

    const taskParentEdge = result.edges.find(
      (e) => e.kind === "parent_of" && e.source === "tk-sub",
    );
    expect(taskParentEdge).toMatchObject({
      source: "tk-sub",
      target: "tk-install",
      legendLabel: "Part of",
      carriesInheritedBlock: true,
      tooltipText:
        "“Seal Edges” is part of “Install Shower Enclosure” · Inherits block from “Install Shower Enclosure”",
    });

    const gateParentEdge = result.edges.find(
      (e) => e.kind === "parent_of" && e.source === "gt-sub",
    );
    expect(gateParentEdge).toMatchObject({
      source: "gt-sub",
      target: "gt-umbrella",
      legendLabel: "Part of",
      carriesInheritedBlock: false,
    });

    // Inherited block source info on tasks
    expect(result.nodesById.get("tk-install")?.inheritedBlockSource).toEqual({
      id: "dl-shower",
      title: "Shower Enclosure",
      kind: "deliverable",
    });
    expect(result.nodesById.get("tk-sub")?.inheritedBlockSource).toEqual({
      id: "tk-install",
      title: "Install Shower Enclosure",
      kind: "task",
    });

    // Unlocks vs Helps move badge rules
    expect(result.nodesById.get("tk-quotes")).toMatchObject({
      impactBadgeKind: "unlocks",
      impactBadgeCount: 3,
      visibleDownstreamCount: 3,
      hiddenDownstreamCount: 0,
    });
    expect(result.nodesById.get("tk-push")).toMatchObject({
      impactBadgeKind: "helps_move",
      impactBadgeCount: 2,
    });
    expect(result.nodesById.get("gt-umbrella")).toMatchObject({
      impactBadgeKind: "none",
      impactBadgeCount: 0,
      primarySpaceLabel: "Any room",
    });
  });

  it("preserves 1-hop cross-scope boundaries, inherited root blockers, +K upstream cutoff, and +H outside filter downstream counts (AC-3)", () => {
    const graph = makeGraph({
      spaces: {
        "sp-bath": makeSpace("sp-bath", "Bath 1"),
        "sp-kitchen": makeSpace("sp-kitchen", "Kitchen"),
      },
      deliverables: {
        "dl-bath": makeDeliverable("dl-bath", "Bath Vanity"),
        "dl-kitchen": makeDeliverable("dl-kitchen", "Kitchen Plumbing"),
      },
      tasks: {
        "tk-kitchen-upstream": makeTask("tk-kitchen-upstream", "Order Manifold"),
        "tk-far-upstream": makeTask("tk-far-upstream", "Approve Layout"),
        "tk-kitchen-down": makeTask("tk-kitchen-down", "Install Sink"),
      },
      edges: {
        depends_on: [
          { from_id: "dl-bath", to_id: "dl-kitchen" },
          { from_id: "dl-kitchen", to_id: "tk-kitchen-upstream" },
          { from_id: "tk-kitchen-upstream", to_id: "tk-far-upstream" },
          { from_id: "tk-kitchen-down", to_id: "dl-bath" },
        ],
        fulfills: [],
        advances: [],
        in_space: [
          { entity_id: "dl-bath", space_id: "sp-bath" },
          { entity_id: "dl-kitchen", space_id: "sp-kitchen" },
          { entity_id: "tk-kitchen-upstream", space_id: "sp-kitchen" },
          { entity_id: "tk-far-upstream", space_id: "sp-kitchen" },
          { entity_id: "tk-kitchen-down", space_id: "sp-kitchen" },
        ],
        in_bundle: [],
        has_contact: [],
      },
    });

    const derived = makeDerived(graph, {
      deliverables: {
        "dl-bath": {
          is_blocked: true,
          blocking_reasons: [{ kind: "depends_on", source_id: "dl-kitchen" }],
          root_blockers: [
            {
              node_id: "tk-far-upstream",
              entity_type: "task",
              kind: "actionable_task",
              unlock_date: null,
            },
          ],
          blast_radius: {
            total: 1,
            downstream_ids: ["tk-kitchen-down"],
            immediately_unblocks_ids: ["tk-kitchen-down"],
            partially_unblocks_ids: [],
          },
        },
        "dl-kitchen": {
          is_blocked: true,
          blocking_reasons: [{ kind: "depends_on", source_id: "tk-kitchen-upstream" }],
          root_blockers: [
            {
              node_id: "tk-far-upstream",
              entity_type: "task",
              kind: "actionable_task",
              unlock_date: null,
            },
          ],
          blast_radius: {
            total: 3,
            downstream_ids: ["dl-bath", "tk-kitchen-down", "tk-other-hidden"],
            immediately_unblocks_ids: ["dl-bath"],
            partially_unblocks_ids: ["tk-kitchen-down", "tk-other-hidden"],
          },
        },
      },
      tasks: {
        "tk-kitchen-upstream": {
          is_blocked: true,
          blocking_reasons: [{ kind: "depends_on", source_id: "tk-far-upstream" }],
          root_blockers: [
            {
              node_id: "tk-far-upstream",
              entity_type: "task",
              kind: "actionable_task",
              unlock_date: null,
            },
          ],
        },
      },
    });

    const filters: GraphFilterState = {
      ...DEFAULT_GRAPH_FILTER_STATE,
      spaceIds: ["sp-bath"],
    };

    const result = projectGraphCanvas(graph, derived, filters, TODAY);

    // Bath Vanity is in_scope; Kitchen Plumbing & Install Sink are 1-hop boundaries;
    // Order Manifold & Approve Layout are 2+ hops out (hidden out-of-scope)
    expect(result.nodesById.get("dl-bath")).toMatchObject({
      scopeRole: "in_scope",
      primarySpaceLabel: "Bath 1",
      hiddenUpstreamOutsideFilterCount: 0,
    });
    expect(result.nodesById.get("dl-kitchen")).toMatchObject({
      scopeRole: "boundary",
      primarySpaceLabel: "Kitchen",
      hiddenUpstreamOutsideFilterCount: 2,
      visibleDownstreamCount: 2,
      hiddenDownstreamCount: 1,
    });
    expect(result.nodesById.get("tk-kitchen-down")).toMatchObject({
      scopeRole: "boundary",
      hiddenUpstreamOutsideFilterCount: 0,
    });
    expect(result.nodesById.has("tk-kitchen-upstream")).toBe(false);
    expect(result.nodesById.has("tk-far-upstream")).toBe(false);
    expect(result.counts.hiddenOutOfScopeCount).toBe(2);
    expect(result.counts.activeScopeFilterCount).toBe(1);
  });

  it("does not traverse through visible nodes in hiddenUpstreamOutsideFilterCount, while counting a downstream boundary's own hidden direct blocker", () => {
    const graph = makeGraph({
      spaces: {
        "sp-bath": makeSpace("sp-bath", "Bath 1"),
        "sp-kitchen": makeSpace("sp-kitchen", "Kitchen"),
      },
      deliverables: {
        "dl-bath": makeDeliverable("dl-bath", "Bath Vanity"),
        "dl-kitchen": makeDeliverable("dl-kitchen", "Kitchen Plumbing"),
      },
      tasks: {
        "tk-kitchen-upstream": makeTask("tk-kitchen-upstream", "Order Manifold"),
        "tk-kitchen-down-clean": makeTask("tk-kitchen-down-clean", "Install Sink"),
        "tk-kitchen-down-blocked": makeTask("tk-kitchen-down-blocked", "Install Faucet"),
        "tk-hidden-faucet-supply": makeTask("tk-hidden-faucet-supply", "Order Faucet Supply"),
      },
      edges: {
        depends_on: [
          { from_id: "dl-bath", to_id: "dl-kitchen" },
          { from_id: "dl-kitchen", to_id: "tk-kitchen-upstream" },
          { from_id: "tk-kitchen-down-clean", to_id: "dl-bath" },
          { from_id: "tk-kitchen-down-blocked", to_id: "dl-bath" },
          { from_id: "tk-kitchen-down-blocked", to_id: "tk-hidden-faucet-supply" },
        ],
        fulfills: [],
        advances: [],
        in_space: [
          { entity_id: "dl-bath", space_id: "sp-bath" },
          { entity_id: "dl-kitchen", space_id: "sp-kitchen" },
          { entity_id: "tk-kitchen-upstream", space_id: "sp-kitchen" },
          { entity_id: "tk-kitchen-down-clean", space_id: "sp-kitchen" },
          { entity_id: "tk-kitchen-down-blocked", space_id: "sp-kitchen" },
          { entity_id: "tk-hidden-faucet-supply", space_id: "sp-kitchen" },
        ],
        in_bundle: [],
        has_contact: [],
      },
    });

    const derived = makeDerived(graph, {
      deliverables: {
        "dl-bath": {
          is_blocked: true,
          blocking_reasons: [{ kind: "depends_on", source_id: "dl-kitchen" }],
          root_blockers: [
            {
              node_id: "tk-kitchen-upstream",
              entity_type: "task",
              kind: "actionable_task",
              unlock_date: null,
            },
          ],
        },
        "dl-kitchen": {
          is_blocked: true,
          blocking_reasons: [{ kind: "depends_on", source_id: "tk-kitchen-upstream" }],
          root_blockers: [
            {
              node_id: "tk-kitchen-upstream",
              entity_type: "task",
              kind: "actionable_task",
              unlock_date: null,
            },
          ],
        },
      },
      tasks: {
        "tk-kitchen-down-clean": {
          is_blocked: true,
          blocking_reasons: [{ kind: "depends_on", source_id: "dl-bath" }],
          root_blockers: [
            {
              node_id: "tk-kitchen-upstream",
              entity_type: "task",
              kind: "actionable_task",
              unlock_date: null,
            },
          ],
        },
        "tk-kitchen-down-blocked": {
          is_blocked: true,
          blocking_reasons: [
            { kind: "depends_on", source_id: "dl-bath" },
            { kind: "depends_on", source_id: "tk-hidden-faucet-supply" },
          ],
          root_blockers: [
            {
              node_id: "tk-kitchen-upstream",
              entity_type: "task",
              kind: "actionable_task",
              unlock_date: null,
            },
            {
              node_id: "tk-hidden-faucet-supply",
              entity_type: "task",
              kind: "actionable_task",
              unlock_date: null,
            },
          ],
        },
      },
    });

    const result = projectGraphCanvas(
      graph,
      derived,
      { ...DEFAULT_GRAPH_FILTER_STATE, spaceIds: ["sp-bath"] },
      TODAY,
    );

    // Only direct blocker is visible dl-bath => must NOT traverse through dl-bath/dl-kitchen to tk-kitchen-upstream
    expect(result.nodesById.get("tk-kitchen-down-clean")).toMatchObject({
      scopeRole: "boundary",
      hiddenUpstreamOutsideFilterCount: 0,
    });
    // Has its own hidden direct blocker tk-hidden-faucet-supply (must NOT double-count tk-kitchen-upstream via visible dl-bath)
    expect(result.nodesById.get("tk-kitchen-down-blocked")).toMatchObject({
      scopeRole: "boundary",
      hiddenUpstreamOutsideFilterCount: 1,
    });
  });

  it("keeps a completed 1-hop boundary node as scopeRole boundary when pinned without pulling in its 2-hop neighbors", () => {
    const graph = makeGraph({
      spaces: {
        "sp-bath": makeSpace("sp-bath", "Bath 1"),
        "sp-kitchen": makeSpace("sp-kitchen", "Kitchen"),
      },
      deliverables: {
        "dl-bath": makeDeliverable("dl-bath", "Bath Vanity"),
        "dl-kitchen-done": makeDeliverable("dl-kitchen-done", "Kitchen Plumbing", {
          status: "done",
        }),
      },
      tasks: {
        "tk-two-hop": makeTask("tk-two-hop", "Order Manifold"),
      },
      edges: {
        depends_on: [
          { from_id: "dl-bath", to_id: "dl-kitchen-done" },
          { from_id: "dl-kitchen-done", to_id: "tk-two-hop" },
        ],
        fulfills: [],
        advances: [],
        in_space: [
          { entity_id: "dl-bath", space_id: "sp-bath" },
          { entity_id: "dl-kitchen-done", space_id: "sp-kitchen" },
          { entity_id: "tk-two-hop", space_id: "sp-kitchen" },
        ],
        in_bundle: [],
        has_contact: [],
      },
    });
    const derived = makeDerived(graph);

    const result = projectGraphCanvas(
      graph,
      derived,
      { ...DEFAULT_GRAPH_FILTER_STATE, spaceIds: ["sp-bath"] },
      TODAY,
      { pinnedCompletedId: "dl-kitchen-done" },
    );

    expect(result.nodesById.get("dl-bath")?.scopeRole).toBe("in_scope");
    expect(result.nodesById.get("dl-kitchen-done")).toMatchObject({
      scopeRole: "boundary",
      isPinnedCompleted: true,
      visualState: "resolved",
    });
    // Completing & pinning a boundary node must NOT pull its 2-hop neighbor onto the canvas
    expect(result.nodesById.has("tk-two-hop")).toBe(false);
  });

  it("sorts Gate waiting contact IDs deterministically regardless of HAS_CONTACT edge insertion order", () => {
    const graph = makeGraph({
      contacts: {
        "ct-a": makeContact("ct-a", "Alpha Electric"),
        "ct-b": makeContact("ct-b", "Beta Plumbing"),
      },
      gates: {
        "gt-1": makeGate("gt-1", "Inspection", { ball_in_court: "external" }),
      },
      edges: {
        depends_on: [],
        fulfills: [],
        advances: [],
        in_space: [],
        in_bundle: [],
        has_contact: [
          { entity_id: "gt-1", contact_id: "ct-b", role: null },
          { entity_id: "gt-1", contact_id: "ct-a", role: null },
        ],
      },
    });
    const derived = makeDerived(graph);

    expect(classifyGraphNodeVisualState(graph, derived, "gt-1", TODAY)).toMatchObject({
      visualState: "waiting_external",
      statusLabel: "Waiting on Alpha Electric +1",
    });
  });

  it("supports gateIds filtering via getNodeLineage including unlocked gates when showResolved is ON", () => {
    const graph = makeGraph({
      gates: {
        "gt-1": makeGate("gt-1", "Main Permit", { status: "unlocked" }),
      },
      deliverables: {
        "dl-1": makeDeliverable("dl-1", "Rough Plumbing"),
        "dl-2": makeDeliverable("dl-2", "Finish Trim"),
        "dl-unrelated": makeDeliverable("dl-unrelated", "Garden Shed"),
      },
      tasks: {
        "tk-adv": makeTask("tk-adv", "Submit Permit Packet"),
      },
      edges: {
        depends_on: [
          { from_id: "dl-1", to_id: "gt-1" },
          { from_id: "dl-2", to_id: "dl-1" },
        ],
        fulfills: [],
        advances: [{ task_id: "tk-adv", gate_id: "gt-1" }],
        in_space: [],
        in_bundle: [],
        has_contact: [],
      },
    });
    const derived = makeDerived(graph);

    const filters: GraphFilterState = {
      ...DEFAULT_GRAPH_FILTER_STATE,
      gateIds: ["gt-1"],
      showResolved: true,
    };

    const result = projectGraphCanvas(graph, derived, filters, TODAY);
    expect(result.nodes.map((n) => n.id).sort()).toEqual(["dl-1", "dl-2", "gt-1", "tk-adv"]);
    expect(result.nodesById.has("dl-unrelated")).toBe(false);
    // Completed DEPENDS_ON edge uses resolved tooltip copy
    const depEdge = result.edges.find((e) => e.source === "gt-1" && e.target === "dl-1");
    expect(depEdge).toMatchObject({
      isSourceResolved: true,
      tooltipText: "Completed prerequisite of “Rough Plumbing”",
    });
  });

  it("enforces paused-conflict preservation and completion pinning invariants when Show Paused / Show Resolved are OFF (AC-3, AC-10)", () => {
    const graph = makeGraph({
      deliverables: {
        "dl-active": makeDeliverable("dl-active", "Active Outcome"),
      },
      tasks: {
        "tk-paused-conflict": makeTask("tk-paused-conflict", "Paused Blocker", {
          status: "deferred",
        }),
        "tk-paused-quiet": makeTask("tk-paused-quiet", "Quiet Paused", {
          status: "deferred",
        }),
        "tk-pinned": makeTask("tk-pinned", "Just Completed", { status: "done" }),
        "tk-done-other": makeTask("tk-done-other", "Old Done", { status: "done" }),
      },
      edges: {
        depends_on: [
          { from_id: "dl-active", to_id: "tk-paused-conflict" },
          { from_id: "dl-active", to_id: "tk-pinned" },
        ],
        fulfills: [],
        advances: [],
        in_space: [],
        in_bundle: [],
        has_contact: [],
      },
    });
    const derived = makeDerived(graph, {
      deliverables: {
        "dl-active": {
          is_blocked: true,
          blocking_reasons: [{ kind: "depends_on", source_id: "tk-paused-conflict" }],
          root_blockers: [
            {
              node_id: "tk-paused-conflict",
              entity_type: "task",
              kind: "deferred_dependency",
              unlock_date: null,
            },
          ],
        },
      },
      queues: {
        deferred: [
          {
            entity_id: "tk-paused-conflict",
            entity_type: "task",
            active_blocked_dependent_ids: ["dl-active"],
          },
          {
            entity_id: "tk-paused-quiet",
            entity_type: "task",
            active_blocked_dependent_ids: [],
          },
        ],
      },
    });

    const result = projectGraphCanvas(graph, derived, DEFAULT_GRAPH_FILTER_STATE, TODAY, {
      pinnedCompletedId: "tk-pinned",
    });

    expect(result.nodesById.has("tk-paused-conflict")).toBe(true);
    expect(result.nodesById.has("tk-pinned")).toBe(true);
    expect(result.nodesById.get("tk-pinned")?.isPinnedCompleted).toBe(true);
    expect(result.nodesById.has("tk-paused-quiet")).toBe(false);
    expect(result.nodesById.has("tk-done-other")).toBe(false);
    expect(result.counts.hiddenDeferredCount).toBe(1);
    expect(result.counts.hiddenResolvedCount).toBe(1);
  });

  it("handles reversible showStandalone (null auto-hide vs 0 edges vs true vs false) and obeys showResolved/showDeferred (AC-3)", () => {
    const graph = makeGraph({
      deliverables: {
        "dl-1": makeDeliverable("dl-1", "Outcome A"),
      },
      tasks: {
        "tk-1": makeTask("tk-1", "Step A"),
        "tk-solo": makeTask("tk-solo", "Standalone Active"),
        "tk-solo-done": makeTask("tk-solo-done", "Standalone Done", { status: "done" }),
        "tk-solo-paused": makeTask("tk-solo-paused", "Standalone Paused", { status: "deferred" }),
      },
      edges: {
        depends_on: [],
        fulfills: [{ task_id: "tk-1", deliverable_id: "dl-1" }],
        advances: [],
        in_space: [],
        in_bundle: [],
        has_contact: [],
      },
    });
    const derived = makeDerived(graph);

    // Auto (null) with >= 1 edge hides standalone active item; resolved/paused stay hidden by base filter
    const autoHidden = projectGraphCanvas(graph, derived, DEFAULT_GRAPH_FILTER_STATE, TODAY);
    expect(autoHidden.totalVisibleEdgeCount).toBe(1);
    expect(autoHidden.nodesById.has("tk-solo")).toBe(false);
    expect(autoHidden.autoHiddenStandaloneCount).toBe(1);
    expect(autoHidden.counts.hiddenStandaloneCount).toBe(1);

    // Turning Show Resolved ON does NOT show resolved standalone while auto-hide is active
    const resolvedOnly = projectGraphCanvas(
      graph,
      derived,
      { ...DEFAULT_GRAPH_FILTER_STATE, showResolved: true },
      TODAY,
    );
    expect(resolvedOnly.nodesById.has("tk-solo-done")).toBe(false);
    expect(resolvedOnly.autoHiddenStandaloneCount).toBe(2);

    // Focusing a standalone node keeps it visible even under auto-hide
    const focusedSolo = projectGraphCanvas(graph, derived, DEFAULT_GRAPH_FILTER_STATE, TODAY, {
      focusId: "tk-solo",
    });
    expect(focusedSolo.nodesById.has("tk-solo")).toBe(true);
    expect(focusedSolo.standaloneNodeIds).toEqual(["tk-solo"]);
    expect(focusedSolo.autoHiddenStandaloneCount).toBe(0);

    // Explicit showStandalone: true shows active standalone (still obeys showResolved: false)
    const shown = projectGraphCanvas(
      graph,
      derived,
      { ...DEFAULT_GRAPH_FILTER_STATE, showStandalone: true },
      TODAY,
    );
    expect(shown.standaloneNodeIds).toEqual(["tk-solo"]);
    expect(shown.nodesById.has("tk-solo-done")).toBe(false);
    expect(shown.autoHiddenStandaloneCount).toBe(0);

    // Explicit showStandalone: false hides standalone without marking autoHiddenStandaloneCount
    const explicitlyHidden = projectGraphCanvas(
      graph,
      derived,
      { ...DEFAULT_GRAPH_FILTER_STATE, showStandalone: false },
      TODAY,
    );
    expect(explicitlyHidden.nodesById.has("tk-solo")).toBe(false);
    expect(explicitlyHidden.counts.hiddenStandaloneCount).toBe(1);
    expect(explicitlyHidden.autoHiddenStandaloneCount).toBe(0);

    // When 0 edges exist, showStandalone: null keeps standalone items visible
    const zeroEdgeGraph = makeGraph({
      tasks: {
        "tk-a": makeTask("tk-a", "Solo A"),
        "tk-b": makeTask("tk-b", "Solo B"),
      },
    });
    const zeroEdgeResult = projectGraphCanvas(
      zeroEdgeGraph,
      makeDerived(zeroEdgeGraph),
      DEFAULT_GRAPH_FILTER_STATE,
      TODAY,
    );
    expect(zeroEdgeResult.totalVisibleEdgeCount).toBe(0);
    expect(zeroEdgeResult.standaloneNodeIds).toEqual(["tk-a", "tk-b"]);
    expect(zeroEdgeResult.autoHiddenStandaloneCount).toBe(0);
  });

  it("widens conflicting Scope filters non-destructively during Group Focus and populates scopeFilterWidenedForGroup (AC-5)", () => {
    const graph = makeGraph({
      spaces: {
        "sp-bath": makeSpace("sp-bath", "Bath 1"),
        "sp-kitchen": makeSpace("sp-kitchen", "Kitchen"),
      },
      bundles: {
        "bn-glazing": makeBundle("bn-glazing", "Glazing Combo"),
      },
      deliverables: {
        "dl-bath-glass": makeDeliverable("dl-bath-glass", "Bath Glass"),
        "dl-kitchen-glass": makeDeliverable("dl-kitchen-glass", "Kitchen Glass"),
      },
      tasks: {
        "tk-kitchen-prep": makeTask("tk-kitchen-prep", "Prep Kitchen Frame"),
        "tk-blocker": makeTask("tk-blocker", "Approve Specs"),
      },
      edges: {
        depends_on: [{ from_id: "dl-kitchen-glass", to_id: "tk-blocker" }],
        fulfills: [{ task_id: "tk-kitchen-prep", deliverable_id: "dl-kitchen-glass" }],
        advances: [],
        in_space: [
          { entity_id: "dl-bath-glass", space_id: "sp-bath" },
          { entity_id: "dl-kitchen-glass", space_id: "sp-kitchen" },
        ],
        in_bundle: [
          { entity_id: "dl-bath-glass", bundle_id: "bn-glazing" },
          { entity_id: "dl-kitchen-glass", bundle_id: "bn-glazing" },
        ],
        has_contact: [],
      },
    });
    const derived = makeDerived(graph);

    const conflictingFilter: GraphFilterState = {
      ...DEFAULT_GRAPH_FILTER_STATE,
      spaceIds: ["sp-bath"],
    };

    const widened = projectGraphCanvas(graph, derived, conflictingFilter, TODAY, {
      focusId: "bn-glazing",
    });

    expect(widened.scopeFilterWidenedForGroup).toEqual({
      groupId: "bn-glazing",
      groupType: "bundle",
      groupTitle: "Glazing Combo",
    });
    // Both bundle members + execution context + 1-hop blocker are visible
    expect(widened.nodesById.has("dl-bath-glass")).toBe(true);
    expect(widened.nodesById.has("dl-kitchen-glass")).toBe(true);
    expect(widened.nodesById.has("tk-kitchen-prep")).toBe(true);
    expect(widened.nodesById.has("tk-blocker")).toBe(true);
    expect(widened.nodesById.get("dl-kitchen-glass")?.scopeRole).toBe("in_scope");
    expect(widened.nodesById.get("tk-blocker")?.scopeRole).toBe("boundary");

    // When no scope filter conflicts, scopeFilterWidenedForGroup is null
    const nonConflicting = projectGraphCanvas(graph, derived, DEFAULT_GRAPH_FILTER_STATE, TODAY, {
      focusId: "bn-glazing",
    });
    expect(nonConflicting.scopeFilterWidenedForGroup).toBe(null);
  });

  it("returns zero-match state cleanly when active filters match no nodes", () => {
    const graph = makeGraph({
      spaces: {
        "sp-bath": makeSpace("sp-bath", "Bath 1"),
        "sp-empty": makeSpace("sp-empty", "Attic"),
      },
      deliverables: {
        "dl-bath": makeDeliverable("dl-bath", "Bath Vanity"),
      },
      edges: {
        depends_on: [],
        fulfills: [],
        advances: [],
        in_space: [{ entity_id: "dl-bath", space_id: "sp-bath" }],
        in_bundle: [],
        has_contact: [],
      },
    });
    const derived = makeDerived(graph);

    const result = projectGraphCanvas(
      graph,
      derived,
      { ...DEFAULT_GRAPH_FILTER_STATE, spaceIds: ["sp-empty"] },
      TODAY,
    );

    expect(result.nodes).toEqual([]);
    expect(result.edges).toEqual([]);
    expect(result.counts.visibleCount).toBe(0);
    expect(result.counts.totalBlockableCount).toBe(1);
    expect(result.counts.hiddenOutOfScopeCount).toBe(1);
  });

  it("preserves inherited root blockers as boundaries across rooms and resolves space/bundle inheritance and execution labels", () => {
    const graph = makeGraph({
      spaces: {
        "sp-bath": makeSpace("sp-bath", "Bath 1"),
        "sp-hall": makeSpace("sp-hall", "Hallway"),
        "sp-kitchen": makeSpace("sp-kitchen", "Kitchen"),
      },
      bundles: {
        "bn-1": makeBundle("bn-1", "Glazing Combo"),
      },
      contacts: {
        "ct-1": makeContact("ct-1", "Alex Rivera"),
        "ct-2": makeContact("ct-2", "Jordan Lee"),
      },
      gates: {
        "gt-me": makeGate("gt-me", "Self-Check Gate", {
          ball_in_court: "me",
          priority: null,
        }),
        "gt-umbrella": makeGate("gt-umbrella", "Utility Umbrella"),
        "gt-sub": makeGate("gt-sub", "Meter Phase", {
          parent_id: "gt-umbrella",
          ball_in_court: "external",
        }),
      },
      deliverables: {
        "dl-shower": makeDeliverable("dl-shower", "Shower Enclosure"),
      },
      tasks: {
        "tk-root": makeTask("tk-root", "Approve Drawing", {
          execution_type: "discovery",
          follow_up_date: TODAY,
        }),
        "tk-install": makeTask("tk-install", "Install Shower", {
          execution_type: null,
        }),
        "tk-parent": makeTask("tk-parent", "Parent Prep", {
          execution_type: "purchase",
        }),
        "tk-grandchild": makeTask("tk-grandchild", "Measure Gap", {
          parent_id: "tk-parent",
          execution_type: "diy",
          ball_in_court: "external",
          follow_up_date: TODAY,
        }),
        "tk-multi-contact": makeTask("tk-multi-contact", "Gather Bids", {
          execution_type: "outreach",
          ball_in_court: "external",
        }),
        "tk-single-cand": makeTask("tk-single-cand", "Confirm Window", {
          execution_type: "coordination",
          ball_in_court: "external",
        }),
      },
      edges: {
        depends_on: [{ from_id: "dl-shower", to_id: "tk-root" }],
        fulfills: [{ task_id: "tk-install", deliverable_id: "dl-shower" }],
        advances: [],
        in_space: [
          { entity_id: "tk-install", space_id: "sp-bath" },
          { entity_id: "dl-shower", space_id: "sp-kitchen" },
          { entity_id: "tk-parent", space_id: "sp-bath" },
          { entity_id: "tk-parent", space_id: "sp-hall" },
        ],
        in_bundle: [
          { entity_id: "dl-shower", bundle_id: "bn-1" },
          { entity_id: "tk-parent", bundle_id: "bn-1" },
        ],
        has_contact: [
          { entity_id: "gt-umbrella", contact_id: "ct-1", role: null },
          { entity_id: "gt-umbrella", contact_id: "ct-2", role: null },
        ],
      },
    });
    const derived = makeDerived(graph, {
      gates: {
        "gt-me": {
          effective_priority: "P0",
          is_priority_inherited: true,
          priority_source_id: "dl-shower",
        },
      },
      deliverables: {
        "dl-shower": {
          is_blocked: true,
          blocking_reasons: [{ kind: "depends_on", source_id: "tk-root" }],
          root_blockers: [
            { node_id: "tk-root", entity_type: "task", kind: "actionable_task", unlock_date: null },
          ],
        },
      },
      tasks: {
        "tk-install": {
          is_blocked: true,
          blocking_reasons: [{ kind: "inherited_from_deliverable", deliverable_id: "dl-shower" }],
          root_blockers: [
            { node_id: "tk-root", entity_type: "task", kind: "actionable_task", unlock_date: null },
          ],
        },
        "tk-parent": { is_ready_to_complete: true },
      },
      task_contact_fallbacks: {
        "tk-grandchild": { kind: "direct", contact_ids: ["ct-1", "ct-2"] },
        "tk-multi-contact": {
          kind: "multiple_candidates",
          candidate_count: 2,
          contact_ids: ["ct-1", "ct-2"],
          bundle_ids: ["bn-1"],
        },
        "tk-single-cand": {
          kind: "inherited_single_candidate",
          contact_id: "ct-1",
          bundle_id: "bn-1",
        },
      },
    });

    // Filtering to Bath 1 keeps tk-install (in_scope), dl-shower (1-hop boundary), AND tk-root (inherited root_blocker boundary)
    const bathFiltered = projectGraphCanvas(
      graph,
      derived,
      { ...DEFAULT_GRAPH_FILTER_STATE, spaceIds: ["sp-bath"], showStandalone: true },
      TODAY,
    );
    expect(bathFiltered.nodesById.get("tk-install")).toMatchObject({
      scopeRole: "in_scope",
      executionLabel: "TBD",
      bundleIds: ["bn-1"],
    });
    expect(bathFiltered.nodesById.get("dl-shower")?.scopeRole).toBe("boundary");
    expect(bathFiltered.nodesById.get("tk-root")).toMatchObject({
      scopeRole: "boundary",
      primarySpaceLabel: "Any room",
      executionLabel: "Discovery",
      isOverdue: true,
      overdueDays: 0,
      statusDetail: "Overdue today",
    });
    expect(bathFiltered.nodesById.get("tk-grandchild")).toMatchObject({
      primarySpaceLabel: "Bath 1 +1",
      bundleIds: ["bn-1"],
      statusLabel: "Waiting on Alex Rivera +1",
      isOverdue: true,
      overdueDays: 0,
      statusDetail: "Overdue today",
    });
    expect(bathFiltered.nodesById.get("tk-parent")).toMatchObject({
      visualState: "ready",
      statusLabel: "Ready",
      statusDetail: "Ready to complete",
      executionLabel: "Purchase",
    });

    // Check full unfiltered canvas metadata for remaining classification branches
    const full = projectGraphCanvas(
      graph,
      derived,
      { ...DEFAULT_GRAPH_FILTER_STATE, showStandalone: true },
      TODAY,
    );
    expect(full.nodesById.get("gt-me")).toMatchObject({
      priority: "P0",
      isPriorityInherited: true,
      prioritySourceTitle: "Shower Enclosure",
      visualState: "actionable",
      statusLabel: "Actionable now",
      executionLabel: "Gate",
    });
    expect(full.nodesById.get("gt-sub")).toMatchObject({
      visualState: "waiting_external",
      statusLabel: "Waiting on Alex Rivera +1",
    });
    expect(full.nodesById.get("tk-multi-contact")).toMatchObject({
      visualState: "waiting_external",
      statusLabel: "Waiting on 2 contacts",
      executionLabel: "Outreach",
    });
    expect(full.nodesById.get("tk-single-cand")).toMatchObject({
      visualState: "waiting_external",
      statusLabel: "Waiting on Alex Rivera",
      executionLabel: "Coordination",
    });
  });

  it("combines multiple scope dimensions (AND across dimensions, OR within) and keeps Contact Group Focus execution context and standalone members", () => {
    const graph = makeGraph({
      spaces: {
        "sp-bath": makeSpace("sp-bath", "Bath 1"),
        "sp-kitchen": makeSpace("sp-kitchen", "Kitchen"),
      },
      contacts: {
        "ct-vendor": makeContact("ct-vendor", "Northstar Utility"),
      },
      gates: {
        "gt-umbrella": makeGate("gt-umbrella", "Utility Umbrella"),
        "gt-sub": makeGate("gt-sub", "Phase 1 Meter", { parent_id: "gt-umbrella" }),
      },
      deliverables: {
        "dl-bath": makeDeliverable("dl-bath", "Bath Work"),
      },
      tasks: {
        "tk-push": makeTask("tk-push", "Call Utility"),
        "tk-solo-contact": makeTask("tk-solo-contact", "Email Docs"),
        "tk-done-focus": makeTask("tk-done-focus", "Completed Focus", { status: "done" }),
      },
      edges: {
        depends_on: [{ from_id: "dl-bath", to_id: "gt-sub" }],
        fulfills: [],
        advances: [{ task_id: "tk-push", gate_id: "gt-sub" }],
        in_space: [{ entity_id: "dl-bath", space_id: "sp-bath" }],
        in_bundle: [],
        has_contact: [{ entity_id: "gt-umbrella", contact_id: "ct-vendor", role: null }],
      },
    });
    const derived = makeDerived(graph, {
      task_contact_fallbacks: {
        "tk-solo-contact": { kind: "direct", contact_ids: ["ct-vendor"] },
      },
    });

    // Contact filter keeps gt-umbrella and inherited gt-sub in_scope
    const contactFiltered = projectGraphCanvas(
      graph,
      derived,
      { ...DEFAULT_GRAPH_FILTER_STATE, contactIds: ["ct-vendor"] },
      TODAY,
    );
    expect(contactFiltered.nodesById.get("gt-sub")?.scopeRole).toBe("in_scope");
    expect(contactFiltered.nodesById.get("dl-bath")?.scopeRole).toBe("boundary");

    // Conflicting Space: Kitchen filter while Group-Focusing Contact: ct-vendor widens non-destructively,
    // includes execution_context (tk-push), and protects standalone group member (tk-solo-contact)
    const widenedContact = projectGraphCanvas(
      graph,
      derived,
      { ...DEFAULT_GRAPH_FILTER_STATE, spaceIds: ["sp-kitchen"] },
      TODAY,
      { focusId: "ct-vendor" },
    );
    expect(widenedContact.scopeFilterWidenedForGroup).toEqual({
      groupId: "ct-vendor",
      groupType: "contact",
      groupTitle: "Northstar Utility",
    });
    expect(widenedContact.nodesById.has("gt-umbrella")).toBe(true);
    expect(widenedContact.nodesById.has("gt-sub")).toBe(true);
    expect(widenedContact.nodesById.has("tk-push")).toBe(true);
    expect(widenedContact.nodesById.has("tk-solo-contact")).toBe(true);

    // Focusing a resolved blockable node force-includes it when showResolved is OFF
    const focusedDone = projectGraphCanvas(graph, derived, DEFAULT_GRAPH_FILTER_STATE, TODAY, {
      focusId: "tk-done-focus",
    });
    expect(focusedDone.nodesById.has("tk-done-focus")).toBe(true);
    expect(focusedDone.nodesById.get("tk-done-focus")?.visualState).toBe("resolved");
  });
});

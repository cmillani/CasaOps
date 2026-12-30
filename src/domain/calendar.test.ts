import { describe, expect, it } from "vitest";
import {
  buildCalendarViewModel,
  computeScheduleConflict,
  getRelatedCalendarEntityIds,
} from "./calendar";
import { deriveGraphState } from "./derive";
import type {
  Bundle,
  CasaOpsGraph,
  Contact,
  Deliverable,
  DerivedGraphState,
  EntityId,
  Gate,
  GraphEdges,
  IsoDate,
  Space,
  Task,
} from "./types";
import { validateGraph } from "./validate";

const NOW = "2026-05-10T10:00:00Z";
const TODAY: IsoDate = "2026-05-10";

function deriveOrThrow(graph: CasaOpsGraph, today: IsoDate): DerivedGraphState {
  const result = deriveGraphState(graph, today);
  if (!result.ok) {
    throw new Error(`deriveGraphState failed: ${result.error.message}`);
  }
  return result.value;
}

function makeSpace(id: EntityId, overrides: Partial<Space> = {}): Space {
  return {
    id,
    title: overrides.title ?? `Space ${id}`,
    description: "",
    parent_id: null,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeGate(id: EntityId, overrides: Partial<Gate> = {}): Gate {
  return {
    id,
    title: overrides.title ?? `Gate ${id}`,
    description: "",
    parent_id: null,
    status: "locked",
    unlock_date: null,
    ball_in_court: "external",
    follow_up_date: null,
    priority: null,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeDeliverable(id: EntityId, overrides: Partial<Deliverable> = {}): Deliverable {
  return {
    id,
    title: overrides.title ?? `Deliverable ${id}`,
    description: "",
    status: "planned",
    priority: "P2",
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeTask(id: EntityId, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: overrides.title ?? `Task ${id}`,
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

function makeBundle(id: EntityId, overrides: Partial<Bundle> = {}): Bundle {
  return {
    id,
    title: overrides.title ?? `Bundle ${id}`,
    description: "",
    kind: "work_window",
    notes: "",
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeContact(id: EntityId, overrides: Partial<Contact> = {}): Contact {
  return {
    id,
    name: overrides.name ?? `Contact ${id}`,
    role_or_trade: "Technician",
    phone: "",
    email: "",
    notes: "",
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeGraph(parts: {
  spaces?: readonly Space[];
  gates?: readonly Gate[];
  deliverables?: readonly Deliverable[];
  tasks?: readonly Task[];
  bundles?: readonly Bundle[];
  contacts?: readonly Contact[];
  edges?: Partial<GraphEdges>;
}): CasaOpsGraph {
  return {
    spaces: Object.fromEntries((parts.spaces ?? []).map((e) => [e.id, e])),
    gates: Object.fromEntries((parts.gates ?? []).map((e) => [e.id, e])),
    deliverables: Object.fromEntries((parts.deliverables ?? []).map((e) => [e.id, e])),
    tasks: Object.fromEntries((parts.tasks ?? []).map((e) => [e.id, e])),
    bundles: Object.fromEntries((parts.bundles ?? []).map((e) => [e.id, e])),
    contacts: Object.fromEntries((parts.contacts ?? []).map((e) => [e.id, e])),
    fixtures: {},
    edges: {
      depends_on: parts.edges?.depends_on ?? [],
      fulfills: parts.edges?.fulfills ?? [],
      advances: parts.edges?.advances ?? [],
      in_space: parts.edges?.in_space ?? [],
      in_bundle: parts.edges?.in_bundle ?? [],
      has_contact: parts.edges?.has_contact ?? [],
      targets: parts.edges?.targets ?? [],
    },
    timeline: [],
    reference_specs: [],
    cancellation_reviews: [],
    floor_plans: [],
    regions: [],
  };
}

describe("buildCalendarViewModel", () => {
  it("projects active tasks and locked gates across overdue, 7-day window, earlier gap, and further ahead", () => {
    const graph = makeGraph({
      tasks: [
        makeTask("t-overdue", { title: "Change HVAC filter", scheduled_date: "2026-05-08" }),
        makeTask("t-today", { title: "Inspect roof flashing", scheduled_date: "2026-05-10" }),
        makeTask("t-mid", { title: "Clean gutters", scheduled_date: "2026-05-13" }),
        makeTask("t-ahead-1", { title: "Service water heater", scheduled_date: "2026-05-20" }),
        makeTask("t-ahead-2", { title: "Test smoke alarms", scheduled_date: "2026-05-25" }),
        makeTask("t-ahead-3", { title: "Seal driveway", scheduled_date: "2026-05-28" }),
        makeTask("t-ahead-4", { title: "Prune hedges", scheduled_date: "2026-06-02" }),
        makeTask("t-undated", { title: "Organize utility closet" }),
        makeTask("t-deferred", {
          title: "Deferred task",
          status: "deferred",
          scheduled_date: "2026-05-11",
        }),
        makeTask("t-canceled", {
          title: "Canceled task",
          status: "canceled",
          scheduled_date: "2026-05-11",
        }),
        makeTask("t-done", {
          title: "Done task",
          status: "done",
          scheduled_date: "2026-05-11",
        }),
      ],
      gates: [
        makeGate("g-locked", { title: "Utility approval", unlock_date: "2026-05-12" }),
        makeGate("g-unlocked", {
          title: "Site access granted",
          status: "unlocked",
          unlock_date: "2026-05-12",
        }),
      ],
    });
    const derived = deriveOrThrow(graph, TODAY);

    const vm = buildCalendarViewModel(graph, derived, { today: TODAY });

    expect(vm.today).toBe("2026-05-10");
    expect(vm.window_start).toBe("2026-05-10");
    expect(vm.window_end).toBe("2026-05-16");
    expect(vm.window_days).toBe(7);
    expect(vm.days).toHaveLength(7);

    // Overdue partitioned out cleanly
    expect(vm.overdue.map((c) => c.entity_id)).toEqual(["t-overdue"]);
    expect(vm.overdue[0]?.is_overdue).toBe(true);
    expect(vm.overdue[0]?.is_today).toBe(false);

    // Today column
    expect(vm.days[0]?.date).toBe("2026-05-10");
    expect(vm.days[0]?.is_today).toBe(true);
    expect(vm.days[0]?.is_past).toBe(false);
    expect(vm.days[0]?.cards.map((c) => c.entity_id)).toEqual(["t-today"]);
    expect(vm.days[0]?.cards[0]?.is_today).toBe(true);
    expect(vm.days[0]?.cards[0]?.is_overdue).toBe(false);

    // Deferred, canceled, done, unlocked excluded by default
    expect(vm.days[1]?.cards).toEqual([]);
    expect(vm.days[2]?.cards.map((c) => c.entity_id)).toEqual(["g-locked"]);
    expect(vm.days[3]?.cards.map((c) => c.entity_id)).toEqual(["t-mid"]);

    // Further ahead has 4 items, preview capped at 3 earliest
    expect(vm.further_ahead.count).toBe(4);
    expect(vm.further_ahead.nearest_date).toBe("2026-05-20");
    expect(vm.further_ahead.nearest_title).toBe("Service water heater");
    expect(vm.further_ahead.preview_items).toEqual([
      {
        entity_id: "t-ahead-1",
        title: "Service water heater",
        date: "2026-05-20",
        primary_kind: "scheduled",
      },
      {
        entity_id: "t-ahead-2",
        title: "Test smoke alarms",
        date: "2026-05-25",
        primary_kind: "scheduled",
      },
      {
        entity_id: "t-ahead-3",
        title: "Seal driveway",
        date: "2026-05-28",
        primary_kind: "scheduled",
      },
    ]);

    expect(vm.earlier_in_window_gap.count).toBe(0);
    expect(vm.earlier_in_window_gap.nearest_date).toBeNull();
    expect(vm.active_undated_task_count).toBe(1);
    expect(vm.total_matching_dated_count).toBe(8);
    expect(vm.total_unfiltered_dated_count).toBe(8);
  });

  it("excludes tasks effectively deferred via a deferred parent or deferred deliverable", () => {
    const graph = makeGraph({
      deliverables: [makeDeliverable("d-def", { status: "deferred" })],
      tasks: [
        makeTask("t-parent-def", { status: "deferred" }),
        makeTask("t-child-of-def", { parent_id: "t-parent-def", scheduled_date: "2026-05-11" }),
        makeTask("t-fulfills-def", { scheduled_date: "2026-05-12" }),
      ],
      edges: {
        fulfills: [{ task_id: "t-fulfills-def", deliverable_id: "d-def" }],
      },
    });
    const derived = deriveOrThrow(graph, TODAY);

    const vm = buildCalendarViewModel(graph, derived, { today: TODAY });
    expect(vm.total_unfiltered_dated_count).toBe(0);
    expect(vm.active_undated_task_count).toBe(0);
  });

  it("coalesces same-entity same-day cues and keeps distinct dates separate", () => {
    const graph = makeGraph({
      tasks: [
        makeTask("t-same", {
          title: "Coalesced task",
          scheduled_date: "2026-05-11",
          follow_up_date: "2026-05-11",
        }),
        makeTask("t-split", {
          title: "Split task",
          follow_up_date: "2026-05-12",
          scheduled_date: "2026-05-14",
        }),
      ],
      gates: [
        makeGate("g-same", {
          title: "Coalesced gate",
          unlock_date: "2026-05-11",
          follow_up_date: "2026-05-11",
        }),
      ],
    });
    const derived = deriveOrThrow(graph, TODAY);

    const vm = buildCalendarViewModel(graph, derived, { today: TODAY });
    const day11 = vm.days[1];
    expect(day11?.cards).toHaveLength(2);

    const taskCard = day11?.cards.find((c) => c.entity_id === "t-same");
    expect(taskCard?.card_id).toBe("t-same:2026-05-11");
    expect(taskCard?.primary_kind).toBe("scheduled");
    expect(taskCard?.kinds).toEqual(["scheduled", "follow_up"]);

    const gateCard = day11?.cards.find((c) => c.entity_id === "g-same");
    expect(gateCard?.card_id).toBe("g-same:2026-05-11");
    expect(gateCard?.primary_kind).toBe("gate_unlock");
    expect(gateCard?.kinds).toEqual(["gate_unlock", "follow_up"]);

    // Split task appears on both dates with distinct card_ids
    expect(vm.days[2]?.cards.map((c) => c.card_id)).toEqual(["t-split:2026-05-12"]);
    expect(vm.days[2]?.cards[0]?.kinds).toEqual(["follow_up"]);
    expect(vm.days[4]?.cards.map((c) => c.card_id)).toEqual(["t-split:2026-05-14"]);
    expect(vm.days[4]?.cards[0]?.kinds).toEqual(["scheduled"]);
  });

  it("handles past window columns without duplicating overdue cards and populates overdue_on_date_count", () => {
    const graph = makeGraph({
      tasks: [
        makeTask("t-past-1", { title: "Past task 1", scheduled_date: "2026-05-07" }),
        makeTask("t-past-2", { title: "Past task 2", follow_up_date: "2026-05-07" }),
        makeTask("t-done-past", {
          title: "Done past task",
          status: "done",
          scheduled_date: "2026-05-07",
        }),
        makeTask("t-canceled-past", {
          title: "Canceled past task",
          status: "canceled",
          scheduled_date: "2026-05-07",
        }),
      ],
      gates: [
        makeGate("g-unlocked-past", {
          title: "Unlocked gate",
          status: "unlocked",
          unlock_date: "2026-05-08",
        }),
      ],
    });
    const derived = deriveOrThrow(graph, TODAY);

    const vm = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      window_start: "2026-05-06",
      window_days: 7,
      filters: { include_completed: true },
    });

    // Overdue holds ONLY active overdue cards (never done/unlocked/canceled)
    expect(vm.overdue.map((c) => c.entity_id).sort()).toEqual(["t-past-1", "t-past-2"]);

    // Past column 2026-05-07 has overdue_on_date_count = 2 and ONLY the done card (not active overdue duplicates, not canceled)
    const colMay7 = vm.days.find((d) => d.date === "2026-05-07");
    expect(colMay7?.is_past).toBe(true);
    expect(colMay7?.overdue_on_date_count).toBe(2);
    expect(colMay7?.cards.map((c) => c.entity_id)).toEqual(["t-done-past"]);
    expect(colMay7?.cards[0]?.is_completed).toBe(true);
    expect(colMay7?.cards[0]?.is_overdue).toBe(false);
    expect(colMay7?.cards[0]?.conflict).toBeNull();
    expect(colMay7?.cards[0]?.blocked_context).toBeNull();

    // Past column 2026-05-08 has unlocked gate
    const colMay8 = vm.days.find((d) => d.date === "2026-05-08");
    expect(colMay8?.overdue_on_date_count).toBe(0);
    expect(colMay8?.cards.map((c) => c.entity_id)).toEqual(["g-unlocked-past"]);
    expect(colMay8?.cards[0]?.is_completed).toBe(true);
  });

  it("populates earlier_in_window_gap when browsing future weeks and excludes completed items from gap/ahead", () => {
    const graph = makeGraph({
      tasks: [
        makeTask("t-today", { title: "Today work", scheduled_date: "2026-05-10" }),
        makeTask("t-gap", { title: "Mid-week work", scheduled_date: "2026-05-12" }),
        makeTask("t-done-gap", {
          title: "Done mid-week",
          status: "done",
          scheduled_date: "2026-05-12",
        }),
        makeTask("t-done-ahead", {
          title: "Done far ahead",
          status: "done",
          scheduled_date: "2026-06-01",
        }),
        makeTask("t-in-future-win", { title: "Future window work", scheduled_date: "2026-05-18" }),
      ],
    });
    const derived = deriveOrThrow(graph, TODAY);

    const vm = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      window_start: "2026-05-17",
      window_days: 7,
      filters: { include_completed: true },
    });

    expect(vm.earlier_in_window_gap.count).toBe(2);
    expect(vm.earlier_in_window_gap.nearest_date).toBe("2026-05-10");
    expect(vm.earlier_in_window_gap.nearest_title).toBe("Today work");
    expect(vm.earlier_in_window_gap.preview_items.map((p) => p.entity_id)).toEqual([
      "t-today",
      "t-gap",
    ]);
    expect(vm.further_ahead.count).toBe(0);
  });

  it("sorts day columns and overdue deterministically per §2.3 rule 6", () => {
    const graph = makeGraph({
      gates: [
        makeGate("g-blocker", { title: "Permit Gate", unlock_date: "2026-05-20" }),
        makeGate("g-unlock", { title: "Alpha Gate", unlock_date: "2026-05-11", priority: "P0" }),
      ],
      tasks: [
        makeTask("t-done", {
          title: "AAA Done",
          status: "done",
          priority: "P0",
          scheduled_date: "2026-05-11",
        }),
        makeTask("t-conflict", {
          title: "ZZZ Conflict",
          priority: "P3",
          scheduled_date: "2026-05-11",
        }),
        makeTask("t-sched-p1-high-br", {
          title: "Beta",
          priority: "P1",
          scheduled_date: "2026-05-11",
        }),
        makeTask("t-sched-p1-low-br", {
          title: "Alpha",
          priority: "P1",
          scheduled_date: "2026-05-11",
        }),
        makeTask("t-downstream", { title: "Downstream" }),
        makeTask("t-followup-p0", {
          title: "Check-in P0",
          priority: "P0",
          follow_up_date: "2026-05-11",
        }),
        // Overdue tasks
        makeTask("t-od-older", {
          title: "Older overdue",
          priority: "P3",
          scheduled_date: "2026-05-05",
        }),
        makeTask("t-od-newer-conflict", {
          title: "Newer overdue with conflict",
          priority: "P3",
          scheduled_date: "2026-05-09",
        }),
        makeTask("t-od-same-day-fu", {
          title: "Overdue follow-up",
          priority: "P0",
          follow_up_date: "2026-05-05",
        }),
      ],
      edges: {
        depends_on: [
          { from_id: "t-conflict", to_id: "g-blocker" },
          { from_id: "t-od-newer-conflict", to_id: "g-blocker" },
          { from_id: "t-downstream", to_id: "t-sched-p1-high-br" },
        ],
      },
    });
    const derived = deriveOrThrow(graph, TODAY);

    const vm = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      filters: { include_completed: true },
    });

    // Day 2026-05-11 order:
    // 1. t-conflict (active + conflict)
    // 2. t-sched-p1-high-br (scheduled, P1, blast radius 1)
    // 3. t-sched-p1-low-br (scheduled, P1, blast radius 0)
    // 4. g-unlock (gate_unlock, P0)
    // 5. t-followup-p0 (follow_up, P0)
    // 6. t-done (completed last)
    expect(vm.days[1]?.cards.map((c) => c.entity_id)).toEqual([
      "t-conflict",
      "t-sched-p1-high-br",
      "t-sched-p1-low-br",
      "g-unlock",
      "t-followup-p0",
      "t-done",
    ]);

    // Overdue order:
    // 1. t-od-newer-conflict (conflict first, even though newer date)
    // 2. t-od-older (2026-05-05, scheduled)
    // 3. t-od-same-day-fu (2026-05-05, follow_up)
    expect(vm.overdue.map((c) => c.entity_id)).toEqual([
      "t-od-newer-conflict",
      "t-od-older",
      "t-od-same-day-fu",
    ]);
  });

  it("populates open_child_count, locked_sub_gate_count, is_delegated_gate, and is_ready_to_unlock", () => {
    const graph = makeGraph({
      gates: [
        makeGate("g-umbrella", { title: "Umbrella Gate", unlock_date: "2026-05-11" }),
        makeGate("g-sub", { title: "Sub Gate", parent_id: "g-umbrella" }),
        makeGate("g-delegated", {
          title: "Delegated Gate",
          unlock_date: "2026-05-10",
          ball_in_court: "me",
        }),
        makeGate("g-ready", {
          title: "Ready Gate",
          unlock_date: "2026-05-10",
          ball_in_court: "none",
        }),
      ],
      tasks: [
        makeTask("t-parent", { title: "Parent Task", scheduled_date: "2026-05-11" }),
        makeTask("t-child-open", { title: "Child Open", parent_id: "t-parent" }),
        makeTask("t-child-done", { title: "Child Done", parent_id: "t-parent", status: "done" }),
        makeTask("t-advancer", { title: "Advancer", scheduled_date: "2026-05-12" }),
      ],
      edges: {
        advances: [{ task_id: "t-advancer", gate_id: "g-delegated" }],
      },
    });
    const derived = deriveOrThrow(graph, TODAY);
    const vm = buildCalendarViewModel(graph, derived, { today: TODAY });

    const parentCard = vm.days[1]?.cards.find((c) => c.entity_id === "t-parent");
    expect(parentCard?.open_child_count).toBe(1);

    const umbrellaCard = vm.days[1]?.cards.find((c) => c.entity_id === "g-umbrella");
    expect(umbrellaCard?.locked_sub_gate_count).toBe(1);
    expect(umbrellaCard?.is_ready_to_unlock).toBe(false);

    const delegatedCard = vm.days[0]?.cards.find((c) => c.entity_id === "g-delegated");
    expect(delegatedCard?.is_delegated_gate).toBe(true);
    expect(delegatedCard?.is_ready_to_unlock).toBe(false);

    const readyCard = vm.days[0]?.cards.find((c) => c.entity_id === "g-ready");
    expect(readyCard?.is_ready_to_unlock).toBe(true);
    expect(readyCard?.is_delegated_gate).toBe(false);
  });

  it("applies all CalendarFilters on a valid graph including Space subtree, Gate space/bundle inheritance, and rejected contact exclusion", () => {
    const graph = makeGraph({
      spaces: [
        makeSpace("sp-house", { title: "Main House" }),
        makeSpace("sp-kitchen", { title: "Kitchen", parent_id: "sp-house" }),
        makeSpace("sp-yard", { title: "Yard" }),
      ],
      bundles: [
        makeBundle("b-plumbing"),
        makeBundle("b-roof"),
        makeBundle("b-single-cand"),
        makeBundle("b-multi-cand"),
      ],
      contacts: [
        makeContact("c-plumber"),
        makeContact("c-roofer"),
        makeContact("c-cand-a"),
        makeContact("c-cand-b"),
        makeContact("c-rejected"),
      ],
      deliverables: [
        makeDeliverable("d-sink", { status: "in_progress" }),
        makeDeliverable("d-canceled", { status: "canceled" }),
        makeDeliverable("d-roof", { status: "planned" }),
      ],
      gates: [
        makeGate("g-roof", {
          title: "Roof permit",
          unlock_date: "2026-05-15",
          priority: "P0",
        }),
        makeGate("g-umbrella", {
          title: "Kitchen Umbrella Gate",
          unlock_date: "2026-05-16",
        }),
        makeGate("g-sub-kitchen", {
          title: "Kitchen Sub Gate",
          parent_id: "g-umbrella",
          unlock_date: "2026-05-15",
        }),
        makeGate("g-adv-kitchen", {
          title: "Gate advanced by kitchen task",
          unlock_date: "2026-05-16",
        }),
      ],
      tasks: [
        makeTask("t-parent", { title: "Kitchen parent" }),
        makeTask("t-child-space", {
          title: "Inherited space via parent",
          parent_id: "t-parent",
          scheduled_date: "2026-05-11",
          priority: "P1",
        }),
        makeTask("t-via-deliv", {
          title: "Via deliverable space & bundle & contact",
          scheduled_date: "2026-05-12",
          follow_up_date: "2026-05-12",
          priority: "P2",
        }),
        makeTask("t-canceled-deliv", {
          title: "Canceled deliverable should not grant space",
          scheduled_date: "2026-05-13",
        }),
        makeTask("t-yard-clash", {
          title: "Yard task clashing with gate",
          scheduled_date: "2026-05-12",
          priority: "P2",
        }),
        makeTask("t-single-cand", {
          title: "Single candidate bundle task",
          scheduled_date: "2026-05-14",
        }),
        makeTask("t-multi-cand", {
          title: "Multiple candidate bundle task",
          scheduled_date: "2026-05-14",
        }),
        makeTask("t-adv-kitchen", {
          title: "Kitchen advancer task",
        }),
      ],
      edges: {
        in_space: [
          { entity_id: "t-parent", space_id: "sp-kitchen" },
          { entity_id: "d-sink", space_id: "sp-kitchen" },
          { entity_id: "d-canceled", space_id: "sp-kitchen" },
          { entity_id: "t-yard-clash", space_id: "sp-yard" },
          { entity_id: "d-roof", space_id: "sp-yard" },
          { entity_id: "t-adv-kitchen", space_id: "sp-kitchen" },
        ],
        fulfills: [
          { task_id: "t-via-deliv", deliverable_id: "d-sink" },
          { task_id: "t-canceled-deliv", deliverable_id: "d-canceled" },
        ],
        in_bundle: [
          { entity_id: "d-sink", bundle_id: "b-plumbing" },
          { entity_id: "t-via-deliv", bundle_id: "b-plumbing" },
          { entity_id: "d-roof", bundle_id: "b-roof" },
          { entity_id: "t-single-cand", bundle_id: "b-single-cand" },
          { entity_id: "t-multi-cand", bundle_id: "b-multi-cand" },
        ],
        has_contact: [
          { entity_id: "b-plumbing", contact_id: "c-plumber", role: "selected" },
          { entity_id: "b-plumbing", contact_id: "c-rejected", role: "rejected" },
          { entity_id: "g-roof", contact_id: "c-roofer", role: null },
          { entity_id: "b-single-cand", contact_id: "c-cand-a", role: "candidate" },
          { entity_id: "b-multi-cand", contact_id: "c-cand-a", role: "candidate" },
          { entity_id: "b-multi-cand", contact_id: "c-cand-b", role: "candidate" },
        ],
        depends_on: [
          { from_id: "t-yard-clash", to_id: "g-roof" },
          { from_id: "d-roof", to_id: "g-roof" },
          { from_id: "t-via-deliv", to_id: "g-sub-kitchen" },
        ],
        advances: [{ task_id: "t-adv-kitchen", gate_id: "g-adv-kitchen" }],
      },
    });
    expect(validateGraph(graph).ok).toBe(true);
    const derived = deriveOrThrow(graph, TODAY);

    // space_id: expands parent Space subtree (sp-house -> sp-kitchen), inherits via parent task,
    // non-canceled deliverable, Gate DEPENDS_ON dependents (including sub-gates), and Gate ADVANCES tasks
    const byParentSpace = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      filters: { space_id: "sp-house" },
    });
    expect(byParentSpace.days.flatMap((d) => d.cards.map((c) => c.entity_id)).sort()).toEqual([
      "g-adv-kitchen",
      "g-sub-kitchen",
      "g-umbrella",
      "t-child-space",
      "t-via-deliv",
    ]);

    const byYardSpace = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      filters: { space_id: "sp-yard" },
    });
    expect(byYardSpace.days.flatMap((d) => d.cards.map((c) => c.entity_id)).sort()).toEqual([
      "g-roof",
      "t-yard-clash",
    ]);

    // bundle_id: matches fulfilled deliverable's bundle and Gate via DEPENDS_ON dependent / sub-gate (d-roof -> g-roof, g-sub-kitchen -> g-umbrella)
    const byBundle = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      filters: { bundle_id: "b-plumbing" },
    });
    expect(byBundle.days.flatMap((d) => d.cards.map((c) => c.entity_id)).sort()).toEqual([
      "g-sub-kitchen",
      "g-umbrella",
      "t-via-deliv",
    ]);

    const byRoofBundle = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      filters: { bundle_id: "b-roof" },
    });
    expect(byRoofBundle.days.flatMap((d) => d.cards.map((c) => c.entity_id))).toEqual(["g-roof"]);

    // contact_id: inherited_selected, inherited_single_candidate, multiple_candidates, direct gate, and excludes rejected
    const byPlumber = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      filters: { contact_id: "c-plumber" },
    });
    expect(byPlumber.days.flatMap((d) => d.cards.map((c) => c.entity_id))).toEqual(["t-via-deliv"]);

    const byRejected = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      filters: { contact_id: "c-rejected" },
    });
    expect(byRejected.days.flatMap((d) => d.cards.map((c) => c.entity_id))).toEqual([]);

    const byCandA = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      filters: { contact_id: "c-cand-a" },
    });
    expect(byCandA.days.flatMap((d) => d.cards.map((c) => c.entity_id)).sort()).toEqual([
      "t-multi-cand",
      "t-single-cand",
    ]);

    const byCandB = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      filters: { contact_id: "c-cand-b" },
    });
    expect(byCandB.days.flatMap((d) => d.cards.map((c) => c.entity_id))).toEqual(["t-multi-cand"]);

    const byRoofer = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      filters: { contact_id: "c-roofer" },
    });
    expect(byRoofer.days.flatMap((d) => d.cards.map((c) => c.entity_id))).toEqual(["g-roof"]);

    // kind filter matches coalesced card containing follow_up
    const byFollowUp = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      filters: { kind: "follow_up" },
    });
    expect(byFollowUp.days.flatMap((d) => d.cards.map((c) => c.entity_id))).toEqual([
      "t-via-deliv",
    ]);

    // priority filter uses effective_priority
    const byP0 = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      filters: { priority: "P0" },
    });
    expect(byP0.days.flatMap((d) => d.cards.map((c) => c.entity_id))).toEqual(["g-roof"]);

    // conflicts_only filter
    const byConflicts = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      filters: { conflicts_only: true },
    });
    expect(byConflicts.days.flatMap((d) => d.cards.map((c) => c.entity_id)).sort()).toEqual([
      "t-via-deliv",
      "t-yard-clash",
    ]);
    expect(byConflicts.total_conflict_count).toBe(2);
    expect(byConflicts.total_unfiltered_dated_count).toBe(10);
    expect(byConflicts.total_matching_dated_count).toBe(2);

    // Unknown space_id must remain an active filter returning zero cards (not silently disabled)
    const byUnknownSpace = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      filters: { space_id: "sp-does-not-exist" },
    });
    expect(byUnknownSpace.days.flatMap((d) => d.cards.map((c) => c.entity_id))).toEqual([]);

    // Umbrella gate contact inheritance: sub-gate inherits non-rejected contact from parent umbrella gate
    const graphWithUmbrellaContact: CasaOpsGraph = {
      ...graph,
      edges: {
        ...graph.edges,
        has_contact: [
          ...graph.edges.has_contact,
          { entity_id: "g-umbrella", contact_id: "c-roofer", role: null },
        ],
      },
    };
    const derivedUmbrella = deriveOrThrow(graphWithUmbrellaContact, TODAY);
    const byUmbrellaContact = buildCalendarViewModel(graphWithUmbrellaContact, derivedUmbrella, {
      today: TODAY,
      filters: { contact_id: "c-roofer" },
    });
    expect(byUmbrellaContact.days.flatMap((d) => d.cards.map((c) => c.entity_id)).sort()).toEqual([
      "g-roof",
      "g-sub-kitchen",
      "g-umbrella",
    ]);
  });

  it("excludes direct has_contact edges with role 'rejected' from contact_id filtering", () => {
    const graph = makeGraph({
      contacts: [makeContact("c-rej")],
      gates: [makeGate("g-rej", { unlock_date: "2026-05-12" })],
      edges: {
        has_contact: [{ entity_id: "g-rej", contact_id: "c-rej", role: "rejected" }],
      },
    });
    const derived = deriveOrThrow(graph, TODAY);
    const vm = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      filters: { contact_id: "c-rej" },
    });
    expect(vm.total_matching_dated_count).toBe(0);
  });

  it("handles leap year and year-boundary date arithmetic accurately", () => {
    const graph = makeGraph({
      tasks: [
        makeTask("t-leap", { scheduled_date: "2028-02-29" }),
        makeTask("t-ny", { scheduled_date: "2027-01-01" }),
      ],
    });
    const derivedLeap = deriveOrThrow(graph, "2028-02-26");
    const vmLeap = buildCalendarViewModel(graph, derivedLeap, { today: "2028-02-26" });
    expect(vmLeap.window_end).toBe("2028-03-03");
    expect(vmLeap.days.map((d) => d.date)).toEqual([
      "2028-02-26",
      "2028-02-27",
      "2028-02-28",
      "2028-02-29",
      "2028-03-01",
      "2028-03-02",
      "2028-03-03",
    ]);

    const derivedNy = deriveOrThrow(graph, "2026-12-29");
    const vmNy = buildCalendarViewModel(graph, derivedNy, { today: "2026-12-29" });
    expect(vmNy.window_end).toBe("2027-01-04");
    expect(vmNy.days[3]?.date).toBe("2027-01-01");
    expect(vmNy.days[3]?.cards.map((c) => c.entity_id)).toEqual(["t-ny"]);
  });

  it("applies full tie-breaker chains for overdue, day columns, and boundary summaries", () => {
    const graph = makeGraph({
      tasks: [
        // Overdue on same date with priority, blast radius, title, and id tie-breaks
        makeTask("t-od-b", { title: "Same title", priority: "P1", scheduled_date: "2026-05-08" }),
        makeTask("t-od-a", { title: "Same title", priority: "P1", scheduled_date: "2026-05-08" }),
        makeTask("t-od-p0", { title: "Zeta", priority: "P0", scheduled_date: "2026-05-08" }),
        makeTask("t-od-br", { title: "Gamma", priority: "P1", scheduled_date: "2026-05-08" }),
        makeTask("t-down-1", { title: "Downstream" }),
        // Further ahead on same date tie-breaks
        makeTask("t-ahead-b", { title: "Beta", priority: "P2", scheduled_date: "2026-05-25" }),
        makeTask("t-ahead-a", { title: "Alpha", priority: "P2", scheduled_date: "2026-05-25" }),
      ],
      edges: {
        depends_on: [{ from_id: "t-down-1", to_id: "t-od-br" }],
      },
    });
    const derived = deriveOrThrow(graph, TODAY);
    const vm = buildCalendarViewModel(graph, derived, { today: TODAY });

    expect(vm.overdue.map((c) => c.entity_id)).toEqual(["t-od-p0", "t-od-br", "t-od-a", "t-od-b"]);
    expect(vm.further_ahead.preview_items.map((p) => p.entity_id)).toEqual([
      "t-ahead-a",
      "t-ahead-b",
    ]);
  });
});

describe("computeScheduleConflict & blocked_context", () => {
  it("returns null for missing, completed, deferred, undated, or unblocked tasks", () => {
    const graph = makeGraph({
      tasks: [
        makeTask("t-done", { status: "done", scheduled_date: "2026-05-12" }),
        makeTask("t-deferred", { status: "deferred", scheduled_date: "2026-05-12" }),
        makeTask("t-undated", { scheduled_date: null }),
        makeTask("t-unblocked", { scheduled_date: "2026-05-12" }),
      ],
    });
    const derived = deriveOrThrow(graph, TODAY);

    expect(computeScheduleConflict(graph, derived, "missing-id")).toBeNull();
    expect(computeScheduleConflict(graph, derived, "t-done")).toBeNull();
    expect(computeScheduleConflict(graph, derived, "t-deferred")).toBeNull();
    expect(computeScheduleConflict(graph, derived, "t-undated")).toBeNull();
    expect(computeScheduleConflict(graph, derived, "t-unblocked")).toBeNull();
  });

  it("picks the latest dated blocker across a unified Gate + Task pool and computes max recommended_clear_date", () => {
    const graph = makeGraph({
      gates: [makeGate("g-early", { title: "Early Gate", unlock_date: "2026-05-15" })],
      tasks: [
        makeTask("t-late", { title: "Late Prep Task", scheduled_date: "2026-05-18" }),
        makeTask("t-target", { title: "Main Work", scheduled_date: "2026-05-12" }),
      ],
      edges: {
        depends_on: [
          { from_id: "t-target", to_id: "g-early" },
          { from_id: "t-target", to_id: "t-late" },
        ],
      },
    });
    const derived = deriveOrThrow(graph, TODAY);

    const conflict = computeScheduleConflict(graph, derived, "t-target");
    expect(conflict).toEqual({
      kind: "scheduled_before_task",
      blocker_id: "t-late",
      blocker_type: "task",
      blocker_title: "Late Prep Task",
      blocker_date: "2026-05-18",
      recommended_clear_date: "2026-05-19",
      additional_dated_conflict_count: 1,
      additional_blocker_count: 1,
    });
  });

  it("tie-breaks same blocker_date by Gate > Task, then higher effective_priority, then id", () => {
    const graph = makeGraph({
      gates: [
        makeGate("g-p2", { title: "Gate P2", unlock_date: "2026-05-16", priority: "P2" }),
        makeGate("g-p0-b", { title: "Gate P0 B", unlock_date: "2026-05-16", priority: "P0" }),
        makeGate("g-p0-a", { title: "Gate P0 A", unlock_date: "2026-05-16", priority: "P0" }),
      ],
      tasks: [
        makeTask("t-tie", { title: "Tie Task", scheduled_date: "2026-05-16", priority: "P0" }),
        makeTask("t-target", { title: "Dependent Task", scheduled_date: "2026-05-12" }),
      ],
      edges: {
        depends_on: [
          { from_id: "t-target", to_id: "g-p2" },
          { from_id: "t-target", to_id: "g-p0-b" },
          { from_id: "t-target", to_id: "g-p0-a" },
          { from_id: "t-target", to_id: "t-tie" },
        ],
      },
    });
    const derived = deriveOrThrow(graph, TODAY);

    const conflict = computeScheduleConflict(graph, derived, "t-target");
    expect(conflict?.kind).toBe("scheduled_before_gate_unlock");
    expect(conflict?.blocker_id).toBe("g-p0-a");
    expect(conflict?.blocker_date).toBe("2026-05-16");
    // Recommended clear date still clears Task (+1d = May 17)
    expect(conflict?.recommended_clear_date).toBe("2026-05-17");
    expect(conflict?.additional_dated_conflict_count).toBe(3);
    expect(conflict?.additional_blocker_count).toBe(3);
  });

  it("counts chained dated blockers accurately so additional_blocker_count >= additional_dated_conflict_count", () => {
    const graph = makeGraph({
      gates: [makeGate("g-root", { title: "Root Gate", unlock_date: "2026-05-18" })],
      tasks: [
        makeTask("t-prep", { title: "Prep Task", scheduled_date: "2026-05-16" }),
        makeTask("t-undated", { title: "Undated Blocker" }),
        makeTask("t-target", { title: "Install Task", scheduled_date: "2026-05-12" }),
      ],
      edges: {
        depends_on: [
          { from_id: "t-target", to_id: "t-prep" },
          { from_id: "t-prep", to_id: "g-root" },
          { from_id: "t-target", to_id: "t-undated" },
        ],
      },
    });
    const derived = deriveOrThrow(graph, TODAY);

    const conflict = computeScheduleConflict(graph, derived, "t-target");
    expect(conflict?.blocker_id).toBe("g-root");
    expect(conflict?.recommended_clear_date).toBe("2026-05-18");
    expect(conflict?.additional_dated_conflict_count).toBe(1); // t-prep
    expect(conflict?.additional_blocker_count).toBe(2); // t-prep + t-undated
  });

  it("treats same-day scheduling as non-conflicting and falls back to calm blocked_context", () => {
    const graph = makeGraph({
      gates: [makeGate("g-unlock", { title: "Delivery Gate", unlock_date: "2026-05-15" })],
      tasks: [
        makeTask("t-same-day", { title: "Unpack shipment", scheduled_date: "2026-05-15" }),
        makeTask("t-after", { title: "Assemble", scheduled_date: "2026-05-16" }),
      ],
      edges: {
        depends_on: [
          { from_id: "t-same-day", to_id: "g-unlock" },
          { from_id: "t-after", to_id: "g-unlock" },
        ],
      },
    });
    const derived = deriveOrThrow(graph, TODAY);

    expect(computeScheduleConflict(graph, derived, "t-same-day")).toBeNull();
    expect(computeScheduleConflict(graph, derived, "t-after")).toBeNull();

    const vm = buildCalendarViewModel(graph, derived, { today: TODAY });
    const sameDayCard = vm.days.flatMap((d) => d.cards).find((c) => c.entity_id === "t-same-day");
    expect(sameDayCard?.conflict).toBeNull();
    expect(sameDayCard?.blocked_context).toEqual({
      blocker_id: "g-unlock",
      blocker_type: "gate",
      blocker_title: "Delivery Gate",
      blocker_root_kind: "unlock_date",
      additional_blocker_count: 0,
    });
  });

  it("excludes ancestor parent task dates while still inheriting parent and deliverable dependencies", () => {
    const graph = makeGraph({
      gates: [
        makeGate("g-parent-dep", { title: "Parent Dep Gate", unlock_date: "2026-05-20" }),
        makeGate("g-deliv-dep", { title: "Deliverable Dep Gate", unlock_date: "2026-05-22" }),
      ],
      deliverables: [makeDeliverable("d-main", { title: "Main Deliverable" })],
      tasks: [
        makeTask("t-parent", { title: "Parent Rollup", scheduled_date: "2026-05-25" }),
        makeTask("t-child", {
          title: "Subtask",
          parent_id: "t-parent",
          scheduled_date: "2026-05-14",
        }),
      ],
      edges: {
        fulfills: [{ task_id: "t-parent", deliverable_id: "d-main" }],
        depends_on: [
          { from_id: "t-parent", to_id: "g-parent-dep" },
          { from_id: "d-main", to_id: "g-deliv-dep" },
        ],
      },
    });
    const derived = deriveOrThrow(graph, TODAY);

    const conflict = computeScheduleConflict(graph, derived, "t-child");
    // Must cite g-deliv-dep (May 22) and also count g-parent-dep (May 20), NEVER t-parent (May 25)
    expect(conflict?.blocker_id).toBe("g-deliv-dep");
    expect(conflict?.blocker_date).toBe("2026-05-22");
    expect(conflict?.additional_dated_conflict_count).toBe(1);
  });

  it("prunes immediately at resolved (canceled/done/unlocked) nodes and skips deferred prerequisites", () => {
    const graph = makeGraph({
      deliverables: [makeDeliverable("d-deferred", { status: "deferred" })],
      gates: [
        makeGate("g-behind-canceled", { title: "Hidden Gate", unlock_date: "2026-05-28" }),
        makeGate("g-unlocked", {
          title: "Unlocked Gate",
          status: "unlocked",
          unlock_date: "2026-05-28",
        }),
      ],
      tasks: [
        makeTask("t-canceled-prereq", { status: "canceled", scheduled_date: "2026-05-25" }),
        makeTask("t-deferred-prereq", {
          title: "Parked Prep",
          status: "deferred",
          scheduled_date: "2026-05-25",
        }),
        makeTask("t-advances-unlocked", { scheduled_date: "2026-05-26" }),
        makeTask("t-clean", { title: "Clean Task", scheduled_date: "2026-05-12" }),
        makeTask("t-blocked-by-deferred", {
          title: "Blocked by Deferred",
          scheduled_date: "2026-05-12",
        }),
        makeTask("t-blocked-by-def-deliv", {
          title: "Blocked by Deferred Deliverable",
          scheduled_date: "2026-05-12",
        }),
      ],
      edges: {
        depends_on: [
          { from_id: "t-clean", to_id: "t-canceled-prereq" },
          { from_id: "t-clean", to_id: "g-unlocked" },
          { from_id: "t-canceled-prereq", to_id: "g-behind-canceled" },
          { from_id: "t-blocked-by-deferred", to_id: "t-deferred-prereq" },
          { from_id: "t-deferred-prereq", to_id: "g-behind-canceled" },
          { from_id: "t-blocked-by-def-deliv", to_id: "d-deferred" },
          { from_id: "d-deferred", to_id: "g-behind-canceled" },
        ],
        advances: [{ task_id: "t-advances-unlocked", gate_id: "g-unlocked" }],
      },
    });
    const derived = deriveOrThrow(graph, TODAY);

    // Resolved prereqs don't block or leak upstream dates
    expect(computeScheduleConflict(graph, derived, "t-clean")).toBeNull();

    // Deferred prereq task & deferred deliverable do not create schedule conflicts
    expect(computeScheduleConflict(graph, derived, "t-blocked-by-deferred")).toBeNull();
    expect(computeScheduleConflict(graph, derived, "t-blocked-by-def-deliv")).toBeNull();
    const vm = buildCalendarViewModel(graph, derived, { today: TODAY });
    const card = vm.days
      .flatMap((d) => d.cards)
      .find((c) => c.entity_id === "t-blocked-by-deferred");
    expect(card?.conflict).toBeNull();
    expect(card?.blocked_context?.blocker_id).toBe("t-deferred-prereq");
    expect(card?.blocked_context?.blocker_root_kind).toBe("deferred_dependency");
  });

  it("traverses active ADVANCES tasks, FULFILLS tasks, child tasks, sub-gates, and inherited upstream deps", () => {
    const graph = makeGraph({
      gates: [
        makeGate("g-umbrella", { title: "Umbrella Gate", unlock_date: null }),
        makeGate("g-sub", {
          title: "Sub Gate",
          parent_id: "g-umbrella",
          unlock_date: "2026-05-16",
        }),
        makeGate("g-upstream-of-parent", {
          title: "Upstream Gate via Blocker Parent",
          unlock_date: "2026-05-23",
        }),
      ],
      deliverables: [makeDeliverable("d-prep", { title: "Prep Deliverable" })],
      tasks: [
        makeTask("t-adv", { title: "Submit application", scheduled_date: "2026-05-17" }),
        makeTask("t-fulfill", { title: "Order parts", scheduled_date: "2026-05-19" }),
        makeTask("t-blocker-parent", { title: "Blocker Parent" }),
        makeTask("t-blocker-child", {
          title: "Blocker Child",
          parent_id: "t-blocker-parent",
          scheduled_date: "2026-05-18",
        }),
        makeTask("t-final", { title: "Final step", scheduled_date: "2026-05-12" }),
      ],
      edges: {
        advances: [{ task_id: "t-adv", gate_id: "g-umbrella" }],
        fulfills: [{ task_id: "t-fulfill", deliverable_id: "d-prep" }],
        depends_on: [
          { from_id: "t-final", to_id: "g-umbrella" },
          { from_id: "t-final", to_id: "d-prep" },
          { from_id: "t-final", to_id: "t-blocker-child" },
          { from_id: "t-blocker-parent", to_id: "g-upstream-of-parent" },
        ],
      },
    });
    const derived = deriveOrThrow(graph, TODAY);

    const conflict = computeScheduleConflict(graph, derived, "t-final");
    expect(conflict?.blocker_id).toBe("g-upstream-of-parent");
    expect(conflict?.blocker_date).toBe("2026-05-23");
    expect(conflict?.recommended_clear_date).toBe("2026-05-23");
    // Candidates: g-sub (May 16), t-adv (May 17), t-blocker-child (May 18), t-fulfill (May 19), g-upstream-of-parent (May 23)
    expect(conflict?.additional_dated_conflict_count).toBe(4);
  });

  it("returns null for done, canceled, directly deferred, and effectively deferred tasks even when scheduled before an upstream blocker", () => {
    const graph = makeGraph({
      gates: [makeGate("g-future", { title: "Future Gate", unlock_date: "2026-05-20" })],
      tasks: [
        makeTask("t-done", { status: "done", scheduled_date: "2026-05-12" }),
        makeTask("t-canceled", { status: "canceled", scheduled_date: "2026-05-12" }),
        makeTask("t-deferred", { status: "deferred", scheduled_date: "2026-05-12" }),
        makeTask("t-parent-def", { status: "deferred" }),
        makeTask("t-eff-def", {
          status: "todo",
          parent_id: "t-parent-def",
          scheduled_date: "2026-05-12",
        }),
      ],
      edges: {
        depends_on: [
          { from_id: "t-done", to_id: "g-future" },
          { from_id: "t-canceled", to_id: "g-future" },
          { from_id: "t-deferred", to_id: "g-future" },
          { from_id: "t-eff-def", to_id: "g-future" },
        ],
      },
    });
    const derived = deriveOrThrow(graph, TODAY);

    expect(computeScheduleConflict(graph, derived, "t-done")).toBeNull();
    expect(computeScheduleConflict(graph, derived, "t-canceled")).toBeNull();
    expect(computeScheduleConflict(graph, derived, "t-deferred")).toBeNull();
    expect(computeScheduleConflict(graph, derived, "t-eff-def")).toBeNull();
  });
});

describe("getRelatedCalendarEntityIds", () => {
  it("returns visible upstream ancestors, downstream descendants, and same-entity cross-day cards", () => {
    const graph = makeGraph({
      gates: [makeGate("g-1", { unlock_date: "2026-05-11" })],
      tasks: [
        makeTask("t-mid", { follow_up_date: "2026-05-12", scheduled_date: "2026-05-14" }),
        makeTask("t-down", { scheduled_date: "2026-05-16" }),
        makeTask("t-hidden", { scheduled_date: "2026-05-25" }),
        makeTask("t-unrelated", { scheduled_date: "2026-05-13" }),
      ],
      edges: {
        depends_on: [
          { from_id: "t-mid", to_id: "g-1" },
          { from_id: "t-down", to_id: "t-mid" },
          { from_id: "t-hidden", to_id: "t-down" },
        ],
      },
    });

    const visibleCards = [
      { card_id: "g-1:2026-05-11", entity_id: "g-1" },
      { card_id: "t-mid:2026-05-12", entity_id: "t-mid" },
      { card_id: "t-mid:2026-05-14", entity_id: "t-mid" },
      { card_id: "t-down:2026-05-16", entity_id: "t-down" },
      { card_id: "t-unrelated:2026-05-13", entity_id: "t-unrelated" },
    ];

    const related = getRelatedCalendarEntityIds(graph, "t-mid:2026-05-14", "t-mid", visibleCards);
    expect(related).toEqual({
      focused_card_id: "t-mid:2026-05-14",
      focused_entity_id: "t-mid",
      upstream_ids: ["g-1"],
      downstream_ids: ["t-down"],
      same_entity_card_ids: ["t-mid:2026-05-12"],
    });

    // Unknown entity returns empty arrays cleanly
    expect(
      getRelatedCalendarEntityIds(graph, "unknown:2026-05-14", "unknown", visibleCards),
    ).toEqual({
      focused_card_id: "unknown:2026-05-14",
      focused_entity_id: "unknown",
      upstream_ids: [],
      downstream_ids: [],
      same_entity_card_ids: [],
    });
  });
});

describe("Recurring Maintenance Calendar Integration (AC-2, AC-3, AC-7)", () => {
  const MONTHLY_RULE = { mode: "after_completion", interval: 1, unit: "month" } as const;

  it("populates is_recurring & schedule_summary, suppresses blocked-routine overdue cards, and keeps future blocked routines calmly in-window", () => {
    const graph: CasaOpsGraph = {
      spaces: { s_kitchen: makeSpace("s_kitchen", { title: "Kitchen" }) },
      gates: {
        g_ren: makeGate("g_ren", { title: "Renovation Finish", unlock_date: "2026-05-20" }),
      },
      deliverables: {
        d_ren: makeDeliverable("d_ren", { title: "Install Cabinets", status: "planned" }),
      },
      tasks: {
        t_rec_due: makeTask("t_rec_due", {
          title: "Clean Filter",
          recurrence: MONTHLY_RULE,
          scheduled_date: "2026-05-08",
        }),
        t_rec_blocked_past: makeTask("t_rec_blocked_past", {
          title: "Seal New Countertop",
          recurrence: MONTHLY_RULE,
          scheduled_date: "2026-05-07",
        }),
        t_rec_blocked_future: makeTask("t_rec_blocked_future", {
          title: "Oil Cabinet Hinges",
          recurrence: MONTHLY_RULE,
          scheduled_date: "2026-05-13",
        }),
      },
      bundles: {},
      contacts: {},
      fixtures: {
        fx_sink: {
          id: "fx_sink",
          title: "Kitchen Sink",
          kind: "plumbing_fixture",
          space_id: "s_kitchen",
          created_at: NOW,
          updated_at: NOW,
        },
      },
      edges: {
        depends_on: [
          { from_id: "t_rec_blocked_past", to_id: "d_ren" },
          { from_id: "t_rec_blocked_future", to_id: "g_ren" },
        ],
        fulfills: [],
        advances: [],
        in_space: [],
        in_bundle: [],
        has_contact: [],
        targets: [{ entity_id: "t_rec_due", fixture_id: "fx_sink" }],
      },
      timeline: [],
      reference_specs: [],
      cancellation_reviews: [],
      floor_plans: [],
      regions: [],
    };

    const derived = deriveOrThrow(graph, TODAY);
    const vm = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      window_start: TODAY,
      window_days: 7,
    });

    // Only unblocked overdue routine enters Calendar.overdue; blocked past routine is suppressed
    expect(vm.overdue.map((c) => c.entity_id)).toEqual(["t_rec_due"]);
    expect(vm.overdue[0]).toMatchObject({
      is_recurring: true,
      schedule_summary: "Monthly after done",
      is_recurring_occurrence: false,
    });

    // Blocked future routine appears calmly in its day column with schedule conflict
    const may13 = vm.days.find((d) => d.date === "2026-05-13");
    const blockedFutureCard = may13?.cards.find((c) => c.entity_id === "t_rec_blocked_future");
    expect(blockedFutureCard).toMatchObject({
      is_recurring: true,
      schedule_summary: "Monthly after done",
      is_blocked: true,
      is_overdue: false,
    });
    expect(blockedFutureCard?.conflict?.blocker_id).toBe("g_ren");

    // Calendar space_id filter inherits TARGETS -> Fixture.space_id
    const kitchenVm = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      window_start: TODAY,
      window_days: 7,
      filters: { space_id: "s_kitchen" },
    });
    expect(kitchenVm.overdue.map((c) => c.entity_id)).toEqual(["t_rec_due"]);
  });

  it("projects coalesced occurrence_completed cards when include_completed is true, honoring filters and converted/paused/retired tasks", () => {
    const graph: CasaOpsGraph = {
      spaces: {
        s_kitchen: makeSpace("s_kitchen", { title: "Kitchen" }),
        s_garage: makeSpace("s_garage", { title: "Garage" }),
      },
      gates: {},
      deliverables: {},
      tasks: {
        t_rec: makeTask("t_rec", {
          title: "Clean AC Filter",
          priority: "P1",
          recurrence: MONTHLY_RULE,
          scheduled_date: "2026-06-11",
        }),
        t_converted: makeTask("t_converted", {
          title: "Former Routine",
          priority: "P2",
          recurrence: null,
          status: "todo",
        }),
        t_retired: makeTask("t_retired", {
          title: "Retired Boiler Check",
          priority: "P2",
          recurrence: MONTHLY_RULE,
          status: "canceled",
        }),
      },
      bundles: { b_hvac: makeBundle("b_hvac", { title: "HVAC" }) },
      contacts: {},
      fixtures: {
        fx_ac: {
          id: "fx_ac",
          title: "Mini-Split",
          kind: "appliance",
          space_id: "s_kitchen",
          created_at: NOW,
          updated_at: NOW,
        },
      },
      edges: {
        depends_on: [],
        fulfills: [],
        advances: [],
        in_space: [{ entity_id: "t_retired", space_id: "s_garage" }],
        in_bundle: [{ entity_id: "t_rec", bundle_id: "b_hvac" }],
        has_contact: [],
        targets: [{ entity_id: "t_rec", fixture_id: "fx_ac" }],
      },
      timeline: [
        // Two completions on the same day for t_rec -> must coalesce into ONE card
        {
          id: "tl-1",
          entity_id: "t_rec",
          created_at: "2026-05-11T09:00:00Z",
          kind: "system",
          event: {
            type: "occurrence_completed",
            completed_on: "2026-05-11",
            previous_scheduled_date: "2026-05-11",
            next_scheduled_date: "2026-06-11",
          },
        },
        {
          id: "tl-2",
          entity_id: "t_rec",
          created_at: "2026-05-11T15:00:00Z",
          kind: "system",
          event: {
            type: "occurrence_completed",
            completed_on: "2026-05-11",
            previous_scheduled_date: "2026-06-11",
            next_scheduled_date: "2026-07-11",
          },
        },
        // Completion for converted-to-one-time task in window
        {
          id: "tl-3",
          entity_id: "t_converted",
          created_at: "2026-05-12T10:00:00Z",
          kind: "system",
          event: {
            type: "occurrence_completed",
            completed_on: "2026-05-12",
            previous_scheduled_date: "2026-05-12",
            next_scheduled_date: "2026-06-12",
          },
        },
        // Completion for retired task in window (before today, still inside window_start..window_end)
        {
          id: "tl-4",
          entity_id: "t_retired",
          created_at: "2026-05-09T10:00:00Z",
          kind: "system",
          event: {
            type: "occurrence_completed",
            completed_on: "2026-05-09",
            previous_scheduled_date: "2026-05-09",
            next_scheduled_date: "2026-06-09",
          },
        },
        // Out-of-window completion -> must be excluded
        {
          id: "tl-5",
          entity_id: "t_rec",
          created_at: "2026-04-01T10:00:00Z",
          kind: "system",
          event: {
            type: "occurrence_completed",
            completed_on: "2026-04-01",
            previous_scheduled_date: "2026-04-01",
            next_scheduled_date: "2026-05-01",
          },
        },
      ],
      reference_specs: [],
      cancellation_reviews: [],
      floor_plans: [],
      regions: [],
    };

    const derived = deriveOrThrow(graph, TODAY);

    // Without include_completed: no occurrence_completed cards
    const withoutCompleted = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      window_start: "2026-05-09",
      window_days: 5,
    });
    expect(withoutCompleted.days.flatMap((d) => d.cards)).toEqual([]);

    // With include_completed: true
    const withCompleted = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      window_start: "2026-05-09",
      window_days: 5,
      filters: { include_completed: true },
    });

    expect(withCompleted.overdue).toEqual([]);
    expect(withCompleted.total_conflict_count).toBe(0);
    // Further ahead only counts active future t_rec (2026-06-11), never occurrence_completed
    expect(withCompleted.further_ahead.count).toBe(1);

    const may09Cards = withCompleted.days.find((d) => d.date === "2026-05-09")?.cards ?? [];
    expect(may09Cards).toHaveLength(1);
    expect(may09Cards[0]).toMatchObject({
      card_id: "t_retired:completed:2026-05-09",
      is_completed: true,
      is_recurring_occurrence: true,
      is_overdue: false,
      conflict: null,
      blocked_context: null,
    });

    const may11Cards = withCompleted.days.find((d) => d.date === "2026-05-11")?.cards ?? [];
    expect(may11Cards).toHaveLength(1); // Coalesced!
    expect(may11Cards[0]).toMatchObject({
      card_id: "t_rec:completed:2026-05-11",
      is_completed: true,
      is_recurring: true,
      schedule_summary: "Monthly after done",
      is_recurring_occurrence: true,
    });

    const may12Cards = withCompleted.days.find((d) => d.date === "2026-05-12")?.cards ?? [];
    expect(may12Cards).toHaveLength(1);
    expect(may12Cards[0]).toMatchObject({
      card_id: "t_converted:completed:2026-05-12",
      is_completed: true,
      is_recurring: false,
      schedule_summary: null,
      is_recurring_occurrence: true,
    });

    // Respects Calendar filters: space_id (inherited Fixture.space_id), kind, priority
    const kitchenFiltered = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      window_start: "2026-05-09",
      window_days: 5,
      filters: { include_completed: true, space_id: "s_kitchen" },
    });
    expect(kitchenFiltered.days.flatMap((d) => d.cards).map((c) => c.card_id)).toEqual([
      "t_rec:completed:2026-05-11",
    ]);

    const followUpOnly = buildCalendarViewModel(graph, derived, {
      today: TODAY,
      window_start: "2026-05-09",
      window_days: 5,
      filters: { include_completed: true, kind: "follow_up" },
    });
    expect(followUpOnly.days.flatMap((d) => d.cards)).toEqual([]);
  });
});

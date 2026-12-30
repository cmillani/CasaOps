import { describe, expect, it } from "vitest";
import {
  buildTestGraph,
  makeBundle,
  makeContact,
  makeDeliverable,
  makeGate,
  makeSpace,
  makeTask,
} from "../test/domainFixtures";
import { deriveGraphState } from "./derive";
import { buildRoutinesViewModel } from "./recurrence";
import type { CasaOpsGraph, DerivedGraphState, IsoDate, RecurrenceRule } from "./types";

const TODAY: IsoDate = "2026-05-10";
const NOW = "2026-05-10T10:00:00Z";

const AFTER_COMPLETION_MONTHLY: RecurrenceRule = {
  mode: "after_completion",
  interval: 1,
  unit: "month",
};

const FIXED_WEEKLY: RecurrenceRule = {
  mode: "fixed_calendar",
  interval: 1,
  unit: "week",
  weekdays: ["mon"],
  anchor_date: "2026-05-04",
};

function deriveOrThrow(graph: CasaOpsGraph, today: IsoDate = TODAY): DerivedGraphState {
  const res = deriveGraphState(graph, today);
  if (!res.ok) {
    throw new Error(`deriveGraphState failed: ${res.error.message}`);
  }
  return res.value;
}

function buildRoutinesFixtureGraph(): CasaOpsGraph {
  return buildTestGraph({
    spaces: [
      makeSpace("S_HOUSE", { title: "Whole House" }),
      makeSpace("S_KITCHEN", { title: "Kitchen", parent_id: "S_HOUSE" }),
      makeSpace("S_YARD", { title: "Yard", parent_id: "S_HOUSE" }),
    ],
    fixtures: [
      {
        id: "FX_FRIDGE",
        title: "Refrigerator",
        kind: "appliance",
        space_id: "S_KITCHEN",
        created_at: NOW,
        updated_at: NOW,
      },
      {
        id: "FX_SPRINKLER",
        title: "Irrigation Valve",
        kind: "plumbing_fixture",
        space_id: "S_YARD",
        created_at: NOW,
        updated_at: NOW,
      },
    ],
    bundles: [
      makeBundle("B_SEASONAL", { title: "Seasonal Home Care" }),
      makeBundle("B_YARD", { title: "Yard Care" }),
    ],
    contacts: [
      makeContact("C_TECH", { name: "Northstar HVAC" }),
      makeContact("C_REJ", { name: "Old Vendor" }),
    ],
    gates: [makeGate("G_INSPECT", { title: "Final Inspection", status: "locked" })],
    deliverables: [
      makeDeliverable("D_DONE_KITCHEN", { title: "Install New Fridge", status: "done" }),
      makeDeliverable("D_OPEN_YARD", { title: "Grade Back Patio", status: "planned" }),
    ],
    tasks: [
      // One-time task (must never appear in RoutinesViewModel)
      makeTask("T_ONETIME", { title: "Buy Doormat", recurrence: null, scheduled_date: TODAY }),
      // 1. Needs schedule (recently unblocked after D_DONE_KITCHEN finished)
      makeTask("T_NEEDS_SCHED", {
        title: "Replace Fridge Water Filter",
        priority: "P2",
        recurrence: AFTER_COMPLETION_MONTHLY,
        scheduled_date: null,
      }),
      // 2. Overdue routine (2 days overdue, external turn with overdue follow-up)
      makeTask("T_OVERDUE", {
        title: "Check Freezer Gasket",
        priority: "P1",
        ball_in_court: "external",
        recurrence: FIXED_WEEKLY,
        scheduled_date: "2026-05-08",
        follow_up_date: "2026-05-09",
      }),
      // 3. Due today
      makeTask("T_DUE_TODAY", {
        title: "Run Dishwasher Clean Cycle",
        priority: "P2",
        recurrence: AFTER_COMPLETION_MONTHLY,
        scheduled_date: "2026-05-10",
      }),
      // 4. Coming up (+5d)
      makeTask("T_COMING_5D", {
        title: "Flush Irrigation Line",
        priority: "P2",
        recurrence: FIXED_WEEKLY,
        scheduled_date: "2026-05-15",
      }),
      // 5. Coming up (+20d, more recently completed than T_COMING_5D)
      makeTask("T_COMING_20D", {
        title: "Wipe Range Hood Baffles",
        priority: "P1",
        recurrence: AFTER_COMPLETION_MONTHLY,
        scheduled_date: "2026-05-30",
      }),
      // 6. Waiting on renovation (blocked by D_OPEN_YARD and G_INSPECT)
      makeTask("T_BLOCKED", {
        title: "Seal Patio Pavers",
        priority: "P1",
        recurrence: AFTER_COMPLETION_MONTHLY,
        scheduled_date: "2026-05-01",
        follow_up_date: "2026-05-02",
      }),
      // 7. Paused (deferred)
      makeTask("T_PAUSED", {
        title: "Fertilize Lawn",
        status: "deferred",
        priority: "P3",
        recurrence: FIXED_WEEKLY,
        scheduled_date: "2026-05-03",
      }),
      // 8. Retired (canceled, with searchable historical note and reference spec)
      makeTask("T_RETIRED", {
        title: "Descaling Old Boiler",
        status: "canceled",
        priority: "P2",
        recurrence: AFTER_COMPLETION_MONTHLY,
        scheduled_date: "2026-04-01",
      }),
    ],
    edges: {
      depends_on: [
        { from_id: "T_NEEDS_SCHED", to_id: "D_DONE_KITCHEN" },
        { from_id: "T_BLOCKED", to_id: "D_OPEN_YARD" },
        { from_id: "T_BLOCKED", to_id: "G_INSPECT" },
      ],
      in_space: [
        // Both direct IN_SPACE and TARGETS -> FX_FRIDGE (same Kitchen space -> must dedupe)
        { entity_id: "T_NEEDS_SCHED", space_id: "S_KITCHEN" },
        { entity_id: "T_DUE_TODAY", space_id: "S_KITCHEN" },
        { entity_id: "T_COMING_20D", space_id: "S_KITCHEN" },
        { entity_id: "T_PAUSED", space_id: "S_YARD" },
      ],
      targets: [
        { entity_id: "T_NEEDS_SCHED", fixture_id: "FX_FRIDGE" },
        { entity_id: "T_OVERDUE", fixture_id: "FX_FRIDGE" },
        { entity_id: "T_COMING_5D", fixture_id: "FX_SPRINKLER" },
      ],
      in_bundle: [
        { entity_id: "T_NEEDS_SCHED", bundle_id: "B_SEASONAL" },
        { entity_id: "T_OVERDUE", bundle_id: "B_SEASONAL" },
        { entity_id: "T_COMING_5D", bundle_id: "B_YARD" },
      ],
      has_contact: [
        { entity_id: "T_OVERDUE", contact_id: "C_TECH", role: null },
        { entity_id: "T_OVERDUE", contact_id: "C_REJ", role: "rejected" },
      ],
    },
    reference_specs: [
      {
        id: "RS_1",
        entity_id: "T_RETIRED",
        kind: "note",
        label: "Descaler Model",
        value: "Citric-900",
        created_at: NOW,
        updated_at: NOW,
      },
    ],
    timeline: [
      {
        id: "TL_1",
        entity_id: "T_DUE_TODAY",
        created_at: "2026-04-10T10:00:00Z",
        kind: "system",
        event: {
          type: "occurrence_completed",
          completed_on: "2026-04-10",
          previous_scheduled_date: "2026-04-10",
          next_scheduled_date: "2026-05-10",
        },
      },
      {
        id: "TL_2",
        entity_id: "T_OVERDUE",
        created_at: "2026-05-01T10:00:00Z",
        kind: "system",
        event: {
          type: "occurrence_completed",
          completed_on: "2026-05-01",
          previous_scheduled_date: "2026-05-01",
          next_scheduled_date: "2026-05-08",
        },
      },
      {
        id: "TL_3",
        entity_id: "T_COMING_20D",
        created_at: "2026-05-05T10:00:00Z",
        kind: "system",
        event: {
          type: "occurrence_completed",
          completed_on: "2026-05-05",
          previous_scheduled_date: "2026-05-05",
          next_scheduled_date: "2026-05-30",
        },
      },
      {
        id: "TL_4",
        entity_id: "T_COMING_5D",
        created_at: "2026-04-01T10:00:00Z",
        kind: "system",
        event: {
          type: "occurrence_completed",
          completed_on: "2026-04-01",
          previous_scheduled_date: "2026-04-01",
          next_scheduled_date: "2026-05-15",
        },
      },
      {
        id: "TL_5",
        entity_id: "T_RETIRED",
        created_at: "2026-03-15T10:00:00Z",
        kind: "system",
        event: {
          type: "occurrence_completed",
          completed_on: "2026-03-15",
          previous_scheduled_date: "2026-03-15",
          next_scheduled_date: "2026-04-15",
          note: "Replaced anode rod during winter flush",
        },
      },
    ],
  });
}

describe("buildRoutinesViewModel (AC-7)", () => {
  it("partitions routines into all 5 buckets, populates metadata, and excludes retired unless toggled or queried", () => {
    const graph = buildRoutinesFixtureGraph();
    const derived = deriveOrThrow(graph);

    const vm = buildRoutinesViewModel(graph, derived);

    expect(vm.today).toBe(TODAY);
    expect(vm.total_unfiltered_count).toBe(8);
    expect(vm.total_unfiltered_active_count).toBe(7);

    // Default next_due ordering: needs_schedule first, then oldest overdue, then due today
    expect(vm.due_and_needs_schedule.map((r) => r.task_id)).toEqual([
      "T_NEEDS_SCHED",
      "T_OVERDUE",
      "T_DUE_TODAY",
    ]);
    expect(vm.coming_up.map((r) => r.task_id)).toEqual(["T_COMING_5D", "T_COMING_20D"]);
    expect(vm.waiting_on_renovation.map((r) => r.task_id)).toEqual(["T_BLOCKED"]);
    expect(vm.paused.map((r) => r.task_id)).toEqual(["T_PAUSED"]);
    expect(vm.retired).toEqual([]);

    const needsRow = vm.due_and_needs_schedule[0];
    expect(needsRow).toMatchObject({
      task_id: "T_NEEDS_SCHED",
      schedule_summary: "Monthly after done",
      recurring_urgency: "needs_schedule",
      days_until_due: null,
      is_follow_up_overdue: false,
      resolved_prerequisite_titles: ["Install New Fridge"],
      space_ids: ["S_KITCHEN"], // deduplicated IN_SPACE + TARGETS -> FX_FRIDGE
      fixture_ids: ["FX_FRIDGE"],
      bundle_ids: ["B_SEASONAL"],
      contact_ids: [],
    });

    const overdueRow = vm.due_and_needs_schedule[1];
    expect(overdueRow).toMatchObject({
      task_id: "T_OVERDUE",
      schedule_summary: "Weekly on Mon",
      recurring_urgency: "overdue",
      days_until_due: -2,
      is_follow_up_overdue: true,
      last_completed_on: "2026-05-01",
      occurrence_completion_count: 1,
      space_ids: ["S_KITCHEN"], // inherited from FX_FRIDGE
      fixture_ids: ["FX_FRIDGE"],
      contact_ids: ["C_TECH"], // excludes rejected contact
    });

    const dueTodayRow = vm.due_and_needs_schedule[2];
    expect(dueTodayRow?.days_until_due).toBe(0);
    expect(dueTodayRow?.recurring_urgency).toBe("due_today");

    const blockedRow = vm.waiting_on_renovation[0];
    expect(blockedRow).toMatchObject({
      task_id: "T_BLOCKED",
      is_blocked: true,
      recurring_urgency: null,
      is_follow_up_overdue: false, // blocked tasks never report follow-up overdue
      primary_blocker_id: "D_OPEN_YARD",
      primary_blocker_title: "Grade Back Patio",
    });

    const pausedRow = vm.paused[0];
    expect(pausedRow?.recurring_urgency).toBeNull();
  });

  it("supports sort: 'recently_done' ordering by last_completed_on descending with nulls last", () => {
    const graph = buildRoutinesFixtureGraph();
    const derived = deriveOrThrow(graph);

    const vm = buildRoutinesViewModel(graph, derived, { sort: "recently_done" });

    // T_OVERDUE (2026-05-01) -> T_DUE_TODAY (2026-04-10) -> T_NEEDS_SCHED (null)
    expect(vm.due_and_needs_schedule.map((r) => r.task_id)).toEqual([
      "T_OVERDUE",
      "T_DUE_TODAY",
      "T_NEEDS_SCHED",
    ]);
    // T_COMING_20D (2026-05-05) -> T_COMING_5D (2026-04-01)
    expect(vm.coming_up.map((r) => r.task_id)).toEqual(["T_COMING_20D", "T_COMING_5D"]);
  });

  it("includes retired routines when include_retired is true OR when query matches retired notes/specs", () => {
    const graph = buildRoutinesFixtureGraph();
    const derived = deriveOrThrow(graph);

    const withRetired = buildRoutinesViewModel(graph, derived, { include_retired: true });
    expect(withRetired.retired.map((r) => r.task_id)).toEqual(["T_RETIRED"]);
    expect(withRetired.retired[0]?.recurring_urgency).toBeNull();

    // Even with include_retired omitted/false, searching occurrence note surfaces retired row!
    const byNote = buildRoutinesViewModel(graph, derived, { query: "anode rod" });
    expect(byNote.retired.map((r) => r.task_id)).toEqual(["T_RETIRED"]);
    expect(byNote.due_and_needs_schedule).toEqual([]);
    expect(byNote.total_unfiltered_count).toBe(8);

    // Searching reference_specs value also surfaces retired row!
    const bySpec = buildRoutinesViewModel(graph, derived, { query: "citric-900" });
    expect(bySpec.retired.map((r) => r.task_id)).toEqual(["T_RETIRED"]);
  });

  it("filters by space_id (with subtree & TARGETS inheritance), fixture_id, bundle_id, contact_id, and schedule_type", () => {
    const graph = buildRoutinesFixtureGraph();
    const derived = deriveOrThrow(graph);

    // Space filter on S_KITCHEN includes T_OVERDUE via inherited FX_FRIDGE
    const kitchenVm = buildRoutinesViewModel(graph, derived, { space_id: "S_KITCHEN" });
    expect(kitchenVm.due_and_needs_schedule.map((r) => r.task_id)).toEqual([
      "T_NEEDS_SCHED",
      "T_OVERDUE",
      "T_DUE_TODAY",
    ]);
    expect(kitchenVm.coming_up.map((r) => r.task_id)).toEqual(["T_COMING_20D"]);

    // Fixture filter
    const sprinklerVm = buildRoutinesViewModel(graph, derived, { fixture_id: "FX_SPRINKLER" });
    expect(sprinklerVm.coming_up.map((r) => r.task_id)).toEqual(["T_COMING_5D"]);
    expect(sprinklerVm.due_and_needs_schedule).toEqual([]);

    // Bundle filter
    const seasonalVm = buildRoutinesViewModel(graph, derived, { bundle_id: "B_SEASONAL" });
    expect(seasonalVm.due_and_needs_schedule.map((r) => r.task_id)).toEqual([
      "T_NEEDS_SCHED",
      "T_OVERDUE",
    ]);

    // Contact filter
    const techVm = buildRoutinesViewModel(graph, derived, { contact_id: "C_TECH" });
    expect(techVm.due_and_needs_schedule.map((r) => r.task_id)).toEqual(["T_OVERDUE"]);

    // Schedule type filter
    const fixedVm = buildRoutinesViewModel(graph, derived, { schedule_type: "fixed_calendar" });
    expect(fixedVm.due_and_needs_schedule.map((r) => r.task_id)).toEqual(["T_OVERDUE"]);
    expect(fixedVm.coming_up.map((r) => r.task_id)).toEqual(["T_COMING_5D"]);
    expect(fixedVm.paused.map((r) => r.task_id)).toEqual(["T_PAUSED"]);
  });
});

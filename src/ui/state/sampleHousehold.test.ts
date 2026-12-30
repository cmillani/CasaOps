import { describe, expect, it, vi } from "vitest";
import {
  buildCalendarViewModel,
  deriveGraphState,
  getFloorUnroomedFixtures,
  getUnmappedOpenItems,
  validateGraph,
} from "../../domain";
import { InMemoryBlueprintMediaStore } from "../../storage";
import { seedSampleBlueprintMedia } from "./sampleBlueprintImages";
import {
  buildSampleHouseholdGraph,
  DEMO_FLAG_STORAGE_KEY,
  readDemoFlag,
  writeDemoFlag,
} from "./sampleHousehold";

function createMemoryWebStorage(): Storage {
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

describe("buildSampleHouseholdGraph", () => {
  const today = "2026-10-15";
  const now = "2026-10-15T12:00:00.000Z";

  it("produces a valid CasaOpsGraph passing validateGraph with all required operational scenarios", () => {
    const graph = buildSampleHouseholdGraph(today, now);
    const validation = validateGraph(graph);
    expect(validation.ok).toBe(true);

    // Nested spaces
    const spaces = Object.values(graph.spaces);
    expect(spaces.length).toBeGreaterThanOrEqual(2);
    expect(spaces.some((space) => space.parent_id !== null)).toBe(true);

    // Bundle with both selected and candidate contacts
    const bundles = Object.values(graph.bundles);
    expect(bundles.length).toBeGreaterThanOrEqual(1);
    const hasBundleWithSelectedAndCandidate = bundles.some((bundle) => {
      const roles = graph.edges.has_contact
        .filter((edge) => edge.entity_id === bundle.id)
        .map((edge) => edge.role);
      return roles.includes("selected") && roles.includes("candidate");
    });
    expect(hasBundleWithSelectedAndCandidate).toBe(true);

    const derivedRes = deriveGraphState(graph, today);
    expect(derivedRes.ok).toBe(true);
    if (!derivedRes.ok) {
      throw new Error(derivedRes.error.message);
    }
    const derived = derivedRes.value;

    // Future Gate (Upcoming)
    expect(derived.queues.upcoming_dates.length).toBeGreaterThanOrEqual(1);
    expect(
      derived.queues.upcoming_dates.some((entry) => {
        const gate = graph.gates[entry.gate_id];
        return gate !== undefined && gate.unlock_date !== null && gate.unlock_date > today;
      }),
    ).toBe(true);

    // Ready to Unlock gate
    expect(
      derived.queues.ready_to_complete_or_unlock.some((id) => graph.gates[id] !== undefined),
    ).toBe(true);

    // Overdue Waiting task
    expect(derived.queues.waiting_on_third_parties.length).toBeGreaterThanOrEqual(1);
    const hasOverdueWaitingTask = derived.queues.waiting_on_third_parties.some((id) => {
      const task = graph.tasks[id];
      return task !== undefined && task.follow_up_date !== null && task.follow_up_date <= today;
    });
    expect(hasOverdueWaitingTask).toBe(true);

    // Needs Next Action deliverable
    expect(
      derived.queues.needs_next_action.some((entry) => entry.entity_type === "deliverable"),
    ).toBe(true);

    // Prerequisite Canceled — Review item
    expect(derived.queues.prerequisite_canceled_review.length).toBeGreaterThanOrEqual(1);

    // Blocked task
    expect(derived.queues.blocked.some((id) => graph.tasks[id] !== undefined)).toBe(true);

    // Deferred conflict blocking active work
    expect(
      derived.queues.deferred.some((entry) => entry.active_blocked_dependent_ids.length > 0),
    ).toBe(true);

    // Actionable Now tasks present for immediate interaction
    expect(derived.queues.actionable_now.length).toBeGreaterThanOrEqual(1);

    // Synthetic Blueprint floor plans, regions, fixtures, and TARGETS
    expect(graph.floor_plans).toHaveLength(2);
    expect(graph.regions.some((r) => r.kind === "room" && r.status === "confirmed")).toBe(true);
    expect(graph.regions.some((r) => r.kind === "room" && r.status === "suggested")).toBe(true);
    expect(graph.regions.some((r) => r.needs_review === true)).toBe(true);
    expect(graph.regions.some((r) => r.kind === "component" && r.status === "confirmed")).toBe(
      true,
    );
    expect(graph.regions.some((r) => r.kind === "component" && r.status === "suggested")).toBe(
      true,
    );
    expect(Object.keys(graph.fixtures).length).toBeGreaterThanOrEqual(4);
    expect(graph.edges.targets.length).toBeGreaterThanOrEqual(2);
    expect(getFloorUnroomedFixtures(graph, "sample_floor_ground").length).toBeGreaterThanOrEqual(1);
    expect(getUnmappedOpenItems(graph, derived).length).toBeGreaterThanOrEqual(1);

    // Calendar & Reminders §6 stress scenarios (all relative to today)
    const calendar = buildCalendarViewModel(graph, derived, {
      today,
      window_start: today,
      filters: { include_completed: true },
    });
    expect(calendar.overdue.some((card) => card.primary_kind === "scheduled")).toBe(true);
    expect(
      calendar.days[0]?.cards.some(
        (card) => !card.is_completed && card.primary_kind === "scheduled",
      ),
    ).toBe(true);
    expect(
      calendar.days[0]?.cards.some(
        (card) => card.is_completed && card.primary_kind === "scheduled",
      ),
    ).toBe(true);
    expect(
      calendar.days
        .slice(1)
        .some((col) => col.cards.some((card) => !card.is_completed && card.conflict === null)),
    ).toBe(true);
    expect(
      calendar.days.some((col) =>
        col.cards.some((card) => card.conflict?.kind === "scheduled_before_gate_unlock"),
      ),
    ).toBe(true);
    expect(calendar.further_ahead.count).toBeGreaterThanOrEqual(2);
    expect(
      calendar.further_ahead.preview_items.some((item) => item.primary_kind === "scheduled"),
    ).toBe(true);

    // Recurring Maintenance §5 populated routines (all 5 synthetic archetypes)
    const fridgeRoutine = graph.tasks.sample_task_routine_fridge_filter;
    expect(fridgeRoutine?.recurrence?.mode).toBe("after_completion");
    expect(derived.tasks.sample_task_routine_fridge_filter?.recurring_urgency).toBe("overdue");
    expect(
      graph.edges.targets.some(
        (e) =>
          e.entity_id === "sample_task_routine_fridge_filter" &&
          e.fixture_id === "sample_fixture_fridge",
      ),
    ).toBe(true);
    const fridgeHistory = graph.timeline.filter(
      (entry) =>
        entry.entity_id === "sample_task_routine_fridge_filter" &&
        entry.kind === "system" &&
        entry.event.type === "occurrence_completed",
    );
    expect(fridgeHistory.length).toBeGreaterThanOrEqual(2);
    expect(
      fridgeHistory.some(
        (entry) =>
          entry.kind === "system" &&
          entry.event.type === "occurrence_completed" &&
          entry.event.note === "Replaced cartridge and flushed line",
      ),
    ).toBe(true);

    // Within-7d weekly fixed_calendar routine linked to Space + Bundle
    expect(graph.tasks.sample_task_routine_gfci_test?.recurrence?.mode).toBe("fixed_calendar");
    expect(derived.queues.actionable_now).toContain("sample_task_routine_gfci_test");

    // Far-future (> 7d) yearly fixed_calendar routine stays out of Do Now -> upcoming_routines
    expect(derived.queues.actionable_now).not.toContain("sample_task_routine_drainage_flush");
    expect(derived.queues.upcoming_routines).toContain("sample_task_routine_drainage_flush");

    // Blocked recurring routine (scheduled_date: null, DEPENDS_ON open deliverable)
    expect(graph.tasks.sample_task_routine_reseal_vanity?.scheduled_date).toBeNull();
    expect(derived.tasks.sample_task_routine_reseal_vanity?.is_blocked).toBe(true);

    // Paused (deferred) routine with past preserved scheduled_date
    const pausedRoutine = graph.tasks.sample_task_routine_patio_wash;
    expect(pausedRoutine?.status).toBe("deferred");
    expect(pausedRoutine?.scheduled_date != null && pausedRoutine.scheduled_date < today).toBe(
      true,
    );
  });

  it("seeds valid deterministic synthetic PNG media matching Sample Household FloorPlan sha256 hashes", async () => {
    const graph = buildSampleHouseholdGraph(today, now);
    const mediaStore = new InMemoryBlueprintMediaStore();
    await seedSampleBlueprintMedia(mediaStore);

    for (const floor of graph.floor_plans) {
      const record = await mediaStore.get(floor.media.id);
      expect(record.ok).toBe(true);
      if (record.ok) {
        expect(record.value).not.toBeNull();
        expect(record.value?.sha256).toBe(floor.media.sha256);
        expect(record.value?.mime).toBe("image/png");
      }
    }
  });

  it("computes valid date-relative unlock and follow-up dates across year boundaries", () => {
    const graph = buildSampleHouseholdGraph("2026-12-31", "2026-12-31T18:00:00.000Z");
    const validation = validateGraph(graph);
    expect(validation.ok).toBe(true);

    const derivedRes = deriveGraphState(graph, "2026-12-31");
    expect(derivedRes.ok).toBe(true);
    if (!derivedRes.ok) {
      throw new Error(derivedRes.error.message);
    }
    const derived = derivedRes.value;
    expect(derived.queues.upcoming_dates.length).toBeGreaterThanOrEqual(1);
    expect(derived.queues.ready_to_complete_or_unlock.length).toBeGreaterThanOrEqual(1);
    expect(derived.queues.waiting_on_third_parties.length).toBeGreaterThanOrEqual(1);
  });
});

describe("demo flag storage helpers", () => {
  it("writes, reads, and clears the demo flag cleanly under casaops.ui.demoActive.v1", () => {
    const storage = createMemoryWebStorage();

    expect(readDemoFlag(storage)).toBeNull();

    writeDemoFlag({ revision: 4 }, storage);
    expect(storage.getItem(DEMO_FLAG_STORAGE_KEY)).toBe(JSON.stringify({ revision: 4 }));
    expect(readDemoFlag(storage)).toEqual({ revision: 4 });

    writeDemoFlag(null, storage);
    expect(storage.getItem(DEMO_FLAG_STORAGE_KEY)).toBeNull();
    expect(readDemoFlag(storage)).toBeNull();
  });

  it("returns null on malformed or invalid stored values", () => {
    const storage = createMemoryWebStorage();

    for (const raw of [
      "not-json",
      "null",
      "[]",
      "{}",
      JSON.stringify({ revision: "1" }),
      JSON.stringify({ revision: -1 }),
      JSON.stringify({ revision: 1.5 }),
    ]) {
      storage.setItem(DEMO_FLAG_STORAGE_KEY, raw);
      expect(readDemoFlag(storage)).toBeNull();
    }
  });

  it("silently handles null or throwing storage objects without crashing", () => {
    expect(readDemoFlag(null)).toBeNull();
    expect(() => writeDemoFlag({ revision: 1 }, null)).not.toThrow();

    const throwingStorage: Storage = {
      length: 0,
      clear: vi.fn(() => {
        throw new Error("denied");
      }),
      getItem: vi.fn(() => {
        throw new Error("denied");
      }),
      key: vi.fn(() => null),
      removeItem: vi.fn(() => {
        throw new Error("denied");
      }),
      setItem: vi.fn(() => {
        throw new Error("quota");
      }),
    };

    expect(readDemoFlag(throwingStorage)).toBeNull();
    expect(() => writeDemoFlag({ revision: 2 }, throwingStorage)).not.toThrow();
    expect(() => writeDemoFlag(null, throwingStorage)).not.toThrow();
  });
});

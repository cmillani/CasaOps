import { describe, expect, it } from "vitest";
import { createSyntheticDomainModelGraph, DEFAULT_TODAY } from "../test/domainFixtures";
import {
  computeAllTaskContactFallbacks,
  computeTaskContactFallback,
  deriveGraphState,
  getContactAggregatedTimeline,
  getNodeLineage,
  getTaskInheritedSpaceSpecs,
  sortActionableNow,
} from "./derive";
import { buildGraphIndex, createEmptyGraph } from "./graph";

describe("deriveGraphState & derive barrel exports", () => {
  it("validates today with validateIsoDate and rejects malformed dates", () => {
    const graph = createEmptyGraph();

    for (const invalidDate of ["2026-02-29", "2026-13-01", "2026-4-15", "not-a-date"]) {
      const result = deriveGraphState(graph, invalidDate);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("INVALID_DATE");
      }
    }
  });

  it("derives empty state cleanly for an empty graph", () => {
    const result = deriveGraphState(createEmptyGraph(), DEFAULT_TODAY);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    expect(result.value).toEqual({
      today: DEFAULT_TODAY,
      gates: {},
      deliverables: {},
      tasks: {},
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
      },
      focus_badges: {
        passive_watch_overdue_count: 0,
        waiting_overdue_count: 0,
        deferred_conflict_count: 0,
      },
      space_rollups: {},
      bundle_rollups: {},
      task_contact_fallbacks: {},
    });
  });

  it("computes full single-pass derived state on the synthetic domain-model graph", () => {
    const graph = createSyntheticDomainModelGraph();
    const result = deriveGraphState(graph, DEFAULT_TODAY);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    const derived = result.value;
    expect(derived.today).toBe(DEFAULT_TODAY);

    // Queues
    expect(derived.queues.ready_to_complete_or_unlock).toEqual([]);
    expect(derived.queues.needs_next_action).toEqual([]);
    expect(derived.queues.prerequisite_canceled_review).toEqual([]);
    expect(derived.queues.actionable_now).toEqual(["T_QUOTE", "T_TICKET"]);
    expect(derived.queues.waiting_on_third_parties).toEqual(["G_PLAN_BATH"]);
    expect(derived.queues.upcoming_dates).toEqual([]);
    expect(derived.queues.passive_watch).toEqual([]);
    expect(derived.queues.deferred).toEqual([]);

    // G_FIBER is delegated to T_TICKET; G_PLAN is an active rollup umbrella
    expect(derived.gates.G_FIBER?.is_delegated).toBe(true);
    expect(derived.gates.G_PLAN?.is_rollup_umbrella).toBe(true);

    // Blocked: T_INSTALL_SHOWER (P1 inherited, blast 1, "Install Shower Enclosure")
    // before D_SKYLIGHT (P1, blast 1, "Skylight Glass"), then D_SHOWER (P1, blast 0),
    // then P2 blast 0: D_MIRROR ("Mirror") before D_GUTTER ("Rain Gutter").
    expect(derived.queues.blocked).toEqual([
      "T_INSTALL_SHOWER",
      "D_SKYLIGHT",
      "D_SHOWER",
      "D_MIRROR",
      "D_GUTTER",
    ]);

    expect(derived.focus_badges).toEqual({
      passive_watch_overdue_count: 0,
      waiting_overdue_count: 0,
      deferred_conflict_count: 0,
    });

    // Space rollups
    expect(derived.space_rollups).toEqual({
      S_BATH1: {
        space_id: "S_BATH1",
        done: 0,
        active: 2,
        deferred: 0,
        canceled: 0,
        has_active_or_done: true,
        recurring_total: 0,
        recurring_due_count: 0,
        recurring_overdue_count: 0,
      },
      S_GARAGE: {
        space_id: "S_GARAGE",
        done: 0,
        active: 2,
        deferred: 0,
        canceled: 0,
        has_active_or_done: true,
        recurring_total: 0,
        recurring_due_count: 0,
        recurring_overdue_count: 0,
      },
    });

    // Bundle rollups
    expect(derived.bundle_rollups).toEqual({
      B_GLAZING: {
        bundle_id: "B_GLAZING",
        done: 0,
        active: 4,
        deferred: 0,
        canceled: 0,
        has_active_or_done: true,
        effective_priority: "P1",
        recurring_total: 0,
        recurring_due_count: 0,
        recurring_overdue_count: 0,
      },
    });

    // Task contact fallbacks
    expect(derived.task_contact_fallbacks.T_QUOTE).toEqual({
      kind: "inherited_single_candidate",
      contact_id: "C_GLAZIER",
      bundle_id: "B_GLAZING",
    });
    expect(derived.task_contact_fallbacks.T_INSTALL_SHOWER).toEqual({
      kind: "inherited_single_candidate",
      contact_id: "C_GLAZIER",
      bundle_id: "B_GLAZING",
    });
    expect(derived.task_contact_fallbacks.T_TICKET).toEqual({ kind: "none" });

    // Re-exported query helpers work seamlessly
    expect(sortActionableNow(derived, "most_unlocks_first")).toEqual(["T_QUOTE", "T_TICKET"]);

    const lineage = getNodeLineage(graph, derived, "T_QUOTE");
    expect(lineage.ok).toBe(true);
    if (lineage.ok) {
      expect(lineage.value.downstream_direct_dependent_ids).toEqual([
        "D_MIRROR",
        "D_SHOWER",
        "D_SKYLIGHT",
      ]);
      expect(lineage.value.downstream_transitive_dependent_ids).toEqual([
        "D_GUTTER",
        "D_MIRROR",
        "D_SHOWER",
        "D_SKYLIGHT",
        "T_INSTALL_SHOWER",
      ]);
    }

    const index = buildGraphIndex(graph);
    expect(computeTaskContactFallback(graph, index, "T_QUOTE")).toEqual(
      derived.task_contact_fallbacks.T_QUOTE,
    );
    expect(computeAllTaskContactFallbacks(graph, index)).toEqual(derived.task_contact_fallbacks);

    const timeline = getContactAggregatedTimeline(graph, "C_GLAZIER", "all_linked");
    expect(timeline.ok).toBe(true);

    const specs = getTaskInheritedSpaceSpecs(graph, "T_QUOTE");
    expect(specs.ok).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import {
  buildTestGraph,
  DEFAULT_TODAY,
  makeBundle,
  makeContact,
  makeDeliverable,
  makeGate,
  makeSpace,
  makeTask,
} from "../../test/domainFixtures";
import { buildPrecedenceGraph } from "../gprec";
import { buildGraphIndex } from "../graph";
import type { CasaOpsGraph, DerivedGraphState, IsoDate } from "../types";
import { deriveCoreState } from "./core";
import { computeOperationalQueuesAndBadges } from "./queues";
import { computeBundleRollups, computeSpaceRollups, getNodeLineage } from "./rollups";

function buildDerivedState(graph: CasaOpsGraph, today: IsoDate = DEFAULT_TODAY) {
  const index = buildGraphIndex(graph);
  const gprec = buildPrecedenceGraph(graph, index);
  const core = deriveCoreState(graph, index, gprec, today);
  const { queues, focus_badges } = computeOperationalQueuesAndBadges(graph, index, core, today);
  const space_rollups = computeSpaceRollups(graph, index, core);
  const bundle_rollups = computeBundleRollups(graph, index, core);
  const derived: DerivedGraphState = {
    today,
    gates: core.gates,
    deliverables: core.deliverables,
    tasks: core.tasks,
    queues,
    focus_badges,
    space_rollups,
    bundle_rollups,
    task_contact_fallbacks: {},
  };
  return { index, core, derived, space_rollups, bundle_rollups };
}

describe("Explorer Rollups & Node Lineage (AC-12)", () => {
  describe("computeSpaceRollups", () => {
    it("aggregates deduplicated deliverables and top-level standalone tasks across space subtrees", () => {
      const graph = buildTestGraph({
        spaces: [
          makeSpace("S_ROOT", { title: "House" }),
          makeSpace("S_UPSTAIRS", { title: "Upstairs", parent_id: "S_ROOT" }),
          makeSpace("S_BATH", { title: "Bath", parent_id: "S_UPSTAIRS" }),
          makeSpace("S_EMPTY", { title: "Attic" }),
          makeSpace("S_OTHER", { title: "Garage" }),
        ],
        gates: [makeGate("G_PERMIT", { title: "Permit" })],
        deliverables: [
          makeDeliverable("D_DONE", { status: "done" }),
          makeDeliverable("D_ACTIVE", { status: "planned" }),
          makeDeliverable("D_DEFERRED", { status: "deferred" }),
          makeDeliverable("D_CANCELED", { status: "canceled" }),
        ],
        tasks: [
          // Standalone root task linked to S_BATH and S_UPSTAIRS -> counted once in S_ROOT & S_UPSTAIRS
          makeTask("T_STANDALONE_PARENT", { status: "todo" }),
          // Child of T_STANDALONE_PARENT also linked to S_BATH -> excluded in S_BATH/S_UPSTAIRS/S_ROOT because parent is in S
          makeTask("T_CHILD_SAME_SUBTREE", { parent_id: "T_STANDALONE_PARENT", status: "done" }),
          // Parent in S_OTHER (outside S_UPSTAIRS), child in S_BATH -> counted in S_BATH and S_UPSTAIRS, excluded in S_ROOT?
          // Wait: S_OTHER is not a descendant of S_ROOT, so parent is outside S_ROOT too -> counted in S_BATH, S_UPSTAIRS, S_ROOT!
          makeTask("T_OTHER_PARENT", { status: "todo" }),
          makeTask("T_CHILD_CROSS_SPACE", { parent_id: "T_OTHER_PARENT", status: "done" }),
          // Inherited effectively deferred standalone task (parent in S_OTHER is deferred)
          makeTask("T_OTHER_DEFERRED_PARENT", { status: "deferred" }),
          makeTask("T_CHILD_INHERITED_DEF", {
            parent_id: "T_OTHER_DEFERRED_PARENT",
            status: "todo",
          }),
          // Task with FULFILLS edge linked to S_BATH -> NOT standalone, must be excluded
          makeTask("T_FULFILLS_TASK", { status: "todo" }),
        ],
        edges: {
          in_space: [
            // Duplicate subtree links for D_DONE
            { entity_id: "D_DONE", space_id: "S_ROOT" },
            { entity_id: "D_DONE", space_id: "S_BATH" },
            { entity_id: "D_ACTIVE", space_id: "S_UPSTAIRS" },
            { entity_id: "D_DEFERRED", space_id: "S_BATH" },
            { entity_id: "D_CANCELED", space_id: "S_EMPTY" },
            { entity_id: "G_PERMIT", space_id: "S_ROOT" },
            { entity_id: "T_STANDALONE_PARENT", space_id: "S_UPSTAIRS" },
            { entity_id: "T_STANDALONE_PARENT", space_id: "S_BATH" },
            { entity_id: "T_CHILD_SAME_SUBTREE", space_id: "S_BATH" },
            { entity_id: "T_OTHER_PARENT", space_id: "S_OTHER" },
            { entity_id: "T_CHILD_CROSS_SPACE", space_id: "S_BATH" },
            { entity_id: "T_OTHER_DEFERRED_PARENT", space_id: "S_OTHER" },
            { entity_id: "T_CHILD_INHERITED_DEF", space_id: "S_BATH" },
            { entity_id: "T_FULFILLS_TASK", space_id: "S_BATH" },
          ],
          fulfills: [{ task_id: "T_FULFILLS_TASK", deliverable_id: "D_ACTIVE" }],
        },
      });

      const { space_rollups } = buildDerivedState(graph);

      // S_BATH items: D_DONE (done), D_DEFERRED (deferred), T_STANDALONE_PARENT (active),
      // T_CHILD_CROSS_SPACE (done), T_CHILD_INHERITED_DEF (deferred via parent)
      // Excluded: T_CHILD_SAME_SUBTREE (parent in S_BATH), T_FULFILLS_TASK (has FULFILLS)
      const zeroRec = { recurring_total: 0, recurring_due_count: 0, recurring_overdue_count: 0 };
      expect(space_rollups.S_BATH).toEqual({
        space_id: "S_BATH",
        done: 2,
        active: 1,
        deferred: 2,
        canceled: 0,
        has_active_or_done: true,
        ...zeroRec,
      });

      // S_UPSTAIRS adds D_ACTIVE (active); D_DONE and T_STANDALONE_PARENT are deduplicated
      expect(space_rollups.S_UPSTAIRS).toEqual({
        space_id: "S_UPSTAIRS",
        done: 2,
        active: 2,
        deferred: 2,
        canceled: 0,
        has_active_or_done: true,
        ...zeroRec,
      });

      // S_ROOT matches S_UPSTAIRS (D_DONE deduplicated, G_PERMIT ignored)
      expect(space_rollups.S_ROOT).toEqual({
        space_id: "S_ROOT",
        done: 2,
        active: 2,
        deferred: 2,
        canceled: 0,
        has_active_or_done: true,
        ...zeroRec,
      });

      // S_EMPTY has only D_CANCELED -> has_active_or_done is false
      expect(space_rollups.S_EMPTY).toEqual({
        space_id: "S_EMPTY",
        done: 0,
        active: 0,
        deferred: 0,
        canceled: 1,
        has_active_or_done: false,
        ...zeroRec,
      });
    });

    it("excludes a child task in a descendant space when its parent task is linked to an ancestor space in the same subtree", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S_PARENT"), makeSpace("S_CHILD", { parent_id: "S_PARENT" })],
        tasks: [
          makeTask("T_P", { status: "todo" }),
          makeTask("T_C", { parent_id: "T_P", status: "done" }),
        ],
        edges: {
          in_space: [
            { entity_id: "T_P", space_id: "S_PARENT" },
            { entity_id: "T_C", space_id: "S_CHILD" },
          ],
        },
      });

      const { space_rollups } = buildDerivedState(graph);
      const zeroRec = { recurring_total: 0, recurring_due_count: 0, recurring_overdue_count: 0 };

      // In S_CHILD alone, T_P is NOT in S_CHILD -> T_C is top-level standalone within S_CHILD
      expect(space_rollups.S_CHILD).toEqual({
        space_id: "S_CHILD",
        done: 1,
        active: 0,
        deferred: 0,
        canceled: 0,
        has_active_or_done: true,
        ...zeroRec,
      });

      // In S_PARENT subtree = { S_PARENT, S_CHILD }, T_P IS in S -> T_C is excluded to avoid double counting
      expect(space_rollups.S_PARENT).toEqual({
        space_id: "S_PARENT",
        done: 0,
        active: 1,
        deferred: 0,
        canceled: 0,
        has_active_or_done: true,
        ...zeroRec,
      });
    });
  });

  describe("computeBundleRollups", () => {
    it("computes counts using is_effectively_deferred and effective_priority across active members", () => {
      const graph = buildTestGraph({
        bundles: [makeBundle("B_ACTIVE"), makeBundle("B_NO_ACTIVE"), makeBundle("B_EMPTY")],
        deliverables: [
          makeDeliverable("D_DONE", { status: "done", priority: "P0" }),
          makeDeliverable("D_ACT_P2", { status: "planned", priority: "P2" }),
          makeDeliverable("D_DEF", { status: "deferred", priority: "P0" }),
          makeDeliverable("D_CAN", { status: "canceled", priority: "P0" }),
          makeDeliverable("D_UPSTREAM_P0", { status: "planned", priority: "P0" }),
        ],
        tasks: [
          // Active task whose own priority is P3, but relays P0 from D_UPSTREAM_P0!
          makeTask("T_ACT_RELAY_P0", { status: "todo", priority: "P3" }),
          // Effectively deferred via FULFILLS -> D_DEF (should count as deferred, NOT active)
          makeTask("T_EFF_DEF", { status: "todo", priority: "P0" }),
        ],
        edges: {
          in_bundle: [
            { entity_id: "D_DONE", bundle_id: "B_ACTIVE" },
            { entity_id: "D_ACT_P2", bundle_id: "B_ACTIVE" },
            { entity_id: "T_ACT_RELAY_P0", bundle_id: "B_ACTIVE" },
            { entity_id: "T_EFF_DEF", bundle_id: "B_ACTIVE" },
            { entity_id: "D_CAN", bundle_id: "B_ACTIVE" },
            { entity_id: "D_DEF", bundle_id: "B_NO_ACTIVE" },
            { entity_id: "D_CAN", bundle_id: "B_NO_ACTIVE" },
          ],
          fulfills: [{ task_id: "T_EFF_DEF", deliverable_id: "D_DEF" }],
          depends_on: [{ from_id: "D_UPSTREAM_P0", to_id: "T_ACT_RELAY_P0" }],
        },
      });

      const { bundle_rollups } = buildDerivedState(graph);
      const zeroRec = { recurring_total: 0, recurring_due_count: 0, recurring_overdue_count: 0 };

      expect(bundle_rollups.B_ACTIVE).toEqual({
        bundle_id: "B_ACTIVE",
        done: 1,
        active: 2,
        deferred: 1,
        canceled: 1,
        has_active_or_done: true,
        effective_priority: "P0",
        ...zeroRec,
      });

      expect(bundle_rollups.B_NO_ACTIVE).toEqual({
        bundle_id: "B_NO_ACTIVE",
        done: 0,
        active: 0,
        deferred: 1,
        canceled: 1,
        has_active_or_done: false,
        effective_priority: null,
        ...zeroRec,
      });

      expect(bundle_rollups.B_EMPTY).toEqual({
        bundle_id: "B_EMPTY",
        done: 0,
        active: 0,
        deferred: 0,
        canceled: 0,
        has_active_or_done: false,
        effective_priority: null,
        ...zeroRec,
      });
    });
  });

  describe("getNodeLineage", () => {
    it("rejects unknown IDs and non-blockable entities", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S_1")],
        bundles: [makeBundle("B_1")],
        contacts: [makeContact("C_1")],
      });
      const { derived } = buildDerivedState(graph);

      const missing = getNodeLineage(graph, derived, "MISSING");
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.error.code).toBe("ENTITY_NOT_FOUND");
        expect(missing.error.entity_id).toBe("MISSING");
      }

      for (const nonBlockableId of ["S_1", "B_1", "C_1"]) {
        const res = getNodeLineage(graph, derived, nonBlockableId);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_EDGE_ENDPOINT");
          expect(res.error.entity_id).toBe(nonBlockableId);
        }
      }
    });

    it("returns upstream direct/root blockers, fulfills tasks, and downstream direct/transitive dependents respecting include_resolved", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_ROOT", { ball_in_court: "external" }),
          makeGate("G_DONE", { status: "unlocked" }),
        ],
        deliverables: [
          makeDeliverable("D_MID", { priority: "P1" }),
          makeDeliverable("D_DOWN_DIRECT", { priority: "P2" }),
          makeDeliverable("D_DOWN_RESOLVED", { status: "done", priority: "P2" }),
          makeDeliverable("D_DOWN_AFTER_RESOLVED", { priority: "P2" }),
          makeDeliverable("D_DOWN_TRANSITIVE", { priority: "P2" }),
        ],
        tasks: [
          makeTask("T_FULFILL_OPEN", { status: "todo" }),
          makeTask("T_FULFILL_DONE", { status: "done", execution_type: "diy" }),
          makeTask("T_DOWN_INHERITED", { status: "todo" }),
        ],
        edges: {
          depends_on: [
            { from_id: "D_MID", to_id: "G_ROOT" },
            { from_id: "D_MID", to_id: "G_DONE" },
            { from_id: "D_DOWN_DIRECT", to_id: "D_MID" },
            { from_id: "D_DOWN_RESOLVED", to_id: "D_MID" },
            { from_id: "D_DOWN_AFTER_RESOLVED", to_id: "D_DOWN_RESOLVED" },
            { from_id: "D_DOWN_TRANSITIVE", to_id: "D_DOWN_DIRECT" },
          ],
          fulfills: [
            { task_id: "T_FULFILL_OPEN", deliverable_id: "D_MID" },
            { task_id: "T_FULFILL_DONE", deliverable_id: "D_MID" },
            { task_id: "T_DOWN_INHERITED", deliverable_id: "D_DOWN_DIRECT" },
          ],
        },
      });

      const { derived } = buildDerivedState(graph);

      // Default: include_resolved = false
      const midDefault = getNodeLineage(graph, derived, "D_MID");
      expect(midDefault.ok).toBe(true);
      if (midDefault.ok) {
        expect(midDefault.value).toEqual({
          node_id: "D_MID",
          entity_type: "deliverable",
          upstream_direct_blocker_ids: ["G_ROOT"],
          upstream_root_blockers: [
            {
              node_id: "G_ROOT",
              entity_type: "gate",
              kind: "gate",
              unlock_date: null,
            },
          ],
          fulfills_task_ids: ["T_FULFILL_OPEN"],
          downstream_direct_dependent_ids: ["D_DOWN_DIRECT"],
          downstream_transitive_dependent_ids: [
            "D_DOWN_DIRECT",
            "D_DOWN_TRANSITIVE",
            "T_DOWN_INHERITED",
          ],
        });
      }

      // With include_resolved = true
      const midResolved = getNodeLineage(graph, derived, "D_MID", { include_resolved: true });
      expect(midResolved.ok).toBe(true);
      if (midResolved.ok) {
        expect(midResolved.value).toEqual({
          node_id: "D_MID",
          entity_type: "deliverable",
          upstream_direct_blocker_ids: ["G_DONE", "G_ROOT"],
          upstream_root_blockers: [
            {
              node_id: "G_ROOT",
              entity_type: "gate",
              kind: "gate",
              unlock_date: null,
            },
          ],
          fulfills_task_ids: ["T_FULFILL_DONE", "T_FULFILL_OPEN"],
          downstream_direct_dependent_ids: ["D_DOWN_DIRECT", "D_DOWN_RESOLVED"],
          downstream_transitive_dependent_ids: [
            "D_DOWN_AFTER_RESOLVED",
            "D_DOWN_DIRECT",
            "D_DOWN_RESOLVED",
            "D_DOWN_TRANSITIVE",
            "T_DOWN_INHERITED",
          ],
        });
      }

      // Non-deliverable has empty fulfills_task_ids and traces G_ROOT downstream
      const gateLineage = getNodeLineage(graph, derived, "G_ROOT");
      expect(gateLineage.ok).toBe(true);
      if (gateLineage.ok) {
        expect(gateLineage.value.entity_type).toBe("gate");
        expect(gateLineage.value.fulfills_task_ids).toEqual([]);
        expect(gateLineage.value.downstream_direct_dependent_ids).toEqual(["D_MID"]);
        expect(gateLineage.value.downstream_transitive_dependent_ids).toEqual([
          "D_DOWN_DIRECT",
          "D_DOWN_TRANSITIVE",
          "D_MID",
          "T_DOWN_INHERITED",
          "T_FULFILL_OPEN",
        ]);
      }
    });

    it("skips ADVANCES edges from effectively deferred tasks when include_resolved is false", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G_1", { ball_in_court: "none" })],
        tasks: [makeTask("T_DEF_ADV", { status: "deferred" })],
        edges: {
          advances: [{ task_id: "T_DEF_ADV", gate_id: "G_1" }],
        },
      });
      const { derived } = buildDerivedState(graph);

      const defaultRes = getNodeLineage(graph, derived, "T_DEF_ADV");
      expect(defaultRes.ok).toBe(true);
      if (defaultRes.ok) {
        expect(defaultRes.value.downstream_transitive_dependent_ids).toEqual([]);
      }

      const includeResolvedRes = getNodeLineage(graph, derived, "T_DEF_ADV", {
        include_resolved: true,
      });
      expect(includeResolvedRes.ok).toBe(true);
      if (includeResolvedRes.ok) {
        expect(includeResolvedRes.value.entity_type).toBe("task");
        expect(includeResolvedRes.value.fulfills_task_ids).toEqual([]);
        expect(includeResolvedRes.value.downstream_transitive_dependent_ids).toEqual(["G_1"]);
      }
    });
  });

  describe("Recurring maintenance counters & renovation separation (AC-5)", () => {
    const RULE = { mode: "after_completion", interval: 1, unit: "month" } as const;

    it("excludes recurring tasks from SpaceRollup & BundleRollup renovation counts and deduplicates maintenance counters across IN_SPACE and TARGETS", () => {
      const today = "2026-05-10";
      const graph = buildTestGraph({
        spaces: [
          makeSpace("S_HOUSE", { title: "Whole House" }),
          makeSpace("S_KITCHEN", { title: "Kitchen", parent_id: "S_HOUSE" }),
          makeSpace("S_PANTRY", { title: "Pantry", parent_id: "S_KITCHEN" }),
        ],
        fixtures: [
          {
            id: "FX_FRIDGE",
            title: "Fridge",
            kind: "appliance",
            space_id: "S_KITCHEN",
            created_at: "2026-05-01T10:00:00Z",
            updated_at: "2026-05-01T10:00:00Z",
          },
          {
            id: "FX_FILTER",
            title: "Pantry Filter",
            kind: "plumbing_fixture",
            space_id: "S_PANTRY",
            created_at: "2026-05-01T10:00:00Z",
            updated_at: "2026-05-01T10:00:00Z",
          },
        ],
        bundles: [makeBundle("B_MAINT", { title: "Seasonal Maintenance" })],
        deliverables: [makeDeliverable("D_RENOV", { status: "planned", priority: "P2" })],
        tasks: [
          // 1. Overdue routine linked via BOTH IN_SPACE(S_KITCHEN) and TARGETS(FX_FRIDGE) -> must count ONCE
          makeTask("T_REC_OVERDUE", {
            priority: "P0",
            recurrence: RULE,
            scheduled_date: "2026-05-08",
          }),
          // 2. Due today routine linked ONLY via TARGETS(FX_FILTER in S_PANTRY)
          makeTask("T_REC_TODAY", {
            priority: "P1",
            recurrence: RULE,
            scheduled_date: "2026-05-10",
          }),
          // 3. Needs-schedule routine -> counts in recurring_due_count, NOT recurring_overdue_count
          makeTask("T_REC_NEEDS_SCHED", {
            priority: "P2",
            recurrence: RULE,
            scheduled_date: null,
          }),
          // 4. Coming-up routine -> counts in recurring_total only
          makeTask("T_REC_UPCOMING", {
            priority: "P2",
            recurrence: RULE,
            scheduled_date: "2026-05-15",
          }),
          // 5. Blocked routine with past date -> counts in recurring_total only (NOT due/overdue)
          makeTask("T_REC_BLOCKED", {
            priority: "P1",
            recurrence: RULE,
            scheduled_date: "2026-05-01",
          }),
          // 6. Paused (deferred) routine -> counts in recurring_total only, NOT deferred renovation count
          makeTask("T_REC_PAUSED", {
            status: "deferred",
            priority: "P1",
            recurrence: RULE,
            scheduled_date: "2026-05-01",
          }),
          // 7. Retired (canceled) routine -> excluded from recurring_total AND canceled renovation count
          makeTask("T_REC_RETIRED", {
            status: "canceled",
            priority: "P1",
            recurrence: RULE,
            scheduled_date: "2026-05-01",
          }),
        ],
        edges: {
          depends_on: [{ from_id: "T_REC_BLOCKED", to_id: "D_RENOV" }],
          in_space: [
            { entity_id: "T_REC_OVERDUE", space_id: "S_KITCHEN" },
            { entity_id: "T_REC_NEEDS_SCHED", space_id: "S_KITCHEN" },
            { entity_id: "T_REC_UPCOMING", space_id: "S_KITCHEN" },
            { entity_id: "T_REC_BLOCKED", space_id: "S_KITCHEN" },
            { entity_id: "T_REC_PAUSED", space_id: "S_KITCHEN" },
            { entity_id: "T_REC_RETIRED", space_id: "S_KITCHEN" },
          ],
          targets: [
            { entity_id: "T_REC_OVERDUE", fixture_id: "FX_FRIDGE" },
            { entity_id: "T_REC_TODAY", fixture_id: "FX_FILTER" },
          ],
          in_bundle: [
            { entity_id: "T_REC_OVERDUE", bundle_id: "B_MAINT" },
            { entity_id: "T_REC_TODAY", bundle_id: "B_MAINT" },
            { entity_id: "T_REC_NEEDS_SCHED", bundle_id: "B_MAINT" },
            { entity_id: "T_REC_UPCOMING", bundle_id: "B_MAINT" },
            { entity_id: "T_REC_BLOCKED", bundle_id: "B_MAINT" },
            { entity_id: "T_REC_PAUSED", bundle_id: "B_MAINT" },
            { entity_id: "T_REC_RETIRED", bundle_id: "B_MAINT" },
          ],
        },
      });

      const { space_rollups, bundle_rollups } = buildDerivedState(graph, today);

      // Pantry: only T_REC_TODAY via FX_FILTER
      expect(space_rollups.S_PANTRY).toEqual({
        space_id: "S_PANTRY",
        done: 0,
        active: 0,
        deferred: 0,
        canceled: 0,
        has_active_or_done: false,
        recurring_total: 1,
        recurring_due_count: 1,
        recurring_overdue_count: 0,
      });

      // Kitchen & Whole House: all 6 non-canceled routines (deduplicated!), 3 due (overdue + today + needs_schedule), 1 overdue
      for (const spaceId of ["S_KITCHEN", "S_HOUSE"] as const) {
        expect(space_rollups[spaceId]).toEqual({
          space_id: spaceId,
          done: 0,
          active: 0,
          deferred: 0,
          canceled: 0,
          has_active_or_done: false,
          recurring_total: 6,
          recurring_due_count: 3,
          recurring_overdue_count: 1,
        });
      }

      // Bundle with only recurring tasks: 0 renovation counts, effective_priority null, accurate recurring counters
      expect(bundle_rollups.B_MAINT).toEqual({
        bundle_id: "B_MAINT",
        done: 0,
        active: 0,
        deferred: 0,
        canceled: 0,
        has_active_or_done: false,
        effective_priority: null,
        recurring_total: 6,
        recurring_due_count: 3,
        recurring_overdue_count: 1,
      });
    });
  });
});

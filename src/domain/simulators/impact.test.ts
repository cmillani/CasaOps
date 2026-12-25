import { describe, expect, it } from "vitest";
import {
  buildTestGraph,
  createSyntheticDomainModelGraph,
  DEFAULT_TODAY,
  makeBundle,
  makeContact,
  makeDeliverable,
  makeGate,
  makeSpace,
  makeTask,
} from "../../test/domainFixtures";
import { simulateCancellationImpact, simulateDeferralImpact } from "./impact";

describe("simulateDeferralImpact", () => {
  describe("validation and eligibility guards", () => {
    it("rejects invalid today date with INVALID_DATE", () => {
      const graph = buildTestGraph({
        tasks: [makeTask("T1")],
      });

      const result = simulateDeferralImpact(graph, "T1", "2026-02-30");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("INVALID_DATE");
      }
    });

    it("rejects unknown entity IDs and prototype keys with ENTITY_NOT_FOUND", () => {
      const graph = buildTestGraph({
        tasks: [makeTask("T1")],
      });

      for (const missingId of ["T_MISSING", "toString", "constructor", "__proto__"]) {
        const result = simulateDeferralImpact(graph, missingId, DEFAULT_TODAY);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("ENTITY_NOT_FOUND");
          expect(result.error.entity_id).toBe(missingId);
        }
      }
    });

    it("rejects Gate, Space, Bundle, and Contact with INVALID_STATUS_TRANSITION", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        gates: [makeGate("G1", { status: "locked" }), makeGate("G2", { status: "unlocked" })],
        bundles: [makeBundle("B1")],
        contacts: [makeContact("C1")],
      });

      for (const id of ["S1", "G1", "G2", "B1", "C1"]) {
        const result = simulateDeferralImpact(graph, id, DEFAULT_TODAY);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("INVALID_STATUS_TRANSITION");
          expect(result.error.entity_id).toBe(id);
        }
      }
    });

    it("rejects resolved or already-deferred Tasks and Deliverables with INVALID_STATUS_TRANSITION", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_DONE", { status: "done" }),
          makeTask("T_CANCELED", { status: "canceled" }),
          makeTask("T_DEFERRED", { status: "deferred" }),
        ],
        deliverables: [
          makeDeliverable("D_DONE", { status: "done" }),
          makeDeliverable("D_CANCELED", { status: "canceled" }),
          makeDeliverable("D_DEFERRED", { status: "deferred" }),
        ],
      });

      for (const id of [
        "T_DONE",
        "T_CANCELED",
        "T_DEFERRED",
        "D_DONE",
        "D_CANCELED",
        "D_DEFERRED",
      ]) {
        const result = simulateDeferralImpact(graph, id, DEFAULT_TODAY);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("INVALID_STATUS_TRANSITION");
          expect(result.error.entity_id).toBe(id);
        }
      }
    });
  });

  describe("impact computation", () => {
    it("reports no active impact for an isolated task and does not mutate the graph", () => {
      const graph = buildTestGraph({
        tasks: [makeTask("T1", { status: "in_progress" })],
      });
      const snapshot = structuredClone(graph);

      const result = simulateDeferralImpact(graph, "T1", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toEqual({
          newly_effectively_deferred_task_ids: [],
          blocked_active_dependents: [],
          stalled_active_deliverable_ids: [],
          stalled_active_parent_task_ids: [],
          undelegated_locked_gate_ids: [],
          remaining_active_shared_task_ids: [],
          has_active_impact: false,
        });
      }
      expect(graph).toEqual(snapshot);
    });

    it("detects FULFILLS-bridged active P0 conflicts, newly deferred subtasks, and shared active tasks", () => {
      const graph = buildTestGraph({
        deliverables: [
          makeDeliverable("D_TARGET", { status: "planned", priority: "P2" }),
          makeDeliverable("D_OTHER_ACTIVE", { status: "in_progress", priority: "P2" }),
          makeDeliverable("D_P0_CONFLICT", { status: "planned", priority: "P0" }),
          makeDeliverable("D_ALREADY_DEFERRED", { status: "deferred", priority: "P2" }),
          makeDeliverable("D_DONE", { status: "done", priority: "P2" }),
        ],
        tasks: [
          makeTask("T_EXCL_B", { status: "todo" }),
          makeTask("T_EXCL_A", { status: "todo" }),
          makeTask("T_SUB_OF_EXCL", { status: "todo", parent_id: "T_EXCL_A" }),
          makeTask("T_SHARED_ACTIVE", { status: "todo" }),
          makeTask("T_DONE_FULFILL", { status: "done" }),
          makeTask("T_ALREADY_DEFERRED_DEP", { status: "deferred" }),
        ],
        edges: {
          fulfills: [
            { task_id: "T_EXCL_B", deliverable_id: "D_TARGET" },
            { task_id: "T_EXCL_A", deliverable_id: "D_TARGET" },
            { task_id: "T_SHARED_ACTIVE", deliverable_id: "D_TARGET" },
            { task_id: "T_SHARED_ACTIVE", deliverable_id: "D_OTHER_ACTIVE" },
            { task_id: "T_DONE_FULFILL", deliverable_id: "D_TARGET" },
          ],
          depends_on: [
            { from_id: "D_P0_CONFLICT", to_id: "T_EXCL_B" },
            { from_id: "D_P0_CONFLICT", to_id: "T_EXCL_A" },
            { from_id: "D_ALREADY_DEFERRED", to_id: "D_TARGET" },
            { from_id: "D_DONE", to_id: "D_TARGET" },
            { from_id: "T_ALREADY_DEFERRED_DEP", to_id: "T_EXCL_A" },
          ],
        },
      });

      const result = simulateDeferralImpact(graph, "D_TARGET", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.newly_effectively_deferred_task_ids).toEqual([
          "T_EXCL_A",
          "T_EXCL_B",
          "T_SUB_OF_EXCL",
        ]);
        expect(result.value.blocked_active_dependents).toEqual([
          {
            dependent_id: "D_P0_CONFLICT",
            deferred_blocker_ids: ["T_EXCL_A", "T_EXCL_B"],
          },
        ]);
        expect(result.value.remaining_active_shared_task_ids).toEqual(["T_SHARED_ACTIVE"]);
        expect(result.value.stalled_active_deliverable_ids).toEqual([]);
        expect(result.value.stalled_active_parent_task_ids).toEqual([]);
        expect(result.value.undelegated_locked_gate_ids).toEqual([]);
        expect(result.value.has_active_impact).toBe(true);
      }
    });

    it("keeps has_active_impact false when only remaining_active_shared_task_ids is non-empty", () => {
      const graph = buildTestGraph({
        deliverables: [
          makeDeliverable("D_A", { status: "planned" }),
          makeDeliverable("D_B", { status: "planned" }),
        ],
        tasks: [makeTask("T_SHARED", { status: "todo" })],
        edges: {
          fulfills: [
            { task_id: "T_SHARED", deliverable_id: "D_A" },
            { task_id: "T_SHARED", deliverable_id: "D_B" },
          ],
        },
      });

      const result = simulateDeferralImpact(graph, "D_A", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.remaining_active_shared_task_ids).toEqual(["T_SHARED"]);
        expect(result.value.newly_effectively_deferred_task_ids).toEqual([]);
        expect(result.value.has_active_impact).toBe(false);
      }
    });

    it("detects direct DEPENDS_ON active dependents across gates, deliverables, and tasks without duplicating pre-existing deferred blockers", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G_DEP", { status: "locked" })],
        deliverables: [makeDeliverable("D_DEP", { status: "planned" })],
        tasks: [
          makeTask("T_TARGET", { status: "todo" }),
          makeTask("T_PRE_DEFERRED", { status: "deferred" }),
          makeTask("T_DEP", { status: "todo" }),
        ],
        edges: {
          depends_on: [
            { from_id: "G_DEP", to_id: "T_TARGET" },
            { from_id: "D_DEP", to_id: "T_TARGET" },
            { from_id: "T_DEP", to_id: "T_TARGET" },
            { from_id: "T_DEP", to_id: "T_PRE_DEFERRED" },
          ],
        },
      });

      const result = simulateDeferralImpact(graph, "T_TARGET", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.blocked_active_dependents).toEqual([
          { dependent_id: "D_DEP", deferred_blocker_ids: ["T_TARGET"] },
          { dependent_id: "G_DEP", deferred_blocker_ids: ["T_TARGET"] },
          { dependent_id: "T_DEP", deferred_blocker_ids: ["T_TARGET"] },
        ]);
        expect(result.value.has_active_impact).toBe(true);
      }
    });

    it("detects stalled active deliverables only when transitioning from >= 1 active to 0 active unresolved FULFILLS tasks", () => {
      const graph = buildTestGraph({
        deliverables: [
          makeDeliverable("D_STALLS", { status: "in_progress" }),
          makeDeliverable("D_STILL_ACTIVE", { status: "planned" }),
          makeDeliverable("D_ALREADY_STALLED", { status: "planned" }),
        ],
        tasks: [
          makeTask("T_LAST_ACTIVE", { status: "todo" }),
          makeTask("T_ALREADY_DEF_1", { status: "deferred" }),
          makeTask("T_STILL_ACTIVE_2", { status: "todo" }),
          makeTask("T_ALREADY_DEF_2", { status: "deferred" }),
        ],
        edges: {
          fulfills: [
            { task_id: "T_LAST_ACTIVE", deliverable_id: "D_STALLS" },
            { task_id: "T_ALREADY_DEF_1", deliverable_id: "D_STALLS" },
            { task_id: "T_LAST_ACTIVE", deliverable_id: "D_STILL_ACTIVE" },
            { task_id: "T_STILL_ACTIVE_2", deliverable_id: "D_STILL_ACTIVE" },
            { task_id: "T_ALREADY_DEF_2", deliverable_id: "D_ALREADY_STALLED" },
          ],
        },
      });

      const result = simulateDeferralImpact(graph, "T_LAST_ACTIVE", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.stalled_active_deliverable_ids).toEqual(["D_STALLS"]);
        expect(result.value.remaining_active_shared_task_ids).toEqual([]);
        expect(result.value.has_active_impact).toBe(true);
      }
    });

    it("detects stalled active parent tasks when deferring their last active child directly or via deliverable deferral", () => {
      const graph = buildTestGraph({
        deliverables: [makeDeliverable("D_ONLY", { status: "planned" })],
        tasks: [
          makeTask("T_PARENT_STALLS", { status: "in_progress" }),
          makeTask("T_CHILD_ACTIVE", { status: "todo", parent_id: "T_PARENT_STALLS" }),
          makeTask("T_CHILD_DEFERRED", { status: "deferred", parent_id: "T_PARENT_STALLS" }),
          makeTask("T_PARENT_OK", { status: "todo" }),
          makeTask("T_OK_1", { status: "todo", parent_id: "T_PARENT_OK" }),
          makeTask("T_OK_2", { status: "todo", parent_id: "T_PARENT_OK" }),
        ],
        edges: {
          fulfills: [{ task_id: "T_CHILD_ACTIVE", deliverable_id: "D_ONLY" }],
        },
      });

      const directResult = simulateDeferralImpact(graph, "T_CHILD_ACTIVE", DEFAULT_TODAY);
      expect(directResult.ok).toBe(true);
      if (directResult.ok) {
        expect(directResult.value.stalled_active_parent_task_ids).toEqual(["T_PARENT_STALLS"]);
        expect(directResult.value.has_active_impact).toBe(true);
      }

      const indirectResult = simulateDeferralImpact(graph, "D_ONLY", DEFAULT_TODAY);
      expect(indirectResult.ok).toBe(true);
      if (indirectResult.ok) {
        expect(indirectResult.value.newly_effectively_deferred_task_ids).toEqual([
          "T_CHILD_ACTIVE",
        ]);
        expect(indirectResult.value.stalled_active_parent_task_ids).toEqual(["T_PARENT_STALLS"]);
        expect(indirectResult.value.has_active_impact).toBe(true);
      }
    });

    it("detects undelegated locked gates when losing their last active ADVANCES task", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_UNDELEGATED", {
            status: "locked",
            ball_in_court: "external",
            unlock_date: "2026-04-01",
          }),
          makeGate("G_STILL_DELEGATED", { status: "locked", ball_in_court: "external" }),
          makeGate("G_READY_TO_UNLOCK", {
            status: "locked",
            ball_in_court: "none",
            unlock_date: "2026-04-01",
          }),
          makeGate("G_UNLOCKED", { status: "unlocked" }),
        ],
        tasks: [
          makeTask("T_PARENT", { status: "todo" }),
          makeTask("T_ADV_1", { status: "todo", parent_id: "T_PARENT" }),
          makeTask("T_ADV_2", { status: "todo" }),
        ],
        edges: {
          advances: [
            { task_id: "T_ADV_1", gate_id: "G_UNDELEGATED" },
            { task_id: "T_ADV_1", gate_id: "G_STILL_DELEGATED" },
            { task_id: "T_ADV_2", gate_id: "G_STILL_DELEGATED" },
            { task_id: "T_ADV_1", gate_id: "G_READY_TO_UNLOCK" },
            { task_id: "T_ADV_1", gate_id: "G_UNLOCKED" },
          ],
        },
      });

      const result = simulateDeferralImpact(graph, "T_PARENT", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.newly_effectively_deferred_task_ids).toEqual(["T_ADV_1"]);
        expect(result.value.undelegated_locked_gate_ids).toEqual(["G_UNDELEGATED"]);
        expect(result.value.has_active_impact).toBe(true);
      }
    });

    it("does not re-report already-present deferred_dependency blockers when deferring an already effectively deferred todo task", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_PARENT_DEF", { status: "deferred" }),
          makeTask("T_CHILD_TODO", { status: "todo", parent_id: "T_PARENT_DEF" }),
          makeTask("T_ACTIVE_DEP", { status: "todo" }),
        ],
        edges: {
          depends_on: [{ from_id: "T_ACTIVE_DEP", to_id: "T_CHILD_TODO" }],
        },
      });

      const result = simulateDeferralImpact(graph, "T_CHILD_TODO", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.blocked_active_dependents).toEqual([]);
        expect(result.value.has_active_impact).toBe(false);
      }
    });

    it("handles synthetic domain model graph deferral cleanly", () => {
      const graph = createSyntheticDomainModelGraph();
      const snapshot = structuredClone(graph);

      const quoteImpact = simulateDeferralImpact(graph, "T_QUOTE", DEFAULT_TODAY);
      expect(quoteImpact.ok).toBe(true);
      if (quoteImpact.ok) {
        expect(quoteImpact.value.blocked_active_dependents).toEqual([
          { dependent_id: "D_GUTTER", deferred_blocker_ids: ["T_QUOTE"] },
          { dependent_id: "D_MIRROR", deferred_blocker_ids: ["T_QUOTE"] },
          { dependent_id: "D_SHOWER", deferred_blocker_ids: ["T_QUOTE"] },
          { dependent_id: "D_SKYLIGHT", deferred_blocker_ids: ["T_QUOTE"] },
          { dependent_id: "T_INSTALL_SHOWER", deferred_blocker_ids: ["T_QUOTE"] },
        ]);
        expect(quoteImpact.value.has_active_impact).toBe(true);
      }

      const ticketImpact = simulateDeferralImpact(graph, "T_TICKET", DEFAULT_TODAY);
      expect(ticketImpact.ok).toBe(true);
      if (ticketImpact.ok) {
        expect(ticketImpact.value.undelegated_locked_gate_ids).toEqual(["G_FIBER"]);
        expect(ticketImpact.value.has_active_impact).toBe(true);
      }

      expect(graph).toEqual(snapshot);
    });

    it("supports prototype-named entity IDs safely", () => {
      const task = makeTask("constructor", { status: "todo" });
      const dep = makeTask("T_DEP", { status: "todo" });
      const graph = buildTestGraph({
        tasks: [task, dep],
        edges: {
          depends_on: [{ from_id: "T_DEP", to_id: "constructor" }],
        },
      });

      const result = simulateDeferralImpact(graph, "constructor", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.blocked_active_dependents).toEqual([
          { dependent_id: "T_DEP", deferred_blocker_ids: ["constructor"] },
        ]);
        expect(result.value.has_active_impact).toBe(true);
      }
    });
  });
});

describe("simulateCancellationImpact", () => {
  describe("validation and eligibility guards", () => {
    it("rejects invalid today date with INVALID_DATE", () => {
      const graph = buildTestGraph({
        tasks: [makeTask("T1")],
      });

      const result = simulateCancellationImpact(graph, "T1", "not-a-date");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("INVALID_DATE");
      }
    });

    it("rejects unknown entity IDs and prototype keys with ENTITY_NOT_FOUND", () => {
      const graph = buildTestGraph({
        tasks: [makeTask("T1")],
      });

      for (const missingId of ["MISSING", "toString", "valueOf", "__proto__"]) {
        const result = simulateCancellationImpact(graph, missingId, DEFAULT_TODAY);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("ENTITY_NOT_FOUND");
          expect(result.error.entity_id).toBe(missingId);
        }
      }
    });

    it("rejects Gate, Space, Bundle, Contact, and already-resolved Task/Deliverable", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        gates: [makeGate("G1", { status: "locked" }), makeGate("G2", { status: "unlocked" })],
        bundles: [makeBundle("B1")],
        contacts: [makeContact("C1")],
        tasks: [
          makeTask("T_DONE", { status: "done" }),
          makeTask("T_CANCELED", { status: "canceled" }),
        ],
        deliverables: [
          makeDeliverable("D_DONE", { status: "done" }),
          makeDeliverable("D_CANCELED", { status: "canceled" }),
        ],
      });

      for (const id of [
        "S1",
        "G1",
        "G2",
        "B1",
        "C1",
        "T_DONE",
        "T_CANCELED",
        "D_DONE",
        "D_CANCELED",
      ]) {
        const result = simulateCancellationImpact(graph, id, DEFAULT_TODAY);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("INVALID_STATUS_TRANSITION");
          expect(result.error.entity_id).toBe(id);
        }
      }
    });

    it("allows canceling unresolved deferred Tasks and Deliverables", () => {
      const graph = buildTestGraph({
        deliverables: [
          makeDeliverable("D_DEF", { status: "deferred" }),
          makeDeliverable("D_ACTIVE_DEP", { status: "planned" }),
        ],
        tasks: [
          makeTask("T_DEF", { status: "deferred" }),
          makeTask("T_ACTIVE_DEP", { status: "todo" }),
        ],
        edges: {
          depends_on: [
            { from_id: "D_ACTIVE_DEP", to_id: "D_DEF" },
            { from_id: "T_ACTIVE_DEP", to_id: "T_DEF" },
          ],
        },
      });

      const delResult = simulateCancellationImpact(graph, "D_DEF", DEFAULT_TODAY);
      expect(delResult.ok).toBe(true);
      if (delResult.ok) {
        expect(delResult.value.direct_dependents_becoming_unblocked_ids).toEqual(["D_ACTIVE_DEP"]);
        expect(delResult.value.transitive_downstream_count).toBe(1);
      }

      const taskResult = simulateCancellationImpact(graph, "T_DEF", DEFAULT_TODAY);
      expect(taskResult.ok).toBe(true);
      if (taskResult.ok) {
        expect(taskResult.value.direct_dependents_becoming_unblocked_ids).toEqual(["T_ACTIVE_DEP"]);
        expect(taskResult.value.transitive_downstream_count).toBe(1);
      }
    });
  });

  describe("dependent partitioning and transitive downstream count", () => {
    it("partitions direct DEPENDS_ON dependents into unblocked, still blocked, and deferred while ignoring resolved dependents", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_OTHER_BLOCKER", { status: "locked" }),
          makeGate("G_DEP_UNBLOCKED", { status: "locked" }),
          makeGate("G_DEP_UNLOCKED", { status: "unlocked" }),
        ],
        deliverables: [
          makeDeliverable("D_TARGET", { status: "planned" }),
          makeDeliverable("D_UNBLOCKED", { status: "planned" }),
          makeDeliverable("D_STILL_BLOCKED", { status: "planned" }),
          makeDeliverable("D_DEFERRED_DEP", { status: "deferred" }),
          makeDeliverable("D_DONE_DEP", { status: "done" }),
          makeDeliverable("D_TRANSITIVE", { status: "planned" }),
        ],
        tasks: [
          makeTask("T_UNBLOCKED", { status: "todo" }),
          makeTask("T_INHERITED_DEFERRED_DEP", { status: "todo" }),
          makeTask("T_CANCELED_DEP", { status: "canceled" }),
        ],
        edges: {
          fulfills: [{ task_id: "T_INHERITED_DEFERRED_DEP", deliverable_id: "D_DEFERRED_DEP" }],
          depends_on: [
            { from_id: "G_DEP_UNBLOCKED", to_id: "D_TARGET" },
            { from_id: "G_DEP_UNLOCKED", to_id: "D_TARGET" },
            { from_id: "D_UNBLOCKED", to_id: "D_TARGET" },
            { from_id: "D_STILL_BLOCKED", to_id: "D_TARGET" },
            { from_id: "D_STILL_BLOCKED", to_id: "G_OTHER_BLOCKER" },
            { from_id: "D_DEFERRED_DEP", to_id: "D_TARGET" },
            { from_id: "D_DONE_DEP", to_id: "D_TARGET" },
            { from_id: "T_UNBLOCKED", to_id: "D_TARGET" },
            { from_id: "T_INHERITED_DEFERRED_DEP", to_id: "D_TARGET" },
            { from_id: "T_CANCELED_DEP", to_id: "D_TARGET" },
            { from_id: "D_TRANSITIVE", to_id: "D_UNBLOCKED" },
          ],
        },
      });
      const snapshot = structuredClone(graph);

      const result = simulateCancellationImpact(graph, "D_TARGET", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toEqual({
          direct_dependents_becoming_unblocked_ids: [
            "D_UNBLOCKED",
            "G_DEP_UNBLOCKED",
            "T_UNBLOCKED",
          ],
          direct_dependents_remaining_blocked_ids: ["D_STILL_BLOCKED"],
          deferred_direct_dependent_ids: ["D_DEFERRED_DEP", "T_INHERITED_DEFERRED_DEP"],
          transitive_downstream_count: 5,
          parent_task_outcome: "none",
          parent_task_id: null,
          done_sibling_count: 0,
          canceled_sibling_count: 0,
        });
      }
      expect(graph).toEqual(snapshot);
    });

    it("does not count ADVANCES targets of a deferred task in transitive_downstream_count", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1", { status: "locked" })],
        tasks: [makeTask("T_DEF", { status: "deferred" }), makeTask("T_DEP", { status: "todo" })],
        edges: {
          advances: [{ task_id: "T_DEF", gate_id: "G1" }],
          depends_on: [{ from_id: "T_DEP", to_id: "T_DEF" }],
        },
      });

      const result = simulateCancellationImpact(graph, "T_DEF", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.direct_dependents_becoming_unblocked_ids).toEqual(["T_DEP"]);
        expect(result.value.transitive_downstream_count).toBe(1);
      }
    });
  });

  describe("parent task outcome calculation", () => {
    it("returns none with parent counts when unresolved siblings remain", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_PARENT", { status: "in_progress" }),
          makeTask("T_TARGET", { status: "todo", parent_id: "T_PARENT" }),
          makeTask("T_OPEN_SIB", { status: "todo", parent_id: "T_PARENT" }),
          makeTask("T_DONE_SIB", { status: "done", parent_id: "T_PARENT" }),
          makeTask("T_CANCELED_SIB", { status: "canceled", parent_id: "T_PARENT" }),
        ],
      });

      const result = simulateCancellationImpact(graph, "T_TARGET", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.parent_task_outcome).toBe("none");
        expect(result.value.parent_task_id).toBe("T_PARENT");
        expect(result.value.done_sibling_count).toBe(1);
        expect(result.value.canceled_sibling_count).toBe(2);
      }
    });

    it("returns ready_to_complete with post-cancellation totals when last unresolved child is canceled and done siblings exist", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_PARENT", { status: "in_progress" }),
          makeTask("T_TARGET", { status: "todo", parent_id: "T_PARENT" }),
          makeTask("T_DONE_1", { status: "done", parent_id: "T_PARENT" }),
          makeTask("T_DONE_2", { status: "done", parent_id: "T_PARENT" }),
          makeTask("T_CANCELED_PRIOR", { status: "canceled", parent_id: "T_PARENT" }),
        ],
      });

      const result = simulateCancellationImpact(graph, "T_TARGET", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.parent_task_outcome).toBe("ready_to_complete");
        expect(result.value.parent_task_id).toBe("T_PARENT");
        expect(result.value.done_sibling_count).toBe(2);
        expect(result.value.canceled_sibling_count).toBe(2);
      }
    });

    it("returns returned_to_leaf when all children end up canceled with zero done siblings", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_PARENT", { status: "todo" }),
          makeTask("T_TARGET", { status: "todo", parent_id: "T_PARENT" }),
          makeTask("T_CANCELED_PRIOR", { status: "canceled", parent_id: "T_PARENT" }),
        ],
      });

      const result = simulateCancellationImpact(graph, "T_TARGET", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.parent_task_outcome).toBe("returned_to_leaf");
        expect(result.value.parent_task_id).toBe("T_PARENT");
        expect(result.value.done_sibling_count).toBe(0);
        expect(result.value.canceled_sibling_count).toBe(2);
      }
    });

    it("returns none and null parent_task_id for root tasks and tasks with already-resolved parents", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_ROOT", { status: "todo" }),
          makeTask("T_RESOLVED_PARENT", { status: "done" }),
          makeTask("T_CHILD_OF_RESOLVED", { status: "todo", parent_id: "T_RESOLVED_PARENT" }),
        ],
      });

      const rootResult = simulateCancellationImpact(graph, "T_ROOT", DEFAULT_TODAY);
      expect(rootResult.ok).toBe(true);
      if (rootResult.ok) {
        expect(rootResult.value.parent_task_outcome).toBe("none");
        expect(rootResult.value.parent_task_id).toBeNull();
        expect(rootResult.value.done_sibling_count).toBe(0);
        expect(rootResult.value.canceled_sibling_count).toBe(0);
      }

      const childOfResolved = simulateCancellationImpact(
        graph,
        "T_CHILD_OF_RESOLVED",
        DEFAULT_TODAY,
      );
      expect(childOfResolved.ok).toBe(true);
      if (childOfResolved.ok) {
        expect(childOfResolved.value.parent_task_outcome).toBe("none");
        expect(childOfResolved.value.parent_task_id).toBeNull();
        expect(childOfResolved.value.done_sibling_count).toBe(0);
        expect(childOfResolved.value.canceled_sibling_count).toBe(0);
      }
    });

    it("computes synthetic domain model graph cancellation impact accurately", () => {
      const graph = createSyntheticDomainModelGraph();
      const snapshot = structuredClone(graph);

      const result = simulateCancellationImpact(graph, "T_QUOTE", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.direct_dependents_becoming_unblocked_ids).toEqual([
          "D_SHOWER",
          "D_SKYLIGHT",
        ]);
        expect(result.value.direct_dependents_remaining_blocked_ids).toEqual(["D_MIRROR"]);
        expect(result.value.deferred_direct_dependent_ids).toEqual([]);
        expect(result.value.transitive_downstream_count).toBe(5);
        expect(result.value.parent_task_outcome).toBe("none");
        expect(result.value.parent_task_id).toBeNull();
      }
      expect(graph).toEqual(snapshot);
    });

    it("deduplicates repeated direct DEPENDS_ON edges and supports prototype-named IDs safely", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("toString", { status: "todo" }),
          makeTask("constructor", { status: "todo", parent_id: "toString" }),
          makeTask("T_DEP", { status: "todo" }),
        ],
        edges: {
          depends_on: [
            { from_id: "T_DEP", to_id: "constructor" },
            { from_id: "T_DEP", to_id: "constructor" },
          ],
        },
      });

      const result = simulateCancellationImpact(graph, "constructor", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.direct_dependents_becoming_unblocked_ids).toEqual(["T_DEP"]);
        expect(result.value.parent_task_outcome).toBe("returned_to_leaf");
        expect(result.value.parent_task_id).toBe("toString");
        expect(result.value.done_sibling_count).toBe(0);
        expect(result.value.canceled_sibling_count).toBe(1);
      }
    });

    it("returns none for a blocked parent task when canceling its last unresolved child even with done siblings", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G_BLOCKER", { status: "locked" })],
        tasks: [
          makeTask("T_BLOCKED_PARENT", { status: "in_progress" }),
          makeTask("T_DONE_SIB", { status: "done", parent_id: "T_BLOCKED_PARENT" }),
          makeTask("T_LAST_OPEN", { status: "todo", parent_id: "T_BLOCKED_PARENT" }),
        ],
        edges: {
          depends_on: [{ from_id: "T_BLOCKED_PARENT", to_id: "G_BLOCKER" }],
        },
      });

      const result = simulateCancellationImpact(graph, "T_LAST_OPEN", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.parent_task_outcome).toBe("none");
        expect(result.value.parent_task_id).toBe("T_BLOCKED_PARENT");
        expect(result.value.done_sibling_count).toBe(1);
        expect(result.value.canceled_sibling_count).toBe(1);
      }
    });

    it("returns none for an effectively deferred parent task with done siblings", () => {
      const graph = buildTestGraph({
        deliverables: [makeDeliverable("D_DEF", { status: "deferred" })],
        tasks: [
          makeTask("T_DEF_PARENT", { status: "todo" }),
          makeTask("T_DONE_SIB", { status: "done", parent_id: "T_DEF_PARENT" }),
          makeTask("T_LAST_OPEN", { status: "todo", parent_id: "T_DEF_PARENT" }),
        ],
        edges: {
          fulfills: [{ task_id: "T_DEF_PARENT", deliverable_id: "D_DEF" }],
        },
      });

      const result = simulateCancellationImpact(graph, "T_LAST_OPEN", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.parent_task_outcome).toBe("none");
        expect(result.value.parent_task_id).toBe("T_DEF_PARENT");
        expect(result.value.done_sibling_count).toBe(1);
        expect(result.value.canceled_sibling_count).toBe(1);
      }
    });

    it("returns none for an effectively deferred parent task with zero done siblings", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_DEF_PARENT", { status: "deferred" }),
          makeTask("T_LAST_OPEN", { status: "todo", parent_id: "T_DEF_PARENT" }),
        ],
      });

      const result = simulateCancellationImpact(graph, "T_LAST_OPEN", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.parent_task_outcome).toBe("none");
        expect(result.value.parent_task_id).toBe("T_DEF_PARENT");
        expect(result.value.done_sibling_count).toBe(0);
        expect(result.value.canceled_sibling_count).toBe(1);
      }
    });

    it("ignores malformed self-loop DEPENDS_ON edges on the canceled entity", () => {
      const graph = buildTestGraph({
        tasks: [makeTask("T_SELF", { status: "todo" }), makeTask("T_OTHER", { status: "todo" })],
        edges: {
          depends_on: [
            { from_id: "T_SELF", to_id: "T_SELF" },
            { from_id: "T_OTHER", to_id: "T_SELF" },
          ],
        },
      });

      const result = simulateCancellationImpact(graph, "T_SELF", DEFAULT_TODAY);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.direct_dependents_becoming_unblocked_ids).toEqual(["T_OTHER"]);
        expect(result.value.direct_dependents_remaining_blocked_ids).toEqual([]);
        expect(result.value.deferred_direct_dependent_ids).toEqual([]);
      }
    });
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  buildTestGraph,
  createTestContext,
  DEFAULT_NOW,
  DEFAULT_TODAY,
  makeBundle,
  makeContact,
  makeDeliverable,
  makeGate,
  makeSpace,
  makeTask,
} from "../../test/domainFixtures";
import { getOwnRecordValue } from "../graph";
import type { AnyNodeStatus, MutationContext } from "../types";
import { transitionStatus } from "./transition";

const LATER_NOW = "2026-04-16T09:30:00Z";

describe("transitionStatus", () => {
  describe("validity, no-op, and immutability", () => {
    it("rejects invalid today dates with INVALID_DATE", () => {
      const graph = buildTestGraph({ tasks: [makeTask("T1")] });
      const res = transitionStatus(graph, "T1", "in_progress", createTestContext(), "2026-02-30");

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_DATE");
      }
    });

    it("rejects invalid ctx.now timestamps with INVALID_TIMESTAMP", () => {
      const graph = buildTestGraph({ tasks: [makeTask("T1")] });
      const res = transitionStatus(
        graph,
        "T1",
        "in_progress",
        createTestContext("2026-04-15"),
        DEFAULT_TODAY,
      );

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_TIMESTAMP");
      }
    });

    it("rejects missing entities with ENTITY_NOT_FOUND", () => {
      const graph = buildTestGraph({});
      const res = transitionStatus(graph, "MISSING", "done", createTestContext(), DEFAULT_TODAY);

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("ENTITY_NOT_FOUND");
        expect(res.error.entity_id).toBe("MISSING");
      }
    });

    it("rejects non-blockable entities (space, bundle, contact) with INVALID_STATUS_TRANSITION", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        bundles: [makeBundle("B1")],
        contacts: [makeContact("C1")],
      });

      for (const entityId of ["S1", "B1", "C1"]) {
        const res = transitionStatus(graph, entityId, "done", createTestContext(), DEFAULT_TODAY);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_STATUS_TRANSITION");
          expect(res.error.entity_id).toBe(entityId);
        }
      }
    });

    it("rejects statuses outside the entity status domain with INVALID_STATUS_TRANSITION", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T1")],
      });

      const invalidCases: Array<[string, AnyNodeStatus]> = [
        ["G1", "todo"],
        ["G1", "done"],
        ["G1", "planned"],
        ["G1", "deferred"],
        ["G1", "canceled"],
        ["D1", "todo"],
        ["D1", "locked"],
        ["D1", "unlocked"],
        ["T1", "planned"],
        ["T1", "locked"],
        ["T1", "unlocked"],
      ];

      for (const [id, status] of invalidCases) {
        const res = transitionStatus(graph, id, status, createTestContext(), DEFAULT_TODAY);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_STATUS_TRANSITION");
          expect(res.error.entity_id).toBe(id);
        }
      }
    });

    it("returns unchanged graph with empty signals and zero ID generation on no-op transitions", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1", { status: "locked" })],
        deliverables: [makeDeliverable("D1", { status: "planned" })],
        tasks: [makeTask("T1", { status: "todo" })],
      });

      const nextId = vi.fn(() => "unused_id");
      const ctx: MutationContext = { now: LATER_NOW, nextId };

      for (const [id, status] of [
        ["G1", "locked"],
        ["D1", "planned"],
        ["T1", "todo"],
      ] as const) {
        const res = transitionStatus(graph, id, status, ctx, DEFAULT_TODAY);
        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.value.graph).toBe(graph);
          expect(res.value.auto_reopened_ids).toEqual([]);
          expect(res.value.promoted_ready_ids).toEqual([]);
          expect(res.value.returned_to_leaf_parent_ids).toEqual([]);
          expect(res.value.passive_gates_without_advances_ids).toEqual([]);
          expect(res.value.open_advances_task_ids).toEqual([]);
        }
      }

      expect(nextId).not.toHaveBeenCalled();

      // Even without nextId provided, no-op succeeds
      const noGenRes = transitionStatus(graph, "T1", "todo", { now: LATER_NOW }, DEFAULT_TODAY);
      expect(noGenRes.ok).toBe(true);
    });

    it("does not mutate the input graph on successful transitions", () => {
      const graph = buildTestGraph({
        tasks: [makeTask("T1", { status: "todo", updated_at: DEFAULT_NOW })],
      });
      const snapshot = structuredClone(graph);

      const res = transitionStatus(
        graph,
        "T1",
        "in_progress",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(res.ok).toBe(true);
      expect(graph).toEqual(snapshot);
    });
  });

  describe("AC-7: completion and unlocking guards with strict precedence", () => {
    it("rejects Task -> done when unresolved direct child Tasks exist, returning sorted child_ids", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_PARENT", { status: "in_progress" }),
          makeTask("T_Z", { parent_id: "T_PARENT", status: "todo" }),
          makeTask("T_A", { parent_id: "T_PARENT", status: "deferred" }),
          makeTask("T_M", { parent_id: "T_PARENT", status: "in_progress" }),
          makeTask("T_DONE", { parent_id: "T_PARENT", status: "done" }),
          makeTask("T_CANCELED", { parent_id: "T_PARENT", status: "canceled" }),
        ],
      });

      const res = transitionStatus(
        graph,
        "T_PARENT",
        "done",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("UNRESOLVED_CHILDREN");
        expect(res.error.entity_id).toBe("T_PARENT");
        expect(res.error.child_ids).toEqual(["T_A", "T_M", "T_Z"]);
      }
    });

    it("rejects Deliverable -> done when unresolved FULFILLS Tasks exist, returning sorted child_ids", () => {
      const graph = buildTestGraph({
        deliverables: [makeDeliverable("D1", { status: "in_progress" })],
        tasks: [
          makeTask("T_B", { status: "todo" }),
          makeTask("T_A", { status: "deferred" }),
          makeTask("T_DONE", { status: "done" }),
          makeTask("T_CANC", { status: "canceled" }),
        ],
        edges: {
          fulfills: [
            { task_id: "T_B", deliverable_id: "D1" },
            { task_id: "T_A", deliverable_id: "D1" },
            { task_id: "T_DONE", deliverable_id: "D1" },
            { task_id: "T_CANC", deliverable_id: "D1" },
          ],
        },
      });

      const res = transitionStatus(
        graph,
        "D1",
        "done",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("UNRESOLVED_FULFILLS_TASKS");
        expect(res.error.entity_id).toBe("D1");
        expect(res.error.child_ids).toEqual(["T_A", "T_B"]);
      }
    });

    it("rejects Gate -> unlocked when locked direct sub-gates exist, returning sorted child_ids", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_PARENT", { status: "locked" }),
          makeGate("G_Z", { parent_id: "G_PARENT", status: "locked" }),
          makeGate("G_A", { parent_id: "G_PARENT", status: "locked" }),
          makeGate("G_OPEN", { parent_id: "G_PARENT", status: "unlocked" }),
        ],
      });

      const res = transitionStatus(
        graph,
        "G_PARENT",
        "unlocked",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("LOCKED_SUB_GATES");
        expect(res.error.entity_id).toBe("G_PARENT");
        expect(res.error.child_ids).toEqual(["G_A", "G_Z"]);
      }
    });

    it("rejects completion/unlocking when direct or multi-hop inherited DEPENDS_ON blockers are unresolved", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G_BLOCK", { status: "locked" })],
        deliverables: [makeDeliverable("D_FULFILLED", { status: "planned" })],
        tasks: [
          makeTask("T_DIRECT_BLOCKER", { status: "todo" }),
          makeTask("T_RESOLVED_BLOCKER", { status: "done" }),
          makeTask("T_PARENT", { status: "in_progress" }),
          makeTask("T_CHILD", { parent_id: "T_PARENT", status: "in_progress" }),
        ],
        edges: {
          fulfills: [{ task_id: "T_PARENT", deliverable_id: "D_FULFILLED" }],
          depends_on: [
            { from_id: "D_FULFILLED", to_id: "G_BLOCK" },
            { from_id: "T_PARENT", to_id: "T_DIRECT_BLOCKER" },
            { from_id: "T_CHILD", to_id: "T_DIRECT_BLOCKER" },
            { from_id: "T_CHILD", to_id: "T_RESOLVED_BLOCKER" },
          ],
        },
      });

      const res = transitionStatus(
        graph,
        "T_CHILD",
        "done",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("BLOCKED_BY_DEPENDENCY");
        expect(res.error.entity_id).toBe("T_CHILD");
        expect(res.error.blocking_ids).toEqual(["G_BLOCK", "T_DIRECT_BLOCKER"]);
      }
    });

    it("enforces exact precedence: containment guard fires before DEPENDS_ON guard for Task, Deliverable, and Gate", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_BLOCKER", { status: "locked" }),
          makeGate("G_PARENT", { status: "locked" }),
          makeGate("G_SUB", { parent_id: "G_PARENT", status: "locked" }),
        ],
        deliverables: [makeDeliverable("D_PARENT", { status: "planned" })],
        tasks: [
          makeTask("T_PARENT", { status: "todo" }),
          makeTask("T_CHILD", { parent_id: "T_PARENT", status: "todo" }),
          makeTask("T_FULFILL", { status: "todo" }),
        ],
        edges: {
          fulfills: [{ task_id: "T_FULFILL", deliverable_id: "D_PARENT" }],
          depends_on: [
            { from_id: "T_PARENT", to_id: "G_BLOCKER" },
            { from_id: "D_PARENT", to_id: "G_BLOCKER" },
            { from_id: "G_PARENT", to_id: "G_BLOCKER" },
          ],
        },
      });

      const taskRes = transitionStatus(
        graph,
        "T_PARENT",
        "done",
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(taskRes.ok).toBe(false);
      if (!taskRes.ok) {
        expect(taskRes.error.code).toBe("UNRESOLVED_CHILDREN");
        expect(taskRes.error.child_ids).toEqual(["T_CHILD"]);
      }

      const delRes = transitionStatus(
        graph,
        "D_PARENT",
        "done",
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(delRes.ok).toBe(false);
      if (!delRes.ok) {
        expect(delRes.error.code).toBe("UNRESOLVED_FULFILLS_TASKS");
        expect(delRes.error.child_ids).toEqual(["T_FULFILL"]);
      }

      const gateRes = transitionStatus(
        graph,
        "G_PARENT",
        "unlocked",
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(gateRes.ok).toBe(false);
      if (!gateRes.ok) {
        expect(gateRes.error.code).toBe("LOCKED_SUB_GATES");
        expect(gateRes.error.child_ids).toEqual(["G_SUB"]);
      }
    });

    it("allows early calendar Gate unlock when unlock_date > today with 0 locked sub-gates and 0 open DEPENDS_ON, emitting ONLY gate_unlocked(early_unlock: true)", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_FUTURE", { status: "locked", unlock_date: "2026-05-01" }),
          makeGate("G_DUE", { status: "locked", unlock_date: DEFAULT_TODAY }),
          makeGate("G_NODATE", { status: "locked", unlock_date: null }),
        ],
      });

      const earlyRes = transitionStatus(
        graph,
        "G_FUTURE",
        "unlocked",
        createTestContext(LATER_NOW, "tl"),
        DEFAULT_TODAY,
      );
      expect(earlyRes.ok).toBe(true);
      if (earlyRes.ok) {
        expect(earlyRes.value.graph.gates.G_FUTURE?.status).toBe("unlocked");
        expect(earlyRes.value.graph.gates.G_FUTURE?.updated_at).toBe(LATER_NOW);
        expect(earlyRes.value.graph.timeline).toEqual([
          {
            id: "tl_1",
            entity_id: "G_FUTURE",
            created_at: LATER_NOW,
            kind: "system",
            event: { type: "gate_unlocked", early_unlock: true },
          },
        ]);
      }

      const dueRes = transitionStatus(
        graph,
        "G_DUE",
        "unlocked",
        createTestContext(LATER_NOW, "tl"),
        DEFAULT_TODAY,
      );
      expect(dueRes.ok).toBe(true);
      if (dueRes.ok) {
        expect(dueRes.value.graph.timeline).toEqual([
          {
            id: "tl_1",
            entity_id: "G_DUE",
            created_at: LATER_NOW,
            kind: "system",
            event: { type: "gate_unlocked", early_unlock: false },
          },
        ]);
      }

      const noDateRes = transitionStatus(
        graph,
        "G_NODATE",
        "unlocked",
        createTestContext(LATER_NOW, "tl"),
        DEFAULT_TODAY,
      );
      expect(noDateRes.ok).toBe(true);
      if (noDateRes.ok) {
        expect(noDateRes.value.graph.timeline).toEqual([
          {
            id: "tl_1",
            entity_id: "G_NODATE",
            created_at: LATER_NOW,
            kind: "system",
            event: { type: "gate_unlocked", early_unlock: false },
          },
        ]);
      }
    });

    it("permits todo <-> in_progress, planned <-> in_progress, -> deferred, and -> canceled while blocked", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G_BLOCKER", { status: "locked" })],
        deliverables: [makeDeliverable("D1", { status: "planned" })],
        tasks: [makeTask("T1", { status: "todo" })],
        edges: {
          depends_on: [
            { from_id: "T1", to_id: "G_BLOCKER" },
            { from_id: "D1", to_id: "G_BLOCKER" },
          ],
        },
      });

      const t1 = transitionStatus(
        graph,
        "T1",
        "in_progress",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(t1.ok).toBe(true);
      if (!t1.ok) return;
      expect(t1.value.graph.tasks.T1?.status).toBe("in_progress");

      const t2 = transitionStatus(
        t1.value.graph,
        "T1",
        "todo",
        createTestContext(LATER_NOW, "a"),
        DEFAULT_TODAY,
      );
      expect(t2.ok).toBe(true);
      if (!t2.ok) return;

      const t3 = transitionStatus(
        t2.value.graph,
        "T1",
        "deferred",
        createTestContext(LATER_NOW, "b"),
        DEFAULT_TODAY,
      );
      expect(t3.ok).toBe(true);
      if (!t3.ok) return;

      const t4 = transitionStatus(
        t3.value.graph,
        "T1",
        "canceled",
        createTestContext(LATER_NOW, "c"),
        DEFAULT_TODAY,
      );
      expect(t4.ok).toBe(true);

      const d1 = transitionStatus(
        graph,
        "D1",
        "in_progress",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(d1.ok).toBe(true);
      if (!d1.ok) return;

      const d2 = transitionStatus(
        d1.value.graph,
        "D1",
        "planned",
        createTestContext(LATER_NOW, "a"),
        DEFAULT_TODAY,
      );
      expect(d2.ok).toBe(true);
      if (!d2.ok) return;

      const d3 = transitionStatus(
        d2.value.graph,
        "D1",
        "deferred",
        createTestContext(LATER_NOW, "b"),
        DEFAULT_TODAY,
      );
      expect(d3.ok).toBe(true);
      if (!d3.ok) return;

      const d4 = transitionStatus(
        d3.value.graph,
        "D1",
        "canceled",
        createTestContext(LATER_NOW, "c"),
        DEFAULT_TODAY,
      );
      expect(d4.ok).toBe(true);
    });
  });

  describe("AC-8: multi-hop atomic ancestor auto-reopening (containment only)", () => {
    it("atomically reopens multi-hop done Task ancestors bottom-up and all done FULFILLS Deliverables across newly unresolved tasks without cascading across DEPENDS_ON", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G_DOWNSTREAM", { status: "unlocked" })],
        deliverables: [
          makeDeliverable("D_Z", { status: "done" }),
          makeDeliverable("D_A", { status: "done" }),
          makeDeliverable("D_CANC", { status: "canceled" }),
          makeDeliverable("D_DOWNSTREAM", { status: "done" }),
        ],
        tasks: [
          makeTask("T_GP", { title: "Grandparent", status: "done" }),
          makeTask("T_P", { title: "Parent", parent_id: "T_GP", status: "done" }),
          makeTask("T_C", { title: "Child", parent_id: "T_P", status: "done" }),
          makeTask("T_DOWNSTREAM", { title: "Downstream", status: "done" }),
        ],
        edges: {
          fulfills: [
            { task_id: "T_C", deliverable_id: "D_Z" },
            { task_id: "T_GP", deliverable_id: "D_A" },
            { task_id: "T_P", deliverable_id: "D_Z" }, // duplicate deliverable across ancestors
            { task_id: "T_P", deliverable_id: "D_CANC" }, // canceled deliverable must NOT reopen
          ],
          depends_on: [
            { from_id: "T_DOWNSTREAM", to_id: "T_C" },
            { from_id: "D_DOWNSTREAM", to_id: "D_A" },
            { from_id: "G_DOWNSTREAM", to_id: "T_GP" },
          ],
        },
      });

      const res = transitionStatus(
        graph,
        "T_C",
        "todo",
        createTestContext(LATER_NOW, "tl"),
        DEFAULT_TODAY,
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const { graph: next, auto_reopened_ids } = res.value;
      expect(auto_reopened_ids).toEqual(["T_P", "T_GP", "D_A", "D_Z"]);

      expect(next.tasks.T_C?.status).toBe("todo");
      expect(next.tasks.T_C?.updated_at).toBe(LATER_NOW);
      expect(next.tasks.T_P?.status).toBe("in_progress");
      expect(next.tasks.T_P?.updated_at).toBe(LATER_NOW);
      expect(next.tasks.T_GP?.status).toBe("in_progress");
      expect(next.tasks.T_GP?.updated_at).toBe(LATER_NOW);
      expect(next.deliverables.D_A?.status).toBe("in_progress");
      expect(next.deliverables.D_A?.updated_at).toBe(LATER_NOW);
      expect(next.deliverables.D_Z?.status).toBe("in_progress");
      expect(next.deliverables.D_Z?.updated_at).toBe(LATER_NOW);

      // Canceled deliverable and downstream DEPENDS_ON dependents remain resolved
      expect(next.deliverables.D_CANC?.status).toBe("canceled");
      expect(next.deliverables.D_CANC?.updated_at).toBe(DEFAULT_NOW);
      expect(next.tasks.T_DOWNSTREAM?.status).toBe("done");
      expect(next.deliverables.D_DOWNSTREAM?.status).toBe("done");
      expect(next.gates.G_DOWNSTREAM?.status).toBe("unlocked");

      // Exact timeline entries: primary status_changed + auto_reopened ONLY for each reopened ancestor
      expect(next.timeline).toEqual([
        {
          id: "tl_1",
          entity_id: "T_C",
          created_at: LATER_NOW,
          kind: "system",
          event: { type: "status_changed", from_status: "done", to_status: "todo" },
        },
        {
          id: "tl_2",
          entity_id: "T_P",
          created_at: LATER_NOW,
          kind: "system",
          event: {
            type: "auto_reopened",
            triggered_by_id: "T_C",
            triggered_by_title: "Child",
            from_status: "done",
            to_status: "in_progress",
          },
        },
        {
          id: "tl_3",
          entity_id: "T_GP",
          created_at: LATER_NOW,
          kind: "system",
          event: {
            type: "auto_reopened",
            triggered_by_id: "T_C",
            triggered_by_title: "Child",
            from_status: "done",
            to_status: "in_progress",
          },
        },
        {
          id: "tl_4",
          entity_id: "D_A",
          created_at: LATER_NOW,
          kind: "system",
          event: {
            type: "auto_reopened",
            triggered_by_id: "T_C",
            triggered_by_title: "Child",
            from_status: "done",
            to_status: "in_progress",
          },
        },
        {
          id: "tl_5",
          entity_id: "D_Z",
          created_at: LATER_NOW,
          kind: "system",
          event: {
            type: "auto_reopened",
            triggered_by_id: "T_C",
            triggered_by_title: "Child",
            from_status: "done",
            to_status: "in_progress",
          },
        },
      ]);
    });

    it("stops ancestor walk immediately on canceled or non-done parent Tasks", () => {
      const graph = buildTestGraph({
        deliverables: [makeDeliverable("D_GP", { status: "done" })],
        tasks: [
          makeTask("T_GP", { status: "done" }),
          makeTask("T_P_CANC", { parent_id: "T_GP", status: "canceled" }),
          makeTask("T_C", { parent_id: "T_P_CANC", status: "done" }),
        ],
        edges: {
          fulfills: [{ task_id: "T_GP", deliverable_id: "D_GP" }],
        },
      });

      const res = transitionStatus(
        graph,
        "T_C",
        "in_progress",
        createTestContext(LATER_NOW, "tl"),
        DEFAULT_TODAY,
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.auto_reopened_ids).toEqual([]);
      expect(res.value.graph.tasks.T_P_CANC?.status).toBe("canceled");
      expect(res.value.graph.tasks.T_GP?.status).toBe("done");
      expect(res.value.graph.deliverables.D_GP?.status).toBe("done");
    });

    it("reopens unlocked parent and grandparent Gates bottom-up when locking a sub-Gate, stopping at locked ancestors", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_ROOT_LOCKED", { status: "locked" }),
          makeGate("G_GP", { parent_id: "G_ROOT_LOCKED", status: "unlocked" }),
          makeGate("G_P", { parent_id: "G_GP", status: "unlocked" }),
          makeGate("G_SUB", { title: "Sub Gate", parent_id: "G_P", status: "unlocked" }),
          makeGate("G_DOWNSTREAM", { status: "unlocked" }),
        ],
        edges: {
          depends_on: [{ from_id: "G_DOWNSTREAM", to_id: "G_SUB" }],
        },
      });

      const res = transitionStatus(
        graph,
        "G_SUB",
        "locked",
        createTestContext(LATER_NOW, "tl"),
        DEFAULT_TODAY,
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.auto_reopened_ids).toEqual(["G_P", "G_GP"]);
      expect(res.value.graph.gates.G_SUB?.status).toBe("locked");
      expect(res.value.graph.gates.G_P?.status).toBe("locked");
      expect(res.value.graph.gates.G_GP?.status).toBe("locked");
      expect(res.value.graph.gates.G_DOWNSTREAM?.status).toBe("unlocked");
      expect(res.value.open_advances_task_ids).toEqual([]);

      expect(res.value.graph.timeline).toEqual([
        {
          id: "tl_1",
          entity_id: "G_SUB",
          created_at: LATER_NOW,
          kind: "system",
          event: { type: "status_changed", from_status: "unlocked", to_status: "locked" },
        },
        {
          id: "tl_2",
          entity_id: "G_P",
          created_at: LATER_NOW,
          kind: "system",
          event: {
            type: "auto_reopened",
            triggered_by_id: "G_SUB",
            triggered_by_title: "Sub Gate",
            from_status: "unlocked",
            to_status: "locked",
          },
        },
        {
          id: "tl_3",
          entity_id: "G_GP",
          created_at: LATER_NOW,
          kind: "system",
          event: {
            type: "auto_reopened",
            triggered_by_id: "G_SUB",
            triggered_by_title: "Sub Gate",
            from_status: "unlocked",
            to_status: "locked",
          },
        },
      ]);
    });

    it("triggers auto-reopening when transitioning from canceled back to unresolved, but NOT on resolved -> resolved (done <-> canceled)", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_P", { status: "done" }),
          makeTask("T_C", { parent_id: "T_P", status: "canceled" }),
        ],
      });

      const toTodo = transitionStatus(
        graph,
        "T_C",
        "todo",
        createTestContext(LATER_NOW, "tl"),
        DEFAULT_TODAY,
      );
      expect(toTodo.ok).toBe(true);
      if (toTodo.ok) {
        expect(toTodo.value.auto_reopened_ids).toEqual(["T_P"]);
        expect(toTodo.value.graph.tasks.T_P?.status).toBe("in_progress");
      }

      const toDone = transitionStatus(
        graph,
        "T_C",
        "done",
        createTestContext(LATER_NOW, "tl"),
        DEFAULT_TODAY,
      );
      expect(toDone.ok).toBe(true);
      if (toDone.ok) {
        expect(toDone.value.auto_reopened_ids).toEqual([]);
        expect(toDone.value.graph.tasks.T_P?.status).toBe("done");
      }
    });
  });

  describe("AC-14: cancellation side effects and stale review cleanup", () => {
    it("creates CancellationReviews and prerequisite_canceled timeline entries strictly on unresolved direct DEPENDS_ON dependents in deterministic ID order", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_OPEN_DEP", { status: "locked" }),
          makeGate("G_UNLOCKED_DEP", { status: "unlocked" }),
        ],
        deliverables: [
          makeDeliverable("D_OPEN_DEP", { status: "planned" }),
          makeDeliverable("D_DONE_DEP", { status: "done" }),
        ],
        tasks: [
          makeTask("T_PREREQ", { title: "Prerequisite Task", status: "todo" }),
          makeTask("T_OPEN_DEP", { status: "deferred" }),
          makeTask("T_TRANSITIVE", { status: "todo" }),
          makeTask("T_CANC_DEP", { status: "canceled" }),
        ],
        edges: {
          depends_on: [
            { from_id: "T_OPEN_DEP", to_id: "T_PREREQ" },
            { from_id: "D_OPEN_DEP", to_id: "T_PREREQ" },
            { from_id: "G_OPEN_DEP", to_id: "T_PREREQ" },
            { from_id: "G_UNLOCKED_DEP", to_id: "T_PREREQ" },
            { from_id: "D_DONE_DEP", to_id: "T_PREREQ" },
            { from_id: "T_CANC_DEP", to_id: "T_PREREQ" },
            { from_id: "T_TRANSITIVE", to_id: "D_OPEN_DEP" },
          ],
        },
      });

      const res = transitionStatus(
        graph,
        "T_PREREQ",
        "canceled",
        createTestContext(LATER_NOW, "id"),
        DEFAULT_TODAY,
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const { cancellation_reviews, timeline } = res.value.graph;
      expect(cancellation_reviews.map((r) => r.dependent_id)).toEqual([
        "D_OPEN_DEP",
        "G_OPEN_DEP",
        "T_OPEN_DEP",
      ]);
      for (const review of cancellation_reviews) {
        expect(review.canceled_prerequisite_id).toBe("T_PREREQ");
        expect(review.canceled_at).toBe(LATER_NOW);
        expect(review.dismissed_at).toBeNull();
      }

      const prereqEvents = timeline.filter(
        (entry) => entry.kind === "system" && entry.event.type === "prerequisite_canceled",
      );
      expect(prereqEvents.map((e) => e.entity_id)).toEqual([
        "D_OPEN_DEP",
        "G_OPEN_DEP",
        "T_OPEN_DEP",
      ]);
      for (const entry of prereqEvents) {
        if (entry.kind === "system" && entry.event.type === "prerequisite_canceled") {
          expect(entry.event.prerequisite_id).toBe("T_PREREQ");
          expect(entry.event.prerequisite_title).toBe("Prerequisite Task");
        }
      }
    });

    it("removes all cancellation_reviews for entityId when leaving canceled to any status (including direct canceled -> done)", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_PREREQ", { status: "canceled" }),
          makeTask("T_OTHER", { status: "canceled" }),
          makeTask("T_DEP", { status: "todo" }),
        ],
        cancellation_reviews: [
          {
            id: "rev_active",
            dependent_id: "T_DEP",
            canceled_prerequisite_id: "T_PREREQ",
            canceled_at: DEFAULT_NOW,
            dismissed_at: null,
          },
          {
            id: "rev_dismissed",
            dependent_id: "T_DEP",
            canceled_prerequisite_id: "T_PREREQ",
            canceled_at: DEFAULT_NOW,
            dismissed_at: DEFAULT_NOW,
          },
          {
            id: "rev_other",
            dependent_id: "T_DEP",
            canceled_prerequisite_id: "T_OTHER",
            canceled_at: DEFAULT_NOW,
            dismissed_at: null,
          },
        ],
      });

      const directToDone = transitionStatus(
        graph,
        "T_PREREQ",
        "done",
        createTestContext(LATER_NOW, "tl"),
        DEFAULT_TODAY,
      );
      expect(directToDone.ok).toBe(true);
      if (directToDone.ok) {
        expect(directToDone.value.graph.cancellation_reviews.map((r) => r.id)).toEqual([
          "rev_other",
        ]);
      }

      const backToTodo = transitionStatus(
        graph,
        "T_PREREQ",
        "todo",
        createTestContext(LATER_NOW, "tl"),
        DEFAULT_TODAY,
      );
      expect(backToTodo.ok).toBe(true);
      if (backToTodo.ok) {
        expect(backToTodo.value.graph.cancellation_reviews.map((r) => r.id)).toEqual(["rev_other"]);
      }
    });
  });

  describe("ID allocation and atomicity", () => {
    it("fails atomically with MISSING_ID_GENERATOR when ctx.nextId is omitted on a non-noop transition", () => {
      const graph = buildTestGraph({ tasks: [makeTask("T1", { status: "todo" })] });
      const res = transitionStatus(graph, "T1", "done", { now: LATER_NOW }, DEFAULT_TODAY);

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("MISSING_ID_GENERATOR");
      }
    });

    it("fails atomically with INVALID_ENTITY_ID or DUPLICATE_ENTITY_ID when a subsequent ID allocation fails", () => {
      const graph = buildTestGraph({
        tasks: [makeTask("T_PREREQ", { status: "todo" }), makeTask("T_DEP", { status: "todo" })],
        edges: { depends_on: [{ from_id: "T_DEP", to_id: "T_PREREQ" }] },
      });

      let count = 0;
      const badSecondIdCtx: MutationContext = {
        now: LATER_NOW,
        nextId: () => {
          count += 1;
          return count === 1 ? "tl_ok" : "   ";
        },
      };
      const badRes = transitionStatus(graph, "T_PREREQ", "canceled", badSecondIdCtx, DEFAULT_TODAY);
      expect(badRes.ok).toBe(false);
      if (!badRes.ok) {
        expect(badRes.error.code).toBe("INVALID_ENTITY_ID");
      }

      // Duplicate ID generated within the same multi-entry transition
      const dupCtx: MutationContext = {
        now: LATER_NOW,
        nextId: () => "same_id",
      };
      const dupRes = transitionStatus(graph, "T_PREREQ", "canceled", dupCtx, DEFAULT_TODAY);
      expect(dupRes.ok).toBe(false);
      if (!dupRes.ok) {
        expect(dupRes.error.code).toBe("DUPLICATE_ENTITY_ID");
      }
    });
  });

  describe("AC-7 & AC-14: follow-up promotion signals", () => {
    it("computes promoted_ready_ids only for newly ready nodes, respecting Deliverable delivery-task rule", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_PARENT", { status: "locked" }),
          makeGate("G_SUB", { parent_id: "G_PARENT", status: "locked" }),
        ],
        deliverables: [
          makeDeliverable("D_READY", { status: "planned" }),
          makeDeliverable("D_PREP_ONLY", { status: "planned" }),
        ],
        tasks: [
          makeTask("T_DELIVERY", { execution_type: "vendor", status: "in_progress" }),
          makeTask("T_PREP", { execution_type: "outreach", status: "in_progress" }),
          makeTask("T_ALREADY_READY_PARENT", { status: "in_progress" }),
          makeTask("T_ALREADY_DONE_CHILD", { parent_id: "T_ALREADY_READY_PARENT", status: "done" }),
        ],
        edges: {
          fulfills: [
            { task_id: "T_DELIVERY", deliverable_id: "D_READY" },
            { task_id: "T_PREP", deliverable_id: "D_PREP_ONLY" },
          ],
        },
      });

      const delRes = transitionStatus(
        graph,
        "T_DELIVERY",
        "done",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(delRes.ok).toBe(true);
      if (delRes.ok) {
        expect(delRes.value.promoted_ready_ids).toEqual(["D_READY"]);
      }

      const prepRes = transitionStatus(
        graph,
        "T_PREP",
        "done",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(prepRes.ok).toBe(true);
      if (prepRes.ok) {
        // Prep-only deliverable has 0 done delivery tasks, so NOT ready_to_complete
        expect(prepRes.value.promoted_ready_ids).toEqual([]);
      }

      const gateRes = transitionStatus(
        graph,
        "G_SUB",
        "unlocked",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(gateRes.ok).toBe(true);
      if (gateRes.ok) {
        expect(gateRes.value.promoted_ready_ids).toEqual(["G_PARENT"]);
      }
    });

    it("computes returned_to_leaf_parent_ids when canceling the final unresolved child with 0 done siblings", () => {
      const graphAllCanceled = buildTestGraph({
        tasks: [
          makeTask("T_PARENT", { status: "todo" }),
          makeTask("T_CHILD_1", { parent_id: "T_PARENT", status: "canceled" }),
          makeTask("T_CHILD_2", { parent_id: "T_PARENT", status: "todo" }),
        ],
      });

      const res1 = transitionStatus(
        graphAllCanceled,
        "T_CHILD_2",
        "canceled",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(res1.ok).toBe(true);
      if (res1.ok) {
        expect(res1.value.returned_to_leaf_parent_ids).toEqual(["T_PARENT"]);
        expect(res1.value.promoted_ready_ids).toEqual([]);
      }

      // With a done sibling, parent becomes ready_to_complete instead of returning to leaf
      const graphWithDoneSibling = buildTestGraph({
        tasks: [
          makeTask("T_PARENT", { status: "in_progress" }),
          makeTask("T_CHILD_1", { parent_id: "T_PARENT", status: "done" }),
          makeTask("T_CHILD_2", { parent_id: "T_PARENT", status: "todo" }),
        ],
      });

      const res2 = transitionStatus(
        graphWithDoneSibling,
        "T_CHILD_2",
        "canceled",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(res2.ok).toBe(true);
      if (res2.ok) {
        expect(res2.value.returned_to_leaf_parent_ids).toEqual([]);
        expect(res2.value.promoted_ready_ids).toEqual(["T_PARENT"]);
      }
    });

    it("computes passive_gates_without_advances_ids for direct and indirect loss of ADVANCES delegation", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_PARENT", { status: "locked" }),
          makeGate("G_SUB", { parent_id: "G_PARENT", status: "locked" }),
          makeGate("G_STILL_DELEGATED", { status: "locked" }),
        ],
        deliverables: [makeDeliverable("D_WRAP", { status: "planned" })],
        tasks: [makeTask("T_ADV_1", { status: "todo" }), makeTask("T_ADV_2", { status: "todo" })],
        edges: {
          fulfills: [{ task_id: "T_ADV_1", deliverable_id: "D_WRAP" }],
          advances: [
            { task_id: "T_ADV_1", gate_id: "G_PARENT" },
            { task_id: "T_ADV_1", gate_id: "G_STILL_DELEGATED" },
            { task_id: "T_ADV_2", gate_id: "G_STILL_DELEGATED" },
          ],
        },
      });

      // Deferring D_WRAP indirectly defers T_ADV_1, causing G_SUB (leaf sub-gate delegated via G_PARENT) to fall into passive_watch
      const indirectRes = transitionStatus(
        graph,
        "D_WRAP",
        "deferred",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(indirectRes.ok).toBe(true);
      if (indirectRes.ok) {
        expect(indirectRes.value.passive_gates_without_advances_ids).toEqual(["G_SUB"]);
      }

      // Direct completion of sole ADVANCES task on a standalone Gate
      const simpleGraph = buildTestGraph({
        gates: [makeGate("G_SOLO", { status: "locked" })],
        tasks: [makeTask("T_ADV", { status: "in_progress" })],
        edges: { advances: [{ task_id: "T_ADV", gate_id: "G_SOLO" }] },
      });
      const directRes = transitionStatus(
        simpleGraph,
        "T_ADV",
        "done",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(directRes.ok).toBe(true);
      if (directRes.ok) {
        expect(directRes.value.passive_gates_without_advances_ids).toEqual(["G_SOLO"]);
      }
    });

    it("computes open_advances_task_ids ONLY on Gate locked -> unlocked, filtering out tasks with other still-locked Gates and sorting active before deferred then title then id", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_TARGET", { status: "locked" }),
          makeGate("G_OTHER_LOCKED", { status: "locked" }),
          makeGate("G_OTHER_UNLOCKED", { status: "unlocked" }),
        ],
        deliverables: [makeDeliverable("D_DEFERRED", { status: "deferred" })],
        tasks: [
          makeTask("T_ACTIVE_B", { title: "Beta Follow-Up", status: "todo" }),
          makeTask("T_ACTIVE_A2", { title: "Alpha Follow-Up", status: "todo" }),
          makeTask("T_ACTIVE_A1", { title: "Alpha Follow-Up", status: "in_progress" }),
          makeTask("T_DEF_DIRECT", { title: "AAA Deferred Direct", status: "deferred" }),
          makeTask("T_DEF_INDIRECT", { title: "AAB Deferred Indirect", status: "todo" }),
          makeTask("T_STILL_LOCKED", { title: "Still Pushing Other", status: "todo" }),
          makeTask("T_DONE", { title: "Already Done", status: "done" }),
        ],
        edges: {
          fulfills: [{ task_id: "T_DEF_INDIRECT", deliverable_id: "D_DEFERRED" }],
          advances: [
            { task_id: "T_ACTIVE_B", gate_id: "G_TARGET" },
            { task_id: "T_ACTIVE_B", gate_id: "G_OTHER_UNLOCKED" }, // already unlocked -> still included
            { task_id: "T_ACTIVE_A2", gate_id: "G_TARGET" },
            { task_id: "T_ACTIVE_A1", gate_id: "G_TARGET" },
            { task_id: "T_DEF_DIRECT", gate_id: "G_TARGET" },
            { task_id: "T_DEF_INDIRECT", gate_id: "G_TARGET" },
            { task_id: "T_STILL_LOCKED", gate_id: "G_TARGET" },
            { task_id: "T_STILL_LOCKED", gate_id: "G_OTHER_LOCKED" }, // still locked -> excluded
            { task_id: "T_DONE", gate_id: "G_TARGET" }, // resolved -> excluded
          ],
        },
      });

      const res = transitionStatus(
        graph,
        "G_TARGET",
        "unlocked",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.value.open_advances_task_ids).toEqual([
          "T_ACTIVE_A1",
          "T_ACTIVE_A2",
          "T_ACTIVE_B",
          "T_DEF_DIRECT",
          "T_DEF_INDIRECT",
        ]);
      }
    });

    it("handles Deliverable -> done, Deliverable reopening, Deliverable -> canceled, and early Gate unlock rejection when guarded", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_FUTURE_BLOCKED", { status: "locked", unlock_date: "2026-06-01" }),
          makeGate("G_BLOCKER", { status: "locked" }),
        ],
        deliverables: [
          makeDeliverable("D_LEAF", { title: "Standalone Del", status: "in_progress" }),
          makeDeliverable("D_DONE", { status: "done" }),
        ],
        tasks: [makeTask("T_DEP_ON_DEL", { status: "todo" })],
        edges: {
          depends_on: [
            { from_id: "G_FUTURE_BLOCKED", to_id: "G_BLOCKER" },
            { from_id: "T_DEP_ON_DEL", to_id: "D_LEAF" },
          ],
        },
      });

      // Early gate unlock is still rejected when DEPENDS_ON blocker is open
      const blockedEarly = transitionStatus(
        graph,
        "G_FUTURE_BLOCKED",
        "unlocked",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(blockedEarly.ok).toBe(false);
      if (!blockedEarly.ok) {
        expect(blockedEarly.error.code).toBe("BLOCKED_BY_DEPENDENCY");
      }

      // Deliverable -> done with 0 fulfills tasks and 0 blockers succeeds
      const doneDel = transitionStatus(
        graph,
        "D_LEAF",
        "done",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(doneDel.ok).toBe(true);
      if (doneDel.ok) {
        expect(doneDel.value.graph.deliverables.D_LEAF?.status).toBe("done");
        expect(doneDel.value.open_advances_task_ids).toEqual([]);
      }

      // Reopening a done Deliverable succeeds with empty auto_reopened_ids
      const reopenDel = transitionStatus(
        graph,
        "D_DONE",
        "in_progress",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(reopenDel.ok).toBe(true);
      if (reopenDel.ok) {
        expect(reopenDel.value.auto_reopened_ids).toEqual([]);
        expect(reopenDel.value.graph.deliverables.D_DONE?.status).toBe("in_progress");
      }

      // Canceling a Deliverable creates cancellation review on unresolved direct dependent
      const cancDel = transitionStatus(
        graph,
        "D_LEAF",
        "canceled",
        createTestContext(LATER_NOW, "id"),
        DEFAULT_TODAY,
      );
      expect(cancDel.ok).toBe(true);
      if (cancDel.ok) {
        expect(cancDel.value.graph.cancellation_reviews).toHaveLength(1);
        expect(cancDel.value.graph.cancellation_reviews[0]?.dependent_id).toBe("T_DEP_ON_DEL");
        expect(cancDel.value.graph.cancellation_reviews[0]?.canceled_prerequisite_id).toBe(
          "D_LEAF",
        );
      }
    });

    it("fails atomically when auto-reopen timeline allocation fails or review ID collides with existing review", () => {
      const reopenGraph = buildTestGraph({
        tasks: [
          makeTask("T_P", { status: "done" }),
          makeTask("T_C", { parent_id: "T_P", status: "done" }),
        ],
      });
      let seq = 0;
      const failSecondTl: MutationContext = {
        now: LATER_NOW,
        nextId: () => {
          seq += 1;
          return seq === 1 ? "tl_primary" : "";
        },
      };
      const reopenErr = transitionStatus(reopenGraph, "T_C", "todo", failSecondTl, DEFAULT_TODAY);
      expect(reopenErr.ok).toBe(false);
      if (!reopenErr.ok) {
        expect(reopenErr.error.code).toBe("INVALID_ENTITY_ID");
      }

      const existingRevGraph = buildTestGraph({
        tasks: [makeTask("T_PREREQ", { status: "todo" }), makeTask("T_DEP", { status: "todo" })],
        edges: { depends_on: [{ from_id: "T_DEP", to_id: "T_PREREQ" }] },
        cancellation_reviews: [
          {
            id: "rev_existing",
            dependent_id: "T_DEP",
            canceled_prerequisite_id: "OTHER",
            canceled_at: DEFAULT_NOW,
            dismissed_at: null,
          },
        ],
      });
      let revSeq = 0;
      const collideRevCtx: MutationContext = {
        now: LATER_NOW,
        nextId: () => {
          revSeq += 1;
          return revSeq === 1 ? "tl_1" : "rev_existing";
        },
      };
      const revErr = transitionStatus(
        existingRevGraph,
        "T_PREREQ",
        "canceled",
        collideRevCtx,
        DEFAULT_TODAY,
      );
      expect(revErr.ok).toBe(false);
      if (!revErr.ok) {
        expect(revErr.error.code).toBe("DUPLICATE_ENTITY_ID");
      }
    });

    it("does not emit returned_to_leaf_parent_ids on done -> canceled or when unresolved siblings remain, and emits passive_gates_without_advances_ids on canceled/deferred ADVANCES tasks", () => {
      const doneToCancGraph = buildTestGraph({
        tasks: [
          makeTask("T_P", { status: "in_progress" }),
          makeTask("T_C", { parent_id: "T_P", status: "done" }),
        ],
      });
      const res1 = transitionStatus(
        doneToCancGraph,
        "T_C",
        "canceled",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(res1.ok).toBe(true);
      if (res1.ok) {
        expect(res1.value.returned_to_leaf_parent_ids).toEqual([]);
      }

      const passiveGraph = buildTestGraph({
        gates: [makeGate("G_SOLO", { status: "locked" })],
        tasks: [makeTask("T_ADV", { status: "todo" })],
        edges: { advances: [{ task_id: "T_ADV", gate_id: "G_SOLO" }] },
      });
      const deferRes = transitionStatus(
        passiveGraph,
        "T_ADV",
        "deferred",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(deferRes.ok).toBe(true);
      if (deferRes.ok) {
        expect(deferRes.value.passive_gates_without_advances_ids).toEqual(["G_SOLO"]);
      }

      const cancelRes = transitionStatus(
        passiveGraph,
        "T_ADV",
        "canceled",
        createTestContext(LATER_NOW),
        DEFAULT_TODAY,
      );
      expect(cancelRes.ok).toBe(true);
      if (cancelRes.ok) {
        expect(cancelRes.value.passive_gates_without_advances_ids).toEqual(["G_SOLO"]);
      }
    });
  });

  describe("prototype-key safety", () => {
    it("handles prototype property names as entity IDs safely without pollution", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("constructor", { title: "Parent Proto", status: "done" }),
          makeTask("toString", { title: "Child Proto", parent_id: "constructor", status: "done" }),
        ],
      });

      const res = transitionStatus(
        graph,
        "toString",
        "todo",
        createTestContext(LATER_NOW, "tl"),
        DEFAULT_TODAY,
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.value.auto_reopened_ids).toEqual(["constructor"]);
        expect(Object.hasOwn(res.value.graph.tasks, "constructor")).toBe(true);
        expect(getOwnRecordValue(res.value.graph.tasks, "constructor")?.status).toBe("in_progress");
      }
    });
  });

  describe("AC-2: recurring task lifecycle transitions", () => {
    const monthlyRule = {
      mode: "after_completion" as const,
      interval: 1,
      unit: "month" as const,
    };

    it("rejects transitioning a recurring task to done with INVALID_STATUS_TRANSITION", () => {
      const graph = buildTestGraph({
        tasks: [makeTask("T_REC", { status: "todo", recurrence: monthlyRule })],
      });

      const res = transitionStatus(
        graph,
        "T_REC",
        "done",
        createTestContext(LATER_NOW, "tl"),
        DEFAULT_TODAY,
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_STATUS_TRANSITION");
        expect(res.error.entity_id).toBe("T_REC");
      }
    });

    it("allows pause/resume/retire/reopen and never fabricates or mutates scheduled_date on unblock or resume", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_PREREQ", { status: "todo" }),
          makeTask("T_DATELESS_REC", {
            status: "todo",
            scheduled_date: null,
            recurrence: monthlyRule,
          }),
          makeTask("T_PAUSED_REC", {
            status: "deferred",
            scheduled_date: null,
            recurrence: monthlyRule,
          }),
        ],
        edges: {
          depends_on: [{ from_id: "T_DATELESS_REC", to_id: "T_PREREQ" }],
        },
      });

      // Unblocking a dateless recurring task via prerequisite completion never fabricates scheduled_date
      const unblocked = transitionStatus(
        graph,
        "T_PREREQ",
        "done",
        createTestContext(LATER_NOW, "tl1"),
        DEFAULT_TODAY,
      );
      expect(unblocked.ok).toBe(true);
      if (!unblocked.ok) return;
      expect(unblocked.value.graph.tasks.T_DATELESS_REC?.scheduled_date).toBeNull();

      // Resuming a paused dateless recurring task never fabricates scheduled_date
      const resumed = transitionStatus(
        unblocked.value.graph,
        "T_PAUSED_REC",
        "todo",
        createTestContext(LATER_NOW, "tl2"),
        DEFAULT_TODAY,
      );
      expect(resumed.ok).toBe(true);
      if (!resumed.ok) return;
      expect(resumed.value.graph.tasks.T_PAUSED_REC?.status).toBe("todo");
      expect(resumed.value.graph.tasks.T_PAUSED_REC?.scheduled_date).toBeNull();

      // Retiring and reopening recurring task succeed cleanly
      const retired = transitionStatus(
        resumed.value.graph,
        "T_PAUSED_REC",
        "canceled",
        createTestContext(LATER_NOW, "tl3"),
        DEFAULT_TODAY,
      );
      expect(retired.ok).toBe(true);
      if (!retired.ok) return;
      expect(retired.value.graph.tasks.T_PAUSED_REC?.status).toBe("canceled");
    });
  });
});

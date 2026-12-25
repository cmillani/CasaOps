import { describe, expect, it, vi } from "vitest";
import {
  buildTestGraph,
  createTestContext,
  DEFAULT_NOW,
  makeBundle,
  makeContact,
  makeDeliverable,
  makeGate,
  makeSpace,
  makeTask,
} from "../../test/domainFixtures";
import { previewBulkWireGateToBundle } from "../simulators/bulkWire";
import type { MutationContext } from "../types";
import { bulkWireGateToBundle } from "./bulkWire";

describe("bulkWireGateToBundle", () => {
  describe("context and endpoint validation", () => {
    it("rejects malformed ctx.now with INVALID_TIMESTAMP", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        bundles: [makeBundle("B1")],
      });
      const res = bulkWireGateToBundle(graph, "G1", "B1", [], createTestContext("not-a-timestamp"));
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_TIMESTAMP");
      }
    });

    it("rejects missing or non-Gate gateId and missing or non-Bundle bundleId", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        bundles: [makeBundle("B1")],
        spaces: [makeSpace("S1")],
      });
      const ctx = createTestContext();

      const missingGate = bulkWireGateToBundle(graph, "toString", "B1", [], ctx);
      expect(missingGate.ok).toBe(false);
      if (!missingGate.ok) {
        expect(missingGate.error.code).toBe("ENTITY_NOT_FOUND");
      }

      const badGate = bulkWireGateToBundle(graph, "S1", "B1", [], ctx);
      expect(badGate.ok).toBe(false);
      if (!badGate.ok) {
        expect(badGate.error.code).toBe("INVALID_EDGE_ENDPOINT");
      }

      const missingBundle = bulkWireGateToBundle(graph, "G1", "constructor", [], ctx);
      expect(missingBundle.ok).toBe(false);
      if (!missingBundle.ok) {
        expect(missingBundle.error.code).toBe("ENTITY_NOT_FOUND");
      }

      const badBundle = bulkWireGateToBundle(graph, "G1", "S1", [], ctx);
      expect(badBundle.ok).toBe(false);
      if (!badBundle.ok) {
        expect(badBundle.error.code).toBe("INVALID_EDGE_ENDPOINT");
      }
    });
  });

  describe("selectedEntityIds validation", () => {
    it("rejects unknown IDs with ENTITY_NOT_FOUND and non-Deliverable/Task IDs with INVALID_EDGE_ENDPOINT", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1"), makeGate("G2")],
        bundles: [makeBundle("B1")],
        contacts: [makeContact("C1")],
      });
      const ctx = createTestContext();

      const missing = bulkWireGateToBundle(graph, "G1", "B1", ["UNKNOWN"], ctx);
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.error.code).toBe("ENTITY_NOT_FOUND");
        expect(missing.error.entity_id).toBe("UNKNOWN");
      }

      const gateTarget = bulkWireGateToBundle(graph, "G1", "B1", ["G2"], ctx);
      expect(gateTarget.ok).toBe(false);
      if (!gateTarget.ok) {
        expect(gateTarget.error.code).toBe("INVALID_EDGE_ENDPOINT");
        expect(gateTarget.error.entity_id).toBe("G2");
      }

      const contactTarget = bulkWireGateToBundle(graph, "G1", "B1", ["C1"], ctx);
      expect(contactTarget.ok).toBe(false);
      if (!contactTarget.ok) {
        expect(contactTarget.error.code).toBe("INVALID_EDGE_ENDPOINT");
        expect(contactTarget.error.entity_id).toBe("C1");
      }
    });

    it("rejects out-of-bundle Deliverables and unrelated Tasks with INVALID_FIELD", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        bundles: [makeBundle("B1"), makeBundle("B2")],
        deliverables: [makeDeliverable("D_OTHER")],
        tasks: [makeTask("T_UNRELATED"), makeTask("T_FULFILLS_OTHER")],
        edges: {
          in_bundle: [{ entity_id: "D_OTHER", bundle_id: "B2" }],
          fulfills: [{ task_id: "T_FULFILLS_OTHER", deliverable_id: "D_OTHER" }],
        },
      });
      const ctx = createTestContext();

      const delivErr = bulkWireGateToBundle(graph, "G1", "B1", ["D_OTHER"], ctx);
      expect(delivErr.ok).toBe(false);
      if (!delivErr.ok) {
        expect(delivErr.error.code).toBe("INVALID_FIELD");
        expect(delivErr.error.entity_id).toBe("D_OTHER");
      }

      const taskErr = bulkWireGateToBundle(graph, "G1", "B1", ["T_UNRELATED"], ctx);
      expect(taskErr.ok).toBe(false);
      if (!taskErr.ok) {
        expect(taskErr.error.code).toBe("INVALID_FIELD");
        expect(taskErr.error.entity_id).toBe("T_UNRELATED");
      }

      const otherBundleFulfillsErr = bulkWireGateToBundle(
        graph,
        "G1",
        "B1",
        ["T_FULFILLS_OTHER"],
        ctx,
      );
      expect(otherBundleFulfillsErr.ok).toBe(false);
      if (!otherBundleFulfillsErr.ok) {
        expect(otherBundleFulfillsErr.error.code).toBe("INVALID_FIELD");
        expect(otherBundleFulfillsErr.error.entity_id).toBe("T_FULFILLS_OTHER");
      }
    });

    it("rejects resolved (done | canceled) Deliverables and Tasks with INVALID_FIELD, even if already linked", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        bundles: [makeBundle("B1")],
        deliverables: [
          makeDeliverable("D_OPEN", { status: "planned" }),
          makeDeliverable("D_DONE", { status: "done" }),
          makeDeliverable("D_CANCELED", { status: "canceled" }),
        ],
        tasks: [
          makeTask("T_DONE_LINKED", { status: "done" }),
          makeTask("T_CANCELED_DIRECT", { status: "canceled" }),
          makeTask("T_DONE_FULFILLS", { status: "done" }),
        ],
        edges: {
          in_bundle: [
            { entity_id: "D_OPEN", bundle_id: "B1" },
            { entity_id: "D_DONE", bundle_id: "B1" },
            { entity_id: "D_CANCELED", bundle_id: "B1" },
            { entity_id: "T_DONE_LINKED", bundle_id: "B1" },
            { entity_id: "T_CANCELED_DIRECT", bundle_id: "B1" },
          ],
          depends_on: [{ from_id: "T_DONE_LINKED", to_id: "G1" }],
          fulfills: [{ task_id: "T_DONE_FULFILLS", deliverable_id: "D_OPEN" }],
        },
      });
      const ctx = createTestContext();

      for (const badId of [
        "D_DONE",
        "D_CANCELED",
        "T_DONE_LINKED",
        "T_CANCELED_DIRECT",
        "T_DONE_FULFILLS",
      ]) {
        const res = bulkWireGateToBundle(graph, "G1", "B1", [badId], ctx);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_FIELD");
          expect(res.error.entity_id).toBe(badId);
        }
      }
    });
  });

  describe("wiring, deduplication, idempotency, and timeline emission", () => {
    it("wires direct bundle items and non-bundled unresolved FULFILLS tasks, deduplicates, skips already linked, and logs bulk_wired_gate", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1", { title: "Permit Approval" })],
        bundles: [makeBundle("B1", { title: "Glazier Quote" })],
        deliverables: [
          makeDeliverable("D1", { status: "planned" }),
          makeDeliverable("D_ALREADY", { status: "in_progress" }),
        ],
        tasks: [
          makeTask("T_DIRECT", { status: "todo", execution_type: "vendor" }),
          makeTask("T_NON_BUNDLED_FULFILLS", { status: "todo", execution_type: "diy" }),
        ],
        edges: {
          in_bundle: [
            { entity_id: "D1", bundle_id: "B1" },
            { entity_id: "D_ALREADY", bundle_id: "B1" },
            { entity_id: "T_DIRECT", bundle_id: "B1" },
          ],
          depends_on: [{ from_id: "D_ALREADY", to_id: "G1" }],
          fulfills: [{ task_id: "T_NON_BUNDLED_FULFILLS", deliverable_id: "D1" }],
        },
      });
      const snapshotBefore = structuredClone(graph);
      const ctx = createTestContext(DEFAULT_NOW, "tl");

      const res = bulkWireGateToBundle(
        graph,
        "G1",
        "B1",
        ["D1", "D_ALREADY", "T_DIRECT", "D1", "T_NON_BUNDLED_FULFILLS", "D_ALREADY"],
        ctx,
      );

      expect(graph).toEqual(snapshotBefore);
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.wired_ids).toEqual(["D1", "T_DIRECT", "T_NON_BUNDLED_FULFILLS"]);
      expect(res.value.already_linked_ids).toEqual(["D_ALREADY"]);
      expect(res.value.graph.edges.depends_on).toEqual([
        { from_id: "D_ALREADY", to_id: "G1" },
        { from_id: "D1", to_id: "G1" },
        { from_id: "T_DIRECT", to_id: "G1" },
        { from_id: "T_NON_BUNDLED_FULFILLS", to_id: "G1" },
      ]);
      expect(res.value.graph.timeline).toEqual([
        {
          id: "tl_1",
          entity_id: "B1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: {
            type: "bulk_wired_gate",
            gate_id: "G1",
            gate_title: "Permit Approval",
            bundle_id: "B1",
            bundle_title: "Glazier Quote",
          },
        },
      ]);
    });

    it("returns ok with no timeline entry and no nextId call when selectedEntityIds is empty or all already linked", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        bundles: [makeBundle("B1")],
        deliverables: [makeDeliverable("D1")],
        edges: {
          in_bundle: [{ entity_id: "D1", bundle_id: "B1" }],
          depends_on: [{ from_id: "D1", to_id: "G1" }],
        },
      });

      const nextIdSpy = vi.fn(() => "tl_should_not_be_called");
      const ctxWithSpy: MutationContext = { now: DEFAULT_NOW, nextId: nextIdSpy };
      const ctxWithoutNextId: MutationContext = { now: DEFAULT_NOW };

      const emptyRes = bulkWireGateToBundle(graph, "G1", "B1", [], ctxWithoutNextId);
      expect(emptyRes.ok).toBe(true);
      if (emptyRes.ok) {
        expect(emptyRes.value.wired_ids).toEqual([]);
        expect(emptyRes.value.already_linked_ids).toEqual([]);
        expect(emptyRes.value.graph).toBe(graph);
        expect(emptyRes.value.graph.timeline).toHaveLength(0);
      }

      const alreadyLinkedRes = bulkWireGateToBundle(graph, "G1", "B1", ["D1", "D1"], ctxWithSpy);
      expect(alreadyLinkedRes.ok).toBe(true);
      if (alreadyLinkedRes.ok) {
        expect(alreadyLinkedRes.value.wired_ids).toEqual([]);
        expect(alreadyLinkedRes.value.already_linked_ids).toEqual(["D1"]);
        expect(alreadyLinkedRes.value.graph).toBe(graph);
        expect(alreadyLinkedRes.value.graph.timeline).toHaveLength(0);
      }
      expect(nextIdSpy).not.toHaveBeenCalled();
    });
  });

  describe("atomic G_PREC_CYCLE rejection and ID generator guards", () => {
    it("rejects entire batch atomically with G_PREC_CYCLE and zero mutation when any target creates a cycle", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        bundles: [makeBundle("B1")],
        deliverables: [makeDeliverable("D_OK")],
        tasks: [makeTask("T_CYCLE")],
        edges: {
          in_bundle: [
            { entity_id: "D_OK", bundle_id: "B1" },
            { entity_id: "T_CYCLE", bundle_id: "B1" },
          ],
          depends_on: [{ from_id: "G1", to_id: "T_CYCLE" }],
        },
      });
      const snapshotBefore = structuredClone(graph);
      const nextIdSpy = vi.fn(() => "tl_1");

      const res = bulkWireGateToBundle(graph, "G1", "B1", ["D_OK", "T_CYCLE"], {
        now: DEFAULT_NOW,
        nextId: nextIdSpy,
      });

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("G_PREC_CYCLE");
        expect(res.error.cycle).toBeDefined();
        expect(res.error.cycle?.steps.length).toBeGreaterThan(0);
      }
      expect(graph).toEqual(snapshotBefore);
      expect(nextIdSpy).not.toHaveBeenCalled();
    });

    it("rejects indirect FULFILLS + ADVANCES cycle atomically", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        bundles: [makeBundle("B1")],
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T_ADV")],
        edges: {
          in_bundle: [{ entity_id: "D1", bundle_id: "B1" }],
          fulfills: [{ task_id: "T_ADV", deliverable_id: "D1" }],
          advances: [{ task_id: "T_ADV", gate_id: "G1" }],
        },
      });

      const res = bulkWireGateToBundle(graph, "G1", "B1", ["D1"], createTestContext());
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("G_PREC_CYCLE");
        expect(res.error.cycle).toBeDefined();
      }
    });

    it("returns MISSING_ID_GENERATOR or DUPLICATE_ENTITY_ID when timeline ID generation fails", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        bundles: [makeBundle("B1")],
        deliverables: [makeDeliverable("D1")],
        edges: {
          in_bundle: [{ entity_id: "D1", bundle_id: "B1" }],
        },
        timeline: [
          {
            id: "tl_existing",
            entity_id: "B1",
            created_at: DEFAULT_NOW,
            kind: "note",
            text: "Initial note",
          },
        ],
      });

      const missingGen = bulkWireGateToBundle(graph, "G1", "B1", ["D1"], { now: DEFAULT_NOW });
      expect(missingGen.ok).toBe(false);
      if (!missingGen.ok) {
        expect(missingGen.error.code).toBe("MISSING_ID_GENERATOR");
      }

      const dupId = bulkWireGateToBundle(graph, "G1", "B1", ["D1"], {
        now: DEFAULT_NOW,
        nextId: () => "tl_existing",
      });
      expect(dupId.ok).toBe(false);
      if (!dupId.ok) {
        expect(dupId.error.code).toBe("DUPLICATE_ENTITY_ID");
        expect(dupId.error.entity_id).toBe("tl_existing");
      }
    });
  });

  describe("preview-to-workflow integration", () => {
    it("wires all preview pre_checked entities so a subsequent preview marks them already_linked", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        bundles: [makeBundle("B1")],
        deliverables: [makeDeliverable("D1")],
        tasks: [
          makeTask("T_INSTALL", { execution_type: "vendor" }),
          makeTask("T_STANDALONE", { execution_type: "diy" }),
          makeTask("T_OUTREACH", { execution_type: "outreach" }),
        ],
        edges: {
          in_bundle: [
            { entity_id: "D1", bundle_id: "B1" },
            { entity_id: "T_INSTALL", bundle_id: "B1" },
            { entity_id: "T_STANDALONE", bundle_id: "B1" },
            { entity_id: "T_OUTREACH", bundle_id: "B1" },
          ],
          fulfills: [{ task_id: "T_INSTALL", deliverable_id: "D1" }],
        },
      });

      const previewBefore = previewBulkWireGateToBundle(graph, "G1", "B1");
      expect(previewBefore.ok).toBe(true);
      if (!previewBefore.ok) return;

      const selectedIds = previewBefore.value.pre_checked.map((item) => item.entity_id);
      expect(selectedIds).toEqual(["D1", "T_STANDALONE"]);

      const wired = bulkWireGateToBundle(graph, "G1", "B1", selectedIds, createTestContext());
      expect(wired.ok).toBe(true);
      if (!wired.ok) return;

      const previewAfter = previewBulkWireGateToBundle(wired.value.graph, "G1", "B1");
      expect(previewAfter.ok).toBe(true);
      if (!previewAfter.ok) return;

      expect(previewAfter.value.pre_checked).toEqual([]);
      expect(previewAfter.value.already_linked_ids).toEqual(["D1", "T_STANDALONE"]);
      expect(previewAfter.value.inherits_via_deliverable).toEqual([
        {
          task_id: "T_INSTALL",
          via_deliverable_ids: ["D1"],
          is_direct_bundle_member: true,
        },
      ]);
      expect(previewAfter.value.unchecked_early_work_ids).toEqual(["T_OUTREACH"]);
    });
  });
});

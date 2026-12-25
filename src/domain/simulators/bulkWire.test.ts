import { describe, expect, it } from "vitest";
import {
  buildTestGraph,
  makeBundle,
  makeDeliverable,
  makeGate,
  makeSpace,
  makeTask,
} from "../../test/domainFixtures";
import { previewBulkWireGateToBundle } from "./bulkWire";

describe("previewBulkWireGateToBundle", () => {
  describe("input validation", () => {
    it("rejects missing gateId with ENTITY_NOT_FOUND (including prototype keys)", () => {
      const graph = buildTestGraph({
        bundles: [makeBundle("B1")],
      });

      const missing = previewBulkWireGateToBundle(graph, "G_MISSING", "B1");
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.error.code).toBe("ENTITY_NOT_FOUND");
        expect(missing.error.entity_id).toBe("G_MISSING");
      }

      const proto = previewBulkWireGateToBundle(graph, "toString", "B1");
      expect(proto.ok).toBe(false);
      if (!proto.ok) {
        expect(proto.error.code).toBe("ENTITY_NOT_FOUND");
        expect(proto.error.entity_id).toBe("toString");
      }
    });

    it("rejects non-Gate gateId with INVALID_EDGE_ENDPOINT", () => {
      const graph = buildTestGraph({
        tasks: [makeTask("T1")],
        bundles: [makeBundle("B1")],
      });

      const res = previewBulkWireGateToBundle(graph, "T1", "B1");
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_EDGE_ENDPOINT");
        expect(res.error.entity_id).toBe("T1");
      }
    });

    it("rejects missing bundleId with ENTITY_NOT_FOUND (including prototype keys)", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
      });

      const missing = previewBulkWireGateToBundle(graph, "G1", "B_MISSING");
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.error.code).toBe("ENTITY_NOT_FOUND");
        expect(missing.error.entity_id).toBe("B_MISSING");
      }

      const proto = previewBulkWireGateToBundle(graph, "G1", "constructor");
      expect(proto.ok).toBe(false);
      if (!proto.ok) {
        expect(proto.error.code).toBe("ENTITY_NOT_FOUND");
        expect(proto.error.entity_id).toBe("constructor");
      }
    });

    it("rejects non-Bundle bundleId with INVALID_EDGE_ENDPOINT", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        spaces: [makeSpace("S1")],
      });

      const res = previewBulkWireGateToBundle(graph, "G1", "S1");
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_EDGE_ENDPOINT");
        expect(res.error.entity_id).toBe("S1");
      }
    });
  });

  describe("empty bundle and unlocked gate", () => {
    it("returns empty buckets and zeroed summary for an empty bundle", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1", { status: "unlocked" })],
        bundles: [makeBundle("B1")],
      });

      const res = previewBulkWireGateToBundle(graph, "G1", "B1");
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.value).toEqual({
          gate_id: "G1",
          bundle_id: "B1",
          pre_checked: [],
          unchecked_early_work_ids: [],
          inherits_via_deliverable: [],
          already_linked_ids: [],
          would_create_cycle: [],
          resolved_skipped_ids: [],
          summary: {
            pre_checked_count: 0,
            unchecked_early_work_count: 0,
            inherits_via_deliverable_count: 0,
            already_linked_count: 0,
            would_create_cycle_count: 0,
            resolved_skipped_count: 0,
          },
        });
      }
    });
  });

  describe("Stage A: direct Bundle Deliverables", () => {
    it("classifies resolved, already_linked, would_create_cycle, and pre_checked deliverables", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        bundles: [makeBundle("B1")],
        deliverables: [
          makeDeliverable("D_DONE", { status: "done" }),
          makeDeliverable("D_CANCELED", { status: "canceled" }),
          makeDeliverable("D_LINKED", { status: "planned" }),
          makeDeliverable("D_CYCLE_DIRECT", { status: "in_progress" }),
          makeDeliverable("D_CYCLE_INHERITED", { status: "planned" }),
          makeDeliverable("D_READY", { status: "planned" }),
          makeDeliverable("D_DEFERRED", { status: "deferred" }),
          makeDeliverable("D_OTHER_BUNDLE", { status: "planned" }),
        ],
        tasks: [
          // Unresolved task fulfilling D_CYCLE_INHERITED that advances G1 -> cycle if D_CYCLE_INHERITED depends on G1
          makeTask("T_ADVANCER", { status: "todo", execution_type: "outreach" }),
        ],
        edges: {
          in_bundle: [
            { entity_id: "D_READY", bundle_id: "B1" },
            { entity_id: "D_DEFERRED", bundle_id: "B1" },
            { entity_id: "D_DONE", bundle_id: "B1" },
            { entity_id: "D_CANCELED", bundle_id: "B1" },
            { entity_id: "D_LINKED", bundle_id: "B1" },
            { entity_id: "D_CYCLE_DIRECT", bundle_id: "B1" },
            { entity_id: "D_CYCLE_INHERITED", bundle_id: "B1" },
          ],
          depends_on: [
            { from_id: "D_LINKED", to_id: "G1" },
            { from_id: "G1", to_id: "D_CYCLE_DIRECT" },
          ],
          fulfills: [{ task_id: "T_ADVANCER", deliverable_id: "D_CYCLE_INHERITED" }],
          advances: [{ task_id: "T_ADVANCER", gate_id: "G1" }],
        },
      });

      const res = previewBulkWireGateToBundle(graph, "G1", "B1");
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.resolved_skipped_ids).toEqual(["D_CANCELED", "D_DONE"]);
      expect(res.value.already_linked_ids).toEqual(["D_LINKED"]);
      expect(res.value.pre_checked).toEqual([
        { entity_id: "D_DEFERRED", entity_type: "deliverable", is_tbd: false },
        { entity_id: "D_READY", entity_type: "deliverable", is_tbd: false },
      ]);
      expect(res.value.would_create_cycle.map((item) => item.entity_id)).toEqual([
        "D_CYCLE_DIRECT",
        "D_CYCLE_INHERITED",
      ]);
      for (const cycleItem of res.value.would_create_cycle) {
        expect(cycleItem.entity_type).toBe("deliverable");
        expect(cycleItem.cycle.steps.length).toBeGreaterThan(0);
      }
      // T_ADVANCER fulfills D_CYCLE_INHERITED which is NOT in gated_bundle_deliverables, so not inherited
      expect(res.value.inherits_via_deliverable).toEqual([]);
      expect(res.value.summary).toEqual({
        pre_checked_count: 2,
        unchecked_early_work_count: 0,
        inherits_via_deliverable_count: 0,
        already_linked_count: 1,
        would_create_cycle_count: 2,
        resolved_skipped_count: 2,
      });
    });
  });

  describe("Stage B: direct Bundle Tasks and non-bundled FULFILLS Tasks", () => {
    it("enforces exact 6-step precedence for direct bundle tasks, including Step 4 before Step 5", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        bundles: [makeBundle("B1")],
        deliverables: [
          makeDeliverable("D_PRE", { status: "planned" }),
          makeDeliverable("D_LINKED", { status: "in_progress" }),
          makeDeliverable("D_DONE", { status: "done" }),
          makeDeliverable("D_OUTSIDE", { status: "planned" }),
        ],
        tasks: [
          makeTask("T_DONE", { status: "done", execution_type: "diy" }),
          makeTask("T_CANCELED", { status: "canceled", execution_type: "outreach" }),
          makeTask("T_ALREADY_LINKED_OUTREACH", { status: "todo", execution_type: "outreach" }),
          makeTask("T_CYCLE_OUTREACH", { status: "todo", execution_type: "outreach" }),
          // Step 4 MUST win over Step 5 for outreach/discovery fulfilling a gated deliverable
          makeTask("T_OUTREACH_FULFILLS_GATED", { status: "todo", execution_type: "outreach" }),
          makeTask("T_DISCOVERY_FULFILLS_GATED", { status: "todo", execution_type: "discovery" }),
          // Bundled installation task fulfilling gated deliverable -> inherits (no duplicate wire)
          makeTask("T_VENDOR_FULFILLS_BOTH", { status: "todo", execution_type: "vendor" }),
          // Direct bundle outreach/discovery NOT fulfilling any gated deliverable -> unchecked_early_work
          makeTask("T_EARLY_OUTREACH", { status: "todo", execution_type: "outreach" }),
          makeTask("T_EARLY_DISCOVERY", { status: "todo", execution_type: "discovery" }),
          // Fulfills only non-gated deliverables -> falls through to Step 5/6
          makeTask("T_FULFILLS_OUTSIDE_ONLY", { status: "todo", execution_type: "outreach" }),
          // Step 6: remaining execution types + null (is_tbd: true)
          makeTask("T_DIY", { status: "todo", execution_type: "diy" }),
          makeTask("T_PURCHASE", { status: "todo", execution_type: "purchase" }),
          makeTask("T_VENDOR", { status: "todo", execution_type: "vendor" }),
          makeTask("T_COORD", { status: "todo", execution_type: "coordination" }),
          makeTask("T_TBD", { status: "todo", execution_type: null }),
        ],
        edges: {
          in_bundle: [
            { entity_id: "D_PRE", bundle_id: "B1" },
            { entity_id: "D_LINKED", bundle_id: "B1" },
            { entity_id: "D_DONE", bundle_id: "B1" },
            { entity_id: "T_DONE", bundle_id: "B1" },
            { entity_id: "T_CANCELED", bundle_id: "B1" },
            { entity_id: "T_ALREADY_LINKED_OUTREACH", bundle_id: "B1" },
            { entity_id: "T_CYCLE_OUTREACH", bundle_id: "B1" },
            { entity_id: "T_OUTREACH_FULFILLS_GATED", bundle_id: "B1" },
            { entity_id: "T_DISCOVERY_FULFILLS_GATED", bundle_id: "B1" },
            { entity_id: "T_VENDOR_FULFILLS_BOTH", bundle_id: "B1" },
            { entity_id: "T_EARLY_OUTREACH", bundle_id: "B1" },
            { entity_id: "T_EARLY_DISCOVERY", bundle_id: "B1" },
            { entity_id: "T_FULFILLS_OUTSIDE_ONLY", bundle_id: "B1" },
            { entity_id: "T_DIY", bundle_id: "B1" },
            { entity_id: "T_PURCHASE", bundle_id: "B1" },
            { entity_id: "T_VENDOR", bundle_id: "B1" },
            { entity_id: "T_COORD", bundle_id: "B1" },
            { entity_id: "T_TBD", bundle_id: "B1" },
          ],
          depends_on: [
            { from_id: "D_LINKED", to_id: "G1" },
            { from_id: "T_ALREADY_LINKED_OUTREACH", to_id: "G1" },
            // Even if T_DONE is already linked, Step 1 (resolved) wins over Step 2
            { from_id: "T_DONE", to_id: "G1" },
          ],
          advances: [{ task_id: "T_CYCLE_OUTREACH", gate_id: "G1" }],
          fulfills: [
            { task_id: "T_ALREADY_LINKED_OUTREACH", deliverable_id: "D_PRE" },
            { task_id: "T_OUTREACH_FULFILLS_GATED", deliverable_id: "D_PRE" },
            { task_id: "T_DISCOVERY_FULFILLS_GATED", deliverable_id: "D_LINKED" },
            { task_id: "T_VENDOR_FULFILLS_BOTH", deliverable_id: "D_PRE" },
            { task_id: "T_VENDOR_FULFILLS_BOTH", deliverable_id: "D_LINKED" },
            { task_id: "T_VENDOR_FULFILLS_BOTH", deliverable_id: "D_OUTSIDE" },
            { task_id: "T_FULFILLS_OUTSIDE_ONLY", deliverable_id: "D_OUTSIDE" },
          ],
        },
      });

      const res = previewBulkWireGateToBundle(graph, "G1", "B1");
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.resolved_skipped_ids).toEqual(["D_DONE", "T_CANCELED", "T_DONE"]);
      expect(res.value.already_linked_ids).toEqual(["D_LINKED", "T_ALREADY_LINKED_OUTREACH"]);
      expect(res.value.would_create_cycle).toHaveLength(1);
      expect(res.value.would_create_cycle[0]).toMatchObject({
        entity_id: "T_CYCLE_OUTREACH",
        entity_type: "task",
      });
      expect(res.value.inherits_via_deliverable).toEqual([
        {
          task_id: "T_DISCOVERY_FULFILLS_GATED",
          via_deliverable_ids: ["D_LINKED"],
          is_direct_bundle_member: true,
        },
        {
          task_id: "T_OUTREACH_FULFILLS_GATED",
          via_deliverable_ids: ["D_PRE"],
          is_direct_bundle_member: true,
        },
        {
          task_id: "T_VENDOR_FULFILLS_BOTH",
          via_deliverable_ids: ["D_LINKED", "D_PRE"],
          is_direct_bundle_member: true,
        },
      ]);
      expect(res.value.unchecked_early_work_ids).toEqual([
        "T_EARLY_DISCOVERY",
        "T_EARLY_OUTREACH",
        "T_FULFILLS_OUTSIDE_ONLY",
      ]);
      expect(res.value.pre_checked).toEqual([
        { entity_id: "D_PRE", entity_type: "deliverable", is_tbd: false },
        { entity_id: "T_COORD", entity_type: "task", is_tbd: false },
        { entity_id: "T_DIY", entity_type: "task", is_tbd: false },
        { entity_id: "T_PURCHASE", entity_type: "task", is_tbd: false },
        { entity_id: "T_TBD", entity_type: "task", is_tbd: true },
        { entity_id: "T_VENDOR", entity_type: "task", is_tbd: false },
      ]);
    });

    it("handles non-bundled unresolved FULFILLS tasks and ignores non-bundled resolved ones", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        bundles: [makeBundle("B1")],
        deliverables: [
          makeDeliverable("D2", { status: "planned" }),
          makeDeliverable("D1", { status: "planned" }),
          makeDeliverable("D_CANCELED", { status: "canceled" }),
        ],
        tasks: [
          makeTask("T_NON_BUNDLED_INHERIT", { status: "todo", execution_type: "outreach" }),
          makeTask("T_NON_BUNDLED_LINKED", { status: "in_progress", execution_type: "vendor" }),
          makeTask("T_NON_BUNDLED_DONE", { status: "done", execution_type: "diy" }),
          makeTask("T_NON_BUNDLED_CANCELED_DELIV", { status: "todo", execution_type: "diy" }),
        ],
        edges: {
          in_bundle: [
            { entity_id: "D2", bundle_id: "B1" },
            { entity_id: "D1", bundle_id: "B1" },
            { entity_id: "D_CANCELED", bundle_id: "B1" },
          ],
          depends_on: [
            { from_id: "D1", to_id: "G1" },
            { from_id: "T_NON_BUNDLED_LINKED", to_id: "G1" },
          ],
          fulfills: [
            // Deliberately unsorted edge order to verify deterministic via_deliverable_ids sorting
            { task_id: "T_NON_BUNDLED_INHERIT", deliverable_id: "D2" },
            { task_id: "T_NON_BUNDLED_INHERIT", deliverable_id: "D1" },
            { task_id: "T_NON_BUNDLED_LINKED", deliverable_id: "D2" },
            { task_id: "T_NON_BUNDLED_DONE", deliverable_id: "D2" },
            { task_id: "T_NON_BUNDLED_CANCELED_DELIV", deliverable_id: "D_CANCELED" },
          ],
        },
      });

      const res = previewBulkWireGateToBundle(graph, "G1", "B1");
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.pre_checked).toEqual([
        { entity_id: "D2", entity_type: "deliverable", is_tbd: false },
      ]);
      expect(res.value.already_linked_ids).toEqual(["D1", "T_NON_BUNDLED_LINKED"]);
      expect(res.value.inherits_via_deliverable).toEqual([
        {
          task_id: "T_NON_BUNDLED_INHERIT",
          via_deliverable_ids: ["D1", "D2"],
          is_direct_bundle_member: false,
        },
      ]);
      // Non-bundled resolved task T_NON_BUNDLED_DONE is NOT in resolved_skipped_ids
      expect(res.value.resolved_skipped_ids).toEqual(["D_CANCELED"]);
      expect(res.value.unchecked_early_work_ids).toEqual([]);
      expect(res.value.would_create_cycle).toEqual([]);
    });

    it("guarantees strict mutual exclusivity across all 6 buckets, exact summary counts, and zero mutation", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        bundles: [makeBundle("B1")],
        deliverables: [
          makeDeliverable("D_PRE", { status: "planned" }),
          makeDeliverable("D_LINKED", { status: "planned" }),
          makeDeliverable("D_DONE", { status: "done" }),
          makeDeliverable("D_CYCLE", { status: "planned" }),
        ],
        tasks: [
          makeTask("T_DIRECT_PRE", { status: "todo", execution_type: "vendor" }),
          makeTask("T_DIRECT_EARLY", { status: "todo", execution_type: "discovery" }),
          makeTask("T_DIRECT_INHERIT", { status: "todo", execution_type: "outreach" }),
          makeTask("T_DIRECT_LINKED", { status: "todo", execution_type: "diy" }),
          makeTask("T_DIRECT_CYCLE", { status: "todo", execution_type: "diy" }),
          makeTask("T_DIRECT_DONE", { status: "done", execution_type: "diy" }),
          makeTask("T_EXT_INHERIT", { status: "todo", execution_type: "purchase" }),
          makeTask("T_EXT_LINKED", { status: "todo", execution_type: "diy" }),
        ],
        edges: {
          in_bundle: [
            { entity_id: "D_PRE", bundle_id: "B1" },
            { entity_id: "D_LINKED", bundle_id: "B1" },
            { entity_id: "D_DONE", bundle_id: "B1" },
            { entity_id: "D_CYCLE", bundle_id: "B1" },
            { entity_id: "T_DIRECT_PRE", bundle_id: "B1" },
            { entity_id: "T_DIRECT_EARLY", bundle_id: "B1" },
            { entity_id: "T_DIRECT_INHERIT", bundle_id: "B1" },
            { entity_id: "T_DIRECT_LINKED", bundle_id: "B1" },
            { entity_id: "T_DIRECT_CYCLE", bundle_id: "B1" },
            { entity_id: "T_DIRECT_DONE", bundle_id: "B1" },
          ],
          depends_on: [
            { from_id: "D_LINKED", to_id: "G1" },
            { from_id: "G1", to_id: "D_CYCLE" },
            { from_id: "T_DIRECT_LINKED", to_id: "G1" },
            { from_id: "G1", to_id: "T_DIRECT_CYCLE" },
            { from_id: "T_EXT_LINKED", to_id: "G1" },
          ],
          fulfills: [
            { task_id: "T_DIRECT_INHERIT", deliverable_id: "D_PRE" },
            { task_id: "T_EXT_INHERIT", deliverable_id: "D_LINKED" },
            { task_id: "T_EXT_LINKED", deliverable_id: "D_PRE" },
          ],
        },
      });

      const snapshotBefore = structuredClone(graph);
      const res = previewBulkWireGateToBundle(graph, "G1", "B1");
      expect(res.ok).toBe(true);
      expect(graph).toEqual(snapshotBefore);
      if (!res.ok) return;

      const p = res.value;
      const allIds = [
        ...p.pre_checked.map((x) => x.entity_id),
        ...p.unchecked_early_work_ids,
        ...p.inherits_via_deliverable.map((x) => x.task_id),
        ...p.already_linked_ids,
        ...p.would_create_cycle.map((x) => x.entity_id),
        ...p.resolved_skipped_ids,
      ];

      expect(new Set(allIds).size).toBe(allIds.length);
      expect(allIds.length).toBe(12);
      expect(p.summary).toEqual({
        pre_checked_count: p.pre_checked.length,
        unchecked_early_work_count: p.unchecked_early_work_ids.length,
        inherits_via_deliverable_count: p.inherits_via_deliverable.length,
        already_linked_count: p.already_linked_ids.length,
        would_create_cycle_count: p.would_create_cycle.length,
        resolved_skipped_count: p.resolved_skipped_ids.length,
      });
    });

    it("ignores other bundles and produces identical output regardless of input edge order", () => {
      const inBundleEdges = [
        { entity_id: "D_B", bundle_id: "B1" },
        { entity_id: "D_A", bundle_id: "B1" },
        { entity_id: "T_Z", bundle_id: "B1" },
        { entity_id: "T_A", bundle_id: "B1" },
        { entity_id: "D_OTHER", bundle_id: "B2" },
        { entity_id: "T_OTHER", bundle_id: "B2" },
      ];
      const fulfillsEdges = [
        { task_id: "T_EXT", deliverable_id: "D_B" },
        { task_id: "T_EXT", deliverable_id: "D_A" },
      ];

      const makeGraph = (reverse: boolean) =>
        buildTestGraph({
          gates: [makeGate("G1")],
          bundles: [makeBundle("B1"), makeBundle("B2")],
          deliverables: [
            makeDeliverable("D_A"),
            makeDeliverable("D_B"),
            makeDeliverable("D_OTHER"),
          ],
          tasks: [
            makeTask("T_A", { execution_type: "diy" }),
            makeTask("T_Z", { execution_type: "outreach" }),
            makeTask("T_EXT", { execution_type: "vendor" }),
            makeTask("T_OTHER", { execution_type: "diy" }),
          ],
          edges: {
            in_bundle: reverse ? [...inBundleEdges].reverse() : inBundleEdges,
            fulfills: reverse ? [...fulfillsEdges].reverse() : fulfillsEdges,
          },
        });

      const forward = previewBulkWireGateToBundle(makeGraph(false), "G1", "B1");
      const reversed = previewBulkWireGateToBundle(makeGraph(true), "G1", "B1");
      expect(forward.ok).toBe(true);
      expect(reversed.ok).toBe(true);
      if (forward.ok && reversed.ok) {
        expect(forward.value).toEqual(reversed.value);
        expect(forward.value.pre_checked.map((x) => x.entity_id)).toEqual(["D_A", "D_B", "T_A"]);
        expect(forward.value.inherits_via_deliverable).toEqual([
          {
            task_id: "T_EXT",
            via_deliverable_ids: ["D_A", "D_B"],
            is_direct_bundle_member: false,
          },
        ]);
      }
    });
  });
});

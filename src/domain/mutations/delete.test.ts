import { describe, expect, it } from "vitest";
import {
  buildTestGraph,
  createSyntheticDomainModelGraph,
  createTestContext,
  DEFAULT_NOW,
  makeBundle,
  makeContact,
  makeDeliverable,
  makeFixture,
  makeFloorPlan,
  makeGate,
  makeRegion,
  makeSpace,
  makeTask,
} from "../../test/domainFixtures";
import type {
  CasaOpsGraph,
  DeleteChildrenPolicy,
  DeleteEntityOptions,
  DeleteFixturesPolicy,
  EntityId,
} from "../types";
import { deleteEntity, simulateDeleteImpact } from "./delete";

const LATER_NOW = "2026-04-20T15:30:00Z";

function countAllEdges(graph: CasaOpsGraph): number {
  return (
    graph.edges.depends_on.length +
    graph.edges.fulfills.length +
    graph.edges.advances.length +
    graph.edges.in_space.length +
    graph.edges.in_bundle.length +
    graph.edges.has_contact.length +
    graph.edges.targets.length
  );
}

function expectImpactMatchesDeleteDelta(
  before: CasaOpsGraph,
  entityId: EntityId,
  options?: DeleteEntityOptions,
): CasaOpsGraph {
  const beforeSnapshot = structuredClone(before);
  const impactResult = simulateDeleteImpact(before, entityId, options);
  expect(impactResult.ok).toBe(true);
  if (!impactResult.ok) {
    throw new Error(impactResult.error.message);
  }
  expect(before).toEqual(beforeSnapshot);
  expect(impactResult.value.allowed).toBe(true);
  expect(impactResult.value.blocked_reason).toBeNull();

  const ctx = createTestContext(LATER_NOW);
  const deleteResult = deleteEntity(before, entityId, ctx, options);
  expect(deleteResult.ok).toBe(true);
  if (!deleteResult.ok) {
    throw new Error(deleteResult.error.message);
  }
  expect(before).toEqual(beforeSnapshot);

  const after = deleteResult.value.graph;
  expect(deleteResult.value.deleted_ids).toEqual(impactResult.value.deleted_ids);
  expect(countAllEdges(before) - countAllEdges(after)).toBe(impactResult.value.removed_edge_count);
  expect(before.timeline.length - after.timeline.length).toBe(
    impactResult.value.removed_timeline_count,
  );
  expect(before.reference_specs.length - after.reference_specs.length).toBe(
    impactResult.value.removed_spec_count,
  );
  expect(before.cancellation_reviews.length - after.cancellation_reviews.length).toBe(
    impactResult.value.removed_cancellation_review_count,
  );

  return after;
}

describe("simulateDeleteImpact and deleteEntity", () => {
  describe("input validation", () => {
    it("returns ENTITY_NOT_FOUND when deleting or simulating a missing entity", () => {
      const graph = buildTestGraph({ tasks: [makeTask("T1")] });

      const simResult = simulateDeleteImpact(graph, "MISSING");
      expect(simResult.ok).toBe(false);
      if (!simResult.ok) {
        expect(simResult.error.code).toBe("ENTITY_NOT_FOUND");
        expect(simResult.error.entity_id).toBe("MISSING");
      }

      const delResult = deleteEntity(graph, "MISSING", createTestContext(LATER_NOW));
      expect(delResult.ok).toBe(false);
      if (!delResult.ok) {
        expect(delResult.error.code).toBe("ENTITY_NOT_FOUND");
        expect(delResult.error.entity_id).toBe("MISSING");
      }
    });

    it("returns INVALID_FIELD when children_policy is unrecognized", () => {
      const graph = buildTestGraph({ tasks: [makeTask("T1")] });
      const badPolicy = "orphan" as unknown as DeleteChildrenPolicy;

      const simResult = simulateDeleteImpact(graph, "T1", { children_policy: badPolicy });
      expect(simResult.ok).toBe(false);
      if (!simResult.ok) {
        expect(simResult.error.code).toBe("INVALID_FIELD");
        expect(simResult.error.entity_id).toBe("T1");
      }

      const delResult = deleteEntity(graph, "T1", createTestContext(LATER_NOW), {
        children_policy: badPolicy,
      });
      expect(delResult.ok).toBe(false);
      if (!delResult.ok) {
        expect(delResult.error.code).toBe("INVALID_FIELD");
        expect(delResult.error.entity_id).toBe("T1");
      }
    });

    it("returns INVALID_TIMESTAMP when ctx.now is invalid on deleteEntity", () => {
      const graph = buildTestGraph({ tasks: [makeTask("T1")] });

      const malformed = deleteEntity(graph, "T1", createTestContext("not-a-timestamp"));
      expect(malformed.ok).toBe(false);
      if (!malformed.ok) {
        expect(malformed.error.code).toBe("INVALID_TIMESTAMP");
      }

      const nonLeap = deleteEntity(graph, "T1", createTestContext("2026-02-29T12:00:00Z"));
      expect(nonLeap.ok).toBe(false);
      if (!nonLeap.ok) {
        expect(nonLeap.error.code).toBe("INVALID_TIMESTAMP");
      }
    });
  });

  describe("leaf deletion across all 6 entity types", () => {
    it("deletes a leaf Space and removes its incident edges, timeline, and reference specs", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1"), makeSpace("S2")],
        deliverables: [makeDeliverable("D1")],
        edges: {
          in_space: [
            { entity_id: "D1", space_id: "S1" },
            { entity_id: "D1", space_id: "S2" },
          ],
        },
        timeline: [
          { id: "TL1", entity_id: "S1", created_at: DEFAULT_NOW, kind: "note", text: "Room note" },
          { id: "TL2", entity_id: "S2", created_at: DEFAULT_NOW, kind: "note", text: "Keep" },
        ],
        reference_specs: [
          {
            id: "RS1",
            entity_id: "S1",
            kind: "note",
            label: "Dimensions",
            value: "3m x 4m",
            created_at: DEFAULT_NOW,
            updated_at: DEFAULT_NOW,
          },
          {
            id: "RS2",
            entity_id: "S2",
            kind: "note",
            label: "Flooring",
            value: "Tile",
            created_at: DEFAULT_NOW,
            updated_at: DEFAULT_NOW,
          },
        ],
      });

      const after = expectImpactMatchesDeleteDelta(graph, "S1");
      expect(after.spaces.S1).toBeUndefined();
      expect(after.spaces.S2).toBeDefined();
      expect(after.edges.in_space).toEqual([{ entity_id: "D1", space_id: "S2" }]);
      expect(after.timeline.map((t) => t.id)).toEqual(["TL2"]);
      expect(after.reference_specs.map((r) => r.id)).toEqual(["RS2"]);
    });

    it("deletes a leaf Gate and cleans up depends_on, advances, in_space, has_contact, timeline, specs, and cancellation_reviews", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        contacts: [makeContact("C1")],
        gates: [makeGate("G1"), makeGate("G2")],
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T1"), makeTask("T_CANCEL", { status: "canceled" })],
        edges: {
          depends_on: [
            { from_id: "D1", to_id: "G1" },
            { from_id: "G1", to_id: "G2" },
            { from_id: "D1", to_id: "G2" },
          ],
          advances: [{ task_id: "T1", gate_id: "G1" }],
          in_space: [{ entity_id: "G1", space_id: "S1" }],
          has_contact: [{ entity_id: "G1", contact_id: "C1", role: null }],
        },
        timeline: [
          {
            id: "TL1",
            entity_id: "G1",
            created_at: DEFAULT_NOW,
            kind: "note",
            text: "Permit submitted",
          },
        ],
        reference_specs: [
          {
            id: "RS1",
            entity_id: "G1",
            kind: "link",
            label: "Portal",
            value: "https://example.com/permit",
            created_at: DEFAULT_NOW,
            updated_at: DEFAULT_NOW,
          },
        ],
        cancellation_reviews: [
          {
            id: "CR1",
            dependent_id: "G1",
            canceled_prerequisite_id: "T_CANCEL",
            canceled_at: DEFAULT_NOW,
            dismissed_at: null,
          },
        ],
      });

      const sim = simulateDeleteImpact(graph, "G1");
      expect(sim.ok).toBe(true);
      if (sim.ok) {
        expect(sim.value.affected_dependent_ids).toEqual(["D1"]);
        expect(sim.value.removed_edge_count).toBe(5);
        expect(sim.value.removed_timeline_count).toBe(1);
        expect(sim.value.removed_spec_count).toBe(1);
        expect(sim.value.removed_cancellation_review_count).toBe(1);
      }

      const after = expectImpactMatchesDeleteDelta(graph, "G1");
      expect(after.gates.G1).toBeUndefined();
      expect(after.gates.G2).toBeDefined();
      expect(after.edges.depends_on).toEqual([{ from_id: "D1", to_id: "G2" }]);
      expect(after.edges.advances).toEqual([]);
      expect(after.edges.in_space).toEqual([]);
      expect(after.edges.has_contact).toEqual([]);
      expect(after.timeline).toEqual([]);
      expect(after.reference_specs).toEqual([]);
      expect(after.cancellation_reviews).toEqual([]);
    });

    it("deletes a Deliverable under all policies and cleans up fulfills, depends_on, in_space, in_bundle, and cancellation_reviews", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        bundles: [makeBundle("B1")],
        deliverables: [makeDeliverable("D1", { status: "canceled" }), makeDeliverable("D2")],
        tasks: [makeTask("T1"), makeTask("T2", { status: "canceled" })],
        edges: {
          depends_on: [{ from_id: "D2", to_id: "D1" }],
          fulfills: [{ task_id: "T1", deliverable_id: "D1" }],
          in_space: [{ entity_id: "D1", space_id: "S1" }],
          in_bundle: [{ entity_id: "D1", bundle_id: "B1" }],
        },
        cancellation_reviews: [
          {
            id: "CR_AS_PREREQ",
            dependent_id: "D2",
            canceled_prerequisite_id: "D1",
            canceled_at: DEFAULT_NOW,
            dismissed_at: null,
          },
          {
            id: "CR_AS_DEP",
            dependent_id: "D1",
            canceled_prerequisite_id: "T2",
            canceled_at: DEFAULT_NOW,
            dismissed_at: DEFAULT_NOW,
          },
          {
            id: "CR_KEEP",
            dependent_id: "D2",
            canceled_prerequisite_id: "T2",
            canceled_at: DEFAULT_NOW,
            dismissed_at: null,
          },
        ],
      });

      for (const policy of ["reject", "reparent_to_parent", "cascade"] as const) {
        const sim = simulateDeleteImpact(graph, "D1", { children_policy: policy });
        expect(sim.ok).toBe(true);
        if (sim.ok) {
          expect(sim.value.allowed).toBe(true);
          expect(sim.value.direct_child_ids).toEqual([]);
          expect(sim.value.reparented_child_ids).toEqual([]);
          expect(sim.value.deleted_ids).toEqual(["D1"]);
          expect(sim.value.affected_dependent_ids).toEqual(["D2"]);
          expect(sim.value.removed_edge_count).toBe(4);
          expect(sim.value.removed_cancellation_review_count).toBe(2);
        }
      }

      const after = expectImpactMatchesDeleteDelta(graph, "D1");
      expect(after.deliverables.D1).toBeUndefined();
      expect(after.deliverables.D2).toBeDefined();
      expect(after.edges.fulfills).toEqual([]);
      expect(after.edges.depends_on).toEqual([]);
      expect(after.edges.in_space).toEqual([]);
      expect(after.edges.in_bundle).toEqual([]);
      expect(after.cancellation_reviews.map((r) => r.id)).toEqual(["CR_KEEP"]);
    });

    it("deletes a leaf Task and cleans up all 6 edge lists and both active & dismissed reviews", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        bundles: [makeBundle("B1")],
        contacts: [makeContact("C1")],
        gates: [makeGate("G1")],
        deliverables: [makeDeliverable("D1"), makeDeliverable("D2")],
        tasks: [makeTask("T1", { status: "canceled" }), makeTask("T2")],
        edges: {
          depends_on: [
            { from_id: "D2", to_id: "T1" },
            { from_id: "T2", to_id: "T1" },
          ],
          fulfills: [{ task_id: "T1", deliverable_id: "D1" }],
          advances: [{ task_id: "T1", gate_id: "G1" }],
          in_space: [{ entity_id: "T1", space_id: "S1" }],
          in_bundle: [{ entity_id: "T1", bundle_id: "B1" }],
          has_contact: [{ entity_id: "T1", contact_id: "C1", role: null }],
        },
        timeline: [
          { id: "TL1", entity_id: "T1", created_at: DEFAULT_NOW, kind: "note", text: "Note" },
        ],
        reference_specs: [
          {
            id: "RS1",
            entity_id: "T1",
            kind: "note",
            label: "SKU",
            value: "ABC-123",
            created_at: DEFAULT_NOW,
            updated_at: DEFAULT_NOW,
          },
        ],
        cancellation_reviews: [
          {
            id: "CR1",
            dependent_id: "D2",
            canceled_prerequisite_id: "T1",
            canceled_at: DEFAULT_NOW,
            dismissed_at: null,
          },
          {
            id: "CR2",
            dependent_id: "T2",
            canceled_prerequisite_id: "T1",
            canceled_at: DEFAULT_NOW,
            dismissed_at: DEFAULT_NOW,
          },
        ],
      });

      const sim = simulateDeleteImpact(graph, "T1");
      expect(sim.ok).toBe(true);
      if (sim.ok) {
        expect(sim.value.affected_dependent_ids).toEqual(["D2", "T2"]);
        expect(sim.value.removed_edge_count).toBe(7);
        expect(sim.value.removed_timeline_count).toBe(1);
        expect(sim.value.removed_spec_count).toBe(1);
        expect(sim.value.removed_cancellation_review_count).toBe(2);
      }

      const after = expectImpactMatchesDeleteDelta(graph, "T1");
      expect(after.tasks.T1).toBeUndefined();
      expect(after.tasks.T2).toBeDefined();
      expect(countAllEdges(after)).toBe(0);
      expect(after.cancellation_reviews).toEqual([]);
    });

    it("deletes a Bundle and cleans up in_bundle, has_contact, timeline, and specs", () => {
      const graph = createSyntheticDomainModelGraph();
      const withExtras: CasaOpsGraph = {
        ...graph,
        bundles: {
          ...graph.bundles,
          B_KEEP: makeBundle("B_KEEP", { title: "Keep Bundle" }),
        },
        edges: {
          ...graph.edges,
          in_bundle: [...graph.edges.in_bundle, { entity_id: "D_GUTTER", bundle_id: "B_KEEP" }],
        },
        timeline: [
          {
            id: "TL_B",
            entity_id: "B_GLAZING",
            created_at: DEFAULT_NOW,
            kind: "note",
            text: "Quote bundle",
          },
        ],
        reference_specs: [
          {
            id: "RS_B",
            entity_id: "B_GLAZING",
            kind: "note",
            label: "Budget target",
            value: "Standard tier",
            created_at: DEFAULT_NOW,
            updated_at: DEFAULT_NOW,
          },
        ],
      };

      const after = expectImpactMatchesDeleteDelta(withExtras, "B_GLAZING");
      expect(after.bundles.B_GLAZING).toBeUndefined();
      expect(after.bundles.B_KEEP).toBeDefined();
      expect(after.edges.in_bundle).toEqual([{ entity_id: "D_GUTTER", bundle_id: "B_KEEP" }]);
      expect(after.edges.has_contact.some((e) => e.entity_id === "B_GLAZING")).toBe(false);
      expect(after.edges.has_contact.length).toBe(2);
      expect(after.timeline).toEqual([]);
      expect(after.reference_specs).toEqual([]);
    });

    it("deletes a Contact and cleans up has_contact, timeline, and specs", () => {
      const graph = buildTestGraph({
        bundles: [makeBundle("B1")],
        tasks: [makeTask("T1")],
        contacts: [makeContact("C1"), makeContact("C2")],
        edges: {
          has_contact: [
            { entity_id: "B1", contact_id: "C1", role: "selected" },
            { entity_id: "T1", contact_id: "C1", role: null },
            { entity_id: "B1", contact_id: "C2", role: "candidate" },
          ],
        },
        timeline: [
          { id: "TL1", entity_id: "C1", created_at: DEFAULT_NOW, kind: "note", text: "Spoke" },
        ],
        reference_specs: [
          {
            id: "RS1",
            entity_id: "C1",
            kind: "note",
            label: "Hours",
            value: "Mon-Fri",
            created_at: DEFAULT_NOW,
            updated_at: DEFAULT_NOW,
          },
        ],
      });

      const after = expectImpactMatchesDeleteDelta(graph, "C1");
      expect(after.contacts.C1).toBeUndefined();
      expect(after.contacts.C2).toBeDefined();
      expect(after.edges.has_contact).toEqual([
        { entity_id: "B1", contact_id: "C2", role: "candidate" },
      ]);
      expect(after.timeline).toEqual([]);
      expect(after.reference_specs).toEqual([]);
    });
  });

  describe("children_policy: reject (default)", () => {
    it("rejects deleting a Space with direct children", () => {
      const graph = buildTestGraph({
        spaces: [
          makeSpace("S_ROOT"),
          makeSpace("S_B", { parent_id: "S_ROOT" }),
          makeSpace("S_A", { parent_id: "S_ROOT" }),
        ],
      });

      const sim = simulateDeleteImpact(graph, "S_ROOT");
      expect(sim.ok).toBe(true);
      if (sim.ok) {
        expect(sim.value).toEqual({
          allowed: false,
          blocked_reason: "HAS_CHILDREN_DELETE_REJECTED",
          deleted_ids: [],
          direct_child_ids: ["S_A", "S_B"],
          reparented_child_ids: [],
          affected_dependent_ids: [],
          affected_fixture_ids: [],
          unbound_region_ids: [],
          cleared_floor_ids: [],
          removed_edge_count: 0,
          removed_timeline_count: 0,
          removed_spec_count: 0,
          removed_cancellation_review_count: 0,
        });
      }

      const del = deleteEntity(graph, "S_ROOT", createTestContext(LATER_NOW));
      expect(del.ok).toBe(false);
      if (!del.ok) {
        expect(del.error.code).toBe("HAS_CHILDREN_DELETE_REJECTED");
        expect(del.error.entity_id).toBe("S_ROOT");
        expect(del.error.child_ids).toEqual(["S_A", "S_B"]);
      }
    });

    it("rejects deleting a Task or Gate with children while still surfacing affected_dependent_ids in simulateDeleteImpact", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_PARENT"),
          makeTask("T_CHILD_2", { parent_id: "T_PARENT" }),
          makeTask("T_CHILD_1", { parent_id: "T_PARENT" }),
        ],
        gates: [makeGate("G_PARENT"), makeGate("G_CHILD", { parent_id: "G_PARENT" })],
        deliverables: [makeDeliverable("D_DEP_T"), makeDeliverable("D_DEP_G")],
        edges: {
          depends_on: [
            { from_id: "D_DEP_T", to_id: "T_PARENT" },
            { from_id: "D_DEP_G", to_id: "G_PARENT" },
          ],
        },
      });

      const simTask = simulateDeleteImpact(graph, "T_PARENT", { children_policy: "reject" });
      expect(simTask.ok).toBe(true);
      if (simTask.ok) {
        expect(simTask.value.allowed).toBe(false);
        expect(simTask.value.blocked_reason).toBe("HAS_CHILDREN_DELETE_REJECTED");
        expect(simTask.value.direct_child_ids).toEqual(["T_CHILD_1", "T_CHILD_2"]);
        expect(simTask.value.affected_dependent_ids).toEqual(["D_DEP_T"]);
        expect(simTask.value.deleted_ids).toEqual([]);
        expect(simTask.value.removed_edge_count).toBe(0);
      }

      const delTask = deleteEntity(graph, "T_PARENT", createTestContext(LATER_NOW));
      expect(delTask.ok).toBe(false);
      if (!delTask.ok) {
        expect(delTask.error.code).toBe("HAS_CHILDREN_DELETE_REJECTED");
        expect(delTask.error.child_ids).toEqual(["T_CHILD_1", "T_CHILD_2"]);
      }

      const simGate = simulateDeleteImpact(graph, "G_PARENT");
      expect(simGate.ok).toBe(true);
      if (simGate.ok) {
        expect(simGate.value.allowed).toBe(false);
        expect(simGate.value.blocked_reason).toBe("HAS_CHILDREN_DELETE_REJECTED");
        expect(simGate.value.direct_child_ids).toEqual(["G_CHILD"]);
        expect(simGate.value.affected_dependent_ids).toEqual(["D_DEP_G"]);
      }

      const delGate = deleteEntity(graph, "G_PARENT", createTestContext(LATER_NOW));
      expect(delGate.ok).toBe(false);
      if (!delGate.ok) {
        expect(delGate.error.code).toBe("HAS_CHILDREN_DELETE_REJECTED");
        expect(delGate.error.child_ids).toEqual(["G_CHILD"]);
      }
    });
  });

  describe("children_policy: reparent_to_parent", () => {
    it("reparents Space children to grandparent (or null when root) and updates updated_at only on reparented children", () => {
      const graph = buildTestGraph({
        spaces: [
          makeSpace("S_ROOT"),
          makeSpace("S_MID", { parent_id: "S_ROOT" }),
          makeSpace("S_CHILD_1", { parent_id: "S_MID" }),
          makeSpace("S_CHILD_2", { parent_id: "S_MID" }),
          makeSpace("S_GRANDCHILD", { parent_id: "S_CHILD_1" }),
        ],
      });

      const simMid = simulateDeleteImpact(graph, "S_MID", {
        children_policy: "reparent_to_parent",
      });
      expect(simMid.ok).toBe(true);
      if (simMid.ok) {
        expect(simMid.value.allowed).toBe(true);
        expect(simMid.value.deleted_ids).toEqual(["S_MID"]);
        expect(simMid.value.direct_child_ids).toEqual(["S_CHILD_1", "S_CHILD_2"]);
        expect(simMid.value.reparented_child_ids).toEqual(["S_CHILD_1", "S_CHILD_2"]);
      }

      const afterMid = expectImpactMatchesDeleteDelta(graph, "S_MID", {
        children_policy: "reparent_to_parent",
      });
      expect(afterMid.spaces.S_MID).toBeUndefined();
      expect(afterMid.spaces.S_CHILD_1?.parent_id).toBe("S_ROOT");
      expect(afterMid.spaces.S_CHILD_1?.updated_at).toBe(LATER_NOW);
      expect(afterMid.spaces.S_CHILD_2?.parent_id).toBe("S_ROOT");
      expect(afterMid.spaces.S_CHILD_2?.updated_at).toBe(LATER_NOW);
      expect(afterMid.spaces.S_GRANDCHILD?.parent_id).toBe("S_CHILD_1");
      expect(afterMid.spaces.S_GRANDCHILD?.updated_at).toBe(DEFAULT_NOW);
      expect(afterMid.spaces.S_ROOT?.updated_at).toBe(DEFAULT_NOW);

      // Now delete root with reparent_to_parent -> children become root (parent_id: null)
      const afterRoot = expectImpactMatchesDeleteDelta(afterMid, "S_ROOT", {
        children_policy: "reparent_to_parent",
      });
      expect(afterRoot.spaces.S_ROOT).toBeUndefined();
      expect(afterRoot.spaces.S_CHILD_1?.parent_id).toBeNull();
      expect(afterRoot.spaces.S_CHILD_2?.parent_id).toBeNull();
    });

    it("reparents Task children under active grandparent or done grandparent when all children are resolved", () => {
      const activeGraph = buildTestGraph({
        tasks: [
          makeTask("T_GP", { status: "in_progress" }),
          makeTask("T_MID", { parent_id: "T_GP", status: "todo" }),
          makeTask("T_C1", { parent_id: "T_MID", status: "todo" }),
        ],
      });
      const afterActive = expectImpactMatchesDeleteDelta(activeGraph, "T_MID", {
        children_policy: "reparent_to_parent",
      });
      expect(afterActive.tasks.T_C1?.parent_id).toBe("T_GP");
      expect(afterActive.tasks.T_C1?.updated_at).toBe(LATER_NOW);

      const doneGrandparentResolvedChildren = buildTestGraph({
        tasks: [
          makeTask("T_GP", { status: "done" }),
          makeTask("T_MID", { parent_id: "T_GP", status: "canceled" }),
          makeTask("T_C1", { parent_id: "T_MID", status: "done" }),
          makeTask("T_C2", { parent_id: "T_MID", status: "canceled" }),
        ],
      });
      const afterDoneGp = expectImpactMatchesDeleteDelta(doneGrandparentResolvedChildren, "T_MID", {
        children_policy: "reparent_to_parent",
      });
      expect(afterDoneGp.tasks.T_MID).toBeUndefined();
      expect(afterDoneGp.tasks.T_C1?.parent_id).toBe("T_GP");
      expect(afterDoneGp.tasks.T_C2?.parent_id).toBe("T_GP");
    });

    it("blocks reparent_to_parent with CONTAINMENT_INCONSISTENCY when unresolved Task children would move under a done grandparent", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_GP", { status: "done" }),
          makeTask("T_MID", { parent_id: "T_GP", status: "canceled" }),
          makeTask("T_DONE", { parent_id: "T_MID", status: "done" }),
          makeTask("T_TODO", { parent_id: "T_MID", status: "todo" }),
          makeTask("T_DEFERRED", { parent_id: "T_MID", status: "deferred" }),
        ],
        deliverables: [makeDeliverable("D1")],
        edges: {
          depends_on: [{ from_id: "D1", to_id: "T_MID" }],
        },
      });

      const sim = simulateDeleteImpact(graph, "T_MID", {
        children_policy: "reparent_to_parent",
      });
      expect(sim.ok).toBe(true);
      if (sim.ok) {
        expect(sim.value).toEqual({
          allowed: false,
          blocked_reason: "CONTAINMENT_INCONSISTENCY",
          deleted_ids: [],
          direct_child_ids: ["T_DEFERRED", "T_DONE", "T_TODO"],
          reparented_child_ids: [],
          affected_dependent_ids: ["D1"],
          affected_fixture_ids: [],
          unbound_region_ids: [],
          cleared_floor_ids: [],
          removed_edge_count: 0,
          removed_timeline_count: 0,
          removed_spec_count: 0,
          removed_cancellation_review_count: 0,
        });
      }

      const del = deleteEntity(graph, "T_MID", createTestContext(LATER_NOW), {
        children_policy: "reparent_to_parent",
      });
      expect(del.ok).toBe(false);
      if (!del.ok) {
        expect(del.error.code).toBe("CONTAINMENT_INCONSISTENCY");
        expect(del.error.entity_id).toBe("T_GP");
        expect(del.error.child_ids).toEqual(["T_DEFERRED", "T_TODO"]);
      }
    });

    it("reparents Gate children when allowed and rejects with CONTAINMENT_INCONSISTENCY when locked sub-gates would move under an unlocked grandparent", () => {
      const allowedGateGraph = buildTestGraph({
        gates: [
          makeGate("G_GP", { status: "locked" }),
          makeGate("G_MID", { parent_id: "G_GP", status: "locked" }),
          makeGate("G_CHILD", { parent_id: "G_MID", status: "locked" }),
        ],
      });
      const afterAllowed = expectImpactMatchesDeleteDelta(allowedGateGraph, "G_MID", {
        children_policy: "reparent_to_parent",
      });
      expect(afterAllowed.gates.G_MID).toBeUndefined();
      expect(afterAllowed.gates.G_CHILD?.parent_id).toBe("G_GP");
      expect(afterAllowed.gates.G_CHILD?.updated_at).toBe(LATER_NOW);

      const unlockedGpWithUnlockedChild = buildTestGraph({
        gates: [
          makeGate("G_GP", { status: "unlocked" }),
          makeGate("G_MID", { parent_id: "G_GP", status: "unlocked" }),
          makeGate("G_CHILD", { parent_id: "G_MID", status: "unlocked" }),
        ],
      });
      const afterUnlockedAllowed = expectImpactMatchesDeleteDelta(
        unlockedGpWithUnlockedChild,
        "G_MID",
        { children_policy: "reparent_to_parent" },
      );
      expect(afterUnlockedAllowed.gates.G_CHILD?.parent_id).toBe("G_GP");

      const inconsistentGateGraph = buildTestGraph({
        gates: [
          makeGate("G_GP", { status: "unlocked" }),
          makeGate("G_MID", { parent_id: "G_GP", status: "unlocked" }),
          makeGate("G_LOCKED_B", { parent_id: "G_MID", status: "locked" }),
          makeGate("G_LOCKED_A", { parent_id: "G_MID", status: "locked" }),
          makeGate("G_UNLOCKED", { parent_id: "G_MID", status: "unlocked" }),
        ],
      });

      const sim = simulateDeleteImpact(inconsistentGateGraph, "G_MID", {
        children_policy: "reparent_to_parent",
      });
      expect(sim.ok).toBe(true);
      if (sim.ok) {
        expect(sim.value.allowed).toBe(false);
        expect(sim.value.blocked_reason).toBe("CONTAINMENT_INCONSISTENCY");
        expect(sim.value.deleted_ids).toEqual([]);
        expect(sim.value.direct_child_ids).toEqual(["G_LOCKED_A", "G_LOCKED_B", "G_UNLOCKED"]);
        expect(sim.value.reparented_child_ids).toEqual([]);
      }

      const del = deleteEntity(inconsistentGateGraph, "G_MID", createTestContext(LATER_NOW), {
        children_policy: "reparent_to_parent",
      });
      expect(del.ok).toBe(false);
      if (!del.ok) {
        expect(del.error.code).toBe("CONTAINMENT_INCONSISTENCY");
        expect(del.error.entity_id).toBe("G_GP");
        expect(del.error.child_ids).toEqual(["G_LOCKED_A", "G_LOCKED_B"]);
      }
    });
  });

  describe("children_policy: cascade", () => {
    it("cascades multi-level Space deletion and preserves unrelated spaces", () => {
      const graph = buildTestGraph({
        spaces: [
          makeSpace("S_TOP"),
          makeSpace("S_MID", { parent_id: "S_TOP" }),
          makeSpace("S_LEAF", { parent_id: "S_MID" }),
          makeSpace("S_KEEP"),
        ],
        deliverables: [makeDeliverable("D1")],
        edges: {
          in_space: [
            { entity_id: "D1", space_id: "S_TOP" },
            { entity_id: "D1", space_id: "S_LEAF" },
            { entity_id: "D1", space_id: "S_KEEP" },
          ],
        },
        timeline: [
          { id: "TL1", entity_id: "S_TOP", created_at: DEFAULT_NOW, kind: "note", text: "Top" },
          { id: "TL2", entity_id: "S_LEAF", created_at: DEFAULT_NOW, kind: "note", text: "Leaf" },
          { id: "TL3", entity_id: "S_KEEP", created_at: DEFAULT_NOW, kind: "note", text: "Keep" },
        ],
        reference_specs: [
          {
            id: "RS1",
            entity_id: "S_MID",
            kind: "note",
            label: "Paint",
            value: "Matte white",
            created_at: DEFAULT_NOW,
            updated_at: DEFAULT_NOW,
          },
        ],
      });

      const sim = simulateDeleteImpact(graph, "S_TOP", { children_policy: "cascade" });
      expect(sim.ok).toBe(true);
      if (sim.ok) {
        expect(sim.value).toEqual({
          allowed: true,
          blocked_reason: null,
          deleted_ids: ["S_LEAF", "S_MID", "S_TOP"],
          direct_child_ids: ["S_MID"],
          reparented_child_ids: [],
          affected_dependent_ids: [],
          affected_fixture_ids: [],
          unbound_region_ids: [],
          cleared_floor_ids: [],
          removed_edge_count: 2,
          removed_timeline_count: 2,
          removed_spec_count: 1,
          removed_cancellation_review_count: 0,
        });
      }

      const after = expectImpactMatchesDeleteDelta(graph, "S_TOP", {
        children_policy: "cascade",
      });
      expect(Object.keys(after.spaces)).toEqual(["S_KEEP"]);
      expect(after.edges.in_space).toEqual([{ entity_id: "D1", space_id: "S_KEEP" }]);
      expect(after.timeline.map((t) => t.id)).toEqual(["TL3"]);
      expect(after.reference_specs).toEqual([]);
    });

    it("cascades multi-level Task deletion, counts internal edges once, and deduplicates surviving affected dependents", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        bundles: [makeBundle("B1")],
        contacts: [makeContact("C1")],
        gates: [makeGate("G1")],
        deliverables: [makeDeliverable("D_SURV"), makeDeliverable("D_FULF")],
        tasks: [
          makeTask("T_ROOT"),
          makeTask("T_CHILD", { parent_id: "T_ROOT" }),
          makeTask("T_GRANDCHILD", { parent_id: "T_CHILD", status: "canceled" }),
          makeTask("T_SURV"),
        ],
        edges: {
          depends_on: [
            // Internal edge between two deleted nodes (must be counted once, not in affected_dependent_ids)
            { from_id: "T_CHILD", to_id: "T_GRANDCHILD" },
            // Surviving D_SURV depends on both T_ROOT and T_GRANDCHILD (must appear once in affected_dependent_ids)
            { from_id: "D_SURV", to_id: "T_ROOT" },
            { from_id: "D_SURV", to_id: "T_GRANDCHILD" },
            // Surviving T_SURV depends on T_CHILD
            { from_id: "T_SURV", to_id: "T_CHILD" },
            // Unaffected surviving edge
            { from_id: "D_SURV", to_id: "T_SURV" },
          ],
          fulfills: [{ task_id: "T_CHILD", deliverable_id: "D_FULF" }],
          advances: [{ task_id: "T_ROOT", gate_id: "G1" }],
          in_space: [{ entity_id: "T_GRANDCHILD", space_id: "S1" }],
          in_bundle: [{ entity_id: "T_ROOT", bundle_id: "B1" }],
          has_contact: [{ entity_id: "T_CHILD", contact_id: "C1", role: null }],
        },
        timeline: [
          { id: "TL1", entity_id: "T_ROOT", created_at: DEFAULT_NOW, kind: "note", text: "a" },
          {
            id: "TL2",
            entity_id: "T_GRANDCHILD",
            created_at: DEFAULT_NOW,
            kind: "note",
            text: "b",
          },
          { id: "TL3", entity_id: "T_SURV", created_at: DEFAULT_NOW, kind: "note", text: "keep" },
        ],
        reference_specs: [
          {
            id: "RS1",
            entity_id: "T_CHILD",
            kind: "note",
            label: "Note",
            value: "Value",
            created_at: DEFAULT_NOW,
            updated_at: DEFAULT_NOW,
          },
        ],
        cancellation_reviews: [
          {
            id: "CR1",
            dependent_id: "D_SURV",
            canceled_prerequisite_id: "T_GRANDCHILD",
            canceled_at: DEFAULT_NOW,
            dismissed_at: null,
          },
          {
            id: "CR2",
            dependent_id: "T_CHILD",
            canceled_prerequisite_id: "T_GRANDCHILD",
            canceled_at: DEFAULT_NOW,
            dismissed_at: null,
          },
        ],
      });

      const sim = simulateDeleteImpact(graph, "T_ROOT", { children_policy: "cascade" });
      expect(sim.ok).toBe(true);
      if (sim.ok) {
        expect(sim.value).toEqual({
          allowed: true,
          blocked_reason: null,
          deleted_ids: ["T_CHILD", "T_GRANDCHILD", "T_ROOT"],
          direct_child_ids: ["T_CHILD"],
          reparented_child_ids: [],
          affected_dependent_ids: ["D_SURV", "T_SURV"],
          affected_fixture_ids: [],
          unbound_region_ids: [],
          cleared_floor_ids: [],
          removed_edge_count: 9,
          removed_timeline_count: 2,
          removed_spec_count: 1,
          removed_cancellation_review_count: 2,
        });
      }

      const after = expectImpactMatchesDeleteDelta(graph, "T_ROOT", {
        children_policy: "cascade",
      });
      expect(Object.keys(after.tasks)).toEqual(["T_SURV"]);
      expect(after.edges.depends_on).toEqual([{ from_id: "D_SURV", to_id: "T_SURV" }]);
      expect(after.edges.fulfills).toEqual([]);
      expect(after.edges.advances).toEqual([]);
      expect(after.edges.in_space).toEqual([]);
      expect(after.edges.in_bundle).toEqual([]);
      expect(after.edges.has_contact).toEqual([]);
      expect(after.timeline.map((t) => t.id)).toEqual(["TL3"]);
      expect(after.reference_specs).toEqual([]);
      expect(after.cancellation_reviews).toEqual([]);
    });

    it("cascades multi-level Gate deletion and terminates cleanly even on a malformed forest cycle", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_TOP"),
          makeGate("G_SUB", { parent_id: "G_TOP" }),
          makeGate("G_SUB_SUB", { parent_id: "G_SUB" }),
          makeGate("G_KEEP"),
        ],
        tasks: [makeTask("T1")],
        edges: {
          depends_on: [{ from_id: "T1", to_id: "G_SUB_SUB" }],
          advances: [{ task_id: "T1", gate_id: "G_SUB" }],
        },
      });

      const sim = simulateDeleteImpact(graph, "G_TOP", { children_policy: "cascade" });
      expect(sim.ok).toBe(true);
      if (sim.ok) {
        expect(sim.value.deleted_ids).toEqual(["G_SUB", "G_SUB_SUB", "G_TOP"]);
        expect(sim.value.affected_dependent_ids).toEqual(["T1"]);
        expect(sim.value.removed_edge_count).toBe(2);
      }

      const after = expectImpactMatchesDeleteDelta(graph, "G_TOP", {
        children_policy: "cascade",
      });
      expect(Object.keys(after.gates)).toEqual(["G_KEEP"]);

      // Malformed forest cycle guard: visited-guarded BFS must terminate cleanly
      const cyclicGraph = buildTestGraph({
        spaces: [makeSpace("S_A", { parent_id: "S_B" }), makeSpace("S_B", { parent_id: "S_A" })],
      });
      const cyclicAfter = expectImpactMatchesDeleteDelta(cyclicGraph, "S_A", {
        children_policy: "cascade",
      });
      expect(cyclicAfter.spaces).toEqual({});
    });
  });

  describe("Historical Audit Snapshot Rule (Section 4.1 / AC-15)", () => {
    it("preserves surviving entities' SystemTimelineEvent payloads referencing deleted IDs", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G_DEL")],
        bundles: [makeBundle("B_SURV")],
        deliverables: [makeDeliverable("D_SURV")],
        tasks: [
          makeTask("T_DEL", { status: "canceled" }),
          makeTask("T_SURV_DISC", { execution_type: "discovery" }),
          makeTask("T_SURV_PARENT"),
        ],
        timeline: [
          // Owned by deleted entity -> MUST be removed
          {
            id: "TL_REMOVED",
            entity_id: "T_DEL",
            created_at: DEFAULT_NOW,
            kind: "note",
            text: "Deleted task note",
          },
          // Surviving entity payloads referencing deleted IDs -> MUST be preserved intact
          {
            id: "TL_PREREQ",
            entity_id: "D_SURV",
            created_at: DEFAULT_NOW,
            kind: "system",
            event: {
              type: "prerequisite_canceled",
              prerequisite_id: "T_DEL",
              prerequisite_title: "Task T_DEL",
            },
          },
          {
            id: "TL_REOPEN",
            entity_id: "T_SURV_PARENT",
            created_at: DEFAULT_NOW,
            kind: "system",
            event: {
              type: "auto_reopened",
              triggered_by_id: "T_DEL",
              triggered_by_title: "Task T_DEL",
              from_status: "done",
              to_status: "in_progress",
            },
          },
          {
            id: "TL_DISC",
            entity_id: "T_SURV_DISC",
            created_at: DEFAULT_NOW,
            kind: "system",
            event: {
              type: "discovery_expanded",
              spawned_ids: ["T_DEL", "D_SURV"],
            },
          },
          {
            id: "TL_BULK",
            entity_id: "B_SURV",
            created_at: DEFAULT_NOW,
            kind: "system",
            event: {
              type: "bulk_wired_gate",
              gate_id: "G_DEL",
              gate_title: "Gate G_DEL",
              bundle_id: "B_SURV",
              bundle_title: "Bundle B_SURV",
            },
          },
        ],
      });

      const afterTaskDelete = expectImpactMatchesDeleteDelta(graph, "T_DEL");
      expect(afterTaskDelete.timeline.map((entry) => entry.id)).toEqual([
        "TL_PREREQ",
        "TL_REOPEN",
        "TL_DISC",
        "TL_BULK",
      ]);

      const afterGateDelete = expectImpactMatchesDeleteDelta(afterTaskDelete, "G_DEL");
      expect(afterGateDelete.timeline).toEqual(afterTaskDelete.timeline);
    });
  });

  describe("AC-2: Space fixture/item policies, region unbinding, FloorPlan clearing, and Fixture deletion", () => {
    it("rejects deleting a Space with fixtures under default fixtures_policy (including cascade descendants) with sorted fixture_ids", () => {
      const graph = buildTestGraph({
        spaces: [
          makeSpace("S_FLOOR", { title: "Ground Floor" }),
          makeSpace("S_DINING", { title: "Dining", parent_id: "S_FLOOR" }),
          makeSpace("S_KITCHEN", { title: "Kitchen" }),
        ],
        fixtures: [
          makeFixture("FX_B", "S_DINING", { title: "Dining Pendant" }),
          makeFixture("FX_A", "S_FLOOR", { title: "Entry Bench" }),
          makeFixture("FX_KEEP", "S_KITCHEN", { title: "Fridge" }),
        ],
        floor_plans: [makeFloorPlan("FP_1", 0, { space_id: "S_FLOOR" })],
        regions: [
          makeRegion("REG_DINING", "FP_1", { kind: "room", bound_entity_id: "S_DINING" }),
          makeRegion("REG_FX_B", "FP_1", { kind: "component", bound_entity_id: "FX_B" }),
        ],
      });

      const sim = simulateDeleteImpact(graph, "S_FLOOR", { children_policy: "cascade" });
      expect(sim.ok).toBe(true);
      if (sim.ok) {
        expect(sim.value.allowed).toBe(false);
        expect(sim.value.blocked_reason).toBe("SPACE_HAS_FIXTURES");
        expect(sim.value.affected_fixture_ids).toEqual(["FX_A", "FX_B"]);
        expect(sim.value.unbound_region_ids).toEqual(["REG_DINING"]);
        expect(sim.value.cleared_floor_ids).toEqual(["FP_1"]);
      }

      const del = deleteEntity(graph, "S_FLOOR", createTestContext(LATER_NOW), {
        children_policy: "cascade",
      });
      expect(del.ok).toBe(false);
      if (!del.ok) {
        expect(del.error.code).toBe("SPACE_HAS_FIXTURES");
        expect(del.error.entity_id).toBe("S_FLOOR");
        expect(del.error.fixture_ids).toEqual(["FX_A", "FX_B"]);
      }
    });

    it("moves fixtures and deduplicates re-pointed IN_SPACE items while unbinding room regions and clearing FloorPlan.space_id", () => {
      const graph = buildTestGraph({
        spaces: [
          makeSpace("S_WING", { title: "East Wing" }),
          makeSpace("S_DINING", { title: "Dining", parent_id: "S_WING" }),
          makeSpace("S_KITCHEN", { title: "Kitchen" }),
        ],
        deliverables: [
          makeDeliverable("D_BOTH", { title: "Shared Flooring" }),
          makeDeliverable("D_DINING_ONLY", { title: "Dining Table" }),
        ],
        tasks: [makeTask("T_LIGHT", { title: "Hang Pendant" })],
        fixtures: [
          makeFixture("FX_PENDANT", "S_DINING", { title: "Pendant Light", kind: "lighting" }),
          makeFixture("FX_BENCH", "S_WING", { title: "Wing Bench", kind: "furniture" }),
        ],
        edges: {
          in_space: [
            { entity_id: "D_BOTH", space_id: "S_KITCHEN" },
            { entity_id: "D_BOTH", space_id: "S_DINING" },
            { entity_id: "D_DINING_ONLY", space_id: "S_DINING" },
            { entity_id: "T_LIGHT", space_id: "S_WING" },
          ],
          targets: [{ entity_id: "D_DINING_ONLY", fixture_id: "FX_PENDANT" }],
        },
        floor_plans: [
          makeFloorPlan("FP_1", 0, { space_id: "S_WING" }),
          makeFloorPlan("FP_2", 1, { space_id: "S_KITCHEN" }),
        ],
        regions: [
          makeRegion("REG_DINING", "FP_1", { kind: "room", bound_entity_id: "S_DINING" }),
          makeRegion("REG_KITCHEN", "FP_1", { kind: "room", bound_entity_id: "S_KITCHEN" }),
          makeRegion("REG_PENDANT", "FP_1", { kind: "component", bound_entity_id: "FX_PENDANT" }),
        ],
      });

      const options = {
        children_policy: "cascade" as const,
        fixtures_policy: "move" as const,
        move_fixtures_to: "S_KITCHEN",
        move_items_to: "S_KITCHEN",
      };

      const sim = simulateDeleteImpact(graph, "S_WING", options);
      expect(sim.ok).toBe(true);
      if (sim.ok) {
        expect(sim.value.allowed).toBe(true);
        expect(sim.value.deleted_ids).toEqual(["S_DINING", "S_WING"]);
        expect(sim.value.affected_fixture_ids).toEqual(["FX_BENCH", "FX_PENDANT"]);
        expect(sim.value.unbound_region_ids).toEqual(["REG_DINING"]);
        expect(sim.value.cleared_floor_ids).toEqual(["FP_1"]);
        // Only the deduplicated duplicate edge D_BOTH -> S_DINING is removed
        expect(sim.value.removed_edge_count).toBe(1);
      }

      const after = expectImpactMatchesDeleteDelta(graph, "S_WING", options);
      expect(Object.keys(after.spaces)).toEqual(["S_KITCHEN"]);
      // Fixtures moved with updated timestamps; component region remains bound!
      expect(after.fixtures.FX_PENDANT?.space_id).toBe("S_KITCHEN");
      expect(after.fixtures.FX_PENDANT?.updated_at).toBe(LATER_NOW);
      expect(after.fixtures.FX_BENCH?.space_id).toBe("S_KITCHEN");
      expect(after.edges.targets).toEqual([
        { entity_id: "D_DINING_ONLY", fixture_id: "FX_PENDANT" },
      ]);
      // IN_SPACE edges re-pointed & deduplicated
      expect(after.edges.in_space).toEqual([
        { entity_id: "D_BOTH", space_id: "S_KITCHEN" },
        { entity_id: "D_DINING_ONLY", space_id: "S_KITCHEN" },
        { entity_id: "T_LIGHT", space_id: "S_KITCHEN" },
      ]);
      // Room region unbound (key omitted), other regions untouched
      const diningReg = after.regions.find((r) => r.id === "REG_DINING");
      expect(diningReg).toBeDefined();
      expect(Object.hasOwn(diningReg ?? {}, "bound_entity_id")).toBe(false);
      expect(after.regions.find((r) => r.id === "REG_KITCHEN")?.bound_entity_id).toBe("S_KITCHEN");
      expect(after.regions.find((r) => r.id === "REG_PENDANT")?.bound_entity_id).toBe("FX_PENDANT");
      // FloorPlan.space_id cleared on FP_1 (key omitted), kept on FP_2
      const fp1 = after.floor_plans.find((f) => f.id === "FP_1");
      expect(fp1).toBeDefined();
      expect(Object.hasOwn(fp1 ?? {}, "space_id")).toBe(false);
      expect(after.floor_plans.find((f) => f.id === "FP_2")?.space_id).toBe("S_KITCHEN");
    });

    it("deletes affected fixtures under fixtures_policy: 'delete', removing TARGETS edges, unbinding component & room regions, and keeping IN_SPACE items without move_items_to", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S_DINING"), makeSpace("S_KITCHEN")],
        deliverables: [makeDeliverable("D_TABLE")],
        fixtures: [makeFixture("FX_TABLE", "S_DINING"), makeFixture("FX_FRIDGE", "S_KITCHEN")],
        edges: {
          in_space: [{ entity_id: "D_TABLE", space_id: "S_DINING" }],
          targets: [{ entity_id: "D_TABLE", fixture_id: "FX_TABLE" }],
        },
        floor_plans: [makeFloorPlan("FP_1", 0, { space_id: "S_DINING" })],
        regions: [
          makeRegion("REG_DINING", "FP_1", { kind: "room", bound_entity_id: "S_DINING" }),
          makeRegion("REG_TABLE", "FP_1", { kind: "component", bound_entity_id: "FX_TABLE" }),
        ],
      });

      const options = { fixtures_policy: "delete" as const };
      const sim = simulateDeleteImpact(graph, "S_DINING", options);
      expect(sim.ok).toBe(true);
      if (sim.ok) {
        expect(sim.value.allowed).toBe(true);
        expect(sim.value.deleted_ids).toEqual(["FX_TABLE", "S_DINING"]);
        expect(sim.value.affected_fixture_ids).toEqual(["FX_TABLE"]);
        expect(sim.value.unbound_region_ids).toEqual(["REG_DINING", "REG_TABLE"]);
        expect(sim.value.cleared_floor_ids).toEqual(["FP_1"]);
        expect(sim.value.removed_edge_count).toBe(2);
      }

      const after = expectImpactMatchesDeleteDelta(graph, "S_DINING", options);
      expect(Object.keys(after.spaces)).toEqual(["S_KITCHEN"]);
      expect(Object.keys(after.fixtures)).toEqual(["FX_FRIDGE"]);
      // Deliverable itself is kept; its IN_SPACE and TARGETS edges are removed
      expect(after.deliverables.D_TABLE).toBeDefined();
      expect(after.edges.in_space).toEqual([]);
      expect(after.edges.targets).toEqual([]);
      // Both room and component regions kept as unbound
      expect(after.regions).toHaveLength(2);
      for (const region of after.regions) {
        expect(Object.hasOwn(region, "bound_entity_id")).toBe(false);
      }
    });

    it("rejects invalid fixtures_policy, missing/invalid/deleted move_fixtures_to, and invalid/deleted move_items_to", () => {
      const graph = buildTestGraph({
        spaces: [
          makeSpace("S_DEL"),
          makeSpace("S_CHILD", { parent_id: "S_DEL" }),
          makeSpace("S_OK"),
        ],
        deliverables: [makeDeliverable("D1")],
        fixtures: [makeFixture("FX1", "S_DEL")],
      });

      const badPolicy = deleteEntity(graph, "S_DEL", createTestContext(LATER_NOW), {
        fixtures_policy: "invalid" as unknown as DeleteFixturesPolicy,
      });
      expect(badPolicy.ok).toBe(false);
      if (!badPolicy.ok) expect(badPolicy.error.code).toBe("INVALID_FIELD");

      const missingTarget = deleteEntity(graph, "S_DEL", createTestContext(LATER_NOW), {
        children_policy: "cascade",
        fixtures_policy: "move",
      });
      expect(missingTarget.ok).toBe(false);
      if (!missingTarget.ok) expect(missingTarget.error.code).toBe("INVALID_FIELD");

      const unknownTarget = deleteEntity(graph, "S_DEL", createTestContext(LATER_NOW), {
        children_policy: "cascade",
        fixtures_policy: "move",
        move_fixtures_to: "S_MISSING",
      });
      expect(unknownTarget.ok).toBe(false);
      if (!unknownTarget.ok) expect(unknownTarget.error.code).toBe("ENTITY_NOT_FOUND");

      const wrongTypeTarget = deleteEntity(graph, "S_DEL", createTestContext(LATER_NOW), {
        children_policy: "cascade",
        fixtures_policy: "move",
        move_fixtures_to: "D1",
      });
      expect(wrongTypeTarget.ok).toBe(false);
      if (!wrongTypeTarget.ok) expect(wrongTypeTarget.error.code).toBe("INVALID_EDGE_ENDPOINT");

      const deletedDescendantTarget = deleteEntity(graph, "S_DEL", createTestContext(LATER_NOW), {
        children_policy: "cascade",
        fixtures_policy: "move",
        move_fixtures_to: "S_CHILD",
      });
      expect(deletedDescendantTarget.ok).toBe(false);
      if (!deletedDescendantTarget.ok)
        expect(deletedDescendantTarget.error.code).toBe("INVALID_FIELD");

      const badMoveItems = deleteEntity(graph, "S_DEL", createTestContext(LATER_NOW), {
        children_policy: "cascade",
        fixtures_policy: "delete",
        move_items_to: "S_DEL",
      });
      expect(badMoveItems.ok).toBe(false);
      if (!badMoveItems.ok) expect(badMoveItems.error.code).toBe("INVALID_FIELD");
    });

    it("deletes a Fixture directly, removing its TARGETS edges and unbinding (while keeping) its component region", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        deliverables: [makeDeliverable("D1")],
        fixtures: [makeFixture("FX1", "S1"), makeFixture("FX2", "S1")],
        edges: {
          targets: [
            { entity_id: "D1", fixture_id: "FX1" },
            { entity_id: "D1", fixture_id: "FX2" },
          ],
        },
        floor_plans: [makeFloorPlan("FP1", 0)],
        regions: [
          makeRegion("REG_FX1", "FP1", { kind: "component", bound_entity_id: "FX1" }),
          makeRegion("REG_FX2", "FP1", { kind: "component", bound_entity_id: "FX2" }),
        ],
      });

      const sim = simulateDeleteImpact(graph, "FX1");
      expect(sim.ok).toBe(true);
      if (sim.ok) {
        expect(sim.value.allowed).toBe(true);
        expect(sim.value.deleted_ids).toEqual(["FX1"]);
        expect(sim.value.unbound_region_ids).toEqual(["REG_FX1"]);
        expect(sim.value.removed_edge_count).toBe(1);
      }

      const after = expectImpactMatchesDeleteDelta(graph, "FX1");
      expect(Object.keys(after.fixtures)).toEqual(["FX2"]);
      expect(after.edges.targets).toEqual([{ entity_id: "D1", fixture_id: "FX2" }]);
      const unbound = after.regions.find((r) => r.id === "REG_FX1");
      expect(unbound).toBeDefined();
      expect(Object.hasOwn(unbound ?? {}, "bound_entity_id")).toBe(false);
      expect(after.regions.find((r) => r.id === "REG_FX2")?.bound_entity_id).toBe("FX2");
    });

    it("removes TARGETS edges when deleting a Deliverable while keeping the targeted Fixture", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        deliverables: [makeDeliverable("D1")],
        fixtures: [makeFixture("FX1", "S1")],
        edges: {
          targets: [{ entity_id: "D1", fixture_id: "FX1" }],
        },
      });

      const after = expectImpactMatchesDeleteDelta(graph, "D1");
      expect(after.deliverables.D1).toBeUndefined();
      expect(after.fixtures.FX1).toBeDefined();
      expect(after.edges.targets).toEqual([]);
    });

    it("AC-3: materializes IN_SPACE for surviving targeting Tasks when deleting a Fixture, skipping duplicates and other-fixture coverage", () => {
      const rule = { mode: "after_completion" as const, interval: 6, unit: "month" as const };
      const graph = buildTestGraph({
        spaces: [makeSpace("S_UTIL", { title: "Utility Room" }), makeSpace("S_OTHER")],
        deliverables: [makeDeliverable("D_BOILER")],
        fixtures: [
          makeFixture("FX_BOILER", "S_UTIL", { title: "Old Boiler" }),
          makeFixture("FX_PUMP", "S_UTIL", { title: "Booster Pump" }),
        ],
        tasks: [
          makeTask("T_ACTIVE", { status: "todo", recurrence: rule }),
          makeTask("T_PAUSED", { status: "deferred", recurrence: rule }),
          makeTask("T_RETIRED", { status: "canceled", recurrence: rule }),
          makeTask("T_HAS_SPACE", { status: "todo", recurrence: rule }),
          makeTask("T_HAS_OTHER_FX", { status: "todo", recurrence: rule }),
        ],
        edges: {
          in_space: [{ entity_id: "T_HAS_SPACE", space_id: "S_UTIL" }],
          targets: [
            { entity_id: "D_BOILER", fixture_id: "FX_BOILER" },
            { entity_id: "T_ACTIVE", fixture_id: "FX_BOILER" },
            { entity_id: "T_PAUSED", fixture_id: "FX_BOILER" },
            { entity_id: "T_RETIRED", fixture_id: "FX_BOILER" },
            { entity_id: "T_HAS_SPACE", fixture_id: "FX_BOILER" },
            { entity_id: "T_HAS_OTHER_FX", fixture_id: "FX_BOILER" },
            { entity_id: "T_HAS_OTHER_FX", fixture_id: "FX_PUMP" },
          ],
        },
      });

      const after = expectImpactMatchesDeleteDelta(graph, "FX_BOILER");

      // Active, paused, and retired tasks targeting only FX_BOILER gain IN_SPACE(task, S_UTIL).
      // Deliverable D_BOILER does NOT gain IN_SPACE; T_HAS_SPACE is not duplicated; T_HAS_OTHER_FX already targets FX_PUMP in S_UTIL.
      expect(after.edges.in_space).toEqual([
        { entity_id: "T_HAS_SPACE", space_id: "S_UTIL" },
        { entity_id: "T_ACTIVE", space_id: "S_UTIL" },
        { entity_id: "T_PAUSED", space_id: "S_UTIL" },
        { entity_id: "T_RETIRED", space_id: "S_UTIL" },
      ]);
      expect(after.edges.targets).toEqual([{ entity_id: "T_HAS_OTHER_FX", fixture_id: "FX_PUMP" }]);
    });

    it("AC-3: never writes dangling IN_SPACE during Space cascade delete without move_items_to, and materializes to move_items_to when supplied", () => {
      const rule = { mode: "after_completion" as const, interval: 1, unit: "month" as const };
      const graph = buildTestGraph({
        spaces: [makeSpace("S_DEL"), makeSpace("S_KEEP")],
        fixtures: [
          makeFixture("FX_1", "S_DEL"),
          makeFixture("FX_2", "S_DEL"),
          makeFixture("FX_KEEP", "S_KEEP"),
        ],
        tasks: [
          makeTask("T_BOTH", { recurrence: rule }),
          makeTask("T_ALSO_KEEP_FX", { recurrence: rule }),
        ],
        edges: {
          targets: [
            { entity_id: "T_BOTH", fixture_id: "FX_1" },
            { entity_id: "T_BOTH", fixture_id: "FX_2" },
            { entity_id: "T_ALSO_KEEP_FX", fixture_id: "FX_1" },
            { entity_id: "T_ALSO_KEEP_FX", fixture_id: "FX_KEEP" },
          ],
        },
      });

      // Without move_items_to -> fallbackSpaceId is null -> zero dangling IN_SPACE edges
      const noMoveAfter = expectImpactMatchesDeleteDelta(graph, "S_DEL", {
        fixtures_policy: "delete",
      });
      expect(noMoveAfter.edges.in_space).toEqual([]);
      expect(noMoveAfter.edges.targets).toEqual([
        { entity_id: "T_ALSO_KEEP_FX", fixture_id: "FX_KEEP" },
      ]);

      // With move_items_to: S_KEEP -> T_BOTH gets a single deduplicated IN_SPACE(T_BOTH, S_KEEP),
      // while T_ALSO_KEEP_FX already targets surviving FX_KEEP in S_KEEP so no duplicate IN_SPACE is added
      const withMoveAfter = expectImpactMatchesDeleteDelta(graph, "S_DEL", {
        fixtures_policy: "delete",
        move_items_to: "S_KEEP",
      });
      expect(withMoveAfter.edges.in_space).toEqual([{ entity_id: "T_BOTH", space_id: "S_KEEP" }]);
      expect(withMoveAfter.edges.targets).toEqual([
        { entity_id: "T_ALSO_KEEP_FX", fixture_id: "FX_KEEP" },
      ]);
    });
  });
});

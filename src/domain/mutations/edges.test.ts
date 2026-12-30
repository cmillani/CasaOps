import { describe, expect, it } from "vitest";
import {
  buildTestGraph,
  makeBundle,
  makeContact,
  makeDeliverable,
  makeFixture,
  makeGate,
  makeSpace,
  makeTask,
} from "../../test/domainFixtures";
import type { BundleContactRole } from "../types";
import {
  addAdvances,
  addDependency,
  addFulfills,
  addHasContact,
  addInBundle,
  addInSpace,
  addTargets,
  removeAdvances,
  removeDependency,
  removeFulfills,
  removeHasContact,
  removeInBundle,
  removeInSpace,
  removeTargets,
  updateBundleContactRole,
} from "./edges";

describe("Typed edge mutations", () => {
  describe("addDependency & removeDependency", () => {
    it("adds and idempotently removes depends_on edges without mutating input graph", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T1")],
      });

      const res1 = addDependency(graph, "D1", "G1");
      expect(res1.ok).toBe(true);
      if (!res1.ok) {
        return;
      }
      expect(res1.value.graph.edges.depends_on).toEqual([{ from_id: "D1", to_id: "G1" }]);
      expect(graph.edges.depends_on).toEqual([]);

      const res2 = addDependency(res1.value.graph, "T1", "D1");
      expect(res2.ok).toBe(true);
      if (!res2.ok) {
        return;
      }
      expect(res2.value.graph.edges.depends_on).toHaveLength(2);

      const removed = removeDependency(res2.value.graph, "D1", "G1");
      expect(removed.ok).toBe(true);
      if (!removed.ok) {
        return;
      }
      expect(removed.value.graph.edges.depends_on).toEqual([{ from_id: "T1", to_id: "D1" }]);

      // Removing absent edge is idempotent
      const removedAgain = removeDependency(removed.value.graph, "D1", "G1");
      expect(removedAgain.ok).toBe(true);
      if (removedAgain.ok) {
        expect(removedAgain.value.graph).toBe(removed.value.graph);
      }
    });

    it("enforces existence, endpoint types, self-reference, duplicate, and G_prec cycle rules", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        tasks: [makeTask("T1"), makeTask("T2"), makeTask("T3")],
        edges: {
          depends_on: [
            { from_id: "T2", to_id: "T1" },
            { from_id: "T3", to_id: "T2" },
          ],
        },
      });

      expect(addDependency(graph, "MISSING", "T1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "MISSING" }),
        }),
      );

      expect(addDependency(graph, "T1", "toString")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "toString" }),
        }),
      );

      expect(addDependency(graph, "S1", "T1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT" }),
        }),
      );

      expect(addDependency(graph, "T1", "T1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "SELF_REFERENCE" }),
        }),
      );

      expect(addDependency(graph, "T2", "T1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "DUPLICATE_EDGE" }),
        }),
      );

      // Transitive cycle: T1 depends on T3 closes T1 -> T2 -> T3 -> T1 in G_prec
      const cycleRes = addDependency(graph, "T1", "T3");
      expect(cycleRes.ok).toBe(false);
      if (!cycleRes.ok) {
        expect(cycleRes.error.code).toBe("G_PREC_CYCLE");
        expect(cycleRes.error.cycle).toBeDefined();
        expect(cycleRes.error.cycle?.steps.length).toBe(3);
      }
    });
  });

  describe("addFulfills & removeFulfills", () => {
    it("adds and removes fulfills edges and enforces G_PREC_CYCLE before CONTAINMENT_INCONSISTENCY", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_OPEN", { status: "todo" }),
          makeTask("T_DONE", { status: "done" }),
          makeTask("T_CYCLE", { status: "todo" }),
        ],
        deliverables: [
          makeDeliverable("D_PLAN", { status: "planned" }),
          makeDeliverable("D_DONE", { status: "done" }),
        ],
        edges: {
          // T_CYCLE depends on D_DONE (D_DONE -> T_CYCLE in G_prec)
          // Adding fulfills(T_CYCLE, D_DONE) creates BOTH G_PREC_CYCLE and CONTAINMENT_INCONSISTENCY
          depends_on: [{ from_id: "T_CYCLE", to_id: "D_DONE" }],
        },
      });

      const added = addFulfills(graph, "T_OPEN", "D_PLAN");
      expect(added.ok).toBe(true);
      if (!added.ok) {
        return;
      }
      expect(added.value.graph.edges.fulfills).toEqual([
        { task_id: "T_OPEN", deliverable_id: "D_PLAN" },
      ]);

      // Duplicate rejected
      expect(addFulfills(added.value.graph, "T_OPEN", "D_PLAN")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "DUPLICATE_EDGE" }),
        }),
      );

      // Wrong endpoint types rejected
      expect(addFulfills(graph, "D_PLAN", "T_OPEN")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT" }),
        }),
      );

      // G_PREC_CYCLE must take precedence over CONTAINMENT_INCONSISTENCY
      const cycleBeforeContainment = addFulfills(graph, "T_CYCLE", "D_DONE");
      expect(cycleBeforeContainment.ok).toBe(false);
      if (!cycleBeforeContainment.ok) {
        expect(cycleBeforeContainment.error.code).toBe("G_PREC_CYCLE");
        expect(cycleBeforeContainment.error.cycle).toBeDefined();
      }

      // Unresolved task fulfilling done deliverable (without cycle) -> CONTAINMENT_INCONSISTENCY
      expect(addFulfills(graph, "T_OPEN", "D_DONE")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "CONTAINMENT_INCONSISTENCY" }),
        }),
      );

      // Resolved task fulfilling done deliverable -> allowed
      const resolvedOk = addFulfills(graph, "T_DONE", "D_DONE");
      expect(resolvedOk.ok).toBe(true);

      // 1-step inherited-blocking self-loop: D_SELF depends_on T_DELIVERY (delivery task),
      // so fulfilling D_SELF with T_DELIVERY makes T_DELIVERY inherit itself as a blocker
      const selfLoopGraph = buildTestGraph({
        deliverables: [makeDeliverable("D_SELF")],
        tasks: [makeTask("T_DELIVERY", { execution_type: "vendor" })],
        edges: {
          depends_on: [{ from_id: "D_SELF", to_id: "T_DELIVERY" }],
        },
      });
      const selfLoopRes = addFulfills(selfLoopGraph, "T_DELIVERY", "D_SELF");
      expect(selfLoopRes.ok).toBe(false);
      if (!selfLoopRes.ok) {
        expect(selfLoopRes.error.code).toBe("G_PREC_CYCLE");
        expect(selfLoopRes.error.cycle).toBeDefined();
        expect(selfLoopRes.error.cycle?.steps).toHaveLength(1);
      }

      // Remove fulfills
      const removed = removeFulfills(added.value.graph, "T_OPEN", "D_PLAN");
      expect(removed.ok).toBe(true);
      if (removed.ok) {
        expect(removed.value.graph.edges.fulfills).toEqual([]);
      }
      // Idempotent remove
      const removedAgain = removeFulfills(graph, "T_OPEN", "D_PLAN");
      expect(removedAgain.ok).toBe(true);
      if (removedAgain.ok) {
        expect(removedAgain.value.graph).toBe(graph);
      }
    });
  });

  describe("addAdvances & removeAdvances", () => {
    it("adds and removes advances edges and validates endpoints, duplicates, and G_prec cycles", () => {
      const graph = buildTestGraph({
        tasks: [makeTask("T1"), makeTask("T_WAIT_G")],
        gates: [makeGate("G1")],
        deliverables: [makeDeliverable("D1")],
        edges: {
          // T_WAIT_G depends on G1 (G1 -> T_WAIT_G in G_prec); advancing G1 adds T_WAIT_G -> G1
          depends_on: [{ from_id: "T_WAIT_G", to_id: "G1" }],
        },
      });

      const added = addAdvances(graph, "T1", "G1");
      expect(added.ok).toBe(true);
      if (!added.ok) {
        return;
      }
      expect(added.value.graph.edges.advances).toEqual([{ task_id: "T1", gate_id: "G1" }]);

      expect(addAdvances(added.value.graph, "T1", "G1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "DUPLICATE_EDGE" }),
        }),
      );

      expect(addAdvances(graph, "D1", "G1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT" }),
        }),
      );

      expect(addAdvances(graph, "T1", "G_MISSING")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "G_MISSING" }),
        }),
      );

      // Direct G_PREC_CYCLE on addAdvances
      const cycleRes = addAdvances(graph, "T_WAIT_G", "G1");
      expect(cycleRes.ok).toBe(false);
      if (!cycleRes.ok) {
        expect(cycleRes.error.code).toBe("G_PREC_CYCLE");
        expect(cycleRes.error.cycle).toBeDefined();
        expect(cycleRes.error.cycle?.steps.length).toBe(2);
      }

      const removed = removeAdvances(added.value.graph, "T1", "G1");
      expect(removed.ok).toBe(true);
      if (removed.ok) {
        expect(removed.value.graph.edges.advances).toEqual([]);
      }

      const removedAgain = removeAdvances(graph, "T1", "G1");
      expect(removedAgain.ok).toBe(true);
      if (removedAgain.ok) {
        expect(removedAgain.value.graph).toBe(graph);
      }
    });
  });

  describe("addInSpace & removeInSpace", () => {
    it("links Deliverables and Tasks to Spaces, rejects invalid endpoints and duplicates, and removes cleanly", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1"), makeSpace("S2")],
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T1")],
        gates: [makeGate("G1")],
        bundles: [makeBundle("B1")],
        contacts: [makeContact("C1")],
      });

      const dAdded = addInSpace(graph, "D1", "S1");
      expect(dAdded.ok).toBe(true);
      if (!dAdded.ok) {
        return;
      }

      const tAdded = addInSpace(dAdded.value.graph, "T1", "S1");
      expect(tAdded.ok).toBe(true);
      if (!tAdded.ok) {
        return;
      }
      expect(tAdded.value.graph.edges.in_space).toEqual([
        { entity_id: "D1", space_id: "S1" },
        { entity_id: "T1", space_id: "S1" },
      ]);

      expect(addInSpace(tAdded.value.graph, "D1", "S1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "DUPLICATE_EDGE" }),
        }),
      );

      expect(addInSpace(graph, "MISSING", "S1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "MISSING" }),
        }),
      );

      expect(addInSpace(graph, "D1", "S_MISSING")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "S_MISSING" }),
        }),
      );

      for (const badEntity of ["G1", "S2", "B1", "C1"]) {
        expect(addInSpace(graph, badEntity, "S1")).toEqual(
          expect.objectContaining({
            ok: false,
            error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT" }),
          }),
        );
      }

      expect(addInSpace(graph, "D1", "T1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT" }),
        }),
      );

      const removed = removeInSpace(tAdded.value.graph, "D1", "S1");
      expect(removed.ok).toBe(true);
      if (removed.ok) {
        expect(removed.value.graph.edges.in_space).toEqual([{ entity_id: "T1", space_id: "S1" }]);
      }

      const removedAgain = removeInSpace(graph, "D1", "S1");
      expect(removedAgain.ok).toBe(true);
      if (removedAgain.ok) {
        expect(removedAgain.value.graph).toBe(graph);
      }
    });
  });

  describe("addInBundle & removeInBundle", () => {
    it("links Deliverables and Tasks to Bundles, strictly rejects Gates and non-bundles, and removes cleanly", () => {
      const graph = buildTestGraph({
        bundles: [makeBundle("B1"), makeBundle("B2")],
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T1")],
        gates: [makeGate("G1")],
        spaces: [makeSpace("S1")],
        contacts: [makeContact("C1")],
      });

      const dAdded = addInBundle(graph, "D1", "B1");
      expect(dAdded.ok).toBe(true);
      if (!dAdded.ok) {
        return;
      }

      const tAdded = addInBundle(dAdded.value.graph, "T1", "B1");
      expect(tAdded.ok).toBe(true);
      if (!tAdded.ok) {
        return;
      }

      expect(addInBundle(tAdded.value.graph, "T1", "B1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "DUPLICATE_EDGE" }),
        }),
      );

      // Strictly rejects Gate, Space, Bundle, Contact
      for (const badEntity of ["G1", "S1", "B2", "C1"]) {
        expect(addInBundle(graph, badEntity, "B1")).toEqual(
          expect.objectContaining({
            ok: false,
            error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT" }),
          }),
        );
      }

      expect(addInBundle(graph, "D1", "S1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT" }),
        }),
      );

      expect(addInBundle(graph, "MISSING", "B1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "MISSING" }),
        }),
      );

      expect(addInBundle(graph, "D1", "B_MISSING")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "B_MISSING" }),
        }),
      );

      const removed = removeInBundle(tAdded.value.graph, "D1", "B1");
      expect(removed.ok).toBe(true);
      if (removed.ok) {
        expect(removed.value.graph.edges.in_bundle).toEqual([{ entity_id: "T1", bundle_id: "B1" }]);
      }

      const removedAgain = removeInBundle(graph, "D1", "B1");
      expect(removedAgain.ok).toBe(true);
      if (removedAgain.ok) {
        expect(removedAgain.value.graph).toBe(graph);
      }
    });
  });

  describe("addHasContact, updateBundleContactRole & removeHasContact", () => {
    it("links Contacts to Gate, Task, and Bundle with role rules and supports role updates", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        tasks: [makeTask("T1")],
        bundles: [makeBundle("B1")],
        contacts: [makeContact("C1"), makeContact("C2")],
      });

      // Gate & Task with omitted/null role
      const gateLink = addHasContact(graph, "G1", "C1");
      expect(gateLink.ok).toBe(true);
      if (!gateLink.ok) {
        return;
      }
      expect(gateLink.value.graph.edges.has_contact).toEqual([
        { entity_id: "G1", contact_id: "C1", role: null },
      ]);

      const taskLink = addHasContact(gateLink.value.graph, "T1", "C1", null);
      expect(taskLink.ok).toBe(true);
      if (!taskLink.ok) {
        return;
      }

      // Bundle with candidate role
      const bundleLink = addHasContact(taskLink.value.graph, "B1", "C1", "candidate");
      expect(bundleLink.ok).toBe(true);
      if (!bundleLink.ok) {
        return;
      }

      // Update bundle contact role candidate -> selected -> null
      const selected = updateBundleContactRole(bundleLink.value.graph, "B1", "C1", "selected");
      expect(selected.ok).toBe(true);
      if (!selected.ok) {
        return;
      }
      expect(
        selected.value.graph.edges.has_contact.find(
          (e) => e.entity_id === "B1" && e.contact_id === "C1",
        )?.role,
      ).toBe("selected");

      // Idempotent update with same role
      const sameRole = updateBundleContactRole(selected.value.graph, "B1", "C1", "selected");
      expect(sameRole.ok).toBe(true);
      if (sameRole.ok) {
        expect(sameRole.value.graph).toBe(selected.value.graph);
      }

      const clearedRole = updateBundleContactRole(selected.value.graph, "B1", "C1", null);
      expect(clearedRole.ok).toBe(true);
      if (!clearedRole.ok) {
        return;
      }
      expect(
        clearedRole.value.graph.edges.has_contact.find(
          (e) => e.entity_id === "B1" && e.contact_id === "C1",
        )?.role,
      ).toBeNull();

      // Remove contact link
      const removed = removeHasContact(clearedRole.value.graph, "B1", "C1");
      expect(removed.ok).toBe(true);
      if (removed.ok) {
        expect(removed.value.graph.edges.has_contact).toHaveLength(2);
      }

      // Idempotent remove
      const removedAgain = removeHasContact(graph, "B1", "C1");
      expect(removedAgain.ok).toBe(true);
      if (removedAgain.ok) {
        expect(removedAgain.value.graph).toBe(graph);
      }
    });

    it("rejects non-null roles on Task/Gate, invalid roles, bad endpoints, duplicates, and missing links", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        deliverables: [makeDeliverable("D1")],
        gates: [makeGate("G1")],
        tasks: [makeTask("T1")],
        bundles: [makeBundle("B1")],
        contacts: [makeContact("C1"), makeContact("C2")],
        edges: {
          has_contact: [{ entity_id: "B1", contact_id: "C1", role: "candidate" }],
        },
      });

      // Non-null role on Gate or Task -> INVALID_FIELD
      expect(addHasContact(graph, "G1", "C1", "candidate")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD", entity_id: "G1" }),
        }),
      );

      expect(addHasContact(graph, "T1", "C1", "selected")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD", entity_id: "T1" }),
        }),
      );

      // Invalid role enum
      expect(addHasContact(graph, "B1", "C2", "winner" as unknown as BundleContactRole)).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      // Duplicate pair
      expect(addHasContact(graph, "B1", "C1", "rejected")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "DUPLICATE_EDGE" }),
        }),
      );

      // Missing endpoints
      expect(addHasContact(graph, "MISSING", "C1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "MISSING" }),
        }),
      );
      expect(addHasContact(graph, "B1", "C_MISSING")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "C_MISSING" }),
        }),
      );

      // Wrong endpoint types
      for (const badEntity of ["S1", "D1", "C2"]) {
        expect(addHasContact(graph, badEntity, "C1")).toEqual(
          expect.objectContaining({
            ok: false,
            error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT" }),
          }),
        );
      }
      expect(addHasContact(graph, "B1", "T1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT" }),
        }),
      );

      // updateBundleContactRole validation errors
      expect(updateBundleContactRole(graph, "B_MISSING", "C1", "selected")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "B_MISSING" }),
        }),
      );
      expect(updateBundleContactRole(graph, "T1", "C1", "selected")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT" }),
        }),
      );
      expect(updateBundleContactRole(graph, "B1", "C_MISSING", "selected")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "C_MISSING" }),
        }),
      );
      expect(updateBundleContactRole(graph, "B1", "T1", "selected")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT" }),
        }),
      );
      expect(
        updateBundleContactRole(graph, "B1", "C1", "invalid" as unknown as BundleContactRole),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );
      expect(updateBundleContactRole(graph, "B1", "C2", "rejected")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "B1" }),
        }),
      );
    });
  });

  describe("AC-2: addTargets, removeTargets, and Fixture in_space exclusion", () => {
    it("adds and idempotently removes Deliverable -> Fixture targets edges", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        deliverables: [makeDeliverable("D1")],
        fixtures: [makeFixture("FX1", "S1")],
      });

      const added = addTargets(graph, "D1", "FX1");
      expect(added.ok).toBe(true);
      if (!added.ok) return;
      expect(added.value.graph.edges.targets).toEqual([{ entity_id: "D1", fixture_id: "FX1" }]);
      expect(graph.edges.targets).toEqual([]);

      // Duplicate rejected
      expect(addTargets(added.value.graph, "D1", "FX1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "DUPLICATE_EDGE", entity_id: "D1" }),
        }),
      );

      const removed = removeTargets(added.value.graph, "D1", "FX1");
      expect(removed.ok).toBe(true);
      if (!removed.ok) return;
      expect(removed.value.graph.edges.targets).toEqual([]);

      // Idempotent remove
      const removedAgain = removeTargets(removed.value.graph, "D1", "FX1");
      expect(removedAgain.ok).toBe(true);
      if (removedAgain.ok) {
        expect(removedAgain.value.graph).toBe(removed.value.graph);
      }
    });

    it("rejects missing or wrong-type targets endpoints and rejects Fixture in addInSpace", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T1")],
        fixtures: [makeFixture("FX1", "S1")],
      });

      expect(addTargets(graph, "D_MISSING", "FX1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "D_MISSING" }),
        }),
      );
      expect(addTargets(graph, "D1", "FX_MISSING")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "FX_MISSING" }),
        }),
      );
      expect(addTargets(graph, "D1", "S1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT", entity_id: "S1" }),
        }),
      );
      expect(addTargets(graph, "S1", "FX1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT", entity_id: "S1" }),
        }),
      );

      // Canonical room membership for Fixture is Fixture.space_id, never edges.in_space
      expect(addInSpace(graph, "FX1", "S1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT", entity_id: "FX1" }),
        }),
      );
    });

    it("AC-3: allows standalone Task -> Fixture TARGETS and enforces mutual exclusion with FULFILLS", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        deliverables: [makeDeliverable("D1")],
        fixtures: [makeFixture("FX1", "S1"), makeFixture("FX2", "S1")],
        tasks: [makeTask("T_STANDALONE"), makeTask("T_FULFILLING")],
        edges: {
          fulfills: [{ task_id: "T_FULFILLING", deliverable_id: "D1" }],
        },
      });

      const t1 = addTargets(graph, "T_STANDALONE", "FX1");
      expect(t1.ok).toBe(true);
      if (!t1.ok) return;
      const t2 = addTargets(t1.value.graph, "T_STANDALONE", "FX2");
      expect(t2.ok).toBe(true);
      if (!t2.ok) return;
      expect(t2.value.graph.edges.targets).toEqual([
        { entity_id: "T_STANDALONE", fixture_id: "FX1" },
        { entity_id: "T_STANDALONE", fixture_id: "FX2" },
      ]);

      // Task with >= 1 FULFILLS edge cannot add TARGETS
      expect(addTargets(graph, "T_FULFILLING", "FX1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({
            code: "INVALID_EDGE_ENDPOINT",
            entity_id: "T_FULFILLING",
            message:
              "Tasks linked to a renovation deliverable reach fixtures through that deliverable.",
          }),
        }),
      );

      // Task with >= 1 TARGETS edge cannot add FULFILLS
      expect(addFulfills(t1.value.graph, "T_STANDALONE", "D1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({
            code: "INVALID_EDGE_ENDPOINT",
            entity_id: "T_STANDALONE",
            message:
              "Remove direct fixture links before linking this task to a renovation deliverable.",
          }),
        }),
      );

      // Removing TARGETS allows subsequent FULFILLS
      const unlinked = removeTargets(t1.value.graph, "T_STANDALONE", "FX1");
      expect(unlinked.ok).toBe(true);
      if (!unlinked.ok) return;
      expect(addFulfills(unlinked.value.graph, "T_STANDALONE", "D1").ok).toBe(true);
    });

    it("AC-2: rejects FULFILLS, ADVANCES, and incoming DEPENDS_ON on recurring tasks while allowing outgoing DEPENDS_ON", () => {
      const rule = { mode: "after_completion" as const, interval: 1, unit: "month" as const };
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        deliverables: [makeDeliverable("D1")],
        tasks: [
          makeTask("T_REC", { recurrence: rule }),
          makeTask("T_REC_2", { recurrence: rule }),
          makeTask("T_PLAIN"),
        ],
      });

      expect(addFulfills(graph, "T_REC", "D1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "RECURRING_TASK_GRAPH_CONFLICT" }),
        }),
      );
      expect(addAdvances(graph, "T_REC", "G1")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "RECURRING_TASK_GRAPH_CONFLICT" }),
        }),
      );
      expect(addDependency(graph, "T_PLAIN", "T_REC")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "RECURRING_TASK_GRAPH_CONFLICT" }),
        }),
      );
      expect(addDependency(graph, "D1", "T_REC")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "RECURRING_TASK_GRAPH_CONFLICT" }),
        }),
      );
      expect(addDependency(graph, "T_REC", "T_REC_2")).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "RECURRING_TASK_GRAPH_CONFLICT" }),
        }),
      );

      // Outgoing DEPENDS_ON to non-recurring prerequisites is allowed
      expect(addDependency(graph, "T_REC", "G1").ok).toBe(true);
      expect(addDependency(graph, "T_REC", "D1").ok).toBe(true);
      expect(addDependency(graph, "T_REC", "T_PLAIN").ok).toBe(true);
    });
  });
});

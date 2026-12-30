import { describe, expect, it } from "vitest";
import {
  buildTestGraph,
  createSyntheticDomainModelGraph,
  makeBundle,
  makeContact,
  makeDeliverable,
  makeGate,
  makeSpace,
  makeTask,
} from "../../test/domainFixtures";
import type { CasaOpsGraph } from "../types";
import { checkCandidateEdge } from "./candidateEdge";

describe("checkCandidateEdge", () => {
  describe("Step 1: existence and endpoint type compatibility", () => {
    it("returns ENTITY_NOT_FOUND with invalid_endpoint when either endpoint is missing", () => {
      const graph = buildTestGraph({
        tasks: [makeTask("T1")],
        deliverables: [makeDeliverable("D1")],
        gates: [makeGate("G1")],
        spaces: [makeSpace("S1")],
      });

      const cases = [
        checkCandidateEdge(graph, { type: "depends_on", from_id: "MISSING", to_id: "T1" }),
        checkCandidateEdge(graph, { type: "depends_on", from_id: "T1", to_id: "MISSING" }),
        checkCandidateEdge(graph, { type: "fulfills", task_id: "MISSING", deliverable_id: "D1" }),
        checkCandidateEdge(graph, { type: "fulfills", task_id: "T1", deliverable_id: "MISSING" }),
        checkCandidateEdge(graph, { type: "advances", task_id: "MISSING", gate_id: "G1" }),
        checkCandidateEdge(graph, { type: "advances", task_id: "T1", gate_id: "MISSING" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "MISSING", parent_id: "S1" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "S1", parent_id: "MISSING" }),
      ];

      for (const result of cases) {
        expect(result.allowed).toBe(false);
        if (!result.allowed) {
          expect(result.code).toBe("ENTITY_NOT_FOUND");
          expect(result.direction_hint).toBe("invalid_endpoint");
          expect(result.message.length).toBeGreaterThan(0);
        }
      }
    });

    it("rejects incompatible endpoint types with INVALID_EDGE_ENDPOINT", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        gates: [makeGate("G1")],
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T1")],
        bundles: [makeBundle("B1")],
        contacts: [makeContact("C1")],
      });

      const invalidCases = [
        // depends_on requires blockable endpoints
        checkCandidateEdge(graph, { type: "depends_on", from_id: "S1", to_id: "T1" }),
        checkCandidateEdge(graph, { type: "depends_on", from_id: "T1", to_id: "B1" }),
        checkCandidateEdge(graph, { type: "depends_on", from_id: "C1", to_id: "C1" }),
        // fulfills requires task -> deliverable
        checkCandidateEdge(graph, { type: "fulfills", task_id: "G1", deliverable_id: "D1" }),
        checkCandidateEdge(graph, { type: "fulfills", task_id: "T1", deliverable_id: "T1" }),
        checkCandidateEdge(graph, { type: "fulfills", task_id: "D1", deliverable_id: "T1" }),
        // advances requires task -> gate
        checkCandidateEdge(graph, { type: "advances", task_id: "D1", gate_id: "G1" }),
        checkCandidateEdge(graph, { type: "advances", task_id: "T1", gate_id: "D1" }),
        checkCandidateEdge(graph, { type: "advances", task_id: "G1", gate_id: "T1" }),
        // parent_of requires same forest type (space | task | gate)
        checkCandidateEdge(graph, { type: "parent_of", child_id: "D1", parent_id: "D1" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "B1", parent_id: "B1" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "C1", parent_id: "S1" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "S1", parent_id: "T1" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "T1", parent_id: "G1" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "G1", parent_id: "S1" }),
      ];

      for (const result of invalidCases) {
        expect(result.allowed).toBe(false);
        if (!result.allowed) {
          expect(result.code).toBe("INVALID_EDGE_ENDPOINT");
          expect(result.direction_hint).toBe("invalid_endpoint");
        }
      }
    });

    it("allows valid compatible endpoints across blockable and forest types", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1"), makeSpace("S2")],
        gates: [makeGate("G1"), makeGate("G2")],
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T1"), makeTask("T2")],
      });

      expect(checkCandidateEdge(graph, { type: "depends_on", from_id: "D1", to_id: "G1" })).toEqual(
        { allowed: true },
      );
      expect(checkCandidateEdge(graph, { type: "depends_on", from_id: "G1", to_id: "T1" })).toEqual(
        { allowed: true },
      );
      expect(
        checkCandidateEdge(graph, { type: "fulfills", task_id: "T1", deliverable_id: "D1" }),
      ).toEqual({ allowed: true });
      expect(checkCandidateEdge(graph, { type: "advances", task_id: "T1", gate_id: "G1" })).toEqual(
        { allowed: true },
      );
      expect(
        checkCandidateEdge(graph, { type: "parent_of", child_id: "S2", parent_id: "S1" }),
      ).toEqual({ allowed: true });
      expect(
        checkCandidateEdge(graph, { type: "parent_of", child_id: "T2", parent_id: "T1" }),
      ).toEqual({ allowed: true });
      expect(
        checkCandidateEdge(graph, { type: "parent_of", child_id: "G2", parent_id: "G1" }),
      ).toEqual({ allowed: true });
    });
  });

  describe("Step 2: self-reference", () => {
    it("rejects self-referencing depends_on and parent_of edges", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        gates: [makeGate("G1")],
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T1")],
      });

      const selfCases = [
        checkCandidateEdge(graph, { type: "depends_on", from_id: "T1", to_id: "T1" }),
        checkCandidateEdge(graph, { type: "depends_on", from_id: "D1", to_id: "D1" }),
        checkCandidateEdge(graph, { type: "depends_on", from_id: "G1", to_id: "G1" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "S1", parent_id: "S1" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "T1", parent_id: "T1" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "G1", parent_id: "G1" }),
      ];

      for (const result of selfCases) {
        expect(result.allowed).toBe(false);
        if (!result.allowed) {
          expect(result.code).toBe("SELF_REFERENCE");
          expect(result.direction_hint).toBe("self_reference");
        }
      }
    });
  });

  describe("Step 3: duplicate edge or same existing parent", () => {
    it("rejects duplicate depends_on, fulfills, advances, and existing parent_of links", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1"), makeSpace("S2", { parent_id: "S1" })],
        gates: [makeGate("G1"), makeGate("G2", { parent_id: "G1" })],
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T1"), makeTask("T2", { parent_id: "T1" })],
        edges: {
          depends_on: [{ from_id: "D1", to_id: "G1" }],
          fulfills: [{ task_id: "T1", deliverable_id: "D1" }],
          advances: [{ task_id: "T2", gate_id: "G2" }],
        },
      });

      const duplicateCases = [
        checkCandidateEdge(graph, { type: "depends_on", from_id: "D1", to_id: "G1" }),
        checkCandidateEdge(graph, { type: "fulfills", task_id: "T1", deliverable_id: "D1" }),
        checkCandidateEdge(graph, { type: "advances", task_id: "T2", gate_id: "G2" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "S2", parent_id: "S1" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "T2", parent_id: "T1" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "G2", parent_id: "G1" }),
      ];

      for (const result of duplicateCases) {
        expect(result.allowed).toBe(false);
        if (!result.allowed) {
          expect(result.code).toBe("DUPLICATE_EDGE");
          expect(result.direction_hint).toBe("duplicate");
        }
      }
    });
  });

  describe("Step 4: forest acyclicity on parent_of", () => {
    it("rejects direct and multi-hop ancestor cycles in Space, Task, and Gate forests", () => {
      const graph = buildTestGraph({
        spaces: [
          makeSpace("S1"),
          makeSpace("S2", { parent_id: "S1" }),
          makeSpace("S3", { parent_id: "S2" }),
        ],
        tasks: [
          makeTask("T1"),
          makeTask("T2", { parent_id: "T1" }),
          makeTask("T3", { parent_id: "T2" }),
        ],
        gates: [
          makeGate("G1"),
          makeGate("G2", { parent_id: "G1" }),
          makeGate("G3", { parent_id: "G2" }),
        ],
      });

      const spaceResult = checkCandidateEdge(graph, {
        type: "parent_of",
        child_id: "S1",
        parent_id: "S3",
      });
      expect(spaceResult.allowed).toBe(false);
      if (!spaceResult.allowed) {
        expect(spaceResult.code).toBe("FOREST_CYCLE");
        expect(spaceResult.direction_hint).toBe("already_ancestor");
        expect(spaceResult.cycle_node_ids).toEqual(["S1", "S3", "S2", "S1"]);
        expect(spaceResult.precedence_pair).toBeUndefined();
        expect(spaceResult.cycle).toBeUndefined();
      }

      const taskResult = checkCandidateEdge(graph, {
        type: "parent_of",
        child_id: "T1",
        parent_id: "T2",
      });
      expect(taskResult.allowed).toBe(false);
      if (!taskResult.allowed) {
        expect(taskResult.code).toBe("FOREST_CYCLE");
        expect(taskResult.direction_hint).toBe("already_ancestor");
        expect(taskResult.cycle_node_ids).toEqual(["T1", "T2", "T1"]);
        expect(taskResult.precedence_pair).toBeUndefined();
      }

      const gateResult = checkCandidateEdge(graph, {
        type: "parent_of",
        child_id: "G1",
        parent_id: "G3",
      });
      expect(gateResult.allowed).toBe(false);
      if (!gateResult.allowed) {
        expect(gateResult.code).toBe("FOREST_CYCLE");
        expect(gateResult.direction_hint).toBe("already_ancestor");
        expect(gateResult.cycle_node_ids).toEqual(["G1", "G3", "G2", "G1"]);
        expect(gateResult.precedence_pair).toBeUndefined();
      }
    });

    it("allows valid Space reparenting to a non-descendant space", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1"), makeSpace("S2", { parent_id: "S1" }), makeSpace("S3")],
      });

      expect(
        checkCandidateEdge(graph, { type: "parent_of", child_id: "S2", parent_id: "S3" }),
      ).toEqual({ allowed: true });
    });
  });

  describe("Step 5: G_prec acyclicity truth table", () => {
    it("Row 1: depends_on(from, to) rejects direct and transitive from ~> to with already_blocks_target", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1")],
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T1"), makeTask("T2")],
        edges: {
          depends_on: [
            { from_id: "T2", to_id: "T1" },
            { from_id: "G1", to_id: "D1" },
          ],
          fulfills: [{ task_id: "T1", deliverable_id: "D1" }],
        },
      });

      // Direct reverse depends_on: T1 -> T2 exists, adding T1 depends_on T2 closes cycle
      const direct = checkCandidateEdge(graph, {
        type: "depends_on",
        from_id: "T1",
        to_id: "T2",
      });
      expect(direct.allowed).toBe(false);
      if (!direct.allowed) {
        expect(direct.code).toBe("G_PREC_CYCLE");
        expect(direct.direction_hint).toBe("already_blocks_target");
        expect(direct.precedence_pair).toEqual({ earlier_id: "T1", later_id: "T2" });
        expect(direct.cycle?.steps.length).toBeGreaterThanOrEqual(2);
      }

      // Transitive path: T1 -> D1 -> G1 exists, adding T1 depends_on G1 closes cycle
      const transitive = checkCandidateEdge(graph, {
        type: "depends_on",
        from_id: "T1",
        to_id: "G1",
      });
      expect(transitive.allowed).toBe(false);
      if (!transitive.allowed) {
        expect(transitive.code).toBe("G_PREC_CYCLE");
        expect(transitive.direction_hint).toBe("already_blocks_target");
        expect(transitive.precedence_pair).toEqual({ earlier_id: "T1", later_id: "G1" });
        expect(transitive.cycle).toBeDefined();
      }
    });

    it("Row 1 (inherited): depends_on(from, to) rejects when Z in Inherit(from) reaches to", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G_OUT")],
        deliverables: [makeDeliverable("D_PARENT")],
        tasks: [
          makeTask("T_FULFILL"),
          makeTask("T_PARENT"),
          makeTask("T_SUB", { parent_id: "T_PARENT" }),
        ],
        edges: {
          fulfills: [{ task_id: "T_FULFILL", deliverable_id: "D_PARENT" }],
          depends_on: [
            { from_id: "G_OUT", to_id: "T_FULFILL" },
            { from_id: "G_OUT", to_id: "T_SUB" },
          ],
        },
      });

      const viaDeliverable = checkCandidateEdge(graph, {
        type: "depends_on",
        from_id: "D_PARENT",
        to_id: "G_OUT",
      });
      expect(viaDeliverable.allowed).toBe(false);
      if (!viaDeliverable.allowed) {
        expect(viaDeliverable.code).toBe("G_PREC_CYCLE");
        expect(viaDeliverable.direction_hint).toBe("already_blocks_target");
        expect(viaDeliverable.precedence_pair).toEqual({
          earlier_id: "D_PARENT",
          later_id: "G_OUT",
        });
        expect(viaDeliverable.cycle?.hint_code).toBe("use_depends_on_instead_of_fulfills");
      }

      const viaSubtask = checkCandidateEdge(graph, {
        type: "depends_on",
        from_id: "T_PARENT",
        to_id: "G_OUT",
      });
      expect(viaSubtask.allowed).toBe(false);
      if (!viaSubtask.allowed) {
        expect(viaSubtask.code).toBe("G_PREC_CYCLE");
        expect(viaSubtask.direction_hint).toBe("already_blocks_target");
        expect(viaSubtask.precedence_pair).toEqual({
          earlier_id: "T_PARENT",
          later_id: "G_OUT",
        });
        expect(viaSubtask.cycle?.hint_code).toBe("use_depends_on_instead_of_parent_of");
      }
    });

    it("Row 2: fulfills(T, D) when D ~> T returns waits_on_target with { earlier_id: D, later_id: T }", () => {
      const graph = buildTestGraph({
        deliverables: [makeDeliverable("D1")],
        tasks: [
          makeTask("T_DIRECT"),
          makeTask("T_PARENT"),
          makeTask("T_CHILD", { parent_id: "T_PARENT" }),
        ],
        edges: {
          depends_on: [
            { from_id: "T_DIRECT", to_id: "D1" },
            { from_id: "T_PARENT", to_id: "D1" },
          ],
        },
      });

      // Direct: D1 -> T_DIRECT
      const direct = checkCandidateEdge(graph, {
        type: "fulfills",
        task_id: "T_DIRECT",
        deliverable_id: "D1",
      });
      expect(direct.allowed).toBe(false);
      if (!direct.allowed) {
        expect(direct.code).toBe("G_PREC_CYCLE");
        expect(direct.direction_hint).toBe("waits_on_target");
        expect(direct.precedence_pair).toEqual({ earlier_id: "D1", later_id: "T_DIRECT" });
        expect(direct.cycle?.steps.some((s) => s.relation === "fulfills")).toBe(true);
      }

      // Inherited via parent task: D1 -[inherited_blocking via T_PARENT]-> T_CHILD
      const inherited = checkCandidateEdge(graph, {
        type: "fulfills",
        task_id: "T_CHILD",
        deliverable_id: "D1",
      });
      expect(inherited.allowed).toBe(false);
      if (!inherited.allowed) {
        expect(inherited.code).toBe("G_PREC_CYCLE");
        expect(inherited.direction_hint).toBe("waits_on_target");
        expect(inherited.precedence_pair).toEqual({ earlier_id: "D1", later_id: "T_CHILD" });
        expect(inherited.cycle?.steps.some((s) => s.relation === "fulfills")).toBe(true);
      }
    });

    it("Row 3: fulfills(T, D) with blocking inheritance conflict returns already_blocks_target with { earlier_id: T, later_id: D }", () => {
      // Case 3a: 1-step self-loop T -> T via [D] when D --DEPENDS_ON--> T
      const directDepGraph = buildTestGraph({
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T1")],
        edges: {
          depends_on: [{ from_id: "D1", to_id: "T1" }],
        },
      });
      const selfLoopDirect = checkCandidateEdge(directDepGraph, {
        type: "fulfills",
        task_id: "T1",
        deliverable_id: "D1",
      });
      expect(selfLoopDirect.allowed).toBe(false);
      if (!selfLoopDirect.allowed) {
        expect(selfLoopDirect.code).toBe("G_PREC_CYCLE");
        expect(selfLoopDirect.direction_hint).toBe("already_blocks_target");
        expect(selfLoopDirect.precedence_pair).toEqual({ earlier_id: "T1", later_id: "D1" });
        expect(selfLoopDirect.cycle?.steps).toEqual([
          {
            from_id: "T1",
            to_id: "T1",
            relation: "inherited_blocking",
            via_path: ["D1"],
          },
        ]);
      }

      // Case 3b: 1-step self-loop Sub -> Sub via [D, T] when D --DEPENDS_ON--> Sub
      const subtaskDepGraph = buildTestGraph({
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T1"), makeTask("T_SUB", { parent_id: "T1" })],
        edges: {
          depends_on: [{ from_id: "D1", to_id: "T_SUB" }],
        },
      });
      const selfLoopSubtask = checkCandidateEdge(subtaskDepGraph, {
        type: "fulfills",
        task_id: "T1",
        deliverable_id: "D1",
      });
      expect(selfLoopSubtask.allowed).toBe(false);
      if (!selfLoopSubtask.allowed) {
        expect(selfLoopSubtask.code).toBe("G_PREC_CYCLE");
        expect(selfLoopSubtask.direction_hint).toBe("already_blocks_target");
        expect(selfLoopSubtask.precedence_pair).toEqual({ earlier_id: "T1", later_id: "D1" });
        expect(selfLoopSubtask.cycle?.steps).toEqual([
          {
            from_id: "T_SUB",
            to_id: "T_SUB",
            relation: "inherited_blocking",
            via_path: ["D1", "T1"],
          },
        ]);
      }

      // Case 3c: Multi-hop Z in Inherit(T) reaches Y where D --DEPENDS_ON--> Y
      const transitiveGraph = buildTestGraph({
        deliverables: [makeDeliverable("D1")],
        gates: [makeGate("G_MID")],
        tasks: [makeTask("T1"), makeTask("T_SUB", { parent_id: "T1" })],
        edges: {
          depends_on: [
            { from_id: "G_MID", to_id: "T_SUB" },
            { from_id: "D1", to_id: "G_MID" },
          ],
        },
      });
      const transitiveConflict = checkCandidateEdge(transitiveGraph, {
        type: "fulfills",
        task_id: "T1",
        deliverable_id: "D1",
      });
      expect(transitiveConflict.allowed).toBe(false);
      if (!transitiveConflict.allowed) {
        expect(transitiveConflict.code).toBe("G_PREC_CYCLE");
        expect(transitiveConflict.direction_hint).toBe("already_blocks_target");
        expect(transitiveConflict.precedence_pair).toEqual({ earlier_id: "T1", later_id: "D1" });
        expect(
          transitiveConflict.cycle?.steps.some((s) => s.relation === "inherited_blocking"),
        ).toBe(true);
      }
    });

    it("Row 4: advances(T, G) when G ~> T returns waits_on_target with { earlier_id: G, later_id: T }", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G1"), makeGate("G2")],
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T_DIRECT"), makeTask("T_INHERITED"), makeTask("T_UPSTREAM")],
        edges: {
          depends_on: [
            { from_id: "T_DIRECT", to_id: "G1" },
            { from_id: "D1", to_id: "G1" },
            { from_id: "G2", to_id: "T_UPSTREAM" },
          ],
          fulfills: [{ task_id: "T_INHERITED", deliverable_id: "D1" }],
        },
      });

      const direct = checkCandidateEdge(graph, {
        type: "advances",
        task_id: "T_DIRECT",
        gate_id: "G1",
      });
      expect(direct.allowed).toBe(false);
      if (!direct.allowed) {
        expect(direct.code).toBe("G_PREC_CYCLE");
        expect(direct.direction_hint).toBe("waits_on_target");
        expect(direct.precedence_pair).toEqual({ earlier_id: "G1", later_id: "T_DIRECT" });
        expect(direct.cycle?.steps.some((s) => s.relation === "advances")).toBe(true);
      }

      const viaDeliverable = checkCandidateEdge(graph, {
        type: "advances",
        task_id: "T_INHERITED",
        gate_id: "G1",
      });
      expect(viaDeliverable.allowed).toBe(false);
      if (!viaDeliverable.allowed) {
        expect(viaDeliverable.code).toBe("G_PREC_CYCLE");
        expect(viaDeliverable.direction_hint).toBe("waits_on_target");
        expect(viaDeliverable.precedence_pair).toEqual({
          earlier_id: "G1",
          later_id: "T_INHERITED",
        });
      }

      // G2 --DEPENDS_ON--> T_UPSTREAM means T_UPSTREAM -> G2, same direction as advances -> allowed!
      expect(
        checkCandidateEdge(graph, { type: "advances", task_id: "T_UPSTREAM", gate_id: "G2" }),
      ).toEqual({ allowed: true });
    });

    it("Row 6: parent_of(C, P) for Task and Gate when P ~> C returns waits_on_target with { earlier_id: P, later_id: C }", () => {
      const graph = buildTestGraph({
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T_C"), makeTask("T_P"), makeTask("T_C2"), makeTask("T_P2")],
        gates: [makeGate("G_C"), makeGate("G_P"), makeGate("G_C2"), makeGate("G_P2")],
        edges: {
          depends_on: [
            { from_id: "T_C", to_id: "T_P" },
            { from_id: "T_C2", to_id: "D1" },
            { from_id: "G_C", to_id: "G_P" },
            { from_id: "G_P2", to_id: "G_C2" },
          ],
          fulfills: [{ task_id: "T_P2", deliverable_id: "D1" }],
        },
      });

      const taskDirect = checkCandidateEdge(graph, {
        type: "parent_of",
        child_id: "T_C",
        parent_id: "T_P",
      });
      expect(taskDirect.allowed).toBe(false);
      if (!taskDirect.allowed) {
        expect(taskDirect.code).toBe("G_PREC_CYCLE");
        expect(taskDirect.direction_hint).toBe("waits_on_target");
        expect(taskDirect.precedence_pair).toEqual({ earlier_id: "T_P", later_id: "T_C" });
        expect(taskDirect.cycle?.steps.some((s) => s.relation === "task_parent_of")).toBe(true);
      }

      const taskTransitive = checkCandidateEdge(graph, {
        type: "parent_of",
        child_id: "T_C2",
        parent_id: "T_P2",
      });
      expect(taskTransitive.allowed).toBe(false);
      if (!taskTransitive.allowed) {
        expect(taskTransitive.code).toBe("G_PREC_CYCLE");
        expect(taskTransitive.direction_hint).toBe("waits_on_target");
        expect(taskTransitive.precedence_pair).toEqual({ earlier_id: "T_P2", later_id: "T_C2" });
      }

      const gateDirect = checkCandidateEdge(graph, {
        type: "parent_of",
        child_id: "G_C",
        parent_id: "G_P",
      });
      expect(gateDirect.allowed).toBe(false);
      if (!gateDirect.allowed) {
        expect(gateDirect.code).toBe("G_PREC_CYCLE");
        expect(gateDirect.direction_hint).toBe("waits_on_target");
        expect(gateDirect.precedence_pair).toEqual({ earlier_id: "G_P", later_id: "G_C" });
        expect(gateDirect.cycle?.steps.some((s) => s.relation === "gate_parent_of")).toBe(true);
      }

      // Gates do NOT inherit blocking: G_P2 --DEPENDS_ON--> G_C2 allows parent_of(G_C2, G_P2)
      expect(
        checkCandidateEdge(graph, { type: "parent_of", child_id: "G_C2", parent_id: "G_P2" }),
      ).toEqual({ allowed: true });
    });

    it("Row 7: parent_of(C, P) for Task with inherited-blocking conflict returns already_blocks_target with { earlier_id: C, later_id: P }", () => {
      // Case 7a: 1-step self-loop C -> C via [P] when P --DEPENDS_ON--> C
      const directGraph = buildTestGraph({
        tasks: [makeTask("T_C"), makeTask("T_P")],
        edges: {
          depends_on: [{ from_id: "T_P", to_id: "T_C" }],
        },
      });
      const directSelfLoop = checkCandidateEdge(directGraph, {
        type: "parent_of",
        child_id: "T_C",
        parent_id: "T_P",
      });
      expect(directSelfLoop.allowed).toBe(false);
      if (!directSelfLoop.allowed) {
        expect(directSelfLoop.code).toBe("G_PREC_CYCLE");
        expect(directSelfLoop.direction_hint).toBe("already_blocks_target");
        expect(directSelfLoop.precedence_pair).toEqual({ earlier_id: "T_C", later_id: "T_P" });
        expect(directSelfLoop.cycle?.steps).toEqual([
          {
            from_id: "T_C",
            to_id: "T_C",
            relation: "inherited_blocking",
            via_path: ["T_P"],
          },
        ]);
      }

      // Case 7b: 1-step self-loop C -> C via [D, P] when D --DEPENDS_ON--> C and P --FULFILLS--> D
      const viaDeliverableGraph = buildTestGraph({
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T_C"), makeTask("T_P")],
        edges: {
          depends_on: [{ from_id: "D1", to_id: "T_C" }],
          fulfills: [{ task_id: "T_P", deliverable_id: "D1" }],
        },
      });
      const viaDeliverableLoop = checkCandidateEdge(viaDeliverableGraph, {
        type: "parent_of",
        child_id: "T_C",
        parent_id: "T_P",
      });
      expect(viaDeliverableLoop.allowed).toBe(false);
      if (!viaDeliverableLoop.allowed) {
        expect(viaDeliverableLoop.code).toBe("G_PREC_CYCLE");
        expect(viaDeliverableLoop.direction_hint).toBe("already_blocks_target");
        expect(viaDeliverableLoop.precedence_pair).toEqual({ earlier_id: "T_C", later_id: "T_P" });
        expect(viaDeliverableLoop.cycle?.steps).toEqual([
          {
            from_id: "T_C",
            to_id: "T_C",
            relation: "inherited_blocking",
            via_path: ["D1", "T_P"],
          },
        ]);
      }

      // Case 7c: Subtask of C reaches Y where P --DEPENDS_ON--> Y
      const subtaskConflictGraph = buildTestGraph({
        gates: [makeGate("G_Y")],
        tasks: [makeTask("T_C"), makeTask("T_SUB", { parent_id: "T_C" }), makeTask("T_P")],
        edges: {
          depends_on: [
            { from_id: "G_Y", to_id: "T_SUB" },
            { from_id: "T_P", to_id: "G_Y" },
          ],
        },
      });
      const subtaskConflict = checkCandidateEdge(subtaskConflictGraph, {
        type: "parent_of",
        child_id: "T_C",
        parent_id: "T_P",
      });
      expect(subtaskConflict.allowed).toBe(false);
      if (!subtaskConflict.allowed) {
        expect(subtaskConflict.code).toBe("G_PREC_CYCLE");
        expect(subtaskConflict.direction_hint).toBe("already_blocks_target");
        expect(subtaskConflict.precedence_pair).toEqual({ earlier_id: "T_C", later_id: "T_P" });
      }

      // Case 7d: P inherits blocking from grandparent task GP --DEPENDS_ON--> Y and Y --DEPENDS_ON--> C
      const grandparentConflictGraph = buildTestGraph({
        gates: [makeGate("G_Y")],
        tasks: [makeTask("T_GP"), makeTask("T_P", { parent_id: "T_GP" }), makeTask("T_C")],
        edges: {
          depends_on: [
            { from_id: "G_Y", to_id: "T_C" },
            { from_id: "T_GP", to_id: "G_Y" },
          ],
        },
      });
      const gpConflict = checkCandidateEdge(grandparentConflictGraph, {
        type: "parent_of",
        child_id: "T_C",
        parent_id: "T_P",
      });
      expect(gpConflict.allowed).toBe(false);
      if (!gpConflict.allowed) {
        expect(gpConflict.code).toBe("G_PREC_CYCLE");
        expect(gpConflict.direction_hint).toBe("already_blocks_target");
        expect(gpConflict.precedence_pair).toEqual({ earlier_id: "T_C", later_id: "T_P" });
      }
    });
  });

  describe("parent_of reparenting simulation (replaces old parent)", () => {
    it("does not falsely report a cycle through the child's old parent when reparenting", () => {
      // OldP --DEPENDS_ON--> NewP means NewP -> OldP and NewP -> C (via OldP).
      // Replacing C.parent_id = NewP removes the inherited edge via OldP, so no cycle exists!
      const taskGraph = buildTestGraph({
        tasks: [
          makeTask("T_OLD_P"),
          makeTask("T_NEW_P"),
          makeTask("T_C", { parent_id: "T_OLD_P" }),
        ],
        edges: {
          depends_on: [{ from_id: "T_OLD_P", to_id: "T_NEW_P" }],
        },
      });
      expect(
        checkCandidateEdge(taskGraph, {
          type: "parent_of",
          child_id: "T_C",
          parent_id: "T_NEW_P",
        }),
      ).toEqual({ allowed: true });

      // NewP --DEPENDS_ON--> OldP means OldP -> NewP. Previously C -> OldP -> NewP.
      // Replacing C.parent_id = NewP drops C -> OldP, so inheriting OldP -> C is acyclic!
      const reverseTaskGraph = buildTestGraph({
        tasks: [
          makeTask("T_OLD_P"),
          makeTask("T_NEW_P"),
          makeTask("T_C", { parent_id: "T_OLD_P" }),
        ],
        edges: {
          depends_on: [{ from_id: "T_NEW_P", to_id: "T_OLD_P" }],
        },
      });
      expect(
        checkCandidateEdge(reverseTaskGraph, {
          type: "parent_of",
          child_id: "T_C",
          parent_id: "T_NEW_P",
        }),
      ).toEqual({ allowed: true });

      // Gate reparenting: G_OLD --DEPENDS_ON--> G_NEW (so G_NEW -> G_OLD), G_C.parent_id = G_OLD.
      // Replacing G_C.parent_id = G_NEW is completely valid.
      const gateGraph = buildTestGraph({
        gates: [makeGate("G_OLD"), makeGate("G_NEW"), makeGate("G_C", { parent_id: "G_OLD" })],
        edges: {
          depends_on: [{ from_id: "G_OLD", to_id: "G_NEW" }],
        },
      });
      expect(
        checkCandidateEdge(gateGraph, {
          type: "parent_of",
          child_id: "G_C",
          parent_id: "G_NEW",
        }),
      ).toEqual({ allowed: true });
    });

    it("still detects cycles that persist after replacing the old parent", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_OLD_P"),
          makeTask("T_NEW_P"),
          makeTask("T_C", { parent_id: "T_OLD_P" }),
        ],
        edges: {
          depends_on: [{ from_id: "T_C", to_id: "T_NEW_P" }],
        },
      });

      const result = checkCandidateEdge(graph, {
        type: "parent_of",
        child_id: "T_C",
        parent_id: "T_NEW_P",
      });
      expect(result.allowed).toBe(false);
      if (!result.allowed) {
        expect(result.code).toBe("G_PREC_CYCLE");
        expect(result.direction_hint).toBe("waits_on_target");
        expect(result.precedence_pair).toEqual({ earlier_id: "T_NEW_P", later_id: "T_C" });
      }
    });
  });

  describe("Step 5 before Step 6 precedence (cycle before containment)", () => {
    it("returns G_PREC_CYCLE before CONTAINMENT_INCONSISTENCY on fulfills, Task parent_of, and Gate parent_of", () => {
      const graph = buildTestGraph({
        deliverables: [makeDeliverable("D_DONE", { status: "done" })],
        tasks: [makeTask("T_OPEN", { status: "todo" }), makeTask("T_DONE", { status: "done" })],
        gates: [
          makeGate("G_LOCKED", { status: "locked" }),
          makeGate("G_UNLOCKED", { status: "unlocked" }),
        ],
        edges: {
          depends_on: [
            { from_id: "D_DONE", to_id: "T_OPEN" },
            { from_id: "T_DONE", to_id: "T_OPEN" },
            { from_id: "G_LOCKED", to_id: "G_UNLOCKED" },
          ],
        },
      });

      const fulfillsResult = checkCandidateEdge(graph, {
        type: "fulfills",
        task_id: "T_OPEN",
        deliverable_id: "D_DONE",
      });
      expect(fulfillsResult.allowed).toBe(false);
      if (!fulfillsResult.allowed) {
        expect(fulfillsResult.code).toBe("G_PREC_CYCLE");
        expect(fulfillsResult.direction_hint).toBe("already_blocks_target");
        expect(fulfillsResult.precedence_pair).toEqual({
          earlier_id: "T_OPEN",
          later_id: "D_DONE",
        });
      }

      const taskParentResult = checkCandidateEdge(graph, {
        type: "parent_of",
        child_id: "T_OPEN",
        parent_id: "T_DONE",
      });
      expect(taskParentResult.allowed).toBe(false);
      if (!taskParentResult.allowed) {
        expect(taskParentResult.code).toBe("G_PREC_CYCLE");
        expect(taskParentResult.direction_hint).toBe("already_blocks_target");
        expect(taskParentResult.precedence_pair).toEqual({
          earlier_id: "T_OPEN",
          later_id: "T_DONE",
        });
      }

      const gateParentResult = checkCandidateEdge(graph, {
        type: "parent_of",
        child_id: "G_LOCKED",
        parent_id: "G_UNLOCKED",
      });
      expect(gateParentResult.allowed).toBe(false);
      if (!gateParentResult.allowed) {
        expect(gateParentResult.code).toBe("G_PREC_CYCLE");
        expect(gateParentResult.direction_hint).toBe("waits_on_target");
        expect(gateParentResult.precedence_pair).toEqual({
          earlier_id: "G_UNLOCKED",
          later_id: "G_LOCKED",
        });
      }
    });

    it("returns FOREST_CYCLE before CONTAINMENT_INCONSISTENCY when child is already an ancestor of a done parent", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_OPEN", { status: "todo" }),
          makeTask("T_DONE", { status: "done", parent_id: "T_OPEN" }),
        ],
      });

      const result = checkCandidateEdge(graph, {
        type: "parent_of",
        child_id: "T_OPEN",
        parent_id: "T_DONE",
      });
      expect(result.allowed).toBe(false);
      if (!result.allowed) {
        expect(result.code).toBe("FOREST_CYCLE");
        expect(result.direction_hint).toBe("already_ancestor");
      }
    });
  });

  describe("Step 6: containment consistency", () => {
    it("rejects attaching unresolved children under done/unlocked parents with target_already_resolved", () => {
      const graph = buildTestGraph({
        deliverables: [makeDeliverable("D_DONE", { status: "done" })],
        tasks: [
          makeTask("T_TODO", { status: "todo" }),
          makeTask("T_WIP", { status: "in_progress" }),
          makeTask("T_DEF", { status: "deferred" }),
          makeTask("T_DONE", { status: "done" }),
        ],
        gates: [
          makeGate("G_LOCKED", { status: "locked" }),
          makeGate("G_UNLOCKED", { status: "unlocked" }),
        ],
      });

      const rejectedCases = [
        checkCandidateEdge(graph, {
          type: "fulfills",
          task_id: "T_TODO",
          deliverable_id: "D_DONE",
        }),
        checkCandidateEdge(graph, { type: "fulfills", task_id: "T_WIP", deliverable_id: "D_DONE" }),
        checkCandidateEdge(graph, { type: "fulfills", task_id: "T_DEF", deliverable_id: "D_DONE" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "T_TODO", parent_id: "T_DONE" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "T_WIP", parent_id: "T_DONE" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "T_DEF", parent_id: "T_DONE" }),
        checkCandidateEdge(graph, {
          type: "parent_of",
          child_id: "G_LOCKED",
          parent_id: "G_UNLOCKED",
        }),
      ];

      for (const result of rejectedCases) {
        expect(result.allowed).toBe(false);
        if (!result.allowed) {
          expect(result.code).toBe("CONTAINMENT_INCONSISTENCY");
          expect(result.direction_hint).toBe("target_already_resolved");
          expect(result.cycle).toBeUndefined();
          expect(result.precedence_pair).toBeUndefined();
        }
      }
    });

    it("allows resolved children under done/unlocked parents, unresolved children under canceled parents, and depends_on/advances to resolved targets", () => {
      const graph = buildTestGraph({
        deliverables: [
          makeDeliverable("D_DONE", { status: "done" }),
          makeDeliverable("D_CANCELED", { status: "canceled" }),
        ],
        tasks: [
          makeTask("T_TODO", { status: "todo" }),
          makeTask("T_DONE_CHILD", { status: "done" }),
          makeTask("T_CANCELED_CHILD", { status: "canceled" }),
          makeTask("T_DONE_PARENT", { status: "done" }),
          makeTask("T_CANCELED_PARENT", { status: "canceled" }),
        ],
        gates: [
          makeGate("G_UNLOCKED_CHILD", { status: "unlocked" }),
          makeGate("G_UNLOCKED_PARENT", { status: "unlocked" }),
        ],
      });

      expect(
        checkCandidateEdge(graph, {
          type: "fulfills",
          task_id: "T_DONE_CHILD",
          deliverable_id: "D_DONE",
        }),
      ).toEqual({ allowed: true });
      expect(
        checkCandidateEdge(graph, {
          type: "fulfills",
          task_id: "T_CANCELED_CHILD",
          deliverable_id: "D_DONE",
        }),
      ).toEqual({ allowed: true });
      expect(
        checkCandidateEdge(graph, {
          type: "fulfills",
          task_id: "T_TODO",
          deliverable_id: "D_CANCELED",
        }),
      ).toEqual({ allowed: true });
      expect(
        checkCandidateEdge(graph, {
          type: "parent_of",
          child_id: "T_DONE_CHILD",
          parent_id: "T_DONE_PARENT",
        }),
      ).toEqual({ allowed: true });
      expect(
        checkCandidateEdge(graph, {
          type: "parent_of",
          child_id: "T_CANCELED_CHILD",
          parent_id: "T_DONE_PARENT",
        }),
      ).toEqual({ allowed: true });
      expect(
        checkCandidateEdge(graph, {
          type: "parent_of",
          child_id: "T_TODO",
          parent_id: "T_CANCELED_PARENT",
        }),
      ).toEqual({ allowed: true });
      expect(
        checkCandidateEdge(graph, {
          type: "parent_of",
          child_id: "G_UNLOCKED_CHILD",
          parent_id: "G_UNLOCKED_PARENT",
        }),
      ).toEqual({ allowed: true });
      expect(
        checkCandidateEdge(graph, {
          type: "depends_on",
          from_id: "T_TODO",
          to_id: "D_DONE",
        }),
      ).toEqual({ allowed: true });
      expect(
        checkCandidateEdge(graph, {
          type: "advances",
          task_id: "T_TODO",
          gate_id: "G_UNLOCKED_PARENT",
        }),
      ).toEqual({ allowed: true });
    });
  });

  describe("synthetic domain model and immutability", () => {
    it("evaluates synthetic domain model graph accurately without mutating input graph", () => {
      const graph: CasaOpsGraph = createSyntheticDomainModelGraph();
      const beforeSnapshot = JSON.stringify(graph);

      // D_SHOWER --DEPENDS_ON--> T_QUOTE, so T_QUOTE cannot fulfill D_SHOWER
      const quoteFulfillsShower = checkCandidateEdge(graph, {
        type: "fulfills",
        task_id: "T_QUOTE",
        deliverable_id: "D_SHOWER",
      });
      expect(quoteFulfillsShower.allowed).toBe(false);
      if (!quoteFulfillsShower.allowed) {
        expect(quoteFulfillsShower.code).toBe("G_PREC_CYCLE");
        expect(quoteFulfillsShower.direction_hint).toBe("already_blocks_target");
        expect(quoteFulfillsShower.precedence_pair).toEqual({
          earlier_id: "T_QUOTE",
          later_id: "D_SHOWER",
        });
      }

      // T_QUOTE -> D_SKYLIGHT -> D_GUTTER, so T_QUOTE cannot depend on D_GUTTER
      const quoteDependsGutter = checkCandidateEdge(graph, {
        type: "depends_on",
        from_id: "T_QUOTE",
        to_id: "D_GUTTER",
      });
      expect(quoteDependsGutter.allowed).toBe(false);
      if (!quoteDependsGutter.allowed) {
        expect(quoteDependsGutter.code).toBe("G_PREC_CYCLE");
        expect(quoteDependsGutter.direction_hint).toBe("already_blocks_target");
        expect(quoteDependsGutter.precedence_pair).toEqual({
          earlier_id: "T_QUOTE",
          later_id: "D_GUTTER",
        });
      }

      // Valid candidate: D_GUTTER depends on G_FIBER
      expect(
        checkCandidateEdge(graph, {
          type: "depends_on",
          from_id: "D_GUTTER",
          to_id: "G_FIBER",
        }),
      ).toEqual({ allowed: true });

      // Valid candidate: reparenting S_GARAGE under S_BATH1
      expect(
        checkCandidateEdge(graph, {
          type: "parent_of",
          child_id: "S_GARAGE",
          parent_id: "S_BATH1",
        }),
      ).toEqual({ allowed: true });

      // Input graph must remain untouched
      expect(JSON.stringify(graph)).toBe(beforeSnapshot);
    });
  });

  describe("AC-2 & AC-3: recurring task sink guards and TARGETS/FULFILLS mutual exclusion", () => {
    it("rejects recurring parent_of, fulfills, advances, and incoming depends_on while allowing outgoing depends_on", () => {
      const rule = { mode: "after_completion" as const, interval: 1, unit: "month" as const };
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        gates: [makeGate("G1")],
        deliverables: [makeDeliverable("D1")],
        tasks: [
          makeTask("T_REC", { recurrence: rule }),
          makeTask("T_REC_2", { recurrence: rule }),
          makeTask("T_PLAIN"),
          makeTask("T_TARGETING"),
        ],
        edges: {
          targets: [{ entity_id: "T_TARGETING", fixture_id: "FX1" }],
        },
        fixtures: [
          {
            id: "FX1",
            title: "Boiler",
            kind: "appliance",
            space_id: "S1",
            created_at: "2026-04-15T10:00:00Z",
            updated_at: "2026-04-15T10:00:00Z",
          },
        ],
      });

      const conflictCases = [
        checkCandidateEdge(graph, { type: "parent_of", child_id: "T_REC", parent_id: "T_PLAIN" }),
        checkCandidateEdge(graph, { type: "parent_of", child_id: "T_PLAIN", parent_id: "T_REC" }),
        checkCandidateEdge(graph, { type: "fulfills", task_id: "T_REC", deliverable_id: "D1" }),
        checkCandidateEdge(graph, { type: "advances", task_id: "T_REC", gate_id: "G1" }),
        checkCandidateEdge(graph, { type: "depends_on", from_id: "T_PLAIN", to_id: "T_REC" }),
        checkCandidateEdge(graph, { type: "depends_on", from_id: "D1", to_id: "T_REC" }),
        checkCandidateEdge(graph, { type: "depends_on", from_id: "G1", to_id: "T_REC" }),
        checkCandidateEdge(graph, { type: "depends_on", from_id: "T_REC", to_id: "T_REC_2" }),
      ];

      for (const res of conflictCases) {
        expect(res.allowed).toBe(false);
        if (!res.allowed) {
          expect(res.code).toBe("RECURRING_TASK_GRAPH_CONFLICT");
          expect(res.direction_hint).toBe("invalid_endpoint");
        }
      }

      // Outgoing DEPENDS_ON to non-recurring prerequisites is allowed
      expect(
        checkCandidateEdge(graph, { type: "depends_on", from_id: "T_REC", to_id: "G1" }),
      ).toEqual({ allowed: true });
      expect(
        checkCandidateEdge(graph, { type: "depends_on", from_id: "T_REC", to_id: "D1" }),
      ).toEqual({ allowed: true });
      expect(
        checkCandidateEdge(graph, { type: "depends_on", from_id: "T_REC", to_id: "T_PLAIN" }),
      ).toEqual({ allowed: true });

      // Standalone task with TARGETS edge cannot add FULFILLS
      const fulfillsWithTargets = checkCandidateEdge(graph, {
        type: "fulfills",
        task_id: "T_TARGETING",
        deliverable_id: "D1",
      });
      expect(fulfillsWithTargets.allowed).toBe(false);
      if (!fulfillsWithTargets.allowed) {
        expect(fulfillsWithTargets.code).toBe("INVALID_EDGE_ENDPOINT");
        expect(fulfillsWithTargets.message).toBe(
          "Remove direct fixture links before linking this task to a renovation deliverable.",
        );
      }
    });
  });
});

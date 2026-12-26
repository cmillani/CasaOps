import { describe, expect, it } from "vitest";
import {
  addAdvances,
  addDependency,
  addFulfills,
  type CandidateEdgeCheck,
  type CasaOpsGraph,
  type CycleDiagnostic,
  checkCandidateEdge,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSpace,
  createTask,
  transitionStatus,
} from "../../domain";
import {
  CYCLE_HEADLINE,
  CYCLE_HINT_TIPS,
  formatCycleDiagnostic,
  getCandidateDimReason,
} from "./cycleFormatting";

const NOW = "2026-05-01T10:00:00Z";
const TODAY = "2026-05-01";

function buildFixtureGraph(): CasaOpsGraph {
  let graph = createEmptyGraph();
  let seq = 0;
  const nextId = () => `fx_${++seq}`;

  const sRoot = createSpace(graph, { title: "Main Floor" }, { now: NOW, nextId: () => "s_root" });
  if (!sRoot.ok) throw new Error(sRoot.error.message);
  graph = sRoot.value.graph;

  const sChild = createSpace(
    graph,
    { title: "Bathroom", parent_id: "s_root" },
    { now: NOW, nextId: () => "s_child" },
  );
  if (!sChild.ok) throw new Error(sChild.error.message);
  graph = sChild.value.graph;

  const gParent = createGate(
    graph,
    { title: "Plumbing Permit", ball_in_court: "me" },
    { now: NOW, nextId: () => "g_parent" },
  );
  if (!gParent.ok) throw new Error(gParent.error.message);
  graph = gParent.value.graph;

  const gChild = createGate(
    graph,
    { title: "Rough-in Inspection", parent_id: "g_parent", ball_in_court: "external" },
    { now: NOW, nextId: () => "g_child" },
  );
  if (!gChild.ok) throw new Error(gChild.error.message);
  graph = gChild.value.graph;

  const dShower = createDeliverable(
    graph,
    { title: "Shower Enclosure", priority: "P1" },
    { now: NOW, nextId: () => "d_shower" },
  );
  if (!dShower.ok) throw new Error(dShower.error.message);
  graph = dShower.value.graph;

  const dDone = createDeliverable(
    graph,
    { title: "Floor Tile", priority: "P2" },
    { now: NOW, nextId: () => "d_done" },
  );
  if (!dDone.ok) throw new Error(dDone.error.message);
  graph = dDone.value.graph;

  const doneDelivRes = transitionStatus(graph, "d_done", "done", { now: NOW, nextId }, TODAY);
  if (!doneDelivRes.ok) throw new Error(doneDelivRes.error.message);
  graph = doneDelivRes.value.graph;

  const tQuotes = createTask(
    graph,
    { title: "Request Glazing Quotes", execution_type: "outreach" },
    { now: NOW, nextId: () => "t_quotes" },
  );
  if (!tQuotes.ok) throw new Error(tQuotes.error.message);
  graph = tQuotes.value.graph;

  const tInstall = createTask(
    graph,
    { title: "Install Glass Door", execution_type: "vendor" },
    { now: NOW, nextId: () => "t_install" },
  );
  if (!tInstall.ok) throw new Error(tInstall.error.message);
  graph = tInstall.value.graph;

  const tPrep = createTask(
    graph,
    { title: "Prep Wall Studs", execution_type: "diy" },
    { now: NOW, nextId: () => "t_prep" },
  );
  if (!tPrep.ok) throw new Error(tPrep.error.message);
  graph = tPrep.value.graph;

  const tSub = createTask(
    graph,
    { title: "Check Level", execution_type: "diy", parent_id: "t_prep" },
    { now: NOW, nextId: () => "t_sub" },
  );
  if (!tSub.ok) throw new Error(tSub.error.message);
  graph = tSub.value.graph;

  // Shower Enclosure depends_on Request Glazing Quotes
  const dep1 = addDependency(graph, "d_shower", "t_quotes");
  if (!dep1.ok) throw new Error(dep1.error.message);
  graph = dep1.value.graph;

  // Install Glass Door depends_on Prep Wall Studs
  const dep2 = addDependency(graph, "t_install", "t_prep");
  if (!dep2.ok) throw new Error(dep2.error.message);
  graph = dep2.value.graph;

  // Install Glass Door fulfills Shower Enclosure
  const ful = addFulfills(graph, "t_install", "d_shower");
  if (!ful.ok) throw new Error(ful.error.message);
  graph = ful.value.graph;

  // Prep Wall Studs advances Rough-in Inspection
  const adv = addAdvances(graph, "t_prep", "g_child");
  if (!adv.ok) throw new Error(adv.error.message);
  graph = adv.value.graph;

  return graph;
}

describe("cycleFormatting", () => {
  describe("getCandidateDimReason", () => {
    it("returns null when candidate edge is allowed", () => {
      const graph = buildFixtureGraph();
      const check = checkCandidateEdge(graph, {
        type: "depends_on",
        from_id: "t_quotes",
        to_id: "g_parent",
      });
      expect(check.allowed).toBe(true);
      expect(getCandidateDimReason(check, { candidateId: "g_parent" })).toBeNull();
    });

    it("derives G_PREC_CYCLE subtitle strictly from precedence_pair on Blocked By (depends_on(subject, candidate))", () => {
      const graph = buildFixtureGraph();
      // t_install already depends_on t_prep.
      // In t_prep's "Blocked By" picker, testing candidate t_install evaluates depends_on(from: t_prep, to: t_install).
      const check = checkCandidateEdge(graph, {
        type: "depends_on",
        from_id: "t_prep",
        to_id: "t_install",
      });

      expect(check.allowed).toBe(false);
      if (check.allowed) return;
      expect(check.code).toBe("G_PREC_CYCLE");
      // Note domain direction_hint is subject-relative ("already_blocks_target"),
      // while precedence_pair has earlier_id="t_prep", later_id="t_install".
      expect(check.precedence_pair).toEqual({ earlier_id: "t_prep", later_id: "t_install" });

      const reason = getCandidateDimReason(check, { candidateId: "t_install" });
      expect(reason).not.toBeNull();
      expect(reason?.hidden).toBe(false);
      expect(reason?.isDuplicate).toBe(false);
      expect(reason?.subtitle).toBe("Would create loop — waits on this item");
    });

    it("derives G_PREC_CYCLE subtitle when candidateId is earlier_id (already blocks this item)", () => {
      const graph = buildFixtureGraph();
      // In t_install's "Blocks / Unlocks" picker, testing candidate t_prep evaluates depends_on(from: t_prep, to: t_install).
      const check = checkCandidateEdge(graph, {
        type: "depends_on",
        from_id: "t_prep",
        to_id: "t_install",
      });

      const reason = getCandidateDimReason(check, { candidateId: "t_prep" });
      expect(reason).not.toBeNull();
      expect(reason?.subtitle).toBe("Would create loop — already blocks this item");
    });

    it("derives G_PREC_CYCLE subtitle for inherited_blocking fulfills self-loop", () => {
      const graph = buildFixtureGraph();
      // d_shower depends_on t_quotes; now testing t_quotes fulfills d_shower
      const check = checkCandidateEdge(graph, {
        type: "fulfills",
        task_id: "t_quotes",
        deliverable_id: "d_shower",
      });

      expect(check.allowed).toBe(false);
      // From t_quotes's Delivers picker (candidate is d_shower -> later_id)
      const deliversReason = getCandidateDimReason(check, { candidateId: "d_shower" });
      expect(deliversReason?.subtitle).toBe("Would create loop — waits on this item");

      // From d_shower's Work to Deliver picker (candidate is t_quotes -> earlier_id)
      const workReason = getCandidateDimReason(check, { candidateId: "t_quotes" });
      expect(workReason?.subtitle).toBe("Would create loop — already blocks this item");
    });

    it("distinguishes FOREST_CYCLE directionality for parent vs child candidate roles", () => {
      const graph = buildFixtureGraph();
      // s_child has parent s_root; setting s_root's parent to s_child creates a forest cycle.
      const check = checkCandidateEdge(graph, {
        type: "parent_of",
        child_id: "s_root",
        parent_id: "s_child",
      });

      expect(check.allowed).toBe(false);
      if (check.allowed) return;
      expect(check.code).toBe("FOREST_CYCLE");

      // Picking parent (candidateId === parent_id === s_child)
      const pickingParent = getCandidateDimReason(check, {
        candidateId: "s_child",
        parentOfRole: "parent",
        isParentPicker: true,
      });
      expect(pickingParent?.subtitle).toBe("Would create loop — already under this item");
      expect(pickingParent?.hidden).toBe(false);

      // Picking child (candidateId === child_id === s_root)
      const pickingChild = getCandidateDimReason(check, {
        candidateId: "s_root",
        parentOfRole: "child",
      });
      expect(pickingChild?.subtitle).toBe("Would create loop — already contains this item");
      expect(pickingChild?.hidden).toBe(false);
    });

    it("formats CONTAINMENT_INCONSISTENCY with plain-English reopen prompt without raw IDs", () => {
      const graph = buildFixtureGraph();
      const check = checkCandidateEdge(graph, {
        type: "fulfills",
        task_id: "t_prep",
        deliverable_id: "d_done",
      });

      expect(check.allowed).toBe(false);
      const reason = getCandidateDimReason(check, { candidateId: "d_done" });
      expect(reason).not.toBeNull();
      expect(reason?.hidden).toBe(false);
      expect(reason?.isDuplicate).toBe(false);
      expect(reason?.subtitle).toBe("Already completed — reopen first to attach new work");
      expect(reason?.explanationMessage).not.toContain("d_done");
      expect(reason?.explanationMessage).not.toContain("t_prep");
    });

    it("formats DUPLICATE_EDGE as 'Current parent' when isParentPicker is true and 'Already linked' otherwise", () => {
      const graph = buildFixtureGraph();
      const parentDup = checkCandidateEdge(graph, {
        type: "parent_of",
        child_id: "s_child",
        parent_id: "s_root",
      });
      const parentReason = getCandidateDimReason(parentDup, {
        candidateId: "s_root",
        parentOfRole: "parent",
        isParentPicker: true,
      });
      expect(parentReason?.hidden).toBe(false);
      expect(parentReason?.isDuplicate).toBe(true);
      expect(parentReason?.subtitle).toBe("Current parent");

      const depDup = checkCandidateEdge(graph, {
        type: "depends_on",
        from_id: "t_install",
        to_id: "t_prep",
      });
      const depReason = getCandidateDimReason(depDup, { candidateId: "t_prep" });
      expect(depReason?.hidden).toBe(false);
      expect(depReason?.isDuplicate).toBe(true);
      expect(depReason?.subtitle).toBe("Already linked");
    });

    it("marks SELF_REFERENCE as hidden", () => {
      const graph = buildFixtureGraph();
      const selfCheck = checkCandidateEdge(graph, {
        type: "depends_on",
        from_id: "t_prep",
        to_id: "t_prep",
      });
      const reason = getCandidateDimReason(selfCheck, { candidateId: "t_prep" });
      expect(reason).not.toBeNull();
      expect(reason?.hidden).toBe(true);
    });

    it("handles defensive fallback cases (INVALID_EDGE_ENDPOINT and missing precedence_pair)", () => {
      const invalidCheck: CandidateEdgeCheck = {
        allowed: false,
        code: "INVALID_EDGE_ENDPOINT",
        direction_hint: "invalid_endpoint",
        message: "raw message with t_1",
      };
      const invalidReason = getCandidateDimReason(invalidCheck, { candidateId: "t_1" });
      expect(invalidReason?.hidden).toBe(false);
      expect(invalidReason?.subtitle).toBe("Cannot link this item");
      expect(invalidReason?.explanationMessage).not.toContain("t_1");

      const fallbackCycleCheck: CandidateEdgeCheck = {
        allowed: false,
        code: "G_PREC_CYCLE",
        direction_hint: "already_blocks_target",
        message: "cycle",
      };
      const fallbackReason = getCandidateDimReason(fallbackCycleCheck, { candidateId: "t_x" });
      expect(fallbackReason?.subtitle).toBe("Would create loop — already blocks this item");
    });
  });

  describe("formatCycleDiagnostic", () => {
    it("formats the exact headline, all 6 PrecedenceRelation connectors, and via_path titles", () => {
      const graph = buildFixtureGraph();
      const diagnostic: CycleDiagnostic = {
        steps: [
          { from_id: "t_quotes", to_id: "d_shower", relation: "depends_on", via_path: [] },
          {
            from_id: "t_quotes",
            to_id: "t_quotes",
            relation: "inherited_blocking",
            via_path: ["d_shower", "t_prep"],
          },
          { from_id: "t_install", to_id: "d_shower", relation: "fulfills", via_path: [] },
          { from_id: "t_sub", to_id: "t_prep", relation: "task_parent_of", via_path: [] },
          { from_id: "g_child", to_id: "g_parent", relation: "gate_parent_of", via_path: [] },
          { from_id: "t_prep", to_id: "g_child", relation: "advances", via_path: [] },
        ],
        hint_code: "existing_precedence_conflict",
        message: "raw message",
      };

      const formatted = formatCycleDiagnostic(diagnostic, { graph });

      expect(formatted.headline).toBe(CYCLE_HEADLINE);
      expect(formatted.headline).toBe("Can't add this link — it would create a circular wait.");
      expect(formatted.steps).toEqual([
        {
          fromLabel: "Request Glazing Quotes",
          connectorPhrase: "must finish before",
          toLabel: "Shower Enclosure",
        },
        {
          fromLabel: "Request Glazing Quotes",
          connectorPhrase: "blocks Shower Enclosure → Prep Wall Studs, which holds back",
          toLabel: "Request Glazing Quotes",
        },
        {
          fromLabel: "Install Glass Door",
          connectorPhrase: "is a delivery step for",
          toLabel: "Shower Enclosure",
        },
        {
          fromLabel: "Check Level",
          connectorPhrase: "is a subtask of",
          toLabel: "Prep Wall Studs",
        },
        {
          fromLabel: "Rough-in Inspection",
          connectorPhrase: "is a sub-gate of",
          toLabel: "Plumbing Permit",
        },
        {
          fromLabel: "Prep Wall Studs",
          connectorPhrase: "pushes",
          toLabel: "Rough-in Inspection",
        },
      ]);
      expect(formatted.tip).toBe(CYCLE_HINT_TIPS.existing_precedence_conflict);
    });

    it("applies labelOverrides first, falls back to graph title, then 'Untitled item' without leaking synthetic IDs", () => {
      const graph = buildFixtureGraph();
      const diagnostic: CycleDiagnostic = {
        steps: [
          {
            from_id: "__draft__",
            to_id: "row_1",
            relation: "inherited_blocking",
            via_path: ["d_shower", "row_2"],
          },
          {
            from_id: "row_1",
            to_id: "t_missing_id",
            relation: "depends_on",
            via_path: [],
          },
        ],
        hint_code: "use_depends_on_instead_of_fulfills",
        message: "raw",
      };

      const formatted = formatCycleDiagnostic(diagnostic, {
        graph,
        labelOverrides: {
          __draft__: "This new task",
          row_1: "Step #1 (Quotes)",
          row_2: "   ", // whitespace-only override should fall back cleanly
        },
      });

      expect(formatted.steps[0]).toEqual({
        fromLabel: "This new task",
        connectorPhrase: "blocks Shower Enclosure → Untitled item, which holds back",
        toLabel: "Step #1 (Quotes)",
      });
      expect(formatted.steps[1]).toEqual({
        fromLabel: "Step #1 (Quotes)",
        connectorPhrase: "must finish before",
        toLabel: "Untitled item",
      });

      const serialized = JSON.stringify(formatted);
      expect(serialized).not.toContain("__draft__");
      expect(serialized).not.toContain("row_1");
      expect(serialized).not.toContain("row_2");
      expect(serialized).not.toContain("t_missing_id");
    });

    it("handles empty via_path on inherited_blocking gracefully", () => {
      const graph = buildFixtureGraph();
      const diagnostic: CycleDiagnostic = {
        steps: [
          {
            from_id: "t_quotes",
            to_id: "t_quotes",
            relation: "inherited_blocking",
            via_path: [],
          },
        ],
        hint_code: "use_depends_on_instead_of_parent_of",
        message: "raw",
      };

      const formatted = formatCycleDiagnostic(diagnostic, { graph });
      expect(formatted.steps[0]?.connectorPhrase).toBe("blocks a parent item, which holds back");
    });

    it("maps all 3 CycleHintCode values to exact plain-English modeling tips", () => {
      const graph = buildFixtureGraph();
      const baseStep = {
        from_id: "t_prep",
        to_id: "t_install",
        relation: "depends_on" as const,
        via_path: [] as readonly string[],
      };

      const fulfillsTip = formatCycleDiagnostic(
        {
          steps: [baseStep],
          hint_code: "use_depends_on_instead_of_fulfills",
          message: "",
        },
        { graph },
      ).tip;
      expect(fulfillsTip).toBe(
        "Tip: Keep research or quoting as a prerequisite for the deliverable (Prerequisite for / listed under the deliverable's Blocked By), not as a delivery step (Delivers).",
      );

      const parentTip = formatCycleDiagnostic(
        {
          steps: [baseStep],
          hint_code: "use_depends_on_instead_of_parent_of",
          message: "",
        },
        { graph },
      ).tip;
      expect(parentTip).toBe(
        "Tip: Create follow-up execution as a separate task that waits on this one (Blocked By) instead of nesting it as a subtask.",
      );

      const conflictTip = formatCycleDiagnostic(
        {
          steps: [baseStep],
          hint_code: "existing_precedence_conflict",
          message: "",
        },
        { graph },
      ).tip;
      expect(conflictTip).toBe(
        "Tip: Remove or reverse one of the existing links in this loop before connecting these items.",
      );
    });
  });
});

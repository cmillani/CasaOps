import { describe, expect, it } from "vitest";
import {
  addFulfills,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createTask,
  deriveGraphState,
  transitionStatus,
} from "../../domain";
import { computeBlockingImpactPreview } from "./blockingImpactPreview";

const NOW = "2026-05-01T10:00:00Z";
const TODAY = "2026-05-01";

function buildGraph() {
  let g = createEmptyGraph();
  let seq = 0;
  const ctx = { now: NOW, nextId: () => `aux_${++seq}` };

  const gLocked = createGate(g, { id: "g_locked", title: "Permit", ball_in_court: "me" }, ctx);
  if (!gLocked.ok) throw new Error(gLocked.error.message);
  g = gLocked.value.graph;

  const gUnlocked = createGate(g, { id: "g_unlocked", title: "HOA", ball_in_court: "me" }, ctx);
  if (!gUnlocked.ok) throw new Error(gUnlocked.error.message);
  g = gUnlocked.value.graph;
  const unlocked = transitionStatus(g, "g_unlocked", "unlocked", ctx, TODAY);
  if (!unlocked.ok) throw new Error(unlocked.error.message);
  g = unlocked.value.graph;

  const d1 = createDeliverable(g, { id: "d_1", title: "Cabinet Install" }, ctx);
  if (!d1.ok) throw new Error(d1.error.message);
  g = d1.value.graph;

  const t1 = createTask(g, { id: "t_1", title: "Hang Cabinets", execution_type: "vendor" }, ctx);
  if (!t1.ok) throw new Error(t1.error.message);
  g = t1.value.graph;

  const ful = addFulfills(g, "t_1", "d_1");
  if (!ful.ok) throw new Error(ful.error.message);
  g = ful.value.graph;

  const tStandalone = createTask(g, { id: "t_2", title: "Paint Trim", execution_type: "diy" }, ctx);
  if (!tStandalone.ok) throw new Error(tStandalone.error.message);
  g = tStandalone.value.graph;

  const derivedRes = deriveGraphState(g, TODAY);
  if (!derivedRes.ok) throw new Error(derivedRes.error.message);
  return { graph: g, derived: derivedRes.value };
}

describe("computeBlockingImpactPreview", () => {
  it("returns null when no candidates are staged or prerequisite is already resolved", () => {
    const { graph, derived } = buildGraph();
    expect(
      computeBlockingImpactPreview({
        graph,
        derived,
        today: TODAY,
        mode: "blocked_by",
        subjectId: "t_2",
        stagedIds: [],
      }),
    ).toBeNull();

    // Unlocked gate does not block anything
    expect(
      computeBlockingImpactPreview({
        graph,
        derived,
        today: TODAY,
        mode: "blocked_by",
        subjectId: "t_2",
        stagedIds: ["g_unlocked"],
      }),
    ).toBeNull();
  });

  it("counts direct and inherited newly blocked items in blocked_by mode", () => {
    const { graph, derived } = buildGraph();
    // Blocking d_1 with g_locked blocks both d_1 AND t_1 (via FULFILLS inheritance) -> 2 items
    expect(
      computeBlockingImpactPreview({
        graph,
        derived,
        today: TODAY,
        mode: "blocked_by",
        subjectId: "d_1",
        stagedIds: ["g_locked"],
      }),
    ).toBe("Will block 2 items");

    // Blocking standalone task t_2 blocks 1 item
    expect(
      computeBlockingImpactPreview({
        graph,
        derived,
        today: TODAY,
        mode: "blocked_by",
        subjectId: "t_2",
        stagedIds: ["g_locked"],
      }),
    ).toBe("Will block 1 item");
  });

  it("counts newly blocked downstream dependents in blocks_unlocks mode", () => {
    const { graph, derived } = buildGraph();
    expect(
      computeBlockingImpactPreview({
        graph,
        derived,
        today: TODAY,
        mode: "blocks_unlocks",
        subjectId: "g_locked",
        stagedIds: ["d_1", "t_2"],
      }),
    ).toBe("Will block 3 items");
  });
});

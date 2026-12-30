import { describe, expect, it } from "vitest";
import { deriveGraphState } from "../derive";
import { createEmptyGraph } from "../graph";
import { addFulfills } from "../mutations/edges";
import { createDeliverable, createGate, createTask } from "../mutations/entities";
import { transitionStatus } from "../mutations/transition";
import { simulateBlockingImpact } from "./blockingImpact";

const NOW = "2026-05-01T10:00:00Z";
const TODAY = "2026-05-01";

function buildGraph() {
  let g = createEmptyGraph();
  let seq = 0;
  const ctx = { now: NOW, nextId: () => `aux_${++seq}` };

  const gLocked = createGate(g, { id: "g_locked", title: "Permit", ball_in_court: "me" }, ctx);
  if (!gLocked.ok) throw new Error(gLocked.error.message);
  g = gLocked.value.graph;

  const gDownstream = createGate(
    g,
    { id: "g_down", title: "Inspection", ball_in_court: "me" },
    ctx,
  );
  if (!gDownstream.ok) throw new Error(gDownstream.error.message);
  g = gDownstream.value.graph;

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

describe("simulateBlockingImpact", () => {
  it("returns 0 when stagedIds is empty, all candidates are invalid, or prerequisite is already resolved", () => {
    const { graph, derived } = buildGraph();
    expect(
      simulateBlockingImpact({
        graph,
        derived,
        today: TODAY,
        mode: "blocked_by",
        subjectId: "t_2",
        stagedIds: [],
      }),
    ).toEqual({ newlyBlockedCount: 0 });

    expect(
      simulateBlockingImpact({
        graph,
        derived,
        today: TODAY,
        mode: "blocked_by",
        subjectId: "t_2",
        stagedIds: ["t_2"], // self-loop rejected
      }),
    ).toEqual({ newlyBlockedCount: 0 });

    expect(
      simulateBlockingImpact({
        graph,
        derived,
        today: TODAY,
        mode: "blocked_by",
        subjectId: "t_2",
        stagedIds: ["g_unlocked"],
      }),
    ).toEqual({ newlyBlockedCount: 0 });
  });

  it("counts newly blocked tasks, deliverables, and gates in blocked_by and blocks_unlocks modes", () => {
    const { graph, derived } = buildGraph();

    expect(
      simulateBlockingImpact({
        graph,
        derived,
        today: TODAY,
        mode: "blocked_by",
        subjectId: "d_1",
        stagedIds: ["g_locked"],
      }),
    ).toEqual({ newlyBlockedCount: 2 });

    expect(
      simulateBlockingImpact({
        graph,
        derived,
        today: TODAY,
        mode: "blocks_unlocks",
        subjectId: "g_locked",
        stagedIds: ["d_1", "t_2", "g_down"],
      }),
    ).toEqual({ newlyBlockedCount: 4 });
  });
});

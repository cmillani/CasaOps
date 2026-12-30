import { describe, expect, it } from "vitest";
import { createEmptyGraph } from "../graph";
import { applyRelationshipEdgeBatch } from "./batch";
import { createBundle, createDeliverable, createGate, createSpace, createTask } from "./entities";

const NOW = "2026-05-01T10:00:00Z";

function buildBatchGraph() {
  let g = createEmptyGraph();
  const ctx = { now: NOW, nextId: () => "unused" };
  const s1 = createSpace(g, { id: "s_1", title: "Kitchen" }, ctx);
  if (!s1.ok) throw new Error(s1.error.message);
  g = s1.value.graph;

  const b1 = createBundle(g, { id: "b_1", title: "Electrical", kind: "vendor_quote" }, ctx);
  if (!b1.ok) throw new Error(b1.error.message);
  g = b1.value.graph;

  const g1 = createGate(g, { id: "g_1", title: "Permit", ball_in_court: "me" }, ctx);
  if (!g1.ok) throw new Error(g1.error.message);
  g = g1.value.graph;

  const d1 = createDeliverable(g, { id: "d_1", title: "Install Lights" }, ctx);
  if (!d1.ok) throw new Error(d1.error.message);
  g = d1.value.graph;

  const t1 = createTask(g, { id: "t_1", title: "Wire Pendants", execution_type: "vendor" }, ctx);
  if (!t1.ok) throw new Error(t1.error.message);
  g = t1.value.graph;

  const t2 = createTask(g, { id: "t_2", title: "Submit Forms", execution_type: "outreach" }, ctx);
  if (!t2.ok) throw new Error(t2.error.message);
  g = t2.value.graph;

  return g;
}

describe("applyRelationshipEdgeBatch", () => {
  it("applies all 5 edge kinds atomically in a single batch", () => {
    const graph = buildBatchGraph();
    const res = applyRelationshipEdgeBatch(graph, [
      { kind: "depends_on", fromId: "d_1", toId: "g_1" },
      { kind: "fulfills", taskId: "t_1", deliverableId: "d_1" },
      { kind: "advances", taskId: "t_2", gateId: "g_1" },
      { kind: "in_space", entityId: "d_1", spaceId: "s_1" },
      { kind: "in_bundle", entityId: "d_1", bundleId: "b_1" },
    ]);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.addedCount).toBe(5);
    expect(res.value.graph.edges.depends_on).toHaveLength(1);
    expect(res.value.graph.edges.fulfills).toHaveLength(1);
    expect(res.value.graph.edges.advances).toHaveLength(1);
    expect(res.value.graph.edges.in_space).toHaveLength(1);
    expect(res.value.graph.edges.in_bundle).toHaveLength(1);
  });

  it("aborts atomically on domain error without mutating original graph", () => {
    const graph = buildBatchGraph();
    const res = applyRelationshipEdgeBatch(graph, [
      { kind: "depends_on", fromId: "d_1", toId: "g_1" },
      { kind: "depends_on", fromId: "g_1", toId: "d_1" },
    ]);

    expect(res.ok).toBe(false);
    expect(graph.edges.depends_on).toHaveLength(0);
  });

  it("returns ok with addedCount 0 for an empty edge list", () => {
    const graph = buildBatchGraph();
    const res = applyRelationshipEdgeBatch(graph, []);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.addedCount).toBe(0);
    expect(res.value.graph).toBe(graph);
  });
});

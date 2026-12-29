import {
  addDependency,
  type CasaOpsGraph,
  type DerivedGraphState,
  deriveGraphState,
  type EntityId,
  type IsoDate,
  isResolvedNode,
} from "../../domain";

export interface BlockingImpactPreviewInput {
  readonly graph: CasaOpsGraph;
  readonly derived: DerivedGraphState;
  readonly today: IsoDate;
  readonly mode: "blocked_by" | "blocks_unlocks";
  readonly subjectId: EntityId;
  readonly stagedIds: readonly EntityId[];
}

function countUnresolvedNewlyBlocked(
  graph: CasaOpsGraph,
  before: DerivedGraphState,
  after: DerivedGraphState,
): number {
  let count = 0;

  for (const id of Object.keys(graph.tasks)) {
    if (isResolvedNode(graph, id)) continue;
    const prev = before.tasks[id];
    const next = after.tasks[id];
    if (prev !== undefined && next !== undefined && !prev.is_effectively_deferred) {
      if (!prev.is_blocked && next.is_blocked) {
        count += 1;
      }
    }
  }

  for (const id of Object.keys(graph.deliverables)) {
    if (isResolvedNode(graph, id)) continue;
    const prev = before.deliverables[id];
    const next = after.deliverables[id];
    if (prev !== undefined && next !== undefined && !prev.is_effectively_deferred) {
      if (!prev.is_blocked && next.is_blocked) {
        count += 1;
      }
    }
  }

  for (const id of Object.keys(graph.gates)) {
    if (isResolvedNode(graph, id)) continue;
    const prev = before.gates[id];
    const next = after.gates[id];
    if (prev !== undefined && next !== undefined) {
      if (!prev.is_blocked && next.is_blocked) {
        count += 1;
      }
    }
  }

  return count;
}

/**
 * Pure UI helper that simulates staged `DEPENDS_ON` edges via `addDependency` + `deriveGraphState`
 * to preview how many active items would become newly blocked before the user commits.
 */
export function computeBlockingImpactPreview({
  graph,
  derived,
  today,
  mode,
  subjectId,
  stagedIds,
}: BlockingImpactPreviewInput): string | null {
  if (stagedIds.length === 0) {
    return null;
  }

  let simulatedGraph = graph;
  let appliedAny = false;

  for (const candidateId of stagedIds) {
    const fromId = mode === "blocked_by" ? subjectId : candidateId;
    const toId = mode === "blocked_by" ? candidateId : subjectId;
    const res = addDependency(simulatedGraph, fromId, toId);
    if (res.ok) {
      simulatedGraph = res.value.graph;
      appliedAny = true;
    }
  }

  if (!appliedAny) {
    return null;
  }

  const nextDerivedRes = deriveGraphState(simulatedGraph, today);
  if (!nextDerivedRes.ok) {
    return null;
  }
  const newlyBlocked = countUnresolvedNewlyBlocked(simulatedGraph, derived, nextDerivedRes.value);
  if (newlyBlocked <= 0) {
    return null;
  }

  return `Will block ${newlyBlocked} ${newlyBlocked === 1 ? "item" : "items"}`;
}

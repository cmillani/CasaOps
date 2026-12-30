import { ok, type Result } from "../result";
import type { CasaOpsGraph, DomainError, EntityId } from "../types";
import { addAdvances, addDependency, addFulfills, addInBundle, addInSpace } from "./edges";

export type BatchRelationshipEdge =
  | { readonly kind: "depends_on"; readonly fromId: EntityId; readonly toId: EntityId }
  | { readonly kind: "fulfills"; readonly taskId: EntityId; readonly deliverableId: EntityId }
  | { readonly kind: "advances"; readonly taskId: EntityId; readonly gateId: EntityId }
  | { readonly kind: "in_space"; readonly entityId: EntityId; readonly spaceId: EntityId }
  | { readonly kind: "in_bundle"; readonly entityId: EntityId; readonly bundleId: EntityId };

/**
 * Applies a batch of relationship edges sequentially in memory using pure domain mutations.
 * Returns the first DomainError immediately with zero partial persistence.
 */
export function applyRelationshipEdgeBatch(
  graph: CasaOpsGraph,
  edges: readonly BatchRelationshipEdge[],
): Result<{ readonly graph: CasaOpsGraph; readonly addedCount: number }, DomainError> {
  let current = graph;
  for (const edge of edges) {
    let res: Result<{ readonly graph: CasaOpsGraph }, DomainError>;
    switch (edge.kind) {
      case "depends_on":
        res = addDependency(current, edge.fromId, edge.toId);
        break;
      case "fulfills":
        res = addFulfills(current, edge.taskId, edge.deliverableId);
        break;
      case "advances":
        res = addAdvances(current, edge.taskId, edge.gateId);
        break;
      case "in_space":
        res = addInSpace(current, edge.entityId, edge.spaceId);
        break;
      case "in_bundle":
        res = addInBundle(current, edge.entityId, edge.bundleId);
        break;
    }
    if (!res.ok) {
      return res;
    }
    current = res.value.graph;
  }
  return ok({ graph: current, addedCount: edges.length });
}

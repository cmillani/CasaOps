import { buildPrecedenceGraph, detectPrecedenceCycle } from "../gprec";
import {
  getEntity,
  getOwnRecordValue,
  isResolvedDeliverable,
  isResolvedTask,
  resolveAuxiliaryId,
} from "../graph";
import { err, ok, type Result } from "../result";
import { validateIsoTimestamp } from "../temporal";
import type {
  BulkWireGateToBundleOutput,
  CasaOpsGraph,
  DependsOnEdge,
  DomainError,
  EntityId,
  MutationContext,
  TimelineEntry,
} from "../types";

/**
 * Atomically wires selected unresolved Bundle Deliverables/Tasks (or unresolved
 * Tasks fulfilling a Deliverable in the Bundle) to depend on a Gate, emitting
 * a single `bulk_wired_gate` timeline event on the Bundle when at least one
 * new edge is added.
 */
export function bulkWireGateToBundle(
  graph: CasaOpsGraph,
  gateId: EntityId,
  bundleId: EntityId,
  selectedEntityIds: readonly EntityId[],
  ctx: MutationContext,
): Result<BulkWireGateToBundleOutput, DomainError> {
  const validatedNow = validateIsoTimestamp(ctx.now);
  if (!validatedNow.ok) {
    return validatedNow;
  }
  const now = validatedNow.value;

  const gateLookup = getEntity(graph, gateId);
  if (gateLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: gateId,
      message: `Gate "${gateId}" does not exist in the graph.`,
    });
  }
  if (gateLookup.type !== "gate") {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: gateId,
      message: `Entity "${gateId}" is a ${gateLookup.type}, expected a gate.`,
    });
  }

  const bundleLookup = getEntity(graph, bundleId);
  if (bundleLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: bundleId,
      message: `Bundle "${bundleId}" does not exist in the graph.`,
    });
  }
  if (bundleLookup.type !== "bundle") {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: bundleId,
      message: `Entity "${bundleId}" is a ${bundleLookup.type}, expected a bundle.`,
    });
  }

  const directBundleEntityIds = new Set<EntityId>();
  const bundleDeliverableIds = new Set<EntityId>();
  for (const edge of graph.edges.in_bundle) {
    if (edge.bundle_id !== bundleId) {
      continue;
    }
    directBundleEntityIds.add(edge.entity_id);
    if (getOwnRecordValue(graph.deliverables, edge.entity_id) !== undefined) {
      bundleDeliverableIds.add(edge.entity_id);
    }
  }

  const taskFulfillsBundleDeliverable = new Set<EntityId>();
  for (const edge of graph.edges.fulfills) {
    if (bundleDeliverableIds.has(edge.deliverable_id)) {
      taskFulfillsBundleDeliverable.add(edge.task_id);
    }
  }

  const deduplicatedIds: EntityId[] = [];
  const seenIds = new Set<EntityId>();
  for (const id of selectedEntityIds) {
    if (!seenIds.has(id)) {
      seenIds.add(id);
      deduplicatedIds.push(id);
    }
  }

  for (const targetId of deduplicatedIds) {
    const lookup = getEntity(graph, targetId);
    if (lookup === null) {
      return err({
        code: "ENTITY_NOT_FOUND",
        entity_id: targetId,
        message: `Target entity "${targetId}" does not exist in the graph.`,
      });
    }
    if (lookup.type !== "deliverable" && lookup.type !== "task") {
      return err({
        code: "INVALID_EDGE_ENDPOINT",
        entity_id: targetId,
        message: `Target "${targetId}" is a ${lookup.type}; only deliverables and tasks can be bulk-wired.`,
      });
    }
    if (lookup.type === "deliverable") {
      if (!directBundleEntityIds.has(targetId)) {
        return err({
          code: "INVALID_FIELD",
          entity_id: targetId,
          message: `Deliverable "${targetId}" does not belong to bundle "${bundleId}".`,
        });
      }
      if (isResolvedDeliverable(lookup.entity)) {
        return err({
          code: "INVALID_FIELD",
          entity_id: targetId,
          message: `Cannot bulk-wire resolved deliverable "${targetId}" (status "${lookup.entity.status}").`,
        });
      }
    } else {
      if (!directBundleEntityIds.has(targetId) && !taskFulfillsBundleDeliverable.has(targetId)) {
        return err({
          code: "INVALID_FIELD",
          entity_id: targetId,
          message: `Task "${targetId}" neither belongs to bundle "${bundleId}" nor fulfills a deliverable in it.`,
        });
      }
      if (isResolvedTask(lookup.entity)) {
        return err({
          code: "INVALID_FIELD",
          entity_id: targetId,
          message: `Cannot bulk-wire resolved task "${targetId}" (status "${lookup.entity.status}").`,
        });
      }
    }
  }

  const alreadyLinkedToGate = new Set<EntityId>();
  for (const edge of graph.edges.depends_on) {
    if (edge.to_id === gateId) {
      alreadyLinkedToGate.add(edge.from_id);
    }
  }

  const wiredIds: EntityId[] = [];
  const alreadyLinkedIds: EntityId[] = [];
  for (const targetId of deduplicatedIds) {
    if (alreadyLinkedToGate.has(targetId)) {
      alreadyLinkedIds.push(targetId);
    } else {
      wiredIds.push(targetId);
    }
  }

  if (wiredIds.length === 0) {
    return ok({
      graph,
      wired_ids: [],
      already_linked_ids: alreadyLinkedIds,
    });
  }

  const newDependsOnEdges: DependsOnEdge[] = wiredIds.map((targetId) => ({
    from_id: targetId,
    to_id: gateId,
  }));
  const candidateGraph: CasaOpsGraph = {
    ...graph,
    edges: {
      ...graph.edges,
      depends_on: [...graph.edges.depends_on, ...newDependsOnEdges],
    },
  };

  const gprec = buildPrecedenceGraph(candidateGraph);
  const cycle = detectPrecedenceCycle(candidateGraph, gprec);
  if (cycle !== null) {
    return err({
      code: "G_PREC_CYCLE",
      message: cycle.message,
      cycle,
    });
  }

  const existingTimelineIds = new Set(graph.timeline.map((entry) => entry.id));
  const timelineIdResult = resolveAuxiliaryId(existingTimelineIds, undefined, ctx, "timeline");
  if (!timelineIdResult.ok) {
    return timelineIdResult;
  }

  const timelineEntry: TimelineEntry = {
    id: timelineIdResult.value,
    entity_id: bundleId,
    created_at: now,
    kind: "system",
    event: {
      type: "bulk_wired_gate",
      gate_id: gateId,
      gate_title: gateLookup.entity.title,
      bundle_id: bundleId,
      bundle_title: bundleLookup.entity.title,
    },
  };

  const nextGraph: CasaOpsGraph = {
    ...candidateGraph,
    timeline: [...graph.timeline, timelineEntry],
  };

  return ok({
    graph: nextGraph,
    wired_ids: wiredIds,
    already_linked_ids: alreadyLinkedIds,
  });
}

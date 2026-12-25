import {
  compareIds,
  getEntity,
  getOwnRecordValue,
  isResolvedDeliverable,
  isResolvedTask,
} from "../graph";
import { err, ok, type Result } from "../result";
import type {
  BulkWireCycleItem,
  BulkWireInheritsItem,
  BulkWirePreCheckedItem,
  BulkWirePreview,
  CasaOpsGraph,
  Deliverable,
  DomainError,
  EntityId,
  Task,
} from "../types";
import { checkCandidateEdge } from "./candidateEdge";

/**
 * Classifies Bundle Deliverables, direct Bundle Tasks, and non-bundled unresolved
 * FULFILLS Tasks of gated Bundle Deliverables into strictly mutually exclusive
 * buckets for bulk-wiring a Gate to a Bundle without mutating the graph.
 */
export function previewBulkWireGateToBundle(
  graph: CasaOpsGraph,
  gateId: EntityId,
  bundleId: EntityId,
): Result<BulkWirePreview, DomainError> {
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

  const alreadyLinkedToGate = new Set<EntityId>();
  for (const edge of graph.edges.depends_on) {
    if (edge.to_id === gateId) {
      alreadyLinkedToGate.add(edge.from_id);
    }
  }

  const directDeliverableMap = new Map<EntityId, Deliverable>();
  const directTaskMap = new Map<EntityId, Task>();
  for (const edge of graph.edges.in_bundle) {
    if (edge.bundle_id !== bundleId) {
      continue;
    }
    const deliverable = getOwnRecordValue(graph.deliverables, edge.entity_id);
    if (deliverable !== undefined) {
      directDeliverableMap.set(edge.entity_id, deliverable);
      continue;
    }
    const task = getOwnRecordValue(graph.tasks, edge.entity_id);
    if (task !== undefined) {
      directTaskMap.set(edge.entity_id, task);
    }
  }

  const preChecked: BulkWirePreCheckedItem[] = [];
  const uncheckedEarlyWorkIds: EntityId[] = [];
  const inheritsViaDeliverable: BulkWireInheritsItem[] = [];
  const alreadyLinkedIds: EntityId[] = [];
  const wouldCreateCycle: BulkWireCycleItem[] = [];
  const resolvedSkippedIds: EntityId[] = [];

  // Stage A — Direct Bundle Deliverables (deterministic compareIds order)
  const gatedBundleDeliverables = new Set<EntityId>();
  const sortedDirectDeliverables = [...directDeliverableMap.values()].sort((a, b) =>
    compareIds(a.id, b.id),
  );

  for (const deliverable of sortedDirectDeliverables) {
    if (isResolvedDeliverable(deliverable)) {
      resolvedSkippedIds.push(deliverable.id);
      continue;
    }
    if (alreadyLinkedToGate.has(deliverable.id)) {
      alreadyLinkedIds.push(deliverable.id);
      gatedBundleDeliverables.add(deliverable.id);
      continue;
    }
    const edgeCheck = checkCandidateEdge(graph, {
      type: "depends_on",
      from_id: deliverable.id,
      to_id: gateId,
    });
    if (!edgeCheck.allowed && edgeCheck.code === "G_PREC_CYCLE" && edgeCheck.cycle !== undefined) {
      wouldCreateCycle.push({
        entity_id: deliverable.id,
        entity_type: "deliverable",
        cycle: edgeCheck.cycle,
      });
      continue;
    }
    preChecked.push({
      entity_id: deliverable.id,
      entity_type: "deliverable",
      is_tbd: false,
    });
    gatedBundleDeliverables.add(deliverable.id);
  }

  // Index unresolved Tasks fulfilling >= 1 Deliverable in gated_bundle_deliverables
  const taskToGatedDeliverables = new Map<EntityId, Set<EntityId>>();
  for (const edge of graph.edges.fulfills) {
    if (!gatedBundleDeliverables.has(edge.deliverable_id)) {
      continue;
    }
    const task = getOwnRecordValue(graph.tasks, edge.task_id);
    if (task === undefined || isResolvedTask(task)) {
      continue;
    }
    let viaSet = taskToGatedDeliverables.get(edge.task_id);
    if (viaSet === undefined) {
      viaSet = new Set<EntityId>();
      taskToGatedDeliverables.set(edge.task_id, viaSet);
    }
    viaSet.add(edge.deliverable_id);
  }

  // Stage B — Direct Bundle Tasks (strict 6-step precedence)
  const sortedDirectTasks = [...directTaskMap.values()].sort((a, b) => compareIds(a.id, b.id));
  for (const task of sortedDirectTasks) {
    if (isResolvedTask(task)) {
      resolvedSkippedIds.push(task.id);
      continue;
    }
    if (alreadyLinkedToGate.has(task.id)) {
      alreadyLinkedIds.push(task.id);
      continue;
    }
    const edgeCheck = checkCandidateEdge(graph, {
      type: "depends_on",
      from_id: task.id,
      to_id: gateId,
    });
    if (!edgeCheck.allowed && edgeCheck.code === "G_PREC_CYCLE" && edgeCheck.cycle !== undefined) {
      wouldCreateCycle.push({
        entity_id: task.id,
        entity_type: "task",
        cycle: edgeCheck.cycle,
      });
      continue;
    }
    const viaDeliverables = taskToGatedDeliverables.get(task.id);
    if (viaDeliverables !== undefined) {
      inheritsViaDeliverable.push({
        task_id: task.id,
        via_deliverable_ids: [...viaDeliverables].sort(compareIds),
        is_direct_bundle_member: true,
      });
      continue;
    }
    if (task.execution_type === "discovery" || task.execution_type === "outreach") {
      uncheckedEarlyWorkIds.push(task.id);
      continue;
    }
    preChecked.push({
      entity_id: task.id,
      entity_type: "task",
      is_tbd: task.execution_type === null,
    });
  }

  // Stage B — Non-Bundled Unresolved FULFILLS Tasks of gated_bundle_deliverables
  for (const [taskId, viaDeliverables] of taskToGatedDeliverables.entries()) {
    if (directTaskMap.has(taskId)) {
      continue;
    }
    if (alreadyLinkedToGate.has(taskId)) {
      alreadyLinkedIds.push(taskId);
    } else {
      inheritsViaDeliverable.push({
        task_id: taskId,
        via_deliverable_ids: [...viaDeliverables].sort(compareIds),
        is_direct_bundle_member: false,
      });
    }
  }

  inheritsViaDeliverable.sort((a, b) => compareIds(a.task_id, b.task_id));
  alreadyLinkedIds.sort(compareIds);
  resolvedSkippedIds.sort(compareIds);

  return ok({
    gate_id: gateId,
    bundle_id: bundleId,
    pre_checked: preChecked,
    unchecked_early_work_ids: uncheckedEarlyWorkIds,
    inherits_via_deliverable: inheritsViaDeliverable,
    already_linked_ids: alreadyLinkedIds,
    would_create_cycle: wouldCreateCycle,
    resolved_skipped_ids: resolvedSkippedIds,
    summary: {
      pre_checked_count: preChecked.length,
      unchecked_early_work_count: uncheckedEarlyWorkIds.length,
      inherits_via_deliverable_count: inheritsViaDeliverable.length,
      already_linked_count: alreadyLinkedIds.length,
      would_create_cycle_count: wouldCreateCycle.length,
      resolved_skipped_count: resolvedSkippedIds.length,
    },
  });
}

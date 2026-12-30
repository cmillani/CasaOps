import {
  type CandidateEdgeCheck,
  type CasaOpsGraph,
  checkCandidateEdge,
  type EntityId,
} from "../../domain";
import type { PrecedenceCandidateOption } from "../precedence/PrecedenceCandidatePicker";
import type {
  DiscoveryDraftRow,
  DiscoveryPreviewContext,
  EligibleHoldDeliverable,
} from "./discoveryExpansionLogic";

export type ActivePickerState =
  | { readonly kind: "delivers"; readonly rowTempKey: string }
  | { readonly kind: "after"; readonly rowTempKey: string }
  | {
      readonly kind: "contact";
      readonly rowTempKey: string;
      readonly mode: "list" | "new" | "edit";
      readonly editingTempId?: string;
    }
  | { readonly kind: "space"; readonly rowTempKey: string }
  | { readonly kind: "bundle"; readonly rowTempKey: string };

export const ALLOWED_CHECK: CandidateEdgeCheck = { allowed: true };

export function sameIdOrderInsensitive(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  if (setA.size !== b.length) return false;
  for (const item of b) {
    if (!setA.has(item)) return false;
  }
  return true;
}

export function statusDisplayLabel(status: string): string {
  switch (status) {
    case "todo":
      return "To Do";
    case "in_progress":
      return "In Progress";
    case "planned":
      return "Planned";
    case "deferred":
      return "Paused";
    case "done":
      return "Done";
    case "locked":
      return "Locked";
    case "unlocked":
      return "Unlocked";
    default:
      return status;
  }
}

export interface DiscoveryPrecedencePickerData {
  readonly row: DiscoveryDraftRow;
  readonly options: readonly PrecedenceCandidateOption[];
  readonly previewIdToTempKey: ReadonlyMap<EntityId, string>;
}

export function buildDeliversPickerData(
  graph: CasaOpsGraph,
  rows: readonly DiscoveryDraftRow[],
  rowTempKey: string,
  previewContext: DiscoveryPreviewContext,
  eligibleHoldDeliverables: readonly EligibleHoldDeliverable[],
): DiscoveryPrecedencePickerData | null {
  const row = rows.find((r) => r.tempKey === rowTempKey);
  if (row === undefined || row.kind !== "task") return null;
  const rowPreviewId = previewContext.previewIdByTempKey[row.tempKey];
  if (rowPreviewId === undefined) return null;

  const options: PrecedenceCandidateOption[] = [];
  const previewIdToTempKey = new Map<EntityId, string>();

  // (a) Newly drafted Deliverable rows at top with "New" pill
  for (let i = 0; i < rows.length; i += 1) {
    const candidateRow = rows[i];
    if (candidateRow === undefined || candidateRow.kind !== "deliverable") continue;
    const candidatePreviewId = previewContext.previewIdByTempKey[candidateRow.tempKey];
    if (candidatePreviewId === undefined) continue;
    previewIdToTempKey.set(candidatePreviewId, candidateRow.tempKey);
    const isSelected = row.fulfillsTempKeys.includes(candidateRow.tempKey);
    const check = isSelected
      ? ALLOWED_CHECK
      : checkCandidateEdge(previewContext.previewGraph, {
          type: "fulfills",
          task_id: rowPreviewId,
          deliverable_id: candidatePreviewId,
        });
    options.push({
      id: candidatePreviewId,
      entityType: "deliverable",
      title: candidateRow.title.trim() || `Step #${i + 1} (Untitled)`,
      statusLabel: "Draft Deliverable",
      badgeText: "New",
      check,
      isSelected,
    });
  }

  // (b) Existing active deliverables (downstream deliverables pinned first) + (c) done deliverables collapsed
  const downstreamIds = new Set(eligibleHoldDeliverables.map((d) => d.id));
  const allExisting = Object.values(graph.deliverables).filter((d) => d.status !== "canceled");
  const pinnedActive = allExisting.filter((d) => d.status !== "done" && downstreamIds.has(d.id));
  const otherActive = allExisting.filter((d) => d.status !== "done" && !downstreamIds.has(d.id));
  const doneDeliverables = allExisting.filter((d) => d.status === "done");

  for (const deliv of [...pinnedActive, ...otherActive, ...doneDeliverables]) {
    const isSelected = row.fulfillsTargetIds.includes(deliv.id);
    const check = isSelected
      ? ALLOWED_CHECK
      : checkCandidateEdge(previewContext.previewGraph, {
          type: "fulfills",
          task_id: rowPreviewId,
          deliverable_id: deliv.id,
        });
    options.push({
      id: deliv.id,
      entityType: "deliverable",
      title: deliv.title,
      statusLabel: statusDisplayLabel(deliv.status),
      isResolved: deliv.status === "done",
      badgeText: downstreamIds.has(deliv.id) && deliv.status !== "done" ? "Related" : undefined,
      check,
      isSelected,
    });
  }

  return { row, options, previewIdToTempKey };
}

export function buildAfterPickerData(
  graph: CasaOpsGraph,
  discoveryExpansionTaskId: EntityId,
  rows: readonly DiscoveryDraftRow[],
  rowTempKey: string,
  previewContext: DiscoveryPreviewContext,
): DiscoveryPrecedencePickerData | null {
  const row = rows.find((r) => r.tempKey === rowTempKey);
  if (row === undefined) return null;
  const rowPreviewId = previewContext.previewIdByTempKey[row.tempKey];
  if (rowPreviewId === undefined) return null;

  const options: PrecedenceCandidateOption[] = [];
  const previewIdToTempKey = new Map<EntityId, string>();

  // Other draft rows in this drawer
  for (let i = 0; i < rows.length; i += 1) {
    const other = rows[i];
    if (other === undefined || other.tempKey === row.tempKey) continue;
    const otherPreviewId = previewContext.previewIdByTempKey[other.tempKey];
    if (otherPreviewId === undefined) continue;
    previewIdToTempKey.set(otherPreviewId, other.tempKey);
    const isSelected = row.dependsOnTempKeys.includes(other.tempKey);
    const check = isSelected
      ? ALLOWED_CHECK
      : checkCandidateEdge(previewContext.previewGraph, {
          type: "depends_on",
          from_id: rowPreviewId,
          to_id: otherPreviewId,
        });
    options.push({
      id: otherPreviewId,
      entityType: other.kind,
      title: other.title.trim() || `Step #${i + 1} (Untitled)`,
      statusLabel: other.kind === "task" ? "Draft Task" : "Draft Deliverable",
      badgeText: `Step #${i + 1}`,
      check,
      isSelected,
    });
  }

  // Existing blockable entities (Tasks, Deliverables, Gates; exclude discoveryId and canceled)
  for (const deliv of Object.values(graph.deliverables)) {
    if (deliv.status === "canceled") continue;
    const isSelected = row.dependsOnTargetIds.includes(deliv.id);
    const check = isSelected
      ? ALLOWED_CHECK
      : checkCandidateEdge(previewContext.previewGraph, {
          type: "depends_on",
          from_id: rowPreviewId,
          to_id: deliv.id,
        });
    options.push({
      id: deliv.id,
      entityType: "deliverable",
      title: deliv.title,
      statusLabel: statusDisplayLabel(deliv.status),
      isResolved: deliv.status === "done",
      check,
      isSelected,
    });
  }

  for (const gate of Object.values(graph.gates)) {
    const isSelected = row.dependsOnTargetIds.includes(gate.id);
    const check = isSelected
      ? ALLOWED_CHECK
      : checkCandidateEdge(previewContext.previewGraph, {
          type: "depends_on",
          from_id: rowPreviewId,
          to_id: gate.id,
        });
    options.push({
      id: gate.id,
      entityType: "gate",
      title: gate.title,
      statusLabel: statusDisplayLabel(gate.status),
      isResolved: gate.status === "unlocked",
      check,
      isSelected,
    });
  }

  for (const task of Object.values(graph.tasks)) {
    if (task.id === discoveryExpansionTaskId || task.status === "canceled") continue;
    const isSelected = row.dependsOnTargetIds.includes(task.id);
    const check = isSelected
      ? ALLOWED_CHECK
      : checkCandidateEdge(previewContext.previewGraph, {
          type: "depends_on",
          from_id: rowPreviewId,
          to_id: task.id,
        });
    options.push({
      id: task.id,
      entityType: "task",
      title: task.title,
      statusLabel: statusDisplayLabel(task.status),
      isResolved: task.status === "done",
      check,
      isSelected,
    });
  }

  return { row, options, previewIdToTempKey };
}

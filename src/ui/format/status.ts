import { type CasaOpsGraph, type DerivedGraphState, type EntityId, getEntity } from "../../domain";

export type LiveStatusTone =
  "blocked" | "waiting" | "paused" | "in_progress" | "actionable" | "done" | "neutral";

export interface LiveStatusInfo {
  readonly label: string;
  readonly tone: LiveStatusTone;
}

export function getLiveStatusInfo(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  entityId: EntityId,
): LiveStatusInfo {
  const lookup = getEntity(graph, entityId);
  if (lookup === null) {
    return { label: "Missing", tone: "neutral" };
  }
  switch (lookup.type) {
    case "task": {
      const task = lookup.entity;
      const d = derived.tasks[entityId];
      if (task.status === "done") return { label: "Done", tone: "done" };
      if (task.status === "canceled") return { label: "Canceled", tone: "neutral" };
      if (task.status === "deferred") return { label: "Paused", tone: "paused" };
      if (d?.is_effectively_deferred) return { label: "Paused", tone: "paused" };
      if (d?.is_blocked) return { label: "Blocked", tone: "blocked" };
      if (task.ball_in_court === "external") return { label: "Waiting", tone: "waiting" };
      return task.status === "in_progress"
        ? { label: "In Progress", tone: "in_progress" }
        : { label: "To Do", tone: "actionable" };
    }
    case "deliverable": {
      const deliv = lookup.entity;
      const d = derived.deliverables[entityId];
      if (deliv.status === "done") return { label: "Done", tone: "done" };
      if (deliv.status === "canceled") return { label: "Canceled", tone: "neutral" };
      if (deliv.status === "deferred") return { label: "Paused", tone: "paused" };
      if (d?.is_effectively_deferred) return { label: "Paused", tone: "paused" };
      if (d?.is_blocked) return { label: "Blocked", tone: "blocked" };
      return deliv.status === "in_progress"
        ? { label: "In Progress", tone: "in_progress" }
        : { label: "Planned", tone: "actionable" };
    }
    case "gate": {
      const gate = lookup.entity;
      const d = derived.gates[entityId];
      if (gate.status === "unlocked") return { label: "Unlocked", tone: "done" };
      if (d?.is_blocked || (d !== undefined && d.locked_sub_gate_count > 0)) {
        return { label: "Blocked", tone: "blocked" };
      }
      return { label: "Locked", tone: "waiting" };
    }
    case "space":
      return { label: "Space", tone: "neutral" };
    case "bundle":
      return { label: "Bundle", tone: "neutral" };
    case "contact":
      return { label: "Contact", tone: "neutral" };
    case "fixture":
      return { label: "Fixture", tone: "neutral" };
  }
}

export function getLiveStatusPill(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  entityId: EntityId,
): string {
  return getLiveStatusInfo(graph, derived, entityId).label;
}

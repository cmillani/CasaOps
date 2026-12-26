import {
  type AnyNodeStatus,
  type BlockingReason,
  type CasaOpsGraph,
  type EntityType,
  type ExecutionType,
  type GateBallInCourt,
  getEntityTitle,
  type Priority,
  type TimelineEntry,
} from "../../domain";

export const PRIORITY_LABELS: Record<Priority, { readonly short: string; readonly full: string }> =
  {
    P0: { short: "P0", full: "P0 — Urgent" },
    P1: { short: "P1", full: "P1 — High" },
    P2: { short: "P2", full: "P2 — Normal" },
    P3: { short: "P3", full: "P3 — Low" },
  };

export const EXECUTION_TYPE_LABELS: Record<ExecutionType | "tbd", string> = {
  diy: "DIY",
  outreach: "Outreach",
  purchase: "Purchase",
  vendor: "Vendor",
  coordination: "Coordination",
  discovery: "Discovery",
  tbd: "TBD",
};

export const BALL_IN_COURT_LABELS: Record<GateBallInCourt, string> = {
  me: "My Turn",
  external: "Waiting on External",
  none: "Passive / Date-Driven",
};

export const ENTITY_TYPE_LABELS: Record<EntityType, string> = {
  space: "Space",
  gate: "Gate",
  deliverable: "Deliverable",
  task: "Task",
  bundle: "Bundle",
  contact: "Contact",
};

const NODE_STATUS_LABELS: Record<AnyNodeStatus, string> = {
  todo: "To Do",
  in_progress: "In Progress",
  planned: "Planned",
  deferred: "Paused",
  done: "Done",
  canceled: "Canceled",
  locked: "Locked",
  unlocked: "Unlocked",
};

export function formatPriorityTooltip(
  priority: Priority,
  isInherited: boolean,
  sourceTitle: string | null,
): string {
  const full = PRIORITY_LABELS[priority].full;
  if (!isInherited) {
    return `${full} · Set directly on this item`;
  }
  if (sourceTitle !== null && sourceTitle.trim() !== "") {
    return `${full} · Elevated by ${sourceTitle.trim()}`;
  }
  return `${full} · Elevated by downstream work`;
}

export function formatTimelineEntry(entry: TimelineEntry, graph: CasaOpsGraph): string {
  if (entry.kind === "note") {
    return entry.text;
  }

  const { event } = entry;
  switch (event.type) {
    case "status_changed":
      return `Status changed from ${NODE_STATUS_LABELS[event.from_status]} to ${NODE_STATUS_LABELS[event.to_status]}`;
    case "ball_in_court_flipped":
      return `Turn changed from ${BALL_IN_COURT_LABELS[event.from_owner]} to ${BALL_IN_COURT_LABELS[event.to_owner]}`;
    case "gate_unlocked":
      return event.early_unlock ? "Gate unlocked early" : "Gate unlocked";
    case "prerequisite_canceled": {
      const title = getEntityTitle(graph, event.prerequisite_id) ?? event.prerequisite_title;
      return `Prerequisite canceled: ${title}`;
    }
    case "auto_reopened": {
      const title = getEntityTitle(graph, event.triggered_by_id) ?? event.triggered_by_title;
      return `Automatically reopened from ${NODE_STATUS_LABELS[event.from_status]} to ${NODE_STATUS_LABELS[event.to_status]} because ${title} changed`;
    }
    case "discovery_expanded": {
      const count = event.spawned_ids.length;
      return `Expanded discovery into ${count} ${count === 1 ? "item" : "items"}`;
    }
    case "bulk_wired_gate": {
      const gateTitle = getEntityTitle(graph, event.gate_id) ?? event.gate_title;
      const bundleTitle = getEntityTitle(graph, event.bundle_id) ?? event.bundle_title;
      return `Linked gate ${gateTitle} to bundle ${bundleTitle}`;
    }
  }
}

export function describeBlockingReasons(
  reasons: readonly BlockingReason[],
  lockedSubGateCount: number,
): string {
  let dependsOnCount = 0;
  const unlockDates: string[] = [];
  let parentTaskCount = 0;
  let deliverableCount = 0;

  for (const reason of reasons) {
    switch (reason.kind) {
      case "depends_on":
        dependsOnCount += 1;
        break;
      case "unlock_date":
        unlockDates.push(reason.unlock_date);
        break;
      case "inherited_from_parent_task":
        parentTaskCount += 1;
        break;
      case "inherited_from_deliverable":
        deliverableCount += 1;
        break;
    }
  }

  const parts: string[] = [];
  if (dependsOnCount > 0) {
    parts.push(`${dependsOnCount} open ${dependsOnCount === 1 ? "prerequisite" : "prerequisites"}`);
  }
  if (unlockDates.length === 1) {
    parts.push(`unlock date ${unlockDates[0]}`);
  } else if (unlockDates.length > 1) {
    parts.push(`${unlockDates.length} unlock dates`);
  }
  if (parentTaskCount > 0) {
    parts.push(
      parentTaskCount === 1 ? "parent task blocker" : `${parentTaskCount} parent task blockers`,
    );
  }
  if (deliverableCount > 0) {
    parts.push(
      deliverableCount === 1 ? "deliverable blocker" : `${deliverableCount} deliverable blockers`,
    );
  }
  if (lockedSubGateCount > 0) {
    parts.push(
      `${lockedSubGateCount} locked ${lockedSubGateCount === 1 ? "sub-gate" : "sub-gates"}`,
    );
  }

  if (parts.length === 0) {
    return "Not blocked";
  }
  return `Blocked by ${parts.join(", ")}`;
}

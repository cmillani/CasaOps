import {
  type AnyNodeStatus,
  type BlockingReason,
  type BundleContactRole,
  type BundleKind,
  type CandidateEdgeDirectionHint,
  type CasaOpsGraph,
  type CycleHintCode,
  type EntityType,
  type ExecutionType,
  type GateBallInCourt,
  getEntityTitle,
  type Priority,
  type TimelineEntry,
} from "../../domain";
import type { ExplorePerspective } from "../routing/hashRouter";

export interface ExplorePerspectiveMeta {
  readonly id: ExplorePerspective;
  readonly label: string;
  readonly singularLabel: string;
  readonly hint: string;
}

export const EXPLORE_PERSPECTIVE_META: Record<ExplorePerspective, ExplorePerspectiveMeta> = {
  spaces: {
    id: "spaces",
    label: "Spaces",
    singularLabel: "Space",
    hint: "Rooms and zones in your home, plus pinned room measurements and links",
  },
  gates: {
    id: "gates",
    label: "Gates",
    singularLabel: "Gate",
    hint: "External blockers, approvals, or future unlock dates",
  },
  deliverables: {
    id: "deliverables",
    label: "Deliverables",
    singularLabel: "Deliverable",
    hint: "Finished physical outcomes or installations to complete in your home",
  },
  tasks: {
    id: "tasks",
    label: "Tasks",
    singularLabel: "Task",
    hint: "Concrete steps to do yourself, buy, quote, or research",
  },
  bundles: {
    id: "bundles",
    label: "Bundles",
    singularLabel: "Bundle",
    hint: "Cross-room vendor combos, work windows, or purchase batches — groups items without blocking them",
  },
  contacts: {
    id: "contacts",
    label: "Contacts",
    singularLabel: "Contact",
    hint: "Vendors, contractors, providers, and helpers",
  },
};

export const BUNDLE_KIND_LABELS: Record<BundleKind, string> = {
  vendor_quote: "Vendor Quote",
  work_window: "Work Window",
  purchase_batch: "Purchase Batch",
};

export const BUNDLE_CONTACT_ROLE_LABELS: Record<BundleContactRole, string> = {
  selected: "Selected",
  candidate: "Candidate",
  rejected: "Rejected",
};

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

export const EXECUTION_TYPE_HINTS: Record<ExecutionType | "tbd", string> = {
  diy: "Do it yourself",
  outreach: "Quotes or messages",
  purchase: "Buy item or material",
  vendor: "Contractor work",
  coordination: "Logistics or handoffs",
  discovery: "Research or scoping",
  tbd: "Type not set yet",
};

export const BALL_IN_COURT_LABELS: Record<GateBallInCourt, string> = {
  me: "My Turn",
  external: "Waiting on External",
  none: "Passive / Date-Driven",
};

export const BALL_IN_COURT_HINTS: Record<GateBallInCourt, string> = {
  me: "You can act now",
  external: "Waiting on someone else",
  none: "Waits for a calendar date or outside event with no active owner",
};

export const WAITING_ON_PAUSED_WORK_LABEL = "Waiting on paused work";

export const CYCLE_DIRECTION_HINT_LABELS: Record<CandidateEdgeDirectionHint, string> = {
  already_blocks_target: "Already blocks this item",
  waits_on_target: "Already waits on this item",
  already_ancestor: "Already part of this hierarchy",
  target_already_resolved: "Item is already finished",
  self_reference: "Cannot link an item to itself",
  duplicate: "Already linked",
  invalid_endpoint: "Cannot link these item types",
};

export const CYCLE_HINT_CODE_GUIDANCE: Record<CycleHintCode, string> = {
  use_depends_on_instead_of_fulfills:
    "Use Blocked By instead of Work to Deliver This when one step must happen before another.",
  use_depends_on_instead_of_parent_of:
    "Use Blocked By instead of nesting under a parent when one item simply waits on another.",
  existing_precedence_conflict:
    "Remove or reverse an existing link in this chain to avoid a circular dependency.",
};

export const ENTITY_TYPE_LABELS: Record<EntityType, string> = {
  space: "Space",
  gate: "Gate",
  deliverable: "Deliverable",
  task: "Task",
  bundle: "Bundle",
  contact: "Contact",
  fixture: "Fixture",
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
    case "occurrence_completed":
      return event.note !== undefined
        ? `Completed on ${event.completed_on} · ${event.note}`
        : `Completed on ${event.completed_on} (next due ${event.next_scheduled_date})`;
    case "occurrence_skipped":
      return event.note !== undefined
        ? `Skipped on ${event.skipped_on} · ${event.note}`
        : `Skipped on ${event.skipped_on} (next due ${event.next_scheduled_date})`;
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

export function describeGateUnlockGuard(
  blockingReasons: readonly BlockingReason[],
  lockedSubGateCount: number,
): string | null {
  let dependsOnCount = 0;
  let otherNonDateCount = 0;

  for (const reason of blockingReasons) {
    if (reason.kind === "depends_on") {
      dependsOnCount += 1;
    } else if (reason.kind !== "unlock_date") {
      otherNonDateCount += 1;
    }
  }

  const parts: string[] = [];
  if (dependsOnCount > 0) {
    parts.push(`${dependsOnCount} open ${dependsOnCount === 1 ? "prerequisite" : "prerequisites"}`);
  }
  if (otherNonDateCount > 0) {
    parts.push(`${otherNonDateCount} other ${otherNonDateCount === 1 ? "blocker" : "blockers"}`);
  }
  if (lockedSubGateCount > 0) {
    parts.push(
      `${lockedSubGateCount} locked ${lockedSubGateCount === 1 ? "sub-gate" : "sub-gates"}`,
    );
  }

  if (parts.length === 0) {
    return null;
  }
  return `Cannot unlock yet: waiting on ${parts.join(" and ")}`;
}

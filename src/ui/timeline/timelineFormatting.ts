import {
  type AnyNodeStatus,
  type CasaOpsGraph,
  type EntityId,
  type EntityType,
  getEntity,
  getEntityTitle,
  type IsoTimestamp,
  type TimelineEntry,
} from "../../domain";
import { BALL_IN_COURT_LABELS } from "../format/labels";

export interface TimelineEntityChip {
  readonly id: EntityId;
  readonly label: string;
  readonly entityType: EntityType;
}

export interface FormattedTimelineDisplay {
  readonly kind: "note" | "system";
  readonly text: string;
  readonly chips: readonly TimelineEntityChip[];
  readonly overflowChips: readonly TimelineEntityChip[];
  readonly deletedCount: number;
}

const MONTH_ABBREVIATIONS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const TIMELINE_STATUS_LABELS: Readonly<Record<AnyNodeStatus, string>> = {
  todo: "To Do",
  in_progress: "In Progress",
  planned: "Planned",
  deferred: "Paused (Deferred)",
  done: "Done",
  canceled: "Canceled",
  locked: "Locked",
  unlocked: "Unlocked",
};

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const MAX_INLINE_DISCOVERY_CHIPS = 3;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatShiftedTime(date: Date): string {
  return `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}`;
}

/**
 * Formats an ISO timestamp deterministically relative to `nowIso` and an
 * injectable `timezoneOffsetMinutes` (matching `Date.prototype.getTimezoneOffset()`,
 * defaulting to `0` for UTC) using fixed English month abbreviations.
 */
export function formatTimelineTimestamp(
  createdAtIso: IsoTimestamp,
  nowIso: IsoTimestamp,
  timezoneOffsetMinutes = 0,
): string {
  const createdMs = Date.parse(createdAtIso);
  const nowMs = Date.parse(nowIso);

  if (Number.isNaN(createdMs) || Number.isNaN(nowMs)) {
    return createdAtIso;
  }

  const diffMs = nowMs - createdMs;
  if (diffMs < MS_PER_MINUTE) {
    return "Just now";
  }

  if (diffMs < MS_PER_HOUR) {
    const minutes = Math.floor(diffMs / MS_PER_MINUTE);
    return `${minutes}m ago`;
  }

  const offsetMs = timezoneOffsetMinutes * MS_PER_MINUTE;
  const createdShifted = new Date(createdMs - offsetMs);
  const nowShifted = new Date(nowMs - offsetMs);
  const timePart = formatShiftedTime(createdShifted);

  const createdDayStart = Date.UTC(
    createdShifted.getUTCFullYear(),
    createdShifted.getUTCMonth(),
    createdShifted.getUTCDate(),
  );
  const nowDayStart = Date.UTC(
    nowShifted.getUTCFullYear(),
    nowShifted.getUTCMonth(),
    nowShifted.getUTCDate(),
  );
  const dayDiff = Math.round((nowDayStart - createdDayStart) / MS_PER_DAY);

  if (dayDiff === 0) {
    return `Today · ${timePart}`;
  }

  if (dayDiff === 1) {
    return `Yesterday · ${timePart}`;
  }

  const month = MONTH_ABBREVIATIONS[createdShifted.getUTCMonth()] ?? "Jan";
  const day = createdShifted.getUTCDate();
  const year = createdShifted.getUTCFullYear();

  if (year === nowShifted.getUTCFullYear()) {
    return `${month} ${day} · ${timePart}`;
  }

  return `${month} ${day}, ${year} · ${timePart}`;
}

/**
 * Filters timeline entries to `entityId` and orders strictly descending by
 * `Date.parse(entry.created_at)`, tie-breaking by reverse `timeline` insertion index.
 */
export function orderEntityTimeline(
  timeline: readonly TimelineEntry[],
  entityId: EntityId,
): readonly TimelineEntry[] {
  const ranked: {
    readonly entry: TimelineEntry;
    readonly epochMs: number;
    readonly index: number;
  }[] = [];

  for (let index = 0; index < timeline.length; index += 1) {
    const entry = timeline[index];
    if (entry === undefined || entry.entity_id !== entityId) {
      continue;
    }
    ranked.push({
      entry,
      epochMs: Date.parse(entry.created_at),
      index,
    });
  }

  ranked.sort((a, b) => {
    const aValid = !Number.isNaN(a.epochMs);
    const bValid = !Number.isNaN(b.epochMs);
    if (aValid && bValid && b.epochMs !== a.epochMs) {
      return b.epochMs - a.epochMs;
    }
    if (aValid !== bValid) {
      return aValid ? -1 : 1;
    }
    return b.index - a.index;
  });

  return ranked.map((item) => item.entry);
}

function resolveLiveChip(graph: CasaOpsGraph, entityId: EntityId): TimelineEntityChip | null {
  const found = getEntity(graph, entityId);
  if (found === undefined || found === null) {
    return null;
  }
  const title = getEntityTitle(graph, entityId);
  if (title === undefined || title === null) {
    return null;
  }
  return {
    id: entityId,
    label: title,
    entityType: found.type,
  };
}

/**
 * Maps any TimelineEntry (user note or one of the 7 SystemTimelineEvent variants)
 * into plain-English copy, clickable live entity chips, overflow chips, and deleted counts.
 */
export function formatTimelineDisplay(
  entry: TimelineEntry,
  graph: CasaOpsGraph,
): FormattedTimelineDisplay {
  if (entry.kind === "note") {
    return {
      kind: "note",
      text: entry.text,
      chips: [],
      overflowChips: [],
      deletedCount: 0,
    };
  }

  const { event } = entry;
  switch (event.type) {
    case "status_changed": {
      const fromLabel = TIMELINE_STATUS_LABELS[event.from_status];
      const toLabel = TIMELINE_STATUS_LABELS[event.to_status];
      return {
        kind: "system",
        text: `Status changed from ${fromLabel} to ${toLabel}`,
        chips: [],
        overflowChips: [],
        deletedCount: 0,
      };
    }

    case "ball_in_court_flipped": {
      const fromTurn = BALL_IN_COURT_LABELS[event.from_owner];
      const toTurn = BALL_IN_COURT_LABELS[event.to_owner];
      return {
        kind: "system",
        text: `Turn changed from ${fromTurn} to ${toTurn}`,
        chips: [],
        overflowChips: [],
        deletedCount: 0,
      };
    }

    case "gate_unlocked":
      return {
        kind: "system",
        text: event.early_unlock
          ? "Gate unlocked early (before scheduled unlock date)"
          : "Gate unlocked",
        chips: [],
        overflowChips: [],
        deletedCount: 0,
      };

    case "prerequisite_canceled": {
      const liveChip = resolveLiveChip(graph, event.prerequisite_id);
      if (liveChip !== null) {
        return {
          kind: "system",
          text: `Prerequisite "${liveChip.label}" was canceled — verify whether scope or dependencies changed`,
          chips: [liveChip],
          overflowChips: [],
          deletedCount: 0,
        };
      }
      return {
        kind: "system",
        text: `Prerequisite "${event.prerequisite_title} (deleted)" was canceled — verify whether scope or dependencies changed`,
        chips: [],
        overflowChips: [],
        deletedCount: 1,
      };
    }

    case "auto_reopened": {
      const fromLabel = TIMELINE_STATUS_LABELS[event.from_status];
      const toLabel = TIMELINE_STATUS_LABELS[event.to_status];
      const liveChip = resolveLiveChip(graph, event.triggered_by_id);
      if (liveChip !== null) {
        return {
          kind: "system",
          text: `Automatically reopened from ${fromLabel} to ${toLabel} because "${liveChip.label}" was reopened`,
          chips: [liveChip],
          overflowChips: [],
          deletedCount: 0,
        };
      }
      return {
        kind: "system",
        text: `Automatically reopened from ${fromLabel} to ${toLabel} because "${event.triggered_by_title} (deleted)" was reopened`,
        chips: [],
        overflowChips: [],
        deletedCount: 1,
      };
    }

    case "discovery_expanded": {
      const liveChips: TimelineEntityChip[] = [];
      let deletedCount = 0;
      for (const spawnedId of event.spawned_ids) {
        const liveChip = resolveLiveChip(graph, spawnedId);
        if (liveChip !== null) {
          liveChips.push(liveChip);
        } else {
          deletedCount += 1;
        }
      }
      const total = event.spawned_ids.length;
      return {
        kind: "system",
        text: `Expanded discovery into ${total} ${total === 1 ? "follow-up item" : "follow-up items"}`,
        chips: liveChips.slice(0, MAX_INLINE_DISCOVERY_CHIPS),
        overflowChips: liveChips.slice(MAX_INLINE_DISCOVERY_CHIPS),
        deletedCount,
      };
    }

    case "bulk_wired_gate": {
      const gateChip = resolveLiveChip(graph, event.gate_id);
      const bundleChip = resolveLiveChip(graph, event.bundle_id);
      const chips: TimelineEntityChip[] = [];
      let deletedCount = 0;

      const gateLabel = gateChip !== null ? gateChip.label : `${event.gate_title} (deleted)`;
      if (gateChip !== null) {
        chips.push(gateChip);
      } else {
        deletedCount += 1;
      }

      const bundleLabel =
        bundleChip !== null ? bundleChip.label : `${event.bundle_title} (deleted)`;
      if (bundleChip !== null) {
        chips.push(bundleChip);
      } else {
        deletedCount += 1;
      }

      return {
        kind: "system",
        text: `Linked gate "${gateLabel}" across "${bundleLabel}"`,
        chips,
        overflowChips: [],
        deletedCount,
      };
    }

    case "occurrence_completed":
      return {
        kind: "system",
        text:
          event.note !== undefined
            ? `Completed on ${event.completed_on} (next due ${event.next_scheduled_date}) · ${event.note}`
            : `Completed on ${event.completed_on} (next due ${event.next_scheduled_date})`,
        chips: [],
        overflowChips: [],
        deletedCount: 0,
      };

    case "occurrence_skipped":
      return {
        kind: "system",
        text:
          event.note !== undefined
            ? `Skipped on ${event.skipped_on} (next due ${event.next_scheduled_date}) · ${event.note}`
            : `Skipped on ${event.skipped_on} (next due ${event.next_scheduled_date})`,
        chips: [],
        overflowChips: [],
        deletedCount: 0,
      };
  }
}

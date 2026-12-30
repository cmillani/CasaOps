import { describe, expect, it } from "vitest";
import {
  type CasaOpsGraph,
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSpace,
  createTask,
  type EntityId,
  type IsoTimestamp,
  type MutationContext,
  type TimelineEntry,
} from "../../domain";
import {
  formatTimelineDisplay,
  formatTimelineTimestamp,
  orderEntityTimeline,
} from "./timelineFormatting";

function makeCtx(idPrefix: string, now: IsoTimestamp = "2026-04-10T10:00:00Z"): MutationContext {
  let seq = 0;
  return {
    now,
    nextId: () => {
      seq += 1;
      return `${idPrefix}_${seq}`;
    },
  };
}

function unwrap<T>(result: { readonly ok: true; readonly value: T } | { readonly ok: false }): T {
  if (!result.ok) {
    throw new Error("Expected domain mutation to succeed in test fixture");
  }
  return result.value;
}

function buildFixtureGraph(): {
  graph: CasaOpsGraph;
  spaceId: EntityId;
  gateId: EntityId;
  deliverableId: EntityId;
  taskIds: readonly EntityId[];
  bundleId: EntityId;
  contactId: EntityId;
} {
  let graph = createEmptyGraph();
  const ctx = makeCtx("fmt");

  const spaceOut = unwrap(createSpace(graph, { title: "Main Hallway" }, ctx));
  graph = spaceOut.graph;

  const gateOut = unwrap(
    createGate(
      graph,
      {
        title: "Permit Sign-Off",
        priority: "P1",
        ball_in_court: "external",
      },
      ctx,
    ),
  );
  graph = gateOut.graph;

  const delivOut = unwrap(
    createDeliverable(
      graph,
      {
        title: "Refinished Oak Floor",
        priority: "P1",
      },
      ctx,
    ),
  );
  graph = delivOut.graph;

  const taskIds: EntityId[] = [];
  for (const title of [
    "Measure Floor Area",
    "Order Underlayment",
    "Book Sanding Crew",
    "Verify Trim Clearance",
    "Inspect Final Seal",
  ]) {
    const taskOut = unwrap(
      createTask(
        graph,
        {
          title,
          priority: "P2",
          execution_type: "diy",
        },
        ctx,
      ),
    );
    graph = taskOut.graph;
    taskIds.push(taskOut.entity.id);
  }

  const bundleOut = unwrap(
    createBundle(
      graph,
      {
        title: "Flooring Combo",
        kind: "vendor_quote",
      },
      ctx,
    ),
  );
  graph = bundleOut.graph;

  const contactOut = unwrap(
    createContact(
      graph,
      {
        name: "Acme Flooring Co",
        role_or_trade: "Flooring",
      },
      ctx,
    ),
  );
  graph = contactOut.graph;

  return {
    graph,
    spaceId: spaceOut.entity.id,
    gateId: gateOut.entity.id,
    deliverableId: delivOut.entity.id,
    taskIds,
    bundleId: bundleOut.entity.id,
    contactId: contactOut.entity.id,
  };
}

describe("formatTimelineTimestamp", () => {
  it("returns 'Just now' for elapsed times under 1 minute and future clock skew", () => {
    expect(formatTimelineTimestamp("2026-04-10T12:00:00Z", "2026-04-10T12:00:00Z")).toBe(
      "Just now",
    );
    expect(formatTimelineTimestamp("2026-04-10T12:00:00Z", "2026-04-10T12:00:59Z")).toBe(
      "Just now",
    );
    // Future clock skew (createdAt > now)
    expect(formatTimelineTimestamp("2026-04-10T12:05:00Z", "2026-04-10T12:00:00Z")).toBe(
      "Just now",
    );
  });

  it("returns '<M>m ago' for elapsed times from 1 to 59 minutes", () => {
    expect(formatTimelineTimestamp("2026-04-10T11:59:00Z", "2026-04-10T12:00:00Z")).toBe("1m ago");
    expect(formatTimelineTimestamp("2026-04-10T11:15:30Z", "2026-04-10T12:00:00Z")).toBe("44m ago");
    expect(formatTimelineTimestamp("2026-04-10T11:01:00Z", "2026-04-10T12:00:59Z")).toBe("59m ago");
  });

  it("formats same calendar day as 'Today · HH:MM' and previous calendar day as 'Yesterday · HH:MM'", () => {
    expect(formatTimelineTimestamp("2026-04-10T08:05:00Z", "2026-04-10T14:30:00Z", 0)).toBe(
      "Today · 08:05",
    );
    expect(formatTimelineTimestamp("2026-04-09T21:45:00Z", "2026-04-10T02:00:00Z", 0)).toBe(
      "Yesterday · 21:45",
    );
  });

  it("respects injectable timezoneOffsetMinutes across midnight boundaries", () => {
    // 2026-04-10T01:30:00Z in UTC-3 (offset = +180) is 2026-04-09 22:30
    // 2026-04-10T15:00:00Z in UTC-3 (offset = +180) is 2026-04-10 12:00 -> Yesterday!
    expect(formatTimelineTimestamp("2026-04-10T01:30:00Z", "2026-04-10T15:00:00Z", 180)).toBe(
      "Yesterday · 22:30",
    );

    // 2026-04-09T23:15:00Z in UTC+2 (offset = -120) is 2026-04-10 01:15
    // 2026-04-10T08:00:00Z in UTC+2 (offset = -120) is 2026-04-10 10:00 -> Today!
    expect(formatTimelineTimestamp("2026-04-09T23:15:00Z", "2026-04-10T08:00:00Z", -120)).toBe(
      "Today · 01:15",
    );
  });

  it("formats older dates in same year as '<Mon D> · HH:MM' and different year as '<Mon D, YYYY> · HH:MM'", () => {
    expect(formatTimelineTimestamp("2026-01-05T09:07:00Z", "2026-04-10T12:00:00Z", 0)).toBe(
      "Jan 5 · 09:07",
    );
    expect(formatTimelineTimestamp("2025-12-28T16:40:00Z", "2026-04-10T12:00:00Z", 0)).toBe(
      "Dec 28, 2025 · 16:40",
    );
    // Year boundary yesterday: Dec 31 -> Jan 1 is still Yesterday
    expect(formatTimelineTimestamp("2025-12-31T20:00:00Z", "2026-01-01T10:00:00Z", 0)).toBe(
      "Yesterday · 20:00",
    );
  });
});

describe("orderEntityTimeline", () => {
  it("filters by entityId, sorts descending by created_at, and tie-breaks by reverse insertion index", () => {
    const entries: TimelineEntry[] = [
      {
        id: "tl_other",
        entity_id: "other_entity",
        created_at: "2026-04-10T12:00:00Z",
        kind: "note",
        text: "Unrelated entry",
      },
      {
        id: "tl_old",
        entity_id: "task_1",
        created_at: "2026-04-09T09:00:00Z",
        kind: "note",
        text: "Earlier note",
      },
      {
        id: "tl_sys_same_ts",
        entity_id: "task_1",
        created_at: "2026-04-10T10:00:00Z",
        kind: "system",
        event: {
          type: "status_changed",
          from_status: "todo",
          to_status: "in_progress",
        },
      },
      {
        id: "tl_companion_note_same_ts",
        entity_id: "task_1",
        created_at: "2026-04-10T10:00:00Z",
        kind: "note",
        text: "Companion note added right after system event",
      },
      {
        id: "tl_newest",
        entity_id: "task_1",
        created_at: "2026-04-10T11:30:00Z",
        kind: "note",
        text: "Newest note",
      },
    ];

    const ordered = orderEntityTimeline(entries, "task_1");
    expect(ordered.map((entry) => entry.id)).toEqual([
      "tl_newest",
      "tl_companion_note_same_ts",
      "tl_sys_same_ts",
      "tl_old",
    ]);
  });
});

describe("formatTimelineDisplay", () => {
  it("formats user notes verbatim with no chips", () => {
    const { graph, taskIds } = buildFixtureGraph();
    const entry: TimelineEntry = {
      id: "tl_note",
      entity_id: taskIds[0] as EntityId,
      created_at: "2026-04-10T10:00:00Z",
      kind: "note",
      text: "Measured 42 sq m across main hallway.",
    };

    expect(formatTimelineDisplay(entry, graph)).toEqual({
      kind: "note",
      text: "Measured 42 sq m across main hallway.",
      chips: [],
      overflowChips: [],
      deletedCount: 0,
    });
  });

  it("formats status_changed with plain-English labels including Paused (Deferred)", () => {
    const { graph, taskIds } = buildFixtureGraph();
    const entry1: TimelineEntry = {
      id: "tl_1",
      entity_id: taskIds[0] as EntityId,
      created_at: "2026-04-10T10:00:00Z",
      kind: "system",
      event: {
        type: "status_changed",
        from_status: "planned",
        to_status: "deferred",
      },
    };
    const entry2: TimelineEntry = {
      id: "tl_2",
      entity_id: taskIds[0] as EntityId,
      created_at: "2026-04-10T10:01:00Z",
      kind: "system",
      event: {
        type: "status_changed",
        from_status: "todo",
        to_status: "in_progress",
      },
    };

    expect(formatTimelineDisplay(entry1, graph)).toEqual({
      kind: "system",
      text: "Status changed from Planned to Paused (Deferred)",
      chips: [],
      overflowChips: [],
      deletedCount: 0,
    });
    expect(formatTimelineDisplay(entry2, graph).text).toBe(
      "Status changed from To Do to In Progress",
    );
  });

  it("formats ball_in_court_flipped using plain-English turn labels", () => {
    const { graph, gateId } = buildFixtureGraph();
    const entry: TimelineEntry = {
      id: "tl_bic",
      entity_id: gateId,
      created_at: "2026-04-10T10:00:00Z",
      kind: "system",
      event: {
        type: "ball_in_court_flipped",
        from_owner: "me",
        to_owner: "external",
      },
    };

    expect(formatTimelineDisplay(entry, graph)).toEqual({
      kind: "system",
      text: "Turn changed from My Turn to Waiting on External",
      chips: [],
      overflowChips: [],
      deletedCount: 0,
    });

    const passiveEntry: TimelineEntry = {
      ...entry,
      event: {
        type: "ball_in_court_flipped",
        from_owner: "external",
        to_owner: "none",
      },
    };
    expect(formatTimelineDisplay(passiveEntry, graph).text).toBe(
      "Turn changed from Waiting on External to Passive / Date-Driven",
    );
  });

  it("formats gate_unlocked for both regular and early unlock", () => {
    const { graph, gateId } = buildFixtureGraph();
    const regular: TimelineEntry = {
      id: "tl_u1",
      entity_id: gateId,
      created_at: "2026-04-10T10:00:00Z",
      kind: "system",
      event: { type: "gate_unlocked", early_unlock: false },
    };
    const early: TimelineEntry = {
      id: "tl_u2",
      entity_id: gateId,
      created_at: "2026-04-10T10:05:00Z",
      kind: "system",
      event: { type: "gate_unlocked", early_unlock: true },
    };

    expect(formatTimelineDisplay(regular, graph).text).toBe("Gate unlocked");
    expect(formatTimelineDisplay(early, graph).text).toBe(
      "Gate unlocked early (before scheduled unlock date)",
    );
  });

  it("formats prerequisite_canceled with live chip or graceful (deleted) fallback", () => {
    const { graph, gateId, taskIds } = buildFixtureGraph();
    const liveEntry: TimelineEntry = {
      id: "tl_pc_live",
      entity_id: taskIds[0] as EntityId,
      created_at: "2026-04-10T10:00:00Z",
      kind: "system",
      event: {
        type: "prerequisite_canceled",
        prerequisite_id: gateId,
        prerequisite_title: "Permit Sign-Off",
      },
    };

    expect(formatTimelineDisplay(liveEntry, graph)).toEqual({
      kind: "system",
      text: 'Prerequisite "Permit Sign-Off" was canceled — verify whether scope or dependencies changed',
      chips: [{ id: gateId, label: "Permit Sign-Off", entityType: "gate" }],
      overflowChips: [],
      deletedCount: 0,
    });

    const deletedEntry: TimelineEntry = {
      id: "tl_pc_del",
      entity_id: taskIds[0] as EntityId,
      created_at: "2026-04-10T10:05:00Z",
      kind: "system",
      event: {
        type: "prerequisite_canceled",
        prerequisite_id: "missing_gate_id",
        prerequisite_title: "Old Inspection",
      },
    };

    expect(formatTimelineDisplay(deletedEntry, graph)).toEqual({
      kind: "system",
      text: 'Prerequisite "Old Inspection (deleted)" was canceled — verify whether scope or dependencies changed',
      chips: [],
      overflowChips: [],
      deletedCount: 1,
    });
  });

  it("formats auto_reopened with live chip or graceful (deleted) fallback", () => {
    const { graph, deliverableId, taskIds } = buildFixtureGraph();
    const liveEntry: TimelineEntry = {
      id: "tl_ar_live",
      entity_id: deliverableId,
      created_at: "2026-04-10T10:00:00Z",
      kind: "system",
      event: {
        type: "auto_reopened",
        from_status: "done",
        to_status: "in_progress",
        triggered_by_id: taskIds[0] as EntityId,
        triggered_by_title: "Measure Floor Area",
      },
    };

    expect(formatTimelineDisplay(liveEntry, graph)).toEqual({
      kind: "system",
      text: 'Automatically reopened from Done to In Progress because "Measure Floor Area" was reopened',
      chips: [{ id: taskIds[0] as EntityId, label: "Measure Floor Area", entityType: "task" }],
      overflowChips: [],
      deletedCount: 0,
    });

    const deletedEntry: TimelineEntry = {
      id: "tl_ar_del",
      entity_id: deliverableId,
      created_at: "2026-04-10T10:05:00Z",
      kind: "system",
      event: {
        type: "auto_reopened",
        from_status: "done",
        to_status: "planned",
        triggered_by_id: "deleted_task_id",
        triggered_by_title: "Old Subtask",
      },
    };

    expect(formatTimelineDisplay(deletedEntry, graph)).toEqual({
      kind: "system",
      text: 'Automatically reopened from Done to Planned because "Old Subtask (deleted)" was reopened',
      chips: [],
      overflowChips: [],
      deletedCount: 1,
    });
  });

  it("formats discovery_expanded with up to 3 chips, overflowChips, and deletedCount", () => {
    const { graph, taskIds } = buildFixtureGraph();
    const entry: TimelineEntry = {
      id: "tl_disc",
      entity_id: taskIds[0] as EntityId,
      created_at: "2026-04-10T10:00:00Z",
      kind: "system",
      event: {
        type: "discovery_expanded",
        spawned_ids: [
          taskIds[0] as EntityId,
          taskIds[1] as EntityId,
          taskIds[2] as EntityId,
          taskIds[3] as EntityId,
          "deleted_spawn_1",
          "deleted_spawn_2",
        ],
      },
    };

    const result = formatTimelineDisplay(entry, graph);
    expect(result.kind).toBe("system");
    expect(result.text).toBe("Expanded discovery into 6 follow-up items");
    expect(result.chips).toEqual([
      { id: taskIds[0] as EntityId, label: "Measure Floor Area", entityType: "task" },
      { id: taskIds[1] as EntityId, label: "Order Underlayment", entityType: "task" },
      { id: taskIds[2] as EntityId, label: "Book Sanding Crew", entityType: "task" },
    ]);
    expect(result.overflowChips).toEqual([
      { id: taskIds[3] as EntityId, label: "Verify Trim Clearance", entityType: "task" },
    ]);
    expect(result.deletedCount).toBe(2);

    const singularEntry: TimelineEntry = {
      id: "tl_disc_1",
      entity_id: taskIds[0] as EntityId,
      created_at: "2026-04-10T10:05:00Z",
      kind: "system",
      event: {
        type: "discovery_expanded",
        spawned_ids: [taskIds[1] as EntityId],
      },
    };
    expect(formatTimelineDisplay(singularEntry, graph).text).toBe(
      "Expanded discovery into 1 follow-up item",
    );
  });

  it("formats bulk_wired_gate with live chips and graceful (deleted) fallback per endpoint", () => {
    const { graph, gateId, bundleId, taskIds } = buildFixtureGraph();
    const liveEntry: TimelineEntry = {
      id: "tl_bw_live",
      entity_id: taskIds[0] as EntityId,
      created_at: "2026-04-10T10:00:00Z",
      kind: "system",
      event: {
        type: "bulk_wired_gate",
        gate_id: gateId,
        gate_title: "Permit Sign-Off",
        bundle_id: bundleId,
        bundle_title: "Flooring Combo",
      },
    };

    expect(formatTimelineDisplay(liveEntry, graph)).toEqual({
      kind: "system",
      text: 'Linked gate "Permit Sign-Off" across "Flooring Combo"',
      chips: [
        { id: gateId, label: "Permit Sign-Off", entityType: "gate" },
        { id: bundleId, label: "Flooring Combo", entityType: "bundle" },
      ],
      overflowChips: [],
      deletedCount: 0,
    });

    const partialDeleted: TimelineEntry = {
      id: "tl_bw_partial",
      entity_id: taskIds[0] as EntityId,
      created_at: "2026-04-10T10:05:00Z",
      kind: "system",
      event: {
        type: "bulk_wired_gate",
        gate_id: "missing_gate",
        gate_title: "Archived Gate",
        bundle_id: bundleId,
        bundle_title: "Flooring Combo",
      },
    };

    expect(formatTimelineDisplay(partialDeleted, graph)).toEqual({
      kind: "system",
      text: 'Linked gate "Archived Gate (deleted)" across "Flooring Combo"',
      chips: [{ id: bundleId, label: "Flooring Combo", entityType: "bundle" }],
      overflowChips: [],
      deletedCount: 1,
    });

    const bothDeleted: TimelineEntry = {
      id: "tl_bw_both_deleted",
      entity_id: taskIds[0] as EntityId,
      created_at: "2026-04-10T10:10:00Z",
      kind: "system",
      event: {
        type: "bulk_wired_gate",
        gate_id: "missing_gate",
        gate_title: "Archived Gate",
        bundle_id: "missing_bundle",
        bundle_title: "Archived Combo",
      },
    };

    expect(formatTimelineDisplay(bothDeleted, graph)).toEqual({
      kind: "system",
      text: 'Linked gate "Archived Gate (deleted)" across "Archived Combo (deleted)"',
      chips: [],
      overflowChips: [],
      deletedCount: 2,
    });
  });

  it("formats occurrence_completed and occurrence_skipped with and without notes", () => {
    const { graph, taskIds } = buildFixtureGraph();
    const completedPlain: TimelineEntry = {
      id: "tl_occ_c1",
      entity_id: taskIds[0] as EntityId,
      created_at: "2026-04-10T10:00:00Z",
      kind: "system",
      event: {
        type: "occurrence_completed",
        completed_on: "2026-04-10",
        previous_scheduled_date: "2026-04-10",
        next_scheduled_date: "2026-07-10",
      },
    };
    const completedNote: TimelineEntry = {
      id: "tl_occ_c2",
      entity_id: taskIds[0] as EntityId,
      created_at: "2026-04-10T10:00:00Z",
      kind: "system",
      event: {
        type: "occurrence_completed",
        completed_on: "2026-04-10",
        previous_scheduled_date: "2026-04-10",
        next_scheduled_date: "2026-07-10",
        note: "Replaced MERV 11 filter",
      },
    };
    const skippedPlain: TimelineEntry = {
      id: "tl_occ_s1",
      entity_id: taskIds[0] as EntityId,
      created_at: "2026-04-10T10:05:00Z",
      kind: "system",
      event: {
        type: "occurrence_skipped",
        skipped_on: "2026-04-10",
        previous_scheduled_date: "2026-04-10",
        next_scheduled_date: "2026-05-10",
      },
    };
    const skippedNote: TimelineEntry = {
      id: "tl_occ_s2",
      entity_id: taskIds[0] as EntityId,
      created_at: "2026-04-10T10:05:00Z",
      kind: "system",
      event: {
        type: "occurrence_skipped",
        skipped_on: "2026-04-10",
        previous_scheduled_date: "2026-04-10",
        next_scheduled_date: "2026-05-10",
        note: "Away on trip",
      },
    };

    expect(formatTimelineDisplay(completedPlain, graph).text).toBe(
      "Completed on 2026-04-10 (next due 2026-07-10)",
    );
    expect(formatTimelineDisplay(completedNote, graph).text).toBe(
      "Completed on 2026-04-10 (next due 2026-07-10) · Replaced MERV 11 filter",
    );
    expect(formatTimelineDisplay(skippedPlain, graph).text).toBe(
      "Skipped on 2026-04-10 (next due 2026-05-10)",
    );
    expect(formatTimelineDisplay(skippedNote, graph).text).toBe(
      "Skipped on 2026-04-10 (next due 2026-05-10) · Away on trip",
    );
  });

  it("falls back gracefully on invalid timestamps in formatTimelineTimestamp", () => {
    expect(formatTimelineTimestamp("not-a-date", "2026-04-10T12:00:00Z")).toBe("not-a-date");
  });
});

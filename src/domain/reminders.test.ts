import { describe, expect, it } from "vitest";
import { deriveGraphState } from "./derive";
import {
  buildBrowserNotificationBatch,
  DEFAULT_REMINDER_PREFERENCES,
  evaluateReminders,
} from "./reminders";
import type {
  CasaOpsGraph,
  DerivedGraphState,
  EntityId,
  Gate,
  GraphEdges,
  IsoDate,
  ReminderItem,
  Task,
} from "./types";

const NOW = "2026-05-10T10:00:00Z";
const TODAY: IsoDate = "2026-05-10";

function deriveOrThrow(graph: CasaOpsGraph, today: IsoDate): DerivedGraphState {
  const result = deriveGraphState(graph, today);
  if (!result.ok) {
    throw new Error(`deriveGraphState failed: ${result.error.message}`);
  }
  return result.value;
}

function makeGate(id: EntityId, overrides: Partial<Gate> = {}): Gate {
  return {
    id,
    title: overrides.title ?? `Gate ${id}`,
    description: "",
    parent_id: null,
    status: "locked",
    unlock_date: null,
    ball_in_court: "external",
    follow_up_date: null,
    priority: null,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeTask(id: EntityId, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: overrides.title ?? `Task ${id}`,
    description: "",
    parent_id: null,
    execution_type: "diy",
    status: "todo",
    priority: "P2",
    ball_in_court: "me",
    follow_up_date: null,
    scheduled_date: null,
    recurrence: null,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function makeGraph(parts: {
  gates?: readonly Gate[];
  tasks?: readonly Task[];
  edges?: Partial<GraphEdges>;
}): CasaOpsGraph {
  return {
    spaces: {},
    gates: Object.fromEntries((parts.gates ?? []).map((e) => [e.id, e])),
    deliverables: {},
    tasks: Object.fromEntries((parts.tasks ?? []).map((e) => [e.id, e])),
    bundles: {},
    contacts: {},
    fixtures: {},
    edges: {
      depends_on: parts.edges?.depends_on ?? [],
      fulfills: parts.edges?.fulfills ?? [],
      advances: parts.edges?.advances ?? [],
      in_space: parts.edges?.in_space ?? [],
      in_bundle: parts.edges?.in_bundle ?? [],
      has_contact: parts.edges?.has_contact ?? [],
      targets: parts.edges?.targets ?? [],
    },
    timeline: [],
    reference_specs: [],
    cancellation_reviews: [],
    floor_plans: [],
    regions: [],
  };
}

describe("evaluateReminders", () => {
  it("coalesces same-entity same-day cues into 1 ReminderItem and excludes resolved/deferred entities", () => {
    const graph = makeGraph({
      tasks: [
        makeTask("t-coalesced", {
          title: "Replace water filter",
          scheduled_date: TODAY,
          follow_up_date: TODAY,
          priority: "P1",
        }),
        makeTask("t-done", {
          title: "Completed maintenance",
          status: "done",
          scheduled_date: TODAY,
        }),
        makeTask("t-deferred", {
          title: "Parked task",
          status: "deferred",
          scheduled_date: "2026-05-08",
        }),
        makeTask("t-canceled", {
          title: "Canceled task",
          status: "canceled",
          follow_up_date: "2026-05-08",
        }),
      ],
      gates: [
        makeGate("g-coalesced", {
          title: "Inspection approval",
          unlock_date: "2026-05-09",
          follow_up_date: "2026-05-09",
        }),
        makeGate("g-unlocked", {
          title: "Already unlocked",
          status: "unlocked",
          unlock_date: TODAY,
        }),
      ],
    });
    const derived = deriveOrThrow(graph, TODAY);

    const evaluation = evaluateReminders(graph, derived, TODAY);

    expect(evaluation.in_app_items).toHaveLength(2);
    expect(evaluation.overdue_count).toBe(1);
    expect(evaluation.due_today_count).toBe(1);
    expect(evaluation.tomorrow_scheduled_count).toBe(0);
    expect(evaluation.app_badge_count).toBe(2);

    const gateItem = evaluation.in_app_items[0];
    expect(gateItem?.entity_id).toBe("g-coalesced");
    expect(gateItem?.dedupe_key).toBe("g-coalesced:2026-05-09:2026-05-10");
    expect(gateItem?.primary_kind).toBe("gate_unlock");
    expect(gateItem?.kinds).toEqual(["gate_unlock", "follow_up"]);
    expect(gateItem?.urgency).toBe("overdue");

    const taskItem = evaluation.in_app_items[1];
    expect(taskItem?.entity_id).toBe("t-coalesced");
    expect(taskItem?.dedupe_key).toBe("t-coalesced:2026-05-10:2026-05-10");
    expect(taskItem?.primary_kind).toBe("scheduled");
    expect(taskItem?.kinds).toEqual(["scheduled", "follow_up"]);
    expect(taskItem?.urgency).toBe("today");

    expect(evaluation.calendar_toggle_badge).toEqual({
      text: "1 overdue",
      tone: "overdue",
      count: 1,
    });
    expect(evaluation.digest_headline).toBeTruthy();
  });

  it("handles scheduled_lead_days 0 vs 1 and excludes tomorrow from app_badge_count and non-scheduled kinds", () => {
    const graph = makeGraph({
      tasks: [
        makeTask("t-tmrw-sched", { title: "Flush water heater", scheduled_date: "2026-05-11" }),
        makeTask("t-tmrw-fu", { title: "Follow up tomorrow", follow_up_date: "2026-05-11" }),
      ],
      gates: [makeGate("g-tmrw", { title: "Gate tomorrow", unlock_date: "2026-05-11" })],
    });
    const derived = deriveOrThrow(graph, TODAY);

    const withLead1 = evaluateReminders(graph, derived, TODAY, {
      ...DEFAULT_REMINDER_PREFERENCES,
      scheduled_lead_days: 1,
    });
    expect(withLead1.in_app_items.map((i) => i.entity_id)).toEqual(["t-tmrw-sched"]);
    expect(withLead1.tomorrow_scheduled_count).toBe(1);
    expect(withLead1.app_badge_count).toBe(0);
    expect(withLead1.calendar_toggle_badge).toBeNull();
    expect(withLead1.digest_headline).toContain("1 scheduled tomorrow");

    const withLead0 = evaluateReminders(graph, derived, TODAY, {
      ...DEFAULT_REMINDER_PREFERENCES,
      scheduled_lead_days: 0,
    });
    expect(withLead0.in_app_items).toEqual([]);
    expect(withLead0.tomorrow_scheduled_count).toBe(0);
    expect(withLead0.digest_headline).toBeNull();
  });

  it("decouples in_app_items from browser notify_* flags and includes coalesced items if any kind is enabled", () => {
    const graph = makeGraph({
      tasks: [
        makeTask("t-sched-only", { title: "Scheduled only", scheduled_date: TODAY }),
        makeTask("t-both", {
          title: "Both scheduled and follow-up",
          scheduled_date: TODAY,
          follow_up_date: TODAY,
        }),
        makeTask("t-fu-only", { title: "Follow-up only", follow_up_date: TODAY }),
      ],
      gates: [makeGate("g-unlock", { title: "Gate today", unlock_date: TODAY })],
    });
    const derived = deriveOrThrow(graph, TODAY);

    const evalFollowUpOnly = evaluateReminders(graph, derived, TODAY, {
      ...DEFAULT_REMINDER_PREFERENCES,
      notify_scheduled: false,
      notify_follow_ups: true,
      notify_gate_unlocks: false,
    });

    // in_app_items ALWAYS includes all 4 regardless of browser notify_* flags
    expect(evalFollowUpOnly.in_app_items).toHaveLength(4);
    expect(evalFollowUpOnly.due_today_count).toBe(4);
    expect(evalFollowUpOnly.app_badge_count).toBe(4);

    // browser_notification_items includes t-fu-only AND coalesced t-both (since follow_up is enabled)
    expect(evalFollowUpOnly.browser_notification_items.map((i) => i.entity_id).sort()).toEqual([
      "t-both",
      "t-fu-only",
    ]);
  });

  it("applies calendar_toggle_badge priority: overdue > schedule_conflict > today > null", () => {
    const baseGate = makeGate("g-future", { title: "Future Gate", unlock_date: "2026-05-20" });

    // 1. Schedule conflict (1 date clash singular, even when task is scheduled in the future)
    const clashGraph = makeGraph({
      gates: [baseGate],
      tasks: [
        makeTask("t-today", { title: "Due today", scheduled_date: TODAY }),
        makeTask("t-clash", { title: "Clashing task", scheduled_date: "2026-05-14" }),
      ],
      edges: { depends_on: [{ from_id: "t-clash", to_id: "g-future" }] },
    });
    const clashEval = evaluateReminders(clashGraph, deriveOrThrow(clashGraph, TODAY), TODAY);
    expect(clashEval.schedule_conflict_count).toBe(1);
    expect(clashEval.calendar_toggle_badge).toEqual({
      text: "1 date clash",
      tone: "nudge",
      count: 1,
    });

    // 2. Multiple clashes pluralization
    const twoClashGraph = makeGraph({
      gates: [baseGate],
      tasks: [
        makeTask("t-clash-1", { scheduled_date: "2026-05-14" }),
        makeTask("t-clash-2", { scheduled_date: "2026-05-15" }),
      ],
      edges: {
        depends_on: [
          { from_id: "t-clash-1", to_id: "g-future" },
          { from_id: "t-clash-2", to_id: "g-future" },
        ],
      },
    });
    const twoClashEval = evaluateReminders(
      twoClashGraph,
      deriveOrThrow(twoClashGraph, TODAY),
      TODAY,
    );
    expect(twoClashEval.calendar_toggle_badge).toEqual({
      text: "2 date clashes",
      tone: "nudge",
      count: 2,
    });

    // 3. Today only (no overdue, no conflicts)
    const todayGraph = makeGraph({
      tasks: [makeTask("t-today", { scheduled_date: TODAY })],
    });
    const todayEval = evaluateReminders(todayGraph, deriveOrThrow(todayGraph, TODAY), TODAY);
    expect(todayEval.calendar_toggle_badge).toEqual({
      text: "1 today",
      tone: "calendar",
      count: 1,
    });

    // 4. Empty -> null
    const emptyGraph = makeGraph({});
    const emptyEval = evaluateReminders(emptyGraph, deriveOrThrow(emptyGraph, TODAY), TODAY);
    expect(emptyEval.calendar_toggle_badge).toBeNull();
    expect(emptyEval.digest_headline).toBeNull();
  });
});

describe("buildBrowserNotificationBatch", () => {
  function makeReminder(
    id: string,
    urgency: "overdue" | "today" | "tomorrow",
    targetDate: IsoDate,
  ): ReminderItem {
    return {
      dedupe_key: `${id}:${targetDate}:${TODAY}`,
      entity_id: id,
      entity_type: "task",
      primary_kind: "scheduled",
      kinds: ["scheduled"],
      target_date: targetDate,
      urgency,
      title: `Task ${id}`,
      effective_priority: "P2",
      has_schedule_conflict: false,
    };
  }

  it("returns mode 'none' when all items are already notified", () => {
    const item = makeReminder("t1", "today", TODAY);
    const batch = buildBrowserNotificationBatch([item], [item.dedupe_key]);
    expect(batch).toEqual({
      mode: "none",
      items: [],
      summary_title: null,
      summary_body: null,
    });
  });

  it("returns mode 'individual' for 1 or 2 unnotified items and accepts a Set ledger", () => {
    const item1 = makeReminder("t1", "overdue", "2026-05-09");
    const item2 = makeReminder("t2", "today", TODAY);
    const item3 = makeReminder("t3", "tomorrow", "2026-05-11");
    const batch = buildBrowserNotificationBatch([item1, item2, item3], new Set([item3.dedupe_key]));
    expect(batch.mode).toBe("individual");
    expect(batch.items.map((i) => i.entity_id)).toEqual(["t1", "t2"]);
    expect(batch.summary_title).toBeNull();
    expect(batch.summary_body).toBeNull();
  });

  it("collapses >= 3 items into 'CasaOps — Today's Schedule' when no tomorrow item is present", () => {
    const items = [
      makeReminder("t1", "overdue", "2026-05-08"),
      makeReminder("t2", "overdue", "2026-05-09"),
      makeReminder("t3", "today", TODAY),
    ];
    const batch = buildBrowserNotificationBatch(items, []);
    expect(batch.mode).toBe("summary");
    expect(batch.items).toHaveLength(3);
    expect(batch.summary_title).toBe("CasaOps — Today's Schedule");
    expect(batch.summary_body).toBe("3 items need attention (2 overdue, 1 today)");
  });

  it("uses 'CasaOps — Upcoming Schedule' when >= 3 batch includes any tomorrow item and reconciles counts", () => {
    const items = [
      makeReminder("t1", "overdue", "2026-05-04"),
      makeReminder("t2", "overdue", "2026-05-05"),
      makeReminder("t3", "overdue", "2026-05-06"),
      makeReminder("t4", "overdue", "2026-05-07"),
      makeReminder("t5", "overdue", "2026-05-08"),
      makeReminder("t6", "overdue", "2026-05-09"),
      makeReminder("t7", "today", TODAY),
      makeReminder("t8", "today", TODAY),
      makeReminder("t9", "tomorrow", "2026-05-11"),
    ];
    const batch = buildBrowserNotificationBatch(items, []);
    expect(batch.mode).toBe("summary");
    expect(batch.summary_title).toBe("CasaOps — Upcoming Schedule");
    expect(batch.summary_body).toBe(
      "8 items need attention (6 overdue, 2 today) + 1 scheduled tomorrow",
    );
  });

  it("handles >= 3 tomorrow-only items and 1-attention + 2-tomorrow summary phrasing with dedupe", () => {
    const tomorrowItems = [
      makeReminder("t1", "tomorrow", "2026-05-11"),
      makeReminder("t1", "tomorrow", "2026-05-11"), // duplicate dedupe_key ignored
      makeReminder("t2", "tomorrow", "2026-05-11"),
      makeReminder("t3", "tomorrow", "2026-05-11"),
    ];
    const tomorrowBatch = buildBrowserNotificationBatch(tomorrowItems, []);
    expect(tomorrowBatch.mode).toBe("summary");
    expect(tomorrowBatch.items).toHaveLength(3);
    expect(tomorrowBatch.summary_title).toBe("CasaOps — Upcoming Schedule");
    expect(tomorrowBatch.summary_body).toBe("3 items scheduled tomorrow");

    const singularAttentionBatch = buildBrowserNotificationBatch(
      [
        makeReminder("t-today", "today", TODAY),
        makeReminder("t-tmrw-1", "tomorrow", "2026-05-11"),
        makeReminder("t-tmrw-2", "tomorrow", "2026-05-11"),
      ],
      [],
    );
    expect(singularAttentionBatch.mode).toBe("summary");
    expect(singularAttentionBatch.summary_title).toBe("CasaOps — Upcoming Schedule");
    expect(singularAttentionBatch.summary_body).toBe(
      "1 item needs attention (1 today) + 2 scheduled tomorrow",
    );
  });

  it("sorts reminders deterministically across urgency, conflicts, date, kind, priority, title, and id", () => {
    const graph = makeGraph({
      gates: [
        makeGate("g-blocker", { title: "Future Blocker", unlock_date: "2026-05-20" }),
        makeGate("g-today", { title: "Gate Today", unlock_date: TODAY, priority: "P0" }),
      ],
      tasks: [
        makeTask("t-od-older", { title: "Older Overdue", scheduled_date: "2026-05-07" }),
        makeTask("t-od-conflict", { title: "Conflict Overdue", scheduled_date: "2026-05-09" }),
        makeTask("t-today-b", { title: "Same", priority: "P1", scheduled_date: TODAY }),
        makeTask("t-today-a", { title: "Same", priority: "P1", scheduled_date: TODAY }),
        makeTask("t-today-fu", { title: "Follow-up", priority: "P0", follow_up_date: TODAY }),
        makeTask("t-tmrw", { title: "Tomorrow", scheduled_date: "2026-05-11" }),
      ],
      edges: {
        depends_on: [{ from_id: "t-od-conflict", to_id: "g-blocker" }],
      },
    });
    const evalResult = evaluateReminders(graph, deriveOrThrow(graph, TODAY), TODAY, {
      ...DEFAULT_REMINDER_PREFERENCES,
      notify_scheduled: false,
      notify_follow_ups: false,
      notify_gate_unlocks: true,
    });

    expect(evalResult.in_app_items.map((i) => i.entity_id)).toEqual([
      "t-od-conflict",
      "t-od-older",
      "t-today-a",
      "t-today-b",
      "g-today",
      "t-today-fu",
      "t-tmrw",
    ]);
    expect(evalResult.in_app_items[0]?.has_schedule_conflict).toBe(true);
    expect(evalResult.browser_notification_items.map((i) => i.entity_id)).toEqual(["g-today"]);
    expect(evalResult.digest_headline).toBe("2 overdue · 4 due today · 1 scheduled tomorrow");
  });

  it("suppresses overdue, today, and tomorrow scheduled reminders for blocked recurring tasks while allowing unblocked routines (AC-2)", () => {
    const rule = { mode: "after_completion", interval: 1, unit: "month" } as const;
    const graph = makeGraph({
      gates: [makeGate("g-ren", { title: "Renovation Complete", unlock_date: "2026-06-01" })],
      tasks: [
        makeTask("t-rec-blocked-od", {
          title: "Blocked Overdue Routine",
          recurrence: rule,
          scheduled_date: "2026-05-08",
        }),
        makeTask("t-rec-blocked-today", {
          title: "Blocked Today Routine",
          recurrence: rule,
          scheduled_date: "2026-05-10",
        }),
        makeTask("t-rec-blocked-tmrw", {
          title: "Blocked Tomorrow Routine",
          recurrence: rule,
          scheduled_date: "2026-05-11",
        }),
        makeTask("t-rec-active-od", {
          title: "Active Overdue Routine",
          recurrence: rule,
          scheduled_date: "2026-05-09",
        }),
        makeTask("t-rec-active-tmrw", {
          title: "Active Tomorrow Routine",
          recurrence: rule,
          scheduled_date: "2026-05-11",
        }),
      ],
      edges: {
        depends_on: [
          { from_id: "t-rec-blocked-od", to_id: "g-ren" },
          { from_id: "t-rec-blocked-today", to_id: "g-ren" },
          { from_id: "t-rec-blocked-tmrw", to_id: "g-ren" },
        ],
      },
    });

    const res = evaluateReminders(graph, deriveOrThrow(graph, TODAY), TODAY);

    expect(res.in_app_items.map((i) => i.entity_id)).toEqual([
      "t-rec-active-od",
      "t-rec-active-tmrw",
    ]);
    expect(res.overdue_count).toBe(1);
    expect(res.due_today_count).toBe(0);
    expect(res.tomorrow_scheduled_count).toBe(1);
    // Past blocked routine does not count as a schedule conflict, while today/tomorrow in-window clashes do
    expect(res.schedule_conflict_count).toBe(2);
  });
});

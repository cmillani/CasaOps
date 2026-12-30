import { describe, expect, it } from "vitest";
import {
  buildTestGraph,
  DEFAULT_NOW,
  DEFAULT_TODAY,
  makeDeliverable,
  makeGate,
  makeTask,
} from "../../test/domainFixtures";
import { buildPrecedenceGraph } from "../gprec";
import { buildGraphIndex, getOwnRecordValue } from "../graph";
import type { CasaOpsGraph, DerivedGraphState, EntityId, IsoDate } from "../types";
import { deriveCoreState } from "./core";
import { computeOperationalQueuesAndBadges, sortActionableNow } from "./queues";

function runQueues(graph: CasaOpsGraph, today: IsoDate = DEFAULT_TODAY) {
  const index = buildGraphIndex(graph);
  const gprec = buildPrecedenceGraph(graph, index);
  const core = deriveCoreState(graph, index, gprec, today);
  const { queues, focus_badges } = computeOperationalQueuesAndBadges(graph, index, core, today);
  const derived: DerivedGraphState = {
    today,
    gates: core.gates,
    deliverables: core.deliverables,
    tasks: core.tasks,
    queues,
    focus_badges,
    space_rollups: {},
    bundle_rollups: {},
    task_contact_fallbacks: {},
  };
  return { core, queues, focus_badges, derived };
}

describe("computeOperationalQueuesAndBadges (AC-11)", () => {
  describe("ready_to_complete_or_unlock", () => {
    it("routes ready tasks, deliverables, umbrella gates, and leaf date gates with exact sorting", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_UMBRELLA", { title: "Alpha Umbrella", ball_in_court: "none" }),
          makeGate("G_SUB_OK", {
            title: "Sub Done",
            parent_id: "G_UMBRELLA",
            status: "unlocked",
          }),
          makeGate("G_LEAF_DATE", {
            title: "Alpha Date Gate",
            ball_in_court: "none",
            unlock_date: "2026-04-15",
            priority: "P1",
          }),
          makeGate("G_UMBRELLA_FUTURE", {
            title: "Future Umbrella",
            unlock_date: "2026-05-01",
          }),
          makeGate("G_UMBRELLA_FUTURE_SUB", {
            title: "Early Unlocked Sub",
            parent_id: "G_UMBRELLA_FUTURE",
            status: "unlocked",
          }),
          makeGate("G_DATE_ME", {
            title: "Date Reached My Action",
            ball_in_court: "me",
            unlock_date: "2026-04-14",
            priority: "P2",
          }),
        ],
        deliverables: [
          makeDeliverable("D_READY", { title: "Alpha Deliverable", priority: "P1" }),
          makeDeliverable("D_PREP_ONLY", { title: "Prep Only Deliverable", priority: "P2" }),
          makeDeliverable("D_DOWNSTREAM", { title: "Downstream Consumer", priority: "P1" }),
        ],
        tasks: [
          makeTask("T_DELIVERY_DONE", { execution_type: "vendor", status: "done" }),
          makeTask("T_PREP_DONE", { execution_type: "outreach", status: "done" }),
          makeTask("T_PREP_GRANDCHILD", {
            parent_id: "T_PREP_DONE",
            execution_type: "diy",
            status: "done",
          }),
          makeTask("T_PARENT_READY", { title: "Alpha Task", priority: "P1" }),
          makeTask("T_CHILD_DONE", { parent_id: "T_PARENT_READY", status: "done" }),
          makeTask("T_CHILD_CANCELED", { parent_id: "T_PARENT_READY", status: "canceled" }),
          makeTask("T_ALL_CANCELED_PARENT", {
            title: "All Canceled Parent",
            priority: "P2",
            ball_in_court: "me",
          }),
          makeTask("T_ONLY_CANCELED_CHILD", {
            parent_id: "T_ALL_CANCELED_PARENT",
            status: "canceled",
          }),
          // Active ADVANCES task on G_LEAF_DATE must NOT hide G_LEAF_DATE from ready_to_complete_or_unlock
          makeTask("T_ADV_LEAF", {
            title: "Pushes Date Gate",
            priority: "P3",
            ball_in_court: "me",
          }),
        ],
        edges: {
          fulfills: [
            { task_id: "T_DELIVERY_DONE", deliverable_id: "D_READY" },
            { task_id: "T_PREP_DONE", deliverable_id: "D_PREP_ONLY" },
          ],
          depends_on: [{ from_id: "D_DOWNSTREAM", to_id: "G_UMBRELLA" }],
          advances: [{ task_id: "T_ADV_LEAF", gate_id: "G_LEAF_DATE" }],
        },
      });

      const { queues } = runQueues(graph, "2026-04-15");

      // G_UMBRELLA inherits P1 from D_DOWNSTREAM and has blast_radius 1 -> first!
      // G_LEAF_DATE, D_READY, T_PARENT_READY all have P1, blast_radius 0, same title prefix
      // -> tie-break by entity kind: gate < deliverable < task.
      expect(queues.ready_to_complete_or_unlock).toEqual([
        "G_UMBRELLA",
        "G_LEAF_DATE",
        "D_READY",
        "T_PARENT_READY",
      ]);

      // Future umbrella with unlocked sub-gates stays in upcoming_dates
      expect(queues.upcoming_dates).toEqual([
        {
          gate_id: "G_UMBRELLA_FUTURE",
          unlock_date: "2026-05-01",
          is_rollup_umbrella: true,
          locked_sub_gate_count: 0,
        },
      ]);

      // Prep-only deliverable goes to needs_next_action (does not inspect grandchild diy subtask)
      expect(queues.needs_next_action).toEqual([
        {
          entity_id: "D_PREP_ONLY",
          entity_type: "deliverable",
          reason: "no_delivery_step_yet",
        },
      ]);

      // All-canceled parent task and ball_in_court="me" past-date gate route to actionable_now
      expect(queues.actionable_now).toContain("T_ALL_CANCELED_PARENT");
      expect(queues.actionable_now).toContain("G_DATE_ME");
    });

    it("breaks ties by title case-insensitively, then exact code-unit, then id", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_2", { title: "alpha", priority: "P2" }),
          makeTask("T_1", { title: "Alpha", priority: "P2" }),
          makeTask("T_3", { title: "Alpha", priority: "P2" }),
          makeTask("T_C1", { parent_id: "T_1", status: "done" }),
          makeTask("T_C2", { parent_id: "T_2", status: "done" }),
          makeTask("T_C3", { parent_id: "T_3", status: "done" }),
        ],
      });

      const { queues } = runQueues(graph);
      // "Alpha" (code unit 65) < "alpha" (code unit 97), and T_1 < T_3 for identical titles
      expect(queues.ready_to_complete_or_unlock).toEqual(["T_1", "T_3", "T_2"]);
    });
  });

  describe("needs_next_action", () => {
    it("surfaces stalled deliverables, stalled active parent tasks without double-surfacing nested ancestors, and no_delivery_step_yet deliverables", () => {
      const graph = buildTestGraph({
        deliverables: [
          makeDeliverable("D_STALLED", { title: "Beta Stalled", priority: "P1" }),
          makeDeliverable("D_NO_STEP", { title: "Alpha No Step", priority: "P1" }),
          makeDeliverable("D_MIXED", { title: "Mixed Deliverable", priority: "P0" }),
          makeDeliverable("D_BLOCKED", { title: "Blocked Deliverable", priority: "P0" }),
          makeDeliverable("D_DEFERRED", {
            title: "Deferred Deliverable",
            priority: "P0",
            status: "deferred",
          }),
          makeDeliverable("D_AFTER_TASK", { title: "After Stalled Task", priority: "P1" }),
        ],
        tasks: [
          // Stalled deliverable fulfills task (deferred)
          makeTask("T_DEF_FULFILL", { status: "deferred", priority: "P2" }),
          // Mixed deliverable has 1 deferred and 1 active fulfills task -> rollup container, not stalled
          makeTask("T_MIXED_DEF", { status: "deferred" }),
          makeTask("T_MIXED_ACT", { status: "todo", ball_in_court: "me" }),
          // Nested active parent tasks: P_OUTER -> P_INNER -> T_CHILD_DEF
          // Only P_INNER should surface; P_OUTER must NOT double-surface
          makeTask("P_OUTER", { title: "Outer Active Parent", priority: "P0", status: "todo" }),
          makeTask("P_INNER", {
            title: "Inner Active Parent",
            parent_id: "P_OUTER",
            priority: "P1",
            status: "in_progress",
          }),
          makeTask("T_CHILD_DEF", { parent_id: "P_INNER", status: "deferred" }),
          // Standalone stalled parent task with blast radius 1 (higher than D_STALLED blast radius 0)
          makeTask("P_STALLED_HIGH_BLAST", {
            title: "Stalled High Blast",
            priority: "P1",
            status: "todo",
          }),
          makeTask("T_HIGH_BLAST_DEF", { parent_id: "P_STALLED_HIGH_BLAST", status: "deferred" }),
          // Blocker for D_BLOCKED
          makeTask("T_BLOCKER", { status: "todo", ball_in_court: "me" }),
        ],
        edges: {
          fulfills: [
            { task_id: "T_DEF_FULFILL", deliverable_id: "D_STALLED" },
            { task_id: "T_MIXED_DEF", deliverable_id: "D_MIXED" },
            { task_id: "T_MIXED_ACT", deliverable_id: "D_MIXED" },
          ],
          depends_on: [
            { from_id: "D_BLOCKED", to_id: "T_BLOCKER" },
            { from_id: "D_AFTER_TASK", to_id: "P_STALLED_HIGH_BLAST" },
          ],
        },
      });

      const { queues } = runQueues(graph);

      // P_INNER inherits P0 from P_OUTER -> comes first!
      // Next are P1 items: stalled_on_deferred_work before no_delivery_step_yet.
      // Among P1 stalled items: P_STALLED_HIGH_BLAST has blast_radius 1 > D_STALLED blast_radius 0.
      // Finally D_NO_STEP (P1, no_delivery_step_yet).
      expect(queues.needs_next_action).toEqual([
        { entity_id: "P_INNER", entity_type: "task", reason: "stalled_on_deferred_work" },
        {
          entity_id: "P_STALLED_HIGH_BLAST",
          entity_type: "task",
          reason: "stalled_on_deferred_work",
        },
        { entity_id: "D_STALLED", entity_type: "deliverable", reason: "stalled_on_deferred_work" },
        { entity_id: "D_NO_STEP", entity_type: "deliverable", reason: "no_delivery_step_yet" },
      ]);
    });

    it("sorts deliverable before task when priority, reason, and blast radius tie", () => {
      const graph = buildTestGraph({
        deliverables: [makeDeliverable("D_1", { title: "Zeta", priority: "P2" })],
        tasks: [
          makeTask("T_D_DEF", { status: "deferred" }),
          makeTask("T_PARENT", { title: "Alpha", priority: "P2", status: "todo" }),
          makeTask("T_P_DEF", { parent_id: "T_PARENT", status: "deferred" }),
        ],
        edges: {
          fulfills: [{ task_id: "T_D_DEF", deliverable_id: "D_1" }],
        },
      });

      const { queues } = runQueues(graph);
      expect(queues.needs_next_action).toEqual([
        { entity_id: "D_1", entity_type: "deliverable", reason: "stalled_on_deferred_work" },
        { entity_id: "T_PARENT", entity_type: "task", reason: "stalled_on_deferred_work" },
      ]);
    });
  });

  describe("prerequisite_canceled_review (overlapping strip)", () => {
    it("overlaps primary queues, ignores dismissed/resolved/deferred, and sorts by unblocked -> priority -> desc UTC epoch -> title -> id", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_OPEN_OLDER", { title: "Alpha", priority: "P1", ball_in_court: "me" }),
          makeTask("T_OPEN_NEWER", { title: "Zeta", priority: "P1", ball_in_court: "me" }),
          makeTask("T_BLOCKED_P0", { title: "Blocked P0", priority: "P0", ball_in_court: "me" }),
          makeTask("T_BLOCKER", { title: "Blocker", priority: "P3", ball_in_court: "me" }),
          makeTask("T_DEFERRED", { title: "Deferred", status: "deferred", priority: "P0" }),
          makeTask("T_DONE", { title: "Done", status: "done", priority: "P0" }),
          makeTask("T_DISMISSED", { title: "Dismissed Only", priority: "P0" }),
          makeTask("T_CANCELED_A", { status: "canceled" }),
          makeTask("T_CANCELED_B", { status: "canceled" }),
        ],
        edges: {
          depends_on: [{ from_id: "T_BLOCKED_P0", to_id: "T_BLOCKER" }],
        },
        cancellation_reviews: [
          {
            id: "R_2",
            dependent_id: "T_OPEN_OLDER",
            canceled_prerequisite_id: "T_CANCELED_A",
            canceled_at: "2026-04-15T01:00:00Z",
            dismissed_at: null,
          },
          // Timezone offset: 2026-04-14T23:30:00-02:00 === 2026-04-15T01:30:00Z (NEWER than 01:00Z!)
          {
            id: "R_3",
            dependent_id: "T_OPEN_NEWER",
            canceled_prerequisite_id: "T_CANCELED_B",
            canceled_at: "2026-04-14T23:30:00-02:00",
            dismissed_at: null,
          },
          {
            id: "R_1",
            dependent_id: "T_OPEN_NEWER",
            canceled_prerequisite_id: "T_CANCELED_A",
            canceled_at: "2026-04-14T10:00:00Z",
            dismissed_at: null,
          },
          {
            id: "R_4",
            dependent_id: "T_BLOCKED_P0",
            canceled_prerequisite_id: "T_CANCELED_A",
            canceled_at: "2026-04-15T10:00:00Z",
            dismissed_at: null,
          },
          {
            id: "R_5",
            dependent_id: "T_DEFERRED",
            canceled_prerequisite_id: "T_CANCELED_A",
            canceled_at: DEFAULT_NOW,
            dismissed_at: null,
          },
          {
            id: "R_6",
            dependent_id: "T_DONE",
            canceled_prerequisite_id: "T_CANCELED_A",
            canceled_at: DEFAULT_NOW,
            dismissed_at: null,
          },
          {
            id: "R_7",
            dependent_id: "T_DISMISSED",
            canceled_prerequisite_id: "T_CANCELED_A",
            canceled_at: DEFAULT_NOW,
            dismissed_at: "2026-04-15T13:00:00Z",
          },
        ],
      });

      const { queues } = runQueues(graph);

      expect(queues.prerequisite_canceled_review).toEqual([
        {
          entity_id: "T_OPEN_NEWER",
          entity_type: "task",
          review_ids: ["R_1", "R_3"],
          canceled_prerequisite_ids: ["T_CANCELED_A", "T_CANCELED_B"],
          latest_canceled_at: "2026-04-14T23:30:00-02:00",
        },
        {
          entity_id: "T_OPEN_OLDER",
          entity_type: "task",
          review_ids: ["R_2"],
          canceled_prerequisite_ids: ["T_CANCELED_A"],
          latest_canceled_at: "2026-04-15T01:00:00Z",
        },
        {
          entity_id: "T_BLOCKED_P0",
          entity_type: "task",
          review_ids: ["R_4"],
          canceled_prerequisite_ids: ["T_CANCELED_A"],
          latest_canceled_at: "2026-04-15T10:00:00Z",
        },
      ]);

      // Items also remain in their primary queues!
      expect(queues.actionable_now).toContain("T_OPEN_NEWER");
      expect(queues.actionable_now).toContain("T_OPEN_OLDER");
      expect(queues.blocked).toContain("T_BLOCKED_P0");
    });
  });

  describe("actionable_now and sortActionableNow", () => {
    it("supports both priority_first and most_unlocks_first with exact tie-breaking", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_ME", { title: "Alpha Gate", ball_in_court: "me", priority: "P1" }),
          makeGate("G_DELEGATED", { title: "Delegated Gate", ball_in_court: "me", priority: "P0" }),
        ],
        deliverables: [
          makeDeliverable("D_DEP_1", { priority: "P2" }),
          makeDeliverable("D_DEP_2", { priority: "P2" }),
          makeDeliverable("D_DEP_3", { priority: "P2" }),
        ],
        tasks: [
          makeTask("T_P1_TODO", {
            title: "Alpha Todo",
            priority: "P1",
            status: "todo",
            ball_in_court: "me",
          }),
          makeTask("T_P1_PROG", {
            title: "Zeta In Progress",
            priority: "P1",
            status: "in_progress",
            ball_in_court: "me",
          }),
          makeTask("T_P2_HIGH_UNLOCKS", {
            title: "Unlocks Three",
            priority: "P2",
            status: "todo",
            ball_in_court: "me",
          }),
          makeTask("T_PUSHES_GATE", {
            title: "Pushes Delegated",
            priority: "P3",
            status: "todo",
            ball_in_court: "me",
          }),
        ],
        edges: {
          depends_on: [
            { from_id: "D_DEP_1", to_id: "T_P2_HIGH_UNLOCKS" },
            { from_id: "D_DEP_2", to_id: "T_P2_HIGH_UNLOCKS" },
            { from_id: "D_DEP_3", to_id: "T_P2_HIGH_UNLOCKS" },
          ],
          advances: [{ task_id: "T_PUSHES_GATE", gate_id: "G_DELEGATED" }],
        },
      });

      const { queues, derived } = runQueues(graph);

      // T_PUSHES_GATE inherits P0 from G_DELEGATED (blast_radius 1: G_DELEGATED) -> first in priority_first
      // P1 group (all blast_radius 0): T_P1_PROG (in_progress) before G_ME ("Alpha Gate") before T_P1_TODO ("Alpha Todo")
      // P2 group: T_P2_HIGH_UNLOCKS (blast_radius 3)
      // G_DELEGATED is delegated -> excluded from actionable_now
      expect(queues.actionable_now).toEqual([
        "T_PUSHES_GATE",
        "T_P1_PROG",
        "G_ME",
        "T_P1_TODO",
        "T_P2_HIGH_UNLOCKS",
      ]);

      expect(sortActionableNow(derived, "priority_first")).toEqual(queues.actionable_now);
      expect(sortActionableNow(derived, "most_unlocks_first")).toEqual([
        "T_P2_HIGH_UNLOCKS", // blast_radius 3
        "T_PUSHES_GATE", // blast_radius 1
        "T_P1_PROG", // blast_radius 0, P1, in_progress
        "G_ME", // blast_radius 0, P1, gate ("Alpha Gate")
        "T_P1_TODO", // blast_radius 0, P1, todo ("Alpha Todo")
      ]);
    });
  });

  describe("waiting_on_third_parties, passive_watch, and focus_badges", () => {
    it("sorts waiting_on_third_parties by effective_overdue_date (including ancestor-delegated sub-gates), upcoming, null, priority, blast, title, id", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_PARENT", { title: "Parent Gate", ball_in_court: "none" }),
          makeGate("G_SUB_OVERDUE", {
            title: "Overdue Sub Gate",
            parent_id: "G_PARENT",
            ball_in_court: "none",
            follow_up_date: "2026-04-05",
          }),
          makeGate("G_WAIT_OVERDUE", {
            title: "External Overdue Gate",
            ball_in_court: "external",
            follow_up_date: "2026-04-10",
            priority: "P2",
          }),
          makeGate("G_PASSIVE_OVERDUE", {
            title: "Passive Overdue",
            ball_in_court: "none",
            follow_up_date: "2026-04-12",
            priority: "P2",
          }),
          makeGate("G_PASSIVE_UPCOMING", {
            title: "Passive Upcoming",
            ball_in_court: "none",
            follow_up_date: "2026-04-20",
            priority: "P1",
          }),
          makeGate("G_PASSIVE_NONE", {
            title: "Passive No Date",
            ball_in_court: "none",
            follow_up_date: null,
            priority: "P0",
          }),
          // Pushed by a ball_in_court="me" task -> must NOT add to waiting_overdue_count
          makeGate("G_ME_OVERDUE_PUSHED", {
            title: "Me Pushed Overdue Gate",
            ball_in_court: "none",
            follow_up_date: "2026-04-01",
          }),
        ],
        tasks: [
          // Own follow_up_date is upcoming, but pushes G_PARENT whose child G_SUB_OVERDUE is overdue 2026-04-05!
          makeTask("T_WAIT_GATE_OVERDUE", {
            title: "Pushes Umbrella With Overdue Sub",
            ball_in_court: "external",
            follow_up_date: "2026-04-25",
            priority: "P3",
          }),
          makeTask("T_WAIT_UPCOMING", {
            title: "Upcoming External",
            ball_in_court: "external",
            follow_up_date: "2026-04-18",
            priority: "P2",
          }),
          makeTask("T_WAIT_NULL_P1", {
            title: "No Date P1",
            ball_in_court: "external",
            follow_up_date: null,
            priority: "P1",
          }),
          makeTask("T_WAIT_NULL_P2", {
            title: "No Date P2",
            ball_in_court: "external",
            follow_up_date: null,
            priority: "P2",
          }),
          makeTask("T_ME_PUSHES_OVERDUE", {
            title: "My Action Pushing Overdue Gate",
            ball_in_court: "me",
            priority: "P2",
          }),
        ],
        edges: {
          advances: [
            { task_id: "T_WAIT_GATE_OVERDUE", gate_id: "G_PARENT" },
            { task_id: "T_ME_PUSHES_OVERDUE", gate_id: "G_ME_OVERDUE_PUSHED" },
          ],
        },
      });

      const { queues, focus_badges, core } = runQueues(graph, "2026-04-15");

      expect(core.tasks.T_WAIT_GATE_OVERDUE?.overdue_pushed_gate_ids).toEqual(["G_SUB_OVERDUE"]);
      expect(core.tasks.T_ME_PUSHES_OVERDUE?.overdue_pushed_gate_ids).toEqual([
        "G_ME_OVERDUE_PUSHED",
      ]);

      expect(queues.waiting_on_third_parties).toEqual([
        "T_WAIT_GATE_OVERDUE", // effective_overdue_date 2026-04-05
        "G_WAIT_OVERDUE", // effective_overdue_date 2026-04-10
        "T_WAIT_UPCOMING", // upcoming 2026-04-18
        "T_WAIT_NULL_P1", // null, P1
        "T_WAIT_NULL_P2", // null, P2
      ]);

      // G_SUB_OVERDUE and G_ME_OVERDUE_PUSHED are delegated -> NOT in passive_watch
      expect(queues.passive_watch).toEqual([
        "G_PASSIVE_OVERDUE",
        "G_PASSIVE_UPCOMING",
        "G_PASSIVE_NONE",
      ]);

      // passive_watch_overdue_count = 1 (G_PASSIVE_OVERDUE)
      // waiting_overdue_count = 2 (T_WAIT_GATE_OVERDUE + G_WAIT_OVERDUE) + 1 (passive) = 3
      // T_ME_PUSHES_OVERDUE is in actionable_now -> does NOT create a phantom waiting badge
      expect(focus_badges).toEqual({
        passive_watch_overdue_count: 1,
        waiting_overdue_count: 3,
        deferred_conflict_count: 0,
      });
    });

    it("handles equal UTC epoch reviews across gates/deliverables and min(own, pushed gate) overdue date selection", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_REVIEW", { title: "Review Gate", priority: "P2", ball_in_court: "external" }),
          makeGate("G_WAIT_UPCOMING", {
            title: "External Upcoming Gate",
            ball_in_court: "external",
            follow_up_date: "2026-04-17",
            priority: "P2",
          }),
          makeGate("G_PUSHED_NEWER", {
            title: "Pushed Gate Newer",
            ball_in_court: "none",
            follow_up_date: "2026-04-12",
          }),
          makeGate("G_PUSHED_OLDER", {
            title: "Pushed Gate Older",
            ball_in_court: "none",
            follow_up_date: "2026-04-02",
          }),
        ],
        deliverables: [makeDeliverable("D_REVIEW", { title: "Review Deliv", priority: "P2" })],
        tasks: [
          makeTask("T_CANCELED", { status: "canceled" }),
          makeTask("T_OWN_OLDER", {
            title: "Own Older Overdue",
            ball_in_court: "external",
            follow_up_date: "2026-04-05",
            priority: "P2",
          }),
          makeTask("T_PUSHED_OLDEST", {
            title: "Pushed Oldest Overdue",
            ball_in_court: "external",
            follow_up_date: "2026-04-10",
            priority: "P3",
          }),
        ],
        edges: {
          advances: [
            { task_id: "T_OWN_OLDER", gate_id: "G_PUSHED_NEWER" },
            { task_id: "T_PUSHED_OLDEST", gate_id: "G_PUSHED_OLDER" },
          ],
        },
        cancellation_reviews: [
          {
            id: "R_B",
            dependent_id: "G_REVIEW",
            canceled_prerequisite_id: "T_CANCELED",
            canceled_at: "2026-04-15T01:00:00Z",
            dismissed_at: null,
          },
          // Same UTC instant as R_B, smaller ID R_A -> deterministically wins tie
          {
            id: "R_A",
            dependent_id: "G_REVIEW",
            canceled_prerequisite_id: "T_CANCELED",
            canceled_at: "2026-04-14T23:00:00-02:00",
            dismissed_at: null,
          },
          {
            id: "R_C",
            dependent_id: "D_REVIEW",
            canceled_prerequisite_id: "T_CANCELED",
            canceled_at: "2026-04-15T01:00:00Z",
            dismissed_at: null,
          },
        ],
      });

      const { queues } = runQueues(graph, "2026-04-15");

      // Both reviews have same unblocked, P2, and UTC instant -> title tie-break: "Review Deliv" < "Review Gate"
      expect(queues.prerequisite_canceled_review).toEqual([
        {
          entity_id: "D_REVIEW",
          entity_type: "deliverable",
          review_ids: ["R_C"],
          canceled_prerequisite_ids: ["T_CANCELED"],
          latest_canceled_at: "2026-04-15T01:00:00Z",
        },
        {
          entity_id: "G_REVIEW",
          entity_type: "gate",
          review_ids: ["R_A", "R_B"],
          canceled_prerequisite_ids: ["T_CANCELED"],
          latest_canceled_at: "2026-04-14T23:00:00-02:00",
        },
      ]);

      // T_PUSHED_OLDEST effective_overdue = 2026-04-02 < T_OWN_OLDER effective_overdue = 2026-04-05 < G_WAIT_UPCOMING (2026-04-17) < G_REVIEW (null)
      expect(queues.waiting_on_third_parties).toEqual([
        "T_PUSHED_OLDEST",
        "T_OWN_OLDER",
        "G_WAIT_UPCOMING",
        "G_REVIEW",
      ]);
    });
  });

  describe("upcoming_dates and blocked", () => {
    it("routes date-only gates to upcoming_dates and dual-blocked gates, blocked umbrellas, and date-waiting dependents to blocked", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_SOON", {
            title: "Soon Gate",
            unlock_date: "2026-04-20",
            priority: "P2",
          }),
          makeGate("G_LATER_UMBRELLA", {
            title: "Later Umbrella",
            unlock_date: "2026-05-10",
            priority: "P1",
          }),
          makeGate("G_LATER_SUB", {
            title: "Locked Sub",
            parent_id: "G_LATER_UMBRELLA",
            ball_in_court: "none",
          }),
          makeGate("G_DUAL", {
            title: "Dual Blocked Gate",
            unlock_date: "2026-04-18",
            priority: "P1",
          }),
          makeGate("G_BLOCKED_UMBRELLA", {
            title: "Blocked Umbrella",
            priority: "P1",
          }),
          makeGate("G_BLOCKED_UMBRELLA_SUB", {
            title: "Sub of Blocked Umbrella",
            parent_id: "G_BLOCKED_UMBRELLA",
            ball_in_court: "me",
          }),
        ],
        deliverables: [
          makeDeliverable("D_DATE_WAIT", { title: "Waits On Date Gate", priority: "P1" }),
          makeDeliverable("D_TASK_WAIT", { title: "Waits On Task", priority: "P1" }),
        ],
        tasks: [
          makeTask("T_OPEN_BLOCKER", { status: "todo", ball_in_court: "me", priority: "P3" }),
          makeTask("T_RESOLVED_DEP", { status: "done" }),
        ],
        edges: {
          depends_on: [
            // Resolved dependency on G_SOON does NOT disqualify it from upcoming_dates
            { from_id: "G_SOON", to_id: "T_RESOLVED_DEP" },
            { from_id: "G_DUAL", to_id: "T_OPEN_BLOCKER" },
            { from_id: "G_BLOCKED_UMBRELLA", to_id: "T_OPEN_BLOCKER" },
            { from_id: "D_DATE_WAIT", to_id: "G_SOON" },
            { from_id: "D_TASK_WAIT", to_id: "T_OPEN_BLOCKER" },
          ],
        },
      });

      const { queues } = runQueues(graph, "2026-04-15");

      expect(queues.upcoming_dates).toEqual([
        {
          gate_id: "G_SOON",
          unlock_date: "2026-04-20",
          is_rollup_umbrella: false,
          locked_sub_gate_count: 0,
        },
        {
          gate_id: "G_LATER_UMBRELLA",
          unlock_date: "2026-05-10",
          is_rollup_umbrella: true,
          locked_sub_gate_count: 1,
        },
      ]);

      // All 4 blocked items have effective_priority P1, blast_radius 0.
      // Non-date-only wait items come BEFORE is_date_only_wait === true (D_DATE_WAIT)!
      expect(queues.blocked).toEqual([
        "G_BLOCKED_UMBRELLA",
        "G_DUAL",
        "D_TASK_WAIT",
        "D_DATE_WAIT",
      ]);
    });
  });

  describe("deferred and deferred_conflict_count", () => {
    it("computes active_blocked_dependent_ids and sorts conflicts first by relayed effective_priority -> desc count -> own priority -> title -> id", () => {
      const graph = buildTestGraph({
        deliverables: [
          makeDeliverable("D_DEF_P0_CONFLICT_ONE", {
            title: "Blocks One P0",
            status: "deferred",
            priority: "P3",
          }),
          makeDeliverable("D_DEF_P1_CONFLICT_TWO", {
            title: "Blocks Two P1",
            status: "deferred",
            priority: "P3",
          }),
          makeDeliverable("D_DEF_P1_CONFLICT_ONE", {
            title: "Blocks One P1",
            status: "deferred",
            priority: "P0",
          }),
          makeDeliverable("D_DEF_NO_CONFLICT_P1", {
            title: "No Conflict P1",
            status: "deferred",
            priority: "P1",
          }),
          makeDeliverable("D_DEF_NO_CONFLICT_P2", {
            title: "No Conflict P2",
            status: "deferred",
            priority: "P2",
          }),
          makeDeliverable("D_ACTIVE_P0", { priority: "P0" }),
          makeDeliverable("D_ACTIVE_P1_A", { priority: "P1" }),
          makeDeliverable("D_ACTIVE_P1_B", { priority: "P1" }),
          makeDeliverable("D_ACTIVE_P1_C", { priority: "P1" }),
        ],
        tasks: [
          // Effectively deferred via fulfilled deferred deliverable D_DEF_NO_CONFLICT_P2
          makeTask("T_INHERITED_DEF", {
            title: "Inherited Deferred Task",
            status: "todo",
            priority: "P0",
          }),
          // Deferred dependent should NOT count as an active_blocked_dependent_id
          makeTask("T_DEF_DEPENDENT", {
            title: "Deferred Dependent",
            status: "deferred",
            priority: "P3",
          }),
        ],
        edges: {
          depends_on: [
            { from_id: "D_ACTIVE_P0", to_id: "D_DEF_P0_CONFLICT_ONE" },
            { from_id: "D_ACTIVE_P1_A", to_id: "D_DEF_P1_CONFLICT_TWO" },
            { from_id: "D_ACTIVE_P1_B", to_id: "D_DEF_P1_CONFLICT_TWO" },
            { from_id: "D_ACTIVE_P1_C", to_id: "D_DEF_P1_CONFLICT_ONE" },
            { from_id: "T_DEF_DEPENDENT", to_id: "D_DEF_NO_CONFLICT_P1" },
          ],
          fulfills: [{ task_id: "T_INHERITED_DEF", deliverable_id: "D_DEF_NO_CONFLICT_P2" }],
        },
      });

      const { queues, focus_badges } = runQueues(graph);

      expect(queues.deferred).toEqual([
        {
          entity_id: "D_DEF_P0_CONFLICT_ONE",
          entity_type: "deliverable",
          active_blocked_dependent_ids: ["D_ACTIVE_P0"],
        },
        {
          entity_id: "D_DEF_P1_CONFLICT_TWO",
          entity_type: "deliverable",
          active_blocked_dependent_ids: ["D_ACTIVE_P1_A", "D_ACTIVE_P1_B"],
        },
        {
          entity_id: "D_DEF_P1_CONFLICT_ONE",
          entity_type: "deliverable",
          active_blocked_dependent_ids: ["D_ACTIVE_P1_C"],
        },
        {
          entity_id: "T_INHERITED_DEF",
          entity_type: "task",
          active_blocked_dependent_ids: [],
        },
        {
          entity_id: "D_DEF_NO_CONFLICT_P1",
          entity_type: "deliverable",
          active_blocked_dependent_ids: [],
        },
        {
          entity_id: "D_DEF_NO_CONFLICT_P2",
          entity_type: "deliverable",
          active_blocked_dependent_ids: [],
        },
        {
          entity_id: "T_DEF_DEPENDENT",
          entity_type: "task",
          active_blocked_dependent_ids: [],
        },
      ]);

      expect(focus_badges.deferred_conflict_count).toBe(3);
    });
  });

  describe("queue completeness and prototype-safe keys", () => {
    it("partitions every unresolved blockable node with zero black holes and zero overlaps across primary queues", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_READY_UMBRELLA"),
          makeGate("G_READY_UMBRELLA_SUB", { parent_id: "G_READY_UMBRELLA", status: "unlocked" }),
          makeGate("G_READY_DATE", { ball_in_court: "none", unlock_date: "2026-04-10" }),
          makeGate("G_ROLLUP_UMBRELLA"),
          makeGate("G_ROLLUP_SUB", { parent_id: "G_ROLLUP_UMBRELLA", ball_in_court: "me" }),
          makeGate("G_DELEGATED", { ball_in_court: "external" }),
          makeGate("G_UPCOMING", { unlock_date: "2026-05-01" }),
          makeGate("G_PASSIVE", { ball_in_court: "none" }),
          makeGate("G_WAITING", { ball_in_court: "external" }),
          makeGate("G_BLOCKED", { unlock_date: "2026-05-01" }),
          makeGate("G_UNLOCKED", { status: "unlocked" }),
        ],
        deliverables: [
          makeDeliverable("D_READY"),
          makeDeliverable("D_NO_STEP"),
          makeDeliverable("D_STALLED"),
          makeDeliverable("D_ROLLUP_ACTIVE"),
          makeDeliverable("D_BLOCKED"),
          makeDeliverable("D_DEFERRED", { status: "deferred" }),
          makeDeliverable("D_DONE", { status: "done" }),
          makeDeliverable("D_CANCELED", { status: "canceled" }),
        ],
        tasks: [
          makeTask("T_D_READY_DELIVERY", { execution_type: "diy", status: "done" }),
          makeTask("T_D_STALLED_DEF", { status: "deferred" }),
          makeTask("T_D_ROLLUP_ACT", { status: "todo", ball_in_court: "me" }),
          makeTask("T_PARENT_READY"),
          makeTask("T_PARENT_READY_CHILD", { parent_id: "T_PARENT_READY", status: "done" }),
          makeTask("T_PARENT_STALLED"),
          makeTask("T_PARENT_STALLED_CHILD", { parent_id: "T_PARENT_STALLED", status: "deferred" }),
          makeTask("T_PARENT_ACTIVE"),
          makeTask("T_PARENT_ACTIVE_CHILD", {
            parent_id: "T_PARENT_ACTIVE",
            status: "todo",
            ball_in_court: "external",
          }),
          makeTask("T_ACTIONABLE", { status: "in_progress", ball_in_court: "me" }),
          makeTask("T_WAITING", { status: "todo", ball_in_court: "external" }),
          makeTask("T_BLOCKED", { status: "todo", ball_in_court: "me" }),
          makeTask("T_PUSHES_DEL", { status: "todo", ball_in_court: "me" }),
          makeTask("T_DONE", { status: "done" }),
          makeTask("T_CANCELED", { status: "canceled" }),
        ],
        edges: {
          fulfills: [
            { task_id: "T_D_READY_DELIVERY", deliverable_id: "D_READY" },
            { task_id: "T_D_STALLED_DEF", deliverable_id: "D_STALLED" },
            { task_id: "T_D_ROLLUP_ACT", deliverable_id: "D_ROLLUP_ACTIVE" },
          ],
          depends_on: [
            { from_id: "G_BLOCKED", to_id: "T_ACTIONABLE" },
            { from_id: "D_BLOCKED", to_id: "T_ACTIONABLE" },
            { from_id: "T_BLOCKED", to_id: "T_ACTIONABLE" },
          ],
          advances: [{ task_id: "T_PUSHES_DEL", gate_id: "G_DELEGATED" }],
        },
      });

      const { queues, core } = runQueues(graph, "2026-04-15");

      const primaryLists: readonly (readonly EntityId[])[] = [
        queues.ready_to_complete_or_unlock,
        queues.needs_next_action.map((e) => e.entity_id),
        queues.actionable_now,
        queues.waiting_on_third_parties,
        queues.upcoming_dates.map((e) => e.gate_id),
        queues.passive_watch,
        queues.blocked,
        queues.deferred.map((e) => e.entity_id),
      ];

      const primarySeen = new Set<EntityId>();
      for (const list of primaryLists) {
        for (const id of list) {
          // Zero overlap across primary queues
          expect(primarySeen.has(id)).toBe(false);
          primarySeen.add(id);
        }
      }

      const allBlockableIds: EntityId[] = [
        ...Object.keys(graph.gates),
        ...Object.keys(graph.deliverables),
        ...Object.keys(graph.tasks),
      ];

      for (const id of allBlockableIds) {
        const g = getOwnRecordValue(core.gates, id);
        const d = getOwnRecordValue(core.deliverables, id);
        const t = getOwnRecordValue(core.tasks, id);
        const base = g ?? d ?? t;
        expect(base).toBeDefined();
        if (base === undefined) {
          continue;
        }

        if (base.is_resolved) {
          expect(primarySeen.has(id)).toBe(false);
          continue;
        }

        if (primarySeen.has(id)) {
          continue;
        }

        // Only valid non-queue unresolved nodes: active rollup containers or delegated leaf gates
        const isActiveRollupTask =
          t !== undefined &&
          !t.is_blocked &&
          !t.is_effectively_deferred &&
          t.unresolved_child_count > t.deferred_child_ids.length;
        const isActiveRollupDeliverable =
          d !== undefined &&
          !d.is_blocked &&
          !d.is_effectively_deferred &&
          d.unresolved_fulfills_count > d.deferred_fulfills_ids.length;
        const isActiveRollupUmbrellaGate =
          g !== undefined && !g.is_blocked && g.is_rollup_umbrella && g.locked_sub_gate_count > 0;
        const isDelegatedLeafGate = g?.is_delegated === true;

        expect(
          isActiveRollupTask ||
            isActiveRollupDeliverable ||
            isActiveRollupUmbrellaGate ||
            isDelegatedLeafGate,
        ).toBe(true);
      }
    });

    it("handles prototype-colliding entity IDs safely", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("constructor", { title: "Safe Task", ball_in_court: "me", priority: "P1" }),
          makeTask("toString", {
            title: "Waiting Task",
            ball_in_court: "external",
            priority: "P2",
          }),
        ],
      });

      const { queues } = runQueues(graph);
      expect(queues.actionable_now).toEqual(["constructor"]);
      expect(queues.waiting_on_third_parties).toEqual(["toString"]);
    });
  });

  describe("upcoming_routines & recurring queue partitioning (AC-6)", () => {
    const RULE = { mode: "after_completion", interval: 1, unit: "month" } as const;

    it("routes recurring tasks across deferred, blocked, waiting, actionable_now, and upcoming_routines with deterministic sorting", () => {
      const today = "2026-05-10"; // lead window ends 2026-05-17
      const graph = buildTestGraph({
        deliverables: [makeDeliverable("D_RENOV", { status: "planned" })],
        tasks: [
          makeTask("T_PAUSED", {
            title: "Paused Routine",
            status: "deferred",
            recurrence: RULE,
            scheduled_date: "2026-05-01",
          }),
          makeTask("T_BLOCKED", {
            title: "Blocked Routine",
            status: "todo",
            recurrence: RULE,
            scheduled_date: "2026-05-05",
          }),
          makeTask("T_WAITING_FAR", {
            title: "Vendor Chimney Sweep",
            status: "todo",
            ball_in_court: "external",
            recurrence: RULE,
            scheduled_date: "2026-07-01",
            follow_up_date: "2026-05-09",
          }),
          makeTask("T_NEEDS_SCHED", {
            title: "Unscheduled Routine",
            status: "todo",
            ball_in_court: "me",
            recurrence: RULE,
            scheduled_date: null,
          }),
          makeTask("T_DUE_IN_7D", {
            title: "Boundary 7d Routine",
            status: "todo",
            ball_in_court: "me",
            recurrence: RULE,
            scheduled_date: "2026-05-17",
          }),
          makeTask("T_IN_PROGRESS_FAR", {
            title: "Started Early Routine",
            status: "in_progress",
            ball_in_court: "me",
            recurrence: RULE,
            scheduled_date: "2026-06-20",
          }),
          makeTask("T_UPCOMING_LATER", {
            title: "June Filter Check",
            status: "todo",
            priority: "P0",
            ball_in_court: "me",
            recurrence: RULE,
            scheduled_date: "2026-06-01",
          }),
          makeTask("T_UPCOMING_SOON_P2_B", {
            title: "Beta Check",
            status: "todo",
            priority: "P2",
            ball_in_court: "me",
            recurrence: RULE,
            scheduled_date: "2026-05-18",
          }),
          makeTask("T_UPCOMING_SOON_P1", {
            title: "Zeta Urgent Check",
            status: "todo",
            priority: "P1",
            ball_in_court: "me",
            recurrence: RULE,
            scheduled_date: "2026-05-18",
          }),
          makeTask("T_UPCOMING_SOON_P2_A", {
            title: "Alpha Check",
            status: "todo",
            priority: "P2",
            ball_in_court: "me",
            recurrence: RULE,
            scheduled_date: "2026-05-18",
          }),
          makeTask("T_RETIRED", {
            title: "Retired Routine",
            status: "canceled",
            recurrence: RULE,
            scheduled_date: "2026-05-01",
          }),
        ],
        edges: {
          depends_on: [{ from_id: "T_BLOCKED", to_id: "D_RENOV" }],
        },
      });

      const { queues, focus_badges } = runQueues(graph, today);

      expect(queues.deferred.map((d) => d.entity_id)).toEqual(["T_PAUSED"]);
      expect(queues.blocked).toEqual(["T_BLOCKED"]);
      expect(queues.waiting_on_third_parties).toEqual(["T_WAITING_FAR"]);
      expect(focus_badges.waiting_overdue_count).toBe(1);
      expect(queues.actionable_now).toEqual(
        expect.arrayContaining(["T_NEEDS_SCHED", "T_DUE_IN_7D", "T_IN_PROGRESS_FAR"]),
      );
      expect(queues.actionable_now).toHaveLength(3);
      expect(queues.upcoming_routines).toEqual([
        "T_UPCOMING_SOON_P1",
        "T_UPCOMING_SOON_P2_A",
        "T_UPCOMING_SOON_P2_B",
        "T_UPCOMING_LATER",
      ]);
    });
  });
});

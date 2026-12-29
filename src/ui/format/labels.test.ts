import { describe, expect, it } from "vitest";
import type { BlockingReason, TimelineEntry } from "../../domain";
import {
  buildTestGraph,
  DEFAULT_NOW,
  makeBundle,
  makeGate,
  makeTask,
} from "../../test/domainFixtures";
import {
  BALL_IN_COURT_HINTS,
  BALL_IN_COURT_LABELS,
  BUNDLE_CONTACT_ROLE_LABELS,
  BUNDLE_KIND_LABELS,
  CYCLE_DIRECTION_HINT_LABELS,
  CYCLE_HINT_CODE_GUIDANCE,
  describeBlockingReasons,
  describeGateUnlockGuard,
  ENTITY_TYPE_LABELS,
  EXECUTION_TYPE_HINTS,
  EXECUTION_TYPE_LABELS,
  EXPLORE_PERSPECTIVE_META,
  formatPriorityTooltip,
  formatTimelineEntry,
  PRIORITY_LABELS,
  WAITING_ON_PAUSED_WORK_LABEL,
} from "./labels";

describe("UI labels and plain-English formatters", () => {
  it("exposes canonical plain-English label maps", () => {
    expect(PRIORITY_LABELS.P0).toEqual({ short: "P0", full: "P0 — Urgent" });
    expect(PRIORITY_LABELS.P1).toEqual({ short: "P1", full: "P1 — High" });
    expect(PRIORITY_LABELS.P2).toEqual({ short: "P2", full: "P2 — Normal" });
    expect(PRIORITY_LABELS.P3).toEqual({ short: "P3", full: "P3 — Low" });

    expect(EXECUTION_TYPE_LABELS).toEqual({
      diy: "DIY",
      outreach: "Outreach",
      purchase: "Purchase",
      vendor: "Vendor",
      coordination: "Coordination",
      discovery: "Discovery",
      tbd: "TBD",
    });

    expect(BALL_IN_COURT_LABELS).toEqual({
      me: "My Turn",
      external: "Waiting on External",
      none: "Passive / Date-Driven",
    });

    expect(ENTITY_TYPE_LABELS).toEqual({
      space: "Space",
      gate: "Gate",
      deliverable: "Deliverable",
      task: "Task",
      bundle: "Bundle",
      contact: "Contact",
      fixture: "Fixture",
    });
  });

  it("formats priority tooltips for direct and inherited priority elevation", () => {
    expect(formatPriorityTooltip("P2", false, null)).toBe(
      "P2 — Normal · Set directly on this item",
    );
    expect(formatPriorityTooltip("P0", true, "Shower Enclosure")).toBe(
      "P0 — Urgent · Elevated by Shower Enclosure",
    );
    expect(formatPriorityTooltip("P1", true, null)).toBe("P1 — High · Elevated by downstream work");
  });

  it("formats note and all system timeline entry variants in plain English", () => {
    const graph = buildTestGraph({
      gates: [makeGate("G_LIVE", { title: "Live Permit Gate" })],
      bundles: [makeBundle("B_LIVE", { title: "Live Glazing Bundle" })],
      tasks: [makeTask("T_LIVE", { title: "Live Site Measure" })],
    });

    const entries: readonly TimelineEntry[] = [
      {
        id: "tl_1",
        entity_id: "T_LIVE",
        created_at: DEFAULT_NOW,
        kind: "note",
        text: "Vendor confirmed Tuesday morning.",
      },
      {
        id: "tl_2",
        entity_id: "T_LIVE",
        created_at: DEFAULT_NOW,
        kind: "system",
        event: { type: "status_changed", from_status: "todo", to_status: "in_progress" },
      },
      {
        id: "tl_3",
        entity_id: "T_LIVE",
        created_at: DEFAULT_NOW,
        kind: "system",
        event: { type: "ball_in_court_flipped", from_owner: "me", to_owner: "external" },
      },
      {
        id: "tl_4",
        entity_id: "G_LIVE",
        created_at: DEFAULT_NOW,
        kind: "system",
        event: { type: "gate_unlocked", early_unlock: true },
      },
      {
        id: "tl_5",
        entity_id: "G_LIVE",
        created_at: DEFAULT_NOW,
        kind: "system",
        event: { type: "gate_unlocked", early_unlock: false },
      },
      {
        id: "tl_6",
        entity_id: "T_LIVE",
        created_at: DEFAULT_NOW,
        kind: "system",
        event: {
          type: "prerequisite_canceled",
          prerequisite_id: "G_DELETED",
          prerequisite_title: "Old Inspection",
        },
      },
      {
        id: "tl_7",
        entity_id: "T_LIVE",
        created_at: DEFAULT_NOW,
        kind: "system",
        event: {
          type: "auto_reopened",
          triggered_by_id: "T_LIVE",
          triggered_by_title: "Stale Title",
          from_status: "done",
          to_status: "in_progress",
        },
      },
      {
        id: "tl_8",
        entity_id: "T_LIVE",
        created_at: DEFAULT_NOW,
        kind: "system",
        event: { type: "discovery_expanded", spawned_ids: ["T_1", "T_2"] },
      },
      {
        id: "tl_9",
        entity_id: "T_LIVE",
        created_at: DEFAULT_NOW,
        kind: "system",
        event: {
          type: "bulk_wired_gate",
          gate_id: "G_LIVE",
          gate_title: "Old Gate Name",
          bundle_id: "B_LIVE",
          bundle_title: "Old Bundle Name",
        },
      },
    ];

    expect(entries.map((entry) => formatTimelineEntry(entry, graph))).toEqual([
      "Vendor confirmed Tuesday morning.",
      "Status changed from To Do to In Progress",
      "Turn changed from My Turn to Waiting on External",
      "Gate unlocked early",
      "Gate unlocked",
      "Prerequisite canceled: Old Inspection",
      "Automatically reopened from Done to In Progress because Live Site Measure changed",
      "Expanded discovery into 2 items",
      "Linked gate Live Permit Gate to bundle Live Glazing Bundle",
    ]);
  });

  it("describes blocking reasons including locked sub-gates cleanly", () => {
    expect(describeBlockingReasons([], 0)).toBe("Not blocked");

    const reasons: readonly BlockingReason[] = [
      { kind: "depends_on", source_id: "G_1" },
      { kind: "depends_on", source_id: "T_1" },
      { kind: "unlock_date", gate_id: "G_2", unlock_date: "2026-05-01" },
      { kind: "inherited_from_parent_task", ancestor_id: "T_PARENT" },
      { kind: "inherited_from_deliverable", deliverable_id: "D_1" },
    ];
    expect(describeBlockingReasons(reasons, 2)).toBe(
      "Blocked by 2 open prerequisites, unlock date 2026-05-01, parent task blocker, deliverable blocker, 2 locked sub-gates",
    );

    expect(describeBlockingReasons([{ kind: "depends_on", source_id: "G_1" }], 0)).toBe(
      "Blocked by 1 open prerequisite",
    );
    expect(describeBlockingReasons([], 1)).toBe("Blocked by 1 locked sub-gate");
    expect(
      describeBlockingReasons(
        [
          { kind: "unlock_date", gate_id: "G_1", unlock_date: "2026-05-01" },
          { kind: "unlock_date", gate_id: "G_2", unlock_date: "2026-05-10" },
          { kind: "inherited_from_parent_task", ancestor_id: "T_1" },
          { kind: "inherited_from_parent_task", ancestor_id: "T_2" },
          { kind: "inherited_from_deliverable", deliverable_id: "D_1" },
          { kind: "inherited_from_deliverable", deliverable_id: "D_2" },
        ],
        0,
      ),
    ).toBe("Blocked by 2 unlock dates, 2 parent task blockers, 2 deliverable blockers");
  });

  it("exposes Explore perspective metadata, bundle/role labels, vocabulary hints, and cycle guidance", () => {
    expect(EXPLORE_PERSPECTIVE_META.spaces).toEqual({
      id: "spaces",
      label: "Spaces",
      singularLabel: "Space",
      hint: "Rooms and zones in your home, plus pinned room measurements and links",
    });
    expect(EXPLORE_PERSPECTIVE_META.gates.hint).toContain("External blockers");
    expect(EXPLORE_PERSPECTIVE_META.deliverables.hint).toContain("Finished physical outcomes");
    expect(EXPLORE_PERSPECTIVE_META.tasks.hint).toContain("Concrete steps");
    expect(EXPLORE_PERSPECTIVE_META.bundles.hint).toContain("without blocking them");
    expect(EXPLORE_PERSPECTIVE_META.contacts.hint).toContain("Vendors, contractors");

    expect(BUNDLE_KIND_LABELS).toEqual({
      vendor_quote: "Vendor Quote",
      work_window: "Work Window",
      purchase_batch: "Purchase Batch",
    });

    expect(BUNDLE_CONTACT_ROLE_LABELS).toEqual({
      selected: "Selected",
      candidate: "Candidate",
      rejected: "Rejected",
    });

    expect(EXECUTION_TYPE_HINTS.diy).toBe("Do it yourself");
    expect(EXECUTION_TYPE_HINTS.tbd).toBe("Type not set yet");
    expect(BALL_IN_COURT_HINTS.me).toBe("You can act now");
    expect(BALL_IN_COURT_HINTS.external).toBe("Waiting on someone else");
    expect(BALL_IN_COURT_HINTS.none).toContain("calendar date");
    expect(WAITING_ON_PAUSED_WORK_LABEL).toBe("Waiting on paused work");

    expect(CYCLE_DIRECTION_HINT_LABELS.already_blocks_target).toBeTruthy();
    expect(CYCLE_DIRECTION_HINT_LABELS.self_reference).toBeTruthy();
    expect(CYCLE_HINT_CODE_GUIDANCE.use_depends_on_instead_of_fulfills).toContain("Blocked By");
    expect(CYCLE_HINT_CODE_GUIDANCE.use_depends_on_instead_of_parent_of).toContain("Blocked By");
    expect(CYCLE_HINT_CODE_GUIDANCE.existing_precedence_conflict).toBeTruthy();
  });

  it("describes gate unlock guards for DEPENDS_ON and/or locked sub-gates while allowing date-only Unlock Early", () => {
    expect(describeGateUnlockGuard([], 0)).toBeNull();
    expect(
      describeGateUnlockGuard(
        [{ kind: "unlock_date", gate_id: "G_1", unlock_date: "2026-05-01" }],
        0,
      ),
    ).toBeNull();

    expect(describeGateUnlockGuard([{ kind: "depends_on", source_id: "T_1" }], 0)).toBe(
      "Cannot unlock yet: waiting on 1 open prerequisite",
    );

    expect(
      describeGateUnlockGuard(
        [
          { kind: "unlock_date", gate_id: "G_1", unlock_date: "2026-05-01" },
          { kind: "depends_on", source_id: "T_1" },
          { kind: "depends_on", source_id: "T_2" },
        ],
        2,
      ),
    ).toBe("Cannot unlock yet: waiting on 2 open prerequisites and 2 locked sub-gates");

    expect(
      describeGateUnlockGuard(
        [{ kind: "unlock_date", gate_id: "G_1", unlock_date: "2026-05-01" }],
        1,
      ),
    ).toBe("Cannot unlock yet: waiting on 1 locked sub-gate");
  });
});

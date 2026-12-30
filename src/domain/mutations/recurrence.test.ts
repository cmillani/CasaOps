import { describe, expect, it } from "vitest";
import {
  buildTestGraph,
  createTestContext,
  DEFAULT_NOW,
  DEFAULT_TODAY,
  makeBundle,
  makeContact,
  makeDeliverable,
  makeFixture,
  makeGate,
  makeSpace,
  makeTask,
} from "../../test/domainFixtures";
import type { RecurrenceRule } from "../recurrenceTypes";
import { validateGraph } from "../validate";
import {
  completeRecurringOccurrence,
  createRecurringTaskWithInitialCompletion,
  revertLatestRecurringOccurrence,
  skipRecurringOccurrence,
  updateRecurringOccurrenceNote,
} from "./recurrence";

const LATER_NOW = "2026-04-20T15:30:00Z";
const EVEN_LATER_NOW = "2026-04-21T09:00:00Z";

const MONTHLY_AFTER_DONE: RecurrenceRule = {
  mode: "after_completion",
  interval: 1,
  unit: "month",
};

const FIXED_WEEKLY: RecurrenceRule = {
  mode: "fixed_calendar",
  interval: 1,
  unit: "week",
  weekdays: ["mon", "thu"],
  anchor_date: "2026-04-13",
};

describe("Recurring maintenance cycle & recovery mutations (AC-4)", () => {
  describe("completeRecurringOccurrence", () => {
    it("resets status/ownership, advances scheduled_date, preserves links/specs, and logs previous ownership", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S_HALL", { title: "Hallway" })],
        fixtures: [makeFixture("FX_AC", "S_HALL", { title: "Split AC Unit" })],
        bundles: [makeBundle("B_MAINT", { title: "Seasonal Maintenance" })],
        contacts: [makeContact("C_HVAC", { name: "Acme HVAC" })],
        deliverables: [makeDeliverable("D_INSTALL", { status: "done" })],
        tasks: [
          makeTask("T_REC", {
            title: "Clean AC Filters",
            description: "Rinse mesh filters and dry before reinstalling",
            execution_type: "vendor",
            status: "in_progress",
            priority: "P1",
            ball_in_court: "external",
            follow_up_date: "2026-04-18",
            scheduled_date: "2026-04-15",
            recurrence: MONTHLY_AFTER_DONE,
          }),
        ],
        edges: {
          in_space: [{ entity_id: "T_REC", space_id: "S_HALL" }],
          targets: [{ entity_id: "T_REC", fixture_id: "FX_AC" }],
          in_bundle: [{ entity_id: "T_REC", bundle_id: "B_MAINT" }],
          has_contact: [{ entity_id: "T_REC", contact_id: "C_HVAC", role: null }],
          depends_on: [{ from_id: "T_REC", to_id: "D_INSTALL" }],
        },
        reference_specs: [
          {
            id: "RS_1",
            entity_id: "T_REC",
            kind: "note",
            label: "Filter Size",
            value: "16x25x1 MERV 11",
            created_at: DEFAULT_NOW,
            updated_at: DEFAULT_NOW,
          },
        ],
      });

      const res = completeRecurringOccurrence(
        graph,
        "T_REC",
        { today: "2026-04-20", completed_on: "2026-04-19", note: "  Replaced with MERV 11  " },
        createTestContext(LATER_NOW, "tl"),
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.action_date).toBe("2026-04-19");
      expect(res.value.previous_scheduled_date).toBe("2026-04-15");
      expect(res.value.next_scheduled_date).toBe("2026-05-19");
      expect(res.value.task).toEqual({
        ...graph.tasks.T_REC,
        status: "todo",
        ball_in_court: "me",
        follow_up_date: null,
        scheduled_date: "2026-05-19",
        updated_at: LATER_NOW,
      });

      // Persistent links & reference specs are preserved untouched
      expect(res.value.graph.edges).toEqual(graph.edges);
      expect(res.value.graph.reference_specs).toEqual(graph.reference_specs);

      // Timeline entry captures previous ownership and trimmed note
      const entry = res.value.graph.timeline.find((e) => e.id === res.value.timeline_entry_id);
      expect(entry).toEqual({
        id: "tl_1",
        entity_id: "T_REC",
        created_at: LATER_NOW,
        kind: "system",
        event: {
          type: "occurrence_completed",
          completed_on: "2026-04-19",
          previous_scheduled_date: "2026-04-15",
          next_scheduled_date: "2026-05-19",
          previous_ball_in_court: "external",
          previous_follow_up_date: "2026-04-18",
          note: "Replaced with MERV 11",
        },
      });
      const validation = validateGraph(res.value.graph);
      expect(validation.ok ? [] : validation.error).toEqual([]);
    });

    it("defaults completed_on to today, supports dateless fixed_calendar routines, and omits whitespace-only notes", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_REC", {
            status: "todo",
            scheduled_date: null,
            recurrence: FIXED_WEEKLY,
          }),
        ],
      });

      // 2026-04-15 is Wednesday; next fixed_calendar mon/thu strictly after Wed is Thu 2026-04-16
      const res = completeRecurringOccurrence(
        graph,
        "T_REC",
        { today: "2026-04-15", note: "   " },
        createTestContext(LATER_NOW, "tl"),
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.action_date).toBe("2026-04-15");
      expect(res.value.previous_scheduled_date).toBeNull();
      expect(res.value.next_scheduled_date).toBe("2026-04-16");
      const entry = res.value.graph.timeline.find((e) => e.id === res.value.timeline_entry_id);
      expect(entry?.kind).toBe("system");
      if (entry?.kind === "system" && entry.event.type === "occurrence_completed") {
        expect(Object.hasOwn(entry.event, "note")).toBe(false);
        expect(entry.event.previous_ball_in_court).toBe("me");
        expect(entry.event.previous_follow_up_date).toBeNull();
      }
      expect(validateGraph(res.value.graph).ok).toBe(true);
    });

    it("rejects missing, non-recurring, paused/canceled, blocked, future-dated, or malformed inputs", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G_LOCKED", { status: "locked" })],
        tasks: [
          makeTask("T_ONETIME", { recurrence: null }),
          makeTask("T_PAUSED", { status: "deferred", recurrence: MONTHLY_AFTER_DONE }),
          makeTask("T_RETIRED", { status: "canceled", recurrence: MONTHLY_AFTER_DONE }),
          makeTask("T_BLOCKED", { status: "todo", recurrence: MONTHLY_AFTER_DONE }),
          makeTask("T_OK", { status: "todo", recurrence: MONTHLY_AFTER_DONE }),
        ],
        edges: {
          depends_on: [{ from_id: "T_BLOCKED", to_id: "G_LOCKED" }],
        },
      });

      const ctx = createTestContext(LATER_NOW, "tl");

      expect(completeRecurringOccurrence(graph, "MISSING", { today: DEFAULT_TODAY }, ctx)).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "MISSING" }),
        }),
      );

      expect(
        completeRecurringOccurrence(graph, "T_ONETIME", { today: DEFAULT_TODAY }, ctx),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD", entity_id: "T_ONETIME" }),
        }),
      );

      expect(completeRecurringOccurrence(graph, "T_PAUSED", { today: DEFAULT_TODAY }, ctx)).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({
            code: "INVALID_STATUS_TRANSITION",
            entity_id: "T_PAUSED",
          }),
        }),
      );

      expect(
        completeRecurringOccurrence(graph, "T_RETIRED", { today: DEFAULT_TODAY }, ctx),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({
            code: "INVALID_STATUS_TRANSITION",
            entity_id: "T_RETIRED",
          }),
        }),
      );

      expect(
        completeRecurringOccurrence(graph, "T_BLOCKED", { today: DEFAULT_TODAY }, ctx),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({
            code: "BLOCKED_BY_DEPENDENCY",
            entity_id: "T_BLOCKED",
            blocking_ids: ["G_LOCKED"],
          }),
        }),
      );

      expect(
        completeRecurringOccurrence(
          graph,
          "T_OK",
          { today: "2026-04-15", completed_on: "2026-04-16" },
          ctx,
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_DATE", entity_id: "T_OK" }),
        }),
      );

      expect(
        completeRecurringOccurrence(
          graph,
          "T_OK",
          { today: "2026-04-15", completed_on: "2026-02-29" },
          ctx,
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_DATE" }),
        }),
      );

      expect(completeRecurringOccurrence(graph, "T_OK", { today: "2026-02-29" }, ctx)).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_DATE" }),
        }),
      );

      expect(
        completeRecurringOccurrence(
          graph,
          "T_OK",
          { today: DEFAULT_TODAY },
          createTestContext("not-a-ts", "tl"),
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_TIMESTAMP" }),
        }),
      );

      expect(
        completeRecurringOccurrence(graph, "T_OK", { today: DEFAULT_TODAY }, { now: LATER_NOW }),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "MISSING_ID_GENERATOR" }),
        }),
      );
    });
  });

  describe("skipRecurringOccurrence", () => {
    it("advances schedule from max(scheduled_date, today), resets ownership, and records occurrence_skipped", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_REC", {
            status: "in_progress",
            ball_in_court: "external",
            follow_up_date: "2026-04-16",
            scheduled_date: "2026-04-20",
            recurrence: MONTHLY_AFTER_DONE,
          }),
        ],
      });

      const res = skipRecurringOccurrence(
        graph,
        "T_REC",
        { today: "2026-04-15", note: "  Away this week  " },
        createTestContext(LATER_NOW, "tl"),
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      // Skip with after_completion anchors from max(scheduled_date=2026-04-20, today=2026-04-15)
      expect(res.value.action_date).toBe("2026-04-15");
      expect(res.value.previous_scheduled_date).toBe("2026-04-20");
      expect(res.value.next_scheduled_date).toBe("2026-05-20");
      expect(res.value.task.status).toBe("todo");
      expect(res.value.task.ball_in_court).toBe("me");
      expect(res.value.task.follow_up_date).toBeNull();
      expect(res.value.task.scheduled_date).toBe("2026-05-20");

      const entry = res.value.graph.timeline.find((e) => e.id === res.value.timeline_entry_id);
      expect(entry).toEqual({
        id: "tl_1",
        entity_id: "T_REC",
        created_at: LATER_NOW,
        kind: "system",
        event: {
          type: "occurrence_skipped",
          skipped_on: "2026-04-15",
          previous_scheduled_date: "2026-04-20",
          next_scheduled_date: "2026-05-20",
          previous_ball_in_court: "external",
          previous_follow_up_date: "2026-04-16",
          note: "Away this week",
        },
      });
      expect(validateGraph(res.value.graph).ok).toBe(true);
    });

    it("rejects blocked, paused, and non-recurring tasks", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_PREREQ", { status: "todo" }),
          makeTask("T_BLOCKED", { status: "todo", recurrence: MONTHLY_AFTER_DONE }),
          makeTask("T_PAUSED", { status: "deferred", recurrence: MONTHLY_AFTER_DONE }),
          makeTask("T_PLAIN", { status: "todo", recurrence: null }),
        ],
        edges: {
          depends_on: [{ from_id: "T_BLOCKED", to_id: "T_PREREQ" }],
        },
      });

      const ctx = createTestContext(LATER_NOW, "tl");

      expect(skipRecurringOccurrence(graph, "T_BLOCKED", { today: DEFAULT_TODAY }, ctx)).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "BLOCKED_BY_DEPENDENCY" }),
        }),
      );
      expect(skipRecurringOccurrence(graph, "T_PAUSED", { today: DEFAULT_TODAY }, ctx)).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_STATUS_TRANSITION" }),
        }),
      );
      expect(skipRecurringOccurrence(graph, "T_PLAIN", { today: DEFAULT_TODAY }, ctx)).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );
    });
  });

  describe("createRecurringTaskWithInitialCompletion", () => {
    it("atomically creates task, links edges, logs initial completion, and advances scheduled_date", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S_KITCHEN")],
        fixtures: [makeFixture("FX_HOOD", "S_KITCHEN")],
        bundles: [makeBundle("B_CLEAN")],
        contacts: [makeContact("C_TECH")],
        deliverables: [makeDeliverable("D_DONE", { status: "done" })],
      });

      const res = createRecurringTaskWithInitialCompletion(
        graph,
        {
          id: "T_HOOD",
          title: "  Degrease Range Hood  ",
          execution_type: "diy",
          priority: "P2",
          recurrence: {
            mode: "fixed_calendar",
            interval: 1,
            unit: "week",
            weekdays: ["thu", "mon"],
            anchor_date: "2026-04-13",
          },
          today: "2026-04-15",
          completed_on: "2026-04-14",
          completion_note: "  Soaked baffles in warm water  ",
          space_ids: ["S_KITCHEN", "S_KITCHEN"],
          fixture_ids: ["FX_HOOD"],
          bundle_ids: ["B_CLEAN"],
          contact_ids: ["C_TECH"],
          depends_on_ids: ["D_DONE"],
        },
        createTestContext(LATER_NOW, "tl"),
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.task.id).toBe("T_HOOD");
      expect(res.value.task.title).toBe("Degrease Range Hood");
      expect(res.value.task.status).toBe("todo");
      expect(res.value.task.ball_in_court).toBe("me");
      expect(res.value.task.follow_up_date).toBeNull();
      // Canonical weekday ordering normalized on write
      expect(res.value.task.recurrence).toEqual(FIXED_WEEKLY);
      // 2026-04-14 is Tuesday -> next mon/thu is Thu 2026-04-16
      expect(res.value.action_date).toBe("2026-04-14");
      expect(res.value.previous_scheduled_date).toBeNull();
      expect(res.value.next_scheduled_date).toBe("2026-04-16");
      expect(res.value.task.scheduled_date).toBe("2026-04-16");

      expect(res.value.graph.edges.in_space).toEqual([
        { entity_id: "T_HOOD", space_id: "S_KITCHEN" },
      ]);
      expect(res.value.graph.edges.targets).toEqual([
        { entity_id: "T_HOOD", fixture_id: "FX_HOOD" },
      ]);
      expect(res.value.graph.edges.in_bundle).toEqual([
        { entity_id: "T_HOOD", bundle_id: "B_CLEAN" },
      ]);
      expect(res.value.graph.edges.has_contact).toEqual([
        { entity_id: "T_HOOD", contact_id: "C_TECH", role: null },
      ]);
      expect(res.value.graph.edges.depends_on).toEqual([{ from_id: "T_HOOD", to_id: "D_DONE" }]);

      const entry = res.value.graph.timeline.find((e) => e.id === res.value.timeline_entry_id);
      expect(entry?.kind).toBe("system");
      if (entry?.kind === "system" && entry.event.type === "occurrence_completed") {
        expect(entry.event.completed_on).toBe("2026-04-14");
        expect(entry.event.note).toBe("Soaked baffles in warm water");
      }
      expect(validateGraph(res.value.graph).ok).toBe(true);
    });

    it("rejects unresolved depends_on_ids with BLOCKED_BY_DEPENDENCY and future completed_on with INVALID_DATE", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G_LOCKED", { status: "locked" })],
        tasks: [makeTask("T_REC_EXISTING", { recurrence: MONTHLY_AFTER_DONE })],
      });
      const snapshot = structuredClone(graph);

      const blockedRes = createRecurringTaskWithInitialCompletion(
        graph,
        {
          title: "Flush Heater",
          recurrence: MONTHLY_AFTER_DONE,
          today: DEFAULT_TODAY,
          depends_on_ids: ["G_LOCKED"],
        },
        createTestContext(LATER_NOW, "id"),
      );
      expect(blockedRes.ok).toBe(false);
      if (!blockedRes.ok) {
        expect(blockedRes.error.code).toBe("BLOCKED_BY_DEPENDENCY");
        expect(blockedRes.error.blocking_ids).toEqual(["G_LOCKED"]);
      }
      expect(graph).toEqual(snapshot);

      const recurringDepRes = createRecurringTaskWithInitialCompletion(
        graph,
        {
          title: "Chained Routine",
          recurrence: MONTHLY_AFTER_DONE,
          today: DEFAULT_TODAY,
          depends_on_ids: ["T_REC_EXISTING"],
        },
        createTestContext(LATER_NOW, "id"),
      );
      expect(recurringDepRes.ok).toBe(false);
      if (!recurringDepRes.ok) {
        expect(recurringDepRes.error.code).toBe("RECURRING_TASK_GRAPH_CONFLICT");
      }

      const futureRes = createRecurringTaskWithInitialCompletion(
        graph,
        {
          title: "Future Log",
          recurrence: MONTHLY_AFTER_DONE,
          today: "2026-04-15",
          completed_on: "2026-04-16",
        },
        createTestContext(LATER_NOW, "id"),
      );
      expect(futureRes.ok).toBe(false);
      if (!futureRes.ok) {
        expect(futureRes.error.code).toBe("INVALID_DATE");
      }
    });
  });

  describe("updateRecurringOccurrenceNote", () => {
    it("edits and clears notes on completed/skipped entries even after pausing, retiring, or converting to one-time", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_CONVERTED", { status: "canceled", recurrence: null }),
          makeTask("T_OTHER", { status: "todo", recurrence: MONTHLY_AFTER_DONE }),
        ],
        timeline: [
          {
            id: "TL_COMP",
            entity_id: "T_CONVERTED",
            created_at: DEFAULT_NOW,
            kind: "system",
            event: {
              type: "occurrence_completed",
              completed_on: "2026-04-10",
              previous_scheduled_date: "2026-04-10",
              next_scheduled_date: "2026-05-10",
            },
          },
          {
            id: "TL_SKIP",
            entity_id: "T_CONVERTED",
            created_at: LATER_NOW,
            kind: "system",
            event: {
              type: "occurrence_skipped",
              skipped_on: "2026-04-12",
              previous_scheduled_date: "2026-05-10",
              next_scheduled_date: "2026-06-10",
              note: "Old skip note",
            },
          },
          {
            id: "TL_USER_NOTE",
            entity_id: "T_CONVERTED",
            created_at: LATER_NOW,
            kind: "note",
            text: "Plain user note",
          },
        ],
      });

      const edited = updateRecurringOccurrenceNote(
        graph,
        "T_CONVERTED",
        "TL_COMP",
        "  Used OEM cartridge #42  ",
        { now: EVEN_LATER_NOW },
      );
      expect(edited.ok).toBe(true);
      if (!edited.ok) return;

      const compEntry = edited.value.graph.timeline.find((e) => e.id === "TL_COMP");
      expect(compEntry?.kind).toBe("system");
      if (compEntry?.kind === "system" && compEntry.event.type === "occurrence_completed") {
        expect(compEntry.event.note).toBe("Used OEM cartridge #42");
      }

      // Clearing note via null or whitespace removes optional note property
      const clearedNull = updateRecurringOccurrenceNote(
        edited.value.graph,
        "T_CONVERTED",
        "TL_SKIP",
        null,
        { now: EVEN_LATER_NOW },
      );
      expect(clearedNull.ok).toBe(true);
      if (!clearedNull.ok) return;
      const skipEntry = clearedNull.value.graph.timeline.find((e) => e.id === "TL_SKIP");
      if (skipEntry?.kind === "system" && skipEntry.event.type === "occurrence_skipped") {
        expect(Object.hasOwn(skipEntry.event, "note")).toBe(false);
      }

      const clearedSpaces = updateRecurringOccurrenceNote(
        clearedNull.value.graph,
        "T_CONVERTED",
        "TL_COMP",
        "   ",
        { now: EVEN_LATER_NOW },
      );
      expect(clearedSpaces.ok).toBe(true);
      if (!clearedSpaces.ok) return;
      const compCleared = clearedSpaces.value.graph.timeline.find((e) => e.id === "TL_COMP");
      if (compCleared?.kind === "system" && compCleared.event.type === "occurrence_completed") {
        expect(Object.hasOwn(compCleared.event, "note")).toBe(false);
      }
      expect(validateGraph(clearedSpaces.value.graph).ok).toBe(true);

      // Rejects missing task, wrong task owner, missing entry, and non-occurrence entry
      expect(
        updateRecurringOccurrenceNote(graph, "MISSING", "TL_COMP", "x", { now: LATER_NOW }),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "MISSING" }),
        }),
      );
      expect(
        updateRecurringOccurrenceNote(graph, "T_OTHER", "TL_COMP", "x", { now: LATER_NOW }),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "TL_COMP" }),
        }),
      );
      expect(
        updateRecurringOccurrenceNote(graph, "T_CONVERTED", "TL_USER_NOTE", "x", {
          now: LATER_NOW,
        }),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD", entity_id: "TL_USER_NOTE" }),
        }),
      );
    });
  });

  describe("revertLatestRecurringOccurrence", () => {
    it("removes only the latest occurrence entry and restores scheduled_date + untouched ownership", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_REC", {
            status: "todo",
            ball_in_court: "me",
            follow_up_date: null,
            scheduled_date: "2026-06-15",
            recurrence: MONTHLY_AFTER_DONE,
          }),
        ],
        timeline: [
          {
            id: "TL_OLD",
            entity_id: "T_REC",
            created_at: DEFAULT_NOW,
            kind: "system",
            event: {
              type: "occurrence_completed",
              completed_on: "2026-04-15",
              previous_scheduled_date: "2026-04-15",
              next_scheduled_date: "2026-05-15",
              previous_ball_in_court: "me",
              previous_follow_up_date: null,
            },
          },
          {
            id: "TL_LATEST",
            entity_id: "T_REC",
            created_at: LATER_NOW,
            kind: "system",
            event: {
              type: "occurrence_skipped",
              skipped_on: "2026-05-15",
              previous_scheduled_date: "2026-05-15",
              next_scheduled_date: "2026-06-15",
              previous_ball_in_court: "external",
              previous_follow_up_date: "2026-05-12",
            },
          },
        ],
      });

      const res = revertLatestRecurringOccurrence(graph, "T_REC", { now: EVEN_LATER_NOW });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.removed_entry_id).toBe("TL_LATEST");
      expect(res.value.restored_scheduled_date).toBe(true);
      expect(res.value.task.scheduled_date).toBe("2026-05-15");
      expect(res.value.task.ball_in_court).toBe("external");
      expect(res.value.task.follow_up_date).toBe("2026-05-12");
      expect(res.value.graph.timeline.map((e) => e.id)).toEqual(["TL_OLD"]);
      expect(validateGraph(res.value.graph).ok).toBe(true);
    });

    it("restores scheduled_date without clobbering new outreach started after completion", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_REC", {
            status: "todo",
            ball_in_court: "external",
            follow_up_date: "2026-05-20",
            scheduled_date: "2026-06-15",
            recurrence: MONTHLY_AFTER_DONE,
          }),
        ],
        timeline: [
          {
            id: "TL_LATEST",
            entity_id: "T_REC",
            created_at: LATER_NOW,
            kind: "system",
            event: {
              type: "occurrence_completed",
              completed_on: "2026-05-15",
              previous_scheduled_date: "2026-05-15",
              next_scheduled_date: "2026-06-15",
              previous_ball_in_court: "me",
              previous_follow_up_date: null,
            },
          },
        ],
      });

      const res = revertLatestRecurringOccurrence(graph, "T_REC", { now: EVEN_LATER_NOW });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.restored_scheduled_date).toBe(true);
      expect(res.value.task.scheduled_date).toBe("2026-05-15");
      expect(res.value.task.ball_in_court).toBe("external");
      expect(res.value.task.follow_up_date).toBe("2026-05-20");
    });

    it("keeps schedule & ownership intact (restored_scheduled_date: false) when manually rescheduled, retired, or converted to one-time", () => {
      const makeHistory = (entityId: string) => [
        {
          id: `TL_${entityId}`,
          entity_id: entityId,
          created_at: LATER_NOW,
          kind: "system" as const,
          event: {
            type: "occurrence_completed" as const,
            completed_on: "2026-04-15",
            previous_scheduled_date: "2026-04-15",
            next_scheduled_date: "2026-05-15",
            previous_ball_in_court: "external" as const,
            previous_follow_up_date: "2026-04-10",
          },
        },
      ];

      const graph = buildTestGraph({
        tasks: [
          makeTask("T_MOVED", {
            scheduled_date: "2026-05-22",
            recurrence: MONTHLY_AFTER_DONE,
          }),
          makeTask("T_RETIRED", {
            status: "canceled",
            scheduled_date: "2026-05-15",
            recurrence: MONTHLY_AFTER_DONE,
          }),
          makeTask("T_ONETIME", {
            status: "todo",
            scheduled_date: "2026-05-15",
            recurrence: null,
          }),
          makeTask("T_EMPTY", {
            status: "todo",
            recurrence: MONTHLY_AFTER_DONE,
          }),
        ],
        timeline: [
          ...makeHistory("T_MOVED"),
          ...makeHistory("T_RETIRED"),
          ...makeHistory("T_ONETIME"),
        ],
      });

      for (const [id, expectedDate] of [
        ["T_MOVED", "2026-05-22"],
        ["T_RETIRED", "2026-05-15"],
        ["T_ONETIME", "2026-05-15"],
      ] as const) {
        const res = revertLatestRecurringOccurrence(graph, id, { now: EVEN_LATER_NOW });
        expect(res.ok).toBe(true);
        if (!res.ok) continue;
        expect(res.value.removed_entry_id).toBe(`TL_${id}`);
        expect(res.value.restored_scheduled_date).toBe(false);
        expect(res.value.task.scheduled_date).toBe(expectedDate);
        expect(res.value.task.ball_in_court).toBe("me");
        expect(res.value.task.follow_up_date).toBeNull();
      }

      // Rejects task with no occurrence entries and missing task
      expect(revertLatestRecurringOccurrence(graph, "T_EMPTY", { now: EVEN_LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "T_EMPTY" }),
        }),
      );
      expect(revertLatestRecurringOccurrence(graph, "MISSING", { now: EVEN_LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "MISSING" }),
        }),
      );
      expect(revertLatestRecurringOccurrence(graph, "T_MOVED", { now: "bad-ts" })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_TIMESTAMP" }),
        }),
      );
    });

    it("breaks equal-timestamp ties by timeline order, handles legacy entries missing previous ownership, and restores paused tasks", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_PAUSED", {
            status: "deferred",
            ball_in_court: "me",
            follow_up_date: null,
            scheduled_date: "2026-06-15",
            recurrence: MONTHLY_AFTER_DONE,
          }),
        ],
        timeline: [
          {
            id: "TL_1",
            entity_id: "T_PAUSED",
            created_at: LATER_NOW,
            kind: "system",
            event: {
              type: "occurrence_completed",
              completed_on: "2026-04-15",
              previous_scheduled_date: "2026-04-15",
              next_scheduled_date: "2026-05-15",
            },
          },
          {
            id: "TL_2",
            entity_id: "T_PAUSED",
            created_at: LATER_NOW,
            kind: "system",
            event: {
              type: "occurrence_completed",
              completed_on: "2026-05-15",
              previous_scheduled_date: "2026-05-15",
              next_scheduled_date: "2026-06-15",
            },
          },
        ],
      });

      const res = revertLatestRecurringOccurrence(graph, "T_PAUSED", { now: EVEN_LATER_NOW });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.removed_entry_id).toBe("TL_2");
      expect(res.value.restored_scheduled_date).toBe(true);
      expect(res.value.task.scheduled_date).toBe("2026-05-15");
      expect(res.value.task.ball_in_court).toBe("me");
      expect(res.value.task.follow_up_date).toBeNull();
      expect(res.value.task.status).toBe("deferred");
      expect(res.value.graph.timeline.map((e) => e.id)).toEqual(["TL_1"]);
    });

    it("rejects malformed inputs across createRecurringTaskWithInitialCompletion, completeRecurringOccurrence, and updateRecurringOccurrenceNote", () => {
      const graph = buildTestGraph({
        tasks: [makeTask("T_OK", { recurrence: MONTHLY_AFTER_DONE })],
      });
      const ctx = createTestContext(LATER_NOW, "id");

      expect(
        completeRecurringOccurrence(
          graph,
          "T_OK",
          { today: DEFAULT_TODAY, note: 123 as unknown as string },
          ctx,
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        createRecurringTaskWithInitialCompletion(
          graph,
          {
            title: "Bad TS",
            recurrence: MONTHLY_AFTER_DONE,
            today: DEFAULT_TODAY,
          },
          createTestContext("not-ts", "id"),
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_TIMESTAMP" }),
        }),
      );

      expect(
        createRecurringTaskWithInitialCompletion(
          graph,
          {
            title: "Bad Today",
            recurrence: MONTHLY_AFTER_DONE,
            today: "2026-02-29",
          },
          ctx,
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_DATE" }),
        }),
      );

      expect(
        createRecurringTaskWithInitialCompletion(
          graph,
          {
            title: "Null Rule",
            recurrence: null as unknown as RecurrenceRule,
            today: DEFAULT_TODAY,
          },
          ctx,
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        createRecurringTaskWithInitialCompletion(
          graph,
          {
            title: "Bad Completed On",
            recurrence: MONTHLY_AFTER_DONE,
            today: DEFAULT_TODAY,
            completed_on: "2026-02-29",
          },
          ctx,
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_DATE" }),
        }),
      );

      expect(
        createRecurringTaskWithInitialCompletion(
          graph,
          {
            title: "Bad Note",
            recurrence: MONTHLY_AFTER_DONE,
            today: DEFAULT_TODAY,
            completion_note: 42 as unknown as string,
          },
          ctx,
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        createRecurringTaskWithInitialCompletion(
          graph,
          {
            title: "Missing Space",
            recurrence: MONTHLY_AFTER_DONE,
            today: DEFAULT_TODAY,
            space_ids: ["S_MISSING"],
          },
          ctx,
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND" }),
        }),
      );

      expect(
        createRecurringTaskWithInitialCompletion(
          graph,
          {
            title: "Missing Fixture",
            recurrence: MONTHLY_AFTER_DONE,
            today: DEFAULT_TODAY,
            fixture_ids: ["FX_MISSING"],
          },
          ctx,
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND" }),
        }),
      );

      expect(
        createRecurringTaskWithInitialCompletion(
          graph,
          {
            title: "Missing Bundle",
            recurrence: MONTHLY_AFTER_DONE,
            today: DEFAULT_TODAY,
            bundle_ids: ["B_MISSING"],
          },
          ctx,
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND" }),
        }),
      );

      expect(
        createRecurringTaskWithInitialCompletion(
          graph,
          {
            title: "Missing Contact",
            recurrence: MONTHLY_AFTER_DONE,
            today: DEFAULT_TODAY,
            contact_ids: ["C_MISSING"],
          },
          ctx,
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND" }),
        }),
      );

      expect(updateRecurringOccurrenceNote(graph, "T_OK", "TL_X", "hi", { now: "bad-ts" })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_TIMESTAMP" }),
        }),
      );

      expect(
        updateRecurringOccurrenceNote(graph, "T_OK", "TL_X", 123 as unknown as string, {
          now: LATER_NOW,
        }),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );
    });

    it("compares created_at chronologically across mixed Z/.fffZ and timezone offsets in revertLatestRecurringOccurrence", () => {
      // Case 1: .500Z is chronologically later than Z even though "." < "Z" lexicographically
      const fractionalGraph = buildTestGraph({
        tasks: [
          makeTask("T_FRAC", {
            scheduled_date: "2026-06-15",
            recurrence: MONTHLY_AFTER_DONE,
          }),
        ],
        timeline: [
          {
            id: "TL_FRAC_LATER",
            entity_id: "T_FRAC",
            created_at: "2026-04-20T10:00:00.500Z",
            kind: "system",
            event: {
              type: "occurrence_completed",
              completed_on: "2026-05-15",
              previous_scheduled_date: "2026-05-15",
              next_scheduled_date: "2026-06-15",
            },
          },
          {
            id: "TL_WHOLE_EARLIER",
            entity_id: "T_FRAC",
            created_at: "2026-04-20T10:00:00Z",
            kind: "system",
            event: {
              type: "occurrence_completed",
              completed_on: "2026-04-15",
              previous_scheduled_date: "2026-04-15",
              next_scheduled_date: "2026-05-15",
            },
          },
        ],
      });

      const fracRes = revertLatestRecurringOccurrence(fractionalGraph, "T_FRAC", {
        now: EVEN_LATER_NOW,
      });
      expect(fracRes.ok).toBe(true);
      if (fracRes.ok) {
        expect(fracRes.value.removed_entry_id).toBe("TL_FRAC_LATER");
        expect(fracRes.value.restored_scheduled_date).toBe(true);
        expect(fracRes.value.task.scheduled_date).toBe("2026-05-15");
      }

      // Case 2: 2026-04-20T10:00:00Z (10:00 UTC) is chronologically later than 2026-04-20T12:00:00+03:00 (09:00 UTC)
      const offsetGraph = buildTestGraph({
        tasks: [
          makeTask("T_OFFSET", {
            scheduled_date: "2026-06-15",
            recurrence: MONTHLY_AFTER_DONE,
          }),
        ],
        timeline: [
          {
            id: "TL_UTC_LATER",
            entity_id: "T_OFFSET",
            created_at: "2026-04-20T10:00:00Z",
            kind: "system",
            event: {
              type: "occurrence_completed",
              completed_on: "2026-05-15",
              previous_scheduled_date: "2026-05-15",
              next_scheduled_date: "2026-06-15",
            },
          },
          {
            id: "TL_OFFSET_EARLIER",
            entity_id: "T_OFFSET",
            created_at: "2026-04-20T12:00:00+03:00",
            kind: "system",
            event: {
              type: "occurrence_completed",
              completed_on: "2026-04-15",
              previous_scheduled_date: "2026-04-15",
              next_scheduled_date: "2026-05-15",
            },
          },
        ],
      });

      const offsetRes = revertLatestRecurringOccurrence(offsetGraph, "T_OFFSET", {
        now: EVEN_LATER_NOW,
      });
      expect(offsetRes.ok).toBe(true);
      if (offsetRes.ok) {
        expect(offsetRes.value.removed_entry_id).toBe("TL_UTC_LATER");
        expect(offsetRes.value.restored_scheduled_date).toBe(true);
        expect(offsetRes.value.task.scheduled_date).toBe("2026-05-15");
      }

      // Case 3: Equal instants in different representations tie-break by later timeline index
      const equalInstantGraph = buildTestGraph({
        tasks: [
          makeTask("T_TIE", {
            scheduled_date: "2026-06-15",
            recurrence: MONTHLY_AFTER_DONE,
          }),
        ],
        timeline: [
          {
            id: "TL_FIRST_OFFSET",
            entity_id: "T_TIE",
            created_at: "2026-04-20T13:00:00+03:00",
            kind: "system",
            event: {
              type: "occurrence_completed",
              completed_on: "2026-04-15",
              previous_scheduled_date: "2026-04-15",
              next_scheduled_date: "2026-05-15",
            },
          },
          {
            id: "TL_SECOND_UTC",
            entity_id: "T_TIE",
            created_at: "2026-04-20T10:00:00.000Z",
            kind: "system",
            event: {
              type: "occurrence_completed",
              completed_on: "2026-05-15",
              previous_scheduled_date: "2026-05-15",
              next_scheduled_date: "2026-06-15",
            },
          },
        ],
      });

      const tieRes = revertLatestRecurringOccurrence(equalInstantGraph, "T_TIE", {
        now: EVEN_LATER_NOW,
      });
      expect(tieRes.ok).toBe(true);
      if (tieRes.ok) {
        expect(tieRes.value.removed_entry_id).toBe("TL_SECOND_UTC");
      }
    });
  });
});

import { describe, expect, it } from "vitest";
import { createEmptyGraph } from "./graph";
import type { CasaOpsGraph, Task } from "./types";
import { validateGraph } from "./validate";

const TS = "2026-05-01T12:00:00Z";

function makeTask(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: `Task ${id}`,
    description: "",
    parent_id: null,
    execution_type: "diy",
    status: "todo",
    priority: "P2",
    ball_in_court: "me",
    follow_up_date: null,
    scheduled_date: "2026-05-15",
    recurrence: null,
    created_at: TS,
    updated_at: TS,
    ...overrides,
  };
}

function makeBaseGraph(overrides: Partial<CasaOpsGraph> = {}): CasaOpsGraph {
  const empty = createEmptyGraph();
  return {
    ...empty,
    spaces: {
      sp_kitchen: {
        id: "sp_kitchen",
        title: "Kitchen",
        description: "",
        parent_id: null,
        created_at: TS,
        updated_at: TS,
      },
    },
    fixtures: {
      fx_ac: {
        id: "fx_ac",
        title: "Split AC Unit",
        kind: "appliance",
        space_id: "sp_kitchen",
        created_at: TS,
        updated_at: TS,
      },
    },
    gates: {
      g_move_in: {
        id: "g_move_in",
        title: "Move-In Ready",
        description: "",
        parent_id: null,
        status: "locked",
        unlock_date: "2026-06-01",
        ball_in_court: "none",
        follow_up_date: null,
        priority: "P1",
        created_at: TS,
        updated_at: TS,
      },
    },
    deliverables: {
      d_gutter: {
        id: "d_gutter",
        title: "Install Rain Gutter",
        description: "",
        status: "planned",
        priority: "P1",
        created_at: TS,
        updated_at: TS,
      },
    },
    ...overrides,
  };
}

describe("validateGraph recurrence & TARGETS invariants (AC-2, AC-3)", () => {
  it("accepts a valid recurring task with nullable scheduled_date, outgoing DEPENDS_ON, TARGETS fixture, and occurrence timeline events", () => {
    const graph = makeBaseGraph({
      tasks: {
        t_clean_ac: makeTask("t_clean_ac", {
          scheduled_date: null,
          recurrence: { mode: "after_completion", interval: 3, unit: "month" },
        }),
        t_one_time_standalone: makeTask("t_one_time_standalone", {
          recurrence: null,
        }),
      },
      edges: {
        depends_on: [{ from_id: "t_clean_ac", to_id: "d_gutter" }],
        fulfills: [],
        advances: [],
        in_space: [],
        in_bundle: [],
        has_contact: [],
        targets: [
          { entity_id: "d_gutter", fixture_id: "fx_ac" },
          { entity_id: "t_clean_ac", fixture_id: "fx_ac" },
          { entity_id: "t_one_time_standalone", fixture_id: "fx_ac" },
        ],
      },
      timeline: [
        {
          id: "tl_1",
          entity_id: "t_clean_ac",
          created_at: TS,
          kind: "system",
          event: {
            type: "occurrence_completed",
            completed_on: "2026-04-01",
            previous_scheduled_date: "2026-04-01",
            next_scheduled_date: "2026-07-01",
            previous_ball_in_court: "external",
            previous_follow_up_date: "2026-03-30",
            note: "Replaced washable mesh filter",
          },
        },
        {
          id: "tl_2",
          entity_id: "t_clean_ac",
          created_at: TS,
          kind: "system",
          event: {
            type: "occurrence_skipped",
            skipped_on: "2026-04-15",
            previous_scheduled_date: null,
            next_scheduled_date: "2026-07-15",
          },
        },
      ],
    });

    const res = validateGraph(graph);
    expect(res.ok).toBe(true);
  });

  it("rejects status === 'done' while recurrence !== null with INVALID_STATUS_TRANSITION", () => {
    const graph = makeBaseGraph({
      tasks: {
        t_rec: makeTask("t_rec", {
          status: "done",
          recurrence: { mode: "after_completion", interval: 1, unit: "month" },
        }),
      },
    });

    const res = validateGraph(graph);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(
        res.error.some(
          (i) => i.code === "INVALID_STATUS_TRANSITION" && i.path === "tasks.t_rec.status",
        ),
      ).toBe(true);
    }
  });

  it("rejects invalid recurrence field on a task", () => {
    const graph = makeBaseGraph({
      tasks: {
        t_bad: makeTask("t_bad", {
          recurrence: {
            mode: "fixed_calendar",
            interval: 1,
            unit: "year",
            month: 2,
            day_of_month: 30,
            anchor_date: "2026-02-01",
          } as unknown as Task["recurrence"],
        }),
      },
    });

    const res = validateGraph(graph);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(
        res.error.some((i) => i.code === "INVALID_FIELD" && i.path === "tasks.t_bad.recurrence"),
      ).toBe(true);
    }
  });

  it("rejects PARENT_OF (parent or child), FULFILLS, ADVANCES, and incoming DEPENDS_ON on recurring tasks with RECURRING_TASK_GRAPH_CONFLICT", () => {
    const graph = makeBaseGraph({
      tasks: {
        t_parent: makeTask("t_parent"),
        t_rec_child: makeTask("t_rec_child", {
          parent_id: "t_parent",
          recurrence: { mode: "after_completion", interval: 1, unit: "week" },
        }),
        t_rec_parent: makeTask("t_rec_parent", {
          recurrence: { mode: "after_completion", interval: 2, unit: "week" },
        }),
        t_child_of_rec: makeTask("t_child_of_rec", {
          parent_id: "t_rec_parent",
        }),
        t_rec_edges: makeTask("t_rec_edges", {
          recurrence: { mode: "after_completion", interval: 1, unit: "month" },
        }),
        t_downstream: makeTask("t_downstream"),
      },
      edges: {
        depends_on: [{ from_id: "t_downstream", to_id: "t_rec_edges" }],
        fulfills: [{ task_id: "t_rec_edges", deliverable_id: "d_gutter" }],
        advances: [{ task_id: "t_rec_edges", gate_id: "g_move_in" }],
        in_space: [],
        in_bundle: [],
        has_contact: [],
        targets: [],
      },
    });

    const res = validateGraph(graph);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      const conflicts = res.error.filter((i) => i.code === "RECURRING_TASK_GRAPH_CONFLICT");
      const paths = new Set(conflicts.map((i) => i.path));
      expect(paths.has("tasks.t_rec_child.parent_id")).toBe(true);
      expect(paths.has("tasks.t_child_of_rec.parent_id")).toBe(true);
      expect(paths.has("edges.fulfills[0]")).toBe(true);
      expect(paths.has("edges.advances[0]")).toBe(true);
      expect(paths.has("edges.depends_on[0]")).toBe(true);
    }
  });

  it("enforces TARGETS mutual exclusion with FULFILLS and rejects non-Deliverable/Task TARGETS sources", () => {
    const graph = makeBaseGraph({
      tasks: {
        t_linked: makeTask("t_linked"),
      },
      edges: {
        depends_on: [],
        fulfills: [{ task_id: "t_linked", deliverable_id: "d_gutter" }],
        advances: [],
        in_space: [],
        in_bundle: [],
        has_contact: [],
        targets: [
          { entity_id: "t_linked", fixture_id: "fx_ac" },
          { entity_id: "g_move_in", fixture_id: "fx_ac" },
        ],
      },
    });

    const res = validateGraph(graph);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(
        res.error.some(
          (i) => i.code === "INVALID_EDGE_ENDPOINT" && i.path === "edges.targets[0].entity_id",
        ),
      ).toBe(true);
      expect(
        res.error.some(
          (i) => i.code === "INVALID_EDGE_ENDPOINT" && i.path === "edges.targets[1].entity_id",
        ),
      ).toBe(true);
    }
  });

  it("validates malformed occurrence_completed and occurrence_skipped timeline events", () => {
    const graph = makeBaseGraph({
      tasks: {
        t_rec: makeTask("t_rec", {
          recurrence: { mode: "after_completion", interval: 1, unit: "month" },
        }),
      },
      timeline: [
        {
          id: "tl_bad_1",
          entity_id: "t_rec",
          created_at: TS,
          kind: "system",
          event: {
            type: "occurrence_completed",
            completed_on: "2026-02-30",
            previous_scheduled_date: "bad",
            next_scheduled_date: "2026-05-99",
            previous_ball_in_court: "none" as unknown as "me",
            previous_follow_up_date: "bad-date",
            note: "   ",
          },
        },
        {
          id: "tl_bad_2",
          entity_id: "t_rec",
          created_at: TS,
          kind: "system",
          event: {
            type: "occurrence_skipped",
            skipped_on: "not-a-date",
            previous_scheduled_date: null,
            next_scheduled_date: "2026-06-01",
            note: 42 as unknown as string,
          },
        },
      ],
    });

    const res = validateGraph(graph);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      const byPath = new Map(res.error.map((i) => [i.path, i.code]));
      expect(byPath.get("timeline[0].event.completed_on")).toBe("INVALID_DATE");
      expect(byPath.get("timeline[0].event.previous_scheduled_date")).toBe("INVALID_DATE");
      expect(byPath.get("timeline[0].event.next_scheduled_date")).toBe("INVALID_DATE");
      expect(byPath.get("timeline[0].event.previous_ball_in_court")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[0].event.previous_follow_up_date")).toBe("INVALID_DATE");
      expect(byPath.get("timeline[0].event.note")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[1].event.skipped_on")).toBe("INVALID_DATE");
      expect(byPath.get("timeline[1].event.note")).toBe("INVALID_FIELD");
    }
  });
});

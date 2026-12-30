import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CasaOpsGraph, createEmptyGraph } from "../../domain";
import { DEFAULT_NOW, DEFAULT_TODAY } from "../../test/domainFixtures";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext } from "../state/context";
import { QueueRow } from "./QueueRow";

function buildGraphForQueueRow(): CasaOpsGraph {
  const graph = createEmptyGraph();
  const ts = DEFAULT_NOW;

  return {
    ...graph,
    spaces: {
      sp_home: {
        id: "sp_home",
        title: "Kitchen",
        parent_id: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    bundles: {
      bn_tile: {
        id: "bn_tile",
        title: "Tile Bundle",
        description: "",
        kind: "vendor_quote",
        notes: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    gates: {
      gt_permit: {
        id: "gt_permit",
        title: "Permit Signoff",
        status: "locked",
        priority: "P1",
        ball_in_court: "external",
        parent_id: null,
        unlock_date: null,
        follow_up_date: "2026-04-07",
        description: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    deliverables: {
      dl_counters: {
        id: "dl_counters",
        title: "Quartz Counters",
        status: "planned",
        priority: "P1",
        description: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    tasks: {
      tk_parent: {
        id: "tk_parent",
        title: "Countertop Prep",
        status: "todo",
        priority: "P2",
        execution_type: "diy",
        ball_in_court: "me",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      tk_main: {
        id: "tk_main",
        title: "Submit measurements",
        status: "in_progress",
        priority: "P2",
        execution_type: null,
        ball_in_court: "me",
        parent_id: "tk_parent",
        follow_up_date: "2026-04-12",
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      tk_single_unblocker: {
        id: "tk_single_unblocker",
        title: "Pick grout sample",
        status: "todo",
        priority: "P2",
        execution_type: "diy",
        ball_in_court: "me",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      tk_downstream_1: {
        id: "tk_downstream_1",
        title: "Install sink",
        status: "todo",
        priority: "P1",
        execution_type: "vendor",
        ball_in_court: "me",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    edges: {
      depends_on: [{ from_id: "tk_downstream_1", to_id: "tk_single_unblocker" }],
      advances: [{ task_id: "tk_main", gate_id: "gt_permit" }],
      fulfills: [{ task_id: "tk_main", deliverable_id: "dl_counters" }],
      in_space: [{ entity_id: "tk_main", space_id: "sp_home" }],
      in_bundle: [{ entity_id: "tk_main", bundle_id: "bn_tile" }],
      has_contact: [],
      targets: [],
    },
  };
}

describe("QueueRow", () => {
  let restoreViewport: (() => void) | null = null;

  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it("renders priority elevation, TBD execution type, In Progress indicator, Unlocks threshold, and stops propagation on actions", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildGraphForQueueRow();
    const inspectEntity = vi.fn();
    const onDone = vi.fn();
    const ctx = createMockAppContext({
      graph,
      today: DEFAULT_TODAY,
      inspectEntity,
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow
          entityId="tk_main"
          dateContext="do-now"
          actions={
            <button type="button" onClick={onDone}>
              Done
            </button>
          }
        />
      </CasaOpsAppContext.Provider>,
    );

    const priorityBadge = screen.getByText("P1 · raised");
    expect(priorityBadge).toBeInTheDocument();
    expect(priorityBadge).toHaveAttribute("aria-label", "P1 — High · Elevated by Quartz Counters");
    expect(priorityBadge).toHaveAttribute("title", "P1 — High · Elevated by Quartz Counters");
    expect(screen.getByText("TBD")).toBeInTheDocument();
    expect(screen.getByText("In Progress")).toBeInTheDocument();
    expect(screen.getByText("Submit measurements")).toBeInTheDocument();

    // Clicking action stops propagation and does not inspect entity
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(inspectEntity).not.toHaveBeenCalled();

    // Clicking title/body inspects entity
    fireEvent.click(screen.getByText("Submit measurements"));
    expect(inspectEntity).toHaveBeenCalledWith("tk_main");

    // Verify Unlocks 1 threshold on a task with blast_radius.total === 1
    rerender(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="tk_single_unblocker" actions={null} />
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.queryByText("Unlocks 1")).not.toBeInTheDocument();

    rerender(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="tk_single_unblocker" showUnlockSingle actions={null} />
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.getByText("Unlocks 1")).toBeInTheDocument();
  });

  it("prioritizes breadcrumbs in strict order and caps at 2 on mobile vs 3 on desktop", () => {
    restoreViewport = mockViewport("mobile");
    const graph = buildGraphForQueueRow();
    const inspectEntity = vi.fn();
    const ctx = createMockAppContext({
      graph,
      today: DEFAULT_TODAY,
      inspectEntity,
    });

    const { unmount } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="tk_main" actions={<button type="button">Done</button>} />
      </CasaOpsAppContext.Provider>,
    );

    // 5 total breadcrumbs: Pushes, Part of, Delivers, Space, Bundle
    // Mobile cap = 2 => Pushes + Part of + "+3"
    expect(screen.getByRole("button", { name: "Pushes: Permit Signoff" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Part of: Countertop Prep" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Delivers: Quartz Counters" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("+3")).toBeInTheDocument();

    // Clicking breadcrumb inspects that entity without triggering row inspect
    fireEvent.click(screen.getByRole("button", { name: "Pushes: Permit Signoff" }));
    expect(inspectEntity).toHaveBeenCalledTimes(1);
    expect(inspectEntity).toHaveBeenCalledWith("gt_permit");

    unmount();
    restoreViewport();

    // Desktop cap = 3 => Pushes + Part of + Delivers + "+2"
    restoreViewport = mockViewport("desktop");
    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="tk_main" actions={<button type="button">Done</button>} />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByRole("button", { name: "Pushes: Permit Signoff" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Part of: Countertop Prep" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delivers: Quartz Counters" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Kitchen" })).not.toBeInTheDocument();
    expect(screen.getByText("+2")).toBeInTheDocument();
  });

  it("shows delegated gate overdue chip in waiting context when overdue solely via pushed gate", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildGraphForQueueRow();
    const baseMain = graph.tasks.tk_main;
    if (baseMain === undefined) {
      throw new Error("Expected tk_main fixture");
    }
    const waitingGraph: CasaOpsGraph = {
      ...graph,
      tasks: {
        ...graph.tasks,
        tk_main: {
          ...baseMain,
          ball_in_court: "external",
          follow_up_date: null,
        },
      },
    };
    const ctx = createMockAppContext({
      graph: waitingGraph,
      today: "2026-04-10",
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow
          entityId="tk_main"
          dateContext="waiting"
          actions={<button type="button">My Turn</button>}
        />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText("Overdue 3d · via Permit Signoff")).toBeInTheDocument();
  });

  it("returns null for an unknown entity id", () => {
    const ctx = createMockAppContext();
    const { container } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="does_not_exist" actions={null} />
      </CasaOpsAppContext.Provider>,
    );
    expect(container.firstChild).toBeNull();
  });

  it("AC-5 & AC-6: renders Scheduled date chips for overdue, today, future, and blocked date clash states", () => {
    restoreViewport = mockViewport("desktop");
    const ts = DEFAULT_NOW;
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      gates: {
        gt_lock: {
          id: "gt_lock",
          title: "Permit Window",
          status: "locked",
          priority: "P1",
          ball_in_court: "none",
          parent_id: null,
          unlock_date: "2026-04-20",
          follow_up_date: null,
          description: "",
          created_at: ts,
          updated_at: ts,
        },
      },
      tasks: {
        tk_overdue: {
          id: "tk_overdue",
          title: "Past scheduled task",
          status: "todo",
          priority: "P2",
          execution_type: "diy",
          ball_in_court: "me",
          parent_id: null,
          follow_up_date: null,
          scheduled_date: "2026-04-08",
          recurrence: null,
          description: "",
          created_at: ts,
          updated_at: ts,
        },
        tk_today: {
          id: "tk_today",
          title: "Today scheduled task",
          status: "todo",
          priority: "P2",
          execution_type: "diy",
          ball_in_court: "me",
          parent_id: null,
          follow_up_date: null,
          scheduled_date: "2026-04-10",
          recurrence: null,
          description: "",
          created_at: ts,
          updated_at: ts,
        },
        tk_future: {
          id: "tk_future",
          title: "Future scheduled task",
          status: "todo",
          priority: "P2",
          execution_type: "diy",
          ball_in_court: "me",
          parent_id: null,
          follow_up_date: null,
          scheduled_date: "2026-04-14",
          recurrence: null,
          description: "",
          created_at: ts,
          updated_at: ts,
        },
        tk_clash: {
          id: "tk_clash",
          title: "Blocked clash task",
          status: "todo",
          priority: "P1",
          execution_type: "vendor",
          ball_in_court: "me",
          parent_id: null,
          follow_up_date: null,
          scheduled_date: "2026-04-14",
          recurrence: null,
          description: "",
          created_at: ts,
          updated_at: ts,
        },
      },
      edges: {
        depends_on: [{ from_id: "tk_clash", to_id: "gt_lock" }],
        advances: [],
        fulfills: [],
        in_space: [],
        in_bundle: [],
        has_contact: [],
        targets: [],
      },
    };
    const ctx = createMockAppContext({ graph, today: "2026-04-10" });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="tk_overdue" dateContext="do-now" actions={null} />
      </CasaOpsAppContext.Provider>,
    );
    const overdueChip = screen.getByText("Scheduled · Overdue (Apr 8)");
    expect(overdueChip).toHaveAttribute("data-tone", "overdue");

    rerender(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="tk_today" dateContext="do-now" actions={null} />
      </CasaOpsAppContext.Provider>,
    );
    const todayChip = screen.getByText("Scheduled · Today");
    expect(todayChip).toHaveAttribute("data-tone", "calendar");

    rerender(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="tk_future" dateContext="do-now" actions={null} />
      </CasaOpsAppContext.Provider>,
    );
    const futureChip = screen.getByText("Scheduled · Apr 14");
    expect(futureChip).toHaveAttribute("data-tone", "neutral");

    rerender(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="tk_clash" dateContext="none" actions={null} />
      </CasaOpsAppContext.Provider>,
    );
    const clashChip = screen.getByText("Scheduled Apr 14 · date clash");
    expect(clashChip).toHaveAttribute("data-tone", "nudge");
  });

  it("AC-6: suppresses overdue styling on deferred tasks when isDeferredDisplay is true", () => {
    restoreViewport = mockViewport("desktop");
    const ts = DEFAULT_NOW;
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      tasks: {
        tk_paused: {
          id: "tk_paused",
          title: "Deferred patio work",
          status: "deferred",
          priority: "P2",
          execution_type: "vendor",
          ball_in_court: "external",
          parent_id: null,
          follow_up_date: "2026-04-06",
          scheduled_date: "2026-04-08",
          recurrence: null,
          description: "",
          created_at: ts,
          updated_at: ts,
        },
      },
    };
    const ctx = createMockAppContext({ graph, today: "2026-04-10" });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="tk_paused" dateContext="waiting" isDeferredDisplay actions={null} />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.queryByText(/Overdue/i)).not.toBeInTheDocument();
    const pausedSched = screen.getByText("Paused · Apr 8");
    const pausedFollowUp = screen.getByText("Paused · Apr 6");
    expect(pausedSched).toHaveAttribute("data-tone", "neutral");
    expect(pausedFollowUp).toHaveAttribute("data-tone", "neutral");
  });

  it("AC-6: displays repeat schedule pill and Needs due date chip for recurring tasks", () => {
    restoreViewport = mockViewport("desktop");
    const ts = DEFAULT_NOW;
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      tasks: {
        tk_rec: {
          id: "tk_rec",
          title: "Replace HVAC Filter",
          status: "todo",
          priority: "P2",
          execution_type: "diy",
          ball_in_court: "me",
          parent_id: null,
          follow_up_date: null,
          scheduled_date: null,
          recurrence: { mode: "after_completion", interval: 3, unit: "month" },
          description: "",
          created_at: ts,
          updated_at: ts,
        },
      },
    };
    const ctx = createMockAppContext({ graph, today: "2026-04-10" });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="tk_rec" dateContext="do-now" actions={null} />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText("Every 3 months after done")).toBeInTheDocument();
    const needsChip = screen.getByText("Needs due date");
    expect(needsChip).toHaveAttribute("data-tone", "nudge");
  });
});

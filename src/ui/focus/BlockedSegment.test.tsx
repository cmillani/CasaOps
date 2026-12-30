import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CasaOpsGraph, createEmptyGraph } from "../../domain";
import { DEFAULT_NOW } from "../../test/domainFixtures";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext } from "../state/context";
import { BlockedSegment } from "./BlockedSegment";
import { DEFAULT_FOCUS_SESSION_STATE } from "./filters";

function buildBlockedGraph(): CasaOpsGraph {
  const ts = DEFAULT_NOW;
  return {
    ...createEmptyGraph(),
    gates: {
      gt_ext: {
        id: "gt_ext",
        title: "Permit Approval",
        status: "locked",
        priority: "P1",
        ball_in_court: "external",
        parent_id: null,
        unlock_date: null,
        follow_up_date: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      gt_dual_two: {
        id: "gt_dual_two",
        title: "Inspection Slot",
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
      gt_dual_three: {
        id: "gt_dual_three",
        title: "Final Occupancy",
        status: "locked",
        priority: "P0",
        ball_in_court: "none",
        parent_id: null,
        unlock_date: "2026-04-25",
        follow_up_date: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      gt_sub: {
        id: "gt_sub",
        title: "Sub Gate A",
        status: "locked",
        priority: "P2",
        ball_in_court: "external",
        parent_id: "gt_dual_three",
        unlock_date: null,
        follow_up_date: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      gt_date_only: {
        id: "gt_date_only",
        title: "Delivery Window",
        status: "locked",
        priority: "P2",
        ball_in_court: "none",
        parent_id: null,
        unlock_date: "2026-04-18",
        follow_up_date: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    tasks: {
      tk_actionable_prereq: {
        id: "tk_actionable_prereq",
        title: "Submit site plan",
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
      tk_paused_root: {
        id: "tk_paused_root",
        title: "Order custom door",
        status: "deferred",
        priority: "P2",
        execution_type: "purchase",
        ball_in_court: "me",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      tk_paused_child: {
        id: "tk_paused_child",
        title: "Install door hardware",
        status: "todo",
        priority: "P2",
        execution_type: "diy",
        ball_in_court: "me",
        parent_id: "tk_paused_root",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      tk_blocked_by_paused: {
        id: "tk_blocked_by_paused",
        title: "Paint entry trim",
        status: "todo",
        priority: "P1",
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
      tk_blocked_by_date: {
        id: "tk_blocked_by_date",
        title: "Unpack appliances",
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
      tk_blocked_by_actionable: {
        id: "tk_blocked_by_actionable",
        title: "Schedule trenching",
        status: "todo",
        priority: "P2",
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
      depends_on: [
        // Dual-blocked gate with exactly 2 root blockers (gt_ext + own unlock_date)
        { from_id: "gt_dual_two", to_id: "gt_ext" },
        // Dual-blocked umbrella gate with >= 3 root blockers (gt_ext + tk_actionable_prereq + own unlock_date)
        { from_id: "gt_dual_three", to_id: "gt_ext" },
        { from_id: "gt_dual_three", to_id: "tk_actionable_prereq" },
        // Task blocked by paused root -> creates deferred conflict
        { from_id: "tk_blocked_by_paused", to_id: "tk_paused_root" },
        // Task blocked strictly by date gate
        { from_id: "tk_blocked_by_date", to_id: "gt_date_only" },
        // Task blocked by actionable task
        { from_id: "tk_blocked_by_actionable", to_id: "tk_actionable_prereq" },
      ],
      advances: [],
      fulfills: [],
      in_space: [],
      in_bundle: [],
      has_contact: [],
      targets: [],
    },
  };
}

describe("BlockedSegment", () => {
  let restoreViewport: (() => void) | null = null;

  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it("renders all 4 blocker categories, deduplicates dual-blocked Gate chips, and shows umbrella sub-gate cue", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildBlockedGraph();
    const inspectEntity = vi.fn();

    const ctx = createMockAppContext({
      graph,
      today: "2026-04-10",
      inspectEntity,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <BlockedSegment />
      </CasaOpsAppContext.Provider>,
    );

    // Dual-blocked gate with exactly 2 root blockers: renders both inline, ZERO "+1 more"
    const dualTwoRow = screen
      .getByText("Inspection Slot")
      .closest("[data-entity-id]") as HTMLElement;
    expect(within(dualTwoRow).getByText("Waiting on Permit Approval")).toBeInTheDocument();
    expect(within(dualTwoRow).getByText("Unlock date · Apr 20")).toBeInTheDocument();
    expect(within(dualTwoRow).queryByText(/\+1 more/i)).not.toBeInTheDocument();

    // Dual-blocked umbrella gate with >= 3 root blockers: shows primary + own unlock date + "+K more" + sub-gates cue
    const dualThreeRow = screen
      .getByText("Final Occupancy")
      .closest("[data-entity-id]") as HTMLElement;
    expect(within(dualThreeRow).getByText("Unlock date · Apr 25")).toBeInTheDocument();
    expect(within(dualThreeRow).getByText("Waiting on 1 sub-gate")).toBeInTheDocument();
    const moreBtn = within(dualThreeRow).getByRole("button", { name: /\+\d+ more/i });
    fireEvent.click(moreBtn);
    expect(
      within(dualThreeRow).getByRole("button", { name: /Submit site plan/i }),
    ).toBeInTheDocument();

    // All 4 categories represented
    expect(screen.getByText("Waiting for Delivery Window · Apr 18")).toBeInTheDocument();
    const trenchingRow = screen
      .getByText("Schedule trenching")
      .closest("[data-entity-id]") as HTMLElement;
    const actionableChip = within(trenchingRow).getByText("Needs your action: Submit site plan");
    expect(actionableChip).toBeInTheDocument();
    expect(screen.getByText("Held by paused item: Order custom door")).toBeInTheDocument();

    // Clicking blocker chip jumps to blocker entity
    fireEvent.click(actionableChip);
    expect(inspectEntity).toHaveBeenCalledWith("tk_actionable_prereq");
  });

  it("auto-expands Paused (Deferred) on active conflicts, distinguishes direct Resume vs Paused via Cause, and keeps Blocked-only filters scoped away from Deferred", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildBlockedGraph();
    const resumeDeferredTargets = vi.fn(async () => true);
    const inspectEntity = vi.fn();

    const ctx = createMockAppContext({
      graph,
      today: "2026-04-10",
      resumeDeferredTargets,
      inspectEntity,
      focusSession: {
        ...DEFAULT_FOCUS_SESSION_STATE,
        blocked: {
          ...DEFAULT_FOCUS_SESSION_STATE.blocked,
          hideDateOnlyWaits: true,
        },
      },
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <BlockedSegment />
      </CasaOpsAppContext.Provider>,
    );

    // Date-only task hidden by Hide date-only waits
    expect(screen.queryByText("Unpack appliances")).not.toBeInTheDocument();

    // Paused (Deferred) auto-expands because tk_paused_root blocks active tk_blocked_by_paused
    const pausedHeader = screen.getByRole("button", { name: /Paused \(Deferred\)/i });
    expect(pausedHeader).toHaveAttribute("aria-expanded", "true");
    expect(within(pausedHeader).getByText(/1 conflict/i)).toBeInTheDocument();

    // Direct deferred node with active conflict: Blocking 1 active item + Resume + Inspect Blocked (1)
    const rootRow = screen
      .getByText("Order custom door")
      .closest("[data-entity-id]") as HTMLElement;
    expect(within(rootRow).getByText("Blocking 1 active item")).toBeInTheDocument();
    fireEvent.click(within(rootRow).getByRole("button", { name: "Resume" }));
    expect(resumeDeferredTargets).toHaveBeenCalledWith(["tk_paused_root"]);
    fireEvent.click(within(rootRow).getByRole("button", { name: "Inspect Blocked (1)" }));
    expect(inspectEntity).toHaveBeenCalledWith("tk_paused_root", "blocks-unlocks");

    // Effectively deferred child: shows Paused via Order custom door + Resume Order custom door
    const childRow = screen
      .getByText("Install door hardware")
      .closest("[data-entity-id]") as HTMLElement;
    expect(within(childRow).getByText("Paused via Order custom door")).toBeInTheDocument();
    fireEvent.click(within(childRow).getByRole("button", { name: "Resume Order custom door" }));
    expect(resumeDeferredTargets).toHaveBeenCalledWith(["tk_paused_root"]);
  });

  it("AC-5 & AC-6: shows date-clash chip on blocked scheduled tasks and suppresses overdue styling on deferred tasks", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildBlockedGraph();
    const baseDateTask = graph.tasks.tk_blocked_by_date;
    const basePausedRoot = graph.tasks.tk_paused_root;
    if (baseDateTask === undefined || basePausedRoot === undefined) {
      throw new Error("Expected fixture tasks");
    }
    const updatedGraph: CasaOpsGraph = {
      ...graph,
      tasks: {
        ...graph.tasks,
        tk_blocked_by_date: {
          ...baseDateTask,
          scheduled_date: "2026-04-15", // earlier than gt_date_only unlock_date 2026-04-18
        },
        tk_paused_root: {
          ...basePausedRoot,
          scheduled_date: "2026-04-05",
          follow_up_date: "2026-04-06",
        },
      },
    };
    const ctx = createMockAppContext({
      graph: updatedGraph,
      today: "2026-04-10",
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <BlockedSegment />
      </CasaOpsAppContext.Provider>,
    );

    const clashRow = screen
      .getByText("Unpack appliances")
      .closest("[data-entity-id]") as HTMLElement;
    const clashChip = within(clashRow).getByText("Scheduled Apr 15 · date clash");
    expect(clashChip).toHaveAttribute("data-tone", "nudge");

    // Paused (Deferred) auto-expands because tk_paused_root has a conflict
    const pausedRow = screen
      .getByText("Order custom door")
      .closest("[data-entity-id]") as HTMLElement;
    expect(within(pausedRow).queryByText(/Overdue/i)).not.toBeInTheDocument();
    expect(within(pausedRow).getByText("Paused · Apr 5")).toHaveAttribute("data-tone", "neutral");
    expect(within(pausedRow).getByText("Paused · Apr 6")).toHaveAttribute("data-tone", "neutral");
  });

  it("AC-6 & AC-7: renders repeat pill on blocked routines without Mark done, and opens RoutineCatchUpPopover when resuming overdue/dateless deferred routines", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      deliverables: {
        dl_roof: {
          id: "dl_roof",
          title: "Replace Roof",
          status: "planned",
          priority: "P1",
          description: "",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
      tasks: {
        tk_blocked_rec: {
          id: "tk_blocked_rec",
          title: "Clean Gutters",
          status: "todo",
          priority: "P2",
          execution_type: "vendor",
          ball_in_court: "me",
          parent_id: null,
          follow_up_date: null,
          scheduled_date: null,
          recurrence: {
            mode: "fixed_calendar",
            interval: 1,
            unit: "year",
            month: 10,
            day_of_month: 15,
            anchor_date: "2026-10-15",
          },
          description: "",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
        tk_deferred_past: {
          id: "tk_deferred_past",
          title: "Replace Water Filter",
          status: "deferred",
          priority: "P2",
          execution_type: "diy",
          ball_in_court: "me",
          parent_id: null,
          follow_up_date: null,
          scheduled_date: "2026-04-02",
          recurrence: { mode: "after_completion", interval: 3, unit: "month" },
          description: "",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
        tk_deferred_future: {
          id: "tk_deferred_future",
          title: "Service AC Unit",
          status: "deferred",
          priority: "P2",
          execution_type: "vendor",
          ball_in_court: "me",
          parent_id: null,
          follow_up_date: null,
          scheduled_date: "2026-05-01",
          recurrence: { mode: "after_completion", interval: 1, unit: "year" },
          description: "",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
      edges: {
        ...createEmptyGraph().edges,
        depends_on: [{ from_id: "tk_blocked_rec", to_id: "dl_roof" }],
      },
    };
    const resumeDeferredTargets = vi.fn(async () => true);
    const resumeOrReopenRoutine = vi.fn(async () => ({ ok: true as const, output: { graph } }));

    const ctx = createMockAppContext({
      graph,
      today: "2026-04-10",
      resumeDeferredTargets,
      resumeOrReopenRoutine,
      focusSession: {
        ...DEFAULT_FOCUS_SESSION_STATE,
        sectionOverrides: { deferred: true },
      },
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <BlockedSegment />
      </CasaOpsAppContext.Provider>,
    );

    const blockedRow = screen.getByText("Clean Gutters").closest("[data-entity-id]") as HTMLElement;
    expect(within(blockedRow).getByText("Yearly on Oct 15")).toBeInTheDocument();
    expect(
      within(blockedRow).queryByRole("button", { name: /Mark done/i }),
    ).not.toBeInTheDocument();

    // Resuming overdue deferred routine opens RoutineCatchUpPopover
    const pastRow = screen
      .getByText("Replace Water Filter")
      .closest("[data-entity-id]") as HTMLElement;
    fireEvent.click(within(pastRow).getByRole("button", { name: "Resume" }));
    expect(screen.getByRole("dialog", { name: "Resume routine" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Keep overdue \(Apr 2\)/i }));
    expect(resumeOrReopenRoutine).toHaveBeenCalledWith("tk_deferred_past", "2026-04-02");

    // Resuming future-dated deferred routine resumes directly
    const futureRow = screen
      .getByText("Service AC Unit")
      .closest("[data-entity-id]") as HTMLElement;
    fireEvent.click(within(futureRow).getByRole("button", { name: "Resume" }));
    expect(resumeDeferredTargets).toHaveBeenCalledWith(["tk_deferred_future"]);
  });
});

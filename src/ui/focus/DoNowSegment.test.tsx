import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CasaOpsGraph, createEmptyGraph } from "../../domain";
import { DEFAULT_NOW, DEFAULT_TODAY } from "../../test/domainFixtures";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext } from "../state/context";
import { DoNowSegment } from "./DoNowSegment";
import { DEFAULT_FOCUS_SESSION_STATE, type FocusUiSessionState } from "./filters";

function makeBaseTask(
  id: string,
  title: string,
  overrides: Partial<CasaOpsGraph["tasks"][string]> = {},
): CasaOpsGraph["tasks"][string] {
  return {
    id,
    title,
    status: "todo",
    priority: "P2",
    execution_type: "diy",
    ball_in_court: "me",
    parent_id: null,
    follow_up_date: null,
    scheduled_date: null,
    recurrence: null,
    description: "",
    created_at: DEFAULT_NOW,
    updated_at: DEFAULT_NOW,
    ...overrides,
  };
}

function makeBaseDeliverable(
  id: string,
  title: string,
  overrides: Partial<CasaOpsGraph["deliverables"][string]> = {},
): CasaOpsGraph["deliverables"][string] {
  return {
    id,
    title,
    status: "planned",
    priority: "P2",
    description: "",
    created_at: DEFAULT_NOW,
    updated_at: DEFAULT_NOW,
    ...overrides,
  };
}

function makeBaseGate(
  id: string,
  title: string,
  overrides: Partial<CasaOpsGraph["gates"][string]> = {},
): CasaOpsGraph["gates"][string] {
  return {
    id,
    title,
    status: "locked",
    priority: "P2",
    ball_in_court: "none",
    parent_id: null,
    unlock_date: null,
    follow_up_date: null,
    description: "",
    created_at: DEFAULT_NOW,
    updated_at: DEFAULT_NOW,
    ...overrides,
  };
}

describe("DoNowSegment", () => {
  let restoreViewport: (() => void) | null = null;

  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it("renders Ready to Complete/Unlock, Needs Next Action (no_delivery_step_yet & stalled_on_deferred_work), and Prerequisite Canceled Review with anti-blind-dismiss", () => {
    restoreViewport = mockViewport("desktop");
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      gates: {
        gt_ready_date: makeBaseGate("gt_ready_date", "Concrete Cured", {
          unlock_date: "2026-04-08",
        }),
      },
      deliverables: {
        dl_ready: makeBaseDeliverable("dl_ready", "New Vanity Installed"),
        dl_no_step: makeBaseDeliverable("dl_no_step", "Backyard Deck"),
        dl_stalled_one: makeBaseDeliverable("dl_stalled_one", "Mudroom Bench"),
        dl_stalled_multi: makeBaseDeliverable("dl_stalled_multi", "Pantry Shelving"),
      },
      tasks: {
        tk_ready_step: makeBaseTask("tk_ready_step", "Mount vanity", { status: "done" }),
        tk_ready_canceled: makeBaseTask("tk_ready_canceled", "Old trim step", {
          status: "canceled",
        }),
        tk_prep_done: makeBaseTask("tk_prep_done", "Request deck quotes", {
          status: "done",
          execution_type: "outreach",
        }),
        // Effectively deferred step: tk_eff_child is todo, parent tk_def_root is deferred
        tk_def_root: makeBaseTask("tk_def_root", "Order custom brackets", {
          status: "deferred",
        }),
        tk_eff_child: makeBaseTask("tk_eff_child", "Assemble bench", {
          status: "todo",
          parent_id: "tk_def_root",
        }),
        // Two directly deferred steps for dl_stalled_multi
        tk_def_a: makeBaseTask("tk_def_a", "Sand shelves", { status: "deferred" }),
        tk_def_b: makeBaseTask("tk_def_b", "Paint shelves", { status: "deferred" }),
        // Canceled prereqs
        tk_prereq_1: makeBaseTask("tk_prereq_1", "Remove wall", { status: "canceled" }),
        tk_prereq_2: makeBaseTask("tk_prereq_2", "Patch floor", { status: "canceled" }),
        tk_review_one: makeBaseTask("tk_review_one", "Paint hallway"),
        tk_review_two: makeBaseTask("tk_review_two", "Install baseboard"),
      },
      edges: {
        depends_on: [
          { from_id: "tk_review_one", to_id: "tk_prereq_1" },
          { from_id: "tk_review_two", to_id: "tk_prereq_1" },
          { from_id: "tk_review_two", to_id: "tk_prereq_2" },
        ],
        advances: [],
        fulfills: [
          { task_id: "tk_ready_step", deliverable_id: "dl_ready" },
          { task_id: "tk_ready_canceled", deliverable_id: "dl_ready" },
          { task_id: "tk_prep_done", deliverable_id: "dl_no_step" },
          { task_id: "tk_eff_child", deliverable_id: "dl_stalled_one" },
          { task_id: "tk_def_a", deliverable_id: "dl_stalled_multi" },
          { task_id: "tk_def_b", deliverable_id: "dl_stalled_multi" },
        ],
        in_space: [],
        in_bundle: [],
        has_contact: [],
        targets: [],
      },
      cancellation_reviews: [
        {
          id: "cr_1",
          dependent_id: "tk_review_one",
          canceled_prerequisite_id: "tk_prereq_1",
          canceled_at: DEFAULT_NOW,
          dismissed_at: null,
        },
        {
          id: "cr_2",
          dependent_id: "tk_review_two",
          canceled_prerequisite_id: "tk_prereq_1",
          canceled_at: DEFAULT_NOW,
          dismissed_at: null,
        },
        {
          id: "cr_3",
          dependent_id: "tk_review_two",
          canceled_prerequisite_id: "tk_prereq_2",
          canceled_at: DEFAULT_NOW,
          dismissed_at: null,
        },
      ],
    };

    const completeOrUnlock = vi.fn(async () => true);
    const openCapture = vi.fn();
    const resumeDeferredTargets = vi.fn(async () => true);
    const requestDeferEntity = vi.fn(async () => true);
    const dismissCancellationReviewItem = vi.fn(async () => true);
    const inspectEntity = vi.fn();

    const ctx = createMockAppContext({
      graph,
      today: DEFAULT_TODAY,
      completeOrUnlock,
      openCapture,
      resumeDeferredTargets,
      requestDeferEntity,
      dismissCancellationReviewItem,
      inspectEntity,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <DoNowSegment onOpenQuickContact={vi.fn()} />
      </CasaOpsAppContext.Provider>,
    );

    // Strip 1: Ready to Complete / Unlock
    expect(
      screen.getByRole("button", { name: /Ready to Complete \/ Unlock \(2\)/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Unlock date reached/i)).toBeInTheDocument();
    expect(screen.getByText(/All 1 delivery steps done · 1 canceled/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Unlock Gate" }));
    expect(completeOrUnlock).toHaveBeenCalledWith("gt_ready_date");

    // Strip 2: Needs Next Action
    const needsSection = screen
      .getByRole("button", { name: /Needs Next Action \(3\)/i })
      .closest("section");
    expect(needsSection).not.toBeNull();
    if (needsSection !== null) {
      // no_delivery_step_yet
      expect(within(needsSection).getByText("No delivery step yet")).toBeInTheDocument();
      expect(within(needsSection).getByText("0 delivery steps · 1 prep done")).toBeInTheDocument();

      // stalled_on_deferred_work (1 root cause via effective deferral -> resolves tk_eff_child to tk_def_root)
      const stalledOneRow = within(needsSection)
        .getByText("Mudroom Bench")
        .closest("[data-entity-id]");
      expect(stalledOneRow).not.toBeNull();
      if (stalledOneRow !== null) {
        expect(
          within(stalledOneRow as HTMLElement).getByText("Waiting on paused work"),
        ).toBeInTheDocument();
        expect(
          within(stalledOneRow as HTMLElement).queryByRole("button", { name: "Mark Done" }),
        ).not.toBeInTheDocument();
        fireEvent.click(
          within(stalledOneRow as HTMLElement).getByRole("button", {
            name: "Resume Deferred Step",
          }),
        );
        expect(resumeDeferredTargets).toHaveBeenCalledWith(["tk_def_root"]);
      }

      // stalled_on_deferred_work (> 1 root causes -> chooser popover with Resume All)
      const stalledMultiRow = within(needsSection)
        .getByText("Pantry Shelving")
        .closest("[data-entity-id]");
      expect(stalledMultiRow).not.toBeNull();
      if (stalledMultiRow !== null) {
        expect(
          within(stalledMultiRow as HTMLElement).queryByRole("button", { name: "Mark Done" }),
        ).not.toBeInTheDocument();
        fireEvent.click(
          within(stalledMultiRow as HTMLElement).getByRole("button", {
            name: "Resume Deferred Step",
          }),
        );
        fireEvent.click(screen.getByRole("button", { name: "Resume All" }));
        expect(resumeDeferredTargets).toHaveBeenCalledWith(["tk_def_a", "tk_def_b"]);
      }
    }

    // Strip 3: Prerequisite Canceled — Review
    const reviewSection = screen
      .getByRole("button", { name: /Prerequisite Canceled — Review \(2\)/i })
      .closest("section");
    expect(reviewSection).not.toBeNull();
    if (reviewSection !== null) {
      // K === 1 -> 1-tap Dismiss
      fireEvent.click(within(reviewSection).getByRole("button", { name: "Dismiss" }));
      expect(dismissCancellationReviewItem).toHaveBeenCalledWith("tk_review_one", "tk_prereq_1");

      // K >= 2 -> Review (2), never blind Dismiss
      fireEvent.click(within(reviewSection).getByRole("button", { name: "Review (2)" }));
      expect(inspectEntity).toHaveBeenCalledWith("tk_review_two", "cancellation-review");
    }
  });

  it("enforces mobile density guard (> 4 strip items auto-collapses strips 2+), 3-row cap + Show all N, and Always shown cue when filters are active", () => {
    restoreViewport = mockViewport("mobile");
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      gates: {
        gt_1: makeBaseGate("gt_1", "Gate 1", { unlock_date: "2026-04-01" }),
        gt_2: makeBaseGate("gt_2", "Gate 2", { unlock_date: "2026-04-02" }),
        gt_3: makeBaseGate("gt_3", "Gate 3", { unlock_date: "2026-04-03" }),
        gt_4: makeBaseGate("gt_4", "Gate 4", { unlock_date: "2026-04-04" }),
      },
      deliverables: {
        dl_1: makeBaseDeliverable("dl_1", "Deliverable 1"),
      },
      tasks: {
        tk_a: makeBaseTask("tk_a", "Simple DIY task", { execution_type: "diy" }),
      },
    };

    let session: FocusUiSessionState = {
      ...DEFAULT_FOCUS_SESSION_STATE,
      doNow: {
        ...DEFAULT_FOCUS_SESSION_STATE.doNow,
        executionTypes: ["vendor"], // yields 0 matches in Actionable Now
      },
    };
    const updateFocusSession = vi.fn(
      (updater: (prev: FocusUiSessionState) => FocusUiSessionState) => {
        session = updater(session);
      },
    );

    const ctx = createMockAppContext({
      graph,
      today: DEFAULT_TODAY,
      focusSession: session,
      updateFocusSession,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <DoNowSegment onOpenQuickContact={vi.fn()} />
      </CasaOpsAppContext.Provider>,
    );

    // Total strip items = 4 + 1 = 5 (> 4) on mobile => strip 1 expanded, strip 2 collapsed
    const readyHeader = screen.getByRole("button", { name: /Ready to Complete \/ Unlock \(4\)/i });
    const needsHeader = screen.getByRole("button", { name: /Needs Next Action \(1\)/i });
    expect(readyHeader).toHaveAttribute("aria-expanded", "true");
    expect(needsHeader).toHaveAttribute("aria-expanded", "false");

    // 3-row cap on Ready strip with Show all 4 button
    expect(screen.getByText("Gate 1")).toBeInTheDocument();
    expect(screen.getByText("Gate 3")).toBeInTheDocument();
    expect(screen.queryByText("Gate 4")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show all 4" })).toBeInTheDocument();

    // Always shown pill displayed because Actionable Now has active filter
    expect(screen.getAllByText("Always shown").length).toBeGreaterThanOrEqual(1);

    // Zero filter matches empty state with Clear all filters button
    expect(screen.getByText("No actionable items match your current filters")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear all filters" }));
    expect(session.doNow.executionTypes).toEqual([]);
  });

  it("supports Priority First vs Most Unlocks First sorting, quick actions, and Recently completed footer link", () => {
    restoreViewport = mockViewport("desktop");
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      tasks: {
        tk_high: makeBaseTask("tk_high", "Urgent solo task", { priority: "P0" }),
        tk_unblocker: makeBaseTask("tk_unblocker", "Unblocks downstream", { priority: "P2" }),
        tk_down_1: makeBaseTask("tk_down_1", "Downstream 1", { priority: "P2" }),
        tk_completed: makeBaseTask("tk_completed", "Already finished", { status: "done" }),
      },
      edges: {
        depends_on: [{ from_id: "tk_down_1", to_id: "tk_unblocker" }],
        advances: [],
        fulfills: [],
        in_space: [],
        in_bundle: [],
        has_contact: [],
        targets: [],
      },
    };

    let session: FocusUiSessionState = {
      ...DEFAULT_FOCUS_SESSION_STATE,
      doNow: {
        ...DEFAULT_FOCUS_SESSION_STATE.doNow,
        sortMode: "most_unlocks_first",
      },
    };
    const updateFocusSession = vi.fn(
      (updater: (prev: FocusUiSessionState) => FocusUiSessionState) => {
        session = updater(session);
      },
    );
    const openQuickSearch = vi.fn();
    const handOffEntity = vi.fn(async () => true);

    const ctx = createMockAppContext({
      graph,
      today: DEFAULT_TODAY,
      focusSession: session,
      updateFocusSession,
      openQuickSearch,
      handOffEntity,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <DoNowSegment onOpenQuickContact={vi.fn()} />
      </CasaOpsAppContext.Provider>,
    );

    // Under Most Unlocks First, Unlocks 1 is displayed and tk_unblocker comes first
    expect(screen.getByText("Unlocks 1")).toBeInTheDocument();
    const rows = screen.getAllByTestId("actionable-row");
    const firstRow = rows[0];
    expect(firstRow).toBeDefined();
    if (firstRow !== undefined) {
      expect(within(firstRow).getByText("Unblocks downstream")).toBeInTheDocument();

      // Hand Off quick action
      fireEvent.click(within(firstRow).getByRole("button", { name: "Hand off to external" }));
      expect(handOffEntity).toHaveBeenCalledWith("tk_unblocker");
    }

    // Toggle back to Priority First
    fireEvent.click(screen.getByRole("button", { name: "Priority First" }));
    expect(session.doNow.sortMode).toBe("priority_first");

    // Recently completed (1) footer link
    fireEvent.click(screen.getByRole("button", { name: "Recently completed (1)" }));
    expect(openQuickSearch).toHaveBeenCalledWith({ focusRecentlyCompleted: true });
  });

  it("renders distinct empty states for strips-only vs completely clear Do Now with contextual Waiting/Blocked links", () => {
    restoreViewport = mockViewport("desktop");
    const navigateFocusSegment = vi.fn();

    const stripsOnlyGraph: CasaOpsGraph = {
      ...createEmptyGraph(),
      deliverables: {
        dl_only: makeBaseDeliverable("dl_only", "Paint Porch"),
      },
    };
    const stripsOnlyCtx = createMockAppContext({
      graph: stripsOnlyGraph,
      today: DEFAULT_TODAY,
      navigateFocusSegment,
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={stripsOnlyCtx}>
        <DoNowSegment onOpenQuickContact={vi.fn()} />
      </CasaOpsAppContext.Provider>,
    );

    expect(
      screen.getByText("No solo steps queued below — review the highlighted items above."),
    ).toBeInTheDocument();

    const clearDoNowGraph: CasaOpsGraph = {
      ...createEmptyGraph(),
      tasks: {
        tk_ext: makeBaseTask("tk_ext", "Await city permit", {
          ball_in_court: "external",
          follow_up_date: "2026-04-05",
        }),
        tk_blocked: makeBaseTask("tk_blocked", "Start excavation"),
      },
      edges: {
        depends_on: [{ from_id: "tk_blocked", to_id: "tk_ext" }],
        advances: [],
        fulfills: [],
        in_space: [],
        in_bundle: [],
        has_contact: [],
        targets: [],
      },
    };
    const clearCtx = createMockAppContext({
      graph: clearDoNowGraph,
      today: "2026-04-10",
      navigateFocusSegment,
    });

    rerender(
      <CasaOpsAppContext.Provider value={clearCtx}>
        <DoNowSegment onOpenQuickContact={vi.fn()} />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText("Nothing waiting on your turn right now")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Check 1 overdue follow-ups in Waiting/i }));
    expect(navigateFocusSegment).toHaveBeenCalledWith("waiting");
    fireEvent.click(screen.getByRole("button", { name: /Review blocked items/i }));
    expect(navigateFocusSegment).toHaveBeenCalledWith("blocked");
  });

  it("renders Expand quick action on eligible discovery tasks and calls openDiscoveryExpansion", () => {
    restoreViewport = mockViewport("desktop");
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      tasks: {
        tk_disc: makeBaseTask("tk_disc", "Research heat pump options", {
          execution_type: "discovery",
        }),
        tk_diy: makeBaseTask("tk_diy", "Tighten cabinet hinge", {
          execution_type: "diy",
        }),
      },
    };
    const openDiscoveryExpansion = vi.fn();
    const ctx = createMockAppContext({
      graph,
      today: DEFAULT_TODAY,
      openDiscoveryExpansion,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <DoNowSegment onOpenQuickContact={vi.fn()} />
      </CasaOpsAppContext.Provider>,
    );

    const rows = screen.getAllByTestId("actionable-row");
    const discRow = rows.find((row) => row.textContent?.includes("Research heat pump options"));
    const diyRow = rows.find((row) => row.textContent?.includes("Tighten cabinet hinge"));
    expect(discRow).toBeDefined();
    expect(diyRow).toBeDefined();

    if (discRow !== undefined) {
      const expandBtn = within(discRow).getByRole("button", { name: /^Expand$/i });
      fireEvent.click(expandBtn);
      expect(openDiscoveryExpansion).toHaveBeenCalledWith("tk_disc");
    }

    if (diyRow !== undefined) {
      expect(within(diyRow).queryByRole("button", { name: /^Expand$/i })).not.toBeInTheDocument();
    }
  });

  it("AC-1 & AC-6: groups future-scheduled tasks into Scheduled Ahead (N) expanded when <= 3 and still completable early", () => {
    restoreViewport = mockViewport("desktop");
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      tasks: {
        tk_undated: makeBaseTask("tk_undated", "Patch drywall"),
        tk_today: makeBaseTask("tk_today", "Meet plumber", { scheduled_date: "2026-04-10" }),
        tk_overdue: makeBaseTask("tk_overdue", "Pick up trim", { scheduled_date: "2026-04-08" }),
        tk_future_1: makeBaseTask("tk_future_1", "Paint hallway", { scheduled_date: "2026-04-14" }),
        tk_future_2: makeBaseTask("tk_future_2", "Hang mirror", { scheduled_date: "2026-04-16" }),
      },
    };
    const completeOrUnlock = vi.fn(async () => true);
    const ctx = createMockAppContext({
      graph,
      today: "2026-04-10",
      completeOrUnlock,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <DoNowSegment onOpenQuickContact={vi.fn()} />
      </CasaOpsAppContext.Provider>,
    );

    const scheduledAheadSection = screen.getByRole("region", { name: /Scheduled Ahead/i });
    const toggleBtn = within(scheduledAheadSection).getByRole("button", {
      name: /Scheduled Ahead \(2\)/i,
    });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    expect(
      within(scheduledAheadSection).getByText(
        "Planned for a future day — still open if you want to prep or finish early",
      ),
    ).toBeInTheDocument();

    // Future tasks live in Scheduled Ahead, while undated/today/overdue stay above
    expect(within(scheduledAheadSection).getByText("Paint hallway")).toBeInTheDocument();
    expect(within(scheduledAheadSection).getByText("Hang mirror")).toBeInTheDocument();
    expect(within(scheduledAheadSection).queryByText("Patch drywall")).not.toBeInTheDocument();
    expect(within(scheduledAheadSection).queryByText("Meet plumber")).not.toBeInTheDocument();
    expect(within(scheduledAheadSection).queryByText("Pick up trim")).not.toBeInTheDocument();

    // Can still be completed early (AC-1)
    const futureRow = within(scheduledAheadSection)
      .getByText("Paint hallway")
      .closest("[data-entity-id]") as HTMLElement;
    fireEvent.click(within(futureRow).getByRole("button", { name: "Done" }));
    expect(completeOrUnlock).toHaveBeenCalledWith("tk_future_1");

    // User can collapse and re-expand
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(within(scheduledAheadSection).queryByText("Paint hallway")).not.toBeInTheDocument();
  });

  it("AC-6: collapses Scheduled Ahead by default when > 3 future-scheduled tasks exist", () => {
    restoreViewport = mockViewport("desktop");
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      tasks: {
        tk_f1: makeBaseTask("tk_f1", "Future task 1", { scheduled_date: "2026-04-12" }),
        tk_f2: makeBaseTask("tk_f2", "Future task 2", { scheduled_date: "2026-04-13" }),
        tk_f3: makeBaseTask("tk_f3", "Future task 3", { scheduled_date: "2026-04-14" }),
        tk_f4: makeBaseTask("tk_f4", "Future task 4", { scheduled_date: "2026-04-15" }),
      },
    };
    const ctx = createMockAppContext({
      graph,
      today: "2026-04-10",
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <DoNowSegment onOpenQuickContact={vi.fn()} />
      </CasaOpsAppContext.Provider>,
    );

    // Should not show "Nothing waiting on your turn right now" when only Scheduled Ahead items exist
    expect(screen.queryByText("Nothing waiting on your turn right now")).not.toBeInTheDocument();

    const scheduledAheadSection = screen.getByRole("region", { name: /Scheduled Ahead/i });
    const toggleBtn = within(scheduledAheadSection).getByRole("button", {
      name: /Scheduled Ahead \(4\)/i,
    });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(within(scheduledAheadSection).queryByText("Future task 1")).not.toBeInTheDocument();

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    expect(within(scheduledAheadSection).getByText("Future task 1")).toBeInTheDocument();
  });

  it("AC-6: renders needs_schedule resolved-prereq cue, Set due date, 1-tap Mark done on due/Scheduled Ahead routines, and UpcomingRoutinesFooter", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      deliverables: {
        dl_install: {
          id: "dl_install",
          title: "Install Heat Pump",
          status: "done",
          priority: "P1",
          description: "",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
      tasks: {
        tk_needs: makeBaseTask("tk_needs", "Clean Heat Pump Coils", {
          scheduled_date: null,
          recurrence: {
            mode: "fixed_calendar",
            interval: 2,
            unit: "week",
            weekdays: ["sat"],
            anchor_date: "2026-04-04",
          },
        }),
        tk_due: makeBaseTask("tk_due", "Replace HVAC Filter", {
          scheduled_date: "2026-04-10",
          recurrence: { mode: "after_completion", interval: 3, unit: "month" },
        }),
        tk_soon: makeBaseTask("tk_soon", "Flush Water Heater", {
          scheduled_date: "2026-04-14",
          recurrence: { mode: "after_completion", interval: 6, unit: "month" },
        }),
        tk_far: makeBaseTask("tk_far", "Clean Rain Gutters", {
          scheduled_date: "2026-10-15",
          recurrence: {
            mode: "fixed_calendar",
            interval: 1,
            unit: "year",
            month: 10,
            day_of_month: 15,
            anchor_date: "2026-10-15",
          },
        }),
      },
      edges: {
        ...createEmptyGraph().edges,
        depends_on: [{ from_id: "tk_needs", to_id: "dl_install" }],
      },
    };
    const completeRecurringTask = vi.fn(async () => ({ ok: false as const, message: "noop" }));
    const updateTaskFields = vi.fn(async () => true);
    const navigateFocusRoutines = vi.fn();

    const ctx = createMockAppContext({
      graph,
      today: "2026-04-10",
      completeRecurringTask,
      updateTaskFields,
      navigateFocusRoutines,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <DoNowSegment onOpenQuickContact={vi.fn()} />
      </CasaOpsAppContext.Provider>,
    );

    // needs_schedule shows resolved-prereq subtitle & Set due date + Mark done (snaps fixed_calendar anchor_date)
    const needsRow = screen
      .getByText("Clean Heat Pump Coils")
      .closest('[data-testid="actionable-row"]') as HTMLElement;
    expect(within(needsRow).getByText("Ready — Install Heat Pump finished")).toBeInTheDocument();
    expect(within(needsRow).getByText("Needs due date")).toBeInTheDocument();
    fireEvent.click(within(needsRow).getByRole("button", { name: "Set due date" }));
    fireEvent.click(screen.getByRole("button", { name: /Start/i }));
    expect(updateTaskFields).toHaveBeenCalledWith("tk_needs", {
      scheduled_date: "2026-04-11",
      recurrence: {
        mode: "fixed_calendar",
        interval: 2,
        unit: "week",
        weekdays: ["sat"],
        anchor_date: "2026-04-11",
      },
    });

    // due routine wires Mark done to completeRecurringTask
    const dueRow = screen
      .getByText("Replace HVAC Filter")
      .closest('[data-testid="actionable-row"]') as HTMLElement;
    fireEvent.click(within(dueRow).getByRole("button", { name: "Mark done" }));
    expect(completeRecurringTask).toHaveBeenCalledWith("tk_due");

    // within-7d routine appears in Scheduled Ahead with Mark done
    const scheduledSection = screen.getByRole("region", { name: /Scheduled Ahead/i });
    expect(within(scheduledSection).getByText("Flush Water Heater")).toBeInTheDocument();
    fireEvent.click(within(scheduledSection).getByRole("button", { name: "Mark done" }));
    expect(completeRecurringTask).toHaveBeenCalledWith("tk_soon");

    // far-future routine stays out of Do Now and surfaces quiet footer link to Routines
    expect(screen.queryByText("Clean Rain Gutters")).not.toBeInTheDocument();
    const footerLink = screen.getByRole("button", {
      name: /1 future routine scheduled later — View in Routines/i,
    });
    fireEvent.click(footerLink);
    expect(navigateFocusRoutines).toHaveBeenCalledTimes(1);
  });
});

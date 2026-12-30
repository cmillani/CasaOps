import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addDependency,
  addInBundle,
  addInSpace,
  addTargets,
  type CasaOpsGraph,
  completeRecurringOccurrence,
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createFixture,
  createSpace,
  createTask,
  transitionStatus,
} from "../../domain";
import { DEFAULT_NOW } from "../../test/domainFixtures";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext } from "../state/context";
import { RoutinesView } from "./RoutinesView";

const DEFAULT_TODAY = "2026-04-10";
let testIdSeq = 0;
const ctxNow = { now: DEFAULT_NOW, nextId: () => `rt_tl_${++testIdSeq}` };

function expectOk<T>(
  res:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: { readonly message: string } },
): T {
  if (!res.ok) {
    throw new Error(`Expected ok result: ${res.error.message}`);
  }
  return res.value;
}

function buildPopulatedRoutinesGraph(): {
  readonly graph: CasaOpsGraph;
  readonly ids: {
    readonly spaceKitchen: string;
    readonly spaceYard: string;
    readonly fixtureFridge: string;
    readonly bundleSpring: string;
    readonly contactVendor: string;
    readonly blockerDeliv: string;
    readonly taskOverdue: string;
    readonly taskNeedsSchedule: string;
    readonly taskComingUp: string;
    readonly taskBlocked: string;
    readonly taskPaused: string;
    readonly taskRetired: string;
  };
} {
  let g = createEmptyGraph();
  const sKitchen = expectOk(createSpace(g, { id: "sp_kitchen", title: "Kitchen" }, ctxNow));
  g = sKitchen.graph;
  const sYard = expectOk(createSpace(g, { id: "sp_yard", title: "Backyard" }, ctxNow));
  g = sYard.graph;

  const fFridge = expectOk(
    createFixture(
      g,
      { id: "fx_fridge", title: "Kitchen Fridge", kind: "appliance", space_id: "sp_kitchen" },
      ctxNow,
    ),
  );
  g = fFridge.graph;

  const bSpring = expectOk(
    createBundle(g, { id: "bn_spring", title: "Spring Yard Service", kind: "work_window" }, ctxNow),
  );
  g = bSpring.graph;

  const cVendor = expectOk(createContact(g, { id: "ct_vendor", name: "Acme Yard Care" }, ctxNow));
  g = cVendor.graph;

  // Open blocker deliverable
  const dGutter = expectOk(
    createDeliverable(g, { id: "dl_gutter", title: "Install Rain Gutter" }, ctxNow),
  );
  g = dGutter.graph;

  // Completed prerequisite deliverable for needs_schedule routine
  const dFilterUnit = expectOk(
    createDeliverable(g, { id: "dl_hvac_install", title: "Install Heat Pump" }, ctxNow),
  );
  g = dFilterUnit.graph;
  g = expectOk(transitionStatus(g, "dl_hvac_install", "done", ctxNow, DEFAULT_TODAY)).graph;

  // 1. Overdue after_completion routine targeting Fridge with history
  const tOverdue = expectOk(
    createTask(
      g,
      {
        id: "t_overdue",
        title: "Replace Fridge Water Filter",
        priority: "P1",
        execution_type: "diy",
        scheduled_date: "2026-04-07",
        recurrence: { mode: "after_completion", interval: 6, unit: "month" },
      },
      ctxNow,
    ),
  );
  g = tOverdue.graph;
  g = expectOk(addTargets(g, "t_overdue", "fx_fridge")).graph;

  // 2. Dateless needs_schedule routine whose prerequisite finished
  const tNeeds = expectOk(
    createTask(
      g,
      {
        id: "t_needs",
        title: "Clean Heat Pump Coils",
        priority: "P2",
        execution_type: "diy",
        scheduled_date: null,
        recurrence: { mode: "after_completion", interval: 3, unit: "month" },
      },
      ctxNow,
    ),
  );
  g = tNeeds.graph;
  g = expectOk(addDependency(g, "t_needs", "dl_hvac_install")).graph;

  // 3. Coming Up fixed_calendar routine (external waiting with overdue check-in)
  const tComing = expectOk(
    createTask(
      g,
      {
        id: "t_coming",
        title: "Mow Lawn & Trim Hedges",
        priority: "P2",
        execution_type: "vendor",
        ball_in_court: "external",
        scheduled_date: "2026-04-14",
        follow_up_date: "2026-04-09",
        recurrence: {
          mode: "fixed_calendar",
          interval: 2,
          unit: "week",
          weekdays: ["tue"],
          anchor_date: "2026-04-14",
        },
      },
      ctxNow,
    ),
  );
  g = tComing.graph;
  g = expectOk(addInSpace(g, "t_coming", "sp_yard")).graph;
  g = expectOk(addInBundle(g, "t_coming", "bn_spring")).graph;

  // 4. Waiting on Renovation (blocked by dl_gutter)
  const tBlocked = expectOk(
    createTask(
      g,
      {
        id: "t_blocked",
        title: "Flush Downspouts",
        priority: "P2",
        execution_type: "diy",
        scheduled_date: null,
        recurrence: {
          mode: "fixed_calendar",
          interval: 1,
          unit: "year",
          month: 10,
          day_of_month: 15,
          anchor_date: "2026-10-15",
        },
      },
      ctxNow,
    ),
  );
  g = tBlocked.graph;
  g = expectOk(addDependency(g, "t_blocked", "dl_gutter")).graph;

  // 5. Paused routine with past preserved scheduled_date
  const tPaused = expectOk(
    createTask(
      g,
      {
        id: "t_paused",
        title: "Descale Espresso Machine",
        priority: "P3",
        execution_type: "diy",
        scheduled_date: "2026-03-20",
        recurrence: { mode: "after_completion", interval: 2, unit: "month" },
      },
      ctxNow,
    ),
  );
  g = tPaused.graph;
  g = expectOk(transitionStatus(g, "t_paused", "deferred", ctxNow, DEFAULT_TODAY)).graph;

  // 6. Retired routine with historical completion note (searchable!)
  const tRetired = expectOk(
    createTask(
      g,
      {
        id: "t_retired",
        title: "Oil Old Cedar Deck",
        priority: "P3",
        execution_type: "diy",
        scheduled_date: "2026-03-01",
        recurrence: { mode: "after_completion", interval: 1, unit: "year" },
      },
      ctxNow,
    ),
  );
  g = tRetired.graph;
  g = expectOk(
    completeRecurringOccurrence(
      g,
      "t_retired",
      { today: DEFAULT_TODAY, completed_on: "2026-03-01", note: "Used penetrating tung oil" },
      { now: DEFAULT_NOW, nextId: () => "tl_ret_1" },
    ),
  ).graph;
  g = expectOk(transitionStatus(g, "t_retired", "canceled", ctxNow, DEFAULT_TODAY)).graph;

  return {
    graph: g,
    ids: {
      spaceKitchen: "sp_kitchen",
      spaceYard: "sp_yard",
      fixtureFridge: "fx_fridge",
      bundleSpring: "bn_spring",
      contactVendor: "ct_vendor",
      blockerDeliv: "dl_gutter",
      taskOverdue: "t_overdue",
      taskNeedsSchedule: "t_needs",
      taskComingUp: "t_coming",
      taskBlocked: "t_blocked",
      taskPaused: "t_paused",
      taskRetired: "t_retired",
    },
  };
}

describe("RoutinesView (AC-7)", () => {
  let restoreViewport: (() => void) | null = null;

  afterEach(() => {
    cleanup();
    restoreViewport?.();
    restoreViewport = null;
  });

  it("renders calm onboarding empty state with + New Routine and 3 Quick-Start suggestion chips that open Quick Capture without mutating", () => {
    restoreViewport = mockViewport("desktop");
    const openCapture = vi.fn();
    const ctx = createMockAppContext({
      graph: createEmptyGraph(),
      isEmpty: false,
      today: DEFAULT_TODAY,
      openCapture,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <RoutinesView />
      </CasaOpsAppContext.Provider>,
    );

    expect(
      screen.getByText(
        "All repeating upkeep — items due within 7 days also appear in Do Now; all dates show on Calendar.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Keep your home running smoothly after renovation/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /\+ New Routine/i }));
    expect(openCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        initialEntityType: "task",
        sourceView: "focus_routines",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: /Replace HVAC Filter/i }));
    expect(openCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        initialTitle: "Replace HVAC Filter",
        initialExecutionType: "diy",
        initialPriority: "P2",
        initialRecurrence: { mode: "after_completion", interval: 3, unit: "month" },
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: /Clean Rain Gutters/i }));
    expect(openCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        initialTitle: "Clean Rain Gutters",
        initialExecutionType: "vendor",
        initialPriority: "P2",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: /Test Smoke Detectors/i }));
    expect(openCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        initialTitle: "Test Smoke Detectors",
        initialExecutionType: "diy",
        initialPriority: "P1",
      }),
    );
  });

  it("renders all 4 operational sections, Waiting · Check-in chips, resolved prerequisite cues, and wires inline actions", async () => {
    restoreViewport = mockViewport("desktop");
    const { graph, ids } = buildPopulatedRoutinesGraph();
    const completeRecurringTask = vi.fn(async () => ({ ok: false as const, message: "noop" }));
    const skipRecurringTask = vi.fn(async () => ({ ok: false as const, message: "noop" }));
    const updateTaskFields = vi.fn(async () => true);
    const requestDeferEntity = vi.fn(async () => true);
    const resumeOrReopenRoutine = vi.fn(async () => ({ ok: true as const, output: { graph } }));
    const inspectEntity = vi.fn();

    const ctx = createMockAppContext({
      graph,
      today: DEFAULT_TODAY,
      completeRecurringTask,
      skipRecurringTask,
      updateTaskFields,
      requestDeferEntity,
      resumeOrReopenRoutine,
      inspectEntity,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <RoutinesView />
      </CasaOpsAppContext.Provider>,
    );

    // Section 1: Due & Overdue
    const dueSection = screen.getByRole("region", { name: "Due & Overdue" });
    expect(within(dueSection).getByText("Replace Fridge Water Filter")).toBeInTheDocument();
    expect(within(dueSection).getByText("Overdue 3d")).toBeInTheDocument();
    expect(within(dueSection).getByText("Kitchen Fridge")).toBeInTheDocument();
    expect(within(dueSection).getByText("Clean Heat Pump Coils")).toBeInTheDocument();
    expect(within(dueSection).getByText("Needs due date")).toBeInTheDocument();
    expect(within(dueSection).getByText("Ready — Install Heat Pump finished")).toBeInTheDocument();

    // Set due date on dateless routine
    const needsRow = within(dueSection)
      .getByText("Clean Heat Pump Coils")
      .closest('[data-testid="routine-row"]') as HTMLElement;
    fireEvent.click(within(needsRow).getByRole("button", { name: "Set due date" }));
    fireEvent.click(screen.getByRole("button", { name: /Start/i }));
    await waitFor(() =>
      expect(updateTaskFields).toHaveBeenCalledWith(ids.taskNeedsSchedule, {
        scheduled_date: DEFAULT_TODAY,
      }),
    );

    // 1-tap Mark done on overdue routine
    const overdueRow = within(dueSection)
      .getByText("Replace Fridge Water Filter")
      .closest('[data-testid="routine-row"]') as HTMLElement;
    fireEvent.click(within(overdueRow).getByRole("button", { name: "Mark done" }));
    expect(completeRecurringTask).toHaveBeenCalledWith(ids.taskOverdue);

    // Reschedule popover -> Skip cycle
    fireEvent.click(within(overdueRow).getByRole("button", { name: "Reschedule" }));
    fireEvent.click(screen.getByRole("button", { name: /Skip cycle/i }));
    await waitFor(() => expect(skipRecurringTask).toHaveBeenCalledWith(ids.taskOverdue));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Reschedule" })).not.toBeInTheDocument(),
    );

    // Section 2: Coming Up (with exact short date on countdown pill + Waiting & Check-in chips)
    const comingSection = screen.getByRole("region", { name: "Coming Up" });
    expect(within(comingSection).getByText("Mow Lawn & Trim Hedges")).toBeInTheDocument();
    expect(within(comingSection).getByText(/In \d+ days? · /)).toBeInTheDocument();
    expect(within(comingSection).getByText("Waiting")).toBeInTheDocument();
    expect(within(comingSection).getByText(/Check-in/i)).toBeInTheDocument();

    // Section 3: Waiting on Renovation (blocker chip clickable, Skip cycle disabled, Mark done omitted)
    const waitingSection = screen.getByRole("region", { name: "Waiting on Renovation" });
    expect(
      within(waitingSection).getByText("Automatically held until their renovation work finishes."),
    ).toBeInTheDocument();
    expect(within(waitingSection).getByText("Flush Downspouts")).toBeInTheDocument();
    expect(
      within(waitingSection).queryByRole("button", { name: "Mark done" }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      within(waitingSection).getByRole("button", { name: /Waiting on Install Rain Gutter/i }),
    );
    expect(inspectEntity).toHaveBeenCalledWith(ids.blockerDeliv);

    fireEvent.click(within(waitingSection).getByRole("button", { name: "Reschedule" }));
    const rescheduleDialog = screen.getByRole("dialog", { name: "Reschedule" });
    const skipBtn = within(rescheduleDialog).getByRole("button", { name: /Skip cycle/i });
    expect(skipBtn).toBeDisabled();
    expect(
      within(rescheduleDialog).getByText("Waiting on Install Rain Gutter"),
    ).toBeInTheDocument();
    fireEvent.click(within(rescheduleDialog).getByRole("button", { name: "Pause routine" }));
    await waitFor(() => expect(requestDeferEntity).toHaveBeenCalledWith(ids.taskBlocked));

    // Section 4: Paused (1) collapsible -> Resume opens RoutineCatchUpPopover for overdue paused routine
    const pausedToggle = screen.getByRole("button", { name: /Paused \(1\)/i });
    expect(pausedToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(pausedToggle);
    expect(screen.getByText("Descale Espresso Machine")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(screen.getByRole("dialog", { name: "Resume routine" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Keep overdue/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Start next on/i }));
    expect(resumeOrReopenRoutine).toHaveBeenCalledWith(ids.taskPaused, DEFAULT_TODAY);
  });

  it("supports search across retired occurrence notes, Show retired toggle, filters, sort, and filtered empty clear", () => {
    restoreViewport = mockViewport("desktop");
    const { graph, ids } = buildPopulatedRoutinesGraph();
    const resumeOrReopenRoutine = vi.fn(async () => ({ ok: true as const, output: { graph } }));

    const ctx = createMockAppContext({
      graph,
      today: DEFAULT_TODAY,
      resumeOrReopenRoutine,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <RoutinesView />
      </CasaOpsAppContext.Provider>,
    );

    // Retired section hidden initially
    expect(screen.queryByText("Oil Old Cedar Deck")).not.toBeInTheDocument();

    // Searching retired note auto-reveals "Retired (matches search)"
    const searchInput = screen.getByRole("searchbox", { name: "Search routines" });
    fireEvent.change(searchInput, { target: { value: "tung oil" } });
    expect(screen.getByText(/Retired \(matches search\)/i)).toBeInTheDocument();
    expect(screen.getByText("Oil Old Cedar Deck")).toBeInTheDocument();

    // Reopen retired routine opens catch-up popover
    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
    expect(screen.getByRole("dialog", { name: "Reopen routine" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Start next on/i }));
    expect(resumeOrReopenRoutine).toHaveBeenCalledWith(ids.taskRetired, DEFAULT_TODAY);

    // Unmatched search shows filtered empty state with Clear filters
    fireEvent.change(searchInput, { target: { value: "nonexistent_term_xyz" } });
    expect(
      screen.getByText("No routines match your current search or filters"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("Replace Fridge Water Filter")).toBeInTheDocument();

    // Filter by Schedule type -> Fixed calendar
    fireEvent.change(screen.getByRole("combobox", { name: "Filter by schedule type" }), {
      target: { value: "fixed_calendar" },
    });
    expect(screen.queryByText("Replace Fridge Water Filter")).not.toBeInTheDocument();
    expect(screen.getByText("Mow Lawn & Trim Hedges")).toBeInTheDocument();
  });

  it("opens mobile filter sheet when viewport is mobile", () => {
    restoreViewport = mockViewport("mobile");
    const { graph } = buildPopulatedRoutinesGraph();
    const ctx = createMockAppContext({ graph, today: DEFAULT_TODAY });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <RoutinesView />
      </CasaOpsAppContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Filters/i }));
    const sheet = screen.getByRole("dialog", { name: "Filters & Sort" });
    expect(sheet).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog", { name: "Filters & Sort" })).not.toBeInTheDocument();
  });

  it("never renders Needs due date or Overdue pills on blocked routines (dateless or past-dated) and snaps fixed_calendar anchor_date only on initial schedule", async () => {
    restoreViewport = mockViewport("desktop");
    let g = createEmptyGraph();
    g = expectOk(createDeliverable(g, { id: "dl_open", title: "Finish Deck" }, ctxNow)).graph;
    g = expectOk(
      createDeliverable(g, { id: "dl_done", title: "Install Sprinklers" }, ctxNow),
    ).graph;
    g = expectOk(transitionStatus(g, "dl_done", "done", ctxNow, DEFAULT_TODAY)).graph;

    // Dateless blocked routine
    g = expectOk(
      createTask(
        g,
        {
          id: "t_blk_null",
          title: "Seal Deck Boards",
          scheduled_date: null,
          recurrence: { mode: "after_completion", interval: 1, unit: "year" },
        },
        ctxNow,
      ),
    ).graph;
    g = expectOk(addDependency(g, "t_blk_null", "dl_open")).graph;

    // Past-dated blocked routine
    g = expectOk(
      createTask(
        g,
        {
          id: "t_blk_past",
          title: "Inspect Deck Railings",
          scheduled_date: "2026-04-05",
          recurrence: { mode: "after_completion", interval: 6, unit: "month" },
        },
        ctxNow,
      ),
    ).graph;
    g = expectOk(addDependency(g, "t_blk_past", "dl_open")).graph;

    // Dateless unblocked fixed_calendar routine (needs_schedule)
    g = expectOk(
      createTask(
        g,
        {
          id: "t_fixed_init",
          title: "Test Lawn Irrigation",
          scheduled_date: null,
          recurrence: {
            mode: "fixed_calendar",
            interval: 2,
            unit: "week",
            weekdays: ["sat"],
            anchor_date: "2026-04-04",
          },
        },
        ctxNow,
      ),
    ).graph;
    g = expectOk(addDependency(g, "t_fixed_init", "dl_done")).graph;

    // Already-dated fixed_calendar routine (single-cycle reschedule must NOT touch anchor_date)
    g = expectOk(
      createTask(
        g,
        {
          id: "t_fixed_dated",
          title: "Run Pool Pump Backwash",
          scheduled_date: "2026-04-12",
          recurrence: {
            mode: "fixed_calendar",
            interval: 2,
            unit: "week",
            weekdays: ["sun"],
            anchor_date: "2026-04-12",
          },
        },
        ctxNow,
      ),
    ).graph;

    const updateTaskFields = vi.fn(async () => true);
    const ctx = createMockAppContext({ graph: g, today: DEFAULT_TODAY, updateTaskFields });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <RoutinesView />
      </CasaOpsAppContext.Provider>,
    );

    const waitingSection = screen.getByRole("region", { name: "Waiting on Renovation" });
    expect(within(waitingSection).queryByText("Needs due date")).not.toBeInTheDocument();
    expect(within(waitingSection).queryByText(/Overdue/i)).not.toBeInTheDocument();
    expect(within(waitingSection).getByText("Scheduled · Apr 5")).toBeInTheDocument();

    // Initial Set due date on dateless fixed_calendar routine snaps anchor_date
    const initRow = screen
      .getByText("Test Lawn Irrigation")
      .closest('[data-testid="routine-row"]') as HTMLElement;
    fireEvent.click(within(initRow).getByRole("button", { name: "Set due date" }));
    fireEvent.click(screen.getByRole("button", { name: /Start/i }));
    await waitFor(() =>
      expect(updateTaskFields).toHaveBeenCalledWith("t_fixed_init", {
        scheduled_date: "2026-04-11",
        recurrence: {
          mode: "fixed_calendar",
          interval: 2,
          unit: "week",
          weekdays: ["sat"],
          anchor_date: "2026-04-11",
        },
      }),
    );

    // Single-cycle Reschedule on already-dated fixed_calendar routine touches scheduled_date only
    const datedRow = screen
      .getByText("Run Pool Pump Backwash")
      .closest('[data-testid="routine-row"]') as HTMLElement;
    fireEvent.click(within(datedRow).getByRole("button", { name: "Reschedule" }));
    fireEvent.click(screen.getByRole("button", { name: /Tomorrow/i }));
    await waitFor(() =>
      expect(updateTaskFields).toHaveBeenCalledWith("t_fixed_dated", {
        scheduled_date: "2026-04-11",
      }),
    );
  });
});

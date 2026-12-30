import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CasaOpsGraph, Gate, Task } from "../../domain";
import { createEmptyGraph, deriveGraphState } from "../../domain";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { CalendarView, type CalendarViewProps } from "./CalendarView";

function makeTask(id: string, title: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title,
    description: "",
    status: "todo",
    execution_type: "diy",
    priority: "P2",
    ball_in_court: "me",
    parent_id: null,
    scheduled_date: null,
    follow_up_date: null,
    recurrence: null,
    created_at: "2026-05-01T00:00:00Z",
    updated_at: "2026-05-01T00:00:00Z",
    ...overrides,
  };
}

function makeGate(id: string, title: string, overrides: Partial<Gate> = {}): Gate {
  return {
    id,
    title,
    description: "",
    status: "locked",
    ball_in_court: "external",
    priority: "P1",
    parent_id: null,
    unlock_date: null,
    follow_up_date: null,
    created_at: "2026-05-01T00:00:00Z",
    updated_at: "2026-05-01T00:00:00Z",
    ...overrides,
  };
}

function deriveOrThrow(graph: CasaOpsGraph, today: string) {
  const result = deriveGraphState(graph, today);
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.value;
}

function mockViewport(isDesktop: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("768px") ? isDesktop : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function renderCalendarView(
  graph: CasaOpsGraph,
  {
    today = "2026-05-12",
    windowStart = "2026-05-12",
    isDesktop = true,
    propsOverrides = {},
  }: {
    today?: string;
    windowStart?: string;
    isDesktop?: boolean;
    propsOverrides?: Partial<CalendarViewProps>;
  } = {},
) {
  mockViewport(isDesktop);
  const derived = deriveOrThrow(graph, today);
  const inspectEntity = vi.fn();
  const navigateToGraph = vi.fn();
  const completeOrUnlock = vi.fn().mockResolvedValue(true);
  const completeRecurringTask = vi.fn().mockResolvedValue({ ok: true, output: {} });
  const skipRecurringTask = vi.fn().mockResolvedValue({ ok: true, output: {} });
  const requestDeferEntity = vi.fn().mockResolvedValue(true);

  const ctx = {
    graph,
    derived,
    today,
    inspectEntity,
    navigateToGraph,
    completeOrUnlock,
    completeRecurringTask,
    skipRecurringTask,
    requestDeferEntity,
  } as unknown as CasaOpsAppContextValue;

  const props: CalendarViewProps = {
    windowStart,
    onChangeWindowStart: vi.fn(),
    onOpenReminders: vi.fn(),
    onOpenCaptureForDate: vi.fn(),
    onReturnToQueues: vi.fn(),
    onRescheduleCard: vi.fn().mockResolvedValue(true),
    onScheduleExistingTask: vi.fn().mockResolvedValue(true),
    onClearCheckIn: vi.fn().mockResolvedValue(true),
    ...propsOverrides,
  };

  const view = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <CalendarView {...props} />
    </CasaOpsAppContext.Provider>,
  );

  return {
    ...view,
    props,
    inspectEntity,
    navigateToGraph,
    completeOrUnlock,
    completeRecurringTask,
    skipRecurringTask,
    requestDeferEntity,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CalendarView", () => {
  it("renders empty household onboarding with Schedule Existing Task when undated tasks exist", async () => {
    const base = createEmptyGraph();
    const graph: CasaOpsGraph = {
      ...base,
      tasks: {
        t1: makeTask("t1", "Order cabinet pulls"),
      },
    };
    const { props } = renderCalendarView(graph);

    expect(
      screen.getByText(
        /Planned task dates, follow-up check-ins, and Gate \(external hold\) unlock dates appear here/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Previous 7 days" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Schedule Existing Task" }));
    fireEvent.click(screen.getByRole("button", { name: /Order cabinet pulls/ }));
    fireEvent.click(screen.getByRole("button", { name: "Today (May 12)" }));

    await waitFor(() => {
      expect(props.onScheduleExistingTask).toHaveBeenCalledWith("t1", "2026-05-12");
    });

    fireEvent.click(screen.getByRole("button", { name: "+ Schedule New Task" }));
    expect(props.onOpenCaptureForDate).toHaveBeenCalledWith("2026-05-12");
  });

  it("renders empty household onboarding with Return to Queues when zero undated tasks exist", () => {
    const graph = createEmptyGraph();
    const { props } = renderCalendarView(graph);

    expect(
      screen.queryByRole("button", { name: "Schedule Existing Task" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Return to Queues" }));
    expect(props.onReturnToQueues).toHaveBeenCalledTimes(1);
  });

  it("renders 7-day strip, toolbar navigation, date-jump picker, conditional Today button, and + capture per column", () => {
    const base = createEmptyGraph();
    const graph: CasaOpsGraph = {
      ...base,
      tasks: {
        t1: makeTask("t1", "Install kitchen faucet", { scheduled_date: "2026-05-12" }),
        t2: makeTask("t2", "Sand stair rail", { scheduled_date: "2026-05-14" }),
        t3: makeTask("t3", "Inspect roof flashing", { scheduled_date: "2026-05-24" }),
      },
    };
    const { props } = renderCalendarView(graph, { windowStart: "2026-05-12" });

    expect(screen.getByRole("button", { name: /May 12 – May 18/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Today" })).not.toBeInTheDocument();
    expect(screen.getByText("Install kitchen faucet")).toBeInTheDocument();
    expect(screen.getByText("Sand stair rail")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next 7 days" }));
    expect(props.onChangeWindowStart).toHaveBeenCalledWith("2026-05-19");

    fireEvent.click(screen.getByRole("button", { name: "Previous 7 days" }));
    expect(props.onChangeWindowStart).toHaveBeenCalledWith("2026-05-05");

    // Date jump popover
    fireEvent.click(screen.getByRole("button", { name: /May 12 – May 18/ }));
    fireEvent.change(screen.getByLabelText("Jump to start date"), {
      target: { value: "2026-05-20" },
    });
    expect(props.onChangeWindowStart).toHaveBeenCalledWith("2026-05-20");

    // Column + capture button
    fireEvent.click(screen.getByRole("button", { name: "Schedule task for May 14" }));
    expect(props.onOpenCaptureForDate).toHaveBeenCalledWith("2026-05-14");

    // Further Ahead footer
    expect(
      screen.getByText(/1 more dated item after May 18 — Next: May 24 \(Inspect roof flashing\)/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Jump to May 24" }));
    expect(props.onChangeWindowStart).toHaveBeenCalledWith("2026-05-24");

    // Reminders bell
    fireEvent.click(screen.getByRole("button", { name: "Reminder settings" }));
    expect(props.onOpenReminders).toHaveBeenCalledTimes(1);
  });

  it("collapses Overdue strip to 1-line bar on mobile and expands when clicked or via past-day link", () => {
    const base = createEmptyGraph();
    const graph: CasaOpsGraph = {
      ...base,
      tasks: {
        tOver1: makeTask("tOver1", "Confirm utility trench", { scheduled_date: "2026-05-10" }),
        tOver2: makeTask("tOver2", "Submit HOA form", { scheduled_date: "2026-05-10" }),
        tToday: makeTask("tToday", "Meet tile installer", { scheduled_date: "2026-05-12" }),
      },
    };

    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    renderCalendarView(graph, {
      today: "2026-05-12",
      windowStart: "2026-05-08",
      isDesktop: false,
    });

    // Today button shown because windowStart !== today
    expect(screen.getByRole("button", { name: "Today" })).toBeInTheDocument();

    // Collapsed 1-line overdue bar on mobile
    expect(screen.getByRole("button", { name: /2 overdue · Show/ })).toBeInTheDocument();
    expect(screen.queryByText("Confirm utility trench")).not.toBeInTheDocument();

    // Clicking past day column's indicator expands Overdue and scrolls into view
    fireEvent.click(screen.getByRole("button", { name: "2 overdue — see Overdue above" }));
    expect(screen.getByText("Confirm utility trench")).toBeInTheDocument();
    expect(screen.getByText("Submit HOA form")).toBeInTheDocument();
    expect(scrollIntoViewMock).toHaveBeenCalled();
  });

  it("caps desktop Overdue strip at 3 cards with Show all N toggle", () => {
    const base = createEmptyGraph();
    const graph: CasaOpsGraph = {
      ...base,
      tasks: {
        t1: makeTask("t1", "Overdue Alpha", { scheduled_date: "2026-05-08", priority: "P0" }),
        t2: makeTask("t2", "Overdue Beta", { scheduled_date: "2026-05-09", priority: "P1" }),
        t3: makeTask("t3", "Overdue Gamma", { scheduled_date: "2026-05-10", priority: "P2" }),
        t4: makeTask("t4", "Overdue Delta", { scheduled_date: "2026-05-11", priority: "P3" }),
      },
    };

    renderCalendarView(graph, { isDesktop: true });

    expect(screen.getByText("Overdue Alpha")).toBeInTheDocument();
    expect(screen.getByText("Overdue Beta")).toBeInTheDocument();
    expect(screen.getByText("Overdue Gamma")).toBeInTheDocument();
    expect(screen.queryByText("Overdue Delta")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show all 4" }));
    expect(screen.getByText("Overdue Delta")).toBeInTheDocument();
  });

  it("renders merged Empty Current Week card with Show completed on blank past week and Further Ahead preview rows", () => {
    const base = createEmptyGraph();
    const graph: CasaOpsGraph = {
      ...base,
      tasks: {
        tDone: makeTask("tDone", "Finished roof patch", {
          status: "done",
          scheduled_date: "2026-05-05",
        }),
        tFuture: makeTask("tFuture", "Annual HVAC check", {
          scheduled_date: "2026-05-28",
        }),
      },
    };

    const { props } = renderCalendarView(graph, {
      today: "2026-05-12",
      windowStart: "2026-05-01",
    });

    expect(screen.getByText("Nothing dated May 1 – May 7")).toBeInTheDocument();
    expect(screen.getByText(/Annual HVAC check/)).toBeInTheDocument();
    // Separate Further Ahead footer hidden when merged empty-week card is shown
    expect(screen.queryByText(/more dated item/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Jump to May 28" }));
    expect(props.onChangeWindowStart).toHaveBeenCalledWith("2026-05-28");

    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    expect(props.onChangeWindowStart).toHaveBeenCalledWith("2026-05-12");

    // 1-tap Show completed reveals finished work from that past week
    fireEvent.click(screen.getByRole("button", { name: "Show completed" }));
    expect(screen.getByText("Finished roof patch")).toBeInTheDocument();
  });

  it("filters by kind, Conflicts (N), and Filter dropdown (Space/Contact/Bundle/Priority/Show completed)", () => {
    const base = createEmptyGraph();
    const graph: CasaOpsGraph = {
      ...base,
      spaces: {
        s1: {
          id: "s1",
          title: "Kitchen",
          parent_id: null,
          description: "",
          created_at: "2026-05-01T00:00:00Z",
          updated_at: "2026-05-01T00:00:00Z",
        },
        s2: {
          id: "s2",
          title: "Garage",
          parent_id: null,
          description: "",
          created_at: "2026-05-01T00:00:00Z",
          updated_at: "2026-05-01T00:00:00Z",
        },
      },
      contacts: {
        c1: {
          id: "c1",
          name: "Northwind Electric",
          role_or_trade: "Electrician",
          phone: "",
          email: "",
          notes: "",
          created_at: "2026-05-01T00:00:00Z",
          updated_at: "2026-05-01T00:00:00Z",
        },
      },
      bundles: {
        b1: {
          id: "b1",
          title: "Electrical Window",
          description: "",
          kind: "work_window",
          notes: "",
          created_at: "2026-05-01T00:00:00Z",
          updated_at: "2026-05-01T00:00:00Z",
        },
      },
      gates: {
        g1: makeGate("g1", "Electrical permit", { unlock_date: "2026-05-16" }),
      },
      tasks: {
        t1: makeTask("t1", "Wire island outlets", { scheduled_date: "2026-05-13", priority: "P0" }),
        t2: makeTask("t2", "Organize tool wall", { follow_up_date: "2026-05-14", priority: "P3" }),
      },
      edges: {
        ...base.edges,
        depends_on: [{ from_id: "t1", to_id: "g1" }],
        in_space: [
          { entity_id: "t1", space_id: "s1" },
          { entity_id: "t2", space_id: "s2" },
        ],
        has_contact: [{ entity_id: "t1", contact_id: "c1", role: null }],
        in_bundle: [{ entity_id: "t1", bundle_id: "b1" }],
      },
    };

    renderCalendarView(graph, { isDesktop: true });

    // Conflicts (1) pill appears because t1 is scheduled before g1 unlocks
    const conflictsPill = screen.getByRole("button", { name: "Conflicts (1)" });
    fireEvent.click(conflictsPill);
    expect(screen.getByText("Wire island outlets")).toBeInTheDocument();
    expect(screen.queryByText("Organize tool wall")).not.toBeInTheDocument();

    // Un-toggle conflicts
    fireEvent.click(conflictsPill);
    expect(screen.getByText("Organize tool wall")).toBeInTheDocument();

    // Kind pill: Check-ins
    fireEvent.click(screen.getByRole("button", { name: "Check-ins" }));
    expect(screen.getByText("Organize tool wall")).toBeInTheDocument();
    expect(screen.queryByText("Wire island outlets")).not.toBeInTheDocument();

    // Reset to All and test Filter dropdown Space / Contact / Bundle / Priority filters
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.click(screen.getByRole("button", { name: /Filter/ }));
    fireEvent.change(screen.getByLabelText("Space"), { target: { value: "s1" } });
    expect(screen.getByText("Wire island outlets")).toBeInTheDocument();
    expect(screen.queryByText("Organize tool wall")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Contact"), { target: { value: "c1" } });
    fireEvent.change(screen.getByLabelText("Bundle"), { target: { value: "b1" } });
    fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "P0" } });
    expect(screen.getByText("Wire island outlets")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("Organize tool wall")).toBeInTheDocument();
  });

  it("renders mobile 7-day jump ribbon and mobile Filter bottom sheet with kind pills", () => {
    const base = createEmptyGraph();
    const graph: CasaOpsGraph = {
      ...base,
      tasks: {
        t1: makeTask("t1", "Install kitchen faucet", { scheduled_date: "2026-05-12" }),
        t2: makeTask("t2", "Call tile vendor", { follow_up_date: "2026-05-14" }),
      },
    };

    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    renderCalendarView(graph, { isDesktop: false });

    const ribbon = screen.getByRole("navigation", { name: "7-day jump ribbon" });
    fireEvent.click(within(ribbon).getByRole("button", { name: /Thu, May 14/ }));
    expect(scrollIntoViewMock).toHaveBeenCalled();

    // Open mobile Filter bottom sheet
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    const sheet = screen.getByRole("dialog", { name: "Calendar filters" });
    fireEvent.click(within(sheet).getByRole("button", { name: "Check-ins" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Done" }));

    expect(screen.queryByRole("dialog", { name: "Calendar filters" })).not.toBeInTheDocument();
    expect(screen.getByText("Call tile vendor")).toBeInTheDocument();
    expect(screen.queryByText("Install kitchen faucet")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Filter (1 active)" })).toBeInTheDocument();
  });

  it("highlights related upstream, downstream, and same-entity cards on pin/hover and wires inline Reschedule", async () => {
    const base = createEmptyGraph();
    const graph: CasaOpsGraph = {
      ...base,
      gates: {
        g1: makeGate("g1", "Permit signoff", { unlock_date: "2026-05-13" }),
      },
      tasks: {
        t1: makeTask("t1", "Install flooring", {
          follow_up_date: "2026-05-12",
          scheduled_date: "2026-05-14",
        }),
        tUnrelated: makeTask("tUnrelated", "Trim hedges", { scheduled_date: "2026-05-15" }),
      },
      edges: {
        ...base.edges,
        depends_on: [{ from_id: "t1", to_id: "g1" }],
      },
    };

    const { props } = renderCalendarView(graph, { isDesktop: true });

    // Pin t1's May 14 Scheduled card
    const cards = screen.getAllByRole("article");
    const scheduledFlooringCard = cards.find(
      (el) => el.getAttribute("data-card-id") === "t1:2026-05-14",
    );
    expect(scheduledFlooringCard).toBeDefined();
    if (scheduledFlooringCard) {
      fireEvent.click(
        within(scheduledFlooringCard).getByRole("button", {
          name: "Highlight related items for Install flooring",
        }),
      );
    }

    expect(screen.getByText("Blocks this")).toBeInTheDocument();
    expect(screen.getByText("Same item")).toBeInTheDocument();

    // Open inline Reschedule on g1 and submit Tomorrow
    const gateCard = cards.find((el) => el.getAttribute("data-card-id") === "g1:2026-05-13");
    expect(gateCard).toBeDefined();
    if (gateCard) {
      fireEvent.click(within(gateCard).getByTestId("calendar-reschedule-btn"));
    }
    fireEvent.click(screen.getByRole("button", { name: "Tomorrow (May 13) (Current)" }));

    await waitFor(() => {
      expect(props.onRescheduleCard).toHaveBeenCalledWith(
        expect.objectContaining({
          target: "primary",
          nextDate: "2026-05-13",
        }),
      );
    });

    // Pinning an unrelated card with zero visible relations renders a calm 1-line cue
    const unrelatedCard = cards.find(
      (el) => el.getAttribute("data-card-id") === "tUnrelated:2026-05-15",
    );
    expect(unrelatedCard).toBeDefined();
    if (unrelatedCard) {
      fireEvent.click(
        within(unrelatedCard).getByRole("button", {
          name: "Highlight related items for Trim hedges",
        }),
      );
    }
    expect(
      screen.getByText("No related items in this 7-day window — open Graph for full chain"),
    ).toBeInTheDocument();
  });

  it("counts only active cards in day column headers when Show completed is enabled", () => {
    const base = createEmptyGraph();
    const graph: CasaOpsGraph = {
      ...base,
      tasks: {
        tActive: makeTask("tActive", "Install trim", { scheduled_date: "2026-05-12" }),
        tDoneSameDay: makeTask("tDoneSameDay", "Prime trim", {
          status: "done",
          scheduled_date: "2026-05-12",
        }),
        tDoneOnlyDay: makeTask("tDoneOnlyDay", "Order primer", {
          status: "done",
          scheduled_date: "2026-05-13",
        }),
      },
    };

    renderCalendarView(graph, { isDesktop: true });

    fireEvent.click(screen.getByRole("button", { name: /Filter/ }));
    fireEvent.click(screen.getByLabelText("Show completed"));

    const may12Col = screen.getByRole("region", { name: "Tue · May 12" });
    expect(within(may12Col).getByText("Install trim")).toBeInTheDocument();
    expect(within(may12Col).getByText("Prime trim")).toBeInTheDocument();
    expect(within(may12Col).getByText("1")).toBeInTheDocument();
    expect(within(may12Col).queryByText("2")).not.toBeInTheDocument();

    const may13Col = screen.getByRole("region", { name: "Wed · May 13" });
    expect(within(may13Col).getByText("Order primer")).toBeInTheDocument();
    expect(within(may13Col).queryByText("1")).not.toBeInTheDocument();
  });

  it("ignores invalid Gregorian dates in date-jump picker and dismisses mobile Filter sheet on Escape", () => {
    const base = createEmptyGraph();
    const graph: CasaOpsGraph = {
      ...base,
      tasks: {
        t1: makeTask("t1", "Install faucet", { scheduled_date: "2026-05-12" }),
      },
    };

    const { props } = renderCalendarView(graph, { isDesktop: false });

    fireEvent.click(screen.getByRole("button", { name: /May 12 – May 18/ }));
    fireEvent.change(screen.getByLabelText("Jump to start date"), {
      target: { value: "2026-02-30" },
    });
    expect(props.onChangeWindowStart).not.toHaveBeenCalled();

    const filterTrigger = screen.getByRole("button", { name: "Filter" });
    fireEvent.click(filterTrigger);
    expect(screen.getByRole("dialog", { name: "Calendar filters" })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Calendar filters" })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(filterTrigger);
  });

  it("wires recurring Mark done (viewDateOnToast: true), Skip cycle, Pause routine, coalesced popover, and Show completed Routine done cards (AC-7)", async () => {
    const base = createEmptyGraph();
    const graph: CasaOpsGraph = {
      ...base,
      tasks: {
        tSched: makeTask("tSched", "Flush tankless water heater", {
          scheduled_date: "2026-05-12",
          recurrence: { mode: "after_completion", interval: 6, unit: "month" },
        }),
        tCoalesced: makeTask("tCoalesced", "Service lawn mower", {
          scheduled_date: "2026-05-13",
          follow_up_date: "2026-05-13",
          ball_in_court: "external",
          recurrence: { mode: "after_completion", interval: 1, unit: "month" },
        }),
      },
      timeline: [
        {
          id: "tl_done_occ",
          entity_id: "tSched",
          kind: "system",
          created_at: "2026-05-14T10:00:00Z",
          event: {
            type: "occurrence_completed",
            completed_on: "2026-05-14",
            previous_scheduled_date: "2026-05-14",
            next_scheduled_date: "2026-11-14",
            note: "Descaled heat exchanger",
          },
        },
      ],
    };

    const { completeRecurringTask, skipRecurringTask, requestDeferEntity, props } =
      renderCalendarView(graph, {
        today: "2026-05-12",
        windowStart: "2026-05-12",
        isDesktop: true,
      });

    // Scheduled-only recurring card: Mark done calls completeRecurringTask with viewDateOnToast: true
    fireEvent.click(screen.getByRole("button", { name: "Mark Flush tankless water heater done" }));
    await waitFor(() => {
      expect(completeRecurringTask).toHaveBeenCalledWith("tSched", { viewDateOnToast: true });
    });

    // Open Reschedule on scheduled recurring card -> Skip cycle & Pause routine wired cleanly
    fireEvent.click(screen.getByRole("button", { name: "Reschedule Flush tankless water heater" }));
    fireEvent.click(screen.getByRole("button", { name: /Skip cycle \(→ Nov 12\)/i }));
    await waitFor(() => {
      expect(skipRecurringTask).toHaveBeenCalledWith("tSched");
    });

    fireEvent.click(screen.getByRole("button", { name: "Reschedule Flush tankless water heater" }));
    fireEvent.click(screen.getByRole("button", { name: "Pause routine" }));
    await waitFor(() => {
      expect(requestDeferEntity).toHaveBeenCalledWith("tSched");
    });

    // Coalesced recurring card: Actions opens 2-option popover
    completeRecurringTask.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Actions for Service lawn mower" }));
    fireEvent.click(screen.getByRole("button", { name: /Mark done → Jun 12/i }));
    await waitFor(() => {
      expect(completeRecurringTask).toHaveBeenCalledWith("tCoalesced", { viewDateOnToast: true });
    });

    fireEvent.click(screen.getByRole("button", { name: "Actions for Service lawn mower" }));
    fireEvent.click(screen.getByRole("button", { name: /Clear check-in only/i }));
    await waitFor(() => {
      expect(props.onClearCheckIn).toHaveBeenCalled();
    });

    // Show completed reveals muted Routine done historical occurrence card on May 14
    fireEvent.click(screen.getByRole("button", { name: /Filter/i }));
    fireEvent.click(screen.getByLabelText("Show completed"));
    const may14Col = screen.getByRole("region", { name: "Thu · May 14" });
    expect(within(may14Col).getByText("Routine done")).toBeInTheDocument();
    expect(within(may14Col).getByText("Flush tankless water heater")).toBeInTheDocument();
  });
});

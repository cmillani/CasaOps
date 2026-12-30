import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CalendarCard } from "../../domain/calendar";
import { CalendarDayCard, type CalendarDayCardProps } from "./CalendarDayCard";

function makeCard(overrides: Partial<CalendarCard> = {}): CalendarCard {
  return {
    card_id: "task-1:2026-05-14",
    entity_id: "task-1",
    entity_type: "task",
    date: "2026-05-14",
    primary_kind: "scheduled",
    kinds: ["scheduled"],
    title: "Install hallway sconce",
    effective_priority: "P1",
    is_priority_inherited: false,
    blast_radius_total: 3,
    ball_in_court: "me",
    execution_type: "diy",
    is_completed: false,
    is_blocked: false,
    is_ready_to_unlock: false,
    open_child_count: 0,
    locked_sub_gate_count: 0,
    is_delegated_gate: false,
    conflict: null,
    blocked_context: null,
    is_overdue: false,
    is_today: false,
    is_recurring: false,
    schedule_summary: null,
    is_recurring_occurrence: false,
    ...overrides,
  };
}

function renderCard(overrides: Partial<CalendarDayCardProps> = {}) {
  const props: CalendarDayCardProps = {
    card: makeCard(),
    today: "2026-05-12",
    spaceLabel: "Hallway",
    contactLabel: null,
    highlight: null,
    isPinned: false,
    isRescheduleOpen: false,
    onInspect: vi.fn(),
    onInspectBlocker: vi.fn(),
    onHoverStart: vi.fn(),
    onHoverEnd: vi.fn(),
    onTogglePin: vi.fn(),
    onToggleReschedule: vi.fn(),
    onCloseReschedule: vi.fn(),
    onRescheduleSubmit: vi.fn().mockResolvedValue(true),
    onCompleteOrUnlock: vi.fn().mockResolvedValue(true),
    onClearCheckIn: vi.fn().mockResolvedValue(true),
    onViewInGraph: vi.fn(),
    ...overrides,
  };
  return { ...render(<CalendarDayCard {...props} />), props };
}

describe("CalendarDayCard", () => {
  it("renders kind pill, priority, blast radius, space and contact context, and safe Done action for unblocked leaf task", () => {
    const { props } = renderCard({ contactLabel: "Northside Electrical" });

    expect(screen.getByText("Scheduled")).toBeInTheDocument();
    expect(screen.getByText("P1")).toBeInTheDocument();
    expect(screen.getByText("Unlocks 3")).toBeInTheDocument();
    expect(screen.getByText("Install hallway sconce")).toBeInTheDocument();
    expect(screen.getByText("Hallway")).toBeInTheDocument();
    expect(screen.getByText("Northside Electrical")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Install hallway sconce" }));
    expect(props.onInspect).toHaveBeenCalledWith("task-1");

    const doneBtn = screen.getByRole("button", { name: "Mark Install hallway sconce done" });
    fireEvent.click(doneBtn);
    expect(props.onCompleteOrUnlock).toHaveBeenCalledWith(props.card);

    const graphBtn = screen.getByRole("button", { name: "View Install hallway sconce in Graph" });
    fireEvent.click(graphBtn);
    expect(props.onViewInGraph).toHaveBeenCalledWith("task-1");
  });

  it("omits Done action for parent tasks with open subtasks and shows subtask count pill", () => {
    renderCard({
      card: makeCard({ open_child_count: 2 }),
    });

    expect(screen.getByText("2 subtasks open")).toBeInTheDocument();
    expect(screen.getByTestId("calendar-reschedule-btn")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Mark .* done/ })).not.toBeInTheDocument();
  });

  it("renders gate conflict pill with blocker name, date, +K more, and omits Done on blocked tasks", () => {
    const { props } = renderCard({
      card: makeCard({
        is_blocked: true,
        conflict: {
          kind: "scheduled_before_gate_unlock",
          blocker_id: "gate-9",
          blocker_type: "gate",
          blocker_title: "Electrical rough-in signoff",
          blocker_date: "2026-05-18",
          recommended_clear_date: "2026-05-18",
          additional_dated_conflict_count: 1,
          additional_blocker_count: 2,
        },
      }),
    });

    const conflictBtn = screen.getByRole("button", {
      name: /Blocked by Electrical rough-in signoff \(unlocks May 18\) · \+2 more/,
    });
    fireEvent.click(conflictBtn);
    expect(props.onInspectBlocker).toHaveBeenCalledWith("gate-9");
    expect(props.onInspect).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Mark .* done/ })).not.toBeInTheDocument();
  });

  it("renders task conflict pill wording and calm blocked context pill when conflict is null", () => {
    const { rerender, props } = renderCard({
      card: makeCard({
        is_blocked: true,
        conflict: {
          kind: "scheduled_before_task",
          blocker_id: "task-pre",
          blocker_type: "task",
          blocker_title: "Prime drywall",
          blocker_date: "2026-05-16",
          recommended_clear_date: "2026-05-17",
          additional_dated_conflict_count: 0,
          additional_blocker_count: 0,
        },
      }),
    });

    expect(
      screen.getByRole("button", { name: /Blocked by Prime drywall \(scheduled May 16\)/ }),
    ).toBeInTheDocument();

    rerender(
      <CalendarDayCard
        {...props}
        card={makeCard({
          is_blocked: true,
          conflict: null,
          blocked_context: {
            blocker_id: "gate-wait",
            blocker_type: "gate",
            blocker_title: "Tile shipment",
            blocker_root_kind: "gate",
            additional_blocker_count: 1,
          },
        })}
      />,
    );

    const waitingBtn = screen.getByRole("button", {
      name: /Waiting on Tile shipment · \+1 more/,
    });
    fireEvent.click(waitingBtn);
    expect(props.onInspectBlocker).toHaveBeenCalledWith("gate-wait");
  });

  it("shows Clear check-in (never Done or Unlock) and surfaces Contact alongside Space for Check-in-only cards", () => {
    const { props } = renderCard({
      card: makeCard({
        primary_kind: "follow_up",
        kinds: ["follow_up"],
      }),
      spaceLabel: "Kitchen",
      contactLabel: "Acme Electric",
    });

    expect(screen.getByText("Check-in")).toBeInTheDocument();
    expect(screen.getByText("Acme Electric")).toBeInTheDocument();
    expect(screen.getByText("Kitchen")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Mark .* done/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Unlock/ })).not.toBeInTheDocument();

    const clearBtn = screen.getByRole("button", {
      name: "Clear check-in for Install hallway sconce",
    });
    expect(clearBtn).toHaveAttribute("title", "Clears this check-in date only — item stays open");
    fireEvent.click(clearBtn);
    expect(props.onClearCheckIn).toHaveBeenCalledWith(props.card);
  });

  it("shows Unlock Gate only when Gate is ready to unlock, and hides when sub-gates are locked", () => {
    const readyGate = makeCard({
      card_id: "gate-1:2026-05-14",
      entity_id: "gate-1",
      entity_type: "gate",
      primary_kind: "gate_unlock",
      kinds: ["gate_unlock", "follow_up"],
      title: "Cabinet delivery",
      is_ready_to_unlock: true,
    });
    const { rerender, props } = renderCard({ card: readyGate });

    expect(screen.getByText("Gate Unlocks · Check-in")).toBeInTheDocument();
    expect(screen.getByText("Ready to unlock")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Unlock Cabinet delivery" }));
    expect(props.onCompleteOrUnlock).toHaveBeenCalledWith(readyGate);

    rerender(
      <CalendarDayCard
        {...props}
        card={makeCard({
          ...readyGate,
          is_ready_to_unlock: false,
          locked_sub_gate_count: 1,
        })}
      />,
    );
    expect(screen.getByText("1 sub-gate locked")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Unlock Cabinet delivery" }),
    ).not.toBeInTheDocument();
  });

  it("renders muted Done/Unlocked badge and zero action buttons on completed cards", () => {
    const { rerender, props } = renderCard({
      card: makeCard({ is_completed: true }),
    });

    expect(screen.getByText("Done")).toBeInTheDocument();
    expect(screen.queryByTestId("calendar-reschedule-btn")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Mark .* done/ })).not.toBeInTheDocument();

    rerender(
      <CalendarDayCard
        {...props}
        card={makeCard({
          entity_type: "gate",
          primary_kind: "gate_unlock",
          kinds: ["gate_unlock"],
          is_completed: true,
        })}
      />,
    );
    expect(screen.getByText("Unlocked")).toBeInTheDocument();
  });

  it("supports hover & click-pinned related-card highlight states and badges", () => {
    const { rerender, props } = renderCard({ highlight: "upstream" });

    expect(screen.getByText("Blocks this")).toBeInTheDocument();

    const article = screen.getByRole("article");
    fireEvent.mouseEnter(article);
    expect(props.onHoverStart).toHaveBeenCalledWith(props.card);
    fireEvent.mouseLeave(article);
    expect(props.onHoverEnd).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("button", { name: "Highlight related items for Install hallway sconce" }),
    );
    expect(props.onTogglePin).toHaveBeenCalledWith(props.card);

    rerender(<CalendarDayCard {...props} highlight="downstream" />);
    expect(screen.getByText("Waits on this")).toBeInTheDocument();

    rerender(<CalendarDayCard {...props} highlight="same" />);
    expect(screen.getByText("Same item")).toBeInTheDocument();
  });

  it("enforces recurring card safety across check-in-only, scheduled-only, coalesced, and historical occurrence cards (AC-7)", async () => {
    const onCompleteRecurring = vi.fn().mockResolvedValue(true);
    const onClearCheckIn = vi.fn().mockResolvedValue(true);

    // 1. Check-in-only recurring card: Reschedule + Clear check-in ONLY (never Mark done / Actions)
    const { rerender, props } = renderCard({
      card: makeCard({
        primary_kind: "follow_up",
        kinds: ["follow_up"],
        is_recurring: true,
        schedule_summary: "Every 6 mo after done",
      }),
      onCompleteRecurring,
      onClearCheckIn,
    });

    expect(screen.getByText("Every 6 mo after done")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Reschedule/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Clear check-in for/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Mark .* done/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Actions for/i })).not.toBeInTheDocument();

    // 2. Scheduled-only recurring card: Reschedule + Mark done (calling onCompleteRecurring)
    const scheduledCard = makeCard({
      primary_kind: "scheduled",
      kinds: ["scheduled"],
      is_recurring: true,
      schedule_summary: "Monthly on the 14th",
    });
    rerender(
      <CalendarDayCard
        {...props}
        card={scheduledCard}
        nextCompleteDate="2026-06-14"
        onCompleteRecurring={onCompleteRecurring}
        onClearCheckIn={onClearCheckIn}
      />,
    );

    expect(screen.getByText("Monthly on the 14th")).toBeInTheDocument();
    const markDoneBtn = screen.getByRole("button", { name: "Mark Install hallway sconce done" });
    const rescheduleBtn = screen.getByTestId("calendar-reschedule-btn");
    expect(markDoneBtn).toHaveTextContent("Mark done");
    expect(
      markDoneBtn.compareDocumentPosition(rescheduleBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(markDoneBtn);
    expect(onCompleteRecurring).toHaveBeenCalledWith(scheduledCard);
    await waitFor(() => {
      expect(markDoneBtn).toBeEnabled();
    });

    // 3. Coalesced recurring card: Actions opens 2-option popover (Mark done -> next vs Clear check-in only)
    onCompleteRecurring.mockClear();
    const coalescedCard = makeCard({
      primary_kind: "scheduled",
      kinds: ["scheduled", "follow_up"],
      is_recurring: true,
      schedule_summary: "Monthly on the 14th",
    });
    rerender(
      <CalendarDayCard
        {...props}
        card={coalescedCard}
        nextCompleteDate="2026-06-14"
        onCompleteRecurring={onCompleteRecurring}
        onClearCheckIn={onClearCheckIn}
      />,
    );

    const actionsBtn = screen.getByRole("button", { name: "Actions for Install hallway sconce" });
    fireEvent.click(actionsBtn);
    expect(screen.getByRole("dialog", { name: "Routine actions" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Mark done → Jun 14/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Clear check-in only/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Clear check-in only/i }));
    await waitFor(() => {
      expect(onClearCheckIn).toHaveBeenCalledWith(coalescedCard);
    });

    // 4. Historical occurrence_completed card: muted with Routine done badge and zero actions
    rerender(
      <CalendarDayCard
        {...props}
        card={makeCard({
          is_completed: true,
          is_recurring: true,
          is_recurring_occurrence: true,
          schedule_summary: "Every 6 mo after done",
        })}
      />,
    );

    expect(screen.getByText("Routine done")).toBeInTheDocument();
    expect(screen.queryByTestId("calendar-reschedule-btn")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Mark .* done/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Actions for/i })).not.toBeInTheDocument();
  });
});

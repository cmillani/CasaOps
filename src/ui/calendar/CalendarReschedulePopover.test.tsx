import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import type { CalendarCard } from "../../domain/calendar";
import {
  CalendarReschedulePopover,
  type CalendarRescheduleRequest,
} from "./CalendarReschedulePopover";

function makeCard(overrides: Partial<CalendarCard> = {}): CalendarCard {
  return {
    card_id: "task-1:2026-05-14",
    entity_id: "task-1",
    entity_type: "task",
    date: "2026-05-14",
    primary_kind: "scheduled",
    kinds: ["scheduled"],
    title: "Paint hallway trim",
    effective_priority: "P2",
    is_priority_inherited: false,
    blast_radius_total: 0,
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

function PopoverHarness({
  card,
  today = "2026-05-12",
  isOpen = true,
  onDismiss = vi.fn(),
  onSubmit = vi.fn().mockResolvedValue(true),
  onViewInGraph = vi.fn(),
  nextSkipDate = null,
  onSkipRecurring,
  onPauseRoutine,
}: {
  card: CalendarCard;
  today?: string;
  isOpen?: boolean;
  onDismiss?: () => void;
  onSubmit?: (req: CalendarRescheduleRequest) => Promise<boolean>;
  onViewInGraph?: (entityId: string) => void;
  nextSkipDate?: string | null;
  onSkipRecurring?: (card: CalendarCard) => Promise<boolean>;
  onPauseRoutine?: (card: CalendarCard) => Promise<boolean>;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  return (
    <div>
      <button type="button">Outside target</button>
      <div ref={containerRef}>
        <button ref={triggerRef} type="button">
          Reschedule trigger
        </button>
        <CalendarReschedulePopover
          card={card}
          today={today}
          isOpen={isOpen}
          containerRef={containerRef}
          triggerRef={triggerRef}
          onDismiss={onDismiss}
          onSubmit={onSubmit}
          onViewInGraph={onViewInGraph}
          nextSkipDate={nextSkipDate}
          {...(onSkipRecurring !== undefined ? { onSkipRecurring } : {})}
          {...(onPauseRoutine !== undefined ? { onPauseRoutine } : {})}
        />
      </div>
    </div>
  );
}

describe("CalendarReschedulePopover", () => {
  it("renders nothing when closed", () => {
    render(<PopoverHarness card={makeCard()} isOpen={false} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders explicit presets anchored to today with resolved dates and submits primary target", async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    const onDismiss = vi.fn();
    const card = makeCard();
    render(
      <PopoverHarness card={card} today="2026-05-12" onSubmit={onSubmit} onDismiss={onDismiss} />,
    );

    expect(screen.getByText("Paint hallway trim")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Today (May 12)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tomorrow (May 13)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+3d (May 15)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+1w (May 19)" })).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "+1w (May 19)" }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        card,
        target: "primary",
        nextDate: "2026-05-19",
      });
      expect(onDismiss).toHaveBeenCalledTimes(1);
    });
  });

  it("marks preset equal to the card's current date with (Current) and aria-current=date", () => {
    const card = makeCard({ date: "2026-05-13" });
    render(<PopoverHarness card={card} today="2026-05-12" />);

    const tomorrowBtn = screen.getByRole("button", { name: "Tomorrow (May 13) (Current)" });
    expect(tomorrowBtn).toHaveAttribute("aria-current", "date");
    expect(screen.getByRole("button", { name: "Today (May 12)" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  it("submits follow_up target for a check-in-only card", async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    const card = makeCard({
      primary_kind: "follow_up",
      kinds: ["follow_up"],
    });
    render(<PopoverHarness card={card} onSubmit={onSubmit} />);

    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tomorrow (May 13)" }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        card,
        target: "follow_up",
        nextDate: "2026-05-13",
      });
    });
  });

  it("renders coalesced target selector defaulting to primary and supports follow_up and both with dynamic clear labels", async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    const card = makeCard({
      primary_kind: "scheduled",
      kinds: ["scheduled", "follow_up"],
    });
    render(<PopoverHarness card={card} onSubmit={onSubmit} />);

    const scheduledRadio = screen.getByRole("radio", { name: "Scheduled date" });
    const checkInRadio = screen.getByRole("radio", { name: "Check-in date" });
    const bothRadio = screen.getByRole("radio", { name: "Both" });

    expect(scheduledRadio).toBeChecked();
    expect(screen.getByRole("button", { name: "Clear scheduled date" })).toBeInTheDocument();
    expect(checkInRadio).not.toBeChecked();
    expect(bothRadio).not.toBeChecked();

    fireEvent.click(checkInRadio);
    expect(screen.getByRole("button", { name: "Clear check-in date" })).toBeInTheDocument();

    fireEvent.click(bothRadio);
    expect(bothRadio).toBeChecked();
    expect(screen.getByRole("button", { name: "Clear both dates" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "+3d (May 15)" }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        card,
        target: "both",
        nextDate: "2026-05-15",
      });
    });
  });

  it("renders Unlock date target option and Gate clear reassurance for Gate cards", async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    const gateCard = makeCard({
      card_id: "gate-1:2026-05-14",
      entity_id: "gate-1",
      entity_type: "gate",
      primary_kind: "gate_unlock",
      kinds: ["gate_unlock", "follow_up"],
      title: "City permit approval",
    });
    render(<PopoverHarness card={gateCard} onSubmit={onSubmit} />);

    expect(screen.getByRole("radio", { name: "Unlock date" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Clear unlock date" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Removes the unlock date; the Gate stays locked (tracked in Focus → Waiting → Passive Watch if passive and dateless).",
      ),
    ).toBeInTheDocument();

    // Switching to Check-in date hides the Gate unlock clear reassurance
    fireEvent.click(screen.getByRole("radio", { name: "Check-in date" }));
    expect(screen.getByRole("button", { name: "Clear check-in date" })).toBeInTheDocument();
    expect(
      screen.queryByText(/Removes the unlock date; the Gate stays locked/),
    ).not.toBeInTheDocument();

    // Switching to Both shows the reassurance again and clears both
    fireEvent.click(screen.getByRole("radio", { name: "Both" }));
    expect(screen.getByText(/Removes the unlock date; the Gate stays locked/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear both dates" }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        card: gateCard,
        target: "both",
        nextDate: null,
      });
    });
  });

  it("shows Held by + Move to unlock date + clash hint for Gate conflicts and Blocked by + Move after blocker for Task conflicts", async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    const onDismiss = vi.fn();
    const gateConflictCard = makeCard({
      is_blocked: true,
      conflict: {
        kind: "scheduled_before_gate_unlock",
        blocker_id: "gate-permit",
        blocker_type: "gate",
        blocker_title: "Utility inspection",
        blocker_date: "2026-05-18",
        recommended_clear_date: "2026-05-18",
        additional_dated_conflict_count: 0,
        additional_blocker_count: 0,
      },
    });
    const { rerender } = render(
      <PopoverHarness
        card={gateConflictCard}
        today="2026-05-12"
        onSubmit={onSubmit}
        onDismiss={onDismiss}
      />,
    );

    expect(screen.getByText("Held by: Utility inspection (opens May 18)")).toBeInTheDocument();
    expect(screen.getByText("Dates before May 18 still clash with this hold.")).toBeInTheDocument();
    const moveGateBtn = screen.getByRole("button", { name: "Move to unlock date (May 18)" });
    fireEvent.click(moveGateBtn);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        card: gateConflictCard,
        target: "primary",
        nextDate: "2026-05-18",
      });
      expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    // Task blocker renders Blocked by + Move after blocker
    onSubmit.mockClear();
    const taskConflictCard = makeCard({
      is_blocked: true,
      conflict: {
        kind: "scheduled_before_task",
        blocker_id: "task-prep",
        blocker_type: "task",
        blocker_title: "Drywall patch",
        blocker_date: "2026-05-16",
        recommended_clear_date: "2026-05-17",
        additional_dated_conflict_count: 0,
        additional_blocker_count: 0,
      },
    });
    rerender(
      <PopoverHarness
        card={taskConflictCard}
        today="2026-05-12"
        onSubmit={onSubmit}
        onDismiss={onDismiss}
      />,
    );

    expect(screen.getByText("Blocked by: Drywall patch (scheduled May 16)")).toBeInTheDocument();
    expect(
      screen.getByText("Dates before May 17 still clash with this blocker."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Move after blocker (May 17)" }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        card: taskConflictCard,
        target: "primary",
        nextDate: "2026-05-17",
      });
    });
  });

  it("submits custom date via native date input and Apply button", async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    const card = makeCard();
    render(<PopoverHarness card={card} onSubmit={onSubmit} />);

    const dateInput = screen.getByLabelText("Custom date");
    fireEvent.change(dateInput, { target: { value: "2026-05-25" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        card,
        target: "primary",
        nextDate: "2026-05-25",
      });
    });
  });

  it("dismisses on Escape and outside pointerdown and supports View in Graph", () => {
    const onDismiss = vi.fn();
    const onViewInGraph = vi.fn();
    const card = makeCard();
    render(<PopoverHarness card={card} onDismiss={onDismiss} onViewInGraph={onViewInGraph} />);

    fireEvent.click(screen.getByRole("button", { name: "View in Graph" }));
    expect(onViewInGraph).toHaveBeenCalledWith("task-1");
    expect(onDismiss).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(2);

    fireEvent.pointerDown(screen.getByRole("button", { name: "Outside target" }));
    expect(onDismiss).toHaveBeenCalledTimes(3);
  });

  it("keeps popover open when onSubmit returns false", async () => {
    const onSubmit = vi.fn().mockResolvedValue(false);
    const onDismiss = vi.fn();
    render(<PopoverHarness card={makeCard()} onSubmit={onSubmit} onDismiss={onDismiss} />);

    fireEvent.click(screen.getByRole("button", { name: "Today (May 12)" }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("renders modal bottom sheet on mobile viewport and dismisses via backdrop scrim", () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    try {
      const onDismiss = vi.fn();
      render(<PopoverHarness card={makeCard()} onDismiss={onDismiss} />);

      const dialog = screen.getByRole("dialog");
      expect(dialog).toHaveAttribute("aria-modal", "true");

      const scrim = dialog.previousElementSibling;
      expect(scrim?.tagName).toBe("BUTTON");
      if (scrim !== null) {
        fireEvent.click(scrim);
      }
      expect(onDismiss).toHaveBeenCalledTimes(1);

      // Escape also dismisses on mobile and restores focus to trigger
      fireEvent.keyDown(document, { key: "Escape" });
      expect(onDismiss).toHaveBeenCalledTimes(2);
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Reschedule trigger" }),
      );
    } finally {
      Object.defineProperty(window, "matchMedia", {
        writable: true,
        configurable: true,
        value: originalMatchMedia,
      });
    }
  });

  it("clamps desktop popover top and maxHeight inside viewport when anchored near bottom edge", () => {
    const originalInnerHeight = window.innerHeight;
    const originalInnerWidth = window.innerWidth;
    const getBoundingClientRectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute("role") === "dialog") {
          return {
            top: 0,
            bottom: 420,
            left: 0,
            right: 288,
            width: 288,
            height: 420,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          } as DOMRect;
        }
        return {
          top: 720,
          bottom: 764,
          left: 1100,
          right: 1200,
          width: 100,
          height: 44,
          x: 1100,
          y: 720,
          toJSON: () => ({}),
        } as DOMRect;
      });

    Object.defineProperty(window, "innerHeight", {
      writable: true,
      configurable: true,
      value: 800,
    });
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 1280,
    });

    try {
      render(<PopoverHarness card={makeCard()} />);
      const dialog = screen.getByRole("dialog");
      const top = Number.parseFloat(dialog.style.top);
      const maxHeight = Number.parseFloat(dialog.style.maxHeight);

      expect(top).toBeGreaterThanOrEqual(8);
      expect(top + 420).toBeLessThanOrEqual(800 - 8);
      expect(maxHeight).toBeGreaterThanOrEqual(160);
      expect(top + maxHeight).toBeLessThanOrEqual(800 - 8);
    } finally {
      getBoundingClientRectSpy.mockRestore();
      Object.defineProperty(window, "innerHeight", {
        writable: true,
        configurable: true,
        value: originalInnerHeight,
      });
      Object.defineProperty(window, "innerWidth", {
        writable: true,
        configurable: true,
        value: originalInnerWidth,
      });
    }
  });

  it("rejects invalid Gregorian dates like 2026-02-30 on custom date submit", () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    render(<PopoverHarness card={makeCard()} onSubmit={onSubmit} />);

    const dateInput = screen.getByLabelText("Custom date");
    fireEvent.change(dateInput, { target: { value: "2026-02-30" } });

    const applyBtn = screen.getByRole("button", { name: "Apply" });
    expect(applyBtn).toBeDisabled();
    fireEvent.submit(applyBtn.closest("form") as HTMLFormElement);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("enforces recurring safety: check-in-only keeps Clear date; scheduled replaces Clear with Skip/Pause; blocked disables both; coalesced switches cleanly (AC-7)", async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    const onSkipRecurring = vi.fn().mockResolvedValue(true);
    const onPauseRoutine = vi.fn().mockResolvedValue(true);

    // 1. Check-in-only recurring card: Clear date only, NEVER Skip cycle or Pause routine
    const checkInCard = makeCard({
      primary_kind: "follow_up",
      kinds: ["follow_up"],
      is_recurring: true,
      schedule_summary: "Weekly after done",
    });
    const { rerender } = render(
      <PopoverHarness
        card={checkInCard}
        onSubmit={onSubmit}
        nextSkipDate="2026-05-19"
        onSkipRecurring={onSkipRecurring}
        onPauseRoutine={onPauseRoutine}
      />,
    );

    expect(screen.getByRole("button", { name: "Clear date" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Skip cycle/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Pause routine/i })).not.toBeInTheDocument();

    // 2. Scheduled-only unblocked recurring card: Skip cycle (→ May 19) & Pause routine replace Clear date
    const scheduledCard = makeCard({
      primary_kind: "scheduled",
      kinds: ["scheduled"],
      is_recurring: true,
      schedule_summary: "Weekly after done",
    });
    rerender(
      <PopoverHarness
        card={scheduledCard}
        onSubmit={onSubmit}
        nextSkipDate="2026-05-19"
        onSkipRecurring={onSkipRecurring}
        onPauseRoutine={onPauseRoutine}
      />,
    );

    expect(screen.queryByRole("button", { name: /Clear.*date/i })).not.toBeInTheDocument();
    const skipBtn = screen.getByRole("button", { name: "Skip cycle (→ May 19)" });
    const pauseBtn = screen.getByRole("button", { name: "Pause routine" });
    expect(skipBtn).toBeEnabled();
    expect(pauseBtn).toBeEnabled();

    fireEvent.click(skipBtn);
    await waitFor(() => {
      expect(onSkipRecurring).toHaveBeenCalledWith(scheduledCard);
    });

    // 3. Blocked scheduled recurring card: Skip & Pause both disabled with Waiting on <blocker>
    const blockedCard = makeCard({
      primary_kind: "scheduled",
      kinds: ["scheduled"],
      is_recurring: true,
      is_blocked: true,
      blocked_context: {
        blocker_id: "d-1",
        blocker_type: "deliverable",
        blocker_title: "Install Water Softener",
        blocker_root_kind: "actionable_task",
        additional_blocker_count: 0,
      },
      schedule_summary: "Monthly after done",
    });
    rerender(
      <PopoverHarness
        card={blockedCard}
        onSubmit={onSubmit}
        nextSkipDate="2026-06-14"
        onSkipRecurring={onSkipRecurring}
        onPauseRoutine={onPauseRoutine}
      />,
    );

    expect(screen.getByText("Waiting on Install Water Softener")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skip cycle (→ Jun 14)" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Pause routine" })).toBeDisabled();

    // 4. Coalesced recurring card: Scheduled date shows Skip/Pause; Check-in date shows Clear check-in date; Both hides both
    const coalescedCard = makeCard({
      primary_kind: "scheduled",
      kinds: ["scheduled", "follow_up"],
      is_recurring: true,
      schedule_summary: "Weekly after done",
    });
    rerender(
      <PopoverHarness
        card={coalescedCard}
        onSubmit={onSubmit}
        nextSkipDate="2026-05-19"
        onSkipRecurring={onSkipRecurring}
        onPauseRoutine={onPauseRoutine}
      />,
    );

    expect(screen.getByRole("button", { name: "Skip cycle (→ May 19)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pause routine" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Clear.*date/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Check-in date" }));
    expect(screen.queryByRole("button", { name: /Skip cycle/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Pause routine/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear check-in date" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Both" }));
    expect(screen.queryByRole("button", { name: /Skip cycle/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Clear.*date/i })).not.toBeInTheDocument();
  });
});

import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { RecurrenceRule } from "../../domain";
import { RecurrencePicker } from "./RecurrencePicker";

const TODAY = "2026-04-10"; // Friday

describe("RecurrencePicker", () => {
  it("renders all 5 quick presets and emits valid rules (including non-circular anchor_date for Yearly)", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    render(
      <RecurrencePicker value={null} scheduledDate={null} today={TODAY} onChange={onChange} />,
    );

    expect(screen.getByRole("button", { name: "Off (One-time)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Weekly (after done)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Monthly (after done)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Every 3 months (after done)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Yearly (fixed date)" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Weekly (after done)" }));
    expect(onChange).toHaveBeenLastCalledWith({
      mode: "after_completion",
      interval: 1,
      unit: "week",
    });

    await user.click(screen.getByRole("button", { name: "Monthly (after done)" }));
    expect(onChange).toHaveBeenLastCalledWith({
      mode: "after_completion",
      interval: 1,
      unit: "month",
    });

    await user.click(screen.getByRole("button", { name: "Every 3 months (after done)" }));
    expect(onChange).toHaveBeenLastCalledWith({
      mode: "after_completion",
      interval: 3,
      unit: "month",
    });

    await user.click(screen.getByRole("button", { name: "Yearly (fixed date)" }));
    expect(onChange).toHaveBeenLastCalledWith({
      mode: "fixed_calendar",
      interval: 1,
      unit: "year",
      month: 4,
      day_of_month: 10,
      anchor_date: "2026-04-10",
    });

    await user.click(screen.getByRole("button", { name: "Off (One-time)" }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("shows homeowner schedule-type labels, helper copy, interval stepper clamping, and live preview", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    const rule: RecurrenceRule = {
      mode: "after_completion",
      interval: 3,
      unit: "month",
    };

    render(
      <RecurrencePicker
        value={rule}
        scheduledDate="2026-04-15"
        today={TODAY}
        onChange={onChange}
      />,
    );

    expect(screen.getByRole("button", { name: /After I finish it/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByText(/Counts forward from the day you mark it done/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /On a fixed schedule/i })).toBeInTheDocument();
    expect(screen.getByText(/Every 3 months after done/i)).toBeInTheDocument();
    expect(screen.getByText(/Apr 15/i)).toBeInTheDocument();

    // Increment stepper
    await user.click(screen.getByRole("button", { name: "Increase repeat interval" }));
    expect(onChange).toHaveBeenLastCalledWith({
      mode: "after_completion",
      interval: 4,
      unit: "month",
    });

    // Decrement stepper
    await user.click(screen.getByRole("button", { name: "Decrease repeat interval" }));
    expect(onChange).toHaveBeenLastCalledWith({
      mode: "after_completion",
      interval: 2,
      unit: "month",
    });

    // Direct input clamped to unit max (month max = 120)
    const intervalInput = screen.getByLabelText("Repeat interval");
    fireEvent.change(intervalInput, { target: { value: "999" } });
    expect(onChange).toHaveBeenLastCalledWith({
      mode: "after_completion",
      interval: 120,
      unit: "month",
    });

    // Switching unit to year clamps interval to 20 (max for year)
    fireEvent.change(screen.getByLabelText("Repeat unit"), { target: { value: "year" } });
    expect(onChange).toHaveBeenLastCalledWith({
      mode: "after_completion",
      interval: 3,
      unit: "year",
    });

    // Switching to fixed_calendar initializes anchor_date from scheduledDate
    await user.click(screen.getByRole("button", { name: /On a fixed schedule/i }));
    expect(onChange).toHaveBeenLastCalledWith({
      mode: "fixed_calendar",
      interval: 3,
      unit: "month",
      day_of_month: 15,
      anchor_date: "2026-04-15",
    });
  });

  it("supports fixed_calendar weekly multi-select in canonical Mon-Sun order with at least 1 weekday required", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    const rule: RecurrenceRule = {
      mode: "fixed_calendar",
      interval: 1,
      unit: "week",
      weekdays: ["fri"],
      anchor_date: "2026-04-10",
    };

    render(
      <RecurrencePicker value={rule} scheduledDate={null} today={TODAY} onChange={onChange} />,
    );

    expect(screen.getByText(/Stays anchored to specific calendar days/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fri" })).toHaveAttribute("aria-pressed", "true");

    // Attempting to deselect the only selected weekday is ignored (at least 1 required)
    await user.click(screen.getByRole("button", { name: "Fri" }));
    expect(onChange).not.toHaveBeenCalled();

    // Selecting Tue inserts in canonical Mon-first order ["tue", "fri"] and computes anchor_date non-circularly
    await user.click(screen.getByRole("button", { name: "Tue" }));
    expect(onChange).toHaveBeenLastCalledWith({
      mode: "fixed_calendar",
      interval: 1,
      unit: "week",
      weekdays: ["tue", "fri"],
      anchor_date: "2026-04-10",
    });
  });

  it("shows shorter-month note for fixed_calendar months day 29-31 and Feb 29 note + day clamping for years", async () => {
    const onChange = vi.fn();

    const monthRule: RecurrenceRule = {
      mode: "fixed_calendar",
      interval: 1,
      unit: "month",
      day_of_month: 31,
      anchor_date: "2026-04-30",
    };

    const { rerender } = render(
      <RecurrencePicker value={monthRule} scheduledDate={null} today={TODAY} onChange={onChange} />,
    );

    expect(screen.getByText(/Uses the last day of shorter months/i)).toBeInTheDocument();
    expect(screen.getByText(/Monthly on the 31st/i)).toBeInTheDocument();

    // Change to Yearly rule on Jan 31, then switch month to Feb -> clamps day to 29
    const yearJan31: RecurrenceRule = {
      mode: "fixed_calendar",
      interval: 1,
      unit: "year",
      month: 1,
      day_of_month: 31,
      anchor_date: "2027-01-31",
    };
    rerender(
      <RecurrencePicker value={yearJan31} scheduledDate={null} today={TODAY} onChange={onChange} />,
    );

    fireEvent.change(screen.getByLabelText("Repeat month"), { target: { value: "2" } });
    expect(onChange).toHaveBeenLastCalledWith({
      mode: "fixed_calendar",
      interval: 1,
      unit: "year",
      month: 2,
      day_of_month: 29,
      anchor_date: "2027-02-28",
    });

    const yearFeb29: RecurrenceRule = {
      mode: "fixed_calendar",
      interval: 1,
      unit: "year",
      month: 2,
      day_of_month: 29,
      anchor_date: "2027-02-28",
    };
    rerender(
      <RecurrencePicker value={yearFeb29} scheduledDate={null} today={TODAY} onChange={onChange} />,
    );
    expect(screen.getByText(/Uses Feb 28 in non-leap years/i)).toBeInTheDocument();
  });

  it("renders inline mobile-safe disabledReason and disables all controls when disabled", () => {
    const onChange = vi.fn();
    render(
      <RecurrencePicker
        value={null}
        scheduledDate={null}
        today={TODAY}
        disabledReason="Tasks linked to a renovation item can't repeat."
        onChange={onChange}
      />,
    );

    expect(screen.getByText("Tasks linked to a renovation item can't repeat.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Weekly (after done)" })).toBeDisabled();
  });
});

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DailyReminderBanner } from "./DailyReminderBanner";

describe("DailyReminderBanner (AC-7, AC-8)", () => {
  it("renders an accessible region with the headline and action buttons", () => {
    const onOpenCalendar = vi.fn();
    const onDismiss = vi.fn();

    render(
      <DailyReminderBanner
        headline="2 overdue, 1 today, and 1 scheduled for tomorrow"
        onOpenCalendar={onOpenCalendar}
        onDismiss={onDismiss}
      />,
    );

    const region = screen.getByRole("region", { name: /daily reminder/i });
    expect(region).toBeInTheDocument();
    expect(
      screen.getByText("2 overdue, 1 today, and 1 scheduled for tomorrow"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Calendar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
  });

  it("invokes onOpenCalendar and onDismiss when respective buttons are clicked", () => {
    const onOpenCalendar = vi.fn();
    const onDismiss = vi.fn();

    render(
      <DailyReminderBanner
        headline="1 item due today"
        onOpenCalendar={onOpenCalendar}
        onDismiss={onDismiss}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open Calendar" }));
    expect(onOpenCalendar).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IsoDate } from "../../domain";
import { useTodayDate } from "./useTodayDate";

describe("useTodayDate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("initializes from the default local calendar date when no clock is provided", () => {
    vi.setSystemTime(new Date(2026, 4, 7, 14, 30, 0));

    const { result } = renderHook(() => useTodayDate());
    expect(result.current).toBe("2026-05-07");
  });

  it("initializes from an injected localDateClock", () => {
    const clock = vi.fn<() => IsoDate>(() => "2026-10-15");
    const { result } = renderHook(() => useTodayDate(clock));

    expect(result.current).toBe("2026-10-15");
    expect(clock).toHaveBeenCalled();
  });

  it("advances today on visibilitychange only when document becomes visible", () => {
    let currentDay: IsoDate = "2026-10-15";
    const clock = () => currentDay;

    const { result } = renderHook(() => useTodayDate(clock));
    expect(result.current).toBe("2026-10-15");

    currentDay = "2026-10-16";

    // Hidden transition must not update
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(result.current).toBe("2026-10-15");

    // Visible transition must update
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(result.current).toBe("2026-10-16");
  });

  it("advances today when the window regains focus", () => {
    let currentDay: IsoDate = "2026-10-15";
    const { result } = renderHook(() => useTodayDate(() => currentDay));
    expect(result.current).toBe("2026-10-15");

    currentDay = "2026-10-17";
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current).toBe("2026-10-17");
  });

  it("rolls over automatically at local midnight (+1000ms buffer) and reschedules for subsequent midnights", () => {
    // 23:59:55 local time on 2026-10-15 -> 6000ms until 00:00:01 on 2026-10-16
    vi.setSystemTime(new Date(2026, 9, 15, 23, 59, 55, 0));

    const { result } = renderHook(() => useTodayDate());
    expect(result.current).toBe("2026-10-15");

    // 5 seconds later is 00:00:00 (still inside the +1000ms buffer)
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current).toBe("2026-10-15");

    // 1 second later is 00:00:01 -> triggers first midnight rollover
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current).toBe("2026-10-16");

    // Advance 24 full hours to verify the timer rescheduled itself for the next midnight
    act(() => {
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    });
    expect(result.current).toBe("2026-10-17");
  });

  it("cleans up midnight timer and event listeners on unmount", () => {
    vi.setSystemTime(new Date(2026, 9, 15, 23, 59, 58, 0));
    const clock = vi.fn<() => IsoDate>(() => "2026-10-15");

    const { unmount } = renderHook(() => useTodayDate(clock));
    const callsBeforeUnmount = clock.mock.calls.length;

    unmount();

    act(() => {
      vi.advanceTimersByTime(10_000);
      window.dispatchEvent(new Event("focus"));
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(clock.mock.calls.length).toBe(callsBeforeUnmount);
  });
});

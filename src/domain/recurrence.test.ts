import { describe, expect, it } from "vitest";
import {
  computeInitialRecurrenceDate,
  computeNextRecurrenceDate,
  computeResumeRecurrenceDate,
  formatRecurrenceSummary,
  RECURRING_LEAD_WINDOW_DAYS,
  validateRecurrenceRule,
} from "./recurrence";
import type { RecurrenceRule, RecurrenceRuleDraft } from "./recurrenceTypes";

describe("recurrence constants & validateRecurrenceRule (AC-1)", () => {
  it("exports RECURRING_LEAD_WINDOW_DAYS = 7", () => {
    expect(RECURRING_LEAD_WINDOW_DAYS).toBe(7);
  });

  it("accepts valid after_completion rules across all units and boundary intervals", () => {
    const validRules: readonly RecurrenceRule[] = [
      { mode: "after_completion", interval: 1, unit: "day" },
      { mode: "after_completion", interval: 3650, unit: "day" },
      { mode: "after_completion", interval: 1, unit: "week" },
      { mode: "after_completion", interval: 520, unit: "week" },
      { mode: "after_completion", interval: 1, unit: "month" },
      { mode: "after_completion", interval: 120, unit: "month" },
      { mode: "after_completion", interval: 1, unit: "year" },
      { mode: "after_completion", interval: 20, unit: "year" },
    ];

    for (const rule of validRules) {
      const res = validateRecurrenceRule(rule);
      expect(res).toEqual({ ok: true, value: rule });
    }
  });

  it("accepts valid fixed_calendar rules for day, week, month, and year including Feb 29", () => {
    const validRules: readonly RecurrenceRule[] = [
      { mode: "fixed_calendar", interval: 10, unit: "day", anchor_date: "2026-05-01" },
      {
        mode: "fixed_calendar",
        interval: 2,
        unit: "week",
        weekdays: ["tue", "fri"],
        anchor_date: "2026-05-12",
      },
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "month",
        day_of_month: 31,
        anchor_date: "2026-01-31",
      },
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "year",
        month: 2,
        day_of_month: 29,
        anchor_date: "2028-02-29",
      },
      {
        mode: "fixed_calendar",
        interval: 2,
        unit: "year",
        month: 4,
        day_of_month: 30,
        anchor_date: "2026-04-30",
      },
    ];

    for (const rule of validRules) {
      const res = validateRecurrenceRule(rule);
      expect(res).toEqual({ ok: true, value: rule });
    }
  });

  it("rejects non-objects, invalid modes/units, out-of-range/non-integer intervals, and unknown fields", () => {
    for (const bad of [
      null,
      undefined,
      "weekly",
      [],
      new Date(),
      { mode: "cron", interval: 1, unit: "day" },
      { mode: "after_completion", interval: 1, unit: "hour" },
      { mode: "after_completion", interval: 0, unit: "day" },
      { mode: "after_completion", interval: -2, unit: "week" },
      { mode: "after_completion", interval: 1.5, unit: "month" },
      { mode: "after_completion", interval: 3651, unit: "day" },
      { mode: "after_completion", interval: 521, unit: "week" },
      { mode: "after_completion", interval: 121, unit: "month" },
      { mode: "after_completion", interval: 21, unit: "year" },
      { mode: "after_completion", interval: 1, unit: "day", extra: true },
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "day",
        anchor_date: "2026-05-01",
        day_of_month: 1,
      },
    ]) {
      const res = validateRecurrenceRule(bad);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_FIELD");
      }
    }
  });

  it("rejects missing or malformed anchor_date on fixed_calendar rules with INVALID_DATE", () => {
    for (const bad of [
      { mode: "fixed_calendar", interval: 1, unit: "day" },
      { mode: "fixed_calendar", interval: 1, unit: "day", anchor_date: null },
      { mode: "fixed_calendar", interval: 1, unit: "day", anchor_date: "2026-02-29" },
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "week",
        weekdays: ["sat"],
        anchor_date: "not-a-date",
      },
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "month",
        day_of_month: 15,
        anchor_date: "2026-13-01",
      },
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "year",
        month: 10,
        day_of_month: 15,
        anchor_date: "",
      },
    ]) {
      const res = validateRecurrenceRule(bad);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_DATE");
      }
    }
  });

  it("rejects empty, invalid, duplicate, or unsorted weekdays on fixed_calendar week rules", () => {
    for (const weekdays of [
      [],
      "mon",
      ["monday"],
      ["mon", "mon"],
      ["fri", "tue"],
      ["sun", "mon"],
    ]) {
      const res = validateRecurrenceRule({
        mode: "fixed_calendar",
        interval: 1,
        unit: "week",
        weekdays,
        anchor_date: "2026-05-01",
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_FIELD");
      }
    }
  });

  it("rejects invalid month day_of_month (0, 32, non-integer) and impossible yearly dates (Feb 30, Apr 31)", () => {
    const invalidCalendarRules: readonly unknown[] = [
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "month",
        day_of_month: 0,
        anchor_date: "2026-05-01",
      },
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "month",
        day_of_month: 32,
        anchor_date: "2026-05-01",
      },
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "month",
        day_of_month: 1.5,
        anchor_date: "2026-05-01",
      },
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "year",
        month: 0,
        day_of_month: 10,
        anchor_date: "2026-05-01",
      },
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "year",
        month: 13,
        day_of_month: 10,
        anchor_date: "2026-05-01",
      },
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "year",
        month: 2,
        day_of_month: 30,
        anchor_date: "2026-05-01",
      },
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "year",
        month: 4,
        day_of_month: 31,
        anchor_date: "2026-05-01",
      },
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "year",
        month: 6,
        day_of_month: 31,
        anchor_date: "2026-05-01",
      },
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "year",
        month: 9,
        day_of_month: 31,
        anchor_date: "2026-05-01",
      },
      {
        mode: "fixed_calendar",
        interval: 1,
        unit: "year",
        month: 11,
        day_of_month: 31,
        anchor_date: "2026-05-01",
      },
    ];

    for (const rule of invalidCalendarRules) {
      const res = validateRecurrenceRule(rule);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_FIELD");
      }
    }
  });
});

describe("computeInitialRecurrenceDate (AC-1)", () => {
  it("returns today for after_completion and fixed_calendar day drafts without requiring anchor_date", () => {
    const drafts: readonly RecurrenceRuleDraft[] = [
      { mode: "after_completion", interval: 3, unit: "month" },
      { mode: "fixed_calendar", interval: 10, unit: "day" },
    ];

    for (const draft of drafts) {
      expect(computeInitialRecurrenceDate(draft, "2026-05-11")).toEqual({
        ok: true,
        value: "2026-05-11",
      });
    }
  });

  it("finds earliest matching weekday >= today within [today, today + 6d]", () => {
    // 2026-05-11 is Monday
    expect(
      computeInitialRecurrenceDate(
        { mode: "fixed_calendar", interval: 2, unit: "week", weekdays: ["tue", "fri"] },
        "2026-05-11",
      ),
    ).toEqual({ ok: true, value: "2026-05-12" });

    // Matches today itself when today is one of the weekdays
    expect(
      computeInitialRecurrenceDate(
        { mode: "fixed_calendar", interval: 1, unit: "week", weekdays: ["mon", "thu"] },
        "2026-05-11",
      ),
    ).toEqual({ ok: true, value: "2026-05-11" });

    // Wraps to next week when all weekdays in the current week already passed
    // 2026-05-16 is Saturday
    expect(
      computeInitialRecurrenceDate(
        { mode: "fixed_calendar", interval: 1, unit: "week", weekdays: ["mon", "wed"] },
        "2026-05-16",
      ),
    ).toEqual({ ok: true, value: "2026-05-18" });
  });

  it("clamps monthly initial date to month end or advances to next month when already passed", () => {
    expect(
      computeInitialRecurrenceDate(
        { mode: "fixed_calendar", interval: 1, unit: "month", day_of_month: 31 },
        "2026-02-15",
      ),
    ).toEqual({ ok: true, value: "2026-02-28" });

    expect(
      computeInitialRecurrenceDate(
        { mode: "fixed_calendar", interval: 3, unit: "month", day_of_month: 10 },
        "2026-12-15",
      ),
    ).toEqual({ ok: true, value: "2027-01-10" });
  });

  it("computes yearly initial date with Feb 29 clamping and next-year rollover", () => {
    expect(
      computeInitialRecurrenceDate(
        { mode: "fixed_calendar", interval: 1, unit: "year", month: 2, day_of_month: 29 },
        "2026-02-10",
      ),
    ).toEqual({ ok: true, value: "2026-02-28" });

    expect(
      computeInitialRecurrenceDate(
        { mode: "fixed_calendar", interval: 1, unit: "year", month: 2, day_of_month: 29 },
        "2026-03-01",
      ),
    ).toEqual({ ok: true, value: "2027-02-28" });

    expect(
      computeInitialRecurrenceDate(
        { mode: "fixed_calendar", interval: 1, unit: "year", month: 2, day_of_month: 29 },
        "2027-03-01",
      ),
    ).toEqual({ ok: true, value: "2028-02-29" });
  });

  it("returns INVALID_DATE on invalid today or year-9999 overflow", () => {
    const badToday = computeInitialRecurrenceDate(
      { mode: "after_completion", interval: 1, unit: "day" },
      "2026-02-30",
    );
    expect(badToday.ok).toBe(false);
    if (!badToday.ok) expect(badToday.error.code).toBe("INVALID_DATE");

    const overflowYear = computeInitialRecurrenceDate(
      { mode: "fixed_calendar", interval: 1, unit: "year", month: 1, day_of_month: 15 },
      "9999-12-31",
    );
    expect(overflowYear.ok).toBe(false);
    if (!overflowYear.ok) expect(overflowYear.error.code).toBe("INVALID_DATE");
  });
});

describe("computeNextRecurrenceDate & computeResumeRecurrenceDate (AC-1)", () => {
  it("after_completion complete advances from action_date (early, on-time, late) with clamping", () => {
    const rule: RecurrenceRule = { mode: "after_completion", interval: 1, unit: "month" };

    // Early completion advances from action_date, not scheduled_date
    expect(
      computeNextRecurrenceDate(rule, {
        scheduled_date: "2026-05-20",
        action_date: "2026-05-15",
        action: "complete",
      }),
    ).toEqual({ ok: true, value: "2026-06-15" });

    // Month-end clamping
    expect(
      computeNextRecurrenceDate(rule, {
        scheduled_date: "2026-01-31",
        action_date: "2026-01-31",
        action: "complete",
      }),
    ).toEqual({ ok: true, value: "2026-02-28" });

    // Day, week, year units
    expect(
      computeNextRecurrenceDate(
        { mode: "after_completion", interval: 14, unit: "day" },
        { scheduled_date: null, action_date: "2026-05-01", action: "complete" },
      ),
    ).toEqual({ ok: true, value: "2026-05-15" });

    expect(
      computeNextRecurrenceDate(
        { mode: "after_completion", interval: 2, unit: "week" },
        { scheduled_date: "2026-05-01", action_date: "2026-05-05", action: "complete" },
      ),
    ).toEqual({ ok: true, value: "2026-05-19" });

    expect(
      computeNextRecurrenceDate(
        { mode: "after_completion", interval: 1, unit: "year" },
        { scheduled_date: "2028-02-29", action_date: "2028-02-29", action: "complete" },
      ),
    ).toEqual({ ok: true, value: "2029-02-28" });
  });

  it("after_completion skip advances from max(scheduled_date, action_date) so overdue skip lands > today", () => {
    const rule: RecurrenceRule = { mode: "after_completion", interval: 7, unit: "day" };

    // Overdue skip: action_date (today) > scheduled_date -> advances from action_date
    expect(
      computeNextRecurrenceDate(rule, {
        scheduled_date: "2026-05-01",
        action_date: "2026-05-20",
        action: "skip",
      }),
    ).toEqual({ ok: true, value: "2026-05-27" });

    // Future scheduled skip: scheduled_date > action_date -> advances from scheduled_date
    expect(
      computeNextRecurrenceDate(rule, {
        scheduled_date: "2026-05-25",
        action_date: "2026-05-20",
        action: "skip",
      }),
    ).toEqual({ ok: true, value: "2026-06-01" });

    // Dateless skip: falls back to action_date
    expect(
      computeNextRecurrenceDate(rule, {
        scheduled_date: null,
        action_date: "2026-05-20",
        action: "skip",
      }),
    ).toEqual({ ok: true, value: "2026-05-27" });
  });

  it("fixed_calendar: single-cycle month-boundary postpone (Jan 31 -> Feb 2 lands Feb 28, next Mar 31)", () => {
    const rule: RecurrenceRule = {
      mode: "fixed_calendar",
      interval: 1,
      unit: "month",
      day_of_month: 31,
      anchor_date: "2026-01-31",
    };

    const nextFeb = computeNextRecurrenceDate(rule, {
      scheduled_date: "2026-02-02",
      action_date: "2026-02-02",
      action: "complete",
    });
    expect(nextFeb).toEqual({ ok: true, value: "2026-02-28" });

    const nextMar = computeNextRecurrenceDate(rule, {
      scheduled_date: "2026-02-28",
      action_date: "2026-02-28",
      action: "complete",
    });
    expect(nextMar).toEqual({ ok: true, value: "2026-03-31" });
  });

  it("fixed_calendar: biweekly Sat postpone (May 2 -> Mon May 4 stays Sat May 16)", () => {
    const rule: RecurrenceRule = {
      mode: "fixed_calendar",
      interval: 2,
      unit: "week",
      weekdays: ["sat"],
      anchor_date: "2026-05-02",
    };

    expect(
      computeNextRecurrenceDate(rule, {
        scheduled_date: "2026-05-04",
        action_date: "2026-05-04",
        action: "complete",
      }),
    ).toEqual({ ok: true, value: "2026-05-16" });
  });

  it("fixed_calendar: multi-weekday early Monday completion (Tue & Fri, scheduled Tue May 12, done Mon May 11 -> Fri May 15)", () => {
    const rule: RecurrenceRule = {
      mode: "fixed_calendar",
      interval: 1,
      unit: "week",
      weekdays: ["tue", "fri"],
      anchor_date: "2026-05-12",
    };

    expect(
      computeNextRecurrenceDate(rule, {
        scheduled_date: "2026-05-12",
        action_date: "2026-05-11",
        action: "complete",
      }),
    ).toEqual({ ok: true, value: "2026-05-15" });
  });

  it("fixed_calendar: 2-week overdue fast-forward (Tue May 12, done Thu May 28 -> Fri May 29)", () => {
    const rule: RecurrenceRule = {
      mode: "fixed_calendar",
      interval: 1,
      unit: "week",
      weekdays: ["tue", "fri"],
      anchor_date: "2026-05-12",
    };

    expect(
      computeNextRecurrenceDate(rule, {
        scheduled_date: "2026-05-12",
        action_date: "2026-05-28",
        action: "complete",
      }),
    ).toEqual({ ok: true, value: "2026-05-29" });
  });

  it("fixed_calendar: leap-year Feb 29 zero drift across 2028 -> 2029 -> 2030 -> 2031 -> 2032", () => {
    const rule: RecurrenceRule = {
      mode: "fixed_calendar",
      interval: 1,
      unit: "year",
      month: 2,
      day_of_month: 29,
      anchor_date: "2028-02-29",
    };

    const y2029 = computeNextRecurrenceDate(rule, {
      scheduled_date: "2028-02-29",
      action_date: "2028-02-29",
      action: "complete",
    });
    expect(y2029).toEqual({ ok: true, value: "2029-02-28" });

    const y2030 = computeNextRecurrenceDate(rule, {
      scheduled_date: "2029-02-28",
      action_date: "2029-02-28",
      action: "complete",
    });
    expect(y2030).toEqual({ ok: true, value: "2030-02-28" });

    const y2031 = computeNextRecurrenceDate(rule, {
      scheduled_date: "2030-02-28",
      action_date: "2030-02-28",
      action: "complete",
    });
    expect(y2031).toEqual({ ok: true, value: "2031-02-28" });

    const y2032 = computeNextRecurrenceDate(rule, {
      scheduled_date: "2031-02-28",
      action_date: "2031-02-28",
      action: "complete",
    });
    expect(y2032).toEqual({ ok: true, value: "2032-02-29" });
  });

  it("fixed_calendar day lattice preserves phase on complete & skip, including bound < anchor_date", () => {
    const rule: RecurrenceRule = {
      mode: "fixed_calendar",
      interval: 10,
      unit: "day",
      anchor_date: "2026-05-01",
    };

    // Completed 2 days late on May 13 -> next lattice point is May 21
    expect(
      computeNextRecurrenceDate(rule, {
        scheduled_date: "2026-05-11",
        action_date: "2026-05-13",
        action: "complete",
      }),
    ).toEqual({ ok: true, value: "2026-05-21" });

    // Skip on exact lattice date advances strictly > floor
    expect(
      computeNextRecurrenceDate(rule, {
        scheduled_date: "2026-05-11",
        action_date: "2026-05-11",
        action: "skip",
      }),
    ).toEqual({ ok: true, value: "2026-05-21" });

    // Bound strictly before anchor_date lands on anchor_date
    expect(
      computeNextRecurrenceDate(rule, {
        scheduled_date: null,
        action_date: "2026-04-20",
        action: "complete",
      }),
    ).toEqual({ ok: true, value: "2026-05-01" });
  });

  it("computeResumeRecurrenceDate returns today for after_completion and earliest lattice date >= today for fixed_calendar", () => {
    expect(
      computeResumeRecurrenceDate(
        { mode: "after_completion", interval: 3, unit: "month" },
        "2026-06-10",
      ),
    ).toEqual({ ok: true, value: "2026-06-10" });

    // Exact match on lattice date returns today (>= today, not strictly >)
    expect(
      computeResumeRecurrenceDate(
        { mode: "fixed_calendar", interval: 10, unit: "day", anchor_date: "2026-05-01" },
        "2026-05-11",
      ),
    ).toEqual({ ok: true, value: "2026-05-11" });

    // Non-lattice date advances to next lattice date >= today
    expect(
      computeResumeRecurrenceDate(
        {
          mode: "fixed_calendar",
          interval: 2,
          unit: "week",
          weekdays: ["sat"],
          anchor_date: "2026-05-02",
        },
        "2026-05-04",
      ),
    ).toEqual({ ok: true, value: "2026-05-16" });

    expect(
      computeResumeRecurrenceDate(
        {
          mode: "fixed_calendar",
          interval: 3,
          unit: "month",
          day_of_month: 15,
          anchor_date: "2026-01-15",
        },
        "2026-04-15",
      ),
    ).toEqual({ ok: true, value: "2026-04-15" });

    expect(
      computeResumeRecurrenceDate(
        {
          mode: "fixed_calendar",
          interval: 2,
          unit: "year",
          month: 4,
          day_of_month: 1,
          anchor_date: "2026-04-01",
        },
        "2027-06-01",
      ),
    ).toEqual({ ok: true, value: "2028-04-01" });
  });

  it("returns INVALID_DATE when computed recurrence overflows year 9999", () => {
    const cases: Array<() => ReturnType<typeof computeNextRecurrenceDate>> = [
      () =>
        computeNextRecurrenceDate(
          { mode: "after_completion", interval: 5, unit: "year" },
          { scheduled_date: "9998-01-01", action_date: "9998-01-01", action: "complete" },
        ),
      () =>
        computeNextRecurrenceDate(
          { mode: "after_completion", interval: 365, unit: "day" },
          { scheduled_date: "9999-06-01", action_date: "9999-06-01", action: "complete" },
        ),
      () =>
        computeNextRecurrenceDate(
          { mode: "fixed_calendar", interval: 10, unit: "day", anchor_date: "9999-12-25" },
          { scheduled_date: "9999-12-25", action_date: "9999-12-25", action: "complete" },
        ),
      () =>
        computeNextRecurrenceDate(
          {
            mode: "fixed_calendar",
            interval: 2,
            unit: "week",
            weekdays: ["mon"],
            anchor_date: "9999-12-27",
          },
          { scheduled_date: "9999-12-27", action_date: "9999-12-27", action: "complete" },
        ),
      () =>
        computeNextRecurrenceDate(
          {
            mode: "fixed_calendar",
            interval: 1,
            unit: "month",
            day_of_month: 15,
            anchor_date: "9999-12-15",
          },
          { scheduled_date: "9999-12-15", action_date: "9999-12-15", action: "complete" },
        ),
      () =>
        computeNextRecurrenceDate(
          {
            mode: "fixed_calendar",
            interval: 1,
            unit: "year",
            month: 5,
            day_of_month: 1,
            anchor_date: "9999-05-01",
          },
          { scheduled_date: "9999-05-01", action_date: "9999-05-01", action: "complete" },
        ),
    ];

    for (const run of cases) {
      const res = run();
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_DATE");
        expect(res.error.message).toContain("9999");
      }
    }
  });
});

describe("formatRecurrenceSummary (AC-1)", () => {
  it("formats all spec examples accurately", () => {
    const cases: ReadonlyArray<readonly [RecurrenceRule, string]> = [
      [{ mode: "after_completion", interval: 1, unit: "day" }, "Daily after done"],
      [{ mode: "after_completion", interval: 1, unit: "week" }, "Weekly after done"],
      [{ mode: "after_completion", interval: 1, unit: "month" }, "Monthly after done"],
      [{ mode: "after_completion", interval: 1, unit: "year" }, "Yearly after done"],
      [{ mode: "after_completion", interval: 3, unit: "month" }, "Every 3 months after done"],
      [{ mode: "after_completion", interval: 14, unit: "day" }, "Every 14 days after done"],
      [
        { mode: "fixed_calendar", interval: 1, unit: "day", anchor_date: "2026-05-01" },
        "Every day",
      ],
      [
        { mode: "fixed_calendar", interval: 10, unit: "day", anchor_date: "2026-05-01" },
        "Every 10 days",
      ],
      [
        {
          mode: "fixed_calendar",
          interval: 1,
          unit: "week",
          weekdays: ["sat"],
          anchor_date: "2026-05-02",
        },
        "Weekly on Sat",
      ],
      [
        {
          mode: "fixed_calendar",
          interval: 1,
          unit: "week",
          weekdays: ["tue", "fri"],
          anchor_date: "2026-05-12",
        },
        "Weekly on Tue & Fri",
      ],
      [
        {
          mode: "fixed_calendar",
          interval: 1,
          unit: "week",
          weekdays: ["mon", "wed", "fri"],
          anchor_date: "2026-05-11",
        },
        "Weekly on Mon, Wed & Fri",
      ],
      [
        {
          mode: "fixed_calendar",
          interval: 2,
          unit: "week",
          weekdays: ["sat"],
          anchor_date: "2026-05-02",
        },
        "Every 2 weeks on Sat",
      ],
      [
        {
          mode: "fixed_calendar",
          interval: 1,
          unit: "month",
          day_of_month: 1,
          anchor_date: "2026-05-01",
        },
        "Monthly on the 1st",
      ],
      [
        {
          mode: "fixed_calendar",
          interval: 1,
          unit: "month",
          day_of_month: 2,
          anchor_date: "2026-05-02",
        },
        "Monthly on the 2nd",
      ],
      [
        {
          mode: "fixed_calendar",
          interval: 1,
          unit: "month",
          day_of_month: 3,
          anchor_date: "2026-05-03",
        },
        "Monthly on the 3rd",
      ],
      [
        {
          mode: "fixed_calendar",
          interval: 1,
          unit: "month",
          day_of_month: 11,
          anchor_date: "2026-05-11",
        },
        "Monthly on the 11th",
      ],
      [
        {
          mode: "fixed_calendar",
          interval: 3,
          unit: "month",
          day_of_month: 15,
          anchor_date: "2026-05-15",
        },
        "Every 3 months on the 15th",
      ],
      [
        {
          mode: "fixed_calendar",
          interval: 1,
          unit: "month",
          day_of_month: 21,
          anchor_date: "2026-05-21",
        },
        "Monthly on the 21st",
      ],
      [
        {
          mode: "fixed_calendar",
          interval: 1,
          unit: "year",
          month: 10,
          day_of_month: 15,
          anchor_date: "2026-10-15",
        },
        "Yearly on Oct 15",
      ],
      [
        {
          mode: "fixed_calendar",
          interval: 2,
          unit: "year",
          month: 4,
          day_of_month: 1,
          anchor_date: "2026-04-01",
        },
        "Every 2 years on Apr 1",
      ],
    ];

    for (const [rule, expected] of cases) {
      expect(formatRecurrenceSummary(rule)).toBe(expected);
    }
  });
});

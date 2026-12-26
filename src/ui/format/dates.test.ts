import { describe, expect, it } from "vitest";
import {
  addIsoDays,
  diffIsoDays,
  formatCheckInDate,
  formatShortDate,
  formatUnlockDate,
  getLocalIsoDate,
} from "./dates";

describe("dates formatters", () => {
  describe("diffIsoDays", () => {
    it("computes exact UTC day differences across months, leap years, and year boundaries", () => {
      expect(diffIsoDays("2026-04-15", "2026-04-15")).toBe(0);
      expect(Object.is(diffIsoDays("2026-04-15", "2026-04-15"), -0)).toBe(false);
      expect(diffIsoDays("2026-04-16", "2026-04-15")).toBe(1);
      expect(diffIsoDays("2026-04-12", "2026-04-15")).toBe(-3);
      // Across DST transitions (e.g., March & November) — pure UTC never drifts
      expect(diffIsoDays("2026-03-10", "2026-03-07")).toBe(3);
      expect(diffIsoDays("2026-11-03", "2026-10-31")).toBe(3);
      // Across leap year Feb 29
      expect(diffIsoDays("2028-03-01", "2028-02-28")).toBe(2);
      expect(diffIsoDays("2026-03-01", "2026-02-28")).toBe(1);
      // Across year boundary
      expect(diffIsoDays("2027-01-15", "2026-12-01")).toBe(45);
    });

    it("throws on malformed ISO dates", () => {
      expect(() => diffIsoDays("2026/04/15", "2026-04-15")).toThrow();
      expect(() => diffIsoDays("2026-02-30", "2026-04-15")).toThrow();
    });
  });

  describe("addIsoDays", () => {
    it("adds positive, zero, and negative day offsets cleanly", () => {
      expect(addIsoDays("2026-04-15", 0)).toBe("2026-04-15");
      expect(addIsoDays("2026-04-15", 3)).toBe("2026-04-18");
      expect(addIsoDays("2026-04-15", -15)).toBe("2026-03-31");
      expect(addIsoDays("2026-12-30", 5)).toBe("2027-01-04");
      expect(addIsoDays("2028-02-28", 1)).toBe("2028-02-29");
    });

    it("throws a RangeError for non-finite day offsets", () => {
      expect(() => addIsoDays("2026-04-15", Number.NaN)).toThrow(RangeError);
      expect(() => addIsoDays("2026-04-15", Number.POSITIVE_INFINITY)).toThrow(RangeError);
      expect(() => addIsoDays("2026-04-15", Number.NEGATIVE_INFINITY)).toThrow(RangeError);
    });
  });

  describe("getLocalIsoDate", () => {
    it("formats local calendar date components with zero-padded month and day", () => {
      const localDate = new Date(2026, 0, 5, 23, 59, 59);
      expect(getLocalIsoDate(localDate)).toBe("2026-01-05");
      const yearEnd = new Date(2026, 11, 31, 0, 1, 0);
      expect(getLocalIsoDate(yearEnd)).toBe("2026-12-31");
      expect(getLocalIsoDate()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });
  });

  describe("formatShortDate", () => {
    it("omits year when matching referenceToday and appends ', YYYY' when year differs", () => {
      expect(formatShortDate("2026-04-05", "2026-04-15")).toBe("Apr 5");
      expect(formatShortDate("2026-12-25", "2026-04-15")).toBe("Dec 25");
      expect(formatShortDate("2027-01-15", "2026-12-01")).toBe("Jan 15, 2027");
      expect(formatShortDate("2025-12-31", "2026-01-02")).toBe("Dec 31, 2025");
    });
  });

  describe("formatCheckInDate", () => {
    it("formats overdue, due today, tomorrow, and future check-in dates for waiting context", () => {
      expect(formatCheckInDate("2026-04-12", "2026-04-15", "waiting")).toEqual({
        text: "Overdue 3d · Apr 12",
        tone: "overdue",
        diffDays: -3,
      });
      expect(formatCheckInDate("2026-04-15", "2026-04-15", "waiting")).toEqual({
        text: "Due today · Apr 15",
        tone: "overdue",
        diffDays: 0,
      });
      expect(formatCheckInDate("2026-04-16", "2026-04-15", "waiting")).toEqual({
        text: "Tomorrow · Apr 16",
        tone: "neutral",
        diffDays: 1,
      });
      expect(formatCheckInDate("2026-04-20", "2026-04-15", "waiting")).toEqual({
        text: "In 5d · Apr 20",
        tone: "neutral",
        diffDays: 5,
      });
    });

    it("uses gentle nudge tone instead of overdue for do-now context", () => {
      expect(formatCheckInDate("2026-04-14", "2026-04-15", "do-now")).toEqual({
        text: "Overdue 1d · Apr 14",
        tone: "nudge",
        diffDays: -1,
      });
      expect(formatCheckInDate("2026-04-15", "2026-04-15", "do-now")).toEqual({
        text: "Due today · Apr 15",
        tone: "nudge",
        diffDays: 0,
      });
      expect(formatCheckInDate("2027-01-02", "2026-12-30", "do-now")).toEqual({
        text: "In 3d · Jan 2, 2027",
        tone: "neutral",
        diffDays: 3,
      });
    });
  });

  describe("formatUnlockDate", () => {
    it("formats future, tomorrow, and reached unlock dates with calendar or ready tones", () => {
      expect(formatUnlockDate("2026-04-16", "2026-04-15")).toEqual({
        text: "Tomorrow · Apr 16",
        tone: "calendar",
        diffDays: 1,
      });
      expect(formatUnlockDate("2027-01-15", "2026-12-01")).toEqual({
        text: "In 45 days · Jan 15, 2027",
        tone: "calendar",
        diffDays: 45,
      });
      expect(formatUnlockDate("2026-04-15", "2026-04-15")).toEqual({
        text: "Unlock date reached · Apr 15",
        tone: "ready",
        diffDays: 0,
      });
      expect(formatUnlockDate("2026-04-10", "2026-04-15")).toEqual({
        text: "Unlock date reached · Apr 10",
        tone: "ready",
        diffDays: -5,
      });
    });
  });
});

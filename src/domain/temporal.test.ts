import { describe, expect, it } from "vitest";
import {
  addIsoDays,
  compareIsoDates,
  compareTimestamps,
  parseIsoDateUtcMs,
  validateHttpUrl,
  validateIsoDate,
  validateIsoTimestamp,
  validateNonEmptyText,
} from "./temporal";

describe("temporal and URL validators", () => {
  describe("validateIsoDate", () => {
    it("accepts valid Gregorian dates including leap years", () => {
      expect(validateIsoDate("2026-04-15")).toEqual({ ok: true, value: "2026-04-15" });
      expect(validateIsoDate("2028-02-29")).toEqual({ ok: true, value: "2028-02-29" });
      expect(validateIsoDate("2000-02-29")).toEqual({ ok: true, value: "2000-02-29" });
      expect(validateIsoDate("2026-12-31")).toEqual({ ok: true, value: "2026-12-31" });
    });

    it("rejects impossible calendar dates and non-leap Feb 29", () => {
      for (const bad of [
        "2026-02-29",
        "1900-02-29",
        "2026-04-31",
        "2026-00-10",
        "2026-13-01",
        "2026-01-00",
        "2026-01-32",
        "2026-4-5",
        "not-a-date",
        "",
      ]) {
        const res = validateIsoDate(bad);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_DATE");
        }
      }
      const nonString = validateIsoDate(123 as unknown as string);
      expect(nonString.ok).toBe(false);
    });
  });

  describe("validateIsoTimestamp", () => {
    it("accepts valid ISO timestamps with Z or explicit offsets and fractional seconds", () => {
      for (const good of [
        "2026-04-15T12:00:00Z",
        "2028-02-29T23:59:59.123Z",
        "2026-04-15T00:00:00-03:00",
        "2026-04-15T18:30:45.123456789+05:30",
      ]) {
        expect(validateIsoTimestamp(good)).toEqual({ ok: true, value: good });
      }
    });

    it("rejects Gregorian rollovers, out-of-range clocks, and bad timezone offsets", () => {
      for (const bad of [
        "2026-02-29T12:00:00Z",
        "2026-04-31T10:00:00Z",
        "2026-04-15T24:00:00Z",
        "2026-04-15T12:60:00Z",
        "2026-04-15T12:00:60Z",
        "2026-04-15T12:00:00+24:00",
        "2026-04-15T12:00:00-03:60",
        "2026-04-15 12:00:00Z",
        "2026-04-15T12:00:00",
        "",
      ]) {
        const res = validateIsoTimestamp(bad);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_TIMESTAMP");
        }
      }
      const nonString = validateIsoTimestamp(null as unknown as string);
      expect(nonString.ok).toBe(false);
    });
  });

  describe("validateHttpUrl", () => {
    it("accepts valid http:// and https:// URLs", () => {
      expect(validateHttpUrl("https://example.com/specs/shower")).toEqual({
        ok: true,
        value: "https://example.com/specs/shower",
      });
      expect(validateHttpUrl("  HTTP://localhost:8080/doc?a=1#top  ")).toEqual({
        ok: true,
        value: "HTTP://localhost:8080/doc?a=1#top",
      });
      expect(validateHttpUrl("https://[::1]:8443/path")).toEqual({
        ok: true,
        value: "https://[::1]:8443/path",
      });
      expect(validateHttpUrl("https://user@example.org")).toEqual({
        ok: true,
        value: "https://user@example.org",
      });
    });

    it("rejects unsafe schemes, missing hosts, whitespace, and malformed ports", () => {
      for (const bad of [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "file:///etc/passwd",
        "ftp://example.com/file",
        "https://",
        "https:///path",
        "https://user@/path",
        "https://example.com/has space",
        "https://.example.com",
        "https://example.com.",
        "https://example.com:99999",
        "https://example.com:abc",
        "https://[]/path",
        "https://[::1]bad/path",
        "https://[::1]:99999/path",
        "   ",
      ]) {
        const res = validateHttpUrl(bad);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_URL");
        }
      }
      const nonString = validateHttpUrl(undefined as unknown as string);
      expect(nonString.ok).toBe(false);
    });
  });

  describe("validateNonEmptyText and comparators", () => {
    it("trims non-empty text and rejects blank or non-string values", () => {
      expect(validateNonEmptyText("  Shower  ", "title")).toEqual({ ok: true, value: "Shower" });
      expect(validateNonEmptyText("   ", "title").ok).toBe(false);
      expect(validateNonEmptyText(42 as unknown as string, "title").ok).toBe(false);
    });

    it("compares ISO dates and timestamps deterministically", () => {
      expect(compareIsoDates("2026-04-01", "2026-04-02")).toBe(-1);
      expect(compareIsoDates("2026-04-02", "2026-04-02")).toBe(0);
      expect(compareIsoDates("2026-04-03", "2026-04-02")).toBe(1);

      expect(compareTimestamps("2026-04-01T12:00:00Z", "2026-04-01T15:00:00+02:00")).toBeLessThan(
        0,
      );
      expect(compareTimestamps("2026-04-01T12:00:00Z", "2026-04-01T09:00:00-03:00")).toBe(0);
    });
  });

  describe("addIsoDays", () => {
    it("handles zero, positive, and negative offsets across month, year, leap-year, and DST boundaries", () => {
      expect(addIsoDays("2026-04-15", 0)).toBe("2026-04-15");
      expect(addIsoDays("2026-04-15", 1)).toBe("2026-04-16");
      expect(addIsoDays("2026-04-15", -1)).toBe("2026-04-14");
      // Month boundary (30-day & 31-day)
      expect(addIsoDays("2026-04-30", 1)).toBe("2026-05-01");
      expect(addIsoDays("2026-05-01", -1)).toBe("2026-04-30");
      // Non-leap February
      expect(addIsoDays("2026-02-28", 1)).toBe("2026-03-01");
      expect(addIsoDays("2026-03-01", -1)).toBe("2026-02-28");
      // Leap year February
      expect(addIsoDays("2028-02-28", 1)).toBe("2028-02-29");
      expect(addIsoDays("2028-02-29", 1)).toBe("2028-03-01");
      expect(addIsoDays("2028-03-01", -1)).toBe("2028-02-29");
      // Year boundary
      expect(addIsoDays("2026-12-31", 1)).toBe("2027-01-01");
      expect(addIsoDays("2026-01-01", -1)).toBe("2025-12-31");
      // Multi-week & multi-year offsets crossing DST transitions (March / November)
      expect(addIsoDays("2026-03-07", 7)).toBe("2026-03-14");
      expect(addIsoDays("2026-10-31", 7)).toBe("2026-11-07");
      expect(addIsoDays("2026-01-01", 365)).toBe("2027-01-01");
      expect(addIsoDays("2028-01-01", 366)).toBe("2029-01-01");
      expect(addIsoDays("2029-01-01", -366)).toBe("2028-01-01");
    });

    it("throws RangeError on invalid ISO dates or non-finite/non-integer day offsets", () => {
      for (const badDate of ["2026-02-29", "2026-04-31", "not-a-date", ""]) {
        expect(() => addIsoDays(badDate, 1)).toThrow(RangeError);
      }
      for (const badDays of [
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        1.5,
        -0.1,
        Number.MAX_SAFE_INTEGER + 1,
      ]) {
        expect(() => addIsoDays("2026-04-15", badDays)).toThrow(RangeError);
      }
      expect(() => addIsoDays("9999-12-31", 1)).toThrow(RangeError);
      expect(() => addIsoDays("0000-01-01", -1)).toThrow(RangeError);
    });
  });

  describe("parseIsoDateUtcMs", () => {
    it("parses valid ISO dates to UTC midnight milliseconds and returns null on invalid inputs", () => {
      expect(parseIsoDateUtcMs("2026-04-15")).toBe(Date.UTC(2026, 3, 15));
      expect(parseIsoDateUtcMs("2028-02-29")).toBe(Date.UTC(2028, 1, 29));
      expect(parseIsoDateUtcMs("2026-02-29")).toBeNull();
      expect(parseIsoDateUtcMs("2026-04-31")).toBeNull();
      expect(parseIsoDateUtcMs("not-a-date")).toBeNull();
      expect(parseIsoDateUtcMs("")).toBeNull();
    });
  });
});

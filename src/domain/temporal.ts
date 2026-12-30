import { err, ok, type Result } from "./result";
import type { DomainError, IsoDate, IsoTimestamp } from "./types";

const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIMESTAMP_REGEX =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/;
const HTTP_SCHEME_REGEX = /^https?:\/\//i;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInGregorianMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function validateIsoDate(raw: string): Result<IsoDate, DomainError> {
  if (typeof raw !== "string") {
    return err({
      code: "INVALID_DATE",
      message: "Date must be a YYYY-MM-DD string.",
    });
  }

  const match = ISO_DATE_REGEX.exec(raw);
  if (!match) {
    return err({
      code: "INVALID_DATE",
      message: `Invalid ISO date "${raw}". Expected YYYY-MM-DD.`,
    });
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12) {
    return err({
      code: "INVALID_DATE",
      message: `Invalid month in ISO date "${raw}".`,
    });
  }

  const maxDay = daysInGregorianMonth(year, month);
  if (day < 1 || day > maxDay) {
    return err({
      code: "INVALID_DATE",
      message: `Invalid calendar day in ISO date "${raw}".`,
    });
  }

  return ok(raw);
}

export function validateIsoTimestamp(raw: string): Result<IsoTimestamp, DomainError> {
  if (typeof raw !== "string") {
    return err({
      code: "INVALID_TIMESTAMP",
      message: "Timestamp must be an ISO-8601 string.",
    });
  }

  const match = ISO_TIMESTAMP_REGEX.exec(raw);
  if (!match) {
    return err({
      code: "INVALID_TIMESTAMP",
      message: `Invalid ISO timestamp "${raw}". Expected YYYY-MM-DDTHH:MM:SS(.fff)?(Z|±HH:MM).`,
    });
  }

  const datePart = match[1];
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = Number(match[4]);
  const tzPart = match[5];

  if (datePart === undefined || !validateIsoDate(datePart).ok) {
    return err({
      code: "INVALID_TIMESTAMP",
      message: `Invalid Gregorian calendar date in ISO timestamp "${raw}".`,
    });
  }

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return err({
      code: "INVALID_TIMESTAMP",
      message: `Invalid clock time in ISO timestamp "${raw}".`,
    });
  }

  if (tzPart !== "Z") {
    const offsetHour = Number(match[7]);
    const offsetMinute = Number(match[8]);
    if (offsetHour < 0 || offsetHour > 23 || offsetMinute < 0 || offsetMinute > 59) {
      return err({
        code: "INVALID_TIMESTAMP",
        message: `Invalid timezone offset in ISO timestamp "${raw}".`,
      });
    }
  }

  if (Number.isNaN(Date.parse(raw))) {
    return err({
      code: "INVALID_TIMESTAMP",
      message: `Unparseable ISO timestamp "${raw}".`,
    });
  }

  return ok(raw);
}

export function validateHttpUrl(raw: string): Result<string, DomainError> {
  if (typeof raw !== "string") {
    return err({
      code: "INVALID_URL",
      message: "Link URL must be a string.",
    });
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0 || hasControlOrWhitespace(trimmed)) {
    return err({
      code: "INVALID_URL",
      message: `Invalid URL "${raw}". Must be a non-empty http:// or https:// URL without whitespace.`,
    });
  }

  if (!HTTP_SCHEME_REGEX.test(trimmed)) {
    return err({
      code: "INVALID_URL",
      message: `Unsupported URL scheme in "${trimmed}". Only http:// and https:// are allowed.`,
    });
  }

  const schemeEnd = trimmed.indexOf("://") + 3;
  const remainder = trimmed.slice(schemeEnd);
  const pathStart = remainder.search(/[/?#]/);
  const authority = pathStart === -1 ? remainder : remainder.slice(0, pathStart);

  if (authority.length === 0) {
    return err({
      code: "INVALID_URL",
      message: `URL "${trimmed}" must include a non-empty host.`,
    });
  }

  const atIndex = authority.lastIndexOf("@");
  const hostPort = atIndex === -1 ? authority : authority.slice(atIndex + 1);
  if (hostPort.length === 0) {
    return err({
      code: "INVALID_URL",
      message: `URL "${trimmed}" must include a non-empty host.`,
    });
  }

  let host: string;
  if (hostPort.startsWith("[")) {
    const closeBracket = hostPort.indexOf("]");
    if (closeBracket <= 1) {
      return err({
        code: "INVALID_URL",
        message: `URL "${trimmed}" contains a malformed IPv6 host.`,
      });
    }
    host = hostPort.slice(1, closeBracket);
    const afterBracket = hostPort.slice(closeBracket + 1);
    if (afterBracket.length > 0) {
      if (!/^:\d{1,5}$/.test(afterBracket) || Number(afterBracket.slice(1)) > 65535) {
        return err({
          code: "INVALID_URL",
          message: `URL "${trimmed}" contains an invalid port.`,
        });
      }
    }
  } else {
    const colonIndex = hostPort.indexOf(":");
    if (colonIndex !== -1) {
      host = hostPort.slice(0, colonIndex);
      const port = hostPort.slice(colonIndex + 1);
      if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) {
        return err({
          code: "INVALID_URL",
          message: `URL "${trimmed}" contains an invalid port.`,
        });
      }
    } else {
      host = hostPort;
    }
  }

  if (host.length === 0 || host.startsWith(".") || host.endsWith(".")) {
    return err({
      code: "INVALID_URL",
      message: `URL "${trimmed}" must include a valid non-empty host.`,
    });
  }

  return ok(trimmed);
}

export function validateNonEmptyText(raw: string, fieldName: string): Result<string, DomainError> {
  if (typeof raw !== "string") {
    return err({
      code: "INVALID_FIELD",
      message: `Field "${fieldName}" must be a string.`,
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return err({
      code: "INVALID_FIELD",
      message: `Field "${fieldName}" must not be empty.`,
    });
  }
  return ok(trimmed);
}

export function compareIsoDates(a: IsoDate, b: IsoDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Parses a validated YYYY-MM-DD ISO date string into UTC midnight milliseconds,
 * returning null if the string is not a valid Gregorian calendar date.
 */
export function parseIsoDateUtcMs(date: IsoDate): number | null {
  const validated = validateIsoDate(date);
  if (!validated.ok) {
    return null;
  }
  const year = Number(validated.value.slice(0, 4));
  const month = Number(validated.value.slice(5, 7));
  const day = Number(validated.value.slice(8, 10));
  return Date.UTC(year, month - 1, day);
}

export function addIsoDays(date: IsoDate, days: number): IsoDate {
  const validated = validateIsoDate(date);
  if (!validated.ok) {
    throw new RangeError(validated.error.message);
  }
  if (!Number.isSafeInteger(days)) {
    throw new RangeError(`Day offset must be a finite safe integer (received ${String(days)}).`);
  }
  if (days === 0) {
    return validated.value;
  }

  const year = Number(validated.value.slice(0, 4));
  const month = Number(validated.value.slice(5, 7));
  const day = Number(validated.value.slice(8, 10));

  const utc = new Date(0);
  utc.setUTCFullYear(year, month - 1, day + days);

  const nextYear = utc.getUTCFullYear();
  if (!Number.isInteger(nextYear) || nextYear < 0 || nextYear > 9999) {
    throw new RangeError(
      `Resulting ISO date year ${String(nextYear)} is outside supported 0000-9999 range.`,
    );
  }

  const yyyy = String(nextYear).padStart(4, "0");
  const mm = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(utc.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function compareTimestamps(a: IsoTimestamp, b: IsoTimestamp): number {
  return Date.parse(a) - Date.parse(b);
}

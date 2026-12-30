import type {
  NextRecurrenceInput,
  RecurrenceRule,
  RecurrenceRuleDraft,
  RecurrenceUnit,
  RecurrenceWeekday,
} from "./recurrenceTypes";
import { err, ok, type Result } from "./result";
import { validateIsoDate } from "./temporal";
import type { DomainError, IsoDate } from "./types";

export const RECURRING_LEAD_WINDOW_DAYS = 7 as const;

const RECURRENCE_UNITS: ReadonlySet<string> = new Set<RecurrenceUnit>([
  "day",
  "week",
  "month",
  "year",
]);

const WEEKDAY_INDEX: Readonly<Record<RecurrenceWeekday, number>> = {
  mon: 0,
  tue: 1,
  wed: 2,
  thu: 3,
  fri: 4,
  sat: 5,
  sun: 6,
};

const WEEKDAY_LABELS: Readonly<Record<RecurrenceWeekday, string>> = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};

const MONTH_SHORT_LABELS: readonly string[] = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const INTERVAL_MAX: Readonly<Record<RecurrenceUnit, number>> = {
  day: 3650,
  week: 520,
  month: 120,
  year: 20,
};

const AFTER_COMPLETION_KEYS: ReadonlySet<string> = new Set(["mode", "interval", "unit"]);
const FIXED_DAY_KEYS: ReadonlySet<string> = new Set(["mode", "interval", "unit", "anchor_date"]);
const FIXED_WEEK_KEYS: ReadonlySet<string> = new Set([
  "mode",
  "interval",
  "unit",
  "weekdays",
  "anchor_date",
]);
const FIXED_MONTH_KEYS: ReadonlySet<string> = new Set([
  "mode",
  "interval",
  "unit",
  "day_of_month",
  "anchor_date",
]);
const FIXED_YEAR_KEYS: ReadonlySet<string> = new Set([
  "mode",
  "interval",
  "unit",
  "month",
  "day_of_month",
  "anchor_date",
]);

const OVERFLOW_MESSAGE = "Next recurrence date exceeds supported calendar range (year 9999).";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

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

function maxDaysInLeapYear(month: number): number {
  return daysInGregorianMonth(2028, month);
}

function parseValidatedIsoDate(date: IsoDate): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
} {
  return {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8, 10)),
  };
}

/**
 * Pure integer Gregorian civil-to-days conversion (days since 1970-01-01, Thursday).
 * Exact across all proleptic Gregorian years 0000..9999 with zero timezone or Date quirks.
 */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(epochDay: number): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
} {
  const z = epochDay + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  const year = y + (month <= 2 ? 1 : 0);
  return { year, month, day };
}

function formatCivilDate(year: number, month: number, day: number): Result<IsoDate, DomainError> {
  if (!Number.isSafeInteger(year) || year < 0 || year > 9999) {
    return err({ code: "INVALID_DATE", message: OVERFLOW_MESSAGE });
  }
  const yyyy = String(year).padStart(4, "0");
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return ok(`${yyyy}-${mm}-${dd}`);
}

function isoDateFromEpochDay(epochDay: number): Result<IsoDate, DomainError> {
  const civil = civilFromDays(epochDay);
  return formatCivilDate(civil.year, civil.month, civil.day);
}

function isoDateToEpochDay(date: IsoDate): number {
  const { year, month, day } = parseValidatedIsoDate(date);
  return daysFromCivil(year, month, day);
}

/** ISO weekday index: mon = 0 .. sun = 6 (1970-01-01 was Thursday = 3). */
function isoWeekdayIndex(epochDay: number): number {
  return (((epochDay + 3) % 7) + 7) % 7;
}

function mondayOfIsoWeekEpochDay(epochDay: number): number {
  return epochDay - isoWeekdayIndex(epochDay);
}

function clampDay(year: number, month: number, targetDay: number): Result<IsoDate, DomainError> {
  if (!Number.isSafeInteger(year) || year < 0 || year > 9999) {
    return err({ code: "INVALID_DATE", message: OVERFLOW_MESSAGE });
  }
  const clamped = Math.min(targetDay, daysInGregorianMonth(year, month));
  return formatCivilDate(year, month, clamped);
}

function clampDayFromMonthIdx(monthIdx: number, targetDay: number): Result<IsoDate, DomainError> {
  const year = Math.floor(monthIdx / 12);
  const month = monthIdx - year * 12 + 1;
  return clampDay(year, month, targetDay);
}

function maxIsoDate(a: IsoDate, b: IsoDate): IsoDate {
  return a >= b ? a : b;
}

function checkAllowedKeys(
  raw: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): Result<true, DomainError> {
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      return err({
        code: "INVALID_FIELD",
        message: `Unknown recurrence rule field "${key}".`,
      });
    }
  }
  return ok(true);
}

function validateWeekdaysArray(raw: unknown): Result<readonly RecurrenceWeekday[], DomainError> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return err({
      code: "INVALID_FIELD",
      message: "Recurrence weekdays must be a non-empty array in canonical mon..sun order.",
    });
  }
  const validated: RecurrenceWeekday[] = [];
  let prevIdx = -1;
  for (const item of raw) {
    if (typeof item !== "string" || !Object.hasOwn(WEEKDAY_INDEX, item)) {
      return err({
        code: "INVALID_FIELD",
        message: `Invalid recurrence weekday "${String(item)}".`,
      });
    }
    const weekday = item as RecurrenceWeekday;
    const idx = WEEKDAY_INDEX[weekday];
    if (idx <= prevIdx) {
      return err({
        code: "INVALID_FIELD",
        message: "Recurrence weekdays must be unique and sorted in canonical mon..sun order.",
      });
    }
    prevIdx = idx;
    validated.push(weekday);
  }
  return ok(validated);
}

function validateRuleInternal(
  raw: unknown,
  requireAnchorDate: boolean,
  fallbackAnchorDate: IsoDate,
): Result<RecurrenceRule, DomainError> {
  if (!isPlainObject(raw)) {
    return err({
      code: "INVALID_FIELD",
      message: "Recurrence rule must be a non-null plain object.",
    });
  }

  const mode = raw.mode;
  if (mode !== "after_completion" && mode !== "fixed_calendar") {
    return err({
      code: "INVALID_FIELD",
      message: `Invalid recurrence mode "${String(mode)}".`,
    });
  }

  const rawUnit = raw.unit;
  if (typeof rawUnit !== "string" || !RECURRENCE_UNITS.has(rawUnit)) {
    return err({
      code: "INVALID_FIELD",
      message: `Invalid recurrence unit "${String(rawUnit)}".`,
    });
  }
  const unit = rawUnit as RecurrenceUnit;

  const interval = raw.interval;
  const maxInterval = INTERVAL_MAX[unit];
  if (
    typeof interval !== "number" ||
    !Number.isSafeInteger(interval) ||
    interval < 1 ||
    interval > maxInterval
  ) {
    return err({
      code: "INVALID_FIELD",
      message: `Recurrence interval for unit "${unit}" must be an integer between 1 and ${maxInterval}.`,
    });
  }

  if (mode === "after_completion") {
    const keysCheck = checkAllowedKeys(raw, AFTER_COMPLETION_KEYS);
    if (!keysCheck.ok) {
      return keysCheck;
    }
    return ok({ mode: "after_completion", interval, unit });
  }

  // fixed_calendar
  let anchorDate: IsoDate;
  if (raw.anchor_date === undefined && !requireAnchorDate) {
    anchorDate = fallbackAnchorDate;
  } else if (typeof raw.anchor_date !== "string") {
    return err({
      code: "INVALID_DATE",
      message: "fixed_calendar recurrence rule requires a valid YYYY-MM-DD anchor_date.",
    });
  } else {
    const anchorRes = validateIsoDate(raw.anchor_date);
    if (!anchorRes.ok) {
      return anchorRes;
    }
    anchorDate = anchorRes.value;
  }

  switch (unit) {
    case "day": {
      const keysCheck = checkAllowedKeys(raw, FIXED_DAY_KEYS);
      if (!keysCheck.ok) {
        return keysCheck;
      }
      return ok({ mode: "fixed_calendar", interval, unit: "day", anchor_date: anchorDate });
    }

    case "week": {
      const keysCheck = checkAllowedKeys(raw, FIXED_WEEK_KEYS);
      if (!keysCheck.ok) {
        return keysCheck;
      }
      const weekdaysRes = validateWeekdaysArray(raw.weekdays);
      if (!weekdaysRes.ok) {
        return weekdaysRes;
      }
      return ok({
        mode: "fixed_calendar",
        interval,
        unit: "week",
        weekdays: weekdaysRes.value,
        anchor_date: anchorDate,
      });
    }

    case "month": {
      const keysCheck = checkAllowedKeys(raw, FIXED_MONTH_KEYS);
      if (!keysCheck.ok) {
        return keysCheck;
      }
      const dayOfMonth = raw.day_of_month;
      if (
        typeof dayOfMonth !== "number" ||
        !Number.isSafeInteger(dayOfMonth) ||
        dayOfMonth < 1 ||
        dayOfMonth > 31
      ) {
        return err({
          code: "INVALID_FIELD",
          message: "Recurrence day_of_month must be an integer between 1 and 31.",
        });
      }
      return ok({
        mode: "fixed_calendar",
        interval,
        unit: "month",
        day_of_month: dayOfMonth,
        anchor_date: anchorDate,
      });
    }

    case "year": {
      const keysCheck = checkAllowedKeys(raw, FIXED_YEAR_KEYS);
      if (!keysCheck.ok) {
        return keysCheck;
      }
      const month = raw.month;
      if (typeof month !== "number" || !Number.isSafeInteger(month) || month < 1 || month > 12) {
        return err({
          code: "INVALID_FIELD",
          message: "Recurrence month must be an integer between 1 and 12.",
        });
      }
      const dayOfMonth = raw.day_of_month;
      const maxDay = maxDaysInLeapYear(month);
      if (
        typeof dayOfMonth !== "number" ||
        !Number.isSafeInteger(dayOfMonth) ||
        dayOfMonth < 1 ||
        dayOfMonth > maxDay
      ) {
        return err({
          code: "INVALID_FIELD",
          message: `Recurrence day_of_month for month ${month} must be an integer between 1 and ${maxDay}.`,
        });
      }
      return ok({
        mode: "fixed_calendar",
        interval,
        unit: "year",
        month,
        day_of_month: dayOfMonth,
        anchor_date: anchorDate,
      });
    }
  }
}

export function validateRecurrenceRule(rule: unknown): Result<RecurrenceRule, DomainError> {
  return validateRuleInternal(rule, true, "1970-01-01");
}

function nextFixedCalendarLatticeDate(
  rule: Extract<RecurrenceRule, { readonly mode: "fixed_calendar" }>,
  bound: IsoDate,
  strict: boolean,
): Result<IsoDate, DomainError> {
  const passes = (candidate: IsoDate): boolean => (strict ? candidate > bound : candidate >= bound);

  switch (rule.unit) {
    case "day": {
      const anchorDay = isoDateToEpochDay(rule.anchor_date);
      const boundDay = isoDateToEpochDay(bound);
      const diff = boundDay - anchorDay;
      const k = diff < 0 ? 0 : Math.floor(diff / rule.interval);
      const candRes = isoDateFromEpochDay(anchorDay + k * rule.interval);
      if (!candRes.ok) {
        return candRes;
      }
      if (passes(candRes.value)) {
        return candRes;
      }
      return isoDateFromEpochDay(anchorDay + (k + 1) * rule.interval);
    }

    case "week": {
      const anchorWeekStart = mondayOfIsoWeekEpochDay(isoDateToEpochDay(rule.anchor_date));
      const boundWeekStart = mondayOfIsoWeekEpochDay(isoDateToEpochDay(bound));
      const weeksDiff = (boundWeekStart - anchorWeekStart) / 7;
      const k = weeksDiff < 0 ? 0 : Math.floor(weeksDiff / rule.interval);

      const weekStart = anchorWeekStart + k * rule.interval * 7;
      for (const weekday of rule.weekdays) {
        const candRes = isoDateFromEpochDay(weekStart + WEEKDAY_INDEX[weekday]);
        if (!candRes.ok) {
          return candRes;
        }
        if (passes(candRes.value)) {
          return candRes;
        }
      }

      const firstWeekday = rule.weekdays[0];
      if (firstWeekday === undefined) {
        return err({
          code: "INVALID_FIELD",
          message: "Recurrence weekdays must be non-empty.",
        });
      }
      const nextWeekStart = anchorWeekStart + (k + 1) * rule.interval * 7;
      return isoDateFromEpochDay(nextWeekStart + WEEKDAY_INDEX[firstWeekday]);
    }

    case "month": {
      const anchor = parseValidatedIsoDate(rule.anchor_date);
      const boundDate = parseValidatedIsoDate(bound);
      const anchorMonthIdx = anchor.year * 12 + (anchor.month - 1);
      const boundMonthIdx = boundDate.year * 12 + (boundDate.month - 1);
      const monthsDiff = boundMonthIdx - anchorMonthIdx;
      const k = monthsDiff < 0 ? 0 : Math.floor(monthsDiff / rule.interval);

      const candRes = clampDayFromMonthIdx(anchorMonthIdx + k * rule.interval, rule.day_of_month);
      if (!candRes.ok) {
        return candRes;
      }
      if (passes(candRes.value)) {
        return candRes;
      }
      return clampDayFromMonthIdx(anchorMonthIdx + (k + 1) * rule.interval, rule.day_of_month);
    }

    case "year": {
      const anchorYear = parseValidatedIsoDate(rule.anchor_date).year;
      const boundYear = parseValidatedIsoDate(bound).year;
      const yearsDiff = boundYear - anchorYear;
      const k = yearsDiff < 0 ? 0 : Math.floor(yearsDiff / rule.interval);

      const candRes = clampDay(anchorYear + k * rule.interval, rule.month, rule.day_of_month);
      if (!candRes.ok) {
        return candRes;
      }
      if (passes(candRes.value)) {
        return candRes;
      }
      return clampDay(anchorYear + (k + 1) * rule.interval, rule.month, rule.day_of_month);
    }
  }
}

export function computeInitialRecurrenceDate(
  draft: RecurrenceRuleDraft,
  today: IsoDate,
): Result<IsoDate, DomainError> {
  const todayRes = validateIsoDate(today);
  if (!todayRes.ok) {
    return todayRes;
  }
  const validToday = todayRes.value;

  const ruleRes = validateRuleInternal(draft, false, validToday);
  if (!ruleRes.ok) {
    return ruleRes;
  }
  const rule = ruleRes.value;

  if (rule.mode === "after_completion" || rule.unit === "day") {
    return ok(validToday);
  }

  switch (rule.unit) {
    case "week": {
      const todayEpoch = isoDateToEpochDay(validToday);
      const allowedIndices = new Set(rule.weekdays.map((wd) => WEEKDAY_INDEX[wd]));
      for (let offset = 0; offset < 7; offset += 1) {
        const candidateEpoch = todayEpoch + offset;
        if (allowedIndices.has(isoWeekdayIndex(candidateEpoch))) {
          return isoDateFromEpochDay(candidateEpoch);
        }
      }
      return err({ code: "INVALID_FIELD", message: "Recurrence weekdays must be non-empty." });
    }

    case "month": {
      const { year, month } = parseValidatedIsoDate(validToday);
      const thisMonthRes = clampDay(year, month, rule.day_of_month);
      if (!thisMonthRes.ok) {
        return thisMonthRes;
      }
      if (thisMonthRes.value >= validToday) {
        return thisMonthRes;
      }
      const nextMonthIdx = year * 12 + (month - 1) + 1;
      return clampDayFromMonthIdx(nextMonthIdx, rule.day_of_month);
    }

    case "year": {
      const { year } = parseValidatedIsoDate(validToday);
      const thisYearRes = clampDay(year, rule.month, rule.day_of_month);
      if (!thisYearRes.ok) {
        return thisYearRes;
      }
      if (thisYearRes.value >= validToday) {
        return thisYearRes;
      }
      return clampDay(year + 1, rule.month, rule.day_of_month);
    }
  }
}

export function computeResumeRecurrenceDate(
  rule: RecurrenceRule,
  today: IsoDate,
): Result<IsoDate, DomainError> {
  const todayRes = validateIsoDate(today);
  if (!todayRes.ok) {
    return todayRes;
  }
  const ruleRes = validateRecurrenceRule(rule);
  if (!ruleRes.ok) {
    return ruleRes;
  }
  if (ruleRes.value.mode === "after_completion") {
    return ok(todayRes.value);
  }
  return nextFixedCalendarLatticeDate(ruleRes.value, todayRes.value, false);
}

export function computeNextRecurrenceDate(
  rule: RecurrenceRule,
  input: NextRecurrenceInput,
): Result<IsoDate, DomainError> {
  const ruleRes = validateRecurrenceRule(rule);
  if (!ruleRes.ok) {
    return ruleRes;
  }
  const validRule = ruleRes.value;

  const actionDateRes = validateIsoDate(input.action_date);
  if (!actionDateRes.ok) {
    return actionDateRes;
  }
  const actionDate = actionDateRes.value;

  let scheduledDate: IsoDate | null = null;
  if (input.scheduled_date !== null) {
    const scheduledRes = validateIsoDate(input.scheduled_date);
    if (!scheduledRes.ok) {
      return scheduledRes;
    }
    scheduledDate = scheduledRes.value;
  }

  if (input.action !== "complete" && input.action !== "skip") {
    return err({
      code: "INVALID_FIELD",
      message: `Invalid recurrence action "${String(input.action)}".`,
    });
  }

  if (validRule.mode === "fixed_calendar") {
    const floor = scheduledDate !== null ? maxIsoDate(scheduledDate, actionDate) : actionDate;
    return nextFixedCalendarLatticeDate(validRule, floor, true);
  }

  // after_completion
  const anchor =
    input.action === "complete"
      ? actionDate
      : scheduledDate !== null
        ? maxIsoDate(scheduledDate, actionDate)
        : actionDate;

  switch (validRule.unit) {
    case "day":
      return isoDateFromEpochDay(isoDateToEpochDay(anchor) + validRule.interval);
    case "week":
      return isoDateFromEpochDay(isoDateToEpochDay(anchor) + validRule.interval * 7);
    case "month": {
      const { year, month, day } = parseValidatedIsoDate(anchor);
      const anchorMonthIdx = year * 12 + (month - 1);
      return clampDayFromMonthIdx(anchorMonthIdx + validRule.interval, day);
    }
    case "year": {
      const { year, month, day } = parseValidatedIsoDate(anchor);
      return clampDay(year + validRule.interval, month, day);
    }
  }
}

function formatOrdinal(day: number): string {
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) {
    return `${day}th`;
  }
  switch (day % 10) {
    case 1:
      return `${day}st`;
    case 2:
      return `${day}nd`;
    case 3:
      return `${day}rd`;
    default:
      return `${day}th`;
  }
}

function formatWeekdayList(weekdays: readonly RecurrenceWeekday[]): string {
  const labels = weekdays.map((wd) => WEEKDAY_LABELS[wd]);
  if (labels.length === 0) {
    return "";
  }
  if (labels.length === 1) {
    return labels[0] ?? "";
  }
  if (labels.length === 2) {
    return `${labels[0]} & ${labels[1]}`;
  }
  const last = labels[labels.length - 1];
  return `${labels.slice(0, -1).join(", ")} & ${last}`;
}

export function formatRecurrenceSummary(rule: RecurrenceRule): string {
  if (rule.mode === "after_completion") {
    if (rule.interval === 1) {
      switch (rule.unit) {
        case "day":
          return "Daily after done";
        case "week":
          return "Weekly after done";
        case "month":
          return "Monthly after done";
        case "year":
          return "Yearly after done";
      }
    }
    return `Every ${rule.interval} ${rule.unit}s after done`;
  }

  switch (rule.unit) {
    case "day":
      return rule.interval === 1 ? "Every day" : `Every ${rule.interval} days`;
    case "week": {
      const daysText = formatWeekdayList(rule.weekdays);
      return rule.interval === 1
        ? `Weekly on ${daysText}`
        : `Every ${rule.interval} weeks on ${daysText}`;
    }
    case "month": {
      const ordinal = formatOrdinal(rule.day_of_month);
      return rule.interval === 1
        ? `Monthly on the ${ordinal}`
        : `Every ${rule.interval} months on the ${ordinal}`;
    }
    case "year": {
      const monthLabel = MONTH_SHORT_LABELS[rule.month - 1] ?? String(rule.month);
      return rule.interval === 1
        ? `Yearly on ${monthLabel} ${rule.day_of_month}`
        : `Every ${rule.interval} years on ${monthLabel} ${rule.day_of_month}`;
    }
  }
}

export { buildRoutinesViewModel } from "./routinesViewModel";

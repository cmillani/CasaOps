import { addIsoDays as domainAddIsoDays, type IsoDate, parseIsoDateUtcMs } from "../../domain";

export type DateTone = "overdue" | "nudge" | "neutral" | "calendar" | "ready";

export interface FormattedRelativeDate {
  readonly text: string;
  readonly tone: DateTone;
  readonly diffDays: number;
}

const MS_PER_DAY = 86_400_000;
const MONTH_ABBRS = [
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
] as const;

interface ParsedIsoDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly utcMs: number;
}

function parseIsoDate(date: IsoDate): ParsedIsoDate {
  const utcMs = parseIsoDateUtcMs(date);
  if (utcMs === null) {
    throw new RangeError(`Invalid ISO date: "${date}"`);
  }
  return {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8, 10)),
    utcMs,
  };
}

export function diffIsoDays(date: IsoDate, today: IsoDate): number {
  const target = parseIsoDate(date);
  const reference = parseIsoDate(today);
  const diff = Math.round((target.utcMs - reference.utcMs) / MS_PER_DAY);
  return diff === 0 ? 0 : diff;
}

export function addIsoDays(date: IsoDate, days: number): IsoDate {
  if (!Number.isFinite(days)) {
    throw new RangeError("addIsoDays requires a finite number of days");
  }
  return domainAddIsoDays(date, Math.trunc(days));
}

export function getLocalIsoDate(now: Date = new Date()): IsoDate {
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatShortDate(date: IsoDate, referenceToday?: IsoDate): string {
  const targetUtc = parseIsoDateUtcMs(date);
  if (targetUtc === null) {
    return date;
  }
  const targetYear = Number(date.slice(0, 4));
  const targetMonth = Number(date.slice(5, 7));
  const targetDay = Number(date.slice(8, 10));
  const monthLabel = MONTH_ABBRS[targetMonth - 1];
  const base = `${monthLabel} ${targetDay}`;
  if (referenceToday === undefined) {
    return base;
  }
  const reference = parseIsoDate(referenceToday);
  return targetYear !== reference.year ? `${base}, ${targetYear}` : base;
}

export function formatCheckInDate(
  date: IsoDate,
  today: IsoDate,
  context: "waiting" | "do-now",
): FormattedRelativeDate {
  const diffDays = diffIsoDays(date, today);
  const shortDate = formatShortDate(date, today);
  const dueTone: DateTone = context === "waiting" ? "overdue" : "nudge";

  if (diffDays < 0) {
    return {
      text: `Overdue ${Math.abs(diffDays)}d · ${shortDate}`,
      tone: dueTone,
      diffDays,
    };
  }
  if (diffDays === 0) {
    return {
      text: `Due today · ${shortDate}`,
      tone: dueTone,
      diffDays: 0,
    };
  }
  if (diffDays === 1) {
    return {
      text: `Tomorrow · ${shortDate}`,
      tone: "neutral",
      diffDays: 1,
    };
  }
  return {
    text: `In ${diffDays}d · ${shortDate}`,
    tone: "neutral",
    diffDays,
  };
}

export function formatUnlockDate(date: IsoDate, today: IsoDate): FormattedRelativeDate {
  const diffDays = diffIsoDays(date, today);
  const shortDate = formatShortDate(date, today);

  if (diffDays <= 0) {
    return {
      text: `Unlock date reached · ${shortDate}`,
      tone: "ready",
      diffDays,
    };
  }
  if (diffDays === 1) {
    return {
      text: `Tomorrow · ${shortDate}`,
      tone: "calendar",
      diffDays: 1,
    };
  }
  return {
    text: `In ${diffDays} days · ${shortDate}`,
    tone: "calendar",
    diffDays,
  };
}

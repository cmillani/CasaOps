import { Repeat } from "lucide-react";
import type React from "react";
import { useId } from "react";
import {
  computeInitialRecurrenceDate,
  formatRecurrenceSummary,
  type IsoDate,
  type RecurrenceRule,
  type RecurrenceRuleDraft,
  type RecurrenceUnit,
  type RecurrenceWeekday,
  validateIsoDate,
} from "../../domain";
import { formatShortDate } from "../format/dates";
import styles from "./RecurrencePicker.module.css";

export interface RecurrencePickerProps {
  readonly value: RecurrenceRule | null;
  readonly scheduledDate: IsoDate | null;
  readonly today: IsoDate;
  readonly disabledReason?: string | null;
  readonly hideOffPreset?: boolean;
  readonly onChange: (nextRule: RecurrenceRule | null) => void;
}

const WEEKDAYS: readonly { readonly id: RecurrenceWeekday; readonly label: string }[] = [
  { id: "mon", label: "Mon" },
  { id: "tue", label: "Tue" },
  { id: "wed", label: "Wed" },
  { id: "thu", label: "Thu" },
  { id: "fri", label: "Fri" },
  { id: "sat", label: "Sat" },
  { id: "sun", label: "Sun" },
];

const MONTHS: readonly {
  readonly value: number;
  readonly label: string;
  readonly maxDays: number;
}[] = [
  { value: 1, label: "Jan", maxDays: 31 },
  { value: 2, label: "Feb", maxDays: 29 },
  { value: 3, label: "Mar", maxDays: 31 },
  { value: 4, label: "Apr", maxDays: 30 },
  { value: 5, label: "May", maxDays: 31 },
  { value: 6, label: "Jun", maxDays: 30 },
  { value: 7, label: "Jul", maxDays: 31 },
  { value: 8, label: "Aug", maxDays: 31 },
  { value: 9, label: "Sep", maxDays: 30 },
  { value: 10, label: "Oct", maxDays: 31 },
  { value: 11, label: "Nov", maxDays: 30 },
  { value: 12, label: "Dec", maxDays: 31 },
];

const INTERVAL_MAX: Readonly<Record<RecurrenceUnit, number>> = {
  day: 3650,
  week: 520,
  month: 120,
  year: 20,
};

const UNIT_OPTIONS: readonly { readonly value: RecurrenceUnit; readonly label: string }[] = [
  { value: "day", label: "Days" },
  { value: "week", label: "Weeks" },
  { value: "month", label: "Months" },
  { value: "year", label: "Years" },
];

function parseDateParts(iso: IsoDate): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly weekday: RecurrenceWeekday;
} {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  const day = Number(iso.slice(8, 10));
  const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const monFirstIdx = (utcDay + 6) % 7;
  const weekday = WEEKDAYS[monFirstIdx]?.id ?? "mon";
  return { year, month, day, weekday };
}

function clampInterval(value: number, unit: RecurrenceUnit): number {
  if (!Number.isFinite(value)) {
    return 1;
  }
  return Math.max(1, Math.min(Math.trunc(value), INTERVAL_MAX[unit]));
}

function getMaxDaysForMonth(month: number): number {
  return MONTHS[month - 1]?.maxDays ?? 31;
}

function resolveAnchorDate(
  draft: RecurrenceRuleDraft,
  scheduledDate: IsoDate | null,
  today: IsoDate,
): IsoDate {
  if (scheduledDate !== null && validateIsoDate(scheduledDate).ok) {
    return scheduledDate;
  }
  const computed = computeInitialRecurrenceDate(draft, today);
  return computed.ok ? computed.value : today;
}

function buildFixedCalendarRule(
  unit: RecurrenceUnit,
  interval: number,
  scheduledDate: IsoDate | null,
  today: IsoDate,
  existing?: RecurrenceRule | null,
): RecurrenceRule {
  const clamped = clampInterval(interval, unit);
  const referenceDate =
    scheduledDate !== null && validateIsoDate(scheduledDate).ok ? scheduledDate : today;
  const refParts = parseDateParts(referenceDate);

  switch (unit) {
    case "day": {
      const draft: RecurrenceRuleDraft = {
        mode: "fixed_calendar",
        interval: clamped,
        unit: "day",
      };
      return {
        ...draft,
        anchor_date: resolveAnchorDate(draft, scheduledDate, today),
      };
    }
    case "week": {
      const weekdays: readonly RecurrenceWeekday[] =
        existing?.mode === "fixed_calendar" && existing.unit === "week"
          ? existing.weekdays
          : [refParts.weekday];
      const draft: RecurrenceRuleDraft = {
        mode: "fixed_calendar",
        interval: clamped,
        unit: "week",
        weekdays,
      };
      return {
        ...draft,
        anchor_date: resolveAnchorDate(draft, scheduledDate, today),
      };
    }
    case "month": {
      const dayOfMonth =
        existing?.mode === "fixed_calendar" &&
        (existing.unit === "month" || existing.unit === "year")
          ? existing.day_of_month
          : refParts.day;
      const draft: RecurrenceRuleDraft = {
        mode: "fixed_calendar",
        interval: clamped,
        unit: "month",
        day_of_month: dayOfMonth,
      };
      return {
        ...draft,
        anchor_date: resolveAnchorDate(draft, scheduledDate, today),
      };
    }
    case "year": {
      const month =
        existing?.mode === "fixed_calendar" && existing.unit === "year"
          ? existing.month
          : refParts.month;
      const rawDay =
        existing?.mode === "fixed_calendar" &&
        (existing.unit === "year" || existing.unit === "month")
          ? existing.day_of_month
          : refParts.day;
      const dayOfMonth = Math.min(rawDay, getMaxDaysForMonth(month));
      const draft: RecurrenceRuleDraft = {
        mode: "fixed_calendar",
        interval: clamped,
        unit: "year",
        month,
        day_of_month: dayOfMonth,
      };
      return {
        ...draft,
        anchor_date: resolveAnchorDate(draft, scheduledDate, today),
      };
    }
  }
}

export function RecurrencePicker({
  value,
  scheduledDate,
  today,
  disabledReason = null,
  hideOffPreset = false,
  onChange,
}: RecurrencePickerProps): React.JSX.Element {
  const pickerId = useId();
  const intervalId = `${pickerId}-interval`;
  const unitId = `${pickerId}-unit`;
  const dayOfMonthId = `${pickerId}-dom`;
  const monthId = `${pickerId}-month`;
  const yearDayId = `${pickerId}-year-day`;

  const isDisabled = disabledReason !== null && disabledReason.trim() !== "";

  const isWeeklyPreset =
    value?.mode === "after_completion" && value.unit === "week" && value.interval === 1;
  const isMonthlyPreset =
    value?.mode === "after_completion" && value.unit === "month" && value.interval === 1;
  const isQuarterlyPreset =
    value?.mode === "after_completion" && value.unit === "month" && value.interval === 3;
  const isYearlyPreset =
    value?.mode === "fixed_calendar" && value.unit === "year" && value.interval === 1;

  const handleSelectMode = (mode: "after_completion" | "fixed_calendar") => {
    if (isDisabled || value === null || value.mode === mode) {
      return;
    }
    if (mode === "after_completion") {
      onChange({
        mode: "after_completion",
        interval: clampInterval(value.interval, value.unit),
        unit: value.unit,
      });
      return;
    }
    onChange(buildFixedCalendarRule(value.unit, value.interval, scheduledDate, today, value));
  };

  const handleChangeInterval = (nextRaw: number) => {
    if (isDisabled || value === null) {
      return;
    }
    const nextInterval = clampInterval(nextRaw, value.unit);
    if (nextInterval === value.interval) {
      return;
    }
    onChange({ ...value, interval: nextInterval });
  };

  const handleChangeUnit = (nextUnit: RecurrenceUnit) => {
    if (isDisabled || value === null || value.unit === nextUnit) {
      return;
    }
    if (value.mode === "after_completion") {
      onChange({
        mode: "after_completion",
        interval: clampInterval(value.interval, nextUnit),
        unit: nextUnit,
      });
      return;
    }
    onChange(buildFixedCalendarRule(nextUnit, value.interval, scheduledDate, today, value));
  };

  const handleToggleWeekday = (weekday: RecurrenceWeekday) => {
    if (isDisabled || value === null || value.mode !== "fixed_calendar" || value.unit !== "week") {
      return;
    }
    const hasWeekday = value.weekdays.includes(weekday);
    if (hasWeekday && value.weekdays.length <= 1) {
      return;
    }
    const nextSet = new Set<RecurrenceWeekday>(value.weekdays);
    if (hasWeekday) {
      nextSet.delete(weekday);
    } else {
      nextSet.add(weekday);
    }
    const orderedWeekdays = WEEKDAYS.map((item) => item.id).filter((id) => nextSet.has(id));
    const draft: RecurrenceRuleDraft = {
      mode: "fixed_calendar",
      interval: value.interval,
      unit: "week",
      weekdays: orderedWeekdays,
    };
    onChange({
      ...draft,
      anchor_date: resolveAnchorDate(draft, scheduledDate, today),
    });
  };

  const handleChangeMonthDay = (nextDay: number) => {
    if (isDisabled || value === null || value.mode !== "fixed_calendar" || value.unit !== "month") {
      return;
    }
    const clampedDay = Math.max(1, Math.min(31, Math.trunc(nextDay)));
    const draft: RecurrenceRuleDraft = {
      mode: "fixed_calendar",
      interval: value.interval,
      unit: "month",
      day_of_month: clampedDay,
    };
    onChange({
      ...draft,
      anchor_date: resolveAnchorDate(draft, scheduledDate, today),
    });
  };

  const handleChangeYearAnchor = (nextMonth: number, nextDay: number) => {
    if (isDisabled || value === null || value.mode !== "fixed_calendar" || value.unit !== "year") {
      return;
    }
    const clampedMonth = Math.max(1, Math.min(12, Math.trunc(nextMonth)));
    const maxDays = getMaxDaysForMonth(clampedMonth);
    const clampedDay = Math.max(1, Math.min(maxDays, Math.trunc(nextDay)));
    const draft: RecurrenceRuleDraft = {
      mode: "fixed_calendar",
      interval: value.interval,
      unit: "year",
      month: clampedMonth,
      day_of_month: clampedDay,
    };
    onChange({
      ...draft,
      anchor_date: resolveAnchorDate(draft, scheduledDate, today),
    });
  };

  const previewDate: IsoDate | null =
    value === null
      ? null
      : scheduledDate !== null && validateIsoDate(scheduledDate).ok
        ? scheduledDate
        : (() => {
            const res = computeInitialRecurrenceDate(value, today);
            return res.ok ? res.value : null;
          })();

  return (
    <div className={styles.container}>
      {isDisabled && disabledReason !== null ? (
        <p className={styles.disabledNotice} role="note">
          {disabledReason}
        </p>
      ) : null}

      <div className={styles.section}>
        <span className={styles.sectionLabel}>Quick presets</span>
        <div className={styles.presetRow}>
          {!hideOffPreset && (
            <button
              type="button"
              disabled={isDisabled}
              aria-pressed={value === null}
              className={`${styles.presetButton} ${value === null ? styles.presetButtonActive : ""}`}
              onClick={() => onChange(null)}
            >
              Off (One-time)
            </button>
          )}
          <button
            type="button"
            disabled={isDisabled}
            aria-pressed={isWeeklyPreset}
            className={`${styles.presetButton} ${isWeeklyPreset ? styles.presetButtonActive : ""}`}
            onClick={() => onChange({ mode: "after_completion", interval: 1, unit: "week" })}
          >
            Weekly (after done)
          </button>
          <button
            type="button"
            disabled={isDisabled}
            aria-pressed={isMonthlyPreset}
            className={`${styles.presetButton} ${isMonthlyPreset ? styles.presetButtonActive : ""}`}
            onClick={() => onChange({ mode: "after_completion", interval: 1, unit: "month" })}
          >
            Monthly (after done)
          </button>
          <button
            type="button"
            disabled={isDisabled}
            aria-pressed={isQuarterlyPreset}
            className={`${styles.presetButton} ${
              isQuarterlyPreset ? styles.presetButtonActive : ""
            }`}
            onClick={() => onChange({ mode: "after_completion", interval: 3, unit: "month" })}
          >
            Every 3 months (after done)
          </button>
          <button
            type="button"
            disabled={isDisabled}
            aria-pressed={isYearlyPreset}
            className={`${styles.presetButton} ${isYearlyPreset ? styles.presetButtonActive : ""}`}
            onClick={() => onChange(buildFixedCalendarRule("year", 1, scheduledDate, today))}
          >
            Yearly (fixed date)
          </button>
        </div>
      </div>

      {value !== null ? (
        <>
          <div className={styles.section}>
            <span className={styles.sectionLabel}>How should it repeat?</span>
            <fieldset className={styles.modeGroup} aria-label="Schedule type">
              <button
                type="button"
                disabled={isDisabled}
                aria-pressed={value.mode === "after_completion"}
                className={`${styles.modeButton} ${
                  value.mode === "after_completion" ? styles.modeButtonActive : ""
                }`}
                onClick={() => handleSelectMode("after_completion")}
              >
                <span className={styles.modeTitle}>After I finish it</span>
                <span className={styles.modeHelper}>
                  Counts forward from the day you mark it done (best for filters, lawn care,
                  descaling)
                </span>
              </button>
              <button
                type="button"
                disabled={isDisabled}
                aria-pressed={value.mode === "fixed_calendar"}
                className={`${styles.modeButton} ${
                  value.mode === "fixed_calendar" ? styles.modeButtonActive : ""
                }`}
                onClick={() => handleSelectMode("fixed_calendar")}
              >
                <span className={styles.modeTitle}>On a fixed schedule</span>
                <span className={styles.modeHelper}>
                  Stays anchored to specific calendar days (best for seasonal checks, monthly dates,
                  trash days)
                </span>
              </button>
            </fieldset>
          </div>

          <div className={styles.section}>
            <span className={styles.sectionLabel}>Frequency</span>
            <div className={styles.intervalRow}>
              <span className={styles.inlineText}>Every</span>
              <div className={styles.stepperGroup}>
                <button
                  type="button"
                  className={styles.stepperButton}
                  aria-label="Decrease repeat interval"
                  disabled={isDisabled || value.interval <= 1}
                  onClick={() => handleChangeInterval(value.interval - 1)}
                >
                  −
                </button>
                <input
                  id={intervalId}
                  type="number"
                  min={1}
                  max={INTERVAL_MAX[value.unit]}
                  aria-label="Repeat interval"
                  className={styles.numberInput}
                  disabled={isDisabled}
                  value={value.interval}
                  onChange={(event) => {
                    const parsed = Number.parseInt(event.target.value, 10);
                    if (!Number.isNaN(parsed)) {
                      handleChangeInterval(parsed);
                    }
                  }}
                />
                <button
                  type="button"
                  className={styles.stepperButton}
                  aria-label="Increase repeat interval"
                  disabled={isDisabled || value.interval >= INTERVAL_MAX[value.unit]}
                  onClick={() => handleChangeInterval(value.interval + 1)}
                >
                  +
                </button>
              </div>
              <select
                id={unitId}
                aria-label="Repeat unit"
                className={styles.select}
                disabled={isDisabled}
                value={value.unit}
                onChange={(event) => handleChangeUnit(event.target.value as RecurrenceUnit)}
              >
                {UNIT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {value.mode === "fixed_calendar" && value.unit === "week" ? (
            <div className={styles.section}>
              <span className={styles.sectionLabel}>On days</span>
              <fieldset className={styles.weekdayGrid} aria-label="Repeat weekdays">
                {WEEKDAYS.map((day) => {
                  const active = value.weekdays.includes(day.id);
                  return (
                    <button
                      key={day.id}
                      type="button"
                      disabled={isDisabled}
                      aria-pressed={active}
                      className={`${styles.weekdayButton} ${
                        active ? styles.weekdayButtonActive : ""
                      }`}
                      onClick={() => handleToggleWeekday(day.id)}
                    >
                      {day.label}
                    </button>
                  );
                })}
              </fieldset>
            </div>
          ) : null}

          {value.mode === "fixed_calendar" && value.unit === "month" ? (
            <div className={styles.section}>
              <label htmlFor={dayOfMonthId} className={styles.sectionLabel}>
                On day of month
              </label>
              <div className={styles.anchorRow}>
                <select
                  id={dayOfMonthId}
                  aria-label="Day of month"
                  className={styles.select}
                  disabled={isDisabled}
                  value={value.day_of_month}
                  onChange={(event) => handleChangeMonthDay(Number(event.target.value))}
                >
                  {Array.from({ length: 31 }, (_, idx) => idx + 1).map((dayNum) => (
                    <option key={dayNum} value={dayNum}>
                      Day {dayNum}
                    </option>
                  ))}
                </select>
              </div>
              {value.day_of_month >= 29 ? (
                <p className={styles.helperNote}>Uses the last day of shorter months</p>
              ) : null}
            </div>
          ) : null}

          {value.mode === "fixed_calendar" && value.unit === "year" ? (
            <div className={styles.section}>
              <span className={styles.sectionLabel}>On date</span>
              <div className={styles.anchorRow}>
                <select
                  id={monthId}
                  aria-label="Repeat month"
                  className={styles.select}
                  disabled={isDisabled}
                  value={value.month}
                  onChange={(event) =>
                    handleChangeYearAnchor(Number(event.target.value), value.day_of_month)
                  }
                >
                  {MONTHS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
                <select
                  id={yearDayId}
                  aria-label="Repeat day"
                  className={styles.select}
                  disabled={isDisabled}
                  value={value.day_of_month}
                  onChange={(event) =>
                    handleChangeYearAnchor(value.month, Number(event.target.value))
                  }
                >
                  {Array.from({ length: getMaxDaysForMonth(value.month) }, (_, idx) => idx + 1).map(
                    (dayNum) => (
                      <option key={dayNum} value={dayNum}>
                        {dayNum}
                      </option>
                    ),
                  )}
                </select>
              </div>
              {value.month === 2 && value.day_of_month === 29 ? (
                <p className={styles.helperNote}>Uses Feb 28 in non-leap years</p>
              ) : null}
            </div>
          ) : null}

          <div className={styles.previewBar} role="status">
            <Repeat size={15} aria-hidden="true" />
            <span className={styles.previewText}>
              {formatRecurrenceSummary(value)}
              {previewDate !== null
                ? ` · ${scheduledDate === null ? "First due" : "Next due"}: ${formatShortDate(previewDate, today)}`
                : ""}
            </span>
          </div>
        </>
      ) : null}
    </div>
  );
}

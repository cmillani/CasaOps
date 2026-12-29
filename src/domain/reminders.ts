import { computeScheduleConflict } from "./calendar";
import { compareIds, getOwnRecordValue, rankPriority } from "./graph";
import type {
  BrowserNotificationBatch,
  CalendarEntryKind,
  CalendarToggleBadge,
  CasaOpsGraph,
  DerivedGraphState,
  IsoDate,
  ReminderEvaluation,
  ReminderItem,
  ReminderPreferences,
  ReminderUrgency,
} from "./types";

export type {
  BrowserNotificationBatch,
  CalendarToggleBadge,
  ReminderEvaluation,
  ReminderItem,
  ReminderPreferences,
  ReminderUrgency,
} from "./types";

export const DEFAULT_REMINDER_PREFERENCES: ReminderPreferences = {
  browser_notifications_enabled: false,
  notify_scheduled: true,
  notify_follow_ups: true,
  notify_gate_unlocks: true,
  scheduled_lead_days: 1,
};

function daysFromCivil(year: number, month: number, day: number): number {
  const y = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(daysSinceEpoch: number): { year: number; month: number; day: number } {
  const shifted = daysSinceEpoch + 719468;
  const era = Math.floor(shifted / 146097);
  const doe = shifted - era * 146097;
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

function addIsoDays(date: IsoDate, deltaDays: number): IsoDate {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const next = civilFromDays(daysFromCivil(year, month, day) + deltaDays);
  const yyyy = String(next.year).padStart(4, "0");
  const mm = String(next.month).padStart(2, "0");
  const dd = String(next.day).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function rankUrgency(urgency: ReminderUrgency): number {
  switch (urgency) {
    case "overdue":
      return 0;
    case "today":
      return 1;
    case "tomorrow":
      return 2;
  }
}

function rankKind(kind: CalendarEntryKind): number {
  switch (kind) {
    case "scheduled":
      return 0;
    case "gate_unlock":
      return 1;
    case "follow_up":
      return 2;
  }
}

function compareTextInsensitive(a: string, b: string): number {
  const aLower = a.toLowerCase();
  const bLower = b.toLowerCase();
  if (aLower !== bLower) {
    return aLower < bLower ? -1 : 1;
  }
  return 0;
}

function compareReminderItems(a: ReminderItem, b: ReminderItem): number {
  const urgencyDiff = rankUrgency(a.urgency) - rankUrgency(b.urgency);
  if (urgencyDiff !== 0) {
    return urgencyDiff;
  }
  if (a.has_schedule_conflict !== b.has_schedule_conflict) {
    return a.has_schedule_conflict ? -1 : 1;
  }
  if (a.target_date !== b.target_date) {
    return a.target_date < b.target_date ? -1 : 1;
  }
  const kindDiff = rankKind(a.primary_kind) - rankKind(b.primary_kind);
  if (kindDiff !== 0) {
    return kindDiff;
  }
  const priorityDiff = rankPriority(a.effective_priority) - rankPriority(b.effective_priority);
  if (priorityDiff !== 0) {
    return priorityDiff;
  }
  return compareTextInsensitive(a.title, b.title) || compareIds(a.entity_id, b.entity_id);
}

function isKindEnabledForBrowser(
  kind: CalendarEntryKind,
  preferences: ReminderPreferences,
): boolean {
  switch (kind) {
    case "scheduled":
      return preferences.notify_scheduled;
    case "follow_up":
      return preferences.notify_follow_ups;
    case "gate_unlock":
      return preferences.notify_gate_unlocks;
  }
}

function buildCalendarToggleBadge(
  overdueCount: number,
  scheduleConflictCount: number,
  dueTodayCount: number,
): CalendarToggleBadge | null {
  if (overdueCount > 0) {
    return {
      text: `${overdueCount} overdue`,
      tone: "overdue",
      count: overdueCount,
    };
  }
  if (scheduleConflictCount > 0) {
    return {
      text: `${scheduleConflictCount} ${scheduleConflictCount === 1 ? "date clash" : "date clashes"}`,
      tone: "nudge",
      count: scheduleConflictCount,
    };
  }
  if (dueTodayCount > 0) {
    return {
      text: `${dueTodayCount} today`,
      tone: "calendar",
      count: dueTodayCount,
    };
  }
  return null;
}

function buildDigestHeadline(
  overdueCount: number,
  dueTodayCount: number,
  tomorrowScheduledCount: number,
): string | null {
  const parts: string[] = [];
  if (overdueCount > 0) {
    parts.push(`${overdueCount} overdue`);
  }
  if (dueTodayCount > 0) {
    parts.push(`${dueTodayCount} due today`);
  }
  if (tomorrowScheduledCount > 0) {
    parts.push(`${tomorrowScheduledCount} scheduled tomorrow`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function resolveUrgency(
  date: IsoDate,
  today: IsoDate,
  tomorrow: IsoDate,
  allowTomorrow: boolean,
): ReminderUrgency | null {
  if (date < today) {
    return "overdue";
  }
  if (date === today) {
    return "today";
  }
  if (allowTomorrow && date === tomorrow) {
    return "tomorrow";
  }
  return null;
}

function pushDateKind(
  byDate: Map<IsoDate, { urgency: ReminderUrgency; kinds: CalendarEntryKind[] }>,
  date: IsoDate,
  urgency: ReminderUrgency,
  kind: CalendarEntryKind,
): void {
  const existing = byDate.get(date);
  if (existing !== undefined) {
    existing.kinds.push(kind);
  } else {
    byDate.set(date, { urgency, kinds: [kind] });
  }
}

export function evaluateReminders(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  today: IsoDate,
  preferences?: ReminderPreferences,
): ReminderEvaluation {
  const prefs = preferences ?? DEFAULT_REMINDER_PREFERENCES;
  const tomorrow = addIsoDays(today, 1);
  const allowTomorrowScheduled = prefs.scheduled_lead_days === 1;

  const inAppItems: ReminderItem[] = [];
  let scheduleConflictCount = 0;

  for (const task of Object.values(graph.tasks)) {
    const derivedTask = getOwnRecordValue(derived.tasks, task.id);
    if (
      derivedTask === undefined ||
      (task.status !== "todo" && task.status !== "in_progress") ||
      derivedTask.is_effectively_deferred
    ) {
      continue;
    }

    const hasConflict =
      task.scheduled_date !== null && computeScheduleConflict(graph, derived, task.id) !== null;
    if (hasConflict) {
      scheduleConflictCount += 1;
    }

    const cuesByDate = new Map<IsoDate, { urgency: ReminderUrgency; kinds: CalendarEntryKind[] }>();
    if (task.scheduled_date !== null) {
      const urgency = resolveUrgency(task.scheduled_date, today, tomorrow, allowTomorrowScheduled);
      if (urgency !== null) {
        pushDateKind(cuesByDate, task.scheduled_date, urgency, "scheduled");
      }
    }
    if (task.follow_up_date !== null) {
      const urgency = resolveUrgency(task.follow_up_date, today, tomorrow, false);
      if (urgency !== null) {
        pushDateKind(cuesByDate, task.follow_up_date, urgency, "follow_up");
      }
    }

    for (const [targetDate, entry] of cuesByDate.entries()) {
      const kinds = [...entry.kinds].sort((a, b) => rankKind(a) - rankKind(b));
      const primaryKind = kinds[0];
      if (primaryKind === undefined) {
        continue;
      }
      inAppItems.push({
        dedupe_key: `${task.id}:${targetDate}:${today}`,
        entity_id: task.id,
        entity_type: "task",
        primary_kind: primaryKind,
        kinds,
        target_date: targetDate,
        urgency: entry.urgency,
        title: task.title,
        effective_priority: derivedTask.effective_priority,
        has_schedule_conflict: hasConflict && kinds.includes("scheduled"),
      });
    }
  }

  for (const gate of Object.values(graph.gates)) {
    const derivedGate = getOwnRecordValue(derived.gates, gate.id);
    if (derivedGate === undefined || gate.status !== "locked") {
      continue;
    }

    const cuesByDate = new Map<IsoDate, { urgency: ReminderUrgency; kinds: CalendarEntryKind[] }>();
    if (gate.unlock_date !== null) {
      const urgency = resolveUrgency(gate.unlock_date, today, tomorrow, false);
      if (urgency !== null) {
        pushDateKind(cuesByDate, gate.unlock_date, urgency, "gate_unlock");
      }
    }
    if (gate.follow_up_date !== null) {
      const urgency = resolveUrgency(gate.follow_up_date, today, tomorrow, false);
      if (urgency !== null) {
        pushDateKind(cuesByDate, gate.follow_up_date, urgency, "follow_up");
      }
    }

    for (const [targetDate, entry] of cuesByDate.entries()) {
      const kinds = [...entry.kinds].sort((a, b) => rankKind(a) - rankKind(b));
      const primaryKind = kinds[0];
      if (primaryKind === undefined) {
        continue;
      }
      inAppItems.push({
        dedupe_key: `${gate.id}:${targetDate}:${today}`,
        entity_id: gate.id,
        entity_type: "gate",
        primary_kind: primaryKind,
        kinds,
        target_date: targetDate,
        urgency: entry.urgency,
        title: gate.title,
        effective_priority: derivedGate.effective_priority,
        has_schedule_conflict: false,
      });
    }
  }

  inAppItems.sort(compareReminderItems);

  const browserNotificationItems = inAppItems.filter((item) =>
    item.kinds.some((kind) => isKindEnabledForBrowser(kind, prefs)),
  );

  let overdueCount = 0;
  let dueTodayCount = 0;
  let tomorrowScheduledCount = 0;
  for (const item of inAppItems) {
    if (item.urgency === "overdue") {
      overdueCount += 1;
    } else if (item.urgency === "today") {
      dueTodayCount += 1;
    } else {
      tomorrowScheduledCount += 1;
    }
  }

  return {
    today,
    in_app_items: inAppItems,
    browser_notification_items: browserNotificationItems,
    overdue_count: overdueCount,
    due_today_count: dueTodayCount,
    tomorrow_scheduled_count: tomorrowScheduledCount,
    schedule_conflict_count: scheduleConflictCount,
    app_badge_count: overdueCount + dueTodayCount,
    calendar_toggle_badge: buildCalendarToggleBadge(
      overdueCount,
      scheduleConflictCount,
      dueTodayCount,
    ),
    digest_headline: buildDigestHeadline(overdueCount, dueTodayCount, tomorrowScheduledCount),
  };
}

function buildSummaryBody(overdueCount: number, todayCount: number, tomorrowCount: number): string {
  const attentionCount = overdueCount + todayCount;
  if (attentionCount === 0) {
    return `${tomorrowCount} items scheduled tomorrow`;
  }

  const breakdownParts: string[] = [];
  if (overdueCount > 0) {
    breakdownParts.push(`${overdueCount} overdue`);
  }
  if (todayCount > 0) {
    breakdownParts.push(`${todayCount} today`);
  }

  const attentionLabel =
    attentionCount === 1
      ? `1 item needs attention (${breakdownParts.join(", ")})`
      : `${attentionCount} items need attention (${breakdownParts.join(", ")})`;

  if (tomorrowCount > 0) {
    return `${attentionLabel} + ${tomorrowCount} scheduled tomorrow`;
  }
  return attentionLabel;
}

export function buildBrowserNotificationBatch(
  browserNotificationItems: readonly ReminderItem[],
  notifiedKeysForToday: readonly string[] | ReadonlySet<string>,
): BrowserNotificationBatch {
  const notifiedSet: ReadonlySet<string> = new Set<string>(notifiedKeysForToday);

  const seenKeys = new Set<string>();
  const unnotified: ReminderItem[] = [];
  for (const item of browserNotificationItems) {
    if (notifiedSet.has(item.dedupe_key) || seenKeys.has(item.dedupe_key)) {
      continue;
    }
    seenKeys.add(item.dedupe_key);
    unnotified.push(item);
  }

  if (unnotified.length === 0) {
    return {
      mode: "none",
      items: [],
      summary_title: null,
      summary_body: null,
    };
  }

  if (unnotified.length <= 2) {
    return {
      mode: "individual",
      items: unnotified,
      summary_title: null,
      summary_body: null,
    };
  }

  let overdueCount = 0;
  let todayCount = 0;
  let tomorrowCount = 0;
  for (const item of unnotified) {
    if (item.urgency === "overdue") {
      overdueCount += 1;
    } else if (item.urgency === "today") {
      todayCount += 1;
    } else {
      tomorrowCount += 1;
    }
  }

  return {
    mode: "summary",
    items: unnotified,
    summary_title: tomorrowCount > 0 ? "CasaOps — Upcoming Schedule" : "CasaOps — Today's Schedule",
    summary_body: buildSummaryBody(overdueCount, todayCount, tomorrowCount),
  };
}

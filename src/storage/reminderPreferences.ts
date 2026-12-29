import type { IsoDate, ReminderPreferences } from "../domain/types";

export const REMINDER_PREFS_STORAGE_KEY = "casaops.ui.reminderPrefs.v1";
export const REMINDER_LEDGER_STORAGE_KEY = "casaops.ui.reminderLedger.v1";

export interface ReminderDailyLedger {
  readonly date: IsoDate;
  readonly notified_keys: readonly string[];
  readonly banner_dismissed: boolean;
}

export const DEFAULT_LOCAL_REMINDER_PREFERENCES: ReminderPreferences = {
  browser_notifications_enabled: false,
  notify_scheduled: true,
  notify_follow_ups: true,
  notify_gate_unlocks: true,
  scheduled_lead_days: 1,
};

type StorageLike =
  Pick<Storage, "getItem"> | Pick<Storage, "setItem"> | Pick<Storage, "removeItem">;

const fallbackPrefsByStorage = new WeakMap<object, ReminderPreferences>();
const fallbackLedgerByStorage = new WeakMap<object, ReminderDailyLedger>();

let nullStorageFallbackPrefs: ReminderPreferences | null = null;
let nullStorageFallbackLedger: ReminderDailyLedger | null = null;

function resolveDefaultStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage === "undefined") {
      return null;
    }
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function resolveStorage<T extends StorageLike>(storage: T | null | undefined): T | Storage | null {
  if (storage === null) {
    return null;
  }
  if (storage !== undefined) {
    return storage;
  }
  return resolveDefaultStorage();
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizePreferences(value: unknown): ReminderPreferences {
  if (!isPlainRecord(value)) {
    return { ...DEFAULT_LOCAL_REMINDER_PREFERENCES };
  }
  return {
    browser_notifications_enabled:
      typeof value.browser_notifications_enabled === "boolean"
        ? value.browser_notifications_enabled
        : DEFAULT_LOCAL_REMINDER_PREFERENCES.browser_notifications_enabled,
    notify_scheduled:
      typeof value.notify_scheduled === "boolean"
        ? value.notify_scheduled
        : DEFAULT_LOCAL_REMINDER_PREFERENCES.notify_scheduled,
    notify_follow_ups:
      typeof value.notify_follow_ups === "boolean"
        ? value.notify_follow_ups
        : DEFAULT_LOCAL_REMINDER_PREFERENCES.notify_follow_ups,
    notify_gate_unlocks:
      typeof value.notify_gate_unlocks === "boolean"
        ? value.notify_gate_unlocks
        : DEFAULT_LOCAL_REMINDER_PREFERENCES.notify_gate_unlocks,
    scheduled_lead_days:
      value.scheduled_lead_days === 0 || value.scheduled_lead_days === 1
        ? value.scheduled_lead_days
        : DEFAULT_LOCAL_REMINDER_PREFERENCES.scheduled_lead_days,
  };
}

function createEmptyLedger(today: IsoDate): ReminderDailyLedger {
  return {
    date: today,
    notified_keys: [],
    banner_dismissed: false,
  };
}

function deduplicateKeys(keys: readonly unknown[]): readonly string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of keys) {
    if (typeof item === "string" && item.length > 0 && !seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

function parseLedger(value: unknown): ReminderDailyLedger | null {
  if (!isPlainRecord(value)) {
    return null;
  }
  if (typeof value.date !== "string" || value.date.length === 0) {
    return null;
  }
  if (!Array.isArray(value.notified_keys)) {
    return null;
  }
  if (typeof value.banner_dismissed !== "boolean") {
    return null;
  }
  return {
    date: value.date,
    notified_keys: deduplicateKeys(value.notified_keys),
    banner_dismissed: value.banner_dismissed,
  };
}

export function readReminderPreferences(
  storage?: Pick<Storage, "getItem"> | null,
): ReminderPreferences {
  const target = resolveStorage(storage);
  if (target === null) {
    return nullStorageFallbackPrefs
      ? { ...nullStorageFallbackPrefs }
      : { ...DEFAULT_LOCAL_REMINDER_PREFERENCES };
  }

  try {
    const raw = target.getItem(REMINDER_PREFS_STORAGE_KEY);
    if (raw === null) {
      const fallback = fallbackPrefsByStorage.get(target);
      return fallback ? { ...fallback } : { ...DEFAULT_LOCAL_REMINDER_PREFERENCES };
    }
    const parsed: unknown = JSON.parse(raw);
    return normalizePreferences(parsed);
  } catch {
    const fallback = fallbackPrefsByStorage.get(target);
    return fallback ? { ...fallback } : { ...DEFAULT_LOCAL_REMINDER_PREFERENCES };
  }
}

export function writeReminderPreferences(
  prefs: ReminderPreferences,
  storage?: Pick<Storage, "setItem"> | null,
): void {
  const normalized = normalizePreferences(prefs);
  const target = resolveStorage(storage);
  if (target === null) {
    nullStorageFallbackPrefs = normalized;
    return;
  }

  try {
    target.setItem(REMINDER_PREFS_STORAGE_KEY, JSON.stringify(normalized));
    fallbackPrefsByStorage.delete(target);
  } catch {
    fallbackPrefsByStorage.set(target, normalized);
  }
}

export function readReminderLedger(
  today: IsoDate,
  storage?: Pick<Storage, "getItem" | "setItem"> | null,
): ReminderDailyLedger {
  const target = resolveStorage(storage);
  if (target === null) {
    if (nullStorageFallbackLedger !== null && nullStorageFallbackLedger.date === today) {
      return {
        date: nullStorageFallbackLedger.date,
        notified_keys: [...nullStorageFallbackLedger.notified_keys],
        banner_dismissed: nullStorageFallbackLedger.banner_dismissed,
      };
    }
    const reset = createEmptyLedger(today);
    nullStorageFallbackLedger = reset;
    return reset;
  }

  let raw: string | null = null;
  let readFailed = false;
  try {
    raw = target.getItem(REMINDER_LEDGER_STORAGE_KEY);
  } catch {
    readFailed = true;
  }

  if (readFailed || raw === null) {
    const fallback = fallbackLedgerByStorage.get(target);
    if (fallback !== undefined) {
      if (fallback.date === today) {
        return {
          date: fallback.date,
          notified_keys: [...fallback.notified_keys],
          banner_dismissed: fallback.banner_dismissed,
        };
      }
      const reset = createEmptyLedger(today);
      fallbackLedgerByStorage.set(target, reset);
      return reset;
    }
    return createEmptyLedger(today);
  }

  let parsed: ReminderDailyLedger | null = null;
  try {
    parsed = parseLedger(JSON.parse(raw));
  } catch {
    parsed = null;
  }

  if (parsed === null || parsed.date !== today) {
    const reset = createEmptyLedger(today);
    writeReminderLedger(reset, target);
    return reset;
  }

  return parsed;
}

export function writeReminderLedger(
  ledger: ReminderDailyLedger,
  storage?: Pick<Storage, "setItem"> | null,
): void {
  const normalized: ReminderDailyLedger = {
    date: ledger.date,
    notified_keys: deduplicateKeys(ledger.notified_keys),
    banner_dismissed: Boolean(ledger.banner_dismissed),
  };
  const target = resolveStorage(storage);
  if (target === null) {
    nullStorageFallbackLedger = normalized;
    return;
  }

  try {
    target.setItem(REMINDER_LEDGER_STORAGE_KEY, JSON.stringify(normalized));
    fallbackLedgerByStorage.delete(target);
  } catch {
    fallbackLedgerByStorage.set(target, normalized);
  }
}

export function clearReminderLedger(storage?: Pick<Storage, "removeItem"> | null): void {
  const target = resolveStorage(storage);
  if (target === null) {
    nullStorageFallbackLedger = null;
    return;
  }

  fallbackLedgerByStorage.delete(target);
  try {
    target.removeItem(REMINDER_LEDGER_STORAGE_KEY);
  } catch {
    // Ignore private-browsing / restricted storage errors.
  }
}

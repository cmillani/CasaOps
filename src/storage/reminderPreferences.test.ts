import { describe, expect, it, vi } from "vitest";
import type { ReminderPreferences } from "../domain/types";
import {
  clearReminderLedger,
  DEFAULT_LOCAL_REMINDER_PREFERENCES,
  REMINDER_LEDGER_STORAGE_KEY,
  REMINDER_PREFS_STORAGE_KEY,
  type ReminderDailyLedger,
  readReminderLedger,
  readReminderPreferences,
  writeReminderLedger,
  writeReminderPreferences,
} from "./reminderPreferences";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe("reminderPreferences storage (AC-7)", () => {
  it("returns default preferences when storage is empty", () => {
    const storage = createMemoryStorage();
    expect(readReminderPreferences(storage)).toEqual(DEFAULT_LOCAL_REMINDER_PREFERENCES);
  });

  it("round-trips reminder preferences under the versioned localStorage key", () => {
    const storage = createMemoryStorage();
    const custom: ReminderPreferences = {
      browser_notifications_enabled: true,
      notify_scheduled: false,
      notify_follow_ups: true,
      notify_gate_unlocks: false,
      scheduled_lead_days: 0,
    };

    writeReminderPreferences(custom, storage);
    expect(storage.getItem(REMINDER_PREFS_STORAGE_KEY)).not.toBeNull();
    expect(readReminderPreferences(storage)).toEqual(custom);
  });

  it("falls back safely to defaults on corrupt JSON or invalid preference field types", () => {
    const storage = createMemoryStorage();
    storage.setItem(REMINDER_PREFS_STORAGE_KEY, "{not-valid-json");
    expect(readReminderPreferences(storage)).toEqual(DEFAULT_LOCAL_REMINDER_PREFERENCES);

    storage.setItem(
      REMINDER_PREFS_STORAGE_KEY,
      JSON.stringify({
        browser_notifications_enabled: "yes",
        notify_scheduled: false,
        notify_follow_ups: 123,
        notify_gate_unlocks: false,
        scheduled_lead_days: 7,
      }),
    );
    expect(readReminderPreferences(storage)).toEqual({
      browser_notifications_enabled: false,
      notify_scheduled: false,
      notify_follow_ups: true,
      notify_gate_unlocks: false,
      scheduled_lead_days: 1,
    });
  });

  it("falls back cleanly to in-memory storage when localStorage throws", () => {
    const throwingStorage = {
      getItem: vi.fn(() => {
        throw new Error("SecurityError: blocked");
      }),
      setItem: vi.fn(() => {
        throw new Error("QuotaExceededError");
      }),
      removeItem: vi.fn(() => {
        throw new Error("SecurityError: blocked");
      }),
    };

    expect(readReminderPreferences(throwingStorage)).toEqual(DEFAULT_LOCAL_REMINDER_PREFERENCES);

    const updated: ReminderPreferences = {
      ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
      browser_notifications_enabled: true,
      scheduled_lead_days: 0,
    };
    expect(() => writeReminderPreferences(updated, throwingStorage)).not.toThrow();
    expect(readReminderPreferences(throwingStorage)).toEqual(updated);

    const ledger: ReminderDailyLedger = {
      date: "2026-05-10",
      notified_keys: ["task-1:2026-05-10:2026-05-10"],
      banner_dismissed: true,
    };
    expect(() => writeReminderLedger(ledger, throwingStorage)).not.toThrow();
    expect(readReminderLedger("2026-05-10", throwingStorage)).toEqual(ledger);

    // Date rollover resets in-memory fallback ledger automatically
    expect(readReminderLedger("2026-05-11", throwingStorage)).toEqual({
      date: "2026-05-11",
      notified_keys: [],
      banner_dismissed: false,
    });

    // Clear ledger works without throwing and preserves preferences
    expect(() => clearReminderLedger(throwingStorage)).not.toThrow();
    expect(readReminderPreferences(throwingStorage)).toEqual(updated);
  });

  it("handles explicit null storage using in-memory fallback", () => {
    clearReminderLedger(null);
    const prefs: ReminderPreferences = {
      ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
      notify_follow_ups: false,
    };
    writeReminderPreferences(prefs, null);
    expect(readReminderPreferences(null)).toEqual(prefs);

    writeReminderLedger(
      { date: "2026-05-12", notified_keys: ["k1"], banner_dismissed: true },
      null,
    );
    expect(readReminderLedger("2026-05-12", null)).toEqual({
      date: "2026-05-12",
      notified_keys: ["k1"],
      banner_dismissed: true,
    });

    clearReminderLedger(null);
    expect(readReminderLedger("2026-05-12", null)).toEqual({
      date: "2026-05-12",
      notified_keys: [],
      banner_dismissed: false,
    });
    expect(readReminderPreferences(null)).toEqual(prefs);
  });

  it("round-trips the daily ledger and auto-resets when stored.date differs from today", () => {
    const storage = createMemoryStorage();
    const yesterdayLedger: ReminderDailyLedger = {
      date: "2026-05-09",
      notified_keys: ["task-a:2026-05-09:2026-05-09", "task-b:2026-05-09:2026-05-09"],
      banner_dismissed: true,
    };

    writeReminderLedger(yesterdayLedger, storage);
    expect(readReminderLedger("2026-05-09", storage)).toEqual(yesterdayLedger);

    // Midnight rollover -> auto-resets and writes reset ledger back to storage
    const resetLedger = readReminderLedger("2026-05-10", storage);
    expect(resetLedger).toEqual({
      date: "2026-05-10",
      notified_keys: [],
      banner_dismissed: false,
    });
    expect(JSON.parse(storage.getItem(REMINDER_LEDGER_STORAGE_KEY) ?? "null")).toEqual(resetLedger);
  });

  it("deduplicates notified_keys and recovers from corrupt ledger JSON", () => {
    const storage = createMemoryStorage();
    storage.setItem(REMINDER_LEDGER_STORAGE_KEY, "corrupt{{{");
    expect(readReminderLedger("2026-05-10", storage)).toEqual({
      date: "2026-05-10",
      notified_keys: [],
      banner_dismissed: false,
    });

    storage.setItem(
      REMINDER_LEDGER_STORAGE_KEY,
      JSON.stringify({
        date: "2026-05-10",
        notified_keys: ["key-1", 42, "key-1", "key-2"],
        banner_dismissed: true,
      }),
    );
    expect(readReminderLedger("2026-05-10", storage)).toEqual({
      date: "2026-05-10",
      notified_keys: ["key-1", "key-2"],
      banner_dismissed: true,
    });
  });

  it("clearReminderLedger clears ONLY the ledger key and preserves reminder preferences", () => {
    const storage = createMemoryStorage();
    const prefs: ReminderPreferences = {
      browser_notifications_enabled: true,
      notify_scheduled: true,
      notify_follow_ups: false,
      notify_gate_unlocks: true,
      scheduled_lead_days: 0,
    };
    writeReminderPreferences(prefs, storage);
    writeReminderLedger(
      {
        date: "2026-05-10",
        notified_keys: ["task-1:2026-05-10:2026-05-10"],
        banner_dismissed: true,
      },
      storage,
    );

    clearReminderLedger(storage);

    expect(storage.getItem(REMINDER_LEDGER_STORAGE_KEY)).toBeNull();
    expect(readReminderLedger("2026-05-10", storage)).toEqual({
      date: "2026-05-10",
      notified_keys: [],
      banner_dismissed: false,
    });
    expect(readReminderPreferences(storage)).toEqual(prefs);
  });

  it("uses global localStorage by default when no storage argument is passed", () => {
    window.localStorage.removeItem(REMINDER_PREFS_STORAGE_KEY);
    window.localStorage.removeItem(REMINDER_LEDGER_STORAGE_KEY);

    const custom: ReminderPreferences = {
      ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
      scheduled_lead_days: 0,
    };
    writeReminderPreferences(custom);
    expect(readReminderPreferences()).toEqual(custom);

    writeReminderLedger({
      date: "2026-05-15",
      notified_keys: ["gate-1:2026-05-15:2026-05-15"],
      banner_dismissed: true,
    });
    expect(readReminderLedger("2026-05-15")).toEqual({
      date: "2026-05-15",
      notified_keys: ["gate-1:2026-05-15:2026-05-15"],
      banner_dismissed: true,
    });

    clearReminderLedger();
    expect(readReminderLedger("2026-05-15")).toEqual({
      date: "2026-05-15",
      notified_keys: [],
      banner_dismissed: false,
    });
    expect(readReminderPreferences()).toEqual(custom);
    window.localStorage.removeItem(REMINDER_PREFS_STORAGE_KEY);
  });

  it("retains in-memory fallback when setItem throws while getItem returns null", () => {
    const quotaStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(() => {
        throw new Error("QuotaExceededError");
      }),
      removeItem: vi.fn(),
    };

    const custom: ReminderPreferences = {
      ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
      notify_gate_unlocks: false,
    };
    writeReminderPreferences(custom, quotaStorage);
    expect(readReminderPreferences(quotaStorage)).toEqual(custom);

    writeReminderLedger(
      { date: "2026-05-15", notified_keys: ["k-a"], banner_dismissed: false },
      quotaStorage,
    );
    expect(readReminderLedger("2026-05-15", quotaStorage)).toEqual({
      date: "2026-05-15",
      notified_keys: ["k-a"],
      banner_dismissed: false,
    });
  });

  it("returns updated in-memory fallback instead of stale pre-populated JSON when setItem throws QuotaExceededError", () => {
    const baseStorage = createMemoryStorage();
    const initialPrefs: ReminderPreferences = {
      ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
      browser_notifications_enabled: false,
      scheduled_lead_days: 1,
    };
    const initialLedger: ReminderDailyLedger = {
      date: "2026-05-15",
      notified_keys: ["old-key"],
      banner_dismissed: false,
    };
    writeReminderPreferences(initialPrefs, baseStorage);
    writeReminderLedger(initialLedger, baseStorage);

    // Simulate storage hitting quota on subsequent writes while reads still return old JSON
    const quotaExceededStorage = {
      getItem: (key: string) => baseStorage.getItem(key),
      setItem: vi.fn(() => {
        throw new Error("QuotaExceededError");
      }),
      removeItem: (key: string) => baseStorage.removeItem(key),
    };

    const updatedPrefs: ReminderPreferences = {
      ...initialPrefs,
      browser_notifications_enabled: true,
      scheduled_lead_days: 0,
    };
    writeReminderPreferences(updatedPrefs, quotaExceededStorage);
    expect(readReminderPreferences(quotaExceededStorage)).toEqual(updatedPrefs);

    const updatedLedger: ReminderDailyLedger = {
      date: "2026-05-15",
      notified_keys: ["old-key", "new-key"],
      banner_dismissed: true,
    };
    writeReminderLedger(updatedLedger, quotaExceededStorage);
    expect(readReminderLedger("2026-05-15", quotaExceededStorage)).toEqual(updatedLedger);

    // Date rollover still resets the in-memory fallback ledger cleanly
    expect(readReminderLedger("2026-05-16", quotaExceededStorage)).toEqual({
      date: "2026-05-16",
      notified_keys: [],
      banner_dismissed: false,
    });
  });
});

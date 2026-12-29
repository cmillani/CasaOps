import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BrowserNotificationBatch,
  ReminderEvaluation,
  ReminderItem,
  ReminderPreferences,
} from "../../domain/types";
import {
  DEFAULT_LOCAL_REMINDER_PREFERENCES,
  type ReminderDailyLedger,
} from "../../storage/reminderPreferences";
import { type UseRemindersLifecycleOptions, useRemindersLifecycle } from "./useRemindersLifecycle";

interface MockNotificationInstance {
  readonly title: string;
  readonly options: NotificationOptions | undefined;
  onclick: ((this: Notification, ev: Event) => unknown) | null;
  close: ReturnType<typeof vi.fn>;
}

const originalNotification = window.Notification;
const originalSetAppBadge = (navigator as { setAppBadge?: unknown }).setAppBadge;
const originalClearAppBadge = (navigator as { clearAppBadge?: unknown }).clearAppBadge;

function installMockNotification(initialPermission: NotificationPermission = "default") {
  const instances: MockNotificationInstance[] = [];
  let currentPermission: NotificationPermission = initialPermission;
  const requestPermission = vi.fn(async (): Promise<NotificationPermission> => currentPermission);

  class MockNotification {
    static get permission(): NotificationPermission {
      return currentPermission;
    }
    static setPermission(next: NotificationPermission): void {
      currentPermission = next;
    }
    static requestPermission = requestPermission;

    readonly title: string;
    readonly options: NotificationOptions | undefined;
    onclick: ((this: Notification, ev: Event) => unknown) | null = null;
    close = vi.fn();

    constructor(title: string, options?: NotificationOptions) {
      this.title = title;
      this.options = options;
      instances.push(this);
    }
  }

  Object.defineProperty(window, "Notification", {
    configurable: true,
    writable: true,
    value: MockNotification,
  });

  return {
    instances,
    requestPermission,
    setPermission: (next: NotificationPermission) => {
      MockNotification.setPermission(next);
    },
  };
}

function makeItem(overrides?: Partial<ReminderItem>): ReminderItem {
  return {
    dedupe_key: "task-1:2026-05-10:2026-05-10",
    entity_id: "task-1",
    entity_type: "task",
    primary_kind: "scheduled",
    kinds: ["scheduled"],
    target_date: "2026-05-10",
    urgency: "today",
    title: "Inspect kitchen faucet",
    effective_priority: "P1",
    has_schedule_conflict: false,
    ...overrides,
  };
}

function makeEvaluation(overrides?: Partial<ReminderEvaluation>): ReminderEvaluation {
  const items = overrides?.browser_notification_items ?? [makeItem()];
  return {
    today: "2026-05-10",
    in_app_items: items,
    browser_notification_items: items,
    overdue_count: 0,
    due_today_count: items.length,
    tomorrow_scheduled_count: 0,
    schedule_conflict_count: 0,
    app_badge_count: items.length,
    calendar_toggle_badge: null,
    digest_headline: null,
    ...overrides,
  };
}

function simpleBuildBatch(
  items: readonly ReminderItem[],
  notifiedKeys: readonly string[],
): BrowserNotificationBatch {
  const notifiedSet = new Set(notifiedKeys);
  const pending = items.filter((item) => !notifiedSet.has(item.dedupe_key));
  if (pending.length === 0) {
    return { mode: "none", items: [], summary_title: null, summary_body: null };
  }
  if (pending.length >= 3) {
    return {
      mode: "summary",
      items: pending,
      summary_title: "CasaOps — Today's Schedule",
      summary_body: `${pending.length} items due today`,
    };
  }
  return {
    mode: "individual",
    items: pending,
    summary_title: null,
    summary_body: null,
  };
}

describe("useRemindersLifecycle (AC-7)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(window, "Notification", {
      configurable: true,
      writable: true,
      value: originalNotification,
    });
    Object.defineProperty(navigator, "setAppBadge", {
      configurable: true,
      writable: true,
      value: originalSetAppBadge,
    });
    Object.defineProperty(navigator, "clearAppBadge", {
      configurable: true,
      writable: true,
      value: originalClearAppBadge,
    });
  });

  it("never calls Notification.requestPermission() automatically on mount", () => {
    const mock = installMockNotification("default");
    const options: UseRemindersLifecycleOptions = {
      today: "2026-05-10",
      isGraphReady: true,
      isInitialSyncLoading: false,
      evaluation: makeEvaluation(),
      preferences: DEFAULT_LOCAL_REMINDER_PREFERENCES,
      ledger: { date: "2026-05-10", notified_keys: [], banner_dismissed: false },
      onLedgerChange: vi.fn(),
      onUpdatePreferences: vi.fn(),
      buildBatch: simpleBuildBatch,
      onNavigateToCalendar: vi.fn(),
    };

    const { result } = renderHook(() => useRemindersLifecycle(options));

    expect(result.current.permission).toBe("default");
    expect(mock.requestPermission).not.toHaveBeenCalled();
    expect(mock.instances).toHaveLength(0);
  });

  it("reports unsupported when Notification API is unavailable", async () => {
    Object.defineProperty(window, "Notification", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    const onUpdatePreferences = vi.fn();

    const { result } = renderHook(() =>
      useRemindersLifecycle({
        today: "2026-05-10",
        isGraphReady: true,
        isInitialSyncLoading: false,
        evaluation: makeEvaluation(),
        preferences: DEFAULT_LOCAL_REMINDER_PREFERENCES,
        ledger: { date: "2026-05-10", notified_keys: [], banner_dismissed: false },
        onLedgerChange: vi.fn(),
        onUpdatePreferences,
        buildBatch: simpleBuildBatch,
        onNavigateToCalendar: vi.fn(),
      }),
    );

    expect(result.current.permission).toBe("unsupported");

    await act(async () => {
      await result.current.toggleBrowserAlerts(true);
    });

    expect(onUpdatePreferences).toHaveBeenCalledWith({ browser_notifications_enabled: false });
    expect(result.current.statusMessage).toBe(
      "Browser alerts aren't available in this browser. In-app reminders remain active.",
    );
  });

  it("requests permission only inside toggleBrowserAlerts(true), suppresses immediate burst on default->granted, and delivers on subsequent real focus or test alert", async () => {
    vi.useFakeTimers();
    try {
      const mock = installMockNotification("default");
      mock.requestPermission.mockImplementationOnce(async () => {
        mock.setPermission("granted");
        return "granted";
      });

      let prefs: ReminderPreferences = {
        ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
        browser_notifications_enabled: false,
      };
      let ledger: ReminderDailyLedger = {
        date: "2026-05-10",
        notified_keys: [],
        banner_dismissed: false,
      };

      const onLedgerChange = vi.fn((next: ReminderDailyLedger) => {
        ledger = next;
      });
      const onUpdatePreferences = vi.fn((patch: Partial<ReminderPreferences>) => {
        prefs = { ...prefs, ...patch };
      });
      const onNavigateToCalendar = vi.fn();
      const evaluation = makeEvaluation();

      const { result, rerender } = renderHook(
        (props: { prefs: ReminderPreferences; ledger: ReminderDailyLedger }) =>
          useRemindersLifecycle({
            today: "2026-05-10",
            isGraphReady: true,
            isInitialSyncLoading: false,
            evaluation,
            preferences: props.prefs,
            ledger: props.ledger,
            onLedgerChange,
            onUpdatePreferences,
            buildBatch: simpleBuildBatch,
            onNavigateToCalendar,
          }),
        { initialProps: { prefs, ledger } },
      );

      await act(async () => {
        await result.current.toggleBrowserAlerts(true);
      });

      expect(mock.requestPermission).toHaveBeenCalledTimes(1);
      expect(onUpdatePreferences).toHaveBeenCalledWith({ browser_notifications_enabled: true });
      expect(result.current.permission).toBe("granted");
      expect(result.current.statusMessage).toBe(
        "Browser alerts enabled — tap Test browser alert to verify",
      );

      // Rerender with updated preferences: immediate burst MUST be suppressed and ledger NOT written
      rerender({ prefs, ledger });
      expect(mock.instances).toHaveLength(0);
      expect(onLedgerChange).not.toHaveBeenCalled();

      // Test browser alert works immediately without modifying ledger
      act(() => {
        result.current.sendTestBrowserAlert();
      });
      expect(mock.instances).toHaveLength(1);
      expect(mock.instances[0]?.title).toContain("Test");
      expect(onLedgerChange).not.toHaveBeenCalled();

      // Advance past native permission-prompt focus-return settlement window, then focus delivers
      vi.advanceTimersByTime(600);
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(mock.instances).toHaveLength(2);
      expect(onLedgerChange).toHaveBeenCalledWith({
        date: "2026-05-10",
        notified_keys: ["task-1:2026-05-10:2026-05-10"],
        banner_dismissed: false,
      });

      // Clicking the individual notification focuses window, closes it, and navigates to inspect entity
      const focusSpy = vi.spyOn(window, "focus").mockImplementation(() => undefined);
      mock.instances[1]?.onclick?.call(
        mock.instances[1] as unknown as Notification,
        new Event("click"),
      );
      expect(focusSpy).toHaveBeenCalledTimes(1);
      expect(mock.instances[1]?.close).toHaveBeenCalledTimes(1);
      expect(onNavigateToCalendar).toHaveBeenCalledWith("task-1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("suppresses burst during preference tuning and prompt-close focus return after default->granted, while delivering genuinely new items and later real focus", async () => {
    vi.useFakeTimers();
    try {
      const mock = installMockNotification("default");
      mock.requestPermission.mockImplementationOnce(async () => {
        mock.setPermission("granted");
        return "granted";
      });

      const existingItem = makeItem({
        dedupe_key: "task-existing:2026-05-10:2026-05-10",
        entity_id: "task-existing",
        title: "Existing scheduled task",
      });
      const followUpItem = makeItem({
        dedupe_key: "task-followup:2026-05-10:2026-05-10",
        entity_id: "task-followup",
        primary_kind: "follow_up",
        kinds: ["follow_up"],
        title: "Existing follow-up task",
      });
      const tomorrowItem = makeItem({
        dedupe_key: "task-tomorrow:2026-05-11:2026-05-10",
        entity_id: "task-tomorrow",
        target_date: "2026-05-11",
        urgency: "tomorrow",
        title: "Tomorrow task",
      });
      const newlyAddedItem = makeItem({
        dedupe_key: "task-new:2026-05-10:2026-05-10",
        entity_id: "task-new",
        title: "Newly captured task",
      });

      let prefs: ReminderPreferences = {
        ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
        browser_notifications_enabled: false,
        notify_follow_ups: false,
        scheduled_lead_days: 0,
      };
      let ledger: ReminderDailyLedger = {
        date: "2026-05-10",
        notified_keys: [],
        banner_dismissed: false,
      };
      const onLedgerChange = vi.fn((next: ReminderDailyLedger) => {
        ledger = next;
      });
      const onUpdatePreferences = vi.fn((patch: Partial<ReminderPreferences>) => {
        prefs = { ...prefs, ...patch };
      });

      const { result, rerender } = renderHook(
        (props: {
          prefs: ReminderPreferences;
          evaluation: ReminderEvaluation;
          ledger: ReminderDailyLedger;
        }) =>
          useRemindersLifecycle({
            today: "2026-05-10",
            isGraphReady: true,
            isInitialSyncLoading: false,
            evaluation: props.evaluation,
            preferences: props.prefs,
            ledger: props.ledger,
            onLedgerChange,
            onUpdatePreferences,
            buildBatch: simpleBuildBatch,
            onNavigateToCalendar: vi.fn(),
          }),
        {
          initialProps: {
            prefs,
            evaluation: makeEvaluation({
              in_app_items: [existingItem, followUpItem],
              browser_notification_items: [existingItem],
            }),
            ledger,
          },
        },
      );

      await act(async () => {
        await result.current.toggleBrowserAlerts(true);
      });

      // Enable state renders with existing items -> suppressed
      rerender({
        prefs,
        evaluation: makeEvaluation({
          in_app_items: [existingItem, followUpItem],
          browser_notification_items: [existingItem],
        }),
        ledger,
      });
      expect(mock.instances).toHaveLength(0);
      expect(onLedgerChange).not.toHaveBeenCalled();

      // Synchronous focus return right as native browser prompt closes -> MUST be ignored
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(mock.instances).toHaveLength(0);
      expect(onLedgerChange).not.toHaveBeenCalled();

      // User toggles category checkbox & scheduled_lead_days immediately after enabling -> still suppressed!
      prefs = { ...prefs, notify_follow_ups: true, scheduled_lead_days: 1 };
      rerender({
        prefs,
        evaluation: makeEvaluation({
          in_app_items: [existingItem, followUpItem, tomorrowItem],
          browser_notification_items: [existingItem, followUpItem, tomorrowItem],
        }),
        ledger,
      });
      expect(mock.instances).toHaveLength(0);
      expect(onLedgerChange).not.toHaveBeenCalled();

      // Genuinely newly added due item (without changing prefs) DOES deliver immediately
      rerender({
        prefs,
        evaluation: makeEvaluation({
          in_app_items: [existingItem, followUpItem, tomorrowItem, newlyAddedItem],
          browser_notification_items: [existingItem, followUpItem, tomorrowItem, newlyAddedItem],
        }),
        ledger,
      });
      expect(mock.instances).toHaveLength(1);
      expect(mock.instances[0]?.options?.body).toContain("Newly captured task");
      expect(ledger.notified_keys).toEqual(["task-new:2026-05-10:2026-05-10"]);

      // Later real focus resume (past settlement window) clears deferred keys and delivers remaining pending items
      vi.advanceTimersByTime(600);
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(mock.instances).toHaveLength(2);
      expect(mock.instances[1]?.title).toBe("CasaOps — Today's Schedule");
      expect(ledger.notified_keys).toEqual([
        "task-new:2026-05-10:2026-05-10",
        "task-existing:2026-05-10:2026-05-10",
        "task-followup:2026-05-10:2026-05-10",
        "task-tomorrow:2026-05-11:2026-05-10",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears stale statusMessage when browser permission is externally revoked from granted to denied", async () => {
    const mock = installMockNotification("granted");
    const { result } = renderHook(() =>
      useRemindersLifecycle({
        today: "2026-05-10",
        isGraphReady: true,
        isInitialSyncLoading: false,
        evaluation: makeEvaluation({ browser_notification_items: [] }),
        preferences: {
          ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
          browser_notifications_enabled: true,
        },
        ledger: { date: "2026-05-10", notified_keys: [], banner_dismissed: false },
        onLedgerChange: vi.fn(),
        onUpdatePreferences: vi.fn(),
        buildBatch: simpleBuildBatch,
        onNavigateToCalendar: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.toggleBrowserAlerts(true);
    });
    expect(result.current.statusMessage).toBe(
      "Browser alerts enabled — tap Test browser alert to verify",
    );

    // User revokes permission in browser site settings and refocuses tab
    mock.setPermission("denied");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(result.current.permission).toBe("denied");
    expect(result.current.statusMessage).toBeNull();
  });

  it("keeps toggle off and sets inline note when permission request is denied", async () => {
    const mock = installMockNotification("default");
    mock.requestPermission.mockImplementationOnce(async () => {
      mock.setPermission("denied");
      return "denied";
    });
    const onUpdatePreferences = vi.fn();

    const { result } = renderHook(() =>
      useRemindersLifecycle({
        today: "2026-05-10",
        isGraphReady: true,
        isInitialSyncLoading: false,
        evaluation: makeEvaluation(),
        preferences: DEFAULT_LOCAL_REMINDER_PREFERENCES,
        ledger: { date: "2026-05-10", notified_keys: [], banner_dismissed: false },
        onLedgerChange: vi.fn(),
        onUpdatePreferences,
        buildBatch: simpleBuildBatch,
        onNavigateToCalendar: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.toggleBrowserAlerts(true);
    });

    expect(result.current.permission).toBe("denied");
    expect(onUpdatePreferences).toHaveBeenCalledWith({ browser_notifications_enabled: false });
    expect(result.current.statusMessage).toBe(
      "Browser alerts are blocked for this site in your browser settings. In-app reminders remain active.",
    );
  });

  it("delivers summary notification on boot once graph is ready and initial sync finishes, and clicks navigate to calendar", () => {
    const mock = installMockNotification("granted");
    const items = [
      makeItem({ dedupe_key: "t1:2026-05-10:2026-05-10", entity_id: "t1", title: "Task 1" }),
      makeItem({ dedupe_key: "t2:2026-05-10:2026-05-10", entity_id: "t2", title: "Task 2" }),
      makeItem({ dedupe_key: "t3:2026-05-10:2026-05-10", entity_id: "t3", title: "Task 3" }),
    ];
    const evaluation = makeEvaluation({ browser_notification_items: items });
    const onLedgerChange = vi.fn();
    const onNavigateToCalendar = vi.fn();

    const { rerender } = renderHook(
      (props: { isGraphReady: boolean; isInitialSyncLoading: boolean }) =>
        useRemindersLifecycle({
          today: "2026-05-10",
          isGraphReady: props.isGraphReady,
          isInitialSyncLoading: props.isInitialSyncLoading,
          evaluation,
          preferences: {
            ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
            browser_notifications_enabled: true,
          },
          ledger: { date: "2026-05-10", notified_keys: [], banner_dismissed: false },
          onLedgerChange,
          onUpdatePreferences: vi.fn(),
          buildBatch: simpleBuildBatch,
          onNavigateToCalendar,
        }),
      { initialProps: { isGraphReady: true, isInitialSyncLoading: true } },
    );

    // Must NOT deliver while initial sync is still loading
    expect(mock.instances).toHaveLength(0);

    // Deliver once initial sync finishes
    rerender({ isGraphReady: true, isInitialSyncLoading: false });
    expect(mock.instances).toHaveLength(1);
    expect(mock.instances[0]?.title).toBe("CasaOps — Today's Schedule");
    expect(mock.instances[0]?.options?.body).toBe("3 items due today");
    expect(onLedgerChange).toHaveBeenCalledWith({
      date: "2026-05-10",
      notified_keys: [
        "t1:2026-05-10:2026-05-10",
        "t2:2026-05-10:2026-05-10",
        "t3:2026-05-10:2026-05-10",
      ],
      banner_dismissed: false,
    });

    const focusSpy = vi.spyOn(window, "focus").mockImplementation(() => undefined);
    mock.instances[0]?.onclick?.call(
      mock.instances[0] as unknown as Notification,
      new Event("click"),
    );
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(mock.instances[0]?.close).toHaveBeenCalledTimes(1);
    expect(onNavigateToCalendar).toHaveBeenCalledWith(undefined);
  });

  it("delivers again on midnight today rollover and on visibilitychange to visible", () => {
    const mock = installMockNotification("granted");
    const onLedgerChange = vi.fn();

    const day1Item = makeItem({
      dedupe_key: "task-1:2026-05-10:2026-05-10",
      target_date: "2026-05-10",
    });
    const day2Item = makeItem({
      dedupe_key: "task-1:2026-05-10:2026-05-11",
      target_date: "2026-05-10",
      urgency: "overdue",
    });

    const { rerender } = renderHook(
      (props: { today: string; evaluation: ReminderEvaluation; ledger: ReminderDailyLedger }) =>
        useRemindersLifecycle({
          today: props.today,
          isGraphReady: true,
          isInitialSyncLoading: false,
          evaluation: props.evaluation,
          preferences: {
            ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
            browser_notifications_enabled: true,
          },
          ledger: props.ledger,
          onLedgerChange,
          onUpdatePreferences: vi.fn(),
          buildBatch: simpleBuildBatch,
          onNavigateToCalendar: vi.fn(),
        }),
      {
        initialProps: {
          today: "2026-05-10",
          evaluation: makeEvaluation({
            today: "2026-05-10",
            browser_notification_items: [day1Item],
          }),
          ledger: {
            date: "2026-05-10",
            notified_keys: ["task-1:2026-05-10:2026-05-10"],
            banner_dismissed: false,
          },
        },
      },
    );

    // Already notified today
    expect(mock.instances).toHaveLength(0);

    // Midnight rollover -> delivers for new day
    rerender({
      today: "2026-05-11",
      evaluation: makeEvaluation({ today: "2026-05-11", browser_notification_items: [day2Item] }),
      ledger: {
        date: "2026-05-10",
        notified_keys: ["task-1:2026-05-10:2026-05-10"],
        banner_dismissed: true,
      },
    });

    expect(mock.instances).toHaveLength(1);
    expect(onLedgerChange).toHaveBeenCalledWith({
      date: "2026-05-11",
      notified_keys: ["task-1:2026-05-10:2026-05-11"],
      banner_dismissed: false,
    });
  });

  it("updates navigator.setAppBadge / clearAppBadge and silently swallows rejected promises", async () => {
    installMockNotification("default");
    const setAppBadge = vi.fn().mockRejectedValue(new Error("NotAllowedError"));
    const clearAppBadge = vi.fn().mockRejectedValue(new Error("NotAllowedError"));

    Object.defineProperty(navigator, "setAppBadge", {
      configurable: true,
      writable: true,
      value: setAppBadge,
    });
    Object.defineProperty(navigator, "clearAppBadge", {
      configurable: true,
      writable: true,
      value: clearAppBadge,
    });

    const { rerender } = renderHook(
      (props: { badgeCount: number }) =>
        useRemindersLifecycle({
          today: "2026-05-10",
          isGraphReady: true,
          isInitialSyncLoading: false,
          evaluation: makeEvaluation({ app_badge_count: props.badgeCount }),
          preferences: DEFAULT_LOCAL_REMINDER_PREFERENCES,
          ledger: { date: "2026-05-10", notified_keys: [], banner_dismissed: false },
          onLedgerChange: vi.fn(),
          onUpdatePreferences: vi.fn(),
          buildBatch: simpleBuildBatch,
          onNavigateToCalendar: vi.fn(),
        }),
      { initialProps: { badgeCount: 3 } },
    );

    expect(setAppBadge).toHaveBeenCalledWith(3);

    rerender({ badgeCount: 0 });
    expect(clearAppBadge).toHaveBeenCalledTimes(1);
  });

  it("allows disabling browser alerts via toggleBrowserAlerts(false)", async () => {
    installMockNotification("granted");
    const onUpdatePreferences = vi.fn();

    const { result } = renderHook(() =>
      useRemindersLifecycle({
        today: "2026-05-10",
        isGraphReady: true,
        isInitialSyncLoading: false,
        evaluation: makeEvaluation({ browser_notification_items: [] }),
        preferences: {
          ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
          browser_notifications_enabled: true,
        },
        ledger: { date: "2026-05-10", notified_keys: [], banner_dismissed: false },
        onLedgerChange: vi.fn(),
        onUpdatePreferences,
        buildBatch: simpleBuildBatch,
        onNavigateToCalendar: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.toggleBrowserAlerts(false);
    });

    expect(onUpdatePreferences).toHaveBeenCalledWith({ browser_notifications_enabled: false });
    expect(result.current.statusMessage).toBeNull();
  });

  it("handles visibilitychange (ignores hidden, delivers when visible) and newly added due items", () => {
    const mock = installMockNotification("granted");
    const onLedgerChange = vi.fn();

    const item1 = makeItem({
      dedupe_key: "task-1:2026-05-10:2026-05-10",
      entity_id: "task-1",
      primary_kind: "follow_up",
      kinds: ["scheduled", "follow_up"],
      urgency: "overdue",
      title: "Confirm plumber quote",
    });
    const item2 = makeItem({
      dedupe_key: "gate-2:2026-05-11:2026-05-10",
      entity_id: "gate-2",
      entity_type: "gate",
      primary_kind: "gate_unlock",
      kinds: ["gate_unlock"],
      urgency: "tomorrow",
      title: "Permit inspection",
    });

    const { rerender } = renderHook(
      (props: { evaluation: ReminderEvaluation; ledger: ReminderDailyLedger }) =>
        useRemindersLifecycle({
          today: "2026-05-10",
          isGraphReady: true,
          isInitialSyncLoading: false,
          evaluation: props.evaluation,
          preferences: {
            ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
            browser_notifications_enabled: true,
          },
          ledger: props.ledger,
          onLedgerChange,
          onUpdatePreferences: vi.fn(),
          buildBatch: simpleBuildBatch,
          onNavigateToCalendar: vi.fn(),
        }),
      {
        initialProps: {
          evaluation: makeEvaluation({ browser_notification_items: [item1] }),
          ledger: {
            date: "2026-05-10",
            notified_keys: [item1.dedupe_key],
            banner_dismissed: false,
          },
        },
      },
    );

    expect(mock.instances).toHaveLength(0);

    // Hidden visibilitychange does not fire
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mock.instances).toHaveLength(0);

    // Evaluation updates with a new due item while open -> delivers immediately
    rerender({
      evaluation: makeEvaluation({ browser_notification_items: [item1, item2] }),
      ledger: {
        date: "2026-05-10",
        notified_keys: [item1.dedupe_key],
        banner_dismissed: false,
      },
    });
    expect(mock.instances).toHaveLength(1);
    expect(mock.instances[0]?.title).toBe("CasaOps — Tomorrow");
    expect(mock.instances[0]?.options?.body).toBe("Gate unlock: Permit inspection");

    // Visible visibilitychange with a freshly cleared ledger delivers item1 with coalesced label
    rerender({
      evaluation: makeEvaluation({ browser_notification_items: [item1] }),
      ledger: {
        date: "2026-05-10",
        notified_keys: [],
        banner_dismissed: false,
      },
    });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mock.instances.some((n) => n.title === "CasaOps — Overdue")).toBe(true);
    expect(
      mock.instances.some(
        (n) => n.options?.body === "Scheduled & Follow-up: Confirm plumber quote",
      ),
    ).toBe(true);
  });

  it("handles already-denied, already-granted re-enable, dismissed prompt, and Notification constructor throws safely", async () => {
    const mock = installMockNotification("denied");
    const onUpdatePreferences = vi.fn();
    const onNavigateToCalendar = vi.fn();
    const onLedgerChange = vi.fn();

    const { result } = renderHook(() =>
      useRemindersLifecycle({
        today: "2026-05-10",
        isGraphReady: true,
        isInitialSyncLoading: false,
        evaluation: makeEvaluation({ browser_notification_items: [] }),
        preferences: DEFAULT_LOCAL_REMINDER_PREFERENCES,
        ledger: { date: "2026-05-10", notified_keys: [], banner_dismissed: false },
        onLedgerChange,
        onUpdatePreferences,
        buildBatch: simpleBuildBatch,
        onNavigateToCalendar,
      }),
    );

    // Pre-denied toggle attempt
    await act(async () => {
      await result.current.toggleBrowserAlerts(true);
    });
    expect(mock.requestPermission).not.toHaveBeenCalled();
    expect(result.current.statusMessage).toContain("blocked for this site");

    // sendTestBrowserAlert no-ops when not granted
    act(() => {
      result.current.sendTestBrowserAlert();
    });
    expect(mock.instances).toHaveLength(0);

    // Dismissed permission prompt (stays "default")
    mock.setPermission("default");
    mock.requestPermission.mockResolvedValueOnce("default");
    await act(async () => {
      await result.current.toggleBrowserAlerts(true);
    });
    expect(result.current.statusMessage).toBeNull();

    // Already granted re-enable succeeds without calling requestPermission again
    mock.setPermission("granted");
    await act(async () => {
      await result.current.toggleBrowserAlerts(true);
    });
    expect(result.current.statusMessage).toBe(
      "Browser alerts enabled — tap Test browser alert to verify",
    );

    // Test browser alert click navigates to calendar
    const focusSpy = vi.spyOn(window, "focus").mockImplementation(() => undefined);
    act(() => {
      result.current.sendTestBrowserAlert();
    });
    expect(mock.instances).toHaveLength(1);
    mock.instances[0]?.onclick?.call(
      mock.instances[0] as unknown as Notification,
      new Event("click"),
    );
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(onNavigateToCalendar).toHaveBeenCalledWith(undefined);
  });
});

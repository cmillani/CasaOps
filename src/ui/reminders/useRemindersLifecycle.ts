import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BrowserNotificationBatch,
  CalendarEntryKind,
  EntityId,
  IsoDate,
  ReminderEvaluation,
  ReminderItem,
  ReminderPreferences,
} from "../../domain/types";
import type { ReminderDailyLedger } from "../../storage/reminderPreferences";
import type { BrowserNotificationPermissionState } from "./ReminderSettingsPopover";

export interface UseRemindersLifecycleOptions {
  readonly today: IsoDate;
  readonly isGraphReady: boolean;
  readonly isInitialSyncLoading: boolean;
  readonly evaluation: ReminderEvaluation;
  readonly preferences: ReminderPreferences;
  readonly ledger: ReminderDailyLedger;
  readonly onLedgerChange: (next: ReminderDailyLedger) => void;
  readonly onUpdatePreferences: (patch: Partial<ReminderPreferences>) => void;
  readonly buildBatch: (
    items: readonly ReminderItem[],
    notifiedKeys: readonly string[],
  ) => BrowserNotificationBatch;
  readonly onNavigateToCalendar: (inspectEntityId?: EntityId) => void;
}

export interface UseRemindersLifecycleResult {
  readonly permission: BrowserNotificationPermissionState;
  readonly statusMessage: string | null;
  readonly toggleBrowserAlerts: (nextEnabled: boolean) => Promise<void>;
  readonly sendTestBrowserAlert: () => void;
}

interface BadgeCapableNavigator {
  readonly setAppBadge?: (contents?: number) => Promise<void>;
  readonly clearAppBadge?: () => Promise<void>;
}

const ENABLED_STATUS_MESSAGE = "Browser alerts enabled — tap Test browser alert to verify";
const DENIED_STATUS_MESSAGE =
  "Browser alerts are blocked for this site in your browser settings. In-app reminders remain active.";
const UNSUPPORTED_STATUS_MESSAGE =
  "Browser alerts aren't available in this browser. In-app reminders remain active.";
const TEST_SENT_STATUS_MESSAGE = "Test browser alert sent";

function readBrowserNotificationPermission(): BrowserNotificationPermissionState {
  if (typeof window === "undefined" || typeof window.Notification === "undefined") {
    return "unsupported";
  }
  return window.Notification.permission;
}

function formatKindLabel(kind: CalendarEntryKind): string {
  switch (kind) {
    case "scheduled":
      return "Scheduled";
    case "follow_up":
      return "Follow-up";
    case "gate_unlock":
      return "Gate unlock";
  }
}

function formatIndividualTitle(item: ReminderItem): string {
  switch (item.urgency) {
    case "overdue":
      return "CasaOps — Overdue";
    case "today":
      return "CasaOps — Today";
    case "tomorrow":
      return "CasaOps — Tomorrow";
  }
}

function formatIndividualBody(item: ReminderItem): string {
  const kindLabels =
    item.kinds.length > 0
      ? item.kinds.map(formatKindLabel).join(" & ")
      : formatKindLabel(item.primary_kind);
  return `${kindLabels}: ${item.title}`;
}

const PROMPT_FOCUS_SETTLE_MS = 500;

function snapshotEvaluationKeys(evaluation: ReminderEvaluation): Set<string> {
  const keys = new Set<string>();
  for (const item of evaluation.in_app_items) {
    keys.add(item.dedupe_key);
  }
  for (const item of evaluation.browser_notification_items) {
    keys.add(item.dedupe_key);
  }
  return keys;
}

export function useRemindersLifecycle({
  today,
  isGraphReady,
  isInitialSyncLoading,
  evaluation,
  preferences,
  ledger,
  onLedgerChange,
  onUpdatePreferences,
  buildBatch,
  onNavigateToCalendar,
}: UseRemindersLifecycleOptions): UseRemindersLifecycleResult {
  const [permission, setPermission] = useState<BrowserNotificationPermissionState>(
    readBrowserNotificationPermission,
  );
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const deferredKeysRef = useRef<{ date: IsoDate; keys: Set<string> }>({
    date: today,
    keys: new Set<string>(),
  });
  const isPostEnableTuningRef = useRef(false);
  const permissionPromptActiveRef = useRef(false);
  const ignoreFocusUntilMsRef = useRef(0);
  const prevFilterPrefsRef = useRef({
    notify_scheduled: preferences.notify_scheduled,
    notify_follow_ups: preferences.notify_follow_ups,
    notify_gate_unlocks: preferences.notify_gate_unlocks,
    scheduled_lead_days: preferences.scheduled_lead_days,
  });

  const inFlightKeysRef = useRef<{ date: IsoDate; keys: Set<string> }>({
    date: today,
    keys: new Set<string>(),
  });
  const lastLedgerRef = useRef(ledger);

  if (lastLedgerRef.current !== ledger || inFlightKeysRef.current.date !== today) {
    lastLedgerRef.current = ledger;
    inFlightKeysRef.current = { date: today, keys: new Set<string>() };
  }

  if (deferredKeysRef.current.date !== today) {
    deferredKeysRef.current = { date: today, keys: new Set<string>() };
    isPostEnableTuningRef.current = false;
  }

  const latestRef = useRef({
    today,
    isGraphReady,
    isInitialSyncLoading,
    evaluation,
    preferences,
    ledger,
    permission,
    onLedgerChange,
    onUpdatePreferences,
    buildBatch,
    onNavigateToCalendar,
  });

  latestRef.current = {
    today,
    isGraphReady,
    isInitialSyncLoading,
    evaluation,
    preferences,
    ledger,
    permission,
    onLedgerChange,
    onUpdatePreferences,
    buildBatch,
    onNavigateToCalendar,
  };

  const deliverDueNotifications = useCallback(
    (options?: { readonly respectDeferred?: boolean }) => {
      const respectDeferred = options?.respectDeferred ?? false;
      const current = latestRef.current;
      if (
        !current.isGraphReady ||
        current.isInitialSyncLoading ||
        !current.preferences.browser_notifications_enabled
      ) {
        return;
      }

      const livePermission = readBrowserNotificationPermission();
      if (livePermission !== "granted" || typeof window === "undefined") {
        return;
      }

      const effectiveLedger: ReminderDailyLedger =
        current.ledger.date === current.today
          ? current.ledger
          : {
              date: current.today,
              notified_keys: [],
              banner_dismissed: false,
            };

      if (inFlightKeysRef.current.date !== current.today) {
        inFlightKeysRef.current = { date: current.today, keys: new Set<string>() };
      }

      const candidateItems =
        respectDeferred &&
        deferredKeysRef.current.date === current.today &&
        deferredKeysRef.current.keys.size > 0
          ? current.evaluation.browser_notification_items.filter(
              (item) => !deferredKeysRef.current.keys.has(item.dedupe_key),
            )
          : current.evaluation.browser_notification_items;

      const combinedNotified = Array.from(
        new Set([...effectiveLedger.notified_keys, ...inFlightKeysRef.current.keys]),
      );

      const batch = current.buildBatch(candidateItems, combinedNotified);
      if (batch.mode === "none" || batch.items.length === 0) {
        return;
      }

      const deliveredKeys: string[] = [];

      if (batch.mode === "summary") {
        try {
          const title = batch.summary_title ?? "CasaOps — Today's Schedule";
          const body = batch.summary_body ?? `${batch.items.length} reminders need attention`;
          const notification = new window.Notification(title, {
            body,
            tag: `casaops-summary:${current.today}`,
          });
          notification.onclick = () => {
            window.focus();
            notification.close();
            latestRef.current.onNavigateToCalendar(undefined);
          };
          for (const item of batch.items) {
            deliveredKeys.push(item.dedupe_key);
          }
        } catch {
          return;
        }
      } else {
        for (const item of batch.items) {
          try {
            const notification = new window.Notification(formatIndividualTitle(item), {
              body: formatIndividualBody(item),
              tag: item.dedupe_key,
            });
            const inspectId = item.entity_id;
            notification.onclick = () => {
              window.focus();
              notification.close();
              latestRef.current.onNavigateToCalendar(inspectId);
            };
            deliveredKeys.push(item.dedupe_key);
          } catch {
            // Skip failed browser notification cleanly without marking it delivered.
          }
        }
      }

      if (deliveredKeys.length === 0) {
        return;
      }

      for (const key of deliveredKeys) {
        inFlightKeysRef.current.keys.add(key);
      }

      const mergedKeys = Array.from(new Set([...combinedNotified, ...deliveredKeys]));
      current.onLedgerChange({
        ...effectiveLedger,
        date: current.today,
        notified_keys: mergedKeys,
      });
    },
    [],
  );

  // Sync PWA app icon badge when graph is ready
  useEffect(() => {
    if (!isGraphReady || isInitialSyncLoading || typeof navigator === "undefined") {
      return;
    }

    const badgeNavigator = navigator as unknown as BadgeCapableNavigator;
    try {
      if (evaluation.app_badge_count > 0) {
        if (typeof badgeNavigator.setAppBadge === "function") {
          void Promise.resolve(badgeNavigator.setAppBadge(evaluation.app_badge_count)).catch(
            () => undefined,
          );
        }
      } else if (typeof badgeNavigator.clearAppBadge === "function") {
        void Promise.resolve(badgeNavigator.clearAppBadge()).catch(() => undefined);
      }
    } catch {
      // Ignore unsupported or restricted app badging errors silently.
    }
  }, [isGraphReady, isInitialSyncLoading, evaluation.app_badge_count]);

  // Trigger notification delivery on boot, midnight rollover, and evaluation updates
  useEffect(() => {
    const prevFilterPrefs = prevFilterPrefsRef.current;
    const filterPrefsChanged =
      prevFilterPrefs.notify_scheduled !== preferences.notify_scheduled ||
      prevFilterPrefs.notify_follow_ups !== preferences.notify_follow_ups ||
      prevFilterPrefs.notify_gate_unlocks !== preferences.notify_gate_unlocks ||
      prevFilterPrefs.scheduled_lead_days !== preferences.scheduled_lead_days;

    prevFilterPrefsRef.current = {
      notify_scheduled: preferences.notify_scheduled,
      notify_follow_ups: preferences.notify_follow_ups,
      notify_gate_unlocks: preferences.notify_gate_unlocks,
      scheduled_lead_days: preferences.scheduled_lead_days,
    };

    const canDeliver =
      isGraphReady &&
      !isInitialSyncLoading &&
      permission === "granted" &&
      preferences.browser_notifications_enabled;

    if (!canDeliver) {
      return;
    }

    if (isPostEnableTuningRef.current && filterPrefsChanged) {
      for (const key of snapshotEvaluationKeys(evaluation)) {
        deferredKeysRef.current.keys.add(key);
      }
    }

    deliverDueNotifications({ respectDeferred: true });
  }, [
    isGraphReady,
    isInitialSyncLoading,
    today,
    evaluation,
    permission,
    preferences.browser_notifications_enabled,
    preferences.notify_scheduled,
    preferences.notify_follow_ups,
    preferences.notify_gate_unlocks,
    preferences.scheduled_lead_days,
    ledger.date,
    ledger.notified_keys,
    deliverDueNotifications,
  ]);

  // Trigger delivery & passive permission sync on window focus / visibilitychange
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return undefined;
    }

    const handleResume = () => {
      const nextPermission = readBrowserNotificationPermission();
      setPermission(nextPermission);
      if (nextPermission !== "granted") {
        setStatusMessage(null);
        return;
      }

      if (permissionPromptActiveRef.current || Date.now() < ignoreFocusUntilMsRef.current) {
        return;
      }

      deferredKeysRef.current = { date: latestRef.current.today, keys: new Set<string>() };
      isPostEnableTuningRef.current = false;
      deliverDueNotifications({ respectDeferred: false });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        handleResume();
      }
    };

    window.addEventListener("focus", handleResume);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.removeEventListener("focus", handleResume);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [deliverDueNotifications]);

  const toggleBrowserAlerts = useCallback(async (nextEnabled: boolean): Promise<void> => {
    if (!nextEnabled) {
      deferredKeysRef.current = { date: latestRef.current.today, keys: new Set<string>() };
      isPostEnableTuningRef.current = false;
      latestRef.current.onUpdatePreferences({ browser_notifications_enabled: false });
      setStatusMessage(null);
      return;
    }

    const livePermission = readBrowserNotificationPermission();
    setPermission(livePermission);

    if (livePermission === "unsupported") {
      latestRef.current.onUpdatePreferences({ browser_notifications_enabled: false });
      setStatusMessage(UNSUPPORTED_STATUS_MESSAGE);
      return;
    }

    if (livePermission === "denied") {
      latestRef.current.onUpdatePreferences({ browser_notifications_enabled: false });
      setStatusMessage(DENIED_STATUS_MESSAGE);
      return;
    }

    const deferCurrentEvaluation = () => {
      deferredKeysRef.current = {
        date: latestRef.current.today,
        keys: snapshotEvaluationKeys(latestRef.current.evaluation),
      };
      isPostEnableTuningRef.current = true;
    };

    if (livePermission === "granted") {
      deferCurrentEvaluation();
      latestRef.current.onUpdatePreferences({ browser_notifications_enabled: true });
      setStatusMessage(ENABLED_STATUS_MESSAGE);
      return;
    }

    permissionPromptActiveRef.current = true;
    try {
      const requested = await window.Notification.requestPermission();
      setPermission(requested);

      if (requested === "granted") {
        deferCurrentEvaluation();
        ignoreFocusUntilMsRef.current = Date.now() + PROMPT_FOCUS_SETTLE_MS;
        latestRef.current.onUpdatePreferences({ browser_notifications_enabled: true });
        setStatusMessage(ENABLED_STATUS_MESSAGE);
      } else if (requested === "denied") {
        latestRef.current.onUpdatePreferences({ browser_notifications_enabled: false });
        setStatusMessage(DENIED_STATUS_MESSAGE);
      } else {
        latestRef.current.onUpdatePreferences({ browser_notifications_enabled: false });
        setStatusMessage(null);
      }
    } catch {
      const updated = readBrowserNotificationPermission();
      setPermission(updated);
      latestRef.current.onUpdatePreferences({ browser_notifications_enabled: false });
      setStatusMessage(null);
    } finally {
      permissionPromptActiveRef.current = false;
    }
  }, []);

  const sendTestBrowserAlert = useCallback((): void => {
    const livePermission = readBrowserNotificationPermission();
    setPermission(livePermission);
    if (livePermission !== "granted" || typeof window === "undefined") {
      if (livePermission !== "granted") {
        setStatusMessage(null);
      }
      return;
    }

    try {
      const notification = new window.Notification("CasaOps — Test Browser Alert", {
        body: "Browser alerts are working on this device.",
        tag: "casaops-test-alert",
      });
      notification.onclick = () => {
        window.focus();
        notification.close();
        latestRef.current.onNavigateToCalendar(undefined);
      };
      setStatusMessage(TEST_SENT_STATUS_MESSAGE);
    } catch {
      // Ignore notification constructor failures gracefully.
    }
  }, []);

  return {
    permission,
    statusMessage,
    toggleBrowserAlerts,
    sendTestBrowserAlert,
  };
}

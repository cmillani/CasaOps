import type React from "react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ReminderPreferences } from "../../domain/types";
import { useDismissiblePopover } from "../hooks/useDismissiblePopover";
import { useIsDesktop } from "../state/context";
import styles from "./ReminderSettingsPopover.module.css";

export type BrowserNotificationPermissionState = NotificationPermission | "unsupported";

export interface ReminderSettingsPopoverProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly triggerRef: React.RefObject<HTMLElement | null>;
  readonly preferences: ReminderPreferences;
  readonly permission: BrowserNotificationPermissionState;
  readonly onUpdatePreferences: (patch: Partial<ReminderPreferences>) => void;
  readonly onToggleBrowserAlerts: (nextEnabled: boolean) => Promise<void>;
  readonly onTestBrowserAlert: () => void;
  readonly statusMessage?: string | null;
}

interface DesktopPopoverGeometry {
  readonly top: number;
  readonly right: number;
  readonly maxHeight: number;
}

const DENIED_PERMISSION_NOTE =
  "Browser alerts are blocked for this site in your browser settings. In-app reminders remain active. Click the site-settings icon in your browser's address bar to allow notifications.";

const UNSUPPORTED_PERMISSION_NOTE =
  "Browser alerts aren't available in this browser. In-app reminders remain active.";

const LOCAL_LIMITS_DISCLOSURE =
  "Pop-up browser notifications on this device. Only works while CasaOps is open — never while closed. Keep a backup reminder in your phone's calendar or clock for critical visits.";

export function ReminderSettingsPopover({
  open,
  onClose,
  triggerRef,
  preferences,
  permission,
  onUpdatePreferences,
  onToggleBrowserAlerts,
  onTestBrowserAlert,
  statusMessage = null,
}: ReminderSettingsPopoverProps): React.JSX.Element | null {
  const headingId = useId();
  const leadDaysName = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [isToggling, setIsToggling] = useState(false);
  const isDesktop = useIsDesktop();
  const [desktopGeometry, setDesktopGeometry] = useState<DesktopPopoverGeometry | null>(null);

  useDismissiblePopover({
    isOpen: open,
    containerRef: triggerRef,
    portalContentRef: panelRef,
    onDismiss: onClose,
    returnFocusOnEscapeRef: triggerRef,
  });

  const measureDesktopGeometry = useCallback(() => {
    if (!isDesktop || typeof window === "undefined") {
      setDesktopGeometry(null);
      return;
    }
    const triggerEl = triggerRef.current;
    const viewportWidth = window.innerWidth || 1280;
    const viewportHeight = window.innerHeight || 800;
    const margin = 12;
    const measuredPanelHeight = panelRef.current?.scrollHeight ?? 0;
    const estimatedHeight = measuredPanelHeight > 0 ? measuredPanelHeight : 540;

    if (triggerEl === null) {
      const top = Math.max(margin, Math.min(64, viewportHeight - estimatedHeight - margin));
      setDesktopGeometry({
        top,
        right: 16,
        maxHeight: Math.max(240, viewportHeight - top - margin),
      });
      return;
    }
    const rect = triggerEl.getBoundingClientRect();
    const hasRect = rect.width > 0 || rect.height > 0;
    const preferredTop = hasRect ? Math.round(rect.bottom + 8) : 64;
    const maxTop = Math.max(margin, viewportHeight - estimatedHeight - margin);
    const top = Math.max(margin, Math.min(preferredTop, maxTop));
    const right = hasRect ? Math.max(margin, Math.round(viewportWidth - rect.right)) : 16;
    const maxHeight = Math.max(240, Math.round(viewportHeight - top - margin));
    setDesktopGeometry({ top, right, maxHeight });
  }, [isDesktop, triggerRef]);

  useLayoutEffect(() => {
    if (!open || !isDesktop) {
      setDesktopGeometry(null);
      return;
    }
    measureDesktopGeometry();
  }, [open, isDesktop, measureDesktopGeometry]);

  useEffect(() => {
    if (!open || !isDesktop || typeof window === "undefined") {
      return;
    }
    window.addEventListener("resize", measureDesktopGeometry);
    window.addEventListener("scroll", measureDesktopGeometry, true);
    return () => {
      window.removeEventListener("resize", measureDesktopGeometry);
      window.removeEventListener("scroll", measureDesktopGeometry, true);
    };
  }, [open, isDesktop, measureDesktopGeometry]);

  if (!open) {
    return null;
  }

  const isBrowserAlertsOn = permission === "granted" && preferences.browser_notifications_enabled;
  const isToggleDisabled = permission === "denied" || permission === "unsupported" || isToggling;
  const canTestBrowserAlert = permission === "granted" && preferences.browser_notifications_enabled;

  const handleToggleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const nextEnabled = event.target.checked;
    setIsToggling(true);
    void Promise.resolve(onToggleBrowserAlerts(nextEnabled)).finally(() => {
      setIsToggling(false);
    });
  };

  const panelStyle: React.CSSProperties | undefined =
    isDesktop && desktopGeometry !== null
      ? {
          top: `${desktopGeometry.top}px`,
          right: `${desktopGeometry.right}px`,
          maxHeight: `${desktopGeometry.maxHeight}px`,
        }
      : undefined;

  const popoverNode = (
    <>
      <div className={styles.backdrop} aria-hidden="true" />
      <div
        ref={panelRef}
        className={styles.panel}
        style={panelStyle}
        role="dialog"
        aria-labelledby={headingId}
      >
        <div className={styles.header}>
          <h2 id={headingId} className={styles.title}>
            Reminder settings
          </h2>
          <button
            type="button"
            className={styles.closeButton}
            onClick={onClose}
            aria-label="Close reminder settings"
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>

        <section className={styles.section} aria-label="In-app reminders">
          <h3 className={styles.sectionTitle}>In-app reminders</h3>
          <p className={styles.inAppStatus}>
            In-app calendar badges and daily summary are always on
          </p>

          <fieldset className={styles.fieldset}>
            <legend className={styles.legend}>Scheduled heads-up</legend>
            <div className={styles.radioGroup}>
              <label
                className={
                  preferences.scheduled_lead_days === 1
                    ? `${styles.radioOption} ${styles.radioOptionSelected}`
                    : styles.radioOption
                }
              >
                <input
                  type="radio"
                  name={leadDaysName}
                  className={styles.radioInput}
                  checked={preferences.scheduled_lead_days === 1}
                  onChange={() => onUpdatePreferences({ scheduled_lead_days: 1 })}
                />
                <span>Day before &amp; day of</span>
              </label>
              <label
                className={
                  preferences.scheduled_lead_days === 0
                    ? `${styles.radioOption} ${styles.radioOptionSelected}`
                    : styles.radioOption
                }
              >
                <input
                  type="radio"
                  name={leadDaysName}
                  className={styles.radioInput}
                  checked={preferences.scheduled_lead_days === 0}
                  onChange={() => onUpdatePreferences({ scheduled_lead_days: 0 })}
                />
                <span>Day of only</span>
              </label>
            </div>
          </fieldset>
        </section>

        <section className={styles.section} aria-label="Browser alerts">
          <h3 className={styles.sectionTitle}>Browser alerts</h3>

          <label
            className={
              isToggleDisabled
                ? `${styles.switchRow} ${styles.switchRowDisabled}`
                : styles.switchRow
            }
          >
            <span className={styles.switchLabel}>Browser alerts</span>
            <input
              type="checkbox"
              role="switch"
              aria-checked={isBrowserAlertsOn}
              className={styles.switchInput}
              checked={isBrowserAlertsOn}
              disabled={isToggleDisabled}
              onChange={handleToggleChange}
            />
          </label>

          {permission === "denied" ? (
            <p className={styles.permissionNote}>{DENIED_PERMISSION_NOTE}</p>
          ) : null}

          {permission === "unsupported" ? (
            <p className={styles.permissionNote}>{UNSUPPORTED_PERMISSION_NOTE}</p>
          ) : null}

          {permission === "granted" && statusMessage !== null && statusMessage.length > 0 ? (
            <p className={styles.statusNotice} role="status">
              {statusMessage}
            </p>
          ) : null}

          <p className={styles.disclosure}>{LOCAL_LIMITS_DISCLOSURE}</p>

          <div className={styles.categoryGroup}>
            {!isBrowserAlertsOn ? (
              <p className={styles.categoryHint}>Applies once Browser alerts are enabled</p>
            ) : null}

            <label
              className={
                !isBrowserAlertsOn
                  ? `${styles.checkboxRow} ${styles.checkboxRowMuted}`
                  : styles.checkboxRow
              }
            >
              <input
                type="checkbox"
                className={
                  !isBrowserAlertsOn
                    ? `${styles.checkboxInput} ${styles.checkboxInputMuted}`
                    : styles.checkboxInput
                }
                checked={preferences.notify_scheduled}
                onChange={(event) =>
                  onUpdatePreferences({ notify_scheduled: event.target.checked })
                }
              />
              <span>Scheduled tasks</span>
            </label>

            <label
              className={
                !isBrowserAlertsOn
                  ? `${styles.checkboxRow} ${styles.checkboxRowMuted}`
                  : styles.checkboxRow
              }
            >
              <input
                type="checkbox"
                className={
                  !isBrowserAlertsOn
                    ? `${styles.checkboxInput} ${styles.checkboxInputMuted}`
                    : styles.checkboxInput
                }
                checked={preferences.notify_follow_ups}
                onChange={(event) =>
                  onUpdatePreferences({ notify_follow_ups: event.target.checked })
                }
              />
              <span>Follow-up check-ins</span>
            </label>

            <label
              className={
                !isBrowserAlertsOn
                  ? `${styles.checkboxRow} ${styles.checkboxRowMuted}`
                  : styles.checkboxRow
              }
            >
              <input
                type="checkbox"
                className={
                  !isBrowserAlertsOn
                    ? `${styles.checkboxInput} ${styles.checkboxInputMuted}`
                    : styles.checkboxInput
                }
                checked={preferences.notify_gate_unlocks}
                onChange={(event) =>
                  onUpdatePreferences({ notify_gate_unlocks: event.target.checked })
                }
              />
              <span>Gate (external hold) unlocks</span>
            </label>
          </div>
        </section>

        <div className={styles.footer}>
          <button
            type="button"
            className={styles.testButton}
            disabled={!canTestBrowserAlert}
            onClick={onTestBrowserAlert}
          >
            Test browser alert
          </button>
        </div>
      </div>
    </>
  );

  return typeof document !== "undefined" ? createPortal(popoverNode, document.body) : popoverNode;
}

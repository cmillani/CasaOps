import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ReminderPreferences } from "../../domain/types";
import { DEFAULT_LOCAL_REMINDER_PREFERENCES } from "../../storage/reminderPreferences";
import {
  type BrowserNotificationPermissionState,
  ReminderSettingsPopover,
} from "./ReminderSettingsPopover";

function renderPopover(overrides?: {
  open?: boolean;
  preferences?: ReminderPreferences;
  permission?: BrowserNotificationPermissionState;
  statusMessage?: string | null;
}) {
  const triggerRef = createRef<HTMLButtonElement>();
  const onClose = vi.fn();
  const onUpdatePreferences = vi.fn();
  const onToggleBrowserAlerts = vi.fn().mockResolvedValue(undefined);
  const onTestBrowserAlert = vi.fn();

  const utils = render(
    <div>
      <button ref={triggerRef} type="button">
        Reminder trigger
      </button>
      <ReminderSettingsPopover
        open={overrides?.open ?? true}
        onClose={onClose}
        triggerRef={triggerRef}
        preferences={overrides?.preferences ?? DEFAULT_LOCAL_REMINDER_PREFERENCES}
        permission={overrides?.permission ?? "default"}
        onUpdatePreferences={onUpdatePreferences}
        onToggleBrowserAlerts={onToggleBrowserAlerts}
        onTestBrowserAlert={onTestBrowserAlert}
        statusMessage={overrides?.statusMessage ?? null}
      />
      <button type="button">Outside target</button>
    </div>,
  );

  return {
    ...utils,
    triggerRef,
    onClose,
    onUpdatePreferences,
    onToggleBrowserAlerts,
    onTestBrowserAlert,
  };
}

describe("ReminderSettingsPopover (AC-7, AC-8)", () => {
  it("renders nothing when open is false", () => {
    renderPopover({ open: false });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders in-app reminders status, scheduled heads-up selector, and honest disclosure", () => {
    const { onUpdatePreferences } = renderPopover();

    expect(screen.getByRole("dialog", { name: /reminder settings/i })).toBeInTheDocument();
    expect(
      screen.getByText("In-app calendar badges and daily summary are always on"),
    ).toBeInTheDocument();

    const dayBeforeRadio = screen.getByRole("radio", { name: /day before & day of/i });
    const dayOfOnlyRadio = screen.getByRole("radio", { name: /day of only/i });
    expect(dayBeforeRadio).toBeChecked();
    expect(dayOfOnlyRadio).not.toBeChecked();

    fireEvent.click(dayOfOnlyRadio);
    expect(onUpdatePreferences).toHaveBeenCalledWith({ scheduled_lead_days: 0 });

    expect(
      screen.getByText(
        "Pop-up browser notifications on this device. Only works while CasaOps is open — never while closed. Keep a backup reminder in your phone's calendar or clock for critical visits.",
      ),
    ).toBeInTheDocument();
  });

  it("switches scheduled heads-up back to Day before & day of when currently Day of only", () => {
    const { onUpdatePreferences } = renderPopover({
      preferences: {
        ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
        scheduled_lead_days: 0,
      },
    });

    const dayBeforeRadio = screen.getByRole("radio", { name: /day before & day of/i });
    expect(dayBeforeRadio).not.toBeChecked();
    fireEvent.click(dayBeforeRadio);
    expect(onUpdatePreferences).toHaveBeenCalledWith({ scheduled_lead_days: 1 });
  });

  it("keeps browser-only category checkboxes interactive even when the master switch is off", () => {
    const { onUpdatePreferences } = renderPopover({
      permission: "default",
      preferences: {
        ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
        browser_notifications_enabled: false,
      },
    });

    expect(screen.getByText("Applies once Browser alerts are enabled")).toBeInTheDocument();

    const scheduledCheckbox = screen.getByRole("checkbox", { name: "Scheduled tasks" });
    const followUpCheckbox = screen.getByRole("checkbox", { name: "Follow-up check-ins" });
    const gateCheckbox = screen.getByRole("checkbox", { name: "Gate (external hold) unlocks" });

    expect(scheduledCheckbox).toBeEnabled();
    expect(followUpCheckbox).toBeEnabled();
    expect(gateCheckbox).toBeEnabled();

    fireEvent.click(scheduledCheckbox);
    expect(onUpdatePreferences).toHaveBeenCalledWith({ notify_scheduled: false });

    fireEvent.click(followUpCheckbox);
    expect(onUpdatePreferences).toHaveBeenCalledWith({ notify_follow_ups: false });

    fireEvent.click(gateCheckbox);
    expect(onUpdatePreferences).toHaveBeenCalledWith({ notify_gate_unlocks: false });
  });

  it("invokes onToggleBrowserAlerts when clicking the master switch in default permission state", () => {
    const { onToggleBrowserAlerts } = renderPopover({
      permission: "default",
      preferences: {
        ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
        browser_notifications_enabled: false,
      },
    });

    const masterSwitch = screen.getByRole("switch", { name: "Browser alerts" });
    expect(masterSwitch).toBeEnabled();
    expect(masterSwitch).not.toBeChecked();

    fireEvent.click(masterSwitch);
    expect(onToggleBrowserAlerts).toHaveBeenCalledWith(true);

    expect(screen.getByRole("button", { name: "Test browser alert" })).toBeDisabled();
  });

  it("disables master switch, hides stale granted statusMessage, and shows plain-language note when permission is denied", () => {
    renderPopover({
      permission: "denied",
      statusMessage: "Browser alerts enabled — tap Test browser alert to verify",
    });

    expect(screen.getByRole("switch", { name: "Browser alerts" })).toBeDisabled();
    expect(
      screen.getByText(
        "Browser alerts are blocked for this site in your browser settings. In-app reminders remain active. Click the site-settings icon in your browser's address bar to allow notifications.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Test browser alert" })).toBeDisabled();
  });

  it("disables master switch and shows plain-language note without iOS Home Screen advice when unsupported", () => {
    renderPopover({ permission: "unsupported" });

    expect(screen.getByRole("switch", { name: "Browser alerts" })).toBeDisabled();
    expect(
      screen.getByText(
        "Browser alerts aren't available in this browser. In-app reminders remain active.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/home screen/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Test browser alert" })).toBeDisabled();
  });

  it("enables Test browser alert when granted and browser alerts are enabled, and shows statusMessage", () => {
    const { onTestBrowserAlert, onToggleBrowserAlerts } = renderPopover({
      permission: "granted",
      preferences: {
        ...DEFAULT_LOCAL_REMINDER_PREFERENCES,
        browser_notifications_enabled: true,
      },
      statusMessage: "Browser alerts enabled — tap Test browser alert to verify",
    });

    expect(
      screen.getByText("Browser alerts enabled — tap Test browser alert to verify"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Applies once Browser alerts are enabled")).not.toBeInTheDocument();

    const masterSwitch = screen.getByRole("switch", { name: "Browser alerts" });
    expect(masterSwitch).toBeChecked();
    fireEvent.click(masterSwitch);
    expect(onToggleBrowserAlerts).toHaveBeenCalledWith(false);

    const testButton = screen.getByRole("button", { name: "Test browser alert" });
    expect(testButton).toBeEnabled();
    fireEvent.click(testButton);
    expect(onTestBrowserAlert).toHaveBeenCalledTimes(1);
  });

  it("dismisses via Escape, outside pointerdown, and close button while staying open on inside clicks", () => {
    const { onClose, triggerRef } = renderPopover();

    // Clicking inside the dialog does NOT close it
    fireEvent.pointerDown(screen.getByText("In-app reminders"));
    expect(onClose).not.toHaveBeenCalled();

    // Clicking the trigger does NOT trigger outside-dismiss
    if (triggerRef.current) {
      fireEvent.pointerDown(triggerRef.current);
    }
    expect(onClose).not.toHaveBeenCalled();

    // Clicking outside closes it
    fireEvent.pointerDown(screen.getByRole("button", { name: "Outside target" }));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Pressing Escape closes it and returns focus to triggerRef
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(triggerRef.current);

    // Clicking Close button closes it
    fireEvent.click(screen.getByRole("button", { name: /close reminder settings/i }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

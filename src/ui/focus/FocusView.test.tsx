import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CasaOpsGraph, createEmptyGraph } from "../../domain";
import { DEFAULT_NOW } from "../../test/domainFixtures";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext } from "../state/context";
import {
  CasaOpsSyncContext,
  type CasaOpsSyncContextValue,
  DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
} from "../state/syncContext";
import { FocusView } from "./FocusView";

function buildFocusBadgeGraph(): CasaOpsGraph {
  const ts = DEFAULT_NOW;
  return {
    ...createEmptyGraph(),
    tasks: {
      tk_wait_overdue: {
        id: "tk_wait_overdue",
        title: "Await quote",
        status: "todo",
        priority: "P1",
        execution_type: "outreach",
        ball_in_court: "external",
        parent_id: null,
        follow_up_date: "2026-04-08",
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      tk_paused: {
        id: "tk_paused",
        title: "Paused prep",
        status: "deferred",
        priority: "P2",
        execution_type: "diy",
        ball_in_court: "me",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      tk_blocked: {
        id: "tk_blocked",
        title: "Active dependent",
        status: "todo",
        priority: "P1",
        execution_type: "diy",
        ball_in_court: "me",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    edges: {
      depends_on: [{ from_id: "tk_blocked", to_id: "tk_paused" }],
      advances: [],
      fulfills: [],
      in_space: [],
      in_bundle: [],
      has_contact: [],
      targets: [],
    },
  };
}

describe("FocusView", () => {
  let restoreViewport: (() => void) | null = null;

  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it("renders persistent and volatile Empty Onboarding cards with all 3 actions", () => {
    restoreViewport = mockViewport("mobile");
    const openCapture = vi.fn();
    const openImportModal = vi.fn();
    const loadSampleHousehold = vi.fn(async () => true);

    const persistentCtx = createMockAppContext({
      bootStatus: "empty",
      isEmpty: true,
      persistenceMode: "persistent",
      openCapture,
      openImportModal,
      loadSampleHousehold,
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={persistentCtx}>
        <FocusView />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText("Your household workspace is ready")).toBeInTheDocument();
    expect(screen.getByText(/100% offline on this device/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /\+ Capture First Item/i }));
    expect(openCapture).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Import JSON Backup" }));
    expect(openImportModal).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Load Sample Household" }));
    expect(loadSampleHousehold).toHaveBeenCalledTimes(1);

    const volatileCtx = createMockAppContext({
      bootStatus: "volatile_empty",
      isEmpty: true,
      persistenceMode: "volatile",
    });

    rerender(
      <CasaOpsAppContext.Provider value={volatileCtx}>
        <FocusView />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText(/Export JSON before closing this temporary tab/i)).toBeInTheDocument();
  });

  it("renders segment alert badges matching derived.focus_badges, switches segments, and handles dismissible demo banner", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildFocusBadgeGraph();
    const navigateFocusSegment = vi.fn();
    const clearSampleData = vi.fn(async () => true);
    const dismissDemoBanner = vi.fn();

    const ctx = createMockAppContext({
      graph,
      today: "2026-04-10",
      isDemoActive: true,
      isDemoBannerDismissed: false,
      navigateFocusSegment,
      clearSampleData,
      dismissDemoBanner,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <FocusView />
      </CasaOpsAppContext.Provider>,
    );

    // Demo banner
    expect(screen.getByText(/Sample household \(demo\)/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear sample data" }));
    expect(clearSampleData).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /Dismiss sample data banner/i }));
    expect(dismissDemoBanner).toHaveBeenCalledTimes(1);

    // Segment tabs with conditional badges
    const tablist = screen.getByRole("tablist", { name: /Focus queues/i });
    expect(tablist).toBeInTheDocument();
    const doNowTab = screen.getByRole("tab", { name: "Do Now" });
    const waitingTab = screen.getByRole("tab", { name: "Waiting, 1 overdue" });
    const blockedTab = screen.getByRole("tab", { name: "Blocked and Parked, 1 conflict" });

    expect(doNowTab).toHaveAttribute("aria-selected", "true");
    fireEvent.click(waitingTab);
    expect(navigateFocusSegment).toHaveBeenCalledWith("waiting");
    fireEvent.click(blockedTab);
    expect(navigateFocusSegment).toHaveBeenCalledWith("blocked");
  });

  it("hides demo banner when dismissed and renders Waiting and Blocked segments", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildFocusBadgeGraph();

    const waitingCtx = createMockAppContext({
      graph,
      today: "2026-04-10",
      isDemoActive: true,
      isDemoBannerDismissed: true,
      route: {
        pillar: "focus",
        focusMode: "queues",
        focusSegment: "waiting",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={waitingCtx}>
        <FocusView />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.queryByText(/Sample household \(demo\)/i)).not.toBeInTheDocument();
    expect(screen.getByText("Waiting on Third Parties")).toBeInTheDocument();

    const blockedCtx = createMockAppContext({
      graph,
      today: "2026-04-10",
      route: {
        pillar: "focus",
        focusMode: "queues",
        focusSegment: "blocked",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
    });

    rerender(
      <CasaOpsAppContext.Provider value={blockedCtx}>
        <FocusView />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByRole("heading", { name: "Blocked" })).toBeInTheDocument();
  });

  it("renders Cloud Sync sign-in CTA, inline signing-in progress with Cancel, auth error alert, and sample-blocked notice on Empty State", () => {
    restoreViewport = mockViewport("mobile");
    const signInSync = vi.fn(async () => false);
    const cancelSignIn = vi.fn();
    const emptyCtx = createMockAppContext({
      bootStatus: "empty",
      isEmpty: true,
      persistenceMode: "persistent",
    });

    const syncCtx: CasaOpsSyncContextValue = {
      ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
      sync: {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
        status: "local_only",
        last_error: {
          code: "AUTH_POPUP_BLOCKED",
          message: "Sign-in popup was blocked — allow popups for CasaOps and try again.",
        },
      },
      isConfigured: true,
      isSignedIn: false,
      signInSync,
      cancelSignIn,
    };

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={emptyCtx}>
        <CasaOpsSyncContext.Provider value={syncCtx}>
          <FocusView />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    expect(
      screen.getByText(
        /Works offline on this device — or sign in with Google to sync your household across devices\./i,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/100% offline/i)).not.toBeInTheDocument();

    const signInButton = screen.getByRole("button", {
      name: /Sign in with Google to load your household/i,
    });
    fireEvent.click(signInButton);
    expect(signInSync).toHaveBeenCalledTimes(1);

    expect(screen.getByRole("alert")).toHaveTextContent(
      /Sign-in popup was blocked — allow popups for CasaOps and try again\./i,
    );

    // Signing in: disables CTA, renders ProgressSpinner + "Signing in…", and inline cancelable status row
    rerender(
      <CasaOpsAppContext.Provider value={emptyCtx}>
        <CasaOpsSyncContext.Provider
          value={{
            ...syncCtx,
            sync: {
              ...syncCtx.sync,
              status: "connecting",
              activity_phase: "signing_in",
              user: null,
              last_error: null,
            },
            isSignedIn: false,
          }}
        >
          <FocusView />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    const signingInButton = screen.getByRole("button", { name: /Signing in…/i });
    expect(signingInButton).toBeDisabled();
    expect(signingInButton.querySelector('[data-size="sm"]')).not.toBeNull();
    const statusRow = screen.getByRole("status");
    expect(statusRow).toHaveTextContent(/Waiting for Google sign-in…/i);
    const cancelButton = screen.getByRole("button", { name: /^Cancel$/i });
    fireEvent.click(cancelButton);
    expect(cancelSignIn).toHaveBeenCalledTimes(1);

    // Cancel button is gated on sync.user === null
    rerender(
      <CasaOpsAppContext.Provider value={emptyCtx}>
        <CasaOpsSyncContext.Provider
          value={{
            ...syncCtx,
            sync: {
              ...syncCtx.sync,
              status: "connecting",
              activity_phase: "signing_in",
              user: { uid: "u_1", display_name: "Alex", email: "alex@example.test" },
              last_error: null,
            },
            isSignedIn: false,
          }}
        >
          <FocusView />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.queryByRole("button", { name: /^Cancel$/i })).not.toBeInTheDocument();

    // Initial pull loading is now owned cross-pillar by AppShell, not FocusView
    rerender(
      <CasaOpsAppContext.Provider value={emptyCtx}>
        <CasaOpsSyncContext.Provider
          value={{
            ...syncCtx,
            sync: {
              ...syncCtx.sync,
              status: "connecting",
              is_initial_pull_loading: true,
              last_error: null,
            },
            isSignedIn: true,
          }}
        >
          <FocusView />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText("Your household workspace is ready")).toBeInTheDocument();
    expect(screen.queryByText(/Loading your household from Cloud Sync/i)).not.toBeInTheDocument();

    // Signed in (even before connected, e.g. access_pending) -> Load Sample Household is disabled
    rerender(
      <CasaOpsAppContext.Provider value={emptyCtx}>
        <CasaOpsSyncContext.Provider
          value={{
            ...syncCtx,
            sync: {
              ...syncCtx.sync,
              status: "access_pending",
              is_initial_pull_loading: false,
              last_error: null,
            },
            isConnected: false,
            isSignedIn: true,
          }}
        >
          <FocusView />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    const sampleBtn = screen.getByRole("button", { name: /Load Sample Household/i });
    expect(sampleBtn).toBeDisabled();
    expect(screen.getByText(/unavailable while signed in to Cloud Sync/i)).toBeInTheDocument();
  });

  it("renders Cloud Sync sign-in CTA, signing-in progress with Cancel, and inline error in Sample Household banner when signed out", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildFocusBadgeGraph();
    const signInSync = vi.fn(async () => false);
    const cancelSignIn = vi.fn();
    const demoCtx = createMockAppContext({
      graph,
      today: "2026-04-10",
      isDemoActive: true,
      isDemoBannerDismissed: false,
    });
    const syncCtx: CasaOpsSyncContextValue = {
      ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
      sync: {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
        status: "local_only",
        last_error: {
          code: "AUTH_FAILED",
          message: "Google sign-in failed. Please retry.",
        },
      },
      isConfigured: true,
      isSignedIn: false,
      signInSync,
      cancelSignIn,
    };

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={demoCtx}>
        <CasaOpsSyncContext.Provider value={syncCtx}>
          <FocusView />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /Sign in with Google to load your household/i }),
    );
    expect(signInSync).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent(/Google sign-in failed\. Please retry\./i);

    // Signing in inside Sample Household demo banner
    rerender(
      <CasaOpsAppContext.Provider value={demoCtx}>
        <CasaOpsSyncContext.Provider
          value={{
            ...syncCtx,
            sync: {
              ...syncCtx.sync,
              status: "connecting",
              activity_phase: "signing_in",
              user: null,
              last_error: null,
            },
            isSignedIn: false,
          }}
        >
          <FocusView />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    const signingInButton = screen.getByRole("button", { name: /Signing in…/i });
    expect(signingInButton).toBeDisabled();
    expect(signingInButton.querySelector('[data-size="sm"]')).not.toBeNull();
    expect(screen.getByText(/Waiting for Google sign-in…/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Cancel$/i }));
    expect(cancelSignIn).toHaveBeenCalledTimes(1);
  });

  it("renders Queues | Calendar switcher with badge, shows DailyReminderBanner only in Queues mode, and wires CalendarView (AC-3, AC-7, AC-8)", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildFocusBadgeGraph();
    const navigateFocusCalendar = vi.fn();
    const navigateFocusQueues = vi.fn();
    const dismissDailyReminderBanner = vi.fn();
    const setCalendarStart = vi.fn();
    const openCapture = vi.fn();

    const queuesCtx = createMockAppContext({
      graph,
      today: "2026-04-10",
      navigateFocusCalendar,
      navigateFocusQueues,
      dismissDailyReminderBanner,
      setCalendarStart,
      openCapture,
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={queuesCtx}>
        <FocusView />
      </CasaOpsAppContext.Provider>,
    );

    const modeTablist = screen.getByRole("tablist", { name: /Focus views/i });
    expect(modeTablist).toBeInTheDocument();

    const queuesTab = screen.getByRole("tab", { name: "Queues" });
    const calendarTab = screen.getByRole("tab", { name: /Calendar, 1 overdue/i });
    const routinesTab = screen.getByRole("tab", { name: "Routines" });
    expect(queuesTab).toHaveAttribute("aria-selected", "true");
    expect(calendarTab).toHaveAttribute("aria-selected", "false");
    expect(routinesTab).toHaveAttribute("aria-selected", "false");
    // Routines tab is intentionally badge-free
    expect(routinesTab.textContent).toBe("Routines");

    // DailyReminderBanner appears in Queues mode
    expect(screen.getByRole("region", { name: /Daily reminder summary/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open Calendar" }));
    expect(navigateFocusCalendar).toHaveBeenCalledWith({ start: null });

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(dismissDailyReminderBanner).toHaveBeenCalledTimes(1);

    fireEvent.click(calendarTab);
    expect(navigateFocusCalendar).toHaveBeenCalledTimes(2);

    // Switch to Calendar mode -> DailyReminderBanner is hidden and CalendarView renders
    const calendarCtx = createMockAppContext({
      graph,
      today: "2026-04-10",
      navigateFocusCalendar,
      navigateFocusQueues,
      dismissDailyReminderBanner,
      setCalendarStart,
      openCapture,
      route: {
        pillar: "focus",
        focusMode: "calendar",
        focusSegment: "waiting",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
    });

    rerender(
      <CasaOpsAppContext.Provider value={calendarCtx}>
        <FocusView />
      </CasaOpsAppContext.Provider>,
    );

    expect(
      screen.queryByRole("region", { name: /Daily reminder summary/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: /Focus queues/i })).not.toBeInTheDocument();
    expect(screen.getByRole("tabpanel", { name: "Calendar" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Queues" }));
    expect(navigateFocusQueues).toHaveBeenCalledTimes(1);
  });

  it("wires badge-free Routines tab to navigateFocusRoutines and renders RoutinesView in routines mode (AC-7)", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildFocusBadgeGraph();
    const navigateFocusRoutines = vi.fn();

    const queuesCtx = createMockAppContext({
      graph,
      today: "2026-04-10",
      navigateFocusRoutines,
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={queuesCtx}>
        <FocusView />
      </CasaOpsAppContext.Provider>,
    );

    const routinesTab = screen.getByRole("tab", { name: "Routines" });
    expect(routinesTab.textContent).toBe("Routines");
    fireEvent.click(routinesTab);
    expect(navigateFocusRoutines).toHaveBeenCalledTimes(1);

    const routinesCtx = createMockAppContext({
      graph,
      today: "2026-04-10",
      navigateFocusRoutines,
      route: {
        pillar: "focus",
        focusMode: "routines",
        focusSegment: "waiting",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
    });

    rerender(
      <CasaOpsAppContext.Provider value={routinesCtx}>
        <FocusView />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByRole("tab", { name: "Routines" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Routines" })).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: /Daily reminder summary/i }),
    ).not.toBeInTheDocument();
  });
});

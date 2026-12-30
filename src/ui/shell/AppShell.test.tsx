import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyGraph } from "../../domain";
import { DEFAULT_NOW } from "../../test/domainFixtures";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import {
  CasaOpsSyncContext,
  type CasaOpsSyncContextValue,
  DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
} from "../state/syncContext";
import { AppShell, type AppShellProps } from "./AppShell";

let restoreViewport: (() => void) | null = null;

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  restoreViewport?.();
  restoreViewport = null;
});

function createMockSyncContext(
  overrides: Partial<CasaOpsSyncContextValue> = {},
): CasaOpsSyncContextValue {
  return {
    ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
    ...overrides,
    sync: {
      ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
      ...overrides.sync,
    },
  };
}

function renderShell(
  overrides: Partial<CasaOpsAppContextValue> = {},
  props: Partial<AppShellProps> = {},
  syncOverrides: Partial<CasaOpsSyncContextValue> = {},
) {
  const ctx = createMockAppContext(overrides);
  const syncCtx = createMockSyncContext(syncOverrides);
  const utils = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <CasaOpsSyncContext.Provider value={syncCtx}>
        <AppShell {...props}>
          <div data-testid="focus-content">Focus Workspace</div>
        </AppShell>
      </CasaOpsSyncContext.Provider>
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, syncCtx, ...utils };
}

describe("AppShell", () => {
  it("renders desktop left rail, utility header, and navigates between pillars", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const navigatePillar = vi.fn();
    const openCapture = vi.fn();
    const openQuickSearch = vi.fn();

    renderShell({ navigatePillar, openCapture, openQuickSearch });

    expect(screen.getByTestId("focus-content")).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: /Primary navigation/i });
    expect(nav).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Capture/i }));
    expect(openCapture).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Search everything/i }));
    expect(openQuickSearch).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /^Explore$/i }));
    expect(navigatePillar).toHaveBeenCalledWith("explore");
  });

  it("renders mobile bottom nav + FAB and hides both when isRefinementNoteFocused is true (AC-7)", () => {
    restoreViewport = mockViewport("mobile");
    const { unmount } = renderShell({ isRefinementNoteFocused: false });

    expect(screen.getByRole("navigation", { name: /Primary navigation/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Capture new item/i })).toBeTruthy();
    unmount();

    renderShell({ isRefinementNoteFocused: true });
    expect(screen.queryByRole("navigation", { name: /Primary navigation/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Capture new item/i })).toBeNull();
  });

  it("renders calm placeholder slots for Explore and Graph and custom slots when provided", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const navigatePillar = vi.fn();
    const openQuickSearch = vi.fn();

    const { unmount } = renderShell({
      route: {
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
      navigatePillar,
      openQuickSearch,
    });
    expect(
      screen.getByText(/Browse by room, vendor combo, or contact — coming next/i),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Back to Focus/i }));
    expect(navigatePillar).toHaveBeenCalledWith("focus");
    await user.click(screen.getByRole("button", { name: /Open Quick Search/i }));
    expect(openQuickSearch).toHaveBeenCalledTimes(1);
    unmount();

    const { unmount: unmountGraph } = renderShell({
      route: {
        pillar: "graph",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
    });
    expect(screen.getByText(/Dependency map — coming next/i)).toBeTruthy();
    unmountGraph();

    renderShell(
      {
        route: {
          pillar: "explore",
          focusMode: "queues",
          focusSegment: "do-now",
          calendarStart: null,
          explorePerspective: "spaces",
          inspectId: null,
          graphFocusId: null,
          graphMode: null,
        },
      },
      { exploreSlot: <div data-testid="custom-explore">Custom Explore</div> },
    );
    expect(screen.getByTestId("custom-explore")).toBeTruthy();
  });

  it("triggers Cmd/Ctrl+K, /, and C globally, and suppresses all shortcuts inside inputs, contenteditable, and modals", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const openQuickSearch = vi.fn();
    const openCapture = vi.fn();

    const ctx = createMockAppContext({ openQuickSearch, openCapture });
    const { rerender } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <AppShell>
          <input aria-label="Sample text field" />
          <textarea aria-label="Sample textarea" />
          <select aria-label="Sample select">
            <option value="a">A</option>
          </select>
          <div contentEditable suppressContentEditableWarning data-testid="editable-div">
            Editable
          </div>
        </AppShell>
      </CasaOpsAppContext.Provider>,
    );

    // Outside inputs -> shortcuts work
    await user.keyboard("{Control>}k{/Control}");
    expect(openQuickSearch).toHaveBeenCalledTimes(1);
    await user.keyboard("/");
    expect(openQuickSearch).toHaveBeenCalledTimes(2);
    await user.keyboard("c");
    expect(openCapture).toHaveBeenCalledTimes(1);

    // Inside <input> -> suppressed (including Ctrl+K)
    const input = screen.getByLabelText("Sample text field");
    await user.click(input);
    await user.keyboard("{Control>}k{/Control}/c");
    expect(openQuickSearch).toHaveBeenCalledTimes(2);
    expect(openCapture).toHaveBeenCalledTimes(1);

    // Inside <textarea> -> suppressed
    const textarea = screen.getByLabelText("Sample textarea");
    await user.click(textarea);
    await user.keyboard("{Control>}k{/Control}/c");
    expect(openQuickSearch).toHaveBeenCalledTimes(2);
    expect(openCapture).toHaveBeenCalledTimes(1);

    // Inside <select> -> suppressed
    const select = screen.getByLabelText("Sample select");
    select.focus();
    await user.keyboard("{Control>}k{/Control}/c");
    expect(openQuickSearch).toHaveBeenCalledTimes(2);
    expect(openCapture).toHaveBeenCalledTimes(1);

    // Inside [contenteditable] -> suppressed
    const editable = screen.getByTestId("editable-div");
    editable.focus();
    await user.keyboard("{Control>}k{/Control}/c");
    expect(openQuickSearch).toHaveBeenCalledTimes(2);
    expect(openCapture).toHaveBeenCalledTimes(1);

    // When a modal dialog is open -> suppressed
    (document.activeElement as HTMLElement | null)?.blur();
    const modalCtx = createMockAppContext({
      openQuickSearch,
      openCapture,
      importModalOpen: true,
    });
    rerender(
      <CasaOpsAppContext.Provider value={modalCtx}>
        <AppShell>
          <div>Background</div>
        </AppShell>
      </CasaOpsAppContext.Provider>,
    );
    await user.keyboard("{Control>}k{/Control}/c");
    expect(openQuickSearch).toHaveBeenCalledTimes(2);
    expect(openCapture).toHaveBeenCalledTimes(1);
  });

  it("renders QUOTA_EXCEEDED Unsaved banner, volatile banners, database version banner, and loading skeleton (AC-11)", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const graph = {
      ...createEmptyGraph(),
      spaces: {
        s1: {
          id: "s1",
          title: "Garage",
          description: "",
          parent_id: null,
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
    };
    const retrySaveUnsaved = vi.fn(async () => true);
    const downloadUnsavedBackup = vi.fn(() => true);
    const requestDiscardUnsaved = vi.fn();

    const { unmount } = renderShell({
      graph,
      unsavedState: { graph, pendingRemoteRevision: null },
      retrySaveUnsaved,
      downloadUnsavedBackup,
      requestDiscardUnsaved,
    });

    expect(
      screen.getByText(/Browser storage is full — your latest change is not saved locally/i),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Retry Save/i }));
    expect(retrySaveUnsaved).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: /Download Unsaved Backup/i }));
    expect(downloadUnsavedBackup).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: /Discard & Reload/i }));
    expect(requestDiscardUnsaved).toHaveBeenCalledTimes(1);
    unmount();

    // Volatile empty omits Export JSON button
    const { unmount: unmountVolEmpty } = renderShell({
      persistenceMode: "volatile",
      bootStatus: "volatile_empty",
      isEmpty: true,
    });
    expect(
      screen.getByText(/Temporary browser session — items stay in this tab only/i),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Export JSON/i })).toBeNull();
    unmountVolEmpty();

    // Volatile ready shows Export JSON button
    const exportBackupJson = vi.fn(async () => true);
    const { unmount: unmountVolReady } = renderShell({
      graph,
      persistenceMode: "volatile",
      bootStatus: "volatile_ready",
      isEmpty: false,
      exportBackupJson,
    });
    expect(
      screen.getByText(/Temporary browser session — export JSON to save your changes/i),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Export JSON/i }));
    expect(exportBackupJson).toHaveBeenCalledTimes(1);
    unmountVolReady();

    // DATABASE_VERSION_CHANGE reload banner
    const { unmount: unmountDb } = renderShell({
      databaseVersionChanged: true,
    });
    expect(
      screen.getByText(
        /CasaOps was updated in another tab\. Reload this page to continue safely\./i,
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Reload$/i })).toBeTruthy();
    unmountDb();

    // Loading skeleton
    renderShell({ bootStatus: "loading" });
    expect(screen.getByLabelText(/Loading household data/i)).toBeTruthy();
  });

  it("handles mobile header search, FAB capture with refinement offset, remote-conflict unsaved banner, errorNotice dismiss, and Graph slot", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("mobile");
    const openQuickSearch = vi.fn();
    const openCapture = vi.fn();
    const navigatePillar = vi.fn();
    const dismissErrorNotice = vi.fn();
    const graph = createEmptyGraph();

    const { unmount } = renderShell({
      openQuickSearch,
      openCapture,
      navigatePillar,
      dismissErrorNotice,
      errorNotice: "Could not save task",
      unsavedState: { graph, pendingRemoteRevision: 9 },
      refinement: {
        id: 1,
        summary: "Marked done",
        targetEntityId: "t1",
        targetEntityType: "task",
        showDatePresets: false,
        showNoteAction: true,
        canUndo: true,
        undoLabel: "Undo",
        promotions: [],
      },
    });

    expect(
      screen.getByText(/Browser storage is full, and another tab saved newer changes/i),
    ).toBeTruthy();
    expect(screen.getByText(/Could not save task/i)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Dismiss error/i }));
    expect(dismissErrorNotice).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Quick Search/i }));
    expect(openQuickSearch).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Capture new item/i }));
    expect(openCapture).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /^Graph$/i }));
    expect(navigatePillar).toHaveBeenCalledWith("graph");
    unmount();

    const { unmount: unmountTimeout } = renderShell({
      unsavedState: { graph, pendingRemoteRevision: null, reason: "STORAGE_TIMEOUT" },
    });
    expect(screen.getByText(/Local browser storage stopped responding/i)).toBeTruthy();
    expect(screen.queryByText(/Browser storage is full/i)).toBeNull();
    unmountTimeout();

    const { unmount: unmountUnavailable } = renderShell({
      unsavedState: { graph, pendingRemoteRevision: null, reason: "STORAGE_UNAVAILABLE" },
    });
    expect(screen.getByText(/Browser storage is unavailable/i)).toBeTruthy();
    unmountUnavailable();

    // Graph placeholder buttons & custom graphSlot
    const { unmount: unmountPlaceholder } = renderShell({
      route: {
        pillar: "graph",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
      navigatePillar,
      openQuickSearch,
    });
    await user.click(screen.getByRole("button", { name: /Back to Focus/i }));
    expect(navigatePillar).toHaveBeenCalledWith("focus");
    await user.click(screen.getByRole("button", { name: /Open Quick Search/i }));
    expect(openQuickSearch).toHaveBeenCalledTimes(2);
    unmountPlaceholder();

    renderShell(
      {
        route: {
          pillar: "graph",
          focusMode: "queues",
          focusSegment: "do-now",
          calendarStart: null,
          explorePerspective: "spaces",
          inspectId: null,
          graphFocusId: null,
          graphMode: null,
        },
      },
      { graphSlot: <div data-testid="custom-graph">Custom Graph</div> },
    );
    expect(screen.getByTestId("custom-graph")).toBeTruthy();
  });

  it("renders 6 indented Explore entity sub-links on desktop left rail with live counts and aria-current='page' (AC-1)", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const navigateExplorePerspective = vi.fn();

    const graph = {
      ...createEmptyGraph(),
      spaces: {
        s1: {
          id: "s1",
          title: "Kitchen",
          description: "",
          parent_id: null,
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
        s2: {
          id: "s2",
          title: "Bath",
          description: "",
          parent_id: null,
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
    };

    renderShell({
      graph,
      navigateExplorePerspective,
      route: {
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
    });

    const spacesLink = screen.getByRole("link", { name: /Spaces/i });
    expect(spacesLink).toHaveAttribute("aria-current", "page");
    expect(spacesLink).toHaveTextContent("2");

    const gatesLink = screen.getByRole("link", { name: /Gates/i });
    expect(gatesLink).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: /Deliverables/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Tasks/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Bundles/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Contacts/i })).toBeInTheDocument();

    await user.click(gatesLink);
    expect(navigateExplorePerspective).toHaveBeenCalledWith("gates");
  });

  it.each<{
    readonly label: string;
    readonly override: Partial<CasaOpsAppContextValue>;
  }>([
    { label: "bulkWireModal", override: { bulkWireModal: { bundleId: "b1" } } },
    { label: "deleteEntityModalId", override: { deleteEntityModalId: "t1" } },
    { label: "createModal", override: { createModal: { kind: "bundle" } } },
    {
      label: "specsPreviewTarget",
      override: { specsPreviewTarget: { entityType: "task", entityId: "t1" } },
    },
    {
      label: "discoveryExpansionTaskId",
      override: { discoveryExpansionTaskId: "t_disc" },
    },
  ])("suppresses global shortcuts when $label is active (AC-1)", async ({ override }) => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const openQuickSearch = vi.fn();
    const openCapture = vi.fn();

    renderShell({ openQuickSearch, openCapture, ...override });

    await user.keyboard("{Control>}k{/Control}/c");
    expect(openQuickSearch).not.toHaveBeenCalled();
    expect(openCapture).not.toHaveBeenCalled();
  });

  it("passes contextual CaptureContext when clicking + Capture from Focus -> Do Now and Focus -> Waiting", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const openCapture = vi.fn();

    const { unmount } = renderShell({
      openCapture,
      route: {
        pillar: "focus",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
    });

    await user.click(screen.getByRole("button", { name: /Capture/i }));
    expect(openCapture).toHaveBeenLastCalledWith({ sourceView: "focus_do_now" });
    unmount();

    restoreViewport();
    restoreViewport = mockViewport("mobile");

    renderShell({
      openCapture,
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

    await user.click(screen.getByRole("button", { name: /Capture new item/i }));
    expect(openCapture).toHaveBeenLastCalledWith({
      defaultBallInCourt: "external",
      sourceView: "focus_waiting",
    });
  });

  it("inherits inspected entity CaptureContext from drawerStack (space, bundle, contact, deliverable, gate, task) and overrides Focus Waiting on + Capture and C shortcut", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const openCapture = vi.fn();

    const graph = {
      ...createEmptyGraph(),
      spaces: {
        sp_1: {
          id: "sp_1",
          title: "Bath 1",
          description: "",
          parent_id: null,
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
      bundles: {
        bn_1: {
          id: "bn_1",
          title: "Glazing Combo",
          kind: "vendor_quote" as const,
          description: "",
          notes: "",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
      contacts: {
        ct_1: {
          id: "ct_1",
          name: "Alex Rivera",
          role_or_trade: "Glazier",
          phone: "",
          email: "",
          notes: "",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
      deliverables: {
        dl_1: {
          id: "dl_1",
          title: "Shower Enclosure",
          status: "planned" as const,
          priority: "P1" as const,
          description: "",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
      gates: {
        gt_1: {
          id: "gt_1",
          title: "HOA Approval",
          status: "locked" as const,
          priority: "P1" as const,
          ball_in_court: "external" as const,
          parent_id: null,
          unlock_date: null,
          follow_up_date: null,
          description: "",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
      tasks: {
        tk_std: {
          id: "tk_std",
          title: "Install trim",
          status: "todo" as const,
          priority: "P2" as const,
          execution_type: "diy" as const,
          ball_in_court: "me" as const,
          parent_id: null,
          follow_up_date: null,
          scheduled_date: null,
          recurrence: null,
          description: "",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
        tk_disc: {
          id: "tk_disc",
          title: "Research fan models",
          status: "todo" as const,
          priority: "P2" as const,
          execution_type: "discovery" as const,
          ball_in_court: "me" as const,
          parent_id: null,
          follow_up_date: null,
          scheduled_date: null,
          recurrence: null,
          description: "",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
    };

    const waitingRoute = {
      pillar: "focus" as const,
      focusMode: "queues" as const,
      focusSegment: "waiting" as const,
      calendarStart: null,
      explorePerspective: "spaces" as const,
      inspectId: null,
      graphFocusId: null,
      graphMode: null,
    };

    const cases = [
      {
        drawerStack: ["sp_1"],
        expected: { spaceId: "sp_1", sourceView: "space_detail" },
      },
      {
        drawerStack: ["sp_1", "bn_1"],
        expected: { bundleId: "bn_1", sourceView: "bundle_detail" },
      },
      {
        drawerStack: ["ct_1"],
        expected: { contactId: "ct_1", sourceView: "contact_detail" },
      },
      {
        drawerStack: ["dl_1"],
        expected: { fulfillsDeliverableId: "dl_1", sourceView: "deliverable_detail" },
      },
      {
        drawerStack: ["gt_1"],
        expected: { advancesGateId: "gt_1", sourceView: "gate_detail" },
      },
      {
        drawerStack: ["tk_std"],
        expected: { parentTaskId: "tk_std", sourceTaskId: "tk_std", sourceView: "task_detail" },
      },
      {
        drawerStack: ["tk_disc"],
        expected: { sourceTaskId: "tk_disc", sourceView: "task_detail" },
      },
    ];

    for (const testCase of cases) {
      openCapture.mockClear();
      const { unmount } = renderShell({
        graph,
        route: waitingRoute,
        drawerStack: testCase.drawerStack,
        openCapture,
      });

      await user.click(screen.getByRole("button", { name: /Capture/i }));
      expect(openCapture).toHaveBeenLastCalledWith(testCase.expected);

      // C shortcut also inherits the top-most inspected entity and overrides Focus -> Waiting
      await user.keyboard("c");
      expect(openCapture).toHaveBeenLastCalledWith(testCase.expected);

      unmount();
    }
  });

  it("renders StageStatusPanel during local startup and reveals slow-startup hint at bootSlowHintMs (AC-7)", () => {
    vi.useFakeTimers();
    restoreViewport = mockViewport("mobile");

    const { rerender, unmount } = renderShell({ bootStatus: "loading" }, { bootSlowHintMs: 3_000 });

    expect(screen.getByText("Opening your household…")).toBeInTheDocument();
    expect(
      screen.getByRole("progressbar", { name: "Opening your household…" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Still opening your household/i)).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3_000);
    });

    expect(
      screen.getByText(
        /Still opening your household — if CasaOps is open in another window, this may take a moment…/i,
      ),
    ).toBeInTheDocument();

    // Clears cleanly once boot finishes
    const readyCtx = createMockAppContext({ bootStatus: "ready" });
    rerender(
      <CasaOpsAppContext.Provider value={readyCtx}>
        <CasaOpsSyncContext.Provider value={DEFAULT_UNCONFIGURED_SYNC_CONTEXT}>
          <AppShell bootSlowHintMs={3_000}>
            <div data-testid="focus-content">Focus Workspace</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.queryByText("Opening your household…")).not.toBeInTheDocument();
    expect(screen.getByTestId("focus-content")).toBeInTheDocument();
    unmount();
  });

  it("renders sticky header hairline progress bar on desktop and mobile when syncing, omits when unconfigured, and suppresses during InitialSyncLoadingCard (AC-6)", () => {
    restoreViewport = mockViewport("desktop");

    // Unconfigured -> no hairline progress bar
    const { unmount: unmountUnconf } = renderShell(
      { bootStatus: "ready", isEmpty: false },
      {},
      { sync: { ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync, status: "unconfigured" } },
    );
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    unmountUnconf();

    // Desktop syncing on populated device -> renders hairline bar
    const { unmount: unmountDesk } = renderShell(
      { bootStatus: "ready", isEmpty: false },
      {},
      {
        isConfigured: true,
        isConnected: true,
        isSignedIn: true,
        sync: {
          ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
          status: "syncing",
          activity_phase: "uploading_household",
          is_initial_pull_loading: false,
        },
      },
    );
    const desktopBar = screen.getByRole("progressbar");
    expect(desktopBar).toHaveAttribute("data-variant", "hairline");
    expect(desktopBar.closest("header")).not.toBeNull();
    unmountDesk();

    // Mobile connecting -> renders hairline bar
    restoreViewport();
    restoreViewport = mockViewport("mobile");
    const { unmount: unmountMob } = renderShell(
      { bootStatus: "ready", isEmpty: false },
      {},
      {
        isConfigured: true,
        isSignedIn: true,
        sync: {
          ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
          status: "connecting",
          activity_phase: "checking_access",
          is_initial_pull_loading: false,
        },
      },
    );
    const mobileBar = screen.getByRole("progressbar");
    expect(mobileBar).toHaveAttribute("data-variant", "hairline");
    expect(mobileBar.closest("header")).not.toBeNull();
    unmountMob();

    // While InitialSyncLoadingCard is mounted -> hairline bar suppressed, DataBackupMenu spinner suppressed
    renderShell(
      { bootStatus: "empty", isEmpty: true },
      {},
      {
        isConfigured: true,
        isSignedIn: true,
        sync: {
          ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
          status: "syncing",
          activity_phase: "pulling_household",
          is_initial_pull_loading: true,
          user: { uid: "u1", display_name: "Alex", email: "alex@example.test" },
        },
      },
    );
    expect(screen.getByRole("heading", { name: "Loading your household" })).toBeInTheDocument();
    expect(document.querySelector('header [data-variant="hairline"]')).toBeNull();
    expect(document.querySelector('header [data-spinner-variant="arc"]')).toBeNull();
  });

  it("renders InitialSyncLoadingCard across Focus, Explore, and Graph with phase copy, 5s stall actions, Try Again reset, and Use Offline latch preventing 15s Initial Sync Paused (AC-5)", () => {
    vi.useFakeTimers();
    restoreViewport = mockViewport("desktop");

    const retryInitialSync = vi.fn(async () => true);
    const openSyncModal = vi.fn();
    const signedInUser = { uid: "u1", display_name: "Alex", email: "alex@example.test" };

    const makeSync = (
      overrides: Partial<CasaOpsSyncContextValue["sync"]> = {},
    ): CasaOpsSyncContextValue =>
      createMockSyncContext({
        isConfigured: true,
        isSignedIn: true,
        retryInitialSync,
        openSyncModal,
        sync: {
          ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
          status: "syncing",
          is_initial_pull_loading: true,
          activity_phase: "checking_access",
          user: signedInUser,
          ...overrides,
        },
      });

    // Works identically on Explore pillar
    const exploreCtx = createMockAppContext({
      bootStatus: "empty",
      isEmpty: true,
      route: {
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={exploreCtx}>
        <CasaOpsSyncContext.Provider value={makeSync({ activity_phase: "checking_access" })}>
          <AppShell
            initialSyncStallMs={5_000}
            exploreSlot={<div data-testid="explore-slot">Explore Slot</div>}
            graphSlot={<div data-testid="graph-slot">Graph Slot</div>}
          >
            <div data-testid="focus-content">Focus Workspace</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByRole("heading", { name: "Loading your household" })).toBeInTheDocument();
    expect(screen.getByText("Checking household access…")).toBeInTheDocument();
    expect(screen.getByText("This usually takes a few seconds.")).toBeInTheDocument();
    expect(screen.queryByTestId("explore-slot")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Try Again$/i })).not.toBeInTheDocument();

    // Advance to pulling_household on Graph pillar
    const graphCtx = createMockAppContext({
      bootStatus: "empty",
      isEmpty: true,
      route: {
        pillar: "graph",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
    });

    rerender(
      <CasaOpsAppContext.Provider value={graphCtx}>
        <CasaOpsSyncContext.Provider value={makeSync({ activity_phase: "pulling_household" })}>
          <AppShell
            initialSyncStallMs={5_000}
            exploreSlot={<div data-testid="explore-slot">Explore Slot</div>}
            graphSlot={<div data-testid="graph-slot">Graph Slot</div>}
          >
            <div data-testid="focus-content">Focus Workspace</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.getByText("Downloading your household…")).toBeInTheDocument();
    expect(screen.queryByTestId("graph-slot")).not.toBeInTheDocument();

    // Advance 5_000 ms -> stall detail and 3 actions appear
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(
      screen.getByText(/Still connecting — waiting for a response on this connection…/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Work here for now — your Cloud household won't be overwritten\./i),
    ).toBeInTheDocument();

    // Sign Out opens sign_out modal
    fireEvent.click(screen.getByRole("button", { name: /^Sign Out$/i }));
    expect(openSyncModal).toHaveBeenCalledWith("sign_out");

    // Try Again resets stall state and calls retryInitialSync()
    fireEvent.click(screen.getByRole("button", { name: /^Try Again$/i }));
    expect(retryInitialSync).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /^Try Again$/i })).not.toBeInTheDocument();

    // Advance another 5_000 ms -> stall returns, click Use Offline for Now
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    fireEvent.click(screen.getByRole("button", { name: /^Use Offline for Now$/i }));
    expect(screen.getByTestId("graph-slot")).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Loading your household" }),
    ).not.toBeInTheDocument();

    // Subsequent 15s timeout on that dismissed attempt MUST NOT re-pop Initial Sync Paused
    rerender(
      <CasaOpsAppContext.Provider value={graphCtx}>
        <CasaOpsSyncContext.Provider
          value={makeSync({
            status: "offline_pending",
            is_initial_pull_loading: false,
            activity_phase: "idle",
            last_error: { code: "TIMEOUT", message: "Timed out" },
          })}
        >
          <AppShell
            initialSyncStallMs={5_000}
            exploreSlot={<div data-testid="explore-slot">Explore Slot</div>}
            graphSlot={<div data-testid="graph-slot">Graph Slot</div>}
          >
            <div data-testid="focus-content">Focus Workspace</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    expect(
      screen.queryByText(/Couldn't finish loading your household from Cloud Sync/i),
    ).toBeNull();
  });

  it("latches cross-pillar Initial Sync Paused alert on undismissed timeout and wires Try Again, Use Offline for Now, and Sign Out (AC-5)", () => {
    restoreViewport = mockViewport("mobile");
    const checkSyncAccessAgain = vi.fn(async () => true);
    const syncNow = vi.fn(async () => true);
    const openSyncModal = vi.fn();
    const signedInUser = { uid: "u1", display_name: "Alex", email: "alex@example.test" };

    const emptyExploreCtx = createMockAppContext({
      bootStatus: "empty",
      isEmpty: true,
      route: {
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
    });

    const loadingSync = createMockSyncContext({
      isConfigured: true,
      isSignedIn: true,
      checkSyncAccessAgain,
      syncNow,
      openSyncModal,
      sync: {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
        status: "syncing",
        is_initial_pull_loading: true,
        activity_phase: "applying_local",
        user: signedInUser,
        active_household: null,
      },
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={emptyExploreCtx}>
        <CasaOpsSyncContext.Provider value={loadingSync}>
          <AppShell exploreSlot={<div data-testid="explore-slot">Explore Slot</div>}>
            <div data-testid="focus-content">Focus Workspace</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.getByText("Opening your household…")).toBeInTheDocument();

    // Timeout transitions is_initial_pull_loading true -> false into offline_pending
    rerender(
      <CasaOpsAppContext.Provider value={emptyExploreCtx}>
        <CasaOpsSyncContext.Provider
          value={{
            ...loadingSync,
            sync: {
              ...loadingSync.sync,
              status: "offline_pending",
              is_initial_pull_loading: false,
              activity_phase: "idle",
              last_error: { code: "TIMEOUT", message: "Request timed out." },
            },
          }}
        >
          <AppShell exploreSlot={<div data-testid="explore-slot">Explore Slot</div>}>
            <div data-testid="focus-content">Focus Workspace</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    const pausedAlert = screen.getByRole("alert");
    expect(pausedAlert).toHaveTextContent(
      /Couldn't finish loading your household from Cloud Sync/i,
    );
    expect(pausedAlert).toHaveTextContent(/The connection timed out\./i);
    expect(screen.getByTestId("explore-slot")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Sign Out$/i }));
    expect(openSyncModal).toHaveBeenCalledWith("sign_out");

    // active_household is null -> Try Again calls checkSyncAccessAgain
    fireEvent.click(screen.getByRole("button", { name: /^Try Again$/i }));
    expect(checkSyncAccessAgain).toHaveBeenCalledTimes(1);
    expect(syncNow).not.toHaveBeenCalled();

    // Re-trigger with active_household present and offline error -> Try Again calls syncNow
    rerender(
      <CasaOpsAppContext.Provider value={emptyExploreCtx}>
        <CasaOpsSyncContext.Provider
          value={{
            ...loadingSync,
            sync: {
              ...loadingSync.sync,
              status: "syncing",
              is_initial_pull_loading: true,
              active_household: { household_id: "home", name: "North House", member_count: 2 },
            },
          }}
        >
          <AppShell exploreSlot={<div data-testid="explore-slot">Explore Slot</div>}>
            <div data-testid="focus-content">Focus Workspace</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    rerender(
      <CasaOpsAppContext.Provider value={emptyExploreCtx}>
        <CasaOpsSyncContext.Provider
          value={{
            ...loadingSync,
            sync: {
              ...loadingSync.sync,
              status: "error",
              is_initial_pull_loading: false,
              is_online: false,
              active_household: { household_id: "home", name: "North House", member_count: 2 },
              last_error: { code: "OFFLINE", message: "Offline" },
            },
          }}
        >
          <AppShell exploreSlot={<div data-testid="explore-slot">Explore Slot</div>}>
            <div data-testid="focus-content">Focus Workspace</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(/You appear to be offline\./i);
    fireEvent.click(screen.getByRole("button", { name: /^Try Again$/i }));
    expect(syncNow).toHaveBeenCalledTimes(1);
  });

  it("renders backgrounded post-import upload failure banners for retryable, payload_too_large, and error notices (AC-4)", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("mobile");

    const markBackgroundImportUpload = vi.fn();
    const setPostImportConflictContext = vi.fn();
    const syncNow = vi.fn(async () => true);
    const dismissBackgroundImportUploadNotice = vi.fn();
    const requestOpenDataBackupMenu = vi.fn();

    // 1. Retryable
    const { unmount: unmountRetryable } = renderShell(
      { bootStatus: "ready", isEmpty: false },
      {},
      {
        backgroundImportUploadNotice: { kind: "retryable", errorMessage: null },
        markBackgroundImportUpload,
        setPostImportConflictContext,
        syncNow,
        dismissBackgroundImportUploadNotice,
      },
    );
    expect(
      screen.getByText(/Household backup saved on this device — Cloud Sync is paused\./i),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Retry Upload$/i }));
    expect(markBackgroundImportUpload).toHaveBeenCalledTimes(1);
    expect(setPostImportConflictContext).toHaveBeenCalledWith(true);
    expect(syncNow).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: /^Dismiss$/i }));
    expect(dismissBackgroundImportUploadNotice).toHaveBeenCalledTimes(1);
    unmountRetryable();

    // 2. Payload too large
    const { unmount: unmountLarge } = renderShell(
      { bootStatus: "ready", isEmpty: false },
      {},
      {
        backgroundImportUploadNotice: { kind: "payload_too_large", errorMessage: null },
        requestOpenDataBackupMenu,
        dismissBackgroundImportUploadNotice,
      },
    );
    expect(
      screen.getByText(
        /Household backup saved on this device, but exceeds Cloud Sync's 900 KB limit/i,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Open Data & Sync$/i }));
    expect(requestOpenDataBackupMenu).toHaveBeenCalledTimes(1);
    unmountLarge();

    // 3. Generic error
    renderShell(
      { bootStatus: "ready", isEmpty: false },
      {},
      {
        backgroundImportUploadNotice: { kind: "error", errorMessage: "Permission denied." },
        requestOpenDataBackupMenu,
        dismissBackgroundImportUploadNotice,
      },
    );
    expect(
      screen.getByText(
        /Household backup saved on this device — Cloud Sync couldn't upload yet\. Permission denied\./i,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Open Data & Sync$/i }));
    expect(requestOpenDataBackupMenu).toHaveBeenCalledTimes(2);
  });

  it("renders returning-device online reconnect failure banner once (including after pre-auth local_only boot), stays silent offline, and clears on synced (AC-5)", () => {
    restoreViewport = mockViewport("desktop");
    const syncNow = vi.fn(async () => true);
    const signedInUser = { uid: "u-returning", display_name: "Alex", email: "alex@example.test" };
    const populatedCtx = createMockAppContext({
      bootStatus: "ready",
      isEmpty: false,
      isDemoActive: false,
    });

    // Real Firebase boot starts in pre-auth local_only (user: null) before subscribeAuth restores user
    const { rerender, unmount } = render(
      <CasaOpsAppContext.Provider value={populatedCtx}>
        <CasaOpsSyncContext.Provider
          value={createMockSyncContext({
            isConfigured: true,
            isSignedIn: false,
            syncNow,
            sync: {
              ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
              status: "local_only",
              user: null,
              is_online: true,
            },
          })}
        >
          <AppShell>
            <div>Focus Workspace</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.queryByText(/Showing saved household — couldn't reach Cloud Sync\./i)).toBeNull();

    // Offline after user restore -> silent (no reconnect banner)
    rerender(
      <CasaOpsAppContext.Provider value={populatedCtx}>
        <CasaOpsSyncContext.Provider
          value={createMockSyncContext({
            isConfigured: true,
            isSignedIn: true,
            syncNow,
            sync: {
              ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
              status: "offline_pending",
              user: signedInUser,
              is_online: false,
              last_error: { code: "TIMEOUT", message: "Offline" },
            },
          })}
        >
          <AppShell>
            <div>Focus Workspace</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.queryByText(/Showing saved household — couldn't reach Cloud Sync\./i)).toBeNull();

    // Online TIMEOUT after pre-auth local_only -> connecting -> offline_pending -> banner appears!
    rerender(
      <CasaOpsAppContext.Provider value={populatedCtx}>
        <CasaOpsSyncContext.Provider
          value={createMockSyncContext({
            isConfigured: true,
            isSignedIn: true,
            syncNow,
            sync: {
              ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
              status: "offline_pending",
              user: signedInUser,
              is_online: true,
              last_error: { code: "TIMEOUT", message: "Timed out" },
            },
          })}
        >
          <AppShell>
            <div>Focus Workspace</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    expect(
      screen.getByText(/Showing saved household — couldn't reach Cloud Sync\./i),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Retry Sync$/i }));
    expect(syncNow).toHaveBeenCalledTimes(1);

    // Dismissing prevents re-appearing on subsequent error retries
    fireEvent.click(screen.getByRole("button", { name: /^Dismiss$/i }));
    expect(screen.queryByText(/Showing saved household — couldn't reach Cloud Sync\./i)).toBeNull();

    rerender(
      <CasaOpsAppContext.Provider value={populatedCtx}>
        <CasaOpsSyncContext.Provider
          value={createMockSyncContext({
            isConfigured: true,
            isSignedIn: true,
            syncNow,
            sync: {
              ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
              status: "error",
              user: signedInUser,
              is_online: true,
              last_error: { code: "NETWORK_ERROR", message: "Network error" },
            },
          })}
        >
          <AppShell>
            <div>Focus Workspace</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.queryByText(/Showing saved household — couldn't reach Cloud Sync\./i)).toBeNull();
    unmount();

    // Auto-clears on synced and stays settled on subsequent errors
    const { rerender: rerender2 } = render(
      <CasaOpsAppContext.Provider value={populatedCtx}>
        <CasaOpsSyncContext.Provider
          value={createMockSyncContext({
            isConfigured: true,
            isSignedIn: true,
            sync: {
              ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
              status: "error",
              user: signedInUser,
              is_online: true,
            },
          })}
        >
          <AppShell>
            <div>Focus Workspace</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    expect(
      screen.getByText(/Showing saved household — couldn't reach Cloud Sync\./i),
    ).toBeInTheDocument();

    rerender2(
      <CasaOpsAppContext.Provider value={populatedCtx}>
        <CasaOpsSyncContext.Provider
          value={createMockSyncContext({
            isConfigured: true,
            isSignedIn: true,
            sync: {
              ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
              status: "synced",
              user: signedInUser,
              is_online: true,
            },
          })}
        >
          <AppShell>
            <div>Focus Workspace</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.queryByText(/Showing saved household — couldn't reach Cloud Sync\./i)).toBeNull();

    // After settling, later errors do not re-trigger the initial reconnect banner
    rerender2(
      <CasaOpsAppContext.Provider value={populatedCtx}>
        <CasaOpsSyncContext.Provider
          value={createMockSyncContext({
            isConfigured: true,
            isSignedIn: true,
            sync: {
              ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
              status: "error",
              user: signedInUser,
              is_online: true,
            },
          })}
        >
          <AppShell>
            <div>Focus Workspace</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.queryByText(/Showing saved household — couldn't reach Cloud Sync\./i)).toBeNull();
  });

  it("keeps Use Offline for Now latched across automatic retry backoff cycles and distinguishes online vs offline Initial Sync Paused copy (AC-5)", () => {
    restoreViewport = mockViewport("mobile");
    const signedInUser = { uid: "u-backoff", display_name: "Alex", email: "alex@example.test" };
    const openCapture = vi.fn();
    const emptyCtx = createMockAppContext({
      bootStatus: "empty",
      isEmpty: true,
      isDemoActive: false,
      openCapture,
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={emptyCtx}>
        <CasaOpsSyncContext.Provider
          value={createMockSyncContext({
            isConfigured: true,
            isSignedIn: true,
            sync: {
              ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
              status: "syncing",
              activity_phase: "pulling_household",
              is_initial_pull_loading: true,
              user: signedInUser,
              is_online: true,
            },
          })}
        >
          <AppShell>
            <div>Empty Onboarding</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    // Mobile + FAB is hidden and global C shortcut is suppressed during InitialSyncLoadingCard
    expect(screen.queryByRole("button", { name: "Capture new item" })).toBeNull();
    fireEvent.keyDown(window, { key: "c" });
    expect(openCapture).not.toHaveBeenCalled();

    // Online TIMEOUT -> Initial Sync Paused uses online copy (no "when you're back online")
    rerender(
      <CasaOpsAppContext.Provider value={emptyCtx}>
        <CasaOpsSyncContext.Provider
          value={createMockSyncContext({
            isConfigured: true,
            isSignedIn: true,
            sync: {
              ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
              status: "offline_pending",
              activity_phase: "idle",
              is_initial_pull_loading: false,
              user: signedInUser,
              is_online: true,
              last_error: { code: "TIMEOUT", message: "Timed out" },
            },
          })}
        >
          <AppShell>
            <div>Empty Onboarding</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.getByText("Initial Sync Paused")).toBeInTheDocument();
    expect(
      screen.getByText(/compare both versions first — tap Try Again whenever you're ready\./i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/when you're back online/i)).toBeNull();

    // Click Use Offline for Now inside Initial Sync Paused -> dismisses card & latches dismissal
    fireEvent.click(screen.getByRole("button", { name: /^Use Offline for Now$/i }));
    expect(screen.queryByText("Initial Sync Paused")).toBeNull();
    expect(screen.getByRole("button", { name: "Capture new item" })).toBeInTheDocument();

    // Automatic retry backoff cycles is_initial_pull_loading false -> true -> false:
    // must NOT re-mount InitialSyncLoadingCard or re-pop Initial Sync Paused
    rerender(
      <CasaOpsAppContext.Provider value={emptyCtx}>
        <CasaOpsSyncContext.Provider
          value={createMockSyncContext({
            isConfigured: true,
            isSignedIn: true,
            sync: {
              ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
              status: "syncing",
              activity_phase: "pulling_household",
              is_initial_pull_loading: true,
              user: signedInUser,
              is_online: true,
            },
          })}
        >
          <AppShell>
            <div>Empty Onboarding</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.queryByRole("heading", { name: /Loading your household/i })).toBeNull();
    expect(screen.getByText("Empty Onboarding")).toBeInTheDocument();

    rerender(
      <CasaOpsAppContext.Provider value={emptyCtx}>
        <CasaOpsSyncContext.Provider
          value={createMockSyncContext({
            isConfigured: true,
            isSignedIn: true,
            sync: {
              ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
              status: "offline_pending",
              activity_phase: "idle",
              is_initial_pull_loading: false,
              user: signedInUser,
              is_online: false,
              last_error: { code: "OFFLINE", message: "Offline" },
            },
          })}
        >
          <AppShell>
            <div>Empty Onboarding</div>
          </AppShell>
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.queryByText("Initial Sync Paused")).toBeNull();
  });

  it("disables desktop Capture button and hides mobile FAB while bootStatus is loading", () => {
    restoreViewport = mockViewport("desktop");
    const openCapture = vi.fn();
    const { unmount } = renderShell({ bootStatus: "loading", openCapture });

    const captureBtn = screen.getByRole("button", { name: /Capture/i }) as HTMLButtonElement;
    expect(captureBtn.disabled).toBe(true);
    fireEvent.keyDown(window, { key: "c" });
    expect(openCapture).not.toHaveBeenCalled();
    unmount();

    restoreViewport();
    restoreViewport = mockViewport("mobile");
    renderShell({ bootStatus: "loading", openCapture });
    expect(screen.queryByRole("button", { name: "Capture new item" })).toBeNull();
  });

  it("renders top-bar Reminder settings bell button on desktop and mobile and calls openReminderSettings", async () => {
    const user = userEvent.setup();
    const openReminderSettings = vi.fn();

    restoreViewport = mockViewport("desktop");
    const { unmount } = renderShell({ openReminderSettings });
    await user.click(screen.getByRole("button", { name: "Reminder settings" }));
    expect(openReminderSettings).toHaveBeenCalledTimes(1);
    unmount();

    restoreViewport();
    restoreViewport = mockViewport("mobile");
    renderShell({ openReminderSettings });
    await user.click(screen.getByRole("button", { name: "Reminder settings" }));
    expect(openReminderSettings).toHaveBeenCalledTimes(2);
  });
});

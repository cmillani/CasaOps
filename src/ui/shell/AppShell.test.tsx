import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyGraph } from "../../domain";
import { DEFAULT_NOW } from "../../test/domainFixtures";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { AppShell, type AppShellProps } from "./AppShell";

let restoreViewport: (() => void) | null = null;

afterEach(() => {
  cleanup();
  restoreViewport?.();
  restoreViewport = null;
});

function renderShell(
  overrides: Partial<CasaOpsAppContextValue> = {},
  props: Partial<AppShellProps> = {},
) {
  const ctx = createMockAppContext(overrides);
  const utils = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <AppShell {...props}>
        <div data-testid="focus-content">Focus Workspace</div>
      </AppShell>
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, ...utils };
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
        focusSegment: "do-now",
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
        focusSegment: "do-now",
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
          focusSegment: "do-now",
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
        focusSegment: "do-now",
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
          focusSegment: "do-now",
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
        focusSegment: "do-now",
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
        focusSegment: "do-now",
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
        focusSegment: "waiting",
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
          description: "",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
    };

    const waitingRoute = {
      pillar: "focus" as const,
      focusSegment: "waiting" as const,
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
});

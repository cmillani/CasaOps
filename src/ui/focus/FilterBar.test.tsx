import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CasaOpsGraph, createEmptyGraph } from "../../domain";
import { DEFAULT_NOW } from "../../test/domainFixtures";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext } from "../state/context";
import { FilterBar } from "./FilterBar";
import { DEFAULT_FOCUS_SESSION_STATE, type FocusUiSessionState } from "./filters";

function buildFilterGraph(): CasaOpsGraph {
  const graph = createEmptyGraph();
  const ts = DEFAULT_NOW;

  return {
    ...graph,
    spaces: {
      sp_upstairs: {
        id: "sp_upstairs",
        title: "Upstairs",
        parent_id: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      sp_bath: {
        id: "sp_bath",
        title: "Guest Bath",
        parent_id: "sp_upstairs",
        description: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    bundles: {
      bn_tile: {
        id: "bn_tile",
        title: "Tile Work",
        description: "",
        kind: "vendor_quote",
        notes: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    contacts: {
      ct_morgan: {
        id: "ct_morgan",
        name: "Morgan Ellis",
        role_or_trade: "Tiler",
        phone: "+1 555 000 1111",
        email: "",
        notes: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    tasks: {
      tk_wait: {
        id: "tk_wait",
        title: "Await grout quote",
        status: "todo",
        priority: "P1",
        execution_type: "outreach",
        ball_in_court: "external",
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
      depends_on: [],
      advances: [],
      fulfills: [],
      in_space: [],
      in_bundle: [],
      has_contact: [{ entity_id: "tk_wait", contact_id: "ct_morgan", role: null }],
      targets: [],
    },
  };
}

describe("FilterBar", () => {
  let restoreViewport: (() => void) | null = null;

  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it("renders pinned mobile Filters (N) and Clear all outside the horizontal scroller and opens Filter Bottom Sheet with tree-indented Space", () => {
    restoreViewport = mockViewport("mobile");
    const graph = buildFilterGraph();
    let currentSession: FocusUiSessionState = {
      ...DEFAULT_FOCUS_SESSION_STATE,
      doNow: {
        ...DEFAULT_FOCUS_SESSION_STATE.doNow,
        spaceIds: ["sp_bath"],
        priorities: ["P0"],
        sortMode: "most_unlocks_first",
      },
    };
    const updateFocusSession = vi.fn(
      (updater: (prev: FocusUiSessionState) => FocusUiSessionState) => {
        currentSession = updater(currentSession);
      },
    );
    const ctx = createMockAppContext({
      graph,
      focusSession: currentSession,
      updateFocusSession,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <FilterBar segment="do-now" matchCount={3} totalCount={7} />
      </CasaOpsAppContext.Provider>,
    );

    const pinnedControls = screen.getByTestId("filter-pinned-controls");
    const quickChips = screen.getByTestId("filter-quick-chips");

    // Filters (2) excludes sortMode and lives inside pinned controls (outside scroller)
    const filtersBtn = within(pinnedControls).getByRole("button", { name: /Filters \(2\)/i });
    const clearBtn = within(pinnedControls).getByRole("button", { name: "Clear all" });
    expect(within(quickChips).queryByRole("button", { name: /Filters/i })).not.toBeInTheDocument();
    expect(within(quickChips).queryByRole("button", { name: "Clear all" })).not.toBeInTheDocument();

    // Quick chips start with Unlocks 2+ and execution types including TBD
    expect(within(quickChips).getByRole("button", { name: "Unlocks 2+" })).toBeInTheDocument();
    expect(within(quickChips).getByRole("button", { name: "TBD" })).toBeInTheDocument();

    // Active sheet-only filter pills appear below the quick bar
    expect(screen.getByRole("button", { name: /Remove Space: Guest Bath/i })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Remove Priority: P0 — Urgent/i }),
    ).toBeInTheDocument();

    // Open Filter Bottom Sheet
    fireEvent.click(filtersBtn);
    const sheet = screen.getByRole("dialog", { name: /Filter/i });
    expect(within(sheet).getByText("Vendor combo or work batch")).toBeInTheDocument();
    expect(within(sheet).getByLabelText("P0 — Urgent")).toBeInTheDocument();
    expect(within(sheet).getByLabelText("P3 — Low")).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Show 3 items" })).toBeInTheDocument();

    // Verify nested Space indentation (12px for depth 1)
    const bathOption = within(sheet).getByText("Guest Bath").closest("label");
    expect(bathOption).toHaveStyle({ paddingLeft: "12px" });

    // Clear all preserves sortMode
    fireEvent.click(clearBtn);
    expect(currentSession.doNow.spaceIds).toEqual([]);
    expect(currentSession.doNow.priorities).toEqual([]);
    expect(currentSession.doNow.sortMode).toBe("most_unlocks_first");
  });

  it("renders desktop inline toolbar with dropdown popovers and blocked segment chips", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildFilterGraph();
    let currentSession: FocusUiSessionState = DEFAULT_FOCUS_SESSION_STATE;
    const updateFocusSession = vi.fn(
      (updater: (prev: FocusUiSessionState) => FocusUiSessionState) => {
        currentSession = updater(currentSession);
      },
    );
    const ctx = createMockAppContext({
      graph,
      focusSession: currentSession,
      updateFocusSession,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <FilterBar segment="blocked" matchCount={2} totalCount={5} />
      </CasaOpsAppContext.Provider>,
    );

    const hideDateBtn = screen.getByRole("button", { name: "Hide date-only waits" });
    fireEvent.click(hideDateBtn);
    expect(currentSession.blocked.hideDateOnlyWaits).toBe(true);

    expect(screen.getByRole("button", { name: "External" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Your turn" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Paused" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Wait date" })).toBeInTheDocument();

    // Open desktop Bundle dropdown to verify plain-language hint
    fireEvent.click(screen.getByRole("button", { name: /^Bundle/i }));
    expect(screen.getByText("Vendor combo or work batch")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Tile Work"));
    expect(currentSession.blocked.bundleIds).toEqual(["bn_tile"]);

    // Open desktop Space, Contact, and Priority dropdowns
    fireEvent.click(screen.getByRole("button", { name: /^Space/i }));
    fireEvent.click(screen.getByLabelText("Upstairs"));
    expect(currentSession.blocked.spaceIds).toEqual(["sp_upstairs"]);

    fireEvent.click(screen.getByRole("button", { name: /^Contact/i }));
    fireEvent.click(screen.getByLabelText("Morgan Ellis"));
    expect(currentSession.blocked.contactIds).toEqual(["ct_morgan"]);

    fireEvent.click(screen.getByRole("button", { name: /^Priority/i }));
    fireEvent.click(screen.getByLabelText("P1 — High"));
    expect(currentSession.blocked.priorities).toEqual(["P1"]);
  });

  it("renders waiting top contact quick chips on mobile and removes individual active filter pills", () => {
    restoreViewport = mockViewport("mobile");
    const graph = buildFilterGraph();
    let currentSession: FocusUiSessionState = {
      ...DEFAULT_FOCUS_SESSION_STATE,
      waiting: {
        contactIds: ["ct_morgan"],
        spaceIds: ["sp_upstairs"],
        bundleIds: ["bn_tile"],
        priorities: ["P1"],
      },
    };
    const updateFocusSession = vi.fn(
      (updater: (prev: FocusUiSessionState) => FocusUiSessionState) => {
        currentSession = updater(currentSession);
      },
    );
    const ctx = createMockAppContext({
      graph,
      focusSession: currentSession,
      updateFocusSession,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <FilterBar segment="waiting" matchCount={1} totalCount={1} />
      </CasaOpsAppContext.Provider>,
    );

    const quickChips = screen.getByTestId("filter-quick-chips");
    fireEvent.click(within(quickChips).getByRole("button", { name: "Morgan Ellis" }));
    expect(currentSession.waiting.contactIds).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Remove Space: Upstairs" }));
    expect(currentSession.waiting.spaceIds).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Remove Bundle: Tile Work" }));
    expect(currentSession.waiting.bundleIds).toEqual([]);
  });

  it("dismisses desktop dropdowns on Escape and outside click, and mobile Filter Bottom Sheet on Escape", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildFilterGraph();
    const ctx = createMockAppContext({ graph });

    const { unmount } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <FilterBar segment="do-now" matchCount={2} totalCount={2} />
      </CasaOpsAppContext.Provider>,
    );

    // Desktop Escape dismissal
    fireEvent.click(screen.getByRole("button", { name: /^Bundle/i }));
    expect(screen.getByText("Vendor combo or work batch")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText("Vendor combo or work batch")).not.toBeInTheDocument();

    // Desktop outside-click dismissal
    fireEvent.click(screen.getByRole("button", { name: /^Bundle/i }));
    expect(screen.getByText("Vendor combo or work batch")).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByText("Vendor combo or work batch")).not.toBeInTheDocument();

    unmount();
    restoreViewport();

    // Mobile Filter Bottom Sheet Escape dismissal
    restoreViewport = mockViewport("mobile");
    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <FilterBar segment="do-now" matchCount={2} totalCount={2} />
      </CasaOpsAppContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    expect(screen.getByRole("dialog", { name: /Filter/i })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: /Filter/i })).not.toBeInTheDocument();
  });
});

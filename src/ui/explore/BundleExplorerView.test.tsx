import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  buildTestGraph,
  makeBundle,
  makeContact,
  makeDeliverable,
  makeGate,
  makeTask,
} from "../../test/domainFixtures";
import { createMockAppContext } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { BundleExplorerView } from "./BundleExplorerView";

function requireItem<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) {
    throw new Error(`Expected item at index ${index}`);
  }
  return value;
}

function renderBundles(overrides: Partial<CasaOpsAppContextValue> = {}) {
  const ctx = createMockAppContext(overrides);
  const view = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <BundleExplorerView />
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, ...view };
}

describe("BundleExplorerView", () => {
  it("renders onboarding empty state when household is empty and perspective empty state otherwise", () => {
    const openCreateModal = vi.fn();
    const openImportModal = vi.fn();
    const loadSampleHousehold = vi.fn(async () => true);

    const { rerender } = renderBundles({
      isEmpty: true,
      openCreateModal,
      openImportModal,
      loadSampleHousehold,
    });

    expect(screen.getByText(/No bundles added yet/i)).toBeInTheDocument();
    fireEvent.click(requireItem(screen.getAllByRole("button", { name: /\+ New Bundle/i }), 0));
    expect(openCreateModal).toHaveBeenCalledWith({ kind: "bundle" });

    fireEvent.click(screen.getByRole("button", { name: /Import JSON Backup/i }));
    expect(openImportModal).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Load Sample Household/i }));
    expect(loadSampleHousehold).toHaveBeenCalledTimes(1);

    const nonEmptyCtx = createMockAppContext({
      graph: buildTestGraph({ tasks: [makeTask("T1", { title: "Task 1" })] }),
      isEmpty: false,
    });
    rerender(
      <CasaOpsAppContext.Provider value={nonEmptyCtx}>
        <BundleExplorerView />
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.getByText(/No bundles added yet/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Load Sample Household/i }),
    ).not.toBeInTheDocument();
  });

  it("sorts bundles by effective_priority (null last), then title, then id, and displays rollup states", () => {
    const graph = buildTestGraph({
      bundles: [
        makeBundle("B_EMPTY", { title: "Alpha Empty", kind: "purchase_batch" }),
        makeBundle("B_PAUSED", { title: "Beta Paused", kind: "work_window" }),
        makeBundle("B_P1", { title: "Gamma Glazing", kind: "vendor_quote" }),
        makeBundle("B_P0", { title: "Delta Electrical", kind: "vendor_quote" }),
      ],
      deliverables: [
        makeDeliverable("D_P0", { title: "Panel Upgrade", priority: "P0", status: "planned" }),
        makeDeliverable("D_P1_DONE", { title: "Shower Glass", priority: "P1", status: "done" }),
        makeDeliverable("D_P1_ACTIVE", { title: "Mirror", priority: "P1", status: "planned" }),
        makeDeliverable("D_PAUSED", { title: "Paint Trim", priority: "P2", status: "deferred" }),
      ],
      edges: {
        in_bundle: [
          { entity_id: "D_P0", bundle_id: "B_P0" },
          { entity_id: "D_P1_DONE", bundle_id: "B_P1" },
          { entity_id: "D_P1_ACTIVE", bundle_id: "B_P1" },
          { entity_id: "D_PAUSED", bundle_id: "B_PAUSED" },
        ],
      },
    });

    renderBundles({ graph });

    const cards = screen.getAllByRole("article");
    const ids = cards.map((card) => card.getAttribute("data-bundle-id"));
    expect(ids).toEqual(["B_P0", "B_P1", "B_EMPTY", "B_PAUSED"]);

    // P1 card progress rollup
    const p1Card = requireItem(cards, 1);
    expect(within(p1Card).getByText("1 / 2 done")).toBeInTheDocument();
    expect(within(p1Card).getByText("Vendor Quote")).toBeInTheDocument();
    expect(within(p1Card).getByText("P1")).toBeInTheDocument();

    // Empty card omits priority badge and shows Nothing planned yet
    const emptyCard = requireItem(cards, 2);
    expect(within(emptyCard).getByText("Nothing planned yet")).toBeInTheDocument();
    expect(within(emptyCard).queryByText(/^P[0-3]$/)).not.toBeInTheDocument();

    // Paused-only card
    const pausedCard = requireItem(cards, 3);
    expect(within(pausedCard).getByText("No active items · 1 paused")).toBeInTheDocument();
  });

  it("filters by Bundle.kind chips and search (title, description, notes) with Clear filters on 0 matches", () => {
    const graph = buildTestGraph({
      bundles: [
        makeBundle("B_QUOTE", {
          title: "Glazing Package",
          kind: "vendor_quote",
          notes: "Tempered glass discount",
        }),
        makeBundle("B_WINDOW", {
          title: "Weekend Prep",
          kind: "work_window",
          description: "Floor sanding window",
        }),
        makeBundle("B_BUY", {
          title: "Hardware Order",
          kind: "purchase_batch",
        }),
      ],
    });
    const baseSession = createMockAppContext().exploreSession;
    const updateExploreSession = vi.fn();

    const { rerender } = renderBundles({
      graph,
      exploreSession: {
        ...baseSession,
        bundles: { search: "tempered", kinds: ["vendor_quote"] },
      },
      updateExploreSession,
    });

    expect(screen.getByText("Glazing Package")).toBeInTheDocument();
    expect(screen.queryByText("Weekend Prep")).not.toBeInTheDocument();
    expect(screen.queryByText("Hardware Order")).not.toBeInTheDocument();

    // Clicking Work Window toggles it into kinds
    fireEvent.click(screen.getByRole("button", { name: /^Work Window$/i }));
    expect(updateExploreSession).toHaveBeenCalledTimes(1);
    const nextKinds = requireItem(
      requireItem(updateExploreSession.mock.calls, 0),
      0,
    )({
      ...baseSession,
      bundles: { search: "tempered", kinds: ["vendor_quote"] },
    });
    expect(nextKinds.bundles.kinds).toEqual(["vendor_quote", "work_window"]);

    // 0 matches state
    const zeroCtx = createMockAppContext({
      graph,
      exploreSession: {
        ...baseSession,
        bundles: { search: "unmatched-term", kinds: [] },
      },
      updateExploreSession,
    });
    rerender(
      <CasaOpsAppContext.Provider value={zeroCtx}>
        <BundleExplorerView />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText(/No bundles match your current filters/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Clear filters/i }));
    const cleared = requireItem(
      requireItem(updateExploreSession.mock.calls, 1),
      0,
    )(zeroCtx.exploreSession);
    expect(cleared.bundles).toEqual({ search: "", kinds: [] });
  });

  it("groups HAS_CONTACT by role, previews up to 4 active members + overflow, and wires Open Bundle & Link Gate", () => {
    const graph = buildTestGraph({
      bundles: [makeBundle("B_MAIN", { title: "Master Bath Bundle", kind: "vendor_quote" })],
      contacts: [
        makeContact("C_SEL", { name: "Prime Tile Co" }),
        makeContact("C_CAND", { name: "North Ceramic" }),
        makeContact("C_REJ1", { name: "Budget Tilers" }),
        makeContact("C_REJ2", { name: "Quick Fix Co" }),
      ],
      gates: [makeGate("G_BLK", { title: "Tile Delivery", status: "locked" })],
      deliverables: [
        makeDeliverable("D_ACTIVE", { title: "Shower Floor", status: "planned", priority: "P1" }),
      ],
      tasks: [
        makeTask("T_ACT", { title: "Order Grout", ball_in_court: "me", status: "todo" }),
        makeTask("T_WAIT", {
          title: "Await Tile Quote",
          ball_in_court: "external",
          status: "todo",
        }),
        makeTask("T_BLK", { title: "Lay Tiles", ball_in_court: "me", status: "todo" }),
        makeTask("T_PAUSED", { title: "Seal Grout", status: "deferred" }),
        makeTask("T_EXTRA", { title: "Extra Cleanup", status: "todo" }),
        makeTask("T_DONE", { title: "Already Done", status: "done" }),
      ],
      edges: {
        has_contact: [
          { entity_id: "B_MAIN", contact_id: "C_SEL", role: "selected" },
          { entity_id: "B_MAIN", contact_id: "C_CAND", role: "candidate" },
          { entity_id: "B_MAIN", contact_id: "C_REJ1", role: "rejected" },
          { entity_id: "B_MAIN", contact_id: "C_REJ2", role: "rejected" },
        ],
        in_bundle: [
          { entity_id: "D_ACTIVE", bundle_id: "B_MAIN" },
          { entity_id: "T_ACT", bundle_id: "B_MAIN" },
          { entity_id: "T_WAIT", bundle_id: "B_MAIN" },
          { entity_id: "T_BLK", bundle_id: "B_MAIN" },
          { entity_id: "T_PAUSED", bundle_id: "B_MAIN" },
          { entity_id: "T_EXTRA", bundle_id: "B_MAIN" },
          { entity_id: "T_DONE", bundle_id: "B_MAIN" },
        ],
        depends_on: [{ from_id: "T_BLK", to_id: "G_BLK" }],
      },
    });

    const inspectEntity = vi.fn();
    const openBulkWireModal = vi.fn();
    renderBundles({ graph, inspectEntity, openBulkWireModal });

    const card = screen.getByRole("article");

    // Grouped contacts: Selected, Candidate, 2 rejected
    expect(within(card).getByText("Selected")).toBeInTheDocument();
    expect(within(card).getByText("Candidate")).toBeInTheDocument();
    expect(within(card).getByText("2 rejected")).toBeInTheDocument();

    // Clicking contact chip opens contact without opening bundle
    fireEvent.click(within(card).getByRole("button", { name: /Prime Tile Co/i }));
    expect(inspectEntity).toHaveBeenCalledTimes(1);
    expect(inspectEntity).toHaveBeenCalledWith("C_SEL");

    // Member preview caps at 4 active members (6 unresolved total -> +2 more members; T_DONE excluded)
    const memberItems = within(card).getAllByRole("listitem");
    expect(memberItems).toHaveLength(4);
    expect(within(card).queryByText("Already Done")).not.toBeInTheDocument();
    const moreBtn = within(card).getByRole("button", { name: /\+2 more members/i });
    fireEvent.click(moreBtn);
    expect(inspectEntity).toHaveBeenLastCalledWith("B_MAIN");

    // Link Gate stops propagation and opens bulk wire modal pre-scoped to bundle
    inspectEntity.mockClear();
    fireEvent.click(within(card).getByRole("button", { name: /Link Gate/i }));
    expect(openBulkWireModal).toHaveBeenCalledWith({ bundleId: "B_MAIN" });
    expect(inspectEntity).not.toHaveBeenCalled();

    // Primary Open Bundle calls inspectEntity
    fireEvent.click(within(card).getByRole("button", { name: /Open Bundle/i }));
    expect(inspectEntity).toHaveBeenCalledWith("B_MAIN");

    // Clicking card header/body also opens bundle detail
    inspectEntity.mockClear();
    fireEvent.click(within(card).getByRole("button", { name: /Open Master Bath Bundle/i }));
    expect(inspectEntity).toHaveBeenCalledWith("B_MAIN");
  });

  it("wires All kind filter chip and bundle search input", () => {
    const graph = buildTestGraph({
      bundles: [makeBundle("B1", { title: "Paint Combo", kind: "work_window" })],
    });
    const baseSession = createMockAppContext().exploreSession;
    const updateExploreSession = vi.fn();

    renderBundles({
      graph,
      exploreSession: {
        ...baseSession,
        bundles: { search: "", kinds: ["work_window"] },
      },
      updateExploreSession,
    });

    fireEvent.click(screen.getByRole("button", { name: /^All$/i }));
    expect(
      requireItem(
        requireItem(updateExploreSession.mock.calls, 0),
        0,
      )({
        ...baseSession,
        bundles: { search: "", kinds: ["work_window"] },
      }).bundles.kinds,
    ).toEqual([]);

    fireEvent.change(screen.getByRole("searchbox", { name: /Search bundles/i }), {
      target: { value: "paint" },
    });
    expect(
      requireItem(requireItem(updateExploreSession.mock.calls, 1), 0)(baseSession).bundles.search,
    ).toBe("paint");
  });

  it("displays calm routine pills on Bundle cards across neutral, due, and overdue states without distorting progress (AC-5)", () => {
    const graph = buildTestGraph({
      bundles: [
        makeBundle("B_NEUTRAL", { title: "Annual Checks", kind: "work_window" }),
        makeBundle("B_DUE", { title: "Monthly Upkeep", kind: "work_window" }),
        makeBundle("B_OVERDUE", { title: "Kitchen Care", kind: "vendor_quote" }),
      ],
      deliverables: [makeDeliverable("D_KIT_1", { title: "Hood install", status: "done" })],
      tasks: [
        makeTask("T_FAR", {
          title: "Service boiler",
          scheduled_date: "2026-09-01",
          recurrence: { mode: "after_completion", interval: 1, unit: "year" },
        }),
        makeTask("T_DUE", {
          title: "Test GFCI outlets",
          scheduled_date: "2026-06-01",
          recurrence: { mode: "after_completion", interval: 1, unit: "month" },
        }),
        makeTask("T_OVERDUE", {
          title: "Degrease hood baffle",
          scheduled_date: "2026-05-15",
          recurrence: { mode: "after_completion", interval: 3, unit: "month" },
        }),
        makeTask("T_KIT_FUTURE", {
          title: "Inspect sink trap",
          scheduled_date: "2026-08-01",
          recurrence: { mode: "after_completion", interval: 6, unit: "month" },
        }),
      ],
      edges: {
        in_bundle: [
          { entity_id: "T_FAR", bundle_id: "B_NEUTRAL" },
          { entity_id: "T_DUE", bundle_id: "B_DUE" },
          { entity_id: "D_KIT_1", bundle_id: "B_OVERDUE" },
          { entity_id: "T_OVERDUE", bundle_id: "B_OVERDUE" },
          { entity_id: "T_KIT_FUTURE", bundle_id: "B_OVERDUE" },
        ],
      },
    });

    renderBundles({ graph, today: "2026-06-01" });

    const neutralCard = screen.getByRole("article", { name: "Annual Checks" });
    const neutralPill = within(neutralCard).getByText("1 routine");
    expect(neutralPill).toHaveAttribute("data-routine-tone", "neutral");

    const dueCard = screen.getByRole("article", { name: "Monthly Upkeep" });
    const duePill = within(dueCard).getByText("1 routine · 1 due");
    expect(duePill).toHaveAttribute("data-routine-tone", "due");

    const overdueCard = screen.getByRole("article", { name: "Kitchen Care" });
    expect(within(overdueCard).getByText("1 / 1 done")).toBeInTheDocument();
    const overduePill = within(overdueCard).getByText("2 routines · 1 overdue");
    expect(overduePill).toHaveAttribute("data-routine-tone", "overdue");
  });
});

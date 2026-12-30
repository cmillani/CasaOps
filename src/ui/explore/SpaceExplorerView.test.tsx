import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  buildTestGraph,
  DEFAULT_NOW,
  makeDeliverable,
  makeSpace,
  makeTask,
} from "../../test/domainFixtures";
import { createMockAppContext } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { SpaceExplorerView } from "./SpaceExplorerView";

function requireItem<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) {
    throw new Error(`Expected item at index ${index}`);
  }
  return value;
}

function renderSpaces(overrides: Partial<CasaOpsAppContextValue> = {}) {
  const ctx = createMockAppContext(overrides);
  const view = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <SpaceExplorerView />
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, ...view };
}

describe("SpaceExplorerView", () => {
  it("renders onboarding empty state when entire household is empty", () => {
    const openCreateModal = vi.fn();
    const openImportModal = vi.fn();
    const loadSampleHousehold = vi.fn(async () => true);

    renderSpaces({
      isEmpty: true,
      openCreateModal,
      openImportModal,
      loadSampleHousehold,
    });

    expect(screen.getByText(/No rooms or zones added yet/i)).toBeInTheDocument();

    fireEvent.click(requireItem(screen.getAllByRole("button", { name: /^New Space$/i }), 0));
    expect(openCreateModal).toHaveBeenCalledWith({ kind: "space", parentSpaceId: null });

    fireEvent.click(screen.getByRole("button", { name: /Import JSON Backup/i }));
    expect(openImportModal).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Load Sample Household/i }));
    expect(loadSampleHousehold).toHaveBeenCalledTimes(1);
  });

  it("renders perspective empty state when household has other entities but zero spaces", () => {
    const graph = buildTestGraph({
      tasks: [makeTask("T1", { title: "Standalone Task" })],
    });
    const openCreateModal = vi.fn();

    renderSpaces({ graph, isEmpty: false, openCreateModal });

    expect(screen.getByText(/No spaces added yet/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Load Sample Household/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(requireItem(screen.getAllByRole("button", { name: /^New Space$/i }), 0));
    expect(openCreateModal).toHaveBeenCalledWith({ kind: "space", parentSpaceId: null });
  });

  it("renders spaces alphabetically at every depth, expanded by default, with expand/collapse all", () => {
    const graph = buildTestGraph({
      spaces: [
        makeSpace("S_YARD", { title: "Yard" }),
        makeSpace("S_FLOOR1", { title: "First Floor" }),
        makeSpace("S_KITCHEN", { title: "Kitchen", parent_id: "S_FLOOR1" }),
        makeSpace("S_BATH", { title: "Bath", parent_id: "S_FLOOR1" }),
        makeSpace("S_ALPHA_B", { title: "Attic" }),
        makeSpace("S_ALPHA_A", { title: "Attic" }),
      ],
    });
    const updateExploreSession = vi.fn();

    renderSpaces({ graph, updateExploreSession });

    const rows = screen.getAllByRole("listitem");
    const titles = rows.map((row) => row.getAttribute("data-space-id"));
    // Attic (S_ALPHA_A) -> Attic (S_ALPHA_B) -> First Floor -> Bath -> Kitchen -> Yard
    expect(titles).toEqual(["S_ALPHA_A", "S_ALPHA_B", "S_FLOOR1", "S_BATH", "S_KITCHEN", "S_YARD"]);

    const collapseAllBtn = screen.getByRole("button", { name: /Collapse all/i });
    fireEvent.click(collapseAllBtn);
    expect(updateExploreSession).toHaveBeenCalledTimes(1);
    const updater = requireItem(requireItem(updateExploreSession.mock.calls, 0), 0);
    const nextState = updater(createMockAppContext().exploreSession);
    expect(nextState.collapsedSpaceIds).toEqual(["S_FLOOR1"]);
  });

  it("hides expand/collapse all button when no parent spaces exist", () => {
    const graph = buildTestGraph({
      spaces: [makeSpace("S1", { title: "Kitchen" }), makeSpace("S2", { title: "Garage" })],
    });

    renderSpaces({ graph });

    expect(
      screen.queryByRole("button", { name: /Collapse all|Expand all/i }),
    ).not.toBeInTheDocument();
  });

  it("toggles individual parent space collapse via chevron and shows sub-rooms count when collapsed", () => {
    const graph = buildTestGraph({
      spaces: [
        makeSpace("S_FLOOR1", { title: "First Floor" }),
        makeSpace("S_KITCHEN", { title: "Kitchen", parent_id: "S_FLOOR1" }),
        makeSpace("S_PANTRY", { title: "Pantry", parent_id: "S_KITCHEN" }),
      ],
    });
    const updateExploreSession = vi.fn();
    const baseSession = createMockAppContext().exploreSession;

    renderSpaces({
      graph,
      exploreSession: {
        ...baseSession,
        collapsedSpaceIds: ["S_FLOOR1"],
      },
      updateExploreSession,
    });

    // Sub-rooms hidden when parent collapsed
    expect(screen.queryByText("Kitchen")).not.toBeInTheDocument();
    expect(screen.queryByText("Pantry")).not.toBeInTheDocument();
    expect(screen.getByText(/2 sub-rooms/i)).toBeInTheDocument();

    // Expand all button appears when all parents collapsed and clears collapsedSpaceIds
    const expandAllBtn = screen.getByRole("button", { name: /Expand all/i });
    expect(expandAllBtn).toBeInTheDocument();
    fireEvent.click(expandAllBtn);
    expect(updateExploreSession).toHaveBeenCalledTimes(1);
    const expandedAll = requireItem(
      requireItem(updateExploreSession.mock.calls, 0),
      0,
    )({
      ...baseSession,
      collapsedSpaceIds: ["S_FLOOR1"],
    });
    expect(expandedAll.collapsedSpaceIds).toEqual([]);

    const toggleBtn = screen.getByRole("button", { name: /Expand First Floor/i });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggleBtn);
    expect(updateExploreSession).toHaveBeenCalledTimes(2);
    const next = requireItem(
      requireItem(updateExploreSession.mock.calls, 1),
      0,
    )({
      ...baseSession,
      collapsedSpaceIds: ["S_FLOOR1"],
    });
    expect(next.collapsedSpaceIds).toEqual([]);

    // Typing in search input updates exploreSession.spaces.search
    fireEvent.change(screen.getByRole("searchbox", { name: /Search rooms/i }), {
      target: { value: "kitchen" },
    });
    const searched = requireItem(requireItem(updateExploreSession.mock.calls, 2), 0)(baseSession);
    expect(searched.spaces.search).toBe("kitchen");
  });

  it("preserves muted auto-expanded ancestor chain during search and shows clear filters on 0 matches", () => {
    const graph = buildTestGraph({
      spaces: [
        makeSpace("S_FLOOR1", { title: "First Floor" }),
        makeSpace("S_KITCHEN", {
          title: "Kitchen",
          description: "Cooking zone",
          parent_id: "S_FLOOR1",
        }),
        makeSpace("S_GARAGE", { title: "Garage" }),
      ],
    });
    const baseSession = createMockAppContext().exploreSession;

    const { rerender, ctx } = renderSpaces({
      graph,
      exploreSession: {
        ...baseSession,
        collapsedSpaceIds: ["S_FLOOR1"],
        spaces: { search: "cooking" },
      },
    });

    // Ancestor First Floor is kept, auto-expanded, and marked muted
    const floorItem = screen.getByRole("listitem", { name: /First Floor/i });
    expect(floorItem).toHaveAttribute("data-search-ancestor", "true");
    expect(screen.getByText("Kitchen")).toBeInTheDocument();
    expect(screen.queryByText("Garage")).not.toBeInTheDocument();

    // Zero matches state
    const updateExploreSession = vi.fn();
    const zeroCtx = createMockAppContext({
      graph,
      exploreSession: {
        ...baseSession,
        spaces: { search: "nonexistent-room" },
      },
      updateExploreSession,
    });
    rerender(
      <CasaOpsAppContext.Provider value={zeroCtx}>
        <SpaceExplorerView />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText(/No spaces match your current filters/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Clear filters/i }));
    expect(updateExploreSession).toHaveBeenCalledTimes(1);
    const cleared = requireItem(
      requireItem(updateExploreSession.mock.calls, 0),
      0,
    )(zeroCtx.exploreSession);
    expect(cleared.spaces.search).toBe("");
    expect(ctx).toBeDefined();
  });

  it("clamps visual depth indentation at 4 and renders compact parent path cue on deep rooms", () => {
    const graph = buildTestGraph({
      spaces: [
        makeSpace("S0", { title: "House" }),
        makeSpace("S1", { title: "Level 1", parent_id: "S0" }),
        makeSpace("S2", { title: "Kitchen", parent_id: "S1" }),
        makeSpace("S3", { title: "Pantry", parent_id: "S2" }),
        makeSpace("S4", { title: "Wall Cabinet", parent_id: "S3" }),
        makeSpace("S5", { title: "Top Shelf", parent_id: "S4" }),
      ],
    });

    renderSpaces({ graph });

    const depth4Item = screen.getByRole("listitem", { name: /Wall Cabinet/i });
    const depth5Item = screen.getByRole("listitem", { name: /Top Shelf/i });
    expect(depth4Item.style.getPropertyValue("--depth")).toBe("4");
    expect(depth5Item.style.getPropertyValue("--depth")).toBe("4");
    expect(
      within(depth5Item).getByText("House / Level 1 / Kitchen / Pantry / Wall Cabinet"),
    ).toBeInTheDocument();
  });

  it("renders SpaceRollup states, distinguishes Direct vs Total rollups, shows specs pill, and wires row actions", () => {
    const graph = buildTestGraph({
      spaces: [
        makeSpace("S_EMPTY", { title: "Attic" }),
        makeSpace("S_PAUSED", { title: "Basement" }),
        makeSpace("S_PARENT", { title: "Main Floor" }),
        makeSpace("S_CHILD", { title: "Kitchen", parent_id: "S_PARENT" }),
      ],
      deliverables: [
        makeDeliverable("D_PAUSED", { title: "Wine Rack", status: "deferred" }),
        makeDeliverable("D_DIRECT", { title: "Flooring", status: "planned" }),
        makeDeliverable("D_CHILD_DONE", { title: "Backsplash", status: "done" }),
        makeDeliverable("D_CHILD_PAUSED", { title: "Island Light", status: "deferred" }),
      ],
      tasks: [makeTask("T_DIRECT", { title: "Sweep hallway", status: "todo" })],
      edges: {
        in_space: [
          { entity_id: "D_PAUSED", space_id: "S_PAUSED" },
          { entity_id: "D_DIRECT", space_id: "S_PARENT" },
          { entity_id: "T_DIRECT", space_id: "S_PARENT" },
          { entity_id: "D_CHILD_DONE", space_id: "S_CHILD" },
          { entity_id: "D_CHILD_PAUSED", space_id: "S_CHILD" },
        ],
      },
      reference_specs: [
        {
          id: "SPEC_1",
          entity_id: "S_PARENT",
          kind: "note",
          label: "Ceiling height",
          value: "2.8m",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
        {
          id: "SPEC_2",
          entity_id: "S_PARENT",
          kind: "note",
          label: "Floor paint",
          value: "Matte oak",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      ],
    });

    const inspectEntity = vi.fn();
    const openCreateModal = vi.fn();
    renderSpaces({ graph, inspectEntity, openCreateModal });

    // Empty room -> Nothing planned yet
    const atticItem = screen.getByRole("listitem", { name: /Attic/i });
    expect(within(atticItem).getByText("Nothing planned yet")).toBeInTheDocument();
    expect(within(atticItem).queryByText("0 / 0")).not.toBeInTheDocument();

    // Paused-only room -> No active items · 1 paused
    const basementItem = screen.getByRole("listitem", { name: /Basement/i });
    expect(within(basementItem).getByText("No active items · 1 paused")).toBeInTheDocument();

    // Parent room -> Total (with sub-rooms), Direct counts, and specs pill
    const parentItem = screen.getByRole("listitem", { name: /Main Floor/i });
    expect(within(parentItem).getByText(/Total \(with sub-rooms\):/i)).toBeInTheDocument();
    expect(within(parentItem).getByText(/1 \/ 3 done/i)).toBeInTheDocument();
    expect(within(parentItem).getByText(/· 1 paused/i)).toBeInTheDocument();
    expect(within(parentItem).getByText(/Direct: 1 deliverable · 1 task/i)).toBeInTheDocument();
    expect(within(parentItem).getByText("2 specs")).toBeInTheDocument();

    // Row click opens Space Detail
    fireEvent.click(within(parentItem).getByRole("button", { name: /Open Main Floor/i }));
    expect(inspectEntity).toHaveBeenCalledWith("S_PARENT");

    // + Sub-space opens Create Space modal with parentSpaceId
    fireEvent.click(within(parentItem).getByRole("button", { name: /\+ Sub-space/i }));
    expect(openCreateModal).toHaveBeenCalledWith({ kind: "space", parentSpaceId: "S_PARENT" });
  });

  it("keeps renovation progress accurate and shows overdue vs due maintenance pills (AC-5)", () => {
    const graph = buildTestGraph({
      spaces: [
        makeSpace("S_DUE", { title: "Laundry" }),
        makeSpace("S_OVERDUE", { title: "Kitchen" }),
      ],
      deliverables: [makeDeliverable("D_KIT_DONE", { title: "Install cabinets", status: "done" })],
      tasks: [
        makeTask("T_DUE", {
          title: "Clean lint trap",
          scheduled_date: "2026-06-01",
          recurrence: { mode: "after_completion", interval: 1, unit: "month" },
        }),
        makeTask("T_OVERDUE", {
          title: "Replace water filter",
          scheduled_date: "2026-05-20",
          recurrence: { mode: "after_completion", interval: 6, unit: "month" },
        }),
      ],
      edges: {
        in_space: [
          { entity_id: "D_KIT_DONE", space_id: "S_OVERDUE" },
          { entity_id: "T_DUE", space_id: "S_DUE" },
          { entity_id: "T_OVERDUE", space_id: "S_OVERDUE" },
        ],
      },
    });

    renderSpaces({ graph, today: "2026-06-01" });

    const kitchenItem = screen.getByRole("listitem", { name: /Kitchen/i });
    expect(within(kitchenItem).getByText("1 / 1 done")).toBeInTheDocument();
    expect(within(kitchenItem).getByText("1 routine")).toBeInTheDocument();
    expect(within(kitchenItem).queryByText("1 task")).not.toBeInTheDocument();
    const overduePill = within(kitchenItem).getByText("1 maintenance overdue");
    expect(overduePill).toHaveAttribute("data-maintenance-tone", "overdue");

    const laundryItem = screen.getByRole("listitem", { name: /Laundry/i });
    expect(within(laundryItem).getByText("1 routine")).toBeInTheDocument();
    const duePill = within(laundryItem).getByText("1 maintenance due");
    expect(duePill).toHaveAttribute("data-maintenance-tone", "due");

    expect(screen.getByRole("button", { name: /^New Space$/i })).toBeInTheDocument();
  });

  it("excludes FULFILLS tasks and same-space child subtasks from direct task counts so deliverables + tasks match SpaceRollup 1-to-1", () => {
    const graph = buildTestGraph({
      spaces: [makeSpace("S_BATH", { title: "Primary Bath" })],
      deliverables: [
        makeDeliverable("D_VANITY", {
          title: "Primary Bath Vanity Upgrade",
          status: "in_progress",
        }),
      ],
      tasks: [
        makeTask("T_FULFILL", { title: "Install double vanity", status: "todo" }),
        makeTask("T_STANDALONE", { title: "Paint trim", status: "todo" }),
        makeTask("T_SUBTASK", {
          title: "Sand baseboards",
          status: "todo",
          parent_id: "T_STANDALONE",
        }),
        makeTask("T_ROUTINE", {
          title: "Reseal vanity silicone",
          status: "todo",
          recurrence: { mode: "after_completion", interval: 1, unit: "year" },
        }),
      ],
      edges: {
        fulfills: [{ task_id: "T_FULFILL", deliverable_id: "D_VANITY" }],
        in_space: [
          { entity_id: "D_VANITY", space_id: "S_BATH" },
          { entity_id: "T_FULFILL", space_id: "S_BATH" },
          { entity_id: "T_STANDALONE", space_id: "S_BATH" },
          { entity_id: "T_SUBTASK", space_id: "S_BATH" },
          { entity_id: "T_ROUTINE", space_id: "S_BATH" },
        ],
      },
    });

    renderSpaces({ graph, today: "2026-06-01" });

    const bathItem = screen.getByRole("listitem", { name: /Primary Bath/i });
    // Rollup has 2 renovation items (1 deliverable + 1 top-level standalone task)
    expect(within(bathItem).getByText("0 / 2 done")).toBeInTheDocument();
    // Direct summary matches 1-to-1: 1 deliverable · 1 task · 1 routine (FULFILLS task & child subtask not double-counted)
    expect(within(bathItem).getByText("1 deliverable · 1 task · 1 routine")).toBeInTheDocument();
  });
});

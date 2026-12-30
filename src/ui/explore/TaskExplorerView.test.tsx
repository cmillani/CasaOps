import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addAdvances,
  addDependency,
  addFulfills,
  addHasContact,
  addInBundle,
  addInSpace,
  addReferenceSpec,
  type CasaOpsGraph,
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSpace,
  createTask,
  transitionStatus,
} from "../../domain";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { DEFAULT_EXPLORE_SESSION_STATE, type ExploreUiSessionState } from "./sessionState";
import { TaskExplorerView } from "./TaskExplorerView";

const NOW = "2026-06-15T10:00:00Z";
const TODAY = "2026-06-15";

function unwrap<T>(res: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!res.ok) {
    throw new Error(`Fixture mutation failed: ${res.error.message}`);
  }
  return res.value;
}

function buildTaskTestGraph() {
  let seq = 0;
  const ctx = { now: NOW, nextId: () => `tl_task_${++seq}` };
  let graph: CasaOpsGraph = createEmptyGraph();

  // Spaces
  graph = unwrap(createSpace(graph, { id: "sp_main", title: "Main Floor" }, ctx)).graph;
  graph = unwrap(
    createSpace(graph, { id: "sp_kitchen", title: "Kitchen", parent_id: "sp_main" }, ctx),
  ).graph;
  graph = unwrap(createSpace(graph, { id: "sp_yard", title: "Backyard" }, ctx)).graph;

  // Spec on Kitchen
  graph = unwrap(
    addReferenceSpec(
      graph,
      {
        id: "spec_counter",
        entity_id: "sp_kitchen",
        kind: "note",
        label: "Countertop depth",
        value: "65cm",
      },
      ctx,
    ),
  ).graph;

  // Contact & Bundle for fallback filtering
  graph = unwrap(
    createContact(graph, { id: "c_elec", name: "Alex Spark", role_or_trade: "Electrician" }, ctx),
  ).graph;
  graph = unwrap(
    createBundle(graph, { id: "bnd_elec", title: "Wiring Bundle", kind: "vendor_quote" }, ctx),
  ).graph;
  graph = unwrap(addHasContact(graph, "bnd_elec", "c_elec", "selected")).graph;

  // Gate & Deliverable
  graph = unwrap(createGate(graph, { id: "gt_insp", title: "Rough-In Inspection" }, ctx)).graph;
  graph = unwrap(
    createDeliverable(graph, { id: "del_island", title: "Kitchen Island" }, ctx),
  ).graph;
  graph = unwrap(addInSpace(graph, "del_island", "sp_kitchen")).graph;

  // 1. Active Parent task (NOT directly in Kitchen) with 1 open child (in Kitchen), 1 done child, 1 canceled child
  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_parent_open",
        title: "Prepare Kitchen Cabinets",
        priority: "P1",
        execution_type: "vendor",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_child_open",
        title: "Level base frames",
        parent_id: "t_parent_open",
        priority: "P1",
        execution_type: "diy",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(addInSpace(graph, "t_child_open", "sp_kitchen")).graph;
  graph = unwrap(addFulfills(graph, "t_child_open", "del_island")).graph;
  graph = unwrap(addAdvances(graph, "t_child_open", "gt_insp")).graph;

  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_child_done",
        title: "Measure wall studs",
        parent_id: "t_parent_open",
        execution_type: "diy",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(transitionStatus(graph, "t_child_done", "done", ctx, TODAY)).graph;

  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_child_canceled",
        title: "Order extra trim",
        parent_id: "t_parent_open",
        execution_type: "purchase",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(transitionStatus(graph, "t_child_canceled", "canceled", ctx, TODAY)).graph;

  // 2. Ready to Complete parent task (all children done)
  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_parent_ready",
        title: "Upgrade Circuit Panel",
        priority: "P0",
        execution_type: "vendor",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(addInBundle(graph, "t_parent_ready", "bnd_elec")).graph;
  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_ready_child",
        title: "Label breaker slots",
        parent_id: "t_parent_ready",
        execution_type: "diy",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(transitionStatus(graph, "t_ready_child", "done", ctx, TODAY)).graph;

  // 3. Leaf task in Backyard, waiting on external, execution_type: null (TBD), blocked by gate
  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_yard_tbd",
        title: "Plan Deck Lighting",
        priority: "P2",
        execution_type: null,
        ball_in_court: "external",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(addInSpace(graph, "t_yard_tbd", "sp_yard")).graph;
  graph = unwrap(addDependency(graph, "t_yard_tbd", "gt_insp")).graph;

  // 4. Top-level done task
  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_top_done",
        title: "Clean Attic Access",
        priority: "P3",
        execution_type: "diy",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(transitionStatus(graph, "t_top_done", "done", ctx, TODAY)).graph;

  return {
    graph,
    ids: {
      spMain: "sp_main",
      spKitchen: "sp_kitchen",
      spYard: "sp_yard",
      cElec: "c_elec",
      bndElec: "bnd_elec",
      tParentOpen: "t_parent_open",
      tChildOpen: "t_child_open",
      tChildDone: "t_child_done",
      tChildCanceled: "t_child_canceled",
      tParentReady: "t_parent_ready",
      tYardTbd: "t_yard_tbd",
      tTopDone: "t_top_done",
    },
  };
}

function renderWithState(
  initialOverrides: Partial<CasaOpsAppContextValue> = {},
  initialSession: ExploreUiSessionState = DEFAULT_EXPLORE_SESSION_STATE,
) {
  function Harness() {
    const [exploreSession, setExploreSession] = useState<ExploreUiSessionState>(initialSession);
    const ctx = createMockAppContext({
      today: TODAY,
      ...initialOverrides,
      exploreSession,
      updateExploreSession: (updater) => {
        setExploreSession((prev) => updater(prev));
      },
    });
    return (
      <CasaOpsAppContext.Provider value={ctx}>
        <TaskExplorerView />
      </CasaOpsAppContext.Provider>
    );
  }

  return render(<Harness />);
}

describe("TaskExplorerView (AC-5)", () => {
  let restoreViewport: (() => void) | null = null;

  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it("defaults to Flat Ledger with parent rollups, Ready to Complete 1-tap Mark Done, Specs (N) chip, and accurate active/done/canceled counts", () => {
    restoreViewport = mockViewport("desktop");
    const { graph, ids } = buildTaskTestGraph();
    const completeOrUnlock = vi.fn(async () => true);
    const openSpecsPreview = vi.fn();
    const inspectEntity = vi.fn();

    renderWithState({ graph, completeOrUnlock, openSpecsPreview, inspectEntity });

    // Active: t_parent_open, t_child_open, t_parent_ready, t_yard_tbd = 4
    // Done: t_child_done, t_ready_child, t_top_done = 3
    // Canceled: t_child_canceled = 1
    expect(screen.getByText(/4 active · 3 done · 1 canceled/i)).toBeInTheDocument();

    // Parent rollup copy: "1 of 2 subtasks open · 1 canceled"
    expect(screen.getByText(/1 of 2 subtasks open · 1 canceled/i)).toBeInTheDocument();

    // Ready to Complete parent has 1-tap Mark Done button
    const markDoneBtn = screen.getByRole("button", { name: /mark done/i });
    fireEvent.click(markDoneBtn);
    expect(completeOrUnlock).toHaveBeenCalledWith(ids.tParentReady);
    expect(inspectEntity).not.toHaveBeenCalled();

    // Direct tappable Specs (1) chip on task inheriting Kitchen spec
    const specsBtn = screen.getByRole("button", { name: /specs \(1\)/i });
    fireEvent.click(specsBtn);
    expect(openSpecsPreview).toHaveBeenCalledWith({
      entityType: "task",
      entityId: ids.tChildOpen,
    });
    expect(inspectEntity).not.toHaveBeenCalled();

    // TBD execution type chip rendered for execution_type: null
    expect(screen.getByText("TBD")).toBeInTheDocument();
  });

  it("supports Tree view with Expand/Collapse all and in-parent collapsible Completed & Canceled subtasks (K)", () => {
    restoreViewport = mockViewport("desktop");
    const { graph } = buildTaskTestGraph();

    renderWithState(
      { graph },
      {
        ...DEFAULT_EXPLORE_SESSION_STATE,
        tasks: {
          ...DEFAULT_EXPLORE_SESSION_STATE.tasks,
          viewMode: "tree",
        },
      },
    );

    expect(screen.getByText("Level base frames")).toBeInTheDocument();

    // In-parent resolved subtasks under Prepare Kitchen Cabinets (1 done + 1 canceled = 2)
    const inParentResolvedBtn = screen.getByRole("button", {
      name: /completed & canceled subtasks \(2\)/i,
    });
    expect(inParentResolvedBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Measure wall studs")).not.toBeInTheDocument();

    fireEvent.click(inParentResolvedBtn);
    expect(inParentResolvedBtn).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Measure wall studs")).toBeInTheDocument();
    expect(screen.getByText("Order extra trim")).toBeInTheDocument();

    // Collapse all hides child tasks
    fireEvent.click(screen.getByRole("button", { name: /collapse all/i }));
    expect(screen.queryByText("Level base frames")).not.toBeInTheDocument();

    // Expand all restores child tasks
    fireEvent.click(screen.getByRole("button", { name: /expand all/i }));
    expect(screen.getByText("Level base frames")).toBeInTheDocument();
  });

  it("preserves Tree view under Space-only filter with muted non-matching ancestors, and auto-flattens on text search or non-Space filters", () => {
    restoreViewport = mockViewport("desktop");
    const { graph, ids } = buildTaskTestGraph();

    renderWithState(
      { graph },
      {
        ...DEFAULT_EXPLORE_SESSION_STATE,
        tasks: {
          ...DEFAULT_EXPLORE_SESSION_STATE.tasks,
          viewMode: "tree",
          spaceIds: [ids.spKitchen],
        },
      },
    );

    // Space-only filter preserves Tree view (no auto-flatten note)
    expect(
      screen.queryByText(/showing flat matches while filters are active/i),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/showing 1 of 4 active/i)).toBeInTheDocument();

    // Non-matching ancestor "Prepare Kitchen Cabinets" is rendered muted, while matching child "Level base frames" is visible
    const mutedAncestor = screen
      .getByText("Prepare Kitchen Cabinets")
      .closest("[data-muted-ancestor='true']");
    expect(mutedAncestor).not.toBeNull();
    expect(screen.getByText("Level base frames")).toBeInTheDocument();
    expect(screen.queryByText("Plan Deck Lighting")).not.toBeInTheDocument();

    // Typing a search query triggers auto-flatten with calm inline note
    const searchInput = screen.getByRole("searchbox", { name: /search tasks/i });
    fireEvent.change(searchInput, { target: { value: "Level" } });
    expect(screen.getByText(/showing flat matches while filters are active/i)).toBeInTheDocument();
    expect(screen.getByText("Level base frames")).toBeInTheDocument();
    expect(screen.queryByText("Prepare Kitchen Cabinets")).not.toBeInTheDocument();
  });

  it("filters by Contact using direct + non-rejected Bundle fallback and collapses all 7 filter dimensions into ExploreFilterSheet on mobile (<768px)", () => {
    restoreViewport = mockViewport("mobile");
    const { graph } = buildTaskTestGraph();

    renderWithState({ graph });

    const filtersBtn = screen.getByRole("button", { name: /filters/i });
    fireEvent.click(filtersBtn);

    const dialog = screen.getByRole("dialog", { name: /filter tasks/i });
    // Verify all 7 filter sections are housed inside the mobile bottom sheet
    expect(within(dialog).getByText("Status")).toBeInTheDocument();
    expect(within(dialog).getByText("Execution Type")).toBeInTheDocument();
    expect(within(dialog).getByText("Turn")).toBeInTheDocument();
    expect(within(dialog).getByText("Space")).toBeInTheDocument();
    expect(within(dialog).getByText("Bundle")).toBeInTheDocument();
    expect(within(dialog).getByText("Contact")).toBeInTheDocument();
    expect(within(dialog).getByText("Priority")).toBeInTheDocument();

    // Select Contact "Alex Spark" (linked via selected role on Wiring Bundle -> Upgrade Circuit Panel)
    fireEvent.click(within(dialog).getByLabelText("Alex Spark"));
    fireEvent.click(within(dialog).getByRole("button", { name: /^done$/i }));

    expect(screen.getByRole("button", { name: /filters \(1\)/i })).toBeInTheDocument();
    expect(screen.getByText(/showing 1 of 4 active/i)).toBeInTheDocument();
    expect(screen.getByText("Upgrade Circuit Panel")).toBeInTheDocument();
    expect(screen.queryByText("Plan Deck Lighting")).not.toBeInTheDocument();
  });

  it("renders empty-household onboarding when graph is empty and perspective-empty state when 0 tasks exist", () => {
    restoreViewport = mockViewport("desktop");
    const openCapture = vi.fn();

    const { unmount } = renderWithState({ graph: createEmptyGraph(), isEmpty: true, openCapture });

    const firstNewTaskBtn = screen.getAllByRole("button", { name: /\+ new task/i })[0];
    if (firstNewTaskBtn === undefined) {
      throw new Error("Expected + New Task button");
    }
    fireEvent.click(firstNewTaskBtn);
    expect(openCapture).toHaveBeenCalledWith({ initialEntityType: "task" });
    unmount();

    const spaceOnly = unwrap(
      createSpace(createEmptyGraph(), { id: "sp_only", title: "Hall" }, { now: NOW }),
    ).graph;
    renderWithState({ graph: spaceOnly, isEmpty: false });
    expect(screen.getByText(/no tasks yet/i)).toBeInTheDocument();
  });

  it("supports desktop filter popovers, bottom Completed & Canceled section, individual tree chevron toggle, and row inspection", () => {
    restoreViewport = mockViewport("desktop");
    const { graph, ids } = buildTaskTestGraph();
    const inspectEntity = vi.fn();

    renderWithState({ graph, inspectEntity });

    // Bottom Completed & Canceled section starts collapsed and expands on click
    const resolvedBtn = screen.getByRole("button", { name: /completed & canceled \(4\)/i });
    expect(resolvedBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(resolvedBtn);
    expect(resolvedBtn).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Clean Attic Access")).toBeInTheDocument();

    // Desktop Execution Type popover -> filter to TBD
    fireEvent.click(screen.getByRole("button", { name: /^execution type$/i }));
    fireEvent.click(screen.getByLabelText("TBD"));
    expect(screen.getByText("Plan Deck Lighting")).toBeInTheDocument();
    expect(screen.queryByText("Upgrade Circuit Panel")).not.toBeInTheDocument();

    // Clear all restores full list
    fireEvent.click(screen.getByRole("button", { name: /clear all/i }));

    // Switch to Tree mode and toggle individual parent chevron
    fireEvent.click(screen.getByRole("button", { name: /^tree$/i }));
    const collapseParentBtn = screen.getByRole("button", {
      name: /collapse prepare kitchen cabinets/i,
    });
    expect(collapseParentBtn).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(collapseParentBtn);
    expect(screen.queryByText("Level base frames")).not.toBeInTheDocument();

    // Clicking task row opens inspectEntity
    fireEvent.click(screen.getByText("Upgrade Circuit Panel"));
    expect(inspectEntity).toHaveBeenCalledWith(ids.tParentReady);
  });

  it("inherits ancestor-task IN_SPACE in Space-filtered Tree mode and excludes canceled FULFILLS deliverables from space and bundle filters", () => {
    restoreViewport = mockViewport("desktop");
    let seq = 0;
    const ctx = { now: NOW, nextId: () => `tl_reg_${++seq}` };
    let graph = createEmptyGraph();

    graph = unwrap(createSpace(graph, { id: "sp_bath", title: "Bath" }, ctx)).graph;
    graph = unwrap(
      createBundle(graph, { id: "bnd_tile", title: "Tile Package", kind: "vendor_quote" }, ctx),
    ).graph;

    // Parent task linked directly to Bath; child subtask has NO direct IN_SPACE edge
    graph = unwrap(
      createTask(graph, { id: "t_bath_parent", title: "Retile Shower", priority: "P1" }, ctx),
    ).graph;
    graph = unwrap(addInSpace(graph, "t_bath_parent", "sp_bath")).graph;
    graph = unwrap(
      createTask(
        graph,
        { id: "t_bath_child", title: "Seal grout lines", parent_id: "t_bath_parent" },
        ctx,
      ),
    ).graph;

    // Canceled deliverable in Bath + Tile Package fulfilled by an unlinked task -> MUST NOT match
    graph = unwrap(
      createDeliverable(graph, { id: "del_canceled", title: "Old Tub Plan" }, ctx),
    ).graph;
    graph = unwrap(addInSpace(graph, "del_canceled", "sp_bath")).graph;
    graph = unwrap(addInBundle(graph, "del_canceled", "bnd_tile")).graph;
    graph = unwrap(
      createTask(graph, { id: "t_orphan_canceled", title: "Orphan Tub Step" }, ctx),
    ).graph;
    graph = unwrap(addFulfills(graph, "t_orphan_canceled", "del_canceled")).graph;
    graph = unwrap(transitionStatus(graph, "del_canceled", "canceled", ctx, TODAY)).graph;

    // Space-filtered Tree mode includes both space-linked parent and its unlinked subtask, excluding canceled-deliverable task
    const { unmount } = renderWithState(
      { graph },
      {
        ...DEFAULT_EXPLORE_SESSION_STATE,
        tasks: {
          ...DEFAULT_EXPLORE_SESSION_STATE.tasks,
          viewMode: "tree",
          spaceIds: ["sp_bath"],
        },
      },
    );

    expect(screen.getByText(/showing 2 of 3 active/i)).toBeInTheDocument();
    expect(screen.getByText("Retile Shower")).toBeInTheDocument();
    expect(screen.getByText("Seal grout lines")).toBeInTheDocument();
    expect(screen.queryByText("Orphan Tub Step")).not.toBeInTheDocument();
    unmount();

    // Bundle filter also excludes task linked only via canceled FULFILLS deliverable
    renderWithState(
      { graph },
      {
        ...DEFAULT_EXPLORE_SESSION_STATE,
        tasks: {
          ...DEFAULT_EXPLORE_SESSION_STATE.tasks,
          bundleIds: ["bnd_tile"],
        },
      },
    );
    expect(screen.getByText(/no tasks match your current filters/i)).toBeInTheDocument();
    expect(screen.queryByText("Orphan Tub Step")).not.toBeInTheDocument();
  });

  it("dismisses desktop filter popovers on outside mousedown and Escape", () => {
    restoreViewport = mockViewport("desktop");
    const { graph } = buildTaskTestGraph();

    renderWithState({ graph });

    const statusTrigger = screen.getByRole("button", { name: /^status$/i });
    fireEvent.click(statusTrigger);
    expect(statusTrigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("Actionable")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(statusTrigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("Actionable")).not.toBeInTheDocument();

    fireEvent.click(statusTrigger);
    expect(statusTrigger).toHaveAttribute("aria-expanded", "true");
    fireEvent.mouseDown(document.body);
    expect(statusTrigger).toHaveAttribute("aria-expanded", "false");
  });

  it("filters by All | One-Time | Recurring and searches reference_specs and occurrence notes (AC-4, AC-7)", () => {
    let seq = 1;
    const ctx = { now: NOW, nextId: () => `rec_${seq++}` };
    let graph = createEmptyGraph();
    graph = unwrap(createSpace(graph, { id: "sp_kit", title: "Kitchen" }, ctx)).graph;
    graph = unwrap(
      createTask(graph, { id: "t_onetime", title: "Paint pantry shelf", priority: "P2" }, ctx),
    ).graph;
    graph = unwrap(
      createTask(
        graph,
        {
          id: "t_rec",
          title: "Replace water cartridge",
          priority: "P1",
          scheduled_date: TODAY,
          recurrence: { mode: "after_completion", interval: 6, unit: "month" },
        },
        ctx,
      ),
    ).graph;

    graph = {
      ...graph,
      reference_specs: [
        {
          id: "spec_cartridge",
          entity_id: "t_rec",
          kind: "note",
          label: "Filter model",
          value: "MWF-9000",
          created_at: NOW,
          updated_at: NOW,
        },
      ],
      timeline: [
        {
          id: "tl_occ_1",
          entity_id: "t_rec",
          kind: "system",
          created_at: NOW,
          event: {
            type: "occurrence_completed",
            completed_on: "2026-04-01",
            previous_scheduled_date: "2026-04-01",
            next_scheduled_date: TODAY,
            note: "Flushed lines with vinegar",
          },
        },
      ],
    };

    renderWithState({ graph });

    // All shows both tasks
    expect(screen.getByText("Paint pantry shelf")).toBeInTheDocument();
    expect(screen.getByText("Replace water cartridge")).toBeInTheDocument();

    // Recurring filter shows only recurring task
    fireEvent.click(screen.getByRole("button", { name: /^Recurring$/i }));
    expect(screen.queryByText("Paint pantry shelf")).not.toBeInTheDocument();
    expect(screen.getByText("Replace water cartridge")).toBeInTheDocument();

    // One-Time filter shows only one-time task
    fireEvent.click(screen.getByRole("button", { name: /^One-Time$/i }));
    expect(screen.getByText("Paint pantry shelf")).toBeInTheDocument();
    expect(screen.queryByText("Replace water cartridge")).not.toBeInTheDocument();

    // Back to All and search by reference_specs value
    fireEvent.click(screen.getByRole("button", { name: /^All$/i }));
    const searchInput = screen.getByRole("searchbox", { name: /search tasks/i });
    fireEvent.change(searchInput, { target: { value: "MWF-9000" } });
    expect(screen.getByText("Replace water cartridge")).toBeInTheDocument();
    expect(screen.queryByText("Paint pantry shelf")).not.toBeInTheDocument();

    // Search by occurrence event.note
    fireEvent.change(searchInput, { target: { value: "vinegar" } });
    expect(screen.getByText("Replace water cartridge")).toBeInTheDocument();
    expect(screen.queryByText("Paint pantry shelf")).not.toBeInTheDocument();
  });
});

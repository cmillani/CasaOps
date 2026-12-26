import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addDependency,
  addFulfills,
  addInBundle,
  addInSpace,
  addReferenceSpec,
  type CasaOpsGraph,
  createBundle,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSpace,
  createTask,
  transitionStatus,
} from "../../domain";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { DeliverableExplorerView } from "./DeliverableExplorerView";
import { DEFAULT_EXPLORE_SESSION_STATE, type ExploreUiSessionState } from "./sessionState";

const NOW = "2026-06-15T10:00:00Z";
const TODAY = "2026-06-15";

function unwrap<T>(res: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!res.ok) {
    throw new Error(`Fixture mutation failed: ${res.error.message}`);
  }
  return res.value;
}

function buildDeliverableTestGraph() {
  let seq = 0;
  const ctx = { now: NOW, nextId: () => `tl_del_${++seq}` };
  let graph: CasaOpsGraph = createEmptyGraph();

  // Spaces: Upstairs -> Bath 1, Garage
  const sUpstairs = unwrap(createSpace(graph, { id: "sp_upstairs", title: "Upstairs" }, ctx));
  graph = sUpstairs.graph;
  const sBath = unwrap(
    createSpace(graph, { id: "sp_bath", title: "Bath 1", parent_id: "sp_upstairs" }, ctx),
  );
  graph = sBath.graph;
  const sGarage = unwrap(createSpace(graph, { id: "sp_garage", title: "Garage" }, ctx));
  graph = sGarage.graph;
  const sKitchen = unwrap(createSpace(graph, { id: "sp_kitchen", title: "Kitchen" }, ctx));
  graph = sKitchen.graph;

  // Reference spec on Bath 1
  graph = unwrap(
    addReferenceSpec(
      graph,
      {
        id: "spec_bath_tile",
        entity_id: "sp_bath",
        kind: "note",
        label: "Tile size",
        value: "60x60 porcelain matte",
      },
      ctx,
    ),
  ).graph;

  // Bundles
  const bPlumb = unwrap(
    createBundle(graph, { id: "bnd_plumb", title: "Plumbing Package", kind: "vendor_quote" }, ctx),
  );
  graph = bPlumb.graph;
  const bElec = unwrap(
    createBundle(graph, { id: "bnd_elec", title: "Electrical Batch", kind: "work_window" }, ctx),
  );
  graph = bElec.graph;

  // Gate blocking one deliverable
  const gPermit = unwrap(
    createGate(graph, { id: "gt_permit", title: "City Permit", status: "locked" }, ctx),
  );
  graph = gPermit.graph;

  // 1. Multi-space deliverable in Bath 1, Garage, Kitchen (in Plumbing + Electrical bundles)
  //    In Progress: 1 done delivery task + 1 open delivery task + 1 open coordination task
  graph = unwrap(
    createDeliverable(
      graph,
      { id: "del_vanity", title: "Install Vanity & Pipes", priority: "P1" },
      ctx,
    ),
  ).graph;
  graph = unwrap(addInSpace(graph, "del_vanity", "sp_bath")).graph;
  graph = unwrap(addInSpace(graph, "del_vanity", "sp_garage")).graph;
  graph = unwrap(addInSpace(graph, "del_vanity", "sp_kitchen")).graph;
  graph = unwrap(addInBundle(graph, "del_vanity", "bnd_plumb")).graph;
  graph = unwrap(addInBundle(graph, "del_vanity", "bnd_elec")).graph;

  graph = unwrap(
    createTask(
      graph,
      { id: "t_vanity_buy", title: "Buy vanity faucet", execution_type: "purchase" },
      ctx,
    ),
  ).graph;
  graph = unwrap(addFulfills(graph, "t_vanity_buy", "del_vanity")).graph;
  graph = unwrap(transitionStatus(graph, "t_vanity_buy", "done", ctx, TODAY)).graph;
  graph = unwrap(
    createTask(
      graph,
      { id: "t_vanity_inst", title: "Mount vanity unit", execution_type: "vendor" },
      ctx,
    ),
  ).graph;
  graph = unwrap(addFulfills(graph, "t_vanity_inst", "del_vanity")).graph;
  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_vanity_coord",
        title: "Confirm plumber arrival",
        execution_type: "coordination",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(addFulfills(graph, "t_vanity_coord", "del_vanity")).graph;

  // 2. Waiting on paused work deliverable (Garage) -> fulfills task paused via parent task
  graph = unwrap(
    createDeliverable(
      graph,
      { id: "del_shelving", title: "Garage Wall Shelving", priority: "P2" },
      ctx,
    ),
  ).graph;
  graph = unwrap(addInSpace(graph, "del_shelving", "sp_garage")).graph;
  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_shelf_parent",
        title: "Pause Garage Storage Redesign",
        execution_type: "diy",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_shelf_mount",
        title: "Anchor steel rails",
        execution_type: "diy",
        parent_id: "t_shelf_parent",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(addFulfills(graph, "t_shelf_mount", "del_shelving")).graph;
  graph = unwrap(transitionStatus(graph, "t_shelf_parent", "deferred", ctx, TODAY)).graph;

  // 3. No delivery step yet (Unassigned / Whole House) -> 1 done prep task, 0 delivery steps
  graph = unwrap(
    createDeliverable(
      graph,
      { id: "del_paint", title: "Whole House Paint Plan", priority: "P2" },
      ctx,
    ),
  ).graph;
  graph = unwrap(
    createTask(
      graph,
      {
        id: "t_paint_quote",
        title: "Collect paint quotes",
        execution_type: "outreach",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(addFulfills(graph, "t_paint_quote", "del_paint")).graph;
  graph = unwrap(transitionStatus(graph, "t_paint_quote", "done", ctx, TODAY)).graph;

  // 4. Ready to Complete deliverable (Bath 1) -> all delivery steps done
  graph = unwrap(
    createDeliverable(
      graph,
      { id: "del_mirror", title: "Backlit Mirror Setup", priority: "P1" },
      ctx,
    ),
  ).graph;
  graph = unwrap(addInSpace(graph, "del_mirror", "sp_bath")).graph;
  graph = unwrap(
    createTask(graph, { id: "t_mirror_hang", title: "Hang mirror", execution_type: "diy" }, ctx),
  ).graph;
  graph = unwrap(addFulfills(graph, "t_mirror_hang", "del_mirror")).graph;
  graph = unwrap(transitionStatus(graph, "t_mirror_hang", "done", ctx, TODAY)).graph;

  // 5. Blocked deliverable (Garage) -> depends on locked gate
  graph = unwrap(
    createDeliverable(
      graph,
      { id: "del_charger", title: "EV Charger Circuit", priority: "P0" },
      ctx,
    ),
  ).graph;
  graph = unwrap(addInSpace(graph, "del_charger", "sp_garage")).graph;
  graph = unwrap(addInBundle(graph, "del_charger", "bnd_elec")).graph;
  graph = unwrap(addDependency(graph, "del_charger", "gt_permit")).graph;

  // 6. Done deliverable
  graph = unwrap(
    createDeliverable(graph, { id: "del_done", title: "Replace Front Lock", priority: "P2" }, ctx),
  ).graph;
  graph = unwrap(addInSpace(graph, "del_done", "sp_garage")).graph;
  graph = unwrap(transitionStatus(graph, "del_done", "done", ctx, TODAY)).graph;

  // 7. Canceled deliverable
  graph = unwrap(
    createDeliverable(graph, { id: "del_canceled", title: "Old Awning Plan", priority: "P3" }, ctx),
  ).graph;
  graph = unwrap(transitionStatus(graph, "del_canceled", "canceled", ctx, TODAY)).graph;

  return {
    graph,
    ids: {
      spUpstairs: "sp_upstairs",
      spBath: "sp_bath",
      spGarage: "sp_garage",
      spKitchen: "sp_kitchen",
      bndPlumb: "bnd_plumb",
      bndElec: "bnd_elec",
      delVanity: "del_vanity",
      delShelving: "del_shelving",
      delPaint: "del_paint",
      delMirror: "del_mirror",
      delCharger: "del_charger",
      delDone: "del_done",
      delCanceled: "del_canceled",
      tShelfParent: "t_shelf_parent",
    },
  };
}

function renderWithState(
  initialOverrides: Partial<CasaOpsAppContextValue> = {},
  initialSession: ExploreUiSessionState = DEFAULT_EXPLORE_SESSION_STATE,
) {
  const spy = vi.fn();

  function Harness() {
    const [exploreSession, setExploreSession] = useState<ExploreUiSessionState>(initialSession);
    const ctx = createMockAppContext({
      today: TODAY,
      ...initialOverrides,
      exploreSession,
      updateExploreSession: (updater) => {
        setExploreSession((prev) => {
          const next = updater(prev);
          spy(next);
          return next;
        });
      },
    });
    return (
      <CasaOpsAppContext.Provider value={ctx}>
        <DeliverableExplorerView />
      </CasaOpsAppContext.Provider>
    );
  }

  return {
    ...render(<Harness />),
    onSessionChange: spy,
  };
}

describe("DeliverableExplorerView (AC-4)", () => {
  let restoreViewport: (() => void) | null = null;

  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it("renders calm empty-household onboarding when graph is empty", () => {
    restoreViewport = mockViewport("desktop");
    const openCapture = vi.fn();
    const openImportModal = vi.fn();
    const loadSampleHousehold = vi.fn(async () => true);

    renderWithState({
      graph: createEmptyGraph(),
      isEmpty: true,
      openCapture,
      openImportModal,
      loadSampleHousehold,
    });

    expect(screen.getByRole("heading", { name: /deliverables/i })).toBeInTheDocument();
    const firstNewDelivBtn = screen.getAllByRole("button", { name: /\+ new deliverable/i })[0];
    if (firstNewDelivBtn === undefined) {
      throw new Error("Expected + New Deliverable button");
    }
    fireEvent.click(firstNewDelivBtn);
    expect(openCapture).toHaveBeenCalledWith({ initialEntityType: "deliverable" });
    fireEvent.click(screen.getByRole("button", { name: /import json backup/i }));
    expect(openImportModal).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /load sample household/i }));
    expect(loadSampleHousehold).toHaveBeenCalled();
  });

  it("defaults to By Space with alphabetical full paths, trailing Unassigned / Whole House, deduplicated counts, and switches cleanly across By Space | By Status | By Bundle", () => {
    restoreViewport = mockViewport("desktop");
    const { graph } = buildDeliverableTestGraph();

    const { onSessionChange } = renderWithState({ graph });

    // 5 unique active deliverables, 1 done, 1 canceled (strictly deduplicated despite multi-space)
    expect(screen.getByText(/5 active · 1 done · 1 canceled/i)).toBeInTheDocument();

    // Group headings in By Space order: Garage, Kitchen, Upstairs / Bath 1, Unassigned / Whole House
    const headings = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent?.trim());
    expect(headings).toEqual([
      "Garage",
      "Kitchen",
      "Upstairs / Bath 1",
      "Unassigned / Whole House",
    ]);

    // Multi-space deliverable in Upstairs / Bath 1 shows "Also in Garage +1" (since Garage & Kitchen)
    const bathSection = screen.getByRole("region", { name: /upstairs \/ bath 1/i });
    expect(within(bathSection).getByText("Install Vanity & Pipes")).toBeInTheDocument();
    expect(within(bathSection).getByText(/also in garage \+1/i)).toBeInTheDocument();

    // Switch to By Status
    fireEvent.click(screen.getByRole("button", { name: /by status/i }));
    expect(onSessionChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        deliverables: expect.objectContaining({ groupBy: "status" }),
      }),
    );
    const statusHeadings = screen
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent?.trim());
    expect(statusHeadings).toEqual([
      "Ready to Complete",
      "Needs Next Action — Waiting on paused work",
      "Needs Next Action — No installation/purchase step yet",
      "In Progress",
      "Blocked",
    ]);

    // Switch to By Bundle
    fireEvent.click(screen.getByRole("button", { name: /by bundle/i }));
    const bundleHeadings = screen
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent?.trim());
    expect(bundleHeadings).toEqual(["Electrical Batch", "Plumbing Package", "No Bundle"]);
  });

  it("prunes unrelated co-space groups when Space filter is active (with subtree expansion) while retaining Also in pill, and shows Showing X of Y active", () => {
    restoreViewport = mockViewport("desktop");
    const { graph, ids } = buildDeliverableTestGraph();

    renderWithState(
      { graph },
      {
        ...DEFAULT_EXPLORE_SESSION_STATE,
        deliverables: {
          ...DEFAULT_EXPLORE_SESSION_STATE.deliverables,
          groupBy: "space",
          spaceIds: [ids.spUpstairs],
        },
      },
    );

    // Filtering by Upstairs expands to Bath 1 -> matches Install Vanity & Pipes + Backlit Mirror Setup (2 of 5 active)
    expect(screen.getByText(/showing 2 of 5 active/i)).toBeInTheDocument();

    // Only Upstairs / Bath 1 group is rendered; Garage and Kitchen co-space groups are pruned!
    const headings = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent?.trim());
    expect(headings).toEqual(["Upstairs / Bath 1"]);

    // Multi-space pill is STILL visible on the row
    expect(screen.getByText(/also in garage \+1/i)).toBeInTheDocument();
  });

  it("prunes unrelated co-bundle groups when By Bundle + bundleIds filter is active", () => {
    restoreViewport = mockViewport("desktop");
    const { graph, ids } = buildDeliverableTestGraph();

    renderWithState(
      { graph },
      {
        ...DEFAULT_EXPLORE_SESSION_STATE,
        deliverables: {
          ...DEFAULT_EXPLORE_SESSION_STATE.deliverables,
          groupBy: "bundle",
          bundleIds: [ids.bndPlumb],
        },
      },
    );

    expect(screen.getByText(/showing 1 of 5 active/i)).toBeInTheDocument();
    const headings = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent?.trim());
    expect(headings).toEqual(["Plumbing Package"]);
    expect(screen.getByText(/also in electrical batch/i)).toBeInTheDocument();
  });

  it("surfaces clickable Paused: <Step Title> cause, transparent delivery progress, Specs (N) chip, and collapsed Completed & Canceled section", () => {
    restoreViewport = mockViewport("desktop");
    const { graph, ids } = buildDeliverableTestGraph();
    const inspectEntity = vi.fn();
    const openSpecsPreview = vi.fn();

    renderWithState(
      { graph, inspectEntity, openSpecsPreview },
      {
        ...DEFAULT_EXPLORE_SESSION_STATE,
        deliverables: {
          ...DEFAULT_EXPLORE_SESSION_STATE.deliverables,
          groupBy: "status",
        },
      },
    );

    // Waiting on paused work surfaces root paused parent task via deferred_via_ids
    const pausedBtn = screen.getByRole("button", {
      name: /paused: pause garage storage redesign/i,
    });
    fireEvent.click(pausedBtn);
    expect(inspectEntity).toHaveBeenCalledWith(ids.tShelfParent);

    // Transparent delivery progress:
    // Install Vanity & Pipes: 1 / 2 delivery steps · 1 other open
    expect(screen.getByText(/1 \/ 2 delivery steps · 1 other open/i)).toBeInTheDocument();
    // Whole House Paint Plan: 0 delivery steps · 1 prep done
    expect(screen.getByText(/0 delivery steps · 1 prep done/i)).toBeInTheDocument();

    // Tappable Specs (1) pill opens Room Specs Preview without triggering row inspect
    inspectEntity.mockClear();
    const firstSpecsBtn = screen.getAllByRole("button", { name: /specs \(1\)/i })[0];
    if (firstSpecsBtn === undefined) {
      throw new Error("Expected Specs (1) button");
    }
    fireEvent.click(firstSpecsBtn);
    expect(openSpecsPreview).toHaveBeenCalledWith({
      entityType: "deliverable",
      entityId: ids.delMirror,
    });
    expect(inspectEntity).not.toHaveBeenCalled();

    // Completed & Canceled section is collapsed by default
    const resolvedToggle = screen.getByRole("button", { name: /completed & canceled \(2\)/i });
    expect(resolvedToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Replace Front Lock")).not.toBeInTheDocument();

    fireEvent.click(resolvedToggle);
    expect(resolvedToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Replace Front Lock")).toBeInTheDocument();
    expect(screen.getByText("Old Awning Plan")).toBeInTheDocument();
  });

  it("uses ExploreFilterSheet on mobile (<768px) with Escape dismiss, removable pills, and Clear all", () => {
    restoreViewport = mockViewport("mobile");
    const { graph } = buildDeliverableTestGraph();

    renderWithState({ graph });

    const filtersBtn = screen.getByRole("button", { name: /filters/i });
    filtersBtn.focus();
    fireEvent.click(filtersBtn);

    const dialog = screen.getByRole("dialog", { name: /filter deliverables/i });
    expect(dialog).toBeInTheDocument();

    // Select Priority P0 inside the sheet
    fireEvent.click(within(dialog).getByLabelText("P0"));

    // Dismiss via Escape key and check focus restored to trigger
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(filtersBtn);

    // Filter count badge and removable pill rendered
    expect(screen.getByRole("button", { name: /filters \(1\)/i })).toBeInTheDocument();
    expect(screen.getByText(/showing 1 of 5 active/i)).toBeInTheDocument();

    // Clear all resets filter
    fireEvent.click(screen.getByRole("button", { name: /clear all/i }));
    expect(screen.getByText(/5 active · 1 done · 1 canceled/i)).toBeInTheDocument();
  });

  it("omits canceled count when 0 canceled and shows no-match empty state with Clear filters", () => {
    restoreViewport = mockViewport("desktop");
    const ctx = { now: NOW };
    let graph = createEmptyGraph();
    graph = unwrap(createDeliverable(graph, { id: "d1", title: "Deck Railings" }, ctx)).graph;

    renderWithState({ graph });
    expect(screen.getByText("1 active · 0 done")).toBeInTheDocument();
    expect(screen.queryByText(/canceled/i)).not.toBeInTheDocument();

    const searchInput = screen.getByRole("searchbox", { name: /search deliverables/i });
    fireEvent.change(searchInput, { target: { value: "nonexistent" } });

    expect(screen.getByText(/no deliverables match your current filters/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /clear filters/i }));
    expect(screen.getByText("Deck Railings")).toBeInTheDocument();
  });

  it("shows 0 delivery steps with uncategorized/coordination step count, desktop filter popovers, and perspective-empty state", () => {
    restoreViewport = mockViewport("desktop");
    let seq = 0;
    const ctx = { now: NOW, nextId: () => `tl_e_${++seq}` };

    // Non-empty household with 0 deliverables -> perspective empty card
    const spaceOnlyGraph = unwrap(
      createSpace(createEmptyGraph(), { id: "sp1", title: "Den" }, ctx),
    ).graph;
    const { unmount } = renderWithState({ graph: spaceOnlyGraph, isEmpty: false });
    expect(screen.getByText(/no deliverables yet/i)).toBeInTheDocument();
    unmount();

    // Deliverable with 0 delivery steps and 1 open TBD task
    let graph = createEmptyGraph();
    graph = unwrap(
      createDeliverable(graph, { id: "d_tbd", title: "Attic Insulation", priority: "P2" }, ctx),
    ).graph;
    graph = unwrap(
      createTask(graph, { id: "t_tbd", title: "Pick R-value", execution_type: null }, ctx),
    ).graph;
    graph = unwrap(addFulfills(graph, "t_tbd", "d_tbd")).graph;

    const inspectEntity = vi.fn();
    renderWithState({ graph, inspectEntity });
    expect(
      screen.getByText(/0 delivery steps · 1 uncategorized\/coordination step/i),
    ).toBeInTheDocument();

    // Desktop Priority popover filtering
    fireEvent.click(screen.getByRole("button", { name: /^priority$/i }));
    fireEvent.click(screen.getByLabelText("P0"));
    expect(screen.getByText(/no deliverables match your current filters/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /clear all/i }));

    // Row click opens EntityInspectionDrawer
    fireEvent.click(screen.getByRole("button", { name: /attic insulation/i }));
    expect(inspectEntity).toHaveBeenCalledWith("d_tbd");
  });

  it("traps Tab focus inside ExploreFilterSheet, supports backdrop close and removable pill removal on mobile", () => {
    restoreViewport = mockViewport("mobile");
    const { graph } = buildDeliverableTestGraph();

    renderWithState({ graph });

    fireEvent.click(screen.getByRole("button", { name: /^filters$/i }));
    const dialog = screen.getByRole("dialog", { name: /filter deliverables/i });

    // Select Priority P1 and Status Blocked and assert focus stays on the toggled checkbox
    const p1Checkbox = within(dialog).getByLabelText("P1");
    p1Checkbox.focus();
    fireEvent.click(p1Checkbox);
    expect(document.activeElement).toBe(p1Checkbox);

    const blockedCheckbox = within(dialog).getByLabelText("Blocked");
    blockedCheckbox.focus();
    fireEvent.click(blockedCheckbox);
    expect(document.activeElement).toBe(blockedCheckbox);

    // Tab and Shift+Tab wrap inside dialog without throwing
    const closeBtn = within(dialog).getByRole("button", { name: /close filters/i });
    const doneBtn = within(dialog).getByRole("button", { name: /^done$/i });
    doneBtn.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    closeBtn.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Click backdrop dismiss button to close
    fireEvent.click(screen.getByRole("button", { name: /dismiss filter sheet/i }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Remove one removable pill
    const removeP1 = screen.getByRole("button", { name: /remove priority: p1/i });
    fireEvent.click(removeP1);
    expect(screen.getByRole("button", { name: /filters \(1\)/i })).toBeInTheDocument();
  });

  it("dismisses desktop filter popovers on outside mousedown and Escape", () => {
    restoreViewport = mockViewport("desktop");
    const { graph } = buildDeliverableTestGraph();

    renderWithState({ graph });

    const priorityTrigger = screen.getByRole("button", { name: /^priority$/i });
    fireEvent.click(priorityTrigger);
    expect(priorityTrigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("P0")).toBeInTheDocument();

    // Escape dismisses open popover
    fireEvent.keyDown(document, { key: "Escape" });
    expect(priorityTrigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("P0")).not.toBeInTheDocument();

    // Outside mousedown dismisses open popover
    fireEvent.click(priorityTrigger);
    expect(priorityTrigger).toHaveAttribute("aria-expanded", "true");
    fireEvent.mouseDown(document.body);
    expect(priorityTrigger).toHaveAttribute("aria-expanded", "false");
  });
});

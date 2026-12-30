import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  addFloorPlan,
  addFulfills,
  addInSpace,
  addTargets,
  type CasaOpsGraph,
  createDeliverable,
  createEmptyGraph,
  createFixture,
  createRegion,
  createSpace,
  createTask,
  deriveGraphState,
  isOk,
  type MutationContext,
} from "../../domain";
import { BlueprintRegionPanel } from "./BlueprintRegionPanel";
import { resolveFixtureAddWorkState } from "./fixtureAddWork";

const NOW = "2026-06-01T10:00:00Z";
const TODAY = "2026-06-01";

function unwrap<T>(
  result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: unknown },
): T {
  if (!isOk(result)) {
    throw new Error(`Unexpected domain error: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

function buildBlueprintTestGraph(): CasaOpsGraph {
  let seq = 1;
  const ctx: MutationContext = { now: NOW, nextId: () => `id_${seq++}` };
  let graph = createEmptyGraph();

  // Spaces: Kitchen (sp_kitchen), Dining (sp_dining), Hallway (sp_hall)
  graph = unwrap(
    createSpace(graph, { title: "Kitchen" }, { ...ctx, nextId: () => "sp_kitchen" }),
  ).graph;
  graph = unwrap(
    createSpace(graph, { title: "Dining" }, { ...ctx, nextId: () => "sp_dining" }),
  ).graph;
  graph = unwrap(
    createSpace(graph, { title: "Hallway" }, { ...ctx, nextId: () => "sp_hall" }),
  ).graph;

  // Floor plan
  graph = unwrap(
    addFloorPlan(
      graph,
      {
        label: "Ground Floor",
        order: 0,
        media: {
          id: "media_ground",
          sha256: "a".repeat(64),
          mime: "image/png",
          width: 1200,
          height: 800,
          byte_size: 4096,
        },
      },
      { ...ctx, nextId: () => "floor_1" },
    ),
  ).graph;

  // Room regions: Kitchen (bound), Unbound Nook
  graph = unwrap(
    createRegion(
      graph,
      {
        floor_id: "floor_1",
        kind: "room",
        label: "Kitchen",
        polygon: [
          [0.05, 0.05],
          [0.45, 0.05],
          [0.45, 0.45],
          [0.05, 0.45],
        ],
        bound_entity_id: "sp_kitchen",
      },
      { ...ctx, nextId: () => "reg_kitchen" },
    ),
  ).graph;

  graph = unwrap(
    createRegion(
      graph,
      {
        floor_id: "floor_1",
        kind: "room",
        label: "Dining",
        polygon: [
          [0.5, 0.05],
          [0.9, 0.05],
          [0.9, 0.45],
          [0.5, 0.45],
        ],
      },
      { ...ctx, nextId: () => "reg_dining_unbound" },
    ),
  ).graph;

  // Fixtures: Fridge (in Kitchen), Mismatched Oven (assigned to Dining, sits in Kitchen), Unroomed Heater (outside all rooms)
  graph = unwrap(
    createFixture(
      graph,
      { title: "Fridge", kind: "appliance", space_id: "sp_kitchen" },
      { ...ctx, nextId: () => "fix_fridge" },
    ),
  ).graph;

  graph = unwrap(
    createFixture(
      graph,
      { title: "Wall Oven", kind: "appliance", space_id: "sp_dining" },
      { ...ctx, nextId: () => "fix_oven" },
    ),
  ).graph;

  graph = unwrap(
    createFixture(
      graph,
      { title: "Patio Heater", kind: "appliance", space_id: "sp_hall" },
      { ...ctx, nextId: () => "fix_heater" },
    ),
  ).graph;

  // Component regions
  graph = unwrap(
    createRegion(
      graph,
      {
        floor_id: "floor_1",
        kind: "component",
        label: "Fridge",
        polygon: [
          [0.1, 0.1],
          [0.2, 0.1],
          [0.2, 0.2],
          [0.1, 0.2],
        ],
        bound_entity_id: "fix_fridge",
      },
      { ...ctx, nextId: () => "reg_fridge" },
    ),
  ).graph;

  graph = unwrap(
    createRegion(
      graph,
      {
        floor_id: "floor_1",
        kind: "component",
        label: "Wall Oven",
        polygon: [
          [0.25, 0.1],
          [0.35, 0.1],
          [0.35, 0.2],
          [0.25, 0.2],
        ],
        bound_entity_id: "fix_oven",
      },
      { ...ctx, nextId: () => "reg_oven" },
    ),
  ).graph;

  graph = unwrap(
    createRegion(
      graph,
      {
        floor_id: "floor_1",
        kind: "component",
        label: "Kitchen Sink",
        polygon: [
          [0.1, 0.25],
          [0.2, 0.25],
          [0.2, 0.35],
          [0.1, 0.35],
        ],
      },
      { ...ctx, nextId: () => "reg_sink_unbound" },
    ),
  ).graph;

  graph = {
    ...graph,
    regions: [
      ...graph.regions,
      {
        id: "reg_hood_suggested",
        floor_id: "floor_1",
        kind: "component",
        label: "Range Hood",
        polygon: [
          [0.25, 0.25],
          [0.35, 0.25],
          [0.35, 0.35],
          [0.25, 0.35],
        ],
        status: "suggested",
        confidence: 0.62,
      },
    ],
  };

  graph = unwrap(
    createRegion(
      graph,
      {
        floor_id: "floor_1",
        kind: "component",
        label: "Patio Heater",
        polygon: [
          [0.8, 0.8],
          [0.9, 0.8],
          [0.9, 0.9],
          [0.8, 0.9],
        ],
        bound_entity_id: "fix_heater",
      },
      { ...ctx, nextId: () => "reg_heater" },
    ),
  ).graph;

  // Deliverables & Tasks
  graph = unwrap(
    createDeliverable(
      graph,
      { title: "Repair Fridge Seal", priority: "P1", status: "in_progress" },
      { now: "2026-06-01T12:00:00Z", nextId: () => "del_fridge_1" },
    ),
  ).graph;
  graph = unwrap(
    createDeliverable(
      graph,
      { title: "Replace Fridge Filter", priority: "P2", status: "planned" },
      { now: "2026-06-01T09:00:00Z", nextId: () => "del_fridge_2" },
    ),
  ).graph;
  graph = unwrap(addTargets(graph, "del_fridge_1", "fix_fridge")).graph;
  graph = unwrap(addTargets(graph, "del_fridge_2", "fix_fridge")).graph;

  // Direct IN_SPACE task in Kitchen + Deferred task in Kitchen
  graph = unwrap(
    createTask(
      graph,
      { title: "Paint kitchen ceiling", priority: "P1", execution_type: "diy" },
      { ...ctx, nextId: () => "task_paint" },
    ),
  ).graph;
  graph = unwrap(addInSpace(graph, "task_paint", "sp_kitchen")).graph;

  graph = unwrap(
    createTask(
      graph,
      { title: "Deep clean pantry", priority: "P3", status: "deferred", execution_type: "diy" },
      { ...ctx, nextId: () => "task_deferred" },
    ),
  ).graph;
  graph = unwrap(addInSpace(graph, "task_deferred", "sp_kitchen")).graph;

  // Fulfilling task for Fridge deliverable (reaches Kitchen via deliverable)
  graph = unwrap(
    createTask(
      graph,
      { title: "Order door gasket", priority: "P1", execution_type: "purchase" },
      { ...ctx, nextId: () => "task_gasket" },
    ),
  ).graph;
  graph = unwrap(addFulfills(graph, "task_gasket", "del_fridge_1")).graph;

  // Unmapped open task
  graph = unwrap(
    createTask(
      graph,
      { title: "Service garage opener", priority: "P0", execution_type: "vendor" },
      { ...ctx, nextId: () => "task_unmapped" },
    ),
  ).graph;

  return graph;
}

function makeDefaultProps(graph: CasaOpsGraph, overrides: Record<string, unknown> = {}) {
  const derived = unwrap(deriveGraphState(graph, TODAY));
  return {
    graph,
    derived,
    floorId: "floor_1",
    selectedRegionId: "reg_kitchen",
    isDesktop: true,
    activeTab: "details" as const,
    onChangeTab: vi.fn(),
    onClose: vi.fn(),
    onInspectEntity: vi.fn(),
    onFocusRegion: vi.fn(),
    onStartLinkOnMap: vi.fn(),
    onOpenAddWork: vi.fn(),
    onOpenNewInSpace: vi.fn(),
    onLinkExistingToRoom: vi.fn(),
    onLinkExistingDeliverableToFixture: vi.fn(),
    onUnlinkFromRoom: vi.fn(),
    onUnlinkFromFixture: vi.fn(),
    onBindRoomToSpace: vi.fn(),
    onCreateFixtureForRegion: vi.fn(),
    onConfirmSuggestedRegion: vi.fn(),
    onMoveFixtureToRoom: vi.fn(),
    ...overrides,
  };
}

describe("resolveFixtureAddWorkState (AC-7)", () => {
  it("returns null for unknown fixture", () => {
    const graph = buildBlueprintTestGraph();
    const derived = unwrap(deriveGraphState(graph, TODAY));
    expect(resolveFixtureAddWorkState(graph, derived, "missing")).toBeNull();
  });

  it("returns existing_multi sorted most-recently-updated first when 2+ open deliverables target fixture", () => {
    const graph = buildBlueprintTestGraph();
    const derived = unwrap(deriveGraphState(graph, TODAY));
    const state = resolveFixtureAddWorkState(graph, derived, "fix_fridge");
    expect(state).not.toBeNull();
    expect(state?.defaultMode).toBe("existing_multi");
    expect(state?.openDeliverables.map((d) => d.id)).toEqual(["del_fridge_1", "del_fridge_2"]);
    expect(state?.defaultDeliverableId).toBe("del_fridge_1");
  });

  it("returns new_deliverable when 0 open deliverables target fixture and existing_single when exactly 1", () => {
    let graph = buildBlueprintTestGraph();
    let derived = unwrap(deriveGraphState(graph, TODAY));
    const zeroState = resolveFixtureAddWorkState(graph, derived, "fix_oven");
    expect(zeroState?.defaultMode).toBe("new_deliverable");
    expect(zeroState?.defaultDeliverableId).toBeNull();
    expect(zeroState?.openDeliverables).toHaveLength(0);

    const ctx: MutationContext = { now: NOW, nextId: () => "del_oven_1" };
    graph = unwrap(
      createDeliverable(graph, { title: "Calibrate Oven", priority: "P2" }, ctx),
    ).graph;
    graph = unwrap(addTargets(graph, "del_oven_1", "fix_oven")).graph;
    derived = unwrap(deriveGraphState(graph, TODAY));

    const singleState = resolveFixtureAddWorkState(graph, derived, "fix_oven");
    expect(singleState?.defaultMode).toBe("existing_single");
    expect(singleState?.defaultDeliverableId).toBe("del_oven_1");
  });
});

describe("BlueprintRegionPanel (AC-6, AC-7, AC-10)", () => {
  it("renders bound room details with stats, deferred count, direct and via-deliverable items, components, and unlink", () => {
    const graph = buildBlueprintTestGraph();
    const props = makeDefaultProps(graph, { selectedRegionId: "reg_kitchen" });
    render(<BlueprintRegionPanel {...props} />);

    expect(screen.getByRole("heading", { name: "Kitchen" })).toBeInTheDocument();
    expect(screen.getByText(/Open · .*Actionable/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Actionable \(/i })).toBeInTheDocument();
    expect(screen.getByText(/1 deferred/)).toBeInTheDocument();

    // Room details opens full Space inspection drawer
    fireEvent.click(screen.getByRole("button", { name: /Room details/i }));
    expect(props.onInspectEntity).toHaveBeenCalledWith("sp_kitchen");

    // Direct item and unlink action
    expect(screen.getByText("Paint kitchen ceiling")).toBeInTheDocument();
    const unlinkButtons = screen.getAllByRole("button", { name: /Unlink from this room/i });
    const firstUnlinkRoom = unlinkButtons[0];
    if (firstUnlinkRoom === undefined) throw new Error("Expected unlink button");
    fireEvent.click(firstUnlinkRoom);
    expect(props.onUnlinkFromRoom).toHaveBeenCalledWith("task_paint", "sp_kitchen");

    // Via deliverables item
    expect(screen.getByText("Order door gasket")).toBeInTheDocument();

    // Components list focuses component
    fireEvent.click(screen.getByRole("button", { name: /Fridge/i }));
    expect(props.onFocusRegion).toHaveBeenCalledWith("reg_fridge");

    // Room actions
    fireEvent.click(screen.getByRole("button", { name: "Link existing" }));
    expect(props.onLinkExistingToRoom).toHaveBeenCalledWith("sp_kitchen");
    fireEvent.click(screen.getByRole("button", { name: "New" }));
    expect(props.onOpenNewInSpace).toHaveBeenCalledWith("sp_kitchen");
  });

  it("allows binding an unbound room to an existing Space or creating a new Space", () => {
    const graph = buildBlueprintTestGraph();
    const props = makeDefaultProps(graph, { selectedRegionId: "reg_dining_unbound" });
    render(<BlueprintRegionPanel {...props} />);

    fireEvent.click(screen.getByRole("button", { name: /Bind to Space/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Dining$/i }));
    expect(props.onBindRoomToSpace).toHaveBeenCalledWith("reg_dining_unbound", {
      mode: "bind_existing",
      space_id: "sp_dining",
    });
  });

  it("renders confirmed component with Work on this, Add work, Link existing deliverable, and Unlink", () => {
    const graph = buildBlueprintTestGraph();
    const props = makeDefaultProps(graph, { selectedRegionId: "reg_fridge" });
    render(<BlueprintRegionPanel {...props} />);

    expect(screen.getByRole("heading", { name: "Fridge" })).toBeInTheDocument();
    expect(screen.getByText("Repair Fridge Seal")).toBeInTheDocument();
    expect(screen.getByText("Order door gasket")).toBeInTheDocument();

    const unlinkBtns = screen.getAllByRole("button", { name: /Unlink from this fixture/i });
    const firstUnlinkFixture = unlinkBtns[0];
    if (firstUnlinkFixture === undefined) throw new Error("Expected unlink button");
    fireEvent.click(firstUnlinkFixture);
    expect(props.onUnlinkFromFixture).toHaveBeenCalledWith("del_fridge_1", "fix_fridge");

    fireEvent.click(screen.getByRole("button", { name: /\+ Add work/i }));
    expect(props.onOpenAddWork).toHaveBeenCalledWith("fix_fridge");

    fireEvent.click(screen.getByRole("button", { name: /Link existing deliverable/i }));
    expect(props.onLinkExistingDeliverableToFixture).toHaveBeenCalledWith("fix_fridge");
  });

  it("shows Move to <Room> action when FIXTURE_ROOM_MISMATCH applies", () => {
    const graph = buildBlueprintTestGraph();
    const props = makeDefaultProps(graph, { selectedRegionId: "reg_oven" });
    render(<BlueprintRegionPanel {...props} />);

    const moveBtn = screen.getByRole("button", { name: /Move to Kitchen/i });
    fireEvent.click(moveBtn);
    expect(props.onMoveFixtureToRoom).toHaveBeenCalledWith("fix_oven", "sp_kitchen");
  });

  it("shows Create fixture (without asking FixtureKind) for unbound components and Confirm inline for suggested components", () => {
    const graph = buildBlueprintTestGraph();
    const unboundProps = makeDefaultProps(graph, { selectedRegionId: "reg_sink_unbound" });
    const { rerender } = render(<BlueprintRegionPanel {...unboundProps} />);

    expect(screen.queryByLabelText(/fixture kind/i)).not.toBeInTheDocument();
    expect(screen.getByDisplayValue("Kitchen Sink")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Create fixture/i }));
    expect(unboundProps.onCreateFixtureForRegion).toHaveBeenCalledWith(
      "reg_sink_unbound",
      "Kitchen Sink",
      "sp_kitchen",
    );

    const suggestedProps = makeDefaultProps(graph, { selectedRegionId: "reg_hood_suggested" });
    rerender(<BlueprintRegionPanel {...suggestedProps} />);

    expect(screen.getByText(/Confirm to add work/i)).toBeInTheDocument();
    expect(screen.queryByText(/0\.62|62%/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Confirm$/i }));
    expect(suggestedProps.onConfirmSuggestedRegion).toHaveBeenCalledWith(
      "reg_hood_suggested",
      "sp_kitchen",
    );
  });

  it("renders Not on the map yet tab with unmapped open items and separate No room fixtures group (AC-10)", () => {
    const graph = buildBlueprintTestGraph();
    const props = makeDefaultProps(graph, { activeTab: "unmapped" });
    render(<BlueprintRegionPanel {...props} />);

    expect(screen.getByText("Service garage opener")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Link on map/i }));
    expect(props.onStartLinkOnMap).toHaveBeenCalledWith("task_unmapped");

    expect(screen.getByText("No room")).toBeInTheDocument();
    expect(screen.getByText("Patio Heater")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Move to room/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Kitchen$/i }));
    expect(props.onMoveFixtureToRoom).toHaveBeenCalledWith("fix_heater", "sp_kitchen");
  });

  it("supports mobile bottom sheet expand/collapse, Create Space room binding, and needs_space picker for unbound components", () => {
    let graph = buildBlueprintTestGraph();
    graph = {
      ...graph,
      regions: [
        ...graph.regions,
        {
          id: "reg_orphan_comp",
          floor_id: "floor_1",
          kind: "component",
          label: "Garden Spigot",
          polygon: [
            [0.85, 0.55],
            [0.95, 0.55],
            [0.95, 0.65],
            [0.85, 0.65],
          ],
          status: "confirmed",
        },
      ],
    };

    const props = makeDefaultProps(graph, {
      isDesktop: false,
      selectedRegionId: "reg_dining_unbound",
    });
    const { rerender } = render(<BlueprintRegionPanel {...props} />);

    // Mobile sheet expand / collapse button
    const expandBtn = screen.getByRole("button", { name: /Expand sheet/i });
    fireEvent.click(expandBtn);
    expect(screen.getByRole("button", { name: /Collapse sheet/i })).toBeInTheDocument();

    // Create Space from Bind to Space chooser
    fireEvent.click(screen.getByRole("button", { name: /Bind to Space/i }));
    fireEvent.click(screen.getByRole("button", { name: /Create Space/i }));
    expect(props.onBindRoomToSpace).toHaveBeenCalledWith("reg_dining_unbound", {
      mode: "create_space",
      title: "Dining",
    });

    // Unbound component outside rooms opens Space picker before creating fixture
    const orphanProps = makeDefaultProps(graph, {
      isDesktop: true,
      selectedRegionId: "reg_orphan_comp",
    });
    rerender(<BlueprintRegionPanel {...orphanProps} />);
    fireEvent.click(screen.getByRole("button", { name: /Create fixture/i }));
    expect(orphanProps.onCreateFixtureForRegion).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Hallway$/i }));
    expect(orphanProps.onCreateFixtureForRegion).toHaveBeenCalledWith(
      "reg_orphan_comp",
      "Garden Spigot",
      "sp_hall",
    );
  });

  it("dismisses an open Space picker modal on Escape before dismissing the panel", () => {
    const graph = buildBlueprintTestGraph();
    const props = makeDefaultProps(graph, { selectedRegionId: "reg_dining_unbound" });
    render(<BlueprintRegionPanel {...props} />);

    // Open Bind to Space picker modal
    fireEvent.click(screen.getByRole("button", { name: /Bind to Space/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // First Escape closes picker modal without closing panel
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(props.onClose).not.toHaveBeenCalled();

    // Second Escape dismisses the panel
    fireEvent.keyDown(window, { key: "Escape" });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("yields Escape to open side drawers (role='dialog' aria-modal='false') without clearing map focus", () => {
    const graph = buildBlueprintTestGraph();
    const props = makeDefaultProps(graph, { selectedRegionId: "reg_kitchen" });
    render(
      <>
        <BlueprintRegionPanel {...props} />
        <div role="dialog" aria-modal="false" aria-label="Inspection drawer">
          Drawer open
        </div>
      </>,
    );

    fireEvent.keyDown(window, { key: "Escape" });
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("renders calm maintenance badge on component regions with overdue vs due recurring maintenance (AC-5)", () => {
    const ctx: MutationContext = { now: NOW, nextId: () => "rec_id" };
    let graph = buildBlueprintTestGraph();

    // Initially Fridge has no recurring tasks -> no maintenance badge
    const initialProps = makeDefaultProps(graph, { selectedRegionId: "reg_fridge" });
    const { rerender } = render(<BlueprintRegionPanel {...initialProps} />);
    expect(screen.queryByText(/maintenance (due|overdue)/i)).not.toBeInTheDocument();

    // Add a due-today recurring task targeting Fridge -> "1 maintenance due" (due tone)
    graph = unwrap(
      createTask(
        graph,
        {
          id: "task_fridge_due",
          title: "Wipe fridge door gaskets",
          scheduled_date: TODAY,
          recurrence: { mode: "after_completion", interval: 1, unit: "month" },
        },
        ctx,
      ),
    ).graph;
    graph = unwrap(addTargets(graph, "task_fridge_due", "fix_fridge")).graph;

    rerender(
      <BlueprintRegionPanel {...makeDefaultProps(graph, { selectedRegionId: "reg_fridge" })} />,
    );
    const dueBadge = screen.getByText("1 maintenance due");
    expect(dueBadge.closest("[data-maintenance-tone]")).toHaveAttribute(
      "data-maintenance-tone",
      "due",
    );

    // Add an overdue recurring task targeting Fridge -> "1 maintenance overdue" (overdue tone)
    graph = unwrap(
      createTask(
        graph,
        {
          id: "task_fridge_overdue",
          title: "Replace fridge water filter",
          scheduled_date: "2026-05-25",
          recurrence: { mode: "after_completion", interval: 6, unit: "month" },
        },
        ctx,
      ),
    ).graph;
    graph = unwrap(addTargets(graph, "task_fridge_overdue", "fix_fridge")).graph;

    const onCompleteRecurring = vi.fn();
    const overdueProps = makeDefaultProps(graph, {
      selectedRegionId: "reg_fridge",
      onCompleteRecurring,
    });
    rerender(<BlueprintRegionPanel {...overdueProps} />);
    const overdueBadge = screen.getByText("1 maintenance overdue");
    expect(overdueBadge.closest("[data-maintenance-tone]")).toHaveAttribute(
      "data-maintenance-tone",
      "overdue",
    );

    const routineTitleBtn = screen.getByRole("button", { name: "Replace fridge water filter" });
    fireEvent.click(routineTitleBtn);
    expect(overdueProps.onInspectEntity).toHaveBeenCalledWith("task_fridge_overdue");

    fireEvent.click(screen.getByRole("button", { name: "Mark Replace fridge water filter done" }));
    expect(onCompleteRecurring).toHaveBeenCalledWith("task_fridge_overdue");
  });
});

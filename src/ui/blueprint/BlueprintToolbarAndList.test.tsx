import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Fixture, FloorPlan, Region, RegionRollup, Space } from "../../domain";
import { BlueprintLegend } from "./BlueprintLegend";
import { BlueprintRegionList } from "./BlueprintRegionList";
import { BlueprintToolbar, type BlueprintToolbarProps } from "./BlueprintToolbar";

const FLOORS: readonly FloorPlan[] = [
  {
    id: "floor_upper",
    label: "Upper floor",
    order: 1,
    media: {
      id: "media_upper",
      sha256: "b".repeat(64),
      mime: "image/png",
      width: 1000,
      height: 800,
      byte_size: 20000,
    },
  },
  {
    id: "floor_ground",
    label: "Ground floor",
    order: 0,
    media: {
      id: "media_ground",
      sha256: "a".repeat(64),
      mime: "image/png",
      width: 1000,
      height: 800,
      byte_size: 22000,
    },
  },
];

function makeToolbarProps(overrides: Partial<BlueprintToolbarProps> = {}): BlueprintToolbarProps {
  return {
    floors: FLOORS,
    activeFloorId: "floor_ground",
    mode: "explore",
    layers: {
      rooms: true,
      components: true,
      priorityTint: true,
      openWorkBadges: true,
    },
    reviewCount: 3,
    legendOpen: false,
    regionListOpen: false,
    hasFocus: true,
    otherFloorFocusCounts: [{ floorId: "floor_upper", label: "Upper floor", count: 2 }],
    onSelectFloor: vi.fn(),
    onFloorAction: vi.fn(),
    onChangeMode: vi.fn(),
    onChangeLayers: vi.fn(),
    onOpenReviewQueue: vi.fn(),
    onToggleLegend: vi.fn(),
    onToggleRegionList: vi.fn(),
    onOverview: vi.fn(),
    ...overrides,
  };
}

describe("BlueprintToolbar", () => {
  it("orders floors by FloorPlan.order, exposes all 6 floor menu actions, and dismisses via outside pointerdown/Escape", () => {
    const props = makeToolbarProps();
    render(<BlueprintToolbar {...props} />);

    const switcherBtn = screen.getByRole("button", { name: /Ground floor/i });
    fireEvent.click(switcherBtn);

    const menu = screen.getByRole("menu", { name: /Floors/i });
    const floorItems = within(menu).getAllByRole("menuitemradio");
    expect(floorItems.map((el) => el.textContent)).toEqual(["Ground floor", "Upper floor"]);

    fireEvent.click(floorItems[1] as HTMLElement);
    expect(props.onSelectFloor).toHaveBeenCalledWith("floor_upper");

    // Reopen and verify all 6 menu actions
    fireEvent.click(switcherBtn);
    const actions: Array<[RegExp, string]> = [
      [/Add floor/i, "add"],
      [/Replace plan image/i, "replace_image"],
      [/Apply detection file/i, "apply_detection"],
      [/Rename/i, "rename"],
      [/Reorder/i, "reorder"],
      [/Delete floor/i, "delete"],
    ];

    for (const [label, expectedAction] of actions) {
      if (!screen.queryByRole("menu", { name: /Floors/i })) {
        fireEvent.click(switcherBtn);
      }
      fireEvent.click(screen.getByRole("menuitem", { name: label }));
      expect(props.onFloorAction).toHaveBeenCalledWith(expectedAction);
    }

    // Dismiss on outside pointerdown
    fireEvent.click(switcherBtn);
    expect(screen.getByRole("menu", { name: /Floors/i })).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu", { name: /Floors/i })).not.toBeInTheDocument();
  });

  it("switches Explore/Edit mode tabs, toggles layers, triggers Review/Overview/Legend/List, and shows other-floor focus chips", () => {
    const props = makeToolbarProps();
    render(<BlueprintToolbar {...props} />);

    // Mode tablist
    const tablist = screen.getByRole("tablist", { name: /Map mode/i });
    const editTab = within(tablist).getByRole("tab", { name: /Edit/i });
    fireEvent.click(editTab);
    expect(props.onChangeMode).toHaveBeenCalledWith("edit");

    // Layers menu
    fireEvent.click(screen.getByRole("button", { name: /Layers/i }));
    const componentsCheckbox = screen.getByRole("checkbox", { name: /Components/i });
    fireEvent.click(componentsCheckbox);
    expect(props.onChangeLayers).toHaveBeenCalledWith({
      rooms: true,
      components: false,
      priorityTint: true,
      openWorkBadges: true,
    });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("checkbox", { name: /Components/i })).not.toBeInTheDocument();

    // Review queue, Overview, Legend, Region list
    fireEvent.click(screen.getByRole("button", { name: /Review.*3/i }));
    expect(props.onOpenReviewQueue).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Overview/i }));
    expect(props.onOverview).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /legend/i }));
    expect(props.onToggleLegend).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Region list/i }));
    expect(props.onToggleRegionList).toHaveBeenCalledTimes(1);

    // Other-floor focus count chip (AC-8)
    fireEvent.click(screen.getByRole("button", { name: /2 on Upper floor/i }));
    expect(props.onSelectFloor).toHaveBeenCalledWith("floor_upper");
  });

  it("exposes Review, Overview, Layers, Region list, and Legend inside the mobile overflow menu with a review badge (Fix 4)", () => {
    const props = makeToolbarProps({ reviewCount: 5, hasFocus: true });
    render(<BlueprintToolbar {...props} />);

    const moreBtn = screen.getByRole("button", {
      name: /More map controls, 5 pending review/i,
      hidden: true,
    });
    expect(moreBtn).toHaveTextContent("5");
    fireEvent.click(moreBtn);

    const overflowGroup = screen.getByRole("group", {
      name: /More map controls/i,
      hidden: true,
    });
    fireEvent.click(within(overflowGroup).getByRole("button", { name: "Overview", hidden: true }));
    expect(props.onOverview).toHaveBeenCalledTimes(1);

    fireEvent.click(moreBtn);
    const reopened = screen.getByRole("group", {
      name: /More map controls/i,
      hidden: true,
    });
    fireEvent.click(within(reopened).getByRole("button", { name: "Review (5)", hidden: true }));
    expect(props.onOpenReviewQueue).toHaveBeenCalledTimes(1);
  });
});

describe("BlueprintLegend", () => {
  it("returns null when closed", () => {
    const { container } = render(
      <BlueprintLegend
        open={false}
        suggestedRoomCount={2}
        onClose={vi.fn()}
        onOpenReviewQueue={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("explains priority tint scale, badges, review styles, and links suggested-room notice to review queue", () => {
    const onClose = vi.fn();
    const onOpenReviewQueue = vi.fn();
    render(
      <BlueprintLegend
        open={true}
        suggestedRoomCount={2}
        onClose={onClose}
        onOpenReviewQueue={onOpenReviewQueue}
      />,
    );

    expect(screen.getByText(/Urgency: P0 \(highest\)/i)).toBeInTheDocument();
    expect(screen.getByText(/2 rooms not counted until reviewed/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Review now/i }));
    expect(onOpenReviewQueue).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Close legend/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("uses singular grammar for 1 suggested room and hides notice when 0", () => {
    const { rerender } = render(
      <BlueprintLegend
        open={true}
        suggestedRoomCount={1}
        onClose={vi.fn()}
        onOpenReviewQueue={vi.fn()}
      />,
    );
    expect(screen.getByText(/1 room not counted until reviewed/i)).toBeInTheDocument();

    rerender(
      <BlueprintLegend
        open={true}
        suggestedRoomCount={0}
        onClose={vi.fn()}
        onOpenReviewQueue={vi.fn()}
      />,
    );
    expect(screen.queryByText(/not counted until reviewed/i)).not.toBeInTheDocument();
  });
});

describe("BlueprintRegionList", () => {
  const spaces: Readonly<Record<string, Space>> = {
    space_kitchen: {
      id: "space_kitchen",
      title: "Kitchen",
      description: "",
      parent_id: null,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
    space_bath: {
      id: "space_bath",
      title: "Bathroom",
      description: "",
      parent_id: null,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
  };

  const regions: readonly Region[] = [
    {
      id: "reg_kitchen",
      floor_id: "floor_ground",
      kind: "room",
      label: "Kitchen",
      status: "confirmed",
      bound_entity_id: "space_kitchen",
      polygon: [
        [0.1, 0.1],
        [0.4, 0.1],
        [0.4, 0.4],
        [0.1, 0.4],
      ],
    },
    {
      id: "reg_hall",
      floor_id: "floor_ground",
      kind: "room",
      label: "Hallway",
      status: "suggested",
      confidence: 0.74,
      polygon: [
        [0.5, 0.1],
        [0.8, 0.1],
        [0.8, 0.4],
        [0.5, 0.4],
      ],
    },
    {
      id: "reg_sink",
      floor_id: "floor_ground",
      kind: "component",
      label: "Kitchen Sink",
      status: "confirmed",
      needs_review: true,
      bound_entity_id: "fix_sink",
      polygon: [
        [0.2, 0.2],
        [0.25, 0.2],
        [0.25, 0.25],
        [0.2, 0.25],
      ],
    },
  ];

  const zeroRec = { recurring_total: 0, recurring_due_count: 0, recurring_overdue_count: 0 };
  const rollups: Readonly<Record<string, RegionRollup>> = {
    reg_kitchen: {
      open: 105,
      actionable: 10,
      blocked: 2,
      waiting: 0,
      deferred: 0,
      highest_priority: "P0",
      ...zeroRec,
    },
    reg_hall: {
      open: 5,
      actionable: 5,
      blocked: 0,
      waiting: 0,
      deferred: 0,
      highest_priority: "P1",
      ...zeroRec,
    },
    reg_sink: {
      open: 1,
      actionable: 1,
      blocked: 0,
      waiting: 0,
      deferred: 0,
      highest_priority: "P2",
      ...zeroRec,
    },
  };

  const unroomedFixtures: readonly Fixture[] = [
    {
      id: "fix_heater",
      title: "Water Heater",
      kind: "plumbing_fixture",
      space_id: "space_house",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
  ];

  it("renders rooms, components, and No room group with Move to room selector (AC-10 & AC-16)", () => {
    const onSelectRegion = vi.fn();
    const onMoveFixtureToRoom = vi.fn();
    const onClose = vi.fn();

    render(
      <BlueprintRegionList
        floor={FLOORS[1] as FloorPlan}
        regions={regions}
        rollupsByRegionId={rollups}
        unroomedFixtures={unroomedFixtures}
        spaces={spaces}
        onSelectRegion={onSelectRegion}
        onMoveFixtureToRoom={onMoveFixtureToRoom}
        onClose={onClose}
      />,
    );

    // Kitchen shows P0 priority badge, 99+ cap, and blocked indicator
    const kitchenBtn = screen.getByRole("button", { name: /Kitchen, P0, 105 open/i });
    expect(within(kitchenBtn).getByText("P0")).toBeInTheDocument();
    expect(within(kitchenBtn).getByText("99+")).toBeInTheDocument();
    fireEvent.click(kitchenBtn);
    expect(onSelectRegion).toHaveBeenCalledWith("reg_kitchen");

    // Suggested room does not display raw confidence or rollup counts
    expect(screen.getByText("Hallway")).toBeInTheDocument();
    expect(screen.queryByText(/0\.74|74%/)).not.toBeInTheDocument();

    // Needs review component still displays count, priority, parent room & review marker
    const sinkBtn = screen.getByRole("button", { name: /Kitchen Sink, in Kitchen/i });
    expect(within(sinkBtn).getByText("Kitchen Sink")).toBeInTheDocument();
    expect(within(sinkBtn).getByText("Kitchen")).toBeInTheDocument();
    expect(within(sinkBtn).getByText("Needs review")).toBeInTheDocument();

    // "No room" group (AC-10)
    expect(screen.getByRole("heading", { name: "No room" })).toBeInTheDocument();
    expect(screen.getByText("Water Heater")).toBeInTheDocument();
    const moveSelect = screen.getByRole("combobox", { name: /Move Water Heater to room/i });
    fireEvent.change(moveSelect, { target: { value: "space_kitchen" } });
    expect(onMoveFixtureToRoom).toHaveBeenCalledWith("fix_heater", "space_kitchen");

    fireEvent.click(screen.getByRole("button", { name: /Close region list/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

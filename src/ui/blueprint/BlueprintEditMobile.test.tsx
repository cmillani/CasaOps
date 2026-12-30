import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  addFloorPlan,
  type CasaOpsGraph,
  createEmptyGraph,
  createRegion,
  createSpace,
  isOk,
  type MutationContext,
} from "../../domain";
import { BlueprintEditOverlay } from "./BlueprintEditOverlay";

const NOW = "2026-06-01T10:00:00Z";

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

function buildGraph(): CasaOpsGraph {
  const ctx: MutationContext = { now: NOW };
  let graph = createEmptyGraph();
  graph = unwrap(
    createSpace(graph, { title: "Ground Floor" }, { ...ctx, nextId: () => "sp_ground" }),
  ).graph;
  graph = unwrap(
    createSpace(
      graph,
      { title: "Kitchen", parent_id: "sp_ground" },
      { ...ctx, nextId: () => "sp_kitchen" },
    ),
  ).graph;
  graph = unwrap(
    createSpace(
      graph,
      { title: "Dining", parent_id: "sp_ground" },
      { ...ctx, nextId: () => "sp_dining" },
    ),
  ).graph;
  graph = unwrap(
    addFloorPlan(
      graph,
      {
        label: "Ground Floor",
        order: 0,
        space_id: "sp_ground",
        media: {
          id: "media_ground",
          sha256: "d".repeat(64),
          mime: "image/png",
          width: 1000,
          height: 1000,
          byte_size: 2048,
        },
      },
      { ...ctx, nextId: () => "floor_1" },
    ),
  ).graph;
  graph = unwrap(
    createRegion(
      graph,
      {
        floor_id: "floor_1",
        kind: "room",
        label: "Kitchen",
        polygon: [
          [0.1, 0.1],
          [0.4, 0.1],
          [0.4, 0.4],
          [0.1, 0.4],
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
          [0.45, 0.1],
          [0.8, 0.1],
          [0.8, 0.4],
          [0.45, 0.4],
        ],
        bound_entity_id: "sp_dining",
      },
      { ...ctx, nextId: () => "reg_dining" },
    ),
  ).graph;
  return graph;
}

describe("BlueprintEditOverlay mobile ergonomics (#146, #100)", () => {
  it("uses relative touch drag, shows precision loupe & smart guides on snap, and respects Snap toggle", () => {
    const graph = buildGraph();
    const floor = graph.floor_plans[0];
    if (floor === undefined) throw new Error("Missing floor");
    const onCommitGeometry = vi.fn();

    render(
      <BlueprintEditOverlay
        graph={graph}
        floor={floor}
        regions={graph.regions}
        selectedRegionId="reg_kitchen"
        planWidth={1000}
        planHeight={1000}
        imageUrl="blob:plan-img"
        screenToNormalized={(x, y) => [x / 1000, y / 1000]}
        onCommitGeometry={onCommitGeometry}
        onCreateDrawnRoom={vi.fn()}
        onCreateDrawnComponent={vi.fn()}
        onUpdateRegionMeta={vi.fn()}
        onDeleteRegion={vi.fn()}
        onSelectRegion={vi.fn()}
      />,
    );

    const handle1 = screen.getByTestId("vertex-handle-1"); // at (400, 100)
    // Touch slightly offset inside the 44px hit target (410, 106) -> relative drag by (+47, +3) moves vertex to (447, 103)
    // Neighbor Dining left wall is x=450 (within 9px) and Kitchen top-left is y=100 (within 9px) -> snaps to (450, 100)!
    fireEvent.pointerDown(handle1, {
      pointerId: 11,
      pointerType: "touch",
      clientX: 410,
      clientY: 106,
    });
    fireEvent.pointerMove(window, {
      pointerId: 11,
      pointerType: "touch",
      clientX: 457,
      clientY: 109,
    });

    expect(screen.getByTestId("blueprint-edit-loupe")).toBeInTheDocument();
    expect(screen.getAllByTestId("blueprint-snap-guide").length).toBeGreaterThanOrEqual(2);

    fireEvent.pointerUp(window, {
      pointerId: 11,
      pointerType: "touch",
      clientX: 457,
      clientY: 109,
    });

    expect(screen.queryByTestId("blueprint-edit-loupe")).not.toBeInTheDocument();
    expect(onCommitGeometry).toHaveBeenCalledTimes(1);
    const committed = onCommitGeometry.mock.calls[0]?.[1] as readonly [number, number][];
    expect(committed[1]?.[0]).toBeCloseTo(0.45, 5);
    expect(committed[1]?.[1]).toBeCloseTo(0.1, 5);

    // Turning Snap off disables snapping on subsequent drag
    fireEvent.click(screen.getByRole("button", { name: /Snap: On/i }));
    expect(screen.getByRole("button", { name: /Snap: Off/i })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    fireEvent.pointerDown(handle1, {
      pointerId: 12,
      pointerType: "mouse",
      clientX: 400,
      clientY: 100,
    });
    fireEvent.pointerMove(window, {
      pointerId: 12,
      pointerType: "mouse",
      clientX: 447,
      clientY: 104,
    });
    expect(screen.queryByTestId("blueprint-snap-guide")).not.toBeInTheDocument();
    fireEvent.pointerUp(window, {
      pointerId: 12,
      pointerType: "mouse",
      clientX: 447,
      clientY: 104,
    });

    const unsnapped = onCommitGeometry.mock.calls[1]?.[1] as readonly [number, number][];
    expect(unsnapped[1]?.[0]).toBeCloseTo(0.447, 5);
    expect(unsnapped[1]?.[1]).toBeCloseTo(0.104, 5);
  });

  it("drags an edge parallel with neighbor snap, inserts vertex on midpoint tap, and nudges/removes a selected vertex", () => {
    const graph = buildGraph();
    const floor = graph.floor_plans[0];
    if (floor === undefined) throw new Error("Missing floor");
    const onCommitGeometry = vi.fn();

    render(
      <BlueprintEditOverlay
        graph={graph}
        floor={floor}
        regions={graph.regions}
        selectedRegionId="reg_kitchen"
        planWidth={1000}
        planHeight={1000}
        screenToNormalized={(x, y) => [x / 1000, y / 1000]}
        onCommitGeometry={onCommitGeometry}
        onCreateDrawnRoom={vi.fn()}
        onCreateDrawnComponent={vi.fn()}
        onUpdateRegionMeta={vi.fn()}
        onDeleteRegion={vi.fn()}
        onSelectRegion={vi.fn()}
      />,
    );

    // 1. Drag right wall (edge 1: x=0.4) by +46px -> snaps to Dining left wall (x=0.45)
    const edge1 = screen.getByTestId("edge-handle-1");
    fireEvent.pointerDown(edge1, {
      pointerId: 2,
      pointerType: "mouse",
      clientX: 400,
      clientY: 250,
    });
    fireEvent.pointerMove(window, {
      pointerId: 2,
      pointerType: "mouse",
      clientX: 446,
      clientY: 290,
    });
    fireEvent.pointerUp(window, { pointerId: 2, pointerType: "mouse", clientX: 446, clientY: 290 });

    expect(onCommitGeometry).toHaveBeenCalledTimes(1);
    const draggedPoly = onCommitGeometry.mock.calls[0]?.[1] as readonly [number, number][];
    expect(draggedPoly[1]?.[0]).toBeCloseTo(0.45, 5);
    expect(draggedPoly[2]?.[0]).toBeCloseTo(0.45, 5);
    expect(draggedPoly[1]?.[1]).toBeCloseTo(0.1, 5);

    // 2. Tap edge 0 midpoint without dragging -> inserts 5th vertex at [0.25, 0.1]
    const edge0 = screen.getByTestId("edge-handle-0");
    fireEvent.pointerDown(edge0, {
      pointerId: 3,
      pointerType: "touch",
      clientX: 250,
      clientY: 100,
    });
    fireEvent.pointerUp(edge0, { pointerId: 3, pointerType: "touch", clientX: 250, clientY: 100 });
    expect(onCommitGeometry).toHaveBeenCalledTimes(2);
    const insertedPoly = onCommitGeometry.mock.calls[1]?.[1] as readonly [number, number][];
    expect(insertedPoly).toHaveLength(5);
    expect(insertedPoly[1]).toEqual([0.25, 0.1]);

    // 3. Tap corner 0 without dragging -> opens precision vertex bar, nudge right commits, remove point commits
    const corner0 = screen.getByTestId("vertex-handle-0");
    fireEvent.pointerDown(corner0, {
      pointerId: 4,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerUp(window, { pointerId: 4, pointerType: "touch", clientX: 100, clientY: 100 });

    const vertexBar = screen.getByTestId("blueprint-vertex-bar");
    expect(vertexBar).toHaveTextContent("Corner 1 of 4");

    fireEvent.click(screen.getByRole("button", { name: "Nudge corner right" }));
    expect(onCommitGeometry).toHaveBeenCalledTimes(3);
    const nudgedPoly = onCommitGeometry.mock.calls[2]?.[1] as readonly [number, number][];
    expect(nudgedPoly[0]?.[0]).toBeCloseTo(0.102, 5);

    fireEvent.click(screen.getByRole("button", { name: "Remove point" }));
    expect(onCommitGeometry).toHaveBeenCalledTimes(4);
    const reducedPoly = onCommitGeometry.mock.calls[3]?.[1] as readonly [number, number][];
    expect(reducedPoly).toHaveLength(3);
  });

  it("draws a 4-vertex rectangle via drag AND via two opposite-corner taps (#100)", () => {
    const graph = buildGraph();
    const floor = graph.floor_plans[0];
    if (floor === undefined) throw new Error("Missing floor");
    const onCreateDrawnRoom = vi.fn();

    render(
      <BlueprintEditOverlay
        graph={graph}
        floor={floor}
        regions={graph.regions}
        selectedRegionId={null}
        planWidth={1000}
        planHeight={1000}
        screenToNormalized={(x, y) => [x / 1000, y / 1000]}
        onCommitGeometry={vi.fn()}
        onCreateDrawnRoom={onCreateDrawnRoom}
        onCreateDrawnComponent={vi.fn()}
        onUpdateRegionMeta={vi.fn()}
        onDeleteRegion={vi.fn()}
        onSelectRegion={vi.fn()}
      />,
    );

    // Switch to Rectangle shape and start Draw room
    fireEvent.click(screen.getByRole("button", { name: "Rectangle" }));
    fireEvent.click(screen.getByRole("button", { name: /Draw room/i }));
    const svg = screen.getByTestId("blueprint-edit-svg");

    // Drag diagonally from (150, 500) to (420, 750) -> finishes immediately with 4-point rectangle
    fireEvent.pointerDown(svg, { pointerId: 20, pointerType: "touch", clientX: 150, clientY: 500 });
    fireEvent.pointerMove(svg, { pointerId: 20, pointerType: "touch", clientX: 420, clientY: 750 });
    expect(screen.getByTestId("blueprint-rect-preview")).toBeInTheDocument();
    expect(screen.getByTestId("blueprint-edit-loupe")).toBeInTheDocument();
    fireEvent.pointerUp(svg, { pointerId: 20, pointerType: "touch", clientX: 420, clientY: 750 });

    // Room chooser dialog opens
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Room label/i), { target: { value: "Study" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Space/i }));

    expect(onCreateDrawnRoom).toHaveBeenCalledTimes(1);
    expect(onCreateDrawnRoom.mock.calls[0]?.[0]).toEqual([
      [0.15, 0.5],
      [0.42, 0.5],
      [0.42, 0.75],
      [0.15, 0.75],
    ]);

    // Second rectangle via two opposite taps
    fireEvent.click(screen.getByRole("button", { name: /Draw room/i }));
    fireEvent.pointerDown(svg, { pointerId: 21, button: 0, clientX: 600, clientY: 600 });
    fireEvent.pointerUp(svg, { pointerId: 21, button: 0, clientX: 600, clientY: 600 });
    fireEvent.pointerDown(svg, { pointerId: 21, button: 0, clientX: 850, clientY: 850 });
    fireEvent.pointerUp(svg, { pointerId: 21, button: 0, clientX: 850, clientY: 850 });

    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("notifies onLoupeActiveChange during touch drag (resetting on unmount) and explains 3-corner minimum on Remove point", () => {
    const graph = buildGraph();
    const floor = graph.floor_plans[0];
    if (floor === undefined) throw new Error("Missing floor");
    const onLoupeActiveChange = vi.fn();

    // Give Kitchen a 3-point triangle to test disabled Remove point explanation
    const triRegions = graph.regions.map((r) =>
      r.id === "reg_kitchen"
        ? {
            ...r,
            polygon: [[0.1, 0.1] as const, [0.4, 0.1] as const, [0.4, 0.4] as const],
          }
        : r,
    );

    const { unmount } = render(
      <BlueprintEditOverlay
        graph={graph}
        floor={floor}
        regions={triRegions}
        selectedRegionId="reg_kitchen"
        planWidth={1000}
        planHeight={1000}
        onLoupeActiveChange={onLoupeActiveChange}
        screenToNormalized={(x, y) => [x / 1000, y / 1000]}
        onCommitGeometry={vi.fn()}
        onCreateDrawnRoom={vi.fn()}
        onCreateDrawnComponent={vi.fn()}
        onUpdateRegionMeta={vi.fn()}
        onDeleteRegion={vi.fn()}
        onSelectRegion={vi.fn()}
      />,
    );

    const handle0 = screen.getByTestId("vertex-handle-0");
    // Tap corner 0 -> disabled Remove point explains minimum 3 corners inline
    fireEvent.pointerDown(handle0, {
      pointerId: 30,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerUp(window, {
      pointerId: 30,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
    });
    expect(screen.getByRole("button", { name: "Remove point" })).toBeDisabled();
    expect(screen.getByText(/Min 3 corners required/i)).toBeInTheDocument();

    // Start touch drag -> loupe activates -> unmount resets to false
    fireEvent.pointerDown(handle0, {
      pointerId: 31,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(window, {
      pointerId: 31,
      pointerType: "touch",
      clientX: 120,
      clientY: 120,
    });
    expect(onLoupeActiveChange).toHaveBeenCalledWith(true);

    unmount();
    expect(onLoupeActiveChange).toHaveBeenLastCalledWith(false);
  });

  it("reconciles two-finger pinch released on window without wedging subsequent drawing", () => {
    const graph = buildGraph();
    const floor = graph.floor_plans[0];
    if (floor === undefined) throw new Error("Missing floor");
    const onLoupeActiveChange = vi.fn();

    render(
      <BlueprintEditOverlay
        graph={graph}
        floor={floor}
        regions={graph.regions}
        selectedRegionId={null}
        planWidth={1000}
        planHeight={1000}
        onLoupeActiveChange={onLoupeActiveChange}
        screenToNormalized={(x, y) => [x / 1000, y / 1000]}
        onCommitGeometry={vi.fn()}
        onCreateDrawnRoom={vi.fn()}
        onCreateDrawnComponent={vi.fn()}
        onUpdateRegionMeta={vi.fn()}
        onDeleteRegion={vi.fn()}
        onSelectRegion={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Draw room" }));
    const svg = screen.getByTestId("blueprint-edit-svg");

    // Simulate two-finger pinch started over SVG and released on window (captured by canvas)
    fireEvent.pointerDown(svg, { pointerId: 40, pointerType: "touch", clientX: 200, clientY: 500 });
    fireEvent.pointerDown(svg, { pointerId: 41, pointerType: "touch", clientX: 300, clientY: 500 });
    fireEvent.pointerUp(window, {
      pointerId: 40,
      pointerType: "touch",
      clientX: 180,
      clientY: 500,
    });
    fireEvent.pointerUp(window, {
      pointerId: 41,
      pointerType: "touch",
      clientX: 320,
      clientY: 500,
    });

    // Next single-finger tap must place a vertex normally (not stuck in multiTouchGestureRef)
    fireEvent.pointerDown(svg, { pointerId: 42, pointerType: "touch", clientX: 120, clientY: 600 });
    expect(screen.getByTestId("blueprint-edit-loupe")).toBeInTheDocument();
    // Release outside SVG (on window) still stamps point and clears loupe
    fireEvent.pointerUp(window, {
      pointerId: 42,
      pointerType: "touch",
      clientX: 120,
      clientY: 600,
    });

    expect(screen.getByText(/1 point/i)).toBeInTheDocument();
    expect(screen.queryByTestId("blueprint-edit-loupe")).not.toBeInTheDocument();
    expect(onLoupeActiveChange).toHaveBeenLastCalledWith(false);
  });

  it("allows narrow rectangles without self-snapping to their own anchor corner and clears loupe when closing a polygon by tapping its first vertex", () => {
    const graph = buildGraph();
    const floor = graph.floor_plans[0];
    if (floor === undefined) throw new Error("Missing floor");
    const onLoupeActiveChange = vi.fn();
    const onCreateDrawnComponent = vi.fn();

    render(
      <BlueprintEditOverlay
        graph={graph}
        floor={floor}
        regions={graph.regions}
        selectedRegionId={null}
        planWidth={1000}
        planHeight={1000}
        onLoupeActiveChange={onLoupeActiveChange}
        screenToNormalized={(x, y) => [x / 1000, y / 1000]}
        onCommitGeometry={vi.fn()}
        onCreateDrawnRoom={vi.fn()}
        onCreateDrawnComponent={onCreateDrawnComponent}
        onUpdateRegionMeta={vi.fn()}
        onDeleteRegion={vi.fn()}
        onSelectRegion={vi.fn()}
      />,
    );

    // 1. Narrow 6px-tall rectangle (< 9px snap tolerance) must NOT collapse to zero height
    fireEvent.click(screen.getByRole("button", { name: "Rectangle" }));
    fireEvent.click(screen.getByRole("button", { name: "Draw component" }));
    const svg = screen.getByTestId("blueprint-edit-svg");

    fireEvent.pointerDown(svg, { pointerId: 50, button: 0, clientX: 100, clientY: 700 });
    fireEvent.pointerMove(window, { pointerId: 50, button: 0, clientX: 300, clientY: 706 });
    fireEvent.pointerUp(window, { pointerId: 50, button: 0, clientX: 300, clientY: 706 });

    expect(screen.getByRole("dialog", { name: /New component/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // 2. Polygon touch draw closed by tapping first vertex must immediately clear loupe
    fireEvent.click(screen.getByRole("button", { name: "Polygon" }));
    fireEvent.click(screen.getByRole("button", { name: "Draw component" }));

    const tapTouch = (id: number, x: number, y: number) => {
      fireEvent.pointerDown(svg, { pointerId: id, pointerType: "touch", clientX: x, clientY: y });
      fireEvent.pointerUp(svg, { pointerId: id, pointerType: "touch", clientX: x, clientY: y });
    };
    tapTouch(51, 200, 600);
    tapTouch(52, 320, 600);
    tapTouch(53, 320, 720);
    tapTouch(54, 202, 602); // Close onto first vertex

    expect(screen.getByRole("dialog", { name: /New component/i })).toBeInTheDocument();
    expect(screen.queryByTestId("blueprint-edit-loupe")).not.toBeInTheDocument();
    expect(onLoupeActiveChange).toHaveBeenLastCalledWith(false);
  });

  it("resets selected vertex bar when region vertex count shrinks after Undo", () => {
    const graph = buildGraph();
    const floor = graph.floor_plans[0];
    if (floor === undefined) throw new Error("Missing floor");
    const regions5 = graph.regions.map((r) =>
      r.id === "reg_kitchen"
        ? {
            ...r,
            polygon: [
              [0.1, 0.1] as const,
              [0.25, 0.1] as const,
              [0.4, 0.1] as const,
              [0.4, 0.4] as const,
              [0.1, 0.4] as const,
            ],
          }
        : r,
    );

    const { rerender } = render(
      <BlueprintEditOverlay
        graph={graph}
        floor={floor}
        regions={regions5}
        selectedRegionId="reg_kitchen"
        planWidth={1000}
        planHeight={1000}
        screenToNormalized={(x, y) => [x / 1000, y / 1000]}
        onCommitGeometry={vi.fn()}
        onCreateDrawnRoom={vi.fn()}
        onCreateDrawnComponent={vi.fn()}
        onUpdateRegionMeta={vi.fn()}
        onDeleteRegion={vi.fn()}
        onSelectRegion={vi.fn()}
      />,
    );

    const handle4 = screen.getByTestId("vertex-handle-4");
    fireEvent.pointerDown(handle4, {
      pointerId: 60,
      pointerType: "touch",
      clientX: 100,
      clientY: 400,
    });
    fireEvent.pointerUp(window, {
      pointerId: 60,
      pointerType: "touch",
      clientX: 100,
      clientY: 400,
    });
    expect(
      screen.getByRole("group", { name: /Selected corner precision controls/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("Corner 5 of 5")).toBeInTheDocument();

    // Simulate Undo shrinking polygon from 5 vertices back to 4
    rerender(
      <BlueprintEditOverlay
        graph={graph}
        floor={floor}
        regions={graph.regions}
        selectedRegionId="reg_kitchen"
        planWidth={1000}
        planHeight={1000}
        screenToNormalized={(x, y) => [x / 1000, y / 1000]}
        onCommitGeometry={vi.fn()}
        onCreateDrawnRoom={vi.fn()}
        onCreateDrawnComponent={vi.fn()}
        onUpdateRegionMeta={vi.fn()}
        onDeleteRegion={vi.fn()}
        onSelectRegion={vi.fn()}
      />,
    );

    expect(
      screen.queryByRole("group", { name: /Selected corner precision controls/i }),
    ).not.toBeInTheDocument();
  });
});

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
import { BlueprintImportModal } from "./BlueprintImportModal";
import type { LoadedPlanImage, PdfRasterizer } from "./planMediaLoader";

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

function buildEditAndImportGraph(): CasaOpsGraph {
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
      { title: "Bath 1", parent_id: "sp_ground" },
      { ...ctx, nextId: () => "sp_bath1" },
    ),
  ).graph;
  graph = unwrap(
    createSpace(
      graph,
      { title: "Living Room", parent_id: "sp_ground" },
      { ...ctx, nextId: () => "sp_living" },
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
          sha256: "c".repeat(64),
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

  return graph;
}

function makeMockLoadedImage(sha256: string, id = "media_new"): LoadedPlanImage {
  return {
    blob: new Blob(["png"], { type: "image/png" }),
    media: {
      id,
      sha256,
      mime: "image/png",
      width: 1200,
      height: 800,
      byte_size: 1024,
    },
  };
}

function getFirstFloor(graph: CasaOpsGraph) {
  const floor = graph.floor_plans[0];
  if (floor === undefined) {
    throw new Error("Expected first floor plan");
  }
  return floor;
}

describe("BlueprintEditOverlay (AC-12)", () => {
  it("draws a room polygon with pointer clicks + Enter, rejects <3 points inline, and opens Bind/Create Space chooser", () => {
    const graph = buildEditAndImportGraph();
    const floor = getFirstFloor(graph);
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

    fireEvent.click(screen.getByRole("button", { name: /Draw room/i }));
    const canvas = screen.getByTestId("blueprint-edit-svg");

    // Place 2 points and try Enter -> inline error
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 500, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 1, button: 0, clientX: 500, clientY: 100 });
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 800, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 1, button: 0, clientX: 800, clientY: 100 });
    fireEvent.keyDown(window, { key: "Enter" });
    expect(screen.getByRole("alert")).toHaveTextContent(/at least 3/i);

    // Place 3rd and 4th points and finish via Enter
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 800, clientY: 400 });
    fireEvent.pointerUp(canvas, { pointerId: 1, button: 0, clientX: 800, clientY: 400 });
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 500, clientY: 400 });
    fireEvent.pointerUp(canvas, { pointerId: 1, button: 0, clientX: 500, clientY: 400 });
    fireEvent.keyDown(window, { key: "Enter" });

    // Chooser opens
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    const labelInput = screen.getByLabelText(/Room label/i);
    fireEvent.change(labelInput, { target: { value: "Living Room" } });
    fireEvent.click(screen.getByRole("button", { name: /^Living Room$/i }));

    expect(onCreateDrawnRoom).toHaveBeenCalledTimes(1);
    expect(onCreateDrawnRoom.mock.calls[0]?.[1]).toBe("Living Room");
    expect(onCreateDrawnRoom.mock.calls[0]?.[2]).toEqual({
      mode: "bind_existing",
      space_id: "sp_living",
    });
  });

  it("ignores two-finger touch gestures while drawing and draws a component asking only for title (never FixtureKind)", () => {
    const graph = buildEditAndImportGraph();
    const floor = getFirstFloor(graph);
    const onCreateDrawnComponent = vi.fn();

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
        onCreateDrawnRoom={vi.fn()}
        onCreateDrawnComponent={onCreateDrawnComponent}
        onUpdateRegionMeta={vi.fn()}
        onDeleteRegion={vi.fn()}
        onSelectRegion={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Draw component/i }));
    const canvas = screen.getByTestId("blueprint-edit-svg");

    // 2-finger gesture should NOT place vertices
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 150, clientY: 150 });
    fireEvent.pointerDown(canvas, { pointerId: 2, button: 0, clientX: 250, clientY: 150 });
    fireEvent.pointerUp(canvas, { pointerId: 1, button: 0, clientX: 150, clientY: 150 });
    fireEvent.pointerUp(canvas, { pointerId: 2, button: 0, clientX: 250, clientY: 150 });

    // Now draw triangle inside Kitchen ([0.1..0.4, 0.1..0.4])
    fireEvent.pointerDown(canvas, { pointerId: 3, button: 0, clientX: 150, clientY: 150 });
    fireEvent.pointerUp(canvas, { pointerId: 3, button: 0, clientX: 150, clientY: 150 });
    fireEvent.pointerDown(canvas, { pointerId: 3, button: 0, clientX: 250, clientY: 150 });
    fireEvent.pointerUp(canvas, { pointerId: 3, button: 0, clientX: 250, clientY: 150 });
    fireEvent.pointerDown(canvas, { pointerId: 3, button: 0, clientX: 200, clientY: 250 });
    fireEvent.pointerUp(canvas, { pointerId: 3, button: 0, clientX: 200, clientY: 250 });
    fireEvent.keyDown(window, { key: "Enter" });

    expect(screen.queryByLabelText(/fixture kind/i)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Component title/i), {
      target: { value: "Island Sink" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Create component/i }));

    expect(onCreateDrawnComponent).toHaveBeenCalledWith(
      [
        [0.15, 0.15],
        [0.25, 0.15],
        [0.2, 0.25],
      ],
      "Island Sink",
      "sp_kitchen",
    );
  });

  it("commits a single clamped geometry mutation on pointer-up when dragging a corner handle and supports rename/delete", () => {
    const graph = buildEditAndImportGraph();
    const floor = getFirstFloor(graph);
    const onCommitGeometry = vi.fn();
    const onUpdateRegionMeta = vi.fn();
    const onDeleteRegion = vi.fn();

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
        onUpdateRegionMeta={onUpdateRegionMeta}
        onDeleteRegion={onDeleteRegion}
        onSelectRegion={vi.fn()}
      />,
    );

    const handle0 = screen.getByTestId("vertex-handle-0");
    fireEvent.pointerDown(handle0, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    // Drag out of bounds (-50, -20) -> should clamp to [0, 0]
    fireEvent.pointerMove(window, { pointerId: 1, clientX: -50, clientY: -20 });
    expect(onCommitGeometry).not.toHaveBeenCalled();
    fireEvent.pointerUp(window, { pointerId: 1, clientX: -50, clientY: -20 });

    expect(onCommitGeometry).toHaveBeenCalledTimes(1);
    expect(onCommitGeometry).toHaveBeenCalledWith("reg_kitchen", [
      [0, 0],
      [0.4, 0.1],
      [0.4, 0.4],
      [0.1, 0.4],
    ]);

    // Rename & delete
    fireEvent.change(screen.getByLabelText(/Region label/i), { target: { value: "Main Kitchen" } });
    fireEvent.click(screen.getByRole("button", { name: /Save label/i }));
    expect(onUpdateRegionMeta).toHaveBeenCalledWith("reg_kitchen", { label: "Main Kitchen" });

    fireEvent.click(screen.getByRole("button", { name: /Delete region/i }));
    expect(onDeleteRegion).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: /Delete region/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Confirm delete/i }));
    expect(onDeleteRegion).toHaveBeenCalledWith("reg_kitchen");
  });

  it("supports Undo point while drawing and preserves the traced polygon when cancelling the post-draw chooser", () => {
    const graph = buildEditAndImportGraph();
    const floor = getFirstFloor(graph);
    const onUndo = vi.fn();

    render(
      <BlueprintEditOverlay
        graph={graph}
        floor={floor}
        regions={graph.regions}
        selectedRegionId={null}
        planWidth={1000}
        planHeight={1000}
        canUndo={true}
        onUndo={onUndo}
        screenToNormalized={(x, y) => [x / 1000, y / 1000]}
        onCommitGeometry={vi.fn()}
        onCreateDrawnRoom={vi.fn()}
        onCreateDrawnComponent={vi.fn()}
        onUpdateRegionMeta={vi.fn()}
        onDeleteRegion={vi.fn()}
        onSelectRegion={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Undo$/i }));
    expect(onUndo).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Draw room/i }));
    const canvas = screen.getByTestId("blueprint-edit-svg");

    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 500, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 1, button: 0, clientX: 500, clientY: 100 });
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 800, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 1, button: 0, clientX: 800, clientY: 100 });
    expect(screen.getByText(/2 points/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Undo point/i }));
    expect(screen.getByText(/1 point\b/i)).toBeInTheDocument();

    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 800, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 1, button: 0, clientX: 800, clientY: 100 });
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 800, clientY: 400 });
    fireEvent.pointerUp(canvas, { pointerId: 1, button: 0, clientX: 800, clientY: 400 });
    fireEvent.keyDown(window, { key: "Enter" });

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Cancel$/i }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText(/Drawing room: 3 points/i)).toBeInTheDocument();
  });
});

describe("BlueprintImportModal (AC-4, AC-13)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("handles PDF page selection, remembers next unused page, live re-plans detection JSON, and blocks duplicate Space bindings", async () => {
    const graph = buildEditAndImportGraph();
    const onCommitAddFloor = vi.fn();
    const disposeSpy = vi.fn();

    const mockRasterizer: PdfRasterizer = {
      openPdf: vi.fn().mockResolvedValue({
        pageCount: 2,
        renderPage: vi.fn().mockResolvedValue(makeMockLoadedImage("d".repeat(64), "media_pdf_p1")),
        renderThumbnail: vi.fn().mockResolvedValue("data:image/png;base64,AAA"),
        dispose: disposeSpy,
      }),
    };

    const pdfFile = new File(["%PDF-1.7"], "house-plans.pdf", { type: "application/pdf" });

    render(
      <BlueprintImportModal
        open={true}
        mode={{ kind: "add_floor", defaultOrder: 1 }}
        graph={graph}
        pdfRasterizer={mockRasterizer}
        onClose={vi.fn()}
        onCommitAddFloor={onCommitAddFloor}
        onCommitReplaceImage={vi.fn()}
        onCommitApplyDetection={vi.fn()}
      />,
    );

    // Upload PDF
    const fileInput = screen.getByLabelText(/Plan image or PDF/i);
    fireEvent.change(fileInput, { target: { files: [pdfFile] } });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Page 1/i })).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /Page 2/i })).toBeInTheDocument();

    // Upload detection file with two rooms + a component
    const detectionDoc = {
      format: "casaops.blueprint_import",
      version: 1,
      floors: [
        {
          key: "upper",
          label: "Upper Floor",
          rooms: [
            {
              key: "r_kitchen",
              label: "Kitchen",
              confidence: 0.92,
              polygon: [
                [0.05, 0.05],
                [0.45, 0.05],
                [0.45, 0.45],
                [0.05, 0.45],
              ],
            },
            {
              key: "r_bath",
              label: "Bath",
              confidence: 0.7,
              polygon: [
                [0.5, 0.05],
                [0.9, 0.05],
                [0.9, 0.45],
                [0.5, 0.45],
              ],
            },
          ],
          components: [
            {
              key: "c_sink",
              label: "Bath Vanity",
              kind: "plumbing_fixture",
              confidence: 0.9,
              polygon: [
                [0.6, 0.15],
                [0.7, 0.15],
                [0.7, 0.25],
                [0.6, 0.25],
              ],
            },
          ],
        },
      ],
    };

    const jsonFile = new File([JSON.stringify(detectionDoc)], "detect.json", {
      type: "application/json",
    });
    const detInput = screen.getByLabelText(/Auto-detected rooms file/i);
    fireEvent.change(detInput, { target: { files: [jsonFile] } });

    await waitFor(() => {
      expect(
        screen.getByText(/2 rooms · 1 need review · 1 components · 1 need a room/i),
      ).toBeInTheDocument();
    });

    // Bind r_bath to Kitchen (duplicate same-floor binding!) -> blocks Import
    const bathSelect = screen.getByLabelText(/Binding for Bath/i);
    fireEvent.change(bathSelect, { target: { value: "bind:sp_kitchen" } });

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/same Space|already bound|duplicate/i);
    });
    expect(screen.getByRole("button", { name: /^Import$/i })).toBeDisabled();

    // Now re-bind r_bath to Bath 1 -> live re-plan resolves Bath Vanity to sp_bath1 (0 need a room) and unblocks Import
    fireEvent.change(bathSelect, { target: { value: "bind:sp_bath1" } });

    await waitFor(() => {
      expect(
        screen.getByText(/2 rooms · 1 need review · 1 components · 0 need a room/i),
      ).toBeInTheDocument();
    });
    const importBtn = screen.getByRole("button", { name: /^Import$/i });
    expect(importBtn).toBeEnabled();
    fireEvent.click(importBtn);

    expect(onCommitAddFloor).toHaveBeenCalledTimes(1);
    const commitArg = onCommitAddFloor.mock.calls[0]?.[0];
    expect(commitArg.pdfNextPage).toEqual({ file: pdfFile, nextPage: 2 });
    expect(commitArg.importPlan?.can_commit).toBe(true);
  });

  it("handles Replace image confirmation and detects identical sha256", async () => {
    const graph = buildEditAndImportGraph();
    const floor = getFirstFloor(graph);
    const onCommitReplaceImage = vi.fn();

    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockResolvedValue({ width: 1000, height: 1000, close: vi.fn() }),
    );
    // Stub crypto.subtle.digest to return bytes matching "c".repeat(64)
    const cBytes = new Uint8Array(32).fill(0xcc);
    vi.stubGlobal("crypto", {
      ...globalThis.crypto,
      subtle: {
        digest: vi.fn().mockResolvedValue(cBytes.buffer),
      },
      randomUUID: () => "uuid-1234",
    });

    render(
      <BlueprintImportModal
        open={true}
        mode={{ kind: "replace_image", floor }}
        graph={graph}
        onClose={vi.fn()}
        onCommitAddFloor={vi.fn()}
        onCommitReplaceImage={onCommitReplaceImage}
        onCommitApplyDetection={vi.fn()}
      />,
    );

    expect(
      screen.getByText(
        /Regions are kept\. If the new plan's proportions differ, all regions will need review\./i,
      ),
    ).toBeInTheDocument();

    const sameFile = new File([new Uint8Array([1, 2, 3])], "ground.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText(/Plan image or PDF/i), {
      target: { files: [sameFile] },
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Replace image/i })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: /Replace image/i }));

    expect(onCommitReplaceImage).toHaveBeenCalledTimes(1);
    expect(onCommitReplaceImage.mock.calls[0]?.[0]).toBe("floor_1");
    expect(onCommitReplaceImage.mock.calls[0]?.[2]).toBe(true);
  });

  it("handles Apply detection mode and lists unmatched existing regions as Not in this file", async () => {
    const graph = buildEditAndImportGraph();
    const floor = getFirstFloor(graph);
    const onCommitApplyDetection = vi.fn();

    render(
      <BlueprintImportModal
        open={true}
        mode={{ kind: "apply_detection", floor }}
        graph={graph}
        onClose={vi.fn()}
        onCommitAddFloor={vi.fn()}
        onCommitReplaceImage={vi.fn()}
        onCommitApplyDetection={onCommitApplyDetection}
      />,
    );

    const doc = {
      format: "casaops.blueprint_import",
      version: 1,
      floors: [
        {
          key: "ground",
          label: "Ground Floor",
          rooms: [
            {
              key: "r_living",
              label: "Living Room",
              confidence: 0.95,
              polygon: [
                [0.5, 0.5],
                [0.9, 0.5],
                [0.9, 0.9],
                [0.5, 0.9],
              ],
            },
          ],
          components: [],
        },
      ],
    };

    const jsonFile = new File([JSON.stringify(doc)], "reapply.json", {
      type: "application/json",
    });
    fireEvent.change(screen.getByLabelText("Auto-detected rooms file"), {
      target: { files: [jsonFile] },
    });

    await waitFor(() => {
      expect(screen.getByText(/Not in this file/i)).toBeInTheDocument();
    });
    expect(screen.getByText("Kitchen")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Import$/i }));
    expect(onCommitApplyDetection).toHaveBeenCalledTimes(1);
    expect(onCommitApplyDetection.mock.calls[0]?.[0].mode).toBe("reapply_floor");
  });

  it("reopens initialPdfSession on next unused page and rejects invalid detection JSON inline", async () => {
    const graph = buildEditAndImportGraph();
    const renderPageSpy = vi
      .fn()
      .mockResolvedValue(makeMockLoadedImage("e".repeat(64), "media_pdf_p2"));
    const mockRasterizer: PdfRasterizer = {
      openPdf: vi.fn().mockResolvedValue({
        pageCount: 3,
        renderPage: renderPageSpy,
        renderThumbnail: vi.fn().mockResolvedValue("data:image/png;base64,BBB"),
        dispose: vi.fn(),
      }),
    };
    const pdfFile = new File(["%PDF-1.7"], "multi.pdf", { type: "application/pdf" });

    render(
      <BlueprintImportModal
        open={true}
        mode={{
          kind: "add_floor",
          defaultOrder: 2,
          initialPdfSession: { file: pdfFile, nextPage: 2 },
        }}
        graph={graph}
        pdfRasterizer={mockRasterizer}
        onClose={vi.fn()}
        onCommitAddFloor={vi.fn()}
        onCommitReplaceImage={vi.fn()}
        onCommitApplyDetection={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(renderPageSpy).toHaveBeenCalledWith(2, 4096);
    });

    // Invalid JSON detection file surfaces error and blocks Add floor / Import
    const badJson = new File(["{ not json"], "bad.json", { type: "application/json" });
    fireEvent.change(screen.getByLabelText(/Auto-detected rooms file/i), {
      target: { files: [badJson] },
    });

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/not valid JSON/i);
    });
    expect(screen.getByRole("button", { name: /Add floor/i })).toBeDisabled();
  });

  it("moves a selected region by dragging its body clamped to [0, 1] and cancels drawing on Escape", () => {
    const graph = buildEditAndImportGraph();
    const floor = getFirstFloor(graph);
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

    const body = screen.getByTestId("edit-region-reg_kitchen");
    fireEvent.pointerDown(body, { pointerId: 9, button: 0, clientX: 200, clientY: 200 });
    fireEvent.pointerMove(window, { pointerId: 9, clientX: 950, clientY: 950 });
    fireEvent.pointerUp(window, { pointerId: 9, clientX: 950, clientY: 950 });

    expect(onCommitGeometry).toHaveBeenCalledTimes(1);
    const movedPoly = onCommitGeometry.mock.calls[0]?.[1] as readonly (readonly [number, number])[];
    for (const [x, y] of movedPoly) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(1);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(1);
    }

    // Start draw mode and cancel with Escape
    fireEvent.click(screen.getByRole("button", { name: /Draw room/i }));
    expect(screen.getByRole("button", { name: /^Finish$/i })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("button", { name: /^Finish$/i })).not.toBeInTheDocument();
  });

  it("syncs ViewportTransform CSS on edit stage, scales vertex hit radius to 22/scale, and closes polygons in screen pixels at low scale", () => {
    const graph = buildEditAndImportGraph();
    const floor = getFirstFloor(graph);
    const transform = { tx: 40, ty: -25, scale: 0.1 };

    render(
      <BlueprintEditOverlay
        graph={graph}
        floor={floor}
        regions={graph.regions}
        selectedRegionId="reg_kitchen"
        planWidth={4096}
        planHeight={4096}
        transform={transform}
        screenToNormalized={(clientX, clientY) => [
          (clientX - transform.tx) / transform.scale / 4096,
          (clientY - transform.ty) / transform.scale / 4096,
        ]}
        onCommitGeometry={vi.fn()}
        onCreateDrawnRoom={vi.fn()}
        onCreateDrawnComponent={vi.fn()}
        onUpdateRegionMeta={vi.fn()}
        onDeleteRegion={vi.fn()}
        onSelectRegion={vi.fn()}
      />,
    );

    const stage = screen.getByTestId("blueprint-edit-stage");
    expect(stage).toHaveStyle({
      width: "4096px",
      height: "4096px",
      transform: "translate3d(40px, -25px, 0) scale(0.1)",
    });

    // At scale 0.1, vertex hit-area radius = 22 / 0.1 = 220 plan px (= 44 screen px diameter)
    const handle0 = screen.getByTestId("vertex-handle-0");
    expect(Number(handle0.getAttribute("r"))).toBeCloseTo(220, 4);

    // Draw 3 points and close by tapping 15 screen px (= 150 plan px!) from vertex 0
    fireEvent.click(screen.getByRole("button", { name: /Draw room/i }));
    const svg = screen.getByTestId("blueprint-edit-svg");

    // Screen points: (100, 100), (260, 100), (180, 220), then tap (115, 100) -> 15 screen px <= 22
    fireEvent.pointerDown(svg, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(svg, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerDown(svg, { pointerId: 1, button: 0, clientX: 260, clientY: 100 });
    fireEvent.pointerUp(svg, { pointerId: 1, button: 0, clientX: 260, clientY: 100 });
    fireEvent.pointerDown(svg, { pointerId: 1, button: 0, clientX: 180, clientY: 220 });
    fireEvent.pointerUp(svg, { pointerId: 1, button: 0, clientX: 180, clientY: 220 });
    fireEvent.pointerDown(svg, { pointerId: 1, button: 0, clientX: 115, clientY: 100 });
    fireEvent.pointerUp(svg, { pointerId: 1, button: 0, clientX: 115, clientY: 100 });

    // Chooser dialog opened from close-tap; Escape dismisses it
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("clears draft drag state without committing on window pointercancel", () => {
    const graph = buildEditAndImportGraph();
    const floor = getFirstFloor(graph);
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

    const poly = screen.getByTestId("edit-region-reg_kitchen");
    const originalPoints = poly.getAttribute("points");

    const handle0 = screen.getByTestId("vertex-handle-0");
    fireEvent.pointerDown(handle0, { pointerId: 7, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 250, clientY: 250 });
    expect(poly.getAttribute("points")).not.toBe(originalPoints);

    fireEvent.pointerCancel(window, { pointerId: 7 });
    expect(poly.getAttribute("points")).toBe(originalPoints);
    expect(onCommitGeometry).not.toHaveBeenCalled();

    // Subsequent pointerup after cancel must not commit
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 250, clientY: 250 });
    expect(onCommitGeometry).not.toHaveBeenCalled();
  });

  it("disposes superseded openPdf handles and discards out-of-order selectPdfPage results", async () => {
    const graph = buildEditAndImportGraph();
    const onCommitAddFloor = vi.fn();

    let resolveFirstOpen!: (handle: {
      pageCount: number;
      renderPage: ReturnType<typeof vi.fn>;
      renderThumbnail: ReturnType<typeof vi.fn>;
      dispose: ReturnType<typeof vi.fn>;
    }) => void;
    let resolvePage1Render!: (img: LoadedPlanImage) => void;
    let resolvePage2Render!: (img: LoadedPlanImage) => void;

    const staleDisposeSpy = vi.fn();
    const activeDisposeSpy = vi.fn();

    const activeRenderPage = vi.fn((pageNum: number) => {
      if (pageNum === 1) {
        return new Promise<LoadedPlanImage>((resolve) => {
          resolvePage1Render = resolve;
        });
      }
      return new Promise<LoadedPlanImage>((resolve) => {
        resolvePage2Render = resolve;
      });
    });

    const openPdfSpy = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstOpen = resolve;
          }),
      )
      .mockResolvedValueOnce({
        pageCount: 2,
        renderPage: activeRenderPage,
        renderThumbnail: vi.fn().mockResolvedValue("data:image/png;base64,ACTIVE"),
        dispose: activeDisposeSpy,
      });

    const mockRasterizer: PdfRasterizer = { openPdf: openPdfSpy };

    render(
      <BlueprintImportModal
        open={true}
        mode={{ kind: "add_floor", defaultOrder: 1 }}
        graph={graph}
        pdfRasterizer={mockRasterizer}
        onClose={vi.fn()}
        onCommitAddFloor={onCommitAddFloor}
        onCommitReplaceImage={vi.fn()}
        onCommitApplyDetection={vi.fn()}
      />,
    );

    const fileInput = screen.getByLabelText(/Plan image or PDF/i);
    const pdf1 = new File(["%PDF-1"], "slow.pdf", { type: "application/pdf" });
    const pdf2 = new File(["%PDF-2"], "fast.pdf", { type: "application/pdf" });

    // Start slow PDF 1, then immediately supersede with PDF 2
    fireEvent.change(fileInput, { target: { files: [pdf1] } });
    fireEvent.change(fileInput, { target: { files: [pdf2] } });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Page 2/i })).toBeInTheDocument();
    });

    // Now resolve the stale first PDF open -> must immediately dispose without hijacking state
    resolveFirstOpen({
      pageCount: 5,
      renderPage: vi.fn(),
      renderThumbnail: vi.fn(),
      dispose: staleDisposeSpy,
    });

    await waitFor(() => {
      expect(staleDisposeSpy).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole("button", { name: /Page 5/i })).not.toBeInTheDocument();

    // Out-of-order selectPdfPage: Page 1 is still pending, user switches to Page 2
    fireEvent.click(screen.getByRole("button", { name: /Page 2/i }));

    // Page 2 resolves first, then stale Page 1 resolves later -> Page 2 image must win
    const page2Image = makeMockLoadedImage("2".repeat(64), "media_page_2");
    const page1Image = makeMockLoadedImage("1".repeat(64), "media_page_1");
    resolvePage2Render(page2Image);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Add floor/i })).toBeEnabled();
    });

    resolvePage1Render(page1Image);
    await new Promise((resolve) => setTimeout(resolve, 0));

    fireEvent.click(screen.getByRole("button", { name: /Add floor/i }));
    expect(onCommitAddFloor).toHaveBeenCalledTimes(1);
    expect(onCommitAddFloor.mock.calls[0]?.[0].loadedImage.media.id).toBe("media_page_2");
  });

  it("blocks commit on IMAGE_HASH_MISMATCH even when JSON is uploaded before image, and allows explicit override with warning", async () => {
    const graph = buildEditAndImportGraph();
    const onCommitAddFloor = vi.fn();

    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockResolvedValue({ width: 1200, height: 800, close: vi.fn() }),
    );
    const actualBytes = new Uint8Array(32).fill(0xaa);
    vi.stubGlobal("crypto", {
      ...globalThis.crypto,
      subtle: {
        digest: vi.fn().mockResolvedValue(actualBytes.buffer),
      },
      randomUUID: () => "uuid-hash-test",
    });

    render(
      <BlueprintImportModal
        open={true}
        mode={{ kind: "add_floor", defaultOrder: 1 }}
        graph={graph}
        onClose={vi.fn()}
        onCommitAddFloor={onCommitAddFloor}
        onCommitReplaceImage={vi.fn()}
        onCommitApplyDetection={vi.fn()}
      />,
    );

    // Upload detection JSON BEFORE image with a different sha256 ("b".repeat(64))
    const detectionDoc = {
      format: "casaops.blueprint_import",
      version: 1,
      floors: [
        {
          key: "upper",
          label: "Upper Floor",
          image: { sha256: "b".repeat(64), width: 1200, height: 800 },
          rooms: [
            {
              key: "r_study",
              label: "Study",
              confidence: 0.92,
              polygon: [
                [0.1, 0.1],
                [0.5, 0.1],
                [0.5, 0.5],
                [0.1, 0.5],
              ],
            },
          ],
          components: [],
        },
      ],
    };

    const jsonFile = new File([JSON.stringify(detectionDoc)], "detect-hash.json", {
      type: "application/json",
    });
    fireEvent.change(screen.getByLabelText(/Auto-detected rooms file/i), {
      target: { files: [jsonFile] },
    });

    await waitFor(() => {
      expect(screen.getByText(/1 rooms/i)).toBeInTheDocument();
    });

    // Now upload image whose sha256 is "a".repeat(64) -> triggers IMAGE_HASH_MISMATCH reactively
    const imgFile = new File([new Uint8Array([1, 2, 3])], "upper.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText(/Plan image or PDF/i), { target: { files: [imgFile] } });

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/does not match the selected image/i);
    });
    expect(screen.getByRole("button", { name: /Add floor/i })).toBeDisabled();

    // Check explicit override checkbox -> surfaces warning and enables Import
    const overrideCheckbox = screen.getByRole("checkbox", {
      name: /Use this image anyway/i,
    });
    fireEvent.click(overrideCheckbox);

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(/does not match the selected image/i);
    });
    const importBtn = screen.getByRole("button", { name: /^Import$/i });
    expect(importBtn).toBeEnabled();
    fireEvent.click(importBtn);
    expect(onCommitAddFloor).toHaveBeenCalledTimes(1);
  });

  it("validates duplicate/negative floorOrder and blank new umbrella Space title when adding a floor without detection JSON, and closes on Escape", async () => {
    const graph = buildEditAndImportGraph();
    const onClose = vi.fn();

    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockResolvedValue({ width: 1000, height: 800, close: vi.fn() }),
    );

    render(
      <BlueprintImportModal
        open={true}
        mode={{ kind: "add_floor", defaultOrder: 1 }}
        graph={graph}
        onClose={onClose}
        onCommitAddFloor={vi.fn()}
        onCommitReplaceImage={vi.fn()}
        onCommitApplyDetection={vi.fn()}
      />,
    );

    const imgFile = new File([new Uint8Array([1, 2, 3])], "floor2.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText(/Plan image or PDF/i), { target: { files: [imgFile] } });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Add floor/i })).toBeEnabled();
    });

    // Duplicate floorOrder (0 is already used by floor_1)
    const orderInput = screen.getByLabelText(/Floor order/i);
    fireEvent.change(orderInput, { target: { value: "0" } });
    expect(screen.getByRole("alert")).toHaveTextContent(/already used/i);
    expect(screen.getByRole("button", { name: /Add floor/i })).toBeDisabled();

    // Negative floorOrder
    fireEvent.change(orderInput, { target: { value: "-2" } });
    expect(screen.getByRole("alert")).toHaveTextContent(/whole number/i);
    expect(screen.getByRole("button", { name: /Add floor/i })).toBeDisabled();

    // Restore valid order (1)
    fireEvent.change(orderInput, { target: { value: "1" } });
    expect(screen.getByRole("button", { name: /Add floor/i })).toBeEnabled();

    // Switch parent room/floor group to create_space and blank out title
    fireEvent.change(screen.getByLabelText(/Parent room\/floor group/i), {
      target: { value: "create" },
    });
    fireEvent.change(screen.getByLabelText(/New floor group name/i), {
      target: { value: "   " },
    });
    expect(screen.getByRole("alert")).toHaveTextContent(/cannot be blank/i);
    expect(screen.getByRole("button", { name: /Add floor/i })).toBeDisabled();

    // Escape closes modal
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

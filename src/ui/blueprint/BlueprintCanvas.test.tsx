import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FloorPlan, Region, RegionRollup } from "../../domain";
import {
  BlueprintCanvas,
  type BlueprintCanvasProps,
  type BlueprintLayerVisibility,
} from "./BlueprintCanvas";

const SAMPLE_FLOOR: FloorPlan = {
  id: "floor_ground",
  label: "Ground Floor",
  order: 0,
  media: {
    id: "media_ground",
    sha256: "a".repeat(64),
    mime: "image/png",
    width: 1000,
    height: 800,
    byte_size: 42000,
  },
};

const ALL_LAYERS: BlueprintLayerVisibility = {
  rooms: true,
  components: true,
  priorityTint: true,
  openWorkBadges: true,
};

const SAMPLE_REGIONS: readonly Region[] = [
  {
    id: "reg_kitchen",
    floor_id: "floor_ground",
    kind: "room",
    label: "Kitchen",
    status: "confirmed",
    bound_entity_id: "space_kitchen",
    polygon: [
      [0.05, 0.05],
      [0.45, 0.05],
      [0.45, 0.45],
      [0.05, 0.45],
    ],
  },
  {
    id: "reg_pantry",
    floor_id: "floor_ground",
    kind: "room",
    label: "Tiny Pantry",
    status: "confirmed",
    bound_entity_id: "space_pantry",
    // 0.03 * 1000 = 30px wide, 0.02 * 800 = 16px tall -> < 56x24px on overview!
    polygon: [
      [0.5, 0.05],
      [0.53, 0.05],
      [0.53, 0.07],
      [0.5, 0.07],
    ],
  },
  {
    id: "reg_living",
    floor_id: "floor_ground",
    kind: "room",
    label: "Living Room",
    status: "confirmed",
    needs_review: true,
    bound_entity_id: "space_living",
    polygon: [
      [0.55, 0.05],
      [0.95, 0.05],
      [0.95, 0.45],
      [0.55, 0.45],
    ],
  },
  {
    id: "reg_suggested",
    floor_id: "floor_ground",
    kind: "room",
    label: "Hallway",
    status: "suggested",
    confidence: 0.82,
    polygon: [
      [0.05, 0.55],
      [0.45, 0.55],
      [0.45, 0.9],
      [0.05, 0.9],
    ],
  },
  {
    id: "reg_sink",
    floor_id: "floor_ground",
    kind: "component",
    label: "Kitchen Sink",
    status: "confirmed",
    bound_entity_id: "fix_sink",
    polygon: [
      [0.15, 0.15],
      [0.2, 0.15],
      [0.2, 0.2],
      [0.15, 0.2],
    ],
  },
  {
    id: "reg_sofa",
    floor_id: "floor_ground",
    kind: "component",
    label: "Living Lamp",
    status: "confirmed",
    bound_entity_id: "fix_lamp",
    polygon: [
      [0.65, 0.15],
      [0.7, 0.15],
      [0.7, 0.2],
      [0.65, 0.2],
    ],
  },
];

const ZERO_REC = { recurring_total: 0, recurring_due_count: 0, recurring_overdue_count: 0 };

const SAMPLE_ROLLUPS: Readonly<Record<string, RegionRollup>> = {
  reg_kitchen: {
    open: 120,
    actionable: 10,
    blocked: 2,
    waiting: 0,
    deferred: 1,
    highest_priority: "P0",
    ...ZERO_REC,
  },
  reg_pantry: {
    open: 3,
    actionable: 3,
    blocked: 0,
    waiting: 0,
    deferred: 0,
    highest_priority: "P2",
    ...ZERO_REC,
  },
  reg_living: {
    open: 4,
    actionable: 2,
    blocked: 1,
    waiting: 1,
    deferred: 0,
    highest_priority: "P1",
    ...ZERO_REC,
  },
  // Deliberately include rollup for suggested region to assert UI ignores it
  reg_suggested: {
    open: 9,
    actionable: 9,
    blocked: 1,
    waiting: 0,
    deferred: 0,
    highest_priority: "P0",
    ...ZERO_REC,
  },
  reg_sink: {
    open: 2,
    actionable: 1,
    blocked: 0,
    waiting: 1,
    deferred: 0,
    highest_priority: "P1",
    ...ZERO_REC,
  },
};

function renderCanvas(overrides: Partial<BlueprintCanvasProps> = {}) {
  const props: BlueprintCanvasProps = {
    floor: SAMPLE_FLOOR,
    regions: SAMPLE_REGIONS,
    rollupsByRegionId: SAMPLE_ROLLUPS,
    mode: "explore",
    layers: ALL_LAYERS,
    focus: { kind: "none" },
    isPickMode: false,
    imageUrl: "blob:synthetic-ground-plan",
    reducedMotion: true,
    onSelectRegion: vi.fn(),
    onClearFocus: vi.fn(),
    ...overrides,
  };
  return { ...render(<BlueprintCanvas {...props} />), props };
}

describe("BlueprintCanvas", () => {
  let originalGetBoundingClientRect: typeof HTMLElement.prototype.getBoundingClientRect;

  beforeEach(() => {
    originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function mockRect() {
      return {
        left: 0,
        top: 0,
        width: 1000,
        height: 800,
        right: 1000,
        bottom: 800,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      };
    };
  });

  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    vi.restoreAllMocks();
  });

  describe("AC-5 Overview: priority tints, badges, suggested/needs_review, small-room labels", () => {
    it("renders priority tint, 99+ capped badges, blocked markers, and excludes suggested rollups & raw confidence", () => {
      renderCanvas();

      // Kitchen has 120 open -> capped to 99+, blocked > 0, P0 priority tint
      const kitchenBtn = screen.getByRole("button", { name: /Kitchen, 120 open, 2 blocked/i });
      expect(kitchenBtn).toHaveAttribute("data-priority", "P0");
      expect(within(kitchenBtn).getByText("99+")).toBeInTheDocument();
      expect(within(kitchenBtn).getByTestId("blocked-marker-reg_kitchen")).toBeInTheDocument();

      // Suggested room: dashed style + "Suggested" tag, NO raw confidence "0.82", NO rollup count "9"
      const suggestedBtn = screen.getByRole("button", { name: /Hallway, suggested/i });
      expect(suggestedBtn).toHaveAttribute("data-status", "suggested");
      expect(within(suggestedBtn).getByText("Suggested")).toBeInTheDocument();
      expect(screen.queryByText(/0\.82|82%/)).not.toBeInTheDocument();
      expect(
        within(suggestedBtn).queryByTestId("open-badge-reg_suggested"),
      ).not.toBeInTheDocument();

      // Confirmed needs_review room STILL shows rollup badge AND review marker
      const livingBtn = screen.getByRole("button", {
        name: /Living Room, 4 open, 1 blocked, needs review/i,
      });
      expect(within(livingBtn).getByText("4")).toBeInTheDocument();
      expect(within(livingBtn).getByTestId("review-marker-reg_living")).toBeInTheDocument();
    });

    it("hides labels for small rooms (< 56x24px on screen) while keeping their open-work badges visible", () => {
      renderCanvas();

      const pantryBtn = screen.getByRole("button", { name: /Tiny Pantry, 3 open/i });
      expect(within(pantryBtn).queryByTestId("region-label-reg_pantry")).not.toBeInTheDocument();
      expect(within(pantryBtn).getByTestId("open-badge-reg_pantry")).toHaveTextContent("3");

      // Large room keeps label visible
      const kitchenBtn = screen.getByRole("button", { name: /Kitchen, 120 open/i });
      expect(within(kitchenBtn).getByTestId("region-label-reg_kitchen")).toHaveTextContent(
        "Kitchen",
      );
    });

    it("hides component text labels in zoomed-out Overview and reveals compact component labels on room focus or zoom-in (#145)", () => {
      const { rerender, props } = renderCanvas();

      // In zoomed-out Overview (scale === baseFitScale), component labels are hidden while open-work badges remain
      const sinkBtn = screen.getByRole("button", { name: /Kitchen Sink, 2 open/i });
      expect(within(sinkBtn).queryByTestId("region-label-reg_sink")).not.toBeInTheDocument();
      expect(within(sinkBtn).getByTestId("open-badge-reg_sink")).toHaveTextContent("2");

      // Zooming in >= 1.65x reveals compact component label
      const zoomInBtn = screen.getByRole("button", { name: "Zoom in" });
      fireEvent.click(zoomInBtn);
      fireEvent.click(zoomInBtn);
      fireEvent.click(zoomInBtn); // 1.25^3 = 1.95x
      const sinkLabel = within(sinkBtn).getByTestId("region-label-reg_sink");
      expect(sinkLabel).toHaveTextContent("Kitchen Sink");
      expect(sinkLabel).toHaveAttribute("data-label-kind", "component");

      // Focusing parent room also reveals its component label
      rerender(<BlueprintCanvas {...props} focus={{ kind: "room", regionId: "reg_kitchen" }} />);
      const focusedSinkBtn = screen.getByRole("button", { name: /Kitchen Sink, 2 open/i });
      expect(within(focusedSinkBtn).getByTestId("region-label-reg_sink")).toHaveTextContent(
        "Kitchen Sink",
      );
    });

    it("respects layer visibility flags", () => {
      renderCanvas({
        layers: {
          rooms: true,
          components: false,
          priorityTint: false,
          openWorkBadges: false,
        },
      });

      expect(screen.queryByRole("button", { name: /Kitchen Sink/i })).not.toBeInTheDocument();
      const kitchenBtn = screen.getByRole("button", { name: /Kitchen/i });
      expect(kitchenBtn).not.toHaveAttribute("data-priority");
      expect(within(kitchenBtn).queryByTestId("open-badge-reg_kitchen")).not.toBeInTheDocument();
    });
  });

  describe("AC-6 / AC-7 / AC-8 Focus visuals & reduced motion", () => {
    it("applies single-layer blur + wash on room focus and shows only that room's components", () => {
      const { container } = renderCanvas({
        focus: { kind: "room", regionId: "reg_kitchen" },
      });

      // Single blurred plan layer (never per-region SVG <filter>)
      expect(container.querySelectorAll("filter").length).toBe(0);
      expect(screen.getByTestId("focus-blur-layer")).toBeInTheDocument();
      expect(screen.getByTestId("focus-wash-layer")).toBeInTheDocument();

      // Kitchen Sink is inside Kitchen -> visible; Living Lamp is outside -> hidden
      expect(screen.getByRole("button", { name: /Kitchen Sink/i })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Living Lamp/i })).not.toBeInTheDocument();
    });

    it("applies wash without blur, pulsing outline, pinned label, and dashed parent room on component focus", () => {
      renderCanvas({
        focus: { kind: "component", regionId: "reg_sink" },
        reducedMotion: false,
      });

      expect(screen.queryByTestId("focus-blur-layer")).not.toBeInTheDocument();
      expect(screen.getByTestId("focus-wash-layer")).toBeInTheDocument();
      const sinkBtn = screen.getByRole("button", { name: /Kitchen Sink/i });
      expect(sinkBtn).toHaveAttribute("data-focused", "true");
      expect(sinkBtn).toHaveAttribute("data-pulsing", "true");
      expect(screen.getByTestId("pinned-component-label")).toHaveTextContent("Kitchen Sink");

      const parentKitchen = screen.getByRole("button", { name: /Kitchen, 120 open/i });
      expect(parentKitchen).toHaveAttribute("data-parent-dashed", "true");
    });

    it("disables pulsing when reducedMotion is true", () => {
      renderCanvas({
        focus: { kind: "component", regionId: "reg_sink" },
        reducedMotion: true,
      });

      const sinkBtn = screen.getByRole("button", { name: /Kitchen Sink/i });
      expect(sinkBtn).toHaveAttribute("data-pulsing", "false");
    });

    it("highlights all mapped regions on item focus", () => {
      renderCanvas({
        focus: {
          kind: "item",
          entityId: "task_plumbing",
          highlightedRegionIds: ["reg_kitchen", "reg_living"],
        },
      });

      expect(screen.getByTestId("focus-wash-layer")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Kitchen, 120 open/i })).toHaveAttribute(
        "data-focused",
        "true",
      );
      expect(screen.getByRole("button", { name: /Living Room/i })).toHaveAttribute(
        "data-focused",
        "true",
      );
      expect(screen.getByRole("button", { name: /Tiny Pantry/i })).toHaveAttribute(
        "data-focused",
        "false",
      );
    });

    it("disables focus veil in edit mode and renders editOverlaySlot", () => {
      const slotSpy = vi.fn(() => <div data-testid="edit-handles">Handles</div>);
      renderCanvas({
        mode: "edit",
        focus: { kind: "room", regionId: "reg_kitchen" },
        editOverlaySlot: slotSpy,
      });

      expect(screen.queryByTestId("focus-blur-layer")).not.toBeInTheDocument();
      expect(screen.queryByTestId("focus-wash-layer")).not.toBeInTheDocument();
      expect(screen.getByTestId("edit-handles")).toBeInTheDocument();
      expect(slotSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          planWidth: 1000,
          planHeight: 800,
          screenToNormalized: expect.any(Function),
        }),
      );
    });

    it("clears focus on empty plan click and Escape key", () => {
      const onClearFocus = vi.fn();
      renderCanvas({
        focus: { kind: "room", regionId: "reg_kitchen" },
        onClearFocus,
      });

      const canvas = screen.getByTestId("blueprint-canvas-viewport");
      // Click at (980, 780) which is outside every region polygon and 44px hit box
      fireEvent.click(canvas, { clientX: 980, clientY: 780 });
      expect(onClearFocus).toHaveBeenCalledTimes(1);

      fireEvent.keyDown(canvas, { key: "Escape" });
      expect(onClearFocus).toHaveBeenCalledTimes(2);
    });
  });

  describe("AC-12 Touch targets & overlap chooser", () => {
    it("opens a smallest-first overlap chooser when tapping where multiple region hit areas overlap and dismisses on Escape", () => {
      const onSelectRegion = vi.fn();
      renderCanvas({ onSelectRegion });

      const canvas = screen.getByTestId("blueprint-canvas-viewport");
      // Kitchen Sink is [0.15..0.20, 0.15..0.20] on 1000x800 => (150..200, 120..160), inside Kitchen!
      fireEvent.click(canvas, { clientX: 175, clientY: 140 });

      const chooser = screen.getByRole("menu", { name: /Choose region/i });
      const items = within(chooser).getAllByRole("menuitem");
      expect(items[0]).toHaveTextContent("Kitchen Sink");
      expect(items[1]).toHaveTextContent("Kitchen");
      expect(onSelectRegion).not.toHaveBeenCalled();

      // Dismiss via Escape (useDismissiblePopover)
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByRole("menu", { name: /Choose region/i })).not.toBeInTheDocument();

      // Reopen and select smallest candidate
      fireEvent.click(canvas, { clientX: 175, clientY: 140 });
      const reopened = screen.getByRole("menu", { name: /Choose region/i });
      fireEvent.click(within(reopened).getAllByRole("menuitem")[0] as HTMLElement);
      expect(onSelectRegion).toHaveBeenCalledWith("reg_sink");
      expect(screen.queryByRole("menu", { name: /Choose region/i })).not.toBeInTheDocument();
    });
  });

  describe("AC-14 Missing plan image", () => {
    it("renders placeholder with reason and actions while keeping regions interactive", () => {
      const onReuploadImage = vi.fn();
      const onImportImagesFromBackup = vi.fn();
      const onSelectRegion = vi.fn();
      renderCanvas({
        imageUrl: null,
        missingImageReason: "not_in_backup",
        onReuploadImage,
        onImportImagesFromBackup,
        onSelectRegion,
      });

      expect(screen.getByText("Plan image missing")).toBeInTheDocument();
      expect(screen.getByText("Not included in backup")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: /Re-upload image/i }));
      expect(onReuploadImage).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole("button", { name: /Import images from backup/i }));
      expect(onImportImagesFromBackup).toHaveBeenCalledTimes(1);

      // Regions still interactive
      const pantryBtn = screen.getByRole("button", { name: /Tiny Pantry, 3 open/i });
      fireEvent.keyDown(pantryBtn, { key: "Enter" });
      expect(onSelectRegion).toHaveBeenCalledWith("reg_pantry");
    });
  });

  describe("AC-15 Performance: single-rAF viewport engine with 0 React re-renders during gesture", () => {
    it("updates transform via rAF during pointer drag with ZERO React re-renders and commits on pointerup", () => {
      const rafCallbacks: FrameRequestCallback[] = [];
      vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      });
      vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

      const onViewportCommitted = vi.fn();
      renderCanvas({ onViewportCommitted });

      const viewport = screen.getByTestId("blueprint-canvas-viewport");
      const stage = screen.getByTestId("blueprint-canvas-stage");
      const initialRenderCount = Number(stage.getAttribute("data-render-count"));

      fireEvent.pointerDown(viewport, { pointerId: 1, clientX: 200, clientY: 200, button: 0 });
      for (let step = 1; step <= 8; step += 1) {
        fireEvent.pointerMove(viewport, {
          pointerId: 1,
          clientX: 200 + step * 10,
          clientY: 200 + step * 5,
        });
      }

      // Flush scheduled rAF
      act(() => {
        while (rafCallbacks.length > 0) {
          const cb = rafCallbacks.shift();
          cb?.(16);
        }
      });

      // ZERO React re-renders during drag gesture
      expect(Number(stage.getAttribute("data-render-count"))).toBe(initialRenderCount);
      expect(stage.style.transform).toMatch(/translate3d\(80px, 40px, 0(px)?\) scale\(1\)/);
      expect(onViewportCommitted).not.toHaveBeenCalled();

      // Commit once on gesture end
      fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 280, clientY: 240 });
      expect(onViewportCommitted).toHaveBeenCalledTimes(1);
      expect(onViewportCommitted).toHaveBeenCalledWith(
        expect.objectContaining({ tx: 80, ty: 40, scale: 1 }),
      );
    });

    it("updates transform via rAF during two-finger pinch with ZERO React re-renders until release", () => {
      const rafCallbacks: FrameRequestCallback[] = [];
      vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      });
      vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

      const onViewportCommitted = vi.fn();
      renderCanvas({ onViewportCommitted });

      const viewport = screen.getByTestId("blueprint-canvas-viewport");
      const stage = screen.getByTestId("blueprint-canvas-stage");
      const initialRenderCount = Number(stage.getAttribute("data-render-count"));

      fireEvent.pointerDown(viewport, { pointerId: 1, clientX: 400, clientY: 400, button: 0 });
      fireEvent.pointerDown(viewport, { pointerId: 2, clientX: 500, clientY: 400, button: 0 });
      fireEvent.pointerMove(viewport, { pointerId: 2, clientX: 600, clientY: 400 });

      act(() => {
        while (rafCallbacks.length > 0) {
          rafCallbacks.shift()?.(16);
        }
      });

      expect(Number(stage.getAttribute("data-render-count"))).toBe(initialRenderCount);
      expect(stage.style.transform).toMatch(/scale\(2\)/);
      expect(onViewportCommitted).not.toHaveBeenCalled();

      fireEvent.pointerUp(viewport, { pointerId: 2, clientX: 600, clientY: 400 });
      fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 400, clientY: 400 });
      expect(onViewportCommitted).toHaveBeenCalledTimes(1);
    });

    it("updates transform via rAF during wheel zoom with ZERO React re-renders until gesture settles", () => {
      vi.useFakeTimers();
      const rafCallbacks: FrameRequestCallback[] = [];
      vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      });
      vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

      const onViewportCommitted = vi.fn();
      renderCanvas({ onViewportCommitted });

      const viewport = screen.getByTestId("blueprint-canvas-viewport");
      const stage = screen.getByTestId("blueprint-canvas-stage");
      const initialRenderCount = Number(stage.getAttribute("data-render-count"));

      fireEvent.wheel(viewport, { deltaY: -120, clientX: 500, clientY: 400 });
      fireEvent.wheel(viewport, { deltaY: -120, clientX: 500, clientY: 400 });

      act(() => {
        while (rafCallbacks.length > 0) {
          rafCallbacks.shift()?.(16);
        }
      });

      expect(Number(stage.getAttribute("data-render-count"))).toBe(initialRenderCount);
      expect(stage.style.transform).toMatch(/scale\(1\./);
      expect(onViewportCommitted).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(onViewportCommitted).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });

    it("commits viewport changes from zoom +/- and fit toolbar buttons", () => {
      const onViewportCommitted = vi.fn();
      renderCanvas({ onViewportCommitted });

      fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
      fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
      fireEvent.click(screen.getByRole("button", { name: "Fit floor" }));

      expect(onViewportCommitted).toHaveBeenCalledTimes(3);
    });
  });

  describe("AC-16 Accessibility & keyboard navigation", () => {
    it("orders focusable regions in top-left to bottom-right reading order and supports keyboard pan/zoom/fit/select", () => {
      const onSelectRegion = vi.fn();
      const onViewportCommitted = vi.fn();
      renderCanvas({ onSelectRegion, onViewportCommitted });

      const regionButtons = screen
        .getAllByRole("button")
        .filter((el) => el.hasAttribute("data-region-id"));
      const orderedIds = regionButtons.map((el) => el.getAttribute("data-region-id"));
      // Top row (left to right): Tiny Pantry (y=0.06), Kitchen Sink (y=0.175), Living Lamp (y=0.175), Kitchen (y=0.25), Living Room (y=0.25), Hallway (y=0.725)
      expect(orderedIds[0]).toBe("reg_pantry");
      expect(orderedIds[orderedIds.length - 1]).toBe("reg_suggested");

      // Enter selects region
      fireEvent.keyDown(regionButtons[0] as HTMLElement, { key: "Enter" });
      expect(onSelectRegion).toHaveBeenCalledWith("reg_pantry");

      // Keyboard pan/zoom/fit
      const viewport = screen.getByTestId("blueprint-canvas-viewport");
      fireEvent.keyDown(viewport, { key: "ArrowRight" });
      fireEvent.keyDown(viewport, { key: "+" });
      fireEvent.keyDown(viewport, { key: "0" });
      expect(onViewportCommitted).toHaveBeenCalledTimes(3);
    });

    it("does not hijack keyboard shortcuts from inputs or canvas UI controls (Fix 9)", () => {
      const onClearFocus = vi.fn();
      const onViewportCommitted = vi.fn();
      renderCanvas({
        mode: "edit",
        onClearFocus,
        onViewportCommitted,
        editOverlaySlot: () => <input aria-label="Region title" type="text" />,
      });

      const input = screen.getByRole("textbox", { name: "Region title" });
      fireEvent.keyDown(input, { key: "ArrowRight" });
      fireEvent.keyDown(input, { key: "+" });
      fireEvent.keyDown(input, { key: "0" });
      fireEvent.keyDown(input, { key: "Escape" });

      expect(onViewportCommitted).not.toHaveBeenCalled();
      expect(onClearFocus).not.toHaveBeenCalled();
    });
  });

  describe("PR #117 Review Regressions (Fixes 1, 2, 3, 5, 6, 7, 8, 10)", () => {
    it("wraps room-focus blurred image in a dedicated blur wrapper and dims unfocused regions behind wash (Fixes 1 & 7)", () => {
      renderCanvas({
        focus: { kind: "room", regionId: "reg_kitchen" },
      });

      const blurWrapper = screen.getByTestId("focus-blur-layer");
      expect(blurWrapper.tagName.toLowerCase()).toBe("div");
      expect(blurWrapper.querySelector("img")).not.toBeNull();

      const wash = screen.getByTestId("focus-wash-layer");
      const unfocusedLiving = screen.getByRole("button", { name: /Living Room/i });
      const focusedKitchen = screen.getByRole("button", { name: /Kitchen, 120 open/i });
      const kitchenSink = screen.getByRole("button", { name: /Kitchen Sink/i });

      expect(unfocusedLiving).toHaveAttribute("data-dimmed", "true");
      expect(focusedKitchen).toHaveAttribute("data-dimmed", "false");
      expect(kitchenSink).toHaveAttribute("data-dimmed", "false");

      // Unfocused Living Room paints BEFORE wash; focused Kitchen & Kitchen Sink paint AFTER wash
      expect(
        unfocusedLiving.compareDocumentPosition(wash) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        wash.compareDocumentPosition(focusedKitchen) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        wash.compareDocumentPosition(kitchenSink) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("renders expanded hitArea rect only for small (< 44x44px) regions, not large rooms (Fix 2)", () => {
      renderCanvas();

      const largeKitchen = screen.getByRole("button", { name: /Kitchen, 120 open/i });
      const smallPantry = screen.getByRole("button", { name: /Tiny Pantry, 3 open/i });

      expect(largeKitchen.querySelector("rect[class*='hitArea']")).toBeNull();
      expect(smallPantry.querySelector("rect[class*='hitArea']")).not.toBeNull();
    });

    it("cleans up active drag and commits viewport when pointerup fires on window outside viewport (Fix 3)", () => {
      const onViewportCommitted = vi.fn();
      renderCanvas({ onViewportCommitted });

      const viewport = screen.getByTestId("blueprint-canvas-viewport");
      fireEvent.pointerDown(viewport, { pointerId: 7, clientX: 100, clientY: 100, button: 0 });
      fireEvent.pointerMove(viewport, { pointerId: 7, clientX: 160, clientY: 140 });
      // Release outside the viewport on window
      fireEvent.pointerUp(window, { pointerId: 7, clientX: 160, clientY: 140 });

      expect(onViewportCommitted).toHaveBeenCalledTimes(1);
      expect(onViewportCommitted).toHaveBeenCalledWith(expect.objectContaining({ tx: 60, ty: 40 }));

      // Subsequent move must NOT continue dragging
      fireEvent.pointerMove(viewport, { pointerId: 7, clientX: 300, clientY: 300 });
      expect(onViewportCommitted).toHaveBeenCalledTimes(1);
    });

    it("attaches non-passive wheel zoom calling preventDefault and ignores deltaY === 0 (Fix 5)", () => {
      vi.useFakeTimers();
      const onViewportCommitted = vi.fn();
      renderCanvas({ onViewportCommitted });

      const viewport = screen.getByTestId("blueprint-canvas-viewport");
      const zeroWheel = new WheelEvent("wheel", {
        deltaY: 0,
        clientX: 500,
        clientY: 400,
        cancelable: true,
      });
      viewport.dispatchEvent(zeroWheel);
      expect(zeroWheel.defaultPrevented).toBe(false);

      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(onViewportCommitted).not.toHaveBeenCalled();

      const zoomWheel = new WheelEvent("wheel", {
        deltaY: -120,
        clientX: 500,
        clientY: 400,
        cancelable: true,
      });
      viewport.dispatchEvent(zoomWheel);
      expect(zoomWheel.defaultPrevented).toBe(true);

      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(onViewportCommitted).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });

    it("preserves user pan/zoom across regions re-renders, identical fitInsets objects, and Explore->Edit toggle (Fix 6)", () => {
      const { rerender, props } = renderCanvas({
        fitInsets: { top: 20, bottom: 40 },
      });

      const viewport = screen.getByTestId("blueprint-canvas-viewport");
      const stage = screen.getByTestId("blueprint-canvas-stage");

      fireEvent.pointerDown(viewport, { pointerId: 1, clientX: 100, clientY: 100, button: 0 });
      fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 220, clientY: 180 });
      fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 220, clientY: 180 });

      const pannedTransform = stage.style.transform;

      // Re-render with cloned regions array, new fitInsets object with same values, and mode="edit"
      rerender(
        <BlueprintCanvas
          {...props}
          regions={[...SAMPLE_REGIONS]}
          fitInsets={{ top: 20, bottom: 40 }}
          mode="edit"
        />,
      );

      expect(stage.style.transform).toBe(pannedTransform);
    });

    it("selects the smallest confirmed enclosing room as dashed parent for component focus (Fix 8)", () => {
      const nestedRegions: readonly Region[] = [
        {
          id: "reg_outer",
          floor_id: "floor_ground",
          kind: "room",
          label: "Great Room",
          status: "confirmed",
          polygon: [
            [0.05, 0.05],
            [0.95, 0.05],
            [0.95, 0.95],
            [0.05, 0.95],
          ],
        },
        {
          id: "reg_suggested_nook",
          floor_id: "floor_ground",
          kind: "room",
          label: "Suggested Nook",
          status: "suggested",
          polygon: [
            [0.14, 0.14],
            [0.24, 0.14],
            [0.24, 0.24],
            [0.14, 0.24],
          ],
        },
        {
          id: "reg_alcove",
          floor_id: "floor_ground",
          kind: "room",
          label: "Kitchen Alcove",
          status: "confirmed",
          polygon: [
            [0.1, 0.1],
            [0.4, 0.1],
            [0.4, 0.4],
            [0.1, 0.4],
          ],
        },
        {
          id: "reg_sink_nested",
          floor_id: "floor_ground",
          kind: "component",
          label: "Alcove Sink",
          status: "confirmed",
          polygon: [
            [0.16, 0.16],
            [0.2, 0.16],
            [0.2, 0.2],
            [0.16, 0.2],
          ],
        },
      ];

      renderCanvas({
        regions: nestedRegions,
        focus: { kind: "component", regionId: "reg_sink_nested" },
      });

      expect(screen.getByRole("button", { name: /Kitchen Alcove/i })).toHaveAttribute(
        "data-parent-dashed",
        "true",
      );
      expect(screen.getByRole("button", { name: /Great Room/i })).toHaveAttribute(
        "data-parent-dashed",
        "false",
      );
      expect(screen.getByRole("button", { name: /Suggested Nook/i })).toHaveAttribute(
        "data-parent-dashed",
        "false",
      );
    });

    it("keeps invScale uncapped below 0.05 so labels remain >= 10px on very large plans (Fix 10)", () => {
      HTMLElement.prototype.getBoundingClientRect = function mockMobileRect() {
        return {
          left: 0,
          top: 0,
          width: 360,
          height: 800,
          right: 360,
          bottom: 800,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      };

      const hugeFloor: FloorPlan = {
        ...SAMPLE_FLOOR,
        media: { ...SAMPLE_FLOOR.media, width: 8192, height: 4096 },
      };

      renderCanvas({ floor: hugeFloor });

      // Scale is 360 / 8192 ≈ 0.043945 (< 0.05), so invScale ≈ 22.7555 (> 20)
      const kitchenLabel = screen.getByTestId("region-label-reg_kitchen");
      const match = kitchenLabel.getAttribute("transform")?.match(/scale\(([\d.]+)\)/);
      expect(match).not.toBeNull();
      expect(Number(match?.[1])).toBeGreaterThan(22);
    });
  });
});

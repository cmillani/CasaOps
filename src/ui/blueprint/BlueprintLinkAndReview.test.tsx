import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  addFloorPlan,
  type CasaOpsGraph,
  createDeliverable,
  createEmptyGraph,
  createFixture,
  createRegion,
  createSpace,
  createTask,
  isOk,
  type MutationContext,
} from "../../domain";
import { BlueprintLinkModeBar } from "./BlueprintLinkModeBar";
import { BlueprintReviewQueue } from "./BlueprintReviewQueue";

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

function buildLinkAndReviewGraph(): CasaOpsGraph {
  const ctx: MutationContext = { now: NOW };
  let graph = createEmptyGraph();

  graph = unwrap(
    createSpace(graph, { title: "Kitchen" }, { ...ctx, nextId: () => "sp_kitchen" }),
  ).graph;
  graph = unwrap(
    createSpace(graph, { title: "Utility Room" }, { ...ctx, nextId: () => "sp_utility" }),
  ).graph;

  graph = unwrap(
    addFloorPlan(
      graph,
      {
        label: "Ground Floor",
        order: 0,
        media: {
          id: "media_1",
          sha256: "b".repeat(64),
          mime: "image/png",
          width: 1000,
          height: 800,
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
    createFixture(
      graph,
      { title: "Dishwasher", kind: "appliance", space_id: "sp_kitchen" },
      { ...ctx, nextId: () => "fix_dw" },
    ),
  ).graph;

  graph = unwrap(
    createDeliverable(
      graph,
      { title: "Replace Dishwasher Pump", priority: "P1" },
      { ...ctx, nextId: () => "del_pump" },
    ),
  ).graph;
  graph = unwrap(
    createDeliverable(
      graph,
      { title: "Check Dishwasher Drain", priority: "P2" },
      { ...ctx, nextId: () => "del_drain" },
    ),
  ).graph;

  graph = unwrap(
    createTask(
      graph,
      { title: "Order pump seal", priority: "P1", execution_type: "purchase" },
      { ...ctx, nextId: () => "task_seal" },
    ),
  ).graph;

  // Suggested component inside Kitchen, suggested component outside rooms (needs_space), and needs_review room
  graph = {
    ...graph,
    regions: [
      ...graph.regions,
      {
        id: "reg_sugg_in_room",
        floor_id: "floor_1",
        kind: "component",
        label: "Microwave",
        polygon: [
          [0.1, 0.1],
          [0.2, 0.1],
          [0.2, 0.2],
          [0.1, 0.2],
        ],
        status: "suggested",
        confidence: 0.58,
      },
      {
        id: "reg_sugg_no_room",
        floor_id: "floor_1",
        kind: "component",
        label: "Water Heater",
        polygon: [
          [0.75, 0.75],
          [0.85, 0.75],
          [0.85, 0.85],
          [0.75, 0.85],
        ],
        status: "suggested",
        confidence: 0.41,
      },
      {
        id: "reg_needs_review",
        floor_id: "floor_1",
        kind: "room",
        label: "Utility Room",
        polygon: [
          [0.5, 0.05],
          [0.7, 0.05],
          [0.7, 0.3],
          [0.5, 0.3],
        ],
        status: "confirmed",
        needs_review: true,
        bound_entity_id: "sp_utility",
      },
    ],
  };

  return graph;
}

describe("BlueprintLinkModeBar (AC-9)", () => {
  it("shows picked item banner, surfaces inline errors, and exits on Cancel or Escape", () => {
    const graph = buildLinkAndReviewGraph();
    const onCancel = vi.fn();

    render(
      <BlueprintLinkModeBar
        graph={graph}
        pickedEntityId="task_seal"
        pendingPrompt={null}
        inlineError="Suggested regions must be confirmed before linking."
        onConfirmFulfills={vi.fn()}
        onConfirmCreateAndLink={vi.fn()}
        onConfirmLinkToRoom={vi.fn()}
        onDismissPrompt={vi.fn()}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByText(/Order pump seal/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/Suggested regions must be confirmed/);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("renders multi-select FULFILLS modal starting with nothing selected and showing disclosure", () => {
    const graph = buildLinkAndReviewGraph();
    const onConfirmFulfills = vi.fn();
    const onDismissPrompt = vi.fn();

    render(
      <BlueprintLinkModeBar
        graph={graph}
        pickedEntityId="task_seal"
        pendingPrompt={{
          kind: "choose_fulfills",
          fixtureId: "fix_dw",
          candidateDeliverableIds: ["del_pump", "del_drain"],
          disclosure: "Replace Dishwasher Pump stays open until this task is done",
        }}
        inlineError={null}
        onConfirmFulfills={onConfirmFulfills}
        onConfirmCreateAndLink={vi.fn()}
        onConfirmLinkToRoom={vi.fn()}
        onDismissPrompt={onDismissPrompt}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByText(/stays open until this task is done/i)).toBeInTheDocument();
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes).toHaveLength(2);
    for (const cb of checkboxes) {
      expect(cb).not.toBeChecked();
    }

    const confirmBtn = screen.getByRole("button", { name: /Link selected/i });
    expect(confirmBtn).toBeDisabled();

    const [firstCheckbox, secondCheckbox] = checkboxes;
    if (firstCheckbox === undefined || secondCheckbox === undefined) {
      throw new Error("Expected two checkboxes");
    }
    fireEvent.click(firstCheckbox);
    fireEvent.click(secondCheckbox);
    expect(confirmBtn).toBeEnabled();
    fireEvent.click(confirmBtn);
    expect(onConfirmFulfills).toHaveBeenCalledWith(["del_pump", "del_drain"]);

    // Escape dismisses open prompt rather than canceling the whole bar
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onDismissPrompt).toHaveBeenCalledTimes(1);
  });

  it("renders Track as work prompt with Create & link and Link to <Room> instead", () => {
    const graph = buildLinkAndReviewGraph();
    const onConfirmCreateAndLink = vi.fn();
    const onConfirmLinkToRoom = vi.fn();

    render(
      <BlueprintLinkModeBar
        graph={graph}
        pickedEntityId="task_seal"
        pendingPrompt={{
          kind: "prompt_create_or_room",
          fixtureId: "fix_dw",
          roomSpaceId: "sp_kitchen",
          suggestedTitle: "Order pump seal",
        }}
        inlineError={null}
        onConfirmFulfills={vi.fn()}
        onConfirmCreateAndLink={onConfirmCreateAndLink}
        onConfirmLinkToRoom={onConfirmLinkToRoom}
        onDismissPrompt={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByText(/Track as work on Dishwasher\?/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Create & link/i }));
    expect(onConfirmCreateAndLink).toHaveBeenCalledWith("Order pump seal");

    fireEvent.click(screen.getByRole("button", { name: /Link to Kitchen instead/i }));
    expect(onConfirmLinkToRoom).toHaveBeenCalledWith("sp_kitchen");
  });
});

describe("BlueprintReviewQueue (AC-11)", () => {
  it("shows plain explanations without raw confidence, supports sequential navigation, and Space picker for needs_space", () => {
    const graph = buildLinkAndReviewGraph();
    const reviewRegions = graph.regions.filter((r) => r.status === "suggested" || r.needs_review);
    const onFocusRegion = vi.fn();
    const onConfirmSuggested = vi.fn();
    const onRejectSuggested = vi.fn();
    const onKeepReviewed = vi.fn();
    const onDeleteReviewedRegion = vi.fn();
    const onOpenApplyDetection = vi.fn();
    const onDismissPlanReplacedBanner = vi.fn();

    const { rerender } = render(
      <BlueprintReviewQueue
        graph={graph}
        floorId="floor_1"
        reviewRegions={reviewRegions}
        activeRegionId="reg_sugg_in_room"
        planReplacedBannerCount={3}
        onDismissPlanReplacedBanner={onDismissPlanReplacedBanner}
        onOpenApplyDetection={onOpenApplyDetection}
        onFocusRegion={onFocusRegion}
        onConfirmSuggested={onConfirmSuggested}
        onRejectSuggested={onRejectSuggested}
        onKeepReviewed={onKeepReviewed}
        onEditRegion={vi.fn()}
        onDeleteReviewedRegion={onDeleteReviewedRegion}
        onAcceptAll={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Banner
    expect(screen.getByText(/Plan replaced — review 3 regions/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Apply detection file/i }));
    expect(onOpenApplyDetection).toHaveBeenCalledTimes(1);

    // Suggested item: no raw confidence, plain explanation
    expect(screen.getByText("Detected automatically — confirm it's right")).toBeInTheDocument();
    expect(screen.queryByText(/0\.58|58%/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Confirm$/i }));
    expect(onConfirmSuggested).toHaveBeenCalledWith("reg_sugg_in_room", "sp_kitchen");

    fireEvent.click(screen.getByRole("button", { name: /^Reject$/i }));
    expect(onRejectSuggested).toHaveBeenCalledWith("reg_sugg_in_room");

    // Next moves to needs_space component
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    expect(onFocusRegion).toHaveBeenCalledWith("reg_sugg_no_room");

    // Re-render focused on needs_space component: Confirm opens Space picker first
    rerender(
      <BlueprintReviewQueue
        graph={graph}
        floorId="floor_1"
        reviewRegions={reviewRegions}
        activeRegionId="reg_sugg_no_room"
        planReplacedBannerCount={0}
        onDismissPlanReplacedBanner={onDismissPlanReplacedBanner}
        onOpenApplyDetection={onOpenApplyDetection}
        onFocusRegion={onFocusRegion}
        onConfirmSuggested={onConfirmSuggested}
        onRejectSuggested={onRejectSuggested}
        onKeepReviewed={onKeepReviewed}
        onEditRegion={vi.fn()}
        onDeleteReviewedRegion={onDeleteReviewedRegion}
        onAcceptAll={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    onConfirmSuggested.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /^Confirm$/i }));
    expect(onConfirmSuggested).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Utility Room$/i }));
    expect(onConfirmSuggested).toHaveBeenCalledWith("reg_sugg_no_room", "sp_utility");

    // Re-render focused on needs_review confirmed region
    rerender(
      <BlueprintReviewQueue
        graph={graph}
        floorId="floor_1"
        reviewRegions={reviewRegions}
        activeRegionId="reg_needs_review"
        planReplacedBannerCount={0}
        onDismissPlanReplacedBanner={onDismissPlanReplacedBanner}
        onOpenApplyDetection={onOpenApplyDetection}
        onFocusRegion={onFocusRegion}
        onConfirmSuggested={onConfirmSuggested}
        onRejectSuggested={onRejectSuggested}
        onKeepReviewed={onKeepReviewed}
        onEditRegion={vi.fn()}
        onDeleteReviewedRegion={onDeleteReviewedRegion}
        onAcceptAll={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText("Plan changed — check this shape still fits.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Keep$/i }));
    expect(onKeepReviewed).toHaveBeenCalledWith("reg_needs_review");
    fireEvent.click(screen.getByRole("button", { name: /Delete region/i }));
    expect(onDeleteReviewedRegion).toHaveBeenCalledWith("reg_needs_review");
  });

  it("shows Accept all confirmation dialog stating count and skipped needs_space count", () => {
    const graph = buildLinkAndReviewGraph();
    const reviewRegions = graph.regions.filter((r) => r.status === "suggested" || r.needs_review);
    const onAcceptAll = vi.fn();

    render(
      <BlueprintReviewQueue
        graph={graph}
        floorId="floor_1"
        reviewRegions={reviewRegions}
        activeRegionId="reg_sugg_in_room"
        planReplacedBannerCount={0}
        onDismissPlanReplacedBanner={vi.fn()}
        onOpenApplyDetection={vi.fn()}
        onFocusRegion={vi.fn()}
        onConfirmSuggested={vi.fn()}
        onRejectSuggested={vi.fn()}
        onKeepReviewed={vi.fn()}
        onEditRegion={vi.fn()}
        onDeleteReviewedRegion={vi.fn()}
        onAcceptAll={onAcceptAll}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Accept all/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/1 need a room/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Confirm accept all/i }));
    expect(onAcceptAll).toHaveBeenCalledTimes(1);
  });

  it("dismisses Accept all and Space picker dialogs on Escape", () => {
    const graph = buildLinkAndReviewGraph();
    const reviewRegions = graph.regions.filter((r) => r.status === "suggested" || r.needs_review);

    render(
      <BlueprintReviewQueue
        graph={graph}
        floorId="floor_1"
        reviewRegions={reviewRegions}
        activeRegionId="reg_sugg_no_room"
        planReplacedBannerCount={0}
        onDismissPlanReplacedBanner={vi.fn()}
        onOpenApplyDetection={vi.fn()}
        onFocusRegion={vi.fn()}
        onConfirmSuggested={vi.fn()}
        onRejectSuggested={vi.fn()}
        onKeepReviewed={vi.fn()}
        onEditRegion={vi.fn()}
        onDeleteReviewedRegion={vi.fn()}
        onAcceptAll={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Open Accept all dialog and close via Escape
    fireEvent.click(screen.getByRole("button", { name: /Accept all/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Open Space picker dialog and close via Escape
    fireEvent.click(screen.getByRole("button", { name: /^Confirm$/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

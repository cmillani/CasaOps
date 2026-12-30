import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createEmptyGraph, createFixture, createSpace, type MutationContext } from "../../domain";
import {
  applyCaptureSuggestionToDraft,
  CaptureAiLabToggle,
  CaptureSmartSuggestions,
} from "./CaptureSmartSuggestions";
import { createInitialCaptureDraft } from "./quickCaptureLogic";

const CTX: MutationContext = { now: "2026-06-01T12:00:00Z", nextId: () => "aux_1" };

function buildMiniGraph() {
  let graph = createEmptyGraph();
  const kitchenRes = createSpace(graph, { id: "sp_kitchen", title: "Kitchen" }, CTX);
  if (!kitchenRes.ok) throw new Error("failed");
  graph = kitchenRes.value.graph;
  const fixtureRes = createFixture(
    graph,
    { id: "fx_dw", title: "Dishwasher", kind: "appliance", space_id: "sp_kitchen" },
    CTX,
  );
  if (!fixtureRes.ok) throw new Error("failed");
  return fixtureRes.value.graph;
}

describe("CaptureSmartSuggestions", () => {
  it("renders one-tap accept and dismiss suggestion chips and applies them to draft", async () => {
    const user = userEvent.setup();
    const graph = buildMiniGraph();
    const draft = {
      ...createInitialCaptureDraft({}, graph),
      title: "Fix dishwasher leak",
    };

    const onAccept = vi.fn();
    const onDismiss = vi.fn();

    render(
      <CaptureSmartSuggestions
        graph={graph}
        draft={draft}
        previewGraph={graph}
        draftEntityId="__draft__"
        dismissedKeys={new Set()}
        labOpen={false}
        onAcceptSuggestion={onAccept}
        onDismissSuggestion={onDismiss}
        onApplySampleTitle={vi.fn()}
      />,
    );

    const acceptBtn = screen.getByRole("button", { name: /Add suggested Location: Kitchen/i });
    await user.click(acceptBtn);
    expect(onAccept).toHaveBeenCalledTimes(1);
    const suggestion = onAccept.mock.calls[0]?.[0];
    const updatedDraft = applyCaptureSuggestionToDraft(draft, suggestion);
    expect(updatedDraft.spaceIds).toEqual(["sp_kitchen"]);

    const dismissBtn = screen.getByRole("button", {
      name: /Dismiss suggestion Location: Kitchen/i,
    });
    await user.click(dismissBtn);
    expect(onDismiss).toHaveBeenCalledWith("in_space:sp_kitchen");
  });

  it("exposes AI Lab toggle and switches between local LLM backends and sample prompts", async () => {
    const user = userEvent.setup();
    const graph = buildMiniGraph();
    const draft = createInitialCaptureDraft({}, graph);
    const onToggle = vi.fn();
    const onApplySampleTitle = vi.fn();

    render(
      <>
        <CaptureAiLabToggle open={true} onToggle={onToggle} />
        <CaptureSmartSuggestions
          graph={graph}
          draft={draft}
          previewGraph={graph}
          draftEntityId="__draft__"
          dismissedKeys={new Set()}
          labOpen={true}
          onAcceptSuggestion={vi.fn()}
          onDismissSuggestion={vi.fn()}
          onApplySampleTitle={onApplySampleTitle}
        />
      </>,
    );

    expect(screen.getByText("Local LLM Suggestion Lab")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "WebLLM (WebGPU)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Embeddings (ONNX)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Chrome AI" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ollama" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Semantic PT-BR" }));
    expect(onApplySampleTitle).toHaveBeenCalledWith("Consertar vazamento na pia do banheiro");

    await user.click(screen.getByRole("button", { name: /AI Lab/i }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});

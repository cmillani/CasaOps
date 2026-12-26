import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  addFulfills,
  addInBundle,
  addInSpace,
  addReferenceSpec,
  type CasaOpsGraph,
  createBundle,
  createDeliverable,
  createEmptyGraph,
  createSpace,
  createTask,
} from "../../domain";
import { createMockAppContext } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { RoomSpecsPreviewSheet } from "./RoomSpecsPreviewSheet";

const CTX_NOW = "2026-04-10T10:00:00Z";

function unwrap<T>(result: { readonly ok: true; readonly value: T } | { readonly ok: false }): T {
  if (!result.ok) {
    throw new Error("Expected domain fixture call to succeed");
  }
  return result.value;
}

function buildMultiRoomGraph(): CasaOpsGraph {
  let graph = createEmptyGraph();

  graph = unwrap(createSpace(graph, { id: "space_bath", title: "Bath 1" }, { now: CTX_NOW })).graph;
  graph = unwrap(
    createSpace(graph, { id: "space_garage", title: "Garage" }, { now: CTX_NOW }),
  ).graph;

  graph = unwrap(
    addReferenceSpec(
      graph,
      {
        id: "spec_bath_glass",
        entity_id: "space_bath",
        kind: "note",
        label: "Shower Glass",
        value: "142cm x 210cm, tempered 8mm",
      },
      { now: "2026-04-10T09:00:00Z" },
    ),
  ).graph;

  graph = unwrap(
    addReferenceSpec(
      graph,
      {
        id: "spec_bath_link",
        entity_id: "space_bath",
        kind: "link",
        label: "Glass Spec Sheet",
        value: "https://specs.example.com/bath-glass",
      },
      { now: "2026-04-10T09:05:00Z" },
    ),
  ).graph;

  graph = unwrap(
    addReferenceSpec(
      graph,
      {
        id: "spec_garage_door",
        entity_id: "space_garage",
        kind: "note",
        label: "Side Window",
        value: "80cm x 110cm frosted",
      },
      { now: "2026-04-10T09:10:00Z" },
    ),
  ).graph;

  // Deliverable in Bath 1 and Garage
  graph = unwrap(
    createDeliverable(
      graph,
      { id: "deliv_glazing", title: "Install Glazing", priority: "P1" },
      { now: CTX_NOW },
    ),
  ).graph;
  graph = unwrap(addInSpace(graph, "deliv_glazing", "space_bath")).graph;

  graph = unwrap(
    createDeliverable(
      graph,
      { id: "deliv_garage_win", title: "Garage Window", priority: "P2" },
      { now: CTX_NOW },
    ),
  ).graph;
  graph = unwrap(addInSpace(graph, "deliv_garage_win", "space_garage")).graph;

  // Bundle tying task to Garage deliverable
  graph = unwrap(
    createBundle(
      graph,
      { id: "bundle_glazing", title: "Glazing Combo", kind: "vendor_quote" },
      { now: CTX_NOW },
    ),
  ).graph;
  graph = unwrap(addInBundle(graph, "deliv_glazing", "bundle_glazing")).graph;
  graph = unwrap(addInBundle(graph, "deliv_garage_win", "bundle_glazing")).graph;

  // Room-agnostic task in bundle (tier 5: inherits Bath 1 and Garage via Glazing Combo)
  graph = unwrap(
    createTask(
      graph,
      {
        id: "task_quote",
        title: "Request glazing quotes",
        priority: "P1",
        execution_type: "outreach",
      },
      { now: CTX_NOW },
    ),
  ).graph;
  graph = unwrap(addInBundle(graph, "task_quote", "bundle_glazing")).graph;

  // Single-room task fulfilling Bath 1 deliverable
  graph = unwrap(
    createTask(
      graph,
      { id: "task_bath_only", title: "Measure shower", priority: "P1", execution_type: "diy" },
      { now: CTX_NOW },
    ),
  ).graph;
  graph = unwrap(addFulfills(graph, "task_bath_only", "deliv_glazing")).graph;

  return graph;
}

function renderSheet(ctx: CasaOpsAppContextValue) {
  return render(
    <CasaOpsAppContext.Provider value={ctx}>
      <RoomSpecsPreviewSheet />
    </CasaOpsAppContext.Provider>,
  );
}

describe("RoomSpecsPreviewSheet (AC-2)", () => {
  it("returns null when specsPreviewTarget is null", () => {
    const ctx = createMockAppContext({ specsPreviewTarget: null });
    const { container } = renderSheet(ctx);
    expect(container.firstChild).toBeNull();
  });

  it("groups multi-room task inherited specs with source hints, Copy, Copy with room & label, Copy all, and per-room Copy all", async () => {
    const user = userEvent.setup();
    const graph = buildMultiRoomGraph();
    const copyText = vi.fn(async () => true);
    const ctx = createMockAppContext({
      graph,
      copyText,
      specsPreviewTarget: { entityType: "task", entityId: "task_quote" },
    });

    renderSheet(ctx);

    const dialog = screen.getByRole("dialog", { name: /Room Specs Preview/i });
    expect(dialog).toHaveAttribute("aria-modal", "true");

    // Both rooms displayed with bundle source hint
    expect(screen.getByText("Bath 1")).toBeInTheDocument();
    expect(screen.getByText("Garage")).toBeInTheDocument();
    expect(screen.getAllByText(/via Glazing Combo/i).length).toBe(2);

    // Safe external link rendered
    const externalLink = screen.getByRole("link", { name: "https://specs.example.com/bath-glass" });
    expect(externalLink).toHaveAttribute("target", "_blank");
    expect(externalLink).toHaveAttribute("rel", "noopener noreferrer");

    // Sheet-header Copy all formats all rooms
    await user.click(screen.getByRole("button", { name: /^Copy all$/i }));
    expect(copyText).toHaveBeenCalledWith(
      "Bath 1\n- Shower Glass: 142cm x 210cm, tempered 8mm\n\nGarage\n- Side Window: 80cm x 110cm frosted",
    );

    // Per-room Copy all (<Space>) shown because >= 2 rooms exist
    await user.click(screen.getByRole("button", { name: /Copy all \(Garage\)/i }));
    expect(copyText).toHaveBeenLastCalledWith("Garage\n- Side Window: 80cm x 110cm frosted");

    // 1-tap Copy & Copy with room & label
    const bathSection = screen.getByRole("region", { name: /Bath 1/i });
    await user.click(within(bathSection).getByRole("button", { name: /^Copy$/i }));
    expect(copyText).toHaveBeenLastCalledWith("142cm x 210cm, tempered 8mm");

    await user.click(within(bathSection).getByRole("button", { name: /Copy with room & label/i }));
    expect(copyText).toHaveBeenLastCalledWith("Bath 1 — Shower Glass: 142cm x 210cm, tempered 8mm");
  });

  it("omits per-room Copy all when only 1 room appears and shows deliverable direct space specs", () => {
    const graph = buildMultiRoomGraph();
    const ctx = createMockAppContext({
      graph,
      specsPreviewTarget: { entityType: "deliverable", entityId: "deliv_glazing" },
    });

    renderSheet(ctx);

    expect(screen.getByText("Bath 1")).toBeInTheDocument();
    expect(screen.getByText("Shower Glass")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Copy all$/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Copy all \(Bath 1\)/i })).not.toBeInTheDocument();
  });

  it("opens source Space Detail and closes sheet when clicking Open <Space>", async () => {
    const user = userEvent.setup();
    const graph = buildMultiRoomGraph();
    const pushInspectEntity = vi.fn();
    const inspectEntity = vi.fn();
    const closeSpecsPreview = vi.fn();

    const ctx = createMockAppContext({
      graph,
      drawerStack: ["task_bath_only"],
      pushInspectEntity,
      inspectEntity,
      closeSpecsPreview,
      specsPreviewTarget: { entityType: "task", entityId: "task_bath_only" },
    });

    renderSheet(ctx);

    await user.click(screen.getByRole("button", { name: /Open Bath 1/i }));

    expect(pushInspectEntity).toHaveBeenCalledWith("space_bath");
    expect(closeSpecsPreview).toHaveBeenCalledTimes(1);
  });

  it("uses inspectEntity when drawerStack is empty and dismisses on Escape", async () => {
    const user = userEvent.setup();
    const graph = buildMultiRoomGraph();
    const inspectEntity = vi.fn();
    const closeSpecsPreview = vi.fn();

    const ctx = createMockAppContext({
      graph,
      drawerStack: [],
      inspectEntity,
      closeSpecsPreview,
      specsPreviewTarget: { entityType: "task", entityId: "task_bath_only" },
    });

    renderSheet(ctx);

    await user.keyboard("{Escape}");
    expect(closeSpecsPreview).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Open Bath 1/i }));
    expect(inspectEntity).toHaveBeenCalledWith("space_bath");
  });

  it("traps focus inside the dialog when pressing Tab and Shift+Tab", async () => {
    const user = userEvent.setup();
    const graph = buildMultiRoomGraph();
    const ctx = createMockAppContext({
      graph,
      specsPreviewTarget: { entityType: "deliverable", entityId: "deliv_glazing" },
    });

    renderSheet(ctx);

    const dialog = screen.getByRole("dialog");
    const focusables = dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    expect(focusables.length).toBeGreaterThan(1);

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (first === undefined || last === undefined) {
      throw new Error("Expected focusable elements in dialog");
    }
    last.focus();
    expect(document.activeElement).toBe(last);

    await user.tab();
    expect(document.activeElement).toBe(first);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(last);
  });

  it("displays fulfilled deliverable and parent task source hints and handles empty specs gracefully", () => {
    let graph = buildMultiRoomGraph();
    // Create parent task in Bath 1 with child task inheriting via parent_task
    graph = unwrap(
      createTask(
        graph,
        { id: "task_parent", title: "Bathroom Prep", priority: "P1", execution_type: "diy" },
        { now: CTX_NOW },
      ),
    ).graph;
    graph = unwrap(addInSpace(graph, "task_parent", "space_bath")).graph;
    graph = unwrap(
      createTask(
        graph,
        {
          id: "task_child",
          title: "Tape corners",
          priority: "P2",
          execution_type: "diy",
          parent_id: "task_parent",
        },
        { now: CTX_NOW },
      ),
    ).graph;

    const { rerender } = renderSheet(
      createMockAppContext({
        graph,
        specsPreviewTarget: { entityType: "task", entityId: "task_child" },
      }),
    );

    expect(screen.getByText(/via Bathroom Prep/i)).toBeInTheDocument();

    // Deliverable with no specs shows empty state
    graph = unwrap(
      createDeliverable(
        graph,
        { id: "deliv_empty", title: "Unassigned Outcome", priority: "P3" },
        { now: CTX_NOW },
      ),
    ).graph;

    rerender(
      <CasaOpsAppContext.Provider
        value={createMockAppContext({
          graph,
          specsPreviewTarget: { entityType: "deliverable", entityId: "deliv_empty" },
        })}
      >
        <RoomSpecsPreviewSheet />
      </CasaOpsAppContext.Provider>,
    );

    expect(
      screen.getByText(/No pinned reference specs found for this item\./i),
    ).toBeInTheDocument();
  });
});

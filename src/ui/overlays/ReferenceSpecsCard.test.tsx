import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  addReferenceSpec,
  type CasaOpsGraph,
  createEmptyGraph,
  createSpace,
  type ReferenceSpec,
} from "../../domain";
import { createMockAppContext } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { ReferenceSpecsCard } from "./ReferenceSpecsCard";

const CTX_NOW = "2026-04-10T10:00:00Z";

function unwrap<T>(result: { readonly ok: true; readonly value: T } | { readonly ok: false }): T {
  if (!result.ok) {
    throw new Error("Expected domain fixture call to succeed");
  }
  return result.value;
}

function buildSpaceGraph(specs: readonly ReferenceSpec[] = []): {
  readonly graph: CasaOpsGraph;
  readonly spaceId: string;
} {
  let graph = createEmptyGraph();
  const spaceOut = unwrap(
    createSpace(
      graph,
      { id: "space_bath_1", title: "Bath 1", description: "Primary bath" },
      { now: CTX_NOW },
    ),
  );
  graph = spaceOut.graph;
  if (specs.length > 0) {
    graph = {
      ...graph,
      reference_specs: [...specs],
    };
  }
  return { graph, spaceId: spaceOut.entity.id };
}

function renderCard(
  ctx: CasaOpsAppContextValue,
  spaceId: string,
  onDirtyChange?: (isDirty: boolean) => void,
) {
  return render(
    <CasaOpsAppContext.Provider value={ctx}>
      <ReferenceSpecsCard spaceId={spaceId} onDirtyChange={onDirtyChange} />
    </CasaOpsAppContext.Provider>,
  );
}

describe("ReferenceSpecsCard (AC-2)", () => {
  it("returns null when the space does not exist", () => {
    const ctx = createMockAppContext();
    const { container } = renderCard(ctx, "space_missing");
    expect(container.firstChild).toBeNull();
  });

  it("renders calm empty state without Copy all when there are no specs", () => {
    const { graph, spaceId } = buildSpaceGraph();
    const ctx = createMockAppContext({ graph });

    renderCard(ctx, spaceId);

    expect(screen.getByText("Pinned Reference Specs & Links (0)")).toBeInTheDocument();
    expect(
      screen.getByText(
        /Pin room dimensions, paint codes, circuit maps, or external links here so every task in this room can preview them without duplicating notes\./i,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Copy all/i })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /\+ Add Spec/i }).length).toBeGreaterThanOrEqual(
      1,
    );
  });

  it("orders specs by created_at ascending and copies all plain-text notes via Copy all", async () => {
    const user = userEvent.setup();
    const specs: ReferenceSpec[] = [
      {
        id: "spec_late",
        entity_id: "space_bath_1",
        kind: "note",
        label: "Paint Code",
        value: "SW 7005 Pure White",
        created_at: "2026-04-10T12:00:00Z",
        updated_at: "2026-04-10T12:00:00Z",
      },
      {
        id: "spec_link",
        entity_id: "space_bath_1",
        kind: "link",
        label: "Tile Spec Sheet",
        value: "https://specs.example.com/bath-tile",
        created_at: "2026-04-10T11:00:00Z",
        updated_at: "2026-04-10T11:00:00Z",
      },
      {
        id: "spec_early",
        entity_id: "space_bath_1",
        kind: "note",
        label: "Shower Glass",
        value: "142cm x 210cm\ntempered 8mm",
        created_at: "2026-04-10T09:00:00Z",
        updated_at: "2026-04-10T09:00:00Z",
      },
    ];
    const { graph, spaceId } = buildSpaceGraph(specs);
    const copyText = vi.fn(async () => true);
    const ctx = createMockAppContext({ graph, copyText });

    renderCard(ctx, spaceId);

    expect(screen.getByText("Pinned Reference Specs & Links (3)")).toBeInTheDocument();

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(3);
    const [firstItem, secondItem, thirdItem] = items;
    if (firstItem === undefined || secondItem === undefined || thirdItem === undefined) {
      throw new Error("Expected 3 spec rows");
    }
    expect(within(firstItem).getByText("Shower Glass")).toBeInTheDocument();
    expect(within(secondItem).getByText("Tile Spec Sheet")).toBeInTheDocument();
    expect(within(thirdItem).getByText("Paint Code")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Copy all$/i }));

    expect(copyText).toHaveBeenCalledWith(
      "Bath 1\n- Shower Glass: 142cm x 210cm\ntempered 8mm\n- Paint Code: SW 7005 Pure White",
    );
    expect(await screen.findByText(/Copied all/i)).toBeInTheDocument();
  });

  it("hides Copy all when only link specs exist and renders safe links only for valid http(s) URLs", async () => {
    const user = userEvent.setup();
    const specs: ReferenceSpec[] = [
      {
        id: "spec_valid_link",
        entity_id: "space_bath_1",
        kind: "link",
        label: "Vendor Sheet",
        value: "https://vendor.example.com/sheet",
        created_at: "2026-04-10T09:00:00Z",
        updated_at: "2026-04-10T09:00:00Z",
      },
      {
        id: "spec_unsafe_link",
        entity_id: "space_bath_1",
        kind: "link",
        label: "Unsafe Legacy Link",
        value: "javascript:alert(1)",
        created_at: "2026-04-10T10:00:00Z",
        updated_at: "2026-04-10T10:00:00Z",
      },
    ];
    const { graph, spaceId } = buildSpaceGraph(specs);
    const copyText = vi.fn(async () => true);
    const ctx = createMockAppContext({ graph, copyText });

    renderCard(ctx, spaceId);

    expect(screen.queryByRole("button", { name: /Copy all/i })).not.toBeInTheDocument();

    const validAnchor = screen.getByRole("link", { name: "https://vendor.example.com/sheet" });
    expect(validAnchor).toHaveAttribute("href", "https://vendor.example.com/sheet");
    expect(validAnchor).toHaveAttribute("target", "_blank");
    expect(validAnchor).toHaveAttribute("rel", "noopener noreferrer");

    expect(screen.queryByRole("link", { name: /javascript:alert/i })).not.toBeInTheDocument();
    expect(screen.getByText("javascript:alert(1)")).toBeInTheDocument();

    const [firstCopyUrl] = screen.getAllByRole("button", { name: /^Copy URL$/i });
    if (firstCopyUrl === undefined) {
      throw new Error("Expected Copy URL button");
    }
    await user.click(firstCopyUrl);
    expect(copyText).toHaveBeenCalledWith("https://vendor.example.com/sheet");
  });

  it("supports 1-tap Copy, overflow Copy with room & label, and inline-confirmed Delete", async () => {
    const user = userEvent.setup();
    const { graph: baseGraph, spaceId } = buildSpaceGraph();
    const added = unwrap(
      addReferenceSpec(
        baseGraph,
        {
          id: "spec_1",
          entity_id: spaceId,
          kind: "note",
          label: "Breaker Box",
          value: "Circuit #14 (20A GFCI)",
        },
        { now: CTX_NOW },
      ),
    );
    const copyText = vi.fn(async () => true);
    const removeSpaceSpec = vi.fn(async () => true);
    const ctx = createMockAppContext({
      graph: added.graph,
      copyText,
      removeSpaceSpec,
    });

    renderCard(ctx, spaceId);

    // 1-tap Copy
    await user.click(screen.getByRole("button", { name: /^Copy$/i }));
    expect(copyText).toHaveBeenCalledWith("Circuit #14 (20A GFCI)");
    expect(await screen.findByText(/^Copied$/i)).toBeInTheDocument();

    // No unconfirmed Delete button visible next to Copy
    expect(screen.queryByRole("button", { name: /^Delete$/i })).not.toBeInTheDocument();

    // Open row overflow menu -> Copy with room & label
    await user.click(screen.getByRole("button", { name: /More actions for Breaker Box/i }));
    await user.click(screen.getByRole("menuitem", { name: /Copy with room & label/i }));
    expect(copyText).toHaveBeenLastCalledWith("Bath 1 — Breaker Box: Circuit #14 (20A GFCI)");

    // Open row overflow menu -> Delete -> inline confirmation Cancel then Confirm
    await user.click(screen.getByRole("button", { name: /More actions for Breaker Box/i }));
    await user.click(screen.getByRole("menuitem", { name: /^Delete$/i }));

    expect(screen.getByText(/Confirm delete\?/i)).toBeInTheDocument();
    expect(removeSpaceSpec).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /^Cancel$/i }));
    expect(screen.queryByText(/Confirm delete\?/i)).not.toBeInTheDocument();
    expect(removeSpaceSpec).not.toHaveBeenCalled();

    // Confirm delete
    await user.click(screen.getByRole("button", { name: /More actions for Breaker Box/i }));
    await user.click(screen.getByRole("menuitem", { name: /^Delete$/i }));
    await user.click(screen.getByRole("button", { name: /^Delete$/i }));

    await waitFor(() => {
      expect(removeSpaceSpec).toHaveBeenCalledWith("spec_1");
    });
  });

  it("preserves typed label and value across Text/Link toggle, uses text+inputMode=url, and offers 1-tap Add https:// quick-fix", async () => {
    const user = userEvent.setup();
    const { graph, spaceId } = buildSpaceGraph();
    const addSpaceSpec = vi.fn(async () => true);
    const onDirtyChange = vi.fn();
    const ctx = createMockAppContext({ graph, addSpaceSpec });

    renderCard(ctx, spaceId, onDirtyChange);

    const [addSpecButton] = screen.getAllByRole("button", { name: /\+ Add Spec/i });
    if (addSpecButton === undefined) {
      throw new Error("Expected + Add Spec button");
    }
    await user.click(addSpecButton);

    const labelInput = screen.getByLabelText(/^Label$/i);
    const noteTextarea = screen.getByLabelText(/^Value$/i);
    await user.type(labelInput, "Fixture Catalog");
    await user.type(noteTextarea, "www.example.com/fixtures");

    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    // Toggle to External Link: preserves label & value
    await user.click(screen.getByRole("button", { name: /External Link/i }));

    const urlInput = screen.getByLabelText(/^URL$/i);
    expect(urlInput).toHaveAttribute("type", "text");
    expect(urlInput).toHaveAttribute("inputmode", "url");
    expect(screen.getByLabelText(/^Label$/i)).toHaveValue("Fixture Catalog");
    expect(urlInput).toHaveValue("www.example.com/fixtures");

    // 1-tap Add https:// quick-fix
    const quickFixBtn = screen.getByRole("button", { name: /Add https:\/\//i });
    await user.click(quickFixBtn);
    expect(urlInput).toHaveValue("https://www.example.com/fixtures");
    expect(screen.queryByRole("button", { name: /Add https:\/\//i })).not.toBeInTheDocument();

    // Toggle back to Text / Measurement and back to External Link to confirm preservation both ways
    await user.click(screen.getByRole("button", { name: /Text \/ Measurement/i }));
    expect(screen.getByLabelText(/^Value$/i)).toHaveValue("https://www.example.com/fixtures");
    await user.click(screen.getByRole("button", { name: /External Link/i }));

    // Save
    await user.click(screen.getByRole("button", { name: /^Save$/i }));

    await waitFor(() => {
      expect(addSpaceSpec).toHaveBeenCalledWith(spaceId, {
        kind: "link",
        label: "Fixture Catalog",
        value: "https://www.example.com/fixtures",
      });
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it("shows plain-English inline validation errors for blank fields or invalid URLs", async () => {
    const user = userEvent.setup();
    const { graph, spaceId } = buildSpaceGraph();
    const addSpaceSpec = vi.fn(async () => true);
    const ctx = createMockAppContext({ graph, addSpaceSpec });

    renderCard(ctx, spaceId);

    const [addSpecButton] = screen.getAllByRole("button", { name: /\+ Add Spec/i });
    if (addSpecButton === undefined) {
      throw new Error("Expected + Add Spec button");
    }
    await user.click(addSpecButton);
    await user.click(screen.getByRole("button", { name: /^Save$/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/label/i);
    expect(addSpaceSpec).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText(/^Label$/i), "Broken Link");
    await user.click(screen.getByRole("button", { name: /External Link/i }));
    await user.type(screen.getByLabelText(/^URL$/i), "ftp://invalid.example.com");
    await user.click(screen.getByRole("button", { name: /^Save$/i }));

    expect(screen.getByRole("alert")).toHaveTextContent(/http:\/\/ or https:\/\//i);
    expect(addSpaceSpec).not.toHaveBeenCalled();
  });

  it("guards dirty edit drafts against multi-tab remote updates and remote deletion", async () => {
    const user = userEvent.setup();
    const initialSpec: ReferenceSpec = {
      id: "spec_dim",
      entity_id: "space_bath_1",
      kind: "note",
      label: "Vanity Width",
      value: "90cm",
      created_at: "2026-04-10T09:00:00Z",
      updated_at: "2026-04-10T09:00:00Z",
    };
    const { graph: initialGraph, spaceId } = buildSpaceGraph([initialSpec]);
    const updateSpaceSpec = vi.fn(async () => true);
    const addSpaceSpec = vi.fn(async () => true);
    const onDirtyChange = vi.fn();
    const initialCtx = createMockAppContext({
      graph: initialGraph,
      updateSpaceSpec,
      addSpaceSpec,
    });

    const { rerender } = renderCard(initialCtx, spaceId, onDirtyChange);

    // Enter edit mode and modify draft
    await user.click(screen.getByRole("button", { name: /More actions for Vanity Width/i }));
    await user.click(screen.getByRole("menuitem", { name: /^Edit$/i }));

    const valueField = screen.getByLabelText(/^Value$/i);
    fireEvent.change(valueField, { target: { value: "92cm local draft" } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    // Simulate remote tab update (SNAPSHOT_UPDATED)
    const remoteUpdatedGraph: CasaOpsGraph = {
      ...initialGraph,
      reference_specs: [
        {
          ...initialSpec,
          value: "95cm remote update",
          updated_at: "2026-04-10T10:30:00Z",
        },
      ],
    };
    const updatedCtx = createMockAppContext({
      graph: remoteUpdatedGraph,
      updateSpaceSpec,
      addSpaceSpec,
    });

    rerender(
      <CasaOpsAppContext.Provider value={updatedCtx}>
        <ReferenceSpecsCard spaceId={spaceId} onDirtyChange={onDirtyChange} />
      </CasaOpsAppContext.Provider>,
    );

    // Draft must be preserved and conflict warning shown
    expect(screen.getByLabelText(/^Value$/i)).toHaveValue("92cm local draft");
    expect(screen.getByText(/updated in another tab/i)).toBeInTheDocument();

    // Clicking Discard & Load Latest reloads remote value
    await user.click(screen.getByRole("button", { name: /Discard & Load Latest/i }));
    expect(screen.getByLabelText(/^Value$/i)).toHaveValue("95cm remote update");
    expect(screen.queryByText(/updated in another tab/i)).not.toBeInTheDocument();

    // Now modify again and simulate remote deletion
    fireEvent.change(screen.getByLabelText(/^Value$/i), { target: { value: "96cm unsaved" } });
    const deletedGraph: CasaOpsGraph = {
      ...remoteUpdatedGraph,
      reference_specs: [],
    };
    const deletedCtx = createMockAppContext({
      graph: deletedGraph,
      updateSpaceSpec,
      addSpaceSpec,
    });

    rerender(
      <CasaOpsAppContext.Provider value={deletedCtx}>
        <ReferenceSpecsCard spaceId={spaceId} onDirtyChange={onDirtyChange} />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText(/deleted in another tab/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Save as new spec/i }));

    await waitFor(() => {
      expect(addSpaceSpec).toHaveBeenCalledWith(spaceId, {
        kind: "note",
        label: "Vanity Width",
        value: "96cm unsaved",
      });
    });
  });

  it("saves edited specs via updateSpaceSpec and silently refreshes clean edit forms on remote updates", async () => {
    const user = userEvent.setup();
    const initialSpec: ReferenceSpec = {
      id: "spec_tile",
      entity_id: "space_bath_1",
      kind: "note",
      label: "Tile Batch",
      value: "Lot 42",
      created_at: "2026-04-10T09:00:00Z",
      updated_at: "2026-04-10T09:00:00Z",
    };
    const { graph: initialGraph, spaceId } = buildSpaceGraph([initialSpec]);
    const updateSpaceSpec = vi.fn(async () => true);
    const ctx = createMockAppContext({ graph: initialGraph, updateSpaceSpec });

    const { rerender } = renderCard(ctx, spaceId);

    await user.click(screen.getByRole("button", { name: /More actions for Tile Batch/i }));
    await user.click(screen.getByRole("menuitem", { name: /^Edit$/i }));

    // Remote update while form is clean (not dirty) auto-syncs without conflict banner
    const refreshedGraph: CasaOpsGraph = {
      ...initialGraph,
      reference_specs: [
        {
          ...initialSpec,
          value: "Lot 43",
          updated_at: "2026-04-10T10:00:00Z",
        },
      ],
    };
    rerender(
      <CasaOpsAppContext.Provider
        value={createMockAppContext({ graph: refreshedGraph, updateSpaceSpec })}
      >
        <ReferenceSpecsCard spaceId={spaceId} />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByLabelText(/^Value$/i)).toHaveValue("Lot 43");
    expect(screen.queryByText(/updated in another tab/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^Value$/i), { target: { value: "Lot 44" } });
    await user.click(screen.getByRole("button", { name: /^Save$/i }));

    await waitFor(() => {
      expect(updateSpaceSpec).toHaveBeenCalledWith("spec_tile", {
        kind: "note",
        label: "Tile Batch",
        value: "Lot 44",
      });
    });
  });
});

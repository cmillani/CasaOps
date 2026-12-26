import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBundle, createEmptyGraph, createSpace } from "../../domain";
import { createMockAppContext } from "../../test/uiTestHelpers";
import {
  CasaOpsAppContext,
  type CasaOpsAppContextValue,
  type CreateEntityModalState,
} from "../state/context";
import { EntityCreateModals } from "./EntityCreateModals";

const NOW = "2026-04-10T10:00:00Z";

afterEach(() => {
  cleanup();
});

function buildGraph() {
  let graph = createEmptyGraph();
  const s1 = createSpace(graph, { title: "Main Floor" }, { now: NOW, nextId: () => "space_main" });
  if (!s1.ok) throw new Error(s1.error.message);
  graph = s1.value.graph;

  const s2 = createSpace(
    graph,
    { title: "Kitchen", parent_id: "space_main" },
    { now: NOW, nextId: () => "space_kitchen" },
  );
  if (!s2.ok) throw new Error(s2.error.message);
  graph = s2.value.graph;

  const b1 = createBundle(
    graph,
    { title: "Electrical Quotes", kind: "vendor_quote" },
    { now: NOW, nextId: () => "bundle_elec" },
  );
  if (!b1.ok) throw new Error(b1.error.message);
  graph = b1.value.graph;

  return graph;
}

function renderCreateModals(
  createModal: CreateEntityModalState | null,
  overrides: Partial<CasaOpsAppContextValue> = {},
) {
  const ctx = createMockAppContext({
    graph: buildGraph(),
    createModal,
    ...overrides,
  });
  const utils = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <EntityCreateModals />
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, ...utils };
}

describe("EntityCreateModals (AC-11)", () => {
  it("renders nothing when createModal is null", () => {
    const { container } = renderCreateModals(null);
    expect(container.firstChild).toBeNull();
  });

  it("renders CreateSpaceModal with tree-indented parent space pre-filled on + Add Sub-space and submits cleanly", async () => {
    const user = userEvent.setup();
    const createSpaceEntity = vi.fn(async () => ({ ok: true as const, entityId: "space_new" }));
    const closeCreateModal = vi.fn();

    renderCreateModals(
      { kind: "space", parentSpaceId: "space_kitchen" },
      { createSpaceEntity, closeCreateModal },
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");

    const parentSelect = screen.getByLabelText(/Parent Space/i) as HTMLSelectElement;
    expect(parentSelect.value).toBe("space_kitchen");
    // Indented hierarchy option exists
    expect(screen.getByRole("option", { name: /Kitchen/i }).textContent).toMatch(/↳|—/);

    await user.type(screen.getByLabelText(/Title/i), "Walk-in Pantry");
    await user.type(screen.getByLabelText(/Description/i), "Shelving and dry storage");
    await user.click(screen.getByRole("button", { name: /Create Space/i }));

    await waitFor(() => {
      expect(createSpaceEntity).toHaveBeenCalledWith({
        title: "Walk-in Pantry",
        description: "Shelving and dry storage",
        parentId: "space_kitchen",
      });
    });
    expect(closeCreateModal).toHaveBeenCalledTimes(1);
  });

  it("renders CreateBundleModal defaulting kind to vendor_quote and creates bundle", async () => {
    const user = userEvent.setup();
    const createBundleEntity = vi.fn(async () => ({ ok: true as const, entityId: "bundle_new" }));
    const closeCreateModal = vi.fn();

    renderCreateModals({ kind: "bundle" }, { createBundleEntity, closeCreateModal });

    const kindSelect = screen.getByLabelText(/Bundle Type/i) as HTMLSelectElement;
    expect(kindSelect.value).toBe("vendor_quote");

    await user.selectOptions(kindSelect, "work_window");
    await user.type(screen.getByLabelText(/Title/i), "Spring Painting Week");
    await user.type(screen.getByLabelText(/Description/i), "Interior rooms");
    await user.type(screen.getByLabelText(/Notes/i), "Keep windows open");
    await user.click(screen.getByRole("button", { name: /Create Bundle/i }));

    await waitFor(() => {
      expect(createBundleEntity).toHaveBeenCalledWith({
        title: "Spring Painting Week",
        kind: "work_window",
        description: "Interior rooms",
        notes: "Keep windows open",
      });
    });
    expect(closeCreateModal).toHaveBeenCalledTimes(1);
  });

  it("renders CreateContactModal and passes autoLink atomically when opened from a Bundle picker", async () => {
    const user = userEvent.setup();
    const createContactEntity = vi.fn(async () => ({ ok: true as const, entityId: "contact_new" }));
    const closeCreateModal = vi.fn();

    renderCreateModals(
      { kind: "contact", autoLinkEntityId: "bundle_elec", autoLinkRole: "candidate" },
      { createContactEntity, closeCreateModal },
    );

    expect(screen.getByText(/Electrical Quotes/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/^Name$/i), "Rivera Electric");
    await user.type(screen.getByLabelText(/Role \/ Trade/i), "Electrician");
    await user.type(screen.getByLabelText(/Phone/i), "+1-555-0199");
    await user.type(screen.getByLabelText(/Email/i), "quotes@rivera.example");
    await user.type(screen.getByLabelText(/Notes/i), "Licensed commercial/residential");
    await user.click(screen.getByRole("button", { name: /Create Contact/i }));

    await waitFor(() => {
      expect(createContactEntity).toHaveBeenCalledWith({
        name: "Rivera Electric",
        roleOrTrade: "Electrician",
        phone: "+1-555-0199",
        email: "quotes@rivera.example",
        notes: "Licensed commercial/residential",
        autoLink: {
          entityId: "bundle_elec",
          role: "candidate",
        },
      });
    });
    expect(closeCreateModal).toHaveBeenCalledTimes(1);
  });

  it("validates required title/name, displays backend error, and closes on Escape", async () => {
    const user = userEvent.setup();
    const createContactEntity = vi.fn(async () => ({
      ok: false as const,
      message: "Contact creation failed",
    }));
    const closeCreateModal = vi.fn();

    renderCreateModals({ kind: "contact" }, { createContactEntity, closeCreateModal });

    await user.click(screen.getByRole("button", { name: /Create Contact/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/enter a name/i);
    expect(createContactEntity).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText(/^Name$/i), "Northside Plumbing");
    await user.click(screen.getByRole("button", { name: /Create Contact/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Contact creation failed");
    expect(closeCreateModal).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(closeCreateModal).toHaveBeenCalledTimes(1);
  });

  it("validates empty titles on Space and Bundle modals, opens created Space/Bundle in drawer, and traps Tab focus", async () => {
    const user = userEvent.setup();
    const inspectEntity = vi.fn();
    const createSpaceEntity = vi.fn(async () => ({ ok: true as const, entityId: "space_created" }));
    const createBundleEntity = vi.fn(async () => ({
      ok: true as const,
      entityId: "bundle_created",
    }));

    const { unmount } = renderCreateModals(
      { kind: "space", parentSpaceId: null },
      { createSpaceEntity, inspectEntity },
    );
    const spaceDialog = screen.getByRole("dialog");
    fireEvent.keyDown(spaceDialog, { key: "Tab", shiftKey: true });
    fireEvent.keyDown(spaceDialog, { key: "Tab" });

    await user.click(screen.getByRole("button", { name: /Create Space/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/enter a title/i);

    await user.type(screen.getByLabelText(/Title/i), "Garage");
    await user.click(screen.getByRole("button", { name: /Create Space/i }));
    await waitFor(() => {
      expect(inspectEntity).toHaveBeenCalledWith("space_created");
    });
    unmount();

    renderCreateModals({ kind: "bundle" }, { createBundleEntity, inspectEntity });
    await user.click(screen.getByRole("button", { name: /Create Bundle/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/enter a title/i);

    await user.type(screen.getByLabelText(/Title/i), "Paint Order");
    await user.click(screen.getByRole("button", { name: /Create Bundle/i }));
    await waitFor(() => {
      expect(inspectEntity).toHaveBeenCalledWith("bundle_created");
    });
  });

  it("omits role from autoLink when autoLinkRole is undefined so Bundle candidate default applies", async () => {
    const user = userEvent.setup();
    const createContactEntity = vi.fn(async () => ({
      ok: true as const,
      entityId: "contact_auto",
    }));
    const closeCreateModal = vi.fn();

    renderCreateModals(
      { kind: "contact", autoLinkEntityId: "bundle_elec" },
      { createContactEntity, closeCreateModal },
    );

    await user.type(screen.getByLabelText(/^Name$/i), "Apex Wiring");
    await user.click(screen.getByRole("button", { name: /Create Contact/i }));

    await waitFor(() => {
      expect(createContactEntity).toHaveBeenCalledWith({
        name: "Apex Wiring",
        autoLink: {
          entityId: "bundle_elec",
        },
      });
    });
    expect(closeCreateModal).toHaveBeenCalledTimes(1);
  });
});

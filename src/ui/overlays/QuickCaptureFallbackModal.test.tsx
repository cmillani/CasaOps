import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSpace,
  createTask,
} from "../../domain";
import { createMockAppContext } from "../../test/uiTestHelpers";
import {
  type CaptureContext,
  CasaOpsAppContext,
  type CasaOpsAppContextValue,
} from "../state/context";
import { QuickCaptureFallbackModal } from "./QuickCaptureFallbackModal";

const NOW = "2026-04-10T10:00:00Z";

function buildGraph() {
  let graph = createEmptyGraph();
  const s = createSpace(graph, { title: "Kitchen" }, { now: NOW, nextId: () => "space_1" });
  if (!s.ok) throw new Error(s.error.message);
  graph = s.value.graph;

  const d = createDeliverable(
    graph,
    { title: "New Countertop" },
    { now: NOW, nextId: () => "deliv_1" },
  );
  if (!d.ok) throw new Error(d.error.message);
  graph = d.value.graph;

  const t = createTask(
    graph,
    { title: "Prep cabinets" },
    { now: NOW, nextId: () => "task_parent" },
  );
  if (!t.ok) throw new Error(t.error.message);
  graph = t.value.graph;

  const b = createBundle(
    graph,
    { title: "Stone Quotes", kind: "vendor_quote" },
    { now: NOW, nextId: () => "bundle_1" },
  );
  if (!b.ok) throw new Error(b.error.message);
  graph = b.value.graph;

  const g = createGate(graph, { title: "Permit Approval" }, { now: NOW, nextId: () => "gate_1" });
  if (!g.ok) throw new Error(g.error.message);
  graph = g.value.graph;

  const c = createContact(
    graph,
    { name: "Alex Plumber", role_or_trade: "Plumber" },
    { now: NOW, nextId: () => "contact_1" },
  );
  if (!c.ok) throw new Error(c.error.message);
  graph = c.value.graph;

  return graph;
}

function renderModal(
  captureContext: CaptureContext | null,
  overrides: Partial<CasaOpsAppContextValue> = {},
) {
  const ctx = createMockAppContext({
    graph: buildGraph(),
    captureContext,
    ...overrides,
  });
  const rendered = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <QuickCaptureFallbackModal />
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, ...rendered };
}

describe("QuickCaptureFallbackModal", () => {
  it("renders nothing when captureContext is null", () => {
    const { container } = renderModal(null);
    expect(container.firstChild).toBeNull();
  });

  it("renders plain-English hints for Task, Deliverable, and Gate tabs", async () => {
    const user = userEvent.setup();
    renderModal({ initialEntityType: "task" });

    expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
    expect(screen.getByText(/A concrete action to do, buy, or ask/i)).toBeInTheDocument();
    expect(screen.getByText(/TBD — Not decided yet/i)).toBeInTheDocument();
    expect(screen.getByText(/P2 — Normal/i)).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Deliverable" }));
    expect(
      screen.getByText(/A physical outcome or installation in the house/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Gate" }));
    expect(
      screen.getByText(/An external blocker, approval, or future unlock date/i),
    ).toBeInTheDocument();
  });

  it("wires inherited context chips and allows removing them in 1 tap", async () => {
    const user = userEvent.setup();
    const { ctx } = renderModal({
      initialEntityType: "task",
      defaultBallInCourt: "external",
      fulfillsDeliverableId: "deliv_1",
      parentTaskId: "task_parent",
      spaceId: "space_1",
      bundleId: "bundle_1",
    });

    expect(screen.getByText(/Delivers: New Countertop/i)).toBeInTheDocument();
    expect(screen.getByText(/Part of: Prep cabinets/i)).toBeInTheDocument();
    expect(screen.getByText(/Space: Kitchen/i)).toBeInTheDocument();
    expect(screen.getByText(/Bundle: Stone Quotes/i)).toBeInTheDocument();

    // Remove Part of chip
    await user.click(screen.getByRole("button", { name: /remove part of/i }));
    expect(screen.queryByText(/Part of: Prep cabinets/i)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(/title/i), "Confirm slab template date");
    await user.click(screen.getByRole("button", { name: /create task/i }));

    await waitFor(() => {
      expect(ctx.createFallbackEntity).toHaveBeenCalledWith({
        entityType: "task",
        title: "Confirm slab template date",
        priority: "P2",
        executionType: null,
        ballInCourt: "external",
        unlockDate: null,
        fulfillsDeliverableId: "deliv_1",
        parentTaskId: null,
        spaceId: "space_1",
        bundleId: "bundle_1",
      });
    });
    expect(ctx.closeCapture).toHaveBeenCalledTimes(1);
  });

  it("automatically switches Gate Turn to Passive / Date-Driven ('none') when Unlock Date is set", async () => {
    const user = userEvent.setup();
    const { ctx } = renderModal({ initialEntityType: "gate", defaultBallInCourt: "me" });

    const unlockDateInput = screen.getByLabelText(/unlock date/i);
    fireEvent.change(unlockDateInput, { target: { value: "2026-05-01" } });

    const turnSelect = screen.getByLabelText(/turn/i) as HTMLSelectElement;
    expect(turnSelect.value).toBe("none");

    await user.type(screen.getByLabelText(/title/i), "Inspection window opens");
    await user.click(screen.getByRole("button", { name: /create gate/i }));

    await waitFor(() => {
      expect(ctx.createFallbackEntity).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: "gate",
          title: "Inspection window opens",
          ballInCourt: "none",
          unlockDate: "2026-05-01",
        }),
      );
    });
  });

  it("preserves typed draft across external graph updates", async () => {
    const user = userEvent.setup();
    const captureContext: CaptureContext = { initialEntityType: "task" };
    const ctx = createMockAppContext({
      graph: buildGraph(),
      captureContext,
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QuickCaptureFallbackModal />
      </CasaOpsAppContext.Provider>,
    );

    const titleInput = screen.getByLabelText(/title/i);
    await user.type(titleInput, "Draft survives sync");

    // Simulate external graph update with a new graph reference
    const nextGraph = { ...ctx.graph };
    rerender(
      <CasaOpsAppContext.Provider value={{ ...ctx, graph: nextGraph }}>
        <QuickCaptureFallbackModal />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByLabelText(/title/i)).toHaveValue("Draft survives sync");
  });

  it("shows inline error on empty submit or failed domain creation without losing draft", async () => {
    const user = userEvent.setup();
    const createFallbackEntity = vi.fn(async () => ({
      ok: false as const,
      message: "Duplicate title not allowed",
    }));
    const { ctx } = renderModal({ initialEntityType: "deliverable" }, { createFallbackEntity });

    await user.click(screen.getByRole("button", { name: /create deliverable/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/enter a title/i);
    expect(createFallbackEntity).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText(/title/i), "Main Pantry");
    await user.click(screen.getByRole("button", { name: /create deliverable/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Duplicate title not allowed");
    expect(ctx.closeCapture).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/title/i)).toHaveValue("Main Pantry");
  });

  it("closes on Escape unless a higher-layer pendingDialog is open", () => {
    const { ctx: blockedCtx, unmount } = renderModal(
      { initialEntityType: "task" },
      { pendingDialog: { kind: "discard_unsaved" } },
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(blockedCtx.closeCapture).not.toHaveBeenCalled();
    unmount();

    const { ctx } = renderModal({ initialEntityType: "task" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(ctx.closeCapture).toHaveBeenCalledTimes(1);
  });

  it("hides inherited Space and Bundle chips and omits spaceId/bundleId when creating a Gate", async () => {
    const user = userEvent.setup();
    const { ctx } = renderModal({
      initialEntityType: "task",
      spaceId: "space_1",
      bundleId: "bundle_1",
    });

    expect(screen.getByText(/Space: Kitchen/i)).toBeInTheDocument();
    expect(screen.getByText(/Bundle: Stone Quotes/i)).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Gate" }));
    expect(screen.queryByText(/Space: Kitchen/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Bundle: Stone Quotes/i)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(/title/i), "City permit issued");
    await user.click(screen.getByRole("button", { name: /create gate/i }));

    await waitFor(() => {
      expect(ctx.createFallbackEntity).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: "gate",
          title: "City permit issued",
          spaceId: null,
          bundleId: null,
        }),
      );
    });
  });

  it("honors parentGateId, advancesGateId, and contactId context chips (AC-11)", async () => {
    const user = userEvent.setup();

    // 1. Sub-gate with parentGateId and contactId
    const { ctx: gateCtx, unmount } = renderModal({
      initialEntityType: "gate",
      parentGateId: "gate_1",
      contactId: "contact_1",
    });

    expect(screen.getByText(/Part of: Permit Approval/i)).toBeInTheDocument();
    expect(screen.getByText(/Contact: Alex Plumber/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/title/i), "Structural review sign-off");
    await user.click(screen.getByRole("button", { name: /create gate/i }));

    await waitFor(() => {
      expect(gateCtx.createFallbackEntity).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: "gate",
          title: "Structural review sign-off",
          parentGateId: "gate_1",
          contactId: "contact_1",
        }),
      );
    });
    unmount();

    // 2. Task pushing a gate with advancesGateId and contactId
    const { ctx: taskCtx } = renderModal({
      initialEntityType: "task",
      advancesGateId: "gate_1",
      contactId: "contact_1",
    });

    expect(screen.getByText(/Pushes: Permit Approval/i)).toBeInTheDocument();
    expect(screen.getByText(/Contact: Alex Plumber/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/title/i), "Submit updated drawings");
    await user.click(screen.getByRole("button", { name: /create task/i }));

    await waitFor(() => {
      expect(taskCtx.createFallbackEntity).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: "task",
          title: "Submit updated drawings",
          advancesGateId: "gate_1",
          contactId: "contact_1",
        }),
      );
    });
  });

  it("shows discovery/outreach advisory under fulfillsDeliverableId with 1-tap toggle to Link as Blocked By instead (AC-10)", async () => {
    const user = userEvent.setup();
    const { ctx } = renderModal({
      initialEntityType: "task",
      fulfillsDeliverableId: "deliv_1",
    });

    // Select outreach execution type
    await user.selectOptions(screen.getByLabelText(/Execution Type/i), "outreach");

    expect(
      screen.getByText(
        /Research and quote outreach usually run before a deliverable rather than completing it\./i,
      ),
    ).toBeInTheDocument();

    const blockedByBtn = screen.getByRole("button", { name: /Link as Blocked By instead/i });
    const keepDeliveryBtn = screen.getByRole("button", { name: /Keep as delivery step/i });
    expect(blockedByBtn).toBeInTheDocument();
    expect(keepDeliveryBtn).toBeInTheDocument();

    await user.click(blockedByBtn);
    expect(blockedByBtn).toHaveAttribute("aria-pressed", "true");

    await user.type(screen.getByLabelText(/title/i), "Get countertop quotes");
    await user.click(screen.getByRole("button", { name: /create task/i }));

    await waitFor(() => {
      expect(ctx.createFallbackEntity).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: "task",
          title: "Get countertop quotes",
          executionType: "outreach",
          fulfillsDeliverableId: null,
          dependsOnDeliverableId: "deliv_1",
        }),
      );
    });
  });

  it("allows keeping discovery task as a delivery step when explicitly selected (AC-10)", async () => {
    const user = userEvent.setup();
    const { ctx } = renderModal({
      initialEntityType: "task",
      fulfillsDeliverableId: "deliv_1",
    });

    await user.selectOptions(screen.getByLabelText(/Execution Type/i), "discovery");
    await user.click(screen.getByRole("button", { name: /Link as Blocked By instead/i }));
    await user.click(screen.getByRole("button", { name: /Keep as delivery step/i }));

    await user.type(screen.getByLabelText(/title/i), "Check quartz seam options");
    await user.click(screen.getByRole("button", { name: /create task/i }));

    await waitFor(() => {
      expect(ctx.createFallbackEntity).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: "task",
          title: "Check quartz seam options",
          executionType: "discovery",
          fulfillsDeliverableId: "deliv_1",
        }),
      );
    });
  });
});

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import * as domain from "../../domain";
import {
  addDependency,
  addFulfills,
  addInBundle,
  type CasaOpsGraph,
  createBundle,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createTask,
  transitionStatus,
} from "../../domain";
import { createMockAppContext } from "../../test/uiTestHelpers";
import { CYCLE_HINT_CODE_GUIDANCE } from "../format/labels";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { BulkWireGateModal } from "./BulkWireGateModal";

const CTX_NOW = "2026-04-10T10:00:00Z";

function unwrap<T>(
  result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error?: { readonly message?: string } },
): T {
  if (!result.ok) {
    throw new Error(
      `Expected domain fixture call to succeed: ${result.error?.message ?? "unknown"}`,
    );
  }
  return result.value;
}

function buildBulkWireGraph(): CasaOpsGraph {
  let graph = createEmptyGraph();
  let seq = 1;
  const ctx = { now: CTX_NOW, nextId: () => `tl_bulk_${seq++}` };

  // Gates: P1 locked (later date), P0 locked (sooner date), and an unlocked gate
  graph = unwrap(
    createGate(
      graph,
      {
        id: "gate_p1",
        title: "Permit Sign-Off",
        priority: "P1",
        unlock_date: "2026-05-20",
      },
      ctx,
    ),
  ).graph;

  graph = unwrap(
    createGate(
      graph,
      {
        id: "gate_p0",
        title: "Key Handover",
        priority: "P0",
        unlock_date: "2026-05-01",
      },
      ctx,
    ),
  ).graph;

  graph = unwrap(
    createGate(
      graph,
      {
        id: "gate_unlocked",
        title: "Survey Complete",
        priority: "P2",
      },
      ctx,
    ),
  ).graph;
  graph = unwrap(transitionStatus(graph, "gate_unlocked", "unlocked", ctx, "2026-04-10")).graph;

  // Bundles
  graph = unwrap(
    createBundle(
      graph,
      { id: "bundle_glazing", title: "Glazing Combo", kind: "vendor_quote" },
      { now: CTX_NOW },
    ),
  ).graph;
  graph = unwrap(
    createBundle(
      graph,
      { id: "bundle_electrical", title: "Electrical Batch", kind: "work_window" },
      { now: CTX_NOW },
    ),
  ).graph;

  // 1. Pre-checked Deliverable in bundle
  graph = unwrap(
    createDeliverable(
      graph,
      { id: "deliv_shower", title: "Shower Enclosure", priority: "P1" },
      { now: CTX_NOW },
    ),
  ).graph;
  graph = unwrap(addInBundle(graph, "deliv_shower", "bundle_glazing")).graph;

  // 2. Pre-checked TBD standalone task in bundle
  graph = unwrap(
    createTask(
      graph,
      {
        id: "task_tbd",
        title: "Decide trim finish",
        priority: "P2",
        execution_type: null,
      },
      { now: CTX_NOW },
    ),
  ).graph;
  graph = unwrap(addInBundle(graph, "task_tbd", "bundle_glazing")).graph;

  // 3. Unchecked early work task (outreach) in bundle
  graph = unwrap(
    createTask(
      graph,
      {
        id: "task_quote",
        title: "Collect glazing quotes",
        priority: "P2",
        execution_type: "outreach",
      },
      { now: CTX_NOW },
    ),
  ).graph;
  graph = unwrap(addInBundle(graph, "task_quote", "bundle_glazing")).graph;

  // 4. Inherits via Deliverable (NOT directly in bundle)
  graph = unwrap(
    createTask(
      graph,
      {
        id: "task_install_glass",
        title: "Install tempered glass",
        priority: "P1",
        execution_type: "vendor",
      },
      { now: CTX_NOW },
    ),
  ).graph;
  graph = unwrap(addFulfills(graph, "task_install_glass", "deliv_shower")).graph;

  // 5. Already linked task in bundle
  graph = unwrap(
    createTask(
      graph,
      {
        id: "task_already_linked",
        title: "Schedule glass delivery",
        priority: "P2",
        execution_type: "coordination",
      },
      { now: CTX_NOW },
    ),
  ).graph;
  graph = unwrap(addInBundle(graph, "task_already_linked", "bundle_glazing")).graph;
  graph = unwrap(addDependency(graph, "task_already_linked", "gate_p0")).graph;

  // 6. Would create a cycle: gate_p0 depends_on task_cycle_blocker
  graph = unwrap(
    createTask(
      graph,
      {
        id: "task_cycle_blocker",
        title: "Sign closing papers",
        priority: "P0",
        execution_type: "coordination",
      },
      { now: CTX_NOW },
    ),
  ).graph;
  graph = unwrap(addInBundle(graph, "task_cycle_blocker", "bundle_glazing")).graph;
  graph = unwrap(addDependency(graph, "gate_p0", "task_cycle_blocker")).graph;

  // 7. Resolved (done) task in bundle
  graph = unwrap(
    createTask(
      graph,
      {
        id: "task_done",
        title: "Initial measurements",
        priority: "P3",
        execution_type: "diy",
      },
      { now: CTX_NOW },
    ),
  ).graph;
  graph = unwrap(addInBundle(graph, "task_done", "bundle_glazing")).graph;
  graph = unwrap(transitionStatus(graph, "task_done", "done", ctx, "2026-04-10")).graph;

  return graph;
}

function renderModal(ctx: CasaOpsAppContextValue) {
  return render(
    <CasaOpsAppContext.Provider value={ctx}>
      <BulkWireGateModal />
    </CasaOpsAppContext.Provider>,
  );
}

describe("BulkWireGateModal (AC-7)", () => {
  it("returns null when bulkWireModal is null", () => {
    const ctx = createMockAppContext({ bulkWireModal: null });
    const { container } = renderModal(ctx);
    expect(container.firstChild).toBeNull();
  });

  it("prioritizes Locked Gates above muted Unlocked Gates and warns when an unlocked gate is selected", async () => {
    const user = userEvent.setup();
    const graph = buildBulkWireGraph();
    const ctx = createMockAppContext({
      graph,
      bulkWireModal: { bundleId: "bundle_glazing" },
    });

    renderModal(ctx);

    expect(screen.getByText("Locked Gates")).toBeInTheDocument();
    expect(screen.getByText("Unlocked Gates")).toBeInTheDocument();

    const gateOptions = screen.getAllByRole("option");
    expect(gateOptions[0]).toHaveTextContent("Key Handover");
    expect(gateOptions[1]).toHaveTextContent("Permit Sign-Off");
    expect(gateOptions[2]).toHaveTextContent("Survey Complete");

    // Search filters gates
    await user.type(screen.getByLabelText(/Select Gate/i), "Survey");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await user.click(screen.getByRole("option", { name: /Survey Complete/i }));

    expect(
      screen.getByText(
        /This gate is already unlocked — items won't be held unless it is reopened/i,
      ),
    ).toBeInTheDocument();
  });

  it("offers + Create Gate when 0 gates exist and + Create Bundle when 0 bundles exist", async () => {
    const user = userEvent.setup();
    let emptyGateGraph = createEmptyGraph();
    emptyGateGraph = unwrap(
      createBundle(
        emptyGateGraph,
        { id: "bundle_only", title: "Paint Batch", kind: "purchase_batch" },
        { now: CTX_NOW },
      ),
    ).graph;

    const openCapture = vi.fn();
    const closeBulkWireModal = vi.fn();
    const ctx1 = createMockAppContext({
      graph: emptyGateGraph,
      openCapture,
      closeBulkWireModal,
      bulkWireModal: { bundleId: "bundle_only" },
    });

    const { unmount } = renderModal(ctx1);
    await user.click(screen.getByRole("button", { name: /\+ Create Gate/i }));
    expect(closeBulkWireModal).toHaveBeenCalledTimes(1);
    expect(openCapture).toHaveBeenCalledWith({
      initialEntityType: "gate",
      bundleId: "bundle_only",
    });
    unmount();

    let emptyBundleGraph = createEmptyGraph();
    emptyBundleGraph = unwrap(
      createGate(
        emptyBundleGraph,
        { id: "gate_only", title: "Loan Approval", priority: "P0" },
        { now: CTX_NOW },
      ),
    ).graph;
    const openCreateModal = vi.fn();
    const closeBulkWireModal2 = vi.fn();
    const ctx2 = createMockAppContext({
      graph: emptyBundleGraph,
      openCreateModal,
      closeBulkWireModal: closeBulkWireModal2,
      bulkWireModal: { gateId: "gate_only" },
    });

    renderModal(ctx2);
    await user.click(screen.getByRole("button", { name: /\+ Create Bundle/i }));
    expect(closeBulkWireModal2).toHaveBeenCalledTimes(1);
    expect(openCreateModal).toHaveBeenCalledWith({ kind: "bundle" });
  });

  it("lists alphabetical searchable Bundles with member counts when opened from a Gate", async () => {
    const user = userEvent.setup();
    const graph = buildBulkWireGraph();
    const ctx = createMockAppContext({
      graph,
      bulkWireModal: { gateId: "gate_p0" },
    });

    renderModal(ctx);

    const bundleOptions = screen.getAllByRole("option");
    expect(bundleOptions[0]).toHaveTextContent("Electrical Batch");
    expect(bundleOptions[0]).toHaveTextContent(/0 items/i);
    expect(bundleOptions[1]).toHaveTextContent("Glazing Combo");
    expect(bundleOptions[1]).toHaveTextContent(/6 items/i);

    await user.type(screen.getByLabelText(/Select Bundle/i), "Glazing");
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });

  it("renders all 6 buckets, expands cycle guidance + chain without resetting checkbox state, and updates summary live", async () => {
    const user = userEvent.setup();
    const graph = buildBulkWireGraph();
    const ctx = createMockAppContext({
      graph,
      bulkWireModal: { gateId: "gate_p0", bundleId: "bundle_glazing" },
    });

    renderModal(ctx);

    // Bucket 1: pre_checked (Shower Enclosure + Decide trim finish with TBD guidance)
    const showerCheckbox = screen.getByRole("checkbox", { name: /Shower Enclosure/i });
    const tbdCheckbox = screen.getByRole("checkbox", { name: /Decide trim finish/i });
    expect(showerCheckbox).toBeChecked();
    expect(tbdCheckbox).toBeChecked();
    expect(
      screen.getByText(/Type not set \(TBD\) — uncheck if this can start before the gate opens/i),
    ).toBeInTheDocument();

    // Bucket 2: unchecked early work (Collect glazing quotes)
    const quoteCheckbox = screen.getByRole("checkbox", { name: /Collect glazing quotes/i });
    expect(quoteCheckbox).not.toBeChecked();
    expect(
      screen.getByText(/Quotes and research can usually start before a gate opens\./i),
    ).toBeInTheDocument();

    // Bucket 3: inherits_via_deliverable with Not directly in bundle badge
    expect(screen.getByText("Install tempered glass")).toBeInTheDocument();
    expect(screen.getByText(/Already waits via Shower Enclosure/i)).toBeInTheDocument();
    expect(screen.getByText("Not directly in bundle")).toBeInTheDocument();

    // Bucket 4: already_linked_ids
    expect(screen.getByText("Schedule glass delivery")).toBeInTheDocument();
    expect(screen.getByText("Already linked")).toBeInTheDocument();

    // Bucket 5: would_create_cycle
    expect(screen.getByText("Sign closing papers")).toBeInTheDocument();
    expect(screen.getByText("Skipped — would create a loop")).toBeInTheDocument();

    // Bucket 6: resolved_skipped_ids
    expect(screen.getByText(/1 completed\/canceled item skipped/i)).toBeInTheDocument();

    // Initial live footer summary: 2 selected, 1 inherits, 1 already linked, 2 skipped (1 cycle + 1 resolved)
    expect(
      screen.getByText(
        /Will make 2 item\(s\) wait on Key Handover · 1 already wait via deliverable · 1 already linked · 2 skipped/i,
      ),
    ).toBeInTheDocument();

    // Toggle an early-work checkbox BEFORE inspecting cycle, verify inspecting does NOT reset checkbox state or close modal
    await user.click(quoteCheckbox);
    expect(quoteCheckbox).toBeChecked();

    await user.click(screen.getByRole("button", { name: /Why skipped\?.*Sign closing papers/i }));
    expect(
      screen.getByText(CYCLE_HINT_CODE_GUIDANCE.existing_precedence_conflict),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /View chain/i }));
    const skippedRegion = screen.getByRole("region", { name: /Skipped — would create a loop/i });
    expect(within(skippedRegion).getAllByText(/Key Handover/i).length).toBeGreaterThanOrEqual(1);
    expect(quoteCheckbox).toBeChecked();
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // Expanding resolved items disclosure shows completed item title
    await user.click(screen.getByRole("button", { name: /1 completed\/canceled item skipped/i }));
    expect(screen.getByText("Initial measurements")).toBeInTheDocument();
  });

  it("transitions released FULFILLS task to manually checkable (defaulting UNCHECKED) when all via_deliverable_ids are unchecked, preserving Not directly in bundle pill, and clears redundant wiring on re-check", async () => {
    const user = userEvent.setup();
    const graph = buildBulkWireGraph();
    const commitBulkWireGateToBundle = vi.fn(async () => ({
      ok: true as const,
      output: { graph, wired_ids: ["task_tbd", "task_install_glass"], already_linked_ids: [] },
    }));
    const closeBulkWireModal = vi.fn();
    const ctx = createMockAppContext({
      graph,
      commitBulkWireGateToBundle,
      closeBulkWireModal,
      bulkWireModal: { gateId: "gate_p0", bundleId: "bundle_glazing" },
    });

    renderModal(ctx);

    // Uncheck Shower Enclosure -> releases Install tempered glass strictly UNCHECKED
    await user.click(screen.getByRole("checkbox", { name: /Shower Enclosure/i }));

    const releasedCheckbox = screen.getByRole("checkbox", { name: /Install tempered glass/i });
    expect(releasedCheckbox).not.toBeChecked();
    expect(screen.getByText("Not directly in bundle")).toBeInTheDocument();

    // Summary now has 1 selected (task_tbd), 0 inherits
    expect(
      screen.getByText(
        /Will make 1 item\(s\) wait on Key Handover · 0 already wait via deliverable · 1 already linked · 2 skipped/i,
      ),
    ).toBeInTheDocument();

    // Manually check the released task
    await user.click(releasedCheckbox);
    expect(releasedCheckbox).toBeChecked();

    // Re-checking Shower Enclosure restores inheritance and clears redundant task_install_glass selection
    await user.click(screen.getByRole("checkbox", { name: /Shower Enclosure/i }));
    expect(screen.getByText(/Already waits via Shower Enclosure/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Wait on Gate \(2\)/i })).toBeEnabled();

    // Uncheck Shower Enclosure again -> task_install_glass is strictly UNCHECKED again!
    await user.click(screen.getByRole("checkbox", { name: /Shower Enclosure/i }));
    const reReleasedCheckbox = screen.getByRole("checkbox", { name: /Install tempered glass/i });
    expect(reReleasedCheckbox).not.toBeChecked();
    await user.click(reReleasedCheckbox);

    // Commit
    await user.click(screen.getByRole("button", { name: /Wait on Gate \(2\)/i }));

    await waitFor(() => {
      expect(commitBulkWireGateToBundle).toHaveBeenCalledWith(
        "gate_p0",
        "bundle_glazing",
        expect.arrayContaining(["task_tbd", "task_install_glass"]),
      );
    });
    expect(closeBulkWireModal).toHaveBeenCalledTimes(1);
  });

  it("moves a released FULFILLS task to skipped loop bucket via checkCandidateEdge if wiring it directly would create a cycle", async () => {
    const user = userEvent.setup();
    let graph = createEmptyGraph();
    graph = unwrap(
      createGate(graph, { id: "gate_a", title: "Permit Gate", priority: "P1" }, { now: CTX_NOW }),
    ).graph;
    graph = unwrap(
      createBundle(
        graph,
        { id: "bundle_a", title: "Roofing Bundle", kind: "vendor_quote" },
        { now: CTX_NOW },
      ),
    ).graph;
    graph = unwrap(
      createDeliverable(
        graph,
        { id: "deliv_roof", title: "Roof Repair", priority: "P1" },
        { now: CTX_NOW },
      ),
    ).graph;
    graph = unwrap(addInBundle(graph, "deliv_roof", "bundle_a")).graph;

    graph = unwrap(
      createTask(
        graph,
        { id: "task_loop", title: "Submit roof permit", priority: "P1", execution_type: "vendor" },
        { now: CTX_NOW },
      ),
    ).graph;
    graph = unwrap(addFulfills(graph, "task_loop", "deliv_roof")).graph;

    const realCheckCandidateEdge = domain.checkCandidateEdge;
    const spy = vi.spyOn(domain, "checkCandidateEdge").mockImplementation((g, candidate) => {
      if (
        candidate.type === "depends_on" &&
        candidate.from_id === "task_loop" &&
        candidate.to_id === "gate_a"
      ) {
        return {
          allowed: false,
          code: "G_PREC_CYCLE",
          direction_hint: "already_blocks_target",
          message: "Adding this link would create a dependency loop.",
          cycle: {
            steps: [
              {
                from_id: "task_loop",
                to_id: "gate_a",
                relation: "depends_on",
                via_path: [],
              },
            ],
            hint_code: "existing_precedence_conflict",
            message: "Adding this link would create a dependency loop.",
          },
        };
      }
      return realCheckCandidateEdge(g, candidate);
    });

    try {
      const ctx = createMockAppContext({
        graph,
        bulkWireModal: { gateId: "gate_a", bundleId: "bundle_a" },
      });

      renderModal(ctx);

      // Initially task_loop is in inherits_via_deliverable
      expect(screen.getByText(/Already waits via Roof Repair/i)).toBeInTheDocument();

      // Uncheck Roof Repair -> task_loop is released, checkCandidateEdge detects cycle -> moves to skipped loop bucket!
      await user.click(screen.getByRole("checkbox", { name: /Roof Repair/i }));

      expect(
        screen.queryByRole("checkbox", { name: /Submit roof permit/i }),
      ).not.toBeInTheDocument();
      const skippedRegion = screen.getByRole("region", { name: /Skipped — would create a loop/i });
      expect(within(skippedRegion).getByText("Submit roof permit")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Wait on Gate \(0\)/i })).toBeDisabled();
    } finally {
      spy.mockRestore();
    }
  });

  it("shows inline error if commit fails, traps focus, and dismisses on Escape", async () => {
    const user = userEvent.setup();
    const graph = buildBulkWireGraph();
    const commitBulkWireGateToBundle = vi.fn(async () => ({
      ok: false as const,
      message: "Could not save wiring changes.",
    }));
    const closeBulkWireModal = vi.fn();

    const ctx = createMockAppContext({
      graph,
      commitBulkWireGateToBundle,
      closeBulkWireModal,
      bulkWireModal: { gateId: "gate_p0", bundleId: "bundle_glazing" },
    });

    renderModal(ctx);

    await user.click(screen.getByRole("button", { name: /Wait on Gate \(2\)/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save wiring changes.");
    expect(closeBulkWireModal).not.toHaveBeenCalled();

    // Focus trap check
    const dialog = screen.getByRole("dialog");
    const focusables = dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (first === undefined || last === undefined) {
      throw new Error("Expected focusable elements in modal");
    }
    last.focus();
    await user.tab();
    expect(document.activeElement).toBe(first);

    await user.keyboard("{Escape}");
    expect(closeBulkWireModal).toHaveBeenCalledTimes(1);
  });
});

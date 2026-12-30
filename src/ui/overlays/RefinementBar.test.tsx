import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeliverable, createEmptyGraph, createGate, createTask } from "../../domain";
import { createMockAppContext } from "../../test/uiTestHelpers";
import {
  CasaOpsAppContext,
  type CasaOpsAppContextValue,
  type RefinementState,
} from "../state/context";
import { RefinementBar } from "./RefinementBar";

const NOW = "2026-04-10T10:00:00Z";
const TODAY = "2026-04-10";

function buildSampleGraph() {
  let graph = createEmptyGraph();
  const taskRes = createTask(
    graph,
    { title: "Request electrical quotes", ball_in_court: "external" },
    { now: NOW, nextId: () => "task_1" },
  );
  if (!taskRes.ok) throw new Error(taskRes.error.message);
  graph = taskRes.value.graph;

  const delivRes = createDeliverable(
    graph,
    { title: "Kitchen Lighting" },
    { now: NOW, nextId: () => "deliv_1" },
  );
  if (!delivRes.ok) throw new Error(delivRes.error.message);
  graph = delivRes.value.graph;

  const gateRes = createGate(
    graph,
    { title: "HOA Approval" },
    { now: NOW, nextId: () => "gate_1" },
  );
  if (!gateRes.ok) throw new Error(gateRes.error.message);
  graph = gateRes.value.graph;

  return graph;
}

function renderBar(overrides: Partial<CasaOpsAppContextValue> = {}) {
  const ctx = createMockAppContext({
    graph: buildSampleGraph(),
    today: TODAY,
    ...overrides,
  });
  const rendered = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <RefinementBar />
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, ...rendered };
}

function makeRefinement(overrides: Partial<RefinementState> = {}): RefinementState {
  return {
    id: 1,
    summary: "Handed off Request electrical quotes",
    targetEntityId: "task_1",
    targetEntityType: "task",
    showDatePresets: true,
    showNoteAction: true,
    canUndo: true,
    undoLabel: "Hand off",
    promotions: [],
    ...overrides,
  };
}

describe("RefinementBar", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders nothing when refinement is null", () => {
    const { container } = renderBar({ refinement: null });
    expect(container.firstChild).toBeNull();
  });

  it("renders summary, Undo with accessible label, Dismiss, date presets, and + Note", () => {
    renderBar({ refinement: makeRefinement() });

    const bar = screen.getByRole("status");
    expect(bar).toHaveAttribute("aria-live", "polite");
    expect(screen.getByText("Handed off Request electrical quotes")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /undo hand off/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /dismiss/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+2d" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+1w" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pick Date" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Note" })).toBeInTheDocument();
  });

  it("triggers scoped Undo and Dismiss buttons", async () => {
    const user = userEvent.setup();
    const { ctx } = renderBar({ refinement: makeRefinement() });

    await user.click(screen.getByRole("button", { name: /undo hand off/i }));
    expect(ctx.undoLastAction).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(ctx.dismissRefinement).toHaveBeenCalledTimes(1);
  });

  it("stays open after [+2d], [+1w], and [Pick Date] so user can sequentially add a note", async () => {
    const user = userEvent.setup();
    const { ctx } = renderBar({ refinement: makeRefinement() });

    await user.click(screen.getByRole("button", { name: "+2d" }));
    expect(ctx.updateCheckInDates).toHaveBeenCalledWith(
      [{ id: "task_1", entityType: "task" }],
      "2026-04-12",
      { preserveRefinementChain: true },
    );
    expect(await screen.findByText(/Check-in set to Apr 12/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Note" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "+1w" }));
    expect(ctx.updateCheckInDates).toHaveBeenCalledWith(
      [{ id: "task_1", entityType: "task" }],
      "2026-04-17",
      { preserveRefinementChain: true },
    );

    await user.click(screen.getByRole("button", { name: "Pick Date" }));
    const dateInput = screen.getByLabelText(/pick check-in date/i);
    fireEvent.change(dateInput, { target: { value: "2026-04-20" } });
    await waitFor(() => {
      expect(ctx.updateCheckInDates).toHaveBeenCalledWith(
        [{ id: "task_1", entityType: "task" }],
        "2026-04-20",
        { preserveRefinementChain: true },
      );
    });
    expect(screen.getByText(/Check-in set to Apr 20/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Note" })).toBeInTheDocument();
  });

  it("notifies setRefinementNoteFocused on [+ Note] focus/blur and saves a note", async () => {
    const user = userEvent.setup();
    const { ctx } = renderBar({ refinement: makeRefinement() });

    await user.click(screen.getByRole("button", { name: "+ Note" }));
    const input = screen.getByLabelText(/add a note/i);
    expect(ctx.setRefinementNoteFocused).toHaveBeenCalledWith(true);

    const saveBtn = screen.getByRole("button", { name: /^save$/i });
    expect(saveBtn).toBeDisabled();

    await user.type(input, "Called electrician, awaiting callback");
    expect(saveBtn).toBeEnabled();

    await user.click(saveBtn);
    await waitFor(() => {
      expect(ctx.addNoteToEntity).toHaveBeenCalledWith(
        "task_1",
        "Called electrician, awaiting callback",
        { source: "refinement_bar" },
      );
    });
    expect(screen.getByText(/Note added/i)).toBeInTheDocument();
    expect(ctx.setRefinementNoteFocused).toHaveBeenLastCalledWith(false);
  });

  it("closes inline [+ Note] on Escape first without dismissing the bar, then dismisses on second Escape", async () => {
    const user = userEvent.setup();
    const { ctx } = renderBar({ refinement: makeRefinement() });

    await user.click(screen.getByRole("button", { name: "+ Note" }));
    expect(screen.getByLabelText(/add a note/i)).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByLabelText(/add a note/i)).not.toBeInTheDocument();
    expect(ctx.dismissRefinement).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(ctx.dismissRefinement).toHaveBeenCalledTimes(1);
  });

  it("pauses auto-dismiss timer while hovered, focused, picking date, or typing note, and dismisses when idle", () => {
    vi.useFakeTimers();
    const { ctx } = renderBar({
      refinement: makeRefinement(),
      refinementAutoDismissMs: 5000,
    });

    const bar = screen.getByRole("status");

    // Hover pauses timer
    fireEvent.mouseEnter(bar);
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(ctx.dismissRefinement).not.toHaveBeenCalled();

    // Mouse leave resumes timer
    fireEvent.mouseLeave(bar);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(ctx.dismissRefinement).not.toHaveBeenCalled();

    // Opening Pick Date pauses timer
    fireEvent.click(screen.getByRole("button", { name: "Pick Date" }));
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(ctx.dismissRefinement).not.toHaveBeenCalled();

    // Closing Pick Date and blurring resumes timer
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.blur(bar);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(ctx.dismissRefinement).toHaveBeenCalledTimes(1);
  });

  it("preserves open [+ Note] draft when canUndo flips false during external sync on same refinement id", async () => {
    const user = userEvent.setup();
    const baseCtx = createMockAppContext({
      graph: buildSampleGraph(),
      today: TODAY,
      refinement: makeRefinement({ id: 7, canUndo: true }),
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={baseCtx}>
        <RefinementBar />
      </CasaOpsAppContext.Provider>,
    );

    await user.click(screen.getByRole("button", { name: "+ Note" }));
    const input = screen.getByLabelText(/add a note/i);
    await user.type(input, "Draft stays intact");

    rerender(
      <CasaOpsAppContext.Provider
        value={{
          ...baseCtx,
          refinement: makeRefinement({ id: 7, canUndo: false, undoLabel: null }),
        }}
      >
        <RefinementBar />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.queryByRole("button", { name: /undo/i })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/add a note/i)).toHaveValue("Draft stays intact");
  });

  it("dispatches all promotion action kinds accurately", async () => {
    const user = userEvent.setup();
    const { ctx } = renderBar({
      refinement: makeRefinement({
        showDatePresets: false,
        showNoteAction: false,
        promotions: [
          { label: "Mark Deliverable Done", kind: "complete_entity", entityId: "deliv_1" },
          { label: "Unlock Gate", kind: "unlock_gate", entityId: "gate_1" },
          { label: "+ Add Step", kind: "add_step", entityId: "task_1" },
          { label: "+ Add Deliv Step", kind: "add_step", entityId: "deliv_1" },
          { label: "Cancel Parent", kind: "cancel_entity", entityId: "task_1" },
          { label: "Inspect", kind: "inspect_entity", entityId: "gate_1" },
          { label: "Restore Previous Data", kind: "restore_pre_import" },
        ],
      }),
    });

    await user.click(screen.getByRole("button", { name: "Mark Deliverable Done" }));
    expect(ctx.completeOrUnlock).toHaveBeenCalledWith("deliv_1");

    await user.click(screen.getByRole("button", { name: "Unlock Gate" }));
    expect(ctx.completeOrUnlock).toHaveBeenCalledWith("gate_1");

    await user.click(screen.getByRole("button", { name: "+ Add Step" }));
    expect(ctx.openCapture).toHaveBeenCalledWith({
      initialEntityType: "task",
      parentTaskId: "task_1",
    });

    await user.click(screen.getByRole("button", { name: "+ Add Deliv Step" }));
    expect(ctx.openCapture).toHaveBeenCalledWith({
      initialEntityType: "task",
      fulfillsDeliverableId: "deliv_1",
    });

    await user.click(screen.getByRole("button", { name: "Cancel Parent" }));
    expect(ctx.requestCancelEntity).toHaveBeenCalledWith("task_1");

    await user.click(screen.getByRole("button", { name: "Inspect" }));
    expect(ctx.inspectEntity).toHaveBeenCalledWith("gate_1");

    await user.click(screen.getByRole("button", { name: "Restore Previous Data" }));
    expect(ctx.requestRestorePreImportBackup).toHaveBeenCalledTimes(1);
  });

  it("dispatches reject_other_candidates promotion with bundleId and candidateContactIds (AC-6)", async () => {
    const user = userEvent.setup();
    const { ctx } = renderBar({
      refinement: makeRefinement({
        showDatePresets: false,
        showNoteAction: false,
        summary: "Marked Acme Glass as Selected",
        promotions: [
          {
            label: "Mark other 2 candidate(s) as Rejected",
            kind: "reject_other_candidates",
            bundleId: "bundle_1",
            candidateContactIds: ["c_2", "c_3"],
          },
        ],
      }),
    });

    await user.click(screen.getByRole("button", { name: "Mark other 2 candidate(s) as Rejected" }));
    expect(ctx.rejectOtherBundleCandidates).toHaveBeenCalledWith("bundle_1", ["c_2", "c_3"]);
  });

  it("yields Escape to higher-layer modals (including Explore modals) and open drawers unless bar inline controls are active", () => {
    const { ctx: modalCtx, unmount: unmountModal } = renderBar({
      refinement: makeRefinement(),
      pendingDialog: { kind: "discard_unsaved" },
    });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(modalCtx.dismissRefinement).not.toHaveBeenCalled();
    unmountModal();

    const exploreModalCases: readonly Partial<CasaOpsAppContextValue>[] = [
      { bulkWireModal: { bundleId: "bn_1" } },
      { deleteEntityModalId: "task_1" },
      { createModal: { kind: "space" } },
      { specsPreviewTarget: { entityType: "task", entityId: "task_1" } },
    ];
    for (const modalOverride of exploreModalCases) {
      const { ctx: exploreModalCtx, unmount } = renderBar({
        refinement: makeRefinement(),
        ...modalOverride,
      });
      fireEvent.keyDown(window, { key: "Escape" });
      expect(exploreModalCtx.dismissRefinement).not.toHaveBeenCalled();
      unmount();
    }

    const { ctx: drawerCtx } = renderBar({
      refinement: makeRefinement(),
      drawerStack: ["task_1"],
    });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(drawerCtx.dismissRefinement).not.toHaveBeenCalled();

    // When inline [+ Note] is open inside the bar, Escape handles closing the note
    fireEvent.click(screen.getByRole("button", { name: "+ Note" }));
    expect(screen.getByLabelText(/add a note/i)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByLabelText(/add a note/i)).not.toBeInTheDocument();
    expect(drawerCtx.dismissRefinement).not.toHaveBeenCalled();
  });

  it("auto-dismisses after clicking [+2d] or saving [+ Note] without a manual blur", async () => {
    vi.useFakeTimers();
    const { ctx, unmount } = renderBar({
      refinement: makeRefinement(),
      refinementAutoDismissMs: 4000,
    });

    const plus2d = screen.getByRole("button", { name: "+2d" });
    plus2d.focus();
    fireEvent.focus(plus2d);
    await act(async () => {
      fireEvent.click(plus2d);
      await Promise.resolve();
    });

    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(ctx.dismissRefinement).toHaveBeenCalledTimes(1);
    unmount();

    // Also verify after saving inline [+ Note]
    const { ctx: noteCtx } = renderBar({
      refinement: makeRefinement({ id: 2 }),
      refinementAutoDismissMs: 4000,
    });
    fireEvent.click(screen.getByRole("button", { name: "+ Note" }));
    const noteInput = screen.getByLabelText(/add a note/i);
    fireEvent.change(noteInput, { target: { value: "Left voicemail" } });
    await act(async () => {
      fireEvent.submit(noteInput.closest("form") as HTMLFormElement);
      await Promise.resolve();
    });

    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(noteCtx.dismissRefinement).toHaveBeenCalledTimes(1);
  });

  it("binds keyboard-protection class to isRefinementNoteFocused rather than isNoteOpen", () => {
    const { rerender } = render(
      <CasaOpsAppContext.Provider
        value={createMockAppContext({
          graph: buildSampleGraph(),
          today: TODAY,
          refinement: makeRefinement(),
          isRefinementNoteFocused: false,
        })}
      >
        <RefinementBar />
      </CasaOpsAppContext.Provider>,
    );

    const bar = screen.getByRole("status");
    fireEvent.click(screen.getByRole("button", { name: "+ Note" }));
    expect(bar.className).not.toContain("containerNoteActive");

    rerender(
      <CasaOpsAppContext.Provider
        value={createMockAppContext({
          graph: buildSampleGraph(),
          today: TODAY,
          refinement: makeRefinement(),
          isRefinementNoteFocused: true,
        })}
      >
        <RefinementBar />
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.getByRole("status").className).toContain("containerNoteActive");
  });

  it("hides and pauses auto-dismiss timer while a Layer 4 modal is open, then reappears cleanly on close (AC-3)", () => {
    vi.useFakeTimers();
    const dismissRefinement = vi.fn();
    const baseCtx = createMockAppContext({
      graph: buildSampleGraph(),
      today: TODAY,
      refinement: makeRefinement(),
      refinementAutoDismissMs: 4000,
      dismissRefinement,
      hasLayer4ModalOpen: true,
      captureContext: { initialEntityType: "task" },
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={baseCtx}>
        <RefinementBar />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(dismissRefinement).not.toHaveBeenCalled();

    // Closing Layer 4 restores the bar and resumes the idle timer
    rerender(
      <CasaOpsAppContext.Provider
        value={{
          ...baseCtx,
          hasLayer4ModalOpen: false,
          captureContext: null,
        }}
      >
        <RefinementBar />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByRole("status")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(3999);
    });
    expect(dismissRefinement).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(dismissRefinement).toHaveBeenCalledTimes(1);
  });

  it("also hides while discoveryExpansionTaskId is open", () => {
    renderBar({
      refinement: makeRefinement(),
      discoveryExpansionTaskId: "task_1",
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("handles open_entity and set_gate_turn promotions and custom noteActionLabel", async () => {
    const user = userEvent.setup();
    const { ctx } = renderBar({
      refinement: makeRefinement({
        showDatePresets: false,
        showNoteAction: true,
        noteActionLabel: '+ Note on "HOA Approval"',
        targetEntityId: "gate_1",
        targetEntityType: "gate",
        promotions: [
          { label: "Open", kind: "open_entity", entityId: "gate_1" },
          {
            label: "Switch to Passive / Date-Driven",
            kind: "set_gate_turn",
            entityId: "gate_1",
            gateTurn: "none",
          },
        ],
      }),
    });

    expect(screen.getByRole("button", { name: '+ Note on "HOA Approval"' })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Open$/i }));
    expect(ctx.inspectEntity).toHaveBeenCalledWith("gate_1");

    await user.click(screen.getByRole("button", { name: /Switch to Passive \/ Date-Driven/i }));
    expect(ctx.setEntityBallInCourt).toHaveBeenCalledWith("gate_1", "none", {
      preserveFollowUpDate: true,
      preserveRefinementChain: true,
    });
  });

  it("supports dual-Undo ([Undo Note] + [Undo Flip]) and restores undone note text into focused inline input (AC-6)", async () => {
    const user = userEvent.setup();
    const undoRefinementNote = vi.fn(async () => true);
    const undoLastAction = vi.fn(async () => true);
    const clearRestoredRefinementNote = vi.fn();

    const baseCtx = createMockAppContext({
      graph: buildSampleGraph(),
      today: TODAY,
      undoRefinementNote,
      undoLastAction,
      clearRestoredRefinementNote,
      refinement: makeRefinement({
        summary: 'Note added to "Request electrical quotes"',
        showDatePresets: false,
        showNoteAction: false,
        canUndo: true,
        undoLabel: "Hand off",
        canUndoNote: true,
        flipUndoLabel: "Undo Flip",
      }),
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={baseCtx}>
        <RefinementBar />
      </CasaOpsAppContext.Provider>,
    );

    const undoNoteBtn = screen.getByRole("button", { name: /^Undo Note$/i });
    const undoFlipBtn = screen.getByRole("button", { name: /^Undo Flip$/i });

    await user.click(undoNoteBtn);
    expect(undoRefinementNote).toHaveBeenCalledTimes(1);

    await user.click(undoFlipBtn);
    expect(undoLastAction).toHaveBeenCalledTimes(1);

    // Simulate provider emitting restoredRefinementNote after Undo Note
    rerender(
      <CasaOpsAppContext.Provider
        value={{
          ...baseCtx,
          refinement: makeRefinement({
            showDatePresets: true,
            showNoteAction: true,
            canUndo: true,
            canUndoNote: false,
          }),
          restoredRefinementNote: { text: "Typo note text", seq: 1 },
        }}
      >
        <RefinementBar />
      </CasaOpsAppContext.Provider>,
    );

    const input = await screen.findByLabelText(/add a note/i);
    expect(input).toHaveValue("Typo note text");
    expect(document.activeElement).toBe(input);
    expect(clearRestoredRefinementNote).toHaveBeenCalledTimes(1);
  });

  it("hides and pauses auto-dismiss while ImportBackupModal is open, then reappears on close", () => {
    vi.useFakeTimers();
    try {
      const dismissRefinement = vi.fn();
      const importRefinement = makeRefinement({
        summary: "Backup imported",
        showDatePresets: false,
        showNoteAction: false,
        canUndo: false,
        promotions: [{ label: "Restore Previous Data", kind: "restore_pre_import" }],
      });
      const baseCtx = createMockAppContext({
        graph: buildSampleGraph(),
        today: TODAY,
        refinement: importRefinement,
        refinementAutoDismissMs: 5_000,
        importModalOpen: true,
        dismissRefinement,
      });

      const { rerender } = render(
        <CasaOpsAppContext.Provider value={baseCtx}>
          <RefinementBar />
        </CasaOpsAppContext.Provider>,
      );

      // Hidden while ImportBackupModal is open (e.g., during uploading_cloud)
      expect(screen.queryByText("Backup imported")).toBeNull();
      expect(screen.queryByRole("button", { name: /Restore Previous Data/i })).toBeNull();

      // Auto-dismiss timer stays paused while modal remains open
      vi.advanceTimersByTime(10_000);
      expect(dismissRefinement).not.toHaveBeenCalled();

      // Reappears cleanly when ImportBackupModal closes (Continue in Background / Done / synced)
      rerender(
        <CasaOpsAppContext.Provider value={{ ...baseCtx, importModalOpen: false }}>
          <RefinementBar />
        </CasaOpsAppContext.Provider>,
      );
      expect(screen.getByText("Backup imported")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Restore Previous Data/i })).toBeInTheDocument();

      vi.advanceTimersByTime(5_000);
      expect(dismissRefinement).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("wires add_occurrence_note promotion button to openOccurrenceNotePopover (AC-4)", () => {
    const openOccurrenceNotePopover = vi.fn();
    const ctx = createMockAppContext({
      graph: buildSampleGraph(),
      today: TODAY,
      openOccurrenceNotePopover,
      refinement: makeRefinement({
        summary: "Marked done · Next due Jul 10",
        showDatePresets: false,
        showNoteAction: false,
        promotions: [
          {
            label: "Add note",
            kind: "add_occurrence_note",
            entityId: "task_1",
            entryId: "tl_occ_1",
          },
        ],
      }),
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <RefinementBar />
      </CasaOpsAppContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    expect(openOccurrenceNotePopover).toHaveBeenCalledWith({
      taskId: "task_1",
      entryId: "tl_occ_1",
    });
  });
});

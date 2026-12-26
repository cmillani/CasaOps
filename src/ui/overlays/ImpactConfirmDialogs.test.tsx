import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createDeliverable, createEmptyGraph, createGate, createTask } from "../../domain";
import { createMockAppContext } from "../../test/uiTestHelpers";
import {
  CasaOpsAppContext,
  type CasaOpsAppContextValue,
  type PendingDialogState,
} from "../state/context";
import {
  CasaOpsSyncContext,
  type CasaOpsSyncContextValue,
  DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
} from "../state/syncContext";
import { ImpactConfirmDialogs } from "./ImpactConfirmDialogs";

const NOW = "2026-04-10T10:00:00Z";

function buildGraph() {
  let graph = createEmptyGraph();
  const t1 = createTask(graph, { title: "Order tile samples" }, { now: NOW, nextId: () => "t1" });
  if (!t1.ok) throw new Error(t1.error.message);
  graph = t1.value.graph;

  const t2 = createTask(graph, { title: "Install tile" }, { now: NOW, nextId: () => "t2" });
  if (!t2.ok) throw new Error(t2.error.message);
  graph = t2.value.graph;

  const t3 = createTask(graph, { title: "Grouting step" }, { now: NOW, nextId: () => "t3" });
  if (!t3.ok) throw new Error(t3.error.message);
  graph = t3.value.graph;

  const t4 = createTask(graph, { title: "Deferred follow-up" }, { now: NOW, nextId: () => "t4" });
  if (!t4.ok) throw new Error(t4.error.message);
  graph = t4.value.graph;

  const t5 = createTask(graph, { title: "Parent prep task" }, { now: NOW, nextId: () => "t5" });
  if (!t5.ok) throw new Error(t5.error.message);
  graph = t5.value.graph;

  const t6 = createTask(graph, { title: "Child subtask" }, { now: NOW, nextId: () => "t6" });
  if (!t6.ok) throw new Error(t6.error.message);
  graph = t6.value.graph;

  const d1 = createDeliverable(
    graph,
    { title: "Bathroom Floor" },
    { now: NOW, nextId: () => "d1" },
  );
  if (!d1.ok) throw new Error(d1.error.message);
  graph = d1.value.graph;

  const g1 = createGate(graph, { title: "Permit Signoff" }, { now: NOW, nextId: () => "g1" });
  if (!g1.ok) throw new Error(g1.error.message);
  graph = g1.value.graph;

  return graph;
}

function renderDialog(
  pendingDialog: PendingDialogState | null,
  overrides: Partial<CasaOpsAppContextValue> = {},
) {
  const ctx = createMockAppContext({
    graph: buildGraph(),
    pendingDialog,
    ...overrides,
  });
  const rendered = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <ImpactConfirmDialogs />
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, ...rendered };
}

describe("ImpactConfirmDialogs", () => {
  it("renders nothing when pendingDialog is null", () => {
    const { container } = renderDialog(null);
    expect(container.firstChild).toBeNull();
  });

  it("renders DeferImpactDialog with all consequence sections and Keep Active / Defer Anyway actions", async () => {
    const user = userEvent.setup();
    const { ctx } = renderDialog({
      kind: "defer",
      entityId: "t1",
      impact: {
        newly_effectively_deferred_task_ids: ["t6"],
        blocked_active_dependents: [{ dependent_id: "t2", deferred_blocker_ids: ["t1"] }],
        stalled_active_deliverable_ids: ["d1"],
        stalled_active_parent_task_ids: ["t5"],
        undelegated_locked_gate_ids: ["g1"],
        remaining_active_shared_task_ids: [],
        has_active_impact: true,
      },
    });

    expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
    expect(screen.getByText(/Order tile samples/i)).toBeInTheDocument();
    expect(screen.getByText("Install tile")).toBeInTheDocument();
    expect(screen.getByText("Bathroom Floor")).toBeInTheDocument();
    expect(screen.getByText("Parent prep task")).toBeInTheDocument();
    expect(screen.getByText("Permit Signoff")).toBeInTheDocument();
    expect(screen.getByText("Child subtask")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Keep Active" }));
    expect(ctx.closePendingDialog).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Defer Anyway" }));
    expect(ctx.confirmDeferEntity).toHaveBeenCalledWith("t1");
  });

  it("renders CancelImpactDialog including unblocked, still-blocked, deferred direct dependents, and transitive count", async () => {
    const user = userEvent.setup();
    const { ctx } = renderDialog({
      kind: "cancel",
      entityId: "t1",
      impact: {
        direct_dependents_becoming_unblocked_ids: ["t2"],
        direct_dependents_remaining_blocked_ids: ["t3"],
        deferred_direct_dependent_ids: ["t4"],
        transitive_downstream_count: 5,
        parent_task_outcome: "none",
        parent_task_id: null,
        done_sibling_count: 0,
        canceled_sibling_count: 0,
      },
    });

    expect(screen.getByText(/Becomes unblocked now/i)).toBeInTheDocument();
    expect(screen.getByText("Install tile")).toBeInTheDocument();
    expect(screen.getByText(/Still blocked by other open prerequisites/i)).toBeInTheDocument();
    expect(screen.getByText("Grouting step")).toBeInTheDocument();
    expect(screen.getByText(/Paused \(deferred\) direct dependents/i)).toBeInTheDocument();
    expect(screen.getByText("Deferred follow-up")).toBeInTheDocument();
    expect(screen.getByText(/Affects 5 total downstream items/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Keep Active" }));
    expect(ctx.closePendingDialog).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Cancel Item" }));
    expect(ctx.confirmCancelEntity).toHaveBeenCalledWith("t1");
  });

  it("renders EmptyDeliverableDoneDialog and completes with skipEmptyDeliverableConfirm", async () => {
    const user = userEvent.setup();
    const { ctx } = renderDialog({ kind: "empty_deliverable_done", entityId: "d1" });

    expect(screen.getByText(/Bathroom Floor/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /mark done anyway/i }));
    expect(ctx.completeOrUnlock).toHaveBeenCalledWith("d1", { skipEmptyDeliverableConfirm: true });
    expect(ctx.closePendingDialog).toHaveBeenCalledTimes(1);
  });

  it("renders RollbackConfirmDialog with change count, backup option, and confirm", async () => {
    const user = userEvent.setup();
    const { ctx } = renderDialog({ kind: "rollback", unexportedChangeCount: 3 });

    expect(screen.getByText(/3 newer changes/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /save backup file/i }));
    expect(ctx.exportBackupJson).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /restore previous data/i }));
    expect(ctx.confirmRestorePreImportBackup).toHaveBeenCalledTimes(1);
  });

  it("renders clear_all respecting isUnmodifiedDemo (skips export prompt for unmodified demo)", async () => {
    const user = userEvent.setup();
    const { ctx, unmount } = renderDialog({
      kind: "clear_all",
      unexportedChangeCount: 4,
      isUnmodifiedDemo: true,
    });

    expect(screen.queryByRole("button", { name: /save backup file/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /clear sample data/i }));
    expect(ctx.confirmClearLocalData).toHaveBeenCalledTimes(1);
    unmount();

    const { ctx: ctx2 } = renderDialog({
      kind: "clear_all",
      unexportedChangeCount: 4,
      isUnmodifiedDemo: false,
    });

    expect(screen.getByRole("button", { name: /save backup file/i })).toBeInTheDocument();
    expect(screen.getByText(/4 unbacked-up changes/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /clear all data/i }));
    expect(ctx2.confirmClearLocalData).toHaveBeenCalledTimes(1);
  });

  it("renders discard_unsaved with Download Unsaved Backup and Discard & Reload", async () => {
    const user = userEvent.setup();
    const { ctx } = renderDialog({ kind: "discard_unsaved" });

    await user.click(screen.getByRole("button", { name: /download unsaved backup/i }));
    expect(ctx.downloadUnsavedBackup).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /discard & reload/i }));
    expect(ctx.confirmDiscardUnsaved).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape and traps/restores focus", () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Trigger";
    document.body.appendChild(trigger);
    trigger.focus();

    const ctx = createMockAppContext({
      graph: buildGraph(),
      pendingDialog: { kind: "discard_unsaved" },
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <ImpactConfirmDialogs />
      </CasaOpsAppContext.Provider>,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Tab wraps around inside dialog
    const buttons = within(dialog).getAllByRole("button");
    const lastButton = buttons[buttons.length - 1];
    const firstButton = buttons[0];
    if (!lastButton || !firstButton) throw new Error("Expected dialog buttons");
    lastButton.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(firstButton);

    // Escape closes dialog
    fireEvent.keyDown(window, { key: "Escape" });
    expect(ctx.closePendingDialog).toHaveBeenCalledTimes(1);

    // Closing dialog restores focus to trigger
    rerender(
      <CasaOpsAppContext.Provider value={{ ...ctx, pendingDialog: null }}>
        <ImpactConfirmDialogs />
      </CasaOpsAppContext.Provider>,
    );
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it("shows explicit 2-way Cloud Sync choice, snapshot breakdown, conflict routing, and disconnect failure abort on rollback", async () => {
    const user = userEvent.setup();
    const callOrder: string[] = [];
    const confirmRestorePreImportBackup = vi.fn(async () => {
      callOrder.push("restore");
      return true;
    });
    const syncNow = vi.fn(async () => {
      callOrder.push("syncNow");
      return true;
    });
    const reopenSyncConflict = vi.fn(async () => {
      callOrder.push("reopenConflict");
      return true;
    });
    const disconnectSyncForLocalAction = vi.fn(async () => {
      callOrder.push("disconnect");
      return true;
    });

    const ctx = createMockAppContext({
      graph: buildGraph(),
      pendingDialog: { kind: "rollback", unexportedChangeCount: 2 },
      preImportBackup: {
        kind: "pre_import_backup",
        saved_at: "2026-04-14T12:00:00Z",
        original_revision: 3,
        original_exported_at: "2026-04-14T11:00:00Z",
        original_last_modified_at: "2026-04-14T11:30:00Z",
        original_unexported_change_count: 0,
        summary: {
          spaces: 2,
          gates: 1,
          deliverables: 1,
          tasks: 4,
          bundles: 0,
          contacts: 1,
          edges: 2,
          timeline_entries: 0,
          reference_specs: 0,
          cancellation_reviews: 0,
        },
      },
      confirmRestorePreImportBackup,
    });
    const syncCtx: CasaOpsSyncContextValue = {
      ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
      isConfigured: true,
      isConnected: true,
      isSignedIn: true,
      syncNow,
      reopenSyncConflict,
      disconnectSyncForLocalAction,
    };

    const { unmount } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <CasaOpsSyncContext.Provider value={syncCtx}>
          <ImpactConfirmDialogs />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    expect(
      screen.getByRole("heading", { name: /Previous household snapshot/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Saved 2026-04-14 · 9 items \(4 tasks, 2 spaces, 1 contact, 2 other\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/replaces your household plan on this device and all synced devices\./i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Restore & Sync to All Devices/i }));
    expect(callOrder).toEqual(["restore", "syncNow"]);
    unmount();

    // Disconnect Sync & Restore Locally
    callOrder.length = 0;
    const { unmount: unmount2 } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <CasaOpsSyncContext.Provider value={syncCtx}>
          <ImpactConfirmDialogs />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    await user.click(screen.getByRole("button", { name: /Disconnect Sync & Restore Locally/i }));
    expect(callOrder).toEqual(["disconnect", "restore"]);
    unmount2();

    // Active conflict routes Restore & Sync to All Devices to reopenSyncConflict
    callOrder.length = 0;
    const { unmount: unmount3 } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <CasaOpsSyncContext.Provider
          value={{
            ...syncCtx,
            sync: {
              ...syncCtx.sync,
              status: "conflict",
              conflict: {
                kind: "concurrent_conflict",
                household_id: "home",
                household_name: "North House",
                local: {
                  label: "This Device",
                  summary: {
                    spaces: 0,
                    gates: 0,
                    deliverables: 0,
                    tasks: 0,
                    bundles: 0,
                    contacts: 0,
                    edges: 0,
                    timeline_entries: 0,
                    reference_specs: 0,
                    cancellation_reviews: 0,
                  },
                  last_modified_at: null,
                  updated_by_label: null,
                  revision: 1,
                  schema_version: 2,
                  snapshot: {
                    schema_version: 2,
                    exported_at: NOW,
                    payload: createEmptyGraph(),
                  },
                },
                remote: null,
                diff: null,
                local_exceeds_cloud_limit: false,
                remote_schema_unsupported: false,
              },
            },
          }}
        >
          <ImpactConfirmDialogs />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    await user.click(screen.getByRole("button", { name: /Restore & Sync to All Devices/i }));
    expect(callOrder).toEqual(["restore", "reopenConflict"]);
    unmount3();

    // Failed disconnect aborts restore and displays inline error alert
    callOrder.length = 0;
    const failedDisconnect = vi.fn(async () => false);
    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <CasaOpsSyncContext.Provider
          value={{
            ...syncCtx,
            disconnectSyncForLocalAction: failedDisconnect,
          }}
        >
          <ImpactConfirmDialogs />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    await user.click(screen.getByRole("button", { name: /Disconnect Sync & Restore Locally/i }));
    expect(callOrder).toEqual([]);
    expect(screen.getByRole("alert")).toHaveTextContent(/Could not disconnect Cloud Sync/i);
  });

  it("warns, disconnects with unmistakable label, aborts on failure, and blocks Escape/backdrop while submitting clear_all", async () => {
    const user = userEvent.setup();
    const callOrder: string[] = [];
    const deferred: { resolve: ((ok: boolean) => void) | null } = { resolve: null };
    const disconnectSyncForLocalAction = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          callOrder.push("disconnect");
          deferred.resolve = resolve;
        }),
    );
    const confirmClearLocalData = vi.fn(async () => {
      callOrder.push("clear");
      return true;
    });
    const closePendingDialog = vi.fn();

    const ctx = createMockAppContext({
      graph: buildGraph(),
      pendingDialog: { kind: "clear_all", unexportedChangeCount: 1, isUnmodifiedDemo: false },
      confirmClearLocalData,
      closePendingDialog,
    });
    const syncCtx: CasaOpsSyncContextValue = {
      ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
      isConfigured: true,
      isConnected: true,
      isSignedIn: true,
      disconnectSyncForLocalAction,
    };

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <CasaOpsSyncContext.Provider value={syncCtx}>
          <ImpactConfirmDialogs />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    expect(
      screen.getByText(
        /Your Cloud household data stays safe, but any offline edits not yet synced from this device will be permanently lost\./i,
      ),
    ).toBeInTheDocument();

    const clearBtn = screen.getByRole("button", { name: /Disconnect & Clear Local Data/i });
    fireEvent.click(clearBtn);
    expect(clearBtn).toBeDisabled();

    // While submitting, Escape and backdrop clicks MUST NOT dismiss the dialog
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: /Dismiss overlay/i }));
    expect(closePendingDialog).not.toHaveBeenCalled();

    // Resolve disconnect as failure -> shows inline error and aborts clear
    deferred.resolve?.(false);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Could not disconnect Cloud Sync/i);
    expect(callOrder).toEqual(["disconnect"]);

    // Retry with disconnect succeeding -> disconnects then clears
    disconnectSyncForLocalAction.mockImplementationOnce(async () => {
      callOrder.push("disconnect2");
      return true;
    });
    await user.click(screen.getByRole("button", { name: /Disconnect & Clear Local Data/i }));
    expect(callOrder).toEqual(["disconnect", "disconnect2", "clear"]);
  });
});

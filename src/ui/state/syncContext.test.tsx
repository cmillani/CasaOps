import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  CasaOpsSyncContext,
  type CasaOpsSyncContextValue,
  DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
  DEFAULT_UNCONFIGURED_SYNC_STATE,
  useCasaOpsSync,
} from "./syncContext";

function SyncContextProbe() {
  const ctx = useCasaOpsSync();
  return (
    <div>
      <span data-testid="sync-status">{ctx.sync.status}</span>
      <span data-testid="sync-configured">{String(ctx.isConfigured)}</span>
      <span data-testid="sync-connected">{String(ctx.isConnected)}</span>
      <span data-testid="sync-signed-in">{String(ctx.isSignedIn)}</span>
      <span data-testid="sync-modal-open">{String(ctx.isSyncModalOpen)}</span>
    </div>
  );
}

describe("syncContext (AC-1 unconfigured defaults & context hook)", () => {
  it("exposes exact unconfigured default state snapshot", () => {
    expect(DEFAULT_UNCONFIGURED_SYNC_STATE).toEqual({
      status: "unconfigured",
      user: null,
      active_household: null,
      available_households: [],
      watermark: null,
      conflict: null,
      conflict_dismissed: false,
      is_initial_pull_loading: false,
      payload_size_status: "ok",
      payload_byte_size: 0,
      queued_sync_completed_seq: 0,
      last_error: null,
      is_online: true,
      activity_phase: "idle",
    });
  });

  it("exposes safe no-op default context handlers that resolve cleanly", async () => {
    expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync).toBe(DEFAULT_UNCONFIGURED_SYNC_STATE);
    expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.isConfigured).toBe(false);
    expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.isConnected).toBe(false);
    expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.isSignedIn).toBe(false);
    expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.hasUnsyncedLocalChanges).toBe(false);
    expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.syncModalMode).toBeNull();
    expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.isSyncModalOpen).toBe(false);
    expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.getLatestSyncSnapshot()).toBe(
      DEFAULT_UNCONFIGURED_SYNC_STATE,
    );
    expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.postImportConflictContext).toBe(false);
    expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.backgroundImportUploadPending).toBe(false);
    expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.backgroundImportUploadNotice).toBeNull();
    expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.dataBackupMenuOpenRequestSeq).toBe(0);

    expect(() => DEFAULT_UNCONFIGURED_SYNC_CONTEXT.openSyncModal("auto")).not.toThrow();
    expect(() => DEFAULT_UNCONFIGURED_SYNC_CONTEXT.closeSyncModal()).not.toThrow();
    expect(() => DEFAULT_UNCONFIGURED_SYNC_CONTEXT.decideLaterSyncConflict()).not.toThrow();
    expect(() => DEFAULT_UNCONFIGURED_SYNC_CONTEXT.downloadBothSyncBackups()).not.toThrow();
    expect(() => DEFAULT_UNCONFIGURED_SYNC_CONTEXT.reloadAppForSync()).not.toThrow();
    expect(() => DEFAULT_UNCONFIGURED_SYNC_CONTEXT.cancelSignIn()).not.toThrow();
    expect(() =>
      DEFAULT_UNCONFIGURED_SYNC_CONTEXT.setPostImportConflictContext(true),
    ).not.toThrow();
    expect(() => DEFAULT_UNCONFIGURED_SYNC_CONTEXT.markBackgroundImportUpload()).not.toThrow();
    expect(() =>
      DEFAULT_UNCONFIGURED_SYNC_CONTEXT.dismissBackgroundImportUploadNotice(),
    ).not.toThrow();
    expect(() => DEFAULT_UNCONFIGURED_SYNC_CONTEXT.requestOpenDataBackupMenu()).not.toThrow();

    await expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.signInSync()).resolves.toBe(false);
    await expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.retryInitialSync()).resolves.toBe(false);
    await expect(
      DEFAULT_UNCONFIGURED_SYNC_CONTEXT.confirmSignOutSync({ eraseLocalDevice: false }),
    ).resolves.toBe(false);
    await expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.disconnectSyncForLocalAction()).resolves.toBe(
      false,
    );
    await expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.selectSyncHousehold("home")).resolves.toBe(
      false,
    );
    await expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.checkSyncAccessAgain()).resolves.toBe(false);
    await expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.syncNow()).resolves.toBe(false);
    await expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.reopenSyncConflict()).resolves.toBe(false);
    await expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.resolveSyncWithCloud()).resolves.toBe(false);
    await expect(DEFAULT_UNCONFIGURED_SYNC_CONTEXT.resolveSyncWithLocal()).resolves.toBe(false);
  });

  it("returns unconfigured defaults when used without a Provider", () => {
    render(<SyncContextProbe />);

    expect(screen.getByTestId("sync-status")).toHaveTextContent("unconfigured");
    expect(screen.getByTestId("sync-configured")).toHaveTextContent("false");
    expect(screen.getByTestId("sync-connected")).toHaveTextContent("false");
    expect(screen.getByTestId("sync-signed-in")).toHaveTextContent("false");
    expect(screen.getByTestId("sync-modal-open")).toHaveTextContent("false");
  });

  it("reads provided sync context values from CasaOpsSyncContext.Provider", () => {
    const providedValue: CasaOpsSyncContextValue = {
      ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
      sync: {
        ...DEFAULT_UNCONFIGURED_SYNC_STATE,
        status: "synced",
      },
      isConfigured: true,
      isConnected: true,
      isSignedIn: true,
      syncModalMode: "auto",
      isSyncModalOpen: true,
    };

    render(
      <CasaOpsSyncContext.Provider value={providedValue}>
        <SyncContextProbe />
      </CasaOpsSyncContext.Provider>,
    );

    expect(screen.getByTestId("sync-status")).toHaveTextContent("synced");
    expect(screen.getByTestId("sync-configured")).toHaveTextContent("true");
    expect(screen.getByTestId("sync-connected")).toHaveTextContent("true");
    expect(screen.getByTestId("sync-signed-in")).toHaveTextContent("true");
    expect(screen.getByTestId("sync-modal-open")).toHaveTextContent("true");
  });
});

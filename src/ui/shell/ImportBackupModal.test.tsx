import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyGraph, err, ok } from "../../domain";
import type { CasaOpsPayloadSummary, ImportPreview, StorageError } from "../../storage";
import { createMockAppContext } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import {
  CasaOpsSyncContext,
  type CasaOpsSyncContextValue,
  DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
} from "../state/syncContext";
import { ImportBackupModal } from "./ImportBackupModal";

const EMPTY_SUMMARY: CasaOpsPayloadSummary = {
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
};

function makePreview(
  overrides: Partial<ImportPreview<CasaOpsPayloadSummary>> = {},
): ImportPreview<CasaOpsPayloadSummary> {
  return {
    current_state: "valid",
    current_revision: 3,
    current_summary: {
      spaces: 2,
      gates: 1,
      deliverables: 1,
      tasks: 5,
      bundles: 1,
      contacts: 2,
      edges: 4,
      timeline_entries: 0,
      reference_specs: 0,
      cancellation_reviews: 0,
    },
    current_last_modified_at: "2026-04-15T10:00:00Z",
    current_unexported_change_count: 2,
    incoming_summary: {
      spaces: 3,
      gates: 2,
      deliverables: 2,
      tasks: 7,
      bundles: 1,
      contacts: 3,
      edges: 6,
      timeline_entries: 0,
      reference_specs: 0,
      cancellation_reviews: 0,
    },
    incoming_exported_at: "2026-04-14T08:00:00Z",
    incoming_schema_version: 1,
    incoming_checksum: "sha256-mock",
    normalized_defaults_applied: false,
    current_schema_version: 1,
    current_snapshot_exported_at: "2026-04-15T10:00:00Z",
    current_last_exported_at: "2026-04-14T08:00:00Z",
    has_existing_data: true,
    will_create_pre_import_backup: true,
    migrated_from_version: null,
    is_incoming_older_than_current: false,
    is_identical_to_current: false,
    ...overrides,
  };
}

function createDeferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolveFn: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  return { promise, resolve: resolveFn };
}

function renderImportModal(overrides: Partial<CasaOpsAppContextValue> = {}) {
  const ctx = createMockAppContext({
    importModalOpen: true,
    ...overrides,
  });
  const utils = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <ImportBackupModal />
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, ...utils };
}

afterEach(() => {
  cleanup();
});

describe("ImportBackupModal", () => {
  it("renders nothing when closed", () => {
    const { container } = renderImportModal({ importModalOpen: false });
    expect(container.firstChild).toBeNull();
  });

  it("uploads a .json file and automatically runs preview validation", async () => {
    const user = userEvent.setup();
    const preview = makePreview({ is_identical_to_current: true });
    const previewImportJson = vi.fn(async () => ok(preview));

    renderImportModal({ previewImportJson });

    const fileInput = screen.getByLabelText(/Choose a CasaOps JSON backup file/i);
    const file = new File(['{"schema_version":1}'], "casaops-backup-2026-04-15.json", {
      type: "application/json",
    });
    await user.upload(fileInput, file);

    expect(await screen.findByText(/Backup matches your current data/i)).toBeTruthy();
    expect(previewImportJson).toHaveBeenCalledWith('{"schema_version":1}');

    // Go back to Step 1
    await user.click(screen.getByRole("button", { name: /Choose Different File/i }));
    expect(screen.getByLabelText(/Paste backup JSON/i)).toBeTruthy();
  });

  it("shows plain-English error lead and expandable technical details across validation error codes", async () => {
    const user = userEvent.setup();
    const errors: readonly { readonly err: StorageError; readonly expectedText: RegExp }[] = [
      {
        err: {
          code: "INVALID_SNAPSHOT",
          message: "Snapshot schema validation failed",
          issues: [
            {
              code: "UNKNOWN_FIELD",
              path: "data.tasks.t1.unknown_col",
              message: "Unexpected field",
              allowed_fields: ["id", "title", "status"],
            },
          ],
        },
        expectedText: /Some fields aren't recognized/i,
      },
      {
        err: {
          code: "INVALID_SNAPSHOT",
          message: "Dependency cycle detected",
          issues: [
            {
              code: "CYCLE_DETECTED",
              path: "data.edges",
              message: "Circular dependency between t1 and t2",
            },
          ],
        },
        expectedText: /Circular dependency found/i,
      },
      {
        err: { code: "INVALID_JSON", message: "Unexpected token" },
        expectedText: /The file is not valid JSON/i,
      },
      {
        err: { code: "PAYLOAD_TOO_LARGE", message: "Exceeds 10MB" },
        expectedText: /too large to import/i,
      },
      {
        err: { code: "UNSUPPORTED_SCHEMA_VERSION", message: "v9 unsupported" },
        expectedText: /created by a newer version of CasaOps/i,
      },
      {
        err: { code: "MIGRATION_FAILED", message: "Migration broke" },
        expectedText: /could not be upgraded safely/i,
      },
    ];

    const previewImportJson = vi.fn();
    for (const item of errors) {
      previewImportJson.mockResolvedValueOnce(err(item.err));
    }

    renderImportModal({ previewImportJson });
    const textarea = screen.getByLabelText(/Paste backup JSON/i);
    await user.click(textarea);
    await user.paste('{"bad":true}');

    for (let i = 0; i < errors.length; i += 1) {
      const errorEntry = errors[i];
      if (errorEntry === undefined) continue;
      await user.click(screen.getByRole("button", { name: /Validate Backup/i }));
      expect(
        await screen.findByText(
          /This file couldn't be imported — your current household data was not changed/i,
        ),
      ).toBeTruthy();
      expect(await screen.findByText(errorEntry.expectedText)).toBeTruthy();

      const detailsToggle = screen.getByRole("button", { name: /Technical details/i });
      expect(detailsToggle.getAttribute("aria-expanded")).toBe("false");
      await user.click(detailsToggle);
      expect(detailsToggle.getAttribute("aria-expanded")).toBe("true");
      if (i === 0) {
        expect(screen.getByText(/data\.tasks\.t1\.unknown_col/i)).toBeTruthy();
        expect(screen.getByText(/id, title, status/i)).toBeTruthy();
      }
    }
  });

  it("renders side-by-side preview, banners, safety backup checked by default, and allows unchecking", async () => {
    const user = userEvent.setup();
    const preview = makePreview({
      is_incoming_older_than_current: true,
      migrated_from_version: 0,
      incoming_schema_version: 1,
    });
    const previewImportJson = vi.fn(async () => ok(preview));
    const commitImportJson = vi.fn(async () => ({
      ok: true as const,
      preImportBackupSaved: true,
    }));
    const closeImportModal = vi.fn();

    renderImportModal({ previewImportJson, commitImportJson, closeImportModal });

    const textarea = screen.getByLabelText(/Paste backup JSON/i);
    await user.click(textarea);
    await user.paste('{"schema_version":1}');
    await user.click(screen.getByRole("button", { name: /Validate Backup/i }));

    expect(await screen.findByRole("heading", { name: /Current Device/i })).toBeTruthy();
    expect(screen.getByRole("heading", { name: /Incoming Backup/i })).toBeTruthy();
    expect(
      screen.getByText(/Incoming backup appears older than data on this device/i),
    ).toBeTruthy();
    expect(screen.getByText(/Will upgrade from backup format v0 to v1/i)).toBeTruthy();
    expect(screen.getByText(/replaces all local data on this device/i)).toBeTruthy();

    const safetyCheckbox = screen.getByRole("checkbox", {
      name: /Download current device backup before replacing/i,
    }) as HTMLInputElement;
    expect(safetyCheckbox.checked).toBe(true);

    // Uncheck and re-check to verify toggle
    await user.click(safetyCheckbox);
    expect(safetyCheckbox.checked).toBe(false);
    await user.click(safetyCheckbox);
    expect(safetyCheckbox.checked).toBe(true);

    await user.click(screen.getByRole("button", { name: /Replace Local Data/i }));
    await vi.waitFor(() => {
      expect(commitImportJson).toHaveBeenCalledWith(
        '{"schema_version":1}',
        expect.objectContaining({
          expectedRevision: 3,
          exportCurrentFirst: true,
          onStageChange: expect.any(Function),
        }),
      );
      expect(closeImportModal).toHaveBeenCalledTimes(1);
    });
  });

  it("omits safety export checkbox on corrupt and migration_failed states and offers raw recovery export", async () => {
    const user = userEvent.setup();
    for (const currentState of ["corrupt", "migration_failed"] as const) {
      const preview = makePreview({
        current_state: currentState,
        current_summary: null,
        current_last_modified_at: null,
      });
      const previewImportJson = vi.fn(async () => ok(preview));
      const exportRawRecoveryJson = vi.fn(async () => true);
      const commitImportJson = vi.fn(async () => ({
        ok: true as const,
        preImportBackupSaved: false,
      }));

      const { unmount } = renderImportModal({
        previewImportJson,
        exportRawRecoveryJson,
        commitImportJson,
      });

      const textarea = screen.getByLabelText(/Paste backup JSON/i);
      await user.click(textarea);
      await user.paste('{"schema_version":1}');
      await user.click(screen.getByRole("button", { name: /Validate Backup/i }));

      await screen.findByRole("button", { name: /Download raw recovery copy first/i });
      expect(
        screen.queryByRole("checkbox", {
          name: /Download current device backup before replacing/i,
        }),
      ).toBeNull();

      await user.click(screen.getByRole("button", { name: /Download raw recovery copy first/i }));
      expect(exportRawRecoveryJson).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole("button", { name: /Replace Local Data/i }));
      await vi.waitFor(() => {
        expect(commitImportJson).toHaveBeenCalledWith(
          '{"schema_version":1}',
          expect.objectContaining({
            expectedRevision: 3,
            exportCurrentFirst: false,
            onStageChange: expect.any(Function),
          }),
        );
      });
      unmount();
    }
  });

  it("disables Replace Local Data on unsupported_version state and offers raw recovery + reload", async () => {
    const user = userEvent.setup();
    const preview = makePreview({
      current_state: "unsupported_version",
      current_summary: null,
    });
    const previewImportJson = vi.fn(async () => ok(preview));
    const exportRawRecoveryJson = vi.fn(async () => true);

    renderImportModal({ previewImportJson, exportRawRecoveryJson });

    const textarea = screen.getByLabelText(/Paste backup JSON/i);
    await user.click(textarea);
    await user.paste('{"schema_version":1}');
    await user.click(screen.getByRole("button", { name: /Validate Backup/i }));

    const replaceBtn = (await screen.findByRole("button", {
      name: /Replace Local Data/i,
    })) as HTMLButtonElement;
    expect(replaceBtn.disabled).toBe(true);
    expect(screen.getByText(/Stored data belongs to a newer version of CasaOps/i)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Download Raw Recovery File/i }));
    expect(exportRawRecoveryJson).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /Reload App/i })).toBeTruthy();
  });

  it("commits directly when current_state is empty", async () => {
    const user = userEvent.setup();
    const preview = makePreview({
      current_state: "empty",
      current_summary: EMPTY_SUMMARY,
      current_revision: 0,
    });
    const previewImportJson = vi.fn(async () => ok(preview));
    const commitImportJson = vi.fn(async () => ({
      ok: true as const,
      preImportBackupSaved: false,
    }));

    renderImportModal({ previewImportJson, commitImportJson });

    const textarea = screen.getByLabelText(/Paste backup JSON/i);
    await user.click(textarea);
    await user.paste('{"schema_version":1}');
    await user.click(screen.getByRole("button", { name: /Validate Backup/i }));

    await screen.findByRole("button", { name: /Replace Local Data/i });
    expect(
      screen.queryByRole("checkbox", { name: /Download current device backup before replacing/i }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: /Replace Local Data/i }));
    await vi.waitFor(() => {
      expect(commitImportJson).toHaveBeenCalledWith(
        '{"schema_version":1}',
        expect.objectContaining({
          expectedRevision: 0,
          exportCurrentFirst: false,
          onStageChange: expect.any(Function),
        }),
      );
    });
  });

  it("handles REVISION_CONFLICT by reloading and refreshing preview, and surfaces non-conflict commit errors", async () => {
    const user = userEvent.setup();
    const initialPreview = makePreview({ current_revision: 3 });
    const refreshedPreview = makePreview({ current_revision: 4 });
    const previewImportJson = vi
      .fn()
      .mockResolvedValueOnce(ok(initialPreview))
      .mockResolvedValueOnce(ok(refreshedPreview));
    const reloadFromStorage = vi.fn(async () => undefined);
    const commitImportJson = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        error: {
          code: "REVISION_CONFLICT" as const,
          message: "Stale revision",
        },
      })
      .mockResolvedValueOnce({
        ok: false as const,
        error: {
          code: "STORAGE_UNAVAILABLE" as const,
          message: "Safety backup export failed",
        },
      })
      .mockResolvedValueOnce({
        ok: true as const,
        preImportBackupSaved: true,
      });

    renderImportModal({ previewImportJson, reloadFromStorage, commitImportJson });

    const textarea = screen.getByLabelText(/Paste backup JSON/i);
    await user.click(textarea);
    await user.paste('{"schema_version":1}');
    await user.click(screen.getByRole("button", { name: /Validate Backup/i }));

    await user.click(await screen.findByRole("button", { name: /Replace Local Data/i }));

    expect(
      await screen.findByText(
        /Data changed in another window — preview refreshed\. Review and confirm again\./i,
      ),
    ).toBeTruthy();
    expect(reloadFromStorage).toHaveBeenCalledTimes(1);
    expect(previewImportJson).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");

    await user.click(screen.getByRole("button", { name: /Replace Local Data/i }));
    expect(await screen.findByText(/Safety backup export failed/i)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Replace Local Data/i }));
    await vi.waitFor(() => {
      expect(commitImportJson).toHaveBeenLastCalledWith(
        '{"schema_version":1}',
        expect.objectContaining({
          expectedRevision: 4,
          exportCurrentFirst: true,
          onStageChange: expect.any(Function),
        }),
      );
    });
  });

  it("closes on Escape and backdrop click", async () => {
    const user = userEvent.setup();
    const closeImportModal = vi.fn();

    renderImportModal({ closeImportModal });

    await user.keyboard("{Escape}");
    expect(closeImportModal).toHaveBeenCalledTimes(1);

    const backdrop = screen.getByRole("button", { name: /Close Import Backup backdrop/i });
    await user.click(backdrop);
    expect(closeImportModal).toHaveBeenCalledTimes(2);
  });

  it("shows explicit 2-way Cloud Sync choice when connected: Import & Sync to All Devices vs Disconnect Sync & Import Locally", async () => {
    const user = userEvent.setup();
    const preview = makePreview({ current_revision: 5 });
    const previewImportJson = vi.fn(async () => ok(preview));
    const commitImportJson = vi.fn(async () => ({
      ok: true as const,
      preImportBackupSaved: true,
    }));
    const closeImportModal = vi.fn();
    const syncNow = vi.fn(async () => true);
    const disconnectSyncForLocalAction = vi.fn(async () => true);

    const syncedSnapshot = {
      ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
      status: "synced" as const,
    };

    const syncCtx: CasaOpsSyncContextValue = {
      ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
      isConfigured: true,
      isConnected: true,
      isSignedIn: true,
      sync: syncedSnapshot,
      getLatestSyncSnapshot: () => syncedSnapshot,
      syncNow,
      disconnectSyncForLocalAction,
    };

    const ctx = createMockAppContext({
      importModalOpen: true,
      previewImportJson,
      commitImportJson,
      closeImportModal,
    });

    const { unmount } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <CasaOpsSyncContext.Provider value={syncCtx}>
          <ImportBackupModal />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    const textarea = screen.getByLabelText(/Paste backup JSON/i);
    await user.click(textarea);
    await user.paste('{"schema_version":1}');
    await user.click(screen.getByRole("button", { name: /Validate Backup/i }));

    expect(
      await screen.findByText(
        /Replaces your household plan on this device and all synced devices\./i,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Replace Local Data$/i })).toBeNull();

    // Option 1: Import & Sync to All Devices -> commits import then calls syncNow
    await user.click(screen.getByRole("button", { name: /Import & Sync to All Devices/i }));
    await vi.waitFor(() => {
      expect(commitImportJson).toHaveBeenCalledTimes(1);
      expect(syncNow).toHaveBeenCalledTimes(1);
      expect(closeImportModal).toHaveBeenCalledTimes(1);
    });
    expect(disconnectSyncForLocalAction).not.toHaveBeenCalled();
    unmount();

    // Option 2: Disconnect Sync & Import Locally -> disconnects FIRST, then commits without syncNow
    const callOrder: string[] = [];
    const orderedDisconnect = vi.fn(async () => {
      callOrder.push("disconnect");
      return true;
    });
    const orderedCommit = vi.fn(async () => {
      callOrder.push("commit");
      return { ok: true as const, preImportBackupSaved: true };
    });
    const syncNow2 = vi.fn(async () => true);

    const ctx2 = createMockAppContext({
      importModalOpen: true,
      previewImportJson,
      commitImportJson: orderedCommit,
      closeImportModal,
    });
    const { unmount: unmount2 } = render(
      <CasaOpsAppContext.Provider value={ctx2}>
        <CasaOpsSyncContext.Provider
          value={{
            ...syncCtx,
            syncNow: syncNow2,
            disconnectSyncForLocalAction: orderedDisconnect,
          }}
        >
          <ImportBackupModal />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    const textarea2 = screen.getByLabelText(/Paste backup JSON/i);
    await user.click(textarea2);
    await user.paste('{"schema_version":1}');
    await user.click(screen.getByRole("button", { name: /Validate Backup/i }));

    await user.click(
      await screen.findByRole("button", { name: /Disconnect Sync & Import Locally/i }),
    );
    await vi.waitFor(() => {
      expect(callOrder).toEqual(["disconnect", "commit"]);
    });
    expect(syncNow2).not.toHaveBeenCalled();
    unmount2();

    // Active conflict: Import & Sync to All Devices calls reopenSyncConflict instead of syncNow
    const reopenSyncConflict = vi.fn(async () => true);
    const syncNowConflict = vi.fn(async () => true);
    const commitConflict = vi.fn(async () => ({ ok: true as const, preImportBackupSaved: true }));
    const conflictSnapshot = {
      ...syncCtx.sync,
      status: "conflict" as const,
      conflict: {
        kind: "concurrent_conflict" as const,
        household_id: "home",
        household_name: "North House",
        local: {
          label: "This Device",
          summary: EMPTY_SUMMARY,
          last_modified_at: null,
          updated_by_label: null,
          revision: 2,
          schema_version: 2,
          snapshot: {
            schema_version: 2,
            exported_at: "2026-04-14T00:00:00Z",
            payload: createEmptyGraph(),
          },
        },
        remote: null,
        diff: null,
        local_exceeds_cloud_limit: false,
        remote_schema_unsupported: false,
      },
    };
    const ctx3 = createMockAppContext({
      importModalOpen: true,
      previewImportJson,
      commitImportJson: commitConflict,
      closeImportModal: vi.fn(),
    });
    const { unmount: unmount3 } = render(
      <CasaOpsAppContext.Provider value={ctx3}>
        <CasaOpsSyncContext.Provider
          value={{
            ...syncCtx,
            sync: conflictSnapshot,
            getLatestSyncSnapshot: () => conflictSnapshot,
            syncNow: syncNowConflict,
            reopenSyncConflict,
          }}
        >
          <ImportBackupModal />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    await user.click(screen.getByLabelText(/Paste backup JSON/i));
    await user.paste('{"schema_version":1}');
    await user.click(screen.getByRole("button", { name: /Validate Backup/i }));
    await user.click(await screen.findByRole("button", { name: /Import & Sync to All Devices/i }));
    await vi.waitFor(() => {
      expect(reopenSyncConflict).toHaveBeenCalledTimes(1);
    });
    expect(syncNowConflict).not.toHaveBeenCalled();
    unmount3();

    // Failed disconnect aborts import and displays inline error alert
    const failedDisconnect = vi.fn(async () => false);
    const abortedCommit = vi.fn(async () => ({ ok: true as const, preImportBackupSaved: true }));
    const ctx4 = createMockAppContext({
      importModalOpen: true,
      previewImportJson,
      commitImportJson: abortedCommit,
      closeImportModal: vi.fn(),
    });
    render(
      <CasaOpsAppContext.Provider value={ctx4}>
        <CasaOpsSyncContext.Provider
          value={{
            ...syncCtx,
            disconnectSyncForLocalAction: failedDisconnect,
          }}
        >
          <ImportBackupModal />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );
    await user.click(screen.getByLabelText(/Paste backup JSON/i));
    await user.paste('{"schema_version":1}');
    await user.click(screen.getByRole("button", { name: /Validate Backup/i }));
    await user.click(
      await screen.findByRole("button", { name: /Disconnect Sync & Import Locally/i }),
    );
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(abortedCommit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Could not disconnect Cloud Sync");
  });

  describe("AC-3: Staged JSON backup import, cancelable read & paint yield", () => {
    it("enters cancelable reading_file stage and discards late read completion when cancelled", async () => {
      const user = userEvent.setup();
      const deferredText = createDeferred<string>();
      const previewImportJson = vi.fn(async () => ok(makePreview()));
      const closeImportModal = vi.fn();

      renderImportModal({ previewImportJson, closeImportModal });

      const fileInput = screen.getByLabelText(
        /Choose a CasaOps JSON backup file/i,
      ) as HTMLInputElement;
      const file = new File(['{"schema_version":1}'], "slow-backup.json", {
        type: "application/json",
      });
      vi.spyOn(file, "text").mockReturnValue(deferredText.promise);

      await user.upload(fileInput, file);

      const dialog = screen.getByRole("dialog");
      expect(dialog.getAttribute("aria-busy")).toBe("true");
      expect(screen.getByRole("status").textContent).toContain("Reading household backup file…");

      // Dismiss controls stay enabled during reading_file
      const cancelBtn = screen.getByRole("button", { name: /^Cancel$/i }) as HTMLButtonElement;
      const closeBtn = screen.getByRole("button", {
        name: /Close Import Backup dialog/i,
      }) as HTMLButtonElement;
      expect(cancelBtn.disabled).toBe(false);
      expect(closeBtn.disabled).toBe(false);

      await user.click(cancelBtn);

      expect(closeImportModal).toHaveBeenCalledTimes(1);
      expect(dialog.getAttribute("aria-busy")).toBe("false");
      expect(screen.queryByText(/Reading household backup file…/i)).toBeNull();
      expect(screen.queryByText(/Selected: slow-backup\.json/i)).toBeNull();
      expect(fileInput.value).toBe("");

      // Late resolution after cancel is silently discarded
      deferredText.resolve('{"schema_version":1}');
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 30));

      expect(previewImportJson).not.toHaveBeenCalled();
      expect(screen.queryByRole("heading", { name: /Current Device/i })).toBeNull();
    });

    it("allows Escape to cancel reading_file and discards late file completion", async () => {
      const user = userEvent.setup();
      const deferredText = createDeferred<string>();
      const previewImportJson = vi.fn(async () => ok(makePreview()));
      const closeImportModal = vi.fn();

      renderImportModal({ previewImportJson, closeImportModal });

      const fileInput = screen.getByLabelText(
        /Choose a CasaOps JSON backup file/i,
      ) as HTMLInputElement;
      const file = new File(['{"schema_version":1}'], "escape-cancel.json", {
        type: "application/json",
      });
      vi.spyOn(file, "text").mockReturnValue(deferredText.promise);

      await user.upload(fileInput, file);
      expect(screen.getByText(/Reading household backup file…/i)).toBeTruthy();

      await user.keyboard("{Escape}");
      expect(closeImportModal).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/Reading household backup file…/i)).toBeNull();
      expect(fileInput.value).toBe("");

      deferredText.resolve('{"schema_version":1}');
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(previewImportJson).not.toHaveBeenCalled();
    });

    it("clears reading_file stage and displays alert when file reading fails", async () => {
      const user = userEvent.setup();
      const previewImportJson = vi.fn(async () => ok(makePreview()));

      renderImportModal({ previewImportJson });

      const fileInput = screen.getByLabelText(/Choose a CasaOps JSON backup file/i);
      const file = new File(["corrupt"], "unreadable.json", {
        type: "application/json",
      });
      vi.spyOn(file, "text").mockRejectedValue(new Error("I/O failure"));

      await user.upload(fileInput, file);

      expect(await screen.findByText(/Could not read selected file\./i)).toBeTruthy();
      expect(screen.getByRole("alert").textContent).toContain("Could not read selected file.");
      expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");
      expect(previewImportJson).not.toHaveBeenCalled();
    });

    it("yields a paint tick before previewImportJson, locks dismiss during validating_backup, and clears on error", async () => {
      const user = userEvent.setup();
      const deferredPreview = createDeferred<ReturnType<typeof err<StorageError>>>();
      const previewImportJson = vi.fn(() => deferredPreview.promise);
      const closeImportModal = vi.fn();

      renderImportModal({ previewImportJson, closeImportModal });

      const textarea = screen.getByLabelText(/Paste backup JSON/i);
      await user.click(textarea);
      await user.paste('{"bad":true}');

      const validateBtn = screen.getByRole("button", { name: /Validate Backup/i });
      await user.click(validateBtn);

      const dialog = screen.getByRole("dialog");
      expect(dialog.getAttribute("aria-busy")).toBe("true");
      expect(screen.getByRole("status").textContent).toContain("Checking household backup…");
      expect(screen.getByRole("button", { name: /Checking…/i })).toBeTruthy();

      // Dismiss controls are locked during validating_backup
      const cancelBtn = screen.getByRole("button", { name: /^Cancel$/i }) as HTMLButtonElement;
      const closeBtn = screen.getByRole("button", {
        name: /Close Import Backup dialog/i,
      }) as HTMLButtonElement;
      expect(cancelBtn.disabled).toBe(true);
      expect(closeBtn.disabled).toBe(true);
      await user.keyboard("{Escape}");
      await user.click(screen.getByRole("button", { name: /Close Import Backup backdrop/i }));
      expect(closeImportModal).not.toHaveBeenCalled();

      // Wait for paint yield to invoke previewImportJson
      await vi.waitFor(() => {
        expect(previewImportJson).toHaveBeenCalledWith('{"bad":true}');
      });

      deferredPreview.resolve(err({ code: "INVALID_JSON", message: "Unexpected token" }));

      expect(await screen.findByText(/The file is not valid JSON\./i)).toBeTruthy();
      expect(dialog.getAttribute("aria-busy")).toBe("false");
      expect(screen.queryByText(/Checking household backup…/i)).toBeNull();
      expect(
        (screen.getByRole("button", { name: /^Cancel$/i }) as HTMLButtonElement).disabled,
      ).toBe(false);
    });

    it("transitions through disconnecting_sync, exporting_safety_copy, and saving_local while locking dismiss", async () => {
      const user = userEvent.setup();
      const preview = makePreview({ current_revision: 5 });
      const previewImportJson = vi.fn(async () => ok(preview));

      const deferredDisconnect = createDeferred<boolean>();
      const disconnectSyncForLocalAction = vi.fn(() => deferredDisconnect.promise);

      const deferredCommit = createDeferred<{ ok: true; preImportBackupSaved: boolean }>();
      let capturedOnStageChange:
        | ((stage: "exporting_safety_copy" | "saving_local") => void)
        | undefined;
      const commitImportJson = vi.fn(
        (
          _raw: string,
          options?: {
            onStageChange?: (stage: "exporting_safety_copy" | "saving_local") => void;
          },
        ) => {
          capturedOnStageChange = options?.onStageChange;
          capturedOnStageChange?.("exporting_safety_copy");
          return deferredCommit.promise;
        },
      );
      const closeImportModal = vi.fn();

      const syncCtx: CasaOpsSyncContextValue = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
        isConfigured: true,
        isConnected: true,
        isSignedIn: true,
        disconnectSyncForLocalAction,
      };
      const ctx = createMockAppContext({
        importModalOpen: true,
        previewImportJson,
        commitImportJson,
        closeImportModal,
      });

      render(
        <CasaOpsAppContext.Provider value={ctx}>
          <CasaOpsSyncContext.Provider value={syncCtx}>
            <ImportBackupModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );

      await user.click(screen.getByLabelText(/Paste backup JSON/i));
      await user.paste('{"schema_version":1}');
      await user.click(screen.getByRole("button", { name: /Validate Backup/i }));
      await screen.findByRole("button", { name: /Disconnect Sync & Import Locally/i });

      await user.click(screen.getByRole("button", { name: /Disconnect Sync & Import Locally/i }));

      expect(screen.getByText(/Disconnecting Cloud Sync…/i)).toBeTruthy();
      expect(screen.getByRole("button", { name: /Disconnecting…/i })).toBeTruthy();
      expect(
        (screen.getByRole("button", { name: /Close Import Backup dialog/i }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
      await user.keyboard("{Escape}");
      expect(closeImportModal).not.toHaveBeenCalled();

      deferredDisconnect.resolve(true);

      await vi.waitFor(() => {
        expect(commitImportJson).toHaveBeenCalledTimes(1);
      });
      expect(screen.getByText(/Downloading safety copy of your current household…/i)).toBeTruthy();
      expect(screen.getByRole("button", { name: /Saving safety copy…/i })).toBeTruthy();

      capturedOnStageChange?.("saving_local");

      await vi.waitFor(() => {
        expect(screen.getByText(/Saving household backup to this device…/i)).toBeTruthy();
      });
      expect(screen.getByRole("button", { name: /Importing…/i })).toBeTruthy();

      deferredCommit.resolve({ ok: true, preImportBackupSaved: true });

      await vi.waitFor(() => {
        expect(closeImportModal).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("AC-4: Post-import Cloud Upload, backgrounding, conflict handoff & Local Saved / Cloud Pending", () => {
    it("shows 0ms saved reassurance, 5s slow-upload hint, and closes cleanly on synced outcome", async () => {
      const user = userEvent.setup();
      const preview = makePreview({ current_revision: 5 });
      const previewImportJson = vi.fn(async () => ok(preview));
      const commitImportJson = vi.fn(async () => ({
        ok: true as const,
        preImportBackupSaved: true,
      }));
      const closeImportModal = vi.fn();
      const setPostImportConflictContext = vi.fn();

      let latestSnapshot: CasaOpsSyncContextValue["sync"] = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
        status: "syncing",
      };
      const deferredSyncNow = createDeferred<boolean>();
      const syncNow = vi.fn(() => deferredSyncNow.promise);

      const syncCtx: CasaOpsSyncContextValue = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
        isConfigured: true,
        isConnected: true,
        isSignedIn: true,
        getLatestSyncSnapshot: () => latestSnapshot,
        setPostImportConflictContext,
        syncNow,
      };

      const ctx = createMockAppContext({
        importModalOpen: true,
        previewImportJson,
        commitImportJson,
        closeImportModal,
      });

      render(
        <CasaOpsAppContext.Provider value={ctx}>
          <CasaOpsSyncContext.Provider value={syncCtx}>
            <ImportBackupModal slowUploadHintMs={40} />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );

      await user.click(screen.getByLabelText(/Paste backup JSON/i));
      await user.paste('{"schema_version":1}');
      await user.click(screen.getByRole("button", { name: /Validate Backup/i }));
      await screen.findByRole("button", { name: /Import & Sync to All Devices/i });

      await user.click(screen.getByRole("button", { name: /Import & Sync to All Devices/i }));

      await vi.waitFor(() => {
        expect(
          screen.getByText(/Saved on this device — uploading household to Cloud Sync…/i),
        ).toBeTruthy();
      });
      expect(setPostImportConflictContext).toHaveBeenCalledWith(true);
      expect(screen.getByRole("button", { name: /Continue in Background/i })).toBeTruthy();
      expect(screen.getByRole("button", { name: /Uploading…/i })).toBeTruthy();
      expect(closeImportModal).not.toHaveBeenCalled();

      // Slow-upload hint appears after slowUploadHintMs
      expect(
        await screen.findByText(
          /Still working — waiting for Cloud Sync\. Your household is already saved on this device\./i,
        ),
      ).toBeTruthy();

      latestSnapshot = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
        status: "synced",
      };
      deferredSyncNow.resolve(true);

      await vi.waitFor(() => {
        expect(closeImportModal).toHaveBeenCalledTimes(1);
      });
    });

    it("allows Continue in Background during uploading_cloud and ignores late syncNow settlement", async () => {
      const user = userEvent.setup();
      const preview = makePreview({ current_revision: 5 });
      const previewImportJson = vi.fn(async () => ok(preview));
      const commitImportJson = vi.fn(async () => ({
        ok: true as const,
        preImportBackupSaved: true,
      }));
      const closeImportModal = vi.fn();
      const markBackgroundImportUpload = vi.fn();
      const reopenSyncConflict = vi.fn(async () => true);

      let latestSnapshot: CasaOpsSyncContextValue["sync"] = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
        status: "syncing",
      };
      const deferredSyncNow = createDeferred<boolean>();
      const syncNow = vi.fn(() => deferredSyncNow.promise);

      const syncCtx: CasaOpsSyncContextValue = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
        isConfigured: true,
        isConnected: true,
        isSignedIn: true,
        getLatestSyncSnapshot: () => latestSnapshot,
        markBackgroundImportUpload,
        reopenSyncConflict,
        syncNow,
      };
      const ctx = createMockAppContext({
        importModalOpen: true,
        previewImportJson,
        commitImportJson,
        closeImportModal,
      });

      render(
        <CasaOpsAppContext.Provider value={ctx}>
          <CasaOpsSyncContext.Provider value={syncCtx}>
            <ImportBackupModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );

      await user.click(screen.getByLabelText(/Paste backup JSON/i));
      await user.paste('{"schema_version":1}');
      await user.click(screen.getByRole("button", { name: /Validate Backup/i }));
      await screen.findByRole("button", { name: /Import & Sync to All Devices/i });

      await user.click(screen.getByRole("button", { name: /Import & Sync to All Devices/i }));
      const bgBtn = await screen.findByRole("button", { name: /Continue in Background/i });
      await user.click(bgBtn);

      expect(markBackgroundImportUpload).toHaveBeenCalledTimes(1);
      expect(closeImportModal).toHaveBeenCalledTimes(1);

      // Late conflict settlement after Continue in Background is ignored by modal
      latestSnapshot = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
        status: "conflict",
      };
      deferredSyncNow.resolve(false);
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(reopenSyncConflict).not.toHaveBeenCalled();
      expect(screen.queryByText(/Household backup saved on this device\./i)).toBeNull();
    });

    it("hands off remote conflict via getLatestSyncSnapshot (never stale sync) and closes modal BEFORE reopenSyncConflict", async () => {
      const user = userEvent.setup();
      const preview = makePreview({ current_revision: 5 });
      const previewImportJson = vi.fn(async () => ok(preview));
      const commitImportJson = vi.fn(async () => ({
        ok: true as const,
        preImportBackupSaved: true,
      }));
      const callOrder: string[] = [];
      const closeImportModal = vi.fn(() => {
        callOrder.push("closeImportModal");
      });
      const reopenSyncConflict = vi.fn(async () => {
        callOrder.push("reopenSyncConflict");
        return true;
      });
      const setPostImportConflictContext = vi.fn();

      let latestSnapshot: CasaOpsSyncContextValue["sync"] = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
        status: "synced",
      };
      const syncNow = vi.fn(async () => {
        latestSnapshot = {
          ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
          status: "conflict",
        };
        return false;
      });

      const syncCtx: CasaOpsSyncContextValue = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
        isConfigured: true,
        isConnected: true,
        isSignedIn: true,
        // Intentionally stale React `sync` prop (status: "synced", conflict: null)
        sync: {
          ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
          status: "synced",
          conflict: null,
        },
        getLatestSyncSnapshot: () => latestSnapshot,
        setPostImportConflictContext,
        reopenSyncConflict,
        syncNow,
      };
      const ctx = createMockAppContext({
        importModalOpen: true,
        previewImportJson,
        commitImportJson,
        closeImportModal,
      });

      render(
        <CasaOpsAppContext.Provider value={ctx}>
          <CasaOpsSyncContext.Provider value={syncCtx}>
            <ImportBackupModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );

      await user.click(screen.getByLabelText(/Paste backup JSON/i));
      await user.paste('{"schema_version":1}');
      await user.click(screen.getByRole("button", { name: /Validate Backup/i }));
      await screen.findByRole("button", { name: /Import & Sync to All Devices/i });

      await user.click(screen.getByRole("button", { name: /Import & Sync to All Devices/i }));

      await vi.waitFor(() => {
        expect(callOrder).toEqual(["closeImportModal", "reopenSyncConflict"]);
      });
      expect(setPostImportConflictContext).toHaveBeenCalledWith(true);
    });

    it("renders Local Saved / Cloud Pending on offline_pending with undo reassurance, Retry Cloud Upload re-arming conflict context, and Done/Escape close", async () => {
      const user = userEvent.setup();
      const preview = makePreview({ current_revision: 5 });
      const previewImportJson = vi.fn(async () => ok(preview));
      const commitImportJson = vi.fn(async () => ({
        ok: true as const,
        preImportBackupSaved: true,
      }));
      const closeImportModal = vi.fn();
      const setPostImportConflictContext = vi.fn();

      let latestSnapshot: CasaOpsSyncContextValue["sync"] = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
        status: "synced",
      };
      let attempt = 0;
      const syncNow = vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) {
          latestSnapshot = {
            ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
            status: "offline_pending",
          };
          return false;
        }
        latestSnapshot = {
          ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
          status: "synced",
        };
        return true;
      });

      const syncCtx: CasaOpsSyncContextValue = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
        isConfigured: true,
        isConnected: true,
        isSignedIn: true,
        getLatestSyncSnapshot: () => latestSnapshot,
        setPostImportConflictContext,
        syncNow,
      };
      const ctx = createMockAppContext({
        importModalOpen: true,
        previewImportJson,
        commitImportJson,
        closeImportModal,
      });

      render(
        <CasaOpsAppContext.Provider value={ctx}>
          <CasaOpsSyncContext.Provider value={syncCtx}>
            <ImportBackupModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );

      await user.click(screen.getByLabelText(/Paste backup JSON/i));
      await user.paste('{"schema_version":1}');
      await user.click(screen.getByRole("button", { name: /Validate Backup/i }));
      await screen.findByRole("button", { name: /Import & Sync to All Devices/i });

      await user.click(screen.getByRole("button", { name: /Import & Sync to All Devices/i }));

      expect(await screen.findByText(/Household backup saved on this device\./i)).toBeTruthy();
      expect(
        screen.getByText(
          /Cloud Sync is paused while offline or waiting for a connection\. Your imported household is active here and will sync automatically when you're back online\./i,
        ),
      ).toBeTruthy();
      expect(
        screen.getByText(
          /Need to undo\? Your previous household is still available in Data & Sync → Restore Previous Data\./i,
        ),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: /^Done$/i })).toBeTruthy();
      expect(screen.getByRole("button", { name: /Retry Cloud Upload/i })).toBeTruthy();
      expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");

      // Escape is re-enabled and acts identically to Done
      await user.keyboard("{Escape}");
      expect(closeImportModal).toHaveBeenCalledTimes(1);

      // Retry Cloud Upload re-arms setPostImportConflictContext(true) and closes on synced
      await user.click(screen.getByRole("button", { name: /Retry Cloud Upload/i }));
      await vi.waitFor(() => {
        expect(syncNow).toHaveBeenCalledTimes(2);
      });
      expect(setPostImportConflictContext).toHaveBeenCalledTimes(2);
      expect(setPostImportConflictContext).toHaveBeenNthCalledWith(1, true);
      expect(setPostImportConflictContext).toHaveBeenNthCalledWith(2, true);
      await vi.waitFor(() => {
        expect(closeImportModal).toHaveBeenCalledTimes(2);
      });
    });

    it("renders non-retryable 900 KB limit message without undo reassurance when preImportBackupSaved is false", async () => {
      const user = userEvent.setup();
      const preview = makePreview({ current_revision: 5 });
      const previewImportJson = vi.fn(async () => ok(preview));
      const commitImportJson = vi.fn(async () => ({
        ok: true as const,
        preImportBackupSaved: false,
      }));
      const closeImportModal = vi.fn();

      let latestSnapshot: CasaOpsSyncContextValue["sync"] = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
        status: "synced",
      };
      const syncNow = vi.fn(async () => {
        latestSnapshot = {
          ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
          status: "error",
          last_error: {
            code: "PAYLOAD_TOO_LARGE_FOR_SYNC",
            message: "Payload exceeds 900 KB.",
          },
        };
        return false;
      });

      const syncCtx: CasaOpsSyncContextValue = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
        isConfigured: true,
        isConnected: true,
        isSignedIn: true,
        getLatestSyncSnapshot: () => latestSnapshot,
        syncNow,
      };
      const ctx = createMockAppContext({
        importModalOpen: true,
        previewImportJson,
        commitImportJson,
        closeImportModal,
      });

      render(
        <CasaOpsAppContext.Provider value={ctx}>
          <CasaOpsSyncContext.Provider value={syncCtx}>
            <ImportBackupModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );

      await user.click(screen.getByLabelText(/Paste backup JSON/i));
      await user.paste('{"schema_version":1}');
      await user.click(screen.getByRole("button", { name: /Validate Backup/i }));
      await screen.findByRole("button", { name: /Import & Sync to All Devices/i });
      await user.click(screen.getByRole("button", { name: /Import & Sync to All Devices/i }));

      expect(await screen.findByText(/Household backup saved on this device\./i)).toBeTruthy();
      expect(
        screen.getByText(
          /Saved on this device, but your household backup exceeds Cloud Sync's 900 KB limit\. Shorten long notes or remove old items to resume Cloud Sync\./i,
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/Need to undo\?/i)).toBeNull();
      expect(screen.queryByRole("button", { name: /Retry Cloud Upload/i })).toBeNull();

      await user.click(screen.getByRole("button", { name: /^Done$/i }));
      expect(closeImportModal).toHaveBeenCalledTimes(1);
    });

    it("renders concise sync error message for generic non-retryable Cloud Sync errors", async () => {
      const user = userEvent.setup();
      const preview = makePreview({ current_revision: 5 });
      const previewImportJson = vi.fn(async () => ok(preview));
      const commitImportJson = vi.fn(async () => ({
        ok: true as const,
        preImportBackupSaved: true,
      }));
      const closeImportModal = vi.fn();

      let latestSnapshot: CasaOpsSyncContextValue["sync"] = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
        status: "synced",
      };
      const syncNow = vi.fn(async () => {
        latestSnapshot = {
          ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
          status: "error",
          last_error: {
            code: "PERMISSION_DENIED",
            message: "Cloud Sync session needs sign-in.",
          },
        };
        return false;
      });

      const syncCtx: CasaOpsSyncContextValue = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
        isConfigured: true,
        isConnected: true,
        isSignedIn: true,
        getLatestSyncSnapshot: () => latestSnapshot,
        syncNow,
      };
      const ctx = createMockAppContext({
        importModalOpen: true,
        previewImportJson,
        commitImportJson,
        closeImportModal,
      });

      render(
        <CasaOpsAppContext.Provider value={ctx}>
          <CasaOpsSyncContext.Provider value={syncCtx}>
            <ImportBackupModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );

      await user.click(screen.getByLabelText(/Paste backup JSON/i));
      await user.paste('{"schema_version":1}');
      await user.click(screen.getByRole("button", { name: /Validate Backup/i }));
      await screen.findByRole("button", { name: /Import & Sync to All Devices/i });
      await user.click(screen.getByRole("button", { name: /Import & Sync to All Devices/i }));

      expect(await screen.findByText(/Household backup saved on this device\./i)).toBeTruthy();
      expect(
        screen.getByText(
          /Your imported household is active on this device, but couldn't upload to Cloud Sync yet\./i,
        ),
      ).toBeTruthy();
      expect(screen.getByText(/Cloud Sync session needs sign-in\./i)).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Retry Cloud Upload/i })).toBeNull();
    });

    it("reveals slow-upload hint at default 5000ms with fake timers and locks dismiss controls during uploading_cloud", async () => {
      vi.useFakeTimers();
      try {
        const preview = makePreview({ current_revision: 5 });
        const previewImportJson = vi.fn(async () => ok(preview));
        const commitImportJson = vi.fn(async () => ({
          ok: true as const,
          preImportBackupSaved: true,
        }));
        const closeImportModal = vi.fn();

        const syncSnapshot: CasaOpsSyncContextValue["sync"] = {
          ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
          status: "syncing",
        };
        const syncNow = vi.fn(() => new Promise<boolean>(() => {}));

        const syncCtx: CasaOpsSyncContextValue = {
          ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
          isConfigured: true,
          isConnected: true,
          isSignedIn: true,
          getLatestSyncSnapshot: () => syncSnapshot,
          syncNow,
        };
        const ctx = createMockAppContext({
          importModalOpen: true,
          previewImportJson,
          commitImportJson,
          closeImportModal,
        });

        const { unmount } = render(
          <CasaOpsAppContext.Provider value={ctx}>
            <CasaOpsSyncContext.Provider value={syncCtx}>
              <ImportBackupModal />
            </CasaOpsSyncContext.Provider>
          </CasaOpsAppContext.Provider>,
        );

        fireEvent.change(screen.getByLabelText(/Paste backup JSON/i), {
          target: { value: '{"schema_version":1}' },
        });
        fireEvent.click(screen.getByRole("button", { name: /Validate Backup/i }));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(60);
        });

        fireEvent.click(screen.getByRole("button", { name: /Import & Sync to All Devices/i }));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(60);
        });

        expect(
          screen.getByText(/Saved on this device — uploading household to Cloud Sync…/i),
        ).toBeTruthy();
        expect(screen.queryByText(/Still working — waiting for Cloud Sync\./i)).toBeNull();

        // Dismiss controls are locked during uploading_cloud (user must use Continue in Background)
        expect(
          (screen.getByRole("button", { name: /Close Import Backup dialog/i }) as HTMLButtonElement)
            .disabled,
        ).toBe(true);
        fireEvent.keyDown(document, { key: "Escape" });
        fireEvent.click(screen.getByRole("button", { name: /Close Import Backup backdrop/i }));
        expect(closeImportModal).not.toHaveBeenCalled();

        await act(async () => {
          await vi.advanceTimersByTimeAsync(4_900);
        });
        expect(screen.queryByText(/Still working — waiting for Cloud Sync\./i)).toBeNull();

        await act(async () => {
          await vi.advanceTimersByTimeAsync(150);
        });
        expect(
          screen.getByText(
            /Still working — waiting for Cloud Sync\. Your household is already saved on this device\./i,
          ),
        ).toBeTruthy();

        // Clean unmount cancels timers cleanly
        unmount();
      } finally {
        vi.useRealTimers();
      }
    });

    it("supports Retry Cloud Upload on TIMEOUT error and hands off cleanly when retry detects a remote conflict", async () => {
      const user = userEvent.setup();
      const preview = makePreview({ current_revision: 5 });
      const previewImportJson = vi.fn(async () => ok(preview));
      const commitImportJson = vi.fn(async () => ({
        ok: true as const,
        preImportBackupSaved: true,
      }));
      const callOrder: string[] = [];
      const closeImportModal = vi.fn(() => {
        callOrder.push("closeImportModal");
      });
      const reopenSyncConflict = vi.fn(async () => {
        callOrder.push("reopenSyncConflict");
        return true;
      });
      const setPostImportConflictContext = vi.fn();

      let latestSnapshot: CasaOpsSyncContextValue["sync"] = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
        status: "synced",
      };
      let attempt = 0;
      const syncNow = vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) {
          latestSnapshot = {
            ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
            status: "error",
            last_error: {
              code: "TIMEOUT",
              message: "Request timed out.",
            },
          };
          return false;
        }
        latestSnapshot = {
          ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
          status: "conflict",
        };
        return false;
      });

      const syncCtx: CasaOpsSyncContextValue = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
        isConfigured: true,
        isConnected: true,
        isSignedIn: true,
        getLatestSyncSnapshot: () => latestSnapshot,
        setPostImportConflictContext,
        reopenSyncConflict,
        syncNow,
      };
      const ctx = createMockAppContext({
        importModalOpen: true,
        previewImportJson,
        commitImportJson,
        closeImportModal,
      });

      render(
        <CasaOpsAppContext.Provider value={ctx}>
          <CasaOpsSyncContext.Provider value={syncCtx}>
            <ImportBackupModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );

      await user.click(screen.getByLabelText(/Paste backup JSON/i));
      await user.paste('{"schema_version":1}');
      await user.click(screen.getByRole("button", { name: /Validate Backup/i }));
      await screen.findByRole("button", { name: /Import & Sync to All Devices/i });
      await user.click(screen.getByRole("button", { name: /Import & Sync to All Devices/i }));

      expect(await screen.findByRole("button", { name: /Retry Cloud Upload/i })).toBeTruthy();

      await user.click(screen.getByRole("button", { name: /Retry Cloud Upload/i }));

      await vi.waitFor(() => {
        expect(callOrder).toEqual(["closeImportModal", "reopenSyncConflict"]);
      });
      expect(setPostImportConflictContext).toHaveBeenCalledTimes(2);
      expect(setPostImportConflictContext).toHaveBeenNthCalledWith(1, true);
      expect(setPostImportConflictContext).toHaveBeenNthCalledWith(2, true);
    });

    it("restores idle state with zero stuck spinners when syncNow rejects after local commit", async () => {
      const user = userEvent.setup();
      const preview = makePreview({ current_revision: 5 });
      const previewImportJson = vi.fn(async () => ok(preview));
      const commitImportJson = vi.fn(async () => ({
        ok: true as const,
        preImportBackupSaved: true,
      }));
      const closeImportModal = vi.fn();

      const snapshot: CasaOpsSyncContextValue["sync"] = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT.sync,
        status: "error",
        last_error: null,
      };
      const syncNow = vi.fn(async () => {
        throw new Error("Unexpected upload interruption.");
      });

      const syncCtx: CasaOpsSyncContextValue = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
        isConfigured: true,
        isConnected: true,
        isSignedIn: true,
        getLatestSyncSnapshot: () => snapshot,
        syncNow,
      };
      const ctx = createMockAppContext({
        importModalOpen: true,
        previewImportJson,
        commitImportJson,
        closeImportModal,
      });

      render(
        <CasaOpsAppContext.Provider value={ctx}>
          <CasaOpsSyncContext.Provider value={syncCtx}>
            <ImportBackupModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );

      await user.click(screen.getByLabelText(/Paste backup JSON/i));
      await user.paste('{"schema_version":1}');
      await user.click(screen.getByRole("button", { name: /Validate Backup/i }));
      await screen.findByRole("button", { name: /Import & Sync to All Devices/i });
      await user.click(screen.getByRole("button", { name: /Import & Sync to All Devices/i }));

      expect(await screen.findByText(/Household backup saved on this device\./i)).toBeTruthy();
      expect(screen.getByText(/Unexpected upload interruption\./i)).toBeTruthy();
      expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");

      // X button and backdrop act identically to Done
      await user.click(screen.getByRole("button", { name: /Close Import Backup dialog/i }));
      await user.click(screen.getByRole("button", { name: /Close Import Backup backdrop/i }));
      expect(closeImportModal).toHaveBeenCalledTimes(2);
    });

    it("restores idle state when previewImportJson or commitImportJson throws and traps Tab focus", async () => {
      const user = userEvent.setup();
      const preview = makePreview({ current_revision: 3 });
      const previewImportJson = vi
        .fn()
        .mockRejectedValueOnce(new Error("Parser crashed"))
        .mockResolvedValueOnce(ok(preview));
      const commitImportJson = vi.fn(async () => {
        throw new Error("Disk write interrupted.");
      });

      renderImportModal({ previewImportJson, commitImportJson });

      // Focus trap wraps Shift+Tab from first to last focusable control
      const closeBtn = screen.getByRole("button", { name: /Close Import Backup dialog/i });
      const cancelBtn = screen.getByRole("button", { name: /^Cancel$/i });
      closeBtn.focus();
      await user.tab({ shift: true });
      expect(document.activeElement).toBe(cancelBtn);
      await user.tab();
      expect(document.activeElement).toBe(closeBtn);

      await user.click(screen.getByLabelText(/Paste backup JSON/i));
      await user.paste('{"schema_version":1}');
      await user.click(screen.getByRole("button", { name: /Validate Backup/i }));

      expect(await screen.findByRole("alert")).toBeTruthy();
      expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");

      // Second validation succeeds, commit throws -> spinner clears and alert displays error
      await user.click(screen.getByRole("button", { name: /Validate Backup/i }));
      await user.click(await screen.findByRole("button", { name: /Replace Local Data/i }));

      expect(await screen.findByText(/Disk write interrupted\./i)).toBeTruthy();
      expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");
    });
  });
});

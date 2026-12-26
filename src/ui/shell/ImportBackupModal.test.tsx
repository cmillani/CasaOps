import { cleanup, render, screen } from "@testing-library/react";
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

    expect(previewImportJson).toHaveBeenCalledWith('{"schema_version":1}');
    expect(screen.getByText(/Backup matches your current data/i)).toBeTruthy();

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
        screen.getByText(
          /This file couldn't be imported — your current household data was not changed/i,
        ),
      ).toBeTruthy();
      expect(screen.getByText(errorEntry.expectedText)).toBeTruthy();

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

    expect(screen.getByRole("heading", { name: /Current Device/i })).toBeTruthy();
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
    expect(commitImportJson).toHaveBeenCalledWith('{"schema_version":1}', {
      expectedRevision: 3,
      exportCurrentFirst: true,
    });
    expect(closeImportModal).toHaveBeenCalledTimes(1);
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

      expect(
        screen.queryByRole("checkbox", {
          name: /Download current device backup before replacing/i,
        }),
      ).toBeNull();

      await user.click(screen.getByRole("button", { name: /Download raw recovery copy first/i }));
      expect(exportRawRecoveryJson).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole("button", { name: /Replace Local Data/i }));
      expect(commitImportJson).toHaveBeenCalledWith('{"schema_version":1}', {
        expectedRevision: 3,
        exportCurrentFirst: false,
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

    const replaceBtn = screen.getByRole("button", {
      name: /Replace Local Data/i,
    }) as HTMLButtonElement;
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

    expect(
      screen.queryByRole("checkbox", { name: /Download current device backup before replacing/i }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: /Replace Local Data/i }));
    expect(commitImportJson).toHaveBeenCalledWith('{"schema_version":1}', {
      expectedRevision: 0,
      exportCurrentFirst: false,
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

    await user.click(screen.getByRole("button", { name: /Replace Local Data/i }));

    expect(reloadFromStorage).toHaveBeenCalledTimes(1);
    expect(previewImportJson).toHaveBeenCalledTimes(2);
    expect(
      screen.getByText(
        /Data changed in another tab — preview refreshed\. Review and confirm again\./i,
      ),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Replace Local Data/i }));
    expect(screen.getByText(/Safety backup export failed/i)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Replace Local Data/i }));
    expect(commitImportJson).toHaveBeenLastCalledWith('{"schema_version":1}', {
      expectedRevision: 4,
      exportCurrentFirst: true,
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

    const syncCtx: CasaOpsSyncContextValue = {
      ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
      isConfigured: true,
      isConnected: true,
      isSignedIn: true,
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
      screen.getByText(/Replaces your household plan on this device and all synced devices\./i),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Replace Local Data$/i })).toBeNull();

    // Option 1: Import & Sync to All Devices -> commits import then calls syncNow
    await user.click(screen.getByRole("button", { name: /Import & Sync to All Devices/i }));
    expect(commitImportJson).toHaveBeenCalledTimes(1);
    expect(syncNow).toHaveBeenCalledTimes(1);
    expect(disconnectSyncForLocalAction).not.toHaveBeenCalled();
    expect(closeImportModal).toHaveBeenCalledTimes(1);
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

    await user.click(screen.getByRole("button", { name: /Disconnect Sync & Import Locally/i }));
    expect(callOrder).toEqual(["disconnect", "commit"]);
    expect(syncNow2).not.toHaveBeenCalled();
    unmount2();

    // Active conflict: Import & Sync to All Devices calls reopenSyncConflict instead of syncNow
    const reopenSyncConflict = vi.fn(async () => true);
    const syncNowConflict = vi.fn(async () => true);
    const commitConflict = vi.fn(async () => ({ ok: true as const, preImportBackupSaved: true }));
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
            sync: {
              ...syncCtx.sync,
              status: "conflict",
              conflict: {
                kind: "concurrent_conflict",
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
            },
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
    await user.click(screen.getByRole("button", { name: /Import & Sync to All Devices/i }));
    expect(reopenSyncConflict).toHaveBeenCalledTimes(1);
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
    await user.click(screen.getByRole("button", { name: /Disconnect Sync & Import Locally/i }));
    expect(abortedCommit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Could not disconnect Cloud Sync");
  });
});

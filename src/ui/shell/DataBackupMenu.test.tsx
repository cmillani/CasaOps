import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type BackupMetadata,
  type CasaOpsGraph,
  createEmptyGraph,
  evaluateBackupFreshness,
} from "../../domain";
import type { SyncStateSnapshot } from "../../storage/syncAdapter";
import { DEFAULT_NOW } from "../../test/domainFixtures";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import {
  CasaOpsSyncContext,
  type CasaOpsSyncContextValue,
  DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
  DEFAULT_UNCONFIGURED_SYNC_STATE,
} from "../state/syncContext";
import { DataBackupMenu } from "./DataBackupMenu";

function buildNonEmptyGraph(): CasaOpsGraph {
  const base = createEmptyGraph();
  return {
    ...base,
    spaces: {
      space_1: {
        id: "space_1",
        title: "Kitchen",
        description: "",
        parent_id: null,
        created_at: DEFAULT_NOW,
        updated_at: DEFAULT_NOW,
      },
    },
  };
}

function makeMeta(overrides: Partial<BackupMetadata> = {}): BackupMetadata {
  return {
    revision: 1,
    first_modified_at: "2026-04-01T10:00:00Z",
    last_modified_at: "2026-04-10T10:00:00Z",
    last_exported_at: "2026-04-10T10:00:00Z",
    unexported_change_count: 0,
    nudge_dismissed_at: null,
    nudge_dismissed_change_count: null,
    payload_checksum: "abc",
    ...overrides,
  };
}

function renderMenu(overrides: Partial<CasaOpsAppContextValue> = {}) {
  const ctx = createMockAppContext(overrides);
  const utils = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <DataBackupMenu />
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, ...utils };
}

let restoreViewport: (() => void) | null = null;

afterEach(() => {
  cleanup();
  restoreViewport?.();
  restoreViewport = null;
});

describe("DataBackupMenu", () => {
  it("shows Backup · Up to date and Backup · N changes on desktop without ever saying unsaved", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildNonEmptyGraph();
    const upToDateMeta = makeMeta({ unexported_change_count: 0 });

    const { unmount } = renderMenu({ graph, meta: upToDateMeta });
    const triggerUpToDate = screen.getByRole("button", { name: /Backup — Up to date/i });
    expect(triggerUpToDate.textContent).toContain("Backup · Up to date");
    expect(triggerUpToDate.textContent?.toLowerCase()).not.toContain("unsaved");
    unmount();

    const changedMeta = makeMeta({ unexported_change_count: 6 });
    renderMenu({ graph, meta: changedMeta });
    const triggerChanges = screen.getByRole("button", {
      name: /Backup — 6 changes since last backup/i,
    });
    expect(triggerChanges.textContent).toContain("Backup · 6 changes");
    expect(triggerChanges.textContent?.toLowerCase()).not.toContain("unsaved");
  });

  it("shows Unsaved trigger pill whenever unsavedState is non-null on mobile and desktop", () => {
    const graph = buildNonEmptyGraph();
    restoreViewport = mockViewport("mobile");

    renderMenu({
      graph,
      unsavedState: { graph, pendingRemoteRevision: null },
    });

    const trigger = screen.getByRole("button", { name: /Unsaved/i });
    expect(trigger.textContent).toContain("Unsaved");
  });

  it("shows Temporary / Temporary · Backup in volatile mode on desktop and descriptive aria-label on mobile", () => {
    restoreViewport = mockViewport("desktop");
    const { unmount } = renderMenu({
      persistenceMode: "volatile",
      bootStatus: "volatile_empty",
      isEmpty: true,
    });
    expect(screen.getByRole("button", { name: /Temporary/i }).textContent).toContain("Temporary");
    expect(screen.getByRole("button", { name: /Temporary/i }).textContent).not.toContain("Backup");
    unmount();

    const graph = buildNonEmptyGraph();
    renderMenu({
      graph,
      persistenceMode: "volatile",
      bootStatus: "volatile_ready",
      isEmpty: false,
    });
    expect(screen.getByRole("button", { name: /Temporary/i }).textContent).toContain(
      "Temporary · Backup",
    );
  });

  it("renders mobile 44x44 icon button with nudge dot and descriptive aria-label", () => {
    restoreViewport = mockViewport("mobile");
    const graph = buildNonEmptyGraph();
    const meta = makeMeta({
      last_exported_at: "2026-04-01T10:00:00Z",
      last_modified_at: "2026-04-20T10:00:00Z",
      unexported_change_count: 10,
    });
    const freshnessResult = evaluateBackupFreshness(meta, "2026-04-20T10:00:00Z", {
      persistence_mode: "persistent",
    });
    expect(freshnessResult.ok).toBe(true);
    if (!freshnessResult.ok) return;

    renderMenu({
      graph,
      meta,
      freshness: freshnessResult.value,
    });

    const trigger = screen.getByRole("button", {
      name: /Backup — 10 changes since last backup/i,
    });
    expect(trigger.querySelector("[data-nudge-dot='true']")).toBeTruthy();
  });

  it("opens popover with freshness copy, dismissible nudge, export, import, rollback, demo reset, and clear actions", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const graph = buildNonEmptyGraph();
    const exportBackupJson = vi.fn(async () => true);
    const openImportModal = vi.fn();
    const dismissBackupNudge = vi.fn(async () => undefined);
    const requestRestorePreImportBackup = vi.fn(async () => true);
    const clearSampleData = vi.fn(async () => true);
    const requestClearLocalData = vi.fn();

    const meta = makeMeta({
      last_exported_at: "2026-04-01T10:00:00Z",
      last_modified_at: "2026-04-20T10:00:00Z",
      unexported_change_count: 10,
    });
    const freshnessResult = evaluateBackupFreshness(meta, "2026-04-20T10:00:00Z", {
      persistence_mode: "persistent",
    });
    expect(freshnessResult.ok).toBe(true);
    if (!freshnessResult.ok) return;

    renderMenu({
      graph,
      isDemoActive: true,
      meta,
      freshness: freshnessResult.value,
      preImportBackup: {
        kind: "pre_import_backup",
        saved_at: "2026-04-14T12:00:00Z",
        original_revision: 2,
        original_exported_at: "2026-04-10T10:00:00Z",
        original_last_modified_at: "2026-04-14T11:00:00Z",
        original_unexported_change_count: 1,
        summary: {
          spaces: 2,
          gates: 1,
          deliverables: 1,
          tasks: 4,
          bundles: 1,
          contacts: 1,
          edges: 3,
          timeline_entries: 0,
          reference_specs: 0,
          cancellation_reviews: 0,
        },
      },
      exportBackupJson,
      openImportModal,
      dismissBackupNudge,
      requestRestorePreImportBackup,
      clearSampleData,
      requestClearLocalData,
    });

    await user.click(screen.getByRole("button", { name: /Backup — 10 changes/i }));

    expect(screen.getByText(/Stored locally on this device/i)).toBeTruthy();
    expect(screen.getByText(/10 changes since last backup on 2026-04-01/i)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Remind me later/i }));
    expect(dismissBackupNudge).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Save Backup File \(JSON\)/i }));
    expect(exportBackupJson).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Restore Previous Data/i }));
    expect(requestRestorePreImportBackup).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Backup — 10 changes/i }));
    await user.click(screen.getByRole("button", { name: /Clear sample data/i }));
    expect(clearSampleData).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Backup — 10 changes/i }));
    await user.click(screen.getByRole("button", { name: /Clear All Local Data/i }));
    expect(requestClearLocalData).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Backup — 10 changes/i }));
    await user.click(screen.getByRole("button", { name: /Import Backup File/i }));
    expect(openImportModal).toHaveBeenCalledTimes(1);
  });

  it("shows session-only volatile rollback label and Re-apply Imported Backup for post_restore_redo", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const graph = buildNonEmptyGraph();

    renderMenu({
      graph,
      persistenceMode: "volatile",
      bootStatus: "volatile_ready",
      preImportBackup: {
        kind: "post_restore_redo",
        saved_at: "2026-04-14T12:00:00Z",
        original_revision: 3,
        original_exported_at: "2026-04-14T11:00:00Z",
        original_last_modified_at: "2026-04-14T11:30:00Z",
        original_unexported_change_count: 0,
        summary: {
          spaces: 1,
          gates: 0,
          deliverables: 0,
          tasks: 2,
          bundles: 0,
          contacts: 0,
          edges: 0,
          timeline_entries: 0,
          reference_specs: 0,
          cancellation_reviews: 0,
        },
      },
    });

    await user.click(screen.getByRole("button", { name: /Temporary/i }));
    expect(screen.getByText(/Session-only undo \(lost if tab closes\)/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Re-apply Imported Backup/i })).toBeTruthy();
  });

  it("omits Save Backup File button when graph is completely empty", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");

    renderMenu({ isEmpty: true });
    await user.click(screen.getByRole("button", { name: /Backup/i }));
    expect(screen.queryByRole("button", { name: /Save Backup File/i })).toBeNull();
  });

  it("shows never-exported copy, handles unsaved download in popover, and closes on Escape or close button", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const graph = buildNonEmptyGraph();

    const { unmount } = renderMenu({
      graph,
      meta: makeMeta({ last_exported_at: null, unexported_change_count: 1 }),
    });

    await user.click(screen.getByRole("button", { name: /Backup — 1 change/i }));
    expect(screen.getByText(/1 change since last backup · No backup file saved yet/i)).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: /Data and Backup/i })).toBeNull();
    unmount();

    const downloadUnsavedBackup = vi.fn(() => true);
    renderMenu({
      graph,
      unsavedState: { graph, pendingRemoteRevision: null },
      downloadUnsavedBackup,
    });

    await user.click(screen.getByRole("button", { name: /Unsaved/i }));
    await user.click(screen.getByRole("button", { name: /Download Unsaved Backup \(JSON\)/i }));
    expect(downloadUnsavedBackup).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Close Data and Backup menu/i }));
    expect(screen.queryByRole("dialog", { name: /Data and Backup/i })).toBeNull();
  });
});

function renderMenuWithSync(
  syncOverrides: Partial<CasaOpsSyncContextValue> = {},
  syncStateOverrides: Partial<SyncStateSnapshot> = {},
  appOverrides: Partial<CasaOpsAppContextValue> = {},
  menuProps: { readonly suppressActiveSpinner?: boolean; readonly slowSyncHintMs?: number } = {},
) {
  const ctx = createMockAppContext(appOverrides);
  const syncCtx: CasaOpsSyncContextValue = {
    ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
    isConfigured: true,
    ...syncOverrides,
    sync: {
      ...DEFAULT_UNCONFIGURED_SYNC_STATE,
      status: "local_only",
      ...syncOverrides.sync,
      ...syncStateOverrides,
    },
  };
  const utils = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <CasaOpsSyncContext.Provider value={syncCtx}>
        <DataBackupMenu {...menuProps} />
      </CasaOpsSyncContext.Provider>
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, syncCtx, ...utils };
}

describe("DataBackupMenu (Cloud Sync configured)", () => {
  it("follows the 9-level header trigger priority order on desktop and mobile", () => {
    const graph = buildNonEmptyGraph();

    // Priority 1: unsavedState overrides conflict (and reflects STORAGE_TIMEOUT reason accurately)
    restoreViewport = mockViewport("desktop");
    const { unmount: unmount1 } = renderMenuWithSync(
      {},
      { status: "conflict" },
      { graph, unsavedState: { graph, pendingRemoteRevision: null, reason: "STORAGE_TIMEOUT" } },
    );
    const unsavedTrigger = screen.getByRole("button", {
      name: /Unsaved — local browser storage not responding, backup needed/i,
    });
    expect(unsavedTrigger.textContent).toContain("Unsaved");
    unmount1();

    // Priority 2: volatile overrides conflict
    const { unmount: unmount2 } = renderMenuWithSync(
      {},
      { status: "conflict" },
      { graph, persistenceMode: "volatile", isEmpty: false },
    );
    expect(screen.getByRole("button", { name: /Temporary/i }).textContent).toContain(
      "Temporary · Backup",
    );
    unmount2();

    // Priority 3: conflict
    const { unmount: unmount3 } = renderMenuWithSync({}, { status: "conflict" }, { graph });
    expect(
      screen.getByRole("button", { name: "Cloud sync — two versions need review" }).textContent,
    ).toContain("Sync · Review");
    unmount3();

    // Priority 4: error (only when signed in)
    const { unmount: unmount4 } = renderMenuWithSync(
      { isSignedIn: true },
      { status: "error", user: { uid: "u1", display_name: "Sam", email: "sam@example.test" } },
      { graph },
    );
    expect(
      screen.getByRole("button", { name: "Cloud sync paused — tap for details" }).textContent,
    ).toContain("Sync · Paused");
    unmount4();

    // Signed-out error stays calm local Backup trigger (never alarming red Sync · Paused)
    const { unmount: unmountSignedOutErr } = renderMenuWithSync(
      { isSignedIn: false },
      {
        status: "error",
        user: null,
        last_error: { code: "AUTH_POPUP_BLOCKED", message: "Popup blocked" },
      },
      { graph },
    );
    const signedOutTrigger = screen.getByRole("button", { name: /Backup —/i });
    expect(signedOutTrigger.textContent).toContain("Backup ·");
    expect(signedOutTrigger.textContent).not.toContain("Sync · Paused");
    unmountSignedOutErr();

    // Priority 5: access_pending / household_select / initial_link
    for (const status of ["access_pending", "household_select", "initial_link"] as const) {
      const { unmount } = renderMenuWithSync({}, { status }, { graph });
      expect(
        screen.getByRole("button", { name: "Cloud sync — finish connecting" }).textContent,
      ).toContain("Sync · Connect");
      unmount();
    }

    // Priority 6: offline_pending
    const { unmount: unmount6 } = renderMenuWithSync({}, { status: "offline_pending" }, { graph });
    expect(
      screen.getByRole("button", { name: "Saved offline — will sync when online" }).textContent,
    ).toContain("Saved Offline");
    unmount6();

    // Priority 7: syncing / connecting
    const { unmount: unmountSyncing } = renderMenuWithSync({}, { status: "syncing" }, { graph });
    expect(screen.getByRole("button", { name: "Syncing household" }).textContent).toContain(
      "Syncing…",
    );
    unmountSyncing();

    const { unmount: unmountConnecting } = renderMenuWithSync(
      {},
      { status: "connecting" },
      { graph },
    );
    expect(screen.getByRole("button", { name: "Connecting to Cloud Sync" }).textContent).toContain(
      "Connecting…",
    );
    unmountConnecting();

    // Priority 8: synced (no dot on mobile)
    restoreViewport();
    restoreViewport = mockViewport("mobile");
    const meta = makeMeta({
      last_exported_at: "2026-04-01T10:00:00Z",
      last_modified_at: "2026-04-20T10:00:00Z",
      unexported_change_count: 10,
    });
    const freshnessResult = evaluateBackupFreshness(meta, "2026-04-20T10:00:00Z", {
      persistence_mode: "persistent",
    });
    expect(freshnessResult.ok).toBe(true);
    if (!freshnessResult.ok) return;

    const { unmount: unmount8 } = renderMenuWithSync(
      {},
      { status: "synced" },
      { graph, meta, freshness: freshnessResult.value },
    );
    const syncedBtn = screen.getByRole("button", { name: "Cloud sync up to date" });
    expect(syncedBtn.querySelector("[data-nudge-dot='true']")).toBeNull();
    expect(syncedBtn.querySelector("[data-sync-dot]")).toBeNull();
    unmount8();

    // Mobile danger dot on conflict & warning dot on offline_pending
    const { unmount: unmountConflictMobile } = renderMenuWithSync(
      {},
      { status: "conflict" },
      { graph },
    );
    expect(
      screen
        .getByRole("button", { name: "Cloud sync — two versions need review" })
        .querySelector("[data-sync-dot='danger']"),
    ).toBeTruthy();
    unmountConflictMobile();

    const { unmount: unmountOfflineMobile } = renderMenuWithSync(
      {},
      { status: "offline_pending" },
      { graph },
    );
    expect(
      screen
        .getByRole("button", { name: "Saved offline — will sync when online" })
        .querySelector("[data-sync-dot='warning']"),
    ).toBeTruthy();
    unmountOfflineMobile();
  });

  it("renders Data & Sync popover in local_only mode with Sign in with Google, inline auth error alert, and clean backup labels without (JSON)", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const graph = buildNonEmptyGraph();
    const signInSync = vi.fn(async () => true);

    renderMenuWithSync(
      { signInSync },
      {
        status: "local_only",
        last_error: {
          code: "AUTH_POPUP_BLOCKED",
          message: "Sign-in popup was blocked — allow popups and try again.",
        },
      },
      { graph },
    );

    await user.click(screen.getByRole("button", { name: /Backup/i }));

    expect(screen.getByRole("dialog", { name: "Data and Sync" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Data & Sync" })).toBeTruthy();
    expect(
      screen.getByText(/private to your household, and local backup files always stay available/i),
    ).toBeTruthy();
    expect(screen.queryByText(/Firebase/i)).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("Sign-in popup was blocked");

    // Clean labels without (JSON)
    expect(screen.getByRole("button", { name: "Save Backup File" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /\(JSON\)/i })).toBeNull();

    await user.click(screen.getByRole("button", { name: /Sign in with Google/i }));
    expect(signInSync).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Close Data and Sync menu" }));
    expect(screen.queryByRole("dialog", { name: "Data and Sync" })).toBeNull();
  });

  it("renders synced/offline_pending/syncing states with household info, calm connected local backup subtext, 80% size warning, and Sync Now enabled/disabled rules", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const graph = buildNonEmptyGraph();
    const syncNow = vi.fn(async () => true);
    const openSyncModal = vi.fn();

    const { unmount } = renderMenuWithSync(
      { syncNow, openSyncModal, isConnected: true, isSignedIn: true },
      {
        status: "offline_pending",
        user: { uid: "u1", display_name: "Jordan Lee", email: "jordan@example.test" },
        active_household: { household_id: "home", name: "North House", member_count: 2 },
        payload_size_status: "warning",
      },
      { graph },
    );

    await user.click(screen.getByRole("button", { name: "Saved offline — will sync when online" }));

    expect(screen.getByText(/North House · 2 members/i)).toBeTruthy();
    expect(screen.getByText(/Signed in as jordan@example.test/i)).toBeTruthy();
    expect(screen.getByText(/~80% of the cloud sync size limit/i)).toBeTruthy();
    expect(screen.getByText(/^Local Backup Files$/i)).toBeTruthy();
    expect(screen.getByText(/Save a backup copy to this device anytime\./i)).toBeTruthy();
    expect(screen.queryByText(/permanently erases local storage/i)).toBeNull();

    const syncNowBtn = screen.getByRole("button", { name: /Sync Now/i }) as HTMLButtonElement;
    expect(syncNowBtn.disabled).toBe(false);
    await user.click(syncNowBtn);
    expect(syncNow).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Sign Out/i }));
    expect(openSyncModal).toHaveBeenCalledWith("sign_out");
    unmount();

    // Syncing disables button and displays Syncing… label
    renderMenuWithSync(
      { syncNow, isConnected: true, isSignedIn: true },
      {
        status: "syncing",
        user: { uid: "u1", display_name: "Jordan Lee", email: "jordan@example.test" },
        active_household: { household_id: "home", name: "North House", member_count: 1 },
      },
      { graph },
    );
    await user.click(screen.getByRole("button", { name: "Syncing household" }));
    expect(screen.getByText(/North House · 1 member\b/i)).toBeTruthy();
    expect(screen.getByText(/Syncing household…/i)).toBeTruthy();
    const syncingBtn = screen
      .getByRole("dialog", { name: "Data and Sync" })
      .querySelector("button:disabled");
    expect(syncingBtn?.textContent).toContain("Syncing…");
    expect(syncingBtn?.querySelector('[data-spinner-variant="arc"]')).toBeTruthy();
  });

  it("passes forceConfirm: true to requestRestorePreImportBackup when connected or signed in", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const graph = buildNonEmptyGraph();
    const requestRestorePreImportBackup = vi.fn(async () => false);

    renderMenuWithSync(
      { isConnected: true, isSignedIn: true },
      {
        status: "synced",
        user: { uid: "u1", display_name: "Jordan Lee", email: "jordan@example.test" },
        active_household: { household_id: "home", name: "North House", member_count: 2 },
      },
      {
        graph,
        meta: makeMeta({ unexported_change_count: 0 }),
        preImportBackup: {
          kind: "pre_import_backup",
          saved_at: "2026-04-14T12:00:00Z",
          original_revision: 2,
          original_exported_at: "2026-04-10T10:00:00Z",
          original_last_modified_at: "2026-04-14T11:00:00Z",
          original_unexported_change_count: 0,
          summary: {
            spaces: 1,
            gates: 1,
            deliverables: 1,
            tasks: 2,
            bundles: 0,
            contacts: 1,
            edges: 0,
            timeline_entries: 0,
            reference_specs: 0,
            cancellation_reviews: 0,
          },
        },
        requestRestorePreImportBackup,
      },
    );

    await user.click(screen.getByRole("button", { name: "Cloud sync up to date" }));
    expect(screen.getByText(/6 items \(2 tasks, 1 spaces, 1 contacts, 2 other\)/i)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Restore Previous Data/i }));
    expect(requestRestorePreImportBackup).toHaveBeenCalledWith({ forceConfirm: true });
  });

  it("renders setup, conflict, and tailored error popover states", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const graph = buildNonEmptyGraph();
    const openSyncModal = vi.fn();
    const reopenSyncConflict = vi.fn(async () => true);
    const reloadAppForSync = vi.fn();
    const syncNow = vi.fn(async () => true);

    // Setup (access_pending)
    const { unmount: unmountSetup } = renderMenuWithSync(
      { openSyncModal, isSignedIn: true },
      { status: "access_pending", user: { uid: "u1", display_name: "Sam", email: null } },
      { graph },
    );
    await user.click(screen.getByRole("button", { name: "Cloud sync — finish connecting" }));
    await user.click(screen.getByRole("button", { name: /Open Setup/i }));
    expect(openSyncModal).toHaveBeenCalledWith("auto");
    unmountSetup();

    // Conflict
    const { unmount: unmountConflict } = renderMenuWithSync(
      { reopenSyncConflict, openSyncModal, isSignedIn: true },
      { status: "conflict", user: { uid: "u1", display_name: "Sam", email: null } },
      { graph },
    );
    await user.click(screen.getByRole("button", { name: "Cloud sync — two versions need review" }));
    expect(screen.getByText(/Two versions found — sync is paused/i)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Review & Choose/i }));
    expect(reopenSyncConflict).toHaveBeenCalledTimes(1);
    unmountConflict();

    // Error: UNSUPPORTED_REMOTE_SCHEMA
    const { unmount: unmountSchema } = renderMenuWithSync(
      { reloadAppForSync, isSignedIn: true },
      {
        status: "error",
        user: { uid: "u1", display_name: "Sam", email: null },
        last_error: { code: "UNSUPPORTED_REMOTE_SCHEMA", message: "schema too new" },
      },
      { graph },
    );
    await user.click(screen.getByRole("button", { name: "Cloud sync paused — tap for details" }));
    expect(screen.getByText(/updated by a newer version of CasaOps/i)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Reload App/i }));
    expect(reloadAppForSync).toHaveBeenCalledTimes(1);
    unmountSchema();

    // Error: PAYLOAD_TOO_LARGE_FOR_SYNC
    const { unmount: unmountLarge } = renderMenuWithSync(
      { syncNow, isSignedIn: true },
      {
        status: "error",
        user: { uid: "u1", display_name: "Sam", email: null },
        last_error: { code: "PAYLOAD_TOO_LARGE_FOR_SYNC", message: "too large" },
      },
      { graph },
    );
    await user.click(screen.getByRole("button", { name: "Cloud sync paused — tap for details" }));
    expect(screen.getByText(/exceeds the cloud sync size limit \(900 KB\)/i)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Sync Now/i }));
    expect(syncNow).toHaveBeenCalledTimes(1);
    unmountLarge();

    // Error: PERMISSION_DENIED (no Sync Now)
    const { unmount: unmountPerm } = renderMenuWithSync(
      { isSignedIn: true },
      {
        status: "error",
        user: { uid: "u1", display_name: "Sam", email: null },
        last_error: { code: "PERMISSION_DENIED", message: "denied" },
      },
      { graph },
    );
    await user.click(screen.getByRole("button", { name: "Cloud sync paused — tap for details" }));
    expect(screen.getByText(/no longer has access to this household/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Sync Now/i })).toBeNull();
    unmountPerm();

    // Error: signed-out AUTH_POPUP_BLOCKED stays calm Backup trigger and shows Sign in with Google inside popover
    const signInSync = vi.fn(async () => true);
    renderMenuWithSync(
      { signInSync, isSignedIn: false },
      {
        status: "error",
        user: null,
        last_error: { code: "AUTH_POPUP_BLOCKED", message: "Sign-in popup was blocked." },
      },
      { graph },
    );
    await user.click(screen.getByRole("button", { name: /Backup —/i }));
    expect(screen.getByText(/Sign-in popup was blocked/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Sync Now/i })).toBeNull();
    await user.click(screen.getByRole("button", { name: /Sign in with Google/i }));
    expect(signInSync).toHaveBeenCalledTimes(1);
  });

  it("suppresses the local backup nudge box ONLY when sync.status === 'synced'", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const graph = buildNonEmptyGraph();
    const meta = makeMeta({
      last_exported_at: "2026-04-01T10:00:00Z",
      last_modified_at: "2026-04-20T10:00:00Z",
      unexported_change_count: 10,
    });
    const freshnessResult = evaluateBackupFreshness(meta, "2026-04-20T10:00:00Z", {
      persistence_mode: "persistent",
    });
    expect(freshnessResult.ok).toBe(true);
    if (!freshnessResult.ok) return;

    // When synced -> suppressed
    const { unmount } = renderMenuWithSync(
      { isConnected: true, isSignedIn: true },
      {
        status: "synced",
        active_household: { household_id: "home", name: "North House", member_count: 1 },
      },
      { graph, meta, freshness: freshnessResult.value },
    );
    await user.click(screen.getByRole("button", { name: "Cloud sync up to date" }));
    expect(screen.queryByRole("button", { name: /Remind me later/i })).toBeNull();
    unmount();

    // When offline_pending -> NOT suppressed
    renderMenuWithSync(
      { isConnected: true, isSignedIn: true },
      {
        status: "offline_pending",
        active_household: { household_id: "home", name: "North House", member_count: 1 },
      },
      { graph, meta, freshness: freshnessResult.value },
    );
    await user.click(screen.getByRole("button", { name: "Saved offline — will sync when online" }));
    expect(screen.getByRole("button", { name: /Remind me later/i })).toBeTruthy();
  });

  it("renders mobile active spinner + reduced-motion fallback, respects suppressActiveSpinner, and keeps unconfigured untouched", () => {
    restoreViewport = mockViewport("mobile");
    const graph = buildNonEmptyGraph();

    // Active syncing without suppression: aria-busy="true", spinner + reduced-motion fallback markup
    const { unmount: unmountActive } = renderMenuWithSync(
      {},
      { status: "syncing", activity_phase: "uploading_household" },
      { graph },
    );
    const activeBtn = screen.getByRole("button", { name: "Uploading household changes" });
    expect(activeBtn.getAttribute("aria-busy")).toBe("true");
    expect(activeBtn.querySelector('[data-mobile-sync-spinner="true"]')).toBeTruthy();
    expect(activeBtn.querySelector('[data-spinner-variant="arc"]')).toBeTruthy();
    expect(activeBtn.querySelector('[data-mobile-sync-reduced="true"]')).toBeTruthy();
    expect(activeBtn.querySelector('[data-sync-dot="info"]')).toBeTruthy();
    unmountActive();

    // Active connecting with suppressActiveSpinner=true: calm Cloud icon without spinner or aria-busy
    const { unmount: unmountSuppressed } = renderMenuWithSync(
      {},
      { status: "connecting", activity_phase: "checking_access" },
      { graph },
      { suppressActiveSpinner: true },
    );
    const suppressedBtn = screen.getByRole("button", { name: "Checking household access" });
    expect(suppressedBtn.getAttribute("aria-busy")).toBeNull();
    expect(suppressedBtn.querySelector('[data-mobile-sync-spinner="true"]')).toBeNull();
    expect(suppressedBtn.querySelector('[data-spinner-variant="arc"]')).toBeNull();
    unmountSuppressed();

    // Unconfigured stays completely unchanged (no spinner, no aria-busy)
    renderMenu({ graph });
    const unconfiguredBtn = screen.getByRole("button", { name: /Backup —/i });
    expect(unconfiguredBtn.getAttribute("aria-busy")).toBeNull();
    expect(unconfiguredBtn.querySelector('[data-spinner-variant="arc"]')).toBeNull();
  });

  it("maps desktop pill labels and popover StageStatusPanel messages across all activity phases and updates slow-sync hints after slowSyncHintMs", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const graph = buildNonEmptyGraph();

    const phaseCases = [
      {
        status: "connecting" as const,
        phase: "signing_in" as const,
        pill: "Signing in…",
        ariaLabel: "Waiting for Google sign-in",
        stageMessage: "Waiting for Google sign-in…",
      },
      {
        status: "connecting" as const,
        phase: "checking_access" as const,
        pill: "Connecting…",
        ariaLabel: "Checking household access",
        stageMessage: "Checking household access…",
      },
      {
        status: "syncing" as const,
        phase: "pulling_household" as const,
        pill: "Syncing…",
        ariaLabel: "Downloading household changes",
        stageMessage: "Downloading household changes…",
      },
      {
        status: "syncing" as const,
        phase: "applying_local" as const,
        pill: "Syncing…",
        ariaLabel: "Updating household on this device",
        stageMessage: "Updating household on this device…",
      },
      {
        status: "syncing" as const,
        phase: "uploading_household" as const,
        pill: "Syncing…",
        ariaLabel: "Uploading household changes",
        stageMessage: "Uploading household changes…",
      },
    ];

    for (const tc of phaseCases) {
      const { unmount } = renderMenuWithSync(
        { isSignedIn: tc.phase !== "signing_in" },
        {
          status: tc.status,
          activity_phase: tc.phase,
          active_household:
            tc.status === "syncing"
              ? { household_id: "home", name: "North House", member_count: 2 }
              : null,
        },
        { graph },
      );

      const trigger = screen.getByRole("button", { name: tc.ariaLabel });
      expect(trigger.textContent).toContain(tc.pill);
      expect(trigger.getAttribute("aria-busy")).toBe("true");

      await user.click(trigger);
      expect(screen.getByText(tc.stageMessage)).toBeTruthy();
      unmount();
    }

    // Uploading household shows immediate on-device save detail (0ms)
    const { unmount: unmountUploadImmediate } = renderMenuWithSync(
      { isConnected: true, isSignedIn: true },
      {
        status: "syncing",
        activity_phase: "uploading_household",
        active_household: { household_id: "home", name: "North House", member_count: 2 },
      },
      { graph },
    );

    const uploadTrigger = screen.getByRole("button", { name: "Uploading household changes" });
    await user.click(uploadTrigger);
    expect(screen.getByText("Saved on this device — syncing with your household.")).toBeTruthy();
    unmountUploadImmediate();

    // Uploading household escalates detail on slowSyncHintMs
    const { unmount: unmountUploadSlow } = renderMenuWithSync(
      { isConnected: true, isSignedIn: true },
      {
        status: "syncing",
        activity_phase: "uploading_household",
        active_household: { household_id: "home", name: "North House", member_count: 2 },
      },
      { graph },
      { slowSyncHintMs: 25 },
    );

    const slowUploadTrigger = await screen.findByRole("button", {
      name: "Still syncing household — slow connection",
    });
    await user.click(slowUploadTrigger);
    expect(
      screen.getByText(
        "Still working — waiting for Cloud Sync. Your changes are saved on this device.",
      ),
    ).toBeTruthy();
    unmountUploadSlow();

    // Non-upload sync phase shows standard slow-sync hint detail
    renderMenuWithSync(
      { isConnected: true, isSignedIn: true },
      {
        status: "syncing",
        activity_phase: "pulling_household",
        active_household: { household_id: "home", name: "North House", member_count: 2 },
      },
      { graph },
      { slowSyncHintMs: 25 },
    );

    const slowPullTrigger = await screen.findByRole("button", {
      name: "Still syncing household — slow connection",
    });
    await user.click(slowPullTrigger);
    expect(screen.getByText("Still working — waiting for Cloud Sync…")).toBeTruthy();
  });

  it("shows disabled Signing in… button with spinner and cancelable waiting row in popover (calling cancelSignIn)", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const graph = buildNonEmptyGraph();
    const cancelSignIn = vi.fn();

    // Case 1: status === "local_only" with activity_phase === "signing_in"
    const { unmount } = renderMenuWithSync(
      { cancelSignIn },
      { status: "local_only", activity_phase: "signing_in" },
      { graph },
    );

    await user.click(screen.getByRole("button", { name: /Backup/i }));
    const signingInBtn = screen.getByRole("button", { name: /Signing in…/i }) as HTMLButtonElement;
    expect(signingInBtn.disabled).toBe(true);
    expect(signingInBtn.querySelector('[data-spinner-variant="arc"]')).toBeTruthy();
    expect(screen.getByText("Waiting for Google sign-in…")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /^Cancel$/i }));
    expect(cancelSignIn).toHaveBeenCalledTimes(1);
    unmount();

    // Case 2: status === "connecting" with activity_phase === "signing_in" and user === null
    const { unmount: unmountConnectingNoUser } = renderMenuWithSync(
      { cancelSignIn },
      { status: "connecting", activity_phase: "signing_in", user: null },
      { graph },
    );

    await user.click(screen.getByRole("button", { name: "Waiting for Google sign-in" }));
    expect(screen.getByText("Waiting for Google sign-in…")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Cancel$/i }));
    expect(cancelSignIn).toHaveBeenCalledTimes(2);
    unmountConnectingNoUser();

    // Case 3: when user !== null (already signed in), Cancel is omitted because cancelSignIn() is a no-op
    renderMenuWithSync(
      { cancelSignIn, isSignedIn: true },
      {
        status: "connecting",
        activity_phase: "signing_in",
        user: { uid: "u1", display_name: "Jordan Lee", email: "jordan@example.test" },
      },
      { graph },
    );

    await user.click(screen.getByRole("button", { name: "Waiting for Google sign-in" }));
    expect(screen.queryByRole("button", { name: /^Cancel$/i })).toBeNull();
    expect(screen.getByRole("button", { name: /Sign Out/i })).toBeTruthy();
  });

  it("opens popover programmatically when dataBackupMenuOpenRequestSeq increments past initial mount value", () => {
    restoreViewport = mockViewport("desktop");
    const appCtx = createMockAppContext({ graph: buildNonEmptyGraph() });
    const baseSyncCtx: CasaOpsSyncContextValue = {
      ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
      isConfigured: true,
      dataBackupMenuOpenRequestSeq: 2,
      sync: {
        ...DEFAULT_UNCONFIGURED_SYNC_STATE,
        status: "synced",
        active_household: { household_id: "home", name: "North House", member_count: 1 },
      },
    };

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={appCtx}>
        <CasaOpsSyncContext.Provider value={baseSyncCtx}>
          <DataBackupMenu />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    // Does NOT auto-open on initial mount
    expect(screen.queryByRole("dialog", { name: "Data and Sync" })).toBeNull();

    // Opens when sequence increments
    rerender(
      <CasaOpsAppContext.Provider value={appCtx}>
        <CasaOpsSyncContext.Provider value={{ ...baseSyncCtx, dataBackupMenuOpenRequestSeq: 3 }}>
          <DataBackupMenu />
        </CasaOpsSyncContext.Provider>
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByRole("dialog", { name: "Data and Sync" })).toBeTruthy();
  });

  it("renders compact Reminders row with accurate status copy and opens reminder settings (AC-7)", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const graph = buildNonEmptyGraph();
    const openReminderSettings = vi.fn();

    // Default: In-app active
    const { unmount: u1 } = renderMenu({
      graph,
      reminderPermission: "default",
      openReminderSettings,
    });
    await user.click(screen.getByRole("button", { name: /Backup/i }));
    expect(screen.getByText("Preferences")).toBeTruthy();
    const inAppRow = screen.getByRole("button", { name: /Reminders.*In-app active/i });
    expect(inAppRow).toBeTruthy();
    await user.click(inAppRow);
    expect(openReminderSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: /Data and Backup/i })).toBeNull();
    u1();

    // Granted + enabled: Browser alerts on
    const { unmount: u2 } = renderMenu({
      graph,
      reminderPermission: "granted",
      reminderPrefs: {
        browser_notifications_enabled: true,
        notify_scheduled: true,
        notify_follow_ups: true,
        notify_gate_unlocks: true,
        scheduled_lead_days: 1,
      },
    });
    await user.click(screen.getByRole("button", { name: /Backup/i }));
    expect(screen.getByRole("button", { name: /Reminders.*Browser alerts on/i })).toBeTruthy();
    u2();

    // Denied: Browser alerts blocked
    const { unmount: u3 } = renderMenu({
      graph,
      reminderPermission: "denied",
    });
    await user.click(screen.getByRole("button", { name: /Backup/i }));
    expect(screen.getByRole("button", { name: /Reminders.*Browser alerts blocked/i })).toBeTruthy();
    u3();

    // Regression (PR #123): clicking Backup trigger while ReminderSettingsPopover is open closes reminder settings without stacking DataBackupMenu
    const closeReminderSettings = vi.fn();
    renderMenu({
      graph,
      reminderSettingsOpen: true,
      closeReminderSettings,
    });
    await user.click(screen.getByRole("button", { name: /Backup/i }));
    expect(closeReminderSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: /Data and Backup/i })).toBeNull();
  });
});

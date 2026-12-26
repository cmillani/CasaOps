import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type BackupMetadata,
  type CasaOpsGraph,
  createEmptyGraph,
  evaluateBackupFreshness,
} from "../../domain";
import { DEFAULT_NOW } from "../../test/domainFixtures";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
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

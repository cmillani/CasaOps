import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyGraph, createSnapshotEnvelope, type GraphDiffSummary } from "../../domain";
import type { CasaOpsPayloadSummary } from "../../storage";
import type { SyncConflictState, SyncStateSnapshot } from "../../storage/syncAdapter";
import { createMockAppContext } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import {
  CasaOpsSyncContext,
  type CasaOpsSyncContextValue,
  DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
  DEFAULT_UNCONFIGURED_SYNC_STATE,
} from "../state/syncContext";
import { SyncModal } from "./SyncModal";

function makeSummary(overrides: Partial<CasaOpsPayloadSummary> = {}): CasaOpsPayloadSummary {
  return {
    spaces: 2,
    gates: 1,
    deliverables: 1,
    tasks: 4,
    bundles: 1,
    contacts: 1,
    edges: 3,
    timeline_entries: 2,
    reference_specs: 0,
    cancellation_reviews: 0,
    ...overrides,
  };
}

function makeSnapshot() {
  return createSnapshotEnvelope(createEmptyGraph(), "2026-04-14T12:00:00Z");
}

function makeDiff(overrides: Partial<GraphDiffSummary> = {}): GraphDiffSummary {
  return {
    only_in_local: {
      total: 2,
      items: [
        { id: "task_local_1", entity_kind: "task", label: "Measure pantry shelves" },
        { id: "task_local_2", entity_kind: "task", label: "Order cabinet pulls" },
      ],
    },
    only_in_remote: {
      total: 1,
      items: [{ id: "task_remote_1", entity_kind: "task", label: "Schedule electrician" }],
    },
    modified_in_both: {
      total: 1,
      items: [{ id: "gate_1", entity_kind: "gate", label: "Approve tile quote" }],
    },
    edge_diff: {
      only_in_local: 1,
      only_in_remote: 2,
    },
    note_diff: {
      only_in_local: 2,
      only_in_remote: 1,
    },
    has_non_entity_changes: true,
    ...overrides,
  };
}

function makeConflict(overrides: Partial<SyncConflictState> = {}): SyncConflictState {
  return {
    kind: "concurrent_conflict",
    household_id: "home",
    household_name: "North House",
    local: {
      label: "This Device",
      summary: makeSummary({ tasks: 5, spaces: 2, contacts: 1 }),
      last_modified_at: "2026-04-14T14:20:00Z",
      updated_by_label: null,
      revision: 4,
      schema_version: 2,
      snapshot: makeSnapshot(),
    },
    remote: {
      label: "North House",
      summary: makeSummary({ tasks: 4, spaces: 2, contacts: 2 }),
      last_modified_at: "2026-04-14T14:15:00Z",
      updated_by_label: "Alex Rivera",
      revision: 5,
      schema_version: 2,
      snapshot: makeSnapshot(),
    },
    diff: makeDiff(),
    local_exceeds_cloud_limit: false,
    remote_schema_unsupported: false,
    ...overrides,
  };
}

function renderModal(
  syncOverrides: Partial<CasaOpsSyncContextValue> = {},
  syncStateOverrides: Partial<SyncStateSnapshot> = {},
  appOverrides: Partial<CasaOpsAppContextValue> = {},
  modalProps: { readonly slowActionHintMs?: number } = {},
) {
  const appCtx = createMockAppContext(appOverrides);
  const syncCtx: CasaOpsSyncContextValue = {
    ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
    isConfigured: true,
    isSignedIn: true,
    isSyncModalOpen: true,
    syncModalMode: "auto",
    ...syncOverrides,
    sync: {
      ...DEFAULT_UNCONFIGURED_SYNC_STATE,
      status: "synced",
      user: {
        uid: "uid-synthetic-9876543210-very-long-account-id",
        display_name: "Jordan Lee",
        email: "jordan@example.test",
      },
      ...syncOverrides.sync,
      ...syncStateOverrides,
    },
  };

  const utils = render(
    <CasaOpsAppContext.Provider value={appCtx}>
      <CasaOpsSyncContext.Provider value={syncCtx}>
        <SyncModal {...modalProps} />
      </CasaOpsSyncContext.Provider>
    </CasaOpsAppContext.Provider>,
  );

  return { appCtx, syncCtx, ...utils };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SyncModal", () => {
  it("renders nothing when isSyncModalOpen is false", () => {
    renderModal({ isSyncModalOpen: false, syncModalMode: null });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  describe("Mode 1: Sign Out confirmation", () => {
    it("shows default reassurance for connected household, keeps erase checkbox unchecked, and signs out without erasing by default", async () => {
      const user = userEvent.setup();
      const confirmSignOutSync = vi.fn(async () => true);
      const closeSyncModal = vi.fn();

      renderModal(
        {
          syncModalMode: "sign_out",
          hasUnsyncedLocalChanges: false,
          confirmSignOutSync,
          closeSyncModal,
        },
        {
          active_household: { household_id: "home", name: "North House", member_count: 2 },
        },
      );

      const dialog = screen.getByRole("dialog", { name: /Sign Out of Cloud Sync\?/i });
      expect(dialog.getAttribute("aria-modal")).toBe("true");
      expect(screen.getByText(/Your household data stays saved on this device/i)).toBeTruthy();
      expect(
        screen.getByText(/Your Cloud copy also remains in your household cloud account/i),
      ).toBeTruthy();
      expect(screen.queryByText(/Firebase/i)).toBeNull();

      const checkbox = screen.getByRole("checkbox", {
        name: /Also erase household data from this device/i,
      }) as HTMLInputElement;
      expect(checkbox.checked).toBe(false);

      await user.click(screen.getByRole("button", { name: /^Sign Out$/i }));
      expect(confirmSignOutSync).toHaveBeenCalledWith({ eraseLocalDevice: false });

      await user.click(screen.getByRole("button", { name: /Cancel/i }));
      expect(closeSyncModal).toHaveBeenCalledTimes(1);
    });

    it("shows tailored Sign Out copy when no household is connected yet (e.g. from Access Pending)", () => {
      renderModal(
        {
          syncModalMode: "sign_out",
          hasUnsyncedLocalChanges: false,
        },
        {
          status: "access_pending",
          active_household: null,
        },
      );

      expect(
        screen.getByText(
          /You haven't connected a household yet\. Signing out keeps all local data on this device\./i,
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/household cloud account/i)).toBeNull();
    });

    it("updates lead copy dynamically and toggles unsynced warning copy when erase checkbox is toggled", async () => {
      const user = userEvent.setup();
      const confirmSignOutSync = vi.fn(async () => true);

      renderModal(
        {
          syncModalMode: "sign_out",
          hasUnsyncedLocalChanges: true,
          confirmSignOutSync,
        },
        {
          active_household: { household_id: "home", name: "North House", member_count: 2 },
        },
      );

      expect(
        screen.getByText(/they will stay only on this device until you sign in again/i),
      ).toBeTruthy();

      const checkbox = screen.getByRole("checkbox", {
        name: /Also erase household data from this device/i,
      });
      await user.click(checkbox);

      expect(
        screen.getByText(
          /Signing out will erase household data from this device\. Your Cloud copy remains safe in your household cloud account\./i,
        ),
      ).toBeTruthy();
      expect(
        screen.getByText(/will be permanently deleted if you erase this device/i),
      ).toBeTruthy();

      const eraseBtn = screen.getByRole("button", { name: /Sign Out & Erase Device/i });
      await user.click(eraseBtn);
      expect(confirmSignOutSync).toHaveBeenCalledWith({ eraseLocalDevice: true });
    });
  });

  describe("Mode 2: Access Pending", () => {
    it("displays guidance, collapsible owner hint, close/offline exits, copies ID with feedback, and shows Checking/still-pending feedback", async () => {
      const user = userEvent.setup();
      const writeText = vi.fn(async () => undefined);
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true,
      });

      const deferredCheck: { resolve: ((ok: boolean) => void) | null } = { resolve: null };
      const checkSyncAccessAgain = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            deferredCheck.resolve = resolve;
          }),
      );
      const openSyncModal = vi.fn();
      const closeSyncModal = vi.fn();

      renderModal(
        { checkSyncAccessAgain, openSyncModal, closeSyncModal },
        { status: "access_pending" },
      );

      expect(
        screen.getByRole("dialog", { name: /Connect Your Account to a Household/i }),
      ).toBeTruthy();
      expect(screen.getByText(/Signed in as Jordan Lee/i)).toBeTruthy();
      expect(screen.getByText(/Setting up your own household for the first time\?/i)).toBeTruthy();
      expect(screen.getByText(/member list in your cloud setup/i)).toBeTruthy();
      expect(screen.queryByText(/member_uids|Firebase Console/i)).toBeNull();

      const uidChip = screen.getByTitle("uid-synthetic-9876543210-very-long-account-id");
      expect(uidChip.textContent).toBe("uid-synthetic-9876543210-very-long-account-id");

      await user.click(screen.getByRole("button", { name: /Copy Account ID/i }));
      expect(writeText).toHaveBeenCalledWith("uid-synthetic-9876543210-very-long-account-id");
      expect(screen.getByRole("button", { name: /^Copied$/i })).toBeTruthy();
      expect(screen.getByText(/Account ID copied to clipboard/i)).toBeTruthy();

      // Check Again shows Checking… while in flight and calm still-waiting status afterwards
      await user.click(screen.getByRole("button", { name: /Check Again/i }));
      expect(screen.getByRole("button", { name: /Checking…/i })).toBeTruthy();
      deferredCheck.resolve?.(true);
      await screen.findByText(/Still waiting for access/i);
      expect(checkSyncAccessAgain).toHaveBeenCalledTimes(1);

      // Mobile exits: Use Offline for Now and top-right Close dialog button
      await user.click(screen.getByRole("button", { name: /Use Offline for Now/i }));
      expect(closeSyncModal).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole("button", { name: /Close dialog/i }));
      expect(closeSyncModal).toHaveBeenCalledTimes(2);

      await user.click(screen.getByRole("button", { name: /Sign Out/i }));
      expect(openSyncModal).toHaveBeenCalledWith("sign_out");
    });

    it("falls back gracefully when clipboard API fails", async () => {
      const user = userEvent.setup();
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) },
        configurable: true,
      });

      renderModal({}, { status: "access_pending" });
      await user.click(screen.getByRole("button", { name: /Copy Account ID/i }));
      // Does not throw and shows fallback feedback
      expect(screen.getByText(/Could not copy automatically/i)).toBeTruthy();
    });
  });

  describe("Mode 3: Household Selection", () => {
    it("renders selectable cards with member counts, close/offline exits, and selects a household", async () => {
      const user = userEvent.setup();
      const selectSyncHousehold = vi.fn(async () => true);
      const openSyncModal = vi.fn();
      const closeSyncModal = vi.fn();

      renderModal(
        { selectSyncHousehold, openSyncModal, closeSyncModal },
        {
          status: "household_select",
          available_households: [
            { household_id: "home_1", name: "North House", member_count: 2 },
            { household_id: "home_2", name: "Lake Cabin", member_count: 1 },
          ],
        },
      );

      expect(screen.getByRole("dialog", { name: /Choose a Household/i })).toBeTruthy();
      expect(screen.getByText(/2 members/i)).toBeTruthy();
      expect(screen.getByText(/1 member\b/i)).toBeTruthy();

      await user.click(screen.getByRole("button", { name: /North House/i }));
      expect(selectSyncHousehold).toHaveBeenCalledWith("home_1");

      await user.click(screen.getByRole("button", { name: /Use Offline for Now/i }));
      expect(closeSyncModal).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole("button", { name: /Sign Out/i }));
      expect(openSyncModal).toHaveBeenCalledWith("sign_out");
    });
  });

  describe("Mode 4: Initial Link / Remote Reset Upload", () => {
    it("renders initial_link_upload with local summary (including other count), target household, and actions", async () => {
      const user = userEvent.setup();
      const resolveSyncWithLocal = vi.fn(async () => true);
      const decideLaterSyncConflict = vi.fn();
      const openSyncModal = vi.fn();

      renderModal(
        { resolveSyncWithLocal, decideLaterSyncConflict, openSyncModal },
        {
          status: "initial_link",
          conflict: makeConflict({
            kind: "initial_link_upload",
            remote: null,
            diff: null,
          }),
        },
      );

      expect(
        screen.getByRole("dialog", { name: /Upload Household Plan to Cloud Sync\?/i }),
      ).toBeTruthy();
      expect(screen.getByText(/11 items: 5 tasks, 2 spaces, 1 contact, 3 other/i)).toBeTruthy();
      expect(screen.getByTitle("North House")).toBeTruthy();

      await user.click(screen.getByRole("button", { name: /Upload to Cloud/i }));
      expect(resolveSyncWithLocal).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole("button", { name: /Decide Later/i }));
      expect(decideLaterSyncConflict).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole("button", { name: /Sign Out/i }));
      expect(openSyncModal).toHaveBeenCalledWith("sign_out");
    });

    it("renders remote_reset_upload heading and disables Upload when local exceeds cloud limit", () => {
      renderModal(
        {},
        {
          status: "initial_link",
          conflict: makeConflict({
            kind: "remote_reset_upload",
            remote: null,
            diff: null,
            local_exceeds_cloud_limit: true,
          }),
        },
      );

      expect(
        screen.getByRole("dialog", { name: /Cloud Household Was Reset — Re-upload Plan\?/i }),
      ).toBeTruthy();
      expect(screen.getByText(/no cloud copy currently exists for this household/i)).toBeTruthy();
      expect(screen.queryByText(/remote snapshot/i)).toBeNull();
      expect(screen.getByText(/900 KB/i)).toBeTruthy();

      const uploadBtn = screen.getByRole("button", {
        name: /Upload to Cloud/i,
      }) as HTMLButtonElement;
      expect(uploadBtn.disabled).toBe(true);
    });
  });

  describe("Mode 5: Two Versions Found / Initial Link Both", () => {
    it("renders concurrent_conflict comparison cards with local timestamps, aligned Keep/Cloud columns, single restore note, download feedback, and symmetric actions", async () => {
      const user = userEvent.setup();
      const resolveSyncWithCloud = vi.fn(async () => true);
      const resolveSyncWithLocal = vi.fn(async () => true);
      const downloadBothSyncBackups = vi.fn();
      const decideLaterSyncConflict = vi.fn();
      const openSyncModal = vi.fn();

      const largeDiff = makeDiff({
        only_in_local: {
          total: 5,
          items: [
            { id: "t1", entity_kind: "task", label: "Local Task 1" },
            { id: "t2", entity_kind: "task", label: "Local Task 2" },
            { id: "t3", entity_kind: "task", label: "Local Task 3" },
            { id: "t4", entity_kind: "task", label: "Local Task 4" },
          ],
        },
        modified_in_both: {
          total: 2,
          items: [
            { id: "g1", entity_kind: "gate", label: "Shared Gate 1" },
            { id: "g2", entity_kind: "gate", label: "Shared Gate 2" },
          ],
        },
      });

      renderModal(
        {
          resolveSyncWithCloud,
          resolveSyncWithLocal,
          downloadBothSyncBackups,
          decideLaterSyncConflict,
          openSyncModal,
        },
        {
          status: "conflict",
          conflict: makeConflict({ kind: "concurrent_conflict", diff: largeDiff }),
        },
      );

      expect(screen.getByRole("dialog", { name: /Two Versions Found/i })).toBeTruthy();
      expect(screen.getByText(/Both this device and North House have changes/i)).toBeTruthy();

      // Zero checkboxes in conflict mode (read-only differences)
      expect(screen.queryAllByRole("checkbox")).toHaveLength(0);

      // This Device card assertions (local human-readable timestamp without UTC jargon + accurate breakdown)
      const localCard = screen.getByTestId("sync-compare-local");
      expect(within(localCard).getByText(/Last edited:/i).textContent).not.toContain("UTC");
      expect(within(localCard).getByText(/Last edited:/i).textContent).not.toContain(
        "Not recorded",
      );
      expect(
        within(localCard).getByText(/11 items \(5 tasks, 2 spaces, 1 contact, 3 other\)/i),
      ).toBeTruthy();
      expect(within(localCard).getByText("Local Task 1")).toBeTruthy();
      expect(within(localCard).getByText("Shared Gate 1")).toBeTruthy();
      expect(within(localCard).queryByText("Shared Gate 2")).toBeNull();
      // total = 5 + 2 = 7, showing 5 -> +2 more
      expect(within(localCard).getByText(/\+2 more/i)).toBeTruthy();
      expect(within(localCard).getByText(/2 notes · 1 link/i)).toBeTruthy();

      // Cloud Household card assertions
      const remoteCard = screen.getByTestId("sync-compare-remote");
      expect(within(remoteCard).getByText(/Last updated:/i).textContent).not.toContain("UTC");
      expect(within(remoteCard).getByText(/by Alex Rivera/i)).toBeTruthy();
      expect(within(remoteCard).getByText("Schedule electrician")).toBeTruthy();
      expect(within(remoteCard).getByText(/1 note · 2 links/i)).toBeTruthy();

      // Safety helper: Download Both Copies shows inline confirmation
      await user.click(screen.getByRole("button", { name: /Download Both Copies/i }));
      expect(downloadBothSyncBackups).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/Downloaded 2 backup files/i)).toBeTruthy();

      // Column alignment: Keep This Device is on the left (DOM-ordered before Use Cloud Version)
      const keepLocalBtn = screen.getByRole("button", { name: /Keep This Device/i });
      const useCloudBtn = screen.getByRole("button", { name: /Use Cloud Version/i });
      expect(
        Boolean(
          keepLocalBtn.compareDocumentPosition(useCloudBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
        ),
      ).toBe(true);

      // Single concise restore note above the buttons
      expect(
        screen.getByText(/The other version is kept in Data & Sync → Restore Previous Data\./i),
      ).toBeTruthy();

      await user.click(useCloudBtn);
      expect(resolveSyncWithCloud).toHaveBeenCalledTimes(1);

      await user.click(keepLocalBtn);
      expect(resolveSyncWithLocal).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole("button", { name: /Decide Later/i }));
      expect(decideLaterSyncConflict).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole("button", { name: /Sign Out/i }));
      expect(openSyncModal).toHaveBeenCalledWith("sign_out");
    });

    it("renders initial_link_both heading, disables both Use Cloud and Keep Local with Reload App on unsupported remote schema, and disables Keep Local when oversized", async () => {
      const user = userEvent.setup();
      const reloadAppForSync = vi.fn();
      const { unmount } = renderModal(
        { reloadAppForSync },
        {
          status: "initial_link",
          conflict: makeConflict({
            kind: "initial_link_both",
            remote_schema_unsupported: true,
          }),
        },
      );

      expect(
        screen.getByRole("dialog", { name: /Choose Which Household Plan to Keep/i }),
      ).toBeTruthy();

      const useCloudBtn = screen.getByRole("button", {
        name: /Use Cloud Version/i,
      }) as HTMLButtonElement;
      const keepBtn = screen.getByRole("button", {
        name: /Keep This Device/i,
      }) as HTMLButtonElement;
      expect(useCloudBtn.disabled).toBe(true);
      expect(keepBtn.disabled).toBe(true);
      expect(screen.getByText(/newer version of CasaOps/i)).toBeTruthy();

      await user.click(screen.getByRole("button", { name: /Reload App/i }));
      expect(reloadAppForSync).toHaveBeenCalledTimes(1);
      unmount();

      renderModal(
        {},
        {
          status: "conflict",
          conflict: makeConflict({
            kind: "concurrent_conflict",
            local_exceeds_cloud_limit: true,
            remote: null,
            diff: null,
          }),
        },
      );
      expect(screen.getByText(/exceeds the cloud sync size limit \(900 KB\)/i)).toBeTruthy();
      expect(
        (screen.getByRole("button", { name: /Keep This Device/i }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(
        (screen.getByRole("button", { name: /Use Cloud Version/i }) as HTMLButtonElement).disabled,
      ).toBe(true);
    });
  });

  describe("Modal UX invariants (Escape, focus trap, focus restoration, errorNotice)", () => {
    it("dismisses via Escape calling decideLaterSyncConflict in conflict mode and closeSyncModal in sign_out mode", async () => {
      const user = userEvent.setup();
      const decideLaterSyncConflict = vi.fn();
      const closeSyncModal = vi.fn();

      const { unmount } = renderModal(
        { decideLaterSyncConflict, closeSyncModal },
        { status: "conflict", conflict: makeConflict() },
      );

      await user.keyboard("{Escape}");
      expect(decideLaterSyncConflict).toHaveBeenCalledTimes(1);
      expect(closeSyncModal).not.toHaveBeenCalled();
      unmount();

      renderModal({
        syncModalMode: "sign_out",
        decideLaterSyncConflict,
        closeSyncModal,
      });

      await user.keyboard("{Escape}");
      expect(closeSyncModal).toHaveBeenCalledTimes(1);
    });

    it("surfaces global errorNotice with dismiss control and inline sync.last_error inside the modal", async () => {
      const user = userEvent.setup();
      const dismissErrorNotice = vi.fn();

      renderModal(
        { syncModalMode: "sign_out" },
        {
          last_error: {
            code: "NETWORK_ERROR",
            message: "Network temporarily unavailable.",
          },
        },
        {
          errorNotice: "Storage warning surfaced inside modal.",
          dismissErrorNotice,
        },
      );

      expect(screen.getByText("Storage warning surfaced inside modal.")).toBeTruthy();
      expect(screen.getByText("Network temporarily unavailable.")).toBeTruthy();

      await user.click(screen.getByRole("button", { name: /Dismiss notice/i }));
      expect(dismissErrorNotice).toHaveBeenCalledTimes(1);
    });

    it("focuses dialog container without pre-scrolling body, traps focus with Tab and Shift+Tab, and restores opener focus on close", async () => {
      const user = userEvent.setup();
      const opener = document.createElement("button");
      opener.textContent = "Opener";
      document.body.appendChild(opener);
      opener.focus();

      const appCtx = createMockAppContext();
      const baseSyncCtx: CasaOpsSyncContextValue = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
        isConfigured: true,
        isSignedIn: true,
        isSyncModalOpen: true,
        syncModalMode: "auto",
        sync: {
          ...DEFAULT_UNCONFIGURED_SYNC_STATE,
          status: "conflict",
          conflict: makeConflict(),
        },
      };

      const { rerender, unmount } = render(
        <CasaOpsAppContext.Provider value={appCtx}>
          <CasaOpsSyncContext.Provider value={baseSyncCtx}>
            <SyncModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );

      const initialDialog = screen.getByRole("dialog");
      expect(document.activeElement).toBe(initialDialog);
      expect(screen.getByTestId("sync-modal-body").scrollTop).toBe(0);

      // Switch mode while remaining open (compare -> sign_out)
      rerender(
        <CasaOpsAppContext.Provider value={appCtx}>
          <CasaOpsSyncContext.Provider value={{ ...baseSyncCtx, syncModalMode: "sign_out" }}>
            <SyncModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );

      const dialog = screen.getByRole("dialog");
      expect(document.activeElement).toBe(dialog);

      const focusables = dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      expect(focusables.length).toBeGreaterThanOrEqual(3);

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      expect(first).toBeDefined();
      expect(last).toBeDefined();

      // Shift+Tab from dialog wraps to last focusable control
      await user.keyboard("{Shift>}{Tab}{/Shift}");
      expect(document.activeElement).toBe(last);

      await user.keyboard("{Tab}");
      expect(document.activeElement).toBe(first);

      await user.keyboard("{Shift>}{Tab}{/Shift}");
      expect(document.activeElement).toBe(last);

      unmount();
      expect(document.activeElement).toBe(opener);
      opener.remove();
    });
  });

  describe("AC-4 & AC-7: Post-import conflict context, household_select handoff, and busy stages", () => {
    it("renders the post-import conflict context banner directly above the comparison cards when postImportConflictContext is true", () => {
      renderModal(
        { postImportConflictContext: true },
        { status: "conflict", conflict: makeConflict({ kind: "concurrent_conflict" }) },
      );

      const banner = screen.getByText(
        /Your household backup is saved on this device — 'This Device' now holds your imported household\. Compare it with the Cloud household below before choosing\./i,
      );
      const localCard = screen.getByTestId("sync-compare-local");
      expect(
        Boolean(banner.compareDocumentPosition(localCard) & Node.DOCUMENT_POSITION_FOLLOWING),
      ).toBe(true);
    });

    it("omits the post-import conflict context banner when postImportConflictContext is false", () => {
      renderModal(
        { postImportConflictContext: false },
        { status: "conflict", conflict: makeConflict({ kind: "concurrent_conflict" }) },
      );

      expect(screen.queryByText(/Your household backup is saved on this device/i)).toBeNull();
    });

    it("holds SyncModal busy during household_select and closes cleanly when settled to synced", async () => {
      const user = userEvent.setup();
      const gate: { resolve: ((ok: boolean) => void) | null } = { resolve: null };
      const selectSyncHousehold = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            gate.resolve = resolve;
          }),
      );
      const closeSyncModal = vi.fn();
      const getLatestSyncSnapshot = vi.fn<() => SyncStateSnapshot>(() => ({
        ...DEFAULT_UNCONFIGURED_SYNC_STATE,
        status: "synced",
      }));

      renderModal(
        { selectSyncHousehold, closeSyncModal, getLatestSyncSnapshot },
        {
          status: "household_select",
          available_households: [
            { household_id: "home_1", name: "North House", member_count: 2 },
            { household_id: "home_2", name: "Lake Cabin", member_count: 1 },
          ],
        },
      );

      const northBtn = screen.getByRole("button", { name: /North House/i }) as HTMLButtonElement;
      const cabinBtn = screen.getByRole("button", { name: /Lake Cabin/i }) as HTMLButtonElement;

      await user.click(northBtn);

      const dialog = screen.getByRole("dialog");
      expect(dialog.getAttribute("aria-busy")).toBe("true");
      expect(screen.getByText("Connecting to North House…")).toBeTruthy();
      expect(northBtn.disabled).toBe(true);
      expect(cabinBtn.disabled).toBe(true);
      expect(northBtn.querySelector('[data-spinner-variant="arc"]')).toBeTruthy();
      expect(cabinBtn.querySelector('[data-spinner-variant="arc"]')).toBeNull();
      expect(
        (screen.getByRole("button", { name: /Close dialog/i }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(
        (screen.getByRole("button", { name: /Use Offline for Now/i }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);

      // Escape is blocked while busy
      await user.keyboard("{Escape}");
      expect(closeSyncModal).not.toHaveBeenCalled();

      gate.resolve?.(true);
      await vi.waitFor(() => {
        expect(closeSyncModal).toHaveBeenCalledTimes(1);
      });
    });

    it("keeps SyncModal open in-place when household_select transitions to conflict", async () => {
      const user = userEvent.setup();
      const gate: { resolve: ((ok: boolean) => void) | null } = { resolve: null };
      const selectSyncHousehold = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            gate.resolve = resolve;
          }),
      );
      const closeSyncModal = vi.fn();
      const conflictState = makeConflict({ kind: "initial_link_both" });
      const getLatestSyncSnapshot = vi.fn<() => SyncStateSnapshot>(() => ({
        ...DEFAULT_UNCONFIGURED_SYNC_STATE,
        status: "conflict",
        conflict: conflictState,
      }));

      const appCtx = createMockAppContext();
      const baseSyncCtx: CasaOpsSyncContextValue = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
        isConfigured: true,
        isSignedIn: true,
        isSyncModalOpen: true,
        syncModalMode: "auto",
        selectSyncHousehold,
        closeSyncModal,
        getLatestSyncSnapshot,
        sync: {
          ...DEFAULT_UNCONFIGURED_SYNC_STATE,
          status: "household_select",
          available_households: [{ household_id: "home_1", name: "North House", member_count: 2 }],
        },
      };

      const { rerender } = render(
        <CasaOpsAppContext.Provider value={appCtx}>
          <CasaOpsSyncContext.Provider value={baseSyncCtx}>
            <SyncModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );

      await user.click(screen.getByRole("button", { name: /North House/i }));
      expect(screen.getByText("Connecting to North House…")).toBeTruthy();

      // Simulate transient connecting status mid-flight — modal stays pinned open!
      rerender(
        <CasaOpsAppContext.Provider value={appCtx}>
          <CasaOpsSyncContext.Provider
            value={{
              ...baseSyncCtx,
              sync: { ...baseSyncCtx.sync, status: "connecting" },
            }}
          >
            <SyncModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(screen.getByText("Connecting to North House…")).toBeTruthy();

      // Transition to conflict as selection finishes
      rerender(
        <CasaOpsAppContext.Provider value={appCtx}>
          <CasaOpsSyncContext.Provider
            value={{
              ...baseSyncCtx,
              sync: { ...baseSyncCtx.sync, status: "conflict", conflict: conflictState },
            }}
          >
            <SyncModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );
      gate.resolve?.(true);

      await screen.findByRole("dialog", { name: /Choose Which Household Plan to Keep/i });
      expect(closeSyncModal).not.toHaveBeenCalled();
    });

    it("keeps SyncModal mounted with inline role=alert when household_select transitions through syncing into offline_pending/error (isSyncModalOpen=false), supports retry, and dismisses via X/Escape", async () => {
      const user = userEvent.setup();
      const gate: { resolve: ((ok: boolean) => void) | null } = { resolve: null };
      const selectSyncHousehold = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            gate.resolve = resolve;
          }),
      );
      const closeSyncModal = vi.fn();
      let latestSnapshot: SyncStateSnapshot = {
        ...DEFAULT_UNCONFIGURED_SYNC_STATE,
        status: "household_select",
        available_households: [
          { household_id: "home_1", name: "North House", member_count: 2 },
          { household_id: "home_2", name: "Lake Cabin", member_count: 1 },
        ],
      };
      const getLatestSyncSnapshot = vi.fn<() => SyncStateSnapshot>(() => latestSnapshot);

      const appCtx = createMockAppContext();
      const baseSyncCtx: CasaOpsSyncContextValue = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
        isConfigured: true,
        isSignedIn: true,
        isSyncModalOpen: true,
        syncModalMode: "auto",
        selectSyncHousehold,
        closeSyncModal,
        getLatestSyncSnapshot,
        sync: latestSnapshot,
      };

      const { rerender } = render(
        <CasaOpsAppContext.Provider value={appCtx}>
          <CasaOpsSyncContext.Provider value={baseSyncCtx}>
            <SyncModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );

      await user.click(screen.getByRole("button", { name: /North House/i }));
      expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("true");

      // Provider moves to syncing and sets isSyncModalOpen = false (syncModalMode = null)
      rerender(
        <CasaOpsAppContext.Provider value={appCtx}>
          <CasaOpsSyncContext.Provider
            value={{
              ...baseSyncCtx,
              isSyncModalOpen: false,
              syncModalMode: null,
              sync: { ...baseSyncCtx.sync, status: "syncing" },
            }}
          >
            <SyncModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(screen.getByText("Connecting to North House…")).toBeTruthy();

      // Pull fails/times out -> status settles to offline_pending with isSyncModalOpen still false
      latestSnapshot = {
        ...baseSyncCtx.sync,
        status: "offline_pending",
        last_error: { code: "NETWORK_ERROR", message: "Connection timed out while linking." },
      };
      rerender(
        <CasaOpsAppContext.Provider value={appCtx}>
          <CasaOpsSyncContext.Provider
            value={{
              ...baseSyncCtx,
              isSyncModalOpen: false,
              syncModalMode: null,
              sync: latestSnapshot,
            }}
          >
            <SyncModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );
      gate.resolve?.(false);

      // Modal stays mounted with aria-busy="false", shows inline role="alert", and allows picking another household
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("Connection timed out while linking.");
      expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");
      const cabinBtn = screen.getByRole("button", { name: /Lake Cabin/i }) as HTMLButtonElement;
      expect(cabinBtn.disabled).toBe(false);
      expect(closeSyncModal).not.toHaveBeenCalled();

      // User can pick another household after failure
      await user.click(cabinBtn);
      expect(selectSyncHousehold).toHaveBeenLastCalledWith("home_2");
      expect(screen.getByText("Connecting to Lake Cabin…")).toBeTruthy();

      // Fail second attempt into error so we can verify X / Escape dismiss cleanly unmounts pinned view
      latestSnapshot = {
        ...baseSyncCtx.sync,
        status: "error",
        last_error: { code: "NETWORK_ERROR", message: "Lake Cabin unreachable." },
      };
      rerender(
        <CasaOpsAppContext.Provider value={appCtx}>
          <CasaOpsSyncContext.Provider
            value={{
              ...baseSyncCtx,
              isSyncModalOpen: false,
              syncModalMode: null,
              sync: latestSnapshot,
            }}
          >
            <SyncModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );
      gate.resolve?.(false);
      await screen.findByText(/Lake Cabin unreachable\./i);

      // Dismiss via X clears pinned view and closes cleanly
      await user.click(screen.getByRole("button", { name: /Close dialog/i }));
      expect(closeSyncModal).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("keeps SyncModal mounted with inline role=alert when Check Again fails into offline_pending/error (isSyncModalOpen=false) and dismisses on Escape", async () => {
      const user = userEvent.setup();
      const gate: { resolve: ((ok: boolean) => void) | null } = { resolve: null };
      const checkSyncAccessAgain = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            gate.resolve = resolve;
          }),
      );
      const closeSyncModal = vi.fn();
      let latestSnapshot: SyncStateSnapshot = {
        ...DEFAULT_UNCONFIGURED_SYNC_STATE,
        status: "access_pending",
        user: {
          uid: "uid-synthetic-123",
          display_name: "Jordan Lee",
          email: "jordan@example.test",
        },
      };
      const getLatestSyncSnapshot = vi.fn<() => SyncStateSnapshot>(() => latestSnapshot);

      const appCtx = createMockAppContext();
      const baseSyncCtx: CasaOpsSyncContextValue = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
        isConfigured: true,
        isSignedIn: true,
        isSyncModalOpen: true,
        syncModalMode: "auto",
        checkSyncAccessAgain,
        closeSyncModal,
        getLatestSyncSnapshot,
        sync: latestSnapshot,
      };

      const { rerender } = render(
        <CasaOpsAppContext.Provider value={appCtx}>
          <CasaOpsSyncContext.Provider value={baseSyncCtx}>
            <SyncModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );

      await user.click(screen.getByRole("button", { name: /Check Again/i }));
      expect(screen.getByText("Checking household access…")).toBeTruthy();

      // Provider transitions to connecting with isSyncModalOpen=false
      rerender(
        <CasaOpsAppContext.Provider value={appCtx}>
          <CasaOpsSyncContext.Provider
            value={{
              ...baseSyncCtx,
              isSyncModalOpen: false,
              syncModalMode: null,
              sync: { ...baseSyncCtx.sync, status: "connecting" },
            }}
          >
            <SyncModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );
      expect(screen.getByRole("dialog")).toBeTruthy();

      // Check fails into error with isSyncModalOpen still false
      latestSnapshot = {
        ...baseSyncCtx.sync,
        status: "error",
        last_error: {
          code: "NETWORK_ERROR",
          message: "Could not reach Cloud Sync to verify access.",
        },
      };
      rerender(
        <CasaOpsAppContext.Provider value={appCtx}>
          <CasaOpsSyncContext.Provider
            value={{
              ...baseSyncCtx,
              isSyncModalOpen: false,
              syncModalMode: null,
              sync: latestSnapshot,
            }}
          >
            <SyncModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );
      gate.resolve?.(false);

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("Could not reach Cloud Sync to verify access.");
      expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");
      expect(screen.queryByText(/Still waiting for access/i)).toBeNull();
      expect(
        (screen.getByRole("button", { name: /Check Again/i }) as HTMLButtonElement).disabled,
      ).toBe(false);

      await user.keyboard("{Escape}");
      expect(closeSyncModal).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("keeps SyncModal mounted with inline role=alert when resolveSyncWithCloud returns false into error (isSyncModalOpen=false) and dismisses via Decide Later", async () => {
      const user = userEvent.setup();
      const gate: { resolve: ((ok: boolean) => void) | null } = { resolve: null };
      const resolveSyncWithCloud = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            gate.resolve = resolve;
          }),
      );
      const decideLaterSyncConflict = vi.fn();
      const conflict = makeConflict({ kind: "concurrent_conflict" });
      let latestSnapshot: SyncStateSnapshot = {
        ...DEFAULT_UNCONFIGURED_SYNC_STATE,
        status: "conflict",
        conflict,
      };
      const getLatestSyncSnapshot = vi.fn<() => SyncStateSnapshot>(() => latestSnapshot);

      const appCtx = createMockAppContext();
      const baseSyncCtx: CasaOpsSyncContextValue = {
        ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
        isConfigured: true,
        isSignedIn: true,
        isSyncModalOpen: true,
        syncModalMode: "auto",
        resolveSyncWithCloud,
        decideLaterSyncConflict,
        getLatestSyncSnapshot,
        sync: latestSnapshot,
      };

      const { rerender } = render(
        <CasaOpsAppContext.Provider value={appCtx}>
          <CasaOpsSyncContext.Provider value={baseSyncCtx}>
            <SyncModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );

      await user.click(screen.getByRole("button", { name: /Use Cloud Version/i }));
      expect(
        screen.getByText("Saving undo copy in Data & Sync and updating from Cloud…"),
      ).toBeTruthy();

      latestSnapshot = {
        ...baseSyncCtx.sync,
        status: "error",
        conflict: null,
        last_error: { code: "NETWORK_ERROR", message: "Failed to download cloud household." },
      };
      rerender(
        <CasaOpsAppContext.Provider value={appCtx}>
          <CasaOpsSyncContext.Provider
            value={{
              ...baseSyncCtx,
              isSyncModalOpen: false,
              syncModalMode: null,
              sync: latestSnapshot,
            }}
          >
            <SyncModal />
          </CasaOpsSyncContext.Provider>
        </CasaOpsAppContext.Provider>,
      );
      gate.resolve?.(false);

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("Failed to download cloud household.");
      expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");

      await user.click(screen.getByRole("button", { name: /Decide Later/i }));
      expect(decideLaterSyncConflict).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("renders standardized StageStatusPanel and inline spinner across Check Again, Upload, Compare, and Sign Out actions plus slow-wait hint", async () => {
      const user = userEvent.setup();

      // 1. access_pending -> Check Again + slowActionHintMs
      const checkGate: { resolve: ((ok: boolean) => void) | null } = { resolve: null };
      const checkSyncAccessAgain = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            checkGate.resolve = resolve;
          }),
      );
      const { unmount: unmountCheck } = renderModal(
        { checkSyncAccessAgain },
        { status: "access_pending" },
        {},
        { slowActionHintMs: 25 },
      );

      await user.click(screen.getByRole("button", { name: /Check Again/i }));
      expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("true");
      expect(screen.getByText("Checking household access…")).toBeTruthy();
      const checkingBtn = screen.getByRole("button", { name: /Checking…/i }) as HTMLButtonElement;
      expect(checkingBtn.disabled).toBe(true);
      expect(checkingBtn.querySelector('[data-spinner-variant="arc"]')).toBeTruthy();

      // Wait for slowActionHintMs to reveal reassurance detail
      await screen.findByText("Still working — waiting for Cloud Sync…");
      checkGate.resolve?.(true);
      await screen.findByText(/Still waiting for access/i);
      expect(screen.queryByText("Still working — waiting for Cloud Sync…")).toBeNull();
      unmountCheck();

      // 2. upload -> Upload to Cloud
      const uploadGate: { resolve: ((ok: boolean) => void) | null } = { resolve: null };
      const resolveSyncWithLocalUpload = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            uploadGate.resolve = resolve;
          }),
      );
      const { unmount: unmountUpload } = renderModal(
        { resolveSyncWithLocal: resolveSyncWithLocalUpload },
        {
          status: "initial_link",
          conflict: makeConflict({ kind: "initial_link_upload", remote: null, diff: null }),
        },
      );
      await user.click(screen.getByRole("button", { name: /Upload to Cloud/i }));
      expect(screen.getByText("Uploading household to Cloud Sync…")).toBeTruthy();
      const uploadingBtn = screen.getByRole("button", { name: /Uploading…/i }) as HTMLButtonElement;
      expect(uploadingBtn.disabled).toBe(true);
      expect(uploadingBtn.querySelector('[data-spinner-variant="arc"]')).toBeTruthy();
      uploadGate.resolve?.(true);
      await vi.waitFor(() => {
        expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");
      });
      unmountUpload();

      // 3. compare -> Use Cloud Version & Keep This Device
      const cloudGate: { resolve: ((ok: boolean) => void) | null } = { resolve: null };
      const localGate: { resolve: ((ok: boolean) => void) | null } = { resolve: null };
      const resolveSyncWithCloud = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            cloudGate.resolve = resolve;
          }),
      );
      const resolveSyncWithLocal = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            localGate.resolve = resolve;
          }),
      );
      const { unmount: unmountCompare } = renderModal(
        { resolveSyncWithCloud, resolveSyncWithLocal },
        { status: "conflict", conflict: makeConflict({ kind: "concurrent_conflict" }) },
      );

      await user.click(screen.getByRole("button", { name: /Use Cloud Version/i }));
      expect(
        screen.getByText("Saving undo copy in Data & Sync and updating from Cloud…"),
      ).toBeTruthy();
      const updatingCloudBtn = screen.getByRole("button", {
        name: /Updating from Cloud…/i,
      }) as HTMLButtonElement;
      expect(updatingCloudBtn.disabled).toBe(true);
      expect(updatingCloudBtn.querySelector('[data-spinner-variant="arc"]')).toBeTruthy();
      cloudGate.resolve?.(true);
      await vi.waitFor(() => {
        expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");
      });

      await user.click(screen.getByRole("button", { name: /Keep This Device/i }));
      expect(
        screen.getByText("Saving undo copy in Data & Sync and uploading household…"),
      ).toBeTruthy();
      const uploadingLocalBtn = screen.getByRole("button", {
        name: /Uploading household…/i,
      }) as HTMLButtonElement;
      expect(uploadingLocalBtn.disabled).toBe(true);
      expect(uploadingLocalBtn.querySelector('[data-spinner-variant="arc"]')).toBeTruthy();
      localGate.resolve?.(true);
      await vi.waitFor(() => {
        expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");
      });
      unmountCompare();

      // 4. sign_out -> Sign Out & Sign Out & Erase Device
      const signOutGate1: { resolve: ((ok: boolean) => void) | null } = { resolve: null };
      const signOutGate2: { resolve: ((ok: boolean) => void) | null } = { resolve: null };
      let signOutCalls = 0;
      const confirmSignOutSync = vi.fn(() => {
        signOutCalls += 1;
        return new Promise<boolean>((resolve) => {
          if (signOutCalls === 1) {
            signOutGate1.resolve = resolve;
          } else {
            signOutGate2.resolve = resolve;
          }
        });
      });

      renderModal(
        { syncModalMode: "sign_out", confirmSignOutSync },
        { active_household: { household_id: "home", name: "North House", member_count: 2 } },
      );

      await user.click(screen.getByRole("button", { name: /^Sign Out$/i }));
      expect(screen.getByText("Signing out of Cloud Sync…")).toBeTruthy();
      const signingOutBtn = screen.getByRole("button", {
        name: /Signing out…/i,
      }) as HTMLButtonElement;
      expect(signingOutBtn.disabled).toBe(true);
      expect(signingOutBtn.querySelector('[data-spinner-variant="arc"]')).toBeTruthy();
      signOutGate1.resolve?.(true);
      await vi.waitFor(() => {
        expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");
      });

      await user.click(
        screen.getByRole("checkbox", { name: /Also erase household data from this device/i }),
      );
      await user.click(screen.getByRole("button", { name: /Sign Out & Erase Device/i }));
      expect(screen.getByText("Signing out and erasing this device…")).toBeTruthy();
      const erasingBtn = screen.getByRole("button", { name: /Erasing…/i }) as HTMLButtonElement;
      expect(erasingBtn.disabled).toBe(true);
      expect(erasingBtn.querySelector('[data-spinner-variant="arc"]')).toBeTruthy();
      signOutGate2.resolve?.(true);
      await vi.waitFor(() => {
        expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");
      });
    });
  });
});

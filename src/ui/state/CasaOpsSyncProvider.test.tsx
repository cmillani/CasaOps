import { act, renderHook, waitFor } from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CasaOpsGraph,
  canonicalStringify,
  createEmptyGraph,
  createSnapshotEnvelope,
  createTask,
  err,
  type IsoDate,
  type IsoTimestamp,
  ok,
} from "../../domain";
import {
  type CasaOpsPayloadSummary,
  createCasaOpsMemoryStorage,
  FakeSyncAdapter,
  type RemoteHouseholdDocument,
  type StorageAdapter,
  type SyncUser,
  sha256HexSync,
} from "../../storage";
import { CasaOpsAppProvider } from "./CasaOpsAppProvider";
import { CasaOpsSyncProvider, type CasaOpsSyncProviderProps } from "./CasaOpsSyncProvider";
import { type CasaOpsRuntimeDependencies, useCasaOpsApp } from "./context";
import { resolveLocalhostE2eSyncHarness } from "./e2eSyncHarness";
import { useCasaOpsSync } from "./syncContext";

const FIXED_NOW: IsoTimestamp = "2026-10-15T12:00:00.000Z";
const FIXED_TODAY: IsoDate = "2026-10-15";

const USER_ALEX: SyncUser = {
  uid: "uid_alex_1",
  display_name: "Alex",
  email: "alex@example.test",
};

function makeGraphWithTask(taskId: string, title: string): CasaOpsGraph {
  const created = createTask(
    createEmptyGraph(),
    { id: taskId, title },
    { now: FIXED_NOW, nextId: () => taskId },
  );
  if (!created.ok) {
    throw new Error(created.error.message);
  }
  return created.value.graph;
}

function makeRemoteDoc(
  householdId: string,
  graph: CasaOpsGraph,
  remoteRevision: number,
  updatedByLabel = "Sam",
): RemoteHouseholdDocument {
  const envelope = createSnapshotEnvelope(graph, FIXED_NOW);
  const canonical = canonicalStringify(graph);
  return {
    household_id: householdId,
    exists: true,
    remote_revision: remoteRevision,
    schema_version: envelope.schema_version,
    exported_at: envelope.exported_at,
    payload_checksum: sha256HexSync(canonical),
    raw_payload: graph,
    updated_at: FIXED_NOW,
    updated_by_uid: "uid_sam_2",
    updated_by_label: updatedByLabel,
  };
}

function createCombinedWrapper(options: {
  readonly storage: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
  readonly syncAdapter?: CasaOpsSyncProviderProps["syncAdapter"];
  readonly coordinatorOptions?: CasaOpsSyncProviderProps["coordinatorOptions"];
  readonly downloadFile?: (filename: string, content: string) => void;
  readonly appOverrides?: Partial<CasaOpsRuntimeDependencies>;
}) {
  const deps: CasaOpsRuntimeDependencies = {
    storage: options.storage,
    clock: () => FIXED_NOW,
    localDateClock: () => FIXED_TODAY,
    ...options.appOverrides,
  };
  return function Wrapper({ children }: { readonly children: React.ReactNode }) {
    return (
      <CasaOpsAppProvider dependencies={deps}>
        <CasaOpsSyncProvider
          syncAdapter={options.syncAdapter}
          coordinatorOptions={options.coordinatorOptions}
          downloadFile={options.downloadFile}
        >
          {children}
        </CasaOpsSyncProvider>
      </CasaOpsAppProvider>
    );
  };
}

function useAppAndSync() {
  const app = useCasaOpsApp();
  const syncCtx = useCasaOpsSync();
  return { app, syncCtx };
}

describe("CasaOpsSyncProvider", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    window.history.replaceState(null, "", "#/focus/do-now");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as Window & { __CASAOPS_E2E_SYNC_SCENARIO__?: unknown })
      .__CASAOPS_E2E_SYNC_SCENARIO__;
  });

  it("stays unconfigured with safe no-op actions when syncAdapter is omitted or unconfigured", async () => {
    const storage = createCasaOpsMemoryStorage({
      clock: () => FIXED_NOW,
      localDateClock: () => FIXED_TODAY,
    });
    const unconfiguredAdapter = new FakeSyncAdapter({ configured: false });

    const { result } = renderHook(() => useAppAndSync(), {
      wrapper: createCombinedWrapper({ storage, syncAdapter: unconfiguredAdapter }),
    });

    await waitFor(() => {
      expect(result.current.app.bootStatus).toBe("volatile_empty");
    });

    expect(result.current.syncCtx.isConfigured).toBe(false);
    expect(result.current.syncCtx.isConnected).toBe(false);
    expect(result.current.syncCtx.isSignedIn).toBe(false);
    expect(result.current.syncCtx.sync.status).toBe("unconfigured");
    expect(result.current.syncCtx.isSyncModalOpen).toBe(false);
    expect(await result.current.syncCtx.signInSync()).toBe(false);
    expect(await result.current.syncCtx.syncNow()).toBe(false);
    storage.close();
  });

  it("pulls remote household on sign-in without incrementing localEditSeq, and pushes debounced normal user edits", async () => {
    const storage = createCasaOpsMemoryStorage({
      clock: () => FIXED_NOW,
      localDateClock: () => FIXED_TODAY,
    });
    Object.defineProperty(storage, "persistence_mode", { value: "persistent", configurable: true });
    const remoteGraph = makeGraphWithTask("tk_remote_1", "Inspect Sump Pump");
    const syncAdapter = new FakeSyncAdapter({
      configured: true,
      initialUser: null,
      households: [
        {
          household_id: "home",
          name: "North House",
          member_uids: [USER_ALEX.uid, "uid_sam_2"],
          document: makeRemoteDoc("home", remoteGraph, 2),
        },
      ],
      clock: () => FIXED_NOW,
    });
    syncAdapter.setNextSignInOutcome(ok(USER_ALEX));

    const { result } = renderHook(() => useAppAndSync(), {
      wrapper: createCombinedWrapper({
        storage,
        syncAdapter,
        coordinatorOptions: { debounceMs: 10 },
      }),
    });

    await waitFor(() => {
      expect(result.current.app.bootStatus).toBe("empty");
    });
    expect(result.current.syncCtx.isConfigured).toBe(true);
    expect(result.current.syncCtx.isSignedIn).toBe(false);
    expect(result.current.app.localEditSeq).toBe(0);

    // Sign in -> pulls remote household without incrementing localEditSeq (zero echo loop)
    await act(async () => {
      const signedIn = await result.current.syncCtx.signInSync();
      expect(signedIn).toBe(true);
    });

    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("synced");
      expect(result.current.app.graph.tasks.tk_remote_1?.title).toBe("Inspect Sump Pump");
    });
    expect(result.current.syncCtx.isConnected).toBe(true);
    expect(result.current.syncCtx.isSignedIn).toBe(true);
    expect(result.current.syncCtx.hasUnsyncedLocalChanges).toBe(false);
    expect(result.current.app.localEditSeq).toBe(0);

    // Normal user edit increments localEditSeq and pushes to remote
    await act(async () => {
      const created = await result.current.app.createSpaceEntity({ title: "Garage" });
      expect(created.ok).toBe(true);
    });
    expect(result.current.app.localEditSeq).toBe(1);

    await waitFor(() => {
      const remoteDoc = syncAdapter.getRemoteDocument("home");
      expect(remoteDoc?.remote_revision).toBe(3);
    });
    storage.close();
  });

  it("auto-opens SyncModal on access_pending, household_select, and conflict, supports downloadBothSyncBackups, and auto-closes on resolution", async () => {
    const storage = createCasaOpsMemoryStorage({
      clock: () => FIXED_NOW,
      localDateClock: () => FIXED_TODAY,
    });
    Object.defineProperty(storage, "persistence_mode", { value: "persistent", configurable: true });
    const localGraph = makeGraphWithTask("tk_local_1", "Local Paint Swatches");
    const remoteGraph = makeGraphWithTask("tk_remote_2", "Cloud Roof Inspection");
    await storage.save(createSnapshotEnvelope(localGraph, FIXED_NOW), { now: FIXED_NOW });

    const syncAdapter = new FakeSyncAdapter({
      configured: true,
      initialUser: USER_ALEX,
      households: [],
      clock: () => FIXED_NOW,
    });
    const downloadFile = vi.fn();

    const { result } = renderHook(() => useAppAndSync(), {
      wrapper: createCombinedWrapper({
        storage,
        syncAdapter,
        coordinatorOptions: { debounceMs: 10 },
        downloadFile,
      }),
    });

    // 0 authorized households -> access_pending -> auto-opens SyncModal
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("access_pending");
      expect(result.current.syncCtx.syncModalMode).toBe("auto");
      expect(result.current.syncCtx.isSyncModalOpen).toBe(true);
    });

    // Grant access to 2 households -> checkSyncAccessAgain -> household_select
    syncAdapter.setHousehold({
      household_id: "home_a",
      name: "North House",
      member_uids: [USER_ALEX.uid],
      document: makeRemoteDoc("home_a", remoteGraph, 4),
    });
    syncAdapter.setHousehold({
      household_id: "home_b",
      name: "Lake Cabin",
      member_uids: [USER_ALEX.uid],
      document: null,
    });

    await act(async () => {
      await result.current.syncCtx.checkSyncAccessAgain();
    });

    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("household_select");
      expect(result.current.syncCtx.syncModalMode).toBe("auto");
    });

    // Select household with remote data while local also has data -> initial_link conflict
    await act(async () => {
      await result.current.syncCtx.selectSyncHousehold("home_a");
    });

    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("initial_link");
      expect(result.current.syncCtx.sync.conflict).not.toBeNull();
      expect(result.current.syncCtx.syncModalMode).toBe("auto");
      expect(result.current.syncCtx.hasUnsyncedLocalChanges).toBe(true);
    });

    // Download both copies without mutating or closing modal
    act(() => {
      result.current.syncCtx.downloadBothSyncBackups();
    });
    expect(downloadFile).toHaveBeenCalledTimes(2);
    expect(downloadFile.mock.calls[0]?.[0]).toMatch(/casaops-sync-local-/);
    expect(downloadFile.mock.calls[1]?.[0]).toMatch(/casaops-sync-cloud-/);
    expect(result.current.syncCtx.isSyncModalOpen).toBe(true);

    // Decide Later dismisses conflict modal cleanly; reopen brings it back
    act(() => {
      result.current.syncCtx.decideLaterSyncConflict();
    });
    expect(result.current.syncCtx.isSyncModalOpen).toBe(false);
    expect(result.current.syncCtx.sync.conflict_dismissed).toBe(true);

    await act(async () => {
      await result.current.syncCtx.reopenSyncConflict();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.isSyncModalOpen).toBe(true);
      expect(result.current.syncCtx.syncModalMode).toBe("auto");
    });

    // Resolve with Cloud -> applies remote snapshot and auto-closes modal
    await act(async () => {
      const okRes = await result.current.syncCtx.resolveSyncWithCloud();
      expect(okRes).toBe(true);
    });

    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("synced");
      expect(result.current.syncCtx.isSyncModalOpen).toBe(false);
      expect(result.current.app.graph.tasks.tk_remote_2?.title).toBe("Cloud Roof Inspection");
    });
    storage.close();
  });

  it("keeps sign_out modal user-controlled, erases local on sign out when requested, and never pushes wipe to cloud", async () => {
    const storage = createCasaOpsMemoryStorage({
      clock: () => FIXED_NOW,
      localDateClock: () => FIXED_TODAY,
    });
    Object.defineProperty(storage, "persistence_mode", { value: "persistent", configurable: true });
    const remoteGraph = makeGraphWithTask("tk_keep_cloud", "Stay Safe In Cloud");
    const syncAdapter = new FakeSyncAdapter({
      configured: true,
      initialUser: USER_ALEX,
      households: [
        {
          household_id: "home",
          name: "North House",
          member_uids: [USER_ALEX.uid],
          document: makeRemoteDoc("home", remoteGraph, 1),
        },
      ],
      clock: () => FIXED_NOW,
    });

    const { result } = renderHook(() => useAppAndSync(), {
      wrapper: createCombinedWrapper({ storage, syncAdapter }),
    });

    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("synced");
      expect(result.current.app.graph.tasks.tk_keep_cloud).toBeDefined();
    });

    act(() => {
      result.current.syncCtx.openSyncModal("sign_out");
    });
    expect(result.current.syncCtx.syncModalMode).toBe("sign_out");
    expect(result.current.syncCtx.isSyncModalOpen).toBe(true);

    await act(async () => {
      const okOut = await result.current.syncCtx.confirmSignOutSync({ eraseLocalDevice: true });
      expect(okOut).toBe(true);
    });

    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("local_only");
      expect(result.current.syncCtx.isSyncModalOpen).toBe(false);
      expect(result.current.app.isEmpty).toBe(true);
    });

    // Remote household must remain completely untouched
    expect(syncAdapter.getRemoteDocument("home")?.remote_revision).toBe(1);
    storage.close();
  });

  it("surfaces sign-in auth error in sync.last_error and pauses pushes in volatile mode", async () => {
    const storage = createCasaOpsMemoryStorage({
      clock: () => FIXED_NOW,
      localDateClock: () => FIXED_TODAY,
    });
    // Keep persistence_mode = "volatile"
    const syncAdapter = new FakeSyncAdapter({
      configured: true,
      initialUser: null,
      households: [
        {
          household_id: "home",
          name: "North House",
          member_uids: [USER_ALEX.uid],
          document: null,
        },
      ],
      clock: () => FIXED_NOW,
    });
    syncAdapter.setNextSignInOutcome(
      err({
        code: "AUTH_POPUP_BLOCKED",
        message: "Sign-in popup was blocked by your browser.",
      }),
    );

    const { result } = renderHook(() => useAppAndSync(), {
      wrapper: createCombinedWrapper({
        storage,
        syncAdapter,
        coordinatorOptions: { debounceMs: 10 },
      }),
    });

    await waitFor(() => {
      expect(result.current.app.bootStatus).toBe("volatile_empty");
    });

    await act(async () => {
      const okSignIn = await result.current.syncCtx.signInSync();
      expect(okSignIn).toBe(false);
    });

    expect(result.current.syncCtx.sync.last_error?.code).toBe("AUTH_POPUP_BLOCKED");

    // Sign in successfully in volatile mode -> edit must NOT push while volatile
    syncAdapter.setNextSignInOutcome(ok(USER_ALEX));
    await act(async () => {
      await result.current.syncCtx.signInSync();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.isSignedIn).toBe(true);
    });

    await act(async () => {
      await result.current.app.createSpaceEntity({ title: "Volatile Porch" });
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(syncAdapter.getRemoteDocument("home")).toBeNull();
    storage.close();
  });

  it("keeps isConnected true during sync error with active household and refreshes dismissed conflicts via openSyncModal('auto')", async () => {
    const storage = createCasaOpsMemoryStorage({
      clock: () => FIXED_NOW,
      localDateClock: () => FIXED_TODAY,
    });
    Object.defineProperty(storage, "persistence_mode", { value: "persistent", configurable: true });
    const remoteGraph = makeGraphWithTask("tk_r1", "Remote Baseline");
    const syncAdapter = new FakeSyncAdapter({
      configured: true,
      initialUser: USER_ALEX,
      households: [
        {
          household_id: "home",
          name: "North House",
          member_uids: [USER_ALEX.uid, "uid_sam_2"],
          document: makeRemoteDoc("home", remoteGraph, 2),
        },
      ],
      clock: () => FIXED_NOW,
    });

    const { result } = renderHook(() => useAppAndSync(), {
      wrapper: createCombinedWrapper({
        storage,
        syncAdapter,
        coordinatorOptions: { debounceMs: 10 },
      }),
    });

    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("synced");
      expect(result.current.syncCtx.isConnected).toBe(true);
    });

    // Inject permission-denied push failure -> status becomes error while active_household stays set
    vi.spyOn(syncAdapter, "pushRemoteState").mockResolvedValueOnce(
      err({ code: "PERMISSION_DENIED", message: "Access revoked" }),
    );
    await act(async () => {
      await result.current.app.createSpaceEntity({ title: "Local Edit Before Error" });
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("error");
    });
    expect(result.current.syncCtx.sync.active_household).not.toBeNull();
    expect(result.current.syncCtx.isConnected).toBe(true);

    // Advance remote revision and trigger conflict via syncNow
    const newerRemote = makeGraphWithTask("tk_r2", "Partner Newer Edit");
    syncAdapter.setHousehold({
      household_id: "home",
      name: "North House",
      member_uids: [USER_ALEX.uid, "uid_sam_2"],
      document: makeRemoteDoc("home", newerRemote, 3),
    });

    await act(async () => {
      await result.current.syncCtx.syncNow();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("conflict");
      expect(result.current.syncCtx.isSyncModalOpen).toBe(true);
    });

    // Dismiss conflict via Decide Later, then reopen via openSyncModal("auto")
    act(() => {
      result.current.syncCtx.decideLaterSyncConflict();
    });
    expect(result.current.syncCtx.sync.conflict_dismissed).toBe(true);
    expect(result.current.syncCtx.isSyncModalOpen).toBe(false);

    act(() => {
      result.current.syncCtx.openSyncModal("auto");
    });
    await waitFor(() => {
      expect(result.current.syncCtx.isSyncModalOpen).toBe(true);
      expect(result.current.syncCtx.sync.conflict_dismissed).toBe(false);
    });
    storage.close();
  });

  it("clears demo flag on initial remote pull and does not overwrite concurrent local edits during watermark updates", async () => {
    const storage = createCasaOpsMemoryStorage({
      clock: () => FIXED_NOW,
      localDateClock: () => FIXED_TODAY,
    });
    Object.defineProperty(storage, "persistence_mode", { value: "persistent", configurable: true });
    const remoteGraph = makeGraphWithTask("tk_cloud_home", "Cloud Household Task");
    const syncAdapter = new FakeSyncAdapter({
      configured: true,
      initialUser: null,
      households: [
        {
          household_id: "home",
          name: "North House",
          member_uids: [USER_ALEX.uid],
          document: makeRemoteDoc("home", remoteGraph, 2),
        },
      ],
      clock: () => FIXED_NOW,
    });
    syncAdapter.setNextSignInOutcome(ok(USER_ALEX));
    const loadSpy = vi.spyOn(storage, "load");

    const { result } = renderHook(() => useAppAndSync(), {
      wrapper: createCombinedWrapper({
        storage,
        syncAdapter,
        coordinatorOptions: { debounceMs: 10 },
      }),
    });

    await waitFor(() => expect(result.current.app.bootStatus).toBe("empty"));

    // Load unmodified demo first, then sign in -> remote pull must clear isDemoActive
    await act(async () => {
      expect(await result.current.app.loadSampleHousehold()).toBe(true);
    });
    expect(result.current.app.isDemoActive).toBe(true);

    await act(async () => {
      expect(await result.current.syncCtx.signInSync()).toBe(true);
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("synced");
      expect(result.current.app.graph.tasks.tk_cloud_home?.title).toBe("Cloud Household Task");
    });
    expect(result.current.app.isDemoActive).toBe(false);

    // Push a local edit; sync_watermark_updated must NOT call storage.load() on the UI provider
    const loadCallsBeforeEdit = loadSpy.mock.calls.length;
    await act(async () => {
      const created = await result.current.app.createSpaceEntity({ title: "Sunroom" });
      expect(created.ok).toBe(true);
    });
    await waitFor(() => {
      expect(syncAdapter.getRemoteDocument("home")?.remote_revision).toBe(3);
    });
    expect(
      Object.values(result.current.app.graph.spaces).some((space) => space.title === "Sunroom"),
    ).toBe(true);
    // SyncCoordinator calls storage.load() once internally to push; AppProvider does not trigger an extra reload
    expect(loadSpy.mock.calls.length).toBeLessThanOrEqual(loadCallsBeforeEdit + 2);
    storage.close();
  });
});

describe("resolveLocalhostE2eSyncHarness", () => {
  afterEach(() => {
    delete (window as Window & { __CASAOPS_E2E_SYNC_SCENARIO__?: unknown })
      .__CASAOPS_E2E_SYNC_SCENARIO__;
  });

  it("returns null when preset is unset or invalid", () => {
    expect(resolveLocalhostE2eSyncHarness()).toBeNull();
    (window as Window & { __CASAOPS_E2E_SYNC_SCENARIO__?: unknown }).__CASAOPS_E2E_SYNC_SCENARIO__ =
      "invalid_preset";
    expect(resolveLocalhostE2eSyncHarness()).toBeNull();
  });

  it("resolves offline_pending_warning and conflict_modal presets on localhost", async () => {
    (window as Window & { __CASAOPS_E2E_SYNC_SCENARIO__?: unknown }).__CASAOPS_E2E_SYNC_SCENARIO__ =
      "offline_pending_warning";
    const offlineHarness = resolveLocalhostE2eSyncHarness();
    expect(offlineHarness).not.toBeNull();
    expect(offlineHarness?.syncAdapter.isConfigured()).toBe(true);
    expect(offlineHarness?.coordinatorOptions?.cloudSizeThresholds?.warnBytes).toBe(100);

    (window as Window & { __CASAOPS_E2E_SYNC_SCENARIO__?: unknown }).__CASAOPS_E2E_SYNC_SCENARIO__ =
      "conflict_modal";
    const conflictHarness = resolveLocalhostE2eSyncHarness();
    expect(conflictHarness).not.toBeNull();
    expect(conflictHarness?.syncAdapter.isConfigured()).toBe(true);
    const pullRes = await conflictHarness?.syncAdapter.pullRemoteState("home");
    expect(pullRes?.ok).toBe(true);
    if (pullRes?.ok) {
      expect(pullRes.value.exists).toBe(true);
      expect(pullRes.value.remote_revision).toBe(2);
      expect(pullRes.value.updated_by_label).toBe("Sam");
    }
  });
});

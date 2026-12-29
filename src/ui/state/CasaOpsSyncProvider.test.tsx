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

function createDeferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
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
    expect(await result.current.syncCtx.retryInitialSync()).toBe(false);
    expect(result.current.syncCtx.getLatestSyncSnapshot().status).toBe("unconfigured");
    result.current.syncCtx.cancelSignIn();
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

  it("exposes cancelSignIn, retryInitialSync, getLatestSyncSnapshot, and requestOpenDataBackupMenu", async () => {
    const storage = createCasaOpsMemoryStorage({
      clock: () => FIXED_NOW,
      localDateClock: () => FIXED_TODAY,
    });
    Object.defineProperty(storage, "persistence_mode", { value: "persistent", configurable: true });
    const remoteGraph = makeGraphWithTask("tk_retry_1", "Retryable Cloud Task");
    const syncAdapter = new FakeSyncAdapter({
      configured: true,
      initialUser: null,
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

    const signInDeferred = createDeferred<Awaited<ReturnType<FakeSyncAdapter["signIn"]>>>();
    vi.spyOn(syncAdapter, "signIn").mockImplementationOnce(() => signInDeferred.promise);

    const { result } = renderHook(() => useAppAndSync(), {
      wrapper: createCombinedWrapper({ storage, syncAdapter }),
    });
    await waitFor(() => expect(result.current.app.bootStatus).toBe("empty"));

    // requestOpenDataBackupMenu increments sequence monotonically
    expect(result.current.syncCtx.dataBackupMenuOpenRequestSeq).toBe(0);
    act(() => {
      result.current.syncCtx.requestOpenDataBackupMenu();
      result.current.syncCtx.requestOpenDataBackupMenu();
    });
    expect(result.current.syncCtx.dataBackupMenuOpenRequestSeq).toBe(2);

    // cancelSignIn delegates to SyncCoordinator
    let signInPromise: Promise<boolean> | null = null;
    act(() => {
      signInPromise = result.current.syncCtx.signInSync();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.activity_phase).toBe("signing_in");
    });
    act(() => {
      result.current.syncCtx.cancelSignIn();
    });
    expect(result.current.syncCtx.getLatestSyncSnapshot().status).toBe("local_only");
    expect(result.current.syncCtx.getLatestSyncSnapshot().activity_phase).toBe("idle");
    signInDeferred.resolve(ok(USER_ALEX));
    await act(async () => {
      await signInPromise;
    });

    // Stall initial pull -> retryInitialSync recovers cleanly
    const origPull = syncAdapter.pullRemoteState.bind(syncAdapter);
    vi.spyOn(syncAdapter, "pullRemoteState")
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockImplementation((id) => origPull(id));

    act(() => {
      syncAdapter.setSignedInUser(USER_ALEX);
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.activity_phase).toBe("pulling_household");
      expect(result.current.syncCtx.sync.is_initial_pull_loading).toBe(true);
    });

    await act(async () => {
      const okRetry = await result.current.syncCtx.retryInitialSync();
      expect(okRetry).toBe(true);
      // getLatestSyncSnapshot reflects synced synchronously even before React flushes
      expect(result.current.syncCtx.getLatestSyncSnapshot().status).toBe("synced");
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("synced");
      expect(result.current.app.graph.tasks.tk_retry_1?.title).toBe("Retryable Cloud Task");
    });

    storage.close();
  });

  it("preserves postImportConflictContext across Decide Later and reopen, and clears it once conflict resolves", async () => {
    const storage = createCasaOpsMemoryStorage({
      clock: () => FIXED_NOW,
      localDateClock: () => FIXED_TODAY,
    });
    Object.defineProperty(storage, "persistence_mode", { value: "persistent", configurable: true });
    const baseGraph = makeGraphWithTask("tk_base", "Shared Baseline");
    const syncAdapter = new FakeSyncAdapter({
      configured: true,
      initialUser: USER_ALEX,
      households: [
        {
          household_id: "home",
          name: "North House",
          member_uids: [USER_ALEX.uid, "uid_sam_2"],
          document: makeRemoteDoc("home", baseGraph, 1),
        },
      ],
      clock: () => FIXED_NOW,
    });

    const { result } = renderHook(() => useAppAndSync(), {
      wrapper: createCombinedWrapper({
        storage,
        syncAdapter,
        coordinatorOptions: { debounceMs: 5000 },
      }),
    });

    await waitFor(() => expect(result.current.syncCtx.sync.status).toBe("synced"));

    // Simulate local import overwriting device while remote also moved ahead to rev 2
    const importedGraph = makeGraphWithTask("tk_imported", "Imported Plan Task");
    await storage.save(createSnapshotEnvelope(importedGraph, FIXED_NOW), { now: FIXED_NOW });
    const partnerGraph = makeGraphWithTask("tk_partner", "Partner Cloud Task");
    syncAdapter.setHousehold({
      household_id: "home",
      name: "North House",
      member_uids: [USER_ALEX.uid, "uid_sam_2"],
      document: makeRemoteDoc("home", partnerGraph, 2),
    });

    // Arm postImportConflictContext right before syncNow() (even while prior status is still "synced")
    await act(async () => {
      result.current.syncCtx.setPostImportConflictContext(true);
      await result.current.syncCtx.syncNow();
    });

    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("conflict");
      expect(result.current.syncCtx.postImportConflictContext).toBe(true);
    });

    // Decide Later MUST NOT clear postImportConflictContext while conflict remains
    act(() => {
      result.current.syncCtx.decideLaterSyncConflict();
    });
    expect(result.current.syncCtx.sync.conflict_dismissed).toBe(true);
    expect(result.current.syncCtx.postImportConflictContext).toBe(true);

    // Reopening conflict keeps postImportConflictContext intact
    await act(async () => {
      await result.current.syncCtx.reopenSyncConflict();
    });
    expect(result.current.syncCtx.postImportConflictContext).toBe(true);

    // Resolving conflict transitions to synced -> automatically clears postImportConflictContext
    await act(async () => {
      const okRes = await result.current.syncCtx.resolveSyncWithLocal();
      expect(okRes).toBe(true);
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("synced");
      expect(result.current.syncCtx.postImportConflictContext).toBe(false);
    });

    storage.close();
  });

  it("handles backgroundImportUploadPending single-fire notices for offline_pending, payload_too_large, error, conflict, and synced recovery", async () => {
    const storage = createCasaOpsMemoryStorage({
      clock: () => FIXED_NOW,
      localDateClock: () => FIXED_TODAY,
    });
    Object.defineProperty(storage, "persistence_mode", { value: "persistent", configurable: true });
    const baseGraph = makeGraphWithTask("tk_base", "Baseline");
    const syncAdapter = new FakeSyncAdapter({
      configured: true,
      initialUser: USER_ALEX,
      households: [
        {
          household_id: "home",
          name: "North House",
          member_uids: [USER_ALEX.uid, "uid_sam_2"],
          document: makeRemoteDoc("home", baseGraph, 1),
        },
      ],
      clock: () => FIXED_NOW,
    });

    const { result } = renderHook(() => useAppAndSync(), {
      wrapper: createCombinedWrapper({
        storage,
        syncAdapter,
        coordinatorOptions: { debounceMs: 5000 },
      }),
    });
    await waitFor(() => expect(result.current.syncCtx.sync.status).toBe("synced"));

    // 1. Backgrounded upload fails with TIMEOUT -> offline_pending -> retryable notice
    await storage.save(
      createSnapshotEnvelope(makeGraphWithTask("tk_imp_1", "Import 1"), FIXED_NOW),
      { now: FIXED_NOW },
    );
    const push1Deferred = createDeferred<Awaited<ReturnType<FakeSyncAdapter["pushRemoteState"]>>>();
    vi.spyOn(syncAdapter, "pushRemoteState").mockImplementationOnce(() => push1Deferred.promise);

    let uploadPromise1: Promise<boolean> | null = null;
    act(() => {
      uploadPromise1 = result.current.syncCtx.syncNow();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.activity_phase).toBe("uploading_household");
    });

    act(() => {
      result.current.syncCtx.markBackgroundImportUpload();
    });
    expect(result.current.syncCtx.backgroundImportUploadPending).toBe(true);
    expect(result.current.syncCtx.postImportConflictContext).toBe(true);

    push1Deferred.resolve(err({ code: "TIMEOUT", message: "Upload timed out." }));
    await act(async () => {
      await uploadPromise1;
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("offline_pending");
      expect(result.current.syncCtx.backgroundImportUploadPending).toBe(false);
      expect(result.current.syncCtx.backgroundImportUploadNotice).toEqual({
        kind: "retryable",
        errorMessage: "Upload timed out.",
      });
    });

    // Dismiss clears notice
    act(() => {
      result.current.syncCtx.dismissBackgroundImportUploadNotice();
    });
    expect(result.current.syncCtx.backgroundImportUploadNotice).toBeNull();

    // 2. Retry Upload from offline_pending -> fails with PAYLOAD_TOO_LARGE_FOR_SYNC -> payload_too_large notice
    vi.spyOn(syncAdapter, "pushRemoteState").mockResolvedValueOnce(
      err({
        code: "PAYLOAD_TOO_LARGE_FOR_SYNC",
        message: "Exceeds 900 KB Cloud Sync limit.",
      }),
    );
    await act(async () => {
      result.current.syncCtx.markBackgroundImportUpload();
      await result.current.syncCtx.syncNow();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("error");
      expect(result.current.syncCtx.backgroundImportUploadPending).toBe(false);
      expect(result.current.syncCtx.backgroundImportUploadNotice).toEqual({
        kind: "payload_too_large",
        errorMessage: "Exceeds 900 KB Cloud Sync limit.",
      });
    });

    // 3. Backgrounded upload fails with non-retryable PERMISSION_DENIED -> error notice
    vi.spyOn(syncAdapter, "pushRemoteState").mockResolvedValueOnce(
      err({
        code: "PERMISSION_DENIED",
        message: "Access denied.",
      }),
    );
    await act(async () => {
      result.current.syncCtx.markBackgroundImportUpload();
      await result.current.syncCtx.syncNow();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("error");
      expect(result.current.syncCtx.backgroundImportUploadNotice).toEqual({
        kind: "error",
        errorMessage: "Access denied.",
      });
    });

    // 4. Backgrounded upload hits conflict -> NO duplicate banner, preserves postImportConflictContext
    syncAdapter.setHousehold({
      household_id: "home",
      name: "North House",
      member_uids: [USER_ALEX.uid, "uid_sam_2"],
      document: makeRemoteDoc("home", makeGraphWithTask("tk_cloud_2", "Cloud v2"), 2),
    });
    await act(async () => {
      result.current.syncCtx.markBackgroundImportUpload();
      await result.current.syncCtx.syncNow();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("conflict");
      expect(result.current.syncCtx.backgroundImportUploadPending).toBe(false);
      expect(result.current.syncCtx.backgroundImportUploadNotice).toBeNull();
      expect(result.current.syncCtx.postImportConflictContext).toBe(true);
    });

    // Resolve conflict -> synced clears postImportConflictContext
    await act(async () => {
      await result.current.syncCtx.resolveSyncWithLocal();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("synced");
      expect(result.current.syncCtx.postImportConflictContext).toBe(false);
      expect(result.current.syncCtx.backgroundImportUploadNotice).toBeNull();
    });

    // 5. Backgrounded upload succeeding cleanly clears pending & notice
    await storage.save(
      createSnapshotEnvelope(makeGraphWithTask("tk_imp_2", "Import 2"), FIXED_NOW),
      { now: FIXED_NOW },
    );
    await act(async () => {
      result.current.syncCtx.markBackgroundImportUpload();
      await result.current.syncCtx.syncNow();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("synced");
      expect(result.current.syncCtx.backgroundImportUploadPending).toBe(false);
      expect(result.current.syncCtx.backgroundImportUploadNotice).toBeNull();
    });

    // 6. Existing retryable notice auto-clears when sync later recovers to synced, and disconnect clears postImportConflictContext
    await storage.save(
      createSnapshotEnvelope(makeGraphWithTask("tk_imp_3", "Import 3"), FIXED_NOW),
      { now: FIXED_NOW },
    );
    vi.spyOn(syncAdapter, "pushRemoteState").mockResolvedValueOnce(
      err({ code: "NETWORK_ERROR", message: "Temporary blip." }),
    );
    await act(async () => {
      result.current.syncCtx.markBackgroundImportUpload();
      await result.current.syncCtx.syncNow();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.backgroundImportUploadNotice?.kind).toBe("retryable");
    });

    // Automatic recovery via syncNow (without markBackgroundImportUpload) clears the stale notice
    await act(async () => {
      await result.current.syncCtx.syncNow();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("synced");
      expect(result.current.syncCtx.backgroundImportUploadNotice).toBeNull();
    });

    // Disconnect clears postImportConflictContext cleanly
    act(() => {
      result.current.syncCtx.setPostImportConflictContext(true);
    });
    await act(async () => {
      await result.current.syncCtx.disconnectSyncForLocalAction();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("local_only");
      expect(result.current.syncCtx.postImportConflictContext).toBe(false);
    });

    storage.close();
  });

  it("Finding 3: resists intermediate online/offline snapshots before syncNow and captures between-render settlement on Continue in Background", async () => {
    const storage = createCasaOpsMemoryStorage({
      clock: () => FIXED_NOW,
      localDateClock: () => FIXED_TODAY,
    });
    Object.defineProperty(storage, "persistence_mode", { value: "persistent", configurable: true });
    const baseGraph = makeGraphWithTask("tk_base", "Baseline");
    const syncAdapter = new FakeSyncAdapter({
      configured: true,
      initialUser: USER_ALEX,
      households: [
        {
          household_id: "home",
          name: "North House",
          member_uids: [USER_ALEX.uid, "uid_sam_2"],
          document: makeRemoteDoc("home", baseGraph, 1),
        },
      ],
      clock: () => FIXED_NOW,
    });

    const { result } = renderHook(() => useAppAndSync(), {
      wrapper: createCombinedWrapper({
        storage,
        syncAdapter,
        coordinatorOptions: { debounceMs: 5000, retryBackoffMs: [60_000] },
      }),
    });
    await waitFor(() => expect(result.current.syncCtx.sync.status).toBe("synced"));

    // Case A: Arm setPostImportConflictContext(true) -> intermediate offline/online event fires BEFORE syncNow()
    // Must NOT prematurely clear postImportConflictContext!
    await storage.save(
      createSnapshotEnvelope(makeGraphWithTask("tk_imp_race", "Imported Race"), FIXED_NOW),
      { now: FIXED_NOW },
    );
    syncAdapter.setHousehold({
      household_id: "home",
      name: "North House",
      member_uids: [USER_ALEX.uid, "uid_sam_2"],
      document: makeRemoteDoc("home", makeGraphWithTask("tk_cloud_race", "Cloud Race"), 2),
    });

    act(() => {
      result.current.syncCtx.setPostImportConflictContext(true);
    });
    act(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    expect(result.current.syncCtx.postImportConflictContext).toBe(true);

    await act(async () => {
      await result.current.syncCtx.syncNow();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("conflict");
      expect(result.current.syncCtx.postImportConflictContext).toBe(true);
    });

    // Resolve conflict so we return to synced
    await act(async () => {
      await result.current.syncCtx.resolveSyncWithLocal();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("synced");
      expect(result.current.syncCtx.postImportConflictContext).toBe(false);
    });

    // Case B: Already in offline_pending -> Retry Upload arms markBackgroundImportUpload()
    // -> intermediate offline event emits new snapshot with offline_pending BEFORE syncNow() starts
    // -> must NOT prematurely fire the stale notice; once syncNow() succeeds, notice stays null!
    await storage.save(
      createSnapshotEnvelope(makeGraphWithTask("tk_imp_retry", "Imported Retry"), FIXED_NOW),
      { now: FIXED_NOW },
    );
    vi.spyOn(syncAdapter, "pushRemoteState").mockResolvedValueOnce(
      err({ code: "NETWORK_ERROR", message: "Old error" }),
    );
    await act(async () => {
      await result.current.syncCtx.syncNow();
    });
    await waitFor(() => expect(result.current.syncCtx.sync.status).toBe("offline_pending"));

    act(() => {
      result.current.syncCtx.markBackgroundImportUpload();
    });
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(result.current.syncCtx.backgroundImportUploadPending).toBe(true);
    expect(result.current.syncCtx.backgroundImportUploadNotice).toBeNull();

    await act(async () => {
      await result.current.syncCtx.syncNow();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("synced");
      expect(result.current.syncCtx.backgroundImportUploadPending).toBe(false);
      expect(result.current.syncCtx.backgroundImportUploadNotice).toBeNull();
    });

    // Case C: Continue in Background clicked AFTER SyncCoordinator already settled to offline_pending
    // between React renders -> notice MUST still surface (never dropped!)
    await storage.save(
      createSnapshotEnvelope(makeGraphWithTask("tk_imp_between", "Between Renders"), FIXED_NOW),
      { now: FIXED_NOW },
    );
    const pushDeferred = createDeferred<Awaited<ReturnType<FakeSyncAdapter["pushRemoteState"]>>>();
    vi.spyOn(syncAdapter, "pushRemoteState").mockImplementationOnce(() => pushDeferred.promise);

    let betweenPromise: Promise<boolean> | null = null;
    act(() => {
      betweenPromise = result.current.syncCtx.syncNow();
    });
    await waitFor(() => {
      expect(result.current.syncCtx.sync.activity_phase).toBe("uploading_household");
    });

    // Resolve push to TIMEOUT so coordinator settles synchronously BEFORE React commits the new snapshot,
    // then immediately invoke markBackgroundImportUpload() in the same turn (simulating between-render click).
    await act(async () => {
      pushDeferred.resolve(err({ code: "TIMEOUT", message: "Settled between renders." }));
      await Promise.resolve();
      await Promise.resolve();
      // Coordinator already settled to offline_pending while React still had committed status === "syncing"
      expect(result.current.syncCtx.getLatestSyncSnapshot().status).toBe("offline_pending");
      result.current.syncCtx.markBackgroundImportUpload();
      await betweenPromise;
    });

    await waitFor(() => {
      expect(result.current.syncCtx.sync.status).toBe("offline_pending");
      expect(result.current.syncCtx.backgroundImportUploadPending).toBe(false);
      expect(result.current.syncCtx.backgroundImportUploadNotice).toEqual({
        kind: "retryable",
        errorMessage: "Settled between renders.",
      });
    });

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

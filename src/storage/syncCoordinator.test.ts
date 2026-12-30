import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalStringify } from "../domain/backupFreshness";
import { createEmptyGraph } from "../domain/graph";
import { err, ok } from "../domain/result";
import { normalizeCasaOpsSeedPayload } from "../domain/seedNormalization";
import { SCHEMA_VERSION, type SnapshotEnvelope } from "../domain/snapshot";
import type { SnapshotMigrationRegistry } from "../domain/snapshotMigration";
import { CASAOPS_SNAPSHOT_MIGRATIONS } from "../domain/snapshotMigration";
import type { CasaOpsGraph, IsoTimestamp, Task } from "../domain/types";
import { validateGraph } from "../domain/validate";
import { createCasaOpsMemoryStorage, summarizeCasaOpsGraph } from "./casaOpsStorage";
import { sha256HexSync } from "./checksum";
import { FakeSyncAdapter } from "./fakeSyncAdapter";
import type { InMemoryStorageBackingStore } from "./memoryStorageAdapter";
import { InMemoryStorageAdapter } from "./memoryStorageAdapter";
import type { RemoteHouseholdDocument, SyncUser } from "./syncAdapter";
import { SyncCoordinator, type SyncStorageMutationCause } from "./syncCoordinator";

const BASE_TIME: IsoTimestamp = "2026-06-01T10:00:00.000Z";
const MEMBER_A: SyncUser = {
  uid: "uid_member_a",
  display_name: "Alex",
  email: "alex@example.test",
};
const MEMBER_B: SyncUser = {
  uid: "uid_member_b",
  display_name: "Sam",
  email: "sam@example.test",
};

function makeTask(id: string, title: string, description = ""): Task {
  return {
    id,
    title,
    description,
    parent_id: null,
    execution_type: "diy",
    status: "todo",
    priority: "P1",
    ball_in_court: "me",
    follow_up_date: null,
    scheduled_date: null,
    recurrence: null,
    created_at: BASE_TIME,
    updated_at: BASE_TIME,
  };
}

function makeGraphWithTasks(tasks: readonly Task[]): CasaOpsGraph {
  const base = createEmptyGraph();
  const taskMap: Record<string, Task> = {};
  for (const task of tasks) {
    taskMap[task.id] = task;
  }
  return {
    ...base,
    tasks: taskMap,
  };
}

function makeEnvelope(
  graph: CasaOpsGraph,
  exportedAt: IsoTimestamp = BASE_TIME,
  schemaVersion: number = SCHEMA_VERSION,
): SnapshotEnvelope<CasaOpsGraph> {
  return {
    schema_version: schemaVersion,
    exported_at: exportedAt,
    payload: graph,
  };
}

function makeRemoteDoc(
  householdId: string,
  graph: CasaOpsGraph,
  options?: {
    readonly remote_revision?: number;
    readonly schema_version?: number;
    readonly exported_at?: IsoTimestamp;
    readonly updated_at?: IsoTimestamp;
    readonly updated_by_uid?: string;
    readonly updated_by_label?: string;
    readonly raw_payload?: unknown;
  },
): RemoteHouseholdDocument {
  const rawPayload = options?.raw_payload !== undefined ? options.raw_payload : graph;
  const canonical = canonicalStringify(rawPayload);
  return {
    household_id: householdId,
    exists: true,
    remote_revision: options?.remote_revision ?? 1,
    schema_version: options?.schema_version ?? SCHEMA_VERSION,
    exported_at: options?.exported_at ?? BASE_TIME,
    payload_checksum: sha256HexSync(canonical),
    raw_payload: rawPayload,
    updated_at: options?.updated_at ?? BASE_TIME,
    updated_by_uid: options?.updated_by_uid ?? MEMBER_A.uid,
    updated_by_label: options?.updated_by_label ?? "Alex",
  };
}

interface TwoTabBacking {
  readonly store: InMemoryStorageBackingStore;
  readonly bridgeListeners: Set<(event: import("./storageAdapter").StorageChangeEvent) => void>;
}

function createSharedBackingStore(): TwoTabBacking {
  return {
    store: {
      snapshots: new Map(),
      meta: new Map(),
    },
    bridgeListeners: new Set(),
  };
}

let nextTabId = 1;

function createTabMemoryStorage(
  backing: TwoTabBacking,
  clock: () => IsoTimestamp,
): import("./storageAdapter").StorageAdapter<
  CasaOpsGraph,
  ReturnType<typeof summarizeCasaOpsGraph>
> {
  const tabId = `tab_${nextTabId++}`;
  const adapter = new InMemoryStorageAdapter<
    CasaOpsGraph,
    ReturnType<typeof summarizeCasaOpsGraph>
  >(
    {
      schemaVersion: SCHEMA_VERSION,
      validatePayload: validateGraph,
      normalizePayload: normalizeCasaOpsSeedPayload,
      migrations: CASAOPS_SNAPSHOT_MIGRATIONS,
      summarizePayload: summarizeCasaOpsGraph,
      clock,
      localDateClock: () => clock().slice(0, 10),
    },
    backing.store,
  );

  const emitToSiblings = (event: import("./storageAdapter").StorageChangeEvent): void => {
    for (const listener of [...backing.bridgeListeners]) {
      listener(event);
    }
  };

  return {
    get persistence_mode() {
      return adapter.persistence_mode;
    },
    load: () => adapter.load(),
    save: async (snapshot, options) => {
      const res = await adapter.save(snapshot, options);
      if (res.ok) {
        emitToSiblings({
          type: "SNAPSHOT_UPDATED",
          source_tab_id: tabId,
          revision: res.value.revision,
          cause: "save",
        });
      }
      return res;
    },
    clear: async (options) => {
      const res = await adapter.clear(options);
      if (res.ok) {
        const meta = await adapter.getMetadata();
        emitToSiblings({
          type: "STORAGE_CLEARED",
          source_tab_id: tabId,
          revision: meta.ok ? meta.value.revision : 0,
        });
      }
      return res;
    },
    getMetadata: () => adapter.getMetadata(),
    dismissBackupNudge: (now) => adapter.dismissBackupNudge(now),
    exportJson: (options) => adapter.exportJson(options),
    markExported: (options) => adapter.markExported(options),
    exportRawStoredJson: (options) => adapter.exportRawStoredJson(options),
    previewImport: (rawJson) => adapter.previewImport(rawJson),
    commitImport: (rawJson, options) => adapter.commitImport(rawJson, options),
    importJson: (rawJson) => adapter.importJson(rawJson),
    getPreImportBackupSummary: () => adapter.getPreImportBackupSummary(),
    restorePreImportBackup: (options) => adapter.restorePreImportBackup(options),
    clearPreImportBackup: () => adapter.clearPreImportBackup(),
    getSyncWatermark: () => adapter.getSyncWatermark(),
    applyRemoteSnapshot: async (snapshot, watermark, options) => {
      const res = await adapter.applyRemoteSnapshot(snapshot, watermark, options);
      if (res.ok) {
        emitToSiblings({
          type: "SNAPSHOT_UPDATED",
          source_tab_id: tabId,
          revision: res.value.meta.revision,
          cause: "remote_sync",
        });
      }
      return res;
    },
    updateSyncWatermark: async (watermark, options) => {
      const res = await adapter.updateSyncWatermark(watermark, options);
      if (res.ok) {
        emitToSiblings({
          type: "METADATA_UPDATED",
          source_tab_id: tabId,
          revision: res.value.revision,
          cause: "sync_watermark_updated",
        });
      }
      return res;
    },
    savePreImportBackup: (snapshot, options) => adapter.savePreImportBackup(snapshot, options),
    subscribe: (listener) => {
      backing.bridgeListeners.add(listener);
      return () => {
        backing.bridgeListeners.delete(listener);
      };
    },
    close: () => adapter.close(),
  };
}

function yieldMacrotask(): Promise<void> {
  return new Promise<void>((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      channel.port2.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

async function flushAsync(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await yieldMacrotask();
  }
}

async function waitFor(predicate: () => boolean, maxAttempts = 200): Promise<void> {
  for (let i = 0; i < maxAttempts; i += 1) {
    if (predicate()) {
      return;
    }
    await yieldMacrotask();
  }
}

async function waitUntilSettled(coordinator: SyncCoordinator): Promise<void> {
  const isSettled = (): boolean => {
    const status = coordinator.getSnapshot().status;
    return status !== "connecting" && status !== "syncing";
  };
  if (!isSettled()) {
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        unsubscribe();
        resolve();
      };
      const unsubscribe = coordinator.subscribe(() => {
        if (isSettled()) {
          finish();
        }
      });
      if (isSettled()) {
        finish();
        return;
      }
      void (async () => {
        for (let i = 0; i < 2000 && !settled; i += 1) {
          if (isSettled()) {
            finish();
            return;
          }
          await yieldMacrotask();
        }
        finish();
      })();
    });
  }
  await yieldMacrotask();
}

describe("SyncCoordinator", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    vi.setSystemTime(new Date(BASE_TIME));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("AC-1: Zero-config unconfigured behavior", () => {
    it("stays unconfigured, performs zero auth/network subscriptions on start, and returns NOT_CONFIGURED on methods", async () => {
      const storage = createCasaOpsMemoryStorage();
      const adapter = new FakeSyncAdapter({ configured: false });
      const subscribeAuthSpy = vi.spyOn(adapter, "subscribeAuth");
      const storageSubSpy = vi.spyOn(storage, "subscribe");

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
      });

      expect(coordinator.getSnapshot().status).toBe("unconfigured");
      coordinator.start();

      expect(subscribeAuthSpy).not.toHaveBeenCalled();
      expect(storageSubSpy).not.toHaveBeenCalled();
      expect(coordinator.getSnapshot().status).toBe("unconfigured");

      expect((await coordinator.signIn()).ok).toBe(false);
      const signInRes = await coordinator.signIn();
      expect(signInRes.ok).toBe(false);
      if (!signInRes.ok) {
        expect(signInRes.error.code).toBe("NOT_CONFIGURED");
      }

      const signOutRes = await coordinator.signOut();
      expect(signOutRes.ok).toBe(false);
      if (!signOutRes.ok) {
        expect(signOutRes.error.code).toBe("NOT_CONFIGURED");
      }

      const disconnectRes = await coordinator.disconnectForLocalAction();
      expect(disconnectRes.ok).toBe(false);

      const selectRes = await coordinator.selectHousehold("hh_1");
      expect(selectRes.ok).toBe(false);

      const checkRes = await coordinator.checkAccessAgain();
      expect(checkRes.ok).toBe(false);

      const syncRes = await coordinator.syncNow();
      expect(syncRes.ok).toBe(false);
      if (!syncRes.ok) {
        expect(syncRes.error.code).toBe("NOT_CONFIGURED");
      }

      const reopenRes = await coordinator.reopenConflict();
      expect(reopenRes.ok).toBe(false);

      const cloudRes = await coordinator.resolveWithCloud();
      expect(cloudRes.ok).toBe(false);

      const localRes = await coordinator.resolveWithLocal();
      expect(localRes.ok).toBe(false);

      expect(coordinator.buildDualBackupExports()).toBeNull();
      coordinator.notifyLocalEdit();
      coordinator.decideLater();
      coordinator.dispose();
    });
  });

  describe("AC-9: Household discovery, demo isolation, initial pull loader & debounced auto-push", () => {
    it("discovers 0 households -> access_pending, then checkAccessAgain discovers 1 household and pulls", async () => {
      const now = BASE_TIME;
      const storage = createCasaOpsMemoryStorage({ clock: () => now });
      const cloudGraph = makeGraphWithTasks([makeTask("t_cloud", "Install ceiling fan")]);
      const adapter = new FakeSyncAdapter({
        clock: () => now,
        households: [],
      });

      const mutations: SyncStorageMutationCause[] = [];
      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => now,
        onStorageMutated: (c) => mutations.push(c),
      });
      coordinator.start();

      const signInRes = await coordinator.signIn();
      expect(signInRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("access_pending");
      expect(coordinator.getSnapshot().active_household).toBeNull();

      // Grant household access and check again
      const uid = coordinator.getSnapshot().user?.uid;
      expect(uid).toBeDefined();
      if (uid === undefined) {
        throw new Error("Expected signed-in user UID");
      }
      adapter.setHousehold({
        household_id: "hh_main",
        name: "Maple House",
        member_uids: [uid],
        document: makeRemoteDoc("hh_main", cloudGraph, { remote_revision: 1 }),
      });

      const checkRes = await coordinator.checkAccessAgain();
      expect(checkRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().active_household?.household_id).toBe("hh_main");
      expect(mutations).toContain("remote_sync");

      const loaded = await storage.load();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) {
        expect(loaded.value.snapshot?.payload.tasks.t_cloud?.title).toBe("Install ceiling fan");
      }

      coordinator.dispose();
    });

    it("prompts household_select when 2+ households exist and auto-selects when stored watermark matches", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          { household_id: "hh_1", name: "Primary Home", member_uids: [MEMBER_A.uid] },
          { household_id: "hh_2", name: "Cabin", member_uids: [MEMBER_A.uid] },
        ],
      });

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();
      await waitUntilSettled(coordinator);

      expect(coordinator.getSnapshot().status).toBe("household_select");
      expect(coordinator.getSnapshot().available_households).toHaveLength(2);

      const selectRes = await coordinator.selectHousehold("hh_2");
      expect(selectRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().active_household?.household_id).toBe("hh_2");
      coordinator.dispose();

      // New coordinator instance with existing watermark auto-selects hh_2
      const coordinator2 = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator2.start();
      await waitUntilSettled(coordinator2);

      expect(coordinator2.getSnapshot().status).toBe("synced");
      expect(coordinator2.getSnapshot().active_household?.household_id).toBe("hh_2");
      coordinator2.dispose();
    });

    it("clears unmodified Sample Household demo before recording rev 0 when linking to empty cloud", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const demoGraph = makeGraphWithTasks([makeTask("t_demo", "Sample demo task")]);
      await storage.save(makeEnvelope(demoGraph));

      let isDemo = true;
      const mutations: SyncStorageMutationCause[] = [];
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [{ household_id: "hh_empty", name: "New Home", member_uids: [MEMBER_A.uid] }],
      });

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        getIsUnmodifiedDemo: () => isDemo,
        onStorageMutated: (cause) => {
          mutations.push(cause);
          if (cause === "demo_cleared") {
            isDemo = false;
          }
        },
      });
      coordinator.start();
      await waitUntilSettled(coordinator);

      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(mutations).toContain("demo_cleared");
      expect(mutations).toContain("sync_watermark_updated");

      // Local storage was cleared and Cloud remains empty (demo never leaked!)
      const loaded = await storage.load();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) {
        expect(loaded.value.snapshot).toBeNull();
      }
      expect(adapter.getRemoteDocument("hh_empty")).toBeNull();

      const wm = await storage.getSyncWatermark();
      expect(wm.ok).toBe(true);
      if (wm.ok) {
        expect(wm.value?.base_sync_revision).toBe(0);
      }

      coordinator.dispose();
    });

    it("sets is_initial_pull_loading during first empty-device pull and clears it in finally", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const cloudGraph = makeGraphWithTasks([makeTask("t_1", "Paint porch")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Oak House",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", cloudGraph, { remote_revision: 1 }),
          },
        ],
      });
      adapter.setNetworkDelayMs(500);

      const loadingObserved: boolean[] = [];
      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.subscribe((snap) => {
        loadingObserved.push(snap.is_initial_pull_loading);
      });
      coordinator.start();

      // Advance past listAuthorizedHouseholds delay (500ms), into pullRemoteState
      await flushAsync();
      await vi.advanceTimersByTimeAsync(500);
      await waitFor(() => coordinator.getSnapshot().is_initial_pull_loading === true);
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(true);

      // Complete pullRemoteState delay
      await vi.advanceTimersByTimeAsync(500);
      await waitUntilSettled(coordinator);
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(false);
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(loadingObserved).toContain(true);
      coordinator.dispose();
    });

    it("coalesces rapid local edits via debounced auto-push and pulls immediately on remote updates", async () => {
      const storagePc = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const storagePhone = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [{ household_id: "hh_1", name: "Maple House", member_uids: [MEMBER_A.uid] }],
      });
      const pushSpy = vi.spyOn(adapter, "pushRemoteState");

      const pc = new SyncCoordinator({
        storage: storagePc,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        debounceMs: 1000,
      });
      const phone = new SyncCoordinator({
        storage: storagePhone,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        debounceMs: 1000,
      });

      pc.start();
      phone.start();
      await waitUntilSettled(pc);
      await waitUntilSettled(phone);

      expect(pc.getSnapshot().status).toBe("synced");
      expect(phone.getSnapshot().status).toBe("synced");

      // Rapid edits on PC coalesce into 1 push
      await storagePc.save(makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Edit 1")])));
      pc.notifyLocalEdit();
      await vi.advanceTimersByTimeAsync(400);

      await storagePc.save(makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Edit 2")])));
      pc.notifyLocalEdit();
      await vi.advanceTimersByTimeAsync(999);
      expect(pushSpy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await waitFor(() => pc.getSnapshot().watermark?.base_sync_revision === 1);
      await waitFor(() => phone.getSnapshot().watermark?.base_sync_revision === 1);

      expect(pushSpy).toHaveBeenCalledTimes(1);
      expect(pc.getSnapshot().watermark?.base_sync_revision).toBe(1);

      // Phone received real-time REMOTE_UPDATED and pulled immediately
      const phoneLoaded = await storagePhone.load();
      expect(phoneLoaded.ok).toBe(true);
      if (phoneLoaded.ok) {
        expect(phoneLoaded.value.snapshot?.payload.tasks.t_1?.title).toBe("Edit 2");
      }
      expect(phone.getSnapshot().watermark?.base_sync_revision).toBe(1);

      pc.dispose();
      phone.dispose();
    });
  });

  describe("AC-4 & AC-5: Multi-device conflict review, fresh deferred resolution, symmetric undo & dual backups", () => {
    it("detects concurrent offline PC + Phone edits with accurate diff summary and supports symmetric undo on resolveWithCloud", async () => {
      const storagePc = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const storagePhone = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const initialGraph = makeGraphWithTasks([makeTask("t_shared", "Check gutters")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Cedar Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", initialGraph, {
              remote_revision: 1,
              updated_by_label: "Alex",
            }),
          },
        ],
      });

      const pc = new SyncCoordinator({
        storage: storagePc,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      const phone = new SyncCoordinator({
        storage: storagePhone,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      pc.start();
      phone.start();
      await waitUntilSettled(pc);
      await waitUntilSettled(phone);

      // Phone edits offline
      const phoneGraph = makeGraphWithTasks([
        makeTask("t_shared", "Check gutters"),
        makeTask("t_phone", "Order roof tiles"),
      ]);
      await storagePhone.save(makeEnvelope(phoneGraph));

      // Meanwhile PC edits and pushes rev 2
      const pcGraph = makeGraphWithTasks([
        makeTask("t_shared", "Check gutters & downspouts"),
        makeTask("t_pc", "Call plumber"),
      ]);
      await storagePc.save(makeEnvelope(pcGraph));
      await pc.syncNow();
      await waitFor(() => phone.getSnapshot().status === "conflict");

      expect(pc.getSnapshot().watermark?.base_sync_revision).toBe(2);

      const snap = phone.getSnapshot();
      expect(snap.status).toBe("conflict");
      expect(snap.conflict?.kind).toBe("concurrent_conflict");
      expect(snap.conflict?.diff?.only_in_local.items.map((i) => i.label)).toContain(
        "Order roof tiles",
      );
      expect(snap.conflict?.diff?.only_in_remote.items.map((i) => i.label)).toContain(
        "Call plumber",
      );
      expect(snap.conflict?.diff?.modified_in_both.items.map((i) => i.label)).toContain(
        "Check gutters",
      );

      // buildDualBackupExports returns both files without mutating either store
      const exports = phone.buildDualBackupExports();
      expect(exports).not.toBeNull();
      expect(exports?.local.filename).toBe("casaops-sync-local-2026-06-01.json");
      expect(exports?.cloud?.filename).toBe("casaops-sync-cloud-2026-06-01.json");
      if (exports === null || exports.cloud === null) {
        throw new Error("Expected both local and cloud backup exports");
      }
      expect(JSON.parse(exports.local.json).payload.tasks.t_phone.title).toBe("Order roof tiles");
      expect(JSON.parse(exports.cloud.json).payload.tasks.t_pc.title).toBe("Call plumber");

      // resolveWithCloud saves displaced local data in pre_import_backup
      const resolveRes = await phone.resolveWithCloud();
      expect(resolveRes.ok).toBe(true);
      expect(phone.getSnapshot().status).toBe("synced");
      expect(phone.getSnapshot().conflict).toBeNull();

      const phoneLoaded = await storagePhone.load();
      expect(phoneLoaded.ok).toBe(true);
      if (phoneLoaded.ok) {
        expect(phoneLoaded.value.snapshot?.payload.tasks.t_pc?.title).toBe("Call plumber");
      }
      const backupSummary = await storagePhone.getPreImportBackupSummary();
      expect(backupSummary.ok).toBe(true);
      if (backupSummary.ok) {
        expect(backupSummary.value).not.toBeNull();
      }

      pc.dispose();
      phone.dispose();
    });

    it("supports decideLater pause, fresh refresh on reopenConflict/resolveWithLocal, symmetric undo backup, and 3rd-edit REMOTE_CONFLICT re-entry", async () => {
      const storagePc = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const storagePhone = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const initialGraph = makeGraphWithTasks([makeTask("t_base", "Base task")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Cedar Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", initialGraph, { remote_revision: 1 }),
          },
        ],
      });

      const phoneMutations: SyncStorageMutationCause[] = [];
      const pc = new SyncCoordinator({
        storage: storagePc,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      const phone = new SyncCoordinator({
        storage: storagePhone,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        onStorageMutated: (c) => phoneMutations.push(c),
      });
      pc.start();
      phone.start();
      await waitUntilSettled(pc);
      await waitUntilSettled(phone);

      // Create conflict: Phone edits offline, PC pushes rev 2
      await storagePhone.save(
        makeEnvelope(
          makeGraphWithTasks([makeTask("t_base", "Base task"), makeTask("t_phone_1", "Phone v1")]),
        ),
      );
      await storagePc.save(
        makeEnvelope(
          makeGraphWithTasks([makeTask("t_base", "Base task"), makeTask("t_pc_2", "PC rev 2")]),
        ),
      );
      await pc.syncNow();
      await waitFor(() => phone.getSnapshot().status === "conflict");

      expect(phone.getSnapshot().status).toBe("conflict");

      // Phone taps Decide Later -> background sync stays paused even on new local edits
      phone.decideLater();
      expect(phone.getSnapshot().conflict_dismissed).toBe(true);
      expect(phone.getSnapshot().status).toBe("conflict");

      await storagePhone.save(
        makeEnvelope(
          makeGraphWithTasks([
            makeTask("t_base", "Base task"),
            makeTask("t_phone_1", "Phone v1"),
            makeTask("t_phone_2", "Phone v2 while deferred"),
          ]),
        ),
      );
      phone.notifyLocalEdit();
      await vi.advanceTimersByTimeAsync(2000);
      // Must still not have pushed to Cloud!
      expect(adapter.getRemoteDocument("hh_1")?.remote_revision).toBe(2);

      // PC pushes rev 3 while Phone is deferred
      await storagePc.save(
        makeEnvelope(
          makeGraphWithTasks([makeTask("t_base", "Base task"), makeTask("t_pc_3", "PC rev 3")]),
        ),
      );
      await pc.syncNow();
      await waitUntilSettled(pc);
      expect(adapter.getRemoteDocument("hh_1")?.remote_revision).toBe(3);

      // Phone calls reopenConflict -> refreshes BOTH latest local (Phone v2) AND latest remote (PC rev 3)
      const reopenRes = await phone.reopenConflict();
      expect(reopenRes.ok).toBe(true);
      expect(phone.getSnapshot().conflict_dismissed).toBe(false);
      expect(phone.getSnapshot().conflict?.remote?.revision).toBe(3);
      expect(phone.getSnapshot().conflict?.diff?.only_in_local.items.map((i) => i.label)).toContain(
        "Phone v2 while deferred",
      );
      expect(
        phone.getSnapshot().conflict?.diff?.only_in_remote.items.map((i) => i.label),
      ).toContain("PC rev 3");

      // Simulate a 3rd concurrent edit arriving right during resolveWithLocal's pushRemoteState
      const origPush = adapter.pushRemoteState.bind(adapter);
      let injectThirdEditOnce = true;
      vi.spyOn(adapter, "pushRemoteState").mockImplementation(async (input) => {
        if (injectThirdEditOnce) {
          injectThirdEditOnce = false;
          // Sneak rev 4 onto cloud right before Phone's push executes
          adapter.setRemoteDocument(
            "hh_1",
            makeRemoteDoc(
              "hh_1",
              makeGraphWithTasks([
                makeTask("t_base", "Base task"),
                makeTask("t_pc_4", "PC rev 4 race"),
              ]),
              { remote_revision: 4 },
            ),
          );
        }
        return origPush(input);
      });

      const conflictPushRes = await phone.resolveWithLocal();
      expect(conflictPushRes.ok).toBe(false);
      if (!conflictPushRes.ok) {
        expect(conflictPushRes.error.code).toBe("REMOTE_CONFLICT");
      }
      // Conflict modal refreshed with rev 4 instead of blind-overwriting!
      expect(phone.getSnapshot().status).toBe("conflict");
      expect(phone.getSnapshot().conflict?.remote?.revision).toBe(4);
      expect(
        phone.getSnapshot().conflict?.diff?.only_in_remote.items.map((i) => i.label),
      ).toContain("PC rev 4 race");

      // Now Phone calls resolveWithLocal again -> succeeds, saves displaced cloud rev 4 into pre_import_backup, pushes rev 5
      const finalResolve = await phone.resolveWithLocal();
      expect(finalResolve.ok).toBe(true);
      expect(phone.getSnapshot().status).toBe("synced");
      expect(phone.getSnapshot().watermark?.base_sync_revision).toBe(5);
      expect(phoneMutations).toContain("pre_import_backup_saved");

      const backupSummary = await storagePhone.getPreImportBackupSummary();
      expect(backupSummary.ok).toBe(true);
      if (backupSummary.ok) {
        expect(backupSummary.value).not.toBeNull();
      }
      // Restoring pre-import backup recovers displaced PC rev 4!
      const restored = await storagePhone.restorePreImportBackup();
      expect(restored.ok).toBe(true);
      if (restored.ok) {
        expect(restored.value.snapshot.payload.tasks.t_pc_4?.title).toBe("PC rev 4 race");
      }

      pc.dispose();
      phone.dispose();
    });

    it("closes conflict cleanly during reopenConflict when both sides now match", async () => {
      const storagePhone = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const initialGraph = makeGraphWithTasks([makeTask("t_1", "Initial")]);
      const matchingGraph = makeGraphWithTasks([makeTask("t_1", "Same edit on both")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Cedar Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", initialGraph, { remote_revision: 1 }),
          },
        ],
      });

      const phone = new SyncCoordinator({
        storage: storagePhone,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      phone.start();
      await waitUntilSettled(phone);

      // Diverge to enter conflict
      await storagePhone.save(makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Phone edit")])));
      adapter.setRemoteDocument(
        "hh_1",
        makeRemoteDoc("hh_1", matchingGraph, { remote_revision: 2 }),
      );
      await waitFor(() => phone.getSnapshot().status === "conflict");
      expect(phone.getSnapshot().status).toBe("conflict");

      phone.decideLater();
      // Now local matches remote
      await storagePhone.save(makeEnvelope(matchingGraph));

      const reopenRes = await phone.reopenConflict();
      expect(reopenRes.ok).toBe(true);
      expect(phone.getSnapshot().status).toBe("synced");
      expect(phone.getSnapshot().conflict).toBeNull();
      expect(phone.getSnapshot().watermark?.base_sync_revision).toBe(2);

      phone.dispose();
    });
  });

  describe("AC-3: Cross-tab exclusive lock & sibling conflict modal closure", () => {
    it("skips redundant network push when another tab holds the cross-tab lock", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [{ household_id: "hh_1", name: "Maple", member_uids: [MEMBER_A.uid] }],
      });
      const pullSpy = vi.spyOn(adapter, "pullRemoteState");

      let lockHeld = false;
      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        lockProvider: async (_name, fn) => {
          if (lockHeld) {
            return { acquired: false };
          }
          lockHeld = true;
          try {
            return { acquired: true, result: await fn() };
          } finally {
            lockHeld = false;
          }
        },
      });
      coordinator.start();
      await waitUntilSettled(coordinator);
      const pullsAfterStart = pullSpy.mock.calls.length;

      // Another tab holds the lock
      lockHeld = true;
      await storage.save(makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Edit")])));
      const res = await coordinator.syncNow();
      expect(res.ok).toBe(true);
      expect(pullSpy.mock.calls.length).toBe(pullsAfterStart);

      coordinator.dispose();
    });

    it("automatically closes Tab 2 stale conflict modal when Tab 1 resolves via shared storage events", async () => {
      const backingStore = createSharedBackingStore();
      const tab1Storage = createTabMemoryStorage(backingStore, () => BASE_TIME);
      const tab2Storage = createTabMemoryStorage(backingStore, () => BASE_TIME);
      const initialGraph = makeGraphWithTasks([makeTask("t_1", "Base")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Shared Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", initialGraph, { remote_revision: 1 }),
          },
        ],
      });

      const tab1 = new SyncCoordinator({
        storage: tab1Storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      const tab2 = new SyncCoordinator({
        storage: tab2Storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      tab1.start();
      tab2.start();
      await waitUntilSettled(tab1);
      await waitUntilSettled(tab2);

      // Create conflict visible on both tabs
      await tab1Storage.save(makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Local edit")])));
      adapter.setRemoteDocument(
        "hh_1",
        makeRemoteDoc("hh_1", makeGraphWithTasks([makeTask("t_1", "Remote edit")]), {
          remote_revision: 2,
        }),
      );
      await waitFor(
        () => tab1.getSnapshot().status === "conflict" && tab2.getSnapshot().status === "conflict",
      );

      expect(tab1.getSnapshot().status).toBe("conflict");
      expect(tab2.getSnapshot().status).toBe("conflict");

      // Tab 1 resolves with Cloud -> emits SNAPSHOT_UPDATED to Tab 2
      const resolveRes = await tab1.resolveWithCloud();
      expect(resolveRes.ok).toBe(true);
      await waitFor(() => tab2.getSnapshot().conflict === null);

      expect(tab1.getSnapshot().status).toBe("synced");
      expect(tab1.getSnapshot().conflict).toBeNull();
      expect(tab2.getSnapshot().conflict).toBeNull();
      expect(tab2.getSnapshot().conflict_dismissed).toBe(false);
      expect(tab2.getSnapshot().status).toBe("synced");

      tab1.dispose();
      tab2.dispose();
    });
  });

  describe("AC-6: Remote schema migration, graph validation & downgrade defense", () => {
    it("migrates older remote schema_version before validateGraph and rejects invalid/cyclic remote snapshots without mutating local storage", async () => {
      const storage = createCasaOpsMemoryStorage({ schemaVersion: 2, clock: () => BASE_TIME });
      const localGraph = makeGraphWithTasks([makeTask("t_local", "Safe local")]);
      await storage.save(makeEnvelope(localGraph, BASE_TIME, 2));

      const migrations: SnapshotMigrationRegistry = [
        {
          from_version: 1,
          to_version: 2,
          migrate: (payload) => {
            const p = payload as Record<string, unknown>;
            return ok({
              ...createEmptyGraph(),
              tasks: {
                t_migrated: makeTask("t_migrated", String(p.legacy_title ?? "Migrated task")),
              },
            });
          },
        },
      ];

      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Legacy Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", createEmptyGraph(), {
              remote_revision: 1,
              schema_version: 1,
              raw_payload: { legacy_title: "Upgraded from v1" },
            }),
          },
        ],
      });

      // Clear local so empty device pulls v1 remote directly and migrates to v2
      await storage.clear();
      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        schemaVersion: 2,
        migrations,
      });
      coordinator.start();
      await waitUntilSettled(coordinator);

      expect(coordinator.getSnapshot().status).toBe("synced");
      const loaded = await storage.load();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) {
        expect(loaded.value.snapshot?.schema_version).toBe(2);
        expect(loaded.value.snapshot?.payload.tasks.t_migrated?.title).toBe("Upgraded from v1");
      }

      // Now inject a cyclic remote graph at rev 2 -> must reject with INVALID_REMOTE_SNAPSHOT & preserve local
      const cyclicGraph: CasaOpsGraph = {
        ...makeGraphWithTasks([makeTask("t_a", "Task A"), makeTask("t_b", "Task B")]),
        edges: {
          ...createEmptyGraph().edges,
          depends_on: [
            { from_id: "t_a", to_id: "t_b" },
            { from_id: "t_b", to_id: "t_a" },
          ],
        },
      };
      adapter.setRemoteDocument(
        "hh_1",
        makeRemoteDoc("hh_1", cyclicGraph, { remote_revision: 2, schema_version: 2 }),
      );
      await waitFor(() => coordinator.getSnapshot().status === "error");

      expect(coordinator.getSnapshot().status).toBe("error");
      expect(coordinator.getSnapshot().last_error?.code).toBe("INVALID_REMOTE_SNAPSHOT");

      const stillSafe = await storage.load();
      expect(stillSafe.ok).toBe(true);
      if (stillSafe.ok) {
        expect(stillSafe.value.snapshot?.payload.tasks.t_migrated?.title).toBe("Upgraded from v1");
      }

      coordinator.dispose();
    });

    it("rejects newer remote schema_version with UNSUPPORTED_REMOTE_SCHEMA and blocks resolveWithLocal downgrade with SCHEMA_DOWNGRADE_BLOCKED", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const localGraph = makeGraphWithTasks([makeTask("t_local", "Local v1")]);
      await storage.save(makeEnvelope(localGraph));

      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Future Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc(
              "hh_1",
              makeGraphWithTasks([makeTask("t_future", "Future v99")]),
              {
                remote_revision: 2,
                schema_version: SCHEMA_VERSION + 1,
              },
            ),
          },
        ],
      });

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();
      await waitUntilSettled(coordinator);

      expect(coordinator.getSnapshot().status).toBe("error");
      expect(coordinator.getSnapshot().last_error?.code).toBe("UNSUPPORTED_REMOTE_SCHEMA");

      // Local storage remains untouched
      const loaded = await storage.load();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) {
        expect(loaded.value.snapshot?.payload.tasks.t_local?.title).toBe("Local v1");
      }

      // Attempting resolveWithLocal must block downgrade!
      const downgradeRes = await coordinator.resolveWithLocal();
      expect(downgradeRes.ok).toBe(false);
      if (!downgradeRes.ok) {
        expect(downgradeRes.error.code).toBe("SCHEMA_DOWNGRADE_BLOCKED");
      }
      expect(adapter.getRemoteDocument("hh_1")?.schema_version).toBe(SCHEMA_VERSION + 1);

      coordinator.dispose();
    });
  });

  describe("AC-7: 15s lie-fi timeout, bounded retry backoff & queued sync completion counter", () => {
    it("times out after 15_000 ms to offline_pending, follows 5s->15s->30s->60s backoff, and increments queued_sync_completed_seq on recovery push", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [{ household_id: "hh_1", name: "Basement Home", member_uids: [MEMBER_A.uid] }],
      });

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        requestTimeoutMs: 15_000,
        retryBackoffMs: [5_000, 15_000, 30_000, 60_000],
      });
      coordinator.start();
      await waitUntilSettled(coordinator);
      expect(coordinator.getSnapshot().status).toBe("synced");

      // Edit locally, then simulate lie-fi blackhole (600s delay > 15s timeout)
      await storage.save(makeEnvelope(makeGraphWithTasks([makeTask("t_offline", "Queued edit")])));
      adapter.setNetworkDelayMs(600_000);
      const pullSpy = vi.spyOn(adapter, "pullRemoteState");

      const syncPromise = coordinator.syncNow();
      await waitFor(() => pullSpy.mock.calls.length === 1);
      await vi.advanceTimersByTimeAsync(15_000);
      const res1 = await syncPromise;

      expect(res1.ok).toBe(false);
      if (!res1.ok) {
        expect(res1.error.code).toBe("TIMEOUT");
      }
      expect(coordinator.getSnapshot().status).toBe("offline_pending");

      // Verify bounded backoff schedule: 5s -> 15s -> 30s -> 60s -> 60s
      // Switch to instant NETWORK_ERROR so backoff timing is exact
      adapter.setNetworkDelayMs(0);
      adapter.setNextError("pull", { code: "NETWORK_ERROR", message: "Still offline" });
      const callsBeforeBackoff = pullSpy.mock.calls.length;

      await vi.advanceTimersByTimeAsync(4_999);
      expect(pullSpy.mock.calls.length).toBe(callsBeforeBackoff);
      await vi.advanceTimersByTimeAsync(1); // 5_000ms retry #1
      await waitFor(() => pullSpy.mock.calls.length === callsBeforeBackoff + 1);
      await waitUntilSettled(coordinator);
      expect(pullSpy.mock.calls.length).toBe(callsBeforeBackoff + 1);

      adapter.setNextError("pull", { code: "NETWORK_ERROR", message: "Still offline" });
      await vi.advanceTimersByTimeAsync(14_999);
      expect(pullSpy.mock.calls.length).toBe(callsBeforeBackoff + 1);
      await vi.advanceTimersByTimeAsync(1); // 15_000ms retry #2
      await waitFor(() => pullSpy.mock.calls.length === callsBeforeBackoff + 2);
      await waitUntilSettled(coordinator);
      expect(pullSpy.mock.calls.length).toBe(callsBeforeBackoff + 2);

      adapter.setNextError("pull", { code: "NETWORK_ERROR", message: "Still offline" });
      await vi.advanceTimersByTimeAsync(30_000); // retry #3
      await waitFor(() => pullSpy.mock.calls.length === callsBeforeBackoff + 3);
      await waitUntilSettled(coordinator);
      expect(pullSpy.mock.calls.length).toBe(callsBeforeBackoff + 3);

      adapter.setNextError("pull", { code: "NETWORK_ERROR", message: "Still offline" });
      await vi.advanceTimersByTimeAsync(60_000); // retry #4
      await waitFor(() => pullSpy.mock.calls.length === callsBeforeBackoff + 4);
      await waitUntilSettled(coordinator);
      expect(pullSpy.mock.calls.length).toBe(callsBeforeBackoff + 4);

      // Capped at 60_000ms for retry #5, then recovers on manual syncNow()
      expect(coordinator.getSnapshot().queued_sync_completed_seq).toBe(0);
      const manualRes = await coordinator.syncNow();
      expect(manualRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().queued_sync_completed_seq).toBe(1);
      expect(adapter.getRemoteDocument("hh_1")?.remote_revision).toBe(1);

      coordinator.dispose();
    });

    it("resets backoff and retries immediately on window online and document visibilitychange events", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [{ household_id: "hh_1", name: "Online Test", member_uids: [MEMBER_A.uid] }],
      });

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();
      await waitUntilSettled(coordinator);

      await storage.save(makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Offline edit")])));
      adapter.setNextError("push", { code: "OFFLINE", message: "Offline" });
      await coordinator.syncNow();
      expect(coordinator.getSnapshot().status).toBe("offline_pending");

      // Dispatch browser offline + online events -> retries immediately and pushes
      window.dispatchEvent(new Event("offline"));
      expect(coordinator.getSnapshot().is_online).toBe(false);
      window.dispatchEvent(new Event("online"));
      expect(coordinator.getSnapshot().is_online).toBe(true);
      await waitFor(() => coordinator.getSnapshot().status === "synced");
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().queued_sync_completed_seq).toBe(1);

      // Also verify document visibilitychange ("visible") triggers retry from offline_pending
      await storage.save(
        makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Edit 2 while offline")])),
      );
      adapter.setNextError("push", { code: "NETWORK_ERROR", message: "Flaky" });
      await coordinator.syncNow();
      expect(coordinator.getSnapshot().status).toBe("offline_pending");

      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
      await waitFor(() => coordinator.getSnapshot().status === "synced");
      expect(coordinator.getSnapshot().queued_sync_completed_seq).toBe(2);

      coordinator.dispose();
    });
  });

  describe("AC-8: Cloud size warning, ceiling & oversized recovery pull", () => {
    it("allows warning-sized pushes, blocks too_large pushes, and still allows oversized recovery pull of a trimmed cloud snapshot", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const smallGraph = makeGraphWithTasks([makeTask("t_1", "Small base")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Size Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", smallGraph, { remote_revision: 1 }),
          },
        ],
      });

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        cloudSizeThresholds: { warnBytes: 800, maxBytes: 1500 },
      });
      coordinator.start();
      await waitUntilSettled(coordinator);
      expect(coordinator.getSnapshot().payload_size_status).toBe("ok");

      // Warning tier (between 800 and 1500 bytes) pushes normally
      const warnGraph = makeGraphWithTasks([makeTask("t_1", "Warn", "x".repeat(600))]);
      await storage.save(makeEnvelope(warnGraph));
      const warnRes = await coordinator.syncNow();
      expect(warnRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().payload_size_status).toBe("warning");
      expect(adapter.getRemoteDocument("hh_1")?.remote_revision).toBe(2);

      // Too large (> 1500 bytes) blocks push with PAYLOAD_TOO_LARGE_FOR_SYNC
      const oversizedGraph = makeGraphWithTasks([makeTask("t_1", "Oversized", "y".repeat(2000))]);
      await storage.save(makeEnvelope(oversizedGraph));
      const tooLargeRes = await coordinator.syncNow();
      expect(tooLargeRes.ok).toBe(false);
      if (!tooLargeRes.ok) {
        expect(tooLargeRes.error.code).toBe("PAYLOAD_TOO_LARGE_FOR_SYNC");
      }
      expect(coordinator.getSnapshot().status).toBe("error");
      expect(coordinator.getSnapshot().payload_size_status).toBe("too_large");

      // Recovery Pull: another device trims the cloud snapshot and pushes rev 3
      const trimmedGraph = makeGraphWithTasks([makeTask("t_1", "Trimmed on another device")]);
      adapter.setRemoteDocument(
        "hh_1",
        makeRemoteDoc("hh_1", trimmedGraph, { remote_revision: 3 }),
      );
      await waitFor(() => coordinator.getSnapshot().status === "conflict");

      // Oversized device enters conflict with local_exceeds_cloud_limit: true
      expect(coordinator.getSnapshot().status).toBe("conflict");
      expect(coordinator.getSnapshot().conflict?.local_exceeds_cloud_limit).toBe(true);

      // resolveWithLocal is blocked by size limit
      const blockedLocal = await coordinator.resolveWithLocal();
      expect(blockedLocal.ok).toBe(false);
      if (!blockedLocal.ok) {
        expect(blockedLocal.error.code).toBe("PAYLOAD_TOO_LARGE_FOR_SYNC");
      }

      // resolveWithCloud recovers cleanly!
      const recoverCloud = await coordinator.resolveWithCloud();
      expect(recoverCloud.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().payload_size_status).toBe("ok");

      const loaded = await storage.load();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) {
        expect(loaded.value.snapshot?.payload.tasks.t_1?.title).toBe("Trimmed on another device");
      }

      coordinator.dispose();
    });
  });

  describe("AC-10: Guardrails — signOut, disconnectForLocalAction & isPushPaused", () => {
    it("disconnectForLocalAction signs out and clears watermark without wiping local data", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const graph = makeGraphWithTasks([makeTask("t_1", "Important task")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", graph, { remote_revision: 1 }),
          },
        ],
      });

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();
      await waitUntilSettled(coordinator);
      expect(coordinator.getSnapshot().status).toBe("synced");

      const discRes = await coordinator.disconnectForLocalAction();
      expect(discRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("local_only");
      expect(coordinator.getSnapshot().user).toBeNull();
      expect(coordinator.getSnapshot().watermark).toBeNull();

      const loaded = await storage.load();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) {
        expect(loaded.value.snapshot?.payload.tasks.t_1?.title).toBe("Important task");
      }
      const wm = await storage.getSyncWatermark();
      expect(wm.ok).toBe(true);
      if (wm.ok) {
        expect(wm.value).toBeNull();
      }
      // Cloud stays intact
      expect(adapter.getRemoteDocument("hh_1")?.remote_revision).toBe(1);

      coordinator.dispose();
    });

    it("signOut({ eraseLocal: true }) wipes local data without pushing empty wipe to Cloud", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const graph = makeGraphWithTasks([makeTask("t_1", "Keep in cloud")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", graph, { remote_revision: 1 }),
          },
        ],
      });
      const pushSpy = vi.spyOn(adapter, "pushRemoteState");

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();
      await waitUntilSettled(coordinator);

      const signOutRes = await coordinator.signOut({ eraseLocal: true });
      expect(signOutRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("local_only");
      expect(pushSpy).not.toHaveBeenCalled();

      const loaded = await storage.load();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) {
        expect(loaded.value.snapshot).toBeNull();
      }
      // Cloud still has rev 1 intact
      expect(adapter.getRemoteDocument("hh_1")?.remote_revision).toBe(1);

      coordinator.dispose();
    });

    it("pauses all remote pushes when isPushPaused returns true", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [{ household_id: "hh_1", name: "Home", member_uids: [MEMBER_A.uid] }],
      });
      const pushSpy = vi.spyOn(adapter, "pushRemoteState");

      let paused = true;
      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        isPushPaused: () => paused,
      });
      coordinator.start();
      await waitUntilSettled(coordinator);

      await storage.save(
        makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Local while volatile")])),
      );
      coordinator.notifyLocalEdit();
      await vi.advanceTimersByTimeAsync(2000);
      await coordinator.syncNow();

      expect(pushSpy).not.toHaveBeenCalled();
      expect(adapter.getRemoteDocument("hh_1")).toBeNull();

      // Once storage recovers (paused = false), syncNow pushes normally
      paused = false;
      const res = await coordinator.syncNow();
      expect(res.ok).toBe(true);
      expect(pushSpy).toHaveBeenCalledTimes(1);
      expect(adapter.getRemoteDocument("hh_1")?.remote_revision).toBe(1);

      coordinator.dispose();
    });

    it("handles initial_link_upload, initial_link_both, and remote_reset_upload cleanly", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      await storage.save(
        makeEnvelope(makeGraphWithTasks([makeTask("t_local", "Existing local work")])),
      );

      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [{ household_id: "hh_1", name: "New Cloud", member_uids: [MEMBER_A.uid] }],
      });

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();
      await waitUntilSettled(coordinator);

      expect(coordinator.getSnapshot().status).toBe("initial_link");
      expect(coordinator.getSnapshot().conflict?.kind).toBe("initial_link_upload");
      expect(coordinator.getSnapshot().conflict?.remote).toBeNull();
      expect(coordinator.buildDualBackupExports()?.cloud).toBeNull();

      // Upload via resolveWithLocal
      const uploadRes = await coordinator.resolveWithLocal();
      expect(uploadRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(adapter.getRemoteDocument("hh_1")?.remote_revision).toBe(1);

      // Remote document deleted externally -> triggers remote_reset_upload
      adapter.deleteRemoteDocument("hh_1");
      await waitFor(() => coordinator.getSnapshot().status === "initial_link");
      expect(coordinator.getSnapshot().status).toBe("initial_link");
      expect(coordinator.getSnapshot().conflict?.kind).toBe("remote_reset_upload");

      coordinator.dispose();
    });
  });

  describe("Additional edge cases: auth failures, remote subscription errors & actor sanitization", () => {
    it("surfaces AUTH_POPUP_BLOCKED on signIn failure and sanitizes remote actor labels in conflict comparison", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      await storage.save(makeEnvelope(makeGraphWithTasks([makeTask("t_local", "Local")])));
      const adapter = new FakeSyncAdapter({
        households: [
          {
            household_id: "hh_1",
            name: "Home",
            member_uids: [MEMBER_B.uid],
            document: makeRemoteDoc("hh_1", makeGraphWithTasks([makeTask("t_remote", "Remote")]), {
              remote_revision: 1,
              updated_by_uid: MEMBER_B.uid,
              updated_by_label: "  Sam\u0000\nBuilder  ",
            }),
          },
        ],
      });

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();

      adapter.setNextSignInOutcome(err({ code: "AUTH_POPUP_BLOCKED", message: "Popup blocked" }));
      const failSignIn = await coordinator.signIn();
      expect(failSignIn.ok).toBe(false);
      expect(coordinator.getSnapshot().status).toBe("local_only");
      expect(coordinator.getSnapshot().last_error?.code).toBe("AUTH_POPUP_BLOCKED");

      // Now sign in as Member B -> initial_link_both with sanitized actor label
      adapter.setNextSignInOutcome(ok(MEMBER_B));
      const okSignIn = await coordinator.signIn();
      expect(okSignIn.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("initial_link");
      expect(coordinator.getSnapshot().conflict?.kind).toBe("initial_link_both");
      expect(coordinator.getSnapshot().conflict?.remote?.updated_by_label).toBe("SamBuilder");

      coordinator.dispose();
    });

    it("handles SUBSCRIPTION_ERROR (retryable and fatal), external sign-out, and signed-out method guards", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const adapter = new FakeSyncAdapter({
        households: [{ household_id: "hh_1", name: "Home", member_uids: [MEMBER_A.uid] }],
      });

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();

      // Signed-out method guards
      expect((await coordinator.syncNow()).ok).toBe(false);
      expect((await coordinator.selectHousehold("hh_1")).ok).toBe(false);
      expect((await coordinator.checkAccessAgain()).ok).toBe(false);
      expect((await coordinator.reopenConflict()).ok).toBe(false);
      expect((await coordinator.resolveWithCloud()).ok).toBe(false);
      expect((await coordinator.resolveWithLocal()).ok).toBe(false);

      // Sign in
      adapter.setNextSignInOutcome(ok(MEMBER_A));
      await coordinator.signIn();
      expect(coordinator.getSnapshot().status).toBe("synced");

      // Invalid household selection returns HOUSEHOLD_NOT_FOUND
      const badSelect = await coordinator.selectHousehold("hh_nonexistent");
      expect(badSelect.ok).toBe(false);
      if (!badSelect.ok) {
        expect(badSelect.error.code).toBe("HOUSEHOLD_NOT_FOUND");
      }

      // Retryable subscription error transitions to offline_pending
      adapter.emitSubscriptionError("hh_1", { code: "NETWORK_ERROR", message: "Stream dropped" });
      expect(coordinator.getSnapshot().status).toBe("offline_pending");

      // Fatal subscription error transitions to error
      adapter.emitSubscriptionError("hh_1", { code: "PERMISSION_DENIED", message: "Revoked" });
      expect(coordinator.getSnapshot().status).toBe("error");
      expect(coordinator.getSnapshot().last_error?.code).toBe("PERMISSION_DENIED");

      // External auth sign-out resets to local_only
      adapter.setSignedInUser(null);
      expect(coordinator.getSnapshot().status).toBe("local_only");
      expect(coordinator.getSnapshot().user).toBeNull();

      coordinator.dispose();
    });

    it("recovers from household discovery timeout via syncNow and handles unexpected adapter rejections", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const adapter = new FakeSyncAdapter({
        households: [{ household_id: "hh_1", name: "Home", member_uids: [MEMBER_A.uid] }],
      });
      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();

      // Discovery fails with NETWORK_ERROR -> offline_pending with no active_household
      adapter.setNextError("list", { code: "NETWORK_ERROR", message: "Offline during list" });
      adapter.setNextSignInOutcome(ok(MEMBER_A));
      const signInRes = await coordinator.signIn();
      expect(signInRes.ok).toBe(false);
      expect(coordinator.getSnapshot().status).toBe("offline_pending");
      expect(coordinator.getSnapshot().active_household).toBeNull();

      // Manual syncNow re-runs discovery when active_household is null and recovers
      const recoverRes = await coordinator.syncNow();
      expect(recoverRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().active_household?.household_id).toBe("hh_1");

      // Unexpected rejected promise from adapter maps to NETWORK_ERROR -> offline_pending
      vi.spyOn(adapter, "pullRemoteState").mockRejectedValueOnce(new Error("Socket reset"));
      const crashRes = await coordinator.syncNow();
      expect(crashRes.ok).toBe(false);
      if (!crashRes.ok) {
        expect(crashRes.error.code).toBe("NETWORK_ERROR");
      }
      expect(coordinator.getSnapshot().status).toBe("offline_pending");

      coordinator.dispose();
    });

    it("coalesces concurrent in-flight syncNow calls, handles REMOTE_CONFLICT during push_local, and handles REVISION_CONFLICT during post-push watermark update", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [{ household_id: "hh_1", name: "Home", member_uids: [MEMBER_A.uid] }],
      });
      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();
      await waitUntilSettled(coordinator);

      // Save edit 1 and start slow push while saving edit 2 + calling syncNow() concurrently
      await storage.save(makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Edit 1")])));
      const origPush = adapter.pushRemoteState.bind(adapter);
      let injectedLocalEditDuringPush = false;
      vi.spyOn(adapter, "pushRemoteState").mockImplementation(async (input) => {
        const res = await origPush(input);
        if (!injectedLocalEditDuringPush) {
          injectedLocalEditDuringPush = true;
          // Local edit arrives while push 1 is completing -> causes REVISION_CONFLICT on updateSyncWatermark
          await storage.save(
            makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Edit 2 during push")])),
          );
        }
        return res;
      });

      const p1 = coordinator.syncNow();
      const p2 = coordinator.syncNow();
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(true);
      await waitFor(() => adapter.getRemoteDocument("hh_1")?.remote_revision === 2);
      expect(adapter.getRemoteDocument("hh_1")?.remote_revision).toBe(2);

      // Now inject REMOTE_CONFLICT during normal push_local -> enters conflict cleanly
      await storage.save(makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Local rev 3")])));
      let sneakConflictOnce = true;
      vi.spyOn(adapter, "pushRemoteState").mockImplementation(async (input) => {
        if (sneakConflictOnce) {
          sneakConflictOnce = false;
          adapter.setRemoteDocument(
            "hh_1",
            makeRemoteDoc("hh_1", makeGraphWithTasks([makeTask("t_1", "Cloud rev 3")]), {
              remote_revision: 3,
            }),
          );
        }
        return origPush(input);
      });

      const conflictRes = await coordinator.syncNow();
      expect(conflictRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("conflict");
      expect(coordinator.getSnapshot().conflict?.remote?.revision).toBe(3);

      coordinator.dispose();
    });

    it("uses navigator.locks when available and skips work when lock returns null", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [{ household_id: "hh_1", name: "Lock Home", member_uids: [MEMBER_A.uid] }],
      });

      let allowLock = true;
      const lockRequestMock = vi.fn(
        async (
          _name: string,
          _opts: { ifAvailable?: boolean },
          cb: (lock: unknown) => Promise<unknown>,
        ) => cb(allowLock ? { name: _name } : null),
      );
      const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
      Object.defineProperty(navigator, "locks", {
        value: { request: lockRequestMock },
        configurable: true,
      });

      try {
        const coordinator = new SyncCoordinator({
          storage,
          syncAdapter: adapter,
          clock: () => BASE_TIME,
        });
        coordinator.start();
        await waitUntilSettled(coordinator);
        expect(lockRequestMock).toHaveBeenCalled();

        allowLock = false;
        const pullSpy = vi.spyOn(adapter, "pullRemoteState");
        const res = await coordinator.syncNow();
        expect(res.ok).toBe(true);
        expect(pullSpy).not.toHaveBeenCalled();
        coordinator.dispose();
      } finally {
        if (originalLocks !== undefined) {
          Object.defineProperty(navigator, "locks", originalLocks);
        } else {
          // @ts-expect-error cleanup test property
          delete navigator.locks;
        }
      }
    });

    it("closes sibling tab conflict on resolveWithLocal (METADATA_UPDATED), handles STORAGE_CLEARED, and validates malformed remote metadata", async () => {
      const backing = createSharedBackingStore();
      const tab1Storage = createTabMemoryStorage(backing, () => BASE_TIME);
      const tab2Storage = createTabMemoryStorage(backing, () => BASE_TIME);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Two Tab Local Resolve",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", makeGraphWithTasks([makeTask("t_1", "Base")]), {
              remote_revision: 1,
            }),
          },
        ],
      });

      const tab1 = new SyncCoordinator({
        storage: tab1Storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      const tab2 = new SyncCoordinator({
        storage: tab2Storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      tab1.start();
      tab2.start();
      await waitUntilSettled(tab1);
      await waitUntilSettled(tab2);

      // Diverge -> both tabs in conflict
      await tab1Storage.save(makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Local wins")])));
      adapter.setRemoteDocument(
        "hh_1",
        makeRemoteDoc("hh_1", makeGraphWithTasks([makeTask("t_1", "Remote loses")]), {
          remote_revision: 2,
        }),
      );
      await waitFor(
        () => tab1.getSnapshot().status === "conflict" && tab2.getSnapshot().status === "conflict",
      );

      // Tab 1 resolves with Local -> emits METADATA_UPDATED (sync_watermark_updated) -> closes Tab 2 conflict!
      const res = await tab1.resolveWithLocal();
      expect(res.ok).toBe(true);
      await waitFor(() => tab2.getSnapshot().conflict === null);
      expect(tab2.getSnapshot().status).toBe("synced");

      // STORAGE_CLEARED from Tab 1 updates Tab 2 size/watermark
      await tab1Storage.clear();
      await waitFor(() => tab2.getSnapshot().payload_byte_size === 0);
      expect(tab2.getSnapshot().payload_size_status).toBe("ok");

      // Malformed remote metadata (null schema_version & invalid timestamp) rejected cleanly
      adapter.setRemoteDocument("hh_1", {
        household_id: "hh_1",
        exists: true,
        remote_revision: 4,
        schema_version: null,
        exported_at: BASE_TIME,
        payload_checksum: null,
        raw_payload: createEmptyGraph(),
        updated_at: BASE_TIME,
        updated_by_uid: MEMBER_A.uid,
        updated_by_label: "Alex",
      });
      await waitFor(() => tab1.getSnapshot().status === "error");
      expect(tab1.getSnapshot().last_error?.code).toBe("INVALID_REMOTE_SNAPSHOT");

      adapter.setRemoteDocument("hh_1", {
        household_id: "hh_1",
        exists: true,
        remote_revision: 5,
        schema_version: SCHEMA_VERSION,
        exported_at: "not-a-timestamp",
        payload_checksum: null,
        raw_payload: createEmptyGraph(),
        updated_at: null,
        updated_by_uid: MEMBER_A.uid,
        updated_by_label: "Alex",
      });
      const badTsRes = await tab1.syncNow();
      expect(badTsRes.ok).toBe(false);
      if (!badTsRes.ok) {
        expect(badTsRes.error.code).toBe("INVALID_REMOTE_SNAPSHOT");
      }

      tab1.dispose();
      tab2.dispose();
    });

    it("blocks resolveWithLocal when isPushPaused is true and rejects resolveWithCloud when remote is missing or upgraded", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      await storage.save(makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Local only")])));
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [{ household_id: "hh_1", name: "Home", member_uids: [MEMBER_A.uid] }],
      });

      let paused = true;
      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        isPushPaused: () => paused,
      });
      coordinator.start();
      await waitUntilSettled(coordinator);
      expect(coordinator.getSnapshot().status).toBe("initial_link");

      // resolveWithLocal blocked while paused
      const pausedLocal = await coordinator.resolveWithLocal();
      expect(pausedLocal.ok).toBe(false);
      if (!pausedLocal.ok) {
        expect(pausedLocal.error.code).toBe("LOCAL_STORAGE_ERROR");
      }

      // resolveWithCloud when remote doesn't exist fails cleanly
      const missingCloud = await coordinator.resolveWithCloud();
      expect(missingCloud.ok).toBe(false);
      if (!missingCloud.ok) {
        expect(missingCloud.error.code).toBe("INVALID_REMOTE_SNAPSHOT");
      }

      // Remote gets upgraded to newer schema while deferred -> reopenConflict & resolveWithCloud reject with UNSUPPORTED_REMOTE_SCHEMA
      paused = false;
      adapter.setRemoteDocument(
        "hh_1",
        makeRemoteDoc("hh_1", makeGraphWithTasks([makeTask("t_1", "Future")]), {
          remote_revision: 1,
          schema_version: SCHEMA_VERSION + 1,
        }),
      );
      const reopenUpgrade = await coordinator.reopenConflict();
      expect(reopenUpgrade.ok).toBe(false);
      if (!reopenUpgrade.ok) {
        expect(reopenUpgrade.error.code).toBe("UNSUPPORTED_REMOTE_SCHEMA");
      }
      const cloudUpgrade = await coordinator.resolveWithCloud();
      expect(cloudUpgrade.ok).toBe(false);
      if (!cloudUpgrade.ok) {
        expect(cloudUpgrade.error.code).toBe("UNSUPPORTED_REMOTE_SCHEMA");
      }

      coordinator.dispose();
    });
  });

  describe("PR review concurrency & data-safety regressions", () => {
    it("Finding 1: refuses silent overwrite in resolveWithLocal when Cloud advanced after the reviewed conflict revision", async () => {
      const storagePhone = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const initialGraph = makeGraphWithTasks([makeTask("t_base", "Base")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Cedar Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", initialGraph, { remote_revision: 1 }),
          },
        ],
      });
      const pushSpy = vi.spyOn(adapter, "pushRemoteState");

      const phone = new SyncCoordinator({
        storage: storagePhone,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      phone.start();
      await waitUntilSettled(phone);

      // Diverge -> Phone reviews conflict with Cloud rev 2
      await storagePhone.save(
        makeEnvelope(
          makeGraphWithTasks([makeTask("t_base", "Base"), makeTask("t_phone", "Phone")]),
        ),
      );
      adapter.setRemoteDocument(
        "hh_1",
        makeRemoteDoc(
          "hh_1",
          makeGraphWithTasks([makeTask("t_base", "Base"), makeTask("t_pc_2", "PC rev 2")]),
          { remote_revision: 2 },
        ),
      );
      await waitFor(() => phone.getSnapshot().status === "conflict");
      expect(phone.getSnapshot().conflict?.remote?.revision).toBe(2);

      // While modal is open/deferred, PC pushes unseen rev 3 to Cloud
      phone.decideLater();
      adapter.setRemoteDocument(
        "hh_1",
        makeRemoteDoc(
          "hh_1",
          makeGraphWithTasks([makeTask("t_base", "Base"), makeTask("t_pc_3", "Unseen PC rev 3")]),
          { remote_revision: 3 },
        ),
      );

      // Calling resolveWithLocal directly MUST NOT push over unseen rev 3!
      const blocked = await phone.resolveWithLocal();
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) {
        expect(blocked.error.code).toBe("REMOTE_CONFLICT");
      }
      expect(pushSpy).not.toHaveBeenCalled();
      expect(adapter.getRemoteDocument("hh_1")?.remote_revision).toBe(3);
      expect(phone.getSnapshot().status).toBe("conflict");
      expect(phone.getSnapshot().conflict_dismissed).toBe(false);
      expect(phone.getSnapshot().conflict?.remote?.revision).toBe(3);
      expect(
        phone.getSnapshot().conflict?.diff?.only_in_remote.items.map((i) => i.label),
      ).toContain("Unseen PC rev 3");

      // After reviewing rev 3, a second resolveWithLocal succeeds and pushes rev 4
      const confirmed = await phone.resolveWithLocal();
      expect(confirmed.ok).toBe(true);
      expect(pushSpy).toHaveBeenCalledTimes(1);
      expect(adapter.getRemoteDocument("hh_1")?.remote_revision).toBe(4);
      expect(phone.getSnapshot().status).toBe("synced");

      phone.dispose();
    });

    it("Finding 2: aborts stale in-flight pull after signOut({ eraseLocal: true }) and household switch without corrupting storage or state", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const hh1Graph = makeGraphWithTasks([makeTask("t_hh1", "Household 1 data")]);
      const hh2Graph = makeGraphWithTasks([makeTask("t_hh2", "Household 2 data")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Home 1",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", hh1Graph, { remote_revision: 1 }),
          },
          {
            household_id: "hh_2",
            name: "Home 2",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_2", hh2Graph, { remote_revision: 1 }),
          },
        ],
      });

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();
      await waitUntilSettled(coordinator);
      expect(coordinator.getSnapshot().status).toBe("household_select");

      // Hold hh_1 pull in flight while switching to hh_2
      let releaseHh1Pull: (() => void) | null = null;
      const origPull = adapter.pullRemoteState.bind(adapter);
      const pullSpy = vi.spyOn(adapter, "pullRemoteState").mockImplementation(async (hhId) => {
        if (hhId === "hh_1" && releaseHh1Pull === null) {
          await new Promise<void>((resolve) => {
            releaseHh1Pull = resolve;
          });
        }
        return origPull(hhId);
      });

      const select1Promise = coordinator.selectHousehold("hh_1");
      await waitFor(() => releaseHh1Pull !== null);

      // User switches to hh_2 before hh_1 pull returns
      const select2Promise = coordinator.selectHousehold("hh_2");
      const release1 = releaseHh1Pull as (() => void) | null;
      release1?.();
      await Promise.all([select1Promise, select2Promise]);

      expect(coordinator.getSnapshot().active_household?.household_id).toBe("hh_2");
      expect(coordinator.getSnapshot().status).toBe("synced");
      const loadedHh2 = await storage.load();
      expect(loadedHh2.ok).toBe(true);
      if (loadedHh2.ok) {
        expect(loadedHh2.value.snapshot?.payload.tasks.t_hh2?.title).toBe("Household 2 data");
        expect(loadedHh2.value.snapshot?.payload.tasks.t_hh1).toBeUndefined();
      }

      // Now hold a pull in flight while user signs out with eraseLocal: true
      let releaseSlowPull: (() => void) | null = null;
      pullSpy.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          releaseSlowPull = resolve;
        });
        return ok(makeRemoteDoc("hh_2", hh2Graph, { remote_revision: 2 }));
      });

      const syncPromise = coordinator.syncNow();
      await waitFor(() => releaseSlowPull !== null);

      const signOutRes = await coordinator.signOut({ eraseLocal: true });
      expect(signOutRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("local_only");

      // Late pull resolves -> MUST NOT write back to local storage or mutate status!
      const release2 = releaseSlowPull as (() => void) | null;
      release2?.();
      await syncPromise;

      expect(coordinator.getSnapshot().status).toBe("local_only");
      expect(coordinator.getSnapshot().watermark).toBeNull();
      const loadedAfterErase = await storage.load();
      expect(loadedAfterErase.ok).toBe(true);
      if (loadedAfterErase.ok) {
        expect(loadedAfterErase.value.snapshot).toBeNull();
      }

      coordinator.dispose();
    });

    it("Finding 3: handles REMOTE_CONFLICT re-entry exhaustively for already_resolved, initial_link, and remote_schema_too_new", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const localGraph = makeGraphWithTasks([makeTask("t_1", "Converged title")]);
      await storage.save(makeEnvelope(localGraph));
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [{ household_id: "hh_1", name: "Reentry Home", member_uids: [MEMBER_A.uid] }],
      });

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();
      await waitUntilSettled(coordinator);
      expect(coordinator.getSnapshot().status).toBe("initial_link");
      expect(coordinator.getSnapshot().conflict?.kind).toBe("initial_link_upload");

      // Case 3b: pushRemoteState hits REMOTE_CONFLICT because Cloud gained different rev 1 -> status MUST stay "initial_link" (initial_link_both)
      const origPush = adapter.pushRemoteState.bind(adapter);
      vi.spyOn(adapter, "pushRemoteState").mockImplementationOnce(async (input) => {
        adapter.setRemoteDocument(
          "hh_1",
          makeRemoteDoc("hh_1", makeGraphWithTasks([makeTask("t_other", "Other device")]), {
            remote_revision: 1,
          }),
        );
        return origPush(input);
      });

      const resInitialLink = await coordinator.resolveWithLocal();
      expect(resInitialLink.ok).toBe(false);
      expect(coordinator.getSnapshot().status).toBe("initial_link");
      expect(coordinator.getSnapshot().conflict?.kind).toBe("initial_link_both");

      // Case 3a: pushRemoteState hits REMOTE_CONFLICT, and Cloud now matches local identically -> already_resolved ("synced", conflict: null, ok)
      vi.spyOn(adapter, "pushRemoteState").mockImplementationOnce(async (input) => {
        adapter.setRemoteDocument(
          "hh_1",
          makeRemoteDoc("hh_1", localGraph, { remote_revision: 2 }),
        );
        return origPush(input);
      });

      const resConverged = await coordinator.resolveWithLocal();
      expect(resConverged.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().conflict).toBeNull();
      expect(coordinator.getSnapshot().last_error).toBeNull();

      // Case 3c: push_local hits REMOTE_CONFLICT because Cloud upgraded to newer schema -> status: "error", UNSUPPORTED_REMOTE_SCHEMA
      await storage.save(
        makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Local edit after sync")])),
      );
      vi.spyOn(adapter, "pushRemoteState").mockImplementationOnce(async (input) => {
        adapter.setRemoteDocument(
          "hh_1",
          makeRemoteDoc("hh_1", makeGraphWithTasks([makeTask("t_1", "Future schema")]), {
            remote_revision: 3,
            schema_version: SCHEMA_VERSION + 1,
          }),
        );
        return origPush(input);
      });

      const resTooNew = await coordinator.syncNow();
      expect(resTooNew.ok).toBe(false);
      if (!resTooNew.ok) {
        expect(resTooNew.error.code).toBe("UNSUPPORTED_REMOTE_SCHEMA");
      }
      expect(coordinator.getSnapshot().status).toBe("error");
      expect(coordinator.getSnapshot().last_error?.code).toBe("UNSUPPORTED_REMOTE_SCHEMA");

      coordinator.dispose();
    });

    it("Finding 4: explicit conflict actions fail cleanly when custom lock is busy and wait when using navigator.locks", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      await storage.save(makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Local")])));
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Lock Busy Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", makeGraphWithTasks([makeTask("t_2", "Remote")]), {
              remote_revision: 1,
            }),
          },
        ],
      });

      let lockBusy = false;
      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        lockProvider: async (_name, fn) => {
          if (lockBusy) {
            return { acquired: false };
          }
          return { acquired: true, result: await fn() };
        },
      });
      coordinator.start();
      await waitUntilSettled(coordinator);
      expect(coordinator.getSnapshot().status).toBe("initial_link");

      // Custom lock busy -> explicit actions return retryable NETWORK_ERROR instead of silent ok(undefined)
      lockBusy = true;
      const reopenBusy = await coordinator.reopenConflict();
      expect(reopenBusy.ok).toBe(false);
      if (!reopenBusy.ok) {
        expect(reopenBusy.error.code).toBe("NETWORK_ERROR");
      }
      const cloudBusy = await coordinator.resolveWithCloud();
      expect(cloudBusy.ok).toBe(false);
      const localBusy = await coordinator.resolveWithLocal();
      expect(localBusy.ok).toBe(false);
      coordinator.dispose();

      // Default Web Locks: background sync passes ifAvailable: true, explicit reopenConflict passes ifAvailable: false
      const seenIfAvailable: boolean[] = [];
      const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
      Object.defineProperty(navigator, "locks", {
        value: {
          request: async (
            _name: string,
            opts: { ifAvailable?: boolean },
            cb: (lock: unknown) => Promise<unknown>,
          ) => {
            seenIfAvailable.push(Boolean(opts.ifAvailable));
            return cb({ name: _name });
          },
        },
        configurable: true,
      });

      try {
        const webLockCoord = new SyncCoordinator({
          storage,
          syncAdapter: adapter,
          clock: () => BASE_TIME,
        });
        webLockCoord.start();
        await waitUntilSettled(webLockCoord);
        await webLockCoord.reopenConflict();
        expect(seenIfAvailable[0]).toBe(true);
        expect(seenIfAvailable[seenIfAvailable.length - 1]).toBe(false);
        webLockCoord.dispose();
      } finally {
        if (originalLocks !== undefined) {
          Object.defineProperty(navigator, "locks", originalLocks);
        } else {
          // @ts-expect-error cleanup test property
          delete navigator.locks;
        }
      }
    });

    it("Finding 5: unrelated sibling tab save does not falsely close a Step B0 remote_reset_upload conflict modal", async () => {
      const backing = createSharedBackingStore();
      const tab1Storage = createTabMemoryStorage(backing, () => BASE_TIME);
      const tab2Storage = createTabMemoryStorage(backing, () => BASE_TIME);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Reset Guard Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", makeGraphWithTasks([makeTask("t_1", "Synced v2")]), {
              remote_revision: 2,
            }),
          },
        ],
      });

      const tab1 = new SyncCoordinator({
        storage: tab1Storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      const tab2 = new SyncCoordinator({
        storage: tab2Storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      tab1.start();
      tab2.start();
      await waitUntilSettled(tab1);
      await waitUntilSettled(tab2);
      expect(tab1.getSnapshot().watermark?.base_sync_revision).toBe(2);

      // Cloud document is deleted externally -> both tabs enter Step B0 remote_reset_upload
      adapter.deleteRemoteDocument("hh_1");
      await waitFor(
        () =>
          tab1.getSnapshot().status === "initial_link" &&
          tab2.getSnapshot().status === "initial_link",
      );
      expect(tab2.getSnapshot().conflict?.kind).toBe("remote_reset_upload");

      // Tab 1 makes an unrelated local save (no watermark update!) -> Tab 2 conflict MUST stay open!
      await tab1Storage.save(makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Edited locally")])));
      await flushAsync();
      expect(tab2.getSnapshot().status).toBe("initial_link");
      expect(tab2.getSnapshot().conflict).not.toBeNull();

      // Now Tab 1 actually resolves the remote_reset_upload -> Tab 2 closes conflict cleanly!
      const resolved = await tab1.resolveWithLocal();
      expect(resolved.ok).toBe(true);
      await waitFor(() => tab2.getSnapshot().conflict === null);
      expect(tab2.getSnapshot().status).toBe("synced");

      tab1.dispose();
      tab2.dispose();
    });

    it("Finding 6: resolveWithLocal transitions to offline_pending and schedules follow-up sync on post-push REVISION_CONFLICT", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      await storage.save(makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Local v1")])));
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [{ household_id: "hh_1", name: "PostPush Home", member_uids: [MEMBER_A.uid] }],
      });

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        debounceMs: 1000,
      });
      coordinator.start();
      await waitUntilSettled(coordinator);
      expect(coordinator.getSnapshot().status).toBe("initial_link");

      // Inject a concurrent local edit right as resolveWithLocal's push completes
      const origPush = adapter.pushRemoteState.bind(adapter);
      vi.spyOn(adapter, "pushRemoteState").mockImplementationOnce(async (input) => {
        const res = await origPush(input);
        await storage.save(makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Edited mid-push")])));
        return res;
      });

      const resolveRes = await coordinator.resolveWithLocal();
      expect(resolveRes.ok).toBe(true);
      // MUST NOT falsely claim "synced" while "Edited mid-push" is unpushed!
      expect(coordinator.getSnapshot().status).toBe("offline_pending");
      expect(coordinator.getSnapshot().conflict).toBeNull();
      expect(adapter.getRemoteDocument("hh_1")?.remote_revision).toBe(1);

      // Advancing debounceMs triggers the scheduled follow-up sync and pushes rev 2 cleanly
      await vi.advanceTimersByTimeAsync(1000);
      await waitFor(() => coordinator.getSnapshot().status === "synced");
      expect(adapter.getRemoteDocument("hh_1")?.remote_revision).toBe(2);

      coordinator.dispose();
    });

    it("AC-18: strips top-level media before Cloud Sync byte-budget calculation and pushRemoteState", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const graph = makeGraphWithTasks([makeTask("t_1", "Plan floor map")]);
      const baseSnapshot = makeEnvelope(graph);
      await storage.save(baseSnapshot);

      // Simulate a storage load returning an envelope that includes a huge (>1 MB) top-level media map
      const hugeMediaBase64 = "A".repeat(1_200_000);
      const origLoad = storage.load.bind(storage);
      vi.spyOn(storage, "load").mockImplementation(async () => {
        const res = await origLoad();
        if (!res.ok || res.value.snapshot === null) {
          return res;
        }
        return ok({
          ...res.value,
          snapshot: {
            ...res.value.snapshot,
            media: {
              "media-floor-1": {
                mime: "image/png",
                sha256: "a".repeat(64),
                data_base64: hugeMediaBase64,
              },
            },
          },
        });
      });

      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          { household_id: "hh_1", name: "Media Exclusion Home", member_uids: [MEMBER_A.uid] },
        ],
      });
      const pushSpy = vi.spyOn(adapter, "pushRemoteState");

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();
      await waitUntilSettled(coordinator);

      // Even though top-level media was >1 MB, byte-budget uses graph payload only ("ok", not "too_large")
      expect(coordinator.getSnapshot().payload_size_status).toBe("ok");
      expect(coordinator.getSnapshot().payload_byte_size).toBeLessThan(10_000);

      // Push via resolveWithLocal (initial link upload) must strip top-level media
      const resolveRes = await coordinator.resolveWithLocal();
      expect(resolveRes.ok).toBe(true);
      expect(pushSpy).toHaveBeenCalledTimes(1);
      const pushedArg = pushSpy.mock.calls[0]?.[0];
      expect(pushedArg).toBeDefined();
      expect("media" in (pushedArg?.snapshot ?? {})).toBe(false);
      expect(pushedArg?.payload_json).not.toContain(hugeMediaBase64);

      // Subsequent normal push_local edit must also strip top-level media
      await storage.save(makeEnvelope(makeGraphWithTasks([makeTask("t_1", "Plan floor map v2")])));
      const syncRes = await coordinator.syncNow();
      expect(syncRes.ok).toBe(true);
      expect(pushSpy).toHaveBeenCalledTimes(2);
      const secondPushedArg = pushSpy.mock.calls[1]?.[0];
      expect("media" in (secondPushedArg?.snapshot ?? {})).toBe(false);
      expect(secondPushedArg?.payload_json).not.toContain(hugeMediaBase64);

      coordinator.dispose();
    });
  });

  describe("Progress Indicators AC-2: Activity phases, cancelSignIn, bounded 15s initial sync & retryInitialSync", () => {
    function createDeferred<T>(): {
      readonly promise: Promise<T>;
      readonly resolve: (value: T) => void;
      readonly reject: (reason: Error) => void;
    } {
      let resolve!: (value: T) => void;
      let reject!: (reason: Error) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    it("transitions activity_phase deterministically across signing_in -> checking_access -> pulling_household -> applying_local -> idle and uploading_household -> idle", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const cloudGraph = makeGraphWithTasks([makeTask("t_cloud", "Inspect furnace")]);
      const adapter = new FakeSyncAdapter({
        initialUser: null,
        households: [
          {
            household_id: "hh_1",
            name: "Birch House",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", cloudGraph, { remote_revision: 1 }),
          },
        ],
      });
      adapter.setNextSignInOutcome(ok(MEMBER_A));
      adapter.setNetworkDelayMs(100);

      const phases: string[] = [];
      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.subscribe((snap) => {
        if (phases[phases.length - 1] !== snap.activity_phase) {
          phases.push(snap.activity_phase);
        }
      });
      coordinator.start();

      const signInPromise = coordinator.signIn();
      expect(coordinator.getSnapshot().status).toBe("connecting");
      expect(coordinator.getSnapshot().activity_phase).toBe("signing_in");

      // Complete signIn delay -> checking_access
      await vi.advanceTimersByTimeAsync(100);
      await waitFor(() => coordinator.getSnapshot().activity_phase === "checking_access");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(true);

      // Complete listAuthorizedHouseholds delay -> pulling_household
      await vi.advanceTimersByTimeAsync(100);
      await waitFor(() => coordinator.getSnapshot().activity_phase === "pulling_household");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(true);

      // Complete pullRemoteState delay -> applying_local -> synced/idle
      await vi.advanceTimersByTimeAsync(100);
      const signInRes = await signInPromise;
      expect(signInRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(false);
      expect(phases).toEqual([
        "idle",
        "signing_in",
        "checking_access",
        "pulling_household",
        "applying_local",
        "idle",
      ]);

      // Local edit -> push transitions through pulling_household -> uploading_household -> idle
      const pushPhases: string[] = [];
      const unsubPush = coordinator.subscribe((snap) => {
        if (pushPhases[pushPhases.length - 1] !== snap.activity_phase) {
          pushPhases.push(snap.activity_phase);
        }
      });
      await storage.save(
        makeEnvelope(
          makeGraphWithTasks([
            makeTask("t_cloud", "Inspect furnace"),
            makeTask("t_local", "Order filters"),
          ]),
        ),
      );
      const pushPromise = coordinator.syncNow();
      await waitFor(() => coordinator.getSnapshot().activity_phase === "pulling_household");
      await vi.advanceTimersByTimeAsync(100); // pullRemoteState
      await waitFor(() => coordinator.getSnapshot().activity_phase === "uploading_household");
      expect(coordinator.getSnapshot().status).toBe("syncing");
      await vi.advanceTimersByTimeAsync(100); // pushRemoteState
      const pushRes = await pushPromise;
      expect(pushRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      expect(pushPhases).toEqual(["pulling_household", "uploading_household", "idle"]);

      unsubPush();
      coordinator.dispose();
    });

    it("supports cancelSignIn() while signing_in, ignores late signIn resolution/rejection, and keeps subscribeAuth authoritative", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const cloudGraph = makeGraphWithTasks([makeTask("t_bg", "Background auth task")]);
      const adapter = new FakeSyncAdapter({
        initialUser: null,
        households: [
          {
            household_id: "hh_1",
            name: "Willow House",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", cloudGraph, { remote_revision: 1 }),
          },
        ],
      });

      const signIn1 = createDeferred<Awaited<ReturnType<FakeSyncAdapter["signIn"]>>>();
      vi.spyOn(adapter, "signIn").mockImplementationOnce(() => signIn1.promise);

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();

      // cancelSignIn while idle is a safe no-op
      coordinator.cancelSignIn();
      expect(coordinator.getSnapshot().status).toBe("local_only");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");

      // Start sign-in -> enters signing_in
      const signInPromise = coordinator.signIn();
      expect(coordinator.getSnapshot().status).toBe("connecting");
      expect(coordinator.getSnapshot().activity_phase).toBe("signing_in");

      // Cancel sign-in -> resets immediately to local_only / idle
      coordinator.cancelSignIn();
      expect(coordinator.getSnapshot().status).toBe("local_only");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(false);
      expect(coordinator.getSnapshot().last_error).toBeNull();

      // Late error from cancelled signIn exits silently without setting last_error
      signIn1.resolve(err({ code: "AUTH_POPUP_BLOCKED", message: "Popup blocked" }));
      await signInPromise;
      expect(coordinator.getSnapshot().status).toBe("local_only");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      expect(coordinator.getSnapshot().last_error).toBeNull();

      // Also test late rejected promise from a second cancelled signIn
      const signIn2 = createDeferred<Awaited<ReturnType<FakeSyncAdapter["signIn"]>>>();
      vi.spyOn(adapter, "signIn").mockImplementationOnce(() => signIn2.promise);
      const secondSignIn = coordinator.signIn();
      expect(coordinator.getSnapshot().activity_phase).toBe("signing_in");
      coordinator.cancelSignIn();
      signIn2.reject(new Error("Popup crashed"));
      await secondSignIn;
      expect(coordinator.getSnapshot().status).toBe("local_only");
      expect(coordinator.getSnapshot().last_error).toBeNull();

      // Also test late ok(user) resolution without subscribeAuth -> exits silently
      const signIn3 = createDeferred<Awaited<ReturnType<FakeSyncAdapter["signIn"]>>>();
      vi.spyOn(adapter, "signIn").mockImplementationOnce(() => signIn3.promise);
      const thirdSignIn = coordinator.signIn();
      coordinator.cancelSignIn();
      signIn3.resolve(ok(MEMBER_A));
      await thirdSignIn;
      expect(coordinator.getSnapshot().status).toBe("local_only");
      expect(coordinator.getSnapshot().user).toBeNull();

      // If user finishes signing in inside a background window later, subscribeAuth stays authoritative
      adapter.setSignedInUser(MEMBER_A);
      await waitUntilSettled(coordinator);
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().user?.uid).toBe(MEMBER_A.uid);
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");

      // cancelSignIn while signed in is a no-op
      coordinator.cancelSignIn();
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().user?.uid).toBe(MEMBER_A.uid);

      coordinator.dispose();
    });

    it("sets is_initial_pull_loading immediately during checking_access on empty or unmodified-demo devices, but keeps it false on returning devices with data", async () => {
      // 1. Unmodified demo device -> is_initial_pull_loading true during checking_access
      const demoStorage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      await demoStorage.save(makeEnvelope(makeGraphWithTasks([makeTask("t_demo", "Demo task")])));
      const demoAdapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Demo Test Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", makeGraphWithTasks([makeTask("t_real", "Real task")]), {
              remote_revision: 1,
            }),
          },
        ],
      });
      demoAdapter.setNetworkDelayMs(500);

      const demoCoord = new SyncCoordinator({
        storage: demoStorage,
        syncAdapter: demoAdapter,
        clock: () => BASE_TIME,
        getIsUnmodifiedDemo: () => true,
      });
      demoCoord.start();
      await waitFor(
        () =>
          demoCoord.getSnapshot().activity_phase === "checking_access" &&
          demoCoord.getSnapshot().is_initial_pull_loading === true,
      );
      expect(demoCoord.getSnapshot().status).toBe("connecting");
      expect(demoCoord.getSnapshot().activity_phase).toBe("checking_access");
      expect(demoCoord.getSnapshot().is_initial_pull_loading).toBe(true);
      demoCoord.dispose();

      // 2. Returning device with real data -> checking_access with is_initial_pull_loading: false
      const returningStorage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      await returningStorage.save(
        makeEnvelope(makeGraphWithTasks([makeTask("t_existing", "Existing user task")])),
      );
      const returningAdapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Returning Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc(
              "hh_1",
              makeGraphWithTasks([makeTask("t_existing", "Existing user task")]),
              { remote_revision: 1 },
            ),
          },
        ],
      });
      returningAdapter.setNetworkDelayMs(500);

      const seenLoading: boolean[] = [];
      const returningCoord = new SyncCoordinator({
        storage: returningStorage,
        syncAdapter: returningAdapter,
        clock: () => BASE_TIME,
        getIsUnmodifiedDemo: () => false,
      });
      returningCoord.subscribe((snap) => {
        seenLoading.push(snap.is_initial_pull_loading);
      });
      returningCoord.start();
      await flushAsync();
      expect(returningCoord.getSnapshot().status).toBe("connecting");
      expect(returningCoord.getSnapshot().activity_phase).toBe("checking_access");
      expect(returningCoord.getSnapshot().is_initial_pull_loading).toBe(false);

      await vi.advanceTimersByTimeAsync(500); // list finishes
      await flushAsync();
      await vi.advanceTimersByTimeAsync(500); // pull finishes
      await waitUntilSettled(returningCoord);
      expect(seenLoading).not.toContain(true);
      returningCoord.dispose();
    });

    it("enforces ONE shared 15,000 ms deadline across checking_access + pulling_household using injectable nowMs", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const cloudGraph = makeGraphWithTasks([makeTask("t_1", "Slow cloud task")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Slow Network Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", cloudGraph, { remote_revision: 1 }),
          },
        ],
      });

      let fakeNowMs = 1_000;
      const origList = adapter.listAuthorizedHouseholds.bind(adapter);
      const origPull = adapter.pullRemoteState.bind(adapter);

      // listAuthorizedHouseholds takes 9,000 ms
      vi.spyOn(adapter, "listAuthorizedHouseholds").mockImplementation(async (uid) => {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 9_000);
        });
        return origList(uid);
      });
      // pullRemoteState takes 8,000 ms (total 17,000 ms > 15,000 ms budget!)
      vi.spyOn(adapter, "pullRemoteState").mockImplementation(async (householdId) => {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 8_000);
        });
        return origPull(householdId);
      });

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        nowMs: () => fakeNowMs,
        requestTimeoutMs: 15_000,
      });
      coordinator.start();

      await waitFor(
        () =>
          coordinator.getSnapshot().activity_phase === "checking_access" &&
          coordinator.getSnapshot().is_initial_pull_loading === true,
      );

      // Advance 9,000 ms -> list completes, enters pulling_household with 6,000 ms remaining
      fakeNowMs += 9_000;
      await vi.advanceTimersByTimeAsync(9_000);
      await waitFor(() => coordinator.getSnapshot().activity_phase === "pulling_household");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(true);

      // Advance 5,999 ms (14,999 ms total) -> still pulling
      fakeNowMs += 5_999;
      await vi.advanceTimersByTimeAsync(5_999);
      await flushAsync();
      expect(coordinator.getSnapshot().status).toBe("syncing");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(true);

      // Advance final 1 ms (15,000 ms total) -> times out immediately, NOT at 24,000 ms!
      fakeNowMs += 1;
      await vi.advanceTimersByTimeAsync(1);
      await waitUntilSettled(coordinator);
      expect(coordinator.getSnapshot().status).toBe("offline_pending");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(false);
      expect(coordinator.getSnapshot().last_error?.code).toBe("TIMEOUT");

      coordinator.dispose();
    });

    it("retryInitialSync() immediately supersedes stalled checking_access discovery with a fresh 15s deadline and ignores late completion", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const cloudGraph = makeGraphWithTasks([makeTask("t_retry", "Recovered task")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Retry Discovery Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", cloudGraph, { remote_revision: 1 }),
          },
        ],
      });

      let fakeNowMs = 1_000;
      const firstListDeferred =
        createDeferred<Awaited<ReturnType<FakeSyncAdapter["listAuthorizedHouseholds"]>>>();
      const origList = adapter.listAuthorizedHouseholds.bind(adapter);
      const listSpy = vi
        .spyOn(adapter, "listAuthorizedHouseholds")
        .mockImplementationOnce(() => firstListDeferred.promise)
        .mockImplementation(async (uid) => {
          // Second attempt takes 12,000 ms (past original 15s deadline at t=16,000, within fresh deadline t=21,000!)
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 12_000);
          });
          return origList(uid);
        });

      const loadingHistory: boolean[] = [];
      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        nowMs: () => fakeNowMs,
        requestTimeoutMs: 15_000,
      });
      coordinator.subscribe((snap) => {
        loadingHistory.push(snap.is_initial_pull_loading);
      });
      coordinator.start();

      await waitFor(
        () =>
          coordinator.getSnapshot().activity_phase === "checking_access" &&
          coordinator.getSnapshot().is_initial_pull_loading === true,
      );

      // Wait 5,000 ms (still stalled on attempt 1) -> user clicks Try Again
      fakeNowMs += 5_000;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(listSpy).toHaveBeenCalledTimes(1);

      const retryPromise = coordinator.retryInitialSync();
      await waitFor(() => listSpy.mock.calls.length === 2);
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(true);
      expect(coordinator.getSnapshot().activity_phase).toBe("checking_access");

      // Advance 11,000 ms (past attempt 1's 15s deadline, total 16s from start, 11s into attempt 2) -> still loading!
      fakeNowMs += 11_000;
      await vi.advanceTimersByTimeAsync(11_000);
      await flushAsync();
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(true);

      // Advance 1,000 ms (12s into attempt 2) -> succeeds!
      fakeNowMs += 1_000;
      await vi.advanceTimersByTimeAsync(1_000);
      const retryRes = await retryPromise;
      expect(retryRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(false);

      // Late error from superseded attempt 1 is silently ignored
      firstListDeferred.resolve(err({ code: "NETWORK_ERROR", message: "Stale failure" }));
      await flushAsync();
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().last_error).toBeNull();

      // Verify is_initial_pull_loading never flickered false before final synced transition
      const firstTrueIdx = loadingHistory.indexOf(true);
      const lastTrueIdx = loadingHistory.lastIndexOf(true);
      expect(firstTrueIdx).toBeGreaterThanOrEqual(0);
      expect(loadingHistory.slice(firstTrueIdx, lastTrueIdx + 1).every((v) => v === true)).toBe(
        true,
      );

      coordinator.dispose();
    });

    it("retryInitialSync() immediately aborts stalled pulling_household, releases lock, and starts fresh pull without re-running discovery", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const cloudGraph = makeGraphWithTasks([makeTask("t_pull_retry", "Pulled after retry")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Retry Pull Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", cloudGraph, { remote_revision: 1 }),
          },
        ],
      });

      let fakeNowMs = 1_000;
      let activeLocks = 0;
      let maxConcurrentLocks = 0;
      const listSpy = vi.spyOn(adapter, "listAuthorizedHouseholds");
      const firstPullDeferred =
        createDeferred<Awaited<ReturnType<FakeSyncAdapter["pullRemoteState"]>>>();
      const origPull = adapter.pullRemoteState.bind(adapter);
      const pullSpy = vi
        .spyOn(adapter, "pullRemoteState")
        .mockImplementationOnce(() => firstPullDeferred.promise)
        .mockImplementation(async (householdId) => {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 200);
          });
          return origPull(householdId);
        });

      const loadingHistory: boolean[] = [];
      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        nowMs: () => fakeNowMs,
        requestTimeoutMs: 15_000,
        lockProvider: async (_name, fn) => {
          activeLocks += 1;
          maxConcurrentLocks = Math.max(maxConcurrentLocks, activeLocks);
          try {
            const result = await fn();
            return { acquired: true, result };
          } finally {
            activeLocks -= 1;
          }
        },
      });
      coordinator.subscribe((snap) => {
        loadingHistory.push(snap.is_initial_pull_loading);
      });
      coordinator.start();

      await waitFor(() => coordinator.getSnapshot().activity_phase === "pulling_household");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(true);
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(pullSpy).toHaveBeenCalledTimes(1);

      // Advance 5,000 ms (attempt 1 still hung on pull) -> retryInitialSync()
      fakeNowMs += 5_000;
      await vi.advanceTimersByTimeAsync(5_000);
      const retryPromise = coordinator.retryInitialSync();

      // Must start attempt 2 pull immediately (without waiting out remaining 10,000 ms!) and NOT re-run discovery
      await waitFor(() => pullSpy.mock.calls.length === 2);
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(maxConcurrentLocks).toBe(1);
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(true);

      // Complete attempt 2 pull (200 ms)
      fakeNowMs += 200;
      await vi.advanceTimersByTimeAsync(200);
      const retryRes = await retryPromise;
      expect(retryRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(false);

      // Late rejection/error from superseded attempt 1 pull is silently ignored
      firstPullDeferred.resolve(err({ code: "NETWORK_ERROR", message: "Stale pull failure" }));
      await flushAsync();
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().last_error).toBeNull();

      // is_initial_pull_loading stayed continuously true until completion
      const firstTrueIdx = loadingHistory.indexOf(true);
      const lastTrueIdx = loadingHistory.lastIndexOf(true);
      expect(firstTrueIdx).toBeGreaterThanOrEqual(0);
      expect(loadingHistory.slice(firstTrueIdx, lastTrueIdx + 1).every((v) => v === true)).toBe(
        true,
      );

      // retryInitialSync when not initial-pull-loading is a safe no-op returning ok(undefined)
      const noopRes = await coordinator.retryInitialSync();
      expect(noopRes.ok).toBe(true);

      coordinator.dispose();
    });

    it("resets activity_phase and is_initial_pull_loading cleanly on signOut mid-pull and ignores stale completion", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const cloudGraph = makeGraphWithTasks([makeTask("t_1", "Stale task")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "SignOut Race Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", cloudGraph, { remote_revision: 1 }),
          },
        ],
      });

      const pullDeferred =
        createDeferred<Awaited<ReturnType<FakeSyncAdapter["pullRemoteState"]>>>();
      vi.spyOn(adapter, "pullRemoteState").mockImplementationOnce(() => pullDeferred.promise);

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();

      await waitFor(() => coordinator.getSnapshot().activity_phase === "pulling_household");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(true);

      const signOutRes = await coordinator.signOut();
      expect(signOutRes.ok).toBe(true);
      expect(coordinator.getSnapshot().status).toBe("local_only");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(false);

      // Late completion of superseded pull does not mutate state or leave is_initial_pull_loading true
      pullDeferred.resolve(ok(makeRemoteDoc("hh_1", cloudGraph, { remote_revision: 1 })));
      await flushAsync();
      expect(coordinator.getSnapshot().status).toBe("local_only");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(false);

      coordinator.dispose();
    });

    it("handles non-cancelled signIn rejection, unconfigured/disposed retryInitialSync guards, and terminal resets for access_pending and household_select", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const unconfigured = new SyncCoordinator({
        storage,
        syncAdapter: new FakeSyncAdapter({ configured: false }),
      });
      const unconfiguredRetry = await unconfigured.retryInitialSync();
      expect(unconfiguredRetry.ok).toBe(false);
      if (!unconfiguredRetry.ok) {
        expect(unconfiguredRetry.error.code).toBe("NOT_CONFIGURED");
      }
      unconfigured.dispose();

      // Non-cancelled signIn rejection resets to local_only / idle with AUTH_FAILED
      const adapter = new FakeSyncAdapter({
        initialUser: null,
        households: [],
      });
      vi.spyOn(adapter, "signIn").mockRejectedValueOnce(new Error("Auth provider unavailable"));
      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
      });
      coordinator.start();

      const rejectedRes = await coordinator.signIn();
      expect(rejectedRes.ok).toBe(false);
      if (!rejectedRes.ok) {
        expect(rejectedRes.error.code).toBe("AUTH_FAILED");
      }
      expect(coordinator.getSnapshot().status).toBe("local_only");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(false);

      // 0 households -> access_pending resets activity_phase & is_initial_pull_loading
      adapter.setNextSignInOutcome(ok(MEMBER_A));
      await coordinator.signIn();
      expect(coordinator.getSnapshot().status).toBe("access_pending");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(false);

      // 2 households -> household_select resets activity_phase & is_initial_pull_loading
      adapter.setHousehold({ household_id: "hh_1", name: "Home 1", member_uids: [MEMBER_A.uid] });
      adapter.setHousehold({ household_id: "hh_2", name: "Home 2", member_uids: [MEMBER_A.uid] });
      await coordinator.checkAccessAgain();
      expect(coordinator.getSnapshot().status).toBe("household_select");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(false);

      coordinator.dispose();
      const disposedRetry = await coordinator.retryInitialSync();
      expect(disposedRetry.ok).toBe(false);
    });

    it("Finding 1: exits active initial-load state cleanly when cross-tab lock returns acquired: false during initial discovery or retryInitialSync", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const cloudGraph = makeGraphWithTasks([makeTask("t_lock", "Lock recovery task")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Lock Contention Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", cloudGraph, { remote_revision: 1 }),
          },
        ],
      });

      let lockBusy = true;
      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        retryBackoffMs: [5_000],
        lockProvider: async (_name, fn) => {
          if (lockBusy) {
            return { acquired: false };
          }
          const result = await fn();
          return { acquired: true, result };
        },
      });
      coordinator.start();

      // Discovery completes -> activateHousehold -> runSyncPass fails to acquire lock -> must NOT stay stuck!
      await waitUntilSettled(coordinator);
      expect(coordinator.getSnapshot().status).toBe("offline_pending");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      expect(coordinator.getSnapshot().is_initial_pull_loading).toBe(false);
      expect(coordinator.getSnapshot().last_error?.code).toBe("NETWORK_ERROR");

      // Once lock frees and retry backoff fires, sync recovers cleanly
      lockBusy = false;
      await vi.advanceTimersByTimeAsync(5_000);
      await waitUntilSettled(coordinator);
      expect(coordinator.getSnapshot().status).toBe("synced");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      coordinator.dispose();

      // Also test lock contention during retryInitialSync() after active_household is confirmed
      const storage2 = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      let retryLockBusy = false;
      const pullDeferred =
        createDeferred<Awaited<ReturnType<FakeSyncAdapter["pullRemoteState"]>>>();
      vi.spyOn(adapter, "pullRemoteState").mockImplementationOnce(() => pullDeferred.promise);

      const coordinator2 = new SyncCoordinator({
        storage: storage2,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        lockProvider: async (_name, fn) => {
          if (retryLockBusy) {
            return { acquired: false };
          }
          const result = await fn();
          return { acquired: true, result };
        },
      });
      coordinator2.start();
      await waitFor(() => coordinator2.getSnapshot().activity_phase === "pulling_household");
      expect(coordinator2.getSnapshot().is_initial_pull_loading).toBe(true);

      // Lock becomes held by another tab right as user clicks Try Again
      retryLockBusy = true;
      const retryRes = await coordinator2.retryInitialSync();
      expect(retryRes.ok).toBe(false);
      if (!retryRes.ok) {
        expect(retryRes.error.code).toBe("NETWORK_ERROR");
      }
      expect(coordinator2.getSnapshot().status).toBe("offline_pending");
      expect(coordinator2.getSnapshot().activity_phase).toBe("idle");
      expect(coordinator2.getSnapshot().is_initial_pull_loading).toBe(false);

      coordinator2.dispose();
    });

    it("Finding 2: resets status and activity_phase cleanly when REMOTE_CONFLICT re-entry refresh pull fails in push_local and resolveWithLocal", async () => {
      const storage = createCasaOpsMemoryStorage({ clock: () => BASE_TIME });
      const baseGraph = makeGraphWithTasks([makeTask("t_base", "Base task")]);
      const adapter = new FakeSyncAdapter({
        initialUser: MEMBER_A,
        households: [
          {
            household_id: "hh_1",
            name: "Conflict Refresh Home",
            member_uids: [MEMBER_A.uid],
            document: makeRemoteDoc("hh_1", baseGraph, { remote_revision: 1 }),
          },
        ],
      });

      const coordinator = new SyncCoordinator({
        storage,
        syncAdapter: adapter,
        clock: () => BASE_TIME,
        debounceMs: 5_000,
      });
      coordinator.start();
      await waitUntilSettled(coordinator);
      expect(coordinator.getSnapshot().status).toBe("synced");

      // 1. push_local receives REMOTE_CONFLICT, then refreshConflictState pull fails with NETWORK_ERROR
      await storage.save(
        makeEnvelope(
          makeGraphWithTasks([makeTask("t_base", "Base"), makeTask("t_local", "Local")]),
        ),
      );
      vi.spyOn(adapter, "pushRemoteState").mockResolvedValueOnce(
        err({
          code: "REMOTE_CONFLICT",
          message: "Remote changed.",
          remote_revision: 2,
          expected_remote_revision: 1,
        }),
      );
      const origPull = adapter.pullRemoteState.bind(adapter);
      let pullCount = 0;
      vi.spyOn(adapter, "pullRemoteState").mockImplementation(async (id) => {
        pullCount += 1;
        // 1st pull is normal executeSyncCore pull (returns rev 1); 2nd pull is refreshConflictState (fails!)
        if (pullCount === 2) {
          return err({ code: "NETWORK_ERROR", message: "Refresh pull failed." });
        }
        return origPull(id);
      });

      const syncRes = await coordinator.syncNow();
      expect(syncRes.ok).toBe(false);
      expect(coordinator.getSnapshot().status).toBe("offline_pending");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      expect(coordinator.getSnapshot().last_error?.code).toBe("NETWORK_ERROR");

      // 2. Now enter real conflict and trigger resolveWithLocal -> REMOTE_CONFLICT -> failing refresh pull
      vi.restoreAllMocks();
      adapter.setRemoteDocument(
        "hh_1",
        makeRemoteDoc("hh_1", makeGraphWithTasks([makeTask("t_remote", "Remote rev 2")]), {
          remote_revision: 2,
        }),
      );
      await waitFor(() => coordinator.getSnapshot().status === "conflict");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");

      vi.spyOn(adapter, "pushRemoteState").mockResolvedValueOnce(
        err({
          code: "REMOTE_CONFLICT",
          message: "Remote moved to rev 3.",
          remote_revision: 3,
          expected_remote_revision: 2,
        }),
      );
      const origPull2 = adapter.pullRemoteState.bind(adapter);
      let resolvePullCount = 0;
      vi.spyOn(adapter, "pullRemoteState").mockImplementation(async (id) => {
        resolvePullCount += 1;
        // 1st pull is initial refreshConflictState in resolveWithLocal; 2nd is re-entry refresh after REMOTE_CONFLICT
        if (resolvePullCount === 2) {
          return err({ code: "TIMEOUT", message: "Re-entry pull timed out." });
        }
        return origPull2(id);
      });

      const resolveRes = await coordinator.resolveWithLocal();
      expect(resolveRes.ok).toBe(false);
      expect(coordinator.getSnapshot().status).toBe("conflict");
      expect(coordinator.getSnapshot().activity_phase).toBe("idle");
      expect(coordinator.getSnapshot().last_error?.code).toBe("TIMEOUT");

      coordinator.dispose();
    });
  });
});

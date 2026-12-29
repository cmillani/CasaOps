import { describe, expect, it, vi } from "vitest";
import firestoreRulesText from "../../firestore.rules?raw";
import { createEmptyGraph } from "../domain/graph";
import type { SnapshotEnvelope } from "../domain/snapshot";
import { createSnapshotEnvelope } from "../domain/snapshot";
import { MAX_CLOUD_SYNC_BYTES } from "../domain/syncState";
import type { CasaOpsGraph } from "../domain/types";
import { sha256Hex } from "./checksum";
import type { FirebaseRuntimeOptions } from "./firebaseConfig";
import {
  createFirestoreSyncAdapter,
  type FirebaseAppHandle,
  type FirebaseAuthHandle,
  type FirebaseAuthUser,
  type FirebaseSdkModules,
  type FirestoreDocSnapshot,
  type FirestoreQueryDocSnapshot,
  type FirestoreTransaction,
} from "./firestoreSyncAdapter";
import firestoreSyncAdapterSource from "./firestoreSyncAdapter.ts?raw";
import type { PushRemoteInput, RemoteChangeNotification, SyncUser } from "./syncAdapter";

const VALID_CHECKSUM = "a".repeat(64);
const TIMESTAMP_1 = "2026-10-12T18:30:00.000Z";
const TIMESTAMP_2 = "2026-10-12T19:00:00.000Z";

const CONFIGURED_OPTIONS: FirebaseRuntimeOptions = {
  config: {
    apiKey: "test-api-key-synthetic",
    authDomain: "casaops-test.firebaseapp.com",
    projectId: "casaops-test",
    appId: "1:000000000000:web:0000000000000000",
  },
  emulatorHost: null,
};

function createPushInput(overrides: Partial<PushRemoteInput> = {}): PushRemoteInput {
  const graph = createEmptyGraph();
  const snapshot: SnapshotEnvelope<CasaOpsGraph> = createSnapshotEnvelope(graph, TIMESTAMP_1);
  return {
    household_id: "home",
    expected_remote_revision: 0,
    snapshot,
    payload_json: JSON.stringify(graph),
    payload_checksum: VALID_CHECKSUM,
    updated_at: TIMESTAMP_1,
    updated_by_uid: "uid_member_1",
    updated_by_label: "Alex",
    ...overrides,
  };
}

interface MockSdkHarness {
  readonly sdk: FirebaseSdkModules;
  readonly loadSdk: ReturnType<typeof vi.fn<() => Promise<FirebaseSdkModules>>>;
  readonly storedDocs: Map<string, Record<string, unknown>>;
  readonly households: Map<string, Record<string, unknown>>;
  readonly emitAuth: (user: FirebaseAuthUser | null) => void;
  readonly emitDocSnapshot: (householdId: string, snapshot: FirestoreDocSnapshot) => void;
  readonly emitDocError: (householdId: string, error: unknown) => void;
  readonly signInWithGooglePopup: ReturnType<
    typeof vi.fn<(auth: FirebaseAuthHandle) => Promise<FirebaseAuthUser>>
  >;
  readonly signOut: ReturnType<typeof vi.fn<(auth: FirebaseAuthHandle) => Promise<void>>>;
  readonly connectAuthEmulator: ReturnType<
    typeof vi.fn<(auth: FirebaseAuthHandle, url: string) => void>
  >;
  readonly connectFirestoreEmulator: ReturnType<
    typeof vi.fn<(db: unknown, host: string, port: number) => void>
  >;
  readonly lastWrittenData: () => Record<string, unknown> | undefined;
}

function createMockSdkHarness(): MockSdkHarness {
  const apps: FirebaseAppHandle[] = [];
  const storedDocs = new Map<string, Record<string, unknown>>();
  const households = new Map<string, Record<string, unknown>>();
  const authListeners = new Set<(user: FirebaseAuthUser | null) => void>();
  const docListeners = new Map<
    string,
    Set<{
      readonly onNext: (snapshot: FirestoreDocSnapshot) => void;
      readonly onError: (error: unknown) => void;
    }>
  >();
  let currentAuthUser: FirebaseAuthUser | null = null;
  let lastWritten: Record<string, unknown> | undefined;

  const authHandle: FirebaseAuthHandle = {
    get currentUser() {
      return currentAuthUser;
    },
  };

  const makeSnapshot = (householdId: string): FirestoreDocSnapshot => {
    const data = storedDocs.get(householdId);
    return {
      exists: () => data !== undefined,
      data: () => (data !== undefined ? { ...data } : undefined),
    };
  };

  const signInWithGooglePopup = vi.fn(async (_auth: FirebaseAuthHandle) => {
    const user: FirebaseAuthUser = {
      uid: "uid_member_1",
      displayName: "Alex",
      email: "alex@example.test",
    };
    currentAuthUser = user;
    for (const listener of authListeners) {
      listener(user);
    }
    return user;
  });

  const signOut = vi.fn(async (_auth: FirebaseAuthHandle) => {
    currentAuthUser = null;
    for (const listener of authListeners) {
      listener(null);
    }
  });

  const connectAuthEmulator = vi.fn((_auth: FirebaseAuthHandle, _url: string) => {});
  const connectFirestoreEmulator = vi.fn((_db: unknown, _host: string, _port: number) => {});

  const sdk: FirebaseSdkModules = {
    initializeApp: vi.fn((_config, name = "[DEFAULT]") => {
      const app: FirebaseAppHandle = { name };
      apps.push(app);
      return app;
    }),
    getApps: vi.fn(() => [...apps]),
    deleteApp: vi.fn(async (app) => {
      const idx = apps.findIndex((candidate) => candidate.name === app.name);
      if (idx >= 0) {
        apps.splice(idx, 1);
      }
    }),
    getAuth: vi.fn(() => authHandle),
    connectAuthEmulator,
    onAuthStateChanged: vi.fn((_auth, callback) => {
      authListeners.add(callback);
      callback(currentAuthUser);
      return () => {
        authListeners.delete(callback);
      };
    }),
    signInWithGooglePopup,
    signOut,
    getFirestore: vi.fn(() => ({ kind: "mock-firestore" })),
    connectFirestoreEmulator,
    listHouseholdDocs: vi.fn(async (_db, uid): Promise<readonly FirestoreQueryDocSnapshot[]> => {
      const result: FirestoreQueryDocSnapshot[] = [];
      for (const [id, data] of households.entries()) {
        const members = Array.isArray(data.member_uids) ? data.member_uids : [];
        if (members.includes(uid)) {
          result.push({ id, data: () => ({ ...data }) });
        }
      }
      return result;
    }),
    getHouseholdStateDocRef: vi.fn((_db, householdId) => householdId),
    getDoc: vi.fn(async (ref) => makeSnapshot(String(ref))),
    runTransaction: vi.fn(async (_db, updateFunction) => {
      const pendingWrites: Array<{ readonly key: string; readonly data: Record<string, unknown> }> =
        [];
      const tx: FirestoreTransaction = {
        get: async (ref) => makeSnapshot(String(ref)),
        set: (ref, data) => {
          pendingWrites.push({ key: String(ref), data: { ...data } });
        },
      };
      const result = await updateFunction(tx);
      for (const write of pendingWrites) {
        storedDocs.set(write.key, write.data);
        lastWritten = write.data;
      }
      return result;
    }),
    onSnapshot: vi.fn((ref, onNext, onError) => {
      const key = String(ref);
      let listeners = docListeners.get(key);
      if (listeners === undefined) {
        listeners = new Set();
        docListeners.set(key, listeners);
      }
      const entry = { onNext, onError };
      listeners.add(entry);
      return () => {
        listeners?.delete(entry);
      };
    }),
  };

  const loadSdk = vi.fn(async () => sdk);

  return {
    sdk,
    loadSdk,
    storedDocs,
    households,
    emitAuth: (user) => {
      currentAuthUser = user;
      for (const listener of authListeners) {
        listener(user);
      }
    },
    emitDocSnapshot: (householdId, snapshot) => {
      const listeners = docListeners.get(householdId);
      if (!listeners) {
        return;
      }
      for (const entry of listeners) {
        entry.onNext(snapshot);
      }
    },
    emitDocError: (householdId, error) => {
      const listeners = docListeners.get(householdId);
      if (!listeners) {
        return;
      }
      for (const entry of listeners) {
        entry.onError(error);
      }
    },
    signInWithGooglePopup,
    signOut,
    connectAuthEmulator,
    connectFirestoreEmulator,
    lastWrittenData: () => lastWritten,
  };
}

describe("FirestoreSyncAdapter", () => {
  it("AC-1: never loads Firebase SDK when unconfigured and returns NOT_CONFIGURED", async () => {
    const harness = createMockSdkHarness();
    const adapter = createFirestoreSyncAdapter({
      runtimeOptions: { config: null, emulatorHost: null },
      sdkLoader: harness.loadSdk,
    });

    expect(adapter.provider_id).toBe("firestore");
    expect(adapter.isConfigured()).toBe(false);

    const authCb = vi.fn();
    const unsubAuth = adapter.subscribeAuth(authCb);
    expect(authCb).not.toHaveBeenCalled();
    unsubAuth();

    const remoteCb = vi.fn();
    const unsubRemote = adapter.subscribeRemoteState("home", remoteCb);
    expect(remoteCb).not.toHaveBeenCalled();
    unsubRemote();

    const results = await Promise.all([
      adapter.signIn(),
      adapter.signOut(),
      adapter.listAuthorizedHouseholds("uid_member_1"),
      adapter.pullRemoteState("home"),
      adapter.pushRemoteState(createPushInput()),
    ]);

    for (const res of results) {
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("NOT_CONFIGURED");
      }
    }
    expect(harness.loadSdk).not.toHaveBeenCalled();
  });

  it("connects auth and firestore emulators when emulatorHost is configured", async () => {
    const harness = createMockSdkHarness();
    const adapter = createFirestoreSyncAdapter({
      runtimeOptions: {
        ...CONFIGURED_OPTIONS,
        emulatorHost: "127.0.0.1",
      },
      sdkLoader: harness.loadSdk,
    });

    expect(adapter.isConfigured()).toBe(true);
    await adapter.signIn();

    expect(harness.loadSdk).toHaveBeenCalledTimes(1);
    expect(harness.connectAuthEmulator).toHaveBeenCalledWith(
      expect.anything(),
      "http://127.0.0.1:9099",
    );
    expect(harness.connectFirestoreEmulator).toHaveBeenCalledWith(
      expect.anything(),
      "127.0.0.1",
      8080,
    );
  });

  it("AC-9: invokes signInWithPopup directly and maps popup/auth/network errors cleanly", async () => {
    const harness = createMockSdkHarness();
    const adapter = createFirestoreSyncAdapter({
      runtimeOptions: CONFIGURED_OPTIONS,
      sdkLoader: harness.loadSdk,
    });

    const signedIn = await adapter.signIn();
    expect(harness.signInWithGooglePopup).toHaveBeenCalledTimes(1);
    expect(signedIn).toEqual({
      ok: true,
      value: {
        uid: "uid_member_1",
        display_name: "Alex",
        email: "alex@example.test",
      },
    });

    const cases: ReadonlyArray<{ readonly firebaseCode: string; readonly expectedCode: string }> = [
      { firebaseCode: "auth/popup-blocked", expectedCode: "AUTH_POPUP_BLOCKED" },
      { firebaseCode: "auth/popup-closed-by-user", expectedCode: "AUTH_CANCELLED" },
      { firebaseCode: "auth/cancelled-popup-request", expectedCode: "AUTH_CANCELLED" },
      { firebaseCode: "auth/network-request-failed", expectedCode: "NETWORK_ERROR" },
      { firebaseCode: "permission-denied", expectedCode: "PERMISSION_DENIED" },
      { firebaseCode: "unavailable", expectedCode: "NETWORK_ERROR" },
      { firebaseCode: "auth/internal-error", expectedCode: "AUTH_FAILED" },
    ];

    for (const testCase of cases) {
      harness.signInWithGooglePopup.mockRejectedValueOnce({ code: testCase.firebaseCode });
      const res = await adapter.signIn();
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe(testCase.expectedCode);
      }
    }

    const signedOut = await adapter.signOut();
    expect(signedOut.ok).toBe(true);
    expect(harness.signOut).toHaveBeenCalledTimes(1);
  });

  it("lists authorized households and pulls empty or populated remote state", async () => {
    const harness = createMockSdkHarness();
    harness.households.set("home", {
      name: "North House",
      member_uids: ["uid_member_1", "uid_member_2"],
    });
    harness.households.set("other", {
      name: "Other House",
      member_uids: ["uid_member_9"],
    });

    const adapter = createFirestoreSyncAdapter({
      runtimeOptions: CONFIGURED_OPTIONS,
      sdkLoader: harness.loadSdk,
    });

    const listed = await adapter.listAuthorizedHouseholds("uid_member_1");
    expect(listed).toEqual({
      ok: true,
      value: [{ household_id: "home", name: "North House", member_count: 2 }],
    });

    const emptyPull = await adapter.pullRemoteState("home");
    expect(emptyPull.ok).toBe(true);
    if (emptyPull.ok) {
      expect(emptyPull.value.exists).toBe(false);
      expect(emptyPull.value.remote_revision).toBe(0);
    }

    const graph = createEmptyGraph();
    harness.storedDocs.set("home", {
      schema_version: 1,
      revision: 4,
      exported_at: TIMESTAMP_1,
      payload_checksum: VALID_CHECKSUM,
      payload_json: JSON.stringify(graph),
      updated_at: TIMESTAMP_1,
      updated_by_uid: "uid_member_1",
      updated_by_label: "Alex",
    });

    const populatedPull = await adapter.pullRemoteState("home");
    expect(populatedPull.ok).toBe(true);
    if (populatedPull.ok) {
      expect(populatedPull.value.exists).toBe(true);
      expect(populatedPull.value.remote_revision).toBe(4);
      expect(populatedPull.value.schema_version).toBe(1);
      expect(populatedPull.value.raw_payload).toEqual(graph);
    }

    // Malformed payload_json returns INVALID_REMOTE_SNAPSHOT
    harness.storedDocs.set("home", {
      schema_version: 1,
      revision: 5,
      exported_at: TIMESTAMP_1,
      payload_checksum: VALID_CHECKSUM,
      payload_json: "{not valid json",
      updated_at: TIMESTAMP_1,
      updated_by_uid: "uid_member_1",
      updated_by_label: "Alex",
    });
    const malformedPull = await adapter.pullRemoteState("home");
    expect(malformedPull.ok).toBe(false);
    if (!malformedPull.ok) {
      expect(malformedPull.error.code).toBe("INVALID_REMOTE_SNAPSHOT");
    }

    // Missing payload_json returns INVALID_REMOTE_SNAPSHOT
    harness.storedDocs.set("home", {
      schema_version: 1,
      revision: 6,
    });
    const missingPayloadPull = await adapter.pullRemoteState("home");
    expect(missingPayloadPull.ok).toBe(false);
    if (!missingPayloadPull.ok) {
      expect(missingPayloadPull.error.code).toBe("INVALID_REMOTE_SNAPSHOT");
    }

    // Missing or non-positive revision / schema_version returns INVALID_REMOTE_SNAPSHOT
    const malformedMetadataDocs: readonly Record<string, unknown>[] = [
      { schema_version: 1, payload_json: JSON.stringify(graph) },
      { schema_version: 1, revision: 0, payload_json: JSON.stringify(graph) },
      { schema_version: 1, revision: -2, payload_json: JSON.stringify(graph) },
      { revision: 2, payload_json: JSON.stringify(graph) },
      { schema_version: 0, revision: 2, payload_json: JSON.stringify(graph) },
    ];
    for (const badDoc of malformedMetadataDocs) {
      harness.storedDocs.set("home", badDoc);
      const res = await adapter.pullRemoteState("home");
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_REMOTE_SNAPSHOT");
      }
    }
  });

  it("AC-4 & AC-6: enforces transactional revision checks, schema downgrade defense, size limit, malformed remote rejection, and exact 8 fields", async () => {
    const harness = createMockSdkHarness();
    const adapter = createFirestoreSyncAdapter({
      runtimeOptions: CONFIGURED_OPTIONS,
      sdkLoader: harness.loadSdk,
    });

    // Create rev 1 from empty (expected 0)
    const createRes = await adapter.pushRemoteState(
      createPushInput({
        expected_remote_revision: 0,
        updated_by_label: "  Alex\x00\n  ",
      }),
    );
    expect(createRes).toEqual({
      ok: true,
      value: { remote_revision: 1, updated_at: TIMESTAMP_1 },
    });

    const written = harness.lastWrittenData();
    expect(written).toBeDefined();
    expect(Object.keys(written ?? {}).sort()).toEqual([
      "exported_at",
      "payload_checksum",
      "payload_json",
      "revision",
      "schema_version",
      "updated_at",
      "updated_by_label",
      "updated_by_uid",
    ]);
    expect(written?.revision).toBe(1);
    expect(written?.updated_by_label).toBe("Alex");

    // Expected 0 when doc exists -> REMOTE_CONFLICT
    const createConflict = await adapter.pushRemoteState(
      createPushInput({ expected_remote_revision: 0 }),
    );
    expect(createConflict.ok).toBe(false);
    if (!createConflict.ok) {
      expect(createConflict.error.code).toBe("REMOTE_CONFLICT");
      expect(createConflict.error.remote_revision).toBe(1);
      expect(createConflict.error.expected_remote_revision).toBe(0);
    }

    // Expected 2 when doc is at rev 1 -> REMOTE_CONFLICT
    const mismatchConflict = await adapter.pushRemoteState(
      createPushInput({ expected_remote_revision: 2 }),
    );
    expect(mismatchConflict.ok).toBe(false);
    if (!mismatchConflict.ok) {
      expect(mismatchConflict.error.code).toBe("REMOTE_CONFLICT");
      expect(mismatchConflict.error.remote_revision).toBe(1);
      expect(mismatchConflict.error.expected_remote_revision).toBe(2);
    }

    // Simulate remote upgraded to schema_version 2 at rev 1
    harness.storedDocs.set("home", {
      ...(written ?? {}),
      schema_version: 2,
      revision: 1,
    });

    const downgrade = await adapter.pushRemoteState(
      createPushInput({
        expected_remote_revision: 1,
        snapshot: {
          schema_version: 1,
          exported_at: TIMESTAMP_2,
          payload: createEmptyGraph(),
        },
      }),
    );
    expect(downgrade.ok).toBe(false);
    if (!downgrade.ok) {
      expect(downgrade.error.code).toBe("SCHEMA_DOWNGRADE_BLOCKED");
      expect(downgrade.error.found_version).toBe(2);
      expect(downgrade.error.supported_version).toBe(1);
    }

    // Malformed existing remote doc (missing/invalid revision or schema_version) -> INVALID_REMOTE_SNAPSHOT
    harness.storedDocs.set("home", {
      ...(written ?? {}),
      revision: 0,
    });
    const malformedExistingPush = await adapter.pushRemoteState(
      createPushInput({ expected_remote_revision: 0 }),
    );
    expect(malformedExistingPush.ok).toBe(false);
    if (!malformedExistingPush.ok) {
      expect(malformedExistingPush.error.code).toBe("INVALID_REMOTE_SNAPSHOT");
    }

    harness.storedDocs.set("home", {
      ...(written ?? {}),
      schema_version: 0,
      revision: 1,
    });
    const malformedSchemaPush = await adapter.pushRemoteState(
      createPushInput({ expected_remote_revision: 1 }),
    );
    expect(malformedSchemaPush.ok).toBe(false);
    if (!malformedSchemaPush.ok) {
      expect(malformedSchemaPush.error.code).toBe("INVALID_REMOTE_SNAPSHOT");
    }

    // Oversized UTF-8 payload rejected before transaction
    const oversizedPayload = JSON.stringify({ text: "é".repeat(450_001) });
    expect(oversizedPayload.length).toBeLessThan(MAX_CLOUD_SYNC_BYTES);
    const oversized = await adapter.pushRemoteState(
      createPushInput({
        expected_remote_revision: 1,
        snapshot: {
          schema_version: 2,
          exported_at: TIMESTAMP_2,
          payload: createEmptyGraph(),
        },
        payload_json: oversizedPayload,
      }),
    );
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) {
      expect(oversized.error.code).toBe("PAYLOAD_TOO_LARGE_FOR_SYNC");
    }
  });

  it("AC-9: subscribes to auth changes, calls signInWithPopup synchronously when warmed, and maps onSnapshot updates, deletes, malformed docs, and errors", async () => {
    const harness = createMockSdkHarness();
    const adapter = createFirestoreSyncAdapter({
      runtimeOptions: CONFIGURED_OPTIONS,
      sdkLoader: harness.loadSdk,
    });

    const authEvents: Array<SyncUser | null> = [];
    const unsubAuth = adapter.subscribeAuth((user) => {
      authEvents.push(user);
    });

    const remoteEvents: RemoteChangeNotification[] = [];
    const unsubRemote = adapter.subscribeRemoteState("home", (event) => {
      remoteEvents.push(event);
    });

    await vi.waitFor(() => {
      expect(authEvents.length).toBe(1);
    });

    // Once warmed by subscribeAuth, signIn invokes signInWithGooglePopup synchronously on the click tick
    const signInPromise = adapter.signIn();
    expect(harness.signInWithGooglePopup).toHaveBeenCalledTimes(1);
    const signInResult = await signInPromise;
    expect(signInResult.ok).toBe(true);

    harness.emitDocSnapshot("home", {
      exists: () => true,
      data: () => ({ schema_version: 1, revision: 3, payload_checksum: VALID_CHECKSUM }),
    });
    harness.emitDocSnapshot("home", {
      exists: () => true,
      data: () => ({ schema_version: 1, revision: 0, payload_checksum: VALID_CHECKSUM }),
    });
    harness.emitDocSnapshot("home", {
      exists: () => true,
      data: () => ({ revision: 4, payload_checksum: VALID_CHECKSUM }),
    });
    harness.emitDocSnapshot("home", {
      exists: () => false,
      data: () => undefined,
    });
    // Consecutive missing snapshot should not duplicate REMOTE_DELETED
    harness.emitDocSnapshot("home", {
      exists: () => false,
      data: () => undefined,
    });
    harness.emitDocError("home", { code: "permission-denied", message: "Denied" });

    expect(authEvents).toEqual([
      null,
      { uid: "uid_member_1", display_name: "Alex", email: "alex@example.test" },
    ]);
    expect(remoteEvents).toEqual([
      { type: "REMOTE_UPDATED", remote_revision: 3, payload_checksum: VALID_CHECKSUM },
      {
        type: "SUBSCRIPTION_ERROR",
        error: expect.objectContaining({ code: "INVALID_REMOTE_SNAPSHOT" }),
      },
      {
        type: "SUBSCRIPTION_ERROR",
        error: expect.objectContaining({ code: "INVALID_REMOTE_SNAPSHOT" }),
      },
      { type: "REMOTE_DELETED" },
      {
        type: "SUBSCRIPTION_ERROR",
        error: expect.objectContaining({ code: "PERMISSION_DENIED" }),
      },
    ]);

    unsubAuth();
    unsubRemote();
    adapter.dispose();
  });

  it("AC-11: canonical firestore.rules enforces required security clauses and contains zero personal data", () => {
    expect(firestoreRulesText).toContain("rules_version = '2';");
    expect(firestoreRulesText).toContain("allow read, write: if false;");
    expect(firestoreRulesText).toContain("data.payload_json.toUtf8().size() <= 900000");
    expect(firestoreRulesText).toContain("data.updated_by_uid == request.auth.uid");
    expect(firestoreRulesText).toContain("request.resource.data.revision == 1");
    expect(firestoreRulesText).toContain(
      "request.resource.data.revision == resource.data.revision + 1",
    );
    expect(firestoreRulesText).toContain(
      "request.resource.data.schema_version >= resource.data.schema_version",
    );
    expect(firestoreRulesText).toContain("allow list, delete: if false;");
    expect(firestoreRulesText).toContain("allow create, update, delete: if false;");

    // Privacy hygiene: zero email addresses or hardcoded personal UIDs
    expect(firestoreRulesText).not.toMatch(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    expect(firestoreRulesText).not.toMatch(/uid_member|firebaseapp\.com/);
  });

  it("AC-18: strips top-level media before byte-budget calculation and Firestore push and contains zero Firebase Storage/Functions code", async () => {
    const harness = createMockSdkHarness();
    const adapter = createFirestoreSyncAdapter({
      runtimeOptions: CONFIGURED_OPTIONS,
      sdkLoader: harness.loadSdk,
    });

    const graph = createEmptyGraph();
    const hugeBase64 = "B".repeat(MAX_CLOUD_SYNC_BYTES + 100_000);
    const snapshotWithMedia: SnapshotEnvelope<CasaOpsGraph> = createSnapshotEnvelope(
      graph,
      TIMESTAMP_1,
      {
        "media-floor-1": {
          mime: "image/png",
          sha256: "f".repeat(64),
          data_base64: hugeBase64,
        },
      },
    );

    // Case 1: snapshot carries top-level media while payload_json is graph JSON -> succeeds and never writes media
    const pushRes1 = await adapter.pushRemoteState(
      createPushInput({
        snapshot: snapshotWithMedia,
        payload_json: JSON.stringify(graph),
        expected_remote_revision: 0,
      }),
    );
    expect(pushRes1.ok).toBe(true);
    const written1 = harness.lastWrittenData();
    expect(written1).toBeDefined();
    expect("media" in (written1 ?? {})).toBe(false);
    expect(String(written1?.payload_json ?? "")).not.toContain(hugeBase64);

    // Case 2: even if a caller accidentally passes a top-level `media` key inside payload_json,
    // it is stripped before byte-budget enforcement and Firestore write, and payload_checksum is
    // recomputed over the stripped payload_json while copying keys prototype-safely.
    const payloadWithEmbeddedMedia = JSON.stringify({
      ...graph,
      media: {
        "media-floor-1": {
          mime: "image/png",
          sha256: "f".repeat(64),
          data_base64: hugeBase64,
        },
      },
    }).replace("{", '{"__proto__":{"polluted":true},');
    const pushRes2 = await adapter.pushRemoteState(
      createPushInput({
        snapshot: snapshotWithMedia,
        payload_json: payloadWithEmbeddedMedia,
        payload_checksum: VALID_CHECKSUM,
        expected_remote_revision: 1,
      }),
    );
    expect(pushRes2.ok).toBe(true);
    const written2 = harness.lastWrittenData();
    expect(written2).toBeDefined();
    expect("media" in (written2 ?? {})).toBe(false);
    expect(String(written2?.payload_json ?? "")).not.toContain(hugeBase64);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const expectedRecomputedChecksum = await sha256Hex(String(written2?.payload_json ?? ""));
    expect(written2?.payload_checksum).toBe(expectedRecomputedChecksum);
    expect(written2?.payload_checksum).not.toBe(VALID_CHECKSUM);
    expect(Object.keys(written2 ?? {}).sort()).toEqual([
      "exported_at",
      "payload_checksum",
      "payload_json",
      "revision",
      "schema_version",
      "updated_at",
      "updated_by_label",
      "updated_by_uid",
    ]);

    // Phase 2 gate: zero Firebase Storage or Cloud Functions code
    expect(firestoreSyncAdapterSource).not.toMatch(/firebase\/storage|firebase\/functions/);

    adapter.dispose();
  });
});

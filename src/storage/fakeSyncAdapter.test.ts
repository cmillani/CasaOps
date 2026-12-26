import { describe, expect, it, vi } from "vitest";
import { createEmptyGraph } from "../domain/graph";
import { err, ok } from "../domain/result";
import type { SnapshotEnvelope } from "../domain/snapshot";
import { createSnapshotEnvelope } from "../domain/snapshot";
import { MAX_CLOUD_SYNC_BYTES } from "../domain/syncState";
import type { CasaOpsGraph } from "../domain/types";
import { FakeSyncAdapter } from "./fakeSyncAdapter";
import type { PushRemoteInput, RemoteChangeNotification, SyncUser } from "./syncAdapter";

const VALID_CHECKSUM = "a".repeat(64);
const ALT_CHECKSUM = "b".repeat(64);
const TIMESTAMP_1 = "2026-10-12T18:30:00.000Z";
const TIMESTAMP_2 = "2026-10-12T19:00:00.000Z";

const USER_ALEX: SyncUser = {
  uid: "uid_member_1",
  display_name: "Alex",
  email: "alex@example.test",
};

const USER_SAM: SyncUser = {
  uid: "uid_member_2",
  display_name: "Sam",
  email: "sam@example.test",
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
    updated_by_uid: USER_ALEX.uid,
    updated_by_label: "Alex",
    ...overrides,
  };
}

describe("FakeSyncAdapter", () => {
  it("behaves as unconfigured when configured=false", async () => {
    const adapter = new FakeSyncAdapter({ configured: false });
    expect(adapter.provider_id).toBe("fake");
    expect(adapter.isConfigured()).toBe(false);

    const authListener = vi.fn();
    const unsubAuth = adapter.subscribeAuth(authListener);
    expect(authListener).not.toHaveBeenCalled();
    unsubAuth();

    const remoteListener = vi.fn();
    const unsubRemote = adapter.subscribeRemoteState("home", remoteListener);
    unsubRemote();

    expect((await adapter.signIn()).ok).toBe(false);
    expect((await adapter.signOut()).ok).toBe(false);
    expect((await adapter.listAuthorizedHouseholds(USER_ALEX.uid)).ok).toBe(false);
    expect((await adapter.pullRemoteState("home")).ok).toBe(false);
    expect((await adapter.pushRemoteState(createPushInput())).ok).toBe(false);
  });

  it("manages auth subscription, signIn outcomes, setSignedInUser, and signOut", async () => {
    const adapter = new FakeSyncAdapter({ initialUser: null });
    const observed: Array<SyncUser | null> = [];
    const unsubscribe = adapter.subscribeAuth((user) => {
      observed.push(user);
    });

    expect(observed).toEqual([null]);

    adapter.setNextSignInOutcome(err({ code: "AUTH_POPUP_BLOCKED", message: "Popup blocked" }));
    const blocked = await adapter.signIn();
    expect(blocked).toEqual(err({ code: "AUTH_POPUP_BLOCKED", message: "Popup blocked" }));

    adapter.setNextSignInOutcome(ok(USER_ALEX));
    const signedIn = await adapter.signIn();
    expect(signedIn).toEqual(ok(USER_ALEX));

    adapter.setSignedInUser(USER_SAM);
    const signedOut = await adapter.signOut();
    expect(signedOut).toEqual(ok(undefined));

    unsubscribe();
    adapter.setSignedInUser(USER_ALEX);

    expect(observed).toEqual([null, USER_ALEX, USER_SAM, null]);
  });

  it("filters authorized households by allowlisted member_uids", async () => {
    const adapter = new FakeSyncAdapter({
      initialUser: USER_ALEX,
      households: [
        { household_id: "home", name: "North House", member_uids: [USER_ALEX.uid, USER_SAM.uid] },
        { household_id: "cabin", name: "Lake Cabin", member_uids: [USER_SAM.uid] },
      ],
    });

    const listed = await adapter.listAuthorizedHouseholds(USER_ALEX.uid);
    expect(listed).toEqual(ok([{ household_id: "home", name: "North House", member_count: 2 }]));

    const deniedOtherUid = await adapter.listAuthorizedHouseholds(USER_SAM.uid);
    expect(deniedOtherUid.ok).toBe(false);
    if (!deniedOtherUid.ok) {
      expect(deniedOtherUid.error.code).toBe("PERMISSION_DENIED");
    }

    const deniedPull = await adapter.pullRemoteState("cabin");
    expect(deniedPull.ok).toBe(false);
    if (!deniedPull.ok) {
      expect(deniedPull.error.code).toBe("PERMISSION_DENIED");
    }
  });

  it("supports initial pull, transactional push, conflict detection, label sanitization, and subscriber notifications", async () => {
    const adapter = new FakeSyncAdapter({
      initialUser: USER_ALEX,
      households: [{ household_id: "home", name: "North House", member_uids: [USER_ALEX.uid] }],
      clock: () => TIMESTAMP_1,
    });

    const events: RemoteChangeNotification[] = [];
    const unsubscribe = adapter.subscribeRemoteState("home", (event) => {
      events.push(event);
    });

    const initialPull = await adapter.pullRemoteState("home");
    expect(initialPull.ok).toBe(true);
    if (initialPull.ok) {
      expect(initialPull.value.exists).toBe(false);
      expect(initialPull.value.remote_revision).toBe(0);
    }

    // Create rev 1 with unsanitized actor label
    const firstPush = await adapter.pushRemoteState(
      createPushInput({
        expected_remote_revision: 0,
        updated_by_label: "  Alex\n\t\x07  ",
      }),
    );
    expect(firstPush).toEqual(ok({ remote_revision: 1, updated_at: TIMESTAMP_1 }));

    const storedDoc = adapter.getRemoteDocument("home");
    expect(storedDoc?.remote_revision).toBe(1);
    expect(storedDoc?.updated_by_label).toBe("Alex");

    // Conflicting create (expected 0 when rev 1 exists)
    const createConflict = await adapter.pushRemoteState(
      createPushInput({ expected_remote_revision: 0 }),
    );
    expect(createConflict.ok).toBe(false);
    if (!createConflict.ok) {
      expect(createConflict.error.code).toBe("REMOTE_CONFLICT");
      expect(createConflict.error.remote_revision).toBe(1);
      expect(createConflict.error.expected_remote_revision).toBe(0);
    }

    // Update rev 1 -> 2
    const secondPush = await adapter.pushRemoteState(
      createPushInput({
        expected_remote_revision: 1,
        payload_checksum: ALT_CHECKSUM,
        updated_at: TIMESTAMP_2,
      }),
    );
    expect(secondPush).toEqual(ok({ remote_revision: 2, updated_at: TIMESTAMP_2 }));

    // Stale update (expected 1 when rev 2 exists)
    const staleConflict = await adapter.pushRemoteState(
      createPushInput({ expected_remote_revision: 1 }),
    );
    expect(staleConflict.ok).toBe(false);
    if (!staleConflict.ok) {
      expect(staleConflict.error.code).toBe("REMOTE_CONFLICT");
      expect(staleConflict.error.remote_revision).toBe(2);
      expect(staleConflict.error.expected_remote_revision).toBe(1);
    }

    // Delete & subscription error helpers
    adapter.deleteRemoteDocument("home");
    expect(adapter.getRemoteDocument("home")).toBeNull();

    adapter.emitSubscriptionError("home", {
      code: "NETWORK_ERROR",
      message: "Lost connection",
    });

    expect(events).toEqual([
      { type: "REMOTE_UPDATED", remote_revision: 1, payload_checksum: VALID_CHECKSUM },
      { type: "REMOTE_UPDATED", remote_revision: 2, payload_checksum: ALT_CHECKSUM },
      { type: "REMOTE_DELETED" },
      {
        type: "SUBSCRIPTION_ERROR",
        error: { code: "NETWORK_ERROR", message: "Lost connection" },
      },
    ]);

    unsubscribe();
    adapter.dispose();
  });

  it("blocks schema version downgrade, oversized UTF-8 payload, and UID spoofing", async () => {
    const adapter = new FakeSyncAdapter({
      initialUser: USER_ALEX,
      households: [{ household_id: "home", name: "North House", member_uids: [USER_ALEX.uid] }],
    });

    adapter.setRemoteDocument("home", {
      household_id: "home",
      exists: true,
      remote_revision: 3,
      schema_version: 2,
      exported_at: TIMESTAMP_1,
      payload_checksum: VALID_CHECKSUM,
      raw_payload: createEmptyGraph(),
      updated_at: TIMESTAMP_1,
      updated_by_uid: USER_ALEX.uid,
      updated_by_label: "Alex",
    });

    const downgrade = await adapter.pushRemoteState(
      createPushInput({
        expected_remote_revision: 3,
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

    // Multi-byte UTF-8 string whose character length < 900_000 but UTF-8 byte size > 900_000
    const oversizedUtf8Json = JSON.stringify({ note: "é".repeat(450_001) });
    expect(oversizedUtf8Json.length).toBeLessThan(MAX_CLOUD_SYNC_BYTES);
    const oversized = await adapter.pushRemoteState(
      createPushInput({
        expected_remote_revision: 3,
        snapshot: {
          schema_version: 2,
          exported_at: TIMESTAMP_2,
          payload: createEmptyGraph(),
        },
        payload_json: oversizedUtf8Json,
      }),
    );
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) {
      expect(oversized.error.code).toBe("PAYLOAD_TOO_LARGE_FOR_SYNC");
      expect(oversized.error.byte_size).toBeGreaterThan(MAX_CLOUD_SYNC_BYTES);
      expect(oversized.error.max_bytes).toBe(MAX_CLOUD_SYNC_BYTES);
    }

    const spoofed = await adapter.pushRemoteState(
      createPushInput({
        expected_remote_revision: 3,
        updated_by_uid: USER_SAM.uid,
      }),
    );
    expect(spoofed.ok).toBe(false);
    if (!spoofed.ok) {
      expect(spoofed.error.code).toBe("PERMISSION_DENIED");
    }

    const malformedJsonPush = await adapter.pushRemoteState(
      createPushInput({
        expected_remote_revision: 3,
        snapshot: {
          schema_version: 2,
          exported_at: TIMESTAMP_2,
          payload: createEmptyGraph(),
        },
        payload_json: "{not json",
      }),
    );
    expect(malformedJsonPush.ok).toBe(false);
    if (!malformedJsonPush.ok) {
      expect(malformedJsonPush.error.code).toBe("INVALID_REMOTE_SNAPSHOT");
    }
  });

  it("supports injected errors, clearing errors, dynamic household updates, and simulated network delay", async () => {
    const adapter = new FakeSyncAdapter({
      initialUser: USER_ALEX,
    });
    adapter.setHousehold({
      household_id: "home",
      name: "North House",
      member_uids: [USER_ALEX.uid],
    });
    adapter.setNetworkDelayMs(5);

    adapter.setNextError("list", { code: "TIMEOUT", message: "List timed out" });
    const listErr = await adapter.listAuthorizedHouseholds(USER_ALEX.uid);
    expect(listErr).toEqual(err({ code: "TIMEOUT", message: "List timed out" }));

    // One-shot error cleared on next call
    const listOk = await adapter.listAuthorizedHouseholds(USER_ALEX.uid);
    expect(listOk.ok).toBe(true);

    adapter.setNextError("all", { code: "NETWORK_ERROR", message: "Offline" });
    adapter.setNextError("all", null);
    expect((await adapter.pullRemoteState("home")).ok).toBe(true);

    adapter.setNextError("all", { code: "NETWORK_ERROR", message: "Offline" });
    const pullErr = await adapter.pullRemoteState("home");
    expect(pullErr).toEqual(err({ code: "NETWORK_ERROR", message: "Offline" }));

    adapter.setNextError("push", { code: "NETWORK_ERROR", message: "Push failed" });
    const pushErr = await adapter.pushRemoteState(createPushInput());
    expect(pushErr).toEqual(err({ code: "NETWORK_ERROR", message: "Push failed" }));
  });
});

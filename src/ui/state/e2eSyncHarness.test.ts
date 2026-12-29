import { afterEach, describe, expect, it } from "vitest";
import {
  canonicalStringify,
  createEmptyGraph,
  createSnapshotEnvelope,
  type IsoTimestamp,
} from "../../domain";
import { type PushRemoteInput, sha256HexSync } from "../../storage";
import { type E2eSyncHarnessControl, resolveLocalhostE2eSyncHarness } from "./e2eSyncHarness";

type HarnessWindow = Window & {
  __CASAOPS_E2E_SYNC_SCENARIO__?: unknown;
  __CASAOPS_E2E_SYNC_CONTROL__?: E2eSyncHarnessControl;
};

const TEST_NOW: IsoTimestamp = "2026-04-09T11:30:00.000Z";

function makePushInput(expectedRemoteRevision: number): PushRemoteInput {
  const graph = createEmptyGraph();
  const payloadJson = canonicalStringify(graph);
  return {
    household_id: "home",
    expected_remote_revision: expectedRemoteRevision,
    snapshot: createSnapshotEnvelope(graph, TEST_NOW),
    payload_json: payloadJson,
    payload_checksum: sha256HexSync(payloadJson),
    updated_at: TEST_NOW,
    updated_by_uid: "e2e-user-1",
    updated_by_label: "Alex",
  };
}

describe("e2eSyncHarness", () => {
  afterEach(() => {
    const win = window as HarnessWindow;
    delete win.__CASAOPS_E2E_SYNC_SCENARIO__;
    delete win.__CASAOPS_E2E_SYNC_CONTROL__;
  });

  it("returns null when preset is unset or unknown", () => {
    expect(resolveLocalhostE2eSyncHarness()).toBeNull();
    (window as HarnessWindow).__CASAOPS_E2E_SYNC_SCENARIO__ = "unknown_preset";
    expect(resolveLocalhostE2eSyncHarness()).toBeNull();
  });

  it("resolves initial_pull_loading with pending pullRemoteState and 60s requestTimeoutMs", async () => {
    (window as HarnessWindow).__CASAOPS_E2E_SYNC_SCENARIO__ = "initial_pull_loading";
    const harness = resolveLocalhostE2eSyncHarness();
    expect(harness).not.toBeNull();
    expect(harness?.syncAdapter.isConfigured()).toBe(true);
    expect(harness?.coordinatorOptions?.requestTimeoutMs).toBe(60_000);

    const households = await harness?.syncAdapter.listAuthorizedHouseholds("e2e-user-1");
    expect(households?.ok).toBe(true);
    if (households?.ok) {
      expect(households.value).toHaveLength(1);
    }

    let settled = false;
    void harness?.syncAdapter.pullRemoteState("home").then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
  });

  it("resolves active_sync_uploading with initial pull data and deterministic push settlement controls", async () => {
    (window as HarnessWindow).__CASAOPS_E2E_SYNC_SCENARIO__ = "active_sync_uploading";
    const harness = resolveLocalhostE2eSyncHarness();
    expect(harness).not.toBeNull();
    expect(harness?.coordinatorOptions?.requestTimeoutMs).toBe(60_000);

    const control = (window as HarnessWindow).__CASAOPS_E2E_SYNC_CONTROL__;
    expect(control).toBeDefined();
    expect(control?.getPendingPushCount()).toBe(0);
    expect(control?.settleNextPush("synced")).toBe(false);

    const pullRes = await harness?.syncAdapter.pullRemoteState("home");
    expect(pullRes?.ok).toBe(true);
    if (pullRes?.ok) {
      expect(pullRes.value.exists).toBe(true);
      expect(pullRes.value.remote_revision).toBe(2);
    }

    // 1. Offline settlement
    const offlinePromise = harness?.syncAdapter.pushRemoteState(makePushInput(2));
    expect(control?.getPendingPushCount()).toBe(1);
    expect(control?.settleNextPush("offline")).toBe(true);
    const offlineRes = await offlinePromise;
    expect(offlineRes?.ok).toBe(false);
    if (offlineRes && !offlineRes.ok) {
      expect(offlineRes.error.code).toBe("OFFLINE");
    }

    // 2. Payload too large settlement
    const largePromise = harness?.syncAdapter.pushRemoteState(makePushInput(2));
    expect(control?.settleNextPush("payload_too_large")).toBe(true);
    const largeRes = await largePromise;
    expect(largeRes?.ok).toBe(false);
    if (largeRes && !largeRes.ok) {
      expect(largeRes.error.code).toBe("PAYLOAD_TOO_LARGE_FOR_SYNC");
    }

    // 3. Conflict settlement updates remote document for realistic diff
    const conflictPromise = harness?.syncAdapter.pushRemoteState(makePushInput(2));
    expect(control?.settleNextPush("conflict")).toBe(true);
    const conflictRes = await conflictPromise;
    expect(conflictRes?.ok).toBe(false);
    if (conflictRes && !conflictRes.ok) {
      expect(conflictRes.error.code).toBe("REMOTE_CONFLICT");
      expect(conflictRes.error.remote_revision).toBe(3);
    }
    const postConflictPull = await harness?.syncAdapter.pullRemoteState("home");
    expect(postConflictPull?.ok).toBe(true);
    if (postConflictPull?.ok) {
      expect(postConflictPull.value.remote_revision).toBe(3);
      expect(postConflictPull.value.updated_by_label).toBe("Sam");
    }

    // 4. Synced settlement succeeds against updated remote revision
    const syncedPromise = harness?.syncAdapter.pushRemoteState(makePushInput(3));
    expect(control?.settleNextPush("synced")).toBe(true);
    const syncedRes = await syncedPromise;
    expect(syncedRes?.ok).toBe(true);
    if (syncedRes?.ok) {
      expect(syncedRes.value.remote_revision).toBe(4);
    }
  });
});

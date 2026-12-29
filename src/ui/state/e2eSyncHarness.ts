import {
  addTimelineNote,
  type CasaOpsGraph,
  canonicalStringify,
  createSnapshotEnvelope,
  createTask,
  err,
  type IsoDate,
  type IsoTimestamp,
  type Result,
  type SyncError,
  updateTask,
} from "../../domain";
import {
  FakeSyncAdapter,
  type PushRemoteInput,
  type PushRemoteResult,
  type RemoteHouseholdDocument,
  type SyncAdapter,
  type SyncCoordinatorOptions,
  type SyncUser,
  sha256HexSync,
} from "../../storage";
import { buildSampleHouseholdGraph } from "./sampleHousehold";

export type E2eSyncScenarioPreset =
  "offline_pending_warning" | "conflict_modal" | "initial_pull_loading" | "active_sync_uploading";

export type E2eSyncPushOutcome = "synced" | "offline" | "payload_too_large" | "conflict";

export interface E2eSyncHarnessControl {
  readonly getPendingPushCount: () => number;
  readonly settleNextPush: (outcome: E2eSyncPushOutcome) => boolean;
}

const E2E_TODAY: IsoDate = "2026-04-09";
const E2E_NOW: IsoTimestamp = "2026-04-09T10:00:00.000Z";
const E2E_REMOTE_NOW: IsoTimestamp = "2026-04-09T11:30:00.000Z";

const E2E_USER_ALEX: SyncUser = {
  uid: "e2e-user-1",
  display_name: "Alex",
  email: "alex@example.test",
};

const E2E_HOUSEHOLD_ID = "home";
const E2E_HOUSEHOLD_NAME = "North House";
const E2E_MEMBERS = ["e2e-user-1", "e2e-user-2"] as const;

type E2eSyncWindow = Window & {
  __CASAOPS_E2E_SYNC_SCENARIO__?: unknown;
  __CASAOPS_E2E_SYNC_CONTROL__?: E2eSyncHarnessControl;
};

function buildRemoteDocument(
  graph: CasaOpsGraph,
  remoteRevision: number,
  updatedAt: IsoTimestamp,
  updatedByLabel: string,
): RemoteHouseholdDocument {
  const envelope = createSnapshotEnvelope(graph, updatedAt);
  const canonical = canonicalStringify(graph);
  return {
    household_id: E2E_HOUSEHOLD_ID,
    exists: true,
    remote_revision: remoteRevision,
    schema_version: envelope.schema_version,
    exported_at: envelope.exported_at,
    payload_checksum: sha256HexSync(canonical),
    raw_payload: graph,
    updated_at: updatedAt,
    updated_by_uid: "e2e-user-2",
    updated_by_label: updatedByLabel,
  };
}

function buildRemoteConflictGraph(): CasaOpsGraph {
  let graph = buildSampleHouseholdGraph(E2E_TODAY, E2E_NOW);

  // Add an extra synthetic remote task
  const added = createTask(
    graph,
    {
      id: "e2e_remote_task_roof",
      title: "Confirm Roof Flashing Quote",
      priority: "P1",
      execution_type: "outreach",
      ball_in_court: "me",
    },
    { now: E2E_REMOTE_NOW, nextId: () => "e2e_remote_aux_1" },
  );
  if (added.ok) {
    graph = added.value.graph;
  }

  // Edit an existing sample task title so `Edited` highlight appears on both sides
  const firstTask = Object.values(graph.tasks)[0];
  if (firstTask !== undefined) {
    const edited = updateTask(
      graph,
      firstTask.id,
      {
        title: `${firstTask.title} (Updated in Cloud)`,
        description: "Updated with contractor arrival window from another device.",
      },
      { now: E2E_REMOTE_NOW, nextId: () => "e2e_remote_aux_2" },
    );
    if (edited.ok) {
      graph = edited.value.graph;
    }

    const noted = addTimelineNote(
      graph,
      firstTask.id,
      "Vendor confirmed Tuesday morning slot via SMS.",
      { now: E2E_REMOTE_NOW, nextId: () => "e2e_remote_note_1" },
    );
    if (noted.ok) {
      graph = noted.value.graph;
    }
  }

  return graph;
}

export function resolveLocalhostE2eSyncHarness(): {
  readonly syncAdapter: SyncAdapter<CasaOpsGraph>;
  readonly coordinatorOptions?: Pick<
    SyncCoordinatorOptions,
    "cloudSizeThresholds" | "requestTimeoutMs"
  >;
} | null {
  if (typeof window === "undefined") {
    return null;
  }
  const hostname = window.location.hostname;
  if (hostname !== "localhost" && hostname !== "127.0.0.1") {
    return null;
  }

  const win = window as E2eSyncWindow;
  const preset = win.__CASAOPS_E2E_SYNC_SCENARIO__;
  if (
    preset !== "offline_pending_warning" &&
    preset !== "conflict_modal" &&
    preset !== "initial_pull_loading" &&
    preset !== "active_sync_uploading"
  ) {
    return null;
  }

  if (preset === "offline_pending_warning") {
    const sampleGraph = buildSampleHouseholdGraph(E2E_TODAY, E2E_NOW);
    const adapter = new FakeSyncAdapter({
      configured: true,
      initialUser: E2E_USER_ALEX,
      households: [
        {
          household_id: E2E_HOUSEHOLD_ID,
          name: E2E_HOUSEHOLD_NAME,
          member_uids: E2E_MEMBERS,
          document: buildRemoteDocument(sampleGraph, 2, E2E_NOW, "Sam"),
        },
      ],
      clock: () => E2E_REMOTE_NOW,
    });
    // Keep push deterministically offline so the popover audit remains stable in `offline_pending`.
    adapter.pushRemoteState = async () =>
      err({
        code: "OFFLINE",
        message: "Offline in E2E scenario.",
      });

    return {
      syncAdapter: adapter,
      coordinatorOptions: {
        cloudSizeThresholds: { warnBytes: 100, maxBytes: 900_000 },
      },
    };
  }

  if (preset === "initial_pull_loading") {
    const sampleGraph = buildSampleHouseholdGraph(E2E_TODAY, E2E_NOW);
    const adapter = new FakeSyncAdapter({
      configured: true,
      initialUser: E2E_USER_ALEX,
      households: [
        {
          household_id: E2E_HOUSEHOLD_ID,
          name: E2E_HOUSEHOLD_NAME,
          member_uids: E2E_MEMBERS,
          document: buildRemoteDocument(sampleGraph, 2, E2E_NOW, "Sam"),
        },
      ],
      clock: () => E2E_REMOTE_NOW,
    });
    // Hold pullRemoteState pending so empty devices stay stably in InitialSyncLoadingCard.
    adapter.pullRemoteState = () => new Promise(() => {});

    return {
      syncAdapter: adapter,
      coordinatorOptions: {
        requestTimeoutMs: 60_000,
      },
    };
  }

  if (preset === "active_sync_uploading") {
    const sampleGraph = buildSampleHouseholdGraph(E2E_TODAY, E2E_NOW);
    const adapter = new FakeSyncAdapter({
      configured: true,
      initialUser: E2E_USER_ALEX,
      households: [
        {
          household_id: E2E_HOUSEHOLD_ID,
          name: E2E_HOUSEHOLD_NAME,
          member_uids: E2E_MEMBERS,
          document: buildRemoteDocument(sampleGraph, 2, E2E_NOW, "Sam"),
        },
      ],
      clock: () => E2E_REMOTE_NOW,
    });

    const originalPush = adapter.pushRemoteState.bind(adapter);
    const pendingPushes: {
      readonly input: PushRemoteInput<CasaOpsGraph>;
      readonly resolve: (result: Result<PushRemoteResult, SyncError>) => void;
    }[] = [];

    adapter.pushRemoteState = (input) =>
      new Promise((resolve) => {
        pendingPushes.push({ input, resolve });
      });

    win.__CASAOPS_E2E_SYNC_CONTROL__ = {
      getPendingPushCount: () => pendingPushes.length,
      settleNextPush: (outcome) => {
        const next = pendingPushes.shift();
        if (next === undefined) {
          return false;
        }
        if (outcome === "synced") {
          void originalPush(next.input).then(next.resolve);
          return true;
        }
        if (outcome === "offline") {
          next.resolve(
            err({
              code: "OFFLINE",
              message: "Offline in E2E scenario.",
            }),
          );
          return true;
        }
        if (outcome === "payload_too_large") {
          next.resolve(
            err({
              code: "PAYLOAD_TOO_LARGE_FOR_SYNC",
              message: "Household exceeds Cloud Sync's 900 KB limit.",
            }),
          );
          return true;
        }
        // outcome === "conflict"
        const nextRemoteRevision = Math.max(3, (next.input.expected_remote_revision ?? 2) + 1);
        const conflictDoc = buildRemoteDocument(
          buildRemoteConflictGraph(),
          nextRemoteRevision,
          E2E_REMOTE_NOW,
          "Sam",
        );
        adapter.setRemoteDocument(E2E_HOUSEHOLD_ID, conflictDoc);
        next.resolve(
          err({
            code: "REMOTE_CONFLICT",
            message: "Remote household was updated by another device.",
            remote_revision: nextRemoteRevision,
            expected_remote_revision: next.input.expected_remote_revision,
          }),
        );
        return true;
      },
    };

    return {
      syncAdapter: adapter,
      coordinatorOptions: {
        requestTimeoutMs: 60_000,
      },
    };
  }

  // preset === "conflict_modal"
  // Boots signed in with Sample Household at rev 2; first local edit push triggers a realistic
  // concurrent REMOTE_CONFLICT against rev 3 edited by Sam ("Two Versions Found").
  const baseSampleGraph = buildSampleHouseholdGraph(E2E_TODAY, E2E_NOW);
  const remoteConflictGraph = buildRemoteConflictGraph();
  const conflictRemoteDoc = buildRemoteDocument(remoteConflictGraph, 3, E2E_REMOTE_NOW, "Sam");
  const adapter = new FakeSyncAdapter({
    configured: true,
    initialUser: E2E_USER_ALEX,
    households: [
      {
        household_id: E2E_HOUSEHOLD_ID,
        name: E2E_HOUSEHOLD_NAME,
        member_uids: E2E_MEMBERS,
        document: buildRemoteDocument(baseSampleGraph, 2, E2E_NOW, "Sam"),
      },
    ],
    clock: () => E2E_REMOTE_NOW,
  });

  const originalPush = adapter.pushRemoteState.bind(adapter);
  let conflictInjected = false;
  adapter.pushRemoteState = async (input) => {
    if (!conflictInjected) {
      conflictInjected = true;
      adapter.setRemoteDocument(E2E_HOUSEHOLD_ID, conflictRemoteDoc);
      return err({
        code: "REMOTE_CONFLICT",
        message: "Remote household was updated by another device.",
        remote_revision: 3,
        expected_remote_revision: input.expected_remote_revision,
      });
    }
    return originalPush(input);
  };

  return {
    syncAdapter: adapter,
  };
}

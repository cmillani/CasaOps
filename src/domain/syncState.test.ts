import { describe, expect, it } from "vitest";
import { createEmptyGraph } from "./graph";
import {
  CLOUD_SYNC_WARN_BYTES,
  classifyCloudSyncPayloadSize,
  computeGraphDiffSummary,
  DEFAULT_SYNC_ACTOR_LABEL,
  evaluateSyncAction,
  type LocalSyncSnapshotInfo,
  MAX_CLOUD_SYNC_BYTES,
  MAX_SYNC_ACTOR_LABEL_LENGTH,
  type RemoteSyncSnapshotInfo,
  type SyncStatus,
  type SyncWatermark,
  sanitizeSyncActorLabel,
  shouldSuppressLocalBackupNudge,
  validateSyncWatermark,
} from "./syncState";
import type { CasaOpsGraph, IsoTimestamp } from "./types";

const TS_1: IsoTimestamp = "2026-04-01T10:00:00.000Z";
const TS_2: IsoTimestamp = "2026-04-02T12:30:00.000Z";
const CHECKSUM_A = "a".repeat(64);
const CHECKSUM_B = "b".repeat(64);
const CHECKSUM_C = "c".repeat(64);

function makeWatermark(overrides?: Partial<SyncWatermark>): SyncWatermark {
  return {
    household_id: "home",
    household_name: "Maple Street Home",
    base_sync_revision: 5,
    synced_local_revision: 12,
    synced_payload_checksum: CHECKSUM_A,
    last_synced_at: TS_1,
    last_synced_by_uid: "uid-alex",
    last_synced_by_label: "Alex",
    ...overrides,
  };
}

function makeLocal(overrides?: Partial<LocalSyncSnapshotInfo>): LocalSyncSnapshotInfo {
  return {
    has_data: true,
    is_unmodified_demo: false,
    local_revision: 12,
    payload_checksum: CHECKSUM_A,
    ...overrides,
  };
}

function makeRemote(overrides?: Partial<RemoteSyncSnapshotInfo>): RemoteSyncSnapshotInfo {
  return {
    exists: true,
    remote_revision: 5,
    payload_checksum: CHECKSUM_A,
    ...overrides,
  };
}

function makeRichGraph(): CasaOpsGraph {
  const empty = createEmptyGraph();
  return {
    ...empty,
    spaces: {
      "spc-kitchen": {
        id: "spc-kitchen",
        title: "Kitchen",
        description: "Main cooking area",
        parent_id: null,
        created_at: TS_1,
        updated_at: TS_1,
      },
    },
    gates: {
      "gat-permit": {
        id: "gat-permit",
        title: "City Permit",
        description: "Electrical permit approval",
        parent_id: null,
        status: "locked",
        unlock_date: "2026-05-01",
        ball_in_court: "external",
        follow_up_date: null,
        priority: "P1",
        created_at: TS_1,
        updated_at: TS_1,
      },
    },
    deliverables: {
      "del-lighting": {
        id: "del-lighting",
        title: "Under-Cabinet Lighting",
        description: "LED strips installed",
        status: "planned",
        priority: "P1",
        created_at: TS_1,
        updated_at: TS_1,
      },
    },
    tasks: {
      "tsk-wire": {
        id: "tsk-wire",
        title: "Run Wiring",
        description: "Low-voltage cable run",
        parent_id: null,
        execution_type: "vendor",
        status: "todo",
        priority: "P1",
        ball_in_court: "me",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: TS_1,
        updated_at: TS_1,
      },
    },
    bundles: {
      "bnd-elec": {
        id: "bnd-elec",
        title: "Electrician Visit",
        description: "Single visit combo",
        kind: "work_window",
        notes: "",
        created_at: TS_1,
        updated_at: TS_1,
      },
    },
    contacts: {
      "cnt-sam": {
        id: "cnt-sam",
        name: "Sam Rivera",
        role_or_trade: "Electrician",
        phone: "555-0100",
        email: "sam@example.test",
        notes: "",
        created_at: TS_1,
        updated_at: TS_1,
      },
    },
    fixtures: {},
    edges: {
      depends_on: [{ from_id: "tsk-wire", to_id: "gat-permit" }],
      fulfills: [{ task_id: "tsk-wire", deliverable_id: "del-lighting" }],
      advances: [{ task_id: "tsk-wire", gate_id: "gat-permit" }],
      in_space: [{ entity_id: "del-lighting", space_id: "spc-kitchen" }],
      in_bundle: [{ entity_id: "tsk-wire", bundle_id: "bnd-elec" }],
      has_contact: [{ entity_id: "bnd-elec", contact_id: "cnt-sam", role: "candidate" }],
      targets: [],
    },
    timeline: [
      {
        id: "tl-1",
        entity_id: "tsk-wire",
        created_at: TS_1,
        kind: "note",
        text: "Initial quote received",
      },
    ],
    reference_specs: [
      {
        id: "spec-1",
        entity_id: "spc-kitchen",
        kind: "note",
        label: "Counter length",
        value: "240 cm",
        created_at: TS_1,
        updated_at: TS_1,
      },
    ],
    cancellation_reviews: [
      {
        id: "cr-1",
        dependent_id: "tsk-wire",
        canceled_prerequisite_id: "gat-permit",
        canceled_at: TS_1,
        dismissed_at: null,
      },
    ],
    floor_plans: [],
    regions: [],
  };
}

describe("syncState constants", () => {
  it("exports frozen spec thresholds and defaults", () => {
    expect(CLOUD_SYNC_WARN_BYTES).toBe(720_000);
    expect(MAX_CLOUD_SYNC_BYTES).toBe(900_000);
    expect(MAX_SYNC_ACTOR_LABEL_LENGTH).toBe(60);
    expect(DEFAULT_SYNC_ACTOR_LABEL).toBe("Household Member");
  });
});

describe("evaluateSyncAction", () => {
  describe("Case A — Initial Link (watermark is null or different household_id)", () => {
    it("fast-forwards to rev 0 without clearing demo when both local and remote are empty", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: null,
        local: makeLocal({
          has_data: false,
          is_unmodified_demo: false,
          local_revision: 0,
          payload_checksum: null,
        }),
        remote: makeRemote({ exists: false, remote_revision: 0, payload_checksum: null }),
      });

      expect(decision).toEqual({
        action: "fast_forward_watermark",
        target_remote_revision: 0,
        clear_unmodified_demo: false,
      });
    });

    it("fast-forwards to rev 0 with clear_unmodified_demo=true when untouched demo links to empty cloud", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: null,
        local: makeLocal({
          has_data: false,
          is_unmodified_demo: true,
          local_revision: 1,
          payload_checksum: CHECKSUM_A,
        }),
        remote: makeRemote({ exists: false, remote_revision: 0, payload_checksum: null }),
      });

      expect(decision).toEqual({
        action: "fast_forward_watermark",
        target_remote_revision: 0,
        clear_unmodified_demo: true,
      });
    });

    it("pulls remote with replace_unmodified_demo=false when local is empty and remote exists", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: null,
        local: makeLocal({
          has_data: false,
          is_unmodified_demo: false,
          local_revision: 0,
          payload_checksum: null,
        }),
        remote: makeRemote({ exists: true, remote_revision: 3, payload_checksum: CHECKSUM_B }),
      });

      expect(decision).toEqual({
        action: "pull_remote",
        replace_unmodified_demo: false,
      });
    });

    it("pulls remote with replace_unmodified_demo=true when local holds untouched demo and remote exists", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: null,
        local: makeLocal({
          has_data: false,
          is_unmodified_demo: true,
          local_revision: 1,
          payload_checksum: CHECKSUM_A,
        }),
        remote: makeRemote({ exists: true, remote_revision: 3, payload_checksum: CHECKSUM_B }),
      });

      expect(decision).toEqual({
        action: "pull_remote",
        replace_unmodified_demo: true,
      });
    });

    it("prompts local_only_upload when local has real data and remote does not exist", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: null,
        local: makeLocal({ has_data: true, payload_checksum: CHECKSUM_A }),
        remote: makeRemote({ exists: false, remote_revision: 0, payload_checksum: null }),
      });

      expect(decision).toEqual({
        action: "prompt_initial_link",
        reason: "local_only_upload",
      });
    });

    it("fast-forwards without prompt when both local and remote have identical checksums", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: null,
        local: makeLocal({ has_data: true, payload_checksum: CHECKSUM_A }),
        remote: makeRemote({ exists: true, remote_revision: 7, payload_checksum: CHECKSUM_A }),
      });

      expect(decision).toEqual({
        action: "fast_forward_watermark",
        target_remote_revision: 7,
      });
    });

    it("prompts both_have_data when both local and remote have differing data", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: null,
        local: makeLocal({ has_data: true, payload_checksum: CHECKSUM_A }),
        remote: makeRemote({ exists: true, remote_revision: 4, payload_checksum: CHECKSUM_B }),
      });

      expect(decision).toEqual({
        action: "prompt_initial_link",
        reason: "both_have_data",
      });
    });

    it("treats mismatched watermark household_id as Case A initial link", () => {
      const decision = evaluateSyncAction({
        household_id: "cabin",
        watermark: makeWatermark({ household_id: "home" }),
        local: makeLocal({ has_data: true, payload_checksum: CHECKSUM_A }),
        remote: makeRemote({ exists: true, remote_revision: 2, payload_checksum: CHECKSUM_B }),
      });

      expect(decision).toEqual({
        action: "prompt_initial_link",
        reason: "both_have_data",
      });
    });
  });

  describe("Case B Step B0 — Remote Reset / Revision Regression Guard", () => {
    it("fast-forwards to rev 0 when remote was deleted and local has no data", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: makeWatermark({ base_sync_revision: 4 }),
        local: makeLocal({ has_data: false, local_revision: 12, payload_checksum: null }),
        remote: makeRemote({ exists: false, remote_revision: 0, payload_checksum: null }),
      });

      expect(decision).toEqual({
        action: "fast_forward_watermark",
        target_remote_revision: 0,
      });
    });

    it("prompts remote_reset_upload when remote was deleted and local has data", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: makeWatermark({ base_sync_revision: 4 }),
        local: makeLocal({ has_data: true, local_revision: 12, payload_checksum: CHECKSUM_A }),
        remote: makeRemote({ exists: false, remote_revision: 0, payload_checksum: null }),
      });

      expect(decision).toEqual({
        action: "prompt_initial_link",
        reason: "remote_reset_upload",
      });
    });

    it("fast-forwards when remote revision regressed but checksums match", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: makeWatermark({ base_sync_revision: 8, synced_payload_checksum: CHECKSUM_A }),
        local: makeLocal({ has_data: true, local_revision: 12, payload_checksum: CHECKSUM_A }),
        remote: makeRemote({ exists: true, remote_revision: 2, payload_checksum: CHECKSUM_A }),
      });

      expect(decision).toEqual({
        action: "fast_forward_watermark",
        target_remote_revision: 2,
      });
    });

    it("surfaces conflict when remote revision regressed and checksums differ", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: makeWatermark({ base_sync_revision: 8, synced_payload_checksum: CHECKSUM_A }),
        local: makeLocal({ has_data: true, local_revision: 12, payload_checksum: CHECKSUM_A }),
        remote: makeRemote({ exists: true, remote_revision: 2, payload_checksum: CHECKSUM_B }),
      });

      expect(decision).toEqual({
        action: "conflict",
        remote_revision: 2,
      });
    });
  });

  describe("Case B Step B1 — Steady-State Sync Table", () => {
    it("returns noop when neither local nor remote changed", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: makeWatermark({ base_sync_revision: 5, synced_local_revision: 12 }),
        local: makeLocal({ local_revision: 12, payload_checksum: CHECKSUM_A }),
        remote: makeRemote({ exists: true, remote_revision: 5, payload_checksum: CHECKSUM_A }),
      });

      expect(decision).toEqual({ action: "noop" });
    });

    it("treats Undo back to synced checksum as clean (local_dirty=false) -> noop", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: makeWatermark({
          base_sync_revision: 5,
          synced_local_revision: 12,
          synced_payload_checksum: CHECKSUM_A,
        }),
        local: makeLocal({ local_revision: 14, payload_checksum: CHECKSUM_A }),
        remote: makeRemote({ exists: true, remote_revision: 5, payload_checksum: CHECKSUM_A }),
      });

      expect(decision).toEqual({ action: "noop" });
    });

    it("fast-forwards when local is clean, remote changed, and checksums match", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: makeWatermark({
          base_sync_revision: 5,
          synced_local_revision: 12,
          synced_payload_checksum: CHECKSUM_A,
        }),
        local: makeLocal({ local_revision: 12, payload_checksum: CHECKSUM_A }),
        remote: makeRemote({ exists: true, remote_revision: 6, payload_checksum: CHECKSUM_A }),
      });

      expect(decision).toEqual({
        action: "fast_forward_watermark",
        target_remote_revision: 6,
      });
    });

    it("pulls remote when local is clean (including Undo convergence) and remote changed with new checksum", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: makeWatermark({
          base_sync_revision: 5,
          synced_local_revision: 12,
          synced_payload_checksum: CHECKSUM_A,
        }),
        local: makeLocal({ local_revision: 14, payload_checksum: CHECKSUM_A }),
        remote: makeRemote({ exists: true, remote_revision: 6, payload_checksum: CHECKSUM_B }),
      });

      expect(decision).toEqual({
        action: "pull_remote",
        replace_unmodified_demo: false,
      });
    });

    it("fast-forwards when local is dirty, remote unchanged, and checksums match", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: makeWatermark({
          base_sync_revision: 5,
          synced_local_revision: 12,
          synced_payload_checksum: CHECKSUM_A,
        }),
        local: makeLocal({ local_revision: 13, payload_checksum: CHECKSUM_B }),
        remote: makeRemote({ exists: true, remote_revision: 5, payload_checksum: CHECKSUM_B }),
      });

      expect(decision).toEqual({
        action: "fast_forward_watermark",
        target_remote_revision: 5,
      });
    });

    it("pushes local when local is dirty, remote unchanged, and checksums differ", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: makeWatermark({
          base_sync_revision: 5,
          synced_local_revision: 12,
          synced_payload_checksum: CHECKSUM_A,
        }),
        local: makeLocal({ local_revision: 13, payload_checksum: CHECKSUM_B }),
        remote: makeRemote({ exists: true, remote_revision: 5, payload_checksum: CHECKSUM_A }),
      });

      expect(decision).toEqual({
        action: "push_local",
        expected_remote_revision: 5,
      });
    });

    it("pushes local with expected_remote_revision=0 after initial empty link", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: makeWatermark({
          base_sync_revision: 0,
          synced_local_revision: 0,
          synced_payload_checksum: null,
        }),
        local: makeLocal({ has_data: true, local_revision: 1, payload_checksum: CHECKSUM_B }),
        remote: makeRemote({ exists: false, remote_revision: 0, payload_checksum: null }),
      });

      expect(decision).toEqual({
        action: "push_local",
        expected_remote_revision: 0,
      });
    });

    it("fast-forwards when both local and remote changed to the exact same checksum", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: makeWatermark({
          base_sync_revision: 5,
          synced_local_revision: 12,
          synced_payload_checksum: CHECKSUM_A,
        }),
        local: makeLocal({ local_revision: 13, payload_checksum: CHECKSUM_B }),
        remote: makeRemote({ exists: true, remote_revision: 6, payload_checksum: CHECKSUM_B }),
      });

      expect(decision).toEqual({
        action: "fast_forward_watermark",
        target_remote_revision: 6,
      });
    });

    it("detects conflict when both local and remote changed to different checksums", () => {
      const decision = evaluateSyncAction({
        household_id: "home",
        watermark: makeWatermark({
          base_sync_revision: 5,
          synced_local_revision: 12,
          synced_payload_checksum: CHECKSUM_A,
        }),
        local: makeLocal({ local_revision: 13, payload_checksum: CHECKSUM_B }),
        remote: makeRemote({ exists: true, remote_revision: 6, payload_checksum: CHECKSUM_C }),
      });

      expect(decision).toEqual({
        action: "conflict",
        remote_revision: 6,
      });
    });
  });
});

describe("computeGraphDiffSummary", () => {
  it("reports zero diffs for identical graphs regardless of object key order", () => {
    const local = makeRichGraph();
    const reorderedContact = {
      updated_at: TS_1,
      created_at: TS_1,
      notes: "",
      email: "sam@example.test",
      phone: "555-0100",
      role_or_trade: "Electrician",
      name: "Sam Rivera",
      id: "cnt-sam",
    };
    const remote: CasaOpsGraph = {
      ...local,
      contacts: { "cnt-sam": reorderedContact },
    };

    const summary = computeGraphDiffSummary(local, remote);
    expect(summary).toEqual({
      only_in_local: { total: 0, items: [] },
      only_in_remote: { total: 0, items: [] },
      modified_in_both: { total: 0, items: [] },
      edge_diff: { only_in_local: 0, only_in_remote: 0 },
      note_diff: { only_in_local: 0, only_in_remote: 0 },
      has_non_entity_changes: false,
    });
  });

  it("classifies added, removed, and modified entities across all 6 entity kinds and sorts deterministically", () => {
    const base = makeRichGraph();
    const baseSam = base.contacts["cnt-sam"];
    const baseLighting = base.deliverables["del-lighting"];
    if (!baseSam || !baseLighting) {
      throw new Error("Expected base fixture entities to exist");
    }

    const local: CasaOpsGraph = {
      ...base,
      tasks: {
        ...base.tasks,
        "tsk-local-b": {
          id: "tsk-local-b",
          title: "Local Task",
          description: "",
          parent_id: null,
          execution_type: "diy",
          status: "todo",
          priority: "P2",
          ball_in_court: "me",
          follow_up_date: null,
          scheduled_date: null,
          recurrence: null,
          created_at: TS_2,
          updated_at: TS_2,
        },
        "tsk-local-a": {
          id: "tsk-local-a",
          title: "Local Task",
          description: "",
          parent_id: null,
          execution_type: "diy",
          status: "todo",
          priority: "P2",
          ball_in_court: "me",
          follow_up_date: null,
          scheduled_date: null,
          recurrence: null,
          created_at: TS_2,
          updated_at: TS_2,
        },
      },
      contacts: {
        "cnt-sam": {
          ...baseSam,
          phone: "555-9999",
        },
        "cnt-local": {
          id: "cnt-local",
          name: "Jordan Lee",
          role_or_trade: "Plumber",
          phone: "",
          email: "",
          notes: "",
          created_at: TS_2,
          updated_at: TS_2,
        },
      },
      bundles: {
        ...base.bundles,
        "bnd-local": {
          id: "bnd-local",
          title: "Hardware Run",
          description: "",
          kind: "purchase_batch",
          notes: "",
          created_at: TS_2,
          updated_at: TS_2,
        },
      },
    };

    const remote: CasaOpsGraph = {
      ...base,
      spaces: {
        ...base.spaces,
        "spc-patio": {
          id: "spc-patio",
          title: "Patio",
          description: "",
          parent_id: null,
          created_at: TS_2,
          updated_at: TS_2,
        },
      },
      gates: {
        ...base.gates,
        "gat-inspection": {
          id: "gat-inspection",
          title: "Final Inspection",
          description: "",
          parent_id: null,
          status: "locked",
          unlock_date: null,
          ball_in_court: "external",
          follow_up_date: null,
          priority: "P1",
          created_at: TS_2,
          updated_at: TS_2,
        },
      },
      deliverables: {
        "del-lighting": {
          ...baseLighting,
          status: "in_progress",
        },
        "del-remote": {
          id: "del-remote",
          title: "Backsplash Tile",
          description: "",
          status: "planned",
          priority: "P2",
          created_at: TS_2,
          updated_at: TS_2,
        },
      },
    };

    const summary = computeGraphDiffSummary(local, remote);

    expect(summary.only_in_local).toEqual({
      total: 4,
      items: [
        { id: "bnd-local", entity_kind: "bundle", label: "Hardware Run" },
        { id: "cnt-local", entity_kind: "contact", label: "Jordan Lee" },
        { id: "tsk-local-a", entity_kind: "task", label: "Local Task" },
        { id: "tsk-local-b", entity_kind: "task", label: "Local Task" },
      ],
    });
    expect(summary.only_in_remote).toEqual({
      total: 3,
      items: [
        { id: "del-remote", entity_kind: "deliverable", label: "Backsplash Tile" },
        { id: "gat-inspection", entity_kind: "gate", label: "Final Inspection" },
        { id: "spc-patio", entity_kind: "space", label: "Patio" },
      ],
    });
    expect(summary.modified_in_both).toEqual({
      total: 2,
      items: [
        { id: "cnt-sam", entity_kind: "contact", label: "Sam Rivera" },
        { id: "del-lighting", entity_kind: "deliverable", label: "Under-Cabinet Lighting" },
      ],
    });
    expect(summary.has_non_entity_changes).toBe(false);
  });

  it("caps each highlight bucket at 5 by default and supports custom maxPerBucket", () => {
    const remote = createEmptyGraph();
    const tasks: Record<string, CasaOpsGraph["tasks"][string]> = {};
    for (let i = 7; i >= 1; i -= 1) {
      const id = `tsk-${i}`;
      tasks[id] = {
        id,
        title: `Task ${i}`,
        description: "",
        parent_id: null,
        execution_type: "diy",
        status: "todo",
        priority: "P2",
        ball_in_court: "me",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: TS_1,
        updated_at: TS_1,
      };
    }
    const local: CasaOpsGraph = { ...remote, tasks };

    const defaultDiff = computeGraphDiffSummary(local, remote);
    expect(defaultDiff.only_in_local.total).toBe(7);
    expect(defaultDiff.only_in_local.items).toHaveLength(5);
    expect(defaultDiff.only_in_local.items.map((item) => item.id)).toEqual([
      "tsk-1",
      "tsk-2",
      "tsk-3",
      "tsk-4",
      "tsk-5",
    ]);

    const customDiff = computeGraphDiffSummary(local, remote, 2);
    expect(customDiff.only_in_local.total).toBe(7);
    expect(customDiff.only_in_local.items).toHaveLength(2);

    const zeroDiff = computeGraphDiffSummary(local, remote, 0);
    expect(zeroDiff.only_in_local.total).toBe(7);
    expect(zeroDiff.only_in_local.items).toEqual([]);
  });

  it("tracks edge_diff across all 6 edge lists, note_diff across timeline + reference_specs, and cancellation_reviews", () => {
    const base = makeRichGraph();
    const baseReview = base.cancellation_reviews[0];
    if (!baseReview) {
      throw new Error("Expected base cancellation review fixture to exist");
    }

    const localEdgesOnly: CasaOpsGraph = {
      ...base,
      edges: {
        depends_on: [...base.edges.depends_on, { from_id: "del-lighting", to_id: "gat-permit" }],
        fulfills: [],
        advances: base.edges.advances,
        in_space: [...base.edges.in_space, { entity_id: "tsk-wire", space_id: "spc-kitchen" }],
        in_bundle: base.edges.in_bundle,
        has_contact: [{ entity_id: "bnd-elec", contact_id: "cnt-sam", role: "selected" }],
        targets: base.edges.targets,
      },
    };
    const edgeSummary = computeGraphDiffSummary(localEdgesOnly, base);
    expect(edgeSummary.edge_diff).toEqual({ only_in_local: 3, only_in_remote: 2 });
    expect(edgeSummary.note_diff).toEqual({ only_in_local: 0, only_in_remote: 0 });
    expect(edgeSummary.has_non_entity_changes).toBe(true);

    const localNotesOnly: CasaOpsGraph = {
      ...base,
      timeline: [
        ...base.timeline,
        {
          id: "tl-2",
          entity_id: "tsk-wire",
          created_at: TS_2,
          kind: "note",
          text: "Basement update",
        },
      ],
      reference_specs: [],
    };
    const noteSummary = computeGraphDiffSummary(localNotesOnly, base);
    expect(noteSummary.note_diff).toEqual({ only_in_local: 1, only_in_remote: 1 });
    expect(noteSummary.edge_diff).toEqual({ only_in_local: 0, only_in_remote: 0 });
    expect(noteSummary.has_non_entity_changes).toBe(true);

    const localCancelReviewOnly: CasaOpsGraph = {
      ...base,
      cancellation_reviews: [
        {
          ...baseReview,
          dismissed_at: TS_2,
        },
      ],
    };
    const crSummary = computeGraphDiffSummary(localCancelReviewOnly, base);
    expect(crSummary.edge_diff).toEqual({ only_in_local: 0, only_in_remote: 0 });
    expect(crSummary.note_diff).toEqual({ only_in_local: 0, only_in_remote: 0 });
    expect(crSummary.has_non_entity_changes).toBe(true);
  });

  it("diffs fixtures, targets edges, floor_plans, and regions accurately", () => {
    const base = makeRichGraph();
    const localWithFixture: CasaOpsGraph = {
      ...base,
      fixtures: {
        "fix-fridge": {
          id: "fix-fridge",
          title: "Fridge",
          kind: "appliance",
          space_id: "spc-kitchen",
          created_at: TS_1,
          updated_at: TS_1,
        },
      },
      edges: {
        ...base.edges,
        targets: [{ entity_id: "del-lighting", fixture_id: "fix-fridge" }],
      },
    };
    const fixDiff = computeGraphDiffSummary(localWithFixture, base);
    expect(fixDiff.only_in_local.items).toEqual([
      { id: "fix-fridge", entity_kind: "fixture", label: "Fridge" },
    ]);
    expect(fixDiff.edge_diff).toEqual({ only_in_local: 1, only_in_remote: 0 });
    expect(fixDiff.has_non_entity_changes).toBe(true);

    const localWithFloor: CasaOpsGraph = {
      ...base,
      floor_plans: [
        {
          id: "fp-1",
          label: "Ground Floor",
          order: 0,
          media: {
            id: "m-1",
            sha256: "a".repeat(64),
            mime: "image/png",
            width: 800,
            height: 600,
            byte_size: 1024,
          },
        },
      ],
    };
    const floorDiff = computeGraphDiffSummary(localWithFloor, base);
    expect(floorDiff.only_in_local.total).toBe(0);
    expect(floorDiff.has_non_entity_changes).toBe(true);

    const localWithRegion: CasaOpsGraph = {
      ...localWithFloor,
      regions: [
        {
          id: "reg-1",
          floor_id: "fp-1",
          kind: "room",
          polygon: [
            [0.1, 0.1],
            [0.5, 0.1],
            [0.5, 0.5],
          ],
          label: "Kitchen",
          status: "confirmed",
          bound_entity_id: "spc-kitchen",
        },
      ],
    };
    const regionDiff = computeGraphDiffSummary(localWithRegion, localWithFloor);
    expect(regionDiff.has_non_entity_changes).toBe(true);
  });
});

describe("classifyCloudSyncPayloadSize", () => {
  it("classifies exact boundary byte sizes for ok, warning, and too_large", () => {
    expect(classifyCloudSyncPayloadSize("")).toEqual({ status: "ok", byte_size: 0 });
    expect(classifyCloudSyncPayloadSize("a".repeat(720_000))).toEqual({
      status: "ok",
      byte_size: 720_000,
    });
    expect(classifyCloudSyncPayloadSize("a".repeat(720_001))).toEqual({
      status: "warning",
      byte_size: 720_001,
      warn_bytes: CLOUD_SYNC_WARN_BYTES,
      max_bytes: MAX_CLOUD_SYNC_BYTES,
    });
    expect(classifyCloudSyncPayloadSize("a".repeat(900_000))).toEqual({
      status: "warning",
      byte_size: 900_000,
      warn_bytes: CLOUD_SYNC_WARN_BYTES,
      max_bytes: MAX_CLOUD_SYNC_BYTES,
    });
    expect(classifyCloudSyncPayloadSize("a".repeat(900_001))).toEqual({
      status: "too_large",
      byte_size: 900_001,
      max_bytes: MAX_CLOUD_SYNC_BYTES,
    });
  });

  it("counts multi-byte UTF-8 characters accurately and supports custom thresholds", () => {
    // "🏠" is 4 UTF-8 bytes; 3 copies = 12 UTF-8 bytes (even though string.length === 6)
    const emojiPayload = "🏠🏠🏠";
    expect(classifyCloudSyncPayloadSize(emojiPayload, { warnBytes: 12, maxBytes: 20 })).toEqual({
      status: "ok",
      byte_size: 12,
    });
    expect(classifyCloudSyncPayloadSize(emojiPayload, { warnBytes: 10, maxBytes: 20 })).toEqual({
      status: "warning",
      byte_size: 12,
      warn_bytes: 10,
      max_bytes: 20,
    });
    expect(classifyCloudSyncPayloadSize(emojiPayload, { warnBytes: 8, maxBytes: 11 })).toEqual({
      status: "too_large",
      byte_size: 12,
      max_bytes: 11,
    });
  });
});

describe("sanitizeSyncActorLabel", () => {
  it("falls back to Household Member for null, undefined, empty, or control-only strings", () => {
    expect(sanitizeSyncActorLabel(null)).toBe(DEFAULT_SYNC_ACTOR_LABEL);
    expect(sanitizeSyncActorLabel(undefined)).toBe(DEFAULT_SYNC_ACTOR_LABEL);
    expect(sanitizeSyncActorLabel("")).toBe(DEFAULT_SYNC_ACTOR_LABEL);
    expect(sanitizeSyncActorLabel("   \t\n  ")).toBe(DEFAULT_SYNC_ACTOR_LABEL);
    expect(sanitizeSyncActorLabel("\u0000\u001f\u007f")).toBe(DEFAULT_SYNC_ACTOR_LABEL);
  });

  it("strips ASCII control characters, collapses whitespace, trims, and clamps to 60 characters", () => {
    expect(sanitizeSyncActorLabel("  Alex\u0000  \u001f  Rivera\u007f  ")).toBe("Alex Rivera");

    const longName = `  ${"A".repeat(75)}  `;
    const clamped = sanitizeSyncActorLabel(longName);
    expect(clamped).toHaveLength(MAX_SYNC_ACTOR_LABEL_LENGTH);
    expect(clamped).toBe("A".repeat(60));

    // Avoid splitting a trailing surrogate pair at boundary index 59/60
    const withBoundaryEmoji = `${"A".repeat(59)}🏠`;
    const clampedEmoji = sanitizeSyncActorLabel(withBoundaryEmoji);
    expect(clampedEmoji).toBe("A".repeat(59));
  });
});

describe("validateSyncWatermark", () => {
  it("accepts a valid watermark with populated and nullable fields", () => {
    const valid = makeWatermark();
    expect(validateSyncWatermark(valid)).toEqual({ ok: true, value: valid });

    const minimal = makeWatermark({
      base_sync_revision: 0,
      synced_local_revision: 0,
      synced_payload_checksum: null,
      last_synced_by_uid: null,
      last_synced_by_label: null,
    });
    expect(validateSyncWatermark(minimal)).toEqual({ ok: true, value: minimal });
  });

  it("rejects non-objects and invalid fields", () => {
    expect(validateSyncWatermark(null).ok).toBe(false);
    expect(validateSyncWatermark([]).ok).toBe(false);
    expect(validateSyncWatermark("home").ok).toBe(false);
    expect(validateSyncWatermark(new Date()).ok).toBe(false);
    expect(validateSyncWatermark(makeWatermark({ household_id: "" })).ok).toBe(false);
    expect(validateSyncWatermark(makeWatermark({ household_id: "   " })).ok).toBe(false);
    expect(validateSyncWatermark(makeWatermark({ household_name: "" })).ok).toBe(false);
    expect(validateSyncWatermark(makeWatermark({ base_sync_revision: -1 })).ok).toBe(false);
    expect(validateSyncWatermark(makeWatermark({ base_sync_revision: 1.5 })).ok).toBe(false);
    expect(validateSyncWatermark(makeWatermark({ synced_local_revision: -1 })).ok).toBe(false);
    expect(
      validateSyncWatermark(makeWatermark({ synced_payload_checksum: "A".repeat(64) })).ok,
    ).toBe(false);
    expect(validateSyncWatermark(makeWatermark({ synced_payload_checksum: "abc" })).ok).toBe(false);
    expect(validateSyncWatermark({ ...makeWatermark(), last_synced_at: null }).ok).toBe(false);
    expect(validateSyncWatermark(makeWatermark({ last_synced_at: "not-a-timestamp" })).ok).toBe(
      false,
    );
    expect(
      validateSyncWatermark({
        ...makeWatermark(),
        last_synced_by_uid: 123,
      }).ok,
    ).toBe(false);
    expect(
      validateSyncWatermark({
        ...makeWatermark(),
        last_synced_by_label: false,
      }).ok,
    ).toBe(false);
  });
});

describe("shouldSuppressLocalBackupNudge", () => {
  it("returns true only when syncStatus is synced", () => {
    const allStatuses: readonly SyncStatus[] = [
      "unconfigured",
      "local_only",
      "connecting",
      "access_pending",
      "household_select",
      "initial_link",
      "synced",
      "syncing",
      "offline_pending",
      "conflict",
      "error",
    ];

    for (const status of allStatuses) {
      expect(shouldSuppressLocalBackupNudge(status)).toBe(status === "synced");
    }
  });
});

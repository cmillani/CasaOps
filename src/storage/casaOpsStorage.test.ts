import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import {
  type CasaOpsGraph,
  createEmptyGraph,
  createSnapshotEnvelope,
  evaluateBackupFreshness,
  type IsoDate,
  type IsoTimestamp,
  type PersistenceMode,
  SCHEMA_VERSION,
} from "../domain";
import {
  type CasaOpsPayloadSummary,
  createCasaOpsIndexedDbStorage,
  createCasaOpsMemoryStorage,
  type StorageAdapter,
  summarizeCasaOpsGraph,
} from "./index";

const T0: IsoTimestamp = "2026-10-01T12:00:00Z";
const T1: IsoTimestamp = "2026-10-02T12:00:00Z";
const T2: IsoTimestamp = "2026-10-03T12:00:00Z";
const T3: IsoTimestamp = "2026-10-04T12:00:00Z";
const T4: IsoTimestamp = "2026-10-05T12:00:00Z";
const T5: IsoTimestamp = "2026-10-06T12:00:00Z";
const LOCAL_DATE: IsoDate = "2026-10-06";

function createFullSyntheticGraph(): CasaOpsGraph {
  return {
    spaces: {
      "space-main": {
        id: "space-main",
        title: "Main Floor",
        description: "Primary renovation floor",
        parent_id: null,
        created_at: T0,
        updated_at: T0,
      },
      "space-bath-1": {
        id: "space-bath-1",
        title: "Bath 1",
        description: "",
        parent_id: "space-main",
        created_at: T0,
        updated_at: T0,
      },
    },
    gates: {
      "gate-delivery-window": {
        id: "gate-delivery-window",
        title: "Delivery / Purchase Window",
        description: "Scheduled access window",
        parent_id: null,
        status: "locked",
        ball_in_court: "none",
        unlock_date: "2026-10-15",
        follow_up_date: null,
        priority: "P1",
        created_at: T0,
        updated_at: T0,
      },
    },
    deliverables: {
      "deliv-shower": {
        id: "deliv-shower",
        title: "Shower Enclosure",
        description: "Frameless glass enclosure",
        status: "planned",
        priority: "P1",
        created_at: T0,
        updated_at: T0,
      },
    },
    tasks: {
      "task-quote-glazing": {
        id: "task-quote-glazing",
        title: "Request Glazing Quotes",
        description: "Compare three synthetic quotes",
        parent_id: null,
        execution_type: "outreach",
        status: "todo",
        priority: "P2",
        ball_in_court: "me",
        follow_up_date: "2026-10-05",
        scheduled_date: null,
        recurrence: null,
        created_at: T0,
        updated_at: T0,
      },
      "task-install-shower": {
        id: "task-install-shower",
        title: "Install Shower Enclosure",
        description: "",
        parent_id: null,
        execution_type: "vendor",
        status: "todo",
        priority: "P1",
        ball_in_court: "external",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: T0,
        updated_at: T0,
      },
      "task-confirm-window": {
        id: "task-confirm-window",
        title: "Confirm Window Access",
        description: "",
        parent_id: null,
        execution_type: "coordination",
        status: "todo",
        priority: "P2",
        ball_in_court: "me",
        follow_up_date: "2026-10-10",
        scheduled_date: null,
        recurrence: null,
        created_at: T0,
        updated_at: T0,
      },
    },
    bundles: {
      "bundle-glazing": {
        id: "bundle-glazing",
        title: "Glazing Combo",
        description: "Bundled glass work",
        kind: "vendor_quote",
        notes: "Synthetic glazing bundle notes",
        created_at: T0,
        updated_at: T0,
      },
    },
    contacts: {
      "contact-glazier-a": {
        id: "contact-glazier-a",
        name: "Glazier A",
        role_or_trade: "Glazier",
        phone: "",
        email: "",
        notes: "Synthetic contact A",
        created_at: T0,
        updated_at: T0,
      },
      "contact-glazier-b": {
        id: "contact-glazier-b",
        name: "Glazier B",
        role_or_trade: "Glazier",
        phone: "",
        email: "",
        notes: "Synthetic contact B",
        created_at: T0,
        updated_at: T0,
      },
      "contact-glazier-c": {
        id: "contact-glazier-c",
        name: "Glazier C",
        role_or_trade: "Glazier",
        phone: "",
        email: "",
        notes: "Synthetic contact C",
        created_at: T0,
        updated_at: T0,
      },
    },
    fixtures: {},
    edges: {
      in_space: [
        { entity_id: "deliv-shower", space_id: "space-bath-1" },
        { entity_id: "task-install-shower", space_id: "space-bath-1" },
      ],
      depends_on: [
        { from_id: "deliv-shower", to_id: "task-quote-glazing" },
        { from_id: "deliv-shower", to_id: "gate-delivery-window" },
      ],
      fulfills: [{ task_id: "task-install-shower", deliverable_id: "deliv-shower" }],
      advances: [{ task_id: "task-confirm-window", gate_id: "gate-delivery-window" }],
      in_bundle: [
        { entity_id: "deliv-shower", bundle_id: "bundle-glazing" },
        { entity_id: "task-quote-glazing", bundle_id: "bundle-glazing" },
      ],
      has_contact: [
        { entity_id: "bundle-glazing", contact_id: "contact-glazier-a", role: "selected" },
        { entity_id: "bundle-glazing", contact_id: "contact-glazier-b", role: "candidate" },
        { entity_id: "bundle-glazing", contact_id: "contact-glazier-c", role: "rejected" },
        { entity_id: "task-quote-glazing", contact_id: "contact-glazier-a", role: null },
      ],
      targets: [],
    },
    timeline: [
      {
        id: "tl-1",
        entity_id: "task-quote-glazing",
        kind: "note",
        created_at: T0,
        text: "Requested initial synthetic estimate.",
      },
      {
        id: "tl-2",
        entity_id: "gate-delivery-window",
        kind: "system",
        created_at: T1,
        event: {
          type: "status_changed",
          from_status: "locked",
          to_status: "locked",
        },
      },
    ],
    reference_specs: [
      {
        id: "spec-1",
        entity_id: "space-bath-1",
        kind: "link",
        label: "Shower Opening Width",
        value: "https://example.invalid/specs/shower-opening",
        created_at: T0,
        updated_at: T0,
      },
    ],
    cancellation_reviews: [
      {
        id: "cr-open",
        dependent_id: "deliv-shower",
        canceled_prerequisite_id: "task-quote-glazing",
        canceled_at: T0,
        dismissed_at: null,
      },
      {
        id: "cr-dismissed",
        dependent_id: "deliv-shower",
        canceled_prerequisite_id: "task-confirm-window",
        canceled_at: T0,
        dismissed_at: T1,
      },
    ],
    floor_plans: [],
    regions: [],
  };
}

function createDay1SeedJson(exportedAt: IsoTimestamp = T0): string {
  return JSON.stringify({
    schema_version: 1,
    exported_at: exportedAt,
    payload: {
      spaces: {
        "space-bath-1": { title: "Bath 1" },
      },
      gates: {
        "gate-delivery-window": {
          title: "Delivery / Purchase Window",
          status: "locked",
          ball_in_court: "none",
          unlock_date: "2026-10-15",
        },
      },
      deliverables: {
        "deliv-shower": {
          title: "Shower Enclosure",
          status: "planned",
          priority: "P1",
        },
      },
      tasks: {
        "task-quote-glazing": {
          title: "Request Glazing Quotes",
          execution_type: "outreach",
          status: "todo",
          priority: "P2",
          ball_in_court: "me",
          follow_up_date: "2026-10-05",
        },
        "task-install-shower": {
          title: "Install Shower Enclosure",
          execution_type: "vendor",
          status: "todo",
          priority: "P1",
          ball_in_court: "external",
        },
      },
      bundles: {
        "bundle-glazing": {
          title: "Glazing Combo",
          kind: "vendor_quote",
        },
      },
      contacts: {
        "contact-glazier-a": {
          name: "Glazier A",
          role_or_trade: "Glazier",
        },
      },
      edges: {
        in_space: [{ entity_id: "deliv-shower", space_id: "space-bath-1" }],
        depends_on: [
          { from_id: "deliv-shower", to_id: "task-quote-glazing" },
          { from_id: "deliv-shower", to_id: "gate-delivery-window" },
        ],
        fulfills: [{ task_id: "task-install-shower", deliverable_id: "deliv-shower" }],
        in_bundle: [
          { entity_id: "deliv-shower", bundle_id: "bundle-glazing" },
          { entity_id: "task-quote-glazing", bundle_id: "bundle-glazing" },
        ],
        has_contact: [
          { entity_id: "bundle-glazing", contact_id: "contact-glazier-a", role: "selected" },
          { entity_id: "task-quote-glazing", contact_id: "contact-glazier-a" },
        ],
      },
    },
  });
}

describe("summarizeCasaOpsGraph", () => {
  it("returns zeroed counts for an empty graph", () => {
    expect(summarizeCasaOpsGraph(createEmptyGraph())).toEqual({
      spaces: 0,
      gates: 0,
      deliverables: 0,
      tasks: 0,
      bundles: 0,
      contacts: 0,
      edges: 0,
      timeline_entries: 0,
      reference_specs: 0,
      cancellation_reviews: 0,
    });
  });

  it("accurately counts all 6 entity maps, aggregates all 6 edge arrays, and counts auxiliary lists", () => {
    const graph = createFullSyntheticGraph();
    expect(summarizeCasaOpsGraph(graph)).toEqual({
      spaces: 2,
      gates: 1,
      deliverables: 1,
      tasks: 3,
      bundles: 1,
      contacts: 3,
      edges: 12, // 2 in_space + 2 depends_on + 1 fulfills + 1 advances + 2 in_bundle + 4 has_contact
      timeline_entries: 2,
      reference_specs: 1,
      cancellation_reviews: 2,
    });
  });
});

describe("CasaOps storage factory defaults", () => {
  it("supports zero-argument construction and explicit schemaVersion pass-through", async () => {
    const defaultMemory = createCasaOpsMemoryStorage();
    const defaultIdb = createCasaOpsIndexedDbStorage();
    const explicitMemory = createCasaOpsMemoryStorage({ schemaVersion: SCHEMA_VERSION });
    const explicitIdb = createCasaOpsIndexedDbStorage({
      indexedDB: new IDBFactory(),
      dbName: "casaops-default-schema-check",
      schemaVersion: SCHEMA_VERSION,
    });

    try {
      expect(defaultMemory.persistence_mode).toBe("volatile");
      expect(defaultIdb.persistence_mode).toBe("persistent");
      const memLoad = await defaultMemory.load();
      expect(memLoad.ok).toBe(true);
      const explicitMemLoad = await explicitMemory.load();
      expect(explicitMemLoad.ok).toBe(true);
      const explicitIdbLoad = await explicitIdb.load();
      expect(explicitIdbLoad.ok).toBe(true);
    } finally {
      defaultMemory.close();
      defaultIdb.close();
      explicitMemory.close();
      explicitIdb.close();
    }
  });
});

interface AdapterFactoryEntry {
  readonly label: string;
  readonly expectedPersistenceMode: PersistenceMode;
  readonly create: (options?: {
    readonly clock?: () => IsoTimestamp;
    readonly localDateClock?: () => IsoDate;
    readonly maxJsonBytes?: number;
  }) => StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
}

let dbCounter = 0;

const ADAPTER_FACTORIES: readonly AdapterFactoryEntry[] = [
  {
    label: "IndexedDbStorageAdapter (persistent)",
    expectedPersistenceMode: "persistent",
    create: (options) => {
      dbCounter += 1;
      return createCasaOpsIndexedDbStorage({
        indexedDB: new IDBFactory(),
        dbName: `casaops-parity-${dbCounter}`,
        clock: options?.clock ?? (() => T1),
        localDateClock: options?.localDateClock ?? (() => LOCAL_DATE),
        ...(options?.maxJsonBytes !== undefined ? { maxJsonBytes: options.maxJsonBytes } : {}),
      });
    },
  },
  {
    label: "InMemoryStorageAdapter (volatile)",
    expectedPersistenceMode: "volatile",
    create: (options) =>
      createCasaOpsMemoryStorage({
        clock: options?.clock ?? (() => T1),
        localDateClock: options?.localDateClock ?? (() => LOCAL_DATE),
        ...(options?.maxJsonBytes !== undefined ? { maxJsonBytes: options.maxJsonBytes } : {}),
      }),
  },
];

describe.each(ADAPTER_FACTORIES)(
  "CasaOps storage parity suite: $label",
  ({ expectedPersistenceMode, create }) => {
    it("AC-9: exposes expected persistence_mode", () => {
      const adapter = create();
      try {
        expect(adapter.persistence_mode).toBe(expectedPersistenceMode);
      } finally {
        adapter.close();
      }
    });

    it("AC-2: preserves lossless full CasaOpsGraph round-trip with identical payload_checksum and zero BackupMetadata leakage", async () => {
      const adapter = create({ clock: () => T1, localDateClock: () => LOCAL_DATE });
      try {
        const graph = createFullSyntheticGraph();
        const envelope = createSnapshotEnvelope(graph, T0);

        const saveResult = await adapter.save(envelope, { now: T1 });
        expect(saveResult.ok).toBe(true);
        if (!saveResult.ok) return;
        const originalChecksum = saveResult.value.meta.payload_checksum;
        expect(originalChecksum).toMatch(/^[0-9a-f]{64}$/);

        const exportResult = await adapter.exportJson({ now: T2, local_date: LOCAL_DATE });
        expect(exportResult.ok).toBe(true);
        if (!exportResult.ok) return;

        const parsedExport = JSON.parse(exportResult.value.json) as Record<string, unknown>;
        expect(Object.keys(parsedExport).sort()).toEqual([
          "exported_at",
          "payload",
          "schema_version",
        ]);
        expect(parsedExport.revision).toBeUndefined();
        expect(parsedExport.last_exported_at).toBeUndefined();
        expect(parsedExport.unexported_change_count).toBeUndefined();
        expect(parsedExport.payload_checksum).toBeUndefined();

        const clearResult = await adapter.clear({ expected_revision: saveResult.value.revision });
        expect(clearResult.ok).toBe(true);

        const loadedAfterClear = await adapter.load();
        expect(loadedAfterClear.ok).toBe(true);
        if (!loadedAfterClear.ok) return;
        expect(loadedAfterClear.value.snapshot).toBeNull();

        const importResult = await adapter.commitImport(exportResult.value.json, {
          expected_revision: loadedAfterClear.value.meta.revision,
          now: T3,
        });
        expect(importResult.ok).toBe(true);
        if (!importResult.ok) return;
        expect(importResult.value.meta.payload_checksum).toBe(originalChecksum);

        const loadedAfterImport = await adapter.load();
        expect(loadedAfterImport.ok).toBe(true);
        if (!loadedAfterImport.ok) return;
        expect(loadedAfterImport.value.snapshot?.schema_version).toBe(SCHEMA_VERSION);
        expect(loadedAfterImport.value.snapshot?.payload).toEqual(graph);
        expect(loadedAfterImport.value.meta.payload_checksum).toBe(originalChecksum);
      } finally {
        adapter.close();
      }
    });

    it("AC-3: normalizes full §5.2 synthetic Day-1 seed via previewImport -> commitImport -> load", async () => {
      const adapter = create({ clock: () => T1, localDateClock: () => LOCAL_DATE });
      try {
        const seedJson = createDay1SeedJson(T0);

        const preview = await adapter.previewImport(seedJson);
        expect(preview.ok).toBe(true);
        if (!preview.ok) return;
        expect(preview.value.normalized_defaults_applied).toBe(true);
        expect(preview.value.current_state).toBe("empty");
        expect(preview.value.has_existing_data).toBe(false);
        expect(preview.value.incoming_summary).toEqual({
          spaces: 1,
          gates: 1,
          deliverables: 1,
          tasks: 2,
          bundles: 1,
          contacts: 1,
          edges: 8,
          timeline_entries: 0,
          reference_specs: 0,
          cancellation_reviews: 0,
        });

        // previewImport must execute zero mutations
        const beforeCommit = await adapter.load();
        expect(beforeCommit.ok).toBe(true);
        if (!beforeCommit.ok) return;
        expect(beforeCommit.value.snapshot).toBeNull();

        const committed = await adapter.commitImport(seedJson, { now: T1 });
        expect(committed.ok).toBe(true);
        if (!committed.ok) return;
        expect(committed.value.normalized_defaults_applied).toBe(true);
        expect(committed.value.meta.first_modified_at).toBeNull();
        expect(committed.value.meta.unexported_change_count).toBe(0);

        const loaded = await adapter.load();
        expect(loaded.ok).toBe(true);
        if (!loaded.ok) return;
        expect(loaded.value.snapshot).not.toBeNull();
        if (loaded.value.snapshot === null) return;
        const payload = loaded.value.snapshot.payload;
        expect(payload.spaces["space-bath-1"]).toEqual({
          id: "space-bath-1",
          title: "Bath 1",
          description: "",
          parent_id: null,
          created_at: T0,
          updated_at: T0,
        });
        expect(payload.gates["gate-delivery-window"]?.unlock_date).toBe("2026-10-15");
        expect(payload.edges.advances).toEqual([]);
        expect(payload.timeline).toEqual([]);
        expect(payload.reference_specs).toEqual([]);
        expect(payload.cancellation_reviews).toEqual([]);
      } finally {
        adapter.close();
      }
    });

    it("AC-3: atomically rejects simultaneous 3-error broken seed in one pass with payload.-prefixed issues and leaves local state untouched", async () => {
      const adapter = create({ clock: () => T1, localDateClock: () => LOCAL_DATE });
      try {
        const baselineGraph = createFullSyntheticGraph();
        const baselineSave = await adapter.save(createSnapshotEnvelope(baselineGraph, T0), {
          now: T1,
        });
        expect(baselineSave.ok).toBe(true);
        if (!baselineSave.ok) return;

        const brokenSeed = JSON.stringify({
          schema_version: 1,
          exported_at: T2,
          payload: {
            deliverables: {
              "deliv-shower": {
                title: "Shower Enclosure",
                status: "planned",
                // Error 2: missing required priority
              },
            },
            tasks: {
              "task-a": {
                title: "Task A",
                execution_type: "outreach",
                status: "todo",
                priority: "P2",
                ball_in_court: "me",
                due_date: "2026-10-05", // Error 1: unknown field typo (should hint follow_up_date)
              },
              "task-b": {
                title: "Task B",
                execution_type: "diy",
                status: "todo",
                priority: "P2",
                ball_in_court: "me",
              },
            },
            edges: {
              // Error 3: G_prec circular dependency cycle
              depends_on: [
                { from_id: "task-a", to_id: "task-b" },
                { from_id: "task-b", to_id: "task-a" },
              ],
            },
          },
        });

        const previewResult = await adapter.previewImport(brokenSeed);
        expect(previewResult.ok).toBe(false);
        if (previewResult.ok) return;
        expect(previewResult.error.code).toBe("INVALID_SNAPSHOT");
        const previewIssues = previewResult.error.issues ?? [];
        expect(previewIssues.length).toBeGreaterThanOrEqual(3);
        expect(previewIssues.every((issue) => issue.path.startsWith("payload."))).toBe(true);

        const unknownFieldIssue = previewIssues.find(
          (issue) =>
            issue.code === "UNKNOWN_FIELD" && issue.path === "payload.tasks.task-a.due_date",
        );
        expect(unknownFieldIssue).toBeDefined();
        expect(unknownFieldIssue?.allowed_fields).toContain("follow_up_date");

        const missingPriorityIssue = previewIssues.find(
          (issue) => issue.path === "payload.deliverables.deliv-shower.priority",
        );
        expect(missingPriorityIssue).toBeDefined();

        const cycleIssue = previewIssues.find(
          (issue) => issue.code === "G_PREC_CYCLE" && issue.path === "payload.g_prec",
        );
        expect(cycleIssue).toBeDefined();

        const commitResult = await adapter.commitImport(brokenSeed, { now: T2 });
        expect(commitResult.ok).toBe(false);
        if (commitResult.ok) return;
        expect(commitResult.error.code).toBe("INVALID_SNAPSHOT");
        expect(commitResult.error.issues).toEqual(previewIssues);

        // Local state must remain 100% untouched
        const afterFailure = await adapter.load();
        expect(afterFailure.ok).toBe(true);
        if (!afterFailure.ok) return;
        expect(afterFailure.value.meta.revision).toBe(baselineSave.value.revision);
        expect(afterFailure.value.snapshot?.payload).toEqual(baselineGraph);
      } finally {
        adapter.close();
      }
    });

    it("AC-3: atomically rejects malformed JSON, oversized payloads, mismatched IDs, forest cycles, and containment violations", async () => {
      const adapter = create({
        clock: () => T1,
        localDateClock: () => LOCAL_DATE,
        maxJsonBytes: 4096,
      });
      try {
        const badJson = await adapter.commitImport("{not valid json");
        expect(badJson.ok).toBe(false);
        if (!badJson.ok) expect(badJson.error.code).toBe("INVALID_JSON");

        const hugePayload = JSON.stringify({
          schema_version: 1,
          exported_at: T0,
          payload: { spaces: { s1: { title: "A".repeat(5000) } } },
        });
        const tooLarge = await adapter.previewImport(hugePayload);
        expect(tooLarge.ok).toBe(false);
        if (!tooLarge.ok) expect(tooLarge.error.code).toBe("PAYLOAD_TOO_LARGE");

        const mismatchedId = JSON.stringify({
          schema_version: 1,
          exported_at: T0,
          payload: {
            spaces: { "space-a": { id: "space-b", title: "Mismatch" } },
          },
        });
        const mismatchResult = await adapter.previewImport(mismatchedId);
        expect(mismatchResult.ok).toBe(false);
        if (!mismatchResult.ok) expect(mismatchResult.error.code).toBe("INVALID_SNAPSHOT");

        const forestCycle = JSON.stringify({
          schema_version: 1,
          exported_at: T0,
          payload: {
            spaces: {
              "space-a": { title: "Space A", parent_id: "space-b" },
              "space-b": { title: "Space B", parent_id: "space-a" },
            },
          },
        });
        const forestResult = await adapter.previewImport(forestCycle);
        expect(forestResult.ok).toBe(false);
        if (!forestResult.ok) {
          expect(forestResult.error.code).toBe("INVALID_SNAPSHOT");
          expect(forestResult.error.issues?.some((issue) => issue.code === "FOREST_CYCLE")).toBe(
            true,
          );
        }

        const containmentViolation = JSON.stringify({
          schema_version: 1,
          exported_at: T0,
          payload: {
            deliverables: {
              "deliv-1": { title: "Done Deliverable", status: "done", priority: "P1" },
            },
            tasks: {
              "task-1": {
                title: "Open Task",
                execution_type: "diy",
                status: "todo",
                priority: "P1",
                ball_in_court: "me",
              },
            },
            edges: {
              fulfills: [{ task_id: "task-1", deliverable_id: "deliv-1" }],
            },
          },
        });
        const containmentResult = await adapter.previewImport(containmentViolation);
        expect(containmentResult.ok).toBe(false);
        if (!containmentResult.ok) {
          expect(containmentResult.error.code).toBe("INVALID_SNAPSHOT");
          expect(
            containmentResult.error.issues?.some(
              (issue) => issue.code === "CONTAINMENT_INCONSISTENCY",
            ),
          ).toBe(true);
        }
      } finally {
        adapter.close();
      }
    });

    it("AC-4: computes accurate previewImport risk cues (is_identical_to_current, is_incoming_older_than_current) and exports raw stored JSON", async () => {
      const adapter = create({ clock: () => T3, localDateClock: () => LOCAL_DATE });
      try {
        // Import an older seed (exported_at = T1) at wall clock T3
        const olderSeed = createDay1SeedJson(T1);
        const importedOlder = await adapter.commitImport(olderSeed, { now: T3 });
        expect(importedOlder.ok).toBe(true);

        // Identical payload preview
        const identicalPreview = await adapter.previewImport(olderSeed);
        expect(identicalPreview.ok).toBe(true);
        if (!identicalPreview.ok) return;
        expect(identicalPreview.value.is_identical_to_current).toBe(true);
        expect(identicalPreview.value.is_incoming_older_than_current).toBe(false);

        // Replacing an accidental stale import (T1, imported at T3) with a newer backup (T2 < T3)
        // must NOT trigger a false "older" warning because current has zero local edits since import
        const newerBackup = createDay1SeedJson(T2);
        const newerPreview = await adapter.previewImport(newerBackup);
        expect(newerPreview.ok).toBe(true);
        if (!newerPreview.ok) return;
        expect(newerPreview.value.is_incoming_older_than_current).toBe(false);

        // Previewing an even older backup (T0 < T1) MUST warn
        const oldestBackup = createDay1SeedJson(T0);
        const oldestPreview = await adapter.previewImport(oldestBackup);
        expect(oldestPreview.ok).toBe(true);
        if (!oldestPreview.ok) return;
        expect(oldestPreview.value.is_incoming_older_than_current).toBe(true);

        // After a local edit at T4, comparing incoming T2 < T4 warns
        const modifiedGraph = createFullSyntheticGraph();
        const saved = await adapter.save(createSnapshotEnvelope(modifiedGraph, T4), { now: T4 });
        expect(saved.ok).toBe(true);

        const afterEditPreview = await adapter.previewImport(newerBackup);
        expect(afterEditPreview.ok).toBe(true);
        if (!afterEditPreview.ok) return;
        expect(afterEditPreview.value.is_identical_to_current).toBe(false);
        expect(afterEditPreview.value.is_incoming_older_than_current).toBe(true);
        expect(afterEditPreview.value.current_unexported_change_count).toBe(1);

        // Raw recovery export
        const rawExport = await adapter.exportRawStoredJson({ local_date: LOCAL_DATE });
        expect(rawExport.ok).toBe(true);
        if (!rawExport.ok) return;
        expect(rawExport.value.filename).toBe(`casaops-raw-recovery-${LOCAL_DATE}.json`);
        expect(rawExport.value.byte_size).toBeGreaterThan(0);
        expect(() => JSON.parse(rawExport.value.json)).not.toThrow();
      } finally {
        adapter.close();
      }
    });

    it("AC-5: supports reversible pre_import_backup <-> post_restore_redo swap, freshness restoration, and post-save redo auto-cleanup", async () => {
      const adapter = create({ clock: () => T1, localDateClock: () => LOCAL_DATE });
      try {
        // Save initial graph, export it, then apply 2 local edits
        const initialGraph = createEmptyGraph();
        const s1 = await adapter.save(createSnapshotEnvelope(initialGraph, T0), { now: T0 });
        expect(s1.ok).toBe(true);

        const exp = await adapter.exportJson({ now: T1, local_date: LOCAL_DATE });
        expect(exp.ok).toBe(true);

        const edit1Graph = createFullSyntheticGraph();
        const s2 = await adapter.save(createSnapshotEnvelope(edit1Graph, T2), { now: T2 });
        expect(s2.ok).toBe(true);

        const edit2Graph: CasaOpsGraph = {
          ...edit1Graph,
          spaces: {
            ...edit1Graph.spaces,
            "space-kitchen": {
              id: "space-kitchen",
              title: "Kitchen",
              description: "",
              parent_id: null,
              created_at: T3,
              updated_at: T3,
            },
          },
        };
        const s3 = await adapter.save(createSnapshotEnvelope(edit2Graph, T3), { now: T3 });
        expect(s3.ok).toBe(true);
        if (!s3.ok) return;
        expect(s3.value.meta.unexported_change_count).toBe(2);
        expect(s3.value.meta.first_modified_at).toBe(T2);
        expect(s3.value.meta.last_exported_at).toBe(T1);

        // Commit import over existing edited data -> stores pre_import_backup
        const imported = await adapter.commitImport(createDay1SeedJson(T3), { now: T4 });
        expect(imported.ok).toBe(true);
        if (!imported.ok) return;
        expect(imported.value.pre_import_backup_saved).toBe(true);

        const backupSummary = await adapter.getPreImportBackupSummary();
        expect(backupSummary.ok).toBe(true);
        if (!backupSummary.ok) return;
        expect(backupSummary.value).not.toBeNull();
        expect(backupSummary.value?.kind).toBe("pre_import_backup");
        expect(backupSummary.value?.original_last_modified_at).toBe(T3);
        expect(backupSummary.value?.original_unexported_change_count).toBe(2);
        expect(backupSummary.value?.summary?.spaces).toBe(3);

        // Saving while slot is "pre_import_backup" must preserve the slot
        const seedLoaded = await adapter.load();
        expect(seedLoaded.ok).toBe(true);
        if (!seedLoaded.ok || seedLoaded.value.snapshot === null) return;
        const preserveCheckSave = await adapter.save(
          createSnapshotEnvelope(
            {
              ...seedLoaded.value.snapshot.payload,
              spaces: {
                ...seedLoaded.value.snapshot.payload.spaces,
                "space-hall": {
                  id: "space-hall",
                  title: "Hallway",
                  description: "",
                  parent_id: null,
                  created_at: T4,
                  updated_at: T4,
                },
              },
            },
            T4,
          ),
          { now: T4 },
        );
        expect(preserveCheckSave.ok).toBe(true);
        const stillHasPreImport = await adapter.getPreImportBackupSummary();
        expect(stillHasPreImport.ok).toBe(true);
        if (!stillHasPreImport.ok) return;
        expect(stillHasPreImport.value?.kind).toBe("pre_import_backup");

        // Restore pre_import_backup -> exact freshness restored, slot swaps to post_restore_redo
        const restored = await adapter.restorePreImportBackup({ now: T5 });
        expect(restored.ok).toBe(true);
        if (!restored.ok) return;
        expect(restored.value.restored_from_kind).toBe("pre_import_backup");
        expect(restored.value.swapped_backup_kind).toBe("post_restore_redo");
        expect(restored.value.snapshot.payload).toEqual(edit2Graph);
        expect(restored.value.meta.last_exported_at).toBe(T1);
        expect(restored.value.meta.unexported_change_count).toBe(2);
        expect(restored.value.meta.first_modified_at).toBe(T2);

        const redoSummary = await adapter.getPreImportBackupSummary();
        expect(redoSummary.ok).toBe(true);
        if (!redoSummary.ok) return;
        expect(redoSummary.value?.kind).toBe("post_restore_redo");

        // Redo restores the swapped snapshot and flips back to pre_import_backup
        const redone = await adapter.restorePreImportBackup({ now: T5 });
        expect(redone.ok).toBe(true);
        if (!redone.ok) return;
        expect(redone.value.restored_from_kind).toBe("post_restore_redo");
        expect(redone.value.swapped_backup_kind).toBe("pre_import_backup");

        // Undo again so slot is post_restore_redo, then save() must auto-clear it
        const undoneAgain = await adapter.restorePreImportBackup({ now: T5 });
        expect(undoneAgain.ok).toBe(true);

        const nextEditSave = await adapter.save(createSnapshotEnvelope(initialGraph, T5), {
          now: T5,
        });
        expect(nextEditSave.ok).toBe(true);

        const afterSaveSlot = await adapter.getPreImportBackupSummary();
        expect(afterSaveSlot.ok).toBe(true);
        if (!afterSaveSlot.ok) return;
        expect(afterSaveSlot.value).toBeNull();

        // clearPreImportBackup is idempotent and does not bump revision
        const metaBeforeClear = await adapter.getMetadata();
        expect(metaBeforeClear.ok).toBe(true);
        const clearSlot = await adapter.clearPreImportBackup();
        expect(clearSlot.ok).toBe(true);
        const metaAfterClear = await adapter.getMetadata();
        expect(metaAfterClear.ok).toBe(true);
        if (metaBeforeClear.ok && metaAfterClear.ok) {
          expect(metaAfterClear.value.revision).toBe(metaBeforeClear.value.revision);
        }
      } finally {
        adapter.close();
      }
    });

    it("AC-7: supports no-op save skipping, deferred markExported, dismissBackupNudge, and freshness evaluation parity", async () => {
      const adapter = create({ clock: () => T1, localDateClock: () => LOCAL_DATE });
      try {
        const graph = createFullSyntheticGraph();
        const firstSave = await adapter.save(createSnapshotEnvelope(graph, T0), { now: T1 });
        expect(firstSave.ok).toBe(true);
        if (!firstSave.ok) return;
        expect(firstSave.value.changed).toBe(true);
        expect(firstSave.value.meta.unexported_change_count).toBe(1);

        // Identical no-op save does not increment unexported_change_count
        const noopSave = await adapter.save(createSnapshotEnvelope(graph, T1), { now: T2 });
        expect(noopSave.ok).toBe(true);
        if (!noopSave.ok) return;
        expect(noopSave.value.changed).toBe(false);
        expect(noopSave.value.meta.unexported_change_count).toBe(1);

        // Freshness check aligns with persistence_mode
        const freshnessBeforeDismiss = evaluateBackupFreshness(noopSave.value.meta, T2, {
          persistence_mode: adapter.persistence_mode,
        });
        expect(freshnessBeforeDismiss.ok).toBe(true);
        if (!freshnessBeforeDismiss.ok) return;
        if (adapter.persistence_mode === "volatile") {
          expect(freshnessBeforeDismiss.value.should_nudge).toBe(true);
          expect(freshnessBeforeDismiss.value.nudge_reason).toBe("volatile_storage");
        } else {
          expect(freshnessBeforeDismiss.value.should_nudge).toBe(false);
        }

        const dismissed = await adapter.dismissBackupNudge(T2);
        expect(dismissed.ok).toBe(true);
        if (!dismissed.ok) return;
        expect(dismissed.value.nudge_dismissed_at).toBe(T2);
        expect(dismissed.value.nudge_dismissed_change_count).toBe(1);

        const freshnessAfterDismiss = evaluateBackupFreshness(dismissed.value, T2, {
          persistence_mode: adapter.persistence_mode,
        });
        expect(freshnessAfterDismiss.ok).toBe(true);
        if (!freshnessAfterDismiss.ok) return;
        expect(freshnessAfterDismiss.value.should_nudge).toBe(false);

        // Deferred export (record_export: false) + explicit markExported confirmation
        const deferredExport = await adapter.exportJson({
          now: T3,
          local_date: LOCAL_DATE,
          record_export: false,
        });
        expect(deferredExport.ok).toBe(true);
        if (!deferredExport.ok) return;
        expect(deferredExport.value.metadata_updated).toBe(false);
        expect(deferredExport.value.meta.unexported_change_count).toBe(1);

        const marked = await adapter.markExported({
          expected_revision: deferredExport.value.revision,
          now: T3,
        });
        expect(marked.ok).toBe(true);
        if (!marked.ok) return;
        expect(marked.value.metadata_updated).toBe(true);
        expect(marked.value.meta.unexported_change_count).toBe(0);
        expect(marked.value.meta.last_exported_at).toBe(T3);
      } finally {
        adapter.close();
      }
    });

    it("AC-8: enforces post-clear() revision handoff and rejects stale expected_revision with REVISION_CONFLICT", async () => {
      const adapter = create({ clock: () => T1, localDateClock: () => LOCAL_DATE });
      try {
        const graph = createEmptyGraph();
        const saved = await adapter.save(createSnapshotEnvelope(graph, T0), { now: T1 });
        expect(saved.ok).toBe(true);
        if (!saved.ok) return;
        expect(saved.value.revision).toBe(1);

        const cleared = await adapter.clear({ expected_revision: 1 });
        expect(cleared.ok).toBe(true);

        const loadedAfterClear = await adapter.load();
        expect(loadedAfterClear.ok).toBe(true);
        if (!loadedAfterClear.ok) return;
        expect(loadedAfterClear.value.snapshot).toBeNull();
        expect(loadedAfterClear.value.meta.revision).toBe(2);

        // Stale revision fails atomically on save, clear, and commitImport
        const staleSave = await adapter.save(createSnapshotEnvelope(graph, T1), {
          expected_revision: 1,
          now: T2,
        });
        expect(staleSave.ok).toBe(false);
        if (!staleSave.ok) {
          expect(staleSave.error.code).toBe("REVISION_CONFLICT");
          expect(staleSave.error.expected_revision).toBe(1);
          expect(staleSave.error.actual_revision).toBe(2);
        }

        const staleClear = await adapter.clear({ expected_revision: 1 });
        expect(staleClear.ok).toBe(false);
        if (!staleClear.ok) expect(staleClear.error.code).toBe("REVISION_CONFLICT");

        const staleImport = await adapter.commitImport(createDay1SeedJson(T0), {
          expected_revision: 1,
          now: T2,
        });
        expect(staleImport.ok).toBe(false);
        if (!staleImport.ok) expect(staleImport.error.code).toBe("REVISION_CONFLICT");

        // Using the handoff revision from load() succeeds
        const validSave = await adapter.save(createSnapshotEnvelope(graph, T2), {
          expected_revision: loadedAfterClear.value.meta.revision,
          now: T2,
        });
        expect(validSave.ok).toBe(true);
        if (!validSave.ok) return;
        expect(validSave.value.revision).toBe(3);
      } finally {
        adapter.close();
      }
    });
  },
);

import { describe, expect, it } from "vitest";
import {
  buildTestGraph,
  createSyntheticDomainModelGraph,
  DEFAULT_NOW,
  makeBundle,
  makeContact,
  makeDeliverable,
  makeFixture,
  makeFloorPlan,
  makeGate,
  makeMediaRef,
  makeRegion,
  makeSpace,
  makeTask,
  SYNTHETIC_SHA256,
} from "../test/domainFixtures";
import { createEmptyGraph } from "./graph";
import { createSnapshotEnvelope, SCHEMA_VERSION, validateTypedSnapshotEnvelope } from "./snapshot";
import type { CasaOpsGraph } from "./types";
import {
  createGraphPayloadValidator,
  validateGraph,
  validateGraphSnapshotEnvelope,
} from "./validate";

describe("validateGraph", () => {
  it("accepts an empty graph and the full synthetic domain-model graph", () => {
    const empty = createEmptyGraph();
    const emptyResult = validateGraph(empty);
    expect(emptyResult.ok).toBe(true);
    if (emptyResult.ok) {
      expect(emptyResult.value).toEqual(empty);
    }

    const synthetic = createSyntheticDomainModelGraph();
    const syntheticResult = validateGraph(synthetic);
    expect(syntheticResult.ok).toBe(true);
    if (syntheticResult.ok) {
      expect(syntheticResult.value).toEqual(synthetic);
    }
  });

  it("rejects non-object root inputs and malformed top-level collections", () => {
    for (const invalidRoot of [null, undefined, "graph", 42, []]) {
      const result = validateGraph(invalidRoot);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toHaveLength(1);
        expect(result.error[0]?.code).toBe("INVALID_FIELD");
        expect(result.error[0]?.path).toBe("");
      }
    }

    const badRoot = validateGraph({
      spaces: [],
      gates: null,
      deliverables: "bad",
      tasks: 123,
      bundles: false,
      contacts: undefined,
      edges: [],
      timeline: {},
      reference_specs: "nope",
      cancellation_reviews: null,
    });
    expect(badRoot.ok).toBe(false);
    if (!badRoot.ok) {
      const paths = badRoot.error.map((issue) => issue.path);
      expect(paths).toEqual(
        expect.arrayContaining([
          "spaces",
          "gates",
          "deliverables",
          "tasks",
          "bundles",
          "contacts",
          "edges",
          "timeline",
          "reference_specs",
          "cancellation_reviews",
        ]),
      );
    }

    const badEdgeArrays = validateGraph({
      ...createEmptyGraph(),
      edges: {
        depends_on: "bad",
        fulfills: null,
        advances: {},
        in_space: 1,
        in_bundle: false,
        has_contact: undefined,
      },
    });
    expect(badEdgeArrays.ok).toBe(false);
    if (!badEdgeArrays.ok) {
      expect(badEdgeArrays.error.map((issue) => issue.path)).toEqual(
        expect.arrayContaining([
          "edges.depends_on",
          "edges.fulfills",
          "edges.advances",
          "edges.in_space",
          "edges.in_bundle",
          "edges.has_contact",
        ]),
      );
    }
  });

  it("validates entity keys, IDs, cross-map uniqueness, strings, enums, dates, and timestamps", () => {
    const raw = {
      ...createEmptyGraph(),
      spaces: {
        " ": makeSpace(" "),
        " S_PAD ": makeSpace(" S_PAD "),
        S_NON_OBJ: "not-an-object",
        S_MISMATCH: {
          ...makeSpace("S_OTHER"),
          title: "   ",
          description: 123,
          parent_id: 99,
          created_at: "2026-02-29T12:00:00Z",
          updated_at: 456,
        },
        S_DUP: makeSpace("S_DUP"),
      },
      gates: {
        S_DUP: makeGate("S_DUP"),
        G_BAD: {
          ...makeGate("G_BAD"),
          id: 77,
          title: "",
          description: null,
          parent_id: "bad\u0007id",
          status: "open",
          unlock_date: "2026-02-29",
          ball_in_court: "vendor",
          follow_up_date: "2026-04-31",
          priority: "P9",
          created_at: "not-a-ts",
          updated_at: "2026-13-01T00:00:00Z",
        },
        G_LEAP: makeGate("G_LEAP", {
          unlock_date: "2028-02-29",
          follow_up_date: "2028-02-29",
          priority: "P1",
        }),
      },
      deliverables: {
        D_BAD: {
          ...makeDeliverable("D_BAD"),
          id: " ",
          title: 42,
          description: false,
          status: "todo",
          priority: null,
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
      tasks: {
        T_BAD: {
          ...makeTask("T_BAD"),
          title: "",
          description: {},
          parent_id: "",
          execution_type: "magic",
          status: "planned",
          priority: "P4",
          ball_in_court: "none",
          follow_up_date: 12345,
          scheduled_date: "2026-02-29",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
        T_BAD_SCHED_TYPE: {
          ...makeTask("T_BAD_SCHED_TYPE"),
          scheduled_date: 20260514,
        },
        T_VALID_SCHED: makeTask("T_VALID_SCHED", {
          scheduled_date: "2028-02-29",
        }),
      },
      bundles: {
        B_BAD: {
          ...makeBundle("B_BAD"),
          title: "",
          description: 1,
          kind: "unknown_kind",
          notes: null,
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
      contacts: {
        C_BAD: {
          ...makeContact("C_BAD"),
          name: "  ",
          role_or_trade: 1,
          phone: 2,
          email: 3,
          notes: 4,
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
    };

    const result = validateGraph(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const byPath = new Map(result.error.map((issue) => [issue.path, issue.code]));
      expect(byPath.get("spaces. ")).toBe("INVALID_ENTITY_ID");
      expect(byPath.get("spaces. S_PAD ")).toBe("INVALID_ENTITY_ID");
      expect(byPath.get("spaces.S_NON_OBJ")).toBe("INVALID_FIELD");
      expect(byPath.get("spaces.S_MISMATCH.id")).toBe("INVALID_ENTITY_ID");
      expect(byPath.get("spaces.S_MISMATCH.title")).toBe("INVALID_FIELD");
      expect(byPath.get("spaces.S_MISMATCH.description")).toBe("INVALID_FIELD");
      expect(byPath.get("spaces.S_MISMATCH.parent_id")).toBe("INVALID_ENTITY_ID");
      expect(byPath.get("spaces.S_MISMATCH.created_at")).toBe("INVALID_TIMESTAMP");
      expect(byPath.get("spaces.S_MISMATCH.updated_at")).toBe("INVALID_TIMESTAMP");
      expect(byPath.get("gates.S_DUP")).toBe("DUPLICATE_ENTITY_ID");
      expect(byPath.get("gates.G_BAD.id")).toBe("INVALID_ENTITY_ID");
      expect(byPath.get("gates.G_BAD.status")).toBe("INVALID_FIELD");
      expect(byPath.get("gates.G_BAD.unlock_date")).toBe("INVALID_DATE");
      expect(byPath.get("gates.G_BAD.ball_in_court")).toBe("INVALID_FIELD");
      expect(byPath.get("gates.G_BAD.follow_up_date")).toBe("INVALID_DATE");
      expect(byPath.get("gates.G_BAD.priority")).toBe("INVALID_FIELD");
      expect(byPath.get("gates.G_BAD.parent_id")).toBe("INVALID_ENTITY_ID");
      expect(byPath.has("gates.G_LEAP.unlock_date")).toBe(false);
      expect(byPath.get("deliverables.D_BAD.id")).toBe("INVALID_ENTITY_ID");
      expect(byPath.get("deliverables.D_BAD.status")).toBe("INVALID_FIELD");
      expect(byPath.get("deliverables.D_BAD.priority")).toBe("INVALID_FIELD");
      expect(byPath.get("tasks.T_BAD.execution_type")).toBe("INVALID_FIELD");
      expect(byPath.get("tasks.T_BAD.status")).toBe("INVALID_FIELD");
      expect(byPath.get("tasks.T_BAD.ball_in_court")).toBe("INVALID_FIELD");
      expect(byPath.get("tasks.T_BAD.follow_up_date")).toBe("INVALID_DATE");
      expect(byPath.get("tasks.T_BAD.scheduled_date")).toBe("INVALID_DATE");
      expect(byPath.get("tasks.T_BAD_SCHED_TYPE.scheduled_date")).toBe("INVALID_DATE");
      expect(byPath.has("tasks.T_VALID_SCHED.scheduled_date")).toBe(false);
      expect(byPath.get("bundles.B_BAD.kind")).toBe("INVALID_FIELD");
      expect(byPath.get("bundles.B_BAD.notes")).toBe("INVALID_FIELD");
      expect(byPath.get("contacts.C_BAD.name")).toBe("INVALID_FIELD");
      expect(byPath.get("contacts.C_BAD.role_or_trade")).toBe("INVALID_FIELD");
      expect(byPath.get("contacts.C_BAD.phone")).toBe("INVALID_FIELD");
      expect(byPath.get("contacts.C_BAD.email")).toBe("INVALID_FIELD");
      expect(byPath.get("contacts.C_BAD.notes")).toBe("INVALID_FIELD");
    }
  });

  it("validates parent_id references and reports self-parenting exactly once", () => {
    const graph = buildTestGraph({
      spaces: [
        makeSpace("S1", { parent_id: "S1" }),
        makeSpace("S2", { parent_id: "MISSING_SPACE" }),
        makeSpace("S3", { parent_id: "G1" }),
      ],
      gates: [makeGate("G1", { parent_id: "G1" }), makeGate("G2", { parent_id: "S1" })],
      tasks: [makeTask("T1", { parent_id: "T1" }), makeTask("T2", { parent_id: "MISSING_TASK" })],
    });

    const result = validateGraph(graph);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const selfRefs = result.error.filter((issue) => issue.code === "SELF_REFERENCE");
      expect(selfRefs).toHaveLength(3);
      expect(selfRefs.map((issue) => issue.path)).toEqual([
        "spaces.S1.parent_id",
        "gates.G1.parent_id",
        "tasks.T1.parent_id",
      ]);

      // Self-parenting must not produce duplicate FOREST_CYCLE or G_PREC_CYCLE issues.
      expect(result.error.some((issue) => issue.code === "FOREST_CYCLE")).toBe(false);
      expect(result.error.some((issue) => issue.code === "G_PREC_CYCLE")).toBe(false);

      const byPath = new Map(result.error.map((issue) => [issue.path, issue.code]));
      expect(byPath.get("spaces.S2.parent_id")).toBe("ENTITY_NOT_FOUND");
      expect(byPath.get("spaces.S3.parent_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("gates.G2.parent_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("tasks.T2.parent_id")).toBe("ENTITY_NOT_FOUND");
    }
  });

  it("validates all 6 edge lists for shape, endpoints, self-edges, duplicates, and has_contact.role", () => {
    const base = buildTestGraph({
      spaces: [makeSpace("S1")],
      gates: [makeGate("G1")],
      deliverables: [makeDeliverable("D1")],
      tasks: [makeTask("T1"), makeTask("T2")],
      bundles: [makeBundle("B1")],
      contacts: [makeContact("C1")],
    });

    const raw = {
      ...base,
      edges: {
        depends_on: [
          "bad-edge",
          { from_id: "T1", to_id: "T1" },
          { from_id: "S1", to_id: "MISSING" },
          { from_id: "T1", to_id: "T2" },
          { from_id: "T1", to_id: "T2" },
        ],
        fulfills: [
          null,
          { task_id: "D1", deliverable_id: "T1" },
          { task_id: "T1", deliverable_id: "D1" },
          { task_id: "T1", deliverable_id: "D1" },
        ],
        advances: [
          42,
          { task_id: "G1", gate_id: "T1" },
          { task_id: "T1", gate_id: "G1" },
          { task_id: "T1", gate_id: "G1" },
        ],
        in_space: [
          [],
          { entity_id: "G1", space_id: "T1" },
          { entity_id: "T1", space_id: "S1" },
          { entity_id: "T1", space_id: "S1" },
        ],
        in_bundle: [
          {},
          { entity_id: "G1", bundle_id: "B1" },
          { entity_id: "D1", bundle_id: "S1" },
          { entity_id: "D1", bundle_id: "B1" },
          { entity_id: "D1", bundle_id: "B1" },
        ],
        has_contact: [
          "bad",
          { entity_id: "D1", contact_id: "S1", role: "invalid_role" },
          { entity_id: "T1", contact_id: "C1", role: "selected" },
          { entity_id: "G1", contact_id: "C1", role: "candidate" },
          { entity_id: "B1", contact_id: "C1", role: "selected" },
          { entity_id: "B1", contact_id: "C1", role: "rejected" },
        ],
      },
    };

    const result = validateGraph(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const byPath = new Map(result.error.map((issue) => [issue.path, issue.code]));
      expect(byPath.get("edges.depends_on[0]")).toBe("INVALID_FIELD");
      expect(byPath.get("edges.depends_on[1]")).toBe("SELF_REFERENCE");
      expect(byPath.get("edges.depends_on[2].from_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("edges.depends_on[2].to_id")).toBe("ENTITY_NOT_FOUND");
      expect(byPath.get("edges.depends_on[4]")).toBe("DUPLICATE_EDGE");

      expect(byPath.get("edges.fulfills[0]")).toBe("INVALID_FIELD");
      expect(byPath.get("edges.fulfills[1].task_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("edges.fulfills[1].deliverable_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("edges.fulfills[3]")).toBe("DUPLICATE_EDGE");

      expect(byPath.get("edges.advances[0]")).toBe("INVALID_FIELD");
      expect(byPath.get("edges.advances[1].task_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("edges.advances[1].gate_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("edges.advances[3]")).toBe("DUPLICATE_EDGE");

      expect(byPath.get("edges.in_space[0]")).toBe("INVALID_FIELD");
      expect(byPath.get("edges.in_space[1].entity_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("edges.in_space[1].space_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("edges.in_space[3]")).toBe("DUPLICATE_EDGE");

      expect(byPath.get("edges.in_bundle[0].entity_id")).toBe("INVALID_ENTITY_ID");
      expect(byPath.get("edges.in_bundle[1].entity_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("edges.in_bundle[2].bundle_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("edges.in_bundle[4]")).toBe("DUPLICATE_EDGE");

      expect(byPath.get("edges.has_contact[0]")).toBe("INVALID_FIELD");
      expect(byPath.get("edges.has_contact[1].entity_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("edges.has_contact[1].contact_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("edges.has_contact[1].role")).toBe("INVALID_FIELD");
      expect(byPath.get("edges.has_contact[2].role")).toBe("INVALID_FIELD");
      expect(byPath.get("edges.has_contact[3].role")).toBe("INVALID_FIELD");
      expect(byPath.get("edges.has_contact[5]")).toBe("DUPLICATE_EDGE");
    }
  });

  it("enforces the Historical Audit Snapshot Rule on SystemTimelineEvent payloads", () => {
    // All nested audit IDs reference deleted (non-existent) entities, which MUST pass as long as ID syntax is valid.
    const validAuditGraph = buildTestGraph({
      tasks: [makeTask("T1")],
      gates: [makeGate("G1")],
      timeline: [
        {
          id: "TL_1",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "note",
          text: "Called contractor.",
        },
        {
          id: "TL_2",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: { type: "status_changed", from_status: "todo", to_status: "in_progress" },
        },
        {
          id: "TL_3",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: { type: "ball_in_court_flipped", from_owner: "me", to_owner: "external" },
        },
        {
          id: "TL_4",
          entity_id: "G1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: { type: "gate_unlocked", early_unlock: true },
        },
        {
          id: "TL_5",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: {
            type: "prerequisite_canceled",
            prerequisite_id: "DELETED_PREREQ_1",
            prerequisite_title: "Deleted Prerequisite",
          },
        },
        {
          id: "TL_6",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: {
            type: "auto_reopened",
            triggered_by_id: "DELETED_CHILD_1",
            triggered_by_title: "Deleted Child Task",
            from_status: "done",
            to_status: "in_progress",
          },
        },
        {
          id: "TL_7",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: {
            type: "discovery_expanded",
            spawned_ids: ["DELETED_SPAWN_1", "DELETED_SPAWN_2"],
          },
        },
        {
          id: "TL_8",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: {
            type: "bulk_wired_gate",
            gate_id: "DELETED_GATE_1",
            gate_title: "Deleted Gate",
            bundle_id: "DELETED_BUNDLE_1",
            bundle_title: "Deleted Bundle",
          },
        },
      ],
    });

    const okResult = validateGraph(validAuditGraph);
    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(okResult.value.timeline).toHaveLength(8);
    }

    // Invalid ID syntax inside nested audit snapshots MUST fail with INVALID_ENTITY_ID.
    const badAuditRaw = {
      ...buildTestGraph({ tasks: [makeTask("T1")] }),
      timeline: [
        "bad-entry",
        {
          id: "TL_DUP",
          entity_id: "MISSING_ENTITY",
          created_at: "2026-02-29T00:00:00Z",
          kind: "note",
          text: "   ",
        },
        {
          id: "TL_DUP",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "unknown",
        },
        {
          id: "TL_BAD_EVT_OBJ",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: null,
        },
        {
          id: "TL_BAD_EVT_TYPE",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: { type: "mystery" },
        },
        {
          id: "TL_BAD_STATUS",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: { type: "status_changed", from_status: "bad", to_status: "worse" },
        },
        {
          id: "TL_BAD_OWNER",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: { type: "ball_in_court_flipped", from_owner: "nobody", to_owner: 123 },
        },
        {
          id: "TL_BAD_UNLOCK",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: { type: "gate_unlocked", early_unlock: "yes" },
        },
        {
          id: "TL_BAD_PREREQ",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: {
            type: "prerequisite_canceled",
            prerequisite_id: "  ",
            prerequisite_title: "",
          },
        },
        {
          id: "TL_BAD_REOPEN",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: {
            type: "auto_reopened",
            triggered_by_id: "bad\u0000id",
            triggered_by_title: "",
            from_status: "nope",
            to_status: "nope",
          },
        },
        {
          id: "TL_BAD_SPAWN_ARRAY",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: {
            type: "discovery_expanded",
            spawned_ids: "not-array",
          },
        },
        {
          id: "TL_BAD_SPAWN_ITEM",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: {
            type: "discovery_expanded",
            spawned_ids: ["VALID_DELETED", ""],
          },
        },
        {
          id: "TL_BAD_BULK",
          entity_id: "T1",
          created_at: DEFAULT_NOW,
          kind: "system",
          event: {
            type: "bulk_wired_gate",
            gate_id: "",
            gate_title: "",
            bundle_id: 99,
            bundle_title: "",
          },
        },
      ],
    };

    const badResult = validateGraph(badAuditRaw);
    expect(badResult.ok).toBe(false);
    if (!badResult.ok) {
      const byPath = new Map(badResult.error.map((issue) => [issue.path, issue.code]));
      expect(byPath.get("timeline[0]")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[1].entity_id")).toBe("ENTITY_NOT_FOUND");
      expect(byPath.get("timeline[1].created_at")).toBe("INVALID_TIMESTAMP");
      expect(byPath.get("timeline[1].text")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[2].id")).toBe("DUPLICATE_ENTITY_ID");
      expect(byPath.get("timeline[2].kind")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[3].event")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[4].event.type")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[5].event.from_status")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[5].event.to_status")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[6].event.from_owner")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[6].event.to_owner")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[7].event.early_unlock")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[8].event.prerequisite_id")).toBe("INVALID_ENTITY_ID");
      expect(byPath.get("timeline[8].event.prerequisite_title")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[9].event.triggered_by_id")).toBe("INVALID_ENTITY_ID");
      expect(byPath.get("timeline[9].event.triggered_by_title")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[10].event.spawned_ids")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[11].event.spawned_ids[1]")).toBe("INVALID_ENTITY_ID");
      expect(byPath.get("timeline[12].event.gate_id")).toBe("INVALID_ENTITY_ID");
      expect(byPath.get("timeline[12].event.gate_title")).toBe("INVALID_FIELD");
      expect(byPath.get("timeline[12].event.bundle_id")).toBe("INVALID_ENTITY_ID");
      expect(byPath.get("timeline[12].event.bundle_title")).toBe("INVALID_FIELD");
    }
  });

  it("validates reference_specs and cancellation_reviews", () => {
    const validAux = buildTestGraph({
      spaces: [makeSpace("S1")],
      deliverables: [makeDeliverable("D1", { status: "canceled" })],
      tasks: [makeTask("T1")],
      reference_specs: [
        {
          id: "SPEC_1",
          entity_id: "S1",
          kind: "note",
          label: "Wall Width",
          value: "120 cm",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
        {
          id: "SPEC_2",
          entity_id: "S1",
          kind: "link",
          label: "Spec Sheet",
          value: "https://example.com/specs/bath-1",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      ],
      cancellation_reviews: [
        {
          id: "CR_1",
          dependent_id: "T1",
          canceled_prerequisite_id: "D1",
          canceled_at: DEFAULT_NOW,
          dismissed_at: null,
        },
        {
          id: "CR_2",
          dependent_id: "T1",
          canceled_prerequisite_id: "D1",
          canceled_at: DEFAULT_NOW,
          dismissed_at: "2026-04-16T10:00:00Z",
        },
      ],
    });
    expect(validateGraph(validAux).ok).toBe(true);

    const invalidAux = {
      ...buildTestGraph({
        spaces: [makeSpace("S1")],
        gates: [makeGate("G1")],
        tasks: [makeTask("T1")],
      }),
      reference_specs: [
        null,
        {
          id: "SPEC_1",
          entity_id: "MISSING",
          kind: "link",
          label: "",
          value: "javascript:alert(1)",
          created_at: "bad",
          updated_at: "bad",
        },
        {
          id: "SPEC_1",
          entity_id: "S1",
          kind: "note",
          label: "Valid",
          value: "   ",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
        {
          id: "SPEC_3",
          entity_id: "S1",
          kind: "file",
          label: "Bad Kind",
          value: "",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      ],
      cancellation_reviews: [
        "bad",
        {
          id: "CR_1",
          dependent_id: "S1",
          canceled_prerequisite_id: "G1",
          canceled_at: "2026-02-29T00:00:00Z",
          dismissed_at: "bad-ts",
        },
        {
          id: "CR_1",
          dependent_id: "MISSING_DEP",
          canceled_prerequisite_id: "MISSING_PREREQ",
          canceled_at: DEFAULT_NOW,
          dismissed_at: null,
        },
      ],
    };

    const result = validateGraph(invalidAux);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const byPath = new Map(result.error.map((issue) => [issue.path, issue.code]));
      expect(byPath.get("reference_specs[0]")).toBe("INVALID_FIELD");
      expect(byPath.get("reference_specs[1].entity_id")).toBe("ENTITY_NOT_FOUND");
      expect(byPath.get("reference_specs[1].label")).toBe("INVALID_FIELD");
      expect(byPath.get("reference_specs[1].value")).toBe("INVALID_URL");
      expect(byPath.get("reference_specs[1].created_at")).toBe("INVALID_TIMESTAMP");
      expect(byPath.get("reference_specs[2].id")).toBe("DUPLICATE_ENTITY_ID");
      expect(byPath.get("reference_specs[2].value")).toBe("INVALID_FIELD");
      expect(byPath.get("reference_specs[3].kind")).toBe("INVALID_FIELD");
      expect(byPath.get("reference_specs[3].value")).toBe("INVALID_FIELD");

      expect(byPath.get("cancellation_reviews[0]")).toBe("INVALID_FIELD");
      expect(byPath.get("cancellation_reviews[1].dependent_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("cancellation_reviews[1].canceled_prerequisite_id")).toBe(
        "INVALID_EDGE_ENDPOINT",
      );
      expect(byPath.get("cancellation_reviews[1].canceled_at")).toBe("INVALID_TIMESTAMP");
      expect(byPath.get("cancellation_reviews[1].dismissed_at")).toBe("INVALID_TIMESTAMP");
      expect(byPath.get("cancellation_reviews[2].id")).toBe("DUPLICATE_ENTITY_ID");
      expect(byPath.get("cancellation_reviews[2].dependent_id")).toBe("ENTITY_NOT_FOUND");
      expect(byPath.get("cancellation_reviews[2].canceled_prerequisite_id")).toBe(
        "ENTITY_NOT_FOUND",
      );
    }
  });

  it("collects ALL simultaneous errors in a single severely corrupted input without crashing or looping (AC-17)", () => {
    const corrupted = {
      spaces: {
        S1: makeSpace("S1", { parent_id: "S2" }),
        S2: makeSpace("S2", { parent_id: "S1" }),
      },
      gates: {
        G_BAD_DATE: makeGate("G_BAD_DATE", {
          title: "Permit Window",
          unlock_date: "2026-02-29",
          status: "unlocked",
        }),
        G_LOCKED_CHILD: makeGate("G_LOCKED_CHILD", {
          title: "Sub-Permit",
          parent_id: "G_BAD_DATE",
          status: "locked",
        }),
      },
      deliverables: {
        D_CYCLE: makeDeliverable("D_CYCLE", { title: "Shower Enclosure" }),
        D_DONE_BAD: makeDeliverable("D_DONE_BAD", { title: "Lighting", status: "done" }),
      },
      tasks: {
        T_CYCLE: makeTask("T_CYCLE", { title: "Install Shower" }),
        T_SELF: makeTask("T_SELF", { title: "Self Loop Task" }),
        T_DONE_BAD: makeTask("T_DONE_BAD", { title: "Done Parent", status: "done" }),
        T_OPEN_CHILD: makeTask("T_OPEN_CHILD", {
          title: "Open Child",
          parent_id: "T_DONE_BAD",
          status: "todo",
        }),
        T_OPEN_FULFILLS: makeTask("T_OPEN_FULFILLS", { title: "Open Lighting Task" }),
      },
      bundles: {
        B1: makeBundle("B1", { title: "Vendor Combo" }),
      },
      contacts: {
        C1: makeContact("C1", { name: "Vendor A" }),
      },
      edges: {
        depends_on: [
          { from_id: "D_CYCLE", to_id: "T_CYCLE" },
          { from_id: "T_SELF", to_id: "T_SELF" },
          { from_id: "T_OPEN_CHILD", to_id: "T_OPEN_FULFILLS" },
          { from_id: "T_OPEN_CHILD", to_id: "T_OPEN_FULFILLS" },
        ],
        fulfills: [
          { task_id: "T_CYCLE", deliverable_id: "D_CYCLE" },
          { task_id: "T_OPEN_FULFILLS", deliverable_id: "D_DONE_BAD" },
        ],
        advances: [],
        in_space: [],
        in_bundle: [{ entity_id: "G_BAD_DATE", bundle_id: "B1" }],
        has_contact: [{ entity_id: "T_CYCLE", contact_id: "C1", role: "selected" }],
      },
      timeline: [],
      reference_specs: [
        {
          id: "SPEC_XSS",
          entity_id: "S1",
          kind: "link",
          label: "Bad Link",
          value: "javascript:alert(1)",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      ],
      cancellation_reviews: [],
    };

    const result = validateGraph(corrupted);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const codes = new Set(result.error.map((issue) => issue.code));
      expect(codes.has("INVALID_DATE")).toBe(true);
      expect(codes.has("INVALID_URL")).toBe(true);
      expect(codes.has("INVALID_EDGE_ENDPOINT")).toBe(true);
      expect(codes.has("INVALID_FIELD")).toBe(true);
      expect(codes.has("DUPLICATE_EDGE")).toBe(true);
      expect(codes.has("SELF_REFERENCE")).toBe(true);
      expect(codes.has("FOREST_CYCLE")).toBe(true);
      expect(codes.has("G_PREC_CYCLE")).toBe(true);
      expect(codes.has("CONTAINMENT_INCONSISTENCY")).toBe(true);

      const forestIssue = result.error.find((issue) => issue.code === "FOREST_CYCLE");
      expect(forestIssue?.cycle_node_ids).toEqual(["S1", "S2", "S1"]);

      const gprecIssue = result.error.find((issue) => issue.code === "G_PREC_CYCLE");
      expect(gprecIssue?.path).toBe("g_prec");
      expect(gprecIssue?.cycle?.hint_code).toBe("use_depends_on_instead_of_fulfills");

      const containmentIssues = result.error.filter(
        (issue) => issue.code === "CONTAINMENT_INCONSISTENCY",
      );
      expect(containmentIssues.map((issue) => issue.path)).toEqual([
        "gates.G_BAD_DATE",
        "deliverables.D_DONE_BAD",
        "tasks.T_DONE_BAD",
      ]);
    }
  });

  it("terminates cleanly on a Task forest cycle paired with depends_on", () => {
    const graph = buildTestGraph({
      tasks: [
        makeTask("T1", { parent_id: "T2" }),
        makeTask("T2", { parent_id: "T1" }),
        makeTask("T3"),
      ],
      edges: {
        depends_on: [{ from_id: "T1", to_id: "T3" }],
      },
    });

    const result = validateGraph(graph);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const forestIssue = result.error.find((issue) => issue.code === "FOREST_CYCLE");
      expect(forestIssue?.path).toBe("tasks.T1.parent_id");
      expect(forestIssue?.cycle_node_ids).toEqual(["T1", "T2", "T1"]);
      expect(result.error.some((issue) => issue.code === "G_PREC_CYCLE")).toBe(true);
    }
  });
});

describe("validateGraphSnapshotEnvelope and createGraphPayloadValidator", () => {
  it("validates a clean SnapshotEnvelope wrapping CasaOpsGraph", () => {
    const graph = createSyntheticDomainModelGraph();
    const envelope = createSnapshotEnvelope(graph, "2028-02-29T12:00:00Z");

    const result = validateGraphSnapshotEnvelope(envelope);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.schema_version).toBe(SCHEMA_VERSION);
      expect(result.value.exported_at).toBe("2028-02-29T12:00:00Z");
      expect(result.value.payload).toEqual(graph);
    }

    const typedResult = validateTypedSnapshotEnvelope<CasaOpsGraph>(
      envelope,
      createGraphPayloadValidator(),
    );
    expect(typedResult.ok).toBe(true);
    if (typedResult.ok) {
      expect(typedResult.value.payload).toEqual(graph);
    }

    const media = {
      m1: { mime: "image/png" as const, sha256: SYNTHETIC_SHA256, data_base64: "iVBORw0KGgo=" },
    };
    const envelopeWithMedia = createSnapshotEnvelope(graph, "2028-02-29T12:00:00Z", media);
    const withMediaResult = validateGraphSnapshotEnvelope(envelopeWithMedia);
    expect(withMediaResult.ok).toBe(true);
    if (withMediaResult.ok) {
      expect(withMediaResult.value.media).toEqual(media);
    }
  });

  it("rejects non-Gregorian exported_at timestamps such as 2026-02-29T12:00:00Z", () => {
    const envelope = createSnapshotEnvelope(createEmptyGraph(), "2026-02-29T12:00:00Z");
    const result = validateGraphSnapshotEnvelope(envelope);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_TIMESTAMP");
      expect(result.error.issues).toBeUndefined();
    }
  });

  it("propagates envelope-level errors such as unsupported schema_version", () => {
    const unsupported = {
      schema_version: 99,
      exported_at: DEFAULT_NOW,
      payload: createEmptyGraph(),
    };
    const result = validateGraphSnapshotEnvelope(unsupported);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
    }

    const notObj = validateGraphSnapshotEnvelope(null);
    expect(notObj.ok).toBe(false);
    if (!notObj.ok) {
      expect(notObj.error.code).toBe("INVALID_ENVELOPE");
    }
  });

  it("preserves full GraphValidationIssue[] on INVALID_PAYLOAD and formats multi-issue summary", () => {
    const badGraph = {
      ...buildTestGraph({
        gates: [makeGate("G1", { unlock_date: "2026-02-29" })],
        bundles: [makeBundle("B1")],
      }),
      edges: {
        ...createEmptyGraph().edges,
        in_bundle: [{ entity_id: "G1", bundle_id: "B1" }],
      },
    };
    const envelope = createSnapshotEnvelope(badGraph, DEFAULT_NOW);

    const result = validateGraphSnapshotEnvelope(envelope);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_PAYLOAD");
      expect(result.error.issues).toBeDefined();
      expect(result.error.issues).toHaveLength(2);
      expect(result.error.issues?.map((issue) => issue.code)).toEqual([
        "INVALID_DATE",
        "INVALID_EDGE_ENDPOINT",
      ]);
      expect(result.error.message).toContain("INVALID_DATE");
      expect(result.error.message).toContain("INVALID_EDGE_ENDPOINT");
    }

    const typedResult = validateTypedSnapshotEnvelope<CasaOpsGraph>(
      envelope,
      createGraphPayloadValidator(),
    );
    expect(typedResult.ok).toBe(false);
    if (!typedResult.ok) {
      expect(typedResult.error.code).toBe("INVALID_PAYLOAD");
      expect(typedResult.error.message).toContain("gates.G1.unlock_date");
      expect(typedResult.error.message).toContain("edges.in_bundle[0].entity_id");
    }
  });
});

describe("validateGraph v2 blueprint contracts (AC-1 & AC-2)", () => {
  it("accepts a rich valid v2 graph with fixtures, targets, floor_plans (including optional remote), and regions (including Space bound across different floors and non-blocking fixture-room mismatch)", () => {
    const graph = buildTestGraph({
      spaces: [
        makeSpace("S_MAIN", { title: "Ground Floor" }),
        makeSpace("S_KITCHEN", { title: "Kitchen", parent_id: "S_MAIN" }),
        makeSpace("S_DINING", { title: "Dining", parent_id: "S_MAIN" }),
      ],
      deliverables: [makeDeliverable("D_FRIDGE", { title: "Install Fridge" })],
      fixtures: [
        makeFixture("FX_FRIDGE", "S_KITCHEN", {
          title: "Fridge",
          kind: "appliance",
          notes: "60cm recessed",
        }),
      ],
      edges: {
        targets: [{ deliverable_id: "D_FRIDGE", fixture_id: "FX_FRIDGE" }],
      },
      floor_plans: [
        makeFloorPlan("FP_1", 0, {
          label: "Ground Floor",
          space_id: "S_MAIN",
          replaced_at: DEFAULT_NOW,
          media: makeMediaRef("M_1", {
            remote: {
              provider: "firebase_storage",
              path: `households/h1/media/${SYNTHETIC_SHA256}`,
            },
          }),
        }),
        makeFloorPlan("FP_2", 1, { label: "Upper Floor" }),
      ],
      regions: [
        makeRegion("REG_KITCHEN", "FP_1", {
          kind: "room",
          label: "Kitchen",
          bound_entity_id: "S_KITCHEN",
          status: "confirmed",
          needs_review: true,
          confidence: 0.92,
          polygon: [
            [0.0, 0.0],
            [0.5, 0.0],
            [0.5, 0.5],
            [0.0, 0.5],
          ],
        }),
        makeRegion("REG_DINING", "FP_1", {
          kind: "room",
          label: "Dining",
          bound_entity_id: "S_DINING",
          status: "confirmed",
          polygon: [
            [0.5, 0.0],
            [1.0, 0.0],
            [1.0, 0.5],
            [0.5, 0.5],
          ],
        }),
        // Same Space bound on a DIFFERENT floor is allowed (at most one room region per floor)
        makeRegion("REG_KITCHEN_F2", "FP_2", {
          kind: "room",
          label: "Kitchen Double-Height",
          bound_entity_id: "S_KITCHEN",
          status: "suggested",
          confidence: 0.6,
        }),
        // Component region placed inside Dining polygon while FX_FRIDGE.space_id === S_KITCHEN:
        // §2.4 rule 6 FIXTURE_ROOM_MISMATCH is a non-blocking warning, NEVER a validateGraph error!
        makeRegion("REG_FRIDGE", "FP_1", {
          kind: "component",
          label: "Fridge",
          bound_entity_id: "FX_FRIDGE",
          status: "confirmed",
          polygon: [
            [0.6, 0.1],
            [0.7, 0.1],
            [0.7, 0.2],
            [0.6, 0.2],
          ],
        }),
      ],
    });

    const result = validateGraph(graph);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual(graph);
    }
  });

  it("rejects invalid fixtures, Fixture in edges.in_space, invalid targets edges, invalid floor_plans/media, and invalid regions (§2.4 rules 1-5)", () => {
    const invalid = {
      ...buildTestGraph({
        spaces: [makeSpace("S1")],
        deliverables: [makeDeliverable("D1")],
        tasks: [makeTask("T1")],
        fixtures: [makeFixture("FX1", "S1")],
      }),
      fixtures: {
        FX1: makeFixture("FX1", "S1"),
        FX_BAD: {
          id: "FX_BAD",
          title: "   ",
          kind: "unknown_kind",
          space_id: "D1",
          notes: 42,
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
        FX_MISSING_SPACE: makeFixture("FX_MISSING_SPACE", "S_MISSING"),
      },
      edges: {
        depends_on: [],
        fulfills: [],
        advances: [],
        in_space: [{ entity_id: "FX1", space_id: "S1" }],
        in_bundle: [],
        has_contact: [],
        targets: [
          "not-an-edge",
          { deliverable_id: "T1", fixture_id: "S1" },
          { deliverable_id: "D1", fixture_id: "FX1" },
          { deliverable_id: "D1", fixture_id: "FX1" },
        ],
      },
      floor_plans: [
        "not-a-floor",
        {
          id: "FP1",
          label: "Floor FP1",
          order: 0,
          space_id: "D1",
          replaced_at: "not-a-timestamp",
          media: {
            id: "M1",
            sha256: "BAD_HASH",
            mime: "image/gif",
            width: 0,
            height: -10,
            byte_size: 0,
            remote: { provider: "s3", path: "  " },
          },
        },
        makeFloorPlan("FP1", 0),
        makeFloorPlan("FP2", 1.5),
      ],
      regions: [
        "not-a-region",
        {
          id: "R1",
          floor_id: "FP_MISSING",
          kind: "room",
          polygon: [
            [0, 0],
            [1, 1],
            [1, 0],
            [0, 1],
          ],
          label: "Bowtie",
          confidence: 1.5,
          status: "invalid_status",
          needs_review: false,
          bound_entity_id: "FX1",
        },
        makeRegion("R2", "FP1", { kind: "room", bound_entity_id: "S1" }),
        makeRegion("R3", "FP1", { kind: "room", bound_entity_id: "S1" }),
        makeRegion("R4", "FP1", { kind: "component", bound_entity_id: "FX1" }),
        makeRegion("R5", "FP1", { kind: "component", bound_entity_id: "FX1" }),
        makeRegion("R2", "FP1", { kind: "component", bound_entity_id: "S1" }),
      ],
    };

    const result = validateGraph(invalid);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const byPath = new Map(result.error.map((issue) => [issue.path, issue.code]));
      expect(byPath.get("fixtures.FX_BAD.title")).toBe("INVALID_FIELD");
      expect(byPath.get("fixtures.FX_BAD.kind")).toBe("INVALID_FIELD");
      expect(byPath.get("fixtures.FX_BAD.space_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("fixtures.FX_BAD.notes")).toBe("INVALID_FIELD");
      expect(byPath.get("fixtures.FX_MISSING_SPACE.space_id")).toBe("ENTITY_NOT_FOUND");
      expect(byPath.get("edges.in_space[0].entity_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("edges.targets[0]")).toBe("INVALID_FIELD");
      expect(byPath.get("edges.targets[1].deliverable_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("edges.targets[1].fixture_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("edges.targets[3]")).toBe("DUPLICATE_EDGE");
      expect(byPath.get("floor_plans[0]")).toBe("INVALID_FIELD");
      expect(byPath.get("floor_plans[1].space_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("floor_plans[1].replaced_at")).toBe("INVALID_TIMESTAMP");
      expect(byPath.get("floor_plans[1].media.sha256")).toBe("INVALID_FIELD");
      expect(byPath.get("floor_plans[1].media.mime")).toBe("INVALID_FIELD");
      expect(byPath.get("floor_plans[1].media.width")).toBe("INVALID_FIELD");
      expect(byPath.get("floor_plans[1].media.height")).toBe("INVALID_FIELD");
      expect(byPath.get("floor_plans[1].media.byte_size")).toBe("INVALID_FIELD");
      expect(byPath.get("floor_plans[1].media.remote.provider")).toBe("INVALID_FIELD");
      expect(byPath.get("floor_plans[1].media.remote.path")).toBe("INVALID_FIELD");
      expect(byPath.get("floor_plans[2].id")).toBe("DUPLICATE_ENTITY_ID");
      expect(byPath.get("floor_plans[2].order")).toBe("INVALID_FIELD");
      expect(byPath.get("floor_plans[3].order")).toBe("INVALID_FIELD");
      expect(byPath.get("regions[0]")).toBe("INVALID_FIELD");
      expect(byPath.get("regions[1].floor_id")).toBe("FLOOR_PLAN_NOT_FOUND");
      expect(byPath.get("regions[1].polygon")).toBe("INVALID_POLYGON");
      expect(byPath.get("regions[1].confidence")).toBe("INVALID_FIELD");
      expect(byPath.get("regions[1].status")).toBe("INVALID_FIELD");
      expect(byPath.get("regions[1].needs_review")).toBe("INVALID_FIELD");
      expect(byPath.get("regions[1].bound_entity_id")).toBe("INVALID_EDGE_ENDPOINT");
      expect(byPath.get("regions[3].bound_entity_id")).toBe("DUPLICATE_SPACE_REGION_BINDING");
      expect(byPath.get("regions[5].bound_entity_id")).toBe("DUPLICATE_FIXTURE_REGION_BINDING");
      expect(byPath.get("regions[6].id")).toBe("DUPLICATE_ENTITY_ID");
      expect(byPath.get("regions[6].bound_entity_id")).toBe("INVALID_EDGE_ENDPOINT");
    }
  });
});

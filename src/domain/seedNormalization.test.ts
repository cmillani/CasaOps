import { describe, expect, it } from "vitest";
import { normalizeCasaOpsSeedPayload } from "./seedNormalization";
import type { NormalizationContext, SnapshotValidationIssue } from "./snapshot";
import { migrateSnapshot } from "./snapshotMigration";
import type { CasaOpsGraph, SystemTimelineEvent } from "./types";
import { validateGraph } from "./validate";

const V1_CTX: NormalizationContext = {
  exported_at: "2026-10-01T12:00:00Z",
  source_version: 1,
};

const DEFAULT_CTX: NormalizationContext = {
  exported_at: "2026-10-01T12:00:00Z",
  source_version: 2,
};

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function createCanonicalGraph(): CasaOpsGraph {
  const ts = "2026-10-01T12:00:00Z";
  return {
    spaces: {
      "space-bath-1": {
        id: "space-bath-1",
        title: "Bath 1",
        description: "Primary bathroom",
        parent_id: null,
        created_at: ts,
        updated_at: ts,
      },
    },
    gates: {
      "gate-delivery-window": {
        id: "gate-delivery-window",
        title: "Delivery / Purchase Window",
        description: "Opens when site is ready",
        parent_id: null,
        status: "locked",
        unlock_date: "2026-10-15",
        ball_in_court: "none",
        follow_up_date: null,
        priority: "P1",
        created_at: ts,
        updated_at: ts,
      },
    },
    deliverables: {
      "deliv-shower": {
        id: "deliv-shower",
        title: "Shower Enclosure",
        description: "Frameless glass enclosure",
        status: "planned",
        priority: "P1",
        created_at: ts,
        updated_at: ts,
      },
    },
    tasks: {
      "task-quote-glazing": {
        id: "task-quote-glazing",
        title: "Request Glazing Quotes",
        description: "Collect 2 quotes",
        parent_id: null,
        execution_type: "outreach",
        status: "todo",
        priority: "P2",
        ball_in_court: "me",
        follow_up_date: "2026-10-05",
        scheduled_date: "2026-10-12",
        recurrence: null,
        created_at: ts,
        updated_at: ts,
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
        created_at: ts,
        updated_at: ts,
      },
      "task-advance-window": {
        id: "task-advance-window",
        title: "Confirm Delivery Access",
        description: "",
        parent_id: null,
        execution_type: "coordination",
        status: "todo",
        priority: "P2",
        ball_in_court: "me",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: ts,
        updated_at: ts,
      },
      "task-canceled-prep": {
        id: "task-canceled-prep",
        title: "Old Prep Option",
        description: "",
        parent_id: null,
        execution_type: "diy",
        status: "canceled",
        priority: "P3",
        ball_in_court: "me",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: ts,
        updated_at: ts,
      },
    },
    bundles: {
      "bundle-glazing": {
        id: "bundle-glazing",
        title: "Glazing Combo",
        description: "Shared vendor quote",
        kind: "vendor_quote",
        notes: "Ask for tempered glass",
        created_at: ts,
        updated_at: ts,
      },
    },
    contacts: {
      "contact-glazier-a": {
        id: "contact-glazier-a",
        name: "Glazier A",
        role_or_trade: "Glazier",
        phone: "555-0100",
        email: "glazier-a@example.test",
        notes: "Synthetic contact",
        created_at: ts,
        updated_at: ts,
      },
    },
    fixtures: {},
    edges: {
      in_space: [{ entity_id: "deliv-shower", space_id: "space-bath-1" }],
      depends_on: [
        { from_id: "deliv-shower", to_id: "task-quote-glazing" },
        { from_id: "deliv-shower", to_id: "gate-delivery-window" },
      ],
      fulfills: [{ task_id: "task-install-shower", deliverable_id: "deliv-shower" }],
      advances: [{ task_id: "task-advance-window", gate_id: "gate-delivery-window" }],
      in_bundle: [
        { entity_id: "deliv-shower", bundle_id: "bundle-glazing" },
        { entity_id: "task-quote-glazing", bundle_id: "bundle-glazing" },
      ],
      has_contact: [
        { entity_id: "bundle-glazing", contact_id: "contact-glazier-a", role: "selected" },
        { entity_id: "task-quote-glazing", contact_id: "contact-glazier-a", role: null },
      ],
      targets: [],
    },
    timeline: [
      {
        id: "tl-note-1",
        entity_id: "task-quote-glazing",
        created_at: ts,
        kind: "note",
        text: "Sent initial dimensions.",
      },
      {
        id: "tl-sys-1",
        entity_id: "task-quote-glazing",
        created_at: ts,
        kind: "system",
        event: { type: "status_changed", from_status: "todo", to_status: "in_progress" },
      },
      {
        id: "tl-sys-2",
        entity_id: "task-quote-glazing",
        created_at: ts,
        kind: "system",
        event: { type: "ball_in_court_flipped", from_owner: "me", to_owner: "external" },
      },
      {
        id: "tl-sys-3",
        entity_id: "gate-delivery-window",
        created_at: ts,
        kind: "system",
        event: { type: "gate_unlocked", early_unlock: false },
      },
      {
        id: "tl-sys-4",
        entity_id: "deliv-shower",
        created_at: ts,
        kind: "system",
        event: {
          type: "prerequisite_canceled",
          prerequisite_id: "task-canceled-prep",
          prerequisite_title: "Old Prep Option",
        },
      },
      {
        id: "tl-sys-5",
        entity_id: "deliv-shower",
        created_at: ts,
        kind: "system",
        event: {
          type: "auto_reopened",
          triggered_by_id: "task-install-shower",
          triggered_by_title: "Install Shower Enclosure",
          from_status: "done",
          to_status: "in_progress",
        },
      },
      {
        id: "tl-sys-6",
        entity_id: "task-quote-glazing",
        created_at: ts,
        kind: "system",
        event: {
          type: "discovery_expanded",
          spawned_ids: ["task-install-shower"],
        },
      },
      {
        id: "tl-sys-7",
        entity_id: "deliv-shower",
        created_at: ts,
        kind: "system",
        event: {
          type: "bulk_wired_gate",
          gate_id: "gate-delivery-window",
          gate_title: "Delivery / Purchase Window",
          bundle_id: "bundle-glazing",
          bundle_title: "Glazing Combo",
        },
      },
    ],
    reference_specs: [
      {
        id: "spec-1",
        entity_id: "space-bath-1",
        kind: "note",
        label: "Opening Width",
        value: "120 cm",
        created_at: ts,
        updated_at: ts,
      },
    ],
    cancellation_reviews: [
      {
        id: "rev-1",
        dependent_id: "deliv-shower",
        canceled_prerequisite_id: "task-canceled-prep",
        canceled_at: ts,
        dismissed_at: null,
      },
    ],
    floor_plans: [],
    regions: [],
  };
}

describe("normalizeCasaOpsSeedPayload", () => {
  describe("version scope and non-object inputs", () => {
    it("returns payload untouched when ctx.source_version > SCHEMA_VERSION or invalid", () => {
      const raw = { spaces: { s1: { title: "Bath 1", future_field: true } } };
      for (const badVersion of [0, -1, 1.5, 5]) {
        const result = normalizeCasaOpsSeedPayload(raw, {
          exported_at: "2026-10-01T12:00:00Z",
          source_version: badVersion,
        });

        expect(result.payload).toBe(raw);
        expect(result.defaults_applied).toBe(false);
        expect(result.issues).toEqual([]);
      }
    });

    it("normalizes v2 payloads with scheduled_date allowlist and default null", () => {
      const raw = {
        tasks: {
          "task-with-sched": {
            title: "Plumber Visit",
            status: "todo",
            priority: "P1",
            ball_in_court: "external",
            scheduled_date: "2026-10-14",
          },
          "task-without-sched": {
            title: "Patch Wall",
            status: "todo",
            priority: "P2",
            ball_in_court: "me",
          },
        },
      };
      const result = normalizeCasaOpsSeedPayload(raw, {
        exported_at: "2026-10-01T12:00:00Z",
        source_version: 3,
      });

      expect(result.defaults_applied).toBe(true);
      expect(result.issues).toEqual([]);
      const validated = validateGraph(result.payload);
      expect(validated.ok).toBe(true);
      if (validated.ok) {
        expect(validated.value.tasks["task-with-sched"]?.scheduled_date).toBe("2026-10-14");
        expect(validated.value.tasks["task-without-sched"]?.scheduled_date).toBeNull();
      }
    });

    it("returns non-plain-object payloads untouched for downstream validateGraph", () => {
      for (const raw of [null, undefined, [], "invalid", 42, true]) {
        const result = normalizeCasaOpsSeedPayload(raw, DEFAULT_CTX);
        expect(result).toEqual({
          payload: raw,
          defaults_applied: false,
          issues: [],
        });
      }
    });
  });

  describe("round-trip fidelity and immutability", () => {
    it("preserves an already-complete canonical CasaOpsGraph verbatim with defaults_applied: false", () => {
      const canonical = deepFreeze(createCanonicalGraph());
      const norm = normalizeCasaOpsSeedPayload(canonical, DEFAULT_CTX);

      expect(norm.defaults_applied).toBe(false);
      expect(norm.issues).toEqual([]);
      expect(norm.payload).toEqual(canonical);
      expect(norm.payload).not.toBe(canonical);

      const validated = validateGraph(norm.payload);
      expect(validated.ok).toBe(true);
      if (validated.ok) {
        expect(validated.value).toEqual(canonical);
      }
    });
  });

  describe("§5.2 synthetic Day-1 seed normalization", () => {
    it("normalizes the §5.2 synthetic Day-1 v1 seed, migrates to v2, and passes validateGraph with defaults_applied: true", () => {
      const dayOneSeed = deepFreeze({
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
      });

      const norm = normalizeCasaOpsSeedPayload(dayOneSeed, V1_CTX);

      expect(norm.defaults_applied).toBe(true);
      expect(norm.issues).toEqual([]);

      const migrated = migrateSnapshot({
        schema_version: 1,
        exported_at: V1_CTX.exported_at,
        payload: norm.payload,
      });
      expect(migrated.ok).toBe(true);
      if (!migrated.ok) return;

      const validated = validateGraph(migrated.value.envelope.payload);
      expect(validated.ok).toBe(true);
      if (!validated.ok) return;

      const graph = validated.value;
      expect(graph.spaces["space-bath-1"]).toEqual({
        id: "space-bath-1",
        title: "Bath 1",
        description: "",
        parent_id: null,
        created_at: "2026-10-01T12:00:00Z",
        updated_at: "2026-10-01T12:00:00Z",
      });
      expect(graph.gates["gate-delivery-window"]).toEqual({
        id: "gate-delivery-window",
        title: "Delivery / Purchase Window",
        description: "",
        parent_id: null,
        status: "locked",
        unlock_date: "2026-10-15",
        ball_in_court: "none",
        follow_up_date: null,
        priority: null,
        created_at: "2026-10-01T12:00:00Z",
        updated_at: "2026-10-01T12:00:00Z",
      });
      expect(graph.deliverables["deliv-shower"]).toEqual({
        id: "deliv-shower",
        title: "Shower Enclosure",
        description: "",
        status: "planned",
        priority: "P1",
        created_at: "2026-10-01T12:00:00Z",
        updated_at: "2026-10-01T12:00:00Z",
      });
      expect(graph.tasks["task-install-shower"]).toEqual({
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
        created_at: "2026-10-01T12:00:00Z",
        updated_at: "2026-10-01T12:00:00Z",
      });
      expect(graph.bundles["bundle-glazing"]).toEqual({
        id: "bundle-glazing",
        title: "Glazing Combo",
        description: "",
        kind: "vendor_quote",
        notes: "",
        created_at: "2026-10-01T12:00:00Z",
        updated_at: "2026-10-01T12:00:00Z",
      });
      expect(graph.contacts["contact-glazier-a"]).toEqual({
        id: "contact-glazier-a",
        name: "Glazier A",
        role_or_trade: "Glazier",
        phone: "",
        email: "",
        notes: "",
        created_at: "2026-10-01T12:00:00Z",
        updated_at: "2026-10-01T12:00:00Z",
      });
      expect(graph.fixtures).toEqual({});
      expect(graph.edges.advances).toEqual([]);
      expect(graph.edges.targets).toEqual([]);
      expect(graph.edges.has_contact).toEqual([
        { entity_id: "bundle-glazing", contact_id: "contact-glazier-a", role: "selected" },
        { entity_id: "task-quote-glazing", contact_id: "contact-glazier-a", role: null },
      ]);
      expect(graph.timeline).toEqual([]);
      expect(graph.reference_specs).toEqual([]);
      expect(graph.cancellation_reviews).toEqual([]);
      expect(graph.floor_plans).toEqual([]);
      expect(graph.regions).toEqual([]);
    });
  });

  describe("safe omitted defaults (strictly when === undefined)", () => {
    it("defaults all omitted top-level collections and edge sub-arrays on an empty object", () => {
      const norm = normalizeCasaOpsSeedPayload({}, DEFAULT_CTX);

      expect(norm.defaults_applied).toBe(true);
      expect(norm.issues).toEqual([]);

      const validated = validateGraph(norm.payload);
      expect(validated.ok).toBe(true);
      if (validated.ok) {
        expect(validated.value).toEqual({
          spaces: {},
          gates: {},
          deliverables: {},
          tasks: {},
          bundles: {},
          contacts: {},
          fixtures: {},
          edges: {
            depends_on: [],
            fulfills: [],
            advances: [],
            in_space: [],
            in_bundle: [],
            has_contact: [],
            targets: [],
          },
          timeline: [],
          reference_specs: [],
          cancellation_reviews: [],
          floor_plans: [],
          regions: [],
        });
      }
    });

    it("anchors updated_at to valid string created_at, or ctx.exported_at when created_at is invalid or omitted", () => {
      const raw = {
        spaces: {
          "space-valid-created": {
            title: "Kitchen",
            created_at: "2026-09-15T08:30:00Z",
          },
          "space-bad-created": {
            title: "Hallway",
            created_at: "not-a-timestamp",
          },
          "space-num-created": {
            title: "Utility",
            created_at: 12345,
          },
        },
        reference_specs: [
          {
            id: "spec-with-created",
            entity_id: "space-valid-created",
            kind: "note",
            label: "Width",
            value: "90 cm",
            created_at: "2026-09-20T09:00:00Z",
          },
          {
            id: "spec-no-ts",
            entity_id: "space-valid-created",
            kind: "note",
            label: "Height",
            value: "210 cm",
          },
          {
            id: "spec-bad-created",
            entity_id: "space-valid-created",
            kind: "note",
            label: "Depth",
            value: "60 cm",
            created_at: "invalid-date",
          },
        ],
        cancellation_reviews: [
          {
            id: "rev-no-dismissed",
            dependent_id: "task-1",
            canceled_prerequisite_id: "task-2",
            canceled_at: "2026-09-25T10:00:00Z",
          },
        ],
      };

      const norm = normalizeCasaOpsSeedPayload(raw, DEFAULT_CTX);
      expect(norm.defaults_applied).toBe(true);
      expect(norm.issues).toEqual([]);

      const payload = norm.payload as Record<string, unknown>;
      const spaces = payload.spaces as Record<string, Record<string, unknown>>;
      expect(spaces["space-valid-created"]?.updated_at).toBe("2026-09-15T08:30:00Z");
      expect(spaces["space-bad-created"]?.created_at).toBe("not-a-timestamp");
      expect(spaces["space-bad-created"]?.updated_at).toBe("2026-10-01T12:00:00Z");
      expect(spaces["space-num-created"]?.created_at).toBe(12345);
      expect(spaces["space-num-created"]?.updated_at).toBe("2026-10-01T12:00:00Z");

      const specs = payload.reference_specs as Record<string, unknown>[];
      expect(specs[0]?.updated_at).toBe("2026-09-20T09:00:00Z");
      expect(specs[1]?.created_at).toBe("2026-10-01T12:00:00Z");
      expect(specs[1]?.updated_at).toBe("2026-10-01T12:00:00Z");
      expect(specs[2]?.created_at).toBe("invalid-date");
      expect(specs[2]?.updated_at).toBe("2026-10-01T12:00:00Z");

      const reviews = payload.cancellation_reviews as Record<string, unknown>[];
      expect(reviews[0]?.dismissed_at).toBeNull();
    });

    it("never overrides explicit null, wrong types, or mismatched explicit id", () => {
      const raw = {
        spaces: {
          "space-1": {
            id: "space-wrong-id",
            title: "Bath 1",
            description: 123,
            parent_id: 999,
            created_at: "2026-10-01T12:00:00Z",
            updated_at: "2026-10-01T12:00:00Z",
          },
          "space-non-object": "not-an-object",
        },
        tasks: [],
        edges: {
          depends_on: "not-an-array",
          fulfills: [null],
          advances: [],
          in_space: [],
          in_bundle: [],
          has_contact: [{ entity_id: "b1", contact_id: "c1", role: 42 }],
        },
        timeline: ["not-an-object"],
        reference_specs: [42],
        cancellation_reviews: [
          {
            id: "r1",
            dependent_id: "d1",
            canceled_prerequisite_id: "t1",
            canceled_at: "2026-10-01T12:00:00Z",
            dismissed_at: 99,
          },
          null,
        ],
      };

      const norm = normalizeCasaOpsSeedPayload(raw, DEFAULT_CTX);
      expect(norm.issues).toEqual([]);

      const payload = norm.payload as Record<string, unknown>;
      const spaces = payload.spaces as Record<string, Record<string, unknown>>;
      expect(spaces["space-1"]?.id).toBe("space-wrong-id");
      expect(spaces["space-1"]?.description).toBe(123);
      expect(spaces["space-1"]?.parent_id).toBe(999);
      expect(spaces["space-non-object"]).toBe("not-an-object");
      expect(payload.tasks).toEqual([]);

      const edges = payload.edges as Record<string, unknown>;
      expect(edges.depends_on).toBe("not-an-array");
      expect(edges.fulfills).toEqual([null]);
      expect((edges.has_contact as Record<string, unknown>[])[0]?.role).toBe(42);
      expect(payload.timeline).toEqual(["not-an-object"]);
      expect(payload.reference_specs).toEqual([42]);
      expect((payload.cancellation_reviews as unknown[])[0]).toMatchObject({ dismissed_at: 99 });
      expect((payload.cancellation_reviews as unknown[])[1]).toBeNull();

      const validated = validateGraph(norm.payload);
      expect(validated.ok).toBe(false);
      if (!validated.ok) {
        const paths = validated.error.map((issue) => issue.path);
        expect(paths).toContain("spaces.space-1.id");
        expect(paths).toContain("spaces.space-1.description");
        expect(paths).toContain("tasks");
        expect(paths).toContain("edges.depends_on");
      }
    });

    it("passes non-object edges and non-array top-level arrays through untouched without defaulting", () => {
      const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, {
        spaces: {},
        gates: {},
        deliverables: {},
        tasks: {},
        bundles: {},
        contacts: {},
        fixtures: {},
        edges: null,
        timeline: "bad",
        reference_specs: {},
        cancellation_reviews: null,
        floor_plans: "bad",
        regions: null,
      });
      const norm = normalizeCasaOpsSeedPayload(nullProto, DEFAULT_CTX);

      expect(norm.defaults_applied).toBe(false);
      expect(norm.issues).toEqual([]);
      const payload = norm.payload as Record<string, unknown>;
      expect(payload.edges).toBeNull();
      expect(payload.timeline).toBe("bad");
      expect(payload.reference_specs).toEqual({});
      expect(payload.cancellation_reviews).toBeNull();
      expect(payload.floor_plans).toBe("bad");
      expect(payload.regions).toBeNull();
    });

    it("never defaults required fields across all 6 entity types", () => {
      const raw = {
        spaces: { s1: {} },
        gates: { g1: {} },
        deliverables: { d1: {} },
        tasks: { t1: {} },
        bundles: { b1: {} },
        contacts: { c1: {} },
      };

      const norm = normalizeCasaOpsSeedPayload(raw, DEFAULT_CTX);
      expect(norm.issues).toEqual([]);

      const validated = validateGraph(norm.payload);
      expect(validated.ok).toBe(false);
      if (!validated.ok) {
        const paths = new Set(validated.error.map((issue) => issue.path));
        expect(paths.has("spaces.s1.title")).toBe(true);
        expect(paths.has("gates.g1.title")).toBe(true);
        expect(paths.has("gates.g1.status")).toBe(true);
        expect(paths.has("gates.g1.ball_in_court")).toBe(true);
        expect(paths.has("deliverables.d1.title")).toBe(true);
        expect(paths.has("deliverables.d1.status")).toBe(true);
        expect(paths.has("deliverables.d1.priority")).toBe(true);
        expect(paths.has("tasks.t1.title")).toBe(true);
        expect(paths.has("tasks.t1.status")).toBe(true);
        expect(paths.has("tasks.t1.priority")).toBe(true);
        expect(paths.has("tasks.t1.ball_in_court")).toBe(true);
        expect(paths.has("bundles.b1.title")).toBe(true);
        expect(paths.has("bundles.b1.kind")).toBe(true);
        expect(paths.has("contacts.c1.name")).toBe(true);
      }
    });
  });

  describe("unknown-key guard and stripping across all schema objects", () => {
    it("records UNKNOWN_FIELD with sorted allowed_fields and strips unknown keys across root, edges, entities, specs, and reviews", () => {
      const canonical = createCanonicalGraph();
      const rawWithExtras = {
        ...canonical,
        extra_root: 1,
        spaces: {
          "space-bath-1": { ...canonical.spaces["space-bath-1"], area_sqm: 6 },
        },
        gates: {
          "gate-delivery-window": {
            ...canonical.gates["gate-delivery-window"],
            deadline: "2026-10-15",
          },
        },
        deliverables: {
          "deliv-shower": { ...canonical.deliverables["deliv-shower"], budget: 100 },
        },
        tasks: {
          ...canonical.tasks,
          "task-quote-glazing": {
            ...canonical.tasks["task-quote-glazing"],
            due_date: "2026-10-05",
          },
        },
        bundles: {
          "bundle-glazing": { ...canonical.bundles["bundle-glazing"], vendor_count: 2 },
        },
        contacts: {
          "contact-glazier-a": {
            ...canonical.contacts["contact-glazier-a"],
            website: "https://example.test",
          },
        },
        edges: {
          ...canonical.edges,
          unknown_edge_type: [],
          depends_on: [
            { ...canonical.edges.depends_on[0], weight: 1 },
            canonical.edges.depends_on[1],
          ],
          fulfills: [{ ...canonical.edges.fulfills[0], primary: true }],
          advances: [{ ...canonical.edges.advances[0], note: "x" }],
          in_space: [{ ...canonical.edges.in_space[0], floor: 1 }],
          in_bundle: [{ ...canonical.edges.in_bundle[0], order: 1 }, canonical.edges.in_bundle[1]],
          has_contact: [
            { ...canonical.edges.has_contact[0], primary: true },
            canonical.edges.has_contact[1],
          ],
        },
        reference_specs: [{ ...canonical.reference_specs[0], url: "https://example.test" }],
        cancellation_reviews: [{ ...canonical.cancellation_reviews[0], reason: "changed" }],
      };

      const norm = normalizeCasaOpsSeedPayload(rawWithExtras, DEFAULT_CTX);

      expect(norm.defaults_applied).toBe(false);
      const issuePaths = norm.issues.map((issue) => issue.path);
      expect(issuePaths).toEqual(
        expect.arrayContaining([
          "extra_root",
          "spaces.space-bath-1.area_sqm",
          "gates.gate-delivery-window.deadline",
          "deliverables.deliv-shower.budget",
          "tasks.task-quote-glazing.due_date",
          "bundles.bundle-glazing.vendor_count",
          "contacts.contact-glazier-a.website",
          "edges.unknown_edge_type",
          "edges.depends_on[0].weight",
          "edges.fulfills[0].primary",
          "edges.advances[0].note",
          "edges.in_space[0].floor",
          "edges.in_bundle[0].order",
          "edges.has_contact[0].primary",
          "reference_specs[0].url",
          "cancellation_reviews[0].reason",
        ]),
      );

      for (const issue of norm.issues) {
        expect(issue.code).toBe("UNKNOWN_FIELD");
        expect(issue.allowed_fields).toBeDefined();
        const allowed = issue.allowed_fields ?? [];
        expect(allowed).toEqual([...allowed].sort());
        expect(issue.message).toContain(allowed.join(", "));
      }

      const taskIssue = norm.issues.find((i) => i.path === "tasks.task-quote-glazing.due_date");
      expect(taskIssue?.allowed_fields).toContain("follow_up_date");
      expect(taskIssue?.allowed_fields).toContain("scheduled_date");
      expect(taskIssue?.message).toContain("follow_up_date");
      expect(taskIssue?.message).toContain("scheduled_date");

      // Stripped copy is completely clean and passes validateGraph
      expect(norm.payload).toEqual(canonical);
      expect(validateGraph(norm.payload).ok).toBe(true);
    });

    it("records and strips unknown keys on note timeline entries and all 7 system timeline event variants", () => {
      const canonical = createCanonicalGraph();
      const eventsWithExtra: readonly (SystemTimelineEvent & { readonly extra_evt: string })[] = [
        { type: "status_changed", from_status: "todo", to_status: "done", extra_evt: "x" },
        { type: "ball_in_court_flipped", from_owner: "me", to_owner: "external", extra_evt: "x" },
        { type: "gate_unlocked", early_unlock: true, extra_evt: "x" },
        {
          type: "prerequisite_canceled",
          prerequisite_id: "task-canceled-prep",
          prerequisite_title: "Old Prep Option",
          extra_evt: "x",
        },
        {
          type: "auto_reopened",
          triggered_by_id: "task-install-shower",
          triggered_by_title: "Install Shower Enclosure",
          from_status: "done",
          to_status: "in_progress",
          extra_evt: "x",
        },
        {
          type: "discovery_expanded",
          spawned_ids: ["task-install-shower"],
          extra_evt: "x",
        },
        {
          type: "bulk_wired_gate",
          gate_id: "gate-delivery-window",
          gate_title: "Delivery / Purchase Window",
          bundle_id: "bundle-glazing",
          bundle_title: "Glazing Combo",
          extra_evt: "x",
        },
      ];

      const raw = {
        ...canonical,
        timeline: [
          {
            id: "tl-note-1",
            entity_id: "task-quote-glazing",
            created_at: "2026-10-01T12:00:00Z",
            kind: "note",
            text: "Hello",
            author: "user",
          },
          ...eventsWithExtra.map((event, idx) => ({
            id: `tl-sys-${idx + 1}`,
            entity_id: "task-quote-glazing",
            created_at: "2026-10-01T12:00:00Z",
            kind: "system",
            extra_entry: true,
            event,
          })),
        ],
      };

      const norm = normalizeCasaOpsSeedPayload(raw, DEFAULT_CTX);
      expect(norm.defaults_applied).toBe(false);
      expect(norm.issues.map((i) => i.path)).toEqual(
        expect.arrayContaining([
          "timeline[0].author",
          "timeline[1].extra_entry",
          "timeline[1].event.extra_evt",
          "timeline[2].event.extra_evt",
          "timeline[3].event.extra_evt",
          "timeline[4].event.extra_evt",
          "timeline[5].event.extra_evt",
          "timeline[6].event.extra_evt",
          "timeline[7].event.extra_evt",
        ]),
      );

      expect(validateGraph(norm.payload).ok).toBe(true);
    });

    it("skips key stripping when TimelineEntry.kind or SystemTimelineEvent.type is missing or unrecognized", () => {
      const canonical = createCanonicalGraph();
      const raw = {
        ...canonical,
        timeline: [
          {
            id: "tl-bad-kind",
            entity_id: "task-quote-glazing",
            created_at: "2026-10-01T12:00:00Z",
            kind: "comment",
            body: "should not be stripped",
          },
          {
            id: "tl-missing-kind",
            entity_id: "task-quote-glazing",
            created_at: "2026-10-01T12:00:00Z",
            anything: 1,
          },
          {
            id: "tl-bad-event-type",
            entity_id: "task-quote-glazing",
            created_at: "2026-10-01T12:00:00Z",
            kind: "system",
            extra_on_entry: "strip-me",
            event: {
              type: "unknown_event",
              custom_payload: "preserve-me",
            },
          },
          {
            id: "tl-non-obj-event",
            entity_id: "task-quote-glazing",
            created_at: "2026-10-01T12:00:00Z",
            kind: "system",
            event: "not-an-object",
          },
          {
            id: "tl-missing-event-type",
            entity_id: "task-quote-glazing",
            created_at: "2026-10-01T12:00:00Z",
            kind: "system",
            event: { raw_field: 123 },
          },
          {
            id: "tl-bad-spawned-ids",
            entity_id: "task-quote-glazing",
            created_at: "2026-10-01T12:00:00Z",
            kind: "system",
            event: { type: "discovery_expanded", spawned_ids: "not-an-array" },
          },
        ],
      };

      const norm = normalizeCasaOpsSeedPayload(raw, DEFAULT_CTX);
      expect(norm.issues).toHaveLength(1);
      expect(norm.issues[0]?.path).toBe("timeline[2].extra_on_entry");

      const timeline = (norm.payload as Record<string, unknown>).timeline as Record<
        string,
        unknown
      >[];
      expect(timeline[0]).toEqual({
        id: "tl-bad-kind",
        entity_id: "task-quote-glazing",
        created_at: "2026-10-01T12:00:00Z",
        kind: "comment",
        body: "should not be stripped",
      });
      expect(timeline[1]).toEqual({
        id: "tl-missing-kind",
        entity_id: "task-quote-glazing",
        created_at: "2026-10-01T12:00:00Z",
        anything: 1,
      });
      expect(timeline[2]).toEqual({
        id: "tl-bad-event-type",
        entity_id: "task-quote-glazing",
        created_at: "2026-10-01T12:00:00Z",
        kind: "system",
        event: {
          type: "unknown_event",
          custom_payload: "preserve-me",
        },
      });
      expect(timeline[3]?.event).toBe("not-an-object");
      expect(timeline[4]?.event).toEqual({ raw_field: 123 });
      expect(timeline[5]?.event).toEqual({
        type: "discovery_expanded",
        spawned_ids: "not-an-array",
      });

      const validated = validateGraph(norm.payload);
      expect(validated.ok).toBe(false);
      if (!validated.ok) {
        const paths = validated.error.map((i) => i.path);
        expect(paths).toContain("timeline[0].kind");
        expect(paths).toContain("timeline[1].kind");
        expect(paths).toContain("timeline[2].event.type");
        expect(paths).toContain("timeline[3].event");
        expect(paths).toContain("timeline[4].event.type");
        expect(paths).toContain("timeline[5].event.spawned_ids");
      }
    });

    it("rejects and strips prototype-collision keys (toString, constructor, __proto__) without polluting Object.prototype", () => {
      const parsed: unknown = JSON.parse(
        '{"tasks":{"task-1":{"title":"Check Seal","status":"todo","priority":"P1","ball_in_court":"me","toString":"x","constructor":"y","__proto__":{"polluted":true}}}}',
      );

      const norm = normalizeCasaOpsSeedPayload(parsed, DEFAULT_CTX);

      expect(norm.issues.map((i) => i.path)).toEqual([
        "tasks.task-1.__proto__",
        "tasks.task-1.constructor",
        "tasks.task-1.toString",
      ]);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();

      const task = (
        (norm.payload as Record<string, unknown>).tasks as Record<string, Record<string, unknown>>
      )["task-1"];
      expect(task).toBeDefined();
      expect(Object.hasOwn(task ?? {}, "__proto__")).toBe(false);
      expect(Object.hasOwn(task ?? {}, "toString")).toBe(false);
      expect(Object.hasOwn(task ?? {}, "constructor")).toBe(false);
      expect(validateGraph(norm.payload).ok).toBe(true);
    });
  });

  describe("one-pass multi-error synergy with validateGraph (AC-3)", () => {
    it("surfaces due_date typo, missing Deliverable.priority, and G_prec cycle together in one pass", () => {
      const brokenSeed = {
        deliverables: {
          "deliv-shower": {
            title: "Shower Enclosure",
            status: "planned",
          },
        },
        tasks: {
          "task-a": {
            title: "Task A",
            status: "todo",
            priority: "P1",
            ball_in_court: "me",
            due_date: "2026-10-10",
          },
          "task-b": {
            title: "Task B",
            status: "todo",
            priority: "P1",
            ball_in_court: "me",
          },
        },
        edges: {
          depends_on: [
            { from_id: "task-a", to_id: "task-b" },
            { from_id: "task-b", to_id: "task-a" },
          ],
        },
      };

      const norm = normalizeCasaOpsSeedPayload(brokenSeed, DEFAULT_CTX);
      const graphResult = validateGraph(norm.payload);

      expect(graphResult.ok).toBe(false);
      const combinedIssues: readonly SnapshotValidationIssue[] = [
        ...norm.issues,
        ...(graphResult.ok ? [] : graphResult.error),
      ];

      const unknownFieldIssue = combinedIssues.find(
        (issue) => issue.code === "UNKNOWN_FIELD" && issue.path === "tasks.task-a.due_date",
      );
      expect(unknownFieldIssue).toBeDefined();
      expect(unknownFieldIssue?.allowed_fields).toContain("follow_up_date");
      expect(unknownFieldIssue?.message).toContain("follow_up_date");

      const missingPriorityIssue = combinedIssues.find(
        (issue) =>
          issue.code === "INVALID_FIELD" && issue.path === "deliverables.deliv-shower.priority",
      );
      expect(missingPriorityIssue).toBeDefined();

      const cycleIssue = combinedIssues.find(
        (issue) => issue.code === "G_PREC_CYCLE" && issue.path === "g_prec",
      );
      expect(cycleIssue).toBeDefined();
    });

    it("normalizes v2 fixtures, targets, floor_plans (including media.remote), and regions while stripping unknown keys", () => {
      const rawV2 = {
        spaces: {
          "space-kitchen": { title: "Kitchen" },
        },
        deliverables: {
          "deliv-fridge": { title: "Install Fridge", status: "planned", priority: "P1" },
        },
        fixtures: {
          "fix-fridge": {
            title: "Fridge",
            kind: "appliance",
            space_id: "space-kitchen",
            bogus_fix: 1,
          },
        },
        edges: {
          targets: [
            {
              deliverable_id: "deliv-fridge",
              fixture_id: "fix-fridge",
              bogus_edge: true,
            },
          ],
        },
        floor_plans: [
          {
            id: "floor-1",
            label: "Ground Floor",
            order: 0,
            space_id: "space-kitchen",
            bogus_floor: "x",
            media: {
              id: "media-1",
              sha256: "a".repeat(64),
              mime: "image/png",
              width: 1000,
              height: 800,
              byte_size: 4096,
              bogus_media: 2,
              remote: {
                provider: "firebase_storage",
                path: "households/h1/media/aaa",
                bogus_remote: 3,
              },
            },
          },
          "non-object-floor",
        ],
        regions: [
          {
            id: "reg-1",
            floor_id: "floor-1",
            kind: "room",
            polygon: [
              [0.1, 0.1],
              [0.5, 0.1],
              [0.5, 0.5],
              [0.1, 0.5],
            ],
            label: "Kitchen",
            status: "confirmed",
            bound_entity_id: "space-kitchen",
            bogus_region: "y",
          },
          42,
        ],
      };

      const norm = normalizeCasaOpsSeedPayload(rawV2, DEFAULT_CTX);
      expect(norm.defaults_applied).toBe(true);
      expect(norm.issues.map((i) => i.path)).toEqual([
        "fixtures.fix-fridge.bogus_fix",
        "edges.targets[0].bogus_edge",
        "floor_plans[0].bogus_floor",
        "floor_plans[0].media.bogus_media",
        "floor_plans[0].media.remote.bogus_remote",
        "regions[0].bogus_region",
      ]);
      const payload = norm.payload as Record<string, unknown>;
      const fixtures = payload.fixtures as Record<string, Record<string, unknown>>;
      expect(fixtures["fix-fridge"]).toEqual({
        id: "fix-fridge",
        title: "Fridge",
        kind: "appliance",
        space_id: "space-kitchen",
        created_at: "2026-10-01T12:00:00Z",
        updated_at: "2026-10-01T12:00:00Z",
      });
      expect((payload.floor_plans as unknown[])[1]).toBe("non-object-floor");
      expect((payload.regions as unknown[])[1]).toBe(42);
    });

    it("AC-8: normalizes v4 recurrence (canonical weekday ordering & unknown-field rejection), targets entity_id, and occurrence timeline events", () => {
      const v4Ctx: NormalizationContext = {
        exported_at: "2026-10-01T12:00:00Z",
        source_version: 4,
      };
      const rawV4 = {
        spaces: { sp_k: { title: "Kitchen" } },
        fixtures: { fx_ac: { title: "Split AC", kind: "appliance", space_id: "sp_k" } },
        tasks: {
          t_weekly: {
            title: "Water indoor plants",
            status: "todo",
            priority: "P2",
            ball_in_court: "me",
            scheduled_date: "2026-10-06",
            recurrence: {
              mode: "fixed_calendar",
              interval: 1,
              unit: "week",
              weekdays: ["fri", "tue"],
              anchor_date: "2026-10-06",
            },
          },
          t_unknown_rec_field: {
            title: "Clean filter",
            status: "todo",
            priority: "P2",
            ball_in_court: "me",
            recurrence: {
              mode: "after_completion",
              interval: 3,
              unit: "month",
              bogus_rec: 1,
            },
          },
        },
        edges: {
          targets: [
            { entity_id: "t_weekly", fixture_id: "fx_ac" },
            { deliverable_id: "legacy_id", fixture_id: "fx_ac" },
          ],
        },
        timeline: [
          {
            id: "tl_c",
            entity_id: "t_weekly",
            created_at: "2026-10-01T12:00:00Z",
            kind: "system",
            event: {
              type: "occurrence_completed",
              completed_on: "2026-10-01",
              previous_scheduled_date: "2026-10-01",
              next_scheduled_date: "2026-10-06",
              previous_ball_in_court: "external",
              previous_follow_up_date: "2026-09-29",
              note: "Done early",
            },
          },
          {
            id: "tl_s",
            entity_id: "t_weekly",
            created_at: "2026-10-01T12:00:00Z",
            kind: "system",
            event: {
              type: "occurrence_skipped",
              skipped_on: "2026-10-02",
              previous_scheduled_date: null,
              next_scheduled_date: "2026-10-09",
              bogus_evt: true,
            },
          },
        ],
      };

      const norm = normalizeCasaOpsSeedPayload(rawV4, v4Ctx);
      const issuePaths = norm.issues.map((i) => `${i.code}:${i.path}`);
      expect(issuePaths).toEqual([
        "UNKNOWN_FIELD:tasks.t_unknown_rec_field.recurrence.bogus_rec",
        "UNKNOWN_FIELD:edges.targets[1].deliverable_id",
        "UNKNOWN_FIELD:timeline[1].event.bogus_evt",
      ]);

      const payload = norm.payload as Record<string, unknown>;
      const tasks = payload.tasks as Record<string, Record<string, unknown>>;
      const weeklyRec = tasks.t_weekly?.recurrence as Record<string, unknown> | undefined;
      expect(weeklyRec?.weekdays).toEqual(["tue", "fri"]);
      const timeline = payload.timeline as Array<Record<string, unknown>>;
      expect(timeline[0]?.event).toEqual({
        type: "occurrence_completed",
        completed_on: "2026-10-01",
        previous_scheduled_date: "2026-10-01",
        next_scheduled_date: "2026-10-06",
        previous_ball_in_court: "external",
        previous_follow_up_date: "2026-09-29",
        note: "Done early",
      });
    });
  });
});

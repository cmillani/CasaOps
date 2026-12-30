import { describe, expect, it } from "vitest";
import type { CasaOpsGraph, GateBallInCourt, MutationContext } from "../types";
import {
  addReferenceSpec,
  addTimelineNote,
  dismissCancellationReview,
  flipBallInCourt,
  removeReferenceSpec,
  updateReferenceSpec,
} from "./auxiliary";

const CREATED_AT = "2026-04-10T10:00:00Z";
const UPDATED_AT = "2026-04-15T14:30:00Z";
const LATER_AT = "2026-04-16T09:00:00Z";

function createCtx(now = UPDATED_AT, prefix = "aux"): MutationContext {
  let counter = 0;
  return {
    now,
    nextId: () => {
      counter += 1;
      return `${prefix}-${counter}`;
    },
  };
}

function makeFixtureGraph(): CasaOpsGraph {
  return {
    spaces: {
      S1: {
        id: "S1",
        title: "Main Bath",
        description: "Primary bathroom",
        parent_id: null,
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
    },
    gates: {
      G_LOCKED_EXT: {
        id: "G_LOCKED_EXT",
        title: "HOA Approval",
        description: "",
        parent_id: null,
        status: "locked",
        unlock_date: "2026-05-01",
        ball_in_court: "external",
        follow_up_date: "2026-04-20",
        priority: "P1",
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
      G_LOCKED_ME: {
        id: "G_LOCKED_ME",
        title: "Permit Submission",
        description: "",
        parent_id: null,
        status: "locked",
        unlock_date: null,
        ball_in_court: "me",
        follow_up_date: "2026-04-18",
        priority: null,
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
      G_UNLOCKED: {
        id: "G_UNLOCKED",
        title: "Utility Inspection",
        description: "",
        parent_id: null,
        status: "unlocked",
        unlock_date: null,
        ball_in_court: "none",
        follow_up_date: null,
        priority: null,
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
    },
    deliverables: {
      D1: {
        id: "D1",
        title: "Shower Glass",
        description: "",
        status: "planned",
        priority: "P1",
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
    },
    tasks: {
      T_EXT: {
        id: "T_EXT",
        title: "Get Glass Quote",
        description: "",
        parent_id: null,
        execution_type: "outreach",
        status: "in_progress",
        priority: "P1",
        ball_in_court: "external",
        follow_up_date: "2026-04-22",
        scheduled_date: null,
        recurrence: null,
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
      T_ME: {
        id: "T_ME",
        title: "Review Proposal",
        description: "",
        parent_id: null,
        execution_type: "coordination",
        status: "todo",
        priority: "P2",
        ball_in_court: "me",
        follow_up_date: "2026-04-19",
        scheduled_date: null,
        recurrence: null,
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
      T_DEFERRED: {
        id: "T_DEFERRED",
        title: "Paint Trim",
        description: "",
        parent_id: null,
        execution_type: "diy",
        status: "deferred",
        priority: "P3",
        ball_in_court: "me",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
      T_DONE: {
        id: "T_DONE",
        title: "Measure Opening",
        description: "",
        parent_id: null,
        execution_type: "diy",
        status: "done",
        priority: "P2",
        ball_in_court: "me",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
      T_CANCELED: {
        id: "T_CANCELED",
        title: "Old Option",
        description: "",
        parent_id: null,
        execution_type: "purchase",
        status: "canceled",
        priority: "P3",
        ball_in_court: "external",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
    },
    bundles: {
      B1: {
        id: "B1",
        title: "Glass Quotes",
        description: "",
        kind: "vendor_quote",
        notes: "",
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
    },
    contacts: {
      C1: {
        id: "C1",
        name: "Vendor A",
        role_or_trade: "Glazier",
        phone: "555-0100",
        email: "vendor-a@example.test",
        notes: "",
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
    },
    fixtures: {},
    edges: {
      depends_on: [],
      fulfills: [],
      advances: [],
      in_space: [],
      in_bundle: [],
      has_contact: [
        { entity_id: "T_EXT", contact_id: "C1", role: null },
        { entity_id: "G_LOCKED_EXT", contact_id: "C1", role: null },
      ],
      targets: [],
    },
    timeline: [
      {
        id: "tl-existing",
        entity_id: "T_EXT",
        created_at: CREATED_AT,
        kind: "note",
        text: "Initial outreach sent",
      },
    ],
    reference_specs: [
      {
        id: "spec-note",
        entity_id: "S1",
        kind: "note",
        label: "Shower width",
        value: "120 cm",
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
      {
        id: "spec-link",
        entity_id: "S1",
        kind: "link",
        label: "Glass catalog",
        value: "https://example.com/catalog",
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
      {
        id: "spec-note-url",
        entity_id: "S1",
        kind: "note",
        label: "Manual URL text",
        value: "https://example.com/manual",
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
      },
    ],
    cancellation_reviews: [
      {
        id: "rev-open",
        dependent_id: "D1",
        canceled_prerequisite_id: "T_CANCELED",
        canceled_at: CREATED_AT,
        dismissed_at: null,
      },
      {
        id: "rev-dismissed",
        dependent_id: "T_ME",
        canceled_prerequisite_id: "T_CANCELED",
        canceled_at: CREATED_AT,
        dismissed_at: UPDATED_AT,
      },
    ],
    floor_plans: [],
    regions: [],
  };
}

describe("auxiliary mutations", () => {
  describe("flipBallInCourt", () => {
    it("flips a task from external to me, auto-clears follow_up_date, preserves HAS_CONTACT, and emits system event", () => {
      const graph = makeFixtureGraph();
      const snapshot = structuredClone(graph);
      const res = flipBallInCourt(graph, "T_EXT", "me", createCtx());

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const updatedTask = res.value.graph.tasks.T_EXT;
      expect(updatedTask?.ball_in_court).toBe("me");
      expect(updatedTask?.follow_up_date).toBeNull();
      expect(updatedTask?.updated_at).toBe(UPDATED_AT);
      expect(res.value.graph.edges.has_contact).toEqual(graph.edges.has_contact);

      expect(res.value.graph.timeline).toHaveLength(2);
      expect(res.value.graph.timeline[1]).toEqual({
        id: "aux-1",
        entity_id: "T_EXT",
        created_at: UPDATED_AT,
        kind: "system",
        event: {
          type: "ball_in_court_flipped",
          from_owner: "external",
          to_owner: "me",
        },
      });

      // Strict immutability
      expect(graph).toEqual(snapshot);
    });

    it("flips a task from me to external, preserving existing follow_up_date when omitted", () => {
      const graph = makeFixtureGraph();
      const res = flipBallInCourt(graph, "T_ME", "external", createCtx());

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.graph.tasks.T_ME?.ball_in_court).toBe("external");
      expect(res.value.graph.tasks.T_ME?.follow_up_date).toBe("2026-04-19");
      expect(res.value.graph.tasks.T_ME?.updated_at).toBe(UPDATED_AT);
    });

    it("applies explicit follow_up_date on actual flip, overriding auto-clear or clearing on external", () => {
      const graph = makeFixtureGraph();

      const toMeWithDate = flipBallInCourt(graph, "T_EXT", "me", createCtx(), {
        follow_up_date: "2026-05-05",
      });
      expect(toMeWithDate.ok).toBe(true);
      if (toMeWithDate.ok) {
        expect(toMeWithDate.value.graph.tasks.T_EXT?.follow_up_date).toBe("2026-05-05");
      }

      const toExternalClearDate = flipBallInCourt(graph, "T_ME", "external", createCtx(), {
        follow_up_date: null,
      });
      expect(toExternalClearDate.ok).toBe(true);
      if (toExternalClearDate.ok) {
        expect(toExternalClearDate.value.graph.tasks.T_ME?.follow_up_date).toBeNull();
      }
    });

    it("flips a locked gate to none, auto-clearing follow_up_date and preserving HAS_CONTACT", () => {
      const graph = makeFixtureGraph();
      const res = flipBallInCourt(graph, "G_LOCKED_EXT", "none", createCtx());

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.graph.gates.G_LOCKED_EXT?.ball_in_court).toBe("none");
      expect(res.value.graph.gates.G_LOCKED_EXT?.follow_up_date).toBeNull();
      expect(res.value.graph.gates.G_LOCKED_EXT?.updated_at).toBe(UPDATED_AT);
      expect(res.value.graph.edges.has_contact).toEqual(graph.edges.has_contact);
      expect(res.value.graph.timeline[1]).toEqual({
        id: "aux-1",
        entity_id: "G_LOCKED_EXT",
        created_at: UPDATED_AT,
        kind: "system",
        event: {
          type: "ball_in_court_flipped",
          from_owner: "external",
          to_owner: "none",
        },
      });
    });

    it("flips a locked gate to external while preserving follow_up_date and allows flipping a deferred task", () => {
      const graph = makeFixtureGraph();

      const gateRes = flipBallInCourt(graph, "G_LOCKED_ME", "external", createCtx());
      expect(gateRes.ok).toBe(true);
      if (gateRes.ok) {
        expect(gateRes.value.graph.gates.G_LOCKED_ME?.ball_in_court).toBe("external");
        expect(gateRes.value.graph.gates.G_LOCKED_ME?.follow_up_date).toBe("2026-04-18");
      }

      const deferredRes = flipBallInCourt(graph, "T_DEFERRED", "external", createCtx());
      expect(deferredRes.ok).toBe(true);
      if (deferredRes.ok) {
        expect(deferredRes.value.graph.tasks.T_DEFERRED?.ball_in_court).toBe("external");
      }
    });

    it("appends user note immediately after ball_in_court_flipped so note sorts above system event", () => {
      const graph = makeFixtureGraph();
      const res = flipBallInCourt(graph, "T_EXT", "me", createCtx(), {
        note: "  Received revised quote  ",
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.graph.timeline).toHaveLength(3);
      expect(res.value.graph.timeline[1]).toEqual({
        id: "aux-1",
        entity_id: "T_EXT",
        created_at: UPDATED_AT,
        kind: "system",
        event: {
          type: "ball_in_court_flipped",
          from_owner: "external",
          to_owner: "me",
        },
      });
      expect(res.value.graph.timeline[2]).toEqual({
        id: "aux-2",
        entity_id: "T_EXT",
        created_at: UPDATED_AT,
        kind: "note",
        text: "Received revised quote",
      });
    });

    it("handles no-op flip without emitting system event or auto-clearing follow_up_date", () => {
      const graph = makeFixtureGraph();

      // Pure no-op on me task with existing follow_up_date — should not require nextId
      const pureNoOp = flipBallInCourt(graph, "T_ME", "me", { now: UPDATED_AT });
      expect(pureNoOp.ok).toBe(true);
      if (pureNoOp.ok) {
        expect(pureNoOp.value.graph.tasks.T_ME?.follow_up_date).toBe("2026-04-19");
        expect(pureNoOp.value.graph.tasks.T_ME?.updated_at).toBe(CREATED_AT);
        expect(pureNoOp.value.graph.timeline).toHaveLength(1);
      }

      // No-op flip with same follow_up_date does not bump updated_at
      const sameDateNoOp = flipBallInCourt(
        graph,
        "T_ME",
        "me",
        { now: UPDATED_AT },
        { follow_up_date: "2026-04-19" },
      );
      expect(sameDateNoOp.ok).toBe(true);
      if (sameDateNoOp.ok) {
        expect(sameDateNoOp.value.graph.tasks.T_ME?.updated_at).toBe(CREATED_AT);
        expect(sameDateNoOp.value.graph.timeline).toHaveLength(1);
      }

      // No-op flip with explicit changed follow_up_date and note on task
      const updatedNoOpTask = flipBallInCourt(graph, "T_EXT", "external", createCtx(), {
        follow_up_date: "2026-04-30",
        note: "Vendor promised update next week",
      });
      expect(updatedNoOpTask.ok).toBe(true);
      if (updatedNoOpTask.ok) {
        expect(updatedNoOpTask.value.graph.tasks.T_EXT?.follow_up_date).toBe("2026-04-30");
        expect(updatedNoOpTask.value.graph.tasks.T_EXT?.updated_at).toBe(UPDATED_AT);
        expect(updatedNoOpTask.value.graph.timeline).toHaveLength(2);
        expect(updatedNoOpTask.value.graph.timeline[1]).toEqual({
          id: "aux-1",
          entity_id: "T_EXT",
          created_at: UPDATED_AT,
          kind: "note",
          text: "Vendor promised update next week",
        });
      }

      // No-op flip on gate with changed follow_up_date
      const updatedNoOpGate = flipBallInCourt(
        graph,
        "G_LOCKED_EXT",
        "external",
        { now: UPDATED_AT },
        { follow_up_date: null },
      );
      expect(updatedNoOpGate.ok).toBe(true);
      if (updatedNoOpGate.ok) {
        expect(updatedNoOpGate.value.graph.gates.G_LOCKED_EXT?.follow_up_date).toBeNull();
        expect(updatedNoOpGate.value.graph.gates.G_LOCKED_EXT?.updated_at).toBe(UPDATED_AT);
        expect(updatedNoOpGate.value.graph.timeline).toHaveLength(1);
      }

      // No-op flip with note only (no entity field change)
      const noteOnlyNoOp = flipBallInCourt(graph, "G_LOCKED_ME", "me", createCtx(), {
        note: "Checked portal",
      });
      expect(noteOnlyNoOp.ok).toBe(true);
      if (noteOnlyNoOp.ok) {
        expect(noteOnlyNoOp.value.graph.gates.G_LOCKED_ME?.updated_at).toBe(CREATED_AT);
        expect(noteOnlyNoOp.value.graph.gates.G_LOCKED_ME?.follow_up_date).toBe("2026-04-18");
        expect(noteOnlyNoOp.value.graph.timeline).toHaveLength(2);
        expect(noteOnlyNoOp.value.graph.timeline[1]?.kind).toBe("note");
      }
    });

    it("rejects invalid timestamp, missing entity, unsupported entity types, resolved entities, and invalid owners", () => {
      const graph = makeFixtureGraph();

      const badTs = flipBallInCourt(graph, "T_EXT", "me", createCtx("not-a-timestamp"));
      expect(badTs.ok).toBe(false);
      if (!badTs.ok) expect(badTs.error.code).toBe("INVALID_TIMESTAMP");

      const missing = flipBallInCourt(graph, "MISSING", "me", createCtx());
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.error.code).toBe("ENTITY_NOT_FOUND");
        expect(missing.error.entity_id).toBe("MISSING");
      }

      for (const nonFlippableId of ["S1", "D1", "B1", "C1"]) {
        const res = flipBallInCourt(graph, nonFlippableId, "me", createCtx());
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_STATUS_TRANSITION");
          expect(res.error.entity_id).toBe(nonFlippableId);
        }
      }

      for (const resolvedId of ["T_DONE", "T_CANCELED", "G_UNLOCKED"]) {
        const res = flipBallInCourt(graph, resolvedId, "me", createCtx());
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_STATUS_TRANSITION");
          expect(res.error.entity_id).toBe(resolvedId);
        }
      }

      const taskToNone = flipBallInCourt(graph, "T_EXT", "none", createCtx());
      expect(taskToNone.ok).toBe(false);
      if (!taskToNone.ok) {
        expect(taskToNone.error.code).toBe("INVALID_STATUS_TRANSITION");
        expect(taskToNone.error.entity_id).toBe("T_EXT");
      }

      const badOwner = flipBallInCourt(
        graph,
        "T_EXT",
        "vendor" as unknown as GateBallInCourt,
        createCtx(),
      );
      expect(badOwner.ok).toBe(false);
      if (!badOwner.ok) expect(badOwner.error.code).toBe("INVALID_FIELD");
    });

    it("rejects invalid follow_up_date, whitespace-only note, missing ID generator, and duplicate timeline IDs", () => {
      const graph = makeFixtureGraph();

      const badDate = flipBallInCourt(graph, "T_EXT", "me", createCtx(), {
        follow_up_date: "2026-02-29",
      });
      expect(badDate.ok).toBe(false);
      if (!badDate.ok) expect(badDate.error.code).toBe("INVALID_DATE");

      const blankNote = flipBallInCourt(graph, "T_EXT", "me", createCtx(), {
        note: "   \t\n ",
      });
      expect(blankNote.ok).toBe(false);
      if (!blankNote.ok) expect(blankNote.error.code).toBe("INVALID_FIELD");

      const missingGenFlip = flipBallInCourt(graph, "T_EXT", "me", { now: UPDATED_AT });
      expect(missingGenFlip.ok).toBe(false);
      if (!missingGenFlip.ok) expect(missingGenFlip.error.code).toBe("MISSING_ID_GENERATOR");

      const missingGenNoteNoOp = flipBallInCourt(
        graph,
        "T_EXT",
        "external",
        { now: UPDATED_AT },
        { note: "Pinged vendor" },
      );
      expect(missingGenNoteNoOp.ok).toBe(false);
      if (!missingGenNoteNoOp.ok) {
        expect(missingGenNoteNoOp.error.code).toBe("MISSING_ID_GENERATOR");
      }

      // Duplicate ID on the second entry (note after system event)
      const duplicateSecondId = flipBallInCourt(
        graph,
        "T_EXT",
        "me",
        { now: UPDATED_AT, nextId: () => "same-id" },
        { note: "Note after flip" },
      );
      expect(duplicateSecondId.ok).toBe(false);
      if (!duplicateSecondId.ok) {
        expect(duplicateSecondId.error.code).toBe("DUPLICATE_ENTITY_ID");
        expect(duplicateSecondId.error.entity_id).toBe("same-id");
      }
    });
  });

  describe("dismissCancellationReview", () => {
    it("dismisses an active cancellation review immutably", () => {
      const graph = makeFixtureGraph();
      const snapshot = structuredClone(graph);
      const res = dismissCancellationReview(graph, "rev-open", { now: UPDATED_AT });

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.graph.cancellation_reviews).toHaveLength(2);
      expect(res.value.graph.cancellation_reviews[0]).toEqual({
        ...graph.cancellation_reviews[0],
        dismissed_at: UPDATED_AT,
      });
      expect(res.value.graph.cancellation_reviews[1]).toEqual(graph.cancellation_reviews[1]);
      expect(graph).toEqual(snapshot);
    });

    it("is idempotent when already dismissed and preserves original dismissed_at", () => {
      const graph = makeFixtureGraph();
      const res = dismissCancellationReview(graph, "rev-dismissed", { now: LATER_AT });

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.graph.cancellation_reviews[1]?.dismissed_at).toBe(UPDATED_AT);
    });

    it("rejects invalid timestamp and missing review ID", () => {
      const graph = makeFixtureGraph();

      const badTs = dismissCancellationReview(graph, "rev-open", { now: "2026-02-29T10:00:00Z" });
      expect(badTs.ok).toBe(false);
      if (!badTs.ok) expect(badTs.error.code).toBe("INVALID_TIMESTAMP");

      const missing = dismissCancellationReview(graph, "rev-missing", { now: UPDATED_AT });
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.error.code).toBe("ENTITY_NOT_FOUND");
        expect(missing.error.entity_id).toBe("rev-missing");
      }
    });
  });

  describe("addTimelineNote", () => {
    it("appends a trimmed note to any core entity immutably", () => {
      const graph = makeFixtureGraph();
      const snapshot = structuredClone(graph);

      for (const entityId of ["S1", "G_LOCKED_EXT", "D1", "T_ME", "B1", "C1"]) {
        const res = addTimelineNote(graph, entityId, "  Verified details  ", createCtx());
        expect(res.ok).toBe(true);
        if (!res.ok) continue;

        expect(res.value.entry).toEqual({
          id: "aux-1",
          entity_id: entityId,
          created_at: UPDATED_AT,
          kind: "note",
          text: "Verified details",
        });
        expect(res.value.graph.timeline).toHaveLength(2);
        expect(res.value.graph.timeline[1]).toEqual(res.value.entry);
      }

      expect(graph).toEqual(snapshot);
    });

    it("rejects invalid timestamp, missing entity, empty text, missing ID generator, and duplicate ID", () => {
      const graph = makeFixtureGraph();

      const badTs = addTimelineNote(graph, "S1", "Hello", createCtx("bad-ts"));
      expect(badTs.ok).toBe(false);
      if (!badTs.ok) expect(badTs.error.code).toBe("INVALID_TIMESTAMP");

      const missing = addTimelineNote(graph, "NOPE", "Hello", createCtx());
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.error.code).toBe("ENTITY_NOT_FOUND");
        expect(missing.error.entity_id).toBe("NOPE");
      }

      const empty = addTimelineNote(graph, "S1", "   ", createCtx());
      expect(empty.ok).toBe(false);
      if (!empty.ok) expect(empty.error.code).toBe("INVALID_FIELD");

      const noGen = addTimelineNote(graph, "S1", "Hello", { now: UPDATED_AT });
      expect(noGen.ok).toBe(false);
      if (!noGen.ok) expect(noGen.error.code).toBe("MISSING_ID_GENERATOR");

      const dupId = addTimelineNote(graph, "S1", "Hello", {
        now: UPDATED_AT,
        nextId: () => "tl-existing",
      });
      expect(dupId.ok).toBe(false);
      if (!dupId.ok) {
        expect(dupId.error.code).toBe("DUPLICATE_ENTITY_ID");
        expect(dupId.error.entity_id).toBe("tl-existing");
      }
    });
  });

  describe("addReferenceSpec", () => {
    it("adds note and link specs with generated or explicit IDs immutably", () => {
      const graph = makeFixtureGraph();
      const snapshot = structuredClone(graph);

      const noteRes = addReferenceSpec(
        graph,
        {
          entity_id: "S1",
          kind: "note",
          label: "  Tile code  ",
          value: "  Matte White 30x60  ",
        },
        createCtx(),
      );
      expect(noteRes.ok).toBe(true);
      if (noteRes.ok) {
        expect(noteRes.value.spec).toEqual({
          id: "aux-1",
          entity_id: "S1",
          kind: "note",
          label: "Tile code",
          value: "Matte White 30x60",
          created_at: UPDATED_AT,
          updated_at: UPDATED_AT,
        });
        expect(noteRes.value.graph.reference_specs).toHaveLength(4);
      }

      const linkRes = addReferenceSpec(
        graph,
        {
          id: "spec-explicit",
          entity_id: "D1",
          kind: "link",
          label: "Spec sheet",
          value: "  https://example.com/specs/glass.pdf  ",
        },
        { now: UPDATED_AT },
      );
      expect(linkRes.ok).toBe(true);
      if (linkRes.ok) {
        expect(linkRes.value.spec).toEqual({
          id: "spec-explicit",
          entity_id: "D1",
          kind: "link",
          label: "Spec sheet",
          value: "https://example.com/specs/glass.pdf",
          created_at: UPDATED_AT,
          updated_at: UPDATED_AT,
        });
      }

      expect(graph).toEqual(snapshot);
    });

    it("rejects invalid timestamp, missing entity, invalid kind, blank label/value, unsafe URLs, and ID errors", () => {
      const graph = makeFixtureGraph();

      const badTs = addReferenceSpec(
        graph,
        { entity_id: "S1", kind: "note", label: "A", value: "B" },
        createCtx("invalid"),
      );
      expect(badTs.ok).toBe(false);
      if (!badTs.ok) expect(badTs.error.code).toBe("INVALID_TIMESTAMP");

      const missingEntity = addReferenceSpec(
        graph,
        { entity_id: "MISSING", kind: "note", label: "A", value: "B" },
        createCtx(),
      );
      expect(missingEntity.ok).toBe(false);
      if (!missingEntity.ok) {
        expect(missingEntity.error.code).toBe("ENTITY_NOT_FOUND");
        expect(missingEntity.error.entity_id).toBe("MISSING");
      }

      const badKind = addReferenceSpec(
        graph,
        {
          entity_id: "S1",
          kind: "file" as unknown as "note",
          label: "A",
          value: "B",
        },
        createCtx(),
      );
      expect(badKind.ok).toBe(false);
      if (!badKind.ok) expect(badKind.error.code).toBe("INVALID_FIELD");

      const blankLabel = addReferenceSpec(
        graph,
        { entity_id: "S1", kind: "note", label: "  ", value: "B" },
        createCtx(),
      );
      expect(blankLabel.ok).toBe(false);
      if (!blankLabel.ok) expect(blankLabel.error.code).toBe("INVALID_FIELD");

      const blankNoteValue = addReferenceSpec(
        graph,
        { entity_id: "S1", kind: "note", label: "A", value: "  " },
        createCtx(),
      );
      expect(blankNoteValue.ok).toBe(false);
      if (!blankNoteValue.ok) expect(blankNoteValue.error.code).toBe("INVALID_FIELD");

      for (const badUrl of [
        "javascript:alert(1)",
        "data:text/html,hi",
        "ftp://example.com/a",
        "not a url",
        "   ",
      ]) {
        const badLink = addReferenceSpec(
          graph,
          { entity_id: "S1", kind: "link", label: "Bad link", value: badUrl },
          createCtx(),
        );
        expect(badLink.ok).toBe(false);
        if (!badLink.ok) expect(badLink.error.code).toBe("INVALID_URL");
      }

      const missingGen = addReferenceSpec(
        graph,
        { entity_id: "S1", kind: "note", label: "A", value: "B" },
        { now: UPDATED_AT },
      );
      expect(missingGen.ok).toBe(false);
      if (!missingGen.ok) expect(missingGen.error.code).toBe("MISSING_ID_GENERATOR");

      const dupExplicit = addReferenceSpec(
        graph,
        { id: "spec-note", entity_id: "S1", kind: "note", label: "A", value: "B" },
        { now: UPDATED_AT },
      );
      expect(dupExplicit.ok).toBe(false);
      if (!dupExplicit.ok) {
        expect(dupExplicit.error.code).toBe("DUPLICATE_ENTITY_ID");
        expect(dupExplicit.error.entity_id).toBe("spec-note");
      }
    });
  });

  describe("updateReferenceSpec", () => {
    it("updates label, value, and kind immutably while preserving created_at and updating updated_at", () => {
      const graph = makeFixtureGraph();
      const snapshot = structuredClone(graph);

      const res = updateReferenceSpec(
        graph,
        "spec-note",
        { label: "  Door width  ", value: "  125 cm  " },
        { now: UPDATED_AT },
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.value.spec).toEqual({
          id: "spec-note",
          entity_id: "S1",
          kind: "note",
          label: "Door width",
          value: "125 cm",
          created_at: CREATED_AT,
          updated_at: UPDATED_AT,
        });
        expect(res.value.graph.reference_specs[0]).toEqual(res.value.spec);
        expect(res.value.graph.reference_specs[1]).toEqual(graph.reference_specs[1]);
      }

      // Switching note -> link when existing value is already a valid URL
      const noteToLinkExistingUrl = updateReferenceSpec(
        graph,
        "spec-note-url",
        { kind: "link" },
        { now: UPDATED_AT },
      );
      expect(noteToLinkExistingUrl.ok).toBe(true);
      if (noteToLinkExistingUrl.ok) {
        expect(noteToLinkExistingUrl.value.spec.kind).toBe("link");
        expect(noteToLinkExistingUrl.value.spec.value).toBe("https://example.com/manual");
      }

      // Switching note -> link while supplying a new valid URL
      const noteToLinkWithNewUrl = updateReferenceSpec(
        graph,
        "spec-note",
        { kind: "link", value: "http://example.com/width" },
        { now: UPDATED_AT },
      );
      expect(noteToLinkWithNewUrl.ok).toBe(true);
      if (noteToLinkWithNewUrl.ok) {
        expect(noteToLinkWithNewUrl.value.spec.kind).toBe("link");
        expect(noteToLinkWithNewUrl.value.spec.value).toBe("http://example.com/width");
      }

      // Switching link -> note allows non-URL text
      const linkToNote = updateReferenceSpec(
        graph,
        "spec-link",
        { kind: "note", value: "Ask vendor for printed catalog" },
        { now: UPDATED_AT },
      );
      expect(linkToNote.ok).toBe(true);
      if (linkToNote.ok) {
        expect(linkToNote.value.spec.kind).toBe("note");
        expect(linkToNote.value.spec.value).toBe("Ask vendor for printed catalog");
      }

      expect(graph).toEqual(snapshot);
    });

    it("enforces URL validation when switching kind from note to link or updating a link value", () => {
      const graph = makeFixtureGraph();

      // Switching note with non-URL value to link without providing a valid URL fails
      const invalidSwitch = updateReferenceSpec(
        graph,
        "spec-note",
        { kind: "link" },
        { now: UPDATED_AT },
      );
      expect(invalidSwitch.ok).toBe(false);
      if (!invalidSwitch.ok) expect(invalidSwitch.error.code).toBe("INVALID_URL");

      // Updating existing link to javascript: URL fails
      const unsafeLinkUpdate = updateReferenceSpec(
        graph,
        "spec-link",
        { value: "javascript:alert(1)" },
        { now: UPDATED_AT },
      );
      expect(unsafeLinkUpdate.ok).toBe(false);
      if (!unsafeLinkUpdate.ok) expect(unsafeLinkUpdate.error.code).toBe("INVALID_URL");
    });

    it("rejects invalid timestamp, missing spec, invalid kind, blank label, and blank note value", () => {
      const graph = makeFixtureGraph();

      const badTs = updateReferenceSpec(graph, "spec-note", { label: "Ok" }, { now: "bad" });
      expect(badTs.ok).toBe(false);
      if (!badTs.ok) expect(badTs.error.code).toBe("INVALID_TIMESTAMP");

      const missing = updateReferenceSpec(
        graph,
        "spec-missing",
        { label: "Ok" },
        { now: UPDATED_AT },
      );
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.error.code).toBe("ENTITY_NOT_FOUND");
        expect(missing.error.entity_id).toBe("spec-missing");
      }

      const badKind = updateReferenceSpec(
        graph,
        "spec-note",
        { kind: "image" as unknown as "note" },
        { now: UPDATED_AT },
      );
      expect(badKind.ok).toBe(false);
      if (!badKind.ok) expect(badKind.error.code).toBe("INVALID_FIELD");

      const blankLabel = updateReferenceSpec(
        graph,
        "spec-note",
        { label: "   " },
        { now: UPDATED_AT },
      );
      expect(blankLabel.ok).toBe(false);
      if (!blankLabel.ok) expect(blankLabel.error.code).toBe("INVALID_FIELD");

      const blankValue = updateReferenceSpec(
        graph,
        "spec-note",
        { value: "   " },
        { now: UPDATED_AT },
      );
      expect(blankValue.ok).toBe(false);
      if (!blankValue.ok) expect(blankValue.error.code).toBe("INVALID_FIELD");
    });
  });

  describe("removeReferenceSpec", () => {
    it("removes an existing reference spec immutably", () => {
      const graph = makeFixtureGraph();
      const snapshot = structuredClone(graph);

      const res = removeReferenceSpec(graph, "spec-link");
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.graph.reference_specs.map((s) => s.id)).toEqual([
        "spec-note",
        "spec-note-url",
      ]);
      expect(graph).toEqual(snapshot);
    });

    it("returns ENTITY_NOT_FOUND when spec ID does not exist", () => {
      const graph = makeFixtureGraph();

      const res = removeReferenceSpec(graph, "spec-missing");
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("ENTITY_NOT_FOUND");
        expect(res.error.entity_id).toBe("spec-missing");
      }
    });
  });
});

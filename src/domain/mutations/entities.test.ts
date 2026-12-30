import { describe, expect, it } from "vitest";
import {
  buildTestGraph,
  createTestContext,
  DEFAULT_NOW,
  DEFAULT_TODAY,
  makeBundle,
  makeContact,
  makeDeliverable,
  makeFixture,
  makeGate,
  makeSpace,
  makeTask,
} from "../../test/domainFixtures";
import { deriveGraphState } from "../derive";
import { buildPrecedenceGraph } from "../gprec";
import { createEmptyGraph } from "../graph";
import type {
  BundleKind,
  DeliverableStatus,
  ExecutionType,
  FixtureKind,
  GateBallInCourt,
  GateStatus,
  Priority,
  TaskBallInCourt,
  TaskStatus,
} from "../types";
import { validateGraph } from "../validate";
import {
  addAdvances,
  addDependency,
  addFulfills,
  addHasContact,
  addInBundle,
  addInSpace,
  addTargets,
} from "./edges";
import {
  createBundle,
  createContact,
  createDeliverable,
  createFixture,
  createGate,
  createSpace,
  createTask,
  setParent,
  updateBundle,
  updateContact,
  updateDeliverable,
  updateFixture,
  updateGate,
  updateSpace,
  updateTask,
} from "./entities";
import { transitionStatus } from "./transition";

const LATER_NOW = "2026-04-16T09:30:00Z";

describe("Entity CRUD mutations", () => {
  describe("createSpace & updateSpace", () => {
    it("creates a Space with generated ID, trimmed title, defaults, and immutability", () => {
      const graph = createEmptyGraph();
      const ctx = createTestContext(DEFAULT_NOW, "sp");

      const result = createSpace(graph, { title: "  Kitchen  " }, ctx);
      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }

      expect(result.value.entity).toEqual({
        id: "sp_1",
        title: "Kitchen",
        description: "",
        parent_id: null,
        created_at: DEFAULT_NOW,
        updated_at: DEFAULT_NOW,
      });
      expect(result.value.graph.spaces.sp_1).toEqual(result.value.entity);
      expect(graph.spaces.sp_1).toBeUndefined();
    });

    it("creates a Space with explicit ID, description, and valid parent_id", () => {
      const graph = buildTestGraph({ spaces: [makeSpace("S_MAIN", { title: "Main Floor" })] });
      const result = createSpace(
        graph,
        {
          id: "S_PANTRY",
          title: "Pantry",
          description: "Walk-in pantry shelves",
          parent_id: "S_MAIN",
        },
        { now: LATER_NOW },
      );

      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      expect(result.value.entity.id).toBe("S_PANTRY");
      expect(result.value.entity.parent_id).toBe("S_MAIN");
      expect(result.value.entity.description).toBe("Walk-in pantry shelves");
      expect(result.value.entity.created_at).toBe(LATER_NOW);
    });

    it("rejects invalid timestamp, missing ID generator, invalid/duplicate IDs, and empty title", () => {
      const graph = buildTestGraph({ tasks: [makeTask("T1")] });

      expect(createSpace(graph, { id: "S1", title: "Room" }, { now: "not-a-timestamp" })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_TIMESTAMP" }),
        }),
      );

      expect(createSpace(graph, { title: "Room" }, { now: DEFAULT_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "MISSING_ID_GENERATOR" }),
        }),
      );

      expect(createSpace(graph, { id: "   ", title: "Room" }, { now: DEFAULT_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_ENTITY_ID" }),
        }),
      );

      expect(createSpace(graph, { id: "T1", title: "Room" }, { now: DEFAULT_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "DUPLICATE_ENTITY_ID", entity_id: "T1" }),
        }),
      );

      expect(createSpace(graph, { id: "S1", title: "   " }, { now: DEFAULT_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        createSpace(
          graph,
          { id: "S1", title: "Room", description: 42 as unknown as string },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );
    });

    it("validates parent_id on createSpace (SELF_REFERENCE, ENTITY_NOT_FOUND, INVALID_EDGE_ENDPOINT)", () => {
      const graph = buildTestGraph({ tasks: [makeTask("T1")] });

      expect(
        createSpace(graph, { id: "S1", title: "Room", parent_id: "S1" }, { now: DEFAULT_NOW }),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "SELF_REFERENCE" }),
        }),
      );

      expect(
        createSpace(
          graph,
          { id: "S1", title: "Room", parent_id: "S_MISSING" },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "S_MISSING" }),
        }),
      );

      expect(
        createSpace(graph, { id: "S1", title: "Room", parent_id: "T1" }, { now: DEFAULT_NOW }),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT" }),
        }),
      );
    });

    it("updates Space metadata while preserving created_at, parent_id, and immutability", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S_ROOT"), makeSpace("S1", { title: "Bath", parent_id: "S_ROOT" })],
      });

      const unsafePatch = {
        title: "  Primary Bath  ",
        description: "Second floor bathroom",
        parent_id: null,
      } as unknown as Parameters<typeof updateSpace>[2];

      const result = updateSpace(graph, "S1", unsafePatch, { now: LATER_NOW });
      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }

      expect(result.value.entity).toEqual({
        id: "S1",
        title: "Primary Bath",
        description: "Second floor bathroom",
        parent_id: "S_ROOT",
        created_at: DEFAULT_NOW,
        updated_at: LATER_NOW,
      });
      expect(graph.spaces.S1?.title).toBe("Bath");
    });

    it("rejects updateSpace on missing entity, prototype keys, invalid timestamp, and invalid fields", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1")],
        tasks: [makeTask("T1")],
      });

      expect(updateSpace(graph, "S1", { title: "Valid" }, { now: "bad" })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_TIMESTAMP" }),
        }),
      );

      expect(updateSpace(graph, "S_MISSING", { title: "Valid" }, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "S_MISSING" }),
        }),
      );

      expect(updateSpace(graph, "T1", { title: "Valid" }, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "T1" }),
        }),
      );

      expect(updateSpace(graph, "toString", { title: "Valid" }, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "toString" }),
        }),
      );

      expect(updateSpace(graph, "S1", { title: "  " }, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );
    });
  });

  describe("createGate & updateGate", () => {
    it("creates a Gate with spec defaults and accepts full valid fields", () => {
      const graph = createEmptyGraph();
      const ctx = createTestContext(DEFAULT_NOW, "g");

      const defaultRes = createGate(graph, { title: "  Permit Approval  " }, ctx);
      expect(defaultRes.ok).toBe(true);
      if (!defaultRes.ok) {
        return;
      }
      expect(defaultRes.value.entity).toEqual({
        id: "g_1",
        title: "Permit Approval",
        description: "",
        parent_id: null,
        status: "locked",
        unlock_date: null,
        ball_in_court: "none",
        follow_up_date: null,
        priority: null,
        created_at: DEFAULT_NOW,
        updated_at: DEFAULT_NOW,
      });

      const fullRes = createGate(
        defaultRes.value.graph,
        {
          id: "G_SUB",
          title: "Electrical Permit",
          description: "City inspection sign-off",
          parent_id: "g_1",
          status: "locked",
          unlock_date: "2026-05-01",
          ball_in_court: "external",
          follow_up_date: "2026-04-20",
          priority: "P1",
        },
        ctx,
      );
      expect(fullRes.ok).toBe(true);
      if (!fullRes.ok) {
        return;
      }
      expect(fullRes.value.entity.unlock_date).toBe("2026-05-01");
      expect(fullRes.value.entity.follow_up_date).toBe("2026-04-20");
      expect(fullRes.value.entity.ball_in_court).toBe("external");
      expect(fullRes.value.entity.priority).toBe("P1");
    });

    it("rejects invalid Gate enums, dates, and containment consistency violations on createGate", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G_OPEN", { status: "unlocked" })],
        spaces: [makeSpace("S1")],
      });

      expect(
        createGate(
          graph,
          { id: "G1", title: "Gate", status: "done" as unknown as GateStatus },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        createGate(
          graph,
          { id: "G1", title: "Gate", ball_in_court: "vendor" as unknown as GateBallInCourt },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        createGate(
          graph,
          { id: "G1", title: "Gate", priority: "P9" as unknown as Priority },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        createGate(
          graph,
          { id: "G1", title: "Gate", unlock_date: "2026-02-30" },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_DATE" }),
        }),
      );

      expect(
        createGate(
          graph,
          { id: "G1", title: "Gate", follow_up_date: "2026/04/20" },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_DATE" }),
        }),
      );

      expect(
        createGate(graph, { id: "G1", title: "Gate", parent_id: "G1" }, { now: DEFAULT_NOW }),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "SELF_REFERENCE" }),
        }),
      );

      expect(
        createGate(graph, { id: "G1", title: "Gate", parent_id: "S1" }, { now: DEFAULT_NOW }),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT" }),
        }),
      );

      expect(
        createGate(
          graph,
          { id: "G_CHILD_LOCKED", title: "Locked Child", parent_id: "G_OPEN", status: "locked" },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "CONTAINMENT_INCONSISTENCY" }),
        }),
      );

      const unlockedChild = createGate(
        graph,
        { id: "G_CHILD_OPEN", title: "Unlocked Child", parent_id: "G_OPEN", status: "unlocked" },
        { now: DEFAULT_NOW },
      );
      expect(unlockedChild.ok).toBe(true);
    });

    it("updates Gate non-lifecycle fields and preserves status, parent_id, and ball_in_court", () => {
      const graph = buildTestGraph({
        gates: [
          makeGate("G_PARENT"),
          makeGate("G1", {
            parent_id: "G_PARENT",
            status: "locked",
            ball_in_court: "external",
            unlock_date: "2026-05-01",
            follow_up_date: "2026-04-20",
            priority: "P1",
          }),
        ],
      });

      const unsafePatch = {
        title: "  Updated Gate  ",
        description: "Updated details",
        unlock_date: null,
        follow_up_date: "2026-04-25",
        priority: null,
        status: "unlocked",
        parent_id: null,
        ball_in_court: "me",
      } as unknown as Parameters<typeof updateGate>[2];

      const result = updateGate(graph, "G1", unsafePatch, { now: LATER_NOW });
      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }

      expect(result.value.entity).toEqual({
        id: "G1",
        title: "Updated Gate",
        description: "Updated details",
        parent_id: "G_PARENT",
        status: "locked",
        unlock_date: null,
        ball_in_court: "external",
        follow_up_date: "2026-04-25",
        priority: null,
        created_at: DEFAULT_NOW,
        updated_at: LATER_NOW,
      });

      expect(updateGate(graph, "G_MISSING", { title: "X" }, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND" }),
        }),
      );

      expect(updateGate(graph, "G1", { unlock_date: "invalid" }, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_DATE" }),
        }),
      );
    });
  });

  describe("createDeliverable & updateDeliverable", () => {
    it("creates and updates a Deliverable with defaults, validation, and lifecycle separation", () => {
      const graph = createEmptyGraph();
      const ctx = createTestContext(DEFAULT_NOW, "d");

      const created = createDeliverable(graph, { title: "  Cabinet Doors  " }, ctx);
      expect(created.ok).toBe(true);
      if (!created.ok) {
        return;
      }
      expect(created.value.entity).toEqual({
        id: "d_1",
        title: "Cabinet Doors",
        description: "",
        status: "planned",
        priority: "P2",
        created_at: DEFAULT_NOW,
        updated_at: DEFAULT_NOW,
      });

      const unsafePatch = {
        title: "  Painted Cabinet Doors  ",
        description: "Matte white finish",
        priority: "P0" as const,
        status: "done",
      } as unknown as Parameters<typeof updateDeliverable>[2];

      const updated = updateDeliverable(created.value.graph, "d_1", unsafePatch, {
        now: LATER_NOW,
      });
      expect(updated.ok).toBe(true);
      if (!updated.ok) {
        return;
      }
      expect(updated.value.entity).toEqual({
        id: "d_1",
        title: "Painted Cabinet Doors",
        description: "Matte white finish",
        status: "planned",
        priority: "P0",
        created_at: DEFAULT_NOW,
        updated_at: LATER_NOW,
      });
    });

    it("rejects invalid Deliverable status, priority, and missing entity", () => {
      const graph = buildTestGraph({ deliverables: [makeDeliverable("D1")] });

      expect(
        createDeliverable(
          graph,
          { id: "D2", title: "Item", status: "todo" as unknown as DeliverableStatus },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        createDeliverable(
          graph,
          { id: "D2", title: "Item", priority: null as unknown as Priority },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        updateDeliverable(
          graph,
          "D1",
          { priority: "P5" as unknown as Priority },
          { now: LATER_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(updateDeliverable(graph, "D_NONE", { title: "X" }, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "D_NONE" }),
        }),
      );
    });
  });

  describe("createTask & updateTask", () => {
    it("creates a Task with spec defaults and enforces parent containment rules", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_DONE", { status: "done" }),
          makeTask("T_CANCELED", { status: "canceled" }),
        ],
      });
      const ctx = createTestContext(DEFAULT_NOW, "t");

      const created = createTask(graph, { title: "  Measure Wall  " }, ctx);
      expect(created.ok).toBe(true);
      if (!created.ok) {
        return;
      }
      expect(created.value.entity).toEqual({
        id: "t_1",
        title: "Measure Wall",
        description: "",
        parent_id: null,
        execution_type: null,
        status: "todo",
        priority: "P2",
        ball_in_court: "me",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: DEFAULT_NOW,
        updated_at: DEFAULT_NOW,
      });

      // Unresolved child under done parent -> CONTAINMENT_INCONSISTENCY
      expect(
        createTask(
          graph,
          { id: "T_BAD_CHILD", title: "Subtask", parent_id: "T_DONE", status: "todo" },
          ctx,
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "CONTAINMENT_INCONSISTENCY" }),
        }),
      );

      // Resolved child under done parent -> allowed
      const resolvedChild = createTask(
        graph,
        { id: "T_OK_CHILD", title: "Done Subtask", parent_id: "T_DONE", status: "done" },
        ctx,
      );
      expect(resolvedChild.ok).toBe(true);

      // Unresolved child under canceled parent -> allowed (only done triggers containment check)
      const underCanceled = createTask(
        graph,
        { id: "T_UNDER_CANCEL", title: "Subtask", parent_id: "T_CANCELED", status: "todo" },
        ctx,
      );
      expect(underCanceled.ok).toBe(true);
    });

    it("rejects invalid Task enums, dates, and parent errors on createTask", () => {
      const graph = buildTestGraph({ gates: [makeGate("G1")] });

      expect(
        createTask(
          graph,
          { id: "T1", title: "Task", execution_type: "invalid" as unknown as ExecutionType },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        createTask(
          graph,
          { id: "T1", title: "Task", status: "planned" as unknown as TaskStatus },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        createTask(
          graph,
          { id: "T1", title: "Task", ball_in_court: "none" as unknown as TaskBallInCourt },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        createTask(
          graph,
          { id: "T1", title: "Task", follow_up_date: "2026-13-01" },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_DATE" }),
        }),
      );

      expect(
        createTask(
          graph,
          { id: "T1", title: "Task", scheduled_date: "2026-02-29" },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_DATE" }),
        }),
      );

      expect(
        createTask(
          graph,
          { id: "T1", title: "Task", scheduled_date: 20260514 as unknown as string },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_DATE" }),
        }),
      );

      expect(
        createTask(graph, { id: "T1", title: "Task", parent_id: "T1" }, { now: DEFAULT_NOW }),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "SELF_REFERENCE" }),
        }),
      );

      expect(
        createTask(graph, { id: "T1", title: "Task", parent_id: "G1" }, { now: DEFAULT_NOW }),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT" }),
        }),
      );

      expect(
        createTask(
          graph,
          { id: "T1", title: "Task", parent_id: "T_MISSING" },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "T_MISSING" }),
        }),
      );
    });

    it("updates Task metadata while preserving status, parent_id, and ball_in_court", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_PARENT"),
          makeTask("T1", {
            parent_id: "T_PARENT",
            status: "in_progress",
            ball_in_court: "external",
            execution_type: "vendor",
            priority: "P2",
            follow_up_date: "2026-04-20",
            scheduled_date: "2026-04-25",
          }),
        ],
      });

      const unsafePatch = {
        title: "  Confirm Delivery  ",
        description: "Confirm curb drop-off",
        execution_type: null,
        priority: "P1" as const,
        follow_up_date: null,
        scheduled_date: "2026-05-01",
        status: "done",
        parent_id: null,
        ball_in_court: "me",
      } as unknown as Parameters<typeof updateTask>[2];

      const result = updateTask(graph, "T1", unsafePatch, { now: LATER_NOW });
      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }

      expect(result.value.entity).toEqual({
        id: "T1",
        title: "Confirm Delivery",
        description: "Confirm curb drop-off",
        parent_id: "T_PARENT",
        execution_type: null,
        status: "in_progress",
        priority: "P1",
        ball_in_court: "external",
        follow_up_date: null,
        scheduled_date: "2026-05-01",
        recurrence: null,
        created_at: DEFAULT_NOW,
        updated_at: LATER_NOW,
      });
      // Updating scheduled_date must not emit noisy timeline entries
      expect(result.value.graph.timeline).toEqual(graph.timeline);

      // Clearing scheduled_date to null succeeds without timeline emission
      const cleared = updateTask(
        result.value.graph,
        "T1",
        { scheduled_date: null },
        { now: LATER_NOW },
      );
      expect(cleared.ok).toBe(true);
      if (cleared.ok) {
        expect(cleared.value.entity.scheduled_date).toBeNull();
        expect(cleared.value.graph.timeline).toEqual(graph.timeline);
      }

      expect(updateTask(graph, "T1", { scheduled_date: "2026-02-29" }, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_DATE" }),
        }),
      );

      expect(
        updateTask(
          graph,
          "T1",
          { execution_type: "bad" as unknown as ExecutionType },
          { now: LATER_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(updateTask(graph, "T_MISSING", { title: "X" }, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND" }),
        }),
      );
    });

    it("AC-1: allows scheduled_date on any Task, preserves it across done/canceled/deferred, and never alters G_prec, blocking, priority, or §5.6 queues", () => {
      const baseGraph = buildTestGraph({
        gates: [makeGate("G_LOCKED", { status: "locked", unlock_date: "2026-05-20" })],
        tasks: [
          makeTask("T_ME_FUTURE", {
            execution_type: null,
            ball_in_court: "me",
            priority: "P2",
            scheduled_date: null,
          }),
          makeTask("T_EXT_FUTURE", {
            execution_type: "vendor",
            ball_in_court: "external",
            priority: "P1",
            follow_up_date: "2026-05-12",
            scheduled_date: null,
          }),
          makeTask("T_BLOCKED_PARENT", {
            execution_type: "coordination",
            ball_in_court: "me",
            priority: "P2",
            scheduled_date: null,
          }),
          makeTask("T_CHILD", {
            parent_id: "T_BLOCKED_PARENT",
            execution_type: "diy",
            ball_in_court: "me",
            priority: "P2",
            scheduled_date: null,
          }),
        ],
        edges: {
          depends_on: [{ from_id: "T_BLOCKED_PARENT", to_id: "G_LOCKED" }],
        },
      });

      const derivedBefore = deriveGraphState(baseGraph, DEFAULT_TODAY);
      expect(derivedBefore.ok).toBe(true);
      if (!derivedBefore.ok) return;
      const gprecBefore = buildPrecedenceGraph(baseGraph);

      // Set future scheduled_date on all tasks (TBD execution_type, external, blocked parent, child)
      const r1 = updateTask(
        baseGraph,
        "T_ME_FUTURE",
        { scheduled_date: "2026-05-14" },
        { now: LATER_NOW },
      );
      expect(r1.ok).toBe(true);
      if (!r1.ok) return;

      const r2 = updateTask(
        r1.value.graph,
        "T_EXT_FUTURE",
        { scheduled_date: "2026-05-14" },
        { now: LATER_NOW },
      );
      expect(r2.ok).toBe(true);
      if (!r2.ok) return;

      const r3 = updateTask(
        r2.value.graph,
        "T_BLOCKED_PARENT",
        { scheduled_date: "2026-05-10" },
        { now: LATER_NOW },
      );
      expect(r3.ok).toBe(true);
      if (!r3.ok) return;

      const scheduledGraph = r3.value.graph;
      const derivedAfter = deriveGraphState(scheduledGraph, DEFAULT_TODAY);
      expect(derivedAfter.ok).toBe(true);
      if (!derivedAfter.ok) return;
      const gprecAfter = buildPrecedenceGraph(scheduledGraph);

      // G_prec edges & nodes are 100% unchanged
      expect(gprecAfter).toEqual(gprecBefore);

      // Blocking state, blocking_reasons, effective_priority, and §5.6 queues are 100% unchanged
      expect(derivedAfter.value.tasks.T_ME_FUTURE?.is_blocked).toBe(false);
      expect(derivedAfter.value.tasks.T_ME_FUTURE?.blocking_reasons).toEqual([]);
      expect(derivedAfter.value.tasks).toEqual(derivedBefore.value.tasks);
      expect(derivedAfter.value.queues).toEqual(derivedBefore.value.queues);
      expect(derivedAfter.value.queues.actionable_now).toContain("T_ME_FUTURE");
      expect(derivedAfter.value.queues.waiting_on_third_parties).toContain("T_EXT_FUTURE");
      expect(derivedAfter.value.queues.blocked).toContain("T_BLOCKED_PARENT");

      // Early completion before future scheduled_date is allowed and preserves scheduled_date
      const ctx = createTestContext(LATER_NOW, "tl");
      const doneRes = transitionStatus(scheduledGraph, "T_ME_FUTURE", "done", ctx, DEFAULT_TODAY);
      expect(doneRes.ok).toBe(true);
      if (!doneRes.ok) return;
      expect(doneRes.value.graph.tasks.T_ME_FUTURE?.scheduled_date).toBe("2026-05-14");

      // Deferring preserves scheduled_date
      const deferredRes = transitionStatus(
        doneRes.value.graph,
        "T_EXT_FUTURE",
        "deferred",
        ctx,
        DEFAULT_TODAY,
      );
      expect(deferredRes.ok).toBe(true);
      if (!deferredRes.ok) return;
      expect(deferredRes.value.graph.tasks.T_EXT_FUTURE?.scheduled_date).toBe("2026-05-14");

      // Canceling preserves scheduled_date
      const canceledRes = transitionStatus(
        deferredRes.value.graph,
        "T_BLOCKED_PARENT",
        "canceled",
        ctx,
        DEFAULT_TODAY,
      );
      expect(canceledRes.ok).toBe(true);
      if (!canceledRes.ok) return;
      expect(canceledRes.value.graph.tasks.T_BLOCKED_PARENT?.scheduled_date).toBe("2026-05-10");
    });
  });

  describe("createBundle & updateBundle", () => {
    it("creates and updates a Bundle and validates kind, title, and notes", () => {
      const graph = createEmptyGraph();
      const ctx = createTestContext(DEFAULT_NOW, "b");

      const created = createBundle(
        graph,
        { title: "  Electrical Package  ", kind: "vendor_quote" },
        ctx,
      );
      expect(created.ok).toBe(true);
      if (!created.ok) {
        return;
      }
      expect(created.value.entity).toEqual({
        id: "b_1",
        title: "Electrical Package",
        description: "",
        kind: "vendor_quote",
        notes: "",
        created_at: DEFAULT_NOW,
        updated_at: DEFAULT_NOW,
      });

      const updated = updateBundle(
        created.value.graph,
        "b_1",
        {
          title: "  Weekend Work Window  ",
          description: "Combine outlet and lighting install",
          kind: "work_window",
          notes: "Requires breaker shutoff",
        },
        { now: LATER_NOW },
      );
      expect(updated.ok).toBe(true);
      if (!updated.ok) {
        return;
      }
      expect(updated.value.entity.kind).toBe("work_window");
      expect(updated.value.entity.notes).toBe("Requires breaker shutoff");
      expect(updated.value.entity.updated_at).toBe(LATER_NOW);

      expect(
        createBundle(
          graph,
          { id: "B_BAD", title: "Bad", kind: "unknown" as unknown as BundleKind },
          ctx,
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        updateBundle(
          buildTestGraph({ bundles: [makeBundle("B1")] }),
          "B1",
          { kind: "invalid" as unknown as BundleKind },
          { now: LATER_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(updateBundle(graph, "B_MISSING", { title: "X" }, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND" }),
        }),
      );
    });
  });

  describe("createContact & updateContact", () => {
    it("creates and updates a Contact with trimmed name and defaults", () => {
      const graph = createEmptyGraph();
      const ctx = createTestContext(DEFAULT_NOW, "c");

      const created = createContact(graph, { name: "  Northstar Plumbing  " }, ctx);
      expect(created.ok).toBe(true);
      if (!created.ok) {
        return;
      }
      expect(created.value.entity).toEqual({
        id: "c_1",
        name: "Northstar Plumbing",
        role_or_trade: "",
        phone: "",
        email: "",
        notes: "",
        created_at: DEFAULT_NOW,
        updated_at: DEFAULT_NOW,
      });

      const updated = updateContact(
        created.value.graph,
        "c_1",
        {
          name: "  Northstar Plumbing Co  ",
          role_or_trade: "Plumber",
          phone: "555-0100",
          email: "dispatch@example.test",
          notes: "Available weekdays",
        },
        { now: LATER_NOW },
      );
      expect(updated.ok).toBe(true);
      if (!updated.ok) {
        return;
      }
      expect(updated.value.entity).toEqual({
        id: "c_1",
        name: "Northstar Plumbing Co",
        role_or_trade: "Plumber",
        phone: "555-0100",
        email: "dispatch@example.test",
        notes: "Available weekdays",
        created_at: DEFAULT_NOW,
        updated_at: LATER_NOW,
      });
    });

    it("rejects empty name, non-string fields, and missing Contact on update", () => {
      const graph = buildTestGraph({ contacts: [makeContact("C1")] });

      expect(createContact(graph, { id: "C2", name: "   " }, { now: DEFAULT_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        createContact(
          graph,
          { id: "C2", name: "Vendor A", email: 123 as unknown as string },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(updateContact(graph, "C1", { name: "" }, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(updateContact(graph, "C_NONE", { name: "Vendor B" }, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "C_NONE" }),
        }),
      );
    });
  });

  describe("setParent", () => {
    it("re-parents Space, Task, and Gate, clears parent to null, and is idempotent when unchanged", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1"), makeSpace("S2")],
        tasks: [makeTask("T1"), makeTask("T2")],
        gates: [makeGate("G1"), makeGate("G2")],
      });

      const spaceRes = setParent(graph, "S2", "S1", { now: LATER_NOW });
      expect(spaceRes.ok).toBe(true);
      if (!spaceRes.ok) {
        return;
      }
      expect(spaceRes.value.graph.spaces.S2?.parent_id).toBe("S1");
      expect(spaceRes.value.graph.spaces.S2?.updated_at).toBe(LATER_NOW);
      expect(graph.spaces.S2?.parent_id).toBeNull();

      // Idempotent same parent
      const sameRes = setParent(spaceRes.value.graph, "S2", "S1", { now: LATER_NOW });
      expect(sameRes.ok).toBe(true);
      if (sameRes.ok) {
        expect(sameRes.value.graph).toBe(spaceRes.value.graph);
      }

      // Clear to null
      const cleared = setParent(spaceRes.value.graph, "S2", null, { now: LATER_NOW });
      expect(cleared.ok).toBe(true);
      if (!cleared.ok) {
        return;
      }
      expect(cleared.value.graph.spaces.S2?.parent_id).toBeNull();

      // Idempotent null
      const clearedAgain = setParent(cleared.value.graph, "S2", null, { now: LATER_NOW });
      expect(clearedAgain.ok).toBe(true);
      if (clearedAgain.ok) {
        expect(clearedAgain.value.graph).toBe(cleared.value.graph);
      }

      // Task & Gate re-parent
      const taskRes = setParent(graph, "T2", "T1", { now: LATER_NOW });
      expect(taskRes.ok).toBe(true);
      if (taskRes.ok) {
        expect(taskRes.value.graph.tasks.T2?.parent_id).toBe("T1");
        expect(taskRes.value.graph.tasks.T2?.updated_at).toBe(LATER_NOW);
      }

      const gateRes = setParent(graph, "G2", "G1", { now: LATER_NOW });
      expect(gateRes.ok).toBe(true);
      if (gateRes.ok) {
        expect(gateRes.value.graph.gates.G2?.parent_id).toBe("G1");
        expect(gateRes.value.graph.gates.G2?.updated_at).toBe(LATER_NOW);
      }
    });

    it("rejects invalid timestamp, missing entity, and non-hierarchical entity types", () => {
      const graph = buildTestGraph({
        deliverables: [makeDeliverable("D1")],
        bundles: [makeBundle("B1")],
        contacts: [makeContact("C1")],
        tasks: [makeTask("T1")],
      });

      expect(setParent(graph, "T1", null, { now: "invalid" })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_TIMESTAMP" }),
        }),
      );

      expect(setParent(graph, "MISSING", null, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "MISSING" }),
        }),
      );

      for (const nonHierarchicalId of ["D1", "B1", "C1"]) {
        expect(setParent(graph, nonHierarchicalId, null, { now: LATER_NOW })).toEqual(
          expect.objectContaining({
            ok: false,
            error: expect.objectContaining({
              code: "INVALID_EDGE_ENDPOINT",
              entity_id: nonHierarchicalId,
            }),
          }),
        );
      }
    });

    it("enforces checkCandidateEdge validation order on setParent (missing -> type -> self -> forest -> G_prec -> containment)", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1"), makeSpace("S2", { parent_id: "S1" })],
        tasks: [
          makeTask("T_PARENT"),
          makeTask("T_CHILD", { parent_id: "T_PARENT" }),
          makeTask("T_DONE", { status: "done" }),
          makeTask("T_OPEN", { status: "todo" }),
          makeTask("T_A"),
          makeTask("T_B"),
        ],
        gates: [
          makeGate("G_OPEN", { status: "unlocked" }),
          makeGate("G_LOCKED", { status: "locked" }),
        ],
        edges: {
          // T_B depends on T_A; if we make T_B parent of T_A, containment requires T_A before T_B
          // Wait: in G_prec, task_parent_of adds edge child -> parent (T_A -> T_B) while depends_on(T_A, T_B) adds T_B -> T_A
          depends_on: [{ from_id: "T_A", to_id: "T_B" }],
        },
      });

      // Missing parent
      expect(setParent(graph, "S1", "S_MISSING", { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "S_MISSING" }),
        }),
      );

      // Mismatched type
      expect(setParent(graph, "S1", "T_PARENT", { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT" }),
        }),
      );

      // Self-reference
      expect(setParent(graph, "S1", "S1", { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "SELF_REFERENCE" }),
        }),
      );

      // Forest cycle on Space (S1 -> S2 -> S1)
      const forestRes = setParent(graph, "S1", "S2", { now: LATER_NOW });
      expect(forestRes.ok).toBe(false);
      if (!forestRes.ok) {
        expect(forestRes.error.code).toBe("FOREST_CYCLE");
        expect(forestRes.error.cycle_node_ids).toContain("S1");
        expect(forestRes.error.cycle_node_ids).toContain("S2");
      }

      // Forest cycle on Task (T_PARENT -> T_CHILD -> T_PARENT)
      const taskForestRes = setParent(graph, "T_PARENT", "T_CHILD", { now: LATER_NOW });
      expect(taskForestRes.ok).toBe(false);
      if (!taskForestRes.ok) {
        expect(taskForestRes.error.code).toBe("FOREST_CYCLE");
        expect(taskForestRes.error.cycle_node_ids).toContain("T_PARENT");
      }

      // G_prec cycle: T_A depends_on T_B (T_B -> T_A in G_prec), setting T_A parent = T_B adds T_A -> T_B
      const gprecRes = setParent(graph, "T_A", "T_B", { now: LATER_NOW });
      expect(gprecRes.ok).toBe(false);
      if (!gprecRes.ok) {
        expect(gprecRes.error.code).toBe("G_PREC_CYCLE");
        expect(gprecRes.error.cycle).toBeDefined();
        expect(gprecRes.error.cycle?.steps.length).toBeGreaterThanOrEqual(2);
      }

      // Containment consistency: unresolved task under done parent task
      expect(setParent(graph, "T_OPEN", "T_DONE", { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "CONTAINMENT_INCONSISTENCY" }),
        }),
      );

      // Containment consistency: locked gate under unlocked parent gate
      expect(setParent(graph, "G_LOCKED", "G_OPEN", { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "CONTAINMENT_INCONSISTENCY" }),
        }),
      );
    });
  });

  describe("partial patch preservation, field error paths & full graph invariant check", () => {
    it("preserves omitted fields on empty patches and rejects invalid field types across all entities", () => {
      const graph = buildTestGraph({
        spaces: [makeSpace("S1", { title: "Hallway", description: "Main corridor" })],
        gates: [makeGate("G1", { title: "Inspection", unlock_date: "2026-06-01", priority: "P1" })],
        deliverables: [makeDeliverable("D1", { title: "Flooring", priority: "P1" })],
        tasks: [makeTask("T1", { title: "Order Tile", follow_up_date: "2026-04-20" })],
        bundles: [makeBundle("B1", { title: "Tile Order", kind: "purchase_batch", notes: "Note" })],
        contacts: [
          makeContact("C1", {
            name: "Tile Supply Co",
            role_or_trade: "Supplier",
            phone: "555-0199",
            email: "orders@example.test",
            notes: "Net 15",
          }),
        ],
      });

      // Empty patches preserve existing values while advancing updated_at
      const sNoop = updateSpace(graph, "S1", {}, { now: LATER_NOW });
      expect(sNoop.ok && sNoop.value.entity.title).toBe("Hallway");

      const gNoop = updateGate(graph, "G1", {}, { now: LATER_NOW });
      expect(gNoop.ok && gNoop.value.entity.unlock_date).toBe("2026-06-01");

      const dNoop = updateDeliverable(graph, "D1", {}, { now: LATER_NOW });
      expect(dNoop.ok && dNoop.value.entity.priority).toBe("P1");

      const tNoop = updateTask(graph, "T1", {}, { now: LATER_NOW });
      expect(tNoop.ok && tNoop.value.entity.follow_up_date).toBe("2026-04-20");

      const bNoop = updateBundle(graph, "B1", {}, { now: LATER_NOW });
      expect(bNoop.ok && bNoop.value.entity.notes).toBe("Note");

      const cNoop = updateContact(graph, "C1", {}, { now: LATER_NOW });
      expect(cNoop.ok && cNoop.value.entity.email).toBe("orders@example.test");

      // Invalid create/update field paths across remaining entity types
      expect(
        createGate(
          graph,
          { id: "G_NUM_DATE", title: "Gate", unlock_date: 20260501 as unknown as string },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_DATE" }),
        }),
      );
      expect(createGate(graph, { id: "G_BAD_T", title: "  " }, { now: DEFAULT_NOW }).ok).toBe(
        false,
      );
      expect(
        createGate(
          graph,
          { id: "G_BAD_D", title: "Gate", description: null as unknown as string },
          { now: DEFAULT_NOW },
        ).ok,
      ).toBe(false);
      expect(createGate(graph, { id: "G_TS", title: "Gate" }, { now: "bad" }).ok).toBe(false);
      expect(updateGate(graph, "G1", { title: "" }, { now: LATER_NOW }).ok).toBe(false);
      expect(
        updateGate(graph, "G1", { description: 1 as unknown as string }, { now: LATER_NOW }).ok,
      ).toBe(false);
      expect(updateGate(graph, "G1", { follow_up_date: "bad" }, { now: LATER_NOW }).ok).toBe(false);
      expect(
        updateGate(graph, "G1", { priority: "P9" as unknown as Priority }, { now: LATER_NOW }).ok,
      ).toBe(false);

      expect(createDeliverable(graph, { id: "D_TS", title: "D" }, { now: "bad" }).ok).toBe(false);
      expect(createDeliverable(graph, { id: "D_T", title: "" }, { now: DEFAULT_NOW }).ok).toBe(
        false,
      );
      expect(
        createDeliverable(
          graph,
          { id: "D_D", title: "D", description: 5 as unknown as string },
          { now: DEFAULT_NOW },
        ).ok,
      ).toBe(false);
      expect(updateDeliverable(graph, "D1", { title: " " }, { now: LATER_NOW }).ok).toBe(false);
      expect(
        updateDeliverable(
          graph,
          "D1",
          { description: false as unknown as string },
          { now: LATER_NOW },
        ).ok,
      ).toBe(false);

      expect(createTask(graph, { id: "T_TS", title: "T" }, { now: "bad" }).ok).toBe(false);
      expect(createTask(graph, { id: "T_T", title: " " }, { now: DEFAULT_NOW }).ok).toBe(false);
      expect(
        createTask(
          graph,
          { id: "T_D", title: "T", description: 5 as unknown as string },
          { now: DEFAULT_NOW },
        ).ok,
      ).toBe(false);
      expect(
        createTask(
          graph,
          { id: "T_P", title: "T", priority: "P8" as unknown as Priority },
          { now: DEFAULT_NOW },
        ).ok,
      ).toBe(false);
      expect(updateTask(graph, "T1", { title: "" }, { now: LATER_NOW }).ok).toBe(false);
      expect(
        updateTask(graph, "T1", { description: 1 as unknown as string }, { now: LATER_NOW }).ok,
      ).toBe(false);
      expect(
        updateTask(graph, "T1", { priority: "P9" as unknown as Priority }, { now: LATER_NOW }).ok,
      ).toBe(false);
      expect(updateTask(graph, "T1", { follow_up_date: "not-a-date" }, { now: LATER_NOW }).ok).toBe(
        false,
      );

      expect(
        createBundle(graph, { id: "B_TS", title: "B", kind: "work_window" }, { now: "bad" }).ok,
      ).toBe(false);
      expect(
        createBundle(graph, { id: "B_T", title: "", kind: "work_window" }, { now: DEFAULT_NOW }).ok,
      ).toBe(false);
      expect(
        createBundle(
          graph,
          {
            id: "B_D",
            title: "B",
            kind: "work_window",
            description: 1 as unknown as string,
          },
          { now: DEFAULT_NOW },
        ).ok,
      ).toBe(false);
      expect(
        createBundle(
          graph,
          { id: "B_N", title: "B", kind: "work_window", notes: 1 as unknown as string },
          { now: DEFAULT_NOW },
        ).ok,
      ).toBe(false);
      expect(updateBundle(graph, "B1", { title: "" }, { now: LATER_NOW }).ok).toBe(false);
      expect(
        updateBundle(graph, "B1", { description: 1 as unknown as string }, { now: LATER_NOW }).ok,
      ).toBe(false);
      expect(
        updateBundle(graph, "B1", { notes: 1 as unknown as string }, { now: LATER_NOW }).ok,
      ).toBe(false);

      expect(createContact(graph, { id: "C_TS", name: "C" }, { now: "bad" }).ok).toBe(false);
      expect(
        createContact(
          graph,
          { id: "C_R", name: "C", role_or_trade: 1 as unknown as string },
          { now: DEFAULT_NOW },
        ).ok,
      ).toBe(false);
      expect(
        createContact(
          graph,
          { id: "C_P", name: "C", phone: 1 as unknown as string },
          { now: DEFAULT_NOW },
        ).ok,
      ).toBe(false);
      expect(
        createContact(
          graph,
          { id: "C_N", name: "C", notes: 1 as unknown as string },
          { now: DEFAULT_NOW },
        ).ok,
      ).toBe(false);
      expect(
        updateContact(graph, "C1", { role_or_trade: 1 as unknown as string }, { now: LATER_NOW })
          .ok,
      ).toBe(false);
      expect(
        updateContact(graph, "C1", { phone: 1 as unknown as string }, { now: LATER_NOW }).ok,
      ).toBe(false);
      expect(
        updateContact(graph, "C1", { email: 1 as unknown as string }, { now: LATER_NOW }).ok,
      ).toBe(false);
      expect(
        updateContact(graph, "C1", { notes: 1 as unknown as string }, { now: LATER_NOW }).ok,
      ).toBe(false);
      expect(
        updateSpace(graph, "S1", { description: 1 as unknown as string }, { now: LATER_NOW }).ok,
      ).toBe(false);
    });

    it("produces a fully valid CasaOpsGraph when chaining CRUD, setParent, and typed edge mutations", () => {
      const ctx = createTestContext(DEFAULT_NOW, "e");
      let graph = createEmptyGraph();

      const r1 = createSpace(graph, { id: "S_HOME", title: "Home" }, ctx);
      expect(r1.ok).toBe(true);
      if (!r1.ok) return;
      graph = r1.value.graph;

      const r2 = createSpace(graph, { id: "S_BATH", title: "Bath 1" }, ctx);
      expect(r2.ok).toBe(true);
      if (!r2.ok) return;
      graph = r2.value.graph;

      const r3 = setParent(graph, "S_BATH", "S_HOME", ctx);
      expect(r3.ok).toBe(true);
      if (!r3.ok) return;
      graph = r3.value.graph;

      const r4 = createGate(graph, { id: "G_PERMIT", title: "Permit" }, ctx);
      expect(r4.ok).toBe(true);
      if (!r4.ok) return;
      graph = r4.value.graph;

      const r5 = createDeliverable(graph, { id: "D_TILE", title: "Wall Tile" }, ctx);
      expect(r5.ok).toBe(true);
      if (!r5.ok) return;
      graph = r5.value.graph;

      const r6 = createTask(
        graph,
        { id: "T_APPLY", title: "Submit Permit", execution_type: "outreach" },
        ctx,
      );
      expect(r6.ok).toBe(true);
      if (!r6.ok) return;
      graph = r6.value.graph;

      const r7 = createTask(
        graph,
        { id: "T_INSTALL", title: "Install Tile", execution_type: "vendor" },
        ctx,
      );
      expect(r7.ok).toBe(true);
      if (!r7.ok) return;
      graph = r7.value.graph;

      const r8 = createBundle(
        graph,
        { id: "B_BATH", title: "Bath Quote", kind: "vendor_quote" },
        ctx,
      );
      expect(r8.ok).toBe(true);
      if (!r8.ok) return;
      graph = r8.value.graph;

      const r9 = createContact(graph, { id: "C_TILER", name: "Tile Studio A" }, ctx);
      expect(r9.ok).toBe(true);
      if (!r9.ok) return;
      graph = r9.value.graph;

      const e1 = addDependency(graph, "D_TILE", "G_PERMIT");
      expect(e1.ok).toBe(true);
      if (!e1.ok) return;
      const e2 = addAdvances(e1.value.graph, "T_APPLY", "G_PERMIT");
      expect(e2.ok).toBe(true);
      if (!e2.ok) return;
      const e3 = addFulfills(e2.value.graph, "T_INSTALL", "D_TILE");
      expect(e3.ok).toBe(true);
      if (!e3.ok) return;
      const e4 = addInSpace(e3.value.graph, "D_TILE", "S_BATH");
      expect(e4.ok).toBe(true);
      if (!e4.ok) return;
      const e5 = addInBundle(e4.value.graph, "D_TILE", "B_BATH");
      expect(e5.ok).toBe(true);
      if (!e5.ok) return;
      const e6 = addHasContact(e5.value.graph, "B_BATH", "C_TILER", "candidate");
      expect(e6.ok).toBe(true);
      if (!e6.ok) return;

      const validation = validateGraph(e6.value.graph);
      expect(validation.ok).toBe(true);
    });

    it("does not invoke ctx.nextId when create* rejects invalid fields or parent constraints", () => {
      const graph = buildTestGraph({
        gates: [makeGate("G_OPEN", { status: "unlocked" })],
        tasks: [makeTask("T_DONE", { status: "done" })],
      });
      let calls = 0;
      const ctx = {
        now: DEFAULT_NOW,
        nextId: () => {
          calls += 1;
          return `gen_${calls}`;
        },
      };

      expect(createSpace(graph, { title: "   " }, ctx).ok).toBe(false);
      expect(createGate(graph, { title: "Locked Child", parent_id: "G_OPEN" }, ctx).ok).toBe(false);
      expect(
        createDeliverable(graph, { title: "Item", priority: "BAD" as unknown as Priority }, ctx).ok,
      ).toBe(false);
      expect(createTask(graph, { title: "Open Subtask", parent_id: "T_DONE" }, ctx).ok).toBe(false);
      expect(
        createBundle(graph, { title: "Bundle", kind: "bad" as unknown as BundleKind }, ctx).ok,
      ).toBe(false);
      expect(createContact(graph, { name: "   " }, ctx).ok).toBe(false);
      expect(calls).toBe(0);

      // And verify valid create still consumes nextId starting at 1
      const okSpace = createSpace(graph, { title: "Garage" }, ctx);
      expect(okSpace.ok).toBe(true);
      if (okSpace.ok) {
        expect(okSpace.value.entity.id).toBe("gen_1");
      }
      expect(calls).toBe(1);

      // Valid inputs without explicit ID or ctx.nextId fail with MISSING_ID_GENERATOR
      const noGen = { now: DEFAULT_NOW };
      for (const res of [
        createGate(graph, { title: "Gate" }, noGen),
        createDeliverable(graph, { title: "Deliverable" }, noGen),
        createTask(graph, { title: "Task" }, noGen),
        createBundle(graph, { title: "Bundle", kind: "work_window" }, noGen),
        createContact(graph, { name: "Contact" }, noGen),
      ]) {
        expect(res).toEqual(
          expect.objectContaining({
            ok: false,
            error: expect.objectContaining({ code: "MISSING_ID_GENERATOR" }),
          }),
        );
      }
    });
  });

  describe("AC-2: createFixture and updateFixture", () => {
    it("creates and updates a Fixture, enforces required Space FK, omits undefined notes, and validates cleanly", () => {
      const base = buildTestGraph({
        spaces: [makeSpace("S_KITCHEN"), makeSpace("S_LAUNDRY")],
        deliverables: [makeDeliverable("D_FRIDGE")],
      });

      const created = createFixture(
        base,
        { title: "  Refrigerator  ", kind: "appliance", space_id: "S_KITCHEN" },
        createTestContext(DEFAULT_NOW, "fx"),
      );
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      expect(created.value.entity).toEqual({
        id: "fx_1",
        title: "Refrigerator",
        kind: "appliance",
        space_id: "S_KITCHEN",
        created_at: DEFAULT_NOW,
        updated_at: DEFAULT_NOW,
      });
      expect(Object.hasOwn(created.value.entity, "notes")).toBe(false);
      expect(validateGraph(created.value.graph).ok).toBe(true);

      const updated = updateFixture(
        created.value.graph,
        "fx_1",
        {
          title: "Counter-Depth Fridge",
          kind: "other",
          space_id: "S_LAUNDRY",
          notes: "60cm recessed",
        },
        { now: LATER_NOW },
      );
      expect(updated.ok).toBe(true);
      if (!updated.ok) return;

      expect(updated.value.entity).toEqual({
        id: "fx_1",
        title: "Counter-Depth Fridge",
        kind: "other",
        space_id: "S_LAUNDRY",
        notes: "60cm recessed",
        created_at: DEFAULT_NOW,
        updated_at: LATER_NOW,
      });
      expect(validateGraph(updated.value.graph).ok).toBe(true);

      // setParent rejects Fixture
      const parentRes = setParent(updated.value.graph, "fx_1", "S_KITCHEN", { now: LATER_NOW });
      expect(parentRes.ok).toBe(false);
      if (!parentRes.ok) {
        expect(parentRes.error.code).toBe("INVALID_EDGE_ENDPOINT");
      }
    });

    it("rejects invalid Fixture inputs (missing/non-space space_id, empty title, invalid kind, non-string notes, duplicate ID)", () => {
      const base = buildTestGraph({
        spaces: [makeSpace("S1")],
        deliverables: [makeDeliverable("D1")],
        fixtures: [makeFixture("FX1", "S1")],
      });

      expect(
        createFixture(
          base,
          { id: "FX2", title: "  ", kind: "appliance", space_id: "S1" },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        createFixture(
          base,
          {
            id: "FX2",
            title: "Sink",
            kind: "bad_kind" as unknown as FixtureKind,
            space_id: "S1",
          },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        createFixture(
          base,
          { id: "FX2", title: "Sink", kind: "plumbing_fixture", space_id: "S_MISSING" },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "S_MISSING" }),
        }),
      );

      expect(
        createFixture(
          base,
          { id: "FX2", title: "Sink", kind: "plumbing_fixture", space_id: "D1" },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT", entity_id: "D1" }),
        }),
      );

      expect(
        createFixture(
          base,
          {
            id: "FX2",
            title: "Sink",
            kind: "plumbing_fixture",
            space_id: "S1",
            notes: 123 as unknown as string,
          },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      expect(
        createFixture(
          base,
          { id: "FX1", title: "Dup", kind: "appliance", space_id: "S1" },
          { now: DEFAULT_NOW },
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "DUPLICATE_ENTITY_ID", entity_id: "FX1" }),
        }),
      );

      expect(updateFixture(base, "FX_MISSING", { title: "Renamed" }, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "ENTITY_NOT_FOUND", entity_id: "FX_MISSING" }),
        }),
      );

      expect(updateFixture(base, "FX1", { space_id: "D1" }, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_EDGE_ENDPOINT", entity_id: "D1" }),
        }),
      );

      expect(
        updateFixture(base, "FX1", { notes: 99 as unknown as string }, { now: LATER_NOW }),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );
    });

    it("Fixtures never block Deliverables and survive Deliverable completion and cancellation", () => {
      const base = buildTestGraph({
        spaces: [makeSpace("S_KITCHEN")],
        deliverables: [
          makeDeliverable("D_INSTALL", { title: "Install Dishwasher" }),
          makeDeliverable("D_REPAIR", { title: "Adjust Door Seal" }),
        ],
        fixtures: [makeFixture("FX_DW", "S_KITCHEN", { title: "Dishwasher" })],
      });

      const linked1 = addTargets(base, "D_INSTALL", "FX_DW");
      expect(linked1.ok).toBe(true);
      if (!linked1.ok) return;
      const linked2 = addTargets(linked1.value.graph, "D_REPAIR", "FX_DW");
      expect(linked2.ok).toBe(true);
      if (!linked2.ok) return;

      const derived = deriveGraphState(linked2.value.graph, DEFAULT_TODAY);
      expect(derived.ok).toBe(true);
      if (!derived.ok) return;
      expect(derived.value.deliverables.D_INSTALL?.is_blocked).toBe(false);

      const doneRes = transitionStatus(
        linked2.value.graph,
        "D_INSTALL",
        "done",
        createTestContext(LATER_NOW, "tl"),
        DEFAULT_TODAY,
      );
      expect(doneRes.ok).toBe(true);
      if (!doneRes.ok) return;
      expect(doneRes.value.graph.fixtures.FX_DW).toBeDefined();

      const cancelRes = transitionStatus(
        doneRes.value.graph,
        "D_REPAIR",
        "canceled",
        createTestContext(LATER_NOW, "tl2"),
        DEFAULT_TODAY,
      );
      expect(cancelRes.ok).toBe(true);
      if (!cancelRes.ok) return;
      expect(cancelRes.value.graph.fixtures.FX_DW).toBeDefined();
      expect(cancelRes.value.graph.edges.targets).toHaveLength(2);
    });
  });

  describe("AC-2 & AC-3: recurring task guards in createTask, updateTask, and setParent", () => {
    const monthlyRule = {
      mode: "after_completion" as const,
      interval: 1,
      unit: "month" as const,
    };

    it("normalizes weekly weekdays on createTask/updateTask, allows nullable scheduled_date, and enforces recurring sink invariants", () => {
      const base = buildTestGraph({
        spaces: [makeSpace("S1")],
        fixtures: [makeFixture("FX1", "S1")],
        deliverables: [makeDeliverable("D1")],
        gates: [makeGate("G1")],
        tasks: [
          makeTask("T_PARENT"),
          makeTask("T_CHILD", { parent_id: "T_PARENT" }),
          makeTask("T_DONE", { status: "done" }),
          makeTask("T_FULFILLS"),
          makeTask("T_ADVANCES"),
          makeTask("T_DEP_TARGET"),
          makeTask("T_DEP_FROM"),
          makeTask("T_REC", { recurrence: monthlyRule }),
        ],
        edges: {
          fulfills: [{ task_id: "T_FULFILLS", deliverable_id: "D1" }],
          advances: [{ task_id: "T_ADVANCES", gate_id: "G1" }],
          depends_on: [{ from_id: "T_DEP_FROM", to_id: "T_DEP_TARGET" }],
          targets: [{ entity_id: "T_REC", fixture_id: "FX1" }],
        },
      });

      const created = createTask(
        base,
        {
          id: "T_WEEKLY",
          title: "Water Indoor Plants",
          scheduled_date: null,
          recurrence: {
            mode: "fixed_calendar",
            interval: 1,
            unit: "week",
            weekdays: ["fri", "mon", "wed"],
            anchor_date: "2026-04-13",
          },
        },
        { now: LATER_NOW },
      );
      expect(created.ok).toBe(true);
      if (created.ok) {
        expect(created.value.entity.scheduled_date).toBeNull();
        expect(created.value.entity.recurrence).toEqual({
          mode: "fixed_calendar",
          interval: 1,
          unit: "week",
          weekdays: ["mon", "wed", "fri"],
          anchor_date: "2026-04-13",
        });
      }

      // Reject status "done" on recurring createTask
      expect(
        createTask(
          base,
          { title: "Bad Done Routine", status: "done", recurrence: monthlyRule },
          createTestContext(LATER_NOW),
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_STATUS_TRANSITION" }),
        }),
      );

      // Reject parent_id on recurring createTask and reject creating child under recurring parent
      expect(
        createTask(
          base,
          { title: "Sub Routine", parent_id: "T_PARENT", recurrence: monthlyRule },
          createTestContext(LATER_NOW),
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "RECURRING_TASK_GRAPH_CONFLICT" }),
        }),
      );
      expect(
        createTask(
          base,
          { title: "Child Of Routine", parent_id: "T_REC" },
          createTestContext(LATER_NOW),
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "RECURRING_TASK_GRAPH_CONFLICT" }),
        }),
      );

      // Reject invalid recurrence rule on createTask and updateTask
      expect(
        createTask(
          base,
          {
            title: "Bad Interval",
            recurrence: { mode: "after_completion", interval: 0, unit: "day" },
          },
          createTestContext(LATER_NOW),
        ),
      ).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "INVALID_FIELD" }),
        }),
      );

      // updateTask rejects enabling recurrence on done, parent, child, fulfills, advances, or incoming depends_on tasks
      expect(updateTask(base, "T_DONE", { recurrence: monthlyRule }, { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({
            code: "INVALID_STATUS_TRANSITION",
            entity_id: "T_DONE",
          }),
        }),
      );
      for (const badId of ["T_PARENT", "T_CHILD", "T_FULFILLS", "T_ADVANCES", "T_DEP_TARGET"]) {
        expect(updateTask(base, badId, { recurrence: monthlyRule }, { now: LATER_NOW })).toEqual(
          expect.objectContaining({
            ok: false,
            error: expect.objectContaining({
              code: "RECURRING_TASK_GRAPH_CONFLICT",
              entity_id: badId,
            }),
          }),
        );
      }

      // updateTask allows enabling recurrence on task with outgoing DEPENDS_ON and normalizes weekdays
      const enabled = updateTask(
        base,
        "T_DEP_FROM",
        {
          recurrence: {
            mode: "fixed_calendar",
            interval: 1,
            unit: "week",
            weekdays: ["sun", "tue"],
            anchor_date: "2026-04-13",
          },
        },
        { now: LATER_NOW },
      );
      expect(enabled.ok).toBe(true);
      if (enabled.ok) {
        expect(enabled.value.entity.recurrence).toEqual({
          mode: "fixed_calendar",
          interval: 1,
          unit: "week",
          weekdays: ["tue", "sun"],
          anchor_date: "2026-04-13",
        });
      }

      // Turning off recurrence preserves existing TARGETS edges (AC-3)
      const disabled = updateTask(base, "T_REC", { recurrence: null }, { now: LATER_NOW });
      expect(disabled.ok).toBe(true);
      if (disabled.ok) {
        expect(disabled.value.entity.recurrence).toBeNull();
        expect(disabled.value.graph.edges.targets).toEqual([
          { entity_id: "T_REC", fixture_id: "FX1" },
        ]);
      }

      // setParent rejects recurring task as child OR as parent
      expect(setParent(base, "T_REC", "T_PARENT", { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "RECURRING_TASK_GRAPH_CONFLICT" }),
        }),
      );
      expect(setParent(base, "T_DEP_FROM", "T_REC", { now: LATER_NOW })).toEqual(
        expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: "RECURRING_TASK_GRAPH_CONFLICT" }),
        }),
      );
    });
  });
});

import { describe, expect, it } from "vitest";
import {
  buildTestGraph,
  createTestContext,
  DEFAULT_NOW,
  DEFAULT_TODAY,
  makeBundle,
  makeContact,
  makeDeliverable,
  makeGate,
  makeSpace,
  makeTask,
} from "../../test/domainFixtures";
import { deriveGraphState } from "../derive";
import { getOwnRecordValue } from "../graph";
import type {
  CasaOpsGraph,
  ExecutionType,
  ExpandDiscoveryInput,
  Priority,
  TaskBallInCourt,
} from "../types";
import { validateGraph } from "../validate";
import { expandDiscoveryTask } from "./discovery";

function createDiscoveryGraph(): CasaOpsGraph {
  return buildTestGraph({
    spaces: [makeSpace("S1", { title: "Bath 1" })],
    bundles: [makeBundle("B1", { title: "Plumbing Package" })],
    contacts: [makeContact("C1", { name: "Plumber A" })],
    gates: [makeGate("G1", { title: "Permit Approval", status: "locked" })],
    deliverables: [
      makeDeliverable("D_EXISTING", {
        title: "Existing Dependent Deliverable",
        priority: "P0",
        status: "planned",
      }),
      makeDeliverable("D_UNRELATED", {
        title: "Unrelated Deliverable",
        priority: "P2",
        status: "planned",
      }),
      makeDeliverable("D_FULFILLED", {
        title: "Fulfilled By Discovery",
        priority: "P1",
        status: "planned",
      }),
      makeDeliverable("D_DONE", {
        title: "Completed Deliverable",
        priority: "P2",
        status: "done",
      }),
    ],
    tasks: [
      makeTask("T_DISC", {
        title: "Research Pipe Rerouting Options",
        execution_type: "discovery",
        status: "todo",
        priority: "P2",
        ball_in_court: "me",
      }),
      makeTask("T_DIY", {
        title: "Regular DIY Task",
        execution_type: "diy",
        status: "todo",
        priority: "P2",
      }),
      makeTask("T_DISC_CANCELED", {
        title: "Canceled Discovery",
        execution_type: "discovery",
        status: "canceled",
        priority: "P2",
      }),
      makeTask("T_DISC_DONE", {
        title: "Already Done Discovery",
        execution_type: "discovery",
        status: "done",
        priority: "P2",
      }),
    ],
    edges: {
      depends_on: [{ from_id: "D_EXISTING", to_id: "T_DISC" }],
      fulfills: [{ task_id: "T_DISC", deliverable_id: "D_FULFILLED" }],
    },
  });
}

describe("expandDiscoveryTask (AC-16)", () => {
  describe("temporal & discovery task preconditions", () => {
    it("rejects invalid today date and invalid ctx.now timestamp", () => {
      const graph = createDiscoveryGraph();
      const input: ExpandDiscoveryInput = {
        discovery_task_id: "T_DISC",
        items: [{ kind: "task", temp_key: "t1", title: "Next Step" }],
      };

      const badDate = expandDiscoveryTask(graph, input, createTestContext(), "2026-02-29");
      expect(badDate.ok).toBe(false);
      if (!badDate.ok) {
        expect(badDate.error.code).toBe("INVALID_DATE");
      }

      const badTs = expandDiscoveryTask(
        graph,
        input,
        createTestContext("not-a-timestamp"),
        DEFAULT_TODAY,
      );
      expect(badTs.ok).toBe(false);
      if (!badTs.ok) {
        expect(badTs.error.code).toBe("INVALID_TIMESTAMP");
      }
    });

    it("rejects missing discovery_task_id with ENTITY_NOT_FOUND", () => {
      const graph = createDiscoveryGraph();
      const res = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "MISSING",
          items: [{ kind: "task", temp_key: "t1", title: "Follow up" }],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("ENTITY_NOT_FOUND");
        expect(res.error.entity_id).toBe("MISSING");
      }
    });

    it("rejects non-task entities and non-discovery tasks with not_discovery_task", () => {
      const graph = createDiscoveryGraph();

      for (const id of ["S1", "G1", "D_EXISTING", "T_DIY"]) {
        const res = expandDiscoveryTask(
          graph,
          {
            discovery_task_id: id,
            items: [{ kind: "task", temp_key: "t1", title: "Follow up" }],
          },
          createTestContext(),
          DEFAULT_TODAY,
        );
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("INVALID_DISCOVERY_EXPANSION");
          expect(res.error.expansion_reason).toBe("not_discovery_task");
        }
      }
    });

    it("rejects canceled discovery task with discovery_task_canceled", () => {
      const graph = createDiscoveryGraph();
      const res = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC_CANCELED",
          items: [{ kind: "task", temp_key: "t1", title: "Follow up" }],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_DISCOVERY_EXPANSION");
        expect(res.error.expansion_reason).toBe("discovery_task_canceled");
      }
    });

    it("rejects empty items with empty_items", () => {
      const graph = createDiscoveryGraph();
      const res = expandDiscoveryTask(
        graph,
        { discovery_task_id: "T_DISC", items: [] },
        createTestContext(),
        DEFAULT_TODAY,
      );

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_DISCOVERY_EXPANSION");
        expect(res.error.expansion_reason).toBe("empty_items");
      }
    });
  });

  describe("temp_key, draft field, and cross-reference validation", () => {
    it("rejects blank and duplicate temp_keys (after trimming)", () => {
      const graph = createDiscoveryGraph();

      const blank = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [{ kind: "task", temp_key: "   ", title: "Step 1" }],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(blank.ok).toBe(false);
      if (!blank.ok) {
        expect(blank.error.code).toBe("INVALID_DISCOVERY_EXPANSION");
        expect(blank.error.expansion_reason).toBe("invalid_temp_key");
      }

      const nonStringKey = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [{ kind: "task", temp_key: 42 as unknown as string, title: "Step 1" }],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(nonStringKey.ok).toBe(false);
      if (!nonStringKey.ok) {
        expect(nonStringKey.error.code).toBe("INVALID_DISCOVERY_EXPANSION");
        expect(nonStringKey.error.expansion_reason).toBe("invalid_temp_key");
      }

      const dup = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            { kind: "task", temp_key: "step1", title: "Step 1" },
            { kind: "deliverable", temp_key: " step1 ", title: "Step 1 Duplicate" },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(dup.ok).toBe(false);
      if (!dup.ok) {
        expect(dup.error.code).toBe("INVALID_DISCOVERY_EXPANSION");
        expect(dup.error.expansion_reason).toBe("duplicate_temp_key");
      }
    });

    it("rejects unknown temp_key references, self-referencing depends_on_temp_keys, and task targets in fulfills_temp_keys", () => {
      const graph = createDiscoveryGraph();

      const selfRef = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "task",
              temp_key: "t1",
              title: "Self Ref",
              depends_on_temp_keys: ["t1"],
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(selfRef.ok).toBe(false);
      if (!selfRef.ok) {
        expect(selfRef.error.code).toBe("SELF_REFERENCE");
      }

      const unknownDep = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "deliverable",
              temp_key: "d1",
              title: "Unknown Dep",
              depends_on_temp_keys: ["nope"],
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(unknownDep.ok).toBe(false);
      if (!unknownDep.ok) {
        expect(unknownDep.error.code).toBe("INVALID_DISCOVERY_EXPANSION");
        expect(unknownDep.error.expansion_reason).toBe("unknown_temp_key");
      }

      const unknownFulfills = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "task",
              temp_key: "t1",
              title: "Unknown Fulfills",
              fulfills_temp_keys: ["missing_d"],
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(unknownFulfills.ok).toBe(false);
      if (!unknownFulfills.ok) {
        expect(unknownFulfills.error.code).toBe("INVALID_DISCOVERY_EXPANSION");
        expect(unknownFulfills.error.expansion_reason).toBe("unknown_temp_key");
      }

      const taskFulfillsTarget = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            { kind: "task", temp_key: "t1", title: "Task 1" },
            {
              kind: "task",
              temp_key: "t2",
              title: "Task 2",
              fulfills_temp_keys: ["t1"],
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(taskFulfillsTarget.ok).toBe(false);
      if (!taskFulfillsTarget.ok) {
        expect(taskFulfillsTarget.error.code).toBe("INVALID_DISCOVERY_EXPANSION");
        expect(taskFulfillsTarget.error.expansion_reason).toBe("invalid_fulfills_temp_key_target");
      }
    });

    it("rejects empty title and invalid optional draft fields", () => {
      const graph = createDiscoveryGraph();

      const emptyTitle = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [{ kind: "task", temp_key: "t1", title: "   " }],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(emptyTitle.ok).toBe(false);
      if (!emptyTitle.ok) {
        expect(emptyTitle.error.code).toBe("INVALID_FIELD");
      }

      const badFollowUp = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [{ kind: "task", temp_key: "t1", title: "Call", follow_up_date: "2026-04-31" }],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(badFollowUp.ok).toBe(false);
      if (!badFollowUp.ok) {
        expect(badFollowUp.error.code).toBe("INVALID_DATE");
      }

      const badPriority = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "task",
              temp_key: "t1",
              title: "Bad Priority",
              priority: "P9" as unknown as Priority,
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(badPriority.ok).toBe(false);
      if (!badPriority.ok) {
        expect(badPriority.error.code).toBe("INVALID_FIELD");
      }

      const badExec = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "task",
              temp_key: "t1",
              title: "Bad Exec",
              execution_type: "magic" as unknown as ExecutionType,
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(badExec.ok).toBe(false);
      if (!badExec.ok) {
        expect(badExec.error.code).toBe("INVALID_FIELD");
      }

      const badBall = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "task",
              temp_key: "t1",
              title: "Bad Ball",
              ball_in_court: "none" as unknown as TaskBallInCourt,
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(badBall.ok).toBe(false);
      if (!badBall.ok) {
        expect(badBall.error.code).toBe("INVALID_FIELD");
      }
    });

    it("validates space_ids, bundle_ids, contact_ids, fulfills_target_ids, and depends_on_target_ids", () => {
      const graph = createDiscoveryGraph();

      const cases: Array<{
        readonly items: ExpandDiscoveryInput["items"];
        readonly expectedCode: "ENTITY_NOT_FOUND" | "INVALID_EDGE_ENDPOINT";
      }> = [
        {
          items: [{ kind: "task", temp_key: "t1", title: "A", space_ids: ["NO_SPACE"] }],
          expectedCode: "ENTITY_NOT_FOUND",
        },
        {
          items: [{ kind: "task", temp_key: "t1", title: "A", space_ids: ["B1"] }],
          expectedCode: "INVALID_EDGE_ENDPOINT",
        },
        {
          items: [{ kind: "task", temp_key: "t1", title: "A", bundle_ids: ["NO_BUNDLE"] }],
          expectedCode: "ENTITY_NOT_FOUND",
        },
        {
          items: [{ kind: "task", temp_key: "t1", title: "A", bundle_ids: ["S1"] }],
          expectedCode: "INVALID_EDGE_ENDPOINT",
        },
        {
          items: [{ kind: "task", temp_key: "t1", title: "A", contact_ids: ["NO_CONTACT"] }],
          expectedCode: "ENTITY_NOT_FOUND",
        },
        {
          items: [{ kind: "task", temp_key: "t1", title: "A", contact_ids: ["S1"] }],
          expectedCode: "INVALID_EDGE_ENDPOINT",
        },
        {
          items: [{ kind: "task", temp_key: "t1", title: "A", fulfills_target_ids: ["NO_DELIV"] }],
          expectedCode: "ENTITY_NOT_FOUND",
        },
        {
          items: [{ kind: "task", temp_key: "t1", title: "A", fulfills_target_ids: ["G1"] }],
          expectedCode: "INVALID_EDGE_ENDPOINT",
        },
        {
          items: [
            { kind: "deliverable", temp_key: "d1", title: "A", depends_on_target_ids: ["NO_NODE"] },
          ],
          expectedCode: "ENTITY_NOT_FOUND",
        },
        {
          items: [
            { kind: "deliverable", temp_key: "d1", title: "A", depends_on_target_ids: ["C1"] },
          ],
          expectedCode: "INVALID_EDGE_ENDPOINT",
        },
      ];

      for (const testCase of cases) {
        const res = expandDiscoveryTask(
          graph,
          { discovery_task_id: "T_DISC", items: testCase.items },
          createTestContext(),
          DEFAULT_TODAY,
        );
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe(testCase.expectedCode);
        }
      }
    });

    it("enforces wire_existing_dependent_deliverable_ids eligibility guard with distinct reasons", () => {
      const graph = createDiscoveryGraph();

      const missing = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "deliverable",
              temp_key: "d1",
              title: "New Sub Deliverable",
              wire_existing_dependent_deliverable_ids: ["NO_DELIV"],
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.error.code).toBe("ENTITY_NOT_FOUND");
      }

      const wrongType = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "deliverable",
              temp_key: "d1",
              title: "New Sub Deliverable",
              wire_existing_dependent_deliverable_ids: ["T_DIY"],
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(wrongType.ok).toBe(false);
      if (!wrongType.ok) {
        expect(wrongType.error.code).toBe("INVALID_EDGE_ENDPOINT");
      }

      const fulfillsGuard = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "deliverable",
              temp_key: "d1",
              title: "New Sub Deliverable",
              wire_existing_dependent_deliverable_ids: ["D_FULFILLED"],
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(fulfillsGuard.ok).toBe(false);
      if (!fulfillsGuard.ok) {
        expect(fulfillsGuard.error.code).toBe("INVALID_DISCOVERY_EXPANSION");
        expect(fulfillsGuard.error.expansion_reason).toBe("discovery_fulfills_deliverable");
      }

      const notDependentGuard = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "deliverable",
              temp_key: "d1",
              title: "New Sub Deliverable",
              wire_existing_dependent_deliverable_ids: ["D_UNRELATED"],
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(notDependentGuard.ok).toBe(false);
      if (!notDependentGuard.ok) {
        expect(notDependentGuard.error.code).toBe("INVALID_DISCOVERY_EXPANSION");
        expect(notDependentGuard.error.expansion_reason).toBe(
          "deliverable_not_dependent_on_discovery",
        );
      }
    });

    it("rejects duplicate explicit IDs and missing ctx.nextId atomically", () => {
      const graph = createDiscoveryGraph();

      const dupExisting = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [{ kind: "task", temp_key: "t1", id: "T_DIY", title: "Collision" }],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(dupExisting.ok).toBe(false);
      if (!dupExisting.ok) {
        expect(dupExisting.error.code).toBe("DUPLICATE_ENTITY_ID");
      }

      const dupBatch = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            { kind: "task", temp_key: "t1", id: "NEW_1", title: "First" },
            { kind: "deliverable", temp_key: "d1", id: "NEW_1", title: "Second" },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(dupBatch.ok).toBe(false);
      if (!dupBatch.ok) {
        expect(dupBatch.error.code).toBe("DUPLICATE_ENTITY_ID");
      }

      const invalidId = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [{ kind: "task", temp_key: "t1", id: "   ", title: "Bad ID" }],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(invalidId.ok).toBe(false);
      if (!invalidId.ok) {
        expect(invalidId.error.code).toBe("INVALID_ENTITY_ID");
      }

      const missingGen = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [{ kind: "task", temp_key: "t1", title: "Needs ID" }],
        },
        { now: DEFAULT_NOW },
        DEFAULT_TODAY,
      );
      expect(missingGen.ok).toBe(false);
      if (!missingGen.ok) {
        expect(missingGen.error.code).toBe("MISSING_ID_GENERATOR");
      }

      const missingGenForTimeline = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [{ kind: "task", temp_key: "t1", id: "T_EXPLICIT", title: "Explicit ID" }],
        },
        { now: DEFAULT_NOW },
        DEFAULT_TODAY,
      );
      expect(missingGenForTimeline.ok).toBe(false);
      if (!missingGenForTimeline.ok) {
        expect(missingGenForTimeline.error.code).toBe("MISSING_ID_GENERATOR");
      }
      expect(graph.tasks.T_EXPLICIT).toBeUndefined();

      const badDescription = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "task",
              temp_key: "t1",
              title: "Valid",
              description: 123 as unknown as string,
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(badDescription.ok).toBe(false);
      if (!badDescription.ok) {
        expect(badDescription.error.code).toBe("INVALID_FIELD");
      }

      const badKind = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "gate" as unknown as "task",
              temp_key: "g1",
              title: "Wrong Kind",
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(badKind.ok).toBe(false);
      if (!badKind.ok) {
        expect(badKind.error.code).toBe("INVALID_FIELD");
      }
    });
  });

  describe("atomic wiring, arbitrary order, defaults, and prototype safety", () => {
    it("spawns mixed tasks/deliverables in forward and backward acyclic order, wires DEPENDS_ON (never PARENT_OF), inherits effective_priority, and deduplicates edges", () => {
      const graph = createDiscoveryGraph();
      const ctx = createTestContext(DEFAULT_NOW, "exp");

      const res = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              // Forward reference to "d_pipe" declared later in items
              kind: "task",
              temp_key: " t_install ",
              title: "Install Rerouted Pipe",
              execution_type: "vendor",
              ball_in_court: "external",
              follow_up_date: "2026-04-20",
              space_ids: ["S1", "S1"],
              bundle_ids: ["B1", "B1"],
              contact_ids: ["C1", "C1"],
              fulfills_temp_keys: ["d_pipe", "d_pipe"],
              depends_on_temp_keys: ["t_buy"],
              depends_on_target_ids: ["T_DISC", "G1", "G1"],
            },
            {
              kind: "deliverable",
              temp_key: "d_pipe",
              title: "Rerouted Drain Line",
              space_ids: ["S1"],
              bundle_ids: ["B1"],
              wire_existing_dependent_deliverable_ids: ["D_EXISTING", "D_EXISTING"],
            },
            {
              // Backward reference to "d_pipe"? No, "t_buy" has default fields and inherits P0 from T_DISC's effective_priority
              kind: "task",
              temp_key: "t_buy",
              title: "Purchase Pipe Fittings",
              fulfills_target_ids: ["D_UNRELATED"],
            },
          ],
        },
        ctx,
        DEFAULT_TODAY,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const {
        graph: next,
        spawned_ids,
        spawned_ids_by_temp_key,
        discovery_marked_done,
        transition_signals,
      } = res.value;

      expect(discovery_marked_done).toBe(false);
      expect(transition_signals).toBeNull();
      expect(spawned_ids).toHaveLength(3);

      const installId = spawned_ids[0];
      const pipeId = spawned_ids[1];
      const buyId = spawned_ids[2];
      expect(installId).toBeDefined();
      expect(pipeId).toBeDefined();
      expect(buyId).toBeDefined();
      if (!installId || !pipeId || !buyId) return;

      expect(spawned_ids_by_temp_key).toEqual({
        t_install: installId,
        d_pipe: pipeId,
        t_buy: buyId,
      });

      const installTask = next.tasks[installId];
      const buyTask = next.tasks[buyId];
      const pipeDeliv = next.deliverables[pipeId];

      // Never PARENT_OF discovery task!
      expect(installTask?.parent_id).toBeNull();
      expect(buyTask?.parent_id).toBeNull();

      // Priority defaults to T_DISC's effective_priority ("P0" inherited from D_EXISTING)
      expect(installTask?.priority).toBe("P0");
      expect(buyTask?.priority).toBe("P0");
      expect(pipeDeliv?.priority).toBe("P0");

      // Defaults on buyTask
      expect(buyTask?.execution_type).toBeNull();
      expect(buyTask?.ball_in_court).toBe("me");
      expect(buyTask?.follow_up_date).toBeNull();
      expect(buyTask?.description).toBe("");
      expect(buyTask?.status).toBe("todo");

      // Explicit overrides on installTask
      expect(installTask?.execution_type).toBe("vendor");
      expect(installTask?.ball_in_court).toBe("external");
      expect(installTask?.follow_up_date).toBe("2026-04-20");

      // Every spawned item depends on T_DISC (deduplicated)
      expect(
        next.edges.depends_on.filter((e) => e.from_id === installId && e.to_id === "T_DISC"),
      ).toHaveLength(1);
      expect(
        next.edges.depends_on.filter((e) => e.from_id === pipeId && e.to_id === "T_DISC"),
      ).toHaveLength(1);
      expect(
        next.edges.depends_on.filter((e) => e.from_id === buyId && e.to_id === "T_DISC"),
      ).toHaveLength(1);

      // Forward/intra-batch edges & existing dependent deliverable wiring
      expect(next.edges.depends_on).toContainEqual({ from_id: installId, to_id: buyId });
      expect(next.edges.depends_on).toContainEqual({ from_id: installId, to_id: "G1" });
      expect(
        next.edges.depends_on.filter((e) => e.from_id === "D_EXISTING" && e.to_id === pipeId),
      ).toHaveLength(1);

      // Fulfills, space, bundle, contact (deduplicated)
      expect(
        next.edges.fulfills.filter((e) => e.task_id === installId && e.deliverable_id === pipeId),
      ).toHaveLength(1);
      expect(next.edges.fulfills).toContainEqual({
        task_id: buyId,
        deliverable_id: "D_UNRELATED",
      });
      expect(
        next.edges.in_space.filter((e) => e.entity_id === installId && e.space_id === "S1"),
      ).toHaveLength(1);
      expect(
        next.edges.in_bundle.filter((e) => e.entity_id === installId && e.bundle_id === "B1"),
      ).toHaveLength(1);
      expect(
        next.edges.has_contact.filter((e) => e.entity_id === installId && e.contact_id === "C1"),
      ).toEqual([{ entity_id: installId, contact_id: "C1", role: null }]);

      // Timeline event on discovery task
      const expandedEvents = next.timeline.filter(
        (entry) =>
          entry.entity_id === "T_DISC" &&
          entry.kind === "system" &&
          entry.event.type === "discovery_expanded",
      );
      expect(expandedEvents).toHaveLength(1);
      const event = expandedEvents[0];
      if (event?.kind === "system" && event.event.type === "discovery_expanded") {
        expect(event.event.spawned_ids).toEqual(spawned_ids);
      }

      // Input graph not mutated
      expect(graph.tasks[installId]).toBeUndefined();
      expect(graph.timeline).toHaveLength(0);

      // Output graph is completely valid
      expect(validateGraph(next).ok).toBe(true);
    });

    it("handles prototype-sensitive temp_keys safely without mutating Object.prototype", () => {
      const graph = createDiscoveryGraph();
      const res = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            { kind: "deliverable", temp_key: "__proto__", title: "Proto Deliverable" },
            {
              kind: "task",
              temp_key: "constructor",
              title: "Constructor Task",
              fulfills_temp_keys: ["__proto__"],
            },
            {
              kind: "task",
              temp_key: "toString",
              title: "ToString Task",
              depends_on_temp_keys: ["constructor"],
            },
          ],
        },
        createTestContext(DEFAULT_NOW, "proto"),
        DEFAULT_TODAY,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(getOwnRecordValue(res.value.spawned_ids_by_temp_key, "__proto__")).toBe(
        res.value.spawned_ids[0],
      );
      expect(getOwnRecordValue(res.value.spawned_ids_by_temp_key, "constructor")).toBe(
        res.value.spawned_ids[1],
      );
      expect(getOwnRecordValue(res.value.spawned_ids_by_temp_key, "toString")).toBe(
        res.value.spawned_ids[2],
      );
      expect(Object.prototype).not.toHaveProperty("t_proto");
    });

    it("honors explicit priority and description overrides on both task and deliverable drafts", () => {
      const graph = createDiscoveryGraph();
      const res = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "task",
              temp_key: "t_low",
              title: "Optional Cleanup",
              description: "Low-priority tidy up",
              priority: "P3",
            },
            {
              kind: "deliverable",
              temp_key: "d_mid",
              title: "Access Hatch",
              description: "Inspection hatch",
              priority: "P2",
            },
          ],
        },
        createTestContext(DEFAULT_NOW, "ovr"),
        DEFAULT_TODAY,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const [taskId, delivId] = res.value.spawned_ids;
      expect(taskId).toBeDefined();
      expect(delivId).toBeDefined();
      if (!taskId || !delivId) return;
      expect(res.value.graph.tasks[taskId]?.priority).toBe("P3");
      expect(res.value.graph.tasks[taskId]?.description).toBe("Low-priority tidy up");
      expect(res.value.graph.deliverables[delivId]?.priority).toBe("P2");
      expect(res.value.graph.deliverables[delivId]?.description).toBe("Inspection hatch");
    });

    it("accepts execution_type 'coordination' alongside all other valid ExecutionType values and null", () => {
      const graph = createDiscoveryGraph();
      const executionTypes: readonly (ExecutionType | null)[] = [
        "diy",
        "outreach",
        "purchase",
        "vendor",
        "coordination",
        "discovery",
        null,
      ];

      const res = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: executionTypes.map((executionType, idx) => ({
            kind: "task" as const,
            temp_key: `exec_${idx}`,
            title: `Task ${executionType ?? "tbd"}`,
            execution_type: executionType,
          })),
        },
        createTestContext(DEFAULT_NOW, "exec"),
        DEFAULT_TODAY,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.spawned_ids).toHaveLength(executionTypes.length);
      executionTypes.forEach((expectedType, idx) => {
        const spawnedId = res.value.spawned_ids[idx];
        expect(spawnedId).toBeDefined();
        if (!spawnedId) return;
        expect(res.value.graph.tasks[spawnedId]?.execution_type).toBe(expectedType);
      });
    });
  });

  describe("G_prec cycle detection and containment consistency precedence", () => {
    it("rejects intra-batch depends_on_temp_keys cycles with G_PREC_CYCLE", () => {
      const graph = createDiscoveryGraph();
      const res = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            { kind: "task", temp_key: "a", title: "Task A", depends_on_temp_keys: ["b"] },
            { kind: "task", temp_key: "b", title: "Task B", depends_on_temp_keys: ["a"] },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("G_PREC_CYCLE");
        expect(res.error.cycle).toBeDefined();
      }
    });

    it("rejects fulfills_temp_keys + depends_on_temp_keys inherited-blocking cycles with G_PREC_CYCLE", () => {
      const graph = createDiscoveryGraph();
      const res = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "deliverable",
              temp_key: "d1",
              title: "Deliv",
              depends_on_temp_keys: ["t1"],
            },
            {
              kind: "task",
              temp_key: "t1",
              title: "Task",
              fulfills_temp_keys: ["d1"],
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("G_PREC_CYCLE");
        expect(res.error.cycle).toBeDefined();
      }
    });

    it("rejects wire_existing_dependent_deliverable_ids + depends_on_target_ids cycles with G_PREC_CYCLE", () => {
      const graph = createDiscoveryGraph();
      const res = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "deliverable",
              temp_key: "d_new",
              title: "Cyclic Deliverable",
              depends_on_target_ids: ["D_EXISTING"],
              wire_existing_dependent_deliverable_ids: ["D_EXISTING"],
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("G_PREC_CYCLE");
        expect(res.error.cycle).toBeDefined();
      }
    });

    it("rejects fulfills_target_ids targeting a done Deliverable with CONTAINMENT_INCONSISTENCY, but prioritizes G_PREC_CYCLE first", () => {
      const graph = createDiscoveryGraph();

      const containmentOnly = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "task",
              temp_key: "t1",
              title: "Late Task",
              fulfills_target_ids: ["D_DONE"],
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(containmentOnly.ok).toBe(false);
      if (!containmentOnly.ok) {
        expect(containmentOnly.error.code).toBe("CONTAINMENT_INCONSISTENCY");
        expect(containmentOnly.error.entity_id).toBe("D_DONE");
      }

      const bothCycleAndContainment = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "task",
              temp_key: "t1",
              title: "Cyclic + Done Fulfills",
              fulfills_target_ids: ["D_DONE"],
              depends_on_temp_keys: ["t2"],
            },
            {
              kind: "task",
              temp_key: "t2",
              title: "Cycle Partner",
              depends_on_temp_keys: ["t1"],
            },
          ],
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(bothCycleAndContainment.ok).toBe(false);
      if (!bothCycleAndContainment.ok) {
        expect(bothCycleAndContainment.error.code).toBe("G_PREC_CYCLE");
      }
    });
  });

  describe("optional discovery close-out (mark_discovery_done)", () => {
    it("marks open discovery task done, appends discovery_expanded then status_changed, unblocks spawned items, and populates transition_signals", () => {
      const base = createDiscoveryGraph();
      const existingDisc = base.tasks.T_DISC;
      expect(existingDisc).toBeDefined();
      if (!existingDisc) return;
      // Add a parent task whose sole child is T_DISC so closing T_DISC promotes the parent!
      const graph: CasaOpsGraph = {
        ...base,
        tasks: {
          ...base.tasks,
          T_PARENT: makeTask("T_PARENT", {
            title: "Parent Investigation",
            execution_type: "diy",
            status: "todo",
          }),
          T_DISC: {
            ...existingDisc,
            parent_id: "T_PARENT",
          },
        },
      };

      const res = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [{ kind: "task", temp_key: "t_next", title: "Execute Plan" }],
          mark_discovery_done: true,
        },
        createTestContext(DEFAULT_NOW, "close"),
        DEFAULT_TODAY,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.discovery_marked_done).toBe(true);
      expect(res.value.graph.tasks.T_DISC?.status).toBe("done");
      expect(res.value.transition_signals).not.toBeNull();
      expect(res.value.transition_signals?.promoted_ready_ids).toContain("T_PARENT");

      const discEvents = res.value.graph.timeline.filter((e) => e.entity_id === "T_DISC");
      expect(discEvents).toHaveLength(2);
      expect(discEvents[0]?.kind === "system" && discEvents[0].event.type).toBe(
        "discovery_expanded",
      );
      expect(discEvents[1]?.kind === "system" && discEvents[1].event.type).toBe("status_changed");

      // Spawned task should be unblocked because T_DISC is now done
      const derived = deriveGraphState(res.value.graph, DEFAULT_TODAY);
      expect(derived.ok).toBe(true);
      if (!derived.ok) return;
      const [spawnedId] = res.value.spawned_ids;
      expect(spawnedId).toBeDefined();
      if (!spawnedId) return;
      expect(derived.value.tasks[spawnedId]?.is_blocked).toBe(false);
    });

    it("treats mark_discovery_done: true on an already-done discovery task as an idempotent no-op", () => {
      const graph = createDiscoveryGraph();
      const res = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC_DONE",
          items: [{ kind: "task", temp_key: "t_late", title: "Late Follow-Up" }],
          mark_discovery_done: true,
        },
        createTestContext(DEFAULT_NOW, "done"),
        DEFAULT_TODAY,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.discovery_marked_done).toBe(false);
      expect(res.value.transition_signals).toBeNull();
      expect(res.value.graph.tasks.T_DISC_DONE?.status).toBe("done");

      const discEvents = res.value.graph.timeline.filter((e) => e.entity_id === "T_DISC_DONE");
      expect(discEvents).toHaveLength(1);
      expect(discEvents[0]?.kind === "system" && discEvents[0].event.type).toBe(
        "discovery_expanded",
      );
    });

    it("fails atomically with UNRESOLVED_CHILDREN before BLOCKED_BY_DEPENDENCY when mark_discovery_done: true violates completion guards", () => {
      const base = createDiscoveryGraph();
      const graphWithBothGuards: CasaOpsGraph = {
        ...base,
        tasks: {
          ...base.tasks,
          T_CHILD: makeTask("T_CHILD", {
            title: "Open Discovery Subtask",
            parent_id: "T_DISC",
            status: "todo",
          }),
        },
        edges: {
          ...base.edges,
          depends_on: [...base.edges.depends_on, { from_id: "T_DISC", to_id: "G1" }],
        },
      };

      const bothRes = expandDiscoveryTask(
        graphWithBothGuards,
        {
          discovery_task_id: "T_DISC",
          items: [{ kind: "task", temp_key: "t1", title: "Spawned" }],
          mark_discovery_done: true,
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(bothRes.ok).toBe(false);
      if (!bothRes.ok) {
        expect(bothRes.error.code).toBe("UNRESOLVED_CHILDREN");
        expect(bothRes.error.child_ids).toEqual(["T_CHILD"]);
      }
      // Original graph completely untouched
      expect(graphWithBothGuards.timeline).toHaveLength(0);

      const graphBlockedOnly: CasaOpsGraph = {
        ...base,
        edges: {
          ...base.edges,
          depends_on: [...base.edges.depends_on, { from_id: "T_DISC", to_id: "G1" }],
        },
      };
      const blockedRes = expandDiscoveryTask(
        graphBlockedOnly,
        {
          discovery_task_id: "T_DISC",
          items: [{ kind: "task", temp_key: "t1", title: "Spawned" }],
          mark_discovery_done: true,
        },
        createTestContext(),
        DEFAULT_TODAY,
      );
      expect(blockedRes.ok).toBe(false);
      if (!blockedRes.ok) {
        expect(blockedRes.error.code).toBe("BLOCKED_BY_DEPENDENCY");
        expect(blockedRes.error.blocking_ids).toEqual(["G1"]);
      }
      expect(graphBlockedOnly.timeline).toHaveLength(0);
    });

    it("forwards scheduled_date from DiscoverySpawnTaskDraft to spawned tasks and validates INVALID_DATE", () => {
      const graph = createDiscoveryGraph();
      const res = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "task",
              temp_key: "scheduled_visit",
              title: "Plumber Inspection Visit",
              execution_type: "vendor",
              ball_in_court: "external",
              scheduled_date: "2026-05-14",
            },
            {
              kind: "task",
              temp_key: "unscheduled_step",
              title: "Confirm Shutoff Valve",
              execution_type: "diy",
            },
          ],
        },
        createTestContext(DEFAULT_NOW, "spawn"),
        DEFAULT_TODAY,
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const scheduledId = res.value.spawned_ids_by_temp_key.scheduled_visit;
      const unscheduledId = res.value.spawned_ids_by_temp_key.unscheduled_step;
      expect(scheduledId).toBeDefined();
      expect(unscheduledId).toBeDefined();
      if (scheduledId !== undefined) {
        expect(res.value.graph.tasks[scheduledId]?.scheduled_date).toBe("2026-05-14");
      }
      if (unscheduledId !== undefined) {
        expect(res.value.graph.tasks[unscheduledId]?.scheduled_date).toBeNull();
      }
      expect(validateGraph(res.value.graph).ok).toBe(true);

      const badRes = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "task",
              temp_key: "bad_sched",
              title: "Invalid Date Visit",
              scheduled_date: "2026-02-29",
            },
          ],
        },
        createTestContext(DEFAULT_NOW, "spawn"),
        DEFAULT_TODAY,
      );
      expect(badRes.ok).toBe(false);
      if (!badRes.ok) {
        expect(badRes.error.code).toBe("INVALID_DATE");
      }
    });
  });

  describe("AC-2: recurring task discovery expansion guards", () => {
    const monthlyRule = {
      mode: "after_completion" as const,
      interval: 1,
      unit: "month" as const,
    };

    it("rejects expanding a recurring discovery task with INVALID_DISCOVERY_EXPANSION", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_REC_DISC", {
            title: "Recurring Inspection",
            execution_type: "discovery",
            status: "todo",
            recurrence: monthlyRule,
          }),
        ],
      });

      const res = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_REC_DISC",
          items: [{ kind: "task", temp_key: "t1", title: "Follow-up" }],
        },
        createTestContext(DEFAULT_NOW, "spawn"),
        DEFAULT_TODAY,
      );

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_DISCOVERY_EXPANSION");
        expect(res.error.entity_id).toBe("T_REC_DISC");
      }
    });

    it("rejects spawned items depending on an existing recurring task with RECURRING_TASK_GRAPH_CONFLICT", () => {
      const graph = buildTestGraph({
        tasks: [
          makeTask("T_DISC", {
            title: "One-time Discovery",
            execution_type: "discovery",
            status: "todo",
          }),
          makeTask("T_REC", {
            title: "Monthly Routine",
            recurrence: monthlyRule,
          }),
        ],
      });

      const res = expandDiscoveryTask(
        graph,
        {
          discovery_task_id: "T_DISC",
          items: [
            {
              kind: "task",
              temp_key: "t1",
              title: "Spawned Step",
              depends_on_target_ids: ["T_REC"],
            },
          ],
        },
        createTestContext(DEFAULT_NOW, "spawn"),
        DEFAULT_TODAY,
      );

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("RECURRING_TASK_GRAPH_CONFLICT");
        expect(res.error.entity_id).toBe("T_REC");
      }
    });
  });
});

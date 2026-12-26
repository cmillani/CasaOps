import { describe, expect, it } from "vitest";
import {
  addDependency,
  addFulfills,
  addInBundle,
  addInSpace,
  type CasaOpsGraph,
  checkCandidateEdge,
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSpace,
  createTask,
  deriveGraphState,
  type EntityId,
  type IsoDate,
  type IsoTimestamp,
  type MutationContext,
  setParent,
  transitionStatus,
} from "../../domain";
import type { PendingContactDraft } from "../capture/types";
import {
  addDaysToIsoDate,
  applyDiscoveryExpansionBatch,
  applyStandaloneDiscoveryRescue,
  buildDiscoveryPreviewGraph,
  checkTaskDeliversToPrerequisiteConversion,
  convertTaskDeliversToPrerequisite,
  countCollapsedNonDefaultFields,
  createInitialDiscoveryRow,
  type DiscoveryDraftRow,
  formatDiscoveryDomainError,
  getDiscoveryCloseOutEligibility,
  getDiscoveryFulfillsTargets,
  getEligibleHoldDeliverables,
  getInheritedHoldTaskTitles,
  isDiscoveryEligibleForExpansion,
  reconcileDiscoveryDraftRows,
  removeDiscoveryDraftRow,
  switchDiscoveryRowKind,
} from "./discoveryExpansionLogic";

const TODAY: IsoDate = "2026-06-15";
const NOW: IsoTimestamp = "2026-06-15T10:00:00.000Z";

function makeCtx(prefix = "id"): MutationContext {
  let seq = 0;
  return {
    now: NOW,
    nextId: () => {
      seq += 1;
      return `${prefix}_${seq}`;
    },
  };
}

function unwrap<T>(
  res: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown },
): T {
  if (!res.ok) {
    throw new Error(`Unexpected domain error: ${JSON.stringify(res.error)}`);
  }
  return res.value;
}

function buildBaseDiscoveryGraph(): {
  graph: CasaOpsGraph;
  spaceId: EntityId;
  bundleId: EntityId;
  contactId: EntityId;
  discoveryId: EntityId;
  downstreamDelivId: EntityId;
} {
  const ctx = makeCtx("seed");
  let g = createEmptyGraph();

  g = unwrap(createSpace(g, { id: "space_roof", title: "Attic & Roof" }, ctx)).graph;
  g = unwrap(
    createBundle(g, { id: "bundle_spring", title: "Spring Repairs", kind: "work_window" }, ctx),
  ).graph;
  g = unwrap(
    createContact(g, { id: "contact_alex", name: "Alex Rivera", role_or_trade: "Roofer" }, ctx),
  ).graph;
  g = unwrap(
    createTask(
      g,
      {
        id: "task_disc",
        title: "Inspect Skylight Leak",
        execution_type: "discovery",
        priority: "P2",
      },
      ctx,
    ),
  ).graph;
  g = unwrap(
    createDeliverable(
      g,
      {
        id: "deliv_skylight",
        title: "Skylight Glass Sealed",
        priority: "P1",
      },
      ctx,
    ),
  ).graph;

  g = unwrap(addInSpace(g, "task_disc", "space_roof")).graph;
  g = unwrap(addInBundle(g, "task_disc", "bundle_spring")).graph;
  g = unwrap(addDependency(g, "deliv_skylight", "task_disc")).graph;

  return {
    graph: g,
    spaceId: "space_roof",
    bundleId: "bundle_spring",
    contactId: "contact_alex",
    discoveryId: "task_disc",
    downstreamDelivId: "deliv_skylight",
  };
}

describe("discoveryExpansionLogic", () => {
  describe("isDiscoveryEligibleForExpansion", () => {
    it("allows active and already-done discovery tasks and rejects non-discovery, canceled, or missing tasks", () => {
      const ctx = makeCtx("elig");
      const { graph: base, discoveryId } = buildBaseDiscoveryGraph();
      let g = base;

      g = unwrap(
        createTask(g, { id: "task_diy", title: "Patch Trim", execution_type: "diy" }, ctx),
      ).graph;

      g = unwrap(
        createTask(
          g,
          { id: "task_disc_canceled", title: "Old Research", execution_type: "discovery" },
          ctx,
        ),
      ).graph;
      g = unwrap(transitionStatus(g, "task_disc_canceled", "canceled", ctx, TODAY)).graph;

      g = unwrap(
        createTask(
          g,
          { id: "task_disc_done", title: "Finished Research", execution_type: "discovery" },
          ctx,
        ),
      ).graph;
      g = unwrap(transitionStatus(g, "task_disc_done", "done", ctx, TODAY)).graph;

      expect(isDiscoveryEligibleForExpansion(g, discoveryId)).toBe(true);
      expect(isDiscoveryEligibleForExpansion(g, "task_disc_done")).toBe(true);
      expect(isDiscoveryEligibleForExpansion(g, "task_diy")).toBe(false);
      expect(isDiscoveryEligibleForExpansion(g, "task_disc_canceled")).toBe(false);
      expect(isDiscoveryEligibleForExpansion(g, "missing_id")).toBe(false);
    });
  });

  describe("getDiscoveryFulfillsTargets", () => {
    it("pre-checks conversion on a simulated graph with (discoveryId, D) removed from fulfills", () => {
      const ctx = makeCtx("ful");
      let g = createEmptyGraph();
      g = unwrap(
        createTask(
          g,
          { id: "disc_1", title: "Scope Tile Options", execution_type: "discovery" },
          ctx,
        ),
      ).graph;
      g = unwrap(createDeliverable(g, { id: "deliv_tile", title: "Hallway Tile" }, ctx)).graph;
      g = unwrap(addFulfills(g, "disc_1", "deliv_tile")).graph;

      const targets = getDiscoveryFulfillsTargets(g, "disc_1");
      expect(targets).toHaveLength(1);
      expect(targets[0]?.deliverableId).toBe("deliv_tile");
      expect(targets[0]?.deliverableTitle).toBe("Hallway Tile");
      expect(targets[0]?.conversionCheck.allowed).toBe(true);
    });

    it("detects a genuine separate G_PREC_CYCLE blocking Switch to Prerequisite Link", () => {
      const ctx = makeCtx("ful_cyc");
      let g = createEmptyGraph();
      g = unwrap(
        createTask(g, { id: "disc_1", title: "Scope Paint", execution_type: "discovery" }, ctx),
      ).graph;
      g = unwrap(createDeliverable(g, { id: "deliv_wall", title: "Wall Finish" }, ctx)).graph;
      g = unwrap(createTask(g, { id: "task_sibling", title: "Prep Primer" }, ctx)).graph;

      // Both disc_1 and task_sibling fulfill deliv_wall, and disc_1 depends on task_sibling.
      // Converting disc_1 to a prerequisite of deliv_wall makes task_sibling inherit disc_1 as a blocker -> cycle!
      g = unwrap(addFulfills(g, "disc_1", "deliv_wall")).graph;
      g = unwrap(addFulfills(g, "task_sibling", "deliv_wall")).graph;
      g = unwrap(addDependency(g, "disc_1", "task_sibling")).graph;

      const targets = getDiscoveryFulfillsTargets(g, "disc_1");
      expect(targets).toHaveLength(1);
      const firstTarget = targets[0];
      expect(firstTarget?.conversionCheck.allowed).toBe(false);
      if (firstTarget !== undefined && !firstTarget.conversionCheck.allowed) {
        expect(firstTarget.conversionCheck.code).toBe("G_PREC_CYCLE");
        expect(firstTarget.conversionCheck.cycle).toBeDefined();
      }
    });
  });

  describe("getEligibleHoldDeliverables", () => {
    it("returns active and done downstream deliverables, omits canceled and FULFILLS-linked deliverables", () => {
      const ctx = makeCtx("hold");
      let g = createEmptyGraph();
      g = unwrap(
        createTask(g, { id: "disc_1", title: "Check Wiring", execution_type: "discovery" }, ctx),
      ).graph;
      g = unwrap(createDeliverable(g, { id: "d_active", title: "Panel Upgrade" }, ctx)).graph;
      g = unwrap(createDeliverable(g, { id: "d_done", title: "Permit Packet" }, ctx)).graph;
      g = unwrap(createDeliverable(g, { id: "d_canceled", title: "Garage Heater" }, ctx)).graph;
      g = unwrap(createDeliverable(g, { id: "d_fulfills", title: "Legacy Link" }, ctx)).graph;

      g = unwrap(addDependency(g, "d_active", "disc_1")).graph;
      g = unwrap(addDependency(g, "d_done", "disc_1")).graph;
      g = unwrap(addDependency(g, "d_canceled", "disc_1")).graph;
      g = unwrap(addFulfills(g, "disc_1", "d_fulfills")).graph;

      g = unwrap(transitionStatus(g, "d_canceled", "canceled", ctx, TODAY)).graph;
      g = unwrap(transitionStatus(g, "disc_1", "done", ctx, TODAY)).graph;
      g = unwrap(transitionStatus(g, "d_done", "done", ctx, TODAY)).graph;

      // Even if a raw graph also had depends_on(d_fulfills, disc_1), fulfills must exclude it
      const graphWithBothEdges: CasaOpsGraph = {
        ...g,
        edges: {
          ...g.edges,
          depends_on: [...g.edges.depends_on, { from_id: "d_fulfills", to_id: "disc_1" }],
        },
      };

      const eligible = getEligibleHoldDeliverables(graphWithBothEdges, "disc_1");
      expect(eligible.map((d) => d.id)).toEqual(["d_active", "d_done"]);
      expect(eligible[0]?.status).toBe("planned");
      expect(eligible[1]?.status).toBe("done");
    });
  });

  describe("createInitialDiscoveryRow", () => {
    it("inherits effective_priority, direct spaces, and direct bundles from the discovery task", () => {
      const { graph, discoveryId, spaceId, bundleId } = buildBaseDiscoveryGraph();
      const derived = unwrap(deriveGraphState(graph, TODAY));

      const row = createInitialDiscoveryRow(graph, derived, discoveryId, "row_1");
      expect(row.tempKey).toBe("row_1");
      expect(row.kind).toBe("task");
      expect(row.priority).toBe("P1");
      expect(row.spaceIds).toEqual([spaceId]);
      expect(row.bundleIds).toEqual([bundleId]);
      expect(row.executionType).toBeNull();
      expect(row.ballInCourt).toBe("me");
      expect(row.followUpDate).toBeNull();
      expect(row.wireExistingDependentDeliverableIds).toEqual([]);
    });
  });

  describe("buildDiscoveryPreviewGraph", () => {
    it("materializes structural batch with collision-free preview IDs and labelOverrides, enabling cycle checks", () => {
      const { graph, discoveryId, downstreamDelivId } = buildBaseDiscoveryGraph();
      const derived = unwrap(deriveGraphState(graph, TODAY));

      const taskRow: DiscoveryDraftRow = {
        ...createInitialDiscoveryRow(graph, derived, discoveryId, "row_1", "task"),
        title: "Apply Sealant",
        description: "Non-structural note",
        fulfillsTargetIds: [downstreamDelivId],
      };
      const delivRow: DiscoveryDraftRow = {
        ...createInitialDiscoveryRow(graph, derived, discoveryId, "row_2", "deliverable"),
        title: "",
        dependsOnTempKeys: ["row_1"],
      };

      const preview = buildDiscoveryPreviewGraph(
        graph,
        discoveryId,
        [taskRow, delivRow],
        NOW,
        TODAY,
      );
      const row1PreviewId = preview.previewIdByTempKey.row_1;
      const row2PreviewId = preview.previewIdByTempKey.row_2;

      expect(row1PreviewId).toBe("__preview_row_1");
      expect(row2PreviewId).toBe("__preview_row_2");
      expect(preview.labelOverrides[row1PreviewId ?? ""]).toBe("Apply Sealant");
      expect(preview.labelOverrides[row2PreviewId ?? ""]).toBe("Step #2 (Untitled)");

      const holdCheck = checkCandidateEdge(preview.previewGraph, {
        type: "depends_on",
        from_id: downstreamDelivId,
        to_id: row2PreviewId ?? "",
      });
      expect(holdCheck.allowed).toBe(false);
      if (!holdCheck.allowed) {
        expect(holdCheck.code).toBe("G_PREC_CYCLE");
        expect(holdCheck.cycle).toBeDefined();
      }
    });

    it("avoids ID collisions if __preview_row_1 already exists in graph", () => {
      const ctx = makeCtx("col");
      const { graph: base, discoveryId } = buildBaseDiscoveryGraph();
      const g = unwrap(createTask(base, { id: "__preview_row_1", title: "Existing" }, ctx)).graph;
      const derived = unwrap(deriveGraphState(g, TODAY));
      const row = {
        ...createInitialDiscoveryRow(g, derived, discoveryId, "row_1", "task"),
        title: "Step One",
      };

      const preview = buildDiscoveryPreviewGraph(g, discoveryId, [row], NOW, TODAY);
      expect(preview.previewIdByTempKey.row_1).not.toBe("__preview_row_1");
      expect(preview.previewGraph.tasks[preview.previewIdByTempKey.row_1 ?? ""]).toBeDefined();
    });
  });

  describe("checkTaskDeliversToPrerequisiteConversion & convertTaskDeliversToPrerequisite", () => {
    it("removes the row's FULFILLS edge before pre-checking so it does not trigger a spurious self-loop", () => {
      const { graph, discoveryId, downstreamDelivId } = buildBaseDiscoveryGraph();
      const derived = unwrap(deriveGraphState(graph, TODAY));

      const newDelivRow: DiscoveryDraftRow = {
        ...createInitialDiscoveryRow(graph, derived, discoveryId, "row_1", "deliverable"),
        title: "New Flashing",
      };
      const outreachRow: DiscoveryDraftRow = {
        ...createInitialDiscoveryRow(graph, derived, discoveryId, "row_2", "task"),
        title: "Request Roofer Quotes",
        executionType: "outreach",
        fulfillsTempKeys: ["row_1"],
        fulfillsTargetIds: [downstreamDelivId],
      };

      const preview = buildDiscoveryPreviewGraph(
        graph,
        discoveryId,
        [newDelivRow, outreachRow],
        NOW,
        TODAY,
      );
      const taskPreviewId = preview.previewIdByTempKey.row_2 ?? "";
      const delivPreviewId = preview.previewIdByTempKey.row_1 ?? "";

      const checkNewDeliv = checkTaskDeliversToPrerequisiteConversion(
        preview.previewGraph,
        taskPreviewId,
        delivPreviewId,
      );
      expect(checkNewDeliv.allowed).toBe(true);

      const checkExistingDeliv = checkTaskDeliversToPrerequisiteConversion(
        preview.previewGraph,
        taskPreviewId,
        downstreamDelivId,
      );
      expect(checkExistingDeliv.allowed).toBe(true);

      // Convert drafted deliverable -> D_new.dependsOnTempKeys
      const afterNewConvert = convertTaskDeliversToPrerequisite(
        [newDelivRow, outreachRow],
        "row_2",
        {
          kind: "draft_deliverable",
          tempKey: "row_1",
        },
      );
      expect(afterNewConvert[1]?.fulfillsTempKeys).toEqual([]);
      expect(afterNewConvert[0]?.dependsOnTempKeys).toEqual(["row_2"]);

      // Convert existing deliverable -> row.prerequisiteForDeliverableIds
      const afterExistingConvert = convertTaskDeliversToPrerequisite(afterNewConvert, "row_2", {
        kind: "existing_deliverable",
        deliverableId: downstreamDelivId,
      });
      expect(afterExistingConvert[1]?.fulfillsTargetIds).toEqual([]);
      expect(afterExistingConvert[1]?.prerequisiteForDeliverableIds).toEqual([downstreamDelivId]);
    });
  });

  describe("getDiscoveryCloseOutEligibility", () => {
    it("returns eligible when open, unblocked, and no unresolved subtasks", () => {
      const { graph, discoveryId } = buildBaseDiscoveryGraph();
      const derived = unwrap(deriveGraphState(graph, TODAY));
      expect(getDiscoveryCloseOutEligibility(graph, derived, discoveryId)).toEqual({
        mode: "eligible",
        disabledReason: null,
      });
    });

    it("returns already_done when discovery task is already done", () => {
      const ctx = makeCtx("done");
      const { graph: base, discoveryId } = buildBaseDiscoveryGraph();
      const g = unwrap(transitionStatus(base, discoveryId, "done", ctx, TODAY)).graph;
      const derived = unwrap(deriveGraphState(g, TODAY));
      expect(getDiscoveryCloseOutEligibility(g, derived, discoveryId)).toEqual({
        mode: "already_done",
        disabledReason: null,
      });
    });

    it("lists ALL simultaneous blockers and unresolved subtasks when disabled", () => {
      const ctx = makeCtx("multi");
      const { graph: base, discoveryId } = buildBaseDiscoveryGraph();
      let g = base;
      g = unwrap(createGate(g, { id: "gate_a", title: "HOA Approval" }, ctx)).graph;
      g = unwrap(createTask(g, { id: "task_b", title: "Ladder Delivery" }, ctx)).graph;
      g = unwrap(createTask(g, { id: "child_1", title: "Check Attic Hatch" }, ctx)).graph;

      g = unwrap(addDependency(g, discoveryId, "gate_a")).graph;
      g = unwrap(addDependency(g, discoveryId, "task_b")).graph;
      g = unwrap(setParent(g, "child_1", discoveryId, ctx)).graph;

      const derived = unwrap(deriveGraphState(g, TODAY));
      const eligibility = getDiscoveryCloseOutEligibility(g, derived, discoveryId);

      expect(eligibility.mode).toBe("disabled");
      expect(eligibility.disabledReason).toContain("1 subtask");
      expect(eligibility.disabledReason).toContain("HOA Approval");
      expect(eligibility.disabledReason).toContain("+1 more");
    });

    it("formats subtasks-only and blockers-only disabled reasons cleanly", () => {
      const ctx = makeCtx("single");
      const { graph: base, discoveryId } = buildBaseDiscoveryGraph();
      let gSub = unwrap(createTask(base, { id: "c1", title: "Sub 1" }, ctx)).graph;
      gSub = unwrap(setParent(gSub, "c1", discoveryId, ctx)).graph;
      const resSub = getDiscoveryCloseOutEligibility(
        gSub,
        unwrap(deriveGraphState(gSub, TODAY)),
        discoveryId,
      );
      expect(resSub.mode).toBe("disabled");
      expect(resSub.disabledReason).toContain("1 subtask is still open");

      let gBlk = unwrap(createGate(base, { id: "g1", title: "Permit Sign-Off" }, ctx)).graph;
      gBlk = unwrap(addDependency(gBlk, discoveryId, "g1")).graph;
      const resBlk = getDiscoveryCloseOutEligibility(
        gBlk,
        unwrap(deriveGraphState(gBlk, TODAY)),
        discoveryId,
      );
      expect(resBlk.mode).toBe("disabled");
      expect(resBlk.disabledReason).toContain("blocked by Permit Sign-Off");
    });
  });

  describe("reconcileDiscoveryDraftRows", () => {
    it("strips newly ineligible Hold deliverables and deleted/canceled entity references with item- and row-specific notices", () => {
      const ctx = makeCtx("rec");
      const { graph: base, discoveryId, downstreamDelivId } = buildBaseDiscoveryGraph();
      const derived = unwrap(deriveGraphState(base, TODAY));

      let g = base;
      g = unwrap(createDeliverable(g, { id: "d_canceled", title: "Canceled Target" }, ctx)).graph;
      g = unwrap(transitionStatus(g, "d_canceled", "canceled", ctx, TODAY)).graph;
      g = unwrap(transitionStatus(g, discoveryId, "done", ctx, TODAY)).graph;
      g = unwrap(transitionStatus(g, downstreamDelivId, "done", ctx, TODAY)).graph;

      const row1: DiscoveryDraftRow = {
        ...createInitialDiscoveryRow(base, derived, discoveryId, "row_1", "deliverable"),
        title: "Flashing Kit",
        wireExistingDependentDeliverableIds: [downstreamDelivId],
        spaceIds: ["space_roof", "space_deleted"],
      };
      const row2: DiscoveryDraftRow = {
        ...createInitialDiscoveryRow(base, derived, discoveryId, "row_2", "task"),
        title: "Apply Sealant",
        fulfillsTargetIds: ["d_canceled"],
        dependsOnTargetIds: ["deleted_blocker"],
      };

      const res = reconcileDiscoveryDraftRows([row1, row2], g, discoveryId);
      expect(res.rows[0]?.wireExistingDependentDeliverableIds).toEqual([]);
      expect(res.rows[0]?.spaceIds).toEqual(["space_roof"]);
      expect(res.rows[1]?.fulfillsTargetIds).toEqual([]);
      expect(res.rows[1]?.dependsOnTargetIds).toEqual([]);
      expect(res.affectedRowTempKeys).toEqual(["row_1", "row_2"]);
      expect(
        res.affectedNotices.some(
          (n) => n.includes("Skylight Glass Sealed") && n.includes("Step #1"),
        ),
      ).toBe(true);
      expect(
        res.affectedNotices.some((n) => n.includes("Canceled Target") && n.includes("Step #2")),
      ).toBe(true);
    });
  });

  describe("switchDiscoveryRowKind & removeDiscoveryDraftRow", () => {
    it("strips stale tempKeys on Deliverable -> Task switch or deletion and clears task-only fields on Task -> Deliverable", () => {
      const { graph, discoveryId, downstreamDelivId, contactId } = buildBaseDiscoveryGraph();
      const derived = unwrap(deriveGraphState(graph, TODAY));

      const delivRow: DiscoveryDraftRow = {
        ...createInitialDiscoveryRow(graph, derived, discoveryId, "row_1", "deliverable"),
        title: "Flashing Kit",
        wireExistingDependentDeliverableIds: [downstreamDelivId],
      };
      const taskRow: DiscoveryDraftRow = {
        ...createInitialDiscoveryRow(graph, derived, discoveryId, "row_2", "task"),
        title: "Buy Flashing",
        executionType: "purchase",
        ballInCourt: "external",
        followUpDate: "2026-06-20",
        contactIds: [contactId],
        pendingContactTempIds: ["tmp_c1"],
        fulfillsTempKeys: ["row_1"],
        fulfillsTargetIds: [downstreamDelivId],
        prerequisiteForDeliverableIds: [downstreamDelivId],
        dependsOnTempKeys: ["row_1"],
      };

      const afterSwitchToTask = switchDiscoveryRowKind([delivRow, taskRow], "row_1", "task");
      expect(afterSwitchToTask[0]?.kind).toBe("task");
      expect(afterSwitchToTask[0]?.wireExistingDependentDeliverableIds).toEqual([]);
      expect(afterSwitchToTask[1]?.fulfillsTempKeys).toEqual([]);
      expect(afterSwitchToTask[1]?.dependsOnTempKeys).toEqual([]);

      const afterSwitchToDeliv = switchDiscoveryRowKind(
        [delivRow, taskRow],
        "row_2",
        "deliverable",
      );
      expect(afterSwitchToDeliv[1]?.kind).toBe("deliverable");
      expect(afterSwitchToDeliv[1]?.executionType).toBeNull();
      expect(afterSwitchToDeliv[1]?.ballInCourt).toBe("me");
      expect(afterSwitchToDeliv[1]?.followUpDate).toBeNull();
      expect(afterSwitchToDeliv[1]?.contactIds).toEqual([]);
      expect(afterSwitchToDeliv[1]?.pendingContactTempIds).toEqual([]);
      expect(afterSwitchToDeliv[1]?.fulfillsTargetIds).toEqual([]);
      expect(afterSwitchToDeliv[1]?.fulfillsTempKeys).toEqual([]);
      expect(afterSwitchToDeliv[1]?.prerequisiteForDeliverableIds).toEqual([]);

      const afterRemove = removeDiscoveryDraftRow([delivRow, taskRow], "row_1");
      expect(afterRemove).toHaveLength(1);
      expect(afterRemove[0]?.fulfillsTempKeys).toEqual([]);
      expect(afterRemove[0]?.dependsOnTempKeys).toEqual([]);
    });
  });

  describe("applyDiscoveryExpansionBatch", () => {
    it("commits staged inline contacts, expandDiscoveryTask, prerequisiteForDeliverableIds, and optional close-out atomically", () => {
      const ctx = makeCtx("exp");
      const { graph, discoveryId, downstreamDelivId } = buildBaseDiscoveryGraph();
      const derived = unwrap(deriveGraphState(graph, TODAY));

      const pendingContact: PendingContactDraft = {
        tempId: "tmp_contact_1",
        name: "Sam Patel",
        role_or_trade: "Glazier",
        phone: "555-0100",
        email: "sam@example.test",
        notes: "Quoted tempered glass",
      };

      const newDelivRow: DiscoveryDraftRow = {
        ...createInitialDiscoveryRow(graph, derived, discoveryId, "row_1", "deliverable"),
        title: "Custom Flashing Installed",
        wireExistingDependentDeliverableIds: [downstreamDelivId],
      };

      const taskRow: DiscoveryDraftRow = {
        ...createInitialDiscoveryRow(graph, derived, discoveryId, "row_2", "task"),
        title: "Request Glazier Quote",
        executionType: "outreach",
        ballInCourt: "external",
        followUpDate: "2026-06-18",
        pendingContactTempIds: ["tmp_contact_1"],
        fulfillsTempKeys: ["row_1"],
        prerequisiteForDeliverableIds: [downstreamDelivId],
      };

      const result = applyDiscoveryExpansionBatch(
        graph,
        discoveryId,
        [newDelivRow, taskRow],
        [pendingContact],
        true,
        ctx,
        TODAY,
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const out = result.value;
      const newDelivId = out.spawned_ids_by_temp_key.row_1;
      const newTaskId = out.spawned_ids_by_temp_key.row_2;

      expect(newDelivId).toBeDefined();
      expect(newTaskId).toBeDefined();
      expect(out.discovery_marked_done).toBe(true);
      expect(out.graph.tasks[discoveryId]?.status).toBe("done");

      const createdContacts = Object.values(out.graph.contacts).filter(
        (c) => c.name === "Sam Patel",
      );
      expect(createdContacts).toHaveLength(1);
      expect(
        out.graph.edges.has_contact.some(
          (e) => e.entity_id === newTaskId && e.contact_id === createdContacts[0]?.id,
        ),
      ).toBe(true);
      expect(
        out.graph.edges.depends_on.some(
          (e) => e.from_id === downstreamDelivId && e.to_id === newTaskId,
        ),
      ).toBe(true);
      expect(
        out.graph.edges.depends_on.some(
          (e) => e.from_id === downstreamDelivId && e.to_id === newDelivId,
        ),
      ).toBe(true);
      expect(
        out.graph.edges.fulfills.some(
          (e) => e.task_id === newTaskId && e.deliverable_id === newDelivId,
        ),
      ).toBe(true);
    });
  });

  describe("applyStandaloneDiscoveryRescue", () => {
    it("saves drafted steps and staged contacts as standalone items without referencing a deleted discovery task", () => {
      const ctx = makeCtx("rescue");
      const {
        graph: base,
        discoveryId,
        downstreamDelivId,
        spaceId,
        bundleId,
      } = buildBaseDiscoveryGraph();
      const derived = unwrap(deriveGraphState(base, TODAY));

      const { [discoveryId]: _removed, ...remainingTasks } = base.tasks;
      const graphWithoutDiscovery: CasaOpsGraph = {
        ...base,
        tasks: remainingTasks,
        edges: {
          ...base.edges,
          depends_on: base.edges.depends_on.filter(
            (e) => e.from_id !== discoveryId && e.to_id !== discoveryId,
          ),
          in_space: base.edges.in_space.filter((e) => e.entity_id !== discoveryId),
          in_bundle: base.edges.in_bundle.filter((e) => e.entity_id !== discoveryId),
        },
      };

      const pendingContact: PendingContactDraft = {
        tempId: "tmp_c",
        name: "Taylor Brooks",
        role_or_trade: "Contractor",
        phone: "",
        email: "",
        notes: "",
      };

      const delivRow: DiscoveryDraftRow = {
        ...createInitialDiscoveryRow(base, derived, discoveryId, "row_1", "deliverable"),
        title: "Standalone Flashing",
        wireExistingDependentDeliverableIds: [downstreamDelivId],
      };
      const taskRow: DiscoveryDraftRow = {
        ...createInitialDiscoveryRow(base, derived, discoveryId, "row_2", "task"),
        title: "Order Flashing Tape",
        executionType: "purchase",
        fulfillsTempKeys: ["row_1"],
        pendingContactTempIds: ["tmp_c"],
        prerequisiteForDeliverableIds: [downstreamDelivId],
      };

      const res = applyStandaloneDiscoveryRescue(
        graphWithoutDiscovery,
        [delivRow, taskRow],
        [pendingContact],
        ctx,
        TODAY,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.createdIds).toHaveLength(2);
      const [createdDelivId, createdTaskId] = res.value.createdIds;
      expect(res.value.graph.deliverables[createdDelivId ?? ""]?.title).toBe("Standalone Flashing");
      expect(res.value.graph.tasks[createdTaskId ?? ""]?.title).toBe("Order Flashing Tape");
      expect(
        res.value.graph.edges.in_space.some(
          (e) => e.entity_id === createdTaskId && e.space_id === spaceId,
        ),
      ).toBe(true);
      expect(
        res.value.graph.edges.in_bundle.some(
          (e) => e.entity_id === createdTaskId && e.bundle_id === bundleId,
        ),
      ).toBe(true);
      expect(
        res.value.graph.edges.fulfills.some(
          (e) => e.task_id === createdTaskId && e.deliverable_id === createdDelivId,
        ),
      ).toBe(true);
      expect(
        res.value.graph.edges.depends_on.some(
          (e) => e.from_id === downstreamDelivId && e.to_id === createdTaskId,
        ),
      ).toBe(true);
      expect(
        res.value.graph.edges.depends_on.some(
          (e) => e.from_id === downstreamDelivId && e.to_id === createdDelivId,
        ),
      ).toBe(false);
    });
  });

  describe("helpers (inherited holds, collapsed count, date math, domain errors)", () => {
    it("computes inherited hold tasks, collapsed non-default counts, date offsets, and plain-English errors", () => {
      const ctx = makeCtx("hlp");
      const {
        graph: base,
        discoveryId,
        downstreamDelivId,
        spaceId,
        bundleId,
      } = buildBaseDiscoveryGraph();
      let g = unwrap(createTask(base, { id: "t_exist", title: "Buy Sealant" }, ctx)).graph;
      g = unwrap(addFulfills(g, "t_exist", downstreamDelivId)).graph;
      const derived = unwrap(deriveGraphState(g, TODAY));

      const draftedTask: DiscoveryDraftRow = {
        ...createInitialDiscoveryRow(g, derived, discoveryId, "row_1", "task"),
        title: "Apply Sealant",
        priority: "P0",
        ballInCourt: "external",
        followUpDate: "2026-06-17",
        description: "Check dry weather",
        fulfillsTargetIds: [downstreamDelivId],
      };

      expect(getInheritedHoldTaskTitles(g, [draftedTask], downstreamDelivId)).toEqual([
        "Buy Sealant",
        "Apply Sealant",
      ]);

      expect(
        countCollapsedNonDefaultFields(
          draftedTask,
          { priority: "P1", spaceIds: [spaceId], bundleIds: [bundleId] },
          false,
        ),
      ).toBe(4);
      expect(
        countCollapsedNonDefaultFields(
          draftedTask,
          { priority: "P1", spaceIds: [spaceId], bundleIds: [bundleId] },
          true,
        ),
      ).toBe(1);

      expect(addDaysToIsoDate("2026-06-15", 2)).toBe("2026-06-17");
      expect(addDaysToIsoDate("2026-06-28", 7)).toBe("2026-07-05");

      expect(
        formatDiscoveryDomainError({
          code: "INVALID_DISCOVERY_EXPANSION",
          message: "raw",
          expansion_reason: "discovery_fulfills_deliverable",
        }),
      ).not.toContain("discovery_fulfills_deliverable");
    });
  });
});

import { describe, expect, it } from "vitest";
import {
  addDependency,
  type CasaOpsGraph,
  checkCandidateEdge,
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createFixture,
  createGate,
  createSpace,
  createTask,
  deleteEntity,
  type EntityId,
  type IsoDate,
  type IsoTimestamp,
  type MutationContext,
  type RecurrenceRule,
  transitionStatus,
} from "../../domain";
import {
  applyQuickCaptureDraft,
  buildQuickCapturePreviewGraph,
  createInitialCaptureDraft,
  isCaptureDraftDirty,
  reconcileCaptureDraftWithGraph,
  resetDraftForAddAnother,
  setDraftBallInCourt,
  setDraftBlockedByIds,
  setDraftRecurrence,
  setDraftScheduledDate,
  setDraftUnlockDate,
  switchCaptureEntityType,
} from "./quickCaptureLogic";

const NOW: IsoTimestamp = "2026-04-10T12:00:00Z";
const TODAY: IsoDate = "2026-04-10";

function makeCtx(prefix = "gen"): MutationContext {
  let counter = 0;
  return {
    now: NOW,
    nextId: () => {
      counter += 1;
      return `${prefix}_${counter}`;
    },
  };
}

function unwrap<T>(
  res: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown },
): T {
  if (!res.ok) {
    throw new Error(`Expected ok result, got error: ${JSON.stringify(res.error)}`);
  }
  return res.value;
}

function buildFixtureGraph(): {
  readonly graph: CasaOpsGraph;
  readonly spaceId: EntityId;
  readonly space2Id: EntityId;
  readonly bundleId: EntityId;
  readonly contactId: EntityId;
  readonly deliverableId: EntityId;
  readonly doneDeliverableId: EntityId;
  readonly gateId: EntityId;
  readonly unlockedGateId: EntityId;
  readonly taskId: EntityId;
  readonly discoveryTaskId: EntityId;
  readonly dependentTaskId: EntityId;
} {
  const ctx = makeCtx("fx");
  let g = createEmptyGraph();

  const space = unwrap(createSpace(g, { id: "sp_bath", title: "Bath 1" }, ctx));
  g = space.graph;
  const space2 = unwrap(createSpace(g, { id: "sp_kitchen", title: "Kitchen" }, ctx));
  g = space2.graph;

  const bundle = unwrap(
    createBundle(g, { id: "bd_glass", title: "Glass Vendor Batch", kind: "vendor_quote" }, ctx),
  );
  g = bundle.graph;

  const contact = unwrap(
    createContact(g, { id: "ct_alex", name: "Alex Rivera", role_or_trade: "Glazier" }, ctx),
  );
  g = contact.graph;

  const deliverable = unwrap(
    createDeliverable(g, { id: "dl_shower", title: "Shower Enclosure", priority: "P1" }, ctx),
  );
  g = deliverable.graph;

  const doneDeliverable = unwrap(
    createDeliverable(g, { id: "dl_done", title: "Old Vanity", priority: "P2" }, ctx),
  );
  g = doneDeliverable.graph;
  g = unwrap(transitionStatus(g, "dl_done", "done", ctx, TODAY)).graph;

  const gate = unwrap(createGate(g, { id: "gt_permit", title: "City Permit Approval" }, ctx));
  g = gate.graph;

  const unlockedGate = unwrap(createGate(g, { id: "gt_unlocked", title: "HOA Pre-Approval" }, ctx));
  g = unlockedGate.graph;
  g = unwrap(transitionStatus(g, "gt_unlocked", "unlocked", ctx, TODAY)).graph;

  const task = unwrap(
    createTask(g, { id: "tk_tile", title: "Order Floor Tile", execution_type: "purchase" }, ctx),
  );
  g = task.graph;

  const discovery = unwrap(
    createTask(
      g,
      { id: "tk_disc", title: "Research Shower Glass Options", execution_type: "discovery" },
      ctx,
    ),
  );
  g = discovery.graph;

  // dependentTask --DEPENDS_ON--> dl_shower (so dl_shower blocks dependentTask)
  const depTask = unwrap(
    createTask(g, { id: "tk_gutter", title: "Final Bathroom Seal", execution_type: "diy" }, ctx),
  );
  g = depTask.graph;
  g = unwrap(addDependency(g, "tk_gutter", "dl_shower")).graph;

  return {
    graph: g,
    spaceId: "sp_bath",
    space2Id: "sp_kitchen",
    bundleId: "bd_glass",
    contactId: "ct_alex",
    deliverableId: "dl_shower",
    doneDeliverableId: "dl_done",
    gateId: "gt_permit",
    unlockedGateId: "gt_unlocked",
    taskId: "tk_tile",
    discoveryTaskId: "tk_disc",
    dependentTaskId: "tk_gutter",
  };
}

describe("quickCaptureLogic", () => {
  describe("createInitialCaptureDraft (AC-1)", () => {
    it("creates clean Task defaults for an empty CaptureContext", () => {
      const fx = buildFixtureGraph();
      const draft = createInitialCaptureDraft({}, fx.graph);

      expect(draft.entityType).toBe("task");
      expect(draft.title).toBe("");
      expect(draft.description).toBe("");
      expect(draft.priority).toBeNull();
      expect(draft.executionType).toBeNull();
      expect(draft.ballInCourt).toBe("me");
      expect(draft.turnManuallyOverridden).toBe(false);
      expect(draft.turnAutoSwitchedByDate).toBe(false);
      expect(draft.unlockDate).toBeNull();
      expect(draft.followUpDate).toBeNull();
      expect(draft.spaceIds).toEqual([]);
      expect(draft.bundleIds).toEqual([]);
      expect(draft.contactIds).toEqual([]);
      expect(draft.pendingContacts).toEqual([]);
      expect(draft.blockedByIds).toEqual([]);
    });

    it("inherits Focus -> Waiting turn and coerces 'none' to 'me' for Task while keeping 'none' for Gate", () => {
      const fx = buildFixtureGraph();

      const waitingDraft = createInitialCaptureDraft({ defaultBallInCourt: "external" }, fx.graph);
      expect(waitingDraft.ballInCourt).toBe("external");

      const taskNoneDraft = createInitialCaptureDraft(
        { initialEntityType: "task", defaultBallInCourt: "none" },
        fx.graph,
      );
      expect(taskNoneDraft.ballInCourt).toBe("me");

      const gateNoneDraft = createInitialCaptureDraft(
        { initialEntityType: "gate", defaultBallInCourt: "none" },
        fx.graph,
      );
      expect(gateNoneDraft.ballInCourt).toBe("none");
    });

    it("inherits valid Space, Deliverable, Gate, non-discovery Task, Bundle, and Contact context IDs", () => {
      const fx = buildFixtureGraph();
      const draft = createInitialCaptureDraft(
        {
          spaceId: fx.spaceId,
          bundleId: fx.bundleId,
          contactId: fx.contactId,
          fulfillsDeliverableId: fx.deliverableId,
          advancesGateId: fx.gateId,
          parentGateId: fx.gateId,
          parentTaskId: fx.taskId,
        },
        fx.graph,
      );

      expect(draft.spaceIds).toEqual([fx.spaceId]);
      expect(draft.bundleIds).toEqual([fx.bundleId]);
      expect(draft.contactIds).toEqual([fx.contactId]);
      expect(draft.fulfillsDeliverableId).toBe(fx.deliverableId);
      expect(draft.advancesGateId).toBe(fx.gateId);
      expect(draft.parentGateId).toBe(fx.gateId);
      expect(draft.parentTaskId).toBe(fx.taskId);
      expect(draft.sourceTaskId).toBe(fx.taskId);
    });

    it("suppresses parentTaskId when targeting a discovery task while preserving sourceTaskId", () => {
      const fx = buildFixtureGraph();
      const draft = createInitialCaptureDraft({ parentTaskId: fx.discoveryTaskId }, fx.graph);

      expect(draft.parentTaskId).toBeNull();
      expect(draft.sourceTaskId).toBe(fx.discoveryTaskId);
    });

    it("ignores unknown entity IDs in CaptureContext safely", () => {
      const fx = buildFixtureGraph();
      const draft = createInitialCaptureDraft(
        {
          spaceId: "sp_missing",
          bundleId: "bd_missing",
          contactId: "ct_missing",
          fulfillsDeliverableId: "dl_missing",
          advancesGateId: "gt_missing",
          parentGateId: "gt_missing",
          parentTaskId: "tk_missing",
          sourceTaskId: "tk_missing",
        },
        fx.graph,
      );

      expect(draft.spaceIds).toEqual([]);
      expect(draft.bundleIds).toEqual([]);
      expect(draft.contactIds).toEqual([]);
      expect(draft.fulfillsDeliverableId).toBeNull();
      expect(draft.advancesGateId).toBeNull();
      expect(draft.parentGateId).toBeNull();
      expect(draft.parentTaskId).toBeNull();
      expect(draft.sourceTaskId).toBeNull();
    });
  });

  describe("Gate smart calendar default (AC-2)", () => {
    it("auto-switches Turn to 'none' on setting Unlock Date and restores default Turn when cleared", () => {
      const fx = buildFixtureGraph();
      const context = {
        initialEntityType: "gate" as const,
        defaultBallInCourt: "external" as const,
      };
      const initial = createInitialCaptureDraft(context, fx.graph);
      expect(initial.ballInCourt).toBe("external");

      const withDate = setDraftUnlockDate(initial, "2026-05-01", context);
      expect(withDate.unlockDate).toBe("2026-05-01");
      expect(withDate.ballInCourt).toBe("none");
      expect(withDate.turnAutoSwitchedByDate).toBe(true);
      expect(withDate.turnManuallyOverridden).toBe(false);

      const cleared = setDraftUnlockDate(withDate, null, context);
      expect(cleared.unlockDate).toBeNull();
      expect(cleared.ballInCourt).toBe("external");
      expect(cleared.turnAutoSwitchedByDate).toBe(false);
    });

    it("preserves manually overridden Turn when setting or clearing Unlock Date", () => {
      const fx = buildFixtureGraph();
      const context = { initialEntityType: "gate" as const };
      const initial = createInitialCaptureDraft(context, fx.graph);

      const overridden = setDraftBallInCourt(initial, "external");
      expect(overridden.turnManuallyOverridden).toBe(true);

      const withDate = setDraftUnlockDate(overridden, "2026-05-15", context);
      expect(withDate.ballInCourt).toBe("external");
      expect(withDate.turnAutoSwitchedByDate).toBe(false);

      const cleared = setDraftUnlockDate(withDate, null, context);
      expect(cleared.ballInCourt).toBe("external");
    });

    it("allows manual Turn override after date auto-switch and keeps it if date is cleared", () => {
      const fx = buildFixtureGraph();
      const context = { initialEntityType: "gate" as const };
      const initial = createInitialCaptureDraft(context, fx.graph);
      const withDate = setDraftUnlockDate(initial, "2026-05-15", context);
      expect(withDate.ballInCourt).toBe("none");

      const overridden = setDraftBallInCourt(withDate, "me");
      expect(overridden.ballInCourt).toBe("me");
      expect(overridden.turnManuallyOverridden).toBe(true);
      expect(overridden.turnAutoSwitchedByDate).toBe(false);

      const cleared = setDraftUnlockDate(overridden, null, context);
      expect(cleared.ballInCourt).toBe("me");
    });
  });

  describe("resetDraftForAddAnother (AC-3)", () => {
    it("clears user inputs and manual overrides while preserving active tab and inherited context", () => {
      const fx = buildFixtureGraph();
      const context = {
        spaceId: fx.spaceId,
        fulfillsDeliverableId: fx.deliverableId,
        defaultBallInCourt: "external" as const,
      };
      const initial = createInitialCaptureDraft(context, fx.graph);
      const modified = {
        ...initial,
        entityType: "task" as const,
        title: "Call Glazier",
        description: "Ask about tempered glass",
        priority: "P0" as const,
        executionType: "outreach" as const,
        ballInCourt: "me" as const,
        turnManuallyOverridden: true,
        followUpDate: "2026-04-15",
        spaceIds: [fx.spaceId, fx.space2Id],
        bundleIds: [fx.bundleId],
        contactIds: [fx.contactId],
        pendingContacts: [
          {
            tempId: "tmp_1",
            name: "Jordan Lee",
            role_or_trade: "Installer",
            phone: "",
            email: "",
            notes: "",
          },
        ],
        blockedByIds: [fx.gateId],
        fulfillsDeliverableId: null,
        prerequisiteForDeliverableId: fx.deliverableId,
      };

      const reset = resetDraftForAddAnother(modified, context, fx.graph);

      expect(reset.entityType).toBe("task");
      expect(reset.title).toBe("");
      expect(reset.description).toBe("");
      expect(reset.priority).toBeNull();
      expect(reset.executionType).toBeNull();
      expect(reset.ballInCourt).toBe("external");
      expect(reset.turnManuallyOverridden).toBe(false);
      expect(reset.followUpDate).toBeNull();
      expect(reset.spaceIds).toEqual([fx.spaceId]);
      expect(reset.bundleIds).toEqual([]);
      expect(reset.contactIds).toEqual([]);
      expect(reset.pendingContacts).toEqual([]);
      expect(reset.blockedByIds).toEqual([]);
      expect(reset.fulfillsDeliverableId).toBe(fx.deliverableId);
      expect(reset.prerequisiteForDeliverableId).toBeNull();
    });

    it("does not re-attach an inherited chip that the user explicitly removed before saving", () => {
      const fx = buildFixtureGraph();
      const context = {
        spaceId: fx.spaceId,
        fulfillsDeliverableId: fx.deliverableId,
      };
      const initial = createInitialCaptureDraft(context, fx.graph);
      const removedSpace = {
        ...initial,
        entityType: "deliverable" as const,
        title: "New Shower Shelf",
        spaceIds: [],
        removedInheritedKeys: [`space:${fx.spaceId}`],
      };

      const reset = resetDraftForAddAnother(removedSpace, context, fx.graph);
      expect(reset.entityType).toBe("deliverable");
      expect(reset.spaceIds).toEqual([]);
      expect(reset.fulfillsDeliverableId).toBe(fx.deliverableId);
      expect(reset.removedInheritedKeys).toEqual([`space:${fx.spaceId}`]);
    });
  });

  describe("isCaptureDraftDirty (AC-3)", () => {
    it("is false for baseline or tab-only switch, and true for typed text, chip changes, or staged contacts", () => {
      const fx = buildFixtureGraph();
      const baseline = createInitialCaptureDraft({ spaceId: fx.spaceId }, fx.graph);

      expect(isCaptureDraftDirty(baseline, baseline)).toBe(false);
      expect(isCaptureDraftDirty({ ...baseline, entityType: "deliverable" }, baseline)).toBe(false);
      expect(isCaptureDraftDirty({ ...baseline, title: "   " }, baseline)).toBe(false);

      expect(isCaptureDraftDirty({ ...baseline, title: "Measure" }, baseline)).toBe(true);
      expect(isCaptureDraftDirty({ ...baseline, description: "Notes" }, baseline)).toBe(true);
      expect(isCaptureDraftDirty({ ...baseline, roleOrTrade: "Plumber" }, baseline)).toBe(true);
      expect(isCaptureDraftDirty({ ...baseline, phone: "555-0100" }, baseline)).toBe(true);
      expect(isCaptureDraftDirty({ ...baseline, email: "a@example.com" }, baseline)).toBe(true);
      expect(isCaptureDraftDirty({ ...baseline, priority: "P1" }, baseline)).toBe(true);
      expect(isCaptureDraftDirty({ ...baseline, executionType: "diy" }, baseline)).toBe(true);
      expect(isCaptureDraftDirty({ ...baseline, ballInCourt: "external" }, baseline)).toBe(true);
      expect(isCaptureDraftDirty({ ...baseline, followUpDate: "2026-04-12" }, baseline)).toBe(true);
      expect(isCaptureDraftDirty({ ...baseline, unlockDate: "2026-05-01" }, baseline)).toBe(true);
      expect(isCaptureDraftDirty({ ...baseline, spaceIds: [] }, baseline)).toBe(true);
      expect(
        isCaptureDraftDirty(
          {
            ...baseline,
            pendingContacts: [
              {
                tempId: "tmp_1",
                name: "Sam",
                role_or_trade: "",
                phone: "",
                email: "",
                notes: "",
              },
            ],
          },
          baseline,
        ),
      ).toBe(true);
    });
  });

  describe("reconcileCaptureDraftWithGraph (AC-12)", () => {
    it("preserves typed text and staged contacts while detaching deleted entities with readable labels", () => {
      const fx = buildFixtureGraph();
      const ctx = makeCtx("del");
      const draft = {
        ...createInitialCaptureDraft(
          { spaceId: fx.spaceId, fulfillsDeliverableId: fx.deliverableId },
          fx.graph,
        ),
        title: "Keep My Typed Title",
        description: "Keep My Notes",
        blockedByIds: [fx.gateId],
        pendingContacts: [
          {
            tempId: "tmp_1",
            name: "Jordan Lee",
            role_or_trade: "Plumber",
            phone: "",
            email: "",
            notes: "",
          },
        ],
      };

      // Delete Bath 1 space and City Permit Approval gate in incoming graph
      let nextGraph = unwrap(deleteEntity(fx.graph, fx.spaceId, ctx)).graph;
      nextGraph = unwrap(deleteEntity(nextGraph, fx.gateId, ctx)).graph;

      const reconciled = reconcileCaptureDraftWithGraph(draft, nextGraph, fx.graph);

      expect(reconciled.draft.title).toBe("Keep My Typed Title");
      expect(reconciled.draft.description).toBe("Keep My Notes");
      expect(reconciled.draft.pendingContacts).toHaveLength(1);
      expect(reconciled.draft.spaceIds).toEqual([]);
      expect(reconciled.draft.blockedByIds).toEqual([]);
      expect(reconciled.draft.fulfillsDeliverableId).toBe(fx.deliverableId);
      expect(reconciled.detachedLabels).toEqual([
        'Location "Bath 1"',
        'Blocker "City Permit Approval"',
      ]);
    });

    it("returns the same draft reference and no labels when all referenced entities still exist", () => {
      const fx = buildFixtureGraph();
      const draft = createInitialCaptureDraft({ spaceId: fx.spaceId }, fx.graph);
      const reconciled = reconcileCaptureDraftWithGraph(draft, fx.graph);

      expect(reconciled.draft).toBe(draft);
      expect(reconciled.detachedLabels).toEqual([]);
    });
  });

  describe("buildQuickCapturePreviewGraph (AC-5)", () => {
    it("creates a collision-free synthetic entity with plain-English labelOverrides and detects cycles via checkCandidateEdge", () => {
      const fx = buildFixtureGraph();
      const ctx = makeCtx("col");
      // Occupy "__draft__" in the graph to prove collision avoidance
      const occupiedGraph = unwrap(
        createTask(fx.graph, { id: "__draft__", title: "Existing Draft Named Task" }, ctx),
      ).graph;

      const draft = {
        ...createInitialCaptureDraft({ fulfillsDeliverableId: fx.deliverableId }, occupiedGraph),
        title: "",
      };

      const { previewGraph, draftEntityId, labelOverrides } = buildQuickCapturePreviewGraph(
        occupiedGraph,
        draft,
        NOW,
      );

      expect(draftEntityId).not.toBe("__draft__");
      expect(labelOverrides[draftEntityId]).toBe("This new Task");

      // tk_gutter --DEPENDS_ON--> dl_shower, and draft --FULFILLS--> dl_shower.
      // Adding draft --DEPENDS_ON--> tk_gutter creates a cycle!
      const cycleCheck = checkCandidateEdge(previewGraph, {
        type: "depends_on",
        from_id: draftEntityId,
        to_id: fx.dependentTaskId,
      });
      expect(cycleCheck.allowed).toBe(false);
      if (!cycleCheck.allowed) {
        expect(cycleCheck.code).toBe("G_PREC_CYCLE");
      }

      // Blocking on dl_shower itself also creates a cycle via FULFILLS
      const directCheck = checkCandidateEdge(previewGraph, {
        type: "depends_on",
        from_id: draftEntityId,
        to_id: fx.deliverableId,
      });
      expect(directCheck.allowed).toBe(false);
    });

    it("detects cycle when Prerequisite for Deliverable is paired with Blocked By that Deliverable", () => {
      const fx = buildFixtureGraph();
      const draft = {
        ...createInitialCaptureDraft({}, fx.graph),
        title: "Measure Shower",
        prerequisiteForDeliverableId: fx.deliverableId,
      };

      const { previewGraph, draftEntityId, labelOverrides } = buildQuickCapturePreviewGraph(
        fx.graph,
        draft,
        NOW,
      );

      expect(labelOverrides[draftEntityId]).toBe("Measure Shower");
      const check = checkCandidateEdge(previewGraph, {
        type: "depends_on",
        from_id: draftEntityId,
        to_id: fx.deliverableId,
      });
      expect(check.allowed).toBe(false);
      if (!check.allowed) {
        expect(check.code).toBe("G_PREC_CYCLE");
      }
    });
  });

  describe("applyQuickCaptureDraft (AC-1, AC-2, AC-4, AC-5)", () => {
    it("commits a minimal Task with Title only using P2, My Turn, TBD defaults", () => {
      const fx = buildFixtureGraph();
      const draft = {
        ...createInitialCaptureDraft({}, fx.graph),
        title: "Pick up grout sealer",
      };

      const res = applyQuickCaptureDraft(fx.graph, draft, makeCtx("save"), TODAY);
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const created = res.value.graph.tasks[res.value.createdId];
      expect(created).toBeDefined();
      expect(created?.title).toBe("Pick up grout sealer");
      expect(created?.status).toBe("todo");
      expect(created?.priority).toBe("P2");
      expect(created?.execution_type).toBeNull();
      expect(created?.ball_in_court).toBe("me");
      expect(res.value.createdContactIds).toEqual([]);
      expect(res.value.singleNewContactName).toBeNull();
    });

    it("atomically creates staged inline contacts and wires all Task edges including Prerequisite for", () => {
      const fx = buildFixtureGraph();
      const draft = {
        ...createInitialCaptureDraft({ spaceId: fx.spaceId, bundleId: fx.bundleId }, fx.graph),
        title: "Request glass quote",
        executionType: "outreach" as const,
        ballInCourt: "external" as const,
        followUpDate: "2026-04-12",
        contactIds: [fx.contactId],
        pendingContacts: [
          {
            tempId: "tmp_1",
            name: "Taylor Brooks",
            role_or_trade: "Glass Shop",
            phone: "555-0199",
            email: "taylor@example.com",
            notes: "Ask for clear 3/8 inch glass",
          },
        ],
        prerequisiteForDeliverableId: fx.deliverableId,
        advancesGateId: fx.gateId,
        blockedByIds: [fx.taskId],
      };

      const res = applyQuickCaptureDraft(fx.graph, draft, makeCtx("save"), TODAY);
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const { graph, createdId, createdContactIds, singleNewContactName } = res.value;
      expect(createdContactIds).toHaveLength(1);
      expect(singleNewContactName).toBe("Taylor Brooks");

      const newContactId = createdContactIds[0];
      expect(newContactId).toBeDefined();
      if (newContactId !== undefined) {
        expect(graph.contacts[newContactId]?.name).toBe("Taylor Brooks");
        expect(graph.contacts[newContactId]?.notes).toBe("Ask for clear 3/8 inch glass");
        expect(
          graph.edges.has_contact.some(
            (e) => e.entity_id === createdId && e.contact_id === newContactId && e.role === null,
          ),
        ).toBe(true);
      }

      // Deliverable --DEPENDS_ON--> New Task (Prerequisite for), NOT FULFILLS
      expect(
        graph.edges.depends_on.some((e) => e.from_id === fx.deliverableId && e.to_id === createdId),
      ).toBe(true);
      expect(graph.edges.fulfills.some((e) => e.task_id === createdId)).toBe(false);
      // Blocked By: New Task --DEPENDS_ON--> tk_tile
      expect(
        graph.edges.depends_on.some((e) => e.from_id === createdId && e.to_id === fx.taskId),
      ).toBe(true);
      expect(
        graph.edges.advances.some((e) => e.task_id === createdId && e.gate_id === fx.gateId),
      ).toBe(true);
      expect(
        graph.edges.in_space.some((e) => e.entity_id === createdId && e.space_id === fx.spaceId),
      ).toBe(true);
      expect(
        graph.edges.in_bundle.some((e) => e.entity_id === createdId && e.bundle_id === fx.bundleId),
      ).toBe(true);
    });

    it("ignores parked incompatible fields and staged contacts when committing a Deliverable (AC-2)", () => {
      const fx = buildFixtureGraph();
      const draft = {
        ...createInitialCaptureDraft(
          {
            spaceId: fx.spaceId,
            bundleId: fx.bundleId,
            fulfillsDeliverableId: fx.deliverableId,
            advancesGateId: fx.gateId,
            contactId: fx.contactId,
          },
          fx.graph,
        ),
        entityType: "deliverable" as const,
        title: "New Tile Floor",
        pendingContacts: [
          {
            tempId: "tmp_1",
            name: "Parked Contact",
            role_or_trade: "",
            phone: "",
            email: "",
            notes: "",
          },
        ],
      };

      const res = applyQuickCaptureDraft(fx.graph, draft, makeCtx("deliv"), TODAY);
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.value.createdContactIds).toEqual([]);
      expect(Object.keys(res.value.graph.contacts)).toEqual(Object.keys(fx.graph.contacts));
      expect(res.value.graph.deliverables[res.value.createdId]?.priority).toBe("P2");
      expect(
        res.value.graph.edges.in_space.some(
          (e) => e.entity_id === res.value.createdId && e.space_id === fx.spaceId,
        ),
      ).toBe(true);
      expect(
        res.value.graph.edges.in_bundle.some(
          (e) => e.entity_id === res.value.createdId && e.bundle_id === fx.bundleId,
        ),
      ).toBe(true);
      expect(
        res.value.graph.edges.has_contact.some((e) => e.entity_id === res.value.createdId),
      ).toBe(false);
    });

    it("commits Gate with null (Auto) priority, unlock_date, parent_id, and ignores parked space/bundle", () => {
      const fx = buildFixtureGraph();
      const draft = {
        ...createInitialCaptureDraft(
          { spaceId: fx.spaceId, bundleId: fx.bundleId, parentGateId: fx.gateId },
          fx.graph,
        ),
        entityType: "gate" as const,
        title: "Inspector Visit",
        unlockDate: "2026-06-01",
        ballInCourt: "none" as const,
      };

      const res = applyQuickCaptureDraft(fx.graph, draft, makeCtx("gate"), TODAY);
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const gate = res.value.graph.gates[res.value.createdId];
      expect(gate?.priority).toBeNull();
      expect(gate?.unlock_date).toBe("2026-06-01");
      expect(gate?.ball_in_court).toBe("none");
      expect(gate?.parent_id).toBe(fx.gateId);
      expect(res.value.graph.edges.in_space.some((e) => e.entity_id === res.value.createdId)).toBe(
        false,
      );
      expect(res.value.graph.edges.in_bundle.some((e) => e.entity_id === res.value.createdId)).toBe(
        false,
      );
    });

    it("commits Contact linked to Task/Gate (role: null) and Bundle (role: 'candidate')", () => {
      const fx = buildFixtureGraph();
      const draft = {
        ...createInitialCaptureDraft({ sourceTaskId: fx.taskId, bundleId: fx.bundleId }, fx.graph),
        entityType: "contact" as const,
        title: "Morgan Ellis",
        roleOrTrade: "Tile Setter",
        phone: "555-0122",
        email: "morgan@example.com",
        description: "Recommended by neighbor",
      };

      const res = applyQuickCaptureDraft(fx.graph, draft, makeCtx("ct"), TODAY);
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const contact = res.value.graph.contacts[res.value.createdId];
      expect(contact?.name).toBe("Morgan Ellis");
      expect(contact?.role_or_trade).toBe("Tile Setter");
      expect(contact?.notes).toBe("Recommended by neighbor");
      expect(
        res.value.graph.edges.has_contact.some(
          (e) =>
            e.entity_id === fx.taskId && e.contact_id === res.value.createdId && e.role === null,
        ),
      ).toBe(true);
      expect(
        res.value.graph.edges.has_contact.some(
          (e) =>
            e.entity_id === fx.bundleId &&
            e.contact_id === res.value.createdId &&
            e.role === "candidate",
        ),
      ).toBe(true);
    });

    it("aborts atomically on cycle error without mutating input graph", () => {
      const fx = buildFixtureGraph();
      const draft = {
        ...createInitialCaptureDraft({ fulfillsDeliverableId: fx.deliverableId }, fx.graph),
        title: "Looping Task",
        blockedByIds: [fx.dependentTaskId],
        pendingContacts: [
          {
            tempId: "tmp_1",
            name: "Should Not Commit",
            role_or_trade: "",
            phone: "",
            email: "",
            notes: "",
          },
        ],
      };

      const res = applyQuickCaptureDraft(fx.graph, draft, makeCtx("err"), TODAY);
      expect(res.ok).toBe(false);
      if (res.ok) return;

      expect(res.error.code).toBe("G_PREC_CYCLE");
      expect(Object.keys(fx.graph.contacts)).toEqual([fx.contactId]);
    });

    it("sets singleNewContactName to null when 2+ staged contacts are committed and rejects invalid today", () => {
      const fx = buildFixtureGraph();
      const draft = {
        ...createInitialCaptureDraft({}, fx.graph),
        title: "Compare two bids",
        pendingContacts: [
          {
            tempId: "t1",
            name: "Vendor A",
            role_or_trade: "",
            phone: "",
            email: "",
            notes: "",
          },
          {
            tempId: "t2",
            name: "Vendor B",
            role_or_trade: "",
            phone: "",
            email: "",
            notes: "",
          },
        ],
      };

      const badDate = applyQuickCaptureDraft(fx.graph, draft, makeCtx("bad"), "not-a-date");
      expect(badDate.ok).toBe(false);

      const res = applyQuickCaptureDraft(fx.graph, draft, makeCtx("multi"), TODAY);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.createdContactIds).toHaveLength(2);
      expect(res.value.singleNewContactName).toBeNull();
    });
  });

  describe("scheduledDate & Task -> Gate handoff (AC-6)", () => {
    it("inherits valid initialScheduledDate and ignores invalid values", () => {
      const fx = buildFixtureGraph();

      const validDraft = createInitialCaptureDraft(
        { initialScheduledDate: "2026-05-15", sourceView: "focus_calendar" },
        fx.graph,
      );
      expect(validDraft.scheduledDate).toBe("2026-05-15");

      const invalidDraft = createInitialCaptureDraft(
        { initialScheduledDate: "2026-02-30" },
        fx.graph,
      );
      expect(invalidDraft.scheduledDate).toBeNull();
    });

    it("transfers scheduledDate into unlockDate and defaults Gate turn to 'none' on Task -> Gate switch when unlockDate is null", () => {
      const fx = buildFixtureGraph();
      const context = {
        initialScheduledDate: "2026-05-15",
        defaultBallInCourt: "external" as const,
      };
      const taskDraft = {
        ...createInitialCaptureDraft(context, fx.graph),
        title: "Roof inspection",
      };

      const gateDraft = switchCaptureEntityType(taskDraft, "gate", context);
      expect(gateDraft.entityType).toBe("gate");
      expect(gateDraft.title).toBe("Roof inspection");
      expect(gateDraft.unlockDate).toBe("2026-05-15");
      expect(gateDraft.ballInCourt).toBe("none");
      expect(gateDraft.turnAutoSwitchedByDate).toBe(true);

      // Existing unlockDate is preserved on subsequent Task -> Gate switches
      const editedGate = { ...gateDraft, unlockDate: "2026-05-20" };
      const backToTask = switchCaptureEntityType(editedGate, "task", context);
      const backToGate = switchCaptureEntityType(backToTask, "gate", context);
      expect(backToGate.unlockDate).toBe("2026-05-20");

      // Deliverable / Contact preserve title and do not mutate scheduledDate
      const deliverableDraft = switchCaptureEntityType(taskDraft, "deliverable", context);
      expect(deliverableDraft.entityType).toBe("deliverable");
      expect(deliverableDraft.title).toBe("Roof inspection");
      expect(deliverableDraft.scheduledDate).toBe("2026-05-15");
    });

    it("tracks scheduledDate in isCaptureDraftDirty, resets transient scheduledDate on post-save, and commits scheduled_date via createTask", () => {
      const fx = buildFixtureGraph();
      const baseline = createInitialCaptureDraft({}, fx.graph);
      const scheduled = { ...baseline, title: "Meet plumber", scheduledDate: "2026-04-18" };

      expect(isCaptureDraftDirty(scheduled, baseline)).toBe(true);

      const res = applyQuickCaptureDraft(fx.graph, scheduled, makeCtx("sched"), TODAY);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.graph.tasks[res.value.createdId]?.scheduled_date).toBe("2026-04-18");

      const reset = resetDraftForAddAnother(scheduled, {}, res.value.graph);
      expect(reset.scheduledDate).toBeNull();
    });
  });

  describe("recurring routines, smart auto-date freshness, fixtures & alreadyDoneToday (AC-2, AC-3, AC-4)", () => {
    it("consumes initialTitle, initialRecurrence, initialExecutionType, initialPriority, and fixtureIds from CaptureContext", () => {
      const fx = buildFixtureGraph();
      const ctx = makeCtx("fix");
      const graphWithFixture = unwrap(
        createFixture(
          fx.graph,
          { id: "fx_fridge", title: "Fridge", space_id: fx.spaceId, kind: "appliance" },
          ctx,
        ),
      ).graph;
      const rule: RecurrenceRule = {
        mode: "fixed_calendar",
        interval: 1,
        unit: "year",
        month: 10,
        day_of_month: 15,
        anchor_date: "2026-10-15",
      };

      const draft = createInitialCaptureDraft(
        {
          initialEntityType: "task",
          initialTitle: "Replace fridge water filter",
          initialRecurrence: rule,
          initialExecutionType: "diy",
          initialPriority: "P1",
          fixtureIds: ["fx_fridge", "missing_fixture"],
          sourceView: "focus_routines",
        },
        graphWithFixture,
        TODAY,
      );

      expect(draft.title).toBe("Replace fridge water filter");
      expect(draft.recurrence).toEqual(rule);
      expect(draft.executionType).toBe("diy");
      expect(draft.priority).toBe("P1");
      expect(draft.fixtureIds).toEqual(["fx_fridge"]);
      expect(draft.scheduledDate).toBe("2026-10-15");
      expect(draft.isScheduledDateCustom).toBe(false);
    });

    it("auto-recomputes scheduledDate on rule changes unless customized or blocked by unresolved prerequisite", () => {
      const fx = buildFixtureGraph();
      const base = createInitialCaptureDraft({}, fx.graph, TODAY);

      const quarterly: RecurrenceRule = { mode: "after_completion", interval: 3, unit: "month" };
      const withQuarterly = setDraftRecurrence(base, quarterly, fx.graph, TODAY);
      expect(withQuarterly.scheduledDate).toBe(TODAY);
      expect(withQuarterly.isScheduledDateCustom).toBe(false);

      const yearlyOct: RecurrenceRule = {
        mode: "fixed_calendar",
        interval: 1,
        unit: "year",
        month: 10,
        day_of_month: 15,
        anchor_date: "2026-10-15",
      };
      const switchedToYearly = setDraftRecurrence(withQuarterly, yearlyOct, fx.graph, TODAY);
      expect(switchedToYearly.scheduledDate).toBe("2026-10-15");

      // Adding unresolved blocker clears auto-computed scheduledDate and unchecks alreadyDoneToday
      const withDone = { ...switchedToYearly, alreadyDoneToday: true };
      const blocked = setDraftBlockedByIds(withDone, [fx.deliverableId], fx.graph, TODAY);
      expect(blocked.scheduledDate).toBeNull();
      expect(blocked.alreadyDoneToday).toBe(false);

      // Removing unresolved blocker recomputes scheduledDate when still uncustomized
      const unblocked = setDraftBlockedByIds(blocked, [], fx.graph, TODAY);
      expect(unblocked.scheduledDate).toBe("2026-10-15");

      // Once user manually customizes scheduledDate, rule changes preserve it
      const customDated = setDraftScheduledDate(unblocked, "2026-06-01");
      expect(customDated.isScheduledDateCustom).toBe(true);
      const afterRuleChange = setDraftRecurrence(customDated, quarterly, fx.graph, TODAY);
      expect(afterRuleChange.scheduledDate).toBe("2026-06-01");
    });

    it("wires TARGETS edges for normal recurring tasks and commits alreadyDoneToday atomically with note", () => {
      const fx = buildFixtureGraph();
      const ctx = makeCtx("rec");
      const graphWithFixture = unwrap(
        createFixture(
          fx.graph,
          { id: "fx_hvac", title: "HVAC Unit", space_id: fx.spaceId, kind: "appliance" },
          ctx,
        ),
      ).graph;

      const rule: RecurrenceRule = { mode: "after_completion", interval: 3, unit: "month" };
      const normalDraft = {
        ...createInitialCaptureDraft(
          { initialRecurrence: rule, fixtureIds: ["fx_hvac"] },
          graphWithFixture,
          TODAY,
        ),
        title: "Replace HVAC filter",
      };

      const normalRes = applyQuickCaptureDraft(graphWithFixture, normalDraft, ctx, TODAY);
      expect(normalRes.ok).toBe(true);
      if (!normalRes.ok) return;
      expect(normalRes.value.graph.tasks[normalRes.value.createdId]?.recurrence).toEqual(rule);
      expect(
        normalRes.value.graph.edges.targets.some(
          (e) => e.entity_id === normalRes.value.createdId && e.fixture_id === "fx_hvac",
        ),
      ).toBe(true);

      // Already done today atomic create
      const doneTodayDraft = {
        ...normalDraft,
        title: "Flush water heater",
        alreadyDoneToday: true,
        initialCompletionNote: "Used sediment hose",
      };
      const doneRes = applyQuickCaptureDraft(graphWithFixture, doneTodayDraft, ctx, TODAY);
      expect(doneRes.ok).toBe(true);
      if (!doneRes.ok) return;
      const created = doneRes.value.graph.tasks[doneRes.value.createdId];
      expect(created?.scheduled_date).toBe("2026-07-10");
      expect(
        doneRes.value.graph.timeline.some(
          (entry) =>
            entry.entity_id === doneRes.value.createdId &&
            entry.kind === "system" &&
            entry.event.type === "occurrence_completed" &&
            entry.event.note === "Used sediment hose",
        ),
      ).toBe(true);
      expect(
        doneRes.value.graph.edges.targets.some(
          (e) => e.entity_id === doneRes.value.createdId && e.fixture_id === "fx_hvac",
        ),
      ).toBe(true);
    });

    it("reconciles deleted fixtureIds and tracks recurrence/fixtureIds in isCaptureDraftDirty", () => {
      const fx = buildFixtureGraph();
      const ctx = makeCtx("rec2");
      const graphWithFixture = unwrap(
        createFixture(
          fx.graph,
          { id: "fx_hvac", title: "HVAC Unit", space_id: fx.spaceId, kind: "appliance" },
          ctx,
        ),
      ).graph;

      const baseline = createInitialCaptureDraft({}, graphWithFixture, TODAY);
      const dirtyFixture = { ...baseline, fixtureIds: ["fx_hvac"] };
      expect(isCaptureDraftDirty(dirtyFixture, baseline)).toBe(true);

      const deletedGraph = unwrap(deleteEntity(graphWithFixture, "fx_hvac", ctx)).graph;
      const reconciled = reconcileCaptureDraftWithGraph(
        dirtyFixture,
        deletedGraph,
        graphWithFixture,
      );
      expect(reconciled.draft.fixtureIds).toEqual([]);
      expect(reconciled.detachedLabels).toEqual(['Fixture "HVAC Unit"']);
    });

    it("snaps fixed_calendar anchor_date to auto-computed first due date when switching from Monthly (after done) to Every 2 months on the 5th", () => {
      const fx = buildFixtureGraph();
      const base = createInitialCaptureDraft({}, fx.graph, TODAY);

      const monthlyAfterDone = setDraftRecurrence(
        base,
        { mode: "after_completion", interval: 1, unit: "month" },
        fx.graph,
        TODAY,
      );
      expect(monthlyAfterDone.scheduledDate).toBe("2026-04-10");
      expect(monthlyAfterDone.isScheduledDateCustom).toBe(false);

      const biMonthlyOnFifth = setDraftRecurrence(
        monthlyAfterDone,
        {
          mode: "fixed_calendar",
          interval: 2,
          unit: "month",
          day_of_month: 5,
          anchor_date: "2026-04-10",
        },
        fx.graph,
        TODAY,
      );

      expect(biMonthlyOnFifth.scheduledDate).toBe("2026-05-05");
      expect(biMonthlyOnFifth.recurrence).toEqual({
        mode: "fixed_calendar",
        interval: 2,
        unit: "month",
        day_of_month: 5,
        anchor_date: "2026-05-05",
      });
    });
  });
});

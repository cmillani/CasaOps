import { describe, expect, it } from "vitest";
import {
  createSyntheticDomainModelGraph,
  createTestContext,
  DEFAULT_NOW,
  DEFAULT_TODAY,
} from "../test/domainFixtures";
import {
  addAdvances,
  addDependency,
  addFulfills,
  addHasContact,
  addInBundle,
  addInSpace,
  addReferenceSpec,
  addTimelineNote,
  bulkWireGateToBundle,
  type CasaOpsGraph,
  checkCandidateEdge,
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createGraphPayloadValidator,
  createSnapshotEnvelope,
  createSpace,
  createTask,
  deleteEntity,
  deriveGraphState,
  dismissCancellationReview,
  expandDiscoveryTask,
  flipBallInCourt,
  getContactAggregatedTimeline,
  getNodeLineage,
  getTaskInheritedSpaceSpecs,
  previewBulkWireGateToBundle,
  setParent,
  simulateCancellationImpact,
  simulateDeferralImpact,
  simulateDeleteImpact,
  transitionStatus,
  updateBundleContactRole,
  updateReferenceSpec,
  updateTask,
  validateGraph,
  validateGraphSnapshotEnvelope,
  validateTypedSnapshotEnvelope,
} from "./index";

describe("Domain Engine End-to-End Integration (AC-17)", () => {
  describe("docs/domain-model.md §7 synthetic fixture validation & derived invariants", () => {
    it("validates createSyntheticDomainModelGraph cleanly through validateGraph and snapshot envelopes", () => {
      const graph = createSyntheticDomainModelGraph();

      const graphValidation = validateGraph(graph);
      expect(graphValidation.ok).toBe(true);

      const envelope = createSnapshotEnvelope(graph, DEFAULT_NOW);
      const envelopeValidation = validateGraphSnapshotEnvelope(envelope);
      expect(envelopeValidation.ok).toBe(true);

      const typedValidation = validateTypedSnapshotEnvelope(
        envelope,
        createGraphPayloadValidator(),
      );
      expect(typedValidation.ok).toBe(true);
    });

    it("collects simultaneous validation errors across malformed dates, unsafe URLs, invalid endpoints, forest cycles, G_prec cycles, and containment violations", () => {
      const base = createSyntheticDomainModelGraph();
      const sBath = base.spaces.S_BATH1;
      const sGarage = base.spaces.S_GARAGE;
      const gFiber = base.gates.G_FIBER;
      const dShower = base.deliverables.D_SHOWER;
      expect(sBath && sGarage && gFiber && dShower).toBeDefined();
      if (!sBath || !sGarage || !gFiber || !dShower) return;

      const broken: CasaOpsGraph = {
        ...base,
        spaces: {
          ...base.spaces,
          S_BATH1: { ...sBath, parent_id: "S_GARAGE" },
          S_GARAGE: { ...sGarage, parent_id: "S_BATH1" },
        },
        gates: {
          ...base.gates,
          G_FIBER: { ...gFiber, unlock_date: "2026-02-29" },
        },
        deliverables: {
          ...base.deliverables,
          D_SHOWER: { ...dShower, status: "done" },
        },
        edges: {
          ...base.edges,
          depends_on: [
            ...base.edges.depends_on,
            { from_id: "T_QUOTE", to_id: "D_GUTTER" },
            { from_id: "S_BATH1", to_id: "T_QUOTE" },
          ],
        },
        reference_specs: [
          {
            id: "SPEC_BAD",
            entity_id: "S_BATH1",
            kind: "link",
            label: "Unsafe Link",
            value: "javascript:alert(1)",
            created_at: DEFAULT_NOW,
            updated_at: DEFAULT_NOW,
          },
        ],
      };

      const res = validateGraph(broken);
      expect(res.ok).toBe(false);
      if (res.ok) return;

      const codes = new Set(res.error.map((e) => e.code));
      expect(codes.has("INVALID_DATE")).toBe(true);
      expect(codes.has("INVALID_URL")).toBe(true);
      expect(codes.has("INVALID_EDGE_ENDPOINT")).toBe(true);
      expect(codes.has("FOREST_CYCLE")).toBe(true);
      expect(codes.has("G_PREC_CYCLE")).toBe(true);
      expect(codes.has("CONTAINMENT_INCONSISTENCY")).toBe(true);

      // Envelope validation also surfaces the graph validation failure cleanly
      const brokenEnvelope = createSnapshotEnvelope(broken, DEFAULT_NOW);
      const envRes = validateGraphSnapshotEnvelope(brokenEnvelope);
      expect(envRes.ok).toBe(false);
    });

    it("satisfies every docs/domain-model.md §7 assertion on T_QUOTE, T_INSTALL_SHOWER, D_GUTTER, G_PLAN_BATH, T_TICKET, and contacts", () => {
      const ctx = createTestContext(DEFAULT_NOW, "syn");
      let graph = createSyntheticDomainModelGraph();

      // Attach room specs to S_BATH1 and S_GARAGE to verify T_QUOTE inherited space specs
      const bathSpec = addReferenceSpec(
        graph,
        {
          id: "SPEC_BATH",
          entity_id: "S_BATH1",
          kind: "note",
          label: "Shower Niche Width",
          value: "90cm",
        },
        ctx,
      );
      expect(bathSpec.ok).toBe(true);
      if (!bathSpec.ok) return;
      graph = bathSpec.value.graph;

      const garageSpec = addReferenceSpec(
        graph,
        {
          id: "SPEC_GARAGE",
          entity_id: "S_GARAGE",
          kind: "note",
          label: "Skylight Opening",
          value: "120x80cm",
        },
        ctx,
      );
      expect(garageSpec.ok).toBe(true);
      if (!garageSpec.ok) return;
      graph = garageSpec.value.graph;

      const derivedRes = deriveGraphState(graph, DEFAULT_TODAY);
      expect(derivedRes.ok).toBe(true);
      if (!derivedRes.ok) return;
      const derived = derivedRes.value;

      // 1. T_QUOTE: unblocked, actionable_now, P1 inherited, blast_radius.total === 5, inherited specs from Bath 1 + Garage
      const tQuote = derived.tasks.T_QUOTE;
      expect(tQuote).toBeDefined();
      if (!tQuote) return;
      expect(tQuote.is_blocked).toBe(false);
      expect(tQuote.effective_priority).toBe("P1");
      expect(tQuote.blast_radius.total).toBe(5);
      expect(derived.queues.actionable_now).toContain("T_QUOTE");

      const inheritedSpecs = getTaskInheritedSpaceSpecs(graph, "T_QUOTE");
      expect(inheritedSpecs.ok).toBe(true);
      if (inheritedSpecs.ok) {
        const sources = inheritedSpecs.value.map((s) => ({
          space_id: s.space_id,
          source: s.source,
        }));
        expect(sources).toContainEqual({ space_id: "S_BATH1", source: "dependent_deliverable" });
        expect(sources).toContainEqual({ space_id: "S_GARAGE", source: "dependent_deliverable" });
      }

      // 2. T_INSTALL_SHOWER: inherits blocking from D_SHOWER (root blocker T_QUOTE), inherits P1
      const tInstall = derived.tasks.T_INSTALL_SHOWER;
      expect(tInstall).toBeDefined();
      if (!tInstall) return;
      expect(tInstall.is_blocked).toBe(true);
      expect(tInstall.blocking_reasons).toContainEqual({
        kind: "inherited_from_deliverable",
        deliverable_id: "D_SHOWER",
      });
      expect(tInstall.root_blockers.map((b) => b.node_id)).toContain("T_QUOTE");
      expect(tInstall.effective_priority).toBe("P1");

      // 3. D_GUTTER: transitively blocked by D_SKYLIGHT <- T_QUOTE
      const dGutter = derived.deliverables.D_GUTTER;
      expect(dGutter).toBeDefined();
      if (!dGutter) return;
      expect(dGutter.is_blocked).toBe(true);
      expect(dGutter.blocking_reasons).toContainEqual({
        kind: "depends_on",
        source_id: "D_SKYLIGHT",
      });
      expect(dGutter.root_blockers.map((b) => b.node_id)).toContain("T_QUOTE");

      // 4. G_PLAN_BATH: sub-gate of G_PLAN, rolls P2 up to G_PLAN, keeps G_PLAN locked, no sideways leak to sibling
      expect(derived.gates.G_PLAN_BATH?.effective_priority).toBe("P2");
      expect(derived.gates.G_PLAN?.effective_priority).toBe("P2");
      expect(derived.gates.G_PLAN?.locked_sub_gate_count).toBe(1);
      const bathPlanLineage = getNodeLineage(graph, derived, "G_PLAN_BATH");
      expect(bathPlanLineage.ok).toBe(true);
      if (bathPlanLineage.ok) {
        expect(bathPlanLineage.value.downstream_direct_dependent_ids).toEqual(["D_MIRROR"]);
      }

      const withSibling = createGate(
        graph,
        {
          id: "G_PLAN_KITCHEN",
          title: "Kitchen Plan",
          parent_id: "G_PLAN",
          priority: null,
        },
        ctx,
      );
      expect(withSibling.ok).toBe(true);
      if (withSibling.ok) {
        const sibDerived = deriveGraphState(withSibling.value.graph, DEFAULT_TODAY);
        expect(sibDerived.ok).toBe(true);
        if (sibDerived.ok) {
          expect(sibDerived.value.gates.G_PLAN?.effective_priority).toBe("P2");
          expect(sibDerived.value.gates.G_PLAN_KITCHEN?.effective_priority).toBe("P3");
        }
      }

      // Unlocking G_PLAN_BATH promotes G_PLAN to ready_to_complete_or_unlock
      const unlockBathPlan = transitionStatus(graph, "G_PLAN_BATH", "unlocked", ctx, DEFAULT_TODAY);
      expect(unlockBathPlan.ok).toBe(true);
      if (unlockBathPlan.ok) {
        expect(unlockBathPlan.value.promoted_ready_ids).toContain("G_PLAN");
      }

      // 5. T_TICKET: unblocked despite G_FIBER locked, delegates G_FIBER, inherits G_FIBER's P0 priority when G_FIBER blocks a P0 item
      const tTicket = derived.tasks.T_TICKET;
      expect(tTicket).toBeDefined();
      if (!tTicket) return;
      expect(tTicket.is_blocked).toBe(false);
      expect(derived.gates.G_FIBER?.is_delegated).toBe(true);

      const p0DelivRes = createDeliverable(
        graph,
        { id: "D_NETWORK", title: "Home Network", priority: "P0" },
        ctx,
      );
      expect(p0DelivRes.ok).toBe(true);
      if (p0DelivRes.ok) {
        const depRes = addDependency(p0DelivRes.value.graph, "D_NETWORK", "G_FIBER");
        expect(depRes.ok).toBe(true);
        if (depRes.ok) {
          const dNet = deriveGraphState(depRes.value.graph, DEFAULT_TODAY);
          expect(dNet.ok).toBe(true);
          if (dNet.ok) {
            expect(dNet.value.gates.G_FIBER?.effective_priority).toBe("P0");
            expect(dNet.value.tasks.T_TICKET?.effective_priority).toBe("P0");
          }
        }
      }

      // 6. Contacts: C_GLAZIER fallback via B_GLAZING; C_ARCH linked timeline persists across flipBallInCourt
      expect(derived.task_contact_fallbacks.T_QUOTE).toEqual({
        kind: "inherited_single_candidate",
        bundle_id: "B_GLAZING",
        contact_id: "C_GLAZIER",
      });

      const noteOnBundle = addTimelineNote(
        graph,
        "B_GLAZING",
        "Sent glazing measurements to Glazier A",
        ctx,
      );
      expect(noteOnBundle.ok).toBe(true);
      if (!noteOnBundle.ok) return;
      const flipArchGate = flipBallInCourt(noteOnBundle.value.graph, "G_PLAN_BATH", "me", ctx, {
        note: "Architect sent draft for review",
      });
      expect(flipArchGate.ok).toBe(true);
      if (!flipArchGate.ok) return;

      // Contact link persists after ball_in_court flip
      expect(flipArchGate.value.graph.edges.has_contact).toContainEqual({
        entity_id: "G_PLAN_BATH",
        contact_id: "C_ARCH",
        role: null,
      });

      const glazierTimeline = getContactAggregatedTimeline(
        flipArchGate.value.graph,
        "C_GLAZIER",
        "all_linked",
      );
      expect(glazierTimeline.ok).toBe(true);
      if (glazierTimeline.ok) {
        expect(glazierTimeline.value.some((e) => e.source_entity_id === "B_GLAZING")).toBe(true);
      }

      const archTimeline = getContactAggregatedTimeline(
        flipArchGate.value.graph,
        "C_ARCH",
        "all_linked",
      );
      expect(archTimeline.ok).toBe(true);
      if (archTimeline.ok) {
        expect(archTimeline.value.some((e) => e.source_entity_id === "G_PLAN_BATH")).toBe(true);
      }
    });
  });

  describe("full operational lifecycle script using only public barrel exports", () => {
    it("executes CRUD -> edges -> bulk wire -> discovery expansion -> simulators -> transitions -> ball flip -> delete -> snapshot round-trip", () => {
      const ctx = createTestContext(DEFAULT_NOW, "e2e");
      const unwrap = <T, E>(res: { ok: true; value: T } | { ok: false; error: E }): T => {
        if (!res.ok) {
          throw new Error(`Expected ok result, received error: ${JSON.stringify(res.error)}`);
        }
        return res.value;
      };

      let graph: CasaOpsGraph = createEmptyGraph();

      // 1. Entity CRUD & hierarchy
      graph = unwrap(createSpace(graph, { id: "S_HOME", title: "Main Floor" }, ctx)).graph;
      graph = unwrap(
        createSpace(graph, { id: "S_KITCHEN", title: "Kitchen", parent_id: "S_HOME" }, ctx),
      ).graph;
      graph = unwrap(createGate(graph, { id: "G_PERMIT", title: "City Permit" }, ctx)).graph;
      graph = unwrap(
        createGate(
          graph,
          { id: "G_ELEC_PERMIT", title: "Electrical Permit", unlock_date: "2026-04-20" },
          ctx,
        ),
      ).graph;
      graph = unwrap(setParent(graph, "G_ELEC_PERMIT", "G_PERMIT", ctx)).graph;
      graph = unwrap(
        createBundle(
          graph,
          { id: "B_KITCHEN", title: "Kitchen Electrical Bundle", kind: "vendor_quote" },
          ctx,
        ),
      ).graph;
      graph = unwrap(
        createContact(
          graph,
          { id: "C_ELEC", name: "Electrician A", role_or_trade: "Electrician" },
          ctx,
        ),
      ).graph;
      graph = unwrap(
        createDeliverable(
          graph,
          { id: "D_PANEL", title: "Upgraded Breaker Panel", priority: "P0" },
          ctx,
        ),
      ).graph;
      graph = unwrap(
        createDeliverable(
          graph,
          { id: "D_OUTLETS", title: "Kitchen GFCI Outlets", priority: "P1" },
          ctx,
        ),
      ).graph;
      graph = unwrap(
        createTask(
          graph,
          {
            id: "T_DISC_LOAD",
            title: "Assess Panel Load Capacity",
            execution_type: "discovery",
            priority: "P2",
          },
          ctx,
        ),
      ).graph;
      graph = unwrap(
        createTask(
          graph,
          {
            id: "T_FOLLOW_PERMIT",
            title: "Check Permit Portal",
            execution_type: "outreach",
            ball_in_court: "external",
            follow_up_date: "2026-04-18",
          },
          ctx,
        ),
      ).graph;
      graph = unwrap(
        updateTask(graph, "T_FOLLOW_PERMIT", { description: "Call city desk if pending" }, ctx),
      ).graph;

      // 2. Reference specs & timeline note
      graph = unwrap(
        addReferenceSpec(
          graph,
          {
            id: "SPEC_PANEL",
            entity_id: "S_KITCHEN",
            kind: "note",
            label: "Panel Amps",
            value: "200A",
          },
          ctx,
        ),
      ).graph;
      graph = unwrap(
        updateReferenceSpec(graph, "SPEC_PANEL", { value: "200A main service" }, ctx),
      ).graph;
      graph = unwrap(addTimelineNote(graph, "D_PANEL", "Initial panel inspection done", ctx)).graph;

      // 3. Edges & checkCandidateEdge
      graph = unwrap(addInSpace(graph, "D_PANEL", "S_KITCHEN")).graph;
      graph = unwrap(addInSpace(graph, "D_OUTLETS", "S_KITCHEN")).graph;
      graph = unwrap(addInBundle(graph, "D_PANEL", "B_KITCHEN")).graph;
      graph = unwrap(addInBundle(graph, "D_OUTLETS", "B_KITCHEN")).graph;
      graph = unwrap(addHasContact(graph, "B_KITCHEN", "C_ELEC", "candidate")).graph;
      graph = unwrap(updateBundleContactRole(graph, "B_KITCHEN", "C_ELEC", "selected")).graph;
      graph = unwrap(addHasContact(graph, "T_FOLLOW_PERMIT", "C_ELEC")).graph;
      graph = unwrap(addAdvances(graph, "T_FOLLOW_PERMIT", "G_ELEC_PERMIT")).graph;
      graph = unwrap(addDependency(graph, "D_OUTLETS", "T_DISC_LOAD")).graph;

      const candidateOk = checkCandidateEdge(graph, {
        type: "depends_on",
        from_id: "D_OUTLETS",
        to_id: "D_PANEL",
      });
      expect(candidateOk.allowed).toBe(true);

      // 4. Bulk wire gate to bundle preview + execute
      const bulkPreview = unwrap(previewBulkWireGateToBundle(graph, "G_ELEC_PERMIT", "B_KITCHEN"));
      const preCheckedIds = bulkPreview.pre_checked.map((item) => item.entity_id);
      expect(preCheckedIds).toEqual(["D_OUTLETS", "D_PANEL"]);

      const bulkWired = unwrap(
        bulkWireGateToBundle(graph, "G_ELEC_PERMIT", "B_KITCHEN", preCheckedIds, ctx),
      );
      expect(bulkWired.wired_ids).toEqual(["D_OUTLETS", "D_PANEL"]);
      graph = bulkWired.graph;

      // 5. Discovery expansion with close-out
      const expanded = unwrap(
        expandDiscoveryTask(
          graph,
          {
            discovery_task_id: "T_DISC_LOAD",
            items: [
              {
                kind: "deliverable",
                temp_key: "d_subpanel",
                id: "D_SUBPANEL",
                title: "Kitchen Subpanel",
                space_ids: ["S_KITCHEN"],
                wire_existing_dependent_deliverable_ids: ["D_OUTLETS"],
              },
              {
                kind: "task",
                temp_key: "t_wire_sub",
                id: "T_WIRE_SUB",
                title: "Wire Kitchen Subpanel",
                execution_type: "vendor",
                fulfills_temp_keys: ["d_subpanel"],
              },
            ],
            mark_discovery_done: true,
          },
          ctx,
          DEFAULT_TODAY,
        ),
      );
      expect(expanded.discovery_marked_done).toBe(true);
      expect(expanded.graph.tasks.T_DISC_LOAD?.status).toBe("done");
      graph = expanded.graph;

      // 6. Simulators (non-mutating)
      const deferralSim = unwrap(simulateDeferralImpact(graph, "D_PANEL", DEFAULT_TODAY));
      expect(deferralSim.has_active_impact).toBe(false);
      const cancelSim = unwrap(simulateCancellationImpact(graph, "D_SUBPANEL", DEFAULT_TODAY));
      expect(cancelSim.direct_dependents_remaining_blocked_ids).toContain("D_OUTLETS");

      // 7. Transitions: early unlock gate -> complete task -> reopen task -> cancel prerequisite + dismiss review
      const unlockElec = unwrap(
        transitionStatus(graph, "G_ELEC_PERMIT", "unlocked", ctx, DEFAULT_TODAY),
      );
      expect(unlockElec.open_advances_task_ids).toEqual(["T_FOLLOW_PERMIT"]);
      expect(unlockElec.promoted_ready_ids).toContain("G_PERMIT");
      graph = unlockElec.graph;

      // Complete T_WIRE_SUB -> D_SUBPANEL becomes ready -> complete D_SUBPANEL -> reopen T_WIRE_SUB auto-reopens D_SUBPANEL
      graph = unwrap(transitionStatus(graph, "T_WIRE_SUB", "done", ctx, DEFAULT_TODAY)).graph;
      graph = unwrap(transitionStatus(graph, "D_SUBPANEL", "done", ctx, DEFAULT_TODAY)).graph;
      const reopenRes = unwrap(transitionStatus(graph, "T_WIRE_SUB", "todo", ctx, DEFAULT_TODAY));
      expect(reopenRes.auto_reopened_ids).toEqual(["D_SUBPANEL"]);
      graph = reopenRes.graph;

      // Cancel D_SUBPANEL -> creates cancellation_review on D_OUTLETS -> dismiss it
      graph = unwrap(transitionStatus(graph, "D_SUBPANEL", "canceled", ctx, DEFAULT_TODAY)).graph;
      const outletReview = graph.cancellation_reviews.find((r) => r.dependent_id === "D_OUTLETS");
      expect(outletReview).toBeDefined();
      if (!outletReview) return;
      graph = unwrap(dismissCancellationReview(graph, outletReview.id, ctx)).graph;
      expect(graph.cancellation_reviews.find((r) => r.id === outletReview.id)?.dismissed_at).toBe(
        DEFAULT_NOW,
      );

      // 8. Flip ball in court (clears follow_up_date on external -> me flip, preserves HAS_CONTACT)
      graph = unwrap(
        flipBallInCourt(graph, "T_FOLLOW_PERMIT", "me", ctx, {
          note: "Permit approved online",
        }),
      ).graph;
      expect(graph.tasks.T_FOLLOW_PERMIT?.follow_up_date).toBeNull();
      expect(graph.edges.has_contact).toContainEqual({
        entity_id: "T_FOLLOW_PERMIT",
        contact_id: "C_ELEC",
        role: null,
      });

      // 9. Delete policy simulation & execution (reparent_to_parent on S_HOME -> S_KITCHEN becomes root)
      const deleteSim = unwrap(
        simulateDeleteImpact(graph, "S_HOME", { children_policy: "reparent_to_parent" }),
      );
      expect(deleteSim.reparented_child_ids).toEqual(["S_KITCHEN"]);
      graph = unwrap(
        deleteEntity(graph, "S_HOME", ctx, { children_policy: "reparent_to_parent" }),
      ).graph;
      expect(graph.spaces.S_HOME).toBeUndefined();
      expect(graph.spaces.S_KITCHEN?.parent_id).toBeNull();

      // Add a fulfilled task on D_PANEL and verify final full-graph & snapshot validation
      graph = unwrap(addFulfills(graph, "T_WIRE_SUB", "D_PANEL")).graph;
      expect(validateGraph(graph).ok).toBe(true);

      const finalEnvelope = createSnapshotEnvelope(graph, DEFAULT_NOW);
      expect(validateGraphSnapshotEnvelope(finalEnvelope).ok).toBe(true);
    });
  });
});

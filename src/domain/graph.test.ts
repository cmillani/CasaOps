import { describe, expect, it } from "vitest";
import {
  buildGraphIndex,
  compareIds,
  compareStringsDeterministic,
  createEmptyGraph,
  getCoreEntityTitle,
  getEntity,
  getEntityTitle,
  getEntityType,
  hasEntityId,
  isBlockableType,
  isDeliveryExecutionType,
  isResolvedNode,
  rankPriority,
  resolveAuxiliaryId,
  resolveNewEntityId,
} from "./graph";
import type { CasaOpsGraph, MutationContext } from "./types";

const NOW = "2026-04-15T12:00:00Z";

function makeSampleGraph(): CasaOpsGraph {
  return {
    spaces: {
      S1: {
        id: "S1",
        title: "Bath 1",
        description: "",
        parent_id: null,
        created_at: NOW,
        updated_at: NOW,
      },
      S2: {
        id: "S2",
        title: "Shower Area",
        description: "",
        parent_id: "S1",
        created_at: NOW,
        updated_at: NOW,
      },
    },
    gates: {
      G1: {
        id: "G1",
        title: "Plan",
        description: "",
        parent_id: null,
        status: "locked",
        unlock_date: null,
        ball_in_court: "me",
        follow_up_date: null,
        priority: null,
        created_at: NOW,
        updated_at: NOW,
      },
      G2: {
        id: "G2",
        title: "Sub Plan",
        description: "",
        parent_id: "G1",
        status: "unlocked",
        unlock_date: null,
        ball_in_court: "none",
        follow_up_date: null,
        priority: "P2",
        created_at: NOW,
        updated_at: NOW,
      },
    },
    deliverables: {
      D1: {
        id: "D1",
        title: "Shower Enclosure",
        description: "",
        status: "planned",
        priority: "P1",
        created_at: NOW,
        updated_at: NOW,
      },
      D2: {
        id: "D2",
        title: "Mirror",
        description: "",
        status: "done",
        priority: "P2",
        created_at: NOW,
        updated_at: NOW,
      },
    },
    tasks: {
      T1: {
        id: "T1",
        title: "Install Shower",
        description: "",
        parent_id: null,
        execution_type: "vendor",
        status: "todo",
        priority: "P1",
        ball_in_court: "me",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: NOW,
        updated_at: NOW,
      },
      T2: {
        id: "T2",
        title: "Measure",
        description: "",
        parent_id: "T1",
        execution_type: "diy",
        status: "canceled",
        priority: "P2",
        ball_in_court: "me",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: NOW,
        updated_at: NOW,
      },
    },
    bundles: {
      B1: {
        id: "B1",
        title: "Glazing Combo",
        description: "",
        kind: "vendor_quote",
        notes: "",
        created_at: NOW,
        updated_at: NOW,
      },
    },
    contacts: {
      C1: {
        id: "C1",
        name: "Glazier A",
        role_or_trade: "Glazier",
        phone: "",
        email: "",
        notes: "",
        created_at: NOW,
        updated_at: NOW,
      },
    },
    fixtures: {},
    edges: {
      depends_on: [{ from_id: "D1", to_id: "G1" }],
      fulfills: [{ task_id: "T1", deliverable_id: "D1" }],
      advances: [{ task_id: "T1", gate_id: "G1" }],
      in_space: [{ entity_id: "D1", space_id: "S1" }],
      in_bundle: [{ entity_id: "D1", bundle_id: "B1" }],
      has_contact: [{ entity_id: "B1", contact_id: "C1", role: "candidate" }],
      targets: [],
    },
    timeline: [],
    reference_specs: [],
    cancellation_reviews: [
      {
        id: "CR1",
        dependent_id: "D1",
        canceled_prerequisite_id: "T2",
        canceled_at: NOW,
        dismissed_at: null,
      },
      {
        id: "CR2",
        dependent_id: "D1",
        canceled_prerequisite_id: "T2",
        canceled_at: NOW,
        dismissed_at: NOW,
      },
    ],
    floor_plans: [],
    regions: [],
  };
}

describe("graph primitives and indexing", () => {
  it("creates an empty graph", () => {
    const empty = createEmptyGraph();
    expect(Object.keys(empty.spaces)).toHaveLength(0);
    expect(empty.edges.depends_on).toEqual([]);
    expect(empty.timeline).toEqual([]);
  });

  it("looks up entities, types, titles, and resolved state accurately", () => {
    const graph = makeSampleGraph();
    expect(getEntityType(graph, "S1")).toBe("space");
    expect(getEntityType(graph, "G1")).toBe("gate");
    expect(getEntityType(graph, "D1")).toBe("deliverable");
    expect(getEntityType(graph, "T1")).toBe("task");
    expect(getEntityType(graph, "B1")).toBe("bundle");
    expect(getEntityType(graph, "C1")).toBe("contact");
    expect(getEntityType(graph, "MISSING")).toBeNull();

    expect(getEntityTitle(graph, "C1")).toBe("Glazier A");
    expect(getEntityTitle(graph, "D1")).toBe("Shower Enclosure");
    expect(getEntityTitle(graph, "MISSING")).toBeNull();
    expect(hasEntityId(graph, "B1")).toBe(true);
    expect(hasEntityId(graph, "NOPE")).toBe(false);

    const contactLookup = getEntity(graph, "C1");
    expect(contactLookup).not.toBeNull();
    if (contactLookup !== null) {
      expect(getCoreEntityTitle(contactLookup.type, contactLookup.entity)).toBe("Glazier A");
    }
    const spaceLookup = getEntity(graph, "S1");
    expect(spaceLookup).not.toBeNull();
    if (spaceLookup !== null) {
      expect(getCoreEntityTitle(spaceLookup.type, spaceLookup.entity)).toBe("Bath 1");
    }

    expect(isBlockableType("gate")).toBe(true);
    expect(isBlockableType("deliverable")).toBe(true);
    expect(isBlockableType("task")).toBe(true);
    expect(isBlockableType("space")).toBe(false);

    expect(isResolvedNode(graph, "G1")).toBe(false);
    expect(isResolvedNode(graph, "G2")).toBe(true);
    expect(isResolvedNode(graph, "D1")).toBe(false);
    expect(isResolvedNode(graph, "D2")).toBe(true);
    expect(isResolvedNode(graph, "T1")).toBe(false);
    expect(isResolvedNode(graph, "T2")).toBe(true);
    expect(isResolvedNode(graph, "S1")).toBe(false);
  });

  it("ranks priorities, identifies delivery execution types, and compares strings deterministically", () => {
    expect(rankPriority("P0")).toBe(0);
    expect(rankPriority("P3")).toBe(3);
    expect(isDeliveryExecutionType("diy")).toBe(true);
    expect(isDeliveryExecutionType("purchase")).toBe(true);
    expect(isDeliveryExecutionType("vendor")).toBe(true);
    expect(isDeliveryExecutionType("outreach")).toBe(false);
    expect(isDeliveryExecutionType(null)).toBe(false);

    expect(compareIds("A", "B")).toBe(-1);
    expect(compareIds("A", "A")).toBe(0);
    expect(compareIds("B", "A")).toBe(1);

    expect(compareStringsDeterministic("alpha", "Beta")).toBeLessThan(0);
    expect(compareStringsDeterministic("Alpha", "alpha")).toBeLessThan(0);
    expect(compareStringsDeterministic("same", "same")).toBe(0);
  });

  it("resolves new entity and auxiliary IDs with validation and duplicate checks", () => {
    const graph = makeSampleGraph();
    let seq = 0;
    const ctx: MutationContext = { now: NOW, nextId: () => `GEN_${++seq}` };

    expect(resolveNewEntityId(graph, undefined, ctx)).toEqual({ ok: true, value: "GEN_1" });
    expect(resolveNewEntityId(graph, "  NEW_ID  ", ctx)).toEqual({ ok: true, value: "NEW_ID" });

    const missingGen = resolveNewEntityId(graph, undefined, { now: NOW });
    expect(missingGen.ok).toBe(false);
    if (!missingGen.ok) expect(missingGen.error.code).toBe("MISSING_ID_GENERATOR");

    const invalid = resolveNewEntityId(graph, "   ", ctx);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error.code).toBe("INVALID_ENTITY_ID");

    const dup = resolveNewEntityId(graph, "S1", ctx);
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error.code).toBe("DUPLICATE_ENTITY_ID");

    const reservedDup = resolveNewEntityId(graph, "R1", ctx, new Set(["R1"]));
    expect(reservedDup.ok).toBe(false);

    const existingAux = new Set(["AUX_1"]);
    expect(resolveAuxiliaryId(existingAux, undefined, ctx, "timeline")).toEqual({
      ok: true,
      value: "GEN_2",
    });
    expect(resolveAuxiliaryId(existingAux, "AUX_2", ctx, "timeline")).toEqual({
      ok: true,
      value: "AUX_2",
    });
    expect(resolveAuxiliaryId(existingAux, "AUX_1", ctx, "timeline").ok).toBe(false);
    expect(resolveAuxiliaryId(existingAux, "\n", ctx, "timeline").ok).toBe(false);
    expect(resolveAuxiliaryId(existingAux, undefined, { now: NOW }, "timeline").ok).toBe(false);
  });

  it("builds deterministic adjacency indices including only undismissed cancellation reviews", () => {
    const graph = makeSampleGraph();
    const index = buildGraphIndex(graph);

    expect(index.blockableIds).toEqual(["D1", "D2", "G1", "G2", "T1", "T2"]);
    expect(index.spaceChildren.get("S1")).toEqual(["S2"]);
    expect(index.gateChildren.get("G1")).toEqual(["G2"]);
    expect(index.taskChildren.get("T1")).toEqual(["T2"]);
    expect(index.dependsOnTargets.get("D1")).toEqual(["G1"]);
    expect(index.dependsOnDependents.get("G1")).toEqual(["D1"]);
    expect(index.fulfillsDeliverables.get("T1")).toEqual(["D1"]);
    expect(index.fulfillsTasks.get("D1")).toEqual(["T1"]);
    expect(index.advancesGates.get("T1")).toEqual(["G1"]);
    expect(index.advancesTasks.get("G1")).toEqual(["T1"]);
    expect(index.entitySpaces.get("D1")).toEqual(["S1"]);
    expect(index.spaceEntities.get("S1")).toEqual(["D1"]);
    expect(index.entityBundles.get("D1")).toEqual(["B1"]);
    expect(index.bundleEntities.get("B1")).toEqual(["D1"]);
    expect(index.entityContacts.get("B1")).toHaveLength(1);
    expect(index.contactEntities.get("C1")).toHaveLength(1);
    expect(index.activeCancellationReviewsByDependent.get("D1")?.map((r) => r.id)).toEqual(["CR1"]);
  });

  it("never resolves Object.prototype keys as entities and supports prototype-named own IDs safely", () => {
    const empty = createEmptyGraph();
    for (const protoKey of ["toString", "constructor", "valueOf", "__proto__"]) {
      expect(getEntity(empty, protoKey)).toBeNull();
      expect(hasEntityId(empty, protoKey)).toBe(false);
      expect(isResolvedNode(empty, protoKey)).toBe(false);
    }

    const tasks: Record<string, CasaOpsGraph["tasks"][string]> = {};
    Object.defineProperty(tasks, "toString", {
      value: {
        id: "toString",
        title: "Proto Named Task",
        description: "",
        parent_id: null,
        execution_type: "diy",
        status: "done",
        priority: "P1",
        ball_in_court: "me",
        follow_up_date: null,
        created_at: NOW,
        updated_at: NOW,
      },
      enumerable: true,
      writable: true,
      configurable: true,
    });
    const graphWithProtoTask: CasaOpsGraph = {
      ...empty,
      tasks,
    };

    const found = getEntity(graphWithProtoTask, "toString");
    expect(found?.type).toBe("task");
    expect(isResolvedNode(graphWithProtoTask, "toString")).toBe(true);
  });

  it("looks up Fixtures and indexes spaceFixtures, deliverableTargets, and fixtureTargetDeliverables", () => {
    const base = makeSampleGraph();
    const graph: CasaOpsGraph = {
      ...base,
      fixtures: {
        FX2: {
          id: "FX2",
          title: "Vanity",
          kind: "cabinetry",
          space_id: "S1",
          created_at: NOW,
          updated_at: NOW,
        },
        FX1: {
          id: "FX1",
          title: "Shower Valve",
          kind: "plumbing_fixture",
          space_id: "S1",
          created_at: NOW,
          updated_at: NOW,
        },
      },
      edges: {
        ...base.edges,
        targets: [
          { entity_id: "D1", fixture_id: "FX2" },
          { entity_id: "D1", fixture_id: "FX1" },
        ],
      },
    };

    expect(getEntity(graph, "FX1")).toEqual({ type: "fixture", entity: graph.fixtures.FX1 });
    expect(getEntityType(graph, "FX1")).toBe("fixture");
    expect(getEntityTitle(graph, "FX1")).toBe("Shower Valve");
    expect(isResolvedNode(graph, "FX1")).toBe(false);

    const index = buildGraphIndex(graph);
    expect(index.entityTypeById.get("FX1")).toBe("fixture");
    expect(index.spaceFixtures.get("S1")).toEqual(["FX1", "FX2"]);
    expect(index.deliverableTargets.get("D1")).toEqual(["FX1", "FX2"]);
    expect(index.fixtureTargetDeliverables.get("FX1")).toEqual(["D1"]);
  });
});

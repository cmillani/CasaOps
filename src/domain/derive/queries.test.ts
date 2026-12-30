import { describe, expect, it } from "vitest";
import { buildGraphIndex, createEmptyGraph } from "../graph";
import type {
  Bundle,
  CasaOpsGraph,
  Contact,
  Deliverable,
  Gate,
  ReferenceSpec,
  Space,
  Task,
  TimelineEntry,
} from "../types";
import {
  computeAllTaskContactFallbacks,
  computeTaskContactFallback,
  getContactAggregatedTimeline,
  getTaskInheritedSpaceSpecs,
} from "./queries";

const T0 = "2026-05-01T10:00:00Z";

function makeSpace(id: string, title: string, parentId: string | null = null): Space {
  return {
    id,
    title,
    description: "",
    parent_id: parentId,
    created_at: T0,
    updated_at: T0,
  };
}

function makeGate(id: string, title: string): Gate {
  return {
    id,
    title,
    description: "",
    parent_id: null,
    status: "locked",
    unlock_date: null,
    ball_in_court: "external",
    follow_up_date: null,
    priority: "P1",
    created_at: T0,
    updated_at: T0,
  };
}

function makeDeliverable(
  id: string,
  title: string,
  status: Deliverable["status"] = "planned",
): Deliverable {
  return {
    id,
    title,
    description: "",
    status,
    priority: "P1",
    created_at: T0,
    updated_at: T0,
  };
}

function makeTask(id: string, title: string, parentId: string | null = null): Task {
  return {
    id,
    title,
    description: "",
    parent_id: parentId,
    execution_type: "vendor",
    status: "todo",
    priority: "P2",
    ball_in_court: "me",
    follow_up_date: null,
    scheduled_date: null,
    recurrence: null,
    created_at: T0,
    updated_at: T0,
  };
}

function makeBundle(id: string, title: string): Bundle {
  return {
    id,
    title,
    description: "",
    kind: "vendor_quote",
    notes: "",
    created_at: T0,
    updated_at: T0,
  };
}

function makeContact(id: string, name: string): Contact {
  return {
    id,
    name,
    role_or_trade: "Contractor",
    phone: "",
    email: "",
    notes: "",
    created_at: T0,
    updated_at: T0,
  };
}

function makeSpec(
  id: string,
  entityId: string,
  label: string,
  value = "spec value",
): ReferenceSpec {
  return {
    id,
    entity_id: entityId,
    kind: "note",
    label,
    value,
    created_at: T0,
    updated_at: T0,
  };
}

function makeNote(id: string, entityId: string, createdAt: string, text: string): TimelineEntry {
  return {
    id,
    entity_id: entityId,
    created_at: createdAt,
    kind: "note",
    text,
  };
}

function makeSystemEntry(id: string, entityId: string, createdAt: string): TimelineEntry {
  return {
    id,
    entity_id: entityId,
    created_at: createdAt,
    kind: "system",
    event: {
      type: "ball_in_court_flipped",
      from_owner: "me",
      to_owner: "external",
    },
  };
}

describe("computeTaskContactFallback & computeAllTaskContactFallbacks", () => {
  it("returns direct sorted deduplicated contact IDs when task has direct HAS_CONTACT edges", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      tasks: { T1: makeTask("T1", "Call glazier") },
      bundles: { B1: makeBundle("B1", "Glazing Quote") },
      contacts: {
        C1: makeContact("C1", "Alpha Glass"),
        C2: makeContact("C2", "Beta Glass"),
        C3: makeContact("C3", "Gamma Glass"),
      },
      edges: {
        ...createEmptyGraph().edges,
        in_bundle: [{ entity_id: "T1", bundle_id: "B1" }],
        has_contact: [
          { entity_id: "T1", contact_id: "C2", role: null },
          { entity_id: "T1", contact_id: "C1", role: null },
          { entity_id: "T1", contact_id: "C2", role: null },
          { entity_id: "B1", contact_id: "C3", role: "selected" },
        ],
      },
    };
    const index = buildGraphIndex(graph);

    expect(computeTaskContactFallback(graph, index, "T1")).toEqual({
      kind: "direct",
      contact_ids: ["C1", "C2"],
    });
  });

  it("inherits selected contacts from direct task bundles and promotes mixed selected/candidate contacts", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      tasks: { T1: makeTask("T1", "Schedule installation") },
      bundles: {
        B1: makeBundle("B1", "Bundle One"),
        B2: makeBundle("B2", "Bundle Two"),
        B3: makeBundle("B3", "Bundle Three"),
      },
      contacts: {
        C1: makeContact("C1", "Vendor One"),
        C2: makeContact("C2", "Vendor Two"),
        C3: makeContact("C3", "Vendor Three"),
        C4: makeContact("C4", "Rejected Vendor"),
      },
      edges: {
        ...createEmptyGraph().edges,
        in_bundle: [
          { entity_id: "T1", bundle_id: "B3" },
          { entity_id: "T1", bundle_id: "B1" },
          { entity_id: "T1", bundle_id: "B2" },
        ],
        has_contact: [
          // C1 is candidate in B1, selected in B2 -> selected, only B2 contributes selected
          { entity_id: "B1", contact_id: "C1", role: "candidate" },
          { entity_id: "B2", contact_id: "C1", role: "selected" },
          // C2 is selected in B3
          { entity_id: "B3", contact_id: "C2", role: "selected" },
          // C3 is candidate in B1 (ignored once selected exists; B1 not in bundle_ids)
          { entity_id: "B1", contact_id: "C3", role: "candidate" },
          // C4 is rejected in B2 (always ignored)
          { entity_id: "B2", contact_id: "C4", role: "rejected" },
        ],
      },
    };
    const index = buildGraphIndex(graph);

    expect(computeTaskContactFallback(graph, index, "T1")).toEqual({
      kind: "inherited_selected",
      contact_ids: ["C1", "C2"],
      bundle_ids: ["B2", "B3"],
    });
  });

  it("returns inherited_single_candidate with earliest sorted bundle_id when 1 candidate/untagged contact spans bundles", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      tasks: {
        T1: makeTask("T1", "Follow up quote"),
        T2: makeTask("T2", "Untagged bundle vendor"),
      },
      bundles: {
        B1: makeBundle("B1", "First Bundle"),
        B2: makeBundle("B2", "Second Bundle"),
        B3: makeBundle("B3", "Third Bundle"),
      },
      contacts: {
        C1: makeContact("C1", "Solo Candidate"),
        C2: makeContact("C2", "Rejected Candidate"),
        C3: makeContact("C3", "Untagged Vendor"),
      },
      edges: {
        ...createEmptyGraph().edges,
        in_bundle: [
          { entity_id: "T1", bundle_id: "B2" },
          { entity_id: "T1", bundle_id: "B1" },
          { entity_id: "T2", bundle_id: "B3" },
        ],
        has_contact: [
          { entity_id: "B2", contact_id: "C1", role: "candidate" },
          { entity_id: "B1", contact_id: "C1", role: "candidate" },
          { entity_id: "B1", contact_id: "C2", role: "rejected" },
          { entity_id: "B3", contact_id: "C3", role: null },
        ],
      },
    };
    const index = buildGraphIndex(graph);

    expect(computeTaskContactFallback(graph, index, "T1")).toEqual({
      kind: "inherited_single_candidate",
      contact_id: "C1",
      bundle_id: "B1",
    });
    expect(computeTaskContactFallback(graph, index, "T2")).toEqual({
      kind: "inherited_single_candidate",
      contact_id: "C3",
      bundle_id: "B3",
    });
  });

  it("returns multiple_candidates when 2+ distinct candidate/untagged contacts exist and ignores rejected", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      tasks: { T1: makeTask("T1", "Compare quotes") },
      bundles: {
        B1: makeBundle("B1", "Bundle A"),
        B2: makeBundle("B2", "Bundle B"),
      },
      contacts: {
        C1: makeContact("C1", "Vendor A"),
        C2: makeContact("C2", "Vendor B"),
        C3: makeContact("C3", "Rejected Vendor"),
      },
      edges: {
        ...createEmptyGraph().edges,
        in_bundle: [
          { entity_id: "T1", bundle_id: "B2" },
          { entity_id: "T1", bundle_id: "B1" },
        ],
        has_contact: [
          { entity_id: "B2", contact_id: "C2", role: null },
          { entity_id: "B1", contact_id: "C1", role: "candidate" },
          { entity_id: "B1", contact_id: "C3", role: "rejected" },
        ],
      },
    };
    const index = buildGraphIndex(graph);

    expect(computeTaskContactFallback(graph, index, "T1")).toEqual({
      kind: "multiple_candidates",
      candidate_count: 2,
      contact_ids: ["C1", "C2"],
      bundle_ids: ["B1", "B2"],
    });
  });

  it("falls through to Task -> FULFILLS -> Deliverable -> IN_BUNDLE when direct bundles yield no non-rejected contacts", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      deliverables: {
        D1: makeDeliverable("D1", "Shower Enclosure"),
        D2: makeDeliverable("D2", "Vanity Mirror"),
      },
      tasks: {
        T1: makeTask("T1", "Install enclosure"),
        T2: makeTask("T2", "Measure mirror"),
      },
      bundles: {
        B_DIRECT_REJ: makeBundle("B_DIRECT_REJ", "Direct Rejected Only"),
        B_DELIV_1: makeBundle("B_DELIV_1", "Deliverable Bundle 1"),
        B_DELIV_2: makeBundle("B_DELIV_2", "Deliverable Bundle 2"),
      },
      contacts: {
        C_REJ: makeContact("C_REJ", "Rejected Vendor"),
        C_SEL: makeContact("C_SEL", "Selected Glazier"),
        C_CAND: makeContact("C_CAND", "Candidate Glazier"),
      },
      edges: {
        ...createEmptyGraph().edges,
        fulfills: [
          { task_id: "T1", deliverable_id: "D1" },
          { task_id: "T2", deliverable_id: "D2" },
        ],
        in_bundle: [
          // T1 is directly in a bundle with ONLY rejected contacts -> must fall through to D1's bundle
          { entity_id: "T1", bundle_id: "B_DIRECT_REJ" },
          { entity_id: "D1", bundle_id: "B_DELIV_1" },
          // T2 has a direct candidate bundle -> must NOT fall through to D2's selected bundle
          { entity_id: "T2", bundle_id: "B_DELIV_2" },
          { entity_id: "D2", bundle_id: "B_DELIV_1" },
        ],
        has_contact: [
          { entity_id: "B_DIRECT_REJ", contact_id: "C_REJ", role: "rejected" },
          { entity_id: "B_DELIV_1", contact_id: "C_SEL", role: "selected" },
          { entity_id: "B_DELIV_2", contact_id: "C_CAND", role: "candidate" },
        ],
      },
    };
    const index = buildGraphIndex(graph);

    expect(computeTaskContactFallback(graph, index, "T1")).toEqual({
      kind: "inherited_selected",
      contact_ids: ["C_SEL"],
      bundle_ids: ["B_DELIV_1"],
    });
    expect(computeTaskContactFallback(graph, index, "T2")).toEqual({
      kind: "inherited_single_candidate",
      contact_id: "C_CAND",
      bundle_id: "B_DELIV_2",
    });
  });

  it("returns none when task is missing or has no direct/inherited non-rejected contacts, and computes all tasks", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      deliverables: { D1: makeDeliverable("D1", "Deck") },
      tasks: {
        T1: makeTask("T1", "Isolated task"),
        T2: makeTask("T2", "Only rejected via deliverable"),
        T3: makeTask("T3", "Direct contact task"),
      },
      bundles: { B1: makeBundle("B1", "Rejected Bundle") },
      contacts: {
        C1: makeContact("C1", "Rejected"),
        C2: makeContact("C2", "Direct"),
      },
      edges: {
        ...createEmptyGraph().edges,
        fulfills: [{ task_id: "T2", deliverable_id: "D1" }],
        in_bundle: [{ entity_id: "D1", bundle_id: "B1" }],
        has_contact: [
          { entity_id: "B1", contact_id: "C1", role: "rejected" },
          { entity_id: "T3", contact_id: "C2", role: null },
        ],
      },
    };
    const index = buildGraphIndex(graph);

    expect(computeTaskContactFallback(graph, index, "T_MISSING")).toEqual({ kind: "none" });
    expect(computeAllTaskContactFallbacks(graph, index)).toEqual({
      T1: { kind: "none" },
      T2: { kind: "none" },
      T3: { kind: "direct", contact_ids: ["C2"] },
    });
  });
});

describe("getContactAggregatedTimeline", () => {
  it("returns ENTITY_NOT_FOUND when contact does not exist", () => {
    const graph = createEmptyGraph();
    const res = getContactAggregatedTimeline(graph, "C_MISSING", "all_linked");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("ENTITY_NOT_FOUND");
      expect(res.error.entity_id).toBe("C_MISSING");
    }
  });

  it("returns only direct contact entries in direct_only mode", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      contacts: { C1: makeContact("C1", "Alex Electrician") },
      tasks: { T1: makeTask("T1", "Rewire panel") },
      edges: {
        ...createEmptyGraph().edges,
        has_contact: [{ entity_id: "T1", contact_id: "C1", role: null }],
      },
      timeline: [
        makeNote("TL1", "C1", "2026-05-01T10:00:00Z", "Initial call"),
        makeNote("TL2", "T1", "2026-05-02T10:00:00Z", "Sent breaker diagram"),
        makeNote("TL3", "C1", "2026-05-03T10:00:00Z", "Confirmed hourly rate"),
      ],
    };

    const res = getContactAggregatedTimeline(graph, "C1", "direct_only");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.map((item) => item.entry.id)).toEqual(["TL3", "TL1"]);
      expect(res.value).toEqual([
        {
          entry: graph.timeline[2],
          source_entity_id: "C1",
          source_entity_type: "contact",
          source_entity_title: "Alex Electrician",
          is_direct: true,
        },
        {
          entry: graph.timeline[0],
          source_entity_id: "C1",
          source_entity_type: "contact",
          source_entity_title: "Alex Electrician",
          is_direct: true,
        },
      ]);
    }
  });

  it("aggregates direct contact + directly linked task/gate/bundle entries in all_linked mode, excluding rejected bundles and bundle-inherited tasks", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      contacts: {
        C1: makeContact("C1", "North Glazing"),
        C2: makeContact("C2", "Other Vendor"),
      },
      tasks: {
        T_DIRECT: makeTask("T_DIRECT", "Site visit measurement"),
        T_INHERITED: makeTask("T_INHERITED", "Bundle-only task without direct contact"),
      },
      gates: {
        G_DIRECT: makeGate("G_DIRECT", "Permit Approval"),
      },
      bundles: {
        B_SELECTED: makeBundle("B_SELECTED", "Glazing Quote Bundle"),
        B_CANDIDATE: makeBundle("B_CANDIDATE", "Patio Glass Bundle"),
        B_REJECTED: makeBundle("B_REJECTED", "Rejected Bundle"),
      },
      edges: {
        ...createEmptyGraph().edges,
        in_bundle: [{ entity_id: "T_INHERITED", bundle_id: "B_SELECTED" }],
        has_contact: [
          { entity_id: "T_DIRECT", contact_id: "C1", role: null },
          { entity_id: "G_DIRECT", contact_id: "C1", role: null },
          { entity_id: "B_SELECTED", contact_id: "C1", role: "selected" },
          { entity_id: "B_CANDIDATE", contact_id: "C1", role: "candidate" },
          { entity_id: "B_REJECTED", contact_id: "C1", role: "rejected" },
          { entity_id: "T_INHERITED", contact_id: "C2", role: null },
        ],
      },
      timeline: [
        makeNote("TL_C1", "C1", "2026-05-01T08:00:00Z", "Contact note"),
        makeNote("TL_TASK", "T_DIRECT", "2026-05-01T09:00:00Z", "Task note"),
        makeNote("TL_GATE", "G_DIRECT", "2026-05-01T10:00:00Z", "Gate note"),
        makeNote("TL_B_SEL", "B_SELECTED", "2026-05-01T11:00:00Z", "Selected bundle note"),
        makeNote("TL_B_CAND", "B_CANDIDATE", "2026-05-01T12:00:00Z", "Candidate bundle note"),
        makeNote("TL_B_REJ", "B_REJECTED", "2026-05-01T13:00:00Z", "Rejected bundle note"),
        makeNote("TL_INHERITED", "T_INHERITED", "2026-05-01T14:00:00Z", "Must not appear"),
        makeNote("TL_OTHER", "C2", "2026-05-01T15:00:00Z", "Other contact note"),
      ],
    };

    const res = getContactAggregatedTimeline(graph, "C1", "all_linked");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(
        res.value.map((item) => ({
          id: item.entry.id,
          source_entity_id: item.source_entity_id,
          source_entity_type: item.source_entity_type,
          source_entity_title: item.source_entity_title,
          is_direct: item.is_direct,
        })),
      ).toEqual([
        {
          id: "TL_B_CAND",
          source_entity_id: "B_CANDIDATE",
          source_entity_type: "bundle",
          source_entity_title: "Patio Glass Bundle",
          is_direct: false,
        },
        {
          id: "TL_B_SEL",
          source_entity_id: "B_SELECTED",
          source_entity_type: "bundle",
          source_entity_title: "Glazing Quote Bundle",
          is_direct: false,
        },
        {
          id: "TL_GATE",
          source_entity_id: "G_DIRECT",
          source_entity_type: "gate",
          source_entity_title: "Permit Approval",
          is_direct: false,
        },
        {
          id: "TL_TASK",
          source_entity_id: "T_DIRECT",
          source_entity_type: "task",
          source_entity_title: "Site visit measurement",
          is_direct: false,
        },
        {
          id: "TL_C1",
          source_entity_id: "C1",
          source_entity_type: "contact",
          source_entity_title: "North Glazing",
          is_direct: true,
        },
      ]);
    }
  });

  it("sorts descending by UTC epoch across timezone offsets and tie-breaks by reverse insertion index", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      contacts: { C1: makeContact("C1", "Plumber") },
      tasks: { T1: makeTask("T1", "Inspect valve") },
      edges: {
        ...createEmptyGraph().edges,
        has_contact: [{ entity_id: "T1", contact_id: "C1", role: null }],
      },
      timeline: [
        // Index 0: 10:00Z (system event)
        makeSystemEntry("TL_SYS_0", "T1", "2026-05-01T10:00:00Z"),
        // Index 1: 10:00Z via +02:00 offset (companion note -> must appear BEFORE TL_SYS_0)
        makeNote("TL_NOTE_1", "T1", "2026-05-01T12:00:00+02:00", "Companion note"),
        // Index 2: 09:00-03:00 = 12:00Z (newest in UTC!)
        makeNote("TL_UTC_NEWEST", "C1", "2026-05-01T09:00:00-03:00", "Newest UTC"),
        // Index 3: 11:00Z (between 12:00Z and 10:00Z)
        makeNote("TL_MID", "C1", "2026-05-01T11:00:00Z", "Middle UTC"),
        // Index 4: 10:00Z (highest insertion index among 10:00Z entries -> appears first of the 10:00Z tie)
        makeNote("TL_NOTE_4", "C1", "2026-05-01T10:00:00Z", "Later inserted same timestamp"),
      ],
    };

    const res = getContactAggregatedTimeline(graph, "C1", "all_linked");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.map((item) => item.entry.id)).toEqual([
        "TL_UTC_NEWEST",
        "TL_MID",
        "TL_NOTE_4",
        "TL_NOTE_1",
        "TL_SYS_0",
      ]);
    }
  });
});

describe("getTaskInheritedSpaceSpecs", () => {
  it("returns ENTITY_NOT_FOUND when task does not exist", () => {
    const res = getTaskInheritedSpaceSpecs(createEmptyGraph(), "T_MISSING");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("ENTITY_NOT_FOUND");
      expect(res.error.entity_id).toBe("T_MISSING");
    }
  });

  it("resolves tiers 1-4 in priority order, deduplicates keeping highest-priority source, and skips tier 5 when tiers 1-3 are non-empty", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      spaces: {
        S_PARENT_SPACE: makeSpace("S_PARENT_SPACE", "Second Floor", null),
        S_DIRECT: makeSpace("S_DIRECT", "Bath 1", "S_PARENT_SPACE"),
        S_ANCESTOR: makeSpace("S_ANCESTOR", "Hallway"),
        S_FULFILLED: makeSpace("S_FULFILLED", "Kitchen"),
        S_DEPENDENT: makeSpace("S_DEPENDENT", "Garage"),
        S_BUNDLE_ONLY: makeSpace("S_BUNDLE_ONLY", "Patio"),
      },
      deliverables: {
        D_FULFILLED: makeDeliverable("D_FULFILLED", "Kitchen Sink", "done"),
        D_FULFILLED_CANCELED: makeDeliverable("D_FULFILLED_CANCELED", "Canceled Sink", "canceled"),
        D_DEPENDENT: makeDeliverable("D_DEPENDENT", "Garage Drain", "planned"),
        D_DEPENDENT_CANCELED: makeDeliverable("D_DEPENDENT_CANCELED", "Old Drain", "canceled"),
        D_BUNDLE: makeDeliverable("D_BUNDLE", "Patio Faucet", "planned"),
      },
      tasks: {
        T_GRAND: makeTask("T_GRAND", "Grandparent Task", null),
        T_PARENT: makeTask("T_PARENT", "Parent Task", "T_GRAND"),
        T_TARGET: makeTask("T_TARGET", "Install Valves", "T_PARENT"),
        T_DEP_TASK: makeTask("T_DEP_TASK", "Dependent Task (not a deliverable)"),
      },
      bundles: {
        B1: makeBundle("B1", "Plumbing Combo"),
      },
      edges: {
        ...createEmptyGraph().edges,
        in_space: [
          // Tier 1: direct space (child of S_PARENT_SPACE; must NOT walk up to S_PARENT_SPACE)
          { entity_id: "T_TARGET", space_id: "S_DIRECT" },
          // Tier 2: parent & grandparent task (also overlaps S_DIRECT to test dedup!)
          { entity_id: "T_PARENT", space_id: "S_DIRECT" },
          { entity_id: "T_GRAND", space_id: "S_ANCESTOR" },
          // Tier 3: fulfilled deliverable (also overlaps S_ANCESTOR to test dedup!)
          { entity_id: "D_FULFILLED", space_id: "S_FULFILLED" },
          { entity_id: "D_FULFILLED", space_id: "S_ANCESTOR" },
          { entity_id: "D_FULFILLED_CANCELED", space_id: "S_BUNDLE_ONLY" },
          // Tier 4: dependent deliverable (D --DEPENDS_ON--> T_TARGET)
          { entity_id: "D_DEPENDENT", space_id: "S_DEPENDENT" },
          { entity_id: "D_DEPENDENT_CANCELED", space_id: "S_BUNDLE_ONLY" },
          // Dependent task's space must be ignored (Tier 4 is Deliverables only)
          { entity_id: "T_DEP_TASK", space_id: "S_BUNDLE_ONLY" },
          // Tier 5: bundle deliverable (must be skipped since tiers 1-3 yielded spaces!)
          { entity_id: "D_BUNDLE", space_id: "S_BUNDLE_ONLY" },
        ],
        fulfills: [
          { task_id: "T_TARGET", deliverable_id: "D_FULFILLED" },
          { task_id: "T_TARGET", deliverable_id: "D_FULFILLED_CANCELED" },
        ],
        depends_on: [
          { from_id: "D_DEPENDENT", to_id: "T_TARGET" },
          { from_id: "D_DEPENDENT_CANCELED", to_id: "T_TARGET" },
          { from_id: "T_DEP_TASK", to_id: "T_TARGET" },
          // Reverse direction (T_TARGET depends on D_BUNDLE) must NOT count as Tier 4
          { from_id: "T_TARGET", to_id: "D_BUNDLE" },
        ],
        in_bundle: [
          { entity_id: "T_TARGET", bundle_id: "B1" },
          { entity_id: "D_BUNDLE", bundle_id: "B1" },
        ],
      },
      reference_specs: [
        makeSpec("RS_PARENT_FLOOR", "S_PARENT_SPACE", "Must NOT be walked upward"),
        makeSpec("RS_DEP", "S_DEPENDENT", "Garage Pipe Spec"),
        makeSpec("RS_DIRECT_1", "S_DIRECT", "Bath Width"),
        makeSpec("RS_ANC", "S_ANCESTOR", "Hallway Clearance"),
        makeSpec("RS_DIRECT_2", "S_DIRECT", "Bath Height"),
        makeSpec("RS_FULF", "S_FULFILLED", "Kitchen Cutout"),
        makeSpec("RS_BUNDLE", "S_BUNDLE_ONLY", "Patio Spec Must Be Skipped"),
        makeSpec("RS_TASK_OWN", "T_TARGET", "Task-owned spec ignored"),
      ],
    };

    const res = getTaskInheritedSpaceSpecs(graph, "T_TARGET");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(
        res.value.map((item) => ({
          space_id: item.space_id,
          space_title: item.space_title,
          source: item.source,
          spec_id: item.spec.id,
        })),
      ).toEqual([
        {
          space_id: "S_DIRECT",
          space_title: "Bath 1",
          source: "direct_space",
          spec_id: "RS_DIRECT_1",
        },
        {
          space_id: "S_DIRECT",
          space_title: "Bath 1",
          source: "direct_space",
          spec_id: "RS_DIRECT_2",
        },
        {
          space_id: "S_ANCESTOR",
          space_title: "Hallway",
          source: "parent_task",
          spec_id: "RS_ANC",
        },
        {
          space_id: "S_FULFILLED",
          space_title: "Kitchen",
          source: "fulfilled_deliverable",
          spec_id: "RS_FULF",
        },
        {
          space_id: "S_DEPENDENT",
          space_title: "Garage",
          source: "dependent_deliverable",
          spec_id: "RS_DEP",
        },
      ]);
    }
  });

  it("evaluates tier 5 (bundle_deliverable) when tiers 1-3 yield 0 spaces, even if tier 4 yields spaces or fulfilled deliverable is canceled", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      spaces: {
        S1: makeSpace("S1", "Bath 1"),
        S2: makeSpace("S2", "Garage"),
        S3: makeSpace("S3", "Attic"),
        S4: makeSpace("S4", "Laundry"),
      },
      deliverables: {
        D_CANCELED_FULF: makeDeliverable("D_CANCELED_FULF", "Canceled Bath", "canceled"),
        D_DEP: makeDeliverable("D_DEP", "Bath Enclosure", "planned"),
        D_BUNDLE_ACTIVE: makeDeliverable("D_BUNDLE_ACTIVE", "Garage Window", "deferred"),
        D_BUNDLE_CANCELED: makeDeliverable("D_BUNDLE_CANCELED", "Attic Vent", "canceled"),
      },
      tasks: {
        T_QUOTE: makeTask("T_QUOTE", "Request Glazing Quotes"),
        T_CO_MEMBER: makeTask("T_CO_MEMBER", "Co-member task"),
      },
      bundles: {
        B1: makeBundle("B1", "Glazing Quote Bundle"),
      },
      edges: {
        ...createEmptyGraph().edges,
        fulfills: [{ task_id: "T_QUOTE", deliverable_id: "D_CANCELED_FULF" }],
        depends_on: [{ from_id: "D_DEP", to_id: "T_QUOTE" }],
        in_bundle: [
          { entity_id: "T_QUOTE", bundle_id: "B1" },
          { entity_id: "D_DEP", bundle_id: "B1" }, // overlaps tier 4 -> keeps dependent_deliverable
          { entity_id: "D_BUNDLE_ACTIVE", bundle_id: "B1" },
          { entity_id: "D_BUNDLE_CANCELED", bundle_id: "B1" },
          { entity_id: "T_CO_MEMBER", bundle_id: "B1" },
        ],
        in_space: [
          { entity_id: "D_CANCELED_FULF", space_id: "S3" },
          { entity_id: "D_DEP", space_id: "S1" },
          { entity_id: "D_BUNDLE_ACTIVE", space_id: "S2" },
          { entity_id: "D_BUNDLE_CANCELED", space_id: "S3" },
          { entity_id: "T_CO_MEMBER", space_id: "S4" },
        ],
      },
      reference_specs: [
        makeSpec("RS1", "S1", "Bath Glass Opening"),
        makeSpec("RS2", "S2", "Garage Window Opening"),
        makeSpec("RS3", "S3", "Attic Opening"),
        makeSpec("RS4", "S4", "Laundry Opening"),
      ],
    };

    const res = getTaskInheritedSpaceSpecs(graph, "T_QUOTE");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(
        res.value.map((item) => ({
          space_id: item.space_id,
          source: item.source,
          spec_id: item.spec.id,
        })),
      ).toEqual([
        { space_id: "S1", source: "dependent_deliverable", spec_id: "RS1" },
        { space_id: "S2", source: "bundle_deliverable", spec_id: "RS2" },
      ]);
    }
  });

  it("blocks tier 5 when tier 1-3 resolves a space even if that space has 0 reference specs", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      spaces: {
        S_EMPTY: makeSpace("S_EMPTY", "Bath 2 (no specs yet)"),
        S_OTHER: makeSpace("S_OTHER", "Garage"),
      },
      deliverables: {
        D_OTHER: makeDeliverable("D_OTHER", "Garage Door"),
      },
      tasks: {
        T1: makeTask("T1", "Room-specific Bath 2 task"),
      },
      bundles: {
        B1: makeBundle("B1", "Multi-room Bundle"),
      },
      edges: {
        ...createEmptyGraph().edges,
        in_space: [
          { entity_id: "T1", space_id: "S_EMPTY" },
          { entity_id: "D_OTHER", space_id: "S_OTHER" },
        ],
        in_bundle: [
          { entity_id: "T1", bundle_id: "B1" },
          { entity_id: "D_OTHER", bundle_id: "B1" },
        ],
      },
      reference_specs: [makeSpec("RS_OTHER", "S_OTHER", "Garage Spec")],
    };

    const res = getTaskInheritedSpaceSpecs(graph, "T1");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toEqual([]);
    }
  });

  it("sorts spaces deterministically by tier -> title -> space_id and guards against cyclic parent_id", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      spaces: {
        S_Z: makeSpace("S_Z", "beta Room"),
        S_A: makeSpace("S_A", "Alpha Room"),
        S_B2: makeSpace("S_B2", "Alpha Room"),
        S_B1: makeSpace("S_B1", "Alpha Room"),
      },
      tasks: {
        // Deliberately cyclic parent_id to verify visited guard terminates cleanly
        T1: makeTask("T1", "Child", "T2"),
        T2: makeTask("T2", "Parent", "T1"),
      },
      edges: {
        ...createEmptyGraph().edges,
        in_space: [
          { entity_id: "T1", space_id: "S_Z" },
          { entity_id: "T1", space_id: "S_B2" },
          { entity_id: "T1", space_id: "S_B1" },
          { entity_id: "T2", space_id: "S_A" },
        ],
      },
      reference_specs: [
        makeSpec("RS_Z", "S_Z", "Z spec"),
        makeSpec("RS_B2", "S_B2", "B2 spec"),
        makeSpec("RS_B1", "S_B1", "B1 spec"),
        makeSpec("RS_A", "S_A", "A spec"),
      ],
    };

    const res = getTaskInheritedSpaceSpecs(graph, "T1");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(
        res.value.map((item) => ({
          space_id: item.space_id,
          source: item.source,
          spec_id: item.spec.id,
        })),
      ).toEqual([
        // Tier 1 (direct_space): "Alpha Room" (S_B1 before S_B2 by compareIds) -> "beta Room" (S_Z)
        { space_id: "S_B1", source: "direct_space", spec_id: "RS_B1" },
        { space_id: "S_B2", source: "direct_space", spec_id: "RS_B2" },
        { space_id: "S_Z", source: "direct_space", spec_id: "RS_Z" },
        // Tier 2 (parent_task): S_A
        { space_id: "S_A", source: "parent_task", spec_id: "RS_A" },
      ]);
    }
  });

  it("handles empty bundles, unbundled fulfilled deliverables, dangling parent_id, and tier 2/3 bundle gating", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      spaces: {
        S_PARENT: makeSpace("S_PARENT", "Master Bath"),
        S_FULF: makeSpace("S_FULF", "Kitchen"),
        S_BUNDLE: makeSpace("S_BUNDLE", "Basement"),
      },
      deliverables: {
        D_UNBUNDLED: makeDeliverable("D_UNBUNDLED", "Unbundled Deliverable"),
        D_BUNDLED: makeDeliverable("D_BUNDLED", "Bundled Deliverable"),
        D_BUNDLE_CO: makeDeliverable("D_BUNDLE_CO", "Basement Co-Member"),
      },
      tasks: {
        T_EMPTY_BUNDLE: makeTask("T_EMPTY_BUNDLE", "Task in empty bundle", "T_MISSING_PARENT"),
        T_PARENT_ONLY: makeTask("T_PARENT_ONLY", "Parent task"),
        T_CHILD_GATED: makeTask("T_CHILD_GATED", "Child gated by tier 2", "T_PARENT_ONLY"),
        T_FULF_GATED: makeTask("T_FULF_GATED", "Task gated by tier 3"),
      },
      bundles: {
        B_EMPTY: makeBundle("B_EMPTY", "Bundle with no contacts"),
        B_MULTI: makeBundle("B_MULTI", "Multi-room Bundle"),
      },
      contacts: {
        C1: makeContact("C1", "Solo Vendor"),
      },
      edges: {
        ...createEmptyGraph().edges,
        fulfills: [
          { task_id: "T_EMPTY_BUNDLE", deliverable_id: "D_UNBUNDLED" },
          { task_id: "T_FULF_GATED", deliverable_id: "D_BUNDLED" },
        ],
        in_bundle: [
          { entity_id: "T_EMPTY_BUNDLE", bundle_id: "B_EMPTY" },
          { entity_id: "T_CHILD_GATED", bundle_id: "B_MULTI" },
          { entity_id: "T_FULF_GATED", bundle_id: "B_MULTI" },
          { entity_id: "D_BUNDLE_CO", bundle_id: "B_MULTI" },
        ],
        in_space: [
          { entity_id: "T_PARENT_ONLY", space_id: "S_PARENT" },
          { entity_id: "D_BUNDLED", space_id: "S_FULF" },
          { entity_id: "D_BUNDLE_CO", space_id: "S_BUNDLE" },
        ],
        has_contact: [{ entity_id: "S_PARENT", contact_id: "C1", role: null }],
      },
      reference_specs: [
        makeSpec("RS_PARENT", "S_PARENT", "Master Bath Spec"),
        makeSpec("RS_FULF", "S_FULF", "Kitchen Spec"),
        makeSpec("RS_BUNDLE", "S_BUNDLE", "Basement Spec"),
      ],
      timeline: [makeNote("TL_S", "S_PARENT", "2026-05-01T10:00:00Z", "Non-contactable entity")],
    };
    const index = buildGraphIndex(graph);

    // Bundle with 0 HAS_CONTACT edges + fulfilled deliverable with 0 IN_BUNDLE edges -> none
    expect(computeTaskContactFallback(graph, index, "T_EMPTY_BUNDLE")).toEqual({ kind: "none" });

    // Dangling/non-task/gate/bundle HAS_CONTACT link is ignored in aggregated timeline
    const timelineRes = getContactAggregatedTimeline(graph, "C1", "all_linked");
    expect(timelineRes.ok).toBe(true);
    if (timelineRes.ok) {
      expect(timelineRes.value).toEqual([]);
    }

    // Dangling parent_id stops cleanly without crashing
    const danglingRes = getTaskInheritedSpaceSpecs(graph, "T_EMPTY_BUNDLE");
    expect(danglingRes.ok).toBe(true);
    if (danglingRes.ok) {
      expect(danglingRes.value).toEqual([]);
    }

    // Tier 2 (parent_task) suppresses Tier 5 (bundle_deliverable)
    const tier2Res = getTaskInheritedSpaceSpecs(graph, "T_CHILD_GATED");
    expect(tier2Res.ok).toBe(true);
    if (tier2Res.ok) {
      expect(tier2Res.value.map((item) => item.space_id)).toEqual(["S_PARENT"]);
    }

    // Tier 3 (fulfilled_deliverable) suppresses Tier 5 (bundle_deliverable)
    const tier3Res = getTaskInheritedSpaceSpecs(graph, "T_FULF_GATED");
    expect(tier3Res.ok).toBe(true);
    if (tier3Res.ok) {
      expect(tier3Res.value.map((item) => item.space_id)).toEqual(["S_FULF"]);
    }
  });

  it("resolves Tier 1 targeted_fixture specs alongside direct_space, deduplicates shared spaces, and gates Tier 5 bundle fallback (AC-3)", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      spaces: {
        S_KITCHEN: makeSpace("S_KITCHEN", "Kitchen"),
        S_LAUNDRY: makeSpace("S_LAUNDRY", "Laundry"),
        S_GARAGE: makeSpace("S_GARAGE", "Garage"),
      },
      fixtures: {
        FX_FRIDGE: {
          id: "FX_FRIDGE",
          title: "Fridge",
          kind: "appliance",
          space_id: "S_KITCHEN",
          created_at: T0,
          updated_at: T0,
        },
        FX_WASHER: {
          id: "FX_WASHER",
          title: "Washer",
          kind: "appliance",
          space_id: "S_LAUNDRY",
          created_at: T0,
          updated_at: T0,
        },
      },
      bundles: { B_1: makeBundle("B_1", "Appliances") },
      deliverables: { D_GARAGE: makeDeliverable("D_GARAGE", "Garage Work") },
      tasks: {
        T_TARGET_ONLY: makeTask("T_TARGET_ONLY", "Clean Washer Filter"),
        T_BOTH: makeTask("T_BOTH", "Clean Fridge & Washer"),
      },
      edges: {
        ...createEmptyGraph().edges,
        in_space: [
          { entity_id: "D_GARAGE", space_id: "S_GARAGE" },
          { entity_id: "T_BOTH", space_id: "S_KITCHEN" },
        ],
        targets: [
          { entity_id: "T_TARGET_ONLY", fixture_id: "FX_WASHER" },
          { entity_id: "T_BOTH", fixture_id: "FX_FRIDGE" },
          { entity_id: "T_BOTH", fixture_id: "FX_WASHER" },
        ],
        in_bundle: [
          { entity_id: "D_GARAGE", bundle_id: "B_1" },
          { entity_id: "T_TARGET_ONLY", bundle_id: "B_1" },
        ],
      },
      reference_specs: [
        {
          id: "SP_K",
          entity_id: "S_KITCHEN",
          kind: "note",
          label: "Breaker",
          value: "Circuit 4",
          created_at: T0,
          updated_at: T0,
        },
        {
          id: "SP_L",
          entity_id: "S_LAUNDRY",
          kind: "note",
          label: "Shutoff",
          value: "Behind washer",
          created_at: T0,
          updated_at: T0,
        },
        {
          id: "SP_G",
          entity_id: "S_GARAGE",
          kind: "note",
          label: "Panel",
          value: "Subpanel B",
          created_at: T0,
          updated_at: T0,
        },
      ],
    };

    // T_TARGET_ONLY gets S_LAUNDRY via targeted_fixture AND Tier 5 (S_GARAGE) is gated off
    const targetOnly = getTaskInheritedSpaceSpecs(graph, "T_TARGET_ONLY");
    expect(targetOnly.ok).toBe(true);
    if (targetOnly.ok) {
      expect(targetOnly.value.map((i) => ({ space: i.space_id, source: i.source }))).toEqual([
        { space: "S_LAUNDRY", source: "targeted_fixture" },
      ]);
    }

    // T_BOTH deduplicates S_KITCHEN (preserving direct_space) and includes S_LAUNDRY as targeted_fixture at Tier 1
    const both = getTaskInheritedSpaceSpecs(graph, "T_BOTH");
    expect(both.ok).toBe(true);
    if (both.ok) {
      expect(both.value.map((i) => ({ space: i.space_id, source: i.source }))).toEqual([
        { space: "S_KITCHEN", source: "direct_space" },
        { space: "S_LAUNDRY", source: "targeted_fixture" },
      ]);
    }
  });
});

import { describe, expect, it } from "vitest";
import {
  type CaptureSuggestionDraftSnapshot,
  collectEligibleCaptureCandidates,
  makeCaptureSuggestionKey,
  normalizeMatchText,
  suggestCaptureLinks,
  validateAndHydrateExternalSuggestions,
} from "./captureSuggestions";
import { createEmptyGraph } from "./graph";
import {
  addInSpace,
  createBundle,
  createContact,
  createDeliverable,
  createFixture,
  createGate,
  createSpace,
  createTask,
  transitionStatus,
} from "./mutations";
import type { CasaOpsGraph, MutationContext } from "./types";

let auxSeq = 0;
const CTX: MutationContext = {
  now: "2026-06-01T12:00:00Z",
  nextId: () => `aux_${++auxSeq}`,
};

function makeEmptyDraft(
  overrides: Partial<CaptureSuggestionDraftSnapshot> = {},
): CaptureSuggestionDraftSnapshot {
  return {
    entityType: "task",
    title: "",
    description: "",
    executionType: null,
    spaceIds: [],
    bundleIds: [],
    contactIds: [],
    blockedByIds: [],
    fulfillsDeliverableId: null,
    prerequisiteForDeliverableId: null,
    advancesGateId: null,
    ...overrides,
  };
}

function buildTestGraph(): CasaOpsGraph {
  let g = createEmptyGraph();
  const unwrap = <T extends { readonly graph: CasaOpsGraph }>(res: {
    readonly ok: boolean;
    readonly value?: T;
  }): CasaOpsGraph => {
    if (!res.ok || res.value === undefined) throw new Error("Fixture mutation failed");
    return res.value.graph;
  };

  g = unwrap(createSpace(g, { id: "sp_suite", title: "Primary Suíte" }, CTX));
  g = unwrap(createSpace(g, { id: "sp_kitchen", title: "Kitchen" }, CTX));
  g = unwrap(createSpace(g, { id: "sp_bath", title: "Guest Bath" }, CTX));

  g = unwrap(
    createFixture(
      g,
      { id: "fx_dishwasher", title: "Dishwasher", kind: "appliance", space_id: "sp_kitchen" },
      CTX,
    ),
  );

  g = unwrap(
    createContact(
      g,
      { id: "ct_plumber", name: "Riverbend Plumbing", role_or_trade: "Master Plumber" },
      CTX,
    ),
  );
  g = unwrap(
    createContact(
      g,
      { id: "ct_elec", name: "Northside Electrical", role_or_trade: "Licensed Electrician" },
      CTX,
    ),
  );

  g = unwrap(
    createBundle(
      g,
      { id: "bd_elec", title: "Kitchen Electrical Quote", kind: "vendor_quote" },
      CTX,
    ),
  );

  g = unwrap(
    createDeliverable(g, { id: "dl_shower", title: "Glass Shower Enclosure", priority: "P1" }, CTX),
  );
  g = unwrap(addInSpace(g, "dl_shower", "sp_bath"));

  g = unwrap(
    createDeliverable(g, { id: "dl_canceled", title: "Canceled Patio Deck", priority: "P2" }, CTX),
  );
  g = unwrap(transitionStatus(g, "dl_canceled", "canceled", CTX, "2026-06-01"));

  g = unwrap(createDeliverable(g, { id: "dl_done", title: "Done Attic Insulation" }, CTX));
  g = unwrap(transitionStatus(g, "dl_done", "done", CTX, "2026-06-01"));

  g = unwrap(createGate(g, { id: "gt_permit", title: "City Permit Approval" }, CTX));
  g = unwrap(createGate(g, { id: "gt_unlocked", title: "Unlocked Utility Inspection" }, CTX));
  g = unwrap(transitionStatus(g, "gt_unlocked", "unlocked", CTX, "2026-06-01"));

  g = unwrap(createTask(g, { id: "tk_existing", title: "Existing baseline task" }, CTX));

  return g;
}

describe("captureSuggestions", () => {
  it("normalizes accents, casing, and punctuation deterministically", () => {
    expect(normalizeMatchText("Primary Suíte — Piso!")).toBe("primary suite piso");
  });

  it("matches Spaces accent-insensitively and infers Space via linked Fixture", () => {
    const graph = buildTestGraph();

    const suiteMatches = suggestCaptureLinks(
      graph,
      makeEmptyDraft({ title: "Fix failing floor in Primary Suite" }),
    );
    expect(suiteMatches[0]?.linkKind).toBe("in_space");
    expect(suiteMatches[0]?.targetId).toBe("sp_suite");

    const fixtureMatches = suggestCaptureLinks(
      graph,
      makeEmptyDraft({ title: "Fix dishwasher drainage leak" }),
    );
    expect(
      fixtureMatches.some((s) => s.linkKind === "in_space" && s.targetId === "sp_kitchen"),
    ).toBe(true);
  });

  it("supports bounded 1-edit typo tolerance on tokens >= 5 chars", () => {
    const graph = buildTestGraph();
    const typoMatches = suggestCaptureLinks(
      graph,
      makeEmptyDraft({ title: "Inspect kitchne cabinets" }),
      { enableTypoTolerance: true },
    );
    expect(typoMatches.some((s) => s.targetId === "sp_kitchen")).toBe(true);

    const noTypoMatches = suggestCaptureLinks(
      graph,
      makeEmptyDraft({ title: "Inspect kitchne cabinets" }),
      { enableTypoTolerance: false },
    );
    expect(noTypoMatches.some((s) => s.targetId === "sp_kitchen")).toBe(false);
  });

  it("matches Contacts by name or trade role and respects entity-type edge eligibility", () => {
    const graph = buildTestGraph();

    const taskMatches = suggestCaptureLinks(
      graph,
      makeEmptyDraft({ entityType: "task", title: "Ask plumber for vanity quote" }),
    );
    expect(
      taskMatches.some((s) => s.linkKind === "has_contact" && s.targetId === "ct_plumber"),
    ).toBe(true);

    // Deliverables cannot have HAS_CONTACT edges
    const deliverableMatches = suggestCaptureLinks(
      graph,
      makeEmptyDraft({ entityType: "deliverable", title: "Riverbend Plumbing vanity" }),
    );
    expect(deliverableMatches.some((s) => s.linkKind === "has_contact")).toBe(false);

    // Gates cannot have IN_SPACE or IN_BUNDLE edges
    const gateCandidates = collectEligibleCaptureCandidates(
      graph,
      makeEmptyDraft({ entityType: "gate", title: "Kitchen approval" }),
    );
    expect(
      gateCandidates.some((c) => c.linkKind === "in_space" || c.linkKind === "in_bundle"),
    ).toBe(false);
  });

  it("excludes canceled, done deliverables, unlocked gates, already-selected links, and dismissed suggestions", () => {
    const graph = buildTestGraph();

    const matches = suggestCaptureLinks(
      graph,
      makeEmptyDraft({
        title: "Canceled Patio Deck Done Attic Insulation Unlocked Utility Inspection Kitchen",
        spaceIds: ["sp_kitchen"],
      }),
    );
    expect(matches).toEqual([]);

    const dismissed = new Set([makeCaptureSuggestionKey("in_space", "sp_kitchen")]);
    const afterDismiss = suggestCaptureLinks(
      graph,
      makeEmptyDraft({ title: "Clean Kitchen counters" }),
      { dismissedKeys: dismissed },
    );
    expect(afterDismiss.some((s) => s.targetId === "sp_kitchen")).toBe(false);
  });

  it("switches Gate suggestion between ADVANCES and DEPENDS_ON based on blocked-intent cues", () => {
    const graph = buildTestGraph();

    const advancing = suggestCaptureLinks(
      graph,
      makeEmptyDraft({ title: "Submit forms for City Permit Approval" }),
    );
    expect(advancing.find((s) => s.targetId === "gt_permit")?.linkKind).toBe("advances");

    const blocked = suggestCaptureLinks(
      graph,
      makeEmptyDraft({ title: "Start framing after City Permit Approval" }),
    );
    expect(blocked.find((s) => s.targetId === "gt_permit")?.linkKind).toBe("depends_on");
  });

  it("respects discovery/outreach FULFILLS guardrail and single-slot occupancy", () => {
    const graph = buildTestGraph();

    const normalTask = suggestCaptureLinks(
      graph,
      makeEmptyDraft({ title: "Install Glass Shower Enclosure" }),
    );
    expect(normalTask.find((s) => s.targetId === "dl_shower")?.linkKind).toBe("fulfills");

    const discoveryTask = suggestCaptureLinks(
      graph,
      makeEmptyDraft({
        title: "Research Glass Shower Enclosure options",
        executionType: "discovery",
      }),
    );
    expect(discoveryTask.some((s) => s.linkKind === "fulfills")).toBe(false);
  });

  it("validates external/local LLM proposals and drops hallucinated or ineligible IDs", () => {
    const graph = buildTestGraph();
    const draft = makeEmptyDraft({ entityType: "task", title: "Fix leaking pipe in guest bath" });

    const validated = validateAndHydrateExternalSuggestions(graph, draft, [
      { targetId: "sp_bath", linkKind: "in_space", score: 0.91, reason: "Bathroom match" },
      {
        targetId: "ct_plumber",
        linkKind: "has_contact",
        score: 0.87,
        reason: "Leak needs plumber",
      },
      {
        targetId: "dl_canceled",
        linkKind: "fulfills",
        score: 0.99,
        reason: "Canceled hallucination",
      },
      { targetId: "nonexistent_id", linkKind: "in_space", score: 0.95, reason: "Made up ID" },
    ]);

    expect(validated.map((s) => s.targetId)).toEqual(["sp_bath", "ct_plumber"]);
  });
});

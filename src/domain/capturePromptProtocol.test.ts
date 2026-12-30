import { describe, expect, it } from "vitest";
import type { CaptureSuggestionDraftSnapshot, EligibleCaptureCandidate } from "./captureCandidates";
import {
  buildCandidateEmbeddingText,
  buildCaptureSuggestionPrompt,
  parseCaptureLlmResponse,
} from "./capturePromptProtocol";

const DRAFT: CaptureSuggestionDraftSnapshot = {
  entityType: "task",
  title: "Consertar vazamento na pia do banheiro",
  description: "Chamar encanador esta semana",
  executionType: null,
  spaceIds: [],
  bundleIds: [],
  contactIds: [],
  blockedByIds: [],
  fulfillsDeliverableId: null,
  prerequisiteForDeliverableId: null,
  advancesGateId: null,
};

const CANDIDATES: readonly EligibleCaptureCandidate[] = [
  {
    key: "in_space:sp_bath",
    linkKind: "in_space",
    targetId: "sp_bath",
    targetType: "space",
    title: "Primary Bath",
    subtitle: "In Main Floor",
    description: "Vanity and plumbing fixtures",
    secondaryTerms: [{ text: "Vanity Sink", label: 'Via fixture "Vanity Sink"' }],
    connectedSpaceIds: ["sp_bath"],
  },
  {
    key: "has_contact:ct_plumber",
    linkKind: "has_contact",
    targetId: "ct_plumber",
    targetType: "contact",
    title: "Riverbend Plumbing",
    subtitle: "Master Plumber",
    description: "Plumbing repairs",
    secondaryTerms: [{ text: "Master Plumber", label: "Role: Master Plumber" }],
    connectedSpaceIds: ["sp_bath"],
  },
];

describe("capturePromptProtocol", () => {
  it("builds compact alias-indexed prompts and semantic embedding text", () => {
    const built = buildCaptureSuggestionPrompt(DRAFT, CANDIDATES, 3);
    expect(built.userPrompt).toContain("C1 [in_space] Primary Bath");
    expect(built.userPrompt).toContain("C2 [has_contact] Riverbend Plumbing");
    expect(built.aliasToCandidate.get("C1")?.targetId).toBe("sp_bath");

    const firstCandidate = CANDIDATES[0];
    expect(firstCandidate).toBeDefined();
    const embedText = buildCandidateEmbeddingText(
      firstCandidate as NonNullable<typeof firstCandidate>,
    );
    expect(embedText).toContain("Primary Bath (space)");
    expect(embedText).toContain("Vanity Sink");
  });

  it("parses fenced JSON, lowercase aliases, and trailing commas resiliently", () => {
    const built = buildCaptureSuggestionPrompt(DRAFT, CANDIDATES, 3);
    const messyOutput = [
      "Here are the matching links:",
      "```json",
      `{"suggestions": [{"id": "c1", "score": 0.92, "reason": "Banheiro = Primary Bath"}, {"id": "C2", "score": 0.88, "reason": "Encanador = Plumber"},]}`,
      "```",
    ].join("\n");

    const proposals = parseCaptureLlmResponse(messyOutput, built.aliasToCandidate);
    expect(proposals).toEqual([
      { targetId: "sp_bath", linkKind: "in_space", score: 0.92, reason: "Banheiro = Primary Bath" },
      {
        targetId: "ct_plumber",
        linkKind: "has_contact",
        score: 0.88,
        reason: "Encanador = Plumber",
      },
    ]);
  });

  it("returns empty array cleanly on malformed non-JSON text", () => {
    const built = buildCaptureSuggestionPrompt(DRAFT, CANDIDATES, 3);
    expect(
      parseCaptureLlmResponse("Sorry, I cannot help with that.", built.aliasToCandidate),
    ).toEqual([]);
  });
});

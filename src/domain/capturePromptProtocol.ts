import type {
  CaptureSuggestionDraftSnapshot,
  CaptureSuggestionLinkKind,
  EligibleCaptureCandidate,
  ExternalSuggestionProposal,
} from "./captureCandidates";

export interface BuiltCaptureLlmPrompt {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly aliasToCandidate: ReadonlyMap<string, EligibleCaptureCandidate>;
}

const VALID_LINK_KINDS = new Set<CaptureSuggestionLinkKind>([
  "in_space",
  "in_bundle",
  "has_contact",
  "fulfills",
  "advances",
  "depends_on",
]);

function truncateText(text: string, maxChars: number): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 1)}…`;
}

/**
 * Builds a compact, token-efficient prompt for small local LLMs (0.3B–3B).
 * Uses short aliases (C1, C2, ...) instead of raw entity IDs so tiny models
 * never mistype long IDs and stay fast on consumer hardware.
 */
export function buildCaptureSuggestionPrompt(
  draft: CaptureSuggestionDraftSnapshot,
  candidates: readonly EligibleCaptureCandidate[],
  maxSuggestions = 3,
): BuiltCaptureLlmPrompt {
  const aliasToCandidate = new Map<string, EligibleCaptureCandidate>();
  const catalogLines: string[] = [];

  // Cap catalog at 40 candidates to stay well inside small local context windows
  const cappedCandidates = candidates.slice(0, 40);
  for (let i = 0; i < cappedCandidates.length; i += 1) {
    const candidate = cappedCandidates[i];
    if (candidate === undefined) continue;
    const alias = `C${i + 1}`;
    aliasToCandidate.set(alias, candidate);

    const extras: string[] = [];
    if (candidate.subtitle !== null && candidate.subtitle.trim() !== "") {
      extras.push(truncateText(candidate.subtitle, 40));
    }
    if (candidate.secondaryTerms.length > 0) {
      extras.push(
        `includes: ${candidate.secondaryTerms
          .slice(0, 4)
          .map((t) => t.text)
          .join(", ")}`,
      );
    }
    if (candidate.description.trim() !== "") {
      extras.push(truncateText(candidate.description, 60));
    }
    const extraSuffix = extras.length > 0 ? ` — ${extras.join("; ")}` : "";
    catalogLines.push(`${alias} [${candidate.linkKind}] ${candidate.title}${extraSuffix}`);
  }

  const systemPrompt = [
    "You link new household tasks/items to existing graph entities in CasaOps.",
    "The user may write in English, Portuguese, or mixed languages, with typos or indirect phrasing (e.g. 'pia vazando' -> Bathroom + Plumber).",
    `Return ONLY valid JSON: {"suggestions":[{"id":"C1","score":0.9,"reason":"short reason"}]}.`,
    `Pick at most ${maxSuggestions} clearly relevant items from the provided catalog.`,
    'If nothing is clearly relevant, return {"suggestions":[]}.',
    "Never invent IDs outside the catalog. Prefer high precision over guessing.",
  ].join(" ");

  const draftParts = [
    `New ${draft.entityType}: "${truncateText(draft.title, 180)}"`,
    draft.description.trim() !== "" ? `Notes: "${truncateText(draft.description, 220)}"` : null,
  ].filter((part): part is string => part !== null);

  const userPrompt = [
    ...draftParts,
    "",
    "Eligible catalog:",
    ...catalogLines,
    "",
    "Respond with JSON only.",
  ].join("\n");

  return {
    systemPrompt,
    userPrompt,
    aliasToCandidate,
  };
}

/**
 * Formats a rich, compact semantic string for embedding-based cosine matching.
 */
export function buildCandidateEmbeddingText(candidate: EligibleCaptureCandidate): string {
  const parts: string[] = [`${candidate.title} (${candidate.targetType})`];
  if (candidate.subtitle !== null && candidate.subtitle.trim() !== "") {
    parts.push(candidate.subtitle);
  }
  if (candidate.secondaryTerms.length > 0) {
    parts.push(candidate.secondaryTerms.map((t) => t.text).join(", "));
  }
  if (candidate.description.trim() !== "") {
    parts.push(truncateText(candidate.description, 120));
  }
  return parts.join(". ");
}

function extractFirstJsonObject(rawText: string): string | null {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;

  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return candidate.slice(firstBrace, lastBrace + 1);
  }

  const firstBracket = candidate.indexOf("[");
  const lastBracket = candidate.lastIndexOf("]");
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    return candidate.slice(firstBracket, lastBracket + 1);
  }

  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Resiliently parses small-LLM JSON output into ExternalSuggestionProposal[]
 * mapped from C1/C2 aliases (or raw entity IDs) back to real graph EntityIds.
 */
export function parseCaptureLlmResponse(
  rawText: string,
  aliasToCandidate: ReadonlyMap<string, EligibleCaptureCandidate>,
): readonly ExternalSuggestionProposal[] {
  const jsonSlice = extractFirstJsonObject(rawText);
  if (jsonSlice === null) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonSlice);
  } catch {
    // Retry after stripping common trailing commas emitted by tiny models
    try {
      parsed = JSON.parse(jsonSlice.replace(/,\s*([}\]])/g, "$1"));
    } catch {
      return [];
    }
  }

  const rawItems: unknown[] = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.suggestions)
      ? parsed.suggestions
      : isRecord(parsed) && Array.isArray(parsed.links)
        ? parsed.links
        : [];

  const proposals: ExternalSuggestionProposal[] = [];
  for (const item of rawItems) {
    if (!isRecord(item)) continue;
    const rawId =
      typeof item.id === "string"
        ? item.id.trim()
        : typeof item.targetId === "string"
          ? item.targetId.trim()
          : "";
    if (rawId === "") continue;

    const normalizedAlias = rawId.toUpperCase();
    const resolved = aliasToCandidate.get(normalizedAlias);

    const rawKind =
      typeof item.linkKind === "string"
        ? item.linkKind.trim()
        : typeof item.link_kind === "string"
          ? item.link_kind.trim()
          : "";
    const parsedLinkKind = VALID_LINK_KINDS.has(rawKind as CaptureSuggestionLinkKind)
      ? (rawKind as CaptureSuggestionLinkKind)
      : undefined;

    const rawScore =
      typeof item.score === "number" && Number.isFinite(item.score)
        ? item.score
        : typeof item.confidence === "number" && Number.isFinite(item.confidence)
          ? item.confidence
          : 0.8;

    const rawReason = typeof item.reason === "string" ? item.reason.trim() : "";

    if (resolved !== undefined) {
      proposals.push({
        targetId: resolved.targetId,
        linkKind: resolved.linkKind,
        score: rawScore,
        reason: rawReason !== "" ? rawReason : "Local LLM match",
      });
    } else {
      proposals.push({
        targetId: rawId,
        ...(parsedLinkKind !== undefined ? { linkKind: parsedLinkKind } : {}),
        score: rawScore,
        reason: rawReason !== "" ? rawReason : "Local LLM match",
      });
    }
  }

  return proposals;
}

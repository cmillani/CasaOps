import {
  type CaptureLinkSuggestion,
  type CaptureSuggestionDraftSnapshot,
  type CaptureSuggestionLinkKind,
  collectEligibleCaptureCandidates,
  DEFAULT_MAX_CAPTURE_SUGGESTIONS,
  type EligibleCaptureCandidate,
  type ExternalSuggestionProposal,
  LINK_KIND_TIEBREAK_ORDER,
  makeCaptureSuggestionKey,
  type SuggestCaptureLinksOptions,
} from "./captureCandidates";
import { compareIds, compareStringsDeterministic } from "./graph";
import type { CasaOpsGraph, EntityId } from "./types";

export {
  type CaptureLinkSuggestion,
  type CaptureSuggestionDraftSnapshot,
  type CaptureSuggestionEntityType,
  type CaptureSuggestionLinkKind,
  collectEligibleCaptureCandidates,
  DEFAULT_MAX_CAPTURE_SUGGESTIONS,
  type EligibleCaptureCandidate,
  type ExternalSuggestionProposal,
  makeCaptureSuggestionKey,
  type SuggestCaptureLinksOptions,
} from "./captureCandidates";

const STOP_WORDS = new Set<string>(
  [
    "a an the and or for of to in on at by with from into about after before under over",
    "new old get set add fix buy ask call email check order install replace repair clean",
    "paint quote quotes work task item house home room area main floor wall door window",
    "light update plan need needs make done open wait waiting follow followup schedule",
    "book confirm send review pick choose measure test inspect",
    "o os as um uma de do da dos das em no na nos nas por para com sem sobre entre apos",
    "antes depois que e ou ao aos fazer comprar pedir ligar chamar ver arrumar consertar",
    "trocar instalar pintar limpar orcamento casa quarto sala piso parede porta janela",
    "luz novo nova verificar agendar confirmar enviar revisar medir testar aguardar esperar",
  ]
    .join(" ")
    .split(" "),
);

const BLOCKED_INTENT_TOKENS = new Set<string>([
  "after",
  "blocked",
  "depends",
  "wait",
  "waiting",
  "pending",
  "once",
  "until",
  "depois",
  "apos",
  "aguardar",
  "aguardando",
  "esperar",
  "bloqueado",
  "depende",
]);

export function normalizeMatchText(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function tokenizeMatchText(input: string): readonly string[] {
  const normalized = normalizeMatchText(input);
  if (normalized === "") {
    return [];
  }
  return normalized.split(" ").filter((token) => token.length > 0);
}

function getDiscriminativeTokens(tokens: readonly string[]): readonly string[] {
  return tokens.filter((token) => token.length >= 3 && !STOP_WORDS.has(token));
}

function hasPhraseBoundaryMatch(haystackNormalized: string, needleNormalized: string): boolean {
  if (haystackNormalized === "" || needleNormalized === "") {
    return false;
  }
  if (haystackNormalized === needleNormalized) {
    return true;
  }
  return ` ${haystackNormalized} `.includes(` ${needleNormalized} `);
}

/**
 * Bounded Damerau-Levenshtein distance check (returns true iff edit distance <= 1).
 * Restricted to tokens >= 5 chars without digits to prevent false positives.
 */
function isWithinEditDistanceOne(a: string, b: string): boolean {
  if (a === b) return true;
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > 1) return false;
  if (lenA < 5 || lenB < 5) return false;
  if (/\d/.test(a) || /\d/.test(b)) return false;

  if (lenA === lenB) {
    let diffIndex = -1;
    let diffs = 0;
    for (let i = 0; i < lenA; i += 1) {
      if (a[i] !== b[i]) {
        diffs += 1;
        if (diffs === 1) {
          diffIndex = i;
        } else if (diffs === 2) {
          if (diffIndex === i - 1 && a[diffIndex] === b[i] && a[i] === b[diffIndex]) {
            continue;
          }
          return false;
        } else {
          return false;
        }
      }
    }
    return diffs <= 2;
  }

  const shorter = lenA < lenB ? a : b;
  const longer = lenA < lenB ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i += 1;
      j += 1;
    } else if (!skipped) {
      skipped = true;
      j += 1;
    } else {
      return false;
    }
  }
  return true;
}

interface ScoreEvaluation {
  readonly score: number;
  readonly reason: string;
}

function scoreTermAgainstDraft(
  term: string,
  titleNormalized: string,
  titleTokens: readonly string[],
  notesNormalized: string,
  notesTokens: readonly string[],
  sourceLabel: string,
  tokenDocumentFreq: Map<string, number>,
  enableTypoTolerance: boolean,
  allowSingleTokenOnMultiWord: boolean,
): ScoreEvaluation | null {
  const termNormalized = normalizeMatchText(term);
  if (termNormalized.length < 3) {
    return null;
  }

  if (hasPhraseBoundaryMatch(titleNormalized, termNormalized)) {
    return { score: 0.95, reason: `Matched ${sourceLabel} in title` };
  }
  if (hasPhraseBoundaryMatch(notesNormalized, termNormalized)) {
    return { score: 0.78, reason: `Matched ${sourceLabel} in notes` };
  }

  const termTokens = getDiscriminativeTokens(tokenizeMatchText(term));
  if (termTokens.length === 0) {
    return null;
  }

  const titleTokenSet = new Set(titleTokens);
  const notesTokenSet = new Set(notesTokens);
  const exactTitleHits = termTokens.filter((t) => titleTokenSet.has(t));
  const exactNotesHits = termTokens.filter((t) => notesTokenSet.has(t));

  if (exactTitleHits.length === termTokens.length) {
    return {
      score: termTokens.length >= 2 ? 0.88 : 0.82,
      reason: `Matched "${exactTitleHits.join(" ")}" (${sourceLabel})`,
    };
  }
  if (exactTitleHits.length >= 2) {
    const coverage = exactTitleHits.length / termTokens.length;
    return {
      score: 0.76 + coverage * 0.1,
      reason: `Matched "${exactTitleHits.join(" ")}" (${sourceLabel})`,
    };
  }
  if (exactNotesHits.length === termTokens.length && termTokens.length >= 2) {
    return {
      score: 0.72,
      reason: `Matched "${exactNotesHits.join(" ")}" in notes`,
    };
  }

  if (exactTitleHits.length === 1 && (allowSingleTokenOnMultiWord || termTokens.length === 1)) {
    const token = exactTitleHits[0];
    if (token !== undefined && token.length >= 4) {
      const freq = tokenDocumentFreq.get(token) ?? 1;
      if (freq <= 2) {
        return {
          score: 0.7 + (freq === 1 ? 0.04 : 0),
          reason: `Token "${token}" (${sourceLabel})`,
        };
      }
    }
  }

  if (enableTypoTolerance) {
    const typoMatches: string[] = [];
    for (const termToken of termTokens) {
      if (termToken.length < 5 || /\d/.test(termToken)) continue;
      if (titleTokens.some((draftToken) => isWithinEditDistanceOne(draftToken, termToken))) {
        typoMatches.push(termToken);
      }
    }
    if (typoMatches.length > 0) {
      const allMatched = typoMatches.length === termTokens.length;
      const freq =
        typoMatches.length === 1 ? (tokenDocumentFreq.get(typoMatches[0] ?? "") ?? 1) : 1;
      if (allMatched || typoMatches.length >= 2 || (allowSingleTokenOnMultiWord && freq <= 1)) {
        return {
          score: allMatched ? 0.68 : 0.62,
          reason: `Typo match ~"${typoMatches.join(" ")}" (${sourceLabel})`,
        };
      }
    }
  }

  return null;
}

function finalizeRankedSuggestions(
  scored: readonly CaptureLinkSuggestion[],
  hasBlockedIntent: boolean,
  maxSuggestions: number,
): readonly CaptureLinkSuggestion[] {
  const bestByTarget = new Map<EntityId, CaptureLinkSuggestion>();
  for (const item of scored) {
    const existing = bestByTarget.get(item.targetId);
    if (existing === undefined) {
      bestByTarget.set(item.targetId, item);
      continue;
    }

    const isGateDual =
      (existing.linkKind === "advances" && item.linkKind === "depends_on") ||
      (existing.linkKind === "depends_on" && item.linkKind === "advances");
    if (isGateDual) {
      const preferredKind: CaptureSuggestionLinkKind = hasBlockedIntent ? "depends_on" : "advances";
      if (item.linkKind === preferredKind) {
        bestByTarget.set(item.targetId, item);
      }
      continue;
    }

    if (item.score > existing.score) {
      bestByTarget.set(item.targetId, item);
    }
  }

  const deduped = [...bestByTarget.values()];
  deduped.sort((a, b) => {
    const scoreDiff = b.score - a.score;
    if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;
    const kindDiff = LINK_KIND_TIEBREAK_ORDER[a.linkKind] - LINK_KIND_TIEBREAK_ORDER[b.linkKind];
    if (kindDiff !== 0) return kindDiff;
    const titleDiff = compareStringsDeterministic(a.targetTitle, b.targetTitle);
    if (titleDiff !== 0) return titleDiff;
    return compareIds(a.targetId, b.targetId);
  });

  return deduped.slice(0, Math.max(0, maxSuggestions));
}

export function suggestCaptureLinks(
  graph: CasaOpsGraph,
  draft: CaptureSuggestionDraftSnapshot,
  options: SuggestCaptureLinksOptions = {},
): readonly CaptureLinkSuggestion[] {
  const titleNormalized = normalizeMatchText(draft.title);
  const notesNormalized = normalizeMatchText(draft.description);
  if (titleNormalized.length < 2 && notesNormalized.length < 2) {
    return [];
  }

  const candidates = collectEligibleCaptureCandidates(graph, draft, options);
  if (candidates.length === 0) {
    return [];
  }

  const titleTokens = tokenizeMatchText(draft.title);
  const notesTokens = tokenizeMatchText(draft.description);
  const hasBlockedIntent =
    titleTokens.some((t) => BLOCKED_INTENT_TOKENS.has(t)) ||
    notesTokens.some((t) => BLOCKED_INTENT_TOKENS.has(t));

  const tokenTargets = new Map<string, Set<EntityId>>();
  for (const candidate of candidates) {
    const terms = [candidate.title, ...candidate.secondaryTerms.map((s) => s.text)];
    for (const term of terms) {
      for (const token of getDiscriminativeTokens(tokenizeMatchText(term))) {
        let set = tokenTargets.get(token);
        if (set === undefined) {
          set = new Set();
          tokenTargets.set(token, set);
        }
        set.add(candidate.targetId);
      }
    }
  }
  const tokenDocFreq = new Map<string, number>();
  for (const [token, set] of tokenTargets.entries()) {
    tokenDocFreq.set(token, set.size);
  }

  const draftSpaceSet = new Set(draft.spaceIds);
  const enableTypoTolerance = options.enableTypoTolerance ?? true;
  const maxSuggestions = options.maxSuggestions ?? DEFAULT_MAX_CAPTURE_SUGGESTIONS;

  const scored: CaptureLinkSuggestion[] = [];
  for (const candidate of candidates) {
    const allowSingleToken = candidate.targetType === "space" || candidate.targetType === "contact";
    let best: ScoreEvaluation | null = scoreTermAgainstDraft(
      candidate.title,
      titleNormalized,
      titleTokens,
      notesNormalized,
      notesTokens,
      candidate.targetType,
      tokenDocFreq,
      enableTypoTolerance,
      allowSingleToken,
    );

    for (const secondary of candidate.secondaryTerms) {
      const secEval = scoreTermAgainstDraft(
        secondary.text,
        titleNormalized,
        titleTokens,
        notesNormalized,
        notesTokens,
        secondary.label,
        tokenDocFreq,
        enableTypoTolerance,
        true,
      );
      if (secEval !== null) {
        const adjusted: ScoreEvaluation = {
          score: Math.max(0.55, secEval.score - 0.08),
          reason: secondary.label,
        };
        if (best === null || adjusted.score > best.score) {
          best = adjusted;
        }
      }
    }

    if (best === null) continue;

    const sharesDraftSpace =
      candidate.linkKind !== "in_space" &&
      candidate.connectedSpaceIds.some((spaceId) => draftSpaceSet.has(spaceId));
    const finalScore = Math.min(0.99, best.score + (sharesDraftSpace ? 0.04 : 0));
    const reason = sharesDraftSpace ? `${best.reason} · same space` : best.reason;

    scored.push({
      key: candidate.key,
      linkKind: candidate.linkKind,
      targetId: candidate.targetId,
      targetType: candidate.targetType,
      targetTitle: candidate.title,
      targetSubtitle: candidate.subtitle,
      score: Number(finalScore.toFixed(3)),
      reason,
    });
  }

  return finalizeRankedSuggestions(scored, hasBlockedIntent, maxSuggestions);
}

export function validateAndHydrateExternalSuggestions(
  graph: CasaOpsGraph,
  draft: CaptureSuggestionDraftSnapshot,
  proposals: readonly ExternalSuggestionProposal[],
  options: SuggestCaptureLinksOptions = {},
): readonly CaptureLinkSuggestion[] {
  const candidates = collectEligibleCaptureCandidates(graph, draft, options);
  if (candidates.length === 0 || proposals.length === 0) {
    return [];
  }

  const byKey = new Map<string, EligibleCaptureCandidate>();
  const byTarget = new Map<EntityId, EligibleCaptureCandidate[]>();
  for (const candidate of candidates) {
    byKey.set(candidate.key, candidate);
    const list = byTarget.get(candidate.targetId);
    if (list === undefined) {
      byTarget.set(candidate.targetId, [candidate]);
    } else {
      list.push(candidate);
    }
  }

  const titleTokens = tokenizeMatchText(draft.title);
  const notesTokens = tokenizeMatchText(draft.description);
  const hasBlockedIntent =
    titleTokens.some((t) => BLOCKED_INTENT_TOKENS.has(t)) ||
    notesTokens.some((t) => BLOCKED_INTENT_TOKENS.has(t));

  const hydrated: CaptureLinkSuggestion[] = [];
  for (const proposal of proposals) {
    let matched: EligibleCaptureCandidate | undefined;
    if (proposal.linkKind !== undefined) {
      matched = byKey.get(makeCaptureSuggestionKey(proposal.linkKind, proposal.targetId));
    }
    if (matched === undefined) {
      const targetMatches = byTarget.get(proposal.targetId);
      if (targetMatches !== undefined && targetMatches.length > 0) {
        matched =
          targetMatches.find(
            (c) => c.linkKind === (hasBlockedIntent ? "depends_on" : "advances"),
          ) ?? targetMatches[0];
      }
    }
    if (matched === undefined) continue;

    const clampedScore = Number(Math.max(0, Math.min(1, proposal.score)).toFixed(3));
    hydrated.push({
      key: matched.key,
      linkKind: matched.linkKind,
      targetId: matched.targetId,
      targetType: matched.targetType,
      targetTitle: matched.title,
      targetSubtitle: matched.subtitle,
      score: clampedScore,
      reason: proposal.reason.trim() !== "" ? proposal.reason.trim() : "Local AI match",
    });
  }

  return finalizeRankedSuggestions(
    hydrated,
    hasBlockedIntent,
    options.maxSuggestions ?? DEFAULT_MAX_CAPTURE_SUGGESTIONS,
  );
}

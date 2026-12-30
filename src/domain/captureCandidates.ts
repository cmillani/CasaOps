import { compareIds, compareStringsDeterministic, getOwnRecordValue } from "./graph";
import { checkCandidateEdge } from "./simulators/candidateEdge";
import type { CasaOpsGraph, EntityId, EntityType, ExecutionType } from "./types";

export type CaptureSuggestionEntityType = "task" | "deliverable" | "gate" | "contact";

export type CaptureSuggestionLinkKind =
  "in_space" | "in_bundle" | "has_contact" | "fulfills" | "advances" | "depends_on";

export interface CaptureSuggestionDraftSnapshot {
  readonly entityType: CaptureSuggestionEntityType;
  readonly title: string;
  readonly description: string;
  readonly executionType: ExecutionType | null;
  readonly spaceIds: readonly EntityId[];
  readonly bundleIds: readonly EntityId[];
  readonly contactIds: readonly EntityId[];
  readonly blockedByIds: readonly EntityId[];
  readonly fulfillsDeliverableId: EntityId | null;
  readonly prerequisiteForDeliverableId: EntityId | null;
  readonly advancesGateId: EntityId | null;
}

export interface CaptureLinkSuggestion {
  readonly key: string;
  readonly linkKind: CaptureSuggestionLinkKind;
  readonly targetId: EntityId;
  readonly targetType: EntityType;
  readonly targetTitle: string;
  readonly targetSubtitle: string | null;
  readonly score: number;
  readonly reason: string;
}

export interface EligibleCaptureCandidate {
  readonly key: string;
  readonly linkKind: CaptureSuggestionLinkKind;
  readonly targetId: EntityId;
  readonly targetType: EntityType;
  readonly title: string;
  readonly subtitle: string | null;
  readonly description: string;
  readonly secondaryTerms: readonly { readonly text: string; readonly label: string }[];
  readonly connectedSpaceIds: readonly EntityId[];
}

export interface ExternalSuggestionProposal {
  readonly targetId: EntityId;
  readonly linkKind?: CaptureSuggestionLinkKind;
  readonly score: number;
  readonly reason: string;
}

export interface SuggestCaptureLinksOptions {
  readonly previewGraph?: CasaOpsGraph;
  readonly draftEntityId?: EntityId;
  readonly dismissedKeys?: ReadonlySet<string> | readonly string[];
  readonly maxSuggestions?: number;
  readonly enableTypoTolerance?: boolean;
}

export const DEFAULT_MAX_CAPTURE_SUGGESTIONS = 3;

export const LINK_KIND_TIEBREAK_ORDER: Readonly<Record<CaptureSuggestionLinkKind, number>> = {
  in_space: 0,
  has_contact: 1,
  in_bundle: 2,
  fulfills: 3,
  advances: 4,
  depends_on: 5,
};

export function makeCaptureSuggestionKey(
  linkKind: CaptureSuggestionLinkKind,
  targetId: EntityId,
): string {
  return `${linkKind}:${targetId}`;
}

function toDismissedSet(dismissed?: ReadonlySet<string> | readonly string[]): ReadonlySet<string> {
  if (dismissed === undefined) return new Set();
  if (Array.isArray(dismissed)) return new Set(dismissed);
  return dismissed as ReadonlySet<string>;
}

function buildEntitySpaceMap(graph: CasaOpsGraph): Map<EntityId, readonly EntityId[]> {
  const map = new Map<EntityId, EntityId[]>();
  for (const edge of graph.edges.in_space) {
    const existing = map.get(edge.entity_id);
    if (existing === undefined) {
      map.set(edge.entity_id, [edge.space_id]);
    } else if (!existing.includes(edge.space_id)) {
      existing.push(edge.space_id);
    }
  }
  return map;
}

function buildConnectedSpaceMap(
  edges: readonly { readonly entity_id: EntityId; readonly groupId: EntityId }[],
  entitySpaces: Map<EntityId, readonly EntityId[]>,
): Map<EntityId, readonly EntityId[]> {
  const map = new Map<EntityId, Set<EntityId>>();
  for (const edge of edges) {
    const spaces = entitySpaces.get(edge.entity_id);
    if (spaces === undefined) continue;
    let set = map.get(edge.groupId);
    if (set === undefined) {
      set = new Set();
      map.set(edge.groupId, set);
    }
    for (const spaceId of spaces) {
      set.add(spaceId);
    }
  }
  const result = new Map<EntityId, readonly EntityId[]>();
  for (const [id, set] of map.entries()) {
    result.set(id, [...set]);
  }
  return result;
}

function canAddPrecedenceEdge(
  previewGraph: CasaOpsGraph | undefined,
  draftEntityId: EntityId | undefined,
  candidateEdge:
    | { readonly type: "fulfills"; readonly deliverable_id: EntityId }
    | { readonly type: "advances"; readonly gate_id: EntityId }
    | { readonly type: "depends_on"; readonly to_id: EntityId },
): boolean {
  if (previewGraph === undefined || draftEntityId === undefined) {
    return true;
  }
  if (candidateEdge.type === "fulfills") {
    return checkCandidateEdge(previewGraph, {
      type: "fulfills",
      task_id: draftEntityId,
      deliverable_id: candidateEdge.deliverable_id,
    }).allowed;
  }
  if (candidateEdge.type === "advances") {
    return checkCandidateEdge(previewGraph, {
      type: "advances",
      task_id: draftEntityId,
      gate_id: candidateEdge.gate_id,
    }).allowed;
  }
  return checkCandidateEdge(previewGraph, {
    type: "depends_on",
    from_id: draftEntityId,
    to_id: candidateEdge.to_id,
  }).allowed;
}

/**
 * Collects all graph-valid, non-duplicate, non-dismissed link candidates eligible
 * for the current Quick Capture draft. Shared by both the deterministic engine
 * and external/local AI engines so suggestions can never violate domain invariants.
 */
export function collectEligibleCaptureCandidates(
  graph: CasaOpsGraph,
  draft: CaptureSuggestionDraftSnapshot,
  options: Pick<
    SuggestCaptureLinksOptions,
    "previewGraph" | "draftEntityId" | "dismissedKeys"
  > = {},
): readonly EligibleCaptureCandidate[] {
  const dismissed = toDismissedSet(options.dismissedKeys);
  const candidates: EligibleCaptureCandidate[] = [];
  const entitySpaces = buildEntitySpaceMap(graph);
  const contactSpaces = buildConnectedSpaceMap(
    graph.edges.has_contact.map((e) => ({ entity_id: e.entity_id, groupId: e.contact_id })),
    entitySpaces,
  );
  const bundleSpaces = buildConnectedSpaceMap(
    graph.edges.in_bundle.map((e) => ({ entity_id: e.entity_id, groupId: e.bundle_id })),
    entitySpaces,
  );

  const pushIfEligible = (candidate: EligibleCaptureCandidate) => {
    if (!dismissed.has(candidate.key)) {
      candidates.push(candidate);
    }
  };

  // Spaces (IN_SPACE): eligible on task and deliverable
  if (draft.entityType === "task" || draft.entityType === "deliverable") {
    const selectedSpaces = new Set(draft.spaceIds);
    const fixturesBySpace = new Map<EntityId, string[]>();
    for (const fixture of Object.values(graph.fixtures)) {
      const list = fixturesBySpace.get(fixture.space_id);
      if (list === undefined) {
        fixturesBySpace.set(fixture.space_id, [fixture.title]);
      } else {
        list.push(fixture.title);
      }
    }

    for (const space of Object.values(graph.spaces)) {
      if (selectedSpaces.has(space.id)) continue;
      const parentSpace =
        space.parent_id !== null ? getOwnRecordValue(graph.spaces, space.parent_id) : undefined;
      const fixtureTitles = fixturesBySpace.get(space.id) ?? [];
      pushIfEligible({
        key: makeCaptureSuggestionKey("in_space", space.id),
        linkKind: "in_space",
        targetId: space.id,
        targetType: "space",
        title: space.title,
        subtitle: parentSpace !== undefined ? `In ${parentSpace.title}` : "Room / Space",
        description: space.description,
        secondaryTerms: fixtureTitles.map((ft) => ({
          text: ft,
          label: `Via fixture "${ft}"`,
        })),
        connectedSpaceIds: [space.id],
      });
    }
  }

  // Bundles (IN_BUNDLE): eligible on task, deliverable, and contact (candidate role)
  if (
    draft.entityType === "task" ||
    draft.entityType === "deliverable" ||
    draft.entityType === "contact"
  ) {
    const selectedBundles = new Set(draft.bundleIds);
    for (const bundle of Object.values(graph.bundles)) {
      if (selectedBundles.has(bundle.id)) continue;
      pushIfEligible({
        key: makeCaptureSuggestionKey("in_bundle", bundle.id),
        linkKind: "in_bundle",
        targetId: bundle.id,
        targetType: "bundle",
        title: bundle.title,
        subtitle: bundle.kind.replaceAll("_", " "),
        description: [bundle.description, bundle.notes].filter(Boolean).join(" "),
        secondaryTerms: [],
        connectedSpaceIds: bundleSpaces.get(bundle.id) ?? [],
      });
    }
  }

  // Contacts (HAS_CONTACT): eligible on task and gate
  if (draft.entityType === "task" || draft.entityType === "gate") {
    const selectedContacts = new Set(draft.contactIds);
    for (const contact of Object.values(graph.contacts)) {
      if (selectedContacts.has(contact.id)) continue;
      const secondaryTerms: { readonly text: string; readonly label: string }[] = [];
      if (contact.role_or_trade.trim() !== "") {
        secondaryTerms.push({
          text: contact.role_or_trade,
          label: `Role: ${contact.role_or_trade}`,
        });
      }
      pushIfEligible({
        key: makeCaptureSuggestionKey("has_contact", contact.id),
        linkKind: "has_contact",
        targetId: contact.id,
        targetType: "contact",
        title: contact.name,
        subtitle: contact.role_or_trade.trim() !== "" ? contact.role_or_trade : "Contact",
        description: contact.notes,
        secondaryTerms,
        connectedSpaceIds: contactSpaces.get(contact.id) ?? [],
      });
    }
  }

  // Deliverables & Gates (precedence edges)
  if (
    draft.entityType === "task" ||
    draft.entityType === "deliverable" ||
    draft.entityType === "gate"
  ) {
    const selectedBlockedBy = new Set(draft.blockedByIds);
    const canSuggestFulfills =
      draft.entityType === "task" &&
      draft.fulfillsDeliverableId === null &&
      draft.prerequisiteForDeliverableId === null &&
      draft.executionType !== "discovery" &&
      draft.executionType !== "outreach";

    for (const deliverable of Object.values(graph.deliverables)) {
      if (deliverable.status === "canceled" || deliverable.status === "done") continue;
      const spaces = entitySpaces.get(deliverable.id) ?? [];
      const firstSpaceTitle =
        spaces[0] !== undefined ? getOwnRecordValue(graph.spaces, spaces[0])?.title : undefined;
      const subtitle =
        firstSpaceTitle !== undefined
          ? `${deliverable.priority} · ${firstSpaceTitle}`
          : deliverable.priority;

      if (
        canSuggestFulfills &&
        canAddPrecedenceEdge(options.previewGraph, options.draftEntityId, {
          type: "fulfills",
          deliverable_id: deliverable.id,
        })
      ) {
        pushIfEligible({
          key: makeCaptureSuggestionKey("fulfills", deliverable.id),
          linkKind: "fulfills",
          targetId: deliverable.id,
          targetType: "deliverable",
          title: deliverable.title,
          subtitle,
          description: deliverable.description,
          secondaryTerms: [],
          connectedSpaceIds: spaces,
        });
      }

      if (
        !selectedBlockedBy.has(deliverable.id) &&
        draft.fulfillsDeliverableId !== deliverable.id &&
        draft.prerequisiteForDeliverableId !== deliverable.id &&
        (draft.entityType !== "task" || !canSuggestFulfills) &&
        canAddPrecedenceEdge(options.previewGraph, options.draftEntityId, {
          type: "depends_on",
          to_id: deliverable.id,
        })
      ) {
        pushIfEligible({
          key: makeCaptureSuggestionKey("depends_on", deliverable.id),
          linkKind: "depends_on",
          targetId: deliverable.id,
          targetType: "deliverable",
          title: deliverable.title,
          subtitle,
          description: deliverable.description,
          secondaryTerms: [],
          connectedSpaceIds: spaces,
        });
      }
    }

    const canSuggestAdvances = draft.entityType === "task" && draft.advancesGateId === null;
    for (const gate of Object.values(graph.gates)) {
      if (gate.status === "unlocked") continue;
      const subtitle = gate.unlock_date !== null ? `Unlocks ${gate.unlock_date}` : "Locked Gate";

      if (
        canSuggestAdvances &&
        canAddPrecedenceEdge(options.previewGraph, options.draftEntityId, {
          type: "advances",
          gate_id: gate.id,
        })
      ) {
        pushIfEligible({
          key: makeCaptureSuggestionKey("advances", gate.id),
          linkKind: "advances",
          targetId: gate.id,
          targetType: "gate",
          title: gate.title,
          subtitle,
          description: gate.description,
          secondaryTerms: [],
          connectedSpaceIds: [],
        });
      }

      if (
        !selectedBlockedBy.has(gate.id) &&
        draft.advancesGateId !== gate.id &&
        canAddPrecedenceEdge(options.previewGraph, options.draftEntityId, {
          type: "depends_on",
          to_id: gate.id,
        })
      ) {
        pushIfEligible({
          key: makeCaptureSuggestionKey("depends_on", gate.id),
          linkKind: "depends_on",
          targetId: gate.id,
          targetType: "gate",
          title: gate.title,
          subtitle,
          description: gate.description,
          secondaryTerms: [],
          connectedSpaceIds: [],
        });
      }
    }
  }

  candidates.sort((a, b) => {
    const kindDiff = LINK_KIND_TIEBREAK_ORDER[a.linkKind] - LINK_KIND_TIEBREAK_ORDER[b.linkKind];
    if (kindDiff !== 0) return kindDiff;
    const titleDiff = compareStringsDeterministic(a.title, b.title);
    if (titleDiff !== 0) return titleDiff;
    return compareIds(a.targetId, b.targetId);
  });

  return candidates;
}

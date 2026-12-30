import {
  buildGraphIndex,
  compareIds,
  compareStringsDeterministic,
  type GraphIndex,
  getOwnRecordValue,
  setOwnRecordValue,
} from "../graph";
import { err, ok, type Result } from "../result";
import { compareTimestamps } from "../temporal";
import type {
  AggregatedTimelineItem,
  CasaOpsGraph,
  DomainError,
  EntityId,
  InheritedSpaceSpec,
  ReferenceSpec,
  Space,
  SpaceSpecSource,
  TaskContactFallback,
} from "../types";

const SPACE_SPEC_SOURCE_RANK: Readonly<Record<SpaceSpecSource, number>> = {
  direct_space: 1,
  targeted_fixture: 1,
  parent_task: 2,
  fulfilled_deliverable: 3,
  dependent_deliverable: 4,
  bundle_deliverable: 5,
};

function resolveContactsFromBundles(
  index: GraphIndex,
  bundleIds: readonly EntityId[],
): TaskContactFallback | null {
  const sortedBundleIds = Array.from(new Set(bundleIds)).sort(compareIds);
  const selectedContacts = new Set<EntityId>();
  const selectedBundles = new Set<EntityId>();
  const candidateEarliestBundleByContact = new Map<EntityId, EntityId>();
  const candidateBundles = new Set<EntityId>();

  for (const bundleId of sortedBundleIds) {
    const edges = index.entityContacts.get(bundleId);
    if (edges === undefined) {
      continue;
    }

    for (const edge of edges) {
      if (edge.role === "rejected") {
        continue;
      }

      if (edge.role === "selected") {
        selectedContacts.add(edge.contact_id);
        selectedBundles.add(bundleId);
      } else {
        // Because sortedBundleIds is already sorted ascending by compareIds,
        // the first bundle observed for a candidate contact is deterministically earliest.
        if (!candidateEarliestBundleByContact.has(edge.contact_id)) {
          candidateEarliestBundleByContact.set(edge.contact_id, bundleId);
        }
        candidateBundles.add(bundleId);
      }
    }
  }

  if (selectedContacts.size > 0) {
    return {
      kind: "inherited_selected",
      contact_ids: Array.from(selectedContacts).sort(compareIds),
      bundle_ids: Array.from(selectedBundles).sort(compareIds),
    };
  }

  if (candidateEarliestBundleByContact.size === 1) {
    for (const [contactId, earliestBundleId] of candidateEarliestBundleByContact.entries()) {
      return {
        kind: "inherited_single_candidate",
        contact_id: contactId,
        bundle_id: earliestBundleId,
      };
    }
  }

  if (candidateEarliestBundleByContact.size >= 2) {
    const contactIds = Array.from(candidateEarliestBundleByContact.keys()).sort(compareIds);
    return {
      kind: "multiple_candidates",
      candidate_count: contactIds.length,
      contact_ids: contactIds,
      bundle_ids: Array.from(candidateBundles).sort(compareIds),
    };
  }

  return null;
}

/**
 * Resolves the effective contact attribution for a Task using direct HAS_CONTACT
 * edges first, then Bundle fallback via Task -> IN_BUNDLE, and finally via
 * Task -> FULFILLS -> Deliverable -> IN_BUNDLE (ignoring rejected contacts).
 */
export function computeTaskContactFallback(
  graph: CasaOpsGraph,
  index: GraphIndex,
  taskId: EntityId,
): TaskContactFallback {
  if (getOwnRecordValue(graph.tasks, taskId) === undefined) {
    return { kind: "none" };
  }

  const directEdges = index.entityContacts.get(taskId);
  if (directEdges !== undefined && directEdges.length > 0) {
    const contactIds = Array.from(new Set(directEdges.map((edge) => edge.contact_id))).sort(
      compareIds,
    );
    return {
      kind: "direct",
      contact_ids: contactIds,
    };
  }

  const directBundles = index.entityBundles.get(taskId);
  if (directBundles !== undefined && directBundles.length > 0) {
    const fromDirectBundles = resolveContactsFromBundles(index, directBundles);
    if (fromDirectBundles !== null) {
      return fromDirectBundles;
    }
  }

  const fulfilledDeliverables = index.fulfillsDeliverables.get(taskId);
  if (fulfilledDeliverables !== undefined && fulfilledDeliverables.length > 0) {
    const deliverableBundleIds = new Set<EntityId>();
    for (const deliverableId of fulfilledDeliverables) {
      const bundles = index.entityBundles.get(deliverableId);
      if (bundles !== undefined) {
        for (const bundleId of bundles) {
          deliverableBundleIds.add(bundleId);
        }
      }
    }
    if (deliverableBundleIds.size > 0) {
      const fromDeliverableBundles = resolveContactsFromBundles(
        index,
        Array.from(deliverableBundleIds),
      );
      if (fromDeliverableBundles !== null) {
        return fromDeliverableBundles;
      }
    }
  }

  return { kind: "none" };
}

/**
 * Computes Task contact fallbacks for every Task in the graph.
 */
export function computeAllTaskContactFallbacks(
  graph: CasaOpsGraph,
  index: GraphIndex,
): Readonly<Record<EntityId, TaskContactFallback>> {
  const result: Record<EntityId, TaskContactFallback> = {};
  const taskIds = Object.keys(graph.tasks).sort(compareIds);
  for (const taskId of taskIds) {
    setOwnRecordValue(result, taskId, computeTaskContactFallback(graph, index, taskId));
  }
  return result;
}

interface TimelineSourceMeta {
  readonly type: AggregatedTimelineItem["source_entity_type"];
  readonly title: string;
  readonly isDirect: boolean;
}

/**
 * Aggregates Contact timeline entries in either "direct_only" or "all_linked"
 * mode, excluding rejected bundle links and never pulling read-only
 * Bundle-inherited tasks. Sorted descending by UTC epoch, tie-breaking by
 * reverse insertion index in graph.timeline.
 */
export function getContactAggregatedTimeline(
  graph: CasaOpsGraph,
  contactId: EntityId,
  mode: "all_linked" | "direct_only",
): Result<readonly AggregatedTimelineItem[], DomainError> {
  const contact = getOwnRecordValue(graph.contacts, contactId);
  if (contact === undefined) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: contactId,
      message: `Contact "${contactId}" does not exist in the graph.`,
    });
  }

  const sourcesByEntityId = new Map<EntityId, TimelineSourceMeta>();
  sourcesByEntityId.set(contactId, {
    type: "contact",
    title: contact.name,
    isDirect: true,
  });

  if (mode === "all_linked") {
    for (const edge of graph.edges.has_contact) {
      if (edge.contact_id !== contactId || edge.role === "rejected") {
        continue;
      }

      const linkedTask = getOwnRecordValue(graph.tasks, edge.entity_id);
      if (linkedTask !== undefined) {
        sourcesByEntityId.set(edge.entity_id, {
          type: "task",
          title: linkedTask.title,
          isDirect: false,
        });
        continue;
      }

      const linkedGate = getOwnRecordValue(graph.gates, edge.entity_id);
      if (linkedGate !== undefined) {
        sourcesByEntityId.set(edge.entity_id, {
          type: "gate",
          title: linkedGate.title,
          isDirect: false,
        });
        continue;
      }

      const linkedBundle = getOwnRecordValue(graph.bundles, edge.entity_id);
      if (linkedBundle !== undefined) {
        sourcesByEntityId.set(edge.entity_id, {
          type: "bundle",
          title: linkedBundle.title,
          isDirect: false,
        });
      }
    }
  }

  const rankedItems: {
    readonly item: AggregatedTimelineItem;
    readonly insertionIndex: number;
  }[] = [];

  for (const [insertionIndex, entry] of graph.timeline.entries()) {
    const source = sourcesByEntityId.get(entry.entity_id);
    if (source === undefined) {
      continue;
    }

    rankedItems.push({
      item: {
        entry,
        source_entity_id: entry.entity_id,
        source_entity_type: source.type,
        source_entity_title: source.title,
        is_direct: source.isDirect,
      },
      insertionIndex,
    });
  }

  rankedItems.sort((a, b) => {
    const tsDiff = compareTimestamps(b.item.entry.created_at, a.item.entry.created_at);
    if (tsDiff !== 0) {
      return tsDiff;
    }
    return b.insertionIndex - a.insertionIndex;
  });

  return ok(rankedItems.map((entry) => entry.item));
}

/**
 * Resolves Space ReferenceSpecs inherited by a Task across the 5 priority tiers
 * without walking Space.parent_id upward. Tier 5 (bundle_deliverable) is
 * evaluated only when tiers (1)-(3) yield 0 spaces.
 */
export function getTaskInheritedSpaceSpecs(
  graph: CasaOpsGraph,
  taskId: EntityId,
): Result<readonly InheritedSpaceSpec[], DomainError> {
  const task = getOwnRecordValue(graph.tasks, taskId);
  if (task === undefined) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: taskId,
      message: `Task "${taskId}" does not exist in the graph.`,
    });
  }

  const index = buildGraphIndex(graph);
  const resolvedSpaceById = new Map<
    EntityId,
    { readonly space: Space; readonly source: SpaceSpecSource }
  >();

  const recordSpace = (spaceId: EntityId, source: SpaceSpecSource): void => {
    const space = getOwnRecordValue(graph.spaces, spaceId);
    if (space !== undefined && !resolvedSpaceById.has(spaceId)) {
      resolvedSpaceById.set(spaceId, { space, source });
    }
  };

  const recordEntitySpaces = (entityId: EntityId, source: SpaceSpecSource): void => {
    const spaceIds = index.entitySpaces.get(entityId);
    if (spaceIds === undefined) {
      return;
    }
    for (const spaceId of spaceIds) {
      recordSpace(spaceId, source);
    }
  };

  // Tier 1: direct IN_SPACE on Task & direct TARGETS -> Fixture.space_id
  recordEntitySpaces(taskId, "direct_space");
  for (const fixtureId of index.taskTargets.get(taskId) ?? []) {
    const fixture = getOwnRecordValue(graph.fixtures, fixtureId);
    if (fixture !== undefined) {
      recordSpace(fixture.space_id, "targeted_fixture");
    }
  }

  // Tier 2: Task ancestor chain's IN_SPACE (visited-guarded)
  const visitedTasks = new Set<EntityId>([taskId]);
  let currentParentId = task.parent_id;
  while (currentParentId !== null && !visitedTasks.has(currentParentId)) {
    visitedTasks.add(currentParentId);
    const parentTask = getOwnRecordValue(graph.tasks, currentParentId);
    if (parentTask === undefined) {
      break;
    }
    recordEntitySpaces(currentParentId, "parent_task");
    currentParentId = parentTask.parent_id;
  }

  // Tier 3: non-canceled Deliverables linked via Task --FULFILLS--> D
  const fulfilledDeliverables = index.fulfillsDeliverables.get(taskId);
  if (fulfilledDeliverables !== undefined) {
    for (const deliverableId of fulfilledDeliverables) {
      const deliverable = getOwnRecordValue(graph.deliverables, deliverableId);
      if (deliverable === undefined || deliverable.status === "canceled") {
        continue;
      }
      recordEntitySpaces(deliverableId, "fulfilled_deliverable");
    }
  }

  // Room-agnostic gate: Tier 5 is evaluated ONLY when tiers (1)-(3) yield 0 spaces
  const shouldEvaluateBundleTier = resolvedSpaceById.size === 0;

  // Tier 4: direct non-canceled Deliverables with D --DEPENDS_ON--> Task
  const dependentIds = index.dependsOnDependents.get(taskId);
  if (dependentIds !== undefined) {
    for (const dependentId of dependentIds) {
      const deliverable = getOwnRecordValue(graph.deliverables, dependentId);
      if (deliverable === undefined || deliverable.status === "canceled") {
        continue;
      }
      recordEntitySpaces(dependentId, "dependent_deliverable");
    }
  }

  // Tier 5: non-canceled co-member Deliverables sharing a Bundle with Task
  if (shouldEvaluateBundleTier) {
    const taskBundles = index.entityBundles.get(taskId);
    if (taskBundles !== undefined) {
      for (const bundleId of taskBundles) {
        const memberIds = index.bundleEntities.get(bundleId) ?? [];
        for (const memberId of memberIds) {
          const deliverable = getOwnRecordValue(graph.deliverables, memberId);
          if (deliverable === undefined || deliverable.status === "canceled") {
            continue;
          }
          recordEntitySpaces(memberId, "bundle_deliverable");
        }
      }
    }
  }

  const specsBySpaceId = new Map<EntityId, ReferenceSpec[]>();
  for (const spec of graph.reference_specs) {
    if (!resolvedSpaceById.has(spec.entity_id)) {
      continue;
    }
    let list = specsBySpaceId.get(spec.entity_id);
    if (list === undefined) {
      list = [];
      specsBySpaceId.set(spec.entity_id, list);
    }
    list.push(spec);
  }

  const resolvedSpaces = Array.from(resolvedSpaceById.values());
  resolvedSpaces.sort((a, b) => {
    const tierDiff = SPACE_SPEC_SOURCE_RANK[a.source] - SPACE_SPEC_SOURCE_RANK[b.source];
    if (tierDiff !== 0) {
      return tierDiff;
    }
    const titleDiff = compareStringsDeterministic(a.space.title, b.space.title);
    if (titleDiff !== 0) {
      return titleDiff;
    }
    return compareIds(a.space.id, b.space.id);
  });

  const results: InheritedSpaceSpec[] = [];
  for (const { space, source } of resolvedSpaces) {
    const specs = specsBySpaceId.get(space.id);
    if (specs === undefined) {
      continue;
    }
    for (const spec of specs) {
      results.push({
        space_id: space.id,
        space_title: space.title,
        source,
        spec,
      });
    }
  }

  return ok(results);
}

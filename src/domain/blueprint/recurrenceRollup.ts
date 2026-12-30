import { type RecurringTally, tallyRecurringTasks } from "../derive/recurrence";
import { getOwnRecordValue } from "../graph";
import type { CasaOpsGraph, DerivedGraphState, EntityId, Region } from "../types";
import type { RegionRollup } from "./queries";

export const EMPTY_REGION_ROLLUP: RegionRollup = {
  open: 0,
  actionable: 0,
  blocked: 0,
  waiting: 0,
  deferred: 0,
  recurring_total: 0,
  recurring_due_count: 0,
  recurring_overdue_count: 0,
};

/**
 * Computes deduplicated recurring maintenance counters (`recurring_total`,
 * `recurring_due_count`, `recurring_overdue_count`) for a confirmed, bound
 * Blueprint room or component region without inflating renovation counters.
 */
export function computeRegionRecurringCounts(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  region: Region,
): RecurringTally {
  const boundEntityId = region.bound_entity_id;
  if (region.status === "suggested" || boundEntityId === undefined) {
    return { recurring_total: 0, recurring_due_count: 0, recurring_overdue_count: 0 };
  }

  const candidateTaskIds = new Set<EntityId>();

  if (region.kind === "room") {
    const spaceId = boundEntityId;
    if (getOwnRecordValue(graph.spaces, spaceId) === undefined) {
      return { recurring_total: 0, recurring_due_count: 0, recurring_overdue_count: 0 };
    }
    for (const edge of graph.edges.in_space) {
      if (edge.space_id === spaceId && Object.hasOwn(graph.tasks, edge.entity_id)) {
        candidateTaskIds.add(edge.entity_id);
      }
    }
    const spaceFixtureIds = new Set<EntityId>();
    for (const fixture of Object.values(graph.fixtures)) {
      if (fixture.space_id === spaceId) {
        spaceFixtureIds.add(fixture.id);
      }
    }
    for (const edge of graph.edges.targets) {
      if (spaceFixtureIds.has(edge.fixture_id) && Object.hasOwn(graph.tasks, edge.entity_id)) {
        candidateTaskIds.add(edge.entity_id);
      }
    }
  } else {
    const fixtureId = boundEntityId;
    if (getOwnRecordValue(graph.fixtures, fixtureId) === undefined) {
      return { recurring_total: 0, recurring_due_count: 0, recurring_overdue_count: 0 };
    }
    for (const edge of graph.edges.targets) {
      if (edge.fixture_id === fixtureId && Object.hasOwn(graph.tasks, edge.entity_id)) {
        candidateTaskIds.add(edge.entity_id);
      }
    }
  }

  return tallyRecurringTasks(candidateTaskIds, graph, derived.tasks);
}

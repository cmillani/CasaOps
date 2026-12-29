import {
  type CasaOpsGraph,
  compareIds,
  compareStringsDeterministic,
  type Deliverable,
  type DerivedGraphState,
  type EntityId,
  type Fixture,
  getOwnRecordValue,
} from "../../domain";

export interface FixtureAddWorkState {
  readonly fixture: Fixture;
  readonly openDeliverables: readonly Deliverable[];
  readonly defaultMode: "new_deliverable" | "existing_single" | "existing_multi";
  readonly defaultDeliverableId: EntityId | null;
}

export function resolveFixtureAddWorkState(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  fixtureId: EntityId,
): FixtureAddWorkState | null {
  const fixture = getOwnRecordValue(graph.fixtures, fixtureId);
  if (fixture === undefined) {
    return null;
  }

  const seenIds = new Set<EntityId>();
  const openDeliverables: Deliverable[] = [];

  for (const edge of graph.edges.targets) {
    if (edge.fixture_id !== fixtureId || seenIds.has(edge.deliverable_id)) {
      continue;
    }
    const deliverable = getOwnRecordValue(graph.deliverables, edge.deliverable_id);
    if (deliverable === undefined) {
      continue;
    }
    if (
      deliverable.status === "done" ||
      deliverable.status === "canceled" ||
      deliverable.status === "deferred"
    ) {
      continue;
    }
    const derivedDeliverable = getOwnRecordValue(derived.deliverables, deliverable.id);
    if (derivedDeliverable?.is_effectively_deferred === true) {
      continue;
    }
    seenIds.add(deliverable.id);
    openDeliverables.push(deliverable);
  }

  // Sort most-recently-updated first, with deterministic id tie-breaker
  openDeliverables.sort((a, b) => {
    const updatedDiff = compareStringsDeterministic(b.updated_at, a.updated_at);
    if (updatedDiff !== 0) {
      return updatedDiff;
    }
    return compareIds(a.id, b.id);
  });

  if (openDeliverables.length === 0) {
    return {
      fixture,
      openDeliverables,
      defaultMode: "new_deliverable",
      defaultDeliverableId: null,
    };
  }

  const first = openDeliverables[0];
  if (openDeliverables.length === 1 && first !== undefined) {
    return {
      fixture,
      openDeliverables,
      defaultMode: "existing_single",
      defaultDeliverableId: first.id,
    };
  }

  return {
    fixture,
    openDeliverables,
    defaultMode: "existing_multi",
    defaultDeliverableId: first?.id ?? null,
  };
}

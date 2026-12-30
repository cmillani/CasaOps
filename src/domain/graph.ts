import { err, ok, type Result } from "./result";
import { validateEntityId } from "./snapshot";
import type {
  BlockableEntityType,
  CancellationReview,
  CasaOpsGraph,
  CoreEntity,
  Deliverable,
  DeliveryExecutionType,
  DomainError,
  EntityId,
  EntityType,
  ExecutionType,
  Fixture,
  Gate,
  HasContactEdge,
  MutationContext,
  Priority,
  Task,
} from "./types";

export const PRIORITY_RANK: Readonly<Record<Priority, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

export const DELIVERY_EXECUTION_TYPES: ReadonlySet<ExecutionType> = new Set<ExecutionType>([
  "diy",
  "purchase",
  "vendor",
]);

export function rankPriority(priority: Priority): number {
  return PRIORITY_RANK[priority];
}

export function isDeliveryExecutionType(
  executionType: ExecutionType | null,
): executionType is DeliveryExecutionType {
  return executionType !== null && DELIVERY_EXECUTION_TYPES.has(executionType);
}

export function compareIds(a: EntityId, b: EntityId): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareStringsDeterministic(a: string, b: string): number {
  const ci = a.toLowerCase().localeCompare(b.toLowerCase(), "en");
  if (ci !== 0) {
    return ci;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

export function createEmptyGraph(): CasaOpsGraph {
  return {
    spaces: {},
    gates: {},
    deliverables: {},
    tasks: {},
    bundles: {},
    contacts: {},
    fixtures: {},
    edges: {
      depends_on: [],
      fulfills: [],
      advances: [],
      in_space: [],
      in_bundle: [],
      has_contact: [],
      targets: [],
    },
    timeline: [],
    reference_specs: [],
    cancellation_reviews: [],
    floor_plans: [],
    regions: [],
  };
}

export function getOwnRecordValue<T>(
  record: Readonly<Record<EntityId, T>>,
  id: EntityId,
): T | undefined {
  return Object.hasOwn(record, id) ? record[id] : undefined;
}

export function setOwnRecordValue<T>(record: Record<EntityId, T>, id: EntityId, value: T): void {
  Object.defineProperty(record, id, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export type EntityLookup =
  | { readonly type: "space"; readonly entity: CasaOpsGraph["spaces"][EntityId] }
  | { readonly type: "gate"; readonly entity: Gate }
  | { readonly type: "deliverable"; readonly entity: Deliverable }
  | { readonly type: "task"; readonly entity: Task }
  | { readonly type: "bundle"; readonly entity: CasaOpsGraph["bundles"][EntityId] }
  | { readonly type: "contact"; readonly entity: CasaOpsGraph["contacts"][EntityId] }
  | { readonly type: "fixture"; readonly entity: Fixture };

export function getEntity(graph: CasaOpsGraph, id: EntityId): EntityLookup | null {
  const space = getOwnRecordValue(graph.spaces, id);
  if (space !== undefined) {
    return { type: "space", entity: space };
  }
  const gate = getOwnRecordValue(graph.gates, id);
  if (gate !== undefined) {
    return { type: "gate", entity: gate };
  }
  const deliverable = getOwnRecordValue(graph.deliverables, id);
  if (deliverable !== undefined) {
    return { type: "deliverable", entity: deliverable };
  }
  const task = getOwnRecordValue(graph.tasks, id);
  if (task !== undefined) {
    return { type: "task", entity: task };
  }
  const bundle = getOwnRecordValue(graph.bundles, id);
  if (bundle !== undefined) {
    return { type: "bundle", entity: bundle };
  }
  const contact = getOwnRecordValue(graph.contacts, id);
  if (contact !== undefined) {
    return { type: "contact", entity: contact };
  }
  const fixture = getOwnRecordValue(graph.fixtures, id);
  if (fixture !== undefined) {
    return { type: "fixture", entity: fixture };
  }
  return null;
}

export function getEntityType(graph: CasaOpsGraph, id: EntityId): EntityType | null {
  const found = getEntity(graph, id);
  return found === null ? null : found.type;
}

export function getEntityTitle(graph: CasaOpsGraph, id: EntityId): string | null {
  const found = getEntity(graph, id);
  if (found === null) {
    return null;
  }
  return found.type === "contact" ? found.entity.name : found.entity.title;
}

export function getCoreEntityTitle(_type: EntityType, entity: CoreEntity): string {
  return "name" in entity ? entity.name : entity.title;
}

export function hasEntityId(graph: CasaOpsGraph, id: EntityId): boolean {
  return getEntity(graph, id) !== null;
}

export function isBlockableType(type: EntityType): type is BlockableEntityType {
  return type === "gate" || type === "deliverable" || type === "task";
}

export function isResolvedGate(gate: Gate): boolean {
  return gate.status === "unlocked";
}

export function isResolvedDeliverable(deliverable: Deliverable): boolean {
  return deliverable.status === "done" || deliverable.status === "canceled";
}

export function isResolvedTask(task: Task): boolean {
  return task.status === "done" || task.status === "canceled";
}

export function isResolvedNode(graph: CasaOpsGraph, id: EntityId): boolean {
  const gate = getOwnRecordValue(graph.gates, id);
  if (gate !== undefined) {
    return isResolvedGate(gate);
  }
  const deliverable = getOwnRecordValue(graph.deliverables, id);
  if (deliverable !== undefined) {
    return isResolvedDeliverable(deliverable);
  }
  const task = getOwnRecordValue(graph.tasks, id);
  if (task !== undefined) {
    return isResolvedTask(task);
  }
  return false;
}

export function resolveNewEntityId(
  graph: CasaOpsGraph,
  explicitId: EntityId | undefined,
  ctx: MutationContext,
  reservedIds?: ReadonlySet<EntityId>,
): Result<EntityId, DomainError> {
  let rawId: EntityId;
  if (explicitId !== undefined) {
    rawId = explicitId;
  } else {
    if (ctx.nextId === undefined) {
      return err({
        code: "MISSING_ID_GENERATOR",
        message: "Mutation requires ctx.nextId when no explicit entity ID is supplied.",
      });
    }
    rawId = ctx.nextId();
  }

  const validated = validateEntityId(rawId);
  if (!validated.ok) {
    return err({
      code: "INVALID_ENTITY_ID",
      message: validated.error.message,
    });
  }

  const id = validated.value;
  if (hasEntityId(graph, id) || reservedIds?.has(id)) {
    return err({
      code: "DUPLICATE_ENTITY_ID",
      entity_id: id,
      message: `Entity identifier "${id}" already exists in the graph.`,
    });
  }

  return ok(id);
}

export function resolveAuxiliaryId(
  existingIds: ReadonlySet<EntityId>,
  explicitId: EntityId | undefined,
  ctx: MutationContext,
  collectionName: string,
): Result<EntityId, DomainError> {
  let rawId: EntityId;
  if (explicitId !== undefined) {
    rawId = explicitId;
  } else {
    if (ctx.nextId === undefined) {
      return err({
        code: "MISSING_ID_GENERATOR",
        message: `Mutation requires ctx.nextId to generate a new ${collectionName} identifier.`,
      });
    }
    rawId = ctx.nextId();
  }

  const validated = validateEntityId(rawId);
  if (!validated.ok) {
    return err({
      code: "INVALID_ENTITY_ID",
      message: validated.error.message,
    });
  }

  const id = validated.value;
  if (existingIds.has(id)) {
    return err({
      code: "DUPLICATE_ENTITY_ID",
      entity_id: id,
      message: `Identifier "${id}" already exists in ${collectionName}.`,
    });
  }

  return ok(id);
}

export interface GraphIndex {
  readonly entityTypeById: ReadonlyMap<EntityId, EntityType>;
  readonly blockableIds: readonly EntityId[];
  readonly spaceChildren: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly gateChildren: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly taskChildren: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly spaceFixtures: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly dependsOnTargets: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly dependsOnDependents: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly fulfillsDeliverables: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly fulfillsTasks: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly advancesGates: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly advancesTasks: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly entitySpaces: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly spaceEntities: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly entityBundles: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly bundleEntities: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly entityContacts: ReadonlyMap<EntityId, readonly HasContactEdge[]>;
  readonly contactEntities: ReadonlyMap<EntityId, readonly HasContactEdge[]>;
  readonly deliverableTargets: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly fixtureTargetDeliverables: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly taskTargets: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly fixtureTargetTasks: ReadonlyMap<EntityId, readonly EntityId[]>;
  readonly activeCancellationReviewsByDependent: ReadonlyMap<
    EntityId,
    readonly CancellationReview[]
  >;
}

function pushToArrayMap<V>(map: Map<EntityId, V[]>, key: EntityId, value: V): void {
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [value]);
  } else {
    list.push(value);
  }
}

function sortIdValues(map: Map<EntityId, EntityId[]>): ReadonlyMap<EntityId, readonly EntityId[]> {
  for (const list of map.values()) {
    list.sort(compareIds);
  }
  return map;
}

export function buildGraphIndex(graph: CasaOpsGraph): GraphIndex {
  const entityTypeById = new Map<EntityId, EntityType>();
  const blockableIds: EntityId[] = [];

  const spaceChildren = new Map<EntityId, EntityId[]>();
  const gateChildren = new Map<EntityId, EntityId[]>();
  const taskChildren = new Map<EntityId, EntityId[]>();
  const spaceFixtures = new Map<EntityId, EntityId[]>();

  for (const space of Object.values(graph.spaces)) {
    entityTypeById.set(space.id, "space");
    if (space.parent_id !== null) {
      pushToArrayMap(spaceChildren, space.parent_id, space.id);
    }
  }
  for (const gate of Object.values(graph.gates)) {
    entityTypeById.set(gate.id, "gate");
    blockableIds.push(gate.id);
    if (gate.parent_id !== null) {
      pushToArrayMap(gateChildren, gate.parent_id, gate.id);
    }
  }
  for (const deliverable of Object.values(graph.deliverables)) {
    entityTypeById.set(deliverable.id, "deliverable");
    blockableIds.push(deliverable.id);
  }
  for (const task of Object.values(graph.tasks)) {
    entityTypeById.set(task.id, "task");
    blockableIds.push(task.id);
    if (task.parent_id !== null) {
      pushToArrayMap(taskChildren, task.parent_id, task.id);
    }
  }
  for (const bundle of Object.values(graph.bundles)) {
    entityTypeById.set(bundle.id, "bundle");
  }
  for (const contact of Object.values(graph.contacts)) {
    entityTypeById.set(contact.id, "contact");
  }
  for (const fixture of Object.values(graph.fixtures)) {
    entityTypeById.set(fixture.id, "fixture");
    pushToArrayMap(spaceFixtures, fixture.space_id, fixture.id);
  }

  blockableIds.sort(compareIds);

  const dependsOnTargets = new Map<EntityId, EntityId[]>();
  const dependsOnDependents = new Map<EntityId, EntityId[]>();
  for (const edge of graph.edges.depends_on) {
    pushToArrayMap(dependsOnTargets, edge.from_id, edge.to_id);
    pushToArrayMap(dependsOnDependents, edge.to_id, edge.from_id);
  }

  const fulfillsDeliverables = new Map<EntityId, EntityId[]>();
  const fulfillsTasks = new Map<EntityId, EntityId[]>();
  for (const edge of graph.edges.fulfills) {
    pushToArrayMap(fulfillsDeliverables, edge.task_id, edge.deliverable_id);
    pushToArrayMap(fulfillsTasks, edge.deliverable_id, edge.task_id);
  }

  const advancesGates = new Map<EntityId, EntityId[]>();
  const advancesTasks = new Map<EntityId, EntityId[]>();
  for (const edge of graph.edges.advances) {
    pushToArrayMap(advancesGates, edge.task_id, edge.gate_id);
    pushToArrayMap(advancesTasks, edge.gate_id, edge.task_id);
  }

  const entitySpaces = new Map<EntityId, EntityId[]>();
  const spaceEntities = new Map<EntityId, EntityId[]>();
  for (const edge of graph.edges.in_space) {
    pushToArrayMap(entitySpaces, edge.entity_id, edge.space_id);
    pushToArrayMap(spaceEntities, edge.space_id, edge.entity_id);
  }

  const entityBundles = new Map<EntityId, EntityId[]>();
  const bundleEntities = new Map<EntityId, EntityId[]>();
  for (const edge of graph.edges.in_bundle) {
    pushToArrayMap(entityBundles, edge.entity_id, edge.bundle_id);
    pushToArrayMap(bundleEntities, edge.bundle_id, edge.entity_id);
  }

  const entityContacts = new Map<EntityId, HasContactEdge[]>();
  const contactEntities = new Map<EntityId, HasContactEdge[]>();
  for (const edge of graph.edges.has_contact) {
    pushToArrayMap(entityContacts, edge.entity_id, edge);
    pushToArrayMap(contactEntities, edge.contact_id, edge);
  }

  const deliverableTargets = new Map<EntityId, EntityId[]>();
  const fixtureTargetDeliverables = new Map<EntityId, EntityId[]>();
  const taskTargets = new Map<EntityId, EntityId[]>();
  const fixtureTargetTasks = new Map<EntityId, EntityId[]>();
  for (const edge of graph.edges.targets) {
    if (Object.hasOwn(graph.deliverables, edge.entity_id)) {
      pushToArrayMap(deliverableTargets, edge.entity_id, edge.fixture_id);
      pushToArrayMap(fixtureTargetDeliverables, edge.fixture_id, edge.entity_id);
    } else if (Object.hasOwn(graph.tasks, edge.entity_id)) {
      pushToArrayMap(taskTargets, edge.entity_id, edge.fixture_id);
      pushToArrayMap(fixtureTargetTasks, edge.fixture_id, edge.entity_id);
    }
  }

  const activeCancellationReviewsByDependent = new Map<EntityId, CancellationReview[]>();
  for (const review of graph.cancellation_reviews) {
    if (review.dismissed_at === null) {
      pushToArrayMap(activeCancellationReviewsByDependent, review.dependent_id, review);
    }
  }

  return {
    entityTypeById,
    blockableIds,
    spaceChildren: sortIdValues(spaceChildren),
    gateChildren: sortIdValues(gateChildren),
    taskChildren: sortIdValues(taskChildren),
    spaceFixtures: sortIdValues(spaceFixtures),
    dependsOnTargets: sortIdValues(dependsOnTargets),
    dependsOnDependents: sortIdValues(dependsOnDependents),
    fulfillsDeliverables: sortIdValues(fulfillsDeliverables),
    fulfillsTasks: sortIdValues(fulfillsTasks),
    advancesGates: sortIdValues(advancesGates),
    advancesTasks: sortIdValues(advancesTasks),
    entitySpaces: sortIdValues(entitySpaces),
    spaceEntities: sortIdValues(spaceEntities),
    entityBundles: sortIdValues(entityBundles),
    bundleEntities: sortIdValues(bundleEntities),
    entityContacts,
    contactEntities,
    deliverableTargets: sortIdValues(deliverableTargets),
    fixtureTargetDeliverables: sortIdValues(fixtureTargetDeliverables),
    taskTargets: sortIdValues(taskTargets),
    fixtureTargetTasks: sortIdValues(fixtureTargetTasks),
    activeCancellationReviewsByDependent,
  };
}

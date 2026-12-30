import { getEntity } from "../graph";
import { err, ok, type Result } from "../result";
import { checkCandidateEdge } from "../simulators/candidateEdge";
import type {
  BundleContactRole,
  CandidateEdgeCheck,
  CasaOpsGraph,
  DomainError,
  EntityId,
  GraphMutationOutput,
  MutationContext,
} from "../types";

const BUNDLE_CONTACT_ROLES: readonly BundleContactRole[] = ["candidate", "selected", "rejected"];

function validateNullableBundleContactRole(
  role: unknown,
): Result<BundleContactRole | null, DomainError> {
  if (role === null) {
    return ok(null);
  }
  for (const candidate of BUNDLE_CONTACT_ROLES) {
    if (role === candidate) {
      return ok(candidate);
    }
  }
  return err({
    code: "INVALID_FIELD",
    message: `Field "role" has invalid bundle contact role "${String(role)}".`,
  });
}

function candidateCheckToDomainError(
  graph: CasaOpsGraph,
  subjectId: EntityId,
  targetId: EntityId,
  check: Extract<CandidateEdgeCheck, { readonly allowed: false }>,
): DomainError {
  const entityId =
    check.code === "ENTITY_NOT_FOUND"
      ? getEntity(graph, subjectId) === null
        ? subjectId
        : targetId
      : subjectId;

  return {
    code: check.code,
    message: check.message,
    entity_id: entityId,
    ...(check.cycle !== undefined ? { cycle: check.cycle } : {}),
  };
}

export function addDependency(
  graph: CasaOpsGraph,
  fromId: EntityId,
  toId: EntityId,
): Result<GraphMutationOutput, DomainError> {
  const check = checkCandidateEdge(graph, {
    type: "depends_on",
    from_id: fromId,
    to_id: toId,
  });
  if (!check.allowed) {
    return err(candidateCheckToDomainError(graph, fromId, toId, check));
  }

  return ok({
    graph: {
      ...graph,
      edges: {
        ...graph.edges,
        depends_on: [...graph.edges.depends_on, { from_id: fromId, to_id: toId }],
      },
    },
  });
}

export function removeDependency(
  graph: CasaOpsGraph,
  fromId: EntityId,
  toId: EntityId,
): Result<GraphMutationOutput, DomainError> {
  const next = graph.edges.depends_on.filter(
    (edge) => !(edge.from_id === fromId && edge.to_id === toId),
  );
  if (next.length === graph.edges.depends_on.length) {
    return ok({ graph });
  }

  return ok({
    graph: {
      ...graph,
      edges: {
        ...graph.edges,
        depends_on: next,
      },
    },
  });
}

export function addFulfills(
  graph: CasaOpsGraph,
  taskId: EntityId,
  deliverableId: EntityId,
): Result<GraphMutationOutput, DomainError> {
  const check = checkCandidateEdge(graph, {
    type: "fulfills",
    task_id: taskId,
    deliverable_id: deliverableId,
  });
  if (!check.allowed) {
    return err(candidateCheckToDomainError(graph, taskId, deliverableId, check));
  }

  return ok({
    graph: {
      ...graph,
      edges: {
        ...graph.edges,
        fulfills: [...graph.edges.fulfills, { task_id: taskId, deliverable_id: deliverableId }],
      },
    },
  });
}

export function removeFulfills(
  graph: CasaOpsGraph,
  taskId: EntityId,
  deliverableId: EntityId,
): Result<GraphMutationOutput, DomainError> {
  const next = graph.edges.fulfills.filter(
    (edge) => !(edge.task_id === taskId && edge.deliverable_id === deliverableId),
  );
  if (next.length === graph.edges.fulfills.length) {
    return ok({ graph });
  }

  return ok({
    graph: {
      ...graph,
      edges: {
        ...graph.edges,
        fulfills: next,
      },
    },
  });
}

export function addAdvances(
  graph: CasaOpsGraph,
  taskId: EntityId,
  gateId: EntityId,
): Result<GraphMutationOutput, DomainError> {
  const check = checkCandidateEdge(graph, {
    type: "advances",
    task_id: taskId,
    gate_id: gateId,
  });
  if (!check.allowed) {
    return err(candidateCheckToDomainError(graph, taskId, gateId, check));
  }

  return ok({
    graph: {
      ...graph,
      edges: {
        ...graph.edges,
        advances: [...graph.edges.advances, { task_id: taskId, gate_id: gateId }],
      },
    },
  });
}

export function removeAdvances(
  graph: CasaOpsGraph,
  taskId: EntityId,
  gateId: EntityId,
): Result<GraphMutationOutput, DomainError> {
  const next = graph.edges.advances.filter(
    (edge) => !(edge.task_id === taskId && edge.gate_id === gateId),
  );
  if (next.length === graph.edges.advances.length) {
    return ok({ graph });
  }

  return ok({
    graph: {
      ...graph,
      edges: {
        ...graph.edges,
        advances: next,
      },
    },
  });
}

export function addInSpace(
  graph: CasaOpsGraph,
  entityId: EntityId,
  spaceId: EntityId,
): Result<GraphMutationOutput, DomainError> {
  const entityLookup = getEntity(graph, entityId);
  if (entityLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: entityId,
      message: `Entity "${entityId}" does not exist in the graph.`,
    });
  }

  const spaceLookup = getEntity(graph, spaceId);
  if (spaceLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: spaceId,
      message: `Space "${spaceId}" does not exist in the graph.`,
    });
  }

  if (entityLookup.type !== "deliverable" && entityLookup.type !== "task") {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: entityId,
      message: `in_space requires a Deliverable or Task entity, got ${entityLookup.type}.`,
    });
  }

  if (spaceLookup.type !== "space") {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: spaceId,
      message: `in_space target "${spaceId}" must be a Space, got ${spaceLookup.type}.`,
    });
  }

  if (
    graph.edges.in_space.some((edge) => edge.entity_id === entityId && edge.space_id === spaceId)
  ) {
    return err({
      code: "DUPLICATE_EDGE",
      entity_id: entityId,
      message: `Relationship in_space(${entityId}, ${spaceId}) already exists.`,
    });
  }

  return ok({
    graph: {
      ...graph,
      edges: {
        ...graph.edges,
        in_space: [...graph.edges.in_space, { entity_id: entityId, space_id: spaceId }],
      },
    },
  });
}

export function removeInSpace(
  graph: CasaOpsGraph,
  entityId: EntityId,
  spaceId: EntityId,
): Result<GraphMutationOutput, DomainError> {
  const next = graph.edges.in_space.filter(
    (edge) => !(edge.entity_id === entityId && edge.space_id === spaceId),
  );
  if (next.length === graph.edges.in_space.length) {
    return ok({ graph });
  }

  return ok({
    graph: {
      ...graph,
      edges: {
        ...graph.edges,
        in_space: next,
      },
    },
  });
}

export function addInBundle(
  graph: CasaOpsGraph,
  entityId: EntityId,
  bundleId: EntityId,
): Result<GraphMutationOutput, DomainError> {
  const entityLookup = getEntity(graph, entityId);
  if (entityLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: entityId,
      message: `Entity "${entityId}" does not exist in the graph.`,
    });
  }

  const bundleLookup = getEntity(graph, bundleId);
  if (bundleLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: bundleId,
      message: `Bundle "${bundleId}" does not exist in the graph.`,
    });
  }

  if (entityLookup.type !== "deliverable" && entityLookup.type !== "task") {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: entityId,
      message: `in_bundle requires a Deliverable or Task entity (Gate is strictly excluded), got ${entityLookup.type}.`,
    });
  }

  if (bundleLookup.type !== "bundle") {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: bundleId,
      message: `in_bundle target "${bundleId}" must be a Bundle, got ${bundleLookup.type}.`,
    });
  }

  if (
    graph.edges.in_bundle.some((edge) => edge.entity_id === entityId && edge.bundle_id === bundleId)
  ) {
    return err({
      code: "DUPLICATE_EDGE",
      entity_id: entityId,
      message: `Relationship in_bundle(${entityId}, ${bundleId}) already exists.`,
    });
  }

  return ok({
    graph: {
      ...graph,
      edges: {
        ...graph.edges,
        in_bundle: [...graph.edges.in_bundle, { entity_id: entityId, bundle_id: bundleId }],
      },
    },
  });
}

export function removeInBundle(
  graph: CasaOpsGraph,
  entityId: EntityId,
  bundleId: EntityId,
): Result<GraphMutationOutput, DomainError> {
  const next = graph.edges.in_bundle.filter(
    (edge) => !(edge.entity_id === entityId && edge.bundle_id === bundleId),
  );
  if (next.length === graph.edges.in_bundle.length) {
    return ok({ graph });
  }

  return ok({
    graph: {
      ...graph,
      edges: {
        ...graph.edges,
        in_bundle: next,
      },
    },
  });
}

export function addHasContact(
  graph: CasaOpsGraph,
  entityId: EntityId,
  contactId: EntityId,
  role: BundleContactRole | null = null,
): Result<GraphMutationOutput, DomainError> {
  const entityLookup = getEntity(graph, entityId);
  if (entityLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: entityId,
      message: `Entity "${entityId}" does not exist in the graph.`,
    });
  }

  const contactLookup = getEntity(graph, contactId);
  if (contactLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: contactId,
      message: `Contact "${contactId}" does not exist in the graph.`,
    });
  }

  if (
    entityLookup.type !== "gate" &&
    entityLookup.type !== "task" &&
    entityLookup.type !== "bundle"
  ) {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: entityId,
      message: `has_contact requires a Gate, Task, or Bundle entity, got ${entityLookup.type}.`,
    });
  }

  if (contactLookup.type !== "contact") {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: contactId,
      message: `has_contact target "${contactId}" must be a Contact, got ${contactLookup.type}.`,
    });
  }

  const roleRes = validateNullableBundleContactRole(role);
  if (!roleRes.ok) {
    return roleRes;
  }

  if (entityLookup.type !== "bundle" && roleRes.value !== null) {
    return err({
      code: "INVALID_FIELD",
      entity_id: entityId,
      message: `Non-null contact role "${roleRes.value}" is only allowed on Bundle entities, got ${entityLookup.type}.`,
    });
  }

  if (
    graph.edges.has_contact.some(
      (edge) => edge.entity_id === entityId && edge.contact_id === contactId,
    )
  ) {
    return err({
      code: "DUPLICATE_EDGE",
      entity_id: entityId,
      message: `Relationship has_contact(${entityId}, ${contactId}) already exists.`,
    });
  }

  return ok({
    graph: {
      ...graph,
      edges: {
        ...graph.edges,
        has_contact: [
          ...graph.edges.has_contact,
          { entity_id: entityId, contact_id: contactId, role: roleRes.value },
        ],
      },
    },
  });
}

export function updateBundleContactRole(
  graph: CasaOpsGraph,
  bundleId: EntityId,
  contactId: EntityId,
  role: BundleContactRole | null,
): Result<GraphMutationOutput, DomainError> {
  const bundleLookup = getEntity(graph, bundleId);
  if (bundleLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: bundleId,
      message: `Bundle "${bundleId}" does not exist in the graph.`,
    });
  }
  if (bundleLookup.type !== "bundle") {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: bundleId,
      message: `updateBundleContactRole requires a Bundle entity, got ${bundleLookup.type}.`,
    });
  }

  const contactLookup = getEntity(graph, contactId);
  if (contactLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: contactId,
      message: `Contact "${contactId}" does not exist in the graph.`,
    });
  }
  if (contactLookup.type !== "contact") {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: contactId,
      message: `updateBundleContactRole target "${contactId}" must be a Contact, got ${contactLookup.type}.`,
    });
  }

  const roleRes = validateNullableBundleContactRole(role);
  if (!roleRes.ok) {
    return roleRes;
  }

  const edgeIndex = graph.edges.has_contact.findIndex(
    (edge) => edge.entity_id === bundleId && edge.contact_id === contactId,
  );
  if (edgeIndex === -1) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: bundleId,
      message: `Contact link has_contact(${bundleId}, ${contactId}) does not exist.`,
    });
  }

  const existingEdge = graph.edges.has_contact[edgeIndex];
  if (existingEdge !== undefined && existingEdge.role === roleRes.value) {
    return ok({ graph });
  }

  const nextHasContact = graph.edges.has_contact.map((edge, index) =>
    index === edgeIndex ? { ...edge, role: roleRes.value } : edge,
  );

  return ok({
    graph: {
      ...graph,
      edges: {
        ...graph.edges,
        has_contact: nextHasContact,
      },
    },
  });
}

export function removeHasContact(
  graph: CasaOpsGraph,
  entityId: EntityId,
  contactId: EntityId,
): Result<GraphMutationOutput, DomainError> {
  const next = graph.edges.has_contact.filter(
    (edge) => !(edge.entity_id === entityId && edge.contact_id === contactId),
  );
  if (next.length === graph.edges.has_contact.length) {
    return ok({ graph });
  }

  return ok({
    graph: {
      ...graph,
      edges: {
        ...graph.edges,
        has_contact: next,
      },
    },
  });
}

export function addTargets(
  graph: CasaOpsGraph,
  entityId: EntityId,
  fixtureId: EntityId,
  _ctx?: MutationContext,
): Result<GraphMutationOutput, DomainError> {
  const entityLookup = getEntity(graph, entityId);
  if (entityLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: entityId,
      message: `Entity "${entityId}" does not exist in the graph.`,
    });
  }

  const fixtureLookup = getEntity(graph, fixtureId);
  if (fixtureLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: fixtureId,
      message: `Fixture "${fixtureId}" does not exist in the graph.`,
    });
  }

  if (entityLookup.type !== "deliverable" && entityLookup.type !== "task") {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: entityId,
      message: `targets requires a Deliverable or standalone Task source, got ${entityLookup.type}.`,
    });
  }

  if (fixtureLookup.type !== "fixture") {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: fixtureId,
      message: `targets target "${fixtureId}" must be a Fixture, got ${fixtureLookup.type}.`,
    });
  }

  if (
    entityLookup.type === "task" &&
    graph.edges.fulfills.some((edge) => edge.task_id === entityId)
  ) {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: entityId,
      message: "Tasks linked to a renovation deliverable reach fixtures through that deliverable.",
    });
  }

  if (
    graph.edges.targets.some((edge) => edge.entity_id === entityId && edge.fixture_id === fixtureId)
  ) {
    return err({
      code: "DUPLICATE_EDGE",
      entity_id: entityId,
      message: `Relationship targets(${entityId}, ${fixtureId}) already exists.`,
    });
  }

  return ok({
    graph: {
      ...graph,
      edges: {
        ...graph.edges,
        targets: [...graph.edges.targets, { entity_id: entityId, fixture_id: fixtureId }],
      },
    },
  });
}

export function removeTargets(
  graph: CasaOpsGraph,
  entityId: EntityId,
  fixtureId: EntityId,
  _ctx?: MutationContext,
): Result<GraphMutationOutput, DomainError> {
  const next = graph.edges.targets.filter(
    (edge) => !(edge.entity_id === entityId && edge.fixture_id === fixtureId),
  );
  if (next.length === graph.edges.targets.length) {
    return ok({ graph });
  }

  return ok({
    graph: {
      ...graph,
      edges: {
        ...graph.edges,
        targets: next,
      },
    },
  });
}

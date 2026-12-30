import {
  type EntityLookup,
  getEntity,
  getOwnRecordValue,
  resolveNewEntityId,
  setOwnRecordValue,
} from "../graph";
import { err, ok, type Result } from "../result";
import { checkCandidateEdge } from "../simulators/candidateEdge";
import { validateIsoDate, validateIsoTimestamp, validateNonEmptyText } from "../temporal";
import type {
  Bundle,
  BundleKind,
  CandidateEdgeCheck,
  CasaOpsGraph,
  Contact,
  CreateBundleInput,
  CreateContactInput,
  CreateDeliverableInput,
  CreateFixtureInput,
  CreateGateInput,
  CreateSpaceInput,
  CreateTaskInput,
  Deliverable,
  DeliverableStatus,
  DomainError,
  EntityId,
  EntityMutationOutput,
  ExecutionType,
  Fixture,
  FixtureKind,
  Gate,
  GateBallInCourt,
  GateStatus,
  GraphMutationOutput,
  IsoDate,
  IsoTimestamp,
  MutationContext,
  Priority,
  Space,
  Task,
  TaskBallInCourt,
  TaskStatus,
  UpdateBundlePatch,
  UpdateContactPatch,
  UpdateDeliverablePatch,
  UpdateFixturePatch,
  UpdateGatePatch,
  UpdateSpacePatch,
  UpdateTaskPatch,
} from "../types";
import { validateCreateTaskGuards, validateUpdateTaskRecurrence } from "./recurrenceGuards";

const PRIORITIES: readonly Priority[] = ["P0", "P1", "P2", "P3"];
const EXECUTION_TYPES: readonly ExecutionType[] = [
  "diy",
  "outreach",
  "purchase",
  "vendor",
  "coordination",
  "discovery",
];
const GATE_STATUSES: readonly GateStatus[] = ["locked", "unlocked"];
const DELIVERABLE_STATUSES: readonly DeliverableStatus[] = [
  "planned",
  "in_progress",
  "deferred",
  "done",
  "canceled",
];
const TASK_STATUSES: readonly TaskStatus[] = [
  "todo",
  "in_progress",
  "deferred",
  "done",
  "canceled",
];
const GATE_BALL_IN_COURT: readonly GateBallInCourt[] = ["me", "external", "none"];
const TASK_BALL_IN_COURT: readonly TaskBallInCourt[] = ["me", "external"];
const BUNDLE_KINDS: readonly BundleKind[] = ["vendor_quote", "work_window", "purchase_batch"];
const FIXTURE_KINDS: readonly FixtureKind[] = [
  "appliance",
  "cabinetry",
  "furniture",
  "plumbing_fixture",
  "lighting",
  "electrical",
  "opening",
  "other",
];

function withRecordEntry<T>(
  record: Readonly<Record<EntityId, T>>,
  id: EntityId,
  value: T,
): Readonly<Record<EntityId, T>> {
  const next: Record<EntityId, T> = { ...record };
  setOwnRecordValue(next, id, value);
  return next;
}

function validateUpdateHeader<TEntity>(
  record: Readonly<Record<EntityId, TEntity>>,
  entityId: EntityId,
  entityLabel: string,
  ctx: MutationContext,
): Result<{ readonly now: IsoTimestamp; readonly existing: TEntity }, DomainError> {
  const nowRes = validateIsoTimestamp(ctx.now);
  if (!nowRes.ok) {
    return nowRes;
  }
  const existing = getOwnRecordValue(record, entityId);
  if (existing === undefined) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: entityId,
      message: `${entityLabel} "${entityId}" does not exist in the graph.`,
    });
  }
  return ok({ now: nowRes.value, existing });
}

function validateOptionalTitle(
  value: string | undefined,
  fieldName: string,
  fallback: string,
): Result<string, DomainError> {
  return value !== undefined ? validateNonEmptyText(value, fieldName) : ok(fallback);
}

function validateStringField(
  value: unknown,
  fieldName: string,
  fallback: string,
): Result<string, DomainError> {
  if (value === undefined) {
    return ok(fallback);
  }
  if (typeof value !== "string") {
    return err({
      code: "INVALID_FIELD",
      message: `Field "${fieldName}" must be a string.`,
    });
  }
  return ok(value);
}

function validateEnumField<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fieldName: string,
  fallback?: T,
): Result<T, DomainError> {
  if (value === undefined && fallback !== undefined) {
    return ok(fallback);
  }
  for (const candidate of allowed) {
    if (value === candidate) {
      return ok(candidate);
    }
  }
  return err({
    code: "INVALID_FIELD",
    message: `Field "${fieldName}" has invalid value "${String(value)}".`,
  });
}

function validateNullableEnumField<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fieldName: string,
  fallback: T | null = null,
): Result<T | null, DomainError> {
  if (value === undefined) {
    return ok(fallback);
  }
  if (value === null) {
    return ok(null);
  }
  return validateEnumField(value, allowed, fieldName);
}

function validateNullableIsoDateField(
  value: unknown,
  fieldName: string,
  fallback: IsoDate | null = null,
): Result<IsoDate | null, DomainError> {
  if (value === undefined) {
    return ok(fallback);
  }
  if (value === null) {
    return ok(null);
  }
  if (typeof value !== "string") {
    return err({
      code: "INVALID_DATE",
      message: `Field "${fieldName}" must be a valid YYYY-MM-DD date or null.`,
    });
  }
  return validateIsoDate(value);
}

type HierarchicalType = "space" | "gate" | "task";

function validateNewParent<TType extends HierarchicalType>(
  graph: CasaOpsGraph,
  explicitId: EntityId | undefined,
  expectedType: TType,
  parentId: EntityId | null,
): Result<Extract<EntityLookup, { readonly type: TType }> | null, DomainError> {
  if (parentId === null) {
    return ok(null);
  }
  if (explicitId !== undefined && parentId === explicitId) {
    return err({
      code: "SELF_REFERENCE",
      entity_id: explicitId,
      message: `Entity "${explicitId}" cannot be its own parent.`,
    });
  }
  const parentLookup = getEntity(graph, parentId);
  if (parentLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: parentId,
      message: `Parent ${expectedType} "${parentId}" does not exist in the graph.`,
    });
  }
  if (parentLookup.type !== expectedType) {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: parentId,
      message: `Parent "${parentId}" must be a ${expectedType}, got ${parentLookup.type}.`,
    });
  }
  return ok(parentLookup as Extract<EntityLookup, { readonly type: TType }>);
}

function candidateCheckToDomainError(
  check: Extract<CandidateEdgeCheck, { readonly allowed: false }>,
  entityId: EntityId,
): DomainError {
  return {
    code: check.code,
    message: check.message,
    entity_id: entityId,
    ...(check.cycle !== undefined ? { cycle: check.cycle } : {}),
    ...(check.cycle_node_ids !== undefined ? { cycle_node_ids: check.cycle_node_ids } : {}),
  };
}

export function createSpace(
  graph: CasaOpsGraph,
  input: CreateSpaceInput,
  ctx: MutationContext,
): Result<EntityMutationOutput<Space>, DomainError> {
  const nowRes = validateIsoTimestamp(ctx.now);
  if (!nowRes.ok) {
    return nowRes;
  }

  const titleRes = validateNonEmptyText(input.title, "title");
  if (!titleRes.ok) {
    return titleRes;
  }

  const descRes = validateStringField(input.description, "description", "");
  if (!descRes.ok) {
    return descRes;
  }

  const parentId = input.parent_id ?? null;
  const parentRes = validateNewParent(graph, input.id, "space", parentId);
  if (!parentRes.ok) {
    return parentRes;
  }

  const idRes = resolveNewEntityId(graph, input.id, ctx);
  if (!idRes.ok) {
    return idRes;
  }

  const entity: Space = {
    id: idRes.value,
    title: titleRes.value,
    description: descRes.value,
    parent_id: parentId,
    created_at: nowRes.value,
    updated_at: nowRes.value,
  };

  return ok({
    graph: {
      ...graph,
      spaces: withRecordEntry(graph.spaces, entity.id, entity),
    },
    entity,
  });
}

export function updateSpace(
  graph: CasaOpsGraph,
  spaceId: EntityId,
  patch: UpdateSpacePatch,
  ctx: MutationContext,
): Result<EntityMutationOutput<Space>, DomainError> {
  const header = validateUpdateHeader(graph.spaces, spaceId, "Space", ctx);
  if (!header.ok) {
    return header;
  }
  const { now, existing } = header.value;

  const titleRes = validateOptionalTitle(patch.title, "title", existing.title);
  if (!titleRes.ok) {
    return titleRes;
  }

  const descRes = validateStringField(patch.description, "description", existing.description);
  if (!descRes.ok) {
    return descRes;
  }

  const entity: Space = {
    id: existing.id,
    title: titleRes.value,
    description: descRes.value,
    parent_id: existing.parent_id,
    created_at: existing.created_at,
    updated_at: now,
  };

  return ok({
    graph: {
      ...graph,
      spaces: withRecordEntry(graph.spaces, entity.id, entity),
    },
    entity,
  });
}

export function createGate(
  graph: CasaOpsGraph,
  input: CreateGateInput,
  ctx: MutationContext,
): Result<EntityMutationOutput<Gate>, DomainError> {
  const nowRes = validateIsoTimestamp(ctx.now);
  if (!nowRes.ok) {
    return nowRes;
  }

  const titleRes = validateNonEmptyText(input.title, "title");
  if (!titleRes.ok) {
    return titleRes;
  }

  const descRes = validateStringField(input.description, "description", "");
  if (!descRes.ok) {
    return descRes;
  }

  const statusRes = validateEnumField(input.status, GATE_STATUSES, "status", "locked");
  if (!statusRes.ok) {
    return statusRes;
  }

  const unlockDateRes = validateNullableIsoDateField(input.unlock_date, "unlock_date");
  if (!unlockDateRes.ok) {
    return unlockDateRes;
  }

  const ballRes = validateEnumField(
    input.ball_in_court,
    GATE_BALL_IN_COURT,
    "ball_in_court",
    "none",
  );
  if (!ballRes.ok) {
    return ballRes;
  }

  const followUpRes = validateNullableIsoDateField(input.follow_up_date, "follow_up_date");
  if (!followUpRes.ok) {
    return followUpRes;
  }

  const priorityRes = validateNullableEnumField(input.priority, PRIORITIES, "priority");
  if (!priorityRes.ok) {
    return priorityRes;
  }

  const parentId = input.parent_id ?? null;
  const parentRes = validateNewParent(graph, input.id, "gate", parentId);
  if (!parentRes.ok) {
    return parentRes;
  }

  if (
    parentRes.value !== null &&
    parentRes.value.entity.status === "unlocked" &&
    statusRes.value !== "unlocked"
  ) {
    return err({
      code: "CONTAINMENT_INCONSISTENCY",
      entity_id: parentRes.value.entity.id,
      message: `Cannot attach locked gate "${titleRes.value}" under unlocked parent gate "${parentRes.value.entity.title}" (${parentRes.value.entity.id}).`,
    });
  }

  const idRes = resolveNewEntityId(graph, input.id, ctx);
  if (!idRes.ok) {
    return idRes;
  }

  const entity: Gate = {
    id: idRes.value,
    title: titleRes.value,
    description: descRes.value,
    parent_id: parentId,
    status: statusRes.value,
    unlock_date: unlockDateRes.value,
    ball_in_court: ballRes.value,
    follow_up_date: followUpRes.value,
    priority: priorityRes.value,
    created_at: nowRes.value,
    updated_at: nowRes.value,
  };

  return ok({
    graph: {
      ...graph,
      gates: withRecordEntry(graph.gates, entity.id, entity),
    },
    entity,
  });
}

export function updateGate(
  graph: CasaOpsGraph,
  gateId: EntityId,
  patch: UpdateGatePatch,
  ctx: MutationContext,
): Result<EntityMutationOutput<Gate>, DomainError> {
  const header = validateUpdateHeader(graph.gates, gateId, "Gate", ctx);
  if (!header.ok) {
    return header;
  }
  const { now, existing } = header.value;

  const titleRes = validateOptionalTitle(patch.title, "title", existing.title);
  if (!titleRes.ok) {
    return titleRes;
  }

  const descRes = validateStringField(patch.description, "description", existing.description);
  if (!descRes.ok) {
    return descRes;
  }

  const unlockDateRes = validateNullableIsoDateField(
    patch.unlock_date,
    "unlock_date",
    existing.unlock_date,
  );
  if (!unlockDateRes.ok) {
    return unlockDateRes;
  }

  const followUpRes = validateNullableIsoDateField(
    patch.follow_up_date,
    "follow_up_date",
    existing.follow_up_date,
  );
  if (!followUpRes.ok) {
    return followUpRes;
  }

  const priorityRes = validateNullableEnumField(
    patch.priority,
    PRIORITIES,
    "priority",
    existing.priority,
  );
  if (!priorityRes.ok) {
    return priorityRes;
  }

  const entity: Gate = {
    id: existing.id,
    title: titleRes.value,
    description: descRes.value,
    parent_id: existing.parent_id,
    status: existing.status,
    unlock_date: unlockDateRes.value,
    ball_in_court: existing.ball_in_court,
    follow_up_date: followUpRes.value,
    priority: priorityRes.value,
    created_at: existing.created_at,
    updated_at: now,
  };

  return ok({
    graph: {
      ...graph,
      gates: withRecordEntry(graph.gates, entity.id, entity),
    },
    entity,
  });
}

export function createDeliverable(
  graph: CasaOpsGraph,
  input: CreateDeliverableInput,
  ctx: MutationContext,
): Result<EntityMutationOutput<Deliverable>, DomainError> {
  const nowRes = validateIsoTimestamp(ctx.now);
  if (!nowRes.ok) {
    return nowRes;
  }

  const titleRes = validateNonEmptyText(input.title, "title");
  if (!titleRes.ok) {
    return titleRes;
  }

  const descRes = validateStringField(input.description, "description", "");
  if (!descRes.ok) {
    return descRes;
  }

  const statusRes = validateEnumField(input.status, DELIVERABLE_STATUSES, "status", "planned");
  if (!statusRes.ok) {
    return statusRes;
  }

  const priorityRes = validateEnumField(input.priority, PRIORITIES, "priority", "P2");
  if (!priorityRes.ok) {
    return priorityRes;
  }

  const idRes = resolveNewEntityId(graph, input.id, ctx);
  if (!idRes.ok) {
    return idRes;
  }

  const entity: Deliverable = {
    id: idRes.value,
    title: titleRes.value,
    description: descRes.value,
    status: statusRes.value,
    priority: priorityRes.value,
    created_at: nowRes.value,
    updated_at: nowRes.value,
  };

  return ok({
    graph: {
      ...graph,
      deliverables: withRecordEntry(graph.deliverables, entity.id, entity),
    },
    entity,
  });
}

export function updateDeliverable(
  graph: CasaOpsGraph,
  deliverableId: EntityId,
  patch: UpdateDeliverablePatch,
  ctx: MutationContext,
): Result<EntityMutationOutput<Deliverable>, DomainError> {
  const header = validateUpdateHeader(graph.deliverables, deliverableId, "Deliverable", ctx);
  if (!header.ok) {
    return header;
  }
  const { now, existing } = header.value;

  const titleRes = validateOptionalTitle(patch.title, "title", existing.title);
  if (!titleRes.ok) {
    return titleRes;
  }

  const descRes = validateStringField(patch.description, "description", existing.description);
  if (!descRes.ok) {
    return descRes;
  }

  const priorityRes = validateEnumField(patch.priority, PRIORITIES, "priority", existing.priority);
  if (!priorityRes.ok) {
    return priorityRes;
  }

  const entity: Deliverable = {
    id: existing.id,
    title: titleRes.value,
    description: descRes.value,
    status: existing.status,
    priority: priorityRes.value,
    created_at: existing.created_at,
    updated_at: now,
  };

  return ok({
    graph: {
      ...graph,
      deliverables: withRecordEntry(graph.deliverables, entity.id, entity),
    },
    entity,
  });
}

export function createTask(
  graph: CasaOpsGraph,
  input: CreateTaskInput,
  ctx: MutationContext,
): Result<EntityMutationOutput<Task>, DomainError> {
  const nowRes = validateIsoTimestamp(ctx.now);
  if (!nowRes.ok) {
    return nowRes;
  }
  const titleRes = validateNonEmptyText(input.title, "title");
  if (!titleRes.ok) {
    return titleRes;
  }
  const descRes = validateStringField(input.description, "description", "");
  if (!descRes.ok) {
    return descRes;
  }
  const execTypeRes = validateNullableEnumField(
    input.execution_type,
    EXECUTION_TYPES,
    "execution_type",
  );
  if (!execTypeRes.ok) {
    return execTypeRes;
  }
  const statusRes = validateEnumField(input.status, TASK_STATUSES, "status", "todo");
  if (!statusRes.ok) {
    return statusRes;
  }
  const priorityRes = validateEnumField(input.priority, PRIORITIES, "priority", "P2");
  if (!priorityRes.ok) {
    return priorityRes;
  }
  const ballRes = validateEnumField(input.ball_in_court, TASK_BALL_IN_COURT, "ball_in_court", "me");
  if (!ballRes.ok) {
    return ballRes;
  }
  const followUpRes = validateNullableIsoDateField(input.follow_up_date, "follow_up_date");
  if (!followUpRes.ok) {
    return followUpRes;
  }
  const scheduledDateRes = validateNullableIsoDateField(input.scheduled_date, "scheduled_date");
  if (!scheduledDateRes.ok) {
    return scheduledDateRes;
  }
  const parentId = input.parent_id ?? null;
  const parentRes = validateNewParent(graph, input.id, "task", parentId);
  if (!parentRes.ok) {
    return parentRes;
  }
  const guardRes = validateCreateTaskGuards(
    input.recurrence,
    statusRes.value,
    parentId,
    parentRes.value?.entity ?? null,
    input.id,
    titleRes.value,
  );
  if (!guardRes.ok) {
    return guardRes;
  }
  const idRes = resolveNewEntityId(graph, input.id, ctx);
  if (!idRes.ok) {
    return idRes;
  }

  const entity: Task = {
    id: idRes.value,
    title: titleRes.value,
    description: descRes.value,
    parent_id: parentId,
    execution_type: execTypeRes.value,
    status: statusRes.value,
    priority: priorityRes.value,
    ball_in_court: ballRes.value,
    follow_up_date: followUpRes.value,
    scheduled_date: scheduledDateRes.value,
    recurrence: guardRes.value,
    created_at: nowRes.value,
    updated_at: nowRes.value,
  };
  return ok({
    graph: {
      ...graph,
      tasks: withRecordEntry(graph.tasks, entity.id, entity),
    },
    entity,
  });
}

export function updateTask(
  graph: CasaOpsGraph,
  taskId: EntityId,
  patch: UpdateTaskPatch,
  ctx: MutationContext,
): Result<EntityMutationOutput<Task>, DomainError> {
  const header = validateUpdateHeader(graph.tasks, taskId, "Task", ctx);
  if (!header.ok) {
    return header;
  }
  const { now, existing } = header.value;
  const titleRes = validateOptionalTitle(patch.title, "title", existing.title);
  if (!titleRes.ok) {
    return titleRes;
  }
  const descRes = validateStringField(patch.description, "description", existing.description);
  if (!descRes.ok) {
    return descRes;
  }
  const execTypeRes = validateNullableEnumField(
    patch.execution_type,
    EXECUTION_TYPES,
    "execution_type",
    existing.execution_type,
  );
  if (!execTypeRes.ok) {
    return execTypeRes;
  }
  const priorityRes = validateEnumField(patch.priority, PRIORITIES, "priority", existing.priority);
  if (!priorityRes.ok) {
    return priorityRes;
  }
  const followUpRes = validateNullableIsoDateField(
    patch.follow_up_date,
    "follow_up_date",
    existing.follow_up_date,
  );
  if (!followUpRes.ok) {
    return followUpRes;
  }
  const scheduledDateRes = validateNullableIsoDateField(
    patch.scheduled_date,
    "scheduled_date",
    existing.scheduled_date,
  );
  if (!scheduledDateRes.ok) {
    return scheduledDateRes;
  }
  const recurrenceRes = validateUpdateTaskRecurrence(graph, existing, patch.recurrence);
  if (!recurrenceRes.ok) {
    return recurrenceRes;
  }

  const entity: Task = {
    id: existing.id,
    title: titleRes.value,
    description: descRes.value,
    parent_id: existing.parent_id,
    execution_type: execTypeRes.value,
    status: existing.status,
    priority: priorityRes.value,
    ball_in_court: existing.ball_in_court,
    follow_up_date: followUpRes.value,
    scheduled_date: scheduledDateRes.value,
    recurrence: recurrenceRes.value,
    created_at: existing.created_at,
    updated_at: now,
  };

  return ok({
    graph: {
      ...graph,
      tasks: withRecordEntry(graph.tasks, entity.id, entity),
    },
    entity,
  });
}

export function createBundle(
  graph: CasaOpsGraph,
  input: CreateBundleInput,
  ctx: MutationContext,
): Result<EntityMutationOutput<Bundle>, DomainError> {
  const nowRes = validateIsoTimestamp(ctx.now);
  if (!nowRes.ok) {
    return nowRes;
  }

  const titleRes = validateNonEmptyText(input.title, "title");
  if (!titleRes.ok) {
    return titleRes;
  }

  const descRes = validateStringField(input.description, "description", "");
  if (!descRes.ok) {
    return descRes;
  }

  const kindRes = validateEnumField(input.kind, BUNDLE_KINDS, "kind");
  if (!kindRes.ok) {
    return kindRes;
  }

  const notesRes = validateStringField(input.notes, "notes", "");
  if (!notesRes.ok) {
    return notesRes;
  }

  const idRes = resolveNewEntityId(graph, input.id, ctx);
  if (!idRes.ok) {
    return idRes;
  }

  const entity: Bundle = {
    id: idRes.value,
    title: titleRes.value,
    description: descRes.value,
    kind: kindRes.value,
    notes: notesRes.value,
    created_at: nowRes.value,
    updated_at: nowRes.value,
  };

  return ok({
    graph: {
      ...graph,
      bundles: withRecordEntry(graph.bundles, entity.id, entity),
    },
    entity,
  });
}

export function updateBundle(
  graph: CasaOpsGraph,
  bundleId: EntityId,
  patch: UpdateBundlePatch,
  ctx: MutationContext,
): Result<EntityMutationOutput<Bundle>, DomainError> {
  const header = validateUpdateHeader(graph.bundles, bundleId, "Bundle", ctx);
  if (!header.ok) {
    return header;
  }
  const { now, existing } = header.value;

  const titleRes = validateOptionalTitle(patch.title, "title", existing.title);
  if (!titleRes.ok) {
    return titleRes;
  }

  const descRes = validateStringField(patch.description, "description", existing.description);
  if (!descRes.ok) {
    return descRes;
  }

  const kindRes = validateEnumField(patch.kind, BUNDLE_KINDS, "kind", existing.kind);
  if (!kindRes.ok) {
    return kindRes;
  }

  const notesRes = validateStringField(patch.notes, "notes", existing.notes);
  if (!notesRes.ok) {
    return notesRes;
  }

  const entity: Bundle = {
    id: existing.id,
    title: titleRes.value,
    description: descRes.value,
    kind: kindRes.value,
    notes: notesRes.value,
    created_at: existing.created_at,
    updated_at: now,
  };

  return ok({
    graph: {
      ...graph,
      bundles: withRecordEntry(graph.bundles, entity.id, entity),
    },
    entity,
  });
}

export function createContact(
  graph: CasaOpsGraph,
  input: CreateContactInput,
  ctx: MutationContext,
): Result<EntityMutationOutput<Contact>, DomainError> {
  const nowRes = validateIsoTimestamp(ctx.now);
  if (!nowRes.ok) {
    return nowRes;
  }

  const nameRes = validateNonEmptyText(input.name, "name");
  if (!nameRes.ok) {
    return nameRes;
  }

  const roleRes = validateStringField(input.role_or_trade, "role_or_trade", "");
  if (!roleRes.ok) {
    return roleRes;
  }

  const phoneRes = validateStringField(input.phone, "phone", "");
  if (!phoneRes.ok) {
    return phoneRes;
  }

  const emailRes = validateStringField(input.email, "email", "");
  if (!emailRes.ok) {
    return emailRes;
  }

  const notesRes = validateStringField(input.notes, "notes", "");
  if (!notesRes.ok) {
    return notesRes;
  }

  const idRes = resolveNewEntityId(graph, input.id, ctx);
  if (!idRes.ok) {
    return idRes;
  }

  const entity: Contact = {
    id: idRes.value,
    name: nameRes.value,
    role_or_trade: roleRes.value,
    phone: phoneRes.value,
    email: emailRes.value,
    notes: notesRes.value,
    created_at: nowRes.value,
    updated_at: nowRes.value,
  };

  return ok({
    graph: {
      ...graph,
      contacts: withRecordEntry(graph.contacts, entity.id, entity),
    },
    entity,
  });
}

export function updateContact(
  graph: CasaOpsGraph,
  contactId: EntityId,
  patch: UpdateContactPatch,
  ctx: MutationContext,
): Result<EntityMutationOutput<Contact>, DomainError> {
  const header = validateUpdateHeader(graph.contacts, contactId, "Contact", ctx);
  if (!header.ok) {
    return header;
  }
  const { now, existing } = header.value;

  const nameRes = validateOptionalTitle(patch.name, "name", existing.name);
  if (!nameRes.ok) {
    return nameRes;
  }

  const roleRes = validateStringField(patch.role_or_trade, "role_or_trade", existing.role_or_trade);
  if (!roleRes.ok) {
    return roleRes;
  }

  const phoneRes = validateStringField(patch.phone, "phone", existing.phone);
  if (!phoneRes.ok) {
    return phoneRes;
  }

  const emailRes = validateStringField(patch.email, "email", existing.email);
  if (!emailRes.ok) {
    return emailRes;
  }

  const notesRes = validateStringField(patch.notes, "notes", existing.notes);
  if (!notesRes.ok) {
    return notesRes;
  }

  const entity: Contact = {
    id: existing.id,
    name: nameRes.value,
    role_or_trade: roleRes.value,
    phone: phoneRes.value,
    email: emailRes.value,
    notes: notesRes.value,
    created_at: existing.created_at,
    updated_at: now,
  };

  return ok({
    graph: {
      ...graph,
      contacts: withRecordEntry(graph.contacts, entity.id, entity),
    },
    entity,
  });
}

function validateFixtureSpaceId(
  graph: CasaOpsGraph,
  spaceId: EntityId,
): Result<EntityId, DomainError> {
  const spaceLookup = getEntity(graph, spaceId);
  if (spaceLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: spaceId,
      message: `Space "${spaceId}" does not exist in the graph.`,
    });
  }
  if (spaceLookup.type !== "space") {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: spaceId,
      message: `Fixture space_id "${spaceId}" must reference a Space, got ${spaceLookup.type}.`,
    });
  }
  return ok(spaceId);
}

export function createFixture(
  graph: CasaOpsGraph,
  input: CreateFixtureInput,
  ctx: MutationContext,
): Result<EntityMutationOutput<Fixture>, DomainError> {
  const nowRes = validateIsoTimestamp(ctx.now);
  if (!nowRes.ok) {
    return nowRes;
  }

  const titleRes = validateNonEmptyText(input.title, "title");
  if (!titleRes.ok) {
    return titleRes;
  }

  const kindRes = validateEnumField(input.kind, FIXTURE_KINDS, "kind");
  if (!kindRes.ok) {
    return kindRes;
  }

  const spaceRes = validateFixtureSpaceId(graph, input.space_id);
  if (!spaceRes.ok) {
    return spaceRes;
  }

  if (input.notes !== undefined && typeof input.notes !== "string") {
    return err({
      code: "INVALID_FIELD",
      message: `Field "notes" must be a string.`,
    });
  }

  const idRes = resolveNewEntityId(graph, input.id, ctx);
  if (!idRes.ok) {
    return idRes;
  }

  const entity: Fixture = {
    id: idRes.value,
    title: titleRes.value,
    kind: kindRes.value,
    space_id: spaceRes.value,
    ...(input.notes !== undefined ? { notes: input.notes } : {}),
    created_at: nowRes.value,
    updated_at: nowRes.value,
  };

  return ok({
    graph: {
      ...graph,
      fixtures: withRecordEntry(graph.fixtures, entity.id, entity),
    },
    entity,
  });
}

export function updateFixture(
  graph: CasaOpsGraph,
  fixtureId: EntityId,
  patch: UpdateFixturePatch,
  ctx: MutationContext,
): Result<EntityMutationOutput<Fixture>, DomainError> {
  const header = validateUpdateHeader(graph.fixtures, fixtureId, "Fixture", ctx);
  if (!header.ok) {
    return header;
  }
  const { now, existing } = header.value;

  const titleRes = validateOptionalTitle(patch.title, "title", existing.title);
  if (!titleRes.ok) {
    return titleRes;
  }

  const kindRes = validateEnumField(patch.kind, FIXTURE_KINDS, "kind", existing.kind);
  if (!kindRes.ok) {
    return kindRes;
  }

  let nextSpaceId = existing.space_id;
  if (patch.space_id !== undefined) {
    const spaceRes = validateFixtureSpaceId(graph, patch.space_id);
    if (!spaceRes.ok) {
      return spaceRes;
    }
    nextSpaceId = spaceRes.value;
  }

  if (patch.notes !== undefined && typeof patch.notes !== "string") {
    return err({
      code: "INVALID_FIELD",
      message: `Field "notes" must be a string.`,
    });
  }
  const nextNotes = patch.notes !== undefined ? patch.notes : existing.notes;

  const entity: Fixture = {
    id: existing.id,
    title: titleRes.value,
    kind: kindRes.value,
    space_id: nextSpaceId,
    ...(nextNotes !== undefined ? { notes: nextNotes } : {}),
    created_at: existing.created_at,
    updated_at: now,
  };

  return ok({
    graph: {
      ...graph,
      fixtures: withRecordEntry(graph.fixtures, entity.id, entity),
    },
    entity,
  });
}

export function setParent(
  graph: CasaOpsGraph,
  entityId: EntityId,
  nextParentId: EntityId | null,
  ctx: MutationContext,
): Result<GraphMutationOutput, DomainError> {
  const nowRes = validateIsoTimestamp(ctx.now);
  if (!nowRes.ok) {
    return nowRes;
  }

  const lookup = getEntity(graph, entityId);
  if (lookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      entity_id: entityId,
      message: `Entity "${entityId}" does not exist in the graph.`,
    });
  }

  if (lookup.type !== "space" && lookup.type !== "task" && lookup.type !== "gate") {
    return err({
      code: "INVALID_EDGE_ENDPOINT",
      entity_id: entityId,
      message: `Entity "${entityId}" of type ${lookup.type} does not support parent_id.`,
    });
  }

  if (nextParentId === lookup.entity.parent_id) {
    return ok({ graph });
  }

  if (nextParentId !== null) {
    const check = checkCandidateEdge(graph, {
      type: "parent_of",
      child_id: entityId,
      parent_id: nextParentId,
    });
    if (!check.allowed) {
      const errorEntityId = check.code === "ENTITY_NOT_FOUND" ? nextParentId : entityId;
      return err(candidateCheckToDomainError(check, errorEntityId));
    }
  }

  if (lookup.type === "space") {
    const updated: Space = {
      ...lookup.entity,
      parent_id: nextParentId,
      updated_at: nowRes.value,
    };
    return ok({
      graph: {
        ...graph,
        spaces: withRecordEntry(graph.spaces, updated.id, updated),
      },
    });
  }

  if (lookup.type === "task") {
    const updated: Task = {
      ...lookup.entity,
      parent_id: nextParentId,
      updated_at: nowRes.value,
    };
    return ok({
      graph: {
        ...graph,
        tasks: withRecordEntry(graph.tasks, updated.id, updated),
      },
    });
  }

  const updated: Gate = {
    ...lookup.entity,
    parent_id: nextParentId,
    updated_at: nowRes.value,
  };
  return ok({
    graph: {
      ...graph,
      gates: withRecordEntry(graph.gates, updated.id, updated),
    },
  });
}

import { validateNormalizedPolygon } from "./blueprintGeometry";
import {
  buildPrecedenceGraph,
  checkContainmentConsistency,
  checkForestCycles,
  detectPrecedenceCycle,
} from "./gprec";
import { buildGraphIndex, compareIds } from "./graph";
import { err, ok, type Result } from "./result";
import {
  type PayloadValidator,
  type SnapshotEnvelope,
  validateEntityId,
  validateSnapshotEnvelope,
} from "./snapshot";
import { validateHttpUrl, validateIsoDate, validateIsoTimestamp } from "./temporal";
import type {
  AdvancesEdge,
  AnyNodeStatus,
  Bundle,
  BundleContactRole,
  BundleKind,
  CancellationReview,
  CasaOpsGraph,
  Contact,
  Deliverable,
  DeliverableStatus,
  DependsOnEdge,
  EntityId,
  EntityType,
  ExecutionType,
  Fixture,
  FixtureKind,
  FloorPlan,
  FulfillsEdge,
  Gate,
  GateBallInCourt,
  GateStatus,
  GraphEdges,
  GraphSnapshotValidationError,
  GraphValidationIssue,
  HasContactEdge,
  InBundleEdge,
  InSpaceEdge,
  IsoDate,
  IsoTimestamp,
  MediaMimeType,
  MediaRef,
  MediaRemoteRef,
  Priority,
  ReferenceSpec,
  Region,
  RegionKind,
  RegionStatus,
  Space,
  SystemTimelineEvent,
  TargetsEdge,
  Task,
  TaskBallInCourt,
  TaskStatus,
  TimelineEntry,
} from "./types";

const PRIORITY_SET: ReadonlySet<string> = new Set<Priority>(["P0", "P1", "P2", "P3"]);
const EXECUTION_TYPE_SET: ReadonlySet<string> = new Set<ExecutionType>([
  "diy",
  "outreach",
  "purchase",
  "vendor",
  "coordination",
  "discovery",
]);
const GATE_STATUS_SET: ReadonlySet<string> = new Set<GateStatus>(["locked", "unlocked"]);
const DELIVERABLE_STATUS_SET: ReadonlySet<string> = new Set<DeliverableStatus>([
  "planned",
  "in_progress",
  "deferred",
  "done",
  "canceled",
]);
const TASK_STATUS_SET: ReadonlySet<string> = new Set<TaskStatus>([
  "todo",
  "in_progress",
  "deferred",
  "done",
  "canceled",
]);
const ANY_NODE_STATUS_SET: ReadonlySet<string> = new Set<AnyNodeStatus>([
  "locked",
  "unlocked",
  "planned",
  "todo",
  "in_progress",
  "deferred",
  "done",
  "canceled",
]);
const GATE_BALL_IN_COURT_SET: ReadonlySet<string> = new Set<GateBallInCourt>([
  "me",
  "external",
  "none",
]);
const TASK_BALL_IN_COURT_SET: ReadonlySet<string> = new Set<TaskBallInCourt>(["me", "external"]);
const BUNDLE_KIND_SET: ReadonlySet<string> = new Set<BundleKind>([
  "vendor_quote",
  "work_window",
  "purchase_batch",
]);
const BUNDLE_CONTACT_ROLE_SET: ReadonlySet<string> = new Set<BundleContactRole>([
  "candidate",
  "selected",
  "rejected",
]);
const FIXTURE_KIND_SET: ReadonlySet<string> = new Set<FixtureKind>([
  "appliance",
  "cabinetry",
  "furniture",
  "plumbing_fixture",
  "lighting",
  "electrical",
  "opening",
  "other",
]);
const MEDIA_MIME_SET: ReadonlySet<string> = new Set<MediaMimeType>([
  "image/png",
  "image/jpeg",
  "image/webp",
]);
const REGION_KIND_SET: ReadonlySet<string> = new Set<RegionKind>(["room", "component"]);
const REGION_STATUS_SET: ReadonlySet<string> = new Set<RegionStatus>(["suggested", "confirmed"]);
const SHA256_LOWER_HEX_RE = /^[0-9a-f]{64}$/;

const BLOCKABLE_TYPES: ReadonlySet<EntityType> = new Set<EntityType>([
  "gate",
  "deliverable",
  "task",
]);
const DELIVERABLE_OR_TASK_TYPES: ReadonlySet<EntityType> = new Set<EntityType>([
  "deliverable",
  "task",
]);
const CONTACT_HOLDER_TYPES: ReadonlySet<EntityType> = new Set<EntityType>([
  "gate",
  "task",
  "bundle",
]);
const SPACE_ONLY_TYPES: ReadonlySet<EntityType> = new Set<EntityType>(["space"]);
const GATE_ONLY_TYPES: ReadonlySet<EntityType> = new Set<EntityType>(["gate"]);
const DELIVERABLE_ONLY_TYPES: ReadonlySet<EntityType> = new Set<EntityType>(["deliverable"]);
const TASK_ONLY_TYPES: ReadonlySet<EntityType> = new Set<EntityType>(["task"]);
const BUNDLE_ONLY_TYPES: ReadonlySet<EntityType> = new Set<EntityType>(["bundle"]);
const CONTACT_ONLY_TYPES: ReadonlySet<EntityType> = new Set<EntityType>(["contact"]);
const FIXTURE_ONLY_TYPES: ReadonlySet<EntityType> = new Set<EntityType>(["fixture"]);

const ENTITY_MAP_NAME: Readonly<Record<EntityType, string>> = {
  space: "spaces",
  gate: "gates",
  deliverable: "deliverables",
  task: "tasks",
  bundle: "bundles",
  contact: "contacts",
  fixture: "fixtures",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function setRecordEntry<T>(record: Record<EntityId, T>, key: EntityId, value: T): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function validateIdSyntax(
  value: unknown,
  path: string,
  issues: GraphValidationIssue[],
): EntityId | null {
  if (typeof value !== "string") {
    issues.push({
      code: "INVALID_ENTITY_ID",
      path,
      message: `Expected an entity identifier string at "${path}".`,
    });
    return null;
  }
  const result = validateEntityId(value);
  if (!result.ok) {
    issues.push({
      code: "INVALID_ENTITY_ID",
      path,
      message: result.error.message,
    });
    return null;
  }
  if (result.value !== value) {
    issues.push({
      code: "INVALID_ENTITY_ID",
      path,
      message: `Entity identifier "${value}" must not have leading or trailing whitespace.`,
    });
    return null;
  }
  return result.value;
}

function validateRequiredText(
  value: unknown,
  path: string,
  fieldLabel: string,
  issues: GraphValidationIssue[],
): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    issues.push({
      code: "INVALID_FIELD",
      path,
      message: `Field "${fieldLabel}" must be a non-empty string.`,
    });
    return "";
  }
  return value;
}

function validateOptionalString(
  value: unknown,
  path: string,
  fieldLabel: string,
  issues: GraphValidationIssue[],
): string {
  if (typeof value !== "string") {
    issues.push({
      code: "INVALID_FIELD",
      path,
      message: `Field "${fieldLabel}" must be a string.`,
    });
    return "";
  }
  return value;
}

function validateEnumField<T extends string>(
  value: unknown,
  allowed: ReadonlySet<string>,
  fallback: T,
  path: string,
  fieldLabel: string,
  issues: GraphValidationIssue[],
): T {
  if (typeof value !== "string" || !allowed.has(value)) {
    issues.push({
      code: "INVALID_FIELD",
      path,
      message: `Invalid ${fieldLabel} value at "${path}".`,
    });
    return fallback;
  }
  return value as T;
}

function validateNullableEnumField<T extends string>(
  value: unknown,
  allowed: ReadonlySet<string>,
  path: string,
  fieldLabel: string,
  issues: GraphValidationIssue[],
): T | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== "string" || !allowed.has(value)) {
    issues.push({
      code: "INVALID_FIELD",
      path,
      message: `Invalid ${fieldLabel} value at "${path}".`,
    });
    return null;
  }
  return value as T;
}

function validateNullableDateField(
  value: unknown,
  path: string,
  issues: GraphValidationIssue[],
): IsoDate | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    issues.push({
      code: "INVALID_DATE",
      path,
      message: `Expected an ISO date string (YYYY-MM-DD) or null at "${path}".`,
    });
    return null;
  }
  const result = validateIsoDate(value);
  if (!result.ok) {
    issues.push({
      code: "INVALID_DATE",
      path,
      message: result.error.message,
    });
    return null;
  }
  return result.value;
}

function validateTimestampField(
  value: unknown,
  path: string,
  issues: GraphValidationIssue[],
): IsoTimestamp {
  if (typeof value !== "string") {
    issues.push({
      code: "INVALID_TIMESTAMP",
      path,
      message: `Expected an ISO-8601 timestamp string at "${path}".`,
    });
    return "";
  }
  const result = validateIsoTimestamp(value);
  if (!result.ok) {
    issues.push({
      code: "INVALID_TIMESTAMP",
      path,
      message: result.error.message,
    });
    return "";
  }
  return result.value;
}

function validateNullableTimestampField(
  value: unknown,
  path: string,
  issues: GraphValidationIssue[],
): IsoTimestamp | null {
  if (value === null) {
    return null;
  }
  return validateTimestampField(value, path, issues);
}

function validateNullableParentIdSyntax(
  value: unknown,
  path: string,
  issues: GraphValidationIssue[],
): EntityId | null {
  if (value === null) {
    return null;
  }
  return validateIdSyntax(value, path, issues);
}

function validateEntityMapEntryHeader(
  mapName: string,
  entityType: EntityType,
  key: string,
  rawEntity: unknown,
  entityTypes: Map<EntityId, EntityType>,
  issues: GraphValidationIssue[],
): Record<string, unknown> | null {
  const basePath = `${mapName}.${key}`;
  const validKey = validateIdSyntax(key, basePath, issues);
  if (validKey === null) {
    return null;
  }

  const existingType = entityTypes.get(validKey);
  if (existingType !== undefined) {
    issues.push({
      code: "DUPLICATE_ENTITY_ID",
      path: basePath,
      message: `Entity identifier "${validKey}" is duplicated across collections (already defined in ${ENTITY_MAP_NAME[existingType]}).`,
    });
    return null;
  }

  if (!isRecord(rawEntity)) {
    issues.push({
      code: "INVALID_FIELD",
      path: basePath,
      message: `Entity at "${basePath}" must be a non-null JSON object.`,
    });
    return null;
  }

  const parsedId = validateIdSyntax(rawEntity.id, `${basePath}.id`, issues);
  if (parsedId !== null && parsedId !== validKey) {
    issues.push({
      code: "INVALID_ENTITY_ID",
      path: `${basePath}.id`,
      message: `Entity id "${parsedId}" does not match map key "${validKey}".`,
    });
  }

  entityTypes.set(validKey, entityType);
  return rawEntity;
}

function validateEndpoint(
  rawId: unknown,
  allowedTypes: ReadonlySet<EntityType>,
  expectedDescription: string,
  path: string,
  entityTypes: ReadonlyMap<EntityId, EntityType>,
  issues: GraphValidationIssue[],
): { readonly id: EntityId | null; readonly type: EntityType | null } {
  const id = validateIdSyntax(rawId, path, issues);
  if (id === null) {
    return { id: null, type: null };
  }

  const type = entityTypes.get(id);
  if (type === undefined) {
    issues.push({
      code: "ENTITY_NOT_FOUND",
      path,
      message: `Referenced entity "${id}" does not exist.`,
    });
    return { id: null, type: null };
  }

  if (!allowedTypes.has(type)) {
    issues.push({
      code: "INVALID_EDGE_ENDPOINT",
      path,
      message: `Entity "${id}" has type "${type}", expected ${expectedDescription}.`,
    });
    return { id: null, type };
  }

  return { id, type };
}

function validateSystemTimelineEvent(
  rawEvent: unknown,
  path: string,
  issues: GraphValidationIssue[],
): SystemTimelineEvent | null {
  if (!isRecord(rawEvent)) {
    issues.push({
      code: "INVALID_FIELD",
      path,
      message: `Timeline system event at "${path}" must be a non-null JSON object.`,
    });
    return null;
  }

  const eventType = rawEvent.type;
  switch (eventType) {
    case "status_changed": {
      const startLen = issues.length;
      const fromStatus = validateEnumField<AnyNodeStatus>(
        rawEvent.from_status,
        ANY_NODE_STATUS_SET,
        "todo",
        `${path}.from_status`,
        "from_status",
        issues,
      );
      const toStatus = validateEnumField<AnyNodeStatus>(
        rawEvent.to_status,
        ANY_NODE_STATUS_SET,
        "todo",
        `${path}.to_status`,
        "to_status",
        issues,
      );
      return issues.length === startLen
        ? { type: "status_changed", from_status: fromStatus, to_status: toStatus }
        : null;
    }

    case "ball_in_court_flipped": {
      const startLen = issues.length;
      const fromOwner = validateEnumField<GateBallInCourt>(
        rawEvent.from_owner,
        GATE_BALL_IN_COURT_SET,
        "none",
        `${path}.from_owner`,
        "from_owner",
        issues,
      );
      const toOwner = validateEnumField<GateBallInCourt>(
        rawEvent.to_owner,
        GATE_BALL_IN_COURT_SET,
        "none",
        `${path}.to_owner`,
        "to_owner",
        issues,
      );
      return issues.length === startLen
        ? { type: "ball_in_court_flipped", from_owner: fromOwner, to_owner: toOwner }
        : null;
    }

    case "gate_unlocked": {
      if (typeof rawEvent.early_unlock !== "boolean") {
        issues.push({
          code: "INVALID_FIELD",
          path: `${path}.early_unlock`,
          message: `Field "early_unlock" must be a boolean.`,
        });
        return null;
      }
      return { type: "gate_unlocked", early_unlock: rawEvent.early_unlock };
    }

    case "prerequisite_canceled": {
      const startLen = issues.length;
      const prerequisiteId = validateIdSyntax(
        rawEvent.prerequisite_id,
        `${path}.prerequisite_id`,
        issues,
      );
      const prerequisiteTitle = validateRequiredText(
        rawEvent.prerequisite_title,
        `${path}.prerequisite_title`,
        "prerequisite_title",
        issues,
      );
      return issues.length === startLen && prerequisiteId !== null
        ? {
            type: "prerequisite_canceled",
            prerequisite_id: prerequisiteId,
            prerequisite_title: prerequisiteTitle,
          }
        : null;
    }

    case "auto_reopened": {
      const startLen = issues.length;
      const triggeredById = validateIdSyntax(
        rawEvent.triggered_by_id,
        `${path}.triggered_by_id`,
        issues,
      );
      const triggeredByTitle = validateRequiredText(
        rawEvent.triggered_by_title,
        `${path}.triggered_by_title`,
        "triggered_by_title",
        issues,
      );
      const fromStatus = validateEnumField<AnyNodeStatus>(
        rawEvent.from_status,
        ANY_NODE_STATUS_SET,
        "done",
        `${path}.from_status`,
        "from_status",
        issues,
      );
      const toStatus = validateEnumField<AnyNodeStatus>(
        rawEvent.to_status,
        ANY_NODE_STATUS_SET,
        "in_progress",
        `${path}.to_status`,
        "to_status",
        issues,
      );
      return issues.length === startLen && triggeredById !== null
        ? {
            type: "auto_reopened",
            triggered_by_id: triggeredById,
            triggered_by_title: triggeredByTitle,
            from_status: fromStatus,
            to_status: toStatus,
          }
        : null;
    }

    case "discovery_expanded": {
      if (!Array.isArray(rawEvent.spawned_ids)) {
        issues.push({
          code: "INVALID_FIELD",
          path: `${path}.spawned_ids`,
          message: `Field "spawned_ids" must be an array of entity identifiers.`,
        });
        return null;
      }
      const startLen = issues.length;
      const spawnedIds: EntityId[] = [];
      for (const [idx, item] of rawEvent.spawned_ids.entries()) {
        const spawnedId = validateIdSyntax(item, `${path}.spawned_ids[${idx}]`, issues);
        if (spawnedId !== null) {
          spawnedIds.push(spawnedId);
        }
      }
      return issues.length === startLen
        ? { type: "discovery_expanded", spawned_ids: spawnedIds }
        : null;
    }

    case "bulk_wired_gate": {
      const startLen = issues.length;
      const gateId = validateIdSyntax(rawEvent.gate_id, `${path}.gate_id`, issues);
      const gateTitle = validateRequiredText(
        rawEvent.gate_title,
        `${path}.gate_title`,
        "gate_title",
        issues,
      );
      const bundleId = validateIdSyntax(rawEvent.bundle_id, `${path}.bundle_id`, issues);
      const bundleTitle = validateRequiredText(
        rawEvent.bundle_title,
        `${path}.bundle_title`,
        "bundle_title",
        issues,
      );
      return issues.length === startLen && gateId !== null && bundleId !== null
        ? {
            type: "bulk_wired_gate",
            gate_id: gateId,
            gate_title: gateTitle,
            bundle_id: bundleId,
            bundle_title: bundleTitle,
          }
        : null;
    }

    default: {
      issues.push({
        code: "INVALID_FIELD",
        path: `${path}.type`,
        message: `Unknown system timeline event type at "${path}.type".`,
      });
      return null;
    }
  }
}

function validateParentForeignKeys<T extends { readonly id: EntityId; parent_id: EntityId | null }>(
  mapName: string,
  entityType: "space" | "gate" | "task",
  map: Record<EntityId, T>,
  entityTypes: ReadonlyMap<EntityId, EntityType>,
  issues: GraphValidationIssue[],
): void {
  for (const id of Object.keys(map).sort(compareIds)) {
    const entity = map[id];
    if (entity === undefined || entity.parent_id === null) {
      continue;
    }

    const path = `${mapName}.${id}.parent_id`;
    if (entity.parent_id === id) {
      issues.push({
        code: "SELF_REFERENCE",
        path,
        message: `Self-parenting is not allowed on ${entityType} "${id}".`,
      });
      entity.parent_id = null;
      continue;
    }

    const parentType = entityTypes.get(entity.parent_id);
    if (parentType === undefined) {
      issues.push({
        code: "ENTITY_NOT_FOUND",
        path,
        message: `Parent ${entityType} "${entity.parent_id}" does not exist.`,
      });
      entity.parent_id = null;
      continue;
    }

    if (parentType !== entityType) {
      issues.push({
        code: "INVALID_EDGE_ENDPOINT",
        path,
        message: `Parent "${entity.parent_id}" has type "${parentType}", expected "${entityType}".`,
      });
      entity.parent_id = null;
    }
  }
}

function validateEdges(
  rawEdges: Record<string, unknown>,
  entityTypes: ReadonlyMap<EntityId, EntityType>,
  issues: GraphValidationIssue[],
): GraphEdges {
  const dependsOn: DependsOnEdge[] = [];
  const fulfills: FulfillsEdge[] = [];
  const advances: AdvancesEdge[] = [];
  const inSpace: InSpaceEdge[] = [];
  const inBundle: InBundleEdge[] = [];
  const hasContact: HasContactEdge[] = [];

  if (!Array.isArray(rawEdges.depends_on)) {
    issues.push({
      code: "INVALID_FIELD",
      path: "edges.depends_on",
      message: `Field "edges.depends_on" must be an array.`,
    });
  } else {
    const seen = new Set<string>();
    for (const [idx, raw] of rawEdges.depends_on.entries()) {
      const basePath = `edges.depends_on[${idx}]`;
      if (!isRecord(raw)) {
        issues.push({
          code: "INVALID_FIELD",
          path: basePath,
          message: `Edge at "${basePath}" must be a non-null JSON object.`,
        });
        continue;
      }
      const from = validateEndpoint(
        raw.from_id,
        BLOCKABLE_TYPES,
        "gate, deliverable, or task",
        `${basePath}.from_id`,
        entityTypes,
        issues,
      );
      const to = validateEndpoint(
        raw.to_id,
        BLOCKABLE_TYPES,
        "gate, deliverable, or task",
        `${basePath}.to_id`,
        entityTypes,
        issues,
      );
      if (from.id === null || to.id === null) {
        continue;
      }
      if (from.id === to.id) {
        issues.push({
          code: "SELF_REFERENCE",
          path: basePath,
          message: `Self-dependency is not allowed on "${from.id}".`,
        });
        continue;
      }
      const key = `${from.id}\0${to.id}`;
      if (seen.has(key)) {
        issues.push({
          code: "DUPLICATE_EDGE",
          path: basePath,
          message: `Duplicate depends_on edge from "${from.id}" to "${to.id}".`,
        });
        continue;
      }
      seen.add(key);
      dependsOn.push({ from_id: from.id, to_id: to.id });
    }
  }

  if (!Array.isArray(rawEdges.fulfills)) {
    issues.push({
      code: "INVALID_FIELD",
      path: "edges.fulfills",
      message: `Field "edges.fulfills" must be an array.`,
    });
  } else {
    const seen = new Set<string>();
    for (const [idx, raw] of rawEdges.fulfills.entries()) {
      const basePath = `edges.fulfills[${idx}]`;
      if (!isRecord(raw)) {
        issues.push({
          code: "INVALID_FIELD",
          path: basePath,
          message: `Edge at "${basePath}" must be a non-null JSON object.`,
        });
        continue;
      }
      const task = validateEndpoint(
        raw.task_id,
        TASK_ONLY_TYPES,
        "task",
        `${basePath}.task_id`,
        entityTypes,
        issues,
      );
      const deliverable = validateEndpoint(
        raw.deliverable_id,
        DELIVERABLE_ONLY_TYPES,
        "deliverable",
        `${basePath}.deliverable_id`,
        entityTypes,
        issues,
      );
      if (task.id === null || deliverable.id === null) {
        continue;
      }
      const key = `${task.id}\0${deliverable.id}`;
      if (seen.has(key)) {
        issues.push({
          code: "DUPLICATE_EDGE",
          path: basePath,
          message: `Duplicate fulfills edge from "${task.id}" to "${deliverable.id}".`,
        });
        continue;
      }
      seen.add(key);
      fulfills.push({ task_id: task.id, deliverable_id: deliverable.id });
    }
  }

  if (!Array.isArray(rawEdges.advances)) {
    issues.push({
      code: "INVALID_FIELD",
      path: "edges.advances",
      message: `Field "edges.advances" must be an array.`,
    });
  } else {
    const seen = new Set<string>();
    for (const [idx, raw] of rawEdges.advances.entries()) {
      const basePath = `edges.advances[${idx}]`;
      if (!isRecord(raw)) {
        issues.push({
          code: "INVALID_FIELD",
          path: basePath,
          message: `Edge at "${basePath}" must be a non-null JSON object.`,
        });
        continue;
      }
      const task = validateEndpoint(
        raw.task_id,
        TASK_ONLY_TYPES,
        "task",
        `${basePath}.task_id`,
        entityTypes,
        issues,
      );
      const gate = validateEndpoint(
        raw.gate_id,
        GATE_ONLY_TYPES,
        "gate",
        `${basePath}.gate_id`,
        entityTypes,
        issues,
      );
      if (task.id === null || gate.id === null) {
        continue;
      }
      const key = `${task.id}\0${gate.id}`;
      if (seen.has(key)) {
        issues.push({
          code: "DUPLICATE_EDGE",
          path: basePath,
          message: `Duplicate advances edge from "${task.id}" to "${gate.id}".`,
        });
        continue;
      }
      seen.add(key);
      advances.push({ task_id: task.id, gate_id: gate.id });
    }
  }

  if (!Array.isArray(rawEdges.in_space)) {
    issues.push({
      code: "INVALID_FIELD",
      path: "edges.in_space",
      message: `Field "edges.in_space" must be an array.`,
    });
  } else {
    const seen = new Set<string>();
    for (const [idx, raw] of rawEdges.in_space.entries()) {
      const basePath = `edges.in_space[${idx}]`;
      if (!isRecord(raw)) {
        issues.push({
          code: "INVALID_FIELD",
          path: basePath,
          message: `Edge at "${basePath}" must be a non-null JSON object.`,
        });
        continue;
      }
      const entity = validateEndpoint(
        raw.entity_id,
        DELIVERABLE_OR_TASK_TYPES,
        "deliverable or task",
        `${basePath}.entity_id`,
        entityTypes,
        issues,
      );
      const space = validateEndpoint(
        raw.space_id,
        SPACE_ONLY_TYPES,
        "space",
        `${basePath}.space_id`,
        entityTypes,
        issues,
      );
      if (entity.id === null || space.id === null) {
        continue;
      }
      const key = `${entity.id}\0${space.id}`;
      if (seen.has(key)) {
        issues.push({
          code: "DUPLICATE_EDGE",
          path: basePath,
          message: `Duplicate in_space edge for "${entity.id}" and "${space.id}".`,
        });
        continue;
      }
      seen.add(key);
      inSpace.push({ entity_id: entity.id, space_id: space.id });
    }
  }

  if (!Array.isArray(rawEdges.in_bundle)) {
    issues.push({
      code: "INVALID_FIELD",
      path: "edges.in_bundle",
      message: `Field "edges.in_bundle" must be an array.`,
    });
  } else {
    const seen = new Set<string>();
    for (const [idx, raw] of rawEdges.in_bundle.entries()) {
      const basePath = `edges.in_bundle[${idx}]`;
      if (!isRecord(raw)) {
        issues.push({
          code: "INVALID_FIELD",
          path: basePath,
          message: `Edge at "${basePath}" must be a non-null JSON object.`,
        });
        continue;
      }
      const entity = validateEndpoint(
        raw.entity_id,
        DELIVERABLE_OR_TASK_TYPES,
        "deliverable or task",
        `${basePath}.entity_id`,
        entityTypes,
        issues,
      );
      const bundle = validateEndpoint(
        raw.bundle_id,
        BUNDLE_ONLY_TYPES,
        "bundle",
        `${basePath}.bundle_id`,
        entityTypes,
        issues,
      );
      if (entity.id === null || bundle.id === null) {
        continue;
      }
      const key = `${entity.id}\0${bundle.id}`;
      if (seen.has(key)) {
        issues.push({
          code: "DUPLICATE_EDGE",
          path: basePath,
          message: `Duplicate in_bundle edge for "${entity.id}" and "${bundle.id}".`,
        });
        continue;
      }
      seen.add(key);
      inBundle.push({ entity_id: entity.id, bundle_id: bundle.id });
    }
  }

  if (!Array.isArray(rawEdges.has_contact)) {
    issues.push({
      code: "INVALID_FIELD",
      path: "edges.has_contact",
      message: `Field "edges.has_contact" must be an array.`,
    });
  } else {
    const seen = new Set<string>();
    for (const [idx, raw] of rawEdges.has_contact.entries()) {
      const basePath = `edges.has_contact[${idx}]`;
      if (!isRecord(raw)) {
        issues.push({
          code: "INVALID_FIELD",
          path: basePath,
          message: `Edge at "${basePath}" must be a non-null JSON object.`,
        });
        continue;
      }
      const entity = validateEndpoint(
        raw.entity_id,
        CONTACT_HOLDER_TYPES,
        "gate, task, or bundle",
        `${basePath}.entity_id`,
        entityTypes,
        issues,
      );
      const contact = validateEndpoint(
        raw.contact_id,
        CONTACT_ONLY_TYPES,
        "contact",
        `${basePath}.contact_id`,
        entityTypes,
        issues,
      );

      let role: BundleContactRole | null = null;
      let roleValid = true;
      if (raw.role !== null) {
        if (typeof raw.role !== "string" || !BUNDLE_CONTACT_ROLE_SET.has(raw.role)) {
          issues.push({
            code: "INVALID_FIELD",
            path: `${basePath}.role`,
            message: `Invalid contact role at "${basePath}.role".`,
          });
          roleValid = false;
        } else if (entity.type !== null && entity.type !== "bundle") {
          issues.push({
            code: "INVALID_FIELD",
            path: `${basePath}.role`,
            message: `Contact role must be null unless entity_id references a bundle (got "${entity.type}").`,
          });
          roleValid = false;
        } else {
          role = raw.role as BundleContactRole;
        }
      }

      if (entity.id === null || contact.id === null) {
        continue;
      }
      const key = `${entity.id}\0${contact.id}`;
      if (seen.has(key)) {
        issues.push({
          code: "DUPLICATE_EDGE",
          path: basePath,
          message: `Duplicate has_contact edge for "${entity.id}" and "${contact.id}".`,
        });
        continue;
      }
      seen.add(key);
      if (roleValid) {
        hasContact.push({ entity_id: entity.id, contact_id: contact.id, role });
      }
    }
  }

  const targets: TargetsEdge[] = [];
  if (!Array.isArray(rawEdges.targets)) {
    issues.push({
      code: "INVALID_FIELD",
      path: "edges.targets",
      message: `Field "edges.targets" must be an array.`,
    });
  } else {
    const seen = new Set<string>();
    for (const [idx, raw] of rawEdges.targets.entries()) {
      const basePath = `edges.targets[${idx}]`;
      if (!isRecord(raw)) {
        issues.push({
          code: "INVALID_FIELD",
          path: basePath,
          message: `Edge at "${basePath}" must be a non-null JSON object.`,
        });
        continue;
      }
      const deliverable = validateEndpoint(
        raw.deliverable_id,
        DELIVERABLE_ONLY_TYPES,
        "deliverable",
        `${basePath}.deliverable_id`,
        entityTypes,
        issues,
      );
      const fixture = validateEndpoint(
        raw.fixture_id,
        FIXTURE_ONLY_TYPES,
        "fixture",
        `${basePath}.fixture_id`,
        entityTypes,
        issues,
      );
      if (deliverable.id === null || fixture.id === null) {
        continue;
      }
      const key = `${deliverable.id}\0${fixture.id}`;
      if (seen.has(key)) {
        issues.push({
          code: "DUPLICATE_EDGE",
          path: basePath,
          message: `Duplicate targets edge from "${deliverable.id}" to "${fixture.id}".`,
        });
        continue;
      }
      seen.add(key);
      targets.push({ deliverable_id: deliverable.id, fixture_id: fixture.id });
    }
  }

  return {
    depends_on: dependsOn,
    fulfills,
    advances,
    in_space: inSpace,
    in_bundle: inBundle,
    has_contact: hasContact,
    targets,
  };
}

function validateTimeline(
  rawTimeline: readonly unknown[],
  entityTypes: ReadonlyMap<EntityId, EntityType>,
  issues: GraphValidationIssue[],
): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const seenIds = new Set<EntityId>();

  for (const [idx, raw] of rawTimeline.entries()) {
    const basePath = `timeline[${idx}]`;
    if (!isRecord(raw)) {
      issues.push({
        code: "INVALID_FIELD",
        path: basePath,
        message: `Timeline entry at "${basePath}" must be a non-null JSON object.`,
      });
      continue;
    }

    const startLen = issues.length;
    const id = validateIdSyntax(raw.id, `${basePath}.id`, issues);
    if (id !== null) {
      if (seenIds.has(id)) {
        issues.push({
          code: "DUPLICATE_ENTITY_ID",
          path: `${basePath}.id`,
          message: `Duplicate timeline entry identifier "${id}".`,
        });
      } else {
        seenIds.add(id);
      }
    }

    const entityId = validateIdSyntax(raw.entity_id, `${basePath}.entity_id`, issues);
    if (entityId !== null && !entityTypes.has(entityId)) {
      issues.push({
        code: "ENTITY_NOT_FOUND",
        path: `${basePath}.entity_id`,
        message: `Timeline entry references unknown entity "${entityId}".`,
      });
    }

    const createdAt = validateTimestampField(raw.created_at, `${basePath}.created_at`, issues);

    if (raw.kind === "note") {
      const text = validateRequiredText(raw.text, `${basePath}.text`, "text", issues);
      if (issues.length === startLen && id !== null && entityId !== null) {
        entries.push({
          id,
          entity_id: entityId,
          created_at: createdAt,
          kind: "note",
          text,
        });
      }
    } else if (raw.kind === "system") {
      const event = validateSystemTimelineEvent(raw.event, `${basePath}.event`, issues);
      if (issues.length === startLen && id !== null && entityId !== null && event !== null) {
        entries.push({
          id,
          entity_id: entityId,
          created_at: createdAt,
          kind: "system",
          event,
        });
      }
    } else {
      issues.push({
        code: "INVALID_FIELD",
        path: `${basePath}.kind`,
        message: `Timeline entry kind must be "note" or "system".`,
      });
    }
  }

  return entries;
}

function validateReferenceSpecs(
  rawSpecs: readonly unknown[],
  entityTypes: ReadonlyMap<EntityId, EntityType>,
  issues: GraphValidationIssue[],
): ReferenceSpec[] {
  const specs: ReferenceSpec[] = [];
  const seenIds = new Set<EntityId>();

  for (const [idx, raw] of rawSpecs.entries()) {
    const basePath = `reference_specs[${idx}]`;
    if (!isRecord(raw)) {
      issues.push({
        code: "INVALID_FIELD",
        path: basePath,
        message: `Reference spec at "${basePath}" must be a non-null JSON object.`,
      });
      continue;
    }

    const startLen = issues.length;
    const id = validateIdSyntax(raw.id, `${basePath}.id`, issues);
    if (id !== null) {
      if (seenIds.has(id)) {
        issues.push({
          code: "DUPLICATE_ENTITY_ID",
          path: `${basePath}.id`,
          message: `Duplicate reference spec identifier "${id}".`,
        });
      } else {
        seenIds.add(id);
      }
    }

    const entityId = validateIdSyntax(raw.entity_id, `${basePath}.entity_id`, issues);
    if (entityId !== null && !entityTypes.has(entityId)) {
      issues.push({
        code: "ENTITY_NOT_FOUND",
        path: `${basePath}.entity_id`,
        message: `Reference spec references unknown entity "${entityId}".`,
      });
    }

    const kind = raw.kind === "note" || raw.kind === "link" ? raw.kind : null;
    if (kind === null) {
      issues.push({
        code: "INVALID_FIELD",
        path: `${basePath}.kind`,
        message: `Reference spec kind must be "note" or "link".`,
      });
    }

    const label = validateRequiredText(raw.label, `${basePath}.label`, "label", issues);

    let value = "";
    if (kind === "link") {
      if (typeof raw.value !== "string") {
        issues.push({
          code: "INVALID_URL",
          path: `${basePath}.value`,
          message: "Link reference spec value must be an http:// or https:// URL string.",
        });
      } else {
        const urlResult = validateHttpUrl(raw.value);
        if (!urlResult.ok) {
          issues.push({
            code: "INVALID_URL",
            path: `${basePath}.value`,
            message: urlResult.error.message,
          });
        } else {
          value = raw.value;
        }
      }
    } else {
      value = validateRequiredText(raw.value, `${basePath}.value`, "value", issues);
    }

    const createdAt = validateTimestampField(raw.created_at, `${basePath}.created_at`, issues);
    const updatedAt = validateTimestampField(raw.updated_at, `${basePath}.updated_at`, issues);

    if (issues.length === startLen && id !== null && entityId !== null && kind !== null) {
      specs.push({
        id,
        entity_id: entityId,
        kind,
        label,
        value,
        created_at: createdAt,
        updated_at: updatedAt,
      });
    }
  }

  return specs;
}

function validateCancellationReviews(
  rawReviews: readonly unknown[],
  entityTypes: ReadonlyMap<EntityId, EntityType>,
  issues: GraphValidationIssue[],
): CancellationReview[] {
  const reviews: CancellationReview[] = [];
  const seenIds = new Set<EntityId>();

  for (const [idx, raw] of rawReviews.entries()) {
    const basePath = `cancellation_reviews[${idx}]`;
    if (!isRecord(raw)) {
      issues.push({
        code: "INVALID_FIELD",
        path: basePath,
        message: `Cancellation review at "${basePath}" must be a non-null JSON object.`,
      });
      continue;
    }

    const startLen = issues.length;
    const id = validateIdSyntax(raw.id, `${basePath}.id`, issues);
    if (id !== null) {
      if (seenIds.has(id)) {
        issues.push({
          code: "DUPLICATE_ENTITY_ID",
          path: `${basePath}.id`,
          message: `Duplicate cancellation review identifier "${id}".`,
        });
      } else {
        seenIds.add(id);
      }
    }

    const dependent = validateEndpoint(
      raw.dependent_id,
      BLOCKABLE_TYPES,
      "gate, deliverable, or task",
      `${basePath}.dependent_id`,
      entityTypes,
      issues,
    );
    const prerequisite = validateEndpoint(
      raw.canceled_prerequisite_id,
      DELIVERABLE_OR_TASK_TYPES,
      "deliverable or task",
      `${basePath}.canceled_prerequisite_id`,
      entityTypes,
      issues,
    );
    const canceledAt = validateTimestampField(raw.canceled_at, `${basePath}.canceled_at`, issues);
    const dismissedAt = validateNullableTimestampField(
      raw.dismissed_at,
      `${basePath}.dismissed_at`,
      issues,
    );

    if (
      issues.length === startLen &&
      id !== null &&
      dependent.id !== null &&
      prerequisite.id !== null
    ) {
      reviews.push({
        id,
        dependent_id: dependent.id,
        canceled_prerequisite_id: prerequisite.id,
        canceled_at: canceledAt,
        dismissed_at: dismissedAt,
      });
    }
  }

  return reviews;
}

function validateFixtureSpaceForeignKeys(
  fixtures: Readonly<Record<EntityId, Fixture>>,
  entityTypes: ReadonlyMap<EntityId, EntityType>,
  issues: GraphValidationIssue[],
): void {
  for (const id of Object.keys(fixtures).sort(compareIds)) {
    const fixture = fixtures[id];
    if (fixture === undefined || fixture.space_id === "") {
      continue;
    }
    const path = `fixtures.${id}.space_id`;
    const targetType = entityTypes.get(fixture.space_id);
    if (targetType === undefined) {
      issues.push({
        code: "ENTITY_NOT_FOUND",
        path,
        message: `Fixture "${id}" references unknown space "${fixture.space_id}".`,
      });
    } else if (targetType !== "space") {
      issues.push({
        code: "INVALID_EDGE_ENDPOINT",
        path,
        message: `Fixture "${id}" space_id "${fixture.space_id}" has type "${targetType}", expected "space".`,
      });
    }
  }
}

function validateMediaRef(
  rawMedia: unknown,
  path: string,
  issues: GraphValidationIssue[],
): MediaRef | null {
  if (!isRecord(rawMedia)) {
    issues.push({
      code: "INVALID_FIELD",
      path,
      message: `Field "${path}" must be a non-null JSON object.`,
    });
    return null;
  }

  const startLen = issues.length;
  const id = validateIdSyntax(rawMedia.id, `${path}.id`, issues);

  let sha256 = "";
  if (typeof rawMedia.sha256 !== "string" || !SHA256_LOWER_HEX_RE.test(rawMedia.sha256)) {
    issues.push({
      code: "INVALID_FIELD",
      path: `${path}.sha256`,
      message: `Field "${path}.sha256" must be a 64-character lowercase hex string.`,
    });
  } else {
    sha256 = rawMedia.sha256;
  }

  const mime = validateEnumField<MediaMimeType>(
    rawMedia.mime,
    MEDIA_MIME_SET,
    "image/png",
    `${path}.mime`,
    "mime",
    issues,
  );

  let width = 0;
  if (
    typeof rawMedia.width !== "number" ||
    !Number.isFinite(rawMedia.width) ||
    rawMedia.width <= 0
  ) {
    issues.push({
      code: "INVALID_FIELD",
      path: `${path}.width`,
      message: `Field "${path}.width" must be a finite number greater than 0.`,
    });
  } else {
    width = rawMedia.width;
  }

  let height = 0;
  if (
    typeof rawMedia.height !== "number" ||
    !Number.isFinite(rawMedia.height) ||
    rawMedia.height <= 0
  ) {
    issues.push({
      code: "INVALID_FIELD",
      path: `${path}.height`,
      message: `Field "${path}.height" must be a finite number greater than 0.`,
    });
  } else {
    height = rawMedia.height;
  }

  let byteSize = 0;
  if (
    typeof rawMedia.byte_size !== "number" ||
    !Number.isSafeInteger(rawMedia.byte_size) ||
    rawMedia.byte_size <= 0
  ) {
    issues.push({
      code: "INVALID_FIELD",
      path: `${path}.byte_size`,
      message: `Field "${path}.byte_size" must be a positive safe integer.`,
    });
  } else {
    byteSize = rawMedia.byte_size;
  }

  let remote: MediaRemoteRef | undefined;
  if (rawMedia.remote !== undefined) {
    const remotePath = `${path}.remote`;
    if (!isRecord(rawMedia.remote)) {
      issues.push({
        code: "INVALID_FIELD",
        path: remotePath,
        message: `Field "${remotePath}" must be a non-null JSON object.`,
      });
    } else {
      const remoteStart = issues.length;
      if (rawMedia.remote.provider !== "firebase_storage") {
        issues.push({
          code: "INVALID_FIELD",
          path: `${remotePath}.provider`,
          message: `Field "${remotePath}.provider" must be "firebase_storage".`,
        });
      }
      const storagePath = validateRequiredText(
        rawMedia.remote.path,
        `${remotePath}.path`,
        "path",
        issues,
      );
      if (issues.length === remoteStart) {
        remote = {
          provider: "firebase_storage",
          path: storagePath,
        };
      }
    }
  }

  if (issues.length === startLen && id !== null) {
    return {
      id,
      sha256,
      mime,
      width,
      height,
      byte_size: byteSize,
      ...(remote !== undefined ? { remote } : {}),
    };
  }
  return null;
}

function validateFloorPlans(
  rawFloorPlans: readonly unknown[],
  entityTypes: ReadonlyMap<EntityId, EntityType>,
  issues: GraphValidationIssue[],
): { readonly floorPlans: FloorPlan[]; readonly floorPlanIds: ReadonlySet<EntityId> } {
  const floorPlans: FloorPlan[] = [];
  const floorPlanIds = new Set<EntityId>();
  const seenOrders = new Set<number>();

  for (const [idx, raw] of rawFloorPlans.entries()) {
    const basePath = `floor_plans[${idx}]`;
    if (!isRecord(raw)) {
      issues.push({
        code: "INVALID_FIELD",
        path: basePath,
        message: `Floor plan at "${basePath}" must be a non-null JSON object.`,
      });
      continue;
    }

    const startLen = issues.length;
    const id = validateIdSyntax(raw.id, `${basePath}.id`, issues);
    if (id !== null) {
      if (floorPlanIds.has(id)) {
        issues.push({
          code: "DUPLICATE_ENTITY_ID",
          path: `${basePath}.id`,
          message: `Duplicate floor plan identifier "${id}".`,
        });
      } else {
        floorPlanIds.add(id);
      }
    }

    const label = validateRequiredText(raw.label, `${basePath}.label`, "label", issues);

    let order = 0;
    if (typeof raw.order !== "number" || !Number.isSafeInteger(raw.order)) {
      issues.push({
        code: "INVALID_FIELD",
        path: `${basePath}.order`,
        message: `Field "${basePath}.order" must be a safe integer.`,
      });
    } else if (seenOrders.has(raw.order)) {
      issues.push({
        code: "INVALID_FIELD",
        path: `${basePath}.order`,
        message: `Duplicate floor plan order ${raw.order}.`,
      });
    } else {
      seenOrders.add(raw.order);
      order = raw.order;
    }

    let spaceId: EntityId | undefined;
    if (raw.space_id !== undefined) {
      const spaceEndpoint = validateEndpoint(
        raw.space_id,
        SPACE_ONLY_TYPES,
        "space",
        `${basePath}.space_id`,
        entityTypes,
        issues,
      );
      if (spaceEndpoint.id !== null) {
        spaceId = spaceEndpoint.id;
      }
    }

    const media = validateMediaRef(raw.media, `${basePath}.media`, issues);

    let replacedAt: IsoTimestamp | undefined;
    if (raw.replaced_at !== undefined) {
      replacedAt = validateTimestampField(raw.replaced_at, `${basePath}.replaced_at`, issues);
    }

    if (issues.length === startLen && id !== null && media !== null) {
      floorPlans.push({
        id,
        label,
        order,
        ...(spaceId !== undefined ? { space_id: spaceId } : {}),
        media,
        ...(replacedAt !== undefined ? { replaced_at: replacedAt } : {}),
      });
    }
  }

  return { floorPlans, floorPlanIds };
}

function validateRegions(
  rawRegions: readonly unknown[],
  floorPlanIds: ReadonlySet<EntityId>,
  entityTypes: ReadonlyMap<EntityId, EntityType>,
  issues: GraphValidationIssue[],
): Region[] {
  const regions: Region[] = [];
  const seenIds = new Set<EntityId>();
  const roomBindingsByFloorSpace = new Set<string>();
  const componentBindingsByFixture = new Set<EntityId>();

  for (const [idx, raw] of rawRegions.entries()) {
    const basePath = `regions[${idx}]`;
    if (!isRecord(raw)) {
      issues.push({
        code: "INVALID_FIELD",
        path: basePath,
        message: `Region at "${basePath}" must be a non-null JSON object.`,
      });
      continue;
    }

    const startLen = issues.length;
    const id = validateIdSyntax(raw.id, `${basePath}.id`, issues);
    if (id !== null) {
      if (seenIds.has(id)) {
        issues.push({
          code: "DUPLICATE_ENTITY_ID",
          path: `${basePath}.id`,
          message: `Duplicate region identifier "${id}".`,
        });
      } else {
        seenIds.add(id);
      }
    }

    const floorId = validateIdSyntax(raw.floor_id, `${basePath}.floor_id`, issues);
    if (floorId !== null && !floorPlanIds.has(floorId)) {
      issues.push({
        code: "FLOOR_PLAN_NOT_FOUND",
        path: `${basePath}.floor_id`,
        message: `Region references unknown floor plan "${floorId}".`,
      });
    }

    const kindValid = typeof raw.kind === "string" && REGION_KIND_SET.has(raw.kind);
    const kind = validateEnumField<RegionKind>(
      raw.kind,
      REGION_KIND_SET,
      "room",
      `${basePath}.kind`,
      "kind",
      issues,
    );

    const polygonRes = validateNormalizedPolygon(raw.polygon, `${basePath}.polygon`);
    if (!polygonRes.ok) {
      for (const polyIssue of polygonRes.error) {
        issues.push(polyIssue);
      }
    }

    const label = validateRequiredText(raw.label, `${basePath}.label`, "label", issues);

    let confidence: number | undefined;
    if (raw.confidence !== undefined) {
      if (
        typeof raw.confidence !== "number" ||
        !Number.isFinite(raw.confidence) ||
        raw.confidence < 0 ||
        raw.confidence > 1
      ) {
        issues.push({
          code: "INVALID_FIELD",
          path: `${basePath}.confidence`,
          message: `Field "${basePath}.confidence" must be a finite number in [0, 1].`,
        });
      } else {
        confidence = raw.confidence;
      }
    }

    const status = validateEnumField<RegionStatus>(
      raw.status,
      REGION_STATUS_SET,
      "confirmed",
      `${basePath}.status`,
      "status",
      issues,
    );

    let needsReview: true | undefined;
    if (raw.needs_review !== undefined) {
      if (raw.needs_review !== true) {
        issues.push({
          code: "INVALID_FIELD",
          path: `${basePath}.needs_review`,
          message: `Field "${basePath}.needs_review" must be true when present.`,
        });
      } else {
        needsReview = true;
      }
    }

    let boundEntityId: EntityId | undefined;
    if (raw.bound_entity_id !== undefined) {
      const boundPath = `${basePath}.bound_entity_id`;
      if (!kindValid) {
        validateIdSyntax(raw.bound_entity_id, boundPath, issues);
      } else if (kind === "room") {
        const endpoint = validateEndpoint(
          raw.bound_entity_id,
          SPACE_ONLY_TYPES,
          "space",
          boundPath,
          entityTypes,
          issues,
        );
        if (endpoint.id !== null) {
          boundEntityId = endpoint.id;
          if (floorId !== null) {
            const bindingKey = `${floorId}\0${endpoint.id}`;
            if (roomBindingsByFloorSpace.has(bindingKey)) {
              issues.push({
                code: "DUPLICATE_SPACE_REGION_BINDING",
                path: boundPath,
                message: `Space "${endpoint.id}" is already bound to another room region on floor "${floorId}".`,
              });
            } else {
              roomBindingsByFloorSpace.add(bindingKey);
            }
          }
        }
      } else {
        const endpoint = validateEndpoint(
          raw.bound_entity_id,
          FIXTURE_ONLY_TYPES,
          "fixture",
          boundPath,
          entityTypes,
          issues,
        );
        if (endpoint.id !== null) {
          boundEntityId = endpoint.id;
          if (componentBindingsByFixture.has(endpoint.id)) {
            issues.push({
              code: "DUPLICATE_FIXTURE_REGION_BINDING",
              path: boundPath,
              message: `Fixture "${endpoint.id}" is already bound to another component region.`,
            });
          } else {
            componentBindingsByFixture.add(endpoint.id);
          }
        }
      }
    }

    if (issues.length === startLen && id !== null && floorId !== null && polygonRes.ok) {
      regions.push({
        id,
        floor_id: floorId,
        kind,
        polygon: polygonRes.value,
        label,
        ...(confidence !== undefined ? { confidence } : {}),
        status,
        ...(needsReview !== undefined ? { needs_review: needsReview } : {}),
        ...(boundEntityId !== undefined ? { bound_entity_id: boundEntityId } : {}),
      });
    }
  }

  return regions;
}

function validateEntityMap<T>(
  rawMap: unknown,
  mapName: string,
  entityType: EntityType,
  target: Record<EntityId, T>,
  entityTypes: Map<EntityId, EntityType>,
  issues: GraphValidationIssue[],
  parseEntity: (key: EntityId, raw: Record<string, unknown>, basePath: string) => T,
): void {
  if (!isRecord(rawMap)) {
    issues.push({
      code: "INVALID_FIELD",
      path: mapName,
      message: `Field "${mapName}" must be a JSON object map.`,
    });
    return;
  }

  for (const key of Object.keys(rawMap).sort(compareIds)) {
    const raw = validateEntityMapEntryHeader(
      mapName,
      entityType,
      key,
      rawMap[key],
      entityTypes,
      issues,
    );
    if (raw === null) {
      continue;
    }
    setRecordEntry(target, key, parseEntity(key, raw, `${mapName}.${key}`));
  }
}

function formatGraphValidationIssues(issues: readonly GraphValidationIssue[]): string {
  const details = issues
    .map(
      (issue) =>
        `[${issue.code}] ${issue.path.length > 0 ? issue.path : "<root>"}: ${issue.message}`,
    )
    .join("; ");
  return `Graph validation failed with ${issues.length} issue(s): ${details}`;
}

export function validateGraph(
  input: unknown,
): Result<CasaOpsGraph, readonly GraphValidationIssue[]> {
  if (!isRecord(input)) {
    return err([
      {
        code: "INVALID_FIELD",
        path: "",
        message: "Graph must be a non-null JSON object.",
      },
    ]);
  }

  const issues: GraphValidationIssue[] = [];
  const entityTypes = new Map<EntityId, EntityType>();

  type MutableSpace = { -readonly [K in keyof Space]: Space[K] };
  type MutableGate = { -readonly [K in keyof Gate]: Gate[K] };
  type MutableTask = { -readonly [K in keyof Task]: Task[K] };

  const spaces: Record<EntityId, MutableSpace> = {};
  const gates: Record<EntityId, MutableGate> = {};
  const deliverables: Record<EntityId, Deliverable> = {};
  const tasks: Record<EntityId, MutableTask> = {};
  const bundles: Record<EntityId, Bundle> = {};
  const contacts: Record<EntityId, Contact> = {};
  const fixtures: Record<EntityId, Fixture> = {};

  // =========================================================================
  // Phase 1: Root shape & Entity Validation
  // =========================================================================
  validateEntityMap(
    input.spaces,
    "spaces",
    "space",
    spaces,
    entityTypes,
    issues,
    (key, raw, basePath) => ({
      id: key,
      title: validateRequiredText(raw.title, `${basePath}.title`, "title", issues),
      description: validateOptionalString(
        raw.description,
        `${basePath}.description`,
        "description",
        issues,
      ),
      parent_id: validateNullableParentIdSyntax(raw.parent_id, `${basePath}.parent_id`, issues),
      created_at: validateTimestampField(raw.created_at, `${basePath}.created_at`, issues),
      updated_at: validateTimestampField(raw.updated_at, `${basePath}.updated_at`, issues),
    }),
  );

  validateEntityMap(
    input.gates,
    "gates",
    "gate",
    gates,
    entityTypes,
    issues,
    (key, raw, basePath) => ({
      id: key,
      title: validateRequiredText(raw.title, `${basePath}.title`, "title", issues),
      description: validateOptionalString(
        raw.description,
        `${basePath}.description`,
        "description",
        issues,
      ),
      parent_id: validateNullableParentIdSyntax(raw.parent_id, `${basePath}.parent_id`, issues),
      status: validateEnumField<GateStatus>(
        raw.status,
        GATE_STATUS_SET,
        "locked",
        `${basePath}.status`,
        "status",
        issues,
      ),
      unlock_date: validateNullableDateField(raw.unlock_date, `${basePath}.unlock_date`, issues),
      ball_in_court: validateEnumField<GateBallInCourt>(
        raw.ball_in_court,
        GATE_BALL_IN_COURT_SET,
        "none",
        `${basePath}.ball_in_court`,
        "ball_in_court",
        issues,
      ),
      follow_up_date: validateNullableDateField(
        raw.follow_up_date,
        `${basePath}.follow_up_date`,
        issues,
      ),
      priority: validateNullableEnumField<Priority>(
        raw.priority,
        PRIORITY_SET,
        `${basePath}.priority`,
        "priority",
        issues,
      ),
      created_at: validateTimestampField(raw.created_at, `${basePath}.created_at`, issues),
      updated_at: validateTimestampField(raw.updated_at, `${basePath}.updated_at`, issues),
    }),
  );

  validateEntityMap(
    input.deliverables,
    "deliverables",
    "deliverable",
    deliverables,
    entityTypes,
    issues,
    (key, raw, basePath) => ({
      id: key,
      title: validateRequiredText(raw.title, `${basePath}.title`, "title", issues),
      description: validateOptionalString(
        raw.description,
        `${basePath}.description`,
        "description",
        issues,
      ),
      status: validateEnumField<DeliverableStatus>(
        raw.status,
        DELIVERABLE_STATUS_SET,
        "planned",
        `${basePath}.status`,
        "status",
        issues,
      ),
      priority: validateEnumField<Priority>(
        raw.priority,
        PRIORITY_SET,
        "P2",
        `${basePath}.priority`,
        "priority",
        issues,
      ),
      created_at: validateTimestampField(raw.created_at, `${basePath}.created_at`, issues),
      updated_at: validateTimestampField(raw.updated_at, `${basePath}.updated_at`, issues),
    }),
  );

  validateEntityMap(
    input.tasks,
    "tasks",
    "task",
    tasks,
    entityTypes,
    issues,
    (key, raw, basePath) => ({
      id: key,
      title: validateRequiredText(raw.title, `${basePath}.title`, "title", issues),
      description: validateOptionalString(
        raw.description,
        `${basePath}.description`,
        "description",
        issues,
      ),
      parent_id: validateNullableParentIdSyntax(raw.parent_id, `${basePath}.parent_id`, issues),
      execution_type: validateNullableEnumField<ExecutionType>(
        raw.execution_type,
        EXECUTION_TYPE_SET,
        `${basePath}.execution_type`,
        "execution_type",
        issues,
      ),
      status: validateEnumField<TaskStatus>(
        raw.status,
        TASK_STATUS_SET,
        "todo",
        `${basePath}.status`,
        "status",
        issues,
      ),
      priority: validateEnumField<Priority>(
        raw.priority,
        PRIORITY_SET,
        "P2",
        `${basePath}.priority`,
        "priority",
        issues,
      ),
      ball_in_court: validateEnumField<TaskBallInCourt>(
        raw.ball_in_court,
        TASK_BALL_IN_COURT_SET,
        "me",
        `${basePath}.ball_in_court`,
        "ball_in_court",
        issues,
      ),
      follow_up_date: validateNullableDateField(
        raw.follow_up_date,
        `${basePath}.follow_up_date`,
        issues,
      ),
      scheduled_date: validateNullableDateField(
        raw.scheduled_date,
        `${basePath}.scheduled_date`,
        issues,
      ),
      created_at: validateTimestampField(raw.created_at, `${basePath}.created_at`, issues),
      updated_at: validateTimestampField(raw.updated_at, `${basePath}.updated_at`, issues),
    }),
  );

  validateEntityMap(
    input.bundles,
    "bundles",
    "bundle",
    bundles,
    entityTypes,
    issues,
    (key, raw, basePath) => ({
      id: key,
      title: validateRequiredText(raw.title, `${basePath}.title`, "title", issues),
      description: validateOptionalString(
        raw.description,
        `${basePath}.description`,
        "description",
        issues,
      ),
      kind: validateEnumField<BundleKind>(
        raw.kind,
        BUNDLE_KIND_SET,
        "vendor_quote",
        `${basePath}.kind`,
        "kind",
        issues,
      ),
      notes: validateOptionalString(raw.notes, `${basePath}.notes`, "notes", issues),
      created_at: validateTimestampField(raw.created_at, `${basePath}.created_at`, issues),
      updated_at: validateTimestampField(raw.updated_at, `${basePath}.updated_at`, issues),
    }),
  );

  validateEntityMap(
    input.contacts,
    "contacts",
    "contact",
    contacts,
    entityTypes,
    issues,
    (key, raw, basePath) => ({
      id: key,
      name: validateRequiredText(raw.name, `${basePath}.name`, "name", issues),
      role_or_trade: validateOptionalString(
        raw.role_or_trade,
        `${basePath}.role_or_trade`,
        "role_or_trade",
        issues,
      ),
      phone: validateOptionalString(raw.phone, `${basePath}.phone`, "phone", issues),
      email: validateOptionalString(raw.email, `${basePath}.email`, "email", issues),
      notes: validateOptionalString(raw.notes, `${basePath}.notes`, "notes", issues),
      created_at: validateTimestampField(raw.created_at, `${basePath}.created_at`, issues),
      updated_at: validateTimestampField(raw.updated_at, `${basePath}.updated_at`, issues),
    }),
  );

  validateEntityMap(
    input.fixtures,
    "fixtures",
    "fixture",
    fixtures,
    entityTypes,
    issues,
    (key, raw, basePath) => {
      let notes: string | undefined;
      if (raw.notes !== undefined) {
        notes = validateOptionalString(raw.notes, `${basePath}.notes`, "notes", issues);
      }
      return {
        id: key,
        title: validateRequiredText(raw.title, `${basePath}.title`, "title", issues),
        kind: validateEnumField<FixtureKind>(
          raw.kind,
          FIXTURE_KIND_SET,
          "other",
          `${basePath}.kind`,
          "kind",
          issues,
        ),
        space_id: validateIdSyntax(raw.space_id, `${basePath}.space_id`, issues) ?? "",
        ...(notes !== undefined ? { notes } : {}),
        created_at: validateTimestampField(raw.created_at, `${basePath}.created_at`, issues),
        updated_at: validateTimestampField(raw.updated_at, `${basePath}.updated_at`, issues),
      };
    },
  );

  // =========================================================================
  // Phase 2: Parent & Space FKs, Edges, Timeline, Specs, Reviews, Floor Plans & Regions
  // =========================================================================
  validateParentForeignKeys("spaces", "space", spaces, entityTypes, issues);
  validateParentForeignKeys("gates", "gate", gates, entityTypes, issues);
  validateParentForeignKeys("tasks", "task", tasks, entityTypes, issues);
  validateFixtureSpaceForeignKeys(fixtures, entityTypes, issues);

  let edges: GraphEdges = {
    depends_on: [],
    fulfills: [],
    advances: [],
    in_space: [],
    in_bundle: [],
    has_contact: [],
    targets: [],
  };
  if (!isRecord(input.edges)) {
    issues.push({
      code: "INVALID_FIELD",
      path: "edges",
      message: `Field "edges" must be a non-null JSON object.`,
    });
  } else {
    edges = validateEdges(input.edges, entityTypes, issues);
  }

  let timeline: TimelineEntry[] = [];
  if (!Array.isArray(input.timeline)) {
    issues.push({
      code: "INVALID_FIELD",
      path: "timeline",
      message: `Field "timeline" must be an array.`,
    });
  } else {
    timeline = validateTimeline(input.timeline, entityTypes, issues);
  }

  let referenceSpecs: ReferenceSpec[] = [];
  if (!Array.isArray(input.reference_specs)) {
    issues.push({
      code: "INVALID_FIELD",
      path: "reference_specs",
      message: `Field "reference_specs" must be an array.`,
    });
  } else {
    referenceSpecs = validateReferenceSpecs(input.reference_specs, entityTypes, issues);
  }

  let cancellationReviews: CancellationReview[] = [];
  if (!Array.isArray(input.cancellation_reviews)) {
    issues.push({
      code: "INVALID_FIELD",
      path: "cancellation_reviews",
      message: `Field "cancellation_reviews" must be an array.`,
    });
  } else {
    cancellationReviews = validateCancellationReviews(
      input.cancellation_reviews,
      entityTypes,
      issues,
    );
  }

  let floorPlans: FloorPlan[] = [];
  let floorPlanIds: ReadonlySet<EntityId> = new Set<EntityId>();
  if (!Array.isArray(input.floor_plans)) {
    issues.push({
      code: "INVALID_FIELD",
      path: "floor_plans",
      message: `Field "floor_plans" must be an array.`,
    });
  } else {
    const validatedFloors = validateFloorPlans(input.floor_plans, entityTypes, issues);
    floorPlans = validatedFloors.floorPlans;
    floorPlanIds = validatedFloors.floorPlanIds;
  }

  let regions: Region[] = [];
  if (!Array.isArray(input.regions)) {
    issues.push({
      code: "INVALID_FIELD",
      path: "regions",
      message: `Field "regions" must be an array.`,
    });
  } else {
    regions = validateRegions(input.regions, floorPlanIds, entityTypes, issues);
  }

  const partialGraph: CasaOpsGraph = {
    spaces,
    gates,
    deliverables,
    tasks,
    bundles,
    contacts,
    fixtures,
    edges,
    timeline,
    reference_specs: referenceSpecs,
    cancellation_reviews: cancellationReviews,
    floor_plans: floorPlans,
    regions,
  };

  // =========================================================================
  // Phase 3: Forest & G_prec Acyclicity
  // =========================================================================
  for (const forestError of checkForestCycles(partialGraph)) {
    issues.push({
      code: "FOREST_CYCLE",
      path: `${ENTITY_MAP_NAME[forestError.entity_type]}.${forestError.node_id}.parent_id`,
      message: forestError.message,
      cycle_node_ids: forestError.cycle_node_ids,
    });
  }

  const index = buildGraphIndex(partialGraph);
  const gprec = buildPrecedenceGraph(partialGraph, index);
  const precedenceCycle = detectPrecedenceCycle(partialGraph, gprec);
  if (precedenceCycle !== null) {
    issues.push({
      code: "G_PREC_CYCLE",
      path: "g_prec",
      message: precedenceCycle.message,
      cycle: precedenceCycle,
    });
  }

  // =========================================================================
  // Phase 4: Containment Completion Consistency
  // =========================================================================
  for (const violation of checkContainmentConsistency(partialGraph, index)) {
    issues.push({
      code: "CONTAINMENT_INCONSISTENCY",
      path: `${ENTITY_MAP_NAME[violation.entity_type]}.${violation.entity_id}`,
      message: violation.message,
    });
  }

  if (issues.length > 0) {
    return err(issues);
  }

  return ok(partialGraph);
}

export function validateGraphSnapshotEnvelope(
  input: unknown,
): Result<SnapshotEnvelope<CasaOpsGraph>, GraphSnapshotValidationError> {
  const envelopeResult = validateSnapshotEnvelope(input);
  if (!envelopeResult.ok) {
    return err({
      code: envelopeResult.error.code,
      message: envelopeResult.error.message,
    });
  }

  const timestampResult = validateIsoTimestamp(envelopeResult.value.exported_at);
  if (!timestampResult.ok) {
    return err({
      code: "INVALID_TIMESTAMP",
      message: timestampResult.error.message,
    });
  }

  const payloadResult = validateGraph(envelopeResult.value.payload);
  if (!payloadResult.ok) {
    return err({
      code: "INVALID_PAYLOAD",
      message: formatGraphValidationIssues(payloadResult.error),
      issues: payloadResult.error,
    });
  }

  return ok({
    schema_version: envelopeResult.value.schema_version,
    exported_at: timestampResult.value,
    payload: payloadResult.value,
    ...(envelopeResult.value.media !== undefined ? { media: envelopeResult.value.media } : {}),
  });
}

export function createGraphPayloadValidator(): PayloadValidator<CasaOpsGraph> {
  return (payload: unknown): Result<CasaOpsGraph, string> => {
    const result = validateGraph(payload);
    if (!result.ok) {
      return err(formatGraphValidationIssues(result.error));
    }
    return ok(result.value);
  };
}

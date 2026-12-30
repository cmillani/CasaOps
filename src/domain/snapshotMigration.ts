import { err, ok, type Result } from "./result";
import { SCHEMA_VERSION, type SnapshotEnvelope, type SnapshotValidationIssue } from "./snapshot";
import type { IsoTimestamp } from "./types";

export interface MigrationContext {
  readonly exported_at: IsoTimestamp;
}

export type SnapshotMigrationStepError = string | readonly SnapshotValidationIssue[];

export interface SnapshotMigrationStep {
  readonly from_version: number;
  readonly to_version: number;
  readonly migrate: (
    payload: unknown,
    ctx: MigrationContext,
  ) => Result<unknown, SnapshotMigrationStepError>;
}

export type SnapshotMigrationRegistry = readonly SnapshotMigrationStep[];

export interface SnapshotMigrationError {
  readonly code: "INVALID_MIGRATION_REGISTRY" | "UNSUPPORTED_SCHEMA_VERSION" | "MIGRATION_FAILED";
  readonly message: string;
  readonly issues: readonly SnapshotValidationIssue[];
  readonly from_version?: number;
  readonly to_version?: number;
  readonly found_version?: number;
  readonly supported_version?: number;
}

export interface MigratedSnapshotEnvelope {
  readonly envelope: SnapshotEnvelope<unknown>;
  readonly migrated_from_version: number | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function migrateV1ToV2Payload(payload: unknown): Result<unknown, SnapshotMigrationStepError> {
  if (!isPlainObject(payload)) {
    return err("Snapshot v1 payload must be a non-null JSON object.");
  }

  const nextPayload: Record<string, unknown> = { ...payload };
  if (!Object.hasOwn(nextPayload, "fixtures") || nextPayload.fixtures === undefined) {
    nextPayload.fixtures = {};
  }

  if (isPlainObject(nextPayload.edges)) {
    const nextEdges: Record<string, unknown> = { ...nextPayload.edges };
    if (!Object.hasOwn(nextEdges, "targets") || nextEdges.targets === undefined) {
      nextEdges.targets = [];
    }
    nextPayload.edges = nextEdges;
  }

  if (!Object.hasOwn(nextPayload, "floor_plans") || nextPayload.floor_plans === undefined) {
    nextPayload.floor_plans = [];
  }

  if (!Object.hasOwn(nextPayload, "regions") || nextPayload.regions === undefined) {
    nextPayload.regions = [];
  }

  return ok(nextPayload);
}

function setOwnProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function clonePlainObject(raw: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    setOwnProperty(copy, key, raw[key]);
  }
  return copy;
}

function migrateV2ToV3Payload(payload: unknown): Result<unknown, SnapshotMigrationStepError> {
  if (!isPlainObject(payload)) {
    return ok(payload);
  }

  const nextPayload = clonePlainObject(payload);
  const rawTasks = Object.hasOwn(payload, "tasks") ? payload.tasks : undefined;
  if (!isPlainObject(rawTasks)) {
    return ok(nextPayload);
  }

  const nextTasks: Record<string, unknown> = {};
  for (const key of Object.keys(rawTasks)) {
    const rawTask = rawTasks[key];
    if (!isPlainObject(rawTask)) {
      setOwnProperty(nextTasks, key, rawTask);
      continue;
    }

    const nextTask = clonePlainObject(rawTask);
    if (!Object.hasOwn(nextTask, "scheduled_date") || nextTask.scheduled_date === undefined) {
      setOwnProperty(nextTask, "scheduled_date", null);
    }
    setOwnProperty(nextTasks, key, nextTask);
  }

  setOwnProperty(nextPayload, "tasks", nextTasks);
  return ok(nextPayload);
}

function migrateV3ToV4Payload(payload: unknown): Result<unknown, SnapshotMigrationStepError> {
  if (!isPlainObject(payload)) {
    return ok(payload);
  }

  const nextPayload = clonePlainObject(payload);

  const rawTasks = Object.hasOwn(payload, "tasks") ? payload.tasks : undefined;
  if (isPlainObject(rawTasks)) {
    const nextTasks: Record<string, unknown> = {};
    for (const key of Object.keys(rawTasks)) {
      const rawTask = rawTasks[key];
      if (!isPlainObject(rawTask)) {
        setOwnProperty(nextTasks, key, rawTask);
        continue;
      }

      const nextTask = clonePlainObject(rawTask);
      if (!Object.hasOwn(nextTask, "recurrence") || nextTask.recurrence === undefined) {
        setOwnProperty(nextTask, "recurrence", null);
      }
      setOwnProperty(nextTasks, key, nextTask);
    }
    setOwnProperty(nextPayload, "tasks", nextTasks);
  }

  const rawEdges = Object.hasOwn(payload, "edges") ? payload.edges : undefined;
  if (isPlainObject(rawEdges)) {
    const rawTargets = Object.hasOwn(rawEdges, "targets") ? rawEdges.targets : undefined;
    if (Array.isArray(rawTargets)) {
      const nextEdges = clonePlainObject(rawEdges);
      const nextTargets = rawTargets.map((rawEdge: unknown) => {
        if (!isPlainObject(rawEdge)) {
          return rawEdge;
        }
        const hasEntityId = Object.hasOwn(rawEdge, "entity_id") && rawEdge.entity_id !== undefined;
        const legacyDeliverableId = Object.hasOwn(rawEdge, "deliverable_id")
          ? rawEdge.deliverable_id
          : undefined;
        if (!hasEntityId && typeof legacyDeliverableId === "string") {
          const migratedEdge: Record<string, unknown> = {};
          setOwnProperty(migratedEdge, "entity_id", legacyDeliverableId);
          for (const key of Object.keys(rawEdge)) {
            if (key === "deliverable_id" || key === "entity_id") {
              continue;
            }
            setOwnProperty(migratedEdge, key, rawEdge[key]);
          }
          return migratedEdge;
        }
        return clonePlainObject(rawEdge);
      });
      setOwnProperty(nextEdges, "targets", nextTargets);
      setOwnProperty(nextPayload, "edges", nextEdges);
    }
  }

  return ok(nextPayload);
}

export const CASAOPS_SNAPSHOT_MIGRATIONS: SnapshotMigrationRegistry = [
  {
    from_version: 1,
    to_version: 2,
    migrate: (payload) => migrateV1ToV2Payload(payload),
  },
  {
    from_version: 2,
    to_version: 3,
    migrate: (payload) => migrateV2ToV3Payload(payload),
  },
  {
    from_version: 3,
    to_version: 4,
    migrate: (payload) => migrateV3ToV4Payload(payload),
  },
];

function invalidRegistryError(message: string): SnapshotMigrationError {
  return {
    code: "INVALID_MIGRATION_REGISTRY",
    message,
    issues: [
      {
        code: "INVALID_MIGRATION_REGISTRY",
        path: "",
        message,
      },
    ],
  };
}

function buildValidatedStepMap(
  registry: SnapshotMigrationRegistry,
): Result<ReadonlyMap<number, SnapshotMigrationStep>, SnapshotMigrationError> {
  const stepMap = new Map<number, SnapshotMigrationStep>();

  for (const step of registry) {
    if (!Number.isSafeInteger(step.from_version) || step.from_version < 1) {
      return err(
        invalidRegistryError(
          `Migration step from_version must be a positive safe integer (found ${String(step.from_version)}).`,
        ),
      );
    }

    if (!Number.isSafeInteger(step.to_version) || step.to_version !== step.from_version + 1) {
      return err(
        invalidRegistryError(
          `Migration step from v${step.from_version} must target v${step.from_version + 1} (found v${String(step.to_version)}).`,
        ),
      );
    }

    if (stepMap.has(step.from_version)) {
      return err(
        invalidRegistryError(
          `Duplicate migration step registered for from_version v${step.from_version}.`,
        ),
      );
    }

    stepMap.set(step.from_version, step);
  }

  return ok(stepMap);
}

export function migrateSnapshotEnvelope(
  envelope: SnapshotEnvelope<unknown>,
  registry: SnapshotMigrationRegistry,
  targetVersion: number = SCHEMA_VERSION,
): Result<MigratedSnapshotEnvelope, SnapshotMigrationError> {
  if (!Number.isSafeInteger(targetVersion) || targetVersion < 1) {
    return err(
      invalidRegistryError(
        `Migration targetVersion must be a positive safe integer (found ${String(targetVersion)}).`,
      ),
    );
  }

  const stepMapResult = buildValidatedStepMap(registry);
  if (!stepMapResult.ok) {
    return stepMapResult;
  }

  const initialVersion = envelope.schema_version;
  if (!Number.isSafeInteger(initialVersion) || initialVersion < 1) {
    const message = `Snapshot schema_version must be a positive safe integer (found ${String(initialVersion)}).`;
    return err({
      code: "MIGRATION_FAILED",
      message,
      issues: [{ code: "MIGRATION_FAILED", path: "schema_version", message }],
    });
  }

  if (initialVersion > targetVersion) {
    const message = `Snapshot schema_version ${initialVersion} is newer than supported version ${targetVersion}.`;
    return err({
      code: "UNSUPPORTED_SCHEMA_VERSION",
      message,
      found_version: initialVersion,
      supported_version: targetVersion,
      issues: [{ code: "UNSUPPORTED_SCHEMA_VERSION", path: "schema_version", message }],
    });
  }

  if (initialVersion === targetVersion) {
    return ok({
      envelope,
      migrated_from_version: null,
    });
  }

  const stepMap = stepMapResult.value;
  const ctx: MigrationContext = { exported_at: envelope.exported_at };
  let currentPayload: unknown = envelope.payload;

  for (let version = initialVersion; version < targetVersion; version += 1) {
    const nextVersion = version + 1;
    const step = stepMap.get(version);

    if (step === undefined) {
      const message = `Missing snapshot migration step from v${version} to v${nextVersion}.`;
      return err({
        code: "MIGRATION_FAILED",
        message,
        from_version: version,
        to_version: nextVersion,
        issues: [{ code: "MIGRATION_FAILED", path: "", message }],
      });
    }

    const stepResult = step.migrate(currentPayload, ctx);
    if (!stepResult.ok) {
      const stepError = stepResult.error;
      let issues: readonly SnapshotValidationIssue[];
      let message: string;

      if (typeof stepError === "string") {
        message = stepError;
        issues = [{ code: "MIGRATION_FAILED", path: "", message: stepError }];
      } else if (stepError.length > 0) {
        issues = stepError;
        message = stepError[0]?.message ?? `Migration from v${version} to v${nextVersion} failed.`;
      } else {
        message = `Migration from v${version} to v${nextVersion} failed.`;
        issues = [{ code: "MIGRATION_FAILED", path: "", message }];
      }

      return err({
        code: "MIGRATION_FAILED",
        message,
        from_version: version,
        to_version: nextVersion,
        issues,
      });
    }

    currentPayload = stepResult.value;
  }

  return ok({
    envelope: {
      schema_version: targetVersion,
      exported_at: envelope.exported_at,
      payload: currentPayload,
      ...(envelope.media !== undefined ? { media: envelope.media } : {}),
    },
    migrated_from_version: initialVersion,
  });
}

export function migrateSnapshot(
  envelope: SnapshotEnvelope<unknown>,
): Result<MigratedSnapshotEnvelope, SnapshotMigrationError> {
  return migrateSnapshotEnvelope(envelope, CASAOPS_SNAPSHOT_MIGRATIONS, SCHEMA_VERSION);
}

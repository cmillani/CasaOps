import { deriveGraphState } from "../derive";
import { buildPrecedenceGraph, detectPrecedenceCycle } from "../gprec";
import {
  getEntity,
  getOwnRecordValue,
  isBlockableType,
  resolveAuxiliaryId,
  resolveNewEntityId,
  setOwnRecordValue,
} from "../graph";
import { transitionStatus } from "../mutations/transition";
import { err, ok, type Result } from "../result";
import { validateIsoDate, validateIsoTimestamp } from "../temporal";
import type {
  CasaOpsGraph,
  Deliverable,
  DependsOnEdge,
  DiscoverySpawnDeliverableDraft,
  DiscoverySpawnDraft,
  DiscoverySpawnTaskDraft,
  DomainError,
  EntityId,
  ExecutionType,
  ExpandDiscoveryInput,
  ExpandDiscoveryOutput,
  FulfillsEdge,
  HasContactEdge,
  InBundleEdge,
  InSpaceEdge,
  IsoDate,
  MutationContext,
  Priority,
  Task,
  TaskBallInCourt,
  TimelineEntry,
} from "../types";

const VALID_PRIORITIES: readonly Priority[] = ["P0", "P1", "P2", "P3"];
const VALID_EXECUTION_TYPE_MAP: Readonly<Record<ExecutionType, true>> = {
  diy: true,
  outreach: true,
  purchase: true,
  vendor: true,
  coordination: true,
  discovery: true,
};
const VALID_EXECUTION_TYPES: ReadonlySet<string> = new Set(Object.keys(VALID_EXECUTION_TYPE_MAP));
const VALID_TASK_BALL_IN_COURT: readonly TaskBallInCourt[] = ["me", "external"];

function isValidPriority(value: unknown): value is Priority {
  return typeof value === "string" && (VALID_PRIORITIES as readonly string[]).includes(value);
}

function isValidExecutionType(value: unknown): value is ExecutionType {
  return typeof value === "string" && VALID_EXECUTION_TYPES.has(value);
}

function isValidTaskBallInCourt(value: unknown): value is TaskBallInCourt {
  return (
    typeof value === "string" && (VALID_TASK_BALL_IN_COURT as readonly string[]).includes(value)
  );
}

function cloneRecord<T>(source: Readonly<Record<EntityId, T>>): Record<EntityId, T> {
  const copy: Record<EntityId, T> = {};
  for (const key of Object.keys(source)) {
    const value = getOwnRecordValue(source, key);
    if (value !== undefined) {
      setOwnRecordValue(copy, key, value);
    }
  }
  return copy;
}

function deduplicateIds(ids: readonly EntityId[] | undefined): readonly EntityId[] {
  if (ids === undefined || ids.length === 0) {
    return [];
  }
  const seen = new Set<EntityId>();
  const result: EntityId[] = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function deduplicateTrimmedKeys(keys: readonly string[] | undefined): readonly string[] {
  if (keys === undefined || keys.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of keys) {
    const trimmed = raw.trim();
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return result;
}

function edgePairKey(a: EntityId, b: EntityId): string {
  return `${a}\0${b}`;
}

interface NormalizedTaskDraft {
  readonly kind: "task";
  readonly draft: DiscoverySpawnTaskDraft;
  readonly tempKey: string;
  readonly title: string;
  readonly description: string;
  readonly executionType: ExecutionType | null;
  readonly priority: Priority;
  readonly ballInCourt: TaskBallInCourt;
  readonly followUpDate: IsoDate | null;
  readonly scheduledDate: IsoDate | null;
  readonly spaceIds: readonly EntityId[];
  readonly bundleIds: readonly EntityId[];
  readonly contactIds: readonly EntityId[];
  readonly fulfillsTargetIds: readonly EntityId[];
  readonly fulfillsTempKeys: readonly string[];
  readonly dependsOnTempKeys: readonly string[];
  readonly dependsOnTargetIds: readonly EntityId[];
}

interface NormalizedDeliverableDraft {
  readonly kind: "deliverable";
  readonly draft: DiscoverySpawnDeliverableDraft;
  readonly tempKey: string;
  readonly title: string;
  readonly description: string;
  readonly priority: Priority;
  readonly spaceIds: readonly EntityId[];
  readonly bundleIds: readonly EntityId[];
  readonly dependsOnTempKeys: readonly string[];
  readonly dependsOnTargetIds: readonly EntityId[];
  readonly wireExistingDependentDeliverableIds: readonly EntityId[];
}

type NormalizedDraft = NormalizedTaskDraft | NormalizedDeliverableDraft;

/**
 * Atomically expands a `discovery` task into one or more spawned Tasks and/or
 * Deliverables, wiring `DEPENDS_ON` edges (never `PARENT_OF`), intra-batch
 * dependencies/fulfillments, existing-deliverable prerequisite links, timeline
 * audit entry, and optional close-out of the discovery task.
 */
export function expandDiscoveryTask(
  graph: CasaOpsGraph,
  input: ExpandDiscoveryInput,
  ctx: MutationContext,
  today: IsoDate,
): Result<ExpandDiscoveryOutput, DomainError> {
  // 1. Validate temporal arguments
  const validatedToday = validateIsoDate(today);
  if (!validatedToday.ok) {
    return validatedToday;
  }
  const validatedNow = validateIsoTimestamp(ctx.now);
  if (!validatedNow.ok) {
    return validatedNow;
  }

  // 2. Validate discovery_task_id preconditions
  const discoveryLookup = getEntity(graph, input.discovery_task_id);
  if (discoveryLookup === null) {
    return err({
      code: "ENTITY_NOT_FOUND",
      message: `Entity "${input.discovery_task_id}" not found.`,
      entity_id: input.discovery_task_id,
    });
  }
  if (discoveryLookup.type !== "task" || discoveryLookup.entity.execution_type !== "discovery") {
    return err({
      code: "INVALID_DISCOVERY_EXPANSION",
      message: `Entity "${input.discovery_task_id}" is not a discovery task.`,
      entity_id: input.discovery_task_id,
      expansion_reason: "not_discovery_task",
    });
  }
  const discoveryTask = discoveryLookup.entity;
  if (discoveryTask.status === "canceled") {
    return err({
      code: "INVALID_DISCOVERY_EXPANSION",
      message: `Discovery task "${input.discovery_task_id}" is canceled and cannot be expanded.`,
      entity_id: input.discovery_task_id,
      expansion_reason: "discovery_task_canceled",
    });
  }

  // 3. Validate non-empty items
  if (input.items.length === 0) {
    return err({
      code: "INVALID_DISCOVERY_EXPANSION",
      message: "Discovery expansion requires at least one item to spawn.",
      entity_id: input.discovery_task_id,
      expansion_reason: "empty_items",
    });
  }

  // 4. Validate temp_keys (non-empty after trim, unique within batch)
  const draftByTempKey = new Map<string, DiscoverySpawnDraft>();
  const draftEntries: Array<{ readonly draft: DiscoverySpawnDraft; readonly tempKey: string }> = [];
  for (const draft of input.items) {
    if (typeof draft.temp_key !== "string") {
      return err({
        code: "INVALID_DISCOVERY_EXPANSION",
        message: "Every spawned item must have a non-empty temp_key.",
        entity_id: input.discovery_task_id,
        expansion_reason: "invalid_temp_key",
      });
    }
    const trimmedKey = draft.temp_key.trim();
    if (trimmedKey.length === 0) {
      return err({
        code: "INVALID_DISCOVERY_EXPANSION",
        message: "Every spawned item must have a non-empty temp_key.",
        entity_id: input.discovery_task_id,
        expansion_reason: "invalid_temp_key",
      });
    }
    if (draftByTempKey.has(trimmedKey)) {
      return err({
        code: "INVALID_DISCOVERY_EXPANSION",
        message: `Duplicate temp_key "${trimmedKey}" in discovery expansion batch.`,
        entity_id: input.discovery_task_id,
        expansion_reason: "duplicate_temp_key",
      });
    }
    draftByTempKey.set(trimmedKey, draft);
    draftEntries.push({ draft, tempKey: trimmedKey });
  }

  // 5. Derive pre-expansion state to obtain discovery task's effective_priority
  const derivedBeforeResult = deriveGraphState(graph, validatedToday.value);
  if (!derivedBeforeResult.ok) {
    return derivedBeforeResult;
  }
  const defaultPriority: Priority =
    getOwnRecordValue(derivedBeforeResult.value.tasks, input.discovery_task_id)
      ?.effective_priority ?? discoveryTask.priority;

  // Pre-compute existing discovery_task_id FULFILLS and incoming DEPENDS_ON sets
  const discoveryFulfillsDeliverableIds = new Set<EntityId>();
  for (const edge of graph.edges.fulfills) {
    if (edge.task_id === input.discovery_task_id) {
      discoveryFulfillsDeliverableIds.add(edge.deliverable_id);
    }
  }
  const dependentsOfDiscoveryIds = new Set<EntityId>();
  for (const edge of graph.edges.depends_on) {
    if (edge.to_id === input.discovery_task_id) {
      dependentsOfDiscoveryIds.add(edge.from_id);
    }
  }

  // 6. Validate all draft fields and cross-references before consuming ctx.nextId()
  const normalizedDrafts: NormalizedDraft[] = [];

  for (const { draft, tempKey } of draftEntries) {
    if (typeof draft.title !== "string" || draft.title.trim().length === 0) {
      return err({
        code: "INVALID_FIELD",
        message: `Spawned item "${tempKey}" must have a non-empty title.`,
      });
    }
    const title = draft.title.trim();

    if (draft.description !== undefined && typeof draft.description !== "string") {
      return err({
        code: "INVALID_FIELD",
        message: `Field "description" on spawned item "${tempKey}" must be a string.`,
      });
    }
    const description = draft.description ?? "";

    let priority: Priority = defaultPriority;
    if (draft.priority !== undefined) {
      if (!isValidPriority(draft.priority)) {
        return err({
          code: "INVALID_FIELD",
          message: `Invalid priority "${String(draft.priority)}" on spawned item "${tempKey}".`,
        });
      }
      priority = draft.priority;
    }

    // Validate shared temp_key references (depends_on_temp_keys)
    const dependsOnTempKeys = deduplicateTrimmedKeys(draft.depends_on_temp_keys);
    for (const refKey of dependsOnTempKeys) {
      if (refKey === tempKey) {
        return err({
          code: "SELF_REFERENCE",
          message: `Spawned item "${tempKey}" cannot depend on itself via depends_on_temp_keys.`,
        });
      }
      if (!draftByTempKey.has(refKey)) {
        return err({
          code: "INVALID_DISCOVERY_EXPANSION",
          message: `Unknown temp_key "${refKey}" referenced in depends_on_temp_keys of "${tempKey}".`,
          entity_id: input.discovery_task_id,
          expansion_reason: "unknown_temp_key",
        });
      }
    }

    // Validate shared existing-entity edge references
    const spaceIds = deduplicateIds(draft.space_ids);
    for (const spaceId of spaceIds) {
      const target = getEntity(graph, spaceId);
      if (target === null) {
        return err({
          code: "ENTITY_NOT_FOUND",
          message: `Space "${spaceId}" not found.`,
          entity_id: spaceId,
        });
      }
      if (target.type !== "space") {
        return err({
          code: "INVALID_EDGE_ENDPOINT",
          message: `Entity "${spaceId}" is a "${target.type}", expected "space".`,
          entity_id: spaceId,
        });
      }
    }

    const bundleIds = deduplicateIds(draft.bundle_ids);
    for (const bundleId of bundleIds) {
      const target = getEntity(graph, bundleId);
      if (target === null) {
        return err({
          code: "ENTITY_NOT_FOUND",
          message: `Bundle "${bundleId}" not found.`,
          entity_id: bundleId,
        });
      }
      if (target.type !== "bundle") {
        return err({
          code: "INVALID_EDGE_ENDPOINT",
          message: `Entity "${bundleId}" is a "${target.type}", expected "bundle".`,
          entity_id: bundleId,
        });
      }
    }

    const dependsOnTargetIds = deduplicateIds(draft.depends_on_target_ids);
    for (const targetId of dependsOnTargetIds) {
      const target = getEntity(graph, targetId);
      if (target === null) {
        return err({
          code: "ENTITY_NOT_FOUND",
          message: `Dependency target "${targetId}" not found.`,
          entity_id: targetId,
        });
      }
      if (!isBlockableType(target.type)) {
        return err({
          code: "INVALID_EDGE_ENDPOINT",
          message: `Dependency target "${targetId}" is a "${target.type}", expected a blockable entity.`,
          entity_id: targetId,
        });
      }
    }

    if (draft.kind === "task") {
      let executionType: ExecutionType | null = null;
      if (draft.execution_type !== undefined && draft.execution_type !== null) {
        if (!isValidExecutionType(draft.execution_type)) {
          return err({
            code: "INVALID_FIELD",
            message: `Invalid execution_type "${String(draft.execution_type)}" on spawned task "${tempKey}".`,
          });
        }
        executionType = draft.execution_type;
      }

      let ballInCourt: TaskBallInCourt = "me";
      if (draft.ball_in_court !== undefined) {
        if (!isValidTaskBallInCourt(draft.ball_in_court)) {
          return err({
            code: "INVALID_FIELD",
            message: `Invalid ball_in_court "${String(draft.ball_in_court)}" on spawned task "${tempKey}".`,
          });
        }
        ballInCourt = draft.ball_in_court;
      }

      let followUpDate: IsoDate | null = null;
      if (draft.follow_up_date !== undefined && draft.follow_up_date !== null) {
        const validatedFollowUp = validateIsoDate(draft.follow_up_date);
        if (!validatedFollowUp.ok) {
          return validatedFollowUp;
        }
        followUpDate = validatedFollowUp.value;
      }

      let scheduledDate: IsoDate | null = null;
      if (draft.scheduled_date !== undefined && draft.scheduled_date !== null) {
        const validatedScheduledDate = validateIsoDate(draft.scheduled_date);
        if (!validatedScheduledDate.ok) {
          return validatedScheduledDate;
        }
        scheduledDate = validatedScheduledDate.value;
      }

      const contactIds = deduplicateIds(draft.contact_ids);
      for (const contactId of contactIds) {
        const target = getEntity(graph, contactId);
        if (target === null) {
          return err({
            code: "ENTITY_NOT_FOUND",
            message: `Contact "${contactId}" not found.`,
            entity_id: contactId,
          });
        }
        if (target.type !== "contact") {
          return err({
            code: "INVALID_EDGE_ENDPOINT",
            message: `Entity "${contactId}" is a "${target.type}", expected "contact".`,
            entity_id: contactId,
          });
        }
      }

      const fulfillsTargetIds = deduplicateIds(draft.fulfills_target_ids);
      for (const delivId of fulfillsTargetIds) {
        const target = getEntity(graph, delivId);
        if (target === null) {
          return err({
            code: "ENTITY_NOT_FOUND",
            message: `Deliverable "${delivId}" not found.`,
            entity_id: delivId,
          });
        }
        if (target.type !== "deliverable") {
          return err({
            code: "INVALID_EDGE_ENDPOINT",
            message: `Entity "${delivId}" is a "${target.type}", expected "deliverable".`,
            entity_id: delivId,
          });
        }
      }

      const fulfillsTempKeys = deduplicateTrimmedKeys(draft.fulfills_temp_keys);
      for (const refKey of fulfillsTempKeys) {
        const targetDraft = draftByTempKey.get(refKey);
        if (targetDraft === undefined) {
          return err({
            code: "INVALID_DISCOVERY_EXPANSION",
            message: `Unknown temp_key "${refKey}" referenced in fulfills_temp_keys of "${tempKey}".`,
            entity_id: input.discovery_task_id,
            expansion_reason: "unknown_temp_key",
          });
        }
        if (targetDraft.kind !== "deliverable") {
          return err({
            code: "INVALID_DISCOVERY_EXPANSION",
            message: `fulfills_temp_keys target "${refKey}" must be a deliverable draft.`,
            entity_id: input.discovery_task_id,
            expansion_reason: "invalid_fulfills_temp_key_target",
          });
        }
      }

      normalizedDrafts.push({
        kind: "task",
        draft,
        tempKey,
        title,
        description,
        executionType,
        priority,
        ballInCourt,
        followUpDate,
        scheduledDate,
        spaceIds,
        bundleIds,
        contactIds,
        fulfillsTargetIds,
        fulfillsTempKeys,
        dependsOnTempKeys,
        dependsOnTargetIds,
      });
    } else if (draft.kind === "deliverable") {
      const wireExistingDependentDeliverableIds = deduplicateIds(
        draft.wire_existing_dependent_deliverable_ids,
      );
      for (const existingDelivId of wireExistingDependentDeliverableIds) {
        const target = getEntity(graph, existingDelivId);
        if (target === null) {
          return err({
            code: "ENTITY_NOT_FOUND",
            message: `Deliverable "${existingDelivId}" not found.`,
            entity_id: existingDelivId,
          });
        }
        if (target.type !== "deliverable") {
          return err({
            code: "INVALID_EDGE_ENDPOINT",
            message: `Entity "${existingDelivId}" is a "${target.type}", expected "deliverable".`,
            entity_id: existingDelivId,
          });
        }
        if (discoveryFulfillsDeliverableIds.has(existingDelivId)) {
          return err({
            code: "INVALID_DISCOVERY_EXPANSION",
            message: `Cannot wire deliverable "${existingDelivId}" as dependent on spawned deliverable because discovery task "${input.discovery_task_id}" fulfills it.`,
            entity_id: existingDelivId,
            expansion_reason: "discovery_fulfills_deliverable",
          });
        }
        if (!dependentsOfDiscoveryIds.has(existingDelivId)) {
          return err({
            code: "INVALID_DISCOVERY_EXPANSION",
            message: `Deliverable "${existingDelivId}" does not depend on discovery task "${input.discovery_task_id}".`,
            entity_id: existingDelivId,
            expansion_reason: "deliverable_not_dependent_on_discovery",
          });
        }
      }

      normalizedDrafts.push({
        kind: "deliverable",
        draft,
        tempKey,
        title,
        description,
        priority,
        spaceIds,
        bundleIds,
        dependsOnTempKeys,
        dependsOnTargetIds,
        wireExistingDependentDeliverableIds,
      });
    } else {
      return err({
        code: "INVALID_FIELD",
        message: `Unsupported discovery spawn draft kind on "${tempKey}".`,
      });
    }
  }

  // 7. Resolve entity IDs atomically across the batch
  const reservedIds = new Set<EntityId>();
  const spawnedIds: EntityId[] = [];
  const resolvedItems: Array<{ readonly item: NormalizedDraft; readonly id: EntityId }> = [];
  const resolvedIdByTempKey = new Map<string, EntityId>();
  const spawnedIdsByTempKey: Record<string, EntityId> = {};

  for (const item of normalizedDrafts) {
    const idResult = resolveNewEntityId(graph, item.draft.id, ctx, reservedIds);
    if (!idResult.ok) {
      return idResult;
    }
    const entityId = idResult.value;
    reservedIds.add(entityId);
    spawnedIds.push(entityId);
    resolvedItems.push({ item, id: entityId });
    resolvedIdByTempKey.set(item.tempKey, entityId);
    setOwnRecordValue(spawnedIdsByTempKey, item.tempKey, entityId);
  }

  // 8. Build candidate graph with spawned entities and deduplicated edges
  const nextTasks = cloneRecord(graph.tasks);
  const nextDeliverables = cloneRecord(graph.deliverables);

  const nextDependsOn: DependsOnEdge[] = [...graph.edges.depends_on];
  const dependsOnKeys = new Set<string>(
    graph.edges.depends_on.map((e) => edgePairKey(e.from_id, e.to_id)),
  );
  const addDependsOnUnique = (fromId: EntityId, toId: EntityId): void => {
    const key = edgePairKey(fromId, toId);
    if (!dependsOnKeys.has(key)) {
      dependsOnKeys.add(key);
      nextDependsOn.push({ from_id: fromId, to_id: toId });
    }
  };

  const nextFulfills: FulfillsEdge[] = [...graph.edges.fulfills];
  const fulfillsKeys = new Set<string>(
    graph.edges.fulfills.map((e) => edgePairKey(e.task_id, e.deliverable_id)),
  );
  const addFulfillsUnique = (taskId: EntityId, deliverableId: EntityId): void => {
    const key = edgePairKey(taskId, deliverableId);
    if (!fulfillsKeys.has(key)) {
      fulfillsKeys.add(key);
      nextFulfills.push({ task_id: taskId, deliverable_id: deliverableId });
    }
  };

  const nextInSpace: InSpaceEdge[] = [...graph.edges.in_space];
  const inSpaceKeys = new Set<string>(
    graph.edges.in_space.map((e) => edgePairKey(e.entity_id, e.space_id)),
  );
  const addInSpaceUnique = (entityId: EntityId, spaceId: EntityId): void => {
    const key = edgePairKey(entityId, spaceId);
    if (!inSpaceKeys.has(key)) {
      inSpaceKeys.add(key);
      nextInSpace.push({ entity_id: entityId, space_id: spaceId });
    }
  };

  const nextInBundle: InBundleEdge[] = [...graph.edges.in_bundle];
  const inBundleKeys = new Set<string>(
    graph.edges.in_bundle.map((e) => edgePairKey(e.entity_id, e.bundle_id)),
  );
  const addInBundleUnique = (entityId: EntityId, bundleId: EntityId): void => {
    const key = edgePairKey(entityId, bundleId);
    if (!inBundleKeys.has(key)) {
      inBundleKeys.add(key);
      nextInBundle.push({ entity_id: entityId, bundle_id: bundleId });
    }
  };

  const nextHasContact: HasContactEdge[] = [...graph.edges.has_contact];
  const hasContactKeys = new Set<string>(
    graph.edges.has_contact.map((e) => edgePairKey(e.entity_id, e.contact_id)),
  );
  const addHasContactUnique = (entityId: EntityId, contactId: EntityId): void => {
    const key = edgePairKey(entityId, contactId);
    if (!hasContactKeys.has(key)) {
      hasContactKeys.add(key);
      nextHasContact.push({ entity_id: entityId, contact_id: contactId, role: null });
    }
  };
  for (const { item, id: newId } of resolvedItems) {
    if (item.kind === "task") {
      const task: Task = {
        id: newId,
        title: item.title,
        description: item.description,
        parent_id: null,
        execution_type: item.executionType,
        status: "todo",
        priority: item.priority,
        ball_in_court: item.ballInCourt,
        follow_up_date: item.followUpDate,
        scheduled_date: item.scheduledDate,
        recurrence: null,
        created_at: validatedNow.value,
        updated_at: validatedNow.value,
      };
      setOwnRecordValue(nextTasks, newId, task);
    } else {
      const deliverable: Deliverable = {
        id: newId,
        title: item.title,
        description: item.description,
        status: "planned",
        priority: item.priority,
        created_at: validatedNow.value,
        updated_at: validatedNow.value,
      };
      setOwnRecordValue(nextDeliverables, newId, deliverable);
    }

    // Every spawned item depends on discovery_task_id (never PARENT_OF)
    addDependsOnUnique(newId, input.discovery_task_id);

    for (const refKey of item.dependsOnTempKeys) {
      const targetId = resolvedIdByTempKey.get(refKey);
      if (targetId !== undefined) {
        addDependsOnUnique(newId, targetId);
      }
    }
    for (const targetId of item.dependsOnTargetIds) {
      addDependsOnUnique(newId, targetId);
    }
    for (const spaceId of item.spaceIds) {
      addInSpaceUnique(newId, spaceId);
    }
    for (const bundleId of item.bundleIds) {
      addInBundleUnique(newId, bundleId);
    }

    if (item.kind === "task") {
      for (const contactId of item.contactIds) {
        addHasContactUnique(newId, contactId);
      }
      for (const refKey of item.fulfillsTempKeys) {
        const delivId = resolvedIdByTempKey.get(refKey);
        if (delivId !== undefined) {
          addFulfillsUnique(newId, delivId);
        }
      }
      for (const delivId of item.fulfillsTargetIds) {
        addFulfillsUnique(newId, delivId);
      }
    } else {
      for (const existingDelivId of item.wireExistingDependentDeliverableIds) {
        addDependsOnUnique(existingDelivId, newId);
      }
    }
  }

  const candidateGraph: CasaOpsGraph = {
    ...graph,
    tasks: nextTasks,
    deliverables: nextDeliverables,
    edges: {
      ...graph.edges,
      depends_on: nextDependsOn,
      fulfills: nextFulfills,
      in_space: nextInSpace,
      in_bundle: nextInBundle,
      has_contact: nextHasContact,
    },
  };

  // 9. Validate G_prec acyclicity FIRST (before containment consistency)
  const gprec = buildPrecedenceGraph(candidateGraph);
  const cycle = detectPrecedenceCycle(candidateGraph, gprec);
  if (cycle !== null) {
    return err({
      code: "G_PREC_CYCLE",
      message: "Discovery expansion would create a precedence cycle.",
      entity_id: input.discovery_task_id,
      cycle,
    });
  }

  // 10. Validate containment consistency for fulfills_target_ids targeting done Deliverables
  for (const { item, id: newId } of resolvedItems) {
    if (item.kind !== "task") {
      continue;
    }
    for (const delivId of item.fulfillsTargetIds) {
      const targetDeliv = getOwnRecordValue(graph.deliverables, delivId);
      if (targetDeliv !== undefined && targetDeliv.status === "done") {
        return err({
          code: "CONTAINMENT_INCONSISTENCY",
          message: `Cannot link unresolved spawned task "${newId}" to already-done deliverable "${delivId}".`,
          entity_id: delivId,
        });
      }
    }
  }

  // 11. Append discovery_expanded timeline entry on discovery_task_id
  const existingTimelineIds = new Set<EntityId>(graph.timeline.map((entry) => entry.id));
  const timelineIdResult = resolveAuxiliaryId(existingTimelineIds, undefined, ctx, "timeline");
  if (!timelineIdResult.ok) {
    return timelineIdResult;
  }

  const expandedTimelineEntry: TimelineEntry = {
    id: timelineIdResult.value,
    entity_id: input.discovery_task_id,
    created_at: validatedNow.value,
    kind: "system",
    event: {
      type: "discovery_expanded",
      spawned_ids: spawnedIds,
    },
  };

  const expandedGraph: CasaOpsGraph = {
    ...candidateGraph,
    timeline: [...graph.timeline, expandedTimelineEntry],
  };

  // 12. Optional discovery task close-out
  if (input.mark_discovery_done === true) {
    if (discoveryTask.status === "done") {
      return ok({
        graph: expandedGraph,
        spawned_ids_by_temp_key: spawnedIdsByTempKey,
        spawned_ids: spawnedIds,
        discovery_marked_done: false,
        transition_signals: null,
      });
    }

    const transitionResult = transitionStatus(
      expandedGraph,
      input.discovery_task_id,
      "done",
      ctx,
      validatedToday.value,
    );
    if (!transitionResult.ok) {
      return transitionResult;
    }

    const { graph: finalGraph, ...transitionSignals } = transitionResult.value;
    return ok({
      graph: finalGraph,
      spawned_ids_by_temp_key: spawnedIdsByTempKey,
      spawned_ids: spawnedIds,
      discovery_marked_done: true,
      transition_signals: transitionSignals,
    });
  }

  return ok({
    graph: expandedGraph,
    spawned_ids_by_temp_key: spawnedIdsByTempKey,
    spawned_ids: spawnedIds,
    discovery_marked_done: false,
    transition_signals: null,
  });
}

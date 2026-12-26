import {
  addDependency,
  addFulfills,
  addHasContact,
  addInBundle,
  addInSpace,
  type CandidateEdgeCheck,
  type CasaOpsGraph,
  checkCandidateEdge,
  createContact,
  createDeliverable,
  createTask,
  type Deliverable,
  type DerivedGraphState,
  type DiscoverySpawnDraft,
  type DomainError,
  type EntityId,
  type ExecutionType,
  type ExpandDiscoveryOutput,
  err,
  expandDiscoveryTask,
  getEntity,
  getEntityTitle,
  getOwnRecordValue,
  hasEntityId,
  type IsoDate,
  type IsoTimestamp,
  isBlockableType,
  type MutationContext,
  ok,
  type Priority,
  type Result,
  type TaskBallInCourt,
  validateIsoDate,
} from "../../domain";
import type { PendingContactDraft } from "../capture/types";

export interface DiscoveryDraftRow {
  readonly tempKey: string;
  readonly kind: "task" | "deliverable";
  readonly title: string;
  readonly description: string;
  readonly priority: Priority;
  readonly executionType: ExecutionType | null;
  readonly ballInCourt: TaskBallInCourt;
  readonly followUpDate: IsoDate | null;
  readonly spaceIds: readonly EntityId[];
  readonly bundleIds: readonly EntityId[];
  readonly contactIds: readonly EntityId[];
  readonly pendingContactTempIds: readonly string[];
  readonly fulfillsTargetIds: readonly EntityId[];
  readonly fulfillsTempKeys: readonly string[];
  readonly prerequisiteForDeliverableIds: readonly EntityId[];
  readonly dependsOnTempKeys: readonly string[];
  readonly dependsOnTargetIds: readonly EntityId[];
  readonly wireExistingDependentDeliverableIds: readonly EntityId[];
}

export interface DiscoveryCloseOutEligibility {
  readonly mode: "eligible" | "already_done" | "disabled";
  readonly disabledReason: string | null;
}

export interface DiscoveryPreviewContext {
  readonly previewGraph: CasaOpsGraph;
  readonly previewIdByTempKey: Readonly<Record<string, EntityId>>;
  readonly labelOverrides: Readonly<Record<EntityId, string>>;
}

export interface DiscoveryReconciliationResult {
  readonly rows: readonly DiscoveryDraftRow[];
  readonly affectedNotices: readonly string[];
  readonly affectedRowTempKeys: readonly string[];
}

export interface DiscoveryFulfillsTarget {
  readonly deliverableId: EntityId;
  readonly deliverableTitle: string;
  readonly conversionCheck: CandidateEdgeCheck;
}

export interface EligibleHoldDeliverable {
  readonly id: EntityId;
  readonly title: string;
  readonly status: Deliverable["status"];
}

function deduplicateStrings<T extends string>(items: readonly T[]): readonly T[] {
  if (items.length <= 1) {
    return items;
  }
  const seen = new Set<T>();
  const result: T[] = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const setA = new Set(a);
  if (setA.size !== b.length) {
    return false;
  }
  for (const id of b) {
    if (!setA.has(id)) {
      return false;
    }
  }
  return true;
}

export function isDiscoveryEligibleForExpansion(graph: CasaOpsGraph, taskId: EntityId): boolean {
  const task = getOwnRecordValue(graph.tasks, taskId);
  if (task === undefined) {
    return false;
  }
  return task.execution_type === "discovery" && task.status !== "canceled";
}

export function getDiscoveryFulfillsTargets(
  graph: CasaOpsGraph,
  discoveryId: EntityId,
): readonly DiscoveryFulfillsTarget[] {
  const seen = new Set<EntityId>();
  const targets: DiscoveryFulfillsTarget[] = [];

  for (const edge of graph.edges.fulfills) {
    if (edge.task_id !== discoveryId || seen.has(edge.deliverable_id)) {
      continue;
    }
    const deliverable = getOwnRecordValue(graph.deliverables, edge.deliverable_id);
    if (deliverable === undefined) {
      continue;
    }
    seen.add(edge.deliverable_id);

    const simulatedGraph: CasaOpsGraph = {
      ...graph,
      edges: {
        ...graph.edges,
        fulfills: graph.edges.fulfills.filter(
          (candidate) =>
            !(
              candidate.task_id === discoveryId && candidate.deliverable_id === edge.deliverable_id
            ),
        ),
      },
    };

    const conversionCheck = checkCandidateEdge(simulatedGraph, {
      type: "depends_on",
      from_id: edge.deliverable_id,
      to_id: discoveryId,
    });

    targets.push({
      deliverableId: edge.deliverable_id,
      deliverableTitle: deliverable.title,
      conversionCheck,
    });
  }

  return targets;
}

export function getEligibleHoldDeliverables(
  graph: CasaOpsGraph,
  discoveryId: EntityId,
): readonly EligibleHoldDeliverable[] {
  const fulfillsDeliverableIds = new Set<EntityId>();
  for (const edge of graph.edges.fulfills) {
    if (edge.task_id === discoveryId) {
      fulfillsDeliverableIds.add(edge.deliverable_id);
    }
  }

  const seen = new Set<EntityId>();
  const active: EligibleHoldDeliverable[] = [];
  const completed: EligibleHoldDeliverable[] = [];

  for (const edge of graph.edges.depends_on) {
    if (edge.to_id !== discoveryId || seen.has(edge.from_id)) {
      continue;
    }
    if (fulfillsDeliverableIds.has(edge.from_id)) {
      continue;
    }
    const deliverable = getOwnRecordValue(graph.deliverables, edge.from_id);
    if (deliverable === undefined || deliverable.status === "canceled") {
      continue;
    }
    seen.add(edge.from_id);
    const entry: EligibleHoldDeliverable = {
      id: deliverable.id,
      title: deliverable.title,
      status: deliverable.status,
    };
    if (deliverable.status === "done") {
      completed.push(entry);
    } else {
      active.push(entry);
    }
  }

  return [...active, ...completed];
}

export function createInitialDiscoveryRow(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  discoveryId: EntityId,
  tempKey: string,
  kind: "task" | "deliverable" = "task",
): DiscoveryDraftRow {
  const discoveryTask = getOwnRecordValue(graph.tasks, discoveryId);
  const derivedTask = getOwnRecordValue(derived.tasks, discoveryId);
  const priority: Priority = derivedTask?.effective_priority ?? discoveryTask?.priority ?? "P2";

  const spaceIds: EntityId[] = [];
  for (const edge of graph.edges.in_space) {
    if (
      edge.entity_id === discoveryId &&
      getOwnRecordValue(graph.spaces, edge.space_id) !== undefined
    ) {
      spaceIds.push(edge.space_id);
    }
  }

  const bundleIds: EntityId[] = [];
  for (const edge of graph.edges.in_bundle) {
    if (
      edge.entity_id === discoveryId &&
      getOwnRecordValue(graph.bundles, edge.bundle_id) !== undefined
    ) {
      bundleIds.push(edge.bundle_id);
    }
  }

  return {
    tempKey,
    kind,
    title: "",
    description: "",
    priority,
    executionType: null,
    ballInCourt: "me",
    followUpDate: null,
    spaceIds: deduplicateStrings(spaceIds),
    bundleIds: deduplicateStrings(bundleIds),
    contactIds: [],
    pendingContactTempIds: [],
    fulfillsTargetIds: [],
    fulfillsTempKeys: [],
    prerequisiteForDeliverableIds: [],
    dependsOnTempKeys: [],
    dependsOnTargetIds: [],
    wireExistingDependentDeliverableIds: [],
  };
}

function allocateCollisionFreePreviewId(
  graph: CasaOpsGraph,
  reserved: Set<EntityId>,
  baseId: EntityId,
): EntityId {
  let candidate = baseId;
  let suffix = 1;
  while (hasEntityId(graph, candidate) || reserved.has(candidate)) {
    candidate = `${baseId}_${suffix}`;
    suffix += 1;
  }
  reserved.add(candidate);
  return candidate;
}

function buildFallbackPreviewGraph(
  graph: CasaOpsGraph,
  discoveryId: EntityId,
  rows: readonly DiscoveryDraftRow[],
  previewIdByTempKey: Readonly<Record<string, EntityId>>,
  labelOverrides: Readonly<Record<EntityId, string>>,
  now: IsoTimestamp,
): CasaOpsGraph {
  let nextGraph = graph;
  const ctx: MutationContext = {
    now,
    nextId: () => "__preview_unused",
  };

  for (const row of rows) {
    const previewId = previewIdByTempKey[row.tempKey];
    if (previewId === undefined) {
      continue;
    }
    const label = labelOverrides[previewId] ?? "Step (Untitled)";
    if (row.kind === "task") {
      const created = createTask(
        nextGraph,
        {
          id: previewId,
          title: label,
          priority: row.priority,
          execution_type: row.executionType,
          ball_in_court: row.ballInCourt,
        },
        ctx,
      );
      if (created.ok) {
        nextGraph = created.value.graph;
      }
    } else {
      const created = createDeliverable(
        nextGraph,
        {
          id: previewId,
          title: label,
          priority: row.priority,
        },
        ctx,
      );
      if (created.ok) {
        nextGraph = created.value.graph;
      }
    }
  }

  for (const row of rows) {
    const previewId = previewIdByTempKey[row.tempKey];
    if (previewId === undefined) {
      continue;
    }
    if (hasEntityId(nextGraph, discoveryId)) {
      const dep = addDependency(nextGraph, previewId, discoveryId);
      if (dep.ok) {
        nextGraph = dep.value.graph;
      }
    }
    for (const refKey of row.dependsOnTempKeys) {
      const targetId = previewIdByTempKey[refKey];
      if (targetId !== undefined) {
        const dep = addDependency(nextGraph, previewId, targetId);
        if (dep.ok) {
          nextGraph = dep.value.graph;
        }
      }
    }
    for (const targetId of row.dependsOnTargetIds) {
      const dep = addDependency(nextGraph, previewId, targetId);
      if (dep.ok) {
        nextGraph = dep.value.graph;
      }
    }
    if (row.kind === "task") {
      for (const refKey of row.fulfillsTempKeys) {
        const delivId = previewIdByTempKey[refKey];
        if (delivId !== undefined) {
          const ful = addFulfills(nextGraph, previewId, delivId);
          if (ful.ok) {
            nextGraph = ful.value.graph;
          }
        }
      }
      for (const delivId of row.fulfillsTargetIds) {
        const ful = addFulfills(nextGraph, previewId, delivId);
        if (ful.ok) {
          nextGraph = ful.value.graph;
        }
      }
      for (const delivId of row.prerequisiteForDeliverableIds) {
        const dep = addDependency(nextGraph, delivId, previewId);
        if (dep.ok) {
          nextGraph = dep.value.graph;
        }
      }
    } else {
      for (const delivId of row.wireExistingDependentDeliverableIds) {
        const dep = addDependency(nextGraph, delivId, previewId);
        if (dep.ok) {
          nextGraph = dep.value.graph;
        }
      }
    }
  }

  return nextGraph;
}

export function buildDiscoveryPreviewGraph(
  graph: CasaOpsGraph,
  discoveryId: EntityId,
  rows: readonly DiscoveryDraftRow[],
  now: IsoTimestamp,
  today: IsoDate,
): DiscoveryPreviewContext {
  const reserved = new Set<EntityId>();
  const previewIdByTempKey: Record<string, EntityId> = {};
  const labelOverrides: Record<EntityId, string> = {};

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row === undefined) {
      continue;
    }
    const previewId = allocateCollisionFreePreviewId(graph, reserved, `__preview_row_${i + 1}`);
    previewIdByTempKey[row.tempKey] = previewId;
    const trimmed = row.title.trim();
    labelOverrides[previewId] = trimmed.length > 0 ? trimmed : `Step #${i + 1} (Untitled)`;
  }

  if (rows.length === 0) {
    return {
      previewGraph: graph,
      previewIdByTempKey,
      labelOverrides,
    };
  }

  if (!isDiscoveryEligibleForExpansion(graph, discoveryId)) {
    const fallback = buildFallbackPreviewGraph(
      graph,
      discoveryId,
      rows,
      previewIdByTempKey,
      labelOverrides,
      now,
    );
    return {
      previewGraph: fallback,
      previewIdByTempKey,
      labelOverrides,
    };
  }

  const rowTempKeySet = new Set(rows.map((r) => r.tempKey));
  const deliverableTempKeySet = new Set(
    rows.filter((r) => r.kind === "deliverable").map((r) => r.tempKey),
  );
  const eligibleActiveHoldIds = new Set(
    getEligibleHoldDeliverables(graph, discoveryId)
      .filter((d) => d.status !== "done")
      .map((d) => d.id),
  );

  // Structural-only drafts: omit description, follow_up_date, contact_ids, space_ids, bundle_ids
  const items: DiscoverySpawnDraft[] = rows.map((row) => {
    const previewId = previewIdByTempKey[row.tempKey] ?? row.tempKey;
    const label = labelOverrides[previewId] ?? "Step (Untitled)";
    const validDependsOnTempKeys = row.dependsOnTempKeys.filter(
      (k) => k !== row.tempKey && rowTempKeySet.has(k),
    );
    const validDependsOnTargetIds = row.dependsOnTargetIds.filter((id) => {
      const lookup = getEntity(graph, id);
      return lookup !== null && isBlockableType(lookup.type);
    });

    if (row.kind === "task") {
      const validFulfillsTargetIds = row.fulfillsTargetIds.filter((id) => {
        const deliv = getOwnRecordValue(graph.deliverables, id);
        return deliv !== undefined && deliv.status !== "done" && deliv.status !== "canceled";
      });
      const validFulfillsTempKeys = row.fulfillsTempKeys.filter((k) =>
        deliverableTempKeySet.has(k),
      );
      return {
        kind: "task",
        temp_key: row.tempKey,
        id: previewId,
        title: label,
        priority: row.priority,
        execution_type: row.executionType,
        ball_in_court: row.ballInCourt,
        fulfills_target_ids: validFulfillsTargetIds,
        fulfills_temp_keys: validFulfillsTempKeys,
        depends_on_temp_keys: validDependsOnTempKeys,
        depends_on_target_ids: validDependsOnTargetIds,
      };
    }

    const validHoldIds = row.wireExistingDependentDeliverableIds.filter((id) =>
      eligibleActiveHoldIds.has(id),
    );
    return {
      kind: "deliverable",
      temp_key: row.tempKey,
      id: previewId,
      title: label,
      priority: row.priority,
      depends_on_temp_keys: validDependsOnTempKeys,
      depends_on_target_ids: validDependsOnTargetIds,
      wire_existing_dependent_deliverable_ids: validHoldIds,
    };
  });

  const existingTimelineIds = new Set<EntityId>(graph.timeline.map((entry) => entry.id));
  let tlSeq = 0;
  const previewCtx: MutationContext = {
    now,
    nextId: () => {
      let candidate = "";
      do {
        tlSeq += 1;
        candidate = `__preview_tl_${tlSeq}`;
      } while (existingTimelineIds.has(candidate) || hasEntityId(graph, candidate));
      existingTimelineIds.add(candidate);
      return candidate;
    },
  };

  const expandedResult = expandDiscoveryTask(
    graph,
    {
      discovery_task_id: discoveryId,
      items,
      mark_discovery_done: false,
    },
    previewCtx,
    today,
  );

  if (!expandedResult.ok) {
    const fallback = buildFallbackPreviewGraph(
      graph,
      discoveryId,
      rows,
      previewIdByTempKey,
      labelOverrides,
      now,
    );
    return {
      previewGraph: fallback,
      previewIdByTempKey,
      labelOverrides,
    };
  }

  let previewGraph = expandedResult.value.graph;
  for (const row of rows) {
    if (row.kind !== "task" || row.prerequisiteForDeliverableIds.length === 0) {
      continue;
    }
    const previewTaskId = previewIdByTempKey[row.tempKey];
    if (previewTaskId === undefined) {
      continue;
    }
    for (const deliverableId of deduplicateStrings(row.prerequisiteForDeliverableIds)) {
      const added = addDependency(previewGraph, deliverableId, previewTaskId);
      if (added.ok) {
        previewGraph = added.value.graph;
      }
    }
  }

  return {
    previewGraph,
    previewIdByTempKey,
    labelOverrides,
  };
}

export function getDiscoveryCloseOutEligibility(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  discoveryId: EntityId,
): DiscoveryCloseOutEligibility {
  const task = getOwnRecordValue(graph.tasks, discoveryId);
  if (task === undefined) {
    return {
      mode: "disabled",
      disabledReason: "This discovery task is no longer available.",
    };
  }
  if (task.status === "done") {
    return {
      mode: "already_done",
      disabledReason: null,
    };
  }
  if (task.status === "canceled") {
    return {
      mode: "disabled",
      disabledReason: "This discovery task was canceled.",
    };
  }

  const derivedTask = getOwnRecordValue(derived.tasks, discoveryId);
  const unresolvedChildCount = derivedTask?.unresolved_child_count ?? 0;
  const isBlocked = derivedTask?.is_blocked ?? false;

  if (unresolvedChildCount === 0 && !isBlocked) {
    return {
      mode: "eligible",
      disabledReason: null,
    };
  }

  const blockerLabels: string[] = [];
  const seenLabels = new Set<string>();
  const addLabel = (label: string): void => {
    if (!seenLabels.has(label)) {
      seenLabels.add(label);
      blockerLabels.push(label);
    }
  };

  for (const reason of derivedTask?.blocking_reasons ?? []) {
    switch (reason.kind) {
      case "depends_on": {
        const title = getEntityTitle(graph, reason.source_id);
        addLabel(title !== null && title.trim() !== "" ? title : "an open prerequisite");
        break;
      }
      case "unlock_date": {
        const title = getEntityTitle(graph, reason.gate_id);
        addLabel(
          title !== null && title.trim() !== "" ? title : `unlock date ${reason.unlock_date}`,
        );
        break;
      }
      case "inherited_from_parent_task": {
        const title = getEntityTitle(graph, reason.ancestor_id);
        addLabel(title !== null && title.trim() !== "" ? title : "a parent task blocker");
        break;
      }
      case "inherited_from_deliverable": {
        const title = getEntityTitle(graph, reason.deliverable_id);
        addLabel(title !== null && title.trim() !== "" ? title : "a deliverable blocker");
        break;
      }
    }
  }

  if (isBlocked && blockerLabels.length === 0) {
    addLabel("an open blocker");
  }

  const subtaskPhrase =
    unresolvedChildCount > 0
      ? `${unresolvedChildCount} ${unresolvedChildCount === 1 ? "subtask is" : "subtasks are"} still open`
      : null;

  if (subtaskPhrase !== null && !isBlocked) {
    return {
      mode: "disabled",
      disabledReason: `Can't mark Done yet — ${subtaskPhrase}. You can still save follow-up items now.`,
    };
  }

  const firstBlocker = blockerLabels[0] ?? "an open blocker";
  const extraCount = blockerLabels.length - 1;

  if (subtaskPhrase === null) {
    const blockerPhrase =
      extraCount > 0
        ? `blocked by ${firstBlocker} and ${extraCount} more`
        : `blocked by ${firstBlocker}`;
    return {
      mode: "disabled",
      disabledReason: `Can't mark Done yet — ${blockerPhrase}. You can still save follow-up items now.`,
    };
  }

  const combinedBlockerPhrase =
    extraCount > 0
      ? `blocked by ${firstBlocker} (+${extraCount} more)`
      : `blocked by ${firstBlocker}`;

  return {
    mode: "disabled",
    disabledReason: `Can't mark Done yet — ${subtaskPhrase} and ${combinedBlockerPhrase}. You can still save follow-up items now.`,
  };
}

export function reconcileDiscoveryDraftRows(
  rows: readonly DiscoveryDraftRow[],
  graph: CasaOpsGraph,
  discoveryId: EntityId,
): DiscoveryReconciliationResult {
  const eligibleActiveHoldIds = new Set(
    getEligibleHoldDeliverables(graph, discoveryId)
      .filter((entry) => entry.status !== "done")
      .map((entry) => entry.id),
  );

  const affectedNotices: string[] = [];
  const affectedRowTempKeys: string[] = [];
  const nextRows: DiscoveryDraftRow[] = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row === undefined) {
      continue;
    }
    const trimmedTitle = row.title.trim();
    const stepLabel =
      trimmedTitle.length > 0 ? `Step #${i + 1} (${trimmedTitle})` : `Step #${i + 1}`;
    let rowChanged = false;

    const nextHoldIds = row.wireExistingDependentDeliverableIds.filter((id) => {
      if (eligibleActiveHoldIds.has(id)) {
        return true;
      }
      rowChanged = true;
      const title = getEntityTitle(graph, id);
      affectedNotices.push(
        title !== null
          ? `${title} is no longer eligible for Hold on ${stepLabel}`
          : `A deliverable is no longer eligible for Hold on ${stepLabel}`,
      );
      return false;
    });

    const nextSpaceIds = row.spaceIds.filter((id) => {
      if (getOwnRecordValue(graph.spaces, id) !== undefined) {
        return true;
      }
      rowChanged = true;
      affectedNotices.push(`A deleted Space was detached from ${stepLabel}`);
      return false;
    });

    const nextBundleIds = row.bundleIds.filter((id) => {
      if (getOwnRecordValue(graph.bundles, id) !== undefined) {
        return true;
      }
      rowChanged = true;
      affectedNotices.push(`A deleted Bundle was detached from ${stepLabel}`);
      return false;
    });

    const nextContactIds = row.contactIds.filter((id) => {
      if (getOwnRecordValue(graph.contacts, id) !== undefined) {
        return true;
      }
      rowChanged = true;
      affectedNotices.push(`A deleted Contact was detached from ${stepLabel}`);
      return false;
    });

    const nextFulfillsTargetIds = row.fulfillsTargetIds.filter((id) => {
      const deliv = getOwnRecordValue(graph.deliverables, id);
      if (deliv !== undefined && deliv.status !== "canceled") {
        return true;
      }
      rowChanged = true;
      if (deliv !== undefined && deliv.status === "canceled") {
        affectedNotices.push(
          `Deliverable "${deliv.title}" was canceled and detached from ${stepLabel}`,
        );
      } else {
        affectedNotices.push(`A deleted Deliverable was detached from ${stepLabel}`);
      }
      return false;
    });

    const nextPrereqDelivIds = row.prerequisiteForDeliverableIds.filter((id) => {
      if (getOwnRecordValue(graph.deliverables, id) !== undefined) {
        return true;
      }
      rowChanged = true;
      affectedNotices.push(
        `A deleted Deliverable prerequisite target was detached from ${stepLabel}`,
      );
      return false;
    });

    const nextDependsOnTargetIds = row.dependsOnTargetIds.filter((id) => {
      const lookup = getEntity(graph, id);
      if (lookup !== null && isBlockableType(lookup.type)) {
        return true;
      }
      rowChanged = true;
      affectedNotices.push(`A deleted blocker was detached from ${stepLabel}`);
      return false;
    });

    if (rowChanged) {
      affectedRowTempKeys.push(row.tempKey);
      nextRows.push({
        ...row,
        wireExistingDependentDeliverableIds: nextHoldIds,
        spaceIds: nextSpaceIds,
        bundleIds: nextBundleIds,
        contactIds: nextContactIds,
        fulfillsTargetIds: nextFulfillsTargetIds,
        prerequisiteForDeliverableIds: nextPrereqDelivIds,
        dependsOnTargetIds: nextDependsOnTargetIds,
      });
    } else {
      nextRows.push(row);
    }
  }

  return {
    rows: nextRows,
    affectedNotices,
    affectedRowTempKeys,
  };
}

function createReferencedPendingContacts(
  graph: CasaOpsGraph,
  rows: readonly DiscoveryDraftRow[],
  pendingContacts: readonly PendingContactDraft[],
  ctx: MutationContext,
): Result<
  {
    readonly graph: CasaOpsGraph;
    readonly contactIdByTempId: ReadonlyMap<string, EntityId>;
  },
  DomainError
> {
  const referencedTempIds = new Set<string>();
  for (const row of rows) {
    if (row.kind !== "task") {
      continue;
    }
    for (const tempId of row.pendingContactTempIds) {
      referencedTempIds.add(tempId);
    }
  }

  let currentGraph = graph;
  const contactIdByTempId = new Map<string, EntityId>();

  for (const draft of pendingContacts) {
    if (!referencedTempIds.has(draft.tempId)) {
      continue;
    }
    const created = createContact(
      currentGraph,
      {
        name: draft.name,
        role_or_trade: draft.role_or_trade,
        phone: draft.phone,
        email: draft.email,
        notes: draft.notes,
      },
      ctx,
    );
    if (!created.ok) {
      return created;
    }
    currentGraph = created.value.graph;
    contactIdByTempId.set(draft.tempId, created.value.entity.id);
  }

  return ok({ graph: currentGraph, contactIdByTempId });
}

export function applyDiscoveryExpansionBatch(
  graph: CasaOpsGraph,
  discoveryId: EntityId,
  rows: readonly DiscoveryDraftRow[],
  pendingContacts: readonly PendingContactDraft[],
  markDiscoveryDone: boolean,
  ctx: MutationContext,
  today: IsoDate,
): Result<ExpandDiscoveryOutput, DomainError> {
  const contactStageResult = createReferencedPendingContacts(graph, rows, pendingContacts, ctx);
  if (!contactStageResult.ok) {
    return contactStageResult;
  }

  let currentGraph = contactStageResult.value.graph;
  const { contactIdByTempId } = contactStageResult.value;

  const items: DiscoverySpawnDraft[] = rows.map((row) => {
    if (row.kind === "task") {
      const resolvedPendingContacts: EntityId[] = [];
      for (const tempId of row.pendingContactTempIds) {
        const createdId = contactIdByTempId.get(tempId);
        if (createdId !== undefined) {
          resolvedPendingContacts.push(createdId);
        }
      }
      const contactIds = deduplicateStrings([...row.contactIds, ...resolvedPendingContacts]);
      return {
        kind: "task",
        temp_key: row.tempKey,
        title: row.title,
        description: row.description,
        execution_type: row.executionType,
        priority: row.priority,
        ball_in_court: row.ballInCourt,
        follow_up_date: row.followUpDate,
        space_ids: row.spaceIds,
        bundle_ids: row.bundleIds,
        contact_ids: contactIds,
        fulfills_target_ids: row.fulfillsTargetIds,
        fulfills_temp_keys: row.fulfillsTempKeys,
        depends_on_temp_keys: row.dependsOnTempKeys,
        depends_on_target_ids: row.dependsOnTargetIds,
      };
    }

    return {
      kind: "deliverable",
      temp_key: row.tempKey,
      title: row.title,
      description: row.description,
      priority: row.priority,
      space_ids: row.spaceIds,
      bundle_ids: row.bundleIds,
      depends_on_temp_keys: row.dependsOnTempKeys,
      depends_on_target_ids: row.dependsOnTargetIds,
      wire_existing_dependent_deliverable_ids: row.wireExistingDependentDeliverableIds,
    };
  });

  const expanded = expandDiscoveryTask(
    currentGraph,
    {
      discovery_task_id: discoveryId,
      items,
      mark_discovery_done: markDiscoveryDone,
    },
    ctx,
    today,
  );
  if (!expanded.ok) {
    return expanded;
  }

  currentGraph = expanded.value.graph;
  const newlyBlockedDeliverables = new Set<EntityId>();

  for (const row of rows) {
    if (row.kind !== "task" || row.prerequisiteForDeliverableIds.length === 0) {
      continue;
    }
    const spawnedTaskId = expanded.value.spawned_ids_by_temp_key[row.tempKey];
    if (spawnedTaskId === undefined) {
      continue;
    }
    for (const deliverableId of deduplicateStrings(row.prerequisiteForDeliverableIds)) {
      const added = addDependency(currentGraph, deliverableId, spawnedTaskId);
      if (!added.ok) {
        if (added.error.code === "DUPLICATE_EDGE") {
          continue;
        }
        return added;
      }
      currentGraph = added.value.graph;
      newlyBlockedDeliverables.add(deliverableId);
    }
  }

  const nextTransitionSignals =
    expanded.value.transition_signals === null
      ? null
      : {
          ...expanded.value.transition_signals,
          promoted_ready_ids: expanded.value.transition_signals.promoted_ready_ids.filter(
            (id) => !newlyBlockedDeliverables.has(id),
          ),
        };

  return ok({
    ...expanded.value,
    graph: currentGraph,
    transition_signals: nextTransitionSignals,
  });
}

export function applyStandaloneDiscoveryRescue(
  graph: CasaOpsGraph,
  rows: readonly DiscoveryDraftRow[],
  pendingContacts: readonly PendingContactDraft[],
  ctx: MutationContext,
  today: IsoDate,
): Result<{ readonly graph: CasaOpsGraph; readonly createdIds: readonly EntityId[] }, DomainError> {
  const validatedToday = validateIsoDate(today);
  if (!validatedToday.ok) {
    return validatedToday;
  }

  const validRows = rows.filter((row) => row.title.trim().length > 0);
  if (validRows.length === 0) {
    return err({
      code: "INVALID_FIELD",
      message: "At least one step with a title is required to save.",
    });
  }

  const contactStageResult = createReferencedPendingContacts(
    graph,
    validRows,
    pendingContacts,
    ctx,
  );
  if (!contactStageResult.ok) {
    return contactStageResult;
  }

  let currentGraph = contactStageResult.value.graph;
  const { contactIdByTempId } = contactStageResult.value;
  const idByTempKey = new Map<string, EntityId>();
  const createdIds: EntityId[] = [];

  for (const row of validRows) {
    if (row.kind === "deliverable") {
      const created = createDeliverable(
        currentGraph,
        {
          title: row.title,
          description: row.description,
          priority: row.priority,
        },
        ctx,
      );
      if (!created.ok) {
        return created;
      }
      currentGraph = created.value.graph;
      idByTempKey.set(row.tempKey, created.value.entity.id);
      createdIds.push(created.value.entity.id);
    } else {
      const created = createTask(
        currentGraph,
        {
          title: row.title,
          description: row.description,
          execution_type: row.executionType,
          priority: row.priority,
          ball_in_court: row.ballInCourt,
          follow_up_date: row.followUpDate,
        },
        ctx,
      );
      if (!created.ok) {
        return created;
      }
      currentGraph = created.value.graph;
      idByTempKey.set(row.tempKey, created.value.entity.id);
      createdIds.push(created.value.entity.id);
    }
  }

  for (const row of validRows) {
    const newId = idByTempKey.get(row.tempKey);
    if (newId === undefined) {
      continue;
    }

    for (const spaceId of deduplicateStrings(row.spaceIds)) {
      if (getOwnRecordValue(currentGraph.spaces, spaceId) === undefined) {
        continue;
      }
      const res = addInSpace(currentGraph, newId, spaceId);
      if (!res.ok) {
        if (res.error.code === "DUPLICATE_EDGE") continue;
        return res;
      }
      currentGraph = res.value.graph;
    }

    for (const bundleId of deduplicateStrings(row.bundleIds)) {
      if (getOwnRecordValue(currentGraph.bundles, bundleId) === undefined) {
        continue;
      }
      const res = addInBundle(currentGraph, newId, bundleId);
      if (!res.ok) {
        if (res.error.code === "DUPLICATE_EDGE") continue;
        return res;
      }
      currentGraph = res.value.graph;
    }

    if (row.kind === "task") {
      const resolvedContacts: EntityId[] = [];
      for (const tempId of row.pendingContactTempIds) {
        const createdContactId = contactIdByTempId.get(tempId);
        if (createdContactId !== undefined) {
          resolvedContacts.push(createdContactId);
        }
      }
      for (const contactId of deduplicateStrings([...row.contactIds, ...resolvedContacts])) {
        if (getOwnRecordValue(currentGraph.contacts, contactId) === undefined) {
          continue;
        }
        const res = addHasContact(currentGraph, newId, contactId, null);
        if (!res.ok) {
          if (res.error.code === "DUPLICATE_EDGE") continue;
          return res;
        }
        currentGraph = res.value.graph;
      }

      for (const delivId of deduplicateStrings(row.fulfillsTargetIds)) {
        const deliv = getOwnRecordValue(currentGraph.deliverables, delivId);
        if (deliv === undefined || deliv.status === "canceled") {
          continue;
        }
        const res = addFulfills(currentGraph, newId, delivId);
        if (!res.ok) {
          if (res.error.code === "DUPLICATE_EDGE") continue;
          return res;
        }
        currentGraph = res.value.graph;
      }

      for (const tempKey of deduplicateStrings(row.fulfillsTempKeys)) {
        const targetId = idByTempKey.get(tempKey);
        if (targetId === undefined) {
          continue;
        }
        const res = addFulfills(currentGraph, newId, targetId);
        if (!res.ok) {
          if (res.error.code === "DUPLICATE_EDGE") continue;
          return res;
        }
        currentGraph = res.value.graph;
      }
    }

    for (const tempKey of deduplicateStrings(row.dependsOnTempKeys)) {
      const targetId = idByTempKey.get(tempKey);
      if (targetId === undefined || targetId === newId) {
        continue;
      }
      const res = addDependency(currentGraph, newId, targetId);
      if (!res.ok) {
        if (res.error.code === "DUPLICATE_EDGE") continue;
        return res;
      }
      currentGraph = res.value.graph;
    }

    for (const targetId of deduplicateStrings(row.dependsOnTargetIds)) {
      const lookup = getEntity(currentGraph, targetId);
      if (lookup === null || !isBlockableType(lookup.type)) {
        continue;
      }
      const res = addDependency(currentGraph, newId, targetId);
      if (!res.ok) {
        if (res.error.code === "DUPLICATE_EDGE") continue;
        return res;
      }
      currentGraph = res.value.graph;
    }

    if (row.kind === "task") {
      for (const delivId of deduplicateStrings(row.prerequisiteForDeliverableIds)) {
        if (getOwnRecordValue(currentGraph.deliverables, delivId) === undefined) {
          continue;
        }
        const res = addDependency(currentGraph, delivId, newId);
        if (!res.ok) {
          if (res.error.code === "DUPLICATE_EDGE") continue;
          return res;
        }
        currentGraph = res.value.graph;
      }
    }
  }

  return ok({ graph: currentGraph, createdIds });
}

// ============================================================================
// Pure UI Row Mutation & Diagnostic Helpers
// ============================================================================

export function switchDiscoveryRowKind(
  rows: readonly DiscoveryDraftRow[],
  tempKey: string,
  nextKind: "task" | "deliverable",
): readonly DiscoveryDraftRow[] {
  const target = rows.find((row) => row.tempKey === tempKey);
  if (target === undefined || target.kind === nextKind) {
    return rows;
  }

  if (nextKind === "task") {
    // Switching Deliverable -> Task: strip its tempKey from other rows' fulfillsTempKeys and dependsOnTempKeys,
    // and clear Deliverable-only Hold selections.
    return rows.map((row) => {
      if (row.tempKey === tempKey) {
        return {
          ...row,
          kind: "task",
          wireExistingDependentDeliverableIds: [],
        };
      }
      const nextFulfills = row.fulfillsTempKeys.filter((k) => k !== tempKey);
      const nextDeps = row.dependsOnTempKeys.filter((k) => k !== tempKey);
      if (
        arraysEqual(nextFulfills, row.fulfillsTempKeys) &&
        arraysEqual(nextDeps, row.dependsOnTempKeys)
      ) {
        return row;
      }
      return {
        ...row,
        fulfillsTempKeys: nextFulfills,
        dependsOnTempKeys: nextDeps,
      };
    });
  }

  // Switching Task -> Deliverable: clear task-only fields.
  return rows.map((row) => {
    if (row.tempKey !== tempKey) {
      return row;
    }
    return {
      ...row,
      kind: "deliverable",
      executionType: null,
      ballInCourt: "me",
      followUpDate: null,
      contactIds: [],
      pendingContactTempIds: [],
      fulfillsTargetIds: [],
      fulfillsTempKeys: [],
      prerequisiteForDeliverableIds: [],
    };
  });
}

export function removeDiscoveryDraftRow(
  rows: readonly DiscoveryDraftRow[],
  tempKey: string,
): readonly DiscoveryDraftRow[] {
  return rows
    .filter((row) => row.tempKey !== tempKey)
    .map((row) => {
      const nextFulfills = row.fulfillsTempKeys.filter((k) => k !== tempKey);
      const nextDeps = row.dependsOnTempKeys.filter((k) => k !== tempKey);
      if (
        arraysEqual(nextFulfills, row.fulfillsTempKeys) &&
        arraysEqual(nextDeps, row.dependsOnTempKeys)
      ) {
        return row;
      }
      return {
        ...row,
        fulfillsTempKeys: nextFulfills,
        dependsOnTempKeys: nextDeps,
      };
    });
}

export function checkTaskDeliversToPrerequisiteConversion(
  previewGraph: CasaOpsGraph,
  rowPreviewId: EntityId,
  deliverablePreviewOrEntityId: EntityId,
): CandidateEdgeCheck {
  const simulatedPreview: CasaOpsGraph = {
    ...previewGraph,
    edges: {
      ...previewGraph.edges,
      fulfills: previewGraph.edges.fulfills.filter(
        (edge) =>
          !(edge.task_id === rowPreviewId && edge.deliverable_id === deliverablePreviewOrEntityId),
      ),
    },
  };

  return checkCandidateEdge(simulatedPreview, {
    type: "depends_on",
    from_id: deliverablePreviewOrEntityId,
    to_id: rowPreviewId,
  });
}

export function convertTaskDeliversToPrerequisite(
  rows: readonly DiscoveryDraftRow[],
  taskTempKey: string,
  target:
    | { readonly kind: "draft_deliverable"; readonly tempKey: string }
    | { readonly kind: "existing_deliverable"; readonly deliverableId: EntityId },
): readonly DiscoveryDraftRow[] {
  if (target.kind === "draft_deliverable") {
    return rows.map((row) => {
      if (row.tempKey === taskTempKey) {
        return {
          ...row,
          fulfillsTempKeys: row.fulfillsTempKeys.filter((k) => k !== target.tempKey),
        };
      }
      if (row.tempKey === target.tempKey && row.kind === "deliverable") {
        return {
          ...row,
          dependsOnTempKeys: deduplicateStrings([...row.dependsOnTempKeys, taskTempKey]),
        };
      }
      return row;
    });
  }

  return rows.map((row) => {
    if (row.tempKey !== taskTempKey) {
      return row;
    }
    return {
      ...row,
      fulfillsTargetIds: row.fulfillsTargetIds.filter((id) => id !== target.deliverableId),
      prerequisiteForDeliverableIds: deduplicateStrings([
        ...row.prerequisiteForDeliverableIds,
        target.deliverableId,
      ]),
    };
  });
}

export function getInheritedHoldTaskTitles(
  graph: CasaOpsGraph,
  rows: readonly DiscoveryDraftRow[],
  deliverableId: EntityId,
): readonly string[] {
  const titles: string[] = [];
  const seen = new Set<string>();

  for (const edge of graph.edges.fulfills) {
    if (edge.deliverable_id !== deliverableId) {
      continue;
    }
    const task = getOwnRecordValue(graph.tasks, edge.task_id);
    if (task === undefined || task.status === "done" || task.status === "canceled") {
      continue;
    }
    if (!seen.has(task.title)) {
      seen.add(task.title);
      titles.push(task.title);
    }
  }

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row === undefined || row.kind !== "task") {
      continue;
    }
    if (!row.fulfillsTargetIds.includes(deliverableId)) {
      continue;
    }
    const label = row.title.trim() || `Step #${i + 1} (Untitled)`;
    if (!seen.has(label)) {
      seen.add(label);
      titles.push(label);
    }
  }

  return titles;
}

export function countCollapsedNonDefaultFields(
  row: DiscoveryDraftRow,
  defaults: {
    readonly priority: Priority;
    readonly spaceIds: readonly EntityId[];
    readonly bundleIds: readonly EntityId[];
  },
  isDesktop: boolean,
): number {
  let count = 0;

  if (isDesktop) {
    // Desktop keeps Notes (and My Turn Check-In Date on Task rows) under compact "+ More options"
    if (row.description.trim().length > 0) {
      count += 1;
    }
    if (row.kind === "task" && row.ballInCourt === "me" && row.followUpDate !== null) {
      count += 1;
    }
    return count;
  }

  // Mobile (< 768px)
  if (row.kind === "task") {
    if (row.priority !== defaults.priority) count += 1;
    if (row.ballInCourt !== "me") count += 1;
    if (row.followUpDate !== null) count += 1;
    if (row.contactIds.length > 0 || row.pendingContactTempIds.length > 0) count += 1;
    if (!sameIdSet(row.spaceIds, defaults.spaceIds)) count += 1;
    if (!sameIdSet(row.bundleIds, defaults.bundleIds)) count += 1;
    if (row.description.trim().length > 0) count += 1;
    return count;
  }

  // Deliverable row on mobile
  if (row.dependsOnTempKeys.length > 0 || row.dependsOnTargetIds.length > 0) count += 1;
  if (!sameIdSet(row.spaceIds, defaults.spaceIds)) count += 1;
  if (!sameIdSet(row.bundleIds, defaults.bundleIds)) count += 1;
  if (row.description.trim().length > 0) count += 1;
  return count;
}

export function addDaysToIsoDate(baseDate: IsoDate, deltaDays: number): IsoDate {
  const parts = baseDate.split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  const utc = Date.UTC(year, month - 1, day + deltaDays);
  const date = new Date(utc);
  const yyyy = String(date.getUTCFullYear()).padStart(4, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function formatDiscoveryDomainError(error: DomainError): string {
  switch (error.code) {
    case "CONTAINMENT_INCONSISTENCY":
      return "One of the linked deliverables is already completed. Reopen it first or unlink it before saving.";
    case "UNRESOLVED_CHILDREN":
      return "Cannot mark this discovery task Done while subtasks are still open. Uncheck Done on save to keep your follow-up steps.";
    case "BLOCKED_BY_DEPENDENCY":
      return "Cannot mark this discovery task Done while it is still blocked. Uncheck Done on save to keep your follow-up steps.";
    case "INVALID_DISCOVERY_EXPANSION":
      switch (error.expansion_reason) {
        case "discovery_fulfills_deliverable":
          return "Switch the discovery task from a delivery step to a prerequisite link before holding that deliverable.";
        case "deliverable_not_dependent_on_discovery":
          return "One of the selected deliverables no longer depends on this discovery task. Review the Hold options and retry.";
        case "discovery_task_canceled":
          return "This discovery task was canceled and can no longer be expanded.";
        case "not_discovery_task":
          return "Only discovery tasks can be expanded into follow-up work.";
        case "empty_items":
          return "Add at least one follow-up step before saving.";
        default:
          return "Could not save this discovery expansion. Review your steps and try again.";
      }
    case "G_PREC_CYCLE":
      return "Saving these links would create a circular dependency.";
    default:
      return error.message;
  }
}

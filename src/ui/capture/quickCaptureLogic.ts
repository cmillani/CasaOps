import {
  addAdvances,
  addDependency,
  addFulfills,
  addHasContact,
  addInBundle,
  addInSpace,
  type CasaOpsGraph,
  createContact,
  createDeliverable,
  createGate,
  createTask,
  type DomainError,
  type EntityId,
  type ExecutionType,
  type GateBallInCourt,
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
import type { CaptureContext, CaptureEntityType, PendingContactDraft } from "./types";

export interface CaptureDraft {
  readonly entityType: CaptureEntityType;
  readonly title: string;
  readonly description: string;
  readonly roleOrTrade: string;
  readonly phone: string;
  readonly email: string;
  readonly priority: Priority | null;
  readonly executionType: ExecutionType | null;
  readonly ballInCourt: GateBallInCourt;
  readonly turnManuallyOverridden: boolean;
  readonly turnAutoSwitchedByDate: boolean;
  readonly unlockDate: IsoDate | null;
  readonly followUpDate: IsoDate | null;
  readonly scheduledDate: IsoDate | null;
  readonly spaceIds: readonly EntityId[];
  readonly bundleIds: readonly EntityId[];
  readonly contactIds: readonly EntityId[];
  readonly pendingContacts: readonly PendingContactDraft[];
  readonly blockedByIds: readonly EntityId[];
  readonly fulfillsDeliverableId: EntityId | null;
  readonly prerequisiteForDeliverableId: EntityId | null;
  readonly advancesGateId: EntityId | null;
  readonly parentTaskId: EntityId | null;
  readonly parentGateId: EntityId | null;
  readonly sourceTaskId: EntityId | null;
  readonly fulfillsGuardrailDismissed: boolean;
  readonly removedInheritedKeys: readonly string[];
}

export interface QuickCaptureCommitOutput {
  readonly graph: CasaOpsGraph;
  readonly createdId: EntityId;
  readonly entityType: CaptureEntityType;
  readonly createdTitle: string;
  readonly createdContactIds: readonly EntityId[];
  readonly singleNewContactName: string | null;
}

export type InheritedContextKeyKind =
  | "space"
  | "bundle"
  | "contact"
  | "fulfills"
  | "advances"
  | "parentTask"
  | "parentGate"
  | "sourceTask"
  | "scheduledDate";

export function makeInheritedKey(kind: InheritedContextKeyKind, id: EntityId): string {
  return `${kind}:${id}`;
}

export function getDefaultTurnForContext(
  context: CaptureContext,
  entityType: CaptureEntityType,
): GateBallInCourt {
  const defaultTurn = context.defaultBallInCourt ?? "me";
  if (entityType === "task" && defaultTurn === "none") {
    return "me";
  }
  return defaultTurn;
}

export function addDaysToIsoDate(isoDate: IsoDate, days: number): IsoDate {
  const parts = isoDate.split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  const utc = Date.UTC(year, month - 1, day + days);
  const date = new Date(utc);
  const yyyy = String(date.getUTCFullYear()).padStart(4, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function uniqueIds(ids: readonly EntityId[]): readonly EntityId[] {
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

function sameIdSet(a: readonly EntityId[], b: readonly EntityId[]): boolean {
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

export function createInitialCaptureDraft(
  context: CaptureContext,
  graph: CasaOpsGraph,
): CaptureDraft {
  const entityType: CaptureEntityType = context.initialEntityType ?? "task";

  const spaceIds =
    context.spaceId !== undefined && getOwnRecordValue(graph.spaces, context.spaceId) !== undefined
      ? [context.spaceId]
      : [];

  const bundleIds =
    context.bundleId !== undefined &&
    getOwnRecordValue(graph.bundles, context.bundleId) !== undefined
      ? [context.bundleId]
      : [];

  const contactIds =
    context.contactId !== undefined &&
    getOwnRecordValue(graph.contacts, context.contactId) !== undefined
      ? [context.contactId]
      : [];

  const fulfillsDeliverableId =
    context.fulfillsDeliverableId !== undefined &&
    getOwnRecordValue(graph.deliverables, context.fulfillsDeliverableId) !== undefined
      ? context.fulfillsDeliverableId
      : null;

  const advancesGateId =
    context.advancesGateId !== undefined &&
    getOwnRecordValue(graph.gates, context.advancesGateId) !== undefined
      ? context.advancesGateId
      : null;

  const parentGateId =
    context.parentGateId !== undefined &&
    getOwnRecordValue(graph.gates, context.parentGateId) !== undefined
      ? context.parentGateId
      : null;

  const rawParentTask =
    context.parentTaskId !== undefined
      ? getOwnRecordValue(graph.tasks, context.parentTaskId)
      : undefined;
  const rawSourceTask =
    context.sourceTaskId !== undefined
      ? getOwnRecordValue(graph.tasks, context.sourceTaskId)
      : undefined;

  // AC-1 guardrail: suppress PARENT_OF when targeting a discovery task, while retaining sourceTaskId
  const parentTaskId =
    rawParentTask !== undefined && rawParentTask.execution_type !== "discovery"
      ? rawParentTask.id
      : null;

  const sourceTaskId =
    rawSourceTask !== undefined
      ? rawSourceTask.id
      : rawParentTask !== undefined
        ? rawParentTask.id
        : null;

  const initialScheduledDate =
    context.initialScheduledDate !== undefined &&
    context.initialScheduledDate !== null &&
    validateIsoDate(context.initialScheduledDate).ok
      ? context.initialScheduledDate
      : null;

  return {
    entityType,
    title: "",
    description: "",
    roleOrTrade: "",
    phone: "",
    email: "",
    priority: null,
    executionType: null,
    ballInCourt: getDefaultTurnForContext(context, entityType),
    turnManuallyOverridden: false,
    turnAutoSwitchedByDate: false,
    unlockDate: null,
    followUpDate: null,
    scheduledDate: initialScheduledDate,
    spaceIds,
    bundleIds,
    contactIds,
    pendingContacts: [],
    blockedByIds: [],
    fulfillsDeliverableId,
    prerequisiteForDeliverableId: null,
    advancesGateId,
    parentTaskId,
    parentGateId,
    sourceTaskId,
    fulfillsGuardrailDismissed: false,
    removedInheritedKeys: [],
  };
}

export function setDraftUnlockDate(
  draft: CaptureDraft,
  unlockDate: IsoDate | null,
  context: CaptureContext,
): CaptureDraft {
  const normalizedDate = unlockDate !== null && unlockDate.trim() !== "" ? unlockDate.trim() : null;

  if (normalizedDate !== null) {
    if (!draft.turnManuallyOverridden) {
      return {
        ...draft,
        unlockDate: normalizedDate,
        ballInCourt: "none",
        turnAutoSwitchedByDate: true,
      };
    }
    return {
      ...draft,
      unlockDate: normalizedDate,
    };
  }

  if (draft.turnAutoSwitchedByDate) {
    return {
      ...draft,
      unlockDate: null,
      ballInCourt: getDefaultTurnForContext(context, draft.entityType),
      turnAutoSwitchedByDate: false,
    };
  }

  return {
    ...draft,
    unlockDate: null,
  };
}

export function setDraftBallInCourt(draft: CaptureDraft, turn: GateBallInCourt): CaptureDraft {
  return {
    ...draft,
    ballInCourt: turn,
    turnManuallyOverridden: true,
    turnAutoSwitchedByDate: false,
  };
}

export function switchCaptureEntityType(
  draft: CaptureDraft,
  nextType: CaptureEntityType,
  context: CaptureContext,
): CaptureDraft {
  if (nextType === draft.entityType) {
    return draft;
  }

  if (
    draft.entityType === "task" &&
    nextType === "gate" &&
    draft.scheduledDate !== null &&
    draft.unlockDate === null
  ) {
    return setDraftUnlockDate({ ...draft, entityType: "gate" }, draft.scheduledDate, context);
  }

  return {
    ...draft,
    entityType: nextType,
  };
}

export function switchDraftFulfillsToPrerequisite(
  draft: CaptureDraft,
  graph: CasaOpsGraph,
): { readonly draft: CaptureDraft; readonly removedBlockedByTitle: string | null } {
  const deliverableId = draft.fulfillsDeliverableId;
  if (deliverableId === null) {
    return { draft, removedBlockedByTitle: null };
  }

  const wasBlockedByDeliverable = draft.blockedByIds.includes(deliverableId);
  const nextBlockedByIds = wasBlockedByDeliverable
    ? draft.blockedByIds.filter((id) => id !== deliverableId)
    : draft.blockedByIds;
  const removedBlockedByTitle = wasBlockedByDeliverable
    ? (getEntityTitle(graph, deliverableId) ?? "Deliverable")
    : null;

  return {
    draft: {
      ...draft,
      fulfillsDeliverableId: null,
      prerequisiteForDeliverableId: deliverableId,
      blockedByIds: nextBlockedByIds,
      fulfillsGuardrailDismissed: false,
    },
    removedBlockedByTitle,
  };
}

export function resetDraftForAddAnother(
  current: CaptureDraft,
  context: CaptureContext,
  graph: CasaOpsGraph,
): CaptureDraft {
  const base = createInitialCaptureDraft(
    {
      ...context,
      initialEntityType: current.entityType,
    },
    graph,
  );

  const removedSet = new Set(current.removedInheritedKeys);

  const spaceIds = base.spaceIds.filter((id) => !removedSet.has(makeInheritedKey("space", id)));
  const bundleIds = base.bundleIds.filter((id) => !removedSet.has(makeInheritedKey("bundle", id)));
  const contactIds = base.contactIds.filter(
    (id) => !removedSet.has(makeInheritedKey("contact", id)),
  );
  const fulfillsDeliverableId =
    base.fulfillsDeliverableId !== null &&
    !removedSet.has(makeInheritedKey("fulfills", base.fulfillsDeliverableId))
      ? base.fulfillsDeliverableId
      : null;
  const advancesGateId =
    base.advancesGateId !== null &&
    !removedSet.has(makeInheritedKey("advances", base.advancesGateId))
      ? base.advancesGateId
      : null;
  const parentTaskId =
    base.parentTaskId !== null && !removedSet.has(makeInheritedKey("parentTask", base.parentTaskId))
      ? base.parentTaskId
      : null;
  const parentGateId =
    base.parentGateId !== null && !removedSet.has(makeInheritedKey("parentGate", base.parentGateId))
      ? base.parentGateId
      : null;
  const sourceTaskId =
    base.sourceTaskId !== null && !removedSet.has(makeInheritedKey("sourceTask", base.sourceTaskId))
      ? base.sourceTaskId
      : null;
  const scheduledDate =
    base.scheduledDate !== null &&
    !removedSet.has(makeInheritedKey("scheduledDate", base.scheduledDate))
      ? base.scheduledDate
      : null;

  return {
    ...base,
    scheduledDate,
    spaceIds,
    bundleIds,
    contactIds,
    fulfillsDeliverableId,
    advancesGateId,
    parentTaskId,
    parentGateId,
    sourceTaskId,
    removedInheritedKeys: [...current.removedInheritedKeys],
  };
}

export function isCaptureDraftDirty(draft: CaptureDraft, baseline: CaptureDraft): boolean {
  if (
    draft.title.trim() !== baseline.title.trim() ||
    draft.description.trim() !== baseline.description.trim() ||
    draft.roleOrTrade.trim() !== baseline.roleOrTrade.trim() ||
    draft.phone.trim() !== baseline.phone.trim() ||
    draft.email.trim() !== baseline.email.trim()
  ) {
    return true;
  }

  if (draft.pendingContacts.length > 0) {
    return true;
  }

  if (
    draft.priority !== baseline.priority ||
    draft.executionType !== baseline.executionType ||
    draft.ballInCourt !== baseline.ballInCourt ||
    draft.turnManuallyOverridden !== baseline.turnManuallyOverridden ||
    draft.unlockDate !== baseline.unlockDate ||
    draft.followUpDate !== baseline.followUpDate ||
    draft.scheduledDate !== baseline.scheduledDate ||
    draft.fulfillsDeliverableId !== baseline.fulfillsDeliverableId ||
    draft.prerequisiteForDeliverableId !== baseline.prerequisiteForDeliverableId ||
    draft.advancesGateId !== baseline.advancesGateId ||
    draft.parentTaskId !== baseline.parentTaskId ||
    draft.parentGateId !== baseline.parentGateId ||
    draft.sourceTaskId !== baseline.sourceTaskId
  ) {
    return true;
  }

  if (
    !sameIdSet(draft.spaceIds, baseline.spaceIds) ||
    !sameIdSet(draft.bundleIds, baseline.bundleIds) ||
    !sameIdSet(draft.contactIds, baseline.contactIds) ||
    !sameIdSet(draft.blockedByIds, baseline.blockedByIds)
  ) {
    return true;
  }

  return false;
}

function formatDetachedEntityLabel(
  roleLabel: string,
  entityId: EntityId,
  previousGraph?: CasaOpsGraph,
): string {
  const prevTitle = previousGraph !== undefined ? getEntityTitle(previousGraph, entityId) : null;
  if (prevTitle !== null && prevTitle.trim() !== "") {
    return `${roleLabel} "${prevTitle.trim()}"`;
  }
  return `${roleLabel} (${entityId})`;
}

export function reconcileCaptureDraftWithGraph(
  draft: CaptureDraft,
  graph: CasaOpsGraph,
  previousGraph?: CasaOpsGraph,
): { readonly draft: CaptureDraft; readonly detachedLabels: readonly string[] } {
  const detachedLabels: string[] = [];
  let changed = false;

  const nextSpaceIds = draft.spaceIds.filter((id) => {
    if (getOwnRecordValue(graph.spaces, id) !== undefined) {
      return true;
    }
    changed = true;
    detachedLabels.push(formatDetachedEntityLabel("Location", id, previousGraph));
    return false;
  });

  const nextBundleIds = draft.bundleIds.filter((id) => {
    if (getOwnRecordValue(graph.bundles, id) !== undefined) {
      return true;
    }
    changed = true;
    detachedLabels.push(formatDetachedEntityLabel("Bundle", id, previousGraph));
    return false;
  });

  const nextContactIds = draft.contactIds.filter((id) => {
    if (getOwnRecordValue(graph.contacts, id) !== undefined) {
      return true;
    }
    changed = true;
    detachedLabels.push(formatDetachedEntityLabel("Contact", id, previousGraph));
    return false;
  });

  const nextBlockedByIds = draft.blockedByIds.filter((id) => {
    const lookup = getEntity(graph, id);
    if (lookup !== null && isBlockableType(lookup.type)) {
      return true;
    }
    changed = true;
    detachedLabels.push(formatDetachedEntityLabel("Blocker", id, previousGraph));
    return false;
  });

  let nextFulfillsDeliverableId = draft.fulfillsDeliverableId;
  if (
    nextFulfillsDeliverableId !== null &&
    getOwnRecordValue(graph.deliverables, nextFulfillsDeliverableId) === undefined
  ) {
    changed = true;
    detachedLabels.push(
      formatDetachedEntityLabel("Delivers", nextFulfillsDeliverableId, previousGraph),
    );
    nextFulfillsDeliverableId = null;
  }

  let nextPrerequisiteForDeliverableId = draft.prerequisiteForDeliverableId;
  if (
    nextPrerequisiteForDeliverableId !== null &&
    getOwnRecordValue(graph.deliverables, nextPrerequisiteForDeliverableId) === undefined
  ) {
    changed = true;
    detachedLabels.push(
      formatDetachedEntityLabel(
        "Prerequisite for",
        nextPrerequisiteForDeliverableId,
        previousGraph,
      ),
    );
    nextPrerequisiteForDeliverableId = null;
  }

  let nextAdvancesGateId = draft.advancesGateId;
  let detachedGateId: EntityId | null = null;
  if (
    nextAdvancesGateId !== null &&
    getOwnRecordValue(graph.gates, nextAdvancesGateId) === undefined
  ) {
    changed = true;
    detachedGateId = nextAdvancesGateId;
    detachedLabels.push(formatDetachedEntityLabel("Pushes", nextAdvancesGateId, previousGraph));
    nextAdvancesGateId = null;
  }

  let nextParentGateId = draft.parentGateId;
  if (nextParentGateId !== null && getOwnRecordValue(graph.gates, nextParentGateId) === undefined) {
    changed = true;
    if (nextParentGateId !== detachedGateId) {
      detachedLabels.push(formatDetachedEntityLabel("Part of", nextParentGateId, previousGraph));
    }
    nextParentGateId = null;
  }

  let nextParentTaskId = draft.parentTaskId;
  let detachedParentTaskId: EntityId | null = null;
  if (nextParentTaskId !== null && getOwnRecordValue(graph.tasks, nextParentTaskId) === undefined) {
    changed = true;
    detachedParentTaskId = nextParentTaskId;
    detachedLabels.push(formatDetachedEntityLabel("Part of", nextParentTaskId, previousGraph));
    nextParentTaskId = null;
  }

  let nextSourceTaskId = draft.sourceTaskId;
  if (nextSourceTaskId !== null && getOwnRecordValue(graph.tasks, nextSourceTaskId) === undefined) {
    changed = true;
    if (nextSourceTaskId !== detachedParentTaskId) {
      detachedLabels.push(
        formatDetachedEntityLabel("Linked task", nextSourceTaskId, previousGraph),
      );
    }
    nextSourceTaskId = null;
  }

  if (!changed) {
    return { draft, detachedLabels: [] };
  }

  return {
    draft: {
      ...draft,
      spaceIds: nextSpaceIds,
      bundleIds: nextBundleIds,
      contactIds: nextContactIds,
      blockedByIds: nextBlockedByIds,
      fulfillsDeliverableId: nextFulfillsDeliverableId,
      prerequisiteForDeliverableId: nextPrerequisiteForDeliverableId,
      advancesGateId: nextAdvancesGateId,
      parentGateId: nextParentGateId,
      parentTaskId: nextParentTaskId,
      sourceTaskId: nextSourceTaskId,
    },
    detachedLabels,
  };
}

function allocateCollisionFreeDraftId(graph: CasaOpsGraph): EntityId {
  const base = "__draft__";
  if (!hasEntityId(graph, base)) {
    return base;
  }
  let suffix = 1;
  while (hasEntityId(graph, `${base}${suffix}`)) {
    suffix += 1;
  }
  return `${base}${suffix}`;
}

export function buildQuickCapturePreviewGraph(
  graph: CasaOpsGraph,
  draft: CaptureDraft,
  now: IsoTimestamp,
): {
  readonly previewGraph: CasaOpsGraph;
  readonly draftEntityId: EntityId;
  readonly labelOverrides: Readonly<Record<EntityId, string>>;
} {
  const draftEntityId = allocateCollisionFreeDraftId(graph);
  const typeLabel =
    draft.entityType === "task"
      ? "Task"
      : draft.entityType === "deliverable"
        ? "Deliverable"
        : draft.entityType === "gate"
          ? "Gate"
          : "Contact";
  const displayLabel = draft.title.trim() !== "" ? draft.title.trim() : `This new ${typeLabel}`;
  const labelOverrides: Record<EntityId, string> = {
    [draftEntityId]: displayLabel,
  };

  const previewCtx: MutationContext = {
    now,
    nextId: () => draftEntityId,
  };

  let previewGraph = graph;

  if (draft.entityType === "task") {
    const parentTask =
      draft.parentTaskId !== null ? getOwnRecordValue(graph.tasks, draft.parentTaskId) : undefined;
    const safeParentId =
      parentTask !== undefined && parentTask.status !== "done" ? parentTask.id : null;

    const created = createTask(
      previewGraph,
      {
        id: draftEntityId,
        title: displayLabel,
        parent_id: safeParentId,
        execution_type: draft.executionType,
        priority: draft.priority ?? "P2",
        ball_in_court: draft.ballInCourt === "external" ? "external" : "me",
        scheduled_date: draft.scheduledDate,
      },
      previewCtx,
    );
    if (created.ok) {
      previewGraph = created.value.graph;

      if (draft.fulfillsDeliverableId !== null) {
        const fulfillsRes = addFulfills(previewGraph, draftEntityId, draft.fulfillsDeliverableId);
        if (fulfillsRes.ok) {
          previewGraph = fulfillsRes.value.graph;
        }
      }
      if (draft.prerequisiteForDeliverableId !== null) {
        const prereqRes = addDependency(
          previewGraph,
          draft.prerequisiteForDeliverableId,
          draftEntityId,
        );
        if (prereqRes.ok) {
          previewGraph = prereqRes.value.graph;
        }
      }
      if (draft.advancesGateId !== null) {
        const advancesRes = addAdvances(previewGraph, draftEntityId, draft.advancesGateId);
        if (advancesRes.ok) {
          previewGraph = advancesRes.value.graph;
        }
      }
    }
  } else if (draft.entityType === "deliverable") {
    const created = createDeliverable(
      previewGraph,
      {
        id: draftEntityId,
        title: displayLabel,
        priority: draft.priority ?? "P2",
      },
      previewCtx,
    );
    if (created.ok) {
      previewGraph = created.value.graph;
    }
  } else if (draft.entityType === "gate") {
    const parentGate =
      draft.parentGateId !== null ? getOwnRecordValue(graph.gates, draft.parentGateId) : undefined;
    const safeParentId =
      parentGate !== undefined && parentGate.status !== "unlocked" ? parentGate.id : null;
    const created = createGate(
      previewGraph,
      {
        id: draftEntityId,
        title: displayLabel,
        parent_id: safeParentId,
        priority: draft.priority,
        ball_in_court: draft.ballInCourt,
      },
      previewCtx,
    );
    if (created.ok) {
      previewGraph = created.value.graph;
    }
  }

  return {
    previewGraph,
    draftEntityId,
    labelOverrides,
  };
}

export function countCollapsedMoreOptions(draft: CaptureDraft): number {
  let count = 0;
  if (draft.entityType === "task") {
    if (draft.spaceIds.length > 0) count += 1;
    if (draft.bundleIds.length > 0) count += 1;
    if (draft.blockedByIds.length > 0) count += 1;
    if (draft.ballInCourt !== "external" && draft.followUpDate !== null) count += 1;
    if (draft.description.trim() !== "") count += 1;
  } else if (draft.entityType === "deliverable") {
    if (draft.bundleIds.length > 0) count += 1;
    if (draft.blockedByIds.length > 0) count += 1;
    if (draft.description.trim() !== "") count += 1;
  } else if (draft.entityType === "gate") {
    if (draft.unlockDate === null && draft.followUpDate !== null) count += 1;
    if (draft.priority !== null) count += 1;
    if (draft.blockedByIds.length > 0) count += 1;
    if (draft.description.trim() !== "") count += 1;
  }
  return count;
}

export function applyQuickCaptureDraft(
  graph: CasaOpsGraph,
  draft: CaptureDraft,
  ctx: MutationContext,
  today: IsoDate,
): Result<QuickCaptureCommitOutput, DomainError> {
  const todayValidation = validateIsoDate(today);
  if (!todayValidation.ok) {
    return todayValidation;
  }

  let workingGraph = graph;
  const createdContactIds: EntityId[] = [];
  const createdContactNames: string[] = [];

  // Step 1: Create staged inline contacts ONLY for entity types that support Contact links
  if (draft.entityType === "task" || draft.entityType === "gate") {
    for (const pending of draft.pendingContacts) {
      const contactRes = createContact(
        workingGraph,
        {
          name: pending.name,
          role_or_trade: pending.role_or_trade,
          phone: pending.phone,
          email: pending.email,
          notes: pending.notes,
        },
        ctx,
      );
      if (!contactRes.ok) {
        return contactRes;
      }
      workingGraph = contactRes.value.graph;
      createdContactIds.push(contactRes.value.entity.id);
      createdContactNames.push(contactRes.value.entity.name);
    }
  }

  const singleNewContactName =
    createdContactIds.length === 1 ? (createdContactNames[0] ?? null) : null;

  // Step 2 & 3: Create primary entity & wire ONLY edges belonging to draft.entityType
  if (draft.entityType === "task") {
    const taskTurn: TaskBallInCourt = draft.ballInCourt === "external" ? "external" : "me";
    const taskRes = createTask(
      workingGraph,
      {
        title: draft.title,
        description: draft.description,
        parent_id: draft.parentTaskId,
        execution_type: draft.executionType,
        status: "todo",
        priority: draft.priority ?? "P2",
        ball_in_court: taskTurn,
        follow_up_date: draft.followUpDate,
        scheduled_date: draft.scheduledDate,
      },
      ctx,
    );
    if (!taskRes.ok) {
      return taskRes;
    }
    workingGraph = taskRes.value.graph;
    const createdId = taskRes.value.entity.id;

    for (const spaceId of uniqueIds(draft.spaceIds)) {
      const res = addInSpace(workingGraph, createdId, spaceId);
      if (!res.ok) return res;
      workingGraph = res.value.graph;
    }

    for (const bundleId of uniqueIds(draft.bundleIds)) {
      const res = addInBundle(workingGraph, createdId, bundleId);
      if (!res.ok) return res;
      workingGraph = res.value.graph;
    }

    for (const contactId of uniqueIds([...draft.contactIds, ...createdContactIds])) {
      const res = addHasContact(workingGraph, createdId, contactId, null);
      if (!res.ok) return res;
      workingGraph = res.value.graph;
    }

    if (draft.fulfillsDeliverableId !== null) {
      const res = addFulfills(workingGraph, createdId, draft.fulfillsDeliverableId);
      if (!res.ok) return res;
      workingGraph = res.value.graph;
    }

    if (draft.prerequisiteForDeliverableId !== null) {
      const res = addDependency(workingGraph, draft.prerequisiteForDeliverableId, createdId);
      if (!res.ok) return res;
      workingGraph = res.value.graph;
    }

    if (draft.advancesGateId !== null) {
      const res = addAdvances(workingGraph, createdId, draft.advancesGateId);
      if (!res.ok) return res;
      workingGraph = res.value.graph;
    }

    for (const targetId of uniqueIds(draft.blockedByIds)) {
      const res = addDependency(workingGraph, createdId, targetId);
      if (!res.ok) return res;
      workingGraph = res.value.graph;
    }

    return ok({
      graph: workingGraph,
      createdId,
      entityType: "task",
      createdTitle: taskRes.value.entity.title,
      createdContactIds,
      singleNewContactName,
    });
  }

  if (draft.entityType === "deliverable") {
    const deliverableRes = createDeliverable(
      workingGraph,
      {
        title: draft.title,
        description: draft.description,
        status: "planned",
        priority: draft.priority ?? "P2",
      },
      ctx,
    );
    if (!deliverableRes.ok) {
      return deliverableRes;
    }
    workingGraph = deliverableRes.value.graph;
    const createdId = deliverableRes.value.entity.id;

    for (const spaceId of uniqueIds(draft.spaceIds)) {
      const res = addInSpace(workingGraph, createdId, spaceId);
      if (!res.ok) return res;
      workingGraph = res.value.graph;
    }

    for (const bundleId of uniqueIds(draft.bundleIds)) {
      const res = addInBundle(workingGraph, createdId, bundleId);
      if (!res.ok) return res;
      workingGraph = res.value.graph;
    }

    for (const targetId of uniqueIds(draft.blockedByIds)) {
      const res = addDependency(workingGraph, createdId, targetId);
      if (!res.ok) return res;
      workingGraph = res.value.graph;
    }

    return ok({
      graph: workingGraph,
      createdId,
      entityType: "deliverable",
      createdTitle: deliverableRes.value.entity.title,
      createdContactIds: [],
      singleNewContactName: null,
    });
  }

  if (draft.entityType === "gate") {
    const gateRes = createGate(
      workingGraph,
      {
        title: draft.title,
        description: draft.description,
        parent_id: draft.parentGateId,
        status: "locked",
        unlock_date: draft.unlockDate,
        ball_in_court: draft.ballInCourt,
        follow_up_date: draft.followUpDate,
        priority: draft.priority,
      },
      ctx,
    );
    if (!gateRes.ok) {
      return gateRes;
    }
    workingGraph = gateRes.value.graph;
    const createdId = gateRes.value.entity.id;

    for (const contactId of uniqueIds([...draft.contactIds, ...createdContactIds])) {
      const res = addHasContact(workingGraph, createdId, contactId, null);
      if (!res.ok) return res;
      workingGraph = res.value.graph;
    }

    for (const targetId of uniqueIds(draft.blockedByIds)) {
      const res = addDependency(workingGraph, createdId, targetId);
      if (!res.ok) return res;
      workingGraph = res.value.graph;
    }

    return ok({
      graph: workingGraph,
      createdId,
      entityType: "gate",
      createdTitle: gateRes.value.entity.title,
      createdContactIds,
      singleNewContactName,
    });
  }

  // draft.entityType === "contact"
  const contactRes = createContact(
    workingGraph,
    {
      name: draft.title,
      role_or_trade: draft.roleOrTrade,
      phone: draft.phone,
      email: draft.email,
      notes: draft.description,
    },
    ctx,
  );
  if (!contactRes.ok) {
    return contactRes;
  }
  workingGraph = contactRes.value.graph;
  const createdId = contactRes.value.entity.id;

  const directTargetIds: EntityId[] = [];
  if (draft.sourceTaskId !== null) {
    directTargetIds.push(draft.sourceTaskId);
  }
  const gateTargetId = draft.advancesGateId ?? draft.parentGateId;
  if (gateTargetId !== null) {
    directTargetIds.push(gateTargetId);
  }

  for (const targetId of uniqueIds(directTargetIds)) {
    const res = addHasContact(workingGraph, targetId, createdId, null);
    if (!res.ok) return res;
    workingGraph = res.value.graph;
  }

  for (const bundleId of uniqueIds(draft.bundleIds)) {
    const res = addHasContact(workingGraph, bundleId, createdId, "candidate");
    if (!res.ok) return res;
    workingGraph = res.value.graph;
  }

  return ok({
    graph: workingGraph,
    createdId,
    entityType: "contact",
    createdTitle: contactRes.value.entity.name,
    createdContactIds: [],
    singleNewContactName: null,
  });
}

import {
  addAdvances,
  addDependency,
  addFulfills,
  addHasContact,
  addInBundle,
  addInSpace,
  addIsoDays,
  addTargets,
  type CasaOpsGraph,
  computeInitialRecurrenceDate,
  createContact,
  createDeliverable,
  createGate,
  createRecurringTaskWithInitialCompletion,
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
  isResolvedNode,
  type MutationContext,
  ok,
  type Priority,
  type RecurrenceRule,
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
  readonly isScheduledDateCustom: boolean;
  readonly recurrence: RecurrenceRule | null;
  readonly alreadyDoneToday: boolean;
  readonly initialCompletionNote: string;
  readonly spaceIds: readonly EntityId[];
  readonly fixtureIds: readonly EntityId[];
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
  | "fixture"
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

function getDefaultTurnForContext(
  context: CaptureContext,
  entityType: CaptureEntityType,
): GateBallInCourt {
  const defaultTurn = context.defaultBallInCourt ?? "me";
  return entityType === "task" && defaultTurn === "none" ? "me" : defaultTurn;
}

export function addDaysToIsoDate(isoDate: IsoDate, days: number): IsoDate {
  return addIsoDays(isoDate, days);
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
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return setA.size === b.length && b.every((id) => setA.has(id));
}

function sameRecurrence(a: RecurrenceRule | null, b: RecurrenceRule | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function hasUnresolvedBlocker(
  graph: CasaOpsGraph,
  blockedByIds: readonly EntityId[],
): boolean {
  return blockedByIds.some((id) => !isResolvedNode(graph, id));
}

function computeAutoRecurrenceDate(
  rule: RecurrenceRule | null,
  graph: CasaOpsGraph,
  blockedByIds: readonly EntityId[],
  today: IsoDate | undefined,
): IsoDate | null {
  if (rule === null || today === undefined || hasUnresolvedBlocker(graph, blockedByIds)) {
    return null;
  }
  const computed = computeInitialRecurrenceDate(rule, today);
  return computed.ok ? computed.value : null;
}

function existingRecordId<T>(
  record: Readonly<Record<EntityId, T>>,
  id: EntityId | undefined,
): EntityId | null {
  return id !== undefined && getOwnRecordValue(record, id) !== undefined ? id : null;
}

export function createInitialCaptureDraft(
  context: CaptureContext,
  graph: CasaOpsGraph,
  today?: IsoDate,
): CaptureDraft {
  const entityType: CaptureEntityType = context.initialEntityType ?? "task";
  const spaceId = existingRecordId(graph.spaces, context.spaceId);
  const bundleId = existingRecordId(graph.bundles, context.bundleId);
  const contactId = existingRecordId(graph.contacts, context.contactId);
  const fulfillsDeliverableId = existingRecordId(graph.deliverables, context.fulfillsDeliverableId);
  const advancesGateId = existingRecordId(graph.gates, context.advancesGateId);
  const parentGateId = existingRecordId(graph.gates, context.parentGateId);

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
  const sourceTaskId = rawSourceTask?.id ?? rawParentTask?.id ?? null;

  const isRepeatBlockedByContext =
    fulfillsDeliverableId !== null || advancesGateId !== null || parentTaskId !== null;
  const recurrence =
    !isRepeatBlockedByContext &&
    context.initialRecurrence !== undefined &&
    context.initialRecurrence !== null
      ? context.initialRecurrence
      : null;

  const fixtureIds =
    fulfillsDeliverableId === null && context.fixtureIds !== undefined
      ? uniqueIds(
          context.fixtureIds.filter((id) => getOwnRecordValue(graph.fixtures, id) !== undefined),
        )
      : [];

  const explicitScheduledDate =
    context.initialScheduledDate !== undefined &&
    context.initialScheduledDate !== null &&
    validateIsoDate(context.initialScheduledDate).ok
      ? context.initialScheduledDate
      : null;

  const scheduledDate =
    explicitScheduledDate ?? computeAutoRecurrenceDate(recurrence, graph, [], today);

  return {
    entityType,
    title: context.initialTitle ?? "",
    description: "",
    roleOrTrade: "",
    phone: "",
    email: "",
    priority: context.initialPriority ?? null,
    executionType: context.initialExecutionType ?? null,
    ballInCourt: getDefaultTurnForContext(context, entityType),
    turnManuallyOverridden: false,
    turnAutoSwitchedByDate: false,
    unlockDate: null,
    followUpDate: null,
    scheduledDate,
    isScheduledDateCustom: explicitScheduledDate !== null,
    recurrence,
    alreadyDoneToday: false,
    initialCompletionNote: "",
    spaceIds: spaceId !== null ? [spaceId] : [],
    fixtureIds,
    bundleIds: bundleId !== null ? [bundleId] : [],
    contactIds: contactId !== null ? [contactId] : [],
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

export function setDraftRecurrence(
  draft: CaptureDraft,
  nextRule: RecurrenceRule | null,
  graph: CasaOpsGraph,
  today: IsoDate,
): CaptureDraft {
  if (nextRule === null) {
    return {
      ...draft,
      recurrence: null,
      alreadyDoneToday: false,
      initialCompletionNote: "",
      scheduledDate: draft.isScheduledDateCustom ? draft.scheduledDate : null,
    };
  }
  const blocked = hasUnresolvedBlocker(graph, draft.blockedByIds);
  const nextScheduledDate = draft.isScheduledDateCustom
    ? draft.scheduledDate
    : computeAutoRecurrenceDate(nextRule, graph, draft.blockedByIds, today);
  const normalizedRule: RecurrenceRule =
    !draft.isScheduledDateCustom && nextRule.mode === "fixed_calendar" && nextScheduledDate !== null
      ? { ...nextRule, anchor_date: nextScheduledDate }
      : nextRule;
  return {
    ...draft,
    recurrence: normalizedRule,
    scheduledDate: nextScheduledDate,
    alreadyDoneToday: blocked ? false : draft.alreadyDoneToday,
    initialCompletionNote: blocked ? "" : draft.initialCompletionNote,
  };
}

export function setDraftScheduledDate(
  draft: CaptureDraft,
  nextDate: IsoDate | null,
  removedKey?: string | null,
): CaptureDraft {
  const normalized = nextDate !== null && nextDate.trim() !== "" ? nextDate.trim() : null;
  const nextRemoved =
    removedKey !== undefined &&
    removedKey !== null &&
    !draft.removedInheritedKeys.includes(removedKey)
      ? [...draft.removedInheritedKeys, removedKey]
      : draft.removedInheritedKeys;
  return {
    ...draft,
    scheduledDate: normalized,
    isScheduledDateCustom: true,
    removedInheritedKeys: nextRemoved,
  };
}

export function setDraftBlockedByIds(
  draft: CaptureDraft,
  nextBlockedByIds: readonly EntityId[],
  graph: CasaOpsGraph,
  today: IsoDate,
): CaptureDraft {
  const deduped = uniqueIds(nextBlockedByIds);
  if (draft.recurrence === null) {
    return { ...draft, blockedByIds: deduped };
  }
  const blocked = hasUnresolvedBlocker(graph, deduped);
  const nextScheduledDate = draft.isScheduledDateCustom
    ? draft.scheduledDate
    : blocked
      ? null
      : computeAutoRecurrenceDate(draft.recurrence, graph, deduped, today);
  return {
    ...draft,
    blockedByIds: deduped,
    scheduledDate: nextScheduledDate,
    alreadyDoneToday: blocked ? false : draft.alreadyDoneToday,
    initialCompletionNote: blocked ? "" : draft.initialCompletionNote,
  };
}

export function setDraftUnlockDate(
  draft: CaptureDraft,
  unlockDate: IsoDate | null,
  context: CaptureContext,
): CaptureDraft {
  const normalizedDate = unlockDate !== null && unlockDate.trim() !== "" ? unlockDate.trim() : null;
  if (normalizedDate !== null) {
    return !draft.turnManuallyOverridden
      ? { ...draft, unlockDate: normalizedDate, ballInCourt: "none", turnAutoSwitchedByDate: true }
      : { ...draft, unlockDate: normalizedDate };
  }
  if (draft.turnAutoSwitchedByDate) {
    return {
      ...draft,
      unlockDate: null,
      ballInCourt: getDefaultTurnForContext(context, draft.entityType),
      turnAutoSwitchedByDate: false,
    };
  }
  return { ...draft, unlockDate: null };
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
  if (nextType === draft.entityType) return draft;
  if (
    draft.entityType === "task" &&
    nextType === "gate" &&
    draft.scheduledDate !== null &&
    draft.unlockDate === null
  ) {
    return setDraftUnlockDate({ ...draft, entityType: "gate" }, draft.scheduledDate, context);
  }
  return { ...draft, entityType: nextType };
}

export function switchDraftFulfillsToPrerequisite(
  draft: CaptureDraft,
  graph: CasaOpsGraph,
): { readonly draft: CaptureDraft; readonly removedBlockedByTitle: string | null } {
  const deliverableId = draft.fulfillsDeliverableId;
  if (deliverableId === null) return { draft, removedBlockedByTitle: null };
  const wasBlockedByDeliverable = draft.blockedByIds.includes(deliverableId);
  return {
    draft: {
      ...draft,
      fulfillsDeliverableId: null,
      prerequisiteForDeliverableId: deliverableId,
      blockedByIds: wasBlockedByDeliverable
        ? draft.blockedByIds.filter((id) => id !== deliverableId)
        : draft.blockedByIds,
      fulfillsGuardrailDismissed: false,
    },
    removedBlockedByTitle: wasBlockedByDeliverable
      ? (getEntityTitle(graph, deliverableId) ?? "Deliverable")
      : null,
  };
}

function retainUnlessRemoved(
  id: EntityId | null,
  kind: InheritedContextKeyKind,
  removedSet: ReadonlySet<string>,
): EntityId | null {
  return id !== null && !removedSet.has(makeInheritedKey(kind, id)) ? id : null;
}

export function resetDraftForAddAnother(
  current: CaptureDraft,
  context: CaptureContext,
  graph: CasaOpsGraph,
  today?: IsoDate,
): CaptureDraft {
  const base = createInitialCaptureDraft(
    { ...context, initialEntityType: current.entityType },
    graph,
    today,
  );
  const removedSet = new Set(current.removedInheritedKeys);
  const keepList = (ids: readonly EntityId[], kind: InheritedContextKeyKind) =>
    ids.filter((id) => !removedSet.has(makeInheritedKey(kind, id)));

  return {
    ...base,
    title: "",
    scheduledDate: retainUnlessRemoved(base.scheduledDate, "scheduledDate", removedSet),
    spaceIds: keepList(base.spaceIds, "space"),
    fixtureIds: keepList(base.fixtureIds, "fixture"),
    bundleIds: keepList(base.bundleIds, "bundle"),
    contactIds: keepList(base.contactIds, "contact"),
    fulfillsDeliverableId: retainUnlessRemoved(base.fulfillsDeliverableId, "fulfills", removedSet),
    advancesGateId: retainUnlessRemoved(base.advancesGateId, "advances", removedSet),
    parentTaskId: retainUnlessRemoved(base.parentTaskId, "parentTask", removedSet),
    parentGateId: retainUnlessRemoved(base.parentGateId, "parentGate", removedSet),
    sourceTaskId: retainUnlessRemoved(base.sourceTaskId, "sourceTask", removedSet),
    alreadyDoneToday: false,
    initialCompletionNote: "",
    removedInheritedKeys: [...current.removedInheritedKeys],
  };
}

export function isCaptureDraftDirty(draft: CaptureDraft, baseline: CaptureDraft): boolean {
  if (
    draft.title.trim() !== baseline.title.trim() ||
    draft.description.trim() !== baseline.description.trim() ||
    draft.roleOrTrade.trim() !== baseline.roleOrTrade.trim() ||
    draft.phone.trim() !== baseline.phone.trim() ||
    draft.email.trim() !== baseline.email.trim() ||
    draft.initialCompletionNote.trim() !== baseline.initialCompletionNote.trim()
  ) {
    return true;
  }
  if (draft.pendingContacts.length > 0) return true;
  if (
    draft.priority !== baseline.priority ||
    draft.executionType !== baseline.executionType ||
    draft.ballInCourt !== baseline.ballInCourt ||
    draft.turnManuallyOverridden !== baseline.turnManuallyOverridden ||
    draft.unlockDate !== baseline.unlockDate ||
    draft.followUpDate !== baseline.followUpDate ||
    draft.scheduledDate !== baseline.scheduledDate ||
    draft.alreadyDoneToday !== baseline.alreadyDoneToday ||
    !sameRecurrence(draft.recurrence, baseline.recurrence) ||
    draft.fulfillsDeliverableId !== baseline.fulfillsDeliverableId ||
    draft.prerequisiteForDeliverableId !== baseline.prerequisiteForDeliverableId ||
    draft.advancesGateId !== baseline.advancesGateId ||
    draft.parentTaskId !== baseline.parentTaskId ||
    draft.parentGateId !== baseline.parentGateId ||
    draft.sourceTaskId !== baseline.sourceTaskId
  ) {
    return true;
  }
  return (
    !sameIdSet(draft.spaceIds, baseline.spaceIds) ||
    !sameIdSet(draft.fixtureIds, baseline.fixtureIds) ||
    !sameIdSet(draft.bundleIds, baseline.bundleIds) ||
    !sameIdSet(draft.contactIds, baseline.contactIds) ||
    !sameIdSet(draft.blockedByIds, baseline.blockedByIds)
  );
}

function formatDetachedEntityLabel(
  roleLabel: string,
  entityId: EntityId,
  previousGraph?: CasaOpsGraph,
): string {
  const prevTitle = previousGraph !== undefined ? getEntityTitle(previousGraph, entityId) : null;
  return prevTitle !== null && prevTitle.trim() !== ""
    ? `${roleLabel} "${prevTitle.trim()}"`
    : `${roleLabel} (${entityId})`;
}

export function reconcileCaptureDraftWithGraph(
  draft: CaptureDraft,
  graph: CasaOpsGraph,
  previousGraph?: CasaOpsGraph,
): { readonly draft: CaptureDraft; readonly detachedLabels: readonly string[] } {
  const detachedLabels: string[] = [];
  let changed = false;

  const filterIds = (
    ids: readonly EntityId[],
    exists: (id: EntityId) => boolean,
    label: string,
  ): readonly EntityId[] =>
    ids.filter((id) => {
      if (exists(id)) return true;
      changed = true;
      detachedLabels.push(formatDetachedEntityLabel(label, id, previousGraph));
      return false;
    });

  const checkSingle = (
    id: EntityId | null,
    exists: (v: EntityId) => boolean,
    label: string,
    suppressLabelIfMatches?: EntityId | null,
  ): EntityId | null => {
    if (id === null || exists(id)) return id;
    changed = true;
    if (id !== suppressLabelIfMatches) {
      detachedLabels.push(formatDetachedEntityLabel(label, id, previousGraph));
    }
    return null;
  };

  const nextSpaceIds = filterIds(
    draft.spaceIds,
    (id) => getOwnRecordValue(graph.spaces, id) !== undefined,
    "Location",
  );
  const nextFixtureIds = filterIds(
    draft.fixtureIds,
    (id) => getOwnRecordValue(graph.fixtures, id) !== undefined,
    "Fixture",
  );
  const nextBundleIds = filterIds(
    draft.bundleIds,
    (id) => getOwnRecordValue(graph.bundles, id) !== undefined,
    "Bundle",
  );
  const nextContactIds = filterIds(
    draft.contactIds,
    (id) => getOwnRecordValue(graph.contacts, id) !== undefined,
    "Contact",
  );
  const nextBlockedByIds = filterIds(
    draft.blockedByIds,
    (id) => {
      const lookup = getEntity(graph, id);
      return lookup !== null && isBlockableType(lookup.type);
    },
    "Blocker",
  );

  const hasDeliverable = (id: EntityId) => getOwnRecordValue(graph.deliverables, id) !== undefined;
  const hasGate = (id: EntityId) => getOwnRecordValue(graph.gates, id) !== undefined;
  const hasTask = (id: EntityId) => getOwnRecordValue(graph.tasks, id) !== undefined;

  const nextFulfillsDeliverableId = checkSingle(
    draft.fulfillsDeliverableId,
    hasDeliverable,
    "Delivers",
  );
  const nextPrerequisiteForDeliverableId = checkSingle(
    draft.prerequisiteForDeliverableId,
    hasDeliverable,
    "Prerequisite for",
  );
  const nextAdvancesGateId = checkSingle(draft.advancesGateId, hasGate, "Pushes");
  const detachedGateId = nextAdvancesGateId === null ? draft.advancesGateId : null;
  const nextParentGateId = checkSingle(draft.parentGateId, hasGate, "Part of", detachedGateId);
  const nextParentTaskId = checkSingle(draft.parentTaskId, hasTask, "Part of");
  const detachedParentTaskId = nextParentTaskId === null ? draft.parentTaskId : null;
  const nextSourceTaskId = checkSingle(
    draft.sourceTaskId,
    hasTask,
    "Linked task",
    detachedParentTaskId,
  );

  if (!changed) return { draft, detachedLabels: [] };

  return {
    draft: {
      ...draft,
      spaceIds: nextSpaceIds,
      fixtureIds: nextFixtureIds,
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
  if (!hasEntityId(graph, base)) return base;
  let suffix = 1;
  while (hasEntityId(graph, `${base}${suffix}`)) suffix += 1;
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
  const labelOverrides: Record<EntityId, string> = { [draftEntityId]: displayLabel };
  const previewCtx: MutationContext = { now, nextId: () => draftEntityId };

  let previewGraph = graph;

  if (draft.entityType === "task") {
    const parentTask =
      draft.recurrence === null && draft.parentTaskId !== null
        ? getOwnRecordValue(graph.tasks, draft.parentTaskId)
        : undefined;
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
        recurrence: draft.recurrence,
      },
      previewCtx,
    );
    if (created.ok) {
      previewGraph = created.value.graph;
      if (draft.recurrence === null) {
        if (draft.fulfillsDeliverableId !== null) {
          const res = addFulfills(previewGraph, draftEntityId, draft.fulfillsDeliverableId);
          if (res.ok) previewGraph = res.value.graph;
        }
        if (draft.prerequisiteForDeliverableId !== null) {
          const res = addDependency(
            previewGraph,
            draft.prerequisiteForDeliverableId,
            draftEntityId,
          );
          if (res.ok) previewGraph = res.value.graph;
        }
        if (draft.advancesGateId !== null) {
          const res = addAdvances(previewGraph, draftEntityId, draft.advancesGateId);
          if (res.ok) previewGraph = res.value.graph;
        }
      }
    }
  } else if (draft.entityType === "deliverable") {
    const created = createDeliverable(
      previewGraph,
      { id: draftEntityId, title: displayLabel, priority: draft.priority ?? "P2" },
      previewCtx,
    );
    if (created.ok) previewGraph = created.value.graph;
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
    if (created.ok) previewGraph = created.value.graph;
  }

  return { previewGraph, draftEntityId, labelOverrides };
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

function applyGraphSteps(
  startGraph: CasaOpsGraph,
  steps: readonly ((g: CasaOpsGraph) => Result<{ readonly graph: CasaOpsGraph }, DomainError>)[],
): Result<CasaOpsGraph, DomainError> {
  let working = startGraph;
  for (const step of steps) {
    const res = step(working);
    if (!res.ok) return res;
    working = res.value.graph;
  }
  return ok(working);
}

function edgeSteps(
  ids: readonly EntityId[],
  linker: (g: CasaOpsGraph, id: EntityId) => Result<{ readonly graph: CasaOpsGraph }, DomainError>,
): readonly ((g: CasaOpsGraph) => Result<{ readonly graph: CasaOpsGraph }, DomainError>)[] {
  return uniqueIds(ids).map((id) => (g: CasaOpsGraph) => linker(g, id));
}

export function buildDoneTodayCaptureInput(
  draft: CaptureDraft,
  extraContactIds: readonly EntityId[] = [],
) {
  const trimmedNote = draft.initialCompletionNote.trim();
  return {
    title: draft.title,
    description: draft.description,
    execution_type: draft.executionType,
    priority: draft.priority ?? ("P2" as const),
    ball_in_court: (draft.ballInCourt === "external" ? "external" : "me") as TaskBallInCourt,
    follow_up_date: draft.followUpDate,
    ...(trimmedNote !== "" ? { completion_note: trimmedNote } : {}),
    space_ids: uniqueIds(draft.spaceIds),
    fixture_ids: uniqueIds(draft.fixtureIds),
    bundle_ids: uniqueIds(draft.bundleIds),
    contact_ids: uniqueIds([...draft.contactIds, ...extraContactIds]),
    depends_on_ids: uniqueIds(draft.blockedByIds),
  };
}

export function applyQuickCaptureDraft(
  graph: CasaOpsGraph,
  draft: CaptureDraft,
  ctx: MutationContext,
  today: IsoDate,
): Result<QuickCaptureCommitOutput, DomainError> {
  const todayValidation = validateIsoDate(today);
  if (!todayValidation.ok) return todayValidation;

  let workingGraph = graph;
  const createdContactIds: EntityId[] = [];
  const createdContactNames: string[] = [];

  if (draft.entityType === "task" || draft.entityType === "gate") {
    for (const pending of draft.pendingContacts) {
      const contactRes = createContact(workingGraph, pending, ctx);
      if (!contactRes.ok) return contactRes;
      workingGraph = contactRes.value.graph;
      createdContactIds.push(contactRes.value.entity.id);
      createdContactNames.push(contactRes.value.entity.name);
    }
  }
  const singleNewContactName =
    createdContactIds.length === 1 ? (createdContactNames[0] ?? null) : null;

  if (draft.entityType === "task") {
    const allContactIds = uniqueIds([...draft.contactIds, ...createdContactIds]);
    if (
      draft.recurrence !== null &&
      draft.alreadyDoneToday &&
      !hasUnresolvedBlocker(workingGraph, draft.blockedByIds)
    ) {
      const doneRes = createRecurringTaskWithInitialCompletion(
        workingGraph,
        {
          ...buildDoneTodayCaptureInput(draft, createdContactIds),
          recurrence: draft.recurrence,
          today,
        },
        ctx,
      );
      if (!doneRes.ok) return doneRes;
      return ok({
        graph: doneRes.value.graph,
        createdId: doneRes.value.task.id,
        entityType: "task",
        createdTitle: doneRes.value.task.title,
        createdContactIds,
        singleNewContactName,
      });
    }

    const taskRes = createTask(
      workingGraph,
      {
        title: draft.title,
        description: draft.description,
        parent_id: draft.recurrence !== null ? null : draft.parentTaskId,
        execution_type: draft.executionType,
        status: "todo",
        priority: draft.priority ?? "P2",
        ball_in_court: draft.ballInCourt === "external" ? "external" : "me",
        follow_up_date: draft.followUpDate,
        scheduled_date: draft.scheduledDate,
        recurrence: draft.recurrence,
      },
      ctx,
    );
    if (!taskRes.ok) return taskRes;
    const createdId = taskRes.value.entity.id;

    const fulfillsId = draft.recurrence === null ? draft.fulfillsDeliverableId : null;
    const prereqId = draft.recurrence === null ? draft.prerequisiteForDeliverableId : null;
    const advancesId = draft.recurrence === null ? draft.advancesGateId : null;
    const steps = [
      ...edgeSteps(draft.spaceIds, (g, id) => addInSpace(g, createdId, id)),
      ...edgeSteps(draft.bundleIds, (g, id) => addInBundle(g, createdId, id)),
      ...edgeSteps(allContactIds, (g, id) => addHasContact(g, createdId, id, null)),
      ...(fulfillsId !== null ? [(g: CasaOpsGraph) => addFulfills(g, createdId, fulfillsId)] : []),
      ...(prereqId !== null ? [(g: CasaOpsGraph) => addDependency(g, prereqId, createdId)] : []),
      ...(advancesId !== null ? [(g: CasaOpsGraph) => addAdvances(g, createdId, advancesId)] : []),
      ...(draft.fulfillsDeliverableId === null || draft.recurrence !== null
        ? edgeSteps(draft.fixtureIds, (g, id) => addTargets(g, createdId, id))
        : []),
      ...edgeSteps(draft.blockedByIds, (g, id) => addDependency(g, createdId, id)),
    ];
    const wired = applyGraphSteps(taskRes.value.graph, steps);
    if (!wired.ok) return wired;

    return ok({
      graph: wired.value,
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
    if (!deliverableRes.ok) return deliverableRes;
    const createdId = deliverableRes.value.entity.id;
    const wired = applyGraphSteps(deliverableRes.value.graph, [
      ...edgeSteps(draft.spaceIds, (g, id) => addInSpace(g, createdId, id)),
      ...edgeSteps(draft.bundleIds, (g, id) => addInBundle(g, createdId, id)),
      ...edgeSteps(draft.blockedByIds, (g, id) => addDependency(g, createdId, id)),
    ]);
    if (!wired.ok) return wired;
    return ok({
      graph: wired.value,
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
    if (!gateRes.ok) return gateRes;
    const createdId = gateRes.value.entity.id;
    const wired = applyGraphSteps(gateRes.value.graph, [
      ...edgeSteps([...draft.contactIds, ...createdContactIds], (g, id) =>
        addHasContact(g, createdId, id, null),
      ),
      ...edgeSteps(draft.blockedByIds, (g, id) => addDependency(g, createdId, id)),
    ]);
    if (!wired.ok) return wired;
    return ok({
      graph: wired.value,
      createdId,
      entityType: "gate",
      createdTitle: gateRes.value.entity.title,
      createdContactIds,
      singleNewContactName,
    });
  }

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
  if (!contactRes.ok) return contactRes;
  const createdId = contactRes.value.entity.id;
  const gateTargetId = draft.advancesGateId ?? draft.parentGateId;
  const directTargetIds = [
    ...(draft.sourceTaskId !== null ? [draft.sourceTaskId] : []),
    ...(gateTargetId !== null ? [gateTargetId] : []),
  ];
  const wired = applyGraphSteps(contactRes.value.graph, [
    ...edgeSteps(directTargetIds, (g, id) => addHasContact(g, id, createdId, null)),
    ...edgeSteps(draft.bundleIds, (g, id) => addHasContact(g, id, createdId, "candidate")),
  ]);
  if (!wired.ok) return wired;

  return ok({
    graph: wired.value,
    createdId,
    entityType: "contact",
    createdTitle: contactRes.value.entity.name,
    createdContactIds: [],
    singleNewContactName: null,
  });
}

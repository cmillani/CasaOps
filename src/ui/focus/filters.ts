import {
  type ActionableSortMode,
  type CasaOpsGraph,
  compareIds,
  compareStringsDeterministic,
  type DeferredQueueEntry,
  type DerivedBlockableBase,
  type DerivedGraphState,
  type EntityId,
  type ExecutionType,
  getOwnRecordValue,
  type Priority,
  type RootBlockerKind,
  type Space,
  type UpcomingDateEntry,
} from "../../domain";

export const FOCUS_SESSION_STORAGE_KEY = "casaops.ui.focus.v1";

export type ExecutionTypeFilterValue = ExecutionType | "tbd";
export type RootBlockerCategoryFilter = "external" | "internal" | "deferred" | "date";

export interface DoNowFilterState {
  readonly executionTypes: readonly ExecutionTypeFilterValue[];
  readonly spaceIds: readonly EntityId[];
  readonly bundleIds: readonly EntityId[];
  readonly contactIds: readonly EntityId[];
  readonly priorities: readonly Priority[];
  readonly highImpactOnly: boolean;
  readonly sortMode: ActionableSortMode;
}

export interface WaitingFilterState {
  readonly contactIds: readonly EntityId[];
  readonly spaceIds: readonly EntityId[];
  readonly bundleIds: readonly EntityId[];
  readonly priorities: readonly Priority[];
}

export interface BlockedFilterState {
  readonly hideDateOnlyWaits: boolean;
  readonly rootBlockerCategories: readonly RootBlockerCategoryFilter[];
  readonly spaceIds: readonly EntityId[];
  readonly bundleIds: readonly EntityId[];
  readonly contactIds: readonly EntityId[];
  readonly priorities: readonly Priority[];
}

export interface FocusUiSessionState {
  readonly doNow: DoNowFilterState;
  readonly waiting: WaitingFilterState;
  readonly blocked: BlockedFilterState;
  readonly stripCollapsed: {
    readonly ready?: boolean;
    readonly needsNextAction?: boolean;
    readonly review?: boolean;
  };
  readonly expandedStrips: {
    readonly ready: boolean;
    readonly needsNextAction: boolean;
    readonly review: boolean;
  };
  readonly sectionOverrides: {
    readonly upcoming?: boolean;
    readonly passiveWatch?: boolean;
    readonly deferred?: boolean;
  };
}

export interface SpaceTreeOption {
  readonly id: EntityId;
  readonly title: string;
  readonly depth: number;
}

export const DEFAULT_FOCUS_SESSION_STATE: FocusUiSessionState = {
  doNow: {
    executionTypes: [],
    spaceIds: [],
    bundleIds: [],
    contactIds: [],
    priorities: [],
    highImpactOnly: false,
    sortMode: "priority_first",
  },
  waiting: {
    contactIds: [],
    spaceIds: [],
    bundleIds: [],
    priorities: [],
  },
  blocked: {
    hideDateOnlyWaits: false,
    rootBlockerCategories: [],
    spaceIds: [],
    bundleIds: [],
    contactIds: [],
    priorities: [],
  },
  stripCollapsed: {},
  expandedStrips: {
    ready: false,
    needsNextAction: false,
    review: false,
  },
  sectionOverrides: {},
};

const VALID_EXECUTION_TYPES = new Set<string>([
  "diy",
  "outreach",
  "purchase",
  "vendor",
  "coordination",
  "discovery",
  "tbd",
]);
const VALID_ROOT_BLOCKER_CATEGORIES = new Set<string>(["external", "internal", "deferred", "date"]);
const VALID_PRIORITIES = new Set<string>(["P0", "P1", "P2", "P3"]);

export function countActiveFilters(
  state: DoNowFilterState | WaitingFilterState | BlockedFilterState,
): number {
  let count =
    state.spaceIds.length +
    state.bundleIds.length +
    state.contactIds.length +
    state.priorities.length;

  if ("executionTypes" in state) {
    count += state.executionTypes.length + (state.highImpactOnly ? 1 : 0);
  }
  if ("hideDateOnlyWaits" in state) {
    count += (state.hideDateOnlyWaits ? 1 : 0) + state.rootBlockerCategories.length;
  }
  return count;
}

export function clearDoNowFilters(state: DoNowFilterState): DoNowFilterState {
  return {
    ...DEFAULT_FOCUS_SESSION_STATE.doNow,
    sortMode: state.sortMode,
  };
}

export function clearWaitingFilters(): WaitingFilterState {
  return { ...DEFAULT_FOCUS_SESSION_STATE.waiting };
}

export function clearBlockedFilters(): BlockedFilterState {
  return { ...DEFAULT_FOCUS_SESSION_STATE.blocked };
}

function pruneIdList(
  ids: readonly EntityId[],
  record: Readonly<Record<EntityId, unknown>>,
): readonly EntityId[] {
  const next = ids.filter((id) => getOwnRecordValue(record, id) !== undefined);
  return next.length === ids.length ? ids : next;
}

export function pruneFocusFilters(
  state: FocusUiSessionState,
  graph: CasaOpsGraph,
): FocusUiSessionState {
  const doNowSpaceIds = pruneIdList(state.doNow.spaceIds, graph.spaces);
  const doNowBundleIds = pruneIdList(state.doNow.bundleIds, graph.bundles);
  const doNowContactIds = pruneIdList(state.doNow.contactIds, graph.contacts);

  const waitingSpaceIds = pruneIdList(state.waiting.spaceIds, graph.spaces);
  const waitingBundleIds = pruneIdList(state.waiting.bundleIds, graph.bundles);
  const waitingContactIds = pruneIdList(state.waiting.contactIds, graph.contacts);

  const blockedSpaceIds = pruneIdList(state.blocked.spaceIds, graph.spaces);
  const blockedBundleIds = pruneIdList(state.blocked.bundleIds, graph.bundles);
  const blockedContactIds = pruneIdList(state.blocked.contactIds, graph.contacts);

  const doNowChanged =
    doNowSpaceIds !== state.doNow.spaceIds ||
    doNowBundleIds !== state.doNow.bundleIds ||
    doNowContactIds !== state.doNow.contactIds;
  const waitingChanged =
    waitingSpaceIds !== state.waiting.spaceIds ||
    waitingBundleIds !== state.waiting.bundleIds ||
    waitingContactIds !== state.waiting.contactIds;
  const blockedChanged =
    blockedSpaceIds !== state.blocked.spaceIds ||
    blockedBundleIds !== state.blocked.bundleIds ||
    blockedContactIds !== state.blocked.contactIds;

  if (!doNowChanged && !waitingChanged && !blockedChanged) {
    return state;
  }

  return {
    ...state,
    doNow: doNowChanged
      ? {
          ...state.doNow,
          spaceIds: doNowSpaceIds,
          bundleIds: doNowBundleIds,
          contactIds: doNowContactIds,
        }
      : state.doNow,
    waiting: waitingChanged
      ? {
          ...state.waiting,
          spaceIds: waitingSpaceIds,
          bundleIds: waitingBundleIds,
          contactIds: waitingContactIds,
        }
      : state.waiting,
    blocked: blockedChanged
      ? {
          ...state.blocked,
          spaceIds: blockedSpaceIds,
          bundleIds: blockedBundleIds,
          contactIds: blockedContactIds,
        }
      : state.blocked,
  };
}

function compareSpaces(a: Space, b: Space): number {
  const titleCmp = compareStringsDeterministic(a.title, b.title);
  return titleCmp !== 0 ? titleCmp : compareIds(a.id, b.id);
}

export function buildSpaceTreeOptions(graph: CasaOpsGraph): readonly SpaceTreeOption[] {
  const allSpaces = Object.values(graph.spaces);
  const childrenByParent = new Map<EntityId | null, Space[]>();

  for (const space of allSpaces) {
    const parentKey =
      space.parent_id !== null && getOwnRecordValue(graph.spaces, space.parent_id) !== undefined
        ? space.parent_id
        : null;
    const list = childrenByParent.get(parentKey);
    if (list !== undefined) {
      list.push(space);
    } else {
      childrenByParent.set(parentKey, [space]);
    }
  }

  for (const list of childrenByParent.values()) {
    list.sort(compareSpaces);
  }

  const options: SpaceTreeOption[] = [];
  const visited = new Set<EntityId>();

  const visit = (space: Space, depth: number) => {
    if (visited.has(space.id)) {
      return;
    }
    visited.add(space.id);
    options.push({ id: space.id, title: space.title, depth });
    const children = childrenByParent.get(space.id);
    if (children !== undefined) {
      for (const child of children) {
        visit(child, depth + 1);
      }
    }
  };

  for (const root of childrenByParent.get(null) ?? []) {
    visit(root, 0);
  }

  // Fallback for any disconnected cycle in malformed graphs
  if (visited.size < allSpaces.length) {
    const remaining = allSpaces.filter((space) => !visited.has(space.id)).sort(compareSpaces);
    for (const space of remaining) {
      visit(space, 0);
    }
  }

  return options;
}

function expandSpaceIds(spaceIds: readonly EntityId[], graph: CasaOpsGraph): Set<EntityId> {
  const expanded = new Set<EntityId>(spaceIds);
  if (expanded.size === 0) {
    return expanded;
  }

  const childrenByParent = new Map<EntityId, EntityId[]>();
  for (const space of Object.values(graph.spaces)) {
    if (space.parent_id !== null) {
      const list = childrenByParent.get(space.parent_id);
      if (list !== undefined) {
        list.push(space.id);
      } else {
        childrenByParent.set(space.parent_id, [space.id]);
      }
    }
  }

  const queue: EntityId[] = [...expanded];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      continue;
    }
    const children = childrenByParent.get(current);
    if (children !== undefined) {
      for (const childId of children) {
        if (!expanded.has(childId)) {
          expanded.add(childId);
          queue.push(childId);
        }
      }
    }
  }

  return expanded;
}

function getDerivedBlockable(
  entityId: EntityId,
  derived: DerivedGraphState,
): DerivedBlockableBase | undefined {
  return (
    getOwnRecordValue(derived.tasks, entityId) ??
    getOwnRecordValue(derived.gates, entityId) ??
    getOwnRecordValue(derived.deliverables, entityId)
  );
}

function matchesSpaceSet(
  entityId: EntityId,
  expandedSpaces: ReadonlySet<EntityId>,
  graph: CasaOpsGraph,
  visited: Set<EntityId> = new Set(),
): boolean {
  if (visited.has(entityId)) {
    return false;
  }
  visited.add(entityId);

  const deliverable = getOwnRecordValue(graph.deliverables, entityId);
  if (deliverable !== undefined) {
    return graph.edges.in_space.some(
      (edge) => edge.entity_id === entityId && expandedSpaces.has(edge.space_id),
    );
  }

  const task = getOwnRecordValue(graph.tasks, entityId);
  if (task !== undefined) {
    if (
      graph.edges.in_space.some(
        (edge) => edge.entity_id === entityId && expandedSpaces.has(edge.space_id),
      )
    ) {
      return true;
    }

    // Walk ancestor Task chain for inherited IN_SPACE
    const seenAncestors = new Set<EntityId>([entityId]);
    let parentId = task.parent_id;
    while (parentId !== null && !seenAncestors.has(parentId)) {
      seenAncestors.add(parentId);
      if (
        graph.edges.in_space.some(
          (edge) => edge.entity_id === parentId && expandedSpaces.has(edge.space_id),
        )
      ) {
        return true;
      }
      parentId = getOwnRecordValue(graph.tasks, parentId)?.parent_id ?? null;
    }

    // Check non-canceled fulfilled Deliverables
    for (const edge of graph.edges.fulfills) {
      if (edge.task_id !== entityId) {
        continue;
      }
      const fulfilled = getOwnRecordValue(graph.deliverables, edge.deliverable_id);
      if (fulfilled !== undefined && fulfilled.status !== "canceled") {
        if (matchesSpaceSet(fulfilled.id, expandedSpaces, graph, visited)) {
          return true;
        }
      }
    }
    return false;
  }

  const gate = getOwnRecordValue(graph.gates, entityId);
  if (gate !== undefined) {
    for (const depEdge of graph.edges.depends_on) {
      if (depEdge.to_id === entityId) {
        if (matchesSpaceSet(depEdge.from_id, expandedSpaces, graph, visited)) {
          return true;
        }
      }
    }
    for (const advEdge of graph.edges.advances) {
      if (advEdge.gate_id === entityId) {
        if (matchesSpaceSet(advEdge.task_id, expandedSpaces, graph, visited)) {
          return true;
        }
      }
    }
    return false;
  }

  return false;
}

function matchesBundleSet(
  entityId: EntityId,
  bundleSet: ReadonlySet<EntityId>,
  graph: CasaOpsGraph,
  visited: Set<EntityId> = new Set(),
): boolean {
  if (visited.has(entityId)) {
    return false;
  }
  visited.add(entityId);

  const deliverable = getOwnRecordValue(graph.deliverables, entityId);
  if (deliverable !== undefined) {
    return graph.edges.in_bundle.some(
      (edge) => edge.entity_id === entityId && bundleSet.has(edge.bundle_id),
    );
  }

  const task = getOwnRecordValue(graph.tasks, entityId);
  if (task !== undefined) {
    if (
      graph.edges.in_bundle.some(
        (edge) => edge.entity_id === entityId && bundleSet.has(edge.bundle_id),
      )
    ) {
      return true;
    }
    for (const edge of graph.edges.fulfills) {
      if (edge.task_id !== entityId) {
        continue;
      }
      const fulfilled = getOwnRecordValue(graph.deliverables, edge.deliverable_id);
      if (fulfilled !== undefined && fulfilled.status !== "canceled") {
        if (matchesBundleSet(fulfilled.id, bundleSet, graph, visited)) {
          return true;
        }
      }
    }
    return false;
  }

  const gate = getOwnRecordValue(graph.gates, entityId);
  if (gate !== undefined) {
    for (const depEdge of graph.edges.depends_on) {
      if (depEdge.to_id === entityId) {
        if (matchesBundleSet(depEdge.from_id, bundleSet, graph, visited)) {
          return true;
        }
      }
    }
    return false;
  }

  return false;
}

function matchesContactSet(
  entityId: EntityId,
  contactSet: ReadonlySet<EntityId>,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): boolean {
  const gate = getOwnRecordValue(graph.gates, entityId);
  if (gate !== undefined) {
    return graph.edges.has_contact.some(
      (edge) =>
        edge.entity_id === entityId && edge.role !== "rejected" && contactSet.has(edge.contact_id),
    );
  }

  const task = getOwnRecordValue(graph.tasks, entityId);
  if (task !== undefined) {
    const fallback = getOwnRecordValue(derived.task_contact_fallbacks, entityId);
    if (fallback === undefined || fallback.kind === "none") {
      return false;
    }
    if (fallback.kind === "inherited_single_candidate") {
      return contactSet.has(fallback.contact_id);
    }
    return fallback.contact_ids.some((contactId) => contactSet.has(contactId));
  }

  const deliverable = getOwnRecordValue(graph.deliverables, entityId);
  if (deliverable !== undefined) {
    const bundleIds = graph.edges.in_bundle
      .filter((edge) => edge.entity_id === entityId)
      .map((edge) => edge.bundle_id);
    if (bundleIds.length === 0) {
      return false;
    }
    const bundleIdSet = new Set(bundleIds);
    return graph.edges.has_contact.some(
      (edge) =>
        bundleIdSet.has(edge.entity_id) &&
        edge.role !== "rejected" &&
        contactSet.has(edge.contact_id),
    );
  }

  return false;
}

function matchesCommonDimensions(
  entityId: EntityId,
  expandedSpaces: ReadonlySet<EntityId>,
  bundleSet: ReadonlySet<EntityId>,
  contactSet: ReadonlySet<EntityId>,
  prioritySet: ReadonlySet<Priority>,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): boolean {
  if (expandedSpaces.size > 0 && !matchesSpaceSet(entityId, expandedSpaces, graph)) {
    return false;
  }
  if (bundleSet.size > 0 && !matchesBundleSet(entityId, bundleSet, graph)) {
    return false;
  }
  if (contactSet.size > 0 && !matchesContactSet(entityId, contactSet, graph, derived)) {
    return false;
  }
  if (prioritySet.size > 0) {
    const derivedNode = getDerivedBlockable(entityId, derived);
    if (derivedNode === undefined || !prioritySet.has(derivedNode.effective_priority)) {
      return false;
    }
  }
  return true;
}

function mapRootBlockerCategory(kind: RootBlockerKind): RootBlockerCategoryFilter {
  switch (kind) {
    case "gate":
    case "external_task":
      return "external";
    case "actionable_task":
      return "internal";
    case "deferred_dependency":
      return "deferred";
    case "unlock_date":
      return "date";
  }
}

export function filterDoNowIds(
  ids: readonly EntityId[],
  filter: DoNowFilterState,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): readonly EntityId[] {
  const executionTypeSet = new Set<ExecutionTypeFilterValue>(filter.executionTypes);
  const expandedSpaces = expandSpaceIds(filter.spaceIds, graph);
  const bundleSet = new Set<EntityId>(filter.bundleIds);
  const contactSet = new Set<EntityId>(filter.contactIds);
  const prioritySet = new Set<Priority>(filter.priorities);

  return ids.filter((entityId) => {
    if (executionTypeSet.size > 0) {
      const task = getOwnRecordValue(graph.tasks, entityId);
      if (task === undefined) {
        return false;
      }
      const execValue: ExecutionTypeFilterValue = task.execution_type ?? "tbd";
      if (!executionTypeSet.has(execValue)) {
        return false;
      }
    }

    if (filter.highImpactOnly) {
      const derivedNode = getDerivedBlockable(entityId, derived);
      if (derivedNode === undefined || derivedNode.blast_radius.total < 2) {
        return false;
      }
    }

    return matchesCommonDimensions(
      entityId,
      expandedSpaces,
      bundleSet,
      contactSet,
      prioritySet,
      graph,
      derived,
    );
  });
}

export function filterWaitingIds(
  ids: readonly EntityId[],
  filter: WaitingFilterState,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): readonly EntityId[] {
  const expandedSpaces = expandSpaceIds(filter.spaceIds, graph);
  const bundleSet = new Set<EntityId>(filter.bundleIds);
  const contactSet = new Set<EntityId>(filter.contactIds);
  const prioritySet = new Set<Priority>(filter.priorities);

  return ids.filter((entityId) =>
    matchesCommonDimensions(
      entityId,
      expandedSpaces,
      bundleSet,
      contactSet,
      prioritySet,
      graph,
      derived,
    ),
  );
}

export function filterUpcomingEntries(
  entries: readonly UpcomingDateEntry[],
  filter: WaitingFilterState,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): readonly UpcomingDateEntry[] {
  const expandedSpaces = expandSpaceIds(filter.spaceIds, graph);
  const bundleSet = new Set<EntityId>(filter.bundleIds);
  const contactSet = new Set<EntityId>(filter.contactIds);
  const prioritySet = new Set<Priority>(filter.priorities);

  return entries.filter((entry) =>
    matchesCommonDimensions(
      entry.gate_id,
      expandedSpaces,
      bundleSet,
      contactSet,
      prioritySet,
      graph,
      derived,
    ),
  );
}

export function filterPassiveWatchIds(
  ids: readonly EntityId[],
  filter: WaitingFilterState,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): readonly EntityId[] {
  return filterWaitingIds(ids, filter, graph, derived);
}

export function filterBlockedIds(
  ids: readonly EntityId[],
  filter: BlockedFilterState,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): readonly EntityId[] {
  const expandedSpaces = expandSpaceIds(filter.spaceIds, graph);
  const bundleSet = new Set<EntityId>(filter.bundleIds);
  const contactSet = new Set<EntityId>(filter.contactIds);
  const prioritySet = new Set<Priority>(filter.priorities);
  const categorySet = new Set<RootBlockerCategoryFilter>(filter.rootBlockerCategories);

  return ids.filter((entityId) => {
    const derivedNode = getDerivedBlockable(entityId, derived);
    if (filter.hideDateOnlyWaits && derivedNode?.is_date_only_wait === true) {
      return false;
    }
    if (categorySet.size > 0) {
      if (
        derivedNode === undefined ||
        !derivedNode.root_blockers.some((rb) => categorySet.has(mapRootBlockerCategory(rb.kind)))
      ) {
        return false;
      }
    }

    return matchesCommonDimensions(
      entityId,
      expandedSpaces,
      bundleSet,
      contactSet,
      prioritySet,
      graph,
      derived,
    );
  });
}

export function filterDeferredEntries(
  entries: readonly DeferredQueueEntry[],
  filter: BlockedFilterState,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): readonly DeferredQueueEntry[] {
  const expandedSpaces = expandSpaceIds(filter.spaceIds, graph);
  const bundleSet = new Set<EntityId>(filter.bundleIds);
  const contactSet = new Set<EntityId>(filter.contactIds);
  const prioritySet = new Set<Priority>(filter.priorities);

  return entries.filter((entry) =>
    matchesCommonDimensions(
      entry.entity_id,
      expandedSpaces,
      bundleSet,
      contactSet,
      prioritySet,
      graph,
      derived,
    ),
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeIdArray(value: unknown): readonly EntityId[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<EntityId>();
  const result: EntityId[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim() !== "" && !seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

function sanitizeEnumArray<T extends string>(
  value: unknown,
  allowed: ReadonlySet<string>,
): readonly T[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of value) {
    if (typeof item === "string" && allowed.has(item) && !seen.has(item)) {
      seen.add(item);
      result.push(item as T);
    }
  }
  return result;
}

function sanitizeOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function hydrateFocusSessionState(raw: unknown): FocusUiSessionState {
  if (!isPlainRecord(raw)) {
    return DEFAULT_FOCUS_SESSION_STATE;
  }

  const rawDoNow = isPlainRecord(raw.doNow) ? raw.doNow : {};
  const rawWaiting = isPlainRecord(raw.waiting) ? raw.waiting : {};
  const rawBlocked = isPlainRecord(raw.blocked) ? raw.blocked : {};
  const rawStripCollapsed = isPlainRecord(raw.stripCollapsed) ? raw.stripCollapsed : {};
  const rawExpandedStrips = isPlainRecord(raw.expandedStrips) ? raw.expandedStrips : {};
  const rawSectionOverrides = isPlainRecord(raw.sectionOverrides) ? raw.sectionOverrides : {};

  const sortMode: ActionableSortMode =
    rawDoNow.sortMode === "most_unlocks_first" ? "most_unlocks_first" : "priority_first";

  const stripCollapsed: {
    ready?: boolean;
    needsNextAction?: boolean;
    review?: boolean;
  } = {};
  const readyCollapsed = sanitizeOptionalBoolean(rawStripCollapsed.ready);
  if (readyCollapsed !== undefined) {
    stripCollapsed.ready = readyCollapsed;
  }
  const needsNextActionCollapsed = sanitizeOptionalBoolean(rawStripCollapsed.needsNextAction);
  if (needsNextActionCollapsed !== undefined) {
    stripCollapsed.needsNextAction = needsNextActionCollapsed;
  }
  const reviewCollapsed = sanitizeOptionalBoolean(rawStripCollapsed.review);
  if (reviewCollapsed !== undefined) {
    stripCollapsed.review = reviewCollapsed;
  }

  const sectionOverrides: {
    upcoming?: boolean;
    passiveWatch?: boolean;
    deferred?: boolean;
  } = {};
  const upcomingOverride = sanitizeOptionalBoolean(rawSectionOverrides.upcoming);
  if (upcomingOverride !== undefined) {
    sectionOverrides.upcoming = upcomingOverride;
  }
  const passiveWatchOverride = sanitizeOptionalBoolean(rawSectionOverrides.passiveWatch);
  if (passiveWatchOverride !== undefined) {
    sectionOverrides.passiveWatch = passiveWatchOverride;
  }
  const deferredOverride = sanitizeOptionalBoolean(rawSectionOverrides.deferred);
  if (deferredOverride !== undefined) {
    sectionOverrides.deferred = deferredOverride;
  }

  return {
    doNow: {
      executionTypes: sanitizeEnumArray<ExecutionTypeFilterValue>(
        rawDoNow.executionTypes,
        VALID_EXECUTION_TYPES,
      ),
      spaceIds: sanitizeIdArray(rawDoNow.spaceIds),
      bundleIds: sanitizeIdArray(rawDoNow.bundleIds),
      contactIds: sanitizeIdArray(rawDoNow.contactIds),
      priorities: sanitizeEnumArray<Priority>(rawDoNow.priorities, VALID_PRIORITIES),
      highImpactOnly:
        typeof rawDoNow.highImpactOnly === "boolean" ? rawDoNow.highImpactOnly : false,
      sortMode,
    },
    waiting: {
      contactIds: sanitizeIdArray(rawWaiting.contactIds),
      spaceIds: sanitizeIdArray(rawWaiting.spaceIds),
      bundleIds: sanitizeIdArray(rawWaiting.bundleIds),
      priorities: sanitizeEnumArray<Priority>(rawWaiting.priorities, VALID_PRIORITIES),
    },
    blocked: {
      hideDateOnlyWaits:
        typeof rawBlocked.hideDateOnlyWaits === "boolean" ? rawBlocked.hideDateOnlyWaits : false,
      rootBlockerCategories: sanitizeEnumArray<RootBlockerCategoryFilter>(
        rawBlocked.rootBlockerCategories,
        VALID_ROOT_BLOCKER_CATEGORIES,
      ),
      spaceIds: sanitizeIdArray(rawBlocked.spaceIds),
      bundleIds: sanitizeIdArray(rawBlocked.bundleIds),
      contactIds: sanitizeIdArray(rawBlocked.contactIds),
      priorities: sanitizeEnumArray<Priority>(rawBlocked.priorities, VALID_PRIORITIES),
    },
    stripCollapsed,
    expandedStrips: {
      ready: typeof rawExpandedStrips.ready === "boolean" ? rawExpandedStrips.ready : false,
      needsNextAction:
        typeof rawExpandedStrips.needsNextAction === "boolean"
          ? rawExpandedStrips.needsNextAction
          : false,
      review: typeof rawExpandedStrips.review === "boolean" ? rawExpandedStrips.review : false,
    },
    sectionOverrides,
  };
}

function resolveDefaultSessionStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function loadFocusSessionState(storage?: Storage | null): FocusUiSessionState {
  const target = storage === undefined ? resolveDefaultSessionStorage() : storage;
  if (target === null) {
    return DEFAULT_FOCUS_SESSION_STATE;
  }
  try {
    const raw = target.getItem(FOCUS_SESSION_STORAGE_KEY);
    if (raw === null) {
      return DEFAULT_FOCUS_SESSION_STATE;
    }
    return hydrateFocusSessionState(JSON.parse(raw));
  } catch {
    return DEFAULT_FOCUS_SESSION_STATE;
  }
}

export function saveFocusSessionState(state: FocusUiSessionState, storage?: Storage | null): void {
  const target = storage === undefined ? resolveDefaultSessionStorage() : storage;
  if (target === null) {
    return;
  }
  try {
    target.setItem(FOCUS_SESSION_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or restricted browsing errors
  }
}

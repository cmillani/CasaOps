import {
  type BundleKind,
  type CasaOpsGraph,
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  getOwnRecordValue,
  type Priority,
  type ReferenceSpec,
  type Space,
  type TaskBallInCourt,
} from "../../domain";
import type { ExecutionTypeFilterValue } from "../focus/filters";

export type DeliverableGroupBy = "space" | "status" | "bundle";
export type DeliverableComputedStatusFilter =
  "ready" | "stalled_paused" | "no_delivery_step" | "in_progress" | "blocked" | "paused";
export type TaskStatusFilter = "ready" | "actionable" | "waiting" | "blocked" | "paused";

export interface ExploreUiSessionState {
  readonly spaces: {
    readonly search: string;
  };
  readonly collapsedSpaceIds: readonly EntityId[];
  readonly collapsedGateIds: readonly EntityId[];
  readonly collapsedTaskIds: readonly EntityId[];
  readonly resolvedSectionExpanded: {
    readonly gates: boolean;
    readonly deliverables: boolean;
    readonly tasks: boolean;
  };
  readonly deliverables: {
    readonly groupBy: DeliverableGroupBy;
    readonly search: string;
    readonly spaceIds: readonly EntityId[];
    readonly bundleIds: readonly EntityId[];
    readonly statuses: readonly DeliverableComputedStatusFilter[];
    readonly priorities: readonly Priority[];
  };
  readonly tasks: {
    readonly viewMode: "flat" | "tree";
    readonly search: string;
    readonly statuses: readonly TaskStatusFilter[];
    readonly executionTypes: readonly ExecutionTypeFilterValue[];
    readonly ballInCourt: readonly TaskBallInCourt[];
    readonly spaceIds: readonly EntityId[];
    readonly bundleIds: readonly EntityId[];
    readonly contactIds: readonly EntityId[];
    readonly priorities: readonly Priority[];
  };
  readonly bundles: {
    readonly search: string;
    readonly kinds: readonly BundleKind[];
  };
  readonly contacts: {
    readonly search: string;
    readonly trades: readonly string[];
    readonly overdueOnly: boolean;
    readonly activeOnly: boolean;
  };
}

export const EXPLORE_SESSION_STORAGE_KEY = "casaops.ui.explore.v1";

export const DEFAULT_EXPLORE_SESSION_STATE: ExploreUiSessionState = {
  spaces: {
    search: "",
  },
  collapsedSpaceIds: [],
  collapsedGateIds: [],
  collapsedTaskIds: [],
  resolvedSectionExpanded: {
    gates: false,
    deliverables: false,
    tasks: false,
  },
  deliverables: {
    groupBy: "space",
    search: "",
    spaceIds: [],
    bundleIds: [],
    statuses: [],
    priorities: [],
  },
  tasks: {
    viewMode: "flat",
    search: "",
    statuses: [],
    executionTypes: [],
    ballInCourt: [],
    spaceIds: [],
    bundleIds: [],
    contactIds: [],
    priorities: [],
  },
  bundles: {
    search: "",
    kinds: [],
  },
  contacts: {
    search: "",
    trades: [],
    overdueOnly: false,
    activeOnly: false,
  },
};

const VALID_DELIVERABLE_GROUP_BY = new Set<string>(["space", "status", "bundle"]);
const VALID_DELIVERABLE_STATUSES = new Set<string>([
  "ready",
  "stalled_paused",
  "no_delivery_step",
  "in_progress",
  "blocked",
  "paused",
]);
const VALID_TASK_STATUSES = new Set<string>([
  "ready",
  "actionable",
  "waiting",
  "blocked",
  "paused",
]);
const VALID_EXECUTION_TYPES = new Set<string>([
  "diy",
  "outreach",
  "purchase",
  "vendor",
  "coordination",
  "discovery",
  "tbd",
]);
const VALID_TASK_BALL_IN_COURT = new Set<string>(["me", "external"]);
const VALID_PRIORITIES = new Set<string>(["P0", "P1", "P2", "P3"]);
const VALID_BUNDLE_KINDS = new Set<string>(["vendor_quote", "work_window", "purchase_batch"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function sanitizeBoolean(value: unknown): boolean {
  return typeof value === "boolean" ? value : false;
}

function sanitizeStringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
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

function hydrateExploreSessionState(raw: unknown): ExploreUiSessionState {
  if (!isPlainRecord(raw)) {
    return DEFAULT_EXPLORE_SESSION_STATE;
  }

  const rawSpaces = isPlainRecord(raw.spaces) ? raw.spaces : {};
  const rawResolved = isPlainRecord(raw.resolvedSectionExpanded) ? raw.resolvedSectionExpanded : {};
  const rawDeliverables = isPlainRecord(raw.deliverables) ? raw.deliverables : {};
  const rawTasks = isPlainRecord(raw.tasks) ? raw.tasks : {};
  const rawBundles = isPlainRecord(raw.bundles) ? raw.bundles : {};
  const rawContacts = isPlainRecord(raw.contacts) ? raw.contacts : {};

  const groupBy: DeliverableGroupBy =
    typeof rawDeliverables.groupBy === "string" &&
    VALID_DELIVERABLE_GROUP_BY.has(rawDeliverables.groupBy)
      ? (rawDeliverables.groupBy as DeliverableGroupBy)
      : "space";

  const viewMode: "flat" | "tree" = rawTasks.viewMode === "tree" ? "tree" : "flat";

  return {
    spaces: {
      search: sanitizeString(rawSpaces.search),
    },
    collapsedSpaceIds: sanitizeStringArray(raw.collapsedSpaceIds),
    collapsedGateIds: sanitizeStringArray(raw.collapsedGateIds),
    collapsedTaskIds: sanitizeStringArray(raw.collapsedTaskIds),
    resolvedSectionExpanded: {
      gates: sanitizeBoolean(rawResolved.gates),
      deliverables: sanitizeBoolean(rawResolved.deliverables),
      tasks: sanitizeBoolean(rawResolved.tasks),
    },
    deliverables: {
      groupBy,
      search: sanitizeString(rawDeliverables.search),
      spaceIds: sanitizeStringArray(rawDeliverables.spaceIds),
      bundleIds: sanitizeStringArray(rawDeliverables.bundleIds),
      statuses: sanitizeEnumArray<DeliverableComputedStatusFilter>(
        rawDeliverables.statuses,
        VALID_DELIVERABLE_STATUSES,
      ),
      priorities: sanitizeEnumArray<Priority>(rawDeliverables.priorities, VALID_PRIORITIES),
    },
    tasks: {
      viewMode,
      search: sanitizeString(rawTasks.search),
      statuses: sanitizeEnumArray<TaskStatusFilter>(rawTasks.statuses, VALID_TASK_STATUSES),
      executionTypes: sanitizeEnumArray<ExecutionTypeFilterValue>(
        rawTasks.executionTypes,
        VALID_EXECUTION_TYPES,
      ),
      ballInCourt: sanitizeEnumArray<TaskBallInCourt>(
        rawTasks.ballInCourt,
        VALID_TASK_BALL_IN_COURT,
      ),
      spaceIds: sanitizeStringArray(rawTasks.spaceIds),
      bundleIds: sanitizeStringArray(rawTasks.bundleIds),
      contactIds: sanitizeStringArray(rawTasks.contactIds),
      priorities: sanitizeEnumArray<Priority>(rawTasks.priorities, VALID_PRIORITIES),
    },
    bundles: {
      search: sanitizeString(rawBundles.search),
      kinds: sanitizeEnumArray<BundleKind>(rawBundles.kinds, VALID_BUNDLE_KINDS),
    },
    contacts: {
      search: sanitizeString(rawContacts.search),
      trades: sanitizeStringArray(rawContacts.trades),
      overdueOnly: sanitizeBoolean(rawContacts.overdueOnly),
      activeOnly: sanitizeBoolean(rawContacts.activeOnly),
    },
  };
}

function resolveDefaultSessionStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function loadExploreSessionState(storage?: Storage | null): ExploreUiSessionState {
  const target = storage === undefined ? resolveDefaultSessionStorage() : storage;
  if (target === null) {
    return DEFAULT_EXPLORE_SESSION_STATE;
  }
  try {
    const raw = target.getItem(EXPLORE_SESSION_STORAGE_KEY);
    if (raw === null) {
      return DEFAULT_EXPLORE_SESSION_STATE;
    }
    return hydrateExploreSessionState(JSON.parse(raw));
  } catch {
    return DEFAULT_EXPLORE_SESSION_STATE;
  }
}

export function saveExploreSessionState(
  state: ExploreUiSessionState,
  storage?: Storage | null,
): void {
  const target = storage === undefined ? resolveDefaultSessionStorage() : storage;
  if (target === null) {
    return;
  }
  try {
    target.setItem(EXPLORE_SESSION_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or restricted browsing errors
  }
}

function pruneIdList(
  ids: readonly EntityId[],
  record: Readonly<Record<EntityId, unknown>>,
): readonly EntityId[] {
  const next = ids.filter((id) => getOwnRecordValue(record, id) !== undefined);
  return next.length === ids.length ? ids : next;
}

export function pruneExploreSessionState(
  state: ExploreUiSessionState,
  graph: CasaOpsGraph,
): ExploreUiSessionState {
  const collapsedSpaceIds = pruneIdList(state.collapsedSpaceIds, graph.spaces);
  const collapsedGateIds = pruneIdList(state.collapsedGateIds, graph.gates);
  const collapsedTaskIds = pruneIdList(state.collapsedTaskIds, graph.tasks);

  const delivSpaceIds = pruneIdList(state.deliverables.spaceIds, graph.spaces);
  const delivBundleIds = pruneIdList(state.deliverables.bundleIds, graph.bundles);

  const taskSpaceIds = pruneIdList(state.tasks.spaceIds, graph.spaces);
  const taskBundleIds = pruneIdList(state.tasks.bundleIds, graph.bundles);
  const taskContactIds = pruneIdList(state.tasks.contactIds, graph.contacts);

  const delivChanged =
    delivSpaceIds !== state.deliverables.spaceIds ||
    delivBundleIds !== state.deliverables.bundleIds;
  const tasksChanged =
    taskSpaceIds !== state.tasks.spaceIds ||
    taskBundleIds !== state.tasks.bundleIds ||
    taskContactIds !== state.tasks.contactIds;

  if (
    collapsedSpaceIds === state.collapsedSpaceIds &&
    collapsedGateIds === state.collapsedGateIds &&
    collapsedTaskIds === state.collapsedTaskIds &&
    !delivChanged &&
    !tasksChanged
  ) {
    return state;
  }

  return {
    ...state,
    collapsedSpaceIds,
    collapsedGateIds,
    collapsedTaskIds,
    deliverables: delivChanged
      ? {
          ...state.deliverables,
          spaceIds: delivSpaceIds,
          bundleIds: delivBundleIds,
        }
      : state.deliverables,
    tasks: tasksChanged
      ? {
          ...state.tasks,
          spaceIds: taskSpaceIds,
          bundleIds: taskBundleIds,
          contactIds: taskContactIds,
        }
      : state.tasks,
  };
}

export function buildSpaceFullPath(graph: CasaOpsGraph, spaceId: EntityId): string {
  const first = getOwnRecordValue(graph.spaces, spaceId);
  if (first === undefined) {
    return "";
  }
  const parts: string[] = [];
  const visited = new Set<EntityId>();
  let current: Space | undefined = first;

  while (current !== undefined && !visited.has(current.id)) {
    visited.add(current.id);
    parts.push(current.title);
    current =
      current.parent_id !== null ? getOwnRecordValue(graph.spaces, current.parent_id) : undefined;
  }

  parts.reverse();
  return parts.join(" / ");
}

export function collectSpaceSubtreeIds(
  graph: CasaOpsGraph,
  selectedSpaceIds: readonly EntityId[],
): ReadonlySet<EntityId> {
  const expanded = new Set<EntityId>(selectedSpaceIds);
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

export function getDeliverableDirectSpaceSpecs(
  graph: CasaOpsGraph,
  deliverableId: EntityId,
): readonly {
  readonly spaceId: EntityId;
  readonly spaceTitle: string;
  readonly spec: ReferenceSpec;
}[] {
  const spaceIds = new Set<EntityId>();
  for (const edge of graph.edges.in_space) {
    if (edge.entity_id === deliverableId) {
      spaceIds.add(edge.space_id);
    }
  }
  if (spaceIds.size === 0) {
    return [];
  }

  const spaces: Space[] = [];
  for (const spaceId of spaceIds) {
    const space = getOwnRecordValue(graph.spaces, spaceId);
    if (space !== undefined) {
      spaces.push(space);
    }
  }
  spaces.sort((a, b) => {
    const titleCmp = compareStringsDeterministic(a.title, b.title);
    return titleCmp !== 0 ? titleCmp : compareIds(a.id, b.id);
  });

  const result: {
    readonly spaceId: EntityId;
    readonly spaceTitle: string;
    readonly spec: ReferenceSpec;
  }[] = [];

  for (const space of spaces) {
    const specs = graph.reference_specs
      .filter((spec) => spec.entity_id === space.id)
      .sort((a, b) => {
        const labelCmp = compareStringsDeterministic(a.label, b.label);
        return labelCmp !== 0 ? labelCmp : compareIds(a.id, b.id);
      });
    for (const spec of specs) {
      result.push({
        spaceId: space.id,
        spaceTitle: space.title,
        spec,
      });
    }
  }

  return result;
}

export function toggleCollapsedId(
  ids: readonly EntityId[],
  targetId: EntityId,
): readonly EntityId[] {
  if (ids.includes(targetId)) {
    return ids.filter((id) => id !== targetId);
  }
  return [...ids, targetId];
}

import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Filter,
  GitBranch,
  List,
  ListChecks,
  Lock,
  PauseCircle,
  Plus,
  Search,
  UserCheck,
  X,
  XCircle,
} from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type CasaOpsGraph,
  compareIds,
  compareStringsDeterministic,
  type DerivedTaskState,
  type EntityId,
  type ExecutionType,
  getEntityTitle,
  getOwnRecordValue,
  getTaskInheritedSpaceSpecs,
  isResolvedTask,
  type Priority,
  type RootBlocker,
  rankPriority,
  type Space,
  type Task,
  type TaskBallInCourt,
} from "../../domain";
import type { ExecutionTypeFilterValue } from "../focus/filters";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import { ExploreFilterSheet } from "./ExploreFilterSheet";
import { collectSpaceSubtreeIds, type TaskStatusFilter, toggleCollapsedId } from "./sessionState";
import styles from "./TaskExplorerView.module.css";

const TASK_STATUS_OPTIONS: readonly { readonly value: TaskStatusFilter; readonly label: string }[] =
  [
    { value: "ready", label: "Ready to Complete" },
    { value: "actionable", label: "Actionable" },
    { value: "waiting", label: "Waiting" },
    { value: "blocked", label: "Blocked" },
    { value: "paused", label: "Paused" },
  ];

const EXECUTION_TYPE_OPTIONS: readonly {
  readonly value: ExecutionTypeFilterValue;
  readonly label: string;
}[] = [
  { value: "diy", label: "DIY" },
  { value: "outreach", label: "Outreach" },
  { value: "purchase", label: "Purchase" },
  { value: "vendor", label: "Vendor" },
  { value: "coordination", label: "Coordination" },
  { value: "discovery", label: "Discovery" },
  { value: "tbd", label: "TBD" },
];

const TURN_OPTIONS: readonly { readonly value: TaskBallInCourt; readonly label: string }[] = [
  { value: "me", label: "My Turn" },
  { value: "external", label: "Waiting" },
];

const PRIORITIES: readonly Priority[] = ["P0", "P1", "P2", "P3"];

const EXECUTION_LABELS: Readonly<Record<ExecutionType, string>> = {
  diy: "DIY",
  outreach: "Outreach",
  purchase: "Purchase",
  vendor: "Vendor",
  coordination: "Coordination",
  discovery: "Discovery",
};

interface SpaceOption {
  readonly id: EntityId;
  readonly title: string;
  readonly depth: number;
}

function buildIndentedSpaceOptions(graph: CasaOpsGraph): readonly SpaceOption[] {
  const childrenByParent = new Map<EntityId | null, Space[]>();
  for (const space of Object.values(graph.spaces)) {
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
    list.sort((a, b) => {
      const cmp = compareStringsDeterministic(a.title, b.title);
      return cmp !== 0 ? cmp : compareIds(a.id, b.id);
    });
  }

  const result: SpaceOption[] = [];
  const visited = new Set<EntityId>();
  const visit = (parentId: EntityId | null, depth: number) => {
    const children = childrenByParent.get(parentId);
    if (children === undefined) {
      return;
    }
    for (const space of children) {
      if (visited.has(space.id)) {
        continue;
      }
      visited.add(space.id);
      result.push({ id: space.id, title: space.title, depth });
      visit(space.id, depth + 1);
    }
  };
  visit(null, 0);
  return result;
}

function toggleValue<T extends string>(items: readonly T[], value: T): readonly T[] {
  if (items.includes(value)) {
    return items.filter((item) => item !== value);
  }
  return [...items, value];
}

function formatRootBlocker(graph: CasaOpsGraph, blocker: RootBlocker): string {
  const title = getEntityTitle(graph, blocker.node_id) ?? blocker.node_id;
  if (blocker.kind === "unlock_date" && blocker.unlock_date !== null) {
    return `${title} (${blocker.unlock_date})`;
  }
  return title;
}

function getPriorityClass(priority: Priority): string {
  switch (priority) {
    case "P0":
      return styles.priorityP0 ?? "";
    case "P1":
      return styles.priorityP1 ?? "";
    case "P2":
      return styles.priorityP2 ?? "";
    case "P3":
      return styles.priorityP3 ?? "";
  }
}

function classifyActiveTaskStatus(task: Task, derivedTask: DerivedTaskState): TaskStatusFilter {
  if (derivedTask.is_ready_to_complete) {
    return "ready";
  }
  if (derivedTask.is_effectively_deferred) {
    return "paused";
  }
  if (derivedTask.is_blocked) {
    return "blocked";
  }
  return task.ball_in_court === "external" ? "waiting" : "actionable";
}

type DesktopPopoverKey =
  "status" | "executionType" | "turn" | "space" | "bundle" | "contact" | "priority" | null;

export function TaskExplorerView(): React.JSX.Element {
  const {
    graph,
    derived,
    isEmpty,
    exploreSession,
    updateExploreSession,
    inspectEntity,
    completeOrUnlock,
    openCapture,
    openImportModal,
    openSpecsPreview,
    loadSampleHousehold,
  } = useCasaOpsApp();

  const isDesktop = useIsDesktop();
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [openPopover, setOpenPopover] = useState<DesktopPopoverKey>(null);
  const desktopFiltersRef = useRef<HTMLDivElement | null>(null);
  const [expandedParentResolvedIds, setExpandedParentResolvedIds] = useState<ReadonlySet<EntityId>>(
    () => new Set(),
  );

  useEffect(() => {
    if (openPopover === null) {
      return undefined;
    }

    const handleMouseDown = (event: MouseEvent) => {
      if (
        desktopFiltersRef.current !== null &&
        event.target instanceof Node &&
        !desktopFiltersRef.current.contains(event.target)
      ) {
        setOpenPopover(null);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenPopover(null);
      }
    };

    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [openPopover]);

  const filters = exploreSession.tasks;
  const collapsedTaskSet = useMemo(
    () => new Set(exploreSession.collapsedTaskIds),
    [exploreSession.collapsedTaskIds],
  );
  const resolvedExpanded = exploreSession.resolvedSectionExpanded.tasks;

  const allTasks = useMemo(() => Object.values(graph.tasks), [graph.tasks]);
  const spaceOptions = useMemo(() => buildIndentedSpaceOptions(graph), [graph]);
  const bundleOptions = useMemo(
    () =>
      Object.values(graph.bundles).sort((a, b) => {
        const cmp = compareStringsDeterministic(a.title, b.title);
        return cmp !== 0 ? cmp : compareIds(a.id, b.id);
      }),
    [graph.bundles],
  );
  const contactOptions = useMemo(
    () =>
      Object.values(graph.contacts).sort((a, b) => {
        const cmp = compareStringsDeterministic(a.name, b.name);
        return cmp !== 0 ? cmp : compareIds(a.id, b.id);
      }),
    [graph.contacts],
  );

  // Pre-compute relational lookup maps for tasks
  const taskRelations = useMemo(() => {
    const spacesByEntity = new Map<EntityId, Set<EntityId>>();
    for (const edge of graph.edges.in_space) {
      const set = spacesByEntity.get(edge.entity_id);
      if (set !== undefined) {
        set.add(edge.space_id);
      } else {
        spacesByEntity.set(edge.entity_id, new Set([edge.space_id]));
      }
    }

    const bundlesByEntity = new Map<EntityId, Set<EntityId>>();
    for (const edge of graph.edges.in_bundle) {
      const set = bundlesByEntity.get(edge.entity_id);
      if (set !== undefined) {
        set.add(edge.bundle_id);
      } else {
        bundlesByEntity.set(edge.entity_id, new Set([edge.bundle_id]));
      }
    }

    const deliverablesByTask = new Map<EntityId, EntityId[]>();
    for (const edge of graph.edges.fulfills) {
      const list = deliverablesByTask.get(edge.task_id);
      if (list !== undefined) {
        list.push(edge.deliverable_id);
      } else {
        deliverablesByTask.set(edge.task_id, [edge.deliverable_id]);
      }
    }

    const gatesByTask = new Map<EntityId, EntityId[]>();
    for (const edge of graph.edges.advances) {
      const list = gatesByTask.get(edge.task_id);
      if (list !== undefined) {
        list.push(edge.gate_id);
      } else {
        gatesByTask.set(edge.task_id, [edge.gate_id]);
      }
    }

    const directContactsByTask = new Map<EntityId, Set<EntityId>>();
    for (const edge of graph.edges.has_contact) {
      if (getOwnRecordValue(graph.tasks, edge.entity_id) === undefined) {
        continue;
      }
      const set = directContactsByTask.get(edge.entity_id);
      if (set !== undefined) {
        set.add(edge.contact_id);
      } else {
        directContactsByTask.set(edge.entity_id, new Set([edge.contact_id]));
      }
    }

    return {
      spacesByEntity,
      bundlesByEntity,
      deliverablesByTask,
      gatesByTask,
      directContactsByTask,
    };
  }, [graph]);

  const expandedSpaceFilterIds = useMemo(
    () => collectSpaceSubtreeIds(graph, filters.spaceIds),
    [graph, filters.spaceIds],
  );

  const trimmedSearch = filters.search.trim().toLowerCase();
  const activeFilterCount =
    filters.statuses.length +
    filters.executionTypes.length +
    filters.ballInCourt.length +
    filters.spaceIds.length +
    filters.bundleIds.length +
    filters.contactIds.length +
    filters.priorities.length;

  const hasNonSpaceFilters =
    trimmedSearch !== "" ||
    filters.statuses.length > 0 ||
    filters.executionTypes.length > 0 ||
    filters.ballInCourt.length > 0 ||
    filters.bundleIds.length > 0 ||
    filters.contactIds.length > 0 ||
    filters.priorities.length > 0;

  const hasAnyFilterOrSearch = hasNonSpaceFilters || filters.spaceIds.length > 0;
  const isAutoFlattened = filters.viewMode === "tree" && hasNonSpaceFilters;
  const isEffectiveTreeMode = filters.viewMode === "tree" && !hasNonSpaceFilters;

  const taskMatchesSpaceFilter = (taskId: EntityId): boolean => {
    if (expandedSpaceFilterIds.size === 0) {
      return true;
    }
    const visited = new Set<EntityId>();
    let currentId: EntityId | null = taskId;

    while (currentId !== null && !visited.has(currentId)) {
      visited.add(currentId);

      const directSpaces = taskRelations.spacesByEntity.get(currentId);
      if (directSpaces !== undefined) {
        for (const spaceId of directSpaces) {
          if (expandedSpaceFilterIds.has(spaceId)) {
            return true;
          }
        }
      }

      const fulfilledDeliverables = taskRelations.deliverablesByTask.get(currentId);
      if (fulfilledDeliverables !== undefined) {
        for (const delivId of fulfilledDeliverables) {
          const deliverable = getOwnRecordValue(graph.deliverables, delivId);
          if (deliverable === undefined || deliverable.status === "canceled") {
            continue;
          }
          const delivSpaces = taskRelations.spacesByEntity.get(delivId);
          if (delivSpaces !== undefined) {
            for (const spaceId of delivSpaces) {
              if (expandedSpaceFilterIds.has(spaceId)) {
                return true;
              }
            }
          }
        }
      }

      const currentTask: Task | undefined = getOwnRecordValue(graph.tasks, currentId);
      currentId = currentTask?.parent_id ?? null;
    }
    return false;
  };

  const taskMatchesContactFilter = (
    taskId: EntityId,
    contactFilterSet: ReadonlySet<EntityId>,
  ): boolean => {
    const direct = taskRelations.directContactsByTask.get(taskId);
    if (direct !== undefined) {
      for (const contactId of direct) {
        if (contactFilterSet.has(contactId)) {
          return true;
        }
      }
    }
    const fallback = getOwnRecordValue(derived.task_contact_fallbacks, taskId);
    if (fallback === undefined || fallback.kind === "none" || fallback.kind === "direct") {
      return false;
    }
    if (fallback.kind === "inherited_single_candidate") {
      return contactFilterSet.has(fallback.contact_id);
    }
    return fallback.contact_ids.some((contactId) => contactFilterSet.has(contactId));
  };

  const sortTasks = (a: Task, b: Task): number => {
    const da = getOwnRecordValue(derived.tasks, a.id);
    const db = getOwnRecordValue(derived.tasks, b.id);
    if (da !== undefined && db !== undefined) {
      const prioCmp = rankPriority(da.effective_priority) - rankPriority(db.effective_priority);
      if (prioCmp !== 0) {
        return prioCmp;
      }
      const readyCmp = (db.is_ready_to_complete ? 1 : 0) - (da.is_ready_to_complete ? 1 : 0);
      if (readyCmp !== 0) {
        return readyCmp;
      }
      const blockedCmp = (da.is_blocked ? 1 : 0) - (db.is_blocked ? 1 : 0);
      if (blockedCmp !== 0) {
        return blockedCmp;
      }
      const blastCmp = db.blast_radius.total - da.blast_radius.total;
      if (blastCmp !== 0) {
        return blastCmp;
      }
    }
    const titleCmp = compareStringsDeterministic(a.title, b.title);
    return titleCmp !== 0 ? titleCmp : compareIds(a.id, b.id);
  };

  const {
    totalActiveCount,
    totalDoneCount,
    totalCanceledCount,
    matchingActive,
    matchingActiveSet,
    matchingResolved,
    matchingDoneCount,
    matchingCanceledCount,
  } = useMemo(() => {
    const active: Task[] = [];
    const resolved: Task[] = [];
    let totalActive = 0;
    let totalDone = 0;
    let totalCanceled = 0;
    let matchedDone = 0;
    let matchedCanceled = 0;

    const statusSet = new Set(filters.statuses);
    const execSet = new Set(filters.executionTypes);
    const turnSet = new Set(filters.ballInCourt);
    const bundleSet = new Set(filters.bundleIds);
    const contactSet = new Set(filters.contactIds);
    const prioritySet = new Set(filters.priorities);

    for (const task of allTasks) {
      const derivedTask = getOwnRecordValue(derived.tasks, task.id);
      if (derivedTask === undefined) {
        continue;
      }

      const isResolved = isResolvedTask(task);
      if (isResolved) {
        if (task.status === "done") {
          totalDone += 1;
        } else {
          totalCanceled += 1;
        }
      } else {
        totalActive += 1;
      }

      if (trimmedSearch !== "") {
        const haystack = `${task.title} ${task.description}`.toLowerCase();
        if (!haystack.includes(trimmedSearch)) {
          continue;
        }
      }

      if (execSet.size > 0) {
        const execKey: ExecutionTypeFilterValue = task.execution_type ?? "tbd";
        if (!execSet.has(execKey)) {
          continue;
        }
      }

      if (turnSet.size > 0 && !turnSet.has(task.ball_in_court)) {
        continue;
      }

      if (expandedSpaceFilterIds.size > 0 && !taskMatchesSpaceFilter(task.id)) {
        continue;
      }

      if (bundleSet.size > 0) {
        const directBundles = taskRelations.bundlesByEntity.get(task.id);
        let matchesBundle = false;
        if (directBundles !== undefined) {
          for (const bundleId of directBundles) {
            if (bundleSet.has(bundleId)) {
              matchesBundle = true;
              break;
            }
          }
        }
        if (!matchesBundle) {
          const delivIds = taskRelations.deliverablesByTask.get(task.id) ?? [];
          for (const delivId of delivIds) {
            const deliverable = getOwnRecordValue(graph.deliverables, delivId);
            if (deliverable === undefined || deliverable.status === "canceled") {
              continue;
            }
            const delivBundles = taskRelations.bundlesByEntity.get(delivId);
            if (delivBundles !== undefined) {
              for (const bundleId of delivBundles) {
                if (bundleSet.has(bundleId)) {
                  matchesBundle = true;
                  break;
                }
              }
            }
            if (matchesBundle) {
              break;
            }
          }
        }
        if (!matchesBundle) {
          continue;
        }
      }

      if (contactSet.size > 0 && !taskMatchesContactFilter(task.id, contactSet)) {
        continue;
      }

      if (prioritySet.size > 0 && !prioritySet.has(derivedTask.effective_priority)) {
        continue;
      }

      if (isResolved) {
        resolved.push(task);
        if (task.status === "done") {
          matchedDone += 1;
        } else {
          matchedCanceled += 1;
        }
      } else {
        if (statusSet.size > 0) {
          const computed = classifyActiveTaskStatus(task, derivedTask);
          if (!statusSet.has(computed)) {
            continue;
          }
        }
        active.push(task);
      }
    }

    active.sort(sortTasks);
    resolved.sort((a, b) => {
      const titleCmp = compareStringsDeterministic(a.title, b.title);
      return titleCmp !== 0 ? titleCmp : compareIds(a.id, b.id);
    });

    return {
      totalActiveCount: totalActive,
      totalDoneCount: totalDone,
      totalCanceledCount: totalCanceled,
      matchingActive: active,
      matchingActiveSet: new Set(active.map((task) => task.id)),
      matchingResolved: resolved,
      matchingDoneCount: matchedDone,
      matchingCanceledCount: matchedCanceled,
    };
  }, [
    allTasks,
    derived.task_contact_fallbacks,
    derived.tasks,
    expandedSpaceFilterIds,
    filters.ballInCourt,
    filters.bundleIds,
    filters.contactIds,
    filters.executionTypes,
    filters.priorities,
    filters.statuses,
    taskRelations,
    trimmedSearch,
  ]);

  // Tree data structure for Tree view (including Space-only muted ancestors and in-parent resolved subtasks)
  const treeModel = useMemo(() => {
    const activeTasks = allTasks.filter((task) => !isResolvedTask(task));
    const resolvedTasks = allTasks.filter((task) => isResolvedTask(task));

    const includedActiveIds = new Set<EntityId>();
    if (expandedSpaceFilterIds.size === 0) {
      for (const task of activeTasks) {
        includedActiveIds.add(task.id);
      }
    } else {
      // Include matching active tasks and their active ancestor chain
      for (const taskId of matchingActiveSet) {
        let currentId: EntityId | null = taskId;
        const visited = new Set<EntityId>();
        while (currentId !== null && !visited.has(currentId)) {
          visited.add(currentId);
          const task: Task | undefined = getOwnRecordValue(graph.tasks, currentId);
          if (task === undefined || isResolvedTask(task)) {
            break;
          }
          includedActiveIds.add(task.id);
          currentId = task.parent_id;
        }
      }
    }

    const activeChildrenByParent = new Map<EntityId | null, Task[]>();
    for (const taskId of includedActiveIds) {
      const task = getOwnRecordValue(graph.tasks, taskId);
      if (task === undefined) {
        continue;
      }
      const parentKey =
        task.parent_id !== null && includedActiveIds.has(task.parent_id) ? task.parent_id : null;
      const list = activeChildrenByParent.get(parentKey);
      if (list !== undefined) {
        list.push(task);
      } else {
        activeChildrenByParent.set(parentKey, [task]);
      }
    }
    for (const list of activeChildrenByParent.values()) {
      list.sort(sortTasks);
    }

    const resolvedChildrenByActiveParent = new Map<EntityId, Task[]>();
    const topLevelResolved: Task[] = [];
    for (const task of resolvedTasks) {
      const matchesSpace = expandedSpaceFilterIds.size === 0 || taskMatchesSpaceFilter(task.id);
      if (task.parent_id !== null && includedActiveIds.has(task.parent_id)) {
        // Under an active parent, keep resolved subtasks in place when unfiltered or matching space
        if (matchesSpace) {
          const list = resolvedChildrenByActiveParent.get(task.parent_id);
          if (list !== undefined) {
            list.push(task);
          } else {
            resolvedChildrenByActiveParent.set(task.parent_id, [task]);
          }
        }
      } else if (matchesSpace) {
        topLevelResolved.push(task);
      }
    }
    for (const list of resolvedChildrenByActiveParent.values()) {
      list.sort((a, b) => {
        const cmp = compareStringsDeterministic(a.title, b.title);
        return cmp !== 0 ? cmp : compareIds(a.id, b.id);
      });
    }
    topLevelResolved.sort((a, b) => {
      const cmp = compareStringsDeterministic(a.title, b.title);
      return cmp !== 0 ? cmp : compareIds(a.id, b.id);
    });

    const expandableParentIds: EntityId[] = [];
    for (const taskId of includedActiveIds) {
      const hasActiveKids = (activeChildrenByParent.get(taskId)?.length ?? 0) > 0;
      const hasResolvedKids = (resolvedChildrenByActiveParent.get(taskId)?.length ?? 0) > 0;
      if (hasActiveKids || hasResolvedKids) {
        expandableParentIds.push(taskId);
      }
    }

    return {
      rootTasks: activeChildrenByParent.get(null) ?? [],
      activeChildrenByParent,
      resolvedChildrenByActiveParent,
      topLevelResolved,
      expandableParentIds,
    };
  }, [
    allTasks,
    derived.tasks,
    expandedSpaceFilterIds,
    graph.tasks,
    matchingActiveSet,
    taskRelations,
  ]);

  const setViewMode = (viewMode: "flat" | "tree") => {
    updateExploreSession((prev) => ({
      ...prev,
      tasks: {
        ...prev.tasks,
        viewMode,
      },
    }));
  };

  const clearAllFilters = () => {
    updateExploreSession((prev) => ({
      ...prev,
      tasks: {
        ...prev.tasks,
        search: "",
        statuses: [],
        executionTypes: [],
        ballInCourt: [],
        spaceIds: [],
        bundleIds: [],
        contactIds: [],
        priorities: [],
      },
    }));
  };

  const clearFacetFiltersOnly = () => {
    updateExploreSession((prev) => ({
      ...prev,
      tasks: {
        ...prev.tasks,
        statuses: [],
        executionTypes: [],
        ballInCourt: [],
        spaceIds: [],
        bundleIds: [],
        contactIds: [],
        priorities: [],
      },
    }));
  };

  const handleExpandAll = () => {
    const expandableSet = new Set(treeModel.expandableParentIds);
    updateExploreSession((prev) => ({
      ...prev,
      collapsedTaskIds: prev.collapsedTaskIds.filter((id) => !expandableSet.has(id)),
    }));
  };

  const handleCollapseAll = () => {
    updateExploreSession((prev) => {
      const merged = new Set(prev.collapsedTaskIds);
      for (const id of treeModel.expandableParentIds) {
        merged.add(id);
      }
      return {
        ...prev,
        collapsedTaskIds: Array.from(merged),
      };
    });
  };

  const buildBreadcrumbs = (task: Task): readonly string[] => {
    const crumbs: string[] = [];
    const maxCrumbs = isDesktop ? 3 : 2;

    const gateIds = taskRelations.gatesByTask.get(task.id) ?? [];
    if (gateIds[0] !== undefined) {
      const gateTitle = getOwnRecordValue(graph.gates, gateIds[0])?.title;
      if (gateTitle !== undefined) {
        crumbs.push(`Pushes: ${gateTitle}`);
      }
    }

    if (task.parent_id !== null && !isEffectiveTreeMode) {
      const parentTitle = getOwnRecordValue(graph.tasks, task.parent_id)?.title;
      if (parentTitle !== undefined) {
        crumbs.push(`Part of: ${parentTitle}`);
      }
    }

    const delivIds = taskRelations.deliverablesByTask.get(task.id) ?? [];
    if (delivIds[0] !== undefined) {
      const delivTitle = getOwnRecordValue(graph.deliverables, delivIds[0])?.title;
      if (delivTitle !== undefined) {
        crumbs.push(`Delivers: ${delivTitle}`);
      }
    }

    const spaceIds = taskRelations.spacesByEntity.get(task.id);
    if (spaceIds !== undefined && spaceIds.size > 0) {
      const firstSpaceId = Array.from(spaceIds)[0];
      if (firstSpaceId !== undefined) {
        const spaceTitle = getOwnRecordValue(graph.spaces, firstSpaceId)?.title;
        if (spaceTitle !== undefined) {
          crumbs.push(spaceTitle);
        }
      }
    }

    const bundleIds = taskRelations.bundlesByEntity.get(task.id);
    if (bundleIds !== undefined && bundleIds.size > 0) {
      const firstBundleId = Array.from(bundleIds)[0];
      if (firstBundleId !== undefined) {
        const bundleTitle = getOwnRecordValue(graph.bundles, firstBundleId)?.title;
        if (bundleTitle !== undefined) {
          crumbs.push(bundleTitle);
        }
      }
    }

    return crumbs.slice(0, maxCrumbs);
  };

  const renderTaskRow = (
    task: Task,
    options?: {
      readonly depth?: number;
      readonly isMutedAncestor?: boolean;
      readonly hasExpandableChildren?: boolean;
      readonly isCollapsed?: boolean;
    },
  ): React.JSX.Element | null => {
    const derivedTask = getOwnRecordValue(derived.tasks, task.id);
    if (derivedTask === undefined) {
      return null;
    }

    const isResolved = isResolvedTask(task);
    const depth = options?.depth ?? 0;
    const clampedDepth = Math.min(depth, 4);
    const isMutedAncestor = options?.isMutedAncestor ?? false;
    const hasExpandableChildren = options?.hasExpandableChildren ?? false;
    const isCollapsed = options?.isCollapsed ?? false;

    const specsResult = getTaskInheritedSpaceSpecs(graph, task.id);
    const specs = specsResult.ok ? specsResult.value : [];
    const breadcrumbs = buildBreadcrumbs(task);
    const execLabel = task.execution_type !== null ? EXECUTION_LABELS[task.execution_type] : "TBD";
    const priorityLabel = derivedTask.is_priority_inherited
      ? `${derivedTask.effective_priority} · raised`
      : derivedTask.effective_priority;

    const primaryBlocker =
      !isResolved && derivedTask.is_blocked && !derivedTask.is_effectively_deferred
        ? derivedTask.root_blockers[0]
        : undefined;

    const pausedViaId =
      !isResolved && derivedTask.is_effectively_deferred
        ? derivedTask.deferred_via_ids.find((id) => id !== task.id)
        : undefined;
    const pausedViaTitle =
      pausedViaId !== undefined ? (getEntityTitle(graph, pausedViaId) ?? pausedViaId) : null;

    const parentPathOverflowLabel =
      depth > 4 && task.parent_id !== null
        ? getOwnRecordValue(graph.tasks, task.parent_id)?.title
        : undefined;

    return (
      <div
        key={task.id}
        className={`${styles.row} ${isMutedAncestor ? styles.rowMuted : ""}`}
        data-muted-ancestor={isMutedAncestor ? "true" : undefined}
        style={clampedDepth > 0 ? { marginLeft: `${clampedDepth * 16}px` } : undefined}
      >
        {hasExpandableChildren ? (
          <button
            type="button"
            className={styles.chevronButton}
            aria-expanded={!isCollapsed}
            aria-label={isCollapsed ? `Expand ${task.title}` : `Collapse ${task.title}`}
            onClick={() => {
              updateExploreSession((prev) => ({
                ...prev,
                collapsedTaskIds: toggleCollapsedId(prev.collapsedTaskIds, task.id),
              }));
            }}
          >
            {isCollapsed ? (
              <ChevronRight size={16} aria-hidden="true" />
            ) : (
              <ChevronDown size={16} aria-hidden="true" />
            )}
          </button>
        ) : null}

        <button type="button" className={styles.rowMain} onClick={() => inspectEntity(task.id)}>
          {parentPathOverflowLabel !== undefined ? (
            <span className={styles.deepParentLabel}>Under: {parentPathOverflowLabel}</span>
          ) : null}

          <div className={styles.rowTop}>
            <span
              className={`${styles.priorityBadge} ${getPriorityClass(derivedTask.effective_priority)}`}
            >
              {priorityLabel}
            </span>
            <span className={styles.rowTitle}>{task.title}</span>
            <span className={styles.execChip}>{execLabel}</span>

            {!isResolved ? (
              <span
                className={`${styles.turnPill} ${task.ball_in_court === "external" ? styles.turnWaiting : styles.turnMe}`}
              >
                {task.ball_in_court === "external" ? (
                  <>
                    <Clock size={12} aria-hidden="true" />
                    <span>Waiting</span>
                  </>
                ) : (
                  <>
                    <UserCheck size={12} aria-hidden="true" />
                    <span>My Turn</span>
                  </>
                )}
              </span>
            ) : task.status === "done" ? (
              <span className={`${styles.statusPill} ${styles.statusReady}`}>
                <CheckCircle2 size={12} aria-hidden="true" />
                <span>Done</span>
              </span>
            ) : (
              <span className={`${styles.statusPill} ${styles.statusNeutral}`}>
                <XCircle size={12} aria-hidden="true" />
                <span>Canceled</span>
              </span>
            )}
          </div>

          <div className={styles.rowMeta}>
            {!isResolved && derivedTask.is_ready_to_complete ? (
              <span className={`${styles.statusPill} ${styles.statusReady}`}>
                <CheckCircle2 size={12} aria-hidden="true" />
                <span>Ready to Complete</span>
              </span>
            ) : null}

            {!isResolved && derivedTask.unresolved_child_count > 0 ? (
              <span className={styles.rollupText}>
                {derivedTask.unresolved_child_count} of{" "}
                {derivedTask.unresolved_child_count + derivedTask.done_child_count} subtasks open
                {derivedTask.canceled_child_count > 0
                  ? ` · ${derivedTask.canceled_child_count} canceled`
                  : ""}
              </span>
            ) : null}

            {primaryBlocker !== undefined ? (
              <span className={`${styles.statusPill} ${styles.statusBlocked}`}>
                <Lock size={12} aria-hidden="true" />
                <span>
                  Blocked by: {formatRootBlocker(graph, primaryBlocker)}
                  {derivedTask.root_blockers.length > 1
                    ? ` +${derivedTask.root_blockers.length - 1} more`
                    : ""}
                </span>
              </span>
            ) : null}

            {!isResolved && derivedTask.is_effectively_deferred ? (
              <span className={`${styles.statusPill} ${styles.statusNeutral}`}>
                <PauseCircle size={12} aria-hidden="true" />
                <span>{pausedViaTitle !== null ? `Paused via ${pausedViaTitle}` : "Paused"}</span>
              </span>
            ) : null}

            {breadcrumbs.map((crumb) => (
              <span key={crumb} className={styles.breadcrumbPill}>
                {crumb}
              </span>
            ))}
          </div>
        </button>

        {(!isResolved && derivedTask.is_ready_to_complete) || specs.length > 0 ? (
          <div className={styles.rowActions}>
            {!isResolved && derivedTask.is_ready_to_complete ? (
              <button
                type="button"
                className={styles.markDoneButton}
                onClick={(event) => {
                  event.stopPropagation();
                  void completeOrUnlock(task.id);
                }}
              >
                <CheckCircle2 size={14} aria-hidden="true" />
                <span>Mark Done</span>
              </button>
            ) : null}

            {specs.length > 0 ? (
              <button
                type="button"
                className={styles.specsChip}
                onClick={(event) => {
                  event.stopPropagation();
                  openSpecsPreview({ entityType: "task", entityId: task.id });
                }}
              >
                <FileText size={13} aria-hidden="true" />
                <span>Specs ({specs.length})</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const renderTreeBranch = (task: Task, depth: number): React.JSX.Element => {
    const activeChildren = treeModel.activeChildrenByParent.get(task.id) ?? [];
    const resolvedChildren = treeModel.resolvedChildrenByActiveParent.get(task.id) ?? [];
    const hasExpandableChildren = activeChildren.length > 0 || resolvedChildren.length > 0;
    const isCollapsed = collapsedTaskSet.has(task.id);
    const isMutedAncestor = expandedSpaceFilterIds.size > 0 && !matchingActiveSet.has(task.id);
    const isParentResolvedExpanded = expandedParentResolvedIds.has(task.id);

    return (
      <div key={task.id} className={styles.treeBranch}>
        {renderTaskRow(task, {
          depth,
          isMutedAncestor,
          hasExpandableChildren,
          isCollapsed,
        })}

        {hasExpandableChildren && !isCollapsed ? (
          <div className={styles.treeChildren}>
            {activeChildren.map((child) => renderTreeBranch(child, depth + 1))}

            {resolvedChildren.length > 0 ? (
              <div
                className={styles.inParentResolved}
                style={{ marginLeft: `${Math.min(depth + 1, 4) * 16}px` }}
              >
                <button
                  type="button"
                  aria-expanded={isParentResolvedExpanded}
                  className={styles.inParentResolvedToggle}
                  onClick={() => {
                    setExpandedParentResolvedIds((prev) => {
                      const next = new Set(prev);
                      if (next.has(task.id)) {
                        next.delete(task.id);
                      } else {
                        next.add(task.id);
                      }
                      return next;
                    });
                  }}
                >
                  {isParentResolvedExpanded ? (
                    <ChevronDown size={14} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={14} aria-hidden="true" />
                  )}
                  <span>Completed & Canceled subtasks ({resolvedChildren.length})</span>
                </button>

                {isParentResolvedExpanded ? (
                  <div className={styles.rowList}>
                    {resolvedChildren.map((child) => renderTaskRow(child, { depth: 0 }))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const renderFilterSections = (): React.JSX.Element => (
    <div className={styles.filterSections}>
      <fieldset className={styles.filterFieldset}>
        <legend className={styles.filterLegend}>Status</legend>
        <div className={styles.optionList}>
          {TASK_STATUS_OPTIONS.map((opt) => (
            <label key={opt.value} className={styles.checkboxLabel}>
              <input
                type="checkbox"
                checked={filters.statuses.includes(opt.value)}
                onChange={() => {
                  updateExploreSession((prev) => ({
                    ...prev,
                    tasks: {
                      ...prev.tasks,
                      statuses: toggleValue(prev.tasks.statuses, opt.value),
                    },
                  }));
                }}
              />
              <span>{opt.label}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className={styles.filterFieldset}>
        <legend className={styles.filterLegend}>Execution Type</legend>
        <div className={styles.optionList}>
          {EXECUTION_TYPE_OPTIONS.map((opt) => (
            <label key={opt.value} className={styles.checkboxLabel}>
              <input
                type="checkbox"
                checked={filters.executionTypes.includes(opt.value)}
                onChange={() => {
                  updateExploreSession((prev) => ({
                    ...prev,
                    tasks: {
                      ...prev.tasks,
                      executionTypes: toggleValue(prev.tasks.executionTypes, opt.value),
                    },
                  }));
                }}
              />
              <span>{opt.label}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className={styles.filterFieldset}>
        <legend className={styles.filterLegend}>Turn</legend>
        <div className={styles.optionList}>
          {TURN_OPTIONS.map((opt) => (
            <label key={opt.value} className={styles.checkboxLabel}>
              <input
                type="checkbox"
                checked={filters.ballInCourt.includes(opt.value)}
                onChange={() => {
                  updateExploreSession((prev) => ({
                    ...prev,
                    tasks: {
                      ...prev.tasks,
                      ballInCourt: toggleValue(prev.tasks.ballInCourt, opt.value),
                    },
                  }));
                }}
              />
              <span>{opt.label}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className={styles.filterFieldset}>
        <legend className={styles.filterLegend}>Space</legend>
        {spaceOptions.length === 0 ? (
          <p className={styles.filterEmpty}>No spaces yet.</p>
        ) : (
          <div className={styles.optionList}>
            {spaceOptions.map((opt) => (
              <label
                key={opt.id}
                className={styles.checkboxLabel}
                style={{ paddingLeft: `${opt.depth * 14}px` }}
              >
                <input
                  type="checkbox"
                  checked={filters.spaceIds.includes(opt.id)}
                  onChange={() => {
                    updateExploreSession((prev) => ({
                      ...prev,
                      tasks: {
                        ...prev.tasks,
                        spaceIds: toggleValue(prev.tasks.spaceIds, opt.id),
                      },
                    }));
                  }}
                />
                <span>{opt.title}</span>
              </label>
            ))}
          </div>
        )}
      </fieldset>

      <fieldset className={styles.filterFieldset}>
        <legend className={styles.filterLegend}>Bundle</legend>
        {bundleOptions.length === 0 ? (
          <p className={styles.filterEmpty}>No bundles yet.</p>
        ) : (
          <div className={styles.optionList}>
            {bundleOptions.map((bundle) => (
              <label key={bundle.id} className={styles.checkboxLabel}>
                <input
                  type="checkbox"
                  checked={filters.bundleIds.includes(bundle.id)}
                  onChange={() => {
                    updateExploreSession((prev) => ({
                      ...prev,
                      tasks: {
                        ...prev.tasks,
                        bundleIds: toggleValue(prev.tasks.bundleIds, bundle.id),
                      },
                    }));
                  }}
                />
                <span>{bundle.title}</span>
              </label>
            ))}
          </div>
        )}
      </fieldset>

      <fieldset className={styles.filterFieldset}>
        <legend className={styles.filterLegend}>Contact</legend>
        {contactOptions.length === 0 ? (
          <p className={styles.filterEmpty}>No contacts yet.</p>
        ) : (
          <div className={styles.optionList}>
            {contactOptions.map((contact) => (
              <label key={contact.id} className={styles.checkboxLabel}>
                <input
                  type="checkbox"
                  checked={filters.contactIds.includes(contact.id)}
                  onChange={() => {
                    updateExploreSession((prev) => ({
                      ...prev,
                      tasks: {
                        ...prev.tasks,
                        contactIds: toggleValue(prev.tasks.contactIds, contact.id),
                      },
                    }));
                  }}
                />
                <span>{contact.name}</span>
              </label>
            ))}
          </div>
        )}
      </fieldset>

      <fieldset className={styles.filterFieldset}>
        <legend className={styles.filterLegend}>Priority</legend>
        <div className={styles.optionList}>
          {PRIORITIES.map((priority) => (
            <label key={priority} className={styles.checkboxLabel}>
              <input
                type="checkbox"
                checked={filters.priorities.includes(priority)}
                onChange={() => {
                  updateExploreSession((prev) => ({
                    ...prev,
                    tasks: {
                      ...prev.tasks,
                      priorities: toggleValue(prev.tasks.priorities, priority),
                    },
                  }));
                }}
              />
              <span>{priority}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );

  const activeFilterPills = useMemo(() => {
    const pills: { readonly key: string; readonly label: string; readonly onRemove: () => void }[] =
      [];

    for (const status of filters.statuses) {
      const label = TASK_STATUS_OPTIONS.find((o) => o.value === status)?.label ?? status;
      pills.push({
        key: `status:${status}`,
        label: `Status: ${label}`,
        onRemove: () =>
          updateExploreSession((prev) => ({
            ...prev,
            tasks: { ...prev.tasks, statuses: prev.tasks.statuses.filter((v) => v !== status) },
          })),
      });
    }
    for (const exec of filters.executionTypes) {
      const label = EXECUTION_TYPE_OPTIONS.find((o) => o.value === exec)?.label ?? exec;
      pills.push({
        key: `exec:${exec}`,
        label: `Type: ${label}`,
        onRemove: () =>
          updateExploreSession((prev) => ({
            ...prev,
            tasks: {
              ...prev.tasks,
              executionTypes: prev.tasks.executionTypes.filter((v) => v !== exec),
            },
          })),
      });
    }
    for (const turn of filters.ballInCourt) {
      pills.push({
        key: `turn:${turn}`,
        label: turn === "me" ? "Turn: My Turn" : "Turn: Waiting",
        onRemove: () =>
          updateExploreSession((prev) => ({
            ...prev,
            tasks: {
              ...prev.tasks,
              ballInCourt: prev.tasks.ballInCourt.filter((v) => v !== turn),
            },
          })),
      });
    }
    for (const spaceId of filters.spaceIds) {
      const title = getOwnRecordValue(graph.spaces, spaceId)?.title ?? spaceId;
      pills.push({
        key: `space:${spaceId}`,
        label: `Space: ${title}`,
        onRemove: () =>
          updateExploreSession((prev) => ({
            ...prev,
            tasks: { ...prev.tasks, spaceIds: prev.tasks.spaceIds.filter((v) => v !== spaceId) },
          })),
      });
    }
    for (const bundleId of filters.bundleIds) {
      const title = getOwnRecordValue(graph.bundles, bundleId)?.title ?? bundleId;
      pills.push({
        key: `bundle:${bundleId}`,
        label: `Bundle: ${title}`,
        onRemove: () =>
          updateExploreSession((prev) => ({
            ...prev,
            tasks: {
              ...prev.tasks,
              bundleIds: prev.tasks.bundleIds.filter((v) => v !== bundleId),
            },
          })),
      });
    }
    for (const contactId of filters.contactIds) {
      const name = getOwnRecordValue(graph.contacts, contactId)?.name ?? contactId;
      pills.push({
        key: `contact:${contactId}`,
        label: `Contact: ${name}`,
        onRemove: () =>
          updateExploreSession((prev) => ({
            ...prev,
            tasks: {
              ...prev.tasks,
              contactIds: prev.tasks.contactIds.filter((v) => v !== contactId),
            },
          })),
      });
    }
    for (const priority of filters.priorities) {
      pills.push({
        key: `priority:${priority}`,
        label: `Priority: ${priority}`,
        onRemove: () =>
          updateExploreSession((prev) => ({
            ...prev,
            tasks: {
              ...prev.tasks,
              priorities: prev.tasks.priorities.filter((v) => v !== priority),
            },
          })),
      });
    }
    return pills;
  }, [filters, graph.bundles, graph.contacts, graph.spaces, updateExploreSession]);

  const countSummary = hasAnyFilterOrSearch
    ? `Showing ${matchingActive.length} of ${totalActiveCount} active · ${matchingDoneCount} done${matchingCanceledCount > 0 ? ` · ${matchingCanceledCount} canceled` : ""}`
    : `${totalActiveCount} active · ${totalDoneCount} done${totalCanceledCount > 0 ? ` · ${totalCanceledCount} canceled` : ""}`;

  const bottomResolvedTasks = isEffectiveTreeMode ? treeModel.topLevelResolved : matchingResolved;

  if (isEmpty) {
    return (
      <section className={styles.container} aria-labelledby="tasks-heading">
        <header className={styles.header}>
          <div className={styles.headerMain}>
            <h2 id="tasks-heading" className={styles.title}>
              Tasks
            </h2>
            <p className={styles.hint}>
              Actionable steps, vendor outreach, purchases, and subtask hierarchies across the
              house.
            </p>
          </div>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={() => openCapture({ initialEntityType: "task" })}
          >
            <Plus size={16} aria-hidden="true" />
            <span>+ New Task</span>
          </button>
        </header>
        <div className={styles.emptyCard}>
          <ListChecks size={28} aria-hidden="true" className={styles.emptyIcon} />
          <p className={styles.emptyText}>
            No tasks added yet — create your first Task or load the sample household to explore.
          </p>
          <div className={styles.emptyActions}>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => openCapture({ initialEntityType: "task" })}
            >
              + New Task
            </button>
            <button type="button" className={styles.secondaryButton} onClick={openImportModal}>
              Import JSON Backup
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => {
                void loadSampleHousehold();
              }}
            >
              Load Sample Household
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className={styles.container} aria-labelledby="tasks-heading">
      <header className={styles.header}>
        <div className={styles.headerMain}>
          <h2 id="tasks-heading" className={styles.title}>
            Tasks
          </h2>
          <p className={styles.hint}>
            Every DIY step, vendor visit, purchase, and subtask rollup across your household.
          </p>
          <p className={styles.countText}>{countSummary}</p>
        </div>

        <button
          type="button"
          className={styles.primaryButton}
          onClick={() => openCapture({ initialEntityType: "task" })}
        >
          <Plus size={16} aria-hidden="true" />
          <span>+ New Task</span>
        </button>
      </header>

      {allTasks.length === 0 ? (
        <div className={styles.emptyCard}>
          <ListChecks size={28} aria-hidden="true" className={styles.emptyIcon} />
          <p className={styles.emptyText}>
            No tasks yet — add a step, quote request, or purchase to get moving.
          </p>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={() => openCapture({ initialEntityType: "task" })}
          >
            + New Task
          </button>
        </div>
      ) : (
        <>
          <div className={styles.controlsRow}>
            <fieldset className={styles.segmented} aria-label="Task view mode">
              <button
                type="button"
                aria-pressed={filters.viewMode === "flat"}
                className={`${styles.segmentButton} ${filters.viewMode === "flat" ? styles.segmentActive : ""}`}
                onClick={() => setViewMode("flat")}
              >
                <List size={15} aria-hidden="true" />
                <span>List</span>
              </button>
              <button
                type="button"
                aria-pressed={filters.viewMode === "tree"}
                className={`${styles.segmentButton} ${filters.viewMode === "tree" ? styles.segmentActive : ""}`}
                onClick={() => setViewMode("tree")}
              >
                <GitBranch size={15} aria-hidden="true" />
                <span>Tree</span>
              </button>
            </fieldset>

            {isEffectiveTreeMode && treeModel.expandableParentIds.length > 0 ? (
              <div className={styles.treeControls}>
                <button type="button" className={styles.secondaryButton} onClick={handleExpandAll}>
                  Expand all
                </button>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={handleCollapseAll}
                >
                  Collapse all
                </button>
              </div>
            ) : null}
          </div>

          <div className={styles.filterBar}>
            <label className={styles.searchWrap}>
              <Search size={16} aria-hidden="true" className={styles.searchIcon} />
              <input
                type="search"
                aria-label="Search tasks"
                placeholder="Search tasks…"
                className={styles.searchInput}
                value={filters.search}
                onChange={(event) => {
                  const value = event.target.value;
                  updateExploreSession((prev) => ({
                    ...prev,
                    tasks: {
                      ...prev.tasks,
                      search: value,
                    },
                  }));
                }}
              />
            </label>

            {isDesktop ? (
              <div ref={desktopFiltersRef} className={styles.desktopFilters}>
                {(
                  [
                    ["status", "Status", filters.statuses.length],
                    ["executionType", "Execution Type", filters.executionTypes.length],
                    ["turn", "Turn", filters.ballInCourt.length],
                    ["space", "Space", filters.spaceIds.length],
                    ["bundle", "Bundle", filters.bundleIds.length],
                    ["contact", "Contact", filters.contactIds.length],
                    ["priority", "Priority", filters.priorities.length],
                  ] as const
                ).map(([key, label, count]) => (
                  <div key={key} className={styles.popoverWrap}>
                    <button
                      type="button"
                      aria-expanded={openPopover === key}
                      className={`${styles.filterTrigger} ${count > 0 ? styles.filterTriggerActive : ""}`}
                      onClick={() => setOpenPopover((prev) => (prev === key ? null : key))}
                    >
                      <span>{count > 0 ? `${label} (${count})` : label}</span>
                      <ChevronDown size={14} aria-hidden="true" />
                    </button>

                    {openPopover === key ? (
                      <div className={styles.popover}>
                        {key === "status" ? (
                          <div className={styles.optionList}>
                            {TASK_STATUS_OPTIONS.map((opt) => (
                              <label key={opt.value} className={styles.checkboxLabel}>
                                <input
                                  type="checkbox"
                                  checked={filters.statuses.includes(opt.value)}
                                  onChange={() => {
                                    updateExploreSession((prev) => ({
                                      ...prev,
                                      tasks: {
                                        ...prev.tasks,
                                        statuses: toggleValue(prev.tasks.statuses, opt.value),
                                      },
                                    }));
                                  }}
                                />
                                <span>{opt.label}</span>
                              </label>
                            ))}
                          </div>
                        ) : null}

                        {key === "executionType" ? (
                          <div className={styles.optionList}>
                            {EXECUTION_TYPE_OPTIONS.map((opt) => (
                              <label key={opt.value} className={styles.checkboxLabel}>
                                <input
                                  type="checkbox"
                                  checked={filters.executionTypes.includes(opt.value)}
                                  onChange={() => {
                                    updateExploreSession((prev) => ({
                                      ...prev,
                                      tasks: {
                                        ...prev.tasks,
                                        executionTypes: toggleValue(
                                          prev.tasks.executionTypes,
                                          opt.value,
                                        ),
                                      },
                                    }));
                                  }}
                                />
                                <span>{opt.label}</span>
                              </label>
                            ))}
                          </div>
                        ) : null}

                        {key === "turn" ? (
                          <div className={styles.optionList}>
                            {TURN_OPTIONS.map((opt) => (
                              <label key={opt.value} className={styles.checkboxLabel}>
                                <input
                                  type="checkbox"
                                  checked={filters.ballInCourt.includes(opt.value)}
                                  onChange={() => {
                                    updateExploreSession((prev) => ({
                                      ...prev,
                                      tasks: {
                                        ...prev.tasks,
                                        ballInCourt: toggleValue(prev.tasks.ballInCourt, opt.value),
                                      },
                                    }));
                                  }}
                                />
                                <span>{opt.label}</span>
                              </label>
                            ))}
                          </div>
                        ) : null}

                        {key === "space" ? (
                          <div className={styles.optionList}>
                            {spaceOptions.length === 0 ? (
                              <p className={styles.filterEmpty}>No spaces yet.</p>
                            ) : (
                              spaceOptions.map((opt) => (
                                <label
                                  key={opt.id}
                                  className={styles.checkboxLabel}
                                  style={{ paddingLeft: `${opt.depth * 14}px` }}
                                >
                                  <input
                                    type="checkbox"
                                    checked={filters.spaceIds.includes(opt.id)}
                                    onChange={() => {
                                      updateExploreSession((prev) => ({
                                        ...prev,
                                        tasks: {
                                          ...prev.tasks,
                                          spaceIds: toggleValue(prev.tasks.spaceIds, opt.id),
                                        },
                                      }));
                                    }}
                                  />
                                  <span>{opt.title}</span>
                                </label>
                              ))
                            )}
                          </div>
                        ) : null}

                        {key === "bundle" ? (
                          <div className={styles.optionList}>
                            {bundleOptions.length === 0 ? (
                              <p className={styles.filterEmpty}>No bundles yet.</p>
                            ) : (
                              bundleOptions.map((bundle) => (
                                <label key={bundle.id} className={styles.checkboxLabel}>
                                  <input
                                    type="checkbox"
                                    checked={filters.bundleIds.includes(bundle.id)}
                                    onChange={() => {
                                      updateExploreSession((prev) => ({
                                        ...prev,
                                        tasks: {
                                          ...prev.tasks,
                                          bundleIds: toggleValue(prev.tasks.bundleIds, bundle.id),
                                        },
                                      }));
                                    }}
                                  />
                                  <span>{bundle.title}</span>
                                </label>
                              ))
                            )}
                          </div>
                        ) : null}

                        {key === "contact" ? (
                          <div className={styles.optionList}>
                            {contactOptions.length === 0 ? (
                              <p className={styles.filterEmpty}>No contacts yet.</p>
                            ) : (
                              contactOptions.map((contact) => (
                                <label key={contact.id} className={styles.checkboxLabel}>
                                  <input
                                    type="checkbox"
                                    checked={filters.contactIds.includes(contact.id)}
                                    onChange={() => {
                                      updateExploreSession((prev) => ({
                                        ...prev,
                                        tasks: {
                                          ...prev.tasks,
                                          contactIds: toggleValue(
                                            prev.tasks.contactIds,
                                            contact.id,
                                          ),
                                        },
                                      }));
                                    }}
                                  />
                                  <span>{contact.name}</span>
                                </label>
                              ))
                            )}
                          </div>
                        ) : null}

                        {key === "priority" ? (
                          <div className={styles.optionList}>
                            {PRIORITIES.map((priority) => (
                              <label key={priority} className={styles.checkboxLabel}>
                                <input
                                  type="checkbox"
                                  checked={filters.priorities.includes(priority)}
                                  onChange={() => {
                                    updateExploreSession((prev) => ({
                                      ...prev,
                                      tasks: {
                                        ...prev.tasks,
                                        priorities: toggleValue(prev.tasks.priorities, priority),
                                      },
                                    }));
                                  }}
                                />
                                <span>{priority}</span>
                              </label>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ))}

                {hasAnyFilterOrSearch ? (
                  <button type="button" className={styles.clearButton} onClick={clearAllFilters}>
                    Clear all
                  </button>
                ) : null}
              </div>
            ) : (
              <div className={styles.mobileFilterControls}>
                <button
                  type="button"
                  className={`${styles.filterTrigger} ${activeFilterCount > 0 ? styles.filterTriggerActive : ""}`}
                  onClick={() => setFilterSheetOpen(true)}
                >
                  <Filter size={15} aria-hidden="true" />
                  <span>
                    {activeFilterCount > 0 ? `Filters (${activeFilterCount})` : "Filters"}
                  </span>
                </button>
                {activeFilterCount > 0 ? (
                  <button
                    type="button"
                    className={styles.clearButton}
                    onClick={clearFacetFiltersOnly}
                  >
                    Clear all
                  </button>
                ) : null}
              </div>
            )}
          </div>

          {!isDesktop && activeFilterPills.length > 0 ? (
            <div className={styles.activePills}>
              {activeFilterPills.map((pill) => (
                <button
                  key={pill.key}
                  type="button"
                  className={styles.removablePill}
                  onClick={pill.onRemove}
                  aria-label={`Remove ${pill.label}`}
                >
                  <span>{pill.label}</span>
                  <X size={13} aria-hidden="true" />
                </button>
              ))}
            </div>
          ) : null}

          {isAutoFlattened ? (
            <p className={styles.flattenNote}>Showing flat matches while filters are active</p>
          ) : null}

          {matchingActive.length === 0 && bottomResolvedTasks.length === 0 ? (
            <div className={styles.emptyCard}>
              <p className={styles.emptyText}>No tasks match your current filters.</p>
              <button type="button" className={styles.secondaryButton} onClick={clearAllFilters}>
                Clear filters
              </button>
            </div>
          ) : (
            <div className={styles.content}>
              {isEffectiveTreeMode ? (
                <div className={styles.treeList}>
                  {treeModel.rootTasks.map((rootTask) => renderTreeBranch(rootTask, 0))}
                </div>
              ) : (
                <div className={styles.rowList}>
                  {matchingActive.map((task) => renderTaskRow(task))}
                </div>
              )}

              {bottomResolvedTasks.length > 0 ? (
                <section className={styles.resolvedSection}>
                  <button
                    type="button"
                    aria-expanded={resolvedExpanded}
                    className={styles.resolvedToggle}
                    onClick={() => {
                      updateExploreSession((prev) => ({
                        ...prev,
                        resolvedSectionExpanded: {
                          ...prev.resolvedSectionExpanded,
                          tasks: !prev.resolvedSectionExpanded.tasks,
                        },
                      }));
                    }}
                  >
                    {resolvedExpanded ? (
                      <ChevronDown size={16} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={16} aria-hidden="true" />
                    )}
                    <span>Completed & Canceled ({bottomResolvedTasks.length})</span>
                  </button>

                  {resolvedExpanded ? (
                    <div className={styles.rowList}>
                      {bottomResolvedTasks.map((task) => renderTaskRow(task))}
                    </div>
                  ) : null}
                </section>
              ) : null}
            </div>
          )}

          {!isDesktop ? (
            <ExploreFilterSheet
              isOpen={filterSheetOpen}
              title="Filter Tasks"
              activeCount={activeFilterCount}
              onClearAll={clearFacetFiltersOnly}
              onClose={() => setFilterSheetOpen(false)}
            >
              {renderFilterSections()}
            </ExploreFilterSheet>
          ) : null}
        </>
      )}
    </section>
  );
}

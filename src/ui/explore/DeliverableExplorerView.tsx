import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  Filter,
  Info,
  Layers,
  Lock,
  PauseCircle,
  PlayCircle,
  Plus,
  Search,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type CasaOpsGraph,
  compareIds,
  compareStringsDeterministic,
  type Deliverable,
  type DerivedDeliverableState,
  type EntityId,
  getEntityTitle,
  getOwnRecordValue,
  isDeliveryExecutionType,
  isResolvedDeliverable,
  isResolvedTask,
  type Priority,
  type RootBlocker,
  rankPriority,
  type Space,
} from "../../domain";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import styles from "./DeliverableExplorerView.module.css";
import { ExploreFilterSheet } from "./ExploreFilterSheet";
import {
  buildSpaceFullPath,
  collectSpaceSubtreeIds,
  type DeliverableComputedStatusFilter,
  type DeliverableGroupBy,
  getDeliverableDirectSpaceSpecs,
} from "./sessionState";

const STATUS_GROUP_ORDER: readonly DeliverableComputedStatusFilter[] = [
  "ready",
  "stalled_paused",
  "no_delivery_step",
  "in_progress",
  "blocked",
  "paused",
];

const STATUS_GROUP_HEADINGS: Readonly<Record<DeliverableComputedStatusFilter, string>> = {
  ready: "Ready to Complete",
  stalled_paused: "Needs Next Action — Waiting on paused work",
  no_delivery_step: "Needs Next Action — No installation/purchase step yet",
  in_progress: "In Progress",
  blocked: "Blocked",
  paused: "Paused",
};

const STATUS_PILL_LABELS: Readonly<Record<DeliverableComputedStatusFilter, string>> = {
  ready: "Ready to Complete",
  stalled_paused: "Waiting on paused work",
  no_delivery_step: "No delivery step yet",
  in_progress: "In Progress",
  blocked: "Blocked",
  paused: "Paused",
};

const PRIORITIES: readonly Priority[] = ["P0", "P1", "P2", "P3"];

const DELIVERY_STEP_HINT =
  "Delivery steps are DIY, Purchase, or Vendor tasks; quotes and research count as prep";

interface SpaceOption {
  readonly id: EntityId;
  readonly title: string;
  readonly depth: number;
  readonly fullPath: string;
}

function buildIndentedSpaceOptions(graph: CasaOpsGraph): readonly SpaceOption[] {
  const spaces = Object.values(graph.spaces);
  const childrenByParent = new Map<EntityId | null, Space[]>();
  for (const space of spaces) {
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

  const options: SpaceOption[] = [];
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
      options.push({
        id: space.id,
        title: space.title,
        depth,
        fullPath: buildSpaceFullPath(graph, space.id),
      });
      visit(space.id, depth + 1);
    }
  };

  visit(null, 0);
  return options;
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

type DesktopPopoverKey = "space" | "bundle" | "status" | "priority" | null;

export function DeliverableExplorerView(): React.JSX.Element {
  const {
    graph,
    derived,
    isEmpty,
    exploreSession,
    updateExploreSession,
    inspectEntity,
    openCapture,
    openImportModal,
    openSpecsPreview,
    loadSampleHousehold,
  } = useCasaOpsApp();

  const isDesktop = useIsDesktop();
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [openPopover, setOpenPopover] = useState<DesktopPopoverKey>(null);
  const desktopFiltersRef = useRef<HTMLDivElement | null>(null);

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

  const filters = exploreSession.deliverables;
  const resolvedExpanded = exploreSession.resolvedSectionExpanded.deliverables;

  const allDeliverables = useMemo(() => Object.values(graph.deliverables), [graph.deliverables]);

  const spaceOptions = useMemo(() => buildIndentedSpaceOptions(graph), [graph]);
  const bundleOptions = useMemo(
    () =>
      Object.values(graph.bundles).sort((a, b) => {
        const cmp = compareStringsDeterministic(a.title, b.title);
        return cmp !== 0 ? cmp : compareIds(a.id, b.id);
      }),
    [graph.bundles],
  );

  const needsReasonByDeliverable = useMemo(() => {
    const map = new Map<EntityId, "stalled_on_deferred_work" | "no_delivery_step_yet">();
    for (const entry of derived.queues.needs_next_action) {
      if (entry.entity_type === "deliverable") {
        map.set(entry.entity_id, entry.reason);
      }
    }
    return map;
  }, [derived.queues.needs_next_action]);

  const spacesByDeliverable = useMemo(() => {
    const map = new Map<EntityId, Space[]>();
    for (const edge of graph.edges.in_space) {
      if (getOwnRecordValue(graph.deliverables, edge.entity_id) === undefined) {
        continue;
      }
      const space = getOwnRecordValue(graph.spaces, edge.space_id);
      if (space === undefined) {
        continue;
      }
      const existing = map.get(edge.entity_id);
      if (existing !== undefined) {
        if (!existing.some((s) => s.id === space.id)) {
          existing.push(space);
        }
      } else {
        map.set(edge.entity_id, [space]);
      }
    }
    for (const list of map.values()) {
      list.sort((a, b) => {
        const cmp = compareStringsDeterministic(a.title, b.title);
        return cmp !== 0 ? cmp : compareIds(a.id, b.id);
      });
    }
    return map;
  }, [graph.deliverables, graph.edges.in_space, graph.spaces]);

  const bundlesByDeliverable = useMemo(() => {
    const map = new Map<EntityId, { readonly id: EntityId; readonly title: string }[]>();
    for (const edge of graph.edges.in_bundle) {
      if (getOwnRecordValue(graph.deliverables, edge.entity_id) === undefined) {
        continue;
      }
      const bundle = getOwnRecordValue(graph.bundles, edge.bundle_id);
      if (bundle === undefined) {
        continue;
      }
      const existing = map.get(edge.entity_id);
      if (existing !== undefined) {
        if (!existing.some((b) => b.id === bundle.id)) {
          existing.push({ id: bundle.id, title: bundle.title });
        }
      } else {
        map.set(edge.entity_id, [{ id: bundle.id, title: bundle.title }]);
      }
    }
    for (const list of map.values()) {
      list.sort((a, b) => {
        const cmp = compareStringsDeterministic(a.title, b.title);
        return cmp !== 0 ? cmp : compareIds(a.id, b.id);
      });
    }
    return map;
  }, [graph.bundles, graph.deliverables, graph.edges.in_bundle]);

  const fulfillsTasksByDeliverable = useMemo(() => {
    const map = new Map<EntityId, { deliveryTotal: number; otherUnresolved: number }>();
    for (const edge of graph.edges.fulfills) {
      const task = getOwnRecordValue(graph.tasks, edge.task_id);
      if (task === undefined || task.status === "canceled") {
        continue;
      }
      const current = map.get(edge.deliverable_id) ?? { deliveryTotal: 0, otherUnresolved: 0 };
      if (isDeliveryExecutionType(task.execution_type)) {
        current.deliveryTotal += 1;
      } else if (
        !isResolvedTask(task) &&
        (task.execution_type === "coordination" || task.execution_type === null)
      ) {
        current.otherUnresolved += 1;
      }
      map.set(edge.deliverable_id, current);
    }
    return map;
  }, [graph.edges.fulfills, graph.tasks]);

  const classifyActiveStatus = (
    deliverable: Deliverable,
    derivedDeliv: DerivedDeliverableState,
  ): DeliverableComputedStatusFilter => {
    if (derivedDeliv.is_ready_to_complete) {
      return "ready";
    }
    const needsReason = needsReasonByDeliverable.get(deliverable.id);
    if (needsReason === "stalled_on_deferred_work") {
      return "stalled_paused";
    }
    if (needsReason === "no_delivery_step_yet") {
      return "no_delivery_step";
    }
    if (derivedDeliv.is_effectively_deferred) {
      return "paused";
    }
    if (derivedDeliv.is_blocked) {
      return "blocked";
    }
    return "in_progress";
  };

  const expandedSpaceFilterIds = useMemo(
    () => collectSpaceSubtreeIds(graph, filters.spaceIds),
    [graph, filters.spaceIds],
  );

  const trimmedSearch = filters.search.trim().toLowerCase();
  const activeFilterCount =
    filters.spaceIds.length +
    filters.bundleIds.length +
    filters.statuses.length +
    filters.priorities.length;
  const hasAnyFilterOrSearch = trimmedSearch !== "" || activeFilterCount > 0;

  const {
    totalActiveCount,
    totalDoneCount,
    totalCanceledCount,
    matchingActive,
    matchingResolved,
    matchingDoneCount,
    matchingCanceledCount,
  } = useMemo(() => {
    const active: Deliverable[] = [];
    const resolved: Deliverable[] = [];
    let totalActive = 0;
    let totalDone = 0;
    let totalCanceled = 0;
    let matchedDone = 0;
    let matchedCanceled = 0;

    const bundleFilterSet = new Set(filters.bundleIds);
    const statusFilterSet = new Set(filters.statuses);
    const priorityFilterSet = new Set(filters.priorities);

    for (const deliverable of allDeliverables) {
      const derivedDeliv = getOwnRecordValue(derived.deliverables, deliverable.id);
      if (derivedDeliv === undefined) {
        continue;
      }

      const isResolved = isResolvedDeliverable(deliverable);
      if (isResolved) {
        if (deliverable.status === "done") {
          totalDone += 1;
        } else {
          totalCanceled += 1;
        }
      } else {
        totalActive += 1;
      }

      // Common filters (search, Space subtree, Bundle, Priority)
      if (trimmedSearch !== "") {
        const haystack = `${deliverable.title} ${deliverable.description}`.toLowerCase();
        if (!haystack.includes(trimmedSearch)) {
          continue;
        }
      }

      if (expandedSpaceFilterIds.size > 0) {
        const linkedSpaces = spacesByDeliverable.get(deliverable.id) ?? [];
        if (!linkedSpaces.some((space) => expandedSpaceFilterIds.has(space.id))) {
          continue;
        }
      }

      if (bundleFilterSet.size > 0) {
        const linkedBundles = bundlesByDeliverable.get(deliverable.id) ?? [];
        if (!linkedBundles.some((bundle) => bundleFilterSet.has(bundle.id))) {
          continue;
        }
      }

      if (priorityFilterSet.size > 0 && !priorityFilterSet.has(derivedDeliv.effective_priority)) {
        continue;
      }

      if (isResolved) {
        resolved.push(deliverable);
        if (deliverable.status === "done") {
          matchedDone += 1;
        } else {
          matchedCanceled += 1;
        }
      } else {
        if (statusFilterSet.size > 0) {
          const computedStatus = classifyActiveStatus(deliverable, derivedDeliv);
          if (!statusFilterSet.has(computedStatus)) {
            continue;
          }
        }
        active.push(deliverable);
      }
    }

    const sortDeliverables = (a: Deliverable, b: Deliverable): number => {
      const da = getOwnRecordValue(derived.deliverables, a.id);
      const db = getOwnRecordValue(derived.deliverables, b.id);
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

    active.sort(sortDeliverables);
    resolved.sort((a, b) => {
      const titleCmp = compareStringsDeterministic(a.title, b.title);
      return titleCmp !== 0 ? titleCmp : compareIds(a.id, b.id);
    });

    return {
      totalActiveCount: totalActive,
      totalDoneCount: totalDone,
      totalCanceledCount: totalCanceled,
      matchingActive: active,
      matchingResolved: resolved,
      matchingDoneCount: matchedDone,
      matchingCanceledCount: matchedCanceled,
    };
  }, [
    allDeliverables,
    bundlesByDeliverable,
    derived.deliverables,
    expandedSpaceFilterIds,
    filters.bundleIds,
    filters.priorities,
    filters.statuses,
    needsReasonByDeliverable,
    spacesByDeliverable,
    trimmedSearch,
  ]);

  interface DeliverableGroup {
    readonly key: string;
    readonly heading: string;
    readonly groupSpaceId?: EntityId;
    readonly groupBundleId?: EntityId;
    readonly items: readonly Deliverable[];
  }

  const activeGroups = useMemo<readonly DeliverableGroup[]>(() => {
    if (filters.groupBy === "space") {
      const bySpace = new Map<EntityId, Deliverable[]>();
      const unassigned: Deliverable[] = [];
      const hasSpaceFilter = expandedSpaceFilterIds.size > 0;

      for (const deliverable of matchingActive) {
        const linkedSpaces = spacesByDeliverable.get(deliverable.id) ?? [];
        if (linkedSpaces.length === 0) {
          if (!hasSpaceFilter) {
            unassigned.push(deliverable);
          }
          continue;
        }
        for (const space of linkedSpaces) {
          // Filtered-Group Pruning: when space filter is active, hide unrelated co-space groups
          if (hasSpaceFilter && !expandedSpaceFilterIds.has(space.id)) {
            continue;
          }
          const list = bySpace.get(space.id);
          if (list !== undefined) {
            list.push(deliverable);
          } else {
            bySpace.set(space.id, [deliverable]);
          }
        }
      }

      const spaceEntries = Array.from(bySpace.entries()).map(([spaceId, items]) => ({
        spaceId,
        fullPath: buildSpaceFullPath(graph, spaceId),
        items,
      }));
      spaceEntries.sort((a, b) => {
        const pathCmp = compareStringsDeterministic(a.fullPath, b.fullPath);
        return pathCmp !== 0 ? pathCmp : compareIds(a.spaceId, b.spaceId);
      });

      const groups: DeliverableGroup[] = spaceEntries.map((entry) => ({
        key: `space:${entry.spaceId}`,
        heading: entry.fullPath,
        groupSpaceId: entry.spaceId,
        items: entry.items,
      }));

      if (unassigned.length > 0) {
        groups.push({
          key: "space:__unassigned__",
          heading: "Unassigned / Whole House",
          items: unassigned,
        });
      }

      return groups;
    }

    if (filters.groupBy === "bundle") {
      const byBundle = new Map<EntityId, Deliverable[]>();
      const noBundle: Deliverable[] = [];
      const bundleFilterSet = new Set(filters.bundleIds);
      const hasBundleFilter = bundleFilterSet.size > 0;

      for (const deliverable of matchingActive) {
        const linkedBundles = bundlesByDeliverable.get(deliverable.id) ?? [];
        if (linkedBundles.length === 0) {
          if (!hasBundleFilter) {
            noBundle.push(deliverable);
          }
          continue;
        }
        for (const bundle of linkedBundles) {
          // Filtered-Group Pruning for By Bundle
          if (hasBundleFilter && !bundleFilterSet.has(bundle.id)) {
            continue;
          }
          const list = byBundle.get(bundle.id);
          if (list !== undefined) {
            list.push(deliverable);
          } else {
            byBundle.set(bundle.id, [deliverable]);
          }
        }
      }

      const bundleEntries = Array.from(byBundle.entries()).map(([bundleId, items]) => ({
        bundleId,
        title: getOwnRecordValue(graph.bundles, bundleId)?.title ?? bundleId,
        items,
      }));
      bundleEntries.sort((a, b) => {
        const titleCmp = compareStringsDeterministic(a.title, b.title);
        return titleCmp !== 0 ? titleCmp : compareIds(a.bundleId, b.bundleId);
      });

      const groups: DeliverableGroup[] = bundleEntries.map((entry) => ({
        key: `bundle:${entry.bundleId}`,
        heading: entry.title,
        groupBundleId: entry.bundleId,
        items: entry.items,
      }));

      if (noBundle.length > 0) {
        groups.push({
          key: "bundle:__none__",
          heading: "No Bundle",
          items: noBundle,
        });
      }

      return groups;
    }

    // By Status
    const byStatus = new Map<DeliverableComputedStatusFilter, Deliverable[]>();
    for (const deliverable of matchingActive) {
      const derivedDeliv = getOwnRecordValue(derived.deliverables, deliverable.id);
      if (derivedDeliv === undefined) {
        continue;
      }
      const statusKey = classifyActiveStatus(deliverable, derivedDeliv);
      const list = byStatus.get(statusKey);
      if (list !== undefined) {
        list.push(deliverable);
      } else {
        byStatus.set(statusKey, [deliverable]);
      }
    }

    const groups: DeliverableGroup[] = [];
    for (const statusKey of STATUS_GROUP_ORDER) {
      const items = byStatus.get(statusKey);
      if (items !== undefined && items.length > 0) {
        groups.push({
          key: `status:${statusKey}`,
          heading: STATUS_GROUP_HEADINGS[statusKey],
          items,
        });
      }
    }
    return groups;
  }, [
    bundlesByDeliverable,
    derived.deliverables,
    expandedSpaceFilterIds,
    filters.bundleIds,
    filters.groupBy,
    graph,
    matchingActive,
    needsReasonByDeliverable,
    spacesByDeliverable,
  ]);

  const setGroupBy = (groupBy: DeliverableGroupBy) => {
    updateExploreSession((prev) => ({
      ...prev,
      deliverables: {
        ...prev.deliverables,
        groupBy,
      },
    }));
  };

  const clearFilters = () => {
    updateExploreSession((prev) => ({
      ...prev,
      deliverables: {
        ...prev.deliverables,
        search: "",
        spaceIds: [],
        bundleIds: [],
        statuses: [],
        priorities: [],
      },
    }));
  };

  const clearFacetFiltersOnly = () => {
    updateExploreSession((prev) => ({
      ...prev,
      deliverables: {
        ...prev.deliverables,
        spaceIds: [],
        bundleIds: [],
        statuses: [],
        priorities: [],
      },
    }));
  };

  const resolvePausedRootCauses = (derivedDeliv: DerivedDeliverableState): readonly EntityId[] => {
    const result: EntityId[] = [];
    const seen = new Set<EntityId>();
    for (const stepId of derivedDeliv.deferred_fulfills_ids) {
      const derivedStep = getOwnRecordValue(derived.tasks, stepId);
      const causes =
        derivedStep !== undefined && derivedStep.deferred_via_ids.length > 0
          ? derivedStep.deferred_via_ids
          : [stepId];
      for (const causeId of causes) {
        if (!seen.has(causeId)) {
          seen.add(causeId);
          result.push(causeId);
        }
      }
    }
    return result;
  };

  const renderStatusPill = (
    deliverable: Deliverable,
    derivedDeliv: DerivedDeliverableState,
  ): React.JSX.Element => {
    if (deliverable.status === "done") {
      return (
        <span className={`${styles.statusPill} ${styles.statusReady}`}>
          <CheckCircle2 size={13} aria-hidden="true" />
          <span>Done</span>
        </span>
      );
    }
    if (deliverable.status === "canceled") {
      return (
        <span className={`${styles.statusPill} ${styles.statusNeutral}`}>
          <XCircle size={13} aria-hidden="true" />
          <span>Canceled</span>
        </span>
      );
    }

    const statusKey = classifyActiveStatus(deliverable, derivedDeliv);
    const label = STATUS_PILL_LABELS[statusKey];
    switch (statusKey) {
      case "ready":
        return (
          <span className={`${styles.statusPill} ${styles.statusReady}`}>
            <CheckCircle2 size={13} aria-hidden="true" />
            <span>{label}</span>
          </span>
        );
      case "stalled_paused":
        return (
          <span className={`${styles.statusPill} ${styles.statusNudge}`}>
            <PauseCircle size={13} aria-hidden="true" />
            <span>{label}</span>
          </span>
        );
      case "no_delivery_step":
        return (
          <span className={`${styles.statusPill} ${styles.statusNudge}`}>
            <AlertCircle size={13} aria-hidden="true" />
            <span>{label}</span>
          </span>
        );
      case "blocked":
        return (
          <span className={`${styles.statusPill} ${styles.statusBlocked}`}>
            <Lock size={13} aria-hidden="true" />
            <span>{label}</span>
          </span>
        );
      case "paused":
        return (
          <span className={`${styles.statusPill} ${styles.statusNeutral}`}>
            <PauseCircle size={13} aria-hidden="true" />
            <span>{label}</span>
          </span>
        );
      case "in_progress":
        return (
          <span className={`${styles.statusPill} ${styles.statusProgress}`}>
            <PlayCircle size={13} aria-hidden="true" />
            <span>{label}</span>
          </span>
        );
    }
  };

  const renderRow = (
    deliverable: Deliverable,
    context?: { readonly groupSpaceId?: EntityId; readonly groupBundleId?: EntityId },
  ): React.JSX.Element | null => {
    const derivedDeliv = getOwnRecordValue(derived.deliverables, deliverable.id);
    if (derivedDeliv === undefined) {
      return null;
    }

    const isResolved = isResolvedDeliverable(deliverable);
    const activeStatus = isResolved ? null : classifyActiveStatus(deliverable, derivedDeliv);
    const pausedCauses =
      activeStatus === "stalled_paused" ? resolvePausedRootCauses(derivedDeliv) : [];
    const primaryPausedId = pausedCauses[0];
    const primaryPausedTitle =
      primaryPausedId !== undefined
        ? (getEntityTitle(graph, primaryPausedId) ?? primaryPausedId)
        : null;

    const fulfillsCounts = fulfillsTasksByDeliverable.get(deliverable.id) ?? {
      deliveryTotal: 0,
      otherUnresolved: 0,
    };

    const specs = getDeliverableDirectSpaceSpecs(graph, deliverable.id);

    // Multi-space / multi-bundle "Also in" pill
    let alsoInText: string | null = null;
    if (context?.groupSpaceId !== undefined) {
      const otherSpaces = (spacesByDeliverable.get(deliverable.id) ?? []).filter(
        (space) => space.id !== context.groupSpaceId,
      );
      if (otherSpaces.length === 1 && otherSpaces[0] !== undefined) {
        alsoInText = `Also in ${otherSpaces[0].title}`;
      } else if (otherSpaces.length > 1 && otherSpaces[0] !== undefined) {
        alsoInText = `Also in ${otherSpaces[0].title} +${otherSpaces.length - 1}`;
      }
    } else if (context?.groupBundleId !== undefined) {
      const otherBundles = (bundlesByDeliverable.get(deliverable.id) ?? []).filter(
        (bundle) => bundle.id !== context.groupBundleId,
      );
      if (otherBundles.length === 1 && otherBundles[0] !== undefined) {
        alsoInText = `Also in ${otherBundles[0].title}`;
      } else if (otherBundles.length > 1 && otherBundles[0] !== undefined) {
        alsoInText = `Also in ${otherBundles[0].title} +${otherBundles.length - 1}`;
      }
    }

    const primaryBlocker =
      !isResolved && derivedDeliv.is_blocked && !derivedDeliv.is_effectively_deferred
        ? derivedDeliv.root_blockers[0]
        : undefined;

    const priorityLabel = derivedDeliv.is_priority_inherited
      ? `${derivedDeliv.effective_priority} · raised`
      : derivedDeliv.effective_priority;

    return (
      <div
        key={`${context?.groupSpaceId ?? context?.groupBundleId ?? "row"}:${deliverable.id}`}
        className={styles.row}
      >
        <button
          type="button"
          className={styles.rowMain}
          onClick={() => inspectEntity(deliverable.id)}
        >
          <div className={styles.rowTop}>
            <span
              className={`${styles.priorityBadge} ${getPriorityClass(derivedDeliv.effective_priority)}`}
            >
              {priorityLabel}
            </span>
            <span className={styles.rowTitle}>{deliverable.title}</span>
            {renderStatusPill(deliverable, derivedDeliv)}
          </div>

          <div className={styles.rowMeta}>
            {fulfillsCounts.deliveryTotal > 0 ? (
              <span className={styles.progressText}>
                {derivedDeliv.done_delivery_task_count} / {fulfillsCounts.deliveryTotal} delivery
                steps
                {fulfillsCounts.otherUnresolved > 0
                  ? ` · ${fulfillsCounts.otherUnresolved} other open`
                  : ""}
              </span>
            ) : (
              <span className={styles.progressText}>
                0 delivery steps
                {derivedDeliv.done_prep_task_count > 0
                  ? ` · ${derivedDeliv.done_prep_task_count} prep done`
                  : ""}
                {fulfillsCounts.otherUnresolved > 0
                  ? ` · ${fulfillsCounts.otherUnresolved} uncategorized/coordination ${fulfillsCounts.otherUnresolved === 1 ? "step" : "steps"}`
                  : ""}
                <span
                  className={styles.infoHint}
                  role="img"
                  title={DELIVERY_STEP_HINT}
                  aria-label={DELIVERY_STEP_HINT}
                >
                  <Info size={13} aria-hidden="true" />
                </span>
              </span>
            )}

            {primaryBlocker !== undefined ? (
              <span className={`${styles.metaPill} ${styles.statusBlocked}`}>
                <Lock size={12} aria-hidden="true" />
                <span>
                  Blocked by: {formatRootBlocker(graph, primaryBlocker)}
                  {derivedDeliv.root_blockers.length > 1
                    ? ` +${derivedDeliv.root_blockers.length - 1} more`
                    : ""}
                </span>
              </span>
            ) : null}

            {!isResolved && derivedDeliv.blast_radius.total >= 2 ? (
              <span className={styles.metaPill}>
                <Sparkles size={12} aria-hidden="true" />
                <span>Unlocks {derivedDeliv.blast_radius.total}</span>
              </span>
            ) : null}

            {alsoInText !== null ? <span className={styles.alsoInPill}>{alsoInText}</span> : null}
          </div>
        </button>

        {primaryPausedId !== undefined || specs.length > 0 ? (
          <div className={styles.rowActions}>
            {primaryPausedId !== undefined && primaryPausedTitle !== null ? (
              <button
                type="button"
                className={styles.pausedCauseButton}
                onClick={(event) => {
                  event.stopPropagation();
                  inspectEntity(primaryPausedId);
                }}
              >
                <PauseCircle size={13} aria-hidden="true" />
                <span>
                  Paused: {primaryPausedTitle}
                  {pausedCauses.length > 1 ? ` +${pausedCauses.length - 1} more` : ""}
                </span>
              </button>
            ) : null}

            {specs.length > 0 ? (
              <button
                type="button"
                className={styles.specsChip}
                onClick={(event) => {
                  event.stopPropagation();
                  openSpecsPreview({ entityType: "deliverable", entityId: deliverable.id });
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

  const renderFilterSections = (): React.JSX.Element => (
    <div className={styles.filterSections}>
      <fieldset className={styles.filterFieldset}>
        <legend className={styles.filterLegend}>Space</legend>
        {spaceOptions.length === 0 ? (
          <p className={styles.filterEmpty}>No spaces yet.</p>
        ) : (
          <div className={styles.optionList}>
            {spaceOptions.map((option) => (
              <label
                key={option.id}
                className={styles.checkboxLabel}
                style={{ paddingLeft: `${option.depth * 14}px` }}
              >
                <input
                  type="checkbox"
                  checked={filters.spaceIds.includes(option.id)}
                  onChange={() => {
                    updateExploreSession((prev) => ({
                      ...prev,
                      deliverables: {
                        ...prev.deliverables,
                        spaceIds: toggleValue(prev.deliverables.spaceIds, option.id),
                      },
                    }));
                  }}
                />
                <span>{option.title}</span>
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
                      deliverables: {
                        ...prev.deliverables,
                        bundleIds: toggleValue(prev.deliverables.bundleIds, bundle.id),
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
        <legend className={styles.filterLegend}>Status</legend>
        <div className={styles.optionList}>
          {STATUS_GROUP_ORDER.map((statusKey) => (
            <label key={statusKey} className={styles.checkboxLabel}>
              <input
                type="checkbox"
                checked={filters.statuses.includes(statusKey)}
                onChange={() => {
                  updateExploreSession((prev) => ({
                    ...prev,
                    deliverables: {
                      ...prev.deliverables,
                      statuses: toggleValue(prev.deliverables.statuses, statusKey),
                    },
                  }));
                }}
              />
              <span>{STATUS_PILL_LABELS[statusKey]}</span>
            </label>
          ))}
        </div>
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
                    deliverables: {
                      ...prev.deliverables,
                      priorities: toggleValue(prev.deliverables.priorities, priority),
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

    for (const spaceId of filters.spaceIds) {
      const title = getOwnRecordValue(graph.spaces, spaceId)?.title ?? spaceId;
      pills.push({
        key: `space:${spaceId}`,
        label: `Space: ${title}`,
        onRemove: () =>
          updateExploreSession((prev) => ({
            ...prev,
            deliverables: {
              ...prev.deliverables,
              spaceIds: prev.deliverables.spaceIds.filter((id) => id !== spaceId),
            },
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
            deliverables: {
              ...prev.deliverables,
              bundleIds: prev.deliverables.bundleIds.filter((id) => id !== bundleId),
            },
          })),
      });
    }
    for (const status of filters.statuses) {
      pills.push({
        key: `status:${status}`,
        label: `Status: ${STATUS_PILL_LABELS[status]}`,
        onRemove: () =>
          updateExploreSession((prev) => ({
            ...prev,
            deliverables: {
              ...prev.deliverables,
              statuses: prev.deliverables.statuses.filter((s) => s !== status),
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
            deliverables: {
              ...prev.deliverables,
              priorities: prev.deliverables.priorities.filter((p) => p !== priority),
            },
          })),
      });
    }
    return pills;
  }, [filters, graph.bundles, graph.spaces, updateExploreSession]);

  const countSummary = hasAnyFilterOrSearch
    ? `Showing ${matchingActive.length} of ${totalActiveCount} active · ${matchingDoneCount} done${matchingCanceledCount > 0 ? ` · ${matchingCanceledCount} canceled` : ""}`
    : `${totalActiveCount} active · ${totalDoneCount} done${totalCanceledCount > 0 ? ` · ${totalCanceledCount} canceled` : ""}`;

  if (isEmpty) {
    return (
      <section className={styles.container} aria-labelledby="deliverables-heading">
        <header className={styles.header}>
          <div className={styles.headerMain}>
            <h2 id="deliverables-heading" className={styles.title}>
              Deliverables
            </h2>
            <p className={styles.hint}>
              Home outcomes, installations, and room goals grouped by space, status, or bundle.
            </p>
          </div>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={() => openCapture({ initialEntityType: "deliverable" })}
          >
            <Plus size={16} aria-hidden="true" />
            <span>+ New Deliverable</span>
          </button>
        </header>
        <div className={styles.emptyCard}>
          <Layers size={28} aria-hidden="true" className={styles.emptyIcon} />
          <p className={styles.emptyText}>
            No deliverables added yet — create your first Deliverable or load the sample household
            to explore.
          </p>
          <div className={styles.emptyActions}>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => openCapture({ initialEntityType: "deliverable" })}
            >
              + New Deliverable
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
    <section className={styles.container} aria-labelledby="deliverables-heading">
      <header className={styles.header}>
        <div className={styles.headerMain}>
          <h2 id="deliverables-heading" className={styles.title}>
            Deliverables
          </h2>
          <p className={styles.hint}>
            Concrete outcomes and room installations tracked across spaces, status, and bundles.
          </p>
          <p className={styles.countText}>{countSummary}</p>
        </div>

        <button
          type="button"
          className={styles.primaryButton}
          onClick={() => openCapture({ initialEntityType: "deliverable" })}
        >
          <Plus size={16} aria-hidden="true" />
          <span>+ New Deliverable</span>
        </button>
      </header>

      {allDeliverables.length === 0 ? (
        <div className={styles.emptyCard}>
          <Layers size={28} aria-hidden="true" className={styles.emptyIcon} />
          <p className={styles.emptyText}>
            No deliverables yet — add a room installation, purchase outcome, or repair goal to track
            progress.
          </p>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={() => openCapture({ initialEntityType: "deliverable" })}
          >
            + New Deliverable
          </button>
        </div>
      ) : (
        <>
          <div className={styles.controlsRow}>
            <fieldset className={styles.segmented} aria-label="Group deliverables">
              <button
                type="button"
                aria-pressed={filters.groupBy === "space"}
                className={`${styles.segmentButton} ${filters.groupBy === "space" ? styles.segmentActive : ""}`}
                onClick={() => setGroupBy("space")}
              >
                By Space
              </button>
              <button
                type="button"
                aria-pressed={filters.groupBy === "status"}
                className={`${styles.segmentButton} ${filters.groupBy === "status" ? styles.segmentActive : ""}`}
                onClick={() => setGroupBy("status")}
              >
                By Status
              </button>
              <button
                type="button"
                aria-pressed={filters.groupBy === "bundle"}
                className={`${styles.segmentButton} ${filters.groupBy === "bundle" ? styles.segmentActive : ""}`}
                onClick={() => setGroupBy("bundle")}
              >
                By Bundle
              </button>
            </fieldset>
          </div>

          <div className={styles.filterBar}>
            <label className={styles.searchWrap}>
              <Search size={16} aria-hidden="true" className={styles.searchIcon} />
              <input
                type="search"
                aria-label="Search deliverables"
                placeholder="Search deliverables…"
                className={styles.searchInput}
                value={filters.search}
                onChange={(event) => {
                  const value = event.target.value;
                  updateExploreSession((prev) => ({
                    ...prev,
                    deliverables: {
                      ...prev.deliverables,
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
                    ["space", "Space", filters.spaceIds.length],
                    ["bundle", "Bundle", filters.bundleIds.length],
                    ["status", "Status", filters.statuses.length],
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
                        {key === "space" ? (
                          <div className={styles.optionList}>
                            {spaceOptions.length === 0 ? (
                              <p className={styles.filterEmpty}>No spaces yet.</p>
                            ) : (
                              spaceOptions.map((option) => (
                                <label
                                  key={option.id}
                                  className={styles.checkboxLabel}
                                  style={{ paddingLeft: `${option.depth * 14}px` }}
                                >
                                  <input
                                    type="checkbox"
                                    checked={filters.spaceIds.includes(option.id)}
                                    onChange={() => {
                                      updateExploreSession((prev) => ({
                                        ...prev,
                                        deliverables: {
                                          ...prev.deliverables,
                                          spaceIds: toggleValue(
                                            prev.deliverables.spaceIds,
                                            option.id,
                                          ),
                                        },
                                      }));
                                    }}
                                  />
                                  <span>{option.title}</span>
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
                                        deliverables: {
                                          ...prev.deliverables,
                                          bundleIds: toggleValue(
                                            prev.deliverables.bundleIds,
                                            bundle.id,
                                          ),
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

                        {key === "status" ? (
                          <div className={styles.optionList}>
                            {STATUS_GROUP_ORDER.map((statusKey) => (
                              <label key={statusKey} className={styles.checkboxLabel}>
                                <input
                                  type="checkbox"
                                  checked={filters.statuses.includes(statusKey)}
                                  onChange={() => {
                                    updateExploreSession((prev) => ({
                                      ...prev,
                                      deliverables: {
                                        ...prev.deliverables,
                                        statuses: toggleValue(
                                          prev.deliverables.statuses,
                                          statusKey,
                                        ),
                                      },
                                    }));
                                  }}
                                />
                                <span>{STATUS_PILL_LABELS[statusKey]}</span>
                              </label>
                            ))}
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
                                      deliverables: {
                                        ...prev.deliverables,
                                        priorities: toggleValue(
                                          prev.deliverables.priorities,
                                          priority,
                                        ),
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
                  <button type="button" className={styles.clearButton} onClick={clearFilters}>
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

          {matchingActive.length === 0 && matchingResolved.length === 0 ? (
            <div className={styles.emptyCard}>
              <p className={styles.emptyText}>No deliverables match your current filters.</p>
              <button type="button" className={styles.secondaryButton} onClick={clearFilters}>
                Clear filters
              </button>
            </div>
          ) : (
            <div className={styles.groupList}>
              {activeGroups.map((group) => {
                const headingId = `deliv-group-${group.key}`;
                return (
                  <section
                    key={group.key}
                    className={styles.groupSection}
                    aria-labelledby={headingId}
                  >
                    <h3 id={headingId} className={styles.groupHeading}>
                      {group.heading}
                    </h3>
                    <div className={styles.rowList}>
                      {group.items.map((deliverable) =>
                        renderRow(deliverable, {
                          groupSpaceId: group.groupSpaceId,
                          groupBundleId: group.groupBundleId,
                        }),
                      )}
                    </div>
                  </section>
                );
              })}

              {matchingResolved.length > 0 ? (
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
                          deliverables: !prev.resolvedSectionExpanded.deliverables,
                        },
                      }));
                    }}
                  >
                    {resolvedExpanded ? (
                      <ChevronDown size={16} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={16} aria-hidden="true" />
                    )}
                    <span>Completed & Canceled ({matchingResolved.length})</span>
                  </button>

                  {resolvedExpanded ? (
                    <div className={styles.rowList}>
                      {matchingResolved.map((deliverable) => renderRow(deliverable))}
                    </div>
                  ) : null}
                </section>
              ) : null}
            </div>
          )}

          {!isDesktop ? (
            <ExploreFilterSheet
              isOpen={filterSheetOpen}
              title="Filter Deliverables"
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

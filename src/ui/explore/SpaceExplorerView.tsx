import { ChevronDown, ChevronRight, FileText, FolderPlus, Home, Plus, Search } from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import {
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  getOwnRecordValue,
  type Space,
  type SpaceRollup,
} from "../../domain";
import { BlueprintImportModal } from "../blueprint/BlueprintImportModal";
import { BlueprintMapView } from "../blueprint/BlueprintMapView";
import { EXPLORE_PERSPECTIVE_META } from "../format/labels";
import { readSpaceViewMode } from "../routing/hashRouter";
import { useCasaOpsApp } from "../state/context";
import styles from "./SpaceExplorerView.module.css";
import { buildSpaceFullPath, toggleCollapsedId } from "./sessionState";

interface DepthStyle extends React.CSSProperties {
  "--depth": string;
}

interface FlattenedSpaceRow {
  readonly space: Space;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly descendantCount: number;
  readonly isExpanded: boolean;
  readonly isSearchAncestorOnly: boolean;
  readonly parentPathCue: string | null;
  readonly rollup: SpaceRollup;
  readonly directSpecCount: number;
  readonly directActiveDeliverables: number;
  readonly directActiveTasks: number;
  readonly directActiveRoutines: number;
}

const EMPTY_ROLLUP = (spaceId: EntityId): SpaceRollup => ({
  space_id: spaceId,
  done: 0,
  active: 0,
  deferred: 0,
  canceled: 0,
  has_active_or_done: false,
  recurring_total: 0,
  recurring_due_count: 0,
  recurring_overdue_count: 0,
});

function sortSpaces(spaces: Space[]): Space[] {
  return spaces.sort((a, b) => {
    const titleCmp = compareStringsDeterministic(a.title, b.title);
    return titleCmp !== 0 ? titleCmp : compareIds(a.id, b.id);
  });
}

export function SpaceExplorerView(): React.JSX.Element {
  const {
    graph,
    derived,
    route,
    isEmpty,
    exploreSession,
    updateExploreSession,
    inspectEntity,
    openCreateModal,
    openImportModal,
    loadSampleHousehold,
    navigateToBlueprintMap,
    navigateToSpacesList,
    addBlueprintFloor,
  } = useCasaOpsApp();

  const [addFloorModalOpen, setAddFloorModalOpen] = useState(false);

  const hasFloorPlans = graph.floor_plans.length > 0;
  const isMapView = route.spaceViewMode === "map" && hasFloorPlans;

  // Restore remembered per-device "map" preference on initial entry to Explore -> Space (§4.1)
  useEffect(() => {
    if (
      route.pillar === "explore" &&
      route.explorePerspective === "spaces" &&
      route.spaceViewMode === undefined &&
      hasFloorPlans &&
      readSpaceViewMode() === "map"
    ) {
      navigateToBlueprintMap({ replace: true });
    }
  }, [
    hasFloorPlans,
    navigateToBlueprintMap,
    route.explorePerspective,
    route.pillar,
    route.spaceViewMode,
  ]);

  const meta = EXPLORE_PERSPECTIVE_META.spaces;
  const searchQuery = exploreSession.spaces.search;
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const isSearching = normalizedQuery !== "";

  const allSpaces = useMemo(() => Object.values(graph.spaces), [graph.spaces]);

  const { rows, parentSpaceIds } = useMemo(() => {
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
      sortSpaces(list);
    }

    const parentIds: EntityId[] = [];
    for (const space of allSpaces) {
      const children = childrenByParent.get(space.id);
      if (children !== undefined && children.length > 0) {
        parentIds.push(space.id);
      }
    }
    parentIds.sort(compareIds);

    // Direct reference specs count per space
    const specCountBySpace = new Map<EntityId, number>();
    for (const spec of graph.reference_specs) {
      specCountBySpace.set(spec.entity_id, (specCountBySpace.get(spec.entity_id) ?? 0) + 1);
    }

    // Direct active deliverables, top-level standalone renovation tasks (matching SpaceRollup), and recurring routines per space
    const directDelivsBySpace = new Map<EntityId, Set<EntityId>>();
    const directTasksBySpace = new Map<EntityId, Set<EntityId>>();
    const directRoutinesBySpace = new Map<EntityId, Set<EntityId>>();
    const directEntitiesBySpace = new Map<EntityId, Set<EntityId>>();
    const fulfillsTaskIds = new Set<EntityId>();
    for (const edge of graph.edges.fulfills) {
      fulfillsTaskIds.add(edge.task_id);
    }
    const addToSpaceSet = (
      map: Map<EntityId, Set<EntityId>>,
      spaceId: EntityId,
      entityId: EntityId,
    ) => {
      let set = map.get(spaceId);
      if (set === undefined) {
        set = new Set<EntityId>();
        map.set(spaceId, set);
      }
      set.add(entityId);
    };
    for (const edge of graph.edges.in_space) {
      addToSpaceSet(directEntitiesBySpace, edge.space_id, edge.entity_id);
    }
    const hasParentInSpace = (taskId: EntityId, spaceId: EntityId): boolean => {
      const spaceEntities = directEntitiesBySpace.get(spaceId);
      if (spaceEntities === undefined) return false;
      const seen = new Set<EntityId>([taskId]);
      let cursor = getOwnRecordValue(graph.tasks, taskId)?.parent_id ?? null;
      while (cursor !== null && !seen.has(cursor)) {
        if (spaceEntities.has(cursor)) return true;
        seen.add(cursor);
        cursor = getOwnRecordValue(graph.tasks, cursor)?.parent_id ?? null;
      }
      return false;
    };

    for (const edge of graph.edges.in_space) {
      const deliv = getOwnRecordValue(graph.deliverables, edge.entity_id);
      if (deliv !== undefined) {
        const dState = getOwnRecordValue(derived.deliverables, deliv.id);
        const isActive =
          (deliv.status === "planned" || deliv.status === "in_progress") &&
          dState?.is_effectively_deferred !== true;
        if (isActive) {
          addToSpaceSet(directDelivsBySpace, edge.space_id, deliv.id);
        }
        continue;
      }

      const task = getOwnRecordValue(graph.tasks, edge.entity_id);
      if (task !== undefined) {
        const tState = getOwnRecordValue(derived.tasks, task.id);
        const isActive =
          (task.status === "todo" || task.status === "in_progress") &&
          tState?.is_effectively_deferred !== true;
        if (!isActive) continue;
        if (task.recurrence !== null) {
          addToSpaceSet(directRoutinesBySpace, edge.space_id, task.id);
        } else if (!fulfillsTaskIds.has(task.id) && !hasParentInSpace(task.id, edge.space_id)) {
          addToSpaceSet(directTasksBySpace, edge.space_id, task.id);
        }
      }
    }
    for (const edge of graph.edges.targets) {
      const task = getOwnRecordValue(graph.tasks, edge.entity_id);
      if (task === undefined || task.recurrence === null) continue;
      const fixture = getOwnRecordValue(graph.fixtures, edge.fixture_id);
      if (fixture === undefined) continue;
      const tState = getOwnRecordValue(derived.tasks, task.id);
      const isActive =
        (task.status === "todo" || task.status === "in_progress") &&
        tState?.is_effectively_deferred !== true;
      if (isActive) {
        addToSpaceSet(directRoutinesBySpace, fixture.space_id, task.id);
      }
    }

    // Precompute descendant counts and search matches
    const descendantCounts = new Map<EntityId, number>();
    const directMatchIds = new Set<EntityId>();
    const subtreeHasMatchIds = new Set<EntityId>();

    const visitStats = (
      space: Space,
      visited: Set<EntityId>,
    ): { count: number; matched: boolean } => {
      if (visited.has(space.id)) {
        return { count: 0, matched: false };
      }
      visited.add(space.id);

      const matchesSelf =
        !isSearching ||
        space.title.toLowerCase().includes(normalizedQuery) ||
        space.description.toLowerCase().includes(normalizedQuery);
      if (matchesSelf) {
        directMatchIds.add(space.id);
      }

      let descCount = 0;
      let anyChildMatched = false;
      const children = childrenByParent.get(space.id) ?? [];
      for (const child of children) {
        const res = visitStats(child, visited);
        descCount += 1 + res.count;
        if (res.matched) {
          anyChildMatched = true;
        }
      }

      descendantCounts.set(space.id, descCount);
      const subtreeMatched = matchesSelf || anyChildMatched;
      if (subtreeMatched) {
        subtreeHasMatchIds.add(space.id);
      }
      return { count: descCount, matched: subtreeMatched };
    };

    const roots = childrenByParent.get(null) ?? [];
    for (const root of roots) {
      visitStats(root, new Set<EntityId>());
    }

    const collapsedSet = new Set<EntityId>(exploreSession.collapsedSpaceIds);
    const flattened: FlattenedSpaceRow[] = [];

    const flatten = (space: Space, depth: number, visited: Set<EntityId>): void => {
      if (visited.has(space.id)) {
        return;
      }
      if (isSearching && !subtreeHasMatchIds.has(space.id)) {
        return;
      }
      visited.add(space.id);

      const children = childrenByParent.get(space.id) ?? [];
      const hasChildren = children.length > 0;
      const isExpanded = isSearching ? true : !collapsedSet.has(space.id);
      const isSearchAncestorOnly = isSearching && !directMatchIds.has(space.id);
      const parentPathCue =
        depth >= 4 && space.parent_id !== null ? buildSpaceFullPath(graph, space.parent_id) : null;
      const rollup = getOwnRecordValue(derived.space_rollups, space.id) ?? EMPTY_ROLLUP(space.id);

      flattened.push({
        space,
        depth,
        hasChildren,
        descendantCount: descendantCounts.get(space.id) ?? 0,
        isExpanded,
        isSearchAncestorOnly,
        parentPathCue,
        rollup,
        directSpecCount: specCountBySpace.get(space.id) ?? 0,
        directActiveDeliverables: directDelivsBySpace.get(space.id)?.size ?? 0,
        directActiveTasks: directTasksBySpace.get(space.id)?.size ?? 0,
        directActiveRoutines: directRoutinesBySpace.get(space.id)?.size ?? 0,
      });

      if (hasChildren && isExpanded) {
        for (const child of children) {
          flatten(child, depth + 1, visited);
        }
      }
    };

    for (const root of roots) {
      flatten(root, 0, new Set<EntityId>());
    }

    return { rows: flattened, parentSpaceIds: parentIds };
  }, [
    allSpaces,
    derived.deliverables,
    derived.space_rollups,
    derived.tasks,
    exploreSession.collapsedSpaceIds,
    graph,
    isSearching,
    normalizedQuery,
  ]);

  const visibleParentIds = useMemo(
    () => rows.filter((row) => row.hasChildren).map((row) => row.space.id),
    [rows],
  );
  const allParentsCollapsed =
    visibleParentIds.length > 0 &&
    visibleParentIds.every((id) => !rows.find((r) => r.space.id === id)?.isExpanded);

  const handleToggleAll = () => {
    updateExploreSession((prev) => ({
      ...prev,
      collapsedSpaceIds: allParentsCollapsed ? [] : parentSpaceIds,
    }));
  };

  const handleToggleSpace = (spaceId: EntityId) => {
    updateExploreSession((prev) => ({
      ...prev,
      collapsedSpaceIds: toggleCollapsedId(prev.collapsedSpaceIds, spaceId),
    }));
  };

  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const nextSearch = event.target.value;
    updateExploreSession((prev) => ({
      ...prev,
      spaces: {
        ...prev.spaces,
        search: nextSearch,
      },
    }));
  };

  const handleClearFilters = () => {
    updateExploreSession((prev) => ({
      ...prev,
      spaces: {
        ...prev.spaces,
        search: "",
      },
    }));
  };

  return (
    <section
      className={`${styles.container} ${isMapView ? styles.containerMap : ""}`}
      aria-label={meta.label}
    >
      <header className={`${styles.header} ${isMapView ? styles.headerMap : ""}`}>
        <div className={styles.headerTop}>
          <div className={styles.titleGroup}>
            <h2 className={styles.title}>{meta.label}</h2>
            <p className={`${styles.hint} ${isMapView ? styles.hintMap : ""}`}>{meta.hint}</p>
          </div>
          <div className={styles.headerActions}>
            <div className={styles.viewModeGroup}>
              <div role="tablist" aria-label="Spaces view mode" className={styles.viewModeTablist}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={!isMapView}
                  className={`${styles.viewModeTab} ${!isMapView ? styles.viewModeTabActive : ""}`}
                  onClick={() => navigateToSpacesList()}
                >
                  List
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isMapView}
                  disabled={!hasFloorPlans}
                  aria-disabled={!hasFloorPlans}
                  className={`${styles.viewModeTab} ${isMapView ? styles.viewModeTabActive : ""}`}
                  onClick={() => navigateToBlueprintMap()}
                >
                  Map
                </button>
              </div>
              {!hasFloorPlans && (
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => setAddFloorModalOpen(true)}
                >
                  Add a floor plan
                </button>
              )}
            </div>
            {!isMapView && parentSpaceIds.length > 0 && (
              <button type="button" className={styles.secondaryButton} onClick={handleToggleAll}>
                {allParentsCollapsed ? "Expand all" : "Collapse all"}
              </button>
            )}
            {!isMapView && (
              <button
                type="button"
                className={styles.primaryButton}
                onClick={() => openCreateModal({ kind: "space", parentSpaceId: null })}
              >
                <Plus size={16} aria-hidden="true" />
                <span>New Space</span>
              </button>
            )}
          </div>
        </div>

        {!isMapView && allSpaces.length > 0 && (
          <div className={styles.controlsBar}>
            <div className={styles.searchWrap}>
              <Search size={16} className={styles.searchIcon} aria-hidden="true" />
              <input
                type="search"
                className={styles.searchInput}
                placeholder="Search rooms…"
                aria-label="Search rooms"
                value={searchQuery}
                onChange={handleSearchChange}
              />
            </div>
          </div>
        )}
      </header>

      {isMapView ? (
        <BlueprintMapView />
      ) : isEmpty ? (
        <div className={styles.emptyCard}>
          <h3 className={styles.emptyTitle}>Start your household map</h3>
          <p className={styles.emptyBody}>
            No rooms or zones added yet — create your first Space or load the sample household to
            explore.
          </p>
          <div className={styles.emptyActions}>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => openCreateModal({ kind: "space", parentSpaceId: null })}
            >
              <Plus size={16} aria-hidden="true" />
              <span>New Space</span>
            </button>
            <button type="button" className={styles.secondaryButton} onClick={openImportModal}>
              Import JSON Backup
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => void loadSampleHousehold()}
            >
              Load Sample Household
            </button>
          </div>
        </div>
      ) : allSpaces.length === 0 ? (
        <div className={styles.emptyCard}>
          <h3 className={styles.emptyTitle}>No spaces added yet</h3>
          <p className={styles.emptyBody}>{meta.hint}</p>
          <div className={styles.emptyActions}>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => openCreateModal({ kind: "space", parentSpaceId: null })}
            >
              <Plus size={16} aria-hidden="true" />
              <span>New Space</span>
            </button>
          </div>
        </div>
      ) : rows.length === 0 ? (
        <div className={styles.emptyCard}>
          <h3 className={styles.emptyTitle}>No spaces match your current filters</h3>
          <div className={styles.emptyActions}>
            <button type="button" className={styles.secondaryButton} onClick={handleClearFilters}>
              Clear filters
            </button>
          </div>
        </div>
      ) : (
        <ul className={styles.treeList}>
          {rows.map((row) => {
            const clampedDepth = Math.min(row.depth, 4);
            const itemStyle: DepthStyle = { "--depth": String(clampedDepth) };
            const totalActiveOrDone = row.rollup.active + row.rollup.done;
            const pct =
              totalActiveOrDone > 0 ? Math.round((row.rollup.done / totalActiveOrDone) * 100) : 0;

            const directParts: string[] = [];
            if (row.directActiveDeliverables > 0) {
              directParts.push(
                `${row.directActiveDeliverables} ${
                  row.directActiveDeliverables === 1 ? "deliverable" : "deliverables"
                }`,
              );
            }
            if (row.directActiveTasks > 0) {
              directParts.push(
                `${row.directActiveTasks} ${row.directActiveTasks === 1 ? "task" : "tasks"}`,
              );
            }
            if (row.directActiveRoutines > 0) {
              directParts.push(
                `${row.directActiveRoutines} ${row.directActiveRoutines === 1 ? "routine" : "routines"}`,
              );
            }

            return (
              <li
                key={row.space.id}
                className={styles.treeItem}
                style={itemStyle}
                aria-label={row.space.title}
                data-space-id={row.space.id}
                data-depth={String(row.depth)}
                data-search-ancestor={row.isSearchAncestorOnly ? "true" : undefined}
              >
                <div
                  className={`${styles.rowCard} ${
                    row.isSearchAncestorOnly ? styles.rowCardMuted : ""
                  }`}
                >
                  {row.hasChildren ? (
                    <button
                      type="button"
                      className={styles.chevronButton}
                      aria-expanded={row.isExpanded}
                      aria-label={
                        row.isExpanded ? `Collapse ${row.space.title}` : `Expand ${row.space.title}`
                      }
                      onClick={() => handleToggleSpace(row.space.id)}
                    >
                      {row.isExpanded ? (
                        <ChevronDown size={18} aria-hidden="true" />
                      ) : (
                        <ChevronRight size={18} aria-hidden="true" />
                      )}
                    </button>
                  ) : (
                    <span className={styles.leafSpacer} aria-hidden="true">
                      <Home size={14} />
                    </span>
                  )}

                  <button
                    type="button"
                    className={styles.rowBodyButton}
                    aria-label={`Open ${row.space.title}`}
                    onClick={() => inspectEntity(row.space.id)}
                  >
                    {row.parentPathCue !== null && row.parentPathCue !== "" && (
                      <span className={styles.parentPathCue}>{row.parentPathCue}</span>
                    )}

                    <span className={styles.rowTitleLine}>
                      <span className={styles.spaceTitle}>{row.space.title}</span>
                      {row.hasChildren && !row.isExpanded && (
                        <span className={styles.collapsedCount}>
                          {row.descendantCount}{" "}
                          {row.descendantCount === 1 ? "sub-room" : "sub-rooms"}
                        </span>
                      )}
                    </span>

                    <span className={styles.rollupLine}>
                      {row.hasChildren && (
                        <span className={styles.rollupLabel}>Total (with sub-rooms):</span>
                      )}
                      {row.rollup.has_active_or_done ? (
                        <>
                          <span
                            className={styles.progressTrack}
                            role="progressbar"
                            aria-label={`${row.space.title} progress`}
                            aria-valuenow={row.rollup.done}
                            aria-valuemin={0}
                            aria-valuemax={totalActiveOrDone}
                          >
                            <span className={styles.progressFill} style={{ width: `${pct}%` }} />
                          </span>
                          <span>
                            {row.rollup.done} / {totalActiveOrDone} done
                          </span>
                          {row.rollup.deferred > 0 && (
                            <span className={styles.mutedText}>· {row.rollup.deferred} paused</span>
                          )}
                        </>
                      ) : row.rollup.deferred > 0 ? (
                        <span className={styles.mutedText}>
                          No active items · {row.rollup.deferred} paused
                        </span>
                      ) : (
                        <span className={styles.mutedText}>Nothing planned yet</span>
                      )}
                      {row.rollup.recurring_due_count > 0 && (
                        <span
                          className={
                            row.rollup.recurring_overdue_count > 0
                              ? styles.maintenanceOverduePill
                              : styles.maintenanceDuePill
                          }
                          data-maintenance-tone={
                            row.rollup.recurring_overdue_count > 0 ? "overdue" : "due"
                          }
                        >
                          {row.rollup.recurring_overdue_count > 0
                            ? `${row.rollup.recurring_overdue_count} maintenance overdue`
                            : `${row.rollup.recurring_due_count} maintenance due`}
                        </span>
                      )}
                    </span>

                    {(row.directSpecCount > 0 || directParts.length > 0 || row.hasChildren) && (
                      <span className={styles.directCues}>
                        {row.hasChildren ? (
                          <span>
                            Direct:{" "}
                            {directParts.length > 0 ? directParts.join(" · ") : "no active items"}
                          </span>
                        ) : (
                          directParts.length > 0 && <span>{directParts.join(" · ")}</span>
                        )}
                        {row.directSpecCount > 0 && (
                          <span className={styles.specsPill}>
                            <FileText size={12} aria-hidden="true" />
                            <span>
                              {row.directSpecCount} {row.directSpecCount === 1 ? "spec" : "specs"}
                            </span>
                          </span>
                        )}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    className={styles.subSpaceButton}
                    onClick={() => openCreateModal({ kind: "space", parentSpaceId: row.space.id })}
                  >
                    <FolderPlus size={14} aria-hidden="true" />
                    <span>+ Sub-space</span>
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {addFloorModalOpen && (
        <BlueprintImportModal
          open
          mode={{ kind: "add_floor", defaultOrder: 0 }}
          graph={graph}
          onClose={() => setAddFloorModalOpen(false)}
          onCommitAddFloor={(result) => {
            void addBlueprintFloor(result).then((res) => {
              if (res.ok) {
                setAddFloorModalOpen(false);
                navigateToBlueprintMap({ floorId: res.floorId, focusId: null, replace: false });
              }
            });
          }}
          onCommitReplaceImage={() => {}}
          onCommitApplyDetection={() => {}}
        />
      )}
    </section>
  );
}

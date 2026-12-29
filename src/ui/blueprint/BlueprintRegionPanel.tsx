import { Unlink } from "lucide-react";
import type React from "react";
import { useEffect, useId, useMemo, useState } from "react";
import {
  type CasaOpsGraph,
  compareIds,
  compareStringsDeterministic,
  type Deliverable,
  type DerivedGraphState,
  type EntityId,
  getFixtureRoomMismatchWarnings,
  getFloorUnroomedFixtures,
  getOwnRecordValue,
  getRegionRollup,
  getUnmappedOpenItems,
  normalizeLabel,
  type Priority,
  type Region,
  type RoomBindingChoice,
  resolveFixtureSpace,
  type Space,
  type Task,
} from "../../domain";
import { getLiveStatusInfo, type LiveStatusTone } from "../format/status";
import styles from "./BlueprintRegionPanel.module.css";

export interface BlueprintRegionPanelProps {
  readonly graph: CasaOpsGraph;
  readonly derived: DerivedGraphState;
  readonly floorId: EntityId;
  readonly selectedRegionId: EntityId | null;
  readonly isDesktop: boolean;
  readonly activeTab: "details" | "unmapped";
  readonly suppressSuggestedConfirm?: boolean;
  readonly onChangeTab: (tab: "details" | "unmapped") => void;
  readonly onClose: () => void;
  readonly onInspectEntity: (entityId: EntityId) => void;
  readonly onFocusRegion: (regionId: EntityId) => void;
  readonly onStartLinkOnMap: (entityId: EntityId) => void;
  readonly onOpenAddWork: (fixtureId: EntityId) => void;
  readonly onOpenNewInSpace: (spaceId: EntityId) => void;
  readonly onLinkExistingToRoom: (spaceId: EntityId) => void;
  readonly onLinkExistingDeliverableToFixture: (fixtureId: EntityId) => void;
  readonly onUnlinkFromRoom: (entityId: EntityId, spaceId: EntityId) => void;
  readonly onUnlinkFromFixture: (deliverableId: EntityId, fixtureId: EntityId) => void;
  readonly onBindRoomToSpace: (regionId: EntityId, choice: RoomBindingChoice) => void;
  readonly onCreateFixtureForRegion: (regionId: EntityId, title: string, spaceId: EntityId) => void;
  readonly onConfirmSuggestedRegion: (regionId: EntityId, spaceId?: EntityId) => void;
  readonly onMoveFixtureToRoom: (fixtureId: EntityId, spaceId: EntityId) => void;
}

type ActivePickerState =
  | { readonly kind: "bind_room"; readonly region: Region }
  | { readonly kind: "create_fixture_space"; readonly region: Region; readonly title: string }
  | { readonly kind: "confirm_suggested_space"; readonly region: Region }
  | {
      readonly kind: "move_fixture_space";
      readonly fixtureId: EntityId;
      readonly fixtureTitle: string;
    }
  | null;

function priorityClassName(priority: Priority): string {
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

function statusToneClassName(tone: LiveStatusTone, label?: string): string {
  switch (tone) {
    case "blocked":
      return `${styles.statusPill ?? ""} ${styles.statusBlocked ?? ""}`.trim();
    case "waiting":
      return `${styles.statusPill ?? ""} ${styles.statusWaiting ?? ""}`.trim();
    case "paused":
      return `${styles.statusPill ?? ""} ${styles.statusPaused ?? ""}`.trim();
    case "in_progress":
    case "done":
      return `${styles.statusPill ?? ""} ${styles.statusReady ?? ""}`.trim();
    default:
      if (label === "To Do") {
        return `${styles.statusPill ?? ""} ${styles.statusReady ?? ""}`.trim();
      }
      return styles.statusPill ?? "";
  }
}

type PanelStatusFilter = "all" | "actionable" | "blocked" | "waiting";

const PRIORITY_SORT_RANK: Readonly<Record<Priority, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

function statusUrgencyRank(tone: LiveStatusTone, label: string): number {
  if (tone === "blocked") return 0;
  if (tone === "in_progress") return 1;
  if (label === "To Do") return 2;
  if (tone === "waiting") return 3;
  if (tone === "paused") return 5;
  if (tone === "done") return 6;
  return 4;
}

function matchesPanelFilter(
  filter: PanelStatusFilter,
  tone: LiveStatusTone,
  label: string,
): boolean {
  if (filter === "all") return true;
  if (filter === "blocked") return tone === "blocked";
  if (filter === "waiting") return tone === "waiting";
  return tone === "in_progress" || label === "To Do";
}

function sortSpacesForPicker(
  spaces: readonly Space[],
  targetLabel: string,
  query: string,
): readonly Space[] {
  const normTarget = normalizeLabel(targetLabel);
  const normQuery = normalizeLabel(query);

  const filtered = spaces.filter((space) =>
    normQuery.length === 0 ? true : normalizeLabel(space.title).includes(normQuery),
  );

  filtered.sort((a, b) => {
    const aExact = normTarget.length > 0 && normalizeLabel(a.title) === normTarget ? 0 : 1;
    const bExact = normTarget.length > 0 && normalizeLabel(b.title) === normTarget ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    const cmp = compareStringsDeterministic(a.title.toLowerCase(), b.title.toLowerCase());
    return cmp !== 0 ? cmp : compareIds(a.id, b.id);
  });

  return filtered;
}

export function BlueprintRegionPanel({
  graph,
  derived,
  floorId,
  selectedRegionId,
  isDesktop,
  activeTab,
  suppressSuggestedConfirm = false,
  onChangeTab,
  onClose,
  onInspectEntity,
  onFocusRegion,
  onStartLinkOnMap,
  onOpenAddWork,
  onOpenNewInSpace,
  onLinkExistingToRoom,
  onLinkExistingDeliverableToFixture,
  onUnlinkFromRoom,
  onUnlinkFromFixture,
  onBindRoomToSpace,
  onCreateFixtureForRegion,
  onConfirmSuggestedRegion,
  onMoveFixtureToRoom,
}: BlueprintRegionPanelProps): React.JSX.Element {
  const fixtureTitleInputId = useId();
  const newSpaceTitleId = useId();

  const [mobileExpanded, setMobileExpanded] = useState(false);
  const [statusFilter, setStatusFilter] = useState<PanelStatusFilter>("all");
  const [activePicker, setActivePicker] = useState<ActivePickerState>(null);
  const [pickerSearch, setPickerSearch] = useState("");
  const [newSpaceTitle, setNewSpaceTitle] = useState("");
  const [newFixtureTitle, setNewFixtureTitle] = useState("");

  const selectedRegion = useMemo(
    () =>
      selectedRegionId === null
        ? undefined
        : graph.regions.find((r) => r.id === selectedRegionId && r.floor_id === floorId),
    [graph.regions, selectedRegionId, floorId],
  );

  useEffect(() => {
    setStatusFilter("all");
    if (selectedRegion !== undefined) {
      setNewFixtureTitle(selectedRegion.label);
    }
  }, [selectedRegion?.id, selectedRegion?.label]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      if (activePicker !== null) {
        event.preventDefault();
        setActivePicker(null);
        return;
      }
      // Yield Escape to any higher modal or side drawer (including desktop EntityInspectionDrawer with aria-modal="false").
      if (document.querySelector('[role="dialog"], [aria-modal="true"]') !== null) {
        return;
      }
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [activePicker, onClose]);

  const unmappedItems = useMemo(() => getUnmappedOpenItems(graph, derived), [graph, derived]);
  const unroomedFixtures = useMemo(
    () => getFloorUnroomedFixtures(graph, floorId),
    [graph, floorId],
  );
  const mismatchWarnings = useMemo(() => getFixtureRoomMismatchWarnings(graph), [graph]);

  const allSpaces = useMemo(() => Object.values(graph.spaces), [graph.spaces]);

  const openPicker = (next: ActivePickerState, defaultNewTitle = "") => {
    setPickerSearch("");
    setNewSpaceTitle(defaultNewTitle);
    setActivePicker(next);
  };

  const renderRoomDetails = (region: Region) => {
    const boundSpace =
      region.bound_entity_id !== undefined
        ? getOwnRecordValue(graph.spaces, region.bound_entity_id)
        : undefined;
    const rollup = getRegionRollup(graph, derived, region.id);
    const otherOpen = Math.max(
      0,
      rollup.open - rollup.actionable - rollup.blocked - rollup.waiting,
    );
    const showDistinctSpaceChip =
      boundSpace !== undefined && normalizeLabel(boundSpace.title) !== normalizeLabel(region.label);

    const directDeliverables: {
      readonly kind: "deliverable";
      readonly item: Deliverable;
      readonly priority: Priority;
    }[] = [];
    const directTasks: {
      readonly kind: "task";
      readonly item: Task;
      readonly priority: Priority;
    }[] = [];
    const directEntityIdSet = new Set<EntityId>();
    const spaceDeliverableIdSet = new Set<EntityId>();

    if (boundSpace !== undefined) {
      for (const edge of graph.edges.in_space) {
        if (edge.space_id !== boundSpace.id) continue;
        const del = getOwnRecordValue(graph.deliverables, edge.entity_id);
        if (del !== undefined) {
          if (!directEntityIdSet.has(del.id)) {
            directEntityIdSet.add(del.id);
            spaceDeliverableIdSet.add(del.id);
            directDeliverables.push({
              kind: "deliverable",
              item: del,
              priority:
                getOwnRecordValue(derived.deliverables, del.id)?.effective_priority ?? del.priority,
            });
          }
          continue;
        }
        const task = getOwnRecordValue(graph.tasks, edge.entity_id);
        if (task !== undefined && !directEntityIdSet.has(task.id)) {
          directEntityIdSet.add(task.id);
          directTasks.push({
            kind: "task",
            item: task,
            priority:
              getOwnRecordValue(derived.tasks, task.id)?.effective_priority ?? task.priority,
          });
        }
      }

      // Deliverables targeting fixtures in this space
      const spaceFixtureIds = new Set<EntityId>();
      for (const fixture of Object.values(graph.fixtures)) {
        if (fixture.space_id === boundSpace.id) {
          spaceFixtureIds.add(fixture.id);
        }
      }
      for (const edge of graph.edges.targets) {
        if (spaceFixtureIds.has(edge.fixture_id)) {
          spaceDeliverableIdSet.add(edge.deliverable_id);
        }
      }
    }

    const combinedDirect = [...directDeliverables, ...directTasks]
      .map((entry) => ({
        ...entry,
        liveStatus: getLiveStatusInfo(graph, derived, entry.item.id),
      }))
      .sort((a, b) => {
        const pDiff = PRIORITY_SORT_RANK[a.priority] - PRIORITY_SORT_RANK[b.priority];
        if (pDiff !== 0) return pDiff;
        const sDiff =
          statusUrgencyRank(a.liveStatus.tone, a.liveStatus.label) -
          statusUrgencyRank(b.liveStatus.tone, b.liveStatus.label);
        if (sDiff !== 0) return sDiff;
        const tDiff = compareStringsDeterministic(
          a.item.title.toLowerCase(),
          b.item.title.toLowerCase(),
        );
        return tDiff !== 0 ? tDiff : compareIds(a.item.id, b.item.id);
      });

    const filteredDirect = combinedDirect.filter((entry) =>
      matchesPanelFilter(statusFilter, entry.liveStatus.tone, entry.liveStatus.label),
    );

    const viaDeliverableTasks: {
      readonly task: Task;
      readonly priority: Priority;
      readonly deliverableTitles: readonly string[];
      readonly liveStatus: ReturnType<typeof getLiveStatusInfo>;
    }[] = [];
    const viaTaskMap = new Map<EntityId, string[]>();

    if (boundSpace !== undefined) {
      for (const edge of graph.edges.fulfills) {
        if (!spaceDeliverableIdSet.has(edge.deliverable_id)) continue;
        // Avoid duplicating tasks already listed directly under "Items here".
        if (directEntityIdSet.has(edge.task_id)) continue;
        const task = getOwnRecordValue(graph.tasks, edge.task_id);
        const del = getOwnRecordValue(graph.deliverables, edge.deliverable_id);
        if (task === undefined || del === undefined) continue;
        const existing = viaTaskMap.get(task.id);
        if (existing === undefined) {
          viaTaskMap.set(task.id, [del.title]);
        } else {
          existing.push(del.title);
        }
      }
      for (const [taskId, delTitles] of viaTaskMap.entries()) {
        const task = getOwnRecordValue(graph.tasks, taskId);
        if (task === undefined) continue;
        viaDeliverableTasks.push({
          task,
          priority: getOwnRecordValue(derived.tasks, task.id)?.effective_priority ?? task.priority,
          deliverableTitles: delTitles,
          liveStatus: getLiveStatusInfo(graph, derived, task.id),
        });
      }
      viaDeliverableTasks.sort((a, b) => {
        const pDiff = PRIORITY_SORT_RANK[a.priority] - PRIORITY_SORT_RANK[b.priority];
        if (pDiff !== 0) return pDiff;
        const sDiff =
          statusUrgencyRank(a.liveStatus.tone, a.liveStatus.label) -
          statusUrgencyRank(b.liveStatus.tone, b.liveStatus.label);
        if (sDiff !== 0) return sDiff;
        const tDiff = compareStringsDeterministic(
          a.task.title.toLowerCase(),
          b.task.title.toLowerCase(),
        );
        return tDiff !== 0 ? tDiff : compareIds(a.task.id, b.task.id);
      });
    }

    const filteredViaDeliverables = viaDeliverableTasks.filter((entry) =>
      matchesPanelFilter(statusFilter, entry.liveStatus.tone, entry.liveStatus.label),
    );

    const roomComponents = graph.regions.filter((r) => {
      if (r.floor_id !== floorId || r.kind !== "component") return false;
      if (boundSpace === undefined) return false;
      if (r.bound_entity_id !== undefined) {
        const fixture = getOwnRecordValue(graph.fixtures, r.bound_entity_id);
        if (fixture?.space_id === boundSpace.id) return true;
      }
      const resolved = resolveFixtureSpace(graph, r);
      return "space_id" in resolved && resolved.space_id === boundSpace.id;
    });

    return (
      <>
        <div className={styles.headerBlock}>
          <div className={styles.headerRow}>
            <h2 className={styles.title} title={region.label}>
              {region.label}
            </h2>
            {boundSpace === undefined ? (
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => openPicker({ kind: "bind_room", region }, region.label)}
              >
                Bind to Space
              </button>
            ) : (
              <div className={styles.actionRow}>
                {showDistinctSpaceChip && (
                  <span className={styles.chip}>
                    <span className={styles.chipText} title={boundSpace.title}>
                      {boundSpace.title}
                    </span>
                  </span>
                )}
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={() => onInspectEntity(boundSpace.id)}
                >
                  Room details
                </button>
              </div>
            )}
          </div>
          <p className={styles.statsLine}>
            {rollup.open} Open · {rollup.actionable} Actionable · {rollup.blocked} Blocked ·{" "}
            {rollup.waiting} Waiting
            {otherOpen > 0 ? ` · ${otherOpen} Planned` : ""}
            {rollup.deferred > 0 && (
              <span className={styles.mutedStats}> · {rollup.deferred} deferred</span>
            )}
          </p>
          {rollup.open > 0 && (
            <fieldset className={styles.filterChipsRow} aria-label="Filter room items">
              <button
                type="button"
                className={`${styles.filterChip}${statusFilter === "all" ? ` ${styles.filterChipActive}` : ""}`}
                aria-pressed={statusFilter === "all"}
                onClick={() => setStatusFilter("all")}
              >
                All
              </button>
              {rollup.actionable > 0 && (
                <button
                  type="button"
                  className={`${styles.filterChip}${statusFilter === "actionable" ? ` ${styles.filterChipActive}` : ""}`}
                  aria-pressed={statusFilter === "actionable"}
                  onClick={() => setStatusFilter("actionable")}
                >
                  Actionable ({rollup.actionable})
                </button>
              )}
              {rollup.blocked > 0 && (
                <button
                  type="button"
                  className={`${styles.filterChip}${statusFilter === "blocked" ? ` ${styles.filterChipActive}` : ""}`}
                  aria-pressed={statusFilter === "blocked"}
                  onClick={() => setStatusFilter("blocked")}
                >
                  Blocked ({rollup.blocked})
                </button>
              )}
              {rollup.waiting > 0 && (
                <button
                  type="button"
                  className={`${styles.filterChip}${statusFilter === "waiting" ? ` ${styles.filterChipActive}` : ""}`}
                  aria-pressed={statusFilter === "waiting"}
                  onClick={() => setStatusFilter("waiting")}
                >
                  Waiting ({rollup.waiting})
                </button>
              )}
            </fieldset>
          )}
        </div>

        {boundSpace !== undefined && (
          <div className={styles.actionRow}>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => onLinkExistingToRoom(boundSpace.id)}
            >
              Link existing
            </button>
            <button
              type="button"
              className={styles.primaryBtn}
              onClick={() => onOpenNewInSpace(boundSpace.id)}
            >
              New
            </button>
          </div>
        )}

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>Items here</h3>
          {filteredDirect.length === 0 ? (
            <p className={styles.emptyText}>
              {combinedDirect.length === 0
                ? "No items directly linked to this room yet."
                : "No direct items match this filter."}
            </p>
          ) : (
            <ul className={styles.itemList}>
              {filteredDirect.map(({ item, priority, liveStatus }) => (
                <li key={item.id} className={styles.itemRow}>
                  <div className={styles.itemRowTop}>
                    <button
                      type="button"
                      className={styles.itemMainBtn}
                      onClick={() => onInspectEntity(item.id)}
                    >
                      <span className={styles.itemTitle} title={item.title}>
                        {item.title}
                      </span>
                    </button>
                    {boundSpace !== undefined && (
                      <button
                        type="button"
                        className={styles.unlinkIconBtn}
                        aria-label="Unlink from this room"
                        title="Unlink from this room"
                        onClick={() => onUnlinkFromRoom(item.id, boundSpace.id)}
                      >
                        <Unlink size={15} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <div className={styles.pillGroup}>
                    <span className={priorityClassName(priority)}>{priority}</span>
                    <span className={statusToneClassName(liveStatus.tone, liveStatus.label)}>
                      {liveStatus.label}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>Via deliverables</h3>
          {filteredViaDeliverables.length === 0 ? (
            <p className={styles.emptyText}>
              {viaDeliverableTasks.length === 0
                ? "No tasks reaching this room via deliverables."
                : "No deliverable tasks match this filter."}
            </p>
          ) : (
            <ul className={styles.itemList}>
              {filteredViaDeliverables.map(({ task, priority, deliverableTitles, liveStatus }) => (
                <li key={task.id} className={styles.itemRow}>
                  <div className={styles.itemRowTop}>
                    <button
                      type="button"
                      className={styles.itemMainBtn}
                      onClick={() => onInspectEntity(task.id)}
                    >
                      <span
                        className={styles.itemTitle}
                        title={`${task.title} (${deliverableTitles.join(", ")})`}
                      >
                        {task.title}
                      </span>
                    </button>
                  </div>
                  <div className={styles.pillGroup}>
                    <span className={priorityClassName(priority)}>{priority}</span>
                    <span className={statusToneClassName(liveStatus.tone, liveStatus.label)}>
                      {liveStatus.label}
                    </span>
                    <span className={styles.viaLabel} title={deliverableTitles.join(", ")}>
                      via {deliverableTitles[0]}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>Components</h3>
          {roomComponents.length === 0 ? (
            <p className={styles.emptyText}>No components mapped in this room.</p>
          ) : (
            <ul className={styles.itemList}>
              {roomComponents.map((comp) => {
                const fixture =
                  comp.bound_entity_id !== undefined
                    ? getOwnRecordValue(graph.fixtures, comp.bound_entity_id)
                    : undefined;
                const displayName = fixture?.title ?? comp.label;
                return (
                  <li key={comp.id} className={styles.itemRow}>
                    <div className={styles.itemRowTop}>
                      <button
                        type="button"
                        className={styles.itemMainBtn}
                        onClick={() => onFocusRegion(comp.id)}
                      >
                        <span className={styles.itemTitle} title={displayName}>
                          {displayName}
                        </span>
                      </button>
                      {comp.status === "suggested" && (
                        <span className={styles.statusPill}>Suggested</span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </>
    );
  };

  const renderComponentDetails = (region: Region) => {
    if (region.status === "suggested") {
      return (
        <>
          <div className={styles.headerBlock}>
            <div className={styles.headerRow}>
              <h2 className={styles.title} title={region.label}>
                {region.label}
              </h2>
              <span className={styles.chip}>
                <span className={styles.chipText}>Suggested</span>
              </span>
            </div>
          </div>

          <div className={styles.suggestedCallout}>
            {suppressSuggestedConfirm ? (
              <span>Use the review queue above to confirm, reject, or edit this component.</span>
            ) : (
              <>
                <span>Confirm to add work</span>
                <div className={styles.actionRow}>
                  <button
                    type="button"
                    className={styles.primaryBtn}
                    onClick={() => {
                      const resolved = resolveFixtureSpace(graph, region);
                      if ("needs_space" in resolved) {
                        openPicker({ kind: "confirm_suggested_space", region });
                      } else {
                        onConfirmSuggestedRegion(region.id, resolved.space_id);
                      }
                    }}
                  >
                    Confirm
                  </button>
                </div>
              </>
            )}
          </div>
        </>
      );
    }

    const fixture =
      region.bound_entity_id !== undefined
        ? getOwnRecordValue(graph.fixtures, region.bound_entity_id)
        : undefined;

    if (fixture === undefined) {
      const trimmedTitle = newFixtureTitle.trim();
      return (
        <>
          <div className={styles.headerBlock}>
            <h2 className={styles.title} title={region.label}>
              {region.label}
            </h2>
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor={fixtureTitleInputId} className={styles.fieldLabel}>
              Fixture name
            </label>
            <input
              id={fixtureTitleInputId}
              type="text"
              className={styles.textInput}
              value={newFixtureTitle}
              onChange={(event) => setNewFixtureTitle(event.target.value)}
            />
          </div>

          <div className={styles.actionRow}>
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={trimmedTitle.length === 0}
              onClick={() => {
                const resolved = resolveFixtureSpace(graph, region);
                if ("needs_space" in resolved) {
                  openPicker({
                    kind: "create_fixture_space",
                    region,
                    title: trimmedTitle,
                  });
                } else {
                  onCreateFixtureForRegion(region.id, trimmedTitle, resolved.space_id);
                }
              }}
            >
              Create fixture
            </button>
          </div>
        </>
      );
    }

    const parentSpace = getOwnRecordValue(graph.spaces, fixture.space_id);
    const mismatch = mismatchWarnings.find(
      (w) => w.region_id === region.id && w.fixture_id === fixture.id,
    );
    const expectedRoomTitle =
      mismatch !== undefined
        ? (getOwnRecordValue(graph.spaces, mismatch.expected_space_id)?.title ??
          mismatch.expected_space_id)
        : null;

    const targetingDeliverables: Deliverable[] = [];
    const seenDelIds = new Set<EntityId>();
    for (const edge of graph.edges.targets) {
      if (edge.fixture_id !== fixture.id || seenDelIds.has(edge.deliverable_id)) continue;
      const del = getOwnRecordValue(graph.deliverables, edge.deliverable_id);
      if (del !== undefined) {
        seenDelIds.add(del.id);
        targetingDeliverables.push(del);
      }
    }

    return (
      <>
        <div className={styles.headerBlock}>
          <div className={styles.headerRow}>
            <h2 className={styles.title} title={fixture.title}>
              {fixture.title}
            </h2>
            {parentSpace !== undefined && (
              <span className={styles.chip}>
                <span className={styles.chipText} title={parentSpace.title}>
                  {parentSpace.title}
                </span>
              </span>
            )}
          </div>
        </div>

        {mismatch !== undefined && expectedRoomTitle !== null && (
          <div className={styles.mismatchCallout} role="status">
            <span>{mismatch.message}</span>
            <div>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => onMoveFixtureToRoom(fixture.id, mismatch.expected_space_id)}
              >
                Move to {expectedRoomTitle}
              </button>
            </div>
          </div>
        )}

        <div className={styles.actionRow}>
          <button
            type="button"
            className={styles.primaryBtn}
            onClick={() => onOpenAddWork(fixture.id)}
          >
            + Add work
          </button>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => onLinkExistingDeliverableToFixture(fixture.id)}
          >
            Link existing deliverable
          </button>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => onInspectEntity(fixture.id)}
          >
            Fixture details
          </button>
        </div>

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>Work on this</h3>
          {targetingDeliverables.length === 0 ? (
            <p className={styles.emptyText}>No deliverables targeting this component yet.</p>
          ) : (
            <ul className={styles.itemList}>
              {targetingDeliverables.map((del) => {
                const delPriority =
                  getOwnRecordValue(derived.deliverables, del.id)?.effective_priority ??
                  del.priority;
                const delStatus = getLiveStatusInfo(graph, derived, del.id);
                const fulfillingTasks: Task[] = [];
                for (const edge of graph.edges.fulfills) {
                  if (edge.deliverable_id !== del.id) continue;
                  const t = getOwnRecordValue(graph.tasks, edge.task_id);
                  if (t !== undefined) {
                    fulfillingTasks.push(t);
                  }
                }
                return (
                  <li key={del.id} className={styles.itemRow}>
                    <div className={styles.itemRowTop}>
                      <button
                        type="button"
                        className={styles.itemMainBtn}
                        onClick={() => onInspectEntity(del.id)}
                      >
                        <span className={styles.itemTitle} title={del.title}>
                          {del.title}
                        </span>
                      </button>
                      <button
                        type="button"
                        className={styles.unlinkIconBtn}
                        aria-label="Unlink from this fixture"
                        title="Unlink from this fixture"
                        onClick={() => onUnlinkFromFixture(del.id, fixture.id)}
                      >
                        <Unlink size={15} aria-hidden="true" />
                      </button>
                    </div>
                    <div className={styles.pillGroup}>
                      <span className={priorityClassName(delPriority)}>{delPriority}</span>
                      <span className={statusToneClassName(delStatus.tone, delStatus.label)}>
                        {delStatus.label}
                      </span>
                    </div>
                    {fulfillingTasks.length > 0 && (
                      <div className={styles.subList}>
                        {fulfillingTasks.map((task) => {
                          const taskPriority =
                            getOwnRecordValue(derived.tasks, task.id)?.effective_priority ??
                            task.priority;
                          const taskStatus = getLiveStatusInfo(graph, derived, task.id);
                          return (
                            <div key={task.id} className={styles.subRow}>
                              <button
                                type="button"
                                className={styles.itemMainBtn}
                                onClick={() => onInspectEntity(task.id)}
                              >
                                <span className={styles.itemTitle} title={task.title}>
                                  {task.title}
                                </span>
                              </button>
                              <div className={styles.pillGroup}>
                                <span className={priorityClassName(taskPriority)}>
                                  {taskPriority}
                                </span>
                                <span
                                  className={statusToneClassName(taskStatus.tone, taskStatus.label)}
                                >
                                  {taskStatus.label}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </>
    );
  };

  const renderUnmappedTab = () => (
    <>
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Not on the map yet</h3>
        {unmappedItems.length === 0 ? (
          <p className={styles.emptyText}>Every open task and deliverable is on the map.</p>
        ) : (
          <ul className={styles.itemList}>
            {unmappedItems.map((item) => (
              <li key={item.id} className={styles.itemRow}>
                <div className={styles.itemRowTop}>
                  <button
                    type="button"
                    className={styles.itemMainBtn}
                    onClick={() => onInspectEntity(item.id)}
                  >
                    <span className={styles.itemTitle} title={item.title}>
                      {item.title}
                    </span>
                  </button>
                </div>
                <div className={styles.pillGroup}>
                  <span className={priorityClassName(item.effective_priority)}>
                    {item.effective_priority}
                  </span>
                  <span className={styles.statusPill}>
                    {item.type === "deliverable" ? "Deliverable" : "Task"}
                  </span>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => onStartLinkOnMap(item.id)}
                  >
                    Link on map
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {unroomedFixtures.length > 0 && (
        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>No room</h3>
          <ul className={styles.itemList}>
            {unroomedFixtures.map((fixture) => (
              <li key={fixture.id} className={styles.itemRow}>
                <div className={styles.itemRowTop}>
                  <button
                    type="button"
                    className={styles.itemMainBtn}
                    onClick={() => onInspectEntity(fixture.id)}
                  >
                    <span className={styles.itemTitle} title={fixture.title}>
                      {fixture.title}
                    </span>
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() =>
                      openPicker({
                        kind: "move_fixture_space",
                        fixtureId: fixture.id,
                        fixtureTitle: fixture.title,
                      })
                    }
                  >
                    Move to room
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );

  const renderPickerModal = () => {
    if (activePicker === null) return null;

    const targetLabel =
      activePicker.kind === "bind_room"
        ? activePicker.region.label
        : activePicker.kind === "move_fixture_space"
          ? activePicker.fixtureTitle
          : activePicker.region.label;

    const sortedSpaces = sortSpacesForPicker(allSpaces, targetLabel, pickerSearch);

    const pickerTitle =
      activePicker.kind === "bind_room"
        ? `Bind "${activePicker.region.label}" to Space`
        : activePicker.kind === "move_fixture_space"
          ? `Move "${activePicker.fixtureTitle}" to room`
          : `Pick a room for "${targetLabel}"`;

    const handleSelectSpace = (spaceId: EntityId) => {
      const current = activePicker;
      setActivePicker(null);
      if (current.kind === "bind_room") {
        onBindRoomToSpace(current.region.id, { mode: "bind_existing", space_id: spaceId });
      } else if (current.kind === "create_fixture_space") {
        onCreateFixtureForRegion(current.region.id, current.title, spaceId);
      } else if (current.kind === "confirm_suggested_space") {
        onConfirmSuggestedRegion(current.region.id, spaceId);
      } else {
        onMoveFixtureToRoom(current.fixtureId, spaceId);
      }
    };

    const trimmedNewSpace = newSpaceTitle.trim();

    return (
      <div className={styles.pickerBackdrop} role="presentation">
        <div
          className={styles.pickerCard}
          role="dialog"
          aria-modal="true"
          aria-labelledby="region-panel-picker-title"
        >
          <h3 id="region-panel-picker-title" className={styles.pickerTitle}>
            {pickerTitle}
          </h3>
          <input
            type="search"
            className={styles.textInput}
            placeholder="Search spaces..."
            aria-label="Search spaces"
            value={pickerSearch}
            onChange={(event) => setPickerSearch(event.target.value)}
          />
          <div className={styles.pickerList}>
            {sortedSpaces.map((space) => (
              <button
                key={space.id}
                type="button"
                className={styles.pickerOption}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => handleSelectSpace(space.id)}
              >
                <span className={styles.pickerOptionLabel} title={space.title}>
                  {space.title}
                </span>
              </button>
            ))}
            {sortedSpaces.length === 0 && <p className={styles.emptyText}>No matching spaces.</p>}
          </div>

          {activePicker.kind === "bind_room" && (
            <div className={styles.pickerDivider}>
              <label htmlFor={newSpaceTitleId} className={styles.fieldLabel}>
                Or create a new Space
              </label>
              <input
                id={newSpaceTitleId}
                type="text"
                className={styles.textInput}
                value={newSpaceTitle}
                onChange={(event) => setNewSpaceTitle(event.target.value)}
              />
              <button
                type="button"
                className={styles.primaryBtn}
                disabled={trimmedNewSpace.length === 0}
                onClick={() => {
                  const regionId = activePicker.region.id;
                  setActivePicker(null);
                  onBindRoomToSpace(regionId, { mode: "create_space", title: trimmedNewSpace });
                }}
              >
                Create Space
              </button>
            </div>
          )}

          <div className={styles.actionRow}>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => setActivePicker(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    );
  };

  const containerClassName = isDesktop
    ? styles.panelDesktop
    : `${styles.panelMobile}${mobileExpanded ? ` ${styles.panelMobileExpanded}` : ""}`;

  return (
    <>
      <aside className={containerClassName} aria-label="Blueprint region panel">
        <div className={styles.topBar}>
          <div className={styles.tabList} role="tablist" aria-label="Blueprint panel sections">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "details"}
              className={`${styles.tabBtn}${activeTab === "details" ? ` ${styles.tabBtnActive}` : ""}`}
              onClick={() => onChangeTab("details")}
            >
              <span className={styles.tabLabel}>Details</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "unmapped"}
              aria-label={`Not on the map yet (${unmappedItems.length})`}
              title="Not on the map yet"
              className={`${styles.tabBtn}${activeTab === "unmapped" ? ` ${styles.tabBtnActive}` : ""}`}
              onClick={() => onChangeTab("unmapped")}
            >
              <span className={styles.tabLabel}>Unmapped</span>
              <span className={styles.tabBadge}>
                {unmappedItems.length > 99 ? "99+" : unmappedItems.length}
              </span>
            </button>
          </div>
          {!isDesktop && (
            <button
              type="button"
              className={styles.iconBtn}
              aria-label={mobileExpanded ? "Collapse sheet" : "Expand sheet"}
              onClick={() => setMobileExpanded((prev) => !prev)}
            >
              {mobileExpanded ? "▾" : "▴"}
            </button>
          )}
          <button
            type="button"
            className={styles.iconBtn}
            aria-label="Close panel"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className={styles.scrollBody}>
          {activeTab === "unmapped" ? (
            renderUnmappedTab()
          ) : selectedRegion === undefined ? (
            <p className={styles.emptyText}>
              Select a room or component on the map to inspect its work.
            </p>
          ) : selectedRegion.kind === "room" ? (
            renderRoomDetails(selectedRegion)
          ) : (
            renderComponentDetails(selectedRegion)
          )}
        </div>
      </aside>
      {renderPickerModal()}
    </>
  );
}

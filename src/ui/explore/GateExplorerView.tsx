import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Lock,
  PauseCircle,
  Plus,
  Unlock,
  User,
  Zap,
} from "lucide-react";
import type React from "react";
import { useMemo } from "react";
import {
  type CasaOpsGraph,
  type Contact,
  compareIds,
  compareStringsDeterministic,
  type DerivedGateState,
  type EntityId,
  type Gate,
  getEntityTitle,
  getOwnRecordValue,
  type IsoDate,
  isResolvedTask,
  type Priority,
  rankPriority,
  type Task,
} from "../../domain";
import { diffIsoDays, formatCheckInDate, formatUnlockDate } from "../format/dates";
import {
  BALL_IN_COURT_LABELS,
  describeGateUnlockGuard,
  EXPLORE_PERSPECTIVE_META,
  formatPriorityTooltip,
} from "../format/labels";
import { useCasaOpsApp } from "../state/context";
import styles from "./GateExplorerView.module.css";
import { toggleCollapsedId } from "./sessionState";

interface DepthStyle extends React.CSSProperties {
  "--depth": string;
}

interface DelegatedSummary {
  readonly tasks: readonly Task[];
  readonly turnLabel: string;
  readonly earliestOverdueText: string | null;
}

interface FlattenedGateRow {
  readonly gate: Gate;
  readonly derivedGate: DerivedGateState;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly isExpanded: boolean;
  readonly parentPathCue: string | null;
  readonly delegated: DelegatedSummary | null;
  readonly blockedAdvancingTasks: readonly Task[];
  readonly pausedAdvancingTasks: readonly Task[];
  readonly linkedContacts: readonly Contact[];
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

function getGateBucket(gate: Gate, derivedGate: DerivedGateState): number {
  if (gate.status === "unlocked") {
    return 2;
  }
  if (derivedGate.is_ready_to_unlock) {
    return 0;
  }
  return 1;
}

function compareGates(
  a: Gate,
  b: Gate,
  derivedGates: Readonly<Record<EntityId, DerivedGateState>>,
): number {
  const da = getOwnRecordValue(derivedGates, a.id);
  const db = getOwnRecordValue(derivedGates, b.id);
  if (da !== undefined && db !== undefined) {
    const bucketDiff = getGateBucket(a, da) - getGateBucket(b, db);
    if (bucketDiff !== 0) {
      return bucketDiff;
    }
    const prioDiff = rankPriority(da.effective_priority) - rankPriority(db.effective_priority);
    if (prioDiff !== 0) {
      return prioDiff;
    }
    const blastDiff = db.blast_radius.total - da.blast_radius.total;
    if (blastDiff !== 0) {
      return blastDiff;
    }
  }

  if (a.unlock_date !== null && b.unlock_date === null) {
    return -1;
  }
  if (a.unlock_date === null && b.unlock_date !== null) {
    return 1;
  }
  if (a.unlock_date !== null && b.unlock_date !== null) {
    const dateCmp = compareStringsDeterministic(a.unlock_date, b.unlock_date);
    if (dateCmp !== 0) {
      return dateCmp;
    }
  }

  const titleCmp = compareStringsDeterministic(a.title, b.title);
  return titleCmp !== 0 ? titleCmp : compareIds(a.id, b.id);
}

function buildGateParentPath(graph: CasaOpsGraph, gateId: EntityId): string {
  const parts: string[] = [];
  const visited = new Set<EntityId>();
  let current = getOwnRecordValue(graph.gates, gateId);

  while (current !== undefined && !visited.has(current.id)) {
    visited.add(current.id);
    parts.push(current.title);
    current =
      current.parent_id !== null ? getOwnRecordValue(graph.gates, current.parent_id) : undefined;
  }

  parts.reverse();
  return parts.join(" / ");
}

function collectGateAncestorIds(graph: CasaOpsGraph, gate: Gate): ReadonlySet<EntityId> {
  const ids = new Set<EntityId>();
  let current: Gate | undefined = gate;
  while (current !== undefined && !ids.has(current.id)) {
    ids.add(current.id);
    current =
      current.parent_id !== null ? getOwnRecordValue(graph.gates, current.parent_id) : undefined;
  }
  return ids;
}

function computeDelegatedSummary(
  gate: Gate,
  derivedGate: DerivedGateState,
  graph: CasaOpsGraph,
  today: IsoDate,
): DelegatedSummary | null {
  if (gate.status !== "locked" || !derivedGate.is_delegated) {
    return null;
  }
  const tasks: Task[] = [];
  for (const taskId of derivedGate.delegated_to_task_ids) {
    const task = getOwnRecordValue(graph.tasks, taskId);
    if (task !== undefined) {
      tasks.push(task);
    }
  }
  if (tasks.length === 0) {
    return null;
  }

  const hasMe = tasks.some((t) => t.ball_in_court === "me");
  const hasExternal = tasks.some((t) => t.ball_in_court === "external");
  const turnLabel = hasMe && hasExternal ? "My Turn + Waiting" : hasMe ? "My Turn" : "Waiting";

  const overdueDates: IsoDate[] = [];
  if (gate.follow_up_date !== null && gate.follow_up_date <= today) {
    overdueDates.push(gate.follow_up_date);
  }
  for (const task of tasks) {
    if (task.follow_up_date !== null && task.follow_up_date <= today) {
      overdueDates.push(task.follow_up_date);
    }
  }

  let earliestOverdueText: string | null = null;
  if (overdueDates.length > 0) {
    overdueDates.sort(compareStringsDeterministic);
    const earliest = overdueDates[0];
    if (earliest !== undefined) {
      const diff = diffIsoDays(earliest, today);
      earliestOverdueText = diff < 0 ? `Overdue ${Math.abs(diff)}d` : "Due today";
    }
  }

  return {
    tasks,
    turnLabel,
    earliestOverdueText,
  };
}

export function GateExplorerView(): React.JSX.Element {
  const {
    graph,
    derived,
    today,
    isEmpty,
    exploreSession,
    updateExploreSession,
    inspectEntity,
    pushInspectEntity,
    openCapture,
    openImportModal,
    loadSampleHousehold,
    completeOrUnlock,
  } = useCasaOpsApp();

  const meta = EXPLORE_PERSPECTIVE_META.gates;
  const allGates = useMemo(() => Object.values(graph.gates), [graph.gates]);

  const { activeRows, unlockedRows, unlockedRootCount, umbrellaGateIds } = useMemo(() => {
    const childrenByParent = new Map<EntityId | null, Gate[]>();
    for (const gate of allGates) {
      const parentKey =
        gate.parent_id !== null && getOwnRecordValue(graph.gates, gate.parent_id) !== undefined
          ? gate.parent_id
          : null;
      const list = childrenByParent.get(parentKey);
      if (list !== undefined) {
        list.push(gate);
      } else {
        childrenByParent.set(parentKey, [gate]);
      }
    }

    for (const list of childrenByParent.values()) {
      list.sort((a, b) => compareGates(a, b, derived.gates));
    }

    const umbrellas: EntityId[] = [];
    for (const gate of allGates) {
      const children = childrenByParent.get(gate.id);
      if (children !== undefined && children.length > 0) {
        umbrellas.push(gate.id);
      }
    }
    umbrellas.sort(compareIds);

    // Index linked contacts per gate
    const contactsByGate = new Map<EntityId, Contact[]>();
    for (const edge of graph.edges.has_contact) {
      if (getOwnRecordValue(graph.gates, edge.entity_id) === undefined) {
        continue;
      }
      const contact = getOwnRecordValue(graph.contacts, edge.contact_id);
      if (contact === undefined) {
        continue;
      }
      const list = contactsByGate.get(edge.entity_id);
      if (list !== undefined) {
        if (!list.some((c) => c.id === contact.id)) {
          list.push(contact);
        }
      } else {
        contactsByGate.set(edge.entity_id, [contact]);
      }
    }
    for (const list of contactsByGate.values()) {
      list.sort((a, b) => {
        const nameCmp = compareStringsDeterministic(a.name, b.name);
        return nameCmp !== 0 ? nameCmp : compareIds(a.id, b.id);
      });
    }

    const collapsedSet = new Set<EntityId>(exploreSession.collapsedGateIds);

    const buildRowsForRoots = (roots: readonly Gate[]): FlattenedGateRow[] => {
      const result: FlattenedGateRow[] = [];

      const flatten = (gate: Gate, depth: number, visited: Set<EntityId>): void => {
        if (visited.has(gate.id)) {
          return;
        }
        const derivedGate = getOwnRecordValue(derived.gates, gate.id);
        if (derivedGate === undefined) {
          return;
        }
        visited.add(gate.id);

        const children = childrenByParent.get(gate.id) ?? [];
        const hasChildren = children.length > 0;
        const isExpanded = !collapsedSet.has(gate.id);
        const parentPathCue =
          depth >= 4 && gate.parent_id !== null ? buildGateParentPath(graph, gate.parent_id) : null;
        const delegated = computeDelegatedSummary(gate, derivedGate, graph, today);

        const blockedAdvancingTasks: Task[] = [];
        const pausedAdvancingTasks: Task[] = [];
        if (gate.status === "locked") {
          const ancestorIds = collectGateAncestorIds(graph, gate);
          const seenTaskIds = new Set<EntityId>();
          for (const edge of graph.edges.advances) {
            if (!ancestorIds.has(edge.gate_id) || seenTaskIds.has(edge.task_id)) {
              continue;
            }
            seenTaskIds.add(edge.task_id);
            const task = getOwnRecordValue(graph.tasks, edge.task_id);
            const dTask = getOwnRecordValue(derived.tasks, edge.task_id);
            if (task === undefined || dTask === undefined || isResolvedTask(task)) {
              continue;
            }
            if (dTask.is_effectively_deferred) {
              pausedAdvancingTasks.push(task);
            } else if (dTask.is_blocked) {
              blockedAdvancingTasks.push(task);
            }
          }
          const sortTasks = (a: Task, b: Task) => {
            const cmp = compareStringsDeterministic(a.title, b.title);
            return cmp !== 0 ? cmp : compareIds(a.id, b.id);
          };
          blockedAdvancingTasks.sort(sortTasks);
          pausedAdvancingTasks.sort(sortTasks);
        }

        result.push({
          gate,
          derivedGate,
          depth,
          hasChildren,
          isExpanded,
          parentPathCue,
          delegated,
          blockedAdvancingTasks,
          pausedAdvancingTasks,
          linkedContacts: contactsByGate.get(gate.id) ?? [],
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
      return result;
    };

    const roots = childrenByParent.get(null) ?? [];
    const activeRoots = roots.filter((g) => g.status === "locked");
    const unlockedRoots = roots.filter((g) => g.status === "unlocked");

    return {
      activeRows: buildRowsForRoots(activeRoots),
      unlockedRows: buildRowsForRoots(unlockedRoots),
      unlockedRootCount: unlockedRoots.length,
      umbrellaGateIds: umbrellas,
    };
  }, [allGates, derived.gates, derived.tasks, exploreSession.collapsedGateIds, graph, today]);

  const visibleUmbrellas = useMemo(
    () =>
      [...activeRows, ...(exploreSession.resolvedSectionExpanded.gates ? unlockedRows : [])].filter(
        (row) => row.hasChildren,
      ),
    [activeRows, exploreSession.resolvedSectionExpanded.gates, unlockedRows],
  );
  const allUmbrellasCollapsed =
    visibleUmbrellas.length > 0 && visibleUmbrellas.every((row) => !row.isExpanded);
  const isUnlockedExpanded = exploreSession.resolvedSectionExpanded.gates;

  const handleToggleAll = () => {
    updateExploreSession((prev) => ({
      ...prev,
      collapsedGateIds: allUmbrellasCollapsed ? [] : umbrellaGateIds,
    }));
  };

  const handleToggleGate = (gateId: EntityId) => {
    updateExploreSession((prev) => ({
      ...prev,
      collapsedGateIds: toggleCollapsedId(prev.collapsedGateIds, gateId),
    }));
  };

  const handleToggleUnlockedSection = () => {
    updateExploreSession((prev) => ({
      ...prev,
      resolvedSectionExpanded: {
        ...prev.resolvedSectionExpanded,
        gates: !prev.resolvedSectionExpanded.gates,
      },
    }));
  };

  const handleOpenAdvancingTasks = (gateId: EntityId, tasks: readonly Task[]) => {
    const singleTask = tasks[0];
    if (tasks.length === 1 && singleTask !== undefined) {
      inspectEntity(gateId);
      pushInspectEntity(singleTask.id);
      return;
    }
    inspectEntity(gateId, "advances-actions");
  };

  const renderGateRow = (row: FlattenedGateRow): React.JSX.Element => {
    const { gate, derivedGate } = row;
    const clampedDepth = Math.min(row.depth, 4);
    const itemStyle: DepthStyle = { "--depth": String(clampedDepth) };

    const totalSubGates = derivedGate.unlocked_sub_gate_count + derivedGate.locked_sub_gate_count;
    const prioritySourceTitle =
      derivedGate.priority_source_id !== null
        ? getEntityTitle(graph, derivedGate.priority_source_id)
        : null;
    const priorityTooltip = formatPriorityTooltip(
      derivedGate.effective_priority,
      derivedGate.is_priority_inherited,
      prioritySourceTitle,
    );

    const statusBadge =
      gate.status === "unlocked"
        ? {
            label: "Unlocked",
            className: styles.pillReady,
            icon: <Unlock size={12} aria-hidden="true" />,
          }
        : derivedGate.is_ready_to_unlock
          ? {
              label: "Ready to Unlock",
              className: styles.pillReady,
              icon: <CheckCircle2 size={12} aria-hidden="true" />,
            }
          : derivedGate.is_date_only_wait
            ? {
                label: "Upcoming",
                className: styles.pillCalendar,
                icon: <Calendar size={12} aria-hidden="true" />,
              }
            : derivedGate.is_blocked
              ? {
                  label: "Blocked",
                  className: styles.pillBlocked,
                  icon: <AlertTriangle size={12} aria-hidden="true" />,
                }
              : {
                  label: "Locked",
                  className: "",
                  icon: <Lock size={12} aria-hidden="true" />,
                };

    const unlockDateInfo =
      gate.status === "locked" && gate.unlock_date !== null
        ? formatUnlockDate(gate.unlock_date, today)
        : null;
    const checkInInfo =
      gate.status === "locked" && gate.follow_up_date !== null
        ? formatCheckInDate(
            gate.follow_up_date,
            today,
            gate.ball_in_court === "external" ? "waiting" : "do-now",
          )
        : null;

    const canUnlockNow =
      gate.status === "locked" &&
      !derivedGate.is_blocked &&
      derivedGate.locked_sub_gate_count === 0;
    const canUnlockEarly =
      gate.status === "locked" &&
      derivedGate.is_date_only_wait &&
      derivedGate.locked_sub_gate_count === 0;
    const guardCopy =
      gate.status === "locked" && !canUnlockNow && !canUnlockEarly
        ? describeGateUnlockGuard(derivedGate.blocking_reasons, derivedGate.locked_sub_gate_count)
        : null;
    const guardId = `gate-guard-${gate.id}`;

    return (
      <li
        key={gate.id}
        className={styles.treeItem}
        style={itemStyle}
        aria-label={gate.title}
        data-gate-id={gate.id}
        data-depth={String(row.depth)}
      >
        <div className={styles.rowCard}>
          <div className={styles.rowTop}>
            {row.hasChildren && (
              <button
                type="button"
                className={styles.chevronButton}
                aria-expanded={row.isExpanded}
                aria-label={row.isExpanded ? `Collapse ${gate.title}` : `Expand ${gate.title}`}
                onClick={() => handleToggleGate(gate.id)}
              >
                {row.isExpanded ? (
                  <ChevronDown size={18} aria-hidden="true" />
                ) : (
                  <ChevronRight size={18} aria-hidden="true" />
                )}
              </button>
            )}

            <button
              type="button"
              className={styles.rowBodyButton}
              aria-label={`Open ${gate.title}`}
              onClick={() => inspectEntity(gate.id)}
            >
              {row.parentPathCue !== null && row.parentPathCue !== "" && (
                <span className={styles.parentPathCue}>{row.parentPathCue}</span>
              )}

              <span className={styles.titleRow}>
                <span className={styles.gateTitle}>{gate.title}</span>
              </span>

              <span className={styles.badgeRow}>
                <span className={`${styles.pill} ${statusBadge.className}`}>
                  {statusBadge.icon}
                  <span>{statusBadge.label}</span>
                </span>

                <span
                  className={`${styles.pill} ${getPriorityClass(derivedGate.effective_priority)}`}
                  title={priorityTooltip}
                >
                  {derivedGate.is_priority_inherited
                    ? `${derivedGate.effective_priority} · raised`
                    : derivedGate.effective_priority}
                </span>

                {totalSubGates > 0 && (
                  <span className={styles.pill}>
                    {derivedGate.unlocked_sub_gate_count} of {totalSubGates} sub-gates unlocked
                  </span>
                )}

                {gate.status === "locked" &&
                  !derivedGate.is_delegated &&
                  !derivedGate.is_blocked && (
                    <span className={styles.pill}>{BALL_IN_COURT_LABELS[gate.ball_in_court]}</span>
                  )}

                {unlockDateInfo !== null && (
                  <span
                    className={`${styles.pill} ${
                      unlockDateInfo.tone === "ready" ? styles.pillReady : styles.pillCalendar
                    }`}
                  >
                    <Calendar size={12} aria-hidden="true" />
                    <span>{unlockDateInfo.text}</span>
                  </span>
                )}

                {checkInInfo !== null && (
                  <span
                    className={`${styles.pill} ${
                      checkInInfo.tone === "overdue"
                        ? styles.pillOverdue
                        : checkInInfo.tone === "nudge"
                          ? styles.pillNudge
                          : ""
                    }`}
                  >
                    <Clock size={12} aria-hidden="true" />
                    <span>Check-in: {checkInInfo.text}</span>
                  </span>
                )}

                {derivedGate.blast_radius.total > 0 && (
                  <span className={styles.pill}>
                    Holds {derivedGate.blast_radius.total}{" "}
                    {derivedGate.blast_radius.total === 1 ? "item" : "items"}
                  </span>
                )}
              </span>
            </button>
          </div>

          {(row.delegated !== null ||
            row.blockedAdvancingTasks.length > 0 ||
            row.pausedAdvancingTasks.length > 0 ||
            row.linkedContacts.length > 0) && (
            <div className={styles.interactiveRow}>
              {row.delegated !== null && (
                <button
                  type="button"
                  className={styles.pillButton}
                  onClick={() => handleOpenAdvancingTasks(gate.id, row.delegated?.tasks ?? [])}
                >
                  <Zap size={12} aria-hidden="true" />
                  <span>
                    Tracked via {row.delegated.tasks.length} active{" "}
                    {row.delegated.tasks.length === 1 ? "action" : "actions"} ·{" "}
                    {row.delegated.turnLabel}
                  </span>
                  {row.delegated.earliestOverdueText !== null && (
                    <span className={styles.overdueInline}>
                      {row.delegated.earliestOverdueText}
                    </span>
                  )}
                </button>
              )}

              {row.blockedAdvancingTasks.length > 0 && (
                <button
                  type="button"
                  className={`${styles.pillButton} ${styles.pillButtonAlert}`}
                  onClick={() => handleOpenAdvancingTasks(gate.id, row.blockedAdvancingTasks)}
                >
                  <AlertTriangle size={12} aria-hidden="true" />
                  <span>
                    {row.blockedAdvancingTasks.length} advancing{" "}
                    {row.blockedAdvancingTasks.length === 1 ? "action" : "actions"} blocked
                  </span>
                </button>
              )}

              {row.pausedAdvancingTasks.length > 0 && (
                <button
                  type="button"
                  className={styles.pillButton}
                  onClick={() => handleOpenAdvancingTasks(gate.id, row.pausedAdvancingTasks)}
                >
                  <PauseCircle size={12} aria-hidden="true" />
                  <span>
                    {row.pausedAdvancingTasks.length} advancing{" "}
                    {row.pausedAdvancingTasks.length === 1 ? "action" : "actions"} paused
                  </span>
                </button>
              )}

              {row.linkedContacts.map((contact) => (
                <button
                  key={contact.id}
                  type="button"
                  className={styles.contactChip}
                  onClick={() => inspectEntity(contact.id)}
                >
                  <User size={12} aria-hidden="true" />
                  <span>{contact.name}</span>
                </button>
              ))}
            </div>
          )}

          {gate.status === "locked" && (
            <div className={styles.actionRow}>
              {canUnlockNow ? (
                <button
                  type="button"
                  className={styles.unlockButton}
                  onClick={() => void completeOrUnlock(gate.id)}
                >
                  <Unlock size={14} aria-hidden="true" />
                  <span>Unlock</span>
                </button>
              ) : canUnlockEarly ? (
                <button
                  type="button"
                  className={styles.unlockEarlyButton}
                  onClick={() => void completeOrUnlock(gate.id)}
                >
                  <Unlock size={14} aria-hidden="true" />
                  <span>Unlock Early</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className={styles.disabledUnlockButton}
                    aria-disabled="true"
                    aria-describedby={guardId}
                    onClick={(event) => {
                      event.preventDefault();
                    }}
                  >
                    <Lock size={14} aria-hidden="true" />
                    <span>Unlock</span>
                  </button>
                  <p id={guardId} className={styles.guardText}>
                    {guardCopy ?? "Cannot unlock yet"}
                  </p>
                </>
              )}
            </div>
          )}
        </div>
      </li>
    );
  };

  return (
    <section className={styles.container} aria-label={meta.label}>
      <header className={styles.header}>
        <div className={styles.titleGroup}>
          <h2 className={styles.title}>{meta.label}</h2>
          <p className={styles.hint}>{meta.hint}</p>
        </div>
        <div className={styles.headerActions}>
          {umbrellaGateIds.length > 0 && (
            <button type="button" className={styles.secondaryButton} onClick={handleToggleAll}>
              {allUmbrellasCollapsed ? "Expand all" : "Collapse all"}
            </button>
          )}
          <button
            type="button"
            className={styles.primaryButton}
            onClick={() => openCapture({ initialEntityType: "gate" })}
          >
            <Plus size={16} aria-hidden="true" />
            <span>+ New Gate</span>
          </button>
        </div>
      </header>

      {isEmpty ? (
        <div className={styles.emptyCard}>
          <h3 className={styles.emptyTitle}>Track external blockers and dates</h3>
          <p className={styles.emptyBody}>
            No gates added yet — create your first Gate or load the sample household to explore.
          </p>
          <div className={styles.emptyActions}>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => openCapture({ initialEntityType: "gate" })}
            >
              <Plus size={16} aria-hidden="true" />
              <span>+ New Gate</span>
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
      ) : allGates.length === 0 ? (
        <div className={styles.emptyCard}>
          <h3 className={styles.emptyTitle}>No gates added yet</h3>
          <p className={styles.emptyBody}>{meta.hint}</p>
          <div className={styles.emptyActions}>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => openCapture({ initialEntityType: "gate" })}
            >
              <Plus size={16} aria-hidden="true" />
              <span>+ New Gate</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          <section className={styles.section} aria-label="Active Gates">
            {activeRows.length === 0 ? (
              <p className={styles.calmNote}>All gates are currently unlocked.</p>
            ) : (
              <ul className={styles.treeList}>{activeRows.map(renderGateRow)}</ul>
            )}
          </section>

          {unlockedRootCount > 0 && (
            <section className={styles.section} aria-label="Unlocked Gates">
              <button
                type="button"
                className={styles.sectionToggle}
                aria-expanded={isUnlockedExpanded}
                onClick={handleToggleUnlockedSection}
              >
                {isUnlockedExpanded ? (
                  <ChevronDown size={16} aria-hidden="true" />
                ) : (
                  <ChevronRight size={16} aria-hidden="true" />
                )}
                <span>Unlocked ({unlockedRootCount})</span>
              </button>

              {isUnlockedExpanded && (
                <ul className={styles.treeList}>{unlockedRows.map(renderGateRow)}</ul>
              )}
            </section>
          )}
        </>
      )}
    </section>
  );
}

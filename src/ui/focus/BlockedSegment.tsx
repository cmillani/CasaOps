import type React from "react";
import { useState } from "react";
import {
  type CasaOpsGraph,
  type EntityId,
  getEntityTitle,
  getOwnRecordValue,
  type IsoDate,
  type RootBlocker,
} from "../../domain";
import { RoutineCatchUpPopover } from "../components/RoutineCatchUpPopover";
import { formatShortDate } from "../format/dates";
import { useCasaOpsApp } from "../state/context";
import styles from "./BlockedSegment.module.css";
import { FilterBar } from "./FilterBar";
import {
  clearBlockedFilters,
  countActiveFilters,
  filterBlockedIds,
  filterDeferredEntries,
} from "./filters";
import { QueueRow } from "./QueueRow";

function formatBlockerChip(
  blocker: RootBlocker,
  rowEntityId: EntityId,
  graph: CasaOpsGraph,
  today: IsoDate,
): { readonly label: string; readonly toneClass: string } {
  const blockerTitle = getEntityTitle(graph, blocker.node_id) ?? blocker.node_id;

  switch (blocker.kind) {
    case "unlock_date": {
      const gate = getOwnRecordValue(graph.gates, blocker.node_id);
      const unlockDate = blocker.unlock_date ?? gate?.unlock_date ?? null;
      const dateStr = unlockDate !== null ? formatShortDate(unlockDate, today) : "";
      const isOwnGateDate = blocker.node_id === rowEntityId;
      return {
        label: isOwnGateDate
          ? dateStr !== ""
            ? `Unlock date · ${dateStr}`
            : "Unlock date"
          : dateStr !== ""
            ? `Waiting for ${blockerTitle} · ${dateStr}`
            : `Waiting for ${blockerTitle}`,
        toneClass: styles.blockerDate ?? "",
      };
    }
    case "gate":
    case "external_task":
      return {
        label: `Waiting on ${blockerTitle}`,
        toneClass: styles.blockerExternal ?? "",
      };
    case "actionable_task":
      return {
        label:
          blocker.entity_type === "deliverable"
            ? `Needs step/close-out: ${blockerTitle}`
            : `Needs your action: ${blockerTitle}`,
        toneClass: styles.blockerActionable ?? "",
      };
    case "deferred_dependency":
      return {
        label: `Held by paused item: ${blockerTitle}`,
        toneClass: styles.blockerDeferred ?? "",
      };
  }
}

export function BlockedSegment(): React.JSX.Element {
  const {
    graph,
    derived,
    today,
    focusSession,
    updateFocusSession,
    inspectEntity,
    resumeDeferredTargets,
    resumeOrReopenRoutine,
  } = useCasaOpsApp();
  const [expandedBlockersForId, setExpandedBlockersForId] = useState<EntityId | null>(null);
  const [resumeCatchUpTaskId, setResumeCatchUpTaskId] = useState<EntityId | null>(null);

  const activeFilterCount = countActiveFilters(focusSession.blocked);
  const commonFilterCount =
    focusSession.blocked.spaceIds.length +
    focusSession.blocked.bundleIds.length +
    focusSession.blocked.contactIds.length +
    focusSession.blocked.priorities.length;

  const allBlocked = derived.queues.blocked;
  const filteredBlocked = filterBlockedIds(allBlocked, focusSession.blocked, graph, derived);

  const allDeferred = derived.queues.deferred;
  const filteredDeferred = filterDeferredEntries(allDeferred, focusSession.blocked, graph, derived);

  const isDeferredExpanded =
    focusSession.sectionOverrides.deferred !== undefined
      ? focusSession.sectionOverrides.deferred
      : derived.focus_badges.deferred_conflict_count > 0;

  const toggleDeferredSection = () => {
    updateFocusSession((prev) => ({
      ...prev,
      sectionOverrides: {
        ...prev.sectionOverrides,
        deferred: !isDeferredExpanded,
      },
    }));
  };

  const resumeCatchUpTask =
    resumeCatchUpTaskId !== null ? getOwnRecordValue(graph.tasks, resumeCatchUpTaskId) : undefined;

  return (
    <div className={styles.container}>
      {/* Primary List: Blocked */}
      <section className={styles.section} aria-label="Blocked">
        <div className={styles.sectionHeader}>
          <div className={styles.headingGroup}>
            <h2 className={styles.heading}>Blocked</h2>
            <span className={styles.countBadge}>
              {activeFilterCount > 0
                ? `showing ${filteredBlocked.length} of ${allBlocked.length}`
                : allBlocked.length}
            </span>
          </div>
        </div>

        <FilterBar
          segment="blocked"
          matchCount={filteredBlocked.length}
          totalCount={allBlocked.length}
        />

        {filteredBlocked.length > 0 ? (
          <div className={styles.list}>
            {filteredBlocked.map((entityId) => {
              const gate = getOwnRecordValue(graph.gates, entityId);
              const derivedGate = getOwnRecordValue(derived.gates, entityId);
              const derivedNode =
                getOwnRecordValue(derived.tasks, entityId) ??
                derivedGate ??
                getOwnRecordValue(derived.deliverables, entityId);
              const rootBlockers = derivedNode?.root_blockers ?? [];

              // Deduplicated dual-blocked Gate display (§4.4A)
              const ownDateBlocker =
                gate !== undefined
                  ? rootBlockers.find((rb) => rb.kind === "unlock_date" && rb.node_id === entityId)
                  : undefined;

              let inlineBlockers: RootBlocker[] = [];
              let remainingCount = 0;

              if (ownDateBlocker !== undefined && rootBlockers.length >= 2) {
                const primaryOperational =
                  rootBlockers.find((rb) => rb !== ownDateBlocker) ?? rootBlockers[0];
                inlineBlockers =
                  primaryOperational !== undefined
                    ? [primaryOperational, ownDateBlocker]
                    : [ownDateBlocker];
                remainingCount = Math.max(0, rootBlockers.length - inlineBlockers.length);
              } else if (rootBlockers.length > 0 && rootBlockers[0] !== undefined) {
                inlineBlockers = [rootBlockers[0]];
                remainingCount = Math.max(0, rootBlockers.length - 1);
              }

              const lockedSubGates = derivedGate?.locked_sub_gate_count ?? 0;
              const isPopoverOpen = expandedBlockersForId === entityId;

              return (
                <QueueRow
                  key={entityId}
                  entityId={entityId}
                  extraBadges={
                    <>
                      {inlineBlockers.map((blocker) => {
                        const { label, toneClass } = formatBlockerChip(
                          blocker,
                          entityId,
                          graph,
                          today,
                        );
                        return (
                          <button
                            key={`${blocker.kind}:${blocker.node_id}`}
                            type="button"
                            className={`${styles.blockerChip} ${toneClass}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              inspectEntity(blocker.node_id);
                            }}
                          >
                            {label}
                          </button>
                        );
                      })}
                      {remainingCount > 0 ? (
                        <button
                          type="button"
                          className={styles.moreBlockersButton}
                          aria-expanded={isPopoverOpen}
                          onClick={(event) => {
                            event.stopPropagation();
                            setExpandedBlockersForId((prev) =>
                              prev === entityId ? null : entityId,
                            );
                          }}
                        >
                          +{remainingCount} more
                        </button>
                      ) : null}
                      {gate !== undefined && lockedSubGates > 0 ? (
                        <span className={styles.umbrellaPill}>
                          Waiting on {lockedSubGates}{" "}
                          {lockedSubGates === 1 ? "sub-gate" : "sub-gates"}
                        </span>
                      ) : null}
                      {isPopoverOpen && rootBlockers.length > 1 ? (
                        <div className={styles.allBlockersPopover}>
                          {rootBlockers.map((blocker) => {
                            const { label, toneClass } = formatBlockerChip(
                              blocker,
                              entityId,
                              graph,
                              today,
                            );
                            return (
                              <button
                                key={`all:${blocker.kind}:${blocker.node_id}`}
                                type="button"
                                className={`${styles.blockerChip} ${toneClass}`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  inspectEntity(blocker.node_id);
                                }}
                              >
                                {label}
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </>
                  }
                  actions={null}
                />
              );
            })}
          </div>
        ) : allBlocked.length > 0 ? (
          <div className={styles.emptyCard}>
            <p>No blocked items match your current filters</p>
            <button
              type="button"
              className={styles.actionSecondary}
              onClick={() =>
                updateFocusSession((prev) => ({
                  ...prev,
                  blocked: clearBlockedFilters(),
                }))
              }
            >
              Clear all filters
            </button>
          </div>
        ) : (
          <div className={styles.emptyCard}>
            <p>No blocked items right now</p>
          </div>
        )}
      </section>

      {/* Collapsible Section: Paused (Deferred) */}
      {allDeferred.length > 0 ? (
        <section className={styles.pausedSection} aria-label="Paused (Deferred)">
          <button
            type="button"
            className={styles.collapsibleToggle}
            aria-expanded={isDeferredExpanded}
            onClick={toggleDeferredSection}
          >
            <span>
              Paused (Deferred) ·{" "}
              {commonFilterCount > 0
                ? `${filteredDeferred.length} of ${allDeferred.length}`
                : allDeferred.length}{" "}
              {allDeferred.length === 1 ? "item" : "items"}
            </span>
            {derived.focus_badges.deferred_conflict_count > 0 ? (
              <span className={styles.conflictPill}>
                · {derived.focus_badges.deferred_conflict_count}{" "}
                {derived.focus_badges.deferred_conflict_count === 1 ? "conflict" : "conflicts"}
              </span>
            ) : null}
            <span aria-hidden="true">{isDeferredExpanded ? "▾" : "▸"}</span>
          </button>

          {isDeferredExpanded ? (
            filteredDeferred.length > 0 ? (
              <div className={styles.list}>
                {filteredDeferred.map((entry) => {
                  const task = getOwnRecordValue(graph.tasks, entry.entity_id);
                  const deliv = getOwnRecordValue(graph.deliverables, entry.entity_id);
                  const isDirectlyDeferred =
                    task?.status === "deferred" || deliv?.status === "deferred";
                  const derivedTask = getOwnRecordValue(derived.tasks, entry.entity_id);
                  const deferredViaIds = derivedTask?.deferred_via_ids ?? [];
                  const firstCauseId = deferredViaIds[0];
                  const firstCauseTitle =
                    firstCauseId !== undefined
                      ? (getEntityTitle(graph, firstCauseId) ?? firstCauseId)
                      : null;

                  const conflictCount = entry.active_blocked_dependent_ids.length;

                  return (
                    <QueueRow
                      key={entry.entity_id}
                      entityId={entry.entity_id}
                      isDeferredDisplay
                      extraBadges={
                        <>
                          {conflictCount > 0 ? (
                            <span className={styles.conflictPill}>
                              Blocking {conflictCount} active{" "}
                              {conflictCount === 1 ? "item" : "items"}
                            </span>
                          ) : null}
                          {!isDirectlyDeferred && firstCauseTitle !== null ? (
                            <span className={styles.pausedViaPill}>
                              Paused via {firstCauseTitle}
                              {deferredViaIds.length > 1
                                ? ` (+${deferredViaIds.length - 1} more)`
                                : ""}
                            </span>
                          ) : null}
                        </>
                      }
                      actions={
                        <>
                          {isDirectlyDeferred ? (
                            <button
                              type="button"
                              className={styles.actionPrimary}
                              onClick={() => {
                                if (
                                  task !== undefined &&
                                  task.recurrence !== null &&
                                  (task.scheduled_date === null || task.scheduled_date < today)
                                ) {
                                  setResumeCatchUpTaskId(task.id);
                                } else {
                                  void resumeDeferredTargets([entry.entity_id]);
                                }
                              }}
                            >
                              Resume
                            </button>
                          ) : firstCauseId !== undefined && firstCauseTitle !== null ? (
                            deferredViaIds.length === 1 ? (
                              <>
                                <button
                                  type="button"
                                  className={styles.actionPrimary}
                                  onClick={() => {
                                    void resumeDeferredTargets([firstCauseId]);
                                  }}
                                >
                                  Resume {firstCauseTitle}
                                </button>
                                <button
                                  type="button"
                                  className={styles.actionSecondary}
                                  onClick={() => inspectEntity(firstCauseId)}
                                >
                                  Open {firstCauseTitle}
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                className={styles.actionSecondary}
                                onClick={() => inspectEntity(firstCauseId)}
                              >
                                Open {firstCauseTitle}
                              </button>
                            )
                          ) : null}

                          {conflictCount > 0 ? (
                            <button
                              type="button"
                              className={styles.actionSecondary}
                              onClick={() => inspectEntity(entry.entity_id, "blocks-unlocks")}
                            >
                              Inspect Blocked ({conflictCount})
                            </button>
                          ) : null}
                        </>
                      }
                    />
                  );
                })}
              </div>
            ) : (
              <p className={styles.sectionSubtitle}>No paused items match your current filters.</p>
            )
          ) : null}
        </section>
      ) : null}

      {resumeCatchUpTask !== undefined ? (
        <RoutineCatchUpPopover
          task={resumeCatchUpTask}
          today={today}
          mode="resume"
          onConfirm={(scheduledDate) => {
            void resumeOrReopenRoutine(resumeCatchUpTask.id, scheduledDate);
            setResumeCatchUpTaskId(null);
          }}
          onClose={() => setResumeCatchUpTaskId(null)}
        />
      ) : null}
    </div>
  );
}

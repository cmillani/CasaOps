import type React from "react";
import { useState } from "react";
import {
  type CasaOpsGraph,
  type DerivedGraphState,
  type EntityId,
  getEntityTitle,
  getOwnRecordValue,
  sortActionableNow,
} from "../../domain";
import { hasReachableContactChannel } from "../format/contacts";
import { formatUnlockDate } from "../format/dates";
import { WAITING_ON_PAUSED_WORK_LABEL } from "../format/labels";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import {
  buildInitialDueDatePatch,
  DoNowPrimaryActions,
  getResolvedPrerequisiteCaption,
  UpcomingRoutinesFooter,
} from "./DoNowRoutineHelpers";
import styles from "./DoNowSegment.module.css";
import { FilterBar } from "./FilterBar";
import { clearDoNowFilters, countActiveFilters, filterDoNowIds } from "./filters";
import { QueueRow } from "./QueueRow";
import type { QuickContactTarget } from "./QuickContactSheet";

type StripKey = "ready" | "needsNextAction" | "review";

function resolveResumeTargets(
  deferredIds: readonly EntityId[],
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): readonly EntityId[] {
  const seen = new Set<EntityId>();
  for (const stepId of deferredIds) {
    const task = getOwnRecordValue(graph.tasks, stepId);
    const stepTargets =
      task?.status === "deferred"
        ? [stepId]
        : (getOwnRecordValue(derived.tasks, stepId)?.deferred_via_ids ?? []);
    for (const targetId of stepTargets) {
      seen.add(targetId);
    }
  }
  return [...seen];
}

function getContactActionKind(
  entityId: EntityId,
  isGate: boolean,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
):
  | { readonly kind: "none" }
  | { readonly kind: "contact" }
  | { readonly kind: "vendors"; readonly count: number } {
  if (isGate) {
    for (const edge of graph.edges.has_contact) {
      if (edge.entity_id === entityId && edge.role !== "rejected") {
        const contact = getOwnRecordValue(graph.contacts, edge.contact_id);
        if (contact !== undefined && hasReachableContactChannel(contact)) {
          return { kind: "contact" };
        }
      }
    }
    return { kind: "none" };
  }

  const fallback = getOwnRecordValue(derived.task_contact_fallbacks, entityId);
  if (fallback === undefined || fallback.kind === "none") {
    return { kind: "none" };
  }
  if (fallback.kind === "multiple_candidates") {
    return { kind: "vendors", count: fallback.contact_ids.length };
  }
  const contactIds =
    fallback.kind === "inherited_single_candidate" ? [fallback.contact_id] : fallback.contact_ids;
  for (const contactId of contactIds) {
    const contact = getOwnRecordValue(graph.contacts, contactId);
    if (contact !== undefined && hasReachableContactChannel(contact)) {
      return { kind: "contact" };
    }
  }
  return { kind: "none" };
}

export function DoNowSegment({
  onOpenQuickContact,
}: {
  readonly onOpenQuickContact: (target: QuickContactTarget) => void;
}): React.JSX.Element {
  const {
    graph,
    derived,
    today,
    focusSession,
    updateFocusSession,
    completeOrUnlock,
    completeRecurringTask,
    updateTaskFields,
    handOffEntity,
    openCapture,
    openDiscoveryExpansion,
    resumeDeferredTargets,
    requestDeferEntity,
    dismissCancellationReviewItem,
    inspectEntity,
    navigateFocusSegment,
    navigateFocusRoutines,
    openQuickSearch,
  } = useCasaOpsApp();
  const isDesktop = useIsDesktop();
  const [resumeChooserForId, setResumeChooserForId] = useState<EntityId | null>(null);
  const [scheduledAheadExpandedOverride, setScheduledAheadExpandedOverride] = useState<
    boolean | null
  >(null);

  const readyItems = derived.queues.ready_to_complete_or_unlock;
  const needsItems = derived.queues.needs_next_action;
  const reviewItems = derived.queues.prerequisite_canceled_review;

  const totalStripItems = readyItems.length + needsItems.length + reviewItems.length;
  const firstNonEmptyStrip: StripKey | null =
    readyItems.length > 0
      ? "ready"
      : needsItems.length > 0
        ? "needsNextAction"
        : reviewItems.length > 0
          ? "review"
          : null;

  const isStripCollapsed = (key: StripKey): boolean => {
    const explicit = focusSession.stripCollapsed[key];
    if (explicit !== undefined) {
      return explicit;
    }
    return !isDesktop && totalStripItems > 4 && key !== firstNonEmptyStrip;
  };

  const toggleStripCollapsed = (key: StripKey) => {
    const nextCollapsed = !isStripCollapsed(key);
    updateFocusSession((prev) => ({
      ...prev,
      stripCollapsed: { ...prev.stripCollapsed, [key]: nextCollapsed },
    }));
  };

  const toggleStripShowAll = (key: StripKey) => {
    updateFocusSession((prev) => ({
      ...prev,
      expandedStrips: { ...prev.expandedStrips, [key]: !prev.expandedStrips[key] },
    }));
  };

  const activeFilterCount = countActiveFilters(focusSession.doNow);
  const sortedActionable = sortActionableNow(derived, focusSession.doNow.sortMode);
  const filteredActionable = filterDoNowIds(sortedActionable, focusSession.doNow, graph, derived);

  const immediateActionable: EntityId[] = [];
  const scheduledAheadItems: EntityId[] = [];
  for (const entityId of filteredActionable) {
    const task = getOwnRecordValue(graph.tasks, entityId);
    if (task !== undefined && task.scheduled_date !== null && task.scheduled_date > today) {
      scheduledAheadItems.push(entityId);
    } else {
      immediateActionable.push(entityId);
    }
  }
  const isScheduledAheadExpanded =
    scheduledAheadExpandedOverride ?? scheduledAheadItems.length <= 3;

  const resolvedCount =
    Object.values(graph.tasks).filter((t) => t.status === "done" || t.status === "canceled")
      .length +
    Object.values(graph.deliverables).filter((d) => d.status === "done" || d.status === "canceled")
      .length +
    Object.values(graph.gates).filter((g) => g.status === "unlocked").length;

  const readyCollapsed = isStripCollapsed("ready");
  const visibleReady = focusSession.expandedStrips.ready ? readyItems : readyItems.slice(0, 3);
  const needsCollapsed = isStripCollapsed("needsNextAction");
  const visibleNeeds = focusSession.expandedStrips.needsNextAction
    ? needsItems
    : needsItems.slice(0, 3);
  const reviewCollapsed = isStripCollapsed("review");
  const visibleReview = focusSession.expandedStrips.review ? reviewItems : reviewItems.slice(0, 3);

  const renderActionableRow = (entityId: EntityId): React.JSX.Element => {
    const isGate = getOwnRecordValue(graph.gates, entityId) !== undefined;
    const task = getOwnRecordValue(graph.tasks, entityId);
    const derivedTask = getOwnRecordValue(derived.tasks, entityId);
    const isEligibleDiscovery =
      task !== undefined && task.execution_type === "discovery" && task.status !== "canceled";
    const contactAction = getContactActionKind(entityId, isGate, graph, derived);
    const needsSchedule = derivedTask?.recurring_urgency === "needs_schedule";
    const routineSubtitle =
      task !== undefined && task.recurrence !== null && needsSchedule
        ? (getResolvedPrerequisiteCaption(entityId, graph) ?? undefined)
        : undefined;

    return (
      <div key={entityId} data-testid="actionable-row">
        <QueueRow
          entityId={entityId}
          showUnlockSingle={focusSession.doNow.sortMode === "most_unlocks_first"}
          dateContext="do-now"
          subtitle={routineSubtitle}
          actions={
            <>
              <DoNowPrimaryActions
                entityId={entityId}
                taskTitle={task?.title ?? entityId}
                isGate={isGate}
                recurrence={task?.recurrence ?? null}
                needsSchedule={needsSchedule}
                today={today}
                onCompleteOrUnlock={completeOrUnlock}
                onCompleteRecurring={completeRecurringTask}
                onSetDueDate={(id, date) =>
                  updateTaskFields(id, buildInitialDueDatePatch(task, date))
                }
              />
              <button
                type="button"
                className={styles.actionSecondary}
                aria-label="Hand off to external"
                onClick={() => {
                  void handOffEntity(entityId);
                }}
              >
                Hand Off
              </button>
              {isEligibleDiscovery ? (
                <button
                  type="button"
                  className={styles.actionSecondary}
                  onClick={() => openDiscoveryExpansion(entityId)}
                >
                  Expand
                </button>
              ) : null}
              {contactAction.kind === "contact" ? (
                <button
                  type="button"
                  className={styles.actionSecondary}
                  onClick={() =>
                    onOpenQuickContact({ entityId, entityType: isGate ? "gate" : "task" })
                  }
                >
                  Contact
                </button>
              ) : null}
              {contactAction.kind === "vendors" ? (
                <button
                  type="button"
                  className={styles.actionSecondary}
                  onClick={() => onOpenQuickContact({ entityId, entityType: "task" })}
                >
                  Vendors ({contactAction.count})
                </button>
              ) : null}
            </>
          }
        />
      </div>
    );
  };

  return (
    <div className={styles.container}>
      {/* Strip 1: Ready to Complete / Unlock */}
      {readyItems.length > 0 ? (
        <section className={styles.strip} aria-label="Ready to Complete / Unlock">
          <div className={styles.stripHeaderRow}>
            <button
              type="button"
              className={styles.stripToggle}
              aria-expanded={!readyCollapsed}
              onClick={() => toggleStripCollapsed("ready")}
            >
              <span>Ready to Complete / Unlock ({readyItems.length})</span>
              <span aria-hidden="true">{readyCollapsed ? "▸" : "▾"}</span>
            </button>
            {activeFilterCount > 0 ? (
              <span className={styles.alwaysShownPill}>Always shown</span>
            ) : null}
          </div>

          {!readyCollapsed ? (
            <>
              <div className={styles.list}>
                {visibleReady.map((entityId) => {
                  const gate = getOwnRecordValue(graph.gates, entityId);
                  const deliv = getOwnRecordValue(graph.deliverables, entityId);
                  const task = getOwnRecordValue(graph.tasks, entityId);

                  let subtitle: string | undefined;
                  let primaryLabel = "Mark Done";

                  if (gate !== undefined) {
                    primaryLabel = "Unlock Gate";
                    const derivedGate = getOwnRecordValue(derived.gates, entityId);
                    const unlockedSubGates = derivedGate?.unlocked_sub_gate_count ?? 0;
                    if (derivedGate?.is_rollup_umbrella || unlockedSubGates > 0) {
                      subtitle = `All ${unlockedSubGates} sub-gates unlocked`;
                    } else if (gate.unlock_date !== null) {
                      subtitle = formatUnlockDate(gate.unlock_date, today).text;
                    }
                  } else if (deliv !== undefined) {
                    const derivedDeliv = getOwnRecordValue(derived.deliverables, entityId);
                    const doneSteps = derivedDeliv?.done_delivery_task_count ?? 0;
                    const canceledSteps = derivedDeliv?.canceled_fulfills_count ?? 0;
                    subtitle =
                      canceledSteps > 0
                        ? `All ${doneSteps} delivery steps done · ${canceledSteps} canceled`
                        : `All ${doneSteps} delivery steps done`;
                  } else if (task !== undefined) {
                    const derivedTask = getOwnRecordValue(derived.tasks, entityId);
                    const doneSubtasks = derivedTask?.done_child_count ?? 0;
                    const canceledSubtasks = derivedTask?.canceled_child_count ?? 0;
                    subtitle =
                      canceledSubtasks > 0
                        ? `All ${doneSubtasks} subtasks done · ${canceledSubtasks} canceled`
                        : `All ${doneSubtasks} subtasks done`;
                  }

                  return (
                    <QueueRow
                      key={entityId}
                      entityId={entityId}
                      subtitle={subtitle}
                      actions={
                        <button
                          type="button"
                          className={styles.actionPrimary}
                          onClick={() => {
                            void completeOrUnlock(entityId);
                          }}
                        >
                          {primaryLabel}
                        </button>
                      }
                    />
                  );
                })}
              </div>

              {readyItems.length > 3 ? (
                <button
                  type="button"
                  className={styles.showMoreButton}
                  onClick={() => toggleStripShowAll("ready")}
                >
                  {focusSession.expandedStrips.ready
                    ? "Show fewer"
                    : `Show all ${readyItems.length}`}
                </button>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}

      {/* Strip 2: Needs Next Action */}
      {needsItems.length > 0 ? (
        <section className={styles.strip} aria-label="Needs Next Action">
          <div className={styles.stripHeaderRow}>
            <button
              type="button"
              className={styles.stripToggle}
              aria-expanded={!needsCollapsed}
              onClick={() => toggleStripCollapsed("needsNextAction")}
            >
              <span>Needs Next Action ({needsItems.length})</span>
              <span aria-hidden="true">{needsCollapsed ? "▸" : "▾"}</span>
            </button>
            {activeFilterCount > 0 ? (
              <span className={styles.alwaysShownPill}>Always shown</span>
            ) : null}
          </div>

          {!needsCollapsed ? (
            <>
              <div className={styles.list}>
                {visibleNeeds.map((entry) => {
                  if (entry.reason === "no_delivery_step_yet") {
                    const derivedDeliv = getOwnRecordValue(derived.deliverables, entry.entity_id);
                    const donePrep = derivedDeliv?.done_prep_task_count ?? 0;
                    const subtitle =
                      donePrep > 0
                        ? `0 delivery steps · ${donePrep} prep done`
                        : "0 delivery steps";

                    return (
                      <QueueRow
                        key={entry.entity_id}
                        entityId={entry.entity_id}
                        subtitle={subtitle}
                        extraBadges={
                          <span className={styles.reasonPill}>No delivery step yet</span>
                        }
                        actions={
                          <>
                            <button
                              type="button"
                              className={styles.actionPrimary}
                              onClick={() =>
                                openCapture({
                                  initialEntityType: "task",
                                  fulfillsDeliverableId: entry.entity_id,
                                })
                              }
                            >
                              + Add Next Step
                            </button>
                            <button
                              type="button"
                              className={styles.actionSecondary}
                              onClick={() => {
                                void completeOrUnlock(entry.entity_id);
                              }}
                            >
                              Mark Done
                            </button>
                          </>
                        }
                      />
                    );
                  }

                  // reason === "stalled_on_deferred_work" (Deliverable or parent Task)
                  // Strictly OMIT Mark Done
                  const deferredIds: readonly EntityId[] =
                    entry.entity_type === "deliverable"
                      ? (getOwnRecordValue(derived.deliverables, entry.entity_id)
                          ?.deferred_fulfills_ids ?? [])
                      : (getOwnRecordValue(derived.tasks, entry.entity_id)?.deferred_child_ids ??
                        []);
                  const resumeTargets = resolveResumeTargets(deferredIds, graph, derived);
                  const chooserOpen = resumeChooserForId === entry.entity_id;

                  return (
                    <div key={entry.entity_id}>
                      <QueueRow
                        entityId={entry.entity_id}
                        extraBadges={
                          <span className={styles.reasonPill}>{WAITING_ON_PAUSED_WORK_LABEL}</span>
                        }
                        actions={
                          <>
                            {resumeTargets.length > 0 ? (
                              <button
                                type="button"
                                className={styles.actionPrimary}
                                onClick={() => {
                                  if (
                                    resumeTargets.length === 1 &&
                                    resumeTargets[0] !== undefined
                                  ) {
                                    void resumeDeferredTargets([resumeTargets[0]]);
                                  } else {
                                    setResumeChooserForId((prev) =>
                                      prev === entry.entity_id ? null : entry.entity_id,
                                    );
                                  }
                                }}
                              >
                                Resume Deferred Step
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className={styles.actionSecondary}
                              onClick={() => {
                                void requestDeferEntity(entry.entity_id);
                              }}
                            >
                              {entry.entity_type === "deliverable"
                                ? "Defer Deliverable"
                                : "Defer Task"}
                            </button>
                            <button
                              type="button"
                              className={styles.actionSecondary}
                              onClick={() =>
                                openCapture(
                                  entry.entity_type === "deliverable"
                                    ? {
                                        initialEntityType: "task",
                                        fulfillsDeliverableId: entry.entity_id,
                                      }
                                    : {
                                        initialEntityType: "task",
                                        parentTaskId: entry.entity_id,
                                      },
                                )
                              }
                            >
                              + Add Next Step
                            </button>
                          </>
                        }
                      />
                      {chooserOpen && resumeTargets.length > 1 ? (
                        <section className={styles.chooserPanel} aria-label="Resume paused steps">
                          <div className={styles.chooserHeader}>
                            <span>Choose paused step to resume</span>
                            <button
                              type="button"
                              className={styles.actionSecondary}
                              onClick={() => setResumeChooserForId(null)}
                            >
                              Close
                            </button>
                          </div>
                          {resumeTargets.map((targetId) => (
                            <div key={targetId} className={styles.chooserRow}>
                              <span>{getEntityTitle(graph, targetId) ?? targetId}</span>
                              <button
                                type="button"
                                className={styles.actionSecondary}
                                onClick={() => {
                                  void resumeDeferredTargets([targetId]);
                                  setResumeChooserForId(null);
                                }}
                              >
                                Resume
                              </button>
                            </div>
                          ))}
                          <div className={styles.chooserFooter}>
                            <button
                              type="button"
                              className={styles.actionPrimary}
                              onClick={() => {
                                void resumeDeferredTargets(resumeTargets);
                                setResumeChooserForId(null);
                              }}
                            >
                              Resume All
                            </button>
                            <button
                              type="button"
                              className={styles.actionSecondary}
                              onClick={() => {
                                setResumeChooserForId(null);
                                inspectEntity(entry.entity_id);
                              }}
                            >
                              Inspect paused steps
                            </button>
                          </div>
                        </section>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {needsItems.length > 3 ? (
                <button
                  type="button"
                  className={styles.showMoreButton}
                  onClick={() => toggleStripShowAll("needsNextAction")}
                >
                  {focusSession.expandedStrips.needsNextAction
                    ? "Show fewer"
                    : `Show all ${needsItems.length}`}
                </button>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}

      {/* Strip 3: Prerequisite Canceled — Review */}
      {reviewItems.length > 0 ? (
        <section className={styles.strip} aria-label="Prerequisite Canceled — Review">
          <div className={styles.stripHeaderRow}>
            <button
              type="button"
              className={styles.stripToggle}
              aria-expanded={!reviewCollapsed}
              onClick={() => toggleStripCollapsed("review")}
            >
              <span>Prerequisite Canceled — Review ({reviewItems.length})</span>
              <span aria-hidden="true">{reviewCollapsed ? "▸" : "▾"}</span>
            </button>
            {activeFilterCount > 0 ? (
              <span className={styles.alwaysShownPill}>Always shown</span>
            ) : null}
          </div>

          {!reviewCollapsed ? (
            <>
              <div className={styles.list}>
                {visibleReview.map((entry) => {
                  const prereqCount = entry.canceled_prerequisite_ids.length;
                  const firstPrereqId = entry.canceled_prerequisite_ids[0];
                  const firstPrereqTitle =
                    firstPrereqId !== undefined
                      ? (getEntityTitle(graph, firstPrereqId) ?? firstPrereqId)
                      : "Prerequisite";
                  const subtitle =
                    prereqCount >= 2
                      ? `Canceled: ${firstPrereqTitle} (+${prereqCount - 1} more)`
                      : `Canceled: ${firstPrereqTitle}`;

                  const derivedNode =
                    getOwnRecordValue(derived.tasks, entry.entity_id) ??
                    getOwnRecordValue(derived.gates, entry.entity_id) ??
                    getOwnRecordValue(derived.deliverables, entry.entity_id);

                  const primaryBlocker =
                    derivedNode?.is_blocked && derivedNode.root_blockers.length > 0
                      ? derivedNode.root_blockers[0]
                      : undefined;
                  const extraBlockedCount =
                    derivedNode !== undefined && derivedNode.root_blockers.length > 1
                      ? derivedNode.root_blockers.length - 1
                      : 0;

                  return (
                    <QueueRow
                      key={entry.entity_id}
                      entityId={entry.entity_id}
                      subtitle={subtitle}
                      extraBadges={
                        primaryBlocker !== undefined ? (
                          <span className={styles.stillBlockedPill}>
                            Still blocked by{" "}
                            {getEntityTitle(graph, primaryBlocker.node_id) ??
                              primaryBlocker.node_id}
                            {extraBlockedCount > 0 ? ` (+${extraBlockedCount} more)` : ""}
                          </span>
                        ) : null
                      }
                      actions={
                        prereqCount === 1 && firstPrereqId !== undefined ? (
                          <button
                            type="button"
                            className={styles.actionSecondary}
                            onClick={() => {
                              void dismissCancellationReviewItem(entry.entity_id, firstPrereqId);
                            }}
                          >
                            Dismiss
                          </button>
                        ) : (
                          <button
                            type="button"
                            className={styles.actionPrimary}
                            onClick={() => inspectEntity(entry.entity_id, "cancellation-review")}
                          >
                            Review ({prereqCount})
                          </button>
                        )
                      }
                    />
                  );
                })}
              </div>

              {reviewItems.length > 3 ? (
                <button
                  type="button"
                  className={styles.showMoreButton}
                  onClick={() => toggleStripShowAll("review")}
                >
                  {focusSession.expandedStrips.review
                    ? "Show fewer"
                    : `Show all ${reviewItems.length}`}
                </button>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}

      {/* Primary List: Actionable Now */}
      <section className={styles.primarySection} aria-label="Actionable Now">
        <div className={styles.sectionHeader}>
          <div className={styles.headingGroup}>
            <h2 className={styles.heading}>Actionable Now</h2>
            <span className={styles.countBadge}>
              {activeFilterCount > 0
                ? `showing ${filteredActionable.length} of ${sortedActionable.length}`
                : sortedActionable.length}
            </span>
          </div>

          <fieldset className={styles.sortGroup} aria-label="Sort actionable items">
            <button
              type="button"
              className={`${styles.sortButton} ${focusSession.doNow.sortMode === "priority_first" ? (styles.sortActive ?? "") : ""}`}
              aria-pressed={focusSession.doNow.sortMode === "priority_first"}
              onClick={() =>
                updateFocusSession((prev) => ({
                  ...prev,
                  doNow: { ...prev.doNow, sortMode: "priority_first" },
                }))
              }
            >
              Priority First
            </button>
            <button
              type="button"
              className={`${styles.sortButton} ${focusSession.doNow.sortMode === "most_unlocks_first" ? (styles.sortActive ?? "") : ""}`}
              aria-pressed={focusSession.doNow.sortMode === "most_unlocks_first"}
              onClick={() =>
                updateFocusSession((prev) => ({
                  ...prev,
                  doNow: { ...prev.doNow, sortMode: "most_unlocks_first" },
                }))
              }
            >
              Most Unlocks First
            </button>
          </fieldset>
        </div>

        <FilterBar
          segment="do-now"
          matchCount={filteredActionable.length}
          totalCount={sortedActionable.length}
        />

        {filteredActionable.length > 0 ? (
          <>
            {immediateActionable.length > 0 ? (
              <div className={styles.list}>{immediateActionable.map(renderActionableRow)}</div>
            ) : null}

            {scheduledAheadItems.length > 0 ? (
              <section className={styles.scheduledAheadSection} aria-label="Scheduled Ahead">
                <div className={styles.scheduledAheadHeader}>
                  <button
                    type="button"
                    className={styles.scheduledAheadToggle}
                    aria-expanded={isScheduledAheadExpanded}
                    onClick={() => setScheduledAheadExpandedOverride(!isScheduledAheadExpanded)}
                  >
                    <span>Scheduled Ahead ({scheduledAheadItems.length})</span>
                    <span aria-hidden="true">{isScheduledAheadExpanded ? "▾" : "▸"}</span>
                  </button>
                  <p className={styles.scheduledAheadSubtitle}>
                    Planned for a future day — still open if you want to prep or finish early
                  </p>
                </div>

                {isScheduledAheadExpanded ? (
                  <div className={styles.list}>{scheduledAheadItems.map(renderActionableRow)}</div>
                ) : null}
              </section>
            ) : null}
          </>
        ) : sortedActionable.length > 0 ? (
          <div className={styles.emptyCard}>
            <p>No actionable items match your current filters</p>
            <button
              type="button"
              className={styles.actionSecondary}
              onClick={() =>
                updateFocusSession((prev) => ({
                  ...prev,
                  doNow: clearDoNowFilters(prev.doNow),
                }))
              }
            >
              Clear all filters
            </button>
          </div>
        ) : totalStripItems > 0 ? (
          <div className={styles.emptyCard}>
            <p>No solo steps queued below — review the highlighted items above.</p>
          </div>
        ) : (
          <div className={styles.emptyCard}>
            <p>Nothing waiting on your turn right now</p>
            <div className={styles.emptyLinks}>
              {derived.focus_badges.waiting_overdue_count > 0 ? (
                <button
                  type="button"
                  className={styles.actionSecondary}
                  onClick={() => navigateFocusSegment("waiting")}
                >
                  Check {derived.focus_badges.waiting_overdue_count} overdue follow-ups in Waiting →
                </button>
              ) : null}
              {derived.queues.blocked.length > 0 ? (
                <button
                  type="button"
                  className={styles.actionSecondary}
                  onClick={() => navigateFocusSegment("blocked")}
                >
                  Review blocked items →
                </button>
              ) : null}
            </div>
          </div>
        )}

        <UpcomingRoutinesFooter
          count={derived.queues.upcoming_routines.length}
          onViewRoutines={() => navigateFocusRoutines()}
        />

        {resolvedCount > 0 ? (
          <div className={styles.footerRow}>
            <button
              type="button"
              className={styles.recentlyCompletedLink}
              onClick={() => openQuickSearch({ focusRecentlyCompleted: true })}
            >
              Recently completed ({resolvedCount})
            </button>
          </div>
        ) : null}
      </section>
    </div>
  );
}

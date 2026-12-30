import type React from "react";
import { useState } from "react";
import { type EntityId, getEntityTitle, getOwnRecordValue, type IsoDate } from "../../domain";
import { addIsoDays, diffIsoDays, formatShortDate, formatUnlockDate } from "../format/dates";
import { useCasaOpsApp } from "../state/context";
import { FilterBar } from "./FilterBar";
import {
  clearWaitingFilters,
  countActiveFilters,
  filterPassiveWatchIds,
  filterUpcomingEntries,
  filterWaitingIds,
} from "./filters";
import { QueueRow } from "./QueueRow";
import type { QuickContactTarget } from "./QuickContactSheet";
import styles from "./WaitingSegment.module.css";

interface CheckInTargetOption {
  readonly id: EntityId;
  readonly entityType: "task" | "gate";
  readonly label: string;
  readonly defaultChecked: boolean;
}

interface CheckInPopoverState {
  readonly anchorEntityId: EntityId;
  readonly heading: string;
  readonly targets: readonly CheckInTargetOption[];
  readonly selectedIds: readonly EntityId[];
  readonly showCheckboxes: boolean;
  readonly customDate: string;
}

export function WaitingSegment({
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
    takeTurnEntity,
    completeOrUnlock,
    completeRecurringTask,
    updateCheckInDates,
    inspectEntity,
  } = useCasaOpsApp();
  const [checkInPopover, setCheckInPopover] = useState<CheckInPopoverState | null>(null);

  const activeFilterCount = countActiveFilters(focusSession.waiting);

  const allWaiting = derived.queues.waiting_on_third_parties;
  const filteredWaiting = filterWaitingIds(allWaiting, focusSession.waiting, graph, derived);

  const allUpcoming = derived.queues.upcoming_dates;
  const filteredUpcoming = filterUpcomingEntries(allUpcoming, focusSession.waiting, graph, derived);

  const allPassive = derived.queues.passive_watch;
  const filteredPassive = filterPassiveWatchIds(allPassive, focusSession.waiting, graph, derived);

  const isUpcomingExpanded =
    focusSession.sectionOverrides.upcoming !== undefined
      ? focusSession.sectionOverrides.upcoming
      : allWaiting.length === 0 ||
        (activeFilterCount > 0 && filteredWaiting.length === 0 && filteredUpcoming.length > 0);

  const isPassiveExpanded =
    focusSession.sectionOverrides.passiveWatch !== undefined
      ? focusSession.sectionOverrides.passiveWatch
      : derived.focus_badges.passive_watch_overdue_count > 0 ||
        (activeFilterCount > 0 && filteredWaiting.length === 0 && filteredPassive.length > 0);

  const toggleSection = (key: "upcoming" | "passiveWatch", currentExpanded: boolean) => {
    updateFocusSession((prev) => ({
      ...prev,
      sectionOverrides: {
        ...prev.sectionOverrides,
        [key]: !currentExpanded,
      },
    }));
  };

  const openCheckInForEntity = (entityId: EntityId) => {
    if (checkInPopover?.anchorEntityId === entityId) {
      setCheckInPopover(null);
      return;
    }

    const gate = getOwnRecordValue(graph.gates, entityId);
    if (gate !== undefined) {
      setCheckInPopover({
        anchorEntityId: entityId,
        heading: `Update check-in for ${gate.title}`,
        targets: [{ id: gate.id, entityType: "gate", label: gate.title, defaultChecked: true }],
        selectedIds: [gate.id],
        showCheckboxes: false,
        customDate: gate.follow_up_date ?? addIsoDays(today, 2),
      });
      return;
    }

    const task = getOwnRecordValue(graph.tasks, entityId);
    if (task === undefined) {
      return;
    }

    const derivedTask = getOwnRecordValue(derived.tasks, entityId);
    const ownOverdue = task.follow_up_date !== null && diffIsoDays(task.follow_up_date, today) <= 0;
    const overdueGateIds = derivedTask?.overdue_pushed_gate_ids ?? [];

    // Sole overdue cause is a single pushed Gate -> target that gate directly
    if (!ownOverdue && overdueGateIds.length === 1 && overdueGateIds[0] !== undefined) {
      const gateId = overdueGateIds[0];
      const gateTitle = getEntityTitle(graph, gateId) ?? gateId;
      const pushedGate = getOwnRecordValue(graph.gates, gateId);
      setCheckInPopover({
        anchorEntityId: entityId,
        heading: `Update check-in for ${gateTitle}`,
        targets: [{ id: gateId, entityType: "gate", label: gateTitle, defaultChecked: true }],
        selectedIds: [gateId],
        showCheckboxes: false,
        customDate: pushedGate?.follow_up_date ?? addIsoDays(today, 2),
      });
      return;
    }

    // Both task and >=1 pushed gate overdue, OR >=2 pushed gates overdue -> atomic checkboxes
    if ((ownOverdue && overdueGateIds.length >= 1) || overdueGateIds.length >= 2) {
      const targets: CheckInTargetOption[] = [
        {
          id: task.id,
          entityType: "task",
          label: "This task",
          defaultChecked: ownOverdue,
        },
        ...overdueGateIds.map((gateId) => ({
          id: gateId,
          entityType: "gate" as const,
          label: getEntityTitle(graph, gateId) ?? gateId,
          defaultChecked: true,
        })),
      ];
      setCheckInPopover({
        anchorEntityId: entityId,
        heading: "Update check-in dates",
        targets,
        selectedIds: targets.filter((t) => t.defaultChecked).map((t) => t.id),
        showCheckboxes: true,
        customDate: addIsoDays(today, 2),
      });
      return;
    }

    // Default single task
    setCheckInPopover({
      anchorEntityId: entityId,
      heading: `Update check-in for ${task.title}`,
      targets: [{ id: task.id, entityType: "task", label: "This task", defaultChecked: true }],
      selectedIds: [task.id],
      showCheckboxes: false,
      customDate: task.follow_up_date ?? addIsoDays(today, 2),
    });
  };

  const applyCheckInDate = (nextDate: IsoDate | null) => {
    if (checkInPopover === null) {
      return;
    }
    const chosen = checkInPopover.targets
      .filter((target) => checkInPopover.selectedIds.includes(target.id))
      .map((target) => ({ id: target.id, entityType: target.entityType }));
    if (chosen.length === 0) {
      return;
    }
    void updateCheckInDates(chosen, nextDate);
    setCheckInPopover(null);
  };

  const renderCheckInPopover = (anchorEntityId: EntityId) => {
    if (checkInPopover === null || checkInPopover.anchorEntityId !== anchorEntityId) {
      return null;
    }

    const hasSelectedTargets = checkInPopover.selectedIds.length > 0;

    return (
      <section className={styles.checkInPopover} aria-label="Check-In Date Popover">
        <div className={styles.popoverHeader}>
          <span>{checkInPopover.heading}</span>
          <button
            type="button"
            className={styles.actionSecondary}
            onClick={() => setCheckInPopover(null)}
          >
            Close
          </button>
        </div>

        {checkInPopover.showCheckboxes ? (
          <div className={styles.targetCheckboxes}>
            {checkInPopover.targets.map((target) => {
              const checked = checkInPopover.selectedIds.includes(target.id);
              return (
                <label key={target.id} className={styles.checkboxLabel}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setCheckInPopover((prev) => {
                        if (prev === null) {
                          return null;
                        }
                        const nextSelected = prev.selectedIds.includes(target.id)
                          ? prev.selectedIds.filter((id) => id !== target.id)
                          : [...prev.selectedIds, target.id];
                        return { ...prev, selectedIds: nextSelected };
                      })
                    }
                  />
                  <span>{target.label}</span>
                </label>
              );
            })}
          </div>
        ) : null}

        <div className={styles.presetRow}>
          <button
            type="button"
            className={styles.actionSecondary}
            disabled={!hasSelectedTargets}
            onClick={() => applyCheckInDate(addIsoDays(today, 2))}
          >
            +2d
          </button>
          <button
            type="button"
            className={styles.actionSecondary}
            disabled={!hasSelectedTargets}
            onClick={() => applyCheckInDate(addIsoDays(today, 7))}
          >
            +1w
          </button>
          <input
            type="date"
            aria-label="Pick Date"
            className={styles.dateInput}
            value={checkInPopover.customDate}
            onChange={(event) => {
              const value = event.target.value;
              setCheckInPopover((prev) => (prev !== null ? { ...prev, customDate: value } : null));
            }}
          />
          <button
            type="button"
            className={styles.actionPrimary}
            disabled={!hasSelectedTargets || checkInPopover.customDate === ""}
            onClick={() => {
              if (checkInPopover.customDate !== "") {
                applyCheckInDate(checkInPopover.customDate);
              }
            }}
          >
            Pick Date
          </button>
          <button
            type="button"
            className={styles.actionSecondary}
            disabled={!hasSelectedTargets}
            onClick={() => applyCheckInDate(null)}
          >
            Clear
          </button>
        </div>
      </section>
    );
  };

  const resolveOwningBundleTitle = (
    contactId: EntityId,
    bundleIds: readonly EntityId[],
  ): string => {
    for (const bundleId of bundleIds) {
      const hasEdge = graph.edges.has_contact.some(
        (edge) =>
          edge.entity_id === bundleId && edge.contact_id === contactId && edge.role !== "rejected",
      );
      if (hasEdge) {
        return getEntityTitle(graph, bundleId) ?? "Bundle";
      }
    }
    const fallbackId = bundleIds[0];
    return fallbackId !== undefined ? (getEntityTitle(graph, fallbackId) ?? "Bundle") : "Bundle";
  };

  const renderContactContextAndAction = (entityId: EntityId, isGate: boolean) => {
    if (isGate) {
      const directContacts = graph.edges.has_contact
        .filter((e) => e.entity_id === entityId && e.role !== "rejected")
        .map((e) => getOwnRecordValue(graph.contacts, e.contact_id))
        .filter((c): c is NonNullable<typeof c> => c !== undefined);

      if (directContacts.length === 0) {
        return {
          attribution: (
            <button
              type="button"
              className={styles.contactButton}
              onClick={(event) => {
                event.stopPropagation();
                inspectEntity(entityId, "contacts");
              }}
            >
              Assign contact
            </button>
          ),
          actionButton: null,
        };
      }

      return {
        attribution: (
          <>
            {directContacts.map((contact) => (
              <span key={contact.id} className={styles.contactChip}>
                {contact.name}
              </span>
            ))}
          </>
        ),
        actionButton: (
          <button
            type="button"
            className={styles.actionSecondary}
            onClick={() => onOpenQuickContact({ entityId, entityType: "gate" })}
          >
            Contact
          </button>
        ),
      };
    }

    const fallback = getOwnRecordValue(derived.task_contact_fallbacks, entityId);
    if (fallback === undefined || fallback.kind === "none") {
      return {
        attribution: (
          <button
            type="button"
            className={styles.contactButton}
            onClick={(event) => {
              event.stopPropagation();
              inspectEntity(entityId, "contacts");
            }}
          >
            Assign contact
          </button>
        ),
        actionButton: null,
      };
    }

    if (fallback.kind === "direct") {
      return {
        attribution: (
          <>
            {fallback.contact_ids.map((cId) => {
              const contact = getOwnRecordValue(graph.contacts, cId);
              return contact !== undefined ? (
                <span key={cId} className={styles.contactChip}>
                  {contact.name}
                </span>
              ) : null;
            })}
          </>
        ),
        actionButton: (
          <button
            type="button"
            className={styles.actionSecondary}
            onClick={() => onOpenQuickContact({ entityId, entityType: "task" })}
          >
            Contact
          </button>
        ),
      };
    }

    if (fallback.kind === "inherited_selected" || fallback.kind === "inherited_single_candidate") {
      const bundleIds =
        fallback.kind === "inherited_single_candidate" ? [fallback.bundle_id] : fallback.bundle_ids;
      const ids =
        fallback.kind === "inherited_single_candidate"
          ? [fallback.contact_id]
          : fallback.contact_ids;
      return {
        attribution: (
          <>
            {ids.map((cId) => {
              const contact = getOwnRecordValue(graph.contacts, cId);
              if (contact === undefined) {
                return null;
              }
              const bundleTitle = resolveOwningBundleTitle(cId, bundleIds);
              return (
                <span key={cId} className={styles.contactChip}>
                  {contact.name} · From {bundleTitle}
                </span>
              );
            })}
          </>
        ),
        actionButton: (
          <button
            type="button"
            className={styles.actionSecondary}
            onClick={() => onOpenQuickContact({ entityId, entityType: "task" })}
          >
            Contact
          </button>
        ),
      };
    }

    // multiple_candidates
    const bundleTitles = fallback.bundle_ids
      .map((bundleId) => getEntityTitle(graph, bundleId))
      .filter((title): title is string => title !== null);
    const bundleLabel = bundleTitles.length > 0 ? bundleTitles.join(", ") : "Bundle";
    const count = fallback.contact_ids.length;
    return {
      attribution: (
        <button
          type="button"
          className={styles.contactButton}
          onClick={(event) => {
            event.stopPropagation();
            onOpenQuickContact({ entityId, entityType: "task" });
          }}
        >
          {count} candidate vendors in {bundleLabel}
        </button>
      ),
      actionButton: (
        <button
          type="button"
          className={styles.actionSecondary}
          onClick={() => onOpenQuickContact({ entityId, entityType: "task" })}
        >
          Vendors ({count})
        </button>
      ),
    };
  };

  const soonestUpcomingEntry = filteredUpcoming[0] ?? allUpcoming[0];
  const soonestUpcomingDate =
    soonestUpcomingEntry !== undefined
      ? (getOwnRecordValue(graph.gates, soonestUpcomingEntry.gate_id)?.unlock_date ?? null)
      : null;
  const nextUpcomingLabel =
    soonestUpcomingDate !== null ? formatShortDate(soonestUpcomingDate, today) : null;

  return (
    <div className={styles.container}>
      {/* Primary List: Waiting on Third Parties */}
      <section className={styles.section} aria-label="Waiting on Third Parties">
        <div className={styles.sectionHeader}>
          <div className={styles.headingGroup}>
            <h2 className={styles.heading}>Waiting on Third Parties</h2>
            <span className={styles.countBadge}>
              {activeFilterCount > 0
                ? `showing ${filteredWaiting.length} of ${allWaiting.length}`
                : allWaiting.length}
            </span>
          </div>
        </div>

        <FilterBar
          segment="waiting"
          matchCount={filteredWaiting.length}
          totalCount={allWaiting.length}
        />

        {filteredWaiting.length > 0 ? (
          <div className={styles.list}>
            {filteredWaiting.map((entityId) => {
              const isGate = getOwnRecordValue(graph.gates, entityId) !== undefined;
              const waitingTask = getOwnRecordValue(graph.tasks, entityId);
              const isRecurringTask = waitingTask !== undefined && waitingTask.recurrence !== null;
              const { attribution, actionButton } = renderContactContextAndAction(entityId, isGate);

              return (
                <div key={entityId}>
                  <QueueRow
                    entityId={entityId}
                    dateContext="waiting"
                    contactAttribution={attribution}
                    actions={
                      <>
                        <button
                          type="button"
                          className={styles.actionPrimary}
                          onClick={() => {
                            void takeTurnEntity(entityId);
                          }}
                        >
                          My Turn
                        </button>
                        <button
                          type="button"
                          className={styles.actionSecondary}
                          onClick={() => openCheckInForEntity(entityId)}
                        >
                          Check-In
                        </button>
                        {actionButton}
                        <button
                          type="button"
                          className={styles.actionSecondary}
                          onClick={() => {
                            if (isRecurringTask) {
                              void completeRecurringTask(entityId);
                            } else {
                              void completeOrUnlock(entityId);
                            }
                          }}
                        >
                          {isGate ? "Unlock" : isRecurringTask ? "Mark done" : "Done"}
                        </button>
                      </>
                    }
                  />
                  {renderCheckInPopover(entityId)}
                </div>
              );
            })}
          </div>
        ) : allWaiting.length > 0 ? (
          <div className={styles.emptyCard}>
            <p>No waiting items match your current filters</p>
            <button
              type="button"
              className={styles.actionSecondary}
              onClick={() =>
                updateFocusSession((prev) => ({
                  ...prev,
                  waiting: clearWaitingFilters(),
                }))
              }
            >
              Clear all filters
            </button>
          </div>
        ) : (
          <div className={styles.emptyCard}>
            <p>Nothing waiting on third parties right now</p>
          </div>
        )}
      </section>

      {/* Collapsible Section: Upcoming / Waiting for Date */}
      {allUpcoming.length > 0 ? (
        <section className={styles.upcomingSection} aria-label="Upcoming / Waiting for Date">
          <button
            type="button"
            className={styles.collapsibleToggle}
            aria-expanded={isUpcomingExpanded}
            onClick={() => toggleSection("upcoming", isUpcomingExpanded)}
          >
            <span>
              Upcoming / Waiting for Date ·{" "}
              {activeFilterCount > 0
                ? `${filteredUpcoming.length} of ${allUpcoming.length}`
                : allUpcoming.length}{" "}
              {allUpcoming.length === 1 ? "gate" : "gates"}
              {nextUpcomingLabel !== null ? ` · Next: ${nextUpcomingLabel}` : ""}
            </span>
            {!isUpcomingExpanded && activeFilterCount > 0 && filteredUpcoming.length > 0 ? (
              <span className={styles.matchingPill}>· {filteredUpcoming.length} matching</span>
            ) : null}
            <span aria-hidden="true">{isUpcomingExpanded ? "▾" : "▸"}</span>
          </button>

          {isUpcomingExpanded ? (
            filteredUpcoming.length > 0 ? (
              <div className={styles.list}>
                {filteredUpcoming.map((entry) => {
                  const gate = getOwnRecordValue(graph.gates, entry.gate_id);
                  const derivedGate = getOwnRecordValue(derived.gates, entry.gate_id);
                  if (gate === undefined || derivedGate === undefined) {
                    return null;
                  }
                  const formattedDate =
                    gate.unlock_date !== null ? formatUnlockDate(gate.unlock_date, today) : null;
                  const holdsCount = derivedGate.blast_radius.total;

                  return (
                    <QueueRow
                      key={entry.gate_id}
                      entityId={entry.gate_id}
                      extraBadges={
                        <>
                          {formattedDate !== null ? (
                            <span className={styles.calendarPill}>{formattedDate.text}</span>
                          ) : null}
                          {entry.is_rollup_umbrella ? (
                            <span className={styles.umbrellaPill}>
                              {entry.locked_sub_gate_count > 0
                                ? `${entry.locked_sub_gate_count} ${entry.locked_sub_gate_count === 1 ? "sub-gate" : "sub-gates"} left`
                                : "All sub-gates unlocked"}
                            </span>
                          ) : null}
                          {holdsCount > 0 ? (
                            <button
                              type="button"
                              className={styles.impactButton}
                              onClick={(event) => {
                                event.stopPropagation();
                                inspectEntity(entry.gate_id, "blocks-unlocks");
                              }}
                            >
                              Holds {holdsCount} {holdsCount === 1 ? "item" : "items"}
                            </button>
                          ) : null}
                        </>
                      }
                      actions={
                        entry.locked_sub_gate_count === 0 ? (
                          <button
                            type="button"
                            className={styles.actionSecondary}
                            onClick={() => {
                              void completeOrUnlock(entry.gate_id);
                            }}
                          >
                            Unlock Early
                          </button>
                        ) : null
                      }
                    />
                  );
                })}
              </div>
            ) : (
              <p className={styles.sectionSubtitle}>
                No upcoming date gates match your current filters.
              </p>
            )
          ) : null}
        </section>
      ) : null}

      {/* Collapsible Section: Passive Watch */}
      {allPassive.length > 0 ? (
        <section className={styles.passiveSection} aria-label="Passive Watch">
          <button
            type="button"
            className={styles.collapsibleToggle}
            aria-expanded={isPassiveExpanded}
            onClick={() => toggleSection("passiveWatch", isPassiveExpanded)}
          >
            <span>
              Passive Watch ·{" "}
              {activeFilterCount > 0
                ? `${filteredPassive.length} of ${allPassive.length}`
                : allPassive.length}{" "}
              {allPassive.length === 1 ? "gate" : "gates"}
            </span>
            {derived.focus_badges.passive_watch_overdue_count > 0 ? (
              <span className={styles.overduePill}>
                · {derived.focus_badges.passive_watch_overdue_count} overdue
              </span>
            ) : null}
            {!isPassiveExpanded && activeFilterCount > 0 && filteredPassive.length > 0 ? (
              <span className={styles.matchingPill}>· {filteredPassive.length} matching</span>
            ) : null}
            <span aria-hidden="true">{isPassiveExpanded ? "▾" : "▸"}</span>
          </button>

          {isPassiveExpanded ? (
            <>
              <p className={styles.sectionSubtitle}>External milestones without a follow-up task</p>
              {filteredPassive.length > 0 ? (
                <div className={styles.list}>
                  {filteredPassive.map((gateId) => (
                    <div key={gateId}>
                      <QueueRow
                        entityId={gateId}
                        dateContext="waiting"
                        actions={
                          <>
                            <button
                              type="button"
                              className={styles.actionPrimary}
                              onClick={() => {
                                void completeOrUnlock(gateId);
                              }}
                            >
                              Unlock Gate
                            </button>
                            <button
                              type="button"
                              className={styles.actionSecondary}
                              onClick={() => openCheckInForEntity(gateId)}
                            >
                              Set Check-In
                            </button>
                          </>
                        }
                      />
                      {renderCheckInPopover(gateId)}
                    </div>
                  ))}
                </div>
              ) : (
                <p className={styles.sectionSubtitle}>
                  No passive watch gates match your current filters.
                </p>
              )}
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

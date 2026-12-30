import { Calendar, ChevronDown, ChevronRight, Pin } from "lucide-react";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import {
  type BundleContactRole,
  type Contact,
  type EntityId,
  type GateBallInCourt,
  getEntity,
  getEntityTitle,
} from "../../../domain";
import { addIsoDays, formatUnlockDate } from "../../format/dates";
import { BUNDLE_CONTACT_ROLE_LABELS } from "../../format/labels";
import { getLiveStatusPill } from "../../format/status";
import { useCasaOpsApp } from "../../state/context";
import { ActivityTimelineSection } from "../../timeline/ActivityTimelineSection";
import styles from "../EntityInspectionDrawer.module.css";
import {
  CONTACT_BUCKET_LABELS,
  CONTACT_ROW_HOLD_MS,
  ContactChannelButtons,
  type ContactRowHoldState,
  type ContactWorkBucket,
  type ContactWorkItem,
  type EntityChipRenderer,
  ISO_DATE_RE,
} from "./inspectorHelpers";

export interface InspectorContactSectionProps {
  readonly contact: Contact;
  readonly entityId: EntityId;
  readonly isBusy: boolean;
  readonly setIsBusy: React.Dispatch<React.SetStateAction<boolean>>;
  readonly contactRowCheckInId: EntityId | null;
  readonly setContactRowCheckInId: React.Dispatch<React.SetStateAction<EntityId | null>>;
  readonly activitySectionRef: React.RefObject<HTMLElement | null>;
  readonly onTimelineDirtyChange: (dirty: boolean) => void;
  readonly onTimelineDraftTextChange: (text: string) => void;
  readonly renderEntityChip: EntityChipRenderer;
}

export function InspectorContactSection({
  contact,
  entityId,
  isBusy,
  setIsBusy,
  contactRowCheckInId,
  setContactRowCheckInId,
  activitySectionRef,
  onTimelineDirtyChange,
  onTimelineDraftTextChange,
  renderEntityChip,
}: InspectorContactSectionProps): React.JSX.Element {
  const {
    graph,
    derived,
    today,
    pushInspectEntity,
    handOffEntity,
    takeTurnEntity,
    setEntityBallInCourt,
    updateCheckInDates,
    linkContactToEntity,
  } = useCasaOpsApp();

  const [showContactBlockedPaused, setShowContactBlockedPaused] = useState(false);
  const [showContactResolved, setShowContactResolved] = useState(false);
  const [expandedContactBundles, setExpandedContactBundles] = useState<Record<EntityId, boolean>>(
    {},
  );
  const [heldContactRows, setHeldContactRows] = useState<Record<EntityId, ContactRowHoldState>>({});
  const contactHoldTimersRef = useRef<Map<EntityId, number>>(new Map());

  useEffect(() => {
    setShowContactBlockedPaused(false);
    setShowContactResolved(false);
    setExpandedContactBundles({});
    setHeldContactRows({});
    for (const timerId of contactHoldTimersRef.current.values()) {
      window.clearTimeout(timerId);
    }
    contactHoldTimersRef.current.clear();
  }, [entityId]);

  useEffect(() => {
    return () => {
      for (const timerId of contactHoldTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      contactHoldTimersRef.current.clear();
    };
  }, []);

  const scheduleContactRowHold = (
    itemId: EntityId,
    sourceBucket: ContactWorkBucket,
    expectedBallInCourt: GateBallInCourt,
  ) => {
    const existingTimer = contactHoldTimersRef.current.get(itemId);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
    }
    setHeldContactRows((prev) => ({
      ...prev,
      [itemId]: { sourceBucket, expectedBallInCourt },
    }));
    const timerId = window.setTimeout(() => {
      contactHoldTimersRef.current.delete(itemId);
      setHeldContactRows((prev) => {
        if (!Object.hasOwn(prev, itemId)) {
          return prev;
        }
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
    }, CONTACT_ROW_HOLD_MS);
    contactHoldTimersRef.current.set(itemId, timerId);
  };

  const handleContactRowTurnToggle = async (
    item: ContactWorkItem,
    bucket: ContactWorkBucket,
  ): Promise<void> => {
    setIsBusy(true);
    try {
      let ok = false;
      let nextOwner: GateBallInCourt = "me";
      if (item.ballInCourt === "me") {
        nextOwner = "external";
        ok = await handOffEntity(item.id);
      } else if (item.ballInCourt === "external") {
        nextOwner = "me";
        ok = await takeTurnEntity(item.id);
      } else {
        nextOwner = "me";
        ok = await setEntityBallInCourt(item.id, "me", { preserveFollowUpDate: true });
      }
      if (ok) {
        const rawHold = heldContactRows[item.id];
        const activeSourceBucket =
          rawHold !== undefined && item.ballInCourt === rawHold.expectedBallInCourt
            ? rawHold.sourceBucket
            : bucket;
        scheduleContactRowHold(item.id, activeSourceBucket, nextOwner);
      }
    } finally {
      setIsBusy(false);
    }
  };

  const renderContactWorkRow = (
    item: ContactWorkItem,
    bucket: ContactWorkBucket,
  ): React.JSX.Element => {
    const isRowCheckInOpen = contactRowCheckInId === item.id;
    const isOverdueRow = bucket === "overdue";
    const rawHold = heldContactRows[item.id];
    const activeHold =
      rawHold !== undefined && item.ballInCourt === rawHold.expectedBallInCourt
        ? rawHold
        : undefined;
    const movedBadgeLabel =
      activeHold !== undefined
        ? item.naturalBucket !== activeHold.sourceBucket
          ? `Moved to ${CONTACT_BUCKET_LABELS[item.naturalBucket]}`
          : item.ballInCourt === "external"
            ? "Turn: Waiting on Them"
            : "Turn: My Turn"
        : null;
    const turnButtonLabel =
      item.ballInCourt === "me"
        ? "Hand Off"
        : item.ballInCourt === "external"
          ? "My Turn"
          : "Take Turn";

    return (
      <div
        key={`${bucket}-${item.id}`}
        className={`${styles.contactWorkRow} ${isOverdueRow ? styles.contactWorkRowOverdue : ""}`}
      >
        <div className={styles.contactWorkHeader}>
          <button
            type="button"
            className={styles.contactNameButton}
            onClick={() => pushInspectEntity(item.id)}
          >
            {item.title}
          </button>
          <span className={styles.chipMeta}>
            {movedBadgeLabel !== null && (
              <span className={styles.movedBadge}>{movedBadgeLabel}</span>
            )}
            {item.viaBundleTitle !== null && (
              <span className={styles.statusPill}>via {item.viaBundleTitle}</span>
            )}
            {bucket === "overdue" && <span className={styles.statusPill}>Overdue</span>}
            {bucket === "locked_gates" && item.unlockDate !== null && (
              <span className={styles.statusPill}>
                {formatUnlockDate(item.unlockDate, today).text}
              </span>
            )}
            {bucket === "locked_gates" && item.holdsCount > 0 && (
              <span className={styles.statusPill}>
                Holds {item.holdsCount} {item.holdsCount === 1 ? "item" : "items"}
              </span>
            )}
            {bucket === "blocked_paused" && (
              <span className={styles.statusPill}>
                {item.isPaused ? "Paused" : (item.blockerSummary ?? "Blocked")}
              </span>
            )}
            {bucket !== "blocked_paused" && (
              <span className={styles.statusPill}>
                {getLiveStatusPill(graph, derived, item.id)}
              </span>
            )}
          </span>
        </div>

        <div className={styles.contactWorkActions}>
          <button
            type="button"
            className={styles.compactButton}
            disabled={isBusy}
            onClick={(event) => {
              event.stopPropagation();
              void handleContactRowTurnToggle(item, bucket);
            }}
          >
            {turnButtonLabel}
          </button>
          {(bucket === "overdue" || bucket === "waiting") && (
            <button
              type="button"
              className={styles.compactButton}
              disabled={isBusy}
              onClick={(event) => {
                event.stopPropagation();
                setContactRowCheckInId((prev) => (prev === item.id ? null : item.id));
              }}
            >
              <Calendar size={13} aria-hidden="true" />
              <span>Check-In</span>
            </button>
          )}
          {item.viaBundleTitle !== null && (
            <button
              type="button"
              className={styles.compactButton}
              disabled={isBusy}
              onClick={(event) => {
                event.stopPropagation();
                void linkContactToEntity(item.id, entityId, null);
              }}
            >
              <Pin size={13} aria-hidden="true" />
              <span>Pin to contact</span>
            </button>
          )}
        </div>

        {isRowCheckInOpen && (
          <div className={styles.dateEditor}>
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={isBusy}
              onClick={() => {
                void updateCheckInDates(
                  [{ id: item.id, entityType: item.entityType }],
                  addIsoDays(today, 2),
                ).then((ok) => {
                  if (ok) setContactRowCheckInId(null);
                });
              }}
            >
              +2d
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={isBusy}
              onClick={() => {
                void updateCheckInDates(
                  [{ id: item.id, entityType: item.entityType }],
                  addIsoDays(today, 7),
                ).then((ok) => {
                  if (ok) setContactRowCheckInId(null);
                });
              }}
            >
              +1w
            </button>
            <input
              type="date"
              aria-label={`Check-in date for ${item.title}`}
              className={styles.dateInput}
              value={item.followUpDate ?? ""}
              onChange={(event) => {
                const value = event.target.value;
                if (ISO_DATE_RE.test(value)) {
                  void updateCheckInDates(
                    [{ id: item.id, entityType: item.entityType }],
                    value,
                  ).then((ok) => {
                    if (ok) setContactRowCheckInId(null);
                  });
                }
              }}
            />
            {item.followUpDate !== null && (
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={isBusy}
                onClick={() => {
                  void updateCheckInDates(
                    [{ id: item.id, entityType: item.entityType }],
                    null,
                  ).then((ok) => {
                    if (ok) setContactRowCheckInId(null);
                  });
                }}
              >
                Clear
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const linkedEdges = graph.edges.has_contact.filter((edge) => edge.contact_id === entityId);
  const directTaskIdSet = new Set<EntityId>();
  const overdueItems: ContactWorkItem[] = [];
  const waitingItems: ContactWorkItem[] = [];
  const myTurnItems: ContactWorkItem[] = [];
  const lockedGateItems: ContactWorkItem[] = [];
  const blockedPausedItems: ContactWorkItem[] = [];
  const linkedBundles: {
    readonly id: EntityId;
    readonly role: BundleContactRole | null;
  }[] = [];
  const resolvedIds: EntityId[] = [];

  const pushContactItem = (item: ContactWorkItem) => {
    const rawHold = heldContactRows[item.id];
    const activeHold =
      rawHold !== undefined && item.ballInCourt === rawHold.expectedBallInCourt
        ? rawHold
        : undefined;
    const effectiveBucket = activeHold !== undefined ? activeHold.sourceBucket : item.naturalBucket;
    switch (effectiveBucket) {
      case "overdue":
        overdueItems.push(item);
        break;
      case "waiting":
        waitingItems.push(item);
        break;
      case "my_turn":
        myTurnItems.push(item);
        break;
      case "locked_gates":
        lockedGateItems.push(item);
        break;
      case "blocked_paused":
        blockedPausedItems.push(item);
        break;
    }
  };

  const partitionTask = (taskId: EntityId, viaBundleTitle: string | null) => {
    const task = graph.tasks[taskId];
    if (task === undefined) return;
    if (task.status === "done" || task.status === "canceled") {
      if (viaBundleTitle === null) {
        resolvedIds.push(task.id);
      }
      return;
    }
    const dTask = derived.tasks[task.id];
    const isPaused = task.status === "deferred" || (dTask?.is_effectively_deferred ?? false);
    const isBlocked = dTask?.is_blocked ?? false;
    const firstBlockerId = dTask?.root_blockers[0]?.node_id ?? null;
    const blockerSummary =
      firstBlockerId !== null
        ? `Blocked by ${getEntityTitle(graph, firstBlockerId) ?? firstBlockerId}`
        : null;

    const isOverdue =
      !isPaused &&
      ((task.follow_up_date !== null && task.follow_up_date <= today) ||
        (dTask !== undefined && dTask.overdue_pushed_gate_ids.length > 0));

    const naturalBucket: ContactWorkBucket = isOverdue
      ? "overdue"
      : isPaused || isBlocked
        ? "blocked_paused"
        : task.ball_in_court === "external"
          ? "waiting"
          : "my_turn";

    pushContactItem({
      id: task.id,
      entityType: "task",
      title: task.title,
      ballInCourt: task.ball_in_court,
      followUpDate: task.follow_up_date,
      viaBundleTitle,
      blockerSummary,
      isPaused,
      unlockDate: null,
      holdsCount: 0,
      naturalBucket,
    });
  };

  for (const edge of linkedEdges) {
    const target = getEntity(graph, edge.entity_id);
    if (target === null) continue;
    if (target.type === "bundle") {
      linkedBundles.push({ id: target.entity.id, role: edge.role });
      continue;
    }
    if (target.type === "task") {
      directTaskIdSet.add(target.entity.id);
      partitionTask(target.entity.id, null);
    } else if (target.type === "gate") {
      const gate = target.entity;
      if (gate.status === "unlocked") {
        resolvedIds.push(gate.id);
        continue;
      }
      const dGate = derived.gates[gate.id];
      const isOverdue = gate.follow_up_date !== null && gate.follow_up_date <= today;
      const naturalBucket: ContactWorkBucket = isOverdue
        ? "overdue"
        : !dGate?.is_blocked && gate.ball_in_court === "external"
          ? "waiting"
          : !dGate?.is_blocked && gate.ball_in_court === "me"
            ? "my_turn"
            : "locked_gates";

      pushContactItem({
        id: gate.id,
        entityType: "gate",
        title: gate.title,
        ballInCourt: gate.ball_in_court,
        followUpDate: gate.follow_up_date,
        viaBundleTitle: null,
        blockerSummary: null,
        isPaused: false,
        unlockDate: gate.unlock_date,
        holdsCount: dGate?.blast_radius.total ?? 0,
        naturalBucket,
      });
    }
  }

  for (const task of Object.values(graph.tasks)) {
    if (directTaskIdSet.has(task.id)) continue;
    if (task.status === "done" || task.status === "canceled") continue;
    const fallback = derived.task_contact_fallbacks[task.id];
    if (fallback === undefined) continue;

    let matchingBundleId: EntityId | null = null;
    if (fallback.kind === "inherited_selected" && fallback.contact_ids.includes(entityId)) {
      matchingBundleId =
        fallback.bundle_ids.find((bid) =>
          graph.edges.has_contact.some(
            (e) => e.entity_id === bid && e.contact_id === entityId && e.role === "selected",
          ),
        ) ??
        fallback.bundle_ids[0] ??
        null;
    } else if (fallback.kind === "inherited_single_candidate" && fallback.contact_id === entityId) {
      matchingBundleId = fallback.bundle_id;
    }

    if (matchingBundleId !== null) {
      const bundleTitle = getEntityTitle(graph, matchingBundleId) ?? matchingBundleId;
      partitionTask(task.id, bundleTitle);
    }
  }

  const sortedLinkedBundles = [...linkedBundles].sort((a, b) => {
    const aRej = a.role === "rejected" ? 1 : 0;
    const bRej = b.role === "rejected" ? 1 : 0;
    if (aRej !== bRej) return aRej - bRej;
    const titleA = getEntityTitle(graph, a.id) ?? a.id;
    const titleB = getEntityTitle(graph, b.id) ?? b.id;
    return titleA.localeCompare(titleB);
  });

  const hasAnyOperationalWork =
    overdueItems.length > 0 ||
    waitingItems.length > 0 ||
    myTurnItems.length > 0 ||
    lockedGateItems.length > 0 ||
    blockedPausedItems.length > 0 ||
    sortedLinkedBundles.length > 0;

  return (
    <>
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Quick Contact</h3>
        <ContactChannelButtons contact={contact} />
      </section>

      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Linked Work</h3>

        {overdueItems.length > 0 && (
          <div className={styles.chipList}>
            <h4 className={styles.subGroupTitle}>Overdue ({overdueItems.length})</h4>
            {overdueItems.map((item) => renderContactWorkRow(item, "overdue"))}
          </div>
        )}

        {waitingItems.length > 0 && (
          <div className={styles.chipList}>
            <h4 className={styles.subGroupTitle}>Waiting on Them ({waitingItems.length})</h4>
            {waitingItems.map((item) => renderContactWorkRow(item, "waiting"))}
          </div>
        )}

        {myTurnItems.length > 0 && (
          <div className={styles.chipList}>
            <h4 className={styles.subGroupTitle}>My Turn ({myTurnItems.length})</h4>
            {myTurnItems.map((item) => renderContactWorkRow(item, "my_turn"))}
          </div>
        )}

        {lockedGateItems.length > 0 && (
          <div className={styles.chipList}>
            <h4 className={styles.subGroupTitle}>Locked Gates ({lockedGateItems.length})</h4>
            {lockedGateItems.map((item) => renderContactWorkRow(item, "locked_gates"))}
          </div>
        )}

        {blockedPausedItems.length > 0 && (
          <div className={styles.chipList}>
            <button
              type="button"
              className={styles.disclosureButton}
              aria-expanded={showContactBlockedPaused}
              onClick={() => setShowContactBlockedPaused((prev) => !prev)}
            >
              <span className={styles.disclosureLabel}>
                {showContactBlockedPaused ? (
                  <ChevronDown size={15} aria-hidden="true" />
                ) : (
                  <ChevronRight size={15} aria-hidden="true" />
                )}
                <span>Blocked &amp; Paused ({blockedPausedItems.length})</span>
              </span>
            </button>
            {showContactBlockedPaused &&
              blockedPausedItems.map((item) => renderContactWorkRow(item, "blocked_paused"))}
          </div>
        )}

        {sortedLinkedBundles.length > 0 && (
          <div className={styles.chipList}>
            <h4 className={styles.subGroupTitle}>Bundles ({sortedLinkedBundles.length})</h4>
            {sortedLinkedBundles.map(({ id: bundleId, role }) => {
              const bTitle = getEntityTitle(graph, bundleId) ?? bundleId;
              const bRollup = derived.bundle_rollups[bundleId];
              const bMembers = graph.edges.in_bundle
                .filter((edge) => edge.bundle_id === bundleId)
                .map((edge) => edge.entity_id);
              const isBundleExpanded = expandedContactBundles[bundleId] === true;
              return (
                <div key={`contact-bundle-${bundleId}`} className={styles.bundleSummaryCard}>
                  <div className={styles.contactCardHeader}>
                    <button
                      type="button"
                      className={styles.contactNameButton}
                      onClick={() => pushInspectEntity(bundleId)}
                    >
                      {bTitle}
                    </button>
                    <span className={styles.chipMeta}>
                      <span className={styles.statusPill}>
                        {role !== null ? BUNDLE_CONTACT_ROLE_LABELS[role] : "Role not set"}
                      </span>
                      {bRollup?.has_active_or_done && (
                        <span className={styles.statusPill}>
                          {bRollup.done}/{bRollup.done + bRollup.active} done
                        </span>
                      )}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={styles.disclosureButton}
                    aria-expanded={isBundleExpanded}
                    aria-label={`${isBundleExpanded ? "Hide" : "Show"} items in ${bTitle}`}
                    onClick={() =>
                      setExpandedContactBundles((prev) => ({
                        ...prev,
                        [bundleId]: !isBundleExpanded,
                      }))
                    }
                  >
                    <span className={styles.disclosureLabel}>
                      {isBundleExpanded ? (
                        <ChevronDown size={14} aria-hidden="true" />
                      ) : (
                        <ChevronRight size={14} aria-hidden="true" />
                      )}
                      <span>
                        {bMembers.length} {bMembers.length === 1 ? "item" : "items"} in bundle
                      </span>
                    </span>
                  </button>
                  {isBundleExpanded &&
                    (bMembers.length > 0 ? (
                      <div className={styles.chipList}>
                        {bMembers.map((mid) => renderEntityChip(mid, undefined, `cb-${bundleId}`))}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>No items in this bundle yet.</p>
                    ))}
                </div>
              );
            })}
          </div>
        )}

        {!hasAnyOperationalWork && resolvedIds.length === 0 && (
          <p className={styles.mutedText}>No items linked to this contact yet.</p>
        )}
      </section>

      {/* Elevated Aggregated Activity Timeline directly above Completed & Canceled (AC-8) */}
      <section ref={activitySectionRef} className={styles.section}>
        <h3 className={styles.sectionTitle}>Aggregated Activity Timeline</h3>
        <ActivityTimelineSection
          entityId={entityId}
          entityType="contact"
          entityTitle={contact.name}
          onDirtyChange={onTimelineDirtyChange}
          onDraftTextChange={onTimelineDraftTextChange}
        />
      </section>

      {resolvedIds.length > 0 && (
        <section className={styles.section}>
          <button
            type="button"
            className={styles.disclosureButton}
            aria-expanded={showContactResolved}
            onClick={() => setShowContactResolved((prev) => !prev)}
          >
            <span className={styles.disclosureLabel}>
              {showContactResolved ? (
                <ChevronDown size={15} aria-hidden="true" />
              ) : (
                <ChevronRight size={15} aria-hidden="true" />
              )}
              <span>Completed &amp; Canceled ({resolvedIds.length})</span>
            </span>
          </button>
          {showContactResolved && (
            <div className={styles.chipList}>
              {resolvedIds.map((id) => renderEntityChip(id, undefined, "contact-resolved"))}
            </div>
          )}
        </section>
      )}
    </>
  );
}

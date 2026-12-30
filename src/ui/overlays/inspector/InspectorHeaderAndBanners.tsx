import {
  Activity,
  Check,
  FileText,
  Filter,
  GitFork,
  Link2,
  MapPin,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Trash2,
} from "lucide-react";
import type React from "react";
import {
  type DerivedBlockableBase,
  type DerivedDeliverableState,
  type DerivedGateState,
  type DerivedTaskState,
  type EntityId,
  type EntityLookup,
  getContactAggregatedTimeline,
  getEntityRegions,
  getEntityTitle,
  getTaskInheritedSpaceSpecs,
  type IsoDate,
  isResolvedNode,
  type Priority,
} from "../../../domain";
import { computeScheduleConflict } from "../../../domain/calendar";
import { DiscoveryFulfillsRepairBanner } from "../../discovery/DiscoveryFulfillsRepairBanner";
import { formatShortDate } from "../../format/dates";
import { describeBlockingReasons, ENTITY_TYPE_LABELS, PRIORITY_LABELS } from "../../format/labels";
import { getLiveStatusPill } from "../../format/status";
import { useCasaOpsApp } from "../../state/context";
import styles from "../EntityInspectionDrawer.module.css";
import {
  type EntityChipRenderer,
  formatMonthDay,
  PRIORITY_RANK,
  priorityClassName,
  resolveRootDeferredIds,
  type TextDraftState,
} from "./inspectorHelpers";

export interface InspectorHeaderAndBannersProps {
  readonly entityId: EntityId;
  readonly lookup: EntityLookup;
  readonly headingId: string;
  readonly isDesktop: boolean;
  readonly isBusy: boolean;
  readonly isResolved: boolean;
  readonly isDirectlyDeferred: boolean;
  readonly derivedNode: DerivedBlockableBase | null;
  readonly derivedTask: DerivedTaskState | null;
  readonly derivedDeliverable: DerivedDeliverableState | null;
  readonly derivedGate: DerivedGateState | null;
  readonly currentTitle: string;
  readonly titleEditor: TextDraftState | null;
  readonly setTitleEditor: React.Dispatch<React.SetStateAction<TextDraftState | null>>;
  readonly titleRemoteChanged: boolean;
  readonly canSaveTitle: boolean;
  readonly startTitleEdit: () => void;
  readonly submitTitleEdit: (event?: React.FormEvent<HTMLFormElement>) => Promise<void>;
  readonly titleInputRef: React.RefObject<HTMLInputElement | null>;
  readonly isOverflowOpen: boolean;
  readonly setIsOverflowOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly activitySectionRef: React.RefObject<HTMLElement | null>;
  readonly cancellationSectionRef: React.RefObject<HTMLElement | null>;
  readonly applyScheduledDate: (nextDate: IsoDate | null) => Promise<void>;
  readonly renderEntityChip: EntityChipRenderer;
}

export function InspectorHeaderAndBanners({
  entityId,
  lookup,
  headingId,
  isDesktop,
  isBusy,
  isResolved,
  isDirectlyDeferred,
  derivedNode,
  derivedTask,
  derivedDeliverable,
  derivedGate,
  currentTitle,
  titleEditor,
  setTitleEditor,
  titleRemoteChanged,
  canSaveTitle,
  startTitleEdit,
  submitTitleEdit,
  titleInputRef,
  isOverflowOpen,
  setIsOverflowOpen,
  activitySectionRef,
  cancellationSectionRef,
  applyScheduledDate,
  renderEntityChip,
}: InspectorHeaderAndBannersProps): React.JSX.Element {
  const {
    graph,
    derived,
    today,
    route,
    pushInspectEntity,
    closeInspectEntity,
    filterFocusToSpace,
    navigateToGraph,
    navigateToBlueprintMap,
    startLinkOnMap,
    onViewInGraph,
    openCapture,
    openBulkWireModal,
    openDeleteEntityModal,
    openSpecsPreview,
    completeOrUnlock,
    setTaskOrDeliverableInProgress,
    reopenEntity,
    handOffEntity,
    takeTurnEntity,
    dismissCancellationReviewItem,
    dismissAllCancellationReviews,
    resumeDeferredTargets,
    requestDeferEntity,
    requestCancelEntity,
  } = useCasaOpsApp();

  // Inline disabled reason for blocked / containment-locked items
  let completeDisabledReason: string | null = null;
  if (!isResolved && !isDirectlyDeferred && derivedNode !== null) {
    const reasons: string[] = [];
    if (lookup.type === "gate" && derivedGate !== null) {
      const nonDateReasons = derivedGate.blocking_reasons.filter(
        (reason) => reason.kind !== "unlock_date",
      );
      if (nonDateReasons.length > 0 || derivedGate.locked_sub_gate_count > 0) {
        reasons.push(describeBlockingReasons(nonDateReasons, derivedGate.locked_sub_gate_count));
      }
    } else if (derivedNode.is_blocked) {
      reasons.push(describeBlockingReasons(derivedNode.blocking_reasons, 0));
    }

    if (derivedTask !== null) {
      if (derivedTask.is_effectively_deferred) {
        const causes = derivedTask.deferred_via_ids
          .map((id) => getEntityTitle(graph, id) ?? id)
          .join(", ");
        reasons.push(`Paused via ${causes}`);
      }
      const activeOpenChildCount = Math.max(
        0,
        derivedTask.unresolved_child_count - derivedTask.deferred_child_ids.length,
      );
      if (activeOpenChildCount > 0) {
        reasons.push(
          `${activeOpenChildCount} open ${activeOpenChildCount === 1 ? "subtask" : "subtasks"}`,
        );
      }
      if (derivedTask.deferred_child_ids.length > 0) {
        reasons.push(
          `${derivedTask.deferred_child_ids.length} paused ${derivedTask.deferred_child_ids.length === 1 ? "subtask" : "subtasks"}`,
        );
      }
    }

    if (derivedDeliverable !== null) {
      const activeOpenFulfillsCount = Math.max(
        0,
        derivedDeliverable.unresolved_fulfills_count -
          derivedDeliverable.deferred_fulfills_ids.length,
      );
      if (activeOpenFulfillsCount > 0) {
        reasons.push(
          `${activeOpenFulfillsCount} open delivery ${activeOpenFulfillsCount === 1 ? "step" : "steps"}`,
        );
      }
      if (derivedDeliverable.deferred_fulfills_ids.length > 0) {
        reasons.push(
          `${derivedDeliverable.deferred_fulfills_ids.length} paused delivery ${derivedDeliverable.deferred_fulfills_ids.length === 1 ? "step" : "steps"}`,
        );
      }
    }

    if (reasons.length > 0) {
      completeDisabledReason = reasons.join(" · ");
    }
  }

  const isGateEarlyUnlock =
    lookup.type === "gate" &&
    !isResolved &&
    completeDisabledReason === null &&
    lookup.entity.unlock_date !== null &&
    lookup.entity.unlock_date > today;

  const activeCancellationReviews = graph.cancellation_reviews.filter(
    (review) => review.dependent_id === entityId && review.dismissed_at === null,
  );
  const needsNextActionEntry =
    derived.queues.needs_next_action.find((entry) => entry.entity_id === entityId) ?? null;
  const isReadyInQueue = derived.queues.ready_to_complete_or_unlock.includes(entityId);
  const deferredQueueEntry =
    derived.queues.deferred.find((entry) => entry.entity_id === entityId) ?? null;

  let roomSpecsCount = 0;
  if (lookup.type === "task") {
    const inheritedSpecsRes = getTaskInheritedSpaceSpecs(graph, entityId);
    if (inheritedSpecsRes.ok) {
      roomSpecsCount = inheritedSpecsRes.value.length;
    }
  } else if (lookup.type === "deliverable") {
    const directSpaceSet = new Set(
      graph.edges.in_space
        .filter((edge) => edge.entity_id === entityId)
        .map((edge) => edge.space_id),
    );
    roomSpecsCount = graph.reference_specs.filter((spec) =>
      directSpaceSet.has(spec.entity_id),
    ).length;
  }

  const contactAllLinkedRes =
    lookup.type === "contact" ? getContactAggregatedTimeline(graph, entityId, "all_linked") : null;
  const contactAllLinkedTimeline = contactAllLinkedRes?.ok ? contactAllLinkedRes.value : [];

  const canDeferOrCancel = (lookup.type === "task" || lookup.type === "deliverable") && !isResolved;

  const scheduleConflict =
    lookup.type === "task" &&
    (lookup.entity.status === "todo" || lookup.entity.status === "in_progress") &&
    derivedNode !== null &&
    !derivedNode.is_effectively_deferred
      ? computeScheduleConflict(graph, derived, entityId)
      : null;

  let bundleHighestPriority: Priority | null = null;
  if (lookup.type === "bundle") {
    const memberIds = graph.edges.in_bundle
      .filter((edge) => edge.bundle_id === entityId)
      .map((edge) => edge.entity_id);
    for (const memberId of memberIds) {
      if (isResolvedNode(graph, memberId)) continue;
      const memberPriority =
        derived.tasks[memberId]?.effective_priority ??
        derived.deliverables[memberId]?.effective_priority ??
        null;
      if (
        memberPriority !== null &&
        (bundleHighestPriority === null ||
          PRIORITY_RANK[memberPriority] < PRIORITY_RANK[bundleHighestPriority])
      ) {
        bundleHighestPriority = memberPriority;
      }
    }
  }

  const renderOverflowMenu = () => (
    <div className={styles.overflowWrapper}>
      <button
        type="button"
        className={styles.secondaryButton}
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={isOverflowOpen}
        onClick={() => setIsOverflowOpen((prev) => !prev)}
      >
        <MoreHorizontal size={18} aria-hidden="true" />
      </button>
      {isOverflowOpen && (
        <div role="menu" className={styles.overflowMenu}>
          {canDeferOrCancel && !isDirectlyDeferred && (
            <button
              type="button"
              role="menuitem"
              className={styles.overflowMenuItem}
              onClick={() => {
                setIsOverflowOpen(false);
                void requestDeferEntity(entityId);
              }}
            >
              Pause (Defer)
            </button>
          )}
          {canDeferOrCancel && (
            <button
              type="button"
              role="menuitem"
              className={`${styles.overflowMenuItem} ${styles.overflowMenuDanger}`}
              onClick={() => {
                setIsOverflowOpen(false);
                void requestCancelEntity(entityId);
              }}
            >
              Cancel
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className={`${styles.overflowMenuItem} ${styles.overflowMenuDanger}`}
            onClick={() => {
              setIsOverflowOpen(false);
              openDeleteEntityModal(entityId);
            }}
          >
            <Trash2 size={15} aria-hidden="true" />
            <span>Delete {ENTITY_TYPE_LABELS[lookup.type]}</span>
          </button>
        </div>
      )}
    </div>
  );

  return (
    <>
      {/* Header, Inline Title Edit & Computed Status Bar */}
      <div className={styles.headerSection}>
        <div className={styles.badgeRow}>
          <span className={styles.typeBadge}>{ENTITY_TYPE_LABELS[lookup.type]}</span>
          {derivedNode !== null && (
            <span
              className={`${styles.priorityBadge} ${priorityClassName(derivedNode.effective_priority)}`}
            >
              {PRIORITY_LABELS[derivedNode.effective_priority].full}
            </span>
          )}
          {lookup.type === "bundle" && bundleHighestPriority !== null && (
            <span className={`${styles.priorityBadge} ${priorityClassName(bundleHighestPriority)}`}>
              {PRIORITY_LABELS[bundleHighestPriority].full}
            </span>
          )}
          <span className={styles.statusPill}>{getLiveStatusPill(graph, derived, entityId)}</span>
          {(lookup.type === "task" || lookup.type === "deliverable") && roomSpecsCount > 0 && (
            <button
              type="button"
              className={styles.jumpChip}
              onClick={() =>
                openSpecsPreview({
                  entityType: lookup.type,
                  entityId,
                })
              }
            >
              <FileText size={13} aria-hidden="true" />
              <span>Specs ({roomSpecsCount})</span>
            </button>
          )}
          {lookup.type === "contact" && (
            <button
              type="button"
              className={styles.jumpChip}
              onClick={() => {
                const el = activitySectionRef.current;
                if (el !== null && typeof el.scrollIntoView === "function") {
                  el.scrollIntoView({ behavior: "smooth", block: "start" });
                }
              }}
            >
              <Activity size={13} aria-hidden="true" />
              <span>Activity ({contactAllLinkedTimeline.length})</span>
            </button>
          )}
        </div>

        {titleEditor !== null ? (
          <form
            className={styles.titleEditForm}
            onSubmit={(event) => {
              void submitTitleEdit(event);
            }}
          >
            {titleRemoteChanged && (
              <div className={styles.staleBanner} role="status">
                <p className={styles.staleBannerText}>
                  Updated in another tab — Save replaces the newer text, or Discard &amp; Load
                  Latest.
                </p>
                <div className={styles.titleEditActions}>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() => setTitleEditor({ baseline: currentTitle, draft: currentTitle })}
                  >
                    Discard &amp; Load Latest
                  </button>
                </div>
              </div>
            )}
            <input
              ref={titleInputRef}
              type="text"
              aria-label="Title"
              className={styles.titleInput}
              value={titleEditor.draft}
              onChange={(event) =>
                setTitleEditor((prev) =>
                  prev !== null ? { ...prev, draft: event.target.value } : prev,
                )
              }
            />
            <div className={styles.titleEditActions}>
              <button type="submit" className={styles.primaryButton} disabled={!canSaveTitle}>
                Save
              </button>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => setTitleEditor(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <div className={styles.titleRow}>
            <h2 id={headingId} className={styles.title}>
              {currentTitle}
            </h2>
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Edit title"
              onClick={startTitleEdit}
            >
              <Pencil size={16} aria-hidden="true" />
            </button>
          </div>
        )}

        {derivedNode?.is_priority_inherited && derivedNode.priority_source_id !== null && (
          <button
            type="button"
            className={styles.elevationButton}
            onClick={() => {
              if (derivedNode.priority_source_id !== null) {
                pushInspectEntity(derivedNode.priority_source_id);
              }
            }}
          >
            Raised to {derivedNode.effective_priority} because it blocks{" "}
            {getEntityTitle(graph, derivedNode.priority_source_id) ??
              derivedNode.priority_source_id}
          </button>
        )}

        {derivedNode !== null && derivedNode.blast_radius.total > 0 && (
          <p className={styles.blastRadius}>
            Unblocks {derivedNode.blast_radius.immediately_unblocks_ids.length} right away · Helps
            move{" "}
            {Math.max(
              0,
              derivedNode.blast_radius.total -
                derivedNode.blast_radius.immediately_unblocks_ids.length,
            )}{" "}
            others ({derivedNode.blast_radius.total} total downstream)
          </p>
        )}

        {/* Space-specific header action & progress */}
        {lookup.type === "space" &&
          (() => {
            const boundRoomRegion = graph.regions.find(
              (r) =>
                r.kind === "room" &&
                r.status === "confirmed" &&
                r.bound_entity_id === lookup.entity.id,
            );
            return (
              <div className={styles.actionBar}>
                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={() => {
                    filterFocusToSpace(lookup.entity.id);
                    if (!isDesktop) {
                      closeInspectEntity();
                    }
                  }}
                >
                  <Filter size={16} aria-hidden="true" />
                  <span>Filter Focus to {lookup.entity.title}</span>
                </button>
                {boundRoomRegion !== undefined && (
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() =>
                      navigateToBlueprintMap({
                        floorId: boundRoomRegion.floor_id,
                        focusId: boundRoomRegion.id,
                        closeInspect: true,
                      })
                    }
                  >
                    <MapPin size={16} aria-hidden="true" />
                    <span>Show on map</span>
                  </button>
                )}
                {renderOverflowMenu()}
                {(() => {
                  const rollup = derived.space_rollups[lookup.entity.id];
                  if (rollup === undefined || !rollup.has_active_or_done) {
                    return (
                      <span className={styles.mutedText}>
                        No active items
                        {rollup !== undefined && rollup.deferred > 0
                          ? ` · ${rollup.deferred} paused`
                          : ""}
                      </span>
                    );
                  }
                  return (
                    <span className={styles.mutedText}>
                      {rollup.done} / {rollup.done + rollup.active} done
                      {rollup.deferred > 0 ? ` · ${rollup.deferred} paused` : ""}
                    </span>
                  );
                })()}
              </div>
            );
          })()}

        {/* Fixture-specific header actions */}
        {lookup.type === "fixture" &&
          (() => {
            const boundCompRegion = graph.regions.find(
              (r) =>
                r.kind === "component" &&
                r.status === "confirmed" &&
                r.bound_entity_id === lookup.entity.id,
            );
            return (
              <div className={styles.actionBar}>
                {boundCompRegion !== undefined && (
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() =>
                      navigateToBlueprintMap({
                        floorId: boundCompRegion.floor_id,
                        focusId: boundCompRegion.id,
                        closeInspect: true,
                      })
                    }
                  >
                    <MapPin size={16} aria-hidden="true" />
                    <span>Show on map</span>
                  </button>
                )}
                {renderOverflowMenu()}
              </div>
            );
          })()}

        {/* Bundle-specific header actions */}
        {lookup.type === "bundle" && (
          <div className={styles.actionBar}>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => openBulkWireModal({ bundleId: entityId })}
            >
              <Link2 size={16} aria-hidden="true" />
              <span>Link Gate</span>
            </button>
            {renderOverflowMenu()}
          </div>
        )}

        {/* Contact-specific header actions */}
        {lookup.type === "contact" && (
          <div className={styles.actionBar}>{renderOverflowMenu()}</div>
        )}

        {/* Blockable entity primary operational actions */}
        {derivedNode !== null && (
          <>
            <div className={styles.actionBar}>
              {isResolved ? (
                <button
                  type="button"
                  className={styles.primaryButton}
                  disabled={isBusy}
                  onClick={() => {
                    void reopenEntity(entityId);
                  }}
                >
                  <RotateCcw size={16} aria-hidden="true" />
                  <span>Reopen</span>
                </button>
              ) : isDirectlyDeferred ? (
                <button
                  type="button"
                  className={styles.primaryButton}
                  disabled={isBusy}
                  onClick={() => {
                    void resumeDeferredTargets([entityId]);
                  }}
                >
                  Resume
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className={styles.primaryButton}
                    disabled={isBusy || completeDisabledReason !== null}
                    onClick={() => {
                      void completeOrUnlock(entityId);
                    }}
                  >
                    <Check size={16} aria-hidden="true" />
                    <span>
                      {lookup.type === "gate"
                        ? isGateEarlyUnlock
                          ? "Unlock Early"
                          : "Unlock Gate"
                        : "Mark Done"}
                    </span>
                  </button>

                  {(lookup.type === "task" || lookup.type === "deliverable") && (
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      disabled={isBusy}
                      onClick={() => {
                        void setTaskOrDeliverableInProgress(
                          entityId,
                          lookup.entity.status !== "in_progress",
                        );
                      }}
                    >
                      {lookup.entity.status === "in_progress"
                        ? lookup.type === "task"
                          ? "Back to To Do"
                          : "Back to Planned"
                        : "Start"}
                    </button>
                  )}

                  {(lookup.type === "task" ||
                    (lookup.type === "gate" && lookup.entity.ball_in_court !== "none")) &&
                    (lookup.entity.ball_in_court === "me" ? (
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        disabled={isBusy}
                        onClick={() => {
                          void handOffEntity(entityId);
                        }}
                      >
                        Hand Off
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        disabled={isBusy}
                        onClick={() => {
                          void takeTurnEntity(entityId);
                        }}
                      >
                        My Turn
                      </button>
                    ))}
                </>
              )}

              {lookup.type === "gate" && (
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => openBulkWireModal({ gateId: entityId })}
                >
                  <Link2 size={16} aria-hidden="true" />
                  <span>Link to Bundle</span>
                </button>
              )}

              {renderOverflowMenu()}
            </div>

            {isGateEarlyUnlock && lookup.type === "gate" && lookup.entity.unlock_date !== null && (
              <p className={styles.helperNote}>
                Scheduled for {formatMonthDay(lookup.entity.unlock_date)} — you can unlock early
              </p>
            )}

            {completeDisabledReason !== null && (
              <p className={styles.disabledReason}>{completeDisabledReason}</p>
            )}
          </>
        )}

        <div className={styles.actionBar}>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={() => {
              if (onViewInGraph !== undefined) {
                onViewInGraph(entityId);
              } else {
                navigateToGraph({
                  focusId: entityId,
                  push: true,
                  closeInspect: !isDesktop,
                });
              }
            }}
          >
            <GitFork size={16} aria-hidden="true" />
            <span>
              {route.pillar === "graph" &&
              route.graphFocusId !== null &&
              route.graphFocusId !== entityId
                ? "Focus only this item"
                : "View in Graph"}
            </span>
          </button>
          {(lookup.type === "task" || lookup.type === "deliverable") &&
            (() => {
              const mappedRegions = getEntityRegions(graph, entityId);
              const firstRegion = mappedRegions[0];
              return (
                <>
                  {firstRegion !== undefined && (
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      onClick={() =>
                        navigateToBlueprintMap({
                          floorId: firstRegion.floor_id,
                          focusId: entityId,
                          closeInspect: true,
                        })
                      }
                    >
                      <MapPin size={16} aria-hidden="true" />
                      <span>Show on map</span>
                    </button>
                  )}
                  {graph.floor_plans.length > 0 && (
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      onClick={() => startLinkOnMap(entityId)}
                    >
                      <Link2 size={16} aria-hidden="true" />
                      <span>Link on map</span>
                    </button>
                  )}
                </>
              );
            })()}
        </div>
      </div>

      {lookup.type === "task" &&
        lookup.entity.execution_type === "discovery" &&
        lookup.entity.status !== "canceled" && (
          <DiscoveryFulfillsRepairBanner discoveryId={entityId} presentation="detail" />
        )}

      {/* Contextual State & Blocking Banners */}
      {activeCancellationReviews.length > 0 && (
        <section
          ref={cancellationSectionRef}
          aria-label="Prerequisite Canceled Alert"
          className={`${styles.banner} ${styles.bannerAlert}`}
        >
          <div className={styles.bannerHeader}>
            <h3 className={styles.bannerTitle}>Prerequisite Canceled</h3>
            {activeCancellationReviews.length >= 2 && (
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={isBusy}
                onClick={() => {
                  void dismissAllCancellationReviews(entityId);
                }}
              >
                Dismiss all ({activeCancellationReviews.length})
              </button>
            )}
          </div>
          {activeCancellationReviews.map((review) => {
            const prereqTitle =
              getEntityTitle(graph, review.canceled_prerequisite_id) ??
              review.canceled_prerequisite_id;
            return (
              <div key={review.id} className={styles.reviewRow}>
                <button
                  type="button"
                  className={styles.contactNameButton}
                  onClick={() => pushInspectEntity(review.canceled_prerequisite_id)}
                >
                  {prereqTitle}
                </button>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  disabled={isBusy}
                  onClick={() => {
                    void dismissCancellationReviewItem(entityId, review.canceled_prerequisite_id);
                  }}
                >
                  Dismiss
                </button>
              </div>
            );
          })}
        </section>
      )}

      {lookup.type === "task" && scheduleConflict !== null && (
        <section
          aria-label="Schedule date clash"
          className={`${styles.banner} ${styles.bannerNudge}`}
        >
          <h3 className={styles.bannerTitle}>Schedule Date Clash</h3>
          <p className={styles.bannerText}>
            Scheduled for{" "}
            {lookup.entity.scheduled_date !== null
              ? formatShortDate(lookup.entity.scheduled_date, today)
              : ""}{" "}
            — blocked by <strong>{scheduleConflict.blocker_title}</strong> (
            {scheduleConflict.blocker_type === "gate" ? "unlocks" : "scheduled"}{" "}
            {formatShortDate(scheduleConflict.blocker_date, today)})
            {scheduleConflict.additional_blocker_count > 0
              ? ` · +${scheduleConflict.additional_blocker_count} other ${
                  scheduleConflict.additional_blocker_count === 1 ? "blocker" : "blockers"
                }`
              : ""}
          </p>
          <div className={styles.actionBar}>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={isBusy}
              onClick={() => {
                void applyScheduledDate(scheduleConflict.recommended_clear_date);
              }}
            >
              Move to {formatShortDate(scheduleConflict.recommended_clear_date, today)}
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => pushInspectEntity(scheduleConflict.blocker_id)}
            >
              Inspect Blocker
            </button>
          </div>
        </section>
      )}

      {derivedNode !== null &&
        (derivedNode.is_blocked ||
          (derivedGate !== null && derivedGate.locked_sub_gate_count > 0)) && (
          <section
            aria-label="Blocking details"
            className={`${styles.banner} ${styles.bannerWarning}`}
          >
            <h3 className={styles.bannerTitle}>Currently Blocked</h3>
            <p className={styles.bannerText}>
              {describeBlockingReasons(
                derivedNode.blocking_reasons,
                derivedGate?.locked_sub_gate_count ?? 0,
              )}
            </p>
            {derivedNode.root_blockers.length > 0 && (
              <div className={styles.chipList}>
                {derivedNode.root_blockers.map((blocker) =>
                  renderEntityChip(blocker.node_id, undefined, "blocker"),
                )}
              </div>
            )}
          </section>
        )}

      {isReadyInQueue && (
        <section
          aria-label="Ready to complete"
          className={`${styles.banner} ${styles.bannerReady}`}
        >
          <h3 className={styles.bannerTitle}>
            {lookup.type === "gate" ? "Ready to Unlock" : "Ready to Complete"}
          </h3>
          <p className={styles.bannerText}>
            All child work is resolved and prerequisites are clear.
          </p>
        </section>
      )}

      {needsNextActionEntry !== null && (
        <section
          aria-label="Needs next action"
          className={`${styles.banner} ${styles.bannerWarning}`}
        >
          <h3 className={styles.bannerTitle}>Needs Next Action</h3>
          {needsNextActionEntry.reason === "no_delivery_step_yet" ? (
            <>
              <p className={styles.bannerText}>
                0 delivery steps · {derivedDeliverable?.done_prep_task_count ?? 0} prep done
              </p>
              <div className={styles.actionBar}>
                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={() =>
                    openCapture({
                      initialEntityType: "task",
                      fulfillsDeliverableId: entityId,
                      sourceView: "deliverable_detail",
                    })
                  }
                >
                  + Add Next Step
                </button>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => {
                    void completeOrUnlock(entityId);
                  }}
                >
                  Mark Done
                </button>
              </div>
            </>
          ) : (
            <>
              <p className={styles.bannerText}>
                Stalled because remaining steps are paused (deferred).
              </p>
              <div className={styles.actionBar}>
                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={() => {
                    const rawIds =
                      derivedDeliverable !== null
                        ? derivedDeliverable.deferred_fulfills_ids
                        : (derivedTask?.deferred_child_ids ?? []);
                    const roots = resolveRootDeferredIds(derived, rawIds);
                    if (roots.length > 0) {
                      void resumeDeferredTargets(roots);
                    }
                  }}
                >
                  Resume Deferred Step
                </button>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() =>
                    openCapture(
                      lookup.type === "deliverable"
                        ? {
                            initialEntityType: "task",
                            fulfillsDeliverableId: entityId,
                            sourceView: "deliverable_detail",
                          }
                        : {
                            initialEntityType: "task",
                            parentTaskId: entityId,
                            sourceTaskId: entityId,
                            sourceView: "task_detail",
                          },
                    )
                  }
                >
                  + Add Next Step
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {isDirectlyDeferred && (
        <section aria-label="Paused status" className={`${styles.banner} ${styles.bannerWarning}`}>
          <h3 className={styles.bannerTitle}>
            Paused (Deferred)
            {deferredQueueEntry !== null &&
            deferredQueueEntry.active_blocked_dependent_ids.length > 0
              ? ` — blocking ${deferredQueueEntry.active_blocked_dependent_ids.length} active ${deferredQueueEntry.active_blocked_dependent_ids.length === 1 ? "item" : "items"}`
              : ""}
          </h3>
          {lookup.type === "task" &&
            (lookup.entity.scheduled_date !== null || lookup.entity.follow_up_date !== null) && (
              <p className={styles.bannerText}>
                Deferred — hidden from Calendar and reminders until resumed.
              </p>
            )}
          <div className={styles.actionBar}>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => {
                void resumeDeferredTargets([entityId]);
              }}
            >
              Resume
            </button>
          </div>
        </section>
      )}

      {!isDirectlyDeferred &&
        derivedNode !== null &&
        derivedNode.is_effectively_deferred &&
        derivedNode.deferred_via_ids.length > 0 && (
          <section
            aria-label="Effectively paused status"
            className={`${styles.banner} ${styles.bannerWarning}`}
          >
            <h3 className={styles.bannerTitle}>
              Paused via{" "}
              {derivedNode.deferred_via_ids.map((id) => getEntityTitle(graph, id) ?? id).join(", ")}
            </h3>
            {lookup.type === "task" &&
              (lookup.entity.scheduled_date !== null || lookup.entity.follow_up_date !== null) && (
                <p className={styles.bannerText}>
                  Deferred — hidden from Calendar and reminders until resumed.
                </p>
              )}
            <div className={styles.chipList}>
              {derivedNode.deferred_via_ids.map((id) =>
                renderEntityChip(id, "Paused cause", "paused-via"),
              )}
            </div>
            <div className={styles.actionBar}>
              <button
                type="button"
                className={styles.primaryButton}
                onClick={() => {
                  void resumeDeferredTargets(derivedNode.deferred_via_ids);
                }}
              >
                Resume Causing Item
              </button>
            </div>
          </section>
        )}
    </>
  );
}

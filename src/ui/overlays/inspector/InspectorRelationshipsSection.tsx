import type React from "react";
import { useEffect, useId, useState } from "react";
import {
  type Contact,
  compareIds,
  compareStringsDeterministic,
  type DerivedBlockableBase,
  type DerivedGateState,
  type DerivedTaskState,
  type EntityId,
  type EntityLookup,
  getEntityTitle,
  getOwnRecordValue,
  isResolvedNode,
} from "../../../domain";
import { useCasaOpsApp } from "../../state/context";
import styles from "../EntityInspectionDrawer.module.css";
import {
  RelationshipPicker,
  type RelationshipPickerCommit,
  type RelationshipPickerMode,
} from "../RelationshipPicker";
import {
  ContactChannelButtons,
  type EntityChipRenderer,
  getTaskCompleteDisabledReason,
} from "./inspectorHelpers";

export interface InspectorRelationshipsSectionProps {
  readonly entityId: EntityId;
  readonly lookup: EntityLookup;
  readonly derivedNode: DerivedBlockableBase | null;
  readonly derivedTask: DerivedTaskState | null;
  readonly derivedGate: DerivedGateState | null;
  readonly isResolved: boolean;
  readonly sortedContacts: readonly Contact[];
  readonly isBusy: boolean;
  readonly activePicker: RelationshipPickerMode | null;
  readonly isTargetsPickerOpen: boolean;
  readonly setIsTargetsPickerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly blocksSectionRef: React.RefObject<HTMLElement | null>;
  readonly advancesSectionRef: React.RefObject<HTMLElement | null>;
  readonly contactsSectionRef: React.RefObject<HTMLElement | null>;
  readonly onTogglePicker: (mode: RelationshipPickerMode) => void;
  readonly onClosePicker: () => void;
  readonly onCommitRelationshipPicker: (
    mode: Exclude<RelationshipPickerMode, "parent_of">,
    commit: RelationshipPickerCommit,
  ) => Promise<boolean>;
  readonly renderEntityChip: EntityChipRenderer;
}

export function InspectorRelationshipsSection({
  entityId,
  lookup,
  derivedNode,
  derivedTask,
  derivedGate,
  isResolved,
  sortedContacts,
  isBusy,
  activePicker,
  isTargetsPickerOpen,
  setIsTargetsPickerOpen,
  blocksSectionRef,
  advancesSectionRef,
  contactsSectionRef,
  onTogglePicker,
  onClosePicker,
  onCommitRelationshipPicker,
  renderEntityChip,
}: InspectorRelationshipsSectionProps): React.JSX.Element {
  const {
    graph,
    derived,
    pushInspectEntity,
    openCapture,
    openDiscoveryExpansion,
    openCreateModal,
    onExpandDiscovery,
    completeOrUnlock,
    requestCancelEntity,
    setEntityParent,
    addDependencyEdge,
    removeDependencyEdge,
    addFulfillsEdge,
    removeFulfillsEdge,
    addAdvancesEdge,
    removeAdvancesEdge,
    addInSpaceEdge,
    removeInSpaceEdge,
    addInBundleEdge,
    removeInBundleEdge,
    addTargetsEdge,
    removeTargetsEdge,
    linkContactToEntity,
    unlinkContactFromEntity,
  } = useCasaOpsApp();

  const contactSelectId = useId();
  const [selectedContactId, setSelectedContactId] = useState("");

  useEffect(() => {
    setSelectedContactId("");
  }, [entityId]);

  const upstreamDeps = graph.edges.depends_on
    .filter((edge) => edge.from_id === entityId)
    .map((edge) => edge.to_id);
  const downstreamDeps = graph.edges.depends_on
    .filter((edge) => edge.to_id === entityId)
    .map((edge) => edge.from_id);

  const directSpaceIds = graph.edges.in_space
    .filter((edge) => edge.entity_id === entityId)
    .map((edge) => edge.space_id);

  const inheritedSpaceIds: EntityId[] = [];
  if (lookup.type === "task") {
    const directSet = new Set(directSpaceIds);
    const seenInherited = new Set<EntityId>();
    const fulfilledDelivIds = graph.edges.fulfills
      .filter((edge) => edge.task_id === entityId)
      .map((edge) => edge.deliverable_id);
    for (const delivId of fulfilledDelivIds) {
      for (const edge of graph.edges.in_space) {
        if (
          edge.entity_id === delivId &&
          !directSet.has(edge.space_id) &&
          !seenInherited.has(edge.space_id)
        ) {
          seenInherited.add(edge.space_id);
          inheritedSpaceIds.push(edge.space_id);
        }
      }
    }
    let parentCursor = lookup.entity.parent_id;
    while (parentCursor !== null) {
      for (const edge of graph.edges.in_space) {
        if (
          edge.entity_id === parentCursor &&
          !directSet.has(edge.space_id) &&
          !seenInherited.has(edge.space_id)
        ) {
          seenInherited.add(edge.space_id);
          inheritedSpaceIds.push(edge.space_id);
        }
      }
      parentCursor = graph.tasks[parentCursor]?.parent_id ?? null;
    }
  }

  const bundleIds = graph.edges.in_bundle
    .filter((edge) => edge.entity_id === entityId)
    .map((edge) => edge.bundle_id);

  const directContactIds =
    lookup.type === "task" || lookup.type === "gate"
      ? graph.edges.has_contact
          .filter((edge) => edge.entity_id === entityId)
          .map((edge) => edge.contact_id)
      : [];
  const directContactIdSet = new Set(directContactIds);
  const unlinkedContacts = sortedContacts.filter((contact) => !directContactIdSet.has(contact.id));

  const inheritedTaskContacts: {
    readonly contact: Contact;
    readonly bundleTitle: string;
  }[] = [];
  if (lookup.type === "task" && directContactIds.length === 0) {
    const fallback = derived.task_contact_fallbacks[entityId];
    if (fallback !== undefined && fallback.kind !== "direct" && fallback.kind !== "none") {
      const candidateIds =
        fallback.kind === "inherited_single_candidate"
          ? [fallback.contact_id]
          : fallback.contact_ids;
      const fallbackBundleIds =
        fallback.kind === "inherited_single_candidate" ? [fallback.bundle_id] : fallback.bundle_ids;
      for (const cid of candidateIds) {
        const contact = graph.contacts[cid];
        if (contact === undefined) continue;
        const matchingBundleId =
          fallbackBundleIds.find((bid) =>
            graph.edges.has_contact.some((e) => e.entity_id === bid && e.contact_id === cid),
          ) ?? fallbackBundleIds[0];
        const bTitle =
          matchingBundleId !== undefined
            ? (getEntityTitle(graph, matchingBundleId) ?? matchingBundleId)
            : "Bundle";
        inheritedTaskContacts.push({ contact, bundleTitle: bTitle });
      }
    }
  }

  return (
    <>
      {derivedNode !== null && (
        <>
          <section className={styles.section}>
            <div className={styles.sectionHeader}>
              <h3 className={styles.sectionTitle}>Blocked By</h3>
              <button
                type="button"
                className={styles.compactButton}
                onClick={() => onTogglePicker("blocked_by")}
              >
                + Link
              </button>
            </div>
            {upstreamDeps.length > 0 ? (
              <div className={styles.chipList}>
                {upstreamDeps.map((id) =>
                  renderEntityChip(id, undefined, "blocked-by", () => {
                    void removeDependencyEdge(entityId, id);
                  }),
                )}
              </div>
            ) : (
              <p className={styles.mutedText}>No prerequisites linked.</p>
            )}
            {activePicker === "blocked_by" && (
              <RelationshipPicker
                entityId={entityId}
                mode="blocked_by"
                onSelectCandidate={async (candId) => {
                  if (candId === null) return false;
                  const ok = await addDependencyEdge(entityId, candId);
                  if (ok) onClosePicker();
                  return ok;
                }}
                onConfirmCandidates={(commit) => onCommitRelationshipPicker("blocked_by", commit)}
                onClose={onClosePicker}
              />
            )}
          </section>

          <section ref={blocksSectionRef} className={styles.section}>
            <div className={styles.sectionHeader}>
              <h3 className={styles.sectionTitle}>Blocks / Unlocks</h3>
              <button
                type="button"
                className={styles.compactButton}
                onClick={() => onTogglePicker("blocks_unlocks")}
              >
                + Link
              </button>
            </div>
            {downstreamDeps.length > 0 ? (
              <div className={styles.chipList}>
                {downstreamDeps.map((id) => {
                  const extraBadge =
                    !isResolved && !isResolvedNode(graph, id)
                      ? derivedNode.blast_radius.immediately_unblocks_ids.includes(id)
                        ? "Unblocks right away"
                        : derivedNode.blast_radius.partially_unblocks_ids.includes(id)
                          ? "Still blocked"
                          : undefined
                      : undefined;
                  return renderEntityChip(id, extraBadge, "blocks-unlocks", () => {
                    void removeDependencyEdge(id, entityId);
                  });
                })}
              </div>
            ) : (
              <p className={styles.mutedText}>Nothing depends on this yet.</p>
            )}
            {activePicker === "blocks_unlocks" && (
              <RelationshipPicker
                entityId={entityId}
                mode="blocks_unlocks"
                onSelectCandidate={async (candId) => {
                  if (candId === null) return false;
                  const ok = await addDependencyEdge(candId, entityId);
                  if (ok) onClosePicker();
                  return ok;
                }}
                onConfirmCandidates={(commit) =>
                  onCommitRelationshipPicker("blocks_unlocks", commit)
                }
                onClose={onClosePicker}
              />
            )}
          </section>

          {lookup.type === "deliverable" &&
            (() => {
              const fulfillsTaskIds = graph.edges.fulfills
                .filter((edge) => edge.deliverable_id === entityId)
                .map((edge) => edge.task_id);
              return (
                <section className={styles.section}>
                  <div className={styles.sectionHeader}>
                    <h3 className={styles.sectionTitle}>Work to Deliver This</h3>
                    <div className={styles.sectionActions}>
                      <button
                        type="button"
                        className={styles.compactButton}
                        onClick={() =>
                          openCapture({
                            initialEntityType: "task",
                            fulfillsDeliverableId: entityId,
                            sourceView: "deliverable_detail",
                          })
                        }
                      >
                        Create new task
                      </button>
                      <button
                        type="button"
                        className={styles.compactButton}
                        onClick={() => onTogglePicker("work_to_deliver")}
                      >
                        Link existing task
                      </button>
                    </div>
                  </div>
                  {fulfillsTaskIds.length > 0 ? (
                    <div className={styles.chipList}>
                      {fulfillsTaskIds.map((id) =>
                        renderEntityChip(id, undefined, "fulfills", () => {
                          void removeFulfillsEdge(id, entityId);
                        }),
                      )}
                    </div>
                  ) : (
                    <p className={styles.mutedText}>No tasks linked to deliver this yet.</p>
                  )}
                  {activePicker === "work_to_deliver" && (
                    <RelationshipPicker
                      entityId={entityId}
                      mode="work_to_deliver"
                      onSelectCandidate={async (candId) => {
                        if (candId === null) return false;
                        const ok = await addFulfillsEdge(candId, entityId);
                        if (ok) onClosePicker();
                        return ok;
                      }}
                      onConfirmCandidates={(commit) =>
                        onCommitRelationshipPicker("work_to_deliver", commit)
                      }
                      onLinkAsBlockedByInstead={async (delivId, taskId) => {
                        const ok = await addDependencyEdge(delivId, taskId);
                        if (ok) onClosePicker();
                        return ok;
                      }}
                      onClose={onClosePicker}
                    />
                  )}
                </section>
              );
            })()}

          {lookup.type === "task" &&
            (() => {
              const deliveredIds = graph.edges.fulfills
                .filter((edge) => edge.task_id === entityId)
                .map((edge) => edge.deliverable_id);
              const pushedGateIds = graph.edges.advances
                .filter((edge) => edge.task_id === entityId)
                .map((edge) => edge.gate_id);
              const subtaskIds = Object.values(graph.tasks)
                .filter((task) => task.parent_id === entityId)
                .map((task) => task.id);
              const isDiscoveryTask = lookup.entity.execution_type === "discovery";
              const isEligibleDiscovery = isDiscoveryTask && lookup.entity.status !== "canceled";

              return (
                <>
                  <section className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <h3 className={styles.sectionTitle}>Delivers</h3>
                      <button
                        type="button"
                        className={styles.compactButton}
                        onClick={() => onTogglePicker("delivers")}
                      >
                        + Link
                      </button>
                    </div>
                    {deliveredIds.length > 0 ? (
                      <div className={styles.chipList}>
                        {deliveredIds.map((id) =>
                          renderEntityChip(id, undefined, "delivers", () => {
                            void removeFulfillsEdge(entityId, id);
                          }),
                        )}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>Not linked to a deliverable.</p>
                    )}
                    {activePicker === "delivers" && (
                      <RelationshipPicker
                        entityId={entityId}
                        mode="delivers"
                        onSelectCandidate={async (candId) => {
                          if (candId === null) return false;
                          const ok = await addFulfillsEdge(entityId, candId);
                          if (ok) onClosePicker();
                          return ok;
                        }}
                        onConfirmCandidates={(commit) =>
                          onCommitRelationshipPicker("delivers", commit)
                        }
                        onLinkAsBlockedByInstead={async (delivId, taskId) => {
                          const ok = await addDependencyEdge(delivId, taskId);
                          if (ok) onClosePicker();
                          return ok;
                        }}
                        onClose={onClosePicker}
                      />
                    )}
                  </section>

                  <section className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <h3 className={styles.sectionTitle}>Pushes</h3>
                      <button
                        type="button"
                        className={styles.compactButton}
                        onClick={() => onTogglePicker("pushes")}
                      >
                        + Link
                      </button>
                    </div>
                    {pushedGateIds.length > 0 ? (
                      <div className={styles.chipList}>
                        {pushedGateIds.map((id) =>
                          renderEntityChip(
                            id,
                            derivedTask?.overdue_pushed_gate_ids.includes(id)
                              ? "Overdue"
                              : undefined,
                            "pushes",
                            () => {
                              void removeAdvancesEdge(entityId, id);
                            },
                          ),
                        )}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>Does not push any gate.</p>
                    )}
                    {activePicker === "pushes" && (
                      <RelationshipPicker
                        entityId={entityId}
                        mode="pushes"
                        onSelectCandidate={async (candId) => {
                          if (candId === null) return false;
                          const ok = await addAdvancesEdge(entityId, candId);
                          if (ok) onClosePicker();
                          return ok;
                        }}
                        onConfirmCandidates={(commit) =>
                          onCommitRelationshipPicker("pushes", commit)
                        }
                        onClose={onClosePicker}
                      />
                    )}
                  </section>

                  <section className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <h3 className={styles.sectionTitle}>Part of</h3>
                      <button
                        type="button"
                        className={styles.compactButton}
                        onClick={() => onTogglePicker("parent_of")}
                      >
                        {lookup.entity.parent_id !== null ? "Change" : "Set Parent"}
                      </button>
                    </div>
                    {lookup.entity.parent_id !== null ? (
                      <div className={styles.chipList}>
                        {renderEntityChip(lookup.entity.parent_id, undefined, "parent-task")}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>Top-level task</p>
                    )}
                    {activePicker === "parent_of" && (
                      <RelationshipPicker
                        entityId={entityId}
                        mode="parent_of"
                        onSelectCandidate={async (candId) => {
                          const ok = await setEntityParent(entityId, candId);
                          if (ok) onClosePicker();
                          return ok;
                        }}
                        onClose={onClosePicker}
                      />
                    )}
                  </section>

                  <section className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <h3 className={styles.sectionTitle}>Subtasks</h3>
                      {isEligibleDiscovery ? (
                        <button
                          type="button"
                          className={styles.primaryButton}
                          onClick={() => {
                            if (onExpandDiscovery !== undefined) {
                              onExpandDiscovery(entityId);
                            } else {
                              openDiscoveryExpansion(entityId);
                            }
                          }}
                        >
                          Expand into Follow-up Work
                        </button>
                      ) : !isDiscoveryTask ? (
                        <button
                          type="button"
                          className={styles.compactButton}
                          onClick={() =>
                            openCapture({
                              initialEntityType: "task",
                              parentTaskId: entityId,
                              sourceTaskId: entityId,
                              sourceView: "task_detail",
                            })
                          }
                        >
                          + Add Subtask
                        </button>
                      ) : null}
                    </div>
                    {isEligibleDiscovery && (
                      <p className={styles.helperNote}>
                        Create follow-up steps via <strong>Expand into Follow-up Work</strong> so
                        research can close cleanly. Keep small checks needed during research in
                        Notes or Description.
                      </p>
                    )}
                    {subtaskIds.length > 0 ? (
                      <div className={styles.chipList}>
                        {subtaskIds.map((id) => renderEntityChip(id, undefined, "subtask"))}
                      </div>
                    ) : (
                      !isDiscoveryTask && <p className={styles.mutedText}>No subtasks yet.</p>
                    )}
                  </section>
                </>
              );
            })()}

          {lookup.type === "gate" &&
            (() => {
              const advancingTaskIds = graph.edges.advances
                .filter((edge) => edge.gate_id === entityId)
                .map((edge) => edge.task_id);
              const subGateIds = Object.values(graph.gates)
                .filter((gate) => gate.parent_id === entityId)
                .map((gate) => gate.id);
              const unlockedCleanupTaskIds =
                lookup.entity.status === "unlocked"
                  ? advancingTaskIds.filter((taskId) => {
                      const task = graph.tasks[taskId];
                      if (
                        task === undefined ||
                        task.status === "done" ||
                        task.status === "canceled"
                      ) {
                        return false;
                      }
                      const pushesOtherLockedGate = graph.edges.advances.some(
                        (edge) =>
                          edge.task_id === taskId &&
                          edge.gate_id !== entityId &&
                          graph.gates[edge.gate_id]?.status === "locked",
                      );
                      return !pushesOtherLockedGate;
                    })
                  : [];

              return (
                <>
                  <section ref={advancesSectionRef} className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <h3 className={styles.sectionTitle}>Actions Pushing This Gate</h3>
                      <div className={styles.sectionActions}>
                        <button
                          type="button"
                          className={styles.compactButton}
                          onClick={() =>
                            openCapture({
                              initialEntityType: "task",
                              advancesGateId: entityId,
                              sourceView: "gate_detail",
                            })
                          }
                        >
                          Create new action
                        </button>
                        <button
                          type="button"
                          className={styles.compactButton}
                          onClick={() => onTogglePicker("actions_pushing_gate")}
                        >
                          Link existing task
                        </button>
                      </div>
                    </div>
                    <p className={styles.helperNote}>
                      Advancing actions stay unblocked while this gate is locked and won&apos;t
                      auto-unlock it.
                    </p>
                    {unlockedCleanupTaskIds.length > 0 && (
                      <section
                        aria-label="Open advancing actions cleanup"
                        className={`${styles.banner} ${styles.bannerWarning}`}
                      >
                        <h4 className={styles.bannerTitle}>
                          This gate is unlocked — {unlockedCleanupTaskIds.length}{" "}
                          {unlockedCleanupTaskIds.length === 1 ? "action" : "actions"} pushing this
                          gate {unlockedCleanupTaskIds.length === 1 ? "is" : "are"} still open
                        </h4>
                        <div className={styles.cleanupList}>
                          {unlockedCleanupTaskIds.map((taskId) => {
                            const cleanupTask = graph.tasks[taskId];
                            if (cleanupTask === undefined) return null;
                            const taskDisabledReason = getTaskCompleteDisabledReason(
                              graph,
                              derived,
                              taskId,
                            );
                            return (
                              <div
                                key={`cleanup-${taskId}`}
                                data-cleanup-row="true"
                                className={styles.cleanupRow}
                              >
                                <div className={styles.cleanupRowHeader}>
                                  <button
                                    type="button"
                                    className={styles.contactNameButton}
                                    onClick={() => pushInspectEntity(taskId)}
                                  >
                                    {cleanupTask.title}
                                  </button>
                                  <div className={styles.contactWorkActions}>
                                    <button
                                      type="button"
                                      className={styles.compactButton}
                                      disabled={isBusy || taskDisabledReason !== null}
                                      onClick={() => {
                                        void completeOrUnlock(taskId);
                                      }}
                                    >
                                      Mark Done
                                    </button>
                                    <button
                                      type="button"
                                      className={styles.compactButton}
                                      disabled={isBusy}
                                      onClick={() => {
                                        void requestCancelEntity(taskId);
                                      }}
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                                {taskDisabledReason !== null && (
                                  <p className={styles.disabledReason}>{taskDisabledReason}</p>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    )}
                    {advancingTaskIds.length > 0 ? (
                      <div className={styles.chipList}>
                        {advancingTaskIds.map((id) =>
                          renderEntityChip(
                            id,
                            derivedGate?.delegated_to_task_ids.includes(id)
                              ? "Delegated"
                              : undefined,
                            "advances",
                            () => {
                              void removeAdvancesEdge(id, entityId);
                            },
                          ),
                        )}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>No advancing actions linked yet.</p>
                    )}
                    {activePicker === "actions_pushing_gate" && (
                      <RelationshipPicker
                        entityId={entityId}
                        mode="actions_pushing_gate"
                        onSelectCandidate={async (candId) => {
                          if (candId === null) return false;
                          const ok = await addAdvancesEdge(candId, entityId);
                          if (ok) onClosePicker();
                          return ok;
                        }}
                        onConfirmCandidates={(commit) =>
                          onCommitRelationshipPicker("actions_pushing_gate", commit)
                        }
                        onClose={onClosePicker}
                      />
                    )}
                  </section>

                  <section className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <h3 className={styles.sectionTitle}>Part of</h3>
                      <button
                        type="button"
                        className={styles.compactButton}
                        onClick={() => onTogglePicker("parent_of")}
                      >
                        {lookup.entity.parent_id !== null ? "Change" : "Set Parent"}
                      </button>
                    </div>
                    {lookup.entity.parent_id !== null ? (
                      <div className={styles.chipList}>
                        {renderEntityChip(lookup.entity.parent_id, undefined, "parent-gate")}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>Top-level gate</p>
                    )}
                    {activePicker === "parent_of" && (
                      <RelationshipPicker
                        entityId={entityId}
                        mode="parent_of"
                        onSelectCandidate={async (candId) => {
                          const ok = await setEntityParent(entityId, candId);
                          if (ok) onClosePicker();
                          return ok;
                        }}
                        onClose={onClosePicker}
                      />
                    )}
                  </section>

                  <section className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <h3 className={styles.sectionTitle}>Sub-gates</h3>
                      <button
                        type="button"
                        className={styles.compactButton}
                        onClick={() =>
                          openCapture({
                            initialEntityType: "gate",
                            parentGateId: entityId,
                            sourceView: "gate_detail",
                          })
                        }
                      >
                        + Add Sub-gate
                      </button>
                    </div>
                    {subGateIds.length > 0 ? (
                      <div className={styles.chipList}>
                        {subGateIds.map((id) => renderEntityChip(id, undefined, "sub-gate"))}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>No sub-gates yet.</p>
                    )}
                  </section>
                </>
              );
            })()}

          {(lookup.type === "deliverable" || lookup.type === "task") &&
            (() => {
              const targetedFixtureIds =
                lookup.type === "deliverable"
                  ? graph.edges.targets
                      .filter((edge) => edge.deliverable_id === entityId)
                      .map((edge) => edge.fixture_id)
                  : [];
              const derivedFixtureSpaceIds =
                lookup.type === "deliverable"
                  ? Array.from(
                      new Set(
                        targetedFixtureIds
                          .map((fid) => getOwnRecordValue(graph.fixtures, fid)?.space_id)
                          .filter(
                            (sid): sid is EntityId =>
                              sid !== undefined &&
                              !directSpaceIds.includes(sid) &&
                              !inheritedSpaceIds.includes(sid),
                          ),
                      ),
                    )
                  : [];
              const availableFixturesToTarget =
                lookup.type === "deliverable"
                  ? Object.values(graph.fixtures)
                      .filter((f) => !targetedFixtureIds.includes(f.id))
                      .sort((a, b) => {
                        const cmp = compareStringsDeterministic(a.title, b.title);
                        return cmp !== 0 ? cmp : compareIds(a.id, b.id);
                      })
                  : [];

              return (
                <>
                  <section className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <h3 className={styles.sectionTitle}>Spaces</h3>
                      <button
                        type="button"
                        className={styles.compactButton}
                        onClick={() => onTogglePicker("in_space")}
                      >
                        + Add Space
                      </button>
                    </div>
                    {directSpaceIds.length > 0 ||
                    inheritedSpaceIds.length > 0 ||
                    derivedFixtureSpaceIds.length > 0 ? (
                      <div className={styles.chipList}>
                        {directSpaceIds.map((id) =>
                          renderEntityChip(id, undefined, "direct-space", () => {
                            void removeInSpaceEdge(entityId, id);
                          }),
                        )}
                        {inheritedSpaceIds.map((id) =>
                          renderEntityChip(id, "Inherited", "inherited-space"),
                        )}
                        {derivedFixtureSpaceIds.map((id) =>
                          renderEntityChip(id, "Via fixture", "derived-fixture-space"),
                        )}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>Not assigned to a space yet.</p>
                    )}
                    {activePicker === "in_space" && (
                      <RelationshipPicker
                        entityId={entityId}
                        mode="in_space"
                        onSelectCandidate={async (candId) => {
                          if (candId === null) return false;
                          const ok = await addInSpaceEdge(entityId, candId);
                          if (ok) onClosePicker();
                          return ok;
                        }}
                        onConfirmCandidates={(commit) =>
                          onCommitRelationshipPicker("in_space", commit)
                        }
                        onClose={onClosePicker}
                      />
                    )}
                  </section>

                  {lookup.type === "deliverable" && (
                    <section className={styles.section}>
                      <div className={styles.sectionHeader}>
                        <h3 className={styles.sectionTitle}>Fixtures this delivers</h3>
                        {availableFixturesToTarget.length > 0 && (
                          <button
                            type="button"
                            className={styles.compactButton}
                            onClick={() => setIsTargetsPickerOpen((prev) => !prev)}
                          >
                            + Add Fixture
                          </button>
                        )}
                      </div>
                      {targetedFixtureIds.length > 0 ? (
                        <div className={styles.chipList}>
                          {targetedFixtureIds.map((fid) =>
                            renderEntityChip(fid, undefined, "target-fixture", () => {
                              void removeTargetsEdge(entityId, fid);
                            }),
                          )}
                        </div>
                      ) : (
                        <p className={styles.mutedText}>No fixtures targeted yet.</p>
                      )}
                      {isTargetsPickerOpen && availableFixturesToTarget.length > 0 && (
                        <select
                          aria-label="Select fixture to target"
                          className={styles.select}
                          defaultValue=""
                          onChange={(event) => {
                            const nextFixtureId = event.target.value;
                            if (nextFixtureId !== "") {
                              void addTargetsEdge(entityId, nextFixtureId).then((okRes) => {
                                if (okRes) setIsTargetsPickerOpen(false);
                              });
                            }
                          }}
                        >
                          <option value="">Choose a fixture…</option>
                          {availableFixturesToTarget.map((f) => {
                            const spTitle = getOwnRecordValue(graph.spaces, f.space_id)?.title;
                            return (
                              <option key={f.id} value={f.id}>
                                {spTitle !== undefined ? `${f.title} (${spTitle})` : f.title}
                              </option>
                            );
                          })}
                        </select>
                      )}
                    </section>
                  )}

                  <section className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <h3 className={styles.sectionTitle}>Bundles</h3>
                      <button
                        type="button"
                        className={styles.compactButton}
                        onClick={() => onTogglePicker("in_bundle")}
                      >
                        + Add Bundle
                      </button>
                    </div>
                    <p className={styles.helperNote}>
                      Bundles group related items without blocking them.
                    </p>
                    {bundleIds.length > 0 ? (
                      <div className={styles.chipList}>
                        {bundleIds.map((id) =>
                          renderEntityChip(id, undefined, "bundle", () => {
                            void removeInBundleEdge(entityId, id);
                          }),
                        )}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>Not in any bundle yet.</p>
                    )}
                    {activePicker === "in_bundle" && (
                      <RelationshipPicker
                        entityId={entityId}
                        mode="in_bundle"
                        onSelectCandidate={async (candId) => {
                          if (candId === null) return false;
                          const ok = await addInBundleEdge(entityId, candId);
                          if (ok) onClosePicker();
                          return ok;
                        }}
                        onConfirmCandidates={(commit) =>
                          onCommitRelationshipPicker("in_bundle", commit)
                        }
                        onClose={onClosePicker}
                      />
                    )}
                  </section>
                </>
              );
            })()}
        </>
      )}

      {/* Interactive Contacts section on Task / Gate */}
      {(lookup.type === "task" || lookup.type === "gate") && (
        <section ref={contactsSectionRef} className={styles.section}>
          <div className={styles.sectionHeader}>
            <h3 className={styles.sectionTitle}>Contacts</h3>
            <button
              type="button"
              className={styles.compactButton}
              onClick={() =>
                openCreateModal({
                  kind: "contact",
                  autoLinkEntityId: entityId,
                  autoLinkRole: null,
                })
              }
            >
              + Create New Contact
            </button>
          </div>
          {directContactIds.map((cid) => {
            const contact = graph.contacts[cid];
            if (contact === undefined) return null;
            return (
              <div key={`direct-contact-${cid}`} className={styles.contactCard}>
                <div className={styles.contactCardHeader}>
                  <button
                    type="button"
                    className={styles.contactNameButton}
                    onClick={() => pushInspectEntity(cid)}
                  >
                    {contact.name}
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    disabled={isBusy}
                    onClick={() => {
                      void unlinkContactFromEntity(entityId, cid);
                    }}
                  >
                    Unlink
                  </button>
                </div>
                <ContactChannelButtons contact={contact} />
              </div>
            );
          })}

          {inheritedTaskContacts.map(({ contact, bundleTitle }) => (
            <div key={`inherited-contact-${contact.id}`} className={styles.contactCard}>
              <div className={styles.contactCardHeader}>
                <div>
                  <button
                    type="button"
                    className={styles.contactNameButton}
                    onClick={() => pushInspectEntity(contact.id)}
                  >
                    {contact.name}
                  </button>
                  <p className={styles.mutedText}>From {bundleTitle}</p>
                </div>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  disabled={isBusy}
                  onClick={() => {
                    void linkContactToEntity(entityId, contact.id);
                  }}
                >
                  Save to this task
                </button>
              </div>
              <ContactChannelButtons contact={contact} />
            </div>
          ))}

          <div className={styles.linkerRow}>
            {unlinkedContacts.length > 0 ? (
              <>
                <select
                  id={contactSelectId}
                  aria-label="Link existing contact"
                  className={styles.select}
                  value={selectedContactId}
                  onChange={(event) => setSelectedContactId(event.target.value)}
                >
                  <option value="">+ Link existing contact…</option>
                  {unlinkedContacts.map((contact) => (
                    <option key={contact.id} value={contact.id}>
                      {contact.name}
                      {contact.role_or_trade !== "" ? ` (${contact.role_or_trade})` : ""}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  disabled={isBusy || selectedContactId === ""}
                  onClick={() => {
                    if (selectedContactId === "") return;
                    void (async () => {
                      const ok = await linkContactToEntity(entityId, selectedContactId);
                      if (ok) {
                        setSelectedContactId("");
                      }
                    })();
                  }}
                >
                  Link Contact
                </button>
              </>
            ) : (
              <p className={styles.mutedText}>
                {sortedContacts.length === 0
                  ? "No contacts available yet."
                  : "All contacts are already linked."}
              </p>
            )}
          </div>
        </section>
      )}
    </>
  );
}

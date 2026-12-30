import { ChevronDown, ChevronRight } from "lucide-react";
import type React from "react";
import { useEffect, useId, useState } from "react";
import { type Contact, type EntityId, getEntityTitle, isResolvedNode } from "../../../domain";
import { BUNDLE_CONTACT_ROLE_LABELS } from "../../format/labels";
import { useCasaOpsApp } from "../../state/context";
import styles from "../EntityInspectionDrawer.module.css";
import {
  RelationshipPicker,
  type RelationshipPickerCommit,
  type RelationshipPickerMode,
} from "../RelationshipPicker";
import { InspectorRecurringMaintenanceList } from "./InspectorRecurringMaintenanceList";
import {
  BUNDLE_ROLES,
  ContactChannelButtons,
  diffIsoDays,
  type EntityChipRenderer,
} from "./inspectorHelpers";

export interface InspectorBundleSectionProps {
  readonly entityId: EntityId;
  readonly sortedContacts: readonly Contact[];
  readonly isBusy: boolean;
  readonly activePicker: RelationshipPickerMode | null;
  readonly onTogglePicker: (mode: RelationshipPickerMode) => void;
  readonly onClosePicker: () => void;
  readonly onCommitRelationshipPicker: (
    mode: Exclude<RelationshipPickerMode, "parent_of">,
    commit: RelationshipPickerCommit,
  ) => Promise<boolean>;
  readonly renderEntityChip: EntityChipRenderer;
}

export function InspectorBundleSection({
  entityId,
  sortedContacts,
  isBusy,
  activePicker,
  onTogglePicker,
  onClosePicker,
  onCommitRelationshipPicker,
  renderEntityChip,
}: InspectorBundleSectionProps): React.JSX.Element {
  const {
    graph,
    derived,
    today,
    pushInspectEntity,
    openCreateModal,
    addInBundleEdge,
    removeInBundleEdge,
    linkContactToEntity,
    unlinkContactFromEntity,
    updateBundleVendorRole,
  } = useCasaOpsApp();

  const bundleVendorSelectId = useId();
  const [selectedBundleVendorId, setSelectedBundleVendorId] = useState("");
  const [showCompletedBundleMembers, setShowCompletedBundleMembers] = useState(false);

  useEffect(() => {
    setSelectedBundleVendorId("");
    setShowCompletedBundleMembers(false);
  }, [entityId]);

  const rollup = derived.bundle_rollups[entityId];
  const memberIds = graph.edges.in_bundle
    .filter((edge) => edge.bundle_id === entityId)
    .map((edge) => edge.entity_id);
  const memberIdSet = new Set(memberIds);
  const nonRecurringMemberIds = memberIds.filter(
    (id) => !Object.hasOwn(graph.tasks, id) || graph.tasks[id]?.recurrence === null,
  );
  const activeMemberIds = nonRecurringMemberIds.filter((id) => !isResolvedNode(graph, id));
  const resolvedMemberIds = nonRecurringMemberIds.filter((id) => isResolvedNode(graph, id));

  const vendorEdges = graph.edges.has_contact.filter((edge) => edge.entity_id === entityId);
  const linkedVendorIdSet = new Set(vendorEdges.map((edge) => edge.contact_id));
  const unlinkedVendors = sortedContacts.filter((contact) => !linkedVendorIdSet.has(contact.id));

  const vendorGroups: readonly {
    readonly key: "selected" | "candidates" | "rejected";
    readonly heading: string;
    readonly edges: readonly (typeof vendorEdges)[number][];
  }[] = [
    {
      key: "selected",
      heading: "Selected",
      edges: vendorEdges.filter((edge) => edge.role === "selected"),
    },
    {
      key: "candidates",
      heading: "Candidates",
      edges: vendorEdges.filter((edge) => edge.role === "candidate" || edge.role === null),
    },
    {
      key: "rejected",
      heading: "Rejected",
      edges: vendorEdges.filter((edge) => edge.role === "rejected"),
    },
  ];

  const bundleRelevantTaskIds = new Set<EntityId>();
  for (const id of memberIds) {
    if (Object.hasOwn(graph.tasks, id)) {
      bundleRelevantTaskIds.add(id);
    }
  }
  for (const edge of graph.edges.fulfills) {
    if (memberIdSet.has(edge.deliverable_id)) {
      bundleRelevantTaskIds.add(edge.task_id);
    }
  }

  return (
    <>
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Bundle Progress</h3>
        <p className={styles.mutedText}>
          {rollup?.has_active_or_done
            ? `${rollup.done} / ${rollup.done + rollup.active} done${rollup.deferred > 0 ? ` · ${rollup.deferred} paused` : ""}`
            : "No active items in this bundle"}
        </p>
      </section>

      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h3 className={styles.sectionTitle}>Items in this Bundle</h3>
          <button
            type="button"
            className={styles.compactButton}
            onClick={() => onTogglePicker("bundle_members")}
          >
            + Add Items
          </button>
        </div>
        {activePicker === "bundle_members" && (
          <RelationshipPicker
            entityId={entityId}
            mode="bundle_members"
            onSelectCandidate={async (candId) => {
              if (candId === null) return false;
              const ok = await addInBundleEdge(candId, entityId);
              if (ok) onClosePicker();
              return ok;
            }}
            onConfirmCandidates={(commit) => onCommitRelationshipPicker("bundle_members", commit)}
            onClose={onClosePicker}
          />
        )}
        {activeMemberIds.length > 0 ? (
          <div className={styles.chipList}>
            {activeMemberIds.map((id) => {
              const spaceNames = graph.edges.in_space
                .filter((edge) => edge.entity_id === id)
                .map((edge) => getEntityTitle(graph, edge.space_id))
                .filter((title): title is string => title !== null);
              return renderEntityChip(id, spaceNames[0], "bundle-member", () => {
                void removeInBundleEdge(id, entityId);
              });
            })}
          </div>
        ) : (
          <p className={styles.mutedText}>
            {resolvedMemberIds.length > 0
              ? "All items in this bundle are resolved."
              : "No items linked to this bundle yet."}
          </p>
        )}

        {resolvedMemberIds.length > 0 && (
          <>
            <button
              type="button"
              className={styles.disclosureButton}
              aria-expanded={showCompletedBundleMembers}
              onClick={() => setShowCompletedBundleMembers((prev) => !prev)}
            >
              <span className={styles.disclosureLabel}>
                {showCompletedBundleMembers ? (
                  <ChevronDown size={15} aria-hidden="true" />
                ) : (
                  <ChevronRight size={15} aria-hidden="true" />
                )}
                <span>Completed &amp; Canceled ({resolvedMemberIds.length})</span>
              </span>
            </button>
            {showCompletedBundleMembers && (
              <div className={styles.chipList}>
                {resolvedMemberIds.map((id) =>
                  renderEntityChip(id, undefined, "bundle-member-resolved", () => {
                    void removeInBundleEdge(id, entityId);
                  }),
                )}
              </div>
            )}
          </>
        )}
      </section>

      <InspectorRecurringMaintenanceList scopeKind="bundle" scopeId={entityId} showInlineMarkDone />

      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h3 className={styles.sectionTitle}>Vendors &amp; Contacts</h3>
          <button
            type="button"
            className={styles.compactButton}
            onClick={() =>
              openCreateModal({
                kind: "contact",
                autoLinkEntityId: entityId,
                autoLinkRole: "candidate",
              })
            }
          >
            + Create New Contact
          </button>
        </div>

        {vendorEdges.length === 0 ? (
          <p className={styles.mutedText}>No vendors linked to this bundle yet.</p>
        ) : (
          vendorGroups.map((group) => {
            if (group.edges.length === 0) return null;
            return (
              <div key={`vendor-group-${group.key}`} className={styles.chipList}>
                <h4 className={styles.subGroupTitle}>{group.heading}</h4>
                {group.edges.map((edge) => {
                  const contact = graph.contacts[edge.contact_id];
                  if (contact === undefined) return null;

                  // Live quote/waiting cues & rejected open outreach check
                  const vendorBundleTasks = Array.from(bundleRelevantTaskIds)
                    .map((tid) => graph.tasks[tid])
                    .filter(
                      (task): task is NonNullable<typeof task> =>
                        task !== undefined &&
                        task.status !== "done" &&
                        task.status !== "canceled" &&
                        graph.edges.has_contact.some(
                          (hc) => hc.entity_id === task.id && hc.contact_id === contact.id,
                        ),
                    );

                  const activeVendorTasks = vendorBundleTasks.filter(
                    (task) =>
                      task.status !== "deferred" &&
                      !(derived.tasks[task.id]?.is_effectively_deferred ?? false),
                  );

                  const overdueTask = activeVendorTasks.find(
                    (task) => task.follow_up_date !== null && task.follow_up_date <= today,
                  );
                  const waitingTask = activeVendorTasks.find(
                    (task) => task.ball_in_court === "external",
                  );

                  let quoteCue: string | null = null;
                  if (overdueTask !== undefined && overdueTask.follow_up_date !== null) {
                    const days = diffIsoDays(today, overdueTask.follow_up_date);
                    const prefix = overdueTask.ball_in_court === "external" ? "Waiting" : "My Turn";
                    quoteCue = days > 0 ? `${prefix} · Overdue ${days}d` : `${prefix} · Overdue`;
                  } else if (waitingTask !== undefined) {
                    quoteCue = "Waiting on quote";
                  } else if (activeVendorTasks.length > 0) {
                    quoteCue = `${activeVendorTasks.length} open ${activeVendorTasks.length === 1 ? "task" : "tasks"}`;
                  } else if (vendorBundleTasks.length > 0) {
                    quoteCue = `${vendorBundleTasks.length} paused ${vendorBundleTasks.length === 1 ? "task" : "tasks"}`;
                  }

                  const rejectedOutreachTasks =
                    edge.role === "rejected"
                      ? vendorBundleTasks.filter((task) => task.execution_type === "outreach")
                      : [];

                  return (
                    <div key={`bundle-vendor-${contact.id}`} className={styles.contactCard}>
                      <div className={styles.contactCardHeader}>
                        <button
                          type="button"
                          className={styles.contactNameButton}
                          onClick={() => pushInspectEntity(contact.id)}
                        >
                          {contact.name}
                        </button>
                        <span className={styles.chipMeta}>
                          {edge.role === null && (
                            <span className={styles.statusPill}>Role not set</span>
                          )}
                          {quoteCue !== null && (
                            <span className={styles.statusPill}>{quoteCue}</span>
                          )}
                        </span>
                      </div>

                      {rejectedOutreachTasks.length > 0 && (
                        <div className={styles.warningCue}>
                          <span>
                            {rejectedOutreachTasks.length} open outreach{" "}
                            {rejectedOutreachTasks.length === 1 ? "task" : "tasks"} still linked
                          </span>
                          {rejectedOutreachTasks[0] !== undefined && (
                            <button
                              type="button"
                              className={styles.compactButton}
                              onClick={() => {
                                const firstTask = rejectedOutreachTasks[0];
                                if (firstTask !== undefined) {
                                  pushInspectEntity(firstTask.id);
                                }
                              }}
                            >
                              Open {rejectedOutreachTasks[0].title}
                            </button>
                          )}
                        </div>
                      )}

                      <ContactChannelButtons contact={contact} />

                      <div className={styles.vendorControls}>
                        <select
                          aria-label={`Role for ${contact.name}`}
                          className={styles.select}
                          value={edge.role ?? ""}
                          disabled={isBusy}
                          onChange={(event) => {
                            const raw = event.target.value;
                            if (raw === "selected" || raw === "candidate" || raw === "rejected") {
                              void updateBundleVendorRole(entityId, contact.id, raw);
                            }
                          }}
                        >
                          {edge.role === null && (
                            <option value="" disabled>
                              Role not set
                            </option>
                          )}
                          {BUNDLE_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {BUNDLE_CONTACT_ROLE_LABELS[r]}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          disabled={isBusy}
                          onClick={() => {
                            void unlinkContactFromEntity(entityId, contact.id);
                          }}
                        >
                          Unlink
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })
        )}

        <div className={styles.linkerRow}>
          {unlinkedVendors.length > 0 ? (
            <>
              <select
                id={bundleVendorSelectId}
                aria-label="Add vendor or contact"
                className={styles.select}
                value={selectedBundleVendorId}
                onChange={(event) => setSelectedBundleVendorId(event.target.value)}
              >
                <option value="">+ Add Vendor / Contact…</option>
                {unlinkedVendors.map((contact) => (
                  <option key={contact.id} value={contact.id}>
                    {contact.name}
                    {contact.role_or_trade !== "" ? ` (${contact.role_or_trade})` : ""}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={isBusy || selectedBundleVendorId === ""}
                onClick={() => {
                  if (selectedBundleVendorId === "") return;
                  void linkContactToEntity(entityId, selectedBundleVendorId, "candidate").then(
                    (ok) => {
                      if (ok) setSelectedBundleVendorId("");
                    },
                  );
                }}
              >
                Add Vendor
              </button>
            </>
          ) : (
            <p className={styles.mutedText}>
              {sortedContacts.length === 0
                ? "No contacts available yet."
                : "All contacts are already linked to this bundle."}
            </p>
          )}
        </div>
      </section>
    </>
  );
}

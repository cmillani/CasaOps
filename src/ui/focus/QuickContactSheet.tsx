import type React from "react";
import { useEffect, useState } from "react";
import {
  type CasaOpsGraph,
  type Contact,
  type DerivedGraphState,
  type EntityId,
  getEntityTitle,
  getOwnRecordValue,
} from "../../domain";
import { buildContactChannels } from "../format/contacts";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import styles from "./QuickContactSheet.module.css";

export interface QuickContactTarget {
  readonly entityId: EntityId;
  readonly entityType: "task" | "gate";
}

export interface QuickContactSheetProps {
  readonly target: QuickContactTarget | null;
  readonly onClose: () => void;
}

interface SnapshotContactEntry {
  readonly contactId: EntityId;
  readonly fromBundleId: EntityId | null;
}

interface OpenedSheetSnapshot {
  readonly targetKey: string;
  readonly entries: readonly SnapshotContactEntry[];
  readonly multipleCandidatesBundleIds: readonly EntityId[];
}

interface ResolvedContactItem {
  readonly contact: Contact;
  readonly isDirect: boolean;
  readonly fromBundleId: EntityId | null;
  readonly fromBundleTitle: string | null;
}

function resolveOwningBundleId(
  contactId: EntityId,
  bundleIds: readonly EntityId[],
  graph: CasaOpsGraph,
): EntityId | null {
  for (const bundleId of bundleIds) {
    const hasEdge = graph.edges.has_contact.some(
      (edge) =>
        edge.entity_id === bundleId && edge.contact_id === contactId && edge.role !== "rejected",
    );
    if (hasEdge) {
      return bundleId;
    }
  }
  return bundleIds[0] ?? null;
}

function buildInitialSnapshot(
  target: QuickContactTarget,
  targetKey: string,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): OpenedSheetSnapshot {
  const entries: SnapshotContactEntry[] = [];
  let multipleCandidatesBundleIds: readonly EntityId[] = [];

  if (target.entityType === "gate") {
    const seen = new Set<EntityId>();
    for (const edge of graph.edges.has_contact) {
      if (
        edge.entity_id === target.entityId &&
        edge.role !== "rejected" &&
        !seen.has(edge.contact_id)
      ) {
        seen.add(edge.contact_id);
        entries.push({ contactId: edge.contact_id, fromBundleId: null });
      }
    }
    return { targetKey, entries, multipleCandidatesBundleIds };
  }

  const fallback = getOwnRecordValue(derived.task_contact_fallbacks, target.entityId);
  if (fallback !== undefined) {
    if (fallback.kind === "direct") {
      for (const contactId of fallback.contact_ids) {
        entries.push({ contactId, fromBundleId: null });
      }
    } else if (fallback.kind === "inherited_single_candidate") {
      entries.push({
        contactId: fallback.contact_id,
        fromBundleId: fallback.bundle_id,
      });
    } else if (fallback.kind === "inherited_selected" || fallback.kind === "multiple_candidates") {
      if (fallback.kind === "multiple_candidates") {
        multipleCandidatesBundleIds = [...fallback.bundle_ids];
      }
      for (const contactId of fallback.contact_ids) {
        entries.push({
          contactId,
          fromBundleId: resolveOwningBundleId(contactId, fallback.bundle_ids, graph),
        });
      }
    }
  }

  return { targetKey, entries, multipleCandidatesBundleIds };
}

export function QuickContactSheet({
  target,
  onClose,
}: QuickContactSheetProps): React.JSX.Element | null {
  const { graph, derived, inspectEntity, linkContactToEntity } = useCasaOpsApp();
  const isDesktop = useIsDesktop();
  const [savedIds, setSavedIds] = useState<ReadonlySet<EntityId>>(() => new Set());
  const [savingId, setSavingId] = useState<EntityId | null>(null);
  const [snapshot, setSnapshot] = useState<OpenedSheetSnapshot | null>(null);

  const targetKey = target !== null ? `${target.entityType}:${target.entityId}` : null;

  // Capture initial contacts/bundles once when opened for a target; reset on close or target switch
  useEffect(() => {
    setSavedIds(new Set());
    setSavingId(null);
    if (target === null || targetKey === null) {
      setSnapshot(null);
      return;
    }
    setSnapshot(buildInitialSnapshot(target, targetKey, graph, derived));
  }, [targetKey]);

  useEffect(() => {
    if (target === null) {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [target, onClose]);

  if (target === null || targetKey === null) {
    return null;
  }

  const activeSnapshot =
    snapshot !== null && snapshot.targetKey === targetKey
      ? snapshot
      : buildInitialSnapshot(target, targetKey, graph, derived);

  const directContactIds = new Set<EntityId>();
  for (const edge of graph.edges.has_contact) {
    if (edge.entity_id === target.entityId && edge.role !== "rejected") {
      directContactIds.add(edge.contact_id);
    }
  }

  const resolvedItems: ResolvedContactItem[] = [];
  for (const entry of activeSnapshot.entries) {
    const contact = getOwnRecordValue(graph.contacts, entry.contactId);
    if (contact === undefined) {
      continue;
    }
    resolvedItems.push({
      contact,
      isDirect: directContactIds.has(entry.contactId),
      fromBundleId: entry.fromBundleId,
      fromBundleTitle:
        entry.fromBundleId !== null ? getEntityTitle(graph, entry.fromBundleId) : null,
    });
  }

  const handleSaveToTask = async (contactId: EntityId) => {
    setSavingId(contactId);
    try {
      const ok = await linkContactToEntity(target.entityId, contactId);
      if (ok) {
        setSavedIds((prev) => {
          const next = new Set(prev);
          next.add(contactId);
          return next;
        });
      }
    } finally {
      setSavingId(null);
    }
  };

  const entityTitle = getEntityTitle(graph, target.entityId) ?? "Quick Contact";
  const presentation = isDesktop ? "popover" : "bottom-sheet";

  const candidateBundles = activeSnapshot.multipleCandidatesBundleIds
    .map((bundleId) => ({
      id: bundleId,
      title: getEntityTitle(graph, bundleId),
    }))
    .filter(
      (entry): entry is { readonly id: EntityId; readonly title: string } => entry.title !== null,
    );

  return (
    <div className={isDesktop ? styles.popoverWrapper : styles.backdrop}>
      <button
        type="button"
        className={styles.backdropDismiss}
        aria-label="Dismiss quick contact"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Quick contact for ${entityTitle}`}
        data-presentation={presentation}
        className={isDesktop ? styles.popover : styles.sheet}
      >
        <div className={styles.header}>
          <h2 className={styles.title}>Contact · {entityTitle}</h2>
          <button
            type="button"
            className={styles.closeButton}
            aria-label="Close quick contact"
            onClick={onClose}
          >
            Close
          </button>
        </div>

        {resolvedItems.length === 0 ? (
          <div className={styles.contactCard}>
            <p className={styles.fallbackText}>No contact linked to this item yet.</p>
            <div>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => {
                  inspectEntity(target.entityId, "contacts");
                  onClose();
                }}
              >
                Assign contact
              </button>
            </div>
          </div>
        ) : (
          <div className={styles.contactList}>
            {resolvedItems.map((item) => {
              const channels = buildContactChannels(item.contact);
              const hasAnyChannel =
                channels.whatsappHref !== null ||
                channels.telHref !== null ||
                channels.mailtoHref !== null;
              const isSaved = item.isDirect || savedIds.has(item.contact.id);
              const showAttributionRow =
                target.entityType === "task" &&
                (item.fromBundleTitle !== null || savedIds.has(item.contact.id));

              return (
                <div key={item.contact.id} className={styles.contactCard}>
                  <div className={styles.contactHeader}>
                    <span className={styles.contactName}>{item.contact.name}</span>
                    {item.contact.role_or_trade.trim() !== "" ? (
                      <span className={styles.contactRole}>{item.contact.role_or_trade}</span>
                    ) : null}
                  </div>

                  {hasAnyChannel ? (
                    <div className={styles.channels}>
                      {channels.whatsappHref !== null ? (
                        <a
                          href={channels.whatsappHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={styles.channelLink}
                          onClick={onClose}
                        >
                          WhatsApp
                        </a>
                      ) : null}
                      {channels.telHref !== null ? (
                        <a
                          href={channels.telHref}
                          rel="noopener noreferrer"
                          className={styles.channelLink}
                          onClick={onClose}
                        >
                          Call
                        </a>
                      ) : null}
                      {channels.mailtoHref !== null ? (
                        <a
                          href={channels.mailtoHref}
                          rel="noopener noreferrer"
                          className={styles.channelLink}
                          onClick={onClose}
                        >
                          Email
                        </a>
                      ) : null}
                    </div>
                  ) : (
                    <div>
                      <p className={styles.fallbackText}>
                        No phone or email saved for {item.contact.name}
                      </p>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() => {
                          inspectEntity(item.contact.id);
                          onClose();
                        }}
                      >
                        Open {item.contact.name}
                      </button>
                    </div>
                  )}

                  {showAttributionRow ? (
                    <div className={styles.inheritedRow}>
                      <span>
                        {item.fromBundleTitle !== null
                          ? `From ${item.fromBundleTitle} · pins contact directly to this task`
                          : "Pinned directly to this task"}
                      </span>
                      {isSaved ? (
                        <span className={styles.savedBadge}>Saved to task</span>
                      ) : (
                        <button
                          type="button"
                          className={styles.saveButton}
                          disabled={savingId === item.contact.id}
                          onClick={() => {
                            void handleSaveToTask(item.contact.id);
                          }}
                        >
                          Save to this task
                        </button>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        {candidateBundles.length > 0 ? (
          <div className={styles.footer}>
            {candidateBundles.map((bundle) => (
              <button
                key={bundle.id}
                type="button"
                className={styles.secondaryButton}
                onClick={() => {
                  inspectEntity(bundle.id);
                  onClose();
                }}
              >
                Open {bundle.title}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

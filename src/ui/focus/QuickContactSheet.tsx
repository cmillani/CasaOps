import type React from "react";
import { useEffect, useState } from "react";
import { type Contact, type EntityId, getEntityTitle, getOwnRecordValue } from "../../domain";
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

interface ResolvedContactItem {
  readonly contact: Contact;
  readonly isDirect: boolean;
  readonly fromBundleId: EntityId | null;
  readonly fromBundleTitle: string | null;
}

export function QuickContactSheet({
  target,
  onClose,
}: QuickContactSheetProps): React.JSX.Element | null {
  const { graph, derived, inspectEntity, linkContactToEntity } = useCasaOpsApp();
  const isDesktop = useIsDesktop();
  const [savedIds, setSavedIds] = useState<ReadonlySet<EntityId>>(() => new Set());
  const [savingId, setSavingId] = useState<EntityId | null>(null);

  const targetEntityId = target?.entityId ?? null;

  useEffect(() => {
    setSavedIds(new Set());
    setSavingId(null);
  }, [targetEntityId]);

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

  if (target === null) {
    return null;
  }

  const directContactIds = new Set<EntityId>();
  for (const edge of graph.edges.has_contact) {
    if (edge.entity_id === target.entityId && edge.role !== "rejected") {
      directContactIds.add(edge.contact_id);
    }
  }

  const resolvedItems: ResolvedContactItem[] = [];
  let multipleCandidatesBundleId: EntityId | null = null;
  let multipleCandidatesBundleTitle: string | null = null;

  if (target.entityType === "gate") {
    for (const contactId of directContactIds) {
      const contact = getOwnRecordValue(graph.contacts, contactId);
      if (contact !== undefined) {
        resolvedItems.push({
          contact,
          isDirect: true,
          fromBundleId: null,
          fromBundleTitle: null,
        });
      }
    }
  } else {
    const fallback = getOwnRecordValue(derived.task_contact_fallbacks, target.entityId);
    if (fallback !== undefined) {
      if (fallback.kind === "direct") {
        for (const contactId of fallback.contact_ids) {
          const contact = getOwnRecordValue(graph.contacts, contactId);
          if (contact !== undefined) {
            resolvedItems.push({
              contact,
              isDirect: true,
              fromBundleId: null,
              fromBundleTitle: null,
            });
          }
        }
      } else if (fallback.kind === "inherited_single_candidate") {
        const contact = getOwnRecordValue(graph.contacts, fallback.contact_id);
        const bundleTitle = getEntityTitle(graph, fallback.bundle_id);
        if (contact !== undefined) {
          resolvedItems.push({
            contact,
            isDirect: directContactIds.has(contact.id),
            fromBundleId: fallback.bundle_id,
            fromBundleTitle: bundleTitle,
          });
        }
      } else if (
        fallback.kind === "inherited_selected" ||
        fallback.kind === "multiple_candidates"
      ) {
        const primaryBundleId = fallback.bundle_ids[0] ?? null;
        const bundleTitle =
          primaryBundleId !== null ? getEntityTitle(graph, primaryBundleId) : null;
        if (fallback.kind === "multiple_candidates") {
          multipleCandidatesBundleId = primaryBundleId;
          multipleCandidatesBundleTitle = bundleTitle;
        }
        for (const contactId of fallback.contact_ids) {
          const contact = getOwnRecordValue(graph.contacts, contactId);
          if (contact !== undefined) {
            resolvedItems.push({
              contact,
              isDirect: directContactIds.has(contact.id),
              fromBundleId: primaryBundleId,
              fromBundleTitle: bundleTitle,
            });
          }
        }
      }
    }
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

                  {target.entityType === "task" && item.fromBundleTitle !== null ? (
                    <div className={styles.inheritedRow}>
                      <span>From {item.fromBundleTitle} · pins contact directly to this task</span>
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

        {multipleCandidatesBundleId !== null && multipleCandidatesBundleTitle !== null ? (
          <div className={styles.footer}>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => {
                inspectEntity(multipleCandidatesBundleId);
                onClose();
              }}
            >
              Open {multipleCandidatesBundleTitle}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

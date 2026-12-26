import {
  AlertTriangle,
  Clock,
  Lock,
  Mail,
  MessageCircle,
  Package,
  Phone,
  Plus,
  Search,
  UserCheck,
  Users,
} from "lucide-react";
import type React from "react";
import { useMemo } from "react";
import {
  type Contact,
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  getOwnRecordValue,
  isResolvedTask,
} from "../../domain";
import { buildContactChannels, hasReachableContactChannel } from "../format/contacts";
import { useCasaOpsApp } from "../state/context";
import styles from "./ContactHubView.module.css";

interface ContactMetrics {
  readonly contact: Contact;
  readonly overdueCount: number;
  readonly waitingCount: number;
  readonly myTurnCount: number;
  readonly lockedGatesCount: number;
  readonly activeBundlesCount: number;
  readonly hasActiveOperationalItems: boolean;
}

export function ContactHubView(): React.JSX.Element {
  const {
    graph,
    derived,
    today,
    isEmpty,
    exploreSession,
    updateExploreSession,
    inspectEntity,
    openCreateModal,
    openImportModal,
    loadSampleHousehold,
  } = useCasaOpsApp();

  const filters = exploreSession.contacts;

  const allContacts = useMemo(() => Object.values(graph.contacts), [graph.contacts]);

  const distinctTrades = useMemo(() => {
    const tradeSet = new Set<string>();
    for (const contact of allContacts) {
      const trimmed = contact.role_or_trade.trim();
      if (trimmed !== "") {
        tradeSet.add(trimmed);
      }
    }
    return Array.from(tradeSet).sort(compareStringsDeterministic);
  }, [allContacts]);

  const contactMetrics = useMemo<readonly ContactMetrics[]>(() => {
    const directTasksByContact = new Map<EntityId, Set<EntityId>>();
    const directGatesByContact = new Map<EntityId, Set<EntityId>>();
    const activeBundlesByContact = new Map<EntityId, Set<EntityId>>();

    const addToMap = (
      map: Map<EntityId, Set<EntityId>>,
      contactId: EntityId,
      entityId: EntityId,
    ) => {
      const existing = map.get(contactId);
      if (existing !== undefined) {
        existing.add(entityId);
      } else {
        map.set(contactId, new Set<EntityId>([entityId]));
      }
    };

    for (const edge of graph.edges.has_contact) {
      if (getOwnRecordValue(graph.tasks, edge.entity_id) !== undefined) {
        addToMap(directTasksByContact, edge.contact_id, edge.entity_id);
      } else if (getOwnRecordValue(graph.gates, edge.entity_id) !== undefined) {
        addToMap(directGatesByContact, edge.contact_id, edge.entity_id);
      } else if (
        getOwnRecordValue(graph.bundles, edge.entity_id) !== undefined &&
        edge.role !== "rejected"
      ) {
        addToMap(activeBundlesByContact, edge.contact_id, edge.entity_id);
      }
    }

    // Add bundle-inherited tasks where fallback is inherited_selected or inherited_single_candidate
    // Strictly exclude multiple_candidates so competing vendors never inflate directory counters.
    for (const [taskId, fallback] of Object.entries(derived.task_contact_fallbacks)) {
      if (fallback.kind === "inherited_selected") {
        for (const contactId of fallback.contact_ids) {
          addToMap(directTasksByContact, contactId, taskId);
        }
      } else if (fallback.kind === "inherited_single_candidate") {
        addToMap(directTasksByContact, fallback.contact_id, taskId);
      }
    }

    const metrics: ContactMetrics[] = allContacts.map((contact) => {
      let overdueCount = 0;
      let waitingCount = 0;
      let myTurnCount = 0;
      let lockedGatesCount = 0;

      const taskIds = directTasksByContact.get(contact.id);
      if (taskIds !== undefined) {
        for (const taskId of taskIds) {
          const task = getOwnRecordValue(graph.tasks, taskId);
          const derivedTask = getOwnRecordValue(derived.tasks, taskId);
          if (task === undefined || derivedTask === undefined) {
            continue;
          }
          if (isResolvedTask(task) || derivedTask.is_effectively_deferred) {
            continue;
          }
          if (task.follow_up_date !== null && task.follow_up_date <= today) {
            overdueCount += 1;
          }
          if (!derivedTask.is_blocked) {
            if (task.ball_in_court === "external") {
              waitingCount += 1;
            } else {
              myTurnCount += 1;
            }
          }
        }
      }

      const gateIds = directGatesByContact.get(contact.id);
      if (gateIds !== undefined) {
        for (const gateId of gateIds) {
          const gate = getOwnRecordValue(graph.gates, gateId);
          const derivedGate = getOwnRecordValue(derived.gates, gateId);
          if (gate === undefined || derivedGate === undefined || gate.status !== "locked") {
            continue;
          }
          lockedGatesCount += 1;
          if (derivedGate.is_effectively_deferred) {
            continue;
          }
          if (gate.follow_up_date !== null && gate.follow_up_date <= today) {
            overdueCount += 1;
          }
          if (!derivedGate.is_blocked) {
            if (gate.ball_in_court === "external") {
              waitingCount += 1;
            } else if (gate.ball_in_court === "me") {
              myTurnCount += 1;
            }
          }
        }
      }

      const activeBundlesCount = activeBundlesByContact.get(contact.id)?.size ?? 0;
      const hasActiveOperationalItems =
        overdueCount > 0 || waitingCount > 0 || myTurnCount > 0 || lockedGatesCount > 0;

      return {
        contact,
        overdueCount,
        waitingCount,
        myTurnCount,
        lockedGatesCount,
        activeBundlesCount,
        hasActiveOperationalItems,
      };
    });

    metrics.sort((a, b) => {
      const aHasOverdue = a.overdueCount > 0 ? 1 : 0;
      const bHasOverdue = b.overdueCount > 0 ? 1 : 0;
      if (aHasOverdue !== bHasOverdue) {
        return bHasOverdue - aHasOverdue;
      }
      if (a.overdueCount !== b.overdueCount) {
        return b.overdueCount - a.overdueCount;
      }
      const aActive = a.hasActiveOperationalItems ? 1 : 0;
      const bActive = b.hasActiveOperationalItems ? 1 : 0;
      if (aActive !== bActive) {
        return bActive - aActive;
      }
      const nameCmp = compareStringsDeterministic(a.contact.name, b.contact.name);
      return nameCmp !== 0 ? nameCmp : compareIds(a.contact.id, b.contact.id);
    });

    return metrics;
  }, [allContacts, derived.gates, derived.task_contact_fallbacks, derived.tasks, graph, today]);

  const trimmedSearch = filters.search.trim().toLowerCase();
  const hasActiveFilters =
    trimmedSearch !== "" || filters.overdueOnly || filters.activeOnly || filters.trades.length > 0;

  const filteredMetrics = useMemo(() => {
    const selectedTrades = new Set(filters.trades);
    return contactMetrics.filter((item) => {
      if (filters.overdueOnly && item.overdueCount === 0) {
        return false;
      }
      if (filters.activeOnly && !item.hasActiveOperationalItems) {
        return false;
      }
      if (selectedTrades.size > 0 && !selectedTrades.has(item.contact.role_or_trade.trim())) {
        return false;
      }
      if (trimmedSearch !== "") {
        const haystack =
          `${item.contact.name} ${item.contact.role_or_trade} ${item.contact.notes}`.toLowerCase();
        if (!haystack.includes(trimmedSearch)) {
          return false;
        }
      }
      return true;
    });
  }, [contactMetrics, filters.activeOnly, filters.overdueOnly, filters.trades, trimmedSearch]);

  const clearFilters = () => {
    updateExploreSession((prev) => ({
      ...prev,
      contacts: {
        search: "",
        trades: [],
        overdueOnly: false,
        activeOnly: false,
      },
    }));
  };

  const selectedTrade = filters.trades[0] ?? "";

  if (isEmpty) {
    return (
      <section className={styles.container} aria-labelledby="contacts-heading">
        <header className={styles.header}>
          <div className={styles.headerMain}>
            <h2 id="contacts-heading" className={styles.title}>
              Contacts
            </h2>
            <p className={styles.hint}>
              Vendors, contractors, and household partners with live follow-ups and 1-tap outreach.
            </p>
          </div>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={() => openCreateModal({ kind: "contact" })}
          >
            <Plus size={16} aria-hidden="true" />
            <span>+ New Contact</span>
          </button>
        </header>
        <div className={styles.emptyCard}>
          <Users size={28} aria-hidden="true" className={styles.emptyIcon} />
          <p className={styles.emptyText}>
            No contacts added yet — add your first vendor or contractor, or load the sample
            household to explore.
          </p>
          <div className={styles.emptyActions}>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => openCreateModal({ kind: "contact" })}
            >
              + New Contact
            </button>
            <button type="button" className={styles.secondaryButton} onClick={openImportModal}>
              Import JSON Backup
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => {
                void loadSampleHousehold();
              }}
            >
              Load Sample Household
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className={styles.container} aria-labelledby="contacts-heading">
      <header className={styles.header}>
        <div className={styles.headerMain}>
          <h2 id="contacts-heading" className={styles.title}>
            Contacts
          </h2>
          <p className={styles.hint}>
            Vendors, contractors, and partners ordered by overdue follow-ups and active items.
          </p>
          <p className={styles.countText}>
            {hasActiveFilters
              ? `Showing ${filteredMetrics.length} of ${allContacts.length} contacts`
              : `${allContacts.length} ${allContacts.length === 1 ? "contact" : "contacts"}`}
          </p>
        </div>
        <button
          type="button"
          className={styles.primaryButton}
          onClick={() => openCreateModal({ kind: "contact" })}
        >
          <Plus size={16} aria-hidden="true" />
          <span>+ New Contact</span>
        </button>
      </header>

      {allContacts.length === 0 ? (
        <div className={styles.emptyCard}>
          <Users size={28} aria-hidden="true" className={styles.emptyIcon} />
          <p className={styles.emptyText}>
            No contacts yet — add contractors, suppliers, or inspectors to track follow-ups and
            quotes.
          </p>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={() => openCreateModal({ kind: "contact" })}
          >
            + New Contact
          </button>
        </div>
      ) : (
        <>
          <div className={styles.toolbar}>
            <label className={styles.searchWrap}>
              <Search size={16} aria-hidden="true" className={styles.searchIcon} />
              <input
                type="search"
                aria-label="Search contacts"
                placeholder="Search name, trade, or notes…"
                className={styles.searchInput}
                value={filters.search}
                onChange={(event) => {
                  const next = event.target.value;
                  updateExploreSession((prev) => ({
                    ...prev,
                    contacts: {
                      ...prev.contacts,
                      search: next,
                    },
                  }));
                }}
              />
            </label>

            <div className={styles.filterControls}>
              <button
                type="button"
                aria-pressed={filters.overdueOnly}
                className={`${styles.filterChip} ${filters.overdueOnly ? styles.filterChipActive : ""}`}
                onClick={() => {
                  updateExploreSession((prev) => ({
                    ...prev,
                    contacts: {
                      ...prev.contacts,
                      overdueOnly: !prev.contacts.overdueOnly,
                    },
                  }));
                }}
              >
                Overdue follow-ups
              </button>

              <button
                type="button"
                aria-pressed={filters.activeOnly}
                className={`${styles.filterChip} ${filters.activeOnly ? styles.filterChipActive : ""}`}
                onClick={() => {
                  updateExploreSession((prev) => ({
                    ...prev,
                    contacts: {
                      ...prev.contacts,
                      activeOnly: !prev.contacts.activeOnly,
                    },
                  }));
                }}
              >
                Has active items
              </button>

              <label className={styles.tradeSelectWrap}>
                <span className={styles.srOnly}>Role / Trade</span>
                <select
                  aria-label="Role / Trade"
                  className={styles.tradeSelect}
                  value={selectedTrade}
                  onChange={(event) => {
                    const value = event.target.value;
                    updateExploreSession((prev) => ({
                      ...prev,
                      contacts: {
                        ...prev.contacts,
                        trades: value === "" ? [] : [value],
                      },
                    }));
                  }}
                >
                  <option value="">All roles / trades</option>
                  {distinctTrades.map((trade) => (
                    <option key={trade} value={trade}>
                      {trade}
                    </option>
                  ))}
                </select>
              </label>

              {hasActiveFilters ? (
                <button type="button" className={styles.clearButton} onClick={clearFilters}>
                  Clear all
                </button>
              ) : null}
            </div>
          </div>

          {filteredMetrics.length === 0 ? (
            <div className={styles.emptyCard}>
              <p className={styles.emptyText}>No contacts match your current filters.</p>
              <button type="button" className={styles.secondaryButton} onClick={clearFilters}>
                Clear filters
              </button>
            </div>
          ) : (
            <div className={styles.cardGrid}>
              {filteredMetrics.map((item) => {
                const { contact } = item;
                const channels = buildContactChannels(contact);
                const hasChannel = hasReachableContactChannel(contact);
                const tradeLabel = contact.role_or_trade.trim();

                return (
                  <article key={contact.id} className={styles.card}>
                    <button
                      type="button"
                      className={styles.cardBodyButton}
                      onClick={() => inspectEntity(contact.id)}
                    >
                      <div className={styles.identity}>
                        <h3 className={styles.contactName}>{contact.name}</h3>
                        <p className={tradeLabel !== "" ? styles.trade : styles.tradeMuted}>
                          {tradeLabel !== "" ? tradeLabel : "No trade set"}
                        </p>
                      </div>

                      <div className={styles.counters}>
                        {item.overdueCount > 0 ? (
                          <span className={`${styles.pill} ${styles.pillOverdue}`}>
                            <AlertTriangle size={13} aria-hidden="true" />
                            <span>{item.overdueCount} overdue</span>
                          </span>
                        ) : null}

                        {item.waitingCount > 0 ? (
                          <span className={`${styles.pill} ${styles.pillWaiting}`}>
                            <Clock size={13} aria-hidden="true" />
                            <span>{item.waitingCount} waiting</span>
                          </span>
                        ) : null}

                        {item.myTurnCount > 0 ? (
                          <span className={`${styles.pill} ${styles.pillMyTurn}`}>
                            <UserCheck size={13} aria-hidden="true" />
                            <span>{item.myTurnCount} my turn</span>
                          </span>
                        ) : null}

                        {item.lockedGatesCount > 0 ? (
                          <span className={`${styles.pill} ${styles.pillNeutral}`}>
                            <Lock size={13} aria-hidden="true" />
                            <span>
                              {item.lockedGatesCount}{" "}
                              {item.lockedGatesCount === 1 ? "gate" : "gates"}
                            </span>
                          </span>
                        ) : null}

                        {item.activeBundlesCount > 0 ? (
                          <span className={`${styles.pill} ${styles.pillNeutral}`}>
                            <Package size={13} aria-hidden="true" />
                            <span>
                              {item.activeBundlesCount}{" "}
                              {item.activeBundlesCount === 1 ? "bundle" : "bundles"}
                            </span>
                          </span>
                        ) : null}

                        {item.overdueCount === 0 &&
                        item.waitingCount === 0 &&
                        item.myTurnCount === 0 &&
                        item.lockedGatesCount === 0 &&
                        item.activeBundlesCount === 0 ? (
                          <span className={styles.quietMeta}>No active items</span>
                        ) : null}
                      </div>
                    </button>

                    <div className={styles.outreachRow}>
                      {hasChannel ? (
                        <>
                          {channels.whatsappHref !== null ? (
                            <a
                              href={channels.whatsappHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={styles.outreachAction}
                              aria-label={`WhatsApp ${contact.name}`}
                              onClick={(event) => event.stopPropagation()}
                            >
                              <MessageCircle size={16} aria-hidden="true" />
                              <span>WhatsApp</span>
                            </a>
                          ) : null}

                          {channels.telHref !== null ? (
                            <a
                              href={channels.telHref}
                              className={styles.outreachAction}
                              aria-label={`Call ${contact.name}`}
                              onClick={(event) => event.stopPropagation()}
                            >
                              <Phone size={16} aria-hidden="true" />
                              <span>Call</span>
                            </a>
                          ) : null}

                          {channels.mailtoHref !== null ? (
                            <a
                              href={channels.mailtoHref}
                              className={styles.outreachAction}
                              aria-label={`Email ${contact.name}`}
                              onClick={(event) => event.stopPropagation()}
                            >
                              <Mail size={16} aria-hidden="true" />
                              <span>Email</span>
                            </a>
                          ) : null}
                        </>
                      ) : (
                        <button
                          type="button"
                          className={styles.addChannelButton}
                          onClick={(event) => {
                            event.stopPropagation();
                            inspectEntity(contact.id);
                          }}
                        >
                          Add phone/email
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}

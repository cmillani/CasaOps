import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Link2,
  PauseCircle,
  PlayCircle,
  Plus,
  Search,
  User,
} from "lucide-react";
import type React from "react";
import { useMemo } from "react";
import {
  type Bundle,
  type BundleKind,
  type BundleRollup,
  type Contact,
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  getOwnRecordValue,
  isResolvedDeliverable,
  isResolvedTask,
  type Priority,
  rankPriority,
} from "../../domain";
import { BUNDLE_KIND_LABELS, EXPLORE_PERSPECTIVE_META } from "../format/labels";
import { useCasaOpsApp } from "../state/context";
import styles from "./BundleExplorerView.module.css";

const BUNDLE_KINDS: readonly BundleKind[] = ["vendor_quote", "work_window", "purchase_batch"];
const MAX_MEMBER_PREVIEW = 4;

type MemberStatusKind = "Ready" | "Paused" | "Blocked" | "Waiting" | "Actionable";

interface MemberPreviewItem {
  readonly id: EntityId;
  readonly title: string;
  readonly priority: Priority;
  readonly status: MemberStatusKind;
}

interface BundleCardViewModel {
  readonly bundle: Bundle;
  readonly rollup: BundleRollup;
  readonly selectedContacts: readonly Contact[];
  readonly candidateContacts: readonly Contact[];
  readonly rejectedContactCount: number;
  readonly activeMembers: readonly MemberPreviewItem[];
}

const EMPTY_BUNDLE_ROLLUP = (bundleId: EntityId): BundleRollup => ({
  bundle_id: bundleId,
  done: 0,
  active: 0,
  deferred: 0,
  canceled: 0,
  has_active_or_done: false,
  effective_priority: null,
  recurring_total: 0,
  recurring_due_count: 0,
  recurring_overdue_count: 0,
});

function getPriorityClass(priority: Priority): string {
  switch (priority) {
    case "P0":
      return styles.priorityP0 ?? "";
    case "P1":
      return styles.priorityP1 ?? "";
    case "P2":
      return styles.priorityP2 ?? "";
    case "P3":
      return styles.priorityP3 ?? "";
  }
}

function renderStatusBadge(status: MemberStatusKind): React.JSX.Element {
  switch (status) {
    case "Ready":
      return (
        <span className={`${styles.pill} ${styles.statusReady}`}>
          <CheckCircle2 size={12} aria-hidden="true" />
          <span>Ready</span>
        </span>
      );
    case "Blocked":
      return (
        <span className={`${styles.pill} ${styles.statusBlocked}`}>
          <AlertTriangle size={12} aria-hidden="true" />
          <span>Blocked</span>
        </span>
      );
    case "Waiting":
      return (
        <span className={`${styles.pill} ${styles.statusWaiting}`}>
          <Clock size={12} aria-hidden="true" />
          <span>Waiting</span>
        </span>
      );
    case "Paused":
      return (
        <span className={`${styles.pill} ${styles.statusPaused}`}>
          <PauseCircle size={12} aria-hidden="true" />
          <span>Paused</span>
        </span>
      );
    case "Actionable":
      return (
        <span className={`${styles.pill} ${styles.statusActionable}`}>
          <PlayCircle size={12} aria-hidden="true" />
          <span>Actionable</span>
        </span>
      );
  }
}

function sortContacts(contacts: Contact[]): Contact[] {
  return contacts.sort((a, b) => {
    const nameCmp = compareStringsDeterministic(a.name, b.name);
    return nameCmp !== 0 ? nameCmp : compareIds(a.id, b.id);
  });
}

export function BundleExplorerView(): React.JSX.Element {
  const {
    graph,
    derived,
    isEmpty,
    exploreSession,
    updateExploreSession,
    inspectEntity,
    openCreateModal,
    openBulkWireModal,
    openImportModal,
    loadSampleHousehold,
  } = useCasaOpsApp();

  const meta = EXPLORE_PERSPECTIVE_META.bundles;
  const searchQuery = exploreSession.bundles.search;
  const selectedKinds = exploreSession.bundles.kinds;
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const allBundles = useMemo(() => Object.values(graph.bundles), [graph.bundles]);

  const cards = useMemo<readonly BundleCardViewModel[]>(() => {
    const kindFilterSet = new Set<BundleKind>(selectedKinds);

    // Filter bundles by kind and text search (title / description / notes)
    const matching = allBundles.filter((bundle) => {
      if (kindFilterSet.size > 0 && !kindFilterSet.has(bundle.kind)) {
        return false;
      }
      if (normalizedQuery !== "") {
        const haystacks = [bundle.title, bundle.description, bundle.notes];
        if (!haystacks.some((field) => field.toLowerCase().includes(normalizedQuery))) {
          return false;
        }
      }
      return true;
    });

    // Sort by effective_priority (P0 -> P3, null last) -> title -> id
    matching.sort((a, b) => {
      const ra = getOwnRecordValue(derived.bundle_rollups, a.id);
      const rb = getOwnRecordValue(derived.bundle_rollups, b.id);
      const pa = ra?.effective_priority ?? null;
      const pb = rb?.effective_priority ?? null;
      const rankA = pa !== null ? rankPriority(pa) : 99;
      const rankB = pb !== null ? rankPriority(pb) : 99;
      if (rankA !== rankB) {
        return rankA - rankB;
      }
      const titleCmp = compareStringsDeterministic(a.title, b.title);
      return titleCmp !== 0 ? titleCmp : compareIds(a.id, b.id);
    });

    // Group HAS_CONTACT by bundle
    const contactsByBundle = new Map<
      EntityId,
      { selected: Contact[]; candidate: Contact[]; rejectedCount: number }
    >();
    for (const edge of graph.edges.has_contact) {
      if (getOwnRecordValue(graph.bundles, edge.entity_id) === undefined) {
        continue;
      }
      const contact = getOwnRecordValue(graph.contacts, edge.contact_id);
      if (contact === undefined) {
        continue;
      }
      let entry = contactsByBundle.get(edge.entity_id);
      if (entry === undefined) {
        entry = { selected: [], candidate: [], rejectedCount: 0 };
        contactsByBundle.set(edge.entity_id, entry);
      }
      if (edge.role === "selected") {
        entry.selected.push(contact);
      } else if (edge.role === "rejected") {
        entry.rejectedCount += 1;
      } else {
        entry.candidate.push(contact);
      }
    }

    // Group active members (unresolved deliverables & tasks) by bundle
    const membersByBundle = new Map<EntityId, MemberPreviewItem[]>();
    const seenMembersByBundle = new Map<EntityId, Set<EntityId>>();
    for (const edge of graph.edges.in_bundle) {
      if (getOwnRecordValue(graph.bundles, edge.bundle_id) === undefined) {
        continue;
      }
      let seen = seenMembersByBundle.get(edge.bundle_id);
      if (seen === undefined) {
        seen = new Set<EntityId>();
        seenMembersByBundle.set(edge.bundle_id, seen);
      }
      if (seen.has(edge.entity_id)) {
        continue;
      }
      seen.add(edge.entity_id);

      const deliverable = getOwnRecordValue(graph.deliverables, edge.entity_id);
      if (deliverable !== undefined && !isResolvedDeliverable(deliverable)) {
        const dState = getOwnRecordValue(derived.deliverables, deliverable.id);
        const status: MemberStatusKind =
          dState?.is_effectively_deferred === true
            ? "Paused"
            : dState?.is_blocked === true
              ? "Blocked"
              : dState?.is_ready_to_complete === true
                ? "Ready"
                : "Actionable";
        const list = membersByBundle.get(edge.bundle_id) ?? [];
        list.push({
          id: deliverable.id,
          title: deliverable.title,
          priority: dState?.effective_priority ?? deliverable.priority,
          status,
        });
        membersByBundle.set(edge.bundle_id, list);
        continue;
      }

      const task = getOwnRecordValue(graph.tasks, edge.entity_id);
      if (task !== undefined && !isResolvedTask(task)) {
        const tState = getOwnRecordValue(derived.tasks, task.id);
        const status: MemberStatusKind =
          tState?.is_effectively_deferred === true
            ? "Paused"
            : tState?.is_blocked === true
              ? "Blocked"
              : tState?.is_ready_to_complete === true
                ? "Ready"
                : task.ball_in_court === "external"
                  ? "Waiting"
                  : "Actionable";
        const list = membersByBundle.get(edge.bundle_id) ?? [];
        list.push({
          id: task.id,
          title: task.title,
          priority: tState?.effective_priority ?? task.priority,
          status,
        });
        membersByBundle.set(edge.bundle_id, list);
      }
    }

    return matching.map((bundle) => {
      const rollup =
        getOwnRecordValue(derived.bundle_rollups, bundle.id) ?? EMPTY_BUNDLE_ROLLUP(bundle.id);
      const contactGroup = contactsByBundle.get(bundle.id);
      const activeMembers = (membersByBundle.get(bundle.id) ?? []).sort((a, b) => {
        const prioCmp = rankPriority(a.priority) - rankPriority(b.priority);
        if (prioCmp !== 0) {
          return prioCmp;
        }
        const titleCmp = compareStringsDeterministic(a.title, b.title);
        return titleCmp !== 0 ? titleCmp : compareIds(a.id, b.id);
      });

      return {
        bundle,
        rollup,
        selectedContacts:
          contactGroup !== undefined ? sortContacts([...contactGroup.selected]) : [],
        candidateContacts:
          contactGroup !== undefined ? sortContacts([...contactGroup.candidate]) : [],
        rejectedContactCount: contactGroup?.rejectedCount ?? 0,
        activeMembers,
      };
    });
  }, [
    allBundles,
    derived.bundle_rollups,
    derived.deliverables,
    derived.tasks,
    graph,
    normalizedQuery,
    selectedKinds,
  ]);

  const handleSelectAllKinds = () => {
    updateExploreSession((prev) => ({
      ...prev,
      bundles: {
        ...prev.bundles,
        kinds: [],
      },
    }));
  };

  const handleToggleKind = (kind: BundleKind) => {
    updateExploreSession((prev) => {
      const exists = prev.bundles.kinds.includes(kind);
      const nextKinds = exists
        ? prev.bundles.kinds.filter((k) => k !== kind)
        : [...prev.bundles.kinds, kind];
      return {
        ...prev,
        bundles: {
          ...prev.bundles,
          kinds: nextKinds,
        },
      };
    });
  };

  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const nextSearch = event.target.value;
    updateExploreSession((prev) => ({
      ...prev,
      bundles: {
        ...prev.bundles,
        search: nextSearch,
      },
    }));
  };

  const handleClearFilters = () => {
    updateExploreSession((prev) => ({
      ...prev,
      bundles: {
        search: "",
        kinds: [],
      },
    }));
  };

  return (
    <section className={styles.container} aria-label={meta.label}>
      <header className={styles.header}>
        <div className={styles.headerTop}>
          <div className={styles.titleGroup}>
            <h2 className={styles.title}>{meta.label}</h2>
            <p className={styles.hint}>{meta.hint}</p>
          </div>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={() => openCreateModal({ kind: "bundle" })}
          >
            <Plus size={16} aria-hidden="true" />
            <span>+ New Bundle</span>
          </button>
        </div>

        {allBundles.length > 0 && (
          <div className={styles.controls}>
            <fieldset className={styles.chipRow} aria-label="Filter bundles by kind">
              <button
                type="button"
                className={`${styles.filterChip} ${
                  selectedKinds.length === 0 ? styles.filterChipActive : ""
                }`}
                aria-pressed={selectedKinds.length === 0}
                onClick={handleSelectAllKinds}
              >
                All
              </button>
              {BUNDLE_KINDS.map((kind) => {
                const isSelected = selectedKinds.includes(kind);
                return (
                  <button
                    key={kind}
                    type="button"
                    className={`${styles.filterChip} ${isSelected ? styles.filterChipActive : ""}`}
                    aria-pressed={isSelected}
                    onClick={() => handleToggleKind(kind)}
                  >
                    {BUNDLE_KIND_LABELS[kind]}
                  </button>
                );
              })}
            </fieldset>

            <div className={styles.searchWrap}>
              <Search size={16} className={styles.searchIcon} aria-hidden="true" />
              <input
                type="search"
                className={styles.searchInput}
                placeholder="Search bundles…"
                aria-label="Search bundles"
                value={searchQuery}
                onChange={handleSearchChange}
              />
            </div>
          </div>
        )}
      </header>

      {isEmpty ? (
        <div className={styles.emptyCard}>
          <h3 className={styles.emptyTitle}>Start grouping household work</h3>
          <p className={styles.emptyBody}>
            No bundles added yet — create your first Bundle or load the sample household to explore.
          </p>
          <div className={styles.emptyActions}>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => openCreateModal({ kind: "bundle" })}
            >
              <Plus size={16} aria-hidden="true" />
              <span>+ New Bundle</span>
            </button>
            <button type="button" className={styles.secondaryButton} onClick={openImportModal}>
              Import JSON Backup
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => void loadSampleHousehold()}
            >
              Load Sample Household
            </button>
          </div>
        </div>
      ) : allBundles.length === 0 ? (
        <div className={styles.emptyCard}>
          <h3 className={styles.emptyTitle}>No bundles added yet</h3>
          <p className={styles.emptyBody}>{meta.hint}</p>
          <div className={styles.emptyActions}>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => openCreateModal({ kind: "bundle" })}
            >
              <Plus size={16} aria-hidden="true" />
              <span>+ New Bundle</span>
            </button>
          </div>
        </div>
      ) : cards.length === 0 ? (
        <div className={styles.emptyCard}>
          <h3 className={styles.emptyTitle}>No bundles match your current filters</h3>
          <div className={styles.emptyActions}>
            <button type="button" className={styles.secondaryButton} onClick={handleClearFilters}>
              Clear filters
            </button>
          </div>
        </div>
      ) : (
        <div className={styles.cardGrid}>
          {cards.map((card) => {
            const { bundle, rollup } = card;
            const totalActiveOrDone = rollup.active + rollup.done;
            const pct =
              totalActiveOrDone > 0 ? Math.round((rollup.done / totalActiveOrDone) * 100) : 0;
            const visibleMembers = card.activeMembers.slice(0, MAX_MEMBER_PREVIEW);
            const overflowCount = Math.max(0, card.activeMembers.length - MAX_MEMBER_PREVIEW);
            const hasAnyContacts =
              card.selectedContacts.length > 0 ||
              card.candidateContacts.length > 0 ||
              card.rejectedContactCount > 0;

            return (
              <article
                key={bundle.id}
                className={styles.card}
                data-bundle-id={bundle.id}
                aria-label={bundle.title}
              >
                <button
                  type="button"
                  className={styles.cardMainButton}
                  aria-label={`Open ${bundle.title}`}
                  onClick={() => inspectEntity(bundle.id)}
                >
                  <span className={styles.cardHeader}>
                    <h3 className={styles.cardTitle}>{bundle.title}</h3>
                    <span className={styles.badgeGroup}>
                      <span className={styles.pill}>{BUNDLE_KIND_LABELS[bundle.kind]}</span>
                      {rollup.effective_priority !== null && (
                        <span
                          className={`${styles.pill} ${getPriorityClass(rollup.effective_priority)}`}
                        >
                          {rollup.effective_priority}
                        </span>
                      )}
                    </span>
                  </span>

                  <span className={styles.rollupRow}>
                    {rollup.has_active_or_done ? (
                      <>
                        <span
                          className={styles.progressTrack}
                          role="progressbar"
                          aria-label={`${bundle.title} progress`}
                          aria-valuenow={rollup.done}
                          aria-valuemin={0}
                          aria-valuemax={totalActiveOrDone}
                        >
                          <span className={styles.progressFill} style={{ width: `${pct}%` }} />
                        </span>
                        <span>
                          {rollup.done} / {totalActiveOrDone} done
                        </span>
                        {rollup.deferred > 0 && (
                          <span className={styles.mutedText}>· {rollup.deferred} paused</span>
                        )}
                      </>
                    ) : rollup.deferred > 0 ? (
                      <span className={styles.mutedText}>
                        No active items · {rollup.deferred} paused
                      </span>
                    ) : (
                      <span className={styles.mutedText}>Nothing planned yet</span>
                    )}
                    {rollup.recurring_total > 0 && (
                      <span
                        className={`${styles.pill} ${
                          rollup.recurring_overdue_count > 0
                            ? styles.routineOverduePill
                            : rollup.recurring_due_count > 0
                              ? styles.routineDuePill
                              : ""
                        }`}
                        data-routine-tone={
                          rollup.recurring_overdue_count > 0
                            ? "overdue"
                            : rollup.recurring_due_count > 0
                              ? "due"
                              : "neutral"
                        }
                      >
                        {rollup.recurring_total}{" "}
                        {rollup.recurring_total === 1 ? "routine" : "routines"}
                        {rollup.recurring_overdue_count > 0
                          ? ` · ${rollup.recurring_overdue_count} overdue`
                          : rollup.recurring_due_count > 0
                            ? ` · ${rollup.recurring_due_count} due`
                            : ""}
                      </span>
                    )}
                  </span>
                </button>

                {hasAnyContacts && (
                  <div className={styles.contactSection}>
                    {card.selectedContacts.length > 0 && (
                      <div className={styles.contactGroup}>
                        <span className={styles.contactGroupLabel}>Selected</span>
                        {card.selectedContacts.map((contact) => (
                          <button
                            key={contact.id}
                            type="button"
                            className={`${styles.contactChip} ${styles.contactChipSelected}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              inspectEntity(contact.id);
                            }}
                          >
                            <User size={12} aria-hidden="true" />
                            <span>{contact.name}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {card.candidateContacts.length > 0 && (
                      <div className={styles.contactGroup}>
                        <span className={styles.contactGroupLabel}>Candidate</span>
                        {card.candidateContacts.map((contact) => (
                          <button
                            key={contact.id}
                            type="button"
                            className={styles.contactChip}
                            onClick={(event) => {
                              event.stopPropagation();
                              inspectEntity(contact.id);
                            }}
                          >
                            <User size={12} aria-hidden="true" />
                            <span>{contact.name}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {card.rejectedContactCount > 0 && (
                      <span className={styles.rejectedCount}>
                        {card.rejectedContactCount} rejected
                      </span>
                    )}
                  </div>
                )}

                {visibleMembers.length > 0 && (
                  <div className={styles.memberSection}>
                    <ul className={styles.memberList}>
                      {visibleMembers.map((member) => (
                        <li key={member.id} className={styles.memberItem}>
                          <span className={styles.memberTitle}>{member.title}</span>
                          {renderStatusBadge(member.status)}
                        </li>
                      ))}
                    </ul>
                    {overflowCount > 0 && (
                      <button
                        type="button"
                        className={styles.moreButton}
                        onClick={(event) => {
                          event.stopPropagation();
                          inspectEntity(bundle.id);
                        }}
                      >
                        +{overflowCount} more {overflowCount === 1 ? "member" : "members"}
                      </button>
                    )}
                  </div>
                )}

                <footer className={styles.cardFooter}>
                  <button
                    type="button"
                    className={styles.primaryButton}
                    onClick={(event) => {
                      event.stopPropagation();
                      inspectEntity(bundle.id);
                    }}
                  >
                    Open Bundle
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={(event) => {
                      event.stopPropagation();
                      openBulkWireModal({ bundleId: bundle.id });
                    }}
                  >
                    <Link2 size={14} aria-hidden="true" />
                    <span>Link Gate</span>
                  </button>
                </footer>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

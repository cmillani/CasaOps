import { ArrowRight, RotateCcw, Search, X } from "lucide-react";
import type React from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { CasaOpsGraph, DerivedGraphState, EntityId, EntityType } from "../../domain";
import { ENTITY_TYPE_LABELS, EXECUTION_TYPE_LABELS, PRIORITY_LABELS } from "../format/labels";
import { useCasaOpsApp } from "../state/context";
import styles from "./QuickSearchModal.module.css";

export interface SearchResultItem {
  readonly id: EntityId;
  readonly entityType: EntityType;
  readonly title: string;
  readonly subtitle: string;
  readonly statusLabel: string | null;
  readonly isResolved: boolean;
}

const MAX_SEARCH_RESULTS = 25;
const DEFAULT_RECENT_LIMIT = 8;

const BOOSTED_TYPE_ORDER: Record<EntityType, number> = {
  space: 0,
  contact: 1,
  bundle: 2,
  deliverable: 3,
  gate: 4,
  task: 5,
  fixture: 6,
};

const SUBSTRING_TYPE_ORDER: Record<EntityType, number> = {
  task: 0,
  deliverable: 1,
  gate: 2,
  space: 3,
  bundle: 4,
  contact: 5,
  fixture: 6,
};

interface RankedCandidate {
  readonly item: SearchResultItem;
  readonly tier: 1 | 2 | 3 | 4;
  readonly typeOrder: number;
  readonly titleLower: string;
}

function compareStringsDeterministic(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function getSpaceTitleMap(graph: CasaOpsGraph): Map<EntityId, string> {
  const entityToSpaceTitle = new Map<EntityId, string>();
  for (const edge of graph.edges.in_space) {
    const space = graph.spaces[edge.space_id];
    if (space !== undefined && !entityToSpaceTitle.has(edge.entity_id)) {
      entityToSpaceTitle.set(edge.entity_id, space.title);
    }
  }
  return entityToSpaceTitle;
}

function getBundleMemberCounts(graph: CasaOpsGraph): Map<EntityId, number> {
  const counts = new Map<EntityId, number>();
  for (const edge of graph.edges.in_bundle) {
    counts.set(edge.bundle_id, (counts.get(edge.bundle_id) ?? 0) + 1);
  }
  return counts;
}

function computeMatchTier(
  queryLower: string,
  entityType: EntityType,
  primaryTitle: string,
  extraPrimary: string | null,
  secondaryTexts: readonly (string | null | undefined)[],
): { readonly tier: 1 | 2 | 3 | 4; readonly typeOrder: number } | null {
  const titleLower = primaryTitle.toLowerCase();
  const extraLower = extraPrimary !== null ? extraPrimary.toLowerCase() : "";

  if (titleLower === queryLower) {
    return { tier: 1, typeOrder: BOOSTED_TYPE_ORDER[entityType] };
  }

  if (
    titleLower.startsWith(queryLower) ||
    (extraLower !== "" && extraLower.startsWith(queryLower))
  ) {
    return { tier: 2, typeOrder: BOOSTED_TYPE_ORDER[entityType] };
  }

  if (titleLower.includes(queryLower) || (extraLower !== "" && extraLower.includes(queryLower))) {
    return { tier: 3, typeOrder: SUBSTRING_TYPE_ORDER[entityType] };
  }

  for (const text of secondaryTexts) {
    if (typeof text === "string" && text.toLowerCase().includes(queryLower)) {
      return { tier: 4, typeOrder: 0 };
    }
  }

  return null;
}

function deriveBlockableStatusLabel(
  entityType: "task" | "deliverable" | "gate",
  id: EntityId,
  rawStatus: string,
  ballInCourt: string,
  derived: DerivedGraphState,
): string {
  if (rawStatus === "done") return "Done";
  if (rawStatus === "canceled") return "Canceled";
  if (rawStatus === "unlocked") return "Unlocked";
  if (rawStatus === "deferred") return "Paused";

  const derivedNode =
    entityType === "task"
      ? derived.tasks[id]
      : entityType === "deliverable"
        ? derived.deliverables[id]
        : derived.gates[id];

  if (derivedNode !== undefined) {
    if (derivedNode.is_effectively_deferred) {
      return "Paused";
    }
    if (derivedNode.is_blocked) {
      return "Blocked";
    }
  }

  if (ballInCourt === "external") return "Waiting";
  if (rawStatus === "in_progress") return "In Progress";
  if (rawStatus === "planned") return "Planned";
  if (rawStatus === "locked") return "Locked";
  return "To Do";
}

export function rankSearchResults(
  query: string,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): readonly SearchResultItem[] {
  const trimmed = query.trim();
  if (trimmed === "") {
    return [];
  }
  const queryLower = trimmed.toLowerCase();
  const spaceTitles = getSpaceTitleMap(graph);
  const bundleCounts = getBundleMemberCounts(graph);
  const candidates: RankedCandidate[] = [];

  for (const space of Object.values(graph.spaces)) {
    const match = computeMatchTier(queryLower, "space", space.title, null, [space.description]);
    if (match === null) continue;
    const parentSpace = space.parent_id !== null ? graph.spaces[space.parent_id] : undefined;
    candidates.push({
      item: {
        id: space.id,
        entityType: "space",
        title: space.title,
        subtitle: parentSpace !== undefined ? `In ${parentSpace.title}` : "Room / Space",
        statusLabel: null,
        isResolved: false,
      },
      tier: match.tier,
      typeOrder: match.typeOrder,
      titleLower: space.title.toLowerCase(),
    });
  }

  for (const contact of Object.values(graph.contacts)) {
    const match = computeMatchTier(queryLower, "contact", contact.name, contact.role_or_trade, [
      contact.notes,
    ]);
    if (match === null) continue;
    candidates.push({
      item: {
        id: contact.id,
        entityType: "contact",
        title: contact.name,
        subtitle: contact.role_or_trade ?? "Contact",
        statusLabel: null,
        isResolved: false,
      },
      tier: match.tier,
      typeOrder: match.typeOrder,
      titleLower: contact.name.toLowerCase(),
    });
  }

  for (const bundle of Object.values(graph.bundles)) {
    const match = computeMatchTier(queryLower, "bundle", bundle.title, null, [
      bundle.description,
      bundle.notes,
    ]);
    if (match === null) continue;
    const count = bundleCounts.get(bundle.id) ?? 0;
    candidates.push({
      item: {
        id: bundle.id,
        entityType: "bundle",
        title: bundle.title,
        subtitle: count === 1 ? "1 linked item" : `${count} linked items`,
        statusLabel: null,
        isResolved: false,
      },
      tier: match.tier,
      typeOrder: match.typeOrder,
      titleLower: bundle.title.toLowerCase(),
    });
  }

  for (const deliverable of Object.values(graph.deliverables)) {
    const match = computeMatchTier(queryLower, "deliverable", deliverable.title, null, [
      deliverable.description,
    ]);
    if (match === null) continue;
    const spaceName = spaceTitles.get(deliverable.id);
    const parts = [PRIORITY_LABELS[deliverable.priority].short];
    if (spaceName !== undefined) parts.push(spaceName);
    candidates.push({
      item: {
        id: deliverable.id,
        entityType: "deliverable",
        title: deliverable.title,
        subtitle: parts.join(" · "),
        statusLabel: deriveBlockableStatusLabel(
          "deliverable",
          deliverable.id,
          deliverable.status,
          "me",
          derived,
        ),
        isResolved: deliverable.status === "done" || deliverable.status === "canceled",
      },
      tier: match.tier,
      typeOrder: match.typeOrder,
      titleLower: deliverable.title.toLowerCase(),
    });
  }

  for (const gate of Object.values(graph.gates)) {
    const match = computeMatchTier(queryLower, "gate", gate.title, null, [gate.description]);
    if (match === null) continue;
    const spaceName = spaceTitles.get(gate.id);
    const parts: string[] = [];
    if (gate.priority !== null) parts.push(PRIORITY_LABELS[gate.priority].short);
    if (gate.unlock_date !== null) parts.push(`Unlocks ${gate.unlock_date}`);
    if (spaceName !== undefined) parts.push(spaceName);
    candidates.push({
      item: {
        id: gate.id,
        entityType: "gate",
        title: gate.title,
        subtitle: parts.length > 0 ? parts.join(" · ") : "Gate",
        statusLabel: deriveBlockableStatusLabel(
          "gate",
          gate.id,
          gate.status,
          gate.ball_in_court,
          derived,
        ),
        isResolved: gate.status === "unlocked",
      },
      tier: match.tier,
      typeOrder: match.typeOrder,
      titleLower: gate.title.toLowerCase(),
    });
  }

  for (const task of Object.values(graph.tasks)) {
    const match = computeMatchTier(queryLower, "task", task.title, null, [task.description]);
    if (match === null) continue;
    const spaceName = spaceTitles.get(task.id);
    const execLabel = EXECUTION_TYPE_LABELS[task.execution_type ?? "tbd"];
    const parts = [PRIORITY_LABELS[task.priority].short, execLabel];
    if (spaceName !== undefined) parts.push(spaceName);
    candidates.push({
      item: {
        id: task.id,
        entityType: "task",
        title: task.title,
        subtitle: parts.join(" · "),
        statusLabel: deriveBlockableStatusLabel(
          "task",
          task.id,
          task.status,
          task.ball_in_court,
          derived,
        ),
        isResolved: task.status === "done" || task.status === "canceled",
      },
      tier: match.tier,
      typeOrder: match.typeOrder,
      titleLower: task.title.toLowerCase(),
    });
  }

  for (const fixture of Object.values(graph.fixtures)) {
    const kindText = fixture.kind.replace(/_/g, " ");
    const match = computeMatchTier(queryLower, "fixture", fixture.title, kindText, [fixture.notes]);
    if (match === null) continue;
    const space = graph.spaces[fixture.space_id];
    const parts = [kindText];
    if (space !== undefined) parts.push(space.title);
    candidates.push({
      item: {
        id: fixture.id,
        entityType: "fixture",
        title: fixture.title,
        subtitle: parts.join(" · "),
        statusLabel: null,
        isResolved: false,
      },
      tier: match.tier,
      typeOrder: match.typeOrder,
      titleLower: fixture.title.toLowerCase(),
    });
  }

  candidates.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.typeOrder !== b.typeOrder) return a.typeOrder - b.typeOrder;
    const titleDiff = compareStringsDeterministic(a.titleLower, b.titleLower);
    if (titleDiff !== 0) return titleDiff;
    return compareStringsDeterministic(a.item.id, b.item.id);
  });

  return candidates.slice(0, MAX_SEARCH_RESULTS).map((candidate) => candidate.item);
}

interface ResolvedSortableItem {
  readonly item: SearchResultItem;
  readonly updatedEpochMs: number;
}

function parseUtcEpoch(timestamp: string): number {
  const parsed = Date.parse(timestamp);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

export function getRecentlyResolvedItems(
  graph: CasaOpsGraph,
  limit: number = DEFAULT_RECENT_LIMIT,
): readonly SearchResultItem[] {
  const spaceTitles = getSpaceTitleMap(graph);
  const resolved: ResolvedSortableItem[] = [];

  for (const task of Object.values(graph.tasks)) {
    if (task.status !== "done" && task.status !== "canceled") continue;
    const spaceName = spaceTitles.get(task.id);
    resolved.push({
      item: {
        id: task.id,
        entityType: "task",
        title: task.title,
        subtitle: spaceName ?? ENTITY_TYPE_LABELS.task,
        statusLabel: task.status === "done" ? "Done" : "Canceled",
        isResolved: true,
      },
      updatedEpochMs: parseUtcEpoch(task.updated_at),
    });
  }

  for (const deliverable of Object.values(graph.deliverables)) {
    if (deliverable.status !== "done" && deliverable.status !== "canceled") continue;
    const spaceName = spaceTitles.get(deliverable.id);
    resolved.push({
      item: {
        id: deliverable.id,
        entityType: "deliverable",
        title: deliverable.title,
        subtitle: spaceName ?? ENTITY_TYPE_LABELS.deliverable,
        statusLabel: deliverable.status === "done" ? "Done" : "Canceled",
        isResolved: true,
      },
      updatedEpochMs: parseUtcEpoch(deliverable.updated_at),
    });
  }

  for (const gate of Object.values(graph.gates)) {
    if (gate.status !== "unlocked") continue;
    const spaceName = spaceTitles.get(gate.id);
    resolved.push({
      item: {
        id: gate.id,
        entityType: "gate",
        title: gate.title,
        subtitle: spaceName ?? ENTITY_TYPE_LABELS.gate,
        statusLabel: "Unlocked",
        isResolved: true,
      },
      updatedEpochMs: parseUtcEpoch(gate.updated_at),
    });
  }

  resolved.sort((a, b) => {
    if (a.updatedEpochMs !== b.updatedEpochMs) {
      return b.updatedEpochMs - a.updatedEpochMs;
    }
    return compareStringsDeterministic(a.item.id, b.item.id);
  });

  return resolved.slice(0, Math.max(0, limit)).map((entry) => entry.item);
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector = [
    "a[href]",
    "button:not([disabled])",
    "input:not([disabled])",
    "textarea:not([disabled])",
    "select:not([disabled])",
    '[tabindex]:not([tabindex="-1"])',
  ].join(",");
  return Array.from(container.querySelectorAll<HTMLElement>(selector));
}

export function QuickSearchModal(): React.JSX.Element | null {
  const {
    quickSearchOpen,
    quickSearchOptions,
    closeQuickSearch,
    graph,
    derived,
    inspectEntity,
    navigateFocusSegment,
    reopenEntity,
  } = useCasaOpsApp();

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const recentSectionRef = useRef<HTMLElement | null>(null);
  const previousActiveRef = useRef<HTMLElement | null>(null);
  const listboxId = useId();

  useEffect(() => {
    if (!quickSearchOpen) {
      return;
    }
    previousActiveRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery("");
    setActiveIndex(0);

    inputRef.current?.focus();
    if (quickSearchOptions.focusRecentlyCompleted) {
      recentSectionRef.current?.scrollIntoView?.({ block: "nearest" });
    }

    return () => {
      const prev = previousActiveRef.current;
      previousActiveRef.current = null;
      if (prev?.isConnected) {
        prev.focus();
      }
    };
  }, [quickSearchOpen, quickSearchOptions.focusRecentlyCompleted]);

  const results = useMemo(() => rankSearchResults(query, graph, derived), [query, graph, derived]);
  const recentlyResolved = useMemo(() => getRecentlyResolvedItems(graph), [graph]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!quickSearchOpen) {
    return null;
  }

  const trimmedQuery = query.trim();
  const hasQuery = trimmedQuery !== "";
  const clampedActiveIndex = results.length > 0 ? Math.min(activeIndex, results.length - 1) : 0;

  const handleSelectEntity = (id: EntityId) => {
    inspectEntity(id);
    closeQuickSearch();
  };

  const handleReopen = async (id: EntityId) => {
    await reopenEntity(id);
    closeQuickSearch();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeQuickSearch();
      return;
    }

    if (event.key === "Tab" && dialogRef.current !== null) {
      const focusable = getFocusableElements(dialogRef.current);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
      return;
    }

    if (!hasQuery || results.length === 0) {
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % results.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + results.length) % results.length);
    } else if (event.key === "Enter" && document.activeElement === inputRef.current) {
      const selected = results[clampedActiveIndex];
      if (selected !== undefined) {
        event.preventDefault();
        handleSelectEntity(selected.id);
      }
    }
  };

  const activeOptionId =
    hasQuery && results[clampedActiveIndex] !== undefined
      ? `${listboxId}-option-${results[clampedActiveIndex].id}`
      : undefined;

  return (
    <div className={styles.backdrop}>
      <button
        type="button"
        className={styles.backdropButton}
        aria-label="Close Quick Search backdrop"
        tabIndex={-1}
        onClick={closeQuickSearch}
      />
      <div
        ref={dialogRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label="Quick Search"
        onKeyDown={handleKeyDown}
      >
        <div className={styles.searchBar}>
          <Search size={18} aria-hidden="true" className={styles.searchIcon} />
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-label="Search CasaOps"
            aria-expanded={hasQuery}
            aria-controls={hasQuery ? listboxId : undefined}
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            className={styles.input}
            placeholder="Search rooms, tasks, gates, combos, or contacts…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button
            type="button"
            className={styles.closeButton}
            aria-label="Close Quick Search"
            onClick={closeQuickSearch}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className={styles.body}>
          {!hasQuery ? (
            <>
              <section aria-label="Quick segment shortcuts">
                <h2 className={styles.sectionTitle}>Jump to Focus</h2>
                <div className={styles.shortcutRow}>
                  <button
                    type="button"
                    className={styles.shortcutButton}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => {
                      navigateFocusSegment("do-now");
                      closeQuickSearch();
                    }}
                  >
                    <span>Go to Do Now</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={styles.shortcutButton}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => {
                      navigateFocusSegment("waiting");
                      closeQuickSearch();
                    }}
                  >
                    <span>Go to Waiting</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={styles.shortcutButton}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => {
                      navigateFocusSegment("blocked");
                      closeQuickSearch();
                    }}
                  >
                    <span>Go to Blocked &amp; Parked</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </button>
                </div>
              </section>

              {recentlyResolved.length > 0 ? (
                <section ref={recentSectionRef} aria-label="Recently Completed and Canceled">
                  <h2 className={styles.sectionTitle}>Recently Completed &amp; Canceled</h2>
                  <ul className={styles.resultList}>
                    {recentlyResolved.map((item) => (
                      <li key={item.id} className={styles.resultItem}>
                        <button
                          type="button"
                          className={styles.resultMainButton}
                          onPointerDown={(event) => event.preventDefault()}
                          onClick={() => handleSelectEntity(item.id)}
                        >
                          <span className={styles.resultText}>
                            <span className={styles.resultTitle}>{item.title}</span>
                            <span className={styles.resultSubtitle}>{item.subtitle}</span>
                          </span>
                          <span className={styles.badges}>
                            <span className={styles.typeBadge}>
                              {ENTITY_TYPE_LABELS[item.entityType]}
                            </span>
                            {item.statusLabel !== null ? (
                              <span className={`${styles.statusPill} ${styles.statusPillResolved}`}>
                                {item.statusLabel}
                              </span>
                            ) : null}
                          </span>
                        </button>
                        <button
                          type="button"
                          className={styles.reopenButton}
                          aria-label={`Reopen ${item.title}`}
                          onPointerDown={(event) => event.preventDefault()}
                          onClick={() => {
                            void handleReopen(item.id);
                          }}
                        >
                          <RotateCcw size={14} aria-hidden="true" />
                          <span>Reopen</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              <p className={styles.hint}>
                Type to search rooms, tasks, deliverables, gates, vendor combos, or contacts
              </p>
            </>
          ) : results.length === 0 ? (
            <div className={styles.emptyState}>No matching items found</div>
          ) : (
            <div
              id={listboxId}
              role="listbox"
              aria-label="Search results"
              className={styles.resultList}
            >
              {results.map((item, index) => {
                const isActive = index === clampedActiveIndex;
                return (
                  <div
                    key={item.id}
                    id={`${listboxId}-option-${item.id}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={isActive}
                    className={`${styles.resultItem} ${isActive ? styles.resultItemActive : ""}`}
                    onMouseEnter={() => setActiveIndex(index)}
                  >
                    <button
                      type="button"
                      className={styles.resultMainButton}
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => handleSelectEntity(item.id)}
                    >
                      <span className={styles.resultText}>
                        <span className={styles.resultTitle}>{item.title}</span>
                        <span className={styles.resultSubtitle}>{item.subtitle}</span>
                      </span>
                      <span className={styles.badges}>
                        <span className={styles.typeBadge}>
                          {ENTITY_TYPE_LABELS[item.entityType]}
                        </span>
                        {item.statusLabel !== null ? (
                          <span
                            className={`${styles.statusPill} ${
                              item.isResolved ? styles.statusPillResolved : ""
                            }`}
                          >
                            {item.statusLabel}
                          </span>
                        ) : null}
                      </span>
                    </button>
                    {item.isResolved ? (
                      <button
                        type="button"
                        className={styles.reopenButton}
                        aria-label={`Reopen ${item.title}`}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => {
                          void handleReopen(item.id);
                        }}
                      >
                        <RotateCcw size={14} aria-hidden="true" />
                        <span>Reopen</span>
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

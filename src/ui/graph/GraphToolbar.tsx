import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CasaOpsGraph, DerivedGraphState, EntityId, EntityType } from "../../domain";
import styles from "./GraphCanvas.module.css";
import type {
  BottleneckItem,
  FocusHighlight,
  GraphFilterState,
  GraphProjectionResult,
} from "./types";

export interface GraphToolbarProps {
  readonly graph: CasaOpsGraph;
  readonly derived: DerivedGraphState;
  readonly projection: GraphProjectionResult;
  readonly focusHighlight: FocusHighlight | null;
  readonly filters: GraphFilterState;
  readonly bottlenecksAll: readonly BottleneckItem[];
  readonly bottlenecksMine: readonly BottleneckItem[];
  readonly pinnedCompletedId: EntityId | null;
  readonly onUpdateFilters: (updater: (prev: GraphFilterState) => GraphFilterState) => void;
  readonly onClearScopeFilters: () => void;
  readonly onFilterToGroup: (groupId: EntityId) => void;
  readonly onSelectFocus: (entityId: EntityId) => void;
  readonly onClearFocus: () => void;
  readonly onFitFocus: () => void;
  readonly onJumpToShelf: () => void;
  readonly onInspectEntity: (entityId: EntityId) => void;
  readonly onSwitchToChain: () => void;
  readonly onUndoPinned: () => void;
  readonly onShowResolved: () => void;
}

type PopoverKind = "space" | "bundle" | "gate" | "contact" | "bottlenecks" | "display" | null;

interface FocusOption {
  readonly id: EntityId;
  readonly label: string;
  readonly entityType: EntityType;
}

interface IndentedSpaceOption {
  readonly id: EntityId;
  readonly title: string;
  readonly depth: number;
}

function compareStrings(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

function toggleId(ids: readonly EntityId[], id: EntityId): readonly EntityId[] {
  if (ids.includes(id)) {
    return ids.filter((item) => item !== id);
  }
  return [...ids, id];
}

export function buildIndentedSpaceOptions(graph: CasaOpsGraph): readonly IndentedSpaceOption[] {
  const spaces = Object.values(graph.spaces);
  const childrenByParent = new Map<EntityId | null, typeof spaces>();

  for (const space of spaces) {
    const parentKey =
      space.parent_id !== null && Object.hasOwn(graph.spaces, space.parent_id)
        ? space.parent_id
        : null;
    const bucket = childrenByParent.get(parentKey);
    if (bucket !== undefined) {
      bucket.push(space);
    } else {
      childrenByParent.set(parentKey, [space]);
    }
  }

  for (const bucket of childrenByParent.values()) {
    bucket.sort(
      (a, b) =>
        compareStrings(a.title.toLowerCase(), b.title.toLowerCase()) || compareStrings(a.id, b.id),
    );
  }

  const result: IndentedSpaceOption[] = [];
  const visited = new Set<EntityId>();

  const walk = (parentId: EntityId | null, depth: number): void => {
    for (const space of childrenByParent.get(parentId) ?? []) {
      if (visited.has(space.id)) {
        continue;
      }
      visited.add(space.id);
      result.push({ id: space.id, title: space.title, depth });
      walk(space.id, depth + 1);
    }
  };

  walk(null, 0);
  for (const space of spaces) {
    if (!visited.has(space.id)) {
      visited.add(space.id);
      result.push({ id: space.id, title: space.title, depth: 0 });
    }
  }
  return result;
}

function buildSingleFocusSummary(
  focusHighlight: FocusHighlight,
  projection: GraphProjectionResult,
): string {
  const focusedNode = projection.nodesById.get(focusHighlight.focusId);
  const blockerCount = focusHighlight.upstreamRootIds.length;
  let blockerPart: string;
  if (focusedNode?.visualState === "upcoming_date") {
    blockerPart =
      focusedNode.waitDateLabel !== null && !focusedNode.statusLabel.startsWith("Wait date")
        ? `Wait date · ${focusedNode.waitDateLabel}`
        : focusedNode.statusLabel;
  } else if (blockerCount === 0) {
    blockerPart = focusedNode?.visualState === "blocked" ? focusedNode.statusLabel : "Not blocked";
  } else {
    blockerPart = `${blockerCount} root blocker${blockerCount === 1 ? "" : "s"}`;
  }

  const imm =
    focusedNode !== undefined
      ? focusedNode.blastRadius.immediately_unblocks_ids.length
      : focusHighlight.downstreamImmediateIds.length;
  const part =
    focusedNode !== undefined
      ? focusedNode.blastRadius.partially_unblocks_ids.length
      : focusHighlight.downstreamPartialIds.length;
  const total = focusedNode !== undefined ? focusedNode.blastRadius.total : imm + part;

  let impactPart: string;
  if (imm > 0) {
    impactPart =
      part > 0
        ? `Unblocks ${imm} right away · Helps move ${part} others (${total} total)`
        : `Unblocks ${imm} right away · ${total} total`;
  } else if (total > 0) {
    impactPart = `Helps move ${total} downstream`;
  } else {
    impactPart = "0 downstream";
  }

  const hiddenSuffix =
    focusedNode !== undefined && focusedNode.hiddenDownstreamCount > 0
      ? ` (+${focusedNode.hiddenDownstreamCount} outside filter)`
      : "";

  return `${blockerPart} · ${impactPart}${hiddenSuffix}`;
}

export function GraphToolbar({
  graph,
  projection,
  focusHighlight,
  filters,
  bottlenecksAll,
  bottlenecksMine,
  pinnedCompletedId,
  onUpdateFilters,
  onClearScopeFilters,
  onFilterToGroup,
  onSelectFocus,
  onClearFocus,
  onFitFocus,
  onJumpToShelf,
  onInspectEntity,
  onSwitchToChain,
  onUndoPinned,
  onShowResolved,
}: GraphToolbarProps): React.JSX.Element {
  const [openPopover, setOpenPopover] = useState<PopoverKind>(null);
  const [bottleneckTab, setBottleneckTab] = useState<"all" | "mine">("all");
  const [focusQuery, setFocusQuery] = useState("");
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  // Capture-phase Escape closes active toolbar popover or focus picker before canvas handles Escape
  useEffect(() => {
    const handleCaptureKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") {
        return;
      }
      if (openPopover !== null || isPickerOpen) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setOpenPopover(null);
        setIsPickerOpen(false);
      }
    };

    window.addEventListener("keydown", handleCaptureKeyDown, true);
    return () => window.removeEventListener("keydown", handleCaptureKeyDown, true);
  }, [openPopover, isPickerOpen]);

  // Close open popover on outside pointerdown
  useEffect(() => {
    if (openPopover === null && !isPickerOpen) {
      return;
    }
    const handlePointerDown = (event: MouseEvent): void => {
      if (wrapperRef.current !== null && !wrapperRef.current.contains(event.target as Node)) {
        setOpenPopover(null);
        setIsPickerOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [openPopover, isPickerOpen]);

  const spaceOptions = useMemo(() => buildIndentedSpaceOptions(graph), [graph]);

  const bundleOptions = useMemo(
    () =>
      Object.values(graph.bundles).sort(
        (a, b) =>
          compareStrings(a.title.toLowerCase(), b.title.toLowerCase()) ||
          compareStrings(a.id, b.id),
      ),
    [graph.bundles],
  );

  const gateOptions = useMemo(
    () =>
      Object.values(graph.gates).sort(
        (a, b) =>
          compareStrings(a.title.toLowerCase(), b.title.toLowerCase()) ||
          compareStrings(a.id, b.id),
      ),
    [graph.gates],
  );

  const contactOptions = useMemo(
    () =>
      Object.values(graph.contacts).sort(
        (a, b) =>
          compareStrings(a.name.toLowerCase(), b.name.toLowerCase()) || compareStrings(a.id, b.id),
      ),
    [graph.contacts],
  );

  const focusOptions = useMemo<readonly FocusOption[]>(() => {
    const items: FocusOption[] = [
      ...Object.values(graph.gates).map((g) => ({
        id: g.id,
        label: g.title,
        entityType: "gate" as const,
      })),
      ...Object.values(graph.deliverables).map((d) => ({
        id: d.id,
        label: d.title,
        entityType: "deliverable" as const,
      })),
      ...Object.values(graph.tasks).map((t) => ({
        id: t.id,
        label: t.title,
        entityType: "task" as const,
      })),
      ...Object.values(graph.spaces).map((s) => ({
        id: s.id,
        label: s.title,
        entityType: "space" as const,
      })),
      ...Object.values(graph.bundles).map((b) => ({
        id: b.id,
        label: b.title,
        entityType: "bundle" as const,
      })),
      ...Object.values(graph.contacts).map((c) => ({
        id: c.id,
        label: c.name,
        entityType: "contact" as const,
      })),
    ];
    items.sort(
      (a, b) =>
        compareStrings(a.label.toLowerCase(), b.label.toLowerCase()) || compareStrings(a.id, b.id),
    );
    return items;
  }, [graph]);

  const filteredFocusOptions = useMemo(() => {
    const query = focusQuery.trim().toLowerCase();
    if (query.length === 0) {
      return focusOptions.slice(0, 12);
    }
    return focusOptions
      .filter((opt) => opt.label.toLowerCase().includes(query) || opt.entityType.includes(query))
      .slice(0, 12);
  }, [focusOptions, focusQuery]);

  const activeBottlenecks = bottleneckTab === "all" ? bottlenecksAll : bottlenecksMine;
  const standaloneTotalCount =
    projection.standaloneNodeIds.length + projection.counts.hiddenStandaloneCount;
  const isStandaloneShown =
    filters.showStandalone === true ||
    (filters.showStandalone === null &&
      projection.counts.hiddenStandaloneCount === 0 &&
      projection.standaloneNodeIds.length > 0);
  const canJumpToShelf =
    projection.standaloneNodeIds.length > 0 && projection.connectedNodeIds.length > 0;

  const togglePopover = (kind: Exclude<PopoverKind, null>): void => {
    setIsPickerOpen(false);
    setOpenPopover((prev) => (prev === kind ? null : kind));
  };

  return (
    <div ref={wrapperRef} className={styles.toolbarWrapper}>
      <div className={styles.toolbarRow} role="toolbar" aria-label="Graph controls">
        {/* 1. Quick Focus Picker */}
        <div className={styles.focusPickerWrap}>
          <input
            type="text"
            role="combobox"
            aria-label="Focus on item or group"
            aria-expanded={isPickerOpen}
            aria-controls="graph-focus-picker-list"
            placeholder="Focus on…"
            className={styles.focusPickerInput}
            value={focusQuery}
            onFocus={() => {
              setOpenPopover(null);
              setIsPickerOpen(true);
            }}
            onChange={(event) => {
              setFocusQuery(event.target.value);
              setIsPickerOpen(true);
            }}
          />
          {isPickerOpen && (
            <div id="graph-focus-picker-list" role="listbox" className={styles.focusPickerList}>
              {filteredFocusOptions.length === 0 ? (
                <div className={styles.focusPickerOption}>No matching items</div>
              ) : (
                filteredFocusOptions.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="option"
                    aria-selected={focusHighlight?.focusId === option.id}
                    className={styles.focusPickerOption}
                    onClick={() => {
                      onSelectFocus(option.id);
                      setFocusQuery("");
                      setIsPickerOpen(false);
                    }}
                  >
                    <span>{option.label}</span>
                    <span className={styles.focusPickerType}>{option.entityType}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* 2. Scope Filter Popovers */}
        <div className={styles.toolbarGroup}>
          <button
            type="button"
            className={`${styles.toolbarBtn} ${filters.spaceIds.length > 0 ? styles.toolbarBtnActive : ""}`}
            aria-expanded={openPopover === "space"}
            onClick={() => togglePopover("space")}
          >
            Space{filters.spaceIds.length > 0 ? ` (${filters.spaceIds.length})` : ""}
          </button>
          {openPopover === "space" && (
            <section className={styles.popover} aria-label="Space filter">
              <div className={styles.popoverHeader}>Filter by Space</div>
              <div className={styles.checkboxList}>
                {spaceOptions.map((space) => (
                  <label
                    key={space.id}
                    className={styles.checkboxItem}
                    style={{ paddingLeft: `${space.depth * 14}px` }}
                  >
                    <input
                      type="checkbox"
                      checked={filters.spaceIds.includes(space.id)}
                      onChange={() =>
                        onUpdateFilters((prev) => ({
                          ...prev,
                          spaceIds: toggleId(prev.spaceIds, space.id),
                        }))
                      }
                    />
                    <span>{space.title}</span>
                  </label>
                ))}
              </div>
            </section>
          )}
        </div>

        <div className={styles.toolbarGroup}>
          <button
            type="button"
            className={`${styles.toolbarBtn} ${filters.bundleIds.length > 0 ? styles.toolbarBtnActive : ""}`}
            aria-expanded={openPopover === "bundle"}
            onClick={() => togglePopover("bundle")}
          >
            Bundle{filters.bundleIds.length > 0 ? ` (${filters.bundleIds.length})` : ""}
          </button>
          {openPopover === "bundle" && (
            <section className={styles.popover} aria-label="Bundle filter">
              <div className={styles.popoverHeader}>Filter by Bundle</div>
              <div className={styles.checkboxList}>
                {bundleOptions.map((bundle) => (
                  <label key={bundle.id} className={styles.checkboxItem}>
                    <input
                      type="checkbox"
                      checked={filters.bundleIds.includes(bundle.id)}
                      onChange={() =>
                        onUpdateFilters((prev) => ({
                          ...prev,
                          bundleIds: toggleId(prev.bundleIds, bundle.id),
                        }))
                      }
                    />
                    <span>{bundle.title}</span>
                  </label>
                ))}
              </div>
            </section>
          )}
        </div>

        <div className={styles.toolbarGroup}>
          <button
            type="button"
            className={`${styles.toolbarBtn} ${filters.gateIds.length > 0 ? styles.toolbarBtnActive : ""}`}
            aria-expanded={openPopover === "gate"}
            onClick={() => togglePopover("gate")}
          >
            Gate{filters.gateIds.length > 0 ? ` (${filters.gateIds.length})` : ""}
          </button>
          {openPopover === "gate" && (
            <section className={styles.popover} aria-label="Gate filter">
              <div className={styles.popoverHeader}>Filter by Gate</div>
              <div className={styles.checkboxList}>
                {gateOptions.map((gate) => (
                  <label key={gate.id} className={styles.checkboxItem}>
                    <input
                      type="checkbox"
                      checked={filters.gateIds.includes(gate.id)}
                      onChange={() =>
                        onUpdateFilters((prev) => ({
                          ...prev,
                          gateIds: toggleId(prev.gateIds, gate.id),
                        }))
                      }
                    />
                    <span>{gate.title}</span>
                  </label>
                ))}
              </div>
            </section>
          )}
        </div>

        <div className={styles.toolbarGroup}>
          <button
            type="button"
            className={`${styles.toolbarBtn} ${filters.contactIds.length > 0 ? styles.toolbarBtnActive : ""}`}
            aria-expanded={openPopover === "contact"}
            onClick={() => togglePopover("contact")}
          >
            Contact{filters.contactIds.length > 0 ? ` (${filters.contactIds.length})` : ""}
          </button>
          {openPopover === "contact" && (
            <section className={styles.popover} aria-label="Contact filter">
              <div className={styles.popoverHeader}>Filter by Contact</div>
              <div className={styles.checkboxList}>
                {contactOptions.map((contact) => (
                  <label key={contact.id} className={styles.checkboxItem}>
                    <input
                      type="checkbox"
                      checked={filters.contactIds.includes(contact.id)}
                      onChange={() =>
                        onUpdateFilters((prev) => ({
                          ...prev,
                          contactIds: toggleId(prev.contactIds, contact.id),
                        }))
                      }
                    />
                    <span>{contact.name}</span>
                  </label>
                ))}
              </div>
            </section>
          )}
        </div>

        {projection.counts.activeScopeFilterCount > 0 && (
          <button type="button" className={styles.toolbarChip} onClick={onClearScopeFilters}>
            Clear filters
          </button>
        )}

        {/* 3. Leverage Controls (side-by-side) */}
        <div className={styles.toolbarGroup}>
          <button
            type="button"
            className={`${styles.toolbarBtn} ${filters.highlightBottlenecks ? styles.toolbarBtnActive : ""}`}
            aria-pressed={filters.highlightBottlenecks}
            title="Highlight bottlenecks (B)"
            onClick={() =>
              onUpdateFilters((prev) => ({
                ...prev,
                highlightBottlenecks: !prev.highlightBottlenecks,
              }))
            }
          >
            Bottlenecks
          </button>

          <button
            type="button"
            className={styles.toolbarBtn}
            aria-expanded={openPopover === "bottlenecks"}
            onClick={() => togglePopover("bottlenecks")}
          >
            Top Bottlenecks ({bottlenecksAll.length})
          </button>

          {openPopover === "bottlenecks" && (
            <section className={styles.popover} aria-label="Top Bottlenecks">
              <div className={styles.popoverHeader}>Top Bottlenecks</div>
              <fieldset className={styles.pillToggleGroup} aria-label="Bottleneck scope">
                <button
                  type="button"
                  className={`${styles.pillToggleBtn} ${bottleneckTab === "all" ? styles.pillToggleBtnActive : ""}`}
                  aria-pressed={bottleneckTab === "all"}
                  onClick={() => setBottleneckTab("all")}
                >
                  All
                </button>
                <button
                  type="button"
                  className={`${styles.pillToggleBtn} ${bottleneckTab === "mine" ? styles.pillToggleBtnActive : ""}`}
                  aria-pressed={bottleneckTab === "mine"}
                  onClick={() => setBottleneckTab("mine")}
                >
                  Needs my action
                </button>
              </fieldset>
              <div className={styles.bottleneckList}>
                {activeBottlenecks.length === 0 ? (
                  <div className={styles.focusBarSummary}>No bottlenecks match this filter.</div>
                ) : (
                  activeBottlenecks.slice(0, 5).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={styles.bottleneckRow}
                      onClick={() => {
                        onSelectFocus(item.id);
                        setOpenPopover(null);
                      }}
                    >
                      <span className={styles.bottleneckRowTitle}>{item.title}</span>
                      <span className={styles.bottleneckRowMeta}>
                        <span className={styles.metaChip}>{item.statusLabel}</span>
                        <span
                          className={
                            item.impactBadgeKind === "unlocks"
                              ? styles.impactBadgeUnlocks
                              : styles.impactBadgeHelps
                          }
                        >
                          {item.impactBadgeKind === "unlocks"
                            ? `Unlocks ${item.totalBlastRadius}`
                            : `Helps move ${item.totalBlastRadius}`}
                        </span>
                      </span>
                    </button>
                  ))
                )}
              </div>
            </section>
          )}
        </div>

        <div className={styles.toolbarSpacer} />

        {/* 4. Display Popover & Orientation Counter */}
        <span className={styles.toolbarCounter}>
          Showing {projection.counts.visibleCount} of {projection.counts.totalBlockableCount}
        </span>

        {projection.counts.hiddenStandaloneCount > 0 && (
          <button
            type="button"
            className={styles.toolbarChip}
            onClick={() => onUpdateFilters((prev) => ({ ...prev, showStandalone: true }))}
          >
            {projection.counts.hiddenStandaloneCount} standalone hidden · Show
          </button>
        )}

        {canJumpToShelf && (
          <button type="button" className={styles.toolbarChip} onClick={onJumpToShelf}>
            Jump to shelf ({projection.standaloneNodeIds.length})
          </button>
        )}

        <div className={styles.toolbarGroup}>
          <button
            type="button"
            className={styles.toolbarBtn}
            aria-expanded={openPopover === "display"}
            onClick={() => togglePopover("display")}
          >
            Display
          </button>
          {openPopover === "display" && (
            <section
              className={`${styles.popover} ${styles.popoverRight}`}
              aria-label="Display options"
            >
              <div className={styles.popoverHeader}>Display Options</div>
              <div className={styles.checkboxList}>
                <label className={styles.checkboxItem}>
                  <input
                    type="checkbox"
                    checked={filters.showDeferred}
                    onChange={() =>
                      onUpdateFilters((prev) => ({ ...prev, showDeferred: !prev.showDeferred }))
                    }
                  />
                  <span>
                    Show Paused
                    {projection.counts.hiddenDeferredCount > 0
                      ? ` (${projection.counts.hiddenDeferredCount})`
                      : ""}
                  </span>
                </label>

                <label className={styles.checkboxItem}>
                  <input
                    type="checkbox"
                    checked={filters.showResolved}
                    onChange={() =>
                      onUpdateFilters((prev) => ({ ...prev, showResolved: !prev.showResolved }))
                    }
                  />
                  <span>
                    Show Resolved
                    {projection.counts.hiddenResolvedCount > 0
                      ? ` (${projection.counts.hiddenResolvedCount})`
                      : ""}
                  </span>
                </label>

                <label className={styles.checkboxItem}>
                  <input
                    type="checkbox"
                    checked={isStandaloneShown}
                    onChange={() =>
                      onUpdateFilters((prev) => ({
                        ...prev,
                        showStandalone: !isStandaloneShown,
                      }))
                    }
                  />
                  <span>Show Standalone ({standaloneTotalCount})</span>
                </label>

                {canJumpToShelf && (
                  <button
                    type="button"
                    className={styles.toolbarChip}
                    onClick={() => {
                      onJumpToShelf();
                      setOpenPopover(null);
                    }}
                  >
                    Jump to shelf ({projection.standaloneNodeIds.length})
                  </button>
                )}
              </div>
            </section>
          )}
        </div>

        {/* 5. Mode Switcher */}
        <button type="button" className={styles.toolbarBtn} onClick={onSwitchToChain}>
          Chain View
        </button>
      </div>

      {/* Focus Mode Context Bar */}
      {focusHighlight !== null && (
        <section className={styles.focusBar} aria-label="Focus context bar">
          <span className={styles.focusBarBadge}>{focusHighlight.focusEntityType}</span>
          <span className={styles.focusBarTitle}>{focusHighlight.focusTitle}</span>

          {focusHighlight.focusKind === "single" ? (
            <>
              <span className={styles.focusBarSummary}>
                {buildSingleFocusSummary(focusHighlight, projection)}
              </span>
              {pinnedCompletedId === focusHighlight.focusId && (
                <span className={styles.focusBarPinned}>
                  <span>Completed — pinned</span>
                  <button type="button" className={styles.toolbarChip} onClick={onUndoPinned}>
                    Undo
                  </button>
                  <button type="button" className={styles.toolbarChip} onClick={onShowResolved}>
                    Show resolved
                  </button>
                </span>
              )}
              <div className={styles.focusBarActions}>
                <button type="button" className={styles.toolbarChip} onClick={onFitFocus}>
                  Fit Focus
                </button>
                <button
                  type="button"
                  className={styles.toolbarChip}
                  onClick={() => onInspectEntity(focusHighlight.focusId)}
                >
                  Details &amp; Links
                </button>
                <button type="button" className={styles.toolbarChip} onClick={onClearFocus}>
                  Exit Focus (Esc)
                </button>
              </div>
            </>
          ) : (
            <>
              <span className={styles.focusBarSummary}>
                {focusHighlight.memberIds.length} items · {focusHighlight.externalBlockerCount}{" "}
                external blocker{focusHighlight.externalBlockerCount === 1 ? "" : "s"} · unlocks{" "}
                {focusHighlight.externalDownstreamCount} outside
              </span>
              {projection.scopeFilterWidenedForGroup !== null &&
                projection.scopeFilterWidenedForGroup.groupId === focusHighlight.focusId && (
                  <span className={styles.focusBarWidened}>
                    <span>
                      Widened filter for {projection.scopeFilterWidenedForGroup.groupTitle}
                    </span>
                    <button
                      type="button"
                      className={styles.toolbarChip}
                      onClick={onClearScopeFilters}
                    >
                      Clear filter
                    </button>
                  </span>
                )}
              <div className={styles.focusBarActions}>
                <button
                  type="button"
                  className={styles.toolbarChip}
                  onClick={() => onFilterToGroup(focusHighlight.focusId)}
                >
                  Filter to this
                </button>
                <button
                  type="button"
                  className={styles.toolbarChip}
                  onClick={() => onInspectEntity(focusHighlight.focusId)}
                >
                  Details &amp; Links
                </button>
                <button type="button" className={styles.toolbarChip} onClick={onFitFocus}>
                  Fit Focus
                </button>
                <button type="button" className={styles.toolbarChip} onClick={onClearFocus}>
                  Exit Focus (Esc)
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}

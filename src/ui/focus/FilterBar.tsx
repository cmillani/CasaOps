import type React from "react";
import { useEffect, useRef, useState } from "react";
import {
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  getOwnRecordValue,
  type Priority,
} from "../../domain";
import { EXECUTION_TYPE_LABELS, PRIORITY_LABELS } from "../format/labels";
import type { FocusSegment } from "../routing/hashRouter";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import styles from "./FilterBar.module.css";
import {
  buildSpaceTreeOptions,
  clearBlockedFilters,
  clearDoNowFilters,
  clearWaitingFilters,
  countActiveFilters,
  type ExecutionTypeFilterValue,
  type RootBlockerCategoryFilter,
} from "./filters";

export interface FilterBarProps {
  readonly segment: FocusSegment;
  readonly matchCount: number;
  readonly totalCount: number;
}

const EXECUTION_TYPE_OPTIONS: readonly ExecutionTypeFilterValue[] = [
  "diy",
  "outreach",
  "purchase",
  "vendor",
  "coordination",
  "discovery",
  "tbd",
];

const PRIORITY_OPTIONS: readonly Priority[] = ["P0", "P1", "P2", "P3"];

const BLOCKER_CATEGORY_OPTIONS: readonly {
  readonly value: RootBlockerCategoryFilter;
  readonly label: string;
}[] = [
  { value: "external", label: "External" },
  { value: "internal", label: "Your turn" },
  { value: "deferred", label: "Paused" },
  { value: "date", label: "Wait date" },
];

type DesktopDropdownKey = "space" | "bundle" | "contact" | "priority" | null;

function toggleInArray<T extends string>(list: readonly T[], value: T): readonly T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

export function FilterBar({ segment, matchCount }: FilterBarProps): React.JSX.Element {
  const { graph, derived, focusSession, updateFocusSession } = useCasaOpsApp();
  const isDesktop = useIsDesktop();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [openDropdown, setOpenDropdown] = useState<DesktopDropdownKey>(null);
  const desktopToolbarRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (openDropdown === null) {
      return undefined;
    }
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (
        desktopToolbarRef.current !== null &&
        target instanceof Node &&
        !desktopToolbarRef.current.contains(target)
      ) {
        setOpenDropdown(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenDropdown(null);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [openDropdown]);

  useEffect(() => {
    if (!sheetOpen) {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSheetOpen(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [sheetOpen]);

  const segmentFilter =
    segment === "do-now"
      ? focusSession.doNow
      : segment === "waiting"
        ? focusSession.waiting
        : focusSession.blocked;

  const activeCount = countActiveFilters(segmentFilter);

  const spaceOptions = buildSpaceTreeOptions(graph);
  const bundleOptions = Object.values(graph.bundles).sort((a, b) => {
    const cmp = compareStringsDeterministic(a.title, b.title);
    return cmp !== 0 ? cmp : compareIds(a.id, b.id);
  });
  const contactOptions = Object.values(graph.contacts).sort((a, b) => {
    const cmp = compareStringsDeterministic(a.name, b.name);
    return cmp !== 0 ? cmp : compareIds(a.id, b.id);
  });

  // Top active contacts present in Waiting (up to 4) for Waiting mobile quick chips
  const waitingTopContactIds: EntityId[] = [];
  if (segment === "waiting") {
    const seen = new Set<EntityId>();
    for (const id of derived.queues.waiting_on_third_parties) {
      if (waitingTopContactIds.length >= 4) {
        break;
      }
      const fallback = getOwnRecordValue(derived.task_contact_fallbacks, id);
      if (fallback !== undefined) {
        const ids =
          fallback.kind === "inherited_single_candidate"
            ? [fallback.contact_id]
            : fallback.kind === "none"
              ? []
              : fallback.contact_ids;
        for (const cId of ids) {
          if (!seen.has(cId) && getOwnRecordValue(graph.contacts, cId) !== undefined) {
            seen.add(cId);
            waitingTopContactIds.push(cId);
            if (waitingTopContactIds.length >= 4) {
              break;
            }
          }
        }
      } else {
        for (const edge of graph.edges.has_contact) {
          if (
            edge.entity_id === id &&
            edge.role !== "rejected" &&
            !seen.has(edge.contact_id) &&
            getOwnRecordValue(graph.contacts, edge.contact_id) !== undefined
          ) {
            seen.add(edge.contact_id);
            waitingTopContactIds.push(edge.contact_id);
            if (waitingTopContactIds.length >= 4) {
              break;
            }
          }
        }
      }
    }
  }

  const handleClearAll = () => {
    updateFocusSession((prev) => {
      if (segment === "do-now") {
        return { ...prev, doNow: clearDoNowFilters(prev.doNow) };
      }
      if (segment === "waiting") {
        return { ...prev, waiting: clearWaitingFilters() };
      }
      return { ...prev, blocked: clearBlockedFilters() };
    });
  };

  const toggleCommonField = (field: "spaceIds" | "bundleIds" | "contactIds", id: EntityId) => {
    updateFocusSession((prev) => {
      if (segment === "do-now") {
        return {
          ...prev,
          doNow: { ...prev.doNow, [field]: toggleInArray(prev.doNow[field], id) },
        };
      }
      if (segment === "waiting") {
        return {
          ...prev,
          waiting: { ...prev.waiting, [field]: toggleInArray(prev.waiting[field], id) },
        };
      }
      return {
        ...prev,
        blocked: { ...prev.blocked, [field]: toggleInArray(prev.blocked[field], id) },
      };
    });
  };

  const togglePriority = (priority: Priority) => {
    updateFocusSession((prev) => {
      if (segment === "do-now") {
        return {
          ...prev,
          doNow: { ...prev.doNow, priorities: toggleInArray(prev.doNow.priorities, priority) },
        };
      }
      if (segment === "waiting") {
        return {
          ...prev,
          waiting: {
            ...prev.waiting,
            priorities: toggleInArray(prev.waiting.priorities, priority),
          },
        };
      }
      return {
        ...prev,
        blocked: {
          ...prev.blocked,
          priorities: toggleInArray(prev.blocked.priorities, priority),
        },
      };
    });
  };

  const toggleExecutionType = (value: ExecutionTypeFilterValue) => {
    updateFocusSession((prev) => ({
      ...prev,
      doNow: {
        ...prev.doNow,
        executionTypes: toggleInArray(prev.doNow.executionTypes, value),
      },
    }));
  };

  const toggleHighImpact = () => {
    updateFocusSession((prev) => ({
      ...prev,
      doNow: {
        ...prev.doNow,
        highImpactOnly: !prev.doNow.highImpactOnly,
      },
    }));
  };

  const toggleHideDateOnly = () => {
    updateFocusSession((prev) => ({
      ...prev,
      blocked: {
        ...prev.blocked,
        hideDateOnlyWaits: !prev.blocked.hideDateOnlyWaits,
      },
    }));
  };

  const toggleBlockerCategory = (value: RootBlockerCategoryFilter) => {
    updateFocusSession((prev) => ({
      ...prev,
      blocked: {
        ...prev.blocked,
        rootBlockerCategories: toggleInArray(prev.blocked.rootBlockerCategories, value),
      },
    }));
  };

  const renderQuickChips = () => {
    if (segment === "do-now") {
      return (
        <>
          <button
            type="button"
            className={`${styles.chipButton} ${focusSession.doNow.highImpactOnly ? (styles.chipActive ?? "") : ""}`}
            aria-pressed={focusSession.doNow.highImpactOnly}
            onClick={toggleHighImpact}
          >
            Unlocks 2+
          </button>
          {EXECUTION_TYPE_OPTIONS.map((execType) => {
            const active = focusSession.doNow.executionTypes.includes(execType);
            return (
              <button
                key={execType}
                type="button"
                className={`${styles.chipButton} ${active ? (styles.chipActive ?? "") : ""}`}
                aria-pressed={active}
                onClick={() => toggleExecutionType(execType)}
              >
                {EXECUTION_TYPE_LABELS[execType]}
              </button>
            );
          })}
        </>
      );
    }

    if (segment === "waiting") {
      return waitingTopContactIds.map((contactId) => {
        const contact = getOwnRecordValue(graph.contacts, contactId);
        if (contact === undefined) {
          return null;
        }
        const active = focusSession.waiting.contactIds.includes(contactId);
        return (
          <button
            key={contactId}
            type="button"
            className={`${styles.chipButton} ${active ? (styles.chipActive ?? "") : ""}`}
            aria-pressed={active}
            onClick={() => toggleCommonField("contactIds", contactId)}
          >
            {contact.name}
          </button>
        );
      });
    }

    return (
      <>
        <button
          type="button"
          className={`${styles.chipButton} ${focusSession.blocked.hideDateOnlyWaits ? (styles.chipActive ?? "") : ""}`}
          aria-pressed={focusSession.blocked.hideDateOnlyWaits}
          onClick={toggleHideDateOnly}
        >
          Hide date-only waits
        </button>
        {BLOCKER_CATEGORY_OPTIONS.map((option) => {
          const active = focusSession.blocked.rootBlockerCategories.includes(option.value);
          return (
            <button
              key={option.value}
              type="button"
              className={`${styles.chipButton} ${active ? (styles.chipActive ?? "") : ""}`}
              aria-pressed={active}
              onClick={() => toggleBlockerCategory(option.value)}
            >
              {option.label}
            </button>
          );
        })}
      </>
    );
  };

  const renderSpaceOptions = () => (
    <>
      {spaceOptions.length === 0 ? (
        <span className={styles.groupHint}>No spaces yet</span>
      ) : (
        spaceOptions.map((option) => (
          <label
            key={option.id}
            className={styles.optionLabel}
            style={{ paddingLeft: `${option.depth * 12}px` }}
          >
            <input
              type="checkbox"
              checked={segmentFilter.spaceIds.includes(option.id)}
              onChange={() => toggleCommonField("spaceIds", option.id)}
            />
            <span>{option.title}</span>
          </label>
        ))
      )}
    </>
  );

  const renderBundleOptions = () => (
    <>
      <p className={styles.groupHint}>Vendor combo or work batch</p>
      {bundleOptions.length === 0 ? (
        <span className={styles.groupHint}>No bundles yet</span>
      ) : (
        bundleOptions.map((bundle) => (
          <label key={bundle.id} className={styles.optionLabel}>
            <input
              type="checkbox"
              checked={segmentFilter.bundleIds.includes(bundle.id)}
              onChange={() => toggleCommonField("bundleIds", bundle.id)}
            />
            <span>{bundle.title}</span>
          </label>
        ))
      )}
    </>
  );

  const renderContactOptions = () => (
    <>
      {contactOptions.length === 0 ? (
        <span className={styles.groupHint}>No contacts yet</span>
      ) : (
        contactOptions.map((contact) => (
          <label key={contact.id} className={styles.optionLabel}>
            <input
              type="checkbox"
              checked={segmentFilter.contactIds.includes(contact.id)}
              onChange={() => toggleCommonField("contactIds", contact.id)}
            />
            <span>{contact.name}</span>
          </label>
        ))
      )}
    </>
  );

  const renderPriorityOptions = () => (
    <>
      {PRIORITY_OPTIONS.map((priority) => (
        <label key={priority} className={styles.optionLabel}>
          <input
            type="checkbox"
            checked={segmentFilter.priorities.includes(priority)}
            onChange={() => togglePriority(priority)}
          />
          <span>{PRIORITY_LABELS[priority].full}</span>
        </label>
      ))}
    </>
  );

  const sheetOnlyPills: {
    readonly key: string;
    readonly label: string;
    readonly ariaLabel: string;
    readonly onRemove: () => void;
  }[] = [];

  for (const spaceId of segmentFilter.spaceIds) {
    const space = getOwnRecordValue(graph.spaces, spaceId);
    if (space !== undefined) {
      sheetOnlyPills.push({
        key: `space:${spaceId}`,
        label: `Space: ${space.title} ×`,
        ariaLabel: `Remove Space: ${space.title}`,
        onRemove: () => toggleCommonField("spaceIds", spaceId),
      });
    }
  }
  for (const bundleId of segmentFilter.bundleIds) {
    const bundle = getOwnRecordValue(graph.bundles, bundleId);
    if (bundle !== undefined) {
      sheetOnlyPills.push({
        key: `bundle:${bundleId}`,
        label: `Bundle: ${bundle.title} ×`,
        ariaLabel: `Remove Bundle: ${bundle.title}`,
        onRemove: () => toggleCommonField("bundleIds", bundleId),
      });
    }
  }
  for (const contactId of segmentFilter.contactIds) {
    const contact = getOwnRecordValue(graph.contacts, contactId);
    if (contact !== undefined) {
      sheetOnlyPills.push({
        key: `contact:${contactId}`,
        label: `Contact: ${contact.name} ×`,
        ariaLabel: `Remove Contact: ${contact.name}`,
        onRemove: () => toggleCommonField("contactIds", contactId),
      });
    }
  }
  for (const priority of segmentFilter.priorities) {
    sheetOnlyPills.push({
      key: `priority:${priority}`,
      label: `${PRIORITY_LABELS[priority].full} ×`,
      ariaLabel: `Remove Priority: ${PRIORITY_LABELS[priority].full}`,
      onRemove: () => togglePriority(priority),
    });
  }

  return (
    <div className={styles.wrapper}>
      {isDesktop ? (
        <div ref={desktopToolbarRef} className={styles.desktopToolbar}>
          {renderQuickChips()}

          <div className={styles.dropdownContainer}>
            <button
              type="button"
              className={`${styles.filterButton} ${segmentFilter.spaceIds.length > 0 ? (styles.chipActive ?? "") : ""}`}
              aria-expanded={openDropdown === "space"}
              onClick={() => setOpenDropdown((prev) => (prev === "space" ? null : "space"))}
            >
              Space{segmentFilter.spaceIds.length > 0 ? ` (${segmentFilter.spaceIds.length})` : ""}
            </button>
            {openDropdown === "space" ? (
              <div className={styles.dropdownPanel}>{renderSpaceOptions()}</div>
            ) : null}
          </div>

          <div className={styles.dropdownContainer}>
            <button
              type="button"
              className={`${styles.filterButton} ${segmentFilter.bundleIds.length > 0 ? (styles.chipActive ?? "") : ""}`}
              aria-expanded={openDropdown === "bundle"}
              onClick={() => setOpenDropdown((prev) => (prev === "bundle" ? null : "bundle"))}
            >
              Bundle
              {segmentFilter.bundleIds.length > 0 ? ` (${segmentFilter.bundleIds.length})` : ""}
            </button>
            {openDropdown === "bundle" ? (
              <div className={styles.dropdownPanel}>{renderBundleOptions()}</div>
            ) : null}
          </div>

          <div className={styles.dropdownContainer}>
            <button
              type="button"
              className={`${styles.filterButton} ${segmentFilter.contactIds.length > 0 ? (styles.chipActive ?? "") : ""}`}
              aria-expanded={openDropdown === "contact"}
              onClick={() => setOpenDropdown((prev) => (prev === "contact" ? null : "contact"))}
            >
              Contact
              {segmentFilter.contactIds.length > 0 ? ` (${segmentFilter.contactIds.length})` : ""}
            </button>
            {openDropdown === "contact" ? (
              <div className={styles.dropdownPanel}>{renderContactOptions()}</div>
            ) : null}
          </div>

          <div className={styles.dropdownContainer}>
            <button
              type="button"
              className={`${styles.filterButton} ${segmentFilter.priorities.length > 0 ? (styles.chipActive ?? "") : ""}`}
              aria-expanded={openDropdown === "priority"}
              onClick={() => setOpenDropdown((prev) => (prev === "priority" ? null : "priority"))}
            >
              Priority
              {segmentFilter.priorities.length > 0 ? ` (${segmentFilter.priorities.length})` : ""}
            </button>
            {openDropdown === "priority" ? (
              <div className={styles.dropdownPanel}>{renderPriorityOptions()}</div>
            ) : null}
          </div>

          {activeCount > 0 ? (
            <button type="button" className={styles.clearButton} onClick={handleClearAll}>
              Clear all
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <div className={styles.mobileBar}>
            <div className={styles.pinnedControls} data-testid="filter-pinned-controls">
              <button
                type="button"
                className={`${styles.filterButton} ${activeCount > 0 ? (styles.chipActive ?? "") : ""}`}
                onClick={() => setSheetOpen(true)}
              >
                {activeCount > 0 ? `Filters (${activeCount})` : "Filters"}
              </button>
              {activeCount > 0 ? (
                <button type="button" className={styles.clearButton} onClick={handleClearAll}>
                  Clear all
                </button>
              ) : null}
            </div>

            <div className={styles.quickScroller} data-testid="filter-quick-chips">
              {renderQuickChips()}
            </div>
          </div>

          {sheetOnlyPills.length > 0 ? (
            <div className={styles.activePills}>
              {sheetOnlyPills.map((pill) => (
                <button
                  key={pill.key}
                  type="button"
                  className={styles.activePill}
                  aria-label={pill.ariaLabel}
                  onClick={pill.onRemove}
                >
                  {pill.label}
                </button>
              ))}
            </div>
          ) : null}

          {sheetOpen ? (
            <div className={styles.sheetBackdrop}>
              <button
                type="button"
                className={styles.sheetBackdropDismiss}
                aria-label="Close filters"
                onClick={() => setSheetOpen(false)}
              />
              <div
                role="dialog"
                aria-modal="true"
                aria-label="Filter items"
                className={styles.sheet}
              >
                <div className={styles.sheetHeader}>
                  <h2 className={styles.sheetTitle}>Filters</h2>
                  <button
                    type="button"
                    className={styles.clearButton}
                    onClick={() => setSheetOpen(false)}
                  >
                    Close
                  </button>
                </div>

                {segment === "blocked" ? (
                  <div className={styles.group}>
                    <h3 className={styles.groupTitle}>Blocked by</h3>
                    <label className={styles.optionLabel}>
                      <input
                        type="checkbox"
                        checked={focusSession.blocked.hideDateOnlyWaits}
                        onChange={toggleHideDateOnly}
                      />
                      <span>Hide date-only waits</span>
                    </label>
                    {BLOCKER_CATEGORY_OPTIONS.map((option) => (
                      <label key={option.value} className={styles.optionLabel}>
                        <input
                          type="checkbox"
                          checked={focusSession.blocked.rootBlockerCategories.includes(
                            option.value,
                          )}
                          onChange={() => toggleBlockerCategory(option.value)}
                        />
                        <span>{option.label}</span>
                      </label>
                    ))}
                  </div>
                ) : null}

                <div className={styles.group}>
                  <h3 className={styles.groupTitle}>Space</h3>
                  {renderSpaceOptions()}
                </div>

                <div className={styles.group}>
                  <h3 className={styles.groupTitle}>Bundle</h3>
                  {renderBundleOptions()}
                </div>

                <div className={styles.group}>
                  <h3 className={styles.groupTitle}>Contact</h3>
                  {renderContactOptions()}
                </div>

                <div className={styles.group}>
                  <h3 className={styles.groupTitle}>Priority</h3>
                  {renderPriorityOptions()}
                </div>

                <div className={styles.sheetFooter}>
                  <button type="button" className={styles.clearButton} onClick={handleClearAll}>
                    Clear all
                  </button>
                  <button
                    type="button"
                    className={styles.primaryButton}
                    onClick={() => setSheetOpen(false)}
                  >
                    Show {matchCount} {matchCount === 1 ? "item" : "items"}
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

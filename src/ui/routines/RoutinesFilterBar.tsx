import { Plus, Search, SlidersHorizontal } from "lucide-react";
import type React from "react";
import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { EntityId, RoutinesFilters, RoutinesSortMode } from "../../domain";
import { useDismissiblePopover } from "../hooks/useDismissiblePopover";
import { useIsDesktop } from "../state/context";
import styles from "./RoutinesFilterBar.module.css";

export interface RoutineFilterOption {
  readonly id: EntityId;
  readonly label: string;
}

export interface RoutinesFilterBarProps {
  readonly filters: RoutinesFilters;
  readonly onChangeFilters: (next: RoutinesFilters) => void;
  readonly onClearFilters: () => void;
  readonly onNewRoutine: () => void;
  readonly spaces: readonly RoutineFilterOption[];
  readonly fixtures: readonly RoutineFilterOption[];
  readonly bundles: readonly RoutineFilterOption[];
  readonly contacts: readonly RoutineFilterOption[];
  readonly activeFilterCount: number;
}

export function RoutinesFilterBar({
  filters,
  onChangeFilters,
  onClearFilters,
  onNewRoutine,
  spaces,
  fixtures,
  bundles,
  contacts,
  activeFilterCount,
}: RoutinesFilterBarProps): React.JSX.Element {
  const isDesktop = useIsDesktop();
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetHeadingId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sheetPanelRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useDismissiblePopover({
    isOpen: sheetOpen && !isDesktop,
    containerRef,
    portalContentRef: sheetPanelRef,
    onDismiss: () => setSheetOpen(false),
    returnFocusOnEscapeRef: triggerRef,
  });

  const scheduleType = filters.schedule_type ?? "all";
  const sortMode: RoutinesSortMode = filters.sort ?? "next_due";
  const showRetired = filters.include_retired === true;

  const filterControls = (
    <>
      <label className={styles.selectField}>
        <span className={styles.fieldLabel}>Space</span>
        <select
          aria-label="Filter by space"
          className={styles.select}
          value={filters.space_id ?? ""}
          onChange={(event) =>
            onChangeFilters({
              ...filters,
              space_id: event.target.value !== "" ? event.target.value : null,
            })
          }
        >
          <option value="">All spaces</option>
          {spaces.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>

      <label className={styles.selectField}>
        <span className={styles.fieldLabel}>Fixture</span>
        <select
          aria-label="Filter by fixture"
          className={styles.select}
          value={filters.fixture_id ?? ""}
          onChange={(event) =>
            onChangeFilters({
              ...filters,
              fixture_id: event.target.value !== "" ? event.target.value : null,
            })
          }
        >
          <option value="">All fixtures</option>
          {fixtures.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>

      <label className={styles.selectField}>
        <span className={styles.fieldLabel}>Bundle</span>
        <select
          aria-label="Filter by bundle"
          className={styles.select}
          value={filters.bundle_id ?? ""}
          onChange={(event) =>
            onChangeFilters({
              ...filters,
              bundle_id: event.target.value !== "" ? event.target.value : null,
            })
          }
        >
          <option value="">All bundles</option>
          {bundles.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>

      <label className={styles.selectField}>
        <span className={styles.fieldLabel}>Contact</span>
        <select
          aria-label="Filter by contact"
          className={styles.select}
          value={filters.contact_id ?? ""}
          onChange={(event) =>
            onChangeFilters({
              ...filters,
              contact_id: event.target.value !== "" ? event.target.value : null,
            })
          }
        >
          <option value="">All contacts</option>
          {contacts.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>

      <label className={styles.selectField}>
        <span className={styles.fieldLabel}>Schedule type</span>
        <select
          aria-label="Filter by schedule type"
          className={styles.select}
          value={scheduleType}
          onChange={(event) =>
            onChangeFilters({
              ...filters,
              schedule_type: event.target.value as "all" | "after_completion" | "fixed_calendar",
            })
          }
        >
          <option value="all">All schedules</option>
          <option value="after_completion">After completion</option>
          <option value="fixed_calendar">Fixed calendar</option>
        </select>
      </label>

      <label className={styles.selectField}>
        <span className={styles.fieldLabel}>Sort</span>
        <select
          aria-label="Sort routines"
          className={styles.select}
          value={sortMode}
          onChange={(event) =>
            onChangeFilters({
              ...filters,
              sort: event.target.value as RoutinesSortMode,
            })
          }
        >
          <option value="next_due">Next due</option>
          <option value="recently_done">Recently done</option>
        </select>
      </label>

      <label className={styles.retiredToggle}>
        <input
          type="checkbox"
          checked={showRetired}
          onChange={(event) =>
            onChangeFilters({
              ...filters,
              include_retired: event.target.checked,
            })
          }
        />
        <span>Show retired</span>
      </label>
    </>
  );

  const mobileSheet =
    !isDesktop && sheetOpen ? (
      <div className={styles.sheetBackdrop}>
        <button
          type="button"
          className={styles.sheetScrim}
          aria-label="Close routines filters"
          onClick={() => setSheetOpen(false)}
        />
        <div
          ref={sheetPanelRef}
          className={styles.sheetPanel}
          role="dialog"
          aria-modal="true"
          aria-labelledby={sheetHeadingId}
        >
          <div className={styles.sheetHeader}>
            <h3 id={sheetHeadingId} className={styles.sheetTitle}>
              Filters &amp; Sort
            </h3>
            <button
              type="button"
              className={styles.clearButton}
              aria-label="Close filters"
              onClick={() => setSheetOpen(false)}
            >
              ×
            </button>
          </div>
          <div className={styles.sheetFields}>{filterControls}</div>
          <div className={styles.sheetFooter}>
            {activeFilterCount > 0 ? (
              <button type="button" className={styles.clearButton} onClick={onClearFilters}>
                Clear filters
              </button>
            ) : (
              <span />
            )}
            <button
              type="button"
              className={styles.newRoutineButton}
              onClick={() => setSheetOpen(false)}
            >
              Done
            </button>
          </div>
        </div>
      </div>
    ) : null;

  return (
    <div ref={containerRef} className={styles.bar}>
      <div className={styles.topRow}>
        <div className={styles.searchWrap}>
          <Search size={15} className={styles.searchIcon} aria-hidden="true" />
          <input
            type="search"
            aria-label="Search routines"
            className={styles.searchInput}
            placeholder="Search titles, specs & notes…"
            value={filters.query ?? ""}
            onChange={(event) => onChangeFilters({ ...filters, query: event.target.value })}
          />
        </div>

        <div className={styles.topActions}>
          {!isDesktop ? (
            <button
              ref={triggerRef}
              type="button"
              className={styles.filterTrigger}
              aria-expanded={sheetOpen}
              onClick={() => setSheetOpen((prev) => !prev)}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              <span>Filters</span>
              {activeFilterCount > 0 ? (
                <span className={styles.filterCountBadge}>{activeFilterCount}</span>
              ) : null}
            </button>
          ) : null}

          <button type="button" className={styles.newRoutineButton} onClick={onNewRoutine}>
            <Plus size={16} aria-hidden="true" />
            <span>New Routine</span>
          </button>
        </div>
      </div>

      {isDesktop ? (
        <div className={styles.desktopControls}>
          {filterControls}
          {activeFilterCount > 0 ? (
            <button type="button" className={styles.clearButton} onClick={onClearFilters}>
              Clear filters
            </button>
          ) : null}
        </div>
      ) : null}

      {mobileSheet !== null && typeof document !== "undefined"
        ? createPortal(mobileSheet, document.body)
        : mobileSheet}
    </div>
  );
}

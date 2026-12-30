import { Bell, SlidersHorizontal } from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type CasaOpsGraph,
  type DerivedGraphState,
  type EntityId,
  type IsoDate,
  type Priority,
  validateIsoDate,
} from "../../domain";
import {
  buildCalendarViewModel,
  type CalendarCard,
  type CalendarEntryKind,
  type CalendarFilters,
  getRelatedCalendarEntityIds,
} from "../../domain/calendar";
import { addIsoDays } from "../../domain/temporal";
import { formatShortDate } from "../format/dates";
import { useDismissiblePopover } from "../hooks/useDismissiblePopover";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import { CalendarDayCard, type RelatedCardHighlight } from "./CalendarDayCard";
import { computeRecurringCardNextDates } from "./CalendarRecurringActionPopover";
import type { CalendarRescheduleRequest } from "./CalendarReschedulePopover";
import styles from "./CalendarView.module.css";
import { ScheduleExistingTaskSheet } from "./ScheduleExistingTaskSheet";

export interface CalendarViewProps {
  readonly windowStart: IsoDate;
  readonly onChangeWindowStart: (nextStart: IsoDate) => void;
  readonly onOpenReminders: (triggerRef: React.RefObject<HTMLElement | null>) => void;
  readonly onOpenCaptureForDate: (date: IsoDate) => void;
  readonly onReturnToQueues: () => void;
  readonly onRescheduleCard: (request: CalendarRescheduleRequest) => Promise<boolean>;
  readonly onScheduleExistingTask: (taskId: EntityId, date: IsoDate) => Promise<boolean>;
  readonly onClearCheckIn: (card: CalendarCard) => Promise<boolean>;
  readonly reminderBellRef?: React.RefObject<HTMLButtonElement | null>;
  readonly hasActiveBrowserAlerts?: boolean;
}

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const WEEKDAY_INITIAL = ["S", "M", "T", "W", "T", "F", "S"] as const;
const OVERDUE_DESKTOP_CAP = 3;

const KIND_OPTIONS: readonly {
  readonly value: CalendarEntryKind | "all";
  readonly label: string;
}[] = [
  { value: "all", label: "All" },
  { value: "scheduled", label: "Scheduled" },
  { value: "follow_up", label: "Check-ins" },
  { value: "gate_unlock", label: "Gate Unlocks" },
];

function getUtcDayOfWeek(date: IsoDate): number {
  return new Date(
    Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))),
  ).getUTCDay();
}

const formatWeekdayShort = (date: IsoDate): string => WEEKDAY_SHORT[getUtcDayOfWeek(date)] ?? "";
const formatWeekdayInitial = (date: IsoDate): string =>
  WEEKDAY_INITIAL[getUtcDayOfWeek(date)] ?? "";
const getIsoDayNumber = (date: IsoDate): number => Number(date.slice(8, 10));

function formatCompactDayDate(date: IsoDate, today: IsoDate): string {
  return Math.abs(Number(date.slice(0, 4)) - Number(today.slice(0, 4))) <= 1
    ? formatShortDate(date, date)
    : formatShortDate(date, today);
}

const formatDateRange = (start: IsoDate, end: IsoDate, today: IsoDate): string =>
  `${formatCompactDayDate(start, today)} – ${formatCompactDayDate(end, today)}`;

function resolveEntityLabels(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): {
  readonly spaceByEntity: ReadonlyMap<EntityId, string>;
  readonly contactByEntity: ReadonlyMap<EntityId, string>;
} {
  const spaceByEntity = new Map<EntityId, string>();
  for (const edge of graph.edges.in_space) {
    if (!spaceByEntity.has(edge.entity_id)) {
      const space = graph.spaces[edge.space_id];
      if (space !== undefined) spaceByEntity.set(edge.entity_id, space.title);
    }
  }
  for (const edge of graph.edges.targets) {
    if (!spaceByEntity.has(edge.entity_id)) {
      const fixture = graph.fixtures[edge.fixture_id];
      const space = fixture !== undefined ? graph.spaces[fixture.space_id] : undefined;
      if (space !== undefined) spaceByEntity.set(edge.entity_id, space.title);
    }
  }
  for (const task of Object.values(graph.tasks)) {
    if (spaceByEntity.has(task.id)) continue;
    const visited = new Set<EntityId>([task.id]);
    let parentId = task.parent_id;
    while (parentId !== null && !visited.has(parentId)) {
      visited.add(parentId);
      const ancestorSpace = spaceByEntity.get(parentId);
      if (ancestorSpace !== undefined) {
        spaceByEntity.set(task.id, ancestorSpace);
        break;
      }
      parentId = graph.tasks[parentId]?.parent_id ?? null;
    }
  }
  for (const edge of graph.edges.fulfills) {
    if (!spaceByEntity.has(edge.task_id)) {
      const deliverable = graph.deliverables[edge.deliverable_id];
      if (deliverable !== undefined && deliverable.status !== "canceled") {
        const deliverableSpace = spaceByEntity.get(edge.deliverable_id);
        if (deliverableSpace !== undefined) spaceByEntity.set(edge.task_id, deliverableSpace);
      }
    }
  }

  const contactByEntity = new Map<EntityId, string>();
  for (const edge of graph.edges.has_contact) {
    if (edge.role === "rejected" || contactByEntity.has(edge.entity_id)) continue;
    const contact = graph.contacts[edge.contact_id];
    if (contact !== undefined) contactByEntity.set(edge.entity_id, contact.name);
  }
  for (const [taskId, fallback] of Object.entries(derived.task_contact_fallbacks)) {
    if (contactByEntity.has(taskId)) continue;
    let contactId: EntityId | null = null;
    if (fallback.kind === "inherited_single_candidate") {
      contactId = fallback.contact_id;
    } else if (
      fallback.kind === "direct" ||
      fallback.kind === "inherited_selected" ||
      fallback.kind === "multiple_candidates"
    ) {
      contactId = fallback.contact_ids[0] ?? null;
    }
    if (contactId !== null) {
      const contact = graph.contacts[contactId];
      if (contact !== undefined) contactByEntity.set(taskId, contact.name);
    }
  }

  return { spaceByEntity, contactByEntity };
}

export function CalendarView({
  windowStart,
  onChangeWindowStart,
  onOpenReminders,
  onOpenCaptureForDate,
  onReturnToQueues,
  onRescheduleCard,
  onScheduleExistingTask,
  onClearCheckIn,
  reminderBellRef,
  hasActiveBrowserAlerts = false,
}: CalendarViewProps): React.JSX.Element {
  const {
    graph,
    derived,
    today,
    inspectEntity,
    navigateToGraph,
    completeOrUnlock,
    completeRecurringTask,
    skipRecurringTask,
    requestDeferEntity,
  } = useCasaOpsApp();
  const isDesktop = useIsDesktop();

  const [kindFilter, setKindFilter] = useState<CalendarEntryKind | "all">("all");
  const [spaceId, setSpaceId] = useState<EntityId | null>(null);
  const [contactId, setContactId] = useState<EntityId | null>(null);
  const [bundleId, setBundleId] = useState<EntityId | null>(null);
  const [priority, setPriority] = useState<Priority | null>(null);
  const [conflictsOnly, setConflictsOnly] = useState(false);
  const [includeCompleted, setIncludeCompleted] = useState(false);

  const [dateJumpOpen, setDateJumpOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [scheduleSheetOpen, setScheduleSheetOpen] = useState(false);
  const [openRescheduleCardId, setOpenRescheduleCardId] = useState<string | null>(null);

  const [isOverdueExpanded, setIsOverdueExpanded] = useState<boolean>(isDesktop);
  const [showAllOverdue, setShowAllOverdue] = useState(false);
  const [activeRibbonDate, setActiveRibbonDate] = useState<IsoDate>(windowStart);

  const [pinnedFocus, setPinnedFocus] = useState<{
    readonly cardId: string;
    readonly entityId: EntityId;
  } | null>(null);
  const [hoveredFocus, setHoveredFocus] = useState<{
    readonly cardId: string;
    readonly entityId: EntityId;
  } | null>(null);

  const internalBellRef = useRef<HTMLButtonElement | null>(null);
  const bellRef = reminderBellRef ?? internalBellRef;
  const dateJumpContainerRef = useRef<HTMLDivElement | null>(null);
  const dateJumpTriggerRef = useRef<HTMLButtonElement | null>(null);
  const filterContainerRef = useRef<HTMLDivElement | null>(null);
  const filterTriggerRef = useRef<HTMLButtonElement | null>(null);
  const filterPortalRef = useRef<HTMLDivElement | null>(null);
  const overdueSectionRef = useRef<HTMLElement | null>(null);
  const gridScrollWrapperRef = useRef<HTMLDivElement | null>(null);
  const dayColumnRefs = useRef<Record<string, HTMLElement | null>>({});
  const [canScrollRight, setCanScrollRight] = useState(false);

  useEffect(() => {
    setIsOverdueExpanded(isDesktop);
  }, [isDesktop]);

  useEffect(() => {
    setActiveRibbonDate(windowStart);
  }, [windowStart]);

  useEffect(() => {
    if (!isDesktop || typeof window === "undefined") {
      setCanScrollRight(false);
      return;
    }
    const updateScrollCue = () => {
      const el = gridScrollWrapperRef.current;
      if (el === null) {
        setCanScrollRight(false);
        return;
      }
      setCanScrollRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
    };
    updateScrollCue();
    window.addEventListener("resize", updateScrollCue);
    return () => window.removeEventListener("resize", updateScrollCue);
  }, [isDesktop, windowStart]);

  useDismissiblePopover({
    isOpen: dateJumpOpen,
    containerRef: dateJumpContainerRef,
    onDismiss: () => setDateJumpOpen(false),
    returnFocusOnEscapeRef: dateJumpTriggerRef,
  });

  useDismissiblePopover({
    isOpen: filterOpen && isDesktop,
    containerRef: filterContainerRef,
    portalContentRef: filterPortalRef,
    onDismiss: () => setFilterOpen(false),
    returnFocusOnEscapeRef: filterTriggerRef,
  });

  useEffect(() => {
    if (!filterOpen || isDesktop) {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setFilterOpen(false);
        filterTriggerRef.current?.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [filterOpen, isDesktop]);

  const filters = useMemo<CalendarFilters>(
    () => ({
      kind: kindFilter,
      space_id: spaceId,
      contact_id: contactId,
      bundle_id: bundleId,
      priority,
      conflicts_only: conflictsOnly,
      include_completed: includeCompleted,
    }),
    [kindFilter, spaceId, contactId, bundleId, priority, conflictsOnly, includeCompleted],
  );

  const vm = useMemo(
    () =>
      buildCalendarViewModel(graph, derived, {
        today,
        window_start: windowStart,
        window_days: 7,
        filters,
      }),
    [graph, derived, today, windowStart, filters],
  );

  // If conflicts drop to 0 while conflictsOnly is active, clear conflictsOnly gracefully
  useEffect(() => {
    if (conflictsOnly && vm.total_conflict_count === 0) {
      setConflictsOnly(false);
    }
  }, [conflictsOnly, vm.total_conflict_count]);

  const { spaceByEntity, contactByEntity } = useMemo(
    () => resolveEntityLabels(graph, derived),
    [graph, derived],
  );

  const sortedSpaces = useMemo(
    () => Object.values(graph.spaces).sort((a, b) => a.title.localeCompare(b.title)),
    [graph.spaces],
  );
  const sortedContacts = useMemo(
    () => Object.values(graph.contacts).sort((a, b) => a.name.localeCompare(b.name)),
    [graph.contacts],
  );
  const sortedBundles = useMemo(
    () => Object.values(graph.bundles).sort((a, b) => a.title.localeCompare(b.title)),
    [graph.bundles],
  );

  const visibleCards = useMemo(() => {
    const cards: CalendarCard[] = [...vm.overdue];
    for (const day of vm.days) {
      for (const card of day.cards) {
        cards.push(card);
      }
    }
    return cards;
  }, [vm.overdue, vm.days]);

  const activeRelated = useMemo(() => {
    const focus = openRescheduleCardId !== null ? pinnedFocus : (pinnedFocus ?? hoveredFocus);
    if (focus === null) {
      return null;
    }
    const stillVisible = visibleCards.some((card) => card.card_id === focus.cardId);
    if (!stillVisible) {
      return null;
    }
    return getRelatedCalendarEntityIds(graph, focus.cardId, focus.entityId, visibleCards);
  }, [graph, openRescheduleCardId, pinnedFocus, hoveredFocus, visibleCards]);

  const getCardHighlight = (card: CalendarCard): RelatedCardHighlight => {
    if (activeRelated === null) {
      return null;
    }
    if (card.card_id === activeRelated.focused_card_id) {
      return "focused";
    }
    if (activeRelated.same_entity_card_ids.includes(card.card_id)) {
      return "same";
    }
    if (activeRelated.upstream_ids.includes(card.entity_id)) {
      return "upstream";
    }
    if (activeRelated.downstream_ids.includes(card.entity_id)) {
      return "downstream";
    }
    return "dimmed";
  };

  const secondaryFilterCount =
    (spaceId !== null ? 1 : 0) +
    (contactId !== null ? 1 : 0) +
    (bundleId !== null ? 1 : 0) +
    (priority !== null ? 1 : 0) +
    (includeCompleted ? 1 : 0) +
    (!isDesktop && kindFilter !== "all" ? 1 : 0);

  const hasAnyFilter =
    kindFilter !== "all" ||
    spaceId !== null ||
    contactId !== null ||
    bundleId !== null ||
    priority !== null ||
    conflictsOnly ||
    includeCompleted;

  const resetAllFilters = () => {
    setKindFilter("all");
    setSpaceId(null);
    setContactId(null);
    setBundleId(null);
    setPriority(null);
    setConflictsOnly(false);
    setIncludeCompleted(false);
  };

  const handleTogglePin = (card: CalendarCard) => {
    setPinnedFocus((prev) =>
      prev !== null && prev.cardId === card.card_id
        ? null
        : { cardId: card.card_id, entityId: card.entity_id },
    );
  };

  const handleCompleteOrUnlock = async (card: CalendarCard): Promise<boolean> => {
    return completeOrUnlock(card.entity_id);
  };

  const handleJumpToOverdue = () => {
    setIsOverdueExpanded(true);
    setShowAllOverdue(true);
    overdueSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const handleRibbonSelect = (date: IsoDate) => {
    setActiveRibbonDate(date);
    dayColumnRefs.current[date]?.scrollIntoView({
      behavior: "smooth",
      inline: "start",
      block: "nearest",
    });
  };

  const renderCard = (card: CalendarCard, showDateBadge = false, compact = false) => {
    const { nextCompleteDate, nextSkipDate } = computeRecurringCardNextDates(graph, card, today);
    return (
      <CalendarDayCard
        key={card.card_id}
        card={card}
        today={today}
        spaceLabel={spaceByEntity.get(card.entity_id) ?? null}
        contactLabel={contactByEntity.get(card.entity_id) ?? null}
        highlight={getCardHighlight(card)}
        isPinned={pinnedFocus?.cardId === card.card_id}
        isRescheduleOpen={openRescheduleCardId === card.card_id}
        onInspect={(id) => inspectEntity(id)}
        onInspectBlocker={(id) => inspectEntity(id)}
        onHoverStart={(c) =>
          isDesktop && setHoveredFocus({ cardId: c.card_id, entityId: c.entity_id })
        }
        onHoverEnd={() => setHoveredFocus(null)}
        onTogglePin={handleTogglePin}
        onToggleReschedule={(cardId) =>
          setOpenRescheduleCardId((prev) => (prev === cardId ? null : cardId))
        }
        onCloseReschedule={() => setOpenRescheduleCardId(null)}
        onRescheduleSubmit={onRescheduleCard}
        onCompleteOrUnlock={handleCompleteOrUnlock}
        onClearCheckIn={onClearCheckIn}
        onViewInGraph={(id) => navigateToGraph({ focusId: id })}
        nextCompleteDate={nextCompleteDate}
        nextSkipDate={nextSkipDate}
        onCompleteRecurring={(c) =>
          completeRecurringTask(c.entity_id, { viewDateOnToast: true }).then((res) => res.ok)
        }
        onSkipRecurring={(c) => skipRecurringTask(c.entity_id).then((res) => res.ok)}
        onPauseRoutine={(c) => requestDeferEntity(c.entity_id)}
        showDateBadge={showDateBadge}
        compact={compact}
      />
    );
  };

  const hasPinnedZeroRelated =
    pinnedFocus !== null &&
    activeRelated !== null &&
    activeRelated.upstream_ids.length === 0 &&
    activeRelated.downstream_ids.length === 0 &&
    activeRelated.same_entity_card_ids.length === 0;

  // Empty Household Calendar state
  if (vm.total_unfiltered_dated_count === 0) {
    return (
      <section className={styles.root} aria-label="Calendar">
        <div className={styles.emptyCard}>
          <div className={styles.emptyCardHeader}>
            <h2 className={styles.emptyTitle}>Your 7-day calendar is clear</h2>
            <button
              ref={bellRef}
              type="button"
              className={styles.toolbarIconButton}
              aria-label="Reminder settings"
              onClick={() => onOpenReminders(bellRef)}
            >
              <Bell size={16} aria-hidden="true" />
              <span className={styles.toolbarButtonLabel}>Reminders</span>
              {hasActiveBrowserAlerts && <span className={styles.bellDot} aria-hidden="true" />}
            </button>
          </div>
          <p className={styles.emptyBody}>
            Planned task dates, follow-up check-ins, and Gate (external hold) unlock dates appear
            here as a 7-day strip.
          </p>
          <div className={styles.emptyActions}>
            {vm.active_undated_task_count > 0 ? (
              <>
                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={() => setScheduleSheetOpen(true)}
                >
                  Schedule Existing Task
                </button>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => onOpenCaptureForDate(today)}
                >
                  + Schedule New Task
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={() => onOpenCaptureForDate(today)}
                >
                  + Schedule New Task
                </button>
                <button type="button" className={styles.secondaryButton} onClick={onReturnToQueues}>
                  Return to Queues
                </button>
              </>
            )}
          </div>
        </div>

        <ScheduleExistingTaskSheet
          isOpen={scheduleSheetOpen}
          graph={graph}
          derived={derived}
          today={today}
          onClose={() => setScheduleSheetOpen(false)}
          onSchedule={onScheduleExistingTask}
        />
      </section>
    );
  }

  const isWeekEmpty = vm.days.every(
    (day) => day.cards.length === 0 && day.overdue_on_date_count === 0,
  );
  const dateRangeText = formatDateRange(vm.window_start, vm.window_end, today);
  const visibleOverdueCards =
    isDesktop && !showAllOverdue ? vm.overdue.slice(0, OVERDUE_DESKTOP_CAP) : vm.overdue;

  const filterFormFields = (
    <>
      {!isDesktop && (
        <fieldset className={styles.filterFieldset}>
          <legend className={styles.filterLabel}>Entry kind</legend>
          <div className={styles.filterKindGrid}>
            {KIND_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`${styles.kindPill} ${
                  kindFilter === option.value ? styles.kindPillActive : ""
                }`}
                aria-pressed={kindFilter === option.value}
                onClick={() => setKindFilter(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      <label className={styles.filterField}>
        <span className={styles.filterLabel}>Space</span>
        <select
          aria-label="Space"
          className={styles.filterSelect}
          value={spaceId ?? ""}
          onChange={(event) => setSpaceId(event.target.value === "" ? null : event.target.value)}
        >
          <option value="">All spaces</option>
          {sortedSpaces.map((space) => (
            <option key={space.id} value={space.id}>
              {space.title}
            </option>
          ))}
        </select>
      </label>

      <label className={styles.filterField}>
        <span className={styles.filterLabel}>Contact</span>
        <select
          aria-label="Contact"
          className={styles.filterSelect}
          value={contactId ?? ""}
          onChange={(event) => setContactId(event.target.value === "" ? null : event.target.value)}
        >
          <option value="">All contacts</option>
          {sortedContacts.map((contact) => (
            <option key={contact.id} value={contact.id}>
              {contact.name}
            </option>
          ))}
        </select>
      </label>

      <label className={styles.filterField}>
        <span className={styles.filterLabel}>Bundle</span>
        <select
          aria-label="Bundle"
          className={styles.filterSelect}
          value={bundleId ?? ""}
          onChange={(event) => setBundleId(event.target.value === "" ? null : event.target.value)}
        >
          <option value="">All bundles</option>
          {sortedBundles.map((bundle) => (
            <option key={bundle.id} value={bundle.id}>
              {bundle.title}
            </option>
          ))}
        </select>
      </label>

      <label className={styles.filterField}>
        <span className={styles.filterLabel}>Priority</span>
        <select
          aria-label="Priority"
          className={styles.filterSelect}
          value={priority ?? ""}
          onChange={(event) => {
            const val = event.target.value;
            setPriority(val === "" ? null : (val as Priority));
          }}
        >
          <option value="">All priorities</option>
          <option value="P0">P0</option>
          <option value="P1">P1</option>
          <option value="P2">P2</option>
          <option value="P3">P3</option>
        </select>
      </label>

      <label className={styles.checkboxRow}>
        <input
          type="checkbox"
          checked={includeCompleted}
          onChange={(event) => setIncludeCompleted(event.target.checked)}
        />
        <span>Show completed</span>
      </label>

      <div className={styles.filterFooter}>
        {hasAnyFilter && (
          <button type="button" className={styles.secondaryButton} onClick={resetAllFilters}>
            Clear filters
          </button>
        )}
        <button type="button" className={styles.primaryButton} onClick={() => setFilterOpen(false)}>
          Done
        </button>
      </div>
    </>
  );

  return (
    <section className={styles.root} aria-label="Calendar">
      <div className={styles.toolbar}>
        <div className={styles.toolbarPrimaryRow}>
          <div className={styles.navGroup}>
            <button
              type="button"
              className={styles.navButton}
              aria-label="Previous 7 days"
              onClick={() => onChangeWindowStart(addIsoDays(windowStart, -7))}
            >
              ←
            </button>

            <div ref={dateJumpContainerRef} className={styles.dateJumpAnchor}>
              <button
                ref={dateJumpTriggerRef}
                type="button"
                className={styles.dateRangeButton}
                aria-expanded={dateJumpOpen}
                onClick={() => setDateJumpOpen((prev) => !prev)}
              >
                <span className={styles.dateRangeText} title={dateRangeText}>
                  {dateRangeText}
                </span>
              </button>

              {dateJumpOpen && (
                <div className={styles.dateJumpPopover} role="dialog" aria-label="Jump to date">
                  <label className={styles.popoverLabel} htmlFor="calendar-jump-date-input">
                    Jump to start date
                  </label>
                  <input
                    id="calendar-jump-date-input"
                    type="date"
                    aria-label="Jump to start date"
                    className={styles.dateInput}
                    value={windowStart}
                    onChange={(event) => {
                      const next = event.target.value;
                      if (validateIsoDate(next).ok) {
                        onChangeWindowStart(next);
                        setDateJumpOpen(false);
                      }
                    }}
                  />
                </div>
              )}
            </div>

            <button
              type="button"
              className={styles.navButton}
              aria-label="Next 7 days"
              onClick={() => onChangeWindowStart(addIsoDays(windowStart, 7))}
            >
              →
            </button>

            {windowStart !== today && (
              <button
                type="button"
                className={styles.todayButton}
                onClick={() => onChangeWindowStart(today)}
              >
                Today
              </button>
            )}
          </div>

          <div className={styles.toolbarActions}>
            <div ref={filterContainerRef} className={styles.filterAnchor}>
              <button
                ref={filterTriggerRef}
                type="button"
                className={styles.toolbarIconButton}
                aria-label={
                  secondaryFilterCount > 0 ? `Filter (${secondaryFilterCount} active)` : "Filter"
                }
                aria-expanded={filterOpen}
                onClick={() => setFilterOpen((prev) => !prev)}
              >
                <SlidersHorizontal size={16} aria-hidden="true" />
                <span className={styles.toolbarButtonLabel}>Filter</span>
                {secondaryFilterCount > 0 && (
                  <span className={styles.badgeCount}>{secondaryFilterCount}</span>
                )}
              </button>

              {filterOpen && isDesktop && (
                <div
                  className={styles.filterPopoverDesktop}
                  role="dialog"
                  aria-label="Calendar filters"
                >
                  {filterFormFields}
                </div>
              )}
            </div>

            <button
              ref={bellRef}
              type="button"
              className={styles.toolbarIconButton}
              aria-label="Reminder settings"
              onClick={() => onOpenReminders(bellRef)}
            >
              <Bell size={16} aria-hidden="true" />
              <span className={styles.toolbarButtonLabel}>Reminders</span>
              {hasActiveBrowserAlerts && <span className={styles.bellDot} aria-hidden="true" />}
            </button>
          </div>
        </div>

        {isDesktop ? (
          <div className={styles.desktopFilterRow}>
            {KIND_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`${styles.kindPill} ${
                  kindFilter === option.value ? styles.kindPillActive : ""
                }`}
                aria-pressed={kindFilter === option.value}
                onClick={() => setKindFilter(option.value)}
              >
                {option.label}
              </button>
            ))}

            {vm.total_conflict_count > 0 && (
              <button
                type="button"
                className={`${styles.conflictsPill} ${
                  conflictsOnly ? styles.conflictsPillActive : ""
                }`}
                aria-pressed={conflictsOnly}
                onClick={() => setConflictsOnly((prev) => !prev)}
              >
                Conflicts ({vm.total_conflict_count})
              </button>
            )}
          </div>
        ) : (
          vm.total_conflict_count > 0 && (
            <button
              type="button"
              className={`${styles.conflictsPill} ${
                conflictsOnly ? styles.conflictsPillActive : ""
              }`}
              aria-pressed={conflictsOnly}
              onClick={() => setConflictsOnly((prev) => !prev)}
            >
              Conflicts ({vm.total_conflict_count})
            </button>
          )
        )}
      </div>

      {filterOpen &&
        !isDesktop &&
        createPortal(
          <div className={styles.filterSheetBackdrop}>
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              className={styles.filterSheetScrim}
              onClick={() => setFilterOpen(false)}
            />
            <div
              ref={filterPortalRef}
              className={styles.filterSheetPanel}
              role="dialog"
              aria-modal="true"
              aria-label="Calendar filters"
            >
              <div className={styles.filterSheetHeader}>
                <h2 className={styles.filterSheetTitle}>Calendar Filters</h2>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => setFilterOpen(false)}
                  aria-label="Close filters"
                >
                  ×
                </button>
              </div>
              {filterFormFields}
            </div>
          </div>,
          document.body,
        )}

      {vm.overdue.length > 0 && (
        <section ref={overdueSectionRef} className={styles.overdueSection} aria-label="Overdue">
          {!isDesktop && !isOverdueExpanded ? (
            <button
              type="button"
              className={styles.overdueBarButton}
              aria-expanded={false}
              onClick={() => setIsOverdueExpanded(true)}
            >
              <span>{vm.overdue.length} overdue · Show</span>
              <span aria-hidden="true">▾</span>
            </button>
          ) : (
            <>
              <div className={styles.overdueHeader}>
                <h2 className={styles.overdueTitle}>Overdue ({vm.overdue.length})</h2>
                {!isDesktop ? (
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() => setIsOverdueExpanded(false)}
                  >
                    Hide
                  </button>
                ) : (
                  vm.overdue.length > OVERDUE_DESKTOP_CAP && (
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      onClick={() => setShowAllOverdue((prev) => !prev)}
                    >
                      {showAllOverdue ? "Show fewer" : `Show all ${vm.overdue.length}`}
                    </button>
                  )
                )}
              </div>
              <div className={styles.overdueGrid}>
                {visibleOverdueCards.map((card) => renderCard(card, true, isDesktop))}
              </div>
            </>
          )}
        </section>
      )}

      {hasPinnedZeroRelated && pinnedFocus !== null && (
        <div className={styles.pinnedCueBanner} role="status">
          <span className={styles.pinnedCueText}>
            No related items in this 7-day window — open Graph for full chain
          </span>
          <div className={styles.pinnedCueActions}>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => navigateToGraph({ focusId: pinnedFocus.entityId })}
            >
              Open Graph
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => setPinnedFocus(null)}
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {isWeekEmpty ? (
        <div className={styles.emptyCard}>
          <h2 className={styles.emptyTitle}>Nothing dated {dateRangeText}</h2>

          {vm.further_ahead.preview_items.length > 0 && (
            <ul className={styles.previewList}>
              {vm.further_ahead.preview_items.map((item) => (
                <li key={`${item.entity_id}:${item.date}`} className={styles.previewRow}>
                  <span
                    className={styles.previewText}
                    title={`${formatShortDate(item.date, today)} · ${item.title}`}
                  >
                    {formatShortDate(item.date, today)} · {item.title}
                  </span>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() => onChangeWindowStart(item.date)}
                  >
                    Jump
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className={styles.emptyActions}>
            {vm.window_end < today && !includeCompleted && (
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => setIncludeCompleted(true)}
              >
                Show completed
              </button>
            )}

            {vm.further_ahead.nearest_date !== null && (
              <button
                type="button"
                className={styles.primaryButton}
                onClick={() => {
                  if (vm.further_ahead.nearest_date !== null) {
                    onChangeWindowStart(vm.further_ahead.nearest_date);
                  }
                }}
              >
                Jump to {formatShortDate(vm.further_ahead.nearest_date, today)}
              </button>
            )}

            {vm.earlier_in_window_gap.nearest_date !== null && (
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => {
                  if (vm.earlier_in_window_gap.nearest_date !== null) {
                    onChangeWindowStart(vm.earlier_in_window_gap.nearest_date);
                  }
                }}
              >
                Jump to {formatShortDate(vm.earlier_in_window_gap.nearest_date, today)}
              </button>
            )}

            {windowStart !== today && (
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => onChangeWindowStart(today)}
              >
                Back to Today
              </button>
            )}

            {hasAnyFilter && (
              <button type="button" className={styles.secondaryButton} onClick={resetAllFilters}>
                Clear filters
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          {!isDesktop && (
            <nav className={styles.mobileRibbon} aria-label="7-day jump ribbon">
              {vm.days.map((col) => {
                const hasItems = col.cards.length > 0 || col.overdue_on_date_count > 0;
                const hasConflict = col.cards.some((c) => c.conflict !== null);
                const dotClass =
                  col.overdue_on_date_count > 0
                    ? `${styles.ribbonDot} ${styles.ribbonDotOverdue}`
                    : hasConflict
                      ? `${styles.ribbonDot} ${styles.ribbonDotConflict}`
                      : styles.ribbonDot;
                return (
                  <button
                    key={col.date}
                    type="button"
                    className={`${styles.ribbonCell} ${
                      col.is_today ? styles.ribbonCellToday : ""
                    } ${activeRibbonDate === col.date ? styles.ribbonCellActive : ""}`}
                    aria-label={`${formatWeekdayShort(col.date)}, ${formatShortDate(col.date, today)}${
                      col.is_today ? " (Today)" : ""
                    }`}
                    onClick={() => handleRibbonSelect(col.date)}
                  >
                    <span className={styles.ribbonWeekday}>{formatWeekdayInitial(col.date)}</span>
                    <span className={styles.ribbonDayNumber}>{getIsoDayNumber(col.date)}</span>
                    {hasItems ? (
                      <span className={dotClass} aria-hidden="true" />
                    ) : (
                      <span className={styles.ribbonDotPlaceholder} aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </nav>
          )}

          {isDesktop && canScrollRight && vm.days.length >= 7 && (
            <div className={styles.scrollCueRow}>
              <button
                type="button"
                className={styles.scrollCueButton}
                onClick={() => {
                  const el = gridScrollWrapperRef.current;
                  if (el !== null && typeof el.scrollBy === "function") {
                    el.scrollBy({ left: Math.max(240, el.clientWidth * 0.6), behavior: "smooth" });
                  }
                }}
              >
                Scroll → for {formatWeekdayShort(vm.days[4]?.date ?? windowStart)}–
                {formatWeekdayShort(vm.days[6]?.date ?? windowStart)}
              </button>
            </div>
          )}

          <div
            ref={gridScrollWrapperRef}
            className={styles.gridScrollWrapper}
            onScroll={() => {
              const el = gridScrollWrapperRef.current;
              if (el !== null) {
                setCanScrollRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
              }
            }}
          >
            <div className={isDesktop ? styles.desktopGrid : styles.mobileRail}>
              {vm.days.map((col) => {
                const dayTitle = `${formatWeekdayShort(col.date)} · ${formatCompactDayDate(col.date, today)}`;
                const columnClassName = [
                  styles.dayColumn,
                  !isDesktop ? styles.dayColumnMobile : "",
                  col.is_today ? styles.dayColumnToday : "",
                  col.is_past ? styles.dayColumnPast : "",
                ]
                  .filter(Boolean)
                  .join(" ");

                const activeCardCount = col.cards.filter((card) => !card.is_completed).length;

                return (
                  <section
                    key={col.date}
                    ref={(el) => {
                      dayColumnRefs.current[col.date] = el;
                    }}
                    className={columnClassName}
                    aria-label={dayTitle}
                  >
                    <header className={styles.dayHeader}>
                      <div className={styles.dayTitleGroup}>
                        <h3
                          className={`${styles.dayTitle} ${col.is_past ? styles.dayTitlePast : ""}`}
                          title={dayTitle}
                        >
                          {dayTitle}
                        </h3>
                        {col.is_today && <span className={styles.todayBadge}>Today</span>}
                        {activeCardCount > 0 && (
                          <span className={styles.dayCountPill}>{activeCardCount}</span>
                        )}
                      </div>
                      <button
                        type="button"
                        className={styles.addDayButton}
                        aria-label={`Schedule task for ${formatShortDate(col.date, today)}`}
                        onClick={() => onOpenCaptureForDate(col.date)}
                      >
                        +
                      </button>
                    </header>

                    <div className={styles.dayBody}>
                      {col.is_past && col.overdue_on_date_count > 0 && (
                        <button
                          type="button"
                          className={styles.pastOverdueLink}
                          onClick={handleJumpToOverdue}
                        >
                          {col.overdue_on_date_count} overdue — see Overdue above
                        </button>
                      )}

                      {col.cards.map((card) => renderCard(card, false))}

                      {col.cards.length === 0 && col.overdue_on_date_count === 0 && (
                        <p className={styles.emptyDayDash}>
                          <span aria-hidden="true">—</span>
                          <span className={styles.srOnly}>No dated items</span>
                        </p>
                      )}
                    </div>
                  </section>
                );
              })}
            </div>
          </div>

          {vm.further_ahead.count > 0 && vm.further_ahead.nearest_date !== null && (
            <aside className={styles.furtherAheadBar} aria-label="Further ahead">
              <p className={styles.furtherAheadText}>
                {vm.further_ahead.count} more dated{" "}
                {vm.further_ahead.count === 1 ? "item" : "items"} after{" "}
                {formatShortDate(vm.window_end, today)} — Next:{" "}
                {formatShortDate(vm.further_ahead.nearest_date, today)}
                {vm.further_ahead.nearest_title !== null
                  ? ` (${vm.further_ahead.nearest_title})`
                  : ""}
              </p>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => {
                  if (vm.further_ahead.nearest_date !== null) {
                    onChangeWindowStart(vm.further_ahead.nearest_date);
                  }
                }}
              >
                Jump to {formatShortDate(vm.further_ahead.nearest_date, today)}
              </button>
            </aside>
          )}
        </>
      )}

      <ScheduleExistingTaskSheet
        isOpen={scheduleSheetOpen}
        graph={graph}
        derived={derived}
        today={today}
        onClose={() => setScheduleSheetOpen(false)}
        onSchedule={onScheduleExistingTask}
      />
    </section>
  );
}

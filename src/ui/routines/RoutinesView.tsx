import type React from "react";
import { useMemo, useState } from "react";
import {
  buildRoutinesViewModel,
  compareStringsDeterministic,
  computeInitialRecurrenceDate,
  type EntityId,
  type ExecutionType,
  getOwnRecordValue,
  type IsoDate,
  type Priority,
  type RecurrenceRule,
  type RoutinesFilters,
} from "../../domain";
import { RoutineCatchUpPopover } from "../components/RoutineCatchUpPopover";
import { buildInitialDueDatePatch } from "../focus/DoNowRoutineHelpers";
import { useCasaOpsApp } from "../state/context";
import { RoutineRowCard } from "./RoutineRowCard";
import { type RoutineFilterOption, RoutinesFilterBar } from "./RoutinesFilterBar";
import styles from "./RoutinesView.module.css";

const DEFAULT_FILTERS: RoutinesFilters = {
  query: "",
  space_id: null,
  fixture_id: null,
  bundle_id: null,
  contact_id: null,
  schedule_type: "all",
  sort: "next_due",
  include_retired: false,
};

interface QuickStartSuggestion {
  readonly title: string;
  readonly scheduleHint: string;
  readonly executionType: ExecutionType;
  readonly priority: Priority;
  readonly buildRecurrence: (today: IsoDate) => RecurrenceRule;
}

const QUICK_START_SUGGESTIONS: readonly QuickStartSuggestion[] = [
  {
    title: "Replace HVAC Filter",
    scheduleHint: "Every 3 months after done · DIY · P2",
    executionType: "diy",
    priority: "P2",
    buildRecurrence: () => ({ mode: "after_completion", interval: 3, unit: "month" }),
  },
  {
    title: "Clean Rain Gutters",
    scheduleHint: "Yearly on Oct 15 · Vendor · P2",
    executionType: "vendor",
    priority: "P2",
    buildRecurrence: (today) => {
      const draft = {
        mode: "fixed_calendar" as const,
        interval: 1,
        unit: "year" as const,
        month: 10,
        day_of_month: 15,
      };
      const initialRes = computeInitialRecurrenceDate(draft, today);
      return { ...draft, anchor_date: initialRes.ok ? initialRes.value : today };
    },
  },
  {
    title: "Test Smoke Detectors",
    scheduleHint: "Every 6 months after done · DIY · P1",
    executionType: "diy",
    priority: "P1",
    buildRecurrence: () => ({ mode: "after_completion", interval: 6, unit: "month" }),
  },
];

function countActiveRoutineFilters(filters: RoutinesFilters): number {
  let count = 0;
  if (filters.space_id !== undefined && filters.space_id !== null) count += 1;
  if (filters.fixture_id !== undefined && filters.fixture_id !== null) count += 1;
  if (filters.bundle_id !== undefined && filters.bundle_id !== null) count += 1;
  if (filters.contact_id !== undefined && filters.contact_id !== null) count += 1;
  if (filters.schedule_type !== undefined && filters.schedule_type !== "all") count += 1;
  if (filters.include_retired === true) count += 1;
  return count;
}

export function RoutinesView(): React.JSX.Element {
  const {
    graph,
    derived,
    today,
    inspectEntity,
    openCapture,
    completeRecurringTask,
    skipRecurringTask,
    resumeOrReopenRoutine,
    updateTaskFields,
    requestDeferEntity,
  } = useCasaOpsApp();

  const [filters, setFilters] = useState<RoutinesFilters>(DEFAULT_FILTERS);
  const [pausedExpanded, setPausedExpanded] = useState<boolean>(false);
  const [retiredExpanded, setRetiredExpanded] = useState<boolean>(false);
  const [catchUpTarget, setCatchUpTarget] = useState<{
    readonly taskId: EntityId;
    readonly mode: "resume" | "reopen";
  } | null>(null);

  const viewModel = useMemo(
    () => buildRoutinesViewModel(graph, derived, filters),
    [graph, derived, filters],
  );

  const spaces = useMemo<readonly RoutineFilterOption[]>(
    () =>
      Object.values(graph.spaces)
        .map((s) => ({ id: s.id, label: s.title }))
        .sort((a, b) => compareStringsDeterministic(a.label, b.label)),
    [graph.spaces],
  );
  const fixtures = useMemo<readonly RoutineFilterOption[]>(
    () =>
      Object.values(graph.fixtures)
        .map((f) => ({ id: f.id, label: f.title }))
        .sort((a, b) => compareStringsDeterministic(a.label, b.label)),
    [graph.fixtures],
  );
  const bundles = useMemo<readonly RoutineFilterOption[]>(
    () =>
      Object.values(graph.bundles)
        .map((b) => ({ id: b.id, label: b.title }))
        .sort((a, b) => compareStringsDeterministic(a.label, b.label)),
    [graph.bundles],
  );
  const contacts = useMemo<readonly RoutineFilterOption[]>(
    () =>
      Object.values(graph.contacts)
        .map((c) => ({ id: c.id, label: c.name }))
        .sort((a, b) => compareStringsDeterministic(a.label, b.label)),
    [graph.contacts],
  );

  const handleNewRoutine = () => {
    openCapture({
      initialEntityType: "task",
      initialRecurrence: { mode: "after_completion", interval: 3, unit: "month" },
      sourceView: "focus_routines",
    });
  };

  const handleQuickStart = (suggestion: QuickStartSuggestion) => {
    openCapture({
      initialEntityType: "task",
      initialTitle: suggestion.title,
      initialRecurrence: suggestion.buildRecurrence(today),
      initialExecutionType: suggestion.executionType,
      initialPriority: suggestion.priority,
      sourceView: "focus_routines",
    });
  };

  const handleResumeOrReopen = (taskId: EntityId, mode: "resume" | "reopen") => {
    const task = getOwnRecordValue(graph.tasks, taskId);
    if (task === undefined) {
      return;
    }
    if (mode === "reopen" || task.scheduled_date === null || task.scheduled_date < today) {
      setCatchUpTarget({ taskId, mode });
      return;
    }
    void resumeOrReopenRoutine(taskId, task.scheduled_date);
  };

  const handleSetDueDate = (taskId: EntityId, date: IsoDate) =>
    updateTaskFields(
      taskId,
      buildInitialDueDatePatch(getOwnRecordValue(graph.tasks, taskId), date),
    );

  const trimmedQuery = (filters.query ?? "").trim();
  const hasQuery = trimmedQuery.length > 0;
  const activeFilterCount = countActiveRoutineFilters(filters);
  const showRetiredSection =
    (filters.include_retired === true && viewModel.retired.length > 0) ||
    (hasQuery && viewModel.retired.length > 0);
  const isRetiredMatchesSearch = hasQuery && filters.include_retired !== true;
  const effectiveRetiredExpanded = isRetiredMatchesSearch || retiredExpanded;

  const totalMatching =
    viewModel.due_and_needs_schedule.length +
    viewModel.coming_up.length +
    viewModel.waiting_on_renovation.length +
    viewModel.paused.length +
    (showRetiredSection ? viewModel.retired.length : 0);

  const catchUpTask =
    catchUpTarget !== null ? getOwnRecordValue(graph.tasks, catchUpTarget.taskId) : undefined;

  return (
    <div className={styles.container}>
      <p className={styles.subtitle}>
        All repeating upkeep — items due within 7 days also appear in Do Now; all dates show on
        Calendar.
      </p>

      {viewModel.total_unfiltered_count === 0 ? (
        <section className={styles.emptyCard} aria-label="Routines onboarding">
          <h2 className={styles.emptyHeading}>No recurring routines yet</h2>
          <p className={styles.emptyCopy}>
            Keep your home running smoothly after renovation — set up repeating chores for filters,
            gutters, yard care, or appliances.
          </p>
          <button type="button" className={styles.primaryButton} onClick={handleNewRoutine}>
            + New Routine
          </button>

          <div className={styles.quickStartSection}>
            <p className={styles.quickStartLabel}>Quick-start ideas (opens draft in Capture)</p>
            <div className={styles.quickStartChips}>
              {QUICK_START_SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion.title}
                  type="button"
                  className={styles.quickStartChip}
                  onClick={() => handleQuickStart(suggestion)}
                >
                  <span>{suggestion.title}</span>
                  <span className={styles.quickStartMeta}>{suggestion.scheduleHint}</span>
                </button>
              ))}
            </div>
          </div>
        </section>
      ) : (
        <>
          <RoutinesFilterBar
            filters={filters}
            onChangeFilters={setFilters}
            onClearFilters={() => setFilters(DEFAULT_FILTERS)}
            onNewRoutine={handleNewRoutine}
            spaces={spaces}
            fixtures={fixtures}
            bundles={bundles}
            contacts={contacts}
            activeFilterCount={activeFilterCount}
          />

          {totalMatching === 0 ? (
            <div className={styles.emptyCard}>
              <p className={styles.emptyCopy}>No routines match your current search or filters</p>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => setFilters(DEFAULT_FILTERS)}
              >
                Clear filters
              </button>
            </div>
          ) : (
            <>
              {viewModel.due_and_needs_schedule.length > 0 ? (
                <section className={styles.section} aria-label="Due & Overdue">
                  <div className={styles.sectionHeader}>
                    <h2 className={styles.sectionTitle}>
                      Due &amp; Overdue ({viewModel.due_and_needs_schedule.length})
                    </h2>
                  </div>
                  <div className={styles.list}>
                    {viewModel.due_and_needs_schedule.map((row) => (
                      <RoutineRowCard
                        key={row.task_id}
                        row={row}
                        section="due"
                        graph={graph}
                        today={today}
                        onInspect={inspectEntity}
                        onMarkDone={completeRecurringTask}
                        onSetDueDate={handleSetDueDate}
                        onSkipCycle={skipRecurringTask}
                        onPauseRoutine={requestDeferEntity}
                        onResumeOrReopen={handleResumeOrReopen}
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              {viewModel.coming_up.length > 0 ? (
                <section className={styles.section} aria-label="Coming Up">
                  <div className={styles.sectionHeader}>
                    <h2 className={styles.sectionTitle}>
                      Coming Up ({viewModel.coming_up.length})
                    </h2>
                  </div>
                  <div className={styles.list}>
                    {viewModel.coming_up.map((row) => (
                      <RoutineRowCard
                        key={row.task_id}
                        row={row}
                        section="coming_up"
                        graph={graph}
                        today={today}
                        onInspect={inspectEntity}
                        onMarkDone={completeRecurringTask}
                        onSetDueDate={handleSetDueDate}
                        onSkipCycle={skipRecurringTask}
                        onPauseRoutine={requestDeferEntity}
                        onResumeOrReopen={handleResumeOrReopen}
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              {viewModel.waiting_on_renovation.length > 0 ? (
                <section className={styles.section} aria-label="Waiting on Renovation">
                  <div className={styles.sectionHeader}>
                    <h2 className={styles.sectionTitle}>
                      Waiting on Renovation ({viewModel.waiting_on_renovation.length})
                    </h2>
                  </div>
                  <p className={styles.subtitle}>
                    Automatically held until their renovation work finishes.
                  </p>
                  <div className={styles.list}>
                    {viewModel.waiting_on_renovation.map((row) => (
                      <RoutineRowCard
                        key={row.task_id}
                        row={row}
                        section="waiting"
                        graph={graph}
                        today={today}
                        onInspect={inspectEntity}
                        onMarkDone={completeRecurringTask}
                        onSetDueDate={handleSetDueDate}
                        onSkipCycle={skipRecurringTask}
                        onPauseRoutine={requestDeferEntity}
                        onResumeOrReopen={handleResumeOrReopen}
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              {viewModel.paused.length > 0 ? (
                <section className={styles.section} aria-label="Paused routines">
                  <button
                    type="button"
                    className={styles.collapsibleToggle}
                    aria-expanded={pausedExpanded}
                    onClick={() => setPausedExpanded((prev) => !prev)}
                  >
                    <span>Paused ({viewModel.paused.length})</span>
                    <span aria-hidden="true">{pausedExpanded ? "▾" : "▸"}</span>
                  </button>
                  {pausedExpanded ? (
                    <div className={styles.list}>
                      {viewModel.paused.map((row) => (
                        <RoutineRowCard
                          key={row.task_id}
                          row={row}
                          section="paused"
                          graph={graph}
                          today={today}
                          onInspect={inspectEntity}
                          onMarkDone={completeRecurringTask}
                          onSetDueDate={handleSetDueDate}
                          onSkipCycle={skipRecurringTask}
                          onPauseRoutine={requestDeferEntity}
                          onResumeOrReopen={handleResumeOrReopen}
                        />
                      ))}
                    </div>
                  ) : null}
                </section>
              ) : null}

              {showRetiredSection ? (
                <section className={styles.section} aria-label="Retired routines">
                  <button
                    type="button"
                    className={styles.collapsibleToggle}
                    aria-expanded={effectiveRetiredExpanded}
                    onClick={() => setRetiredExpanded((prev) => !prev)}
                  >
                    <span>
                      {isRetiredMatchesSearch
                        ? `Retired (matches search) (${viewModel.retired.length})`
                        : `Retired (${viewModel.retired.length})`}
                    </span>
                    <span aria-hidden="true">{effectiveRetiredExpanded ? "▾" : "▸"}</span>
                  </button>
                  {effectiveRetiredExpanded ? (
                    <div className={styles.list}>
                      {viewModel.retired.map((row) => (
                        <RoutineRowCard
                          key={row.task_id}
                          row={row}
                          section="retired"
                          graph={graph}
                          today={today}
                          onInspect={inspectEntity}
                          onMarkDone={completeRecurringTask}
                          onSetDueDate={handleSetDueDate}
                          onSkipCycle={skipRecurringTask}
                          onPauseRoutine={requestDeferEntity}
                          onResumeOrReopen={handleResumeOrReopen}
                        />
                      ))}
                    </div>
                  ) : null}
                </section>
              ) : null}
            </>
          )}
        </>
      )}

      {catchUpTarget !== null && catchUpTask !== undefined ? (
        <RoutineCatchUpPopover
          task={catchUpTask}
          today={today}
          mode={catchUpTarget.mode}
          onConfirm={(scheduledDate) => {
            void resumeOrReopenRoutine(catchUpTarget.taskId, scheduledDate);
            setCatchUpTarget(null);
          }}
          onClose={() => setCatchUpTarget(null)}
        />
      ) : null}
    </div>
  );
}

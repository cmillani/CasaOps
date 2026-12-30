import {
  createFilterMatchIndex,
  expandSpaceFilterIds,
  matchesBundleFilter,
  matchesContactFilter,
  matchesSpaceFilter,
  matchesTaskSearchQuery,
} from "./derive/filterMatching";
import { diffIsoDays } from "./derive/recurrence";
import {
  buildGraphIndex,
  compareIds,
  compareStringsDeterministic,
  getEntityTitle,
  getOwnRecordValue,
  isResolvedNode,
  rankPriority,
} from "./graph";
import { formatRecurrenceSummary } from "./recurrence";
import type {
  RoutineRow,
  RoutinesFilters,
  RoutinesSortMode,
  RoutinesViewModel,
} from "./recurrenceTypes";
import { compareIsoDates } from "./temporal";
import type { CasaOpsGraph, DerivedGraphState, EntityId, IsoDate } from "./types";

function compareTitleAndId(a: RoutineRow, b: RoutineRow): number {
  return compareStringsDeterministic(a.title, b.title) || compareIds(a.task_id, b.task_id);
}

function compareDueAndNeedsSchedule(a: RoutineRow, b: RoutineRow): number {
  const aDateless = a.scheduled_date === null ? 0 : 1;
  const bDateless = b.scheduled_date === null ? 0 : 1;
  if (aDateless !== bDateless) {
    return aDateless - bDateless;
  }
  if (a.scheduled_date !== null && b.scheduled_date !== null) {
    const dateDiff = compareIsoDates(a.scheduled_date, b.scheduled_date);
    if (dateDiff !== 0) {
      return dateDiff;
    }
  }
  return rankPriority(a.priority) - rankPriority(b.priority) || compareTitleAndId(a, b);
}

function compareDatedNullsLast(a: RoutineRow, b: RoutineRow): number {
  const aDateless = a.scheduled_date === null ? 1 : 0;
  const bDateless = b.scheduled_date === null ? 1 : 0;
  if (aDateless !== bDateless) {
    return aDateless - bDateless;
  }
  if (a.scheduled_date !== null && b.scheduled_date !== null) {
    const dateDiff = compareIsoDates(a.scheduled_date, b.scheduled_date);
    if (dateDiff !== 0) {
      return dateDiff;
    }
  }
  return rankPriority(a.priority) - rankPriority(b.priority) || compareTitleAndId(a, b);
}

function compareRecentlyDone(
  a: RoutineRow,
  b: RoutineRow,
  fallback: (left: RoutineRow, right: RoutineRow) => number,
): number {
  const aHasDone = a.last_completed_on !== null ? 0 : 1;
  const bHasDone = b.last_completed_on !== null ? 0 : 1;
  if (aHasDone !== bHasDone) {
    return aHasDone - bHasDone;
  }
  if (a.last_completed_on !== null && b.last_completed_on !== null) {
    const descDiff = compareIsoDates(b.last_completed_on, a.last_completed_on);
    if (descDiff !== 0) {
      return descDiff;
    }
  }
  return fallback(a, b);
}

function sortBucket(
  rows: RoutineRow[],
  sortMode: RoutinesSortMode,
  nextDueComparator: (a: RoutineRow, b: RoutineRow) => number,
): readonly RoutineRow[] {
  if (sortMode === "recently_done") {
    return rows.sort((a, b) => compareRecentlyDone(a, b, nextDueComparator));
  }
  return rows.sort(nextDueComparator);
}

/**
 * Pure view model builder for `Focus -> Routines`.
 * Partitions recurring tasks into operational maintenance sections, applies
 * Space/Fixture/Bundle/Contact/Schedule-type/Text filters, and always searches
 * retired routines when a non-empty text query is supplied.
 */
export function buildRoutinesViewModel(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  filters?: RoutinesFilters,
): RoutinesViewModel {
  const today: IsoDate = derived.today;
  const sortMode: RoutinesSortMode = filters?.sort ?? "next_due";
  const scheduleType = filters?.schedule_type ?? "all";
  const rawQuery = filters?.query?.trim() ?? "";
  const hasQuery = rawQuery.length > 0;
  const shouldIncludeRetired = filters?.include_retired === true || hasQuery;

  const index = buildGraphIndex(graph);
  const filterIndex = createFilterMatchIndex(graph);
  const expandedSpaces =
    filters?.space_id !== undefined && filters.space_id !== null
      ? expandSpaceFilterIds(graph, [filters.space_id], filterIndex)
      : null;
  const bundleSet =
    filters?.bundle_id !== undefined && filters.bundle_id !== null
      ? new Set<EntityId>([filters.bundle_id])
      : null;
  const contactSet =
    filters?.contact_id !== undefined && filters.contact_id !== null
      ? new Set<EntityId>([filters.contact_id])
      : null;
  const fixtureFilterId = filters?.fixture_id ?? null;
  const spaceMemo = new Map<EntityId, boolean>();
  const bundleMemo = new Map<EntityId, boolean>();

  let totalUnfilteredCount = 0;
  let totalUnfilteredActiveCount = 0;

  const dueAndNeedsSchedule: RoutineRow[] = [];
  const comingUp: RoutineRow[] = [];
  const waitingOnRenovation: RoutineRow[] = [];
  const paused: RoutineRow[] = [];
  const retired: RoutineRow[] = [];

  for (const task of Object.values(graph.tasks)) {
    if (task.recurrence === null || task.status === "done") {
      continue;
    }

    totalUnfilteredCount += 1;
    if (task.status !== "canceled") {
      totalUnfilteredActiveCount += 1;
    } else if (!shouldIncludeRetired) {
      continue;
    }

    if (scheduleType !== "all" && task.recurrence.mode !== scheduleType) {
      continue;
    }
    if (hasQuery && !matchesTaskSearchQuery(graph, task.id, rawQuery)) {
      continue;
    }
    if (
      expandedSpaces !== null &&
      !matchesSpaceFilter(filterIndex, task.id, expandedSpaces, spaceMemo)
    ) {
      continue;
    }
    const fixtureIds = index.taskTargets.get(task.id) ?? [];
    if (fixtureFilterId !== null && !fixtureIds.includes(fixtureFilterId)) {
      continue;
    }
    if (bundleSet !== null && !matchesBundleFilter(filterIndex, task.id, bundleSet, bundleMemo)) {
      continue;
    }
    if (contactSet !== null && !matchesContactFilter(filterIndex, derived, task.id, contactSet)) {
      continue;
    }

    const derivedTask = getOwnRecordValue(derived.tasks, task.id);
    const isBlocked = derivedTask?.is_blocked ?? false;
    const isActiveStatus = task.status === "todo" || task.status === "in_progress";
    const isFollowUpOverdue =
      task.follow_up_date !== null && task.follow_up_date <= today && isActiveStatus && !isBlocked;

    let primaryBlockerId: EntityId | null = null;
    let primaryBlockerTitle: string | null = null;
    if (isBlocked && derivedTask !== undefined) {
      const firstRoot = derivedTask.root_blockers[0];
      if (firstRoot !== undefined) {
        primaryBlockerId = firstRoot.node_id;
        primaryBlockerTitle = getEntityTitle(graph, firstRoot.node_id) ?? firstRoot.node_id;
      }
    }

    const resolvedPrereqs: { readonly id: EntityId; readonly title: string }[] = [];
    for (const targetId of index.dependsOnTargets.get(task.id) ?? []) {
      if (isResolvedNode(graph, targetId)) {
        const title = getEntityTitle(graph, targetId);
        if (title !== null) {
          resolvedPrereqs.push({ id: targetId, title });
        }
      }
    }
    resolvedPrereqs.sort(
      (a, b) => compareStringsDeterministic(a.title, b.title) || compareIds(a.id, b.id),
    );

    const spaceIdSet = new Set<EntityId>(index.entitySpaces.get(task.id) ?? []);
    for (const fixtureId of fixtureIds) {
      const fixture = getOwnRecordValue(graph.fixtures, fixtureId);
      if (fixture !== undefined) {
        spaceIdSet.add(fixture.space_id);
      }
    }
    const spaceIds = [...spaceIdSet].sort(compareIds);
    const bundleIds = [...(index.entityBundles.get(task.id) ?? [])];
    const contactIdSet = new Set<EntityId>();
    for (const edge of index.entityContacts.get(task.id) ?? []) {
      if (edge.role !== "rejected") {
        contactIdSet.add(edge.contact_id);
      }
    }
    const contactIds = [...contactIdSet].sort(compareIds);

    const row: RoutineRow = {
      task_id: task.id,
      title: task.title,
      status: task.status,
      priority: task.priority,
      execution_type: task.execution_type,
      ball_in_court: task.ball_in_court,
      recurrence: task.recurrence,
      schedule_summary: formatRecurrenceSummary(task.recurrence),
      scheduled_date: task.scheduled_date,
      follow_up_date: task.follow_up_date,
      is_follow_up_overdue: isFollowUpOverdue,
      is_blocked: isBlocked,
      primary_blocker_title: primaryBlockerTitle,
      primary_blocker_id: primaryBlockerId,
      resolved_prerequisite_titles: resolvedPrereqs.map((item) => item.title),
      recurring_urgency: derivedTask?.recurring_urgency ?? null,
      days_until_due: task.scheduled_date === null ? null : diffIsoDays(today, task.scheduled_date),
      last_completed_on: derivedTask?.last_completed_on ?? null,
      occurrence_completion_count: derivedTask?.occurrence_completion_count ?? 0,
      space_ids: spaceIds,
      fixture_ids: fixtureIds,
      bundle_ids: bundleIds,
      contact_ids: contactIds,
    };

    if (task.status === "canceled") {
      retired.push(row);
    } else if (task.status === "deferred" || derivedTask?.is_effectively_deferred === true) {
      paused.push(row);
    } else if (isBlocked) {
      waitingOnRenovation.push(row);
    } else if (task.scheduled_date === null || task.scheduled_date <= today) {
      dueAndNeedsSchedule.push(row);
    } else {
      comingUp.push(row);
    }
  }

  return {
    today,
    due_and_needs_schedule: sortBucket(dueAndNeedsSchedule, sortMode, compareDueAndNeedsSchedule),
    coming_up: sortBucket(comingUp, sortMode, compareDatedNullsLast),
    waiting_on_renovation: sortBucket(waitingOnRenovation, sortMode, compareDatedNullsLast),
    paused: sortBucket(paused, sortMode, compareDatedNullsLast),
    retired: sortBucket(retired, sortMode, compareDatedNullsLast),
    total_unfiltered_count: totalUnfilteredCount,
    total_unfiltered_active_count: totalUnfilteredActiveCount,
  };
}

import {
  compareIds,
  compareStringsDeterministic,
  type GraphIndex,
  getOwnRecordValue,
  isResolvedNode,
  rankPriority,
} from "../graph";
import { RECURRING_LEAD_WINDOW_DAYS } from "../recurrence";
import { addIsoDays, compareIsoDates, compareTimestamps } from "../temporal";
import type {
  ActionableSortMode,
  BlockableEntityType,
  CasaOpsGraph,
  DeferredQueueEntry,
  DerivedBlockableBase,
  DerivedGraphState,
  EntityId,
  FocusBadges,
  IsoDate,
  IsoTimestamp,
  NeedsNextActionEntry,
  NeedsNextActionReason,
  OperationalQueues,
  PrerequisiteCanceledReviewEntry,
  Priority,
  UpcomingDateEntry,
} from "../types";
import type { CoreDerivedState } from "./core";

const ENTITY_KIND_RANK: Readonly<Record<BlockableEntityType, number>> = {
  gate: 0,
  deliverable: 1,
  task: 2,
};

const NEEDS_NEXT_ACTION_REASON_RANK: Readonly<Record<NeedsNextActionReason, number>> = {
  stalled_on_deferred_work: 0,
  no_delivery_step_yet: 1,
};

const NEEDS_NEXT_ACTION_ENTITY_RANK: Readonly<Record<"deliverable" | "task", number>> = {
  deliverable: 0,
  task: 1,
};

interface BlockableMeta {
  readonly id: EntityId;
  readonly entity_type: BlockableEntityType;
  readonly title: string;
  readonly derived: DerivedBlockableBase;
}

function isBlockableEntity(graph: CasaOpsGraph, id: EntityId): boolean {
  return (
    Object.hasOwn(graph.gates, id) ||
    Object.hasOwn(graph.deliverables, id) ||
    Object.hasOwn(graph.tasks, id)
  );
}

function hasUnresolvedDependsOn(graph: CasaOpsGraph, index: GraphIndex, nodeId: EntityId): boolean {
  const targets = index.dependsOnTargets.get(nodeId);
  if (targets === undefined) {
    return false;
  }
  for (const targetId of targets) {
    if (isBlockableEntity(graph, targetId) && !isResolvedNode(graph, targetId)) {
      return true;
    }
  }
  return false;
}

function compareTitleAndId(aTitle: string, aId: EntityId, bTitle: string, bId: EntityId): number {
  return compareStringsDeterministic(aTitle, bTitle) || compareIds(aId, bId);
}

function compareFollowUpBand(
  aOverdue: IsoDate | null,
  aUpcoming: IsoDate | null,
  bOverdue: IsoDate | null,
  bUpcoming: IsoDate | null,
): number {
  const aBand = aOverdue !== null ? 0 : aUpcoming !== null ? 1 : 2;
  const bBand = bOverdue !== null ? 0 : bUpcoming !== null ? 1 : 2;
  if (aBand !== bBand) {
    return aBand - bBand;
  }
  if (aOverdue !== null && bOverdue !== null) {
    return compareIsoDates(aOverdue, bOverdue);
  }
  if (aUpcoming !== null && bUpcoming !== null) {
    return compareIsoDates(aUpcoming, bUpcoming);
  }
  return 0;
}

function computeEffectiveOverdueDate(
  graph: CasaOpsGraph,
  ownFollowUpDate: IsoDate | null,
  overduePushedGateIds: readonly EntityId[],
  today: IsoDate,
): IsoDate | null {
  let minOverdue: IsoDate | null =
    ownFollowUpDate !== null && ownFollowUpDate <= today ? ownFollowUpDate : null;

  for (const gateId of overduePushedGateIds) {
    const gate = getOwnRecordValue(graph.gates, gateId);
    if (gate !== undefined && gate.follow_up_date !== null && gate.follow_up_date <= today) {
      if (minOverdue === null || compareIsoDates(gate.follow_up_date, minOverdue) < 0) {
        minOverdue = gate.follow_up_date;
      }
    }
  }

  return minOverdue;
}

function buildCancellationReviewEntry(
  meta: BlockableMeta,
  index: GraphIndex,
): PrerequisiteCanceledReviewEntry | null {
  if (meta.derived.is_resolved || meta.derived.is_effectively_deferred) {
    return null;
  }
  const reviews = index.activeCancellationReviewsByDependent.get(meta.id);
  if (reviews === undefined || reviews.length === 0) {
    return null;
  }

  const reviewIds = Array.from(new Set(reviews.map((review) => review.id))).sort(compareIds);
  const canceledPrereqIds = Array.from(
    new Set(reviews.map((review) => review.canceled_prerequisite_id)),
  ).sort(compareIds);

  const firstReview = reviews[0];
  if (firstReview === undefined) {
    return null;
  }

  let latestCanceledAt: IsoTimestamp = firstReview.canceled_at;
  let latestReviewId: EntityId = firstReview.id;
  for (const review of reviews) {
    const cmp = compareTimestamps(review.canceled_at, latestCanceledAt);
    if (cmp > 0 || (cmp === 0 && compareIds(review.id, latestReviewId) < 0)) {
      latestCanceledAt = review.canceled_at;
      latestReviewId = review.id;
    }
  }

  return {
    entity_id: meta.id,
    entity_type: meta.entity_type,
    review_ids: reviewIds,
    canceled_prerequisite_ids: canceledPrereqIds,
    latest_canceled_at: latestCanceledAt,
  };
}

/**
 * Computes all 9 deterministic operational queues and Focus badge counts from core derived state.
 */
export function computeOperationalQueuesAndBadges(
  graph: CasaOpsGraph,
  index: GraphIndex,
  core: CoreDerivedState,
  today: IsoDate,
): { readonly queues: OperationalQueues; readonly focus_badges: FocusBadges } {
  const readyItems: BlockableMeta[] = [];
  const needsNextActionItems: {
    readonly entry: NeedsNextActionEntry;
    readonly title: string;
    readonly derived: DerivedBlockableBase;
  }[] = [];
  const reviewItems: {
    readonly entry: PrerequisiteCanceledReviewEntry;
    readonly title: string;
    readonly derived: DerivedBlockableBase;
  }[] = [];
  const actionableItems: {
    readonly id: EntityId;
    readonly title: string;
    readonly is_in_progress: boolean;
    readonly derived: DerivedBlockableBase;
  }[] = [];
  const waitingItems: {
    readonly id: EntityId;
    readonly title: string;
    readonly effective_overdue_date: IsoDate | null;
    readonly upcoming_follow_up_date: IsoDate | null;
    readonly is_overdue_for_badge: boolean;
    readonly derived: DerivedBlockableBase;
  }[] = [];
  const upcomingDateItems: {
    readonly entry: UpcomingDateEntry;
    readonly title: string;
    readonly derived: DerivedBlockableBase;
  }[] = [];
  const upcomingRoutineItems: {
    readonly id: EntityId;
    readonly title: string;
    readonly scheduled_date: IsoDate;
    readonly derived: DerivedBlockableBase;
  }[] = [];
  const leadWindowEnd = addIsoDays(today, RECURRING_LEAD_WINDOW_DAYS);
  const passiveWatchItems: {
    readonly id: EntityId;
    readonly title: string;
    readonly overdue_date: IsoDate | null;
    readonly upcoming_date: IsoDate | null;
    readonly derived: DerivedBlockableBase;
  }[] = [];
  const blockedItems: BlockableMeta[] = [];

  // Map deferred node ID -> unresolved non-deferred dependents whose root_blockers reference it
  const activeBlockedDependentsByDeferredId = new Map<EntityId, Set<EntityId>>();
  const recordActiveDependents = (derivedNode: DerivedBlockableBase): void => {
    if (derivedNode.is_resolved || derivedNode.is_effectively_deferred) {
      return;
    }
    for (const blocker of derivedNode.root_blockers) {
      if (blocker.kind !== "deferred_dependency") {
        continue;
      }
      let dependents = activeBlockedDependentsByDeferredId.get(blocker.node_id);
      if (dependents === undefined) {
        dependents = new Set<EntityId>();
        activeBlockedDependentsByDeferredId.set(blocker.node_id, dependents);
      }
      dependents.add(derivedNode.id);
    }
  };

  // Partition Gates
  for (const gate of Object.values(graph.gates)) {
    const derived = getOwnRecordValue(core.gates, gate.id);
    if (derived === undefined || derived.is_resolved) {
      continue;
    }

    const meta: BlockableMeta = {
      id: gate.id,
      entity_type: "gate",
      title: gate.title,
      derived,
    };
    recordActiveDependents(derived);

    const reviewEntry = buildCancellationReviewEntry(meta, index);
    if (reviewEntry !== null) {
      reviewItems.push({ entry: reviewEntry, title: gate.title, derived });
    }

    if (derived.is_blocked) {
      const isDateOnlyBlockedGate =
        gate.unlock_date !== null &&
        gate.unlock_date > today &&
        !hasUnresolvedDependsOn(graph, index, gate.id);
      if (isDateOnlyBlockedGate && gate.unlock_date !== null) {
        upcomingDateItems.push({
          entry: {
            gate_id: gate.id,
            unlock_date: gate.unlock_date,
            is_rollup_umbrella: derived.is_rollup_umbrella,
            locked_sub_gate_count: derived.locked_sub_gate_count,
          },
          title: gate.title,
          derived,
        });
      } else {
        blockedItems.push(meta);
      }
      continue;
    }

    if (derived.is_ready_to_unlock) {
      readyItems.push(meta);
      continue;
    }

    if (derived.locked_sub_gate_count > 0 || derived.is_delegated) {
      // Active rollup umbrella gate or delegated leaf gate
      continue;
    }

    if (gate.ball_in_court === "me") {
      actionableItems.push({
        id: gate.id,
        title: gate.title,
        is_in_progress: false,
        derived,
      });
    } else if (gate.ball_in_court === "external") {
      const overdueDate =
        gate.follow_up_date !== null && gate.follow_up_date <= today ? gate.follow_up_date : null;
      const upcomingDate =
        gate.follow_up_date !== null && gate.follow_up_date > today ? gate.follow_up_date : null;
      waitingItems.push({
        id: gate.id,
        title: gate.title,
        effective_overdue_date: overdueDate,
        upcoming_follow_up_date: upcomingDate,
        is_overdue_for_badge: overdueDate !== null,
        derived,
      });
    } else {
      const overdueDate =
        gate.follow_up_date !== null && gate.follow_up_date <= today ? gate.follow_up_date : null;
      const upcomingDate =
        gate.follow_up_date !== null && gate.follow_up_date > today ? gate.follow_up_date : null;
      passiveWatchItems.push({
        id: gate.id,
        title: gate.title,
        overdue_date: overdueDate,
        upcoming_date: upcomingDate,
        derived,
      });
    }
  }

  // Partition Deliverables
  const deferredCandidates: {
    readonly id: EntityId;
    readonly entity_type: "deliverable" | "task";
    readonly title: string;
    readonly own_priority: Priority;
    readonly derived: DerivedBlockableBase;
  }[] = [];

  for (const deliverable of Object.values(graph.deliverables)) {
    const derived = getOwnRecordValue(core.deliverables, deliverable.id);
    if (derived === undefined || derived.is_resolved) {
      continue;
    }

    const meta: BlockableMeta = {
      id: deliverable.id,
      entity_type: "deliverable",
      title: deliverable.title,
      derived,
    };
    recordActiveDependents(derived);

    if (derived.is_effectively_deferred) {
      deferredCandidates.push({
        id: deliverable.id,
        entity_type: "deliverable",
        title: deliverable.title,
        own_priority: deliverable.priority,
        derived,
      });
      continue;
    }

    const reviewEntry = buildCancellationReviewEntry(meta, index);
    if (reviewEntry !== null) {
      reviewItems.push({ entry: reviewEntry, title: deliverable.title, derived });
    }

    if (derived.is_blocked) {
      blockedItems.push(meta);
      continue;
    }

    if (derived.is_ready_to_complete) {
      readyItems.push(meta);
      continue;
    }

    if (
      derived.unresolved_fulfills_count > 0 &&
      derived.deferred_fulfills_ids.length === derived.unresolved_fulfills_count
    ) {
      needsNextActionItems.push({
        entry: {
          entity_id: deliverable.id,
          entity_type: "deliverable",
          reason: "stalled_on_deferred_work",
        },
        title: deliverable.title,
        derived,
      });
    } else if (derived.unresolved_fulfills_count === 0 && derived.done_delivery_task_count === 0) {
      needsNextActionItems.push({
        entry: {
          entity_id: deliverable.id,
          entity_type: "deliverable",
          reason: "no_delivery_step_yet",
        },
        title: deliverable.title,
        derived,
      });
    }
  }

  // Partition Tasks
  for (const task of Object.values(graph.tasks)) {
    const derived = getOwnRecordValue(core.tasks, task.id);
    if (derived === undefined || derived.is_resolved) {
      continue;
    }

    const meta: BlockableMeta = {
      id: task.id,
      entity_type: "task",
      title: task.title,
      derived,
    };
    recordActiveDependents(derived);

    if (derived.is_effectively_deferred) {
      deferredCandidates.push({
        id: task.id,
        entity_type: "task",
        title: task.title,
        own_priority: task.priority,
        derived,
      });
      continue;
    }

    const reviewEntry = buildCancellationReviewEntry(meta, index);
    if (reviewEntry !== null) {
      reviewItems.push({ entry: reviewEntry, title: task.title, derived });
    }

    if (derived.is_blocked) {
      blockedItems.push(meta);
      continue;
    }

    if (derived.is_ready_to_complete) {
      readyItems.push(meta);
      continue;
    }

    if (derived.unresolved_child_count > 0) {
      if (
        (task.status === "todo" || task.status === "in_progress") &&
        derived.deferred_child_ids.length === derived.unresolved_child_count
      ) {
        needsNextActionItems.push({
          entry: {
            entity_id: task.id,
            entity_type: "task",
            reason: "stalled_on_deferred_work",
          },
          title: task.title,
          derived,
        });
      }
      // Active rollup parent task with >= 1 non-deferred child
      continue;
    }

    // Leaf task (0 unresolved children & 0 done children, including all-children-canceled parents)
    if (task.ball_in_court === "me") {
      if (
        task.recurrence !== null &&
        task.status === "todo" &&
        task.scheduled_date !== null &&
        task.scheduled_date > leadWindowEnd
      ) {
        upcomingRoutineItems.push({
          id: task.id,
          title: task.title,
          scheduled_date: task.scheduled_date,
          derived,
        });
      } else {
        actionableItems.push({
          id: task.id,
          title: task.title,
          is_in_progress: task.status === "in_progress",
          derived,
        });
      }
    } else {
      const effectiveOverdueDate = computeEffectiveOverdueDate(
        graph,
        task.follow_up_date,
        derived.overdue_pushed_gate_ids,
        today,
      );
      const upcomingFollowUpDate =
        task.follow_up_date !== null && task.follow_up_date > today ? task.follow_up_date : null;
      const isOverdueForBadge =
        (task.follow_up_date !== null && task.follow_up_date <= today) ||
        derived.overdue_pushed_gate_ids.length > 0;
      waitingItems.push({
        id: task.id,
        title: task.title,
        effective_overdue_date: effectiveOverdueDate,
        upcoming_follow_up_date: upcomingFollowUpDate,
        is_overdue_for_badge: isOverdueForBadge,
        derived,
      });
    }
  }

  // Deterministic sorting for all operational queues
  readyItems.sort(
    (a, b) =>
      rankPriority(a.derived.effective_priority) - rankPriority(b.derived.effective_priority) ||
      b.derived.blast_radius.total - a.derived.blast_radius.total ||
      ENTITY_KIND_RANK[a.entity_type] - ENTITY_KIND_RANK[b.entity_type] ||
      compareTitleAndId(a.title, a.id, b.title, b.id),
  );

  needsNextActionItems.sort(
    (a, b) =>
      rankPriority(a.derived.effective_priority) - rankPriority(b.derived.effective_priority) ||
      NEEDS_NEXT_ACTION_REASON_RANK[a.entry.reason] -
        NEEDS_NEXT_ACTION_REASON_RANK[b.entry.reason] ||
      b.derived.blast_radius.total - a.derived.blast_radius.total ||
      NEEDS_NEXT_ACTION_ENTITY_RANK[a.entry.entity_type] -
        NEEDS_NEXT_ACTION_ENTITY_RANK[b.entry.entity_type] ||
      compareTitleAndId(a.title, a.entry.entity_id, b.title, b.entry.entity_id),
  );

  reviewItems.sort(
    (a, b) =>
      (a.derived.is_blocked ? 1 : 0) - (b.derived.is_blocked ? 1 : 0) ||
      rankPriority(a.derived.effective_priority) - rankPriority(b.derived.effective_priority) ||
      compareTimestamps(b.entry.latest_canceled_at, a.entry.latest_canceled_at) ||
      compareTitleAndId(a.title, a.entry.entity_id, b.title, b.entry.entity_id),
  );

  actionableItems.sort(
    (a, b) =>
      rankPriority(a.derived.effective_priority) - rankPriority(b.derived.effective_priority) ||
      b.derived.blast_radius.total - a.derived.blast_radius.total ||
      (a.is_in_progress ? 0 : 1) - (b.is_in_progress ? 0 : 1) ||
      compareTitleAndId(a.title, a.id, b.title, b.id),
  );

  waitingItems.sort(
    (a, b) =>
      compareFollowUpBand(
        a.effective_overdue_date,
        a.upcoming_follow_up_date,
        b.effective_overdue_date,
        b.upcoming_follow_up_date,
      ) ||
      rankPriority(a.derived.effective_priority) - rankPriority(b.derived.effective_priority) ||
      b.derived.blast_radius.total - a.derived.blast_radius.total ||
      compareTitleAndId(a.title, a.id, b.title, b.id),
  );

  upcomingDateItems.sort(
    (a, b) =>
      compareIsoDates(a.entry.unlock_date, b.entry.unlock_date) ||
      rankPriority(a.derived.effective_priority) - rankPriority(b.derived.effective_priority) ||
      b.derived.blast_radius.total - a.derived.blast_radius.total ||
      compareTitleAndId(a.title, a.entry.gate_id, b.title, b.entry.gate_id),
  );

  upcomingRoutineItems.sort(
    (a, b) =>
      compareIsoDates(a.scheduled_date, b.scheduled_date) ||
      rankPriority(a.derived.effective_priority) - rankPriority(b.derived.effective_priority) ||
      compareTitleAndId(a.title, a.id, b.title, b.id),
  );

  passiveWatchItems.sort(
    (a, b) =>
      compareFollowUpBand(a.overdue_date, a.upcoming_date, b.overdue_date, b.upcoming_date) ||
      rankPriority(a.derived.effective_priority) - rankPriority(b.derived.effective_priority) ||
      b.derived.blast_radius.total - a.derived.blast_radius.total ||
      compareTitleAndId(a.title, a.id, b.title, b.id),
  );

  blockedItems.sort(
    (a, b) =>
      rankPriority(a.derived.effective_priority) - rankPriority(b.derived.effective_priority) ||
      (a.derived.is_date_only_wait ? 1 : 0) - (b.derived.is_date_only_wait ? 1 : 0) ||
      b.derived.blast_radius.total - a.derived.blast_radius.total ||
      compareTitleAndId(a.title, a.id, b.title, b.id),
  );

  const deferredItems = deferredCandidates.map((candidate) => {
    const activeBlockedIds = Array.from(
      activeBlockedDependentsByDeferredId.get(candidate.id) ?? [],
    ).sort(compareIds);
    const entry: DeferredQueueEntry = {
      entity_id: candidate.id,
      entity_type: candidate.entity_type,
      active_blocked_dependent_ids: activeBlockedIds,
    };
    return {
      entry,
      title: candidate.title,
      own_priority: candidate.own_priority,
      derived: candidate.derived,
    };
  });

  deferredItems.sort((a, b) => {
    const aHasDependents = a.entry.active_blocked_dependent_ids.length > 0;
    const bHasDependents = b.entry.active_blocked_dependent_ids.length > 0;
    if (aHasDependents !== bHasDependents) {
      return aHasDependents ? -1 : 1;
    }
    if (aHasDependents && bHasDependents) {
      const relayedCmp =
        rankPriority(a.derived.effective_priority) - rankPriority(b.derived.effective_priority);
      if (relayedCmp !== 0) {
        return relayedCmp;
      }
      const countCmp =
        b.entry.active_blocked_dependent_ids.length - a.entry.active_blocked_dependent_ids.length;
      if (countCmp !== 0) {
        return countCmp;
      }
    }
    return (
      rankPriority(a.own_priority) - rankPriority(b.own_priority) ||
      compareTitleAndId(a.title, a.entry.entity_id, b.title, b.entry.entity_id)
    );
  });

  const passiveWatchOverdueCount = passiveWatchItems.reduce(
    (count, item) => (item.overdue_date !== null ? count + 1 : count),
    0,
  );
  const waitingDirectOrPushedOverdueCount = waitingItems.reduce(
    (count, item) => (item.is_overdue_for_badge ? count + 1 : count),
    0,
  );
  const deferredConflictCount = deferredItems.reduce(
    (count, item) => (item.entry.active_blocked_dependent_ids.length > 0 ? count + 1 : count),
    0,
  );

  const queues: OperationalQueues = {
    ready_to_complete_or_unlock: readyItems.map((item) => item.id),
    needs_next_action: needsNextActionItems.map((item) => item.entry),
    prerequisite_canceled_review: reviewItems.map((item) => item.entry),
    actionable_now: actionableItems.map((item) => item.id),
    waiting_on_third_parties: waitingItems.map((item) => item.id),
    upcoming_dates: upcomingDateItems.map((item) => item.entry),
    upcoming_routines: upcomingRoutineItems.map((item) => item.id),
    passive_watch: passiveWatchItems.map((item) => item.id),
    blocked: blockedItems.map((item) => item.id),
    deferred: deferredItems.map((item) => item.entry),
  };

  const focus_badges: FocusBadges = {
    passive_watch_overdue_count: passiveWatchOverdueCount,
    waiting_overdue_count: waitingDirectOrPushedOverdueCount + passiveWatchOverdueCount,
    deferred_conflict_count: deferredConflictCount,
  };

  return { queues, focus_badges };
}

function getDerivedBlockableBase(
  derived: DerivedGraphState,
  id: EntityId,
): DerivedBlockableBase | undefined {
  return (
    getOwnRecordValue(derived.tasks, id) ??
    getOwnRecordValue(derived.gates, id) ??
    getOwnRecordValue(derived.deliverables, id)
  );
}

/**
 * Returns `derived.queues.actionable_now` sorted in the requested mode while preserving
 * exact `in_progress` -> title -> id tie-breaking from the canonical `priority_first` order.
 */
export function sortActionableNow(
  derived: DerivedGraphState,
  mode: ActionableSortMode,
): readonly EntityId[] {
  const baseList = derived.queues.actionable_now;
  if (mode === "priority_first") {
    return [...baseList];
  }

  return baseList
    .map((id, index) => ({
      id,
      index,
      node: getDerivedBlockableBase(derived, id),
    }))
    .sort((a, b) => {
      const blastDiff = (b.node?.blast_radius.total ?? 0) - (a.node?.blast_radius.total ?? 0);
      if (blastDiff !== 0) {
        return blastDiff;
      }
      const priorityDiff =
        rankPriority(a.node?.effective_priority ?? "P3") -
        rankPriority(b.node?.effective_priority ?? "P3");
      if (priorityDiff !== 0) {
        return priorityDiff;
      }
      return a.index - b.index;
    })
    .map((item) => item.id);
}

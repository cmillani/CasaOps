import type React from "react";
import {
  type CasaOpsGraph,
  type DerivedBlockableBase,
  type DerivedGraphState,
  type DerivedTaskState,
  type EntityId,
  getEntityTitle,
  getOwnRecordValue,
  type IsoDate,
  type Priority,
} from "../../domain";
import { computeScheduleConflict } from "../../domain/calendar";
import { type DateTone, diffIsoDays, formatCheckInDate, formatShortDate } from "../format/dates";
import { ENTITY_TYPE_LABELS, EXECUTION_TYPE_LABELS, formatPriorityTooltip } from "../format/labels";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import { RoutineSchedulePill } from "./DoNowRoutineHelpers";
import styles from "./QueueRow.module.css";

export interface QueueRowProps {
  readonly entityId: EntityId;
  readonly showUnlockSingle?: boolean;
  readonly dateContext?: "do-now" | "waiting" | "none";
  readonly isDeferredDisplay?: boolean;
  readonly subtitle?: React.ReactNode;
  readonly extraBadges?: React.ReactNode;
  readonly contactAttribution?: React.ReactNode;
  readonly actions: React.ReactNode;
}

interface BreadcrumbItem {
  readonly key: string;
  readonly label: string;
  readonly targetId: EntityId;
  readonly isOverdue?: boolean;
}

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

function getDateToneClass(tone: DateTone): string {
  switch (tone) {
    case "overdue":
      return styles.dateOverdue ?? "";
    case "nudge":
      return styles.dateNudge ?? "";
    case "neutral":
      return styles.dateNeutral ?? "";
    case "calendar":
      return styles.dateCalendar ?? "";
    case "ready":
      return styles.dateReady ?? "";
  }
}

function collectTaskInheritedSpaces(entityId: EntityId, graph: CasaOpsGraph): readonly EntityId[] {
  const task = getOwnRecordValue(graph.tasks, entityId);
  if (task === undefined) {
    return [];
  }

  const seen = new Set<EntityId>();
  const result: EntityId[] = [];

  // Walk ancestor tasks
  const visitedTasks = new Set<EntityId>([entityId]);
  let parentId = task.parent_id;
  while (parentId !== null && !visitedTasks.has(parentId)) {
    visitedTasks.add(parentId);
    for (const edge of graph.edges.in_space) {
      if (edge.entity_id === parentId && !seen.has(edge.space_id)) {
        seen.add(edge.space_id);
        result.push(edge.space_id);
      }
    }
    parentId = getOwnRecordValue(graph.tasks, parentId)?.parent_id ?? null;
  }

  if (result.length > 0) {
    return result;
  }

  // Fallback to non-canceled fulfilled deliverables
  for (const edge of graph.edges.fulfills) {
    if (edge.task_id !== entityId) {
      continue;
    }
    const deliv = getOwnRecordValue(graph.deliverables, edge.deliverable_id);
    if (deliv === undefined || deliv.status === "canceled") {
      continue;
    }
    for (const spEdge of graph.edges.in_space) {
      if (spEdge.entity_id === deliv.id && !seen.has(spEdge.space_id)) {
        seen.add(spEdge.space_id);
        result.push(spEdge.space_id);
      }
    }
  }

  return result;
}

function buildPrioritizedBreadcrumbs(
  entityId: EntityId,
  graph: CasaOpsGraph,
  derivedTask: DerivedTaskState | undefined,
): readonly BreadcrumbItem[] {
  const items: BreadcrumbItem[] = [];
  const task = getOwnRecordValue(graph.tasks, entityId);
  const gate = getOwnRecordValue(graph.gates, entityId);
  const overduePushedSet = new Set<EntityId>(derivedTask?.overdue_pushed_gate_ids ?? []);

  // 1. Pushes: <Gate>
  if (task !== undefined) {
    const seenGates = new Set<EntityId>();
    for (const edge of graph.edges.advances) {
      if (edge.task_id === entityId && !seenGates.has(edge.gate_id)) {
        const pushedGate = getOwnRecordValue(graph.gates, edge.gate_id);
        if (pushedGate !== undefined) {
          seenGates.add(edge.gate_id);
          items.push({
            key: `pushes:${pushedGate.id}`,
            label: `Pushes: ${pushedGate.title}`,
            targetId: pushedGate.id,
            isOverdue: overduePushedSet.has(pushedGate.id),
          });
        }
      }
    }
  }

  // 2. Part of: <Parent Task> or <Parent Gate>
  if (task !== undefined && task.parent_id !== null) {
    const parentTask = getOwnRecordValue(graph.tasks, task.parent_id);
    if (parentTask !== undefined) {
      items.push({
        key: `parent:${parentTask.id}`,
        label: `Part of: ${parentTask.title}`,
        targetId: parentTask.id,
      });
    }
  } else if (gate !== undefined && gate.parent_id !== null) {
    const parentGate = getOwnRecordValue(graph.gates, gate.parent_id);
    if (parentGate !== undefined) {
      items.push({
        key: `parent:${parentGate.id}`,
        label: `Part of: ${parentGate.title}`,
        targetId: parentGate.id,
      });
    }
  }

  // 3. Delivers: <Deliverable>
  if (task !== undefined) {
    const seenDelivs = new Set<EntityId>();
    for (const edge of graph.edges.fulfills) {
      if (edge.task_id === entityId && !seenDelivs.has(edge.deliverable_id)) {
        const deliv = getOwnRecordValue(graph.deliverables, edge.deliverable_id);
        if (deliv !== undefined && deliv.status !== "canceled") {
          seenDelivs.add(deliv.id);
          items.push({
            key: `delivers:${deliv.id}`,
            label: `Delivers: ${deliv.title}`,
            targetId: deliv.id,
          });
        }
      }
    }
  }

  // 4. Space chip(s) (direct first; inherited for room-agnostic tasks)
  const directSpaces: EntityId[] = [];
  const seenSpaces = new Set<EntityId>();
  for (const edge of graph.edges.in_space) {
    if (edge.entity_id === entityId && !seenSpaces.has(edge.space_id)) {
      seenSpaces.add(edge.space_id);
      directSpaces.push(edge.space_id);
    }
  }
  const resolvedSpaceIds =
    directSpaces.length > 0
      ? directSpaces
      : task !== undefined
        ? collectTaskInheritedSpaces(entityId, graph)
        : [];
  for (const spaceId of resolvedSpaceIds) {
    const space = getOwnRecordValue(graph.spaces, spaceId);
    if (space !== undefined) {
      items.push({
        key: `space:${space.id}`,
        label: space.title,
        targetId: space.id,
      });
    }
  }

  // 5. Bundle chip(s)
  const seenBundles = new Set<EntityId>();
  for (const edge of graph.edges.in_bundle) {
    if (edge.entity_id === entityId && !seenBundles.has(edge.bundle_id)) {
      const bundle = getOwnRecordValue(graph.bundles, edge.bundle_id);
      if (bundle !== undefined) {
        seenBundles.add(bundle.id);
        items.push({
          key: `bundle:${bundle.id}`,
          label: bundle.title,
          targetId: bundle.id,
        });
      }
    }
  }

  return items;
}

function resolveDateChip(
  entityId: EntityId,
  dateContext: "do-now" | "waiting" | "none",
  graph: CasaOpsGraph,
  derivedTask: DerivedTaskState | undefined,
  today: IsoDate,
): { readonly text: string; readonly tone: DateTone } | null {
  if (dateContext === "none") {
    return null;
  }

  const task = getOwnRecordValue(graph.tasks, entityId);
  const gate = getOwnRecordValue(graph.gates, entityId);
  const ownDate = task?.follow_up_date ?? gate?.follow_up_date ?? null;

  if (dateContext === "do-now") {
    if (ownDate === null) {
      return null;
    }
    const formatted = formatCheckInDate(ownDate, today, "do-now");
    return { text: formatted.text, tone: formatted.tone };
  }

  // Waiting date display precedence (§4.3A)
  if (ownDate !== null && diffIsoDays(ownDate, today) <= 0) {
    const formatted = formatCheckInDate(ownDate, today, "waiting");
    return { text: formatted.text, tone: formatted.tone };
  }

  if (
    task !== undefined &&
    derivedTask !== undefined &&
    derivedTask.overdue_pushed_gate_ids.length > 0
  ) {
    let earliestGate: {
      readonly id: EntityId;
      readonly title: string;
      readonly date: IsoDate;
    } | null = null;
    for (const gateId of derivedTask.overdue_pushed_gate_ids) {
      const pushedGate = getOwnRecordValue(graph.gates, gateId);
      if (pushedGate === undefined || pushedGate.follow_up_date === null) {
        continue;
      }
      if (
        earliestGate === null ||
        pushedGate.follow_up_date < earliestGate.date ||
        (pushedGate.follow_up_date === earliestGate.date && pushedGate.id < earliestGate.id)
      ) {
        earliestGate = {
          id: pushedGate.id,
          title: pushedGate.title,
          date: pushedGate.follow_up_date,
        };
      }
    }
    if (earliestGate !== null) {
      const diff = diffIsoDays(earliestGate.date, today);
      const label =
        diff < 0
          ? `Overdue ${Math.abs(diff)}d · via ${earliestGate.title}`
          : `Due today · via ${earliestGate.title}`;
      return { text: label, tone: "overdue" };
    }
  }

  if (ownDate !== null) {
    const formatted = formatCheckInDate(ownDate, today, "waiting");
    return { text: formatted.text, tone: formatted.tone };
  }

  return null;
}

interface RowDateChip {
  readonly key: string;
  readonly text: string;
  readonly tone: DateTone;
}

function resolveScheduledChip(
  entityId: EntityId,
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  today: IsoDate,
): RowDateChip | null {
  const task = getOwnRecordValue(graph.tasks, entityId);
  const derivedTask = getOwnRecordValue(derived.tasks, entityId);
  if (
    task === undefined ||
    derivedTask === undefined ||
    task.scheduled_date === null ||
    (task.status !== "todo" && task.status !== "in_progress") ||
    derivedTask.is_effectively_deferred
  ) {
    return null;
  }

  const shortDate = formatShortDate(task.scheduled_date, today);
  if (derivedTask.is_blocked && computeScheduleConflict(graph, derived, task.id) !== null) {
    return {
      key: `scheduled-clash:${task.scheduled_date}`,
      text: `Scheduled ${shortDate} · date clash`,
      tone: "nudge",
    };
  }
  if (task.scheduled_date < today) {
    return {
      key: `scheduled-overdue:${task.scheduled_date}`,
      text: `Scheduled · Overdue (${shortDate})`,
      tone: "overdue",
    };
  }
  if (task.scheduled_date === today) {
    return {
      key: `scheduled-today:${task.scheduled_date}`,
      text: "Scheduled · Today",
      tone: "calendar",
    };
  }
  return {
    key: `scheduled-future:${task.scheduled_date}`,
    text: `Scheduled · ${shortDate}`,
    tone: "neutral",
  };
}

function resolveDeferredDateChips(
  entityId: EntityId,
  graph: CasaOpsGraph,
  today: IsoDate,
): readonly RowDateChip[] {
  const task = getOwnRecordValue(graph.tasks, entityId);
  const gate = getOwnRecordValue(graph.gates, entityId);
  const dates: IsoDate[] = [];
  if (task?.scheduled_date !== undefined && task.scheduled_date !== null) {
    dates.push(task.scheduled_date);
  }
  const followUp = task?.follow_up_date ?? gate?.follow_up_date ?? null;
  if (followUp !== null && !dates.includes(followUp)) {
    dates.push(followUp);
  }
  return dates.map((iso) => ({
    key: `paused-date:${iso}`,
    text: `Paused · ${formatShortDate(iso, today)}`,
    tone: "neutral" as const,
  }));
}

export function QueueRow({
  entityId,
  showUnlockSingle = false,
  dateContext = "none",
  isDeferredDisplay = false,
  subtitle,
  extraBadges,
  contactAttribution,
  actions,
}: QueueRowProps): React.JSX.Element | null {
  const { graph, derived, today, inspectEntity } = useCasaOpsApp();
  const isDesktop = useIsDesktop();

  const task = getOwnRecordValue(graph.tasks, entityId);
  const gate = getOwnRecordValue(graph.gates, entityId);
  const deliverable = getOwnRecordValue(graph.deliverables, entityId);

  const entity = task ?? gate ?? deliverable;
  if (entity === undefined) {
    return null;
  }

  const derivedTask = getOwnRecordValue(derived.tasks, entityId);
  const derivedGate = getOwnRecordValue(derived.gates, entityId);
  const derivedDeliverable = getOwnRecordValue(derived.deliverables, entityId);
  const derivedNode: DerivedBlockableBase | undefined =
    derivedTask ?? derivedGate ?? derivedDeliverable;

  if (derivedNode === undefined) {
    return null;
  }

  const entityKind = task !== undefined ? "task" : gate !== undefined ? "gate" : "deliverable";
  const prioritySourceTitle =
    derivedNode.priority_source_id !== null
      ? getEntityTitle(graph, derivedNode.priority_source_id)
      : null;
  const priorityTooltip = formatPriorityTooltip(
    derivedNode.effective_priority,
    derivedNode.is_priority_inherited,
    prioritySourceTitle,
  );
  const priorityDisplay = derivedNode.is_priority_inherited
    ? `${derivedNode.effective_priority} · raised`
    : derivedNode.effective_priority;

  const unlockThreshold = showUnlockSingle ? 1 : 2;
  const showUnlocks = derivedNode.blast_radius.total >= unlockThreshold;

  const breadcrumbs = buildPrioritizedBreadcrumbs(entityId, graph, derivedTask);
  const breadcrumbCap = isDesktop ? 3 : 2;
  const visibleBreadcrumbs = breadcrumbs.slice(0, breadcrumbCap);
  const hiddenBreadcrumbCount = Math.max(0, breadcrumbs.length - visibleBreadcrumbs.length);

  const dateChips: RowDateChip[] = [];
  if (isDeferredDisplay) {
    dateChips.push(...resolveDeferredDateChips(entityId, graph, today));
  } else {
    if (
      task !== undefined &&
      task.recurrence !== null &&
      derivedTask?.recurring_urgency === "needs_schedule"
    ) {
      dateChips.push({
        key: "needs-schedule",
        text: "Needs due date",
        tone: "nudge",
      });
    }
    const scheduledChip = resolveScheduledChip(entityId, graph, derived, today);
    if (scheduledChip !== null) {
      dateChips.push(scheduledChip);
    }
    const followUpChip = resolveDateChip(entityId, dateContext, graph, derivedTask, today);
    if (followUpChip !== null) {
      dateChips.push({
        key: `followup:${followUpChip.text}`,
        text: followUpChip.text,
        tone: followUpChip.tone,
      });
    }
  }

  const hasContextLine =
    visibleBreadcrumbs.length > 0 || dateChips.length > 0 || contactAttribution !== undefined;

  return (
    <article className={styles.row} data-entity-id={entityId}>
      <div className={styles.body}>
        <div className={styles.metaLine}>
          <span
            role="note"
            className={`${styles.priorityBadge} ${getPriorityClass(derivedNode.effective_priority)}`}
            title={priorityTooltip}
            aria-label={priorityTooltip}
          >
            {priorityDisplay}
          </span>
          {entityKind !== "task" ? (
            <span className={styles.entityChip}>{ENTITY_TYPE_LABELS[entityKind]}</span>
          ) : (
            <span className={styles.execChip}>
              {EXECUTION_TYPE_LABELS[task?.execution_type ?? "tbd"]}
            </span>
          )}
          {task !== undefined && task.recurrence !== null ? (
            <RoutineSchedulePill recurrence={task.recurrence} />
          ) : null}
          {showUnlocks ? (
            <span className={styles.unlocksBadge}>Unlocks {derivedNode.blast_radius.total}</span>
          ) : null}
        </div>

        <div className={styles.titleLine}>
          <button
            type="button"
            className={styles.titleButton}
            onClick={() => inspectEntity(entityId)}
          >
            {entity.title}
          </button>
          {task?.status === "in_progress" ? (
            <span className={styles.inProgressBadge}>
              <span className={styles.inProgressDot} aria-hidden="true" />
              In Progress
            </span>
          ) : null}
        </div>

        {subtitle !== undefined && subtitle !== null ? (
          <div className={styles.subtitle}>{subtitle}</div>
        ) : null}

        {extraBadges !== undefined && extraBadges !== null ? (
          <div className={styles.extraBadges}>{extraBadges}</div>
        ) : null}

        {hasContextLine ? (
          <div className={styles.contextLine}>
            {visibleBreadcrumbs.map((crumb) => (
              <button
                key={crumb.key}
                type="button"
                className={`${styles.breadcrumbChip} ${
                  !isDeferredDisplay && crumb.isOverdue ? (styles.breadcrumbOverdue ?? "") : ""
                }`}
                onClick={(event) => {
                  event.stopPropagation();
                  inspectEntity(crumb.targetId);
                }}
              >
                {crumb.label}
              </button>
            ))}
            {hiddenBreadcrumbCount > 0 ? (
              <span className={styles.overflowBadge}>+{hiddenBreadcrumbCount}</span>
            ) : null}
            {dateChips.map((chip) => (
              <span
                key={chip.key}
                data-tone={chip.tone}
                className={`${styles.dateChip} ${getDateToneClass(chip.tone)}`}
              >
                {chip.text}
              </span>
            ))}
            {contactAttribution}
          </div>
        ) : null}
      </div>

      {actions !== null && actions !== undefined ? (
        <div className={styles.actionsZone}>{actions}</div>
      ) : null}
    </article>
  );
}

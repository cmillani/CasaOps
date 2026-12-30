import { Check, Repeat } from "lucide-react";
import type React from "react";
import {
  buildRoutinesViewModel,
  type CasaOpsGraph,
  type DerivedGraphState,
  type EntityId,
  type RoutineRow,
} from "../../domain";
import { formatShortDate } from "../format/dates";
import styles from "./BlueprintFixtureMaintenanceSection.module.css";

export interface BlueprintFixtureMaintenanceSectionProps {
  readonly graph: CasaOpsGraph;
  readonly derived: DerivedGraphState;
  readonly fixtureId: EntityId;
  readonly onInspectEntity: (entityId: EntityId) => void;
  readonly onCompleteRecurring?: (taskId: EntityId) => void;
}

function getStatusBadge(
  row: RoutineRow,
  today: string,
): { readonly label: string; readonly className: string } {
  if (row.status === "deferred") {
    return { label: "Paused", className: styles.pill ?? "" };
  }
  if (row.is_blocked) {
    return { label: "Waiting on renovation", className: `${styles.pill} ${styles.pillBlocked}` };
  }
  if (row.scheduled_date === null) {
    return { label: "Needs due date", className: `${styles.pill} ${styles.pillDue}` };
  }
  if (row.days_until_due !== null && row.days_until_due < 0) {
    return {
      label: `Overdue ${Math.abs(row.days_until_due)}d`,
      className: `${styles.pill} ${styles.pillOverdue}`,
    };
  }
  if (row.days_until_due === 0) {
    return { label: "Due today", className: `${styles.pill} ${styles.pillDue}` };
  }
  return {
    label: `Due ${formatShortDate(row.scheduled_date, today)}`,
    className: styles.pill ?? "",
  };
}

export function BlueprintFixtureMaintenanceSection({
  graph,
  derived,
  fixtureId,
  onInspectEntity,
  onCompleteRecurring,
}: BlueprintFixtureMaintenanceSectionProps): React.JSX.Element | null {
  const vm = buildRoutinesViewModel(graph, derived, { fixture_id: fixtureId });
  const rows: readonly RoutineRow[] = [
    ...vm.due_and_needs_schedule,
    ...vm.coming_up,
    ...vm.waiting_on_renovation,
    ...vm.paused,
  ];

  if (rows.length === 0) {
    return null;
  }

  return (
    <div className={styles.block}>
      <h4 className={styles.subHeading}>Recurring maintenance ({rows.length})</h4>
      <ul className={styles.list}>
        {rows.map((row) => {
          const statusBadge = getStatusBadge(row, derived.today);
          const canMarkDone =
            onCompleteRecurring !== undefined &&
            row.status !== "deferred" &&
            row.status !== "canceled" &&
            !row.is_blocked;
          return (
            <li key={row.task_id} className={styles.row}>
              <div className={styles.rowTop}>
                <button
                  type="button"
                  className={styles.titleButton}
                  onClick={() => onInspectEntity(row.task_id)}
                >
                  {row.title}
                </button>
                {canMarkDone && (
                  <button
                    type="button"
                    className={styles.markDoneBtn}
                    aria-label={`Mark ${row.title} done`}
                    onClick={() => onCompleteRecurring(row.task_id)}
                  >
                    <Check size={14} aria-hidden="true" />
                    <span>Mark done</span>
                  </button>
                )}
              </div>
              <div className={styles.pillRow}>
                <span className={`${styles.pill} ${styles.pillRoutine}`}>
                  <Repeat size={11} aria-hidden="true" />
                  <span>{row.schedule_summary}</span>
                </span>
                <span className={statusBadge.className}>{statusBadge.label}</span>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

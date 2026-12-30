import { Check, ChevronDown, ChevronRight, MapPin, Plus, Repeat } from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import {
  buildRoutinesViewModel,
  type EntityId,
  type Fixture,
  getOwnRecordValue,
  type RecurrenceRule,
  type RoutineRow,
} from "../../../domain";
import { formatShortDate } from "../../format/dates";
import { useCasaOpsApp } from "../../state/context";
import drawerStyles from "../EntityInspectionDrawer.module.css";
import styles from "./InspectorRecurring.module.css";
import { diffIsoDays, type EntityChipRenderer } from "./inspectorHelpers";

export interface InspectorRecurringMaintenanceListProps {
  readonly scopeKind: "space" | "bundle" | "fixture";
  readonly scopeId: EntityId;
  readonly showRetiredToggle?: boolean;
  readonly showInlineMarkDone?: boolean;
}

const DEFAULT_ADD_ROUTINE_RULE: RecurrenceRule = {
  mode: "after_completion",
  interval: 1,
  unit: "month",
};

export function InspectorRecurringMaintenanceList({
  scopeKind,
  scopeId,
  showRetiredToggle = false,
  showInlineMarkDone = false,
}: InspectorRecurringMaintenanceListProps): React.JSX.Element {
  const { graph, derived, today, pushInspectEntity, openCapture, completeRecurringTask } =
    useCasaOpsApp();

  const [showRetired, setShowRetired] = useState(false);

  useEffect(() => {
    setShowRetired(false);
  }, [scopeId, scopeKind]);

  const viewModel = useMemo(
    () =>
      buildRoutinesViewModel(graph, derived, {
        ...(scopeKind === "space" ? { space_id: scopeId } : {}),
        ...(scopeKind === "bundle" ? { bundle_id: scopeId } : {}),
        ...(scopeKind === "fixture" ? { fixture_id: scopeId } : {}),
        include_retired: true,
      }),
    [derived, graph, scopeId, scopeKind],
  );

  const visibleRoutines: readonly RoutineRow[] = [
    ...viewModel.due_and_needs_schedule,
    ...viewModel.coming_up,
    ...viewModel.waiting_on_renovation,
    ...viewModel.paused,
  ];
  const retiredRoutines = viewModel.retired;

  const handleAddRoutine = () => {
    openCapture({
      initialEntityType: "task",
      initialRecurrence: DEFAULT_ADD_ROUTINE_RULE,
      ...(scopeKind === "space" ? { spaceId: scopeId, sourceView: "space_detail" } : {}),
      ...(scopeKind === "bundle" ? { bundleId: scopeId, sourceView: "bundle_detail" } : {}),
      ...(scopeKind === "fixture" ? { fixtureIds: [scopeId], sourceView: "other" } : {}),
    });
  };

  const renderRoutineRow = (row: RoutineRow) => {
    let statusLabel: string;
    let statusClass = styles.duePill;
    if (row.status === "deferred") {
      statusLabel = "Paused";
      statusClass = `${styles.duePill} ${styles.duePillNeutral}`;
    } else if (row.status === "canceled") {
      statusLabel = "Retired";
      statusClass = `${styles.duePill} ${styles.duePillNeutral}`;
    } else if (row.is_blocked) {
      statusLabel =
        row.primary_blocker_title !== null ? `Waiting on ${row.primary_blocker_title}` : "Blocked";
      statusClass = `${styles.duePill} ${styles.duePillNeedsDate}`;
    } else if (row.scheduled_date === null) {
      statusLabel = "Needs due date";
      statusClass = `${styles.duePill} ${styles.duePillNeedsDate}`;
    } else if (row.scheduled_date < today) {
      statusLabel = `Overdue ${diffIsoDays(today, row.scheduled_date)}d`;
      statusClass = `${styles.duePill} ${styles.duePillOverdue}`;
    } else if (row.scheduled_date === today) {
      statusLabel = "Due today";
    } else {
      statusLabel = `Due ${formatShortDate(row.scheduled_date, today)}`;
    }

    const canInlineMarkDone =
      showInlineMarkDone &&
      !row.is_blocked &&
      row.status !== "deferred" &&
      row.status !== "canceled";

    return (
      <div key={row.task_id} className={styles.routineRowCard}>
        <div className={styles.routineRowTop}>
          <button
            type="button"
            className={styles.routineTitleButton}
            title={row.title}
            onClick={() => pushInspectEntity(row.task_id)}
          >
            <span className={styles.routineTitleText}>{row.title}</span>
          </button>
          {canInlineMarkDone ? (
            <button
              type="button"
              className={drawerStyles.compactButton}
              aria-label={`Mark ${row.title} done`}
              onClick={() => {
                void completeRecurringTask(row.task_id);
              }}
            >
              <Check size={14} aria-hidden="true" />
              <span>Mark done</span>
            </button>
          ) : null}
        </div>
        <div className={styles.routineBadges}>
          <span className={styles.routineSchedulePill}>
            <Repeat size={12} aria-hidden="true" />
            <span>{row.schedule_summary}</span>
          </span>
          <span className={statusClass}>{statusLabel}</span>
          {row.ball_in_court === "external" &&
          row.status !== "deferred" &&
          row.status !== "canceled" ? (
            <span className={`${styles.duePill} ${styles.duePillNeedsDate}`}>
              {row.follow_up_date !== null
                ? `Waiting · Check-in ${formatShortDate(row.follow_up_date, today)}`
                : "Waiting"}
            </span>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <section className={drawerStyles.section} aria-label="Recurring Maintenance">
      <div className={drawerStyles.sectionHeader}>
        <h3 className={drawerStyles.sectionTitle}>Recurring Maintenance</h3>
        <button type="button" className={drawerStyles.compactButton} onClick={handleAddRoutine}>
          <Plus size={14} aria-hidden="true" />
          <span>+ Add Routine</span>
        </button>
      </div>

      {visibleRoutines.length > 0 ? (
        <div className={styles.routineList}>{visibleRoutines.map(renderRoutineRow)}</div>
      ) : (
        <p className={drawerStyles.mutedText}>No active recurring maintenance linked yet.</p>
      )}

      {showRetiredToggle && retiredRoutines.length > 0 ? (
        <>
          <button
            type="button"
            className={drawerStyles.disclosureButton}
            aria-expanded={showRetired}
            onClick={() => setShowRetired((prev) => !prev)}
          >
            <span className={drawerStyles.disclosureLabel}>
              {showRetired ? (
                <ChevronDown size={15} aria-hidden="true" />
              ) : (
                <ChevronRight size={15} aria-hidden="true" />
              )}
              <span>Show retired ({retiredRoutines.length})</span>
            </span>
          </button>
          {showRetired ? (
            <div className={styles.routineList}>{retiredRoutines.map(renderRoutineRow)}</div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

export interface InspectorTargetFixturesSectionProps {
  readonly entityId: EntityId;
  readonly entityType: "task" | "deliverable";
  readonly targetedFixtureIds: readonly EntityId[];
  readonly availableFixturesToTarget: readonly Fixture[];
  readonly isTargetsPickerOpen: boolean;
  readonly setIsTargetsPickerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly renderEntityChip: EntityChipRenderer;
}

export function InspectorTargetFixturesSection({
  entityId,
  entityType,
  targetedFixtureIds,
  availableFixturesToTarget,
  isTargetsPickerOpen,
  setIsTargetsPickerOpen,
  renderEntityChip,
}: InspectorTargetFixturesSectionProps): React.JSX.Element {
  const { graph, navigateToBlueprintMap, addTargetsEdge, removeTargetsEdge } = useCasaOpsApp();

  return (
    <section className={drawerStyles.section}>
      <div className={drawerStyles.sectionHeader}>
        <h3 className={drawerStyles.sectionTitle}>
          {entityType === "task" ? "Target Fixtures" : "Fixtures this delivers"}
        </h3>
        {availableFixturesToTarget.length > 0 && (
          <button
            type="button"
            className={drawerStyles.compactButton}
            onClick={() => setIsTargetsPickerOpen((prev) => !prev)}
          >
            + Add Fixture
          </button>
        )}
      </div>
      {targetedFixtureIds.length > 0 ? (
        <div className={drawerStyles.chipList}>
          {targetedFixtureIds.map((fid) => {
            const boundRegion = graph.regions.find(
              (r) =>
                r.kind === "component" && r.status === "confirmed" && r.bound_entity_id === fid,
            );
            return (
              <div key={`target-fixture-wrap-${fid}`} className={drawerStyles.actionBar}>
                {renderEntityChip(fid, undefined, "target-fixture", () => {
                  void removeTargetsEdge(entityId, fid);
                })}
                {entityType === "task" && boundRegion !== undefined && (
                  <button
                    type="button"
                    className={drawerStyles.compactButton}
                    onClick={() =>
                      navigateToBlueprintMap({
                        floorId: boundRegion.floor_id,
                        focusId: boundRegion.id,
                        closeInspect: true,
                      })
                    }
                  >
                    <MapPin size={14} aria-hidden="true" />
                    <span>Show on Map</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className={drawerStyles.mutedText}>No fixtures targeted yet.</p>
      )}
      {isTargetsPickerOpen && availableFixturesToTarget.length > 0 && (
        <select
          aria-label="Select fixture to target"
          className={drawerStyles.select}
          defaultValue=""
          onChange={(event) => {
            const nextFixtureId = event.target.value;
            if (nextFixtureId !== "") {
              void addTargetsEdge(entityId, nextFixtureId).then((okRes) => {
                if (okRes) setIsTargetsPickerOpen(false);
              });
            }
          }}
        >
          <option value="">Choose a fixture…</option>
          {availableFixturesToTarget.map((f) => {
            const spTitle = getOwnRecordValue(graph.spaces, f.space_id)?.title;
            return (
              <option key={f.id} value={f.id}>
                {spTitle !== undefined ? `${f.title} (${spTitle})` : f.title}
              </option>
            );
          })}
        </select>
      )}
    </section>
  );
}

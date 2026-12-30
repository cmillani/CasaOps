import { AlertTriangle, ChevronDown, ChevronRight, X } from "lucide-react";
import type React from "react";
import {
  type CandidateEdgeCheck,
  type CasaOpsGraph,
  checkCandidateEdge,
  type EntityId,
  type ExecutionType,
  getEntityTitle,
  getOwnRecordValue,
  type IsoDate,
  type Priority,
  type TaskBallInCourt,
} from "../../domain";
import type { PendingContactDraft } from "../capture/types";
import { BALL_IN_COURT_LABELS, EXECUTION_TYPE_LABELS, PRIORITY_LABELS } from "../format/labels";
import { CycleErrorBanner } from "../precedence/CycleErrorBanner";
import styles from "./DiscoveryExpansionDrawer.module.css";
import {
  addDaysToIsoDate,
  checkTaskDeliversToPrerequisiteConversion,
  convertTaskDeliversToPrerequisite,
  countCollapsedNonDefaultFields,
  type DiscoveryDraftRow,
  type DiscoveryPreviewContext,
  type EligibleHoldDeliverable,
  getInheritedHoldTaskTitles,
} from "./discoveryExpansionLogic";
import { type ActivePickerState, ALLOWED_CHECK } from "./discoveryPickerBuilders";

const EXECUTION_TYPES: readonly ExecutionType[] = [
  "diy",
  "outreach",
  "purchase",
  "vendor",
  "coordination",
  "discovery",
];

const PRIORITIES: readonly Priority[] = ["P0", "P1", "P2", "P3"];

export interface DiscoveryDraftRowCardProps {
  readonly graph: CasaOpsGraph;
  readonly today: IsoDate;
  readonly isDesktop: boolean;
  readonly discoveryTitle: string;
  readonly rows: readonly DiscoveryDraftRow[];
  readonly row: DiscoveryDraftRow;
  readonly rowIndex: number;
  readonly pendingContacts: readonly PendingContactDraft[];
  readonly initialDefaults: {
    readonly priority: Priority;
    readonly spaceIds: readonly EntityId[];
    readonly bundleIds: readonly EntityId[];
  };
  readonly previewContext: DiscoveryPreviewContext;
  readonly eligibleHoldDeliverables: readonly EligibleHoldDeliverable[];
  readonly hasSpaces: boolean;
  readonly hasBundles: boolean;
  readonly titleError: string | null;
  readonly isMoreExpanded: boolean;
  readonly hasSyncWarning: boolean;
  readonly dismissedHints: ReadonlySet<string>;
  readonly expandedCycleKeys: ReadonlySet<string>;
  readonly onTitleInputRef: (el: HTMLInputElement | null) => void;
  readonly onTitleBlur: () => void;
  readonly onSwitchRowKind: (nextKind: "task" | "deliverable") => void;
  readonly onRemoveRow: () => void;
  readonly onUpdateRow: (updater: (row: DiscoveryDraftRow) => DiscoveryDraftRow) => void;
  readonly onConvertRows: (
    updater: (prev: readonly DiscoveryDraftRow[]) => readonly DiscoveryDraftRow[],
  ) => void;
  readonly onDismissHint: (hintKey: string) => void;
  readonly onToggleMoreOptions: () => void;
  readonly onToggleCycleExplanation: (cycleKey: string, ensureExpandedRowKey?: string) => void;
  readonly onSetActivePicker: (picker: ActivePickerState) => void;
}

export function DiscoveryDraftRowCard({
  graph,
  today,
  isDesktop,
  discoveryTitle,
  rows,
  row,
  rowIndex,
  pendingContacts,
  initialDefaults,
  previewContext,
  eligibleHoldDeliverables,
  hasSpaces,
  hasBundles,
  titleError,
  isMoreExpanded,
  hasSyncWarning,
  dismissedHints,
  expandedCycleKeys,
  onTitleInputRef,
  onTitleBlur,
  onSwitchRowKind,
  onRemoveRow,
  onUpdateRow,
  onConvertRows,
  onDismissHint,
  onToggleMoreOptions,
  onToggleCycleExplanation,
  onSetActivePicker,
}: DiscoveryDraftRowCardProps): React.JSX.Element {
  const titleErrorId = `step-title-err-${row.tempKey}`;
  const collapsedCount = countCollapsedNonDefaultFields(row, initialDefaults, isDesktop);

  const renderSpaceAndBundleControls = () => (
    <div className={styles.controlsRow}>
      <div className={styles.chipList}>
        {row.spaceIds.map((spaceId) => {
          const space = getOwnRecordValue(graph.spaces, spaceId);
          if (space === undefined) return null;
          return (
            <span key={spaceId} className={styles.chip}>
              <span>Space: {space.title}</span>
              <button
                type="button"
                className={styles.chipRemoveButton}
                aria-label={`Remove Space ${space.title} from Step #${rowIndex + 1}`}
                onClick={() =>
                  onUpdateRow((r) => ({
                    ...r,
                    spaceIds: r.spaceIds.filter((id) => id !== spaceId),
                  }))
                }
              >
                <X size={13} aria-hidden="true" />
              </button>
            </span>
          );
        })}
        {hasSpaces ? (
          <button
            type="button"
            className={styles.chipButton}
            onClick={() => onSetActivePicker({ kind: "space", rowTempKey: row.tempKey })}
          >
            + Space
          </button>
        ) : null}

        {row.bundleIds.map((bundleId) => {
          const bundle = getOwnRecordValue(graph.bundles, bundleId);
          if (bundle === undefined) return null;
          return (
            <span key={bundleId} className={styles.chip}>
              <span>Bundle: {bundle.title}</span>
              <button
                type="button"
                className={styles.chipRemoveButton}
                aria-label={`Remove Bundle ${bundle.title} from Step #${rowIndex + 1}`}
                onClick={() =>
                  onUpdateRow((r) => ({
                    ...r,
                    bundleIds: r.bundleIds.filter((id) => id !== bundleId),
                  }))
                }
              >
                <X size={13} aria-hidden="true" />
              </button>
            </span>
          );
        })}
        {hasBundles ? (
          <button
            type="button"
            className={styles.chipButton}
            onClick={() => onSetActivePicker({ kind: "bundle", rowTempKey: row.tempKey })}
          >
            + Bundle
          </button>
        ) : null}
      </div>
    </div>
  );

  const renderAfterControls = () => {
    const prevRow = rowIndex > 0 ? rows[rowIndex - 1] : undefined;
    const rowPreviewId = previewContext.previewIdByTempKey[row.tempKey];
    const prevPreviewId =
      prevRow !== undefined ? previewContext.previewIdByTempKey[prevRow.tempKey] : undefined;
    const isAfterPrevSelected =
      prevRow !== undefined && row.dependsOnTempKeys.includes(prevRow.tempKey);

    const afterPrevCheck: CandidateEdgeCheck =
      prevRow === undefined ||
      rowPreviewId === undefined ||
      prevPreviewId === undefined ||
      isAfterPrevSelected
        ? ALLOWED_CHECK
        : checkCandidateEdge(previewContext.previewGraph, {
            type: "depends_on",
            from_id: rowPreviewId,
            to_id: prevPreviewId,
          });
    const afterPrevCycleKey = `after_prev:${row.tempKey}`;
    const isAfterPrevExpanded = expandedCycleKeys.has(afterPrevCycleKey);

    return (
      <div className={styles.fieldGroup}>
        <div className={styles.chipList}>
          {prevRow !== undefined ? (
            <button
              type="button"
              className={`${styles.chipButton} ${
                isAfterPrevSelected ? styles.chipButtonActive : ""
              } ${!afterPrevCheck.allowed ? styles.chipButtonDisabled : ""}`}
              aria-pressed={afterPrevCheck.allowed ? isAfterPrevSelected : undefined}
              aria-disabled={!afterPrevCheck.allowed ? "true" : undefined}
              onClick={() => {
                if (!afterPrevCheck.allowed) {
                  onToggleCycleExplanation(afterPrevCycleKey, row.tempKey);
                  return;
                }
                onUpdateRow((r) => ({
                  ...r,
                  dependsOnTempKeys: isAfterPrevSelected
                    ? r.dependsOnTempKeys.filter((k) => k !== prevRow.tempKey)
                    : [...r.dependsOnTempKeys, prevRow.tempKey],
                }));
              }}
            >
              After #{rowIndex}
            </button>
          ) : null}

          <button
            type="button"
            className={styles.chipButton}
            onClick={() => onSetActivePicker({ kind: "after", rowTempKey: row.tempKey })}
          >
            {rowIndex > 0 ? "More dependencies…" : "After…"}
          </button>

          {row.dependsOnTempKeys.map((depKey) => {
            const depIdx = rows.findIndex((r) => r.tempKey === depKey);
            const depRow = depIdx >= 0 ? rows[depIdx] : undefined;
            if (depRow === undefined) return null;
            const depLabel = depRow.title.trim() || `Step #${depIdx + 1}`;
            return (
              <span key={depKey} className={styles.chip}>
                <span>After: {depLabel}</span>
                <button
                  type="button"
                  className={styles.chipRemoveButton}
                  aria-label={`Remove dependency ${depLabel}`}
                  onClick={() =>
                    onUpdateRow((r) => ({
                      ...r,
                      dependsOnTempKeys: r.dependsOnTempKeys.filter((k) => k !== depKey),
                    }))
                  }
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </span>
            );
          })}

          {row.dependsOnTargetIds.map((targetId) => {
            const label = getEntityTitle(graph, targetId);
            if (label === null) return null;
            return (
              <span key={targetId} className={styles.chip}>
                <span>After: {label}</span>
                <button
                  type="button"
                  className={styles.chipRemoveButton}
                  aria-label={`Remove dependency ${label}`}
                  onClick={() =>
                    onUpdateRow((r) => ({
                      ...r,
                      dependsOnTargetIds: r.dependsOnTargetIds.filter((id) => id !== targetId),
                    }))
                  }
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </span>
            );
          })}
        </div>

        {!afterPrevCheck.allowed && isAfterPrevExpanded && afterPrevCheck.cycle !== undefined ? (
          <CycleErrorBanner
            cycle={afterPrevCheck.cycle}
            graph={previewContext.previewGraph}
            labelOverrides={previewContext.labelOverrides}
            compact
          />
        ) : null}
      </div>
    );
  };

  const renderCheckInDateControl = () => (
    <div className={styles.compactField}>
      <label htmlFor={`checkin-${row.tempKey}`} className={styles.label}>
        Check-In Date
      </label>
      <div className={styles.controlsRow}>
        <button
          type="button"
          className={styles.chipButton}
          onClick={() => onUpdateRow((r) => ({ ...r, followUpDate: addDaysToIsoDate(today, 2) }))}
        >
          +2d
        </button>
        <button
          type="button"
          className={styles.chipButton}
          onClick={() => onUpdateRow((r) => ({ ...r, followUpDate: addDaysToIsoDate(today, 7) }))}
        >
          +1w
        </button>
        <input
          id={`checkin-${row.tempKey}`}
          type="date"
          aria-label={`Step #${rowIndex + 1} check-in date`}
          className={styles.input}
          value={row.followUpDate ?? ""}
          onChange={(event) => {
            const nextVal = event.target.value.trim();
            onUpdateRow((r) => ({
              ...r,
              followUpDate: nextVal.length > 0 ? nextVal : null,
            }));
          }}
        />
        {row.followUpDate !== null ? (
          <button
            type="button"
            className={styles.chipButton}
            onClick={() => onUpdateRow((r) => ({ ...r, followUpDate: null }))}
          >
            Clear
          </button>
        ) : null}
      </div>
    </div>
  );

  const renderTaskContactsControl = () => (
    <div className={styles.chipList}>
      {row.contactIds.map((contactId) => {
        const contact = getOwnRecordValue(graph.contacts, contactId);
        if (contact === undefined) return null;
        return (
          <span key={contactId} className={styles.chip}>
            <span>{contact.name}</span>
            <button
              type="button"
              className={styles.chipRemoveButton}
              aria-label={`Remove contact ${contact.name} from Step #${rowIndex + 1}`}
              onClick={() =>
                onUpdateRow((r) => ({
                  ...r,
                  contactIds: r.contactIds.filter((id) => id !== contactId),
                }))
              }
            >
              <X size={13} aria-hidden="true" />
            </button>
          </span>
        );
      })}

      {row.pendingContactTempIds.map((tempId) => {
        const draft = pendingContacts.find((c) => c.tempId === tempId);
        if (draft === undefined) return null;
        return (
          <span key={tempId} className={styles.chip}>
            <button
              type="button"
              className={styles.chipRemoveButton}
              style={{ width: "auto", padding: "0 4px", color: "inherit" }}
              onClick={() =>
                onSetActivePicker({
                  kind: "contact",
                  rowTempKey: row.tempKey,
                  mode: "edit",
                  editingTempId: tempId,
                })
              }
            >
              New: {draft.name}
            </button>
            <button
              type="button"
              className={styles.chipRemoveButton}
              aria-label={`Remove new contact ${draft.name} from Step #${rowIndex + 1}`}
              onClick={() =>
                onUpdateRow((r) => ({
                  ...r,
                  pendingContactTempIds: r.pendingContactTempIds.filter((id) => id !== tempId),
                }))
              }
            >
              <X size={13} aria-hidden="true" />
            </button>
          </span>
        );
      })}

      <button
        type="button"
        className={styles.chipButton}
        onClick={() =>
          onSetActivePicker({ kind: "contact", rowTempKey: row.tempKey, mode: "list" })
        }
      >
        + Contact
      </button>
    </div>
  );

  const renderNotesField = () => (
    <div className={styles.fieldGroup}>
      <label htmlFor={`notes-${row.tempKey}`} className={styles.label}>
        Notes
      </label>
      <textarea
        id={`notes-${row.tempKey}`}
        rows={2}
        aria-label={`Step #${rowIndex + 1} notes`}
        className={styles.textarea}
        placeholder="Optional scope notes or details..."
        value={row.description}
        onChange={(event) => onUpdateRow((r) => ({ ...r, description: event.target.value }))}
      />
    </div>
  );

  const renderPrioritySelect = () => (
    <div className={styles.compactField}>
      <label htmlFor={`priority-${row.tempKey}`} className={styles.label}>
        Priority
      </label>
      <select
        id={`priority-${row.tempKey}`}
        aria-label={`Step #${rowIndex + 1} priority`}
        className={styles.select}
        value={row.priority}
        onChange={(event) =>
          onUpdateRow((r) => ({ ...r, priority: event.target.value as Priority }))
        }
      >
        {PRIORITIES.map((p) => (
          <option key={p} value={p}>
            {PRIORITY_LABELS[p].full}
          </option>
        ))}
      </select>
    </div>
  );

  const renderTurnToggle = () => (
    <div className={styles.compactField}>
      <span className={styles.label}>Turn</span>
      <div className={styles.controlsRow}>
        {(["me", "external"] as readonly TaskBallInCourt[]).map((owner) => (
          <button
            key={owner}
            type="button"
            className={`${styles.chipButton} ${
              row.ballInCourt === owner ? styles.chipButtonActive : ""
            }`}
            aria-pressed={row.ballInCourt === owner}
            onClick={() => onUpdateRow((r) => ({ ...r, ballInCourt: owner }))}
          >
            {BALL_IN_COURT_LABELS[owner]}
          </button>
        ))}
      </div>
    </div>
  );

  const renderDiscoveryOutreachHints = () => {
    if (
      row.kind !== "task" ||
      (row.executionType !== "discovery" && row.executionType !== "outreach")
    ) {
      return null;
    }
    const rowPreviewId = previewContext.previewIdByTempKey[row.tempKey];
    if (rowPreviewId === undefined) return null;

    const hintTargets: Array<{
      readonly key: string;
      readonly title: string;
      readonly previewOrEntityId: EntityId;
      readonly convertTarget:
        | { readonly kind: "draft_deliverable"; readonly tempKey: string }
        | { readonly kind: "existing_deliverable"; readonly deliverableId: EntityId };
    }> = [];

    for (const delivKey of row.fulfillsTempKeys) {
      const idx = rows.findIndex((r) => r.tempKey === delivKey);
      const delivRow = idx >= 0 ? rows[idx] : undefined;
      const delivPreviewId = previewContext.previewIdByTempKey[delivKey];
      if (delivRow === undefined || delivPreviewId === undefined) continue;
      const hintKey = `${row.tempKey}:temp:${delivKey}`;
      if (dismissedHints.has(hintKey)) continue;
      hintTargets.push({
        key: hintKey,
        title: delivRow.title.trim() || `Step #${idx + 1} (Untitled)`,
        previewOrEntityId: delivPreviewId,
        convertTarget: { kind: "draft_deliverable", tempKey: delivKey },
      });
    }

    for (const delivId of row.fulfillsTargetIds) {
      const deliv = getOwnRecordValue(graph.deliverables, delivId);
      if (deliv === undefined) continue;
      const hintKey = `${row.tempKey}:existing:${delivId}`;
      if (dismissedHints.has(hintKey)) continue;
      hintTargets.push({
        key: hintKey,
        title: deliv.title,
        previewOrEntityId: delivId,
        convertTarget: { kind: "existing_deliverable", deliverableId: delivId },
      });
    }

    if (hintTargets.length === 0) return null;

    return (
      <div className={styles.modelingHint}>
        {hintTargets.map((target) => {
          const check = checkTaskDeliversToPrerequisiteConversion(
            previewContext.previewGraph,
            rowPreviewId,
            target.previewOrEntityId,
          );
          return (
            <div key={target.key} className={styles.repairItem}>
              <p className={styles.modelingHintText}>
                {`${EXECUTION_TYPE_LABELS[row.executionType ?? "tbd"]} tasks usually happen before delivering "${target.title}". Switch to a prerequisite link instead?`}
              </p>
              <div className={styles.repairActions}>
                <button
                  type="button"
                  className={styles.primaryButton}
                  disabled={!check.allowed}
                  onClick={() =>
                    onConvertRows((prev) =>
                      convertTaskDeliversToPrerequisite(prev, row.tempKey, target.convertTarget),
                    )
                  }
                >
                  Switch to Prerequisite
                </button>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => onDismissHint(target.key)}
                >
                  Keep as delivery step
                </button>
              </div>
              {!check.allowed && check.cycle !== undefined ? (
                <CycleErrorBanner
                  cycle={check.cycle}
                  graph={previewContext.previewGraph}
                  labelOverrides={previewContext.labelOverrides}
                  compact
                />
              ) : null}
            </div>
          );
        })}
      </div>
    );
  };

  const renderDeliverableHoldControls = () => {
    if (eligibleHoldDeliverables.length === 0) {
      return null;
    }
    const rowPreviewId = previewContext.previewIdByTempKey[row.tempKey];

    return (
      <div className={styles.holdSection}>
        {eligibleHoldDeliverables.map((deliv) => {
          if (deliv.status === "done") {
            return (
              <div key={deliv.id} className={styles.holdItem}>
                <label className={`${styles.holdLabel} ${styles.holdLabelDisabled}`}>
                  <input
                    type="checkbox"
                    className={styles.holdCheckbox}
                    disabled
                    checked={false}
                    readOnly
                  />
                  <span>{deliv.title} — Already completed</span>
                </label>
              </div>
            );
          }

          const isChecked = row.wireExistingDependentDeliverableIds.includes(deliv.id);
          const holdCheck: CandidateEdgeCheck =
            isChecked || rowPreviewId === undefined
              ? ALLOWED_CHECK
              : checkCandidateEdge(previewContext.previewGraph, {
                  type: "depends_on",
                  from_id: deliv.id,
                  to_id: rowPreviewId,
                });
          const isCycleBlocked = !holdCheck.allowed;
          const holdCycleKey = `hold:${row.tempKey}:${deliv.id}`;
          const isCycleExpanded = expandedCycleKeys.has(holdCycleKey);
          const inheritedTaskTitles = isChecked
            ? getInheritedHoldTaskTitles(graph, rows, deliv.id)
            : [];

          return (
            <div key={deliv.id} className={styles.holdItem}>
              <label
                className={`${styles.holdLabel} ${isCycleBlocked ? styles.holdLabelDisabled : ""}`}
              >
                <input
                  type="checkbox"
                  className={styles.holdCheckbox}
                  checked={isChecked}
                  disabled={isCycleBlocked}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    onUpdateRow((r) => ({
                      ...r,
                      wireExistingDependentDeliverableIds: checked
                        ? [...r.wireExistingDependentDeliverableIds, deliv.id]
                        : r.wireExistingDependentDeliverableIds.filter((id) => id !== deliv.id),
                    }));
                  }}
                />
                <span>{`Hold "${deliv.title}" until this deliverable is done`}</span>
              </label>

              <p className={styles.holdHelper}>
                {`Off by default so side ideas don't block your plan. Turn on if "${deliv.title}" can't finish without this.`}
              </p>

              {isCycleBlocked ? (
                <>
                  <button
                    type="button"
                    className={styles.cycleExplainButton}
                    aria-expanded={isCycleExpanded}
                    onClick={() => onToggleCycleExplanation(holdCycleKey)}
                  >
                    Would create loop — tap for details
                  </button>
                  {isCycleExpanded && holdCheck.cycle !== undefined ? (
                    <CycleErrorBanner
                      cycle={holdCheck.cycle}
                      graph={previewContext.previewGraph}
                      labelOverrides={previewContext.labelOverrides}
                      compact
                    />
                  ) : null}
                </>
              ) : null}

              {isChecked && inheritedTaskTitles.length > 0 ? (
                <div className={styles.inheritedBlockPill} role="note">
                  {`Also holds ${inheritedTaskTitles.join(", ")} until this deliverable is done (delivery steps inherit "${deliv.title}"'s blockers).`}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <article className={styles.rowCard} aria-label={`Step #${rowIndex + 1}`}>
      <div className={styles.rowHeader}>
        <div className={styles.rowHeaderLeft}>
          <span className={styles.stepBadge}>#{rowIndex + 1}</span>
          <div
            className={styles.segmentedTabs}
            role="tablist"
            aria-label={`Step #${rowIndex + 1} item type`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={row.kind === "task"}
              className={`${styles.segmentTab} ${row.kind === "task" ? styles.segmentTabActive : ""}`}
              onClick={() => onSwitchRowKind("task")}
            >
              Task
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={row.kind === "deliverable"}
              className={`${styles.segmentTab} ${
                row.kind === "deliverable" ? styles.segmentTabActive : ""
              }`}
              onClick={() => onSwitchRowKind("deliverable")}
            >
              Deliverable
            </button>
          </div>
          <span className={styles.followsPill}>Follows: {discoveryTitle}</span>
          {hasSyncWarning ? (
            <span className={styles.syncRowPill}>
              <AlertTriangle size={12} aria-hidden="true" />
              <span>Updated in another tab</span>
            </span>
          ) : null}
        </div>

        <button
          type="button"
          className={styles.iconButton}
          aria-label={`Remove step #${rowIndex + 1}`}
          onClick={onRemoveRow}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      {/* Title Input */}
      <div className={styles.fieldGroup}>
        <label htmlFor={`title-${row.tempKey}`} className={styles.srOnly}>
          Step #{rowIndex + 1} title
        </label>
        <input
          ref={onTitleInputRef}
          id={`title-${row.tempKey}`}
          type="text"
          className={`${styles.input} ${titleError !== null ? styles.inputError : ""}`}
          placeholder={
            row.kind === "task"
              ? "What needs to happen next?"
              : "What finished outcome or item is needed?"
          }
          value={row.title}
          aria-required="true"
          aria-invalid={titleError !== null ? "true" : undefined}
          aria-describedby={titleError !== null ? titleErrorId : undefined}
          onBlur={onTitleBlur}
          onChange={(event) => onUpdateRow((r) => ({ ...r, title: event.target.value }))}
        />
        {titleError !== null ? (
          <p id={titleErrorId} role="alert" className={styles.fieldErrorText}>
            {titleError}
          </p>
        ) : null}
      </div>

      {/* Entity-Adaptive Row Controls */}
      {row.kind === "task" ? (
        <>
          <div className={styles.controlsRow}>
            <div className={styles.compactField}>
              <label htmlFor={`type-${row.tempKey}`} className={styles.label}>
                Type
              </label>
              <select
                id={`type-${row.tempKey}`}
                aria-label={`Step #${rowIndex + 1} type`}
                className={styles.select}
                value={row.executionType ?? "tbd"}
                onChange={(event) => {
                  const val = event.target.value;
                  onUpdateRow((r) => ({
                    ...r,
                    executionType: val === "tbd" ? null : (val as ExecutionType),
                  }));
                }}
              >
                <option value="tbd">{EXECUTION_TYPE_LABELS.tbd}</option>
                {EXECUTION_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {EXECUTION_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>

            {isDesktop ? renderPrioritySelect() : null}
          </div>

          <div className={styles.chipList}>
            <button
              type="button"
              className={styles.chipButton}
              onClick={() => onSetActivePicker({ kind: "delivers", rowTempKey: row.tempKey })}
            >
              Delivers…
            </button>

            {row.fulfillsTempKeys.map((tempKey) => {
              const idx = rows.findIndex((r) => r.tempKey === tempKey);
              const targetRow = idx >= 0 ? rows[idx] : undefined;
              if (targetRow === undefined) return null;
              const label = targetRow.title.trim() || `Step #${idx + 1} (Untitled)`;
              return (
                <span key={tempKey} className={styles.chip}>
                  <span>Delivers (New): {label}</span>
                  <button
                    type="button"
                    className={styles.chipRemoveButton}
                    aria-label={`Remove Delivers ${label}`}
                    onClick={() =>
                      onUpdateRow((r) => ({
                        ...r,
                        fulfillsTempKeys: r.fulfillsTempKeys.filter((k) => k !== tempKey),
                      }))
                    }
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </span>
              );
            })}

            {row.fulfillsTargetIds.map((delivId) => {
              const deliv = getOwnRecordValue(graph.deliverables, delivId);
              if (deliv === undefined) return null;
              return (
                <span key={delivId} className={styles.chip}>
                  <span>Delivers: {deliv.title}</span>
                  <button
                    type="button"
                    className={styles.chipRemoveButton}
                    aria-label={`Remove Delivers ${deliv.title}`}
                    onClick={() =>
                      onUpdateRow((r) => ({
                        ...r,
                        fulfillsTargetIds: r.fulfillsTargetIds.filter((id) => id !== delivId),
                      }))
                    }
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </span>
              );
            })}

            {row.prerequisiteForDeliverableIds.map((delivId) => {
              const deliv = getOwnRecordValue(graph.deliverables, delivId);
              if (deliv === undefined) return null;
              return (
                <span key={delivId} className={styles.chip}>
                  <span>Prerequisite for: {deliv.title}</span>
                  <button
                    type="button"
                    className={styles.chipRemoveButton}
                    aria-label={`Remove Prerequisite for ${deliv.title}`}
                    onClick={() =>
                      onUpdateRow((r) => ({
                        ...r,
                        prerequisiteForDeliverableIds: r.prerequisiteForDeliverableIds.filter(
                          (id) => id !== delivId,
                        ),
                      }))
                    }
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </span>
              );
            })}
          </div>

          {renderDiscoveryOutreachHints()}
          {renderAfterControls()}

          {isDesktop ? (
            <>
              <div className={styles.controlsRow}>
                {renderTurnToggle()}
                {row.ballInCourt === "external" ? renderCheckInDateControl() : null}
              </div>
              {renderTaskContactsControl()}
              {renderSpaceAndBundleControls()}
            </>
          ) : null}

          <button
            type="button"
            className={styles.moreOptionsToggle}
            aria-expanded={isMoreExpanded}
            onClick={onToggleMoreOptions}
          >
            {isMoreExpanded ? (
              <ChevronDown size={15} aria-hidden="true" />
            ) : (
              <ChevronRight size={15} aria-hidden="true" />
            )}
            <span>
              {collapsedCount > 0 && !isMoreExpanded
                ? `More options (${collapsedCount})`
                : "+ More options"}
            </span>
          </button>

          {isMoreExpanded ? (
            <div className={styles.moreOptionsPanel}>
              {!isDesktop ? (
                <>
                  {renderPrioritySelect()}
                  {renderTurnToggle()}
                  {renderCheckInDateControl()}
                  {renderTaskContactsControl()}
                  {renderSpaceAndBundleControls()}
                </>
              ) : row.ballInCourt === "me" ? (
                renderCheckInDateControl()
              ) : null}
              {renderNotesField()}
            </div>
          ) : null}
        </>
      ) : (
        <>
          <div className={styles.controlsRow}>{renderPrioritySelect()}</div>

          {renderDeliverableHoldControls()}

          {isDesktop ? (
            <>
              {renderAfterControls()}
              {renderSpaceAndBundleControls()}
            </>
          ) : null}

          <button
            type="button"
            className={styles.moreOptionsToggle}
            aria-expanded={isMoreExpanded}
            onClick={onToggleMoreOptions}
          >
            {isMoreExpanded ? (
              <ChevronDown size={15} aria-hidden="true" />
            ) : (
              <ChevronRight size={15} aria-hidden="true" />
            )}
            <span>
              {collapsedCount > 0 && !isMoreExpanded
                ? `More options (${collapsedCount})`
                : "+ More options"}
            </span>
          </button>

          {isMoreExpanded ? (
            <div className={styles.moreOptionsPanel}>
              {!isDesktop ? (
                <>
                  {renderAfterControls()}
                  {renderSpaceAndBundleControls()}
                </>
              ) : null}
              {renderNotesField()}
            </div>
          ) : null}
        </>
      )}
    </article>
  );
}

import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import type React from "react";
import styles from "./GraphCanvas.module.css";
import type { FocusNodeRole, GraphNodeViewModel, GraphNodeVisualState } from "./types";

export interface GraphNodeCardData extends Record<string, unknown> {
  readonly viewModel: GraphNodeViewModel;
  readonly focusRole: FocusNodeRole | null;
  readonly isBottleneckHighlighted: boolean;
  readonly isDimmed: boolean;
  readonly isCompact: boolean;
  readonly isZoomedOut: boolean;
  readonly isSelected: boolean;
}

const STATE_CLASS_MAP: Readonly<Record<GraphNodeVisualState, string | undefined>> = {
  resolved: styles.stateResolved,
  deferred_conflict: styles.stateDeferredConflict,
  deferred: styles.stateDeferred,
  ready: styles.stateReady,
  upcoming_date: styles.stateUpcomingDate,
  blocked: styles.stateBlocked,
  waiting_external: styles.stateWaitingExternal,
  actionable: styles.stateActionable,
};

function getStatusPillClass(visualState: GraphNodeVisualState, isOverdue: boolean): string {
  const base = styles.nodeStatusPill ?? "";
  if (visualState === "deferred_conflict" || isOverdue) {
    return `${base} ${styles.statusPillUrgent ?? ""}`;
  }
  if (visualState === "ready") {
    return `${base} ${styles.statusPillReady ?? ""}`;
  }
  if (visualState === "upcoming_date") {
    return `${base} ${styles.statusPillCalendar ?? ""}`;
  }
  if (visualState === "blocked") {
    return `${base} ${styles.statusPillBlocked ?? ""}`;
  }
  if (visualState === "actionable") {
    return `${base} ${styles.statusPillActionable ?? ""}`;
  }
  return base;
}

function getStatusIcon(visualState: GraphNodeVisualState): string {
  switch (visualState) {
    case "resolved":
      return "✓";
    case "deferred_conflict":
      return "⚠";
    case "deferred":
      return "⏸";
    case "ready":
      return "◎";
    case "upcoming_date":
      return "📅";
    case "blocked":
      return "🔒";
    case "waiting_external":
      return "⏱";
    case "actionable":
      return "▶";
  }
}

function getEntityIcon(entityType: GraphNodeViewModel["entityType"]): string {
  switch (entityType) {
    case "gate":
      return "◆";
    case "deliverable":
      return "▣";
    case "task":
      return "▪";
  }
}

function buildImpactTooltip(viewModel: GraphNodeViewModel): string {
  const imm = viewModel.blastRadius.immediately_unblocks_ids.length;
  const part = viewModel.blastRadius.partially_unblocks_ids.length;
  const total = viewModel.blastRadius.total;
  const outsideSuffix =
    viewModel.hiddenDownstreamCount > 0
      ? ` · +${viewModel.hiddenDownstreamCount} outside filter`
      : "";

  if (viewModel.impactBadgeKind === "unlocks") {
    const core =
      part > 0
        ? `Unblocks ${imm} right away · Helps move ${part} others (${total} total)`
        : `Unblocks ${imm} right away (${total} total)`;
    return `${core}${outsideSuffix}`;
  }

  return `Helps move ${total} downstream — doesn't auto-unlock directly${outsideSuffix}`;
}

export function GraphNodeCard({ data }: NodeProps<Node<GraphNodeCardData>>): React.JSX.Element {
  const {
    viewModel,
    focusRole,
    isBottleneckHighlighted,
    isDimmed,
    isCompact,
    isZoomedOut,
    isSelected,
  } = data;

  const showImpactBadge =
    viewModel.impactBadgeKind !== "none" &&
    viewModel.impactBadgeCount >= 1 &&
    (viewModel.blastRadius.total >= 2 || isBottleneckHighlighted || focusRole === "focused");

  const isHighPriority =
    viewModel.effectivePriority === "P0" || viewModel.effectivePriority === "P1";
  const showPriority = !isZoomedOut || isHighPriority;

  const priorityText =
    viewModel.isPriorityInherited && !isZoomedOut
      ? `${viewModel.effectivePriority} · raised`
      : viewModel.effectivePriority;
  const priorityTitle = viewModel.isPriorityInherited
    ? `Raised because it blocks ${viewModel.prioritySourceTitle ?? "a higher-priority item"}`
    : `Priority ${viewModel.effectivePriority}`;

  const showDualWaitDate =
    !isZoomedOut && viewModel.visualState === "blocked" && viewModel.waitDateLabel !== null;
  const waitDateText = viewModel.waitDateLabel?.startsWith("Wait date")
    ? viewModel.waitDateLabel
    : `Wait date · ${viewModel.waitDateLabel ?? ""}`;

  const showOverdueChip =
    !isZoomedOut &&
    viewModel.isOverdue &&
    viewModel.overdueDays !== null &&
    !viewModel.statusLabel.includes("Overdue");

  const showPinnedBadge = viewModel.isPinnedCompleted && !viewModel.statusLabel.includes("Pinned");

  const showStatusText = !isZoomedOut || viewModel.visualState === "deferred_conflict";

  const cardClasses = [
    styles.nodeCard,
    STATE_CLASS_MAP[viewModel.visualState],
    viewModel.scopeRole === "boundary" ? styles.nodeCardBoundary : "",
    isCompact ? styles.nodeCardCompact : "",
    isDimmed ? styles.nodeCardDimmed : "",
    focusRole === "focused" ? styles.nodeCardFocused : "",
    isBottleneckHighlighted ? styles.nodeCardBottleneck : "",
    isSelected ? styles.nodeCardSelected : "",
  ]
    .filter(Boolean)
    .join(" ");

  const ariaLabelParts = [
    viewModel.title,
    viewModel.executionLabel,
    viewModel.effectivePriority,
    viewModel.statusLabel,
  ];
  if (viewModel.inheritedBlockSource !== null) {
    ariaLabelParts.push(`Blocked via ${viewModel.inheritedBlockSource.title}`);
  }
  if (showImpactBadge) {
    ariaLabelParts.push(
      viewModel.impactBadgeKind === "unlocks"
        ? `Unlocks ${viewModel.impactBadgeCount}`
        : `Helps move ${viewModel.impactBadgeCount}`,
    );
  }

  return (
    <article
      className={cardClasses}
      aria-label={ariaLabelParts.join(", ")}
      data-testid={`graph-node-card-${viewModel.id}`}
      data-node-id={viewModel.id}
      data-visual-state={viewModel.visualState}
      data-focus-role={focusRole ?? "none"}
      data-bottleneck={isBottleneckHighlighted ? "true" : "false"}
      data-dimmed={isDimmed ? "true" : "false"}
      data-zoomed-out={isZoomedOut ? "true" : "false"}
      data-compact={isCompact ? "true" : "false"}
      data-scope-role={viewModel.scopeRole}
      data-selected={isSelected ? "true" : "false"}
    >
      <Handle
        type="target"
        position={Position.Left}
        isConnectable={false}
        className={styles.handleHidden}
      />

      {/* Row 1: Header (always visible) */}
      <div className={styles.nodeRowHeader}>
        <div className={styles.nodeHeaderLeft}>
          {!isZoomedOut && (
            <span className={styles.nodeTypeChip} title={viewModel.executionLabel}>
              <span className={styles.nodeChipIcon} aria-hidden="true">
                {getEntityIcon(viewModel.entityType)}
              </span>
              <span className={styles.nodeChipText}>{viewModel.executionLabel}</span>
            </span>
          )}
          {showPriority && (
            <span
              className={`${styles.nodePriorityChip} ${isHighPriority ? styles.nodePriorityHigh : ""}`}
              title={priorityTitle}
            >
              {priorityText}
            </span>
          )}
        </div>
        <span
          className={getStatusPillClass(viewModel.visualState, viewModel.isOverdue)}
          title={viewModel.statusLabel}
        >
          <span className={styles.nodeChipIcon} aria-hidden="true">
            {getStatusIcon(viewModel.visualState)}
          </span>
          {showStatusText && (
            <span className={styles.nodeStatusLabel}>{viewModel.statusLabel}</span>
          )}
        </span>
      </div>

      {/* Row 2: Title (always visible) */}
      <div className={styles.nodeTitle} title={viewModel.title}>
        {viewModel.title}
      </div>

      {/* Row 3: Footer Metadata */}
      <div className={styles.nodeRowFooter}>
        {showImpactBadge && (
          <span
            className={
              viewModel.impactBadgeKind === "unlocks"
                ? styles.impactBadgeUnlocks
                : styles.impactBadgeHelps
            }
            title={buildImpactTooltip(viewModel)}
          >
            {viewModel.impactBadgeKind === "unlocks"
              ? `Unlocks ${viewModel.impactBadgeCount}`
              : `Helps move ${viewModel.impactBadgeCount}`}
          </span>
        )}

        {showPinnedBadge && <span className={styles.metaChip}>Pinned</span>}

        {!isZoomedOut && viewModel.inheritedBlockSource !== null && (
          <span
            className={`${styles.metaChip} ${styles.metaChipBlockedVia}`}
            title={`Blocked via ${viewModel.inheritedBlockSource.title}`}
          >
            Blocked via {viewModel.inheritedBlockSource.title}
          </span>
        )}

        {!isZoomedOut && viewModel.scopeRole === "boundary" && (
          <span
            className={`${styles.metaChip} ${styles.metaChipBoundary}`}
            title={`Cross-room boundary: ${viewModel.primarySpaceLabel}`}
          >
            {viewModel.primarySpaceLabel}
          </span>
        )}

        {!isZoomedOut &&
          viewModel.scopeRole === "boundary" &&
          viewModel.hiddenUpstreamOutsideFilterCount > 0 && (
            <span className={`${styles.metaChip} ${styles.metaChipBoundary}`}>
              +{viewModel.hiddenUpstreamOutsideFilterCount} upstream outside filter
            </span>
          )}

        {!isZoomedOut && viewModel.scopeRole === "in_scope" && viewModel.primarySpaceLabel && (
          <span className={styles.metaChip}>{viewModel.primarySpaceLabel}</span>
        )}

        {showDualWaitDate && <span className={styles.metaChip}>{waitDateText}</span>}

        {showOverdueChip && (
          <span className={`${styles.metaChip} ${styles.metaChipOverdue}`}>
            {viewModel.overdueDays !== null && viewModel.overdueDays > 0
              ? `Overdue ${viewModel.overdueDays}d`
              : "Due today"}
          </span>
        )}
      </div>

      <Handle
        type="source"
        position={Position.Right}
        isConnectable={false}
        className={styles.handleHidden}
      />
    </article>
  );
}

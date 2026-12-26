import type {
  BlastRadius,
  BlockableEntityType,
  EntityId,
  EntityType,
  ExecutionType,
  Priority,
} from "../../domain";

export type GraphNodeVisualState =
  | "resolved"
  | "deferred_conflict"
  | "deferred"
  | "ready"
  | "upcoming_date"
  | "blocked"
  | "waiting_external"
  | "actionable";

export type GraphEdgeKind = "depends_on" | "fulfills" | "advances" | "parent_of";

export type GraphScopeRole = "in_scope" | "boundary";

export type GraphImpactBadgeKind = "unlocks" | "helps_move" | "none";

export type GraphKeyboardNavDirection = "left" | "right" | "up" | "down";

export interface GraphFilterState {
  readonly spaceIds: readonly EntityId[];
  readonly bundleIds: readonly EntityId[];
  readonly gateIds: readonly EntityId[];
  readonly contactIds: readonly EntityId[];
  readonly showDeferred: boolean;
  readonly showResolved: boolean;
  readonly showStandalone: boolean | null;
  readonly highlightBottlenecks: boolean;
}

export interface InheritedBlockSourceInfo {
  readonly id: EntityId;
  readonly title: string;
  readonly kind: "deliverable" | "task";
}

export interface GraphNodeViewModel {
  readonly id: EntityId;
  readonly entityType: BlockableEntityType;
  readonly title: string;
  readonly visualState: GraphNodeVisualState;
  readonly statusLabel: string;
  readonly statusDetail: string | null;
  readonly isPinnedCompleted: boolean;
  readonly priority: Priority;
  readonly effectivePriority: Priority;
  readonly isPriorityInherited: boolean;
  readonly prioritySourceTitle: string | null;
  readonly executionType: ExecutionType | null;
  readonly executionLabel: string;
  readonly isOverdue: boolean;
  readonly overdueDays: number | null;
  readonly waitDateLabel: string | null;
  readonly inheritedBlockSource: InheritedBlockSourceInfo | null;
  readonly spaceIds: readonly EntityId[];
  readonly primarySpaceLabel: string;
  readonly bundleIds: readonly EntityId[];
  readonly blastRadius: BlastRadius;
  readonly visibleDownstreamCount: number;
  readonly hiddenDownstreamCount: number;
  readonly impactBadgeKind: GraphImpactBadgeKind;
  readonly impactBadgeCount: number;
  readonly scopeRole: GraphScopeRole;
  readonly hiddenUpstreamOutsideFilterCount: number;
  readonly isStandalone: boolean;
  readonly isResolved: boolean;
  readonly isEffectivelyDeferred: boolean;
  readonly deferredConflictCount: number;
}

export interface GraphEdgeViewModel {
  readonly id: string;
  readonly source: EntityId;
  readonly target: EntityId;
  readonly kind: GraphEdgeKind;
  readonly legendLabel: string;
  readonly tooltipText: string;
  readonly isSourceResolved: boolean;
  readonly carriesInheritedBlock: boolean;
}

export interface GraphFilterCounts {
  readonly visibleCount: number;
  readonly totalBlockableCount: number;
  readonly hiddenResolvedCount: number;
  readonly hiddenDeferredCount: number;
  readonly hiddenStandaloneCount: number;
  readonly hiddenOutOfScopeCount: number;
  readonly activeScopeFilterCount: number;
}

export interface WidenedGroupNotice {
  readonly groupId: EntityId;
  readonly groupType: "space" | "bundle" | "contact";
  readonly groupTitle: string;
}

export interface GraphProjectionResult {
  readonly nodes: readonly GraphNodeViewModel[];
  readonly edges: readonly GraphEdgeViewModel[];
  readonly nodesById: ReadonlyMap<EntityId, GraphNodeViewModel>;
  readonly counts: GraphFilterCounts;
  readonly connectedNodeIds: readonly EntityId[];
  readonly standaloneNodeIds: readonly EntityId[];
  readonly totalVisibleEdgeCount: number;
  readonly scopeFilterWidenedForGroup: WidenedGroupNotice | null;
  readonly autoHiddenStandaloneCount: number;
}

export type FocusNodeRole =
  | "focused"
  | "upstream_root"
  | "upstream_chain"
  | "inherited_block_source"
  | "execution_context"
  | "downstream_immediate"
  | "downstream_partial"
  | "dimmed";

export interface FocusHighlight {
  readonly focusId: EntityId;
  readonly focusKind: "single" | "group";
  readonly focusEntityType: EntityType;
  readonly focusTitle: string;
  readonly nodeRoles: ReadonlyMap<EntityId, FocusNodeRole>;
  readonly highlightedEdgeIds: ReadonlySet<string>;
  readonly memberIds: readonly EntityId[];
  readonly upstreamRootIds: readonly EntityId[];
  readonly downstreamImmediateIds: readonly EntityId[];
  readonly downstreamPartialIds: readonly EntityId[];
  readonly externalBlockerCount: number;
  readonly externalDownstreamCount: number;
}

export interface BottleneckItem {
  readonly id: EntityId;
  readonly entityType: BlockableEntityType;
  readonly title: string;
  readonly visualState: GraphNodeVisualState;
  readonly statusLabel: string;
  readonly effectivePriority: Priority;
  readonly isDeferredConflict: boolean;
  readonly immediatelyUnblocksCount: number;
  readonly totalBlastRadius: number;
  readonly impactBadgeKind: "unlocks" | "helps_move";
  readonly needsMyAction: boolean;
}

export interface LayoutOptions {
  readonly compact: boolean;
}

export interface PositionedGraphNode {
  readonly id: EntityId;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly isStandalone: boolean;
}

export interface GraphLayoutResult {
  readonly nodes: readonly PositionedGraphNode[];
  readonly connectedBounds: { readonly width: number; readonly height: number };
  readonly shelfOriginY: number | null;
  readonly bounds: { readonly width: number; readonly height: number };
}

import type { RecurrenceRule, RecurringUrgency } from "./recurrenceTypes";
import type { EntityId, SnapshotValidationError } from "./snapshot";

export type * from "./recurrenceTypes";
export type { EntityId };

// ============================================================================
// 2. Primitive, Temporal & Context Types
// ============================================================================

export type EntityType =
  "space" | "gate" | "deliverable" | "task" | "bundle" | "contact" | "fixture";

export type BlockableEntityType = "gate" | "deliverable" | "task";

export type Priority = "P0" | "P1" | "P2" | "P3";

export type ExecutionType =
  "diy" | "outreach" | "purchase" | "vendor" | "coordination" | "discovery";

export type DeliveryExecutionType = "diy" | "purchase" | "vendor";

export type GateStatus = "locked" | "unlocked";

export type DeliverableStatus = "planned" | "in_progress" | "deferred" | "done" | "canceled";

export type TaskStatus = "todo" | "in_progress" | "deferred" | "done" | "canceled";

export type AnyNodeStatus = GateStatus | DeliverableStatus | TaskStatus;

export type GateBallInCourt = "me" | "external" | "none";

export type TaskBallInCourt = "me" | "external";

export type BundleKind = "vendor_quote" | "work_window" | "purchase_batch";

export type BundleContactRole = "candidate" | "selected" | "rejected";

export type FixtureKind =
  | "appliance"
  | "cabinetry"
  | "furniture"
  | "plumbing_fixture"
  | "lighting"
  | "electrical"
  | "opening"
  | "other";

/** Calendar date formatted as YYYY-MM-DD in the Gregorian calendar. */
export type IsoDate = string;

/** ISO-8601 timestamp with explicit Z or ±HH:MM offset. */
export type IsoTimestamp = string;

export interface MutationContext {
  readonly now: IsoTimestamp;
  readonly nextId?: () => EntityId;
}

// ============================================================================
// 3. Persisted Graph Schema (CasaOpsGraph)
// ============================================================================

export interface Space {
  readonly id: EntityId;
  readonly title: string;
  readonly description: string;
  readonly parent_id: EntityId | null;
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}

export interface Gate {
  readonly id: EntityId;
  readonly title: string;
  readonly description: string;
  readonly parent_id: EntityId | null;
  readonly status: GateStatus;
  readonly unlock_date: IsoDate | null;
  readonly ball_in_court: GateBallInCourt;
  readonly follow_up_date: IsoDate | null;
  readonly priority: Priority | null;
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}

export interface Deliverable {
  readonly id: EntityId;
  readonly title: string;
  readonly description: string;
  readonly status: DeliverableStatus;
  readonly priority: Priority;
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}

export interface Task {
  readonly id: EntityId;
  readonly title: string;
  readonly description: string;
  readonly parent_id: EntityId | null;
  readonly execution_type: ExecutionType | null;
  readonly status: TaskStatus;
  readonly priority: Priority;
  readonly ball_in_court: TaskBallInCourt;
  readonly follow_up_date: IsoDate | null;
  readonly scheduled_date: IsoDate | null;
  readonly recurrence: RecurrenceRule | null;
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}

export interface Bundle {
  readonly id: EntityId;
  readonly title: string;
  readonly description: string;
  readonly kind: BundleKind;
  readonly notes: string;
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}

export interface Contact {
  readonly id: EntityId;
  readonly name: string;
  readonly role_or_trade: string;
  readonly phone: string;
  readonly email: string;
  readonly notes: string;
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}

export interface Fixture {
  readonly id: EntityId;
  readonly title: string;
  readonly kind: FixtureKind;
  readonly space_id: EntityId;
  readonly notes?: string;
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}

export type CoreEntity = Space | Gate | Deliverable | Task | Bundle | Contact | Fixture;

export type BlockableEntity = Gate | Deliverable | Task;

export interface DependsOnEdge {
  readonly from_id: EntityId;
  readonly to_id: EntityId;
}

export interface FulfillsEdge {
  readonly task_id: EntityId;
  readonly deliverable_id: EntityId;
}

export interface AdvancesEdge {
  readonly task_id: EntityId;
  readonly gate_id: EntityId;
}

export interface InSpaceEdge {
  readonly entity_id: EntityId;
  readonly space_id: EntityId;
}

export interface InBundleEdge {
  readonly entity_id: EntityId;
  readonly bundle_id: EntityId;
}

export interface HasContactEdge {
  readonly entity_id: EntityId;
  readonly contact_id: EntityId;
  readonly role: BundleContactRole | null;
}

export interface TargetsEdge {
  readonly entity_id: EntityId;
  readonly fixture_id: EntityId;
}

export interface GraphEdges {
  readonly depends_on: readonly DependsOnEdge[];
  readonly fulfills: readonly FulfillsEdge[];
  readonly advances: readonly AdvancesEdge[];
  readonly in_space: readonly InSpaceEdge[];
  readonly in_bundle: readonly InBundleEdge[];
  readonly has_contact: readonly HasContactEdge[];
  readonly targets: readonly TargetsEdge[];
}

export type MediaMimeType = "image/png" | "image/jpeg" | "image/webp";

export interface MediaRemoteRef {
  readonly provider: "firebase_storage";
  readonly path: string;
}

export interface MediaRef {
  readonly id: EntityId;
  readonly sha256: string;
  readonly mime: MediaMimeType;
  readonly width: number;
  readonly height: number;
  readonly byte_size: number;
  readonly remote?: MediaRemoteRef;
}

export interface FloorPlan {
  readonly id: EntityId;
  readonly label: string;
  readonly order: number;
  readonly space_id?: EntityId;
  readonly media: MediaRef;
  readonly replaced_at?: IsoTimestamp;
}

export type RegionKind = "room" | "component";
export type RegionStatus = "suggested" | "confirmed";
export type NormalizedPoint = readonly [x: number, y: number];

export interface Region {
  readonly id: EntityId;
  readonly floor_id: EntityId;
  readonly kind: RegionKind;
  readonly polygon: readonly NormalizedPoint[];
  readonly label: string;
  readonly confidence?: number;
  readonly status: RegionStatus;
  readonly needs_review?: true;
  readonly bound_entity_id?: EntityId;
}

export type SystemTimelineEvent =
  | {
      readonly type: "status_changed";
      readonly from_status: AnyNodeStatus;
      readonly to_status: AnyNodeStatus;
    }
  | {
      readonly type: "ball_in_court_flipped";
      readonly from_owner: GateBallInCourt;
      readonly to_owner: GateBallInCourt;
    }
  | {
      readonly type: "gate_unlocked";
      readonly early_unlock: boolean;
    }
  | {
      readonly type: "prerequisite_canceled";
      readonly prerequisite_id: EntityId;
      readonly prerequisite_title: string;
    }
  | {
      readonly type: "auto_reopened";
      readonly triggered_by_id: EntityId;
      readonly triggered_by_title: string;
      readonly from_status: AnyNodeStatus;
      readonly to_status: AnyNodeStatus;
    }
  | {
      readonly type: "discovery_expanded";
      readonly spawned_ids: readonly EntityId[];
    }
  | {
      readonly type: "bulk_wired_gate";
      readonly gate_id: EntityId;
      readonly gate_title: string;
      readonly bundle_id: EntityId;
      readonly bundle_title: string;
    }
  | {
      readonly type: "occurrence_completed";
      readonly completed_on: IsoDate;
      readonly previous_scheduled_date: IsoDate | null;
      readonly next_scheduled_date: IsoDate;
      readonly previous_ball_in_court?: TaskBallInCourt;
      readonly previous_follow_up_date?: IsoDate | null;
      readonly note?: string;
    }
  | {
      readonly type: "occurrence_skipped";
      readonly skipped_on: IsoDate;
      readonly previous_scheduled_date: IsoDate | null;
      readonly next_scheduled_date: IsoDate;
      readonly previous_ball_in_court?: TaskBallInCourt;
      readonly previous_follow_up_date?: IsoDate | null;
      readonly note?: string;
    };

export type TimelineEntry =
  | {
      readonly id: EntityId;
      readonly entity_id: EntityId;
      readonly created_at: IsoTimestamp;
      readonly kind: "note";
      readonly text: string;
    }
  | {
      readonly id: EntityId;
      readonly entity_id: EntityId;
      readonly created_at: IsoTimestamp;
      readonly kind: "system";
      readonly event: SystemTimelineEvent;
    };

export interface ReferenceSpec {
  readonly id: EntityId;
  readonly entity_id: EntityId;
  readonly kind: "note" | "link";
  readonly label: string;
  readonly value: string;
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}

export interface CancellationReview {
  readonly id: EntityId;
  readonly dependent_id: EntityId;
  readonly canceled_prerequisite_id: EntityId;
  readonly canceled_at: IsoTimestamp;
  readonly dismissed_at: IsoTimestamp | null;
}

export interface CasaOpsGraph {
  readonly spaces: Readonly<Record<EntityId, Space>>;
  readonly gates: Readonly<Record<EntityId, Gate>>;
  readonly deliverables: Readonly<Record<EntityId, Deliverable>>;
  readonly tasks: Readonly<Record<EntityId, Task>>;
  readonly bundles: Readonly<Record<EntityId, Bundle>>;
  readonly contacts: Readonly<Record<EntityId, Contact>>;
  readonly fixtures: Readonly<Record<EntityId, Fixture>>;
  readonly edges: GraphEdges;
  readonly timeline: readonly TimelineEntry[];
  readonly reference_specs: readonly ReferenceSpec[];
  readonly cancellation_reviews: readonly CancellationReview[];
  readonly floor_plans: readonly FloorPlan[];
  readonly regions: readonly Region[];
}

// ============================================================================
// 4. Structural Invariants, G_prec Diagnostics & Full Validation
// ============================================================================

export type PrecedenceRelation =
  | "depends_on"
  | "inherited_blocking"
  | "task_parent_of"
  | "fulfills"
  | "gate_parent_of"
  | "advances";

export interface CycleStep {
  readonly from_id: EntityId;
  readonly to_id: EntityId;
  readonly relation: PrecedenceRelation;
  readonly via_path: readonly EntityId[];
}

export type CycleHintCode =
  | "use_depends_on_instead_of_fulfills"
  | "use_depends_on_instead_of_parent_of"
  | "existing_precedence_conflict";

export interface CycleDiagnostic {
  readonly steps: readonly CycleStep[];
  readonly hint_code: CycleHintCode;
  readonly message: string;
}

export interface GraphValidationIssue {
  readonly code: DomainErrorCode;
  readonly path: string;
  readonly message: string;
  readonly cycle?: CycleDiagnostic;
  readonly cycle_node_ids?: readonly EntityId[];
}

export interface GraphSnapshotValidationError {
  readonly code: SnapshotValidationError["code"];
  readonly message: string;
  readonly issues?: readonly GraphValidationIssue[];
}

// ============================================================================
// 5. Derived Graph State, Operational Queues & Queries
// ============================================================================

export type BlockingReason =
  | { readonly kind: "depends_on"; readonly source_id: EntityId }
  | { readonly kind: "unlock_date"; readonly gate_id: EntityId; readonly unlock_date: IsoDate }
  | { readonly kind: "inherited_from_parent_task"; readonly ancestor_id: EntityId }
  | { readonly kind: "inherited_from_deliverable"; readonly deliverable_id: EntityId };

export type RootBlockerKind =
  "unlock_date" | "gate" | "external_task" | "actionable_task" | "deferred_dependency";

export interface RootBlocker {
  readonly node_id: EntityId;
  readonly entity_type: BlockableEntityType;
  readonly kind: RootBlockerKind;
  readonly unlock_date: IsoDate | null;
}

export interface BlastRadius {
  readonly total: number;
  readonly downstream_ids: readonly EntityId[];
  readonly immediately_unblocks_ids: readonly EntityId[];
  readonly partially_unblocks_ids: readonly EntityId[];
}

export interface DerivedBlockableBase {
  readonly id: EntityId;
  readonly is_resolved: boolean;
  readonly is_effectively_deferred: boolean;
  readonly deferred_via_ids: readonly EntityId[];
  readonly is_blocked: boolean;
  readonly blocking_reasons: readonly BlockingReason[];
  readonly root_blockers: readonly RootBlocker[];
  readonly is_date_only_wait: boolean;
  readonly effective_priority: Priority;
  readonly priority_source_id: EntityId | null;
  readonly is_priority_inherited: boolean;
  readonly blast_radius: BlastRadius;
}

export interface DerivedGateState extends DerivedBlockableBase {
  readonly unlocked_sub_gate_count: number;
  readonly locked_sub_gate_count: number;
  readonly delegated_to_task_ids: readonly EntityId[];
  readonly is_delegated: boolean;
  readonly is_ready_to_unlock: boolean;
  readonly is_rollup_umbrella: boolean;
}

export interface DerivedDeliverableState extends DerivedBlockableBase {
  readonly done_delivery_task_count: number;
  readonly done_prep_task_count: number;
  readonly canceled_fulfills_count: number;
  readonly unresolved_fulfills_count: number;
  readonly deferred_fulfills_ids: readonly EntityId[];
  readonly is_ready_to_complete: boolean;
}

export interface DerivedTaskState extends DerivedBlockableBase {
  readonly done_child_count: number;
  readonly canceled_child_count: number;
  readonly unresolved_child_count: number;
  readonly deferred_child_ids: readonly EntityId[];
  readonly overdue_pushed_gate_ids: readonly EntityId[];
  readonly is_ready_to_complete: boolean;
  readonly is_recurring: boolean;
  readonly is_within_recurring_lead_window: boolean;
  readonly recurring_urgency: RecurringUrgency | null;
  readonly last_completed_on: IsoDate | null;
  readonly occurrence_completion_count: number;
  readonly has_occurrence_history: boolean;
}

export type NeedsNextActionReason = "stalled_on_deferred_work" | "no_delivery_step_yet";

export interface NeedsNextActionEntry {
  readonly entity_id: EntityId;
  readonly entity_type: "deliverable" | "task";
  readonly reason: NeedsNextActionReason;
}

export interface PrerequisiteCanceledReviewEntry {
  readonly entity_id: EntityId;
  readonly entity_type: BlockableEntityType;
  readonly review_ids: readonly EntityId[];
  readonly canceled_prerequisite_ids: readonly EntityId[];
  readonly latest_canceled_at: IsoTimestamp;
}

export interface UpcomingDateEntry {
  readonly gate_id: EntityId;
  readonly unlock_date: IsoDate;
  readonly is_rollup_umbrella: boolean;
  readonly locked_sub_gate_count: number;
}

export interface DeferredQueueEntry {
  readonly entity_id: EntityId;
  readonly entity_type: "deliverable" | "task";
  readonly active_blocked_dependent_ids: readonly EntityId[];
}

export interface OperationalQueues {
  readonly ready_to_complete_or_unlock: readonly EntityId[];
  readonly needs_next_action: readonly NeedsNextActionEntry[];
  readonly prerequisite_canceled_review: readonly PrerequisiteCanceledReviewEntry[];
  readonly actionable_now: readonly EntityId[];
  readonly waiting_on_third_parties: readonly EntityId[];
  readonly upcoming_dates: readonly UpcomingDateEntry[];
  readonly upcoming_routines: readonly EntityId[];
  readonly passive_watch: readonly EntityId[];
  readonly blocked: readonly EntityId[];
  readonly deferred: readonly DeferredQueueEntry[];
}

export interface FocusBadges {
  readonly passive_watch_overdue_count: number;
  readonly waiting_overdue_count: number;
  readonly deferred_conflict_count: number;
}

export interface SpaceRollup {
  readonly space_id: EntityId;
  readonly done: number;
  readonly active: number;
  readonly deferred: number;
  readonly canceled: number;
  readonly has_active_or_done: boolean;
  readonly recurring_total: number;
  readonly recurring_due_count: number;
  readonly recurring_overdue_count: number;
}

export interface BundleRollup {
  readonly bundle_id: EntityId;
  readonly done: number;
  readonly active: number;
  readonly deferred: number;
  readonly canceled: number;
  readonly has_active_or_done: boolean;
  readonly effective_priority: Priority | null;
  readonly recurring_total: number;
  readonly recurring_due_count: number;
  readonly recurring_overdue_count: number;
}

export type TaskContactFallback =
  | {
      readonly kind: "direct";
      readonly contact_ids: readonly EntityId[];
    }
  | {
      readonly kind: "inherited_selected";
      readonly contact_ids: readonly EntityId[];
      readonly bundle_ids: readonly EntityId[];
    }
  | {
      readonly kind: "inherited_single_candidate";
      readonly contact_id: EntityId;
      readonly bundle_id: EntityId;
    }
  | {
      readonly kind: "multiple_candidates";
      readonly candidate_count: number;
      readonly contact_ids: readonly EntityId[];
      readonly bundle_ids: readonly EntityId[];
    }
  | {
      readonly kind: "none";
    };

export interface DerivedGraphState {
  readonly today: IsoDate;
  readonly gates: Readonly<Record<EntityId, DerivedGateState>>;
  readonly deliverables: Readonly<Record<EntityId, DerivedDeliverableState>>;
  readonly tasks: Readonly<Record<EntityId, DerivedTaskState>>;
  readonly queues: OperationalQueues;
  readonly focus_badges: FocusBadges;
  readonly space_rollups: Readonly<Record<EntityId, SpaceRollup>>;
  readonly bundle_rollups: Readonly<Record<EntityId, BundleRollup>>;
  readonly task_contact_fallbacks: Readonly<Record<EntityId, TaskContactFallback>>;
}

export type ActionableSortMode = "priority_first" | "most_unlocks_first";

export interface AggregatedTimelineItem {
  readonly entry: TimelineEntry;
  readonly source_entity_id: EntityId;
  readonly source_entity_type: "contact" | "task" | "gate" | "bundle";
  readonly source_entity_title: string;
  readonly is_direct: boolean;
}

export type SpaceSpecSource =
  | "direct_space"
  | "targeted_fixture"
  | "parent_task"
  | "fulfilled_deliverable"
  | "dependent_deliverable"
  | "bundle_deliverable";

export interface InheritedSpaceSpec {
  readonly space_id: EntityId;
  readonly space_title: string;
  readonly source: SpaceSpecSource;
  readonly spec: ReferenceSpec;
}

export interface NodeLineage {
  readonly node_id: EntityId;
  readonly entity_type: BlockableEntityType;
  readonly upstream_direct_blocker_ids: readonly EntityId[];
  readonly upstream_root_blockers: readonly RootBlocker[];
  readonly fulfills_task_ids: readonly EntityId[];
  readonly downstream_direct_dependent_ids: readonly EntityId[];
  readonly downstream_transitive_dependent_ids: readonly EntityId[];
}

// ============================================================================
// 6. Pure Query Simulators & Proactive Guards
// ============================================================================

export type CandidateEdge =
  | { readonly type: "depends_on"; readonly from_id: EntityId; readonly to_id: EntityId }
  | { readonly type: "fulfills"; readonly task_id: EntityId; readonly deliverable_id: EntityId }
  | { readonly type: "advances"; readonly task_id: EntityId; readonly gate_id: EntityId }
  | { readonly type: "parent_of"; readonly child_id: EntityId; readonly parent_id: EntityId };

export type CandidateEdgeDirectionHint =
  | "already_blocks_target"
  | "waits_on_target"
  | "already_ancestor"
  | "target_already_resolved"
  | "self_reference"
  | "duplicate"
  | "invalid_endpoint";

export type CandidateEdgeCheck =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly code:
        | "ENTITY_NOT_FOUND"
        | "INVALID_EDGE_ENDPOINT"
        | "SELF_REFERENCE"
        | "DUPLICATE_EDGE"
        | "FOREST_CYCLE"
        | "G_PREC_CYCLE"
        | "CONTAINMENT_INCONSISTENCY"
        | "RECURRING_TASK_GRAPH_CONFLICT";
      readonly direction_hint: CandidateEdgeDirectionHint;
      readonly message: string;
      readonly cycle?: CycleDiagnostic;
      readonly cycle_node_ids?: readonly EntityId[];
      readonly precedence_pair?: {
        readonly earlier_id: EntityId;
        readonly later_id: EntityId;
      };
    };

export interface BlockedActiveDependentImpact {
  readonly dependent_id: EntityId;
  readonly deferred_blocker_ids: readonly EntityId[];
}

export interface DeferralImpact {
  readonly newly_effectively_deferred_task_ids: readonly EntityId[];
  readonly blocked_active_dependents: readonly BlockedActiveDependentImpact[];
  readonly stalled_active_deliverable_ids: readonly EntityId[];
  readonly stalled_active_parent_task_ids: readonly EntityId[];
  readonly undelegated_locked_gate_ids: readonly EntityId[];
  readonly remaining_active_shared_task_ids: readonly EntityId[];
  readonly has_active_impact: boolean;
}

export type ParentTaskCancelOutcome = "none" | "ready_to_complete" | "returned_to_leaf";

export interface CancellationImpact {
  readonly direct_dependents_becoming_unblocked_ids: readonly EntityId[];
  readonly direct_dependents_remaining_blocked_ids: readonly EntityId[];
  readonly deferred_direct_dependent_ids: readonly EntityId[];
  readonly transitive_downstream_count: number;
  readonly parent_task_outcome: ParentTaskCancelOutcome;
  readonly parent_task_id: EntityId | null;
  readonly done_sibling_count: number;
  readonly canceled_sibling_count: number;
}

export interface BulkWirePreCheckedItem {
  readonly entity_id: EntityId;
  readonly entity_type: "deliverable" | "task";
  readonly is_tbd: boolean;
}

export interface BulkWireInheritsItem {
  readonly task_id: EntityId;
  readonly via_deliverable_ids: readonly EntityId[];
  readonly is_direct_bundle_member: boolean;
}

export interface BulkWireCycleItem {
  readonly entity_id: EntityId;
  readonly entity_type: "deliverable" | "task";
  readonly cycle: CycleDiagnostic;
}

export interface BulkWirePreviewSummary {
  readonly pre_checked_count: number;
  readonly unchecked_early_work_count: number;
  readonly inherits_via_deliverable_count: number;
  readonly already_linked_count: number;
  readonly would_create_cycle_count: number;
  readonly resolved_skipped_count: number;
}

export interface BulkWirePreview {
  readonly gate_id: EntityId;
  readonly bundle_id: EntityId;
  readonly pre_checked: readonly BulkWirePreCheckedItem[];
  readonly unchecked_early_work_ids: readonly EntityId[];
  readonly inherits_via_deliverable: readonly BulkWireInheritsItem[];
  readonly already_linked_ids: readonly EntityId[];
  readonly would_create_cycle: readonly BulkWireCycleItem[];
  readonly resolved_skipped_ids: readonly EntityId[];
  readonly summary: BulkWirePreviewSummary;
}

export type DeleteChildrenPolicy = "reject" | "reparent_to_parent" | "cascade";

export type DeleteFixturesPolicy = "reject" | "move" | "delete";

export interface DeleteEntityOptions {
  readonly children_policy?: DeleteChildrenPolicy;
  readonly fixtures_policy?: DeleteFixturesPolicy;
  readonly move_fixtures_to?: EntityId;
  readonly move_items_to?: EntityId;
}

export interface DeleteImpact {
  readonly allowed: boolean;
  readonly blocked_reason:
    | "HAS_CHILDREN_DELETE_REJECTED"
    | "CONTAINMENT_INCONSISTENCY"
    | "SPACE_HAS_FIXTURES"
    | null;
  readonly deleted_ids: readonly EntityId[];
  readonly direct_child_ids: readonly EntityId[];
  readonly reparented_child_ids: readonly EntityId[];
  readonly affected_dependent_ids: readonly EntityId[];
  readonly affected_fixture_ids: readonly EntityId[];
  readonly unbound_region_ids: readonly EntityId[];
  readonly cleared_floor_ids: readonly EntityId[];
  readonly removed_edge_count: number;
  readonly removed_timeline_count: number;
  readonly removed_spec_count: number;
  readonly removed_cancellation_review_count: number;
}

// ============================================================================
// 7. Pure Graph Mutations & Compound Workflows
// ============================================================================

export interface GraphMutationOutput {
  readonly graph: CasaOpsGraph;
}

export interface EntityMutationOutput<TEntity extends CoreEntity> {
  readonly graph: CasaOpsGraph;
  readonly entity: TEntity;
}

export interface CreateSpaceInput {
  readonly id?: EntityId;
  readonly title: string;
  readonly description?: string;
  readonly parent_id?: EntityId | null;
}

export interface UpdateSpacePatch {
  readonly title?: string;
  readonly description?: string;
}

export interface CreateGateInput {
  readonly id?: EntityId;
  readonly title: string;
  readonly description?: string;
  readonly parent_id?: EntityId | null;
  readonly status?: GateStatus;
  readonly unlock_date?: IsoDate | null;
  readonly ball_in_court?: GateBallInCourt;
  readonly follow_up_date?: IsoDate | null;
  readonly priority?: Priority | null;
}

export interface UpdateGatePatch {
  readonly title?: string;
  readonly description?: string;
  readonly unlock_date?: IsoDate | null;
  readonly follow_up_date?: IsoDate | null;
  readonly priority?: Priority | null;
}

export interface CreateDeliverableInput {
  readonly id?: EntityId;
  readonly title: string;
  readonly description?: string;
  readonly status?: DeliverableStatus;
  readonly priority?: Priority;
}

export interface UpdateDeliverablePatch {
  readonly title?: string;
  readonly description?: string;
  readonly priority?: Priority;
}

export interface CreateTaskInput {
  readonly id?: EntityId;
  readonly title: string;
  readonly description?: string;
  readonly parent_id?: EntityId | null;
  readonly execution_type?: ExecutionType | null;
  readonly status?: TaskStatus;
  readonly priority?: Priority;
  readonly ball_in_court?: TaskBallInCourt;
  readonly follow_up_date?: IsoDate | null;
  readonly scheduled_date?: IsoDate | null;
  readonly recurrence?: RecurrenceRule | null;
}

export interface UpdateTaskPatch {
  readonly title?: string;
  readonly description?: string;
  readonly execution_type?: ExecutionType | null;
  readonly priority?: Priority;
  readonly follow_up_date?: IsoDate | null;
  readonly scheduled_date?: IsoDate | null;
  readonly recurrence?: RecurrenceRule | null;
}

export interface CreateBundleInput {
  readonly id?: EntityId;
  readonly title: string;
  readonly description?: string;
  readonly kind: BundleKind;
  readonly notes?: string;
}

export interface UpdateBundlePatch {
  readonly title?: string;
  readonly description?: string;
  readonly kind?: BundleKind;
  readonly notes?: string;
}

export interface CreateContactInput {
  readonly id?: EntityId;
  readonly name: string;
  readonly role_or_trade?: string;
  readonly phone?: string;
  readonly email?: string;
  readonly notes?: string;
}

export interface UpdateContactPatch {
  readonly name?: string;
  readonly role_or_trade?: string;
  readonly phone?: string;
  readonly email?: string;
  readonly notes?: string;
}

export interface CreateFixtureInput {
  readonly id?: EntityId;
  readonly title: string;
  readonly kind: FixtureKind;
  readonly space_id: EntityId;
  readonly notes?: string;
}

export interface UpdateFixturePatch {
  readonly title?: string;
  readonly kind?: FixtureKind;
  readonly space_id?: EntityId;
  readonly notes?: string;
}

export interface TransitionStatusOutput {
  readonly graph: CasaOpsGraph;
  readonly auto_reopened_ids: readonly EntityId[];
  readonly promoted_ready_ids: readonly EntityId[];
  readonly returned_to_leaf_parent_ids: readonly EntityId[];
  readonly passive_gates_without_advances_ids: readonly EntityId[];
  readonly open_advances_task_ids: readonly EntityId[];
}

export interface FlipBallInCourtOptions {
  readonly follow_up_date?: IsoDate | null;
  readonly note?: string;
}

export interface AddReferenceSpecInput {
  readonly id?: EntityId;
  readonly entity_id: EntityId;
  readonly kind: "note" | "link";
  readonly label: string;
  readonly value: string;
}

export interface UpdateReferenceSpecPatch {
  readonly kind?: "note" | "link";
  readonly label?: string;
  readonly value?: string;
}

export interface DeleteEntityOutput {
  readonly graph: CasaOpsGraph;
  readonly deleted_ids: readonly EntityId[];
}

export interface DiscoverySpawnTaskDraft {
  readonly kind: "task";
  readonly temp_key: string;
  readonly id?: EntityId;
  readonly title: string;
  readonly description?: string;
  readonly execution_type?: ExecutionType | null;
  readonly priority?: Priority;
  readonly ball_in_court?: TaskBallInCourt;
  readonly follow_up_date?: IsoDate | null;
  readonly scheduled_date?: IsoDate | null;
  readonly space_ids?: readonly EntityId[];
  readonly bundle_ids?: readonly EntityId[];
  readonly contact_ids?: readonly EntityId[];
  readonly fulfills_target_ids?: readonly EntityId[];
  readonly fulfills_temp_keys?: readonly string[];
  readonly depends_on_temp_keys?: readonly string[];
  readonly depends_on_target_ids?: readonly EntityId[];
}

export interface DiscoverySpawnDeliverableDraft {
  readonly kind: "deliverable";
  readonly temp_key: string;
  readonly id?: EntityId;
  readonly title: string;
  readonly description?: string;
  readonly priority?: Priority;
  readonly space_ids?: readonly EntityId[];
  readonly bundle_ids?: readonly EntityId[];
  readonly depends_on_temp_keys?: readonly string[];
  readonly depends_on_target_ids?: readonly EntityId[];
  readonly wire_existing_dependent_deliverable_ids?: readonly EntityId[];
}

export type DiscoverySpawnDraft = DiscoverySpawnTaskDraft | DiscoverySpawnDeliverableDraft;

export interface ExpandDiscoveryInput {
  readonly discovery_task_id: EntityId;
  readonly items: readonly DiscoverySpawnDraft[];
  readonly mark_discovery_done?: boolean;
}

export interface ExpandDiscoveryOutput {
  readonly graph: CasaOpsGraph;
  readonly spawned_ids_by_temp_key: Readonly<Record<string, EntityId>>;
  readonly spawned_ids: readonly EntityId[];
  readonly discovery_marked_done: boolean;
  readonly transition_signals: Omit<TransitionStatusOutput, "graph"> | null;
}

export type DiscoveryExpansionReason =
  | "not_discovery_task"
  | "discovery_task_canceled"
  | "empty_items"
  | "invalid_temp_key"
  | "duplicate_temp_key"
  | "unknown_temp_key"
  | "invalid_fulfills_temp_key_target"
  | "discovery_fulfills_deliverable"
  | "deliverable_not_dependent_on_discovery";

export interface BulkWireGateToBundleOutput {
  readonly graph: CasaOpsGraph;
  readonly wired_ids: readonly EntityId[];
  readonly already_linked_ids: readonly EntityId[];
}

// ============================================================================
// 8. Structured Error Model (DomainError)
// ============================================================================

export type DomainErrorCode =
  | "ENTITY_NOT_FOUND"
  | "DUPLICATE_ENTITY_ID"
  | "INVALID_ENTITY_ID"
  | "INVALID_FIELD"
  | "INVALID_DATE"
  | "INVALID_TIMESTAMP"
  | "INVALID_URL"
  | "INVALID_EDGE_ENDPOINT"
  | "DUPLICATE_EDGE"
  | "SELF_REFERENCE"
  | "FOREST_CYCLE"
  | "G_PREC_CYCLE"
  | "BLOCKED_BY_DEPENDENCY"
  | "UNRESOLVED_CHILDREN"
  | "UNRESOLVED_FULFILLS_TASKS"
  | "LOCKED_SUB_GATES"
  | "CONTAINMENT_INCONSISTENCY"
  | "INVALID_STATUS_TRANSITION"
  | "HAS_CHILDREN_DELETE_REJECTED"
  | "SPACE_HAS_FIXTURES"
  | "FIXTURE_ROOM_MISMATCH"
  | "INVALID_POLYGON"
  | "REGION_NOT_FOUND"
  | "FLOOR_PLAN_NOT_FOUND"
  | "DUPLICATE_SPACE_REGION_BINDING"
  | "DUPLICATE_FIXTURE_REGION_BINDING"
  | "INVALID_DISCOVERY_EXPANSION"
  | "RECURRING_TASK_GRAPH_CONFLICT"
  | "MISSING_ID_GENERATOR";

export interface DomainError {
  readonly code: DomainErrorCode;
  readonly message: string;
  readonly entity_id?: EntityId;
  readonly blocking_ids?: readonly EntityId[];
  readonly child_ids?: readonly EntityId[];
  readonly fixture_ids?: readonly EntityId[];
  readonly cycle?: CycleDiagnostic;
  readonly cycle_node_ids?: readonly EntityId[];
  readonly expansion_reason?: DiscoveryExpansionReason;
}

// ============================================================================
// 9. Calendar & Reminders Shared Contracts (re-exported from ./reminders)
// ============================================================================

export type {
  BrowserNotificationBatch,
  CalendarEntryKind,
  CalendarToggleBadge,
  ReminderEvaluation,
  ReminderItem,
  ReminderPreferences,
  ReminderUrgency,
} from "./reminders";

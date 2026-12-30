# CasaOps — Domain Engine Specification (`src/domain/`)

- **Originating Issue:** `#8` (`feat(domain): implement typed graph engine, G_prec DAG invariants, and computed states`)
- **Foundational Specs:** [`docs/domain-model.md`](../domain-model.md), [`docs/ux-views.md`](../ux-views.md) (§4, §5, §6, §10.1)
- **Target Module Boundary:** `src/domain/` (compiled under `tsconfig.domain.json`)

> **Privacy note:** All examples, identifiers, and fixtures in this specification are strictly synthetic and anonymized.

---

## 1. Purpose, Scope & Architectural Boundaries

This specification defines the complete, implementation-ready contract for the **CasaOps Domain Engine** in `src/domain/`. It translates [`docs/domain-model.md`](../domain-model.md) and the pure-domain obligations mapped to Issue `#8` in [`docs/ux-views.md`](../ux-views.md) §10.1 into exact TypeScript data structures, invariants, derivation algorithms, simulators, and atomic mutations.

### Non-Negotiable Architecture Rules
1. **100% Pure Domain:** Zero imports from React, DOM, `window`, IndexedDB, Node built-ins, or network APIs. Enforced by `tsc --noEmit -p tsconfig.domain.json` (`target: ES2023`, `types: []`, `strict: true`, `noUncheckedIndexedAccess: true`).
2. **Zero Implicit Clock or Randomness:** No function in `src/domain/` may call `Date.now()`, `new Date()` (without arguments), `Math.random()`, or `crypto.randomUUID()`. Calendar evaluation takes an explicit `today: IsoDate`, and mutations take an explicit `MutationContext` (`{ now, nextId }`).
3. **Immutable State & Non-Throwing `Result<T, E>`:** Every mutation takes an immutable `CasaOpsGraph` and returns a [`Result<T, E>`](../../src/domain/result.ts) without mutating inputs. Failed operations leave the input graph untouched.
4. **Persisted Schema (v4, migrated from v1 → v2 → v3 → v4):** `CasaOpsGraph` includes all 7 entities (`Space`, `Gate`, `Deliverable`, `Task` with `scheduled_date` and `recurrence`, `Bundle`, `Contact`, `Fixture`), all 7 N:N typed relationships (including `TARGETS` with `{ entity_id, fixture_id }` supporting both `Deliverable → Fixture` and standalone `Task → Fixture`), Activity Timeline entries (including `occurrence_completed` / `occurrence_skipped`), Pinned Reference Specs & Links, Cancellation Review records, `floor_plans`, and `regions`—stored directly as the `payload` of `SnapshotEnvelope<CasaOpsGraph>` (`SCHEMA_VERSION = 4` in [`src/domain/snapshot.ts`](../../src/domain/snapshot.ts), with pure sequential migrations in [`src/domain/snapshotMigration.ts`](../../src/domain/snapshotMigration.ts) and optional v2+ `media` envelope map). See [`docs/specs/house-blueprint-map.md`](./house-blueprint-map.md), [`docs/specs/reminders-and-calendar.md`](./reminders-and-calendar.md), and [`docs/specs/recurring-maintenance.md`](./recurring-maintenance.md).
5. **Single-Pass Central Derivation:** `deriveGraphState(graph, today)` computes all derived node states (including `is_recurring`, `is_within_recurring_lead_window`, `recurring_urgency`, and occurrence stats), blocking explanations, priorities (isolating recurring tasks as sinks), blast radius breakdowns, operational queues (including `OperationalQueues.upcoming_routines` for far-future `> today + 7d` `todo` routines), and explorer rollups (`SpaceRollup` / `BundleRollup` excluding recurring tasks from renovation counts while reporting `recurring_total`, `recurring_due_count`, and `recurring_overdue_count`) in one deterministic pass.
6. **Pure Recurrence Math, Cycle Mutations & Fixture Deletion Safety (`#19`):** `src/domain/recurrence.ts` provides O(1) pure date calculations (`validateRecurrenceRule`, `computeInitialRecurrenceDate`, `computeNextRecurrenceDate`, `computeResumeRecurrenceDate`, `formatRecurrenceSummary`). Cycle and recovery mutations (`completeRecurringOccurrence`, `skipRecurringOccurrence`, `createRecurringTaskWithInitialCompletion`, `updateRecurringOccurrenceNote`, `revertLatestRecurringOccurrence`) advance `scheduled_date` in place while atomically resetting `status → "todo"`, `ball_in_court → "me"`, and `follow_up_date → null`. Deleting a `Fixture` via `deleteEntity` automatically materializes `IN_SPACE(taskId, fixture.space_id)` for targeting tasks lacking another link in that space so maintenance routines never lose room context.

---

## 2. Primitive, Temporal & Context Types

### 2.1 Identifiers & Enums
- `EntityId`: Non-empty trimmed string without ASCII control characters (validated via existing `validateEntityId` in `src/domain/snapshot.ts`).
- `EntityType`: `"space" | "gate" | "deliverable" | "task" | "bundle" | "contact" | "fixture"`
- `FixtureKind`: `"appliance" | "cabinetry" | "furniture" | "plumbing_fixture" | "lighting" | "electrical" | "opening" | "other"`
- `BlockableEntityType`: `"gate" | "deliverable" | "task"`
- `Priority`: `"P0" | "P1" | "P2" | "P3"` with strict numeric ranking `P0 (0) < P1 (1) < P2 (2) < P3 (3)`.
- `ExecutionType`: `"diy" | "outreach" | "purchase" | "vendor" | "coordination" | "discovery"` (`null` represents `TBD`).
- `DeliveryExecutionType`: `"diy" | "purchase" | "vendor"` (the subset of execution types that qualify a `Deliverable` for automatic *Ready to Complete* surfacing).
- `GateStatus`: `"locked" | "unlocked"`
- `DeliverableStatus`: `"planned" | "in_progress" | "deferred" | "done" | "canceled"`
- `TaskStatus`: `"todo" | "in_progress" | "deferred" | "done" | "canceled"`
- `GateBallInCourt`: `"me" | "external" | "none"`
- `TaskBallInCourt`: `"me" | "external"`
- `BundleKind`: `"vendor_quote" | "work_window" | "purchase_batch"`
- `BundleContactRole`: `"candidate" | "selected" | "rejected"`
- `RecurrenceRule`: discriminated union of `after_completion` (`day | week | month | year`) and `fixed_calendar` (`day`, multi-weekday `week`, `month` `1–31`, `year` month+day, all with required `anchor_date: IsoDate`); see [`docs/specs/recurring-maintenance.md`](./recurring-maintenance.md) §2.1.

### 2.2 Calendar Dates & Timestamps
- **`IsoDate` (`YYYY-MM-DD`):** Used for `unlock_date`, `follow_up_date`, and the `today` evaluation parameter.
  - Validation (`validateIsoDate(raw: string): Result<IsoDate, DomainError>`): Must match `/^\d{4}-\d{2}-\d{2}$/` AND represent a real Gregorian calendar date (month `01–12`, valid day for that month including leap-year rules—e.g., `2026-02-29` and `2026-04-31` are rejected; `2028-02-29` is valid).
  - Lexicographical string comparison (`a < b`, `a <= b`, `a > b`) is exact and timezone-independent.
- **`IsoTimestamp`:** Used for `created_at`, `updated_at`, `canceled_at`, `dismissed_at`.
  - Validation (`validateIsoTimestamp(raw: string): Result<IsoTimestamp, DomainError>`): Must match `/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/`, pass `validateIsoDate` on its leading `YYYY-MM-DD` calendar date (preventing JS `Date.parse("2026-02-29T12:00:00Z")` silent rollover to March 1), enforce real clock bounds (`HH ∈ [00..23]`, `MM ∈ [00..59]`, `SS ∈ [00..59]`), enforce timezone offset bounds (`±HH:MM` with `HH ∈ [00..23]`, `MM ∈ [00..59]`), and produce a non-`NaN` `Date.parse` value.

### 2.3 Mutation Context
```ts
export interface MutationContext {
  readonly now: IsoTimestamp;
  readonly nextId?: () => EntityId;
}
```
- Every mutation validates `ctx.now` via `validateIsoTimestamp`.
- Any mutation that creates automatic system `TimelineEntry` records, `CancellationReview` records, or newly spawned entities without explicit caller-supplied IDs invokes `ctx.nextId()`. If `ctx.nextId` is omitted when a new ID is required, the mutation returns `err({ code: "MISSING_ID_GENERATOR", ... })`. Every generated ID is validated via `validateEntityId` and checked for uniqueness.

---

## 3. Persisted Graph Schema (`CasaOpsGraph`)

All persisted fields use `snake_case` matching `docs/domain-model.md` and `src/domain/snapshot.ts`.

### 3.1 Core Entities
```ts
export interface Space {
  readonly id: EntityId;
  readonly title: string;           // non-empty after trim
  readonly description: string;     // defaults to ""
  readonly parent_id: EntityId | null;
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}

export interface Gate {
  readonly id: EntityId;
  readonly title: string;           // non-empty after trim
  readonly description: string;     // defaults to ""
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
  readonly title: string;           // non-empty after trim
  readonly description: string;     // defaults to ""
  readonly status: DeliverableStatus;
  readonly priority: Priority;
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}

export interface Task {
  readonly id: EntityId;
  readonly title: string;           // non-empty after trim
  readonly description: string;     // defaults to ""
  readonly parent_id: EntityId | null;
  readonly execution_type: ExecutionType | null;
  readonly status: TaskStatus;
  readonly priority: Priority;
  readonly ball_in_court: TaskBallInCourt;
  readonly follow_up_date: IsoDate | null;
  readonly scheduled_date: IsoDate | null; // optional non-blocking planned date (#18)
  readonly recurrence: RecurrenceRule | null; // optional repeating maintenance schedule (#19)
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}

export interface Bundle {
  readonly id: EntityId;
  readonly title: string;           // non-empty after trim
  readonly description: string;     // defaults to ""
  readonly kind: BundleKind;
  readonly notes: string;           // defaults to ""
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}

export interface Contact {
  readonly id: EntityId;
  readonly name: string;            // non-empty after trim
  readonly role_or_trade: string;   // defaults to ""
  readonly phone: string;           // defaults to ""
  readonly email: string;           // defaults to ""
  readonly notes: string;           // defaults to ""
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}
```

### 3.2 Typed Edges (`GraphEdges`)
`PARENT_OF` is structurally encoded via `parent_id` on `Space`, `Task`, and `Gate`, enforcing the `1:N` forest cardinality by type. The 6 `N:N` relationships are stored in typed, duplicate-free arrays:

```ts
export interface DependsOnEdge {
  readonly from_id: EntityId;       // Gate | Deliverable | Task (dependent)
  readonly to_id: EntityId;         // Gate | Deliverable | Task (prerequisite)
}

export interface FulfillsEdge {
  readonly task_id: EntityId;       // Task
  readonly deliverable_id: EntityId;// Deliverable
}

export interface AdvancesEdge {
  readonly task_id: EntityId;       // Task
  readonly gate_id: EntityId;       // Gate
}

export interface InSpaceEdge {
  readonly entity_id: EntityId;     // Deliverable | Task
  readonly space_id: EntityId;      // Space
}

export interface InBundleEdge {
  readonly entity_id: EntityId;     // Deliverable | Task (strictly excludes Gate)
  readonly bundle_id: EntityId;     // Bundle
}

export interface HasContactEdge {
  readonly entity_id: EntityId;     // Gate | Task | Bundle
  readonly contact_id: EntityId;    // Contact
  readonly role: BundleContactRole | null; // non-null allowed ONLY when entity_id is a Bundle
}

export interface GraphEdges {
  readonly depends_on: readonly DependsOnEdge[];
  readonly fulfills: readonly FulfillsEdge[];
  readonly advances: readonly AdvancesEdge[];
  readonly in_space: readonly InSpaceEdge[];
  readonly in_bundle: readonly InBundleEdge[];
  readonly has_contact: readonly HasContactEdge[];
}
```

### 3.3 Activity Timeline, Pinned Reference Specs & Cancellation Reviews
```ts
export type SystemTimelineEvent =
  | {
      readonly type: "status_changed";
      readonly from_status: GateStatus | DeliverableStatus | TaskStatus;
      readonly to_status: GateStatus | DeliverableStatus | TaskStatus;
    }
  | {
      readonly type: "ball_in_court_flipped";
      readonly from_owner: GateBallInCourt;
      readonly to_owner: GateBallInCourt;
    }
  | {
      readonly type: "gate_unlocked";
      readonly early_unlock: boolean; // true if unlocked while unlock_date > today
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
      readonly from_status: GateStatus | DeliverableStatus | TaskStatus;
      readonly to_status: GateStatus | DeliverableStatus | TaskStatus;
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
    };

export type TimelineEntry =
  | {
      readonly id: EntityId;
      readonly entity_id: EntityId; // live FK: any of the 6 core entities
      readonly created_at: IsoTimestamp;
      readonly kind: "note";
      readonly text: string;        // non-empty after trim
    }
  | {
      readonly id: EntityId;
      readonly entity_id: EntityId; // live FK: any of the 6 core entities
      readonly created_at: IsoTimestamp;
      readonly kind: "system";
      readonly event: SystemTimelineEvent;
    };

export interface ReferenceSpec {
  readonly id: EntityId;
  readonly entity_id: EntityId;     // live FK: any of the 6 core entities (prominent on Space)
  readonly kind: "note" | "link";
  readonly label: string;           // non-empty after trim
  readonly value: string;           // non-empty; http:// or https:// validated when kind === "link"
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}

export interface CancellationReview {
  readonly id: EntityId;
  readonly dependent_id: EntityId;             // live FK: direct DEPENDS_ON dependent (Gate | Deliverable | Task)
  readonly canceled_prerequisite_id: EntityId; // live FK: canceled Deliverable | Task
  readonly canceled_at: IsoTimestamp;
  readonly dismissed_at: IsoTimestamp | null;
}
```
- **Deterministic Timeline Ordering Rule:** Across all timeline queries, entries sort descending by UTC epoch (`Date.parse(created_at)`), tie-breaking by **reverse insertion order** (higher array index in `graph.timeline` appears first). Whenever a single mutation appends both a system event and a companion user note at the same `ctx.now`, the system event is appended first and the note immediately after so the user note consistently appears on top.

### 3.4 Root Graph Aggregate
```ts
export interface CasaOpsGraph {
  readonly spaces: Readonly<Record<EntityId, Space>>;
  readonly gates: Readonly<Record<EntityId, Gate>>;
  readonly deliverables: Readonly<Record<EntityId, Deliverable>>;
  readonly tasks: Readonly<Record<EntityId, Task>>;
  readonly bundles: Readonly<Record<EntityId, Bundle>>;
  readonly contacts: Readonly<Record<EntityId, Contact>>;
  readonly edges: GraphEdges;
  readonly timeline: readonly TimelineEntry[];
  readonly reference_specs: readonly ReferenceSpec[];
  readonly cancellation_reviews: readonly CancellationReview[];
}
```
- `createEmptyGraph(): CasaOpsGraph` returns an empty graph with empty maps and empty arrays.

---

## 4. Structural Invariants, $G_{\text{prec}}$ DAG & Full Validation

### 4.1 Global ID & Referential Invariants
1. **Cross-Entity ID Uniqueness:** Every key across `spaces`, `gates`, `deliverables`, `tasks`, `bundles`, and `contacts` must be globally unique (no ID may exist in two entity maps), and each map entry's `entity.id` must equal its map key.
2. **Auxiliary ID Uniqueness:** `timeline[].id`, `reference_specs[].id`, and `cancellation_reviews[].id` must each be unique within their collection.
3. **Referential Integrity & Endpoint Type Safety:**
   - Every edge endpoint, `parent_id`, top-level `timeline[].entity_id`, `reference_specs[].entity_id`, and `cancellation_reviews[]` (`dependent_id`, `canceled_prerequisite_id`) must reference an existing entity of an allowed type (Section 3.2).
   - **Historical Audit Snapshot Rule (Timeline Payloads):** Nested IDs inside `SystemTimelineEvent` payloads (`prerequisite_id`, `triggered_by_id`, `spawned_ids[]`, `gate_id`, `bundle_id`) are **non-referential historical audit snapshots**. They are validated for `EntityId` syntax only—never live entity existence—so deleting an entity never corrupts surviving entities' Activity Timelines or future JSON backup imports. Title snapshots (`prerequisite_title`, `triggered_by_title`, `gate_title`, `bundle_title`) ensure historical entries remain human-readable after deletion.
   - `has_contact[].role` must be `null` unless `entity_id` is a `Bundle`.
   - No duplicate edges (same canonical pair) in any of the 6 edge arrays.
   - No self-edges in `depends_on` (`from_id !== to_id`) and no self-parenting (`parent_id !== id`); both report `SELF_REFERENCE`.
   - `reference_specs[]` with `kind === "link"` must start with `http://` or `https://` (case-insensitive scheme check, non-empty host, rejecting `javascript:`, `data:`, `file:`, etc.).

### 4.2 Forest Invariants (`PARENT_OF`)
- `Space` `parent_id` links form a forest over `spaces`.
- `Task` `parent_id` links form a forest over `tasks`.
- `Gate` `parent_id` links form a forest over `gates`.
- Self-parenting (`parent_id === id`) is rejected with `SELF_REFERENCE`. Any multi-node cycle in a forest is rejected with `FOREST_CYCLE` carrying `cycle_node_ids: readonly EntityId[]` (the closed ordered loop starting at its lexicographically smallest ID, ending with that same ID).

### 4.3 Unified Execution Precedence DAG ($G_{\text{prec}}$)
Construct directed graph $G_{\text{prec}} = (V, E_{\text{prec}})$ where $V$ is the set of all blockable nodes (`gates ∪ deliverables ∪ tasks`) and every directed edge $u \to v \in E_{\text{prec}}$ means *"$u$ must resolve before $v$"*:

1. **Direct blocking (`depends_on`):** For every `X --DEPENDS_ON--> Y`, add $Y \to X$.
2. **Inherited blocking (`inherited_blocking`):** Define the blocking-inheritance descendants $\text{Inherit}(X)$ via visited-guarded BFS as the smallest set of `Task`s containing:
   - Every `Task` $T$ with $T \text{--FULFILLS-->} X$ (when $X$ is a `Deliverable`),
   - Every `Task` $C$ whose `parent_id` is $X$ (when $X$ is a `Task`),
   - Every `Task` $C$ whose `parent_id` is in $\text{Inherit}(X)$ (transitively down the `Task` forest).
   *(Neither `Gate` `PARENT_OF` nor `ADVANCES` propagates blocking.)*
   For every `X --DEPENDS_ON--> Y` and every $Z \in \text{Inherit}(X)$, add $Y \to Z$ annotated with its ordered inheritance bridge `via_path` (e.g., `[D_SHOWER]` or `[D_SHOWER, T_PARENT]`).
3. **Completion rollups:**
   - For every `Task` $C$ with `parent_id = P`: add $C \to P$ (`task_parent_of`).
   - For every `Task` $T$ with `T --FULFILLS--> D`: add $T \to D$ (`fulfills`).
   - For every `Gate` $C$ with `parent_id = P`: add $C \to P$ (`gate_parent_of`).
4. **Gate advancement (`advances`):** For every `Task` $T$ with `T --ADVANCES--> G`: add $T \to G$ (`advances`).

**Invariant:** $G_{\text{prec}}$ must contain **zero cycles** and **zero self-loops**.

#### Cycle Diagnostics (`CycleDiagnostic`)
Whenever a mutation or import introduces a cycle (including a 1-step self-loop such as `T → T` via `via_path: [D]` when `D --DEPENDS_ON--> T` and `T --FULFILLS--> D`), the engine runs deterministic 3-color DFS in canonical node-ID order (immediately detecting `v === u` as a 1-step closed cycle) and returns:
```ts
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
  readonly via_path: readonly EntityId[]; // [] for direct edges; ordered bridge chain for inherited_blocking
}

export type CycleHintCode =
  | "use_depends_on_instead_of_fulfills"
  | "use_depends_on_instead_of_parent_of"
  | "existing_precedence_conflict";

export interface CycleDiagnostic {
  readonly steps: readonly CycleStep[]; // closed path where steps[last].to_id === steps[0].from_id
  readonly hint_code: CycleHintCode;
  readonly message: string;             // English plain-language summary referencing node titles
}
```
- `hint_code` selection:
  1. `"use_depends_on_instead_of_fulfills"` if any step has `relation === "fulfills"` OR (`relation === "inherited_blocking"` and `via_path[0]` is a `Deliverable`);
  2. Else `"use_depends_on_instead_of_parent_of"` if any step has `relation === "task_parent_of"` OR (`relation === "inherited_blocking"` and `via_path[0]` is a `Task`);
  3. Else `"existing_precedence_conflict"`.

### 4.4 Containment Completion Consistency Invariant
At rest (and validated on full-graph import):
- A `Task` with `status === "done"` must have **0** unresolved child `Task`s (`todo | in_progress | deferred`).
- A `Deliverable` with `status === "done"` must have **0** unresolved `FULFILLS` `Task`s.
- A `Gate` with `status === "unlocked"` must have **0** `locked` child `Gate`s.
- *(Note: An already-`done` node whose `DEPENDS_ON` prerequisite was later reopened remains valid; the `DEPENDS_ON` blocker guard is enforced strictly at status-transition time into `done`/`unlocked`, never forcing retroactive un-completion across `DEPENDS_ON`.)*

### 4.5 Fault-Tolerant Full-Graph Import Validator (`validateGraph` & Snapshot Bridge)
```ts
export interface GraphValidationIssue {
  readonly code: DomainErrorCode;
  readonly path: string; // e.g., "edges.in_bundle[2]", "gates.G1.unlock_date", "spaces.S1.parent_id", "g_prec"
  readonly message: string;
  readonly cycle?: CycleDiagnostic;
  readonly cycle_node_ids?: readonly EntityId[];
}

export interface GraphSnapshotValidationError {
  readonly code: SnapshotValidationError["code"];
  readonly message: string;
  readonly issues?: readonly GraphValidationIssue[]; // populated when code === "INVALID_PAYLOAD"
}

export function validateGraph(
  input: unknown,
): Result<CasaOpsGraph, readonly GraphValidationIssue[]>;

export function validateGraphSnapshotEnvelope(
  input: unknown,
): Result<SnapshotEnvelope<CasaOpsGraph>, GraphSnapshotValidationError>;

export function createGraphPayloadValidator(): PayloadValidator<CasaOpsGraph>;
```
- **Fault-Tolerant 4-Phase Multi-Error Collection (`validateGraph`):** Never aborts on the first error and guarantees $O(V + E)$ termination even on severely corrupted JSON:
  1. **Phase 1 — Root & Entity Validation:** Validate top-level shape and every entity across the 6 maps (IDs, cross-map uniqueness, required strings, enums, `validateIsoDate`, `validateIsoTimestamp`). Collect valid entities into a partial entity registry; record issues for malformed fields/entries without halting.
  2. **Phase 2 — Edges, Timeline, Reference Specs & Reviews:** Validate all 6 edge lists (endpoint existence & types against the valid entity registry, `SELF_REFERENCE`, `DUPLICATE_EDGE`, `Bundle`-only `role`), `timeline` (live `entity_id` FK, `validateIsoTimestamp`, syntax-only check on nested audit-snapshot IDs), `reference_specs` (live `entity_id`, `http(s)` URL check), and `cancellation_reviews` (live FKs, timestamps). Retain valid edges/parent links for Phases 3–4.
  3. **Phase 3 — Forest & $G_{\text{prec}}$ Acyclicity:** Run visited-guarded DFS over valid `parent_id` links for `Space`, `Task`, and `Gate` independently (reporting `SELF_REFERENCE` or `FOREST_CYCLE` with `cycle_node_ids`). Build $G_{\text{prec}}$ over valid blockable nodes and valid edges using visited-guarded BFS for $\text{Inherit}(X)$ (so a `Task` forest cycle can never cause infinite recursion) and report `G_PREC_CYCLE` with `CycleDiagnostic`.
  4. **Phase 4 — Containment Consistency:** Validate Section 4.4 over valid entities and valid parent/`FULFILLS` edges, reporting `CONTAINMENT_INCONSISTENCY` for every violating parent/deliverable/gate.
- **`validateGraphSnapshotEnvelope`** validates the `SnapshotEnvelope` (`schema_version`, strict Gregorian `exported_at` via `validateIsoTimestamp`, and `payload`) and preserves the full `readonly GraphValidationIssue[]` list for Issue `#9`'s import diagnostic UI. `createGraphPayloadValidator()` adapts `validateGraph` to `validateTypedSnapshotEnvelope` (formatting all collected issues into a readable summary string).

---

## 5. Single-Pass Derived State Engine (`deriveGraphState`)

```ts
export function deriveGraphState(
  graph: CasaOpsGraph,
  today: IsoDate,
): Result<DerivedGraphState, DomainError>;
```
Validates `today` with `validateIsoDate` (returning `INVALID_DATE` if malformed), then computes every derived value in deterministic passes over the valid graph.

### 5.1 Resolution & Top-Down Effective Deferral (`is_resolved`, `is_effectively_deferred`)
- **`is_resolved(node)`:**
  - `Gate`: `status === "unlocked"`
  - `Deliverable`: `status === "done" || status === "canceled"`
  - `Task`: `status === "done" || status === "canceled"`
- **`is_effectively_deferred(node)` & `deferred_via_ids`:**
  - `Gate`: always `false` (`deferred_via_ids = []`).
  - `Deliverable`: `status === "deferred"` (`deferred_via_ids = []`).
  - `Task` (resolved): always `false` (`deferred_via_ids = []`).
  - `Task` (unresolved) — computed **top-down in `Task` forest order** (roots → children):
    - `ancestor_causes`: if `parent` exists, is unresolved, and `is_effectively_deferred(parent) === true`, take `(parent.status === "deferred" ? [parent.id] : []) ∪ deferred_via_ids(parent)`; else `[]`.
    - `deliverable_causes`: if `task` has ≥ 1 `FULFILLS` edge to a `deferred` `Deliverable` AND **0** `FULFILLS` edges to an active (`planned | in_progress`) `Deliverable`, take those `deferred` `Deliverable` IDs; else `[]`.
    - `deferred_via_ids(task)`: sorted deduplicated union of `ancestor_causes ∪ deliverable_causes`.
    - `is_effectively_deferred(task)`: `task.status === "deferred" || deferred_via_ids(task).length > 0`.
  - *Guarantee:* Subtasks of an effectively-deferred `FULFILLS` task cleanly inherit deferral, and every ID in `deferred_via_ids` is guaranteed to be a directly deferred (`status === "deferred"`) `Task` or `Deliverable` that the user can resume in 1 tap.

### 5.2 Computed Blocking (`is_blocked`, `blocking_reasons`, Root Blockers)
Evaluated for every unresolved blockable node (resolved nodes always have `is_blocked = false`, `blocking_reasons = []`, `root_blockers = []`, `is_date_only_wait = false`):

1. **Direct blocking reasons:**
   - Every `DEPENDS_ON` edge `node → target` where `target` is unresolved → `{ kind: "depends_on", source_id: target }`.
   - (`Gate` only) `status === "locked"` and `unlock_date !== null && unlock_date > today` → `{ kind: "unlock_date", gate_id: node.id, unlock_date: node.unlock_date }`.
2. **Inherited blocking reasons:**
   - `Task`: inherits from any blocked `Task` ancestor (`parent_id` chain) → `{ kind: "inherited_from_parent_task", ancestor_id }`.
   - `Task`: inherits from any blocked `Deliverable` linked via `FULFILLS` → `{ kind: "inherited_from_deliverable", deliverable_id }`.
   - `Gate` never inherits blocking from its parent `Gate`; `ADVANCES` tasks never inherit blocking from a locked `Gate`.
   - *(Modeling note — parallel quoting/purchasing: Wiring `Deliverable --DEPENDS_ON--> QuoteTask` keeps quoting unblocked while surfacing both `actionable_task` and `unlock_date` on downstream items until quoting finishes; similarly, wiring a prerequisite to the specific installation `Task` instead of its `Deliverable` lets parallel purchase `FULFILLS` tasks remain unblocked.)*
3. **`is_blocked`:** `blocking_reasons.length > 0`.
4. **Root-Blocker Classification (`root_blockers: readonly RootBlocker[]`):**
   ```ts
   export type RootBlockerKind =
     | "unlock_date"
     | "gate"
     | "external_task"
     | "actionable_task"
     | "deferred_dependency";

   export interface RootBlocker {
     readonly node_id: EntityId;
     readonly entity_type: BlockableEntityType;
     readonly kind: RootBlockerKind;
     readonly unlock_date: IsoDate | null; // populated when kind === "unlock_date"
   }
   ```
   To compute `root_blockers` for a blocked node `N`, define `effectiveUnresolvedDependencySources(node)` as all unresolved `Y` with an incoming `depends_on` or `inherited_blocking` edge `Y → node` in $G_{\text{prec}}$ (equivalently: all unresolved `DEPENDS_ON` targets of `node`, any `Task` ancestor of `node`, and any `Deliverable` fulfilled by `node` or any `Task` ancestor of `node`). Start from `effectiveUnresolvedDependencySources(N)` plus `N`'s own future `unlock_date` if `N` is a `Gate`:
   - When visiting an unresolved node `U`:
     1. If `is_effectively_deferred(U)` → emit `{ node_id: U, kind: "deferred_dependency" }` and stop on this branch.
     2. If `U` is a `Gate` with `unlock_date !== null && unlock_date > today` → emit `{ node_id: U, kind: "unlock_date", unlock_date: U.unlock_date }` (and if `U` *also* has non-empty `effectiveUnresolvedDependencySources(U)`, continue traversing those targets so dual-blocked gates expose both causes).
     3. If `effectiveUnresolvedDependencySources(U)` is non-empty → recurse into those blocking sources.
     4. Otherwise `U` is unblocked (`is_blocked === false`):
        - If `U` is a parent `Task` with ≥ 1 unresolved child `Task` → recurse into those unresolved child `Task`s.
        - Else if `U` is a `Deliverable` with ≥ 1 unresolved `FULFILLS` `Task` → recurse into those unresolved `FULFILLS` `Task`s.
        - Else if `U` is an umbrella `Gate` with ≥ 1 `locked` child `Gate` → recurse into those `locked` child `Gate`s.
        - Else `U` is a terminal leaf root blocker:
          - `Gate`: emit `{ node_id: U, kind: "gate" }`.
          - `Task` with `ball_in_court === "external"`: emit `{ node_id: U, kind: "external_task" }`.
          - `Task` with `ball_in_court === "me"`: emit `{ node_id: U, kind: "actionable_task" }`.
          - `Deliverable` (0 unresolved `FULFILLS` tasks — *Needs Next Action* or *Ready to Complete*): emit `{ node_id: U, kind: "actionable_task" }` (internal prerequisite in the user's court; `entity_type: "deliverable"` distinguishes it for copy/icons).
   - Deduplicate `root_blockers` by `(node_id, kind)` and sort deterministically (non-date kinds before `unlock_date`, then `effective_priority`, then `node_id`).
   - **`is_date_only_wait`:** `true` iff `is_blocked === true && root_blockers.length > 0 && root_blockers.every(rb => rb.kind === "unlock_date")`.

### 5.3 Two-Pass Acyclic `effective_priority` Propagation
Implements `docs/domain-model.md` §5.5 deterministically across all unresolved blockable nodes (resolved nodes retain their own priority with `is_priority_inherited = false`, `priority_source_id = null`):

Helper `ownContribution(N)`:
- `null` if `is_effectively_deferred(N) === true`.
- `null` if `N` is a `Gate` and `N.priority === null`.
- Otherwise `{ priority: N.priority, source_id: N.id }`.

1. **Pass 1 (Reverse $G_{\text{prec}}$ topological order):**
   - For each unresolved node `N`, compute `pass1(N)` as the best (lowest numeric rank; tie-break: own contribution wins over inherited, then smallest `source_id`) among `ownContribution(N)` and `pass1(X)` from every unresolved `X` with:
     - `X --DEPENDS_ON--> N`
     - `N --FULFILLS--> X`
     - `X --PARENT_OF--> N` (`Task` or `Gate`)
     - `N --ADVANCES--> X` **only when `is_effectively_deferred(N) === false`** *(because `ADVANCES` never blocks a `Gate`, parking an `ADVANCES` task does not stall the `Gate` and therefore must not relay the `Gate`'s priority into the deferred task's own prerequisites; blocking/containment edges still relay active downstream urgency through deferred nodes).*
2. **Upward `Gate` Forest Rollup (post-order on `Gate` forest):**
   - For each `locked` `Gate` `G`, compute `rolledGate(G)` as the best among `pass1(G)` and `rolledGate(C)` across all `locked` child `Gate`s `C` of `G`.
3. **Pass 2 (Reverse $G_{\text{prec}}$ excluding `Gate` `PARENT_OF`):**
   - Initialize each `locked` `Gate` `G` with `rolledGate(G)` (if `G` is a parent `Gate`, it now carries its rolled-up sub-gate urgency) and each unresolved `Task`/`Deliverable` with `ownContribution(N)`.
   - Propagate in reverse topological order across `DEPENDS_ON`, `FULFILLS`, `Task` `PARENT_OF`, and `ADVANCES` (when `!is_effectively_deferred(N)`)—**strictly excluding `Gate` `PARENT_OF`** so urgency from one sub-gate flows into the parent `Gate`'s `ADVANCES` tasks and upstream prerequisites, **never** sideways into sibling sub-gates.
4. **Finalization:**
   - For each unresolved node `N`:
     - If Pass 2 yielded a priority `p` with `source_id`: `effective_priority = p`.
     - Else if `N` is a `Gate`: fallback `effective_priority = "P3"`, `priority_source_id = null`.
     - Else (an effectively deferred `Task`/`Deliverable` with no active downstream dependents): `effective_priority = N.priority`, `priority_source_id = null`.
   - `is_priority_inherited`: `true` iff `priority_source_id !== null && priority_source_id !== N.id` and (`N` is a `Gate` with `N.priority === null` OR `rank(effective_priority) < rank(N.priority)` OR `is_effectively_deferred(N)`).

### 5.4 Blast Radius (`blast_radius`)
Computed for every blockable node `X` (`Task`, `Deliverable`, `Gate`)—including active, blocked, and deferred nodes—and `total = 0` (`downstream_ids = []`) for already-resolved nodes:
- `downstream_ids`: start from `X` and traverse outgoing edges $u \to v$ in $G_{\text{prec}}$, skipping any edge where:
  1. `is_resolved(v) === true`, OR
  2. `relation === "advances"` AND `is_effectively_deferred(u) === true`.
  Collect all distinct visited $v \neq X$ where `!is_resolved(v) && !is_effectively_deferred(v)`.
- `total`: `downstream_ids.length`.
- `immediately_unblocks_ids`: subset of `downstream_ids` that are currently `is_blocked === true` AND become `is_blocked === false` when hypothetically marking **only `X`** resolved (while keeping all other nodes' statuses and `today` unchanged).
  - *Example:* If `G_PLAN` blocks `D_SHOWER` (`T_INSTALL --FULFILLS--> D_SHOWER`), resolving `G_PLAN` flips both `D_SHOWER` and `T_INSTALL` to `is_blocked === false` (`immediately_unblocks = 2`). Conversely, if `T_TICKET --ADVANCES--> G_FIBER` and `D_ROUTER --DEPENDS_ON--> G_FIBER`, resolving `T_TICKET` alone does **not** unlock `G_FIBER`, so `G_FIBER` and `D_ROUTER` count in `total = 2`, `immediately_unblocks = 0`, `partially_unblocks = 2`.
- `partially_unblocks_ids`: `downstream_ids` excluding `immediately_unblocks_ids`.

### 5.5 Operational Queue Partitioning & Deterministic Sorting (`derived.queues`)
Every unresolved blockable node is deterministically routed into the primary queues and strips below (`docs/domain-model.md` §5.6 and `docs/ux-views.md` §4). Note that **`prerequisite_canceled_review` is an overlapping review strip** (items in it remain in their primary queue such as `actionable_now` or `blocked`), whereas the remaining queues partition every non-rollup, non-delegated unresolved node cleanly with zero black holes:

| Queue / Strip Key | Exact Membership Predicate | Deterministic Sort Order |
| :--- | :--- | :--- |
| `ready_to_complete_or_unlock` | Unresolved, `is_effectively_deferred === false`, `is_blocked === false`, AND: (a) `Task` with 0 unresolved children & ≥ 1 `done` child; OR (b) `Deliverable` with 0 unresolved `FULFILLS` tasks & ≥ 1 `done` direct delivery `FULFILLS` task (`execution_type ∈ {"diy", "purchase", "vendor"}`; does not inspect grandchild subtask types); OR (c) umbrella `Gate` with ≥ 1 child `Gate` and all child `Gate`s `unlocked`; OR (d) leaf `Gate` with `ball_in_court === "none"` & `unlock_date !== null && unlock_date <= today`. *(Evaluated before `ADVANCES` delegation. An umbrella `Gate` with a future `unlock_date > today` whose sub-gates all unlock early remains in `upcoming_dates` per §5.2 while still permitting manual early unlock via `transitionStatus`.)* | `effective_priority` (`P0→P3`) → desc `blast_radius.total` → entity kind (`gate` < `deliverable` < `task`) → title → `id` |
| `needs_next_action` | Unblocked (`is_blocked === false`), non-effectively-deferred active `Deliverable` or parent `Task`: (a) **`stalled_on_deferred_work`** (`entity_type: "deliverable"`: ≥ 1 unresolved `FULFILLS` task and ALL unresolved `FULFILLS` tasks have `is_effectively_deferred === true`; OR `entity_type: "task"`: active `todo \| in_progress` parent `Task` with ≥ 1 unresolved child `Task` and ALL unresolved children have `is_effectively_deferred === true`—nested active ancestors do not double-surface because an active stalled parent is not itself effectively deferred); OR (b) **`no_delivery_step_yet`** (`entity_type: "deliverable"` only: 0 unresolved `FULFILLS` tasks and 0 `done` direct delivery `FULFILLS` tasks). | `effective_priority` → `stalled_on_deferred_work` before `no_delivery_step_yet` → desc `blast_radius.total` → `deliverable` before `task` → title → `id` |
| `prerequisite_canceled_review` *(Overlapping strip)* | Unresolved, `is_effectively_deferred === false` node that has ≥ 1 undismissed (`dismissed_at === null`) `CancellationReview` record (includes items still blocked by other open prerequisites; items stay in their primary queue as well). | `is_blocked === false` before `true` → `effective_priority` → desc `latest_canceled_at` → title → `id` |
| `actionable_now` | Unresolved, `is_effectively_deferred === false`, `is_blocked === false`, NOT in `ready_to_complete_or_unlock`: (a) leaf `Task` (0 unresolved children & 0 `done` children—includes all-children-canceled parents!) with `ball_in_court === "me"`; OR (b) locked leaf `Gate` (0 locked child `Gate`s, `is_delegated === false`) with `ball_in_court === "me"`. | **Default (`priority_first`):** `effective_priority` → desc `blast_radius.total` → `in_progress` before `todo`/gate → title → `id`. **Alt (`most_unlocks_first`):** desc `blast_radius.total` → `effective_priority` → `in_progress` before `todo`/gate → title → `id`. |
| `waiting_on_third_parties` | Same eligibility as `actionable_now`, except `ball_in_court === "external"`. | Overdue band first—items with `effective_overdue_date = min(own follow_up_date if <= today, min(g.follow_up_date for g in overdue_pushed_gate_ids))` ascending (oldest first) → upcoming `follow_up_date` (soonest first, `null` last) → `effective_priority` → desc `blast_radius.total` → title → `id` |
| `upcoming_dates` | Locked `Gate` with `unlock_date !== null && unlock_date > today` AND **0** unresolved `DEPENDS_ON` edges (date-only blocked). Flags `is_rollup_umbrella: boolean` and `locked_sub_gate_count: number`. | Soonest `unlock_date` first → `effective_priority` → desc `blast_radius.total` → title → `id` |
| `passive_watch` | Unblocked locked leaf `Gate` with `ball_in_court === "none"`, no future `unlock_date`, NOT in `ready_to_complete_or_unlock`, and `is_delegated === false`. | Overdue (`follow_up_date <= today`) first (oldest first) → upcoming `follow_up_date` (soonest first, `null` last) → `effective_priority` → desc `blast_radius.total` → title → `id` |
| `blocked` | Unresolved, `is_effectively_deferred === false`, `is_blocked === true`, excluding date-only blocked `Gate`s (which route to `upcoming_dates`). Explicitly includes dual-blocked `Gate`s, blocked umbrella `Gate`s, and downstream dependents of future-date `Gate`s. | `effective_priority` → `is_date_only_wait === false` before `true` → desc `blast_radius.total` → title → `id` |
| `deferred` | All unresolved nodes with `is_effectively_deferred === true`. Computes `active_blocked_dependent_ids` (unresolved non-deferred nodes whose `root_blockers` include this node as `deferred_dependency`). | `active_blocked_dependent_ids.length > 0` first (by relayed `effective_priority` → desc count) → own `priority` → title → `id` |

#### Delegation, Overdue Cues, Badges & Completion Metadata
- **`DerivedGateState` delegation:**
  - `delegated_to_task_ids: readonly EntityId[]`: sorted IDs of all active (`todo | in_progress`), non-effectively-deferred, unblocked `ADVANCES` tasks on this `Gate` or any `Gate` ancestor.
  - `is_delegated: boolean`: `gate.status === "locked" && !is_blocked && locked_sub_gate_count === 0 && !is_ready_to_unlock && delegated_to_task_ids.length > 0`.
- **`DerivedTaskState.overdue_pushed_gate_ids: readonly EntityId[]`:**
  - Non-empty **only** on active (`todo | in_progress`), non-effectively-deferred, unblocked `Task`s (`[]` on resolved, deferred, or blocked tasks).
  - Deduplicated sorted IDs of every `locked` `Gate` directly pushed by the task (`Task --ADVANCES--> G`) **and** every `locked` descendant sub-gate of `G` (via `Gate` `PARENT_OF`) with `follow_up_date !== null && follow_up_date <= today`.
- **`focus_badges` (exact formulas):**
  - `passive_watch_overdue_count`: count of items in `queues.passive_watch` with `follow_up_date !== null && follow_up_date <= today`.
  - `waiting_overdue_count`: count of items in `queues.waiting_on_third_parties` with (`follow_up_date !== null && follow_up_date <= today` OR `overdue_pushed_gate_ids.length > 0`) PLUS `passive_watch_overdue_count`. *(Guaranteed 1:1 with pinned overdue rows in the `Waiting` segment; an overdue pushed gate on a `ball_in_court === "me"` task surfaces on its `Pushes:` chip in `Do Now` without creating a phantom `Waiting` badge.)*
  - `deferred_conflict_count`: count of nodes in `queues.deferred` with `active_blocked_dependent_ids.length > 0`.
- **Per-node completion metadata:**
  - `Task`: `done_child_count`, `canceled_child_count`, `unresolved_child_count`, `deferred_child_ids` (sorted IDs of unresolved children with `is_effectively_deferred === true`).
  - `Deliverable`: `done_delivery_task_count` (`execution_type ∈ {"diy", "purchase", "vendor"}`), `done_prep_task_count` (`done` direct `FULFILLS` tasks with `execution_type ∉ {"diy", "purchase", "vendor"}`, explicitly including `null` / `TBD`), `canceled_fulfills_count`, `unresolved_fulfills_count`, `deferred_fulfills_ids`.
  - `Gate`: `unlocked_sub_gate_count`, `locked_sub_gate_count`.
- String tie-break sorting uses deterministic case-insensitive comparison (`a.toLowerCase().localeCompare(b.toLowerCase(), "en")`, then exact code-unit compare `a < b ? -1 : a > b ? 1 : 0`, then `id`).

### 5.6 Explorer Rollups, Contact Fallback & Helper Queries
1. **`space_rollups[spaceId]`** (`docs/ux-views.md` §5.1):
   - Collect the subtree `S` = `{ spaceId } ∪ descendant Spaces`.
   - Candidate items (deduplicated by ID):
     - All `Deliverable`s linked via `IN_SPACE` to any space in `S`.
     - All **top-level standalone `Task`s** linked via `IN_SPACE` to any space in `S` that have **0 `FULFILLS` edges** AND whose `parent_id` is either `null` or not itself linked to any space in `S`.
   - Counts: `done` (`status === "done"`), `canceled` (`status === "canceled"`, excluded from completion ratio), `deferred` (unresolved with `is_effectively_deferred === true`), `active` (unresolved with `is_effectively_deferred === false`). `has_active_or_done = active + done > 0`.
2. **`bundle_rollups[bundleId]`** (`docs/ux-views.md` §5.1):
   - Deduplicated member `Deliverable`s and `Task`s linked via `IN_BUNDLE`.
   - Counts (using the same `is_effectively_deferred` classification as `space_rollups` so effectively deferred `FULFILLS` tasks are counted in `deferred` rather than `active`): `done`, `active`, `deferred`, `canceled`, `has_active_or_done = active + done > 0`.
   - `effective_priority: Priority | null`: highest (lowest rank) `effective_priority` across unresolved, non-effectively-deferred members (or `null` if none).
3. **`task_contact_fallbacks[taskId]`** (`docs/ux-views.md` §4.2):
   - If the `Task` has ≥ 1 direct `HAS_CONTACT` edge → `{ kind: "direct", contact_ids }`.
   - Else inspect `Bundle`s via `Task → IN_BUNDLE`; if none yield non-rejected contacts, inspect `Bundle`s via `Task → FULFILLS → Deliverable → IN_BUNDLE`:
     - Collect distinct non-rejected contacts across the tier, separating `role === "selected"` vs. `role === "candidate" | null`.
     - If ≥ 1 distinct `selected` contact → `{ kind: "inherited_selected", contact_ids, bundle_ids }`.
     - Else if **exactly 1** distinct `candidate`/untagged contact → `{ kind: "inherited_single_candidate", contact_id, bundle_id }`.
     - Else if **≥ 2** distinct `candidate`/untagged contacts → `{ kind: "multiple_candidates", candidate_count, contact_ids, bundle_ids }`.
     - Else → `{ kind: "none" }`.
4. **Pure Helper Queries:**
   - `sortActionableNow(derived, mode: "priority_first" | "most_unlocks_first"): readonly EntityId[]`
   - **`getContactAggregatedTimeline(graph, contactId, mode: "all_linked" | "direct_only"): Result<readonly AggregatedTimelineItem[], DomainError>`:**
     ```ts
     export interface AggregatedTimelineItem {
       readonly entry: TimelineEntry;
       readonly source_entity_id: EntityId;
       readonly source_entity_type: "contact" | "task" | "gate" | "bundle";
       readonly source_entity_title: string;
       readonly is_direct: boolean; // true iff entry.entity_id === contactId
     }
     ```
     - `mode: "direct_only"`: returns **only** entries where `entry.entity_id === contactId` (`is_direct: true`).
     - `mode: "all_linked"`: returns direct `Contact` entries (`is_direct: true`) PLUS entries from directly `HAS_CONTACT`-linked `Task`s, `Gate`s, and `Bundle`s **where `edge.role !== "rejected"`** (`is_direct: false`), never pulling in read-only `Bundle`-inherited tasks.
     - Sorted descending by UTC epoch (`Date.parse(entry.created_at)`), tie-breaking by reverse `graph.timeline` insertion index.
   - **`getTaskInheritedSpaceSpecs(graph, taskId): Result<readonly InheritedSpaceSpec[], DomainError>`:**
     ```ts
     export type SpaceSpecSource =
       | "direct_space"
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
     ```
     - Resolves deduplicated `Space` IDs (never walking `Space.parent_id` upward) across priority tiers:
       1. `"direct_space"`: `Task --IN_SPACE--> Space`.
       2. `"parent_task"`: `Task` ancestor chain's `IN_SPACE`.
       3. `"fulfilled_deliverable"`: non-`canceled` `Deliverable`s linked via `Task --FULFILLS--> D`'s `IN_SPACE`.
       4. `"dependent_deliverable"`: direct non-`canceled` `Deliverable`s with `D --DEPENDS_ON--> Task`'s `IN_SPACE` (so room-agnostic quoting tasks like `Request Glazing Quotes` automatically preview `Bath 1` + `Garage` specs without duplicating `IN_SPACE` edges).
       5. `"bundle_deliverable"`: non-`canceled` co-member `Deliverable`s sharing a `Bundle` (`IN_BUNDLE`) with `Task`—**evaluated ONLY when tiers (1)–(3) yield 0 spaces** (preventing room-specific tasks inside multi-room bundles from pulling unrelated rooms' specs).
     - Deduplicates by `space_id` retaining the highest-priority `source`, sorted by source tier → `space_title` → `space_id` (preserving `graph.reference_specs` order within each space).
   - **`getNodeLineage(graph, derived, nodeId, options?: { include_resolved?: boolean }): Result<NodeLineage, DomainError>`:** returns upstream direct blockers, upstream root blockers, `FULFILLS` execution steps (for `Deliverable`), and downstream direct + transitive dependents for Issue `#12`.

---

## 6. Pure Query Simulators & Proactive Guards

### 6.1 `checkCandidateEdge` (Proactive Picker Dimming)
```ts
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
        | "CONTAINMENT_INCONSISTENCY";
      readonly direction_hint: CandidateEdgeDirectionHint;
      readonly message: string;
      readonly cycle?: CycleDiagnostic;
      readonly cycle_node_ids?: readonly EntityId[];
      readonly precedence_pair?: {
        readonly earlier_id: EntityId;
        readonly later_id: EntityId;
      };
    };

export function checkCandidateEdge(
  graph: CasaOpsGraph,
  candidateEdge: CandidateEdge,
): CandidateEdgeCheck;
```
- **Strict evaluation order** (matching exact post-mutation behavior of `addDependency`, `addFulfills`, `addAdvances`, and `setParent`—note `parent_of` simulates replacing `child.parent_id`):
  1. Existence (`ENTITY_NOT_FOUND`, `"invalid_endpoint"`) & endpoint type compatibility (`INVALID_EDGE_ENDPOINT`, `"invalid_endpoint"`).
  2. Self-reference (`SELF_REFERENCE`, `"self_reference"`).
  3. Duplicate edge / same existing parent (`DUPLICATE_EDGE`, `"duplicate"`).
  4. Forest acyclicity on `parent_of` (`FOREST_CYCLE`, `"already_ancestor"`, `cycle_node_ids`).
  5. $G_{\text{prec}}$ acyclicity (`G_PREC_CYCLE`, `cycle`, `direction_hint`, `precedence_pair`). Checked **before** containment so users are never prompted to reopen a completed parent only to hit an impossible cycle.
  6. Containment consistency on `fulfills` / `parent_of` attaching an unresolved child under a `done`/`unlocked` parent (`CONTAINMENT_INCONSISTENCY`, `"target_already_resolved"`).
- **Exact Cycle Truth Table** (`direction_hint` describes subject [1st field] relative to target [2nd field]; `precedence_pair` gives direction-invariant `{ earlier_id, later_id }` so dual-sided UI pickers always render *"already blocks this item"* when `earlier_id === candidateId` and *"waits on this item"* when `later_id === candidateId`):

| Candidate Edge `(subject, target)` | Cycle Condition (`a ⇝ b` denotes 0-or-more-hop reachability in $G_{\text{prec}}$, incl. `a === b`) | `code` | `direction_hint` | `precedence_pair` |
| :--- | :--- | :--- | :--- | :--- |
| `depends_on(from, to)` | `∃ Z ∈ {from} ∪ Inherit(from)` with `Z ⇝ to` | `G_PREC_CYCLE` | `"already_blocks_target"` | `{ earlier_id: from, later_id: to }` |
| `fulfills(T, D)` | `D ⇝ T` exists (cycle uses `fulfills` hop `T → D`) | `G_PREC_CYCLE` | `"waits_on_target"` | `{ earlier_id: D, later_id: T }` |
| `fulfills(T, D)` | `∃ Z ∈ {T} ∪ Inherit(T)` with `Z ⇝ Y` where `D --DEPENDS_ON--> Y` (incl. 1-step self-loop `T → T` via `[D]` when `D --DEPENDS_ON--> T`, or via `[D, T]` when `D` depends on a subtask of `T`) | `G_PREC_CYCLE` | `"already_blocks_target"` | `{ earlier_id: T, later_id: D }` |
| `advances(T, G)` | `G ⇝ T` exists (cycle uses `advances` hop `T → G`) | `G_PREC_CYCLE` | `"waits_on_target"` | `{ earlier_id: G, later_id: T }` |
| `parent_of(C, P)` (`Space \| Task \| Gate`) | `C` is already an ancestor of `P` in same-type forest | `FOREST_CYCLE` | `"already_ancestor"` | *(omitted; `cycle_node_ids` set)* |
| `parent_of(C, P)` (`Task \| Gate`) | `P ⇝ C` exists (cycle uses `task_parent_of` / `gate_parent_of` hop `C → P`) | `G_PREC_CYCLE` | `"waits_on_target"` | `{ earlier_id: P, later_id: C }` |
| `parent_of(C, P)` (`Task`) | `∃ Z ∈ {C} ∪ Inherit(C)` with `Z ⇝ Y` where `Y → P` is a `depends_on` or `inherited_blocking` edge in $G_{\text{prec}}$ (incl. 1-step self-loop `C → C` via `[P]` when `P --DEPENDS_ON--> C` or via `[D, P]` when `D --DEPENDS_ON--> C` and `P --FULFILLS--> D`) | `G_PREC_CYCLE` | `"already_blocks_target"` | `{ earlier_id: C, later_id: P }` |

### 6.2 `simulateDeferralImpact`
```ts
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

export function simulateDeferralImpact(
  graph: CasaOpsGraph,
  entityId: EntityId,
  today: IsoDate,
): Result<DeferralImpact, DomainError>;
```
- Valid for unresolved non-`deferred` `Task` or `Deliverable` (rejects `ENTITY_NOT_FOUND`, `INVALID_DATE`, or `INVALID_STATUS_TRANSITION` for `Gate`, resolved, or already-`deferred` entities).
- Computes exact before vs. after `deriveGraphState` diff when setting `entity.status = "deferred"`, defining `newly_deferred_set = { entityId } ∪ newly_effectively_deferred_task_ids`:
  - `blocked_active_dependents`: every unresolved non-deferred node in `after` whose `root_blockers` newly include `{ kind: "deferred_dependency", node_id }` with `node_id ∈ newly_deferred_set` (capturing both direct `DEPENDS_ON` and `FULFILLS`-bridged active P0 conflicts!), paired with its matching `deferred_blocker_ids`.
  - `stalled_active_deliverable_ids`: active `Deliverable`s transitioning from ≥ 1 non-deferred unresolved `FULFILLS` task to ≥ 1 unresolved and 0 non-deferred unresolved `FULFILLS` tasks.
  - `stalled_active_parent_task_ids`: active non-deferred parent `Task`s transitioning from ≥ 1 non-deferred unresolved child to ≥ 1 unresolved and 0 non-deferred unresolved children.
  - `undelegated_locked_gate_ids`: locked `Gate`s transitioning from `before.is_delegated === true` to `after.is_delegated === false` (e.g., a passive/overdue `Gate` losing its last active `ADVANCES` task).
  - `remaining_active_shared_task_ids`: for a `Deliverable`, unresolved `FULFILLS` tasks that stay `!after.is_effectively_deferred` because they also fulfill another active `Deliverable` (strictly informational).
  - `has_active_impact`: `true` iff any of `blocked_active_dependents`, `stalled_active_deliverable_ids`, `stalled_active_parent_task_ids`, or `undelegated_locked_gate_ids` is non-empty.

### 6.3 `simulateCancellationImpact`
- Valid for unresolved `Task` or `Deliverable` (rejects `Gate` or already-`canceled` / `done` entities).
- Simulates setting `entity.status = "canceled"` and returns:
  - `direct_dependents_becoming_unblocked_ids`: active unresolved direct `DEPENDS_ON` dependents transitioning from `is_blocked === true` to `false`.
  - `direct_dependents_remaining_blocked_ids`: active unresolved direct `DEPENDS_ON` dependents remaining `is_blocked === true`.
  - `deferred_direct_dependent_ids`: effectively deferred direct `DEPENDS_ON` dependents.
  - `transitive_downstream_count`: distinct unresolved non-deferred downstream dependents reachable from `entityId`.
  - `parent_task_outcome`: `"none" | "ready_to_complete" | "returned_to_leaf"` with `parent_task_id`, `done_sibling_count`, and `canceled_sibling_count` (**post-cancellation total**, including `entityId` itself, matching *"X done, Y canceled"* copy).

### 6.4 `previewBulkWireGateToBundle` (Two-Stage Mutually Exclusive Pipeline)
`previewBulkWireGateToBundle(graph, gateId, bundleId): Result<BulkWirePreview, DomainError>` classifies candidates strictly without overlap:
- **Stage A — Direct `Bundle` `Deliverable`s:**
  1. Resolved (`done | canceled`) → `resolved_skipped_ids`
  2. Existing `D --DEPENDS_ON--> gateId` → `already_linked`
  3. `checkCandidateEdge({ type: "depends_on", from_id: D, to_id: gateId })` fails with `G_PREC_CYCLE` → `would_create_cycle` (with `CycleDiagnostic`)
  4. Remaining → `pre_checked`
  - Define `gated_bundle_deliverables = { D ∈ pre_checked ∪ already_linked }` (Deliverables only).
- **Stage B — Direct `Bundle` `Task`s & Non-Bundled Unresolved `FULFILLS` Tasks of `gated_bundle_deliverables` (deduplicated):**
  - For each **direct `Bundle` `Task` `T`**:
    1. Resolved (`done | canceled`) → `resolved_skipped_ids`
    2. Existing `T --DEPENDS_ON--> gateId` → `already_linked`
    3. `checkCandidateEdge({ type: "depends_on", from_id: T, to_id: gateId })` fails with `G_PREC_CYCLE` → `would_create_cycle` (with `CycleDiagnostic`)
    4. Unresolved `T` fulfilling ≥ 1 `D ∈ gated_bundle_deliverables` → `inherits_via_deliverable` (citing sorted `via_deliverable_ids`) — *evaluated before Step 5 so any `outreach`/`discovery` task fulfilling a gated Deliverable truthfully shows `Inherits hold` rather than misleadingly claiming it can run early, and bundled installation tasks never receive duplicate `DEPENDS_ON` links!*
    5. `execution_type ∈ {"discovery", "outreach"}` → `unchecked_early_work`
    6. Remaining (`diy | purchase | vendor | coordination | null`) → `pre_checked` (`is_tbd: T.execution_type === null`)
  - For each **non-bundled unresolved `Task` `T`** fulfilling ≥ 1 `D ∈ gated_bundle_deliverables`:
    - Step (2) `already_linked` if already wired, else Step (4) `inherits_via_deliverable`.
- `BulkWirePreview.summary` returns explicit counts for all 6 buckets (`pre_checked_count`, `unchecked_early_work_count`, `inherits_via_deliverable_count`, `already_linked_count`, `would_create_cycle_count`, `resolved_skipped_count`).

### 6.5 `simulateDeleteImpact`
```ts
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
  readonly affected_dependent_ids: readonly EntityId[]; // surviving nodes whose DEPENDS_ON edge to a deleted node will be removed
  readonly affected_fixture_ids: readonly EntityId[];
  readonly unbound_region_ids: readonly EntityId[];
  readonly cleared_floor_ids: readonly EntityId[];
  readonly removed_edge_count: number;
  readonly removed_timeline_count: number;
  readonly removed_spec_count: number;
  readonly removed_cancellation_review_count: number;
}

export function simulateDeleteImpact(
  graph: CasaOpsGraph,
  entityId: EntityId,
  options?: DeleteEntityOptions,
): Result<DeleteImpact, DomainError>;
```
- Returns `err(ENTITY_NOT_FOUND)` only if `entityId` does not exist (and validates option targets); policy rejections (`HAS_CHILDREN_DELETE_REJECTED`, `CONTAINMENT_INCONSISTENCY`, `SPACE_HAS_FIXTURES`) return `ok({ allowed: false, blocked_reason, ... })` so confirmation dialogs can inspect child counts, affected fixtures, unbound regions, cleared floors, and affected dependents without throwing or mutating state.

---

## 7. Pure Graph Mutations & Lifecycle Rules

Every mutation returns `Result<MutationResult, DomainError>` where `MutationResult` always includes `graph: CasaOpsGraph` (plus typed follow-up metadata where relevant).

### 7.1 Entity CRUD & Re-Parenting
- `createSpace`, `updateSpace`, `createGate`, `updateGate`, `createDeliverable`, `updateDeliverable`, `createTask`, `updateTask`, `createBundle`, `updateBundle`, `createContact`, `updateContact`, `createFixture`, `updateFixture`.
  - Trims `title`/`name`; rejects empty strings (`INVALID_FIELD`).
  - Validates all `IsoDate` fields (`unlock_date`, `follow_up_date`), `Priority`, `ExecutionType`, `BundleKind`, `FixtureKind`, `Fixture.space_id` (`Space` FK), and (on `create*`) `ball_in_court`.
  - **Lifecycle separation on `update*`:** Patch inputs for `update*` cover non-lifecycle metadata only (`title`, `name`, `description`, `priority`, `execution_type`, `unlock_date`, `follow_up_date`, `kind`, `space_id`, `role_or_trade`, `phone`, `email`, `notes`) and explicitly **exclude `status`, `parent_id`, and `ball_in_court`** so callers cannot bypass `transitionStatus`, `setParent`, or `flipBallInCourt`.
  - Creating with `parent_id !== null` validates parent existence, matching entity type, forest acyclicity, $G_{\text{prec}}$ acyclicity, and containment completion consistency (`CONTAINMENT_INCONSISTENCY` if attaching an unresolved child under a `done`/`unlocked` parent).
- `setParent(graph, entityId, nextParentId, ctx)`:
  - Works on `Space`, `Task`, or `Gate`.
  - Enforces the same validation order as `checkCandidateEdge` (existence/type → `SELF_REFERENCE` → forest acyclicity → $G_{\text{prec}}$ acyclicity → `CONTAINMENT_INCONSISTENCY`).

### 7.2 Edge Mutations
- `addDependency(graph, fromId, toId)`, `removeDependency(graph, fromId, toId)`
- `addFulfills(graph, taskId, deliverableId)`, `removeFulfills(graph, taskId, deliverableId)` (enforces `G_PREC_CYCLE` before `CONTAINMENT_INCONSISTENCY`)
- `addAdvances(graph, taskId, gateId)`, `removeAdvances(graph, taskId, gateId)`
- `addInSpace(graph, entityId, spaceId)`, `removeInSpace(graph, entityId, spaceId)` (Deliverable or Task only; `Fixture` room membership lives canonically on `Fixture.space_id`)
- `addInBundle(graph, entityId, bundleId)`, `removeInBundle(graph, entityId, bundleId)` (strictly rejects `Gate` as `entityId`)
- `addHasContact(graph, entityId, contactId, role?)`, `updateBundleContactRole(graph, bundleId, contactId, role)`, `removeHasContact(graph, entityId, contactId)` (rejects non-null `role` on `Task` or `Gate`).
- `addTargets(graph, deliverableId, fixtureId)`, `removeTargets(graph, deliverableId, fixtureId)` (Deliverable → Fixture; never propagates blocking and is excluded from $G_{\text{prec}}$).

### 7.3 Status Transitions (`transitionStatus`)
```ts
export interface TransitionStatusOutput {
  readonly graph: CasaOpsGraph;
  readonly auto_reopened_ids: readonly EntityId[];
  readonly promoted_ready_ids: readonly EntityId[];
  readonly returned_to_leaf_parent_ids: readonly EntityId[];
  readonly passive_gates_without_advances_ids: readonly EntityId[];
  readonly open_advances_task_ids: readonly EntityId[]; // populated on Gate locked -> unlocked
}

export function transitionStatus(
  graph: CasaOpsGraph,
  entityId: EntityId,
  nextStatus: GateStatus | DeliverableStatus | TaskStatus,
  ctx: MutationContext,
  today: IsoDate,
): Result<TransitionStatusOutput, DomainError>;
```
Rules enforced atomically in strict guard order:
1. **Validity & No-Op:** Validate `today`, `ctx.now`, entity existence, and status domain (`Gate`: `locked | unlocked` only; `Deliverable`: `planned | in_progress | deferred | done | canceled`; `Task`: `todo | in_progress | deferred | done | canceled`). If `currentStatus === nextStatus`, return `ok` unchanged with empty signal arrays and no timeline entry.
2. **Completion / Unlocking Guards (`nextStatus === "done" || nextStatus === "unlocked"`) — exact precedence:**
   - **First — Containment guard (`domain-model.md` §5.4):**
     - `Task → done`: rejected with `UNRESOLVED_CHILDREN` (`child_ids`: sorted unresolved direct child IDs).
     - `Deliverable → done`: rejected with `UNRESOLVED_FULFILLS_TASKS` (`child_ids`: sorted unresolved `FULFILLS` task IDs).
     - `Gate → unlocked`: rejected with `LOCKED_SUB_GATES` (`child_ids`: sorted `locked` direct sub-gate IDs).
   - **Second — Strict `DEPENDS_ON` blocker guard:**
     - Rejected with `BLOCKED_BY_DEPENDENCY` (`blocking_ids`: deduplicated sorted IDs of every unresolved `Y` with an incoming `depends_on` or `inherited_blocking` edge `Y → entityId` in $G_{\text{prec}}$—covering direct `DEPENDS_ON` targets of `entityId`, any `Task` ancestor of `entityId`, and any `Deliverable` fulfilled by `entityId` or any `Task` ancestor of `entityId`) if any such unresolved dependency exists.
   - **Early Calendar `Gate` Unlock:**
     - If a `Gate` has `unlock_date > today` and **0** unresolved `DEPENDS_ON` targets and **0** locked child `Gate`s, transitioning to `unlocked` is **allowed** (calendar dates are estimates). Emits **only** `{ type: "gate_unlocked", early_unlock: true }` (no duplicate `status_changed`).
3. **Permitted Transitions While Blocked:**
   - `todo ↔ in_progress` (`Task`), `planned ↔ in_progress` (`Deliverable`), `→ deferred`, and `→ canceled` are allowed even when `is_blocked === true`.
   - Subtasks under a `discovery` task are a UX modeling guardrail rather than a hard domain error.
4. **Multi-Hop Atomic Ancestor Auto-Reopening (Containment Only):**
   - When transitioning from a resolved state (`done | canceled | unlocked`) back to an unresolved state (`todo | in_progress | deferred | planned | locked`):
     - **`Task`:** Walk `parent_id` upward **only while `parent.status === "done"`** (stopping immediately on `null`, `todo`, `in_progress`, `deferred`, or `canceled`), transitioning each visited `done` ancestor to `"in_progress"` and collecting `newly_unresolved_task_ids = [entityId, ...reopened_ancestors]`. Then transition every `done` `Deliverable` fulfilled by **any** task in `newly_unresolved_task_ids` to `"in_progress"` (never reopening `canceled` `Deliverable`s).
     - **`Gate`:** Walk `parent_id` upward **only while `parent.status === "unlocked"`**, transitioning each to `"locked"`.
   - `auto_reopened_ids` lists reopened `parent_id` ancestors bottom-up followed by reopened `Deliverable`s sorted by `id`. Each auto-reopened ancestor updates `updated_at = ctx.now` and emits **only** `{ type: "auto_reopened", triggered_by_id: entityId, triggered_by_title, from_status, to_status }` (no duplicate `status_changed`).
   - **Never cascades across `DEPENDS_ON`:** Already-`done`/`unlocked` downstream `DEPENDS_ON` dependents stay resolved.
5. **Cancellation Side Effects & Cleanup:**
   - On `nextStatus === "canceled"`: for every unresolved direct `DEPENDS_ON` dependent `D`, append a `CancellationReview` (`dismissed_at: null`) and a `{ type: "prerequisite_canceled", prerequisite_id: entityId, prerequisite_title }` system timeline entry on `D`.
   - **Leaving `canceled` (`currentStatus === "canceled" && nextStatus !== "canceled"`):** Automatically remove all `cancellation_reviews` with `canceled_prerequisite_id === entityId` (including direct `canceled → done` transitions, preventing orphaned reviews).
6. **Automatic Timeline & Follow-Up Promotion Signals:**
   - Emits `{ type: "gate_unlocked", early_unlock }` on `Gate` `locked → unlocked`, OR `{ type: "status_changed", from_status, to_status }` on all other transitions (never both for one action).
   - Computes and returns via before/after `deriveGraphState` diff:
     - `promoted_ready_ids`: nodes newly entering `queues.ready_to_complete_or_unlock`.
     - `returned_to_leaf_parent_ids`: parent `Task`s whose final unresolved child was canceled with 0 `done` siblings.
     - `passive_gates_without_advances_ids`: every `Gate` `G` where `before.gates[G].is_delegated === true` AND `G ∈ after.queues.passive_watch` (uniformly covering `done`, `canceled`, `deferred`, and indirect effective deferral, including descendant passive sub-gates).
     - `open_advances_task_ids`: when `entityId` is a `Gate` transitioning `locked → unlocked`, unresolved direct `ADVANCES` tasks of `entityId` that have **0 other still-`locked` `ADVANCES` target `Gate`s** (sorted active before `deferred`, then title, `id`); empty `[]` otherwise.

### 7.4 Ownership Flips, Reviews, Timeline & Reference Specs
- **`flipBallInCourt(graph, entityId, nextOwner, ctx, options?: { follow_up_date?: IsoDate | null; note?: string })`:**
  - Rejects non-`Task`/non-`Gate` entities, resolved entities (`done | canceled | unlocked`), and `nextOwner === "none"` on `Task` with `INVALID_STATUS_TRANSITION`.
  - Rejects whitespace-only `options.note` with `INVALID_FIELD`.
  - Preserves all `HAS_CONTACT` links.
  - **Actual flip (`nextOwner !== currentOwner`):** updates `ball_in_court` and appends `{ type: "ball_in_court_flipped", from_owner, to_owner }`. If `options?.follow_up_date !== undefined`, sets `follow_up_date = options.follow_up_date`; else if `nextOwner === "me" || nextOwner === "none"`, **automatically clears `follow_up_date = null`** (preventing stale overdue dates on the next cycle); else (`nextOwner === "external"`) preserves the existing `follow_up_date`.
  - **No-op flip (`nextOwner === currentOwner`):** skips emitting `ball_in_court_flipped` and does **not** auto-clear `follow_up_date` (still applies explicit `options.follow_up_date` and valid `options.note`).
  - When a valid `options.note` is provided, appends the `"note"` timeline entry **immediately after** any `ball_in_court_flipped` event so the note sorts above the system event under Section 3.3's tie-break rule.
- **`dismissCancellationReview(graph, reviewId, ctx)`:** returns `ENTITY_NOT_FOUND` (`entity_id: reviewId`) if missing; idempotent no-op preserving original `dismissed_at` if already dismissed; otherwise sets `dismissed_at = ctx.now`.
- **`addTimelineNote(graph, entityId, text, ctx)`:** validates entity exists and `text.trim().length > 0`.
- **`addReferenceSpec(graph, input, ctx)`, `updateReferenceSpec(graph, specId, patch, ctx)`, `removeReferenceSpec(graph, specId)`:** validates `http://` or `https://` URL when `kind === "link"`.

### 7.5 Entity Deletion (`deleteEntity`)
```ts
export type DeleteChildrenPolicy = "reject" | "reparent_to_parent" | "cascade";

export function deleteEntity(
  graph: CasaOpsGraph,
  entityId: EntityId,
  ctx: MutationContext,
  options?: DeleteEntityOptions,
): Result<{ readonly graph: CasaOpsGraph; readonly deleted_ids: readonly EntityId[] }, DomainError>;
```
- Default `children_policy` is `"reject"`: deleting a `Space`, `Task`, or `Gate` with ≥ 1 direct `PARENT_OF` child returns `HAS_CHILDREN_DELETE_REJECTED` (listing sorted `child_ids`).
- `"reparent_to_parent"`: reassigns direct children's `parent_id` to the deleted entity's `parent_id` (or `null` if root), updates `updated_at = ctx.now` on each reparented child, and checks Section 4.4 containment consistency—rejecting with `CONTAINMENT_INCONSISTENCY` if any unresolved child would reparent under a `done`/`unlocked` grandparent.
- `"cascade"`: collects the entity and all `PARENT_OF` descendants into `deleted_ids`.
- `Space` deletion additionally enforces `fixtures_policy` (default `"reject"` → `SPACE_HAS_FIXTURES` with sorted `fixture_ids` across all deleted spaces; `"move"` reassigns affected fixtures to `move_fixtures_to`; `"delete"` deletes affected fixtures and removes their `TARGETS` edges), optionally re-points `IN_SPACE` edges to `move_items_to` (deduplicated), unbinds room regions bound to deleted spaces, and clears `FloorPlan.space_id` references. Deleting a `Fixture` removes its `TARGETS` edges and unbinds (keeps) its component region.
- For every ID in `deleted_ids`: removes the entity, all incident N:N edges across all 7 edge lists, all `timeline` entries with `entity_id ∈ deleted_ids`, all `reference_specs` owned by it, and all `cancellation_reviews` where `dependent_id` or `canceled_prerequisite_id` is in `deleted_ids`. Surviving entities' historical `SystemTimelineEvent` payloads remain valid audit snapshots (Section 4.1).

### 7.6 Compound Atomic Workflows (`ux-views.md` §6.3 & §6.4)
#### 7.6.1 `expandDiscoveryTask`
```ts
export interface DiscoverySpawnTaskDraft {
  readonly kind: "task";
  readonly temp_key: string; // non-empty trimmed, unique within batch
  readonly id?: EntityId;
  readonly title: string;
  readonly description?: string;
  readonly execution_type?: ExecutionType | null; // defaults to null (TBD)
  readonly priority?: Priority;                   // defaults to discovery's effective_priority
  readonly ball_in_court?: TaskBallInCourt;       // defaults to "me"
  readonly follow_up_date?: IsoDate | null;       // defaults to null
  readonly space_ids?: readonly EntityId[];
  readonly bundle_ids?: readonly EntityId[];
  readonly contact_ids?: readonly EntityId[];
  readonly fulfills_target_ids?: readonly EntityId[];
  readonly fulfills_temp_keys?: readonly string[];   // must reference kind: "deliverable" drafts
  readonly depends_on_temp_keys?: readonly string[]; // any acyclic order within batch
  readonly depends_on_target_ids?: readonly EntityId[];
}

export interface DiscoverySpawnDeliverableDraft {
  readonly kind: "deliverable";
  readonly temp_key: string;
  readonly id?: EntityId;
  readonly title: string;
  readonly description?: string;
  readonly priority?: Priority; // defaults to discovery's effective_priority
  readonly space_ids?: readonly EntityId[];
  readonly bundle_ids?: readonly EntityId[];
  readonly depends_on_temp_keys?: readonly string[]; // any acyclic order within batch
  readonly depends_on_target_ids?: readonly EntityId[];
  readonly wire_existing_dependent_deliverable_ids?: readonly EntityId[];
}

export type DiscoverySpawnDraft =
  | DiscoverySpawnTaskDraft
  | DiscoverySpawnDeliverableDraft;

export interface ExpandDiscoveryInput {
  readonly discovery_task_id: EntityId;
  readonly items: readonly DiscoverySpawnDraft[]; // length >= 1
  readonly mark_discovery_done?: boolean;         // defaults to false
}

export interface ExpandDiscoveryOutput {
  readonly graph: CasaOpsGraph;
  readonly spawned_ids_by_temp_key: Readonly<Record<string, EntityId>>;
  readonly spawned_ids: readonly EntityId[]; // input items order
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

export function expandDiscoveryTask(
  graph: CasaOpsGraph,
  input: ExpandDiscoveryInput,
  ctx: MutationContext,
  today: IsoDate,
): Result<ExpandDiscoveryOutput, DomainError>;
```
- **Preconditions & Validation:**
  - `discovery_task_id` must exist (`ENTITY_NOT_FOUND`), be a `Task` with `execution_type === "discovery"` (`INVALID_DISCOVERY_EXPANSION`, `"not_discovery_task"`), and not be `canceled` (`INVALID_DISCOVERY_EXPANSION`, `"discovery_task_canceled"`). Already-`done` discovery tasks may still be expanded (if `mark_discovery_done: true`, closing acts as an idempotent no-op with `discovery_marked_done: false`, `transition_signals: null`, and no duplicate `status_changed`).
  - `items` must be non-empty (`"empty_items"`); `temp_key`s must be non-empty (`"invalid_temp_key"`) and unique (`"duplicate_temp_key"`); references to missing `temp_key`s return `"unknown_temp_key"`; `fulfills_temp_keys` targeting a `task` draft returns `"invalid_fulfills_temp_key_target"`; self-referencing `depends_on_temp_keys` returns `SELF_REFERENCE`.
  - **`wire_existing_dependent_deliverable_ids` eligibility guard:** For each `D`, validate that `D` exists (`ENTITY_NOT_FOUND`) and is a `Deliverable` (`INVALID_EDGE_ENDPOINT`). If `discovery_task_id --FULFILLS--> D` exists, reject with `INVALID_DISCOVERY_EXPANSION` and `expansion_reason: "discovery_fulfills_deliverable"` (enabling UI to advise switching the link from `FULFILLS` to `DEPENDS_ON`); else if `D --DEPENDS_ON--> discovery_task_id` does not exist, reject with `expansion_reason: "deliverable_not_dependent_on_discovery"`.
- **Atomic Wiring & Optional Close-Out:**
  - Every spawned item is automatically wired `new_item --DEPENDS_ON--> discovery_task_id` (never `PARENT_OF`), and each valid `D ∈ wire_existing_dependent_deliverable_ids` is wired `D --DEPENDS_ON--> new_deliverable`. Deduplicates per-draft edge ID arrays.
  - Accepts `depends_on_temp_keys` in any order (forward or backward) as long as $G_{\text{prec}}$ stays acyclic; enforces `CONTAINMENT_INCONSISTENCY` if `fulfills_target_ids` targets a `done` `Deliverable`.
  - Always appends `{ type: "discovery_expanded", spawned_ids }` to `discovery_task_id`'s timeline. When `mark_discovery_done: true` on an unresolved discovery task, applies Section 7.3's exact completion guards (`UNRESOLVED_CHILDREN` before `BLOCKED_BY_DEPENDENCY`) and also appends `status_changed` on `discovery_task_id` (returning `discovery_marked_done: true` and populated `transition_signals`).
  - Validates the entire batch atomically; on any error, returns `err(...)` with zero mutation.

#### 7.6.2 `bulkWireGateToBundle`
- Validates `gateId` (`Gate`) and `bundleId` (`Bundle`) exist.
- Deduplicates `selectedEntityIds`; validates every ID is a `Deliverable` or `Task` belonging to `bundleId` (or an unresolved `Task` fulfilling a `Deliverable` in `bundleId`), rejecting resolved (`done | canceled`) targets with `INVALID_FIELD`.
- Skips targets already having `target --DEPENDS_ON--> gateId` idempotently (reported in `already_linked_ids`).
- Atomically validates all newly added `target --DEPENDS_ON--> gateId` edges against $G_{\text{prec}}$; if any would create a cycle, rejects the entire batch with `G_PREC_CYCLE` and full `CycleDiagnostic`.
- If `wired_ids.length > 0`, emits `{ type: "bulk_wired_gate", gate_id, gate_title, bundle_id, bundle_title }` on the `Bundle`; if `wired_ids.length === 0` (empty input or all already linked), returns `ok` without emitting a timeline entry.

---

## 8. Structured Error Model (`DomainError`)

```ts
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
  | "INVALID_DISCOVERY_EXPANSION"
  | "MISSING_ID_GENERATOR";

export interface DomainError {
  readonly code: DomainErrorCode;
  readonly message: string;
  readonly entity_id?: EntityId;
  readonly blocking_ids?: readonly EntityId[];
  readonly child_ids?: readonly EntityId[];
  readonly cycle?: CycleDiagnostic;
  readonly cycle_node_ids?: readonly EntityId[];
  readonly expansion_reason?: DiscoveryExpansionReason;
}
```

---

## 9. Proposed Module Organization in `src/domain/`

```text
src/domain/
├── index.ts          # Public barrel exports
├── result.ts         # Existing Result<T, E> helpers
├── snapshot.ts       # Existing SnapshotEnvelope & EntityId validation
├── types.ts          # Entities, edges, timeline, specs, reviews, errors, derived types
├── temporal.ts       # IsoDate & IsoTimestamp validation, URL scheme validation
├── graph.ts          # createEmptyGraph, entity lookup helpers, adjacency indexing
├── gprec.ts          # Forest check, G_prec construction, topological sort, CycleDiagnostic
├── validate.ts       # validateGraph, validateGraphSnapshotEnvelope, createGraphPayloadValidator
├── derive.ts         # deriveGraphState (deferral, blocking, 2-pass priority, blast_radius, queues, rollups)
├── simulators.ts     # checkCandidateEdge, simulateDeferralImpact, simulateCancellationImpact, previewBulkWireGateToBundle, simulateDeleteImpact, lineage, inherited specs & aggregated timeline helpers
├── mutations.ts      # Entity CRUD, edge ops, setParent, transitionStatus, flipBallInCourt, deleteEntity, timeline/specs/reviews
├── workflows.ts      # expandDiscoveryTask, bulkWireGateToBundle
├── calendar.ts       # buildCalendarViewModel, computeScheduleConflict, createScheduleConflictEvaluator, getRelatedCalendarEntityIds (#18)
└── reminders.ts      # DEFAULT_REMINDER_PREFERENCES, evaluateReminders, buildBrowserNotificationBatch (#18)
```

---

## 10. Acceptance Criteria & TDD Test Matrix

Implementation under Issue `#8` must be built via strict Red → Green → Refactor TDD, achieving **≥ 90% statement, branch, function, and line coverage** in `src/domain/` while passing `npm run check`, `npm run typecheck`, `npm run test:coverage`, and `VITE_BASE_PATH=/CasaOps/ npm run build`.

1. **AC-1 (Purity & Typecheck):** `src/domain/` compiles cleanly under `tsconfig.domain.json` with zero DOM/React/Node/IndexedDB imports and zero implicit clock/random calls.
2. **AC-2 (Temporal & URL Validation):** `validateIsoDate` and `validateIsoTimestamp` accept valid leap-year dates (`2028-02-29`) and reject invalid calendar dates (`2026-02-29`, `2026-02-29T12:00:00Z`, `2026-04-31`, out-of-range clock/offset bounds); `ReferenceSpec` `kind: "link"` accepts `http://`/`https://` and rejects `javascript:`/`data:` schemes.
3. **AC-3 (Forest Invariants):** Rejects self-parenting (`SELF_REFERENCE`), cross-type `parent_id`, and multi-hop `PARENT_OF` cycles (`FOREST_CYCLE` with `cycle_node_ids`) independently in `Space`, `Task`, and `Gate` forests.
4. **AC-4 ($G_{\text{prec}}$ Cycle Rejection & Diagnostics):** Rejects direct `DEPENDS_ON` cycles, 1-step inherited-blocking self-loops (`Task --FULFILLS--> Deliverable --DEPENDS_ON--> Task`), multi-hop `via_path` `Task` `PARENT_OF` blocking cycles, shared-`FULFILLS` deadlocks, and `ADVANCES` loops—returning a closed `CycleDiagnostic` with accurate `hint_code`.
5. **AC-5 (Top-Down Effective Deferral):** Computes `is_effectively_deferred` across direct deferral, `Task` ancestor deferral (including subtasks of an effectively-deferred `FULFILLS` task!), and `FULFILLS` deferral (staying active when fulfilling ≥ 1 active `Deliverable`), populating `deferred_via_ids` exclusively with directly deferred root cause IDs.
6. **AC-6 (Computed & Inherited Blocking + Root Blockers):** Enforces direct `DEPENDS_ON`, future `unlock_date`, inherited blocking from `Task` ancestors and fulfilled `Deliverable`s (including multi-hop `Task subtask → Task ancestor --FULFILLS--> Deliverable --DEPENDS_ON--> Blocker`), non-inheritance on `Gate` `PARENT_OF` and `ADVANCES`, dual-blocked `Gate`s, transitive root-blocker classification (`unlock_date`, `gate`, `external_task`, `actionable_task`, `deferred_dependency`), and `is_date_only_wait`.
7. **AC-7 (Safe Hybrid Completion & Early Gate Unlock):** Enforces strict guard precedence (containment with `child_ids` before `DEPENDS_ON` with `blocking_ids`, including multi-hop `Task ancestor → FULFILLS → Deliverable → DEPENDS_ON` blockers); allows early `Gate` unlock when `unlock_date > today` with 0 open `DEPENDS_ON` and 0 locked sub-gates (emitting only `gate_unlocked`); requires ≥ 1 `done` direct delivery task (`diy | purchase | vendor`) for `Deliverable` *Ready to Complete*; returns all-children-canceled parent `Task`s to active leaf routing; returns `open_advances_task_ids` when unlocking a `Gate`.
8. **AC-8 (Multi-Hop Atomic Ancestor Auto-Reopening):** Reopening a resolved child `Task`, grandchild `Task`, `FULFILLS` `Task`, or sub-`Gate` atomically reopens `done`/`unlocked` containment ancestors (stopping at `canceled` ancestors and covering `FULFILLS` on every reopened ancestor task) with `auto_reopened` timeline entries carrying `triggered_by_title`, while **never** reopening already-`done` downstream `DEPENDS_ON` dependents.
9. **AC-9 (Two-Pass `effective_priority` Propagation):** Propagates priority upstream across `DEPENDS_ON`, `FULFILLS`, `PARENT_OF`, and non-deferred `ADVANCES`; rolls `locked` sub-gate urgency up to parent `Gate` and its `ADVANCES` tasks **without leaking sideways into sibling sub-gates**; stops `deferred` nodes from injecting own priority and stops deferred `ADVANCES` tasks from relaying `Gate` priority, while still relaying downstream active urgency across blocking/containment edges; applies `P3` fallback for active unprioritized `Gate`s.
10. **AC-10 (Exact `blast_radius` Simulation):** Computes `total`, `immediately_unblocks`, and `partially_unblocks` across $G_{\text{prec}}$, properly handling inherited unblock through `FULFILLS`, non-auto-unlock of `ADVANCES → Gate`, and skipping `ADVANCES` edges out of effectively deferred tasks.
11. **AC-11 (Operational Queue Partitioning, Completeness & Sorting):** Partitioning and deterministic tie-broken sorting match every row of Section 5.5 (`ready_to_complete_or_unlock`, `needs_next_action` including stalled active parent `Task`s, overlapping `prerequisite_canceled_review`, `actionable_now` with both sort modes, `waiting_on_third_parties` with `effective_overdue_date`, `upcoming_dates`, `passive_watch`, `blocked`, `deferred`, plus `focus_badges`, ancestor-delegated `overdue_pushed_gate_ids`, and a completeness test proving zero unresolved blockable nodes fall into a queue black hole).
12. **AC-12 (Explorer Rollups, Contact Fallback, Specs & Lineage):** Computes deduplicated `Space` and `Bundle` progress rollups, `Bundle` contact fallback (ignoring `rejected`), `getContactAggregatedTimeline` (`direct_only` vs `all_linked`, excluding `rejected` bundles, with `source_entity_title` and deterministic tie-break), `getTaskInheritedSpaceSpecs` (all 5 tiers with room-agnostic bundle gate and room attribution), and `getNodeLineage`.
13. **AC-13 (Simulators & Proactive Guards):** `checkCandidateEdge` (complete truth table including `precedence_pair`, `FOREST_CYCLE`, and `CONTAINMENT_INCONSISTENCY`), `simulateDeferralImpact` (capturing `FULFILLS`-bridged P0 conflicts, `undelegated_locked_gate_ids`, and `remaining_active_shared_task_ids`), `simulateCancellationImpact`, `previewBulkWireGateToBundle` (two-stage mutually exclusive pipeline), and `simulateDeleteImpact` match exact post-mutation behavior without mutating the graph.
14. **AC-14 (Cancellation Reviews, Ownership Flips & Timeline Hygiene):** Canceling a prerequisite creates `cancellation_reviews` and system timeline entries strictly on unresolved direct `DEPENDS_ON` dependents; dismissing is idempotent (`ENTITY_NOT_FOUND` if missing); transitioning out of `canceled` to **any** non-`canceled` status (including `done`) clears stale reviews; `flipBallInCourt` rejects resolved items, preserves `HAS_CONTACT`, auto-clears `follow_up_date` on actual flips to `me`/`none`, handles no-op flips cleanly, and orders companion notes deterministically above system events.
15. **AC-15 (Deletion Policies & Audit Snapshots):** `deleteEntity` rejects deleting nodes with `PARENT_OF` children by default, supports `reparent_to_parent` (updating `updated_at` and checking `CONTAINMENT_INCONSISTENCY`) and `cascade`, cleans up all incident edges, owned specs/timeline, and `cancellation_reviews`, while keeping surviving `SystemTimelineEvent` audit snapshots valid on export/re-import.
16. **AC-16 (Compound Workflows):** `expandDiscoveryTask` enforces discriminated `Task`/`Deliverable` draft types, `DEPENDS_ON` wiring (never `PARENT_OF`), eligibility-guarded new-`Deliverable` prerequisite wiring (with distinct `discovery_fulfills_deliverable` vs `deliverable_not_dependent_on_discovery` reasons), arbitrary acyclic `depends_on_temp_keys` ordering, and atomic `G_prec` + optional close-out validation; `bulkWireGateToBundle` rejects resolved targets, skips empty-wire logs, and rejects cycles atomically.
17. **AC-17 (Fault-Tolerant Full-Graph Validation & Synthetic Fixture End-to-End):** `validateGraph` and `validateGraphSnapshotEnvelope` collect all simultaneous errors across malformed dates, unsafe URLs, invalid edge endpoints, forest cycles, $G_{\text{prec}}$ cycles, and containment violations without crashing or looping, and pass cleanly on the full synthetic graph from `docs/domain-model.md` §7 whose derived outputs match every assertion in §7.

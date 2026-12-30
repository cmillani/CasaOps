# CasaOps — Recurring Household Maintenance Tasks Specification (`#19`)

- **Originating Issue:** `#19` (`feat(domain): add recurring household maintenance tasks`)
- **Status:** Validated (`feature-validation-loop`: 6/6 Green Light across 3 iterations, including 1 fresh cold-eyes User; ready for approval & TDD implementation)
- **Foundational & Companion Specs:** [`docs/domain-model.md`](../domain-model.md) (§3.4 `Task`, §3.7 `Fixture`, §4 `TARGETS`, §5.1–§5.6, §6.7, §8.2), [`docs/ux-views.md`](../ux-views.md) (§2, §4, §5.1–§5.2, §6.1, §10.2), [`docs/design-system.md`](../design-system.md) (§2–§5), [`docs/specs/domain-engine.md`](./domain-engine.md), [`docs/specs/reminders-and-calendar.md`](./reminders-and-calendar.md), [`docs/specs/house-blueprint-map.md`](./house-blueprint-map.md), [`docs/specs/operational-queues-ui.md`](./operational-queues-ui.md), [`docs/specs/local-storage-and-backup.md`](./local-storage-and-backup.md), [`docs/specs/client-side-sync.md`](./client-side-sync.md)
- **Target Module Boundary:**
  - `src/domain/` — `RecurrenceRule` types (with `anchor_date` on `fixed_calendar`), `Task.recurrence`, expanded `TARGETS` (`Deliverable | Task → Fixture`), pure O(1) recurrence scheduler & formatter (`src/domain/recurrence.ts`), pure cycle & recovery mutations (`completeRecurringOccurrence`, `skipRecurringOccurrence`, `createRecurringTaskWithInitialCompletion`, `updateRecurringOccurrenceNote`, `revertLatestRecurringOccurrence`), `OperationalQueues.upcoming_routines`, `SpaceRollup` / `BundleRollup` / Blueprint maintenance counters (`recurring_total`, `recurring_due_count`, `recurring_overdue_count`), `Calendar` completed-occurrence projection & blocked-routine overdue suppression, `deleteFixture` room-link preservation, occurrence note search indexing, schema `v3 → v4` migration, normalization, and validation.
  - `src/storage/` — Schema version `4` persistence/export/import compatibility (zero new IndexedDB object stores or remote sync schema rules).
  - `src/ui/` — `Focus` mode switcher extended to `Queues | Calendar | Routines` (`#/focus/routines`, badge-free `Routines` tab), compact `Routines` overview (`src/ui/routines/`), `RecurrencePicker` in Quick Capture & `Task` Detail, `"Already done today?"` Quick Capture option, `[Add note]` + `[Undo]` completion toast, `Edit note` & `Undo last cycle` recovery in Maintenance History, shared `Resume` / `Reopen` catch-up sheet, safe Check-in vs. Scheduled Calendar actions, `Waiting` / `Bundles` / `Spaces` / `Fixtures` / Blueprint Map maintenance integration, and `Explore → Tasks` filter.

> **Privacy note:** Every example, date, room, fixture, vendor, and maintenance routine in this specification is synthetic and anonymized. Real household schedules, appliance models, service notes, and vendor contacts remain strictly in local browser storage (or private user-owned sync storage) and are never committed to Git.

---

## 1. Purpose, Scope & Architectural Boundaries

CasaOps excels during active renovations—tracking physical `Deliverable`s, external `Gate`s, vendor `Bundle`s, and precedence dependencies. Once rooms finish, the household naturally shifts into **ongoing maintenance**: replacing HVAC and fridge water filters, cleaning rain gutters before winter, mowing the lawn, descaling tankless water heaters, and testing smoke detectors.

Without first-class recurring tasks, homeowners must manually recreate completed tasks, risk distorting finished-room completion percentages (`5/6` forever because an ongoing chore sits open), or clutter daily renovation queues with seasonal chores due months from now.

This specification introduces recurring household maintenance cleanly on top of CasaOps's existing graph without inventing a second parallel task entity:

1. **Single Rolling `Task` Lifecycle:** A recurring maintenance item is a standalone `Task` with `recurrence: RecurrenceRule` and an optional `scheduled_date: IsoDate | null` representing the next due date (auto-filled for active unblocked routines; optional while blocked on renovation). Completing or skipping a cycle logs a structured `SystemTimelineEvent` (`occurrence_completed` or `occurrence_skipped`), resets transient cycle fields (`status` → `"todo"`, `ball_in_court` → `"me"`, `follow_up_date` → `null`), and deterministically advances `scheduled_date` in place—preserving persistent `Fixture`, `Space`, `Contact`, `Bundle`, description, and reference specs with zero task proliferation.
2. **Structured, Phase-Safe, Dependency-Free Schedule Rules:** Supports both **after-completion** intervals (*"every N days/weeks/months/years after done"*) and **fixed-schedule** calendar lattices (*"every N days"*, *"every N weeks on selected weekdays"*, *"every N months on day 1–31"*, *"every N years on month + day"*) with an explicit `anchor_date` on fixed schedules so single-cycle postponements never drift phase or skip cycles, zero external RRULE libraries, and exact O(1) month-end/leap-year clamping.
3. **Direct `Fixture` Anchoring (`TARGETS`) & Safe One-Way Renovation Gating:** Expands `TARGETS` to `Deliverable | Task → Fixture` so maintenance routines anchor directly to persistent household `Fixture`s (e.g., `Fridge`, `Water Heater`, `HVAC Unit`) and appear on the Blueprint Map and `Space` maintenance summaries. Recurring tasks remain standalone (zero `FULFILLS`, `ADVANCES`, `PARENT_OF`, or incoming `DEPENDS_ON`), while allowing optional **one-way outgoing `DEPENDS_ON`** a renovation `Deliverable`, `Gate`, or one-time `Task` so post-renovation maintenance can be captured early—without false overdue alerts or priority inflation while waiting for installation.
4. **Calm Focus & Accurate Progress:** Recurring tasks are excluded from `Space` and `Bundle` renovation completion bars (`done / total`), surfacing dedicated maintenance cues instead. Far-future routines (`scheduled_date > today + 7d`) stay out of `Focus → Do Now` until they enter the 7-day lead window, while remaining browsable anytime in **`Focus → Routines`** (`#/focus/routines`), **`Calendar`**, **`Explore`**, and **`Fixture` / `Bundle` / `Space` Detail**.

### In Scope (`#19`)
1. **Domain (`src/domain/`):**
   - `RecurrenceRule` discriminated union (`after_completion` and `fixed_calendar` with required `anchor_date` across `day`, `week`, `month`, `year` — intentionally omitting complex RFC 5545 rules such as "Nth weekday of month").
   - `Task.recurrence: RecurrenceRule | null` (persisted; schema bump `3 → 4`).
   - Expanded `TargetsEdge` (`{ entity_id, fixture_id }`) supporting `Deliverable` and standalone `Task` (zero `FULFILLS` edges) targeting `Fixture`s, read-only spatial inheritance from `Fixture.space_id`, and `deleteFixture` room preservation (`IN_SPACE` fallback for targeting tasks).
   - Pure O(1) date math (`computeInitialRecurrenceDate`, `computeNextRecurrenceDate`, `computeResumeRecurrenceDate`, `formatRecurrenceSummary`) and cycle/recovery mutations (`completeRecurringOccurrence`, `skipRecurringOccurrence`, `createRecurringTaskWithInitialCompletion`, `updateRecurringOccurrenceNote`, `revertLatestRecurringOccurrence`).
   - Structured timeline history (`occurrence_completed`, `occurrence_skipped`), post-conversion history preservation, occurrence note search indexing, and `DerivedTaskState` routine metadata (`is_recurring`, `recurring_urgency` including `"needs_schedule"`, `last_completed_on`, `occurrence_completion_count`).
   - Queue partitioning (`OperationalQueues.upcoming_routines` with `RECURRING_LEAD_WINDOW_DAYS = 7`), required `SpaceRollup` & `BundleRollup` & Blueprint region maintenance counters (`recurring_total`, `recurring_due_count`, `recurring_overdue_count`), `Calendar` `Show completed` history projection & blocked-routine overdue suppression, and `Blueprint` direct `Task → Fixture` linking.
   - Schema `v3 → v4` idempotent migration, strict allowlists in `seedNormalization.ts`, and `validateGraph` enforcement.
2. **UI (`src/ui/`):**
   - `Focus` mode switcher extended to **`Queues | Calendar | Routines`** (preserving the 3-pillar nav cap `Focus | Explore | Graph`; badge-free `Routines` tab to avoid double-urgency fatigue) with bookmarkable route `#/focus/routines`.
   - Compact `Routines` overview (`Due & Overdue / Needs Schedule`, `Coming Up`, `Waiting on Renovation`, collapsible `Paused & Retired`), text search (including completion notes), filters (`Space`, `Fixture`, `Bundle`, `Contact`, `Schedule type`), empty-state Quick-Start suggestions, and `+ New Routine`.
   - Shared `RecurrencePicker` in Quick Capture & `Task` Detail, standalone `Fixture` picker, `"Already done today?"` Quick Capture option, inline mobile-safe plain-English explanations when repeat is unavailable, and smart untouched-date auto-recomputation.
   - Unified **`Mark done`** action across `Do Now`, `Waiting`, `Calendar`, `Routines`, and `Task` Detail (row/card 1-tap `Mark done` with `[Add note]` + `[Undo]` toast; Detail inline confirmation with optional backdated date + note), post-toast `Edit note` & `Undo last cycle`, safe Check-in vs. Scheduled Calendar actions, shared `Resume` / `Reopen` catch-up sheet across `Routines`, `Blocked & Parked → Deferred`, and `Task` Detail, plus `Explore → Tasks`, `Explore → Spaces`, `Explore → Bundles`, `Fixture` Detail, and Blueprint Map maintenance integration.

### Out of Scope & Explicit Boundaries (`#19`)
- **No "Nth weekday of month" (e.g., "2nd Tuesday"), `BYSETPOS`, `COUNT`/`UNTIL` end-conditions, or arbitrary RFC 5545 RRULE strings** (keep schedule modeling simple, readable, and predictable; users can pause or retire a routine anytime).
- **No recurring subtasks / resetting checklists** (recurring tasks cannot have `PARENT_OF` children; checklist steps belong in `description` or `reference_specs`).
- **No spawning separate `Task` records per occurrence** (history lives in structured timeline events on the single rolling `Task`, avoiding graph bloat and protecting the 900 KB Cloud Sync document budget).
- **No dual `original_scheduled_date` + `scheduled_date` fields on `Task`** (fixed-schedule phase integrity is solved cleanly by `RecurrenceRule.anchor_date` without cluttering `Task` with two competing date fields).
- **No per-routine custom lead windows or month/season divider headers in v1** (uses one calm 7-day lead window for `Focus → Do Now`; homeowners coordinating vendors further ahead flip to `Waiting` (`external`) so the task surfaces immediately in `Focus → Waiting`).
- **No arbitrary mid-history deletion or date editing** (only `Edit note` on any occurrence and `Undo last cycle` on the most recent occurrence are supported, preserving audit integrity).
- **No cost/budget tracking or photo attachments per maintenance log entry** (reserved for Issues `#35` and `#14`).
- **No server-side push notifications** (inherits the existing honest local-only reminder lifecycle from `docs/specs/reminders-and-calendar.md` §3.2).

### Non-Negotiable Architecture Rules
1. **Strict `src/domain/` Purity:** `src/domain/recurrence.ts` and all updated domain modules compile under `tsconfig.domain.json` (`lib: ["ES2023"]`, `types: []`, `strict: true`, `noUncheckedIndexedAccess: true`) with zero external libraries, zero React/DOM/storage imports, and zero implicit `Date.now()` calls. `today: IsoDate` is always an explicit parameter.
2. **Strict $G_{\text{prec}}$ Sink & Priority Isolation Invariant:** A recurring `Task` may have outgoing `DEPENDS_ON` edges to non-recurring prerequisites, but **never** has incoming `DEPENDS_ON`, `PARENT_OF` (parent or child), `FULFILLS`, or `ADVANCES` edges—making it a strict sink that can never form a cycle or deadlock downstream work. Furthermore, recurring tasks **never propagate `effective_priority` upstream** over `DEPENDS_ON` (so future upkeep never inflates active renovation triage).
3. **Never `status === "done"` While Recurring:** A `Task` with `recurrence !== null` never rests in `status === "done"`. Completing an occurrence always runs `completeRecurringOccurrence`, keeping `status === "todo"` and advancing `scheduled_date`.
4. **Zero Hidden Clock Mutations in `transitionStatus`:** Resolving a blocking `Deliverable`/`Gate` or resuming a `deferred` routine in `transitionStatus` never silently fabricates or rewrites `scheduled_date` from a hidden clock; explicit scheduling stays under user/caller control.
5. **Accurate Renovation Progress:** Recurring tasks never inflate or deflate `SpaceRollup` or `BundleRollup` renovation `done / active` completion counts.

---

## 2. Domain Model & Pure Recurrence Engine (`src/domain/`)

### 2.1 `RecurrenceRule` & `Task` Schema Extensions (`src/domain/types.ts`)

```ts
export type RecurrenceUnit = "day" | "week" | "month" | "year";

/** ISO weekday abbreviations in canonical Monday-first order. */
export type RecurrenceWeekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export type RecurrenceRule =
  | {
      readonly mode: "after_completion";
      readonly interval: number; // integer: day 1..3650, week 1..520, month 1..120, year 1..20
      readonly unit: RecurrenceUnit;
    }
  | {
      readonly mode: "fixed_calendar";
      readonly interval: number; // integer 1..3650
      readonly unit: "day";
      readonly anchor_date: IsoDate; // phase anchor; preserved across single-cycle scheduled_date shifts
    }
  | {
      readonly mode: "fixed_calendar";
      readonly interval: number; // integer 1..520
      readonly unit: "week";
      readonly weekdays: readonly RecurrenceWeekday[]; // non-empty, unique, canonical mon..sun order
      readonly anchor_date: IsoDate; // ISO-week phase anchor (for interval > 1)
    }
  | {
      readonly mode: "fixed_calendar";
      readonly interval: number; // integer 1..120
      readonly unit: "month";
      readonly day_of_month: number; // integer 1..31 (clamps to month end, e.g., 31 -> Feb 28/29)
      readonly anchor_date: IsoDate; // month-lattice phase anchor
    }
  | {
      readonly mode: "fixed_calendar";
      readonly interval: number; // integer 1..20
      readonly unit: "year";
      readonly month: number; // integer 1..12
      readonly day_of_month: number; // integer 1..maxDaysInLeapYear(month) (Feb max 29; clamps Feb 29 -> Feb 28 on non-leap years)
      readonly anchor_date: IsoDate; // year-lattice phase anchor
    };
```

Extend `Task` in `src/domain/types.ts`:

```ts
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
  readonly scheduled_date: IsoDate | null; // Next due date; nullable while blocked/paused or awaiting initial schedule
  readonly recurrence: RecurrenceRule | null; // NEW — null for one-time tasks
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}
```

Mutation input extensions:
- `CreateTaskInput`: adds `readonly recurrence?: RecurrenceRule | null;` (defaults to `null`).
- `UpdateTaskPatch`: adds `readonly recurrence?: RecurrenceRule | null;`.
- `DiscoverySpawnTaskDraft`: intentionally omits `recurrence` (discovery spawns renovation follow-up tasks; a user can convert a standalone spawned task into a routine later if needed).

Validation rules for `validateRecurrenceRule(rule)`:
- `interval` must be a safe positive integer within unit bounds: `day: 1..3650`, `week: 1..520`, `month: 1..120`, `year: 1..20`.
- `fixed_calendar` (all units): `anchor_date` is required and must pass `validateIsoDate` (`INVALID_DATE`). Single-cycle postponements mutate `Task.scheduled_date` only and **never** overwrite `anchor_date`. When creating or editing a `fixed_calendar` rule in `RecurrencePicker`, initialize `anchor_date = task.scheduled_date ?? computeInitialRecurrenceDate(draft, today)` (or `today` while blocked/dateless, snapping `anchor_date` to the chosen first `scheduled_date` when the user sets the first due date) so `interval > 1` phase alignment is non-circular and exact.
- `fixed_calendar` + `week`: `weekdays` must be non-empty, contain only valid `RecurrenceWeekday` tokens, with no duplicates (normalized into canonical `mon..sun` order on write; unsorted or duplicate arrays fail strict validation).
- `fixed_calendar` + `month`: `day_of_month` must be an integer `1..31`.
- `fixed_calendar` + `year`: `month` must be an integer `1..12`, and `day_of_month` must be an integer `1..maxDaysInLeapYear(month)` (`29` for Feb; `30` for Apr/Jun/Sep/Nov; `31` otherwise — so `Feb 30` and `Apr 31` fail with `INVALID_FIELD`).
- Unknown fields on `RecurrenceRule` fail validation (`UNKNOWN_FIELD` in normalization; `INVALID_FIELD` in mutations).

### 2.2 Expanded `TARGETS` Edge (`Deliverable | Task → Fixture`)

Update `TargetsEdge` in `src/domain/types.ts` to align with `InSpaceEdge`, `InBundleEdge`, and `HasContactEdge`:

```ts
export interface TargetsEdge {
  readonly entity_id: EntityId; // Deliverable ID or standalone Task ID (0 FULFILLS edges)
  readonly fixture_id: EntityId;
}
```

Rules for `TARGETS`:
1. **Valid sources:**
   - Any `Deliverable` (`N:N`, preserving all existing `#84` Blueprint Map behavior).
   - Any **standalone `Task`** — defined as a `Task` with **zero `FULFILLS` edges** (`N:N`, allowing a single routine like *"Clean AC Filters"* to anchor to 1 or multiple `Fixture`s, and allowing recurrence to be turned off on a fixture-linked task without invalidating or silently stripping its `Fixture` link).
2. **Mutual exclusion with `FULFILLS`:**
   - Adding `TARGETS(taskId, fixtureId)` when `taskId` has ≥ 1 `FULFILLS` edge fails with `INVALID_EDGE_ENDPOINT` (*"Tasks linked to a renovation deliverable reach fixtures through that deliverable."*).
   - Adding `FULFILLS(taskId, deliverableId)` when `taskId` has ≥ 1 `TARGETS` edge fails with `INVALID_EDGE_ENDPOINT` (*"Remove direct fixture links before linking this task to a renovation deliverable."*).
3. **Never propagates blocking or enters $G_{\text{prec}}$.**
4. **Read-only spatial inheritance:**
   - A `Task` targeting `Fixture` `F` inherits read-only spatial context from `F.space_id` across `Space` filtering (`src/domain/derive/filterMatching.ts`), `Space` reference-spec inheritance (`src/domain/derive/queries.ts`, adding `SpaceSpecSource` variant `"targeted_fixture"` evaluated at Tier 1 alongside `"direct_space"`), `SpaceRollup` maintenance counters (§2.6), `Calendar` `space_id` filtering, `Routines` `space_id` filtering, and `Blueprint` region resolution (`getEntityRegions` in `src/domain/blueprint/queries.ts`) — without duplicating `IN_SPACE` edges.
5. **Room preservation on `Fixture` deletion (`deleteEntity` in `src/domain/mutations/delete.ts`):**
   - When deleting `Fixture F`, before stripping `TARGETS(*, F.id)`: compute `fallbackSpaceId = !deletedSet.has(F.space_id) ? F.space_id : (options.move_items_to && !deletedSet.has(options.move_items_to) ? options.move_items_to : null)`. When `fallbackSpaceId !== null`, for every surviving `Task` (`taskId`, not in `deletedSet`) that targeted `F` and does **not** already have `IN_SPACE(taskId, fallbackSpaceId)` or another surviving `TARGETS` edge to a `Fixture` in `fallbackSpaceId`, automatically materialize `IN_SPACE(taskId, fallbackSpaceId)`. This ensures active, paused, and retired maintenance routines (e.g., *"Service Old Boiler"*) retain their room context when an old fixture is removed, without ever writing dangling `IN_SPACE` edges during a `Space` cascade deletion (`{ fixtures_policy: "delete" }`)! (`Deliverable` delete cascade semantics from `#84` remain unchanged.)

### 2.3 Recurring `Task` Structural & Lifecycle Invariants

Add `"RECURRING_TASK_GRAPH_CONFLICT"` to `DomainErrorCode` in `src/domain/types.ts`. Enforced uniformly across `validateGraph`, `createTask`, `updateTask`, `transitionStatus`, edge mutations, `reparentTask`, `checkCandidateEdge`, and `expandDiscovery`:

| # | Invariant | Error Code | Rationale |
| :--- | :--- | :--- | :--- |
| 1 | **Never `status === "done"` while `recurrence !== null`** | `INVALID_STATUS_TRANSITION` | Recurring tasks recycle via `completeRecurringOccurrence`; retiring uses `canceled` or turning off recurrence first. |
| 2 | **`scheduled_date: IsoDate \| null` allowed at schema level** | `INVALID_DATE` *(only if malformed)* | Allows blocked post-renovation routines to remain dateless until prerequisites finish, and prevents `transitionStatus` from breaking validation on unlock without hidden clock writes. Unblocked dateless routines surface calmly with `recurring_urgency: "needs_schedule"` (§2.6). |
| 3 | **No `PARENT_OF` (parent or children):** `parent_id === null` and 0 child `Task`s | `RECURRING_TASK_GRAPH_CONFLICT` | Prevents recursive subtask reset ambiguity and parent-rollup conflicts. |
| 4 | **No `FULFILLS` edges:** 0 `Task → Deliverable` edges | `RECURRING_TASK_GRAPH_CONFLICT` | Recurring chores never permanently complete a physical renovation `Deliverable`. |
| 5 | **No `ADVANCES` edges:** 0 `Task → Gate` edges | `RECURRING_TASK_GRAPH_CONFLICT` | Recurring chores do not advance one-time external approval gates. |
| 6 | **No incoming `DEPENDS_ON` edges:** No `Gate`, `Deliverable`, or `Task` may `DEPENDS_ON` a recurring `Task` | `RECURRING_TASK_GRAPH_CONFLICT` | Because a recurring `Task` never permanently resolves to `done`, an incoming dependency would permanently deadlock downstream work. |
| 7 | **Optional one-way outgoing `DEPENDS_ON` allowed (no upstream priority inflation):** `RecurringTask --DEPENDS_ON--> Gate \| Deliverable \| NonRecurringTask` | *(Allowed)* | Enables capturing post-renovation maintenance early (e.g., *"Clean Rain Gutters"* waits on *"Install Rain Gutter"*). Recurring tasks are strict $G_{\text{prec}}$ sinks (zero cycle risk) and do **not** propagate `effective_priority` upstream over `DEPENDS_ON`. |
| 8 | **No `expandDiscovery` on recurring `Task`s** | `INVALID_DISCOVERY_EXPANSION` | Discovery expansion wires spawned items via `DEPENDS_ON` the discovery task, violating invariant #6. |

### 2.4 Pure O(1) Recurrence Date Math (`src/domain/recurrence.ts`)

All helpers are strictly pure, O(1) closed-form, Gregorian-calendar exact, and timezone-free (operating exclusively on `IsoDate` `YYYY-MM-DD`):

#### 1. Shared O(1) Fixed-Calendar Lattice Helper (`nextFixedCalendarLatticeDate`)
Given a `fixed_calendar` `rule` (with `anchor_date`) and a boundary `bound: IsoDate` with comparator `strict: boolean` (`>` when `true`, `>=` when `false`):
- Let `passes(candidate) = strict ? candidate > bound : candidate >= bound`.
- **`unit === "day"`:**
  - `diff = diffIsoDays(rule.anchor_date, bound)`.
  - `k = diff < 0 ? 0 : Math.floor(diff / rule.interval)`.
  - `cand = addIsoDays(rule.anchor_date, k * rule.interval)`.
  - Return `passes(cand) ? cand : addIsoDays(rule.anchor_date, (k + 1) * rule.interval)`.
- **`unit === "week"` (`interval`, `weekdays` sorted `mon..sun`):**
  - Let `anchorWeekStart = mondayOfIsoWeek(rule.anchor_date)`, `boundWeekStart = mondayOfIsoWeek(bound)`.
  - `weeksDiff = diffIsoDays(anchorWeekStart, boundWeekStart) / 7`.
  - `k = weeksDiff < 0 ? 0 : Math.floor(weeksDiff / rule.interval)`.
  - In week `k` (`weekStart = addIsoDays(anchorWeekStart, k * rule.interval * 7)`), scan the sorted `rule.weekdays` (≤ 7 entries) for the earliest date `d` with `passes(d)`.
  - If found, return `d`; else return the first weekday in `rule.weekdays` of week `k + 1` (`addIsoDays(anchorWeekStart, (k + 1) * rule.interval * 7)`).
- **`unit === "month"` (`interval`, `day_of_month`):**
  - Let `anchorMonthIdx = year(rule.anchor_date) * 12 + (month(rule.anchor_date) - 1)`, `boundMonthIdx = year(bound) * 12 + (month(bound) - 1)`.
  - `monthsDiff = boundMonthIdx - anchorMonthIdx`.
  - `k = monthsDiff < 0 ? 0 : Math.floor(monthsDiff / rule.interval)`.
  - `cand = clampDayFromMonthIdx(anchorMonthIdx + k * rule.interval, rule.day_of_month)`.
  - Return `passes(cand) ? cand : clampDayFromMonthIdx(anchorMonthIdx + (k + 1) * rule.interval, rule.day_of_month)`.
- **`unit === "year"` (`interval`, `month`, `day_of_month`):**
  - Let `anchorYear = year(rule.anchor_date)`, `yearsDiff = year(bound) - anchorYear`.
  - `k = yearsDiff < 0 ? 0 : Math.floor(yearsDiff / rule.interval)`.
  - `cand = clampDay(anchorYear + k * rule.interval, rule.month, rule.day_of_month)`.
  - Return `passes(cand) ? cand : clampDay(anchorYear + (k + 1) * rule.interval, rule.month, rule.day_of_month)`.
- **Overflow guard:** If the computed year exceeds `9999`, return `err({ code: "INVALID_DATE", message: "Next recurrence date exceeds supported calendar range (year 9999)." })`.

**Verified Phase & Clamping Examples (Zero Drift, Zero Skipped Cycles):**
- *Single-cycle month-boundary postpone:* Monthly on `31st` (`anchor_date = 2026-01-31`, `interval = 1`), postponed from `2026-01-31` to `2026-02-02` and completed on `2026-02-02` (`floor = 2026-02-02`) → `k = 1`, `cand = 2026-02-28 > 2026-02-02` → **`2026-02-28`** (does **not** skip February!). Next completion on `2026-02-28` → **`2026-03-31`**!
- *Single-cycle biweekly postpone:* Every 2 weeks on `Sat` (`anchor_date = 2026-05-02`, `interval = 2`), postponed from `Sat May 2` to `Mon May 4` and completed on `Mon May 4` (`floor = 2026-05-04`) → `k = 0` (Sat May 2 `<= floor`), `k + 1 = 1` → **`Sat May 16`** (biweekly phase preserved!).
- *Early completion without rescheduling:* Weekly `Tue & Fri` (`anchor_date = 2026-05-12`, `scheduled_date = Tue 2026-05-12`), marked done early on `Mon 2026-05-11` (`floor = max(May 12, May 11) = May 12`) → **`Fri 2026-05-15`**!
- *Overdue catch-up:* Weekly `Tue & Fri`, missed 2 weeks (`scheduled_date = Tue 2026-05-12`, completed `Thu 2026-05-28`, `floor = May 28`) → **`Fri 2026-05-29`** (zero multi-click catch-up!).
- *Leap-year zero drift:* Yearly on `Feb 29` (`anchor_date = 2028-02-29`, `interval = 1`): `2028-02-29` → `2029-02-28` → `2030-02-28` → `2031-02-28` → `2032-02-29`.
- *Note on pulling a fixed-schedule date earlier:* Because lattice advancement finds the earliest lattice date `> max(scheduled_date, action_date)`, manually rescheduling `May 20` earlier to `May 15` and completing on `May 15` will land on `May 20`. UI copy advises clearly: *"Doing a fixed-schedule chore early? Mark it done directly without moving its due date so it advances to the next cycle."*

#### 2. Public Pure Functions (`src/domain/recurrence.ts`)

1. **`computeInitialRecurrenceDate(draft: RecurrenceRuleDraft, today: IsoDate): Result<IsoDate, DomainError>`**
   - Accepts a schedule draft (`RecurrenceRule` with `anchor_date` omitted/ignored) so initial date selection is strictly non-circular:
     - `after_completion` or `fixed_calendar` (`unit === "day"`): returns `ok(today)`.
     - `fixed_calendar` (`unit === "week"`): returns earliest date `d >= today` within `[today, today + 6d]` whose ISO weekday is in `draft.weekdays`.
     - `fixed_calendar` (`unit === "month"`): computes `clampDay(year(today), month(today), draft.day_of_month)`; if `>= today`, returns it, else `clampDay(nextMonth, draft.day_of_month)`.
     - `fixed_calendar` (`unit === "year"`): computes `clampDay(year(today), draft.month, draft.day_of_month)`; if `>= today`, returns it, else `clampDay(year(today) + 1, draft.month, draft.day_of_month)`.
2. **`computeResumeRecurrenceDate(rule: RecurrenceRule, today: IsoDate): Result<IsoDate, DomainError>`**
   - `after_completion`: returns `ok(today)` (ready now after a pause—never silently skips a full interval).
   - `fixed_calendar`: returns `nextFixedCalendarLatticeDate(rule, today, /* strict */ false)` (earliest lattice date `>= today` aligned to `anchor_date`).
3. **`computeNextRecurrenceDate(rule: RecurrenceRule, input: NextRecurrenceInput): Result<IsoDate, DomainError>`**
   ```ts
   export interface NextRecurrenceInput {
     readonly scheduled_date: IsoDate | null;
     readonly action_date: IsoDate; // completed_on (for complete) or today (for skip)
     readonly action: "complete" | "skip";
   }
   ```
   - **`after_completion`:**
     - `action === "complete"`: anchor = `action_date`; advance by `+rule.interval` of `rule.unit` (`addIsoDays`, `addIsoDays(interval * 7)`, `addIsoMonthsClamped`, `addIsoYearsClamped`).
     - `action === "skip"`: anchor = `scheduled_date !== null ? maxIsoDate(scheduled_date, action_date) : action_date`; advance by `+rule.interval` of `rule.unit`.
   - **`fixed_calendar` (`complete` and `skip`):**
     - `floor = scheduled_date !== null ? maxIsoDate(scheduled_date, action_date) : action_date`.
     - Return `nextFixedCalendarLatticeDate(rule, floor, /* strict */ true)` (earliest lattice date strictly `> floor`).
4. **`formatRecurrenceSummary(rule: RecurrenceRule): string`**
   - Pure human-readable English formatter:
     - `after_completion`: `"Daily after done"`, `"Weekly after done"`, `"Monthly after done"`, `"Yearly after done"`, `"Every 3 months after done"`, `"Every 14 days after done"`, etc.
     - `fixed_calendar`: `"Every day"`, `"Every 10 days"`, `"Weekly on Sat"`, `"Weekly on Tue & Fri"`, `"Every 2 weeks on Sat"`, `"Monthly on the 1st"`, `"Every 3 months on the 15th"`, `"Yearly on Oct 15"`, `"Every 2 years on Apr 1"`.

### 2.5 Completion History, Cycle Mutations & Mistake Recovery

Extend `SystemTimelineEvent` in `src/domain/types.ts`:

```ts
  | {
      readonly type: "occurrence_completed";
      readonly completed_on: IsoDate;
      readonly previous_scheduled_date: IsoDate | null;
      readonly next_scheduled_date: IsoDate;
      readonly previous_ball_in_court?: TaskBallInCourt;       // recorded on write (defaults "me"); enables lossless Undo last cycle
      readonly previous_follow_up_date?: IsoDate | null;       // recorded on write (defaults null); enables lossless Undo last cycle
      readonly note?: string; // optional trimmed non-empty summary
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
```

New pure mutations in `src/domain/mutations/recurrence.ts` (exported via `src/domain/index.ts`):

```ts
export interface CompleteRecurringOccurrenceOptions {
  readonly today: IsoDate;
  readonly completed_on?: IsoDate; // defaults to today; valid IsoDate and <= today
  readonly note?: string;          // optional trimmed note; empty/whitespace omitted
}

export interface SkipRecurringOccurrenceOptions {
  readonly today: IsoDate;
  readonly note?: string;
}

export interface RecurringCycleOutput {
  readonly graph: CasaOpsGraph;
  readonly task: Task;
  readonly action_date: IsoDate;
  readonly previous_scheduled_date: IsoDate | null;
  readonly next_scheduled_date: IsoDate;
  readonly timeline_entry_id: EntityId;
}

export interface CreateRecurringWithInitialCompletionInput extends CreateTaskInput {
  readonly recurrence: RecurrenceRule; // required non-null
  readonly today: IsoDate;
  readonly completed_on?: IsoDate;     // defaults to today; <= today
  readonly completion_note?: string;
  readonly space_ids?: readonly EntityId[];
  readonly fixture_ids?: readonly EntityId[];
  readonly bundle_ids?: readonly EntityId[];
  readonly contact_ids?: readonly EntityId[];
  readonly depends_on_ids?: readonly EntityId[];
}

export interface RevertOccurrenceOutput {
  readonly graph: CasaOpsGraph;
  readonly task: Task;
  readonly removed_entry_id: EntityId;
  readonly restored_scheduled_date: boolean; // true iff task.scheduled_date was reverted to previous_scheduled_date
}

export function completeRecurringOccurrence(
  graph: CasaOpsGraph,
  taskId: EntityId,
  options: CompleteRecurringOccurrenceOptions,
  ctx: MutationContext,
): Result<RecurringCycleOutput, DomainError>;

export function skipRecurringOccurrence(
  graph: CasaOpsGraph,
  taskId: EntityId,
  options: SkipRecurringOccurrenceOptions,
  ctx: MutationContext,
): Result<RecurringCycleOutput, DomainError>;

export function createRecurringTaskWithInitialCompletion(
  graph: CasaOpsGraph,
  input: CreateRecurringWithInitialCompletionInput,
  ctx: MutationContext,
): Result<RecurringCycleOutput, DomainError>;

export function updateRecurringOccurrenceNote(
  graph: CasaOpsGraph,
  taskId: EntityId,
  entryId: EntityId,
  note: string | null,
  ctx: MutationContext,
): Result<GraphMutationOutput, DomainError>;

export function revertLatestRecurringOccurrence(
  graph: CasaOpsGraph,
  taskId: EntityId,
  ctx: MutationContext,
): Result<RevertOccurrenceOutput, DomainError>;
```

**Mutation Preconditions & Semantics:**
1. **`completeRecurringOccurrence` & `skipRecurringOccurrence`:**
   - Require `taskId` exists (`ENTITY_NOT_FOUND`), `task.recurrence !== null` (`INVALID_FIELD`), and `task.status ∈ {"todo", "in_progress"}` (`INVALID_STATUS_TRANSITION`).
   - **Blocking guard:** Compute `is_blocked` at `options.today`; if `is_blocked === true`, reject with `BLOCKED_BY_DEPENDENCY`.
   - **`completed_on` validation (complete only):** Defaults to `options.today`; must pass `validateIsoDate` and satisfy `completed_on <= options.today` (`INVALID_DATE`).
   - Compute `next_scheduled_date` via `computeNextRecurrenceDate(task.recurrence, { scheduled_date: task.scheduled_date, action_date, action })`.
   - Update `Task` in place: `status: "todo"`, `ball_in_court: "me"`, `follow_up_date: null`, `scheduled_date: next_scheduled_date`, `updated_at: ctx.now`. Preserves all persistent links (`IN_SPACE`, `TARGETS`, `HAS_CONTACT`, `IN_BUNDLE`, `DEPENDS_ON`), `description`, `reference_specs`, `priority`, `execution_type`, and `recurrence`.
   - Append `occurrence_completed` or `occurrence_skipped` `TimelineEntry` using `ctx.nextId()` and `ctx.now`.
2. **`createRecurringTaskWithInitialCompletion` (Atomic `"Already done today?"` Quick Capture):**
   - Creates the recurring `Task`, attaches optional `IN_SPACE` / `TARGETS` / `IN_BUNDLE` / `HAS_CONTACT` / `DEPENDS_ON` edges, validates the graph, and logs the initial `occurrence_completed` (advancing `scheduled_date` directly to `next_scheduled_date`) in **one atomic graph transition**—undoable with a single `[Undo]`. Rejects with `BLOCKED_BY_DEPENDENCY` if any supplied `depends_on_ids` is unresolved.
3. **`updateRecurringOccurrenceNote` (Post-completion annotation / correction):**
   - Validates `taskId` exists and `entryId` belongs to `taskId` with `event.type ∈ {"occurrence_completed", "occurrence_skipped"}`.
   - Trims `note`; empty/null removes the optional `note` field. Works even if the task was later paused, retired, or converted to one-time!
4. **`revertLatestRecurringOccurrence` (Post-toast mistake recovery):**
   - Identifies the **most recent** `occurrence_completed` or `occurrence_skipped` entry for `taskId` (by timeline order / `created_at`). Rejects with `ENTITY_NOT_FOUND` if none exist.
   - Removes **only** that latest entry (never mid-history entries).
   - If `task.recurrence !== null && task.status !== "canceled" && task.scheduled_date === entry.event.next_scheduled_date`: restores `task.scheduled_date = entry.event.previous_scheduled_date` and sets `restored_scheduled_date: true`; additionally, if `task.ball_in_court === "me" && task.follow_up_date === null` (untouched since the cycle reset), restores `task.ball_in_court = entry.event.previous_ball_in_court ?? "me"` and `task.follow_up_date = entry.event.previous_follow_up_date ?? null` so vendor waiting/check-in state is recovered without clobbering any new outreach started afterward!
   - Otherwise (user edited `scheduled_date`, changed the recurrence rule, retired, or converted to one-time since): removes the erroneous entry while keeping `task.scheduled_date`, `ball_in_court`, and `follow_up_date` intact (`restored_scheduled_date: false`) so later manual edits are never clobbered.

### 2.6 Derived State, Queues, Rollups, Calendar, Search & Blueprint Integration

#### 1. `DerivedTaskState` Extensions (`src/domain/types.ts`)
```ts
export type RecurringUrgency =
  | "needs_schedule" // Active unblocked recurring task with scheduled_date === null (e.g., just unblocked from renovation)
  | "overdue"        // Active unblocked recurring task with scheduled_date < today
  | "due_today"      // Active unblocked recurring task with scheduled_date === today
  | "coming_up"      // Active unblocked recurring task with today < scheduled_date <= addIsoDays(today, 7)
  | "far_future";    // Active unblocked recurring task with scheduled_date > addIsoDays(today, 7)

export interface DerivedTaskState extends DerivedBlockableBase {
  // ...existing fields...
  readonly is_recurring: boolean;
  readonly is_within_recurring_lead_window: boolean; // true iff is_recurring && status ∈ {"todo", "in_progress"} && !is_blocked && (scheduled_date === null || scheduled_date <= addIsoDays(today, 7))
  readonly recurring_urgency: RecurringUrgency | null; // null whenever !is_recurring || status ∈ {"deferred", "canceled"} || is_blocked
  readonly last_completed_on: IsoDate | null;         // latest occurrence_completed.completed_on from graph.timeline (computed even after converting to one-time!)
  readonly occurrence_completion_count: number;       // total occurrence_completed events for this task (computed even after converting to one-time!)
  readonly has_occurrence_history: boolean;           // true iff >= 1 occurrence_completed or occurrence_skipped timeline entry exists
}
```
*(Constant `export const RECURRING_LEAD_WINDOW_DAYS = 7 as const;` exported from `src/domain/recurrence.ts`.)*

**Priority Isolation Rule (`src/domain/derive/core.ts`):**
- When computing `effective_priority` propagation (Pass 1 / Pass 2), recurring `Task`s (`task.recurrence !== null`) do **not** contribute urgency upstream across their outgoing `DEPENDS_ON` edges. Their `effective_priority` is always `task.priority` (`is_priority_inherited: false`).

#### 2. `OperationalQueues` & Lead-Window Partitioning (`src/domain/derive/queues.ts`)
Extend `OperationalQueues`:
```ts
export interface OperationalQueues {
  // ...existing queues...
  readonly upcoming_routines: readonly EntityId[]; // Active, unblocked, My Turn, status === "todo" recurring tasks with scheduled_date > addIsoDays(today, 7)
}
```
Exact routing for an unresolved `Task` with `recurrence !== null`:
- `status === "deferred"` → **`deferred`** (`Blocked & Parked → Deferred`).
- `is_blocked === true` → **`blocked`** (`Blocked & Parked → Blocked`).
- `ball_in_court === "external"` → **`waiting_on_third_parties`** (`Focus → Waiting`, regardless of `scheduled_date`, so vendor outreach starting 2+ weeks early surfaces immediately!).
- `ball_in_court === "me"` and unblocked:
  - If `status === "in_progress"` OR `scheduled_date === null` (`needs_schedule`) OR `scheduled_date <= addIsoDays(today, 7)` → **`actionable_now`** (`Focus → Do Now`):
    - `scheduled_date === null` or `scheduled_date <= today` appears in the main `Do Now` list.
    - `today < scheduled_date <= addIsoDays(today, 7)` (or `status === "in_progress"` with future `scheduled_date`) appears in `Do Now`'s quiet **`Scheduled Ahead`** bottom band.
  - Else (`status === "todo"` and `scheduled_date > addIsoDays(today, 7)`) → **`upcoming_routines`** (sorted by `scheduled_date` ascending, then `priority`, then title/id).

#### 3. Required `SpaceRollup` & `BundleRollup` Maintenance Counters (`src/domain/derive/rollups.ts`)
- **Exclude recurring tasks (`task.recurrence !== null`)** from `done`, `active`, `deferred`, `canceled`, and `has_active_or_done` in both `SpaceRollup` and `BundleRollup`.
- Require three maintenance counters on **both** `SpaceRollup` and `BundleRollup`:
  ```ts
  readonly recurring_total: number;         // Distinct non-canceled recurring tasks linked to Space subtree (IN_SPACE or TARGETS -> Fixture in subtree) / Bundle
  readonly recurring_due_count: number;     // Distinct active, unblocked, non-deferred recurring tasks with scheduled_date === null (needs_schedule) OR scheduled_date <= today
  readonly recurring_overdue_count: number; // Subset of recurring_due_count strictly with scheduled_date < today (never counts needs_schedule; drives overdue vs calm due tone)
  ```
- **Deduplication rule:** If a recurring task has both `IN_SPACE → Kitchen` and `TARGETS → Fridge` (where `Fridge.space_id === Kitchen`), it is counted **once** in `Kitchen` and **once** in `Whole House`.

#### 4. Pure `Routines` View Model (`buildRoutinesViewModel` in `src/domain/recurrence.ts`)
```ts
export type RoutinesSortMode = "next_due" | "recently_done";

export interface RoutinesFilters {
  readonly query?: string; // case-insensitive match on title, description, reference_specs (label & value), Space/Fixture/Contact/Bundle titles, and occurrence event notes
  readonly space_id?: EntityId | null;
  readonly fixture_id?: EntityId | null;
  readonly bundle_id?: EntityId | null;
  readonly contact_id?: EntityId | null;
  readonly schedule_type?: "all" | "after_completion" | "fixed_calendar";
  readonly sort?: RoutinesSortMode;   // default "next_due"; "recently_done" orders by last_completed_on descending (nulls last) for fast catch-up scanning
  readonly include_retired?: boolean; // default false
}

export interface RoutineRow {
  readonly task_id: EntityId;
  readonly title: string;
  readonly status: TaskStatus;
  readonly priority: Priority;
  readonly execution_type: ExecutionType | null;
  readonly ball_in_court: TaskBallInCourt;
  readonly recurrence: RecurrenceRule;
  readonly schedule_summary: string;
  readonly scheduled_date: IsoDate | null;
  readonly follow_up_date: IsoDate | null;
  readonly is_follow_up_overdue: boolean; // follow_up_date !== null && follow_up_date <= today && status ∈ {"todo", "in_progress"} && !is_blocked
  readonly is_blocked: boolean;
  readonly primary_blocker_title: string | null;
  readonly primary_blocker_id: EntityId | null;
  readonly resolved_prerequisite_titles: readonly string[]; // Titles of resolved outgoing DEPENDS_ON targets (supports "Ready — <Prereq> finished" on needs_schedule rows)
  readonly recurring_urgency: RecurringUrgency | null; // null whenever status ∈ {"deferred", "canceled"} || is_blocked (matches DerivedTaskState.recurring_urgency)
  readonly days_until_due: number | null; // negative when overdue, 0 when today, >0 when upcoming, null if dateless
  readonly last_completed_on: IsoDate | null;
  readonly occurrence_completion_count: number;
  readonly space_ids: readonly EntityId[];     // Direct IN_SPACE + inherited from TARGETS Fixtures (deduplicated)
  readonly fixture_ids: readonly EntityId[];   // Direct TARGETS Fixtures
  readonly bundle_ids: readonly EntityId[];    // Direct IN_BUNDLE Bundles
  readonly contact_ids: readonly EntityId[];   // Direct HAS_CONTACT Contacts
}

export interface RoutinesViewModel {
  readonly today: IsoDate;
  readonly due_and_needs_schedule: readonly RoutineRow[]; // Active, unblocked with scheduled_date === null OR scheduled_date <= today (needs_schedule + oldest overdue first, or recently_done)
  readonly coming_up: readonly RoutineRow[];              // Active, unblocked with scheduled_date > today (soonest first, or recently_done)
  readonly waiting_on_renovation: readonly RoutineRow[];  // Active, blocked (is_blocked === true)
  readonly paused: readonly RoutineRow[];                 // status === "deferred"
  readonly retired: readonly RoutineRow[];                // status === "canceled" (populated when include_retired === true OR when query is non-empty so retired notes & specs stay searchable!)
  readonly total_unfiltered_count: number;                // Active + blocked + paused + retired (drives empty-state vs filtered-empty)
  readonly total_unfiltered_active_count: number;         // Active + blocked + paused
}
```
*Search note:* When `filters.query` is non-empty, `buildRoutinesViewModel` also searches `retired` routines—matching `title`, `description`, `reference_specs` (`label` and `value`), linked entity names, and `occurrence_completed` / `occurrence_skipped` `event.note` text—and surfaces matching retired rows in a clearly labeled **`Retired (matches search)`** group even if `Show retired` wasn't toggled on first! To keep text search DRY and pure, extract a shared pure helper `matchesTaskSearchQuery` in `src/domain/derive/filterMatching.ts` (indexing `title`, `description`, `reference_specs` `label`/`value`, linked entity names, and occurrence `event.note`) consumed by both `buildRoutinesViewModel` and `Explore → Tasks` (`src/ui/explore/TaskExplorerView.tsx`).

#### 5. `Calendar` & `Reminders` Integration (`src/domain/calendar.ts`, `src/domain/reminders.ts`)
- **Active recurring tasks:** Project onto `Calendar` and `evaluateReminders` via `Task.scheduled_date` and `Task.follow_up_date`.
- **Blocked-routine overdue suppression (critical invariant):**
  - If a recurring `Task` has `is_blocked === true` (waiting on a renovation `Deliverable` or `Gate`), its `scheduled_date` **never** enters `Calendar.overdue` and **never** fires `evaluateReminders` (`overdue`, `today`, or `tomorrow`)—preventing false overdue alarms before renovation finishes! (If a blocked routine carries a future/in-window `scheduled_date`, it still appears calmly inside its day column with standard `blocked_context` / date-clash info.)
- **Extend `CalendarCard` (`src/domain/calendar.ts`):**
  - `readonly is_recurring: boolean;`
  - `readonly schedule_summary: string | null;`
  - `readonly is_recurring_occurrence: boolean;` (`true` only for historical completed-occurrence cards projected when `include_completed === true`)
- **`Show completed` (`filters.include_completed === true`):**
  - Scan `graph.timeline` for `occurrence_completed` events whose `task` exists in `graph.tasks` (whether still recurring, paused, retired, or converted to one-time) and whose `completed_on` falls in `[window_start, window_end]`.
  - Coalesce same-entity same-day completions into one muted completed card (`card_id: "${entity_id}:completed:${completed_on}"`, `is_completed: true`, `is_recurring_occurrence: true`, `conflict: null`, `blocked_context: null`, `is_overdue: false`).
  - Obeys all active Calendar filters (`space_id` including inherited `Fixture.space_id`, `bundle_id`, `contact_id`, `priority`, `kind === "all" || kind === "scheduled"`) and **never** enters `overdue`, `further_ahead`, `total_conflict_count`, or `evaluateReminders`.
- **Calendar `space_id` filter:** Matches tasks via inherited `TARGETS → Fixture.space_id` automatically.

#### 6. Blueprint Map Integration (`src/domain/blueprint/`)
- **Uniform `TARGETS` `entity_id` contract across mutations & Blueprint linking:**
  - Migrate `addTargets(graph, entityId, fixtureId)` and `removeTargets(graph, entityId, fixtureId)` (`src/domain/mutations/edges.ts`), `MapLinkResolution` (`{ action: "add_targets", entity_id, fixture_id }` for both `Deliverable` and recurring `Task`), and `applyMapLink` (`{ kind: "targets", entity_id, fixture_id }` in `src/domain/blueprint/link.ts`) from `deliverable_id` to `entity_id`.
- **`resolveMapLink` (`src/domain/blueprint/link.ts`):**
  - Linking a **recurring `Task`** (`task.recurrence !== null`) to a confirmed Component region bound to `Fixture F`:
    - If `TARGETS(task.id, F.id)` exists → `{ action: "noop", reason: "already_linked" }`.
    - Else → `{ action: "add_targets", entity_id: task.id, fixture_id: F.id }` (direct fixture anchoring without prompting to create a `Deliverable`).
  - Non-recurring tasks keep the existing `Deliverable`-first map-linking workflow.
- **`getEntityRegions` (`src/domain/blueprint/queries.ts`):**
  - For a `Task`, also collect `fixtureIds` from direct `TARGETS` edges where `edge.entity_id === taskId`, so tapping **"Show on Map"** on a recurring task highlights its `Fixture` component region directly.
- **Component Region Badges (`src/domain/blueprint/queries.ts`):**
  - Require `recurring_total`, `recurring_due_count`, and `recurring_overdue_count` on component region rollups so due/overdue maintenance surfaces calmly on the Blueprint Map without inflating open renovation deliverable counts.

### 2.7 Schema Versioning & Migration (`v3 → v4`)

- **Version increment:** Bump `SCHEMA_VERSION` in `src/domain/snapshot.ts` from **`3` → `4`**.
- **Idempotent migration (`src/domain/snapshotMigration.ts`, `migrateV3ToV4`):**
  1. For every task record in `payload.tasks`: if `recurrence === undefined`, set `recurrence: null`; preserve any existing valid `recurrence` unchanged.
  2. For every edge in `payload.edges.targets`: if `entity_id === undefined && typeof deliverable_id === "string"`, rewrite `{ deliverable_id, fixture_id }` → `{ entity_id: deliverable_id, fixture_id }`; preserve already-migrated `{ entity_id, fixture_id }` edges unchanged.
  3. Re-running migration on a `v4` payload is a strict no-op.
- **Seed normalization (`src/domain/seedNormalization.ts`):**
  - Add `"recurrence"` to the `tasks` allowlist (optional, defaults to `null`), validating `anchor_date` on `fixed_calendar` rules and normalizing canonical weekday order (`mon..sun`).
  - Update `edges.targets` allowlist to `["entity_id", "fixture_id"]`.
  - Add exact `SYSTEM_EVENT_ALLOWLISTS` entries in `src/domain/seedNormalization.ts` so strict `copyAllowedFields` normalization preserves all occurrence recovery fields without `UNKNOWN_FIELD` stripping:
    - `occurrence_completed`: `["type", "completed_on", "previous_scheduled_date", "next_scheduled_date", "previous_ball_in_court", "previous_follow_up_date", "note"]`
    - `occurrence_skipped`: `["type", "skipped_on", "previous_scheduled_date", "next_scheduled_date", "previous_ball_in_court", "previous_follow_up_date", "note"]`
- **Cloud Sync (`#15`, `src/domain/syncState.ts`):**
  - `computeGraphDiffSummary` automatically compares serialized `tasks` (including `recurrence`) and `edges.targets` (`entity_id`, `fixture_id`).
  - Older `v3` clients cleanly report `UNSUPPORTED_REMOTE_SCHEMA` when encountering a `v4` remote household.

---

## 3. Navigation, Routing & `Routines` Overview (`src/ui/`)

### 3.1 Preserving the 3-Pillar Navigation Cap & Clear Mental Model

Top-level navigation stays strictly at **3 pillars + `+ Capture`**: `Focus`, `Explore`, `Graph` (`docs/ux-views.md` §2).

Inside **`Focus`**, extend the top-level segmented mode switcher from `Queues | Calendar` to **`Queues | Calendar | Routines`**:
- **`Queues`** *(default — your daily morning check)*: Actionable renovation work + repeating upkeep due today, overdue, or coming up within 7 days (plus `Waiting` and `Blocked & Parked`).
- **`Calendar`** *(your 7-day schedule)*: Day-by-day strip of visits, check-ins, holds, and repeating due dates — carries the single calm overdue/clash/today alert badge.
- **`Routines`** *(your long-term upkeep directory — intentionally **badge-free**)*: Calm overview of all repeating home upkeep across weeks, months, and seasons. Omitting a tab badge prevents double-urgency alerts and keeps all 3 tabs uncrowded on `360px` mobile. A 1-line subtitle at the top of `Routines` states clearly: *"All repeating upkeep — due and upcoming items also appear in Do Now and Calendar."*

### 3.2 Hash Routes (`src/ui/routing/hashRouter.ts`)

- `#/focus/do-now`, `#/focus/waiting`, `#/focus/blocked`, `#/focus/calendar` — unchanged.
- `#/focus/routines` — `Focus` in `Routines` mode (`FocusMode = "queues" | "calendar" | "routines"`).
- `#/focus/routines?inspect=<entityId>` — opens `EntityInspectionDrawer` over `Routines` with standard back-stack navigation.
- Switching from `Routines` back to `Queues` restores the user's last visited `Focus` segment (`do-now`, `waiting`, or `blocked`).

### 3.3 `Routines` View Layout (`src/ui/routines/`)

```mermaid
flowchart TD
  HEADER["Focus Header: Queues | Calendar (badge) | Routines (no badge)"] --> SUB["Subtitle: All repeating upkeep — due and upcoming items also appear in Do Now and Calendar."]
  SUB --> BAR["Compact Bar: Search (titles, specs & notes) · Filters & Sort (Space · Fixture · Bundle · Contact · Schedule type · Sort) + [+ New Routine]"]
  BAR --> DUE["Section 1: Due & Overdue / Needs Schedule (expanded when > 0; 1-tap Mark done / Set due date + Reschedule)"]
  DUE --> UPCOMING["Section 2: Coming Up (chronological or Recently done sort; 1-tap Mark done + Reschedule)"]
  UPCOMING --> WAITING["Section 3: Waiting on Renovation (conditional; blocked by Deliverable/Gate with blocker link)"]
  WAITING --> PAUSED["Section 4: Paused (N) & Retired (N) (collapsible with explicit counts; shared Resume / Reopen catch-up helper)"]
```

#### Row Anatomy (`RoutineRow`)
Each row is clickable (opens `Task` Detail in `EntityInspectionDrawer`) and stays calm and scannable on `360px` mobile:
- **Line 1 (Status & Priority):**
  - Due/Status pill: `Needs due date` (`nudge`), `Overdue 3d` (`overdue`), `Due today` (`calendar`), `In 4 days` / `Aug 10` (`neutral`), `effective_priority` badge (`P0`–`P3`), and—when `ball_in_court === "external"`—a clear **`Waiting`** chip plus **`Check-in <date>`** (highlighted `overdue` when `is_follow_up_overdue === true`).
- **Line 2 (Title):** Task title (inner-span safe truncation / 2-line clamp with `title` tooltip).
- **Line 3 (Schedule, Anchor & History Context):**
  - Schedule pill with subtle repeat icon (e.g., `Every 3 mo after done` or `Yearly on Oct 15`)
  - Linked `Fixture` pill(s) (e.g., `Fridge`), `Space` chip (e.g., `Kitchen`), and/or `Bundle` chip (e.g., `Spring Yard Service`)
  - On `needs_schedule` rows with resolved prerequisites: calm context cue `"Ready — <Prereq> finished"` (plus `· +K more` when > 1)
  - Last done cue when history exists (e.g., `Last done Feb 12`)
- **Inline Actions:**
  - **Needs due date (unblocked dateless routine):** Primary **`Set due date`** (1-tap `Start <computeInitialRecurrenceDate>` or custom picker) + Secondary **`Mark done`**.
  - **Due & Overdue / Coming Up (unblocked):** Primary **`Mark done`** (1-tap logs today, advances `scheduled_date`, shows toast `"Marked done · Next due <date> · [Add note] · [Undo]"`), Secondary **`Reschedule`** (opens shared inline Reschedule popover/sheet with `Skip cycle` & `Pause routine`).
  - **Waiting on Renovation (blocked):** Blocker chip (`"Waiting on Install Rain Gutter"`, clickable to inspect blocker) + **`Reschedule`** only (with `Skip cycle` disabled and reason `"Waiting on <blocker>"`; `Mark done` omitted while blocked).
  - **Paused (`deferred`, header shows `Paused (N)`):** **`Resume`** button opening the shared Resume Catch-Up helper (§4.3) when preserved `scheduled_date` is `< today` or `null`.
  - **Retired (`canceled`, header shows `Retired (N)`):** Shown when **`Show retired`** is toggled on OR when text search matches a retired routine, its `reference_specs`, or its past completion notes; offers **`Reopen`** (opening the shared Resume Catch-Up helper).

#### Empty States
- **Empty Household Routines (`total_unfiltered_count === 0`):**
  - Calm onboarding card: *"Keep your home running smoothly after renovation — set up repeating chores for filters, gutters, yard care, or appliances."*
  - Primary CTA: **`+ New Routine`**.
  - **Optional Quick-Start Suggestions** (3 synthetic 1-tap starter chips opening Quick Capture pre-filled—never mutating silently):
    1. `Replace HVAC Filter` (`Every 3 months after done`, `diy`, `P2`)
    2. `Clean Rain Gutters` (`Yearly on Oct 15`, `vendor`, `P2`)
    3. `Test Smoke Detectors` (`Every 6 months after done`, `diy`, `P1`)
- **Filtered Empty (`total_unfiltered_count > 0`, 0 matches):** Calm *"No routines match your current search or filters"* message with 1-tap **`Clear filters`**.

---

## 4. Integration Across Existing Views

### 4.1 Shared `RecurrencePicker` (`src/ui/components/RecurrencePicker.tsx`)

One shared, calm, mobile-friendly component reused in **Quick Capture** (popover/sheet) and **`Task` Detail** (inline section):
- **Quick Presets (1 tap):**
  - `Off (One-time)`
  - `Weekly (after done)` / `Monthly (after done)` / `Every 3 months (after done)` / `Yearly (fixed date)`
- **Custom Builder:**
  1. **Schedule type (plain homeowner labels — zero jargon):**
     - **`After I finish it`** (`after_completion`) — helper: *"Counts forward from the day you mark it done (best for filters, lawn care, descaling)"*
     - **`On a fixed schedule`** (`fixed_calendar`) — helper: *"Stays anchored to specific calendar days (best for seasonal checks, monthly dates, trash days)"*
  2. **Interval & Unit:** Compact numeric stepper (`Every [N] [Days | Weeks | Months | Years]`).
  3. **Conditional Calendar Anchors (`fixed_calendar` only):**
     - `Weeks`: 7 weekday toggle pills (`Mon`–`Sun`, multi-select, at least 1 required; wraps cleanly into a 4+3 grid on `360px` mobile with `>= 44×44px` tap targets; defaults to weekday of `scheduled_date` or `today`).
     - `Months`: Day-of-month selector (`1`–`31`, defaults to day of `scheduled_date` or `today`) + subtle note when `29–31` is chosen (*"Uses the last day of shorter months"*).
     - `Years`: Month (`Jan`–`Dec`) + Day (`1`–`31`, dynamically clamped to valid days in that month, e.g., Feb `1–29`) + subtle note on `Feb 29` (*"Uses Feb 28 in non-leap years"*).
  4. **Live Plain-Language Preview:** Always displays `formatRecurrenceSummary(draft)` plus next due date preview (e.g., *"Yearly on Oct 15 · First due: Oct 15"*).

### 4.2 Quick Capture (`src/ui/capture/QuickCaptureDrawer.tsx`)

- **Mobile-first chip layout (`360px`):** Keeps the primary Task chip row compact and uncluttered (`Scheduled`, `Repeat`, `Space / Fixture`, `More…` expanding `Check-In`, `Bundle`, `Contact`, `Blocked By`), so `Repeat` and `Fixture` are immediately reachable without horizontal scrolling or cramped tap targets.
- **`Fixture` picker (standalone tasks):** Searchable picker showing `Fixture title · Space title` (e.g., `Fridge · Kitchen`); selecting a `Fixture` automatically shows its inherited room badge without requiring duplicate `IN_SPACE` selection.
- **Smart auto-date freshness (`isScheduledDateCustom`):**
  - When the user enables `Repeat` (or switches schedule rules, e.g., from default `Every 3 months after done` to `Yearly on Oct 15`) and has **not** manually customized the `Scheduled` date, Quick Capture automatically recomputes `Scheduled` via `computeInitialRecurrenceDate(rule, today)` — unless `Blocked By` (`DEPENDS_ON`) has an unresolved item, in which case `Scheduled` stays optional (`"Optional while waiting on renovation"`) so post-renovation routines never default to a premature date!
- **Optional `"Already done today?"` toggle (shown when `Repeat` is active & unblocked):**
  - Compact checkbox/toggle right below the `Repeat` chip: **`Already done today?`**
  - When checked, reveals an optional single-line note input (*"Add note (optional) — tip: save reusable part numbers in Description or Specs"*) and previews *"Logs done today · Next due <next_date>"*.
  - Submitting calls `createRecurringTaskWithInitialCompletion` atomically (single `[Undo]`), solving the on-site *"I just replaced the filter right now"* flow in one screen!
- **Inline mobile-safe blocked-repeat guidance (zero hover-only tooltips):**
  - If Quick Capture was opened pre-linked to a `Deliverable` (`FULFILLS`), `Gate` (`ADVANCES`), or parent `Task` (`PARENT_OF`), `Repeat` is disabled with a compact inline 1-line note visible on mobile & desktop: *"Only regular tasks (not tied to a renovation item or subtasks) can repeat — unlink it or create a separate routine."*
  - Conversely, enabling `Repeat` hides `Fulfills`, `Advances`, and `Parent Task` controls while keeping `Blocked By` (`DEPENDS_ON`), `Space`, `Fixture`, `Contact`, and `Bundle` available.
- **Contextual entry points:** **`+ New Routine`** (`Routines`), **`+ Add Routine`** (`Space`, `Fixture`, or `Bundle` Detail) pre-open Quick Capture as a `Task` with `Repeat` enabled and the originating `Space`/`Fixture`/`Bundle` pre-attached!

### 4.3 `Task` Detail (`src/ui/overlays/EntityInspectionDrawer.tsx`) & Shared Recovery Flows

- **Header & Lifecycle Banner (when `task.recurrence !== null`):**
  - Displays schedule summary pill (`Every 3 months after done`), next due status (`Due May 14` / `Overdue 3d` / `Needs due date`), and history cue (`Last done Feb 12 · 4 times`).
  - **Active & Unblocked:**
    - If `scheduled_date === null` (`needs_schedule`): calm banner naming any resolved prerequisites (e.g., *"Ready — Install Rain Gutter finished. Pick your first due date"*, or *"Pick your first due date"* when none) with 1-tap **`Start <computeInitialRecurrenceDate>`** and custom date picker.
    - If `scheduled_date !== null` and `scheduled_date < today`: normal actions remain available (and `Reschedule` / `Scheduled Date` lets the user shift without logging a skip).
    - Primary CTA: **`Mark done`** — opens a lightweight inline bar inside the drawer (keeping the drawer open on save so the user immediately sees the new history entry and updated next due date!) with:
      - 1-tap **`Confirm for today (<today>)`** *(default)*
      - Optional backdated **`Done on`** date picker (`<= today`)
      - Optional short **Note** input with helper: *"Store reusable part numbers or model specs in Description or Specs."*
      - Live preview: *"Next due: Aug 14"*.
    - Secondary Actions: **`Skip cycle`** (optional note + `[Undo]`), **`Pause routine`** (`deferred`), and overflow **`Retire routine`** (`canceled`) / **`Convert to one-time task`** (`recurrence = null`, preserving Maintenance History and `Fixture` links).
  - **Paused (`status === "deferred"`):**
    - Calm banner: *"Routine paused — hidden from Do Now, Calendar, and reminders."* with **`Resume routine`** CTA.
  - **Retired (`status === "canceled"`):**
    - Calm banner: *"Routine retired — past maintenance history is preserved."* with **`Reopen routine`** CTA.
  - **Blocked (`is_blocked === true`):**
    - Standard **State & Blocking Banner** explaining the renovation `Deliverable`/`Gate` prerequisite; `Mark done` and `Skip cycle` are disabled until prerequisites resolve.
- **Shared `Resume` / `Reopen` Catch-Up Helper (used identically in `Routines`, `Focus → Blocked & Parked → Deferred`, and `Task` Detail):**
  - When resuming a `deferred` routine or reopening a `canceled` routine whose preserved `scheduled_date` is `< today` or `null`, opens a compact 3-option popover/sheet:
    1. **`Set to next due (<computeResumeRecurrenceDate(rule, today)>)`** *(default: `today` for `after_completion`, earliest lattice date `>= today` for `fixed_calendar`)*
    2. **`Keep overdue (<preserved_date>)`** *(shown only when preserved `scheduled_date < today`)*
    3. **`Pick custom date`** (`<input type="date">`)
  - Commits `transitionStatus` + optional `updateTask({ scheduled_date })` together as one `[Undo]`-able step!
- **Details & Metadata Section:**
  - **`Repeat` row:** Opens `RecurrencePicker`. On ineligible one-time tasks (`FULFILLS`, `ADVANCES`, `PARENT_OF`, or incoming `DEPENDS_ON` dependents), shows an **inline mobile-safe explanation with concrete next steps** (never hover-only):
    - `FULFILLS`: *"Tasks linked to a renovation item can't repeat. Unlink the renovation item below or create a separate routine."*
    - `ADVANCES`: *"Tasks advancing an external hold can't repeat. Create a separate routine instead."*
    - `PARENT_OF` (parent or child): *"Tasks with subtasks can't repeat. Move checklist steps into Description or create a separate routine."*
    - Incoming `DEPENDS_ON`: *"Other items are waiting on this task to finish once, so it can't repeat. Create a separate routine instead."*
  - **`Target Fixtures` row** (for standalone tasks): Add/remove `TARGETS → Fixture` links with 1-tap navigation to the `Fixture` or **"Show on Map"**.
  - **`Scheduled Date` row:** Editable to postpone/shift just the current cycle (helper copy for `fixed_calendar`: *"Shifts this cycle only. Doing it early? Use Mark done directly so it advances to the next cycle."*). While active unblocked recurring, `Clear` is disabled with accurate helper copy: *"Active routines need a due date — Skip cycle or Pause instead."*
- **Maintenance History Section (visible whenever `has_occurrence_history === true` — even after converting to one-time or retiring!):**
  - Chronological list of `occurrence_completed` and `occurrence_skipped` entries showing date, badge (`Done` vs `Skipped`), note, and `Scheduled → Next` detail.
  - Every entry offers a subtle **`Edit note`** button (`updateRecurringOccurrenceNote`).
  - The **most recent** entry additionally offers **`Undo last cycle`** (`revertLatestRecurringOccurrence`) for safe mistake recovery long after the `[Undo]` toast has faded—restoring `scheduled_date` (plus `ball_in_court` and `follow_up_date` when untouched since the cycle) and showing a clear confirmation toast noting what was restored.

### 4.4 `Focus → Queues` (`Do Now`, `Waiting`, `Blocked & Parked`) & `Focus → Calendar` Integration

- **Unified 1-Tap Completion Toast Across All List & Calendar Surfaces:**
  - Tapping **`Mark done`** on any unblocked recurring row/card (`Do Now`, `Waiting`, `Calendar`, `Routines`) runs `completeRecurringOccurrence` for `today` and displays:
    - `"Marked done · Next due <date> · [Add note] · [Undo]"` (plus `[View <date>]` on Calendar when `<date>` falls outside the visible week).
  - Tapping **`[Add note]`** opens a tiny 1-field bottom sheet/popover bound to `timeline_entry_id` calling `updateRecurringOccurrenceNote` (with helper *"Tip: Save reusable part specs in Description or Specs"*).
- **`Focus → Do Now`:**
  - Unblocked `My Turn` recurring tasks with `scheduled_date === null` (`needs_schedule`) or `scheduled_date <= today` appear in the main `Do Now` list with repeat pill + **`Set due date`** (when dateless, showing `"Ready — <Prereq> finished"` when applicable) or 1-tap **`Mark done`**.
  - Unblocked `My Turn` recurring tasks due in `1..7` days appear in the quiet **`Scheduled Ahead`** bottom band with repeat pill + 1-tap **`Mark done`**.
  - Far-future `todo` `My Turn` routines (`> today + 7d`) are excluded from `Do Now`; when `upcoming_routines.length > 0`, `Do Now` displays one quiet 1-line footer link: *"5 future routines scheduled later — View in Routines"*.
- **`Focus → Waiting`:**
  - Recurring tasks with `ball_in_court === "external"` display the repeat schedule pill alongside `Check-in` / `Scheduled` chips, and wire **`Mark done`** directly to `completeRecurringOccurrence` (resetting `ball_in_court → "me"`, clearing `follow_up_date`, advancing `scheduled_date`, with `[Add note]` + `[Undo]`).
- **`Focus → Blocked & Parked`:**
  - Blocked recurring tasks appear in `Blocked` with repeat pill + blocker explanation (`Mark done` omitted).
  - Paused (`deferred`) recurring tasks appear in `Deferred` with repeat pill + **`Resume`** wired to the shared Resume Catch-Up helper (§4.3).
- **`Focus → Calendar` (`CalendarView`, `CalendarDayCard`, `CalendarReschedulePopover`):**
  - Recurring `CalendarCard`s display a subtle repeat icon + compact schedule summary.
  - **Strict Check-In vs. Scheduled Card Safety:**
    - **`Check-in`-only recurring card (`kinds === ["follow_up"]`):** Preserves `#18` safety — offers **`Reschedule`** (check-in date + `Clear date` clearing `follow_up_date`) and **`Clear check-in`** ONLY. **Never** shows `Mark done`, `Skip cycle`, or `Pause routine`!
    - **`Scheduled` recurring card (`kinds === ["scheduled"]`):** Offers **`Reschedule`** (presets shift this cycle only; replaces `Clear date` with **`Skip cycle (→ <next>)`** and **`Pause routine`**, both disabled when `is_blocked` with `"Waiting on <blocker>"`) + **`Mark done`** (unblocked only).
    - **Coalesced recurring card (`kinds === ["scheduled", "follow_up"]`):** `Reschedule` keeps `#18`'s target selector (`Scheduled date | Check-in date | Both`); `Skip cycle` & `Pause routine` appear only for `Scheduled date` (disabled when blocked), while `Clear date` appears only for `Check-in date`. To prevent accidentally completing a visit when confirming a same-day check-in, the card's secondary button (**`Actions`** / **`Mark done`**) opens a compact 2-option popover (unblocked only): **`Mark done → <next>`** (completes the cycle and clears today's check-in, with `[Add note]` + `[Undo]`) vs. **`Clear check-in only`** (clears `follow_up_date` while leaving the scheduled visit intact)!
  - Enabling **`Show completed`** displays historical `occurrence_completed` cards on their `completed_on` day with muted styling and `Routine done` badge.

### 4.5 `Explore` (`Tasks`, `Spaces`, `Bundles`), `Fixture` Detail & Blueprint Map Integration

- **`Explore → Tasks` (`TaskExplorerView`):** Add a compact type filter pill (`All | One-Time | Recurring`); text search also matches `reference_specs` (`label` & `value`) and occurrence `event.note` text.
- **`Explore → Spaces` (`SpaceExplorerView`) & `Space` Detail:**
  - Room progress bars (`done / (done + active)`) exclude recurring tasks so completed rooms show `100%` accurately.
  - When `space_rollup.recurring_due_count > 0`, show a calm pill (`"1 maintenance overdue"` with `--color-status-overdue-*` when `recurring_overdue_count > 0`, else `"1 maintenance due"` with `--color-status-calendar-*`, which also covers newly unlocked `needs_schedule` routines).
  - `Space` Detail includes a dedicated **"Recurring Maintenance"** subsection (covering direct `IN_SPACE` and inherited `TARGETS → Fixture` routines, including a collapsible **`Show retired (N)`** toggle hidden when `0` so retired room routines remain browsable after fixture removal) with **`+ Add Routine`**.
- **`Explore → Bundles` (`BundleExplorerView`) & `Bundle` Detail:**
  - Bundle progress bars (`done / (done + active)`) exclude recurring tasks so renovation deliverable counts (e.g., `2/2`) stay accurate.
  - When `bundle_rollup.recurring_total > 0`, display a calm pill on the Bundle card: e.g., `"2 routines"` (neutral), `"2 routines · 1 due"` (`calendar`), or `"2 routines · 1 overdue"` (`overdue` when `recurring_overdue_count > 0`).
  - `Bundle` Detail includes a dedicated **"Recurring Maintenance"** section beside deliverables/one-time tasks (showing each routine's schedule, next due date, waiting check-in, and 1-tap **`Mark done`**) plus **`+ Add Routine`** pre-linking `IN_BUNDLE → bundle`.
- **`Fixture` Detail (`EntityInspectionDrawer`):**
  - Displays both **"Deliverables"** and **"Recurring Maintenance"** sections (showing active/paused routines linked via `TARGETS → fixture`, plus a collapsible **`Show retired (N)`** toggle hidden when `0`), plus **`+ Add Routine`** pre-linking the fixture.
- **Blueprint Map (`BlueprintMapView`):**
  - Component regions bound to a `Fixture` with `recurring_due_count > 0` show a calm maintenance badge (`overdue` vs `due` tone) in the region inspection sheet, and support linking a recurring task directly onto the component region via `TARGETS` without creating an artificial `Deliverable`.

---

## 5. UI & Visual Invariants

Per [`docs/design-system.md`](../design-system.md) §5.1, every visual surface introduced by this spec obeys the following machine-checkable invariants:

- **Tokens & Themes:**
  - Reuses canonical semantic tokens in [`src/ui/styles/tokens.css`](../../src/ui/styles/tokens.css) (`--color-surface*`, `--color-border*`, `--color-ink*`, `--color-accent*`, `--color-status-overdue-*`, `--color-status-nudge-*`, `--color-status-calendar-*`, `--color-status-blocked-*`, `--color-status-ready-*`, `--color-priority-p0..p3-*`).
  - Adds **three** paired light/dark tokens for the calm recurring-schedule pill in `:root` and `@media (prefers-color-scheme: dark)` in `src/ui/styles/tokens.css` (WCAG AA ≥ 4.5:1):
    - `--color-status-routine-bg`, `--color-status-routine-ink`, `--color-status-routine-border`
  - Zero hardcoded `#hex` / `rgb()` / `hsl()` values in any `src/ui/routines/*.module.css` or `RecurrencePicker.module.css`.
- **Elevation & Fixed Chrome:**
  - `Focus` `Queues | Calendar | Routines` switcher, `Routines` subtitle, search/filter bar, section headers, routine rows, and empty-state onboarding card are all **in-flow** (zero new `position: fixed` surfaces).
  - Desktop `RecurrencePicker` popover, `Routines` filter dropdown, `[Add note]` quick popover, and shared `Resume` catch-up popover use `useDismissiblePopover` at `--z-dropdown` (`50`).
  - Mobile `RecurrencePicker` sheet, `Routines` filter sheet, `[Add note]` sheet, and shared `Resume` catch-up sheet use `--z-sheet` (`60`) anchored above `AppShell.bottomNav` (`--z-bottom-nav = 40`) with `--mobile-bottom-clearance` and clearance from `AppShell.fab` (`--z-fab = 45`).
  - Bottom content in `Focus → Routines` preserves `--mobile-bottom-clearance` above `AppShell.bottomNav` and `AppShell.fab` on `360×800` mobile.
- **Responsive Geometry & Stress States (`360×800` mobile & `1280×800` desktop):**
  - The 3-tab `Queues | Calendar | Routines` switcher uses `[role="tablist"]` (`aria-label="Focus views"`) with `align-items: stretch` so all three tabs share equal height (`|h_i - h_j| <= 1px`) even when `Calendar` renders a multi-word badge (`2 overdue` / `1 date clash`) on `360px` mobile (with `Routines` intentionally badge-free), and **zero horizontal overflow**.
  - `RecurrencePicker` weekday toggles (`Mon`–`Sun`) wrap cleanly into a responsive 4+3 grid on `360px` mobile with `>= 44×44px` tap targets and zero overflow.
  - All primary buttons, `Mark done` / `Reschedule` actions, filter triggers, and preset pills meet `--touch-target-min` (`44px`).
  - **Zero document horizontal overflow** (`document.documentElement.scrollWidth <= document.documentElement.clientWidth`) across `360×800` mobile and `1280×800` desktop.
  - Routine titles, fixture names, bundle names, and schedule pills truncate safely via inner `<span>` ellipsis or 2-line clamp (never combining `display: flex` with `text-overflow: ellipsis`), with zero sibling bounding-box overlap.
- **UI Audit Registry (`e2e/ui-audit-scenarios.ts`):**
  - Extend `buildSampleHouseholdGraph` (`src/ui/state/sampleHousehold.ts`) with synthetic recurring maintenance routines:
    1. 1 overdue `after_completion` routine linked via `TARGETS` to a `Fixture` (with ≥ 2 historical `occurrence_completed` timeline entries including a synthetic note),
    2. 1 within-7-day `fixed_calendar` weekly routine linked to a `Space` and a `Bundle`,
    3. 1 far-future (> 7 days) `fixed_calendar` yearly routine (proving it stays out of `Do Now` while visible in `Routines` & `Calendar`),
    4. 1 recurring routine blocked via `DEPENDS_ON` an open renovation `Deliverable` (with `scheduled_date: null`),
    5. 1 paused (`deferred`) routine with a past preserved `scheduled_date`.
  - Register three new scenarios in `UI_AUDIT_SCENARIOS` (audited across `light`/`dark` × `360×800` mobile / `1280×800` desktop + concurrent `PwaUpdateBanner`):
    1. `focus-routines` — `Focus → Routines` populated across Due & Overdue, Coming Up, Waiting on Renovation, and collapsed Paused sections.
    2. `focus-routines-recurrence-picker` — Quick Capture or `Task` Detail with `RecurrencePicker` (fixed-schedule weekly/monthly builder) open.
    3. `task-detail-recurring-history` — `EntityInspectionDrawer` open on a recurring `Task` showing schedule header, `Mark done` / `Skip` actions, targeted `Fixture`, and Maintenance History log with `Edit note` & `Undo last cycle`.

---

## 6. Testing Strategy (TDD — Red → Green → Refactor)

- **Pure Domain (`src/domain/`, Vitest, ≥ 90% coverage):**
  - `validateRecurrenceRule`: valid `after_completion` and `fixed_calendar` (`day`, `week`, `month`, `year` with required `anchor_date`); rejection of invalid intervals, missing/malformed `anchor_date`, empty/duplicate/unsorted weekdays, `day_of_month` `0`/`32`, impossible yearly dates (`Feb 30`, `Apr 31`), unknown fields.
  - Pure O(1) math (`computeInitialRecurrenceDate`, `computeNextRecurrenceDate`, `computeResumeRecurrenceDate`):
    - `after_completion`: early/on-time/late completion, overdue skip landing `> today`, resume returning `today`.
    - `fixed_calendar`: single-cycle postpone across month boundary (`Jan 31 → Feb 2` lands `Feb 28`, next `Mar 31`), biweekly Saturday postpone (`May 2 → Mon May 4` stays `May 16`), multi-weekday early Monday completion (`Tue & Fri` advances to `Fri`), 2-week overdue fast-forward, leap-year `Feb 29` zero drift (`2028 → 2029 → 2032`), resume returning earliest lattice date `>= today`, year-9999 overflow guard.
  - Structural & lifecycle invariants (`validateGraph`, `checkCandidateEdge`, `createTask`, `updateTask`, `transitionStatus`, `addDependsOn`, `addFulfills`, `addAdvances`, `addTargets`, `reparentTask`, `expandDiscovery`, `deleteEntity`):
    - Reject `status: "done"` on recurring tasks; allow `scheduled_date: null` on blocked/paused/unblocked routines cleanly; reject `PARENT_OF`, `FULFILLS`, `ADVANCES`, incoming `DEPENDS_ON`, `expandDiscovery`; allow outgoing `DEPENDS_ON` without upstream `effective_priority` propagation; enforce `TARGETS` (`Deliverable | standalone Task`) mutual exclusion with `FULFILLS`; verify `deleteFixture` materializes `IN_SPACE(taskId, fixture.space_id)` for targeting tasks without duplicating existing space links.
  - Cycle & recovery mutations (`completeRecurringOccurrence`, `skipRecurringOccurrence`, `createRecurringTaskWithInitialCompletion`, `updateRecurringOccurrenceNote`, `revertLatestRecurringOccurrence`):
    - Atomic resets (`status → "todo"`, `ball_in_court → "me"`, `follow_up_date → null`), preserved links/specs, blocking & future-date guards, post-conversion note edits, `revertLatestRecurringOccurrence` restoring `scheduled_date` (plus `ball_in_court` and `follow_up_date` when untouched since the cycle) only when unchanged (`restored_scheduled_date: true` vs `false`).
  - Derived state, rollups, search, Calendar & Blueprint:
    - `OperationalQueues.upcoming_routines` vs `actionable_now` (`needs_schedule`, `<= today + 7d`, `in_progress`) vs `waiting_on_third_parties` vs `blocked` vs `deferred`.
    - `SpaceRollup`, `BundleRollup`, and Blueprint regions exclude recurring tasks from renovation counts and compute deduplicated `recurring_total`, `recurring_due_count` (including active unblocked `needs_schedule` routines), and `recurring_overdue_count` (strictly `scheduled_date < today`), including `TARGETS → Fixture.space_id`.
    - Blocked routines suppressed from `Calendar.overdue` & `evaluateReminders`; `include_completed` projects `occurrence_completed` cards; `buildRoutinesViewModel` (with `sort: "next_due" | "recently_done"`, `resolved_prerequisite_titles`) & `filterMatching` search `reference_specs` (`label`/`value`) and occurrence `event.note` (including retired routines); `resolveMapLink` links recurring tasks directly to Component `Fixture` regions.
  - Schema `v3 → v4` migration & `seedNormalization`: idempotency, `Task.recurrence` default `null`, `TargetsEdge` `deliverable_id → entity_id` migration, strict allowlists.
- **UI Components & Integration (`src/ui/`, React Testing Library):**
  - `Queues | Calendar | Routines` switcher (badge-free `Routines`) + `#/focus/routines` routing + last-segment restoration.
  - `RoutinesView` sections (`Due & Overdue / Needs Schedule` with resolved-prerequisite caption, `Coming Up`, `Waiting on Renovation`, `Paused (N)` / `Retired (N)` counts), search (including `reference_specs` and retired notes), `Sort: Next due | Recently done`, `Bundle` & `Schedule type` filters, `Waiting · Check-in` pills, 1-tap `Mark done` + `[Add note]` + `[Undo]`, empty-state Quick-Start chips.
  - `RecurrencePicker` presets, 4+3 mobile weekday grid, non-circular `anchor_date` init & untouched-date auto-recomputation, Quick Capture `"Already done today?"` atomic create + `Fixture` chip + inline mobile-safe blocked-repeat explanations.
  - `Task` Detail `Mark done` inline bar (keeps drawer open, backdated date + note + specs tip), `Skip cycle`, `Pause`, `Retire`, `Reopen`, `Convert to one-time`, persistent Maintenance History with `Edit note` & `Undo last cycle`, and shared `Resume` catch-up across `Routines`, `Deferred`, and `Task` Detail.
  - Calendar Check-in vs. Scheduled card safety (`Check-in`-only cards never show `Mark done`/`Skip`/`Pause`; coalesced `Scheduled · Check-in` cards open 2-option popover `Mark done → <next>` vs `Clear check-in only`; `Skip` disabled when blocked); `Focus → Waiting` recurring `Mark done`; `Explore → Bundles` & `Bundle` Detail recurring sections; `Explore → Spaces` & `Fixture` maintenance cues + collapsible `Show retired (N)`; `Explore → Tasks` filter & `reference_specs`/note search.
- **Real-Browser E2E (`e2e/`, Playwright + `@axe-core/playwright`):**
  - `focus-routines`, `focus-routines-recurrence-picker`, and `task-detail-recurring-history` across `light`/`dark` × `360×800`/`1280×800` + concurrent `PwaUpdateBanner` (zero axe contrast violations, equal heights across all 3 `Focus` tabs on `360px`, zero document horizontal overflow, ≥ `44px` touch targets).
  - End-to-end flow: create a recurring routine targeting a `Fixture` with `"Already done today?"` + note → verify `Space` renovation progress bar is unchanged, Maintenance History displays the note, next due date lands accurately in `Routines` & `Calendar`, `Show completed` displays today's completion, and state persists across reload.

---

## 7. Acceptance Criteria

1. **AC-1 (Single Rolling `Task` & Phase-Safe O(1) Schedule Math):** `Task` supports optional `recurrence: RecurrenceRule | null` covering `after_completion` (`day | week | month | year`) and `fixed_calendar` (`day`, multi-weekday `week`, `month` `1–31`, `year` valid month+day) with required `anchor_date` on `fixed_calendar` rules (initialized non-circularly from `scheduled_date` or `computeInitialRecurrenceDate(draft, today)`) so single-cycle `scheduled_date` shifts never drift phase or skip cycles, month-end/leap-year clamping never drifts, and all next/initial/resume date math runs in pure O(1) with zero external libraries.
2. **AC-2 (Standalone Sink, Priority Isolation & Blocked Routine Safety):** Recurring tasks forbid `PARENT_OF` (parent or children), `FULFILLS`, `ADVANCES`, incoming `DEPENDS_ON`, `expandDiscovery`, and `status === "done"`, while allowing optional outgoing `DEPENDS_ON` (without upstream `effective_priority` propagation) and nullable `scheduled_date` while blocked or awaiting initial scheduling. Blocked recurring tasks never fire false overdue alerts in `Calendar.overdue` or `evaluateReminders`, and newly unblocked dateless routines surface calmly as `needs_schedule` (naming their resolved prerequisites) in `Do Now` and `Routines`.
3. **AC-3 (Direct `Task → Fixture` Targeting, Room Preservation & Blueprint Map):** `TARGETS` migrates to `{ entity_id, fixture_id }` supporting `Deliverable → Fixture` and standalone `Task → Fixture` (mutually exclusive with `FULFILLS`), providing read-only `Space` inheritance across filters, rollups, Calendar, and Blueprint Map (`resolveMapLink` links recurring tasks directly to Component regions). Deleting a `Fixture` materializes `IN_SPACE(taskId, fixture.space_id)` for targeting tasks lacking another link in that space so maintenance routines never lose room context.
4. **AC-4 (Atomic Cycle Completion, Skip, Initial Log & Post-Toast Mistake Recovery):** `completeRecurringOccurrence`, `skipRecurringOccurrence`, and `createRecurringTaskWithInitialCompletion` reject blocked/inactive tasks and future `completed_on` dates, log structured `occurrence_completed` / `occurrence_skipped` timeline events (including `previous_ball_in_court` and `previous_follow_up_date`), reset `status → "todo"`, `ball_in_court → "me"`, and `follow_up_date → null`, advance `scheduled_date` in place, preserve persistent links/specs, and support 1-tap `[Undo]` + `[Add note]`. `updateRecurringOccurrenceNote` and `revertLatestRecurringOccurrence` enable safe post-toast recovery (restoring `scheduled_date`, `ball_in_court`, and `follow_up_date` when untouched since the reverted cycle), and Maintenance History remains visible and searchable (alongside `reference_specs`) even after retiring or converting to a one-time task.
5. **AC-5 (Accurate `Space`, `Bundle` & Blueprint Progress Separation):** Recurring tasks never alter renovation `done`, `active`, `deferred`, or `canceled` counts in `SpaceRollup` or `BundleRollup`, and require deduplicated `recurring_total`, `recurring_due_count` (including active unblocked `needs_schedule` routines), and `recurring_overdue_count` (strictly `scheduled_date < today`) counters across `SpaceRollup`, `BundleRollup`, and Blueprint component regions—with matching maintenance sections, cues, and collapsible `Show retired (N)` in `Explore → Spaces`, `Explore → Bundles`, `Bundle` Detail, and `Fixture` Detail.
6. **AC-6 (Calm Lead-Window Queue Routing & `Waiting` Parity):** Active unblocked `My Turn` recurring tasks appear in `Focus → Do Now` when `needs_schedule`, due/overdue, within the 7-day lead window (`Scheduled Ahead`), or `in_progress`, while far-future `todo` routines route cleanly to `OperationalQueues.upcoming_routines`. External-turn recurring tasks route to `Focus → Waiting` with repeat pill + 1-tap `Mark done`, and display `Waiting · Check-in` cues inside `Routines`.
7. **AC-7 (Badge-Free `Focus → Routines`, Safe Calendar Cards & Shared Resume Catch-Up):** `Focus` extends its mode switcher to `Queues | Calendar | Routines` (`#/focus/routines`, preserving the 3-pillar nav cap; `Routines` intentionally badge-free) with text search (matching `reference_specs` and retired notes), `Sort: Next due | Recently done`, `Space`/`Fixture`/`Bundle`/`Contact`/`Schedule type` filters, explicit `Paused (N)`/`Retired (N)` counts, and plain-English inline explanations for blocked repeat controls. `Calendar` keeps `Check-in`-only recurring cards strictly limited to `Reschedule`/`Clear check-in`, guards coalesced `Scheduled · Check-in` recurring cards with a 2-option action popover (`Mark done → <next>` vs `Clear check-in only`), disables `Skip cycle` when blocked, and projects `occurrence_completed` history under `Show completed`. Shared `Resume`/`Reopen` catch-up (`computeResumeRecurrenceDate` + Keep Overdue + Custom Date) operates consistently across `Routines`, `Blocked & Parked → Deferred`, and `Task` Detail.
8. **AC-8 (Schema Migration `v3 → v4` & Sync Safety):** `SCHEMA_VERSION` bumps `3 → 4` with an idempotent `v3 → v4` migration defaulting missing `Task.recurrence` to `null` and migrating `TargetsEdge.deliverable_id → entity_id`, plus strict `seedNormalization` allowlists and `UNSUPPORTED_REMOTE_SCHEMA` safety for older clients.
9. **AC-9 (Visual Invariants & Mobile Ergonomics):** All §5 visual invariants pass across `light`/`dark` × `360×800`/`1280×800` + concurrent `PwaUpdateBanner` in `e2e/ui-audit-scenarios.ts`: equal tab heights across `Queues | Calendar | Routines` with zero document horizontal overflow, ≥ `44×44px` touch targets on `RecurrencePicker` 4+3 weekday toggles and row actions, WCAG AA contrast on `--color-status-routine-*` tokens, and zero fixed-chrome occlusion.

---

## 8. Companion Spec Updates Required at Implementation Time

When implementing `#19`, update the following companion documents in the same PR (or slice PRs):
- [`docs/domain-model.md`](../domain-model.md) — add optional `recurrence` to §3.4 `Task`, update §3.7 `Fixture`, §4 `TARGETS` (`Deliverable | Task → Fixture`), §5.2–§5.6 (standalone recurring invariants, sink & priority-isolation rule, `Space`/`Bundle` progress exclusion), and §6.7 (`Fixture` maintenance heuristic).
- [`docs/ux-views.md`](../ux-views.md) — update §4 (`Focus` `Queues | Calendar | Routines` switcher, `Do Now` 7-day lead window, `Waiting` recurring parity), §5.1–§5.2 (`Explore → Tasks` filter, `Space`/`Bundle`/`Fixture` maintenance sections, `Task` Detail Maintenance History & `Reopen`), and §6.1 (Quick Capture `Repeat`, `"Already done today?"`, & `Fixture` chips).
- [`docs/specs/domain-engine.md`](./domain-engine.md) — document `RecurrenceRule`, `src/domain/recurrence.ts`, cycle & recovery mutations, `OperationalQueues.upcoming_routines`, `deleteFixture` room-link preservation, and updated `SpaceRollup` / `BundleRollup` / `TargetsEdge`.
- [`docs/specs/house-blueprint-map.md`](./house-blueprint-map.md) — document `TARGETS` `entity_id` expansion, direct recurring `Task → Fixture` map linking, and component region maintenance counters.
- [`docs/specs/reminders-and-calendar.md`](./reminders-and-calendar.md) — document recurring `CalendarCard` fields, blocked-routine overdue suppression, `Show completed` `occurrence_completed` projection, and strict Check-in vs. Scheduled `Reschedule` / `Mark done` card safety.
- [`docs/specs/local-storage-and-backup.md`](./local-storage-and-backup.md) — document `SCHEMA_VERSION = 4` and idempotent `v3 → v4` migration.
- [`docs/specs/operational-queues-ui.md`](./operational-queues-ui.md) — document the 3-way `Queues | Calendar | Routines` switcher (badge-free `Routines`), 7-day lead-window filtering, quiet future-routines footer link, `Waiting` recurring rows, and `Deferred` Resume catch-up.

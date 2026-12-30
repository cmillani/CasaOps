# CasaOps — Follow-Up Reminders, Scheduled Appointments & Calendar View Specification (`#18`)

- **Originating Issue:** `#18` (`feat(ui): add follow-up reminders, scheduled appointments, and calendar view`)
- **Status:** Validated (`feature-validation-loop`: 6/6 Green Light across 3 iterations, including 1 fresh cold-eyes User; ready for approval & TDD implementation)
- **Foundational & Companion Specs:** [`docs/domain-model.md`](../domain-model.md) (§3.2 `Gate`, §3.4 `Task`, §5.3–§5.6, §6.1, §8.2), [`docs/ux-views.md`](../ux-views.md) (§2, §3.1, §4, §5.2, §6.1, §10.2), [`docs/design-system.md`](../design-system.md) (§2, §3, §4, §5), [`docs/specs/domain-engine.md`](./domain-engine.md), [`docs/specs/local-storage-and-backup.md`](./local-storage-and-backup.md), [`docs/specs/operational-queues-ui.md`](./operational-queues-ui.md), [`docs/specs/client-side-sync.md`](./client-side-sync.md)
- **Target Module Boundary:**
  - `src/domain/` — `Task.scheduled_date: IsoDate | null`, pure calendar projection & schedule-conflict evaluator (`src/domain/calendar.ts`), pure reminder evaluator (`src/domain/reminders.ts`), snapshot validation, normalization, and idempotent schema migration.
  - `src/storage/` — device-local reminder preferences & daily notification deduplication store (`src/storage/reminderPreferences.ts`; strictly outside `CasaOpsGraph` and never synced).
  - `src/ui/` — `Focus` view mode toggle (`Queues | Calendar`), left-to-right 7-day Calendar view (`src/ui/calendar/`), `Scheduled Date` editing in Quick Capture & Entity Detail, quiet `Scheduled Ahead` subsection + subtle `Scheduled` chips in `Focus` Queues, dismissible in-app Daily Reminder Banner (in `Queues` mode), best-effort `navigator.setAppBadge` hook, and opt-in Browser Notification controls.

> **Privacy note:** Every example, date, room, vendor, and fixture in this specification is synthetic and anonymized. Real household schedules, contractor visit dates, and reminder history remain strictly in local browser storage (or private user-owned sync storage for graph fields) and are never committed to Git.

---

## 1. Purpose, Scope & Architectural Boundaries

Homeowners managing a renovation—and later ongoing household maintenance—need a calm, immediate picture of *what is happening over the next few days*: a contractor visit on Tuesday, a vendor follow-up check-in on Wednesday, and an external hold (`Gate`) unlocking on Thursday. Today CasaOps tracks `follow_up_date` and `Gate.unlock_date`, but has no date for a planned visit/work day on a `Task` and no unified chronological view across upcoming days.

This specification adds:
1. A lightweight, strictly **non-blocking** `scheduled_date` field on `Task` (`YYYY-MM-DD`, date-only).
2. A **left-to-right 7-day Calendar view** reachable via a top-level **`Queues | Calendar`** toggle inside `Focus`, showing scheduled tasks, follow-up check-ins, and `Gate` unlock dates side by side with lightweight dependency & date-clash awareness.
3. **Zero-backend reminder cues**: always-available in-app cues (toggle badge, dismissible daily digest banner in `Queues`, optional PWA icon badge) plus **opt-in local Browser Notifications** when the app is open, refocused, or left open past local midnight.

### Naming Alignment Note
Issue `#18` refers conceptually to `scheduled_at`. To stay consistent with CasaOps's existing schema convention—where date-only calendar fields use `*_date: IsoDate | null` (`follow_up_date`, `unlock_date`) and ISO-8601 audit timestamps use `*_at: IsoTimestamp` (`created_at`, `updated_at`)—this specification standardizes the persisted field name as **`Task.scheduled_date: IsoDate | null`**. In the UI, the user-facing label is unified as **`Scheduled`** (or **`Scheduled Date`**).

### In Scope (`#18`)
1. **Domain (`src/domain/`):**
   - `Task.scheduled_date: IsoDate | null` (optional, non-blocking Gregorian `YYYY-MM-DD` date; zero time-of-day, zero start/end duration range).
   - Pure calendar projection (`buildCalendarViewModel`), same-entity same-day coalescing, deterministic intra-day sorting, optional `include_completed` history projection, true date-inversion conflict detection (`computeScheduleConflict`) separate from calm `blocked_context`, and visible-window dependency + cross-day entity highlighting (`getRelatedCalendarEntityIds`).
   - Pure reminder evaluation (`evaluateReminders`) with same-entity same-day coalescing, consistent count/title parity across app badge and collapsed browser notifications, always-on in-app cues, and independent browser-notification category filters.
   - Schema version bump (`+1`), idempotent migration, strict field allowlist update in `seedNormalization.ts`, and `validateGraph` validation.
2. **Device-Local Reminder Storage (`src/storage/`):**
   - Local-only `ReminderPreferences` and daily notification deduplication ledger persisted in `localStorage` (gracefully degrading to in-memory in restricted/volatile sessions).
3. **UI (`src/ui/`):**
   - Top-level `Queues | Calendar` segmented toggle inside `Focus` (preserving the 3-pillar nav cap `Focus | Explore | Graph`) with hash route `#/focus/calendar`.
   - Left-to-right 7-day day-column calendar strip (`1 column = 1 day`) with compact toolbar, direct date-picker jump, conditional **Overdue** strip (1-line collapsed bar on mobile), merged empty-week / **Further Ahead** cue, optional **Show completed** filter, unified inline **Reschedule** on every card, safe per-kind quick actions, and lightweight dependency cues.
   - `Scheduled Date` editing in Quick Capture (`Task` chip bar, transferring day-column date to `Gate.unlock_date` when switching `Task → Gate`) and Entity Detail (`Task` only), plus a quiet **`Scheduled Ahead`** bottom band inside `Focus → Do Now` and subtle `Scheduled` chips on queue rows.
   - Calm, dismissible in-app Daily Reminder Banner (shown in `Queues` mode only) + opt-in Browser Notifications settings popover (reachable from the Calendar toolbar and `DataBackupMenu`).

### Out of Scope & Explicit Boundaries (`#18`)
- **No `.ics` calendar export or external calendar sync** (deliberately excluded in `#18` to keep scope focused on in-app cues and local browser notifications; honest UI copy advises keeping a backup alarm/calendar entry in the phone's built-in calendar for critical visits or infrequent maintenance).
- **No time-of-day fields, start/end duration ranges, multi-day spanning bars, or 24-hour time grids** (CasaOps stays a calm day-level operations tracker; if exact arrival times matter, note them in the task title or description, e.g., *"Plumber visit (9am)"*).
- **No drag-and-drop rescheduling across day columns** (dates are edited cleanly via the inline Reschedule popover or Entity Detail).
- **No cross-column Gantt dependency arrow lines** (most prerequisites are undated or in other weeks; dependency awareness uses date-clash pills, hover/click-pinned related-card highlighting, and 1-tap `View in Graph`).
- **No inline scheduling picker directly on `Focus` Queue rows** (deferred backlog; schedule from Calendar, Quick Capture, or Task Detail).
- **No recurring maintenance schedule generation or compact upcoming-list mode** (reserved for Issue `#19`; see Forward-Compatibility Hook below).
- **No server-side Web Push notifications** (CasaOps is a zero-backend static PWA; background alerts while the browser/app is closed are explicitly out of scope and stated honestly in plain language).
- **No `scheduled_date` on `Deliverable`, `Gate`, `Space`, `Bundle`, or `Contact`:** `scheduled_date` belongs strictly on executable `Task`s (`Gate` already owns `unlock_date` and `follow_up_date`).

### Recurring Maintenance Integration (`#19`)
Implemented in [`docs/specs/recurring-maintenance.md`](./recurring-maintenance.md):
- **`CalendarCard` extensions:** Carries `is_recurring: boolean`, `schedule_summary: string | null` (rendered with repeat icon + `--color-status-routine-*` pill), and `is_recurring_occurrence: boolean`.
- **Blocked-routine overdue suppression:** Active recurring tasks with `is_blocked === true` and a past `scheduled_date < today` are suppressed from `Calendar.overdue` and `evaluateReminders` so routines waiting on renovation prerequisites never trigger false overdue alerts.
- **`Show completed` history projection:** Enabling `Show completed` projects coalesced `occurrence_completed` timeline entries onto their `completed_on` date as muted cards badged **`Routine done`** with zero mutation actions.
- **Strict Check-in vs. Scheduled vs. Coalesced card safety:**
  - `Check-in`-only recurring cards (`kinds === ["follow_up"]`) offer **`Reschedule`** (check-in date + `Clear date`) and **`Clear check-in`** ONLY—never `Mark done`, `Skip cycle`, or `Pause routine`.
  - `Scheduled`-only recurring cards (`kinds === ["scheduled"]`) offer **`Reschedule`** (presets shift this cycle only; replaces `Clear date` with **`Skip cycle (→ <next>)`** and **`Pause routine`**, both disabled with `"Waiting on <blocker>"` when blocked) + **`Mark done`** (unblocked only, advancing the cycle via `completeRecurringTask` with `[View <date>]` when outside the visible week).
  - Coalesced recurring cards (`kinds === ["scheduled", "follow_up"]`) keep the `Scheduled date | Check-in date | Both` target selector (`Skip cycle` / `Pause routine` only on `Scheduled date`; `Clear check-in date` only on `Check-in date`), and guard the unblocked secondary **`Actions`** button with a 2-option popover: **`Mark done → <next>`** vs. **`Clear check-in only`**.

### Non-Negotiable Architecture Rules
1. **Strict `src/domain/` Purity:** `src/domain/calendar.ts` and `src/domain/reminders.ts` compile under `tsconfig.domain.json` (`lib: ["ES2023"]`, `types: []`, `strict: true`, `noUncheckedIndexedAccess: true`) with zero React, DOM, `Notification`, `localStorage`, IndexedDB, or implicit `Date.now()` calls. `today: IsoDate` is always an explicit parameter.
2. **Absolute Separation from `Gate` Blocking & $G_{\text{prec}}$:** `Task.scheduled_date` **never** enters $G_{\text{prec}}$, **never** sets or clears `is_blocked`, **never** alters `blocking_reasons`, `root_blockers`, `effective_priority`, `blast_radius`, or §5.6 operational queue membership (`Actionable Now`, `Waiting on Third Parties`, `Blocked`, `Deferred`), and **never** prevents completing a `Task` before, on, or after its `scheduled_date`.
3. **Per-Device Notification State:** `Notification.permission` is browser- and device-specific. Reminder preferences, daily banner dismissals, and already-notified deduplication records live strictly in per-device `localStorage`—never inside `CasaOpsGraph`, JSON backups, or Cloud Sync payloads.
4. **Honest Zero-Backend PWA Behavior:** The app never prompts for `Notification` permission automatically on load, never claims alerts will fire while closed, never gives misleading iOS Home Screen install advice, and degrades cleanly when `Notification` or `navigator.setAppBadge` APIs are unsupported.

---

## 2. Domain Model & Pure Contracts (`src/domain/`)

### 2.1 `Task.scheduled_date` Field & Mutation Semantics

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
  readonly scheduled_date: IsoDate | null; // NEW — non-blocking planned visit / work date
  readonly created_at: IsoTimestamp;
  readonly updated_at: IsoTimestamp;
}
```

Mutation and input extensions:
- `CreateTaskInput`: adds `readonly scheduled_date?: IsoDate | null;` (defaults to `null`).
- `UpdateTaskPatch`: adds `readonly scheduled_date?: IsoDate | null;`.
- `DiscoverySpawnTaskDraft`: adds `readonly scheduled_date?: IsoDate | null;`.
- Validation: when non-null, `scheduled_date` must satisfy `validateIsoDate(raw)` (`YYYY-MM-DD`, valid Gregorian calendar date); invalid values fail with `INVALID_DATE`.
- **Eligibility & Lifecycle Rules:**
  1. **Any `Task` may carry `scheduled_date`:** Allowed regardless of `execution_type` (including `null`/TBD), `ball_in_court` (`"me"` or `"external"`), blocking state (`is_blocked === true` or `false`), or parent/leaf status.
  2. **Non-blocking guarantee:** Setting a future `scheduled_date` (`scheduled_date > today`) leaves `is_blocked === false` and keeps the task in its normal §5.6 operational queue (`Actionable Now` or `Waiting on Third Parties`). In `Actionable Now`, the UI groups `scheduled_date > today` tasks into a quiet bottom band (**`Scheduled Ahead`**) so they stay reachable to prep or finish early without crowding today's work (§5.3).
  3. **Coexistence with `follow_up_date`:** A `Task` may carry both `scheduled_date` (e.g., `May 14` contractor visit) and `follow_up_date` (e.g., `May 12` check-in to confirm arrival). Both fields are independent and validated separately.
  4. **Resolution & deferral behavior:**
     - Marking a `Task` `done` or `canceled` **preserves** `scheduled_date` as historical metadata (matching `follow_up_date`), and immediately removes the task from active calendar views and reminders. Preserved dates on `done` tasks (and `unlocked` gates) power the optional **Show completed** calendar filter (§2.3); `canceled` tasks are always excluded from the calendar.
     - Setting a `Task` to `deferred`—or having `is_effectively_deferred === true` via a deferred parent `Task` or deferred-only fulfilled `Deliverable` (`docs/domain-model.md` §5.2)—**preserves** `scheduled_date` on the record while excluding it from active calendar views, reminders, and overdue styling in `Blocked & Parked` until resumed.
  5. **Parent tasks with open subtasks:** If a parent `Task` with unresolved children has `scheduled_date !== null`, it still projects onto the calendar (badged with `"N subtasks open"`, quick `Done` disabled per `docs/domain-model.md` §5.4) so a coordinated visit date attached to a multi-step task is never silently hidden.
  6. **Timeline:** Updating `scheduled_date` does not emit noisy system timeline entries (matching `follow_up_date` and `unlock_date`).

### 2.2 Schema Versioning & Migration Coordination

Because `src/domain/seedNormalization.ts` enforces strict entity field allowlists (`UNKNOWN_FIELD` on unrecognized keys), adding `scheduled_date` to `Task` bumps `SCHEMA_VERSION` so older clients cleanly report `UNSUPPORTED_SCHEMA_VERSION` / `UNSUPPORTED_REMOTE_SCHEMA` instead of failing with opaque field errors:

- **Version increment:** Bump `SCHEMA_VERSION` by `+1` at implementation time (i.e., `1 → 2` if `#18` implements before `#84` *House Blueprint Map*, or `2 → 3` if `#84` implements first).
- **Idempotent migration step (`src/domain/snapshotMigration.ts`):** For every task record in `payload.tasks`, if `scheduled_date` is `undefined`, set `scheduled_date: null`; preserve any existing valid `scheduled_date` unchanged. Re-running migration on an already-migrated payload is a no-op.
- **Seed normalization (`src/domain/seedNormalization.ts`):** Add `"scheduled_date"` to the `tasks` allowlist with optional default `null`.
- **Cloud Sync (`#15`) diffing (`src/domain/syncState.ts`):** `computeGraphDiffSummary` automatically treats changes to `Task.scheduled_date` as a task edit because it compares serialized task records; no changes to `firestore.rules` are needed beyond the existing monotonic `schema_version` rule.

### 2.3 Pure Calendar Projection & Schedule-Conflict Engine (`src/domain/calendar.ts`)

#### Types

```ts
export type CalendarEntryKind = "scheduled" | "follow_up" | "gate_unlock";

/**
 * True date inversion: an active scheduled Task is dated strictly BEFORE
 * an unresolved upstream Gate.unlock_date or unresolved non-deferred Task.scheduled_date.
 * Rescheduling the Task to >= recommended_clear_date clears this conflict completely.
 */
export interface ScheduleDateConflict {
  readonly kind: "scheduled_before_gate_unlock" | "scheduled_before_task";
  readonly blocker_id: EntityId;
  readonly blocker_type: "gate" | "task";
  readonly blocker_title: string;
  readonly blocker_date: IsoDate;              // Latest conflicting blocker date across Gates & Tasks
  readonly recommended_clear_date: IsoDate;    // Earliest date clearing ALL dated inversions
  readonly additional_dated_conflict_count: number; // Other dated blockers strictly after task.scheduled_date
  readonly additional_blocker_count: number;        // Other distinct root blockers on the task
}

/**
 * Calm non-conflict context when a scheduled Task is still blocked (is_blocked === true)
 * by undated, deferred, or earlier-dated blockers (zero date inversions).
 */
export interface BlockedCardContext {
  readonly blocker_id: EntityId;
  readonly blocker_type: BlockableEntityType;
  readonly blocker_title: string;
  readonly blocker_root_kind: RootBlockerKind;
  readonly additional_blocker_count: number;
}

export interface CalendarCard {
  readonly card_id: string; // Deterministic: `${entity_id}:${date}`
  readonly entity_id: EntityId;
  readonly entity_type: "task" | "gate";
  readonly date: IsoDate;
  readonly primary_kind: CalendarEntryKind;
  readonly kinds: readonly CalendarEntryKind[]; // Non-empty, ordered: scheduled -> gate_unlock -> follow_up
  readonly title: string;
  readonly effective_priority: Priority;
  readonly is_priority_inherited: boolean;
  readonly blast_radius_total: number;
  readonly ball_in_court: GateBallInCourt;
  readonly execution_type: ExecutionType | null;
  readonly is_completed: boolean;               // true only for done tasks / unlocked gates when include_completed === true
  readonly is_blocked: boolean;
  readonly is_ready_to_unlock: boolean;
  readonly open_child_count: number;            // > 0 on parent tasks with unresolved subtasks (disables quick Done)
  readonly locked_sub_gate_count: number;       // > 0 on umbrella gates with locked sub-gates
  readonly is_delegated_gate: boolean;
  readonly conflict: ScheduleDateConflict | null; // True date inversion on active scheduled Tasks only (null if completed or no later dated blocker)
  readonly blocked_context: BlockedCardContext | null; // Calm blocked info on active scheduled Tasks only (kinds includes "scheduled" && is_blocked && conflict === null && !is_completed)
  readonly is_overdue: boolean;                 // true iff !is_completed && date < today
  readonly is_today: boolean;                   // true iff date === today
}

export interface CalendarDayColumn {
  readonly date: IsoDate;
  readonly is_today: boolean;
  readonly is_past: boolean;
  readonly overdue_on_date_count: number;       // Active matching overdue cards originally dated on this past day (0 if date >= today)
  readonly cards: readonly CalendarCard[];
}

export interface CalendarUpcomingPreview {
  readonly entity_id: EntityId;
  readonly title: string;
  readonly date: IsoDate;
  readonly primary_kind: CalendarEntryKind;
}

export interface CalendarBoundarySummary {
  readonly count: number;
  readonly nearest_date: IsoDate | null;
  readonly nearest_title: string | null;
  readonly preview_items: readonly CalendarUpcomingPreview[]; // Up to 3 earliest matching items
}

export interface CalendarFilters {
  readonly kind?: CalendarEntryKind | "all";
  readonly space_id?: EntityId | null;
  readonly bundle_id?: EntityId | null;
  readonly contact_id?: EntityId | null;
  readonly priority?: Priority | null;
  readonly conflicts_only?: boolean;
  readonly include_completed?: boolean; // Default: false
}

export interface CalendarViewModel {
  readonly today: IsoDate;
  readonly window_start: IsoDate;
  readonly window_end: IsoDate;       // inclusive: addIsoDays(window_start, window_days - 1)
  readonly window_days: number;       // default 7
  readonly overdue: readonly CalendarCard[];          // Active matching cards with date < today
  readonly days: readonly CalendarDayColumn[];        // Exact length = window_days
  readonly earlier_in_window_gap: CalendarBoundarySummary; // Active matching cards with today <= date < window_start
  readonly further_ahead: CalendarBoundarySummary;         // Active matching cards with date > window_end
  readonly total_matching_dated_count: number;
  readonly total_unfiltered_dated_count: number;
  readonly total_conflict_count: number;
  readonly active_undated_task_count: number;         // Supports "Schedule Existing Task" CTA on empty Calendar
}
```

#### Projection Rules (Deterministic)

1. **Eligible Active Entities (Default):**
   - `Task`: included iff `status ∈ {"todo", "in_progress"}` AND `derived.tasks[id].is_effectively_deferred === false`.
     - If `scheduled_date !== null` → emits `"scheduled"` on `scheduled_date`.
     - If `follow_up_date !== null` → emits `"follow_up"` on `follow_up_date`.
   - `Gate`: included iff `status === "locked"`.
     - If `unlock_date !== null` → emits `"gate_unlock"` on `unlock_date`.
     - If `follow_up_date !== null` → emits `"follow_up"` on `follow_up_date`.
   - **Deferred (`is_effectively_deferred === true`) and `canceled` items never appear** on the calendar.
2. **Optional History Projection (`filters.include_completed === true`, default `false`):**
   - Projects resolved **`Task` (`status === "done"`)** and **`Gate` (`status === "unlocked"`)** items onto `days` only using their preserved `scheduled_date` / `follow_up_date` / `unlock_date` (excluding `canceled` tasks).
   - Completed cards have `is_completed: true`, `conflict: null`, `blocked_context: null`, `is_overdue: false`, sort **after** active cards within a day column, and **never** enter `overdue`, `further_ahead`, `total_conflict_count`, or `evaluateReminders`.
3. **Same-Entity, Same-Day Coalescing (Zero Duplicate Cards):**
   - If the same `Task` has `scheduled_date === follow_up_date`, or the same `Gate` has `unlock_date === follow_up_date`, coalesce them into **one `CalendarCard`** keyed by `${entity_id}:${date}` carrying both kinds in `kinds` (ordered `scheduled` → `gate_unlock` → `follow_up`), with `primary_kind = kinds[0]`.
   - If the two dates differ (e.g., `follow_up_date = May 12`, `scheduled_date = May 14`), they emit two distinct cards on their respective dates.
4. **True Date-Inversion Conflict vs. Calm Blocked Context (`computeScheduleConflict`):**
   - Runs strictly on active cards where `entity_type === "task"` and `kinds.includes("scheduled")`.
   - If `derived.tasks[taskId].is_blocked === false` → `conflict = null`, `blocked_context = null`.
   - If `derived.tasks[taskId].is_blocked === true`:
     - **Traversal hygiene (aligned with `getEffectiveUnresolvedDependencySources` / `computeRootBlockers` — zero false clashes through resolved nodes, parent tasks, or deferred dates):**
       1. Collect `ancestorTaskIds` (all `PARENT_OF` ancestors of `taskId`) and `unresolvedFulfilledDeliverableIds` (unresolved `FULFILLS` targets of `taskId` and its ancestors—skipping `done`/`canceled` deliverables).
       2. Seed traversal strictly from **unresolved** direct `DEPENDS_ON` targets of `{taskId} ∪ ancestorTaskIds ∪ unresolvedFulfilledDeliverableIds` (matching `getEffectiveUnresolvedDependencySources` in `src/domain/gprec.ts`), walking upstream along unresolved precedence edges (unresolved direct/inherited `DEPENDS_ON`, plus unresolved child `Task`s / `FULFILLS` tasks / sub-`Gate`s / active `ADVANCES` tasks of each visited unresolved blocker) while **immediately pruning at any resolved node (`done`, `unlocked`, or `canceled`)** and **excluding `ancestorTaskIds ∪ {taskId}`**. *(Pruning at resolved nodes guarantees a `canceled` prerequisite or `unlocked` `Gate` never leaks its own unresolved upstream tasks into `taskId`'s conflict pool; excluding `ancestorTaskIds` prevents a parent rollup's `scheduled_date` from clashing with its own subtask.)*
       3. From the visited unresolved upstream nodes (stopping candidate collection inside any `is_effectively_deferred` node so hidden parked dates are never cited as schedule clashes, while still surfaced via `root_blockers` / `blocked_context`), collect one unified pool of **dated blocker candidates** using strict `>` (`blocker_date > task.scheduled_date`; scheduling on the **same day** `===` as a blocker is intentionally not flagged as a date inversion, while 1-tap `Move after blocker` adds a `+1d` buffer after prerequisite `Task`s):
          - Every visited unresolved `Gate` (`status === "locked"`) with `unlock_date !== null && unlock_date > task.scheduled_date` → candidate `{ type: "gate", date: unlock_date, clear_date: unlock_date }`.
          - Every visited unresolved `Task` (`status ∈ {"todo", "in_progress"}` and `is_effectively_deferred === false`) with `scheduled_date !== null && scheduled_date > task.scheduled_date` → candidate `{ type: "task", date: scheduled_date, clear_date: addIsoDays(scheduled_date, 1) }`.
     - **If candidates is non-empty (`conflict !== null`, `blocked_context = null`):**
       - Pick the primary candidate with the **latest `blocker_date`** across the unified Gate + Task pool (tie-break: `gate` before `task`, then higher `effective_priority`, then `id`), so an earlier Gate never masks a later prerequisite Task.
       - Compute `recommended_clear_date = max(candidate.clear_date)` across **all** candidates in the pool (`unlock_date` for Gates; `scheduled_date + 1d` for Tasks)—guaranteeing that a 1-tap reschedule to `recommended_clear_date` clears every dated inversion at once.
       - `additional_dated_conflict_count = candidates.length - 1`.
       - `additional_blocker_count = |(root_blocker_ids ∪ dated_candidate_ids) \ {blocker_id}|` (guaranteeing `additional_blocker_count >= additional_dated_conflict_count` even on chained dated blockers such as `Task → Prep Task (May 16) → Gate (May 18)`).
     - **If candidates is empty (`conflict = null`, `blocked_context !== null`):**
       - Moving a scheduled task to a date `>=` all dated blockers (or scheduling a task blocked only by undated/deferred prerequisites) **clears `conflict`** and populates `blocked_context` from `derived.tasks[taskId].root_blockers[0]` (plus `additional_blocker_count = Math.max(0, root_blockers.length - 1)`).
       - `total_conflict_count` and the `Conflicts` filter/badge count **only** true date inversions (`conflict !== null`), so rescheduling past blockers deterministically clears the warning!
5. **Overdue vs. Window Partitioning (Zero Duplication, Clear Past-Week Context):**
   - **Overdue (`!is_completed && date < today`):** Always partitioned into `overdue` (never lost when browsing future weeks).
   - **Today (`date === today`):** Never duplicated into `overdue`; appears in `Today`'s day column (`is_today === true`).
   - **Window (`window_start <= date <= window_end`):**
     - Active cards with `date >= today` and completed cards (when `include_completed === true`) are placed in their matching `CalendarDayColumn`.
     - For any past day column (`date < today`), active overdue cards are **not duplicated** in `column.cards`; instead `column.overdue_on_date_count` records how many matching overdue cards fell on that exact day so the UI displays a clean clickable link (`"2 overdue — see Overdue above"`) alongside any completed cards (when `Show completed` is on).
   - **Further Ahead (`date > window_end`) & Earlier Gap (`today <= date < window_start`):** Summarized with `count`, `nearest_date`, `nearest_title`, and up to 3 `preview_items` sorted earliest-first.
6. **Deterministic Sorting:**
   - **Within each day column:**
     1. Active cards (`is_completed === false`) before completed cards (`is_completed === true`)
     2. `conflict !== null` before `conflict === null`
     3. `primary_kind` order: `scheduled` (0) < `gate_unlock` (1) < `follow_up` (2)
     4. `effective_priority` (`P0` < `P1` < `P2` < `P3`)
     5. Descending `blast_radius_total`
     6. Case-insensitive `title`, then `entity_id`
   - **Within `overdue`:**
     1. `conflict !== null` first
     2. Oldest `date` first (ascending `IsoDate`)
     3. `primary_kind` order (`scheduled` < `gate_unlock` < `follow_up`)
     4. `effective_priority` (`P0 → P3`), then descending `blast_radius_total`, then `title`, then `entity_id`.
7. **Filter Semantics (`CalendarFilters`):**
   - `kind`: matches if `card.kinds.includes(kind)`.
   - `space_id`: uses canonical inclusive domain matching (`src/domain/derive/filterMatching.ts`) — expands the Space subtree and matches direct `IN_SPACE` or inherited ownership across ancestor `Task`s, non-canceled fulfilled `Deliverable`s, `Gate` `DEPENDS_ON` dependents, `Gate` `ADVANCES` tasks, and `Gate` sub-gates.
   - `bundle_id`: uses canonical inclusive domain matching (`src/domain/derive/filterMatching.ts`) — matches direct `IN_BUNDLE` or inherited membership across ancestor `Task`s, non-canceled fulfilled `Deliverable`s, `Gate` `DEPENDS_ON` dependents, `Gate` `ADVANCES` tasks, and `Gate` sub-gates.
   - `contact_id`: uses canonical domain matching (`src/domain/derive/filterMatching.ts`) — matches direct non-rejected `HAS_CONTACT` OR `Bundle` contact fallback (`task_contact_fallbacks`) on `Task`s, and direct or ancestor umbrella `Gate` non-rejected `HAS_CONTACT` on `Gate`s.
   - `priority`: matches `card.effective_priority === priority`.
   - `conflicts_only`: matches `card.conflict !== null`.
   - `include_completed`: includes `done` tasks and `unlocked` gates in `days` only.
   - Filters apply uniformly to `overdue`, `days`, `earlier_in_window_gap`, and `further_ahead`.

#### Visible-Window Dependency & Same-Entity Highlighting (`getRelatedCalendarEntityIds`)

```ts
export interface RelatedCalendarEntities {
  readonly focused_card_id: string;
  readonly focused_entity_id: EntityId;
  readonly upstream_ids: readonly EntityId[];      // Visible dated entities that must resolve before focused_entity_id in G_prec
  readonly downstream_ids: readonly EntityId[];    // Visible dated entities that wait on focused_entity_id in G_prec
  readonly same_entity_card_ids: readonly string[]; // Other visible cards for the SAME entity on another date (e.g., May 12 Check-in <-> May 14 Scheduled)
}

export function getRelatedCalendarEntityIds(
  graph: CasaOpsGraph,
  focusedCardId: string,
  focusedEntityId: EntityId,
  visibleCards: readonly { readonly card_id: string; readonly entity_id: EntityId }[],
): RelatedCalendarEntities;
```

- Computes upstream ancestors and downstream descendants of `focusedEntityId` in $G_{\text{prec}}$ (reusing `buildPrecedenceGraph`), intersected with visible entity IDs (excluding `focusedEntityId`), plus `same_entity_card_ids` for any sibling card of `focusedEntityId` on a different visible date (e.g., linking a Task's May 12 Check-in card to its May 14 Scheduled card).

### 2.4 Pure Reminder Evaluation (`src/domain/reminders.ts`)

```ts
export interface ReminderPreferences {
  readonly browser_notifications_enabled: boolean; // Default: false (strict opt-in)
  readonly notify_scheduled: boolean;              // Default: true (browser notifications only)
  readonly notify_follow_ups: boolean;             // Default: true (browser notifications only)
  readonly notify_gate_unlocks: boolean;           // Default: true (browser notifications only)
  readonly scheduled_lead_days: 0 | 1;             // Default: 1 (day before + day of for scheduled tasks)
}

export type ReminderUrgency = "overdue" | "today" | "tomorrow";

export interface ReminderItem {
  readonly dedupe_key: string;       // `${entity_id}:${target_date}:${today}` (coalesced per entity per target_date)
  readonly entity_id: EntityId;
  readonly entity_type: "task" | "gate";
  readonly primary_kind: CalendarEntryKind;
  readonly kinds: readonly CalendarEntryKind[]; // Coalesced same-entity same-day kinds
  readonly target_date: IsoDate;
  readonly urgency: ReminderUrgency;
  readonly title: string;
  readonly effective_priority: Priority;
  readonly has_schedule_conflict: boolean;
}

export interface CalendarToggleBadge {
  readonly text: string;             // e.g., "2 overdue", "1 date clash", "3 today"
  readonly tone: "overdue" | "nudge" | "calendar";
  readonly count: number;
}

export interface BrowserNotificationBatch {
  readonly mode: "none" | "individual" | "summary";
  readonly items: readonly ReminderItem[];
  readonly summary_title: string | null; // "CasaOps — Upcoming Schedule" if tomorrow items included, else "CasaOps — Today's Schedule"
  readonly summary_body: string | null;
}

export interface ReminderEvaluation {
  readonly today: IsoDate;
  readonly in_app_items: readonly ReminderItem[];             // Always includes all 3 categories (never muted by browser pref toggles)
  readonly browser_notification_items: readonly ReminderItem[]; // Filtered by notify_* preferences
  readonly overdue_count: number;                             // Count of distinct coalesced in_app_items with urgency === "overdue"
  readonly due_today_count: number;                           // Count of distinct coalesced in_app_items with urgency === "today"
  readonly tomorrow_scheduled_count: number;                  // Count of distinct coalesced in_app_items with urgency === "tomorrow"
  readonly schedule_conflict_count: number;                   // Active tasks with true date-inversion conflict
  readonly app_badge_count: number;                           // overdue_count + due_today_count (excludes tomorrow)
  readonly calendar_toggle_badge: CalendarToggleBadge | null;
  readonly digest_headline: string | null;                    // Calm 1-line summary for Daily Reminder Banner (Queues mode)
}
```

#### Reminder Rules (Coalesced, Decoupled, Count-Consistent)
1. **Same-Entity, Same-Day Coalescing (Zero Double-Counting):**
   - Just like `CalendarCard`, cues for the same `(entity_id, target_date)` are coalesced into **1 `ReminderItem`** with `dedupe_key = "${entity_id}:${target_date}:${today}"` and combined `kinds`. A task with `scheduled_date === follow_up_date === today` counts as **1** due item and triggers **at most 1** notification.
2. **Urgency Eligibility:**
   - **`scheduled`** (active, non-deferred `Task`): `< today` → `"overdue"`; `=== today` → `"today"`; `scheduled_lead_days === 1 && === addIsoDays(today, 1)` → `"tomorrow"`.
   - **`follow_up`** (active, non-deferred `Task` or locked `Gate`): `< today` → `"overdue"`; `=== today` → `"today"`.
   - **`gate_unlock`** (locked `Gate`): `< today` → `"overdue"`; `=== today` → `"today"`.
3. **Decoupled In-App vs. Browser Notification Preferences:**
   - **`in_app_items`**, `overdue_count`, `due_today_count`, `calendar_toggle_badge`, `app_badge_count`, and the `Queues` Daily Reminder Banner are **always active** across all 3 categories (respecting `scheduled_lead_days` for tomorrow heads-up).
   - **`notify_scheduled`**, **`notify_follow_ups`**, and **`notify_gate_unlocks`** filter **only `browser_notification_items`** (a coalesced item is included if at least one of its `kinds` is enabled). Unchecking browser alerts never silently hides in-app cues or badges!
4. **Browser Notification Collapse & Title Parity (`buildBrowserNotificationBatch`):**
   - Pure helper `(browser_notification_items, notifiedKeysForToday) => BrowserNotificationBatch`:
     - `0` unnotified items → `mode: "none"`.
     - `1` or `2` unnotified items → `mode: "individual"` (1 notification per coalesced item; e.g., title = item title, body = `"Scheduled today · Kitchen"` or `"Check-in overdue (2d) · Glazier A"` or `"Gate ready to unlock today"`).
     - `>= 3` unnotified items → `mode: "summary"` (1 single notification):
       - Title is **`"CasaOps — Upcoming Schedule"`** when the unnotified batch includes any `urgency === "tomorrow"` item, and **`"CasaOps — Today's Schedule"`** when all items in the batch are `overdue` or `today`.
       - Body explicitly breaks down the exact counts in the batch (e.g., `"8 items need attention (6 overdue, 2 today) + 1 scheduled tomorrow"`), so numbers always reconcile transparently with the `app_badge_count` (`overdue + today`).
5. **Calendar Toggle Badge Priority (Single Calm Pill):**
   - If `overdue_count > 0` → `{ text: "${overdue_count} overdue", tone: "overdue", count: overdue_count }`
   - Else if `schedule_conflict_count > 0` → `{ text: "${schedule_conflict_count} ${schedule_conflict_count === 1 ? "date clash" : "date clashes"}", tone: "nudge", count: schedule_conflict_count }`
   - Else if `due_today_count > 0` → `{ text: "${due_today_count} today", tone: "calendar", count: due_today_count }`
   - Else → `null`.

---

## 3. Device-Local Reminder Storage & Browser Notification Lifecycle (`src/storage/` & `src/ui/`)

### 3.1 Local Storage Keys (Strictly Per-Device, Non-Synced)

Stored via `src/storage/reminderPreferences.ts` (safe `try/catch` fallback to in-memory for private browsing / quota errors):

| Key | Shape | Purpose |
| :--- | :--- | :--- |
| `casaops.ui.reminderPrefs.v1` | `ReminderPreferences` | Opt-in browser notification toggle, browser-only category filters (`notify_scheduled`, `notify_follow_ups`, `notify_gate_unlocks`), and `scheduled_lead_days` (`0 \| 1`). |
| `casaops.ui.reminderLedger.v1` | `{ date: IsoDate; notified_keys: string[]; banner_dismissed: boolean }` | Per-day deduplication ledger. Whenever `stored.date !== today`, the ledger resets automatically so stale keys never accumulate. |

- **Never stored in IndexedDB `CasaOpsGraph`**, never included in JSON backups, and never pushed to Firestore Cloud Sync.
- **Clear Local Data** (`DataBackupMenu → Clear Local Data`) also clears `casaops.ui.reminderLedger.v1` while preserving `casaops.ui.reminderPrefs.v1`.

### 3.2 Browser Notification Lifecycle & Honest Zero-Backend Contract

1. **Zero unsolicited permission prompts & race-free opt-in:** The app **never** calls `Notification.requestPermission()` on boot, tab load, or onboarding. Permission is requested **only** inside a direct click handler when the user explicitly enables **"Browser alerts"** in Reminder Settings. Category checkboxes (`Scheduled tasks`, `Follow-up check-ins`, `Gate unlocks`) remain **interactive even while the master switch is off** (with a subtle hint *"Applies once Browser alerts are enabled"*), so a homeowner who wants Gate-unlock-only alerts can configure categories before enabling.
2. **Permission state handling:**
   - `"default"` → toggle is off; turning it on calls `Notification.requestPermission()`. If granted, enables `browser_notifications_enabled = true` and shows a calm toast **`"Browser alerts enabled — tap Test browser alert to verify"`** **without** immediately firing a burst of notifications (preventing unwanted alerts or premature `notified_keys` writes while the user finishes adjusting preferences). Normal delivery runs on subsequent triggers (next focus/visibility, midnight rollover, or new due items) and on-demand via **`Test browser alert`**. If denied, keeps toggle off and shows a calm inline note.
   - `"denied"` → toggle is disabled with plain-language help: *"Browser alerts are blocked for this site in your browser settings. In-app reminders remain active."*
   - Unsupported (`typeof Notification === "undefined"`) → disables toggle with plain-language note: *"Browser alerts aren't available in this browser. In-app reminders remain active."* *(Explicitly omits misleading iOS Home Screen install instructions, since closed-app background alerts remain unavailable without a push server and iOS Home Screen installs use isolated local storage.)*
3. **Plain-language expectation disclosure (always visible directly beneath the toggle):**
   > *"Fires locally on this device only while CasaOps is open, refocused, or left open past midnight — never while closed. For critical contractor visits or infrequent maintenance, keep a backup reminder in your phone's calendar or clock."*
4. **Trigger points (integrated with `useTodayDate`):**
   - App boot (after local graph loads non-empty and not during Cloud Sync `is_initial_pull_loading`),
   - Window focus / `document.visibilityState === "visible"`,
   - Local midnight rollover (`today` change from `useTodayDate` while a tab stays open),
   - Graph updates while open (e.g., adding a task scheduled for `today` via Quick Capture or Cloud Sync).
5. **Notification click behavior:** Calls `window.focus()`, closes the notification, and navigates to `#/focus/calendar` (or `#/focus/calendar?inspect=<entityId>` for single-item notifications).
6. **App Icon Badging (Best-Effort Progressive Enhancement):**
   - When `typeof navigator.setAppBadge === "function"`: sets `navigator.setAppBadge(app_badge_count)` (`overdue + today`) when `> 0`, or `navigator.clearAppBadge()` when `0` (swallowing rejected promises silently).

---

## 4. Navigation, Routing & Left-to-Right Calendar View (`src/ui/`)

### 4.1 Preserving the 3-Pillar Navigation Cap

Top-level navigation stays strictly at **3 pillars + `+ Capture`**: `Focus`, `Explore`, `Graph` (`docs/ux-views.md` §2).

Inside **`Focus`**, a compact top-level mode switcher toggles between:
- **`Queues`** *(default)* — the existing 3 operational segments (`Do Now`, `Waiting`, `Blocked & Parked`).
- **`Calendar`** — the left-to-right 7-day upcoming schedule view (showing the single `CalendarToggleBadge` when overdue, date-clashed, or due-today items exist).

### 4.2 Hash Routes (`src/ui/routing/hashRouter.ts`)

- `#/focus/do-now`, `#/focus/waiting`, `#/focus/blocked` — unchanged (`Queues` mode).
- `#/focus/calendar` — `Focus` in `Calendar` mode, defaulting `window_start = today`.
- `#/focus/calendar?start=YYYY-MM-DD` — deep link to a specific 7-day window start date; invalid dates normalize to `#/focus/calendar` (`replace`, not `push`).
- `#/focus/calendar?inspect=<entityId>` (and `?start=YYYY-MM-DD&inspect=<entityId>`) — opens the standard `EntityInspectionDrawer` over the Calendar view with full back-stack support.
- Switching from `Calendar` back to `Queues` restores the user's last visited `Focus` segment (`do-now`, `waiting`, or `blocked`, held in session state).

### 4.3 Left-to-Right 7-Day Calendar Layout (`src/ui/calendar/`)

```mermaid
flowchart TD
  FOCUS["Focus Header: Queues | Calendar (badge)"] --> TOOLBAR["Compact Single-Row Toolbar: ← May 12–18 (Date Jump) → | Today | Filters | Bell"]
  TOOLBAR --> OVERDUE["Overdue Strip (mobile: 1-line collapsed bar; desktop: cap 3 + Show all; hidden if 0)"]
  OVERDUE --> RIBBON["Mobile Only (360px): Compact 7-Day Jump Ribbon (weekday + day + dot)"]
  RIBBON --> GRID["Left-to-Right 7-Day Columns (Desktop: 7-col CSS Grid | Mobile: snap-scroll rail)"]
  GRID --> FOOTER["Further Ahead Bar (only when week has items AND more exist after window_end)"]
```

*(Note: `DailyReminderBanner` is intentionally **not** rendered inside `Calendar` mode—only in `Queues` mode—so `Calendar` stays uncluttered and day columns start cleanly above the fold on `360×800` mobile.)*

#### 1. Compact Toolbar & Direct Date Jump
- **Window navigation:** `←` (`-7d`), tappable **Date Range button** (`May 12 – May 18` — opens a compact native date picker to jump directly to any date by setting `window_start = chosenDate`), `→` (`+7d`), and a compact **`Today`** button (shown whenever `window_start !== today`, including inside the compact mobile toolbar so returning to Today is always 1 tap).
- **Contextual Filters:**
  - **Desktop (`>= 768px`):** Inline kind pills (`All`, `Scheduled`, `Check-ins`, `Gate Unlocks`), `Conflicts (N)` pill (shown only when `total_conflict_count > 0`), plus `Filter` dropdown (`Space`, `Contact`, `Bundle`, `Priority`, and **`Show completed`** toggle, default off) via `useDismissiblePopover`.
  - **Mobile (`< 768px`):** Single-row toolbar (`← May 12–18 →` + conditional `Today` chip | `Filter [badge]` | `Bell`) so controls never wrap onto multiple rows; `Conflicts (N)` appears as a compact inline pill only when `total_conflict_count > 0`; kind pills, `Space`/`Contact`/`Bundle`/`Priority`, and **`Show completed`** live cleanly inside the `Filter` bottom sheet (`--z-sheet`).
- **Reminders Bell Button:** Opens `ReminderSettingsPopover` (desktop `--z-dropdown`) / `ReminderSettingsSheet` (mobile `--z-sheet`).

#### 2. Conditional Overdue Strip (`date < today`)
- Rendered only when `overdue.length > 0`.
- **Mobile (`< 768px`):** Defaults to a **1-line collapsed bar** (`"3 overdue · Show"`) so the 7-day jump ribbon and day columns start immediately above the fold; tapping expands the overdue list inline.
- **Desktop (`>= 768px`):** Expanded by default (capped at top 3 cards inline with `"Show all N"` toggle).
- Clicking a past day column's `"N overdue — see Overdue above"` link expands the Overdue strip (if collapsed) and scrolls it into view.

#### 3. Left-to-Right 7-Day Columns
- **Desktop (`>= 768px`):** 7 equal-width side-by-side columns (`grid-template-columns: repeat(7, minmax(0, 1fr))` on wide viewports; on `768px–1024px` mid-width screens, `minmax(180px, 1fr)` inside a self-contained `overflow-x: auto` wrapper so `documentElement` never overflows).
- **Mobile (`< 768px`, including `360×800`):**
  - Compact sticky **7-day jump ribbon** (`position: sticky; top: 0; z-index: var(--z-sticky)`) with 7 day buttons (weekday initial, day number, semantic dot when items exist; tapping smoothly scrolls that column into view).
  - Below it, a **horizontally snap-scrolling column rail** (`overflow-x: auto; scroll-snap-type: x mandatory; max-width: 100%`) where each column is `264px` wide (~73% of `360px`, showing ~1.25 columns to cue left-to-right swiping while maintaining readable cards and **zero document horizontal overflow**).
- **Day Column Header:** Weekday + date (e.g., `Tue · May 14`), highlighted **`Today`** badge + accent top border on `is_today === true`, active item count pill when `> 0`, and subtle **`+`** button (opens Quick Capture pre-filled with `Task` and `Scheduled: <column date>`).
- **Past Day Columns (`date < today`):** Styled calmly with muted header. When `overdue_on_date_count > 0`, displays a clickable non-duplicate indicator (`"2 overdue — see Overdue above"`) so past weeks never look mysteriously blank, alongside any muted completed cards when **`Show completed`** is enabled.
- **Empty Day Column (future/today with 0 items):** Calm minimal indicator (muted dash—zero repetitive CTA clutter).

#### 4. Day Card Anatomy, Safe Inline Actions & Unified Reschedule
Every `CalendarCard` (in both `Overdue` and `days`) is clickable (opens `EntityInspectionDrawer`) and renders:
- **Line 1 (Kind & Priority):** Kind pill (`Scheduled`, `Check-in`, `Gate Unlocks`, or coalesced `Scheduled · Check-in` / `Gate Unlocks · Check-in`), `effective_priority` badge (`P0`–`P3`), and `Unlocks N` badge when `blast_radius_total >= 2`. Completed cards (`is_completed === true`) show a muted **`Done`** / **`Unlocked`** badge with strikethrough title and no action buttons.
- **Line 2 (Title):** Entity title (inner-span safe truncation / 2-line clamp with full `title` attribute).
- **Line 3 (Compact Context):** Primary `Space` chip or linked `Contact` name, plus plain-language state pills where relevant (`"2 subtasks open"`, `"1 sub-gate locked"`, or `"Ready to unlock"`).
- **Line 4 (Date-Clash Warning vs. Calm Blocked Context — conditional):**
  - **When `conflict !== null` (true date inversion — `--color-status-nudge-*` / `--color-status-overdue-*`):** Always names the blocker explicitly and includes `+K more` when `additional_blocker_count > 0`:
    - Gate clash: *"Blocked by `<Gate Title>` (unlocks May 18)"* (plus `"· +1 more"` if applicable)
    - Task clash: *"Blocked by `<Task Title>` (scheduled May 16)"* (plus `"· +1 more"` if applicable)
    - Tapping the pill inspects that blocking entity directly.
  - **When `conflict === null && blocked_context !== null` (calm non-conflict blocked cue — neutral `--color-status-blocked-*`):**
    - *"Waiting on `<Blocker Title>`"* (plus `"· +K more"` if applicable), tappable to inspect the blocker. Clearly distinct from a date clash and does **not** trigger the `Conflicts` filter or toggle badge.
- **Inline Quick Actions (Unified & Safe Across ALL Active Cards — `Overdue` AND `days`):**

| Card Kind / State | Primary Action | Secondary Action | Safety Rule |
| :--- | :--- | :--- | :--- |
| **`Scheduled`** leaf task (`open_child_count === 0`, `!is_blocked`) | **Reschedule** | **Done** | 1-tap `Done` with `[Undo]` (mirrors `Focus` Queues). |
| **`Scheduled`** blocked task (`is_blocked === true`) | **Reschedule** *(includes 1-tap `Move after blocker` when `conflict !== null`)* | — | Never allows completing blocked work (`docs/domain-model.md`). |
| **`Scheduled`** parent task (`open_child_count > 0`) | **Reschedule** | — | Quick `Done` omitted/disabled with `"N subtasks open"` pill (`docs/domain-model.md` §5.4). |
| **`Check-in`** only (`Task` or `Gate`) | **Reschedule** | **Clear check-in** | Sets `follow_up_date = null` with `[Undo]` — **never** closes the task or unlocks the gate! |
| **`Gate Unlocks`** (`Gate`) | **Reschedule** | **Unlock Gate** *(only when `is_ready_to_unlock === true`)* | Unlocks only when allowed (§5.4); otherwise Reschedule only. |
| **Coalesced card** (`Scheduled · Check-in` or `Gate Unlocks · Check-in`) | **Reschedule** *(prompts which date to change)* | **Done** *(leaf unblocked task)* or **Unlock Gate** *(ready gate)* | Never silently mutates the wrong date field. |

- **Unified Inline `Reschedule` Popover Contract:**
  - Anchored via `useDismissiblePopover` (desktop `--z-dropdown`) / bottom sheet (mobile `--z-sheet`).
  - **Target selector (shown ONLY on coalesced cards):** Radio/pill row choosing `Scheduled date` *(default)*, `Check-in date`, or `Both` for a Task (or `Unlock date` *(default)*, `Check-in date`, or `Both` for a Gate). Selecting `Both` applies a single atomic `updateTask` / `updateGate` mutation reverted by one `[Undo]`.
  - **1-tap conflict fix (shown ONLY when `conflict !== null`):** Primary button **`Move after blocker (<recommended_clear_date>)`** — updates `scheduled_date` to `conflict.recommended_clear_date` in 1 tap with `[Undo]`, clearing every dated clash immediately.
  - **Explicit preset dates (always anchored to `today`, displaying the resolved date):**
    - `Today (<date>)`
    - `Tomorrow (<date>)`
    - `+3d (<date>)`
    - `+1w (<today + 7d>)`
  - **Custom & Clear:** Native `<input type="date">` picker + **`Clear date`** button (`null`, with `[Undo]`). When clearing a `Gate`'s `unlock_date` (or `Both`), displays a 1-line reassurance: *"Removes the unlock date; the Gate stays locked (tracked in Focus → Waiting → Passive Watch if passive and dateless)."*
  - **Off-week destination cue:** Whenever Reschedule or `Move after blocker` moves a card to a date outside the currently visible `[window_start, window_end]` range, the confirmation toast includes a 1-tap **`View <Date>`** jump action alongside **`[Undo]`** (e.g., *"Moved to May 20 · [View May 20] · [Undo]"*) so the rescheduled card never feels lost.
- **Hover / Click-Pinned Related-Card Highlighting (Zero Gantt Arrows):**
  - Hovering a card on desktop—or clicking/tapping its subtle **Link/Chain toggle** (available on **both** desktop and mobile to pin/unpin the highlight)—calls `getRelatedCalendarEntityIds` across all visible cards (`overdue` + `days`):
    - Upstream dated cards in the visible window receive a calm **`Blocks this`** ring (`--color-calendar-related-upstream`).
    - Downstream dated cards in the visible window receive a calm **`Waits on this`** ring (`--color-calendar-related-downstream`).
    - Sibling cards of the **same entity** on another visible day (e.g., a Task's May 12 Check-in and May 14 Scheduled card) receive a subtle **`Same item`** highlight.
    - Unrelated cards softly dim so temporal dependency order pops without drawing cross-column arrows.
  - Every card popover/footer also offers 1-tap **`View in Graph`** navigating to `#/graph?focus=<entityId>`.

#### 5. Sparse-Week, Further Ahead & Empty Calendar States
- **Empty Household Calendar (`total_unfiltered_dated_count === 0`):**
  - Hides empty 7-day columns and unused filter bars; renders a calm onboarding card explaining what appears here (*"Planned task dates, follow-up check-ins, and Gate (external hold) unlock dates appear here as a 7-day strip"*):
    - When `active_undated_task_count > 0`: Primary **`Schedule Existing Task`** (opens a lightweight searchable picker of active undated tasks → pick date → commits immediately with `[Undo]`) + Secondary **`+ Schedule New Task`** (opens Quick Capture with `Task` + `scheduled_date = today`).
    - When `active_undated_task_count === 0`: Primary **`+ Schedule New Task`** + Secondary **`Return to Queues`**.
- **Empty Current Week (dated items exist outside this week):**
  - Rendered **in place of** the 7 empty columns (and hiding the separate bottom `Further Ahead` bar so there are **never** blank grids or duplicate jump prompts) strictly when `days.every(d => d.cards.length === 0 && d.overdue_on_date_count === 0)` (so past weeks with `overdue_on_date_count > 0` keep their per-day `"N overdue — see Overdue above"` column indicators):
    - Headline: *"Nothing dated May 12 – May 18"*
    - On blank past weeks (`window_end < today`) while `include_completed === false`, includes a 1-tap **`Show completed`** button to inspect finished work from that week.
    - Up to 3 earliest upcoming preview rows from `further_ahead.preview_items` (e.g., `May 28 · Annual HVAC Filter Check — [Jump]`) plus a 1-tap **`Jump to <nearest_date>`** button (or **`Back to Today`** when browsing past/future weeks).
- **Non-Empty Week with Additional Future Items:**
  - Displays a single compact **`Further Ahead`** footer below the 7-day strip: *"3 more dated items after May 18 — Next: May 24 (Delivery Window)"* with a 1-tap **`Jump to May 24`** button.

---

## 5. Integration Across Existing Views (`Quick Capture`, `Entity Detail`, `Focus Queues`, `DataBackupMenu`)

### 5.1 Quick Capture (`src/ui/capture/QuickCaptureDrawer.tsx`)
- When capturing a **`Task`**, add a **`Scheduled`** (`scheduled_date`) chip alongside **`Check-In`** (`follow_up_date`), with clear non-overlapping plain-language hints:
  - **`Scheduled`** (`scheduled_date`) — *"Planned visit, work, or drop-off date — can still be done early"*
  - **`Check-In`** (`follow_up_date`) — *"Reminder date to follow up"*
  - *(For **`Gate`**)* **`Unlock Date`** (`unlock_date`) — *"Date when an external hold or availability window opens — blocks dependent work until unlocked"*
- Presets inside the `Scheduled` picker: `Today`, `Tomorrow`, `+3d`, `+1w`, `Pick date`, `Clear` (all anchored to `today` with explicit dates).
- **Context inheritance & `Task → Gate` handoff:** Opening `+ Capture` from a day column (`+` on `Fri · May 15`) pre-attaches `Scheduled: May 15` as a removable chip. If the user switches the entity type from **`Task` → `Gate`** while that date is set, the date carries cleanly into **`Unlock Date: May 15`** (and defaults `Turn` to `Passive / Date-Driven` per `docs/ux-views.md` §6.1), while keeping the full `Gate` chip bar (`Unlock Date`, **`Check-In Date`**, `Turn`, `Priority`, `Blocked By`, `Contact`) available so the user can add a `Check-In Date` right inside Quick Capture. Switching to `Deliverable` or `Contact` hides the date chip cleanly without losing the typed title. All transient chips reset on post-save.

### 5.2 Entity Detail (`src/ui/overlays/EntityInspectionDrawer.tsx`)
- In the **Details & Metadata** section of a `Task` Detail view, add a **`Scheduled Date`** field alongside `Check-In Date` with inline date picker + quick presets (`Today`, `Tomorrow`, `+1w`, `Clear`) and helper text: *"Planned visit or work date — can still be prepped or finished early."*
- **Date-Clash Warning Banner (`conflict !== null`):** Displayed in the **State & Blocking Banner** area when a scheduled `Task` has a true date inversion—naming the latest conflicting blocker (plus `+K other blockers` if applicable) with 1-tap **`Move to <recommended_clear_date>`** and **`Inspect Blocker`** buttons.
- **Deferral notice:** If a user defers a `Task` that has a `scheduled_date` (or `follow_up_date`), the deferral confirmation / `[Undo]` toast notes calmly: *"Deferred — hidden from Calendar and reminders until resumed."*
- In `Gate` Detail, no `scheduled_date` field is added (`Gate` keeps `Unlock Date` and `Check-In Date`).

### 5.3 Focus Operational Queues (`src/ui/focus/QueueRow.tsx`, `DoNowSegment`, `WaitingSegment`, `BlockedSegment`)
- **Zero §5.6 queue-routing changes:** Setting `scheduled_date` never alters `is_blocked` or moves a `Task` out of `Actionable Now`, `Waiting on Third Parties`, or `Blocked`.
- **Quiet `Scheduled Ahead` Band in `Do Now`:** Within `Actionable Now`, active unblocked `My Turn` tasks with `scheduled_date !== null && scheduled_date > today` are grouped cleanly into a calm bottom subsection **`Scheduled Ahead (N)`** (*"Planned for a future day — still open if you want to prep or finish early"*, collapsible, expanded by default when `<= 3` items and collapsed when `> 3` items or toggled). This keeps today's work focused while explaining why future-dated tasks stay available instead of tempting users to defer them off the Calendar.
- **Subtle `Scheduled` row chip:**
  - Active tasks in `Do Now`, `Waiting`, and `Blocked`:
    - `scheduled_date < today` → `Scheduled · Overdue (May 10)` (`overdue` tone)
    - `scheduled_date === today` → `Scheduled · Today` (`calendar` tone)
    - `scheduled_date > today` → `Scheduled · May 14` (`neutral` tone; calm muted treatment)
    - Blocked task with `conflict !== null` → `Scheduled May 14 · date clash` (`nudge` tone)
  - **Deferred tasks in `Blocked & Parked → Deferred`:** Suppress red overdue styling on preserved `scheduled_date` / `follow_up_date` chips (render muted neutral `Paused · May 10` or omit urgency styling) so parked work never looks urgent.
- **In-App Daily Reminder Banner (`Queues` mode only):** Shown at the top of `Focus → Queues` when `evaluateReminders` has due/overdue/tomorrow items and the banner hasn't been dismissed for `today`. Includes `digest_headline`, primary **`Open Calendar`** button, and **`Dismiss`** button (dismisses for `today`). Hidden inside `Calendar` mode.

### 5.4 Reminder Settings (`DataBackupMenu` & Calendar Toolbar)
- Adds a compact **`Reminders`** row inside `DataBackupMenu` (showing `"In-app active"` vs `"Browser alerts on"` vs `"Browser alerts blocked"`) AND a bell button in the Calendar toolbar opening the shared `ReminderSettingsPopover` / mobile sheet:
  - **In-app reminders:** Calm 1-line status (*"In-app calendar badges and daily summary are always on"*) + **`Scheduled heads-up`** selector (`Day before & day of` *[default, `lead_days = 1`]* vs `Day of only` [`lead_days = 0`]).
  - **Browser alerts (opt-in):** Master switch (`browser_notifications_enabled`) + honest plain-language disclosure (§3.2) + browser-only category checkboxes (**always interactive even while the master switch is off**, with hint *"Applies once Browser alerts are enabled"* when off):
    - `Scheduled tasks` (default on)
    - `Follow-up check-ins` (default on)
    - `Gate (external hold) unlocks` (default on)
  - **Test browser alert** button (enabled only when browser notifications are granted) so the user can verify OS notification delivery immediately on that device.

---

## 6. UI & Visual Invariants

Per [`docs/design-system.md`](../design-system.md) §5.1, every visual surface introduced by this spec obeys the following machine-checkable invariants:

- **Tokens & Themes:**
  - Reuses existing semantic status tokens in [`src/ui/styles/tokens.css`](../../src/ui/styles/tokens.css) (`--color-status-overdue-*`, `--color-status-nudge-*`, `--color-status-calendar-*`, `--color-status-blocked-*`, `--color-status-ready-*`, `--color-priority-p0..p3-*`, `--color-surface*`, `--color-border*`, `--color-ink*`).
  - Adds **five** light/dark paired tokens to `:root` and `@media (prefers-color-scheme: dark)` in `src/ui/styles/tokens.css` (all meeting WCAG AA ≥ 4.5:1 contrast with their paired text/surface tokens):
    - `--color-calendar-today-bg` / `--color-calendar-today-border` (subtle highlight for `Today`'s day column)
    - `--color-calendar-related-upstream` / `--color-calendar-related-downstream` / `--color-calendar-related-same` (distinct highlight rings for upstream blockers, downstream dependents, and same-entity sibling-day cards).
  - Zero hardcoded `#hex` / `rgb()` / `hsl()` values in any `src/ui/calendar/*.module.css` file.
- **Elevation & Fixed Chrome:**
  - `Focus` `Queues | Calendar` switcher, `Queues` Daily Reminder Banner, Calendar toolbar, Overdue strip, day columns, and Further Ahead bar are all **in-flow** (zero new `position: fixed` surfaces).
  - Mobile 7-day jump ribbon uses `position: sticky; top: 0; z-index: var(--z-sticky);` inside the `Focus` scroll container (strictly below `--z-header = 30`).
  - Desktop `ReminderSettingsPopover`, Calendar filter dropdown, Date Jump popover, and inline `Reschedule` popover use `useDismissiblePopover` at `--z-dropdown` (`50`).
  - Mobile `ReminderSettingsSheet`, Calendar filter sheet, `Schedule Existing Task` picker, and inline `Reschedule` sheet use `--z-sheet` (`60`) anchored above `AppShell.bottomNav` with `--mobile-bottom-clearance` and horizontal/vertical clearance from `AppShell.fab` (`--z-fab = 45`).
  - Bottom content in `Calendar` view preserves bottom clearance above `AppShell.bottomNav` and `AppShell.fab` on `360×800` mobile.
- **Responsive Geometry & Stress States (`360×800` mobile & `1280×800` desktop):**
  - `Queues | Calendar` segmented control uses `[role="tablist"]` with `align-items: stretch` so both tabs share equal height (`|h1 - h2| <= 1px`) even when `Calendar` displays a multi-word alert badge (e.g., `2 overdue` or `1 date clash`) on `360px` mobile.
  - On `360×800` mobile, hiding `DailyReminderBanner` inside `Calendar`, collapsing `Overdue` to a 1-line bar, and keeping the toolbar to 1 compact row guarantees that the 7-day jump ribbon and the start of Today's day column render **above the fold** (within the initial `800px` viewport height).
  - All primary buttons, day-ribbon cells, and quick actions meet `--touch-target-min` (`44px`).
  - **Zero document horizontal overflow** (`document.documentElement.scrollWidth <= document.documentElement.clientWidth`): the mobile 7-day rail scrolls horizontally strictly inside its own `overflow-x: auto; max-width: 100%;` container.
  - Card titles and blocker names truncate safely via inner `<span>` ellipsis or `line-clamp` (never combining `display: flex` with `text-overflow: ellipsis`), with zero bounding-box overlap between sibling pills.
- **UI Audit Registry (`e2e/ui-audit-scenarios.ts`):**
  - Extend `buildSampleHouseholdGraph` (`src/ui/state/sampleHousehold.ts`) with synthetic `scheduled_date` items (including 1 today, 1 overdue, 1 upcoming in the 7-day window, 1 blocked task with a `Gate` date clash, 1 completed task with preserved `scheduled_date`, and 1 further-ahead task > 7 days out) so real-browser audits test populated stress states.
  - Register three new scenarios in `UI_AUDIT_SCENARIOS` (audited across `light`/`dark` × `360×800` mobile / `1280×800` desktop + concurrent `PwaUpdateBanner`):
    1. `focus-calendar` — `Focus → Calendar` populated with collapsed mobile Overdue bar / expanded desktop Overdue strip, 7-day columns, date-clash pill, and Further Ahead footer.
    2. `focus-calendar-reminders-popover` — `Focus → Calendar` with `ReminderSettingsPopover` / sheet open.
    3. `focus-calendar-reschedule-popover` — `Focus → Calendar` with inline `Reschedule` popover/sheet open on a conflicted scheduled task.

---

## 7. Testing Strategy (TDD — Red → Green → Refactor)

- **Pure Domain (`src/domain/`, Vitest, ≥ 90% coverage):**
  - `Task.scheduled_date` creation, update, clearing (`null`), invalid `IsoDate` rejection, non-blocking invariant (setting future/past `scheduled_date` never alters `is_blocked`, `blocking_reasons`, `G_prec`, `effective_priority`, or §5.6 queue membership), resolution/deferral preservation + active exclusion.
  - Schema migration (`vN → vN+1` idempotency, `seedNormalization` allowlist + default `null`, unknown field rejection on older versions).
  - `buildCalendarViewModel`: overdue vs today vs window vs further-ahead partitioning, same-entity same-day coalescing, `include_completed` (`done`/`unlocked` included in `days` only, `canceled` always excluded), `overdue_on_date_count` on past days without card duplication, intra-day deterministic sorting, parent subtask counts, and all filter combinations.
  - `computeScheduleConflict`: unified Gate + Task max-date selection (later prerequisite Task beats earlier Gate; tie-break Gate before Task), `recommended_clear_date` (`unlock_date` for Gate, `scheduled_date + 1d` for Task, max across all conflicts), `additional_dated_conflict_count` and `additional_blocker_count`, ancestor parent exclusion (no subtask-vs-parent false clash while inheriting parent blockers), deferred prerequisite exclusion from dated clashes, and fallback to calm `blocked_context` (clearing `conflict`) once rescheduled past all dated blockers.
  - `getRelatedCalendarEntityIds`: upstream/downstream $G_{\text{prec}}$ filtering + `same_entity_card_ids` cross-day linking.
  - `evaluateReminders` & `buildBrowserNotificationBatch`: same-entity same-day coalescing (`1` count / `1` alert), decoupled in-app vs browser-only category toggles, `scheduled_lead_days` `0` vs `1`, `app_badge_count` (`overdue + today`) vs notification batch parity, `"CasaOps — Upcoming Schedule"` vs `"CasaOps — Today's Schedule"` title rule, and `>= 3` summary collapse.
- **Storage (`src/storage/`, Vitest):**
  - `reminderPreferences` read/write round-trip, daily ledger auto-reset when `today` changes, `Clear Local Data` ledger reset, graceful fallback when `localStorage` throws.
- **UI Components & Integration (`src/ui/`, React Testing Library):**
  - `Queues | Calendar` mode switch + hash route sync (`#/focus/calendar`, `?start=`, invalid `start` normalization) + last-segment restoration.
  - Compact toolbar + direct date-picker jump, mobile collapsed Overdue bar + past-day `"N overdue — see Overdue above"` expansion, `Show completed` toggle, merged empty-week card, empty Calendar `Schedule Existing Task` picker, hover & click-pinned chain/same-entity highlighting, and `View in Graph`.
  - Unified inline `Reschedule` across all cards (`Today`, `Tomorrow`, `+3d`, `+1w = today + 7d`, `Move after blocker`, coalesced target selector, Gate clear reassurance, `[Undo]`), safe quick actions (`Clear check-in` without closing task, disabled `Done` on open parent tasks).
  - Quick Capture `Scheduled` chip + `Task → Gate` date transfer; `Task` Detail `Scheduled Date` + clash banner; `Do Now` quiet `Scheduled Ahead` band + suppressed overdue chips on deferred tasks in `Blocked & Parked`.
  - `DailyReminderBanner` (shown in `Queues`, hidden in `Calendar`, per-day dismissal) and `ReminderSettingsPopover` permission flows (`default` → `granted`/`denied`, pre-`denied`, unsupported browser, decoupled browser toggles, mocked `Notification` collapse).
- **Real-Browser E2E (`e2e/`, Playwright + `@axe-core/playwright`):**
  - `focus-calendar`, `focus-calendar-reminders-popover`, and `focus-calendar-reschedule-popover` across `light`/`dark` × `360×800`/`1280×800` + concurrent `PwaUpdateBanner` (zero axe contrast violations, uniform tab heights, zero document horizontal overflow, day columns starting above the fold on `360×800`, non-occluded interactive buttons).
  - End-to-end user flow: schedule a blocked `Task` before a `Gate.unlock_date` → verify clash pill on Calendar → tap `Reschedule → Move after blocker` → verify clash clears and persists across reload.

---

## 8. Acceptance Criteria

1. **AC-1 (Non-Blocking `Task.scheduled_date` Invariant):** `Task` accepts an optional Gregorian date-only `scheduled_date: IsoDate | null` (no time-of-day or end-date fields). Setting, changing, or clearing `scheduled_date` **never** enters $G_{\text{prec}}$, **never** changes `is_blocked`, `blocking_reasons`, or `Gate` blocking semantics, **never** removes a task from its §5.6 operational queue, and **never** blocks early completion.
2. **AC-2 (Schema Migration & Validation):** Invalid `scheduled_date` values fail with `INVALID_DATE`. Persisted snapshots bump `SCHEMA_VERSION` by `+1` with an idempotent migration defaulting missing `scheduled_date` to `null` and strict `seedNormalization` allowlist enforcement.
3. **AC-3 (Focus `Queues | Calendar` Placement & Routing):** `Focus` exposes a top-level `Queues | Calendar` switcher preserving the 3-pillar nav (`Focus | Explore | Graph`) and bookmarkable hash route `#/focus/calendar` (with optional `?start=YYYY-MM-DD` and `?inspect=<id>`). Switching back to `Queues` restores the previous Focus segment.
4. **AC-4 (Left-to-Right 7-Day Strip, Past Weeks & Sparse/Empty States):** `Calendar` renders a 7-day rolling left-to-right strip (`1 column = 1 day`, starting on `Today`) with `←` / tappable date-jump range / `→` / `Today`, conditional Overdue strip (collapsed 1-line bar on mobile), same-entity same-day coalescing, non-duplicate past-day overdue indicators, optional `Show completed` (`done`/`unlocked` only, `canceled` excluded), merged empty-week + Further Ahead jump card, and an empty-Calendar `Schedule Existing Task` + `+ Schedule New Task` CTA.
5. **AC-5 (Accurate Date-Clash Conflicts & Dependency Highlighting):** `computeScheduleConflict` evaluates one unified pool of unresolved upstream `Gate.unlock_date` and non-deferred `Task.scheduled_date` (excluding ancestor parent tasks and deferred dates), picks the latest conflicting blocker, reports additional conflict/blocker counts, computes `recommended_clear_date`, and clears `conflict` into calm `blocked_context` once rescheduled past all dated blockers. Hovering or click-pinning a card highlights related upstream, downstream, and same-entity cross-day visible cards without Gantt arrows, and offers 1-tap `View in Graph`.
6. **AC-6 (Unified Safe Inline Actions, Reschedule & Cross-View Integration):** All active Calendar cards support inline `Reschedule` (`Today`, `Tomorrow`, `+3d`, `+1w = today + 7d`, 1-tap `Move after blocker`, coalesced target date selector, `Clear` keeping Gates locked, all `[Undo]`-able). Check-in cards offer `Clear check-in` (never `Done`); open parent tasks omit quick `Done`. Quick Capture transfers day-column dates from `Task → Gate`; `Do Now` groups future-scheduled tasks into a quiet `Scheduled Ahead` band; deferred tasks suppress red overdue styling.
7. **AC-7 (Coalesced In-App Cues & Count-Consistent Browser Notifications):** `evaluateReminders` coalesces same-entity same-day cues (`1` count / `1` alert), keeps in-app cues always active regardless of browser-alert category toggles, aligns `app_badge_count` (`overdue + today`) with notification breakdown text and title (`"CasaOps — Upcoming Schedule"` vs `"CasaOps — Today's Schedule"`), deduplicates per `(entity_id, target_date, today)`, collapses `>= 3` unnotified items into 1 summary notification, stores prefs/ledger strictly in per-device `localStorage`, never auto-prompts for permission, and states local-only open/reopen limits plainly without misleading iOS Home Screen advice.
8. **AC-8 (Visual Invariants & Mobile Ergonomics):** On `360×800` mobile, hiding the Daily Reminder Banner inside `Calendar`, collapsing Overdue to 1 line, and using a 1-row toolbar places the 7-day jump ribbon and day columns above the fold with zero document horizontal overflow, equal tab heights on `Queues | Calendar`, ≥ `44px` touch targets, and WCAG AA contrast in `light` and `dark` themes across all §6 `e2e/ui-audit-scenarios.ts` scenarios.
9. **AC-9 (Post-Renovation Maintenance Readiness):** Calendar projection and reminder evaluation depend strictly on `Task.scheduled_date`, `follow_up_date`, and `Gate.unlock_date` with zero renovation-specific hardcoding, ready for Issue `#19` recurring maintenance tasks to populate `scheduled_date` directly.

---

## 9. Companion Spec Updates Required at Implementation Time

When implementing `#18`, update the following companion documents in the same PR (or slice PRs):
- [`docs/domain-model.md`](../domain-model.md) — add optional non-blocking `scheduled_date` to §3.4 `Task` and note its strict separation from `Gate` blocking (§5.3, §6.1).
- [`docs/ux-views.md`](../ux-views.md) — update §4 (`Focus` `Queues | Calendar` toggle, `Scheduled Ahead` subsection in `Do Now`, Daily Reminder Banner in `Queues`, subtle `Scheduled` row chip), §5.2 (`Task` Detail `Scheduled Date` field), and §6.1 (Quick Capture `Scheduled` chip + `Task → Gate` date handoff). *(§10.2 extension slot pointer already updated.)*
- [`docs/specs/domain-engine.md`](./domain-engine.md) — document `Task.scheduled_date`, `src/domain/calendar.ts`, and `src/domain/reminders.ts` exports.
- [`docs/specs/local-storage-and-backup.md`](./local-storage-and-backup.md) — document `SCHEMA_VERSION` increment, migration step, and per-device `localStorage` reminder keys excluded from backups.
- [`docs/specs/operational-queues-ui.md`](./operational-queues-ui.md) — document the `Queues | Calendar` header switcher, `Scheduled Ahead` band, `DailyReminderBanner`, and `Scheduled` chip on `QueueRow`.

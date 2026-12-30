# CasaOps — UX Views & Navigation (High-Level Specification)

## 1. Purpose, Scope & Guiding Principles

This document is the second foundational specification for **CasaOps**, bridging [`docs/domain-model.md`](./domain-model.md) to concrete operational views, multi-perspective navigation, and graph-powered workflows.

It intentionally stays **high-level**: it defines information architecture, view boundaries, state framing, sorting rules, vocabulary translation, and interaction contracts—**without** prescribing pixel grids, color palettes, typography, or CSS design-system details. Detailed component specs and acceptance tests belong in per-feature specs under `docs/specs/` (see Section 10).

> **Privacy note:** All examples in this document are synthetic and anonymized. Real household data stays strictly outside Git in local storage.

### Core UX Principles
1. **Calm operational clarity:** The home view must answer three daily questions in seconds—*What can I act on right now? What am I waiting on? What unlocks the most work?*—without forcing the homeowner to parse a raw graph.
2. **Intent over graph jargon:** Preserve the 6 domain entities as clear mental concepts, but translate all 7 typed graph edges and operational ownership states into natural, intent-driven actions that prevent modeling anti-patterns (`docs/domain-model.md` §6).
3. **Mobile-first on-site ergonomics:** Capturing a note while walking through the house, launching vendor outreach, or flipping `ball_in_court` must take under 5 seconds (1-tap optimistic updates with non-blocking refinement).
4. **Explainable computed state:** Nothing silently disappears or turns "blocked" without a human-readable explanation—including future calendar gates, delegated umbrella gates, parent rollup tasks, deferred conflicts, and canceled prerequisites.
5. **Offline-first local hygiene:** Every screen works 100% offline on local storage, paired with transparent backup freshness and safe restore guardrails until Phase 2 sync is introduced.

---

## 2. Global Navigation & Information Architecture

To prevent mobile cognitive overload while preserving full access to the household graph, top-level navigation is capped at **3 primary pillars plus 1 universal capture trigger**:

| Primary Destination | Role | Mobile Navigation | Desktop Navigation |
| :--- | :--- | :--- | :--- |
| **`Focus`** *(Default Home)* | Daily operational queues partitioned into 3 calm segments (`Do Now`, `Waiting`, `Blocked & Parked`) | Bottom tab 1 | Left rail item 1 |
| **`Explore`** | Multi-perspective hub across all 6 entities (`Space`, `Gate`, `Deliverable`, `Task`, `Bundle`, `Contact`) | Bottom tab 2 (opens calm 6-entity segmented hub defaulting to `Space` on first visit and remembering last-visited perspective) | Left rail item 2 (with quick entity sub-links) |
| **`Graph`** | Interactive dependency explorer (*Lineage / Ego-Chain* default on mobile; *DAG Canvas* default on desktop) | Bottom tab 3 | Left rail item 3 |
| **`+ Capture`** | Context-aware Quick Capture drawer reachable from any screen | Floating action button (FAB) | Persistent primary button + keyboard shortcut |

### Global Utility Header
Available unobtrusively across views:
- **Quick Search / Jump:** Instant local search across **all 6 core entities plus `Fixture`s** (`Space`, `Gate`, `Deliverable`, `Task`, `Bundle`, `Contact`, `Fixture`) by title, name, kind, or trade.
- **Data & Backup Menu:** Shows local-only offline status, explicit unexported-change freshness indicator (e.g., *"Up to date"* vs. *"6 unexported changes"*), last JSON export timestamp, and direct actions for JSON Export/Import (including optional floor plan media export and storage-only media import per `docs/specs/house-blueprint-map.md` §7.3).

### Responsive Detail Presentation
- **Mobile:** Selecting any entity opens a focused full-screen detail view with a **back stack** so cross-entity jumps (`Task → Deliverable → Space → Fixture → Bundle → Contact`) remain effortless.
- **Desktop:** Selecting any entity opens a persistent side detail drawer alongside the active queue, explorer list, Blueprint Map, or DAG canvas, maintaining its **own internal back-navigation stack** (with Back button and expand-to-full-page option) so cross-entity jumps never lose context.

---

## 3. Domain-to-UI Vocabulary & Edge-to-Intent Translation

### 3.1 Entity Visibility & Modeling Disambiguation
CasaOps keeps all **6 core entity names** visible (`Space`, `Gate`, `Deliverable`, `Task`, `Bundle`, `Contact`) plus **`Fixture`** (permanent room components surfaced inside `Explore → Space` (`List | Map`), `Space` Detail, Quick Search, and `EntityInspectionDrawer`, per `docs/specs/house-blueprint-map.md`) so the UI, documentation, and user mental model stay consistent. Pickers and empty states pair each term with a brief plain-language hint:

| Domain Entity | Plain-Language Hint in UI |
| :--- | :--- |
| `Space` | Physical room or zone (e.g., *Bath 1*, *Garage*) — switchable between `List` and `Map` (`#/explore/space/map`) |
| `Fixture` | Named permanent room component (appliance, cabinetry, plumbing, lighting, etc.) belonging to a `Space` |
| `Gate` | External blocker, approval, or future unlock date *(strictly `locked` or `unlocked`—never canceled)* |
| `Deliverable` | Physical outcome or installation to exist in the house |
| `Task` | Concrete action to execute, quote, buy, or research |
| `Bundle` | Cross-room vendor combo, purchase batch, or coordinated work window *(groups items without blocking them)* |
| `Contact` | Vendor, contractor, utility provider, or helper |

> **Date-hold modeling note:** A `Gate` blocks downstream work until unlocked (e.g., an upcoming travel return date modeled with `unlock_date` and `ball_in_court = none`, placing any optional start-date context in `description`), whereas a `Bundle` (`work_window`) only groups coordinated items and never propagates blocking.

### 3.2 Translating the Typed Edges into UI Intent
Users **never** interact with a raw edge dropdown. Every screen creates the right edge automatically from context and intent:

| Domain Edge | Underlying Direction | UI Intent & Primary Affordance | Anti-Pattern Guardrail |
| :--- | :--- | :--- | :--- |
| `PARENT_OF` | `Space → Space`, `Task → Task`, `Gate → Gate` | *"Add sub-space"*, *"Add subtask"*, *"Add phased sub-gate"* inside the parent's detail view | Disabled as a child creation affordance on `discovery` tasks; redirects user to **Expand into Follow-up Work** (`docs/domain-model.md` §6.2) |
| `IN_SPACE` | `Deliverable \| Task → Space` | *"Location / Space"* chip picker (multi-select; optional for room-agnostic tasks) or **Link on map** onto a room region | Displays inherited spatial context from parent `Task`, fulfilled `Deliverable`, or targeted `Fixture` (`Via fixture`) as read-only chips without duplicating edges |
| `TARGETS` | `Deliverable → Fixture` | Inside a `Deliverable`: *"Fixtures this delivers"* picker; on the Blueprint Map: **Link on map** onto a component region or **+ Add work** on a `Fixture` | Linking a `Task` to a `Fixture` routes through an open `Deliverable` (`FULFILLS` + `TARGETS`) rather than creating direct `Task → Fixture` edges |
| `FULFILLS` | `Task → Deliverable` | Inside a `Deliverable`: *"Work to Deliver This"* (`+ Add` supports both **Create new** and **Link existing** task). Inside a `Task`: *"Delivers"* section | Warns or suggests *"Add prerequisite (`Blocked By`)"* (`DEPENDS_ON`) if the user chooses `discovery` or `outreach` under a `Deliverable` |
| `ADVANCES` | `Task → Gate` | Inside a `Gate`: *"Add action to push / unblock this gate"* | Clearly labels that the action stays **unblocked** while the `Gate` is locked and won't auto-unlock the `Gate` |
| `DEPENDS_ON` | `Gate \| Deliverable \| Task → Gate \| Deliverable \| Task` | **`Blocked By`** (upstream prerequisites) and **`Blocks / Unlocks`** (downstream dependents) pickers | Prevents self-links and obvious cycles in pickers; explains `G_prec` violations in plain language (Section 6.5) |
| `IN_BUNDLE` | `Deliverable \| Task → Bundle` | *"Add to Bundle"* picker on `Deliverable`/`Task` or *"Add items"* inside `Bundle` | Never accepts `Gate`s; reminds user that a `Bundle` groups items without blocking them |
| `HAS_CONTACT` | `Gate \| Task \| Bundle → Contact` | *"Linked Contacts"* picker (with `candidate \| selected \| rejected` role selector on `Bundle`) | Preserves contacts when `ball_in_court` flips; supports read-only `Bundle` contact fallback on `Task`s without duplicating edges (Section 4.2) |

### 3.3 Operational Ownership & Execution-Type Vocabulary
To keep capture and triage intuitive without memorizing raw enum keys, the UI maps ownership and execution types consistently:

- **`ball_in_court` (Turn / Ownership):**
  - `me` → **`My Turn`** *(you can act on this now)*
  - `external` → **`Waiting on External`** *(waiting on a vendor, helper, or provider)*
  - `none` *(`Gate` only)* → **`Passive / Date-Driven`** *(waits for a calendar `Unlock Date` or passive external event with no active owner)*
- **`execution_type` (`Task` only):**
  - `diy` — *Solo work you do yourself*
  - `outreach` — *Messaging, quote requests, or follow-ups*
  - `purchase` — *Buying a defined item or material*
  - `vendor` — *Work performed by a contractor or service provider*
  - `coordination` — *Logistics, deliveries, handoffs, or site access*
  - `discovery` — *Research or scoping expected to expand into follow-up steps*
  - unset (**`TBD`**) — *Not decided yet (safe quick-capture default)*

---

## 4. Operational Queues, Calendar & Routines (`Focus` View)

`Focus` preserves the 3-pillar navigation cap (`Focus | Explore | Graph`) while exposing a compact top-level **`Queues | Calendar | Routines`** mode switcher:
- **`Queues`** *(default)* — maps every deterministic operational state from `docs/domain-model.md` §5.6 into **3 top-level segments** (`Do Now`, `Waiting`, `Blocked & Parked`), plus a calm, dismissible **Daily Reminder Banner** at the top of `Queues` (hidden inside `Calendar` and `Routines` modes) whenever due, overdue, or tomorrow-scheduled items exist.
- **`Calendar`** (`#/focus/calendar`) — left-to-right 7-day rolling schedule strip showing scheduled tasks, follow-up check-ins, and `Gate` unlock dates with inline rescheduling, date-clash conflict warnings, strict recurring check-in vs. scheduled action safety, and opt-in browser reminder settings (full spec: [`docs/specs/reminders-and-calendar.md`](./specs/reminders-and-calendar.md)). The `Calendar` tab displays a single calm `CalendarToggleBadge` when overdue, date-clashed, or due-today items exist.
- **`Routines`** (`#/focus/routines`, intentionally badge-free) — dedicated recurring maintenance hub organized into **Due & Overdue**, **Coming Up**, **Waiting on Renovation**, and collapsed **Paused (N)** / **Retired (N)** sections with text search (covering `reference_specs` and retired occurrence notes), `Sort: Next due | Recently done`, `Space`/`Fixture`/`Bundle`/`Contact`/`Schedule type` filters, 1-tap `Mark done` + `[Add note]` + `[Undo]`, and shared `Resume` catch-up (full spec: [`docs/specs/recurring-maintenance.md`](./specs/recurring-maintenance.md)).

- **Calm Segment Header Badges:** Segment tabs stay clean by default and show compact conditional alert badges when attention is needed elsewhere—specifically **`Waiting · N overdue`** (when ≥ 1 item in `Waiting` has `follow_up_date <= today`) and **`Blocked & Parked · N conflicts`** (when ≥ 1 deferred node blocks active unresolved work)—making overdue follow-ups and deferral conflicts visible immediately from `Do Now`.

```mermaid
flowchart TD
  FOCUS["Focus (Daily Home): Queues | Calendar (badge) | Routines"] --> BANNER["Queues Only: Daily Reminder Banner (dismissible per day)"]
  BANNER --> DO_NOW["Segment 1: Do Now"]
  BANNER --> WAITING["Segment 2: Waiting (badge if overdue)"]
  BANNER --> BLOCKED["Segment 3: Blocked & Parked (badge if conflicts)"]
  FOCUS --> CAL["Calendar Mode (#/focus/calendar): 7-Day Left-to-Right Strip"]
  FOCUS --> ROUTINES["Routines Mode (#/focus/routines): Maintenance Hub"]

  DO_NOW --> STRIP_READY["Top Strip (if non-empty, cap 3 + Show all): Ready to Complete / Ready to Unlock"]
  DO_NOW --> STRIP_NEXT["Top Strip (if non-empty, cap 3 + Show all): Needs Next Action"]
  DO_NOW --> STRIP_REVIEW["Top Strip (if non-empty, cap 3 + Show all): Prerequisite Canceled — Review"]
  DO_NOW --> Q_ACTIONABLE["Primary List: Actionable Now (7-day recurring lead window) + Quiet Scheduled Ahead Band"]

  WAITING --> Q_EXTERNAL["Primary List: Waiting on Third Parties (incl. external-turn routines; Overdue pinned)"]
  WAITING --> SEC_UPCOMING["Collapsible Section: Upcoming / Waiting for Date (Date-only Future Gates)"]
  WAITING --> SEC_PASSIVE["Collapsible Section: Passive Watch (Non-delegated Passive Gates)"]

  BLOCKED --> Q_BLOCKED["Primary List: Blocked (incl. dual-blocked & blocked umbrella Gates)"]
  BLOCKED --> SEC_DEFERRED["Collapsible Section: Deferred (auto-expands on active-work conflicts; Resume catch-up for routines)"]
```

### 4.1 Segment 1: `Do Now`
Designed to answer *"What can I move forward right now?"*

1. **High-Priority Top Strips** (rendered only when count > 0; expanded by default; **capped at top 3 items inline with a `"Show all N"` expand toggle** so *Actionable Now* stays visible above the fold on mobile; **unaffected by *Actionable Now*'s contextual filters**):
   - **Ready to Complete / Ready to Unlock** *(strictly requires `is_blocked === false` and `is_effectively_deferred === false`)*:
     - `Task` parents with 0 unresolved children and ≥ 1 `done` child.
     - `Deliverable`s with 0 unresolved `FULFILLS` tasks and ≥ 1 `done` delivery task (`diy | purchase | vendor`).
     - **Umbrella `Gate`s** with ≥ 1 child sub-gate where all child sub-gates are `unlocked` *(evaluated regardless of `ball_in_court` and before `ADVANCES` delegation, per `docs/domain-model.md` §5.6)*.
     - **Leaf `Gate`s** with `ball_in_court === "none"` and `unlock_date <= today` *(evaluated before `ADVANCES` delegation)*.
     - *Primary 1-tap action:* **Mark Done** or **Unlock Gate** (plus tap-through to inspect).
   - **Needs Next Action** *(unblocked active `Deliverable`s, `is_blocked === false`)*—every row displays an explicit reason pill:
     - **`No delivery step yet`** (0 unresolved `FULFILLS` tasks and 0 completed delivery tasks; shows clear progress copy such as `0 delivery steps · 2 prep done` instead of a misleading `2 / 2`): offers **`+ Add Next Step`** (contextual Quick Capture linked to that `Deliverable`) and secondary **`Mark Done`** (opens lightweight confirmation: *"No delivery step recorded — confirm this physical outcome is complete?"*).
     - **`Stalled on deferred work`** (≥ 1 unresolved `FULFILLS` task and all remaining unresolved `FULFILLS` tasks have `is_effectively_deferred === true`): **`Mark Done` is hidden/disabled** because unresolved tasks forbid completion (`docs/domain-model.md` §5.4). Offers tailored actions: **`Resume Deferred Step`** (1-tap resume with `[Undo]` when 1 deferred step exists; opens the deliverable's deferred steps when > 1), **`Defer Deliverable`**, and **`+ Add Next Step`**.
   - **Prerequisite Canceled — Review:**
     - Lists all unacknowledged **active (`is_effectively_deferred === false`)** unresolved **direct** `DEPENDS_ON` dependents that carry a cancellation review flag (Section 6.2)—**including items still blocked by other open prerequisites** so scope checks are never delayed weeks until all blockers clear.
     - Each row explicitly names **which prerequisite was canceled**, shows any remaining blocker badge(s) if still blocked, and offers 1-tap **Dismiss** or tap-through to inspect. *(Deferred dependents do not clutter `Do Now`, keeping their banner visible if opened or resumed.)*

2. **Primary List — Actionable Now:**
   - Unblocked active leaf `Task`s (`todo | in_progress`, `is_blocked === false`, `is_effectively_deferred === false`) with `ball_in_court === "me"`—explicitly **including** parent `Task`s whose children are all `canceled` (0 `done`), which return to active leaf routing (`docs/domain-model.md` §5.4). For **recurring** `Task`s, only `needs_schedule`, due/overdue, within the 7-day lead window (`<= today + 7d`), or `in_progress` routines surface here, while far-future `todo` routines stay calmly in `upcoming_routines` (accessible via a quiet footer link to `Focus → Routines`).
   - Unblocked locked leaf `Gate`s (excluding `Ready to Unlock`, umbrella `Gate`s with locked sub-gates, and delegated `Gate`s) with `ball_in_court === "me"`.
   - **Quiet `Scheduled Ahead (N)` Subsection:** Within `Actionable Now`, active unblocked `My Turn` tasks with `scheduled_date > today` (including recurring routines within the 7-day lead window) group into a calm collapsible bottom subsection (*"Planned for a future day — still open if you want to prep or finish early"*, expanded by default when `<= 3` items and collapsed when `> 3`) so future planned dates never crowd today's work while remaining immediately actionable.
   - **Row anatomy:** Priority badge (`effective_priority`, explicitly annotated **`P1 · inherited`** when elevated above the node's own priority), title, compact context breadcrumb (`Space` / `Fixture` / `Deliverable` / `Parent Task` / `Parent Gate` / `Bundle`), `execution_type` chip (or `TBD`), calm repeat schedule pill (`--color-status-routine-*`) on recurring tasks, subtle **`Scheduled`** chip (`Scheduled · Overdue`, `Scheduled · Today`, `Scheduled · <Date>`, or `Scheduled <Date> · date clash` when a blocked task has a true date inversion; overdue styling suppressed on deferred rows), subtle `Check-In Date` chip when `follow_up_date` is set on a `My Turn` item (gently highlighted if `follow_up_date <= today`), `Unlocks N` badge (when `blast_radius >= 2`), and 1-tap quick actions: **Done / Unlock** (or **Mark done** advancing the cycle on recurring tasks), **Hand Off → External**, and **Quick Contact / WhatsApp** (available directly on the row whenever the item has a direct or `Bundle`-inherited contact with phone/email).
   - **Contextual Filters & Sort Toggle** *(apply strictly to the Actionable Now list)*: `execution_type` (`diy`, `outreach`, `purchase`, `vendor`, `coordination`, `discovery`, `TBD`), `Space`, `Bundle`, `Contact`, `effective_priority`, **High Impact (`Unlocks 2+`)**, plus a lightweight sort toggle: **`Priority First`** *(default)* vs. **`Most Unlocks First`**.

### 4.2 Segment 2: `Waiting`
Designed to answer *"Who do I need to nudge, and what am I calmly waiting on?"*

1. **Primary List — Waiting on Third Parties:**
   - Unblocked active leaf `Task`s (including all-children-canceled parents and external-turn recurring routines with repeat pill + 1-tap **`Mark done`**) and unblocked locked **non-rollup, non-`Ready to Unlock`, non-delegated** `Gate`s with `ball_in_court === "external"`.
   - **Read-Only `Bundle` Contact Fallback:** When a `Task` has 0 direct `HAS_CONTACT` links, the view checks `Task → IN_BUNDLE` first and then `Task → FULFILLS → Deliverable → IN_BUNDLE`:
     - Surfaces all distinct `role = selected` contacts first; otherwise, if 0 `selected` and **exactly 1** `candidate` (or untagged) contact exists, surfaces it as a read-only inherited contact chip (enabling 1-tap outreach and 1-tap *"Link directly"*, and suppressing the *"Assign contact"* hint).
     - If **≥ 2** competing `candidate` contacts exist with no `selected` contact, displays a neutral **`N candidate vendors in <Bundle>`** chip linking to the `Bundle`/picker rather than guessing; `rejected` contacts are never inherited.
     - Items with neither direct nor fallback contacts still surface normally with an *"Assign contact"* hint.
   - **Overdue highlight:** Items with `follow_up_date <= today` are pinned at the top with an explicit overdue indicator.
   - **Contextual Filters:** `Contact`, `Space`, `Bundle`, `effective_priority`.
   - **1-tap quick actions:** **My Turn (`me`)**, **Bump Check-In Date**, **Quick Contact / WhatsApp** (direct or fallback contact), and **Done / Unlock** (or **Mark done** advancing the cycle on recurring tasks).

2. **Collapsible Section — Upcoming / Waiting for Date:**
   - **Default state:** Collapsed with an inline summary header (e.g., *"2 gates · Next: Oct 15"*), and automatically expanded when *Waiting on Third Parties* is empty.
   - **Strict scope:** Dedicated calm framing for **date-only blocked** locked `Gate`s (`unlock_date > today` and **0** unresolved `DEPENDS_ON` edges). Any `Gate` that is *also* blocked by an unresolved `DEPENDS_ON` remains in `Blocked` so operational stalls never hide inside *Upcoming*. If an umbrella `Gate` is date-only blocked, it displays a `"Rollup · X sub-gates locked"` pill.
   - **Row anatomy:** `Gate` title, target `Unlock Date` + countdown (e.g., *"In 12 days"*), `effective_priority`, and a clickable **"Holds N items"** impact pill opening the `Gate`'s downstream list or lineage.
   - **Post-date transition:** Never styled as an error or stall. Once `unlock_date <= today`:
     - A leaf `Gate` with `ball_in_court === "none"` promotes to **Ready to Unlock** in `Do Now` (never silently auto-unlocking).
     - A leaf `Gate` with `ball_in_court === "me"` or `"external"` clears date-blocking (`is_blocked` becomes `false`), leaves *Upcoming*, and routes normally through `ADVANCES` delegation → `Actionable Now` or `Waiting on Third Parties`.

3. **Collapsible Section — Passive Watch:**
   - **Default state:** Collapsed with count; auto-expanded (and badged) whenever any passive gate has an overdue `Check-In Date` (`follow_up_date <= today`).
   - **Strict scope:** Unblocked locked leaf `Gate`s with `ball_in_court === "none"`, no future `unlock_date`, **not `Ready to Unlock`, and not delegated to an active unblocked `ADVANCES` task** (matching `docs/domain-model.md` §5.6). When all `ADVANCES` tasks pushing a locked passive `Gate` resolve, defer, or become blocked, the `Gate` deterministically returns to **Passive Watch**.
   - **1-tap quick actions:** **Unlock Gate** or **Set Check-In Date**.

### 4.3 Segment 3: `Blocked & Parked`
Designed to answer *"Why is something stuck, and what did I intentionally park?"*

1. **Primary List — Blocked:**
   - All non-deferred unresolved nodes with `is_blocked === true`, excluding **date-only blocked `Gate`s** (which are promoted to *Upcoming / Waiting for Date*), while explicitly **keeping**:
     - Downstream dependent `Deliverable`s and `Task`s of future-date `Gate`s (with calm date-wait attribution).
     - **Dual-blocked `Gate`s** (`unlock_date > today` AND ≥ 1 unresolved `DEPENDS_ON`), displaying both their operational blocker and future date badge.
     - **Blocked umbrella `Gate`s** (`is_blocked === true` via own `DEPENDS_ON`), tagged `"Rollup · X sub-gates locked"` so umbrella-level prerequisites never become invisible (child `Gate`s do not inherit blocking from parent `Gate`s, `docs/domain-model.md` §5.3).
   - **Explainable `blocking_reasons` badges** distinguish four root-blocker categories (when a node has multiple simultaneous root blockers, the row displays the primary root blocker plus a tappable **`+K more`** badge):
     - **Waiting for date (`unlock_date`):** Calm calendar badge (e.g., *"Waiting for Delivery Window · Oct 15"*). Includes a 1-tap filter toggle **"Hide date-only waits"** to isolate operational blockers.
     - **External gate / vendor (`gate`, `external_task`):** Identifies the external root blocker and links directly to it.
     - **Internal prerequisite (`actionable_task`):** Identifies the unblocked root task in the user's court—tapping the badge jumps straight to that actionable task.
     - **Deferred dependency (`deferred_dependency`):** Warning badge explaining that an active item is held up by parked work—tapping the badge opens the blocking deferred node directly (with 1-tap **Resume**).
   - **Contextual Filters:** Root-blocker type (`Hide date-only waits`, `External`, `Internal prerequisite`, `Deferred dependency`), `Space`, `Bundle`, `Contact`, `effective_priority`.

2. **Collapsible Section — Deferred:**
   - **Default state:** Collapsed with count; **automatically expanded** whenever ≥ 1 deferred node blocks active unresolved downstream work.
   - Lists all nodes where `is_effectively_deferred === true` (directly deferred `Deliverable`s/`Task`s plus tasks inheriting effective deferral from a deferred parent task or deferred-only fulfilled deliverables, `docs/domain-model.md` §5.2).
   - **Active-work conflict warning:** Any deferred node blocking active unresolved downstream work (and therefore relaying downstream `effective_priority`, §5.5) is pinned at the top of *Deferred* with a prominent warning (**"Blocking N active items"**) and quick actions to **Resume** (restoring `todo`/`planned` with `[Undo]`) or **Inspect Blocked Dependents** (jumping to the node's *Blocks / Unlocks* list or filtered Lineage).

### 4.4 Blast Radius (Unlock Impact) & Deterministic Sorting

- **Blast Radius & Breakdown (Pure Domain Derivation):**
  - `blast_radius(X)` is the **transitive count of distinct unresolved, non-effectively-deferred nodes** (`Deliverable`, `Task`, `Gate`) reachable downstream from `X` in `G_prec`.
  - Entity Detail always surfaces the pure impact breakdown: **"Immediately unblocks X · Partially unblocks Y"** (distinguishing downstream items whose *only* remaining blocker is `X` from those still held by additional open prerequisites) alongside the transitive total.
  - **Visual Threshold:** Show the compact **`Unlocks N`** badge on list rows **only when `N >= 2`** (avoiding noise on standalone work).
- **Deterministic Default Sort Orders:**
  - **Ready to Complete / Unlock (strip):** `effective_priority` (`P0 → P3`) → descending `blast_radius` → `Gate` before `Deliverable` before `Task` parent → title.
  - **Needs Next Action (strip):** `effective_priority` → `Stalled on deferred work` before `No delivery step yet` → descending `blast_radius` → title.
  - **Prerequisite Canceled — Review (strip):** unblocked before still-blocked → `effective_priority` → most recent cancellation first → title.
  - **Actionable Now:**
    - `Priority First` *(default)*: `effective_priority` (`P0 → P3`) → descending `blast_radius` → `in_progress` before `todo` → title.
    - `Most Unlocks First` *(sort toggle)*: descending `blast_radius` → `effective_priority` → `in_progress` before `todo` → title.
  - **Waiting on Third Parties:** overdue `follow_up_date` first (oldest overdue at top) → upcoming `follow_up_date` (soonest first, unset last) → `effective_priority` → descending `blast_radius` → title.
  - **Upcoming / Waiting for Date:** soonest `unlock_date` first → `effective_priority` → descending `blast_radius` → title.
  - **Passive Watch:** overdue `follow_up_date` first (oldest overdue at top) → upcoming `follow_up_date` (soonest first, unset last) → `effective_priority` → descending `blast_radius` → title.
  - **Blocked:** `effective_priority` → non-date blockers before date-only waits → descending `blast_radius` → title.
  - **Deferred:** nodes blocking active work first (by relayed `effective_priority` → descending active dependent count) → own `priority` → title.

### 4.5 Making Rollup Containers & Delegated `Gate`s Explainable
Per `docs/domain-model.md` §5.6, parent `Task`s with unresolved children, unblocked umbrella `Gate`s with locked sub-gates, and `Gate`s with active unblocked `ADVANCES` tasks are excluded from active `Focus` queues to avoid duplicate rows. To ensure nothing ever feels "missing":
- Every child `Task` row shows a tappable parent breadcrumb chip (`Part of: <Parent Task>`).
- Every child `Gate` row shows a tappable parent breadcrumb chip (`Part of: <Parent Gate>`).
- Every `ADVANCES` task row shows a tappable gate chip (`Pushes: <Gate>`). If that delegated `Gate` itself has an overdue `Check-In Date` (`follow_up_date <= today`), an overdue indicator appears directly on the `Pushes: <Gate>` chip (and in `Gate Explorer`) without creating a duplicate queue row.
- When all children of a parent `Task` are `canceled` (0 `done`), it deterministically returns to active leaf routing (`Actionable Now` / `Waiting on Third Parties`) instead of disappearing.
- In `Explore` (`Gate` Explorer & `Task` Explorer), delegated gates and rollup containers display explicit status pills (e.g., *"Tracked via 1 active action"*, *"1 of 2 sub-gates unlocked"*, *"2 of 4 subtasks open"*) linking directly to active child/advancing items.

---

## 5. Multi-Perspective Navigation (`Explore` Hub & Entity Detail)

`Explore` lets the homeowner pivot effortlessly across all 6 domain angles. Every entity chip shown anywhere in the app navigates directly to that entity's detail view.

### 5.1 The 6 Entity Perspectives

| Perspective | Structure & Rollups | Key Operational Capabilities |
| :--- | :--- | :--- |
| **`Space` Explorer** | Collapsible spatial tree (`Space → Space` via `PARENT_OF`) with deterministic completion rollup across each space and its sub-spaces: `done / (active + done)` over deduplicated `Deliverable`s and non-recurring top-level standalone `Task`s (0 `FULFILLS` edges, parent not in subtree), excluding `canceled`, showing `deferred` count separately, displaying `"No active items"` when `active + done === 0`, and surfacing a calm maintenance pill (`"<N> maintenance overdue"` / `"<N> maintenance due"`) when `recurring_due_count > 0` | Lists `Deliverable`s (with live computed status pills), standalone `Task`s, and a dedicated **Recurring Maintenance** subsection (with collapsible `Show retired (N)` toggle and `+ Add Routine`). Features a prominent **Pinned Reference Specs & Links** card near the top of `Space` Detail supporting offline plain-text specs/measurements (with 1-tap copy) and external URLs. |
| **`Gate` Explorer** | Phased milestone tree (`Gate → Gate` via `PARENT_OF`) keeping mixed-status sub-gate hierarchies **intact inside their parent `Gate`'s group** (never detaching an unlocked sub-gate while its parent stays locked); moves the entire tree to `Unlocked` only once the umbrella `Gate` unlocks | Displays inline per-sub-gate status pills (`Locked`, `Upcoming`, `Ready to Unlock`, `Unlocked`), parent progress (`1 of 2 sub-gates unlocked`), `Unlock Date` countdown, blast radius (`Holds N items`), linked `Contact`s, delegation pill (*"Tracked via N active actions"* + overdue check-in cue if applicable), and 1-tap **Unlock Gate** (disabled with explanation if child sub-gates remain locked). |
| **`Deliverable` Explorer** | Filterable list of physical outcomes grouped by `Space`, `Bundle`, or computed status | Displays computed status pills (`Blocked`, `Needs Next Action`, `Stalled on deferred work`, `In Execution`, `Ready to Complete`, `Deferred`, `Done`, `Canceled`), clear delivery progress (`done / total delivery steps`, noting prep tasks separately when 0 delivery steps exist), and root-blocker badges. |
| **`Task` Explorer** | Full searchable ledger of all tasks—including parent rollup containers, `Ready to Complete` parents, recurring maintenance tasks, completed, deferred, and canceled tasks | Compact type filter pill (`All | One-Time | Recurring`) alongside status, `execution_type`, `ball_in_court`, `Space`, `Bundle`, and `Contact` filters; text search also matches `reference_specs` (`label` & `value`) and occurrence `event.note` text. Clearly badges `Ready to Complete` parents and rollup counts (*"2 of 4 subtasks open"*). |
| **`Bundle` Explorer** | Cards for cross-room combos (`vendor_quote`, `work_window`, `purchase_batch`) | Uses the same clean progress rollup (`done / (active + done)`, excluding `canceled` and recurring tasks, showing `deferred` separately, `"No active items"` when 0), calm recurring pill (`"<N> routines"` / `"· <D> due"` / `"· <O> overdue"` when `recurring_total > 0`), and highest `effective_priority` rollup; `Bundle` Detail includes a dedicated **Recurring Maintenance** section with 1-tap `Mark done` and `+ Add Routine`; groups `HAS_CONTACT` vendors by role (`selected`, `candidate`, `rejected`); provides 1-click **`Bulk-Wire Gate to Bundle`** (Section 6.4). |
| **`Contact` Hub** | Directory of vendors, contractors, providers, and helpers (filterable by role/trade or overdue follow-ups) | Unified profile grouping linked items operationally (**Overdue**, **Waiting on Them**, **My Turn**, **Locked Gates**, **Bundles**) with room/status badges, `Bundle` vendor role pills (`selected` / `candidate` / `rejected`), expandable `Bundle` member summary, 1-tap inline **`Hand Off → External` / `My Turn`** actions, **1-tap Quick Contact / WhatsApp** (`tel:`, `mailto:`, WhatsApp deep link using strictly local info), and an **Aggregated Activity Timeline** combining direct `Contact` notes with entries from directly linked `Task`s, `Gate`s, and `Bundle`s (tagged with clickable source chips; lightweight filter `All Linked Activity` *[default]* vs. `Direct Notes Only`). |

### 5.2 Universal Entity Detail View Anatomy
Opening any of the 6 entities (plus `Fixture` Detail showing both **Deliverables** and **Recurring Maintenance** with collapsible `Show retired (N)` and `+ Add Routine`) renders a consistent structure (Side Drawer with back-stack on Desktop; Full Page with back-stack on Mobile):
1. **Header & Computed Status Bar:** Entity type badge, editable title, current status, computed `effective_priority` (noting inheritance source, e.g., *"P1 · inherited from Shower Enclosure"*), `blast_radius` breakdown (*"Immediately unblocks X · Partially unblocks Y"*), primary action (**Done**, **Mark done** inline cycle logger + **Skip cycle** on recurring tasks, **Unlock Gate**, **Hand Off**, **Resume** / **Reopen** with shared catch-up date selector on paused/retired routines, **Expand into Follow-up Work**, or **`Bulk-Wire Gate to Bundle`**), and secondary/overflow status actions (**Defer** / **Pause**, **Cancel** / **Retire**, and **Convert to one-time** on recurring `Task`s; unavailable on `Gate`).
2. **State & Blocking Banner (when applicable):**
   - Plain-language explanation of `blocking_reasons` (with clickable root blockers).
   - *Ready to Complete / Ready to Unlock* or *Needs Next Action* prompt.
   - **Deferred Banner:** Directly deferred nodes display *"Deferred — blocking N active items"* (when applicable) with primary **Resume** (`todo`/`planned`, `[Undo]`; uses shared catch-up date selector for recurring tasks with past due dates); effectively-deferred child or fulfilling tasks display *"Effectively deferred via `<Parent Task / Deliverable>`"* with 1-tap jump/resume on the causing node.
   - Dismissible *Prerequisite Canceled — Review* alert naming the canceled prerequisite.
3. **Pinned Reference Specs & Links (prominent on `Space`; optional quick-preview on room-linked `Task`s):** Offline plain-text specs/measurements with 1-tap copy plus external links.
4. **Intent-Labeled Relationships:** Natural sections (`Blocked By`, `Blocks / Unlocks`, `Work to Deliver This` [`+ Add` supports Create new & Link existing], `Delivers` on `Task`s, `Fixture` (`TARGETS`) on standalone/recurring `Task`s, `Actions Pushing This Gate`, `Spaces`, `Bundles`, `Contacts` with inline **1-tap Quick Contact / WhatsApp** and read-only `Bundle`-inherited contact fallback offering *"Link directly"*)—each paired with a **"View in Graph"** jump link.
   - **Relationship & Precedence Picker Contract (Single-Select vs. Multi-Select):**
     - **Search, Tap Preservation & Keyboard Entry:** Opening any relationship or precedence picker (`RelationshipPicker`, `PrecedenceCandidatePicker`, or Layer 5 multi-select `Space`/`Bundle`/`Contact` sheets) provides a fast search input and candidate rows. To prevent mobile soft-keyboard dismissal and layout shifts (`100dvh` viewport resizes) from dropping tap events, candidate row buttons must intercept `onPointerDown` with `preventDefault()` so taps reliably register without blurring the keyboard. Pressing `Enter` in the search input activates the first allowed matching candidate (linking immediately in single-select mode, or toggling its staged selection in multi-select mode). Allowed candidate rows in relationship pickers render an explicit action/selection cue (`+ Link`, `+ Select`, `+ Add`, or checked staged state). If candidate linking or edge mutation fails, the error must be surfaced visibly within the picker.
     - **Single-Select Pickers Unchanged:** Single-select pickers (such as `Part of` / `parent_of` or single-choice `PrecedenceCandidatePicker`) preserve immediate tap-to-link-and-close behavior without a confirm footer or dirty-close prompt.
     - **Multi-Select Staged Selection & Explicit Confirmation (Mandatory):** All multi-select relationship and precedence pickers (`Blocked By`, `Blocks / Unlocks`, `Work to Deliver This`, `Delivers`, `Actions Pushing This Gate`, `Pushes`, `Spaces`, `Bundles`, `Items in this Bundle`, `PrecedenceCandidatePicker` with `multiSelect`, and Layer 5 multi-select draft pickers) **must** follow this shared contract:
       1. **Tap to stage locally:** Tapping an allowed candidate row toggles its local staged selection state (checkbox/selected styling and `aria-pressed`) without executing any graph mutation or parent-draft commit yet.
       2. **Sticky explicit primary commit footer:** Render a sticky footer above the soft keyboard and mobile bottom chrome (`--z-picker` elevation, `>= 44px` tap targets) containing a secondary **`Cancel`** button and a clear primary commit button displaying the pending count (e.g., **`Link 2 items`**; disabled when 0 pending changes are staged). Confirming commits all staged edges in **one atomic, undoable mutation** with a single `RefinementBar` `[Undo]` notice (or applies the staged selection set to the parent draft in capture/expansion drawers), then closes the picker.
       3. **Dirty-close guard on backdrop, `Esc`, and header `×`:** With **0** pending staged changes, backdrop click, `Esc`, and `×` close the picker immediately. With **≥ 1** pending staged changes, they **must never silently save and never silently discard**—instead they open an inline confirmation prompt (**`"Link N items?"`** / **`"Apply N changes?"`**) offering explicit commit (**`Link N items`**), **`Discard`**, and **`Keep selecting`**. Header `×` buttons must never double as a silent `"Done selecting"` commit action.
       4. **Blocking impact preview (precedence pickers):** While ≥ 1 edge is staged in `Blocked By` or `Blocks / Unlocks` pickers, compute and display a live blocking impact preview in the sticky footer (e.g., *"Will block N items"*) derived purely from `src/domain/` before committing.
   - **Drawer Error Notice Visibility:** Because `EntityInspectionDrawer` occupies a full-screen high-elevation overlay on mobile (`--z-drawer`), it must visibly render global and local operational errors (`errorNotice`) inside the drawer body with an explicit dismiss button so failure notices are never trapped or occluded behind the drawer.
5. **Details & Metadata:** Description, `execution_type`, `ball_in_court` (`My Turn` / `Waiting on External` / `Passive / Date-Driven`), **`Scheduled Date`** (`scheduled_date`, `Task` only, with date-clash warning banner + 1-tap `Move to <recommended_clear_date>` in the State & Blocking Banner when scheduled before an upstream dated blocker), **`Repeat`** (`RecurrencePicker` on standalone `Task`s, showing plain-English inline explanation when disabled by `FULFILLS`/`ADVANCES`/`PARENT_OF`), `Check-In Date` (`follow_up_date`) / `Unlock Date` (`unlock_date`), and optional notes/quote metadata.
6. **Maintenance History & Activity Timeline:** Chronological log combining user notes (quick 1-line composer) and automatic system milestones (status transitions, `ball_in_court` flips, gate unlocks, prerequisite cancellations). Tasks with recurrence or historical occurrences also render a persistent **Maintenance History** section (`occurrence_completed` / `occurrence_skipped` entries with `Edit note` and `Undo last cycle`, preserved even after retiring or converting to one-time). On `Contact` Detail, the timeline defaults to `All Linked Activity`—combining direct notes entered via the composer with read-only aggregated entries from directly linked entities (never pulling in read-only `Bundle`-inherited tasks unless explicitly linked).

---

## 6. Core Operational Workflows

### 6.1 Mobile-First Contextual Quick Capture (< 5 Seconds)
Triggered via the global `+ Capture` button from any screen (intentionally capped at the 4 fast on-site entities—`Space` and `Bundle` stay in `Explore`):
1. **Smart Defaults:** Opens with cursor focused on **Title** (the only required field), defaulting to `Task`, `Turn = My Turn` (`me`), `Priority = P2`, `Execution Type = TBD`.
2. **Automatic Context Inheritance:** Pre-attaches removable context chips inferred from the active screen:
   - Viewing a `Space` → `Location: <Space>` (`IN_SPACE`)
   - Viewing a `Fixture` (or `+ Add Routine` from `Fixture` Detail) → `Fixture: <Fixture>` (`TARGETS`)
   - Viewing a `Deliverable` → `Delivers: <Deliverable>` (`FULFILLS`)
   - Viewing a `Gate` → `Pushes: <Gate>` (`ADVANCES`)
   - Viewing a `Bundle` → `In Bundle: <Bundle>` (`IN_BUNDLE`, or `HAS_CONTACT` with `role = candidate` if switched to `Contact`)
   - Viewing a `Contact` → `Contact: <Contact>` (`HAS_CONTACT`)
   - Viewing `Focus → Waiting` → pre-selects `Turn = Waiting on External` (`external`)
   - Opening `+` from a `Focus → Calendar` day column → pre-attaches removable `Scheduled: <Date>` chip (`scheduled_date`).
   - Opening `+ New Routine` (or a quick-start chip) from `Focus → Routines` → pre-configures `Repeat` on the `Task` draft.
3. **1-Tap Entity Switcher & Entity-Adaptive Chip Bar:** Switching between `Task | Deliverable | Gate | Contact` preserves the typed Title and compatible context chips while transparently hiding incompatible pills:
   - **`Task`:** `Turn` (`My Turn` / `Waiting on External`), `Priority`, `Execution Type` (`TBD` default), `Space`, **`Fixture`** (`TARGETS` on standalone tasks), `Bundle`, `Blocked By`, `Contact`, **`Scheduled`** (`scheduled_date`, with presets `Today`, `Tomorrow`, `+3d`, `+1w`, `Pick date`, `Clear`), **`Repeat`** (`RecurrencePicker`, with inline mobile-safe explanation when disabled by `FULFILLS`/`ADVANCES`/`PARENT_OF`, plus **`Already done today?`** toggle & optional completion note when unblocked to atomically log today's completion and schedule the next cycle), `Check-In Date` (`follow_up_date`).
   - **`Deliverable`:** `Priority`, `Space`, `Bundle`, `Blocked By`.
   - **`Gate`:** `Turn` (`My Turn` / `Waiting on External` / `Passive / Date-Driven` [`none`]), **`Unlock Date`** (calendar hold), **`Check-In Date`** (`follow_up_date`), `Priority` *(optional)*, `Blocked By`, `Contact`. **Smart calendar default & `Task → Gate` handoff:** setting `Unlock Date`—or switching `Task → Gate` while `Scheduled` is set (which transfers the date into `Unlock Date`)—automatically switches `Turn` to **`Passive / Date-Driven` (`none`)** (user-overridable) so future-date gates cleanly promote to *Ready to Unlock* when the date arrives.
   - **`Contact`:** `Role / Trade`, `Phone`, `Email`, `Notes` (preserving `HAS_CONTACT` context from `Task`, `Gate`, or `Bundle`).
4. **Clean Post-Save Reset:** Transient chips reset cleanly after each save so back-to-back walkthrough captures never bleed stale room or contact chips into the next item.

### 6.2 1-Tap Operational Updates, Deferral, Cancellation & Refinement Bar
Operational updates never block the user with mandatory forms for routine flips, while guarding destructive or high-impact changes cleanly:

- **Refinement Bar Lifecycle (Shared Contract):** After any optimistic 1-tap update, the bottom refinement bar stays visible for a calm idle window, **pauses auto-dismiss whenever the user interacts** (e.g., opening `[Pick Date]` or typing `[+ Note]`), and remains open after completing one action so sequential refinements (`[Pick Date]` → `[+ Note]`) never race dismissal. It closes on explicit dismiss or a brief idle timeout after the final interaction.

1. **Flip `ball_in_court` (`My Turn → Waiting on External`):**
   - Applies immediately (optimistic update) and moves the item into *Waiting on Third Parties*.
   - Refinement bar offers: **`[+2d]` `[+1w]` `[Pick Date]`** (`Check-In Date`) · **`[+ Note]`** (appends to Activity Timeline) · **`[Undo]`**.
2. **Flip `ball_in_court` (`Waiting on External → My Turn`):**
   - Applies immediately, moves item to *Actionable Now*, and shows `[+ Note] · [Undo]`.
3. **Mark `Task` `done` / `Gate` `unlocked`:**
   - Applies immediately with `[Undo]`.
   - **Follow-up promotions in the refinement bar:**
     - Triggers **Ready to Complete** on a parent `Task` or `Deliverable` (or **Ready to Unlock** on an umbrella `Gate`) → e.g., *"All steps for Shower Enclosure are done — **[Mark Deliverable Done]**"* (reflecting exact `X done, Y canceled` counts when prior siblings were canceled).
     - Completes the final active `ADVANCES` task of a locked `ball_in_court = none` `Gate` → gentle prompt *"Gate 'Fiber Availability' is still locked — **[Unlock Gate]** or leave in Passive Watch"*.
4. **Deferral Flow (`status → deferred` on `Deliverable` or `Task`):**
   - Accessed via Entity Detail secondary/overflow actions (or `Defer Deliverable` in *Needs Next Action*).
   - Computes the pure deferral impact (including child tasks and sole-fulfilled tasks inheriting effective deferral):
     - **0 active impacts:** defers immediately with `[Undo]`.
     - **≥ 1 active impact** (blocks active unresolved `DEPENDS_ON` dependents, stalls an active `Deliverable` whose remaining `FULFILLS` tasks all become effectively deferred, or stalls an active parent `Task` whose remaining children all become effectively deferred—even when count = 1): opens a **lightweight confirmation sheet** listing the affected active items with **Defer Anyway** (+ `[Undo]` toast) or **Cancel**.
   - **Resume** deterministically restores `todo` (`Task`) or `planned` (`Deliverable`) with `[Undo]`.
5. **Prerequisite Cancellation Flow (`status → canceled` on `Deliverable` or `Task`; unavailable on `Gate`):**
   - Accessed via Entity Detail secondary/overflow actions.
   - **0 unresolved direct `DEPENDS_ON` dependents:** cancels immediately with `[Undo]`.
   - **≥ 1 unresolved direct `DEPENDS_ON` dependents** (nodes pointing `DEPENDS_ON` to the canceled node): shows a **lightweight confirmation sheet** splitting active direct dependents into **Becomes unblocked now** vs. **Still blocked by other open prerequisites** (plus a muted summary count of transitive downstream impact).
   - **On confirm:**
     1. Marks the node `canceled` and displays an `[Undo]` toast.
     2. Appends an automatic system entry to the **Activity Timeline** of each direct dependent (*"Prerequisite '<Title>' was canceled — verify whether scope or dependencies changed"*).
     3. Attaches a **dismissible review indicator** (`Prerequisite canceled — review`) strictly to **direct** `DEPENDS_ON` dependents (surfaced in `Do Now`'s review strip for active dependents—even if still blocked—and on Entity Detail) **without** altering `is_blocked` or `G_prec`.
     4. Undoing the cancellation or reopening the canceled node automatically clears/supersedes stale review indicators created by that cancellation event.
   - **Subtask-cancellation parent prompts:**
     - If canceling the last unresolved subtask leaves ≥ 1 `done` sibling → refinement bar surfaces *"All subtasks resolved (X done, Y canceled) — **[Mark Parent Done]**"*.
     - If canceling the last unresolved subtask leaves **0** `done` siblings → parent returns to active leaf routing and refinement bar surfaces *"All subtasks canceled — parent returned to active · **[+ Add Step]** · **[Cancel Parent]**"*.

### 6.3 Guided `discovery` Expansion (`Expand into Follow-up Work`)
Available on any `Task` with `execution_type === "discovery"` via **Expand into Follow-up Work**:
1. Opens a single-screen expansion drawer showing the `discovery` task's context (`Space`, `Bundle`, and downstream `Deliverable`s that `DEPENDS_ON` it).
2. Lets the user add **1 to N** follow-up items (`Task` with `execution_type`, or new `Deliverable`), with sensible row defaults (`priority` inherits discovery task's `effective_priority` or defaults to `P2`; `Turn = My Turn`) plus optional compact per-row quick chips (`Priority`, `Turn`, `Contact`).
3. **Safe, Cycle-Checked Edge Wiring:**
   - Every spawned item is automatically wired **`new item --DEPENDS_ON--> discovery task`** (never creating the `PARENT_OF` anti-pattern forbidden by `docs/domain-model.md` §6.2), with inherited removable `Space` and `Bundle` chips.
   - **New `Deliverable` prerequisite wiring (eligibility-guarded):** When an existing `Deliverable` has `Existing Deliverable --DEPENDS_ON--> discovery task` (never when `discovery task --FULFILLS--> Existing Deliverable`), each newly added `Deliverable` offers a 1-tap toggle for **`Existing Deliverable --DEPENDS_ON--> New Deliverable`** so closing discovery does not prematurely unblock the original deliverable.
   - **Fulfillment targeting:** Spawned `Task`s can optionally link **`FULFILLS`** to an existing related `Deliverable` **or to any newly created `Deliverable` in the same drawer**.
   - **Lightweight sequential chaining:** Spawned `Task`s offer a compact **"After previous step" / `Depends on`** selector referencing earlier rows in the drawer (with proactive `G_prec` dimming per §6.5) so multi-step sequences (`Buy Sealant → Apply Sealant`) wire in order cleanly.
4. **Atomic Commit & Close-Out Guard:** The entire batch is validated atomically against `G_prec` before committing (with `[Undo]`). Includes a single toggle (**"Mark this discovery task Done on save"**, checked by default when adding ≥ 1 item), disabled with an inline explanation if the discovery task is currently blocked or has unresolved subtasks (`docs/domain-model.md` §5.4).

### 6.4 `Bulk-Wire Gate to Bundle`
Triggered from a `Bundle` or from a `Gate` via **`Bulk-Wire Gate to Bundle`**:
1. Opens a **single-screen preview checklist** showing the selected `Gate` and every member (`Deliverable` and `Task`) of the `Bundle` with its live status pill:
   - **Pre-checked by default:** `Deliverable`s, execution `Task`s (`diy`, `purchase`, `vendor`, `coordination`), and **`TBD` standalone tasks** (labeled `TBD — uncheck if safe to run early` so uncategorized tasks aren't accidentally left ungated).
   - **Unchecked by default (selectable):** `discovery` and `outreach` `Task`s, accompanied by a brief hint (*"Quoting and research can usually run before a gate unlocks"*).
   - **Fulfillment inheritance cue:** Whenever a `Deliverable` is checked, any unresolved `Task` that `FULFILLS` it—whether also directly in the `Bundle` or attached under that `Deliverable`—is shown as **`Inherits hold via <Deliverable>`** instead of adding a redundant `DEPENDS_ON` edge.
   - **Disabled with clear status:**
     - *Already linked* (item already depends on this `Gate`).
     - *Skipped — would create cycle* (adding `item --DEPENDS_ON--> Gate` would violate `G_prec`), with an expandable plain-language cycle explanation.
2. Displays a clear summary count (*"Will link Gate to 3 items · 1 inherits hold · 1 already linked · 1 skipped"*) and applies all selected valid `DEPENDS_ON` edges in one click, with `[Undo]`.

### 6.5 Proactive & Human-Readable `G_prec` Cycle Prevention
Because `G_prec` unifies `DEPENDS_ON`, `PARENT_OF`, `FULFILLS`, and `ADVANCES` (including inherited blocking, `docs/domain-model.md` §5.1), cycles can arise indirectly:
1. **Direction-Accurate Proactive Dimming:** Relationship pickers dim candidates that would violate `G_prec` using direction-accurate labels (e.g., *"Would create cycle — already blocks this item"* or *"Would create cycle — waits on this item"*). Tapping a dimmed candidate opens the full plain-language explanation and modeling hint rather than failing silently.
2. **Human-Readable Error Explanation:** If any edit or batch action still attempts a cycle, the mutation is rejected cleanly and the UI renders the full closed cycle (`Prerequisite → Dependent`) in plain language—for example:
   > *Cannot link **Request Glazing Quotes** as execution for **Shower Enclosure**: **Request Glazing Quotes** must already resolve before **Shower Enclosure**, which would block itself (`Request Glazing Quotes → must resolve before → Shower Enclosure → inherits block to execution step → Request Glazing Quotes`).*
3. **Actionable Hint:** Whenever a cycle involves `FULFILLS` or `PARENT_OF`, the message suggests the intended pattern (e.g., *"Keep quoting as a prerequisite (`Blocked By`) instead of an execution step"*).

---

## 7. Interactive Dependency Graph Explorer (`Graph` View)

The `Graph` pillar makes upstream blockers, downstream blast radius, and cross-room connections tangible on both desktop and mobile via an **adaptive dual-mode experience**:

### 7.1 Desktop Default — Interactive DAG Canvas
- **Pan & Zoom Canvas** plotting blockable nodes (`Gate`, `Deliverable`, `Task`) with consistent edge direction (**`Prerequisite → Dependent`**, matching `G_prec` precedence flow) and distinct visual cues + compact legend for all 4 edge types (`DEPENDS_ON`, `FULFILLS`, `ADVANCES`, `PARENT_OF`).
- **Scope & Noise Filters:** Filter by `Space`, `Bundle`, `Gate`, or status (*Active Only* on by default; toggles to show *Resolved* or *Deferred* nodes). **Cross-room chain preservation:** filtering by a `Space` keeps directly connected cross-room upstream/downstream boundary nodes visible (visually muted and tagged with their `Space`) so multi-room dependency chains are never silently severed.
- **Focus Mode:** Clicking any node (or entering `Graph` via *"View in Graph"* from an entity detail view) highlights its **upstream root-blocker chain** and **downstream blast radius** while visually dimming unrelated nodes.
- **Semantic State Cues (Conceptual):** Nodes clearly distinguish *Actionable Now*, *Waiting on External*, *Upcoming Date (`Gate`)*, *Blocked*, *Deferred*, and *Resolved*, with `effective_priority` and `Unlocks N` indicators.
- **Direct Inspection:** Clicking a node opens its side Entity Detail drawer (with back-stack) without losing canvas position or focus state.

### 7.2 Mobile Default — Lineage / Ego-Chain Navigator
Instead of forcing pinch-zoom over dozens of nodes on a phone screen, mobile opens in a focused **3-band Lineage view** centered on a selected node (or a quick node picker / highest-blast-radius root blocker when opened directly), equipped with a **back-history stack** for thumb traversal and a **"Show resolved"** toggle:
1. **Top Band — Blocked By (Upstream):** Direct blockers first, expandable up to root blockers (highlighting whether each root is actionable, external, deferred, or a future date).
2. **Center Band — Focused Node:** Entity card with computed status, `effective_priority`, `blast_radius`, quick jump to Entity Detail, and—when focusing a `Deliverable`—an inline **"Execution Steps"** sub-list showing its `FULFILLS` tasks so fulfillment stays cleanly separated from upstream prerequisites and downstream dependents.
3. **Bottom Band — Unlocks (Downstream):** Direct dependents plus transitive count, grouped cleanly by `Space` or `Deliverable`.
- Tapping any upstream, execution, or downstream card smoothly re-centers the Lineage view on that node (pushing onto the back-history stack).
- **Optional Canvas Toggle:** A subtle **"Open Graph Canvas"** toggle remains available on mobile for inspecting small filtered subgraphs with pinch-zoom.

---

## 8. Offline-First & Local-Only Data Hygiene (Phase 1)

Because Phase 1 stores all household data strictly in the local browser's IndexedDB (zero backend, zero cloud persistence until Phase 2 `SyncAdapter`):
- **Offline Guarantee:** Every queue, filter, graph calculation, timeline edit, and quick capture works identically offline—no spinners, no network errors, and no degraded read-only mode.
- **Transparent Backup Freshness:** The **Data & Backup** menu clearly states *"Stored locally on this device"*, displays explicit local freshness (**"Up to date (0 unexported changes)"** vs. **"N unexported changes since `<timestamp>`"**, tracked via a lightweight local storage counter reset on export), and includes a calm plain-language note that clearing browser site data permanently erases local IndexedDB storage.
- **Date-Stamped JSON Export:** 1-tap **Export JSON Backup** downloads a date-stamped file (`casaops-backup-YYYY-MM-DD.json`) containing all entities, edges, Activity Timeline entries, Pinned Reference Specs & Links, and persisted review dismissals (Phase 2 `.zip` backup adds photo binaries).
- **Gentle Backup Nudge:** When unexported changes accumulate past a calm threshold (e.g., 7 days or 25 edits since last export), a subtle dismissible badge appears on the **Data & Backup** menu (never a blocking modal).
- **4-Step Safe JSON Import Contract:**
  1. **Atomic pre-validation:** Validates JSON schema, `PARENT_OF` forests, and `G_prec` acyclicity *before* mutating any local data; corrupt or incompatible files are rejected cleanly without touching IndexedDB.
  2. **Side-by-side comparison preview:** Displays *Current Device* (entity counts & last-modified timestamp) next to *Incoming Backup* (entity counts & export timestamp) so stale backups cannot silently overwrite newer edits.
  3. **Explicit full-replace warning:** Clearly informs the user that Phase 1 import **replaces** local data on this device (it does not merge across devices).
  4. **Pre-import safety backup checked by default:** Whenever local data already exists, automatically pre-selects *"Download current device backup before replacing"*.

---

## 9. End-to-End Synthetic Walkthroughs

The following synthetic walkthroughs mirror the fixture graph in `docs/domain-model.md` §7:

### Walkthrough A: On-Site Quick Capture & `ball_in_court` Flip (Mobile)
1. While inspecting **Bath 1**, the homeowner opens `Explore → Space: Bath 1`, reads plain-text shower dimensions right at the top in **Pinned Reference Specs & Links** (1-tap copy), and taps `+ Capture`.
2. Quick Capture opens with `Location: Bath 1` pre-attached. They type *"Confirm shower drain slope with contractor"* and hit Save (< 5 seconds; transient chips reset cleanly).
3. Back in `Focus → Do Now`, they see **Request Glazing Quotes** (`P1 · inherited`, `Unlocks 5`, `outreach`) at the top of *Actionable Now*.
4. Opening the task to tap **"Specs"** previews pinned measurements from `Bath 1` and `Garage` together, and tapping **Quick Contact / WhatsApp** directly on the `Do Now` row (or inline in Task Detail) launches chat with **Glazier A** (via `Bundle`-inherited or direct contact) without navigating away to `Contact` Hub.
5. Immediately after messaging, they tap **Hand Off → External**. The task moves to `Focus → Waiting`, and in the non-racing bottom refinement bar they tap **`[Pick Date]`** (+3d) and then **`[+ Note]`** (*"Sent Bath 1 + Garage skylight dimensions"*); the bar pauses dismissal during both actions and closes calmly afterward.

### Walkthrough B: `Bulk-Wire Gate to Bundle` with a Calendar `Gate`
1. The homeowner taps `+ Capture`, switches to `Gate`, types `"Delivery / Purchase Window"`, and sets `Unlock Date` to their trip return date. Quick Capture automatically defaults `Turn` to **`Passive / Date-Driven` (`none`)**. The gate appears calmly in `Focus → Waiting → Upcoming / Waiting for Date`.
2. They open `Explore → Bundle: Glazing Combo` (containing `Request Glazing Quotes`, `Shower Enclosure`, `Mirror`, and `Skylight Glass`, plus `Glazier A` as `selected`) and tap **`Bulk-Wire Gate to Bundle`**.
3. The preview checklist pre-checks `Shower Enclosure`, `Mirror`, and `Skylight Glass`, shows `Install Shower Enclosure` as `Inherits hold via Shower Enclosure`, and leaves `Request Glazing Quotes` (`outreach`) **unchecked** so quoting proceeds during the trip.
4. They confirm in 1 click. The deliverables display a calm `Waiting for date: Delivery / Purchase Window` badge in `Blocked`, while `Request Glazing Quotes` remains active.
5. When `Unlock Date` arrives, `Delivery / Purchase Window` automatically promotes to `Do Now`'s **Ready to Unlock** strip; 1-tap **Unlock Gate** lifts the hold across the bundle.

### Walkthrough C: `Expand into Follow-up Work` & Mobile Lineage Trace
1. Opening `Task: Research Skylight Sealant Options` (`discovery`, prerequisite of `Skylight Glass`), the homeowner finishes scoping and taps **Expand into Follow-up Work**.
2. In the expansion drawer, they add a new `Deliverable` (`Skylight Drip Edge Trim`, toggling `Skylight Glass --DEPENDS_ON--> Skylight Drip Edge Trim`) and two sequential tasks—`Buy Silicone Sealant` (`purchase`) followed by `Seal Skylight Frame` (`diy`, wired via **"After previous step"**)—both linked `FULFILLS → Skylight Glass`, with *"Mark this discovery task Done on save"* checked.
3. Saving validates `G_prec` atomically, closes the research task cleanly, holds `Skylight Glass` on the newly discovered trim, and keeps `Seal Skylight Frame` cleanly waiting on `Buy Silicone Sealant`.
4. On mobile, tapping **View in Graph** on `Rain Gutter` opens the **Lineage** view showing upstream precedence (`Request Glazing Quotes [Actionable] → Skylight Glass → Rain Gutter`)—one tap jumps straight to `Request Glazing Quotes`.

---

## 10. Scope Boundaries, Per-Feature Spec Map & Phase 2/3 Extension Slots

### 10.1 Mapping to Phase 1 Per-Feature Specs
Detailed UI states, component contracts, edge-case tests, and acceptance criteria are authored in dedicated specs before TDD implementation:

| Spec / Capability Area | Originating Issue | Owned Details Beyond `docs/ux-views.md` |
| :--- | :--- | :--- |
| Domain Engine (`G_prec`, queues, pure derived queries) | Issue #8 | Exact TypeScript types, pure query APIs (`blast_radius` & `immediately_unblocks` vs. `partially_unblocks`, deferral impact simulation, deduplicated `Space`/`Bundle` progress rollups, `Bundle` contact fallback, aggregated `Contact` timeline), unit test matrix (≥ 90% coverage) |
| Storage, IndexedDB & JSON Export/Import | Issue #9 | Snapshot schema versioning, unexported-change metadata counter, atomic import validation & migration rules, persisted review-dismissal records |
| Operational Queues & Filters UI | Issue #10 | Filter persistence, mobile breadcrumb truncation, empty/loading states, strip expand behavior, RTL component tests |
| Multi-Perspective Explorer UI | Issue #11 | Tree expansion state, plain-text/link Pinned Reference Specs editor, vendor role controls, WhatsApp URL sanitization |
| Interactive Dependency Graph Visualizer | Issue #12 | Graph layout algorithm, zoom/pan controls, node clustering/filtering thresholds, mobile canvas ergonomics |
| Quick Capture, 1-Tap Updates, Timeline & Discovery Expansion | Issue #13 | Form validation details, batch-capture shortcuts, refinement-bar timing & undo stack, timeline entry schema |

### 10.2 Reserved Extension Slots (Phase 2 & Phase 3)
The navigation and detail anatomy above explicitly reserve clean slots for future milestones without requiring a navigation redesign:
- **Photo Attachments & `.zip` Backup (Issue #14):** Media gallery strip inside Entity Detail + timeline photo chips + `.zip` full-backup option in **Data & Backup**.
- **Multi-Device Sync (Issue #15):** Replaces the local-only indicator in **Data & Backup** (and header utility slot) with `SyncAdapter` status (`Synced`, `Pending`, `Conflict`) and manual sync trigger.
- **Tags, Quote Comparison & Candidate Product Options (Issue #16):** Lightweight tag filter pill in `Focus` / `Explore`, and structured quote/option comparison tab inside `Bundle` and `Deliverable` detail views.
- **AI-Assisted `discovery` Expansion (Issue #17):** Optional *"Suggest steps"* button inside the **Expand into Follow-up Work** drawer (user always reviews and approves before saving).
- **Follow-Up Reminders, Appointments & Calendar View (Issue #18):** Specified in [`docs/specs/reminders-and-calendar.md`](./specs/reminders-and-calendar.md) — top-level `Queues | Calendar` mode toggle inside `Focus` (left-to-right 7-day day-column strip with lightweight dependency/clash cues), non-blocking `Task.scheduled_date`, always-on in-app cues, and opt-in local browser alerts.
- **Recurring Household Maintenance (Issue #19):** Recurrence schedule field on `Task` detail and automatic regeneration into `Focus → Do Now`.
- **Wallboard / Tablet Dashboard Mode (Issue #20):** Read-only condensed view drawing directly from `Focus` (`Do Now` + `Waiting` + `Upcoming`).
- **Reusable Templates (`docs/domain-model.md` §8.3):** Optional *"From Template"* tab inside `+ Capture` / `Explore` for repeating multi-step renovation patterns.

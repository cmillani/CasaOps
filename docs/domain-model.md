# CasaOps — Domain Model (High-Level Specification)

## 1. Purpose & Scope

This document defines the foundational **high-level domain model** for **CasaOps**: its core entities, typed graph edges, derived states, non-negotiable invariants, and modeling heuristics that `src/domain/` must enforce.

Implementation-level details for individual capabilities—such as offline image compression and `.zip` backup packaging, reminder notification behavior, scheduled appointments, recurring maintenance, dynamic `discovery` spawning UX, and Phase 2 remote sync adapters—are intentionally deferred to `docs/ux-views.md` and per-feature specs under `docs/specs/`.

> **Privacy note:** All examples in this document are synthetic and anonymized.

---

## 2. Core Mental Model: A Typed Property Graph

Home renovation and operations span orthogonal dimensions (**where** something goes, **what** physical outcome is desired, **what actions** must happen, **which external blockers** gate progress, **which vendor/work-window combos** group items across rooms, **who** you are coordinating with, and **which persistent fixtures** the work touches).

Forcing all of these into a single hierarchy breaks blocking propagation and cross-room views. Instead, CasaOps models the household as a **typed graph** with **7 first-class entities** and **8 explicit typed edges**.

> **Versioning note:** `Fixture` and `TARGETS` are introduced by [`docs/specs/house-blueprint-map.md`](./specs/house-blueprint-map.md) (Issue `#84`, persisted schema v2). Statements in other docs referring to "6 entities / 7 edges" describe persisted schema v1 and are updated by that spec's implementation slices.

---

## 3. Core Entities

### 3.1 `Space` (Physical Zone / Room)
Represents a physical location in the house (e.g., `Whole House`, `Ground Floor`, `Kitchen`, `Suite 1`, `Bath 1`, `Garage`, `Exterior`).

- **Hierarchy:** Optional `parent_id` (`Space → Space`) forming a simple spatial forest.
- **No manual status:** A `Space` is not manually completed; views compute aggregated progress from the `Deliverable`s and `Task`s linked to it (and its sub-spaces).
- **Never propagates blocking.**

### 3.2 `Gate` (External Blocker / Milestone / Date Window)
Represents a macro blocker, external approval, or calendar window whose final resolution is external or date-driven (e.g., `Architectural Plan`, `Bath 1 Plan`, `Delivery / Purchase Window`, `Warranty Expiration`, `Fiber Availability`).

- **Key fields:**
  - `title`, `description`
  - `parent_id` *(optional)*: phased milestone breakdown (`Gate → Gate`) enabling sub-gates to unlock independently while an umbrella gate tracks overall completion
  - `status`: `locked | unlocked`
  - `unlock_date` *(optional)*: calendar date before which the gate remains date-blocked (e.g., a `Delivery / Purchase Window` locked until returning from a trip, or a `Warranty Expiration` date—blocking multiple downstream items at once)
  - `ball_in_court`: `me | external | none` (use `none` for pure calendar or passive external gates)
  - `follow_up_date` *(optional)*: next check-in / reminder target date
  - `priority` *(optional)*: `P0 | P1 | P2 | P3`
- **Contacts & rich context:** Persistently links to 0, 1, or more `Contact`s via `HAS_CONTACT` and supports a chronological timeline of updates and photo attachments (see Section 8).

### 3.3 `Deliverable` ("Buildable" / Physical Outcome)
Represents a concrete physical item or capability tracked in the house (e.g., `Shower Enclosure`, `Mirror`, `Kitchen Cabinets`, `Skylight Glass`, `Rain Gutter`).

- **Key fields:**
  - `title`, `description`
  - `status`: `planned | in_progress | deferred | done | canceled`
  - `priority`: `P0 | P1 | P2 | P3`
- **Role in the graph:** Separates *"what should exist in a room"* from *"the actions required to get there"*. Multiple deliverables in the same room (e.g., shower enclosure + mirror) are tracked independently while sharing upstream tasks or vendor bundles.
- **Calendar blockers:** When a `Deliverable` cannot start until a specific date or window, model that blocker as a named `Gate` with `unlock_date` and connect `Deliverable --DEPENDS_ON--> Gate` so the reason for waiting is explicit and reusable.

### 3.4 `Task` (Executable Action)
Represents concrete work someone performs—either tied to a `Deliverable`, advancing a `Gate`, standalone in a `Space` (e.g., one-off maintenance like `Patch Garage Drywall` without requiring an artificial `Deliverable`), or room-agnostic across multiple rooms (e.g., `Request Glazing Quotes`).

- **Key fields:**
  - `title`, `description`
  - `parent_id` *(optional)*: operational subtask breakdown (`Task → Task`)
  - `execution_type` *(optional; omit when TBD)*:
    - `diy` — solo work requiring no external party
    - `outreach` — async messaging, quote requests, or follow-ups that typically transition to waiting
    - `purchase` — buying a defined item
    - `vendor` — execution performed by a contractor or service provider
    - `coordination` — collaborative non-vendor logistics, handoffs, deliveries, or site access
    - `discovery` — research/scoping work expected to expand into follow-up tasks or deliverables
  - `status`: `todo | in_progress | deferred | done | canceled`
  - `priority`: `P0 | P1 | P2 | P3`
  - `ball_in_court`: `me | external`
  - `follow_up_date` *(optional)*: check-in / reminder target date
  - `scheduled_date` *(optional)*: non-blocking planned visit, work, or drop-off date (`YYYY-MM-DD`, date-only; zero time-of-day or duration range). Never enters $G_{\text{prec}}$, never blocks or prevents early completion, and preserves historical metadata when `done`, `canceled`, or `deferred` (see [`docs/specs/reminders-and-calendar.md`](./specs/reminders-and-calendar.md)).
  - `recurrence` *(optional, `RecurrenceRule | null`, default `null`)*: marks a standalone repeating maintenance routine (`after_completion` or `fixed_calendar` with required `anchor_date`; see [`docs/specs/recurring-maintenance.md`](./specs/recurring-maintenance.md)). Recurring tasks stay standalone (forbidding `PARENT_OF`, `FULFILLS`, `ADVANCES`, incoming `DEPENDS_ON`, `expandDiscovery`, and terminal `status === "done"`), advance `scheduled_date` in place on each completed/skipped cycle, and log structured `occurrence_completed` / `occurrence_skipped` timeline events.
- **Contacts & waiting vs. calendar blockers:** Persistently links to 0, 1, or more `Contact`s via `HAS_CONTACT` (preserved even when `ball_in_court` flips between `me` and `external`). Track normal vendor turnaround or reply waiting with `ball_in_court = external` and `follow_up_date` (see Section 6), and planned visit/work days with non-blocking `scheduled_date`, whereas hard calendar delays or date windows are modeled via a `Gate` (`Task --DEPENDS_ON--> Gate`) to keep date locking in a single concept.

### 3.5 `Bundle` (Vendor / Work-Window Combo)
Represents a cross-cutting grouping used to consolidate quotes, purchases, or disruptive work windows across rooms and tracks (e.g., `Glazing Combo`, `Ground Floor Rough-In Window`).

- **Key fields:** `title`, `description`, `kind` (e.g., `vendor_quote | work_window | purchase_batch`), `notes`, optional quote/execution metadata, and optional linked `Contact`s via `HAS_CONTACT` (with optional edge `role`: `candidate | selected | rejected`).
- **Never propagates blocking.**

### 3.6 `Contact` (External Party / Helper / Vendor / Provider)
Represents a person, helper, contractor, vendor, or service provider you coordinate with (e.g., `Architect Studio A`, `Glazier A`, `Electrician B`, `Fiber Provider`).

- **Key fields:** `name`, `role` / `trade` *(optional)*, contact details (`phone`, `email`, `notes` — stored strictly in local/private storage, never in Git).
- **Rich context:** Maintains its own chronological conversation/activity timeline (notes, quotes, attachments), and lets you inspect every `Gate`, `Task`, and `Bundle` associated with that contact in one place.
- **Never propagates blocking.**

### 3.7 `Fixture` (Persistent Physical Item in a Space)
Represents a durable physical item that lives in exactly one `Space` and outlasts any single piece of work (e.g., `Fridge`, `Wardrobe`, `Kitchen Sink`, `Built-in Shelf`, `Water Heater`).

- **Key fields:** `title`, `kind` (`appliance | cabinetry | furniture | plumbing_fixture | lighting | electrical | opening | other`), exactly one `Space` (`IN_SPACE`, persisted as a required `space_id` field), optional `notes`.
- **No manual or computed status:** A `Fixture` is never completed; it persists when the `Deliverable`s that install, replace, or repair it become `done`, `deferred`, or `canceled`.
- **Distinct from `Deliverable`:** A `Deliverable` is a *change* to make in the house (*"Install new wardrobe"*); a `Fixture` is the *thing* that exists there (*"Wardrobe"*). Link renovations with `Deliverable --TARGETS--> Fixture`, and link ongoing upkeep directly via standalone `Task --TARGETS--> Fixture` (see [`docs/specs/recurring-maintenance.md`](./specs/recurring-maintenance.md)).
- **Map binding:** A `Fixture` may be bound to one component region on a floor plan ([`docs/specs/house-blueprint-map.md`](./specs/house-blueprint-map.md)).
- **Never propagates blocking.**

---

## 4. Typed Graph Edges

| Edge | Source → Target | Cardinality | Purpose | Propagates Blocking? |
| :--- | :--- | :--- | :--- | :--- |
| `PARENT_OF` | `Space → Space`, `Task → Task`, or `Gate → Gate` | `1:N` (forest) | Whole-part or phased breakdown between same-type entities | Yes (for `Task → Task` only; **never** on `Space` or `Gate`) |
| `IN_SPACE` | `Deliverable \| Task \| Fixture → Space` | `N:N` (exactly `N:1` for `Fixture`) | Associates physical outcomes or standalone tasks with 0, 1, or more spaces; places each `Fixture` in exactly one space | No |
| `FULFILLS` | `Task → Deliverable` | `N:N` (typically `N:1`) | Execution task directly builds, installs, or delivers a physical `Deliverable` | Yes (`Deliverable → Task`) |
| `ADVANCES` | `Task → Gate` | `N:N` (typically `N:1`) | Task pushes an external `Gate` toward unlocking (e.g., following up on a ticket) | **No** (a locked `Gate` never blocks its `ADVANCES` tasks) |
| `DEPENDS_ON` | `Gate \| Deliverable \| Task → Gate \| Deliverable \| Task` | `N:N` (DAG) | Hard precedence: source cannot proceed until target is resolved | Yes (`target → source`) |
| `IN_BUNDLE` | `Deliverable \| Task → Bundle` | `N:N` | Groups deliverables and tasks for quoting, procurement, or shared work windows | No |
| `HAS_CONTACT` | `Gate \| Task \| Bundle → Contact` | `N:N` | Persistent contact linkage; optional `role` (`candidate \| selected \| rejected`) on `Bundle → Contact` | No |
| `TARGETS` | `Deliverable \| standalone Task → Fixture` | `N:N` | Connects a physical outcome (`Deliverable`) or standalone upkeep/recurring `Task` (mutually exclusive with `FULFILLS`) to a `Fixture`; the targeting item inherits read-only spatial context from `fixture.space_id` | No |

### Why `FULFILLS` and `ADVANCES` Are Distinct
- **`FULFILLS` (`Task → Deliverable`):** When the `Deliverable` is blocked, its fulfilling tasks inherit the block. When all unresolved fulfilling tasks finish (with at least one completed delivery task), the `Deliverable` is ready to be marked `done`.
- **`ADVANCES` (`Task → Gate`):** A `Gate` being `locked` **must not** block its advancing tasks (otherwise you could never act to unblock a locked gate). Conversely, finishing all advancing tasks **does not** automatically unlock the `Gate`, because final unlocking depends on an external party or event.

---

## 5. Core Domain Invariants & Derived State

These rules are pure, deterministic functions in `src/domain/` and form the core contract for TDD.

### 5.1 Structural & Deadlock-Free Acyclicity Invariants
1. **Forest invariants:** `PARENT_OF` edges within `Space`, within `Task`, and within `Gate` must each form a forest (at most one parent per node, no self-parenting, no cycles).
2. **Unified Execution Precedence DAG ($G_{\text{prec}}$):** Construct the directed precedence graph over all blockable nodes (`Gate`, `Deliverable`, `Task`) containing every *"must resolve before"* edge `u → v` from three sources:
   - **Effective blocking:** For every `X --DEPENDS_ON--> Y`, add `Y → X`, and also add `Y → Z` for every node `Z` that inherits blocking from `X` (via `Task` `PARENT_OF` or `FULFILLS`).
   - **Completion rollups:** Add `ChildTask → ParentTask` (for `Task` `PARENT_OF`), `Task → Deliverable` (for `FULFILLS`), and `SubGate → ParentGate` (for `Gate` `PARENT_OF`).
   - **Gate advancement:** Add `Task → Gate` (for `ADVANCES`).

**Invariant:** $G_{\text{prec}}$ **must be a DAG** (no cycles and no self-loops). Any mutation that introduces a cycle in $G_{\text{prec}}$ must be rejected.

*Guarantee:* This single invariant is mathematically necessary and sufficient to prevent circular blocking, indirect container/fulfillment completion deadlocks (e.g., a fulfilling task depending on a node that depends on its own deliverable), shared-`FULFILLS` deadlocks, and mutual `ADVANCES` loops—while also guaranteeing that priority propagation (Section 5.5) is strictly acyclic.

### 5.2 Resolution & Deferral Semantics
A node counts as **resolved** (no longer blocking dependents or holding open a parent/deliverable) when:
- `Gate`: `status === "unlocked"`. Passing `unlock_date <= today` clears date-blocking on the `Gate` itself (surfacing it as *Ready to Unlock* when `ball_in_court === "none"`), but downstream dependents remain blocked until `status` is explicitly transitioned to `unlocked` (keeping `src/domain/` free of hidden clock mutations and accommodating approximate dates).
- `Deliverable`: `status ∈ {"done", "canceled"}`.
- `Task`: `status ∈ {"done", "canceled"}`.

Additional status semantics:
- **`canceled` resolution:** A `canceled` node counts as resolved so downstream work is not permanently stranded (views should surface a review alert for dependents when a prerequisite is canceled).
- **`deferred` status:** A `deferred` `Deliverable` or `Task` is **unresolved** (it continues to block `DEPENDS_ON` dependents and prevents parent/deliverable completion).
- **Effective deferral (`is_effectively_deferred`):**
  - A `Deliverable` is effectively deferred iff `status === "deferred"`.
  - A `Task` is effectively deferred iff `status === "deferred"`, OR any `Task` ancestor (`PARENT_OF`) is `deferred`, OR it has at least one `FULFILLS` edge to a `deferred` `Deliverable` and **zero** `FULFILLS` edges to active (`planned | in_progress`) `Deliverable`s.

### 5.3 Computed Blocking (`is_blocked` & `blocking_reasons`)
Blocking is **always computed**, never manually toggled:

1. **Direct blocking:** A node (`Gate`, `Deliverable`, or `Task`) is directly blocked if:
   - Any target of its `DEPENDS_ON` edges is **not resolved**, OR
   - (`Gate` only) Its `status === "locked"` and it has an `unlock_date > today`.
2. **Inherited blocking:**
   - A `Task` inherits blocking from any blocked `Task` ancestor (`PARENT_OF`).
   - A `Task` with `FULFILLS` edge(s) inherits blocking if any fulfilled `Deliverable` is blocked.
   - A child `Gate` does **not** inherit blocking from its parent `Gate` (`Gate` `PARENT_OF` enables independent incremental unlocking).
   - A `Task` with `ADVANCES` edge(s) does **not** inherit blocking from the `Gate`'s `locked` status (any real prerequisite for that task must be modeled via `DEPENDS_ON` on the task itself).
   - `IN_SPACE`, `IN_BUNDLE`, and `HAS_CONTACT` never propagate blocking.
   - `Task.scheduled_date` is strictly non-blocking: it never enters $G_{\text{prec}}$, never sets or clears `is_blocked`, and never alters `blocking_reasons` or operational queue routing.
3. **Explainability & root-blocker classification:** The domain engine must return structured `blocking_reasons` identifying direct/inherited sources and classifying root blockers (e.g., `gate` / `unlock_date`, `external_task`, `actionable_task`, `deferred_dependency`) so views can distinguish an external stall from an active internal prerequisite (such as upfront research or quoting).

### 5.4 Safe Hybrid Completion & Unlocking
- **Parent `Task`:** A `Task` with one or more unresolved children (`status ∈ {"todo", "in_progress", "deferred"}`) cannot transition to `done`. Once all children are resolved:
  - If at least one child is `done`, the parent surfaces as **Ready to Complete** (and supports an optional auto-complete helper).
  - If all children are `canceled` (zero `done`), the parent does **not** auto-complete; it returns to being an active leaf `Task` so the user can re-plan or cancel it.
- **`Deliverable`:** A `Deliverable` with one or more unresolved `FULFILLS` tasks cannot transition to `done`. Once all fulfilling tasks are resolved, the user may manually mark the `Deliverable` `done`:
  - Automatic **Ready to Complete** surfacing (and optional auto-complete) triggers only when at least one completed `FULFILLS` task is a **delivery** task (`execution_type ∈ {"diy", "purchase", "vendor"}`).
  - Completing only `discovery`, `outreach`, `coordination`, or untyped/TBD fulfilling tasks leaves an unblocked `Deliverable` in **Needs Next Action** so non-delivery steps never falsely suggest a physical outcome is complete.
- **`Gate`:** A `Gate` with one or more `locked` child `Gate`s (`PARENT_OF`) cannot transition to `unlocked`. Once all child `Gate`s are `unlocked` (and the parent has no unresolved `DEPENDS_ON` or future `unlock_date`), it surfaces as **Ready to Unlock** (supporting an optional auto-unlock helper). Leaf `Gate`s are unlocked explicitly once their external or calendar condition is satisfied.

### 5.5 Effective Priority Propagation (Upstream)
Priorities rank as `P0` (highest) < `P1` < `P2` < `P3` (lowest).

Every blockable node (`Task`, `Deliverable`, `Gate`) computes an **`effective_priority`** by taking the highest priority (lowest numeric rank) across its own priority contribution and the `effective_priority` inherited from every **unresolved** node pushing urgency to it:

| Edge | Priority Flow | Meaning |
| :--- | :--- | :--- |
| `X --DEPENDS_ON--> Node` | `X → Node` | Prerequisite inherits urgency from what it unblocks |
| `Node --FULFILLS--> X` | `X → Node` | Fulfilling `Task` inherits urgency from its `Deliverable` |
| `X --PARENT_OF--> Node` | `X → Node` | Child `Task` or sub-`Gate` inherits urgency from its parent |
| `Node --ADVANCES--> X` | `X → Node` | Advancing `Task` inherits urgency from the `Gate` it pushes |

- **Phased `Gate` rollup without sibling leakage:** Downward `Gate` `PARENT_OF` propagation carries only the parent `Gate`'s own and direct-dependent urgency to its child `Gate`s (never leaking one sub-gate's urgency sideways into sibling sub-gates). Each parent `Gate` then rolls up the highest urgency across its own urgency and its `locked` child `Gate`s for its `effective_priority`, and `ADVANCES` tasks on that parent `Gate` (along with their upstream prerequisites) inherit that rolled-up urgency—keeping the entire calculation deterministic, two-pass, and strictly acyclic.
- **Resolved nodes** do not propagate priority.
- **Recurring `Task` sink & priority isolation (`#19`):** Recurring `Task`s (`recurrence !== null`) are strict standalone sinks—they forbid `PARENT_OF`, `FULFILLS`, `ADVANCES`, incoming `DEPENDS_ON`, `expandDiscovery`, and terminal `status === "done"`, while allowing optional outgoing `DEPENDS_ON` (for example, waiting on a renovation `Deliverable`). Outgoing `DEPENDS_ON` edges from a recurring `Task` **never** propagate `effective_priority` upstream into renovation prerequisites, and recurring `Task`s are excluded from renovation `done`/`active`/`deferred`/`canceled` progress counts in `SpaceRollup` and `BundleRollup` (tracked via separate deduplicated maintenance counters).
- **Effectively `deferred` nodes** contribute **no self-priority** upstream (parking a `P1` deliverable stops it from elevating shared prerequisites), **but** they still inherit and transitively relay `effective_priority` from active unresolved downstream dependents (surfacing a warning when deferred work blocks an active high-priority item).
- **Display fallback:** An active `Gate` with no explicit `priority` and no inherited or rolled-up urgency defaults to `P3`.
- **Cycle-safety:** Because Pass 1 follows the exact reverse of $G_{\text{prec}}$ (Section 5.1), upward `Gate` rollup traverses the `Gate` forest, and Pass 2 follows a strict subgraph of reverse $G_{\text{prec}}$ (excluding `Gate` `PARENT_OF`), priority propagation is guaranteed finite, cycle-free, and deterministic.
- *Example:* A room-agnostic quoting task (`P2`) that unblocks `Kitchen Cabinets (P1)` and `Guest Room Cabinets (P3)` automatically surfaces with `effective_priority = P1`.

### 5.6 Operational Actionability & Ball-in-Court
Unresolved nodes are partitioned deterministically into operational queues:

1. **Deferred / Parked:** Any node where `is_effectively_deferred === true` is excluded from active queues and surfaced in a dedicated *Deferred* view (flagging any deferred node that blocks active unresolved work).
2. **Blocked:** Any non-deferred unresolved node with `is_blocked === true` is excluded from active execution queues and explains its blockers via `blocking_reasons`.
3. **Unblocked Active `Task`s (`status ∈ {"todo", "in_progress"}`, not effectively deferred, `is_blocked === false`):**
   - If the task has ≥ 1 unresolved child `Task`: it is a **rollup container** and excluded from operational queues (execution happens on leaf tasks).
   - Else if it has ≥ 1 `done` child and 0 unresolved children: surfaces as **Ready to Complete**.
   - Else (leaf active `Task`):
     - `ball_in_court === "me"` → **Actionable Now** (filterable by `execution_type`, including unset/TBD). For recurring `Task`s, only `needs_schedule`, due/overdue, within the 7-day lead window (`<= today + 7d`), or `in_progress` routines enter **Actionable Now**; far-future `todo` routines route to **`upcoming_routines`** so daily queues stay calm.
     - `ball_in_court === "external"` → **Waiting on Third Parties** (surfaces even with 0 linked `Contact`s; highlights overdue when `follow_up_date <= today`).
4. **Unblocked Active `Deliverable`s (`status ∈ {"planned", "in_progress"}`, `is_blocked === false`):**
   - If it has ≥ 1 unresolved `FULFILLS` task: execution delegates to those fulfilling tasks (if all unresolved fulfilling tasks are `deferred`, views flag the deliverable as stalled on deferred work).
   - Else if it has 0 unresolved `FULFILLS` tasks and ≥ 1 `done` delivery `FULFILLS` task (`execution_type ∈ {"diy", "purchase", "vendor"}`): surfaces as **Ready to Complete**.
   - Else (0 unresolved `FULFILLS` tasks and no completed delivery task): surfaces as **Needs Next Action** so unblocked deliverables never become invisible.
5. **Unblocked Locked `Gate`s (`status === "locked"`, `is_blocked === false`):**
   - If it has ≥ 1 `locked` child `Gate`: it is a **rollup container** (delegates to leaf sub-gates).
   - Else if (it has ≥ 1 child `Gate` and all are `unlocked`) OR (`ball_in_court === "none"` and `unlock_date <= today`): surfaces as **Ready to Unlock** *(evaluated before `ADVANCES` delegation so open tasks never mask a gate that is ready to unlock)*.
   - Else if it (or any `Gate` ancestor) has ≥ 1 **unblocked** (`is_blocked === false`) active (`todo | in_progress`, non-deferred) `ADVANCES` task: operational tracking delegates to those `ADVANCES` tasks (preventing duplicate rows across umbrella/leaf gates while ensuring blocked `ADVANCES` tasks never hide a gate).
   - Else if `ball_in_court === "me"`: surfaces in **Actionable Now**.
   - Else if `ball_in_court === "external"`: surfaces in **Waiting on Third Parties** (even with 0 linked `Contact`s; highlights overdue when `follow_up_date <= today`).
   - Else (`ball_in_court === "none"`, no `unlock_date`): surfaces in **Passive Watch** (waiting on a passive external event with no fixed date; highlights overdue if `follow_up_date <= today` when set).

---

## 6. Modeling Heuristics & Anti-Patterns

These guidelines keep real-world household graphs clean without adding schema complexity:

1. **Choosing the right entity:** Use `Deliverable` for a physical outcome in the house, `Task` for executable work, and `Gate` for an external approval or calendar window that blocks work. Planned visit or work days belong on `Task.scheduled_date` (non-blocking), *not* as `Gate`s. For off-the-shelf purchases, use a standalone `purchase` `Task` for routine tools or consumables, and use a `Deliverable` when tracking installation, room placement, or downstream dependencies.
2. **Research, quoting & `discovery` expansion:** Connect `Deliverable --DEPENDS_ON--> Discovery/Quote Task` by default whenever scoping or quoting may uncover prerequisites—or whenever research can run ahead of a `Gate` (alternatively attach the `Gate` only to the gated execution task)—rather than linking research via `FULFILLS`. Never spawn execution tasks as `PARENT_OF` children of a `discovery` task—spawn them as sibling or `FULFILLS` tasks that `DEPENDS_ON` the `discovery` task so research can close cleanly.
3. **Single multi-stage `Task` vs. subtasks:** Keep linear workflows (e.g., ordered → delivered, outreach → vendor execution) as a single `Task` flipping `ball_in_court` between `me` and `external` (with `follow_up_date`). Split into child subtasks only when an intermediate milestone unblocks other downstream work or when competing vendors need independent `follow_up_date` tracking.
4. **Shared `FULFILLS` coupling:** Avoid sharing one `Task` across multiple `Deliverable`s unless a single atomic visit genuinely delivers all of them (and none depends on another), because shared `FULFILLS` couples their blocking and completion.
5. **Grouping vs. hard blocking:** Use `Bundle` (or notes) rather than `DEPENDS_ON` for vendor combos, purchase batches, work windows, and non-blocking compatibility notes—`Bundle` never propagates blocking and intentionally excludes `Gate` (wire `DEPENDS_ON` directly to the affected items instead).
6. **Spatial conventions:** Use zero `IN_SPACE` edges for room-agnostic tasks (e.g., cross-room quoting) and a root `Whole House` `Space` for house-wide physical outcomes; views may display inherited spatial context from parent `Task`s or fulfilled `Deliverable`s without duplicating `IN_SPACE` edges.
7. **Fixtures, deliverables & recurring maintenance:** Create a `Fixture` only for durable items worth locating or revisiting (appliances, cabinetry, plumbing fixtures). Keep renovation or installation work in `Deliverable`s that `TARGETS` the fixture (one-off renovation tasks reach it through `FULFILLS`, or fall back to `IN_SPACE` on the fixture's `Space`), and link ongoing repeating maintenance directly via standalone recurring `Task --TARGETS--> Fixture` (mutually exclusive with `FULFILLS`; see [`docs/specs/recurring-maintenance.md`](./specs/recurring-maintenance.md)).

---

## 7. Synthetic Example Graph

```mermaid
flowchart LR
  %% Spaces
  S_BATH1["Space: Bath 1"]
  S_GARAGE["Space: Garage"]

  %% Contacts
  C_ARCH["Contact: Architect Studio A"]
  C_GLAZIER["Contact: Glazier A"]
  C_ISP["Contact: Fiber Provider"]

  %% Gates (including phased sub-gate)
  G_PLAN["Gate: Architectural Plan (locked)"]
  G_PLAN_BATH["Gate: Bath 1 Plan (locked)"]
  G_FIBER["Gate: Fiber Availability (locked)"]

  %% Bundles
  B_GLAZING["Bundle: Glazing Combo"]

  %% Deliverables
  D_SHOWER["Deliverable: Shower Enclosure (P1)"]
  D_MIRROR["Deliverable: Mirror (P2)"]
  D_SKYLIGHT["Deliverable: Skylight Glass (P1)"]
  D_GUTTER["Deliverable: Rain Gutter (P2)"]

  %% Tasks
  T_QUOTE["Task: Request Glazing Quotes (outreach, unblocked)"]
  T_INSTALL_SHOWER["Task: Install Shower Enclosure (vendor)"]
  T_TICKET["Task: Follow Up on Service Ticket (outreach, unblocked)"]

  %% Phased Gate hierarchy
  G_PLAN -- PARENT_OF --> G_PLAN_BATH

  %% Spatial membership
  D_SHOWER -. IN_SPACE .-> S_BATH1
  D_MIRROR -. IN_SPACE .-> S_BATH1
  D_SKYLIGHT -. IN_SPACE .-> S_GARAGE
  D_GUTTER -. IN_SPACE .-> S_GARAGE

  %% Bundle & persistent Contact links
  T_QUOTE -. IN_BUNDLE .-> B_GLAZING
  D_SHOWER -. IN_BUNDLE .-> B_GLAZING
  D_MIRROR -. IN_BUNDLE .-> B_GLAZING
  D_SKYLIGHT -. IN_BUNDLE .-> B_GLAZING
  B_GLAZING -. HAS_CONTACT .-> C_GLAZIER
  G_PLAN_BATH -. HAS_CONTACT .-> C_ARCH
  G_FIBER -. HAS_CONTACT .-> C_ISP

  %% Precedence (DEPENDS_ON)
  D_SHOWER == DEPENDS_ON ==> T_QUOTE
  D_MIRROR == DEPENDS_ON ==> T_QUOTE
  D_SKYLIGHT == DEPENDS_ON ==> T_QUOTE
  D_GUTTER == DEPENDS_ON ==> D_SKYLIGHT
  D_MIRROR == DEPENDS_ON ==> G_PLAN_BATH

  %% Fulfillment & Gate advancement
  T_INSTALL_SHOWER -- FULFILLS --> D_SHOWER
  T_TICKET -- ADVANCES --> G_FIBER
```

In this synthetic graph:
- `Request Glazing Quotes` is **unblocked** (even before `Bath 1 Plan` unlocks), room-agnostic, and inherits `effective_priority = P1` from `Shower Enclosure` and `Skylight Glass` via `DEPENDS_ON`.
- `Install Shower Enclosure` inherits blocking from `Shower Enclosure` (via `FULFILLS`) until `Request Glazing Quotes` completes, and inherits `P1` from `Shower Enclosure`.
- `Rain Gutter` is transitively blocked by `Skylight Glass` ← `Request Glazing Quotes`.
- `Bath 1 Plan` is a phased sub-gate of `Architectural Plan` (`PARENT_OF`): it unlocks independently for `Mirror`, rolls its `P2` urgency up to `Architectural Plan` without leaking into sibling sub-gates, and keeps `Architectural Plan` locked until all sub-gates unlock.
- `Follow Up on Service Ticket` is **unblocked** even though `Fiber Availability` is `locked` (via `ADVANCES`), inherits `Fiber Availability`'s `effective_priority`, and delegates operational tracking for `Fiber Availability` while active and unblocked.
- Opening `Contact: Glazier A` surfaces `Bundle: Glazing Combo` (e.g., with `role = candidate`), all linked items, and the conversation log in one place; opening `Contact: Architect Studio A` surfaces `Gate: Bath 1 Plan` and everything it blocks—persisting even when `ball_in_court` flips between `me` and `external`.

---

## 8. High-Level Extension Hooks (Deferred to `docs/specs/` & `docs/ux-views.md`)

The following cross-cutting capabilities are accounted for conceptually in the model and will be specified in detail under `docs/specs/` and `docs/ux-views.md` prior to implementation:

1. **Activity Timeline, Attachments, Reference Specs & Budgets:** Every core entity supports chronological updates/comments, external reference links/spec notes, optional quote/budget metadata, and references to locally stored compressed photo attachments (separate IndexedDB store; lightweight JSON export plus full `.zip` backup with media).
2. **Follow-Up Reminders, Appointments & Recurring Maintenance:** Optional reminder triggers derived from `follow_up_date` and `unlock_date`, scheduled appointment dates / calendar views, and recurring household maintenance tasks.
3. **UX Workflows & Views (`docs/ux-views.md`):** Guided `discovery` expansion (spawning sibling/fulfilling `Task`s, new `Deliverable`s, and `DEPENDS_ON` edges), bulk-wiring a `Gate` across a `Bundle`, reusable templates, computed `Bundle` progress/priority rollups, and distinct visual framing for future-date `Gate`s (e.g., *Upcoming / Waiting for Date* vs. blocked).
4. **Schema Versioning, Lightweight Tags & Sync:** Versioned snapshot schema for JSON export/import, lightweight cross-cutting tags/tracks, and a pluggable Phase 2 client-side `SyncAdapter`.

# CasaOps — Domain Model (High-Level Specification)

## 1. Purpose & Scope

This document defines the foundational **high-level domain model** for **CasaOps**: its core entities, typed graph edges, derived states, and non-negotiable invariants that `src/domain/` must enforce.

Implementation-level details for individual capabilities—such as offline image compression and `.zip` backup packaging, reminder notification behavior, dynamic `discovery` spawning UX, and Phase 2 remote sync adapters—are intentionally deferred to dedicated per-feature specs under `docs/specs/`.

> **Privacy note:** All examples in this document are synthetic and anonymized.

---

## 2. Core Mental Model: A Typed Property Graph

Home renovation and operations span orthogonal dimensions (**where** something goes, **what** physical outcome is desired, **what actions** must happen, **which external blockers** gate progress, **which vendor/work-window combos** group items across rooms, and **who** you are coordinating with).

Forcing all of these into a single hierarchy breaks blocking propagation and cross-room views. Instead, CasaOps models the household as a **typed graph** with **6 first-class entities** and **explicit typed edges**.

---

## 3. Core Entities

### 3.1 `Space` (Physical Zone / Room)
Represents a physical location in the house (e.g., `Ground Floor`, `Kitchen`, `Suite 1`, `Suite 1 Bathroom`, `Garage`, `Exterior`).

- **Hierarchy:** Optional `parent_id` (`Space → Space`) forming a simple spatial tree.
- **No manual status:** A `Space` is not manually completed; views compute aggregated progress from the `Deliverable`s and `Task`s linked to it (and its sub-spaces).
- **Never propagates blocking.**

### 3.2 `Gate` (External Blocker / Milestone / Date Window)
Represents a macro blocker or event whose final resolution is external or calendar-driven (e.g., `Architectural Plan Approval`, `Delivery / Purchase Window`, `Fiber Internet Availability`).

- **Key fields:**
  - `title`, `description`
  - `status`: `locked | unlocked`
  - `unlock_date` *(optional)*: calendar date before which the gate remains locked (e.g., a `Delivery / Purchase Window` locked until returning from a trip, or a `Warranty Expiration` date before modifying an installation—blocking multiple downstream items at once)
  - `ball_in_court`: `me | external`
  - `waiting_on` *(optional)*: reference to a `Contact` entity when `ball_in_court = external`
  - `follow_up_date` *(optional)*: next check-in / reminder target date
  - `priority` *(optional)*: `P0 | P1 | P2 | P3`
- **Rich context:** Supports a chronological timeline of comments, status updates, and photo attachments (see Section 7).

### 3.3 `Deliverable` ("Buildable" / Physical Outcome)
Represents a concrete physical item or capability tracked in the house (e.g., `Bath 1 Shower Enclosure`, `Bath 1 Mirror`, `Kitchen Cabinets`, `Skylight Glass`, `Rain Gutter`).

- **Key fields:**
  - `title`, `description`
  - `status`: `planned | in_progress | done | canceled`
  - `priority`: `P0 | P1 | P2 | P3`
- **Role in the graph:** Separates *"what should exist in a room"* from *"the actions required to get there"*. Multiple deliverables in the same room (e.g., shower enclosure + mirror) are tracked independently while sharing upstream tasks or vendor bundles.
- **Calendar blockers:** When a `Deliverable` cannot start until a specific date or window, model that blocker as a named `Gate` with `unlock_date` and connect `Deliverable --DEPENDS_ON--> Gate` so the reason for waiting is explicit and reusable.

### 3.4 `Task` (Executable Action)
Represents concrete work someone performs—either tied to a `Deliverable`, advancing a `Gate`, standalone in a `Space` (e.g., routine maintenance like `Mow Lawn` without requiring an artificial `Deliverable`), or room-agnostic across multiple rooms (e.g., `Request Glazing Quotes`).

- **Key fields:**
  - `title`, `description`
  - `parent_id` *(optional)*: operational subtask breakdown (`Task → Task`)
  - `execution_type`:
    - `diy` — solo work requiring no external party
    - `outreach` — quick messaging/quote requests that usually transition to waiting
    - `purchase` — buying a defined item
    - `vendor` — execution performed by a contractor/provider
    - `discovery` — research/scoping work expected to expand into new tasks or deliverables
  - `status`: `todo | in_progress | done | canceled`
  - `priority`: `P0 | P1 | P2 | P3`
  - `ball_in_court`: `me | external`
  - `waiting_on` *(optional)*: reference to a `Contact` entity when `ball_in_court = external`
  - `follow_up_date` *(optional)*: check-in / reminder date
  - `unlock_date` *(optional)*: lightweight personal defer ("start not before") date for a single task without creating a full `Gate` (e.g., *"Call electrician back next Monday"*)

### 3.5 `Bundle` (Vendor / Work-Window Combo)
Represents a cross-cutting grouping used to consolidate quotes, purchases, or disruptive work windows across rooms and tracks (e.g., `Glazing Combo`, `Ground Floor Rough-In Window`).

- **Key fields:** `title`, `description`, `kind` (e.g., `vendor_quote | work_window | purchase_batch`), `notes`, optional quote/execution metadata, and optional linked `Contact`(s) (candidate or selected vendors).
- **Never propagates blocking.**

### 3.6 `Contact` (External Party / Vendor / Provider)
Represents a person, contractor, vendor, or service provider you coordinate with (e.g., `Architect Studio A`, `Glazier A`, `Electrician B`, `Utility Provider`).

- **Key fields:** `name`, `role` / `trade` *(optional)*, contact details (`phone`, `email`, `notes` — stored strictly in local/private storage, never in Git).
- **Rich context:** Maintains its own chronological conversation/activity timeline (notes, quotes, attachments), and lets you inspect every `Gate`, `Task`, and `Bundle` associated with that contact in one place.
- **Never propagates blocking.**

---

## 4. Typed Graph Edges

| Edge | Source → Target | Cardinality | Purpose | Propagates Blocking? |
| :--- | :--- | :--- | :--- | :--- |
| `PARENT_OF` | `Space → Space` or `Task → Task` | 1:N (tree) | Whole-part breakdown between same-type entities | Yes (for `Task → Task` only) |
| `IN_SPACE` | `Deliverable \| Task → Space` | N:N | Associates physical outcomes or standalone tasks with 0, 1, or more spaces | No |
| `FULFILLS` | `Task → Deliverable` | N:N (typically N:1) | Task directly builds, installs, or delivers a physical `Deliverable` | Yes (`Deliverable` → fulfilling `Task`s) |
| `ADVANCES` | `Task → Gate` | N:N (typically N:1) | Task pushes an external `Gate` toward unlocking (e.g., following up on a ticket) | **No** (a locked `Gate` never blocks its `ADVANCES` tasks) |
| `DEPENDS_ON` | `Gate \| Deliverable \| Task → Gate \| Deliverable \| Task` | N:N (DAG) | Hard precedence: source cannot proceed until target is resolved | Yes (target → source) |
| `IN_BUNDLE` | `Task \| Deliverable → Bundle` | N:N | Groups items for quoting, procurement, or shared work windows | No |
| `WAITING_ON` | `Gate \| Task → Contact` | N:1 (optional) | Identifies which `Contact` holds the ball when `ball_in_court = external` | No |
| `HAS_CONTACT` | `Bundle → Contact` | N:N (optional) | Associates candidate or selected vendor `Contact`s with a `Bundle` | No |

### Why `FULFILLS` and `ADVANCES` Are Distinct
- **`FULFILLS` (`Task → Deliverable`):** When the `Deliverable` is blocked, its fulfilling tasks inherit the block. When all active fulfilling tasks finish, the `Deliverable` is ready to be marked `done`.
- **`ADVANCES` (`Task → Gate`):** A `Gate` being `locked` **must not** block its advancing tasks (otherwise you could never act to unblock a locked gate). Conversely, finishing all advancing tasks **does not** automatically unlock the `Gate`, because final unlocking depends on an external party or event.

---

## 5. Core Domain Invariants & Derived State

These rules are pure, deterministic functions in `src/domain/` and form the core contract for TDD.

### 5.1 Acyclicity Invariants
1. `Space` `PARENT_OF` edges must form a forest (no self-parenting, no cycles).
2. `Task` `PARENT_OF` edges must form a forest (no self-parenting, no cycles).
3. `DEPENDS_ON` edges must form a **DAG** across all blockable nodes (`Gate`, `Deliverable`, `Task`).
4. The combined blocking graph (`DEPENDS_ON` + inherited `Task` `PARENT_OF` + `FULFILLS` propagation) must not contain cycles—for example, a `Deliverable` cannot `DEPENDS_ON` a `Task` that `FULFILLS` that same `Deliverable`.

### 5.2 Resolution Semantics
A node counts as **resolved** (no longer blocking dependents) when:
- `Gate`: `status === "unlocked"` (note: a date-only gate with `unlock_date <= today` may auto-unlock or prompt unlock, finalized in `docs/specs/`).
- `Deliverable`: `status ∈ {"done", "canceled"}`.
- `Task`: `status ∈ {"done", "canceled"}`.

### 5.3 Computed Blocking (`is_blocked` & `blocking_reasons`)
Blocking is **always computed**, never manually toggled:

1. **Direct blocking:** A node (`Gate`, `Deliverable`, or `Task`) is directly blocked if:
   - Any target of its `DEPENDS_ON` edges is **not resolved**, OR
   - (`Gate` or `Task`) It has an `unlock_date > today`.
2. **Inherited blocking:**
   - A `Task` inherits blocking from any blocked `Task` ancestor (`PARENT_OF`).
   - A `Task` with `FULFILLS` edge(s) inherits blocking if any fulfilled `Deliverable` is blocked.
   - A `Task` with `ADVANCES` edge(s) does **not** inherit blocking from the `Gate`'s `locked` status (any real prerequisite for that task must be modeled via `DEPENDS_ON` on the task itself).
   - `IN_SPACE`, `IN_BUNDLE`, `WAITING_ON`, and `HAS_CONTACT` never propagate blocking.
3. **Explainability:** The domain engine must return the exact `blocking_reasons` (root blockers, unresolved dependencies, inherited source, or future `unlock_date`) so the UI can always explain *why* an item is blocked.

### 5.4 Safe Hybrid Completion
- **Parent `Task`:** A `Task` with one or more active children (`status ∈ {"todo", "in_progress"}`) cannot transition to `done` until all active children are `done` or `canceled`. When the last active child completes, the domain exposes an optional auto-complete behavior (or marks the parent ready to complete).
- **`Deliverable`:** A `Deliverable` with one or more active `FULFILLS` tasks cannot transition to `done` until all active fulfilling tasks are `done` or `canceled` (with the same optional auto-complete helper).
- **`Gate`:** Unlocked explicitly once the external condition is satisfied (or when a pure calendar gate passes `unlock_date`).

### 5.5 Effective Priority Propagation (Upstream)
Priorities rank as `P0` (highest) < `P1` < `P2` < `P3` (lowest).

Every blockable node (`Task`, `Deliverable`, `Gate`) computes an **`effective_priority`**:
- Start from its own explicit priority (defaulting to `P3` if unset on a `Gate`).
- Take the highest priority (lowest numeric rank) across itself and the `effective_priority` of all **unresolved downstream nodes** that depend on it (via `DEPENDS_ON`, `FULFILLS`, or `PARENT_OF`).
- *Example:* A room-agnostic quoting task (`P2`) that unblocks `Kitchen Cabinets (P1)` and `Guest Room Cabinets (P3)` automatically surfaces with `effective_priority = P1`.

### 5.6 Operational Actionability & Ball-in-Court
Once a `Task` is unblocked (`is_blocked === false`) and active (`status ∈ {"todo", "in_progress"}`), `ball_in_court` separates:
- **Actionable Now (`ball_in_court === "me"`):** Ready for the user to act on immediately, filterable by `execution_type` (e.g., *Unblocked + Me + DIY* or *Unblocked + Me + Outreach*).
- **Waiting on Third Parties (`ball_in_court === "external"`):** Unblocked work (or locked `Gate`s) linked to a `Contact` via `WAITING_ON`, highlighting overdue items when `follow_up_date <= today`.

---

## 6. Synthetic Example Graph

```mermaid
flowchart LR
  %% Spaces
  S_BATH1["Space: Bath 1"]
  S_GARAGE["Space: Garage"]

  %% Contacts
  C_ARCH["Contact: Architect Studio A"]
  C_GLAZIER["Contact: Glazier A"]
  C_ISP["Contact: Fiber Provider"]

  %% Gates
  G_PLAN["Gate: Architectural Plan (locked)"]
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

  %% Spatial membership
  D_SHOWER -. IN_SPACE .-> S_BATH1
  D_MIRROR -. IN_SPACE .-> S_BATH1
  D_SKYLIGHT -. IN_SPACE .-> S_GARAGE
  D_GUTTER -. IN_SPACE .-> S_GARAGE

  %% Bundle & Contact links
  T_QUOTE -. IN_BUNDLE .-> B_GLAZING
  D_SHOWER -. IN_BUNDLE .-> B_GLAZING
  D_MIRROR -. IN_BUNDLE .-> B_GLAZING
  D_SKYLIGHT -. IN_BUNDLE .-> B_GLAZING
  B_GLAZING -. HAS_CONTACT .-> C_GLAZIER
  G_PLAN -. WAITING_ON .-> C_ARCH
  G_FIBER -. WAITING_ON .-> C_ISP

  %% Precedence (DEPENDS_ON)
  D_SHOWER == DEPENDS_ON ==> T_QUOTE
  D_MIRROR == DEPENDS_ON ==> T_QUOTE
  D_SKYLIGHT == DEPENDS_ON ==> T_QUOTE
  D_GUTTER == DEPENDS_ON ==> D_SKYLIGHT
  D_MIRROR == DEPENDS_ON ==> G_PLAN

  %% Fulfillment & Gate advancement
  T_INSTALL_SHOWER -- FULFILLS --> D_SHOWER
  T_TICKET -- ADVANCES --> G_FIBER
```

In this synthetic graph:
- `Request Glazing Quotes` is **unblocked**, room-agnostic, and inherits `effective_priority = P1` from `Shower Enclosure` and `Skylight Glass`.
- `Install Shower Enclosure` inherits blocking from `Shower Enclosure` (via `FULFILLS`) until `Request Glazing Quotes` completes.
- `Rain Gutter` is transitively blocked by `Skylight Glass` ← `Request Glazing Quotes`.
- `Follow Up on Service Ticket` is **unblocked** even though `Fiber Availability` is `locked` (because it connects via `ADVANCES`, not `FULFILLS`).
- Opening `Contact: Glazier A` surfaces `Bundle: Glazing Combo`, all linked items, and the conversation log in one place; opening `Contact: Architect Studio A` surfaces `Gate: Architectural Plan` and everything it blocks.

---

## 7. High-Level Extension Hooks (Deferred to `docs/specs/`)

The following cross-cutting capabilities are accounted for conceptually in the model and will be specified in detail under `docs/specs/` prior to implementation:

1. **Activity Timeline & Attachments:** Every core entity (`Gate`, `Deliverable`, `Task`, `Bundle`, `Space`, `Contact`) supports chronological status updates/comments and references to locally stored compressed photo attachments (separate IndexedDB store; lightweight JSON export plus full `.zip` backup with media).
2. **Follow-Up Reminders:** Optional reminder triggers derived from `follow_up_date` and `unlock_date`.
3. **Dynamic `discovery` Expansion:** Guided workflow to spawn child `Task`s, new `Deliverable`s, and `DEPENDS_ON` edges when researching an open-ended scope.
4. **Schema Versioning & Sync:** Versioned snapshot schema for JSON export/import and a pluggable Phase 2 client-side `SyncAdapter`.

# CasaOps — Multi-Perspective Explorer & Entity Detail UI Specification (`src/ui/`)

- **Originating Issue:** `#11` (`feat(ui): build multi-perspective explorer (Spaces, Gates, Deliverables, Bundles, Contacts)`)
- **Foundational & Companion Specs:** [`docs/domain-model.md`](../domain-model.md), [`docs/ux-views.md`](../ux-views.md) (§2, §3, §5, §6.4, §6.5, §9, §10.1), [`docs/specs/domain-engine.md`](./domain-engine.md) (§4, §5, §6, §7), [`docs/specs/operational-queues-ui.md`](./operational-queues-ui.md) (§1, §2, §6, §7, §8, §9)
- **Target Module Boundary:** `src/ui/` (`Explore` views, upgraded unified `EntityInspectionDrawer`, entity creation/deletion/bulk-wire/specs modals, and pure UI view-model/filter helpers consuming `src/domain/` and `src/storage/`)

> **Privacy note:** All examples, sample room names, measurements, vendor names, and workflows in this specification are strictly synthetic and anonymized. Real household data stays exclusively in local browser storage (or private user-controlled JSON backups outside Git).

---

## 1. Purpose, Scope & Architectural Boundaries

This specification defines the complete, implementation-ready UI architecture, state contracts, and interaction rules for **CasaOps's `Explore` hub across all 6 core entities (`Space`, `Gate`, `Deliverable`, `Task`, `Bundle`, `Contact`)**, the evolution of the shared **`EntityInspectionDrawer`** into a full entity & relationship editor, **Pinned Reference Specs & Links**, **`Bundle` vendor-role management**, **Link Gate to Bundle (`Bulk-Wire Gate to Bundle`)**, and **safe entity creation/deletion** for **Phase 1 (Offline-First PWA)**.

Issue `#11` plugs directly into the Application Shell, Hash Router, `CasaOpsAppProvider`, `RefinementBar`, `QuickContactSheet`, and `EntityInspectionDrawer` contracts established in `#10` (`docs/specs/operational-queues-ui.md`), ensuring seamless bidirectional navigation across `Focus` ↔ `Explore` ↔ all 6 entities without duplicating views or domain logic.

### In Scope (`#11`)
1. **`Explore` Routing, Shell Integration & Perspective Hub:**
   - Canonical hash routes (`#/explore/spaces`, `#/explore/gates`, `#/explore/deliverables`, `#/explore/tasks`, `#/explore/bundles`, `#/explore/contacts`) with optional `?inspect=<id>` suffix and remembered last-visited perspective (defaulting to `spaces` on first visit).
   - Desktop (`>= 768px`) left navigation rail quick entity sub-links under `Explore`; Mobile (`< 768px`) non-clipping **3×2 segmented grid** (`44px` cells) inside `Explore` paired with a persistent 1-line plain-language entity hint.
   - Perspective-specific empty onboarding states so `#/explore` has zero dead ends even on a fresh household.
2. **All 6 Entity Perspectives:**
   - **`Space` Explorer:** Searchable, collapsible spatial tree (`Space → Space` via `PARENT_OF`, expanded by default with *Expand/Collapse all*), clearly separated direct counts and subtree `SpaceRollup` progress (`done / (active + done)`, `deferred` shown separately, `"Nothing planned yet"` when completely empty vs `"No active items · N paused"` when paused-only), spec counts, and `+ New Space` / `+ Add Sub-space`.
   - **`Gate` Explorer:** Phased milestone tree (`Gate → Gate` via `PARENT_OF`) keeping mixed-status sub-gate hierarchies intact inside their locked parent group and moving the entire tree to a collapsed **`Unlocked`** section only when the umbrella unlocks; inline status pills, `Unlock Date` countdown, `Holds N items`, full delegation rollup (surfacing advancing tasks' `Turn`, blocked state, and overdue follow-ups alongside `gate.follow_up_date`), and 1-tap `Unlock Gate` (disabled with combined plain-English explanation when blocked and/or holding locked sub-gates).
   - **`Deliverable` Explorer:** Filterable physical-outcomes view defaulting to **`By Space`** grouping (with `Unassigned / Whole House` group, multi-space `"Also in <Other>"` pills, filtered-group pruning, and deduplicated header counts split cleanly into `active`, `done`, and `canceled`), quick grouping switcher (`By Space | By Status | By Bundle`), plain-language delivery progress (explaining prep vs. delivery steps and showing `coordination`/`TBD` steps transparently), root-blocker badges, and collapsed **`Completed & Canceled`** section at the bottom.
   - **`Task` Explorer:** Full searchable, multi-filterable task ledger (mobile `Filters (N)` bottom sheet + active pills; desktop inline toolbar), flat by default with `Part of: <Parent>` breadcrumbs, `2 of 4 subtasks open` / `Ready to Complete` parent badges, direct tappable **`Specs (N)`** chip when inherited room specs exist, optional **`Tree`** view (with `Expand/Collapse all`, in-parent collapsible resolved subtasks, and preserved hierarchy under `Space`-only filtering), and collapsed **`Completed & Canceled`** section at the bottom.
   - **`Bundle` Explorer:** Filterable cards by `Bundle.kind` (`Vendor Quote`, `Work Window`, `Purchase Batch`) and search, `BundleRollup` progress + highest `effective_priority`, grouped `HAS_CONTACT` vendors (`Selected`, `Candidate`, `Rejected`), live member status preview, primary card click / **`Open Bundle`**, and secondary **`Link Gate`** action (plus in `Bundle` and `Gate` Detail).
   - **`Contact` Hub:** Searchable vendor/helper directory filterable by role/trade and overdue follow-ups, displaying operational counters (including non-rejected single/selected `Bundle`-inherited tasks without double-counting multi-candidate bundles) and 1-tap **`WhatsApp` / `Call` / `Email`** buttons directly on directory cards, paired with the full operational `Contact` Detail profile, header **`Activity (N)`** jump chip, and **Aggregated Activity Timeline** (`All Linked Activity` *[default]* vs `Direct Notes Only`).
3. **Pinned Reference Specs & Links:**
   - Dedicated **Pinned Reference Specs & Links** card near the top of `Space` Detail supporting full CRUD (`addReferenceSpec`, `updateReferenceSpec`, `removeReferenceSpec`), 1-tap **`Copy`** + card-header **`Copy all`**, protected `⋯` menu for **`Copy with room & label`**, **`Edit`**, and inline-confirmed **`Delete`**, and smart `http(s)` link input (`type="text" inputMode="url"` with 1-tap **`Add https://`** quick-fix).
   - Lightweight **`Specs (N)`** quick-preview button/sheet on `Task` rows & `Task` Detail (`getTaskInheritedSpaceSpecs`, covering multi-room tasks) and `Deliverable` Detail (direct `IN_SPACE` specs), avoiding spec duplication outside `Space`.
4. **Unified Entity Detail Editing, Relationship Pickers & Guardrails:**
   - Evolves `#10`'s shared `EntityInspectionDrawer` with hybrid calm editing (immediate saves with `[Undo]` for structured controls; explicit `Edit → Save / Cancel` with stale-draft multi-tab conflict detection and unsaved-close confirmation for free-text fields), labeled **`← Back to <Entity>`**, and clean `×` Close URL cleanup.
   - Full intent-labeled relationship editors (`Blocked By`, `Blocks / Unlocks`, `Work to Deliver This` [Create new & Link existing] / `Delivers`, `Actions Pushing This Gate` [Create new & Link existing] / `Pushes`, `Sub-spaces` / `Sub-gates` / `Subtasks` / `Part of`, `Spaces`, `Bundles`, `Contacts` with inline 1-tap `WhatsApp`/`Call`/`Email`) powered uniformly by `checkCandidateEdge` across `Space`, `Gate`, and `Task` for direction-accurate proactive loop dimming and plain-language explanations.
   - Modeling anti-pattern guardrails: non-blocking advisory + cycle-checked 1-tap **`Link as Blocked By instead`** for both linking and creating `discovery`/`outreach` tasks under `Deliverable → Work to Deliver This`; disabled `+ Add Subtask` and dimmed `Part of` parent candidates for `discovery` tasks.
   - `Bundle` vendor-role management (`Selected` / `Candidate` / `Rejected`) via `updateBundleContactRole`, surfacing waiting/overdue quote cues, flagging active outreach tasks on `Rejected` vendors, and offering a non-blocking Refinement Bar suggestion (*"Mark other N candidate(s) as Rejected?"*) whose `[Undo]` reverts only the batch rejection.
5. **Link Gate to Bundle (`Bulk-Wire`), Entity Creation & Safe Deletion:**
   - Complete **`Link Gate to Bundle`** modal powered by `previewBulkWireGateToBundle` and `bulkWireGateToBundle` (plain-English copy, locked-gate-first picker, defaulting released `FULFILLS` tasks **unchecked** when their `Deliverable` is unchecked, badging non-bundle `FULFILLS` targets `"Not directly in bundle"`, inline `hint_code` + inspectable loop details without resetting checkboxes, and `[Undo]`).
   - Lightweight creation modals for `Space` (incl. `+ Add Sub-space`), `Bundle`, and `Contact`; contextual delegation to `CaptureProvider` (`openCapture`) for `Task`, `Deliverable`, and `Gate` (extending `CaptureContext` with optional `parentGateId` and `advancesGateId`).
   - Safe **Delete Entity** in the Entity Detail `⋯` overflow menu backed by `simulateDeleteImpact` and `deleteEntity` (explicit choice between `reparent_to_parent` and `cascade`, explicit visibility of lost parent `Space` specs and unassigned deliverables, **`Open <Grandparent>`** shortcut on `CONTAINMENT_INCONSISTENCY`, drawer back-stack pruning, and post-delete `[Undo]` reopening the restored entity).

### Out of Scope (`#11`) & Clean Handoff Boundaries

| Deferred Capability | Target Issue | Extension Slot Prepared / Preserved in `#11` |
| :--- | :--- | :--- |
| Interactive DAG Canvas (desktop) & 3-band Lineage Navigator (mobile) | `#12` | `GraphViewSlot` route + `"View in Graph"` hook (`onViewInGraph(entityId)`) inside Entity Detail relationship sections |
| Full `< 5s` 4-entity Quick Capture drawer, full editable Activity Timeline note composer inside Entity Detail, Guided `discovery` Expansion drawer, inline task creation from `Blocks / Unlocks` | `#13` | Extended `CaptureContext` (`parentGateId`, `advancesGateId`); `onExpandDiscovery(taskId)` hook on `discovery` tasks; Activity Timeline composer slot above timeline entries (`#11` preserves read-only viewing + `Contact` filter toggle, while Refinement Bar `[+ Note]` remains available) |
| Photo attachments & `.zip` backup; Multi-device `SyncAdapter`; Tags & quote comparison tab | `#14`–`#16` | Reserved detail tabs/slots in `Bundle` & `Deliverable` Detail and `Explore` filter bars (`docs/ux-views.md` §10.2) |

### Non-Negotiable Architecture Rules
1. **Zero Domain Logic Duplication in `src/ui/`:** All rollups (`derived.space_rollups`, `derived.bundle_rollups`), blocking/priority/blast-radius derivations, contact fallbacks (`derived.task_contact_fallbacks`), inherited space specs (`getTaskInheritedSpaceSpecs`), aggregated contact timelines (`getContactAggregatedTimeline`), candidate edge checks (`checkCandidateEdge`), bulk-wire previews/commits (`previewBulkWireGateToBundle`, `bulkWireGateToBundle`), deletion impact checks (`simulateDeleteImpact`, `deleteEntity`), and entity/edge mutations **must** be called directly from `src/domain/`. UI helpers (`src/ui/explore/*`) perform only display grouping, filtering, tree state, and formatting.
2. **Strict `src/domain/` & `src/storage/` Boundaries:** `src/ui/` imports only from `src/domain/` and `src/storage/` public barrels. Zero changes to persisted `CasaOpsGraph` schemas, `DeleteChildrenPolicy`, or `BackupMetadata` are introduced for UI state (such as expanded trees, grouping mode, or last-visited perspective).
3. **Deterministic Time, Clipboard & Storage Injection:** All new views and modals consume `CasaOpsAppProvider`'s injected `storage`, `clock`, `localDateClock`, `idGenerator`, and `refinementAutoDismissMs`, plus an injectable clipboard helper (`copyText?: (text: string) => Promise<boolean>`) so Vitest + React Testing Library tests run deterministically without browser-API flake.
4. **English-Only Plain-Language Copy & Strict Privacy:** Every user-facing string, accessible label, tooltip, and fixture is written in natural plain English with zero real personal data. Keep the 6 core entity names (`Space`, `Gate`, `Deliverable`, `Task`, `Bundle`, `Contact`) consistently paired with plain-English 1-line hints, and translate all internal enum/graph terms cleanly via shared `src/ui/format/labels.ts` (syncing shared labels such as **`Waiting on paused work`** across both `Focus` and `Explore`).
5. **Visual & Touch Consistency with `#10`:** Reuse CSS Modules (`*.module.css`), semantic tokens in `src/ui/styles/tokens.css`, `lucide-react` icons, WCAG AA contrast (`>= 4.5:1` light & dark), and `44×44px` minimum interactive targets on mobile (`< 768px`).

---

## 2. Explore Routing, Shell Integration & Session Persistence

### 2.1 Canonical Hash Routes (`src/ui/routing/hashRouter.ts`)

Extend `#10`'s `AppRoute` cleanly while remaining 100% backwards-compatible with existing `#/focus/*` and `#/graph` routes:

```ts
export type ExplorePerspective =
  | "spaces"
  | "gates"
  | "deliverables"
  | "tasks"
  | "bundles"
  | "contacts";

export interface AppRoute {
  readonly pillar: PrimaryPillar; // "focus" | "explore" | "graph"
  readonly focusSegment: FocusSegment;
  readonly explorePerspective: ExplorePerspective; // active when pillar === "explore"
  readonly inspectId: EntityId | null;
}
```

- **Canonical hash formats:**
  - `#/explore/spaces`, `#/explore/gates`, `#/explore/deliverables`, `#/explore/tasks`, `#/explore/bundles`, `#/explore/contacts`
  - Optional inspection query suffix on any perspective: e.g., `#/explore/bundles?inspect=bundle_glazing_combo`
- **Bare `#/explore` and unknown sub-path resolution:**
  - Navigating to `#/explore`, `#/explore/`, or `#/explore/<unknown>` resolves to `#/explore/<lastVisited>` using `localStorage` key `casaops.ui.explore.lastPerspective.v1` (validated against the 6 allowed keys; defaults to `"spaces"` on first visit or when `localStorage` is unavailable), normalizing silently via `history.replaceState` while preserving any valid `?inspect=<id>`.
  - Navigating to any valid `#/explore/<perspective>` persists that perspective to `casaops.ui.explore.lastPerspective.v1` (wrapped in `try/catch`).
- **Bidirectional Cross-Entity Navigation & History Cleanup:**
  - Tapping any entity row or chip inside `Explore` opens it in the unified `EntityInspectionDrawer` (initializing or pushing onto the internal back-stack + `history.pushState` with `?inspect=<id>` while keeping the active `#/explore/<perspective>` view intact underneath).
  - Cross-entity jumps inside the drawer (`Space → Deliverable → Task → Gate → Bundle → Contact`) push cleanly onto the back-stack; the Back button explicitly reads **`← Back to <Previous Entity Title>`** (truncated cleanly with ellipsis on 360px screens), and pressing Back or mobile browser Back (`popstate`) unwinds one step at a time.
  - Clicking **`×` Close** (or pressing `Escape`) confirms if any free-text draft has unsaved changes (§5.1), then clears the internal back-stack completely and strips `?inspect=<id>` via `history.replaceState` so subsequent browser Back navigation never resurrects a closed drawer chain.

### 2.2 Responsive Chrome & Persistent Plain-Language Hints

| Region | Mobile (`< 768px`) | Desktop (`>= 768px`) |
| :--- | :--- | :--- |
| **Left Rail / Bottom Nav** | Bottom tab 2 (`Explore`) stays active across all 6 `#/explore/*` routes. | Left rail (`220px`) renders `Explore` as a primary item with **6 indented quick entity sub-links** (`Spaces`, `Gates`, `Deliverables`, `Tasks`, `Bundles`, `Contacts`) directly underneath, showing compact counts and `aria-current="page"`. |
| **Perspective Switcher** | Compact **3×2 segmented grid** (`role="tablist"`, zero horizontal clipping at `360px`! Row 1: `Spaces`, `Gates`, `Deliverables`; Row 2: `Tasks`, `Bundles`, `Contacts`; each cell `>= 44px` height). | Handled cleanly by the left rail quick entity sub-links (no duplicate heavy tab bar). |
| **Perspective Header & Always-Visible Hint** | Always renders the active perspective title, its **persistent 1-line plain-language hint** (even when populated!), count summary, and primary **`+ New <Entity>`** button. | Same persistent 1-line plain-language hint directly beneath the perspective title alongside the primary **`+ New <Entity>`** button. |
| **Entity Detail** | Full-screen unified `EntityInspectionDrawer` (`role="dialog"`, `aria-modal="true"`) with **`← Back to <Entity>`** and **`×` Close**. | Persistent right side `EntityInspectionDrawer` (`420px`, with **Expand to Full Page** toggle) alongside the active Explorer list/tree. |

#### Canonical Plain-Language Perspective & Vocabulary Hints (`src/ui/format/labels.ts`)
- **Perspective subtitles (always visible below header title):**
  - `Spaces` — *"Rooms and zones in your home, plus pinned room measurements and links"*
  - `Gates` — *"External blockers, approvals, or future unlock dates"*
  - `Deliverables` — *"Finished physical outcomes or installations to complete in your home"*
  - `Tasks` — *"Concrete steps to do yourself, buy, quote, or research"*
  - `Bundles` — *"Cross-room vendor combos, work windows, or purchase batches — groups items without blocking them"*
  - `Contacts` — *"Vendors, contractors, providers, and helpers"*
- **Concise inline/helper vocabulary cues (consistent across `Focus` and `Explore`):**
  - `Execution Type`: `DIY` (*Do it yourself*), `Outreach` (*Quotes or messages*), `Purchase` (*Buy item or material*), `Vendor` (*Contractor work*), `Coordination` (*Logistics or handoffs*), `Discovery` (*Research or scoping*), `TBD` (*Type not set yet*).
  - `Turn`: `My Turn` (*You can act now*), `Waiting on External` (*Waiting on someone else*), `Passive / Date-Driven` (*Waits for a calendar date or outside event with no active owner*).
  - `Check-In`: *"Reminder date to follow up"* (tapping **`Check-In`** opens `#10`'s date popover `[+2d]`, `[+1w]`, `[Pick Date]`, `[Clear]`).
  - `Priority` elevation: **`P1 · raised`** badge carries accessible/inline explanation (*"Raised from `<Own>` because it blocks `<Source>`"*).

### 2.3 `Explore` UI Session Persistence (`src/ui/explore/sessionState.ts`)

Store non-persisted browsing ergonomics in `window.sessionStorage` under key `casaops.ui.explore.v1` (wrapped in `try/catch` with structural validation and stale-ID pruning via `pruneExploreSessionState(state, graph)` on every graph change/import/delete):

```ts
export type DeliverableGroupBy = "space" | "status" | "bundle";

export interface ExploreUiSessionState {
  readonly spaces: {
    readonly search: string;
  };
  readonly collapsedSpaceIds: readonly EntityId[];      // empty => all expanded by default
  readonly collapsedGateIds: readonly EntityId[];       // empty => all expanded by default
  readonly collapsedTaskIds: readonly EntityId[];       // used in Task Tree view
  readonly resolvedSectionExpanded: {
    readonly gates: boolean;                            // default false ("Unlocked")
    readonly deliverables: boolean;                     // default false ("Completed & Canceled")
    readonly tasks: boolean;                            // default false ("Completed & Canceled")
  };
  readonly deliverables: {
    readonly groupBy: DeliverableGroupBy;               // default "space"
    readonly search: string;
    readonly spaceIds: readonly EntityId[];
    readonly bundleIds: readonly EntityId[];
    readonly statuses: readonly DeliverableComputedStatusFilter[];
    readonly priorities: readonly Priority[];
  };
  readonly tasks: {
    readonly viewMode: "flat" | "tree";                 // default "flat"
    readonly search: string;
    readonly statuses: readonly TaskStatusFilter[];
    readonly executionTypes: readonly ExecutionTypeFilterValue[];
    readonly ballInCourt: readonly TaskBallInCourt[];
    readonly spaceIds: readonly EntityId[];
    readonly bundleIds: readonly EntityId[];
    readonly contactIds: readonly EntityId[];
    readonly priorities: readonly Priority[];
  };
  readonly bundles: {
    readonly search: string;
    readonly kinds: readonly BundleKind[];
  };
  readonly contacts: {
    readonly search: string;
    readonly trades: readonly string[];
    readonly overdueOnly: boolean;
    readonly activeOnly: boolean;
  };
}
```

### 2.4 Empty-Household & Per-Perspective Empty States

- If the entire household graph has `0` entities, each perspective renders a calm onboarding card tailored to that perspective (e.g., in `Spaces`: *"No rooms or zones added yet — create your first Space or load the sample household to explore."* with **`+ New Space`**, **`Import JSON Backup`**, and **`Load Sample Household`**).
- If the household has other entities but the current perspective has `0` items, renders a concise perspective empty card with its plain-language hint and primary **`+ New <Entity>`** button.
- If a perspective has items but active filters/search yield `0` matches, renders *"No `<entities>` match your current filters"* + 1-tap **`Clear filters`** button.

---

## 3. The 6 Entity Perspectives

### 3.1 `Space` Explorer (`#/explore/spaces`)

- **Header & Controls:** Title `Spaces` + persistent hint, instant search box (`Search rooms…`, matching `title`/`description`), **`Expand all` / `Collapse all`** button (when ≥ 1 parent space exists), and primary **`+ New Space`** button.
- **Spatial Tree Structure & Search Behavior:**
  - Renders the `Space` forest (`Space.parent_id`) in deterministic alphabetical order (`compareStringsDeterministic(title) → id`) at every depth level, **expanded by default** (`collapsedSpaceIds` empty).
  - When `spaces.search` is non-empty, keeps every matching `Space` together with its **ancestor chain** (ancestors visually muted if they don't match directly, auto-expanded so matching sub-rooms stay grounded in their room hierarchy).
  - Each parent space renders a `44×44px` chevron toggle (`aria-expanded`) on the left, independent of row click.
  - Visual indentation: `16px`/level on mobile (clamped at depth 4 with a compact parent path cue so 360px rows never crush) and `20px`/level on desktop.
- **Row Anatomy (Explicit Direct vs. Total Distinction):**
  - Space title + subtle `N sub-rooms` count when collapsed.
  - **Total Progress Rollup** strictly from `derived.space_rollups[space.id]` (clearly labeled **`Total (with sub-rooms):`** when the space has children):
    - When `rollup.has_active_or_done === true`: progress bar + **`<done> / <active + done> done`** (appending muted **`· <deferred> paused`** when `rollup.deferred > 0`).
    - When `rollup.has_active_or_done === false && rollup.deferred > 0`: calm muted **`No active items · <deferred> paused`**.
    - When `rollup.has_active_or_done === false && rollup.deferred === 0`: calm muted **`Nothing planned yet`** (never `"0 / 0"` or `"100%"`, and never implying hidden items on a brand-new room).
  - **Direct Room Cues:**
    - Pinned specs pill when direct `reference_specs` count `> 0`: **`N spec(s)`**.
    - Direct active counts clearly distinguished from total rollups when children exist: e.g., **`Direct: 2 deliverables · 1 task`** (or simply `2 deliverables · 1 task` on leaf rooms).
  - **Quick Row Action:** Compact **`+ Sub-space`** button on desktop row/hover (and inside `Space` Detail on both mobile & desktop).
  - **Clicking Row Body:** Opens `Space` Detail in the unified `EntityInspectionDrawer` (including **`Filter Focus to <Space>`**, **`Show on map`** when bound to a floor-plan room region, and a **`Fixtures`** section listing room fixtures). *(Note: `Space` Detail lists direct `IN_SPACE` Deliverables, direct standalone Tasks, Sub-spaces, and Fixtures; room-agnostic bundle-linked tasks appear in `Bundle`/`Task` Explorer while still inheriting room specs via `Specs (N)`.)*
- **Blueprint Map View (`List | Map`, see `docs/specs/house-blueprint-map.md`):** `Explore → Space` includes a segmented `List | Map` toggle (default `List`, remembered per device; `Map` disabled with an **Add a floor plan** CTA when no `FloorPlan` exists) routing to `#/explore/space/map` with optional `?floor=<floorId>&focus=<entityId|regionId>` deep links. `Deliverable` Detail adds a **`Fixtures this delivers`** (`TARGETS`) row plus read-only **`Via fixture`** derived `Space` chips, and `Task`/`Deliverable`/`Space`/`Fixture` detail drawers expose **`Show on map`** / **`Link on map`** actions.

### 3.2 `Gate` Explorer (`#/explore/gates`)

- **Header:** Title `Gates` + persistent hint, **`Expand all` / `Collapse all`** (when ≥ 1 umbrella gate exists), and primary **`+ New Gate`** button.
- **Hierarchy Preservation Invariant (`docs/ux-views.md` §5.1):**
  - Partition **root `Gate`s** (`parent_id === null`) into two sections:
    1. **Active / Locked Gates** (`status === "locked"`): renders each root `Gate` together with its **entire `PARENT_OF` sub-gate tree intact underneath it**—never detaching an `unlocked` child sub-gate while its umbrella parent remains `locked`.
    2. **Collapsible Section — `Unlocked (N)`** (collapsed by default; state in `resolvedSectionExpanded.gates`): lists root `Gate`s whose `status === "unlocked"` along with their unlocked sub-gate trees.
  - **Deterministic Ordering within Each Level:** `Ready to Unlock` first → `Locked` (by `effective_priority` `P0 → P3`, descending `blast_radius.total`, soonest `unlock_date`, alphabetical title → `id`) → `Unlocked` sub-gates last inside a locked umbrella.
- **Row Anatomy (Parent & Sub-Gate):**
  - Chevron toggle on umbrella gates (`aria-expanded`, expanded by default).
  - **Computed Status Pill:** `Unlocked`, `Ready to Unlock`, `Upcoming` (calm calendar tone for date-only wait), `Blocked` (operational blocker), or `Locked` (unblocked).
  - Priority badge (`effective_priority`, `P1 · raised` when inherited).
  - **Umbrella Progress Pill** (when `unlocked_sub_gate_count + locked_sub_gate_count > 0`): **`<unlocked> of <total> sub-gates unlocked`**.
  - **Delegation & Advancing-Task Rollup Cue (Zero Blind Spots):**
    - On non-delegated unblocked locked `Gate`s: renders the gate's own `Turn` pill (`My Turn`, `Waiting on External`, or `Passive / Date-Driven`).
    - On **delegated `Gate`s** (`derivedGate.is_delegated === true`): combines `derivedGate.delegated_to_task_ids` (active, unblocked, non-deferred `ADVANCES` tasks on this gate or its ancestors) with `derived.tasks[tid]` and `graph.tasks[tid]` to render an interactive pill **`Tracked via <N> active action(s)`** plus inline live status cues from those active advancing tasks:
      - Turn summary (`My Turn`, `Waiting`, or `My Turn + Waiting`).
      - Overdue cue (`Overdue <D>d`) whenever **either** `gate.follow_up_date <= today` **or** any advancing task in `delegated_to_task_ids` has `follow_up_date <= today` (showing earliest overdue cause!).
      - Tapping the pill pushes the `Gate` onto the drawer back-stack and opens the advancing task directly when `N === 1` (so **`← Back to <Gate>`** returns cleanly), or opens `Gate` Detail scrolled to `Actions Pushing This Gate` when `N > 1`.
    - **Blocked / Paused Advancing Actions (Independent of `is_delegated`):** Because `derivedGate.delegated_to_task_ids` strictly contains active unblocked non-deferred tasks (`is_delegated` flips `false` when all advancing tasks become blocked or paused), `Gate` Explorer also inspects unresolved `graph.edges.advances` edges targeting this gate (and ancestor gates) via `derived.tasks[tid]`: whenever ≥ 1 unresolved advancing task is `is_blocked` or `is_effectively_deferred`, renders a calm inline cue (e.g., **`1 advancing action blocked`** or **`1 advancing action paused`**) linking to that task / `Gate` Detail so stalled delegation never becomes invisible.
  - **Date & Impact Cues:** `Unlock Date` countdown (`In 12 days · Oct 15`, `Unlock date reached · Oct 15`), `Check-In Date` pill (`follow_up_date`), **`Holds N items`** (`blast_radius.total > 0`), and linked `Contact` chips.
  - **1-Tap Row Action & Combined Blocker Explanation:**
    - Let `hasDependsOnBlocker = derivedGate.blocking_reasons.some((r) => r.kind === "depends_on")`.
    - Eligible unblocked locked gate (`!derivedGate.is_blocked && derivedGate.locked_sub_gate_count === 0`): primary **`Unlock`** button → `transitionStatus(graph, gate.id, "unlocked", ctx, today)` with `[Undo]` + `TransitionStatusOutput` promotions.
    - Date-only future gate with 0 locked sub-gates (`derivedGate.is_date_only_wait && derivedGate.locked_sub_gate_count === 0`): secondary **`Unlock Early`** button → `transitionStatus(graph, gate.id, "unlocked", ctx, today)` (`early_unlock: true`, matching `#10` §4.3B) with `[Undo]`.
    - Ineligible locked gate (`hasDependsOnBlocker || derivedGate.locked_sub_gate_count > 0`): renders **`Unlock`** disabled (`aria-disabled="true"`) paired with a **combined plain-English explanation** naming **every** active hold cleanly (e.g., *"2 sub-gates still locked"*, *"Blocked by 1 prerequisite"*, or *"2 sub-gates still locked and blocked by 1 prerequisite"* — never dropping one reason when both apply).

### 3.3 `Deliverable` Explorer (`#/explore/deliverables`)

- **Header:** Title `Deliverables` + persistent hint, **accurate deduplicated count** (`<active> active · <done> done`, appending `· <canceled> canceled` strictly when `canceled > 0` — never labeling canceled items `"completed"`; whenever any search or filter is active, explicitly reads **`Showing X of Y active`** alongside resolved match count), and primary **`+ New Deliverable`** button.
- **Grouping Switcher (Persisted in `sessionStorage`):**
  - Segmented toggle: **`By Space`** *(default)* | **`By Status`** | **`By Bundle`**.
  - **Multi-Space / Multi-Bundle Membership & Filtered-Group Pruning:**
    - Under `By Space`: groups active deliverables under each directly linked `Space` (ordered alphabetically by full path, e.g., `Upstairs › Bath 1`), plus trailing **`Unassigned / Whole House`** for deliverables with 0 `IN_SPACE` edges. Multi-space deliverables appear under each linked `Space` group with a calm **`Also in <Other Space>`** pill (`+K` if > 2) while the header count remains strictly deduplicated.
    - **Filtered-Group Pruning:** When `deliverables.spaceIds` filter is active (expanded to selected spaces + their descendant sub-spaces), render **only** groups belonging to the filtered space set—hiding unrelated co-space groups (e.g., filtering to `Upstairs` shows `Upstairs › Bath 1` and hides `Garage`, while keeping the `Also in Garage` pill on the multi-room row!). Same pruning rule applies under `By Bundle` when `deliverables.bundleIds` is active.
    - Under `By Status`: groups active deliverables in operational urgency order:
      1. `Ready to Complete` (`derivedDeliv.is_ready_to_complete`)
      2. `Needs Next Action — Waiting on paused work` (`reason === "stalled_on_deferred_work"`)
      3. `Needs Next Action — No installation/purchase step yet` (`reason === "no_delivery_step_yet"`)
      4. `In Progress` (unblocked, non-deferred, ≥ 1 unresolved `FULFILLS` task, not stalled)
      5. `Blocked` (`derivedDeliv.is_blocked && !derivedDeliv.is_effectively_deferred`)
      6. `Paused` (`derivedDeliv.is_effectively_deferred`)
- **Responsive Contextual Filters (OR within dimension / AND across dimensions):**
  - **Desktop (`>= 768px`):** Inline search + multi-select popovers (`Space` tree-indented with subtree expansion, `Bundle`, `Status`, `Priority`).
  - **Mobile (`< 768px`):** Search input + pinned **`Filters (N)`** button + pinned **`Clear all`** (when `N > 0`) opening a Filter Bottom Sheet (`max-height: 80dvh`), plus removable active-filter pills underneath.
- **Row Anatomy & Transparent Delivery Progress:**
  - Priority badge (`effective_priority`, `P1 · raised` when inherited), title, and plain-English **Computed Status Pill** (`Ready to Complete`, `Waiting on paused work`, `No delivery step yet`, `In Progress`, `Blocked`, `Paused`, `Done`, `Canceled`).
  - When status is **`Waiting on paused work`**, surfaces the exact paused root cause inline (resolving `derived.deliverables[id].deferred_fulfills_ids` via `deferred_via_ids` per `#10` §4.2): **`Paused: <Step Title>`** (`+K more` if multiple, clickable to inspect/resume).
  - **Delivery Progress Copy (Zero Misleading Totals):**
    - Let `deliveryTasks` = non-canceled `FULFILLS` tasks with `execution_type ∈ { "diy", "purchase", "vendor" }`; let `otherUnresolvedFulfills` = non-canceled unresolved `FULFILLS` tasks with `execution_type ∈ { "coordination", null }` (not delivery and not prep).
    - When `deliveryTasks.length > 0`: **`<done_delivery_task_count> / <deliveryTasks.length> delivery steps`** (appending `· <otherUnresolvedFulfills> other open` if `> 0`).
    - When `deliveryTasks.length === 0`: **`0 delivery steps`** (appending **`· <done_prep_task_count> prep done`** when `done_prep_task_count > 0`, and/or **`· <otherUnresolvedFulfills> uncategorized/coordination step(s)`** when `> 0`), paired with an accessible info hint (*"Delivery steps are DIY, Purchase, or Vendor tasks; quotes and research count as prep"*).
  - Primary root-blocker badge (`#10` §4.4) when `is_blocked === true`, `Unlocks N` badge (`blast_radius.total >= 2`), and tappable **`Specs (N)`** pill if linked spaces have specs.
- **Resolved Section:**
  - Collapsible **`Completed & Canceled (<done + canceled>)`** section at the bottom (collapsed by default; expanded state in `resolvedSectionExpanded.deliverables`; filtered by active search/`Space`/`Bundle`/`Priority`).

### 3.4 `Task` Explorer (`#/explore/tasks`)

- **Header:** Title `Tasks` + persistent hint, accurate count (`<active> active · <done> done`, appending `· <canceled> canceled` when `> 0`; whenever any search or filter is active, explicitly reads **`Showing X of Y active`** alongside resolved match count), **`List` | `Tree`** toggle (default `List`), **`Expand all` / `Collapse all`** (shown when `viewMode === "tree"` and ≥ 1 parent task exists), and primary **`+ New Task`** button.
- **Responsive Contextual Filters & Search (Zero Mobile Crowding):**
  - **Desktop (`>= 768px`):** Inline search + multi-select popovers (`Status`, `Execution Type` incl. `TBD`, `Turn`, `Space` subtree, `Bundle`, `Contact` direct + non-rejected `Bundle` fallback, `Priority`) + `Clear all`.
  - **Mobile (`< 768px`):** Search input + pinned **`Filters (N)`** button + pinned **`Clear all`** (when `N > 0`) opening the `#10`-style Filter Bottom Sheet (`max-height: 80dvh`) housing all 7 dimensions cleanly, plus removable active-filter pills beneath the search bar — never stacking 7 filter bars on a `360px` screen!
- **Flat Ledger (Default) vs `Tree` View:**
  - **Flat Ledger (`viewMode === "flat"`):** Displays every unresolved task—including parent rollup containers and `Ready to Complete` parents—sorted by `effective_priority` → `is_ready_to_complete` first → unblocked before blocked → descending `blast_radius.total` → title → `id`.
  - **Tree View (`viewMode === "tree"`):**
    - Renders top-level unresolved tasks (`parent_id === null`) with indented child subtasks (`PARENT_OF`) and collapse/expand chevrons (`collapsedTaskIds`).
    - **Resolved Subtasks under Active Parents:** Inside an active parent task, its `done`/`canceled` subtasks remain accessible inside a compact collapsible **`Completed & Canceled subtasks (K)`** row directly under that parent (so `2 of 4 subtasks open` stays transparent in place without detaching history into an unrelated bottom section), while top-level resolved tasks live in the bottom collapsed `Completed & Canceled` section.
    - **Space-Filtered Trees Preserved:** Filtering **strictly by `Space`** keeps `Tree` view active, rendering matching tasks together with muted non-matching ancestors to preserve room-scoped hierarchy! Only when text search or non-`Space` filters (`Status`, `Execution Type`, `Turn`, `Bundle`, `Contact`, `Priority`) are active does `Tree` view automatically flatten with a calm inline note (**"Showing flat matches while filters are active"**).
- **Row Anatomy:**
  - Priority badge (`effective_priority`, `P1 · raised` when inherited), title, `execution_type` chip (`TBD` if null), `Turn` pill (`My Turn` / `Waiting`), and **Computed State / Rollup Pills**:
    - Parent with `is_ready_to_complete === true`: positive **`Ready to Complete`** pill + 1-tap **`Mark Done`**.
    - Parent with `unresolved_child_count > 0`: **`<unresolved_child_count> of <unresolved_child_count + done_child_count> subtasks open`** (appending `· <canceled_child_count> canceled` if `> 0`).
    - Blocked task: primary `root_blockers[0]` badge (`+K more`).
    - Paused task: `Paused` or `Paused via <Cause>`.
  - Prioritized breadcrumbs (`Pushes: <Gate>`, `Part of: <Parent Task>`, `Delivers: <Deliverable>`, `Space`, `Bundle` — capped at 2 on mobile, 3 on desktop).
  - **Direct Tappable `Specs (N)` Chip:** Rendered directly on any `Task` row whenever `getTaskInheritedSpaceSpecs(graph, task.id)` returns `N >= 1` (`e.stopPropagation()` opens **`Room Specs Preview`** immediately on-site without first opening Task Detail).
- **Resolved Section:**
  - Collapsible **`Completed & Canceled (<done + canceled>)`** section at the bottom (collapsed by default; respects active search & entity filters).

### 3.5 `Bundle` Explorer (`#/explore/bundles`)

- **Header:** Title `Bundles` + persistent hint, kind filter chips (**`All`**, **`Vendor Quote`**, **`Work Window`**, **`Purchase Batch`**) + text search (`title` / `description` / `notes`), and primary **`+ New Bundle`** button.
- **Card Layout (Deterministic Sort: highest `BundleRollup.effective_priority` first, null last → alphabetical title → `id`):**
  1. **Card Header:** Bundle title, plain-English kind badge (`Vendor Quote`, `Work Window`, `Purchase Batch`), and computed highest priority rollup (`derived.bundle_rollups[id].effective_priority`, omitted when `null`).
  2. **Progress Rollup (`derived.bundle_rollups[id]`):**
     - `<done> / <active + done> done` (+ `· <deferred> paused` if `deferred > 0`), **`No active items · <deferred> paused`** when paused-only, or **`Nothing planned yet`** when completely empty.
  3. **Vendor / Contact Summary (`HAS_CONTACT`):**
     - Groups linked contacts by role: **`Selected`** (highlighted), **`Candidate`** (neutral), **`Rejected`** (muted count if `> 0`, e.g., `1 rejected`). Clicking any contact chip opens that `Contact` in the unified drawer.
  4. **Member Preview:**
     - Lists up to **4** active member `Deliverable`s and `Task`s inline with live computed status pills (`Actionable`, `Waiting`, `Blocked`, `Ready`, `Paused`), plus `"+N more members"` opening `Bundle` Detail.
  5. **Card Footer Actions (Calm Primary Hierarchy):**
     - Clicking the card body or primary **`Open Bundle`** button opens `Bundle` Detail in the unified drawer.
     - Secondary button: **`Link Gate`** (opens the **`Link Gate to Bundle`** modal §6 pre-scoped to this `Bundle` — avoiding intimidating jargon as the main CTA on bundles that don't need a gate).

### 3.6 `Contact` Hub (`#/explore/contacts`)

- **Header:** Title `Contacts` + persistent hint, instant search (`name`, `role_or_trade`, `notes`), filter chips (**`Overdue follow-ups`**, **`Has active items`**, plus `Role / Trade` selector populated from distinct non-empty `role_or_trade` values), and primary **`+ New Contact`** button.
- **Contact Attribution Rule (`Contact` Hub Counters vs. `Contact` Detail):**
  - Uses direct `HAS_CONTACT` links (on `Task`, `Gate`, and non-rejected `Bundle`s) **plus** `Bundle`-inherited tasks from `derived.task_contact_fallbacks` where `fallback.kind ∈ { "inherited_selected", "inherited_single_candidate" }` (excluding `multiple_candidates` from directory counters so 3 competing candidate vendors never inflate overdue counts, while still surfacing those tasks inside the contact's `Bundles` section!).
- **Deterministic Sort Order:**
  - Contacts with ≥ 1 overdue follow-up first (descending overdue count) → contacts with active waiting/my-turn/locked-gate items → alphabetical `name` → `id`.
- **Directory Card Anatomy:**
  - **Identity:** Contact `name` + `role_or_trade` subtitle (or muted `"No trade set"`).
  - **Operational Counters Strip:**
    - **`N overdue`** (warning pill when `> 0`: unresolved non-deferred direct or selected/single-candidate bundle-inherited `Task`s/`Gate`s with `follow_up_date <= today`)
    - **`M waiting`** (active unblocked `ball_in_court === "external"` items)
    - **`K my turn`** (active unblocked `ball_in_court === "me"` items)
    - **`G gates`** (locked `Gate`s)
    - **`B bundles`** (non-rejected `Bundle`s)
  - **1-Tap Quick Outreach Right on the Card (`e.stopPropagation()`):**
    - Powered by `buildContactChannels` (`src/ui/format/contacts.ts` from `#10` §6.3): renders `44×44px` quick-launch buttons directly on the card for available channels (**`WhatsApp`**, **`Call`**, **`Email`**).
    - When a contact has 0 phone/email channels, shows a calm muted `"Add phone/email"` link opening `Contact` Detail.
  - **Clicking Card Body:** Opens the full operational `Contact` Detail in the unified `EntityInspectionDrawer` (§5.4).

---

## 4. Pinned Reference Specs & Links

To eliminate duplicating room dimensions, circuit breaker labels, paint codes, or external spreadsheet URLs across dozens of tasks (`docs/ux-views.md` §5.1):

### 4.1 Prominent Editor Card in `Space` Detail
Rendered immediately below the `Space` Header & Rollup bar (above Deliverables/Tasks):
- **Header:** `Pinned Reference Specs & Links (N)` + **`Copy all`** button (shown when ≥ 1 `"note"` spec exists; copies all plain-text notes formatted cleanly as `<Space Title>\n- <Label>: <Value>` via injectable clipboard helper with inline `"Copied all"` feedback) + **`+ Add Spec`** button.
- **Display List:** Shows all `graph.reference_specs` where `spec.entity_id === space.id`, ordered by `created_at` ascending (stable insertion order):
  - **Plain-Text Note (`kind === "note"`):**
    - Displays `label` (bold) and `value` (clean multi-line pre-wrapped text, e.g., `142cm × 210cm, tempered 8mm`).
    - **Safe Primary + Overflow Actions (Zero Accidental Delete at 360px):**
      - Primary 1-tap **`Copy`** button (`44×44px` on mobile) copies `spec.value` and shows brief inline **`Copied`** confirmation (`aria-live="polite"`, 2s reset).
      - **`⋯` Row Menu (`44×44px`):** Contains **`Copy with room & label`** (copies `<Space Title> — <Label>: <Value>`), **`Edit`**, and **`Delete`** (which triggers an inline confirmation **`Confirm delete? [Delete] [Cancel]`** inside the row/popover — never an unconfirmed 1-tap Delete sitting next to `Copy`! Confirmed deletion calls `removeReferenceSpec` with `[Undo]` in Refinement Bar).
  - **External Link (`kind === "link"`):**
    - Displays `label` and readable hostname/URL (`spec.value`), rendered strictly as `<a href={validatedUrl} target="_blank" rel="noopener noreferrer">` **only** when `validateHttpUrl(spec.value)` succeeds (`http:` or `https:` only).
    - Primary **`Copy URL`** button + **`⋯` Row Menu** (`Edit`, inline-confirmed `Delete`).
- **Add / Edit Inline Form (`Edit → Save / Cancel`):**
  - Type selector: **`Text / Measurement`** (`"note"`) vs **`External Link`** (`"link"`). Toggling between `"note"` and `"link"` **preserves** the currently typed `label` and `value` so users never lose text if they pick the wrong tab first.
  - Required **`Label`** input (trimmed non-empty).
  - Required **`Value`** input: `<textarea>` for `"note"`, or **`<input type="text" inputMode="url">`** for `"link"` (explicitly avoiding `<input type="url">` so native browser validation popups never clash with CasaOps's plain-English inline errors).
  - **Smart `https://` Quick-Fix:** If `kind === "link"` and trimmed input lacks `http://` or `https://` (e.g., `www.example.com/specs`) while `validateHttpUrl("https://" + trimmed)` succeeds, show a calm inline helper with a 1-tap **`Add https://`** button that prepends `https://` cleanly!
  - Explicit **`Save`** and **`Cancel`** buttons (`44×44px` mobile targets; preserves draft across multi-tab `SNAPSHOT_UPDATED` with conflict guard §5.1). Calls `addReferenceSpec` or `updateReferenceSpec` with `[Undo]`.
- **Empty State:** Calm prompt (*"Pin room dimensions, paint codes, circuit maps, or external links here so every task in this room can preview them without duplicating notes."*) + **`+ Add Spec`**.

### 4.2 Inherited `"Specs"` Quick-Preview on `Task` & `Deliverable` Detail
- **Scope Rule:** Editing Pinned Reference Specs stays strictly on `Space` Detail so specs have one clean source of truth and never fragment across tasks.
- **On `Task` Rows & `Task` Detail:**
  - Queries `getTaskInheritedSpaceSpecs(graph, task.id)` (spanning all 5 domain tiers—direct `IN_SPACE`, parent task spaces, fulfilled deliverables' spaces, dependent deliverables' spaces, and co-member bundle deliverables' spaces when room-agnostic—merging multi-room specs cleanly).
  - Whenever `inheritedSpecs.length > 0`, displays a tappable **`Specs (N)`** button both on `Task` Explorer rows and in `Task` Detail's action bar.
  - Tapping **`Specs (N)`** opens **`Room Specs Preview`** (bottom sheet `max-height: 75dvh` on mobile; popover/panel on desktop) grouping specs by `space_title` with a subtle source hint (`Bath 1`, `Garage · via Glazing Combo`), 1-tap **`Copy`** + **`Copy with room & label`**, sheet-header **`Copy all`** (copies all shown rooms formatted per room) plus per-room **`Copy all (<Space>)`** when `>= 2` rooms appear, safe external open for `http(s)` links, and a clickable **`Open <Space>`** link to edit specs on the source `Space`.
- **On `Deliverable` Rows & `Deliverable` Detail:**
  - Collects `ReferenceSpec`s from the deliverable's directly linked `IN_SPACE` spaces (sorted deterministically by `space.title` → `space.id`).
  - Whenever count `> 0`, renders the same **`Specs (N)`** button opening **`Room Specs Preview`**.

---

## 5. Unified Entity Detail Evolution (`EntityInspectionDrawer`)

Issue `#11` upgrades `#10`'s `EntityInspectionDrawer` in place (preserving its back-stack, desktop side-drawer / expand-to-full-page, mobile full-screen overlay, status banners, `Reopen`, and `Filter Focus to <Space>`).

### 5.1 Hybrid Calm Editing, Multi-Tab Stale-Draft Guard & `[Undo]` Semantics

| Field Category | Entities & Fields | Interaction Pattern | Persistence & Concurrency Guard |
| :--- | :--- | :--- | :--- |
| **Structured Enum / Date / Hierarchy Controls** | `Priority` (`Deliverable`, `Task`, optional on `Gate`), `Execution Type` (`Task`, incl. `TBD`), `Turn / ball_in_court` (`Task`, `Gate` incl. `Passive / Date-Driven`), `Unlock Date` (`Gate`), `Check-In Date` (`Task`, `Gate` via `#10`'s date popover), `Bundle Type` (`Bundle.kind`), `Parent` (`Space`, `Gate`, `Task` via `setParent`) | Direct inline selector/popover; commits immediately on selection via `update*` / `flipBallInCourt` / `setParent`. On a **delegated `Gate`** (`derivedGate.is_delegated === true`), renders a 1-line guidance note beside `Turn` / `Check-In`: *"Tracked by action(s) below — update follow-ups there unless setting a gate reminder."* | Persists via `storage.save` and surfaces `[Undo]` in `RefinementBar`. Changing `Unlock Date` on an existing `Gate` from `null` to a date does **not** override an explicitly set `ball_in_court` (only initial capture auto-defaults `none`). |
| **Free-Text & Multi-Field Forms** | `Title` / `Name` (`#10` contract), `Description` (all non-Contact entities), `Bundle.notes`, `Contact` details (`role_or_trade`, `phone`, `email`, `notes`), `ReferenceSpec` add/edit form | Click **`Edit`** (or empty placeholder button like `"+ Add description"`) to open editor with explicit **`Save`** and **`Cancel`** buttons (`44×44px` minimum mobile targets; `Escape` cancels; **zero auto-save on blur**) | Captures the field's baseline value when edit opens; protects against silent clobbering across multi-tab `SNAPSHOT_UPDATED` and accidental Back/Close (below). |

- **Multi-Tab Stale-Draft Guard & Unsaved-Changes Confirmation:**
  - While a free-text editor is open, if an external `SNAPSHOT_UPDATED` or `STORAGE_CLEARED` arrives:
    1. If the target entity (or edited `ReferenceSpec`) was **deleted** remotely: keep the typed draft visible in a read-only copyable recovery banner (*"This item was deleted in another tab — copy your text before closing"*) and disable `Save`.
    2. If the edited field(s) **changed** remotely compared to the editor's baseline: preserve the user's typed text and show an inline warning banner above `Save`/`Cancel`: *"Updated in another tab — Save replaces the newer text, or **Discard & Load Latest**."* (No 3-way merge UI.)
    3. If unrelated entities changed remotely: preserve the draft silently without interrupting typing.
  - Clicking **`← Back to <Entity>`** or **`×` Close** while a free-text editor has dirty unsaved text opens a lightweight confirmation: *"Discard unsaved changes?"* (**`Discard`** / **`Keep Editing`**).
- **`[Undo]` Lifecycle Contract (Aligned with `#10` §7.3):**
  - Every mutating action in `Explore` and `EntityInspectionDrawer` (field updates, edge add/remove, spec CRUD, vendor role change, Link Gate to Bundle, Delete Entity) uses `RefinementBar`'s injectable idle timer (`refinementAutoDismissMs`, default `8000ms`), pausing auto-dismiss during hover/focus/interaction.
  - `[Undo]` is strictly in-memory for the active tab and is **immediately cleared/invalidated** on external `SNAPSHOT_UPDATED`, `STORAGE_CLEARED`, or JSON import (never overwriting newer changes from another tab).
  - On post-delete `[Undo]` (§7.2), restoring `previousGraph` also **reopens the restored entity** in `EntityInspectionDrawer` if deleting it had closed the drawer!

### 5.2 Intent-Labeled Relationship Editors & Proactive Loop Dimming

Users never see raw edge names (`DEPENDS_ON`, `FULFILLS`, `ADVANCES`, `PARENT_OF`, `IN_SPACE`, `IN_BUNDLE`, `HAS_CONTACT`). Every relationship section in `EntityInspectionDrawer` uses natural intent labels and supports both **linking/unlinking** and (where appropriate) **creating inline**:

| Section in Entity Detail | Entity Types | Underlying Edge | Picker & Creation Capabilities |
| :--- | :--- | :--- | :--- |
| **`Blocked By`** | `Gate`, `Deliverable`, `Task` | `DEPENDS_ON` (`this → target`) | Searchable multi-entity picker (`Gate`, `Deliverable`, `Task`) with proactive loop dimming via `checkCandidateEdge(graph, { type: "depends_on", from_id: thisId, to_id: candId })`. Unlink (`×`) calls `removeDependency` (`[Undo]`). |
| **`Blocks / Unlocks`** | `Gate`, `Deliverable`, `Task` | `DEPENDS_ON` (`dependent → this`) | Searchable picker (`Gate`, `Deliverable`, `Task`) with proactive loop dimming via `checkCandidateEdge(graph, { type: "depends_on", from_id: candId, to_id: thisId })`. Highlights immediate vs. partial unlock impact. |
| **`Work to Deliver This`** | `Deliverable` | `FULFILLS` (`task → this`) | **`+ Add`** supports both **`Create new task`** (`openCapture({ initialEntityType: "task", fulfillsDeliverableId: id })`) and **`Link existing task`** (proactive loop dimming via `checkCandidateEdge(..., { type: "fulfills", ... })` + **anti-pattern advisory** on both linking and creation!). |
| **`Delivers`** | `Task` | `FULFILLS` (`this → deliverable`) | Searchable `Deliverable` picker with proactive loop dimming + same anti-pattern advisory if `this.execution_type ∈ { "discovery", "outreach" }`. |
| **`Actions Pushing This Gate`** | `Gate` | `ADVANCES` (`task → this`) | **`+ Add`** supports both **`Create new action`** (`openCapture({ initialEntityType: "task", advancesGateId: id })`) and **`Link existing task`** (proactive loop dimming via `checkCandidateEdge(..., { type: "advances", ... })`). Includes calm helper note: *"Advancing actions stay unblocked while this gate is locked and won't auto-unlock it."* |
| **`Pushes`** | `Task` | `ADVANCES` (`this → gate`) | Searchable `Gate` picker (prioritizing `locked` gates) with proactive loop dimming. |
| **`Part of` (Parent) & `Sub-spaces` / `Sub-gates` / `Subtasks`** | `Space`, `Gate`, `Task` | `PARENT_OF` (`parent_id`) | **`Part of`** picker allows choosing a parent or **`None (Top-level)`** via `setParent`, uniformly calling **`checkCandidateEdge(graph, { type: "parent_of", child_id: thisId, parent_id: candId })`** for **all three** (`Space`, `Gate`, and `Task`)—which automatically ignores the existing `parent_id` edge on branch moves, blocks **descendants** (`FOREST_CYCLE`), and flags the existing parent (`DUPLICATE_EDGE` → **`Current parent`**). Additionally dims `discovery` tasks as parents on `Task` `Part of` (UI-only guardrail). Child section provides **`+ Add Sub-space`**, **`+ Add Sub-gate`**, or **`+ Add Subtask`** (disabled on `discovery` tasks). |
| **`Spaces` (Locations)** | `Deliverable`, `Task` | `IN_SPACE` | Tree-indented multi-select `Space` picker (`addInSpace` / `removeInSpace`). On `Task`s, keeps read-only inherited spatial chips (`From <Deliverable / Parent>`) without duplicating edges. |
| **`Bundles`** | `Deliverable`, `Task` *(and member editor on `Bundle`)* | `IN_BUNDLE` | On `Deliverable`/`Task`: multi-select `Bundle` picker (`addInBundle` / `removeInBundle`) with reminder *"Bundles group related items without blocking them"*. On `Bundle` Detail: **`+ Add Items`** searchable picker for `Deliverable`s and `Task`s (strictly excludes `Gate`s). |
| **`Contacts`** | `Gate`, `Task`, `Bundle` | `HAS_CONTACT` | On `Task`/`Gate`: displays direct contacts (and read-only `Bundle`-inherited contacts on `Task`) with inline **1-tap `WhatsApp` / `Call` / `Email`** buttons (`buildContactChannels`), **`+ Link existing contact`**, and **`+ Create New Contact`** (auto-links on save!). On `Bundle`: vendor-role management (§5.3). |

#### Proactive Loop Dimming & Plain-Language Explanation Contract (`docs/ux-views.md` §6.5)
- Inside every `Blocked By`, `Blocks / Unlocks`, `Work to Deliver This`, `Delivers`, `Actions Pushing This Gate`, `Pushes`, and `Part of` (`Space`/`Gate`/`Task`) picker:
  1. Every candidate is pre-evaluated via `checkCandidateEdge(graph, candidateEdge)`.
  2. Already-linked items show **`Linked`** (or **`Current parent`** for `DUPLICATE_EDGE` on `Part of`).
  3. Disallowed candidates (`check.allowed === false`) remain visible (dimmed, `aria-disabled="true"`) with a **direction-accurate plain-English label** mapped from `check.direction_hint`:
     - `"already_blocks_target"` → *"Would create a loop — already blocks this item"*
     - `"waits_on_target"` → *"Would create a loop — already waits on this item"*
     - `"already_ancestor"` → *"Would create a loop — already inside this item"* (e.g., moving a `Space`/`Gate`/`Task` under one of its own descendants)
     - `"target_already_resolved"` → *"Already completed/unlocked — reopen first to place open items inside it"*
     - `"self_reference"` → hidden from candidate list
  4. **Tapping a dimmed candidate** never fails silently: it expands an inline plain-language explanation card showing `check.cycle?.message ?? check.message` plus the actionable modeling hint derived from `check.cycle?.hint_code` (e.g., *"Keep quoting or research as a prerequisite (`Blocked By`) instead of a delivery step."*).
  5. If a mutation still returns `err(domainError)` with `domainError.cycle`, render the full `cycle.message` in an accessible alert banner (`role="alert"`).

#### Multi-Select Staged Selection, Atomic Commit & Dirty-Close Guard (`docs/ux-views.md` §5.2)
- `RelationshipPicker` renders as a Layer 5 modal sheet (`role="dialog"`, `aria-modal="true"`, `--z-picker` backdrop, capture-phase `Escape`, focus trap, focus restoration) so it never cramps inside the drawer and never gets occluded by mobile chrome or `RefinementBar`.
- **Single-select (`Part of` / `parent_of`):** Remains 1-tap-to-link-and-close (including `None (Top-level)` and `Enter` in search), with immediate close on backdrop/`Escape`/`×`.
- **Multi-select (all other 9 modes: `blocked_by`, `blocks_unlocks`, `work_to_deliver`, `delivers`, `actions_pushing_gate`, `pushes`, `in_space`, `in_bundle`, `bundle_members`):**
  1. **Tap to stage locally:** Tapping an allowed candidate (or pressing `Enter` in search) toggles its staged selection locally (selected styling, checkbox/checkmark, `aria-pressed="true"`) without mutating the graph yet. Candidate rows preserve `onPointerDown` + `preventDefault()` so mobile soft keyboards stay open.
  2. **Sticky explicit confirm footer:** Displays **`Cancel`** and a primary commit button with pending count (e.g., **`Link 2 items`**; disabled **`Link items`** when 0 staged), each `>= 44px` tall. Confirming commits all staged edges (including any `Link as Blocked By instead` redirects staged from the `FULFILLS` advisory) in **one atomic, undoable `commitGraphMutation`** with a single `RefinementBar` `[Undo]` notice, then closes.
  3. **Dirty-close guard:** Backdrop click, `Escape`, and header `×` close immediately when 0 items are staged, and prompt **`Link N item(s)?`** (**`Link N item(s)`** / **`Discard`** / **`Keep selecting`**) when `>= 1` item is staged—never silently saving and never silently discarding.
  4. **Blocking impact preview:** On `Blocked By` and `Blocks / Unlocks`, previews the live newly-blocked item count (e.g., *"Will block N items"*) computed via `addDependency` + `deriveGraphState` before committing.

#### Modeling Anti-Pattern Guardrails (`docs/ux-views.md` §3.2)
1. **`discovery` / `outreach` under `FULFILLS` (Both Link Existing AND Create New):**
   - When **linking an existing** `Task` with `execution_type === "discovery" | "outreach"` inside `Deliverable → Work to Deliver This` (or linking a `Deliverable` under `Delivers` from such a task), OR when selecting `Discovery`/`Outreach` inside **`Create new task`** opened from `Work to Deliver This`, display a calm inline advisory banner before staging/confirming:
     > *"Research and quote outreach usually run **before** a deliverable rather than completing it."*
     - Pre-check `checkCandidateEdge(graph, { type: "depends_on", from_id: deliverableId, to_id: taskId })` (for existing tasks):
       - Primary button: **`Link as Blocked By instead`** (stages `Deliverable --DEPENDS_ON--> Task` in multi-select `RelationshipPicker`—committing atomically via `addDependency` when the user confirms `Link N item(s)`—or sets `Prerequisite for` in capture; disabled with inline explanation if `checkCandidateEdge` reports a loop).
       - Secondary button: **`Keep as delivery step`** (stages `Task --FULFILLS--> Deliverable` in multi-select `RelationshipPicker`—committing via `addFulfills` on confirm).
2. **`discovery` `Task` Subtask & `Part of` Guardrail:**
   - When `task.execution_type === "discovery"`, **`+ Add Subtask`** renders disabled (`aria-disabled="true"`) with an inline explanation: *"Research tasks expand into follow-up work instead of subtasks."*
   - Provides **`Expand into Follow-up Work`** when `#13` registers `onExpandDiscovery(taskId)` (before `#13`, offers **`Link follow-up in Blocks / Unlocks`** jumping to the `Blocks / Unlocks` picker).
   - Inside any `Task` `Part of` picker, `discovery` tasks are dimmed as UI-only guarded parent candidates with the same inline explanation (never blocking `setParent` in `src/domain/`, and keeping any pre-existing subtasks visible).

### 5.3 `Bundle` Detail & Vendor-Role Management
- Displays `Bundle.title`, editable `Bundle.kind` (`Vendor Quote` / `Work Window` / `Purchase Batch`), `Bundle.description` & `Bundle.notes` (`Edit → Save / Cancel`), `BundleRollup` progress, highest `effective_priority`, and secondary **`Link Gate to Bundle`** button.
- **Members Section (`Deliverables` & `Tasks`):**
  - Active members listed with live computed status pills, room chips, and 1-tap **`Remove from Bundle`** (`removeInBundle`, `[Undo]`); resolved members (`done`/`canceled`) placed in a collapsed-by-default **`Completed & Canceled (N)`** sub-section.
  - **`+ Add Items`** opens a multi-select picker of existing `Deliverable`s and `Task`s (never `Gate`s).
- **Vendors & Contacts Section (`HAS_CONTACT` with `Selected | Candidate | Rejected`):**
  - Grouped cleanly into **`Selected`**, **`Candidates`** (including untagged `role === null` contacts labeled `Role not set`), and **`Rejected`**.
  - Each vendor row displays:
    - Clickable contact chip → opens `Contact` Detail in back-stack.
    - Live quote/waiting cues for that contact's active linked tasks in/for this bundle (e.g., `Waiting · Overdue 2d` or `1 open task`).
    - On **`Rejected`** vendor rows: if the contact still has ≥ 1 unresolved `outreach` task directly linked to this contact and belonging to (or fulfilling a deliverable in) this bundle, displays a calm warning cue (**"1 open outreach task still linked"** + clickable jump link so stale follow-ups aren't forgotten).
    - 1-tap Quick Contact (`WhatsApp` / `Call` / `Email`), inline role selector (`Selected` | `Candidate` | `Rejected` calling `updateBundleContactRole`), and **`Unlink`** (`removeHasContact`).
  - **Non-Blocking First-Selection Helper & Scoped `[Undo]`:**
    - Switching a contact to `Selected` never forcibly rejects others (supporting multiple selected helpers/vendors).
    - If **zero** contacts were `Selected` before this click AND **≥ 1** other contact in this `Bundle` has `role === "candidate"` (or `null`), the Refinement Bar displays:
      > `"Marked <Vendor> as Selected · [Mark other N candidate(s) as Rejected] · [Undo]"`
    - Tapping **`Mark other N candidate(s) as Rejected`** updates all remaining candidates to `"rejected"` atomically in one `storage.save()`, and **re-anchors `[Undo]` to the post-selection graph** (`"Marked N candidate(s) as Rejected · [Undo]"`) so undoing the batch rejection restores the candidates cleanly **without** undoing the winning `Selected` vendor!
  - **`+ Add Vendor / Contact`** allows picking an existing `Contact` (defaulting `role = "candidate"`) OR clicking **`+ Create New Contact`** (auto-linking as `candidate` on save).

### 5.4 `Contact` Detail Operational View & Aggregated Activity Timeline
- **Header & Contact Info:**
  - Editable `name`, `role_or_trade`, `phone`, `email`, and `notes` (`Edit → Save / Cancel`).
  - Prominent 1-tap **`WhatsApp`**, **`Call`**, and **`Email`** buttons (`buildContactChannels`), plus a compact **`Activity (N)`** jump chip scrolling smoothly to the **Activity Timeline** section.
- **Operational Linked Work Sections (Direct + Selected / Single-Candidate `Bundle` Fallback):**
  - Operational sections (`Overdue`, `Waiting on Them`, `My Turn`, `Blocked & Paused`) cover **every** unresolved direct `HAS_CONTACT` `Task`/`Gate` **plus** `Task`s resolved to this contact via `derived.task_contact_fallbacks[taskId]` where `kind ∈ { "inherited_selected", "inherited_single_candidate" }` (clearly badged **`via <Bundle>`** with a 1-tap **`Pin to contact`** action calling `addHasContact(graph, taskId, contactId, null)` + `[Undo]`). Multi-candidate bundle tasks stay inside the `Bundles` section below to avoid ambiguity.
  1. **`Overdue (N)`** *(shown when > 0, warning tone)*: Unresolved non-deferred items with `follow_up_date <= today`, with inline **`My Turn`** / **`Hand Off`** and **`Check-In`** (`#10` date popover) actions.
  2. **`Waiting on Them (N)`**: Unblocked non-deferred active items with `ball_in_court === "external"` (excluding `Overdue`), with inline **`My Turn`** and **`Check-In`** actions.
  3. **`My Turn (N)`**: Unblocked non-deferred active items with `ball_in_court === "me"` (excluding `Overdue`), with inline **`Hand Off`** action.
  4. **`Locked Gates (N)`**: Remaining locked directly linked `Gate`s with status pills, `Unlock Date`, and `Holds N items`.
  5. **`Blocked & Paused (N)`** *(collapsible, collapsed by default, hidden when `0`)*: Non-overdue unresolved direct and `via <Bundle>` tasks where `derived.tasks[id].is_blocked === true || derived.tasks[id].is_effectively_deferred === true`, showing each task's primary root-blocker or `Paused` badge so zero linked vendor work ever disappears from `Contact` Detail.
  6. **`Bundles (N)`**: All directly linked `Bundle`s (`Rejected` bundles clearly badged at the bottom), each displaying its **`Selected` / `Candidate` / `Rejected`** role pill, `BundleRollup` progress, and an **expandable member summary** (`aria-expanded`).
- **Aggregated Activity Timeline (Elevated Above Resolved History):**
  - Placed **directly above** the collapsed `Completed & Canceled` section (and reachable in 1 tap from the header's **`Activity (N)`** jump chip).
  - Powered strictly by `getContactAggregatedTimeline(graph, contact.id, mode)` with segmented toggle: **`All Linked Activity`** *(default, `"all_linked"`)* vs **`Direct Notes Only`** (`"direct_only"`).
  - Displays a crisp mode-specific 1-line scope caption under the toggle:
    - Under **`All Linked Activity`** (`"all_linked"`): *"Directly linked items only — open any `via <Bundle>` task for its own history, or tap **Pin to contact** to include its updates here."*
    - Under **`Direct Notes Only`** (`"direct_only"`): *"Notes saved directly on `<Contact>` only."*
  - Each entry shows timestamp, formatted text / plain-English `SystemTimelineEvent`, and—for linked entries (`!item.is_direct`)—a clickable **source chip** pushing that entity onto the drawer back-stack.
  - Preserves a clean extension slot at the top for `#13`'s inline 1-line note composer.
- **Collapsible `Completed & Canceled (N)`** section at the bottom for resolved linked `Task`s and unlocked `Gate`s.

---

## 6. Link Gate to Bundle (`Bulk-Wire Gate to Bundle`) Workflow

Implements `docs/ux-views.md` §6.4 backed strictly by `previewBulkWireGateToBundle` and `bulkWireGateToBundle` using calm, jargon-free copy:

- **Entry Points:**
  1. Secondary **`Link Gate`** button on any card in `Bundle` Explorer (`#/explore/bundles`).
  2. **`Link Gate to Bundle`** button in `Bundle` Detail.
  3. **`Link to Bundle`** button in `Gate` Detail.
- **Step 1 — Target Selection (Inline at Top of Modal):**
  - Opened from a `Bundle`: searchable **`Select Gate`** dropdown prioritizing **`Locked Gates`** at the top (sorted by `effective_priority` → soonest `unlock_date` → title) and placing **`Unlocked Gates`** in a muted secondary group with a calm note (*"This gate is already unlocked — items won't be held unless it is reopened"*). If 0 gates exist, offers **`+ Create Gate`**.
  - Opened from a `Gate`: searchable **`Select Bundle`** dropdown (alphabetical, showing member counts). If 0 bundles exist, offers **`+ Create Bundle`**.
- **Step 2 — Single-Screen Preview Checklist (`previewBulkWireGateToBundle(graph, gateId, bundleId)`):**
  - Renders every classified bucket with each item's live computed status pill and entity badge:
    1. **Selected by Default (`preview.pre_checked`):**
       - `Deliverable`s, execution `Task`s (`diy`, `purchase`, `vendor`, `coordination`), and **`TBD` standalone tasks** explicitly tagged **`Type not set (TBD) — uncheck if this can start before the gate opens`**.
    2. **Unchecked by Default — Optional (`preview.unchecked_early_work_ids`):**
       - `discovery` and `outreach` `Task`s, headed with helper hint: *"Quotes and research can usually start before a gate opens."*
    3. **Already Waits via Deliverable (`preview.inherits_via_deliverable`):**
       - Displayed beneath/linked to its `Deliverable` with badge **`Already waits via <Deliverable>`** (plus muted **`Not directly in bundle`** pill whenever `item.is_direct_bundle_member === false`)—no redundant `DEPENDS_ON` edge added while at least one of its `via_deliverable_ids` remains checked or already linked to the `Gate`.
       - **Dynamic Uncheck Behavior (Zero Accidental Wiring):** If the user **unchecks** every `Deliverable` in `item.via_deliverable_ids` (and none are already linked to the `Gate`), that task dynamically transitions into a **manually checkable** row defaulting strictly to **unchecked** (preserving `Not directly in bundle` badge when `is_direct_bundle_member === false`, and pre-checked via `checkCandidateEdge` so loop-prone tasks move to the skipped bucket instead of failing on submit).
    4. **Already Linked (`preview.already_linked_ids`):** Disabled with muted **`Already linked`** pill.
    5. **Skipped — Would Create a Loop (`preview.would_create_cycle`):** Disabled with warning **`Skipped — would create a loop`** pill + expandable plain-language explanation showing both `cycle.message` AND the actionable guidance mapped from `cycle.hint_code` + a lightweight inline **`View chain`** / entity summary disclosure (never closing the modal or resetting checkbox selections while inspecting why an item creates a loop!).
    6. **Resolved Items (`preview.resolved_skipped_ids`):** Collapsed/muted summary note (`"N completed/canceled items skipped"`).
- **Live Summary & Atomic Commit:**
  - Live footer summary dynamically updates with checkbox changes:
    > *"Will make **X** item(s) wait on `<Gate>` · **Y** already wait via deliverable · **Z** already linked · **W** skipped"*
  - Primary button: **`Wait on Gate (X)`** (disabled when `X === 0`) → calls `bulkWireGateToBundle(graph, gateId, bundleId, selectedEntityIds, ctx)` → persists atomically via `storage.save()`, closes the modal, and shows Refinement Bar: **`Linked <Gate> to X item(s) in <Bundle>`** · **`[Undo]`**.

---

## 7. Entity Creation & Safe Deletion Flows

### 7.1 Creation Entry Points & Backwards-Compatible `CaptureContext` Extension

- **Lightweight Creation Modals Owned by `#11`:**
  1. **`CreateSpaceModal`** (`+ New Space` or `+ Add Sub-space` inside a `Space`):
     - Fields: `Title` (required), `Parent Space` (tree-indented optional selector; pre-filled on `+ Add Sub-space`), `Description` (optional).
     - Calls `createSpace` → opens the new `Space` in the drawer + Refinement Bar `"Created Space <Title>" · [Undo]`.
  2. **`CreateBundleModal`** (`+ New Bundle`):
     - Fields: `Title` (required), `Bundle Type` (`Vendor Quote` *[default]*, `Work Window`, `Purchase Batch`), `Description` (optional), `Notes` (optional).
     - Calls `createBundle` → opens the new `Bundle` in the drawer + Refinement Bar `"Created Bundle <Title>" · [Undo]`.
  3. **`CreateContactModal`** (`+ New Contact` in `Contact` Hub, or `+ Create New Contact` inside `Task`/`Gate`/`Bundle` Contact pickers):
     - Fields: `Name` (required), `Role / Trade` (optional), `Phone` (optional), `Email` (optional), `Notes` (optional).
     - Calls `createContact` (and when opened from a `Task`/`Gate`/`Bundle` picker, atomically chains `addHasContact` in one `storage.save()`, using `role = "candidate"` on `Bundle` and `role = null` on `Task`/`Gate`) + Refinement Bar `[Undo]`.
- **Delegation to `CaptureProvider` (`Task`, `Deliverable`, `Gate`):**
  - Extend `#10`'s `CaptureContext` (`docs/specs/operational-queues-ui.md` §8.2) backwards-compatibly with two optional fields:
    ```ts
    export interface CaptureContext {
      readonly initialEntityType?: "task" | "deliverable" | "gate" | "contact";
      readonly defaultBallInCourt?: GateBallInCourt;
      readonly fulfillsDeliverableId?: EntityId;
      readonly parentTaskId?: EntityId;
      readonly parentGateId?: EntityId;      // NEW in #11: "+ Add Sub-gate"
      readonly advancesGateId?: EntityId;    // NEW in #11: "+ Add action pushing gate"
      readonly spaceId?: EntityId;
      readonly bundleId?: EntityId;
      readonly contactId?: EntityId;
    }
    ```
  - Update `#10`'s `QuickCaptureFallbackModal` to honor `parentGateId` (`createGate({ parent_id })`), `advancesGateId` (`addAdvances`), `spaceId` (`addInSpace`), `bundleId` (`addInBundle`), `contactId` (`addHasContact`), and the `discovery`/`outreach` `FULFILLS` advisory (§5.2) when `fulfillsDeliverableId` is set.

### 7.2 Safe Entity Deletion (`DeleteEntityDialog`)

Accessible from the `⋯` overflow menu in `EntityInspectionDrawer` for all 6 core entity types plus **`Fixture`** (**`Delete <EntityType>`**, styled with destructive visual tone):

1. **Pre-Flight Impact Check:**
   - Calls `simulateDeleteImpact(graph, entityId, { children_policy: "reject" })` to detect direct children (`direct_child_ids.length > 0`).
   - If `direct_child_ids.length > 0` (`Space`, `Gate`, or `Task` with children), also calls:
     - `simulateDeleteImpact(graph, entityId, { children_policy: "reparent_to_parent" })`
     - `simulateDeleteImpact(graph, entityId, { children_policy: "cascade" })`
2. **Confirmation Dialog Presentation (Full Impact Transparency):**
   - **No children (`direct_child_ids.length === 0`):**
     - Summarizes concrete impact from `DeleteImpact`: removed links (`removed_edge_count`), timeline entries (`removed_timeline_count`), pinned reference specs (`removed_spec_count`, e.g., *"Deletes 3 pinned specs on Bath 1"*), direct deliverables/tasks affected when deleting a `Space` (updating live to reflect a chosen `move_items_to` room vs. becoming `Unassigned / Whole House`), and any direct `DEPENDS_ON` dependents losing this prerequisite (`affected_dependent_ids` named clearly).
     - For **`Fixture`** deletion: previews removed links to deliverables (`TARGETS`), removed pinned specs/timeline entries, and any floor-plan component regions that will be unbound (leaving the regions on the map as unbound shapes).
     - Actions: **`Delete <EntityType>`** (destructive) and **`Keep Item`**.
   - **Has children (`direct_child_ids.length > 0`):**
     - Lists direct child count and requires an explicit radio selection between:
       1. **`Move N child item(s) up to <Parent Title | Top-level>`** (`children_policy: "reparent_to_parent"` — default selected whenever `reparentImpact.allowed === true`).
          - When deleting a parent `Space`, explicitly notes under this option whether `<Space>`'s direct items will become Unassigned / Whole House or move to the selected destination room, while sub-rooms are kept and `<Space>`'s own pinned specs are deleted.
          - **Containment Inconsistency Guard (`CONTAINMENT_INCONSISTENCY`):** If `reparentImpact.allowed === false && reparentImpact.blocked_reason === "CONTAINMENT_INCONSISTENCY"` (e.g., moving open subtasks/sub-gates under a `done`/`unlocked` grandparent `entity.parent_id`), disables this radio option with a clear plain-English explanation AND a direct **`Open <Grandparent>`** button (closing the dialog and pushing `entity.parent_id` onto the drawer so the user can reopen it in 1 tap instead of hitting a dead end!).
       2. **`Delete this item and all M nested child item(s)`** (`children_policy: "cascade"`), showing exact cascading totals (`deleted_ids.length`, `removed_edge_count`, `removed_spec_count`, `affected_dependent_ids`).
   - **`Space` Fixtures, Linked Items & Blueprint Map Options (`docs/specs/house-blueprint-map.md` §2.1 & AC-2):**
     - Computes affected fixtures (`activeImpact.affected_fixture_ids`), affected linked items across **all** `Space`s in `activeImpact.deleted_ids` (including cascaded descendant `Space`s), unbound map regions (`unbound_region_ids`), and floor plans whose umbrella space clears (`cleared_floor_ids`).
     - Whenever `affected_fixture_ids.length > 0`, lists the affected fixture titles and **blocks confirmation** until the user chooses `fixtures_policy`: either **Move fixtures to another room** (`move_fixtures_to`, which auto-defaults `move_items_to` to the same room unless the user explicitly changed it) or **Delete fixtures (removes their links to deliverables)**.
     - Whenever linked items or fixtures exist and another non-deleted `Space` is available, offers a **`Linked items in this space`** selector (`move_items_to`) to move affected linked items to another room instead of leaving them unassigned, keeping the summary and impact headings synchronized with the chosen destination.
     - Actions: **`Delete`** (destructive, disabled unless a valid child policy and—when fixtures exist—a valid fixture policy are chosen) and **`Keep Item`**.
3. **Commit, Navigation Cleanup & Post-Delete `[Undo]` Reopen:**
   - Calls `deleteEntity(graph, entityId, ctx, { children_policy, fixtures_policy, move_fixtures_to, move_items_to })` and persists via `storage.save()`.
   - Removes all `output.deleted_ids` from the drawer back-stack (closing the drawer via `replaceState` if empty) and prunes deleted IDs from `Focus` and `Explore` session filters.
   - Displays Refinement Bar: **`Deleted <Title>`** (or **`Deleted <Title> and M nested items`**) · **`[Undo]`** (8000ms idle window; cleared on external multi-tab sync). Clicking **`[Undo]`** restores `previousGraph` AND automatically reopens the restored entity in `EntityInspectionDrawer` if deleting it had closed the drawer!

---

## 8. Accessibility, Responsive Design & Proposed Module Organization

### 8.1 Accessibility & Mobile Ergonomics Contract
- **Landmarks & Roles:**
  - Mobile `Explore` 3×2 switcher uses `role="tablist"` / `role="tab"` (`aria-selected`); desktop left rail sub-links use semantic `<nav>` links with `aria-current="page"`.
  - Spatial tree (`Space` Explorer), phased gate tree (`Gate` Explorer), task tree (`Task` Explorer), and expandable bundle summaries in `Contact` Detail use native `<button aria-expanded={...}>` disclosures — never clickable `<div>`s.
  - All modals (`BulkWireGateModal`, `DeleteEntityDialog`, `CreateSpaceModal`, `CreateBundleModal`, `CreateContactModal`, `RoomSpecsPreviewSheet`, `ExploreFilterSheet`) trap focus, restore focus on close, and dismiss on `Escape`.
- **Touch Targets & 360px Reflow:**
  - All primary buttons, 3×2 perspective tabs, tree chevrons, Quick Contact buttons on `Contact` Hub cards, `Copy` / `⋯` buttons on Pinned Reference Specs, and modal `Save`/`Cancel` buttons enforce `>= 44×44px` interactive hit areas on mobile (`< 768px`).
  - Zero horizontal page overflow or clipped tabs at `360px` viewport width; deep trees clamp indentation gracefully with a compact parent-path label.
- **Color Independence:** Every status pill (`Ready to Unlock`, `Upcoming`, `Blocked`, `Selected`, `Candidate`, `Rejected`, `Overdue`) pairs distinct text + icon/shape with semantic color tokens from `src/ui/styles/tokens.css` (`>= 4.5:1` WCAG AA contrast in light and dark mode).

### 8.2 Proposed Module Organization (`src/ui/`)

```text
src/ui/
├── routing/
│   └── hashRouter.ts                    # Extended with ExplorePerspective, #/explore/<perspective>, lastPerspective & clean Close replaceState
├── explore/
│   ├── sessionState.ts                  # Pure ExploreUiSessionState, filters, grouping, filtered-group pruning, tree collapse, sessionStorage
│   ├── ExploreHub.tsx                   # Mobile 3×2 segmented grid + persistent hints + route switch + Empty household onboarding
│   ├── SpaceExplorerView.tsx            # Searchable spatial tree (expanded default), direct vs subtree rollups, spec counts, + New Space / Sub-space
│   ├── GateExplorerView.tsx             # Phased Gate tree preserving mixed-status hierarchies, advancing-task rollup cues, combined Unlock guard
│   ├── DeliverableExplorerView.tsx      # By Space (default) / By Status / By Bundle, multi-space pills, pruned groups, transparent progress, mobile sheet
│   ├── TaskExplorerView.tsx             # Searchable/filterable ledger (mobile sheet), Specs (N) chip, Tree view (Space-filtered + in-parent resolved)
│   ├── BundleExplorerView.tsx           # Kind-filterable Bundle cards, rollups, vendor-role summary, Open Bundle primary + Link Gate secondary
│   └── ContactHubView.tsx               # Searchable/trade/overdue directory, fallback-aware counters, 1-tap WhatsApp/Call/Email on cards
├── overlays/
│   ├── EntityInspectionDrawer.tsx       # Upgraded unified drawer: hybrid calm editors, stale-draft guard, Back to <Entity>, Contact operational view
│   ├── RelationshipPicker.tsx           # Shared intent-labeled picker with uniform checkCandidateEdge dimming (Space/Gate/Task) & anti-pattern hints
│   ├── ReferenceSpecsCard.tsx           # Space Detail Pinned Reference Specs CRUD, Copy / Copy all, ⋯ menu w/ confirmed Delete, https:// quick-fix
│   ├── RoomSpecsPreviewSheet.tsx        # Read-only inherited "Specs (N)" preview sheet/popover for Task & Deliverable rows/detail
│   ├── BulkWireGateModal.tsx            # Link Gate to Bundle preview, safe-unchecked release, non-bundle badge, loop guidance without state reset
│   ├── DeleteEntityDialog.tsx           # simulateDeleteImpact, Space spec/unassigned warning, reparent vs cascade, Open <Grandparent> recovery
│   └── EntityCreateModals.tsx           # Lightweight CreateSpaceModal, CreateBundleModal, CreateContactModal
└── format/
    └── labels.ts                        # Shared plain-English vocabulary (synced across Focus & Explore), BundleKind, vendor roles, loop hints
```

- **Zero new runtime dependencies:** Reuses `lucide-react` and CSS Modules established in `#10`.

---

## 9. Acceptance Criteria & TDD / RTL Test Matrix

Implementation under Issue `#11` must follow strict Red → Green → Refactor TDD using Vitest + React Testing Library (`@testing-library/react`, `@testing-library/user-event`), achieving **≥ 80% global statement, branch, function, and line coverage** (keeping `src/domain/` ≥ 90%), and passing `npm run check`, `npm run typecheck`, `npm run test:coverage`, and `VITE_BASE_PATH=/CasaOps/ npm run build`.

1. **AC-1 (`Explore` Routing, 3×2 Mobile Grid, Desktop Sub-Links & History Cleanup):** Supports `#/explore/spaces`, `#/explore/gates`, `#/explore/deliverables`, `#/explore/tasks`, `#/explore/bundles`, and `#/explore/contacts` with `?inspect=<id>`; redirects bare `#/explore` via `replaceState` to last-visited perspective (default `spaces`); renders desktop left-rail quick sub-links and a non-clipping 3×2 mobile grid (`>= 44px` cells) with persistent 1-line perspective hints; labels drawer Back **`← Back to <Entity>`** across cross-entity jumps and strips `?inspect=<id>` via `replaceState` on **`×` Close**.
2. **AC-2 (`Space` Explorer Search/Tree, Direct vs Total Rollups & Safe Pinned Reference Specs):** Renders searchable collapsible `Space` tree expanded by default (keeping muted ancestors on search) with *Expand/Collapse all*; distinguishes `Direct:` room counts from `Total (with sub-rooms):` `SpaceRollup` (`Nothing planned yet` when empty vs `No active items · N paused` when paused-only); supports `Space` Detail spec CRUD with 1-tap `Copy`, `Copy all`, `⋯` menu (`Copy with room & label`, `Edit`, inline-confirmed `Delete` + `[Undo]`), `type="text" inputMode="url"` with 1-tap `Add https://` fix, and preserved input across `Text`/`Link` toggles; surfaces **`Specs (N)`** preview on `Task` rows/Detail (`getTaskInheritedSpaceSpecs`, with `Copy all` + per-room `Copy all (<Space>)` on multi-room previews) and `Deliverable` rows/Detail.
3. **AC-3 (`Gate` Explorer Mixed-Status Hierarchy, Advancing-Task Rollup, `Unlock Early` & Combined Unlock Guard):** Keeps unlocked sub-gates intact inside locked umbrella `Gate`s and moves the tree to collapsed **`Unlocked`** only once the umbrella unlocks; surfaces active advancing tasks' `Turn` and overdue follow-ups via `delegated_to_task_ids` alongside `gate.follow_up_date` (pushing the `Gate` onto `← Back to <Gate>` when jumping to a single advancing task), and separately inspects unresolved `graph.edges.advances` edges so blocked/paused advancing actions remain visible even when `is_delegated === false`; shows the delegated guidance note beside `Turn`/`Check-In` in `Gate` Detail; allows 1-tap **`Unlock`** when unblocked with 0 locked sub-gates, **`Unlock Early`** on date-only future gates with 0 locked sub-gates, and disables **`Unlock`** with combined plain-English copy naming all `DEPENDS_ON` and/or locked sub-gate holds otherwise.
4. **AC-4 (`Deliverable` Explorer Grouping, Filtered-Group Pruning, Accurate Counts & Paused Cause):** Defaults to `By Space` (including `Unassigned / Whole House`), switches cleanly across `By Space | By Status | By Bundle` (persisted in `sessionStorage`), shows multi-space `"Also in <Other>"` pills while hiding non-matching co-space groups when a `Space` filter is active, splits header counts cleanly into `active`, `done`, and `canceled` (and `Showing X of Y active` when filtered), displays `Paused: <Step Title>` on `Waiting on paused work` rows, renders transparent progress (`delivery steps` vs `prep done` vs `coordination`/`TBD` steps) with mobile `Filters (N)` bottom sheet, and collapses resolved deliverables under `Completed & Canceled`.
5. **AC-5 (`Task` Explorer Mobile Filter Sheet, `Specs (N)` Row Chip & Space-Filtered `Tree` View):** Lists all unresolved tasks including parent rollups (`X of Y subtasks open`, `Ready to Complete` 1-tap `Mark Done`) and tappable **`Specs (N)`** chips; collapses 7 filters into a `Filters (N)` bottom sheet on mobile (`< 768px`); supports `Tree` view with `Expand/Collapse all`, in-parent collapsible resolved subtasks, preserved tree hierarchy under `Space`-only filters (muted ancestors), automatic flat fallback with note on text/other filters, and accurate `active` / `done` / `canceled` (and `Showing X of Y active` when filtered) header counts.
6. **AC-6 (`Bundle` Explorer Cards, Vendor-Role Management & Scoped Batch-Reject `[Undo]`):** Filters `Bundle` cards by `kind` and search; displays `BundleRollup`, `effective_priority`, grouped `Selected` / `Candidate` / `Rejected` contacts, primary card tap / **`Open Bundle`**, and secondary **`Link Gate`**; shows waiting/overdue quote cues on `Bundle` Detail vendor rows and flags open outreach tasks on `Rejected` vendors; offers non-blocking Refinement Bar `"Mark other N candidate(s) as Rejected"` on first selection whose `[Undo]` reverts only the rejection without undoing `Selected`.
7. **AC-7 (`Link Gate to Bundle` Safe Uncheck, Non-Bundle Badge & Loop Inspection):** Reachable from `Bundle` cards, `Bundle` Detail, and `Gate` Detail; prioritizes `locked` `Gate`s; renders plain-English `previewBulkWireGateToBundle` buckets (`TBD` guidance, `Quotes and research`, `Already waits via <Deliverable>`, `Already linked`, `Skipped — would create a loop` with `cycle.message` + `hint_code` + non-destructive inspection preserving checkbox state); defaults released `FULFILLS` tasks strictly **unchecked** when their `Deliverable` is unchecked, badges non-bundle `FULFILLS` tasks `"Not directly in bundle"`, updates summary counts live, and commits atomically via `bulkWireGateToBundle` (`Wait on Gate (X)`) with `[Undo]`.
8. **AC-8 (`Contact` Hub Fallback-Aware Counters, Complete Operational Partition, `Pin to contact` & Elevated Timeline):** Filters directory by search, trade, `Overdue follow-ups`, and `Has active items`; computes operational counters from direct links + `inherited_selected`/`inherited_single_candidate` fallbacks (excluding `multiple_candidates` from directory counts to prevent double-counting) and renders 1-tap sanitized `WhatsApp` / `Call` / `Email` buttons directly on cards; inside `Contact` Detail, partitions all unresolved direct & `via <Bundle>` tasks across `Overdue`, `Waiting on Them`, `My Turn`, and collapsible `Blocked & Paused` (zero vanished tasks), provides 1-tap **`Pin to contact`** (`addHasContact(..., null)`) on `via <Bundle>` rows, provides header **`Activity (N)`** jump chip, elevates **`Aggregated Activity Timeline`** (`All Linked Activity` *[default]* vs `Direct Notes Only`, mode-specific scope captions, clickable source chips) above collapsed `Completed & Canceled`, and supports inline `Hand Off` / `My Turn` / `Check-In`.
9. **AC-9 (Hybrid Calm Editing, Multi-Tab Stale-Draft Guard & `[Undo]` Contract):** Structured controls save immediately with `8000ms` `[Undo]` (cleared on external `SNAPSHOT_UPDATED`); free-text editors require explicit `44px` `Save`/`Cancel` buttons (zero blur auto-save), warn on remote field changes (`Discard & Load Latest`) or remote deletion without silently overwriting, and confirm dirty `← Back` / `×` Close.
10. **AC-10 (Uniform `checkCandidateEdge` Loop Dimming & Anti-Pattern Guardrails):** Calls `checkCandidateEdge` across `Blocked By`, `Blocks / Unlocks`, `Work to Deliver This` / `Delivers`, `Actions Pushing This Gate` / `Pushes`, and `Part of` for **`Space`, `Gate`, and `Task`** (dimming descendants on `Space` moves, marking existing parent `Current parent`, ignoring current `parent_id` on moves, and expanding plain-English loop diagnostics + `hint_code` on tap); shows the `discovery`/`outreach` advisory + cycle-checked 1-tap **`Link as Blocked By instead`** for both linking and creating tasks under `Work to Deliver This`; disables `+ Add Subtask` and dims `discovery` parents in `Task` `Part of`.
11. **AC-11 (Entity Creation Modals & Extended `CaptureContext`):** Verifies `CreateSpaceModal` (incl. `+ Add Sub-space`), `CreateBundleModal`, and `CreateContactModal` (incl. inline creation & auto-linking from `Task`/`Gate`/`Bundle` pickers); verifies `+ New Task`, `+ New Deliverable`, `+ New Gate`, `+ Add Subtask`, `+ Add Sub-gate` (`parentGateId`), and `+ Add Action Pushing Gate` (`advancesGateId`) delegate cleanly through `CaptureProvider` and work end-to-end with `#10`'s fallback capture modal.
12. **AC-12 (Safe Entity Deletion, `Space` Impact Transparency, `Open <Grandparent>` Recovery & Post-Delete `[Undo]` Reopen):** Verifies `DeleteEntityDialog` calls `simulateDeleteImpact`, explicitly warns of lost parent `Space` specs and unassigned direct items under `reparent_to_parent`, offers explicit `reparent_to_parent` vs `cascade` choices for parents, disables `reparent_to_parent` with a plain-English explanation + 1-tap **`Open <Grandparent>`** link on `CONTAINMENT_INCONSISTENCY`, commits via `deleteEntity`, prunes deleted IDs from the drawer back-stack and session filters, and reopens the restored entity on post-delete `[Undo]`.

---

## UI & Visual Invariants
- **Tokens & Themes:** Reuses semantic tokens from `src/ui/styles/tokens.css` across all Explorer views, `EntityInspectionDrawer`, and Layer 5 `RelationshipPicker` sheets with 100% light/dark parity and WCAG AA `>= 4.5:1` contrast (zero hardcoded colors).
- **Elevation & Fixed Chrome:** `RelationshipPicker` mounts on a `position: fixed` Layer 5 backdrop with `z-index: var(--z-picker)` (`100`) above `EntityInspectionDrawer` (`--z-drawer`), `RefinementBar` (`--z-toast`), `AppShell.bottomNav` (`--z-bottom-nav`), and `AppShell.fab` (`--z-fab`), with sticky multi-select confirm footers respecting `env(safe-area-inset-bottom, 0px)`.
- **Responsive Geometry & Stress States:** At `360×800` mobile and `1280×800` desktop with populated household data, `RelationshipPicker` candidate rows, blocking impact preview, sticky footer actions (`Link N items`, `Cancel`), and dirty-close prompts maintain `>= 44px` touch targets, zero horizontal overflow, and zero occlusion.
- **UI Audit Registry (`e2e/ui-audit-scenarios.ts`):** Covered by `explore-spaces` and `multi-select-picker-staged` (plus real-browser multi-select behavioral & geometry invariants in `e2e/ui-invariants.spec.ts`) across `mobile` (`360×800`) + `desktop` (`1280×800`) × `light` + `dark`.


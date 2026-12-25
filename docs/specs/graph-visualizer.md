# CasaOps — Interactive Dependency Graph Visualizer Specification (`src/ui/graph/`)

- **Originating Issue:** `#12` (`feat(ui): build interactive dependency graph visualizer`)
- **Foundational & Companion Specs:** [`docs/domain-model.md`](../domain-model.md), [`docs/ux-views.md`](../ux-views.md) (§2, §3, §5.2, §7, §9 Walkthrough C, §10.1), [`docs/specs/domain-engine.md`](./domain-engine.md) (§4, §5.1–§5.6, `getNodeLineage`, `blast_radius`, `root_blockers`), [`docs/specs/operational-queues-ui.md`](./operational-queues-ui.md) (§2, §5, §6, §7.3, §8.1, §9), [`docs/specs/entity-explorer-ui.md`](./entity-explorer-ui.md) (§2.1, §5, §7.2)
- **Target Module Boundary:** `src/ui/graph/` (pure graph projection, Focus Mode subgraph & bottleneck derivation, deterministic `@dagrejs/dagre` layout engine, `@xyflow/react` interactive Map Canvas, 3-band Mobile Chain / Lineage Navigator, Scope/Display Filter controls, and lazy-loaded `GraphViewSlot` integration) plus minimal hash-router query support in `src/ui/routing/hashRouter.ts` and `"View in Graph"` wiring in `EntityInspectionDrawer`.

> **Privacy note:** All examples, sample household fixtures, room names, tasks, gates, bundles, contacts, and dates in this specification are strictly synthetic and anonymized. Real household data stays exclusively in local browser storage (or private user-controlled JSON backups outside Git).

---

## 1. Purpose, Scope & Architectural Boundaries

This specification defines the complete, implementation-ready UI architecture, layout engine, interaction contracts, and acceptance test matrix for CasaOps's **`Graph`** primary pillar (`#/graph`) in **Phase 1 (Offline-First PWA)**.

The `Graph` view makes dependency chains, root blockers, high-leverage bottlenecks, and cross-room connections tangible in plain English—using an **adaptive dual-mode experience**:
- **Desktop (`>= 768px`) default — `Map` (Interactive DAG Canvas):** A read-only pan/zoom dependency map powered by `@xyflow/react` + `@dagrejs/dagre`, supporting Scope & Display filters, cross-room boundary preservation, true-leverage Bottleneck highlighting, Single-Node & Group (`Space` / `Bundle` / `Contact`) Focus Mode, plain-English edge tooltips, and side-by-side **Entity Inspection Drawer** click-through.
- **Mobile (`< 768px`) default — `Chain` (3-Band Lineage Navigator):** A thumb-friendly vertical dependency tracer (`Blocked By` compact summary → `Focused Card` always above the fold → `Unlocks`) with an internal back-history stack, explicit `Execution Steps` (`FULFILLS`) separation, and a 1-tap **`Map`** toggle for inspecting filtered subgraphs with touch pan/zoom.

### In Scope (`#12`)
1. **Hash Routing & Seamless `GraphViewSlot` Integration:**
   - Registers the lazy-loaded `GraphView` into `#10`'s `GraphViewSlot` (`#/graph`) and wires `onViewInGraph(entityId)` in `EntityInspectionDrawer` (and `#11` `Explore` cards) for all 6 entities (`Gate`, `Deliverable`, `Task`, `Space`, `Bundle`, `Contact`).
   - Extends `#10`/`#11`'s lightweight hash router (`src/ui/routing/hashRouter.ts`) with optional `?focus=<entityId>` and `?mode=canvas|lineage` query parameters (accepting `map`/`chain` aliases and normalizing cleanly) alongside `?inspect=<entityId>` so Focus Mode and Entity Inspection Drawer stay decoupled and deep-linkable.
2. **Pure Graph Projection, Scope Filtering & Cross-Room Boundary Preservation (`src/ui/graph/projection.ts`):**
   - Projects strictly blockable entities (`Gate`, `Deliverable`, `Task`) and all 4 precedence/structural domain edge types (`DEPENDS_ON`, `FULFILLS`, `ADVANCES`, `PARENT_OF`) strictly oriented in $G_{\text{prec}}$ precedence direction (**`Prerequisite → Dependent`**).
   - Evaluates Scope filters (`Space` with spatial subtree expansion, `Bundle` with full `Space`-parity ancestor/`ADVANCES` matching, `Gate`, `Contact`) and Display toggles (`Active Only` default, reversible `Show Paused`, `Show Resolved`, and `Show Standalone`) while **preserving 1-hop cross-room boundary nodes** (muted, tagged with their room and `+K upstream outside filter` when deeper blockers lie outside) and **always keeping active-conflict paused blockers visible**.
3. **True-Leverage Bottleneck Highlighting & Focus Mode (`src/ui/graph/focus.ts`):**
   - **Bottleneck Highlight & Direct Top Bottlenecks List:** Highlights strictly actionable leverage—unblocked root blockers with `blast_radius.total >= 1` plus paused items actively blocking work (never lighting up already-blocked intermediate cards or standalone priority tasks)—paired with a direct **`Top Bottlenecks (K)`** toolbar button.
   - **Single-Node Focus Mode (`Gate` | `Deliverable` | `Task`):** Highlights the focused node's upstream blocker chain (including inherited blocking via `FULFILLS` / `Task PARENT_OF` from `derived[id].blocking_reasons`), execution/advancing context (`FULFILLS`, `ADVANCES`, `PARENT_OF`), and downstream `blast_radius` verbatim from `src/domain/` (including `+N outside filter` awareness when Scope filters hide 2+ hop dependents).
   - **Group Focus Mode (`Space` | `Bundle` | `Contact`):** Keeps canvas nodes strictly limited to blockable entities (`Gate`, `Deliverable`, `Task`) while letting users focus a `Space` (with sub-spaces), `Bundle`, or `Contact` to highlight all member nodes, their `execution_context`, external upstream root blockers, and external downstream blast radius—keeping Group Focus active while inspecting individual member cards in the Drawer.
4. **Deterministic `@dagrejs/dagre` Layered Layout & `@xyflow/react` Interactive `Map` Canvas:**
   - Pure, synchronous, deterministic left-to-right (`LR`) Sugiyama layered layout via `@dagrejs/dagre` with fixed card dimensions, deterministic tie-breaking, split structural/shelf memo keys (so toggling standalone items never re-runs Dagre), and a tidy multi-column standalone shelf with a **`Jump to shelf`** action.
   - Read-only `@xyflow/react` canvas with `Showing X of Y` live orientation counter, color-coded `MiniMap` (conflicts, bottlenecks, focus paths), semantic zoom retaining key status/`P0–P1`/`Unlocks N`/conflict cues, hover/tap plain-English edge tooltips, `Blocked via <Parent>` inherited-block chips, collapsible plain-English Legend, keyboard navigation (`ArrowLeft` respects effective upstream blockers on inherited-blocked tasks), and full dark-mode token parity.
5. **Mobile-First 3-Band `Chain` Navigator (`LineageView`) & Mobile `Map` Parity:**
   - 1-row sticky bar (`← Back`, `Focus…`, `Map`, `⋯` Display sheet holding `Show Resolved` and `Show Paused`), plus a compact expandable `Blocked by N` upstream strip so the **Focused Card and `Details & Links` CTA always stay visible above the fold on 360px screens**.
   - **Focus… Bottom Sheet** includes instant search, **Top Bottlenecks**, and combined **`Space` + `Bundle`** filtering; **Mobile `Map`** auto-fits the active chain when opened focused, keeps a persistent **`← Chain`** exit button and full `Filters (N)` / `Bottlenecks` / `Display & Legend` sheets clear of the bottom preview bar.
6. **Completion Pinning & Deletion Recovery:**
   - Ephemeral `pinnedCompletedId` pins a newly completed/unlocked/canceled focused node in place when `Show Resolved` is off (zero relayout jump, `Completed — pinned` badge, `#10` Refinement Bar 1-tap `[Undo]` + `Show resolved` link) until focus changes, `Show Resolved` turns on, or the item is deleted.
   - Local deletions (`#11` `DeleteEntityDialog`, including post-delete `[Undo]` restore) and external deletions (multi-tab sync / import) cleanly prune stale Drawers, Mobile `Chain` back-history, and deleted Scope filters—showing named external-deletion toasts without duplicating `#11`'s local `[Undo]` bar.

### Out of Scope (`#12`) & Clean Boundaries
- **No direct canvas edge editing or drag-to-connect:** Creating/removing `DEPENDS_ON`, `FULFILLS`, `ADVANCES`, or `PARENT_OF` links stays strictly inside intent-labeled pickers in Entity Detail / Quick Capture / Guided Discovery Expansion (`#10`, `#11`, `#13`, per `docs/ux-views.md` §3.2).
- **No duration-based critical path / Gantt scheduling:** CasaOps tracks no task durations; bottleneck surfacing uses pure `src/domain/` leverage (`is_blocked === false`, `blast_radius`, `effective_priority`, and paused-conflict state).
- **No interactive `2+` hop boundary expansion or nested `Space`/`Bundle` compound boxes:** Uses 1-hop cross-room boundary preservation + `+N outside filter` cues + Group Focus Mode.
- **No inline canvas node mutations outside `EntityInspectionDrawer` and no `src/domain/` schema changes:** Zero modifications to `CasaOpsGraph`, `SnapshotEnvelope`, or `StorageAdapter`.

### Non-Negotiable Architecture Rules
1. **Zero Domain Logic Duplication:** Blocking state (`is_blocked`, `blocking_reasons`, `root_blockers`, `is_date_only_wait`), `effective_priority`, `blast_radius` (`total`, `downstream_ids`, `immediately_unblocks_ids`, `partially_unblocks_ids`), `task_contact_fallbacks`, `is_effectively_deferred`, `is_resolved`, and `getNodeLineage` **must** be consumed verbatim from `src/domain/`. `src/ui/graph/` computes only visual projection, filter visibility, focus highlight sets, and `(x, y)` coordinates.
2. **Strict `src/domain/` Purity:** `@xyflow/react` and `@dagrejs/dagre` live exclusively under `src/ui/graph/` (never imported by `src/domain/` or `src/storage/`).
3. **Code-Split & 100% Offline-First:** The `@xyflow/react` + `@dagrejs/dagre` canvas chunk is dynamically imported via `React.lazy` so initial `Focus` boot stays lean, while Vite PWA precaching guarantees full offline availability once installed.
4. **Plain-English Vocabulary Consistent with `#10`, `#11` & `docs/ux-views.md`:** Never expose raw graph jargon (`G_prec`, `DAG`, `DEPENDS_ON`, `FULFILLS`, `ADVANCES`, `PARENT_OF`, `blast_radius`, `Room-agnostic`) in primary UI copy. Retain shared CasaOps vocabulary (`Gate`, `Deliverable`, `Task`, `Space`, `Bundle`, `Contact`, `Pushes Gate`, `P1 · raised`, `Passive Watch`) paired with plain-English tooltips, and use `Map` / `Chain`, `Paused · Blocking work`, `Waiting on <Contact>`, `Wait date`, and `Any room`. Every visual state pairs color with distinct stroke patterns, icons, and text labels meeting WCAG AA (`>= 4.5:1`) in both light and dark modes.
5. **Deterministic Testability:** Pure projection, filtering, focus traversal, bottleneck ranking, and dagre layout modules run synchronously in Vitest with zero DOM dependency; React Flow canvas components use a minimal `ResizeObserver`/`DOMMatrixReadOnly` test stub so full RTL interaction tests remain fast and flake-free.

---

## 2. Hash Routing, `GraphViewSlot` Contract & Drawer Integration

### 2.1 Hash Router Extension (`src/ui/routing/hashRouter.ts`)

Extends `#10`/`#11`'s `AppRoute` cleanly without breaking any existing `#/focus/*` or `#/explore/*` URLs:

```ts
export type GraphViewMode = "canvas" | "lineage";

export interface AppRoute {
  readonly pillar: PrimaryPillar;                  // "focus" | "explore" | "graph"
  readonly focusSegment: FocusSegment;             // active when pillar === "focus"
  readonly explorePerspective: ExplorePerspective; // active when pillar === "explore" (#11)
  readonly inspectId: EntityId | null;             // ?inspect=<entityId> (EntityInspectionDrawer)
  readonly graphFocusId: EntityId | null;          // ?focus=<entityId> (active when pillar === "graph")
  readonly graphMode: GraphViewMode | null;        // ?mode=canvas|lineage (null => responsive default)
}
```

- **Canonical `#/graph` hash formats:**
  - `#/graph` — opens responsive default (`canvas` labeled **`Map`** on Desktop `>= 768px`; `lineage` labeled **`Chain`** on Mobile `< 768px`).
  - `#/graph?focus=task_glazing_quotes` — opens `Graph` focused on `task_glazing_quotes` (supports `Gate`, `Deliverable`, `Task`, `Space`, `Bundle`, or `Contact`).
  - `#/graph?focus=space_bath_1&mode=canvas` — opens `Map` in Group Focus Mode for `Space: Bath 1` (forgiving aliases `?mode=map` and `?mode=chain` normalize via `replaceState` to `canvas` and `lineage`).
  - `#/graph?focus=space_bath_1&inspect=deliv_shower` — keeps `Map` in Group Focus on `Bath 1` while inspecting `Shower Enclosure` in the side `EntityInspectionDrawer`.
- **History & Normalization Rules:**
  - Unknown `?mode=` values or stale/non-existent `?focus=<id>` values normalize silently via `window.history.replaceState`.
  - Navigating into `#/graph?focus=<id>` from **`View in Graph`** uses `window.history.pushState` so browser Back returns cleanly to the previous screen (`Focus`, `Explore`, or prior focused item).
  - Inside Mobile `Chain` mode, tapping an upstream/downstream/execution card updates `?focus=<nextId>` via `pushState` and appends to the internal back-history stack so both **`← Back`** and native mobile browser Back pop cleanly in lockstep.
  - Inside Desktop `Map` mode:
    - Clicking a node in Single-Node Focus (or with no focus active) sets `graphFocusId = node.id` and opens `inspectId = node.id` in the side drawer.
    - Clicking a member node **while in Group Focus Mode** (`Space` / `Bundle` / `Contact`) updates **only `inspectId`** so the user can inspect members in the side drawer without losing Group Focus! (A **`Focus only this item`** button inside the Drawer / Preview Bar switches to Single-Node Focus when desired.)
    - Following entity links *inside* `EntityInspectionDrawer` updates only `inspectId`, leaving `graphFocusId` and canvas pan/zoom untouched unless the user clicks **`View in Graph`**.
    - Closing `EntityInspectionDrawer` (`×` or `Escape`) honors `#11` §2.1 & §5.1 (confirming if any free-text draft has unsaved changes, clearing the drawer back-stack, and stripping `?inspect=` via `history.replaceState`).

### 2.2 `EntityInspectionDrawer` Handoff (`onViewInGraph`)

- `#10` §8.1 prepared—and `#11` §1 preserves—the `onViewInGraph(entityId: EntityId)` hook inside the unified `EntityInspectionDrawer`.
- Once `#12` mounts `GraphViewSlot`, `EntityInspectionDrawer` enables **`View in Graph`** (labeled **`Focus only this item`** when the drawer is already open alongside `#/graph` in a different focus or Group Focus) for all 6 entities:
  - `Gate`, `Deliverable`, `Task` → navigates to `#/graph?focus=<entityId>` (Single-Node Focus on Desktop `Map`; centered 3-Band `Chain` on Mobile) and closes the mobile full-screen drawer so the graph is immediately visible (keeping Desktop's side drawer open).
  - `Space`, `Bundle`, `Contact` → navigates to `#/graph?focus=<entityId>` (Group Focus on Desktop `Map`; Group Chain Summary on Mobile) and closes the mobile full-screen drawer.
- Focus Context Bars and Mobile Preview Bars label the drawer trigger **`Details & Links`** so users immediately understand where to inspect details, take operational actions, or edit relationships (`#11` §5.2's unified intent-labeled relationship editors).

---

## 3. Graph Projection, Edge Semantics & Pure View-Models

All graph projection, filtering, focus computation, and bottleneck ranking live in pure TypeScript modules under `src/ui/graph/` consuming only `CasaOpsGraph`, `DerivedGraphState`, and `getNodeLineage` from `src/domain/`.

### 3.1 Nodes & Edges Plotted on the `Map` Canvas

- **Plotted Nodes:** Strictly blockable entities — `Gate`, `Deliverable`, and `Task`. (`Space`, `Bundle`, and `Contact` never render as DAG nodes; they participate via Scope Filters, Group Focus Mode, and compact node metadata tags.)
- **Plotted Edges (All 4 Precedence/Structural Types, Oriented `Prerequisite → Dependent` matching $G_{\text{prec}}$):**

| Domain Edge | Underlying Store Fields | Canvas Direction (`source → target`) | Plain-English Legend Label | Plain-English Edge Tooltip Template | Visual Style (Color + Pattern) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `DEPENDS_ON` | `from_id` depends on `to_id` | `to_id → from_id` | **Blocks** *(must finish before)* | `“<Source>” blocks “<Target>”` *(or `Completed prerequisite of “<Target>”` when resolved)* | **Solid line** (`2px`) + filled arrowhead. Emphasized amber/accent when `source` is unresolved; muted slate when `source` is resolved. |
| `FULFILLS` | `task_id` fulfills `deliverable_id` | `task_id → deliverable_id` | **Delivers** *(execution step for outcome)* | `“<Task>” delivers “<Deliverable>”` *(adds `· Inherits block from “<Deliverable>”` when task inherits blocking)* | **Dashed line** (`6 4`, `1.75px`) + hollow/open arrowhead. |
| `ADVANCES` | `task_id` advances `gate_id` | `task_id → gate_id` | **Pushes Gate** *(moves gate forward; stays unblocked)* | `“<Task>” pushes Gate “<Gate>” (stays unblocked while Gate is locked)` | **Dotted line** (`2 4`, `1.75px`) + teal/accent open chevron arrowhead. |
| `PARENT_OF` | `child.parent_id === parent.id` (`Task` or `Gate`) | `child.id → parent.id` | **Part of** *(subtask or sub-gate rollup)* | `“<Child>” is part of “<Parent>”` *(adds `· Inherits block from “<Parent>”` when child task inherits blocking)* | **Fine subtle line** (`1.5px`, muted border ink) + small hollow diamond marker at target. |

- **Hover / Tap Edge Tooltips:**
  - Hovering an edge on Desktop (or tapping an edge on Mobile `Map` / focusing it via keyboard) renders a crisp, non-blocking plain-English tooltip using the templates above (never cluttering the canvas with permanent text labels on every line).
- **Inherited Blocking Clarity (Never Reversing Dagre Edges):**
  - `src/domain/gprec.ts` expands synthetic `inherited_blocking` edges internally to enforce acyclicity and compute `blocking_reasons`. To keep the canvas clean and preserve strict $G_{\text{prec}}$ DAG monotonicity (`Task → Deliverable` and `ChildTask → ParentTask` always flow left-to-right), synthetic `inherited_blocking` edges are **not** plotted on the canvas.
  - To ensure an inherited-blocked task (such as `Install Shower Enclosure`) never looks like an "arrowless broken card":
    1. Whenever `derived.tasks[id].blocking_reasons` contains `inherited_from_deliverable` or `inherited_from_parent_task`, the node card renders an explicit inline chip **`Blocked via <Deliverable / Parent>`** directly on the card (and its `FULFILLS` / `PARENT_OF` edge tooltip notes `Inherits block from “<Parent>”`).
    2. **Focus Mode** and **Mobile `Chain`** explicitly traverse `blocking_reasons` (`inherited_from_deliverable` / `inherited_from_parent_task`) so focusing `Install Shower Enclosure` highlights `Shower Enclosure` (tagged `inherited_block_source`), the dashed `FULFILLS` edge connecting them, AND the true upstream root blocker `Request Glazing Quotes` sitting to the left!
    3. **Keyboard `ArrowLeft`** on an inherited-blocked `Task` jumps directly to its first visible effective upstream blocker to the left (via `root_blockers` / effective unresolved dependency sources, e.g., `Request Glazing Quotes`) rather than jumping rightward to `Shower Enclosure`—keeping spatial left/right intuition 100% consistent!

### 3.2 Semantic Node State Classification (`classifyGraphNodeVisualState`)

Each visible blockable node maps deterministically from `graph` + `derived` into one of **8 unambiguous visual states** (evaluated top-to-bottom):

| Priority | Visual State Key | Exact Condition (from `src/domain/` `DerivedGraphState`) | Pill Label | Semantic Token Palette (`tokens.css`) |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `resolved` | `derivedNode.is_resolved === true` (`done`, `unlocked`, or `canceled`) | `Done` / `Unlocked` / `Canceled` *(+ `Pinned` when held by `pinnedCompletedId`)* | Muted low-contrast neutral + checkmark/slash icon |
| 2 | `deferred_conflict` | `derivedNode.is_effectively_deferred === true` AND (`nodeId` appears in `derived.queues.deferred` with `active_blocked_dependent_ids.length > 0`) | `Paused · Blocking N` *(legend: `Paused · Blocking work`)* | Urgent warning (`--color-status-overdue-*`) + dashed border + alert-triangle icon |
| 3 | `deferred` | `derivedNode.is_effectively_deferred === true` (0 active conflicts) | `Paused` | Muted neutral surface + dashed border + pause icon |
| 4 | `ready` | `is_ready_to_complete === true` OR `is_ready_to_unlock === true` | `Ready` | Positive teal (`--color-status-ready-*`) + check-circle icon |
| 5 | `upcoming_date` | `entity_type === "gate"` AND `derivedNode.is_blocked === true` AND `derivedNode.is_date_only_wait === true` | `Wait date · <Mon D>` | Calm informational slate/blue (`--color-status-calendar-*`) + calendar icon |
| 6 | `blocked` | `derivedNode.is_blocked === true` (operational, inherited, dual-blocked `Gate`, or blocked umbrella `Gate`) | `Blocked` *(+ `Wait date · <Mon D>` if dual-blocked `Gate`; + `Blocked via <Parent>` if inherited)* | Operational amber/neutral (`--color-status-blocked-*`) + lock icon |
| 7a | `waiting_external` | Unblocked, active, non-rollup **leaf** `Task` (`unresolved_child_count === 0`) or non-rollup **leaf** `Gate` (`locked_sub_gate_count === 0`) with `ball_in_court === "external"` *(rollup containers route to `7b` as `In progress`)* | `Waiting on <Contact>` *(resolved via direct `HAS_CONTACT` or `derived.task_contact_fallbacks`, truncated cleanly; fallback `Waiting on external`; + `Overdue <N>d` badge if `follow_up_date <= today` or `overdue_pushed_gate_ids.length > 0`)* | Subtle neutral/amber (`--color-status-overdue-*` pill if overdue) + clock icon |
| 7b | `actionable` | Unblocked, active (`Task`/`Gate` with `ball_in_court === "me"`, unblocked `Deliverable`, unblocked active rollup container, or unblocked `Passive Watch` gate) | `Actionable now` *(leaf `me`)* · `Needs step` *(for `needs_next_action`)* · `In progress` *(active rollup/deliverable)* · `Passive Watch` *(passive watch gate)* | Crisp accent (`--color-accent`) for `Actionable now`; calm neutral/accent for `In progress` / `Passive Watch` |

- **Consistent Actionable-Now Cues Everywhere:** Every unblocked `ball_in_court === "me"` root or direct blocker uses the same **`Actionable now`** cue across `Map` node cards, 1-hop blockers in `Chain`, and multi-hop root-blocker traces in `Chain`.
- **Exact `Unlocks N` & `blast_radius` Attribution (Verbatim from `src/domain/`):**
  - `Unlocks N` always reads `derivedNode.blast_radius.total` directly from `src/domain/` (never recomputed in UI).
  - Per `docs/specs/domain-engine.md` §5.4:
    - Completing a `Task` with `FULFILLS → Deliverable` counts the `Deliverable` (and its downstream dependents) in `blast_radius.downstream_ids` (placed in `partially_unblocks_ids` while sibling fulfilling tasks remain, or when manual completion is required).
    - Completing a `Task` with `ADVANCES → Gate` counts the `Gate` (and its downstream dependents) in `blast_radius.downstream_ids` / `partially_unblocks_ids` (never `immediately_unblocks_ids`, because `ADVANCES` does not auto-unlock a `Gate`).
  - **Card Badge Rule (Preventing Misleading `ADVANCES` / Partial Badges):**
    - Display **`Unlocks N`** (using `blast_radius.total`) **strictly when `immediately_unblocks_ids.length > 0`** (and `total >= 2`, or `>= 1` when Bottlenecks/Focus is active).
    - Display a muted **`Helps move N`** badge whenever `blast_radius.total >= 1` AND `immediately_unblocks_ids.length === 0` (e.g., `ADVANCES` tasks like `Follow Up on Service Ticket` or multi-step `FULFILLS` tasks), with tooltip *"Pushes `<Gate>` — doesn't auto-unlock it"* or *"Completing all steps makes `<Deliverable>` ready"*.
  - In Focus Context Bars, Center Cards, and tooltips, display the exact breakdown:
    - When `immediately_unblocks_ids.length > 0`: **`Unblocks X right away · Helps move Y others (Z total)`**
    - When `immediately_unblocks_ids.length === 0 && blast_radius.total > 0`: **`Helps move Z downstream`** *(with the plain-English explanation above)*.

### 3.3 Scope Filters, Display Toggles & Cross-Room Chain Preservation (`src/ui/graph/filters.ts`)

```ts
export interface GraphFilterState {
  readonly spaceIds: readonly EntityId[];      // multi-select, expands spatial subtrees
  readonly bundleIds: readonly EntityId[];     // multi-select (full Space-parity matching)
  readonly gateIds: readonly EntityId[];       // multi-select: scope to Gate(s) + their chains
  readonly contactIds: readonly EntityId[];    // multi-select (includes Gate ancestor inheritance + #10 fallback)
  readonly showDeferred: boolean;              // default: false (Paused · Blocking work ALWAYS stays visible)
  readonly showResolved: boolean;              // default: false
  readonly showStandalone: boolean | null;     // null => auto (false when >=1 plotted edge exists; true when 0 edges)
  readonly highlightBottlenecks: boolean;      // default: false
}
```

- **Visibility Pipeline (Pure & Deterministic):**
  1. **Base Status Filter (applies uniformly to connected AND standalone items):**
     - Include every blockable node where `is_resolved === false` and `is_effectively_deferred === false`.
     - If `showResolved === true`: include resolved nodes (`done`, `unlocked`, `canceled`).
     - If `showDeferred === true`: include all effectively-deferred nodes.
     - **Paused-Conflict Preservation Invariant (always applied even when `showDeferred === false`):** Any effectively-deferred node in `derived.queues.deferred` with `active_blocked_dependent_ids.length > 0`—or referenced in `blocking_reasons` / `root_blockers` of any visible active node—is **always included** so active blocking chains never terminate in a missing node.
     - **Focused / Pinned Override:** If `graphFocusId` targets a specific resolved or deferred blockable node, OR if `pinnedCompletedId !== null` holds a newly completed focused/inspected node (§6.1), force-include that node (and surface a calm notice chip: *"Completed — pinned · [Undo] · Show resolved"* or *"Showing paused/resolved focused item"*).
  2. **Scope Filter Matching (OR within a single dimension, AND across active Scope dimensions):**
     - `spaceIds`: expands each selected `Space` to its full descendant subtree (`Space.parent_id`), matching:
       - `Deliverable` via direct `IN_SPACE`;
       - `Task` via direct `IN_SPACE`, `Task` ancestor chain `IN_SPACE`, or non-canceled fulfilled `Deliverable` `IN_SPACE`;
       - `Gate` if any direct `DEPENDS_ON` dependent or `ADVANCES` task matches the expanded space set (identical to `#10` §5.2).
     - `bundleIds` *(full `Space`-parity matching)*: matches:
       - `Deliverable` via direct `IN_BUNDLE`;
       - `Task` via direct `IN_BUNDLE`, `Task` ancestor chain `IN_BUNDLE`, or non-canceled fulfilled `Deliverable` `IN_BUNDLE`;
       - `Gate` if any direct `DEPENDS_ON` dependent or `ADVANCES` task matches a selected `Bundle`.
     - `gateIds`: matches each selected `Gate`, its sub-gates/parent umbrella, its `ADVANCES` tasks, its upstream blockers, and its downstream transitive dependents via `getNodeLineage(graph, derived, gateId, { include_resolved: showResolved }).downstream_transitive_dependent_ids` (handling unlocked `Gate`s and resolved/deferred dependents cleanly whenever `showResolved` / `showDeferred` are enabled, rather than relying on `blast_radius` which returns `[]` for unlocked gates).
     - `contactIds`: matches `Gate` via direct `HAS_CONTACT` **OR** any `Gate` ancestor's (`parent_id` chain, visited-guarded) direct `HAS_CONTACT` (so assigning a vendor to an umbrella `Gate` keeps phased sub-gates `in_scope` with intact downstream chains without duplicating contacts!), matches `Task` via `derived.task_contact_fallbacks[id]` (never `rejected`), and matches `Deliverable` via non-rejected `Bundle` contacts (matching `#10` §5.2).
  3. **Group Focus Non-Destructive Precedence Over Conflicting Scope Filters:**
     - If Group Focus Mode (`graphFocusId` is a `Space`, `Bundle`, or `Contact`) is active alongside a conflicting Scope filter (e.g., `Space: Bath 1` is filtered while Group-Focusing `Bundle: Glazing Combo`), **force-include all Base-visible members of the focused group** (plus their `execution_context` and 1-hop boundaries) rather than silently hiding half the group—and display an inline banner in the Focus Context Bar: **`Showing all items in <Group> (active filter temporarily widened) · Clear filter`**. Pressing `Esc` to exit Group Focus restores the user's original Scope filter intact!
  4. **Cross-Room / Cross-Scope Boundary Preservation (`docs/ux-views.md` §7.1) & `+N outside filter` Cues:**
     - Whenever any Scope filter is active:
       - Matching nodes are marked `scopeRole: "in_scope"`.
       - Any Base-visible node *outside* `in_scope` sharing a direct plotted edge (`DEPENDS_ON`, `FULFILLS`, `ADVANCES`, `PARENT_OF`) with an `in_scope` node—OR acting as a direct `root_blocker` of an `in_scope` node via inherited blocking—is kept on the canvas marked **`scopeRole: "boundary"`**.
       - Boundary nodes render with a muted surface, dotted outer frame, and explicit room tag (**`<Space>`** or **`Any room`**).
       - **2+ Hop Cutoff Awareness (No Silent Truncation):**
         - If a `boundary` node is itself blocked by `K >= 1` unresolved upstream nodes hidden outside the Scope filter, display a compact muted chip on that boundary card: **`+K upstream outside filter`** (tapping opens Details or focuses that boundary node).
         - For every visible node (and in Focus Context Bars), compute `hiddenDownstreamCount = derivedNode.blast_radius.total - visibleDownstreamCount` (counting active downstream IDs present in the current filtered canvas). Whenever `hiddenDownstreamCount > 0`, annotate downstream summaries as **`Unlocks V shown (+H outside filter)`** (or **`Helps move V shown (+H outside filter)`** when `immediately_unblocks_ids.length === 0`; badge tooltips explain *"V visible in current filter · H in other rooms/filters"*).
  5. **Reversible Standalone Item Management (`showStandalone`):**
     - Evaluated **after** Base Status and Scope filtering: a visible node is `isStandalone === true` iff it has degree `0` among currently visible plotted edges.
     - Resolved or paused standalone items obey `showResolved` and `showDeferred` strictly (e.g., turning `Show Resolved` ON does **not** flood the shelf with completed standalone items while `showStandalone` is off/auto-hidden).
     - When `showStandalone === null` (auto): hides standalone nodes iff visible plotted edges `>= 1` (except standalone members explicitly targeted by `graphFocusId` or Group Focus). Shows an inline toolbar chip **`N standalone hidden · Show`**.
     - Clicking **`Show`** sets `showStandalone = true` and displays a **`Jump to shelf (N)`** pill (smoothly panning the viewport to the shelf).
     - The **`Display`** popover (Desktop) and **`Display & Legend`** sheet (Mobile) always expose a reversible **`Show standalone (N)`** checkbox (setting `showStandalone = true` or `false` cleanly so users can always re-hide standalone items, and resetting to `null` on **`Clear filters`**!).
     - **0 → ≥ 1 Edge Onboarding Transition:** If a user starts with unlinked items (`0` edges, shelf visible under `showStandalone === null`) and adds their first dependency link inside the side Drawer, auto-hiding the remaining `M` unlinked items displays a calm toast: **`M unlinked items hidden · Show standalone`** (1 tap sets `showStandalone = true` if they are still wiring items).
  6. **Orientation Counter, Zero-Match State & Session Persistence:**
     - Computes `visibleCount` and `totalBlockableCount` (total `Gate + Deliverable + Task` in `graph`) to render **`Showing X of Y`** in the toolbar (tooltip/popover breaks down hidden resolved, paused, standalone, and out-of-scope counts).
     - When active filters yield `0` visible nodes (while `totalBlockableCount > 0`), renders a calm centered empty state: **`No items match these filters`** with a prominent **`Clear filters`** button.
     - **`Filter to this`** (in Group Focus Bar) **replaces** all active Scope dimensions (`spaceIds`, `bundleIds`, `gateIds`, `contactIds`) with the focused group while preserving `Display` toggles (`showPaused`, `showResolved`, `showStandalone`, `highlightBottlenecks`).
     - Persists `GraphFilterState` in `window.sessionStorage` under key `casaops.ui.graph.v1` (wrapped in `try/catch`; prunes deleted entity IDs on snapshot mutations).

### 3.4 True-Leverage Bottleneck Highlighting & Top Bottlenecks (`src/ui/graph/focus.ts`)

Per architectural alignment (true operational leverage only — no duration/longest-path estimates and no blocked/standalone/un-completable-rollup false positives):
- **`isBottleneckNode(graph, derived, nodeId)`** returns `true` iff:
  1. The node is unresolved, non-effectively-deferred, **`is_blocked === false`**, **`blast_radius.total >= 1`**, AND is **not** an active delegating rollup container—explicitly excluding:
     - parent `Task`s with `unresolved_child_count > 0` (unless present in `derived.queues.needs_next_action`, i.e., stalled on deferred children),
     - `Deliverable`s with `unresolved_fulfills_count > 0` (unless present in `derived.queues.needs_next_action`, i.e., stalled on deferred steps), and
     - umbrella `Gate`s with `locked_sub_gate_count > 0`
     *(retaining actionable/waiting leaf blockers, `Ready to Complete / Unlock` rollups, `needs_next_action` items, and `ADVANCES` tasks so un-completable rollup containers never outrank their actual leaf steps!)*, **OR**
  2. The node is **`deferred_conflict`** (`is_effectively_deferred === true` and `active_blocked_dependent_ids.length > 0` — a paused item actively blocking live work).
  - *Explicit exclusions:* Already-blocked intermediate nodes, future **`Wait date`** `Gate`s (`is_blocked === true`), active delegating rollup containers, and standalone `P0`/`P1` items (`blast_radius.total === 0`) are **strictly excluded** from bottlenecks.
- **`getTopBottlenecks(graph, derived, options?: { limit?: number; needsMyActionOnly?: boolean })`:**
  - Filters strictly to nodes where `isBottleneckNode === true`.
  - When `needsMyActionOnly === true` (the **`Needs my action`** filter), retains only bottlenecks that need the homeowner's direct attention right now:
    - `deferred_conflict` (paused item blocking active work), OR
    - `nodeId ∈ derived.queues.needs_next_action` (unblocked `Deliverable` with no delivery step yet or stalled on deferred work, or parent `Task` stalled on deferred children), OR
    - overdue waiting/watch item (`follow_up_date <= today`, or `overdue_pushed_gate_ids.length > 0`), OR
    - `is_ready_to_complete === true` / `is_ready_to_unlock === true`, OR
    - unblocked non-rollup item with `ball_in_court === "me"` (surfacing actionable `ADVANCES` tasks and my-turn blockers while hiding on-track `Waiting on <Contact>` gates!).
  - Sorts deterministically so direct unlockers & paused conflicts always outrank indirect `ADVANCES` / partial steps (eliminating `ADVANCES` `N+1` inflation!):
    1. Direct-unlock / conflict tier first: `(is_deferred_conflict || blast_radius.immediately_unblocks_ids.length > 0)` before `immediately_unblocks_ids.length === 0`
    2. Descending `blast_radius.immediately_unblocks_ids.length`
    3. Descending `blast_radius.total`
    4. Ascending `effective_priority` (`P0 → P3`)
    5. Case-insensitive title → `id`
  - Returns `[]` when no matching bottlenecks exist (UI shows *"No active bottlenecks — nothing is currently holding up other work"* or *"Nothing needs your action right now — switch to All to see vendor waits"*).
- **Direct Access & Canvas Highlight (`Highlight Bottlenecks`, shortcut `B`):**
  - Toolbar surfaces **two clear controls side by side** (never hiding the ranked list behind a tiny split caret):
    1. **`Bottlenecks`** toggle button (`B`) — highlights all `isBottleneckNode` cards on the canvas with an emphasis ring and explicit `Unlocks N` / `Helps move N` badge (`>= 1`), plus their outgoing edges, while softly dimming non-bottleneck cards (`opacity: 0.30`).
    2. **`Top Bottlenecks (K)`** button — directly opens a compact ranked popover (Desktop) or bottom sheet (Mobile) with a 2-pill filter toggle (**`All`** *(default)* | **`Needs my action`**), listing the top 5 leverage nodes with status pill (`Actionable now` / `Needs step` / `Overdue <N>d` / `Waiting on <Contact>` / `Paused · Blocking N`) and `Unlocks N` (or muted `Helps move N`), jumping & focusing in 1 tap!
  - If Focus Mode and `highlightBottlenecks` are both active, Focus Mode controls dimming while bottleneck badges stay visible on focused nodes.

### 3.5 Focus Mode Subgraph Resolution (`computeFocusHighlight`)

```ts
export type FocusNodeRole =
  | "focused"                 // focused node itself (or in-group member for Group Focus)
  | "upstream_root"           // root blocker at the start of an upstream chain
  | "upstream_chain"          // intermediate upstream blocker between root and focused
  | "inherited_block_source"  // Deliverable or parent Task relaying inherited blocking to a focused Task
  | "execution_context"       // FULFILLS steps, ADVANCES tasks, sub-gates, subtasks, or pushed Gate
  | "downstream_immediate"    // in blast_radius.immediately_unblocks_ids
  | "downstream_partial"      // other downstream blast_radius / transitive dependents
  | "dimmed";                 // outside the focus subgraph
```

1. **Single-Node Focus (`Gate` | `Deliverable` | `Task`):**
   - **Seed:** `focused = { nodeId }`.
   - **Upstream Walk (BFS backwards from `nodeId`, visited-guarded, mirroring `src/domain/derive/core.ts` `computeRootBlockers`):**
     - Follows incoming `DEPENDS_ON` targets (unresolved by default, or all when `showResolved === true`).
     - Follows `derived[current].blocking_reasons` of kind `inherited_from_deliverable` (`deliverable_id`) and `inherited_from_parent_task` (`ancestor_id`): tags the direct relaying parent/deliverable as `inherited_block_source` (when not itself a root blocker) and continues walking its upstream `DEPENDS_ON` chain.
     - **Unblocked Upstream Rollup Recursion:** For any reached upstream blocker `u !== nodeId` that is unblocked (`is_blocked === false`) and unresolved (matching `computeRootBlockers` in `src/domain/derive/core.ts`), also recurses backwards into its unresolved incoming `FULFILLS` tasks (on `Deliverable`), unresolved child `Task`s (`Task PARENT_OF`), and `locked` child `Gate`s (`Gate PARENT_OF`), tagging intermediate rollups `upstream_chain` and every `derived[nodeId].root_blockers` leaf as `upstream_root` so real domain root blockers inside unblocked containers are never dimmed!
   - **Execution / Containment Context (1-hop semantic partners, never confused with downstream dependents):**
     - Focused `Deliverable` → visible `FULFILLS` tasks (`execution_context`).
     - Focused `Gate` → visible `ADVANCES` tasks, child `Gate`s, and parent `Gate` (`execution_context`).
     - Focused `Task` → visible child `Task`s, parent `Task`, fulfilled `Deliverable`(s), and pushed `Gate`(s) (`execution_context`, unless already classified as `inherited_block_source` / upstream / downstream).
   - **Downstream Blast Radius Walk:**
     - Uses `derived[nodeId].blast_radius.immediately_unblocks_ids` (`downstream_immediate`) and remaining `derived[nodeId].blast_radius.downstream_ids` (`downstream_partial`) verbatim from `src/domain/` (or `getNodeLineage(graph, derived, nodeId, { include_resolved: true }).downstream_transitive_dependent_ids` when `showResolved === true`).
   - **Edge Highlighting:** A plotted edge `(u → v)` is highlighted iff both endpoints are non-dimmed AND `(u, v)` belongs to the upstream chain, inherited-block bridge, execution context, or downstream blast radius of `nodeId`. All other edges dim (`opacity: 0.16`).
2. **Group Focus Mode (`Space` | `Bundle` | `Contact`):**
   - Resolves `memberIds` using §3.3 Step 2 (force-included per §3.3 Step 3 if a conflicting Scope filter is active), tagging every visible member `focused`.
   - Also collects 1-hop `execution_context` of members (e.g., `FULFILLS` steps of member deliverables, `ADVANCES` tasks of member gates, child subtasks/sub-gates) so Group Focus on a `Space` or `Bundle` never dims the work executing its members!
   - Unions the **Upstream Walk** (external nodes → `upstream_root` / `upstream_chain`) and **Downstream Blast Radius** (external nodes → `downstream_immediate` / `downstream_partial`) across all members.
   - Displays a rich Group Focus Context Bar: **`Focused <Type>: <Title> · M items · K external blockers · unlocks J outside`** + **`Filter to this`** (replaces Scope filters), **`Details & Links`**, **`Fit Focus`**, and **`Exit Focus (Esc)`**.

---

## 4. Desktop Default — Interactive `Map` Canvas (`@xyflow/react` + `@dagrejs/dagre`)

### 4.1 Deterministic Layered Layout Engine & Memoization Contract (`src/ui/graph/layout.ts`)

```ts
export interface LayoutOptions {
  readonly compact: boolean; // false on Desktop (248×100 cards); true on Mobile canvas (220×92 cards)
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
  readonly shelfOriginY: number | null; // non-null when >= 1 standalone node is shown
  readonly bounds: { readonly width: number; readonly height: number };
}
```

- **Pure Dagre Configuration (`@dagrejs/dagre`):**
  - `rankdir: "LR"` (Left-to-Right precedence: root blockers on the left, downstream dependents flowing rightward).
  - `ranker: "network-simplex"`.
  - `nodesep: compact ? 28 : 40`, `ranksep: compact ? 64 : 88`, `marginx: 32`, `marginy: 32`.
- **Deterministic Ordering & Coordinates:**
  - Connected nodes (degree `>= 1` in the visible graph) are sorted deterministically by `entity_type` (`gate` → `deliverable` → `task`), `effective_priority` (`P0 → P3`), descending `blast_radius.total`, case-insensitive title, then `id` before `g.setNode`.
  - Plotted edges are sorted deterministically by `(source, target, kind)` before `g.setEdge`.
  - Converts Dagre center `(cx, cy)` to top-left `(Math.round(cx - width / 2), Math.round(cy - height / 2))`.
- **Standalone Shelf Layout (Independent of Dagre):**
  - Visible standalone nodes (degree `0`) are placed in a compact multi-column shelf (`4` columns on Desktop, `2` columns on Mobile `Map`, `24px` gap) starting `56px` below `connectedBounds.height` (or at `(32, 32)` when `connectedNodes.length === 0`), with a subtle header divider (`"Standalone items (no dependencies)"`).
- **Split Memoization & Relayout Stability Contract:**
  - **Connected DAG memo key:** `(connectedNodeIds, visibleEdgeKeys, compact)`.
  - **Shelf memo key:** `(standaloneNodeIds, connectedBounds.height, compact)`.
  - **Zero-relayout operations:** Changing Focus Mode, toggling `Highlight Bottlenecks`, clicking/opening the side Drawer, panning/zooming, toggling `Show Standalone` (only adds/removes the shelf below!), or completing a focused node pinned via `pinnedCompletedId` **never** re-runs Dagre or shifts connected card positions!
  - **Documented relayout exceptions (structural changes only):** Adding/removing connected nodes or edges, changing Scope filters, toggling `Show Resolved` / `Show Paused` (when connected nodes appear/disappear), unpinning a completed connected node after changing focus, or switching `compact` mode across the `768px` breakpoint.

### 4.2 Canvas Chrome, Controls, Node Cards, MiniMap & Semantic Zoom

- **Top Canvas Toolbar (Desktop `>= 768px`):**
  1. **Quick Focus Picker (`Focus on…`):** Searchable combobox across `Gate`, `Deliverable`, `Task`, `Space`, `Bundle`, and `Contact`.
  2. **Scope Filter Popovers:** `Space` (tree-indented multi-select), `Bundle`, `Gate`, `Contact` — showing active count badges + inline **`Clear filters`** when any Scope filter is active.
  3. **Leverage Controls:** **`Bottlenecks`** toggle (`B`) + direct **`Top Bottlenecks (K)`** button opening the ranked leverage popover.
  4. **Display Popover & Counter:**
     - Live orientation counter: **`Showing X of Y`**.
     - **`Display`** popover containing reversible checkboxes for **`Show Paused`**, **`Show Resolved`**, and **`Show Standalone (N)`** (plus inline **`N standalone hidden · Show`** chip when hidden, and **`Jump to shelf (N)`** chip when visible below connected components).
  5. **Mode Switcher:** **`Chain View`** toggle button (`?mode=lineage`) for users who prefer the focused vertical trace on desktop.
- **Focus Mode Context Bar (shown directly below toolbar when `graphFocusId !== null`):**
  - **Single-Node Focus:** Entity type badge + **`<Title>`** + complete summary (always showing total impact even when unblocked, e.g., **`Not blocked · Unblocks 3 right away · 5 total`** or **`2 root blockers · Helps move 2 downstream`**, annotated with **`(+H outside filter)`** when Scope filters hide dependents, and **`Completed — pinned · [Undo] · Show resolved`** when pinned) + **`Fit Focus`**, **`Details & Links`**, and **`Exit Focus (Esc)`**.
  - **Group Focus (`Space` / `Bundle` / `Contact`):** Group badge + **`<Title>`** + **`M items · K external blockers · unlocks J outside`** (plus widened-filter notice + `Clear filter` if overriding a conflicting Scope filter) + **`Filter to this`**, **`Details & Links`**, **`Fit Focus`**, and **`Exit Focus (Esc)`**.
- **Custom React Flow Node Card (`GraphNodeCard`):**
  - Strictly read-only (`draggable={false}`, `connectable={false}`, `selectable={true}`).
  - **Row 1 (Header — ALWAYS visible at all zoom levels):** Entity icon + type/execution chip (`Gate`, `Deliverable`, or `DIY`/`Outreach`/`Purchase`/`Vendor`/`Coordination`/`Discovery`/`TBD`), Priority badge (`P0`–`P3`, annotated **`P1 · raised`** with tooltip *"Raised because it blocks `<Source>`"*), and Semantic Status pill (§3.2).
  - **Row 2 (Title — ALWAYS visible at all zoom levels):** Clear 1–2 line entity title (`line-clamp: 2`, full text in `title` + `aria-label`).
  - **Row 3 (Footer Metadata):**
    - **`Unlocks N`** (when `immediately_unblocks_ids.length > 0`) or muted **`Helps move N`** (when `immediately_unblocks_ids.length === 0` and `blast_radius.total >= 1`, e.g., `ADVANCES` tasks) badge — shown when `blast_radius.total >= 2`, or `>= 1` when `highlightBottlenecks === true` or focused; tooltip shows `Unblocks X right away · Helps move Y others` (or `Pushes <Gate> — doesn't auto-unlock it`) + `outside filter` split when filtered.
    - **`Blocked via <Deliverable/Parent>`** chip whenever a task inherits blocking (never arrowless ambiguity!).
    - **`Space`** origin chip (always visible on `boundary` nodes as `<Space>` or `Any room`; plus `+K upstream outside filter` on boundary nodes with hidden deeper blockers).
    - **`Wait date · <Mon D>`** chip on dual-blocked `Gate`s or **`Overdue <N>d`** chip on overdue waiting items.
  - **Semantic Zoom (`zoom < 0.55`):** Hides secondary room/inherited-text subtitles to keep titles crisp, while **retaining** the node title, semantic status icon & color border, `P0`/`P1` priority badge, `Unlocks N` badge, and `Paused · Blocking N` alert cue so zoomed-out triage never loses urgency or impact orientation!
- **Viewport, Controls, Color-Coded MiniMap & Plain-English Legend:**
  - `<ReactFlow>` with `nodesDraggable={false}`, `nodesConnectable={false}`, `elementsSelectable={true}`, `onlyRenderVisibleElements={true}`, `minZoom={0.25}`, `maxZoom={1.75}`, `fitViewOnInit={true}`.
  - **Bottom-Right Controls:** Accessible `Zoom In (+)`, `Zoom Out (-)`, `Fit View (0)`, and **`MiniMap` toggle** (`MiniMap` shown by default on Desktop when visible node count `>= 12`; hidden by default when `< 12` or on Mobile `Map`).
  - **Semantic MiniMap Colors:** `Paused · Blocking work` → urgent warning (`--color-status-overdue-ink`); active `Bottleneck` → bottleneck accent (`--color-graph-bottleneck-ring`); Focused subgraph → strong focus accent (`--color-graph-focus-ring`); `Wait date` → calm slate/blue; normal/dimmed nodes → muted neutral.
  - **Bottom-Left Collapsible Legend:** Compact **`Legend`** toggle pill expanding to show visual swatches + 1-line plain-English explanations for all 4 edge styles (`Blocks`, `Delivers`, `Pushes Gate`, `Part of`) and semantic node cues (`Actionable now`, `Ready`, `Waiting on <Contact>`, `Wait date`, `Blocked`, `Paused · Blocking work`, `Cross-room boundary`).

### 4.3 Click, Drawer & Keyboard Interactions (Desktop)

- **Click a node (no Group Focus active):** Sets `graphFocusId = node.id` AND opens `EntityInspectionDrawer` (`inspectId = node.id`) without resetting pan/zoom (smoothly nudging only if mostly off-screen).
- **Click a member node (Group Focus active):** Opens `EntityInspectionDrawer` (`inspectId = node.id`) **without exiting Group Focus** so the user can inspect multiple items inside a `Space` or `Bundle` effortlessly. Clicking a *dimmed non-member* node switches Focus Mode to that node and opens its Drawer.
- **Double-click a node:** Focuses the node (exiting Group Focus if needed) and smoothly fits the viewport onto its focused subgraph (`fitView`, `duration: 250`, `padding: 0.2`).
- **Click empty canvas background:** Exits Focus Mode (`graphFocusId = null`) AND closes a single-step canvas-opened side Drawer **only when no free-text editor inside `EntityInspectionDrawer` has unsaved dirty changes** (otherwise leaves the Drawer open or triggers `#11` §5.1's unsaved-changes confirmation so accidental canvas clicks never drop text drafts; also keeps the Drawer open if the user navigated deeper in its internal back-stack, where `×` or `Escape` closes cleanly).
- **Keyboard Navigation (inactive inside inputs/modals):**
  - `Tab` / `Shift+Tab`: cycles toolbar controls and visible nodes.
  - `ArrowRight`: moves focus to the first downstream dependent along outgoing plotted edges (`source → target`).
  - `ArrowLeft`: moves focus to the first visible upstream blocker—following incoming plotted edges AND, for inherited-blocked `Task`s (`inherited_from_deliverable` / `inherited_from_parent_task`), jumping to their first visible effective upstream blocker to the left (e.g., `Request Glazing Quotes`), never jumping rightward to the parent/deliverable!
  - `ArrowDown` / `ArrowUp`: moves focus to the next/previous node in the same layout column.
  - `Enter` / `Space`: focuses (or inspects if in Group Focus) and opens `EntityInspectionDrawer`.
  - `Escape`: closes active popover/legend first → then closes side Drawer → then exits Focus Mode.
  - `+` / `=`: zoom in; `-`: zoom out; `0`: fit visible graph; `B`: toggle Bottlenecks highlight.
- **Screen-Reader Live Announcements:** Polite live region (`aria-live="polite"`) announces filter counts, mode changes, and Focus summaries.

---

## 5. Mobile Default — 3-Band `Chain` Navigator (`< 768px`)

On Mobile (`< 768px`), `Graph` defaults to a calm, thumb-friendly **3-Band `Chain` Navigator** (`src/ui/graph/LineageView.tsx`), with every interactive target meeting `44×44px` minimum touch dimensions and zero horizontal overflow at `360px`.

### 5.1 Sticky 1-Row Bar, Smart Landing & Focus Picker Sheet

1. **Compact 1-Row Sticky Bar (`48px` height, zero 2-row clutter at `360px`):**
   - **`← Back`** (icon + compact label when back-history `>= 1`; synced with browser `popstate`).
   - **`Focus…`** button (opens the accessible **Node & Group Picker Bottom Sheet** featuring instant search with **combined `Space` + `Bundle` filters**, quick-jump tabs **`Top · Spaces · Bundles · Contacts · Gates`**, and **Top Bottlenecks** quick chips with the same **`All` | `Needs my action`** toggle — synced to the `⋯` `Show resolved` / `Show paused` toggles with a calm footer hint *"Paused/resolved hidden — toggle in ⋯"* when off).
   - **`Map`** button (switches to `?mode=canvas`, §5.3).
   - **`⋯`** (`Display` button, showing a subtle dot when non-default; opens a compact bottom sheet holding **`Show resolved`** and **`Show paused`** toggles).
2. **Smart Landing (`#/graph` with no `?focus=`):**
   - If `getTopBottlenecks(graph, derived, { limit: 1 })` is non-empty: auto-centers on the **#1 Top Bottleneck** with a slim context tag (`"Top bottleneck · Tap Focus… to change"`).
   - Else if blockable nodes exist with `>= 1` edge (e.g., all items resolved or no active bottlenecks): centers on the highest-priority active connected node (or shows the picker if none active).
   - Else if blockable nodes exist with `0` edges: renders a calm **`No dependency chains yet`** card paired with the quick item picker and a 1-line hint (*"Open any item's Details & Links to add what blocks it"*).
   - Else (`0` blockable nodes): renders a calm empty state (*"Nothing to trace yet"* + **`+ Capture First Item`** + **`Back to Focus`**).
3. **Group Chain Summary (`#/graph?focus=<spaceId|bundleId|contactId>`):**
   - Displays a 3-section mobile summary for the focused `Space`, `Bundle`, or `Contact`:
     1. **External Blockers Holding This Group Back** (deduplicated upstream root blockers outside the group, tagged with their room and `Actionable now` / `Waiting on <Contact>` / `Wait date` / `Paused · Blocking work` — tapping jumps straight into 3-Band `Chain` on that blocker).
     2. **Items in `<Group>`** (member cards with status pills and `Unlocks N` / `Helps move N` — tapping centers 3-Band `Chain` on that member).
     3. **Downstream Impact Outside This Group** (external dependents unlocked by this group).
   - Includes primary **`Details & Links`** and **`Open Map`** (auto-fitted to this group!).

### 5.2 The 3 Vertical Bands (Focused Card Always Above the Fold at `360px`)

Tapping any upstream, execution, or downstream card re-centers `Chain` on that node, pushes the prior node onto the back-history stack, and smoothly scrolls the **Focused Card** into view right beneath the compact `Blocked By` summary strip (never burying it off-screen).

1. **Top Band — Compact `Blocked By` Summary Strip (Expandable Upstream Trace):**
   - **Above-the-Fold Guarantee (`360px`):**
     - `0` operational blockers, `0` future `unlock_date`, and `0` locked child sub-gates: slim 1-line calm pill (**`Not blocked`**).
     - Date-only `Gate` (`blocking_reasons` has `kind === "unlock_date"` and `0` operational blockers): calm calendar pill (**`Wait date · Oct 15 · In 12 days`**).
     - Unblocked umbrella `Gate` with `derived.gates[id].locked_sub_gate_count > 0` (and `0` `DEPENDS_ON` blockers): calm summary pill (**`Waiting on X sub-gates`** — tapping scrolls directly to Band 2's `Sub-gates (M)` list without conflating child sub-gates with `DEPENDS_ON` prerequisites!).
     - `>= 1` operational blocker (including **dual-blocked `Gate`s** where `blocking_reasons` has both `DEPENDS_ON` and `kind === "unlock_date"`): renders a **compact 1-line expandable header pill** immediately above the Focused Card naming the primary actionable root blocker and any calendar hold (e.g., **`Blocked by 2 · Start with: Request Glazing Quotes (Actionable now) ▾`** or **`Blocked by 1 · Wait date Oct 15 ▾`**) with a 1-tap **`Expand`** toggle (starts collapsed when `>= 2` blockers, dual-blocked, or `> 1` hop so the Focused Card and its `Execution Steps` / `Details & Links` stay cleanly above the fold on 360px; shows a single compact tappable row when there is only 1 direct operational blocker and no date hold).
   - **Expanded Upstream List:**
     - Lists every direct `DEPENDS_ON` blocker (respecting `Show resolved` and `Show paused`, always showing `Paused · Blocking work`) plus any inherited blocker cause (`Blocked via Deliverable: Shower Enclosure` / `Blocked via Parent Task: …`), each showing its uniform status pill (**`Actionable now`**, **`Waiting on <Contact>`**, **`Wait date · <Mon D>`**, or **`Paused · Blocking work`**).
     - On **dual-blocked `Gate`s**, renders the calm **`Wait date · <Mon D> · In N days`** calendar card right alongside the operational blockers so calendar holds never vanish!
     - On **blocked umbrella `Gate`s** (`locked_sub_gate_count > 0`), includes a slim **`Waiting on X sub-gates`** jump chip to Band 2's `Sub-gates (M)` list.
     - Whenever root blockers sit `2+` hops upstream, displays a highlighted **`Root blockers (Start here)`** sub-section immediately at the top of the expanded block so the homeowner can jump straight to the actionable root task in 1 tap!
2. **Center Band — Focused Card (`CenterCard` — Always Visible Above the Fold):**
   - Elevated card with accent border, entity type pill, full title, semantic status pill (§3.2 — including **`Completed — pinned`** banner + `← Back to <Prev>` quick button when newly completed with `Show resolved` off!), `effective_priority` (`P1 · raised` with plain-English source), exact `blast_radius` breakdown (**`Unblocks X right away · Helps move Y others`** or **`Helps move Z downstream`**), room/bundle chips, and primary **`Details & Links`** CTA (`44px` height, opening `EntityInspectionDrawer` for actions like `Mark Done`, `Unlock Gate`, `Hand Off`, `Resume`, and links).
   - **Inline Contextual Sub-Lists (strictly separated from Upstream Blockers and Downstream Unlocks):**
     - **On `Deliverable`:** **`Execution Steps (M)`** (`FULFILLS` tasks with status pills; `"No execution steps yet"` when empty).
     - **On `Gate`:** tappable **`Part of: <Parent Gate>`** chip (whenever `gate.parent_id !== null`, matching `#10` §6.1), **`Sub-gates (M)`** (umbrella `Gate`s with inline `Locked` / `Unlocked` pills), and **`Actions Pushing This Gate (M)`** (`ADVANCES` tasks, noting *"Stays unblocked while Gate is locked"*).
     - **On `Task`:** **`Subtasks (M)`** (parent `Task`s), **`Delivers: <Deliverable>`**, **`Pushes: <Gate>`**, and **`Part of: <Parent>`** chips.
     - Tapping any item re-centers `Chain` on it.
3. **Bottom Band — `Unlocks` (Downstream):**
   - **Header:** **`Unlocks D directly · T total`** when `immediately_unblocks_ids.length > 0`, **`Helps move T downstream`** when `immediately_unblocks_ids.length === 0 && T > 0` (matching §3.2 for `ADVANCES` / multi-step `FULFILLS` tasks), **`Downstream items (T)`** when the focused node is resolved (`Show resolved` ON or `pinnedCompletedId`), or *"Nothing depends on this item yet"* when `0` — paired with a compact grouping toggle: **`By Room`** *(default)* vs. **`By Distance`** (*Direct* vs. *Further Downstream*).
   - Every downstream card displays its room label (`Any room` when 0 spaces) plus:
     - When focused node is unresolved: **`Unblocks right away`** (`immediately_unblocks_ids`) or **`Still needs other blockers`** (`partially_unblocks_ids`) for active dependents, and the dependent's semantic status pill (`Done` / `Unlocked` / `Canceled` / `Paused`) for resolved/paused dependents.
     - When focused node is resolved (`Show resolved` ON or `pinnedCompletedId`): each dependent's live semantic status pill (`Actionable now`, `Blocked`, `Done`, etc.) instead of `"Still needs other blockers"` (since resolving the focused node already happened!).

### 5.3 Mobile `Map` Mode (`?mode=canvas` on `< 768px`)

When a mobile user taps **`Map`** (`?mode=canvas`):
- Lazy-loads `@xyflow/react` + `@dagrejs/dagre` with `compact: true` (`220 × 92` cards), touch pinch-zoom & single-finger pan, and `MiniMap` hidden by default.
- **Smart Auto-Fit on Entry:**
  - If opened while `graphFocusId !== null` (Single-Node or Group Focus), immediately calls `fitView` on the **focused subgraph** (never zooming out to the entire 80-node house!), showing a persistent **`Exit Focus`** chip cleanly below the top bar.
  - If opened with no focus and visible node count `> 25`, displays a slim, non-blocking top banner: **`Showing N items — filter by room or switch back to Chain`** with quick **`Filter`** and **`← Chain`** buttons.
- **1-Row Persistent Top Bar (`48px`, zero control overlap at `360px`):**
  - **`← Chain`** (always-visible exit back to 3-Band `Chain` mode).
  - **`Filters (N)`** (opens full multi-facet Filter Bottom Sheet: `Space`, `Bundle`, `Gate`, `Contact`, `Clear filters`).
  - **`Bottlenecks`** (opens Top Bottlenecks bottom sheet with **`All` | `Needs my action`** toggle + `Highlight on Map` switch).
  - **`⋯`** (`Display & Legend` bottom sheet with `Show Paused`, `Show Resolved`, `Show Standalone (N)` + `Jump to shelf`, `Showing X of Y` breakdown, and the plain-English Legend).
- **Non-Blocking Bottom Node Preview Bar & Collision-Free Controls:**
  - Tapping a node activates Focus Mode (or inspects member in Group Focus) and slides up a compact **Bottom Node Preview Bar** (`title`, status pill, `Unlocks N` / `Helps move N`, **`Open in Chain`**, and **`Details & Links`**; plus **`Focus only this`** when inspecting a Group Focus member).
  - Floating `44×44px` `+` / `-` / `Fit` controls anchor bottom-right and **shift cleanly above the Bottom Node Preview Bar** (and above `#10`'s `RefinementBar` when visible) with zero overlap at `360px`!

---

## 6. Resilience, Completion Pinning, Deletion Recovery & Tokens

### 6.1 Ephemeral Completion Pinning & External-Deletion Recovery

1. **Completing / Unlocking / Canceling a Focused Node While `Show Resolved` is OFF (`pinnedCompletedId`):**
   - `GraphView` holds an ephemeral React state `pinnedCompletedId: EntityId | null` (never persisted to `sessionStorage` or `src/domain/`).
   - When a mutation transitions the currently focused (or currently inspected) blockable node into a resolved state (`done`, `unlocked`, `canceled`) while `showResolved === false`:
     1. Sets `pinnedCompletedId = nodeId` so `projectGraphCanvas` force-includes the node in place (zero connected-DAG relayout jump!) and Mobile `Chain` keeps it centered without losing the user's trace.
     2. Displays a **`Completed — pinned`** pill in the Focus Context Bar / Center Card alongside `#10`'s `RefinementBar` **`[Undo]`** button and a 1-tap **`Show resolved`** link (plus **`← Back to <Prev>`** in Mobile `Chain`).
     3. Automatically clears `pinnedCompletedId` when the user focuses a different node, exits Focus Mode, toggles `Show Resolved` ON, or deletes the node.
2. **Local (`#11` `DeleteEntityDialog`) & External Deletion / Multi-Tab Sync / JSON Import Recovery:**
   - `GraphView` caches a lightweight `lastKnownTitlesRef: Map<EntityId, string>` across renders so recovery notices name exact removed items.
   - Whenever `graph` updates and previously referenced IDs disappear (whether via `#11`'s local `DeleteEntityDialog` or an external multi-tab sync / JSON import):
     1. **Scope Filters:** `pruneGraphFilters` removes deleted `spaceIds`/`bundleIds`/`gateIds`/`contactIds` (and for external deletions, toasts removed filter names, e.g., *"Removed deleted filter: `Bath 1`"*).
     2. **Entity Inspection Drawer:** Removes deleted IDs from the drawer back-stack, popping to the topmost surviving ID or closing the Drawer cleanly if none remain (matching `#10` §2.2 & `#11` §7.2).
     3. **Mobile `Chain` Back-Stack:** Removes deleted IDs from the internal back-history stack; if `graphFocusId` was deleted, pops to the topmost surviving entry in history (falling back to `#1` Top Bottleneck or empty state if history is empty) via `replaceState`.
     4. **Desktop `Map` Focus:** If `graphFocusId` was deleted, clears `?focus=` via `replaceState`.
     5. **Non-Duplicate Recovery Notice & Post-Delete `[Undo]`:** For **external** deletions (multi-tab sync / import), shows the specific calm toast **`“<Title>” was deleted — view updated`** on both Desktop `Map` and Mobile `Chain`. For **local** deletions triggered from `#11`'s `DeleteEntityDialog`, defers to `#11`'s `"Deleted <Title> · [Undo]"` Refinement Bar (avoiding duplicate toasts), and if the user clicks **`[Undo]`**, `GraphView` reactively restores the node (matching `#11` §7.2's post-delete drawer reopen).
3. **Additional Edge Cases:**
   - **Empty household (`0` blockable nodes):** Calm empty state (`"No items to map yet"` + **`+ Capture First Item`** + **`Back to Focus`**); skips loading React Flow.
   - **Items exist, `0` edges:** Desktop auto-enables `showStandalone` shelf with tip (*"No dependency links yet — open any item's Details & Links to connect blockers"*); adding the first link triggers the calm **`M unlinked items hidden · Show standalone`** toast.
   - **Offline PWA cold open on `#/graph`:** Lazy `@xyflow/react` + `@dagrejs/dagre` chunk is precached by `vite-plugin-pwa`; works 100% offline.
   - **Reduced Motion (`prefers-reduced-motion: reduce`):** Disables animated pan/fitView transitions (`duration: 0`).

### 6.2 Semantic Token Additions (`src/ui/styles/tokens.css`)

Reuses all `#10` semantic tokens (`--color-status-ready-*`, `--color-status-calendar-*`, `--color-status-blocked-*`, `--color-status-overdue-*`, `--color-priority-p0..p3`) and adds graph-specific light/dark tokens (WCAG AA `>= 4.5:1`):
- `--color-graph-canvas-bg` / `--color-graph-grid-dot`
- `--color-graph-edge-depends` / `--color-graph-edge-depends-resolved`
- `--color-graph-edge-fulfills` / `--color-graph-edge-advances` / `--color-graph-edge-parent`
- `--color-graph-focus-ring` / `--color-graph-bottleneck-ring`
- `--color-graph-boundary-bg` / `--color-graph-boundary-border`

---

## 7. Dependencies & Proposed Module Organization

### 7.1 Runtime Dependencies (`package.json`)
Add two MIT-licensed packages strictly scoped to the lazy-loaded `src/ui/graph/` canvas chunk:
- **`@xyflow/react`** — Interactive pan/zoom/touch viewport, color-coded `MiniMap`, `Controls`, custom React node cards, and visible-element virtualization.
- **`@dagrejs/dagre`** — Deterministic synchronous Sugiyama layered DAG layout with edge-crossing minimization (plus `@types/dagre` if needed for strict TypeScript).

### 7.2 Module Layout (`src/ui/graph/`)

```text
src/ui/graph/
├── types.ts                  # Pure GraphNodeViewModel, GraphEdgeViewModel, FocusHighlight, GraphFilterState types
├── filters.ts                # Pure GraphFilterState matching (Space/Bundle parity + Gate ancestor Contact inheritance), countActiveFilters, pruneGraphFilters, sessionStorage
├── projection.ts             # Pure projectGraphCanvas (blockable nodes, 4 edge types, cross-room boundary + 2-hop cutoff counts, conflict & pin guards)
├── focus.ts                  # Pure computeFocusHighlight (single-node + Group Space/Bundle/Contact, inherited-blocking walk), isBottleneckNode, getTopBottlenecks (All / Needs my action)
├── layout.ts                 # Pure deterministic @dagrejs/dagre LR layout + standalone multi-column shelf + split structural/shelf memo keys
├── GraphView.tsx             # Adaptive responsive entry (Desktop Map / Mobile Chain), hash sync, pinnedCompletedId, deletion recovery, React.lazy boundary
├── GraphCanvas.tsx           # @xyflow/react interactive read-only Map, Controls, color-coded MiniMap, edge tooltips, keyboard nav, semantic zoom, mobile preview bar
├── GraphNodeCard.tsx         # Custom React Flow node card (8 semantic states, icons, priority, Unlocks N / Helps move N, Blocked via <Parent>, Space boundary tag)
├── GraphToolbar.tsx          # Desktop inline toolbar + Showing X of Y + Top Bottlenecks button (All / Needs my action) + Display popover (reversible standalone) + Focus Context Bar
├── GraphLegend.tsx           # Collapsible plain-English Legend (4 edge patterns + semantic node states)
├── LineageView.tsx           # Mobile 3-Band Chain Navigator (above-the-fold Focused Card, dual-blocked/umbrella/child Gate cues) + Group Chain Summary + Focus Picker Sheet (Top/Spaces/Bundles/Contacts/Gates + Space+Bundle filter) + Display Sheet
└── GraphView.module.css      # Scoped CSS Module styles consuming tokens.css (light + dark + reduced-motion)
```

- **Test Helper (`src/test/reactFlowStub.ts`):** Lightweight `ResizeObserver` and `DOMMatrixReadOnly` polyfill for `jsdom` so `GraphCanvas` renders cleanly in Vitest + React Testing Library without mocking away application logic.

---

## 8. Acceptance Criteria & TDD / RTL Test Matrix

Implementation under Issue `#12` must follow strict Red → Green → Refactor TDD using Vitest + React Testing Library, maintaining **≥ 90% `src/domain/` coverage** and **≥ 80% global statement, branch, function, and line coverage**, and passing `npm run check`, `npm run typecheck`, `npm run test:coverage`, and `VITE_BASE_PATH=/CasaOps/ npm run build`.

1. **AC-1 (Adaptive Dual-Mode Routing, Aliases & `View in Graph` Integration):** Desktop (`>= 768px`) defaults `#/graph` to `Map` (`canvas`) and Mobile (`< 768px`) defaults to `Chain` (`lineage`); both support explicit `?mode=canvas` / `?mode=lineage` (normalizing `map`/`chain` aliases via `replaceState`). Clicking **`View in Graph`** in `EntityInspectionDrawer` for any of the 6 entity types navigates to `#/graph?focus=<id>` via `pushState` without corrupting `?inspect=`; stale `?focus=` IDs normalize cleanly via `replaceState`.
2. **AC-2 (Pure Projection, 4 Edge Types, Plain-English Copy & Inherited-Block Cues):** Projects strictly blockable nodes (`Gate`, `Deliverable`, `Task`) and all 4 domain edges (`DEPENDS_ON`, `FULFILLS`, `ADVANCES`, `PARENT_OF`) oriented `Prerequisite → Dependent`, omitting synthetic `inherited_blocking` edges while rendering explicit **`Blocked via <Deliverable/Parent>`** chips on inherited-blocked tasks, hover/tap plain-English edge tooltips, **`Unlocks N`** strictly when `immediately_unblocks_ids.length > 0`, and muted **`Helps move N`** when `immediately_unblocks_ids.length === 0` (`ADVANCES` / multi-step `FULFILLS`). Verifies all 8 visual states (`resolved`, `deferred_conflict` as `Paused · Blocking N`, `deferred`, `ready`, `upcoming_date` as `Wait date`, `blocked`, `waiting_external` as `Waiting on <Contact>` with `Bundle` fallback and `overdue_pushed_gate_ids` overdue cue excluding active rollup containers, `actionable` as `Actionable now` / `Needs step` / `In progress` / `Passive Watch`) and guarantees `Paused · Blocking N` nodes remain visible when `Show Paused` is OFF.
3. **AC-3 (Scope Parity, Sub-Gate Contact Inheritance, Cross-Room Boundaries & Reversible Standalone):** Verifies `Space` subtree expansion, full `Bundle` parity (`Task` ancestor inheritance + `ADVANCES` gates), `Gate` filters (via `getNodeLineage` so unlocked gates & resolved/deferred dependents work cleanly), and `Contact` filters including **`Gate` ancestor `HAS_CONTACT` inheritance** (keeping phased sub-gates `in_scope` with intact downstream chains); preserves 1-hop cross-room boundary nodes (`scopeRole: "boundary"`, `<Space>` / `Any room` tag, plus `+K upstream outside filter` when blocked 2+ hops out); shows `Showing X of Y`, `+H outside filter` downstream splits, zero-match **`No items match these filters` + `Clear filters`** empty state, `sessionStorage` persistence (`casaops.ui.graph.v1`), reversible **`Show Standalone (N)`** checkbox in `Display` (respecting `Show Resolved`/`Show Paused`, offering `Jump to shelf (N)`), and the `0 → >= 1` edge auto-hide toast (`M unlinked items hidden · Show standalone`).
4. **AC-4 (Deterministic Layout & Split Memoization Stability):** Verifies `computeGraphLayout` produces identical `(x, y)` coordinates regardless of input object insertion order, places prerequisites left of dependents (`source.x < target.x`), arranges visible standalone nodes on a multi-column shelf below connected components, and never re-runs Dagre on Focus Mode, Bottlenecks toggle, Drawer open/close, `Show Standalone` toggle, or `pinnedCompletedId` pinning.
5. **AC-5 (Single-Node & Group Focus Mode, Rollup Root-Blocker Walk & Non-Destructive Scope Override):** Verifies Single-Node Focus highlights upstream blockers (including `inherited_block_source` across `FULFILLS` / `Task PARENT_OF` AND recursing into unresolved `FULFILLS` tasks, child `Task`s, and `locked` child `Gate`s of unblocked upstream rollup blockers so every `src/domain/` `root_blocker` is highlighted as `upstream_root`), `execution_context`, and verbatim `src/domain/` `blast_radius` (`immediately_unblocks` vs `partially_unblocks`, including `FULFILLS`/`ADVANCES` `"Helps move Z downstream"` copy). Verifies Group Focus (`Space`, `Bundle`, `Contact`) includes `execution_context`, force-includes members under conflicting Scope filters with a `Clear filter` notice (restoring prior filters on `Esc`), keeps Group Focus active when clicking a member card to inspect it in the Drawer, and makes **`Filter to this`** replace Scope filters while preserving Display toggles.
6. **AC-6 (True-Leverage Bottlenecks, Rollup Exclusion & `Needs my action` Toggle):** Verifies `isBottleneckNode` flags ONLY unblocked non-delegating-rollup nodes with `blast_radius.total >= 1` (retaining leaf blockers, `Ready to Complete / Unlock` rollups, `needs_next_action` nodes, and `ADVANCES` tasks) plus `deferred_conflict` nodes—strictly excluding already-blocked intermediate nodes, active delegating rollup containers, future **`Wait date`** `Gate`s, and standalone `P0`/`P1` items. Verifies `getTopBottlenecks` ranks direct unlockers & paused conflicts ahead of `immediately_unblocks === 0` (`ADVANCES`) tasks so a locked `Gate` always outranks its `ADVANCES` task; verifies the **`All` | `Needs my action`** toggle in **`Top Bottlenecks (K)`** retains `deferred_conflict`, `derived.queues.needs_next_action`, overdue waiting/watch, ready, and `My Turn` items while hiding on-track `Waiting on <Contact>` gates; verifies `Bottlenecks` (`B`) dims non-bottlenecks cleanly.
7. **AC-7 (Read-Only `Map` Ergonomics, Color-Coded MiniMap, Semantic Zoom & Keyboard Nav):** Verifies nodes are non-draggable and non-connectable; verifies color-coded `MiniMap` (conflicts/bottlenecks/focus), semantic zoom (`zoom < 0.55` retaining title, status icon, `P0/P1`, `Unlocks N`, and `Paused · Blocking N`), collapsible plain-English Legend, empty-canvas click clearing focus and single-step Drawer, `ArrowLeft` jumping to effective upstream blockers (never rightward to `Deliverable`/parent on inherited-blocked tasks), `ArrowRight`/`ArrowUp`/`ArrowDown`/`Enter`/`Escape`/`+`/`-`/`0`/`B`, and `aria-live` announcements.
8. **AC-8 (Mobile 360px 3-Band `Chain`, Phased/Dual-Blocked `Gate` Cues & `Focus…` Sheet):** Verifies 1-row sticky bar (`← Back`, `Focus…`, `Map`, `⋯` Display sheet with `Show resolved` and `Show paused`), compact expandable `Blocked by N` strip keeping the Focused Card and `Details & Links` above the fold at `360px`, dual-blocked `Gate` rendering both operational blockers and the calm `Wait date` card in Band 1, umbrella `Gate` rendering **`Waiting on X sub-gates`** in Band 1, child sub-gate rendering tappable **`Part of: <Parent Gate>`** in Band 2, uniform `Actionable now` cues on 1-hop and multi-hop blockers, separated `Execution Steps` / `Actions Pushing This Gate` / `Subtasks` / `Sub-gates`, Band 3 `By Room` / `By Distance` grouping (`Helps move T downstream` for partial-only nodes and live semantic status pills when viewing resolved/pinned nodes), `Focus…` sheet tabs (**`Top · Spaces · Bundles · Contacts · Gates`** with `All | Needs my action` toggle + combined `Space`+`Bundle` filter + `Show paused`/`Show resolved` sync), back-history sync with `popstate`, and the 3-section Group Chain Summary.
9. **AC-9 (Mobile `Map` Mode, Auto-Fit & Zero-Overlap Ergonomics):** Verifies switching to Mobile `Map` while focused auto-fits the focused subgraph (not the whole house), keeps a persistent **`← Chain`** exit button + `Filters (N)` + `Bottlenecks` (`All` | `Needs my action`) + `⋯` (`Display & Legend`) top bar, renders the `> 25` unfiltered density banner, opens the non-blocking **Bottom Node Preview Bar** (`Open in Chain`, `Details & Links`, plus `Focus only this` in Group Focus) with floating zoom controls shifted cleanly above it, and maintains zero horizontal overflow at `360px`.
10. **AC-10 (Completion Pinning, External-Deletion Recovery, Offline Code Split & Coverage):** Verifies completing a focused node with `Show Resolved` off sets `pinnedCompletedId` (zero layout jump, `Completed — pinned` badge, `#10` `[Undo]` + `Show resolved` link, clearing on focus change); verifies external deletion closes stale Drawers, pops Mobile `Chain` history to topmost surviving item (else `#1` bottleneck/empty), prunes deleted filters, and toasts exact removed item/filter names on BOTH Desktop `Map` and Mobile `Chain`; verifies lazy chunk code-splitting in `VITE_BASE_PATH=/CasaOps/ npm run build` and strict `src/domain/` boundary compliance.

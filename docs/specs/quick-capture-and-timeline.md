# CasaOps — Quick Capture, Operational Updates, Activity Timeline & Guided Discovery Expansion UI Specification (`src/ui/`)

- **Originating Issue:** `#13` (`feat(ui): add mobile-first Quick Capture, ball-in-court flips, activity timeline, and guided discovery expansion`)
- **Foundational & Companion Specs:** [`docs/domain-model.md`](../domain-model.md) (§3–§6), [`docs/ux-views.md`](../ux-views.md) (§2, §3, §5.2, §6.1, §6.2, §6.3, §6.5, §9, §10), [`docs/specs/domain-engine.md`](./domain-engine.md) (§3.3, §4.3, §5.6, §6.1, §7.1–§7.4, §7.6.1, §8), [`docs/specs/operational-queues-ui.md`](./operational-queues-ui.md) (§3.3, §7, §8.1, §8.2, §9), [`docs/specs/entity-explorer-ui.md`](./entity-explorer-ui.md) (§2, §5, §6, §7), [`docs/specs/graph-visualizer.md`](./graph-visualizer.md) (§2, §4.3, §5.3, §6.1)
- **Target Module Boundary:** `src/ui/` (React components, CSS Modules, view-model helpers, and state bindings consuming `src/domain/` and `src/storage/` with **zero** `src/domain/` or `src/storage/` schema/API modifications)

> **Privacy note:** All examples, sample household fixtures, titles, contacts, and dates in this specification are strictly synthetic and anonymized. Real household data stays exclusively in local browser storage (or private user-controlled JSON backups outside Git).

---

## 1. Purpose, Scope & Architectural Boundaries

This specification defines the implementation-ready UI architecture, interaction contracts, validation rules, and TDD acceptance criteria for **CasaOps's day-to-day capture, update, timeline, and discovery-expansion workflows** in **Phase 1 (Offline-First PWA)**.

Companion specs establish the surrounding UI shell and views: `#10` (`operational-queues-ui.md`) owns the Application Shell, `Focus` operational queues, queue-row 1-tap actions, `RefinementBar`, `EntityInspectionDrawer`, and fallback `CaptureProvider`; `#11` (`entity-explorer-ui.md`) owns the 6-entity `Explore` hub, `CreateSpaceModal` / `CreateBundleModal` / `CreateContactModal`, `DeleteEntityDialog`, `Link Gate to Bundle`, and full Entity Detail field/relationship editors; and `#12` (`graph-visualizer.md`) owns the Desktop `Map` canvas and Mobile 3-band `Chain` navigator. Issue `#13` replaces `#10`/`#11`'s fallback capture modal with the complete `< 5s` mobile-first capture experience, brings full operational update parity and an interactive Activity Timeline composer to all 6 entities, registers `onExpandDiscovery(taskId)` for the atomic **Expand into Follow-up Work** drawer on `discovery` tasks, and provides unified direction-invariant $G_{\text{prec}}$ cycle-prevention components.

### In Scope (`#13`)
1. **Mobile-First Contextual Quick Capture (`QuickCaptureDrawer`):**
   - Plugs into `#10`/`#11`'s `CaptureProvider` contract, replacing `QuickCaptureFallbackModal` transparently across the App Shell, `Focus`, `Explore`, and `Graph`.
   - Supports fast creation of **`Task`**, **`Deliverable`**, **`Gate`**, and **`Contact`** with Title/Name as the sole required field (`< 5s` capture), automatic screen-context inheritance, mobile keyboard-safe progressive disclosure (`+ More options`), entity-adaptive chip bar, smart `Gate` calendar default (`Unlock Date` → `Passive / Date-Driven`), `FULFILLS` vs prerequisite guidance for `discovery`/`outreach` tasks, inline **`+ New Contact`** atomic draft staging (with optional `Notes` and tap-to-edit) inside `Task`/`Gate` contact pickers, unified dirty-draft guards, and **`Save`** + **`Save & Add Another`** walkthrough reset behavior.
2. **1-Tap Operational Updates Parity & Scoped `[Undo]` Extension:**
   - Completes operational parity inside `EntityInspectionDrawer` and `Contact` Detail without duplicating `#10`'s `Focus` queue row actions: 1-tap **`Start`** / **`Back to To Do`** / **`Back to Planned`** (`todo ↔ in_progress` on `Task`, `planned ↔ in_progress` on `Deliverable`), 3-way **`Turn`** switcher on `Gate` (`My Turn` / `Waiting on External` / `Passive / Date-Driven`) and 2-way **`Turn`** switcher on `Task` (with safe `Check-In Date` preservation rules), inline **`Check-In Date`** and **`Unlock Date`** quick controls, `Unlock Early` handling plus persistent inline cleanup actions (`Mark Done` / `Cancel`) for open actions pushing an unlocked `Gate`, inline Turn toggles across all unresolved `Task`s and `Locked Gates` in `Contact` Detail (extending `#11` §5.4 with `Locked Gates`, `Blocked & Paused`, non-teleporting row feedback, and explicit `[+ Note on "<Item>"]` targeting), and the **`PARENT_OF` subtask guardrail** + **`Switch to Prerequisite Link`** repair directly inside `EntityInspectionDrawer` on `discovery` tasks.
   - Extends `#10`'s scoped single-step `[Undo]` cleanly to Quick Capture saves (atomic with inline contacts/edges), Timeline notes (restoring undone text into the focused composer), Entity Detail operational edits, and Guided `discovery` Expansion commits.
3. **Full Activity Timeline (`ActivityTimelineSection`):**
   - Replaces `#10`'s read-only timeline preview inside `EntityInspectionDrawer` across all **6 core entities** (`Space`, `Gate`, `Deliverable`, `Task`, `Bundle`, `Contact`), mounting directly into `#11` §5.4's elevated `Contact` Detail timeline slot.
   - Strictly **append-only** in Phase 1 (`addTimelineNote`, zero `src/domain/` changes; immediate mistake recovery via `RefinementBar` `[Undo]` restoring text to the composer, paired with a calm append-only permanence cue).
   - Renders an ergonomic note composer with multi-tab draft preservation and `#11`/`#12` drawer dirty-close participation, deterministic plain-English formatting for all **7 `SystemTimelineEvent` types** (with clickable live entity chips and graceful deleted-entity fallback), dense timeline pagination (`Show older`), `All` / `Notes only` filtering across all entities (including `Contact` Detail's `All Linked Activity`), and `Contact` Detail's **`All Linked Activity`** *(default)* vs **`Direct Notes Only`** segmented view backed by `getContactAggregatedTimeline`.
4. **Guided `discovery` Expansion (`DiscoveryExpansionDrawer`):**
   - Available on any non-`canceled` `Task` with `execution_type === "discovery"` (including already-`done` discovery tasks) via `#11` §5.2's `onExpandDiscovery(taskId)` hook.
   - Wired directly to `expandDiscoveryTask(graph, input, ctx, today)` (`docs/specs/domain-engine.md` §7.6.1): displays inherited context (`Space`, `Bundle`, downstream dependent `Deliverable`s), shares the safe 1-tap `Switch to Prerequisite Link` recovery helper (with `CycleErrorBanner` + `Unlink` fallback) when a legacy `discovery` task is linked via `FULFILLS`, builds 1-to-N `Task` / `Deliverable` drafts with smart defaults and optional row notes/check-in date, supports fulfillment targeting to existing or newly drafted `Deliverable`s (`fulfills_temp_keys`), eligibility-guarded and cycle-checked existing-`Deliverable` prerequisite wiring (`wire_existing_dependent_deliverable_ids`, excluding `canceled`, dimming `done`, and warning when sibling delivery steps inherit the block), sequential chaining (`After #<prev>` / `More dependencies…` with live intra-batch cycle dimming), inline `+ New Contact`, full multi-reason close-out guard (`"Mark this discovery task Done on save"`), item/row-specific multi-tab sync notices with standalone draft rescue if the discovery task is deleted/canceled mid-edit, and a reserved Phase 2 slot for AI-assisted `"Suggest steps"` (Issue `#17`).
5. **Reusable Proactive $G_{\text{prec}}$ Cycle Prevention & Diagnostics (`src/ui/precedence/`):**
   - `PrecedenceCandidatePicker`: proactive dimming powered strictly by `checkCandidateEdge` (`docs/specs/domain-engine.md` §6.1), deriving cycle direction from `check.precedence_pair` (direction-invariant across all 4 edge types) with tap-to-explain dimmed options—unifying loop dimming across Quick Capture, Discovery Expansion, and `#11`'s Entity Detail relationship pickers.
   - `CycleErrorBanner`: plain-English closed-loop chain (supporting synthetic draft-row labels via `labelOverrides`) and actionable modeling hint mapped directly from `CycleDiagnostic` (`steps`, `hint_code`, `message`).

### Out of Scope (`#13`) & Clean Handoff Boundaries

| Companion / Deferred Capability | Target Issue | Boundary with `#13` |
| :--- | :--- | :--- |
| `Explore` 6-entity hub views, `CreateSpaceModal` / `CreateBundleModal` / `CreateContactModal`, `DeleteEntityDialog`, Pinned Reference Specs editor, `Bundle` vendor-role management, `Link Gate to Bundle`, and full post-creation relationship editors inside Entity Detail | `#11` (`docs/specs/entity-explorer-ui.md`) | `#11` and `#13` share `CaptureProvider`, `EntityInspectionDrawer`, `onExpandDiscovery(taskId)`, `PrecedenceCandidatePicker`, `CycleErrorBanner`, and `ActivityTimelineSection` cleanly without duplication |
| `Graph` interactive Desktop `Map` canvas & Mobile 3-band `Chain` navigator | `#12` (`docs/specs/graph-visualizer.md`) | `#12` invokes `openCapture(context)`, opens `EntityInspectionDrawer` (honoring `#13`'s Timeline composer dirty-draft guard on empty canvas click), and pins newly completed items via `pinnedCompletedId` automatically |
| Editing, deleting, or striking through past Activity Timeline notes | Phase 2+ (unscheduled) | Phase 1 timeline notes are intentionally append-only (matching `src/domain/`); immediate typo recovery uses `[Undo]` restoring text into the composer, and later corrections are posted as follow-up notes |
| Photo attachments & timeline photo chips | `#14` | `ActivityTimelineSection` reserves a clean slot beside the composer and entry footer (`docs/ux-views.md` §10.2) |
| AI-assisted *"Suggest steps"* inside Discovery Expansion | `#17` | `DiscoveryExpansionDrawer` reserves an explicit `aiAssistSlot` header action slot |
| Date-range `Gate`s (start + end date), per-contact ownership on multi-contact items, Contact notes mirrored onto `Task` timelines, multi-step Undo stack, and `src/domain/` audit-snapshot extensions (e.g., deleted titles in `discovery_expanded`, scheduled date on `gate_unlocked`) | Phase 2+ (deferred) | Explicitly deferred to keep `src/domain/` untouched and Phase 1 simple |
| Reusable Templates tab in `+ Capture` | Phase 2/3 (`ux-views.md` §10.2) | `QuickCaptureDrawer` header reserves a clean tab/action slot without crowding the 4-entity switcher |

### Non-Negotiable Architecture Rules
1. **Zero `src/domain/` or `src/storage/` Schema/API Modifications:** Every creation, edge link, flip, status transition, timeline note, candidate check, and discovery expansion calls existing pure functions exported from `src/domain/` (`createTask`, `createDeliverable`, `createGate`, `createContact`, `updateTask`, `updateGate`, `addDependency`, `addFulfills`, `addAdvances`, `addInSpace`, `addInBundle`, `addHasContact`, `removeFulfills`, `transitionStatus`, `flipBallInCourt`, `addTimelineNote`, `checkCandidateEdge`, `getContactAggregatedTimeline`, `expandDiscoveryTask`).
2. **Single Atomic `commitGraphMutation` Pipeline:** Every compound UI submission (e.g., Quick Capture with inline `+ New Contact` + multiple edges, Discovery Expansion with pending inline contacts + `expandDiscoveryTask`, or standalone multi-tab draft rescue) runs pure domain transformations sequentially in memory first and passes the final resulting `CasaOpsGraph` to `CasaOpsAppContext.commitGraphMutation` once—guaranteeing **at most one `storage.save()` call**, atomic failure rollback, clean `QUOTA_EXCEEDED` `unsavedState` protection, `REVISION_CONFLICT` handling, and exact single-step `[Undo]`.
3. **Deterministic Time & ID Injection:** All components read `today`, `clock()`, and `idGenerator()` exclusively from `CasaOpsAppContext` (zero direct `new Date()` or `Math.random()` calls) for flake-free Vitest + RTL tests.
4. **Plain English & Strict Privacy:** Zero raw enum keys (`ball_in_court`, `discovery_fulfills_deliverable`, `use_depends_on_instead_of_fulfills`), internal synthetic IDs (`__draft__`, `row_1`), or inaccessible feature jargon appear in primary user-facing UI copy. All fixtures and examples are 100% anonymized.
5. **Mobile-First Ergonomics & Accessibility:** All primary buttons, chips, and composer triggers enforce `>= 44×44px` touch targets on mobile (`< 768px`), support keyboard shortcuts on desktop (`>= 768px`), reuse semantic light/dark CSS tokens from `src/ui/styles/tokens.css` (WCAG AA `>= 4.5:1`), and require zero new runtime dependencies beyond `lucide-react` introduced in `#10`.

---

## 2. Extended Integration Contracts & Overlay Layering

### 2.1 Extended `CaptureContext` (`src/ui/capture/types.ts`)
Extends `#10` §8.2 and `#11` §7.1's `CaptureContext` (which already introduced `parentGateId` and `advancesGateId`) in a strictly backwards-compatible superset so `Focus`, `Explore`, `Graph`, and `EntityInspectionDrawer` pass rich screen context without coupling to drawer internals:

```ts
export type CaptureEntityType = "task" | "deliverable" | "gate" | "contact";

export type CaptureSourceView =
  | "focus_do_now"
  | "focus_waiting"
  | "focus_blocked"
  | "space_detail"
  | "deliverable_detail"
  | "gate_detail"
  | "task_detail"
  | "bundle_detail"
  | "contact_detail"
  | "other";

export interface CaptureContext {
  readonly initialEntityType?: CaptureEntityType; // defaults to "task"
  readonly defaultBallInCourt?: GateBallInCourt;  // e.g., "external" from Focus -> Waiting
  readonly fulfillsDeliverableId?: EntityId;      // Task --FULFILLS--> Deliverable
  readonly advancesGateId?: EntityId;             // Task --ADVANCES--> Gate (#11 §7.1)
  readonly parentTaskId?: EntityId;               // Task PARENT_OF child Task (suppressed by QuickCaptureDrawer if parent is a discovery task)
  readonly sourceTaskId?: EntityId;               // Active Task Detail context (for Contact HAS_CONTACT + discovery Expand shortcut without implying PARENT_OF)
  readonly parentGateId?: EntityId;               // Gate PARENT_OF child Gate (#11 §7.1)
  readonly spaceId?: EntityId;                    // IN_SPACE on Task / Deliverable
  readonly bundleId?: EntityId;                   // IN_BUNDLE on Task / Deliverable; HAS_CONTACT(candidate) on Contact
  readonly contactId?: EntityId;                  // HAS_CONTACT on Task / Gate
  readonly sourceView?: CaptureSourceView;
  readonly onSaved?: (createdId: EntityId, entityType: CaptureEntityType) => void;
}
```

### 2.2 `EntityInspectionDrawer` Extension Hooks
`#13` upgrades the unified `#10`/`#11` `EntityInspectionDrawer` cleanly via cohesive sub-components (no duplicate drawer shell):
1. **Operational Control Strip** (§4.1): adds `Start` / `Back to To Do` / `Back to Planned` (`in_progress` toggle), 2-way `Task` / 3-way `Gate` `Turn` selector, inline `Check-In Date` & `Unlock Date` quick controls, persistent inline cleanup list for open `ADVANCES` tasks on unlocked `Gate`s, `Switch to Prerequisite Link` recovery banner on `discovery` tasks linked via `FULFILLS`, and the `Expand into Follow-up Work` button (plus `PARENT_OF` subtask guardrail).
2. **`ActivityTimelineSection`** (§5): replaces `#10`'s read-only timeline preview with the append-only composer (mounted into `#11` §5.4's reserved top slot on `Contact` Detail), all-7-event renderer, pagination, `All` / `Notes only` filter, and `Contact` aggregated view toggle.
3. **`DiscoveryExpansionDrawer`** (§6): mounted at the app overlay layer and wired to **`onExpandDiscovery(taskId)`** (fulfilling the exact extension hook defined in `#11` §5.2!) so launching from `EntityInspectionDrawer` or a `Do Now` row opens smoothly with proper focus restoration.

### 2.3 Deterministic Overlay Stacking & `RefinementBar` Clearance Contract
To prevent mobile viewport collisions and preserve `#12`'s `Escape` priority across nested drawers, pickers, and feedback bars, CasaOps enforces a strict 5-layer stack:

| Layer | Component(s) | Stacking & Interaction Rules |
| :--- | :--- | :--- |
| **Layer 1** | App Shell + Active Pillar (`Focus` / `Explore` / `Graph` `Map` & `Chain`) | Base content surface (on `#/graph`, `Escape` exits Focus Mode only once Layers 5, 4, and 2 are closed, per `#12` §4.3). |
| **Layer 2** | `EntityInspectionDrawer` | Full-screen overlay on mobile (`< 768px`), persistent right drawer on desktop (`>= 768px`). Adds bottom scroll clearance (`padding-bottom: 88px` on mobile, `72px` on desktop) whenever `RefinementBar` is mounted so `RefinementBar` **never covers** the Timeline composer or bottom actions. Closing via `×`, `Escape`, or `#12` empty `Map` canvas click honors dirty-draft checks across `#11`'s free-text editors and `#13`'s Timeline composer. |
| **Layer 3** | `RefinementBar` | Anchored at viewport bottom above Layer 1 and Layer 2 (`z-index` above `EntityInspectionDrawer`; `#12` mobile `Map` zoom controls shift cleanly above it per `#12` §5.3). **Automatically hides/pauses its idle timer while any Layer 4 modal drawer (`QuickCaptureDrawer`, `DiscoveryExpansionDrawer`) is open** so background toasts never collide with modal footers, resuming cleanly only if relevant after close. |
| **Layer 4** | `QuickCaptureDrawer` / `DiscoveryExpansionDrawer` | Stacks cleanly above `EntityInspectionDrawer` and `RefinementBar`. In-drawer actions that stay inside the drawer (`Save & Add Another`, or `Switch to Prerequisite Link` inside `DiscoveryExpansionDrawer`) render their confirmation + **`[Undo]`** in a **top inline drawer banner** (never behind the modal). |
| **Layer 5** | Nested Pickers (`PrecedenceCandidatePicker`, `RelationshipPicker`, Contact/Space/Bundle multi-select sheets + inline `+ New Contact`, Date Picker sheets) | Stacks cleanly above Layer 4 and Layer 2 at `--z-picker`. `Escape`, `×`, and backdrop clicks target **only Layer 5** and **never dismiss** the underlying Layer 4 drawer or Layer 2 inspection drawer. All multi-select pickers stage candidate selections locally, render a sticky explicit confirm footer (`Link N items` / `Cancel`, `>= 44px` tap targets above soft keyboard & bottom chrome), and guard dirty backdrop/`Escape`/`×` dismissal with an inline `Link N items?` / `Discard` prompt (alongside `+ New Contact`'s own dirty guard). |

---

## 3. Mobile-First Contextual Quick Capture (`QuickCaptureDrawer`)

Designed so walking through a room or visiting a store and capturing an item takes **under 5 seconds** (tap `+ Capture` → type Title → tap `Save`).

### 3.1 Presentation, Mobile Keyboard Clearance & Unified Dirty-Draft Guard
- **Mobile (`< 768px`):**
  - Renders as a bottom sheet (`role="dialog"`, `aria-modal="true"`, `max-height: 92dvh`, rounded top corners, subtle handle bar) with a scrollable body and a **sticky footer** holding **`Save`** (primary) and **`Save & Add Another`** (secondary), each `>= 44px` tall.
  - **Keyboard-Safe Progressive Disclosure (`< 768px`):** To prevent 8+ wrapping `44px` chips from crowding the small keyboard viewport, mobile shows immediately:
    1. 4-entity switcher + 1-line hint
    2. Auto-focused **`Title`** (or `Name` on `Contact`) input
    3. Any active **Inherited Context Chips** (e.g., `Location: Bath 1`, `Delivers: Shower Enclosure`)
    4. **Core Chips Row:**
       - `Task`: `Turn`, `Priority`, `Type`, `Contact` (plus **`Check-In Date`** with quick `+2d` / `+1w` shortcuts automatically promoted into the visible row whenever `Turn = Waiting on External`!)
       - `Deliverable`: `Priority`, `Space`
       - `Gate`: `Unlock Date`, `Turn`, `Contact`
       - `Contact`: compact stacked `Role / Trade`, `Phone`, `Email`, `Notes`
    5. Collapsible **`+ More options`** toggle (displaying active count badge, e.g., **`More options (2)`**, whenever any collapsed field is set) housing secondary chips (`Space`, `Bundle`, `Blocked By`, `Check-In Date` when `My Turn`, and `Description` on `Task`; `Bundle`, `Blocked By`, `Description` on `Deliverable`; `Check-In Date`, `Priority`, `Blocked By`, `Description` on `Gate`).
- **Desktop (`>= 768px`):**
  - Renders as a centered compact modal (`max-width: 560px`, `max-height: 85vh`) triggered by left-rail **`+ Capture`** or global keyboard shortcut **`C`** (ignored when focus is inside `<input>`, `<textarea>`, `<select>`, `[contenteditable]`, or another open modal/dialog).
  - Shows all entity-adaptive chips directly (keeping `Description` behind a compact `+ Description` toggle).
  - Keyboard shortcuts: `Enter` in single-line Title/Name input (or `Cmd/Ctrl+Enter` anywhere in drawer) → **`Save`**; `Shift+Cmd/Ctrl+Enter` → **`Save & Add Another`**; `Escape` → close (honoring dirty-draft guard).
- **Unified Dirty-Draft Close Guard:**
  - Applies identically across **backdrop tap**, **`×` close button**, **`Escape`**, and tapping **`[Open]`** or **`[Open <Contact>]`** on the `Save & Add Another` inline banner.
  - A draft is **dirty** if **any** of the following is true:
    1. Non-empty `Title`/`Name`, `Description`/`Notes`, or `Contact` fields (`Role / Trade`, `Phone`, `Email`);
    2. Any manual change or addition beyond the initial `CaptureContext` defaults (`Turn`, `Priority`, `Type`, `Unlock Date`, `Check-In Date`, manually added `Space`/`Bundle`/`Contact`/`Blocked By`, or `Prerequisite for` switch);
    3. Any staged `PendingContactDraft` (`+ New Contact`) attached to the draft.
  - **When clean:** closes (or navigates on `[Open]` / `[Open <Contact>]`) immediately without confirmation.
  - **When dirty:** displays a prominent inline confirmation bar at the top of the drawer:
    - Without staged contacts: *"Discard unsaved draft?"* · **`Keep Editing`** · **`Discard`**
    - With `N >= 1` staged inline contacts: *"Discard unsaved draft and N unsaved new contact(s)?"* · **`Keep Editing`** · **`Discard`**
    - When triggered via `[Open]` or `[Open <Contact>]` on the `Save & Add Another` banner: *"Discard your current draft to open `<Target Title/Name>`?"* · **`Keep Editing`** · **`Discard & Open`** (closes Quick Capture and opens `<Target>` cleanly in `EntityInspectionDrawer`).

### 3.2 Automatic Screen-Context Inheritance & Entity-Switch Behavior

Opening `+ Capture` inspects `CaptureContext` and attaches removable **Inherited Context Chips** (visually tagged with a subtle context icon so users understand why they appeared, each with a `44×44px`-friendly `×` remove button):

| Active Context (`CaptureContext`) | `Task` *(default)* | `Deliverable` | `Gate` | `Contact` |
| :--- | :--- | :--- | :--- | :--- |
| `Focus → Do Now` / `Blocked` | `Turn: My Turn`, `Priority: P2 — Normal` | `Priority: P2 — Normal` | `Turn: My Turn`, `Priority: Auto (matches blocked items, or P3)` | Empty fields |
| `Focus → Waiting` (`defaultBallInCourt: "external"`) | `Turn: Waiting on External`, `Priority: P2 — Normal` | `Priority: P2 — Normal` | `Turn: Waiting on External` | Empty fields |
| `Space Detail` (`spaceId`) | `Location: <Space>` (`IN_SPACE`) | `Location: <Space>` (`IN_SPACE`) | *(Space not applicable; hidden calmly)* | *(Space not applicable; hidden calmly)* |
| `Deliverable Detail` (`fulfillsDeliverableId`) | `Delivers: <Deliverable>` (`FULFILLS`) | *(hidden)* | *(hidden)* | *(hidden)* |
| `Gate Detail` (`advancesGateId` / `parentGateId`) | `Pushes: <Gate>` (`ADVANCES`) | *(hidden)* | `Part of: <Parent Gate>` (`PARENT_OF`, if `parentGateId` passed) | `Linked to: <Gate>` (`HAS_CONTACT`) |
| `Task Detail` (`parentTaskId` or `sourceTaskId`, non-`discovery` task) | `Part of: <Parent Task>` (`PARENT_OF`, when `parentTaskId` passed) | *(hidden)* | *(hidden)* | `Linked to: <Task>` (`HAS_CONTACT`) |
| `Task Detail` (`sourceTaskId` / `parentTaskId` targeting a `discovery` task) | **Guardrail (enforced inside `QuickCaptureDrawer`):** Suppresses `PARENT_OF` even if `parentTaskId` was passed; opens clean `Task` with a 1-tap link *"Adding follow-up steps? Use **Expand into Follow-up Work**"* (launching `DiscoveryExpansionDrawer` for that task) | Clean `Deliverable` | Clean `Gate` | `Linked to: <Task>` (`HAS_CONTACT`) |
| `Bundle Detail` (`bundleId`) | `Bundle: <Bundle>` (`IN_BUNDLE`) | `Bundle: <Bundle>` (`IN_BUNDLE`) | *(hidden + calm 1-line note: "Gates don't join a bundle directly. Save this gate first, then use **Link Gate to Bundle** on the Bundle/Gate page or add it under an item's `Blocked By` field.")* | `Candidate for: <Bundle>` (`HAS_CONTACT`, `role: "candidate"`) |
| `Contact Detail` (`contactId`) | `Contact: <Contact>` (`HAS_CONTACT`) | *(hidden)* | `Contact: <Contact>` (`HAS_CONTACT`) | *(hidden)* |

#### 1-Tap Entity Switcher Preservation Rules (`Task | Deliverable | Gate | Contact`)
- Top segmented switcher (`role="tablist"`) displays **`Task`**, **`Deliverable`**, **`Gate`**, **`Contact`**, each paired with a 1-line plain-language hint beneath the active tab (`docs/ux-views.md` §3.1):
  - `Task`: *"A concrete action to do, buy, ask, or research"*
  - `Deliverable`: *"A physical outcome or installation to exist in the house"*
  - `Gate`: *"An external blocker, approval, or future calendar unlock date"*
  - `Contact`: *"A vendor, contractor, utility provider, or helper"*
- **Non-Destructive Switching:** Switching between any of the 4 tabs:
  1. **Preserves the typed primary text** (`Title` ↔ `Contact Name`) and optional `Description`/`Notes` text seamlessly.
  2. **Preserves all compatible chips** (`Space`, `Bundle`, `Blocked By` across `Task`/`Deliverable`/`Gate`; `Contact`, `Turn`, `Check-In Date` across `Task`/`Gate`; `Priority` across `Task`/`Deliverable`/`Gate`—noting `Gate` keeps `null` unless explicitly chosen).
  3. **Parks incompatible chips in draft memory without deleting them**—so accidentally tapping `Deliverable` then switching back to `Task` restores `Contact`, `Type`, `Turn`, `Check-In Date`, staged inline contacts, and `Delivers`/`Pushes` intact!
  4. **Never sends incompatible fields or edges on submit** (only fields belonging to the currently active entity tab are committed).

### 3.3 Entity-Adaptive Chip Bar, Smart Defaults & Modeling Guardrails

| Entity | Required Field | Optional Chips / Inline Controls | Defaults & Validation Rules |
| :--- | :--- | :--- | :--- |
| **`Task`** | `Title` (non-empty trimmed) | `Turn` (`My Turn` / `Waiting on External`), `Priority` (`P0 — Urgent`..`P3 — Low`), `Type` (`TBD` + 6 `execution_type`s with 1-line hints), `Contact` (multi-select + **`+ New Contact`**), `Check-In Date` (`+2d` / `+1w` / date picker / `Clear`), `Space` (tree-indented multi-select), `Bundle` (multi-select), `Blocked By` (`PrecedenceCandidatePicker`), `+ Description`, plus removable context chips (`Delivers`, `Pushes`, `Part of`, or converted `Prerequisite for`) | `status: "todo"`, `priority: "P2"`, `execution_type: null` (`TBD`), `ball_in_court: context.defaultBallInCourt ?? "me"` (coerced to `"me"` if `"none"`), `follow_up_date: null`. **Check-In Date ergonomics:** when `Turn = Waiting on External`, inline **`+2d`** and **`+1w`** shortcut pills render right beside the `Check-In Date` chip (and uncollapse on mobile `< 768px`). Setting `Check-In Date` on `My Turn` is **permitted** (creates a personal reminder date chip matching `#10` §4.1). Rejects empty title or invalid `IsoDate` inline before submit. |
| **`Deliverable`** | `Title` (non-empty trimmed) | `Priority` (`P0 — Urgent`..`P3 — Low`), `Space` (tree-indented multi-select), `Bundle` (multi-select), `Blocked By` (`PrecedenceCandidatePicker`), `+ Description` | `status: "planned"`, `priority: "P2"`. |
| **`Gate`** | `Title` (non-empty trimmed) | **`Unlock Date`** (calendar picker + `Clear`), `Turn` (`My Turn` / `Waiting on External` / `Passive / Date-Driven` with 1-line helper *"Waits for date or outside event (no active turn)"*), `Contact` (multi-select + **`+ New Contact`**), **`Check-In Date`** (`+2d` / `+1w` / date picker / `Clear`), `Priority` *(optional: **`Auto (matches blocked items, or P3)`** + `P0`–`P3`)*, `Blocked By` (`PrecedenceCandidatePicker`), `+ Description`, plus removable `Part of: <Parent Gate>` chip | `status: "locked"`, `priority: null`, `unlock_date: null`, `follow_up_date: null`, `ball_in_court: context.defaultBallInCourt ?? "me"`. **Smart calendar default (`ux-views.md` §6.1):** setting a non-empty `Unlock Date` automatically switches `Turn` to **`Passive / Date-Driven` (`none`)** (recording `turnAutoSwitchedByDate = true`) unless the user explicitly changed `Turn` manually first; the user may override `Turn` afterward at any time. Clearing `Unlock Date` while `turnAutoSwitchedByDate === true` restores the previous default `Turn`. |
| **`Contact`** | `Name` (non-empty trimmed) | Compact stacked inputs: `Role / Trade` (e.g., *"Glazier"*, *"Electrician"*), `Phone`, `Email`, `Notes`, plus removable context chip (`Linked to: <Task/Gate>` or `Candidate for: <Bundle>`) | All optional fields default to `""`. Non-blocking duplicate-name hint if an existing contact matches `name.trim().toLowerCase()` (offering **`Open existing`** or continuing to save). |

#### `FULFILLS` vs Prerequisite Modeling Guardrail (`ux-views.md` §3.2)
When capturing a **`Task`** that carries an active **`Delivers: <Deliverable>`** (`FULFILLS`) chip AND the user selects **`Type = Discovery`** or **`Type = Outreach`**:
- Displays a calm, non-blocking inline suggestion directly beneath the chip bar:
  > *"Research and quoting usually finish before a deliverable starts — link this as a prerequisite for `<Deliverable>` so `<Deliverable>`'s blockers don't hold it back?"*
  - **`Switch to Prerequisite`** *(1-tap)*: converts the draft's `Delivers: <Deliverable>` (`FULFILLS`) chip into **`Prerequisite for: <Deliverable>`** (meaning on save, the commit pipeline wires `Deliverable --DEPENDS_ON--> New Task` instead of `New Task --FULFILLS--> Deliverable`). If `<Deliverable>` was also selected in `Blocked By`, removes it from `Blocked By` automatically with a brief inline note (*"Removed `<Deliverable>` from Blocked By to prevent a circular wait"*).
  - **`Keep as delivery step`**: dismisses the hint for this draft and preserves `FULFILLS`.

#### Proactive $G_{\text{prec}}$ Validation Inside Quick Capture
Combining a **context edge** (`Delivers: D`, `Pushes: G`, `Part of: P`, or converted `Prerequisite for: D`) with **`Blocked By`** (`DEPENDS_ON`) in the same capture form can violate $G_{\text{prec}}$ or containment consistency (e.g., creating a `Task` with `Delivers: Shower Enclosure` AND `Blocked By: Rain Gutter` where `Rain Gutter --DEPENDS_ON--> Shower Enclosure`, or `Blocked By: Shower Enclosure` itself).
- Quick Capture constructs a **pure ephemeral preview graph** containing a synthetic candidate entity (`__draft__`, labeled with the typed Title or `"This new <Task/Deliverable/Gate>"` via `labelOverrides` in §7.2 so synthetic IDs never appear in copy) wired with the draft's active `Delivers` / `Pushes` / `Part of` / `Prerequisite for` edges, and passes it to `PrecedenceCandidatePicker` (`checkCandidateEdge`) when the user opens **`Blocked By`**:
  - Any existing node that would form a cycle with the draft's attached context edges is **proactively dimmed** with direction-accurate explanation (§7.1).
  - If `Delivers: D` / `Part of: P` targets an already-`done` (or `unlocked` for `Gate`) parent, Quick Capture surfaces a clear inline warning immediately (*"`<Parent>` is already marked Done — unlink it or reopen `<Parent>` first"*).

### 3.4 Inline `+ New Contact` Inside `Task` / `Gate` Contact Picker

While capturing a `Task` or `Gate`, tapping the **`Contact`** chip opens a responsive Contact Picker (Layer 5 Bottom Sheet on mobile, popover on desktop) containing:
1. Searchable multi-select list of existing `graph.contacts` (showing `name` and `role_or_trade`).
2. A prominent **`+ New Contact`** button pinned cleanly in the picker header/footer.

Tapping **`+ New Contact`** expands a compact inline subform right inside the Layer 5 picker (without closing Quick Capture or discarding the `Task`/`Gate` draft):
- **Fields:** `Name` *(required, auto-focused)*, `Role / Trade` *(optional)*, `Phone` *(optional)*, `Email` *(optional)*, `Notes` *(optional, 1–2 line input so on-site context like quote details or gate code notes is never lost)*.
- **Duplicate-Name Nudge:** If `name.trim().toLowerCase()` matches an existing contact in `graph.contacts`, shows a calm non-blocking hint (*"`<Existing Name>` is already in your Contacts — **Select existing**"*).
- **Scoped Nested Dirty Guard (Layer 5):** If the user typed anything inside `+ New Contact` and taps outside, presses `Escape`, or clicks `×` on the picker, prompts *"Discard unsaved contact?"* (`Keep Editing` / `Discard Contact`) strictly within Layer 5—**never** closing or discarding the parent `QuickCaptureDrawer` draft!
- **Atomic Draft Staging & Tap-to-Edit (Zero Orphaned Contacts):**
  - Tapping **`Add to <Task/Gate>`** validates `Name` is non-empty, appends a staged `PendingContactDraft` (`{ tempId, name, role_or_trade, phone, email, notes }`) to the Quick Capture draft, selects it immediately as a removable chip (**`New: <Name>`**), and closes Layer 5 back to Quick Capture.
  - **Tap-to-Edit Staged Chip:** Tapping the label of a **`New: <Name>`** chip reopens that staged contact directly in the inline editor so typos or missing phone/notes can be fixed without deleting and retyping; tapping its `×` removes it cleanly.
  - **No `storage.save()` occurs yet.** If the user discards Quick Capture, all pending contact drafts are discarded cleanly (zero orphaned contacts in IndexedDB).
  - On Quick Capture save (`Save` or `Save & Add Another`), all staged `PendingContactDraft`s are created via `createContact` and linked via `addHasContact` inside the **same atomic `commitGraphMutation`**, so both the new contact(s) and the new `Task`/`Gate` save together and revert together on a single **`[Undo]`**.

### 3.5 Atomic Save Pipeline, `Save & Add Another` Reset Contract & Multi-Tab Sync

#### Atomic Commit Sequence (`applyQuickCaptureDraft`)
A pure helper function `applyQuickCaptureDraft(graph, draft, ctx, today): Result<QuickCaptureCommitOutput, DomainError>` executes strictly in memory before any storage write:
1. Create each staged `PendingContactDraft` via `createContact` (recording `tempId → realContactId` and `createdContactIds`).
2. Create the primary entity via `createTask`, `createDeliverable`, `createGate`, or `createContact` (with `parent_id` set when `Part of` applies).
3. Wire all active edges for the active entity type:
   - `Task`: `addInSpace` (all selected spaces), `addInBundle` (all selected bundles), `addHasContact` (`role: null`, all existing + newly created contacts), `addFulfills` (if `Delivers` active), `addAdvances` (if `Pushes` active), `addDependency(g, createdId, targetId)` (for all `Blocked By` targets), and `addDependency(g, deliverableId, createdId)` (if user switched `Delivers` to `Prerequisite for`).
   - `Deliverable`: `addInSpace`, `addInBundle`, `addDependency` (`Blocked By`).
   - `Gate`: `addHasContact` (`role: null`), `addDependency` (`Blocked By`).
   - `Contact`: if inherited `Task`/`Gate` context is active, `addHasContact(g, targetId, createdContactId, null)`; if inherited `Bundle` context is active, `addHasContact(g, bundleId, createdContactId, "candidate")`.
4. If **any** step returns `err(domainError)`: abort immediately with zero state/storage mutation, keep Quick Capture open with all inputs intact, and display the structured error (`CycleErrorBanner` for `G_PREC_CYCLE`, or clear inline error banner for `CONTAINMENT_INCONSISTENCY` / `INVALID_DATE` / `INVALID_FIELD`).
5. On `ok`: pass the resulting `nextGraph` once to `commitGraphMutation` with scoped `[Undo]` metadata.

#### Post-Save Behavior: `Save` vs `Save & Add Another`
| Action | Drawer Lifecycle | Exact State Reset Rule | Post-Save Feedback |
| :--- | :--- | :--- | :--- |
| **`Save`** | Closes drawer cleanly and restores focus | Resets **all** draft state completely | Opens `RefinementBar`: **`Added "<Title>"`** · **`[Open]`** · *(when exactly 1 new inline contact was also created, **`[Open <Contact Name>]`** so the user can jump straight to the new contact's timeline in 1 tap)* · **`[Undo]`** (reverts entity, edges, and any inline-created contacts atomically) |
| **`Save & Add Another`** | Keeps drawer open (Layer 4) and immediately refocuses `Title` / `Name` input | **Explicitly resets to `CaptureContext` defaults:** clears `Title`/`Name`, `Description`/`Notes`, `Check-In Date`, `Unlock Date`, `Blocked By`, manual `Turn` override, manual `Priority` override, manual `Type` (`execution_type`) override, manually added `Space`/`Bundle`/`Contact` chips, `Prerequisite for` switch, and staged pending contacts (newly saved contacts now appear in normal `graph.contacts`). **Explicitly preserves:** the active entity tab and the **screen-inherited context chips & default `Turn`** from the opening `CaptureContext` (e.g., `Location: Bath 1`, `Delivers: Shower Enclosure`, or `Turn: Waiting on External` from `Focus → Waiting`) unless the user explicitly removed an inherited chip before saving—so back-to-back room walkthrough captures stay fast without manual edits bleeding into the next item (`docs/ux-views.md` §6.1). | Shows a compact non-blocking **top inline banner** inside Layer 4: **`Saved "<Title>"`** · **`[Open]`** *(honors §3.1 dirty-draft guard)* · *(optional **`[Open <Contact>]`** when 1 inline contact was created, also honoring §3.1 dirty-draft guard)* · **`[Undo]`** (reverts the just-saved item atomically while keeping the drawer open; auto-clears once the user starts typing the next title or after `5000ms`). |

#### Multi-Tab Sync (`SNAPSHOT_UPDATED`) Draft Protection
Per `#10` §3.3, if an external tab updates storage while `QuickCaptureDrawer` is open:
- Typed text (`Title`, `Description`, `Contact` fields) and staged `PendingContactDraft`s are **never wiped**.
- Every referenced entity ID in chips (`Space`, `Bundle`, `Contact`, `Blocked By`, `Delivers`, `Pushes`, `Part of`) is checked against the incoming `graph`; any deleted ID is cleanly stripped and **named explicitly** in a calm inline notice inside the drawer (e.g., *"Removed in another tab and detached from this draft: Location `Bath 1`, Blocker `Confirm Permit`"*).

---

## 4. 1-Tap Operational Updates Parity, Detail Quick Controls & Refinement Bar Extensions

`#10` (`docs/specs/operational-queues-ui.md` §7) already defines 1-tap `Focus` queue-row actions (`Done / Unlock`, `Hand Off`, `My Turn`, `Check-In`, `Dismiss`, `Resume`, `Defer`, `Cancel`, `Reopen`), impact confirmation dialogs, and the mobile 2-row `RefinementBar`. `#13` completes operational parity across **Entity Detail** and **`Contact` Detail** while keeping terminology unified (`My Turn`, `Waiting on External`, and `Passive / Date-Driven` as canonical state labels; **`Hand Off`** strictly as the 1-tap action verb meaning *flip to Waiting on External*).

### 4.1 Entity Detail & Contact Hub 1-Tap Operational Controls

| Entity & Location | Control / Action | Domain Function Invoked | Rules & Feedback |
| :--- | :--- | :--- | :--- |
| **`Task` / `Deliverable` Detail** (`status ∈ {"todo", "planned", "in_progress"}`) | **`Start`** (`todo`/`planned` → `in_progress`) / **`Back to To Do`** or **`Back to Planned`** (`in_progress` → `todo`/`planned`) | `transitionStatus(g, id, nextStatus, ctx, today)` | Allowed even when `is_blocked === true` (`domain-engine.md` §7.3). Immediate optimistic update + `RefinementBar` (`"Started <Title>"` / `"Moved <Title> back to To Do"` / `"Moved <Title> back to Planned"` · **`[Undo]`**). |
| **`Task` Detail** (unresolved) | **2-Way `Turn` Segmented Control**: **`My Turn`** \| **`Waiting on External`** | `flipBallInCourt(g, id, nextOwner, ctx)` | Optimistic 1-tap flip preserving `HAS_CONTACT`. Flipping `me → external` opens `RefinementBar` with `[+2d]`, `[+1w]`, `[Pick Date]`, `[+ Note on "<Title>"]`, `[Undo]`. Flipping `external → me` allows `flipBallInCourt`'s canonical auto-clear of `follow_up_date` (`#8` §7.4) and explicitly announces `"(check-in cleared)"` in `RefinementBar` when a date was actually cleared + `[+ Note on "<Title>"]` + `[Undo]`. Disabled on resolved tasks. |
| **`Gate` Detail** (`status === "locked"`) | **3-Way `Turn` Segmented Control**: **`My Turn`** \| **`Waiting on External`** \| **`Passive / Date-Driven`** *(with 1-line helper "Waits for date or outside event"; preserves `#11` AC-3's delegated guidance note when `gate.is_delegated === true`)* | `flipBallInCourt(g, id, nextOwner, ctx, options)` | Optimistic 1-tap flip preserving `HAS_CONTACT`. **Non-destructive `Check-In Date` rule:** on **`me ↔ none`** flips (including via the `Unlock Date` prompt below), explicitly passes `{ follow_up_date: gate.follow_up_date }` so intentional check-in dates are **never silently wiped**. On **`external → me`** or **`external → none`**, allows canonical auto-clear and explicitly announces `"(check-in cleared)"` in `RefinementBar` whenever a check-in date was cleared. Flipping to `external` opens `RefinementBar` with date presets + `[+ Note on "<Gate>"]` + `[Undo]`. Disabled on `unlocked` gates. |
| **`Task` / `Gate` Detail** (unresolved) | **Inline `Check-In Date` Quick Control** (`follow_up_date`) | `updateTask` / `updateGate` (`{ follow_up_date }`) | Editable in all unresolved `Turn` states (`My Turn`, `Waiting on External`, and `Passive / Date-Driven`, matching `#8` §5.6 & `#10` §4.1). Compact chip showing formatted relative date (`#10` §6.2) or `+ Set check-in date`; tapping opens popover/sheet with **`+2d`**, **`+1w`**, native `<input type="date">`, and **`Clear`**. Commits immediately + `RefinementBar` (`"Check-in updated"` · **`[Undo]`**). |
| **`Gate` Detail** (`status === "locked"`) | **Inline `Unlock Date` Quick Control** (`unlock_date`) | `updateGate` (`{ unlock_date }`) | Compact calendar chip showing formatted `Unlock Date` or `+ Set unlock date`; tapping opens `<input type="date">` + **`Clear`**. **Bidirectional Turn nudges in `RefinementBar`:** (a) Setting a future `Unlock Date` on a `Gate` with `ball_in_court !== "none"` offers **`[Switch to Passive / Date-Driven]`** (preserving any `follow_up_date` via `{ follow_up_date: gate.follow_up_date }`) · `[Undo]`; (b) Clearing `Unlock Date` on a `Gate` with `ball_in_court === "none"` warns *"Unlock date cleared — gate is now in Passive Watch"* and offers **`[Switch to My Turn]`** (preserving any `follow_up_date`) · `[Undo]`. |
| **`Gate` Detail** (`status === "locked"`, `unlock_date > today`, 0 open `DEPENDS_ON`, 0 locked sub-gates) & **Unlocked `Gate` Detail** | **`Unlock Early`** *(matches `#11` AC-3 label on date-only future gates)* + **Persistent Cleanup of Actions Pushing This Gate** | `transitionStatus(g, id, "unlocked", ctx, today)` + `transitionStatus` / `simulateCancellationImpact` on open `ADVANCES` tasks | Early unlock allowed in 1 tap (subtle subtitle `"Scheduled for <Mon D> — you can unlock early"`), emitting `gate_unlocked { early_unlock: true }`. If `open_advances_task_ids.length > 0`, `RefinementBar` shows **`Unlocked "<Gate>" · N action(s) pushing this gate still open`** · **`[Inspect]`** · **`[Undo]`**. **Persistent cleanup beyond the 8s toast (matching `domain-engine.md` §7.3's `open_advances_task_ids` filter):** on any `unlocked` `Gate`, inspects unresolved direct `ADVANCES` tasks that have **0 other still-`locked` `ADVANCES` target `Gate`s** (tasks still pushing another locked gate remain tagged with that locked gate rather than prompting cleanup). Whenever `>= 1` such task exists, `Actions Pushing This Gate` displays a persistent calm banner (*"This gate is unlocked — N action(s) pushing this gate are still open"*) and exposes inline 1-tap **`Mark Done`** (honoring `transitionStatus` guards `UNRESOLVED_CHILDREN` / `BLOCKED_BY_DEPENDENCY` with inline disabled reasons, plus `RefinementBar` `[Undo]` and `promoted_ready_ids`) and **`Cancel`** (running `simulateCancellationImpact` and opening `CancelImpactDialog` when `>= 1` unresolved direct `DEPENDS_ON` dependent exists per `#10` §7.2, plus `RefinementBar` `[Undo]` and parent-subtask promotions) right on each open row! |
| **`Contact` Detail** (Linked Items lists per `#11` §5.4: `Overdue`, `Waiting on Them`, `My Turn`, `Locked Gates`, and collapsible `Blocked & Paused`) | **Inline 1-Tap Turn Toggle** on every unresolved `Task` and `locked` `Gate` row (extending `#11` §5.4's `Overdue`/`Waiting`/`My Turn` inline actions to also cover `Locked Gates` and `Blocked & Paused`, including `Passive / Date-Driven` gates) | `flipBallInCourt(g, itemId, nextOwner, ctx, options)` | Stops row-navigation propagation (`e.stopPropagation()`). Button verb adapts cleanly (`Hand Off` when `me` → `external`; `My Turn` when `external` → `me`; `Take Turn` when `Gate` is `none` → `me`, explicitly passing `{ follow_up_date: gate.follow_up_date }` to preserve intentional check-in dates matching `Gate` Detail's `me ↔ none` rule, with full 3-way control on tap-through to `Gate` Detail). **No-Teleport Row Hold:** after flipping, holds the row calmly in place for `4000ms` (or until navigation/dismiss) with a subtle **`Moved to <Target Group>`** badge before letting it settle into its new section so the user never loses their place. `RefinementBar` explicitly names the target item on its note action: **`[+ Note on "<Item Title>"]`** (never ambiguous with the open `Contact`). |
| **`Task` Detail** (`execution_type === "discovery"`, `status !== "canceled"`) | **`Expand into Follow-up Work`** button + **`PARENT_OF` Subtask Guardrail** + **`Switch to Prerequisite Link` Repair** | Opens `DiscoveryExpansionDrawer` (§6); or atomic `removeFulfills` + `addDependency` / `removeFulfills` | Replaces `"Add subtask"` (`PARENT_OF`) on `discovery` tasks with **`Expand into Follow-up Work`** and a calm 1-line cue: *"Create follow-up steps via **Expand into Follow-up Work** so research can close cleanly. Keep small checks needed during research in Notes or Description."* (Pre-existing subtasks still render normally.) If the `discovery` task has a legacy `FULFILLS` edge to a `Deliverable` `D`, renders the calm repair callout directly in `Task` Detail with 1-tap **`Switch to Prerequisite Link`** (pre-checked via `checkCandidateEdge`; if a separate cycle blocks conversion, disables conversion, displays `CycleErrorBanner`, and offers **`Unlink from <D>`** via `removeFulfills`), with `[Undo]` in `RefinementBar`. |

### 4.2 Scoped Single-Step `[Undo]` & `RefinementBar` Extension Matrix

`#13` preserves `#10` §7.3's exact `RefinementBar` timing and lifecycle contract (`refinementAutoDismissMs = 8000ms`, interaction-aware auto-dismiss pause on hover/focus/date-picker/note-input, mobile 2-row reflow with keyboard-aware bottom-nav/FAB hiding, segment-switch persistence, bounded O(1) session slots — never a global multi-step Undo stack — cleared immediately on `SNAPSHOT_UPDATED` / `STORAGE_CLEARED` / import).

#### Safe Inline `[+ Note]` Undo Inside an Active `RefinementBar` Session
Because Phase 1 timeline notes are append-only, saving an inline note via **`[+ Note on "<Item>"]`** inside an active `RefinementBar` (e.g., right after flipping a `Gate` or `Task` Turn) stores bounded O(1) session state `{ preTriggerGraph, preNoteGraph, undoneNoteText }`—capturing `preNoteGraph` *immediately before* calling `addTimelineNote`:
- After posting the inline note, Row 1 updates to **`Note added to "<Item>"`** and Row 2 displays two compact actions (fitting cleanly on `< 375px` mobile):
  - **`[Undo Note]`**: restores `preNoteGraph` (preserving the Turn flip and any check-in date refinement already applied in this bar!) **and immediately reopens and focuses the inline `[+ Note]` input pre-filled with `undoneNoteText`** so typos can be fixed safely without re-flipping the item.
  - **`[Undo Flip]`** *(or **`[Undo]`** for non-flip triggers)*: restores `preTriggerGraph`, reverting the entire bar session cleanly.
- Both `preTriggerGraph` and `preNoteGraph` clear immediately on `SNAPSHOT_UPDATED`, `STORAGE_CLEARED`, or JSON import so Undo can never overwrite external-tab saves.

| Triggering `#13` Action | Row 1 Summary Copy | Row 2 Controls | `[Undo]` Scope |
| :--- | :--- | :--- | :--- |
| Quick Capture — **`Save`** | `Added "<Title>"` | **`[Open]`** · *(optional **`[Open <Contact>]`** if 1 inline contact created)* · `[Undo]` | Reverts created entity, all wired edges, and any staged inline contacts atomically |
| Quick Capture — **`Save & Add Another`** | Layer 4 top inline banner: `Saved "<Title>"` | **`[Open]`** *(dirty-guarded)* · *(optional **`[Open <Contact>]`**, also dirty-guarded)* · `[Undo]` | Reverts the just-saved item atomically while keeping Quick Capture open |
| Timeline — **`Post` note** | `Note added to "<Title>"` | `[Undo]` | Removes the just-appended note atomically **and restores the undone text into the focused Timeline composer** on that entity |
| Detail — **`Start` / `Back to To Do` / `Back to Planned`** | `Started "<Title>"` / `Moved "<Title>" back to To Do` / `Moved "<Title>" back to Planned` | `[Undo]` | Reverts status + `status_changed` timeline entry |
| Detail / Contact Row — **`Turn` flip** | `Moved "<Title>" to <Turn>` *(+ `"(check-in cleared)"` if `follow_up_date` was cleared)* | Date presets + **`[+ Note on "<Title>"]`** (if `→ external`), or **`[+ Note on "<Title>"]`** (if `→ me`/`none`) + `[Undo]`. After saving inline note: **`[Undo Note]`** (reopens pre-filled input) · **`[Undo Flip]`** | `[Undo Note]` reverts only the inline note + restores text; `[Undo Flip]` reverts the flip + any date/note refinements in the same bar session |
| Detail — **Inline `Unlock Date` update** | `Updated unlock date for "<Gate>"` / `Unlock date cleared — gate is now in Passive Watch` | Optional **`[Switch to Passive / Date-Driven]`** or **`[Switch to My Turn]`** · `[Undo]` | Reverts date change (and Turn switch if clicked in same bar session) |
| **`Switch to Prerequisite Link`** *(Detail vs Expansion Drawer)* | `Switched "<Discovery>" to prerequisite for "<Deliverable>"` | `[Undo]` *(in `RefinementBar` when triggered in Detail; in Layer 4 top inline banner when triggered inside `DiscoveryExpansionDrawer`)* | Reverts `removeFulfills` + `addDependency` atomically |
| **`DiscoveryExpansionDrawer` Commit** | `Expanded "<Title>" into N item(s)` *(or `"... & marked Done"`)* | `[Undo]` + any `transition_signals` promotion (`Mark Deliverable Done` / `Mark Parent Done` / `Unlock Gate`) | Reverts entire atomic batch (inline contacts, spawned items, all edges, `discovery_expanded` entry, and optional `done` transition) |

---

## 5. Full Activity Timeline (`ActivityTimelineSection`)

### 5.1 Universal Scope & Phase 1 Append-Only Contract
- Rendered on **all 6 entity types** inside `EntityInspectionDrawer` (`Space`, `Gate`, `Deliverable`, `Task`, `Bundle`, `Contact`): positioned directly beneath Details & Metadata (`docs/ux-views.md` §5.2), and on **`Contact` Detail** elevated directly above the collapsed `Completed & Canceled (N)` section (reachable via `#11` §5.4's header `Activity (N)` jump chip, mounting `#13`'s composer directly into `#11`'s reserved top slot).
- **Append-Only Contract:**
  - User notes (`TimelineEntry` with `kind: "note"`) are added via `addTimelineNote(graph, entityId, text, ctx)` and are **not** editable or deletable after commit in Phase 1 (requiring zero `src/domain/` API extensions).
  - **Fast Mistake Recovery:** Clicking **`[Undo]`** in `RefinementBar` immediately after posting removes the note **and restores the undone text right back into the focused composer** so typos can be corrected in 1 second without retyping.
  - **Calm Permanence Cue:** Directly beneath the composer sits a muted 1-line helper: *"Notes lock after Undo — post a follow-up note to correct later."* (on `Contact` Detail: *"Posts a direct note on `<Contact Name>`. Notes lock after Undo — post a follow-up note to correct later."*).
  - System events (`kind: "system"`) are immutable audit milestones generated exclusively by `src/domain/`.

### 5.2 Quick Note Composer Ergonomics & Draft Preservation
- **Layout:** Compact single-row auto-growing `<textarea>` (grows cleanly up to 4 lines, then scrolls) paired with a **`Post`** primary button (`min-width: 44px; min-height: 44px` on mobile; disabled whenever `text.trim().length === 0`).
- **Context-Aware Placeholder Copy:**
  - `Contact`: *"Log a call, quote, message, or note for `<Contact Name>`…"*
  - `Gate`: *"Log an approval update, ticket reply, or status check…"*
  - `Task` / `Deliverable` / `Space` / `Bundle`: *"Add an update, measurement note, or comment…"*
- **Keyboard Semantics:**
  - Desktop (`>= 768px`): `Cmd+Enter` or `Ctrl+Enter` submits; plain `Enter` inserts a newline; `Escape` blurs the composer without closing the drawer (second `Escape` closes drawer).
  - Mobile (`< 768px`): `Enter` inserts a newline; explicit **`Post`** button submits (avoiding accidental sends on mobile keyboards).
- **Multi-Tab Draft Preservation & Drawer Close Guard (`#11` §5.1 & `#12` §4.3):** Draft text is keyed in React state by `entityId` (preserving unsubmitted text across `SNAPSHOT_UPDATED` syncs and while jumping to a linked entity via drawer back-stack and returning via `← Back to <Entity>`). When the composer has non-empty unsubmitted text, it participates in `EntityInspectionDrawer`'s shared dirty-draft close confirmation (`#11` §5.1 & `#12` §4.3: confirming *"Discard unsaved changes?"* on `×` Close, second `Escape`, or empty `#/graph` `Map` canvas click). If the inspected entity is deleted in another tab, the drawer closes/pops cleanly per `#10` §2.2 (with read-only copyable recovery if the composer was dirty, matching `#11` §5.1).
- **Error Handling:** Rejects whitespace-only input before submit; surfaces any `DomainError` inline below the composer without clearing the typed text.

### 5.3 Deterministic Ordering, Pagination, Filter & Event Formatting

#### Ordering, Pagination & `All` / `Notes only` Filter
- For non-`Contact` entities: filters `graph.timeline` to `entry.entity_id === entityId` and orders strictly per `docs/specs/domain-engine.md` §3.3 — **descending by `Date.parse(entry.created_at)`**, tie-breaking by **reverse `graph.timeline` insertion index** (so companion user notes posted at the same `ctx.now` as a system event always appear directly above the system event).
- For `Contact` entities: delegates ordering and aggregation strictly to `getContactAggregatedTimeline(graph, contactId, mode)`.
- **Dense Timeline Pagination:** Displays the newest **20** visible entries initially. When more entries exist, renders a **`Show older updates (N more)`** button loading **+20** entries per tap (resetting page size cleanly when switching entities or filters).
- **Universal `Notes only` Filter:** Whenever the current list contains both `note` and `system` entries (on **all 6 entities**, including `Contact` Detail's `All Linked Activity`!), displays a lightweight pill toggle **`All`** *(default)* \| **`Notes only`** so homeowners can skim pure vendor quotes and call notes without system-event clutter.

#### Deterministic Formatting for All 7 `SystemTimelineEvent` Types (`src/ui/timeline/timelineFormatting.ts`)
Pure formatter `formatTimelineEntry(entry, graph, nowIso)` maps every `SystemTimelineEvent` into clear plain English and optional interactive live entity chips (checking `getEntity(graph, id)` so deleted audit-snapshot IDs gracefully render their preserved title snapshot with a subtle `(deleted)` tag — never crashing or showing dead links):

| `event.type` | Plain-English Rendered Copy | Interactive Entity Chips (When Still Live) |
| :--- | :--- | :--- |
| `status_changed` | `Status changed from <From Label> to <To Label>` (e.g., `To Do` → `In Progress`, `Planned` → `Paused (Deferred)`, `Done` → `To Do`) | None |
| `ball_in_court_flipped` | `Turn changed from <From Turn> to <To Turn>` (using `My Turn`, `Waiting on External`, `Passive / Date-Driven`) | None |
| `gate_unlocked` | `early_unlock: false` → `Gate unlocked`<br>`early_unlock: true` → `Gate unlocked early (before scheduled unlock date)` | None |
| `prerequisite_canceled` | `Prerequisite "<prerequisite_title>" was canceled — verify whether scope or dependencies changed` | Clickable chip for `prerequisite_id` if still in `graph`; otherwise plain `"<prerequisite_title> (deleted)"` |
| `auto_reopened` | `Automatically reopened from <From Label> to <To Label> because "<triggered_by_title>" was reopened` | Clickable chip for `triggered_by_id` if still in `graph`; otherwise plain `"<triggered_by_title> (deleted)"` |
| `discovery_expanded` | `Expanded discovery into <N> follow-up item(s)` | Up to **3** clickable chips for still-existing IDs in `spawned_ids`, followed by `+<K> more` (expandable inline to show all) and muted `(<M> deleted)` if any spawned IDs were later deleted |
| `bulk_wired_gate` | `Linked gate "<gate_title>" across "<bundle_title>"` | Clickable chips for `gate_id` and `bundle_id` where still present in `graph` |

#### Deterministic Timestamp Formatting (`src/ui/timeline/timelineFormatting.ts`)
Computed purely via `formatTimelineTimestamp(createdAtIso, nowIso, timezoneOffsetMinutes = 0)` using injectable `nowIso = clock()` and injectable `timezoneOffsetMinutes` (defaulting to `0` / UTC in pure unit tests, and passed from the runtime UI boundary via `new Date().getTimezoneOffset()`) with fixed English month abbreviations `Jan`–`Dec` for zero locale or CI timezone drift:
- `< 1 minute` (including future clock skew `<= 0`): `Just now`
- `< 60 minutes`: `<M>m ago`
- Same calendar day (`< 24h` and same shifted calendar date): `Today · HH:MM`
- Previous calendar day: `Yesterday · HH:MM`
- Same year: `<Mon D> · HH:MM`
- Different year: `<Mon D, YYYY> · HH:MM`
- Every timestamp renders inside `<time dateTime={entry.created_at} title={entry.created_at}>` for full precision and accessibility.

### 5.4 `Contact` Aggregated Timeline (`All Linked Activity` vs `Direct Notes Only`)
- Backed strictly by `getContactAggregatedTimeline(graph, contactId, mode)` (`docs/specs/domain-engine.md` §5.6), which includes direct `Contact` entries plus entries from directly `HAS_CONTACT`-linked `Task`s, `Gate`s, and non-`rejected` `Bundle`s (never pulling in read-only `Bundle`-inherited tasks).
- **Controls Above Timeline List:**
  1. Scope toggle (`role="tablist"`): **`All Linked Activity`** *(default)* \| **`Direct Notes Only`**.
  2. Type filter pill (shown whenever system events are present in the active scope): **`All`** *(default)* \| **`Notes only`** (making vendor quote scanning instant across linked tasks, gates, and bundles!).
  3. **Mode-Specific Scope Caption (aligned verbatim with `#11` §5.4, visually distinct from the composer caption):**
     - Under **`All Linked Activity`**: *"Directly linked items only — open any `via <Bundle>` task for its own history, or tap **Pin to contact** to include its updates here."*
     - Under **`Direct Notes Only`**: *"Notes saved directly on `<Contact>` only."*
- **Source Attribution:** Every entry with `is_direct === false` displays a compact clickable source chip at the top of the entry card (e.g., **`Task · Request Glazing Quotes`**, **`Gate · Bath 1 Plan`**, **`Bundle · Glazing Combo`**) that pushes `source_entity_id` onto the `EntityInspectionDrawer` back-stack. Direct entries (`is_direct === true`) display a subtle **`Direct note`** tag.
- **Empty States:**
  - `All Linked Activity` empty: *"No updates yet — log a call, quote, or note above."*
  - `Direct Notes Only` empty while `All Linked Activity` has `N > 0` items: *"No direct notes on `<Contact Name>` yet."* + 1-tap button **`View N updates from linked items`** (switches toggle to `All Linked Activity`).
  - `Notes only` empty while system events exist: *"No written notes yet — switch to `All` to see N status updates."*

---

## 6. Guided `discovery` Expansion (`DiscoveryExpansionDrawer`)

Implements `docs/ux-views.md` §6.3 directly on top of `expandDiscoveryTask(graph, input, ctx, today)` (`docs/specs/domain-engine.md` §7.6.1), preventing the `PARENT_OF` anti-pattern (`docs/domain-model.md` §6.2) while making multi-step breakdown fast and cycle-safe.

### 6.1 Eligibility & Entry Points
- **Eligible Entities:** Any `Task` where `task.execution_type === "discovery"` AND `task.status !== "canceled"`.
  - **Includes already-`done` discovery tasks** (per `domain-engine.md` §7.6.1: homeowners frequently add follow-up work after finishing research).
  - **Excluded:** Non-`discovery` tasks and `canceled` tasks (trigger is hidden).
- **Entry Points:**
  1. Primary / prominent **`Expand into Follow-up Work`** button in `EntityInspectionDrawer` for eligible `discovery` tasks.
  2. Quick action / overflow affordance on `discovery` task rows in `Focus → Do Now` (when `execution_type === "discovery"`).

### 6.2 Presentation, Context Header & `FULFILLS` Anti-Pattern Recovery
- **Responsive Presentation:** Full-height Layer 4 bottom sheet on mobile (`< 768px`, `max-height: 94dvh`, sticky footer with close-out toggle + **`Save Follow-up Work`** button); wide centered modal on desktop (`>= 768px`, `max-width: 720px`, `max-height: 88vh`).
- **Context Header:**
  - Displays the `discovery` task's title, computed priority badge (`effective_priority`), inherited `Space` chips, inherited `Bundle` chips, and a concise summary of existing downstream `Deliverable`s (`Existing Deliverable --DEPENDS_ON--> discovery task`) when present.
  - **Reserved Phase 2 Slot (`#17`):** Includes an optional right-aligned header slot (`aiAssistSlot`) for the future AI *"Suggest steps"* button (renders nothing in Phase 1).
- **Recovery Callout for Legacy `discovery --FULFILLS--> Deliverable`:**
  - Shared component also shown directly inside `EntityInspectionDrawer` (§4.1) so users never have to hunt for it.
  - If the `discovery` task currently has ≥ 1 `FULFILLS` edge to an existing `Deliverable` `D` (`graph.edges.fulfills`), displays a calm informational notice:
    > *"`<Discovery Title>` is currently linked as a delivery step for `<D>` instead of a prerequisite. Switching to a prerequisite link lets research finish independently and allows newly added tasks or deliverables to hold `<D>` cleanly."*
  - Offers a 1-tap **`Switch to Prerequisite Link`** button for each such `D`, pre-checked via `checkCandidateEdge` on a simulated graph with `(discoveryId, D)` removed from `fulfills`:
    - When cycle-free: commits `removeFulfills(g, discoveryId, D)` + `addDependency(g, D, discoveryId)` atomically, displays **`Switched to prerequisite for "<D>"` · `[Undo]`** in the drawer's **top inline banner** (Layer 4, never hidden behind the modal), and immediately unlocks the `Hold "<D>"` toggle (§6.3)!
    - When a separate cycle prevents conversion: disables **`Switch to Prerequisite Link`**, renders `CycleErrorBanner` inline explaining why, and offers a safe 1-tap fallback **`Unlink from <D>`** (`removeFulfills(g, discoveryId, D)` + `[Undo]`) so the user is never deadlocked.

### 6.3 Dynamic 1-to-N Follow-Up Row Builder (`DiscoveryDraftRow`)

```ts
export interface DiscoveryDraftRow {
  readonly tempKey: string;                              // deterministic unique key ("row_1", "row_2", ...)
  readonly kind: "task" | "deliverable";
  readonly title: string;
  readonly description: string;                          // exposed inside "+ More options (N)" on mobile / "+ More options" on desktop
  readonly priority: Priority;                           // defaults to discovery's effective_priority (fallback "P2")
  readonly executionType: ExecutionType | null;          // Task only; defaults to null (TBD)
  readonly ballInCourt: TaskBallInCourt;                 // Task only; defaults to "me"
  readonly followUpDate: IsoDate | null;                 // Task only; Check-In Date control
  readonly spaceIds: readonly EntityId[];                // defaults to discovery's direct IN_SPACE IDs
  readonly bundleIds: readonly EntityId[];               // defaults to discovery's direct IN_BUNDLE IDs
  readonly contactIds: readonly EntityId[];              // Task only; existing Contact IDs
  readonly pendingContactTempIds: readonly string[];     // Task only; inline + New Contact drafts
  readonly fulfillsTargetIds: readonly EntityId[];       // Task only; existing Deliverable IDs (FULFILLS)
  readonly fulfillsTempKeys: readonly string[];          // Task only; kind === "deliverable" rows in this drawer (FULFILLS)
  readonly prerequisiteForDeliverableIds: readonly EntityId[]; // Task only; existing Deliverable IDs wired via post-expansion addDependency(D, spawnedTaskId)
  readonly dependsOnTempKeys: readonly string[];         // acyclic references to other rows in this drawer
  readonly dependsOnTargetIds: readonly EntityId[];      // optional existing blockers
  readonly wireExistingDependentDeliverableIds: readonly EntityId[]; // Deliverable only; eligible active downstream Ds
}
```

#### Initialization & Row Controls
- Opens with **1 empty `Task` row** (`tempKey: "row_1"`, Title input auto-focused).
- Bottom toolbar offers **`+ Add Task`** and **`+ Add Deliverable`** buttons (touch targets `>= 44px`).
- **Mobile Keyboard-Safe Progressive Disclosure (`< 768px`):** To keep multi-row entry calm on 360px phones (matching Quick Capture §3.1), each row displays its **Title** + **Core Chips** immediately and collapses secondary chips behind a consistent **`+ More options`** toggle (badged **`More options (N)`** counting non-default collapsed values; **auto-expands immediately** if any collapsed field triggers a validation error or cycle diagnostic so errors are never hidden):
  - **Mobile Core Chips (`Task` row):** `Type`, `Delivers`, and `After #<prev>` (when `rowIndex > 0`, else `After…`). Collapsed under `+ More options (N)`: `Priority`, `Turn`, `Check-In Date`, `Contact`, `Space`, `Bundle`, and `Notes` (`description`) — automatically promoting `Check-In Date` beside `Turn` when `Turn = Waiting on External`.
  - **Mobile Core Chips (`Deliverable` row):** `Priority`, `Hold "<D>"` toggle(s) (when eligible). Collapsed under `+ More options (N)`: `After…`, `Space`, `Bundle`, and `Notes` (`description`).
  - **Desktop (`>= 768px`):** Shows row chips directly, keeping `Notes` (`description`) and `My Turn` `Check-In Date` under a compact `+ More options` disclosure.
- Every row card displays:
  1. **Row Header:** Step badge (`#1`, `#2`, …), compact type switcher (**`Task`** \| **`Deliverable`**), read-only wiring pill **`Follows: <Discovery Title>`** (explicitly reinforcing `DEPENDS_ON`, never `PARENT_OF`), and a **`Remove`** (`×`) button (when only 1 row exists, clicking `Remove` resets the row cleanly to blank).
  2. **Title Input** *(required, trimmed non-empty; inline error shown only after blur/submit attempt)*.
  3. **Row Controls** (entity-adaptive, respecting mobile `+ More options (N)` disclosure above):
     - **`Task` row:**
       - `Type` (`TBD` default + 6 `execution_type`s)
       - `Priority` (defaults to `discovery`'s `effective_priority`)
       - `Turn` (`My Turn` / `Waiting on External`)
       - `Check-In Date` (`+2d` / `+1w` / date picker / `Clear`, promoted beside `Turn` when `Waiting on External`, and accessible under `+ More options (N)` when `My Turn`)
       - `Contact` (existing contacts + inline **`+ New Contact`**, using the same atomic staged-contact & tap-to-edit pattern from §3.4)
       - **`Delivers`** (`FULFILLS` picker listing: (a) **New Deliverables in this drawer** at the top with a `New` pill [`fulfillsTempKeys`], (b) existing **active** (`planned | in_progress | deferred`) `Deliverable`s with related downstream deliverables pinned first [`fulfillsTargetIds`], and (c) existing **`done`** `Deliverable`s inside a collapsed muted *"Already completed"* section, dimmed via `checkCandidateEdge` with `Already completed — reopen first to attach new work`; `canceled` deliverables are omitted).
         - **In-Drawer `Discovery`/`Outreach` `Delivers` Modeling Hint:** When a `Task` row has `executionType ∈ {"discovery", "outreach"}` and targets one or more deliverables in `Delivers`, displays a calm non-blocking suggestion with 1-tap **`Switch to Prerequisite`** (per linked deliverable, pre-checked via `checkCandidateEdge` on `previewGraph` with that row's `(rowPreviewId, D)` `FULFILLS` edge removed first—matching §6.2—so the outgoing `FULFILLS` edge never triggers a spurious self-loop, while genuine cycle-forming conversions disable with `CycleErrorBanner`) and **`Keep as delivery step`**:
           - For a **newly drafted `Deliverable` row `D_new`** (`fulfillsTempKeys`): removes `D_new.tempKey` from `taskRow.fulfillsTempKeys` and adds `taskRow.tempKey` to `D_new.dependsOnTempKeys` (so `expandDiscoveryTask` wires `D_new --DEPENDS_ON--> NewTask` natively).
           - For an **existing `Deliverable` `D`** (`fulfillsTargetIds`): removes `D` from `taskRow.fulfillsTargetIds` and adds `D` to `taskRow.prerequisiteForDeliverableIds`, rendering a removable **`Prerequisite for: <D.title>`** chip on the row (wired atomically via post-`expandDiscoveryTask` `addDependency(g, D, spawnedTaskId)` inside the same single commit batch, §6.5).
       - **`After…`** (`dependsOnTempKeys` + optional existing `dependsOnTargetIds`): when `rowIndex > 0`, displays a **1-tap `"After #<prev>"` shortcut chip** (`toggle dependsOnTempKeys` on the immediately preceding row) alongside a **`More dependencies…`** picker for arbitrary acyclic intra-batch or existing dependencies.
       - Inherited `Space` & `Bundle` chips (removable/editable per row) + `Notes` (`description`) inside `+ More options (N)`.
     - **`Deliverable` row:**
       - `Priority` (defaults to `discovery`'s `effective_priority`)
       - **`After…`** (1-tap `"After #<prev>"` when `rowIndex > 0` + multi-select picker)
       - Inherited `Space` & `Bundle` chips (removable/editable per row) + `Notes` (`description`) inside `+ More options (N)`.
       - **Eligibility-Guarded, Cycle-Checked Prerequisite Wiring Toggles (`Hold "<D>"`):**
         - Evaluates every existing `Deliverable` `D` where `D --DEPENDS_ON--> discoveryId` exists AND `discoveryId --FULFILLS--> D` does **not** exist (matching `domain-engine.md` §7.6.1):
           - **`canceled` deliverables:** strictly omitted.
           - **`done` deliverables** (e.g., when expanding an already-`done` discovery task): rendered dimmed & disabled with inline label **`<D.title> — Already completed`**.
           - **Active (`planned | in_progress | deferred`) deliverables:** renders a clear 1-tap toggle **`Hold "<D.title>" until this deliverable is done`** (wires `D --DEPENDS_ON--> New Deliverable`).
             - Defaults to **unchecked** (explicit opt-in so optional or side discoveries never unexpectedly block existing plans), with a calm 1-line helper: *"Off by default so side ideas don't block your plan. Turn on if `<D.title>` can't finish without this."*
             - **Proactive Cycle Guard:** Evaluates `checkCandidateEdge(previewGraph, { type: "depends_on", from_id: D, to_id: deliverablePreviewId })` against the single-pass materialized `previewGraph` (§6.4). If toggling `D` ON would violate $G_{\text{prec}}$ (e.g., this new deliverable waits on a task that fulfills `D`), disables the toggle with **`Would create loop — tap for details`** expanding `CycleErrorBanner` inline (using `labelOverrides` so synthetic preview IDs never appear)!
             - **Inherited-Block Awareness Cue:** Whenever `Hold "<D.title>"` is checked AND ≥ 1 existing or drafted `Task` in this drawer has `FULFILLS → D` (for example, `Buy Sealant` and `Apply Sealant` delivering `Skylight Glass`), renders a calm non-blocking info pill directly under the toggle: *"Also holds `<Task A>`, `<Task B>` until this deliverable is done (delivery steps inherit `<D.title>`'s blockers)."*
- **Row Cleanup on Type Switch / Row Deletion:**
  - Switching a `Deliverable` row to `Task` (or deleting a `Deliverable` row) automatically strips its `tempKey` from any other row's `fulfillsTempKeys` and `dependsOnTempKeys`. Switching a `Task` row to `Deliverable` clears `prerequisiteForDeliverableIds`, `fulfillsTargetIds`, `fulfillsTempKeys`, `contactIds`, and `pendingContactTempIds`.

### 6.4 Single-Pass Materialized Preview Graph & Proactive Intra-Batch Dimming
Because drawer rows can reference each other in any order (`depends_on_temp_keys` and `fulfills_temp_keys` can point forward or backward as long as $G_{\text{prec}}$ stays acyclic), `DiscoveryExpansionDrawer` builds a pure, collision-free **materialized `previewGraph`** **once per draft state** (never running `O(N)` full-batch dry-runs per picker candidate):
1. Assign each draft row `i` (`1..N`) a deterministic collision-free preview `EntityId` (e.g., `__preview_row_1`, `__preview_row_2`, …, suffixed if any ID collides with `graph`), and populate `labelOverrides[previewId] = row.title.trim() || "Step #<i> (Untitled)"`.
2. Materialize the structural draft batch in memory via `expandDiscoveryTask(graph, previewInput, previewCtx, today)` with `mark_discovery_done: false`, omitting non-structural fields (`description`, `follow_up_date`, `contact_ids`, `space_ids`, `bundle_ids`) so unrelated field validation errors never abort structural cycle checks, then apply any staged `prerequisiteForDeliverableIds` via `addDependency(previewGraph, D, previewTaskId)`.
3. Evaluate every candidate in **`After…`** (`{ type: "depends_on", from_id: rowPreviewId, to_id: candidateId }`), **`Delivers`** (`{ type: "fulfills", task_id: rowPreviewId, deliverable_id: candidateId }`), **`Prerequisite for`** (`{ type: "depends_on", from_id: deliverableId, to_id: rowPreviewId }`), and **`Hold "<D>"`** (`{ type: "depends_on", from_id: D, to_id: deliverablePreviewId }`) directly via **`checkCandidateEdge(previewGraph, candidateEdge)`**:
   - Yields genuine `CandidateEdgeCheck` results carrying direction-invariant `check.precedence_pair` and full `check.cycle` (`CycleDiagnostic`), feeding straight into `PrecedenceCandidatePicker` (§7.1) and `CycleErrorBanner` (§7.2) with `labelOverrides`!
   - Any candidate row or existing entity that would trigger `G_PREC_CYCLE`, `SELF_REFERENCE`, or `CONTAINMENT_INCONSISTENCY` is **proactively dimmed** with exact direction-accurate copy and tap-to-explain inline `CycleErrorBanner`.

### 6.5 Atomic Close-Out Guard (`mark_discovery_done`), Commit & Multi-Tab Rescue

Footer section (pinned at the bottom of the drawer):
1. **Close-Out Checkbox — `Mark "<Discovery Title>" Done on save`:**
   - **Normal eligible state** (`status ∈ {"todo", "in_progress", "deferred"}`, `unresolved_child_count === 0`, `is_blocked === false`): **checked by default** whenever ≥ 1 row has a non-empty title (freely uncheckable if research is still ongoing).
   - **Already `done` state** (`status === "done"`): checkbox is **hidden** and replaced by a calm note (*"`<Discovery Title>` is already Done — new items will link as follow-ups"*); commits with `mark_discovery_done: false`.
   - **Blocked or containment-locked state** (`is_blocked === true` OR `unresolved_child_count > 0`): checkbox is **unchecked and disabled** with a visible inline explanation listing **all** active reasons simultaneously (never truncating when both apply or multiple blockers exist):
     - Subtasks only: *"Can't mark Done yet — `<N>` subtask(s) are still open. You can still save follow-up items now."*
     - Blockers only: *"Can't mark Done yet — blocked by `<Blocker 1>`"` (or `"blocked by `<Blocker 1>` and `<K>` more"` when multiple blockers exist). *"You can still save follow-up items now."*
     - Both simultaneously: *"Can't mark Done yet — `<N>` subtask(s) are still open and blocked by `<Blocker 1>` (+`<K>` more). You can still save follow-up items now."*
     - Commits with `mark_discovery_done: false`.
2. **Primary Action Button:**
   - **`Save <N> Item(s) & Mark Done`** (when close-out checked) or **`Save <N> Follow-up Item(s)`** (when unchecked/disabled).
   - Disabled if zero rows have a non-empty trimmed title (if the user added blank extra rows alongside valid rows, highlights the blank row(s) with an inline validation error rather than silently dropping them).
3. **Atomic Execution:**
   - Executes strictly in memory: (a) staged inline `createContact` calls, (b) `expandDiscoveryTask(graph, input, ctx, today)` producing `spawned_ids_by_temp_key`, and (c) for each `Task` row with `prerequisiteForDeliverableIds`, `addDependency(nextGraph, deliverableId, spawned_ids_by_temp_key[row.tempKey])`. Commits the final resulting `CasaOpsGraph` **once** via `commitGraphMutation`.
   - On `err(domainError)`: keeps drawer open with all drafts intact and renders a clear top error banner (`CycleErrorBanner` for `G_PREC_CYCLE`, or tailored plain-English message for `CONTAINMENT_INCONSISTENCY`, `UNRESOLVED_CHILDREN`, `BLOCKED_BY_DEPENDENCY`, or `INVALID_DISCOVERY_EXPANSION`).
   - On `ok(output)`: closes `DiscoveryExpansionDrawer` and triggers `RefinementBar` (§4.2) with **`[Undo]`** plus any `output.transition_signals` follow-up promotions.
4. **Dirty-Draft Protection, Eligibility Reconciliation & Multi-Tab Sync Rescue:**
   - Uses the same unified dirty-draft confirmation guard as Quick Capture (§3.1, including staged inline contacts).
   - **Continuous `Hold` Eligibility & Reference Reconciliation (In-Drawer `[Undo]` & `SNAPSHOT_UPDATED`):** On **every** `graph` update while `DiscoveryExpansionDrawer` is open (whether from clicking **`[Undo]`** on Layer 4's `Switch to Prerequisite Link` banner or from an external tab's `SNAPSHOT_UPDATED`):
     1. Recomputes the set of active (`planned | in_progress | deferred`) `Deliverable`s where `D --DEPENDS_ON--> discoveryId` exists and `discoveryId --FULFILLS--> D` does **not** exist, and **immediately strips any newly ineligible IDs from every row's `wireExistingDependentDeliverableIds`** so a hidden/ineligible `Hold` selection can never remain stuck and fail submission!
     2. Strips any externally deleted entity IDs from `spaceIds`, `bundleIds`, `contactIds`, `fulfillsTargetIds`, `prerequisiteForDeliverableIds`, and `dependsOnTargetIds` (plus strips `canceled` targets from `fulfillsTargetIds`).
     3. When caused by external `SNAPSHOT_UPDATED`, marks each affected row with a subtle warning pill and displays an **item- and row-specific top banner** naming which item(s) and which step(s) changed (e.g., *"Updated in another tab: `Skylight Glass` is no longer eligible for Hold on Step #1; Blocker `Confirm Permit` detached from Step #2 (`Apply Sealant`) — review before saving"*). When caused by the user's own in-drawer `[Undo]` of `Switch to Prerequisite Link`, updates silently alongside the restored repair banner.
   - **Standalone Draft Rescue (Discovery Task Deleted or Canceled in Another Tab):** If `discoveryId` disappears from `graph.tasks` or transitions to `status === "canceled"` in another tab while ≥ 1 row has typed content:
     - Disables the normal `expandDiscoveryTask` submit button (never silently dropping user work!) and displays a calm recovery banner at the top of the drawer:
       > *"`<Discovery Title>` was deleted (or canceled) in another tab. Your drafted steps are still safe."*
     - Offers **`Save N Step(s) as Standalone Items`** and **`Discard`**.
     - Clicking **`Save N Step(s) as Standalone Items`** executes a pure atomic in-memory batch using existing `src/domain/` mutations (`createContact` for staged contacts → `createDeliverable` / `createTask` for each valid row → `addInSpace`, `addInBundle`, `addHasContact`, `addFulfills` for existing & newly created deliverables, and `addDependency` for intra-batch `dependsOnTempKeys`, surviving `dependsOnTargetIds`, and surviving `prerequisiteForDeliverableIds`, skipping the deleted/canceled discovery task link and `wire_existing_dependent_deliverable_ids`) and commits once via `commitGraphMutation` with `[Undo]`!

---

## 7. Shared Proactive $G_{\text{prec}}$ Cycle Prevention & Diagnostics (`src/ui/precedence/`)

Implements `docs/ux-views.md` §6.5 as reusable UI primitives consumed by Quick Capture (§3), Discovery Expansion (§6), and `#11`'s Entity Detail relationship pickers (`docs/specs/entity-explorer-ui.md` §5.2 — unifying loop dimming across `#11` and `#13` on direction-invariant `precedence_pair` while preserving `#11`'s `Current parent` label on `Part of` and UI-only `discovery` parent dimming).

### 7.1 `PrecedenceCandidatePicker` (Direction-Accurate Dimming via `precedence_pair`)

```ts
export interface PrecedenceCandidateOption {
  readonly id: EntityId;
  readonly entityType: "space" | "gate" | "deliverable" | "task"; // "space" for #11 Part of parent picker
  readonly title: string;
  readonly statusLabel: string;
  readonly check: CandidateEdgeCheck;
  readonly isSelected: boolean;
}
```

- **Never silently hides blocked candidates:** Candidates where `check.allowed === false` remain visible in the searchable list, visually muted with a lock/loop icon and a **direction-invariant** plain-English subtitle derived strictly from `check.precedence_pair` (for `G_PREC_CYCLE`) and the edge endpoints (for `FOREST_CYCLE`)—never relying on `direction_hint` alone (which is subject-relative and inverts on `Blocked By`!):

| `check.code` | Condition (relative to `candidateId`) | Exact Plain-Language Subtitle on Dimmed Option |
| :--- | :--- | :--- |
| `G_PREC_CYCLE` | `check.precedence_pair?.earlier_id === candidateId` | `Would create loop — already blocks this item` |
| `G_PREC_CYCLE` | `check.precedence_pair?.later_id === candidateId` | `Would create loop — waits on this item` |
| `FOREST_CYCLE` | `parent_of(child, parent)` where `candidateId === parent_id` (picking parent) | `Would create loop — already under this item` |
| `FOREST_CYCLE` | `parent_of(child, parent)` where `candidateId === child_id` (picking child) | `Would create loop — already contains this item` |
| `CONTAINMENT_INCONSISTENCY` | `target_already_resolved` | `Already completed — reopen first to attach new work` |
| `DUPLICATE_EDGE` | `duplicate` | `Already linked` *(or `Current parent` on `Part of` pickers per `#11` §5.2)* |
| `SELF_REFERENCE` | `self_reference` | *(Omitted from picker list for own entity)* |

- **Tap-to-Explain Contract (`ux-views.md` §6.5):** Clicking or pressing `Enter`/`Space` on a dimmed candidate does **not** select it; instead it expands an inline explanation panel directly beneath that candidate rendering `CycleErrorBanner` (when `check.cycle` is present) or the plain-English containment/forest explanation. Screen readers receive `aria-disabled="true"` paired with an expandable explanation trigger (`aria-expanded`).
- **Multi-Select Staged Selection & Explicit Confirmation (`ux-views.md` §5.2):**
  - When `multiSelect === false` (default): single-select remains immediate tap-to-select without a footer or dirty guard.
  - When `multiSelect === true`:
    1. Tapping an allowed candidate (or pressing `Enter` in the search input) toggles its local staged selection state without invoking parent mutations yet.
    2. A sticky footer at the bottom of the `--z-picker` sheet renders a secondary **`Cancel`** button and a primary confirm button showing the pending count (e.g., **`Link 2 items`**, **`Remove 1 item`**, or **`Apply 2 changes`**; disabled **`Link items`** when 0 pending changes exist), each `>= 44px` tall with `onPointerDown` `preventDefault()` preserved on candidate rows.
    3. Clicking **`Cancel`**, header **`×`**, backdrop scrim, or pressing **`Escape`** closes immediately when 0 pending changes are staged, and opens a Layer 5 inline dirty-close confirmation prompt (`role="alertdialog"`: **`Link N items?`** / **`Discard`** / **`Keep selecting`**) when `>= 1` pending change is staged—never silently saving and never silently discarding.
    4. Precedence pickers may supply an optional live blocking impact preview string (e.g., *"Will block N items"*) rendered above the footer buttons before confirmation.
- **Resolved Candidate Grouping:** In `Blocked By` and `Delivers` pickers, active unresolved items appear first (sorted by type/title) with a collapsed muted **`Show already completed items (N)`** section at the bottom to keep mobile lists calm while still explaining why completed items cannot take new delivery steps.

### 7.2 `CycleErrorBanner` (Human-Readable Closed-Cycle Chain & Hint)

Pure formatter + accessible banner component (`role="alert"`) rendering any `CycleDiagnostic` (`docs/specs/domain-engine.md` §4.3):

```ts
export interface FormatCycleOptions {
  readonly graph: CasaOpsGraph;
  readonly labelOverrides?: Readonly<Record<EntityId, string>>; // e.g., __draft__ -> "This new task", row_1 -> "Step #1 (Untitled)"
}
```

1. **Headline:** *"Can't add this link — it would create a circular wait."*
2. **Closed-Loop Explanation:** Renders `cycle.steps` sequentially using `labelOverrides[id]` first, then live entity titles from `graph` (falling back to `"Untitled item"` if missing — never exposing raw synthetic keys) and plain-English relation phrases (zero raw enum keys):

| `CycleStep.relation` | Plain-English Connector Phrase |
| :--- | :--- |
| `depends_on` | `must finish before` |
| `inherited_blocking` | `blocks <via_path titles joined by " → ">, which holds back` |
| `fulfills` | `is a delivery step for` |
| `task_parent_of` | `is a subtask of` |
| `gate_parent_of` | `is a sub-gate of` |
| `advances` | `pushes` |

   *Synthetic Example Rendering (1-step `inherited_blocking` self-loop when `Shower Enclosure --DEPENDS_ON--> Request Glazing Quotes` and `Request Glazing Quotes --FULFILLS--> Shower Enclosure`):*
   > **Request Glazing Quotes** → *blocks Shower Enclosure, which holds back* → **Request Glazing Quotes**
3. **Actionable Modeling Hint (Mapped from `cycle.hint_code`):**
   - `use_depends_on_instead_of_fulfills`: *"Tip: Keep research or quoting as a prerequisite for the deliverable (`Prerequisite for` / listed under the deliverable's `Blocked By`), not as a delivery step (`Delivers`)."*
   - `use_depends_on_instead_of_parent_of`: *"Tip: Create follow-up execution as a separate task that waits on this one (`Blocked By`) instead of nesting it as a subtask."*
   - `existing_precedence_conflict`: *"Tip: Remove or reverse one of the existing links in this loop before connecting these items."*

---

## 8. Accessibility, Responsive Layout & Proposed Module Organization (`src/ui/`)

### 8.1 Accessibility & Touch-Target Contract
- `QuickCaptureDrawer`, `DiscoveryExpansionDrawer`, and Layer 5 picker sheets render with `role="dialog"`, `aria-modal="true"`, explicit `aria-labelledby`, focus trap, focus restoration on close, and layer-scoped `Escape` handling (respecting dirty-draft confirmation).
- Entity switcher tabs (`Task | Deliverable | Gate | Contact`) and `Contact` Timeline scope tabs (`All Linked Activity | Direct Notes Only`) use `role="tablist"` / `role="tab"` (`aria-selected`).
- All mobile interactive controls (`Save`, `Save & Add Another`, `+ More options`, chip toggles, `Post`, `+ Add Task`, `+ Add Deliverable`, `Turn` segments, `Expand into Follow-up Work`) enforce `min-height: 44px` (`--touch-target-min`).
- Inline validation errors and `CycleErrorBanner` use `role="alert"` and `aria-describedby` linked to the offending input where applicable.
- All colors consume semantic tokens from `src/ui/styles/tokens.css` (light + dark mode, WCAG AA contrast `>= 4.5:1`), never relying solely on color to communicate dimmed, blocked, or active states.

### 8.2 Proposed Module Organization (`src/ui/`)

```text
src/ui/
├── capture/
│   ├── types.ts                        # Extended CaptureContext, CaptureDraft, PendingContactDraft
│   ├── quickCaptureLogic.ts            # Pure draft state helpers, context inheritance, entity switching, preview graph, atomic commit pipeline
│   ├── QuickCaptureDrawer.tsx          # Responsive bottom sheet / modal, mobile "+ More options", 4-entity switcher, Save & Save & Add Another
│   ├── QuickCaptureDrawer.module.css
│   └── InlineNewContactForm.tsx        # Staged atomic "+ New Contact" subform (incl. optional Notes & tap-to-edit) with Layer 5 dirty guard
├── precedence/
│   ├── cycleFormatting.ts              # Pure CycleDiagnostic (labelOverrides) & precedence_pair plain-English formatters
│   ├── CycleErrorBanner.tsx            # Accessible closed-loop chain & modeling hint banner
│   ├── PrecedenceCandidatePicker.tsx   # Searchable picker with checkCandidateEdge proactive dimming & tap-to-explain
│   └── PrecedencePicker.module.css
├── timeline/
│   ├── timelineFormatting.ts           # Pure deterministic formatting for all 7 SystemTimelineEvent types & relative timestamps
│   ├── ActivityTimelineSection.tsx     # Universal 6-entity append-only timeline, composer (with Undo text restore), pagination, All/Notes & Contact toggle
│   └── ActivityTimelineSection.module.css
├── discovery/
│   ├── discoveryExpansionLogic.ts      # Pure DiscoveryDraftRow state, intra-batch dry-run cycle checks, FULFILLS recovery, standalone rescue, atomic submit
│   ├── DiscoveryExpansionDrawer.tsx    # Single-screen guided expansion drawer with context header, 1-to-N builder, Hold checks & close-out guard
│   ├── DiscoveryFulfillsRepairBanner.tsx # Shared "Switch to Prerequisite Link" + CycleErrorBanner / Unlink banner (Detail & Expansion)
│   └── DiscoveryExpansionDrawer.module.css
├── overlays/
│   └── EntityInspectionDrawer.tsx      # Updated: mounts ActivityTimelineSection, Detail 1-tap operational controls, unlocked-Gate cleanup, discovery repair/guardrail
└── state/
    └── CasaOpsAppProvider.tsx          # Updated: replaces fallback modal with QuickCaptureDrawer, manages 5-layer stack, DiscoveryExpansionDrawer & #13 Undo payloads
```

---

## 9. Acceptance Criteria & TDD / RTL Test Matrix

Implementation under Issue `#13` must follow strict **Red → Green → Refactor** TDD using Vitest + React Testing Library (`@testing-library/react`, `@testing-library/user-event`), keeping `src/domain/` **100% unchanged** (`>= 90%` domain coverage) and achieving **`>= 80%` global statement, branch, function, and line coverage**, while passing `npm run check`, `npm run typecheck`, `npm run test:coverage`, and `VITE_BASE_PATH=/CasaOps/ npm run build`.

1. **AC-1 (`< 5s` Quick Capture Defaults, Mobile Progressive Disclosure & Context Inheritance):** Opening `+ Capture` (via FAB, desktop button, or `C` shortcut) focuses Title immediately with `Task`, `My Turn`, `P2 — Normal`, `TBD` defaults, and creates a `Task` with Title only in 1 save. On mobile (`< 768px`), collapses secondary chips behind `+ More options (N)` (auto-promoting `Check-In Date` + `+2d`/`+1w` shortcuts when `Turn = Waiting on External`). Verifies automatic removable context chips for `Space` (`IN_SPACE`), `Deliverable` (`FULFILLS`), `Gate` (`ADVANCES`), non-`discovery` `Task` (`PARENT_OF`), `Bundle` (`IN_BUNDLE` on `Task`/`Deliverable`, `HAS_CONTACT` with `role: "candidate"` on `Contact`, plain-English non-bundle guidance on `Gate`), `Contact` (`HAS_CONTACT`), and `Focus → Waiting` (`ball_in_court: "external"`).
2. **AC-2 (Non-Destructive 4-Entity Switcher & `Gate` Smart Calendar Default):** Switching across `Task | Deliverable | Gate | Contact` preserves typed Title/Name and compatible chips, parks incompatible chips (and staged inline contacts) without losing them if switched back, and never commits incompatible edges. On `Gate`, setting `Unlock Date` auto-switches `Turn` to `Passive / Date-Driven` (`none`) unless manually overridden, remains user-overridable, and restores default `Turn` if `Unlock Date` is cleared before manual override; `Priority` displays `Auto (matches blocked items, or P3)` when unset.
3. **AC-3 (`Save & Add Another` Exact Reset Contract, Unified Dirty-Draft Guard & Overlay Stacking):** Verifies `Save` closes Layer 4 and triggers Layer 3 `RefinementBar` (`Added "<Title>"` · `[Open]` · optional `[Open <Contact>]` · `[Undo]`). Verifies `Save & Add Another` commits atomically, displays Layer 4's top inline banner (`Saved "<Title>" · [Open] · optional [Open <Contact>] · [Undo]`), explicitly resets Title, Description, dates, `Blocked By`, manual `Turn`/`Priority`/`Type` overrides, manually added chips, and staged contacts, **preserves** the active tab and screen-inherited context chips/default `Turn`, and refocuses Title. Verifies unified dirty-draft confirmation across backdrop, `×`, `Escape`, `[Open]`, and `[Open <Contact>]` (citing unsaved staged contacts when present), Layer 3 `RefinementBar` pause while Layer 4 is open, and `EntityInspectionDrawer` bottom clearance.
4. **AC-4 (Inline `+ New Contact` Atomic Staging, Tap-to-Edit & Scoped Layer 5 Guard):** Creating a new contact via `+ New Contact` (including optional `Notes`) inside `Task`/`Gate` Quick Capture's Layer 5 Contact picker stages it without touching storage, supports tap-to-edit on the `New: <Name>` chip, scopes Layer 5 dirty-dismiss strictly to the subform without closing Quick Capture, discards cleanly on Quick Capture cancel (zero orphaned contacts), surfaces a non-blocking duplicate-name nudge, and commits `createContact` + `createTask`/`createGate` + `addHasContact` atomically in a single `storage.save()` that fully reverts on `[Undo]`.
5. **AC-5 (`FULFILLS` Modeling Guardrail & Quick Capture Proactive $G_{\text{prec}}$ Prevention):** Selecting `Discovery` or `Outreach` while `Delivers: <Deliverable>` is attached shows the non-blocking suggestion with 1-tap `Switch to Prerequisite` (converting to `Prerequisite for: <Deliverable>`, auto-cleaning self-contradictory `Blocked By`, and wiring `Deliverable --DEPENDS_ON--> New Task` on save). Combining `Delivers`/`Pushes`/`Part of`/`Prerequisite for` with `Blocked By` proactively dims cycle-forming candidates via `checkCandidateEdge` (`precedence_pair`) and renders `CycleErrorBanner` with plain-English draft labels (`labelOverrides`, zero raw `__draft__` IDs).
6. **AC-6 (1-Tap Operational Parity in Entity Detail, Unlocked `Gate` Cleanup, Dual `RefinementBar` Note Undo & `Contact` Detail):** Verifies 1-tap `Start` / `Back to To Do` / `Back to Planned` (`in_progress`, including when blocked), 2-way `Task` / 3-way `Gate` `Turn` switcher (`flipBallInCourt`: preserves `follow_up_date` on `Gate` `me ↔ none`, announces `"(check-in cleared)"` when `external → me/none` clears a date, triggers date-preset `RefinementBar` on `→ external`), editable `Check-In Date` in all `Turn` states, inline `Unlock Date` quick control (with bidirectional `Switch to Passive / Date-Driven` and `Switch to My Turn` nudges), early `Gate` unlock + persistent inline cleanup strictly for open `ADVANCES` tasks with **0 other still-`locked` `Gate`s** (`Mark Done` honoring `transitionStatus` guards + `[Undo]`, `Cancel` running `simulateCancellationImpact` and opening `CancelImpactDialog` on `>= 1` unresolved direct `DEPENDS_ON` dependent + `[Undo]`), inline Turn toggles on all unresolved `Task`s and `locked` `Gate`s inside `Contact` Detail (with `Take Turn` `none → me` preserving `follow_up_date`, non-teleporting `Moved to <Group>` hold badge, and explicit `[+ Note on "<Item>"]`), **`RefinementBar` inline `[+ Note]` dual session Undo** (`[Undo Note]` restoring `preNoteGraph` and reopening the focused input pre-filled with the undone text while keeping the flip/date refinement intact, alongside `[Undo Flip]` restoring `preTriggerGraph`, with both slots cleared on `SNAPSHOT_UPDATED`/`STORAGE_CLEARED`/import), and replacing `"Add subtask"` on `discovery` tasks with `Expand into Follow-up Work` + in-drawer `Switch to Prerequisite Link` repair (`CycleErrorBanner` + `Unlink` fallback).
7. **AC-7 (Universal Append-Only Activity Timeline, Composer Undo Restore & `Notes only` Filter):** Verifies `ActivityTimelineSection` renders and posts notes via `addTimelineNote` across all 6 entities, displays the append-only permanence cue, rejects whitespace-only text, supports `Cmd/Ctrl+Enter` on desktop, preserves unsubmitted drafts across `SNAPSHOT_UPDATED`, provides immediate `[Undo]` via `RefinementBar` that removes the note **and restores the undone text into the focused composer**, renders no edit/delete buttons, paginates beyond 20 entries (`Show older updates`), and supports `All` / `Notes only` filtering across all entities (including `Contact` Detail's `All Linked Activity`).
8. **AC-8 (All 7 `SystemTimelineEvent` Formatters, Timezone-Safe Timestamps, Deleted-Entity Resilience & `Contact` Aggregation):** Unit + component tests verify exact plain-English formatting, injectable `timezoneOffsetMinutes` deterministic timestamps (`Just now`, `Today · HH:MM`, `Yesterday · HH:MM`), and tie-break ordering (companion note above system event at same `created_at`) for all 7 `SystemTimelineEvent` types, clickable chips for live entities and graceful `(deleted)` fallback for deleted historical audit snapshots, and `Contact` Detail's `All Linked Activity` *(default, with clickable source chips, scope helper clarifying exclusion of bundle-only tasks, and excluding `rejected` bundles)* vs `Direct Notes Only` toggle (including empty-state switch buttons and direct-note composer caption).
9. **AC-9 (Guided `discovery` Expansion — Multi-Row Builder, Mobile Collapse, `FULFILLS` Targeting, `Switch to Prerequisite` & Materialized Preview Dimming):** Verifies `Expand into Follow-up Work` opens on eligible `discovery` tasks (including already-`done`, hidden on `canceled`/non-`discovery`), displays context header + inherited `Space`/`Bundle` chips + `Follows: <Discovery>` cue, supports adding/switching/removing `Task` and `Deliverable` rows with inherited `effective_priority` and mobile `< 768px` `+ More options (N)` progressive disclosure (auto-expanding on collapsed-field errors/cycles, counting non-default values, exposing `description` & `followUpDate`), links `Task` rows to existing active deliverables (with `done` dimmed in collapsed completed section and `canceled` omitted) and newly drafted `Deliverable`s (`fulfills_temp_keys`), supports `Switch to Prerequisite` on `Discovery`/`Outreach` rows (moving new deliverables to `D.dependsOnTempKeys` and existing deliverables to `prerequisiteForDeliverableIds` wired atomically via post-`expandDiscoveryTask` `addDependency`), materializes the draft batch **once** into a collision-free `previewGraph` mapped via `labelOverrides` and evaluates `After…`/`Delivers`/`Prerequisite for`/`Hold` via `checkCandidateEdge(previewGraph, candidateEdge)` (yielding genuine `precedence_pair` + `CycleDiagnostic`), and strips stale `tempKey` references cleanly when a `Deliverable` row is switched or deleted.
10. **AC-10 (Discovery Expansion — Dry-Run `Hold` Guards, Eligibility Reconciliation, `FULFILLS` Recovery, Multi-Reason Close-Out & Atomic `[Undo]`):** Verifies `Hold "<Existing Deliverable>"` defaults OFF with clear helper copy, excludes `canceled` targets, dims `done` targets, checks cycles via `checkCandidateEdge(previewGraph, { type: "depends_on", from_id: D, to_id: deliverablePreviewId })` (disabling + tap-to-explain `CycleErrorBanner`), warns when existing/drafted `FULFILLS` tasks inherit the hold, and **reconciles `wireExistingDependentDeliverableIds` on every `graph` update** (both in-drawer `[Undo]` of `Switch to Prerequisite Link` and external `SNAPSHOT_UPDATED` status/edge changes) so ineligible IDs never remain stuck. Verifies `Switch to Prerequisite Link` recovery inside Layer 4 renders confirmation + `[Undo]` in the drawer's top inline banner (with `CycleErrorBanner` + `Unlink` fallback on cycle-blocked links). Verifies `"Mark Done on save"` checks all simultaneous blockers/subtasks in its disabled inline reason, hides when already `done`, and commits atomically via `expandDiscoveryTask` (+ any `prerequisiteForDeliverableIds` `addDependency` edges) + `RefinementBar` promotions + full atomic `[Undo]`.
11. **AC-11 (Direction-Accurate `PrecedenceCandidatePicker` & `CycleErrorBanner`):** Verifies `PrecedenceCandidatePicker` derives `G_PREC_CYCLE` subtitles strictly from `check.precedence_pair` (specifically testing `Blocked By` `depends_on(subject, candidate)` yields `"Would create loop — waits on this item"`, NOT the inverted label!), distinguishes upward (`already contains this item`) vs downward (`already under this item`) `FOREST_CYCLE`, dims `CONTAINMENT_INCONSISTENCY` (`Already completed — reopen first`) and `DUPLICATE_EDGE` (`Already linked`), expands `CycleErrorBanner` on tap without selecting, and renders all 6 `PrecedenceRelation` connectors (including plain-English `blocks <via_path>, which holds back`), `labelOverrides`, and all 3 aligned `CycleHintCode` modeling tips.
12. **AC-12 (Multi-Tab Sync Resilience, Standalone Draft Rescue, Accessibility & Architecture Purity):** Verifies `SNAPSHOT_UPDATED` preserves open Quick Capture, Timeline composer, and Discovery Expansion drafts while displaying item- and row-specific detachment notices (including newly ineligible `Hold` deliverables); verifies deleting or canceling the target `discovery` task mid-expansion offers **`Save N Step(s) as Standalone Items`** committing atomically via existing `src/domain/` CRUD + edge mutations with `[Undo]`; verifies `role="dialog"`, focus trapping/restoration, `44×44px` mobile touch targets, zero raw enum slugs or synthetic IDs in UI copy, and zero changes to `src/domain/` or `src/storage/`.

---

## UI & Visual Invariants
- **Tokens & Themes:** Reuses canonical semantic tokens from `src/ui/styles/tokens.css` (`--color-surface-elevated`, `--color-surface`, `--color-surface-subtle`, `--color-border`, `--color-ink`, `--color-ink-muted`, `--color-accent`, `--color-accent-ink`, `--color-danger`, `--color-danger-bg`, `--color-danger-ink`, `--color-status-calendar-bg`, `--color-status-blocked-*`, `--color-backdrop`) with 100% light/dark parity and zero hardcoded literal colors.
- **Elevation & Fixed Chrome:** All Layer 5 multi-select pickers (`PrecedenceCandidatePicker`, `RelationshipPicker`, and `StagedOptionPickerSheet` for Contact/Space/Bundle) render in a `position: fixed` backdrop with `z-index: var(--z-picker)` (`100`) above `EntityInspectionDrawer` (`--z-drawer`), `RefinementBar` (`--z-toast`), `QuickCaptureDrawer`/`DiscoveryExpansionDrawer` (`--z-modal`), `AppShell.bottomNav` (`--z-bottom-nav`), and `AppShell.fab` (`--z-fab`). Sticky confirm footers stay pinned inside the bottom sheet with `env(safe-area-inset-bottom, 0px)` bottom clearance so they remain visible and unobstructed above mobile chrome and soft keyboards.
- **Responsive Geometry & Stress States:** At `360×800` mobile and `1280×800` desktop with populated household data and ≥ 1 staged selection, candidate rows, sticky footer buttons (`Link N items`, `Cancel`), dirty-close confirmation controls (`Link N items`, `Discard`, `Keep selecting`), and impact preview banners maintain `>= 44px` touch targets, zero horizontal overflow, and zero clipping or occlusion.
- **UI Audit Registry (`e2e/ui-audit-scenarios.ts`):** Covered by scenario `multi-select-picker-staged` (and real-browser behavioral/geometry invariants in `e2e/ui-invariants.spec.ts`) across `mobile` (`360×800`) + `desktop` (`1280×800`) × `light` + `dark`.


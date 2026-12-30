# CasaOps — Operational Queues, Contextual Filters & App Shell UI Specification (`src/ui/`)

- **Originating Issue:** `#10` (`feat(ui): build core operational queues and contextual filters`)
- **Foundational & Companion Specs:** [`docs/domain-model.md`](../domain-model.md), [`docs/ux-views.md`](../ux-views.md) (§2, §3, §4, §5.2, §6.2, §8, §10.1), [`docs/specs/domain-engine.md`](./domain-engine.md) (§5, §6, §7), [`docs/specs/local-storage-and-backup.md`](./local-storage-and-backup.md) (§2, §3, §4, §5)
- **Target Module Boundary:** `src/ui/` (React components, CSS Modules, state/storage hooks, hash router, formatting & filter view-models consuming `src/domain/` and `src/storage/`)

> **Privacy note:** All examples, sample household fixtures, titles, contacts, and dates in this specification are strictly synthetic and anonymized. Real household data stays exclusively in local browser storage (or private user-controlled JSON backups outside Git).

---

## 1. Purpose, Scope & Architectural Boundaries

This specification defines the complete, implementation-ready UI architecture and interaction contract for **CasaOps's daily home screen (`Focus`)**, its responsive **Application Shell**, **Global Utility Header** (`Quick Search` + `Data & Backup`), **Contextual Filters**, **1-Tap Operational Actions & Refinement Bar**, and **Entity Inspection Drawer** for **Phase 1 (Offline-First PWA)**.

Because Issue `#10` is the first user-facing UI milestone (`priority:p0`) following the domain engine (`#8`) and local storage/backup (`#9`) foundations, it establishes the shared shell, design tokens, and extension contracts that Issues `#11` (`Explore`), `#12` (`Graph`), and `#13` (`Quick Capture`, full Timeline, and `discovery` expansion) plug into cleanly—without duplicating domain logic or throwing away work.

### In Scope (`#10`)
1. **Responsive Application Shell & Hash Navigation:**
   - Top-level navigation across `Focus` (default home), `Explore` (calm extension slot), `Graph` (calm extension slot), and `+ Capture` (pluggable trigger) via mobile bottom navigation bar + FAB (`< 768px`) and desktop left navigation rail (`>= 768px`).
   - Lightweight, zero-dependency hash router with History API `pushState`/`popstate` support for drawer back-stack navigation, safe under GitHub Pages subpath deployments (`VITE_BASE_PATH`).
   - Global Utility Header featuring functional **Quick Search / Jump** across all 6 entities and a complete **Data & Backup** menu wired directly to `StorageAdapter` (offline status, freshness counter, gentle nudge, 1-tap JSON export, 4-step safe JSON import, reversible pre-import rollback, sample reset, and storage recovery).
2. **State Orchestration, `StorageAdapter` Resilience & Empty Onboarding:**
   - Reactive `CasaOps` store binding `StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>` and `deriveGraphState(graph, today)`.
   - Multi-tab live sync (`StorageAdapter.subscribe`) with draft preservation across external updates, `REVISION_CONFLICT` safe reload across all write/backup paths, `QUOTA_EXCEEDED` dirty-state guard (`Retry Save` / `Download Unsaved Backup` / `Discard & Reload`), volatile-storage fallback banner, corrupt/unsupported-version recovery screen, and automatic local-calendar `today` rollover (`visibilitychange`, `focus`, and local midnight timer).
   - Calm first-run Empty State with **`+ Capture First Item`**, **`Import JSON Backup`**, and an explicit opt-in **`Load Sample Household`** action (easily clearable demo data).
3. **`Focus` Daily Operational Queues & Contextual Filters:**
   - All 3 top-level segments (`Do Now`, `Waiting`, `Blocked & Parked`) with conditional segment header alert badges (`Waiting · N overdue`, `Blocked & Parked · N conflicts`).
   - All 3 high-priority top strips in `Do Now` (`Ready to Complete / Unlock`, `Needs Next Action`, `Prerequisite Canceled — Review`) supporting 1-line header collapse, 3-row inline cap with `"Show all N"` toggle, mobile density guard, and immunity to *Actionable Now* filters (clearly marked **`Always shown`** when filters are active).
   - All primary lists (`Actionable Now`, `Waiting on Third Parties`, `Blocked`) and deterministic collapsible sections (`Upcoming / Waiting for Date`, `Passive Watch`, `Deferred`) with auto-expand rules, manual session overrides, and clear filter scoping.
   - Multi-select contextual filters (`OR` within a dimension, `AND` across dimensions), `Priority First` vs `Most Unlocks First` sort toggle, `sessionStorage` persistence per segment, pinned mobile `Filters (N)` + `Clear all` controls with Filter Bottom Sheet, tree-indented `Space` picker, and desktop inline filter bar.
   - Clear visual framing for future-date `Gate`s (*Upcoming / Waiting for Date*), explainable `root_blockers` badges, `effective_priority` inheritance badges, `Unlocks N` indicators, deterministic relative dates, and prioritized context breadcrumbs.
4. **1-Tap Queue Actions, Refinement Bar, Quick Contact & Inspection Drawer:**
   - Queue-row 1-tap actions: `Done / Unlock`, `Hand Off` (`→ External`), `My Turn`, `Check-In` date bump (including direct bumping of overdue pushed `Gate`s), `Dismiss` (single) / `Review (K)` (multi-prerequisite) cancellation review, `Resume` deferred work, `Defer Deliverable / Task` (in *Needs Next Action* strip), and `Quick Contact / WhatsApp` (bottom sheet on mobile, anchored popover on desktop, with `Bundle`-inherited fallback and `"Save to this task"`). Secondary lifecycle actions (`Pause (Defer)`, `Cancel`, and post-undo `Reopen`) live in the Entity Inspection Drawer so 360px queue rows remain calm and uncluttered.
   - Complete **Refinement Bar** lifecycle (2-row mobile reflow, keyboard-aware nav/FAB hiding, `[+2d]`, `[+1w]`, `[Pick Date]`, inline 1-line `[+ Note]` via `addTimelineNote`, `TransitionStatusOutput` follow-up promotions, entity titles on completion toasts, segment-switch persistence, and scoped in-memory `[Undo]` with interaction-aware auto-dismiss pause).
   - Zero-dead-end **Entity Inspection Drawer** (full-screen with back-stack on mobile; persistent right side drawer with internal back-stack + expand-to-full-page on desktop) surfacing full computed state, inline disabled reasons on blocked actions, inline title typo-fix (`update*` with explicit `Save`/`Cancel` buttons), clickable relationships, `Space` room items + **`Filter Focus to <Space>`**, `Task`/`Gate` existing-contact linking (`addHasContact` / `removeHasContact`) + per-candidate **`Save to this task`**, post-undo **`Reopen`**, and read-only Activity Timeline preview.
   - Pluggable `CaptureProvider` contract with a plain-language **minimal fallback capture modal** (`Task`, `Deliverable`, `Gate` with plain-English hints and inherited context for `+ Add Next Step`) so the app works end-to-end before `#13` lands.

### Out of Scope (`#10`) & Clean Handoff Boundaries

| Deferred Capability | Target Issue | Extension Slot Prepared in `#10` |
| :--- | :--- | :--- |
| `Explore` 6-entity hub (`Space`, `Gate`, `Deliverable`, `Task`, `Bundle`, `Contact` full views, `Space` CRUD, Pinned Reference Specs editor, `Bundle` vendor-role management, `Bulk-Wire Gate to Bundle`) | `#11` | `ExploreViewSlot` route + `EntityDetailSlot` extensions (full field/relationship editors, Pinned Reference Specs card) |
| `Graph` interactive DAG canvas (desktop) & 3-band Lineage navigator (mobile) | `#12` | `GraphViewSlot` route + `onViewInGraph(entityId)` action hook in Entity Inspection Drawer |
| Full `< 5s` Quick Capture drawer (4-entity adaptive chip bar including `Contact` creation), full editable Activity Timeline composer in Entity Detail, Guided `discovery` Expansion drawer | `#13` | `CaptureProvider` contract (`openCapture(context)`) replacing `#10`'s fallback modal; `EntityDetailSlot` timeline/expansion hooks |
| Photo attachments & `.zip` backup; Multi-device `SyncAdapter`; Tags & quote comparison; Calendar view & notifications | `#14`–`#18` | Reserved slots in **Data & Backup** menu, `Focus` filter bar, and Entity Inspection Drawer (`docs/ux-views.md` §10.2) |

### Non-Negotiable Architecture Rules
1. **Zero Domain Logic Duplication in `src/ui/`:** All blocking rules, `root_blockers`, `effective_priority`, `blast_radius`, queue partitioning, deterministic sorting, `focus_badges`, `task_contact_fallbacks`, deferral/cancellation impact simulation, and graph mutations **must** be invoked directly from `src/domain/`. UI view-model helpers (`src/ui/focus/filters.ts`, `src/ui/format/dates.ts`, `src/ui/format/contacts.ts`) handle only display filtering, formatting, and URL sanitization.
2. **Strict `src/domain/` & `src/storage/` Boundaries:** `src/ui/` imports only from `src/domain/` and `src/storage/` public barrels. Zero changes to `src/domain/` schemas or `BackupMetadata` are introduced for UI-only flags (such as demo banner state). `src/domain/` remains 100% pure (`tsconfig.domain.json`).
3. **Deterministic Time & Storage Injection:** Every top-level app and view component accepts injectable `storage`, `clock`, and `localDateClock` props/providers so Vitest + React Testing Library tests run deterministically with zero wall-clock flake.
4. **English-Only UI & Strict Privacy:** Every user-facing string, accessible label, tooltip, and sample household fixture is written in natural, plain English and contains zero real personal data. Raw enum slugs (`ball_in_court`, `stalled_on_deferred_work`) and raw schema paths are never shown as primary user-facing copy.
5. **Styling & Dependency Discipline:** Use CSS Modules (`*.module.css`) backed by semantic CSS custom properties in `src/ui/styles/tokens.css` (supporting automatic `prefers-color-scheme: dark` with WCAG AA contrast `>= 4.5:1`), plus `lucide-react` as the sole added UI runtime dependency for lightweight, tree-shaken icons.

---

## 2. Application Shell, Hash Routing & Global Header

### 2.1 Responsive Layout Breakpoints & Chrome

CasaOps uses a single responsive breakpoint separating **Mobile** (`< 768px`) and **Desktop** (`>= 768px`):

| Region | Mobile (`< 768px`) | Desktop (`>= 768px`) |
| :--- | :--- | :--- |
| **Primary Navigation** | Fixed bottom tab bar (`56px` height + `env(safe-area-inset-bottom)`) with 3 tabs: `Focus`, `Explore`, `Graph`. Temporarily hides while the Refinement Bar's `[+ Note]` input is focused so the mobile keyboard never collides with nav controls. | Persistent left rail (`220px` width) with app brand, `Focus`, `Explore`, `Graph`, and full-width primary **`+ Capture`** button (hint `C`). |
| **Universal Capture** | Floating Action Button (`+ Capture`, `56×56px`) anchored bottom-right above the bottom tab bar; shifts smoothly above `RefinementBar` when visible, and hides while `[+ Note]` input is focused. | Primary button pinned near top of left rail + keyboard shortcut `C` (inactive while typing in inputs/textareas/modals). |
| **Global Utility Header** | Sticky compact top bar (`52px`): app title / active destination, `44×44px` icon-button **Quick Search** (`Search`), and `44×44px` **Data & Backup** icon button with nudge dot (switches to a compact **`Unsaved`** warning pill on `QUOTA_EXCEEDED`; `aria-label` always announces exact backup status, e.g., `"Backup — 6 changes since last backup"`). | Sticky top bar (`56px`): compact **Quick Search** trigger bar (`Search everything… ⌘K` / `Ctrl+K`), and **Data & Backup** status pill button. |
| **Entity Inspection** | Full-screen modal/page overlay (`role="dialog"`, `aria-modal="true"`) with top Back button traversing the internal back-stack and Close (`×`) button. | Persistent right side drawer (`420px` width, non-blocking canvas/list alongside) with internal Back button, **Expand to Full Page** toggle, and Close (`×`) button. |

- **Calm Placeholder Slots (`Explore` & `Graph` in `#10`):**
  - `#/explore`: *"Browse by room, vendor combo, or contact — coming next. Use Quick Search (⌘K) or tap any chip in Focus to inspect them now."* + **`Back to Focus`** and **`Open Quick Search`** buttons.
  - `#/graph`: *"Dependency map — coming next. Tap any item in Focus to see what blocks it and what it unlocks."* + **`Back to Focus`** and **`Open Quick Search`** buttons.

### 2.2 Lightweight Hash Router & History Back-Stack (`src/ui/routing/hashRouter.ts`)

Because CasaOps deploys to GitHub Pages under a dynamic subpath (`VITE_BASE_PATH`), navigation uses URL hash state with zero external router dependencies:

```ts
export type PrimaryPillar = "focus" | "explore" | "graph";
export type FocusMode = "queues" | "calendar" | "routines";
export type FocusSegment = "do-now" | "waiting" | "blocked";

export interface AppRoute {
  readonly pillar: PrimaryPillar;
  readonly focusMode: FocusMode;       // "queues" | "calendar" | "routines" (3-way Focus switcher; Routines intentionally badge-free)
  readonly focusSegment: FocusSegment; // active when focusMode === "queues"; defaults to "do-now"
  readonly inspectId: EntityId | null; // optional query parameter ?inspect=<id>
}
```

- **Canonical hash formats:**
  - `#/focus/do-now` *(default for empty/unknown hashes)*
  - `#/focus/waiting`
  - `#/focus/blocked`
  - `#/focus/calendar` *(7-day Calendar strip)*
  - `#/focus/routines` *(Recurring Maintenance hub; [`docs/specs/recurring-maintenance.md`](./recurring-maintenance.md))*
  - `#/explore` *(renders `ExploreViewSlot`)*
  - `#/graph` *(renders `GraphViewSlot`)*
  - Optional inspection suffix on any route: e.g., `#/focus/do-now?inspect=task_glazing_quotes`
- **Recurring Maintenance Integration in `Focus` Queues (`#19`):**
  - `Focus` exposes a 3-way `Queues | Calendar | Routines` mode switcher (`Routines` intentionally badge-free so the 3-tab mobile header stays calm and uniform in height).
  - `Do Now` applies the 7-day recurring lead window (`needs_schedule`, due/overdue, `<= today + 7d` in `Scheduled Ahead`, or `in_progress`), while far-future `todo` routines remain in `upcoming_routines` surfaced via a quiet footer link to `#/focus/routines`.
  - `Waiting` displays external-turn recurring rows with their repeat schedule pill and 1-tap `Mark done` (advancing the cycle atomically).
  - `Blocked & Parked → Deferred` uses the shared `Resume` catch-up date selector (`computeResumeRecurrenceDate` + Keep Overdue + Custom Date) whenever resuming a paused recurring routine carrying a past due date.
- **History API (`pushState` vs `replaceState`) & Internal Back-Stack:**
  - **Normalization & stale cleanup (`replaceState`):** Empty hash (`""`, `"#"`, `"#/"`), unknown pillar/segment, or `?inspect=<id>` referencing a non-existent/deleted entity normalizes silently via `history.replaceState` without polluting browser history.
  - **Drawer navigation (`pushState` + `popstate`):**
    - Opening an entity from a queue row or Quick Search initializes the drawer stack to `[entityId]` and pushes `#/<route>?inspect=<entityId>` via `window.history.pushState`.
    - Tapping a linked entity chip *inside* the drawer pushes onto the internal stack `[id1, id2, ...]` (ignoring consecutive duplicate taps on the currently inspected ID) and calls `window.history.pushState` with the new `?inspect=<id2>`.
    - Pressing the drawer's **← Back** button (or triggering mobile browser Back / swipe-back via `popstate`) pops the stack cleanly (`[id1, id2] → [id1]`, or closes the drawer when popping `[id1]`) without exiting the app or losing the active pillar/segment behind it.
    - Pressing **Close (`×`)** or `Escape` clears the stack and updates the hash cleanly to remove `?inspect`.
    - Deleting an entity or switching snapshots removes any deleted IDs from the stack (closing the drawer via `replaceState` if empty).

### 2.3 Global Utility Header Contracts

#### A. Quick Search / Jump (`QuickSearchModal`)
- **Triggers:** Clicking the header Search button/bar, clicking the muted **`Recently completed (N)`** link at the bottom of `Do Now`, or pressing `Cmd+K` / `Ctrl+K` (or `/` when no text input is focused).
- **Scope:** Instant synchronous local search across all 6 collections in `graph` (explicitly **including resolved `done`/`unlocked`/`canceled` items** so users can locate and reopen an item after the Undo window expires):
  - `spaces`, `gates`, `deliverables`, `tasks`, `bundles`: case-insensitive substring match against `title` (primary) and `description` (secondary; plus `notes` on `Bundle`).
  - `contacts`: case-insensitive substring match against `name` (primary), `role_or_trade` (primary), and `notes` (secondary).
- **Deterministic Ranking (Room & Contact Prefix Boost):**
  - Displays up to 25 matching results ordered deterministically by:
    1. Exact match on `title`/`name` (`Space`, `Contact`, `Bundle` before `Deliverable`, `Gate`, `Task`)
    2. Prefix match on `title`/`name`/`role_or_trade` (`Space`, `Contact`, `Bundle` before `Deliverable`, `Gate`, `Task` — ensuring typing `"Bath 1"` places `Space: Bath 1` above `"Bath 1 — Install Mirror"` tasks!)
    3. Substring match on `title`/`name`/`role_or_trade` (`Task`, `Deliverable`, `Gate`, `Space`, `Bundle`, `Contact`)
    4. Substring match on `description`/`notes`
    5. Case-insensitive alphabetical title/name → `id`
- **Empty-Query Discovery & `"Recently Completed & Canceled"`:**
  - When query is empty, displays:
    1. Quick segment jump shortcuts (`Go to Do Now`, `Go to Waiting`, `Go to Blocked & Parked`).
    2. **"Recently Completed & Canceled"** (rendered when ≥ 1 resolved item exists; zero domain/storage schema changes): top **8** resolved `Task` (`done | canceled`), `Deliverable` (`done | canceled`), and `Gate` (`unlocked`) items sorted descending by `Date.parse(updated_at)` (timezone-safe UTC epoch), tie-breaking ascending by `id`. Each row shows title, status pill (`Done`, `Canceled`, `Unlocked`), and a direct 1-tap **`Reopen`** button (plus tap-through to inspect in Drawer), making post-8s mistake recovery effortless even when the homeowner forgets the item's title.
    3. A compact search hint (*"Type to search rooms, tasks, deliverables, gates, vendor combos, or contacts"*).
- **Presentation & Keyboard UX:**
  - Each search result row displays entity type badge, title/name, and concise secondary context (computed status pill for blockable entities including `Done` / `Canceled` / `Unlocked`, `role_or_trade` for `Contact`, member/space hint).
  - Supports `ArrowDown` / `ArrowUp` selection, `Enter` to open in the Inspection Drawer, and `Escape` to close.

#### B. Data & Backup Menu (`DataBackupMenu` & `ImportBackupModal`)
Wired directly to `StorageAdapter` and `evaluateBackupFreshness` (`docs/specs/local-storage-and-backup.md` §2.4 & §3.2):
- **Header Trigger:**
  - When `unsavedState !== null` (`QUOTA_EXCEEDED`, §3.3): displays urgent warning pill **`Unsaved`** on both mobile and desktop (never `"Up to date"`).
  - When `persistence_mode === "volatile"`: renders **`Temporary`** (when empty) or **`Temporary · Backup`** (when ≥ 1 entity exists) on desktop, and a warning-badged `44×44px` backup icon on mobile.
  - Otherwise (persistent & saved): desktop displays calm local icon + concise status (`"Backup · Up to date"` or `"Backup · 6 changes"` — never `"unsaved"`, since IndexedDB edits are already saved locally); mobile displays a `44×44px` backup icon with a subtle nudge dot when `freshness.should_nudge === true` and descriptive `aria-label`.
- **Menu Popover / Sheet Contents:**
  1. **Storage & Freshness Summary:**
     - Persistent mode: *"Stored locally on this device"* + plain-English freshness line (*"Backup up to date (0 changes since last backup)"* or *"N changes since last backup on `<date>`"* / *"No backup file saved yet"*), plus calm reminder: *"Clearing browser site data permanently erases local storage."*
     - Volatile mode: *"Temporary browser session (local storage unavailable). Save a backup file before closing this tab."*
     - If `freshness.should_nudge === true`, shows a subtle dismissible nudge notice with **Remind me later** (`adapter.dismissBackupNudge()`).
  2. **1-Tap Save Backup File (JSON):**
     - Disabled/hidden when `graph` is completely empty (`0` entities); otherwise calls `adapter.exportJson({ local_date: today })` (or `formatSnapshotForExport` when `unsavedState !== null`), triggers browser file download of `casaops-backup-YYYY-MM-DD.json` via `Blob` + `<a download>`, and updates `meta`.
     - If `exported.metadata_updated === false`, still completes the file download and displays a non-blocking note (*"Backup downloaded; local backup counter could not update — try again after reloading."*).
  3. **Import Backup File (4-Step Safe Contract per `docs/ux-views.md` §8):**
     - **Step 1 — File Select & Atomic Pre-Validation:** Accepts `.json` file upload (or paste JSON fallback). Calls `adapter.previewImport(rawJson)` (zero storage mutations). If validation fails (`INVALID_JSON`, `INVALID_SNAPSHOT`, `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_SCHEMA_VERSION`, `MIGRATION_FAILED`), leads with a calm **plain-English summary** (*"This file couldn't be imported — your current household data was not changed"*, plus plain-English reason such as *"Some fields aren't recognized"* or *"Circular dependency found"*), followed by an expandable **"Technical details (N issues)"** list showing each structured `issue.path`, `issue.message`, and `allowed_fields` suggestion.
     - **Step 2 — Side-by-Side Comparison Preview:** Displays *Current Device* (entity counts from `current_summary`, `current_last_modified_at`, `current_unexported_change_count`) beside *Incoming Backup* (entity counts from `incoming_summary`, `incoming_exported_at`, `incoming_schema_version`). Highlights explicit banners if `is_incoming_older_than_current === true` (*"Incoming backup appears older than data on this device"*), `is_identical_to_current === true` (*"Backup matches your current data"*), or `migrated_from_version !== null` (*"Will upgrade from backup format vX to vY"*).
     - **Step 3 — Explicit Full-Replace Warning:** Clear notice that Phase 1 import **replaces all local data on this device** (no cross-device merge).
     - **Step 4 — Safety Backup Checked by Default & Commit:**
       - When `preview.current_state === "valid"`: renders a checkbox **"Download current device backup before replacing"** checked by default. On **Replace Local Data**, if checked, exports the current device JSON via `adapter.exportJson()` first (aborting import if export fails), then calls `adapter.commitImport(rawJson, { expected_revision: preview.current_revision })`.
       - When `preview.current_state === "corrupt"` or `"migration_failed"` (recovery import where `adapter.exportJson()` cannot read a valid snapshot): omits the `exportJson()` checkbox and instead offers an optional 1-tap **"Download raw recovery copy first"** button (`adapter.exportRawStoredJson()`), allowing **Replace Local Data** to call `adapter.commitImport(rawJson, { expected_revision: preview.current_revision })` without deadlocking.
       - When `preview.current_state === "unsupported_version"`: disables **Replace Local Data** with an inline explanation (*"Stored data belongs to a newer version of CasaOps — reload the app to update before importing"*) and offers **Download Raw Recovery File** + **Reload App**.
       - When `preview.current_state === "empty"`: commits directly via `adapter.commitImport(rawJson, { expected_revision: preview.current_revision })`.
       - If `commitImport` returns `REVISION_CONFLICT`: reloads current storage, automatically re-runs `previewImport(rawJson)` against the latest revision, and alerts the user (*"Data changed in another tab — preview refreshed. Review and confirm again."*).
       - On success: refreshes the app graph, clears the demo flag (`casaops.ui.demoActive.v1`), clears the in-memory undo stack, prunes stale filter IDs, and shows a confirmation Refinement Bar / toast: **`Backup imported`** with a 1-tap **`Restore Previous Data`** button when `pre_import_backup_saved === true`.
  4. **Reversible Pre-Import Rollback:**
     - Queries `adapter.getPreImportBackupSummary()`. When non-null, shows a dedicated rollback card (labeled *"Session-only undo (lost if tab closes)"* when `persistence_mode === "volatile"`):
       - `kind === "pre_import_backup"`: **"Restore Previous Data"** (showing `saved_at` and entity count summary). If `meta.unexported_change_count > 0` (user made post-import edits), opens a lightweight confirmation first: *"Restoring will replace N edit(s) made since the import — you can still switch back once."* Calls `adapter.restorePreImportBackup({ expected_revision })` (reloading and alerting cleanly on `REVISION_CONFLICT`).
       - `kind === "post_restore_redo"`: **"Re-apply Imported Backup"** → calls `adapter.restorePreImportBackup({ expected_revision })` (same `REVISION_CONFLICT` guard).
  5. **Sample Data Reset & Clear Local Data:**
     - Whenever the UI demo flag (`casaops.ui.demoActive.v1`) is active, surfaces a dedicated **`Clear sample data`** action directly in **Data & Backup** (even if the user dismissed the top banner or reopened the tab). Clearing unmodified sample data skips the `"Export backup first"` warning and calls `adapter.clear({ expected_revision })`.
     - Standard **`Clear All Local Data`** destructive action opens a confirmation dialog (suggesting **"Export backup first"** when `unexported_change_count > 0` and not unmodified demo data), passes `{ expected_revision }` to `adapter.clear`, handles `REVISION_CONFLICT` via reload + alert, and returns to the Empty State.

---

## 3. App State Store, `StorageAdapter` Lifecycle & Resilience

### 3.1 `CasaOpsAppContext` & Injected Dependencies

```ts
export interface CasaOpsRuntimeDependencies {
  readonly storage: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
  readonly fallbackStorageFactory?: () => StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
  readonly clock?: () => IsoTimestamp;        // defaults to () => new Date().toISOString()
  readonly localDateClock?: () => IsoDate;    // defaults to local calendar YYYY-MM-DD
  readonly idGenerator?: () => EntityId;      // defaults to crypto.randomUUID() with deterministic fallback
  readonly refinementAutoDismissMs?: number;  // defaults to 8000
}
```

### 3.2 Boot Lifecycle & Recovery Screens

On mount, the provider executes `storage.load()` and transitions into one of the deterministic boot states:

| Boot State | Trigger | UI Presentation & Available Actions |
| :--- | :--- | :--- |
| `loading` | Initial async `load()` in flight | Calm skeleton layout matching `Focus` header + 3 placeholder rows (no full-screen blocking spinner flicker) |
| `empty` | `load()` succeeds with `snapshot === null` OR all 6 entity collections are empty | Renders App Shell + Empty Onboarding State inside `Focus` (§3.5) |
| `ready` | `load()` succeeds with ≥ 1 entity | Derives `deriveGraphState(graph, today)` synchronously via `useMemo` and renders active route |
| `volatile_empty` / `volatile_ready` | `load()` returns `STORAGE_UNAVAILABLE` and switches to `InMemoryStorageAdapter` (`persistence_mode === "volatile"`), OR injected storage is already `"volatile"` | Functions normally in memory with a persistent slim top banner: in `volatile_empty`, copy reads *"Temporary browser session — items stay in this tab only."* (omitting the irrelevant `Export JSON` button); in `volatile_ready` (≥ 1 entity), reads *"Temporary browser session — export JSON to save your changes."* + 1-tap **Export JSON** button |
| `recovery_corrupt` | `load()` returns `CORRUPT_STORED_DATA` | Dedicated calm **Local Storage Recovery** screen (never wipes IndexedDB automatically): explains stored data could not be validated, offers **(1) Download Raw Recovery File** (`exportRawStoredJson()`), **(2) Import Valid JSON Backup** (opens 4-step Import Modal), and **(3) Start Fresh** (confirmed `clear()`) |
| `recovery_unsupported` | `load()` returns `UNSUPPORTED_SCHEMA_VERSION` | Dedicated **Newer Data Version Detected** screen: explains data was written by a newer CasaOps version (`found_version > supported_version`), blocks destructive writes, and offers **Reload App** + **Download Raw Recovery File** |
| `recovery_migration_failed` | `load()` returns `MIGRATION_FAILED` | Dedicated **Upgrade Error** screen showing plain-English summary + expandable diagnostic message + **Download Raw Recovery File** + **Import Valid JSON Backup** |
| `recovery_upgrade_blocked` | `load()` returns `UPGRADE_BLOCKED` or `DATABASE_VERSION_MISMATCH` | Dedicated **Another Tab Needs Reload** screen explaining an open tab is holding an older/newer database version, with **Retry** / **Reload Page** |
| `recovery_timeout` | `load()` returns `STORAGE_TIMEOUT` (e.g., silent `indexedDB.open()` or transaction hang across background mobile tabs) | Dedicated non-destructive **Local Storage Not Responding** screen (never silently falls back to an empty volatile workspace, so existing local data is never made to look wiped): explains another open CasaOps tab or paused browser session may be holding local storage, includes expandable diagnostic details (`code: message`), and offers **Retry** (with disabled in-flight state) + **Reload Page** |

### 3.3 Multi-Tab Concurrency, Draft Preservation & `QUOTA_EXCEEDED` Dirty Guard

- **Dirty-State Guard (`unsavedState`):**
  - Store tracks `unsavedState: { readonly graph: CasaOpsGraph; readonly pendingRemoteRevision: number | null } | null`.
  - When `storage.save(...)` fails with `QUOTA_EXCEEDED`, `STORAGE_UNAVAILABLE`, or `STORAGE_TIMEOUT`:
    1. Sets `unsavedState = { graph: nextGraph, pendingRemoteRevision: null }` so the user's latest in-memory edits remain visible and protected.
    2. Header Data & Backup pill switches immediately to **`Unsaved`**.
    3. Renders a persistent top warning banner explaining the local failure (storage full, storage unavailable, or local storage not responding—close other CasaOps tabs and retry) with 3 explicit actions:
       - **`Retry Save`**: retries `storage.save` with the latest known revision (clearing `unsavedState` on success).
       - **`Download Unsaved Backup`**: downloads `formatSnapshotForExport(unsavedSnapshot, today)` (`casaops-backup-YYYY-MM-DD.json`) immediately.
       - **`Discard & Reload`**: opens a brief confirmation (*"Discard unsaved edits and reload saved data?"*) then calls `storage.load()` and clears `unsavedState`.
- **External Tab Events (`storage.subscribe`):**
  - `SNAPSHOT_UPDATED` or `STORAGE_CLEARED`:
    - **If `unsavedState !== null`:** Strictly **blocks** silent overwrite! Records `pendingRemoteRevision: event.revision` inside `unsavedState` and updates the warning banner to *"Browser storage is full, and another tab saved newer changes — download an unsaved backup or discard & reload."*
    - **If `unsavedState === null`:** Auto-reloads via `storage.load()`, updates `graph`, `revision`, and `meta`, clears only the in-memory `[Undo]` snapshot, prunes stale filter IDs, removes deleted IDs from the inspection back-stack, and shows a subtle non-blocking toast: *"Updated from another tab"*.
    - **Draft Preservation:** Any open fallback capture modal, inline title editor, or Refinement Bar `[+ Note]` input **preserves its typed text** across `SNAPSHOT_UPDATED` (only clearing `[Undo]` on the bar, or closing the editor with a notice if its target entity was deleted in the incoming snapshot).
  - `METADATA_UPDATED`: refreshes `meta` via `storage.getMetadata()` without disturbing active UI state.
  - `DATABASE_VERSION_CHANGE`: displays a persistent top banner: *"CasaOps was updated in another tab. Reload this page to continue safely."* with a **Reload** button and disables further writes until reloaded.
- **Other Write Errors (`commitGraphMutation`):**
  - Domain `err(domainError)`: no storage write occurs; renders accessible error banner/toast explaining `domainError.message` (including `cycle.message` when present).
  - `REVISION_CONFLICT`: rolls back optimistic state via `storage.load()`, clears the undo stack (preserving open text drafts where the target still exists), and alerts: *"Another tab updated your household data. View refreshed — please review and retry your change."*
  - `PAYLOAD_TOO_LARGE` / `TRANSACTION_ABORTED` / `STORAGE_UNAVAILABLE`: rolls back optimistic state (or enters `unsavedState` with unsaved-backup export if storage became unavailable mid-session) and surfaces a clear plain-English error message.

### 3.4 Automatic Local Calendar `today` Rollover

`deriveGraphState(graph, today)` depends on the local calendar date (`IsoDate`). To keep long-lived mobile PWA tabs accurate overnight without manual reload:
1. Initialize `today` using `localDateClock()`.
2. Register `visibilitychange` (when `document.visibilityState === "visible"`) and `window` `focus` listeners that recompute `localDateClock()` and update `today` if changed.
3. Schedule a single timeout targeting the next local midnight (`+ 1000ms` buffer) that updates `today` and reschedules itself (cleaned up on unmount).
4. Whenever `today` advances, `derived = deriveGraphState(graph, today)` recomputes automatically—promoting due `unlock_date <= today` gates into **Ready to Unlock** and newly overdue `follow_up_date <= today` items into the pinned overdue band and `Waiting · N overdue` badge.

### 3.5 First-Run Empty State & Sample Household Demo

When the store is in `empty` (or `volatile_empty`) state, `Focus` displays a calm, honest onboarding card instead of empty queue chrome:
- **Headline:** *"Your household workspace is ready"*
- **Subcopy:**
  - Persistent mode: *"Track renovation tasks, physical deliverables, vendor follow-ups, and calendar gates—100% offline on this device."*
  - Volatile mode: *"Try CasaOps right away—track renovation tasks, physical deliverables, vendor follow-ups, and calendar gates. Export JSON before closing this temporary tab."*
- **Actions:**
  1. Primary: **`+ Capture First Item`** (opens `CaptureProvider`).
  2. Secondary: **`Import JSON Backup`** (opens the 4-step Import Modal).
  3. Tertiary (clearly framed as optional demo data): **`Load Sample Household`** — loads an anonymized demo renovation fixture (covering multiple `Space`s including nested rooms, a `Bundle` with `selected` & `candidate` `Contact`s, a future `Gate`, a `Ready to Unlock` gate, an overdue `Waiting` task, a `Needs Next Action` deliverable, a `Prerequisite Canceled — Review` item, a `Blocked` task, and a `Deferred` conflict) persisted via `storage.save()`.
- **Demo Session Indicator & Easy Reset:**
  - Loading the sample fixture sets a lightweight UI-only `localStorage` flag (`casaops.ui.demoActive.v1 = { revision }`, wrapped in `try/catch`; never stored inside `CasaOpsGraph` or `BackupMetadata`).
  - While active, displays a dismissible slim banner at the top of `Focus`: **`Sample household (demo) · Clear sample data`**.
  - Even if the user dismisses the banner or reopens the tab, **`Clear sample data`** remains readily available inside **Data & Backup** (§2.3B). Clearing while `currentRevision === demoFlag.revision` (unmodified sample data) skips the `"Export backup first"` warning and returns cleanly to Empty State.

---

## 4. `Focus` View Architecture: Segments, Strips, Queues & Sections

`Focus` strictly reflects `derived.queues` and `derived.focus_badges` from `docs/specs/domain-engine.md` §5.5—zero items are re-partitioned or re-sorted in UI code (except delegating *Actionable Now* sorting to `sortActionableNow(derived, sortMode)`).

### 4.1 Focus Mode Switcher (`Queues | Calendar`), Daily Reminder Banner & Segment Switcher (`role="tablist"`)

Above the queue segment switcher, `Focus` renders a top-level **`Queues | Calendar`** segmented control (`role="tablist"`, `aria-label="Focus mode"`, `align-items: stretch` so sibling tabs maintain equal height `|h1 - h2| <= 1px` even when `Calendar` renders a multi-word `CalendarToggleBadge` such as `2 overdue`, `1 date clash`, or `3 today`).
- **`#/focus/calendar`** (with optional `?start=YYYY-MM-DD` and `?inspect=<entityId>`): renders `CalendarView` (`src/ui/calendar/CalendarView.tsx`) and hides `DailyReminderBanner`. Switching back to **`Queues`** restores the user's last visited queue segment (`do-now | waiting | blocked`).
- **`DailyReminderBanner`** (`src/ui/reminders/DailyReminderBanner.tsx`): rendered strictly at the top of `Focus → Queues` (never in `Calendar` mode) when `evaluateReminders` has due, overdue, or tomorrow-scheduled items and `!reminderLedger.banner_dismissed`, offering 1-tap `Open Calendar` and per-day `Dismiss`.

| Segment Tab | Hash Route | Conditional Header Alert Badge |
| :--- | :--- | :--- |
| **`Do Now`** | `#/focus/do-now` | None (calm default; active focus counts are shown inline inside strip/list headers) |
| **`Waiting`** | `#/focus/waiting` | Shown strictly when `derived.focus_badges.waiting_overdue_count > 0`: **`N overdue`** (warning tone, `aria-label="Waiting, N overdue"`) |
| **`Blocked & Parked`** | `#/focus/blocked` | Shown strictly when `derived.focus_badges.deferred_conflict_count > 0`: **`N conflicts`** (warning tone, `aria-label="Blocked and Parked, N conflicts"`) |

Switching segments preserves each segment's independent filter state (§5), keeps any active `RefinementBar` mounted (§7.3), and scrolls the main list container smoothly to the top.

---

### 4.2 Segment 1: `Do Now`

#### A. High-Priority Top Strips (Rendered Above Contextual Filters)
All three strips share the same calm, anti-sprawl contract:
- Rendered **only when `items.length > 0`** (zero empty strip headers).
- **Collapsible to a 1-line summary header:** Each strip header is a native `<button aria-expanded={...}>` showing `<Strip Title> (N)` (plus a subtle **`Always shown`** pill whenever *Actionable Now* has ≥ 1 active filter so users understand why strips remain visible above filtered results).
- **Default Expansion & Mobile Density Guard:**
  - Desktop (`>= 768px`), or Mobile (`< 768px`) when total items across all non-empty strips `<= 4`: all non-empty strips default expanded, **capped at 3 visible rows inline** with a **`Show all N`** / **`Show fewer`** toggle when `items.length > 3`.
  - Mobile (`< 768px`) when total items across all non-empty strips `> 4`: the first non-empty strip defaults expanded (capped at 3 rows) while additional non-empty strips default collapsed to their 1-line summary headers (`Needs Next Action (4) ▸`, `Prerequisite Canceled — Review (4) ▸`), keeping *Actionable Now* immediately reachable without scrolling past 9 cards. Any manual collapse/expand toggle persists in `sessionStorage` (§5.1).
- **Completely unaffected by *Actionable Now*'s contextual filters** so urgent completions, stalled deliverables, and cancellation reviews never hide behind an active filter.

##### Strip 1 — `Ready to Complete / Unlock` (`derived.queues.ready_to_complete_or_unlock`)
- **Section header:** `Ready to Complete / Unlock (N)`.
- **Per-entity row copy & 1-tap action:**
  - `Gate`: subtitle explains readiness — `"All X sub-gates unlocked"` (umbrella) or `"Unlock date reached · <Mon D>"` (leaf date gate). Primary 1-tap button: **`Unlock Gate`** → `transitionStatus(graph, id, "unlocked", ctx, today)`.
  - `Deliverable`: subtitle shows exact completion breakdown — `"All X delivery steps done"` (appending `· Y canceled` if `canceled_fulfills_count > 0`). Primary 1-tap button: **`Mark Done`** → `transitionStatus(graph, id, "done", ctx, today)`.
  - `Task` parent: subtitle shows `"All X subtasks done"` (appending `· Y canceled` if `canceled_child_count > 0`). Primary 1-tap button: **`Mark Done`** → `transitionStatus(graph, id, "done", ctx, today)`.
- Every row also displays priority badge (annotated **`P1 · raised`** when `is_priority_inherited === true`), `Unlocks N` (`blast_radius.total >= 2`), prioritized breadcrumb, and opens Entity Inspection Drawer on row click.

##### Strip 2 — `Needs Next Action` (`derived.queues.needs_next_action`)
Handles both `entity_type === "deliverable"` and `entity_type === "task"` (`docs/specs/domain-engine.md` §5.5):
- **Section header:** `Needs Next Action (N)`.
- **Case A — `reason === "no_delivery_step_yet"` (`Deliverable` only):**
  - Explicit reason pill: **`No delivery step yet`**.
  - Progress copy: `"0 delivery steps · N prep done"` when `derived.deliverables[id].done_prep_task_count > 0`; otherwise `"0 delivery steps"` (never a misleading `"2 / 2"`).
  - Primary action: **`+ Add Next Step`** → opens `CaptureProvider` with `{ initialEntityType: "task", fulfillsDeliverableId: id }`.
  - Secondary action: **`Mark Done`** → opens lightweight confirmation modal: *"No delivery step recorded for `<Title>` — confirm this physical outcome is complete?"* → on confirm calls `transitionStatus(graph, id, "done", ctx, today)`.
- **Case B — `reason === "stalled_on_deferred_work"` (`Deliverable` or parent `Task`):**
  - Explicit reason pill: **`Stalled on deferred work`**.
  - **`Mark Done` is strictly hidden/omitted** (unresolved deferred steps prevent completion per `docs/domain-model.md` §5.4).
  - Resolving resumable root causes from `deferredIds` (`derived.deliverables[id].deferred_fulfills_ids` for `Deliverable`, or `derived.tasks[id].deferred_child_ids` for `Task`): because an item in `deferredIds` may be *effectively* deferred (`status !== "deferred"`, deferred via a parent `Task` or another deferred `Deliverable`), map each `stepId ∈ deferredIds` to `[stepId]` if `graph.tasks[stepId].status === "deferred"`, otherwise to `derived.tasks[stepId].deferred_via_ids`, and deduplicate into `resumeTargets` (each guaranteed to be a directly deferred `Task` or `Deliverable`).
  - Primary action: **`Resume Deferred Step`**:
    - When `resumeTargets.length === 1`: 1-tap resumes that root cause immediately (`transitionStatus(graph, targetId, targetIsTask ? "todo" : "planned", ctx, today)`) with `[Undo]` in the Refinement Bar.
    - When `resumeTargets.length > 1`: opens a lightweight chooser sheet/popover listing each resumable root cause with 1-tap **Resume** (transitioning `Task → "todo"` or `Deliverable → "planned"`) and **Resume All** (chained atomically in one `save()`), or opens the parent in the Inspection Drawer scrolled to its paused steps.
  - Secondary actions:
    - **`Defer Deliverable`** / **`Defer Task`** → triggers standard Deferral Impact flow (§7.2).
    - **`+ Add Next Step`** → opens `CaptureProvider` pre-linked `FULFILLS` (for `Deliverable`) or `PARENT_OF` (for `Task`).

##### Strip 3 — `Prerequisite Canceled — Review` (`derived.queues.prerequisite_canceled_review`)
- **Section header:** `Prerequisite Canceled — Review (N)`.
- Note: Overlapping review strip; items remain in their primary queue (`Actionable Now`, `Waiting`, or `Blocked`) and include still-blocked active items so scope checks are never delayed.
- **Row anatomy & anti-blind-dismiss guardrail:**
  - Title + entity badge + `effective_priority`.
  - Explicit cancellation attribution line:
    - When `entry.canceled_prerequisite_ids.length === 1`: `"Canceled: <Prereq Title>"` with 1-tap **`Dismiss`** button (calls `dismissCancellationReview` with `[Undo]`).
    - When `K = entry.canceled_prerequisite_ids.length >= 2`: `"Canceled: <First Prereq Title> (+<K-1> more)"`. To prevent blindly dismissing an unseen prerequisite, the row button renders **`Review (K)`** instead of blind batch `Dismiss`, opening the item in the Inspection Drawer scrolled to the **Prerequisite Canceled Alert** where **every** canceled prerequisite is named with individual **`Dismiss`** buttons plus an explicit **`Dismiss all (K)`** button.
  - If `derivedNode.is_blocked === true`, shows a calm `"Still blocked by <Primary Root Blocker>"` badge (`+M more` if multiple).

#### B. Primary List — `Actionable Now`
- **Source:** `sortActionableNow(derived, filters.doNow.sortMode)` filtered by `filters.doNow` (§5).
- **Header Controls:**
  - Title `Actionable Now` + count badge (`showing X of Y` when filtered, else `Y`).
  - Sort toggle (segmented control / pill button): **`Priority First`** *(default, `"priority_first"`)* vs **`Most Unlocks First`** (`"most_unlocks_first"`).
  - Contextual Filter Bar (§5.3).
- **Row Anatomy & Quick Actions:**
  - Priority badge (`P1 · raised` when `is_priority_inherited`), title, entity pill (`Gate` if gate), `execution_type` chip (or `TBD` when `execution_type === null` on a `Task`), prioritized context breadcrumbs (§6.1), subtle **`Scheduled`** chip when `Task.scheduled_date !== null` (`Scheduled · Overdue`, `Scheduled · Today`, `Scheduled · <Date>`, or `Scheduled <Date> · date clash` when blocked with a date inversion), subtle `Check-In Date` chip when `follow_up_date !== null` (gently highlighted if `follow_up_date <= today`), `Unlocks N` badge (`blast_radius.total >= 2` under `Priority First`, or `blast_radius.total >= 1` when `Most Unlocks First` is active so unlock order is self-explanatory).
  - **Quiet `Scheduled Ahead (N)` Band:** Active unblocked `My Turn` tasks with `scheduled_date > today` group into a collapsible bottom subsection inside `Actionable Now` (*"Planned for a future day — still open if you want to prep or finish early"*, expanded by default when `<= 3` items and collapsed when `> 3`) so future planned dates stay calm without removing them from `Actionable Now`.
  - **1-tap quick actions (standardized labels):**
    1. Primary: **`Done`** (`Task`) or **`Unlock`** (`Gate`) → `transitionStatus`.
    2. Secondary: **`Hand Off`** (`aria-label="Hand off to external"`) → `flipBallInCourt(graph, id, "external", ctx)` opening the Refinement Bar (`[+2d]` `[+1w]` `[Pick Date]` · `[+ Note]` · `[Undo]`).
    3. Conditional Contact action:
       - **`Contact`** rendered directly on the row whenever the item has a direct contact or `Bundle`-inherited contact (`inherited_selected` or `inherited_single_candidate`) with ≥ 1 reachable phone/email channel.
       - **`Vendors (N)`** rendered directly on the row when `task_contact_fallbacks[id].kind === "multiple_candidates"` so outreach tasks in multi-vendor bundles retain 1-tap access to candidate contacts (`WhatsApp` / `Call` / `Save to this task`) without needing the hidden `Bundle` breadcrumb!
- **Empty States & Recently Completed Link:**
  - **Zero filter matches** (`total > 0 && filtered === 0`): calm card *"No actionable items match your current filters"* + 1-tap **`Clear all filters`** button (top strips remain unaffected above with their `Always shown` pill).
  - **Zero actionable items while top strips have items** (`total === 0` and ≥ 1 strip item exists): calm card *"No solo steps queued below — review the highlighted items above."*
  - **Zero actionable items and 0 strip items** (non-empty household): calm card *"Nothing waiting on your turn right now"* + contextual navigation links if `derived.focus_badges.waiting_overdue_count > 0` (*"Check N overdue follow-ups in Waiting →"*) or if `derived.queues.blocked.length > 0` (*"Review blocked items →"*).
  - **Muted Footer Link — `Recently completed (N)`:** Rendered calmly below *Actionable Now* strictly when `resolvedCount > 0` (never a 4th top strip). Tapping it opens **Quick Search** focused on the **"Recently Completed & Canceled"** list (§2.3A) so homeowners can always discover and `Reopen` an accidentally completed item even if they forgot its title.

---

### 4.3 Segment 2: `Waiting`

#### A. Primary List — `Waiting on Third Parties` (`derived.queues.waiting_on_third_parties`)
- **Header Controls:** Title `Waiting on Third Parties` + count badge (`showing X of Y` when filtered) + Contextual Filter Bar (`Contact`, `Space`, `Bundle`, `Priority`).
- **Overdue Pinning, Date Precedence & Delegated `Gate` Check-In Trap Prevention:**
  - Domain engine sorts overdue items to the top using `effective_overdue_date = min(own follow_up_date if <= today, min(g.follow_up_date for g in overdue_pushed_gate_ids))`.
  - **Date Display Precedence:**
    - If own `follow_up_date <= today`: display own overdue chip (`Overdue 3d · Oct 12` / `Due today · Oct 15`). If `overdue_pushed_gate_ids.length > 0`, also highlight the `Pushes: <Gate>` breadcrumb chip with its overdue badge.
    - Else if `overdue_pushed_gate_ids.length > 0` (task is overdue **solely** via a delegated `Gate`'s check-in date): display the earliest overdue gate date directly on the row (`Overdue 3d · via <Gate>`) alongside the overdue `Pushes: <Gate>` chip so the user immediately sees *why* it is pinned at the top.
    - Else if own `follow_up_date !== null`: display upcoming check-in chip (`In 4d · Oct 19`).
  - **Overdue Pushed-`Gate` Check-In Action:**
    - Clicking **`Check-In`** opens the date popover (`[+2d]`, `[+1w]`, `[Pick Date]`, `[Clear]`):
      - When the item is overdue **solely** via a single pushed `Gate` (own `follow_up_date` is null or future and `overdue_pushed_gate_ids.length === 1`), the popover defaults directly to updating that `Gate` (`"Update check-in for <Gate>"` via `updateGate`) so 1 tap clears the overdue pin immediately without a manual detour!
      - When **both** the task and ≥ 1 pushed `Gate` are overdue (or ≥ 2 pushed `Gate`s are overdue), the popover displays pre-checked target checkboxes (`This task`, `<Gate A>`, ...) and updates all selected targets atomically in one `storage.save()` + `[Undo]`.
- **Contact Attribution (`Task` via `derived.task_contact_fallbacks[id]`, `Gate` via direct `HAS_CONTACT`):**
  - `direct`: renders contact chip(s) + **`Contact`** button.
  - `inherited_selected` / `inherited_single_candidate`: renders read-only contact chip(s) annotated **`<Name> · From <Bundle>`** + **`Contact`** button (with `"Save to this task"` inside sheet/popover). Suppresses `"Assign contact"` hint.
  - `multiple_candidates`: renders interactive chip **`N candidate vendors in <Bundle>`** (opening the Quick Contact sheet listing all candidates with `WhatsApp`/`Call`/`Email` + 1-tap **`Save to this task`** and a link to open the `Bundle` in the Inspection Drawer).
  - `none`: renders interactive **`Assign contact`** chip opening the item in the Inspection Drawer directly to its **Contacts** linker (§8.1).
- **1-Tap Quick Actions:**
  1. Primary: **`My Turn`** → `flipBallInCourt(graph, id, "me", ctx)` (auto-clears `follow_up_date` per `#8` §7.4; opens Refinement Bar `[+ Note]` · `[Undo]`).
  2. Secondary: **`Check-In`** (smart date bump popover described above).
  3. Conditional Contact: **`Contact`** (or **`Vendors (N)`** for `multiple_candidates`).
  4. Secondary / Overflow: **`Done`** (`Task`) or **`Unlock`** (`Gate`).

#### B. Collapsible Section — `Upcoming / Waiting for Date` (`derived.queues.upcoming_dates`)
- **Filter Scope:** Active `Waiting` filters (`Contact`, `Space`, `Bundle`, `Priority`) also filter *Upcoming / Waiting for Date* rows. Header reflects filtered counts when filtered (e.g., `Upcoming / Waiting for Date · 1 of 3 gates · Next: Oct 15`).
- **Collapse / Auto-Expand Rule:**
  - Collapsed by default with inline summary header: **`Upcoming / Waiting for Date · N gates · Next: <Mon D>`** (using soonest `unlock_date`).
  - **Auto-expands** when unfiltered `derived.queues.waiting_on_third_parties.length === 0` (and the user has not explicitly collapsed it in the current session), OR stays collapsed with `· X matching` cue when `Waiting` filters match inside it.
  - Hidden when unfiltered count is `0`.
- **Calm Visual Framing:** Neutral/informational calendar styling (never warning/error red).
- **Row Anatomy:**
  - `Gate` title, target `Unlock Date` + deterministic relative countdown (**`In 12 days · Oct 15`**), priority badge, **`X sub-gates left`** pill when `entry.is_rollup_umbrella === true && entry.locked_sub_gate_count > 0` (or **`All sub-gates unlocked`** when `entry.is_rollup_umbrella === true && entry.locked_sub_gate_count === 0`), clickable **`Holds N items`** impact pill (when `blast_radius.total > 0`, opening the `Gate` in the Inspection Drawer focused on downstream items).
  - Optional secondary action **`Unlock Early`** (rendered only when `locked_sub_gate_count === 0`; on locked umbrellas, omitted from row and explained inline in Drawer).

#### C. Collapsible Section — `Passive Watch` (`derived.queues.passive_watch`)
- **Filter Scope:** Active `Waiting` filters (`Contact`, `Space`, `Bundle`, `Priority`) also filter *Passive Watch* rows (showing `X of Y gates` in header when filtered).
- **Collapse / Auto-Expand Rule:**
  - Collapsed by default with summary header: **`Passive Watch · N gates`** (appending warning badge **`· M overdue`** when `derived.focus_badges.passive_watch_overdue_count > 0`).
  - When expanded, shows a calm 1-line subtitle: *"External milestones without a follow-up task"*.
  - **Auto-expands** whenever `derived.focus_badges.passive_watch_overdue_count > 0` (unless explicitly collapsed in the current session).
- **Row Anatomy & 1-Tap Actions:**
  - `Gate` title, priority badge, `Unlocks N` (`blast_radius.total >= 2`), `Check-In Date` pill (highlighted if `follow_up_date <= today`).
  - 1-tap actions: **`Unlock Gate`** and **`Set Check-In`** (date picker popover `[+2d]` `[+1w]` `[Pick Date]` `[Clear]`).

---

### 4.4 Segment 3: `Blocked & Parked`

#### A. Primary List — `Blocked` (`derived.queues.blocked`)
- **Header Controls:** Title `Blocked` + count badge (`showing X of Y` when filtered) + Contextual Filter Bar including 1-tap **`Hide date-only waits`** toggle, **`Blocked by`** filter (`External`, `Your turn`, `Paused`, `Wait date`), `Space`, `Bundle`, `Contact`, and `Priority`.
- **Explainable Blocker Badges (Deduplicated):**
  - Every row renders its primary blocker (`root_blockers[0]`, deterministically ordered by `domain-engine.md` §5.2 with non-date blockers ahead of `unlock_date`) plus a tappable **`+K more`** pill when `root_blockers.length > 1` (opening a compact popover/sheet listing every blocker as a clickable jump link).
  - Four distinct visual categories:
    1. **`unlock_date` (Waiting for date):** Calm calendar badge — **`Waiting for <Gate Title> · <Mon D>`** (when the row itself is a dual-blocked `Gate` with its own future `unlock_date`, reads **`Unlock date · <Mon D>`**). Clicking opens that `Gate` in the Inspection Drawer.
    2. **`gate` / `external_task` (External blocker):** Amber/external badge — **`Waiting on <Title>`** (clicking opens the external blocker).
    3. **`actionable_task` (Internal prerequisite):** Accent/actionable badge — **`Needs your action: <Title>`** (when `entity_type === "deliverable"`, copy clarifies **`Needs step/close-out: <Title>`**; clicking opens that actionable node directly).
    4. **`deferred_dependency` (Paused dependency):** Warning badge — **`Held by paused item: <Title>`** (clicking opens the blocking paused node directly where 1-tap **Resume** is available).
  - **Dual-Blocked & Umbrella `Gate` Cues (Zero Duplication):**
    - On a dual-blocked `Gate` (`unlock_date > today` AND operational `DEPENDS_ON`), if `root_blockers` has exactly 2 entries (1 operational + own `unlock_date`), render both inline (`Waiting on <Permit>` + `Unlock date · <Mon D>`) with **no** redundant `+1 more` or third date chip. If `root_blockers.length >= 3`, show primary operational blocker + `Unlock date · <Mon D>` + `+(root_blockers.length - 2) more`.
    - Blocked umbrella `Gate`s (`locked_sub_gate_count > 0`) additionally render **`Waiting on X sub-gates`**.
- **Row Actions:** Tapping the row opens Entity Inspection Drawer; tapping any blocker chip jumps directly to that blocker in the Inspection Drawer.

#### B. Collapsible Section — `Paused (Deferred)` (`derived.queues.deferred`)
- **Filter Scope:** Common `Blocked` filters (`Space`, `Bundle`, `Contact`, `Priority`) also filter *Paused (Deferred)* rows (showing `X of Y items` when filtered); `Hide date-only waits` and `Blocked by` apply strictly to `Blocked`.
- **Collapse / Auto-Expand Rule:**
  - Collapsed by default with summary header: **`Paused (Deferred) · N items`** (appending warning pill **`· M conflicts`** when `derived.focus_badges.deferred_conflict_count > 0`).
  - **Auto-expands** whenever `derived.focus_badges.deferred_conflict_count > 0` (unless explicitly collapsed in the current session).
- **Active-Work Conflict Framing:**
  - Nodes with `entry.active_blocked_dependent_ids.length > 0` are pinned at the top (guaranteed by domain sort) with a prominent warning pill: **`Blocking N active item(s)`** and relayed priority badge (`P1 · raised`).
  - Quick actions on conflict rows:
    1. **`Resume`** (for directly deferred nodes, restores `"todo"` on `Task` or `"planned"` on `Deliverable` via `transitionStatus` with `[Undo]`).
    2. **`Inspect Blocked (N)`** (opens the node in the Inspection Drawer scrolled directly to its `Blocks / Unlocks` section).
- **Direct vs Effectively-Deferred Clarity (`docs/domain-model.md` §5.2):**
  - If `node.status === "deferred"` (directly paused): shows 1-tap **`Resume`** button.
  - If `node.status !== "deferred"` and `derivedNode.deferred_via_ids.length > 0` (effectively paused via a deferred parent `Task` or deferred `Deliverable`): clearly displays **`Paused via <Cause Title>`** (`+K more` if multiple causes) and provides **`Open <Cause>`** (or 1-tap **`Resume <Cause>`** when `deferred_via_ids.length === 1`) instead of a broken direct resume action.

---

## 5. Contextual Filters, Matching Rules & Session Persistence

### 5.1 Filter State Schema (`src/ui/focus/filters.ts`)

```ts
export type ExecutionTypeFilterValue = ExecutionType | "tbd";
export type RootBlockerCategoryFilter = "external" | "internal" | "deferred" | "date";

export interface DoNowFilterState {
  readonly executionTypes: readonly ExecutionTypeFilterValue[];
  readonly spaceIds: readonly EntityId[];
  readonly bundleIds: readonly EntityId[];
  readonly contactIds: readonly EntityId[];
  readonly priorities: readonly Priority[];
  readonly highImpactOnly: boolean;
  readonly sortMode: ActionableSortMode; // "priority_first" | "most_unlocks_first" (preserved by Clear all!)
}

export interface WaitingFilterState {
  readonly contactIds: readonly EntityId[];
  readonly spaceIds: readonly EntityId[];
  readonly bundleIds: readonly EntityId[];
  readonly priorities: readonly Priority[];
}

export interface BlockedFilterState {
  readonly hideDateOnlyWaits: boolean;
  readonly rootBlockerCategories: readonly RootBlockerCategoryFilter[];
  readonly spaceIds: readonly EntityId[];
  readonly bundleIds: readonly EntityId[];
  readonly contactIds: readonly EntityId[];
  readonly priorities: readonly Priority[];
}

export interface FocusUiSessionState {
  readonly doNow: DoNowFilterState;
  readonly waiting: WaitingFilterState;
  readonly blocked: BlockedFilterState;
  readonly stripCollapsed: {
    readonly ready?: boolean;
    readonly needsNextAction?: boolean;
    readonly review?: boolean;
  };
  readonly expandedStrips: {
    readonly ready: boolean;
    readonly needsNextAction: boolean;
    readonly review: boolean;
  };
  readonly sectionOverrides: {
    readonly upcoming?: boolean;
    readonly passiveWatch?: boolean;
    readonly deferred?: boolean;
  };
}
```

### 5.2 Deterministic Matching Semantics & Active Count Formula
- **Combinators:** Multi-select uses **OR within a single dimension** (e.g., `executionTypes: ["diy", "purchase"]` matches `diy` OR `purchase`) and **AND across distinct dimensions** (e.g., `Space: Bath 1` AND `Priority: P0 | P1`). An empty array in a dimension means "unfiltered".
- **Active Filter Count `N` (`countActiveFilters(segmentState)`):** Counts **every** active filter selection across all dimensions for the active segment (e.g., `executionTypes.length + spaceIds.length + bundleIds.length + contactIds.length + priorities.length + (highImpactOnly ? 1 : 0)`), explicitly **excluding `sortMode`**. `Clear all filters` resets all filter predicates for the active segment to empty/`false` while **preserving `doNow.sortMode`**.
- **Per-dimension resolution:**
  1. **`executionTypes` (`Do Now`):**
     - Matches a `Task` if `(task.execution_type ?? "tbd") ∈ executionTypes`.
     - Locked leaf `Gate`s in `Actionable Now` do not have an `execution_type`, so they are excluded while `executionTypes` is non-empty (and reappear when cleared).
  2. **`spaceIds` (`Do Now`, `Waiting` incl. `Upcoming`/`Passive Watch`, `Blocked` incl. `Deferred`):**
     - Selecting a parent `Space` expands to its **full spatial subtree** (`{ spaceId } ∪ descendant Spaces` via `Space.parent_id`) so filtering by *"Upstairs"* includes *"Bath 1"* items.
     - Matches a `Deliverable` via direct `IN_SPACE`; matches a `Task` via direct `IN_SPACE`, `Task` ancestor chain `IN_SPACE`, or non-canceled fulfilled `Deliverable` `IN_SPACE`; matches a `Gate` if any direct `DEPENDS_ON` dependent or `ADVANCES` task resolves to the expanded space set.
  3. **`bundleIds`:** Matches a `Deliverable` via direct `IN_BUNDLE`; matches a `Task` via direct `IN_BUNDLE` or fulfilled `Deliverable` `IN_BUNDLE`; matches a `Gate` if any direct `DEPENDS_ON` dependent belongs to a selected `Bundle`.
  4. **`contactIds`:** Matches a `Gate` via direct `HAS_CONTACT`; matches a `Task` via `derived.task_contact_fallbacks[taskId]` (`direct`, `inherited_selected`, `inherited_single_candidate`, or `multiple_candidates`, never `rejected`); matches a `Deliverable` if any of its `IN_BUNDLE` bundles has a non-rejected `HAS_CONTACT` edge to a selected `Contact`.
  5. **`priorities`:** Matches `derivedNode.effective_priority ∈ priorities`.
  6. **`highImpactOnly` (`Do Now`):** Matches `derivedNode.blast_radius.total >= 2`.
  7. **`hideDateOnlyWaits` (`Blocked` only):** Excludes nodes where `derivedNode.is_date_only_wait === true`.
  8. **`rootBlockerCategories` (`Blocked` only):** Matches nodes with ≥ 1 `rb ∈ derivedNode.root_blockers` where `"external"` → `gate | external_task`, `"internal"` → `actionable_task`, `"deferred"` → `deferred_dependency`, `"date"` → `unlock_date`.
- **Stale ID Pruning:** Whenever `graph` changes (delete, import, clear, multi-tab reload), `pruneFocusFilters(state, graph)` removes any `spaceId`, `bundleId`, or `contactId` no longer present in `graph` so filters never silently produce zero results.

### 5.3 Responsive Filter Presentation & `sessionStorage` Persistence
- **Mobile (`< 768px`) — Pinned Controls + Horizontal Quick Chips:**
  - Renders a sticky/pinned left control slot containing **`Filters (N)`** (showing `(N)` when `N > 0`) and—whenever `N > 0`—a pinned **`Clear all`** button **outside** the horizontal chip scroller, so `Filters` and `Clear all` are **never** pushed off-screen!
  - Immediately beside the pinned controls sits a single-row horizontally scrollable **Quick Chips Bar**:
    - `Do Now`: `Unlocks 2+` first, followed by `execution_type` chips (`DIY`, `Outreach`, `Purchase`, `Vendor`, `Coordination`, `Discovery`, `TBD`).
    - `Waiting`: Top active `Contact` chips (up to 4 contacts present in `Waiting`).
    - `Blocked`: **`Hide date-only waits`** toggle chip + **`Blocked by`** chips (`External`, `Your turn`, `Paused`, `Wait date`).
  - Tapping **`Filters (N)`** opens an accessible **Filter Bottom Sheet** (`max-height: 80dvh`) containing all multi-select dimensions with plain-language hints (`Space` rendered as a tree-indented hierarchy with `12px`/level indentation; `Bundle` hinted *"Vendor combo or work batch"*; `Contact`; `Priority` listing **`P0 — Urgent`**, **`P1 — High`**, **`P2 — Normal`**, **`P3 — Low`**; and `Blocked by` on the Blocked segment) with live match-count preview on the primary **`Show M items`** button and **`Clear all`**.
  - Whenever any sheet-only filter (`Space`, `Bundle`, `Contact`, `Priority`) is active, compact removable active-filter pills appear directly below the quick bar.
- **Desktop (`>= 768px`):**
  - Renders a compact inline filter toolbar with quick toggle chips + multi-select dropdown popovers (with tree-indented `Space` options, `Bundle` hint, and **`P0 — Urgent`..`P3 — Low`** labels) and an inline **`Clear all`** link whenever `N > 0`.
- **Session Persistence:**
  - Serializes `FocusUiSessionState` under key `casaops.ui.focus.v1` in `window.sessionStorage`.
  - Reads and writes are wrapped in `try/catch` and validated structurally on hydration so restricted environments, private browsing, or malformed values fall back cleanly to defaults.

---

## 6. Queue Row Anatomy, Mobile Ergonomics, Quick Contact & Date Formatting

### 6.1 Row Layout, Breadcrumb Priority & Mobile Touch Ergonomics

Every queue row follows a predictable two-zone anatomy that prevents accidental mutation taps on 360px screens:

- **Primary Interactive Body (opens Entity Inspection Drawer on tap/click/Enter):**
  1. **Top Meta Line:** Compact priority badge (`P0`–`P3`, annotated **`P1 · raised`** when `is_priority_inherited === true`, with `aria-label` / tooltip reading *"P1 — High · Raised because it blocks `<Source Title>`"*, or *"P0 — Urgent"* / *"P2 — Normal"* / *"P3 — Low"* when not elevated), entity type chip when not a `Task` (`Gate`, `Deliverable`), `execution_type` chip (`DIY`, `Outreach`, `Purchase`, `Vendor`, `Coordination`, `Discovery`, or `TBD`), and `Unlocks N` badge (`>= 2` by default; `>= 1` under `Most Unlocks First`).
  2. **Title Line:** Clear 1–2 line entity title (truncated with ellipsis beyond 2 lines on mobile) + subtle `In Progress` dot when `status === "in_progress"`.
  3. **Context & Temporal Line:** Prioritized context breadcrumbs + date chips (`Scheduled`, `Check-In Date`, or `Unlock Date`; deferred rows suppress urgent overdue styling on preserved dates) + contact chip (in `Waiting` / when relevant).
     - **Breadcrumb Priority Order & Truncation:**
       1. `Pushes: <Gate>` (for `ADVANCES` tasks; highlighted with overdue cue if `gateId ∈ derived.tasks[id].overdue_pushed_gate_ids`)
       2. `Part of: <Parent Task>` or `Part of: <Parent Gate>`
       3. `Delivers: <Deliverable>` (for `FULFILLS` tasks)
       4. `Space` chip(s) (direct `IN_SPACE` first; read-only inherited space if room-agnostic)
       5. `Bundle` chip(s)
     - Shows at most **2 breadcrumb chips** on Mobile (`< 768px`) and **3 breadcrumb chips** on Desktop (`>= 768px`), followed by a muted **`+K`** overflow badge when additional context exists (all chips are always visible and clickable inside the Inspection Drawer).
     - Clicking a breadcrumb chip stops propagation and opens that referenced entity directly in the Inspection Drawer.
- **Quick-Action Zone (`e.stopPropagation()` so actions never trigger row navigation):**
  - **Desktop (`>= 768px`):** Compact right-aligned inline action bar on the row.
  - **Mobile (`< 768px`):** Dedicated bottom action strip separated by a hairline border inside the card, containing 1 primary action button + 1–2 compact secondary action buttons, each meeting a minimum **`44×44px`** touch target (no hidden swipe gestures). `Pause (Defer)` and `Cancel` stay in the Entity Inspection Drawer `⋯` menu (except `Defer Deliverable / Task` inside the `Needs Next Action` strip) to keep rows clean.

### 6.2 Deterministic Relative Date Formatting (`src/ui/format/dates.ts`)

All date chips and countdowns are computed purely from `date: IsoDate` and `today: IsoDate` using UTC Gregorian midnight arithmetic (`Date.UTC(year, month - 1, day)` divided by `86_400_000`) with fixed English month abbreviations (`Jan`–`Dec`)—guaranteeing zero timezone or locale drift across devices and tests:

| Context | Condition (`diff = date - today` in days) | Exact Formatted Copy | Visual Tone |
| :--- | :--- | :--- | :--- |
| `Check-In Date` (`follow_up_date`) | `diff < 0` | `Overdue <abs(diff)>d · <Mon D>` | Overdue warning (`Waiting` & `Passive Watch`); gentle nudge (`Do Now`) |
| `Check-In Date` (`follow_up_date`) | `diff === 0` | `Due today · <Mon D>` | Overdue warning (`Waiting` & `Passive Watch`); gentle nudge (`Do Now`) |
| `Check-In Date` (`follow_up_date`) | `diff === 1` | `Tomorrow · <Mon D>` | Neutral |
| `Check-In Date` (`follow_up_date`) | `diff > 1` | `In <diff>d · <Mon D>` | Neutral |
| `Unlock Date` (`unlock_date`) | `diff === 1` | `Tomorrow · <Mon D>` | Calm calendar (info) |
| `Unlock Date` (`unlock_date`) | `diff > 1` | `In <diff> days · <Mon D>` | Calm calendar (info) |
| `Unlock Date` (`unlock_date`) | `diff <= 0` | `Unlock date reached · <Mon D>` | Ready (positive) |

*Year display rule:* Appends `, YYYY` whenever `date`'s year differs from `today`'s year (e.g., `In 45 days · Jan 15, 2027`).

### 6.3 Quick Contact / WhatsApp Sanitization & Responsive Sheet (`src/ui/format/contacts.ts`)

```ts
export interface ContactChannelLinks {
  readonly whatsappHref: string | null; // https://wa.me/<digits>
  readonly telHref: string | null;      // tel:<sanitized>
  readonly mailtoHref: string | null;   // mailto:<trimmed>
}
```

- **Strict URL Sanitization:**
  - `phone`: strips whitespace, dashes, parentheses, and dots. For `tel:`, retains optional leading `+` and digits (`>= 3` digits required). For WhatsApp (`https://wa.me/<digits>`), strips all non-digits (`[^0-9]`) and requires `>= 7` digits. Never produces `javascript:`, `data:`, or unescaped control characters.
  - `email`: trims whitespace; requires a single `@` with non-empty local/domain parts and no whitespace/control chars; produces `mailto:<encodeURI(trimmed)>`.
  - External links open safely with `rel="noopener noreferrer"` (`target="_blank"` for WhatsApp).
- **Responsive Presentation & Lifecycle:**
  - **Mobile (`< 768px`):** Always renders as a viewport-safe **Bottom Sheet** (`max-height: 75dvh`, `overflow-y: auto`)—never an anchored popover that could clip on a 360px screen.
  - **Desktop (`>= 768px`):** Renders as a lightweight anchored popover (`Escape` or click-outside closes).
  - **Single email-only direct contact:** May launch `mailto:` directly in 1 tap.
  - **All other cases** (phone giving both `WhatsApp` & `Call`, inherited contact from a `Bundle`, `multiple_candidates`, or `>= 2` contacts): opens the Quick Contact Sheet / Popover listing each contact, its `role_or_trade`, direct **`WhatsApp`**, **`Call`**, and **`Email`** buttons, and—for `Bundle`-inherited or candidate contacts—a calm secondary line **`From <Bundle>`** paired with a 1-tap **`Save to this task`** button (`addHasContact(graph, taskId, contactId)` with `role: null`, explaining that saving pins the contact directly to the task even if the bundle changes) plus a link to open the `Bundle` when viewing `multiple_candidates`.
  - **Close vs Keep-Open Rule:**
    - Tapping **`Save to this task`** saves the edge, updates the contact's badge to `Saved to task`, and **keeps the sheet/popover open** so the user can immediately tap `WhatsApp` or `Call`.
    - Tapping **`WhatsApp`**, **`Call`**, or **`Email`** launches the channel link and closes the sheet/popover cleanly.
  - **Contact with 0 phone/email channels:** Displays *"No phone or email saved for `<Name>`"* with a link to open the `Contact` in the Inspection Drawer.

---

## 7. 1-Tap Mutations, Confirmation Guardrails, Refinement Bar & Undo

### 7.1 Mutation Mapping Matrix

| UI Action | Domain Function Invoked | Pre-Check / Guard | Post-Action Feedback |
| :--- | :--- | :--- | :--- |
| **Done / Unlock** | `transitionStatus(g, id, "done" \| "unlocked", ctx, today)` | Confirm modal only on `Needs Next Action` (`no_delivery_step_yet`) | Refinement Bar: `"Completed <Title>"` / `"Unlocked <Title>"` · `[Undo]` + `TransitionStatusOutput` follow-up promotions |
| **Reopen** *(Drawer)* | `transitionStatus(g, id, "todo" \| "planned" \| "locked", ctx, today)` | None (never cascades across `DEPENDS_ON`) | Refinement Bar: `"Reopened <Title>"` (noting `auto_reopened_ids` if any) · `[Undo]` |
| **Hand Off** | `flipBallInCourt(g, id, "external", ctx)` | None (optimistic 1-tap) | Refinement Bar: `"Handed off <Title>"` · `[+2d]` `[+1w]` `[Pick Date]` · `[+ Note]` · `[Undo]` |
| **My Turn** | `flipBallInCourt(g, id, "me", ctx)` | None (auto-clears `follow_up_date` per `#8` §7.4) | Refinement Bar: `"Moved <Title> to My Turn"` · `[+ Note]` · `[Undo]` |
| **Check-In Date** | `updateTask` / `updateGate` (`{ follow_up_date }`, atomic batch for multi-target overdue gates) | Smart date popover (`+2d`, `+1w`, native date input, `Clear`) | Refinement Bar: `"Updated check-in for <Title>"` · `[Undo]` |
| **Dismiss Review** | `dismissCancellationReview` (single in strip/drawer, or explicit `Dismiss all` in drawer) | Strip uses `Review (K)` when `K >= 2` to prevent blind dismiss | Refinement Bar: `"Review dismissed"` · `[Undo]` |
| **Resume Deferred** | `transitionStatus(g, targetId, "todo" \| "planned", ctx, today)` | None (1-tap) | Refinement Bar: `"Resumed <Title>"` · `[Undo]` |
| **Defer** *(Drawer / Needs Next Action)* | `simulateDeferralImpact` → `transitionStatus(g, id, "deferred", ctx, today)` | Impact sheet when `impact.has_active_impact === true` (§7.2) | Refinement Bar: `"Deferred <Title>"` · `[Undo]` |
| **Cancel** *(Drawer)* | `simulateCancellationImpact` → `transitionStatus(g, id, "canceled", ctx, today)` | Impact sheet when `>= 1` unresolved direct `DEPENDS_ON` dependent (§7.2) | Refinement Bar: `"Canceled <Title>"` · `[Undo]` + parent subtask prompts |
| **Link / Unlink Contact** *(Quick Contact / Drawer)* | `addHasContact(g, entityId, contactId)` (`role: null`) / `removeHasContact` | Rejects non-null `role` on `Task`/`Gate` | Refinement Bar: `"Linked <Contact>"` / `"Unlinked <Contact>"` · `[Undo]` |
| **Inline Title Edit** *(Drawer)* | `updateTask` / `updateDeliverable` / `updateGate` / `updateSpace` / `updateBundle` / `updateContact` | Trims & requires non-empty title/name | Inline update + `"Updated title"` · `[Undo]` |

### 7.2 Deferral & Cancellation Confirmation Sheets

1. **Deferral Impact Sheet (`DeferImpactDialog`):**
   - Calls `simulateDeferralImpact(graph, entityId, today)` before mutating.
   - If `impact.has_active_impact === false`: defers immediately without modal friction.
   - If `impact.has_active_impact === true`: opens an accessible modal summarizing every active consequence:
     - Active `DEPENDS_ON` dependents that will become blocked (`impact.blocked_active_dependents`).
     - Active `Deliverable`s that will stall (`impact.stalled_active_deliverable_ids`).
     - Active parent `Task`s that will stall (`impact.stalled_active_parent_task_ids`).
     - Locked `Gate`s that will lose active delegation (`impact.undelegated_locked_gate_ids`).
     - Optional muted note listing newly effectively-deferred subtasks/fulfilling tasks (`impact.newly_effectively_deferred_task_ids`).
   - Offers **`Defer Anyway`** (commits + `[Undo]`) and **`Keep Active`** (consistent abort label avoiding ambiguity with `Cancel` status!).
2. **Cancellation Impact Sheet (`CancelImpactDialog`):**
   - Unavailable on `Gate` (buttons omitted).
   - Calls `simulateCancellationImpact(graph, entityId, today)` before mutating.
   - If `direct_dependents_becoming_unblocked_ids.length + direct_dependents_remaining_blocked_ids.length + deferred_direct_dependent_ids.length === 0`: cancels immediately without modal friction.
   - Otherwise opens an accessible modal grouping unresolved direct `DEPENDS_ON` dependents into:
     - **Becomes unblocked now** (`direct_dependents_becoming_unblocked_ids`, when non-empty)
     - **Still blocked by other open prerequisites** (`direct_dependents_remaining_blocked_ids`, when non-empty)
     - **Paused (deferred) direct dependents** (`deferred_direct_dependent_ids`, muted section when non-empty — noting their review banner will appear if opened or resumed)
     - Plus a muted summary line when `transitive_downstream_count > 0` (*"Affects N total downstream items — direct dependents will receive a review alert"*).
   - Offers **`Cancel Item`** (commits + `[Undo]`) and **`Keep Active`**.

### 7.3 Refinement Bar Lifecycle, Mobile 2-Row Reflow & Undo (`RefinementBar`)

Implements `docs/ux-views.md` §6.2 cleanly on both 360px mobile and desktop:
- **Positioning, Persistence & Mobile Keyboard Ergonomics:**
  - Anchored at the bottom of the viewport (`role="status"` / `aria-live="polite"`), remaining mounted across segment switches (`Do Now ↔ Waiting ↔ Blocked & Parked`) until dismissed or timed out.
  - **Mobile (`< 768px`) 2-Row Reflow:** Never jams 6 controls onto one 360px line:
    - **Row 1:** Action summary with entity `<Title>` (e.g., `"Handed off Request Quotes"`) + **`[Undo]`** + **`×`**.
    - **Row 2** *(rendered when date presets, `[+ Note]`, or follow-up promotion actions apply)*: `[+2d]`, `[+1w]`, `[Pick Date]`, **`[+ Note]`** (or promotion buttons), each with `44px` minimum height and clean wrapping.
  - **Keyboard Protection on Mobile (`< 768px`):** While the inline `[+ Note]` input is focused, the fixed bottom tab bar and `+ Capture` FAB hide cleanly so the bar sits directly above the virtual keyboard with zero overlap.
- **Non-Racing Idle Timer:**
  - Starts an idle timer (`refinementAutoDismissMs`, default `8000ms`) after appearing.
  - **Pauses immediately** when the user hovers, focuses inside the bar, opens `[Pick Date]`, or opens/types inside `[+ Note]`.
  - **Stays open after completing one refinement** (e.g., tapping `[+2d]` updates Row 1 to `"Check-in set to Oct 17 · Request Quotes"`, keeps `[+ Note]` and `[Undo]` active, and restarts the idle timer only once interaction stops) so sequential `[Pick Date]` → `[+ Note]` refinements never race dismissal.
  - Closes on explicit `×` dismiss, pressing `Escape` (closing inline `[+ Note]` first if open), or when the idle timer expires with no active interaction.
- **Inline Controls & Follow-Up Promotions:**
  - **Date Presets (`Hand Off`):** **`[+2d]`** (`addDays(today, 2)`), **`[+1w]`** (`addDays(today, 7)`), **`[Pick Date]`** (compact inline `<input type="date">` saving via `updateTask` / `updateGate`).
  - **Inline Note (`[+ Note]`):** Expands a compact single-line text input + `Save` (`Enter`) + `Cancel` (`Escape`) inside Row 2, persisting via `addTimelineNote(graph, targetEntityId, text, ctx)` and showing brief `"Note added"` confirmation while keeping the bar open briefly.
  - **Follow-Up Promotions (from `TransitionStatusOutput`):**
    - `promoted_ready_ids` (first promoted parent `Task`, `Deliverable`, or umbrella `Gate`): e.g., *"All steps for `<Title>` are done (`X done, Y canceled`) — **[Mark Deliverable Done]** / **[Mark Parent Done]** / **[Unlock Gate]**"*.
    - `passive_gates_without_advances_ids`: *"Gate `<Title>` is still locked — **[Unlock Gate]** or leave in Passive Watch"*.
    - `returned_to_leaf_parent_ids`: *"All subtasks canceled — `<Title>` returned to active · **[+ Add Step]** · **[Cancel Parent]**"*.
    - `open_advances_task_ids` (when unlocking a `Gate`): *"Unlocked `<Gate>` · N advancing action(s) still open — **[Inspect]**"*.
- **Scoped In-Memory Undo (`[Undo]`):**
  - Captures `{ previousGraph, label }` before committing each triggering user mutation.
  - Sequential refinements within the same Refinement Bar session (`Hand Off → [+2d] → [+ Note]`) keep `previousGraph` anchored to the state *before the triggering 1-tap action*, so `[Undo]` cleanly reverts the bar's mutation chain (labeled via tooltip/accessible text `"Undo <triggering action>"`).
  - Clicking **`[Undo]`** persists `previousGraph` via `storage.save(..., { expected_revision: currentRevision })`, dismisses the Refinement Bar, and announces `"Undone"`.
  - Automatically cleared on external multi-tab updates (`SNAPSHOT_UPDATED`, `STORAGE_CLEARED`) or JSON import (if an inline `[+ Note]` draft is open during an external sync, the draft stays open while `[Undo]` is hidden).

---

## 8. Entity Inspection Drawer & Pluggable Capture Foundation

### 8.1 Zero-Dead-End Entity Inspection Drawer (`EntityInspectionDrawer`)

Opening any of the 6 entities renders the universal anatomy from `docs/ux-views.md` §5.2 with zero dead-end screens:
1. **Top Navigation Bar:**
   - Back button (`← Back`) visible whenever `stack.length > 1` (pops internal back-stack + browser history).
   - Desktop-only **Expand to Full Page / Collapse to Drawer** toggle.
   - Close (`×`) button (`Escape` closes).
2. **Header, Inline Title Typo-Fix & Computed Status Bar:**
   - Entity type badge (`Space`, `Gate`, `Deliverable`, `Task`, `Bundle`, `Contact`), title/name with a subtle **Edit title** pencil button. Activating edit mode renders an input paired with explicit **`Save`** and **`Cancel`** buttons (`44×44px` minimum mobile targets; `Enter` saves, `Escape` cancels; no blur-to-save race; `Save` disabled when trimmed text is empty or unchanged), saving via `update*` so typos are effortless to fix on both phone and desktop.
   - Computed priority badge showing plain-English tier (**`P0 — Urgent`**, **`P1 — High`**, **`P2 — Normal`**, **`P3 — Low`**); when `is_priority_inherited === true`, displays a clickable explanation: *"Raised to `P1` because it blocks `<Source Title>`"*.
   - Pure `blast_radius` impact breakdown (when `blast_radius.total > 0` on `Gate`/`Deliverable`/`Task`): **`Unblocks X right away · Helps move Y others`** (plus total `Z` downstream).
   - **Primary Operational Action & Inline Disabled Reasons:**
     - Active unblocked items: **`Mark Done`** / **`Unlock Gate`**, **`Hand Off`**, **`My Turn`**, or **`Resume`**.
     - Resolved items (`done`, `canceled`, `unlocked`): **`Reopen`** (calls `transitionStatus` back to `todo` / `planned` / `locked`, solving post-8s accidental tap recovery cleanly!).
     - Blocked or containment-locked items: **`Mark Done`** / **`Unlock Gate`** renders disabled with a clear **inline plain-language reason** directly beneath the action bar (e.g., *"Blocked by 1 open prerequisite and 2 locked sub-gates"* — never tooltip-only).
     - Secondary `⋯` overflow menu: **`Pause (Defer)`** and **`Cancel`** on unresolved `Deliverable`/`Task` (strictly omitted on `Gate`).
   - **`Space`-Specific Header Action:** Displays **`Filter Focus to <Space>`** button — clears any other active `Do Now` filters to `{ spaceIds: [space.id] }` while **preserving `sortMode`**, navigates to `#/focus/do-now`, and closes the mobile drawer — alongside `SpaceRollup` progress (`X / Y done`, paused count, or `"No active items"`).
3. **Contextual State & Blocking Banners (rendered when applicable):**
   - **Blocking Banner:** Plain-language breakdown of `blocking_reasons` and clickable blocker chips.
   - **Readiness / Needs Next Action Banner:** Matches strip prompts (`Mark Done` / `Unlock Gate` / `+ Add Next Step` / `Resume Deferred Step`).
   - **Paused (Deferred) Banner:** Directly deferred nodes display *"Paused (Deferred) — blocking N active items"* (if conflict) + primary **`Resume`**; effectively-deferred tasks display *"Paused via `<Cause>`"* with 1-tap jump/resume on the causing node.
   - **Prerequisite Canceled Alert:** Lists **every** active undismissed `CancellationReview` naming its canceled prerequisite, each with an individual 1-tap **`Dismiss`** button (plus a **`Dismiss all (K)`** button when `K >= 2`).
4. **Intent-Labeled Clickable Relationship Sections:**
   - Every referenced entity renders as an interactive chip that pushes onto the drawer's internal back-stack:
     - `Space` entities: **`Deliverables in this Space`**, **`Standalone Tasks`**, and **`Sub-spaces`** (with live computed status pills, guaranteeing zero dead ends when jumping via `Cmd+K`!).
     - `Blocked By` (upstream `DEPENDS_ON` targets with live status pills)
     - `Blocks / Unlocks` (direct downstream `DEPENDS_ON` dependents, highlighting unblocked-right-away vs still-blocked; auto-scrolled when opened via `Inspect Blocked (N)`)
     - `Work to Deliver This` (on `Deliverable`: `FULFILLS` tasks with status + paused badges) / `Delivers` (on `Task`: fulfilled `Deliverable`s)
     - `Actions Pushing This Gate` (on `Gate`: `ADVANCES` tasks + delegation badge) / `Pushes` (on `Task`: pushed `Gate`s + overdue badge)
     - `Subtasks` / `Sub-gates` & `Part of` (`PARENT_OF` hierarchy)
     - `Spaces` (`IN_SPACE`, plus read-only inherited space chips on `Task`s without duplicating edges)
     - `Bundles` *(Vendor combos & work batches)* (`IN_BUNDLE`, plus member list on `Bundle` with `BundleRollup` progress)
     - **`Contacts` (Interactive Linking on `Task` / `Gate`):**
       - Displays direct `HAS_CONTACT` contacts with inline Quick Contact (`WhatsApp`/`Call`/`Email`) and **`Unlink`** (`removeHasContact`).
       - On `Task`s without direct contacts, displays read-only `Bundle`-inherited contacts labeled **`From <Bundle>`** (including **every candidate** when `multiple_candidates`) with 1-tap **`Save to this task`** (`addHasContact` with `role: null`).
       - Includes a compact **`+ Link existing contact`** selector on `Task` and `Gate` (listing existing `graph.contacts`) so clicking `Assign contact` is never a dead end!
       - On `Bundle`, groups vendors read-only by `selected` / `candidate` / `rejected` (vendor-role editing stays in `#11`).
       - On `Contact`, groups linked items operationally (**Overdue**, **Waiting on Them**, **My Turn**, **Locked Gates**, **Bundles**) with Quick Contact buttons.
   - **Extension Link Slot:** `"View in Graph"` hook (`onViewInGraph(entityId)`, enabled once `#12` registers `GraphViewSlot`).
5. **Details, Metadata & Timeline Preview:**
   - Displays `description`, `execution_type`, `ball_in_court` (`My Turn` / `Waiting on External` / `Passive / Date-Driven`), `Check-In Date` (with inline quick-edit date popover), `Unlock Date`, `Bundle.kind` / `notes`, or `Contact` fields (`role_or_trade`, `phone`, `email`, `notes`).
   - **Activity Timeline Preview (read-only in `#10`, full composer in `#13`):** Displays chronological timeline entries (newest first; on `Contact`, uses `getContactAggregatedTimeline(graph, id, "all_linked")`), formatting every `SystemTimelineEvent` into clear plain English.

### 8.2 Pluggable Capture Contract & Minimal Fallback Form (`CaptureProvider`)

```ts
export interface CaptureContext {
  readonly initialEntityType?: "task" | "deliverable" | "gate" | "contact";
  readonly defaultBallInCourt?: GateBallInCourt;
  readonly fulfillsDeliverableId?: EntityId;
  readonly parentTaskId?: EntityId;
  readonly spaceId?: EntityId;
  readonly bundleId?: EntityId;
  readonly contactId?: EntityId;
}

export interface CaptureProviderContract {
  readonly openCapture: (context?: CaptureContext) => void;
}
```

- When `Focus` triggers `+ Capture`, it passes contextual defaults: e.g., from `Focus → Waiting`, `{ initialEntityType: "task", defaultBallInCourt: "external" }`; from `Needs Next Action → + Add Next Step`, `{ initialEntityType: "task", fulfillsDeliverableId }` or `{ initialEntityType: "task", parentTaskId }`.
- **`#10` Minimal Fallback Capture Modal (`QuickCaptureFallbackModal`):**
  - Pairs every entity tab and field with a crisp **1-line plain-English hint** (zero unexplained jargon):
    - **`Task`** — *"A concrete action to do, buy, or ask"* (Title required; optional `Execution Type` defaulting to **`TBD`** *"Not decided yet"*; `Priority` showing **`P0 — Urgent`**, **`P1 — High`**, **`P2 — Normal`** *(default)*, **`P3 — Low`**; `Turn`: **`My Turn`** *"You can act now"* vs **`Waiting on External`** *"Waiting on someone else"*).
    - **`Deliverable`** — *"A physical outcome or installation in the house"* (Title required; `Priority` defaulting to **`P2 — Normal`**).
    - **`Gate`** — *"An external blocker, approval, or future unlock date"* (Title required; optional `Unlock Date` — setting `Unlock Date` automatically switches `Turn` to **`Passive / Date-Driven`** *"Waits for date, no active owner"* per `docs/ux-views.md` §6.1).
  - Automatically displays and wires any inherited context chip (`Delivers: <Deliverable>` via `addFulfills`, `Part of: <Parent Task>` via `parent_id`), removable in 1 tap.
  - Validates cleanly via `#8` mutations (`createTask`, `createDeliverable`, `createGate`, `addFulfills`), resets fields on save, and closes cleanly.
  - Replaced transparently by `#13`'s full 4-entity Quick Capture drawer via `CaptureProvider` without modifying any `Focus` or Shell component.

---

## 9. Design System Tokens, Accessibility & Proposed Module Organization

### 9.1 Semantic Token Additions (`src/ui/styles/tokens.css`)

Extend the existing `tokens.css` custom properties with semantic status palettes (both light and `@media (prefers-color-scheme: dark)` modes, WCAG AA contrast `>= 4.5:1` for text):
- `--color-priority-p0`, `--color-priority-p1`, `--color-priority-p2`, `--color-priority-p3` (subtle background + crisp ink pairs)
- `--color-status-overdue-bg` / `--color-status-overdue-ink` / `--color-status-overdue-border` (urgent warning for overdue follow-ups, unsaved quota errors, and deferred conflicts)
- `--color-status-calendar-bg` / `--color-status-calendar-ink` (calm informational slate/blue for future `Unlock Date` gates — strictly distinct from warning/error tones)
- `--color-status-blocked-bg` / `--color-status-blocked-ink` (muted neutral/amber for operational blockers)
- `--color-status-ready-bg` / `--color-status-ready-ink` (positive teal for `Ready to Complete / Unlock`)
- `--color-surface-elevated` (modals, popovers, bottom sheets, refinement bar)
- Layout tokens: `--nav-rail-width: 220px`, `--drawer-width: 420px`, `--bottom-nav-height: 56px`, `--touch-target-min: 44px`

### 9.2 Accessibility Contract
- Segment navigation uses proper `role="tablist"`, `role="tab"` (`aria-selected`), and `role="tabpanel"` (`aria-labelledby`).
- Collapsible sections (`Upcoming / Waiting for Date`, `Passive Watch`, `Deferred`), strip headers, and `"Show all N"` toggles use native `<button aria-expanded={...} aria-controls={...}>`.
- Modals, Filter Bottom Sheet, Mobile Quick Contact Sheet, Quick Search, and Mobile Inspection Drawer trap focus, restore focus to the triggering element on close, and close on `Escape`.
- All icon-only buttons carry explicit `aria-label` attributes; status indicators never rely solely on color (always paired with text/icon).
- Mobile quick-action buttons and Refinement Bar controls enforce `min-width: 44px; min-height: 44px`.

### 9.3 Proposed Module Organization (`src/ui/`)

```text
src/ui/
├── App.tsx                           # Root wiring CasaOpsAppProvider, Shell, Router & Slots
├── state/
│   ├── CasaOpsAppProvider.tsx        # StorageAdapter binding, deriveGraphState, unsavedState guard, today rollover, undo, refinement bar
│   ├── useTodayDate.ts               # visibilitychange / focus / midnight localDateClock hook
│   └── sampleHousehold.ts            # Anonymized demo household fixture for "Load Sample Household"
├── routing/
│   └── hashRouter.ts                 # Lightweight subpath-safe hash parser/serializer & pushState/popstate hook
├── format/
│   ├── dates.ts                      # Pure UTC IsoDate diff & deterministic relative date formatters
│   ├── contacts.ts                   # Pure WhatsApp / tel / mailto URL sanitization & channel builder
│   └── labels.ts                     # Canonical plain-English UI vocabulary (entity hints, turn, execution_type, statuses, timeline)
├── shell/
│   ├── AppShell.tsx                  # Mobile bottom tabs + FAB (keyboard-aware) / Desktop left rail + Utility Header
│   ├── QuickSearchModal.tsx          # Cmd+K instant search across all 6 entities (including resolved items, Space/Contact prefix boost)
│   ├── DataBackupMenu.tsx            # Freshness status, Unsaved indicator, gentle nudge, Export JSON, rollback, demo reset & Clear
│   ├── ImportBackupModal.tsx         # 4-step safe JSON import flow with plain-English error lead & side-by-side preview
│   └── StorageRecoveryView.tsx       # Guided recovery screens (corrupt, unsupported version, migration failed, upgrade blocked)
├── focus/
│   ├── filters.ts                    # Pure FocusFilterState types, matching logic, countActiveFilters, stale-ID pruning, sessionStorage
│   ├── FocusView.tsx                 # Segment tablist + conditional header badges + Empty Onboarding card + demo banner
│   ├── DoNowSegment.tsx              # 3 collapsible top strips (mobile density guard + cap 3 + Show all) + Actionable Now list
│   ├── WaitingSegment.tsx            # Waiting on Third Parties (delegated gate check-in) + Upcoming Dates + Passive Watch
│   ├── BlockedSegment.tsx            # Blocked list (deduplicated explainable root blockers) + Deferred (conflict auto-expand)
│   ├── QueueRow.tsx                  # Responsive 2-zone row (mobile bottom strip / desktop inline bar) + breadcrumbs
│   ├── FilterBar.tsx                 # Desktop inline toolbar + Mobile pinned Filters/Clear + quick chips + Filter Bottom Sheet
│   └── QuickContactSheet.tsx         # Mobile bottom sheet (75dvh) / Desktop popover for WhatsApp/Call/Email + "Save to this task"
├── overlays/
│   ├── EntityInspectionDrawer.tsx    # Responsive full-page / side drawer: back-stack, Reopen, inline title fix, Space filter, Contact linker
│   ├── RefinementBar.tsx             # Non-racing 2-row mobile bar: date presets, inline [+ Note], promotions, scoped [Undo]
│   ├── ImpactConfirmDialogs.tsx      # DeferImpactDialog ("Keep Active"), CancelImpactDialog, EmptyDeliverableDoneDialog, RollbackConfirmDialog
│   └── QuickCaptureFallbackModal.tsx # Minimal pluggable capture modal with plain-English hints (replaced by #13)
└── styles/
    ├── tokens.css                    # Semantic light/dark design tokens
    └── global.css                    # Base resets & focus-visible styles
```

- **Runtime Dependency Addition:** Add `lucide-react` to `package.json` `dependencies` (sole UI runtime addition; tree-shaken).

---

## 10. Acceptance Criteria & TDD / RTL Test Matrix

Implementation under Issue `#10` must follow strict Red → Green → Refactor TDD using Vitest + React Testing Library (`@testing-library/react`, `@testing-library/user-event`), achieving **≥ 80% global statement, branch, function, and line coverage** (while keeping `src/domain/` ≥ 90%), and passing `npm run check`, `npm run typecheck`, `npm run test:coverage`, and `VITE_BASE_PATH=/CasaOps/ npm run build`.

1. **AC-1 (Responsive App Shell, Hash Routing & History Back-Stack):** Renders mobile bottom tabs (`Focus`, `Explore`, `Graph`) + `+ Capture` FAB and desktop left rail + header without horizontal overflow; hash routing defaults unknown/empty hashes to `#/focus/do-now` via `replaceState`, switches cleanly across `#/focus/do-now`, `#/focus/waiting`, `#/focus/blocked`, `#/explore`, and `#/graph`, preserves subpath compatibility (`VITE_BASE_PATH`), and uses `pushState`/`popstate` so browser Back pops the Inspection Drawer back-stack cleanly.
2. **AC-2 (Segment Badges, Collapsible Top Strips & Mobile Density Guard):** Displays conditional `Waiting · N overdue` and `Blocked & Parked · N conflicts` badges strictly matching `derived.focus_badges`. Renders all 3 top strips (`Ready to Complete / Unlock`, `Needs Next Action`, `Prerequisite Canceled — Review`) only when non-empty; supports 1-line header collapse (`aria-expanded`), 3-row inline cap with `"Show all N"` / `"Show fewer"`, mobile auto-collapse beyond the first strip when total strip count `> 4`, and **`Always shown`** cue when *Actionable Now* filters are active (never filtering strip items).
3. **AC-3 (`Needs Next Action` & Anti-Blind-Dismiss `Prerequisite Canceled — Review`):** In *Needs Next Action*, `no_delivery_step_yet` shows `"0 delivery steps · N prep done"`, `+ Add Next Step`, and confirmed `Mark Done`; `stalled_on_deferred_work` hides `Mark Done`, resolves effectively-deferred steps to their directly deferred root causes (`Task → "todo"`, `Deliverable → "planned"`), and supports 1-tap `Resume Deferred Step` (1 root cause) or chooser/drawer (> 1) on both `Deliverable`s and stalled parent `Task`s. In *Prerequisite Canceled — Review*, displays still-blocked active dependents, offers 1-tap **`Dismiss`** when `K === 1`, and renders **`Review (K)`** opening Drawer per-alert + explicit `Dismiss all (K)` when `K >= 2`.
4. **AC-4 (`Actionable Now` Sorting, Pinned Mobile Filters & `sessionStorage`):** Verifies `Priority First` vs `Most Unlocks First` delegates to `sortActionableNow` (showing `Unlocks 1` under `Most Unlocks First`); verifies multi-select **OR within dimension / AND across dimensions** across `execution_type` (incl. `TBD`), `Space` (tree-indented picker + parent subtree expansion), `Bundle` (with plain-language hint), `Contact`, `Priority` (`P0 — Urgent`..`P3 — Low`), and `Unlocks 2+`; verifies pinned mobile `Filters (N)` (counting all active filter criteria, excluding sort) + `Clear all` (preserving `sortMode`), per-segment `sessionStorage` persistence, stale-ID pruning, muted **`Recently completed (N)`** footer link (when `N > 0`), and distinct empty copy when strips have items vs zero items.
5. **AC-5 (`Waiting`, Delegated Overdue `Gate` Check-In, Contact Fallback & Collapsible Filter Scope):** Pins overdue items using `effective_overdue_date` (`Overdue Xd · via <Gate>` when overdue solely via pushed gate), and verifies `Check-In` targets `updateGate` directly when 1 pushed gate is the sole overdue cause or offers atomic multi-target checkboxes when both task and gate(s) are overdue. Verifies direct contacts, `From <Bundle>` fallback, `N candidate vendors in <Bundle>` / `Vendors (N)`, and `Assign contact`. Verifies `Waiting` filters also apply to *Upcoming / Waiting for Date* (`X sub-gates left` or `All sub-gates unlocked` on umbrellas) and *Passive Watch* (with plain-English explainer) while keeping calm calendar styling and auto-expand rules intact.
6. **AC-6 (`Blocked & Parked`, Deduplicated Root Blockers & Paused/Deferred Conflicts):** Renders all 4 blocker categories plus `+K more`, deduplicated dual-blocked `Gate` date chips, **`Waiting on X sub-gates`** umbrella badges, and working **`Hide date-only waits`** / **`Blocked by`** filters (applying common filters to *Paused (Deferred)* while keeping date/blocker filters `Blocked`-only). Auto-expands *Paused (Deferred)* on active conflicts, pins conflicting nodes with `"Blocking N active item(s)"`, and distinguishes directly paused (`Resume`) vs effectively-deferred tasks (`Paused via <Cause>`).
7. **AC-7 (1-Tap Actions, Impact Confirmations, Mobile 2-Row Refinement Bar, `Reopen` & `[Undo]`):** Verifies optimistic 1-tap `Done / Unlock`, `Hand Off`, `My Turn`, `Check-In`, and `Dismiss`, plus Drawer **`Reopen`** (`transitionStatus` + `auto_reopened_ids` feedback) after Undo expires. Verifies `DeferImpactDialog` (`Keep Active` abort) and `CancelImpactDialog` (including deferred direct dependents). Verifies Refinement Bar 2-row 360px reflow, hiding mobile nav/FAB while `[+ Note]` is focused, staying mounted across segment switches, pausing auto-dismiss during `[Pick Date]` / `[+ Note]`, rendering `TransitionStatusOutput` promotions with entity titles, and reverting cleanly on scoped `[Undo]`.
8. **AC-8 (Quick Contact Responsive Sheet & URL Sanitization):** Verifies `buildContactChannels` produces safe `https://wa.me/<digits>`, `tel:`, and `mailto:` hrefs and rejects unsafe inputs; verifies mobile renders a viewport-safe bottom sheet (`75dvh`) and desktop an anchored popover; verifies **`Save to this task`** (`addHasContact`, `role: null`) keeps the sheet open for immediate outreach while launching WhatsApp/Call/Email closes it cleanly.
9. **AC-9 (Zero-Dead-End Entity Inspection Drawer, Recently Completed & Quick Search Ranking):** Verifies `Cmd/Ctrl+K` searches all 6 entity types (including resolved items), boosts `Space`/`Contact`/`Bundle` prefix matches ahead of `Task`s, and displays **"Recently Completed & Canceled"** (top 8 by descending `Date.parse(updated_at)`, tie-break `id`, with 1-tap `Reopen` and inspect) when query is empty. Verifies Drawer displays plain-English priority + elevation source, impact breakdown (`Unblocks X right away · Helps move Y others`), inline disabled reasons on blocked actions, inline title typo-fix with explicit `44px` `Save`/`Cancel` buttons (`update*`), `Space` items + **`Filter Focus to <Space>`** (clearing other `Do Now` filters while keeping `sortMode`), `Task`/`Gate` existing-contact linker (`addHasContact`/`removeHasContact`) + per-candidate **`Save to this task`**, and internal back-stack navigation across entities.
10. **AC-10 (Data & Backup Menu, Plain-English Import Errors & Reversible Rollback):** Verifies **Data & Backup** header triggers (mobile `44×44px` icon + nudge dot with descriptive `aria-label`; desktop pill), live `"N changes since last backup"` copy, **`Save Backup File (JSON)`** download, plain-English invalid import lead above expandable technical details, side-by-side preview + older-backup warning + `current_state === "valid"` safety-download default (with optional raw recovery export on `"corrupt"`/`"migration_failed"` and blocked commit on `"unsupported_version"`), **`Restore Previous Data`** directly in the post-import toast, confirmation before rollback overwrites newer edits, session-only volatile rollback copy, and `REVISION_CONFLICT` handling across import, rollback, and clear.
11. **AC-11 (`StorageAdapter` Resilience, `QUOTA_EXCEEDED` Dirty Guard, Draft Preservation & `today` Rollover):** Verifies `QUOTA_EXCEEDED` sets `unsavedState`, switches header pill to **`Unsaved`**, blocks silent `SNAPSHOT_UPDATED` overwrites, and provides **`Retry Save`**, **`Download Unsaved Backup`**, and **`Discard & Reload`**. Verifies normal external `SNAPSHOT_UPDATED` reloads cleanly while preserving open capture/note/title drafts, handles `REVISION_CONFLICT`, shows guided recovery screens on `CORRUPT_STORED_DATA` / `UNSUPPORTED_SCHEMA_VERSION`, omits empty volatile `Save Backup File` prompt, and recomputes queues on `visibilitychange`/`focus`/midnight `today` rollover.
12. **AC-12 (Plain-Language Onboarding, Sample Household Demo & Fallback Capture):** Verifies honest Empty State copy, plain-English hints in `QuickCaptureFallbackModal` (`Task`/`Deliverable`/`Gate`, `P0 — Urgent`..`P3 — Low`, `TBD`, `Turn`), `+ Add Next Step` auto-wiring `FULFILLS`, and **`Load Sample Household`** setting the UI-only demo flag (`Sample household (demo) · Clear sample data` banner + persistent **Data & Backup** `Clear sample data` skipping unmodified-demo export prompts).

# CasaOps — Progress Indicators for JSON Import, Initial Sign-In, Cloud Sync & Local Boot Specification

**Status:** Approved for Implementation (Issue `#95` — validated via `feature-validation-loop`)  
**Scope:** Shared UI progress primitives, staged JSON household backup import & post-import cloud upload progress, first-time sign-in & initial household sync loading across all pillars, header & mobile sync activity feedback, `SyncModal` busy action states, and local startup progress.  
**Related Specs:** [docs/design-system.md](../design-system.md), [docs/ux-views.md](../ux-views.md), [docs/specs/local-storage-and-backup.md](./local-storage-and-backup.md), [docs/specs/client-side-sync.md](./client-side-sync.md).

---

## 1. Goal & Principles

Long-running startup, JSON household backup import, Google sign-in, and Cloud Sync operations currently either disable buttons silently (`isBusy`) or collapse to a static icon on mobile viewports—making CasaOps appear frozen, broken, or unexpectedly empty on slow connections or large backups.

This specification defines a calm, uniform, accessible progress feedback architecture across every slow storage, import, authentication, and sync transition:

1. **Zero Domain Bloat:** `src/domain/` and `SnapshotEnvelope` remain 100% pure and untouched (zero UI, timer, phase, or conflict-context flags in `src/domain/`). All progress semantics live in `src/storage/` (sync phase metadata + bounded deadline tracking) and `src/ui/` (shared progress primitives and view wiring).
2. **One Shared Visual Primitive:** Every progress indicator in CasaOps consumes one canonical component module (`src/ui/components/ProgressIndicator.tsx`) using design tokens from `src/ui/styles/tokens.css`, guaranteeing light/dark parity, WCAG AA contrast, and unmistakable `prefers-reduced-motion` visuals.
3. **Honest Staged Copy & Consistent Nouns (No Fake Percentages):** Never fabricate `0% → 99%` percentages for indeterminate operations. Display plain homeowner copy describing the active step, using **`household`** and **`household backup`** consistently across all messages and avoiding developer jargon (`IndexedDB`, `Firestore`, `local storage`, `SHA-256`, `revision`).
4. **Single-Focus, Zero-Layout-Shift Feedback:** Background Cloud Sync pushes/pulls never interrupt typing, drawers, or scrolling with modal dialogs or header height changes. Full-canvas loading applies **only** when the device has no user-owned household data to show yet (startup or initial cloud pull on an empty/untouched demo device), and suppresses competing header animations while displayed.
5. **Bounded Waits, Safe Interruptibility & Honest Recovery:** Every progress state has explicit elapsed-time reassurance (`3_000 ms` startup, `5_000 ms` Cloud Sync), a bounded total `15_000 ms` network deadline, clear escape hatches where safe (`Cancel`, `Continue in Background`, `Try Again`, `Use Offline for Now`, `Sign Out`), and zero silent data loss.
6. **100% Offline-First Parity:** When Cloud Sync is unconfigured (`sync.status === "unconfigured"`), header sync indicators remain absent and Phase 1 `Data & Backup` appearance is preserved, while `ImportBackupModal` and startup loading still receive full progress feedback.

---

## 2. Shared UI Primitive Contract (`src/ui/components/ProgressIndicator.tsx`)

All progress UI across `ImportBackupModal`, `AppShell`, `DataBackupMenu`, `FocusView`, `SyncModal`, and `StorageRecoveryView` must use these three composable primitives instead of ad-hoc spinners or inline bars:

### 2.1 `ProgressSpinner`
- **Props:**
  - `size`: `"sm"` (`16px`, inline buttons & status lines) | `"md"` (`20px`, header trigger & popover cards) | `"lg"` (`28px`, full-canvas loading cards).
  - `tone`: `"inherit"` (matches button/pill `currentColor`) | `"info"` (`--color-status-calendar-ink`) | `"accent"` (`--color-accent`).
  - `className?: string`
- **Behavior & Semantics:**
  - Always renders `aria-hidden="true"` (screen-reader meaning comes from its parent button label, `aria-label`, or sibling `role="status"` text).
  - Standard motion: smooth `360deg` CSS rotation (`0.9s linear infinite`) on a crisp 270-degree stroke arc (`svg` with `stroke="currentColor"`).
  - **Reduced-motion contract (`@media (prefers-reduced-motion: reduce)`):** Because `src/ui/styles/global.css` clamps CSS animations to `0.01ms` / `1` iteration, `ProgressSpinner` never renders blank or collapses into an ambiguous dot. Under reduced motion, inline spinners render a crisp static opposing-arrows sync motif (paired with active stage text like `"Checking…"` / `"Syncing…"`), while the compact `44×44` mobile header trigger uses a dedicated recognizable Cloud-plus-badge cue (see §4.3).

### 2.2 `IndeterminateProgressBar`
- **Props:**
  - `variant`: `"hairline"` (`3px` height, flush edge bar) | `"inline"` (`4px` height, `border-radius: 999px` bar inside cards/modals).
  - `label`: accessible string describing the active stage (e.g., `"Syncing household"`, `"Saving household backup to this device"`).
  - `className?: string`
- **Behavior & Semantics:**
  - Renders `role="progressbar"`, `aria-label={label}`, `aria-valuetext={label}`, and **omits** `aria-valuenow`, `aria-valuemin`, and `aria-valuemax` so assistive technologies announce an indeterminate busy operation rather than `0%`.
  - Track color: `--color-status-calendar-bg` with subtle border definition (`--color-status-calendar-border` on `inline`; crisp track contrast on `hairline`).
  - Indicator fill color: `--color-status-calendar-ink`.
  - Standard motion: GPU-friendly `transform: translateX(...)` sliding sweep across the track (`1.4s ease-in-out infinite`).
  - **Reduced-motion contract (`@media (prefers-reduced-motion: reduce)`):** Disables horizontal sliding and renders a **static ~40% centered pill segment** (`width: 40%; margin-inline: auto;`) inside the clearly visible track—**never** `100%` width, so the bar clearly reads as *in progress* rather than *100% complete* or a plain decorative border.

### 2.3 `StageStatusPanel`
- **Props:**
  - `message`: concise active stage copy (e.g., `"Checking household backup…"`).
  - `detail?`: optional muted reassurance or slow-connection note (e.g., `"Still working — waiting for Cloud Sync…"`).
  - `showBar?`: boolean (default `true`; renders `IndeterminateProgressBar` `variant="inline"` beneath the label row).
  - `compact?`: boolean (default `false`; tight padding for popovers and modal headers).
- **Behavior & Semantics:**
  - Container carries `role="status"`, `aria-live="polite"`, `aria-atomic="true"`, and `aria-busy="true"`.
  - Uses `--color-status-calendar-bg`, `--color-status-calendar-ink`, and `--color-status-calendar-border` (WCAG AA ≥ 4.5:1 verified in both light and dark themes).
  - Text wraps cleanly on `360px` viewports with `min-width: 0` (zero horizontal overflow).

---

## 3. Storage & Coordinator Phase Contracts (`src/storage/` & `src/ui/state/`)

### 3.1 `SyncActivityPhase`, `cancelSignIn()`, and Bounded Initial-Sync Deadline (`src/storage/`)

Extend `SyncStateSnapshot` (`src/storage/syncAdapter.ts`) with an explicit activity phase and extend `SyncCoordinatorOptions` with an optional injectable millisecond clock (`nowMs?: () => number`, defaulting to `() => Date.now()`) for deterministic Vitest fake-timer tests:

```ts
export type SyncActivityPhase =
  | "idle"
  | "signing_in"           // Waiting for Google sign-in window / auth handshake
  | "checking_access"      // Loading authorized households for the signed-in account
  | "pulling_household"    // Downloading household from Cloud Sync
  | "applying_local"       // Validating, migrating, and saving downloaded household on this device
  | "uploading_household"; // Uploading household to Cloud Sync
```

**Transition & Timeout Invariants in `SyncCoordinator` (`src/storage/syncCoordinator.ts`):**
1. **Cancelable `signIn()` (`SyncCoordinator.cancelSignIn()`):**
   - `signIn()` captures `const epoch = this.authEpoch` before awaiting `this.syncAdapter.signIn()` and sets `{ status: "connecting", activity_phase: "signing_in", last_error: null }`.
   - `cancelSignIn()` (valid only while `activity_phase === "signing_in"` and `user === null`) increments `this.authEpoch += 1` and immediately resets `{ status: "local_only", activity_phase: "idle", is_initial_pull_loading: false, last_error: null }`.
   - Any late resolution or rejection from the cancelled `syncAdapter.signIn()` promise checks `if (this.disposed || epoch !== this.authEpoch) return` and exits silently. If the user actually finishes signing in inside a backgrounded browser window later, Firebase's `subscribeAuth` listener remains authoritative and cleanly initiates `discoverHouseholdsForUser()`.
2. **Early `is_initial_pull_loading`, Bounded Total `15_000 ms` Budget & `SyncCoordinator.retryInitialSync()`:**
   - When `executeDiscoverHouseholds()` begins on an empty or untouched-demo device (`!local.has_data || is_unmodified_demo` with no active household loaded yet), set `{ status: "connecting", activity_phase: "checking_access", is_initial_pull_loading: true, last_error: null }` **immediately**—eliminating any empty-workspace flash between Google sign-in and household download.
   - Compute a single shared deadline `deadlineMs = this.nowMs() + this.requestTimeoutMs` (`15_000 ms` total) and pass it from `executeDiscoverHouseholds()` → `activateHousehold()` → `executeSyncCore()` whenever `is_initial_pull_loading === true`.
   - Each remote await inside that initial-load chain calls a cancellable `this.withTimeout(promise, Math.max(1, deadlineMs - this.nowMs()), cancelSignal)` handle, guaranteeing the entire initial household load (`checking_access` + `pulling_household`) is bounded to **one `15_000 ms` budget** rather than chaining into a `30_000 ms+` hang.
   - **`retryInitialSync(): Promise<Result<void, SyncError>>`:** Required so the `5_000 ms` **`Try Again`** button supersedes an in-flight stalled discovery/pull instead of deduplicating behind `inFlightDiscovery` or queuing behind `inFlightPromise` / `exclusiveTail` / Web Lock `casaops-cloud-sync`. When called while `this.state.user !== null` and `this.state.is_initial_pull_loading === true`, `retryInitialSync()`:
     1. Aborts the active initial-load `withTimeout` cancellation handle so the stalled remote await settles immediately (releasing `inFlightDiscovery`, `inFlightPromise`, `exclusiveTail`, and the Web Lock without waiting out the remaining timeout window),
     2. Increments `this.authEpoch += 1` (and `this.sessionEpoch += 1` if a household session was already activated) so any late resolution/rejection from the superseded attempt is ignored silently, and
     3. Immediately starts a fresh `discoverHouseholdsForUser(user, this.authEpoch)` (or `executeSyncCore` when `active_household` is already confirmed) with a **brand-new `15_000 ms` deadline** while keeping `is_initial_pull_loading: true`.
3. **Pull, Local Apply & Push Phases:**
   - Before `pullRemoteState(...)`: `status: "syncing"`, `activity_phase: "pulling_household"`.
   - Before validating/migrating/writing remote snapshot via `storage.applyRemoteSnapshot(...)`: `activity_phase: "applying_local"`.
   - Before `pushRemoteState(...)`: `status: "syncing"`, `activity_phase: "uploading_household"`.
4. **Terminal / Idle Resets & Epoch Safety:**
   - Every transition to `"unconfigured"`, `"local_only"`, `"access_pending"`, `"household_select"`, `"initial_link"`, `"synced"`, `"offline_pending"`, `"conflict"`, or `"error"` resets `activity_phase: "idle"` and `is_initial_pull_loading: false`.
   - Stale completions from superseded `authEpoch` or `sessionEpoch` never overwrite live `activity_phase` or leave `is_initial_pull_loading: true`.

### 3.2 `ImportProgressStage`, Paint Yield & Sync UI Coordination Contract (`src/ui/`)

Define explicit import stages in `src/ui/shell/ImportBackupModal.tsx`:

```ts
export type ImportProgressStage =
  | "reading_file"          // Reading selected .json file text (cancelable)
  | "validating_backup"     // Parsing, validating schema/DAG, migrating, and building preview
  | "disconnecting_sync"    // Disconnecting Cloud Sync prior to local-only import
  | "exporting_safety_copy" // Downloading safety copy of current household before replacing
  | "saving_local"          // Saving imported household on this device
  | "uploading_cloud";      // Uploading imported household to Cloud Sync (backgroundable)
```

- **Stage Callback on `commitImportJson` (`CasaOpsAppProvider`):** Accept optional `onStageChange?: (stage: "exporting_safety_copy" | "saving_local") => void` so `ImportBackupModal` transitions honestly between safety-copy download and local save.
- **Main-Thread Paint Yield:** Before CPU-bound JSON parsing / 4-phase graph validation in `previewImportJson` or `commitImportJson`, set the stage state and yield one paint tick (`requestAnimationFrame` with `setTimeout(..., 0)` fallback in non-browser tests) so the browser paints the progress indicator before main-thread parsing runs.
- **UI-Only Sync Context Extensions (`CasaOpsSyncContext`, zero `src/domain/` changes):**
  1. `cancelSignIn(): void` and `retryInitialSync(): Promise<boolean>` — delegate directly to `SyncCoordinator.cancelSignIn()` and `SyncCoordinator.retryInitialSync()`.
  2. `getLatestSyncSnapshot(): SyncStateSnapshot` — reads `coordinatorRef.current?.getSnapshot() ?? syncRef.current` so `ImportBackupModal` **never** reads a stale closed-over React `sync` value after `await syncNow()`.
  3. `postImportConflictContext: boolean` + `setPostImportConflictContext(active: boolean)` — armed at the start of `runPostImportCloudUpload(seq)` (covering **both** the initial `sync_all` upload AND in-modal **`Retry Cloud Upload`**) and whenever `markBackgroundImportUpload()` is called on **`Continue in Background`** or **`Retry Upload`**; **never cleared by `Decide Later` / closing `SyncModal`** while `sync.conflict !== null`. Cleared automatically **only** when:
     ```ts
     sync.status === "synced" ||
     sync.status === "local_only" ||
     sync.status === "unconfigured" ||
     (sync.conflict === null &&
       !backgroundImportUploadPending &&
       sync.status !== "syncing" &&
       sync.status !== "connecting")
     ```
     Because `runPostImportCloudUpload(seq)` explicitly re-arms `setPostImportConflictContext(true)` before every `await syncNow()`, `SyncModal` always identifies `"This Device"` as the newly imported household—even after in-modal `Retry Cloud Upload`, clicking `Continue in Background`, tapping `Retry Upload`, or dismissing and reopening `Two Versions Found`.
  4. `backgroundImportUploadPending: boolean`, `backgroundImportUploadNotice`, `markBackgroundImportUpload()`, and `dismissBackgroundImportUploadNotice()` — armed only when the user clicks **`Continue in Background`** during `uploading_cloud` (or **`Retry Upload`** from the resulting banner, which also re-arms `postImportConflictContext`). One reactive `useEffect` watches `sync.status`, ignores `"connecting"` / `"syncing"`, and clears `backgroundImportUploadPending = false` on the **first** terminal status (preventing double-firing):
     - `"conflict"` / `"initial_link"` → defers to `SyncModal` (with `postImportConflictContext` intact) with no duplicate banner.
     - `"offline_pending"` / `"error"` (including `PAYLOAD_TOO_LARGE_FOR_SYNC`) → sets `backgroundImportUploadNotice` so `AppShell` renders an actionable dismissible banner (see §4.1).
     - `"synced"` / `"local_only"` / `"unconfigured"` → clears cleanly.
  5. `requestOpenDataBackupMenu()` (or shared UI callback) — lets a non-retryable background-upload notice (such as the 900 KB limit) open the `Data & Sync` popover directly in one tap.
- **Sequence Guard (`opSeqRef`):** Track an incrementing `opSeqRef` inside `ImportBackupModal`; cancelling `reading_file`, clicking `Continue in Background`, or unmounting increments `opSeqRef.current` so late async callbacks inside the modal are discarded cleanly.

---

## 4. Detailed Feature Flows & Copy

### 4.1 JSON Household Backup Import (`ImportBackupModal`)

#### Phase A — Select & Validate (Step 1 of 4)
- **File selection (`handleFileChange`):**
  1. Immediately enters `stage = "reading_file"` (`"Reading household backup file…"`).
  2. **`reading_file` is cancelable:** `Cancel`, `X`, and `Escape` remain enabled during `reading_file`. Cancelling increments `opSeqRef.current`, clears `stage` and the selected file input, and discards any late `readFileText()` completion.
  3. On read failure, clears `stage` and displays the existing `role="alert"` error box (`"Could not read selected file."`).
  4. Once file text is read (and `seq === opSeqRef.current`), transitions to `stage = "validating_backup"` (`"Checking household backup…"`), locks dismiss controls (`X`, `Cancel`, backdrop, `Escape`), yields one paint tick, and awaits `previewImportJson(text)`.
- **Pasted JSON (`Validate Backup` button):**
  1. Immediately enters `stage = "validating_backup"` (`"Checking household backup…"`), locks dismiss controls, yields one paint tick, and awaits `previewImportJson(rawJson)`.
- **Visual Presentation:**
  - Dialog container sets `aria-busy={stage !== null}`.
  - Renders `StageStatusPanel` prominently inside `.body`.
  - Primary button displays `<ProgressSpinner size="sm" />` + `"Checking…"` while active.
  - On validation error: clears `stage` immediately and renders the existing plain-English alert box + expandable Technical details.

#### Phase B — Commit & Post-Import Cloud Upload (Steps 2–4)
Clicking **Replace Local Data**, **Disconnect Sync & Import Locally**, or **Import & Sync to All Devices** executes only the applicable stages in order:

| Stage | When Shown | Stage Panel Message (`0 ms` initial) | Active Button Label |
| :--- | :--- | :--- | :--- |
| `disconnecting_sync` | `mode === "disconnect_local"` | `"Disconnecting Cloud Sync…"` | `"Disconnecting…"` |
| `exporting_safety_copy` | `exportCurrentFirst === true` & `current_state === "valid"` | `"Downloading safety copy of your current household…"` | `"Saving safety copy…"` |
| `saving_local` | All commit modes | `"Saving household backup to this device…"` | `"Importing…"` |
| `uploading_cloud` | `mode === "sync_all"` after local commit succeeds | `"Saved on this device — uploading household to Cloud Sync…"` | `"Uploading…"` |

- Dismiss controls (`X`, `Cancel`, backdrop, `Escape`) stay locked during `disconnecting_sync`, `exporting_safety_copy`, and `saving_local`.
- **During `uploading_cloud` (local household already saved safely at `0 ms`!):**
  - The `StageStatusPanel` immediately confirms `"Saved on this device — uploading household to Cloud Sync…"` right at `0 ms` so `Continue in Background` feels unmistakably safe without waiting 5 seconds.
  - Display a calm secondary **`Continue in Background`** button (`>= 44px`) in the footer alongside the disabled uploading status button. Clicking `Continue in Background`:
    1. Increments `opSeqRef.current`,
    2. Arms `markBackgroundImportUpload()` (keeping `postImportConflictContext = true`), and
    3. Closes `ImportBackupModal`—letting the header hairline bar + spinning icon track the upload while keeping the `"Backup imported"` notice and `"Restore Previous Data"` undo action intact.
  - **At `5_000 ms` elapsed in `uploading_cloud`:** Update `StageStatusPanel`'s detail line to `"Still working — waiting for Cloud Sync. Your household is already saved on this device."`

#### Backgrounded Post-Import Upload Failure Handoff (`AppShell.banners`)
If the user clicked **`Continue in Background`** and the in-flight upload settles into `"offline_pending"` or `"error"`, `AppShell` renders a calm, dismissible inline banner in its top `.banners` slot (normal flow—zero new `position: fixed` overlays, never overlapping `PwaUpdateBanner` or `"Restore Previous Data"`):
- **Retryable (`offline_pending`, `TIMEOUT`, `NETWORK_ERROR`):**
  - Message: `"Household backup saved on this device — Cloud Sync is paused."`
  - Actions (`>= 44px`): **`Retry Upload`** (re-arms `markBackgroundImportUpload()` and `postImportConflictContext`, then calls `syncNow()`) + **`Dismiss`**.
- **Size limit (`PAYLOAD_TOO_LARGE_FOR_SYNC`):**
  - Message: `"Household backup saved on this device, but exceeds Cloud Sync's 900 KB limit. Shorten long notes or remove old items to resume Cloud Sync."`
  - Actions (`>= 44px`): **`Open Data & Sync`** + **`Dismiss`**.
- **Other non-retryable sync error:**
  - Message: `"Household backup saved on this device — Cloud Sync couldn't upload yet."` + concise error reason.
  - Actions (`>= 44px`): **`Open Data & Sync`** + **`Dismiss`**.

#### Unified In-Modal Post-Import Cloud Upload Outcome Handler (`runPostImportCloudUpload`)
Both the initial `mode === "sync_all"` commit and **`Retry Cloud Upload`** execute the exact same `runPostImportCloudUpload(seq)` helper, which **first re-arms `setPostImportConflictContext(true)`**, enters `stage = "uploading_cloud"`, awaits `syncNow()` (or inspects an already-open conflict), checks `seq === opSeqRef.current`, and reads **`getLatestSyncSnapshot()`**:

1. **Cloud Upload Succeeded (`latest.status === "synced"`):**
   - Closes `ImportBackupModal` cleanly (`postImportConflictContext` clears automatically via reactive invariant).
   - The existing `"Backup imported"` notice (with `"Restore Previous Data"` whenever `preImportBackupSaved` is true) remains visible.
2. **Remote Conflict Detected (`latest.status === "conflict"` or `latest.conflict !== null`):**
   - Keeps `postImportConflictContext = true`, closes `ImportBackupModal` immediately, and calls `reopenSyncConflict()` so `SyncModal` (`Two Versions Found`) opens cleanly with zero stacked modals.
   - `pre_import_backup` remains untouched in `Data & Sync → Restore Previous Data`.
3. **Cloud Upload Paused, Offline, Timed Out, or Failed (`offline_pending`, `error`, or `syncNow()` returns `false`):**
   - Because local save **already succeeded**, CasaOps never rolls back local data or shows `"Import failed"`.
   - Clears `stage` and renders the **Local Saved / Cloud Pending** completion view inside `ImportBackupModal`:
     - Lead: `"Household backup saved on this device."`
     - Specific cloud explanation:
       - If `offline_pending` or network/timeout error: `"Cloud Sync is paused while offline or waiting for a connection. Your imported household is active here and will sync automatically when you're back online."`
       - If `PAYLOAD_TOO_LARGE_FOR_SYNC`: `"Saved on this device, but your household backup exceeds Cloud Sync's 900 KB limit. Shorten long notes or remove old items to resume Cloud Sync."`
       - Other sync error: `"Your imported household is active on this device, but couldn't upload to Cloud Sync yet."` + concise `latest.last_error.message`.
     - **Undo reassurance (shown whenever `preImportBackupSaved === true`):** `"Need to undo? Your previous household is still available in Data & Sync → Restore Previous Data."`
     - Footer actions (`>= 44px`):
       - **`Done`** (closes modal; `"Backup imported"` notice with `"Restore Previous Data"` stays active when `preImportBackupSaved === true`).
       - **`Retry Cloud Upload`** (shown when error is retryable, e.g., `offline_pending` / `TIMEOUT` / `NETWORK_ERROR`; calls `runPostImportCloudUpload(seq)`, which re-arms `setPostImportConflictContext(true)` before retrying).
   - `Escape`, `X`, and backdrop click are re-enabled in this state and act identically to **`Done`**.
4. **Local `REVISION_CONFLICT` during `saving_local`:**
   - Clears `stage`, refreshes preview via `reloadFromStorage()` + `previewImportJson(rawJson)`, and displays the existing `"Data changed in another window — preview refreshed. Review and confirm again."` warning.

---

### 4.2 First-Time Sign-In, Initial Cloud Sync & Returning-Device Reconnect (Mobile + Desktop)

#### Sign-In Button Progress & Mobile Cancel Escape Hatch (`activity_phase === "signing_in"`)
- Across all three sign-in entry points (`FocusView` onboarding card, `FocusView` Sample Household demo banner, and `Data & Sync` popover):
  - Tapping **Sign in with Google** disables the sign-in button, displays `<ProgressSpinner size="sm" />` + `"Signing in…"`, and renders a calm inline status row (`role="status"`): `"Waiting for Google sign-in…"` accompanied by a **`Cancel`** button (`>= 44px` on mobile) that calls `cancelSignIn()`—so if a mobile browser backgrounds or drops the Google sign-in window, the user is never stranded on a permanently disabled button.
  - If the popup is blocked, closed, or returns an auth error: immediately returns to `local_only` / `activity_phase = "idle"` and surfaces the existing visible recovery alert below the CTA.

#### Full-Canvas Initial Sync Card (`InitialSyncLoadingCard`) — Cross-Pillar in `AppShell`
- **Ownership:** Rendered by `AppShell.renderMainContent()` (covering `Focus`, `Explore`, and `Graph` routes identically) whenever `bootStatus !== "loading"` AND `sync.is_initial_pull_loading === true` AND `(isEmptyState || isDemoActive)` AND `!initialSyncDismissedForAttempt`.
- **Single-Focus Visual Rule:** While `InitialSyncLoadingCard` is mounted, suppress the sticky header's `3px` hairline bar and header trigger spinner (rendering the calm info cloud icon without competing motion) so mobile users see **one** clear loading indicator instead of three simultaneous animations.
- **Visual Layout:** Centered card (`max-width: 520px`, `--color-surface`, `--color-border`, `--radius-lg`):
  - Heading (`<h1>`): `"Loading your household"`
  - `StageStatusPanel` driven by `sync.activity_phase`:
    - `"checking_access"` → `"Checking household access…"`
    - `"pulling_household"` → `"Downloading your household…"`
    - `"applying_local"` → `"Opening your household…"`
    - Fallback → `"Loading your household from Cloud Sync…"`
  - Baseline subcopy: `"This usually takes a few seconds."`
- **5-Second Slow-Connection Stall Actions (Configurable threshold, default `5_000 ms`):**
  - If `InitialSyncLoadingCard` remains mounted for `5_000 ms`, update detail copy to `"Still connecting — waiting for a response on this connection…"` and reveal calm action buttons (`>= 44px`) without implying an account error:
    - **`Try Again`** (primary — calls `retryInitialSync()`, which cancels the stalled `withTimeout` handle, releases `inFlightDiscovery`/`inFlightPromise`/`exclusiveTail`, restarts with a fresh `15_000 ms` budget, and resets the `5_000 ms` stall UI timer)
    - **`Use Offline for Now`** (secondary — sets a UI-only `initialSyncDismissedForAttempt = true` latch and reveals the local household immediately with helper reassurance `"Work here for now — your Cloud household won't be overwritten."`; cleared only on explicit `Try Again`, `Sync Now`, or sign-out/sign-in so a later `15_000 ms` timeout on that same background attempt never re-pops **Initial Sync Paused**)
    - **`Sign Out`** (tertiary/muted — for switching accounts if needed)
- **15-Second Bounded Timeout / Network Failure Recovery (Empty/Demo Device, Cross-Pillar in `AppShell`):**
  - When `is_initial_pull_loading` transitions `true → false` into `error` or `offline_pending` while the device is still empty/demo, signed in, and `!initialSyncDismissedForAttempt`, `AppShell` latches a UI-only `initialSyncPaused` notice and renders an **Initial Sync Paused** alert card above the active pillar content (covering `Focus`, `Explore`, and `Graph` identically):
    - Lead: `"Couldn't finish loading your household from Cloud Sync."` + concise reason (`"The connection timed out."` or `"You appear to be offline."`).
    - Reassurance: `"Work here for now — your Cloud household won't be overwritten, and Cloud Sync will check again automatically when you're back online."`
    - Actions (`>= 44px`): **`Try Again`** (`checkAccessAgain()` if `active_household === null`, otherwise `syncNow()`), **`Use Offline for Now`** (clears the UI-only notice without mutating cloud data), and **`Sign Out`**.

#### Returning Device with Cached Household Data (Non-Spammy Reconnect Notice)
- When a device already contains user-owned household data (`!isEmptyState && !isDemoActive`), `is_initial_pull_loading` remains `false`: existing items stay visible and interactive while the header hairline bar + spinning header trigger communicate active sync until completion or `SyncModal` opens.
- **Online Reconnect Failure Visibility:** Track a UI-only `hasSettledInitialReconnect` latch in `AppShell` / `CasaOpsSyncContext` (set to `true` on the first `"synced"`, `"conflict"`, or `"local_only"` after startup):
  - When **intentionally offline** (`sync.is_online === false`), stay calm and silent—no banner (mobile `<CloudOff>` + amber dot is sufficient).
  - If the first reconnect attempt after startup hits `TIMEOUT` or `"error"` while `sync.is_online === true` (before `hasSettledInitialReconnect`), show **one** calm dismissible banner in `AppShell.banners` (never repeated on subsequent automatic backoff retries):
    - Message: `"Showing saved household — couldn't reach Cloud Sync."`
    - Actions (`>= 44px`): **`Retry Sync`** (calls `syncNow()`) + **`Dismiss`**.
  - Clears automatically once Cloud Sync reaches `"synced"` or `"conflict"`.

---

### 4.3 Header & Mobile Sync Activity Indicator (`AppShell` + `DataBackupMenu`)

#### Sticky Header Hairline Progress Bar (`AppShell`)
- Mounted inside `.headerDesktop` and `.headerMobile` (`position: sticky; top: 0; z-index: var(--z-header)`) whenever `(sync.status === "connecting" || sync.status === "syncing")` AND `!isShowingInitialSyncCard`.
- Positioned at `position: absolute; left: 0; right: 0; bottom: 0; pointer-events: none` (`height: 3px`) using `IndeterminateProgressBar` (`variant="hairline"`).
- Zero change to `--header-height-mobile` (`52px`) or `--header-height-desktop` (`56px`), zero layout shift, zero hit-test occlusion, and automatically occluded by higher layers (`--z-dropdown` `50`, `--z-drawer` `75`, `--z-toast` `80`, `--z-modal` `90`).

#### At-a-Glance Mobile & Desktop Header Trigger (`DataBackupMenu`)
Preserves the priority order in [docs/specs/client-side-sync.md](./client-side-sync.md) §6.1 while making every post-edit state immediately distinguishable at a glance on `360px` mobile without opening the popover:

| Sync State | Mobile `44×44` Trigger Visual (Standard Motion) | Mobile `44×44` Trigger Visual (`prefers-reduced-motion: reduce`) | Desktop Pill Label |
| :--- | :--- | :--- | :--- |
| `synced` | Green-tinted (`--color-status-ready-*`) `<CloudCheck>` icon | Same green-tinted `<CloudCheck>` icon | `Synced` |
| `connecting` / `syncing` | Blue-tinted (`--color-status-calendar-*`) spinning `<ProgressSpinner size="md" />` (+ 3px hairline bar) | Blue-tinted `<Cloud>` icon + static info sync badge (+ 40% centered hairline bar) | `Signing in…` / `Connecting…` / `Syncing…` |
| `offline_pending` | Amber-tinted (`--color-status-nudge-*`) `<CloudOff>` icon + amber dot | Same amber-tinted `<CloudOff>` + amber dot | `Saved Offline` |
| `conflict` / `error` | Red-tinted (`--color-status-overdue-*`) `<Cloud>` icon + red dot | Same red-tinted `<Cloud>` + red dot | `Sync · Review` / `Sync · Paused` |

- *(Alignment note: `conflict` and `error` intentionally keep the red-tinted `<Cloud>` + red dot anchor on `360px` mobile per `client-side-sync.md` §6.1 so the compact slot stays clean and cloud-anchored; they are differentiated by `aria-label`, desktop pill text, auto-opened `SyncModal` on conflict, and the `Data & Sync` popover alert.)*
- *(Auto-sync debounce note: local edits save to this device immediately and trigger automatic Cloud Sync after the existing 1-second quiet debounce from `client-side-sync.md`; while active, the blue spinner + hairline bar show the upload in flight, settling to green `<CloudCheck>` when synced or amber `<CloudOff>` if offline/timed out.)*
- When `sync.status === "connecting" || sync.status === "syncing"`:
  - Trigger button sets `aria-busy="true"` and phase-accurate `aria-label` (updating to `"Still syncing household — slow connection"` if active for `>= 5_000 ms`).
  - **Inside `Data & Sync` Popover (`--z-dropdown`):** Render a compact `StageStatusPanel` inside the Cloud Sync card showing exact stage text:
    - `"signing_in"` → `"Waiting for Google sign-in…"` (with inline **`Cancel`** button calling `cancelSignIn()`)
    - `"checking_access"` → `"Checking household access…"`
    - `"pulling_household"` → `"Downloading household changes…"`
    - `"applying_local"` → `"Updating household on this device…"`
    - `"uploading_household"` → `"Uploading household changes…"`
    - Fallback → `"Syncing household…"`
  - **At `5_000 ms` elapsed while `connecting` / `syncing`:** Append muted detail text `"Still working — waiting for Cloud Sync…"` inside the popover's `StageStatusPanel`.
  - Disabled `Sync Now` button displays `<ProgressSpinner size="sm" />` + `"Syncing…"` (replacing static `RefreshCw`).

---

### 4.4 `SyncModal` Busy Actions, `household_select` Transition & Post-Import Conflict Context (`src/ui/shell/SyncModal.tsx`)

- **Post-Import Conflict Context Banner:** When `SyncModal` renders `"compare"` mode (`Two Versions Found`) while `postImportConflictContext === true`, display a clear info banner directly above the comparison cards:
  > `"Your household backup is saved on this device — 'This Device' now holds your imported household. Compare it with the Cloud household below before choosing."`
  - Because `postImportConflictContext` is **not** cleared by `Decide Later` / dismissing `SyncModal` while `sync.conflict !== null`, reopening `Two Versions Found` after inspecting Spaces or Tasks preserves this banner cleanly.
- **`household_select` Post-Selection Handoff:** Clicking a household card holds `SyncModal` open and busy (`"Connecting to <household name>…"`) through `await selectSyncHousehold(id)` and its initial remote check, then resolves without flicker:
  - If synced cleanly → `SyncModal` closes automatically.
  - If the chosen household requires an explicit choice (`initial_link_upload`, `remote_reset_upload`, `initial_link_both`, or `concurrent_conflict`) → `SyncModal` transitions in-place to the `upload` or `compare` view.
  - If an error or timeout occurs → clears `busy` and displays the inline `role="alert"` error box so the user can retry or choose another household.
- **Standardized Busy Feedback:** Track `activeAction` alongside `busy` (setting `aria-busy={busy}` on the dialog container) and show `StageStatusPanel` + inline button spinner across all async actions:

| Modal Mode | Action Triggered | Inline Stage Banner (`StageStatusPanel`) | Clicked Button Feedback |
| :--- | :--- | :--- | :--- |
| `access_pending` | `Check Again` | `"Checking household access…"` | `<ProgressSpinner size="sm" />` + `"Checking…"` |
| `household_select` | Household card clicked | `"Connecting to <household name>…"` | `<ProgressSpinner size="sm" />` on clicked card (other cards disabled) |
| `upload` (`initial_link_upload` / `remote_reset_upload`) | `Upload to Cloud` | `"Uploading household to Cloud Sync…"` | `<ProgressSpinner size="sm" />` + `"Uploading…"` |
| `compare` (`concurrent_conflict` / `initial_link_both`) | `Use Cloud Version` | `"Saving undo copy in Data & Sync and updating from Cloud…"` | `<ProgressSpinner size="sm" />` + `"Updating from Cloud…"` |
| `compare` (`concurrent_conflict` / `initial_link_both`) | `Keep This Device` | `"Saving undo copy in Data & Sync and uploading household…"` | `<ProgressSpinner size="sm" />` + `"Uploading household…"` |
| `sign_out` | `Sign Out` / `Sign Out & Erase Device` | `"Signing out of Cloud Sync…"` / `"Signing out and erasing this device…"` | `<ProgressSpinner size="sm" />` + `"Signing out…"` / `"Erasing…"` |

- **5-Second Slow-Wait Reassurance:** If any `SyncModal` busy action runs for `>= 5_000 ms`, update `StageStatusPanel`'s detail line to `"Still working — waiting for Cloud Sync…"` so the locked modal never feels frozen before the `15_000 ms` timeout.
- While `busy === true`, backdrop clicks, `Escape`, `X`, and all other interactive controls stay disabled. On failure/timeout, clear `busy` and `activeAction` and display the `role="alert"` error box.

---

### 4.5 Local Startup Loading & Recovery Retry (`AppShell` & `StorageRecoveryView`)

- **Initial Startup (`AppShell`, `bootStatus === "loading"`):**
  - Renders a calm `StageStatusPanel` (`"Opening your household…"`, with `IndeterminateProgressBar` `variant="inline"`) directly above the existing skeleton rows.
  - **Slow-startup hint (configurable threshold, default `3_000 ms`):** If startup has not resolved after `3_000 ms` (prior to the `8_000 ms` `STORAGE_TIMEOUT` / `UPGRADE_BLOCKED` recovery screen), update the muted detail line to: `"Still opening your household — if CasaOps is open in another window, this may take a moment…"`
  - Clears timer cleanly on completion or unmount; hands off smoothly to `StorageRecoveryView` on timeout/blocked upgrade/corrupt data.
- **Storage Recovery Retry (`StorageRecoveryView`):**
  - While `isRetrying === true`: display `<ProgressSpinner size="sm" />` + `"Retrying…"` inside the **Retry** button, set `aria-busy="true"` on the recovery card, and set `disabled={isRetrying}` on **all sibling action buttons** (`Reload Page`, `Download Raw Recovery File`, `Import Valid JSON Backup`, `Start Fresh`) so two recovery actions cannot collide.

---

## 5. Edge Cases & Concurrency Invariants

1. **Zero Stuck Spinners:** All `stage` / `busy` / `activeAction` transitions run inside `try / finally` blocks or reactive `SyncStateSnapshot` state; thrown errors, rejected promises, cancelled popups, and aborted reads always restore idle state.
2. **Deterministic Timers & Cleanup:** Slow-wait hint timers (`3_000 ms` startup, `5_000 ms` Cloud Sync/modal/popover) clean up in `useEffect` teardown and accept configurable overrides (with `nowMs` injectable on `SyncCoordinatorOptions`) so Vitest fake-timer tests execute deterministically without real sleeps.
3. **Zero Stale Closures, Duplicate Banners, or Stacked Modals:** `runPostImportCloudUpload` always inspects `getLatestSyncSnapshot()` after `await syncNow()`, closes `ImportBackupModal` before calling `reopenSyncConflict()`, and `backgroundImportUploadPending` fires at most once per backgrounded upload without duplicating `SyncModal`.
4. **Reduced Motion Everywhere:** Both `ProgressSpinner` (static sync motif in buttons/panels; recognizable `<Cloud>` + static info badge on mobile header) and `IndeterminateProgressBar` (`~40%` centered static fill segment inside a bordered track) remain unmistakably active when `src/ui/styles/global.css` clamps CSS animations to `0.01ms`.
5. **Screen-Reader Politeness:** Progress banners use `role="status"` + `aria-live="polite"`; errors/timeouts use `role="alert"`. Never nest duplicate `aria-live` regions inside the same card.

---

## 6. UI & Visual Invariants

Per [docs/design-system.md](../design-system.md) Section 5.1:

- **Tokens & Themes:**
  - Zero hardcoded `#hex`, `rgb()`, `rgba()`, `hsl()`, or `hsla()` color literals in any new or modified `.module.css` files.
  - All progress surfaces reuse canonical semantic tokens in [`src/ui/styles/tokens.css`](../../src/ui/styles/tokens.css) with verified light + dark WCAG AA ≥ 4.5:1 contrast parity:
    - Info progress surface, track, border, text, bar fill, and active header trigger: `--color-status-calendar-bg`, `--color-status-calendar-ink`, `--color-status-calendar-border`.
    - Status distinctions on header trigger & inline banners: `--color-status-ready-*` (`synced`), `--color-status-nudge-*` (`offline_pending` / reconnect warning), `--color-status-overdue-*` (`conflict` / `error`).
    - Card/modal/skeleton surfaces: `--color-bg`, `--color-surface`, `--color-surface-subtle`, `--color-surface-elevated`, `--color-border`, `--color-ink`, `--color-ink-muted`, `--color-accent`, `--color-accent-ink`, `--color-danger`, `--color-danger-bg`, `--color-danger-ink`.
  - No new `--color-*` tokens are required; any future addition must declare both `:root` and `@media (prefers-color-scheme: dark)` counterparts and pass `src/test/designSystemBoundary.test.ts`.
- **Elevation & Fixed Chrome:**
  - **Zero new `position: fixed` surfaces** are introduced.
  - The header hairline progress bar uses `position: absolute; left: 0; right: 0; bottom: 0; pointer-events: none` inside `.headerMobile` and `.headerDesktop` (`z-index: var(--z-header)` = `30`), guaranteeing zero layout shift, zero hit-test obstruction, and strict layering beneath `AppShell.bottomNav` (`40`), `AppShell.fab` (`45`), `DataBackupMenu` popover (`--z-dropdown` `50`), `ImportBackupModal` (`--z-drawer` `75`), `SyncToast` / `PwaUpdateBanner` (`--z-toast` `80`), and `SyncModal` (`--z-modal` `90`).
  - `InitialSyncLoadingCard`, **Initial Sync Paused**, backgrounded-upload failure banners, and returning-device reconnect banners all render in normal document flow inside `AppShell.banners` / `<main>` (clearing `bottomNav`, `fab`, `PwaUpdateBanner`, and `RefinementBar` with zero bounding-box overlap).
  - `ImportBackupModal` (`--z-drawer` `75`) and `SyncModal` (`--z-modal` `90`) preserve internal vertical scrolling (`overflow-y: auto`) and viewport containment on `360×800` mobile.
- **Responsive Geometry & Stress States:**
  - At `360×800` mobile:
    - Header stays at exact `var(--header-height-mobile)` (`52px`), `DataBackupMenu` trigger keeps its `44×44` (`--touch-target-min`) footprint, and `document.documentElement.scrollWidth <= document.documentElement.clientWidth`.
    - `StageStatusPanel` and `AppShell.banners` notices wrap cleanly with `min-width: 0` (never combining `display: flex` + `text-overflow: ellipsis` on the same rule).
    - Every interactive button (`Cancel`, `Continue in Background`, `Done`, `Retry Cloud Upload`, `Retry Upload`, `Open Data & Sync`, `Retry Sync`, `Try Again`, `Use Offline for Now`, `Sign Out`, `Dismiss`) maintains `min-height: var(--touch-target-min)` (`44px`).
  - Under `prefers-reduced-motion: reduce`: hairline/inline bars render a ~40% centered static fill segment inside a bordered track, and the mobile header trigger renders `<Cloud>` + static info badge.
- **UI Audit Registry (`e2e/ui-audit-scenarios.ts`):**
  - Register three new deterministic Playwright audit scenarios (extending `src/ui/state/e2eSyncHarness.ts` with localhost-only deterministic presets—zero live network calls):
    1. `sync-initial-loading` — Empty device during initial Cloud Sync (`status: "syncing"`, `is_initial_pull_loading: true`, `activity_phase: "pulling_household"`) displaying `InitialSyncLoadingCard` with suppressed duplicate header animations (`mobile` + `desktop`, `light` + `dark`).
    2. `sync-active-header` — Populated Sample Household with active Cloud Sync (`status: "syncing"`, `activity_phase: "uploading_household"`) + `Data & Sync` popover open showing active `StageStatusPanel` and header hairline progress bar (`mobile` + `desktop`, `light` + `dark`).
    3. `import-backup-progress` — Populated Sample Household with `ImportBackupModal` open in an active `uploading_cloud` progress state (`"Saved on this device — uploading household to Cloud Sync…"` + `Continue in Background`) verifying contrast, scroll containment, and button geometry across `mobile` + `desktop`, `light` + `dark`.

---

## 7. Proposed Module Organization & Testing Strategy

```text
src/storage/
├── syncAdapter.ts                 # + SyncActivityPhase & activity_phase on SyncStateSnapshot
├── syncCoordinator.ts             # activity_phase, cancelSignIn(), retryInitialSync() with cancellable withTimeout, bounded 15s initial-sync deadline, injectable nowMs
└── syncCoordinator.test.ts        # Unit tests: phase transitions, cancelSignIn & retryInitialSync epoch safety, bounded 15s budget

src/ui/
├── components/
│   ├── ProgressIndicator.tsx      # Shared ProgressSpinner, IndeterminateProgressBar, StageStatusPanel
│   ├── ProgressIndicator.module.css
│   └── ProgressIndicator.test.tsx # Indeterminate ARIA semantics, reduced-motion partial-segment & motif rules
├── shell/
│   ├── AppShell.tsx               # Header hairline bar (suppressed during initial card), InitialSyncLoadingCard + 5s offline-dismiss latch, Initial Sync Paused, background-upload & returning-device reconnect banners, boot loading + 3s hint
│   ├── DataBackupMenu.tsx         # Distinct mobile trigger (spinner vs reduced-motion Cloud+badge), 5s slow-sync cue, cancelable signing_in, programmatic open hook
│   ├── ImportBackupModal.tsx      # Cancelable reading_file, staged validation/commit, paint yield, 0ms saved reassurance + Continue in Background, unified runPostImportCloudUpload + Local Saved/Cloud Pending with undo note
│   ├── SyncModal.tsx              # Post-import conflict context banner (preserved across Decide Later), household_select busy handoff, per-action StageStatusPanel + 5s slow hint + button spinners
│   └── StorageRecoveryView.tsx    # ProgressSpinner on Retry + disabled sibling buttons & aria-busy
├── focus/
│   └── FocusView.tsx              # Sign-in CTA spinner + cancelable waiting row; initial-pull card delegated to AppShell
└── state/
    ├── CasaOpsAppProvider.tsx     # Optional onStageChange callback on commitImportJson
    ├── CasaOpsSyncProvider.tsx    # Expose cancelSignIn, retryInitialSync, getLatestSyncSnapshot, postImportConflictContext, backgroundImportUploadPending/Notice
    └── e2eSyncHarness.ts          # Deterministic E2E presets: initial_pull_loading, active_sync_uploading

e2e/
├── ui-audit-scenarios.ts          # + sync-initial-loading, sync-active-header, import-backup-progress
└── progress-indicators.spec.ts    # Real-browser tests: reduced-motion 40% segment + Cloud badge, mobile 360px sync, staged import + background failure/conflict handoff
```

---

## 8. Acceptance Criteria & TDD Test Matrix

Implementation under Issue `#95` must follow strict Red → Green → Refactor TDD, maintaining **≥ 90% coverage** in `src/domain/` and **≥ 80%** overall, and passing `npm run check`, `npm run typecheck`, `npm run test:coverage`, `npm run build`, and `npm run test:e2e`.

1. **AC-1 (Pure Domain & Shared Primitive Contract):** `src/domain/` and `SnapshotEnvelope` remain untouched and pass `tsc --noEmit -p tsconfig.domain.json`. `ProgressSpinner`, `IndeterminateProgressBar` (`role="progressbar"`, `aria-valuetext`, no `aria-valuenow`), and `StageStatusPanel` (`role="status"`, `aria-live="polite"`, `aria-busy="true"`) use only canonical `tokens.css` variables (zero literal colors). Under `prefers-reduced-motion: reduce`, `IndeterminateProgressBar` renders a ~40% centered static segment (never 100%-wide) and mobile active sync keeps a recognizable `<Cloud>` + static info badge.
2. **AC-2 (Sync Phases, Cancelable Sign-In, `retryInitialSync()` & Bounded 15s Budget):** `SyncCoordinator` transitions `activity_phase` deterministically across `signing_in` → `checking_access` → `pulling_household` → `applying_local` / `uploading_household` → `idle`, sets `is_initial_pull_loading: true` at discovery start on empty/untouched-demo devices, shares one `15_000 ms` total deadline across `checking_access` + `pulling_household` (injectable `nowMs`), supports `cancelSignIn()` with `authEpoch` protection (keeping `subscribeAuth` authoritative), and provides `retryInitialSync()` with cancellable `withTimeout` handles + epoch increment so `5s` `Try Again` immediately supersedes stalled discovery/pull attempts with a fresh `15_000 ms` deadline.
3. **AC-3 (Staged JSON Backup Import, Cancelable Read & Paint Yield):** `ImportBackupModal` shows staged progress across `reading_file` (cancelable via `Cancel`/`X`/`Escape` with `opSeqRef` discard), `validating_backup` (paint-yielded), `disconnecting_sync`, `exporting_safety_copy`, and `saving_local`, locks dismiss during validation/commit, and clears cleanly on validation or revision errors.
4. **AC-4 (Post-Import Cloud Upload, Backgrounding, Failure Banner, Conflict Context & Undo Preservation):** Clicking **Import & Sync to All Devices** keeps `ImportBackupModal` open during `uploading_cloud` with immediate `0 ms` `"Saved on this device…"` reassurance, `Continue in Background`, and a `5_000 ms` slow-wait hint; routes both initial upload and in-modal `Retry Cloud Upload` through `runPostImportCloudUpload` (re-arming `setPostImportConflictContext(true)` before `await syncNow()` and reading `getLatestSyncSnapshot()`); surfaces an actionable dismissible `AppShell` banner (`Retry Upload` / `Open Data & Sync`) if a backgrounded upload ends in `offline_pending` or `error` (including 900 KB limit); preserves `postImportConflictContext` across in-modal retry, backgrounding, `Retry Upload`, and `Decide Later` until the conflict resolves; and preserves `pre_import_backup` (`"Restore Previous Data"`) across all outcomes.
5. **AC-5 (Cross-Pillar Initial Sync, 5s Stall, 15s Timeout & Returning-Device Reconnect):** Sign-in CTAs show inline spinner + cancelable `"Waiting for Google sign-in…"` status; `AppShell` renders `InitialSyncLoadingCard` across `Focus`, `Explore`, and `Graph` (suppressing duplicate header animations); reveals `5_000 ms` slow reassurance + `Try Again` (`retryInitialSync()`), `Use Offline for Now` (latching `initialSyncDismissedForAttempt` so a later `15_000 ms` timeout never re-pops **Initial Sync Paused**), and `Sign Out`; latches **Initial Sync Paused** across all pillars on undismissed empty/demo timeout; and on returning non-empty devices shows one dismissible online-only reconnect failure banner (`Retry Sync` / `Dismiss`) without nagging intentionally offline users.
6. **AC-6 (Header Hairline Bar & At-a-Glance Mobile Sync Indicator):** Active `connecting` / `syncing` (when `InitialSyncLoadingCard` is not mounted) renders the `3px` `IndeterminateProgressBar` flush under the sticky header (`--z-header`, `pointer-events: none`, zero layout shift), distinguishes `synced` / `syncing` / `offline_pending` / `error-conflict` at a glance on the `44×44` mobile trigger, shows staged status + `5_000 ms` slow-sync hint inside `Data & Sync` popover, and stays completely absent when Cloud Sync is `unconfigured`.
7. **AC-7 (`SyncModal` Busy Actions, `household_select` Transition, Local Startup & Recovery Retry):** `household_select` holds `SyncModal` busy through selection and closes cleanly on `synced` or transitions in-place to `upload`/`compare`; every async `SyncModal` action renders plain-English `StageStatusPanel` (`"Saving undo copy in Data & Sync…"`), inline button spinner, and `5_000 ms` slow-wait hint; `AppShell` startup (`bootStatus === "loading"`) renders `"Opening your household…"` with `IndeterminateProgressBar` and a `3_000 ms` jargon-free slow hint; and `StorageRecoveryView` shows `ProgressSpinner` on `Retry` while disabling all sibling recovery buttons (`aria-busy="true"`).
8. **AC-8 (Real-Browser E2E & Accessibility Matrix):** `e2e/ui-audit-scenarios.ts` registers `sync-initial-loading`, `sync-active-header`, and `import-backup-progress` passing `@axe-core/playwright` WCAG AA contrast, zero overflow, hit-testing, and non-occlusion across `360×800` mobile + `1280×800` desktop in `light` + `dark` themes, and `e2e/progress-indicators.spec.ts` verifies reduced-motion partial-segment bar + Cloud badge visibility, mobile `360px` sync, and staged import/background/conflict flows in Chromium.

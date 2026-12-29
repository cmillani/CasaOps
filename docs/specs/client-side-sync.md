# CasaOps — Client-Side Multi-Device Sync Specification (`#15`)

> **Status:** Validated (`feature-validation-loop`: 6/6 Green Light across 3 iterations, including 1 fresh cold-eyes User; ready for approval & TDD implementation)
> **GitHub Issue:** `#15` (`feat(sync): add pluggable client-side multi-device SyncAdapter with Firebase Auth + Firestore`)
> **Foundational References:** [docs/domain-model.md](../domain-model.md), [docs/ux-views.md](../ux-views.md), [docs/design-system.md](../design-system.md), [docs/specs/domain-engine.md](./domain-engine.md), [docs/specs/local-storage-and-backup.md](./local-storage-and-backup.md)

---

## 1. Purpose, Scope & Architectural Boundaries

This specification defines the **Phase 2 client-side multi-device synchronization architecture** for **CasaOps**, keeping a household's `CasaOpsGraph` synchronized between desktop (planning) and mobile (on-site execution) without running a custom backend or paying cloud hosting costs, while establishing a clean allowlisted multi-user foundation (`member_uids`) ready for future household collaboration (`#21`).

### In Scope (`#15`)

1. **Pure Domain Sync State, Diff & Decision Logic (`src/domain/syncState.ts`):**
   - Pure `SyncWatermark`, `SyncStatus`, `SyncError`, `GraphDiffSummary`, and `SyncDecision` types.
   - Deterministic 4-state sync evaluator (`evaluateSyncAction`) comparing local dirty state, remote revision progression, and canonical payload checksums.
   - Read-only semantic diff generator (`computeGraphDiffSummary`) surfacing human-readable titles of added, edited, and removed items (plus note/link change counts) for conflict and initial-link comparison cards—without CRDTs or automated graph merges.
   - Cloud document size classifier (`CLOUD_SYNC_WARN_BYTES = 720_000`, `MAX_CLOUD_SYNC_BYTES = 900_000`), actor label sanitizer (`sanitizeSyncActorLabel`), and pure `BackupFreshness` coordination rules.
2. **Minimal Backwards-Compatible `StorageAdapter` Sync Hooks (`src/storage/`):**
   - Atomic `getSyncWatermark`, `applyRemoteSnapshot`, `updateSyncWatermark`, and `savePreImportBackup` hooks on `StorageAdapter`, implemented identically in `IndexedDbStorageAdapter` and `InMemoryStorageAdapter` with zero IndexedDB schema version bump.
   - Symmetric undo safety for both sides of a conflict/initial-link resolution by reusing the single `pre_import_backup` slot.
3. **Pluggable `SyncAdapter` & Single-Flight `SyncCoordinator` (`src/storage/`):**
   - Provider-agnostic `SyncAdapter` contract + deterministic in-memory `FakeSyncAdapter` for fast multi-device TDD tests.
   - Cross-tab lock-coordinated (`navigator.locks` with graceful fallback), single-flight 4-state `SyncCoordinator` handling auth restoration, household discovery, initial linking, debounced auto-push, real-time `onSnapshot` pulls, 15s weak-signal ("lie-fi") timeout with bounded retry backoff, deferred conflict refreshing, and sibling-tab modal closure.
4. **Firebase Auth + Firestore Single-Document Adapter (`src/storage/firestoreSyncAdapter.ts`):**
   - Lazy-loaded Firebase Web SDK (zero Firebase runtime/network overhead when `VITE_FIREBASE_*` is unconfigured).
   - Whole-graph versioned snapshot document (`households/{householdId}/state/current`) storing canonical `payload_json`, updated exclusively via `runTransaction` with strict optimistic `revision` checks and real-time `onSnapshot` listeners.
   - Gesture-bound Google Sign-In (`signInWithPopup`) with honest popup-blocked/iOS PWA recovery guidance (avoiding broken cross-origin redirect loops on GitHub Pages).
   - Deny-by-default `firestore.rules` enforcing `member_uids` allowlists, `payload_json.toUtf8().size() <= 900000`, monotonic `revision`, and non-downgrading `schema_version`, verified locally against the Firebase Emulator.
5. **Calm, Plain-Language Sync & Conflict UI (`src/ui/`):**
   - Single-slot integration inside the existing `DataBackupMenu` header trigger and popover (no extra mobile header button on `360px`).
   - One shared responsive `--z-modal` shell (`SyncModal`) covering `Access Pending`, `Household Selection`, `Initial Link`, `Two Versions Found` (Conflict), and `Sign Out`.
   - Onboarding sign-in CTA in Empty State and Sample Household banner, inline initial-pull loading state, 3-second queued-sync confirmation toast, and explicit sync guardrails for `Import Backup`, `Restore Previous Data`, `Clear Local Data`, and `Load Sample Household`.

### Out of Scope (`#15`)

- Multi-user domain ownership extensions (per-member `ball_in_court` assignment, partner-specific filter chips, or in-app invite emails) — deferred to `#21`.
- Per-item/field-level selective merge, CRDT auto-merge, or an in-app viewer for `pre_import_backup` snapshots — explicitly excluded to protect $G_{\text{prec}}$ DAG integrity and keep `#15` minimal.
- Binary photo attachment sync or blueprint image sync via Firebase Storage — deferred to `#14` and `#84` (media must **never** be embedded inside the Firestore graph document).
- Provisioning live Firebase infrastructure from agent credentials (production Firebase setup is a documented one-time manual ~5-minute Spark-plan console procedure).

### Non-Negotiable Architecture Rules

1. **Strict `src/domain/` Purity:** `src/domain/syncState.ts` must compile under `tsconfig.domain.json` (`lib: ["ES2023"]`, `types: []`, `strict: true`, `noUncheckedIndexedAccess: true`) with zero Firebase, React, DOM, IndexedDB, network, or implicit clock imports.
2. **Offline-First Local Authority:** `IndexedDbStorageAdapter` remains the immediate write target for every user edit (<10 ms local commit, works 100% without signal). Remote sync is layered cleanly **above** local storage—never replacing it.
3. **Zero Silent Data Loss & Atomic $G_{\text{prec}}$ Safety:**
   - Older remote snapshots (`schema_version < SCHEMA_VERSION`) run through `migrateSnapshotEnvelope()` (`src/domain/snapshotMigration.ts`) before `validateGraph()`.
   - Newer remote snapshots (`schema_version > SCHEMA_VERSION`) are rejected cleanly with `UNSUPPORTED_REMOTE_SCHEMA`—and stale clients are blocked (both client-side and in `firestore.rules`) from downgrading a newer cloud `schema_version`.
   - Every remote snapshot passes `validateGraph()` (`docs/specs/domain-engine.md` §4.5) **before** mutating local IndexedDB.
   - Concurrent offline edits **never** trigger silent last-write-wins overwrites; Firestore `runTransaction` rejects stale `expected_remote_revision` writes and surfaces `Two Versions Found` with readable changed-item highlights, symmetric undo via `Data & Sync → Restore Previous Data`, and 1-click dual backup downloads.
4. **Zero-Secret Public Repository Hygiene (`AGENTS.md` §3):**
   - No Firebase `projectId`, `apiKey`, `appId`, `authDomain`, household IDs, user emails, or UIDs may ever be committed to Git.
   - Client Firebase config enters strictly via optional build-time `VITE_FIREBASE_*` environment variables (configured in GitHub Actions Repository Variables for personal deployments). Unconfigured builds run 100% locally with zero errors and zero cloud UI chrome.
   - No Firebase Admin SDK or backend service account keys exist anywhere in the project.
5. **PWA Service Worker Safety:** `vite.config.ts` (`vite-plugin-pwa`) must include `navigateFallbackDenylist: [/^\/__\/auth/]` and never cache Firebase Auth or Firestore network endpoints so auth popups and live sync never serve stale cached responses.

---

## 2. Pure Domain Sync Contracts (`src/domain/syncState.ts`)

### 2.1 Sync Watermark, Size & Status Types

Local IndexedDB revisions (`BackupMetadata.revision`) and Cloud Firestore revisions (`remote_revision`) evolve independently across devices. Comparing them safely requires tracking both the **remote revision watermark** and the **local revision/checksum watermark** at the moment of the last clean sync:

```ts
export const CLOUD_SYNC_WARN_BYTES = 720_000; // 80% warning threshold (shown inside Data & Sync popover only)
export const MAX_CLOUD_SYNC_BYTES = 900_000;  // Hard UTF-8 byte ceiling below Firestore's 1,048,576-byte document limit
export const MAX_SYNC_ACTOR_LABEL_LENGTH = 60;
export const DEFAULT_SYNC_ACTOR_LABEL = "Household Member";

export type CloudSyncSizeStatus = "ok" | "warning" | "too_large";

export type SyncStatus =
  | "unconfigured"     // VITE_FIREBASE_* not provided in build; pure local-only mode
  | "local_only"       // Cloud Sync available in build, user signed out
  | "connecting"       // Restoring auth session or discovering authorized household(s)
  | "access_pending"   // Signed in, but user.uid is not yet listed in any household's member_uids
  | "household_select" // Signed in and authorized for 2+ households; awaiting user pick
  | "initial_link"     // First link where local & cloud need explicit choice before syncing
  | "synced"           // Connected, online, local matches latest known remote revision
  | "syncing"          // Active pull or push transaction in flight
  | "offline_pending"  // Connected, local has unpushed edits (or browser offline / lie-fi timeout / transient error)
  | "conflict"         // Both local and remote changed since base_sync_revision; awaiting explicit resolution
  | "error";           // Non-transient error (e.g. payload > 900 KB, unsupported remote schema, permission revoked)

export interface SyncWatermark {
  readonly household_id: string;
  readonly household_name: string;
  readonly base_sync_revision: number;             // Last synced remote Firestore revision (0 = empty cloud household)
  readonly synced_local_revision: number;          // Local BackupMetadata.revision at last clean sync
  readonly synced_payload_checksum: string | null; // 64-char SHA-256 hex of canonicalStringify(payload); null when synced empty
  readonly last_synced_at: IsoTimestamp;
  readonly last_synced_by_uid: string | null;
  readonly last_synced_by_label: string | null;
}

export type SyncErrorCode =
  | "NOT_CONFIGURED"
  | "AUTH_CANCELLED"
  | "AUTH_POPUP_BLOCKED"
  | "AUTH_FAILED"
  | "PERMISSION_DENIED"
  | "HOUSEHOLD_NOT_FOUND"
  | "OFFLINE"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "REMOTE_CONFLICT"
  | "INVALID_REMOTE_SNAPSHOT"
  | "UNSUPPORTED_REMOTE_SCHEMA"
  | "SCHEMA_DOWNGRADE_BLOCKED"
  | "PAYLOAD_TOO_LARGE_FOR_SYNC"
  | "LOCAL_STORAGE_ERROR";

export interface SyncError {
  readonly code: SyncErrorCode;
  readonly message: string;
  readonly remote_revision?: number;
  readonly expected_remote_revision?: number;
  readonly byte_size?: number;
  readonly max_bytes?: number;
  readonly found_version?: number;
  readonly supported_version?: number;
}
```

### 2.2 Deterministic 4-State Sync Evaluator (`evaluateSyncAction`)

```ts
export interface LocalSyncSnapshotInfo {
  readonly has_data: boolean;                 // false if empty OR unmodified Sample Household demo
  readonly is_unmodified_demo: boolean;       // true when local only holds untouched Sample Household
  readonly local_revision: number;
  readonly payload_checksum: string | null;
}

export interface RemoteSyncSnapshotInfo {
  readonly exists: boolean;                   // false when state/current has never been written (rev 0)
  readonly remote_revision: number;           // 0 when !exists, >= 1 when exists
  readonly payload_checksum: string | null;
}

export type SyncDecision =
  | { readonly action: "noop" }
  | {
      readonly action: "fast_forward_watermark";
      readonly target_remote_revision: number;
      readonly clear_unmodified_demo?: boolean;
    }
  | { readonly action: "pull_remote"; readonly replace_unmodified_demo: boolean }
  | { readonly action: "push_local"; readonly expected_remote_revision: number }
  | {
      readonly action: "prompt_initial_link";
      readonly reason: "local_only_upload" | "both_have_data" | "remote_reset_upload";
    }
  | { readonly action: "conflict"; readonly remote_revision: number };

export function evaluateSyncAction(input: {
  readonly household_id: string;
  readonly watermark: SyncWatermark | null;
  readonly local: LocalSyncSnapshotInfo;
  readonly remote: RemoteSyncSnapshotInfo;
}): SyncDecision;
```

#### Exact Truth Table (`evaluateSyncAction`)

**Case A — Initial Link (`watermark === null` or `watermark.household_id !== household_id`):**

| Local has real data? | Remote exists? | Checksums identical? | Decision |
| :---: | :---: | :---: | :--- |
| No (empty or unmodified demo) | No | — | `fast_forward_watermark (target = 0, clear_unmodified_demo: local.is_unmodified_demo)` — clears untouched Sample Household locally before recording rev 0 so demo data never leaks into a new Cloud household |
| No (empty or unmodified demo) | Yes | — | `pull_remote (replace_unmodified_demo: local.is_unmodified_demo)` |
| Yes | No | — | `prompt_initial_link ("local_only_upload")` (confirm uploading device data to initialize cloud) |
| Yes | Yes | Yes | `fast_forward_watermark (target = remote.remote_revision)` (already identical — zero prompt!) |
| Yes | Yes | No | `prompt_initial_link ("both_have_data")` (explicit choice modal with readable diff highlights) |

**Case B — Steady-State Sync (`watermark !== null && watermark.household_id === household_id`):**

Compute shared flags:
- `local_dirty = (local.local_revision !== watermark.synced_local_revision) && (local.payload_checksum !== watermark.synced_payload_checksum)`
  *(If the user makes an edit and clicks Undo back to the exact synced checksum, `local_dirty` is `false` — eliminating spurious pushes and false conflicts.)*
- `checksums_match = (local.payload_checksum !== null && local.payload_checksum === remote.payload_checksum) || (!local.has_data && !remote.exists)`

**Step B0 — Remote Reset / Revision Regression Guard (evaluated FIRST, before steady-state table):**
If `watermark.base_sync_revision > 0 && (!remote.exists || remote.remote_revision < watermark.base_sync_revision)` (for example, `state/current` was manually deleted in Firebase Console, and optionally re-created at a lower revision by another device):
1. If `!remote.exists`:
   - If `!local.has_data`: return `fast_forward_watermark (target_remote_revision: 0)`.
   - If `local.has_data`: return `prompt_initial_link ("remote_reset_upload")` (explicit confirmation to re-upload this device at `expected_remote_revision = 0`; `remote` and `diff` are `null`, with no `Use Cloud Version` button since no remote document exists).
2. If `remote.exists` (`remote.remote_revision < watermark.base_sync_revision`):
   - If `checksums_match`: return `fast_forward_watermark (target_remote_revision: remote.remote_revision)` (both sides hold the exact same graph).
   - Otherwise: return `conflict (remote_revision: remote.remote_revision)` (surfaces `Two Versions Found` with both real snapshots and readable diff so an unexpected cloud reset never silently overwrites local data or loops on stale revision).

**Step B1 — Normal Steady-State Table (`!remote.exists` only when `base_sync_revision === 0`, or `remote.remote_revision >= watermark.base_sync_revision`):**
- `remote_changed = remote.exists && (remote.remote_revision > watermark.base_sync_revision)`

| `local_dirty` | `remote_changed` | `checksums_match` | Decision |
| :---: | :---: | :---: | :--- |
| `false` | `false` | — | `noop` |
| `false` | `true` | `true` | `fast_forward_watermark (target = remote.remote_revision)` |
| `false` | `true` | `false` | `pull_remote (replace_unmodified_demo: false)` |
| `true` | `false` | `true` | `fast_forward_watermark (target = remote.remote_revision)` |
| `true` | `false` | `false` | `push_local (expected_remote_revision = watermark.base_sync_revision)` |
| `true` | `true` | `true` | `fast_forward_watermark (target = remote.remote_revision)` (both devices converged identically) |
| `true` | `true` | `false` | `conflict (remote_revision = remote.remote_revision)` |

### 2.3 Pure Read-Only Conflict Diff Summary (`computeGraphDiffSummary`)

To eliminate blind overwrite decisions when entity totals look identical (e.g., both partners edited existing tasks or added notes), `src/domain/syncState.ts` provides a fast, pure 2-way diff across `local` and `remote` `CasaOpsGraph` snapshots—with zero CRDTs and zero stored base snapshot required:

```ts
export type DiffEntityKind =
  | "task"
  | "deliverable"
  | "gate"
  | "space"
  | "bundle"
  | "contact"
  | "fixture";

export interface DiffItemHighlight {
  readonly id: EntityId;
  readonly entity_kind: DiffEntityKind;
  readonly label: string; // Entity title/name (plain text)
}

export interface DiffHighlightBucket {
  readonly total: number;
  readonly items: readonly DiffItemHighlight[]; // Deterministically sorted by (entity_kind, label, id), capped at maxPerBucket
}

export interface GraphDiffSummary {
  readonly only_in_local: DiffHighlightBucket;    // Entities present on This Device only
  readonly only_in_remote: DiffHighlightBucket;   // Entities present in Cloud only
  readonly modified_in_both: DiffHighlightBucket; // Entities present on both sides with different canonical fields (e.g. status, notes, priority)
  readonly edge_diff: {
    readonly only_in_local: number;
    readonly only_in_remote: number;
  };
  readonly note_diff: {
    readonly only_in_local: number;               // Timeline notes & reference specs present only on This Device
    readonly only_in_remote: number;              // Timeline notes & reference specs present only in Cloud
  };
  readonly has_non_entity_changes: boolean;       // True when edges, notes, reference specs, or cancellation reviews differ
}

export function computeGraphDiffSummary(
  local: CasaOpsGraph,
  remote: CasaOpsGraph,
  maxPerBucket?: number, // defaults to 5
): GraphDiffSummary;
```

- **Implementation notes:**
  - Compares each of the 7 entity maps (`tasks`, `deliverables`, `gates`, `spaces`, `bundles`, `contacts`, `fixtures`) using `Object.hasOwn` and `canonicalStringify` equality (ignoring key order).
  - Entities with the same `id` whose canonical serialization differs appear in `modified_in_both` (each side's card labels them with an `Edited` pill so both sides show which existing items diverged!).
  - Compares `timeline`, `reference_specs`, and all 7 edge lists (including `targets`) canonically to compute `note_diff` and `edge_diff`, ensuring note-only or link-only edits (such as jotting a single contractor update in a basement) always show clearly in the comparison card (e.g., `2 new notes · 1 link change`) rather than an empty diff list.
  - **Blueprint media exclusion (`#84`):** `FloorPlan`, `Region`, and `Fixture` graph metadata syncs inside `payload_json`, whereas top-level `SnapshotEnvelope.media` entries and plan image `Blob`s are explicitly stripped by both `SyncCoordinator` and `FirestoreSyncAdapter` before `classifyCloudSyncPayloadSize` byte-budget checks and Firestore writes—binary media never enters `households/{householdId}/state/current` (and zero Firebase Storage/Functions code exists in Phase 1).

### 2.4 Pure Size Classification, Actor Label Sanitization & Backup Freshness

- **`classifyCloudSyncPayloadSize(canonicalPayloadJson: string)`:** Uses pure ES2023 `utf8ByteLength`:
  - `<= 720_000` bytes → `{ status: "ok", byte_size }`
  - `720_001 .. 900_000` bytes → `{ status: "warning", byte_size, warn_bytes: 720_000, max_bytes: 900_000 }`
  - `> 900_000` bytes → `{ status: "too_large", byte_size, max_bytes: 900_000 }` (produces `PAYLOAD_TOO_LARGE_FOR_SYNC` before any push)
- **`sanitizeSyncActorLabel(raw: string | null | undefined): string`:**
  - Strips ASCII control characters (`\x00`–`\x1F`, `\x7F`), collapses whitespace, trims, and clamps to `MAX_SYNC_ACTOR_LABEL_LENGTH` (`60` characters).
  - If the result is empty (e.g., Google account has no display name), falls back to `"Household Member"` — guaranteeing every write satisfies `firestore.rules`'s `1..60` character invariant.
- **`validateSyncWatermark(raw: unknown): Result<SyncWatermark, string>`:** Validates every field strictly (`IsoTimestamp`, non-negative safe integers, 64-char hex checksum or `null`). Corrupt stored watermarks self-heal to `null` (re-entering the safe Initial Link flow without corrupting local household data).
- **Backup Freshness Coordination (`evaluateBackupFreshness`):**
  - Local `BackupMetadata.unexported_change_count` continues tracking changes normally so local JSON export stays accurate at all times.
  - When `syncStatus === "synced"`, the UI suppresses the amber header nag dot and in-popover local backup nag box (Cloud Sync is actively protecting the household, while `Save Backup File` stays 1 click away).
  - When `syncStatus` is `"local_only"`, `"offline_pending"`, `"conflict"`, or `"error"`, normal `evaluateBackupFreshness` nudges apply inside `Data & Sync` (and on sign-out, if unexported changes exceed thresholds, the nudge resumes cleanly with full transparency).

---

## 3. Minimal Backwards-Compatible `StorageAdapter` Extension (`src/storage/`)

`IndexedDbStorageAdapter` and `InMemoryStorageAdapter` preserve 100% of their Phase 1 contract (`docs/specs/local-storage-and-backup.md`), adding 4 narrow hooks using the existing IndexedDB v1 `"snapshots"` and `"meta"` object stores (**zero IndexedDB schema version bump** — `META_KEY_SYNC_WATERMARK = "sync_watermark"` lives alongside `META_KEY_STATE = "state"` inside `"meta"`, and symmetric undo reuses key `SNAPSHOT_KEY_PRE_IMPORT_BACKUP = "pre_import_backup"` inside `"snapshots"`):

```ts
// Additions to StorageChangeEvent in src/storage/storageAdapter.ts:
// - SNAPSHOT_UPDATED.cause adds | "remote_sync"
// - METADATA_UPDATED.cause adds | "sync_watermark_updated" | "pre_import_backup_saved"

export interface ApplyRemoteSnapshotOptions {
  readonly expected_local_revision?: number;
  readonly save_pre_import_backup?: boolean; // true during conflict / initial-link overwrite so displaced local data is restorable
  readonly now?: IsoTimestamp;
}

export interface ApplyRemoteSnapshotResult<TPayload> {
  readonly snapshot: SnapshotEnvelope<TPayload>;
  readonly meta: BackupMetadata;
  readonly watermark: SyncWatermark;
  readonly pre_import_backup_saved: boolean;
}

export interface UpdateSyncWatermarkOptions {
  readonly expected_local_revision?: number;
}

export interface SavePreImportBackupOptions {
  readonly now?: IsoTimestamp;
}

// Added to StorageAdapter<TPayload, TSummary>:
getSyncWatermark(): Promise<Result<SyncWatermark | null, StorageError>>;

applyRemoteSnapshot(
  snapshot: SnapshotEnvelope<TPayload>,
  watermark: Omit<SyncWatermark, "synced_local_revision" | "synced_payload_checksum">,
  options?: ApplyRemoteSnapshotOptions,
): Promise<Result<ApplyRemoteSnapshotResult<TPayload>, StorageError>>;

updateSyncWatermark(
  watermark: SyncWatermark | null,
  options?: UpdateSyncWatermarkOptions,
): Promise<Result<BackupMetadata, StorageError>>;

savePreImportBackup(
  snapshot: SnapshotEnvelope<TPayload>,
  options?: SavePreImportBackupOptions,
): Promise<Result<void, StorageError>>;
```

#### Atomic Guarantees
1. **`applyRemoteSnapshot`:**
   - Runs `migrateSnapshotEnvelope()` (if `snapshot.schema_version < SCHEMA_VERSION`) and `validatePayload` (`validateGraph`) **before** opening the IndexedDB write transaction.
   - Verifies `expected_local_revision` inside the transaction (returning `REVISION_CONFLICT` if a local edit or sibling tab mutated storage concurrently while the pull was in flight).
   - Optionally saves the displaced local snapshot to `pre_import_backup` (`save_pre_import_backup: true` on conflict/initial-link replacement; `false` on clean background pulls).
   - Writes the remote snapshot, bumps local `BackupMetadata.revision`, mirrors `base_sync_revision` and `last_synced_at` into `BackupMetadata`, stores `SyncWatermark` with the newly bumped `synced_local_revision` and computed `synced_payload_checksum`, and broadcasts `SNAPSHOT_UPDATED (cause: "remote_sync")` to sibling tabs.
2. **`savePreImportBackup` (Symmetric Undo for `Keep This Device`):**
   - Persists an arbitrary validated snapshot (specifically, the displaced **Cloud** snapshot right before `resolveWithLocal` pushes local edits to Cloud) into the existing `pre_import_backup` slot without touching the active local graph or bumping local `revision`.
   - Broadcasts `METADATA_UPDATED (cause: "pre_import_backup_saved")` so `Data & Sync → Restore Previous Data` becomes immediately available if the user regrets choosing `Keep This Device`.
3. **`updateSyncWatermark`:**
   - Atomically updates `SyncWatermark` and mirrors `base_sync_revision` / `last_synced_at` in `BackupMetadata` without bumping local `revision` or incrementing `unexported_change_count`.
   - When `watermark === null` (sign-out or household switch), clears `sync_watermark` and sets `base_sync_revision: null`.
   - Broadcasts `METADATA_UPDATED (cause: "sync_watermark_updated")` so sibling tabs share the updated watermark immediately and close any resolved conflict dialog.
4. **Existing `clear()` behavior:** Clearing local storage also removes `sync_watermark` inside the same transaction.

---

## 4. Pluggable `SyncAdapter` Interface & `SyncCoordinator` (`src/storage/`)

### 4.1 Provider-Agnostic `SyncAdapter` Interface (`src/storage/syncAdapter.ts`)

```ts
export interface SyncUser {
  readonly uid: string;
  readonly display_name: string | null;
  readonly email: string | null;
}

export interface HouseholdAccess {
  readonly household_id: string;
  readonly name: string;
  readonly member_count: number;
}

export interface RemoteHouseholdDocument {
  readonly household_id: string;
  readonly exists: boolean;
  readonly remote_revision: number;              // 0 when !exists
  readonly schema_version: number | null;
  readonly exported_at: IsoTimestamp | null;
  readonly payload_checksum: string | null;
  readonly raw_payload: unknown;                 // raw parsed JSON payload; migrated & validated by SyncCoordinator
  readonly updated_at: IsoTimestamp | null;
  readonly updated_by_uid: string | null;
  readonly updated_by_label: string | null;
}

export interface PushRemoteInput<TPayload> {
  readonly household_id: string;
  readonly expected_remote_revision: number;     // 0 when initializing empty cloud doc; >= 1 for updates
  readonly snapshot: SnapshotEnvelope<TPayload>;
  readonly payload_json: string;                 // canonicalStringify(snapshot.payload)
  readonly payload_checksum: string;
  readonly updated_at: IsoTimestamp;
  readonly updated_by_uid: string;
  readonly updated_by_label: string;             // already sanitized via sanitizeSyncActorLabel
}

export interface PushRemoteResult {
  readonly remote_revision: number;              // expected_remote_revision + 1
  readonly updated_at: IsoTimestamp;
}

export type RemoteChangeNotification =
  | { readonly type: "REMOTE_UPDATED"; readonly remote_revision: number; readonly payload_checksum: string | null }
  | { readonly type: "REMOTE_DELETED" }
  | { readonly type: "SUBSCRIPTION_ERROR"; readonly error: SyncError };

export interface SyncAdapter<TPayload = CasaOpsGraph> {
  readonly provider_id: string;                  // e.g. "firestore" | "fake"
  isConfigured(): boolean;

  subscribeAuth(listener: (user: SyncUser | null) => void): () => void;
  signIn(): Promise<Result<SyncUser, SyncError>>;
  signOut(): Promise<Result<void, SyncError>>;

  listAuthorizedHouseholds(uid: string): Promise<Result<readonly HouseholdAccess[], SyncError>>;
  pullRemoteState(householdId: string): Promise<Result<RemoteHouseholdDocument, SyncError>>;
  pushRemoteState(input: PushRemoteInput<TPayload>): Promise<Result<PushRemoteResult, SyncError>>;
  subscribeRemoteState(
    householdId: string,
    listener: (event: RemoteChangeNotification) => void,
  ): () => void;

  dispose(): void;
}
```

### 4.2 `SyncCoordinator` Lifecycle, Locking, Lie-Fi Timeout & Conflict Protocol (`src/storage/syncCoordinator.ts`)

`SyncCoordinator` composes `StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>` + `SyncAdapter<CasaOpsGraph>` + storage checksum helpers (`sha256Hex` / `sha256HexSync` from `src/storage/checksum.ts`) + pure domain logic (`migrateSnapshotEnvelope`, `validateGraph`, `canonicalStringify`, `evaluateSyncAction`, `computeGraphDiffSummary`, `classifyCloudSyncPayloadSize`, `sanitizeSyncActorLabel`).

#### Core State Exposed to UI (`SyncStateSnapshot`)

```ts
export interface SyncComparisonSide {
  readonly label: string;                        // "This Device" | "Cloud Household"
  readonly summary: CasaOpsPayloadSummary;
  readonly last_modified_at: IsoTimestamp | null;
  readonly updated_by_label: string | null;      // sanitized actor label (cloud side)
  readonly revision: number;
  readonly schema_version: number;
  readonly snapshot: SnapshotEnvelope<CasaOpsGraph>;
}

export interface SyncConflictState {
  readonly kind:
    | "concurrent_conflict"
    | "initial_link_both"
    | "initial_link_upload"
    | "remote_reset_upload";
  readonly household_id: string;
  readonly household_name: string;
  readonly local: SyncComparisonSide;
  readonly remote: SyncComparisonSide | null;    // null only for "initial_link_upload" and "remote_reset_upload"
  readonly diff: GraphDiffSummary | null;        // null only for "initial_link_upload" and "remote_reset_upload"
  readonly local_exceeds_cloud_limit: boolean;   // true when local > 900 KB (disables Keep This Device, keeps Use Cloud enabled)
  readonly remote_schema_unsupported: boolean;   // true when remote.schema_version > SCHEMA_VERSION (blocks Keep This Device downgrade)
}

export interface SyncStateSnapshot {
  readonly status: SyncStatus;
  readonly user: SyncUser | null;
  readonly active_household: HouseholdAccess | null;
  readonly available_households: readonly HouseholdAccess[];
  readonly watermark: SyncWatermark | null;
  readonly conflict: SyncConflictState | null;
  readonly conflict_dismissed: boolean;          // true after "Decide Later"; sync stays paused until reopened & resolved
  readonly is_initial_pull_loading: boolean;     // true during first empty-device pull so UI shows calm loading state
  readonly payload_size_status: CloudSyncSizeStatus;
  readonly payload_byte_size: number;
  readonly queued_sync_completed_seq: number;    // monotonic counter incremented when offline_pending edits finish pushing (triggers 3s toast)
  readonly last_error: SyncError | null;
  readonly is_online: boolean;
}
```

#### Operational Rules

1. **Cross-Tab Exclusive Lock + Single-Flight Serialization:**
   - Inside a tab, at most one `syncNow()` pass runs at a time (`inFlight` + `resyncRequested` flag).
   - Across browser tabs on the same origin, `syncNow()` acquires `navigator.locks.request("casaops-cloud-sync", { ifAvailable: true }, ...)` (with graceful fallback when Web Locks API is absent). If another tab currently holds the lock, this tab skips redundant network work and lets `BroadcastChannel` (`SNAPSHOT_UPDATED` / `METADATA_UPDATED`) deliver the result.
   - Whenever `BroadcastChannel` delivers `SNAPSHOT_UPDATED` or `METADATA_UPDATED (cause: "sync_watermark_updated")`, sibling tabs re-read `SyncWatermark` + local `BackupMetadata`: if `conflict !== null` and the new watermark now matches or supersedes the conflict's remote revision, **sibling tabs automatically close the stale conflict modal**!
2. **Weak-Signal ("Lie-Fi") Timeout & Bounded Retry Backoff:**
   - Every remote adapter call (`listAuthorizedHouseholds`, `pullRemoteState`, `pushRemoteState`) is wrapped with a **`15_000 ms` timeout**.
   - On timeout, `OFFLINE`, or transient `NETWORK_ERROR`, `SyncCoordinator` releases its single-flight lock cleanly, transitions to `status: "offline_pending"`, and schedules a bounded retry timer: **`5s → 15s → 30s → 60s`** (capped at `60s`, reset immediately on `window` `"online"`, `document` `"visibilitychange"` (`visible`), or manual `Sync Now`).
   - **`Sync Now` stays enabled** in `offline_pending` and `error` states (never disabled by stale `navigator.onLine === false`) so a mobile user stepping out of a basement can tap `Sync Now` immediately.
   - When a sync pass completes a push from `offline_pending` to `synced`, `queued_sync_completed_seq` increments so the UI shows a calm 3-second toast (*"Offline changes synced"*).
3. **Debounced Auto-Push (`1000 ms`) & Real-Time Pull (`onSnapshot`):**
   - Local edits from normal app actions (`save`) schedule `syncNow()` after `1000 ms` (coalescing rapid edits into a single Firestore write).
   - `subscribeRemoteState` triggers `syncNow()` immediately on `REMOTE_DELETED` or when `event.remote_revision !== watermark.base_sync_revision` (and `event.payload_checksum !== localChecksum`).
4. **Remote Schema Migration, Validation & Downgrade Protection:**
   - Before validating any pulled remote snapshot:
     - If `remote.schema_version > SCHEMA_VERSION`: reject with `UNSUPPORTED_REMOTE_SCHEMA` (`status: "error"`, never mutating local IndexedDB, never allowing `Keep This Device` to downgrade Cloud).
     - If `remote.schema_version < SCHEMA_VERSION`: run `migrateSnapshotEnvelope()` first, then validate the migrated payload via `validateGraph()`.
     - If `validateGraph()` fails: reject with `INVALID_REMOTE_SNAPSHOT` (`status: "error"`, never mutating local IndexedDB).
5. **Cloud Size Guard (`720 KB` Warning / `900 KB` Ceiling + Recovery Pull):**
   - Before every push, compute `canonicalStringify(local.payload)` and `classifyCloudSyncPayloadSize(...)`:
     - `warning` (`720 KB – 900 KB`): push succeeds normally; `payload_size_status = "warning"` displays a calm tip inside `Data & Sync` popover only.
     - `too_large` (`> 900 KB`): push is blocked with `PAYLOAD_TOO_LARGE_FOR_SYNC` (`status: "error"`), keeping local IndexedDB saves and `Save Backup File` 100% functional.
   - **Recovery pull:** Even while an oversized device is in `PAYLOAD_TOO_LARGE_FOR_SYNC`, incoming remote updates (`onSnapshot` or `Sync Now`) can still **pull** a trimmed cloud snapshot from another device (`pull_remote` when local wasn't newly edited, or `Two Versions Found` with `Use Cloud Version` enabled and `Keep This Device` disabled with clear size explanation).
6. **Fresh Deferred Conflicts & Symmetric Undo Protocol:**
   - While in `status: "conflict"` or `status: "initial_link"`, automatic background pushes/pulls remain paused (even after tapping `Decide Later`, so new local edits stay safely on this device without triggering premature pushes).
   - Calling **`reopenConflict()`** (after `Decide Later`), **`resolveWithCloud()`**, or **`resolveWithLocal()`** ALWAYS refreshes first:
     1. Re-reads latest local snapshot + `BackupMetadata` from `StorageAdapter`.
     2. Re-pulls latest remote state from `SyncAdapter`.
     3. Re-runs `evaluateSyncAction`: if both sides now match (e.g., resolved on another tab/device or undone), fast-forwards watermark and closes the modal cleanly!
     4. Otherwise refreshes `SyncConflictState` (`local`, `remote`, and freshly computed `computeGraphDiffSummary(local, remote)`).
   - **`resolveWithCloud()`:** Applies latest validated remote snapshot via `storage.applyRemoteSnapshot(..., { expected_local_revision, save_pre_import_backup: true })` so the displaced local version is saved in `Data & Sync → Restore Previous Data`.
   - **`resolveWithLocal()`:**
     - Blocked if `remote.schema_version > SCHEMA_VERSION` (`SCHEMA_DOWNGRADE_BLOCKED`) or local exceeds `900 KB` (`PAYLOAD_TOO_LARGE_FOR_SYNC`).
     - When `remote.exists`: saves the displaced remote snapshot locally first via `storage.savePreImportBackup(remoteSnapshot)` so **both choices have symmetric undo** in `Data & Sync → Restore Previous Data`!
     - Executes `pushRemoteState` with `expected_remote_revision = latestRemote.remote_revision`. If a concurrent third edit happened in the meantime, `runTransaction` returns `REMOTE_CONFLICT`, refreshes the modal with the newer cloud diff, and never blind-overwrites.
   - **`downloadBothBackups()`:** Downloads both `casaops-sync-local-YYYY-MM-DD.json` and `casaops-sync-cloud-YYYY-MM-DD.json` without mutating either store and leaves the modal open.
7. **Destructive & Special Local Flow Guardrails:**
   - **`Import Backup File` & `Restore Previous Data` while connected (`synced` / `offline_pending` / `conflict`):**
     - **NEVER** auto-pushes in 1 second unwarned!
     - Requires an explicit 2-way choice in the confirmation step:
       1. **`Sync to All Devices`** (explicit warning: *"This replaces your household plan on all synced devices."* Commits locally, then triggers `syncNow()` cleanly—respecting normal conflict checks if remote changed simultaneously.)
       2. **`Disconnect Sync & Keep Local Only`** (signs out + clears `sync_watermark` first, then commits locally without touching Cloud).
   - **`Clear Local Data` while signed in:**
     - **NEVER** propagates an empty wipe to Cloud!
     - Disconnects Cloud Sync first (`signOut()` + clears `sync_watermark`) and clears local IndexedDB only, displaying an explicit warning: *"Your Cloud household data stays safe, **but any offline edits not yet synced from this device will be permanently lost**."*
   - **`Load Sample Household` while signed in:** Disabled/blocked with plain explanation while connected to a live Cloud household so synthetic demo data can never overwrite real household data.
   - **`Sign Out` Modal:** Always opens an explicit confirmation step inside `SyncModal`:
     - Keeps local data on this device by default and clarifies Cloud retention (*"Your Cloud copy stays safely in your Firebase household; you can delete it anytime in Firebase Console."*).
     - Displays an unchecked checkbox: *"Also erase household data from this device (recommended on shared computers)"*.
     - Whenever **any** unpushed local changes exist (`offline_pending`, `conflict`, `initial_link`, or `error` with dirty local state), shows a clear warning:
       - Checkbox unchecked: *"You have unsynced changes on this device — they will stay only on this device until you sign in again."*
       - Checkbox checked: *"Warning: you have unsynced changes on this device that will be permanently deleted if you erase this device."*
     - Accessible from `Data & Sync`, `Access Pending`, `Household Selection`, `Initial Link`, and `Two Versions Found` (Conflict).
   - **`StorageRecoveryView` / `unsavedState` (storage full) / `volatile` mode:** Pauses all remote pushes while local storage is degraded so corrupted or full-storage state is never pushed to Cloud.

---

## 5. Firebase Implementation, Security Rules & Zero-Secret CI/Deploy

### 5.1 Environment Configuration, Lazy SDK Loading & Auth Strategy (`src/storage/firebaseConfig.ts`)

```ts
export interface FirebaseClientConfig {
  readonly apiKey: string;
  readonly authDomain: string;
  readonly projectId: string;
  readonly appId: string;
}

export interface FirebaseRuntimeOptions {
  readonly config: FirebaseClientConfig | null;
  readonly emulatorHost: string | null; // Strictly allowed ONLY when hostname is "localhost" or "127.0.0.1"
}
```

- Read from `import.meta.env`: `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`, plus optional dev/test-only `VITE_FIREBASE_EMULATOR_HOST` (ignored unless `localhost`/`127.0.0.1`).
- If any of the 4 required variables is missing/blank → `config = null` → `status = "unconfigured"`, zero `firebase/*` dynamic imports, zero network calls.
- When configured, `FirestoreSyncAdapter` dynamically imports `firebase/app`, `firebase/auth`, and `firebase/firestore` on demand.
- **Google Sign-In Strategy (iOS Safari / Standalone PWA Safe):**
  - Always invoke `signInWithPopup(auth, googleProvider)` directly inside the button click/tap handler (preserving user gesture activation on desktop, Android Chrome/PWA, and modern Safari).
  - **Do NOT fall back blindly to cross-origin `signInWithRedirect`** on GitHub Pages (`<owner>.github.io` → `<projectId>.firebaseapp.com`), because third-party storage partitioning (ITP) on iOS Safari and installed iOS PWAs silently breaks cross-origin redirect completion and causes login loops.
  - If `auth/popup-blocked` or `auth/popup-closed-by-user` occurs, return `AUTH_POPUP_BLOCKED` / `AUTH_CANCELLED` with calm recovery copy (*"Sign-in window was blocked or closed. Tap Try Again, allow pop-ups for CasaOps, or open CasaOps in your browser to sign in."*).

### 5.2 Firestore Document Schema

Two document paths under a root `households` collection:

1. **Household Access & Metadata Document:** `households/{householdId}`
   ```json
   {
     "name": "North House",
     "member_uids": ["uid_member_1", "uid_member_2"],
     "created_at": "2026-10-01T12:00:00Z"
   }
   ```
   - Discovered on sign-in via `query(collection(db, "households"), where("member_uids", "array-contains", user.uid))`.
   - Read-only for clients under `firestore.rules`.

2. **Authoritative Whole-Graph State Document:** `households/{householdId}/state/current`
   ```json
   {
     "schema_version": 1,
     "revision": 14,
     "exported_at": "2026-10-12T18:30:00Z",
     "payload_checksum": "a1b2c3...64_lowercase_hex...",
     "payload_json": "{\"spaces\":{...},\"gates\":{...},...}",
     "updated_at": "2026-10-12T18:30:00Z",
     "updated_by_uid": "uid_member_1",
     "updated_by_label": "Alex"
   }
   ```
   - Storing canonical `payload_json` as a single string prevents Firestore map-key escaping issues, avoids automatic nested-field index bloat (40,000-index-entry doc cap), ensures exact SHA-256 checksum parity with local JSON backups, and allows direct UTF-8 byte-size validation in `firestore.rules`.

3. **Transactional Write (`runTransaction`):**
   - Inside `runTransaction(db, async (tx) => { ... })`:
     - Reads `state/current`.
     - If `expected_remote_revision === 0`: asserts `!snap.exists()`; else throws typed `REMOTE_CONFLICT` with `snap.data().revision`.
     - If `expected_remote_revision >= 1`: asserts `snap.exists() && snap.data().revision === expected_remote_revision`; else throws typed `REMOTE_CONFLICT` with actual remote revision.
     - Asserts `!snap.exists() || snapshot.schema_version >= snap.data().schema_version`; else throws `SCHEMA_DOWNGRADE_BLOCKED`.
     - Writes `revision: expected_remote_revision + 1` with sanitized `updated_by_label`.

### 5.3 Canonical `firestore.rules` (Versioned in Repo, Tested Locally in Emulator)

Committed at repository root as `firestore.rules` (zero personal emails, UIDs, or project IDs):

```javascript
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    // Deny all access by default
    match /{document=**} {
      allow read, write: if false;
    }

    function isSignedIn() {
      return request.auth != null;
    }

    function isHouseholdMember(householdId) {
      return isSignedIn()
        && exists(/databases/$(database)/documents/households/$(householdId))
        && request.auth.uid in get(/databases/$(database)/documents/households/$(householdId)).data.member_uids;
    }

    function hasValidStateFields(data) {
      return data.keys().hasOnly([
          'schema_version',
          'revision',
          'exported_at',
          'payload_checksum',
          'payload_json',
          'updated_at',
          'updated_by_uid',
          'updated_by_label'
        ])
        && data.schema_version is int
        && data.schema_version >= 1
        && data.revision is int
        && data.revision >= 1
        && data.exported_at is string
        && data.exported_at.size() >= 20
        && data.exported_at.size() <= 40
        && data.payload_checksum is string
        && data.payload_checksum.size() == 64
        && data.payload_json is string
        && data.payload_json.toUtf8().size() >= 2
        && data.payload_json.toUtf8().size() <= 900000
        && data.updated_at is string
        && data.updated_at.size() >= 20
        && data.updated_at.size() <= 40
        && data.updated_by_uid is string
        && data.updated_by_uid == request.auth.uid
        && data.updated_by_label is string
        && data.updated_by_label.size() >= 1
        && data.updated_by_label.size() <= 60;
    }

    // Household metadata: allowlisted members may read/query only households containing their UID.
    // Creating/editing/deleting households is admin-only (Firebase Console) in Phase 2.
    match /households/{householdId} {
      allow get, list: if isSignedIn()
        && request.auth.uid in resource.data.member_uids;
      allow create, update, delete: if false;

      // Authoritative whole-graph state document
      match /state/current {
        allow get: if isHouseholdMember(householdId);
        allow list, delete: if false;

        allow create: if isHouseholdMember(householdId)
          && hasValidStateFields(request.resource.data)
          && request.resource.data.revision == 1;

        allow update: if isHouseholdMember(householdId)
          && hasValidStateFields(request.resource.data)
          && request.resource.data.revision == resource.data.revision + 1
          && request.resource.data.schema_version >= resource.data.schema_version;
      }
    }
  }
}
```

### 5.4 CI/CD & GitHub Pages Build Wiring (`.github/workflows/deploy.yml`)

```yaml
env:
  VITE_BASE_PATH: ${{ steps.pages.outputs.base_path }}
  VITE_FIREBASE_API_KEY: ${{ vars.VITE_FIREBASE_API_KEY }}
  VITE_FIREBASE_AUTH_DOMAIN: ${{ vars.VITE_FIREBASE_AUTH_DOMAIN }}
  VITE_FIREBASE_PROJECT_ID: ${{ vars.VITE_FIREBASE_PROJECT_ID }}
  VITE_FIREBASE_APP_ID: ${{ vars.VITE_FIREBASE_APP_ID }}
```

- When `vars.*` are unset (PRs, CI, public forks), the build compiles cleanly into **100% local-only mode**.

### 5.5 One-Time Manual Firebase Console Go-Live Checklist (Owner-Only, Zero Agent Credentials)

After implementation PRs merge to `main`, the homeowner performs one ~5-minute setup outside Git:
1. Create a Firebase project on the **Spark Plan** (no billing card attached → \$0 maximum financial exposure).
2. Enable **Authentication → Sign-in method → Google** only (keep Anonymous, Email/Password, and other providers **disabled**). Under **Settings → Authorized domains**, add your active production hostname (`<your-custom-domain>` **or** `<owner>.github.io` if using the default GitHub Pages host; remove `localhost` too if you will never sign into production from a local dev server).
3. Create **Cloud Firestore** in Production mode in the lowest-latency region (e.g., `southamerica-east1`).
4. Paste the repository's reviewed `firestore.rules` into **Firestore → Rules** and publish.
5. Register a Web App in Project Settings and save the 4 public client identifiers (`apiKey`, `authDomain`, `projectId`, `appId`) under **GitHub Repo → Settings → Secrets and variables → Actions → Variables** as `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`.
6. Restrict the Web API Key in Google Cloud Console:
   - **Application restrictions (Websites / HTTP referrers) — minimal production list (2 entries):**
     - `https://<your-custom-domain>/*` *(or `https://<owner>.github.io/*` if you do not use a custom domain; you do not need both when GitHub Pages redirects to your custom domain)*
     - `https://<projectId>.firebaseapp.com/*` *(or your configured `VITE_FIREBASE_AUTH_DOMAIN`, required because Firebase's hosted `/__/auth/handler` popup calls Identity Toolkit from `authDomain`)*
     - *Optional (omit for production-only hardening):* `http://localhost:*` — only add if you intentionally run local `npm run dev` against production Firebase instead of the local Emulator.
   - **API restrictions (3 required APIs only):** **Identity Toolkit API**, **Token Service API** (`securetoken.googleapis.com` — required for hourly auth token refresh!), and **Cloud Firestore API**.
7. Re-run `Deploy PWA to GitHub Pages`, sign in once on CasaOps, copy the shown Account ID (`uid`), and create **only** the metadata document `households/home` in Firestore Console with exact field types:
   - `name` (`string`): e.g. `"North House"`
   - `member_uids` (`array` of `string`): `["<your_uid>"]` (add a partner's UID later to share the household)
   - `created_at` (`string`): ISO timestamp, e.g. `"2026-10-01T12:00:00Z"`
   - **Do NOT create `state/current` manually** — CasaOps initializes `households/home/state/current` automatically at `revision: 1` on first upload.

### 5.6 Auditable Firebase Permissions Matrix & Client-Key Threat Model

Use this baseline table when auditing future specs (for example, `#14` photo attachments or `#21` multi-user collaboration). Any PR requiring a new Google Cloud API, auth provider, domain, or Firestore rule capability **must** update this matrix explicitly:

| Control Surface | Required for `#15` (Baseline) | Must Remain Disabled / Omitted |
| :--- | :--- | :--- |
| **Billing / Plan** | Firebase **Spark Plan** (no billing card attached) | Blaze / pay-as-you-go billing card |
| **Auth Providers** | **Google** OAuth only | Anonymous, Email/Password, Phone, unverified providers |
| **Auth Authorized Domains** | Active production host (`<your-custom-domain>` or `<owner>.github.io`) + `<projectId>.firebaseapp.com` | Unused fallback hosts; omit `localhost` for production-only projects |
| **API Key HTTP Referrers** | `https://<active-production-host>/*` + `https://<projectId>.firebaseapp.com/*` | Wildcard `*`, unused fallback hosts, `http://localhost:*` (unless explicitly developing against prod) |
| **API Key Allowed APIs** | `Identity Toolkit API`, `Token Service API` (`securetoken.googleapis.com`), `Cloud Firestore API` | All other GCP/Firebase APIs (e.g., Cloud Storage, Maps, AI/Gemini, Functions) until explicitly specified |
| **Firestore Rules (`firestore.rules`)** | Deny-by-default; `member_uids` allowlist read/list on `households/{id}`; monotonic-revision + non-downgrading + `<= 900 KB` UTF-8 write on `state/current` | Client `create`/`update`/`delete` on `households/{id}`; `list`/`delete` on `state/current`; unauthenticated access |

#### Public Client-Config Threat Model
- **Public by design:** The 4 `VITE_FIREBASE_*` values are compiled into the static JS bundle and are visible to anyone inspecting the site. They identify the Firebase project—they are **not** secrets and hold **zero** admin privileges.
- **Actual security boundary:** Data confidentiality and integrity are enforced server-side by `firestore.rules` (Google-authenticated `request.auth.uid in member_uids`) plus Google OAuth Authorized Domains. HTTP Referrer restrictions are a browser-level anti-abuse/quota hygiene layer (spoofable outside a browser via `curl`).
- **Residual risk surface (accepted on Spark Plan):**
  1. An uninvited person could sign in with their own Google account and create an Auth user entry, but receives `PERMISSION_DENIED` (`Access Pending`) with zero Firestore read/write access.
  2. A targeted script with spoofed `Referer` headers could consume daily Spark free-tier quotas, temporarily pausing Cloud Sync (`offline_pending`) until daily quota reset while local IndexedDB continues working 100% offline at **\$0 financial risk**.
  3. The primary real-world compromise vector is the homeowner's Google account or an unlocked shared device—mitigated by Google account 2FA/passkeys and CasaOps's shared-device `Sign Out & Erase Device` flow.

---

## 6. UX Flows, Copy & Operational Integration (`src/ui/`)

### 6.1 Calm Single-Slot Header Trigger (`DataBackupMenu`)

Cloud Sync reuses the existing `DataBackupMenu` header slot (no second header button on `360px` mobile):

- **When `status === "unconfigured"`:** Zero visual change from Phase 1 (`Data & Backup`).
- **When Cloud Sync is configured, header trigger priority order:**
  1. `unsavedState !== null` → Desktop: `Unsaved` (danger — local storage full)
  2. `persistenceMode === "volatile"` → Desktop: `Temporary` (warning)
  3. `sync.status === "conflict"` → Desktop: `Sync · Review`, Mobile: Cloud icon + red dot, `aria-label`: `"Cloud sync — two versions need review"`
  4. `sync.status === "error"` → Desktop: `Sync · Paused`, Mobile: Cloud icon + red dot, `aria-label`: `"Cloud sync paused — tap for details"`
  5. `sync.status === "access_pending"` / `"household_select"` / `"initial_link"` → Desktop: `Sync · Connect`, Mobile: Cloud icon + amber dot, `aria-label`: `"Cloud sync — finish connecting"`
  6. `sync.status === "offline_pending"` → Desktop: `Saved Offline`, Mobile: CloudOff icon + amber dot, `aria-label`: `"Saved offline — will sync when online"`
  7. `sync.status === "syncing"` / `"connecting"` → Desktop: `Signing in…` / `Connecting…` / `Syncing…`, Mobile: spinning sync indicator (or `<Cloud>` + static info badge under `prefers-reduced-motion: reduce`) + `3px` header hairline progress bar (suppressed while full-canvas initial loading is shown), phase-aware `aria-label` (see [docs/specs/progress-indicators.md](./progress-indicators.md) §4.3)
  8. `sync.status === "synced"` → Desktop: `Synced`, Mobile: CloudCheck icon (no nagging dot!), `aria-label`: `"Cloud sync up to date"`
  9. `sync.status === "local_only"` → Existing local backup status (`Backup · Up to date` / `Backup · N changes`)

### 6.2 Onboarding Discoverability & Queued-Sync Feedback

- **Empty State & Sample Household Banner (`local_only`):** When Cloud Sync is configured and the user is signed out on a fresh or demo device, display a calm secondary CTA: `Sign in with Google to load your household` alongside the existing onboarding actions—so mobile users don't have to hunt inside an icon-only header menu. If popup blocking or a sign-in error occurs from this CTA, surface the recovery message visibly on screen (via `errorNotice` / inline alert right below the CTA, never trapped only inside the closed `Data & Sync` popover).
- **Initial Pull Loading State:** While `is_initial_pull_loading === true` on an empty/demo device, `AppShell` renders the staged `InitialSyncLoadingCard` across all pillars (`Focus`, `Explore`, `Graph`) with `5s` stall actions and bounded `15s` timeout recovery (see [docs/specs/progress-indicators.md](./progress-indicators.md) §4.2).
- **Queued Offline Sync Toast:** When `queued_sync_completed_seq` increments after queued offline edits successfully sync, show a transient 3-second `--z-toast` (*"Offline changes synced"*) anchored above `var(--mobile-bottom-clearance)` so mobile users stepping out of a basement receive clear confirmation.

### 6.3 `Data & Sync` Popover Layout (`--z-dropdown`)

When configured, `DataBackupMenu` becomes **Data & Sync**, showing a compact **Cloud Sync** section above a clean divider followed by **Local Backup** (removing developer `(JSON)` jargon from buttons: `Save Backup File`, `Import Backup File`, `Download Unsaved Backup`):

- **`local_only`:** `Sign in with Google` button + calm privacy/portability reassurance: *"Keep your household synced across phone and computer. Stored privately in your own Firebase account (free tier) — only people you allow can access it, and local backup files always stay available."*
- **`access_pending` / `household_select` / `initial_link`:** Compact prompt with `Open Setup` button + `Sign Out`.
- **`synced` / `syncing` / `offline_pending`:**
  - Household header: `<household_name> · <N> member(s)` + signed-in account line (`Signed in as <email or display_name>`) so users can verify privacy and access at a glance.
  - Status line:
    - `synced`: `Synced · <short timestamp>`
    - `syncing` / `connecting`: staged `StageStatusPanel` (`Waiting for Google sign-in…`, `Checking household access…`, `Downloading household changes…`, `Updating household on this device…`, `Uploading household changes…`, or `Syncing household…`, plus `5s` slow-sync detail; see [docs/specs/progress-indicators.md](./progress-indicators.md) §4.3)
    - `offline_pending`: `Saved on this device — will sync automatically when you're back online.`
  - **80% size notice (popover only, never in header):** When `payload_size_status === "warning"`, show a calm muted note: *"Household plan is at ~80% of the cloud sync size limit. Trim old notes or archive completed items if needed."*
  - Actions: **`Sync Now`** (stays enabled in `offline_pending` and `synced` for immediate manual retry; disabled with inline spinner + `Syncing…` while `syncing`) + **`Sign Out`** (opens Sign Out confirmation inside `SyncModal`).
- **`conflict`:** Calm alert box: *"Two versions found — sync is paused so nothing is overwritten. New edits stay saved on this device until you choose."* + `Review & Choose` button + `Sign Out`.
- **`error`:** Plain-language recovery message tailored to the error:
  - `UNSUPPORTED_REMOTE_SCHEMA`: *"Your household was updated by a newer version of CasaOps. Reload to update this app — your local edits stay safe on this device."* (+ `Reload App` button)
  - `PAYLOAD_TOO_LARGE_FOR_SYNC`: *"This device's household plan exceeds the cloud sync size limit (900 KB). Trim old notes or save a backup file; local saves still work normally."* (+ `Sync Now` to pull if trimmed on another device)
  - `PERMISSION_DENIED`: *"This account no longer has access to this household. Contact your household owner or sign out."*
  - Actions: `Sync Now` (when retryable) + `Sign Out`.

### 6.4 Shared Responsive `SyncModal` Shell (`--z-modal`)

One responsive Layer 4 modal shell (`SyncModal`) renders all blocking or explicit-choice sync flows—keeping UI modular and preventing modal sprawl:

1. **`Access Pending` (auto-opens right after sign-in when 0 households match):**
   - Heading: `Connect Your Account to a Household`
   - Plain guidance: *"Signed in as <name or email>. Send your Account ID below to your household owner so they can add you, then tap Check Again."*
   - Read-only Account ID chip (single-line ellipsized `<span>` with full `title`) + `Copy Account ID` button (inline `Copied` feedback).
   - Muted owner setup note below the chip: *"Setting up your own household for the first time? Add this Account ID to your household's `member_uids` list in Firebase Console, then tap Check Again."*
   - Actions: `Check Again` (primary), `Sign Out` (secondary).
2. **`Household Selection` (auto-opens when 2+ households match):**
   - Lists each authorized household as a full-width `>= 44px` selectable card + `Sign Out`.
3. **`Initial Link / Remote Reset Upload` (`initial_link_upload` or `remote_reset_upload`):**
   - Heading: `Upload Household Plan to Cloud Sync?` (or `Cloud Household Was Reset — Re-upload Plan?` for `remote_reset_upload`, explaining that no remote snapshot currently exists).
   - Shows local summary (`N items: X tasks, Y spaces, Z contacts`) and target household name (`North House`).
   - Actions: `Upload to Cloud` (primary; pushes with `expected_remote_revision = 0`), `Decide Later` (pauses sync; edits stay on this device), `Sign Out`.
4. **`Two Versions Found` (`concurrent_conflict` or `initial_link_both`):**
   - Heading: `Two Versions Found` (conflict) or `Choose Which Household Plan to Keep` (initial link).
   - Plain-language intro: *"Both this device and <household_name> have changes. Review the differences below — nothing is overwritten until you choose."*
   - Two comparison cards (stacked on `< 768px`, side-by-side on `>= 768px`):
     - **This Device:** `Last edited: <timestamp>`, compact count summary, and a read-only **Differences** list from `computeGraphDiffSummary` showing up to 5 rows (`Only here` / `Different on both` pill + single-line ellipsized item title, plus `+N more` and any note/link count like `2 notes · 1 link`). Zero checkboxes or per-item merge controls.
     - **Cloud Household (`<household_name>`):** `Last updated: <timestamp> · by <updated_by_label>`, compact count summary, and read-only **Differences** list (up to 5 rows + `+N more` + note/link count).
   - Safety helper: `Download Both Copies` (saves both backup files without mutating either store or closing the modal).
   - Symmetric resolution actions (each `>= 44px` full-width on mobile):
     - **`Use Cloud Version`** — *"Saves this device's version in Data & Sync → Restore Previous Data."*
     - **`Keep This Device`** — *"Saves the Cloud version in Data & Sync → Restore Previous Data."* (Disabled with plain explanation if local > 900 KB or remote uses a newer app version.)
   - Secondary footer actions: `Decide Later` (*"Pauses sync; edits stay on this device"*) + `Sign Out`.
5. **`Sign Out` Confirmation:**
   - Heading: `Sign Out of Cloud Sync?`
   - Default reassurance: *"Your household data stays saved on this device. Your Cloud copy also remains in your Firebase household (you can delete it anytime in Firebase Console)."*
   - Unchecked checkbox: *"Also erase household data from this device (for shared computers)"*.
   - Dynamic unsynced-changes warning (whenever any unpushed local changes exist in `offline_pending`, `conflict`, `initial_link`, or `error`): warns that unsynced changes will stay local-only (unchecked) or be **permanently deleted** (checked).
   - Actions: `Sign Out` (or `Sign Out & Erase Device` danger style when checked) + `Cancel`.

---

## 7. UI & Visual Invariants

Per [docs/design-system.md](../design-system.md) Section 5.1:

- **Tokens & Themes:**
  - Zero hardcoded `#hex`, `rgb()`, or `hsl()` color literals in any new or modified `.module.css` files.
  - All sync surfaces reuse canonical semantic tokens already defined in [`src/ui/styles/tokens.css`](../../src/ui/styles/tokens.css) (verified light + dark WCAG AA ≥ 4.5:1 parity):
    - `synced` / `Only here` positive pill: `--color-status-ready-bg`, `--color-status-ready-ink`, `--color-status-ready-border`
    - `syncing` / `Edited` info pill: `--color-status-calendar-bg`, `--color-status-calendar-ink`, `--color-status-calendar-border`
    - `offline_pending` / `initial_link` / `access_pending` / `80% size notice`: `--color-status-nudge-bg`, `--color-status-nudge-ink`, `--color-status-nudge-border`
    - `conflict` / `error` / destructive sign-out warning: `--color-status-overdue-bg`, `--color-status-overdue-ink`, `--color-status-overdue-border`
    - Modal & card surfaces: `--color-surface`, `--color-surface-subtle`, `--color-surface-elevated`, `--color-backdrop`, `--color-ink`, `--color-ink-muted`, `--color-border`, `--color-accent`, `--color-accent-ink`, `--color-danger`, `--color-danger-bg`, `--color-danger-ink`.
  - No new `--color-*` tokens are required; any future addition must declare both `:root` and `@media (prefers-color-scheme: dark)` counterparts and pass `src/test/designSystemBoundary.test.ts`.
- **Elevation & Fixed Chrome:**
  - `DataBackupMenu` popover remains at `z-index: var(--z-dropdown)` (`50`), anchored below `AppShell` header (`--z-header`, `30`), using the canonical `useDismissiblePopover` hook (`pointerdown` capture + `Escape`).
  - `SyncModal` renders as a Layer 4 dialog at `z-index: var(--z-modal)` (`90`) with backdrop inside the modal stacking container, fully occluding `AppShell.bottomNav` (`40`) and `AppShell.fab` (`45`) with internal vertical scrolling on `360×800` viewports (`max-height: calc(100dvh - var(--space-8))`, `overflow-y: auto`).
  - The transient 3-second *"Offline changes synced"* toast renders at `z-index: var(--z-toast)` (`80`) anchored above `bottom: var(--mobile-bottom-clearance)` on `< 768px` with zero overlap against `AppShell.bottomNav`, `AppShell.fab`, or `PwaUpdateBanner`.
  - Global `errorNotice` remains visibly surfaced inside `SyncModal` when active per `docs/design-system.md` §3.2.4.
- **Responsive Geometry & Stress States:**
  - At `360×800` mobile:
    - Header trigger keeps compact icon-only footprint (`>= 44px × 44px`, `--touch-target-min`) with zero horizontal overflow (`scrollWidth <= clientWidth`).
    - `Data & Sync` popover constrains width to `min(340px, calc(100vw - var(--space-6)))` and scrolls vertically inside viewport bounds.
    - Long household names, emails, Account IDs, and diff item titles place `min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;` on inner `<span>` children (never combining `display: flex` + `text-overflow: ellipsis` on the same rule) and expose full text via `title`.
    - `SyncModal` stacks `This Device` and `Cloud Household` comparison cards vertically on `< 768px` (side-by-side on `>= 768px`) with every interactive button `min-height: var(--touch-target-min)` (`44px`).
- **UI Audit Registry (`e2e/ui-audit-scenarios.ts`):**
  - Register two new Playwright audit scenarios using a deterministic injected fake sync harness (zero live Firebase network calls in E2E):
    1. `sync-data-menu-open` — Populated Sample Household + Cloud Sync `offline_pending` + `80% size warning` with `Data & Sync` popover open (`mobile` + `desktop`, `light` + `dark`).
    2. `sync-conflict-modal` — Populated Sample Household + active `SyncModal` (`Two Versions Found`) showing stacked/side-by-side comparison cards with populated `Differences` highlights (`mobile` + `desktop`, `light` + `dark`).

---

## 8. Proposed Module Organization & Testing Strategy

```text
firestore.rules                                  # Deny-by-default Firestore Security Rules (repo root)
src/domain/
├── syncState.ts                                 # Pure SyncWatermark, evaluateSyncAction, computeGraphDiffSummary, size/label helpers
└── syncState.test.ts                            # >= 95% branch/statement unit tests covering full truth table & diff summary
src/storage/
├── storageAdapter.ts                            # + getSyncWatermark, applyRemoteSnapshot, updateSyncWatermark, savePreImportBackup
├── indexedDbStorageAdapter.ts                   # Atomic meta-store sync_watermark + remote apply + pre-import save + BroadcastChannel
├── memoryStorageAdapter.ts                      # Full contract parity for deterministic tests
├── syncAdapter.ts                               # Pluggable SyncAdapter interface & typed SyncError
├── fakeSyncAdapter.ts                           # Deterministic multi-device in-memory SyncAdapter for TDD
├── firebaseConfig.ts                            # VITE_FIREBASE_* parser + localhost-only emulator guard
├── firestoreSyncAdapter.ts                      # Lazy Firebase Auth (popup-first) + Firestore runTransaction + onSnapshot
├── syncCoordinator.ts                           # Cross-tab locked, single-flight 4-state SyncCoordinator with 15s timeout & backoff
└── *.test.ts                                    # Unit + multi-device simulation + Emulator rules tests
src/ui/shell/
├── DataBackupMenu.tsx                           # Upgraded calmly to Data & Sync when configured
├── SyncModal.tsx                                # Shared --z-modal shell (Access Pending, Picker, Initial Link, Conflict, Sign Out)
└── *.test.tsx                                   # RTL tests for all states, modals, and guardrails
e2e/
└── ui-audit-scenarios.ts                        # + sync-data-menu-open, sync-conflict-modal
```

### Testing Layers
1. **Pure Domain TDD (`src/domain/syncState.test.ts`):** Exhaustive tests for `evaluateSyncAction`, `computeGraphDiffSummary` (entities, edges, notes/specs, 5-item cap, deterministic ordering), `classifyCloudSyncPayloadSize` (ok / 720 KB warning / 900 KB block), `sanitizeSyncActorLabel`, and `validateSyncWatermark`.
2. **Multi-Device Deterministic Simulation (`src/storage/syncCoordinator.test.ts`):** Two independent `InMemoryStorageAdapter` instances (PC + Phone) connected to one shared `FakeSyncAdapter`, verifying:
   - Offline edits on Phone + concurrent edits on PC → `conflict` with accurate `computeGraphDiffSummary` highlights.
   - Symmetric undo: both `resolveWithCloud` and `resolveWithLocal` populate `pre_import_backup`; `resolveWithLocal` refreshes latest remote/local state after `Decide Later` and re-triggers conflict if a 3rd edit occurred.
   - `15_000 ms` lie-fi timeout transitions cleanly to `offline_pending` and retries on backoff / manual `Sync Now`.
   - Two-tab coordination: cross-tab lock prevents duplicate pushes; Tab 1 resolution closes Tab 2's stale conflict modal via `BroadcastChannel`.
   - Older remote `schema_version` migrates before `validateGraph`; newer remote `schema_version` blocks both local apply and `Keep This Device` downgrade; oversized (>900 KB) device still pulls trimmed remote snapshot.
   - Guardrails: linking untouched Sample Household demo to an empty cloud household clears the demo locally before recording rev 0; `Clear Local Data` disconnects without wiping cloud; `Import Backup` / `Restore Previous Data` honor explicit `Sync to All Devices` vs `Disconnect & Local Only`.
3. **Security Rules Verification (`firestore.rules`):** Automated test suite against the Firebase Firestore Emulator (`@firebase/rules-unit-testing`) proving unauthorized accounts, UID spoofing, revision skips/regressions, schema version downgrades, deletes, household metadata edits, and >900,000 UTF-8 byte payloads (including multi-byte UTF-8 characters) all receive `PERMISSION_DENIED`.
4. **UI Component & Real-Browser E2E Tests:** React Testing Library tests for `DataBackupMenu`, `SyncModal` (all 5 modes), Empty State/Sample Household sign-in CTA, initial-pull loader, 3s queued-sync toast, and Import/Restore/Clear guardrails + Playwright WCAG AA contrast, geometry, and hit-testing audit across `360×800` & `1280×800` in `light` & `dark`.

---

## 9. Acceptance Criteria & TDD Test Matrix

1. **AC-1 (Zero-Config Local-Only Parity):** When `VITE_FIREBASE_*` variables are unset, `isCloudSyncConfigured()` returns `false`, zero Firebase SDK modules load, zero network calls occur, and Phase 1 local IndexedDB + JSON backup UX operates identically with zero cloud chrome.
2. **AC-2 (Pure 4-State Sync Matrix & Diff Summary):** `evaluateSyncAction` and `computeGraphDiffSummary` deterministically cover all initial-link (including `clear_unmodified_demo` on empty cloud), steady-state, Undo-convergence, remote-reset, and 2-way diff highlight cases (entities + edges + notes, capped at 5) with ≥ 90% domain coverage.
3. **AC-3 (Atomic Local Watermark, Symmetric Undo & Multi-Tab Coherence):** `applyRemoteSnapshot`, `updateSyncWatermark`, and `savePreImportBackup` keep `SyncWatermark`, `BackupMetadata`, and `pre_import_backup` atomic across both adapters, serialize pushes via cross-tab lock, and close stale conflict modals on sibling tabs.
4. **AC-4 (Readable Conflict Review & Zero Silent Overwrite):** Concurrent offline edits trigger `REMOTE_CONFLICT`, pause sync, and open `Two Versions Found` showing `This Device` vs `Cloud Household` changed-item titles, note/link counts, timestamps, and sanitized actor attribution (`sanitizeSyncActorLabel`).
5. **AC-5 (Symmetric Undo & Fresh Deferred Resolution):**
   - `Use Cloud Version` saves displaced local data in `Data & Sync → Restore Previous Data`.
   - `Keep This Device` saves displaced Cloud data in `Data & Sync → Restore Previous Data`, refreshes local/remote state if previously deferred via `Decide Later`, and re-opens conflict if a 3rd concurrent edit occurred.
   - `Download Both Copies` exports both snapshots locally without mutating either store.
6. **AC-6 (Remote Migration, Validation & Downgrade Defense):** Older remote snapshots migrate before `validateGraph()`; cyclic/malformed or newer-schema remote snapshots are rejected cleanly without mutating local storage; stale clients cannot downgrade Cloud `schema_version` via `Keep This Device` or Firestore Rules.
7. **AC-7 (Weak-Signal Timeout, Retry Backoff & Queued Sync Toast):** Remote calls exceeding `15_000 ms` abort cleanly to `offline_pending` with bounded backoff (`5s→15s→30s→60s`), `Sync Now` remains tappable in `offline_pending`/`error`, and syncing queued offline edits shows the 3s *"Offline changes synced"* toast above `--mobile-bottom-clearance`.
8. **AC-8 (Cloud Size Warning, Ceiling & Oversized Pull Recovery):** Payloads at 720–900 KB display a popover-only warning; payloads >900 KB block pushes (`PAYLOAD_TOO_LARGE_FOR_SYNC`) while preserving local saves, backup export, and the ability to pull a trimmed cloud snapshot from another device.
9. **AC-9 (Household Discovery, Onboarding, Demo Isolation & Popup-First Auth):** Google Sign-In uses gesture-bound `signInWithPopup` with visible on-screen popup-blocked/browser recovery (no blind cross-origin redirect loop); 0 authorized households auto-opens `Access Pending` with guidance + `Copy Account ID` + `Check Again`; linking an untouched Sample Household demo to an empty cloud household clears the demo locally before syncing; Empty State and Sample Household show a sign-in CTA and initial-pull loading state.
10. **AC-10 (Destructive Action & Backup Freshness Guardrails):**
    - `Import Backup File` and `Restore Previous Data` while synced require an explicit choice (`Sync to All Devices` vs `Disconnect Sync & Keep Local Only`)—never silently auto-pushing in 1 second.
    - `Clear Local Data` disconnects sync first and explicitly warns that unpushed offline edits will be lost while Cloud stays safe.
    - `Load Sample Household` is blocked while connected; `Sign Out` opens a confirmation modal showing cloud-retention clarity, local-wipe checkbox, and unsynced-changes warnings across all unpushed states (`offline_pending`, `conflict`, `initial_link`, `error`).
    - Local backup nags suppress only when `status === "synced"` and resume cleanly otherwise.
11. **AC-11 (Firestore Rules & Setup Accuracy):** `firestore.rules` passes Emulator tests proving non-members, UID spoofing, revision regressions, schema downgrades, deletes, household edits, and >900,000 UTF-8 byte payloads receive `PERMISSION_DENIED`; Go-Live checklist accurately lists Identity Toolkit + Token Service + Firestore APIs, `https://<projectId>.firebaseapp.com/*` referrer, and exact `households/home` field types.
12. **AC-12 (PWA Service Worker & Build Hygiene):** `vite-plugin-pwa` excludes `/__/auth` from `navigateFallback`, `.github/workflows/deploy.yml` injects optional `VITE_FIREBASE_*` variables cleanly, and zero personal data or secrets exist in Git.
13. **AC-13 (UI & Visual Invariants):** `sync-data-menu-open` and `sync-conflict-modal` pass Playwright WCAG AA contrast, zero horizontal overflow, ≥ 44px touch targets, and non-occlusion checks across `360×800` mobile and `1280×800` desktop in both `light` and `dark` themes.

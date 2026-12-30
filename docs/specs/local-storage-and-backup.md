# CasaOps — Local Storage, IndexedDB & Versioned JSON Backup Specification (`src/storage/` & `src/domain/`)

- **Originating Issue:** `#9` (`feat(storage): implement StorageAdapter, IndexedDB persistence, and versioned JSON export/import`)
- **Foundational & Companion Specs:** [`docs/domain-model.md`](../domain-model.md), [`docs/ux-views.md`](../ux-views.md) (§8, §10.1), [`docs/specs/domain-engine.md`](./domain-engine.md) (§1, §2.2, §3, §4.5)
- **Target Module Boundaries:** `src/domain/` (pure snapshot envelope, migration pipeline, seed normalization, backup freshness, export formatting) and `src/storage/` (`StorageAdapter`, `IndexedDbStorageAdapter`, `InMemoryStorageAdapter`, `CasaOps` storage wiring)

> **Privacy note:** All examples, identifiers, filenames, and fixtures in this specification are strictly synthetic and anonymized. Real household data stays strictly in local browser storage (or private user-controlled backups outside Git).

---

## 1. Purpose, Scope & Architectural Boundaries

This specification defines the complete, implementation-ready persistence and backup contract for **Phase 1 (Offline-First PWA)** of **CasaOps**. It persists the full household graph locally inside the browser's IndexedDB behind a clean, pluggable `StorageAdapter<TPayload, TSummary>` interface, paired with atomic versioned JSON export/import, Day-1 private seed ergonomics, backup freshness tracking, optimistic multi-tab concurrency, disaster-recovery safeguards, and clean Phase 2 extension hooks (`#14` photo attachments & `.zip` backup; `#15` client-side `SyncAdapter`).

### In Scope (`#9`)
1. **Pure Domain Persistence Contracts (`src/domain/`):**
   - Strict `SnapshotEnvelope<TPayload>` v1 validation (`SCHEMA_VERSION = 1`), version-before-allowlist checking, strict Gregorian `exported_at` validation (reusing `validateIsoTimestamp` from `#8`), rejection of unknown top-level envelope keys, and structured multi-issue validation diagnostics (`SnapshotValidationIssue`) compatible with `#8`'s `GraphValidationIssue`.
   - Sequential pure snapshot migration pipeline (`v1 → vN`) with structured step errors.
   - Pure, non-short-circuiting Day-1 seed normalization (`normalizeCasaOpsSeedPayload`) enabling lean, hand-authored or externally generated canonical v1 JSON files while reporting every typo and structural/cycle error in one pass.
   - Pure backup freshness & nudge evaluation (`evaluateBackupFreshness`, including volatile-storage mode), pure `BackupMetadata` validation/self-healing (`validateBackupMetadata`, `resolveBackupMetadata`), canonical JSON serialization (`canonicalStringify`), ES2023 pure `utf8ByteLength`, and pure export formatters (`formatBackupFilename`, `formatRawRecoveryFilename`, `formatSnapshotForExport`).
2. **Storage Adapter Layer (`src/storage/`):**
   - Upgraded generic `StorageAdapter<TPayload, TSummary>` interface decoupled from concrete graph internals via injected pure callbacks (`validatePayload`, `migrations`, `normalizePayload`, `summarizePayload`).
   - `IndexedDbStorageAdapter` implementing atomic whole-snapshot persistence, local `meta` store with corrupt-metadata self-healing, single-slot reversible `pre_import_backup` rollback (with undo-vs-redo clarity, freshness restoration, and post-edit redo cleanup), internal `"pre_migration_backup"` safety record, reserved `attachments` object store (`#14`), optimistic `revision` concurrency, `BroadcastChannel` multi-tab notifications, `onversionchange` / `onblocked` lifecycle handling, best-effort quota-resilient export, hardened emergency raw rescue export, and optional `requestPersistentStorage()` / `getStorageEstimate()`.
   - Full contract parity in `InMemoryStorageAdapter` (`persistence_mode: "volatile"`, for deterministic tests and degraded-browser fallback).
   - Concrete `CasaOps` storage factory (`createCasaOpsIndexedDbStorage`, `createCasaOpsMemoryStorage`) binding `CasaOpsGraph`, `validateGraph`, `normalizeCasaOpsSeedPayload`, and `summarizeCasaOpsGraph` with zero DTO translation.

### Out of Scope (`#9`)
- Visual React components for the **Data & Backup** menu, backup freshness badge, 4-step import modal, or Day-1 onboarding banner (implemented in UI issues `#10`–`#13` consuming the contracts defined here).
- Binary image compression, media storage inside `attachments`, and `.zip` archive packaging (Issue `#14`).
- Remote `SyncAdapter` implementations such as private GitHub repo, Google Drive, Firestore, or Postgres (Issue `#15` / future phases).

### Non-Negotiable Architecture Rules
1. **Strict `src/domain/` Purity:** Every persistence-contract module under `src/domain/` must compile under `tsconfig.domain.json` (`lib: ["ES2023"]`, `types: []`, `strict: true`, `noUncheckedIndexedAccess: true`) with zero React, DOM, `window`, `TextEncoder`, `structuredClone`, IndexedDB, `BroadcastChannel`, Web Crypto, or Node built-in imports, and zero implicit `Date.now()` / `new Date()` / `Math.random()` calls.
2. **Non-Throwing `Result<T, E>` Boundary:** All `StorageAdapter` methods catch browser/IndexedDB exceptions and return typed `Result<T, StorageError>`. No storage failure may throw an unhandled rejection into UI callers.
3. **Zero Silent Data Loss:** Invalid or cyclic JSON imports are rejected **before** mutating local storage. Corrupt or unsupported-version stored records found on `load()` are **never** silently deleted or overwritten.
4. **Zero-DTO Alignment with `#8`:** The v1 `SnapshotEnvelope<CasaOpsGraph>` payload persists `CasaOpsGraph` (`spaces`, `gates`, `deliverables`, `tasks`, `bundles`, `contacts`, `edges`, `timeline`, `reference_specs`, `cancellation_reviews`) verbatim. Persisted cancellation review dismissals live in `payload.cancellation_reviews` (`docs/specs/domain-engine.md` §3.3 & §3.4), traveling intact through JSON export/import and future sync.
5. **External Database Portability:** Because `StorageAdapter` isolates physical storage behind whole-snapshot revisioned operations, future external backends (GitHub/Drive JSON in `#15`, Firestore documents, or Postgres `jsonb`/relational tables) plug in behind `SyncAdapter` / `StorageAdapter` while preserving whole-graph `G_prec` acyclicity via monotonic graph revisions.

---

## 2. Pure Domain Persistence Contracts (`src/domain/`)

### 2.1 Snapshot Envelope & Structured Validation Diagnostics (`src/domain/snapshot.ts`)

- **Schema `v4` (`#19`, [`docs/specs/recurring-maintenance.md`](./recurring-maintenance.md)):** Bumps `SCHEMA_VERSION` from `3 → 4` with an idempotent `v3 → v4` migration defaulting missing `Task.recurrence` to `null` and migrating `edges.targets` entries from `deliverable_id` to `entity_id`, paired with strict `seedNormalization` allowlists and `UNSUPPORTED_SCHEMA_VERSION` / `UNSUPPORTED_REMOTE_SCHEMA` safety for older clients.

```ts
export const SCHEMA_VERSION = 4 as const; // v1 -> v2 (blueprint #84) -> v3 (scheduled_date #18) -> v4 (recurrence & TARGETS entity_id #19)

export interface SnapshotMediaEntry {
  readonly mime: MediaMimeType; // "image/png" | "image/jpeg" | "image/webp"
  readonly sha256: string;      // 64-character lowercase hex digest
  readonly data_base64: string; // non-empty base64-encoded image bytes
}

export type SnapshotMediaMap = Readonly<Record<EntityId, SnapshotMediaEntry>>;

export interface SnapshotEnvelope<TPayload> {
  readonly schema_version: number;
  readonly exported_at: IsoTimestamp;
  readonly payload: TPayload;
  readonly media?: SnapshotMediaMap; // optional; valid only when schema_version >= 2
}

export interface SnapshotValidationIssue {
  readonly code: string;
  readonly path: string; // see Path Standardization Rule below
  readonly message: string;
  readonly allowed_fields?: readonly string[]; // populated on UNKNOWN_FIELD / UNKNOWN_ENVELOPE_FIELD
  readonly cycle?: unknown;                    // structurally compatible with CycleDiagnostic from #8 ({ steps, hint_code, message })
  readonly cycle_node_ids?: readonly EntityId[];
}

export type PayloadValidator<TPayload> = (payload: unknown) => Result<TPayload, string>;

export type StructuredPayloadValidator<TPayload> = (
  payload: unknown,
) => Result<TPayload, readonly SnapshotValidationIssue[]>;

export interface NormalizationContext {
  readonly exported_at: IsoTimestamp;
  readonly source_version: number;
}

export interface NormalizedPayloadResult {
  readonly payload: unknown;
  readonly defaults_applied: boolean;
  readonly issues: readonly SnapshotValidationIssue[];
}

export type PayloadNormalizer = (
  payload: unknown,
  ctx: NormalizationContext,
) => NormalizedPayloadResult;

export interface SnapshotValidationError {
  readonly code:
    | "INVALID_ENVELOPE"
    | "INVALID_SCHEMA_VERSION"
    | "UNSUPPORTED_SCHEMA_VERSION"
    | "INVALID_TIMESTAMP"
    | "MISSING_PAYLOAD"
    | "INVALID_PAYLOAD";
  readonly message: string;
  readonly issues: readonly SnapshotValidationIssue[];
  readonly found_version?: number;
  readonly supported_version?: number;
}
```

#### Strict Envelope Validation Order (`validateSnapshotEnvelope(input, maxSupportedVersion = SCHEMA_VERSION)`)
Checks execute in this exact order so newer backups from future app versions are **never** misclassified as corrupt files even if a future version adds new top-level envelope keys:
1. **Plain object check:** Input must be a non-null plain JSON object (`!Array.isArray(input)`) → `INVALID_ENVELOPE`.
2. **`schema_version` type/range check:** Must be a positive safe integer (`Number.isSafeInteger(v) && v >= 1`) → `INVALID_SCHEMA_VERSION`.
3. **Future-version check (BEFORE top-level key allowlist):** If `schema_version > maxSupportedVersion` → `UNSUPPORTED_SCHEMA_VERSION` with `found_version`, `supported_version`, and issue at path `"schema_version"`.
4. **Strict top-level key allowlist:**
   - For `schema_version === 1`: only `"schema_version"`, `"exported_at"`, and `"payload"` are permitted (a v1 envelope containing `"media"` is rejected with `UNKNOWN_ENVELOPE_FIELD`).
   - For `schema_version >= 2`: `"schema_version"`, `"exported_at"`, `"payload"`, and optional `"media"` are permitted. Any extra top-level key (e.g., `"version"`, `"exportedAt"`, `"meta"`) produces `INVALID_ENVELOPE` with an issue `{ code: "UNKNOWN_ENVELOPE_FIELD", path: key, allowed_fields: [...], message: ... }` for every unexpected key.
5. **`exported_at` strict Gregorian check:** Must pass `validateIsoTimestamp` (`docs/specs/domain-engine.md` §2.2), rejecting silent calendar rollovers such as `"2026-02-29T12:00:00Z"` → `INVALID_TIMESTAMP`. *(In hand-authored Day-1 seeds, `exported_at` serves two roles: anchoring default `created_at`/`updated_at` timestamps and establishing the content age shown in Import Preview.)*
6. **`payload` presence check:** Must be defined and non-null (`payload !== undefined && payload !== null`) → `MISSING_PAYLOAD`.
7. **Optional v2+ `media` strict validation:** When `schema_version >= 2` and `"media"` is defined, it must be a plain object keyed by valid trimmed `EntityId`s where every entry contains strictly `{ mime, sha256, data_base64 }` (unknown keys rejected, supported MIME `"image/png" | "image/jpeg" | "image/webp"`, 64-char lowercase hex `sha256`, non-empty `data_base64`). SHA-256 bytes are recomputed on import via `hydrateImportedMedia` / `importMediaOnlyFromBackupJson` (`src/storage/blueprintBackupMedia.ts`).

#### Path Standardization & Compatibility with `#8`
- **Standalone payload validators** (`validateGraph` in `#8`, `normalizeCasaOpsSeedPayload` in `#9`) report **payload-relative** paths (`"timelines"`, `"edges.unknown"`, `"tasks.t1.due_date"`, `"edges.has_contact[0].label"`, `"timeline[0].event.foo"`, `"g_prec"`, or `""` for root payload type errors).
- **At the envelope/import boundary** (`validateStructuredSnapshotEnvelope`, `StorageError.issues`), envelope issues stay root-relative (`"schema_version"`, `"exported_at"`, `"version"`) and all payload-scoped issues are consistently prefixed with `"payload."` (or `"payload"` when empty)—eliminating mixed prefixes and disambiguating envelope `"exported_at"` from a misplaced `"payload.exported_at"`.
- `GraphValidationIssue` (`docs/specs/domain-engine.md` §4.5) is directly assignable to `SnapshotValidationIssue`, preserving `path`, `code`, `cycle` (`CycleDiagnostic`: `{ steps, hint_code, message }`), and `cycle_node_ids`. Existing `PayloadValidator<TPayload>` remains supported via `adaptStringPayloadValidator(validator)` and `validateTypedSnapshotEnvelope`.

### 2.2 Sequential Schema Migration Pipeline (`src/domain/snapshotMigration.ts`)

```ts
export interface MigrationContext {
  readonly exported_at: IsoTimestamp;
}

export type SnapshotMigrationStepError =
  | string
  | readonly SnapshotValidationIssue[];

export interface SnapshotMigrationStep {
  readonly from_version: number;
  readonly to_version: number; // must equal from_version + 1
  readonly migrate: (
    payload: unknown,
    ctx: MigrationContext,
  ) => Result<unknown, SnapshotMigrationStepError>;
}

export type SnapshotMigrationRegistry = readonly SnapshotMigrationStep[];

export interface SnapshotMigrationError {
  readonly code:
    | "INVALID_MIGRATION_REGISTRY"
    | "UNSUPPORTED_SCHEMA_VERSION"
    | "MIGRATION_FAILED";
  readonly message: string;
  readonly issues: readonly SnapshotValidationIssue[];
  readonly from_version?: number;
  readonly to_version?: number;
  readonly found_version?: number;
  readonly supported_version?: number;
}

export interface MigratedSnapshotEnvelope {
  readonly envelope: SnapshotEnvelope<unknown>; // schema_version === targetVersion; exported_at preserved verbatim
  readonly migrated_from_version: number | null; // null if already at targetVersion
}

export function migrateSnapshotEnvelope(
  envelope: SnapshotEnvelope<unknown>,
  registry: SnapshotMigrationRegistry,
  targetVersion?: number, // defaults to SCHEMA_VERSION
): Result<MigratedSnapshotEnvelope, SnapshotMigrationError>;
```

#### Migration Pipeline Invariants
1. **Registry Validation:** Before executing, verify every step satisfies `Number.isSafeInteger(from_version) && from_version >= 1`, `to_version === from_version + 1`, and no duplicate `from_version` exists; otherwise return `INVALID_MIGRATION_REGISTRY` (mapped to `MIGRATION_FAILED` in `StorageError`).
2. **Version Guards:**
   - `envelope.schema_version > targetVersion` → `UNSUPPORTED_SCHEMA_VERSION` (`found_version`, `supported_version`).
   - `envelope.schema_version === targetVersion` → returns `ok({ envelope, migrated_from_version: null })` with zero modification.
3. **Sequential Execution & Output Guarantee:** For `v = envelope.schema_version` while `v < targetVersion`: look up step `from_version === v`; if missing, return `MIGRATION_FAILED` naming the missing transition; run `step.migrate(currentPayload, { exported_at: envelope.exported_at })`; if it returns `err`, halt immediately and return `MIGRATION_FAILED` with `from_version: v`, `to_version: v + 1`, and normalized `issues` (converting a string error into a single payload-relative `SnapshotValidationIssue` at path `""`, which `prefixPayloadIssues` prefixes to `"payload"` at the import boundary). On success, return `envelope` with `schema_version: targetVersion`, **preserving `exported_at` verbatim**, and `migrated_from_version: initialVersion`.
4. **Pure & Non-Mutating:** Migration steps must never mutate input objects in place. `CASAOPS_SNAPSHOT_MIGRATIONS` registers both the pure, idempotent `v1 → v2` migration step (`docs/specs/house-blueprint-map.md` §7.1, adding empty `fixtures`, `edges.targets`, `floor_plans`, and `regions`) and the idempotent `v2 → v3` migration step (`#18`, defaulting missing `Task.scheduled_date` fields to `null` while preserving existing valid dates), matching `SCHEMA_VERSION = 3`.
5. **Device-Local UI Reminder Storage (Strictly Excluded from Snapshots & Backups):** Per-device reminder preferences (`casaops.ui.reminderPrefs.v1`) and daily notification deduplication ledger (`casaops.ui.reminderLedger.v1`) are managed in `src/storage/reminderPreferences.ts` via browser `localStorage` (with in-memory fallback). They are **never** stored inside `CasaOpsGraph`, JSON backups, or Cloud Sync payloads. `Clear Local Data` resets `casaops.ui.reminderLedger.v1` while preserving `casaops.ui.reminderPrefs.v1`.

### 2.3 Canonical Day-1 Seed Normalization (`src/domain/seedNormalization.ts`)

To support **one-click loading of a private Day-1 household checklist** crafted outside Git without maintaining a separate shorthand format, `normalizeCasaOpsSeedPayload` accepts any canonical v1, v2, or v3 `CasaOpsGraph` (returning it verbatim with `defaults_applied: false` and `issues: []`) **and** fills omitted optional fields cleanly (including optional `Task.scheduled_date` defaulting to `null`)—**without short-circuiting** so typo diagnostics and `validateGraph`'s 4-phase schema/forest/`G_prec`/containment diagnostics are always reported together in **one pass**:

```ts
export function normalizeCasaOpsSeedPayload(
  rawPayload: unknown,
  ctx: NormalizationContext,
): NormalizedPayloadResult;
```

#### Exact Normalization & One-Pass Multi-Error Rules
1. **Version Scope:** Applies v1 CasaOps normalization rules when `ctx.source_version === 1`. For `ctx.source_version > 1`, returns `{ payload: rawPayload, defaults_applied: false, issues: [] }` unless a future version registers its own normalizer. *(Because normalization runs **before** `migrateSnapshotEnvelope` during import, a lean v1 Day-1 seed imported into a future v2 app is cleanly normalized to canonical v1 before `v1 → v2` migration runs!)*
2. **Non-Short-Circuiting Unknown-Key Guard:**
   - Uses `ReadonlySet<string>` allowlists (never JS `in`, avoiding prototype-key collisions like `toString` or `__proto__`) and constructs fresh plain objects without mutating inputs.
   - Whenever an unexpected key is encountered on `payload`, `edges`, any entity map entry, any edge object, `TimelineEntry` (`kind: "note" | "system"` and all 7 `SystemTimelineEvent` variants), `ReferenceSpec`, or `CancellationReview`:
     1. Records `{ code: "UNKNOWN_FIELD", path, allowed_fields, message }` where `message` explicitly lists the sorted valid field names for that object/variant (e.g., for `"due_date"` on a `Task`, lists `follow_up_date` among the allowed task fields).
     2. **Strips** that unknown key from the normalized copy passed downstream to `validatePayload` so `validatePayload` still executes cleanly without emitting duplicate unknown-field noise, while the import pipeline merges `[...normResult.issues, ...payloadIssues]` and rejects whenever `normResult.issues.length > 0 || !payloadResult.ok`.
   - If a `TimelineEntry` or `SystemTimelineEvent` has a missing or unrecognized `kind`/`type` discriminant, skips key stripping on that item and passes it through for `validateGraph` to report cleanly.
3. **Safe Omitted Defaults (Strictly When `=== undefined`):**
   - **Top-level `payload`:** omitted entity maps (`spaces`, `gates`, `deliverables`, `tasks`, `bundles`, `contacts`) → `{}`; omitted `edges` (or omitted arrays inside `edges`: `depends_on`, `fulfills`, `advances`, `in_space`, `in_bundle`, `has_contact`) → `[]`; omitted `timeline`, `reference_specs`, `cancellation_reviews` → `[]`.
   - **Entity map entries (`[mapKey, rawEntity]` when `rawEntity` is a plain object):**
     - Omitted `id` → filled from `mapKey` (explicit `id`, even if mismatched, is never overwritten so `validateGraph` catches mismatches).
     - Omitted `created_at` → `ctx.exported_at`; omitted `updated_at` → `created_at` (if provided and valid string) else `ctx.exported_at`.
     - Omitted optional fields:
       - `Space`: `description: ""`, `parent_id: null`
       - `Gate`: `description: ""`, `parent_id: null`, `unlock_date: null`, `follow_up_date: null`, `priority: null`
       - `Deliverable`: `description: ""`
       - `Task`: `description: ""`, `parent_id: null`, `execution_type: null`, `follow_up_date: null`
       - `Bundle`: `description: ""`, `notes: ""`
       - `Contact`: `role_or_trade: ""`, `phone: ""`, `email: ""`, `notes: ""`
     - **Required fields are NEVER defaulted:** `title` (`name` on `Contact`), `status` (`Gate`, `Deliverable`, `Task`), `priority` (`Deliverable`, `Task`), `ball_in_court` (`Gate`, `Task`), and `kind` (`Bundle`) must be explicitly provided.
   - **Edges & auxiliary records:**
     - `edges.has_contact[i]`: omitted `role` → `null`.
     - `reference_specs[i]`: omitted `created_at` → `ctx.exported_at`; omitted `updated_at` → `created_at` else `ctx.exported_at`.
     - `cancellation_reviews[i]`: omitted `dismissed_at` → `null`.
   - Explicitly provided non-object or wrong-typed values (e.g., `tasks: []`, `description: 123`) are passed through untouched so `validateGraph` reports the exact type error.
4. **Fault-Tolerant Synergy with `#8`:** Because `validateGraph` (`docs/specs/domain-engine.md` §4.5) runs all 4 phases fault-tolerantly without halting on the first error, a Day-1 seed containing a typo (`due_date`), a missing required `priority` on a `Deliverable`, AND a circular dependency between two `Task`s surfaces **all three issues together** on the very first `previewImport` / `commitImport` call.
5. **Full Round-Trip Fidelity Invariant:** Given an already-complete exported `CasaOpsGraph`, `normalizeCasaOpsSeedPayload` returns `defaults_applied: false`, `issues: []`, and preserves every field verbatim.

### 2.4 Backup Freshness, Metadata Self-Healing & Pure Export Formatters (`src/domain/backupFreshness.ts`)

```ts
export type PersistenceMode = "persistent" | "volatile";

export interface BackupMetadata {
  readonly revision: number;                            // monotonic non-negative safe integer; 0 on fresh empty DB
  readonly first_modified_at: IsoTimestamp | null;      // timestamp of first unexported edit since empty/import/export baseline
  readonly last_modified_at: IsoTimestamp | null;       // null when DB has no current snapshot
  readonly last_exported_at: IsoTimestamp | null;       // null until exportJson()/markExported() succeeds on this device
  readonly unexported_change_count: number;             // safe integer >= 0; incremented on changed save, reset to 0 on export/import/clear
  readonly nudge_dismissed_at: IsoTimestamp | null;     // persisted snooze timestamp; cleared on export/import/clear
  readonly nudge_dismissed_change_count: number | null; // unexported_change_count at dismiss time
  readonly payload_checksum: string | null;             // 64-char lowercase SHA-256 hex digest of canonicalStringify(payload); null when empty
  // Reserved optional Phase 2 SyncAdapter slots (null / omitted in Phase 1):
  readonly base_sync_revision?: number | null;
  readonly last_synced_at?: IsoTimestamp | null;
}

export interface BackupNudgeThresholds {
  readonly max_unexported_changes: number; // default: 25 (positive safe integer >= 1)
  readonly max_days_since_export: number;  // default: 7  (positive safe integer >= 1)
}

export const DEFAULT_BACKUP_NUDGE_THRESHOLDS: BackupNudgeThresholds = {
  max_unexported_changes: 25,
  max_days_since_export: 7,
};

export type BackupFreshnessStatus = "empty" | "up_to_date" | "unexported_changes";
export type BackupNudgeReason =
  | "change_count"
  | "days_elapsed"
  | "both"
  | "volatile_storage"
  | null;

export interface BackupFreshnessState {
  readonly status: BackupFreshnessStatus;
  readonly persistence_mode: PersistenceMode;
  readonly unexported_changes: number;
  readonly baseline_at: IsoTimestamp | null;
  readonly last_exported_at: IsoTimestamp | null;
  readonly last_modified_at: IsoTimestamp | null;
  readonly days_since_baseline: number; // non-negative integer whole days (clamped >= 0)
  readonly should_nudge: boolean;
  readonly nudge_reason: BackupNudgeReason;
}

export interface EvaluateBackupFreshnessOptions {
  readonly thresholds?: Partial<BackupNudgeThresholds>;
  readonly persistence_mode?: PersistenceMode; // default: "persistent"
}

export interface FormattedSnapshotExport {
  readonly json: string;
  readonly filename: string;
  readonly exported_at: IsoTimestamp;
  readonly byte_size: number; // pure ES2023 UTF-8 byte length
}

export function evaluateBackupFreshness(
  meta: BackupMetadata,
  now: IsoTimestamp,
  options?: EvaluateBackupFreshnessOptions,
): Result<BackupFreshnessState, { readonly code: "INVALID_TIMESTAMP" | "INVALID_THRESHOLD"; readonly message: string }>;

export function validateBackupMetadata(raw: unknown): Result<BackupMetadata, string>;

export function resolveBackupMetadata(input: {
  readonly rawMeta: unknown;
  readonly hasCurrentSnapshot: boolean;
  readonly fallbackTimestamp: IsoTimestamp | null;
  readonly computedChecksum: string | null;
}): { readonly meta: BackupMetadata; readonly healed: boolean };

export function formatBackupFilename(
  localDate: IsoDate,
): Result<string, { readonly code: "INVALID_DATE"; readonly message: string }>;

export function formatRawRecoveryFilename(
  localDate: IsoDate,
): Result<string, { readonly code: "INVALID_DATE"; readonly message: string }>;

export function formatSnapshotForExport<TPayload>(
  snapshot: SnapshotEnvelope<TPayload>,
  localDate: IsoDate,
): Result<FormattedSnapshotExport, { readonly code: "INVALID_DATE" | "INVALID_TIMESTAMP"; readonly message: string }>;

export function canonicalStringify(value: unknown): string;
export function utf8ByteLength(value: string): number;
```

#### Exact Freshness, Nudge, Self-Healing & Formatting Rules
1. **Empty DB (`meta.last_modified_at === null`):** `status: "empty"`, `unexported_changes: 0`, `baseline_at: null`, `days_since_baseline: 0`, `should_nudge: false`, `nudge_reason: null`.
2. **Up to Date (`meta.unexported_change_count === 0`):** `status: "up_to_date"`, `unexported_changes: 0`, `baseline_at: meta.last_exported_at ?? meta.last_modified_at`, `should_nudge: false`, `nudge_reason: null`.
3. **Unexported Changes (`meta.unexported_change_count > 0`):**
   - `baseline_at = meta.last_exported_at ?? meta.first_modified_at ?? meta.last_modified_at`.
   - `days_since_baseline = Math.max(0, Math.floor((Date.parse(now) - Date.parse(baseline_at)) / 86_400_000))` (clamped at `0` so backward clock jumps never produce negative days).
   - **Volatile storage mode (`persistence_mode === "volatile"`, e.g. in-memory private-browser fallback):**
     - If `meta.nudge_dismissed_at === null`: `should_nudge = true`, `nudge_reason = "volatile_storage"`.
     - If dismissed: `changesSinceDismiss = Math.max(0, meta.unexported_change_count - (meta.nudge_dismissed_change_count ?? 0))` and `daysSinceDismiss = Math.max(0, Math.floor((Date.parse(now) - Date.parse(meta.nudge_dismissed_at)) / 86_400_000))`. Re-triggers on `changesSinceDismiss >= 1 || daysSinceDismiss >= max_days_since_export` with `nudge_reason = "volatile_storage"` (so Dismiss visibly works, while any new unsaved edit in a volatile tab immediately re-warns before tab close).
   - **Persistent storage mode (`persistence_mode === "persistent"`):**
     - If `meta.nudge_dismissed_at === null`: `byChanges = meta.unexported_change_count >= max_unexported_changes`; `byDays = days_since_baseline >= max_days_since_export`.
     - Else: `changesSinceDismiss = Math.max(0, meta.unexported_change_count - (meta.nudge_dismissed_change_count ?? 0))`; `daysSinceDismiss = Math.max(0, Math.floor((Date.parse(now) - Date.parse(meta.nudge_dismissed_at)) / 86_400_000))`; `byChanges = changesSinceDismiss >= max_unexported_changes`; `byDays = daysSinceDismiss >= max_days_since_export`.
     - `should_nudge = byChanges || byDays`; `nudge_reason` is `"both"`, `"change_count"`, `"days_elapsed"`, or `null`.
4. **Deterministic `BackupMetadata` Validation & Self-Healing (`resolveBackupMetadata`):**
   - Used universally across **every** storage method (`getMetadata`, `load`, `save`, `exportJson`, `markExported`, `previewImport`, `commitImport`, `restorePreImportBackup`, `dismissBackupNudge`, `clear`) so `revision` can **never** become `NaN` or desync between read and write operations.
   - Validates `revision` (`Number.isSafeInteger(v) && v >= 0`), timestamps (`IsoTimestamp | null`), `unexported_change_count` (safe int `>= 0`), `nudge_dismissed_change_count` (safe int `>= 0 | null`), `payload_checksum` (64-char lowercase hex `| null`), optional Phase 2 fields, and snapshot-presence consistency (`!hasCurrentSnapshot => last_modified_at === null && payload_checksum === null`; `hasCurrentSnapshot && fallbackTimestamp !== null => last_modified_at !== null`).
   - When missing or corrupt (`healed: true`): preserves valid `revision` if present, otherwise falls back deterministically to `hasCurrentSnapshot ? 1 : 0`. If `hasCurrentSnapshot`: sets `first_modified_at = last_modified_at = fallbackTimestamp`, `last_exported_at = null`, `unexported_change_count = fallbackTimestamp !== null ? 1 : 0` (safe durability default—never falsely reporting `"up_to_date"` after metadata corruption), `nudge_dismissed_at = null`, `nudge_dismissed_change_count = null`, `payload_checksum = computedChecksum`. If `!hasCurrentSnapshot`: sets all timestamps and `payload_checksum` to `null` and `unexported_change_count = 0`.
5. **Pure Export Formatters & Canonicalization:**
   - `formatBackupFilename(localDate)` → `"casaops-backup-${localDate}.json"` (`docs/ux-views.md` §8).
   - `formatRawRecoveryFilename(localDate)` → `"casaops-raw-recovery-${localDate}.json"` (distinct from healthy backups so homeowners never confuse a corrupt dump with a valid backup).
   - `formatSnapshotForExport(snapshot, localDate)` validates `localDate` and `snapshot.exported_at`, formats 2-space pretty JSON, and computes pure ES2023 `utf8ByteLength`—enabling immediate download of an unsaved in-memory edit even if `save()` failed with `QUOTA_EXCEEDED`.
   - `canonicalStringify(value)` recursively sorts object keys by UTF-16 code units (preserving array order) so two semantically identical payloads always yield the exact same SHA-256 `payload_checksum`.
   - `utf8ByteLength(value)` computes exact UTF-8 byte count via pure ES2023 UTF-16 code-unit inspection (handling surrogate pairs cleanly without `TextEncoder`).

---

## 3. Storage Adapter Interface & Error Model (`src/storage/`)

### 3.1 Granular Typed Error Model (`src/storage/storageAdapter.ts`)

```ts
export type StorageErrorCode =
  | "NOT_FOUND"
  | "INVALID_INPUT"
  | "INVALID_JSON"
  | "INVALID_SNAPSHOT"
  | "UNSUPPORTED_SCHEMA_VERSION"
  | "MIGRATION_FAILED"
  | "PAYLOAD_TOO_LARGE"
  | "REVISION_CONFLICT"
  | "CORRUPT_STORED_DATA"
  | "QUOTA_EXCEEDED"
  | "STORAGE_UNAVAILABLE"
  | "DATABASE_VERSION_MISMATCH"
  | "UPGRADE_BLOCKED"
  | "STORAGE_TIMEOUT"
  | "TRANSACTION_ABORTED";

export interface StorageError {
  readonly code: StorageErrorCode;
  readonly message: string;
  readonly issues?: readonly SnapshotValidationIssue[];
  readonly expected_revision?: number;
  readonly actual_revision?: number;
  readonly byte_size?: number;
  readonly max_bytes?: number;
  readonly found_version?: number;
  readonly supported_version?: number;
  readonly cause_name?: string;
}
```

### 3.2 Adapter Types & Operations

```ts
export interface LoadSnapshotResult<TPayload> {
  readonly snapshot: SnapshotEnvelope<TPayload> | null;
  readonly meta: BackupMetadata;
  readonly migrated_from_version: number | null;
}

export interface SaveOptions {
  readonly expected_revision?: number;
  readonly now?: IsoTimestamp;
}

export interface SaveResult {
  readonly revision: number;
  readonly meta: BackupMetadata;
  readonly changed: boolean; // false when payload_checksum matches stored valid snapshot
}

export interface ExportOptions {
  readonly now?: IsoTimestamp;
  readonly local_date?: IsoDate;
  readonly record_export?: boolean; // default: true; pass false to defer freshness reset to markExported()
}

export interface ExportedBackup {
  readonly json: string;           // UTF-8, 2-space pretty-printed SnapshotEnvelope JSON
  readonly filename: string;       // casaops-backup-YYYY-MM-DD.json
  readonly exported_at: IsoTimestamp;
  readonly revision: number;
  readonly byte_size: number;
  readonly meta: BackupMetadata;
  readonly metadata_updated: boolean; // false when record_export: false, revision drifted concurrently, or quota blocked meta write
}

export interface MarkExportedOptions {
  readonly expected_revision?: number;
  readonly now?: IsoTimestamp;
}

export interface MarkExportedResult {
  readonly meta: BackupMetadata;
  readonly metadata_updated: boolean;
}

export interface RawExportOptions {
  readonly local_date?: IsoDate;
}

export interface RawRecoveryExport {
  readonly json: string;
  readonly filename: string; // casaops-raw-recovery-YYYY-MM-DD.json
  readonly byte_size: number;
}

export type CurrentStorageState =
  | "empty"
  | "valid"
  | "corrupt"
  | "unsupported_version"
  | "migration_failed";

export interface ImportPreview<TSummary = unknown> {
  readonly incoming_schema_version: number;          // original schema_version declared in the imported file
  readonly migrated_from_version: number | null;     // non-null iff incoming_schema_version < target schemaVersion
  readonly incoming_exported_at: IsoTimestamp;
  readonly incoming_summary: TSummary | null;
  readonly incoming_checksum: string;
  readonly normalized_defaults_applied: boolean;
  readonly current_state: CurrentStorageState;
  readonly current_schema_version: number | null;    // populated when current_state is "valid" or "unsupported_version"
  readonly current_revision: number;
  readonly current_last_modified_at: IsoTimestamp | null;
  readonly current_snapshot_exported_at: IsoTimestamp | null;
  readonly current_last_exported_at: IsoTimestamp | null;
  readonly current_unexported_change_count: number;
  readonly current_summary: TSummary | null;
  readonly has_existing_data: boolean;
  readonly is_identical_to_current: boolean;
  readonly is_incoming_older_than_current: boolean;
  readonly will_create_pre_import_backup: boolean;
}

export interface CommitImportOptions {
  readonly expected_revision?: number;
  readonly now?: IsoTimestamp;
  readonly skip_pre_import_backup?: boolean; // default: false
}

export interface CommitImportResult<TPayload> {
  readonly snapshot: SnapshotEnvelope<TPayload>;
  readonly meta: BackupMetadata;
  readonly migrated_from_version: number | null;
  readonly normalized_defaults_applied: boolean;
  readonly pre_import_backup_saved: boolean;
}

export type PreImportBackupKind = "pre_import_backup" | "post_restore_redo";

export interface PreImportBackupSummary<TSummary = unknown> {
  readonly kind: PreImportBackupKind;
  readonly saved_at: IsoTimestamp;
  readonly original_revision: number;
  readonly original_exported_at: IsoTimestamp;
  readonly original_last_modified_at: IsoTimestamp | null;
  readonly original_unexported_change_count: number;
  readonly summary: TSummary | null;
}

export interface RestoreBackupResult<TPayload> {
  readonly snapshot: SnapshotEnvelope<TPayload>;
  readonly meta: BackupMetadata;
  readonly migrated_from_version: number | null;
  readonly restored_from_kind: PreImportBackupKind;
  readonly swapped_backup_kind: PreImportBackupKind | null;
}

export interface ClearOptions {
  readonly expected_revision?: number;
}

export type StorageChangeEvent =
  | {
      readonly type: "SNAPSHOT_UPDATED";
      readonly source_tab_id: string;
      readonly revision: number;
      readonly cause: "save" | "import" | "restore_pre_import" | "migration";
    }
  | {
      readonly type: "METADATA_UPDATED";
      readonly source_tab_id: string;
      readonly revision: number;
      readonly cause: "export" | "nudge_dismissed" | "pre_import_backup_cleared";
    }
  | {
      readonly type: "STORAGE_CLEARED";
      readonly source_tab_id: string;
      readonly revision: number;
    }
  | {
      readonly type: "DATABASE_VERSION_CHANGE";
      readonly old_version: number;
      readonly new_version: number | null; // null when database was deleted
    };

export type StorageChangeListener = (event: StorageChangeEvent) => void;

export interface StorageAdapter<TPayload, TSummary = unknown> {
  readonly persistence_mode: PersistenceMode;

  load(): Promise<Result<LoadSnapshotResult<TPayload>, StorageError>>;
  save(
    snapshot: SnapshotEnvelope<TPayload>,
    options?: SaveOptions,
  ): Promise<Result<SaveResult, StorageError>>;
  clear(options?: ClearOptions): Promise<Result<void, StorageError>>;

  getMetadata(): Promise<Result<BackupMetadata, StorageError>>;
  dismissBackupNudge(now?: IsoTimestamp): Promise<Result<BackupMetadata, StorageError>>;

  exportJson(options?: ExportOptions): Promise<Result<ExportedBackup, StorageError>>;
  markExported(options?: MarkExportedOptions): Promise<Result<MarkExportedResult, StorageError>>;
  exportRawStoredJson(options?: RawExportOptions): Promise<Result<RawRecoveryExport, StorageError>>;

  previewImport(rawJson: string): Promise<Result<ImportPreview<TSummary>, StorageError>>;
  commitImport(
    rawJson: string,
    options?: CommitImportOptions,
  ): Promise<Result<CommitImportResult<TPayload>, StorageError>>;
  importJson(rawJson: string): Promise<Result<SnapshotEnvelope<TPayload>, StorageError>>;

  getPreImportBackupSummary(): Promise<Result<PreImportBackupSummary<TSummary> | null, StorageError>>;
  restorePreImportBackup(
    options?: SaveOptions,
  ): Promise<Result<RestoreBackupResult<TPayload>, StorageError>>;
  clearPreImportBackup(): Promise<Result<void, StorageError>>;

  subscribe(listener: StorageChangeListener): () => void;
  close(): void;
}
```

### 3.3 Adapter Configuration Contract (`StorageAdapterConfig`)

Both `IndexedDbStorageAdapter` (`persistence_mode = "persistent"`) and `InMemoryStorageAdapter` (`persistence_mode = "volatile"`) accept the same injected domain configuration:

```ts
export interface StorageAdapterConfig<TPayload, TSummary = unknown> {
  readonly validatePayload: StructuredPayloadValidator<TPayload>;
  readonly normalizePayload?: PayloadNormalizer;
  readonly migrations?: SnapshotMigrationRegistry; // defaults to []
  readonly summarizePayload?: (payload: TPayload) => TSummary;
  readonly schemaVersion?: number;                 // defaults to SCHEMA_VERSION (1)
  readonly maxJsonBytes?: number;                  // defaults to 10 * 1024 * 1024 (10 MiB)
  readonly clock?: () => IsoTimestamp;             // injectable for deterministic tests
  readonly localDateClock?: () => IsoDate;         // injectable for deterministic tests
}
```

---

## 4. IndexedDB Physical Layout, Transactions & Concurrency

### 4.1 Database Schema (`dbName = "casaops"`, `dbVersion = 2`)

| Object Store | Key Path / Keys | Stored Record Shape | Purpose |
| :--- | :--- | :--- | :--- |
| `snapshots` | Out-of-line string keys: `"current"`, `"pre_import_backup"`, and internal `"pre_migration_backup"` | `StoredSnapshotRecord` (`"current"`): `{ envelope, saved_at }`<br>`StoredPreImportBackupRecord` (`"pre_import_backup"`): `{ envelope, saved_at, kind, original_revision, original_first_modified_at, original_last_modified_at, original_last_exported_at, original_unexported_change_count, original_nudge_dismissed_at, original_nudge_dismissed_change_count }`<br>`StoredPreMigrationBackupRecord` (`"pre_migration_backup"`): `{ envelope, saved_at, original_revision, from_version }` | Atomic whole-snapshot storage, single-slot reversible pre-import rollback with full freshness restoration, and raw pre-migration safety copy |
| `meta` | Out-of-line string key: `"state"` (plus `"sync_watermark"` for `#15`) | `BackupMetadata` / `SyncWatermark` | Strictly local backup freshness, monotonic `revision`, `payload_checksum`, and client-side sync watermark |
| `attachments` | Out-of-line string keys: attachment `EntityId` | *(Reserved empty store in Phase 1)* | Pre-allocated object store for Phase 2 compressed offline photo blobs (`#14`), avoiding unnecessary migrations later |
| `media` | Out-of-line string keys: `MediaRef.id` (`EntityId`) | `StoredMediaRecord`: `{ id, sha256, mime, byte_size, blob, stored_at }` | Dedicated `BlueprintMediaStore` object store (`#84`) holding hash-verified floor plan image `Blob`s outside the graph document |

- **`IndexedDbStorageAdapterOptions`:** Extends `StorageAdapterConfig` with optional:
  - `dbName?: string` (default `CASAOPS_DB_NAME = "casaops"`)
  - `dbVersion?: number` (default `CASAOPS_DB_VERSION = 2`; validated positive safe integer, enabling deterministic tests of `onversionchange`, `onblocked`, and `VersionError`)
  - `openBlockedTimeoutMs?: number` (default `3000`; validated positive safe integer)
  - `openTimeoutMs?: number` (default `5000`; validated positive safe integer — overall upper bound for silent `indexedDB.open()` hangs that never fire `onsuccess`, `onerror`, or `onblocked`)
  - `transactionTimeoutMs?: number` (default `10000`; validated positive safe integer — upper bound for stalled IndexedDB read/write transactions)
  - `indexedDB?: IDBFactory` (default `globalThis.indexedDB`)
  - `broadcastChannelFactory?: (name: string) => BroadcastChannel`
  - `tabId?: string`
- **Database Upgrade (`onupgradeneeded`):** Idempotently creates `"snapshots"`, `"meta"`, and `"attachments"` on v1+ and adds `"media"` (`STORE_MEDIA`) on v2+ (`v1 → v2` preserves existing `"snapshots"`, `"meta"`, and reserved `"attachments"` stores untouched). Both `IndexedDbStorageAdapter` and `IndexedDbBlueprintMediaStore` handle `onversionchange` cleanly by closing cached handles so cross-tab upgrades never hang.
- **Blueprint Media Store & Backup Helpers (`src/storage/blueprintMediaStore.ts`, `src/storage/blueprintBackupMedia.ts`):**
  - `BlueprintMediaStore` (`IndexedDbBlueprintMediaStore` + `InMemoryBlueprintMediaStore`) verifies SHA-256 of raw `Blob` bytes before every write (`HASH_MISMATCH` rejects without writing) and pairs with `cleanupOrphanedMedia(store, referencedIds, retainedUndoIds)` so undo-retained plan images are never prematurely deleted.
  - `estimateMediaExport` and `buildExportEnvelopeWithMedia` warn above `25 MB` total media (`MEDIA_EXPORT_WARN_BYTES`), refuse above `100 MB` (`MEDIA_EXPORT_MAX_BYTES` → `MEDIA_EXPORT_TOO_LARGE`), and report `missing_floor_count` for floors absent on the current device.
  - `hydrateImportedMedia` recomputes SHA-256 on full imports and returns `missing_or_mismatched_floor_ids` without failing graph import; `importMediaOnlyFromBackupJson` ignores `payload`, validates top-level `media` strictly, writes only entries matching a current `FloorPlan.media.sha256` under that floor's `media.id`, and never mutates graph storage or triggers sync.
- **Multi-Tab Schema Upgrade & Mobile Lifecycle Safety (`onversionchange`, `onblocked`, Timeouts, & Background Release):**
  - Every opened `IDBDatabase` registers `db.onversionchange = (event) => { db.close(); clearCachedConnection(); emitLocalEvent({ type: "DATABASE_VERSION_CHANGE", old_version: event.oldVersion, new_version: event.newVersion }); }`. Crucially, `DATABASE_VERSION_CHANGE` dispatches directly to **local** `subscribe()` listeners (not filtered by `source_tab_id`) while keeping listeners registered, so a background tab immediately prompts the homeowner to refresh (or export in-memory data if `new_version === null`) before they keep typing.
  - **Silent `indexedDB.open()` Hang Protection:** `openDatabase()` starts a bounded timer (`openTimeoutMs`, default `5000ms`) immediately upon calling `indexedDB.open(...)`. If neither `onsuccess`, `onerror`, nor `onblocked` fires before expiry (as observed on mobile browsers when a frozen background tab wedges the database open queue), the request resolves with `err({ code: "STORAGE_TIMEOUT", ... })`, clears the cached `dbPromise` so a subsequent retry opens cleanly, and immediately closes any late-arriving `IDBDatabase` handle so it never leaks as a zombie blocker. If `onupgradeneeded` fires, the timer extends to `Math.max(openTimeoutMs, transactionTimeoutMs)` so schema upgrades remain bounded without prematurely aborting legitimate upgrades.
  - `openRequest.onblocked`: clears the generic `openTimeoutMs` timer and starts a bounded `openBlockedTimeoutMs` timer (default `3000ms`); clears the timer immediately if `onsuccess`, `onerror`, or `close()` fires before expiry. If the timer expires while still blocked, resolves with `err({ code: "UPGRADE_BLOCKED", ... })` and ensures that if `openRequest.onsuccess` fires later, the late `IDBDatabase` handle is closed immediately so it never leaks as a zombie blocker.
  - **Bounded Transaction Timeout:** Every IndexedDB transaction (`readSnapshotAndMeta`, `readSnapshotSlotWithPresence`, `readSyncWatermark`, `runAtomicWriteTransaction`) is guarded by `transactionTimeoutMs` (default `10000ms`). On expiry, it attempts `tx.abort()`, closes and evicts the cached `IDBDatabase` handle, and resolves `err({ code: "STORAGE_TIMEOUT", ... })`.
  - **Background / Frozen Tab Connection Release:** To prevent hidden or browser-frozen mobile tabs from holding open `IDBDatabase` connections that stall other tabs, the adapter listens for `document` `"visibilitychange"` (when `visibilityState === "hidden"`), `document` `"freeze"`, and `window` `"pagehide"`. When idle (`activeOpCount === 0`), it immediately calls `db.close()` and clears the cached handle (transparently re-opening on the next operation); if an operation is in-flight during `"visibilitychange"` (`"hidden"`), it defers release until active operations finish (`"freeze"` and `"pagehide"` close the cached handle immediately while letting in-flight transactions complete per the W3C IndexedDB spec, plus release on idle). Listeners are removed on `close()`.

### 4.2 Unified Stored-Record Reader & Exact Operation Semantics

#### Shared Internal Stored-Record Validation (`validateStoredRecordSync` + `readAndValidateStoredRecord`)
Every read path (`load`, `exportJson`, `previewImport`, `commitImport`, `getPreImportBackupSummary`, `restorePreImportBackup`) delegates to one unified classifier so no operation ever misclassifies an unmigrated v1 snapshot as corrupt or copies a corrupt payload into `pre_import_backup`:
- **Synchronous pure core (`validateStoredRecordSync` — safe inside open `readwrite` transactions without triggering IndexedDB auto-commit):**
  1. Missing record (`undefined`) → `{ state: "empty" }`.
  2. If `!isPlainObject(record)` → `{ state: "corrupt", issues: [{ code: "CORRUPT_STORED_DATA", path: "snapshot", message: "Stored snapshot record is not a plain object." }] }`; otherwise extracts `envelope = record.envelope` (and `saved_at = typeof record.saved_at === "string" && validateIsoTimestamp(record.saved_at).ok ? record.saved_at : envelope.exported_at`).
  3. Runs `validateSnapshotEnvelope(envelope, schemaVersion)`:
     - `UNSUPPORTED_SCHEMA_VERSION` → `{ state: "unsupported_version", found_version, supported_version }`.
     - Other envelope errors → `{ state: "corrupt", issues }`.
  4. Runs `migrateSnapshotEnvelope(validEnvelope, migrations, schemaVersion)`:
     - `UNSUPPORTED_SCHEMA_VERSION` → `{ state: "unsupported_version", ... }`.
     - `MIGRATION_FAILED` / `INVALID_MIGRATION_REGISTRY` → `{ state: "migration_failed", error }`.
  5. Runs `validatePayload(migratedEnvelope.payload)` (no seed normalization on already-stored records):
     - Failure → `{ state: "corrupt", issues: prefixPayloadIssues(issues) }`.
     - Success → `{ state: "valid", snapshot, migrated_from_version, saved_at }`.
- **Async wrapper (`readAndValidateStoredRecord` — always called outside `readwrite` transactions):** Runs `validateStoredRecordSync` and, when `state === "valid"`, computes `checksum = await sha256Hex(canonicalStringify(snapshot.payload))`.
- **IndexedDB Transaction Purity Rule:** Async `sha256Hex` (Web Crypto) is **always** computed before opening any IndexedDB `readwrite` transaction so browsers never auto-commit transactions (`TransactionInactiveError`).

#### Exact Operations

1. **`load()` (Always Returns `meta` + Optimistic Migration Guard):**
   - Runs a bounded loop (`MAX_MIGRATION_RETRIES = 2`, 3 attempts total):
     1. Single `readonly` transaction reads `snapshots["current"]` and `meta["state"]`.
     2. Classifies `"current"` via `readAndValidateStoredRecord` and resolves `meta` via `resolveBackupMetadata` (healing missing/corrupt `meta["state"]` deterministically).
     3. Branch by stored state:
        - `"empty"` → returns `ok({ snapshot: null, meta, migrated_from_version: null })` (preserving post-`clear()` `meta.revision` so callers never hit a hidden revision trap!).
        - `"corrupt"` → returns `err({ code: "CORRUPT_STORED_DATA", issues, ... })` **without modifying or deleting** IndexedDB.
        - `"unsupported_version"` → returns `err({ code: "UNSUPPORTED_SCHEMA_VERSION", found_version, supported_version, ... })` without modifying IndexedDB.
        - `"migration_failed"` → returns `err({ code: "MIGRATION_FAILED", issues, ... })` without modifying IndexedDB.
        - `"valid"` with `migrated_from_version === null` → returns `ok({ snapshot, meta, migrated_from_version: null })`.
        - `"valid"` with `migrated_from_version !== null` → opens an atomic `readwrite` transaction on `["snapshots", "meta"]`, re-reads `liveCurrent` and `liveMeta` (resolved via `resolveBackupMetadata`):
          - **Optimistic race guard:** If `liveMeta.revision !== meta.revision`, aborts the transaction and retries from step 1 (so a slower second tab can never overwrite an edit already saved by Tab A!).
          - Saves the untouched raw pre-migration record into internal `snapshots["pre_migration_backup"]` (`{ envelope: liveCurrent.envelope, saved_at: now, original_revision: liveMeta.revision, from_version: migrated_from_version }`).
          - Writes `{ envelope: snapshot, saved_at: liveCurrent.saved_at ?? now }` into `snapshots["current"]`.
          - Updates `meta["state"]`: `revision = liveMeta.revision + 1`, `payload_checksum = computedChecksum`, preserving `unexported_change_count`, `last_exported_at`, `first_modified_at`, `last_modified_at`, and snooze fields.
          - Broadcasts `{ type: "SNAPSHOT_UPDATED", source_tab_id, revision: nextRevision, cause: "migration" }` and returns `ok({ snapshot, meta: updatedMeta, migrated_from_version })`.
   - If retries are exhausted, returns `err({ code: "REVISION_CONFLICT", ... })`.

2. **`getMetadata()`:**
   - Single `readonly` transaction reading `meta["state"]` and `snapshots["current"]` (plus `readAndValidateStoredRecord` only when `meta["state"]` is missing or corrupt and requires checksum healing).
   - Resolves `meta` via `resolveBackupMetadata` and returns `ok(meta)` — guaranteeing `getMetadata().revision` is 100% consistent with `load()`, `previewImport()`, `save()`, `commitImport()`, and `clear()`.

3. **`save(snapshot, options)`:**
   - **Pre-transaction validation:**
     1. Validates `options?.now` (`validateIsoTimestamp`) and `options?.expected_revision` (non-negative safe int) → `INVALID_INPUT`.
     2. Validates `snapshot` via `validateSnapshotEnvelope(snapshot, schemaVersion)`: rejects `schema_version > schemaVersion` with `UNSUPPORTED_SCHEMA_VERSION` and `schema_version < schemaVersion` with `INVALID_SNAPSHOT` (cannot silently downgrade stored schema version).
     3. Validates `snapshot.payload` via `validatePayload` → `INVALID_SNAPSHOT` with prefixed `issues`.
     4. Checks UTF-8 serialized byte size against `maxJsonBytes` → `PAYLOAD_TOO_LARGE`.
     5. Computes `payload_checksum = await sha256Hex(canonicalStringify(snapshot.payload))`.
   - **Single atomic `readwrite` transaction on `["snapshots", "meta"]`:**
     1. Reads `snapshots["current"]`, `snapshots["pre_import_backup"]`, and `meta["state"]`; resolves `currentMeta` via `resolveBackupMetadata`.
     2. Enforces `options?.expected_revision !== undefined && currentMeta.revision !== options.expected_revision` → aborts transaction and returns `err({ code: "REVISION_CONFLICT", expected_revision, actual_revision: currentMeta.revision, ... })`.
     3. Rejects if existing `snapshots["current"]` has `schema_version > schemaVersion` → `UNSUPPORTED_SCHEMA_VERSION`.
     4. **No-op skip:** If `snapshots["current"]` exists with `isPlainObject(existing) && isPlainObject(existing.envelope) && existing.envelope.schema_version === snapshot.schema_version`, `meta["state"]` was valid (`!healed`), and `payload_checksum === currentMeta.payload_checksum`, returns `ok({ revision: currentMeta.revision, meta: currentMeta, changed: false })` without writing, bumping `unexported_change_count`, clearing redo, or broadcasting.
     5. Writes `{ envelope: structuredClone(snapshot), saved_at: now }` to `snapshots["current"]`.
     6. **Redo auto-cleanup:** If `snapshots["pre_import_backup"]` exists with `kind === "post_restore_redo"`, deletes `snapshots["pre_import_backup"]` inside the same transaction (preventing a discarded stale import from lingering after the homeowner resumes editing; genuine `"pre_import_backup"` slots are preserved).
     7. Writes updated `meta["state"]`:
        - `revision: currentMeta.revision + 1`
        - `first_modified_at: currentMeta.unexported_change_count === 0 ? now : (currentMeta.first_modified_at ?? now)`
        - `last_modified_at: now`
        - `last_exported_at: currentMeta.last_exported_at`
        - `unexported_change_count: currentMeta.unexported_change_count + 1`
        - `nudge_dismissed_at: currentMeta.nudge_dismissed_at`
        - `nudge_dismissed_change_count: currentMeta.nudge_dismissed_change_count`
        - `payload_checksum`
   - **Post-commit:** Broadcasts `{ type: "SNAPSHOT_UPDATED", source_tab_id, revision: nextRevision, cause: "save" }` and returns `ok({ revision: nextRevision, meta: updatedMeta, changed: true })`.
   - **Conflict Recovery Contract:** On `REVISION_CONFLICT`, callers reload authoritative state via `load()` (obtaining the latest `snapshot` and `meta.revision`) and either re-apply the domain mutation against the fresh graph or prompt the user.

4. **`exportJson(options)` & `markExported(options)`:**
   - **`exportJson(options)`:**
     1. Validates `options?.now` / `options?.local_date` → `INVALID_INPUT`.
     2. Reads `snapshots["current"]` and `meta["state"]` in a single `readonly` transaction, runs `readAndValidateStoredRecord` (returning `NOT_FOUND`, `CORRUPT_STORED_DATA`, `UNSUPPORTED_SCHEMA_VERSION`, or `MIGRATION_FAILED` as appropriate — never mutating `snapshots["current"]`), and resolves `readMeta`.
     3. Formats `exportEnvelope = { schema_version: valid.snapshot.schema_version, exported_at: now, payload: valid.snapshot.payload }` via `formatSnapshotForExport(exportEnvelope, localDate)` (never embedding `BackupMetadata` inside exported JSON).
     4. If `options?.record_export === false`: returns `ok({ json, filename, exported_at: now, revision: readMeta.revision, byte_size, meta: readMeta, metadata_updated: false })`.
     5. Otherwise attempts an atomic `readwrite` update on `meta["state"]` guarded by `liveMeta.revision === readMeta.revision`:
        - If `liveMeta.revision !== readMeta.revision` (a concurrent tab saved an edit while serializing!) **OR** if the metadata write fails (`QUOTA_EXCEEDED`, `STORAGE_UNAVAILABLE`, `TRANSACTION_ABORTED`, `DATABASE_VERSION_MISMATCH`, or `UPGRADE_BLOCKED`): **still returns `ok({ ...exportedBackup, meta: liveMetaOrReadMeta, metadata_updated: false })`** without broadcasting—so an urgent backup on a full phone or mid-upgrade tab is never withheld and a concurrent edit is never falsely marked `"up_to_date"`.
        - On success: updates `meta["state"]` (`last_exported_at: now`, `first_modified_at: null`, `unexported_change_count: 0`, `nudge_dismissed_at: null`, `nudge_dismissed_change_count: null`, **`revision` unchanged**), broadcasts `{ type: "METADATA_UPDATED", source_tab_id, revision: readMeta.revision, cause: "export" }`, and returns `ok({ ..., meta: updatedMeta, metadata_updated: true })`.
   - **`markExported(options)`:**
     - Validates `options?.now` / `options?.expected_revision` → `INVALID_INPUT`.
     - If DB has no `"current"` snapshot → `NOT_FOUND`.
     - Inside `readwrite` tx on `["snapshots", "meta"]`: if `options?.expected_revision !== undefined && liveMeta.revision !== options.expected_revision`, returns `ok({ meta: liveMeta, metadata_updated: false })`. If write fails with `QUOTA_EXCEEDED` / `STORAGE_UNAVAILABLE` / `TRANSACTION_ABORTED` / `DATABASE_VERSION_MISMATCH` / `UPGRADE_BLOCKED`, returns `ok({ meta: liveMeta, metadata_updated: false })`. Otherwise resets freshness without bumping `revision`, broadcasts `METADATA_UPDATED` (`cause: "export"`), and returns `ok({ meta: updatedMeta, metadata_updated: true })`.

5. **`exportRawStoredJson(options)`:**
   - Validates `options?.local_date` → `INVALID_INPUT`.
   - Reads raw `snapshots["current"]` without running schema, migration, or `G_prec` validation. Returns `NOT_FOUND` only when the `"current"` key does not exist.
   - Extracts `target = isPlainObject(record) && "envelope" in record && record.envelope !== undefined ? record.envelope : record` and serializes with a safe replacer that never throws on `null`, `undefined` (`"null"`), primitives, `BigInt` (`value.toString()`), or circular references (ancestor-stack check emitting `"[Circular]"` while preserving non-cyclic shared references).
   - Returns `ok({ json, filename: formatRawRecoveryFilename(localDate), byte_size: utf8ByteLength(json) })`.

6. **`previewImport(rawJson)` (Zero-Mutation Phase 1 of Safe 4-Step Import):**
   - Runs the **Import Validation Pipeline** (zero writes):
     1. UTF-8 byte size check (`utf8ByteLength(rawJson) <= maxJsonBytes` → `PAYLOAD_TOO_LARGE` with `byte_size`, `max_bytes`).
     2. `JSON.parse(rawJson)` → `INVALID_JSON`.
     3. `validateSnapshotEnvelope(parsed, schemaVersion)` → `INVALID_SNAPSHOT` or `UNSUPPORTED_SCHEMA_VERSION`.
     4. Optional `normalizePayload(envelope.payload, { exported_at: envelope.exported_at, source_version: envelope.schema_version })` → `{ payload: normalizedPayload, defaults_applied, issues: normIssues }` *(runs **before** migration so lean v1 seeds normalize cleanly before `v1 → vN` migration!)*.
     5. `migrateSnapshotEnvelope({ ...envelope, payload: normalizedPayload }, migrations, schemaVersion)`:
        - On failure → `MIGRATION_FAILED` (or `UNSUPPORTED_SCHEMA_VERSION`) combining `[...prefixPayloadIssues(normIssues), ...prefixPayloadIssues(migrationError.issues)]`.
     6. `validatePayload(migratedEnvelope.payload)`:
        - If `normIssues.length > 0 || !payloadResult.ok` → `INVALID_SNAPSHOT` with combined `issues = [...prefixPayloadIssues(normIssues), ...(payloadResult.ok ? [] : prefixPayloadIssues(payloadResult.error))]`.
   - Computes `incoming_checksum = await sha256Hex(canonicalStringify(validatedPayload))` and `incoming_summary = summarizePayload?.(validatedPayload) ?? null`.
   - Inspects current storage state **read-only** using `readAndValidateStoredRecord` + `resolveBackupMetadata` (passing `hasCurrentSnapshot: current_state !== "empty"` so valid `last_modified_at` and `unexported_change_count` are preserved even when `"current"` is corrupt):
     - Populates `current_state` (`"empty" | "valid" | "corrupt" | "unsupported_version" | "migration_failed"`), `current_schema_version`, `current_revision`, `current_last_modified_at`, `current_snapshot_exported_at`, `current_last_exported_at`, `current_unexported_change_count`, `current_summary`, `has_existing_data = current_state !== "empty"`, `will_create_pre_import_backup = current_state === "valid"`.
     - `is_identical_to_current = current_state === "valid" && currentChecksum === incoming_checksum`.
     - **Accurate `is_incoming_older_than_current` rule:**
       - `false` if `current_state !== "valid"` OR `is_identical_to_current === true`.
       - Else if `current_unexported_change_count === 0 && current_last_exported_at === null` (unmodified imported snapshot): compares `Date.parse(incoming_exported_at) < Date.parse(current_snapshot_exported_at)` (preventing false-positive "older" warnings when replacing an accidental stale import with a newer backup!).
       - Else (locally edited or locally exported data): compares `Date.parse(incoming_exported_at) < Date.parse(current_last_modified_at)`.
   - `incoming_schema_version` is always the original `schema_version` declared in the imported file; `migrated_from_version` is non-null iff `incoming_schema_version < schemaVersion`.

7. **`commitImport(rawJson, options)` & `importJson(rawJson)` (Atomic Phase 2):**
   - Validates `options?.now` / `options?.expected_revision` → `INVALID_INPUT`.
   - Re-executes the full **Import Validation Pipeline** and computes `incoming_checksum` **before** opening any `readwrite` transaction. On any failure, local IndexedDB state is 100% untouched.
   - Opens a **single atomic `readwrite` transaction on `["snapshots", "meta"]`**:
     1. Reads `meta["state"]` and existing `snapshots["current"]`; classifies existing `"current"` synchronously via `validateStoredRecordSync` and resolves `currentMeta` via `resolveBackupMetadata`.
     2. Enforces `options?.expected_revision` → `REVISION_CONFLICT`.
     3. **Forward-version protection:** If existing `"current"` has `state === "unsupported_version"`, aborts transaction and returns `err({ code: "UNSUPPORTED_SCHEMA_VERSION", ... })` (never silently overwriting a newer schema from a stale tab). Recovery over `"corrupt"` and `"migration_failed"` is explicitly **allowed** (`pre_import_backup_saved: false`).
     4. **Validated pre-import backup capture:** If existing `"current"` has `state === "valid"` (passes full envelope + migration + `validatePayload`!) and `options?.skip_pre_import_backup !== true`, writes `StoredPreImportBackupRecord` into `snapshots["pre_import_backup"]` with `kind: "pre_import_backup"`, `envelope: existing.envelope`, `saved_at: now`, `original_revision: currentMeta.revision`, and full prior freshness metadata (`original_first_modified_at`, `original_last_modified_at`, `original_last_exported_at`, `original_unexported_change_count`, `original_nudge_dismissed_at`, `original_nudge_dismissed_change_count`).
     5. Writes `{ envelope: validatedEnvelope, saved_at: now }` into `snapshots["current"]`.
     6. Writes updated `meta["state"]`:
        - `revision: currentMeta.revision + 1`
        - `first_modified_at: null` *(starts fresh on the first real `save()`, preventing false `days_elapsed` nudges after a quiet week following Day-1 seed import!)*
        - `last_modified_at: now`
        - `last_exported_at: null`
        - `unexported_change_count: 0`
        - `nudge_dismissed_at: null`
        - `nudge_dismissed_change_count: null`
        - `payload_checksum: incoming_checksum`
   - Broadcasts `{ type: "SNAPSHOT_UPDATED", source_tab_id, revision: nextRevision, cause: "import" }`.
   - `importJson(rawJson)` delegates to `commitImport(rawJson)` and returns `ok(result.snapshot)` on success.

8. **`getPreImportBackupSummary()`, `restorePreImportBackup(options)` & `clearPreImportBackup()`:**
   - **`getPreImportBackupSummary()`:** Reads `snapshots["pre_import_backup"]` read-only and classifies via `readAndValidateStoredRecord`:
     - `"empty"` → `ok(null)`
     - `"corrupt"` → `err({ code: "CORRUPT_STORED_DATA", issues, ... })`
     - `"unsupported_version"` → `err({ code: "UNSUPPORTED_SCHEMA_VERSION", ... })`
     - `"migration_failed"` → `err({ code: "MIGRATION_FAILED", ... })`
     - `"valid"` → returns `ok({ kind, saved_at, original_revision, original_exported_at: valid.snapshot.exported_at, original_last_modified_at, original_unexported_change_count, summary })`.
   - **`restorePreImportBackup(options)`:**
     - Validates `options?.now` / `options?.expected_revision` → `INVALID_INPUT`.
     - Pre-reads and validates `snapshots["pre_import_backup"]` via `readAndValidateStoredRecord` (computing `restoredChecksum` outside `readwrite` tx; returns `NOT_FOUND`, `CORRUPT_STORED_DATA`, `UNSUPPORTED_SCHEMA_VERSION`, or `MIGRATION_FAILED` if unusable).
     - Inside an atomic `readwrite` transaction on `["snapshots", "meta"]` (bounded retry up to 2 times if `pre_import_backup`'s `(saved_at, original_revision)` changed concurrently):
       1. Resolves `currentMeta` and checks `options?.expected_revision` → `REVISION_CONFLICT`.
       2. Classifies existing `"current"` synchronously via `validateStoredRecordSync`: rejects `"unsupported_version"` with `UNSUPPORTED_SCHEMA_VERSION`.
       3. **Symmetric reversible swap:** If existing `"current"` is `"valid"`, writes it into `snapshots["pre_import_backup"]` with toggled `kind = backupRecord.kind === "pre_import_backup" ? "post_restore_redo" : "pre_import_backup"` and `currentMeta`'s full freshness snapshot (`swapped_backup_kind = toggledKind`); else deletes `snapshots["pre_import_backup"]` (`swapped_backup_kind = null`).
       4. Writes restored envelope into `snapshots["current"]` (`saved_at: backupRecord.original_last_modified_at ?? now`).
       5. **Restores exact prior freshness metadata** (`first_modified_at`, `last_modified_at`, `last_exported_at`, `unexported_change_count`, `nudge_dismissed_at`, `nudge_dismissed_change_count`) from `backupRecord` while advancing monotonic `revision = currentMeta.revision + 1` and setting `payload_checksum = restoredChecksum`.
     - Broadcasts `{ type: "SNAPSHOT_UPDATED", source_tab_id, revision: nextRevision, cause: "restore_pre_import" }`.
   - **`clearPreImportBackup()`:** Idempotently deletes `snapshots["pre_import_backup"]` without incrementing `revision` (allowing both manual dismissal and space reclamation under `QUOTA_EXCEEDED`), and—resolving current `revision` via `resolveBackupMetadata`—broadcasts `{ type: "METADATA_UPDATED", source_tab_id, revision, cause: "pre_import_backup_cleared" }` when a record existed.

9. **`dismissBackupNudge(now)`:**
   - Validates `now` → `INVALID_INPUT`.
   - Reads `meta["state"]` (via `resolveBackupMetadata`). If `meta.last_modified_at === null || meta.unexported_change_count === 0`, returns `ok(meta)` as a clean no-op (no write, no broadcast).
   - Otherwise atomically writes `nudge_dismissed_at = now` and `nudge_dismissed_change_count = meta.unexported_change_count` **without** incrementing `revision`, and broadcasts `{ type: "METADATA_UPDATED", source_tab_id, revision: meta.revision, cause: "nudge_dismissed" }`.

10. **`clear(options)`:**
    - Validates `options?.expected_revision` → `INVALID_INPUT`.
    - Single atomic `readwrite` transaction on `["snapshots", "meta"]`:
      - Resolves `currentMeta` and checks `options?.expected_revision` → `REVISION_CONFLICT`.
      - Deletes `"current"`, `"pre_import_backup"`, **and** `"pre_migration_backup"` from `snapshots` (zero lingering private household data).
      - Resets `meta["state"]` to empty (`first_modified_at: null`, `last_modified_at: null`, `last_exported_at: null`, `unexported_change_count: 0`, `nudge_dismissed_at: null`, `nudge_dismissed_change_count: null`, `payload_checksum: null`) while **incrementing `revision = currentMeta.revision + 1`** so concurrent tabs detect the clear via `REVISION_CONFLICT`.
    - Broadcasts `{ type: "STORAGE_CLEARED", source_tab_id, revision: nextRevision }`.

### 4.3 Multi-Tab Coordination (`BroadcastChannel`) & Cleanup
- Channel name: `"casaops-storage:${dbName}"`.
- Each adapter instance generates a unique `source_tab_id` (`crypto.randomUUID()` with counter fallback) and ignores `BroadcastChannel` messages whose `source_tab_id === this.tabId` (local `DATABASE_VERSION_CHANGE` events bypass this filter and notify local listeners directly).
- `subscribe(listener)` returns an idempotent unsubscribe function.
- If `BroadcastChannel` is unavailable, the adapter operates cleanly without throwing.
- `close()` clears any pending open, `onblocked`, or transaction timers, removes document/window lifecycle listeners, closes the `BroadcastChannel` and cached `IDBDatabase` connection, and causes subsequent storage operations on that closed instance to return `STORAGE_UNAVAILABLE`.

### 4.4 Failure Resilience, SHA-256 Checksum & Storage Helpers
- **Complete IndexedDB Error Mapping:**
  - `VersionError` → `DATABASE_VERSION_MISMATCH`
  - `openRequest.onblocked` timeout → `UPGRADE_BLOCKED`
  - Silent `indexedDB.open()` timeout (`openTimeoutMs`) or stalled transaction timeout (`transactionTimeoutMs`) → `STORAGE_TIMEOUT`
  - `QuotaExceededError` (checked on **both** `request.error?.name` and `tx.error?.name`, as well as `indexedDB.open()`) → `QUOTA_EXCEEDED`
  - Missing `globalThis.indexedDB`, `SecurityError`, `InvalidStateError`, `UnknownError`, `NotFoundError`, or post-`close()` call → `STORAGE_UNAVAILABLE`
  - Non-quota `AbortError`, `TransactionInactiveError`, `ConstraintError`, `DataError`, `ReadOnlyError`, or other unexpected transaction failure → `TRANSACTION_ABORTED`
- **SHA-256 Checksum Helper (`src/storage/checksum.ts`):** Uses `globalThis.crypto.subtle.digest("SHA-256", utf8Bytes)` when available, with a deterministic pure TypeScript SHA-256 fallback producing identical 64-character lowercase hex digests in non-HTTPS contexts and `jsdom`.
- **Persistent Storage & Quota Estimate Helpers (`src/storage/persistentStorage.ts`):**
  ```ts
  export type PersistentStorageOutcome = "granted" | "denied" | "unsupported";

  export type StorageEstimateResult =
    | {
        readonly supported: true;
        readonly usage_bytes: number | null;
        readonly quota_bytes: number | null;
        readonly usage_ratio: number | null; // usage / quota when both finite and quota > 0, else null
      }
    | { readonly supported: false };

  export async function requestPersistentStorage(): Promise<PersistentStorageOutcome>;
  export async function isStoragePersisted(): Promise<boolean | "unsupported">;
  export async function getStorageEstimate(): Promise<StorageEstimateResult>;
  ```
  All three wrap `navigator.storage` inside safe `try/catch` blocks, never throwing or blocking offline startup.

---

## 5. Concrete `CasaOpsGraph` Binding & Synthetic Seed Example

### 5.1 CasaOps Storage Wiring (`src/storage/casaOpsStorage.ts`)

```ts
export interface CasaOpsPayloadSummary {
  readonly spaces: number;
  readonly gates: number;
  readonly deliverables: number;
  readonly tasks: number;
  readonly bundles: number;
  readonly contacts: number;
  readonly edges: number; // compact aggregate across all 6 typed edge arrays for calm mobile previews
  readonly timeline_entries: number;
  readonly reference_specs: number;
  readonly cancellation_reviews: number;
}

export function summarizeCasaOpsGraph(graph: CasaOpsGraph): CasaOpsPayloadSummary;

export function createCasaOpsIndexedDbStorage(
  options?: CasaOpsIndexedDbOptions,
): IndexedDbStorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;

export function createCasaOpsMemoryStorage(
  options?: CasaOpsMemoryOptions,
): InMemoryStorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
```

- Pre-wires `validatePayload: validateGraph` (`#8` §4.5), `normalizePayload: normalizeCasaOpsSeedPayload` (§2.3), `summarizePayload: summarizeCasaOpsGraph`, and `migrations: CASAOPS_SNAPSHOT_MIGRATIONS` (`[]` in v1).

### 5.2 Complete Synthetic Day-1 Private Seed Example (Valid Canonical v1)

This 100% synthetic, anonymized JSON mirrors `docs/domain-model.md` §7 across **all 6 entities** (`Space`, `Gate` with `unlock_date`, `Deliverable`, `Task`, `Bundle`, `Contact`) and key edge lists (`in_space`, `depends_on`, `fulfills`, `in_bundle`, `has_contact` with `role`). Omitted empty arrays (`timeline`, `reference_specs`, `cancellation_reviews`, `edges.advances`), omitted entity `id`s (inferred from map keys), omitted optional strings/nulls, and omitted `created_at`/`updated_at` (anchored to `exported_at`) are cleanly populated on import:

```json
{
  "schema_version": 1,
  "exported_at": "2026-10-01T12:00:00Z",
  "payload": {
    "spaces": {
      "space-bath-1": { "title": "Bath 1" }
    },
    "gates": {
      "gate-delivery-window": {
        "title": "Delivery / Purchase Window",
        "status": "locked",
        "ball_in_court": "none",
        "unlock_date": "2026-10-15"
      }
    },
    "deliverables": {
      "deliv-shower": {
        "title": "Shower Enclosure",
        "status": "planned",
        "priority": "P1"
      }
    },
    "tasks": {
      "task-quote-glazing": {
        "title": "Request Glazing Quotes",
        "execution_type": "outreach",
        "status": "todo",
        "priority": "P2",
        "ball_in_court": "me",
        "follow_up_date": "2026-10-05"
      },
      "task-install-shower": {
        "title": "Install Shower Enclosure",
        "execution_type": "vendor",
        "status": "todo",
        "priority": "P1",
        "ball_in_court": "external"
      }
    },
    "bundles": {
      "bundle-glazing": {
        "title": "Glazing Combo",
        "kind": "vendor_quote"
      }
    },
    "contacts": {
      "contact-glazier-a": {
        "name": "Glazier A",
        "role_or_trade": "Glazier"
      }
    },
    "edges": {
      "in_space": [
        { "entity_id": "deliv-shower", "space_id": "space-bath-1" }
      ],
      "depends_on": [
        { "from_id": "deliv-shower", "to_id": "task-quote-glazing" },
        { "from_id": "deliv-shower", "to_id": "gate-delivery-window" }
      ],
      "fulfills": [
        { "task_id": "task-install-shower", "deliverable_id": "deliv-shower" }
      ],
      "in_bundle": [
        { "entity_id": "deliv-shower", "bundle_id": "bundle-glazing" },
        { "entity_id": "task-quote-glazing", "bundle_id": "bundle-glazing" }
      ],
      "has_contact": [
        { "entity_id": "bundle-glazing", "contact_id": "contact-glazier-a", "role": "selected" },
        { "entity_id": "task-quote-glazing", "contact_id": "contact-glazier-a" }
      ]
    }
  }
}
```

---

## 6. Proposed Module Organization & Testing Dependencies

```text
src/domain/
├── snapshot.ts             # Strict SnapshotEnvelope (version-before-allowlist), SnapshotValidationIssue, StructuredPayloadValidator
├── snapshotMigration.ts    # Pure sequential v1 -> vN SnapshotMigrationRegistry & migrateSnapshotEnvelope
├── seedNormalization.ts    # Pure non-short-circuiting normalizeCasaOpsSeedPayload (strict unknown-field hints + safe v1 defaults)
└── backupFreshness.ts      # BackupMetadata, validate/resolveBackupMetadata, evaluateBackupFreshness, export formatters, canonicalStringify, utf8ByteLength

src/storage/
├── index.ts                   # Public barrel exports
├── storageAdapter.ts          # StorageAdapter<TPayload, TSummary>, 14-code StorageError, ImportPreview, PreImportBackupSummary
├── storedRecordValidator.ts   # Shared sync/async 5-state stored-record validation & migration helper
├── checksum.ts                # Deterministic SHA-256 hex digest (Web Crypto + pure TS fallback)
├── persistentStorage.ts       # Safe requestPersistentStorage(), isStoragePersisted(), getStorageEstimate()
├── memoryStorageAdapter.ts    # Full-parity volatile InMemoryStorageAdapter
├── indexedDbStorageAdapter.ts # Real browser persistent IndexedDbStorageAdapter
└── casaOpsStorage.ts          # summarizeCasaOpsGraph & concrete CasaOps storage factories binding #8
```

- **Test Dependency:** Add `fake-indexeddb` as a `devDependency` so Vitest exercises real `IndexedDbStorageAdapter` transactions, upgrades, rollbacks, and error paths deterministically inside `jsdom`. Existing tests in `src/domain/snapshot.test.ts` will be updated alongside new tests for the upgraded envelope allowlist, Gregorian timestamp checks, and `issues[]`.

---

## 7. Acceptance Criteria & TDD Test Matrix

Implementation under Issue `#9` must be built via strict Red → Green → Refactor TDD, achieving **≥ 90% statement, branch, function, and line coverage** in `src/domain/` and **≥ 80%** overall, while passing `npm run check`, `npm run typecheck`, `npm run test:coverage`, and `VITE_BASE_PATH=/CasaOps/ npm run build`.

1. **AC-1 (Pure Domain & Version-Before-Allowlist Envelope):** `src/domain/` compiles cleanly under `tsconfig.domain.json` (zero DOM, `TextEncoder`, `structuredClone`, IndexedDB, Web Crypto, Node imports, or implicit clocks). `validateSnapshotEnvelope` checks `schema_version > maxSupportedVersion` (`UNSUPPORTED_SCHEMA_VERSION`) **before** enforcing the v1 key allowlist (so future v2 backups with new top-level keys still report `UNSUPPORTED_SCHEMA_VERSION` on v1 devices), rejects invalid Gregorian `exported_at` (`2026-02-29T12:00:00Z`), rejects unknown v1 keys with `allowed_fields`, and standardizes `"payload."`-prefixed issue paths at the import boundary.
2. **AC-2 (Lossless Round-Trip Fidelity):** Across both `IndexedDbStorageAdapter` (via `fake-indexeddb`) and `InMemoryStorageAdapter`: `save` → `exportJson` → `clear` → `commitImport` → `load` preserves 100% of entities (`spaces`, `gates`, `deliverables`, `tasks`, `bundles`, `contacts`), all 6 `edges` arrays (including `selected`/`candidate`/`rejected` contact roles), `timeline`, `reference_specs`, and `cancellation_reviews` (including `dismissed_at`), with identical `payload_checksum` and zero `BackupMetadata` leakage into exported JSON.
3. **AC-3 (One-Pass Seed Normalization & Atomic Rejection of Broken/Cyclic Imports):** A single `previewImport` / `commitImport` call on a Day-1 seed containing simultaneously an `UNKNOWN_FIELD` typo (`due_date`, returning `allowed_fields` listing `follow_up_date`), a missing required `priority` on a `Deliverable`, AND a `G_prec` circular dependency reports **all three issues in one pass** while leaving local storage 100% untouched. Valid lean seeds (§5.2) normalize cleanly (`normalized_defaults_applied: true`), while oversized (`PAYLOAD_TOO_LARGE`), malformed (`INVALID_JSON`), mismatched-ID, forest-cycle, and containment-violating imports fail atomically.
4. **AC-4 (Two-Phase Import Preview, Risk Cues & Disaster Recovery):** `previewImport` executes zero mutations and returns accurate `Current vs Incoming` summaries, `current_unexported_change_count`, `current_last_exported_at`, `is_identical_to_current`, and accurate `is_incoming_older_than_current` (comparing against `current_snapshot_exported_at` for unmodified imports so replacing an accidental stale import with a newer backup never triggers a false "older" warning). When local storage is corrupt or `meta["state"]` is missing/corrupt, `resolveBackupMetadata` self-heals deterministically (never `NaN` or false `REVISION_CONFLICT`), `load()` returns `CORRUPT_STORED_DATA` without wiping IndexedDB, `exportRawStoredJson()` safely serializes even `null`/primitive/`BigInt`/circular records into `casaops-raw-recovery-YYYY-MM-DD.json`, and `previewImport` (`current_state: "corrupt"`) + `commitImport` succeed cleanly without overwriting `pre_import_backup` with corrupt data.
5. **AC-5 (Reversible Pre-Import Rollback with Undo/Redo Clarity & Freshness Preservation):** `commitImport` over valid data atomically stores the prior snapshot and its full freshness metadata in `snapshots["pre_import_backup"]` (`kind: "pre_import_backup"`). `getPreImportBackupSummary()` exposes `kind`, `original_last_modified_at`, `original_unexported_change_count`, and `summary`. `restorePreImportBackup()` restores exact prior `last_exported_at`, `unexported_change_count`, and `first_modified_at` while advancing `revision`, toggling the swapped slot's `kind` (`"pre_import_backup" ↔ "post_restore_redo"`). A subsequent `save()` auto-clears `"post_restore_redo"` (while preserving `"pre_import_backup"`), and `clearPreImportBackup()` deletes the slot idempotently without bumping `revision` (emitting `METADATA_UPDATED`).
6. **AC-6 (Unified Migration Pipeline, Load Race Guard & Forward-Version Safety):** `migrateSnapshotEnvelope` validates registry continuity, updates `schema_version` while preserving `exported_at`, supports structured step errors, and runs across `load`, `exportJson`, `previewImport`, `commitImport`, `getPreImportBackupSummary`, and `restorePreImportBackup` (so lean v1 seeds normalize before `v1 → v2` migration, and v1 `pre_import_backup` restores cleanly in v2). `load()` guards its migration write with `liveMeta.revision === readRevision` (bounded retry on concurrent tab edits) and preserves the raw pre-migration copy in internal `snapshots["pre_migration_backup"]` (deleted on `clear()`). Stale v1 tabs reading v2 IndexedDB report `UNSUPPORTED_SCHEMA_VERSION` / `current_state: "unsupported_version"` and are blocked from overwriting v2 data in `save`, `commitImport`, and `restorePreImportBackup`.
7. **AC-7 (Backup Freshness, Volatile Mode, Best-Effort Export & Deferred Mark):** `save()` enforces `maxJsonBytes` and skips incrementing `unexported_change_count` on no-op saves (`changed: false`); `commitImport()` sets `first_modified_at: null` so a quiet week after Day-1 seed import causes no false overdue nudge on the first edit. `exportJson()` returns `metadata_updated: false` (instead of failing or wiping fresh edits!) when `record_export: false`, when a concurrent `save()` advances `revision`, or when `QUOTA_EXCEEDED` blocks the `meta["state"]` write; `markExported()` supports two-step Save As confirmation; `formatSnapshotForExport()` formats unsaved in-memory snapshots purely. `evaluateBackupFreshness` triggers at `25` edits / `7` days in `"persistent"` mode (with persisted snooze) and on `>= 1` edit (`"volatile_storage"`, re-triggering on next edit after dismiss) in `"volatile"` mode.
8. **AC-8 (Post-`clear()` Revision Handoff, Multi-Tab Concurrency & PWA/Mobile Lifecycle):** `load()` always returns `LoadSnapshotResult` with `meta` (even when `snapshot === null` after `clear()`), eliminating hidden-revision conflicts. Stale `expected_revision` fails atomically with `REVISION_CONFLICT`. `BroadcastChannel` notifies external tabs on `SNAPSHOT_UPDATED`, `METADATA_UPDATED`, and `STORAGE_CLEARED` without self-echoes. `db.onversionchange` closes the connection and dispatches local `DATABASE_VERSION_CHANGE` (`old_version`, `new_version`); `VersionError` maps to `DATABASE_VERSION_MISMATCH`; `openRequest.onblocked` resolves `UPGRADE_BLOCKED` after `openBlockedTimeoutMs` and closes any late-opening handle; silent `indexedDB.open()` hangs and stalled transactions resolve `STORAGE_TIMEOUT` after `openTimeoutMs` / `transactionTimeoutMs` (closing late handles or wedged DB connections for clean retry); and background/frozen/pagehidden tabs release idle `IDBDatabase` connections cleanly.
9. **AC-9 (Environment Failures, Helpers, Phase 2 Store & Adapter Parity):** `IndexedDbStorageAdapter` creates `snapshots`, `meta`, and empty `attachments` stores on v1 upgrade; maps `QuotaExceededError` (checked on both `request.error` and `tx.error` and on open) → `QUOTA_EXCEEDED`, missing IDB/`SecurityError`/`InvalidStateError`/`UnknownError`/`NotFoundError`/post-`close()` → `STORAGE_UNAVAILABLE`, bad `now`/`local_date`/`expected_revision` → `INVALID_INPUT`, and non-quota tx aborts → `TRANSACTION_ABORTED`. `requestPersistentStorage()`, `isStoragePersisted()`, and `getStorageEstimate()` handle unsupported/denied/granted safely; a shared contract test suite verifies full behavioral parity between `IndexedDbStorageAdapter` (`"persistent"`) and `InMemoryStorageAdapter` (`"volatile"`).

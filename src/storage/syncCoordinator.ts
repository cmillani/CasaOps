import {
  type BackupMetadata,
  canonicalStringify,
  formatSnapshotForExport,
} from "../domain/backupFreshness";
import { err, ok, type Result } from "../domain/result";
import { SCHEMA_VERSION, type SnapshotEnvelope } from "../domain/snapshot";
import {
  CASAOPS_SNAPSHOT_MIGRATIONS,
  migrateSnapshotEnvelope,
  type SnapshotMigrationRegistry,
} from "../domain/snapshotMigration";
import {
  type CloudSyncSizeResult,
  classifyCloudSyncPayloadSize,
  computeGraphDiffSummary,
  evaluateSyncAction,
  type SyncDecision,
  type SyncError,
  type SyncWatermark,
  sanitizeSyncActorLabel,
} from "../domain/syncState";
import { validateIsoTimestamp } from "../domain/temporal";
import type { CasaOpsGraph, IsoDate, IsoTimestamp } from "../domain/types";
import { validateGraph } from "../domain/validate";
import { type CasaOpsPayloadSummary, summarizeCasaOpsGraph } from "./casaOpsStorage";
import { sha256Hex, sha256HexSync } from "./checksum";
import type { StorageAdapter, StorageChangeEvent, StorageError } from "./storageAdapter";
import type {
  HouseholdAccess,
  RemoteChangeNotification,
  RemoteHouseholdDocument,
  SyncAdapter,
  SyncComparisonSide,
  SyncConflictState,
  SyncStateSnapshot,
  SyncUser,
} from "./syncAdapter";

export type SyncStorageMutationCause =
  "remote_sync" | "pre_import_backup_saved" | "sync_watermark_updated" | "demo_cleared";

export interface SyncCoordinatorOptions {
  readonly storage: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
  readonly syncAdapter: SyncAdapter<CasaOpsGraph>;
  readonly clock?: () => IsoTimestamp;
  readonly localDateClock?: () => IsoDate;
  readonly debounceMs?: number;
  readonly requestTimeoutMs?: number;
  readonly retryBackoffMs?: readonly number[];
  readonly cloudSizeThresholds?: { readonly warnBytes?: number; readonly maxBytes?: number };
  readonly getIsUnmodifiedDemo?: () => boolean;
  readonly isPushPaused?: () => boolean;
  readonly onStorageMutated?: (cause: SyncStorageMutationCause) => void;
  readonly lockProvider?: <T>(
    name: string,
    fn: () => Promise<T>,
  ) => Promise<{ readonly acquired: boolean; readonly result?: T }>;
  readonly migrations?: SnapshotMigrationRegistry;
  readonly schemaVersion?: number;
  readonly nowMs?: () => number;
}

export interface DualBackupExportPair {
  readonly local: { readonly filename: string; readonly json: string };
  readonly cloud: { readonly filename: string; readonly json: string } | null;
}

const DEFAULT_DEBOUNCE_MS = 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_RETRY_BACKOFF_MS: readonly number[] = [5_000, 15_000, 30_000, 60_000];
const CLOUD_SYNC_LOCK_NAME = "casaops-cloud-sync";

const NOT_CONFIGURED_ERROR: SyncError = {
  code: "NOT_CONFIGURED",
  message: "Cloud Sync is not configured.",
};

interface CancelToken {
  aborted: boolean;
  readonly listeners: Set<() => void>;
}

interface InitialLoadBudget {
  readonly deadlineMs: number;
  readonly cancelToken: CancelToken;
}

function createCancelToken(): CancelToken {
  return { aborted: false, listeners: new Set() };
}

function abortCancelToken(token: CancelToken | null): void {
  if (token === null || token.aborted) {
    return;
  }
  token.aborted = true;
  for (const listener of [...token.listeners]) {
    listener();
  }
  token.listeners.clear();
}

interface LocalReadState {
  readonly snapshot: SnapshotEnvelope<CasaOpsGraph> | null;
  readonly meta: BackupMetadata;
  readonly watermark: SyncWatermark | null;
  readonly is_unmodified_demo: boolean;
  readonly has_data: boolean;
  readonly canonical_json: string | null;
  readonly checksum: string | null;
  readonly size: CloudSyncSizeResult;
}

type ConflictRefreshOutcome =
  | { readonly kind: "already_resolved" }
  | {
      readonly kind: "remote_schema_too_new";
      readonly remoteDoc: RemoteHouseholdDocument;
      readonly local: LocalReadState;
    }
  | {
      readonly kind: "active_conflict";
      readonly local: LocalReadState;
      readonly remoteDoc: RemoteHouseholdDocument;
      readonly validatedRemote: SnapshotEnvelope<CasaOpsGraph> | null;
      readonly decision: SyncDecision;
      readonly conflict: SyncConflictState | null;
    };

function readNavigatorOnline(): boolean {
  if (
    typeof globalThis.navigator !== "undefined" &&
    typeof globalThis.navigator.onLine === "boolean"
  ) {
    return globalThis.navigator.onLine;
  }
  return true;
}

function isRetryableSyncError(error: SyncError): boolean {
  return error.code === "TIMEOUT" || error.code === "OFFLINE" || error.code === "NETWORK_ERROR";
}

function mapStorageErrorToSyncError(error: StorageError): SyncError {
  return {
    code: "LOCAL_STORAGE_ERROR",
    message: error.message,
  };
}

/**
 * Strips any optional top-level `media` map from a snapshot envelope before
 * Cloud Sync payload sizing or Firestore push so binary media bytes never enter Firestore.
 */
function stripEnvelopeMedia(
  snapshot: SnapshotEnvelope<CasaOpsGraph>,
): SnapshotEnvelope<CasaOpsGraph> {
  return {
    schema_version: snapshot.schema_version,
    exported_at: snapshot.exported_at,
    payload: snapshot.payload,
  };
}

async function requestWebLock<T>(
  name: string,
  waitForLock: boolean,
  fn: () => Promise<T>,
): Promise<{ readonly acquired: boolean; readonly result?: T }> {
  const locks =
    typeof globalThis.navigator !== "undefined" && "locks" in globalThis.navigator
      ? globalThis.navigator.locks
      : undefined;
  if (locks !== undefined && typeof locks.request === "function") {
    return locks.request(name, { ifAvailable: !waitForLock }, async (lock) => {
      if (lock === null) {
        return { acquired: false };
      }
      const result = await fn();
      return { acquired: true, result };
    });
  }
  const result = await fn();
  return { acquired: true, result };
}

export class SyncCoordinator {
  private readonly storage: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
  private readonly syncAdapter: SyncAdapter<CasaOpsGraph>;
  private readonly clock: () => IsoTimestamp;
  private readonly localDateClock: () => IsoDate;
  private readonly nowMs: () => number;
  private readonly debounceMs: number;
  private readonly requestTimeoutMs: number;
  private readonly retryBackoffMs: readonly number[];
  private readonly cloudSizeThresholds?: {
    readonly warnBytes?: number;
    readonly maxBytes?: number;
  };
  private readonly getIsUnmodifiedDemo?: () => boolean;
  private readonly isPushPaused?: () => boolean;
  private readonly onStorageMutated?: (cause: SyncStorageMutationCause) => void;
  private readonly customLockProvider?: <T>(
    name: string,
    fn: () => Promise<T>,
  ) => Promise<{ readonly acquired: boolean; readonly result?: T }>;
  private readonly migrations: SnapshotMigrationRegistry;
  private readonly schemaVersion: number;
  private readonly configured: boolean;

  private state: SyncStateSnapshot;
  private readonly listeners = new Set<(snapshot: SyncStateSnapshot) => void>();

  private started = false;
  private disposed = false;
  private authEpoch = 0;
  private sessionEpoch = 0;
  private activeSignInToken = 0;
  private activeInitialLoadCancel: CancelToken | null = null;

  private unsubscribeAuth: (() => void) | null = null;
  private unsubscribeRemote: (() => void) | null = null;
  private unsubscribeStorage: (() => void) | null = null;
  private removeBrowserListeners: (() => void) | null = null;

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;
  private offlinePendingFlag = false;

  private inFlightPromise: Promise<Result<void, SyncError>> | null = null;
  private resyncRequested = false;
  private queuedResyncPromise: Promise<Result<void, SyncError>> | null = null;
  private exclusiveTail: Promise<void> = Promise.resolve();

  private inFlightDiscovery: {
    readonly uid: string;
    readonly epoch: number;
    readonly promise: Promise<Result<void, SyncError>>;
  } | null = null;

  private activePushChecksum: string | null = null;
  private conflictBaseWatermark: SyncWatermark | null = null;

  constructor(options: SyncCoordinatorOptions) {
    this.storage = options.storage;
    this.syncAdapter = options.syncAdapter;
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.localDateClock = options.localDateClock ?? (() => this.clock().slice(0, 10));
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
    this.requestTimeoutMs = Math.max(1, options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
    this.retryBackoffMs =
      options.retryBackoffMs !== undefined && options.retryBackoffMs.length > 0
        ? options.retryBackoffMs
        : DEFAULT_RETRY_BACKOFF_MS;
    this.cloudSizeThresholds = options.cloudSizeThresholds;
    this.getIsUnmodifiedDemo = options.getIsUnmodifiedDemo;
    this.isPushPaused = options.isPushPaused;
    this.onStorageMutated = options.onStorageMutated;
    this.customLockProvider = options.lockProvider;
    this.migrations = options.migrations ?? CASAOPS_SNAPSHOT_MIGRATIONS;
    this.schemaVersion = options.schemaVersion ?? SCHEMA_VERSION;
    this.configured = this.syncAdapter.isConfigured();

    this.state = {
      status: this.configured ? "local_only" : "unconfigured",
      user: null,
      active_household: null,
      available_households: [],
      watermark: null,
      conflict: null,
      conflict_dismissed: false,
      is_initial_pull_loading: false,
      payload_size_status: "ok",
      payload_byte_size: 0,
      queued_sync_completed_seq: 0,
      last_error: null,
      is_online: readNavigatorOnline(),
      activity_phase: "idle",
    };
  }

  start(): void {
    if (!this.configured || this.started || this.disposed) {
      return;
    }
    this.started = true;

    this.unsubscribeStorage = this.storage.subscribe((event) => {
      this.handleStorageEvent(event);
    });

    this.attachBrowserListeners();

    this.unsubscribeAuth = this.syncAdapter.subscribeAuth((user) => {
      this.handleAuthChanged(user);
    });
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.authEpoch += 1;
    this.sessionEpoch += 1;
    this.activeSignInToken += 1;
    abortCancelToken(this.activeInitialLoadCancel);
    this.activeInitialLoadCancel = null;
    this.conflictBaseWatermark = null;

    this.clearDebounceTimer();
    this.clearRetryTimer();
    this.unsubscribeRemoteState();

    if (this.unsubscribeAuth !== null) {
      this.unsubscribeAuth();
      this.unsubscribeAuth = null;
    }
    if (this.unsubscribeStorage !== null) {
      this.unsubscribeStorage();
      this.unsubscribeStorage = null;
    }
    if (this.removeBrowserListeners !== null) {
      this.removeBrowserListeners();
      this.removeBrowserListeners = null;
    }

    this.listeners.clear();
  }

  getSnapshot(): SyncStateSnapshot {
    return this.state;
  }

  subscribe(listener: (snapshot: SyncStateSnapshot) => void): () => void {
    if (this.disposed) {
      return () => {};
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async signIn(): Promise<Result<void, SyncError>> {
    if (!this.configured) {
      return err(NOT_CONFIGURED_ERROR);
    }
    if (this.disposed) {
      return err({ code: "AUTH_FAILED", message: "SyncCoordinator has been disposed." });
    }

    const epoch = this.authEpoch;
    const signInToken = ++this.activeSignInToken;
    this.setState({
      status: "connecting",
      activity_phase: "signing_in",
      last_error: null,
    });

    let signInRes: Result<SyncUser, SyncError>;
    try {
      signInRes = await this.syncAdapter.signIn();
    } catch (cause: unknown) {
      if (this.disposed || this.activeSignInToken !== signInToken || epoch !== this.authEpoch) {
        return ok(undefined);
      }
      const syncErr: SyncError = {
        code: "AUTH_FAILED",
        message:
          cause instanceof Error && cause.message.trim().length > 0
            ? cause.message
            : "Google sign-in failed.",
      };
      if (this.state.user === null) {
        this.setState({
          status: "local_only",
          activity_phase: "idle",
          is_initial_pull_loading: false,
          last_error: syncErr,
        });
      } else {
        this.setState({
          activity_phase: "idle",
          last_error: syncErr,
        });
      }
      return err(syncErr);
    }

    if (this.disposed || this.activeSignInToken !== signInToken) {
      return ok(undefined);
    }

    if (!signInRes.ok) {
      if (epoch !== this.authEpoch) {
        return ok(undefined);
      }
      if (this.state.user === null) {
        this.setState({
          status: "local_only",
          activity_phase: "idle",
          is_initial_pull_loading: false,
          last_error: signInRes.error,
        });
      } else {
        this.setState({
          activity_phase: "idle",
          last_error: signInRes.error,
        });
      }
      return err(signInRes.error);
    }

    const user = signInRes.value;
    if (
      this.inFlightDiscovery !== null &&
      this.inFlightDiscovery.uid === user.uid &&
      this.inFlightDiscovery.epoch === this.authEpoch
    ) {
      return this.inFlightDiscovery.promise;
    }

    if (epoch !== this.authEpoch && this.state.user?.uid === user.uid) {
      return ok(undefined);
    }

    return this.discoverHouseholdsForUser(user, this.authEpoch);
  }

  cancelSignIn(): void {
    if (
      !this.configured ||
      this.disposed ||
      this.state.activity_phase !== "signing_in" ||
      this.state.user !== null
    ) {
      return;
    }
    this.authEpoch += 1;
    this.activeSignInToken += 1;
    this.setState({
      status: "local_only",
      activity_phase: "idle",
      is_initial_pull_loading: false,
      last_error: null,
    });
  }

  async retryInitialSync(): Promise<Result<void, SyncError>> {
    if (!this.configured) {
      return err(NOT_CONFIGURED_ERROR);
    }
    if (this.disposed) {
      return err({ code: "NETWORK_ERROR", message: "SyncCoordinator has been disposed." });
    }
    const user = this.state.user;
    if (user === null || !this.state.is_initial_pull_loading) {
      return ok(undefined);
    }

    abortCancelToken(this.activeInitialLoadCancel);
    this.activeInitialLoadCancel = null;
    this.clearDebounceTimer();
    this.resetRetryBackoff();
    this.resyncRequested = false;

    this.authEpoch += 1;
    const freshBudget: InitialLoadBudget = {
      deadlineMs: this.nowMs() + this.requestTimeoutMs,
      cancelToken: createCancelToken(),
    };
    this.activeInitialLoadCancel = freshBudget.cancelToken;

    if (this.state.active_household !== null) {
      this.sessionEpoch += 1;
      this.inFlightDiscovery = null;
      this.inFlightPromise = null;
      this.queuedResyncPromise = null;
      this.setState({
        status: "syncing",
        activity_phase: "pulling_household",
        is_initial_pull_loading: true,
        last_error: null,
      });
      return this.runSyncPass({ manual: true, initialLoadBudget: freshBudget });
    }

    this.inFlightDiscovery = null;
    this.setState({
      status: "connecting",
      activity_phase: "checking_access",
      is_initial_pull_loading: true,
      last_error: null,
    });
    return this.discoverHouseholdsForUser(user, this.authEpoch, freshBudget);
  }

  async signOut(options?: { readonly eraseLocal?: boolean }): Promise<Result<void, SyncError>> {
    if (!this.configured) {
      return err(NOT_CONFIGURED_ERROR);
    }

    this.authEpoch += 1;
    this.sessionEpoch += 1;
    this.activeSignInToken += 1;
    abortCancelToken(this.activeInitialLoadCancel);
    this.activeInitialLoadCancel = null;
    this.conflictBaseWatermark = null;
    this.clearDebounceTimer();
    this.clearRetryTimer();
    this.retryAttempt = 0;
    this.offlinePendingFlag = false;
    this.resyncRequested = false;
    this.inFlightDiscovery = null;
    this.unsubscribeRemoteState();

    // Sign out first so no background push can ever propagate a local erase to Cloud.
    const signOutRes = await this.syncAdapter.signOut();

    if (options?.eraseLocal === true) {
      const clearWmRes = await this.storage.updateSyncWatermark(null);
      if (!clearWmRes.ok) {
        const syncErr = mapStorageErrorToSyncError(clearWmRes.error);
        this.setState({
          activity_phase: "idle",
          is_initial_pull_loading: false,
          last_error: syncErr,
        });
        return err(syncErr);
      }
      const clearRes = await this.storage.clear();
      if (!clearRes.ok) {
        const syncErr = mapStorageErrorToSyncError(clearRes.error);
        this.setState({
          activity_phase: "idle",
          is_initial_pull_loading: false,
          last_error: syncErr,
        });
        return err(syncErr);
      }
      this.setState({
        status: "local_only",
        user: null,
        active_household: null,
        available_households: [],
        watermark: null,
        conflict: null,
        conflict_dismissed: false,
        is_initial_pull_loading: false,
        activity_phase: "idle",
        payload_size_status: "ok",
        payload_byte_size: 0,
        last_error: signOutRes.ok ? null : signOutRes.error,
      });
      return signOutRes;
    }

    const clearWmRes = await this.storage.updateSyncWatermark(null);
    if (!clearWmRes.ok) {
      const syncErr = mapStorageErrorToSyncError(clearWmRes.error);
      this.setState({
        activity_phase: "idle",
        is_initial_pull_loading: false,
        last_error: syncErr,
      });
      return err(syncErr);
    }
    this.onStorageMutated?.("sync_watermark_updated");

    this.setState({
      status: "local_only",
      user: null,
      active_household: null,
      available_households: [],
      watermark: null,
      conflict: null,
      conflict_dismissed: false,
      is_initial_pull_loading: false,
      activity_phase: "idle",
      last_error: signOutRes.ok ? null : signOutRes.error,
    });

    return signOutRes;
  }

  async disconnectForLocalAction(): Promise<Result<void, SyncError>> {
    return this.signOut({ eraseLocal: false });
  }

  async selectHousehold(householdId: string): Promise<Result<void, SyncError>> {
    if (!this.configured) {
      return err(NOT_CONFIGURED_ERROR);
    }
    if (this.state.user === null) {
      return err({ code: "AUTH_FAILED", message: "Sign in before selecting a household." });
    }

    const match = this.state.available_households.find((h) => h.household_id === householdId);
    if (match === undefined) {
      return err({
        code: "HOUSEHOLD_NOT_FOUND",
        message: `Household "${householdId}" is not available for this account.`,
      });
    }

    this.sessionEpoch += 1;
    this.conflictBaseWatermark = null;
    this.clearDebounceTimer();
    this.clearRetryTimer();
    this.resyncRequested = false;

    return this.activateHousehold(match);
  }

  async checkAccessAgain(): Promise<Result<void, SyncError>> {
    if (!this.configured) {
      return err(NOT_CONFIGURED_ERROR);
    }
    if (this.state.user === null) {
      return err({ code: "AUTH_FAILED", message: "Sign in before checking household access." });
    }
    this.resetRetryBackoff();
    return this.discoverHouseholdsForUser(this.state.user, this.authEpoch);
  }

  notifyLocalEdit(): void {
    if (!this.configured || this.disposed) {
      return;
    }
    if (this.state.user === null || this.state.active_household === null) {
      return;
    }
    if (this.isPausedForConflict()) {
      return;
    }
    if (this.isPushPaused?.() === true) {
      return;
    }

    this.scheduleDebouncedSync();
  }

  async syncNow(): Promise<Result<void, SyncError>> {
    if (!this.configured) {
      return err(NOT_CONFIGURED_ERROR);
    }
    if (this.disposed) {
      return err({ code: "NETWORK_ERROR", message: "SyncCoordinator has been disposed." });
    }

    this.clearDebounceTimer();
    this.resetRetryBackoff();

    if (this.state.user === null) {
      return err({ code: "AUTH_FAILED", message: "Sign in before syncing." });
    }

    if (this.state.active_household === null) {
      return this.discoverHouseholdsForUser(this.state.user, this.authEpoch);
    }

    if (this.isPausedForConflict()) {
      return ok(undefined);
    }

    return this.runSyncPass({ manual: true });
  }

  async reopenConflict(): Promise<Result<void, SyncError>> {
    if (!this.configured) {
      return err(NOT_CONFIGURED_ERROR);
    }
    if (this.state.user === null || this.state.active_household === null) {
      return err({
        code: "HOUSEHOLD_NOT_FOUND",
        message: "No active household to reopen conflict for.",
      });
    }

    this.clearDebounceTimer();
    this.resetRetryBackoff();
    const epoch = this.sessionEpoch;

    return this.runSerializedWithLock(
      async () => {
        if (this.isSessionStale(epoch)) {
          return ok(undefined);
        }
        const activeHousehold = this.state.active_household;
        const user = this.state.user;
        if (activeHousehold === null || user === null) {
          return err({ code: "HOUSEHOLD_NOT_FOUND", message: "No active household." });
        }

        const refreshed = await this.refreshConflictState(activeHousehold, user, epoch);
        if (this.isSessionStale(epoch)) {
          return ok(undefined);
        }
        if (!refreshed.ok) {
          return err(refreshed.error);
        }

        const outcome = refreshed.value;
        if (outcome.kind === "already_resolved") {
          return ok(undefined);
        }
        if (outcome.kind === "remote_schema_too_new") {
          const schemaErr = this.buildUnsupportedSchemaError(outcome.remoteDoc);
          this.setState({
            status: "error",
            last_error: schemaErr,
          });
          return err(schemaErr);
        }

        if (outcome.conflict !== null) {
          this.setConflictState(
            outcome.decision.action === "prompt_initial_link" ? "initial_link" : "conflict",
            outcome.conflict,
            outcome.local.watermark,
            null,
          );
          return ok(undefined);
        }

        // Fresh evaluation shows no conflict remains (e.g., clean pull or push).
        this.conflictBaseWatermark = null;
        this.setState({
          conflict: null,
          conflict_dismissed: false,
          last_error: null,
        });
        return this.executeSyncDecision(
          activeHousehold,
          user,
          outcome.local,
          outcome.remoteDoc,
          outcome.validatedRemote,
          outcome.decision,
          epoch,
        );
      },
      { explicit: true },
    );
  }

  decideLater(): void {
    if (!this.configured || this.disposed || this.state.conflict === null) {
      return;
    }
    this.setState({ conflict_dismissed: true });
  }

  async resolveWithCloud(): Promise<Result<void, SyncError>> {
    if (!this.configured) {
      return err(NOT_CONFIGURED_ERROR);
    }
    if (this.state.user === null || this.state.active_household === null) {
      return err({ code: "HOUSEHOLD_NOT_FOUND", message: "No active household." });
    }

    this.clearDebounceTimer();
    this.resetRetryBackoff();
    const epoch = this.sessionEpoch;

    return this.runSerializedWithLock(
      async () => {
        if (this.isSessionStale(epoch)) {
          return ok(undefined);
        }
        const activeHousehold = this.state.active_household;
        const user = this.state.user;
        if (activeHousehold === null || user === null) {
          return err({ code: "HOUSEHOLD_NOT_FOUND", message: "No active household." });
        }

        const refreshed = await this.refreshConflictState(activeHousehold, user, epoch);
        if (this.isSessionStale(epoch)) {
          return ok(undefined);
        }
        if (!refreshed.ok) {
          return err(refreshed.error);
        }

        const outcome = refreshed.value;
        if (outcome.kind === "already_resolved") {
          return ok(undefined);
        }
        if (outcome.kind === "remote_schema_too_new") {
          const schemaErr = this.buildUnsupportedSchemaError(outcome.remoteDoc);
          this.setState({
            status: "error",
            last_error: schemaErr,
          });
          return err(schemaErr);
        }

        if (!outcome.remoteDoc.exists || outcome.validatedRemote === null) {
          const missingErr: SyncError = {
            code: "INVALID_REMOTE_SNAPSHOT",
            message: "No Cloud snapshot exists to apply.",
          };
          this.setState({ last_error: missingErr });
          return err(missingErr);
        }

        const now = this.clock();
        this.setState({ activity_phase: "applying_local" });
        const applyRes = await this.storage.applyRemoteSnapshot(
          outcome.validatedRemote,
          {
            household_id: activeHousehold.household_id,
            household_name: activeHousehold.name,
            base_sync_revision: outcome.remoteDoc.remote_revision,
            last_synced_at: now,
            last_synced_by_uid: outcome.remoteDoc.updated_by_uid,
            last_synced_by_label: sanitizeSyncActorLabel(outcome.remoteDoc.updated_by_label),
          },
          {
            expected_local_revision: outcome.local.meta.revision,
            save_pre_import_backup: true,
            now,
          },
        );
        if (this.isSessionStale(epoch)) {
          return ok(undefined);
        }

        if (!applyRes.ok) {
          const syncErr = mapStorageErrorToSyncError(applyRes.error);
          this.setState({ status: "error", last_error: syncErr });
          return err(syncErr);
        }

        const canonicalRemote = canonicalStringify(outcome.validatedRemote.payload);
        const remoteSize = classifyCloudSyncPayloadSize(canonicalRemote, this.cloudSizeThresholds);
        this.onStorageMutated?.("remote_sync");

        this.offlinePendingFlag = false;
        this.conflictBaseWatermark = null;
        this.resetRetryBackoff();
        this.setState({
          status: "synced",
          watermark: applyRes.value.watermark,
          conflict: null,
          conflict_dismissed: false,
          last_error: null,
          payload_size_status: remoteSize.status,
          payload_byte_size: remoteSize.byte_size,
        });

        return ok(undefined);
      },
      { explicit: true },
    );
  }

  async resolveWithLocal(): Promise<Result<void, SyncError>> {
    if (!this.configured) {
      return err(NOT_CONFIGURED_ERROR);
    }
    if (this.state.user === null || this.state.active_household === null) {
      return err({ code: "HOUSEHOLD_NOT_FOUND", message: "No active household." });
    }
    if (this.isPushPaused?.() === true) {
      return err({
        code: "LOCAL_STORAGE_ERROR",
        message: "Cloud Sync pushes are paused while local storage is degraded.",
      });
    }

    this.clearDebounceTimer();
    this.resetRetryBackoff();
    const epoch = this.sessionEpoch;
    const reviewedConflict = this.state.conflict;
    const reviewedRemoteRevision =
      reviewedConflict !== null ? (reviewedConflict.remote?.revision ?? 0) : null;
    const reviewedRemoteChecksum =
      reviewedConflict !== null && reviewedConflict.remote !== null
        ? sha256HexSync(canonicalStringify(reviewedConflict.remote.snapshot.payload))
        : null;

    return this.runSerializedWithLock(
      async () => {
        if (this.isSessionStale(epoch)) {
          return ok(undefined);
        }
        const activeHousehold = this.state.active_household;
        const user = this.state.user;
        if (activeHousehold === null || user === null) {
          return err({ code: "HOUSEHOLD_NOT_FOUND", message: "No active household." });
        }

        const refreshed = await this.refreshConflictState(activeHousehold, user, epoch);
        if (this.isSessionStale(epoch)) {
          return ok(undefined);
        }
        if (!refreshed.ok) {
          return err(refreshed.error);
        }

        const outcome = refreshed.value;
        if (outcome.kind === "remote_schema_too_new") {
          const downgradeErr: SyncError = {
            code: "SCHEMA_DOWNGRADE_BLOCKED",
            message:
              "Cannot overwrite a newer Cloud schema version with this older version of CasaOps.",
            found_version: outcome.remoteDoc.schema_version ?? undefined,
            supported_version: this.schemaVersion,
          };
          this.setState({
            conflict:
              this.state.conflict !== null
                ? { ...this.state.conflict, remote_schema_unsupported: true }
                : null,
            activity_phase: "idle",
            last_error: downgradeErr,
          });
          return err(downgradeErr);
        }

        if (outcome.kind === "already_resolved") {
          return ok(undefined);
        }

        // Guard against silent overwrite if Cloud changed since the conflict the user reviewed.
        const latestRemoteRevision = outcome.remoteDoc.exists
          ? outcome.remoteDoc.remote_revision
          : 0;
        const latestRemoteChecksum =
          outcome.validatedRemote !== null
            ? sha256HexSync(canonicalStringify(outcome.validatedRemote.payload))
            : null;
        const cloudChangedSinceReview =
          reviewedRemoteRevision !== null &&
          (latestRemoteRevision !== reviewedRemoteRevision ||
            (reviewedRemoteChecksum !== null && latestRemoteChecksum !== reviewedRemoteChecksum) ||
            (reviewedRemoteChecksum === null && latestRemoteChecksum !== null));

        if (cloudChangedSinceReview && outcome.conflict !== null) {
          const conflictErr: SyncError = {
            code: "REMOTE_CONFLICT",
            message:
              "Cloud household changed while you were reviewing. Please review the latest version.",
            remote_revision: latestRemoteRevision,
            expected_remote_revision: reviewedRemoteRevision,
          };
          this.setConflictState(
            outcome.conflict.kind === "concurrent_conflict" ? "conflict" : "initial_link",
            outcome.conflict,
            outcome.local.watermark,
            conflictErr,
          );
          return err(conflictErr);
        }

        if (
          outcome.local.snapshot === null ||
          outcome.local.canonical_json === null ||
          outcome.local.checksum === null
        ) {
          const noLocalErr: SyncError = {
            code: "LOCAL_STORAGE_ERROR",
            message: "No local snapshot is available to push.",
          };
          this.setState({ activity_phase: "idle", last_error: noLocalErr });
          return err(noLocalErr);
        }

        if (outcome.local.size.status === "too_large") {
          const sizeErr: SyncError = {
            code: "PAYLOAD_TOO_LARGE_FOR_SYNC",
            message: `Household plan size (${outcome.local.size.byte_size} bytes) exceeds the Cloud Sync limit (${outcome.local.size.max_bytes} bytes).`,
            byte_size: outcome.local.size.byte_size,
            max_bytes: outcome.local.size.max_bytes,
          };
          this.setState({
            conflict: outcome.conflict ?? this.state.conflict,
            activity_phase: "idle",
            last_error: sizeErr,
            payload_size_status: "too_large",
            payload_byte_size: outcome.local.size.byte_size,
          });
          return err(sizeErr);
        }

        // Symmetric undo: save displaced remote snapshot before pushing local version.
        if (outcome.remoteDoc.exists && outcome.validatedRemote !== null) {
          const backupRes = await this.storage.savePreImportBackup(outcome.validatedRemote, {
            now: this.clock(),
          });
          if (this.isSessionStale(epoch)) {
            return ok(undefined);
          }
          if (!backupRes.ok) {
            const syncErr = mapStorageErrorToSyncError(backupRes.error);
            this.setState({ status: "error", last_error: syncErr });
            return err(syncErr);
          }
          this.onStorageMutated?.("pre_import_backup_saved");
        }

        const now = this.clock();
        const actorLabel = sanitizeSyncActorLabel(user.display_name ?? user.email);
        const expectedRemoteRevision = outcome.remoteDoc.exists
          ? outcome.remoteDoc.remote_revision
          : 0;

        this.activePushChecksum = outcome.local.checksum;
        this.setState({ activity_phase: "uploading_household" });
        let pushRes: Result<
          { readonly remote_revision: number; readonly updated_at: IsoTimestamp },
          SyncError
        >;
        try {
          pushRes = await this.withTimeout(
            this.syncAdapter.pushRemoteState({
              household_id: activeHousehold.household_id,
              expected_remote_revision: expectedRemoteRevision,
              snapshot: stripEnvelopeMedia(outcome.local.snapshot),
              payload_json: outcome.local.canonical_json,
              payload_checksum: outcome.local.checksum,
              updated_at: now,
              updated_by_uid: user.uid,
              updated_by_label: actorLabel,
            }),
          );
        } finally {
          this.activePushChecksum = null;
        }
        if (this.isSessionStale(epoch)) {
          return ok(undefined);
        }

        if (!pushRes.ok) {
          if (pushRes.error.code === "REMOTE_CONFLICT") {
            return this.handleRemoteConflictReentry(
              activeHousehold,
              user,
              pushRes.error,
              true,
              epoch,
            );
          }

          if (pushRes.error.code === "SCHEMA_DOWNGRADE_BLOCKED") {
            this.setState({
              conflict:
                this.state.conflict !== null
                  ? { ...this.state.conflict, remote_schema_unsupported: true }
                  : null,
              activity_phase: "idle",
              last_error: pushRes.error,
            });
            return err(pushRes.error);
          }

          this.setState({
            conflict: outcome.conflict ?? this.state.conflict,
            activity_phase: "idle",
            last_error: pushRes.error,
          });
          return err(pushRes.error);
        }

        const nextWatermark: SyncWatermark = {
          household_id: activeHousehold.household_id,
          household_name: activeHousehold.name,
          base_sync_revision: pushRes.value.remote_revision,
          synced_local_revision: outcome.local.meta.revision,
          synced_payload_checksum: outcome.local.checksum,
          last_synced_at: pushRes.value.updated_at,
          last_synced_by_uid: user.uid,
          last_synced_by_label: actorLabel,
        };

        const wmRes = await this.persistWatermarkAfterPush(
          nextWatermark,
          outcome.local.meta.revision,
          epoch,
        );
        if (this.isSessionStale(epoch)) {
          return ok(undefined);
        }
        if (!wmRes.ok) {
          return err(wmRes.error);
        }

        const nextQueuedSeq = this.offlinePendingFlag
          ? this.state.queued_sync_completed_seq + 1
          : this.state.queued_sync_completed_seq;
        this.offlinePendingFlag = false;
        this.conflictBaseWatermark = null;
        this.resetRetryBackoff();

        if (wmRes.value.localEditedDuringPush) {
          this.setState({
            status: "offline_pending",
            watermark: nextWatermark,
            conflict: null,
            conflict_dismissed: false,
            last_error: null,
            queued_sync_completed_seq: nextQueuedSeq,
          });
          this.scheduleDebouncedSync();
          return ok(undefined);
        }

        this.setState({
          status: "synced",
          watermark: nextWatermark,
          conflict: null,
          conflict_dismissed: false,
          last_error: null,
          queued_sync_completed_seq: nextQueuedSeq,
        });

        return ok(undefined);
      },
      { explicit: true },
    );
  }

  buildDualBackupExports(): DualBackupExportPair | null {
    const conflict = this.state.conflict;
    if (conflict === null) {
      return null;
    }

    const localDate = this.localDateClock();
    const localFormatted = formatSnapshotForExport(conflict.local.snapshot, localDate);
    if (!localFormatted.ok) {
      return null;
    }

    let cloudExport: { readonly filename: string; readonly json: string } | null = null;
    if (conflict.remote !== null) {
      const cloudFormatted = formatSnapshotForExport(conflict.remote.snapshot, localDate);
      if (cloudFormatted.ok) {
        cloudExport = {
          filename: `casaops-sync-cloud-${localDate}.json`,
          json: cloudFormatted.value.json,
        };
      }
    }

    return {
      local: {
        filename: `casaops-sync-local-${localDate}.json`,
        json: localFormatted.value.json,
      },
      cloud: cloudExport,
    };
  }

  private isSessionStale(epoch: number): boolean {
    return this.disposed || this.sessionEpoch !== epoch;
  }

  private scheduleDebouncedSync(): void {
    this.clearDebounceTimer();
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.runSyncPass({ manual: false });
    }, this.debounceMs);
  }

  private setConflictState(
    status: "conflict" | "initial_link",
    conflict: SyncConflictState | null,
    baseWatermark: SyncWatermark | null,
    lastError: SyncError | null,
  ): void {
    this.conflictBaseWatermark = conflict !== null ? baseWatermark : null;
    this.setState({
      status,
      conflict,
      conflict_dismissed: false,
      activity_phase: "idle",
      is_initial_pull_loading: false,
      last_error: lastError,
    });
  }

  private isPausedForConflict(): boolean {
    return (
      this.state.conflict !== null &&
      (this.state.status === "conflict" || this.state.status === "initial_link")
    );
  }

  private setState(partial: Partial<SyncStateSnapshot>): void {
    const isTerminalStatus =
      partial.status !== undefined &&
      partial.status !== "connecting" &&
      partial.status !== "syncing";
    const next: SyncStateSnapshot = {
      ...this.state,
      ...(isTerminalStatus ? { activity_phase: "idle", is_initial_pull_loading: false } : {}),
      ...partial,
    };
    this.state = next;
    for (const listener of [...this.listeners]) {
      listener(next);
    }
  }

  private attachBrowserListeners(): void {
    const hasWindow = typeof globalThis.window !== "undefined";
    const hasDocument = typeof globalThis.document !== "undefined";

    const handleOnline = (): void => {
      if (this.disposed) {
        return;
      }
      this.setState({ is_online: true });
      if (this.state.status === "offline_pending" || this.retryTimer !== null) {
        this.resetRetryBackoff();
        this.triggerRecoveryRetry();
      }
    };

    const handleOffline = (): void => {
      if (this.disposed) {
        return;
      }
      this.setState({ is_online: false });
    };

    const handleVisibilityChange = (): void => {
      if (this.disposed || !hasDocument) {
        return;
      }
      if (globalThis.document.visibilityState === "visible") {
        if (this.state.status === "offline_pending" || this.retryTimer !== null) {
          this.resetRetryBackoff();
          this.triggerRecoveryRetry();
        }
      }
    };

    if (hasWindow) {
      globalThis.window.addEventListener("online", handleOnline);
      globalThis.window.addEventListener("offline", handleOffline);
    }
    if (hasDocument) {
      globalThis.document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    this.removeBrowserListeners = () => {
      if (hasWindow) {
        globalThis.window.removeEventListener("online", handleOnline);
        globalThis.window.removeEventListener("offline", handleOffline);
      }
      if (hasDocument) {
        globalThis.document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }

  private triggerRecoveryRetry(): void {
    if (this.state.user === null) {
      return;
    }
    if (this.state.active_household === null) {
      void this.discoverHouseholdsForUser(this.state.user, this.authEpoch);
      return;
    }
    if (!this.isPausedForConflict()) {
      void this.runSyncPass({ manual: false });
    }
  }

  private handleAuthChanged(user: SyncUser | null): void {
    if (this.disposed) {
      return;
    }
    const previousUid = this.state.user?.uid ?? null;
    const nextUid = user?.uid ?? null;
    this.authEpoch += 1;
    const epoch = this.authEpoch;

    if (user === null || previousUid !== nextUid) {
      this.sessionEpoch += 1;
      abortCancelToken(this.activeInitialLoadCancel);
      this.activeInitialLoadCancel = null;
      this.conflictBaseWatermark = null;
      this.resyncRequested = false;
    }

    if (user === null) {
      this.activeSignInToken += 1;
      this.clearDebounceTimer();
      this.clearRetryTimer();
      this.retryAttempt = 0;
      this.offlinePendingFlag = false;
      this.inFlightDiscovery = null;
      this.unsubscribeRemoteState();
      this.setState({
        status: "local_only",
        user: null,
        active_household: null,
        available_households: [],
        conflict: null,
        conflict_dismissed: false,
        is_initial_pull_loading: false,
        activity_phase: "idle",
        last_error: null,
      });
      return;
    }

    void this.discoverHouseholdsForUser(user, epoch);
  }

  private discoverHouseholdsForUser(
    user: SyncUser,
    epoch: number,
    initialBudget?: InitialLoadBudget,
  ): Promise<Result<void, SyncError>> {
    if (
      initialBudget === undefined &&
      this.inFlightDiscovery !== null &&
      this.inFlightDiscovery.uid === user.uid &&
      this.inFlightDiscovery.epoch === epoch
    ) {
      return this.inFlightDiscovery.promise;
    }

    const promise = this.executeDiscoverHouseholds(user, epoch, initialBudget).finally(() => {
      if (this.inFlightDiscovery?.promise === promise) {
        this.inFlightDiscovery = null;
      }
    });

    this.inFlightDiscovery = { uid: user.uid, epoch, promise };
    return promise;
  }

  private async executeDiscoverHouseholds(
    user: SyncUser,
    epoch: number,
    initialBudget?: InitialLoadBudget,
  ): Promise<Result<void, SyncError>> {
    if (this.disposed || epoch !== this.authEpoch) {
      return ok(undefined);
    }

    this.setState({
      status: "connecting",
      activity_phase: "checking_access",
      user,
      ...(initialBudget !== undefined ? { is_initial_pull_loading: true } : {}),
      last_error: null,
    });

    const [loadRes, wmRes] = await Promise.all([
      this.storage.load(),
      this.storage.getSyncWatermark(),
    ]);
    if (this.disposed || epoch !== this.authEpoch) {
      return ok(undefined);
    }
    const storedWatermark = wmRes.ok ? wmRes.value : null;
    const hasSnapshot = loadRes.ok && loadRes.value.snapshot !== null;
    const isUnmodifiedDemo = hasSnapshot && this.getIsUnmodifiedDemo?.() === true;
    const localHasData = hasSnapshot && !isUnmodifiedDemo;
    const isInitialLoad =
      initialBudget !== undefined ||
      (this.state.active_household === null && (!localHasData || isUnmodifiedDemo));

    let budget: InitialLoadBudget | undefined;
    if (isInitialLoad) {
      budget = initialBudget ?? {
        deadlineMs: this.nowMs() + this.requestTimeoutMs,
        cancelToken: createCancelToken(),
      };
      this.activeInitialLoadCancel = budget.cancelToken;
      this.setState({
        status: "connecting",
        activity_phase: "checking_access",
        user,
        is_initial_pull_loading: true,
        last_error: null,
      });
    } else {
      this.setState({
        status: "connecting",
        activity_phase: "checking_access",
        user,
        is_initial_pull_loading: false,
        last_error: null,
      });
    }

    const listRes =
      budget !== undefined
        ? await this.withTimeout(
            this.syncAdapter.listAuthorizedHouseholds(user.uid),
            Math.max(1, budget.deadlineMs - this.nowMs()),
            budget.cancelToken,
          )
        : await this.withTimeout(this.syncAdapter.listAuthorizedHouseholds(user.uid));
    if (this.disposed || epoch !== this.authEpoch) {
      return ok(undefined);
    }

    if (!listRes.ok) {
      if (budget !== undefined && this.activeInitialLoadCancel === budget.cancelToken) {
        this.activeInitialLoadCancel = null;
      }
      this.handleRemoteFailure(listRes.error);
      return err(listRes.error);
    }

    this.resetRetryBackoff();
    const households = listRes.value;
    this.setState({
      available_households: households,
      watermark: storedWatermark,
    });

    if (households.length === 0) {
      if (budget !== undefined && this.activeInitialLoadCancel === budget.cancelToken) {
        this.activeInitialLoadCancel = null;
      }
      this.unsubscribeRemoteState();
      this.setState({
        status: "access_pending",
        active_household: null,
        conflict: null,
        conflict_dismissed: false,
        activity_phase: "idle",
        is_initial_pull_loading: false,
        last_error: null,
      });
      return ok(undefined);
    }

    if (households.length === 1) {
      const onlyHousehold = households[0];
      if (onlyHousehold !== undefined) {
        return this.activateHousehold(onlyHousehold, budget);
      }
      return ok(undefined);
    }

    if (storedWatermark !== null) {
      const matched = households.find((h) => h.household_id === storedWatermark.household_id);
      if (matched !== undefined) {
        return this.activateHousehold(matched, budget);
      }
    }

    if (budget !== undefined && this.activeInitialLoadCancel === budget.cancelToken) {
      this.activeInitialLoadCancel = null;
    }
    this.unsubscribeRemoteState();
    this.setState({
      status: "household_select",
      active_household: null,
      conflict: null,
      conflict_dismissed: false,
      activity_phase: "idle",
      is_initial_pull_loading: false,
      last_error: null,
    });
    return ok(undefined);
  }

  private async activateHousehold(
    household: HouseholdAccess,
    initialLoadBudget?: InitialLoadBudget,
  ): Promise<Result<void, SyncError>> {
    this.unsubscribeRemoteState();
    this.setState({
      active_household: household,
      last_error: null,
    });

    this.unsubscribeRemote = this.syncAdapter.subscribeRemoteState(
      household.household_id,
      (event) => {
        this.handleRemoteChangeEvent(household.household_id, event);
      },
    );

    return this.runSyncPass({ manual: false, initialLoadBudget });
  }

  private unsubscribeRemoteState(): void {
    if (this.unsubscribeRemote !== null) {
      this.unsubscribeRemote();
      this.unsubscribeRemote = null;
    }
  }

  private handleRemoteChangeEvent(householdId: string, event: RemoteChangeNotification): void {
    if (this.disposed || this.state.active_household?.household_id !== householdId) {
      return;
    }

    if (event.type === "SUBSCRIPTION_ERROR") {
      this.handleRemoteFailure(event.error);
      return;
    }

    if (this.isPausedForConflict()) {
      return;
    }

    if (event.type === "REMOTE_DELETED") {
      void this.runSyncPass({ manual: false });
      return;
    }

    // REMOTE_UPDATED
    if (this.activePushChecksum !== null && event.payload_checksum === this.activePushChecksum) {
      return;
    }

    const watermark = this.state.watermark;
    if (watermark !== null && event.remote_revision === watermark.base_sync_revision) {
      return;
    }

    void this.runSyncPass({ manual: false });
  }

  private handleStorageEvent(event: StorageChangeEvent): void {
    if (this.disposed) {
      return;
    }

    if (
      event.type === "SNAPSHOT_UPDATED" ||
      (event.type === "METADATA_UPDATED" && event.cause === "sync_watermark_updated")
    ) {
      void this.reconcileFromCrossTabStorageUpdate();
      return;
    }

    if (event.type === "STORAGE_CLEARED") {
      void this.reconcileFromCrossTabClear();
    }
  }

  private async reconcileFromCrossTabClear(): Promise<void> {
    const epoch = this.sessionEpoch;
    const wmRes = await this.storage.getSyncWatermark();
    if (this.isSessionStale(epoch) || !wmRes.ok) {
      return;
    }
    this.setState({
      watermark: wmRes.value,
      payload_size_status: "ok",
      payload_byte_size: 0,
    });
  }

  private async reconcileFromCrossTabStorageUpdate(): Promise<void> {
    const epoch = this.sessionEpoch;
    const [wmRes, metaRes] = await Promise.all([
      this.storage.getSyncWatermark(),
      this.storage.getMetadata(),
    ]);
    if (this.isSessionStale(epoch) || !wmRes.ok || !metaRes.ok) {
      return;
    }

    const newWatermark = wmRes.value;
    const newMeta = metaRes.value;

    const currentConflict = this.state.conflict;
    if (
      currentConflict !== null &&
      newWatermark !== null &&
      newWatermark.household_id === currentConflict.household_id
    ) {
      const baseWm = this.conflictBaseWatermark;
      const watermarkChanged =
        baseWm === null ||
        newWatermark.last_synced_at !== baseWm.last_synced_at ||
        newWatermark.synced_local_revision !== baseWm.synced_local_revision ||
        newWatermark.base_sync_revision !== baseWm.base_sync_revision ||
        newWatermark.synced_payload_checksum !== baseWm.synced_payload_checksum;

      const localMatchesWatermark =
        newMeta.revision === newWatermark.synced_local_revision ||
        (newMeta.payload_checksum !== null &&
          newMeta.payload_checksum === newWatermark.synced_payload_checksum);

      if (watermarkChanged && localMatchesWatermark) {
        const conflictRemote = currentConflict.remote;
        let superseded = false;

        if (conflictRemote !== null) {
          const remoteChecksum = sha256HexSync(canonicalStringify(conflictRemote.snapshot.payload));
          if (
            (conflictRemote.revision > 0 &&
              newWatermark.base_sync_revision >= conflictRemote.revision) ||
            newWatermark.synced_payload_checksum === remoteChecksum
          ) {
            superseded = true;
          }
        } else if (newWatermark.base_sync_revision >= 1) {
          superseded = true;
        }

        if (superseded) {
          this.offlinePendingFlag = false;
          this.conflictBaseWatermark = null;
          this.resetRetryBackoff();
          this.setState({
            status: "synced",
            watermark: newWatermark,
            conflict: null,
            conflict_dismissed: false,
            last_error: null,
          });
          return;
        }
      }
    }

    if (
      newWatermark !== null &&
      this.state.active_household?.household_id === newWatermark.household_id
    ) {
      if (
        this.state.conflict === null &&
        newMeta.revision === newWatermark.synced_local_revision &&
        this.state.status === "offline_pending"
      ) {
        this.offlinePendingFlag = false;
        this.resetRetryBackoff();
        this.setState({
          status: "synced",
          watermark: newWatermark,
          last_error: null,
        });
        return;
      }
      this.setState({ watermark: newWatermark });
    }
  }

  private runSyncPass(options: {
    readonly manual: boolean;
    readonly initialLoadBudget?: InitialLoadBudget;
  }): Promise<Result<void, SyncError>> {
    const clearMatchingInitialCancel = (): void => {
      if (
        options.initialLoadBudget !== undefined &&
        this.activeInitialLoadCancel === options.initialLoadBudget.cancelToken
      ) {
        this.activeInitialLoadCancel = null;
      }
    };

    if (this.disposed) {
      clearMatchingInitialCancel();
      return Promise.resolve(ok(undefined));
    }
    if (this.state.user === null || this.state.active_household === null) {
      clearMatchingInitialCancel();
      return Promise.resolve(ok(undefined));
    }
    if (this.isPausedForConflict()) {
      clearMatchingInitialCancel();
      return Promise.resolve(ok(undefined));
    }

    if (options.manual) {
      this.resetRetryBackoff();
    }

    const epoch = this.sessionEpoch;

    if (this.inFlightPromise !== null) {
      this.resyncRequested = true;
      if (this.queuedResyncPromise === null) {
        const currentInFlight = this.inFlightPromise;
        this.queuedResyncPromise = currentInFlight.then(() => {
          this.queuedResyncPromise = null;
          if (
            !this.resyncRequested ||
            this.isSessionStale(epoch) ||
            this.isPausedForConflict() ||
            this.state.user === null ||
            this.state.active_household === null
          ) {
            this.resyncRequested = false;
            return ok(undefined);
          }
          this.resyncRequested = false;
          return this.runSyncPass({ manual: false });
        });
      }
      return this.queuedResyncPromise;
    }

    const runPromise = this.runSerializedWithLock(
      () => this.executeSyncCore(epoch, options.initialLoadBudget),
      {
        explicit: false,
        onLockNotAcquired: () => {
          clearMatchingInitialCancel();
          if (
            !this.isSessionStale(epoch) &&
            (options.initialLoadBudget !== undefined ||
              this.state.status === "connecting" ||
              this.state.status === "syncing" ||
              this.state.is_initial_pull_loading)
          ) {
            const busyErr: SyncError = {
              code: "NETWORK_ERROR",
              message: "Another tab is currently syncing. Please try again.",
            };
            this.handleRemoteFailure(busyErr);
            return err(busyErr);
          }
          return ok(undefined);
        },
      },
    ).finally(() => {
      if (this.inFlightPromise === runPromise) {
        this.inFlightPromise = null;
      }
      if (
        this.resyncRequested &&
        this.queuedResyncPromise === null &&
        !this.isSessionStale(epoch) &&
        !this.isPausedForConflict() &&
        this.state.user !== null &&
        this.state.active_household !== null
      ) {
        this.resyncRequested = false;
        void this.runSyncPass({ manual: false });
      }
    });

    this.inFlightPromise = runPromise;
    return runPromise;
  }

  private runSerializedWithLock(
    fn: () => Promise<Result<void, SyncError>>,
    options: {
      readonly explicit: boolean;
      readonly onLockNotAcquired?: () => Result<void, SyncError>;
    },
  ): Promise<Result<void, SyncError>> {
    const previous = this.exclusiveTail;
    let releaseTail: () => void = () => {};
    this.exclusiveTail = new Promise<void>((resolve) => {
      releaseTail = resolve;
    });

    return (async (): Promise<Result<void, SyncError>> => {
      await previous;
      try {
        if (this.disposed) {
          return ok(undefined);
        }
        const lockOutcome =
          this.customLockProvider !== undefined
            ? await this.customLockProvider(CLOUD_SYNC_LOCK_NAME, fn)
            : await requestWebLock(CLOUD_SYNC_LOCK_NAME, options.explicit, fn);

        if (!lockOutcome.acquired) {
          if (options.onLockNotAcquired !== undefined) {
            return options.onLockNotAcquired();
          }
          if (options.explicit) {
            const busyErr: SyncError = {
              code: "NETWORK_ERROR",
              message: "Another tab is currently syncing. Please try again.",
            };
            this.setState({ last_error: busyErr });
            return err(busyErr);
          }
          // Another tab holds the cross-tab lock; skip redundant background network work.
          return ok(undefined);
        }
        return lockOutcome.result ?? ok(undefined);
      } finally {
        releaseTail();
      }
    })();
  }

  private async executeSyncCore(
    epoch: number,
    initialLoadBudget?: InitialLoadBudget,
  ): Promise<Result<void, SyncError>> {
    const activeHousehold = this.state.active_household;
    const user = this.state.user;
    if (this.isSessionStale(epoch) || activeHousehold === null || user === null) {
      return ok(undefined);
    }

    const localRes = await this.readLocalState();
    if (this.isSessionStale(epoch)) {
      return ok(undefined);
    }
    if (!localRes.ok) {
      this.setState({ status: "error", last_error: localRes.error });
      return err(localRes.error);
    }
    const local = localRes.value;

    const isInitialPull =
      initialLoadBudget !== undefined ||
      ((local.watermark === null ||
        local.watermark.household_id !== activeHousehold.household_id) &&
        !local.has_data);

    const budget: InitialLoadBudget | undefined =
      initialLoadBudget ??
      (isInitialPull
        ? {
            deadlineMs: this.nowMs() + this.requestTimeoutMs,
            cancelToken: createCancelToken(),
          }
        : undefined);
    if (budget !== undefined) {
      this.activeInitialLoadCancel = budget.cancelToken;
    }

    this.setState({
      status: "syncing",
      activity_phase: "pulling_household",
      watermark: local.watermark,
      is_initial_pull_loading: isInitialPull,
      payload_size_status: local.size.status,
      payload_byte_size: local.size.byte_size,
      last_error: null,
    });

    try {
      const pullRes =
        budget !== undefined
          ? await this.withTimeout(
              this.syncAdapter.pullRemoteState(activeHousehold.household_id),
              Math.max(1, budget.deadlineMs - this.nowMs()),
              budget.cancelToken,
            )
          : await this.withTimeout(this.syncAdapter.pullRemoteState(activeHousehold.household_id));
      if (this.isSessionStale(epoch)) {
        return ok(undefined);
      }
      if (!pullRes.ok) {
        this.handleRemoteFailure(pullRes.error);
        return err(pullRes.error);
      }

      const remoteDoc = pullRes.value;
      let validatedRemote: SnapshotEnvelope<CasaOpsGraph> | null = null;
      let remoteChecksum: string | null = null;

      if (remoteDoc.exists) {
        if (
          remoteDoc.schema_version !== null &&
          Number.isSafeInteger(remoteDoc.schema_version) &&
          remoteDoc.schema_version > this.schemaVersion
        ) {
          const schemaErr = this.buildUnsupportedSchemaError(remoteDoc);
          this.setState({
            status: "error",
            last_error: schemaErr,
          });
          return err(schemaErr);
        }

        const validatedRes = this.validateAndMigrateRemoteDocument(remoteDoc);
        if (!validatedRes.ok) {
          this.setState({
            status: "error",
            last_error: validatedRes.error,
          });
          return err(validatedRes.error);
        }
        validatedRemote = validatedRes.value;
        remoteChecksum =
          remoteDoc.schema_version === this.schemaVersion && remoteDoc.payload_checksum !== null
            ? remoteDoc.payload_checksum
            : await sha256Hex(canonicalStringify(validatedRemote.payload));
        if (this.isSessionStale(epoch)) {
          return ok(undefined);
        }
      }

      const decision = evaluateSyncAction({
        household_id: activeHousehold.household_id,
        watermark: local.watermark,
        local: {
          has_data: local.has_data,
          is_unmodified_demo: local.is_unmodified_demo,
          local_revision: local.meta.revision,
          payload_checksum: local.checksum,
        },
        remote: {
          exists: remoteDoc.exists,
          remote_revision: remoteDoc.remote_revision,
          payload_checksum: remoteChecksum,
        },
      });

      return await this.executeSyncDecision(
        activeHousehold,
        user,
        local,
        remoteDoc,
        validatedRemote,
        decision,
        epoch,
      );
    } finally {
      if (budget !== undefined && this.activeInitialLoadCancel === budget.cancelToken) {
        this.activeInitialLoadCancel = null;
      }
      if (!this.isSessionStale(epoch) && this.state.is_initial_pull_loading) {
        this.setState({ is_initial_pull_loading: false });
      }
    }
  }

  private async handleRemoteConflictReentry(
    activeHousehold: HouseholdAccess,
    user: SyncUser,
    pushError: SyncError,
    isExplicitResolve: boolean,
    epoch: number,
  ): Promise<Result<void, SyncError>> {
    const latest = await this.refreshConflictState(activeHousehold, user, epoch);
    if (this.isSessionStale(epoch)) {
      return ok(undefined);
    }
    if (!latest.ok) {
      if (
        !isExplicitResolve &&
        (this.state.status === "syncing" || this.state.status === "connecting")
      ) {
        this.handleRemoteFailure(latest.error);
      } else if (this.state.activity_phase !== "idle") {
        this.setState({ activity_phase: "idle" });
      }
      return err(latest.error);
    }

    switch (latest.value.kind) {
      case "already_resolved": {
        // refreshConflictState already closed the conflict and transitioned cleanly to "synced".
        return ok(undefined);
      }

      case "remote_schema_too_new": {
        const schemaErr = this.buildUnsupportedSchemaError(latest.value.remoteDoc);
        this.conflictBaseWatermark = null;
        this.setState({
          status: "error",
          conflict: null,
          conflict_dismissed: false,
          last_error: schemaErr,
        });
        return err(schemaErr);
      }

      case "active_conflict": {
        if (latest.value.conflict !== null) {
          const nextStatus =
            latest.value.conflict.kind === "concurrent_conflict" ? "conflict" : "initial_link";
          this.setConflictState(
            nextStatus,
            latest.value.conflict,
            latest.value.local.watermark,
            isExplicitResolve ? pushError : null,
          );
          return isExplicitResolve ? err(pushError) : ok(undefined);
        }

        // No conflict remains after refresh (e.g., clean pull/push).
        this.conflictBaseWatermark = null;
        return this.executeSyncDecision(
          activeHousehold,
          user,
          latest.value.local,
          latest.value.remoteDoc,
          latest.value.validatedRemote,
          latest.value.decision,
          epoch,
        );
      }
    }
  }

  private async executeSyncDecision(
    activeHousehold: HouseholdAccess,
    user: SyncUser,
    local: LocalReadState,
    remoteDoc: RemoteHouseholdDocument,
    validatedRemote: SnapshotEnvelope<CasaOpsGraph> | null,
    decision: SyncDecision,
    epoch: number,
  ): Promise<Result<void, SyncError>> {
    if (this.isSessionStale(epoch)) {
      return ok(undefined);
    }

    switch (decision.action) {
      case "noop": {
        this.offlinePendingFlag = false;
        this.conflictBaseWatermark = null;
        this.resetRetryBackoff();
        this.setState({
          status: "synced",
          watermark: local.watermark,
          conflict: null,
          conflict_dismissed: false,
          last_error: null,
        });
        return ok(undefined);
      }

      case "fast_forward_watermark": {
        return this.applyFastForwardWatermark(
          activeHousehold,
          user,
          local,
          remoteDoc,
          decision.target_remote_revision,
          decision.clear_unmodified_demo === true,
          epoch,
        );
      }

      case "pull_remote": {
        if (validatedRemote === null) {
          const invalidErr: SyncError = {
            code: "INVALID_REMOTE_SNAPSHOT",
            message: "Remote snapshot payload is missing.",
          };
          this.setState({ status: "error", last_error: invalidErr });
          return err(invalidErr);
        }

        const now = this.clock();
        this.setState({ activity_phase: "applying_local" });
        const applyRes = await this.storage.applyRemoteSnapshot(
          validatedRemote,
          {
            household_id: activeHousehold.household_id,
            household_name: activeHousehold.name,
            base_sync_revision: remoteDoc.remote_revision,
            last_synced_at: now,
            last_synced_by_uid: remoteDoc.updated_by_uid,
            last_synced_by_label: sanitizeSyncActorLabel(remoteDoc.updated_by_label),
          },
          {
            expected_local_revision: local.meta.revision,
            save_pre_import_backup: false,
            now,
          },
        );
        if (this.isSessionStale(epoch)) {
          return ok(undefined);
        }

        if (!applyRes.ok) {
          if (applyRes.error.code === "REVISION_CONFLICT") {
            this.resyncRequested = true;
            return ok(undefined);
          }
          const syncErr = mapStorageErrorToSyncError(applyRes.error);
          this.setState({ status: "error", last_error: syncErr });
          return err(syncErr);
        }

        const pulledSize = classifyCloudSyncPayloadSize(
          canonicalStringify(validatedRemote.payload),
          this.cloudSizeThresholds,
        );
        this.onStorageMutated?.("remote_sync");
        this.offlinePendingFlag = false;
        this.conflictBaseWatermark = null;
        this.resetRetryBackoff();

        this.setState({
          status: "synced",
          watermark: applyRes.value.watermark,
          conflict: null,
          conflict_dismissed: false,
          last_error: null,
          payload_size_status: pulledSize.status,
          payload_byte_size: pulledSize.byte_size,
        });
        return ok(undefined);
      }

      case "push_local": {
        if (this.isPushPaused?.() === true) {
          this.setState({
            status: "offline_pending",
            last_error: null,
          });
          return ok(undefined);
        }

        if (local.size.status === "too_large") {
          const sizeErr: SyncError = {
            code: "PAYLOAD_TOO_LARGE_FOR_SYNC",
            message: `Household plan size (${local.size.byte_size} bytes) exceeds the Cloud Sync limit (${local.size.max_bytes} bytes).`,
            byte_size: local.size.byte_size,
            max_bytes: local.size.max_bytes,
          };
          this.setState({
            status: "error",
            last_error: sizeErr,
            payload_size_status: "too_large",
            payload_byte_size: local.size.byte_size,
          });
          return err(sizeErr);
        }

        if (local.snapshot === null || local.canonical_json === null || local.checksum === null) {
          // Never push an empty wipe to Cloud.
          this.setState({
            status: "offline_pending",
            last_error: null,
          });
          return ok(undefined);
        }

        const now = this.clock();
        const actorLabel = sanitizeSyncActorLabel(user.display_name ?? user.email);
        this.activePushChecksum = local.checksum;
        this.setState({
          status: "syncing",
          activity_phase: "uploading_household",
        });
        let pushRes: Result<
          { readonly remote_revision: number; readonly updated_at: IsoTimestamp },
          SyncError
        >;
        try {
          pushRes = await this.withTimeout(
            this.syncAdapter.pushRemoteState({
              household_id: activeHousehold.household_id,
              expected_remote_revision: decision.expected_remote_revision,
              snapshot: stripEnvelopeMedia(local.snapshot),
              payload_json: local.canonical_json,
              payload_checksum: local.checksum,
              updated_at: now,
              updated_by_uid: user.uid,
              updated_by_label: actorLabel,
            }),
          );
        } finally {
          this.activePushChecksum = null;
        }
        if (this.isSessionStale(epoch)) {
          return ok(undefined);
        }

        if (!pushRes.ok) {
          if (pushRes.error.code === "REMOTE_CONFLICT") {
            return this.handleRemoteConflictReentry(
              activeHousehold,
              user,
              pushRes.error,
              false,
              epoch,
            );
          }
          this.handleRemoteFailure(pushRes.error);
          return err(pushRes.error);
        }

        const nextWatermark: SyncWatermark = {
          household_id: activeHousehold.household_id,
          household_name: activeHousehold.name,
          base_sync_revision: pushRes.value.remote_revision,
          synced_local_revision: local.meta.revision,
          synced_payload_checksum: local.checksum,
          last_synced_at: pushRes.value.updated_at,
          last_synced_by_uid: user.uid,
          last_synced_by_label: actorLabel,
        };

        const wmRes = await this.persistWatermarkAfterPush(
          nextWatermark,
          local.meta.revision,
          epoch,
        );
        if (this.isSessionStale(epoch)) {
          return ok(undefined);
        }
        if (!wmRes.ok) {
          return err(wmRes.error);
        }

        const nextQueuedSeq = this.offlinePendingFlag
          ? this.state.queued_sync_completed_seq + 1
          : this.state.queued_sync_completed_seq;
        this.offlinePendingFlag = false;
        this.conflictBaseWatermark = null;
        this.resetRetryBackoff();

        this.setState({
          status: wmRes.value.localEditedDuringPush ? "offline_pending" : "synced",
          watermark: nextWatermark,
          conflict: null,
          conflict_dismissed: false,
          last_error: null,
          queued_sync_completed_seq: nextQueuedSeq,
        });
        return ok(undefined);
      }

      case "prompt_initial_link": {
        const conflict = this.buildConflictState(
          activeHousehold,
          local,
          remoteDoc,
          validatedRemote,
          decision,
        );
        this.setConflictState("initial_link", conflict, local.watermark, null);
        return ok(undefined);
      }

      case "conflict": {
        const conflict = this.buildConflictState(
          activeHousehold,
          local,
          remoteDoc,
          validatedRemote,
          decision,
        );
        this.setConflictState("conflict", conflict, local.watermark, null);
        return ok(undefined);
      }
    }
  }

  private async applyFastForwardWatermark(
    activeHousehold: HouseholdAccess,
    user: SyncUser,
    local: LocalReadState,
    remoteDoc: RemoteHouseholdDocument,
    targetRemoteRevision: number,
    clearUnmodifiedDemo: boolean,
    epoch: number,
  ): Promise<Result<void, SyncError>> {
    if (this.isSessionStale(epoch)) {
      return ok(undefined);
    }

    let currentMeta = local.meta;
    let currentChecksum = local.checksum;

    if (clearUnmodifiedDemo) {
      const clearRes = await this.storage.clear({ expected_revision: local.meta.revision });
      if (this.isSessionStale(epoch)) {
        return ok(undefined);
      }
      if (!clearRes.ok) {
        if (clearRes.error.code === "REVISION_CONFLICT") {
          this.resyncRequested = true;
          return ok(undefined);
        }
        const syncErr = mapStorageErrorToSyncError(clearRes.error);
        this.setState({ status: "error", last_error: syncErr });
        return err(syncErr);
      }
      this.onStorageMutated?.("demo_cleared");

      const metaAfterClear = await this.storage.getMetadata();
      if (this.isSessionStale(epoch)) {
        return ok(undefined);
      }
      if (!metaAfterClear.ok) {
        const syncErr = mapStorageErrorToSyncError(metaAfterClear.error);
        this.setState({ status: "error", last_error: syncErr });
        return err(syncErr);
      }
      currentMeta = metaAfterClear.value;
      currentChecksum = null;
    }

    const nextWatermark: SyncWatermark = {
      household_id: activeHousehold.household_id,
      household_name: activeHousehold.name,
      base_sync_revision: targetRemoteRevision,
      synced_local_revision: currentMeta.revision,
      synced_payload_checksum: currentChecksum,
      last_synced_at: this.clock(),
      last_synced_by_uid: remoteDoc.exists ? remoteDoc.updated_by_uid : user.uid,
      last_synced_by_label: remoteDoc.exists
        ? sanitizeSyncActorLabel(remoteDoc.updated_by_label)
        : sanitizeSyncActorLabel(user.display_name ?? user.email),
    };

    const wmUpdateRes = await this.storage.updateSyncWatermark(nextWatermark, {
      expected_local_revision: currentMeta.revision,
    });
    if (this.isSessionStale(epoch)) {
      return ok(undefined);
    }
    if (!wmUpdateRes.ok) {
      if (wmUpdateRes.error.code === "REVISION_CONFLICT") {
        this.resyncRequested = true;
        return ok(undefined);
      }
      const syncErr = mapStorageErrorToSyncError(wmUpdateRes.error);
      this.setState({ status: "error", last_error: syncErr });
      return err(syncErr);
    }

    this.onStorageMutated?.("sync_watermark_updated");
    this.offlinePendingFlag = false;
    this.conflictBaseWatermark = null;
    this.resetRetryBackoff();

    this.setState({
      status: "synced",
      watermark: nextWatermark,
      conflict: null,
      conflict_dismissed: false,
      last_error: null,
      ...(clearUnmodifiedDemo ? { payload_size_status: "ok", payload_byte_size: 0 } : {}),
    });

    return ok(undefined);
  }

  private async persistWatermarkAfterPush(
    nextWatermark: SyncWatermark,
    pushedLocalRevision: number,
    epoch: number,
  ): Promise<Result<{ readonly localEditedDuringPush: boolean }, SyncError>> {
    if (this.isSessionStale(epoch)) {
      return ok({ localEditedDuringPush: false });
    }

    let localEditedDuringPush = false;
    const wmRes = await this.storage.updateSyncWatermark(nextWatermark, {
      expected_local_revision: pushedLocalRevision,
    });
    if (this.isSessionStale(epoch)) {
      return ok({ localEditedDuringPush: false });
    }

    if (!wmRes.ok) {
      if (wmRes.error.code === "REVISION_CONFLICT") {
        // Local changed while push was in flight; persist base_sync_revision without revision guard
        // and queue a follow-up sync for the newer local edit.
        const fallbackRes = await this.storage.updateSyncWatermark(nextWatermark);
        if (this.isSessionStale(epoch)) {
          return ok({ localEditedDuringPush: false });
        }
        if (!fallbackRes.ok) {
          const syncErr = mapStorageErrorToSyncError(fallbackRes.error);
          this.setState({ status: "error", last_error: syncErr });
          return err(syncErr);
        }
        this.resyncRequested = true;
        localEditedDuringPush = true;
      } else {
        const syncErr = mapStorageErrorToSyncError(wmRes.error);
        this.setState({ status: "error", last_error: syncErr });
        return err(syncErr);
      }
    }

    this.onStorageMutated?.("sync_watermark_updated");
    return ok({ localEditedDuringPush });
  }

  private async refreshConflictState(
    activeHousehold: HouseholdAccess,
    user: SyncUser,
    epoch: number,
  ): Promise<Result<ConflictRefreshOutcome, SyncError>> {
    const localRes = await this.readLocalState();
    if (this.isSessionStale(epoch)) {
      return ok({ kind: "already_resolved" });
    }
    if (!localRes.ok) {
      this.setState({ status: "error", last_error: localRes.error });
      return err(localRes.error);
    }
    const local = localRes.value;

    this.setState({
      payload_size_status: local.size.status,
      payload_byte_size: local.size.byte_size,
    });

    const pullRes = await this.withTimeout(
      this.syncAdapter.pullRemoteState(activeHousehold.household_id),
    );
    if (this.isSessionStale(epoch)) {
      return ok({ kind: "already_resolved" });
    }
    if (!pullRes.ok) {
      this.setState({ last_error: pullRes.error });
      return err(pullRes.error);
    }

    const remoteDoc = pullRes.value;
    let validatedRemote: SnapshotEnvelope<CasaOpsGraph> | null = null;
    let remoteChecksum: string | null = null;

    if (remoteDoc.exists) {
      if (
        remoteDoc.schema_version !== null &&
        Number.isSafeInteger(remoteDoc.schema_version) &&
        remoteDoc.schema_version > this.schemaVersion
      ) {
        return ok({
          kind: "remote_schema_too_new",
          remoteDoc,
          local,
        });
      }

      const validatedRes = this.validateAndMigrateRemoteDocument(remoteDoc);
      if (!validatedRes.ok) {
        this.setState({ status: "error", last_error: validatedRes.error });
        return err(validatedRes.error);
      }
      validatedRemote = validatedRes.value;
      remoteChecksum =
        remoteDoc.schema_version === this.schemaVersion && remoteDoc.payload_checksum !== null
          ? remoteDoc.payload_checksum
          : await sha256Hex(canonicalStringify(validatedRemote.payload));
      if (this.isSessionStale(epoch)) {
        return ok({ kind: "already_resolved" });
      }
    }

    const decision = evaluateSyncAction({
      household_id: activeHousehold.household_id,
      watermark: local.watermark,
      local: {
        has_data: local.has_data,
        is_unmodified_demo: local.is_unmodified_demo,
        local_revision: local.meta.revision,
        payload_checksum: local.checksum,
      },
      remote: {
        exists: remoteDoc.exists,
        remote_revision: remoteDoc.remote_revision,
        payload_checksum: remoteChecksum,
      },
    });

    if (decision.action === "noop") {
      this.offlinePendingFlag = false;
      this.conflictBaseWatermark = null;
      this.resetRetryBackoff();
      this.setState({
        status: "synced",
        watermark: local.watermark,
        conflict: null,
        conflict_dismissed: false,
        last_error: null,
      });
      return ok({ kind: "already_resolved" });
    }

    if (decision.action === "fast_forward_watermark") {
      const ffRes = await this.applyFastForwardWatermark(
        activeHousehold,
        user,
        local,
        remoteDoc,
        decision.target_remote_revision,
        decision.clear_unmodified_demo === true,
        epoch,
      );
      if (!ffRes.ok) {
        return err(ffRes.error);
      }
      return ok({ kind: "already_resolved" });
    }

    const conflict =
      decision.action === "conflict" || decision.action === "prompt_initial_link"
        ? this.buildConflictState(activeHousehold, local, remoteDoc, validatedRemote, decision)
        : null;

    return ok({
      kind: "active_conflict",
      local,
      remoteDoc,
      validatedRemote,
      decision,
      conflict,
    });
  }

  private buildConflictState(
    activeHousehold: HouseholdAccess,
    local: LocalReadState,
    remoteDoc: RemoteHouseholdDocument,
    validatedRemote: SnapshotEnvelope<CasaOpsGraph> | null,
    decision: Extract<SyncDecision, { readonly action: "conflict" | "prompt_initial_link" }>,
  ): SyncConflictState | null {
    if (local.snapshot === null) {
      return null;
    }

    const localSide: SyncComparisonSide = {
      label: "This Device",
      summary: summarizeCasaOpsGraph(local.snapshot.payload),
      last_modified_at: local.meta.last_modified_at ?? local.snapshot.exported_at,
      updated_by_label: null,
      revision: local.meta.revision,
      schema_version: local.snapshot.schema_version,
      snapshot: local.snapshot,
    };

    const kind: SyncConflictState["kind"] =
      decision.action === "conflict"
        ? "concurrent_conflict"
        : decision.reason === "both_have_data"
          ? "initial_link_both"
          : decision.reason === "remote_reset_upload"
            ? "remote_reset_upload"
            : "initial_link_upload";

    const includeRemote =
      remoteDoc.exists &&
      validatedRemote !== null &&
      (kind === "concurrent_conflict" || kind === "initial_link_both");

    const remoteSide: SyncComparisonSide | null = includeRemote
      ? {
          label: "Cloud Household",
          summary: summarizeCasaOpsGraph(validatedRemote.payload),
          last_modified_at: remoteDoc.updated_at ?? validatedRemote.exported_at,
          updated_by_label: sanitizeSyncActorLabel(remoteDoc.updated_by_label),
          revision: remoteDoc.remote_revision,
          schema_version: remoteDoc.schema_version ?? validatedRemote.schema_version,
          snapshot: validatedRemote,
        }
      : null;

    const diff =
      remoteSide !== null
        ? computeGraphDiffSummary(local.snapshot.payload, remoteSide.snapshot.payload)
        : null;

    return {
      kind,
      household_id: activeHousehold.household_id,
      household_name: activeHousehold.name,
      local: localSide,
      remote: remoteSide,
      diff,
      local_exceeds_cloud_limit: local.size.status === "too_large",
      remote_schema_unsupported: false,
    };
  }

  private async readLocalState(): Promise<Result<LocalReadState, SyncError>> {
    const [loadRes, wmRes] = await Promise.all([
      this.storage.load(),
      this.storage.getSyncWatermark(),
    ]);

    if (!loadRes.ok) {
      return err(mapStorageErrorToSyncError(loadRes.error));
    }
    if (!wmRes.ok) {
      return err(mapStorageErrorToSyncError(wmRes.error));
    }

    const rawSnapshot = loadRes.value.snapshot;
    const snapshot = rawSnapshot !== null ? stripEnvelopeMedia(rawSnapshot) : null;
    const meta = loadRes.value.meta;
    const watermark = wmRes.value;
    const isUnmodifiedDemo = snapshot !== null && this.getIsUnmodifiedDemo?.() === true;
    const hasData = snapshot !== null && !isUnmodifiedDemo;

    if (snapshot === null) {
      return ok({
        snapshot: null,
        meta,
        watermark,
        is_unmodified_demo: false,
        has_data: false,
        canonical_json: null,
        checksum: null,
        size: { status: "ok", byte_size: 0 },
      });
    }

    const canonicalJson = canonicalStringify(snapshot.payload);
    const size = classifyCloudSyncPayloadSize(canonicalJson, this.cloudSizeThresholds);
    const checksum = meta.payload_checksum ?? (await sha256Hex(canonicalJson));

    return ok({
      snapshot,
      meta,
      watermark,
      is_unmodified_demo: isUnmodifiedDemo,
      has_data: hasData,
      canonical_json: canonicalJson,
      checksum,
      size,
    });
  }

  private buildUnsupportedSchemaError(remoteDoc: RemoteHouseholdDocument): SyncError {
    return {
      code: "UNSUPPORTED_REMOTE_SCHEMA",
      message: `Cloud household uses schema version v${String(remoteDoc.schema_version)}, which is newer than this version of CasaOps (v${this.schemaVersion}). Update CasaOps before syncing.`,
      found_version: remoteDoc.schema_version ?? undefined,
      supported_version: this.schemaVersion,
    };
  }

  private validateAndMigrateRemoteDocument(
    remoteDoc: RemoteHouseholdDocument,
  ): Result<SnapshotEnvelope<CasaOpsGraph>, SyncError> {
    if (
      remoteDoc.schema_version === null ||
      !Number.isSafeInteger(remoteDoc.schema_version) ||
      remoteDoc.schema_version < 1
    ) {
      return err({
        code: "INVALID_REMOTE_SNAPSHOT",
        message: "Remote snapshot has an invalid schema_version.",
      });
    }

    if (remoteDoc.schema_version > this.schemaVersion) {
      return err(this.buildUnsupportedSchemaError(remoteDoc));
    }

    const exportedAtSource = remoteDoc.exported_at ?? remoteDoc.updated_at;
    if (exportedAtSource === null) {
      return err({
        code: "INVALID_REMOTE_SNAPSHOT",
        message: "Remote snapshot is missing an exported_at timestamp.",
      });
    }
    const exportedAtRes = validateIsoTimestamp(exportedAtSource);
    if (!exportedAtRes.ok) {
      return err({
        code: "INVALID_REMOTE_SNAPSHOT",
        message: `Remote snapshot timestamp is invalid: ${exportedAtRes.error.message}`,
      });
    }

    let envelope: SnapshotEnvelope<unknown> = {
      schema_version: remoteDoc.schema_version,
      exported_at: exportedAtRes.value,
      payload: remoteDoc.raw_payload,
    };

    if (remoteDoc.schema_version < this.schemaVersion) {
      const migrated = migrateSnapshotEnvelope(envelope, this.migrations, this.schemaVersion);
      if (!migrated.ok) {
        return err({
          code: "INVALID_REMOTE_SNAPSHOT",
          message: migrated.error.message,
          found_version: remoteDoc.schema_version,
          supported_version: this.schemaVersion,
        });
      }
      envelope = migrated.value.envelope;
    }

    const validated = validateGraph(envelope.payload);
    if (!validated.ok) {
      return err({
        code: "INVALID_REMOTE_SNAPSHOT",
        message: validated.error[0]?.message ?? "Remote snapshot failed graph validation.",
      });
    }

    return ok({
      schema_version: envelope.schema_version,
      exported_at: envelope.exported_at,
      payload: validated.value,
    });
  }

  private handleRemoteFailure(error: SyncError): void {
    if (isRetryableSyncError(error)) {
      this.offlinePendingFlag = true;
      this.setState({
        status: "offline_pending",
        activity_phase: "idle",
        is_initial_pull_loading: false,
        last_error: error,
      });
      this.scheduleRetryBackoff();
      return;
    }

    this.setState({
      status: "error",
      activity_phase: "idle",
      is_initial_pull_loading: false,
      last_error: error,
    });
  }

  private scheduleRetryBackoff(): void {
    if (this.disposed) {
      return;
    }
    this.clearRetryTimer();
    const index = Math.min(this.retryAttempt, this.retryBackoffMs.length - 1);
    const delayMs = this.retryBackoffMs[index] ?? DEFAULT_RETRY_BACKOFF_MS[0] ?? 5_000;
    this.retryAttempt += 1;

    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.disposed || this.state.status !== "offline_pending") {
        return;
      }
      this.triggerRecoveryRetry();
    }, delayMs);
  }

  private resetRetryBackoff(): void {
    this.retryAttempt = 0;
    this.clearRetryTimer();
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private withTimeout<T>(
    promise: Promise<Result<T, SyncError>>,
    timeoutMs: number = this.requestTimeoutMs,
    cancelToken?: CancelToken,
  ): Promise<Result<T, SyncError>> {
    const effectiveTimeoutMs = Math.max(1, timeoutMs);
    if (cancelToken?.aborted === true) {
      return Promise.resolve(
        err({
          code: "TIMEOUT",
          message: "Cloud Sync request was superseded.",
        }),
      );
    }

    return new Promise<Result<T, SyncError>>((resolve) => {
      let settled = false;
      let removeCancelListener: (() => void) | null = null;

      const cleanup = (): void => {
        clearTimeout(timer);
        if (removeCancelListener !== null) {
          removeCancelListener();
          removeCancelListener = null;
        }
      };

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanup();
          resolve(
            err({
              code: "TIMEOUT",
              message: `Cloud Sync request timed out after ${effectiveTimeoutMs} ms.`,
            }),
          );
        }
      }, effectiveTimeoutMs);

      if (cancelToken !== undefined) {
        const onAbort = (): void => {
          if (!settled) {
            settled = true;
            cleanup();
            resolve(
              err({
                code: "TIMEOUT",
                message: "Cloud Sync request was superseded.",
              }),
            );
          }
        };
        cancelToken.listeners.add(onAbort);
        removeCancelListener = () => {
          cancelToken.listeners.delete(onAbort);
        };
      }

      promise
        .then((result) => {
          if (!settled) {
            settled = true;
            cleanup();
            resolve(result);
          }
        })
        .catch((cause: unknown) => {
          if (!settled) {
            settled = true;
            cleanup();
            resolve(
              err({
                code: "NETWORK_ERROR",
                message:
                  cause instanceof Error && cause.message.trim().length > 0
                    ? cause.message
                    : "Unexpected Cloud Sync network failure.",
              }),
            );
          }
        });
    });
  }
}

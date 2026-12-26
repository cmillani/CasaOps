import { err, ok, type Result } from "../domain/result";
import {
  classifyCloudSyncPayloadSize,
  type SyncError,
  sanitizeSyncActorLabel,
} from "../domain/syncState";
import type { CasaOpsGraph, IsoTimestamp } from "../domain/types";
import type {
  HouseholdAccess,
  PushRemoteInput,
  PushRemoteResult,
  RemoteChangeNotification,
  RemoteHouseholdDocument,
  SyncAdapter,
  SyncUser,
} from "./syncAdapter";

export interface FakeSyncHouseholdSeed {
  readonly household_id: string;
  readonly name: string;
  readonly member_uids: readonly string[];
  readonly document?: RemoteHouseholdDocument | null;
}

interface InternalHouseholdRecord {
  readonly household_id: string;
  readonly name: string;
  readonly member_uids: readonly string[];
  document: RemoteHouseholdDocument | null;
}

type ErrorTarget = "list" | "pull" | "push" | "all";

const NOT_CONFIGURED_ERROR: SyncError = {
  code: "NOT_CONFIGURED",
  message: "Cloud Sync is not configured.",
};

const DEFAULT_FAKE_USER: SyncUser = {
  uid: "uid_member_1",
  display_name: "Alex",
  email: "alex@example.test",
};

function cloneDocument(doc: RemoteHouseholdDocument): RemoteHouseholdDocument {
  return {
    ...doc,
    raw_payload: doc.raw_payload !== null ? structuredClone(doc.raw_payload) : null,
  };
}

function createMissingRemoteDocument(householdId: string): RemoteHouseholdDocument {
  return {
    household_id: householdId,
    exists: false,
    remote_revision: 0,
    schema_version: null,
    exported_at: null,
    payload_checksum: null,
    raw_payload: null,
    updated_at: null,
    updated_by_uid: null,
    updated_by_label: null,
  };
}

export class FakeSyncAdapter implements SyncAdapter<CasaOpsGraph> {
  readonly provider_id = "fake" as const;

  private readonly configured: boolean;
  private readonly clock: () => IsoTimestamp;
  private currentUser: SyncUser | null;
  private nextSignInOutcome: Result<SyncUser, SyncError> | null = null;
  private networkDelayMs = 0;
  private readonly nextErrors = new Map<ErrorTarget, SyncError>();
  private readonly households = new Map<string, InternalHouseholdRecord>();
  private readonly authListeners = new Set<(user: SyncUser | null) => void>();
  private readonly remoteListeners = new Map<
    string,
    Set<(event: RemoteChangeNotification) => void>
  >();

  constructor(options?: {
    readonly configured?: boolean;
    readonly initialUser?: SyncUser | null;
    readonly households?: readonly FakeSyncHouseholdSeed[];
    readonly clock?: () => IsoTimestamp;
  }) {
    this.configured = options?.configured ?? true;
    this.currentUser = options?.initialUser ?? null;
    this.clock = options?.clock ?? (() => new Date().toISOString());

    for (const seed of options?.households ?? []) {
      this.setHousehold(seed);
    }
  }

  isConfigured(): boolean {
    return this.configured;
  }

  setSignedInUser(user: SyncUser | null): void {
    this.currentUser = user;
    this.notifyAuthListeners();
  }

  setNextSignInOutcome(outcome: Result<SyncUser, SyncError> | null): void {
    this.nextSignInOutcome = outcome;
  }

  setNetworkDelayMs(ms: number): void {
    this.networkDelayMs = Math.max(0, ms);
  }

  setNextError(method: ErrorTarget, error: SyncError | null): void {
    if (error === null) {
      if (method === "all") {
        this.nextErrors.clear();
      } else {
        this.nextErrors.delete(method);
      }
      return;
    }
    this.nextErrors.set(method, error);
  }

  setHousehold(seed: FakeSyncHouseholdSeed): void {
    this.households.set(seed.household_id, {
      household_id: seed.household_id,
      name: seed.name,
      member_uids: [...seed.member_uids],
      document: seed.document ? cloneDocument(seed.document) : null,
    });
  }

  deleteRemoteDocument(householdId: string): void {
    const record = this.households.get(householdId);
    if (record !== undefined) {
      record.document = null;
    }
    this.notifyRemoteListeners(householdId, { type: "REMOTE_DELETED" });
  }

  setRemoteDocument(householdId: string, doc: RemoteHouseholdDocument): void {
    let record = this.households.get(householdId);
    if (record === undefined) {
      record = {
        household_id: householdId,
        name: householdId,
        member_uids: this.currentUser !== null ? [this.currentUser.uid] : [],
        document: null,
      };
      this.households.set(householdId, record);
    }
    record.document = doc.exists ? cloneDocument(doc) : null;
    if (doc.exists) {
      this.notifyRemoteListeners(householdId, {
        type: "REMOTE_UPDATED",
        remote_revision: doc.remote_revision,
        payload_checksum: doc.payload_checksum,
      });
    } else {
      this.notifyRemoteListeners(householdId, { type: "REMOTE_DELETED" });
    }
  }

  getRemoteDocument(householdId: string): RemoteHouseholdDocument | null {
    const doc = this.households.get(householdId)?.document ?? null;
    return doc !== null ? cloneDocument(doc) : null;
  }

  emitSubscriptionError(householdId: string, error: SyncError): void {
    this.notifyRemoteListeners(householdId, {
      type: "SUBSCRIPTION_ERROR",
      error,
    });
  }

  subscribeAuth(listener: (user: SyncUser | null) => void): () => void {
    if (!this.configured) {
      return () => {};
    }
    this.authListeners.add(listener);
    listener(this.currentUser);
    return () => {
      this.authListeners.delete(listener);
    };
  }

  async signIn(): Promise<Result<SyncUser, SyncError>> {
    if (!this.configured) {
      return err(NOT_CONFIGURED_ERROR);
    }
    await this.maybeDelay();

    if (this.nextSignInOutcome !== null) {
      const outcome = this.nextSignInOutcome;
      this.nextSignInOutcome = null;
      if (outcome.ok) {
        this.currentUser = outcome.value;
        this.notifyAuthListeners();
      }
      return outcome;
    }

    const user = this.currentUser ?? DEFAULT_FAKE_USER;
    this.currentUser = user;
    this.notifyAuthListeners();
    return ok(user);
  }

  async signOut(): Promise<Result<void, SyncError>> {
    if (!this.configured) {
      return err(NOT_CONFIGURED_ERROR);
    }
    await this.maybeDelay();
    this.currentUser = null;
    this.notifyAuthListeners();
    return ok(undefined);
  }

  async listAuthorizedHouseholds(
    uid: string,
  ): Promise<Result<readonly HouseholdAccess[], SyncError>> {
    if (!this.configured) {
      return err(NOT_CONFIGURED_ERROR);
    }
    await this.maybeDelay();

    const injected = this.consumeError("list");
    if (injected !== null) {
      return err(injected);
    }

    if (this.currentUser === null || this.currentUser.uid !== uid) {
      return err({
        code: "PERMISSION_DENIED",
        message: "Account is not authorized to list households for this UID.",
      });
    }

    const accessible: HouseholdAccess[] = [];
    for (const household of this.households.values()) {
      if (household.member_uids.includes(uid)) {
        accessible.push({
          household_id: household.household_id,
          name: household.name,
          member_count: household.member_uids.length,
        });
      }
    }

    return ok(accessible);
  }

  async pullRemoteState(householdId: string): Promise<Result<RemoteHouseholdDocument, SyncError>> {
    if (!this.configured) {
      return err(NOT_CONFIGURED_ERROR);
    }
    await this.maybeDelay();

    const injected = this.consumeError("pull");
    if (injected !== null) {
      return err(injected);
    }

    const household = this.households.get(householdId);
    if (
      this.currentUser === null ||
      household === undefined ||
      !household.member_uids.includes(this.currentUser.uid)
    ) {
      return err({
        code: "PERMISSION_DENIED",
        message: "You do not have permission to read this household.",
      });
    }

    if (household.document === null || !household.document.exists) {
      return ok(createMissingRemoteDocument(householdId));
    }

    return ok(cloneDocument(household.document));
  }

  async pushRemoteState(
    input: PushRemoteInput<CasaOpsGraph>,
  ): Promise<Result<PushRemoteResult, SyncError>> {
    if (!this.configured) {
      return err(NOT_CONFIGURED_ERROR);
    }
    await this.maybeDelay();

    const injected = this.consumeError("push");
    if (injected !== null) {
      return err(injected);
    }

    const household = this.households.get(input.household_id);
    if (
      this.currentUser === null ||
      input.updated_by_uid !== this.currentUser.uid ||
      household === undefined ||
      !household.member_uids.includes(this.currentUser.uid)
    ) {
      return err({
        code: "PERMISSION_DENIED",
        message: "You do not have permission to update this household.",
      });
    }

    const sizeCheck = classifyCloudSyncPayloadSize(input.payload_json);
    if (sizeCheck.status === "too_large") {
      return err({
        code: "PAYLOAD_TOO_LARGE_FOR_SYNC",
        message: `Payload size (${sizeCheck.byte_size} bytes) exceeds Cloud Sync limit (${sizeCheck.max_bytes} bytes).`,
        byte_size: sizeCheck.byte_size,
        max_bytes: sizeCheck.max_bytes,
      });
    }

    const existing = household.document?.exists ? household.document : null;
    const existingRevision = existing?.remote_revision ?? 0;

    if (input.expected_remote_revision === 0) {
      if (existing !== null) {
        return err({
          code: "REMOTE_CONFLICT",
          message: "Remote household already has data.",
          remote_revision: existingRevision,
          expected_remote_revision: 0,
        });
      }
    } else if (
      Number.isSafeInteger(input.expected_remote_revision) &&
      input.expected_remote_revision >= 1
    ) {
      if (existing === null || existingRevision !== input.expected_remote_revision) {
        return err({
          code: "REMOTE_CONFLICT",
          message: "Remote household was updated by another device.",
          remote_revision: existingRevision,
          expected_remote_revision: input.expected_remote_revision,
        });
      }
    } else {
      return err({
        code: "REMOTE_CONFLICT",
        message: "Invalid expected remote revision.",
        remote_revision: existingRevision,
        expected_remote_revision: input.expected_remote_revision,
      });
    }

    if (
      existing !== null &&
      existing.schema_version !== null &&
      input.snapshot.schema_version < existing.schema_version
    ) {
      return err({
        code: "SCHEMA_DOWNGRADE_BLOCKED",
        message: "Cannot overwrite newer remote schema version with an older client schema.",
        found_version: existing.schema_version,
        supported_version: input.snapshot.schema_version,
      });
    }

    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(input.payload_json);
    } catch {
      return err({
        code: "INVALID_REMOTE_SNAPSHOT",
        message: "Snapshot payload_json must be valid JSON.",
      });
    }

    const nextRevision = input.expected_remote_revision + 1;
    const updatedAt = input.updated_at || this.clock();
    const sanitizedLabel = sanitizeSyncActorLabel(input.updated_by_label);

    const nextDoc: RemoteHouseholdDocument = {
      household_id: input.household_id,
      exists: true,
      remote_revision: nextRevision,
      schema_version: input.snapshot.schema_version,
      exported_at: input.snapshot.exported_at,
      payload_checksum: input.payload_checksum,
      raw_payload: parsedPayload,
      updated_at: updatedAt,
      updated_by_uid: input.updated_by_uid,
      updated_by_label: sanitizedLabel,
    };

    household.document = nextDoc;
    this.notifyRemoteListeners(input.household_id, {
      type: "REMOTE_UPDATED",
      remote_revision: nextRevision,
      payload_checksum: input.payload_checksum,
    });

    return ok({
      remote_revision: nextRevision,
      updated_at: updatedAt,
    });
  }

  subscribeRemoteState(
    householdId: string,
    listener: (event: RemoteChangeNotification) => void,
  ): () => void {
    if (!this.configured) {
      return () => {};
    }
    let listeners = this.remoteListeners.get(householdId);
    if (listeners === undefined) {
      listeners = new Set();
      this.remoteListeners.set(householdId, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners?.delete(listener);
    };
  }

  dispose(): void {
    this.authListeners.clear();
    this.remoteListeners.clear();
  }

  private async maybeDelay(): Promise<void> {
    if (this.networkDelayMs <= 0) {
      return;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, this.networkDelayMs);
    });
  }

  private consumeError(method: "list" | "pull" | "push"): SyncError | null {
    const specific = this.nextErrors.get(method);
    if (specific !== undefined) {
      this.nextErrors.delete(method);
      return specific;
    }
    const wildcard = this.nextErrors.get("all");
    if (wildcard !== undefined) {
      this.nextErrors.delete("all");
      return wildcard;
    }
    return null;
  }

  private notifyAuthListeners(): void {
    for (const listener of this.authListeners) {
      listener(this.currentUser);
    }
  }

  private notifyRemoteListeners(householdId: string, event: RemoteChangeNotification): void {
    const listeners = this.remoteListeners.get(householdId);
    if (listeners === undefined) {
      return;
    }
    for (const listener of listeners) {
      listener(event);
    }
  }
}

import type { Result } from "../domain/result";
import type { SnapshotEnvelope } from "../domain/snapshot";
import type {
  CloudSyncSizeStatus,
  GraphDiffSummary,
  SyncError,
  SyncStatus,
  SyncWatermark,
} from "../domain/syncState";
import type { CasaOpsGraph, IsoTimestamp } from "../domain/types";
import type { CasaOpsPayloadSummary } from "./casaOpsStorage";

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
  readonly remote_revision: number;
  readonly schema_version: number | null;
  readonly exported_at: IsoTimestamp | null;
  readonly payload_checksum: string | null;
  readonly raw_payload: unknown;
  readonly updated_at: IsoTimestamp | null;
  readonly updated_by_uid: string | null;
  readonly updated_by_label: string | null;
}

export interface PushRemoteInput<TPayload = CasaOpsGraph> {
  readonly household_id: string;
  readonly expected_remote_revision: number;
  readonly snapshot: SnapshotEnvelope<TPayload>;
  readonly payload_json: string;
  readonly payload_checksum: string;
  readonly updated_at: IsoTimestamp;
  readonly updated_by_uid: string;
  readonly updated_by_label: string;
}

export interface PushRemoteResult {
  readonly remote_revision: number;
  readonly updated_at: IsoTimestamp;
}

export type RemoteChangeNotification =
  | {
      readonly type: "REMOTE_UPDATED";
      readonly remote_revision: number;
      readonly payload_checksum: string | null;
    }
  | { readonly type: "REMOTE_DELETED" }
  | { readonly type: "SUBSCRIPTION_ERROR"; readonly error: SyncError };

export interface SyncAdapter<TPayload = CasaOpsGraph> {
  readonly provider_id: string;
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

export interface SyncComparisonSide {
  readonly label: string;
  readonly summary: CasaOpsPayloadSummary;
  readonly last_modified_at: IsoTimestamp | null;
  readonly updated_by_label: string | null;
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
  readonly remote: SyncComparisonSide | null;
  readonly diff: GraphDiffSummary | null;
  readonly local_exceeds_cloud_limit: boolean;
  readonly remote_schema_unsupported: boolean;
}

export type SyncActivityPhase =
  | "idle"
  | "signing_in"
  | "checking_access"
  | "pulling_household"
  | "applying_local"
  | "uploading_household";

export interface SyncStateSnapshot {
  readonly status: SyncStatus;
  readonly user: SyncUser | null;
  readonly active_household: HouseholdAccess | null;
  readonly available_households: readonly HouseholdAccess[];
  readonly watermark: SyncWatermark | null;
  readonly conflict: SyncConflictState | null;
  readonly conflict_dismissed: boolean;
  readonly is_initial_pull_loading: boolean;
  readonly payload_size_status: CloudSyncSizeStatus;
  readonly payload_byte_size: number;
  readonly queued_sync_completed_seq: number;
  readonly last_error: SyncError | null;
  readonly is_online: boolean;
  readonly activity_phase: SyncActivityPhase;
}

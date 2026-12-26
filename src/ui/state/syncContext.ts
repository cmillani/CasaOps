import { createContext, useContext } from "react";
import type { SyncStateSnapshot } from "../../storage/syncAdapter";

export type SyncModalMode = "auto" | "sign_out" | null;

export const DEFAULT_UNCONFIGURED_SYNC_STATE: SyncStateSnapshot = {
  status: "unconfigured",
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
  is_online: true,
};

export interface CasaOpsSyncContextValue {
  readonly sync: SyncStateSnapshot;
  readonly isConfigured: boolean;
  readonly isConnected: boolean;
  readonly isSignedIn: boolean;
  readonly hasUnsyncedLocalChanges: boolean;
  readonly syncModalMode: SyncModalMode;
  readonly isSyncModalOpen: boolean;
  readonly openSyncModal: (mode?: "auto" | "sign_out") => void;
  readonly closeSyncModal: () => void;
  readonly signInSync: () => Promise<boolean>;
  readonly confirmSignOutSync: (options?: {
    readonly eraseLocalDevice?: boolean;
  }) => Promise<boolean>;
  readonly disconnectSyncForLocalAction: () => Promise<boolean>;
  readonly selectSyncHousehold: (householdId: string) => Promise<boolean>;
  readonly checkSyncAccessAgain: () => Promise<boolean>;
  readonly syncNow: () => Promise<boolean>;
  readonly reopenSyncConflict: () => Promise<boolean>;
  readonly decideLaterSyncConflict: () => void;
  readonly resolveSyncWithCloud: () => Promise<boolean>;
  readonly resolveSyncWithLocal: () => Promise<boolean>;
  readonly downloadBothSyncBackups: () => void;
  readonly reloadAppForSync: () => void;
}

const noopSync = (): void => {};
const noopAsyncFalse = async (): Promise<boolean> => false;

export const DEFAULT_UNCONFIGURED_SYNC_CONTEXT: CasaOpsSyncContextValue = {
  sync: DEFAULT_UNCONFIGURED_SYNC_STATE,
  isConfigured: false,
  isConnected: false,
  isSignedIn: false,
  hasUnsyncedLocalChanges: false,
  syncModalMode: null,
  isSyncModalOpen: false,
  openSyncModal: noopSync,
  closeSyncModal: noopSync,
  signInSync: noopAsyncFalse,
  confirmSignOutSync: noopAsyncFalse,
  disconnectSyncForLocalAction: noopAsyncFalse,
  selectSyncHousehold: noopAsyncFalse,
  checkSyncAccessAgain: noopAsyncFalse,
  syncNow: noopAsyncFalse,
  reopenSyncConflict: noopAsyncFalse,
  decideLaterSyncConflict: noopSync,
  resolveSyncWithCloud: noopAsyncFalse,
  resolveSyncWithLocal: noopAsyncFalse,
  downloadBothSyncBackups: noopSync,
  reloadAppForSync: noopSync,
};

export const CasaOpsSyncContext = createContext<CasaOpsSyncContextValue>(
  DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
);

export function useCasaOpsSync(): CasaOpsSyncContextValue {
  return useContext(CasaOpsSyncContext);
}

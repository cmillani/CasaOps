import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CasaOpsGraph } from "../../domain";
import {
  type SyncAdapter,
  SyncCoordinator,
  type SyncCoordinatorOptions,
  type SyncStateSnapshot,
} from "../../storage";
import { type BootStatus, useCasaOpsApp } from "./context";
import {
  CasaOpsSyncContext,
  type CasaOpsSyncContextValue,
  DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
  DEFAULT_UNCONFIGURED_SYNC_STATE,
  type SyncModalMode,
} from "./syncContext";

export interface CasaOpsSyncProviderProps {
  readonly syncAdapter?: SyncAdapter<CasaOpsGraph>;
  readonly coordinatorOptions?: Pick<
    SyncCoordinatorOptions,
    "debounceMs" | "requestTimeoutMs" | "retryBackoffMs" | "cloudSizeThresholds"
  >;
  readonly downloadFile?: (filename: string, content: string) => void;
  readonly children: React.ReactNode;
}

function isRecoveryBootStatus(status: BootStatus): boolean {
  return (
    status === "recovery_corrupt" ||
    status === "recovery_unsupported" ||
    status === "recovery_migration_failed" ||
    status === "recovery_upgrade_blocked" ||
    status === "recovery_timeout"
  );
}

function defaultDownloadJsonFile(filename: string, content: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    return;
  }
  const blob = new Blob([content], { type: "application/json;charset=utf-8" });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(objectUrl);
}

function resolveAutoOpenKey(sync: SyncStateSnapshot): string | null {
  if (sync.status === "access_pending") {
    return "access_pending";
  }
  if (sync.status === "household_select") {
    return "household_select";
  }
  if (
    (sync.status === "initial_link" || sync.status === "conflict") &&
    sync.conflict !== null &&
    !sync.conflict_dismissed
  ) {
    const remoteRev = sync.conflict.remote?.revision ?? 0;
    return `${sync.status}:${sync.conflict.kind}:${remoteRev}:${sync.conflict.local.revision}`;
  }
  return null;
}

export function CasaOpsSyncProvider({
  syncAdapter,
  coordinatorOptions,
  downloadFile,
  children,
}: CasaOpsSyncProviderProps): React.JSX.Element {
  const {
    activeStorage,
    bootStatus,
    unsavedState,
    persistenceMode,
    isUnmodifiedDemo,
    localEditSeq,
    meta,
    clock,
    today,
    reloadFromStorage,
  } = useCasaOpsApp();

  const [sync, setSync] = useState<SyncStateSnapshot>(DEFAULT_UNCONFIGURED_SYNC_STATE);
  const [syncModalMode, setSyncModalMode] = useState<SyncModalMode>(null);

  const coordinatorRef = useRef<SyncCoordinator | null>(null);
  const prevLocalEditSeqRef = useRef<number>(localEditSeq);
  const prevAutoOpenKeyRef = useRef<string | null>(null);

  const bootStatusRef = useRef(bootStatus);
  bootStatusRef.current = bootStatus;
  const unsavedStateRef = useRef(unsavedState);
  unsavedStateRef.current = unsavedState;
  const persistenceModeRef = useRef(persistenceMode);
  persistenceModeRef.current = persistenceMode;
  const isUnmodifiedDemoRef = useRef(isUnmodifiedDemo);
  isUnmodifiedDemoRef.current = isUnmodifiedDemo;
  const clockRef = useRef(clock);
  clockRef.current = clock;
  const todayRef = useRef(today);
  todayRef.current = today;
  const reloadFromStorageRef = useRef(reloadFromStorage);
  reloadFromStorageRef.current = reloadFromStorage;
  const syncRef = useRef(sync);
  syncRef.current = sync;
  const downloadFileRef = useRef(downloadFile ?? defaultDownloadJsonFile);
  downloadFileRef.current = downloadFile ?? defaultDownloadJsonFile;

  const debounceMs = coordinatorOptions?.debounceMs;
  const requestTimeoutMs = coordinatorOptions?.requestTimeoutMs;
  const retryBackoffMs = coordinatorOptions?.retryBackoffMs;
  const warnBytes = coordinatorOptions?.cloudSizeThresholds?.warnBytes;
  const maxBytes = coordinatorOptions?.cloudSizeThresholds?.maxBytes;

  useEffect(() => {
    if (activeStorage === null || syncAdapter === undefined || !syncAdapter.isConfigured()) {
      coordinatorRef.current = null;
      setSync(DEFAULT_UNCONFIGURED_SYNC_STATE);
      setSyncModalMode(null);
      prevAutoOpenKeyRef.current = null;
      return;
    }

    const cloudSizeThresholds =
      warnBytes !== undefined || maxBytes !== undefined
        ? {
            ...(warnBytes !== undefined ? { warnBytes } : {}),
            ...(maxBytes !== undefined ? { maxBytes } : {}),
          }
        : undefined;

    const coordinator = new SyncCoordinator({
      storage: activeStorage,
      syncAdapter,
      clock: () => clockRef.current(),
      localDateClock: () => todayRef.current,
      ...(debounceMs !== undefined ? { debounceMs } : {}),
      ...(requestTimeoutMs !== undefined ? { requestTimeoutMs } : {}),
      ...(retryBackoffMs !== undefined ? { retryBackoffMs } : {}),
      ...(cloudSizeThresholds !== undefined ? { cloudSizeThresholds } : {}),
      getIsUnmodifiedDemo: () => isUnmodifiedDemoRef.current,
      isPushPaused: () =>
        isRecoveryBootStatus(bootStatusRef.current) ||
        unsavedStateRef.current !== null ||
        persistenceModeRef.current === "volatile",
      onStorageMutated: (cause) => {
        if (cause === "sync_watermark_updated" || cause === "pre_import_backup_saved") {
          void reloadFromStorageRef.current({ metadataOnly: true });
        } else {
          void reloadFromStorageRef.current({
            isExternalSync: true,
            suppressExternalSyncToast: true,
            clearDemoFlag: true,
          });
        }
      },
    });

    coordinatorRef.current = coordinator;
    setSync(coordinator.getSnapshot());
    const unsubscribe = coordinator.subscribe((snapshot) => {
      setSync(snapshot);
    });
    coordinator.start();

    return () => {
      unsubscribe();
      coordinator.dispose();
      if (coordinatorRef.current === coordinator) {
        coordinatorRef.current = null;
      }
    };
  }, [
    activeStorage,
    syncAdapter,
    debounceMs,
    requestTimeoutMs,
    retryBackoffMs,
    warnBytes,
    maxBytes,
  ]);

  // Trigger debounced sync ONLY when normal user-initiated graph saves increment localEditSeq
  useEffect(() => {
    if (localEditSeq > prevLocalEditSeqRef.current) {
      prevLocalEditSeqRef.current = localEditSeq;
      coordinatorRef.current?.notifyLocalEdit();
    } else if (localEditSeq < prevLocalEditSeqRef.current) {
      prevLocalEditSeqRef.current = localEditSeq;
    }
  }, [localEditSeq]);

  // Auto-open SyncModal on actionable setup/conflict states; auto-close "auto" mode once resolved
  const autoOpenKey = resolveAutoOpenKey(sync);
  useEffect(() => {
    if (autoOpenKey === prevAutoOpenKeyRef.current) {
      return;
    }
    prevAutoOpenKeyRef.current = autoOpenKey;
    if (autoOpenKey !== null) {
      setSyncModalMode((prev) => (prev === "sign_out" ? prev : "auto"));
    } else {
      setSyncModalMode((prev) => (prev === "auto" ? null : prev));
    }
  }, [autoOpenKey]);

  // If user is signed out externally, close sign_out modal as well
  useEffect(() => {
    if (sync.user === null) {
      setSyncModalMode((prev) => (prev === "sign_out" ? null : prev));
    }
  }, [sync.user]);

  const reopenSyncConflict = useCallback(async (): Promise<boolean> => {
    const coordinator = coordinatorRef.current;
    if (coordinator === null) {
      return false;
    }
    const res = await coordinator.reopenConflict();
    if (res.ok && coordinator.getSnapshot().conflict !== null) {
      setSyncModalMode("auto");
    }
    return res.ok;
  }, []);

  const openSyncModal = useCallback(
    (mode: "auto" | "sign_out" = "auto") => {
      if (mode === "auto") {
        const current = syncRef.current;
        if (current.conflict !== null && current.conflict_dismissed) {
          setSyncModalMode("auto");
          void reopenSyncConflict();
          return;
        }
      }
      setSyncModalMode(mode);
    },
    [reopenSyncConflict],
  );

  const closeSyncModal = useCallback(() => {
    setSyncModalMode(null);
  }, []);

  const signInSync = useCallback(async (): Promise<boolean> => {
    const coordinator = coordinatorRef.current;
    if (coordinator === null) {
      return false;
    }
    const res = await coordinator.signIn();
    return res.ok;
  }, []);

  const confirmSignOutSync = useCallback(
    async (options?: { readonly eraseLocalDevice?: boolean }): Promise<boolean> => {
      const coordinator = coordinatorRef.current;
      if (coordinator === null) {
        return false;
      }
      const eraseLocal = options?.eraseLocalDevice === true;
      const res = await coordinator.signOut({ eraseLocal });
      if (eraseLocal) {
        await reloadFromStorageRef.current({ clearDemoFlag: true });
      }
      if (res.ok) {
        setSyncModalMode(null);
      }
      return res.ok;
    },
    [],
  );

  const disconnectSyncForLocalAction = useCallback(async (): Promise<boolean> => {
    const coordinator = coordinatorRef.current;
    if (coordinator === null) {
      return false;
    }
    const res = await coordinator.disconnectForLocalAction();
    if (res.ok) {
      setSyncModalMode(null);
    }
    return res.ok;
  }, []);

  const selectSyncHousehold = useCallback(async (householdId: string): Promise<boolean> => {
    const coordinator = coordinatorRef.current;
    if (coordinator === null) {
      return false;
    }
    const res = await coordinator.selectHousehold(householdId);
    return res.ok;
  }, []);

  const checkSyncAccessAgain = useCallback(async (): Promise<boolean> => {
    const coordinator = coordinatorRef.current;
    if (coordinator === null) {
      return false;
    }
    const res = await coordinator.checkAccessAgain();
    return res.ok;
  }, []);

  const syncNow = useCallback(async (): Promise<boolean> => {
    const coordinator = coordinatorRef.current;
    if (coordinator === null) {
      return false;
    }
    const res = await coordinator.syncNow();
    return res.ok;
  }, []);

  const decideLaterSyncConflict = useCallback(() => {
    coordinatorRef.current?.decideLater();
    setSyncModalMode(null);
  }, []);

  const resolveSyncWithCloud = useCallback(async (): Promise<boolean> => {
    const coordinator = coordinatorRef.current;
    if (coordinator === null) {
      return false;
    }
    const res = await coordinator.resolveWithCloud();
    if (res.ok) {
      setSyncModalMode(null);
    }
    return res.ok;
  }, []);

  const resolveSyncWithLocal = useCallback(async (): Promise<boolean> => {
    const coordinator = coordinatorRef.current;
    if (coordinator === null) {
      return false;
    }
    const res = await coordinator.resolveWithLocal();
    if (res.ok) {
      setSyncModalMode(null);
    }
    return res.ok;
  }, []);

  const downloadBothSyncBackups = useCallback(() => {
    const coordinator = coordinatorRef.current;
    if (coordinator === null) {
      return;
    }
    const pair = coordinator.buildDualBackupExports();
    if (pair === null) {
      return;
    }
    downloadFileRef.current(pair.local.filename, pair.local.json);
    if (pair.cloud !== null) {
      downloadFileRef.current(pair.cloud.filename, pair.cloud.json);
    }
  }, []);

  const reloadAppForSync = useCallback(() => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  }, []);

  const isConfigured = sync.status !== "unconfigured";
  const isSignedIn = sync.user !== null;
  const isConnected =
    sync.active_household !== null &&
    (sync.status === "synced" ||
      sync.status === "syncing" ||
      sync.status === "offline_pending" ||
      sync.status === "conflict" ||
      sync.status === "initial_link" ||
      sync.status === "error");
  const hasUnsyncedLocalChanges =
    sync.status === "offline_pending" ||
    sync.status === "conflict" ||
    sync.status === "initial_link" ||
    (sync.status === "error" &&
      (sync.watermark === null || meta.revision !== sync.watermark.synced_local_revision));
  const isSyncModalOpen = syncModalMode !== null;

  const contextValue = useMemo<CasaOpsSyncContextValue>(
    () => ({
      ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
      sync,
      isConfigured,
      isConnected,
      isSignedIn,
      hasUnsyncedLocalChanges,
      syncModalMode,
      isSyncModalOpen,
      openSyncModal,
      closeSyncModal,
      signInSync,
      confirmSignOutSync,
      disconnectSyncForLocalAction,
      selectSyncHousehold,
      checkSyncAccessAgain,
      syncNow,
      reopenSyncConflict,
      decideLaterSyncConflict,
      resolveSyncWithCloud,
      resolveSyncWithLocal,
      downloadBothSyncBackups,
      reloadAppForSync,
    }),
    [
      sync,
      isConfigured,
      isConnected,
      isSignedIn,
      hasUnsyncedLocalChanges,
      syncModalMode,
      isSyncModalOpen,
      openSyncModal,
      closeSyncModal,
      signInSync,
      confirmSignOutSync,
      disconnectSyncForLocalAction,
      selectSyncHousehold,
      checkSyncAccessAgain,
      syncNow,
      reopenSyncConflict,
      decideLaterSyncConflict,
      resolveSyncWithCloud,
      resolveSyncWithLocal,
      downloadBothSyncBackups,
      reloadAppForSync,
    ],
  );

  return <CasaOpsSyncContext.Provider value={contextValue}>{children}</CasaOpsSyncContext.Provider>;
}

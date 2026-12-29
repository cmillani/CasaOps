import { X } from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CasaOpsGraph, IsoDate, IsoTimestamp } from "../domain";
import {
  type BlueprintMediaStore,
  type CasaOpsPayloadSummary,
  createCasaOpsIndexedDbStorage,
  createCasaOpsMemoryStorage,
  createFirestoreSyncAdapter,
  IndexedDbBlueprintMediaStore,
  type StorageAdapter,
} from "../storage";
import styles from "./App.module.css";
import { QuickCaptureDrawer } from "./capture/QuickCaptureDrawer";
import { PwaUpdateBanner } from "./components/PwaUpdateBanner";
import { SyncToast } from "./components/SyncToast";
import { DiscoveryExpansionDrawer } from "./discovery/DiscoveryExpansionDrawer";
import { ExploreHub } from "./explore/ExploreHub";
import { FocusView } from "./focus/FocusView";
import { GraphView } from "./graph";
import { BulkWireGateModal } from "./overlays/BulkWireGateModal";
import { DeleteEntityDialog } from "./overlays/DeleteEntityDialog";
import { EntityCreateModals } from "./overlays/EntityCreateModals";
import { EntityInspectionDrawer } from "./overlays/EntityInspectionDrawer";
import { ImpactConfirmDialogs } from "./overlays/ImpactConfirmDialogs";
import { RefinementBar } from "./overlays/RefinementBar";
import { RoomSpecsPreviewSheet } from "./overlays/RoomSpecsPreviewSheet";
import { usePwaUpdate } from "./pwa/usePwaUpdate";
import { ReminderSettingsPopover } from "./reminders/ReminderSettingsPopover";
import { AppShell } from "./shell/AppShell";
import { ImportBackupModal } from "./shell/ImportBackupModal";
import { QuickSearchModal } from "./shell/QuickSearchModal";
import { StorageRecoveryView } from "./shell/StorageRecoveryView";
import { SyncModal } from "./shell/SyncModal";
import { CasaOpsAppProvider } from "./state/CasaOpsAppProvider";
import { CasaOpsSyncProvider } from "./state/CasaOpsSyncProvider";
import { type BootStatus, type CasaOpsRuntimeDependencies, useCasaOpsApp } from "./state/context";
import { resolveLocalhostE2eSyncHarness } from "./state/e2eSyncHarness";

export interface AppProps {
  readonly dependencies?: Partial<CasaOpsRuntimeDependencies>;
  readonly captureSlot?: React.ReactNode;
  readonly exploreSlot?: React.ReactNode;
  readonly graphSlot?: React.ReactNode;
}

interface StorageClockOptions {
  readonly clock?: () => IsoTimestamp;
  readonly localDateClock?: () => IsoDate;
}

interface OwnedStorageBinding {
  readonly id: number;
  readonly storage: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
  readonly mediaStore: BlueprintMediaStore;
}

function buildStorageClockOptions(
  clock?: () => IsoTimestamp,
  localDateClock?: () => IsoDate,
): StorageClockOptions | undefined {
  if (clock === undefined && localDateClock === undefined) {
    return undefined;
  }
  return {
    ...(clock !== undefined ? { clock } : {}),
    ...(localDateClock !== undefined ? { localDateClock } : {}),
  };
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

interface AppContentProps {
  readonly captureSlot?: React.ReactNode;
  readonly exploreSlot?: React.ReactNode;
  readonly graphSlot?: React.ReactNode;
}

function AppContent({ captureSlot, exploreSlot, graphSlot }: AppContentProps): React.JSX.Element {
  const {
    bootStatus,
    errorNotice,
    dismissErrorNotice,
    reminderSettingsOpen,
    reminderSettingsTriggerRef,
    closeReminderSettings,
    reminderPrefs,
    reminderPermission,
    reminderStatusMessage,
    updateReminderPrefs,
    toggleBrowserAlerts,
    sendTestBrowserAlert,
  } = useCasaOpsApp();
  const { needRefresh, offlineReady, applyUpdate, dismiss } = usePwaUpdate();

  const pwaBanner = (
    <PwaUpdateBanner
      needRefresh={needRefresh}
      offlineReady={offlineReady}
      onApplyUpdate={applyUpdate}
      onDismiss={dismiss}
    />
  );

  if (isRecoveryBootStatus(bootStatus)) {
    return (
      <div className={styles.root}>
        {errorNotice !== null ? (
          <div className={styles.recoveryErrorWrap}>
            <div className={styles.recoveryErrorBanner} role="alert">
              <p className={styles.recoveryErrorMessage}>{errorNotice}</p>
              <button
                type="button"
                className={styles.recoveryErrorDismiss}
                aria-label="Dismiss error"
                onClick={dismissErrorNotice}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : null}
        <StorageRecoveryView />
        <ImportBackupModal />
        <ImpactConfirmDialogs />
        {pwaBanner}
      </div>
    );
  }

  return (
    <div className={styles.root}>
      <AppShell exploreSlot={exploreSlot ?? <ExploreHub />} graphSlot={graphSlot ?? <GraphView />}>
        <FocusView />
      </AppShell>
      <QuickSearchModal />
      <ImportBackupModal />
      <EntityInspectionDrawer />
      <RoomSpecsPreviewSheet />
      <BulkWireGateModal />
      <DeleteEntityDialog />
      <EntityCreateModals />
      <RefinementBar />
      <ImpactConfirmDialogs />
      <SyncModal />
      <SyncToast />
      <ReminderSettingsPopover
        open={reminderSettingsOpen}
        onClose={closeReminderSettings}
        triggerRef={reminderSettingsTriggerRef}
        preferences={reminderPrefs}
        permission={reminderPermission}
        onUpdatePreferences={updateReminderPrefs}
        onToggleBrowserAlerts={toggleBrowserAlerts}
        onTestBrowserAlert={sendTestBrowserAlert}
        statusMessage={reminderStatusMessage}
      />
      {captureSlot ?? <QuickCaptureDrawer />}
      <DiscoveryExpansionDrawer />
      {pwaBanner}
    </div>
  );
}

export function App(props?: AppProps): React.JSX.Element {
  const callerDeps = props?.dependencies;
  const callerStorage = callerDeps?.storage;
  const hasCallerStorage = callerStorage !== undefined;

  const clockRef = useRef(callerDeps?.clock);
  clockRef.current = callerDeps?.clock;
  const localDateClockRef = useRef(callerDeps?.localDateClock);
  localDateClockRef.current = callerDeps?.localDateClock;

  const bindingSeqRef = useRef(0);
  const ownedFallbackRef = useRef<StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary> | null>(null);
  const [ownedBinding, setOwnedBinding] = useState<OwnedStorageBinding | null>(null);

  useEffect(() => {
    if (hasCallerStorage) {
      setOwnedBinding(null);
      return;
    }

    const options = buildStorageClockOptions(clockRef.current, localDateClockRef.current);
    const adapter =
      options === undefined
        ? createCasaOpsIndexedDbStorage()
        : createCasaOpsIndexedDbStorage(options);
    const mediaStore = new IndexedDbBlueprintMediaStore(
      clockRef.current !== undefined ? { clock: clockRef.current } : undefined,
    );
    const id = ++bindingSeqRef.current;
    setOwnedBinding({ id, storage: adapter, mediaStore });

    return () => {
      adapter.close();
      mediaStore.close();
      if (ownedFallbackRef.current !== null) {
        ownedFallbackRef.current.close();
        ownedFallbackRef.current = null;
      }
    };
  }, [hasCallerStorage]);

  const activeStorage = callerStorage ?? ownedBinding?.storage ?? null;
  const activeMediaStore = callerDeps?.mediaStore ?? ownedBinding?.mediaStore;

  const resolvedDependencies = useMemo<CasaOpsRuntimeDependencies | null>(() => {
    if (activeStorage === null) {
      return null;
    }

    const fallbackStorageFactory =
      callerDeps?.fallbackStorageFactory ??
      (!hasCallerStorage
        ? () => {
            const options = buildStorageClockOptions(clockRef.current, localDateClockRef.current);
            const fallback =
              options === undefined
                ? createCasaOpsMemoryStorage()
                : createCasaOpsMemoryStorage(options);
            ownedFallbackRef.current?.close();
            ownedFallbackRef.current = fallback;
            return fallback;
          }
        : undefined);

    return {
      ...callerDeps,
      storage: activeStorage,
      ...(activeMediaStore !== undefined ? { mediaStore: activeMediaStore } : {}),
      ...(fallbackStorageFactory !== undefined ? { fallbackStorageFactory } : {}),
    };
  }, [activeMediaStore, activeStorage, callerDeps, hasCallerStorage]);

  const e2eHarness = useMemo(
    () => (callerDeps?.syncAdapter === undefined ? resolveLocalhostE2eSyncHarness() : null),
    [callerDeps?.syncAdapter],
  );

  const defaultSyncAdapter = useMemo(
    () =>
      callerDeps?.syncAdapter === undefined && e2eHarness === null
        ? createFirestoreSyncAdapter()
        : undefined,
    [callerDeps?.syncAdapter, e2eHarness],
  );

  const resolvedSyncAdapter =
    callerDeps?.syncAdapter ?? e2eHarness?.syncAdapter ?? defaultSyncAdapter;
  const resolvedSyncCoordinatorOptions =
    callerDeps?.syncCoordinatorOptions ?? e2eHarness?.coordinatorOptions;

  if (resolvedDependencies === null) {
    return <div className={styles.root} />;
  }

  return (
    <CasaOpsAppProvider
      key={hasCallerStorage ? "caller" : ownedBinding?.id}
      dependencies={resolvedDependencies}
    >
      <CasaOpsSyncProvider
        syncAdapter={resolvedSyncAdapter}
        coordinatorOptions={resolvedSyncCoordinatorOptions}
        downloadFile={callerDeps?.downloadFile}
      >
        <AppContent
          captureSlot={props?.captureSlot}
          exploreSlot={props?.exploreSlot}
          graphSlot={props?.graphSlot}
        />
      </CasaOpsSyncProvider>
    </CasaOpsAppProvider>
  );
}

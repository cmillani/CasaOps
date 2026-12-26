import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CasaOpsGraph, IsoDate, IsoTimestamp } from "../domain";
import {
  type CasaOpsPayloadSummary,
  createCasaOpsIndexedDbStorage,
  createCasaOpsMemoryStorage,
  type StorageAdapter,
} from "../storage";
import styles from "./App.module.css";
import { PwaUpdateBanner } from "./components/PwaUpdateBanner";
import { FocusView } from "./focus/FocusView";
import { EntityInspectionDrawer } from "./overlays/EntityInspectionDrawer";
import { ImpactConfirmDialogs } from "./overlays/ImpactConfirmDialogs";
import { QuickCaptureFallbackModal } from "./overlays/QuickCaptureFallbackModal";
import { RefinementBar } from "./overlays/RefinementBar";
import { usePwaUpdate } from "./pwa/usePwaUpdate";
import { AppShell } from "./shell/AppShell";
import { ImportBackupModal } from "./shell/ImportBackupModal";
import { QuickSearchModal } from "./shell/QuickSearchModal";
import { StorageRecoveryView } from "./shell/StorageRecoveryView";
import { CasaOpsAppProvider } from "./state/CasaOpsAppProvider";
import { type BootStatus, type CasaOpsRuntimeDependencies, useCasaOpsApp } from "./state/context";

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
    status === "recovery_upgrade_blocked"
  );
}

interface AppContentProps {
  readonly captureSlot?: React.ReactNode;
  readonly exploreSlot?: React.ReactNode;
  readonly graphSlot?: React.ReactNode;
}

function AppContent({ captureSlot, exploreSlot, graphSlot }: AppContentProps): React.JSX.Element {
  const { bootStatus } = useCasaOpsApp();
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
        <StorageRecoveryView />
        <ImportBackupModal />
        <ImpactConfirmDialogs />
        {pwaBanner}
      </div>
    );
  }

  return (
    <div className={styles.root}>
      <AppShell exploreSlot={exploreSlot} graphSlot={graphSlot}>
        <FocusView />
      </AppShell>
      <QuickSearchModal />
      <ImportBackupModal />
      <EntityInspectionDrawer />
      <RefinementBar />
      <ImpactConfirmDialogs />
      {captureSlot ?? <QuickCaptureFallbackModal />}
      {pwaBanner}
    </div>
  );
}

export function App(props?: AppProps): React.JSX.Element {
  const callerDeps = props?.dependencies;
  const callerStorage = callerDeps?.storage;
  const clock = callerDeps?.clock;
  const localDateClock = callerDeps?.localDateClock;

  const [storageBinding] = useState<{
    readonly storage: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
    readonly owned: boolean;
  }>(() => {
    if (callerStorage !== undefined) {
      return { storage: callerStorage, owned: false };
    }
    const options = buildStorageClockOptions(clock, localDateClock);
    return {
      storage:
        options === undefined
          ? createCasaOpsIndexedDbStorage()
          : createCasaOpsIndexedDbStorage(options),
      owned: true,
    };
  });

  const ownedFallbackRef = useRef<StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary> | null>(null);

  useEffect(() => {
    return () => {
      if (storageBinding.owned) {
        storageBinding.storage.close();
      }
      ownedFallbackRef.current?.close();
      ownedFallbackRef.current = null;
    };
  }, [storageBinding]);

  const resolvedDependencies = useMemo<CasaOpsRuntimeDependencies>(() => {
    const fallbackStorageFactory =
      callerDeps?.fallbackStorageFactory ??
      (storageBinding.owned
        ? () => {
            const options = buildStorageClockOptions(clock, localDateClock);
            const fallback =
              options === undefined
                ? createCasaOpsMemoryStorage()
                : createCasaOpsMemoryStorage(options);
            ownedFallbackRef.current = fallback;
            return fallback;
          }
        : undefined);

    return {
      ...callerDeps,
      storage: callerStorage ?? storageBinding.storage,
      ...(fallbackStorageFactory !== undefined ? { fallbackStorageFactory } : {}),
    };
  }, [callerDeps, callerStorage, clock, localDateClock, storageBinding]);

  return (
    <CasaOpsAppProvider dependencies={resolvedDependencies}>
      <AppContent
        captureSlot={props?.captureSlot}
        exploreSlot={props?.exploreSlot}
        graphSlot={props?.graphSlot}
      />
    </CasaOpsAppProvider>
  );
}

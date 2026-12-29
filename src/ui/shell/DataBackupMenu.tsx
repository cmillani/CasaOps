import {
  AlertTriangle,
  Bell,
  Cloud,
  CloudCheck,
  CloudOff,
  Download,
  HardDrive,
  History,
  LogOut,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type SyncStatus, shouldSuppressLocalBackupNudge } from "../../domain";
import type { CasaOpsPayloadSummary, MediaExportPlan } from "../../storage";
import { ProgressSpinner, StageStatusPanel } from "../components/ProgressIndicator";
import { useDismissiblePopover } from "../hooks/useDismissiblePopover";
import {
  getUnsavedStateCopy,
  type UnsavedStateReason,
  useCasaOpsApp,
  useIsDesktop,
} from "../state/context";
import { useCasaOpsSync } from "../state/syncContext";
import styles from "./DataBackupMenu.module.css";

const DEFAULT_SLOW_SYNC_HINT_MS = 5_000;

export interface DataBackupMenuProps {
  readonly suppressActiveSpinner?: boolean;
  readonly slowSyncHintMs?: number;
}

type SyncActivityPhase = ReturnType<typeof useCasaOpsSync>["sync"]["activity_phase"];

function getPopoverStageMessage(phase: SyncActivityPhase): string {
  switch (phase) {
    case "signing_in":
      return "Waiting for Google sign-in…";
    case "checking_access":
      return "Checking household access…";
    case "pulling_household":
      return "Downloading household changes…";
    case "applying_local":
      return "Updating household on this device…";
    case "uploading_household":
      return "Uploading household changes…";
    default:
      return "Syncing household…";
  }
}

function getActiveDesktopLabel(status: SyncStatus, phase: SyncActivityPhase): string {
  if (phase === "signing_in") {
    return "Signing in…";
  }
  if (status === "connecting" || phase === "checking_access") {
    return "Connecting…";
  }
  return "Syncing…";
}

function getActiveAriaLabel(status: SyncStatus, phase: SyncActivityPhase, isSlow: boolean): string {
  if (isSlow) {
    return "Still syncing household — slow connection";
  }
  switch (phase) {
    case "signing_in":
      return "Waiting for Google sign-in";
    case "checking_access":
      return "Checking household access";
    case "pulling_household":
      return "Downloading household changes";
    case "applying_local":
      return "Updating household on this device";
    case "uploading_household":
      return "Uploading household changes";
    default:
      return status === "connecting" ? "Connecting to Cloud Sync" : "Syncing household";
  }
}

function formatApproxBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function countSummaryEntities(summary: CasaOpsPayloadSummary): number {
  return (
    summary.spaces +
    summary.gates +
    summary.deliverables +
    summary.tasks +
    summary.bundles +
    summary.contacts
  );
}

function formatSummaryBreakdown(summary: CasaOpsPayloadSummary): string {
  const total = countSummaryEntities(summary);
  const other = total - (summary.tasks + summary.spaces + summary.contacts);
  const parts = `${summary.tasks} tasks, ${summary.spaces} spaces, ${summary.contacts} contacts${other > 0 ? `, ${other} other` : ""}`;
  return `${total} ${total === 1 ? "item" : "items"} (${parts})`;
}

function formatDateShort(isoTimestamp: string): string {
  return isoTimestamp.slice(0, 10);
}

function formatShortTimestamp(isoTimestamp: string | null): string | null {
  if (isoTimestamp === null) {
    return null;
  }
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return isoTimestamp.length >= 16 ? isoTimestamp.slice(0, 16).replace("T", " ") : null;
  }
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

type TriggerTone = "default" | "unsaved" | "volatile" | "danger" | "warning" | "info" | "ready";
type TriggerIconKind = "alert" | "hard_drive" | "cloud" | "cloud_off" | "cloud_check";
type MobileDotKind = "none" | "nudge" | "danger" | "warning";

interface HeaderTriggerDisplay {
  readonly desktopLabel: string;
  readonly ariaLabel: string;
  readonly tone: TriggerTone;
  readonly icon: TriggerIconKind;
  readonly mobileDot: MobileDotKind;
}

interface PopoverGeometry {
  readonly top: number;
  readonly right: number;
  readonly maxHeight: number;
}

function resolveHeaderTrigger(params: {
  readonly isUnsaved: boolean;
  readonly unsavedReason?: UnsavedStateReason;
  readonly isVolatile: boolean;
  readonly isEmpty: boolean;
  readonly changeCount: number;
  readonly showLocalNudgeDot: boolean;
  readonly syncStatus: SyncStatus;
  readonly activityPhase: SyncActivityPhase;
  readonly isSlowActive: boolean;
  readonly isSignedIn: boolean;
}): HeaderTriggerDisplay {
  const {
    isUnsaved,
    unsavedReason,
    isVolatile,
    isEmpty,
    changeCount,
    showLocalNudgeDot,
    syncStatus,
    activityPhase,
    isSlowActive,
    isSignedIn,
  } = params;

  // Priority 1: Local storage failure / unsaved in memory
  if (isUnsaved) {
    return {
      desktopLabel: "Unsaved",
      ariaLabel: getUnsavedStateCopy(unsavedReason).headerAriaLabel,
      tone: "unsaved",
      icon: "alert",
      mobileDot: "none",
    };
  }

  // Priority 2: Volatile browser session
  if (isVolatile) {
    return {
      desktopLabel: isEmpty ? "Temporary" : "Temporary · Backup",
      ariaLabel: isEmpty
        ? "Temporary browser session"
        : "Temporary browser session — export backup",
      tone: "volatile",
      icon: "alert",
      mobileDot: "none",
    };
  }

  // Priorities 3-8 when Cloud Sync is configured and active/signed-in
  if (syncStatus === "conflict") {
    return {
      desktopLabel: "Sync · Review",
      ariaLabel: "Cloud sync — two versions need review",
      tone: "danger",
      icon: "cloud",
      mobileDot: "danger",
    };
  }

  // Signed-out auth failures stay calm local_only; only show Sync · Paused when signed in
  if (syncStatus === "error" && isSignedIn) {
    return {
      desktopLabel: "Sync · Paused",
      ariaLabel: "Cloud sync paused — tap for details",
      tone: "danger",
      icon: "cloud",
      mobileDot: "danger",
    };
  }

  if (
    syncStatus === "access_pending" ||
    syncStatus === "household_select" ||
    syncStatus === "initial_link"
  ) {
    return {
      desktopLabel: "Sync · Connect",
      ariaLabel: "Cloud sync — finish connecting",
      tone: "warning",
      icon: "cloud",
      mobileDot: "warning",
    };
  }

  if (syncStatus === "offline_pending") {
    return {
      desktopLabel: "Saved Offline",
      ariaLabel: "Saved offline — will sync when online",
      tone: "warning",
      icon: "cloud_off",
      mobileDot: "warning",
    };
  }

  if (syncStatus === "syncing" || syncStatus === "connecting") {
    return {
      desktopLabel: getActiveDesktopLabel(syncStatus, activityPhase),
      ariaLabel: getActiveAriaLabel(syncStatus, activityPhase, isSlowActive),
      tone: "info",
      icon: "cloud",
      mobileDot: "none",
    };
  }

  if (syncStatus === "synced") {
    return {
      desktopLabel: "Synced",
      ariaLabel: "Cloud sync up to date",
      tone: "ready",
      icon: "cloud_check",
      mobileDot: "none",
    };
  }

  // Priority 9 (local_only) & Phase 1 (unconfigured)
  if (changeCount === 0) {
    return {
      desktopLabel: "Backup · Up to date",
      ariaLabel: "Backup — Up to date",
      tone: "default",
      icon: "hard_drive",
      mobileDot: showLocalNudgeDot ? "nudge" : "none",
    };
  }

  const noun = changeCount === 1 ? "change" : "changes";
  return {
    desktopLabel: `Backup · ${changeCount} ${noun}`,
    ariaLabel: `Backup — ${changeCount} ${noun} since last backup`,
    tone: "default",
    icon: "hard_drive",
    mobileDot: showLocalNudgeDot ? "nudge" : "none",
  };
}

function renderTriggerIcon(kind: TriggerIconKind, size: number): React.JSX.Element {
  switch (kind) {
    case "alert":
      return <AlertTriangle size={size} aria-hidden="true" />;
    case "cloud":
      return <Cloud size={size} aria-hidden="true" />;
    case "cloud_off":
      return <CloudOff size={size} aria-hidden="true" />;
    case "cloud_check":
      return <CloudCheck size={size} aria-hidden="true" />;
    case "hard_drive":
      return <HardDrive size={size} aria-hidden="true" />;
  }
}

export function DataBackupMenu({
  suppressActiveSpinner = false,
  slowSyncHintMs = DEFAULT_SLOW_SYNC_HINT_MS,
}: DataBackupMenuProps = {}): React.JSX.Element {
  const {
    graph,
    mediaRevision,
    meta,
    freshness,
    persistenceMode,
    isEmpty,
    unsavedState,
    databaseVersionChanged,
    isDemoActive,
    preImportBackup,
    estimateBackupMediaExport,
    exportBackupJson,
    downloadUnsavedBackup,
    dismissBackupNudge,
    openImportModal,
    requestRestorePreImportBackup,
    clearSampleData,
    requestClearLocalData,
    reminderPrefs,
    reminderPermission,
    reminderSettingsOpen,
    openReminderSettings,
    closeReminderSettings,
  } = useCasaOpsApp();

  const {
    sync,
    isConnected,
    isSignedIn,
    dataBackupMenuOpenRequestSeq,
    openSyncModal,
    signInSync,
    cancelSignIn,
    syncNow,
    reopenSyncConflict,
    reloadAppForSync,
  } = useCasaOpsSync();

  const isDesktop = useIsDesktop();
  const [open, setOpen] = useState(false);
  const [showSlowSyncHint, setShowSlowSyncHint] = useState(false);
  const [includeFloorPlans, setIncludeFloorPlans] = useState(true);
  const [mediaPlan, setMediaPlan] = useState<MediaExportPlan | null>(null);
  const [popoverGeometry, setPopoverGeometry] = useState<PopoverGeometry | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const lastOpenRequestSeqRef = useRef(dataBackupMenuOpenRequestSeq);
  const popoverId = useId();
  const hasFloorPlans = graph.floor_plans.length > 0;

  useEffect(() => {
    if (!open || !hasFloorPlans) {
      setMediaPlan(null);
      return;
    }
    let cancelled = false;
    void estimateBackupMediaExport().then((plan) => {
      if (!cancelled) {
        setMediaPlan(plan);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [estimateBackupMediaExport, hasFloorPlans, mediaRevision, open]);

  const isSigningIn = sync.activity_phase === "signing_in";
  const isSyncActive = sync.status === "connecting" || sync.status === "syncing";

  useEffect(() => {
    if (dataBackupMenuOpenRequestSeq > lastOpenRequestSeqRef.current) {
      lastOpenRequestSeqRef.current = dataBackupMenuOpenRequestSeq;
      setOpen(true);
    }
  }, [dataBackupMenuOpenRequestSeq]);

  useEffect(() => {
    if (!isSyncActive && !isSigningIn) {
      setShowSlowSyncHint(false);
      return;
    }
    setShowSlowSyncHint(false);
    const timerId = window.setTimeout(() => {
      setShowSlowSyncHint(true);
    }, slowSyncHintMs);
    return () => {
      window.clearTimeout(timerId);
    };
  }, [isSyncActive, isSigningIn, slowSyncHintMs]);

  useEffect(() => {
    if (reminderSettingsOpen) {
      setOpen(false);
    }
  }, [reminderSettingsOpen]);

  useDismissiblePopover({
    isOpen: open,
    containerRef,
    portalContentRef: popoverRef,
    onDismiss: () => setOpen(false),
    returnFocusOnEscapeRef: triggerRef,
  });

  const measurePopoverPosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    if (triggerEl === null || typeof window === "undefined") {
      return;
    }
    const rect = triggerEl.getBoundingClientRect();
    const viewportWidth = window.innerWidth || 0;
    const viewportHeight = window.innerHeight || 800;
    const top = Math.max(8, Math.round(rect.bottom + 8));
    const right = viewportWidth > 0 ? Math.max(12, Math.round(viewportWidth - rect.right)) : 12;
    let bottomBoundary = viewportHeight - 16;
    if (!isDesktop) {
      const bottomNavRect = document
        .querySelector('nav[aria-label="Primary navigation"]')
        ?.getBoundingClientRect();
      bottomBoundary =
        bottomNavRect !== undefined && bottomNavRect.height > 0
          ? Math.min(bottomBoundary, Math.floor(bottomNavRect.top) - 8)
          : viewportHeight - 84;
    }
    const maxHeight = Math.max(220, Math.round(bottomBoundary - top));
    setPopoverGeometry((prev) =>
      prev !== null && prev.top === top && prev.right === right && prev.maxHeight === maxHeight
        ? prev
        : { top, right, maxHeight },
    );
  }, [isDesktop]);

  useLayoutEffect(() => {
    if (!open) {
      return;
    }
    measurePopoverPosition();
  }, [open, measurePopoverPosition]);

  useEffect(() => {
    if (!open || typeof window === "undefined") {
      return;
    }
    const handleReposition = () => {
      measurePopoverPosition();
    };
    window.addEventListener("resize", handleReposition, { passive: true });
    window.addEventListener("scroll", handleReposition, { capture: true, passive: true });
    return () => {
      window.removeEventListener("resize", handleReposition);
      window.removeEventListener("scroll", handleReposition, { capture: true });
    };
  }, [open, measurePopoverPosition]);

  const isSyncConfigured = sync.status !== "unconfigured";
  const suppressLocalNudge = shouldSuppressLocalBackupNudge(sync.status);

  const isUnsaved = unsavedState !== null;
  const isVolatile = persistenceMode === "volatile";
  const changeCount = meta.unexported_change_count;
  const showLocalNudge = !isUnsaved && !isVolatile && freshness.should_nudge && !suppressLocalNudge;

  const trigger = resolveHeaderTrigger({
    isUnsaved,
    ...(unsavedState?.reason !== undefined ? { unsavedReason: unsavedState.reason } : {}),
    isVolatile,
    isEmpty,
    changeCount,
    showLocalNudgeDot: showLocalNudge,
    syncStatus: sync.status,
    activityPhase: sync.activity_phase,
    isSlowActive: showSlowSyncHint && !suppressActiveSpinner,
    isSignedIn: sync.user !== null,
  });

  const showActiveTriggerProgress = trigger.tone === "info" && !suppressActiveSpinner;
  const slowSyncDetail = showSlowSyncHint ? "Still working — waiting for Cloud Sync…" : null;

  let freshnessLine: string;
  if (changeCount === 0) {
    freshnessLine = "Backup up to date (0 changes since last backup)";
  } else {
    const noun = changeCount === 1 ? "change" : "changes";
    if (meta.last_exported_at !== null) {
      freshnessLine = `${changeCount} ${noun} since last backup on ${formatDateShort(meta.last_exported_at)}`;
    } else {
      freshnessLine = `${changeCount} ${noun} since last backup · No backup file saved yet`;
    }
  }

  const baseTriggerClass = isDesktop ? styles.triggerDesktop : styles.triggerMobile;
  const toneClassMap: Record<TriggerTone, string> = {
    default: "",
    unsaved: ` ${styles.triggerUnsaved}`,
    volatile: ` ${styles.triggerVolatile}`,
    danger: ` ${styles.triggerSyncDanger}`,
    warning: ` ${styles.triggerSyncWarning}`,
    info: ` ${styles.triggerSyncInfo}`,
    ready: ` ${styles.triggerSyncReady}`,
  };
  const triggerClassName = `${baseTriggerClass}${toneClassMap[trigger.tone]}`;

  const popoverAriaLabel = isSyncConfigured ? "Data and Sync" : "Data and Backup";
  const popoverTitle = isSyncConfigured ? "Data & Sync" : "Data & Backup";
  const closeButtonAriaLabel = isSyncConfigured
    ? "Close Data and Sync menu"
    : "Close Data and Backup menu";

  const saveBackupLabel = isSyncConfigured
    ? isUnsaved
      ? "Download Unsaved Backup"
      : "Save Backup File"
    : isUnsaved
      ? "Download Unsaved Backup (JSON)"
      : "Save Backup File (JSON)";

  const signedInAccount = sync.user?.email || sync.user?.display_name || null;
  const isCloudActivelyConnected =
    sync.status === "synced" || sync.status === "syncing" || sync.status === "offline_pending";

  const renderCloudSyncSection = (): React.JSX.Element | null => {
    if (!isSyncConfigured) {
      return null;
    }

    const openSignOutFromMenu = (): void => {
      setOpen(false);
      openSyncModal("sign_out");
    };

    if (sync.status === "local_only") {
      return (
        <section className={styles.syncSection}>
          <p className={styles.sectionLabel}>Cloud Sync</p>
          <p className={styles.syncReassurance}>
            Keep your household synced across phone and computer — private to your household, and
            local backup files always stay available.
          </p>
          {sync.last_error !== null ? (
            <div className={styles.syncAlertBox} role="alert">
              <p className={styles.syncAlertText}>{sync.last_error.message}</p>
            </div>
          ) : null}
          <button
            type="button"
            className={`${styles.actionButton} ${styles.primaryButton}`}
            disabled={isSigningIn}
            onClick={() => {
              void signInSync();
            }}
          >
            {isSigningIn ? <ProgressSpinner size="sm" /> : <Cloud size={16} aria-hidden="true" />}
            <span>{isSigningIn ? "Signing in…" : "Sign in with Google"}</span>
          </button>
          {isSigningIn ? (
            <>
              <StageStatusPanel
                compact
                message="Waiting for Google sign-in…"
                detail={slowSyncDetail}
              />
              {sync.user === null ? (
                <button
                  type="button"
                  className={`${styles.actionButton} ${styles.mutedButton}`}
                  onClick={cancelSignIn}
                >
                  Cancel
                </button>
              ) : null}
            </>
          ) : null}
        </section>
      );
    }

    if (sync.status === "connecting") {
      const canCancelSignIn = isSigningIn && sync.user === null;
      return (
        <section className={styles.syncSection}>
          <p className={styles.sectionLabel}>Cloud Sync</p>
          <div className={styles.syncCard}>
            <StageStatusPanel
              compact
              message={getPopoverStageMessage(sync.activity_phase)}
              detail={slowSyncDetail}
            />
            {signedInAccount !== null ? (
              <p className={styles.syncAccountLine}>
                <span className={styles.ellipsisText} title={`Signed in as ${signedInAccount}`}>
                  Signed in as {signedInAccount}
                </span>
              </p>
            ) : null}
          </div>
          {canCancelSignIn ? (
            <div className={styles.actionGroup}>
              <button
                type="button"
                className={`${styles.actionButton} ${styles.primaryButton}`}
                disabled
              >
                <ProgressSpinner size="sm" />
                <span>Signing in…</span>
              </button>
              <button
                type="button"
                className={`${styles.actionButton} ${styles.mutedButton}`}
                onClick={cancelSignIn}
              >
                Cancel
              </button>
            </div>
          ) : sync.user !== null ? (
            <button
              type="button"
              className={`${styles.actionButton} ${styles.mutedButton}`}
              onClick={openSignOutFromMenu}
            >
              <LogOut size={16} aria-hidden="true" />
              <span>Sign Out</span>
            </button>
          ) : null}
        </section>
      );
    }

    if (
      sync.status === "access_pending" ||
      sync.status === "household_select" ||
      sync.status === "initial_link"
    ) {
      const setupPrompt =
        sync.status === "access_pending"
          ? "Finish connecting your account to a household to start syncing."
          : sync.status === "household_select"
            ? "Choose which household to sync on this device."
            : "Finish setting up Cloud Sync for this device.";

      return (
        <section className={styles.syncSection}>
          <p className={styles.sectionLabel}>Cloud Sync</p>
          <div className={styles.syncCard}>
            <p className={styles.syncStatusLine}>{setupPrompt}</p>
            {signedInAccount !== null ? (
              <p className={styles.syncAccountLine}>
                <span className={styles.ellipsisText} title={`Signed in as ${signedInAccount}`}>
                  Signed in as {signedInAccount}
                </span>
              </p>
            ) : null}
          </div>
          <div className={styles.actionGroupRow}>
            <button
              type="button"
              className={`${styles.actionButton} ${styles.primaryButton}`}
              onClick={() => {
                setOpen(false);
                openSyncModal("auto");
              }}
            >
              <Cloud size={16} aria-hidden="true" />
              <span>Open Setup</span>
            </button>
            <button
              type="button"
              className={`${styles.actionButton} ${styles.mutedButton}`}
              onClick={openSignOutFromMenu}
            >
              <LogOut size={16} aria-hidden="true" />
              <span>Sign Out</span>
            </button>
          </div>
        </section>
      );
    }

    if (
      sync.status === "synced" ||
      sync.status === "syncing" ||
      sync.status === "offline_pending"
    ) {
      const householdName =
        sync.active_household?.name ?? sync.watermark?.household_name ?? "Household";
      const memberCount = sync.active_household?.member_count ?? null;
      const householdHeader =
        memberCount !== null
          ? `${householdName} · ${memberCount} ${memberCount === 1 ? "member" : "members"}`
          : householdName;

      const syncedAtShort = formatShortTimestamp(sync.watermark?.last_synced_at ?? null);
      const statusText =
        sync.status === "offline_pending"
          ? "Saved on this device — will sync automatically when you're back online."
          : syncedAtShort !== null
            ? `Synced · ${syncedAtShort}`
            : "Synced";

      const syncNowClass =
        sync.status === "offline_pending"
          ? `${styles.actionButton} ${styles.primaryButton}`
          : `${styles.actionButton} ${styles.accentOutlineButton}`;

      return (
        <section className={styles.syncSection}>
          <p className={styles.sectionLabel}>Cloud Sync</p>
          <div className={styles.syncCard}>
            <p className={styles.syncHouseholdLine}>
              <span className={styles.ellipsisText} title={householdHeader}>
                {householdHeader}
              </span>
            </p>
            {signedInAccount !== null ? (
              <p className={styles.syncAccountLine}>
                <span className={styles.ellipsisText} title={`Signed in as ${signedInAccount}`}>
                  Signed in as {signedInAccount}
                </span>
              </p>
            ) : null}
            {sync.status === "syncing" ? (
              <StageStatusPanel
                compact
                message={getPopoverStageMessage(sync.activity_phase)}
                detail={
                  sync.activity_phase === "uploading_household"
                    ? showSlowSyncHint
                      ? "Still working — waiting for Cloud Sync. Your changes are saved on this device."
                      : "Saved on this device — syncing with your household."
                    : slowSyncDetail
                }
              />
            ) : (
              <p className={styles.syncStatusLine}>{statusText}</p>
            )}
          </div>

          {sync.payload_size_status === "warning" ? (
            <div className={styles.sizeWarningBox} role="status">
              <p className={styles.sizeWarningText}>
                Household plan is at ~80% of the cloud sync size limit. Trim old notes or archive
                completed items if needed.
              </p>
            </div>
          ) : null}

          <div className={styles.actionGroupRow}>
            <button
              type="button"
              className={syncNowClass}
              disabled={sync.status === "syncing"}
              onClick={() => {
                void syncNow();
              }}
            >
              {sync.status === "syncing" ? (
                <ProgressSpinner size="sm" />
              ) : (
                <RefreshCw size={16} aria-hidden="true" />
              )}
              <span>{sync.status === "syncing" ? "Syncing…" : "Sync Now"}</span>
            </button>
            <button
              type="button"
              className={`${styles.actionButton} ${styles.mutedButton}`}
              onClick={openSignOutFromMenu}
            >
              <LogOut size={16} aria-hidden="true" />
              <span>Sign Out</span>
            </button>
          </div>
        </section>
      );
    }

    if (sync.status === "conflict") {
      return (
        <section className={styles.syncSection}>
          <p className={styles.sectionLabel}>Cloud Sync</p>
          <div className={styles.syncAlertBox} role="alert">
            <p className={styles.syncAlertText}>
              Two versions found — sync is paused so nothing is overwritten. New edits stay saved on
              this device until you choose.
            </p>
          </div>
          <div className={styles.actionGroupRow}>
            <button
              type="button"
              className={`${styles.actionButton} ${styles.primaryButton}`}
              onClick={() => {
                setOpen(false);
                void reopenSyncConflict();
              }}
            >
              <Cloud size={16} aria-hidden="true" />
              <span>Review &amp; Choose</span>
            </button>
            <button
              type="button"
              className={`${styles.actionButton} ${styles.mutedButton}`}
              onClick={openSignOutFromMenu}
            >
              <LogOut size={16} aria-hidden="true" />
              <span>Sign Out</span>
            </button>
          </div>
        </section>
      );
    }

    // sync.status === "error"
    const errorCode = sync.last_error?.code;
    let errorMessage: string;
    if (errorCode === "UNSUPPORTED_REMOTE_SCHEMA") {
      errorMessage =
        "Your household was updated by a newer version of CasaOps. Reload to update this app — your local edits stay safe on this device.";
    } else if (errorCode === "PAYLOAD_TOO_LARGE_FOR_SYNC") {
      errorMessage =
        "This device's household plan exceeds the cloud sync size limit (900 KB). Trim old notes or save a backup file; local saves still work normally.";
    } else if (errorCode === "PERMISSION_DENIED") {
      errorMessage =
        "This account no longer has access to this household. Contact your household owner or sign out.";
    } else {
      errorMessage =
        sync.last_error?.message ||
        "Cloud sync paused due to an error. Try syncing again or sign out.";
    }

    const isRetryable =
      sync.user !== null &&
      errorCode !== "PERMISSION_DENIED" &&
      errorCode !== "UNSUPPORTED_REMOTE_SCHEMA" &&
      errorCode !== "NOT_CONFIGURED" &&
      errorCode !== "AUTH_CANCELLED" &&
      errorCode !== "AUTH_POPUP_BLOCKED" &&
      errorCode !== "AUTH_FAILED";

    const hasTwoErrorActions =
      sync.user !== null && (errorCode === "UNSUPPORTED_REMOTE_SCHEMA" || isRetryable);

    return (
      <section className={styles.syncSection}>
        <p className={styles.sectionLabel}>Cloud Sync</p>
        <div className={styles.syncAlertBox} role="alert">
          <p className={styles.syncAlertText}>{errorMessage}</p>
        </div>
        <div className={hasTwoErrorActions ? styles.actionGroupRow : styles.actionGroup}>
          {errorCode === "UNSUPPORTED_REMOTE_SCHEMA" ? (
            <button
              type="button"
              className={`${styles.actionButton} ${styles.primaryButton}`}
              onClick={() => {
                reloadAppForSync();
              }}
            >
              <RefreshCw size={16} aria-hidden="true" />
              <span>Reload App</span>
            </button>
          ) : isRetryable ? (
            <button
              type="button"
              className={`${styles.actionButton} ${styles.primaryButton}`}
              onClick={() => {
                void syncNow();
              }}
            >
              <RefreshCw size={16} aria-hidden="true" />
              <span>Sync Now</span>
            </button>
          ) : null}

          {sync.user !== null ? (
            <button
              type="button"
              className={`${styles.actionButton} ${styles.mutedButton}`}
              onClick={openSignOutFromMenu}
            >
              <LogOut size={16} aria-hidden="true" />
              <span>Sign Out</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                className={`${styles.actionButton} ${styles.primaryButton}`}
                disabled={isSigningIn}
                onClick={() => {
                  void signInSync();
                }}
              >
                {isSigningIn ? (
                  <ProgressSpinner size="sm" />
                ) : (
                  <Cloud size={16} aria-hidden="true" />
                )}
                <span>{isSigningIn ? "Signing in…" : "Sign in with Google"}</span>
              </button>
              {isSigningIn ? (
                <>
                  <StageStatusPanel
                    compact
                    message="Waiting for Google sign-in…"
                    detail={slowSyncDetail}
                  />
                  <button
                    type="button"
                    className={`${styles.actionButton} ${styles.mutedButton}`}
                    onClick={cancelSignIn}
                  >
                    Cancel
                  </button>
                </>
              ) : null}
            </>
          )}
        </div>
      </section>
    );
  };

  const popoverStyle: React.CSSProperties | undefined =
    popoverGeometry !== null
      ? {
          top: `${popoverGeometry.top}px`,
          right: `${popoverGeometry.right}px`,
          maxHeight: `${popoverGeometry.maxHeight}px`,
        }
      : undefined;

  const popoverContent = open ? (
    <div
      ref={popoverRef}
      id={popoverId}
      role="dialog"
      aria-label={popoverAriaLabel}
      className={styles.popover}
      style={popoverStyle}
    >
      <div className={styles.headerRow}>
        <h2 className={styles.title}>{popoverTitle}</h2>
        <button
          type="button"
          className={styles.closeButton}
          aria-label={closeButtonAriaLabel}
          onClick={() => {
            setOpen(false);
            triggerRef.current?.focus();
          }}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      {isSyncConfigured ? (
        <>
          {renderCloudSyncSection()}
          <div className={styles.divider} />
          <p className={styles.sectionLabel}>Local Backup</p>
        </>
      ) : null}

      <div className={styles.summaryBlock}>
        {isUnsaved ? (
          <>
            <p className={styles.summaryLead}>
              {getUnsavedStateCopy(unsavedState.reason).menuLead}
            </p>
            <p className={styles.summaryDetail}>
              Your latest edits are held in memory. Download an unsaved backup before closing this
              tab.
            </p>
          </>
        ) : isVolatile ? (
          <>
            <p className={styles.summaryLead}>Temporary browser session</p>
            <p className={styles.summaryDetail}>
              Temporary browser session (local storage unavailable). Save a backup file before
              closing this tab.
            </p>
          </>
        ) : (
          <>
            <p className={styles.summaryLead}>
              {isCloudActivelyConnected ? "Local Backup Files" : "Stored locally on this device"}
            </p>
            <p className={styles.summaryDetail}>{freshnessLine}</p>
            <p className={styles.summaryDetail}>
              {isCloudActivelyConnected
                ? "Save a backup copy to this device anytime."
                : "Clearing browser site data permanently erases local storage."}
            </p>
          </>
        )}
      </div>

      {showLocalNudge ? (
        <div className={styles.nudgeBox} role="status">
          <p className={styles.nudgeText}>
            {isSyncConfigured
              ? "It has been a while since your last backup file. Save a quick backup copy to keep your household plan safe."
              : "It has been a while since your last backup file. Save a quick JSON copy to keep your household plan safe."}
          </p>
          <button
            type="button"
            className={styles.nudgeDismissButton}
            onClick={() => {
              void dismissBackupNudge();
            }}
          >
            Remind me later
          </button>
        </div>
      ) : null}

      <div className={styles.actionGroup}>
        {hasFloorPlans && !isUnsaved ? (
          <div className={styles.mediaOptionBox}>
            <label className={styles.mediaCheckboxRow}>
              <input
                type="checkbox"
                checked={includeFloorPlans}
                onChange={(event) => setIncludeFloorPlans(event.target.checked)}
              />
              <span>
                Include floor plans
                {includeFloorPlans && mediaPlan !== null && mediaPlan.estimated_encoded_bytes > 0
                  ? ` (~${formatApproxBytes(mediaPlan.estimated_encoded_bytes)}, local images)`
                  : " (local images)"}
              </span>
            </label>
            <p className={styles.mediaHint}>
              Floor images are included only from devices that have them.
            </p>
            {includeFloorPlans && mediaPlan !== null && mediaPlan.missing_floor_count > 0 ? (
              <p className={styles.mediaWarning} role="status">
                {mediaPlan.missing_floor_count} floor{" "}
                {mediaPlan.missing_floor_count === 1 ? "image is" : "images are"} not on this device
                and will be skipped.
              </p>
            ) : null}
            {includeFloorPlans && mediaPlan?.status === "warn_large" ? (
              <p className={styles.mediaWarning} role="status">
                Floor plan images exceed 25 MB — this backup file will be large.
              </p>
            ) : null}
            {includeFloorPlans && mediaPlan?.status === "too_large" ? (
              <p className={styles.mediaDanger} role="alert">
                Floor plan images exceed the 100 MB export limit. Uncheck Include floor plans to
                export without images.
              </p>
            ) : null}
          </div>
        ) : null}

        <div className={!isEmpty && !isUnsaved ? styles.actionGroupRow : styles.actionGroup}>
          {!isEmpty || isUnsaved ? (
            <button
              type="button"
              className={`${styles.actionButton} ${styles.primaryButton}`}
              disabled={
                !isUnsaved &&
                hasFloorPlans &&
                includeFloorPlans &&
                mediaPlan?.status === "too_large"
              }
              onClick={() => {
                if (isUnsaved) {
                  downloadUnsavedBackup();
                } else if (hasFloorPlans) {
                  void exportBackupJson({ includeFloorPlans });
                } else {
                  void exportBackupJson();
                }
              }}
            >
              <Download size={16} aria-hidden="true" />
              <span>{saveBackupLabel}</span>
            </button>
          ) : null}

          <button
            type="button"
            className={styles.actionButton}
            disabled={databaseVersionChanged}
            onClick={() => {
              setOpen(false);
              openImportModal();
            }}
          >
            <Upload size={16} aria-hidden="true" />
            <span>Import Backup File</span>
          </button>
        </div>
      </div>

      {preImportBackup !== null ? (
        <div className={styles.rollbackCard}>
          <p className={styles.rollbackTitle}>
            {preImportBackup.kind === "pre_import_backup"
              ? "Previous Household Backup Available"
              : "Imported Backup Redo Available"}
          </p>
          {isVolatile ? (
            <p className={styles.rollbackMeta}>Session-only undo (lost if tab closes)</p>
          ) : null}
          <p className={styles.rollbackMeta}>
            Saved {formatDateShort(preImportBackup.saved_at)}
            {preImportBackup.summary !== null
              ? ` · ${formatSummaryBreakdown(preImportBackup.summary)}`
              : ""}
          </p>
          <button
            type="button"
            className={styles.actionButton}
            disabled={databaseVersionChanged}
            onClick={() => {
              setOpen(false);
              void requestRestorePreImportBackup({ forceConfirm: isConnected || isSignedIn });
            }}
          >
            <History size={16} aria-hidden="true" />
            <span>
              {preImportBackup.kind === "pre_import_backup"
                ? "Restore Previous Data"
                : "Re-apply Imported Backup"}
            </span>
          </button>
        </div>
      ) : null}

      <div className={styles.preferencesSection}>
        <p className={styles.sectionLabel}>Preferences</p>
        <button
          type="button"
          className={styles.remindersRowButton}
          onClick={() => {
            setOpen(false);
            openReminderSettings(triggerRef);
          }}
        >
          <span className={styles.remindersRowLabel}>
            <Bell size={16} aria-hidden="true" />
            <span>Reminders</span>
          </span>
          <span className={styles.remindersStatusText}>
            {reminderPermission === "denied"
              ? "Browser alerts blocked"
              : reminderPermission === "granted" && reminderPrefs.browser_notifications_enabled
                ? "Browser alerts on"
                : "In-app active"}
          </span>
        </button>
      </div>

      {isDemoActive || !isEmpty ? <div className={styles.divider} /> : null}

      <div className={styles.actionGroup}>
        {isDemoActive ? (
          <button
            type="button"
            className={styles.actionButton}
            disabled={databaseVersionChanged}
            onClick={() => {
              setOpen(false);
              void clearSampleData();
            }}
          >
            <Sparkles size={16} aria-hidden="true" />
            <span>Clear sample data</span>
          </button>
        ) : null}

        {!isEmpty ? (
          <button
            type="button"
            className={`${styles.actionButton} ${styles.dangerButton}`}
            disabled={databaseVersionChanged}
            onClick={() => {
              setOpen(false);
              requestClearLocalData();
            }}
          >
            <Trash2 size={16} aria-hidden="true" />
            <span>Clear All Local Data</span>
          </button>
        ) : null}
      </div>
    </div>
  ) : null;

  return (
    <div ref={containerRef} className={styles.container}>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName}
        aria-label={trigger.ariaLabel}
        aria-busy={showActiveTriggerProgress ? "true" : undefined}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-haspopup="dialog"
        onClick={() => {
          if (reminderSettingsOpen) {
            closeReminderSettings();
            return;
          }
          setOpen((prev) => !prev);
        }}
      >
        {isUnsaved ? (
          <>
            <AlertTriangle size={16} aria-hidden="true" />
            <span>Unsaved</span>
          </>
        ) : isDesktop ? (
          <>
            {showActiveTriggerProgress ? (
              <ProgressSpinner size="sm" tone="info" />
            ) : (
              renderTriggerIcon(trigger.icon, 15)
            )}
            <span>{trigger.desktopLabel}</span>
          </>
        ) : showActiveTriggerProgress ? (
          <>
            <span
              className={styles.mobileActiveSpinner}
              data-mobile-sync-spinner="true"
              aria-hidden="true"
            >
              <ProgressSpinner size="md" tone="info" />
            </span>
            <span
              className={styles.mobileActiveReduced}
              data-mobile-sync-reduced="true"
              aria-hidden="true"
            >
              <Cloud size={18} aria-hidden="true" />
              <span className={styles.syncDotInfo} data-sync-dot="info" aria-hidden="true" />
            </span>
          </>
        ) : (
          <>
            {renderTriggerIcon(trigger.icon, 18)}
            {trigger.mobileDot === "nudge" ? (
              <span className={styles.nudgeDot} data-nudge-dot="true" aria-hidden="true" />
            ) : trigger.mobileDot === "danger" ? (
              <span className={styles.syncDotDanger} data-sync-dot="danger" aria-hidden="true" />
            ) : trigger.mobileDot === "warning" ? (
              <span className={styles.syncDotWarning} data-sync-dot="warning" aria-hidden="true" />
            ) : null}
          </>
        )}
      </button>

      {popoverContent !== null && typeof document !== "undefined"
        ? createPortal(popoverContent, document.body)
        : null}
    </div>
  );
}

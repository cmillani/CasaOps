import { Bell, CheckSquare, Compass, GitBranch, Plus, Search, X } from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { getEntity, type SyncError } from "../../domain";
import type { SyncActivityPhase } from "../../storage/syncAdapter";
import type { CaptureContext } from "../capture/types";
import { IndeterminateProgressBar, StageStatusPanel } from "../components/ProgressIndicator";
import { EXPLORE_PERSPECTIVE_META } from "../format/labels";
import type { ExplorePerspective, PrimaryPillar } from "../routing/hashRouter";
import { getUnsavedStateCopy, useCasaOpsApp, useIsDesktop } from "../state/context";
import { useCasaOpsSync } from "../state/syncContext";
import styles from "./AppShell.module.css";
import { DataBackupMenu } from "./DataBackupMenu";

export interface AppShellProps {
  readonly exploreSlot?: React.ReactNode;
  readonly graphSlot?: React.ReactNode;
  readonly bootSlowHintMs?: number;
  readonly initialSyncStallMs?: number;
  readonly children: React.ReactNode;
}

const DEFAULT_BOOT_SLOW_HINT_MS = 3_000;
const DEFAULT_INITIAL_SYNC_STALL_MS = 5_000;

const NAV_ITEMS: readonly {
  readonly pillar: PrimaryPillar;
  readonly label: string;
  readonly icon: typeof CheckSquare;
}[] = [
  { pillar: "focus", label: "Focus", icon: CheckSquare },
  { pillar: "explore", label: "Explore", icon: Compass },
  { pillar: "graph", label: "Graph", icon: GitBranch },
];

const EXPLORE_SUB_PERSPECTIVES: readonly ExplorePerspective[] = [
  "spaces",
  "gates",
  "deliverables",
  "tasks",
  "bundles",
  "contacts",
];

function isEditableElement(node: EventTarget | null): boolean {
  if (!(node instanceof HTMLElement)) {
    return false;
  }
  const tagName = node.tagName.toLowerCase();
  if (tagName === "input" || tagName === "textarea" || tagName === "select") {
    return true;
  }
  if (node.isContentEditable) {
    return true;
  }
  const editableHost = node.closest("[contenteditable]");
  if (editableHost !== null) {
    const attr = editableHost.getAttribute("contenteditable");
    if (attr !== "false") {
      return true;
    }
  }
  return false;
}

function hasOpenModalInDom(): boolean {
  return document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
}

function getInitialSyncStageMessage(phase: SyncActivityPhase): string {
  switch (phase) {
    case "checking_access":
      return "Checking household access…";
    case "pulling_household":
      return "Downloading your household…";
    case "applying_local":
      return "Opening your household…";
    default:
      return "Loading your household from Cloud Sync…";
  }
}

function getHeaderProgressLabel(status: string, phase: SyncActivityPhase): string {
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

function getInitialSyncPausedReason(lastError: SyncError | null, isOnline: boolean): string | null {
  if (lastError?.code === "TIMEOUT") {
    return "The connection timed out.";
  }
  if (lastError?.code === "OFFLINE" || !isOnline) {
    return "You appear to be offline.";
  }
  return lastError?.message ?? null;
}

export function AppShell(props: AppShellProps): React.JSX.Element {
  const bootSlowHintMs = props.bootSlowHintMs ?? DEFAULT_BOOT_SLOW_HINT_MS;
  const initialSyncStallMs = props.initialSyncStallMs ?? DEFAULT_INITIAL_SYNC_STALL_MS;

  const {
    bootStatus,
    graph,
    route,
    drawerStack,
    navigatePillar,
    navigateExplorePerspective,
    openQuickSearch,
    openCapture,
    quickSearchOpen,
    importModalOpen,
    captureContext,
    discoveryExpansionTaskId,
    hasLayer4ModalOpen,
    bulkWireModal,
    deleteEntityModalId,
    createModal,
    specsPreviewTarget,
    pendingDialog,
    reminderSettingsOpen,
    openReminderSettings,
    reminderPermission,
    reminderPrefs,
    refinement,
    isRefinementNoteFocused,
    persistenceMode,
    isEmpty,
    isDemoActive,
    unsavedState,
    databaseVersionChanged,
    errorNotice,
    dismissErrorNotice,
    exportBackupJson,
    retrySaveUnsaved,
    downloadUnsavedBackup,
    requestDiscardUnsaved,
  } = useCasaOpsApp();

  const {
    sync,
    isSyncModalOpen,
    openSyncModal,
    retryInitialSync,
    checkSyncAccessAgain,
    syncNow,
    backgroundImportUploadNotice,
    dismissBackgroundImportUploadNotice,
    markBackgroundImportUpload,
    setPostImportConflictContext,
    requestOpenDataBackupMenu,
  } = useCasaOpsSync();

  const isDesktop = useIsDesktop();
  const isEmptyState = bootStatus === "empty" || bootStatus === "volatile_empty" || isEmpty;

  const [bootSlow, setBootSlow] = useState(false);
  const [initialSyncDismissedForAttempt, setInitialSyncDismissedForAttempt] = useState(false);
  const [initialSyncStalled, setInitialSyncStalled] = useState(false);
  const [stallTimerNonce, setStallTimerNonce] = useState(0);
  const [initialSyncPaused, setInitialSyncPaused] = useState(false);
  const [hasSettledInitialReconnect, setHasSettledInitialReconnect] = useState(false);
  const [reconnectBannerDismissed, setReconnectBannerDismissed] = useState(false);

  const prevIsInitialPullLoadingRef = useRef(sync.is_initial_pull_loading);
  const prevUserUidRef = useRef<string | null>(sync.user?.uid ?? null);
  const prevReconnectUidRef = useRef<string | null>(sync.user?.uid ?? null);

  const isShowingInitialSyncCard =
    bootStatus !== "loading" &&
    sync.is_initial_pull_loading &&
    (isEmptyState || isDemoActive) &&
    !initialSyncDismissedForAttempt;

  const isCaptureSuppressed =
    databaseVersionChanged || bootStatus === "loading" || isShowingInitialSyncCard;

  const showHeaderHairline =
    sync.status !== "unconfigured" &&
    (sync.status === "connecting" || sync.status === "syncing") &&
    !isShowingInitialSyncCard;

  const headerProgressLabel = getHeaderProgressLabel(sync.status, sync.activity_phase);

  // Local startup 3s slow-wait hint timer (AC-7)
  useEffect(() => {
    if (bootStatus !== "loading") {
      setBootSlow(false);
      return;
    }
    setBootSlow(false);
    const timer = window.setTimeout(() => {
      setBootSlow(true);
    }, bootSlowHintMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [bootStatus, bootSlowHintMs]);

  // Initial sync 5s slow-connection stall timer (AC-5)
  useEffect(() => {
    if (!isShowingInitialSyncCard) {
      setInitialSyncStalled(false);
      return;
    }
    setInitialSyncStalled(false);
    const timer = window.setTimeout(() => {
      setInitialSyncStalled(true);
    }, initialSyncStallMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [isShowingInitialSyncCard, initialSyncStallMs, stallTimerNonce]);

  // Reset initialSyncDismissedForAttempt on user change or settled household (AC-5).
  // Deliberately never resets on automatic retry backoff cycles so Use Offline for Now stays latched.
  useEffect(() => {
    const nextUid = sync.user?.uid ?? null;
    const userChanged = prevUserUidRef.current !== nextUid;
    prevUserUidRef.current = nextUid;

    if (
      userChanged ||
      sync.status === "synced" ||
      sync.status === "local_only" ||
      sync.status === "unconfigured" ||
      (!isEmptyState && !isDemoActive)
    ) {
      setInitialSyncDismissedForAttempt(false);
    }
  }, [sync.user?.uid, sync.status, isEmptyState, isDemoActive]);

  // Latch Initial Sync Paused on undismissed true -> false timeout/failure transition (AC-5)
  useEffect(() => {
    const wasInitialPullLoading = prevIsInitialPullLoadingRef.current;
    prevIsInitialPullLoadingRef.current = sync.is_initial_pull_loading;

    if (
      sync.status === "synced" ||
      sync.status === "local_only" ||
      sync.status === "unconfigured" ||
      sync.is_initial_pull_loading ||
      (!isEmptyState && !isDemoActive) ||
      sync.user === null
    ) {
      setInitialSyncPaused(false);
      return;
    }

    if (
      wasInitialPullLoading &&
      !sync.is_initial_pull_loading &&
      (sync.status === "error" || sync.status === "offline_pending") &&
      (isEmptyState || isDemoActive) &&
      sync.user !== null &&
      !initialSyncDismissedForAttempt
    ) {
      setInitialSyncPaused(true);
    }
  }, [
    sync.is_initial_pull_loading,
    sync.status,
    sync.user,
    isEmptyState,
    isDemoActive,
    initialSyncDismissedForAttempt,
  ]);

  // Track initial reconnect settlement for returning non-empty devices (AC-5).
  // Pre-auth default snapshots boot as local_only (user === null) before subscribeAuth resolves;
  // only latch settlement after a signed-in user session has actually started.
  useEffect(() => {
    const prevUid = prevReconnectUidRef.current;
    const nextUid = sync.user?.uid ?? null;
    prevReconnectUidRef.current = nextUid;

    if (nextUid !== null && prevUid !== nextUid) {
      setHasSettledInitialReconnect(false);
      setReconnectBannerDismissed(false);
    }

    if (sync.status === "synced" || sync.status === "conflict") {
      setHasSettledInitialReconnect(true);
      return;
    }

    if (sync.status === "local_only" && prevUid !== null) {
      setHasSettledInitialReconnect(true);
    }
  }, [sync.status, sync.user?.uid]);

  const showReturningReconnectBanner =
    bootStatus !== "loading" &&
    sync.user !== null &&
    !isEmptyState &&
    !isDemoActive &&
    !hasSettledInitialReconnect &&
    sync.is_online === true &&
    !reconnectBannerDismissed &&
    backgroundImportUploadNotice === null &&
    (sync.status === "error" ||
      (sync.status === "offline_pending" && sync.last_error?.code === "TIMEOUT"));

  const headerBellRef = useRef<HTMLButtonElement | null>(null);
  const hasActiveBrowserAlerts =
    reminderPermission === "granted" && reminderPrefs.browser_notifications_enabled;
  const isModalActive =
    quickSearchOpen ||
    importModalOpen ||
    isSyncModalOpen ||
    reminderSettingsOpen ||
    captureContext !== null ||
    discoveryExpansionTaskId !== null ||
    hasLayer4ModalOpen ||
    pendingDialog !== null ||
    bulkWireModal !== null ||
    deleteEntityModalId !== null ||
    createModal !== null ||
    specsPreviewTarget !== null;

  const buildShellCaptureContext = useCallback((): CaptureContext | undefined => {
    const activeInspectId =
      drawerStack.length > 0 ? drawerStack[drawerStack.length - 1] : undefined;
    if (activeInspectId !== undefined) {
      const inspected = getEntity(graph, activeInspectId);
      if (inspected !== null) {
        switch (inspected.type) {
          case "space":
            return { spaceId: inspected.entity.id, sourceView: "space_detail" };
          case "deliverable":
            return {
              fulfillsDeliverableId: inspected.entity.id,
              sourceView: "deliverable_detail",
            };
          case "gate":
            return { advancesGateId: inspected.entity.id, sourceView: "gate_detail" };
          case "task":
            return inspected.entity.execution_type === "discovery"
              ? { sourceTaskId: inspected.entity.id, sourceView: "task_detail" }
              : {
                  parentTaskId: inspected.entity.id,
                  sourceTaskId: inspected.entity.id,
                  sourceView: "task_detail",
                };
          case "bundle":
            return { bundleId: inspected.entity.id, sourceView: "bundle_detail" };
          case "contact":
            return { contactId: inspected.entity.id, sourceView: "contact_detail" };
        }
      }
    }

    if (route.pillar === "focus") {
      if (route.focusMode === "calendar") {
        return { sourceView: "focus_calendar" };
      }
      if (route.focusSegment === "waiting") {
        return { defaultBallInCourt: "external", sourceView: "focus_waiting" };
      }
      if (route.focusSegment === "do-now") {
        return { sourceView: "focus_do_now" };
      }
      if (route.focusSegment === "blocked") {
        return { sourceView: "focus_blocked" };
      }
    }
    return undefined;
  }, [drawerStack, graph, route.pillar, route.focusMode, route.focusSegment]);

  const exploreCounts: Record<ExplorePerspective, number> = {
    spaces: Object.keys(graph.spaces).length,
    gates: Object.keys(graph.gates).length,
    deliverables: Object.keys(graph.deliverables).length,
    tasks: Object.keys(graph.tasks).length,
    bundles: Object.keys(graph.bundles).length,
    contacts: Object.keys(graph.contacts).length,
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isModalActive || hasOpenModalInDom()) {
        return;
      }
      if (isEditableElement(event.target) || isEditableElement(document.activeElement)) {
        return;
      }

      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openQuickSearch();
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      if (event.key === "/") {
        event.preventDefault();
        openQuickSearch();
        return;
      }

      if (event.key.toLowerCase() === "c" && !isCaptureSuppressed) {
        event.preventDefault();
        openCapture(buildShellCaptureContext());
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isModalActive, openQuickSearch, openCapture, buildShellCaptureContext, isCaptureSuppressed]);

  const activePillarLabel =
    route.pillar === "focus" ? "Focus" : route.pillar === "explore" ? "Explore" : "Graph";

  const renderPillarContent = (): React.JSX.Element => {
    if (route.pillar === "explore") {
      if (props.exploreSlot !== undefined) {
        return <>{props.exploreSlot}</>;
      }
      return (
        <section className={styles.placeholderCard} aria-label="Explore placeholder">
          <h1 className={styles.placeholderTitle}>Explore</h1>
          <p className={styles.placeholderCopy}>
            Browse by room, vendor combo, or contact — coming next. Use Quick Search (⌘K) or tap any
            chip in Focus to inspect them now.
          </p>
          <div className={styles.placeholderActions}>
            <button
              type="button"
              className={`${styles.placeholderButton} ${styles.placeholderButtonPrimary}`}
              onClick={() => navigatePillar("focus")}
            >
              Back to Focus
            </button>
            <button
              type="button"
              className={styles.placeholderButton}
              onClick={() => openQuickSearch()}
            >
              Open Quick Search
            </button>
          </div>
        </section>
      );
    }

    if (route.pillar === "graph") {
      if (props.graphSlot !== undefined) {
        return <>{props.graphSlot}</>;
      }
      return (
        <section className={styles.placeholderCard} aria-label="Graph placeholder">
          <h1 className={styles.placeholderTitle}>Graph</h1>
          <p className={styles.placeholderCopy}>
            Dependency map — coming next. Tap any item in Focus to see what blocks it and what it
            unlocks.
          </p>
          <div className={styles.placeholderActions}>
            <button
              type="button"
              className={`${styles.placeholderButton} ${styles.placeholderButtonPrimary}`}
              onClick={() => navigatePillar("focus")}
            >
              Back to Focus
            </button>
            <button
              type="button"
              className={styles.placeholderButton}
              onClick={() => openQuickSearch()}
            >
              Open Quick Search
            </button>
          </div>
        </section>
      );
    }

    return <>{props.children}</>;
  };

  const renderMainContent = (): React.JSX.Element => {
    if (bootStatus === "loading") {
      return (
        <section
          className={styles.skeletonWrap}
          aria-busy="true"
          aria-label="Loading household data"
        >
          <StageStatusPanel
            message="Opening your household…"
            detail={
              bootSlow
                ? "Still opening your household — if CasaOps is open in another window, this may take a moment…"
                : null
            }
          />
          <div className={styles.skeletonHeader} aria-hidden="true" />
          <div className={styles.skeletonRow} aria-hidden="true" />
          <div className={styles.skeletonRow} aria-hidden="true" />
          <div className={styles.skeletonRow} aria-hidden="true" />
        </section>
      );
    }

    if (isShowingInitialSyncCard) {
      return (
        <section className={styles.initialSyncCard} aria-label="Loading your household">
          <h1 className={styles.initialSyncHeadline}>Loading your household</h1>
          <StageStatusPanel
            message={getInitialSyncStageMessage(sync.activity_phase)}
            detail={
              initialSyncStalled
                ? "Still connecting — waiting for a response on this connection…"
                : "This usually takes a few seconds."
            }
          />
          {initialSyncStalled ? (
            <div className={styles.initialSyncStallSection}>
              <p className={styles.initialSyncReassurance}>
                Work here for now — your Cloud household won&apos;t be overwritten. If you add items
                before Cloud loads, CasaOps will let you compare both versions first.
              </p>
              <div className={styles.initialSyncActions}>
                <button
                  type="button"
                  className={`${styles.placeholderButton} ${styles.placeholderButtonPrimary}`}
                  onClick={() => {
                    setInitialSyncStalled(false);
                    setStallTimerNonce((n) => n + 1);
                    setInitialSyncDismissedForAttempt(false);
                    void retryInitialSync();
                  }}
                >
                  Try Again
                </button>
                <button
                  type="button"
                  className={styles.placeholderButton}
                  onClick={() => {
                    setInitialSyncDismissedForAttempt(true);
                    setInitialSyncPaused(false);
                  }}
                >
                  Use Offline for Now
                </button>
                <button
                  type="button"
                  className={styles.initialSyncMutedButton}
                  onClick={() => openSyncModal("sign_out")}
                >
                  Sign Out
                </button>
              </div>
            </div>
          ) : null}
        </section>
      );
    }

    const pausedReason = initialSyncPaused
      ? getInitialSyncPausedReason(sync.last_error, sync.is_online)
      : null;
    const isOfflinePause = !sync.is_online || sync.last_error?.code === "OFFLINE";

    return (
      <>
        {initialSyncPaused ? (
          <section className={styles.initialSyncPausedCard} role="alert">
            <h2 className={styles.initialSyncPausedTitle}>Initial Sync Paused</h2>
            <p className={styles.initialSyncPausedCopy}>
              Couldn&apos;t finish loading your household from Cloud Sync.
              {pausedReason !== null ? ` ${pausedReason}` : ""}
            </p>
            <p className={styles.initialSyncPausedReassurance}>
              {isOfflinePause
                ? "Work here for now — your Cloud household won't be overwritten. If you add items before Cloud loads, CasaOps will let you compare both versions first, and Cloud Sync will check again automatically when you're back online."
                : "Work here for now — your Cloud household won't be overwritten. If you add items before Cloud loads, CasaOps will let you compare both versions first — tap Try Again whenever you're ready."}
            </p>
            <div className={styles.initialSyncActions}>
              <button
                type="button"
                className={`${styles.placeholderButton} ${styles.placeholderButtonPrimary}`}
                onClick={() => {
                  setInitialSyncPaused(false);
                  setInitialSyncDismissedForAttempt(false);
                  if (sync.active_household === null) {
                    void checkSyncAccessAgain();
                  } else {
                    void syncNow();
                  }
                }}
              >
                Try Again
              </button>
              <button
                type="button"
                className={styles.placeholderButton}
                onClick={() => {
                  setInitialSyncPaused(false);
                  setInitialSyncDismissedForAttempt(true);
                }}
              >
                Use Offline for Now
              </button>
              <button
                type="button"
                className={styles.initialSyncPausedMutedButton}
                onClick={() => openSyncModal("sign_out")}
              >
                Sign Out
              </button>
            </div>
          </section>
        ) : null}
        {renderPillarContent()}
      </>
    );
  };

  return (
    <div className={styles.shell}>
      {isDesktop ? (
        <aside className={styles.rail}>
          <div className={styles.brand}>CasaOps</div>
          <button
            type="button"
            className={styles.captureRailButton}
            disabled={isCaptureSuppressed}
            onClick={() => openCapture(buildShellCaptureContext())}
          >
            <span className={styles.captureLabel}>
              <Plus size={18} aria-hidden="true" />
              <span>Capture</span>
            </span>
            <span className={styles.kbdHint} aria-hidden="true">
              C
            </span>
          </button>
          <nav aria-label="Primary navigation" className={styles.railNav}>
            {NAV_ITEMS.map(({ pillar, label, icon: Icon }) => {
              const isActive = route.pillar === pillar;
              return (
                <div key={pillar} className={styles.railNavGroup}>
                  <button
                    type="button"
                    aria-current={isActive && pillar !== "explore" ? "page" : undefined}
                    className={`${styles.railNavButton} ${
                      isActive ? styles.railNavButtonActive : ""
                    }`}
                    onClick={() => navigatePillar(pillar)}
                  >
                    <Icon size={18} aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                  {pillar === "explore" && (
                    <ul className={styles.railSubNav} aria-label="Explore quick links">
                      {EXPLORE_SUB_PERSPECTIVES.map((perspective) => {
                        const subMeta = EXPLORE_PERSPECTIVE_META[perspective];
                        const isSubActive =
                          route.pillar === "explore" && route.explorePerspective === perspective;
                        return (
                          <li key={perspective}>
                            <a
                              href={`#/explore/${perspective}`}
                              aria-current={isSubActive ? "page" : undefined}
                              className={`${styles.railSubLink} ${
                                isSubActive ? styles.railSubLinkActive : ""
                              }`}
                              onClick={(event) => {
                                event.preventDefault();
                                navigateExplorePerspective(perspective);
                              }}
                            >
                              <span>{subMeta.label}</span>
                              <span className={styles.railSubCount}>
                                {exploreCounts[perspective]}
                              </span>
                            </a>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}
          </nav>
        </aside>
      ) : null}

      <div className={styles.contentColumn}>
        {isDesktop ? (
          <header className={styles.headerDesktop}>
            <button
              type="button"
              className={styles.searchBarTrigger}
              onClick={() => openQuickSearch()}
            >
              <span className={styles.searchTriggerInner}>
                <Search size={16} aria-hidden="true" />
                <span>Search everything…</span>
              </span>
              <span className={styles.kbdHint} aria-hidden="true">
                ⌘K
              </span>
            </button>
            <div className={styles.headerActions}>
              <button
                ref={headerBellRef}
                type="button"
                className={styles.desktopIconButton}
                aria-label="Reminder settings"
                title="Reminder settings"
                aria-expanded={reminderSettingsOpen}
                onClick={() => openReminderSettings(headerBellRef)}
              >
                <Bell size={18} aria-hidden="true" />
                {hasActiveBrowserAlerts ? (
                  <span className={styles.bellDot} aria-hidden="true" />
                ) : null}
              </button>
              <DataBackupMenu suppressActiveSpinner={isShowingInitialSyncCard} />
            </div>
            {showHeaderHairline ? (
              <IndeterminateProgressBar
                variant="hairline"
                label={headerProgressLabel}
                className={styles.headerProgressBar}
              />
            ) : null}
          </header>
        ) : (
          <header className={styles.headerMobile}>
            <h1 className={styles.mobileTitle}>CasaOps · {activePillarLabel}</h1>
            <div className={styles.headerActions}>
              <button
                type="button"
                className={styles.mobileIconButton}
                aria-label="Quick Search"
                onClick={() => openQuickSearch()}
              >
                <Search size={18} aria-hidden="true" />
              </button>
              <button
                ref={headerBellRef}
                type="button"
                className={styles.mobileIconButton}
                aria-label="Reminder settings"
                title="Reminder settings"
                aria-expanded={reminderSettingsOpen}
                onClick={() => openReminderSettings(headerBellRef)}
              >
                <Bell size={18} aria-hidden="true" />
                {hasActiveBrowserAlerts ? (
                  <span className={styles.bellDot} aria-hidden="true" />
                ) : null}
              </button>
              <DataBackupMenu suppressActiveSpinner={isShowingInitialSyncCard} />
            </div>
            {showHeaderHairline ? (
              <IndeterminateProgressBar
                variant="hairline"
                label={headerProgressLabel}
                className={styles.headerProgressBar}
              />
            ) : null}
          </header>
        )}

        <div className={styles.banners}>
          {databaseVersionChanged ? (
            <div className={`${styles.banner} ${styles.bannerDanger}`} role="alert">
              <p className={styles.bannerMessage}>
                CasaOps was updated in another tab. Reload this page to continue safely.
              </p>
              <div className={styles.bannerActions}>
                <button
                  type="button"
                  className={styles.bannerButton}
                  onClick={() => {
                    window.location.reload();
                  }}
                >
                  Reload
                </button>
              </div>
            </div>
          ) : null}

          {unsavedState !== null ? (
            <div className={`${styles.banner} ${styles.bannerDanger}`} role="alert">
              <p className={styles.bannerMessage}>
                {unsavedState.pendingRemoteRevision !== null
                  ? getUnsavedStateCopy(unsavedState.reason).conflictBannerMessage
                  : getUnsavedStateCopy(unsavedState.reason).bannerMessage}
              </p>
              <div className={styles.bannerActions}>
                <button
                  type="button"
                  className={styles.bannerButton}
                  onClick={() => {
                    void retrySaveUnsaved();
                  }}
                >
                  Retry Save
                </button>
                <button
                  type="button"
                  className={styles.bannerButton}
                  onClick={() => {
                    downloadUnsavedBackup();
                  }}
                >
                  Download Unsaved Backup
                </button>
                <button
                  type="button"
                  className={styles.bannerButton}
                  onClick={requestDiscardUnsaved}
                >
                  Discard &amp; Reload
                </button>
              </div>
            </div>
          ) : null}

          {backgroundImportUploadNotice !== null ? (
            <div
              className={`${styles.banner} ${
                backgroundImportUploadNotice.kind === "retryable"
                  ? styles.bannerWarning
                  : styles.bannerDanger
              }`}
              role="alert"
            >
              <p className={styles.bannerMessage}>
                {backgroundImportUploadNotice.kind === "retryable"
                  ? "Household backup saved on this device — Cloud Sync is paused."
                  : backgroundImportUploadNotice.kind === "payload_too_large"
                    ? "Household backup saved on this device, but exceeds Cloud Sync's 900 KB limit. Shorten long notes or remove old items to resume Cloud Sync."
                    : backgroundImportUploadNotice.errorMessage
                      ? `Household backup saved on this device — Cloud Sync couldn't upload yet. ${backgroundImportUploadNotice.errorMessage}`
                      : "Household backup saved on this device — Cloud Sync couldn't upload yet."}
              </p>
              <div className={styles.bannerActions}>
                {backgroundImportUploadNotice.kind === "retryable" ? (
                  <button
                    type="button"
                    className={styles.bannerButton}
                    onClick={() => {
                      markBackgroundImportUpload();
                      setPostImportConflictContext(true);
                      void syncNow();
                    }}
                  >
                    Retry Upload
                  </button>
                ) : (
                  <button
                    type="button"
                    className={styles.bannerButton}
                    onClick={requestOpenDataBackupMenu}
                  >
                    Open Data &amp; Sync
                  </button>
                )}
                <button
                  type="button"
                  className={styles.bannerButton}
                  onClick={dismissBackgroundImportUploadNotice}
                >
                  Dismiss
                </button>
              </div>
            </div>
          ) : null}

          {showReturningReconnectBanner ? (
            <div className={`${styles.banner} ${styles.bannerWarning}`} role="alert">
              <p className={styles.bannerMessage}>
                Showing saved household — couldn&apos;t reach Cloud Sync.
              </p>
              <div className={styles.bannerActions}>
                <button
                  type="button"
                  className={styles.bannerButton}
                  onClick={() => {
                    void syncNow();
                  }}
                >
                  Retry Sync
                </button>
                <button
                  type="button"
                  className={styles.bannerButton}
                  onClick={() => {
                    setReconnectBannerDismissed(true);
                  }}
                >
                  Dismiss
                </button>
              </div>
            </div>
          ) : null}

          {persistenceMode === "volatile" ? (
            <div className={`${styles.banner} ${styles.bannerWarning}`} role="status">
              <p className={styles.bannerMessage}>
                {isEmpty
                  ? "Temporary browser session — items stay in this tab only."
                  : "Temporary browser session — export JSON to save your changes."}
              </p>
              {!isEmpty ? (
                <div className={styles.bannerActions}>
                  <button
                    type="button"
                    className={styles.bannerButton}
                    onClick={() => {
                      void exportBackupJson();
                    }}
                  >
                    Export JSON
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {errorNotice !== null ? (
            <div className={`${styles.banner} ${styles.bannerDanger}`} role="alert">
              <p className={styles.bannerMessage}>{errorNotice}</p>
              <div className={styles.bannerActions}>
                <button
                  type="button"
                  className={styles.bannerButton}
                  aria-label="Dismiss error"
                  onClick={dismissErrorNotice}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}
        </div>

        <main className={`${styles.main} ${!isDesktop ? styles.mainMobilePad : ""}`}>
          {renderMainContent()}
        </main>
      </div>

      {!isDesktop && !isRefinementNoteFocused ? (
        <>
          {bootStatus !== "loading" && !isShowingInitialSyncCard ? (
            <button
              type="button"
              aria-label="Capture new item"
              disabled={databaseVersionChanged}
              className={`${styles.fab} ${refinement !== null ? styles.fabWithRefinement : ""}`}
              onClick={() => openCapture(buildShellCaptureContext())}
            >
              <Plus size={24} aria-hidden="true" />
            </button>
          ) : null}

          <nav aria-label="Primary navigation" className={styles.bottomNav}>
            {NAV_ITEMS.map(({ pillar, label, icon: Icon }) => {
              const isActive = route.pillar === pillar;
              return (
                <button
                  key={pillar}
                  type="button"
                  aria-current={isActive ? "page" : undefined}
                  className={`${styles.bottomNavButton} ${
                    isActive ? styles.bottomNavButtonActive : ""
                  }`}
                  onClick={() => navigatePillar(pillar)}
                >
                  <Icon size={20} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>
        </>
      ) : null}
    </div>
  );
}

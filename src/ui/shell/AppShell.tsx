import { CheckSquare, Compass, GitBranch, Plus, Search, X } from "lucide-react";
import type React from "react";
import { useCallback, useEffect } from "react";
import { getEntity } from "../../domain";
import type { CaptureContext } from "../capture/types";
import { EXPLORE_PERSPECTIVE_META } from "../format/labels";
import type { ExplorePerspective, PrimaryPillar } from "../routing/hashRouter";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import { useCasaOpsSync } from "../state/syncContext";
import styles from "./AppShell.module.css";
import { DataBackupMenu } from "./DataBackupMenu";

export interface AppShellProps {
  readonly exploreSlot?: React.ReactNode;
  readonly graphSlot?: React.ReactNode;
  readonly children: React.ReactNode;
}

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

export function AppShell(props: AppShellProps): React.JSX.Element {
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
    refinement,
    isRefinementNoteFocused,
    persistenceMode,
    isEmpty,
    unsavedState,
    databaseVersionChanged,
    errorNotice,
    dismissErrorNotice,
    exportBackupJson,
    retrySaveUnsaved,
    downloadUnsavedBackup,
    requestDiscardUnsaved,
  } = useCasaOpsApp();

  const { isSyncModalOpen } = useCasaOpsSync();
  const isDesktop = useIsDesktop();
  const isModalActive =
    quickSearchOpen ||
    importModalOpen ||
    isSyncModalOpen ||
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
  }, [drawerStack, graph, route.pillar, route.focusSegment]);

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

      if (event.key.toLowerCase() === "c" && !databaseVersionChanged) {
        event.preventDefault();
        openCapture(buildShellCaptureContext());
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    isModalActive,
    openQuickSearch,
    openCapture,
    buildShellCaptureContext,
    databaseVersionChanged,
  ]);

  const activePillarLabel =
    route.pillar === "focus" ? "Focus" : route.pillar === "explore" ? "Explore" : "Graph";

  const renderMainContent = (): React.JSX.Element => {
    if (bootStatus === "loading") {
      return (
        <div
          role="status"
          className={styles.skeletonWrap}
          aria-busy="true"
          aria-label="Loading household data"
        >
          <div className={styles.skeletonHeader} />
          <div className={styles.skeletonRow} />
          <div className={styles.skeletonRow} />
          <div className={styles.skeletonRow} />
        </div>
      );
    }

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

  return (
    <div className={styles.shell}>
      {isDesktop ? (
        <aside className={styles.rail}>
          <div className={styles.brand}>CasaOps</div>
          <button
            type="button"
            className={styles.captureRailButton}
            disabled={databaseVersionChanged}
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
              <DataBackupMenu />
            </div>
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
              <DataBackupMenu />
            </div>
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
                  ? "Browser storage is full, and another tab saved newer changes — download an unsaved backup or discard & reload."
                  : "Browser storage is full — your latest change is not saved locally."}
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
          <button
            type="button"
            aria-label="Capture new item"
            disabled={databaseVersionChanged}
            className={`${styles.fab} ${refinement !== null ? styles.fabWithRefinement : ""}`}
            onClick={() => openCapture(buildShellCaptureContext())}
          >
            <Plus size={24} aria-hidden="true" />
          </button>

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

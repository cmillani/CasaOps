import type React from "react";
import { EXPLORE_PERSPECTIVE_META } from "../format/labels";
import type { ExplorePerspective } from "../routing/hashRouter";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import { BundleExplorerView } from "./BundleExplorerView";
import { ContactHubView } from "./ContactHubView";
import { DeliverableExplorerView } from "./DeliverableExplorerView";
import styles from "./ExploreHub.module.css";
import { GateExplorerView } from "./GateExplorerView";
import { SpaceExplorerView } from "./SpaceExplorerView";
import { TaskExplorerView } from "./TaskExplorerView";

const PERSPECTIVE_ORDER: readonly ExplorePerspective[] = [
  "spaces",
  "gates",
  "deliverables",
  "tasks",
  "bundles",
  "contacts",
];

const EMPTY_HOUSEHOLD_COPY: Record<ExplorePerspective, string> = {
  spaces:
    "No rooms or zones added yet — create your first Space or load the sample household to explore.",
  gates:
    "No gates or external blockers added yet — create your first Gate or load the sample household to explore.",
  deliverables:
    "No deliverables added yet — create your first Deliverable or load the sample household to explore.",
  tasks: "No tasks added yet — create your first Task or load the sample household to explore.",
  bundles:
    "No bundles added yet — create your first Bundle or load the sample household to explore.",
  contacts:
    "No contacts added yet — create your first Contact or load the sample household to explore.",
};

export function ExploreHub(): React.JSX.Element {
  const {
    route,
    navigateExplorePerspective,
    graph,
    isEmpty,
    openCreateModal,
    openCapture,
    openImportModal,
    loadSampleHousehold,
    databaseVersionChanged,
  } = useCasaOpsApp();
  const isDesktop = useIsDesktop();

  const perspective = route.explorePerspective;
  const meta = EXPLORE_PERSPECTIVE_META[perspective];

  const counts: Record<ExplorePerspective, number> = {
    spaces: Object.keys(graph.spaces).length,
    gates: Object.keys(graph.gates).length,
    deliverables: Object.keys(graph.deliverables).length,
    tasks: Object.keys(graph.tasks).length,
    bundles: Object.keys(graph.bundles).length,
    contacts: Object.keys(graph.contacts).length,
  };

  const handleCreatePrimary = () => {
    switch (perspective) {
      case "spaces":
        openCreateModal({ kind: "space", parentSpaceId: null });
        break;
      case "bundles":
        openCreateModal({ kind: "bundle" });
        break;
      case "contacts":
        openCreateModal({ kind: "contact" });
        break;
      case "gates":
        openCapture({ initialEntityType: "gate" });
        break;
      case "deliverables":
        openCapture({ initialEntityType: "deliverable" });
        break;
      case "tasks":
        openCapture({ initialEntityType: "task" });
        break;
    }
  };

  const renderPerspectiveView = (): React.JSX.Element => {
    switch (perspective) {
      case "spaces":
        return <SpaceExplorerView />;
      case "gates":
        return <GateExplorerView />;
      case "deliverables":
        return <DeliverableExplorerView />;
      case "tasks":
        return <TaskExplorerView />;
      case "bundles":
        return <BundleExplorerView />;
      case "contacts":
        return <ContactHubView />;
    }
  };

  const isCompactMobileMap =
    !isDesktop && perspective === "spaces" && route.spaceViewMode === "map" && !isEmpty;

  return (
    <div className={`${styles.hub} ${isCompactMobileMap ? styles.hubCompact : ""}`}>
      {!isDesktop && (
        <div
          role="tablist"
          aria-label="Explore entity types"
          className={isCompactMobileMap ? styles.mobileSwitcherStrip : styles.mobileSwitcherGrid}
        >
          {PERSPECTIVE_ORDER.map((id) => {
            const itemMeta = EXPLORE_PERSPECTIVE_META[id];
            const isSelected = perspective === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`${styles.mobileTab} ${isCompactMobileMap ? styles.mobileTabCompact : ""} ${isSelected ? styles.mobileTabActive : ""}`}
                onClick={() => navigateExplorePerspective(id)}
              >
                <span className={styles.mobileTabLabel}>{itemMeta.label}</span>
                <span className={styles.mobileTabCount}>{counts[id]}</span>
              </button>
            );
          })}
        </div>
      )}

      {isEmpty ? (
        <section role={!isDesktop ? "tabpanel" : undefined} aria-label={meta.label}>
          <header className={styles.emptyHeader}>
            <h1 className={styles.emptyHeaderTitle}>{meta.label}</h1>
            <p className={styles.emptyHeaderHint}>{meta.hint}</p>
          </header>

          <section className={styles.onboardingCard} aria-label="Empty household onboarding">
            <p className={styles.onboardingMessage}>{EMPTY_HOUSEHOLD_COPY[perspective]}</p>
            <div className={styles.onboardingActions}>
              <button
                type="button"
                className={styles.primaryButton}
                disabled={databaseVersionChanged}
                onClick={handleCreatePrimary}
              >
                + New {meta.singularLabel}
              </button>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={databaseVersionChanged}
                onClick={openImportModal}
              >
                Import JSON Backup
              </button>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={databaseVersionChanged}
                onClick={() => {
                  void loadSampleHousehold();
                }}
              >
                Load Sample Household
              </button>
            </div>
          </section>
        </section>
      ) : (
        <section
          role={!isDesktop ? "tabpanel" : undefined}
          aria-label={meta.label}
          className={styles.panelWrap}
        >
          {renderPerspectiveView()}
        </section>
      )}
    </div>
  );
}

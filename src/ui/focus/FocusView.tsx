import type React from "react";
import { useRef, useState } from "react";
import type { FocusSegment } from "../routing/hashRouter";
import { useCasaOpsApp } from "../state/context";
import { BlockedSegment } from "./BlockedSegment";
import { DoNowSegment } from "./DoNowSegment";
import styles from "./FocusView.module.css";
import { QuickContactSheet, type QuickContactTarget } from "./QuickContactSheet";
import { WaitingSegment } from "./WaitingSegment";

export function FocusView(): React.JSX.Element {
  const {
    bootStatus,
    persistenceMode,
    isEmpty,
    derived,
    route,
    navigateFocusSegment,
    openCapture,
    openImportModal,
    loadSampleHousehold,
    isDemoActive,
    isDemoBannerDismissed,
    dismissDemoBanner,
    clearSampleData,
  } = useCasaOpsApp();
  const [quickContactTarget, setQuickContactTarget] = useState<QuickContactTarget | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  if (bootStatus === "empty" || bootStatus === "volatile_empty" || isEmpty) {
    const isVolatile = bootStatus === "volatile_empty" || persistenceMode === "volatile";
    return (
      <section className={styles.onboardingCard} aria-label="Workspace onboarding">
        <h1 className={styles.onboardingHeadline}>Your household workspace is ready</h1>
        <p className={styles.onboardingCopy}>
          {isVolatile
            ? "Try CasaOps right away—track renovation tasks, physical deliverables, vendor follow-ups, and calendar gates. Export JSON before closing this temporary tab."
            : "Track renovation tasks, physical deliverables, vendor follow-ups, and calendar gates—100% offline on this device."}
        </p>
        <div className={styles.onboardingActions}>
          <button type="button" className={styles.primaryAction} onClick={() => openCapture()}>
            + Capture First Item
          </button>
          <button type="button" className={styles.secondaryAction} onClick={openImportModal}>
            Import JSON Backup
          </button>
          <button
            type="button"
            className={styles.tertiaryAction}
            onClick={() => {
              void loadSampleHousehold();
            }}
          >
            Load Sample Household
          </button>
          <p className={styles.demoNote}>
            Optional demo data — explore a synthetic renovation workspace and clear it anytime.
          </p>
        </div>
      </section>
    );
  }

  const activeSegment = route.focusSegment;
  const waitingOverdue = derived.focus_badges.waiting_overdue_count;
  const deferredConflicts = derived.focus_badges.deferred_conflict_count;

  const handleSelectSegment = (segment: FocusSegment) => {
    navigateFocusSegment(segment);
    if (typeof containerRef.current?.scrollTo === "function") {
      containerRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  return (
    <div ref={containerRef} className={styles.container}>
      {isDemoActive && !isDemoBannerDismissed ? (
        <div className={styles.demoBanner} role="status">
          <span>Sample household (demo)</span>
          <div className={styles.demoActions}>
            <button
              type="button"
              className={styles.demoLinkButton}
              onClick={() => {
                void clearSampleData();
              }}
            >
              Clear sample data
            </button>
            <button
              type="button"
              className={styles.demoDismissButton}
              aria-label="Dismiss sample data banner"
              onClick={dismissDemoBanner}
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      <div className={styles.tablist} role="tablist" aria-label="Focus queues">
        <button
          type="button"
          role="tab"
          aria-selected={activeSegment === "do-now"}
          className={`${styles.tab} ${activeSegment === "do-now" ? (styles.tabSelected ?? "") : ""}`}
          onClick={() => handleSelectSegment("do-now")}
        >
          Do Now
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeSegment === "waiting"}
          aria-label={waitingOverdue > 0 ? `Waiting, ${waitingOverdue} overdue` : "Waiting"}
          className={`${styles.tab} ${activeSegment === "waiting" ? (styles.tabSelected ?? "") : ""}`}
          onClick={() => handleSelectSegment("waiting")}
        >
          <span>Waiting</span>
          {waitingOverdue > 0 ? (
            <span className={styles.alertBadge}>{waitingOverdue} overdue</span>
          ) : null}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeSegment === "blocked"}
          aria-label={
            deferredConflicts > 0
              ? `Blocked and Parked, ${deferredConflicts} conflicts`
              : "Blocked & Parked"
          }
          className={`${styles.tab} ${activeSegment === "blocked" ? (styles.tabSelected ?? "") : ""}`}
          onClick={() => handleSelectSegment("blocked")}
        >
          <span>Blocked &amp; Parked</span>
          {deferredConflicts > 0 ? (
            <span className={styles.alertBadge}>{deferredConflicts} conflicts</span>
          ) : null}
        </button>
      </div>

      <div role="tabpanel">
        {activeSegment === "do-now" ? (
          <DoNowSegment onOpenQuickContact={setQuickContactTarget} />
        ) : activeSegment === "waiting" ? (
          <WaitingSegment onOpenQuickContact={setQuickContactTarget} />
        ) : (
          <BlockedSegment />
        )}
      </div>

      <QuickContactSheet target={quickContactTarget} onClose={() => setQuickContactTarget(null)} />
    </div>
  );
}

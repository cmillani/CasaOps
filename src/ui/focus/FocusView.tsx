import type React from "react";
import { useRef, useState } from "react";
import type { CalendarToggleBadge } from "../../domain";
import { CalendarView } from "../calendar/CalendarView";
import { ProgressSpinner } from "../components/ProgressIndicator";
import { DailyReminderBanner } from "../reminders/DailyReminderBanner";
import { RoutinesView } from "../routines/RoutinesView";
import type { FocusSegment } from "../routing/hashRouter";
import { useCasaOpsApp } from "../state/context";
import { useCasaOpsSync } from "../state/syncContext";
import { BlockedSegment } from "./BlockedSegment";
import { DoNowSegment } from "./DoNowSegment";
import styles from "./FocusView.module.css";
import { QuickContactSheet, type QuickContactTarget } from "./QuickContactSheet";
import { WaitingSegment } from "./WaitingSegment";

function getCalendarBadgeClassName(tone: CalendarToggleBadge["tone"]): string {
  switch (tone) {
    case "overdue":
      return styles.calendarBadgeOverdue ?? "";
    case "nudge":
      return styles.calendarBadgeNudge ?? "";
    case "calendar":
      return styles.calendarBadgeToday ?? "";
  }
}

export function FocusView(): React.JSX.Element {
  const {
    bootStatus,
    persistenceMode,
    isEmpty,
    derived,
    today,
    route,
    navigateFocusSegment,
    navigateFocusQueues,
    navigateFocusCalendar,
    navigateFocusRoutines,
    setCalendarStart,
    openCapture,
    openImportModal,
    loadSampleHousehold,
    isDemoActive,
    isDemoBannerDismissed,
    dismissDemoBanner,
    clearSampleData,
    reminderPrefs,
    reminderLedger,
    reminderEvaluation,
    reminderPermission,
    openReminderSettings,
    dismissDailyReminderBanner,
    rescheduleCalendarCard,
    scheduleExistingTask,
    clearCalendarCheckIn,
  } = useCasaOpsApp();
  const { sync, isConfigured, isConnected, isSignedIn, signInSync, cancelSignIn } =
    useCasaOpsSync();
  const [quickContactTarget, setQuickContactTarget] = useState<QuickContactTarget | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const showSignInCta = isConfigured && !isSignedIn;
  const isSigningIn = sync.status === "connecting" && sync.activity_phase === "signing_in";
  const canCancelSignIn = isSigningIn && sync.user === null;
  const isSampleBlocked = isConnected || isSignedIn;
  const signInErrorMessage =
    showSignInCta && sync.last_error !== null ? sync.last_error.message : null;

  const isEmptyState = bootStatus === "empty" || bootStatus === "volatile_empty" || isEmpty;

  if (isEmptyState) {
    const isVolatile = bootStatus === "volatile_empty" || persistenceMode === "volatile";
    return (
      <section className={styles.onboardingCard} aria-label="Workspace onboarding">
        <h1 className={styles.onboardingHeadline}>Your household workspace is ready</h1>
        <p className={styles.onboardingCopy}>
          {isVolatile
            ? "Try CasaOps right away—track renovation tasks, physical deliverables, vendor follow-ups, and calendar gates. Export JSON before closing this temporary tab."
            : showSignInCta
              ? "Works offline on this device — or sign in with Google to sync your household across devices."
              : "Track renovation tasks, physical deliverables, vendor follow-ups, and calendar gates—100% offline on this device."}
        </p>
        <div className={styles.onboardingActions}>
          <button type="button" className={styles.primaryAction} onClick={() => openCapture()}>
            + Capture First Item
          </button>
          {showSignInCta ? (
            <>
              <button
                type="button"
                className={styles.secondaryAction}
                disabled={isSigningIn}
                onClick={() => {
                  void signInSync();
                }}
              >
                {isSigningIn ? (
                  <>
                    <ProgressSpinner size="sm" />
                    <span>Signing in…</span>
                  </>
                ) : (
                  "Sign in with Google to load your household"
                )}
              </button>
              {isSigningIn ? (
                <div className={styles.signInStatusRow} role="status" aria-live="polite">
                  <span className={styles.signInStatusText}>Waiting for Google sign-in…</span>
                  {canCancelSignIn ? (
                    <button
                      type="button"
                      className={styles.cancelSignInButton}
                      onClick={cancelSignIn}
                    >
                      Cancel
                    </button>
                  ) : null}
                </div>
              ) : null}
              {signInErrorMessage !== null ? (
                <p className={styles.syncErrorAlert} role="alert">
                  {signInErrorMessage}
                </p>
              ) : null}
            </>
          ) : null}
          <button type="button" className={styles.secondaryAction} onClick={openImportModal}>
            Import JSON Backup
          </button>
          <button
            type="button"
            className={styles.tertiaryAction}
            disabled={isSampleBlocked}
            onClick={() => {
              if (isSampleBlocked) {
                return;
              }
              void loadSampleHousehold();
            }}
          >
            Load Sample Household
          </button>
          <p className={styles.demoNote}>
            {isSampleBlocked
              ? "Sample household is unavailable while signed in to Cloud Sync so demo data never overwrites your household."
              : "Optional demo data — explore a synthetic renovation workspace and clear it anytime."}
          </p>
        </div>
      </section>
    );
  }

  const isQueuesMode = route.focusMode === "queues";
  const isCalendarMode = route.focusMode === "calendar";
  const isRoutinesMode = route.focusMode === "routines";
  const activeSegment = route.focusSegment;
  const waitingOverdue = derived.focus_badges.waiting_overdue_count;
  const deferredConflicts = derived.focus_badges.deferred_conflict_count;
  const calendarBadge = reminderEvaluation.calendar_toggle_badge;
  const showDailyReminderBanner =
    isQueuesMode &&
    reminderEvaluation.in_app_items.length > 0 &&
    reminderEvaluation.digest_headline !== null &&
    !reminderLedger.banner_dismissed;
  const hasActiveBrowserAlerts =
    reminderPermission === "granted" && reminderPrefs.browser_notifications_enabled;

  const handleSelectSegment = (segment: FocusSegment) => {
    navigateFocusSegment(segment);
    if (typeof containerRef.current?.scrollTo === "function") {
      containerRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  return (
    <div
      ref={containerRef}
      className={
        isCalendarMode ? `${styles.container} ${styles.containerCalendar ?? ""}` : styles.container
      }
    >
      {isDemoActive && !isDemoBannerDismissed ? (
        <div className={styles.demoBannerWrap}>
          <div className={styles.demoBanner} role="status">
            <span>Sample household (demo)</span>
            <div className={styles.demoActions}>
              {showSignInCta ? (
                <button
                  type="button"
                  className={styles.demoSignInButton}
                  disabled={isSigningIn}
                  onClick={() => {
                    void signInSync();
                  }}
                >
                  {isSigningIn ? (
                    <>
                      <ProgressSpinner size="sm" />
                      <span>Signing in…</span>
                    </>
                  ) : (
                    "Sign in with Google to load your household"
                  )}
                </button>
              ) : null}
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
          {showSignInCta && isSigningIn ? (
            <div className={styles.signInStatusRow} role="status" aria-live="polite">
              <span className={styles.signInStatusText}>Waiting for Google sign-in…</span>
              {canCancelSignIn ? (
                <button type="button" className={styles.cancelSignInButton} onClick={cancelSignIn}>
                  Cancel
                </button>
              ) : null}
            </div>
          ) : null}
          {signInErrorMessage !== null ? (
            <p className={styles.syncErrorAlert} role="alert">
              {signInErrorMessage}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className={styles.modeTablist} role="tablist" aria-label="Focus views">
        <button
          type="button"
          role="tab"
          aria-selected={isQueuesMode}
          className={`${styles.modeTab} ${isQueuesMode ? (styles.tabSelected ?? "") : ""}`}
          onClick={navigateFocusQueues}
        >
          <span>Queues</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={isCalendarMode}
          aria-label={calendarBadge !== null ? `Calendar, ${calendarBadge.text}` : "Calendar"}
          className={`${styles.modeTab} ${isCalendarMode ? (styles.tabSelected ?? "") : ""}`}
          onClick={() => navigateFocusCalendar()}
        >
          <span>Calendar</span>
          {calendarBadge !== null ? (
            <span
              className={`${styles.calendarBadge} ${getCalendarBadgeClassName(calendarBadge.tone)}`}
            >
              {calendarBadge.text}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={isRoutinesMode}
          className={`${styles.modeTab} ${isRoutinesMode ? (styles.tabSelected ?? "") : ""}`}
          onClick={() => navigateFocusRoutines()}
        >
          <span>Routines</span>
        </button>
      </div>

      {showDailyReminderBanner && reminderEvaluation.digest_headline !== null ? (
        <DailyReminderBanner
          headline={reminderEvaluation.digest_headline}
          onOpenCalendar={() => navigateFocusCalendar({ start: null })}
          onDismiss={dismissDailyReminderBanner}
        />
      ) : null}

      {isCalendarMode ? (
        <div role="tabpanel" aria-label="Calendar" className={styles.tabpanel}>
          <CalendarView
            windowStart={route.calendarStart ?? today}
            onChangeWindowStart={(nextStart) =>
              setCalendarStart(nextStart === today ? null : nextStart, { replace: true })
            }
            onOpenReminders={openReminderSettings}
            onOpenCaptureForDate={(date) =>
              openCapture({
                initialEntityType: "task",
                initialScheduledDate: date,
                sourceView: "focus_calendar",
              })
            }
            onReturnToQueues={navigateFocusQueues}
            onRescheduleCard={rescheduleCalendarCard}
            onScheduleExistingTask={scheduleExistingTask}
            onClearCheckIn={clearCalendarCheckIn}
            hasActiveBrowserAlerts={hasActiveBrowserAlerts}
          />
        </div>
      ) : isRoutinesMode ? (
        <div role="tabpanel" aria-label="Routines" className={styles.tabpanel}>
          <RoutinesView />
        </div>
      ) : (
        <>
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
                  ? `Blocked and Parked, ${deferredConflicts} ${deferredConflicts === 1 ? "conflict" : "conflicts"}`
                  : "Blocked & Parked"
              }
              className={`${styles.tab} ${activeSegment === "blocked" ? (styles.tabSelected ?? "") : ""}`}
              onClick={() => handleSelectSegment("blocked")}
            >
              <span>Blocked &amp; Parked</span>
              {deferredConflicts > 0 ? (
                <span className={styles.alertBadge}>
                  {deferredConflicts} {deferredConflicts === 1 ? "conflict" : "conflicts"}
                </span>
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
        </>
      )}

      <QuickContactSheet target={quickContactTarget} onClose={() => setQuickContactTarget(null)} />
    </div>
  );
}

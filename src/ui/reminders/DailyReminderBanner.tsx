import type React from "react";
import styles from "./DailyReminderBanner.module.css";

export interface DailyReminderBannerProps {
  readonly headline: string;
  readonly onOpenCalendar: () => void;
  readonly onDismiss: () => void;
}

export function DailyReminderBanner({
  headline,
  onOpenCalendar,
  onDismiss,
}: DailyReminderBannerProps): React.JSX.Element {
  return (
    <section className={styles.banner} aria-label="Daily reminder summary">
      <div className={styles.content}>
        <svg
          className={styles.icon}
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="4" width="18" height="18" rx="2" />
          <line x1="16" y1="2" x2="16" y2="6" />
          <line x1="8" y1="2" x2="8" y2="6" />
          <line x1="3" y1="10" x2="21" y2="10" />
        </svg>
        <p className={styles.headline}>{headline}</p>
      </div>
      <div className={styles.actions}>
        <button type="button" className={styles.primaryButton} onClick={onOpenCalendar}>
          Open Calendar
        </button>
        <button
          type="button"
          className={styles.dismissButton}
          onClick={onDismiss}
          title="Dismiss for today"
        >
          Dismiss
        </button>
      </div>
    </section>
  );
}

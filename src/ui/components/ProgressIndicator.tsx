import type React from "react";
import styles from "./ProgressIndicator.module.css";

export type ProgressSpinnerSize = "sm" | "md" | "lg";
export type ProgressSpinnerTone = "inherit" | "info" | "accent";

export interface ProgressSpinnerProps {
  readonly size?: ProgressSpinnerSize;
  readonly tone?: ProgressSpinnerTone;
  readonly className?: string;
}

export type IndeterminateProgressBarVariant = "hairline" | "inline";

export interface IndeterminateProgressBarProps {
  readonly variant: IndeterminateProgressBarVariant;
  readonly label: string;
  readonly className?: string;
}

export interface StageStatusPanelProps {
  readonly message: string;
  readonly detail?: string | null;
  readonly showBar?: boolean;
  readonly compact?: boolean;
  readonly className?: string;
}

function joinClassNames(...parts: readonly (string | undefined | false)[]): string {
  return parts
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ");
}

const SPINNER_SIZE_CLASS: Record<ProgressSpinnerSize, string | undefined> = {
  sm: styles.spinnerSm,
  md: styles.spinnerMd,
  lg: styles.spinnerLg,
};

const SPINNER_TONE_CLASS: Record<ProgressSpinnerTone, string | undefined> = {
  inherit: styles.toneInherit,
  info: styles.toneInfo,
  accent: styles.toneAccent,
};

export function ProgressSpinner({
  size = "sm",
  tone = "inherit",
  className,
}: ProgressSpinnerProps): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      data-size={size}
      data-tone={tone}
      className={joinClassNames(
        styles.spinner,
        SPINNER_SIZE_CLASS[size],
        SPINNER_TONE_CLASS[tone],
        className,
      )}
    >
      <svg
        className={styles.spinnerArc}
        data-spinner-variant="arc"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        focusable="false"
        aria-hidden="true"
      >
        <path d="M 12 3 A 9 9 0 1 1 3 12" />
      </svg>
      <svg
        className={styles.spinnerStatic}
        data-spinner-variant="reduced-motion"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable="false"
        aria-hidden="true"
      >
        <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
        <path d="M3 3v5h5" />
        <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
        <path d="M21 21v-5h-5" />
      </svg>
    </span>
  );
}

export function IndeterminateProgressBar({
  variant,
  label,
  className,
}: IndeterminateProgressBarProps): React.JSX.Element {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuetext={label}
      data-variant={variant}
      className={joinClassNames(
        styles.barTrack,
        variant === "hairline" ? styles.barHairline : styles.barInline,
        className,
      )}
    >
      <div className={styles.barFill} aria-hidden="true" />
    </div>
  );
}

export function StageStatusPanel({
  message,
  detail = null,
  showBar = true,
  compact = false,
  className,
}: StageStatusPanelProps): React.JSX.Element {
  const hasDetail = typeof detail === "string" && detail.length > 0;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-busy="true"
      data-compact={compact ? "true" : "false"}
      className={joinClassNames(
        styles.stagePanel,
        compact ? styles.stagePanelCompact : undefined,
        className,
      )}
    >
      <div className={styles.stageHeader}>
        <ProgressSpinner size="sm" tone="info" className={styles.stageSpinner} />
        <div className={styles.stageText}>
          <div className={styles.stageMessage}>{message}</div>
          {hasDetail ? (
            <div className={styles.stageDetail} data-stage-detail="true">
              {detail}
            </div>
          ) : null}
        </div>
      </div>
      {showBar ? <IndeterminateProgressBar variant="inline" label={message} /> : null}
    </div>
  );
}

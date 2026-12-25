import styles from "./PwaUpdateBanner.module.css";

export interface PwaUpdateBannerProps {
  readonly needRefresh: boolean;
  readonly offlineReady: boolean;
  readonly onApplyUpdate: () => void | Promise<void>;
  readonly onDismiss: () => void;
}

export function PwaUpdateBanner({
  needRefresh,
  offlineReady,
  onApplyUpdate,
  onDismiss,
}: PwaUpdateBannerProps) {
  if (!needRefresh && !offlineReady) {
    return null;
  }

  return (
    <aside className={styles.banner} role="status" aria-live="polite">
      <p className={styles.message}>
        {needRefresh
          ? "A new version of CasaOps is available."
          : "CasaOps is cached and ready to work offline."}
      </p>
      <div className={styles.actions}>
        {needRefresh ? (
          <>
            <button type="button" className={styles.primaryButton} onClick={onApplyUpdate}>
              Reload
            </button>
            <button type="button" className={styles.secondaryButton} onClick={onDismiss}>
              Later
            </button>
          </>
        ) : (
          <button type="button" className={styles.secondaryButton} onClick={onDismiss}>
            Dismiss
          </button>
        )}
      </div>
    </aside>
  );
}

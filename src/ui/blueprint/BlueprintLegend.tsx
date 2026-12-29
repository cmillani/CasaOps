import type React from "react";
import styles from "./BlueprintLegend.module.css";

export interface BlueprintLegendProps {
  readonly open: boolean;
  readonly suggestedRoomCount: number;
  readonly onClose: () => void;
  readonly onOpenReviewQueue: () => void;
}

export function BlueprintLegend({
  open,
  suggestedRoomCount,
  onClose,
  onOpenReviewQueue,
}: BlueprintLegendProps): React.JSX.Element | null {
  if (!open) {
    return null;
  }

  return (
    <section className={styles.legendCard} aria-label="Blueprint map legend">
      <div className={styles.header}>
        <h2 className={styles.title}>Map legend</h2>
        <button
          type="button"
          className={styles.closeButton}
          aria-label="Close legend"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      <p className={styles.scaleHint}>Most urgent open item: P0 … P3</p>

      <div className={styles.swatches}>
        <span className={styles.swatchItem}>
          <span className={`${styles.swatchBox} ${styles.swatchP0}`} aria-hidden="true" />
          P0
        </span>
        <span className={styles.swatchItem}>
          <span className={`${styles.swatchBox} ${styles.swatchP1}`} aria-hidden="true" />
          P1
        </span>
        <span className={styles.swatchItem}>
          <span className={`${styles.swatchBox} ${styles.swatchP2}`} aria-hidden="true" />
          P2
        </span>
        <span className={styles.swatchItem}>
          <span className={`${styles.swatchBox} ${styles.swatchP3}`} aria-hidden="true" />
          P3
        </span>
        <span className={styles.swatchItem}>
          <span className={`${styles.swatchBox} ${styles.swatchNeutral}`} aria-hidden="true" />
          No open work
        </span>
      </div>

      <div className={styles.swatches}>
        <span className={styles.swatchItem}>
          <span className={styles.badgeSample} aria-hidden="true">
            3
          </span>
          Open count (99+ cap)
        </span>
        <span className={styles.swatchItem}>
          <span className={styles.blockedSample} aria-hidden="true">
            !
          </span>
          Has blocked items
        </span>
        <span className={styles.swatchItem}>
          <span className={styles.suggestedSample} aria-hidden="true" />
          Suggested
        </span>
        <span className={styles.swatchItem}>
          <span className={styles.reviewSample} aria-hidden="true">
            Review
          </span>
          Needs review
        </span>
      </div>

      {suggestedRoomCount > 0 && (
        <div className={styles.suggestedNotice} role="status">
          <span>
            {suggestedRoomCount} {suggestedRoomCount === 1 ? "room" : "rooms"} not counted until
            reviewed
          </span>
          <button type="button" className={styles.reviewLinkButton} onClick={onOpenReviewQueue}>
            Review now
          </button>
        </div>
      )}
    </section>
  );
}

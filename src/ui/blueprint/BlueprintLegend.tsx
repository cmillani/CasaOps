import type React from "react";
import styles from "./BlueprintLegend.module.css";

export interface BlueprintLegendProps {
  readonly open: boolean;
  readonly suggestedRoomCount: number;
  readonly suggestedComponentCount?: number;
  readonly needsReviewCount?: number;
  readonly onClose: () => void;
  readonly onOpenReviewQueue: () => void;
}

export function BlueprintLegend({
  open,
  suggestedRoomCount,
  suggestedComponentCount = 0,
  needsReviewCount = 0,
  onClose,
  onOpenReviewQueue,
}: BlueprintLegendProps): React.JSX.Element | null {
  if (!open) {
    return null;
  }

  const totalPendingReview = suggestedRoomCount + suggestedComponentCount + needsReviewCount;
  const breakdownParts: string[] = [];
  if (suggestedRoomCount > 0) {
    breakdownParts.push(`${suggestedRoomCount} ${suggestedRoomCount === 1 ? "room" : "rooms"}`);
  }
  if (suggestedComponentCount > 0) {
    breakdownParts.push(
      `${suggestedComponentCount} ${suggestedComponentCount === 1 ? "component" : "components"}`,
    );
  }
  if (needsReviewCount > 0) {
    breakdownParts.push(`${needsReviewCount} to re-check`);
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

      <p className={styles.scaleHint}>Urgency: P0 (highest) → P3 (lowest)</p>

      <div className={styles.swatches}>
        <span className={styles.swatchItem}>
          <span className={`${styles.swatchBox} ${styles.swatchP0}`} aria-hidden="true" />
          P0 Urgent
        </span>
        <span className={styles.swatchItem}>
          <span className={`${styles.swatchBox} ${styles.swatchP1}`} aria-hidden="true" />
          P1 High
        </span>
        <span className={styles.swatchItem}>
          <span className={`${styles.swatchBox} ${styles.swatchP2}`} aria-hidden="true" />
          P2 Normal
        </span>
        <span className={styles.swatchItem}>
          <span className={`${styles.swatchBox} ${styles.swatchP3}`} aria-hidden="true" />
          P3 Low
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
          Open work count
        </span>
        <span className={styles.swatchItem}>
          <span className={styles.blockedSample} aria-hidden="true">
            !
          </span>
          Blocked work
        </span>
        <span className={styles.swatchItem}>
          <span className={styles.suggestedSample} aria-hidden="true" />
          Suggested (unconfirmed)
        </span>
        <span className={styles.swatchItem}>
          <span className={styles.reviewSample} aria-hidden="true">
            Review
          </span>
          Needs check
        </span>
      </div>

      {(suggestedRoomCount > 0 || totalPendingReview > 0) && (
        <div className={styles.suggestedNotice} role="status">
          <span>
            {suggestedRoomCount > 0
              ? `${suggestedRoomCount} ${suggestedRoomCount === 1 ? "room" : "rooms"} not counted until reviewed`
              : `${totalPendingReview} to review`}
            {breakdownParts.length > 1 ? ` (${breakdownParts.join(", ")})` : ""}
          </span>
          <button type="button" className={styles.reviewLinkButton} onClick={onOpenReviewQueue}>
            Review now
          </button>
        </div>
      )}
    </section>
  );
}

import type React from "react";
import { useEffect, useMemo, useState } from "react";
import {
  type CasaOpsGraph,
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  normalizeLabel,
  type Region,
  resolveFixtureSpace,
} from "../../domain";
import styles from "./BlueprintReviewQueue.module.css";

export interface BlueprintReviewQueueProps {
  readonly graph: CasaOpsGraph;
  readonly floorId: EntityId;
  readonly reviewRegions: readonly Region[];
  readonly activeRegionId: EntityId | null;
  readonly planReplacedBannerCount: number;
  readonly onDismissPlanReplacedBanner: () => void;
  readonly onOpenApplyDetection: () => void;
  readonly onFocusRegion: (regionId: EntityId) => void;
  readonly onConfirmSuggested: (regionId: EntityId, spaceId?: EntityId) => void;
  readonly onRejectSuggested: (regionId: EntityId) => void;
  readonly onKeepReviewed: (regionId: EntityId) => void;
  readonly onEditRegion: (regionId: EntityId) => void;
  readonly onDeleteReviewedRegion: (regionId: EntityId) => void;
  readonly onAcceptAll: () => void;
  readonly onClose: () => void;
}

export function BlueprintReviewQueue({
  graph,
  floorId: _floorId,
  reviewRegions,
  activeRegionId,
  planReplacedBannerCount,
  onDismissPlanReplacedBanner,
  onOpenApplyDetection,
  onFocusRegion,
  onConfirmSuggested,
  onRejectSuggested,
  onKeepReviewed,
  onEditRegion,
  onDeleteReviewedRegion,
  onAcceptAll,
  onClose,
}: BlueprintReviewQueueProps): React.JSX.Element | null {
  const [showAcceptAllDialog, setShowAcceptAllDialog] = useState(false);
  const [spacePickerRegion, setSpacePickerRegion] = useState<Region | null>(null);
  const [spaceQuery, setSpaceQuery] = useState("");

  useEffect(() => {
    if (!showAcceptAllDialog && spacePickerRegion === null) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      if (spacePickerRegion !== null) {
        setSpacePickerRegion(null);
      } else if (showAcceptAllDialog) {
        setShowAcceptAllDialog(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [showAcceptAllDialog, spacePickerRegion]);

  const activeIndex = useMemo(() => {
    if (reviewRegions.length === 0) {
      return -1;
    }
    if (activeRegionId !== null) {
      const idx = reviewRegions.findIndex((r) => r.id === activeRegionId);
      if (idx >= 0) {
        return idx;
      }
    }
    return 0;
  }, [reviewRegions, activeRegionId]);

  const activeRegion = activeIndex >= 0 ? reviewRegions[activeIndex] : undefined;

  const acceptAllSummary = useMemo(() => {
    let needsSpaceCount = 0;
    for (const region of reviewRegions) {
      if (region.status === "suggested" && region.kind === "component") {
        const resolved = resolveFixtureSpace(graph, region);
        if ("needs_space" in resolved) {
          needsSpaceCount += 1;
        }
      }
    }
    return {
      total: reviewRegions.length,
      applicable: reviewRegions.length - needsSpaceCount,
      needsSpaceCount,
    };
  }, [graph, reviewRegions]);

  const sortedSpaces = useMemo(() => {
    const queryNorm = normalizeLabel(spaceQuery);
    const list = Object.values(graph.spaces).filter((space) =>
      queryNorm.length === 0 ? true : normalizeLabel(space.title).includes(queryNorm),
    );
    list.sort((a, b) => {
      const cmp = compareStringsDeterministic(a.title.toLowerCase(), b.title.toLowerCase());
      return cmp !== 0 ? cmp : compareIds(a.id, b.id);
    });
    return list;
  }, [graph.spaces, spaceQuery]);

  if (reviewRegions.length === 0 && planReplacedBannerCount <= 0) {
    return null;
  }

  const handlePrev = () => {
    if (reviewRegions.length <= 1) return;
    const nextIdx = (activeIndex - 1 + reviewRegions.length) % reviewRegions.length;
    const target = reviewRegions[nextIdx];
    if (target !== undefined) {
      onFocusRegion(target.id);
    }
  };

  const handleNext = () => {
    if (reviewRegions.length <= 1) return;
    const nextIdx = (activeIndex + 1) % reviewRegions.length;
    const target = reviewRegions[nextIdx];
    if (target !== undefined) {
      onFocusRegion(target.id);
    }
  };

  const handleConfirmSuggestedClick = (region: Region) => {
    if (region.kind === "component") {
      const resolved = resolveFixtureSpace(graph, region);
      if ("needs_space" in resolved) {
        setSpaceQuery("");
        setSpacePickerRegion(region);
        return;
      }
      onConfirmSuggested(region.id, resolved.space_id);
      return;
    }
    onConfirmSuggested(region.id);
  };

  return (
    <div className={styles.container}>
      {planReplacedBannerCount > 0 && (
        <div className={styles.replacedBanner} role="status">
          <span className={styles.bannerText}>
            Plan replaced — review {planReplacedBannerCount}{" "}
            {planReplacedBannerCount === 1 ? "region" : "regions"}
          </span>
          <div className={styles.bannerActions}>
            <button type="button" className={styles.secondaryBtn} onClick={onOpenApplyDetection}>
              Apply detection file…
            </button>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={onDismissPlanReplacedBanner}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {activeRegion !== undefined && (
        <section className={styles.queueCard} aria-label="Detection review queue">
          <div className={styles.queueHeader}>
            <div className={styles.queueMeta}>
              <span className={styles.counter}>
                {activeIndex + 1} / {reviewRegions.length}
              </span>
            </div>
            <div className={styles.navGroup}>
              <button
                type="button"
                className={styles.compactNavBtn}
                aria-label="Previous"
                disabled={reviewRegions.length <= 1}
                onClick={handlePrev}
              >
                Prev
              </button>
              <button
                type="button"
                className={styles.compactNavBtn}
                aria-label="Next"
                disabled={reviewRegions.length <= 1}
                onClick={handleNext}
              >
                Next
              </button>
              <button
                type="button"
                className={styles.compactNavBtn}
                onClick={() => setShowAcceptAllDialog(true)}
              >
                Accept all
              </button>
              <button
                type="button"
                className={styles.compactCloseBtn}
                aria-label="Close"
                onClick={onClose}
              >
                ×
              </button>
            </div>
          </div>

          <div className={styles.regionSummary}>
            <div className={styles.regionTitleRow}>
              <h3 className={styles.regionTitle} title={activeRegion.label}>
                {activeRegion.label}
              </h3>
              {activeRegion.status === "suggested" ? (
                <span className={styles.tagSuggested}>Suggested</span>
              ) : (
                <span className={styles.tagNeedsReview}>Needs review</span>
              )}
            </div>
            <p className={styles.explanation}>
              {activeRegion.status === "suggested"
                ? "Detected automatically — confirm it's right"
                : "Plan changed — check this shape still fits."}
            </p>
          </div>

          <div className={styles.actionRow}>
            {activeRegion.status === "suggested" ? (
              <>
                <button
                  type="button"
                  className={styles.primaryBtn}
                  onClick={() => handleConfirmSuggestedClick(activeRegion)}
                >
                  Confirm
                </button>
                <button
                  type="button"
                  className={styles.dangerBtn}
                  onClick={() => onRejectSuggested(activeRegion.id)}
                >
                  Reject
                </button>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={() => onEditRegion(activeRegion.id)}
                >
                  Edit
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={styles.primaryBtn}
                  onClick={() => onKeepReviewed(activeRegion.id)}
                >
                  Keep
                </button>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={() => onEditRegion(activeRegion.id)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className={styles.dangerBtn}
                  onClick={() => onDeleteReviewedRegion(activeRegion.id)}
                >
                  Delete region
                </button>
              </>
            )}
          </div>
        </section>
      )}

      {showAcceptAllDialog && (
        <div className={styles.modalBackdrop} role="presentation">
          <div
            className={styles.modalCard}
            role="dialog"
            aria-modal="true"
            aria-labelledby="accept-all-review-title"
          >
            <h3 id="accept-all-review-title" className={styles.modalTitle}>
              Accept {acceptAllSummary.applicable} of {acceptAllSummary.total} regions?
            </h3>
            <p className={styles.modalBody}>
              Remaining suggested regions will be confirmed and needs-review regions will be kept.
              {acceptAllSummary.needsSpaceCount > 0
                ? ` ${acceptAllSummary.needsSpaceCount} need a room and will be skipped.`
                : ""}
            </p>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => setShowAcceptAllDialog(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.primaryBtn}
                onClick={() => {
                  setShowAcceptAllDialog(false);
                  onAcceptAll();
                }}
              >
                Confirm accept all
              </button>
            </div>
          </div>
        </div>
      )}

      {spacePickerRegion !== null && (
        <div className={styles.pickerBackdrop} role="presentation">
          <div
            className={styles.modalCard}
            role="dialog"
            aria-modal="true"
            aria-labelledby="review-space-picker-title"
          >
            <h3 id="review-space-picker-title" className={styles.modalTitle}>
              Pick a room for {spacePickerRegion.label}
            </h3>
            <input
              type="search"
              className={styles.searchInput}
              placeholder="Search spaces..."
              aria-label="Search spaces"
              value={spaceQuery}
              onChange={(event) => setSpaceQuery(event.target.value)}
            />
            <div className={styles.spaceList}>
              {sortedSpaces.map((space) => (
                <button
                  key={space.id}
                  type="button"
                  className={styles.spaceOption}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => {
                    const regionId = spacePickerRegion.id;
                    setSpacePickerRegion(null);
                    onConfirmSuggested(regionId, space.id);
                  }}
                >
                  <span className={styles.spaceOptionLabel} title={space.title}>
                    {space.title}
                  </span>
                </button>
              ))}
              {sortedSpaces.length === 0 && (
                <p className={styles.modalBody}>No matching spaces found.</p>
              )}
            </div>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => setSpacePickerRegion(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

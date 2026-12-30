import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  compareIds,
  type EntityId,
  getEntityRegions,
  getFloorUnroomedFixtures,
  getRegionRollup,
  type Region,
  type RegionRollup,
  resolveMapLink,
  sortRegionsReadingOrder,
} from "../../domain";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import {
  BlueprintCanvas,
  type BlueprintLayerVisibility,
  type BlueprintMapMode,
} from "./BlueprintCanvas";
import { BlueprintEditOverlay } from "./BlueprintEditOverlay";
import { BlueprintFloorDialogs } from "./BlueprintFloorDialogs";
import { BlueprintImportModal, type BlueprintImportModalMode } from "./BlueprintImportModal";
import { BlueprintLegend } from "./BlueprintLegend";
import { BlueprintLinkModeBar, type BlueprintLinkModeBarProps } from "./BlueprintLinkModeBar";
import styles from "./BlueprintMapView.module.css";
import { BlueprintRegionList } from "./BlueprintRegionList";
import { BlueprintRegionPanel } from "./BlueprintRegionPanel";
import { BlueprintReviewQueue } from "./BlueprintReviewQueue";
import { BlueprintToolbar } from "./BlueprintToolbar";
import {
  type ExistingLinkPickerState,
  type FloorDialogState,
  loadInitialLegendOpen,
  loadPersistedLayers,
  markLegendDismissed,
  resolveBlueprintMapRoute,
  savePersistedLayers,
  usePrefersReducedMotion,
} from "./blueprintMapHelpers";
import type { ViewportInsets } from "./viewportEngine";

export interface BlueprintMapViewProps {
  readonly openAddFloorOnMount?: boolean;
  readonly onConsumeAddFloorOnMount?: () => void;
}

export function BlueprintMapView({
  openAddFloorOnMount,
  onConsumeAddFloorOnMount,
}: BlueprintMapViewProps = {}): React.JSX.Element {
  const {
    graph,
    derived,
    route,
    mediaStore,
    mediaRevision,
    navigateToBlueprintMap,
    blueprintPickEntityId,
    startLinkOnMap,
    clearLinkOnMap,
    inspectEntity,
    openCapture,
    openImportMediaOnlyModal,
    addInSpaceEdge,
    removeInSpaceEdge,
    addTargetsEdge,
    removeTargetsEdge,
    addBlueprintFloor,
    replaceBlueprintFloorMedia,
    applyBlueprintDetection,
    renameBlueprintFloor,
    reorderBlueprintFloors,
    deleteBlueprintFloor,
    confirmBlueprintRegion,
    rejectBlueprintRegion,
    keepBlueprintRegion,
    acceptAllBlueprintReview,
    updateBlueprintRegionGeometry,
    updateBlueprintRegionMeta,
    deleteBlueprintRegion,
    createDrawnBlueprintRoom,
    createDrawnBlueprintComponent,
    bindBlueprintRoomToSpace,
    createFixtureForBlueprintRegion,
    moveBlueprintFixtureToSpace,
    refinement,
    undoLastAction,
    applyBlueprintMapLink,
  } = useCasaOpsApp();

  const isDesktop = useIsDesktop();
  const reducedMotion = usePrefersReducedMotion();
  const [editToolbarMountEl, setEditToolbarMountEl] = useState<HTMLDivElement | null>(null);
  const [dismissedMissingFloorId, setDismissedMissingFloorId] = useState<EntityId | null>(null);

  const sortedFloors = useMemo(
    () =>
      [...graph.floor_plans].sort((a, b) =>
        a.order !== b.order ? a.order - b.order : compareIds(a.id, b.id),
      ),
    [graph.floor_plans],
  );

  // Resolve active floor & focus from hash route, normalizing invalid/mismatched ids via replace (§4.2)
  const routeResolution = useMemo(
    () =>
      resolveBlueprintMapRoute(
        graph,
        sortedFloors,
        route.blueprintFloorId ?? null,
        route.blueprintFocusId ?? null,
      ),
    [graph, route.blueprintFloorId, route.blueprintFocusId, sortedFloors],
  );

  const { activeFloor, focus, invalidRoute, floorMismatchNormalized } = routeResolution;

  useEffect(() => {
    if (route.spaceViewMode !== "map") {
      return;
    }
    if (invalidRoute) {
      navigateToBlueprintMap({ floorId: null, focusId: null, replace: true });
    } else if (floorMismatchNormalized && activeFloor !== undefined) {
      navigateToBlueprintMap({
        floorId: activeFloor.id,
        focusId: route.blueprintFocusId ?? null,
        replace: true,
      });
    }
  }, [
    activeFloor,
    floorMismatchNormalized,
    invalidRoute,
    navigateToBlueprintMap,
    route.blueprintFocusId,
    route.spaceViewMode,
  ]);

  const [mode, setMode] = useState<BlueprintMapMode>("explore");
  const [layers, setLayers] = useState<BlueprintLayerVisibility>(loadPersistedLayers);
  const [legendOpen, setLegendOpen] = useState<boolean>(() =>
    isDesktop ? loadInitialLegendOpen() : false,
  );
  const [regionListOpen, setRegionListOpen] = useState<boolean>(false);
  const [reviewQueueOpen, setReviewQueueOpen] = useState<boolean>(false);
  const [reviewActiveRegionId, setReviewActiveRegionId] = useState<EntityId | null>(null);
  const [planReplacedBannerCount, setPlanReplacedBannerCount] = useState<number>(0);
  const [panelTab, setPanelTab] = useState<"details" | "unmapped">("details");
  const [mobileSheetOpen, setMobileSheetOpen] = useState<boolean>(false);
  const [editSelectedRegionId, setEditSelectedRegionId] = useState<EntityId | null>(null);
  const [importModalMode, setImportModalMode] = useState<BlueprintImportModalMode | null>(null);
  const [lastPdfSession, setLastPdfSession] = useState<{
    readonly file: File;
    readonly nextPage: number;
  } | null>(null);
  const [floorDialog, setFloorDialog] = useState<FloorDialogState>(null);
  const [existingLinkPicker, setExistingLinkPicker] = useState<ExistingLinkPickerState>(null);
  const [linkPendingPrompt, setLinkPendingPrompt] =
    useState<BlueprintLinkModeBarProps["pendingPrompt"]>(null);
  const [linkInlineError, setLinkInlineError] = useState<string | null>(null);

  // Media blob -> objectURL resolution with proper revocation
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [mediaLoadState, setMediaLoadState] = useState<"loading" | "ready" | "missing">("loading");
  const activeMediaId = activeFloor?.media.id ?? null;
  const activeMediaSha = activeFloor?.media.sha256 ?? null;

  useEffect(() => {
    if (activeMediaId === null || activeMediaSha === null) {
      setImageUrl(null);
      setMediaLoadState("missing");
      return;
    }
    setMediaLoadState("loading");
    let cancelled = false;
    let createdUrl: string | null = null;

    void (async () => {
      const res = await mediaStore.get(activeMediaId);
      if (cancelled) return;
      if (!res.ok || res.value === null || res.value.sha256 !== activeMediaSha) {
        setImageUrl(null);
        setMediaLoadState("missing");
        return;
      }
      if (typeof URL.createObjectURL === "function") {
        try {
          createdUrl = URL.createObjectURL(res.value.blob);
          setImageUrl(createdUrl);
          setMediaLoadState("ready");
        } catch {
          setImageUrl(`blob:${activeMediaId}`);
          setMediaLoadState("ready");
        }
      } else {
        setImageUrl(`blob:${activeMediaId}`);
        setMediaLoadState("ready");
      }
    })();

    return () => {
      cancelled = true;
      if (createdUrl !== null && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [activeMediaId, activeMediaSha, mediaRevision, mediaStore]);

  // Honor openAddFloorOnMount request (e.g. empty state CTA)
  useEffect(() => {
    if (openAddFloorOnMount) {
      const nextOrder =
        sortedFloors.length === 0 ? 0 : Math.max(...sortedFloors.map((f) => f.order)) + 1;
      setImportModalMode({
        kind: "add_floor",
        defaultOrder: nextOrder,
        ...(lastPdfSession !== null ? { initialPdfSession: lastPdfSession } : {}),
      });
      onConsumeAddFloorOnMount?.();
    }
  }, [lastPdfSession, onConsumeAddFloorOnMount, openAddFloorOnMount, sortedFloors]);

  // Auto-collapse legend whenever focus, review queue, pick mode, edit mode, or confirmed missing image is active (§8)
  const hasFocus = focus.kind !== "none";
  const shouldAutoCollapseLegend =
    hasFocus ||
    reviewQueueOpen ||
    blueprintPickEntityId !== null ||
    mode === "edit" ||
    mediaLoadState === "missing";
  useEffect(() => {
    if (shouldAutoCollapseLegend) {
      setLegendOpen(false);
    }
  }, [shouldAutoCollapseLegend]);

  // Open mobile sheet when focusing a region (unless review queue is open)
  const selectedRegionId: EntityId | null =
    focus.kind === "room" || focus.kind === "component" ? focus.regionId : null;

  useEffect(() => {
    if (!isDesktop && selectedRegionId !== null && !reviewQueueOpen) {
      setMobileSheetOpen(true);
      setPanelTab("details");
      if (typeof window !== "undefined" && window.scrollY > 0) {
        window.scrollTo({ top: 0 });
      }
    }
  }, [isDesktop, reviewQueueOpen, selectedRegionId]);

  // Clear pick mode transient state when exiting pick mode
  useEffect(() => {
    if (blueprintPickEntityId === null) {
      setLinkPendingPrompt(null);
      setLinkInlineError(null);
    }
  }, [blueprintPickEntityId]);

  // Measure mobile sheet overlap for accurate camera fitInsets (§8)
  const canvasFrameRef = useRef<HTMLDivElement | null>(null);
  const [fitInsets, setFitInsets] = useState<Partial<ViewportInsets>>({
    top: 12,
    bottom: 12,
    left: 12,
    right: 12,
  });

  const showMobilePanel =
    !isDesktop &&
    mode === "explore" &&
    !reviewQueueOpen &&
    blueprintPickEntityId === null &&
    (mobileSheetOpen || selectedRegionId !== null);

  useLayoutEffect(() => {
    const topInset = isDesktop ? 12 : 56;

    let bottomInset = 12;
    if (showMobilePanel) {
      const canvasRect = canvasFrameRef.current?.getBoundingClientRect();
      const sheetEl = document.querySelector<HTMLElement>('[aria-label="Blueprint region panel"]');
      const sheetRect = sheetEl?.getBoundingClientRect();
      if (canvasRect !== undefined && sheetRect !== undefined && sheetRect.height > 0) {
        bottomInset = Math.max(12, Math.round(canvasRect.bottom - sheetRect.top + 16));
      } else {
        bottomInset = 160;
      }
    }

    setFitInsets((prev) =>
      prev.top === topInset && prev.bottom === bottomInset
        ? prev
        : { top: topInset, bottom: bottomInset, left: 12, right: 12 },
    );
  }, [isDesktop, showMobilePanel, selectedRegionId, panelTab]);

  // Floor-scoped regions & derived rollups
  const floorRegions = useMemo(
    () =>
      activeFloor === undefined ? [] : graph.regions.filter((r) => r.floor_id === activeFloor.id),
    [activeFloor, graph.regions],
  );

  const rollupsByRegionId = useMemo<Readonly<Record<EntityId, RegionRollup>>>(() => {
    const map: Record<EntityId, RegionRollup> = {};
    for (const region of floorRegions) {
      if (region.status !== "suggested") {
        map[region.id] = getRegionRollup(graph, derived, region.id);
      }
    }
    return map;
  }, [derived, floorRegions, graph]);

  const reviewRegions = useMemo<readonly Region[]>(
    () =>
      sortRegionsReadingOrder(
        floorRegions.filter((r) => r.status === "suggested" || r.needs_review === true),
      ),
    [floorRegions],
  );

  const suggestedRoomCount = useMemo(
    () => floorRegions.filter((r) => r.kind === "room" && r.status === "suggested").length,
    [floorRegions],
  );

  const suggestedComponentCount = useMemo(
    () => floorRegions.filter((r) => r.kind === "component" && r.status === "suggested").length,
    [floorRegions],
  );

  const needsReviewCount = useMemo(
    () => floorRegions.filter((r) => r.status !== "suggested" && r.needs_review === true).length,
    [floorRegions],
  );

  const unroomedFixtures = useMemo(
    () => (activeFloor === undefined ? [] : getFloorUnroomedFixtures(graph, activeFloor.id)),
    [activeFloor, graph],
  );

  const otherFloorFocusCounts = useMemo(() => {
    if (focus.kind !== "item" || activeFloor === undefined) {
      return undefined;
    }
    const allMapped = getEntityRegions(graph, focus.entityId);
    const countsByFloor = new Map<EntityId, number>();
    for (const reg of allMapped) {
      if (reg.floor_id !== activeFloor.id) {
        countsByFloor.set(reg.floor_id, (countsByFloor.get(reg.floor_id) ?? 0) + 1);
      }
    }
    if (countsByFloor.size === 0) {
      return undefined;
    }
    return sortedFloors
      .filter((f) => countsByFloor.has(f.id))
      .map((f) => ({
        floorId: f.id,
        label: f.label,
        count: countsByFloor.get(f.id) ?? 0,
      }));
  }, [activeFloor, focus, graph, sortedFloors]);

  const handleChangeLayers = useCallback((next: BlueprintLayerVisibility) => {
    setLayers(next);
    savePersistedLayers(next);
  }, []);

  const handleToggleLegend = useCallback(() => {
    setLegendOpen((prev) => {
      if (prev) markLegendDismissed();
      return !prev;
    });
  }, []);

  const handleSelectFloor = useCallback(
    (floorId: EntityId) => {
      const nextFocus = focus.kind === "item" ? focus.entityId : null;
      navigateToBlueprintMap({ floorId, focusId: nextFocus, replace: false });
      setEditSelectedRegionId(null);
      setPlanReplacedBannerCount(0);
    },
    [focus, navigateToBlueprintMap],
  );

  const handleClearFocus = useCallback(() => {
    if (activeFloor === undefined) return;
    navigateToBlueprintMap({ floorId: activeFloor.id, focusId: null, replace: false });
    setMobileSheetOpen(false);
  }, [activeFloor, navigateToBlueprintMap]);

  const handleFocusRegion = useCallback(
    (regionId: EntityId) => {
      const reg = graph.regions.find((r) => r.id === regionId);
      if (reg === undefined) return;
      setRegionListOpen(false);
      navigateToBlueprintMap({ floorId: reg.floor_id, focusId: reg.id, replace: false });
      if (!isDesktop) {
        setMobileSheetOpen(true);
        setPanelTab("details");
      }
    },
    [graph.regions, isDesktop, navigateToBlueprintMap],
  );

  const handleSelectRegionOnCanvas = useCallback(
    (regionId: EntityId) => {
      if (mode === "edit") {
        setEditSelectedRegionId(regionId);
        return;
      }

      if (blueprintPickEntityId !== null) {
        const resolution = resolveMapLink(graph, blueprintPickEntityId, regionId);
        setLinkInlineError(null);

        if (resolution.action === "noop") {
          setLinkInlineError("Already linked to this region.");
          return;
        }
        if (resolution.action === "rejected") {
          setLinkInlineError(resolution.message);
          return;
        }
        if (resolution.action === "add_in_space") {
          void applyBlueprintMapLink({
            kind: "in_space",
            entity_id: resolution.entity_id,
            space_id: resolution.space_id,
          }).then((res) => {
            if (res.ok) {
              clearLinkOnMap();
            } else {
              setLinkInlineError(res.message);
            }
          });
          return;
        }
        if (resolution.action === "add_targets") {
          void applyBlueprintMapLink({
            kind: "targets",
            deliverable_id: resolution.deliverable_id,
            fixture_id: resolution.fixture_id,
          }).then((res) => {
            if (res.ok) {
              clearLinkOnMap();
            } else {
              setLinkInlineError(res.message);
            }
          });
          return;
        }
        if (resolution.action === "add_fulfills") {
          void applyBlueprintMapLink(
            {
              kind: "fulfills",
              task_id: resolution.task_id,
              deliverable_ids: [resolution.deliverable_id],
            },
            `Linked — ${resolution.disclosure}`,
          ).then((res) => {
            if (res.ok) {
              clearLinkOnMap();
            } else {
              setLinkInlineError(res.message);
            }
          });
          return;
        }
        if (resolution.action === "choose_fulfills") {
          setLinkPendingPrompt({
            kind: "choose_fulfills",
            fixtureId: resolution.fixture_id,
            candidateDeliverableIds: resolution.candidate_deliverable_ids,
            disclosure: resolution.disclosure,
          });
          return;
        }
        if (resolution.action === "prompt_create_or_room") {
          setLinkPendingPrompt({
            kind: "prompt_create_or_room",
            fixtureId: resolution.fixture_id,
            roomSpaceId: resolution.room_space_id,
            suggestedTitle: resolution.suggested_deliverable_title,
          });
          return;
        }
        return;
      }

      handleFocusRegion(regionId);
    },
    [applyBlueprintMapLink, blueprintPickEntityId, clearLinkOnMap, graph, handleFocusRegion, mode],
  );

  const handleChangeMode = useCallback(
    (nextMode: BlueprintMapMode) => {
      setMode(nextMode);
      if (nextMode === "edit") {
        clearLinkOnMap();
        setReviewQueueOpen(false);
        setRegionListOpen(false);
        if (activeFloor !== undefined && focus.kind !== "none") {
          navigateToBlueprintMap({ floorId: activeFloor.id, focusId: null, replace: true });
        }
      } else {
        setEditSelectedRegionId(null);
      }
    },
    [activeFloor, clearLinkOnMap, focus.kind, navigateToBlueprintMap],
  );

  const handleFloorAction = useCallback(
    (action: "add" | "replace_image" | "apply_detection" | "rename" | "reorder" | "delete") => {
      if (action === "add") {
        const nextOrder =
          sortedFloors.length === 0 ? 0 : Math.max(...sortedFloors.map((f) => f.order)) + 1;
        setImportModalMode({
          kind: "add_floor",
          defaultOrder: nextOrder,
          ...(lastPdfSession !== null ? { initialPdfSession: lastPdfSession } : {}),
        });
        return;
      }
      if (activeFloor === undefined) return;
      if (action === "replace_image") {
        setImportModalMode({ kind: "replace_image", floor: activeFloor });
      } else if (action === "apply_detection") {
        setImportModalMode({ kind: "apply_detection", floor: activeFloor });
      } else if (action === "rename") {
        setFloorDialog({ kind: "rename", floor: activeFloor });
      } else if (action === "reorder") {
        setFloorDialog({ kind: "reorder", orderedIds: sortedFloors.map((f) => f.id) });
      } else if (action === "delete") {
        setFloorDialog({ kind: "delete", floor: activeFloor });
      }
    },
    [activeFloor, lastPdfSession, sortedFloors],
  );

  if (activeFloor === undefined) {
    return (
      <div className={styles.container}>
        <div className={styles.emptyState}>
          <h2 className={styles.emptyTitle}>No floor plans yet</h2>
          <p className={styles.emptyDesc}>
            Upload a floor plan image or PDF page to map your rooms and fixtures visually.
          </p>
          <button
            type="button"
            className={styles.primaryAction}
            onClick={() => handleFloorAction("add")}
          >
            Add a floor plan
          </button>
        </div>
        {importModalMode !== null && (
          <BlueprintImportModal
            open
            mode={importModalMode}
            graph={graph}
            onClose={() => setImportModalMode(null)}
            onCommitAddFloor={(result) => {
              if (result.pdfNextPage !== undefined) {
                setLastPdfSession(result.pdfNextPage);
              }
              void addBlueprintFloor(result).then((res) => {
                if (res.ok) {
                  setImportModalMode(null);
                  navigateToBlueprintMap({ floorId: res.floorId, focusId: null, replace: false });
                }
              });
            }}
            onCommitReplaceImage={() => {}}
            onCommitApplyDetection={() => {}}
          />
        )}
      </div>
    );
  }

  return (
    <div className={styles.container} data-testid="blueprint-map-view">
      <div className={styles.toolbarAnchor}>
        <BlueprintToolbar
          floors={sortedFloors}
          activeFloorId={activeFloor.id}
          mode={mode}
          layers={layers}
          reviewCount={reviewRegions.length}
          legendOpen={legendOpen}
          regionListOpen={regionListOpen}
          hasFocus={hasFocus}
          {...(otherFloorFocusCounts !== undefined ? { otherFloorFocusCounts } : {})}
          onSelectFloor={handleSelectFloor}
          onFloorAction={handleFloorAction}
          onChangeMode={handleChangeMode}
          onChangeLayers={handleChangeLayers}
          onOpenReviewQueue={() => {
            setReviewQueueOpen((prev) => !prev);
            if (!reviewQueueOpen && reviewRegions[0] !== undefined) {
              setReviewActiveRegionId(reviewRegions[0].id);
              handleFocusRegion(reviewRegions[0].id);
            }
          }}
          onToggleLegend={handleToggleLegend}
          onToggleRegionList={() => setRegionListOpen((prev) => !prev)}
          onOverview={handleClearFocus}
        />
      </div>

      {!legendOpen &&
        !reviewQueueOpen &&
        blueprintPickEntityId === null &&
        imageUrl !== null &&
        !hasFocus &&
        suggestedRoomCount > 0 &&
        mode === "explore" && (
          <div className={styles.bannerRow} role="status">
            <p className={styles.bannerText}>
              {suggestedRoomCount} {suggestedRoomCount === 1 ? "room" : "rooms"} not counted until
              reviewed
            </p>
            <div className={styles.bannerActions}>
              <button
                type="button"
                className={styles.bannerButton}
                onClick={() => {
                  setReviewQueueOpen(true);
                  if (reviewRegions[0] !== undefined) {
                    setReviewActiveRegionId(reviewRegions[0].id);
                    handleFocusRegion(reviewRegions[0].id);
                  }
                }}
              >
                Review now
              </button>
            </div>
          </div>
        )}

      {planReplacedBannerCount > 0 && !reviewQueueOpen && (
        <div className={styles.bannerRow} role="status">
          <p className={styles.bannerText}>
            Plan replaced — review {planReplacedBannerCount}{" "}
            {planReplacedBannerCount === 1 ? "region" : "regions"}
          </p>
          <div className={styles.bannerActions}>
            <button
              type="button"
              className={styles.bannerButton}
              onClick={() => {
                setReviewQueueOpen(true);
                if (reviewRegions[0] !== undefined) {
                  setReviewActiveRegionId(reviewRegions[0].id);
                  handleFocusRegion(reviewRegions[0].id);
                }
              }}
            >
              Open review queue
            </button>
            <button
              type="button"
              className={styles.bannerButton}
              onClick={() => handleFloorAction("apply_detection")}
            >
              Apply detection file…
            </button>
            <button
              type="button"
              className={styles.bannerDismiss}
              aria-label="Dismiss plan replaced banner"
              onClick={() => setPlanReplacedBannerCount(0)}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {reviewQueueOpen && (
        <BlueprintReviewQueue
          graph={graph}
          floorId={activeFloor.id}
          reviewRegions={reviewRegions}
          activeRegionId={reviewActiveRegionId}
          planReplacedBannerCount={planReplacedBannerCount}
          onDismissPlanReplacedBanner={() => setPlanReplacedBannerCount(0)}
          onOpenApplyDetection={() => handleFloorAction("apply_detection")}
          onFocusRegion={(regionId) => {
            setReviewActiveRegionId(regionId);
            handleFocusRegion(regionId);
          }}
          onConfirmSuggested={(regionId, spaceId) => {
            void confirmBlueprintRegion(regionId, spaceId);
          }}
          onRejectSuggested={(regionId) => {
            void rejectBlueprintRegion(regionId);
          }}
          onKeepReviewed={(regionId) => {
            void keepBlueprintRegion(regionId);
          }}
          onEditRegion={(regionId) => {
            setReviewQueueOpen(false);
            setMode("edit");
            setEditSelectedRegionId(regionId);
          }}
          onDeleteReviewedRegion={(regionId) => {
            void deleteBlueprintRegion(regionId);
          }}
          onAcceptAll={() => {
            void acceptAllBlueprintReview(activeFloor.id);
          }}
          onClose={() => setReviewQueueOpen(false)}
        />
      )}

      {floorRegions.length === 0 && mode === "explore" && (
        <div className={styles.emptyFloorHint}>
          <span>This floor has no mapped rooms yet.</span>
          <button
            type="button"
            className={styles.primaryAction}
            onClick={() => handleChangeMode("edit")}
          >
            Draw rooms
          </button>
        </div>
      )}

      <div className={`${styles.workspace} ${isDesktop ? styles.workspaceDesktop : ""}`}>
        <div className={styles.canvasColumn}>
          {mediaLoadState === "missing" &&
            mode !== "edit" &&
            dismissedMissingFloorId !== activeFloor.id && (
              <div className={styles.missingImageRow} role="status" aria-live="polite">
                <div className={styles.missingImageCopy}>
                  <p className={styles.missingImageTitle}>
                    Plan image missing — Not on this device
                  </p>
                  <p className={styles.missingImageHint}>
                    Restoring images keeps your tasks, rooms, and regions untouched.
                  </p>
                </div>
                <div className={styles.bannerActions}>
                  <button
                    type="button"
                    className={styles.primaryAction}
                    onClick={() => handleFloorAction("replace_image")}
                  >
                    Re-upload image
                  </button>
                  <button
                    type="button"
                    className={styles.bannerButton}
                    onClick={openImportMediaOnlyModal}
                  >
                    Import images from backup
                  </button>
                  <button
                    type="button"
                    className={styles.bannerDismiss}
                    aria-label="Hide missing image notice"
                    onClick={() => setDismissedMissingFloorId(activeFloor.id)}
                  >
                    ×
                  </button>
                </div>
              </div>
            )}

          {mode === "edit" && (
            <div ref={setEditToolbarMountEl} className={styles.editToolbarSlot} />
          )}

          <div ref={canvasFrameRef} className={styles.canvasFrame}>
            {legendOpen && (
              <div className={styles.legendAnchor}>
                <BlueprintLegend
                  open={legendOpen}
                  suggestedRoomCount={suggestedRoomCount}
                  suggestedComponentCount={suggestedComponentCount}
                  needsReviewCount={needsReviewCount}
                  onClose={() => {
                    markLegendDismissed();
                    setLegendOpen(false);
                  }}
                  onOpenReviewQueue={() => {
                    setLegendOpen(false);
                    setReviewQueueOpen(true);
                    if (reviewRegions[0] !== undefined) {
                      setReviewActiveRegionId(reviewRegions[0].id);
                      handleFocusRegion(reviewRegions[0].id);
                    }
                  }}
                />
              </div>
            )}

            <BlueprintCanvas
              floor={activeFloor}
              regions={floorRegions}
              rollupsByRegionId={rollupsByRegionId}
              mode={mode}
              layers={layers}
              focus={focus}
              isPickMode={blueprintPickEntityId !== null}
              imageUrl={imageUrl}
              missingImageReason="not_on_device"
              hideMissingImageBanner
              fitInsets={fitInsets}
              reducedMotion={reducedMotion}
              editOverlaySlot={
                mode === "edit"
                  ? (ctx) => (
                      <BlueprintEditOverlay
                        graph={graph}
                        floor={activeFloor}
                        regions={floorRegions}
                        selectedRegionId={editSelectedRegionId}
                        planWidth={ctx.planWidth}
                        planHeight={ctx.planHeight}
                        transform={ctx.transform}
                        stageMountEl={ctx.stageMountEl}
                        toolbarMountEl={editToolbarMountEl}
                        canUndo={refinement?.canUndo === true}
                        onUndo={() => {
                          void undoLastAction();
                        }}
                        screenToNormalized={ctx.screenToNormalized}
                        onCommitGeometry={(regionId, polygon) => {
                          void updateBlueprintRegionGeometry(regionId, polygon);
                        }}
                        onCreateDrawnRoom={(polygon, label, choice) => {
                          void createDrawnBlueprintRoom(activeFloor.id, polygon, label, choice);
                        }}
                        onCreateDrawnComponent={(polygon, title, spaceId) => {
                          void createDrawnBlueprintComponent(
                            activeFloor.id,
                            polygon,
                            title,
                            spaceId,
                          );
                        }}
                        onUpdateRegionMeta={(regionId, patch) => {
                          void updateBlueprintRegionMeta(regionId, patch);
                        }}
                        onDeleteRegion={(regionId) => {
                          void deleteBlueprintRegion(regionId);
                          setEditSelectedRegionId((prev) => (prev === regionId ? null : prev));
                        }}
                        onSelectRegion={setEditSelectedRegionId}
                      />
                    )
                  : undefined
              }
              onSelectRegion={handleSelectRegionOnCanvas}
              onClearFocus={handleClearFocus}
              onReuploadImage={() => handleFloorAction("replace_image")}
              onImportImagesFromBackup={openImportMediaOnlyModal}
            />
          </div>

          {regionListOpen && (
            <BlueprintRegionList
              floor={activeFloor}
              regions={floorRegions}
              rollupsByRegionId={rollupsByRegionId}
              unroomedFixtures={unroomedFixtures}
              spaces={graph.spaces}
              fixtures={graph.fixtures}
              onSelectRegion={handleFocusRegion}
              onMoveFixtureToRoom={(fixtureId, spaceId) => {
                void moveBlueprintFixtureToSpace(fixtureId, spaceId);
              }}
              onClose={() => setRegionListOpen(false)}
            />
          )}
        </div>

        {(isDesktop || showMobilePanel) && (
          <div className={isDesktop ? styles.sideColumn : undefined}>
            <BlueprintRegionPanel
              graph={graph}
              derived={derived}
              floorId={activeFloor.id}
              selectedRegionId={selectedRegionId}
              isDesktop={isDesktop}
              activeTab={panelTab}
              suppressSuggestedConfirm={reviewQueueOpen}
              onChangeTab={setPanelTab}
              onClose={() => {
                setMobileSheetOpen(false);
                handleClearFocus();
              }}
              onInspectEntity={(entityId) => inspectEntity(entityId)}
              onFocusRegion={handleFocusRegion}
              onStartLinkOnMap={(entityId) => {
                setMobileSheetOpen(false);
                startLinkOnMap(entityId);
              }}
              onOpenAddWork={(fixtureId) => {
                openCapture({
                  initialEntityType: "task",
                  fixtureId,
                  sourceView: "blueprint_map",
                });
              }}
              onOpenNewInSpace={(spaceId) => {
                openCapture({
                  initialEntityType: "task",
                  spaceId,
                  sourceView: "blueprint_map",
                });
              }}
              onLinkExistingToRoom={(spaceId) => {
                setExistingLinkPicker({ kind: "room", spaceId });
              }}
              onLinkExistingDeliverableToFixture={(fixtureId) => {
                setExistingLinkPicker({ kind: "fixture", fixtureId });
              }}
              onUnlinkFromRoom={(entityId, spaceId) => {
                void removeInSpaceEdge(entityId, spaceId);
              }}
              onUnlinkFromFixture={(deliverableId, fixtureId) => {
                void removeTargetsEdge(deliverableId, fixtureId);
              }}
              onBindRoomToSpace={(regionId, choice) => {
                void bindBlueprintRoomToSpace(regionId, choice);
              }}
              onCreateFixtureForRegion={(regionId, title, spaceId) => {
                void createFixtureForBlueprintRegion(regionId, title, spaceId);
              }}
              onConfirmSuggestedRegion={(regionId, spaceId) => {
                void confirmBlueprintRegion(regionId, spaceId);
              }}
              onMoveFixtureToRoom={(fixtureId, spaceId) => {
                void moveBlueprintFixtureToSpace(fixtureId, spaceId);
              }}
            />
          </div>
        )}
      </div>

      {blueprintPickEntityId !== null && (
        <BlueprintLinkModeBar
          graph={graph}
          pickedEntityId={blueprintPickEntityId}
          pendingPrompt={linkPendingPrompt}
          inlineError={linkInlineError}
          onConfirmFulfills={(deliverableIds) => {
            const disclosure =
              linkPendingPrompt?.kind === "choose_fulfills"
                ? linkPendingPrompt.disclosure
                : undefined;
            void applyBlueprintMapLink(
              {
                kind: "fulfills",
                task_id: blueprintPickEntityId,
                deliverable_ids: deliverableIds,
              },
              disclosure !== undefined ? `Linked — ${disclosure}` : undefined,
            ).then((res) => {
              if (res.ok) {
                setLinkPendingPrompt(null);
                clearLinkOnMap();
              } else {
                setLinkInlineError(res.message);
              }
            });
          }}
          onConfirmCreateAndLink={(deliverableTitle) => {
            if (linkPendingPrompt?.kind !== "prompt_create_or_room") return;
            void applyBlueprintMapLink(
              {
                kind: "create_and_link",
                task_id: blueprintPickEntityId,
                fixture_id: linkPendingPrompt.fixtureId,
                deliverable_title: deliverableTitle,
              },
              `Created & linked "${deliverableTitle}" — stays open until this task is done`,
            ).then((res) => {
              if (res.ok) {
                setLinkPendingPrompt(null);
                clearLinkOnMap();
              } else {
                setLinkInlineError(res.message);
              }
            });
          }}
          onConfirmLinkToRoom={(spaceId) => {
            void applyBlueprintMapLink({
              kind: "in_space",
              entity_id: blueprintPickEntityId,
              space_id: spaceId,
            }).then((res) => {
              if (res.ok) {
                setLinkPendingPrompt(null);
                clearLinkOnMap();
              } else {
                setLinkInlineError(res.message);
              }
            });
          }}
          onDismissPrompt={() => setLinkPendingPrompt(null)}
          onCancel={clearLinkOnMap}
        />
      )}

      {importModalMode !== null && (
        <BlueprintImportModal
          open
          mode={importModalMode}
          graph={graph}
          onClose={() => setImportModalMode(null)}
          onCommitAddFloor={(result) => {
            if (result.pdfNextPage !== undefined) {
              setLastPdfSession(result.pdfNextPage);
            }
            void addBlueprintFloor(result).then((res) => {
              if (res.ok) {
                setImportModalMode(null);
                navigateToBlueprintMap({ floorId: res.floorId, focusId: null, replace: false });
              }
            });
          }}
          onCommitReplaceImage={(floorId, loadedImage, isSameHash) => {
            void replaceBlueprintFloorMedia(floorId, loadedImage, isSameHash).then((res) => {
              if (res.ok) {
                setImportModalMode(null);
                if (!res.isSameHash && res.flaggedCount > 0) {
                  setPlanReplacedBannerCount(res.flaggedCount);
                }
              }
            });
          }}
          onCommitApplyDetection={(importPlan) => {
            void applyBlueprintDetection(importPlan).then((res) => {
              if (res.ok) {
                setImportModalMode(null);
                setPlanReplacedBannerCount(0);
              }
            });
          }}
        />
      )}

      <BlueprintFloorDialogs
        graph={graph}
        sortedFloors={sortedFloors}
        floorDialog={floorDialog}
        existingLinkPicker={existingLinkPicker}
        onChangeFloorDialog={setFloorDialog}
        onCloseExistingLinkPicker={() => setExistingLinkPicker(null)}
        onRenameFloor={renameBlueprintFloor}
        onReorderFloors={reorderBlueprintFloors}
        onDeleteFloor={deleteBlueprintFloor}
        onNavigateAfterDelete={(nextFloorId) => {
          navigateToBlueprintMap({
            floorId: nextFloorId,
            focusId: null,
            replace: true,
          });
        }}
        onAddInSpaceEdge={addInSpaceEdge}
        onAddTargetsEdge={addTargetsEdge}
      />
    </div>
  );
}

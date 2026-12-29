import type React from "react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  type FloorPlan,
  getEntityRegions,
  getEntityTitle,
  getEntityType,
  getFloorUnroomedFixtures,
  getOwnRecordValue,
  getRegionRollup,
  type Region,
  type RegionRollup,
  resolveMapLink,
  sortRegionsReadingOrder,
} from "../../domain";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import {
  BlueprintCanvas,
  type BlueprintFocusSelection,
  type BlueprintLayerVisibility,
  type BlueprintMapMode,
} from "./BlueprintCanvas";
import { BlueprintEditOverlay } from "./BlueprintEditOverlay";
import { BlueprintImportModal, type BlueprintImportModalMode } from "./BlueprintImportModal";
import { BlueprintLegend } from "./BlueprintLegend";
import { BlueprintLinkModeBar, type BlueprintLinkModeBarProps } from "./BlueprintLinkModeBar";
import styles from "./BlueprintMapView.module.css";
import { BlueprintRegionList } from "./BlueprintRegionList";
import { BlueprintRegionPanel } from "./BlueprintRegionPanel";
import { BlueprintReviewQueue } from "./BlueprintReviewQueue";
import { BlueprintToolbar } from "./BlueprintToolbar";
import type { ViewportInsets } from "./viewportEngine";

const LAYERS_STORAGE_KEY = "casaops.ui.blueprint.layers.v1";
const LEGEND_DISMISSED_STORAGE_KEY = "casaops.ui.blueprint.legendDismissed.v1";

const DEFAULT_LAYERS: BlueprintLayerVisibility = {
  rooms: true,
  components: true,
  priorityTint: true,
  openWorkBadges: true,
};

function loadPersistedLayers(): BlueprintLayerVisibility {
  if (typeof window === "undefined") {
    return DEFAULT_LAYERS;
  }
  try {
    const raw = window.localStorage.getItem(LAYERS_STORAGE_KEY);
    if (raw === null) return DEFAULT_LAYERS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return DEFAULT_LAYERS;
    }
    const obj = parsed as Record<string, unknown>;
    return {
      rooms: typeof obj.rooms === "boolean" ? obj.rooms : true,
      components: typeof obj.components === "boolean" ? obj.components : true,
      priorityTint: typeof obj.priorityTint === "boolean" ? obj.priorityTint : true,
      openWorkBadges: typeof obj.openWorkBadges === "boolean" ? obj.openWorkBadges : true,
    };
  } catch {
    return DEFAULT_LAYERS;
  }
}

function savePersistedLayers(layers: BlueprintLayerVisibility): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LAYERS_STORAGE_KEY, JSON.stringify(layers));
  } catch {
    // Ignore storage quota errors
  }
}

function loadInitialLegendOpen(): boolean {
  if (typeof window === "undefined") {
    return true;
  }
  try {
    return window.localStorage.getItem(LEGEND_DISMISSED_STORAGE_KEY) !== "1";
  } catch {
    return true;
  }
}

function markLegendDismissed(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LEGEND_DISMISSED_STORAGE_KEY, "1");
  } catch {
    // Ignore storage errors
  }
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const handler = (event: MediaQueryListEvent) => setReduced(event.matches);
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", handler);
      return () => mq.removeEventListener("change", handler);
    }
    return undefined;
  }, []);

  return reduced;
}

type FloorDialogState =
  | { readonly kind: "rename"; readonly floor: FloorPlan }
  | { readonly kind: "reorder"; readonly orderedIds: readonly EntityId[] }
  | { readonly kind: "delete"; readonly floor: FloorPlan }
  | null;

type ExistingLinkPickerState =
  | { readonly kind: "room"; readonly spaceId: EntityId }
  | { readonly kind: "fixture"; readonly fixtureId: EntityId }
  | null;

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
  const renameInputId = useId();
  const pickerSearchId = useId();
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
  const routeResolution = useMemo(() => {
    const requestedFloorId = route.blueprintFloorId ?? null;
    const requestedFocusId = route.blueprintFocusId ?? null;
    let invalidRoute = false;
    let floorMismatchNormalized = false;

    let resolvedFloor: FloorPlan | undefined =
      requestedFloorId !== null
        ? sortedFloors.find((f) => f.id === requestedFloorId)
        : sortedFloors[0];

    if (requestedFloorId !== null && resolvedFloor === undefined) {
      invalidRoute = true;
      resolvedFloor = sortedFloors[0];
    }

    let resolvedFocus: BlueprintFocusSelection = { kind: "none" };
    if (requestedFocusId !== null) {
      const regionMatch = graph.regions.find((r) => r.id === requestedFocusId);
      if (regionMatch !== undefined) {
        if (resolvedFloor === undefined || regionMatch.floor_id !== resolvedFloor.id) {
          const matchedFloor = sortedFloors.find((f) => f.id === regionMatch.floor_id);
          if (matchedFloor !== undefined) {
            if (requestedFloorId !== null) {
              floorMismatchNormalized = true;
            }
            resolvedFloor = matchedFloor;
          }
        }
        resolvedFocus =
          regionMatch.kind === "room"
            ? { kind: "room", regionId: regionMatch.id }
            : { kind: "component", regionId: regionMatch.id };
      } else {
        const entityType = getEntityType(graph, requestedFocusId);
        if (entityType === "space") {
          const roomRegion =
            graph.regions.find(
              (r) =>
                r.kind === "room" &&
                r.status === "confirmed" &&
                r.bound_entity_id === requestedFocusId &&
                (resolvedFloor === undefined || r.floor_id === resolvedFloor.id),
            ) ??
            graph.regions.find(
              (r) =>
                r.kind === "room" &&
                r.status === "confirmed" &&
                r.bound_entity_id === requestedFocusId,
            );
          if (roomRegion !== undefined) {
            if (resolvedFloor === undefined || roomRegion.floor_id !== resolvedFloor.id) {
              const matchedFloor = sortedFloors.find((f) => f.id === roomRegion.floor_id);
              if (matchedFloor !== undefined) {
                if (requestedFloorId !== null) {
                  floorMismatchNormalized = true;
                }
                resolvedFloor = matchedFloor;
              }
            }
            resolvedFocus = { kind: "room", regionId: roomRegion.id };
          } else {
            invalidRoute = true;
          }
        } else if (entityType === "fixture") {
          const compRegion = graph.regions.find(
            (r) =>
              r.kind === "component" &&
              r.status === "confirmed" &&
              r.bound_entity_id === requestedFocusId,
          );
          if (compRegion !== undefined) {
            if (resolvedFloor === undefined || compRegion.floor_id !== resolvedFloor.id) {
              const matchedFloor = sortedFloors.find((f) => f.id === compRegion.floor_id);
              if (matchedFloor !== undefined) {
                if (requestedFloorId !== null) {
                  floorMismatchNormalized = true;
                }
                resolvedFloor = matchedFloor;
              }
            }
            resolvedFocus = { kind: "component", regionId: compRegion.id };
          } else {
            invalidRoute = true;
          }
        } else if (entityType === "task" || entityType === "deliverable") {
          const mapped = getEntityRegions(graph, requestedFocusId);
          if (mapped.length > 0) {
            if (
              resolvedFloor !== undefined &&
              !mapped.some((r) => r.floor_id === resolvedFloor?.id)
            ) {
              const firstMapped = mapped[0];
              if (firstMapped !== undefined) {
                const matchedFloor = sortedFloors.find((f) => f.id === firstMapped.floor_id);
                if (matchedFloor !== undefined) {
                  if (requestedFloorId !== null) {
                    floorMismatchNormalized = true;
                  }
                  resolvedFloor = matchedFloor;
                }
              }
            }
            const activeFloorId = resolvedFloor?.id;
            resolvedFocus = {
              kind: "item",
              entityId: requestedFocusId,
              highlightedRegionIds: mapped
                .filter((r) => r.floor_id === activeFloorId)
                .map((r) => r.id),
            };
          } else {
            invalidRoute = true;
          }
        } else {
          invalidRoute = true;
        }
      }
    }

    return {
      activeFloor: resolvedFloor,
      focus: resolvedFocus,
      invalidRoute,
      floorMismatchNormalized,
    };
  }, [graph, route.blueprintFloorId, route.blueprintFocusId, sortedFloors]);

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
  const [renameDraft, setRenameDraft] = useState<string>("");
  const [existingLinkPicker, setExistingLinkPicker] = useState<ExistingLinkPickerState>(null);
  const [existingPickerSearch, setExistingPickerSearch] = useState<string>("");
  const [linkPendingPrompt, setLinkPendingPrompt] =
    useState<BlueprintLinkModeBarProps["pendingPrompt"]>(null);
  const [linkInlineError, setLinkInlineError] = useState<string | null>(null);

  // Escape dismissal for inline floor & existing-link picker modals
  useEffect(() => {
    if (floorDialog === null && existingLinkPicker === null) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      if (existingLinkPicker !== null) {
        setExistingLinkPicker(null);
      } else if (floorDialog !== null) {
        setFloorDialog(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [existingLinkPicker, floorDialog]);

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
        setRenameDraft(activeFloor.label);
        setFloorDialog({ kind: "rename", floor: activeFloor });
      } else if (action === "reorder") {
        setFloorDialog({ kind: "reorder", orderedIds: sortedFloors.map((f) => f.id) });
      } else if (action === "delete") {
        setFloorDialog({ kind: "delete", floor: activeFloor });
      }
    },
    [activeFloor, lastPdfSession, sortedFloors],
  );

  const existingLinkCandidates = useMemo(() => {
    if (existingLinkPicker === null) {
      return [];
    }
    const query = existingPickerSearch.trim().toLowerCase();
    const candidates: Array<{
      readonly id: EntityId;
      readonly title: string;
      readonly kindLabel: string;
    }> = [];

    if (existingLinkPicker.kind === "room") {
      const alreadyLinked = new Set<EntityId>(
        graph.edges.in_space
          .filter((e) => e.space_id === existingLinkPicker.spaceId)
          .map((e) => e.entity_id),
      );
      for (const deliv of Object.values(graph.deliverables)) {
        if (deliv.status === "done" || deliv.status === "canceled" || alreadyLinked.has(deliv.id)) {
          continue;
        }
        if (query === "" || deliv.title.toLowerCase().includes(query)) {
          candidates.push({ id: deliv.id, title: deliv.title, kindLabel: "Deliverable" });
        }
      }
      for (const task of Object.values(graph.tasks)) {
        if (task.status === "done" || task.status === "canceled" || alreadyLinked.has(task.id)) {
          continue;
        }
        if (query === "" || task.title.toLowerCase().includes(query)) {
          candidates.push({ id: task.id, title: task.title, kindLabel: "Task" });
        }
      }
    } else {
      const alreadyLinked = new Set<EntityId>(
        graph.edges.targets
          .filter((e) => e.fixture_id === existingLinkPicker.fixtureId)
          .map((e) => e.deliverable_id),
      );
      for (const deliv of Object.values(graph.deliverables)) {
        if (deliv.status === "done" || deliv.status === "canceled" || alreadyLinked.has(deliv.id)) {
          continue;
        }
        if (query === "" || deliv.title.toLowerCase().includes(query)) {
          candidates.push({ id: deliv.id, title: deliv.title, kindLabel: "Deliverable" });
        }
      }
    }

    candidates.sort((a, b) => {
      const cmp = compareStringsDeterministic(a.title.toLowerCase(), b.title.toLowerCase());
      return cmp !== 0 ? cmp : compareIds(a.id, b.id);
    });
    return candidates;
  }, [existingLinkPicker, existingPickerSearch, graph]);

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
                setExistingPickerSearch("");
                setExistingLinkPicker({ kind: "room", spaceId });
              }}
              onLinkExistingDeliverableToFixture={(fixtureId) => {
                setExistingPickerSearch("");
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

      {floorDialog?.kind === "rename" && (
        <div className={styles.modalBackdrop} role="presentation">
          <form
            className={styles.modalCard}
            role="dialog"
            aria-modal="true"
            aria-label="Rename floor"
            onSubmit={(event) => {
              event.preventDefault();
              if (renameDraft.trim().length === 0) return;
              void renameBlueprintFloor(floorDialog.floor.id, renameDraft).then((okRes) => {
                if (okRes) setFloorDialog(null);
              });
            }}
          >
            <h3 className={styles.modalTitle}>Rename floor</h3>
            <label htmlFor={renameInputId} className={styles.modalText}>
              Floor name
            </label>
            <input
              id={renameInputId}
              type="text"
              className={styles.textInput}
              // biome-ignore lint/a11y/noAutofocus: Modal dialog places initial keyboard focus on its primary input.
              autoFocus
              value={renameDraft}
              onChange={(event) => setRenameDraft(event.target.value)}
            />
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondaryAction}
                onClick={() => setFloorDialog(null)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className={styles.primaryAction}
                disabled={renameDraft.trim().length === 0}
              >
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {floorDialog?.kind === "reorder" && (
        <div className={styles.modalBackdrop} role="presentation">
          <div
            className={styles.modalCard}
            role="dialog"
            aria-modal="true"
            aria-label="Reorder floors"
          >
            <h3 className={styles.modalTitle}>Reorder floors</h3>
            <ul className={styles.reorderList}>
              {floorDialog.orderedIds.map((floorId, idx) => {
                const floor = sortedFloors.find((f) => f.id === floorId);
                return (
                  <li key={floorId} className={styles.reorderRow}>
                    <span className={styles.reorderLabel}>{floor?.label ?? floorId}</span>
                    <div className={styles.reorderButtons}>
                      <button
                        type="button"
                        className={styles.secondaryAction}
                        disabled={idx === 0}
                        aria-label={`Move ${floor?.label ?? floorId} up`}
                        onClick={() => {
                          const next = [...floorDialog.orderedIds];
                          const prevId = next[idx - 1];
                          const currId = next[idx];
                          if (prevId !== undefined && currId !== undefined) {
                            next[idx - 1] = currId;
                            next[idx] = prevId;
                            setFloorDialog({ kind: "reorder", orderedIds: next });
                          }
                        }}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className={styles.secondaryAction}
                        disabled={idx === floorDialog.orderedIds.length - 1}
                        aria-label={`Move ${floor?.label ?? floorId} down`}
                        onClick={() => {
                          const next = [...floorDialog.orderedIds];
                          const nextId = next[idx + 1];
                          const currId = next[idx];
                          if (nextId !== undefined && currId !== undefined) {
                            next[idx + 1] = currId;
                            next[idx] = nextId;
                            setFloorDialog({ kind: "reorder", orderedIds: next });
                          }
                        }}
                      >
                        ↓
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondaryAction}
                onClick={() => setFloorDialog(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.primaryAction}
                onClick={() => {
                  void reorderBlueprintFloors(floorDialog.orderedIds).then((okRes) => {
                    if (okRes) setFloorDialog(null);
                  });
                }}
              >
                Save order
              </button>
            </div>
          </div>
        </div>
      )}

      {floorDialog?.kind === "delete" && (
        <div className={styles.modalBackdrop} role="presentation">
          <div
            className={styles.modalCard}
            role="dialog"
            aria-modal="true"
            aria-label="Delete floor"
          >
            <h3 className={styles.modalTitle}>Delete "{floorDialog.floor.label}"?</h3>
            <p className={styles.modalText}>
              Regions and the floor plan image on this floor will be removed. Bound Spaces and
              Fixtures are kept.
            </p>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondaryAction}
                onClick={() => setFloorDialog(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.dangerAction}
                onClick={() => {
                  const deletingId = floorDialog.floor.id;
                  void deleteBlueprintFloor(deletingId).then((okRes) => {
                    if (okRes) {
                      setFloorDialog(null);
                      const remaining = sortedFloors.filter((f) => f.id !== deletingId);
                      if (remaining[0] !== undefined) {
                        navigateToBlueprintMap({
                          floorId: remaining[0].id,
                          focusId: null,
                          replace: true,
                        });
                      }
                    }
                  });
                }}
              >
                Delete floor
              </button>
            </div>
          </div>
        </div>
      )}

      {existingLinkPicker !== null && (
        <div className={styles.pickerBackdrop} role="presentation">
          <div
            className={styles.modalCard}
            role="dialog"
            aria-modal="true"
            aria-label={
              existingLinkPicker.kind === "room"
                ? "Link existing item to room"
                : "Link existing deliverable to fixture"
            }
          >
            <h3 className={styles.modalTitle}>
              {existingLinkPicker.kind === "room"
                ? `Link existing item to ${getEntityTitle(graph, existingLinkPicker.spaceId) ?? "room"}`
                : `Link deliverable to ${getOwnRecordValue(graph.fixtures, existingLinkPicker.fixtureId)?.title ?? "fixture"}`}
            </h3>
            <input
              id={pickerSearchId}
              type="search"
              className={styles.textInput}
              // biome-ignore lint/a11y/noAutofocus: Modal dialog places initial keyboard focus on its search input.
              autoFocus
              placeholder="Filter items…"
              aria-label="Filter items to link"
              value={existingPickerSearch}
              onChange={(event) => setExistingPickerSearch(event.target.value)}
            />
            {existingLinkCandidates.length === 0 ? (
              <p className={styles.modalText}>No unlinked open items match.</p>
            ) : (
              <ul className={styles.pickerList}>
                {existingLinkCandidates.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={styles.pickerOptionButton}
                      onClick={() => {
                        if (existingLinkPicker.kind === "room") {
                          void addInSpaceEdge(item.id, existingLinkPicker.spaceId).then((okRes) => {
                            if (okRes) setExistingLinkPicker(null);
                          });
                        } else {
                          void addTargetsEdge(item.id, existingLinkPicker.fixtureId).then(
                            (okRes) => {
                              if (okRes) setExistingLinkPicker(null);
                            },
                          );
                        }
                      }}
                    >
                      <span className={styles.pickerOptionLabel}>{item.title}</span>
                      <span className={styles.pickerOptionKind}>{item.kindLabel}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondaryAction}
                onClick={() => setExistingLinkPicker(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

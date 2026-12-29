import type React from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type EntityId,
  type FloorPlan,
  type NormalizedBoundingBox,
  type NormalizedPoint,
  type Priority,
  pointInPolygon,
  polygonArea,
  polygonBoundingBox,
  polygonCentroid,
  type Region,
  type RegionRollup,
  sortRegionsReadingOrder,
} from "../../domain";
import { useDismissiblePopover } from "../hooks/useDismissiblePopover";
import styles from "./BlueprintCanvas.module.css";
import {
  COMPONENT_FOCUS_MAX_ZOOM_MULTIPLIER,
  computeFitTransform,
  findHitCandidatesAtPoint,
  formatTransformCss,
  MAX_ZOOM_SCALE_MULTIPLIER,
  MIN_HIT_TARGET_PX,
  MIN_ZOOM_SCALE_MULTIPLIER,
  normalizedBoxScreenSize,
  ROOM_FOCUS_MAX_ZOOM_MULTIPLIER,
  SMALL_ROOM_LABEL_MIN_HEIGHT_PX,
  SMALL_ROOM_LABEL_MIN_WIDTH_PX,
  screenToNormalizedPoint,
  unionBoundingBoxes,
  type ViewportInsets,
  type ViewportTransform,
  zoomTransformAroundPoint,
} from "./viewportEngine";

export type BlueprintMapMode = "explore" | "edit";

export interface BlueprintLayerVisibility {
  readonly rooms: boolean;
  readonly components: boolean;
  readonly priorityTint: boolean;
  readonly openWorkBadges: boolean;
}

export type BlueprintFocusSelection =
  | { readonly kind: "none" }
  | { readonly kind: "room"; readonly regionId: EntityId }
  | { readonly kind: "component"; readonly regionId: EntityId }
  | {
      readonly kind: "item";
      readonly entityId: EntityId;
      readonly highlightedRegionIds: readonly EntityId[];
    };

export interface BlueprintCanvasProps {
  readonly floor: FloorPlan;
  readonly regions: readonly Region[];
  readonly rollupsByRegionId: Readonly<Record<EntityId, RegionRollup>>;
  readonly mode: BlueprintMapMode;
  readonly layers: BlueprintLayerVisibility;
  readonly focus: BlueprintFocusSelection;
  readonly isPickMode: boolean;
  readonly imageUrl: string | null;
  readonly missingImageReason?: "not_on_device" | "not_in_backup";
  readonly hideMissingImageBanner?: boolean;
  readonly fitInsets?: Partial<ViewportInsets>;
  readonly reducedMotion?: boolean;
  readonly editOverlaySlot?: (ctx: {
    readonly transform: ViewportTransform;
    readonly planWidth: number;
    readonly planHeight: number;
    readonly stageMountEl: HTMLDivElement | null;
    readonly screenToNormalized: (clientX: number, clientY: number) => NormalizedPoint;
  }) => React.ReactNode;
  readonly onSelectRegion: (regionId: EntityId) => void;
  readonly onClearFocus: () => void;
  readonly onReuploadImage?: () => void;
  readonly onImportImagesFromBackup?: () => void;
  readonly onViewportCommitted?: (transform: ViewportTransform) => void;
}

interface OverlapChooserState {
  readonly x: number;
  readonly y: number;
  readonly candidates: readonly Region[];
}

const DRAG_THRESHOLD_PX = 4;
const KEYBOARD_PAN_STEP_PX = 48;
const ZOOM_STEP_FACTOR = 1.25;
const FLY_TO_DURATION_MS = 220;
const WHEEL_COMMIT_DEBOUNCE_MS = 140;
const MAX_LABEL_CHARS = 18;

function polygonToSvgPoints(
  polygon: readonly NormalizedPoint[],
  planWidth: number,
  planHeight: number,
): string {
  return polygon.map(([x, y]) => `${x * planWidth},${y * planHeight}`).join(" ");
}

function polygonToSvgPathSubpath(
  polygon: readonly NormalizedPoint[],
  planWidth: number,
  planHeight: number,
): string {
  if (polygon.length === 0) {
    return "";
  }
  return `${polygon
    .map(([x, y], index) => `${index === 0 ? "M" : "L"} ${x * planWidth} ${y * planHeight}`)
    .join(" ")} Z`;
}

function truncateSvgLabel(label: string): string {
  if (label.length <= MAX_LABEL_CHARS) {
    return label;
  }
  return `${label.slice(0, MAX_LABEL_CHARS - 1)}…`;
}

function formatOpenCountBadge(count: number): string {
  return count > 99 ? "99+" : String(count);
}

function priorityTintClass(priority: Priority | undefined): string {
  switch (priority) {
    case "P0":
      return styles.priorityP0 ?? "";
    case "P1":
      return styles.priorityP1 ?? "";
    case "P2":
      return styles.priorityP2 ?? "";
    case "P3":
      return styles.priorityP3 ?? "";
    default:
      return "";
  }
}

function buildRegionAriaLabel(region: Region, rollup: RegionRollup | undefined): string {
  if (region.status === "suggested") {
    return `${region.label}, suggested, pending review`;
  }
  const parts: string[] = [region.label];
  if (rollup !== undefined && rollup.open > 0) {
    parts.push(`${rollup.open} open`);
    if (rollup.blocked > 0) {
      parts.push(`${rollup.blocked} blocked`);
    }
  } else {
    parts.push("no open items");
  }
  if (region.needs_review === true) {
    parts.push("needs review");
  }
  return parts.join(", ");
}

function componentBelongsToRoom(component: Region, room: Region): boolean {
  const centroid = polygonCentroid(component.polygon);
  if (centroid === null) {
    return false;
  }
  return pointInPolygon(centroid, room.polygon);
}

function findParentRoomForComponent(
  component: Region,
  rooms: readonly Region[],
): Region | undefined {
  const centroid = polygonCentroid(component.polygon);
  if (centroid === null) {
    return undefined;
  }
  const matching = rooms
    .filter((room) => room.status === "confirmed" && pointInPolygon(centroid, room.polygon))
    .map((room) => ({ room, area: polygonArea(room.polygon) }))
    .sort((a, b) => {
      const diff = a.area - b.area;
      if (Math.abs(diff) > 1e-12) {
        return diff;
      }
      return a.room.id.localeCompare(b.room.id);
    });
  return matching[0]?.room;
}

function prefersReducedMotionQuery(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function BlueprintCanvas({
  floor,
  regions,
  rollupsByRegionId,
  mode,
  layers,
  focus,
  isPickMode,
  imageUrl,
  missingImageReason = "not_on_device",
  hideMissingImageBanner = false,
  fitInsets,
  reducedMotion,
  editOverlaySlot,
  onSelectRegion,
  onClearFocus,
  onReuploadImage,
  onImportImagesFromBackup,
  onViewportCommitted,
}: BlueprintCanvasProps): React.JSX.Element {
  const planWidth = floor.media.width;
  const planHeight = floor.media.height;
  const clipId = useId();

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const chooserRef = useRef<HTMLDivElement | null>(null);
  const [editStageMountEl, setEditStageMountEl] = useState<HTMLDivElement | null>(null);
  const hasMeasuredViewportRef = useRef(false);
  const snapNextLayoutRef = useRef(false);

  const renderCountRef = useRef(0);
  renderCountRef.current += 1;

  const effectiveReducedMotion = reducedMotion ?? prefersReducedMotionQuery();

  const [containerSize, setContainerSize] = useState<{
    readonly width: number;
    readonly height: number;
  }>({
    width: planWidth,
    height: planHeight,
  });

  const insetTop = fitInsets?.top ?? 0;
  const insetRight = fitInsets?.right ?? 0;
  const insetBottom = fitInsets?.bottom ?? 0;
  const insetLeft = fitInsets?.left ?? 0;

  const stableInsets = useMemo<ViewportInsets>(
    () => ({ top: insetTop, right: insetRight, bottom: insetBottom, left: insetLeft }),
    [insetTop, insetRight, insetBottom, insetLeft],
  );

  const baseFitTransform = useMemo(
    () =>
      computeFitTransform({
        containerWidth: containerSize.width,
        containerHeight: containerSize.height,
        planWidth,
        planHeight,
        insets: stableInsets,
      }),
    [containerSize.width, containerSize.height, planWidth, planHeight, stableInsets],
  );

  const [committedTransform, setCommittedTransform] = useState<ViewportTransform>(baseFitTransform);
  const liveTransformRef = useRef<ViewportTransform>(baseFitTransform);

  const rafIdRef = useRef<number | null>(null);
  const flyRafIdRef = useRef<number | null>(null);
  const wheelTimerRef = useRef<number | null>(null);

  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragOriginRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null>(null);
  const pinchStateRef = useRef<{
    lastDistance: number;
    lastMidX: number;
    lastMidY: number;
  } | null>(null);
  const gestureDirtyRef = useRef(false);
  const suppressNextClickRef = useRef(false);
  const windowPointerCleanupAttachedRef = useRef(false);

  const [overlapChooser, setOverlapChooser] = useState<OverlapChooserState | null>(null);

  useDismissiblePopover({
    isOpen: overlapChooser !== null,
    containerRef: chooserRef,
    onDismiss: () => setOverlapChooser(null),
    captureEscape: true,
  });

  const cancelPendingAnimations = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (flyRafIdRef.current !== null) {
      window.cancelAnimationFrame(flyRafIdRef.current);
      flyRafIdRef.current = null;
    }
  }, []);

  const scheduleStageTransformWrite = useCallback(() => {
    if (rafIdRef.current !== null) {
      return;
    }
    rafIdRef.current = window.requestAnimationFrame(() => {
      rafIdRef.current = null;
      const stage = stageRef.current;
      if (stage !== null) {
        stage.style.transform = formatTransformCss(liveTransformRef.current);
      }
    });
  }, []);

  const commitLiveTransform = useCallback(
    (notifyParent: boolean) => {
      const next = liveTransformRef.current;
      if (stageRef.current !== null) {
        stageRef.current.style.transform = formatTransformCss(next);
      }
      setCommittedTransform(next);
      if (notifyParent) {
        onViewportCommitted?.(next);
      }
    },
    [onViewportCommitted],
  );

  const animateOrJumpTo = useCallback(
    (target: ViewportTransform, notifyParent: boolean) => {
      cancelPendingAnimations();
      if (effectiveReducedMotion) {
        liveTransformRef.current = target;
        commitLiveTransform(notifyParent);
        return;
      }

      const start = liveTransformRef.current;
      const startTime = performance.now();

      const tick = (now: number) => {
        const elapsed = now - startTime;
        const progress = Math.min(1, elapsed / FLY_TO_DURATION_MS);
        const eased = 1 - (1 - progress) ** 3;
        liveTransformRef.current = {
          tx: start.tx + (target.tx - start.tx) * eased,
          ty: start.ty + (target.ty - start.ty) * eased,
          scale: start.scale + (target.scale - start.scale) * eased,
        };
        if (stageRef.current !== null) {
          stageRef.current.style.transform = formatTransformCss(liveTransformRef.current);
        }
        if (progress < 1) {
          flyRafIdRef.current = window.requestAnimationFrame(tick);
        } else {
          flyRafIdRef.current = null;
          liveTransformRef.current = target;
          commitLiveTransform(notifyParent);
        }
      };

      flyRafIdRef.current = window.requestAnimationFrame(tick);
    },
    [cancelPendingAnimations, commitLiveTransform, effectiveReducedMotion],
  );

  // Measure container size on mount and resize
  useEffect(() => {
    const viewport = viewportRef.current;
    if (viewport === null) {
      return undefined;
    }
    const measure = () => {
      const rect = viewport.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        if (!hasMeasuredViewportRef.current) {
          hasMeasuredViewportRef.current = true;
          snapNextLayoutRef.current = true;
        }
        setContainerSize((prev) =>
          prev.width === rect.width && prev.height === rect.height
            ? prev
            : { width: rect.width, height: rect.height },
        );
      }
    };
    measure();

    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(measure);
      observer.observe(viewport);
      return () => observer.disconnect();
    }
    return undefined;
  }, []);

  const floorRegions = useMemo(
    () => sortRegionsReadingOrder(regions.filter((r) => r.floor_id === floor.id)),
    [regions, floor.id],
  );

  const roomsOnFloor = useMemo(() => floorRegions.filter((r) => r.kind === "room"), [floorRegions]);

  const focusedRoom = useMemo(() => {
    if (mode !== "explore" || focus.kind !== "room") {
      return undefined;
    }
    return floorRegions.find((r) => r.id === focus.regionId && r.kind === "room");
  }, [mode, focus, floorRegions]);

  const focusedComponent = useMemo(() => {
    if (mode !== "explore" || focus.kind !== "component") {
      return undefined;
    }
    return floorRegions.find((r) => r.id === focus.regionId && r.kind === "component");
  }, [mode, focus, floorRegions]);

  const focusedComponentParentRoom = useMemo(() => {
    if (focusedComponent === undefined) {
      return undefined;
    }
    return findParentRoomForComponent(focusedComponent, roomsOnFloor);
  }, [focusedComponent, roomsOnFloor]);

  const highlightedItemRegionSet = useMemo(() => {
    if (mode !== "explore" || focus.kind !== "item") {
      return new Set<EntityId>();
    }
    return new Set<EntityId>(focus.highlightedRegionIds);
  }, [mode, focus]);

  const visibleRegions = useMemo(() => {
    return floorRegions.filter((region) => {
      if (region.kind === "room") {
        return layers.rooms;
      }
      if (!layers.components) {
        return false;
      }
      if (focusedRoom !== undefined) {
        return componentBelongsToRoom(region, focusedRoom);
      }
      return true;
    });
  }, [floorRegions, layers.rooms, layers.components, focusedRoom]);

  // Compute target transform for current focus/floor/container
  const computeFocusTargetTransform = useCallback((): ViewportTransform => {
    if (mode === "explore" && focus.kind === "room" && focusedRoom !== undefined) {
      const box = polygonBoundingBox(focusedRoom.polygon);
      if (box !== null) {
        return computeFitTransform({
          containerWidth: containerSize.width,
          containerHeight: containerSize.height,
          planWidth,
          planHeight,
          normalizedBox: box,
          insets: stableInsets,
          maxZoomMultiplier: ROOM_FOCUS_MAX_ZOOM_MULTIPLIER,
        });
      }
    }
    if (mode === "explore" && focus.kind === "component" && focusedComponent !== undefined) {
      const box = polygonBoundingBox(focusedComponent.polygon);
      if (box !== null) {
        return computeFitTransform({
          containerWidth: containerSize.width,
          containerHeight: containerSize.height,
          planWidth,
          planHeight,
          normalizedBox: box,
          insets: stableInsets,
          maxZoomMultiplier: COMPONENT_FOCUS_MAX_ZOOM_MULTIPLIER,
        });
      }
    }
    if (mode === "explore" && focus.kind === "item") {
      const boxes: NormalizedBoundingBox[] = [];
      for (const region of floorRegions) {
        if (highlightedItemRegionSet.has(region.id)) {
          const box = polygonBoundingBox(region.polygon);
          if (box !== null) {
            boxes.push(box);
          }
        }
      }
      const union = unionBoundingBoxes(boxes);
      if (union !== undefined) {
        return computeFitTransform({
          containerWidth: containerSize.width,
          containerHeight: containerSize.height,
          planWidth,
          planHeight,
          normalizedBox: union,
          insets: stableInsets,
          maxZoomMultiplier: ROOM_FOCUS_MAX_ZOOM_MULTIPLIER,
        });
      }
    }
    return baseFitTransform;
  }, [
    mode,
    focus.kind,
    focusedRoom,
    focusedComponent,
    floorRegions,
    highlightedItemRegionSet,
    containerSize.width,
    containerSize.height,
    planWidth,
    planHeight,
    stableInsets,
    baseFitTransform,
  ]);

  const cameraFocusKey = useMemo(() => {
    if (focus.kind === "room" || focus.kind === "component") {
      return `${focus.kind}:${focus.regionId}`;
    }
    if (focus.kind === "item") {
      return `item:${focus.entityId}:${[...focus.highlightedRegionIds].sort().join(",")}`;
    }
    return "none";
  }, [focus]);

  const computeFocusTargetRef = useRef(computeFocusTargetTransform);
  computeFocusTargetRef.current = computeFocusTargetTransform;
  const animateOrJumpToRef = useRef(animateOrJumpTo);
  animateOrJumpToRef.current = animateOrJumpTo;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const hasMountedRef = useRef(false);
  const prevLayoutKeyRef = useRef("");
  useEffect(() => {
    const layoutKey = `${floor.id}|${planWidth}x${planHeight}|${containerSize.width}x${containerSize.height}|${insetTop},${insetRight},${insetBottom},${insetLeft}`;
    const layoutChanged = prevLayoutKeyRef.current !== layoutKey;
    prevLayoutKeyRef.current = layoutKey;

    if (!hasMountedRef.current || snapNextLayoutRef.current) {
      hasMountedRef.current = true;
      snapNextLayoutRef.current = false;
      const target = computeFocusTargetRef.current();
      liveTransformRef.current = target;
      if (stageRef.current !== null) {
        stageRef.current.style.transform = formatTransformCss(target);
      }
      setCommittedTransform(target);
      return;
    }

    // Never jump camera on focus changes while in Edit mode; only refit on floor/container/inset changes
    if (modeRef.current === "edit" && !layoutChanged) {
      return;
    }

    animateOrJumpToRef.current(computeFocusTargetRef.current(), false);
  }, [
    floor.id,
    planWidth,
    planHeight,
    containerSize.width,
    containerSize.height,
    insetTop,
    insetRight,
    insetBottom,
    insetLeft,
    cameraFocusKey,
  ]);

  const minScale = Math.max(1e-4, baseFitTransform.scale * MIN_ZOOM_SCALE_MULTIPLIER);
  const maxScale = baseFitTransform.scale * MAX_ZOOM_SCALE_MULTIPLIER;
  const scaleBoundsRef = useRef({ minScale, maxScale });
  scaleBoundsRef.current = { minScale, maxScale };

  const finalizePointerRef = useRef<(pointerId: number) => void>(() => {});
  const onWindowPointerEndRef = useRef((event: PointerEvent) => {
    finalizePointerRef.current(event.pointerId);
  });

  const detachWindowPointerCleanup = useCallback(() => {
    if (!windowPointerCleanupAttachedRef.current) {
      return;
    }
    windowPointerCleanupAttachedRef.current = false;
    window.removeEventListener("pointerup", onWindowPointerEndRef.current);
    window.removeEventListener("pointercancel", onWindowPointerEndRef.current);
  }, []);

  const attachWindowPointerCleanup = useCallback(() => {
    if (windowPointerCleanupAttachedRef.current) {
      return;
    }
    windowPointerCleanupAttachedRef.current = true;
    window.addEventListener("pointerup", onWindowPointerEndRef.current);
    window.addEventListener("pointercancel", onWindowPointerEndRef.current);
  }, []);

  const finalizePointer = useCallback(
    (pointerId: number) => {
      if (!activePointersRef.current.has(pointerId)) {
        return;
      }
      const viewport = viewportRef.current;
      if (viewport !== null) {
        try {
          if (
            typeof viewport.hasPointerCapture === "function" &&
            viewport.hasPointerCapture(pointerId)
          ) {
            viewport.releasePointerCapture(pointerId);
          }
        } catch {
          // Ignore synthetic/non-capturable pointer environments
        }
      }

      activePointersRef.current.delete(pointerId);
      if (activePointersRef.current.size < 2) {
        pinchStateRef.current = null;
      }
      if (dragOriginRef.current?.pointerId === pointerId) {
        dragOriginRef.current = null;
      }

      if (activePointersRef.current.size === 0) {
        detachWindowPointerCleanup();
      }

      if (gestureDirtyRef.current && activePointersRef.current.size === 0) {
        gestureDirtyRef.current = false;
        if (rafIdRef.current !== null) {
          window.cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
        commitLiveTransform(true);
      }
    },
    [commitLiveTransform, detachWindowPointerCleanup],
  );
  finalizePointerRef.current = finalizePointer;

  // Cleanup animation frames, debounce timers, and window pointer listeners on unmount
  useEffect(() => {
    return () => {
      cancelPendingAnimations();
      detachWindowPointerCleanup();
      if (wheelTimerRef.current !== null) {
        window.clearTimeout(wheelTimerRef.current);
      }
    };
  }, [cancelPendingAnimations, detachWindowPointerCleanup]);

  // Native non-passive wheel listener so wheel zoom prevents page scroll cleanly
  const wheelCallbacksRef = useRef({
    cancelPendingAnimations,
    scheduleStageTransformWrite,
    commitLiveTransform,
  });
  wheelCallbacksRef.current = {
    cancelPendingAnimations,
    scheduleStageTransformWrite,
    commitLiveTransform,
  };

  useEffect(() => {
    const viewport = viewportRef.current;
    if (viewport === null) {
      return undefined;
    }

    const handleNativeWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) {
        return;
      }
      event.preventDefault();
      wheelCallbacksRef.current.cancelPendingAnimations();
      const rect = viewport.getBoundingClientRect();
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      const bounds = scaleBoundsRef.current;
      liveTransformRef.current = zoomTransformAroundPoint(
        liveTransformRef.current,
        liveTransformRef.current.scale * factor,
        event.clientX - rect.left,
        event.clientY - rect.top,
        bounds.minScale,
        bounds.maxScale,
      );
      wheelCallbacksRef.current.scheduleStageTransformWrite();

      if (wheelTimerRef.current !== null) {
        window.clearTimeout(wheelTimerRef.current);
      }
      wheelTimerRef.current = window.setTimeout(() => {
        wheelTimerRef.current = null;
        wheelCallbacksRef.current.commitLiveTransform(true);
      }, WHEEL_COMMIT_DEBOUNCE_MS);
    };

    viewport.addEventListener("wheel", handleNativeWheel, { passive: false });
    return () => {
      viewport.removeEventListener("wheel", handleNativeWheel);
    };
  }, []);

  const tryCapturePointer = (pointerId: number) => {
    const viewport = viewportRef.current;
    if (viewport !== null && typeof viewport.setPointerCapture === "function") {
      try {
        viewport.setPointerCapture(pointerId);
      } catch {
        // Ignore synthetic/non-capturable pointer environments
      }
    }
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (
      target?.closest("[data-canvas-ui='true']") !== null ||
      (event.pointerType === "mouse" && event.button !== 0)
    ) {
      return;
    }

    const isDrawSurface = target?.closest("[data-edit-draw='true']") !== null;

    cancelPendingAnimations();
    activePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    attachWindowPointerCleanup();

    if (activePointersRef.current.size === 1) {
      if (isDrawSurface) {
        dragOriginRef.current = null;
        pinchStateRef.current = null;
        return;
      }
      dragOriginRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        moved: false,
      };
      pinchStateRef.current = null;
    } else if (activePointersRef.current.size === 2) {
      const points = Array.from(activePointersRef.current.values());
      const p1 = points[0];
      const p2 = points[1];
      if (p1 !== undefined && p2 !== undefined) {
        const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        pinchStateRef.current = {
          lastDistance: Math.max(1, dist),
          lastMidX: (p1.x + p2.x) / 2,
          lastMidY: (p1.y + p2.y) / 2,
        };
      }
      for (const activeId of activePointersRef.current.keys()) {
        tryCapturePointer(activeId);
      }
      dragOriginRef.current = null;
      suppressNextClickRef.current = true;
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!activePointersRef.current.has(event.pointerId)) {
      return;
    }
    activePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (activePointersRef.current.size >= 2 && pinchStateRef.current !== null) {
      const points = Array.from(activePointersRef.current.values());
      const p1 = points[0];
      const p2 = points[1];
      const viewport = viewportRef.current;
      if (p1 === undefined || p2 === undefined || viewport === null) {
        return;
      }
      const rect = viewport.getBoundingClientRect();
      const dist = Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      const midX = (p1.x + p2.x) / 2;
      const midY = (p1.y + p2.y) / 2;
      const scaleRatio = dist / pinchStateRef.current.lastDistance;
      const dx = midX - pinchStateRef.current.lastMidX;
      const dy = midY - pinchStateRef.current.lastMidY;

      const translated: ViewportTransform = {
        tx: liveTransformRef.current.tx + dx,
        ty: liveTransformRef.current.ty + dy,
        scale: liveTransformRef.current.scale,
      };
      liveTransformRef.current = zoomTransformAroundPoint(
        translated,
        translated.scale * scaleRatio,
        midX - rect.left,
        midY - rect.top,
        minScale,
        maxScale,
      );
      pinchStateRef.current = {
        lastDistance: dist,
        lastMidX: midX,
        lastMidY: midY,
      };
      gestureDirtyRef.current = true;
      scheduleStageTransformWrite();
      return;
    }

    const drag = dragOriginRef.current;
    if (drag !== null && drag.pointerId === event.pointerId) {
      const totalDist = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (!drag.moved && totalDist >= DRAG_THRESHOLD_PX) {
        drag.moved = true;
        suppressNextClickRef.current = true;
        tryCapturePointer(event.pointerId);
      }
      if (drag.moved) {
        const dx = event.clientX - drag.lastX;
        const dy = event.clientY - drag.lastY;
        drag.lastX = event.clientX;
        drag.lastY = event.clientY;
        liveTransformRef.current = {
          tx: liveTransformRef.current.tx + dx,
          ty: liveTransformRef.current.ty + dy,
          scale: liveTransformRef.current.scale,
        };
        gestureDirtyRef.current = true;
        scheduleStageTransformWrite();
      }
    }
  };

  const handlePointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    finalizePointer(event.pointerId);
  };

  const applyZoomStep = (factor: number) => {
    cancelPendingAnimations();
    liveTransformRef.current = zoomTransformAroundPoint(
      liveTransformRef.current,
      liveTransformRef.current.scale * factor,
      containerSize.width / 2,
      containerSize.height / 2,
      minScale,
      maxScale,
    );
    commitLiveTransform(true);
  };

  const applyFitFloor = () => {
    animateOrJumpTo(baseFitTransform, true);
  };

  const handleViewportClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if (mode === "edit") {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest("[data-canvas-ui='true']") !== null) {
      return;
    }

    const viewport = viewportRef.current;
    if (viewport === null) {
      return;
    }

    const rect = viewport.getBoundingClientRect();
    const localX = event.clientX - rect.left;
    const localY = event.clientY - rect.top;
    const regionEl = target?.closest("[data-region-id]") as HTMLElement | null;
    const clickedRegionId = regionEl?.getAttribute("data-region-id") ?? null;

    // Synthetic keyboard / coordinate-less clicks on a specific region select it directly
    if (clickedRegionId !== null && event.clientX === 0 && event.clientY === 0) {
      setOverlapChooser(null);
      onSelectRegion(clickedRegionId);
      return;
    }

    const candidates = findHitCandidatesAtPoint(
      visibleRegions,
      localX,
      localY,
      liveTransformRef.current,
      planWidth,
      planHeight,
      MIN_HIT_TARGET_PX,
    );

    if (candidates.length >= 2) {
      const clampedX = Math.max(8, Math.min(localX, Math.max(8, containerSize.width - 248)));
      const clampedY = Math.max(8, Math.min(localY, Math.max(8, containerSize.height - 180)));
      setOverlapChooser({ x: clampedX, y: clampedY, candidates });
      return;
    }

    setOverlapChooser(null);

    if (candidates.length === 1 && candidates[0] !== undefined) {
      onSelectRegion(candidates[0].id);
      return;
    }

    if (clickedRegionId !== null) {
      onSelectRegion(clickedRegionId);
      return;
    }

    onClearFocus();
  };

  const handleViewportKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (target !== null) {
      if (target.closest("[data-canvas-ui='true']") !== null) {
        return;
      }
      if (target.matches("input, textarea, select, [contenteditable='true']")) {
        return;
      }
      if (target.closest("button") !== null && target.closest("[data-region-id]") === null) {
        return;
      }
    }

    if (event.key === "Escape") {
      if (overlapChooser !== null) {
        setOverlapChooser(null);
        return;
      }
      onClearFocus();
      return;
    }

    let panDx = 0;
    let panDy = 0;
    if (event.key === "ArrowLeft") panDx = KEYBOARD_PAN_STEP_PX;
    else if (event.key === "ArrowRight") panDx = -KEYBOARD_PAN_STEP_PX;
    else if (event.key === "ArrowUp") panDy = KEYBOARD_PAN_STEP_PX;
    else if (event.key === "ArrowDown") panDy = -KEYBOARD_PAN_STEP_PX;

    if (panDx !== 0 || panDy !== 0) {
      event.preventDefault();
      cancelPendingAnimations();
      liveTransformRef.current = {
        ...liveTransformRef.current,
        tx: liveTransformRef.current.tx + panDx,
        ty: liveTransformRef.current.ty + panDy,
      };
      commitLiveTransform(true);
      return;
    }

    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      applyZoomStep(ZOOM_STEP_FACTOR);
      return;
    }

    if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      applyZoomStep(1 / ZOOM_STEP_FACTOR);
      return;
    }

    if (event.key === "0") {
      event.preventDefault();
      applyFitFloor();
    }
  };

  const screenToNormalized = useCallback(
    (clientX: number, clientY: number): NormalizedPoint => {
      const viewport = viewportRef.current;
      if (viewport === null) {
        return [0, 0];
      }
      return screenToNormalizedPoint(
        clientX,
        clientY,
        viewport.getBoundingClientRect(),
        liveTransformRef.current,
        planWidth,
        planHeight,
      );
    },
    [planWidth, planHeight],
  );

  // Focus veil geometry (disabled in edit mode)
  const hasExploreFocus = mode === "explore" && focus.kind !== "none";
  const showRoomBlur = hasExploreFocus && focus.kind === "room" && focusedRoom !== undefined;

  const focusCutoutPolygons = useMemo<readonly (readonly NormalizedPoint[])[]>(() => {
    if (!hasExploreFocus) {
      return [];
    }
    if (focus.kind === "room" && focusedRoom !== undefined) {
      return [focusedRoom.polygon];
    }
    if (focus.kind === "component" && focusedComponent !== undefined) {
      return [focusedComponent.polygon];
    }
    if (focus.kind === "item") {
      return floorRegions.filter((r) => highlightedItemRegionSet.has(r.id)).map((r) => r.polygon);
    }
    return [];
  }, [
    hasExploreFocus,
    focus.kind,
    focusedRoom,
    focusedComponent,
    floorRegions,
    highlightedItemRegionSet,
  ]);

  const washPathD = useMemo(() => {
    if (!hasExploreFocus) {
      return "";
    }
    const outer = `M 0 0 H ${planWidth} V ${planHeight} H 0 Z`;
    const holes = focusCutoutPolygons
      .map((poly) => polygonToSvgPathSubpath(poly, planWidth, planHeight))
      .join(" ");
    return `${outer} ${holes}`;
  }, [hasExploreFocus, planWidth, planHeight, focusCutoutPolygons]);

  const invScale = 1 / Math.max(1e-4, committedTransform.scale);

  const visibleComponentCentroids = useMemo(() => {
    const pts: NormalizedPoint[] = [];
    for (const region of visibleRegions) {
      if (region.kind === "component") {
        const c = polygonCentroid(region.polygon);
        if (c !== null) {
          pts.push(c);
        }
      }
    }
    return pts;
  }, [visibleRegions]);

  const isForegroundRegion = (region: Region): boolean => {
    if (!hasExploreFocus) {
      return true;
    }
    if (focus.kind === "room") {
      return region.id === focus.regionId || region.kind === "component";
    }
    if (focus.kind === "component") {
      return region.id === focus.regionId || focusedComponentParentRoom?.id === region.id;
    }
    if (focus.kind === "item") {
      return highlightedItemRegionSet.has(region.id);
    }
    return true;
  };

  const backgroundRegions = hasExploreFocus
    ? visibleRegions.filter((region) => !isForegroundRegion(region))
    : [];
  const foregroundRegions = hasExploreFocus
    ? visibleRegions.filter((region) => isForegroundRegion(region))
    : visibleRegions;

  const renderRoomTintLayer = (regionList: readonly Region[], isDimmed: boolean) => {
    if (!layers.priorityTint) {
      return null;
    }
    return (
      <g pointerEvents="none" className={isDimmed ? styles.dimmedRegion : undefined}>
        {regionList.map((region) => {
          if (region.kind !== "room" || region.status === "suggested") {
            return null;
          }
          const rollup = rollupsByRegionId[region.id];
          if (rollup === undefined || rollup.open <= 0) {
            return null;
          }
          const tintCls = priorityTintClass(rollup.highest_priority);
          if (tintCls === "") {
            return null;
          }
          return (
            <polygon
              key={`tint-${region.id}`}
              points={polygonToSvgPoints(region.polygon, planWidth, planHeight)}
              className={tintCls}
              stroke="none"
            />
          );
        })}
      </g>
    );
  };

  const renderRegionGroup = (region: Region, isDimmed: boolean) => {
    const bbox = polygonBoundingBox(region.polygon);
    const centroid = polygonCentroid(region.polygon);
    if (bbox === null || centroid === null) {
      return null;
    }
    const isSuggested = region.status === "suggested";
    const effectiveRollup = isSuggested ? undefined : rollupsByRegionId[region.id];
    const hasOpenWork = effectiveRollup !== undefined && effectiveRollup.open > 0;
    const showPriorityTint =
      layers.priorityTint && !isSuggested && hasOpenWork && region.kind === "room";

    const isFocused =
      mode === "explore" &&
      ((focus.kind === "room" && focus.regionId === region.id) ||
        (focus.kind === "component" && focus.regionId === region.id) ||
        (focus.kind === "item" && highlightedItemRegionSet.has(region.id)));

    const isPulsing =
      mode === "explore" &&
      focus.kind === "component" &&
      focus.regionId === region.id &&
      !effectiveReducedMotion;

    const isParentDashed =
      mode === "explore" &&
      focus.kind === "component" &&
      focusedComponentParentRoom?.id === region.id;

    const screenSize = normalizedBoxScreenSize(bbox, committedTransform, planWidth, planHeight);
    const showLabel =
      isFocused ||
      region.kind === "component" ||
      (screenSize.width >= SMALL_ROOM_LABEL_MIN_WIDTH_PX &&
        screenSize.height >= SMALL_ROOM_LABEL_MIN_HEIGHT_PX);

    const needsExpandedHitArea =
      screenSize.width < MIN_HIT_TARGET_PX || screenSize.height < MIN_HIT_TARGET_PX;

    let labelAnchor: NormalizedPoint = centroid;
    if (region.kind === "room" && visibleComponentCentroids.length > 0) {
      const innerComponents = visibleComponentCentroids.filter((pt) =>
        pointInPolygon(pt, region.polygon),
      );
      if (innerComponents.length > 0) {
        const midX = (bbox.min_x + bbox.max_x) / 2;
        const rawCandidates: readonly NormalizedPoint[] = [
          centroid,
          [midX, bbox.min_y + bbox.height * 0.22],
          [midX, bbox.max_y - bbox.height * 0.25],
          [bbox.min_x + bbox.width * 0.3, bbox.min_y + bbox.height * 0.25],
          [bbox.max_x - bbox.width * 0.3, bbox.min_y + bbox.height * 0.25],
          [bbox.min_x + bbox.width * 0.3, bbox.max_y - bbox.height * 0.25],
          [bbox.max_x - bbox.width * 0.3, bbox.max_y - bbox.height * 0.25],
        ];
        const candidates = rawCandidates.filter((pt) => pointInPolygon(pt, region.polygon));

        let bestPoint = centroid;
        let bestMinDist = -1;
        for (const cand of candidates) {
          let minDist = Number.POSITIVE_INFINITY;
          for (const comp of innerComponents) {
            const dist = Math.hypot(
              (cand[0] - comp[0]) * planWidth,
              (cand[1] - comp[1]) * planHeight,
            );
            if (dist < minDist) {
              minDist = dist;
            }
          }
          if (minDist > bestMinDist + 1) {
            bestMinDist = minDist;
            bestPoint = cand;
          }
        }
        labelAnchor = bestPoint;
      }
    }

    const cx = labelAnchor[0] * planWidth;
    const cy = labelAnchor[1] * planHeight;
    const bboxWidthPlan = bbox.width * planWidth;
    const bboxHeightPlan = bbox.height * planHeight;
    const minHitPlan = MIN_HIT_TARGET_PX * invScale;
    const hitW = Math.max(bboxWidthPlan, minHitPlan);
    const hitH = Math.max(bboxHeightPlan, minHitPlan);
    const hitX = ((bbox.min_x + bbox.max_x) / 2) * planWidth - hitW / 2;
    const hitY = ((bbox.min_y + bbox.max_y) / 2) * planHeight - hitH / 2;

    const polygonClasses = [
      styles.regionPolygon,
      isSuggested ? styles.suggestedPolygon : "",
      isFocused ? styles.focusedPolygon : "",
      isPulsing ? styles.pulsingPolygon : "",
      isParentDashed ? styles.parentDashedPolygon : "",
    ]
      .filter(Boolean)
      .join(" ");

    const groupClasses = [styles.regionGroup, isDimmed ? styles.dimmedRegion : ""]
      .filter(Boolean)
      .join(" ");

    const displayLabel = truncateSvgLabel(region.label);
    const labelPillWidth = Math.max(44, displayLabel.length * 7 + 14);
    const showPinnedLabel =
      mode === "explore" && focus.kind === "component" && focus.regionId === region.id;

    return (
      // biome-ignore lint/a11y/useSemanticElements: SVG <g> cannot use HTML <button>; AC-16 requires focusable role="button" regions.
      <g
        key={region.id}
        role="button"
        tabIndex={0}
        aria-label={buildRegionAriaLabel(region, effectiveRollup)}
        data-region-id={region.id}
        data-status={region.status}
        data-priority={showPriorityTint ? effectiveRollup?.highest_priority : undefined}
        data-focused={isFocused ? "true" : "false"}
        data-dimmed={isDimmed ? "true" : "false"}
        data-pulsing={isPulsing ? "true" : "false"}
        data-parent-dashed={isParentDashed ? "true" : "false"}
        className={groupClasses}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            onSelectRegion(region.id);
          }
        }}
      >
        {needsExpandedHitArea && (
          <rect x={hitX} y={hitY} width={hitW} height={hitH} className={styles.hitArea} />
        )}
        <polygon
          points={polygonToSvgPoints(region.polygon, planWidth, planHeight)}
          className={polygonClasses}
        />

        {showLabel && !showPinnedLabel && (
          <g
            data-testid={`region-label-${region.id}`}
            transform={`translate(${cx}, ${cy}) scale(${invScale})`}
          >
            <rect
              x={-labelPillWidth / 2}
              y={-11}
              width={labelPillWidth}
              height={22}
              rx={4}
              className={styles.labelPill}
            />
            <text x={0} y={4} textAnchor="middle" className={styles.labelText}>
              {displayLabel}
            </text>
          </g>
        )}

        {isSuggested && (
          <g
            data-testid={`suggested-tag-${region.id}`}
            transform={`translate(${cx}, ${cy + 20 * invScale}) scale(${invScale})`}
          >
            <rect x={-34} y={-9} width={68} height={18} rx={9} className={styles.suggestedTagBg} />
            <text x={0} y={4} textAnchor="middle" className={styles.suggestedTagText}>
              Suggested
            </text>
          </g>
        )}

        {!isSuggested && layers.openWorkBadges && hasOpenWork && effectiveRollup !== undefined && (
          <g
            data-testid={`open-badge-${region.id}`}
            transform={`translate(${cx}, ${cy + (showLabel ? 22 * invScale : 0)}) scale(${invScale})`}
          >
            <rect x={-16} y={-10} width={32} height={20} rx={10} className={styles.openBadgeBg} />
            <text x={0} y={4} textAnchor="middle" className={styles.openBadgeText}>
              {formatOpenCountBadge(effectiveRollup.open)}
            </text>
            {effectiveRollup.blocked > 0 && (
              <g data-testid={`blocked-marker-${region.id}`} transform="translate(26, 0)">
                <rect
                  x={-10}
                  y={-10}
                  width={20}
                  height={20}
                  rx={10}
                  className={styles.blockedBadgeBg}
                />
                <text x={0} y={4} textAnchor="middle" className={styles.blockedBadgeText}>
                  !
                </text>
              </g>
            )}
          </g>
        )}

        {!isSuggested && region.needs_review === true && (
          <g
            data-testid={`review-marker-${region.id}`}
            transform={`translate(${cx}, ${cy - 22 * invScale}) scale(${invScale})`}
          >
            <rect x={-28} y={-9} width={56} height={18} rx={9} className={styles.reviewTagBg} />
            <text x={0} y={4} textAnchor="middle" className={styles.reviewTagText}>
              Review
            </text>
          </g>
        )}
      </g>
    );
  };

  const pinnedFocusedComponentLabel = (() => {
    if (mode !== "explore" || focus.kind !== "component" || focusedComponent === undefined) {
      return null;
    }
    const bbox = polygonBoundingBox(focusedComponent.polygon);
    const centroid = polygonCentroid(focusedComponent.polygon);
    const displayLabel = truncateSvgLabel(focusedComponent.label);
    const labelPillWidth = Math.max(44, displayLabel.length * 7 + 16);
    const cx = centroid[0] * planWidth;
    // Place clearly above the component (or just inside top if near plan top edge) on topmost SVG layer so no room border bisects it.
    const rawY = bbox.min_y * planHeight - 16 * invScale;
    const pinnedY = Math.max(16 * invScale, rawY);
    return (
      <g
        data-testid="pinned-component-label"
        transform={`translate(${cx}, ${pinnedY}) scale(${invScale})`}
        pointerEvents="none"
      >
        <rect
          x={-labelPillWidth / 2}
          y={-12}
          width={labelPillWidth}
          height={24}
          rx={5}
          className={styles.pinnedLabelPill}
        />
        <text x={0} y={4} textAnchor="middle" className={styles.pinnedLabelText}>
          {displayLabel}
        </text>
      </g>
    );
  })();

  return (
    <div
      ref={viewportRef}
      role="application"
      data-testid="blueprint-canvas-viewport"
      className={`${styles.viewport} ${isPickMode ? styles.pickMode : ""}`}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: Interactive pan/zoom canvas requires keyboard focus for arrow/zoom/fit shortcuts (AC-16).
      tabIndex={0}
      aria-label={`${floor.label} blueprint canvas`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onClick={handleViewportClick}
      onKeyDown={handleViewportKeyDown}
    >
      <div
        ref={stageRef}
        data-testid="blueprint-canvas-stage"
        data-render-count={renderCountRef.current}
        className={styles.stage}
        style={{
          width: planWidth,
          height: planHeight,
          transform: formatTransformCss(committedTransform),
        }}
      >
        {imageUrl !== null ? (
          <img
            key={`${floor.id}:${imageUrl}`}
            src={imageUrl}
            alt={`${floor.label} floor plan`}
            width={planWidth}
            height={planHeight}
            className={styles.planImage}
            decoding="async"
            draggable={false}
          />
        ) : (
          <div
            data-testid="missing-image-placeholder"
            className={styles.placeholderPlan}
            style={{ width: planWidth, height: planHeight }}
          />
        )}

        {showRoomBlur && (
          <div
            data-testid="focus-blur-layer"
            className={styles.blurredPlanLayer}
            aria-hidden="true"
          >
            {imageUrl !== null ? (
              <img
                src={imageUrl}
                alt=""
                width={planWidth}
                height={planHeight}
                className={styles.planImage}
                draggable={false}
              />
            ) : (
              <div
                className={styles.placeholderPlan}
                style={{ width: planWidth, height: planHeight }}
              />
            )}
          </div>
        )}

        {mode !== "edit" && (
          <svg
            className={styles.regionsSvg}
            viewBox={`0 0 ${planWidth} ${planHeight}`}
            width={planWidth}
            height={planHeight}
            role="presentation"
          >
            {showRoomBlur && imageUrl !== null && focusedRoom !== undefined && (
              <>
                <defs>
                  <clipPath id={clipId}>
                    <polygon
                      points={polygonToSvgPoints(focusedRoom.polygon, planWidth, planHeight)}
                    />
                  </clipPath>
                </defs>
                <image
                  href={imageUrl}
                  x={0}
                  y={0}
                  width={planWidth}
                  height={planHeight}
                  clipPath={`url(#${clipId})`}
                  className={styles.sharpPlanSvgImage}
                  preserveAspectRatio="none"
                />
              </>
            )}

            {renderRoomTintLayer(backgroundRegions, true)}
            {backgroundRegions.map((region) => renderRegionGroup(region, true))}

            {hasExploreFocus && washPathD.length > 0 && (
              <path
                data-testid="focus-wash-layer"
                d={washPathD}
                fillRule="evenodd"
                className={styles.washPath}
              />
            )}

            {renderRoomTintLayer(foregroundRegions, false)}
            {foregroundRegions.map((region) => renderRegionGroup(region, false))}

            {pinnedFocusedComponentLabel}
          </svg>
        )}

        <div ref={setEditStageMountEl} className={styles.editStageLayer} />
      </div>

      {editOverlaySlot !== undefined && (
        <div className={styles.editOverlayContainer} data-canvas-ui="true">
          {editOverlaySlot({
            transform: committedTransform,
            planWidth,
            planHeight,
            stageMountEl: editStageMountEl,
            screenToNormalized,
          })}
        </div>
      )}

      {imageUrl === null && !hideMissingImageBanner && mode !== "edit" && (
        <div
          className={styles.missingImageBanner}
          data-canvas-ui="true"
          role="status"
          aria-live="polite"
        >
          <p className={styles.missingImageTitle}>Plan image missing</p>
          <p className={styles.missingImageReason}>
            {missingImageReason === "not_in_backup"
              ? "Not included in backup"
              : "Not on this device"}
          </p>
          <p className={styles.missingImageHint}>
            Restoring images keeps your tasks, rooms, and regions untouched.
          </p>
          <div className={styles.missingImageActions}>
            {onReuploadImage !== undefined && (
              <button
                type="button"
                className={`${styles.bannerButton} ${styles.bannerButtonPrimary}`}
                onClick={onReuploadImage}
              >
                Re-upload image
              </button>
            )}
            {onImportImagesFromBackup !== undefined && (
              <button
                type="button"
                className={styles.bannerButton}
                onClick={onImportImagesFromBackup}
              >
                Import images from backup
              </button>
            )}
          </div>
        </div>
      )}

      <section className={styles.zoomControls} data-canvas-ui="true" aria-label="Zoom controls">
        <button
          type="button"
          className={styles.zoomButton}
          aria-label="Zoom in"
          onClick={() => applyZoomStep(ZOOM_STEP_FACTOR)}
        >
          +
        </button>
        <button
          type="button"
          className={styles.zoomButton}
          aria-label="Zoom out"
          onClick={() => applyZoomStep(1 / ZOOM_STEP_FACTOR)}
        >
          −
        </button>
        <button
          type="button"
          className={styles.zoomButton}
          aria-label="Fit floor"
          onClick={applyFitFloor}
        >
          Fit
        </button>
      </section>

      {overlapChooser !== null && (
        <div
          ref={chooserRef}
          data-canvas-ui="true"
          role="menu"
          aria-label="Choose region"
          className={styles.overlapChooser}
          style={{ left: overlapChooser.x, top: overlapChooser.y }}
        >
          <div className={styles.overlapHeader}>Overlapping regions</div>
          {overlapChooser.candidates.map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              role="menuitem"
              className={styles.overlapItem}
              onClick={() => {
                setOverlapChooser(null);
                onSelectRegion(candidate.id);
              }}
            >
              <span className={styles.overlapItemLabel} title={candidate.label}>
                {candidate.label}
              </span>
              <span className={styles.overlapItemKind}>
                {candidate.kind === "component" ? "Component" : "Room"}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildRectanglePolygon,
  clampNormalizedPoint,
  dragPolygonEdge,
  type EntityId,
  insertPolygonVertexAtEdgeMidpoint,
  isErr,
  type NormalizedPoint,
  nudgePolygonVertex,
  type Region,
  type RegionKind,
  removePolygonVertex,
  type SnapGuide,
  snapPointToGeometry,
  translatePolygonClamped,
  validateNormalizedPolygon,
} from "../../domain";
import type { DrawShapeMode } from "./BlueprintEditChrome";

const DRAG_THRESHOLD_PX = 4;
const RECT_DRAG_FINISH_PX = 8;
const SNAP_TOLERANCE_PX = 9;
const CLOSE_POLYGON_RADIUS_PX = 22;

type DragSession =
  | {
      readonly kind: "vertex";
      readonly regionId: EntityId;
      readonly vertexIndex: number;
      readonly pointerId: number;
      readonly pointerType: string;
      readonly startClientX: number;
      readonly startClientY: number;
      readonly pointerOrigin: NormalizedPoint;
      readonly initialVertex: NormalizedPoint;
      readonly initialPolygon: readonly NormalizedPoint[];
      moved: boolean;
    }
  | {
      readonly kind: "edge";
      readonly regionId: EntityId;
      readonly edgeIndex: number;
      readonly pointerId: number;
      readonly pointerType: string;
      readonly startClientX: number;
      readonly startClientY: number;
      readonly pointerOrigin: NormalizedPoint;
      readonly initialPolygon: readonly NormalizedPoint[];
      moved: boolean;
    }
  | {
      readonly kind: "body";
      readonly regionId: EntityId;
      readonly pointerId: number;
      readonly pointerOrigin: NormalizedPoint;
      readonly initialPolygon: readonly NormalizedPoint[];
    };

interface ActiveDrawPointer {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly startPoint: NormalizedPoint;
}

export interface LoupeState {
  readonly focalPoint: NormalizedPoint;
  readonly placement: "left" | "right";
}

function triggerSnapHaptic(
  prevKeyRef: React.MutableRefObject<string>,
  guides: readonly SnapGuide[],
): void {
  const key = guides.map((g) => `${g.axis}:${g.value.toFixed(4)}`).join("|");
  if (key.length > 0 && key !== prevKeyRef.current) {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      try {
        navigator.vibrate(8);
      } catch {
        // Ignore browsers blocking vibration
      }
    }
  }
  prevKeyRef.current = key;
}

export interface UseBlueprintEditInteractionsParams {
  readonly regions: readonly Region[];
  readonly selectedRegionId: EntityId | null;
  readonly selectedRegion: Region | undefined;
  readonly planWidth: number;
  readonly planHeight: number;
  readonly safeScale: number;
  readonly overlayRef: React.RefObject<HTMLDivElement | null>;
  readonly drawMode: RegionKind | null;
  readonly drawShape: DrawShapeMode;
  readonly snapEnabled: boolean;
  readonly draftVertices: readonly NormalizedPoint[];
  readonly rectStartCorner: NormalizedPoint | null;
  readonly setDraftVertices: React.Dispatch<React.SetStateAction<readonly NormalizedPoint[]>>;
  readonly setRectStartCorner: React.Dispatch<React.SetStateAction<NormalizedPoint | null>>;
  readonly setInlineError: React.Dispatch<React.SetStateAction<string | null>>;
  readonly screenToNormalized: (clientX: number, clientY: number) => NormalizedPoint;
  readonly onCommitGeometry: (regionId: EntityId, polygon: readonly NormalizedPoint[]) => void;
  readonly onSelectRegion: (regionId: EntityId | null) => void;
  readonly onFinishDrawing: (vertices: readonly NormalizedPoint[], mode: RegionKind) => void;
}

export function useBlueprintEditInteractions({
  regions,
  selectedRegionId,
  selectedRegion,
  planWidth,
  planHeight,
  safeScale,
  overlayRef,
  drawMode,
  drawShape,
  snapEnabled,
  draftVertices,
  rectStartCorner,
  setDraftVertices,
  setRectStartCorner,
  setInlineError,
  screenToNormalized,
  onCommitGeometry,
  onSelectRegion,
  onFinishDrawing,
}: UseBlueprintEditInteractionsParams) {
  const snapToleranceX = SNAP_TOLERANCE_PX / Math.max(1, planWidth * safeScale);
  const snapToleranceY = SNAP_TOLERANCE_PX / Math.max(1, planHeight * safeScale);

  const lastSnapKeyRef = useRef("");
  const [liveDrawPoint, setLiveDrawPoint] = useState<NormalizedPoint | null>(null);
  const [activeGuides, setActiveGuides] = useState<readonly SnapGuide[]>([]);
  const [loupeState, setLoupeState] = useState<LoupeState | null>(null);
  const [selectedVertexIndex, setSelectedVertexIndex] = useState<number | null>(null);
  const [draftEditPolygon, setDraftEditPolygon] = useState<{
    readonly regionId: EntityId;
    readonly polygon: readonly NormalizedPoint[];
  } | null>(null);

  const dragRef = useRef<DragSession | null>(null);
  const draftEditPolygonRef = useRef<{
    readonly regionId: EntityId;
    readonly polygon: readonly NormalizedPoint[];
  } | null>(null);
  const activePointersRef = useRef<Set<number>>(new Set());
  const multiTouchGestureRef = useRef(false);
  const activeDrawPointerRef = useRef<ActiveDrawPointer | null>(null);

  const computeLoupePlacement = useCallback(
    (clientX: number): "left" | "right" => {
      const rect = overlayRef.current?.getBoundingClientRect();
      if (rect === undefined || rect.width <= 0) return "left";
      return clientX >= rect.left + rect.width / 2 ? "left" : "right";
    },
    [overlayRef],
  );

  const neighborPolygonsFor = useCallback(
    (excludeRegionId: EntityId | null): readonly (readonly NormalizedPoint[])[] =>
      regions.filter((r) => r.id !== excludeRegionId).map((r) => r.polygon),
    [regions],
  );

  const resolveSnappedPoint = useCallback(
    (
      rawPoint: NormalizedPoint,
      selfRefPoints: readonly NormalizedPoint[],
      excludeRegionId: EntityId | null,
    ): { readonly point: NormalizedPoint; readonly guides: readonly SnapGuide[] } => {
      const clamped = clampNormalizedPoint(rawPoint);
      if (!snapEnabled) {
        return { point: clamped, guides: [] };
      }
      const snapped = snapPointToGeometry({
        point: clamped,
        selfReferencePoints: selfRefPoints,
        neighborPolygons: neighborPolygonsFor(excludeRegionId),
        toleranceX: snapToleranceX,
        toleranceY: snapToleranceY,
      });
      return { point: snapped.point, guides: snapped.guides };
    },
    [snapEnabled, neighborPolygonsFor, snapToleranceX, snapToleranceY],
  );

  const clearTransientFeedback = useCallback(() => {
    setActiveGuides([]);
    setLoupeState(null);
    setLiveDrawPoint(null);
    lastSnapKeyRef.current = "";
  }, []);

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const session = dragRef.current;
      if (session === null || session.pointerId !== event.pointerId) return;

      const currRaw = screenToNormalized(event.clientX, event.clientY);
      const dx = currRaw[0] - session.pointerOrigin[0];
      const dy = currRaw[1] - session.pointerOrigin[1];

      if (session.kind === "vertex") {
        if (!session.moved) {
          if (
            Math.hypot(event.clientX - session.startClientX, event.clientY - session.startClientY) <
            DRAG_THRESHOLD_PX
          ) {
            return;
          }
          session.moved = true;
          setSelectedVertexIndex(session.vertexIndex);
        }
        const candidate: NormalizedPoint = [
          session.initialVertex[0] + dx,
          session.initialVertex[1] + dy,
        ];
        const selfRefs = session.initialPolygon.filter((_, idx) => idx !== session.vertexIndex);
        const { point, guides } = resolveSnappedPoint(candidate, selfRefs, session.regionId);
        const nextPoly = session.initialPolygon.map((v, idx) =>
          idx === session.vertexIndex ? point : v,
        );
        const nextDraft = { regionId: session.regionId, polygon: nextPoly };
        draftEditPolygonRef.current = nextDraft;
        setDraftEditPolygon(nextDraft);
        setActiveGuides(guides);
        triggerSnapHaptic(lastSnapKeyRef, guides);
        if (session.pointerType === "touch") {
          setLoupeState({ focalPoint: point, placement: computeLoupePlacement(event.clientX) });
        }
        return;
      }

      if (session.kind === "edge") {
        if (!session.moved) {
          if (
            Math.hypot(event.clientX - session.startClientX, event.clientY - session.startClientY) <
            DRAG_THRESHOLD_PX
          ) {
            return;
          }
          session.moved = true;
          setSelectedVertexIndex(null);
        }
        const dragged = dragPolygonEdge({
          polygon: session.initialPolygon,
          edgeIndex: session.edgeIndex,
          delta: [dx, dy],
          neighborPolygons: neighborPolygonsFor(session.regionId),
          ...(snapEnabled
            ? { snap: { toleranceX: snapToleranceX, toleranceY: snapToleranceY } }
            : {}),
        });
        const nextDraft = { regionId: session.regionId, polygon: dragged.polygon };
        draftEditPolygonRef.current = nextDraft;
        setDraftEditPolygon(nextDraft);
        setActiveGuides(dragged.guides);
        triggerSnapHaptic(lastSnapKeyRef, dragged.guides);
        if (session.pointerType === "touch") {
          const n = dragged.polygon.length;
          const a = dragged.polygon[session.edgeIndex];
          const b = dragged.polygon[(session.edgeIndex + 1) % n];
          if (a !== undefined && b !== undefined) {
            setLoupeState({
              focalPoint: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
              placement: computeLoupePlacement(event.clientX),
            });
          }
        }
        return;
      }

      const nextPoly = translatePolygonClamped(session.initialPolygon, dx, dy);
      const nextDraft = { regionId: session.regionId, polygon: nextPoly };
      draftEditPolygonRef.current = nextDraft;
      setDraftEditPolygon(nextDraft);
    };

    const handlePointerUp = (event: PointerEvent) => {
      const session = dragRef.current;
      if (session === null || session.pointerId !== event.pointerId) return;

      dragRef.current = null;
      const latest = draftEditPolygonRef.current;
      draftEditPolygonRef.current = null;
      setDraftEditPolygon(null);
      clearTransientFeedback();

      if (session.kind === "vertex" && !session.moved) {
        setSelectedVertexIndex((prev) =>
          prev === session.vertexIndex ? null : session.vertexIndex,
        );
        return;
      }

      if (session.kind === "edge" && !session.moved) {
        const inserted = insertPolygonVertexAtEdgeMidpoint(
          session.initialPolygon,
          session.edgeIndex,
        );
        const validation = validateNormalizedPolygon(inserted, "polygon");
        if (isErr(validation)) {
          setInlineError(validation.error[0]?.message ?? "Invalid polygon shape.");
          return;
        }
        setInlineError(null);
        setSelectedVertexIndex(session.edgeIndex + 1);
        onCommitGeometry(session.regionId, validation.value);
        return;
      }

      if (latest === null || latest.regionId !== session.regionId) {
        return;
      }

      const validation = validateNormalizedPolygon(latest.polygon, "polygon");
      if (isErr(validation)) {
        setInlineError(validation.error[0]?.message ?? "Invalid polygon shape.");
        return;
      }

      setInlineError(null);
      onCommitGeometry(session.regionId, latest.polygon);
    };

    const handlePointerCancel = (event: PointerEvent) => {
      const session = dragRef.current;
      if (session === null || session.pointerId !== event.pointerId) return;

      dragRef.current = null;
      draftEditPolygonRef.current = null;
      setDraftEditPolygon(null);
      clearTransientFeedback();
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
    };
  }, [
    screenToNormalized,
    onCommitGeometry,
    resolveSnappedPoint,
    neighborPolygonsFor,
    snapEnabled,
    snapToleranceX,
    snapToleranceY,
    computeLoupePlacement,
    clearTransientFeedback,
    setInlineError,
  ]);

  // Clear transient draw feedback & pointer bookkeeping whenever drawMode exits
  useEffect(() => {
    if (drawMode !== null) return;
    activePointersRef.current.clear();
    multiTouchGestureRef.current = false;
    activeDrawPointerRef.current = null;
    clearTransientFeedback();
  }, [drawMode, clearTransientFeedback]);

  // Reconcile drawing pointer moves, releases, and cancels at window level so two-finger
  // pinch-zoom (captured by BlueprintCanvas) and pointer releases outside the SVG never leak
  // pointerIds or wedge drawing/loupe state.
  useEffect(() => {
    if (drawMode === null) return undefined;

    const handleWindowDrawMove = (event: PointerEvent) => {
      if (multiTouchGestureRef.current) return;
      const active = activeDrawPointerRef.current;
      if (active === null || active.pointerId !== event.pointerId) return;

      const rawPt = clampNormalizedPoint(screenToNormalized(event.clientX, event.clientY));
      const selfRefs = drawShape === "rectangle" ? [] : draftVertices;
      const { point, guides } = resolveSnappedPoint(rawPt, selfRefs, null);
      setLiveDrawPoint(point);
      setActiveGuides(guides);
      triggerSnapHaptic(lastSnapKeyRef, guides);
      if (active.pointerType === "touch") {
        setLoupeState({ focalPoint: point, placement: computeLoupePlacement(event.clientX) });
      }
    };

    const handleWindowDrawUp = (event: PointerEvent) => {
      const wasTracked =
        activePointersRef.current.has(event.pointerId) ||
        activeDrawPointerRef.current?.pointerId === event.pointerId;
      if (!wasTracked) return;

      activePointersRef.current.delete(event.pointerId);

      if (multiTouchGestureRef.current) {
        if (activePointersRef.current.size === 0) {
          multiTouchGestureRef.current = false;
        }
        activeDrawPointerRef.current = null;
        clearTransientFeedback();
        return;
      }

      if (event.button !== 0 && event.pointerType === "mouse") {
        activeDrawPointerRef.current = null;
        clearTransientFeedback();
        return;
      }

      const active = activeDrawPointerRef.current;
      activeDrawPointerRef.current = null;
      const rawPt = clampNormalizedPoint(screenToNormalized(event.clientX, event.clientY));

      if (drawShape === "rectangle") {
        const dragDist =
          active !== null
            ? Math.hypot(event.clientX - active.startClientX, event.clientY - active.startClientY)
            : 0;
        const anchorCorner =
          rectStartCorner !== null
            ? rectStartCorner
            : dragDist >= RECT_DRAG_FINISH_PX && active !== null
              ? active.startPoint
              : null;
        const { point: snappedEnd } = resolveSnappedPoint(rawPt, [], null);
        clearTransientFeedback();

        if (anchorCorner === null) {
          setInlineError(null);
          setRectStartCorner(snappedEnd);
          return;
        }

        const rectPoly = buildRectanglePolygon(anchorCorner, snappedEnd);
        if (rectPoly === null) {
          setInlineError("Drag or tap two opposite corners to form a valid rectangle.");
          setRectStartCorner(null);
          return;
        }
        onFinishDrawing(rectPoly, drawMode);
        return;
      }

      const first = draftVertices[0];
      if (draftVertices.length >= 3 && first !== undefined) {
        const distScreenPx =
          Math.hypot((rawPt[0] - first[0]) * planWidth, (rawPt[1] - first[1]) * planHeight) *
          safeScale;
        if (distScreenPx <= CLOSE_POLYGON_RADIUS_PX) {
          clearTransientFeedback();
          onFinishDrawing(draftVertices, drawMode);
          return;
        }
      }

      const { point: snappedPt } = resolveSnappedPoint(rawPt, draftVertices, null);
      clearTransientFeedback();
      setInlineError(null);
      setDraftVertices((prev) => [...prev, snappedPt]);
    };

    const handleWindowDrawCancel = (event: PointerEvent) => {
      const wasTracked =
        activePointersRef.current.has(event.pointerId) ||
        activeDrawPointerRef.current?.pointerId === event.pointerId;
      if (!wasTracked) return;

      activePointersRef.current.delete(event.pointerId);
      if (activeDrawPointerRef.current?.pointerId === event.pointerId) {
        activeDrawPointerRef.current = null;
      }
      if (activePointersRef.current.size === 0) {
        multiTouchGestureRef.current = false;
      }
      clearTransientFeedback();
    };

    window.addEventListener("pointermove", handleWindowDrawMove);
    window.addEventListener("pointerup", handleWindowDrawUp, { capture: true });
    window.addEventListener("pointercancel", handleWindowDrawCancel, { capture: true });
    return () => {
      window.removeEventListener("pointermove", handleWindowDrawMove);
      window.removeEventListener("pointerup", handleWindowDrawUp, { capture: true });
      window.removeEventListener("pointercancel", handleWindowDrawCancel, { capture: true });
    };
  }, [
    drawMode,
    drawShape,
    draftVertices,
    rectStartCorner,
    planWidth,
    planHeight,
    safeScale,
    screenToNormalized,
    resolveSnappedPoint,
    computeLoupePlacement,
    clearTransientFeedback,
    setDraftVertices,
    setRectStartCorner,
    setInlineError,
    onFinishDrawing,
  ]);

  const handleSvgPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (drawMode === null) return;
    if (event.button !== 0 && event.pointerType === "mouse") return;
    activePointersRef.current.add(event.pointerId);
    if (activePointersRef.current.size >= 2) {
      multiTouchGestureRef.current = true;
      activeDrawPointerRef.current = null;
      clearTransientFeedback();
      return;
    }

    const rawPt = clampNormalizedPoint(screenToNormalized(event.clientX, event.clientY));
    const selfRefs = drawShape === "rectangle" ? [] : draftVertices;
    const { point, guides } = resolveSnappedPoint(rawPt, selfRefs, null);
    activeDrawPointerRef.current = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startPoint: point,
    };
    setLiveDrawPoint(point);
    setActiveGuides(guides);
    if (event.pointerType === "touch") {
      setLoupeState({ focalPoint: point, placement: computeLoupePlacement(event.clientX) });
    }
  };

  const handleSvgPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (drawMode === null || multiTouchGestureRef.current) return;
    if (activeDrawPointerRef.current !== null) return;
    if (drawShape !== "rectangle" || rectStartCorner === null) return;

    const rawPt = clampNormalizedPoint(screenToNormalized(event.clientX, event.clientY));
    const { point, guides } = resolveSnappedPoint(rawPt, [], null);
    setLiveDrawPoint(point);
    setActiveGuides(guides);
  };

  const handleSvgPointerUp = (_event: React.PointerEvent<SVGSVGElement>) => {};

  const handleSvgPointerCancel = (_event: React.PointerEvent<SVGSVGElement>) => {};

  const startVertexDrag = (
    event: React.PointerEvent<SVGCircleElement>,
    region: Region,
    vertexIndex: number,
  ) => {
    event.stopPropagation();
    const initialVertex = region.polygon[vertexIndex];
    if (initialVertex === undefined) return;
    dragRef.current = {
      kind: "vertex",
      regionId: region.id,
      vertexIndex,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startClientX: event.clientX,
      startClientY: event.clientY,
      pointerOrigin: screenToNormalized(event.clientX, event.clientY),
      initialVertex,
      initialPolygon: region.polygon,
      moved: false,
    };
  };

  const startEdgeDrag = (
    event: React.PointerEvent<SVGCircleElement>,
    region: Region,
    edgeIndex: number,
  ) => {
    event.stopPropagation();
    dragRef.current = {
      kind: "edge",
      regionId: region.id,
      edgeIndex,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startClientX: event.clientX,
      startClientY: event.clientY,
      pointerOrigin: screenToNormalized(event.clientX, event.clientY),
      initialPolygon: region.polygon,
      moved: false,
    };
  };

  const startBodyDrag = (event: React.PointerEvent<SVGPolygonElement>, region: Region) => {
    event.stopPropagation();
    if (region.id !== selectedRegionId) {
      onSelectRegion(region.id);
      return;
    }
    setSelectedVertexIndex(null);
    dragRef.current = {
      kind: "body",
      regionId: region.id,
      pointerId: event.pointerId,
      pointerOrigin: screenToNormalized(event.clientX, event.clientY),
      initialPolygon: region.polygon,
    };
  };

  const handleNudgeSelectedVertex = useCallback(
    (dxPx: number, dyPx: number) => {
      if (selectedRegion === undefined || selectedVertexIndex === null) return;
      const dx = dxPx / Math.max(1, planWidth * safeScale);
      const dy = dyPx / Math.max(1, planHeight * safeScale);
      const nudged = nudgePolygonVertex(selectedRegion.polygon, selectedVertexIndex, dx, dy);
      const validation = validateNormalizedPolygon(nudged, "polygon");
      if (isErr(validation)) {
        setInlineError(validation.error[0]?.message ?? "Invalid polygon shape.");
        return;
      }
      setInlineError(null);
      onCommitGeometry(selectedRegion.id, validation.value);
    },
    [
      selectedRegion,
      selectedVertexIndex,
      planWidth,
      planHeight,
      safeScale,
      onCommitGeometry,
      setInlineError,
    ],
  );

  const canRemoveSelectedVertex = useMemo(() => {
    if (selectedRegion === undefined || selectedVertexIndex === null) return false;
    return removePolygonVertex(selectedRegion.polygon, selectedVertexIndex) !== null;
  }, [selectedRegion, selectedVertexIndex]);

  const handleRemoveSelectedVertex = useCallback(() => {
    if (selectedRegion === undefined || selectedVertexIndex === null) return;
    const nextPoly = removePolygonVertex(selectedRegion.polygon, selectedVertexIndex);
    if (nextPoly === null) {
      setInlineError("Cannot remove this corner without creating an invalid shape.");
      return;
    }
    setInlineError(null);
    setSelectedVertexIndex(null);
    onCommitGeometry(selectedRegion.id, nextPoly);
  }, [selectedRegion, selectedVertexIndex, onCommitGeometry, setInlineError]);

  const liveRectPreviewPoly = useMemo(() => {
    if (drawMode === null || drawShape !== "rectangle" || liveDrawPoint === null) return null;
    const cornerA = rectStartCorner ?? activeDrawPointerRef.current?.startPoint ?? null;
    if (cornerA === null) return null;
    return buildRectanglePolygon(cornerA, liveDrawPoint);
  }, [drawMode, drawShape, rectStartCorner, liveDrawPoint]);

  const livePolyPreviewPoints = useMemo(() => {
    if (drawMode === null || drawShape !== "polygon") return null;
    if (liveDrawPoint !== null) return [...draftVertices, liveDrawPoint];
    return draftVertices.length > 0 ? draftVertices : null;
  }, [drawMode, drawShape, draftVertices, liveDrawPoint]);

  return {
    activeGuides,
    loupeState,
    selectedVertexIndex,
    setSelectedVertexIndex,
    draftEditPolygon,
    liveRectPreviewPoly,
    livePolyPreviewPoints,
    canRemoveSelectedVertex,
    clearTransientFeedback,
    handleSvgPointerDown,
    handleSvgPointerMove,
    handleSvgPointerUp,
    handleSvgPointerCancel,
    startVertexDrag,
    startEdgeDrag,
    startBodyDrag,
    handleNudgeSelectedVertex,
    handleRemoveSelectedVertex,
  };
}

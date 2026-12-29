import { useCallback, useEffect, useRef, useState } from "react";
import { type EntityId, type IsoDate, validateIsoDate } from "../../domain";

export type PrimaryPillar = "focus" | "explore" | "graph";
export type FocusMode = "queues" | "calendar";
export type FocusSegment = "do-now" | "waiting" | "blocked";
export type ExplorePerspective =
  "spaces" | "gates" | "deliverables" | "tasks" | "bundles" | "contacts";
export type SpaceViewMode = "list" | "map";
export type GraphViewMode = "canvas" | "lineage";

export const EXPLORE_PERSPECTIVES: readonly ExplorePerspective[] = [
  "spaces",
  "gates",
  "deliverables",
  "tasks",
  "bundles",
  "contacts",
];

export const EXPLORE_LAST_PERSPECTIVE_STORAGE_KEY = "casaops.ui.explore.lastPerspective.v1";
export const SPACE_VIEW_MODE_STORAGE_KEY = "casaops.ui.explore.spaceViewMode.v1";

export interface AppRoute {
  readonly pillar: PrimaryPillar;
  readonly focusMode: FocusMode;
  readonly focusSegment: FocusSegment;
  readonly calendarStart: IsoDate | null;
  readonly explorePerspective: ExplorePerspective;
  readonly inspectId: EntityId | null;
  readonly graphFocusId: EntityId | null;
  readonly graphMode: GraphViewMode | null;
  readonly spaceViewMode?: SpaceViewMode;
  readonly blueprintFloorId?: EntityId | null;
  readonly blueprintFocusId?: EntityId | null;
}

export interface NavigateToCalendarOptions {
  readonly start?: IsoDate | null;
  readonly inspectId?: EntityId | null;
  readonly push?: boolean;
}

export interface NavigateToGraphOptions {
  readonly focusId?: EntityId | null;
  readonly mode?: GraphViewMode | null;
  readonly push?: boolean;
  readonly closeInspect?: boolean;
}

export interface NavigateToBlueprintMapOptions {
  readonly floorId?: EntityId | null;
  readonly focusId?: EntityId | null;
  readonly replace?: boolean;
  readonly closeInspect?: boolean;
}

export interface ParsedHashRoute {
  readonly route: AppRoute;
  readonly needsNormalization: boolean;
}

export interface UseHashRouterResult {
  readonly route: AppRoute;
  readonly drawerStack: readonly EntityId[];
  readonly graphFocusStack: readonly EntityId[];
  readonly navigatePillar: (pillar: PrimaryPillar) => void;
  readonly navigateFocusSegment: (segment: FocusSegment) => void;
  readonly navigateFocusQueues: () => void;
  readonly navigateFocusCalendar: (options?: NavigateToCalendarOptions) => void;
  readonly setCalendarStart: (
    start: IsoDate | null,
    options?: { readonly replace?: boolean },
  ) => void;
  readonly navigateExplorePerspective: (perspective: ExplorePerspective) => void;
  readonly navigateToBlueprintMap: (options?: NavigateToBlueprintMapOptions) => void;
  readonly navigateToSpacesList: (options?: { readonly replace?: boolean }) => void;
  readonly navigateToGraph: (options?: NavigateToGraphOptions) => void;
  readonly pushGraphFocus: (entityId: EntityId) => void;
  readonly popGraphFocus: () => void;
  readonly setGraphFocus: (
    entityId: EntityId | null,
    options?: { readonly replace?: boolean; readonly clearStack?: boolean },
  ) => void;
  readonly setGraphMode: (
    mode: GraphViewMode | null,
    options?: { readonly replace?: boolean },
  ) => void;
  readonly openInspect: (entityId: EntityId) => void;
  readonly pushInspect: (entityId: EntityId) => void;
  readonly popInspect: () => void;
  readonly closeInspect: () => void;
  readonly pruneInspectIds: (exists: (id: EntityId) => boolean) => void;
  readonly pruneGraphFocusIds: (exists: (id: EntityId) => boolean) => {
    readonly removedFocusId: EntityId | null;
    readonly nextFocusId: EntityId | null;
  };
}

interface RouterHistoryState {
  readonly casaopsDrawerStack: readonly EntityId[];
  readonly casaopsGraphFocusStack?: readonly EntityId[];
  readonly focusMode?: FocusMode;
  readonly focusSegment: FocusSegment;
  readonly calendarStart?: IsoDate | null;
  readonly explorePerspective?: ExplorePerspective;
  readonly graphFocusId?: EntityId | null;
  readonly graphMode?: GraphViewMode | null;
  readonly spaceViewMode?: SpaceViewMode;
  readonly blueprintFloorId?: EntityId | null;
  readonly blueprintFocusId?: EntityId | null;
  readonly casaopsPushedInspectDepth: number;
  readonly casaopsPushedGraphFocusDepth?: number;
}

const DEFAULT_ROUTE: AppRoute = {
  pillar: "focus",
  focusMode: "queues",
  focusSegment: "do-now",
  calendarStart: null,
  explorePerspective: "spaces",
  inspectId: null,
  graphFocusId: null,
  graphMode: null,
};

function isFocusMode(value: unknown): value is FocusMode {
  return value === "queues" || value === "calendar";
}

function isFocusSegment(value: string): value is FocusSegment {
  return value === "do-now" || value === "waiting" || value === "blocked";
}

function parseCalendarStartParam(raw: string | null): IsoDate | null {
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return null;
  }
  return validateIsoDate(trimmed).ok ? trimmed : null;
}

function isExplorePerspective(value: string): value is ExplorePerspective {
  return (
    value === "spaces" ||
    value === "gates" ||
    value === "deliverables" ||
    value === "tasks" ||
    value === "bundles" ||
    value === "contacts"
  );
}

function parseGraphModeParam(raw: string | null): GraphViewMode | null {
  if (raw === null) {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "canvas" || normalized === "map") {
    return "canvas";
  }
  if (normalized === "lineage" || normalized === "chain") {
    return "lineage";
  }
  return null;
}

function isGraphViewMode(value: unknown): value is GraphViewMode {
  return value === "canvas" || value === "lineage";
}

function arraysEqual(a: readonly EntityId[], b: readonly EntityId[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function isSpaceViewMode(value: unknown): value is SpaceViewMode {
  return value === "list" || value === "map";
}

function routesEqual(a: AppRoute, b: AppRoute): boolean {
  return (
    a.pillar === b.pillar &&
    a.focusMode === b.focusMode &&
    a.focusSegment === b.focusSegment &&
    a.calendarStart === b.calendarStart &&
    a.explorePerspective === b.explorePerspective &&
    a.inspectId === b.inspectId &&
    a.graphFocusId === b.graphFocusId &&
    a.graphMode === b.graphMode &&
    (a.spaceViewMode ?? "list") === (b.spaceViewMode ?? "list") &&
    (a.blueprintFloorId ?? null) === (b.blueprintFloorId ?? null) &&
    (a.blueprintFocusId ?? null) === (b.blueprintFocusId ?? null)
  );
}

export function readLastExplorePerspective(): ExplorePerspective {
  if (typeof window === "undefined") {
    return "spaces";
  }
  try {
    const raw = window.localStorage.getItem(EXPLORE_LAST_PERSPECTIVE_STORAGE_KEY);
    if (raw !== null && isExplorePerspective(raw)) {
      return raw;
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return "spaces";
}

function writeLastExplorePerspective(perspective: ExplorePerspective): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(EXPLORE_LAST_PERSPECTIVE_STORAGE_KEY, perspective);
  } catch {
    // Ignore storage quota or restricted browsing errors
  }
}

export function readSpaceViewMode(): SpaceViewMode {
  if (typeof window === "undefined") {
    return "list";
  }
  try {
    const raw = window.localStorage.getItem(SPACE_VIEW_MODE_STORAGE_KEY);
    if (raw !== null && isSpaceViewMode(raw)) {
      return raw;
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return "list";
}

export function writeSpaceViewMode(mode: SpaceViewMode): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(SPACE_VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota or restricted browsing errors
  }
}

export function serializeHashRoute(route: AppRoute): string {
  const isBlueprintMap =
    route.pillar === "explore" &&
    route.explorePerspective === "spaces" &&
    route.spaceViewMode === "map";

  const basePath =
    route.pillar === "focus"
      ? route.focusMode === "calendar"
        ? "#/focus/calendar"
        : `#/focus/${route.focusSegment}`
      : isBlueprintMap
        ? "#/explore/space/map"
        : route.pillar === "explore"
          ? `#/explore/${route.explorePerspective}`
          : `#/${route.pillar}`;

  const queryParts: string[] = [];
  if (
    route.pillar === "focus" &&
    route.focusMode === "calendar" &&
    route.calendarStart !== null &&
    route.calendarStart.length > 0
  ) {
    queryParts.push(`start=${encodeURIComponent(route.calendarStart)}`);
  }
  if (isBlueprintMap) {
    if (
      route.blueprintFloorId !== undefined &&
      route.blueprintFloorId !== null &&
      route.blueprintFloorId.length > 0
    ) {
      queryParts.push(`floor=${encodeURIComponent(route.blueprintFloorId)}`);
    }
    if (
      route.blueprintFocusId !== undefined &&
      route.blueprintFocusId !== null &&
      route.blueprintFocusId.length > 0
    ) {
      queryParts.push(`focus=${encodeURIComponent(route.blueprintFocusId)}`);
    }
  }
  if (route.pillar === "graph") {
    if (route.graphFocusId !== null && route.graphFocusId.length > 0) {
      queryParts.push(`focus=${encodeURIComponent(route.graphFocusId)}`);
    }
    if (route.graphMode !== null) {
      queryParts.push(`mode=${encodeURIComponent(route.graphMode)}`);
    }
  }
  if (route.inspectId !== null && route.inspectId.length > 0) {
    queryParts.push(`inspect=${encodeURIComponent(route.inspectId)}`);
  }

  return queryParts.length > 0 ? `${basePath}?${queryParts.join("&")}` : basePath;
}

export function parseHashRoute(
  rawHash: string,
  fallbackExplorePerspective?: ExplorePerspective,
): ParsedHashRoute {
  const fallbackExplore: ExplorePerspective = fallbackExplorePerspective ?? "spaces";
  const stripped = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  const queryIndex = stripped.indexOf("?");
  const pathPart = queryIndex === -1 ? stripped : stripped.slice(0, queryIndex);
  const queryPart = queryIndex === -1 ? "" : stripped.slice(queryIndex + 1);

  const params = new URLSearchParams(queryPart);
  const rawInspect = params.get("inspect");
  const inspectId = rawInspect !== null && rawInspect.trim() !== "" ? rawInspect.trim() : null;

  const trimmedPath = pathPart.replace(/^\/+/, "").replace(/\/+$/, "");
  const segments = trimmedPath === "" ? [] : trimmedPath.split("/");

  let route: AppRoute = {
    ...DEFAULT_ROUTE,
    explorePerspective: fallbackExplore,
    inspectId,
  };

  if (segments[0] === "focus") {
    const segmentCandidate = segments.length === 2 ? segments[1] : undefined;
    if (segmentCandidate === "calendar") {
      const calendarStart = parseCalendarStartParam(params.get("start"));
      route = {
        pillar: "focus",
        focusMode: "calendar",
        focusSegment: "do-now",
        calendarStart,
        explorePerspective: fallbackExplore,
        inspectId,
        graphFocusId: null,
        graphMode: null,
      };
    } else if (segmentCandidate !== undefined && isFocusSegment(segmentCandidate)) {
      route = {
        pillar: "focus",
        focusMode: "queues",
        focusSegment: segmentCandidate,
        calendarStart: null,
        explorePerspective: fallbackExplore,
        inspectId,
        graphFocusId: null,
        graphMode: null,
      };
    }
  } else if (segments[0] === "explore") {
    const isSpaceMapRoute =
      segments.length === 3 &&
      (segments[1] === "space" || segments[1] === "spaces") &&
      segments[2] === "map";
    if (isSpaceMapRoute) {
      const rawFloor = params.get("floor");
      const blueprintFloorId = rawFloor !== null && rawFloor.trim() !== "" ? rawFloor.trim() : null;
      const rawFocus = params.get("focus");
      const blueprintFocusId = rawFocus !== null && rawFocus.trim() !== "" ? rawFocus.trim() : null;
      route = {
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId,
        graphFocusId: null,
        graphMode: null,
        spaceViewMode: "map",
        blueprintFloorId,
        blueprintFocusId,
      };
    } else {
      const perspectiveCandidate = segments.length === 2 ? segments[1] : undefined;
      const explorePerspective: ExplorePerspective =
        perspectiveCandidate !== undefined && isExplorePerspective(perspectiveCandidate)
          ? perspectiveCandidate
          : fallbackExplore;
      route = {
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective,
        inspectId,
        graphFocusId: null,
        graphMode: null,
      };
    }
  } else if (segments[0] === "graph" && segments.length === 1) {
    const rawFocus = params.get("focus");
    const graphFocusId = rawFocus !== null && rawFocus.trim() !== "" ? rawFocus.trim() : null;
    const graphMode = parseGraphModeParam(params.get("mode"));
    route = {
      pillar: "graph",
      focusMode: "queues",
      focusSegment: "do-now",
      calendarStart: null,
      explorePerspective: fallbackExplore,
      inspectId,
      graphFocusId,
      graphMode,
    };
  }

  const canonical = serializeHashRoute(route);
  return {
    route,
    needsNormalization: rawHash !== canonical,
  };
}

function buildSubpathSafeUrl(hash: string): string {
  return `${window.location.pathname}${window.location.search}${hash}`;
}

function readHistoryState(state: unknown): RouterHistoryState | null {
  if (typeof state !== "object" || state === null) {
    return null;
  }
  const record = state as Record<string, unknown>;
  const rawStack = record.casaopsDrawerStack;
  if (!Array.isArray(rawStack) || !rawStack.every((item) => typeof item === "string")) {
    return null;
  }
  const rawGraphStack = record.casaopsGraphFocusStack;
  const casaopsGraphFocusStack =
    Array.isArray(rawGraphStack) && rawGraphStack.every((item) => typeof item === "string")
      ? rawGraphStack
      : undefined;
  const rawFocusMode = record.focusMode;
  const focusMode = isFocusMode(rawFocusMode) ? rawFocusMode : undefined;
  const rawSegment = record.focusSegment;
  const focusSegment: FocusSegment =
    typeof rawSegment === "string" && isFocusSegment(rawSegment) ? rawSegment : "do-now";
  const rawCalendarStart = record.calendarStart;
  const calendarStart =
    typeof rawCalendarStart === "string"
      ? parseCalendarStartParam(rawCalendarStart)
      : rawCalendarStart === null
        ? null
        : undefined;
  const rawExplore = record.explorePerspective;
  const explorePerspective =
    typeof rawExplore === "string" && isExplorePerspective(rawExplore) ? rawExplore : undefined;
  const rawGraphFocus = record.graphFocusId;
  const graphFocusId =
    typeof rawGraphFocus === "string" && rawGraphFocus.length > 0
      ? rawGraphFocus
      : rawGraphFocus === null
        ? null
        : undefined;
  const rawGraphMode = record.graphMode;
  const graphMode = isGraphViewMode(rawGraphMode)
    ? rawGraphMode
    : rawGraphMode === null
      ? null
      : undefined;
  const rawSpaceViewMode = record.spaceViewMode;
  const spaceViewMode = isSpaceViewMode(rawSpaceViewMode) ? rawSpaceViewMode : undefined;
  const rawBlueprintFloorId = record.blueprintFloorId;
  const blueprintFloorId =
    typeof rawBlueprintFloorId === "string" && rawBlueprintFloorId.length > 0
      ? rawBlueprintFloorId
      : rawBlueprintFloorId === null
        ? null
        : undefined;
  const rawBlueprintFocusId = record.blueprintFocusId;
  const blueprintFocusId =
    typeof rawBlueprintFocusId === "string" && rawBlueprintFocusId.length > 0
      ? rawBlueprintFocusId
      : rawBlueprintFocusId === null
        ? null
        : undefined;
  const rawDepth = record.casaopsPushedInspectDepth;
  const casaopsPushedInspectDepth =
    typeof rawDepth === "number" && Number.isSafeInteger(rawDepth) && rawDepth >= 0 ? rawDepth : 0;
  const rawGraphDepth = record.casaopsPushedGraphFocusDepth;
  const casaopsPushedGraphFocusDepth =
    typeof rawGraphDepth === "number" && Number.isSafeInteger(rawGraphDepth) && rawGraphDepth >= 0
      ? rawGraphDepth
      : 0;
  return {
    casaopsDrawerStack: rawStack,
    ...(casaopsGraphFocusStack !== undefined ? { casaopsGraphFocusStack } : {}),
    ...(focusMode !== undefined ? { focusMode } : {}),
    focusSegment,
    ...(calendarStart !== undefined ? { calendarStart } : {}),
    ...(explorePerspective !== undefined ? { explorePerspective } : {}),
    ...(graphFocusId !== undefined ? { graphFocusId } : {}),
    ...(graphMode !== undefined ? { graphMode } : {}),
    ...(spaceViewMode !== undefined ? { spaceViewMode } : {}),
    ...(blueprintFloorId !== undefined ? { blueprintFloorId } : {}),
    ...(blueprintFocusId !== undefined ? { blueprintFocusId } : {}),
    casaopsPushedInspectDepth,
    casaopsPushedGraphFocusDepth,
  };
}

interface RouterInternalState {
  readonly route: AppRoute;
  readonly drawerStack: readonly EntityId[];
  readonly graphFocusStack: readonly EntityId[];
}

function resolveGraphFocusStack(
  focusId: EntityId | null,
  historyStack: readonly EntityId[] | undefined,
  fallbackStack: readonly EntityId[],
): readonly EntityId[] {
  if (
    historyStack !== undefined &&
    ((focusId === null && historyStack.length === 0) ||
      (focusId !== null && historyStack[historyStack.length - 1] === focusId))
  ) {
    return historyStack;
  }
  if (focusId === null) {
    return [];
  }
  const existingIndex = fallbackStack.lastIndexOf(focusId);
  return existingIndex >= 0 ? fallbackStack.slice(0, existingIndex + 1) : [focusId];
}

function createInitialRouterState(): RouterInternalState {
  if (typeof window === "undefined") {
    return { route: DEFAULT_ROUTE, drawerStack: [], graphFocusStack: [] };
  }
  const lastExplore = readLastExplorePerspective();
  const parsed = parseHashRoute(window.location.hash, lastExplore);
  const historyState = readHistoryState(window.history.state);
  const stackFromHistory =
    historyState !== null &&
    ((parsed.route.inspectId === null && historyState.casaopsDrawerStack.length === 0) ||
      (parsed.route.inspectId !== null &&
        historyState.casaopsDrawerStack[historyState.casaopsDrawerStack.length - 1] ===
          parsed.route.inspectId))
      ? historyState.casaopsDrawerStack
      : parsed.route.inspectId !== null
        ? [parsed.route.inspectId]
        : [];
  const focusMode =
    parsed.route.pillar === "focus"
      ? parsed.route.focusMode
      : (historyState?.focusMode ?? parsed.route.focusMode);
  const focusSegment =
    parsed.route.pillar === "focus" && parsed.route.focusMode === "queues"
      ? parsed.route.focusSegment
      : (historyState?.focusSegment ?? parsed.route.focusSegment);
  const calendarStart =
    parsed.route.pillar === "focus" && parsed.route.focusMode === "calendar"
      ? parsed.route.calendarStart
      : (historyState?.calendarStart ?? parsed.route.calendarStart);
  const explorePerspective =
    parsed.route.pillar === "explore"
      ? parsed.route.explorePerspective
      : (historyState?.explorePerspective ?? lastExplore);
  const graphFocusId =
    parsed.route.pillar === "graph"
      ? parsed.route.graphFocusId
      : (historyState?.graphFocusId ?? parsed.route.graphFocusId);
  const graphMode =
    parsed.route.pillar === "graph"
      ? parsed.route.graphMode
      : (historyState?.graphMode ?? parsed.route.graphMode);
  const graphFocusStack = resolveGraphFocusStack(
    graphFocusId,
    historyState?.casaopsGraphFocusStack,
    [],
  );

  return {
    route: {
      ...parsed.route,
      focusMode,
      focusSegment,
      calendarStart,
      explorePerspective,
      graphFocusId,
      graphMode,
    },
    drawerStack: stackFromHistory,
    graphFocusStack,
  };
}

export function useHashRouter(): UseHashRouterResult {
  const [state, setState] = useState<RouterInternalState>(createInitialRouterState);
  const stateRef = useRef<RouterInternalState>(state);
  stateRef.current = state;
  const pushedInspectDepthRef = useRef<number>(0);
  const pushedGraphFocusDepthRef = useRef<number>(0);

  const commitRoute = useCallback(
    (
      nextRoute: AppRoute,
      nextDrawerStack: readonly EntityId[],
      nextGraphFocusStack: readonly EntityId[],
      mode: "push" | "replace",
      nextPushedInspectDepth: number,
      nextPushedGraphFocusDepth: number,
    ) => {
      const nextState: RouterInternalState = {
        route: nextRoute,
        drawerStack: nextDrawerStack,
        graphFocusStack: nextGraphFocusStack,
      };
      stateRef.current = nextState;
      pushedInspectDepthRef.current = nextPushedInspectDepth;
      pushedGraphFocusDepthRef.current = nextPushedGraphFocusDepth;
      setState(nextState);

      if (nextRoute.pillar === "explore") {
        writeLastExplorePerspective(nextRoute.explorePerspective);
        if (nextRoute.explorePerspective === "spaces" && nextRoute.spaceViewMode === "map") {
          writeSpaceViewMode("map");
        }
      }

      if (typeof window === "undefined") {
        return;
      }
      const historyPayload: RouterHistoryState = {
        casaopsDrawerStack: nextDrawerStack,
        casaopsGraphFocusStack: nextGraphFocusStack,
        focusMode: nextRoute.focusMode,
        focusSegment: nextRoute.focusSegment,
        calendarStart: nextRoute.calendarStart,
        explorePerspective: nextRoute.explorePerspective,
        graphFocusId: nextRoute.graphFocusId,
        graphMode: nextRoute.graphMode,
        ...(nextRoute.spaceViewMode !== undefined
          ? { spaceViewMode: nextRoute.spaceViewMode }
          : {}),
        ...(nextRoute.blueprintFloorId !== undefined
          ? { blueprintFloorId: nextRoute.blueprintFloorId }
          : {}),
        ...(nextRoute.blueprintFocusId !== undefined
          ? { blueprintFocusId: nextRoute.blueprintFocusId }
          : {}),
        casaopsPushedInspectDepth: nextPushedInspectDepth,
        casaopsPushedGraphFocusDepth: nextPushedGraphFocusDepth,
      };
      const nextUrl = buildSubpathSafeUrl(serializeHashRoute(nextRoute));
      if (mode === "push") {
        window.history.pushState(historyPayload, "", nextUrl);
      } else {
        window.history.replaceState(historyPayload, "", nextUrl);
      }
    },
    [],
  );

  // Normalize empty/invalid/bare-explore/graph-alias/calendar-start hash silently via replaceState on mount
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const lastExplore = readLastExplorePerspective();
    const parsed = parseHashRoute(window.location.hash, lastExplore);
    const current = stateRef.current;
    if (current.route.pillar === "explore") {
      writeLastExplorePerspective(current.route.explorePerspective);
    }
    if (parsed.needsNormalization) {
      const historyPayload: RouterHistoryState = {
        casaopsDrawerStack: current.drawerStack,
        casaopsGraphFocusStack: current.graphFocusStack,
        focusMode: current.route.focusMode,
        focusSegment: current.route.focusSegment,
        calendarStart: current.route.calendarStart,
        explorePerspective: current.route.explorePerspective,
        graphFocusId: current.route.graphFocusId,
        graphMode: current.route.graphMode,
        ...(current.route.spaceViewMode !== undefined
          ? { spaceViewMode: current.route.spaceViewMode }
          : {}),
        ...(current.route.blueprintFloorId !== undefined
          ? { blueprintFloorId: current.route.blueprintFloorId }
          : {}),
        ...(current.route.blueprintFocusId !== undefined
          ? { blueprintFocusId: current.route.blueprintFocusId }
          : {}),
        casaopsPushedInspectDepth: pushedInspectDepthRef.current,
        casaopsPushedGraphFocusDepth: pushedGraphFocusDepthRef.current,
      };
      window.history.replaceState(
        historyPayload,
        "",
        buildSubpathSafeUrl(serializeHashRoute(current.route)),
      );
    }
  }, []);

  // Sync browser Back/Forward (popstate) and manual hash changes
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const syncFromLocation = (popStateValue?: unknown) => {
      const current = stateRef.current;
      const lastExplore = readLastExplorePerspective();
      const parsed = parseHashRoute(window.location.hash, lastExplore);
      const historyState = readHistoryState(popStateValue ?? window.history.state);

      const nextFocusMode =
        parsed.route.pillar === "focus"
          ? parsed.route.focusMode
          : (historyState?.focusMode ?? current.route.focusMode);

      const nextFocusSegment =
        parsed.route.pillar === "focus" && parsed.route.focusMode === "queues"
          ? parsed.route.focusSegment
          : (historyState?.focusSegment ?? current.route.focusSegment);

      const nextCalendarStart =
        parsed.route.pillar === "focus" && parsed.route.focusMode === "calendar"
          ? parsed.route.calendarStart
          : historyState !== null
            ? (historyState.calendarStart ?? null)
            : current.route.calendarStart;

      const nextExplorePerspective =
        parsed.route.pillar === "explore"
          ? parsed.route.explorePerspective
          : (historyState?.explorePerspective ?? current.route.explorePerspective);

      const nextGraphFocusId =
        parsed.route.pillar === "graph"
          ? parsed.route.graphFocusId
          : historyState !== null
            ? (historyState.graphFocusId ?? null)
            : current.route.graphFocusId;

      const nextGraphMode =
        parsed.route.pillar === "graph"
          ? parsed.route.graphMode
          : historyState !== null
            ? (historyState.graphMode ?? null)
            : current.route.graphMode;

      const isBlueprintMap =
        parsed.route.pillar === "explore" &&
        parsed.route.explorePerspective === "spaces" &&
        parsed.route.spaceViewMode === "map";

      const nextRoute: AppRoute = {
        pillar: parsed.route.pillar,
        focusMode: nextFocusMode,
        focusSegment: nextFocusSegment,
        calendarStart: nextCalendarStart,
        explorePerspective: nextExplorePerspective,
        inspectId: parsed.route.inspectId,
        graphFocusId: nextGraphFocusId,
        graphMode: nextGraphMode,
        ...(isBlueprintMap
          ? {
              spaceViewMode: "map" as const,
              blueprintFloorId: parsed.route.blueprintFloorId ?? null,
              blueprintFocusId: parsed.route.blueprintFocusId ?? null,
            }
          : {}),
      };

      if (nextRoute.pillar === "explore") {
        writeLastExplorePerspective(nextRoute.explorePerspective);
      }

      let nextStack: readonly EntityId[];
      if (
        historyState !== null &&
        ((nextRoute.inspectId === null && historyState.casaopsDrawerStack.length === 0) ||
          (nextRoute.inspectId !== null &&
            historyState.casaopsDrawerStack[historyState.casaopsDrawerStack.length - 1] ===
              nextRoute.inspectId))
      ) {
        nextStack = historyState.casaopsDrawerStack;
      } else if (nextRoute.inspectId === null) {
        nextStack = [];
      } else {
        const existingIndex = current.drawerStack.lastIndexOf(nextRoute.inspectId);
        nextStack =
          existingIndex >= 0
            ? current.drawerStack.slice(0, existingIndex + 1)
            : [nextRoute.inspectId];
      }

      const nextGraphFocusStack = resolveGraphFocusStack(
        nextRoute.graphFocusId,
        historyState?.casaopsGraphFocusStack,
        current.graphFocusStack,
      );

      const nextPushedDepth =
        historyState !== null
          ? Math.min(historyState.casaopsPushedInspectDepth, nextStack.length)
          : 0;
      pushedInspectDepthRef.current = nextPushedDepth;

      const nextPushedGraphDepth =
        historyState !== null
          ? Math.min(historyState.casaopsPushedGraphFocusDepth ?? 0, nextGraphFocusStack.length)
          : 0;
      pushedGraphFocusDepthRef.current = nextPushedGraphDepth;

      if (parsed.needsNormalization) {
        const historyPayload: RouterHistoryState = {
          casaopsDrawerStack: nextStack,
          casaopsGraphFocusStack: nextGraphFocusStack,
          focusMode: nextFocusMode,
          focusSegment: nextFocusSegment,
          calendarStart: nextCalendarStart,
          explorePerspective: nextExplorePerspective,
          graphFocusId: nextGraphFocusId,
          graphMode: nextGraphMode,
          ...(isBlueprintMap
            ? {
                spaceViewMode: "map" as const,
                blueprintFloorId: nextRoute.blueprintFloorId ?? null,
                blueprintFocusId: nextRoute.blueprintFocusId ?? null,
              }
            : {}),
          casaopsPushedInspectDepth: nextPushedDepth,
          casaopsPushedGraphFocusDepth: nextPushedGraphDepth,
        };
        window.history.replaceState(
          historyPayload,
          "",
          buildSubpathSafeUrl(serializeHashRoute(nextRoute)),
        );
      }

      const nextState: RouterInternalState = {
        route: nextRoute,
        drawerStack: nextStack,
        graphFocusStack: nextGraphFocusStack,
      };
      stateRef.current = nextState;
      setState(nextState);
    };

    const handlePopState = (event: PopStateEvent) => {
      syncFromLocation(event.state);
    };
    const handleHashChange = () => {
      syncFromLocation();
    };

    window.addEventListener("popstate", handlePopState);
    window.addEventListener("hashchange", handleHashChange);
    return () => {
      window.removeEventListener("popstate", handlePopState);
      window.removeEventListener("hashchange", handleHashChange);
    };
  }, []);

  const navigatePillar = useCallback(
    (pillar: PrimaryPillar) => {
      const current = stateRef.current;
      if (current.route.pillar === pillar) {
        return;
      }
      const nextRoute: AppRoute = {
        ...current.route,
        pillar,
      };
      commitRoute(nextRoute, current.drawerStack, current.graphFocusStack, "push", 0, 0);
    },
    [commitRoute],
  );

  const navigateFocusSegment = useCallback(
    (segment: FocusSegment) => {
      const current = stateRef.current;
      if (
        current.route.pillar === "focus" &&
        current.route.focusMode === "queues" &&
        current.route.focusSegment === segment
      ) {
        return;
      }
      const nextRoute: AppRoute = {
        ...current.route,
        pillar: "focus",
        focusMode: "queues",
        focusSegment: segment,
        calendarStart: null,
      };
      commitRoute(nextRoute, current.drawerStack, current.graphFocusStack, "push", 0, 0);
    },
    [commitRoute],
  );

  const navigateFocusQueues = useCallback(() => {
    const current = stateRef.current;
    if (current.route.pillar === "focus" && current.route.focusMode === "queues") {
      return;
    }
    const nextRoute: AppRoute = {
      ...current.route,
      pillar: "focus",
      focusMode: "queues",
      calendarStart: null,
    };
    commitRoute(nextRoute, current.drawerStack, current.graphFocusStack, "push", 0, 0);
  }, [commitRoute]);

  const navigateFocusCalendar = useCallback(
    (options?: NavigateToCalendarOptions) => {
      const current = stateRef.current;
      const nextStart =
        options !== undefined && options.start !== undefined
          ? options.start !== null
            ? parseCalendarStartParam(options.start)
            : null
          : current.route.pillar === "focus" && current.route.focusMode === "calendar"
            ? current.route.calendarStart
            : null;
      const nextInspectId =
        options !== undefined && options.inspectId !== undefined
          ? options.inspectId
          : current.route.inspectId;
      const nextDrawerStack: readonly EntityId[] =
        options !== undefined && options.inspectId !== undefined
          ? nextInspectId !== null
            ? [nextInspectId]
            : []
          : current.drawerStack;
      const usePush = options?.push !== false;

      const nextRoute: AppRoute = {
        ...current.route,
        pillar: "focus",
        focusMode: "calendar",
        calendarStart: nextStart,
        inspectId: nextInspectId,
      };

      if (
        routesEqual(nextRoute, current.route) &&
        arraysEqual(nextDrawerStack, current.drawerStack)
      ) {
        return;
      }

      const nextPushedInspectDepth =
        usePush && options?.inspectId !== undefined && nextInspectId !== null ? 1 : 0;

      commitRoute(
        nextRoute,
        nextDrawerStack,
        current.graphFocusStack,
        usePush ? "push" : "replace",
        nextPushedInspectDepth,
        0,
      );
    },
    [commitRoute],
  );

  const setCalendarStart = useCallback(
    (start: IsoDate | null, options?: { readonly replace?: boolean }) => {
      const current = stateRef.current;
      const validStart = start !== null ? parseCalendarStartParam(start) : null;
      const nextRoute: AppRoute = {
        ...current.route,
        pillar: "focus",
        focusMode: "calendar",
        calendarStart: validStart,
      };
      if (routesEqual(nextRoute, current.route)) {
        return;
      }
      const useReplace = options?.replace === true;
      commitRoute(
        nextRoute,
        current.drawerStack,
        current.graphFocusStack,
        useReplace ? "replace" : "push",
        useReplace ? pushedInspectDepthRef.current : 0,
        0,
      );
    },
    [commitRoute],
  );

  const navigateExplorePerspective = useCallback(
    (perspective: ExplorePerspective) => {
      const current = stateRef.current;
      writeLastExplorePerspective(perspective);
      if (
        current.route.pillar === "explore" &&
        current.route.explorePerspective === perspective &&
        (perspective !== "spaces" || current.route.spaceViewMode !== "map")
      ) {
        return;
      }
      const nextRoute: AppRoute = {
        pillar: "explore",
        focusMode: current.route.focusMode,
        focusSegment: current.route.focusSegment,
        calendarStart: current.route.calendarStart,
        explorePerspective: perspective,
        inspectId: current.route.inspectId,
        graphFocusId: current.route.graphFocusId,
        graphMode: current.route.graphMode,
      };
      commitRoute(nextRoute, current.drawerStack, current.graphFocusStack, "push", 0, 0);
    },
    [commitRoute],
  );

  const navigateToBlueprintMap = useCallback(
    (options?: NavigateToBlueprintMapOptions) => {
      const current = stateRef.current;
      const nextFloorId =
        options !== undefined && options.floorId !== undefined
          ? options.floorId
          : (current.route.blueprintFloorId ?? null);
      const nextFocusId =
        options !== undefined && options.focusId !== undefined
          ? options.focusId
          : (current.route.blueprintFocusId ?? null);
      const closeInspectFlag = options?.closeInspect === true;
      const nextInspectId = closeInspectFlag ? null : current.route.inspectId;
      const nextDrawerStack = closeInspectFlag ? [] : current.drawerStack;
      const useReplace = options?.replace === true;

      writeSpaceViewMode("map");

      const nextRoute: AppRoute = {
        pillar: "explore",
        focusMode: current.route.focusMode,
        focusSegment: current.route.focusSegment,
        calendarStart: current.route.calendarStart,
        explorePerspective: "spaces",
        inspectId: nextInspectId,
        graphFocusId: current.route.graphFocusId,
        graphMode: current.route.graphMode,
        spaceViewMode: "map",
        blueprintFloorId: nextFloorId,
        blueprintFocusId: nextFocusId,
      };

      if (
        routesEqual(nextRoute, current.route) &&
        arraysEqual(nextDrawerStack, current.drawerStack)
      ) {
        return;
      }

      commitRoute(
        nextRoute,
        nextDrawerStack,
        current.graphFocusStack,
        useReplace ? "replace" : "push",
        useReplace && !closeInspectFlag ? pushedInspectDepthRef.current : 0,
        0,
      );
    },
    [commitRoute],
  );

  const navigateToSpacesList = useCallback(
    (options?: { readonly replace?: boolean }) => {
      const current = stateRef.current;
      writeSpaceViewMode("list");
      const nextRoute: AppRoute = {
        pillar: "explore",
        focusMode: current.route.focusMode,
        focusSegment: current.route.focusSegment,
        calendarStart: current.route.calendarStart,
        explorePerspective: "spaces",
        inspectId: current.route.inspectId,
        graphFocusId: current.route.graphFocusId,
        graphMode: current.route.graphMode,
      };
      if (routesEqual(nextRoute, current.route)) {
        return;
      }
      const useReplace = options?.replace === true;
      commitRoute(
        nextRoute,
        current.drawerStack,
        current.graphFocusStack,
        useReplace ? "replace" : "push",
        useReplace ? pushedInspectDepthRef.current : 0,
        0,
      );
    },
    [commitRoute],
  );

  const navigateToGraph = useCallback(
    (options?: NavigateToGraphOptions) => {
      const current = stateRef.current;
      const nextFocusId =
        options !== undefined && options.focusId !== undefined
          ? options.focusId
          : current.route.graphFocusId;
      const nextMode =
        options !== undefined && options.mode !== undefined
          ? options.mode
          : current.route.graphMode;
      const closeInspectFlag = options?.closeInspect === true;
      const nextInspectId = closeInspectFlag ? null : current.route.inspectId;
      const nextDrawerStack = closeInspectFlag ? [] : current.drawerStack;
      const usePush = options?.push !== false;

      const nextGraphFocusStack: readonly EntityId[] =
        nextFocusId === null
          ? []
          : current.route.pillar === "graph" && nextFocusId === current.route.graphFocusId
            ? current.graphFocusStack.length > 0
              ? current.graphFocusStack
              : [nextFocusId]
            : [nextFocusId];

      const nextRoute: AppRoute = {
        ...current.route,
        pillar: "graph",
        inspectId: nextInspectId,
        graphFocusId: nextFocusId,
        graphMode: nextMode,
      };

      if (
        routesEqual(nextRoute, current.route) &&
        arraysEqual(nextDrawerStack, current.drawerStack) &&
        arraysEqual(nextGraphFocusStack, current.graphFocusStack)
      ) {
        return;
      }

      const nextPushedInspectDepth =
        usePush || closeInspectFlag ? 0 : pushedInspectDepthRef.current;
      const nextPushedGraphDepth =
        !usePush || nextFocusId === null
          ? 0
          : current.route.pillar !== "graph" || current.route.graphFocusId === null
            ? 1
            : 0;

      commitRoute(
        nextRoute,
        nextDrawerStack,
        nextGraphFocusStack,
        usePush ? "push" : "replace",
        nextPushedInspectDepth,
        nextPushedGraphDepth,
      );
    },
    [commitRoute],
  );

  const pushGraphFocus = useCallback(
    (entityId: EntityId) => {
      const current = stateRef.current;
      if (current.route.pillar === "graph" && current.route.graphFocusId === entityId) {
        return;
      }
      const nextGraphFocusStack =
        current.route.pillar === "graph" ? [...current.graphFocusStack, entityId] : [entityId];
      const nextRoute: AppRoute = {
        ...current.route,
        pillar: "graph",
        graphFocusId: entityId,
      };
      const nextPushedGraphDepth =
        current.route.pillar === "graph" ? pushedGraphFocusDepthRef.current + 1 : 1;
      commitRoute(
        nextRoute,
        current.drawerStack,
        nextGraphFocusStack,
        "push",
        0,
        nextPushedGraphDepth,
      );
    },
    [commitRoute],
  );

  const popGraphFocus = useCallback(() => {
    const current = stateRef.current;
    if (current.graphFocusStack.length === 0 && current.route.graphFocusId === null) {
      return;
    }
    if (typeof window !== "undefined" && pushedGraphFocusDepthRef.current > 0) {
      pushedGraphFocusDepthRef.current = Math.max(0, pushedGraphFocusDepthRef.current - 1);
      window.history.back();
      return;
    }
    const nextStack = current.graphFocusStack.slice(0, -1);
    const nextFocusId = nextStack.length > 0 ? (nextStack[nextStack.length - 1] ?? null) : null;
    const nextRoute: AppRoute = { ...current.route, graphFocusId: nextFocusId };
    commitRoute(nextRoute, current.drawerStack, nextStack, "replace", 0, 0);
  }, [commitRoute]);

  const setGraphFocus = useCallback(
    (
      entityId: EntityId | null,
      options?: { readonly replace?: boolean; readonly clearStack?: boolean },
    ) => {
      const current = stateRef.current;
      const useReplace = options?.replace === true;
      const clearStack = options?.clearStack === true;

      const nextGraphFocusStack: readonly EntityId[] =
        entityId === null
          ? []
          : clearStack || current.graphFocusStack.length === 0 || !useReplace
            ? [entityId]
            : [...current.graphFocusStack.slice(0, -1), entityId];

      const nextRoute: AppRoute = {
        ...current.route,
        graphFocusId: entityId,
      };

      if (
        routesEqual(nextRoute, current.route) &&
        arraysEqual(nextGraphFocusStack, current.graphFocusStack)
      ) {
        return;
      }

      const nextPushedGraphDepth =
        useReplace || entityId === null || clearStack
          ? 0
          : current.route.graphFocusId === null
            ? 1
            : 0;

      commitRoute(
        nextRoute,
        current.drawerStack,
        nextGraphFocusStack,
        useReplace ? "replace" : "push",
        0,
        nextPushedGraphDepth,
      );
    },
    [commitRoute],
  );

  const setGraphMode = useCallback(
    (mode: GraphViewMode | null, options?: { readonly replace?: boolean }) => {
      const current = stateRef.current;
      if (current.route.graphMode === mode) {
        return;
      }
      const useReplace = options?.replace === true;
      const nextRoute: AppRoute = {
        ...current.route,
        graphMode: mode,
      };
      commitRoute(
        nextRoute,
        current.drawerStack,
        current.graphFocusStack,
        useReplace ? "replace" : "push",
        useReplace ? pushedInspectDepthRef.current : 0,
        useReplace ? pushedGraphFocusDepthRef.current : 0,
      );
    },
    [commitRoute],
  );

  const openInspect = useCallback(
    (entityId: EntityId) => {
      const current = stateRef.current;
      if (
        current.route.inspectId === entityId &&
        current.drawerStack.length === 1 &&
        current.drawerStack[0] === entityId
      ) {
        return;
      }
      const nextRoute: AppRoute = { ...current.route, inspectId: entityId };
      const nextDepth = current.route.inspectId === null ? 1 : 0;
      commitRoute(nextRoute, [entityId], current.graphFocusStack, "push", nextDepth, 0);
    },
    [commitRoute],
  );

  const pushInspect = useCallback(
    (entityId: EntityId) => {
      const current = stateRef.current;
      if (current.route.inspectId === entityId) {
        return;
      }
      const nextStack = [...current.drawerStack, entityId];
      const nextRoute: AppRoute = { ...current.route, inspectId: entityId };
      const nextDepth = pushedInspectDepthRef.current + 1;
      commitRoute(nextRoute, nextStack, current.graphFocusStack, "push", nextDepth, 0);
    },
    [commitRoute],
  );

  const popInspect = useCallback(() => {
    const current = stateRef.current;
    if (current.drawerStack.length === 0 && current.route.inspectId === null) {
      return;
    }
    if (typeof window !== "undefined" && pushedInspectDepthRef.current > 0) {
      pushedInspectDepthRef.current = Math.max(0, pushedInspectDepthRef.current - 1);
      window.history.back();
      return;
    }
    const nextStack = current.drawerStack.slice(0, -1);
    const nextInspectId = nextStack.length > 0 ? (nextStack[nextStack.length - 1] ?? null) : null;
    const nextRoute: AppRoute = { ...current.route, inspectId: nextInspectId };
    commitRoute(nextRoute, nextStack, current.graphFocusStack, "replace", 0, 0);
  }, [commitRoute]);

  const closeInspect = useCallback(() => {
    const current = stateRef.current;
    if (current.drawerStack.length === 0 && current.route.inspectId === null) {
      return;
    }
    const nextRoute: AppRoute = { ...current.route, inspectId: null };
    commitRoute(nextRoute, [], current.graphFocusStack, "replace", 0, 0);
  }, [commitRoute]);

  const pruneInspectIds = useCallback(
    (exists: (id: EntityId) => boolean) => {
      const current = stateRef.current;
      const filteredStack = current.drawerStack.filter((id) => exists(id));
      const nextInspectId =
        filteredStack.length > 0
          ? (filteredStack[filteredStack.length - 1] ?? null)
          : current.route.inspectId !== null && exists(current.route.inspectId)
            ? current.route.inspectId
            : null;
      const normalizedStack =
        filteredStack.length > 0 ? filteredStack : nextInspectId !== null ? [nextInspectId] : [];

      if (
        arraysEqual(normalizedStack, current.drawerStack) &&
        nextInspectId === current.route.inspectId
      ) {
        return;
      }

      const nextRoute: AppRoute = { ...current.route, inspectId: nextInspectId };
      commitRoute(
        nextRoute,
        normalizedStack,
        current.graphFocusStack,
        "replace",
        0,
        pushedGraphFocusDepthRef.current,
      );
    },
    [commitRoute],
  );

  const pruneGraphFocusIds = useCallback(
    (
      exists: (id: EntityId) => boolean,
    ): { readonly removedFocusId: EntityId | null; readonly nextFocusId: EntityId | null } => {
      const current = stateRef.current;
      const currentFocusId = current.route.graphFocusId;
      const filteredStack = current.graphFocusStack.filter((id) => exists(id));
      const nextFocusId =
        filteredStack.length > 0
          ? (filteredStack[filteredStack.length - 1] ?? null)
          : currentFocusId !== null && exists(currentFocusId)
            ? currentFocusId
            : null;
      const normalizedStack =
        filteredStack.length > 0 ? filteredStack : nextFocusId !== null ? [nextFocusId] : [];
      const removedFocusId =
        currentFocusId !== null && !exists(currentFocusId) ? currentFocusId : null;

      if (arraysEqual(normalizedStack, current.graphFocusStack) && nextFocusId === currentFocusId) {
        return { removedFocusId: null, nextFocusId: currentFocusId };
      }

      const nextRoute: AppRoute = { ...current.route, graphFocusId: nextFocusId };
      commitRoute(
        nextRoute,
        current.drawerStack,
        normalizedStack,
        "replace",
        pushedInspectDepthRef.current,
        0,
      );
      return { removedFocusId, nextFocusId };
    },
    [commitRoute],
  );

  return {
    route: state.route,
    drawerStack: state.drawerStack,
    graphFocusStack: state.graphFocusStack,
    navigatePillar,
    navigateFocusSegment,
    navigateFocusQueues,
    navigateFocusCalendar,
    setCalendarStart,
    navigateExplorePerspective,
    navigateToBlueprintMap,
    navigateToSpacesList,
    navigateToGraph,
    pushGraphFocus,
    popGraphFocus,
    setGraphFocus,
    setGraphMode,
    openInspect,
    pushInspect,
    popInspect,
    closeInspect,
    pruneInspectIds,
    pruneGraphFocusIds,
  };
}

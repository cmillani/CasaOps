import { useCallback, useEffect, useRef, useState } from "react";
import type { EntityId } from "../../domain";

export type PrimaryPillar = "focus" | "explore" | "graph";
export type FocusSegment = "do-now" | "waiting" | "blocked";

export interface AppRoute {
  readonly pillar: PrimaryPillar;
  readonly focusSegment: FocusSegment;
  readonly inspectId: EntityId | null;
}

export interface ParsedHashRoute {
  readonly route: AppRoute;
  readonly needsNormalization: boolean;
}

export interface UseHashRouterResult {
  readonly route: AppRoute;
  readonly drawerStack: readonly EntityId[];
  readonly navigatePillar: (pillar: PrimaryPillar) => void;
  readonly navigateFocusSegment: (segment: FocusSegment) => void;
  readonly openInspect: (entityId: EntityId) => void;
  readonly pushInspect: (entityId: EntityId) => void;
  readonly popInspect: () => void;
  readonly closeInspect: () => void;
  readonly pruneInspectIds: (exists: (id: EntityId) => boolean) => void;
}

interface RouterHistoryState {
  readonly casaopsDrawerStack: readonly EntityId[];
  readonly focusSegment: FocusSegment;
  readonly casaopsPushedInspectDepth: number;
}

const DEFAULT_ROUTE: AppRoute = {
  pillar: "focus",
  focusSegment: "do-now",
  inspectId: null,
};

function isFocusSegment(value: string): value is FocusSegment {
  return value === "do-now" || value === "waiting" || value === "blocked";
}

export function serializeHashRoute(route: AppRoute): string {
  const basePath = route.pillar === "focus" ? `#/focus/${route.focusSegment}` : `#/${route.pillar}`;
  if (route.inspectId !== null && route.inspectId.length > 0) {
    return `${basePath}?inspect=${encodeURIComponent(route.inspectId)}`;
  }
  return basePath;
}

export function parseHashRoute(rawHash: string): ParsedHashRoute {
  const stripped = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  const queryIndex = stripped.indexOf("?");
  const pathPart = queryIndex === -1 ? stripped : stripped.slice(0, queryIndex);
  const queryPart = queryIndex === -1 ? "" : stripped.slice(queryIndex + 1);

  const params = new URLSearchParams(queryPart);
  const rawInspect = params.get("inspect");
  const inspectId = rawInspect !== null && rawInspect.trim() !== "" ? rawInspect.trim() : null;

  const trimmedPath = pathPart.replace(/^\/+/, "").replace(/\/+$/, "");
  const segments = trimmedPath === "" ? [] : trimmedPath.split("/");

  let route: AppRoute = { ...DEFAULT_ROUTE, inspectId };

  if (segments[0] === "focus") {
    const segmentCandidate = segments.length === 2 ? segments[1] : undefined;
    if (segmentCandidate !== undefined && isFocusSegment(segmentCandidate)) {
      route = {
        pillar: "focus",
        focusSegment: segmentCandidate,
        inspectId,
      };
    }
  } else if (segments[0] === "explore" && segments.length === 1) {
    route = {
      pillar: "explore",
      focusSegment: "do-now",
      inspectId,
    };
  } else if (segments[0] === "graph" && segments.length === 1) {
    route = {
      pillar: "graph",
      focusSegment: "do-now",
      inspectId,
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
  const rawSegment = record.focusSegment;
  const focusSegment: FocusSegment =
    typeof rawSegment === "string" && isFocusSegment(rawSegment) ? rawSegment : "do-now";
  const rawDepth = record.casaopsPushedInspectDepth;
  const casaopsPushedInspectDepth =
    typeof rawDepth === "number" && Number.isSafeInteger(rawDepth) && rawDepth >= 0 ? rawDepth : 0;
  return {
    casaopsDrawerStack: rawStack,
    focusSegment,
    casaopsPushedInspectDepth,
  };
}

interface RouterInternalState {
  readonly route: AppRoute;
  readonly drawerStack: readonly EntityId[];
}

function createInitialRouterState(): RouterInternalState {
  if (typeof window === "undefined") {
    return { route: DEFAULT_ROUTE, drawerStack: [] };
  }
  const parsed = parseHashRoute(window.location.hash);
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
  const focusSegment =
    parsed.route.pillar === "focus"
      ? parsed.route.focusSegment
      : (historyState?.focusSegment ?? parsed.route.focusSegment);

  return {
    route: { ...parsed.route, focusSegment },
    drawerStack: stackFromHistory,
  };
}

export function useHashRouter(): UseHashRouterResult {
  const [state, setState] = useState<RouterInternalState>(createInitialRouterState);
  const stateRef = useRef<RouterInternalState>(state);
  stateRef.current = state;
  const pushedInspectDepthRef = useRef<number>(0);

  const commitRoute = useCallback(
    (
      nextRoute: AppRoute,
      nextStack: readonly EntityId[],
      mode: "push" | "replace",
      nextPushedDepth: number,
    ) => {
      const nextState: RouterInternalState = { route: nextRoute, drawerStack: nextStack };
      stateRef.current = nextState;
      pushedInspectDepthRef.current = nextPushedDepth;
      setState(nextState);

      if (typeof window === "undefined") {
        return;
      }
      const historyPayload: RouterHistoryState = {
        casaopsDrawerStack: nextStack,
        focusSegment: nextRoute.focusSegment,
        casaopsPushedInspectDepth: nextPushedDepth,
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

  // Normalize empty/invalid hash silently via replaceState on mount
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const parsed = parseHashRoute(window.location.hash);
    if (parsed.needsNormalization) {
      const current = stateRef.current;
      const historyPayload: RouterHistoryState = {
        casaopsDrawerStack: current.drawerStack,
        focusSegment: current.route.focusSegment,
        casaopsPushedInspectDepth: pushedInspectDepthRef.current,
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
      const parsed = parseHashRoute(window.location.hash);
      const historyState = readHistoryState(popStateValue ?? window.history.state);

      const nextFocusSegment =
        parsed.route.pillar === "focus"
          ? parsed.route.focusSegment
          : (historyState?.focusSegment ?? current.route.focusSegment);

      const nextRoute: AppRoute = {
        pillar: parsed.route.pillar,
        focusSegment: nextFocusSegment,
        inspectId: parsed.route.inspectId,
      };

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

      const nextPushedDepth =
        historyState !== null
          ? Math.min(historyState.casaopsPushedInspectDepth, nextStack.length)
          : 0;
      pushedInspectDepthRef.current = nextPushedDepth;

      if (parsed.needsNormalization) {
        const historyPayload: RouterHistoryState = {
          casaopsDrawerStack: nextStack,
          focusSegment: nextFocusSegment,
          casaopsPushedInspectDepth: nextPushedDepth,
        };
        window.history.replaceState(
          historyPayload,
          "",
          buildSubpathSafeUrl(serializeHashRoute(nextRoute)),
        );
      }

      const nextState: RouterInternalState = { route: nextRoute, drawerStack: nextStack };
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
      commitRoute(nextRoute, current.drawerStack, "push", 0);
    },
    [commitRoute],
  );

  const navigateFocusSegment = useCallback(
    (segment: FocusSegment) => {
      const current = stateRef.current;
      if (current.route.pillar === "focus" && current.route.focusSegment === segment) {
        return;
      }
      const nextRoute: AppRoute = {
        ...current.route,
        pillar: "focus",
        focusSegment: segment,
      };
      commitRoute(nextRoute, current.drawerStack, "push", 0);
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
      commitRoute(nextRoute, [entityId], "push", nextDepth);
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
      commitRoute(nextRoute, nextStack, "push", nextDepth);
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
    commitRoute(nextRoute, nextStack, "replace", 0);
  }, [commitRoute]);

  const closeInspect = useCallback(() => {
    const current = stateRef.current;
    if (current.drawerStack.length === 0 && current.route.inspectId === null) {
      return;
    }
    const nextRoute: AppRoute = { ...current.route, inspectId: null };
    commitRoute(nextRoute, [], "replace", 0);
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

      const stackChanged =
        normalizedStack.length !== current.drawerStack.length ||
        normalizedStack.some((id, index) => id !== current.drawerStack[index]);

      if (!stackChanged && nextInspectId === current.route.inspectId) {
        return;
      }

      const nextRoute: AppRoute = { ...current.route, inspectId: nextInspectId };
      commitRoute(nextRoute, normalizedStack, "replace", 0);
    },
    [commitRoute],
  );

  return {
    route: state.route,
    drawerStack: state.drawerStack,
    navigatePillar,
    navigateFocusSegment,
    openInspect,
    pushInspect,
    popInspect,
    closeInspect,
    pruneInspectIds,
  };
}

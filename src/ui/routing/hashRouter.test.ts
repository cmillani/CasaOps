import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EXPLORE_LAST_PERSPECTIVE_STORAGE_KEY,
  EXPLORE_PERSPECTIVES,
  parseHashRoute,
  readLastExplorePerspective,
  serializeHashRoute,
  useHashRouter,
} from "./hashRouter";

describe("hashRouter pure parsing & serialization", () => {
  it("normalizes empty, root, and unknown non-explore hashes to #/focus/do-now", () => {
    for (const raw of ["", "#", "#/", "#/unknown", "#/focus", "#/focus/invalid"]) {
      const parsed = parseHashRoute(raw);
      expect(parsed.route).toEqual({
        pillar: "focus",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      });
      expect(parsed.needsNormalization).toBe(true);
    }
  });

  it("normalizes bare #/explore, #/explore/, and #/explore/<unknown> to fallback perspective while preserving ?inspect", () => {
    for (const raw of ["#/explore", "#/explore/", "#/explore/extra", "#/explore/spaces/extra"]) {
      const parsedDefault = parseHashRoute(raw);
      expect(parsedDefault.route).toEqual({
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      });
      expect(parsedDefault.needsNormalization).toBe(true);

      const parsedFallback = parseHashRoute(`${raw}?inspect=bundle_1`, "bundles");
      expect(parsedFallback.route).toEqual({
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "bundles",
        inspectId: "bundle_1",
        graphFocusId: null,
        graphMode: null,
      });
      expect(parsedFallback.needsNormalization).toBe(true);
    }
  });

  it("parses canonical routes across focus, all 6 explore perspectives, and graph without flagging normalization", () => {
    expect(parseHashRoute("#/focus/do-now")).toEqual({
      route: {
        pillar: "focus",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: false,
    });
    expect(parseHashRoute("#/focus/waiting")).toEqual({
      route: {
        pillar: "focus",
        focusMode: "queues",
        focusSegment: "waiting",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: false,
    });
    expect(parseHashRoute("#/focus/blocked?inspect=task_123")).toEqual({
      route: {
        pillar: "focus",
        focusMode: "queues",
        focusSegment: "blocked",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: "task_123",
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: false,
    });
    for (const perspective of EXPLORE_PERSPECTIVES) {
      expect(parseHashRoute(`#/explore/${perspective}`)).toEqual({
        route: {
          pillar: "explore",
          focusMode: "queues",
          focusSegment: "do-now",
          calendarStart: null,
          explorePerspective: perspective,
          inspectId: null,
          graphFocusId: null,
          graphMode: null,
        },
        needsNormalization: false,
      });
    }
    expect(parseHashRoute("#/explore/bundles?inspect=bundle_glazing")).toEqual({
      route: {
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "bundles",
        inspectId: "bundle_glazing",
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: false,
    });
    expect(parseHashRoute("#/graph?inspect=gate_9")).toEqual({
      route: {
        pillar: "graph",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: "gate_9",
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: false,
    });
  });

  it("parses canonical #/graph?focus=&mode=&inspect= routes and normalizes mode aliases and invalid params (AC-1)", () => {
    expect(parseHashRoute("#/graph")).toEqual({
      route: {
        pillar: "graph",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: false,
    });
    expect(parseHashRoute("#/graph?focus=task_glazing_quotes")).toEqual({
      route: {
        pillar: "graph",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: "task_glazing_quotes",
        graphMode: null,
      },
      needsNormalization: false,
    });
    expect(parseHashRoute("#/graph?focus=space_bath_1&mode=canvas")).toEqual({
      route: {
        pillar: "graph",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: "space_bath_1",
        graphMode: "canvas",
      },
      needsNormalization: false,
    });
    expect(parseHashRoute("#/graph?focus=space_bath_1&mode=lineage&inspect=deliv_shower")).toEqual({
      route: {
        pillar: "graph",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: "deliv_shower",
        graphFocusId: "space_bath_1",
        graphMode: "lineage",
      },
      needsNormalization: false,
    });

    // Forgiving aliases ?mode=map -> canvas and ?mode=chain -> lineage flag normalization
    expect(parseHashRoute("#/graph?focus=space_bath_1&mode=map")).toEqual({
      route: {
        pillar: "graph",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: "space_bath_1",
        graphMode: "canvas",
      },
      needsNormalization: true,
    });
    expect(parseHashRoute("#/graph?mode=chain")).toEqual({
      route: {
        pillar: "graph",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: "lineage",
      },
      needsNormalization: true,
    });

    // Invalid ?mode= and empty ?focus= normalize cleanly to null
    expect(parseHashRoute("#/graph?focus=&mode=bogus")).toEqual({
      route: {
        pillar: "graph",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: true,
    });

    // Non-graph pillars strip ?focus= and ?mode=
    expect(parseHashRoute("#/focus/do-now?focus=task_1&mode=canvas")).toEqual({
      route: {
        pillar: "focus",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: true,
    });
    expect(parseHashRoute("#/explore/spaces?focus=space_1&mode=lineage&inspect=space_1")).toEqual({
      route: {
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: "space_1",
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: true,
    });
  });

  it("normalizes empty inspect params and extra query params", () => {
    expect(parseHashRoute("#/focus/waiting?inspect=")).toEqual({
      route: {
        pillar: "focus",
        focusMode: "queues",
        focusSegment: "waiting",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: true,
    });
    expect(parseHashRoute("#/focus/do-now?extra=1&inspect=task_1")).toEqual({
      route: {
        pillar: "focus",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: "task_1",
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: true,
    });
  });

  it("serializes routes canonically, encodes inspectId/graphFocusId, and never serializes focus/mode off graph pillar", () => {
    expect(
      serializeHashRoute({
        pillar: "focus",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: "task_ignored",
        graphMode: "canvas",
      }),
    ).toBe("#/focus/do-now");
    expect(
      serializeHashRoute({
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "waiting",
        calendarStart: null,
        explorePerspective: "contacts",
        inspectId: "contact_1",
        graphFocusId: "space_ignored",
        graphMode: "lineage",
      }),
    ).toBe("#/explore/contacts?inspect=contact_1");
    expect(
      serializeHashRoute({
        pillar: "graph",
        focusMode: "queues",
        focusSegment: "blocked",
        calendarStart: null,
        explorePerspective: "gates",
        inspectId: "task_a b",
        graphFocusId: null,
        graphMode: null,
      }),
    ).toBe("#/graph?inspect=task_a%20b");
    expect(
      serializeHashRoute({
        pillar: "graph",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: "deliv_1",
        graphFocusId: "space_bath 1",
        graphMode: "canvas",
      }),
    ).toBe("#/graph?focus=space_bath%201&mode=canvas&inspect=deliv_1");
  });

  it("reads last explore perspective safely from localStorage with fallback to spaces", () => {
    window.localStorage.clear();
    expect(readLastExplorePerspective()).toBe("spaces");

    window.localStorage.setItem(EXPLORE_LAST_PERSPECTIVE_STORAGE_KEY, "deliverables");
    expect(readLastExplorePerspective()).toBe("deliverables");

    window.localStorage.setItem(EXPLORE_LAST_PERSPECTIVE_STORAGE_KEY, "invalid_tab");
    expect(readLastExplorePerspective()).toBe("spaces");

    const getItemSpy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Blocked storage");
    });
    expect(readLastExplorePerspective()).toBe("spaces");
    getItemSpy.mockRestore();
    window.localStorage.clear();
  });
});

describe("useHashRouter hook", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, "", "/CasaOps/");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("normalizes empty hash on mount via replaceState while preserving VITE_BASE_PATH subpath", () => {
    const replaceSpy = vi.spyOn(window.history, "replaceState");
    const pushSpy = vi.spyOn(window.history, "pushState");

    const { result } = renderHook(() => useHashRouter());

    expect(result.current.route).toEqual({
      pillar: "focus",
      focusMode: "queues",
      focusSegment: "do-now",
      calendarStart: null,
      explorePerspective: "spaces",
      inspectId: null,
      graphFocusId: null,
      graphMode: null,
    });
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(pushSpy).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/CasaOps/");
    expect(window.location.hash).toBe("#/focus/do-now");
  });

  it("resolves bare #/explore and #/explore/<unknown> to lastPerspective via replaceState preserving ?inspect and persists valid perspective visits (AC-1)", () => {
    window.localStorage.setItem(EXPLORE_LAST_PERSPECTIVE_STORAGE_KEY, "bundles");
    window.history.replaceState(null, "", "/CasaOps/#/explore?inspect=bundle_glazing");
    const replaceSpy = vi.spyOn(window.history, "replaceState");
    const pushSpy = vi.spyOn(window.history, "pushState");

    const { result } = renderHook(() => useHashRouter());

    expect(result.current.route).toEqual({
      pillar: "explore",
      focusMode: "queues",
      focusSegment: "do-now",
      calendarStart: null,
      explorePerspective: "bundles",
      inspectId: "bundle_glazing",
      graphFocusId: null,
      graphMode: null,
    });
    expect(replaceSpy).toHaveBeenCalled();
    expect(pushSpy).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("#/explore/bundles?inspect=bundle_glazing");

    act(() => {
      result.current.navigateExplorePerspective("contacts");
    });
    expect(result.current.route.explorePerspective).toBe("contacts");
    expect(window.location.hash).toBe("#/explore/contacts?inspect=bundle_glazing");
    expect(window.localStorage.getItem(EXPLORE_LAST_PERSPECTIVE_STORAGE_KEY)).toBe("contacts");

    // Manual hashchange to #/explore/unknown resolves to lastPerspective ("contacts") via replaceState
    act(() => {
      window.location.hash = "#/explore/unknown?inspect=contact_1";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(result.current.route.explorePerspective).toBe("contacts");
    expect(result.current.route.inspectId).toBe("contact_1");
    expect(window.location.hash).toBe("#/explore/contacts?inspect=contact_1");
  });

  it("switches pillars, focus segments, and explore perspectives while preserving subpath", () => {
    window.history.replaceState(null, "", "/CasaOps/#/focus/do-now");
    const { result } = renderHook(() => useHashRouter());

    act(() => {
      result.current.navigateFocusSegment("waiting");
    });
    expect(result.current.route.focusSegment).toBe("waiting");
    expect(window.location.pathname).toBe("/CasaOps/");
    expect(window.location.hash).toBe("#/focus/waiting");

    act(() => {
      result.current.navigatePillar("explore");
    });
    expect(result.current.route.pillar).toBe("explore");
    expect(result.current.route.explorePerspective).toBe("spaces");
    expect(window.location.hash).toBe("#/explore/spaces");

    act(() => {
      result.current.navigateExplorePerspective("gates");
    });
    expect(result.current.route.explorePerspective).toBe("gates");
    expect(window.location.hash).toBe("#/explore/gates");
    expect(window.localStorage.getItem(EXPLORE_LAST_PERSPECTIVE_STORAGE_KEY)).toBe("gates");

    act(() => {
      result.current.navigatePillar("focus");
    });
    expect(result.current.route.pillar).toBe("focus");
    expect(result.current.route.focusSegment).toBe("waiting");
    expect(window.location.hash).toBe("#/focus/waiting");
  });

  it("manages drawer back-stack with pushInspect duplicate guard, history.back() popInspect, closeInspect, and popstate", async () => {
    window.history.replaceState(null, "", "/CasaOps/#/focus/do-now");
    const pushSpy = vi.spyOn(window.history, "pushState");
    const backSpy = vi.spyOn(window.history, "back");

    const { result } = renderHook(() => useHashRouter());

    act(() => {
      result.current.openInspect("task_1");
    });
    expect(result.current.route.inspectId).toBe("task_1");
    expect(result.current.drawerStack).toEqual(["task_1"]);
    expect(window.location.hash).toBe("#/focus/do-now?inspect=task_1");
    expect(pushSpy).toHaveBeenCalledTimes(1);

    // Consecutive duplicate tap on active inspectId is ignored
    act(() => {
      result.current.pushInspect("task_1");
    });
    expect(result.current.drawerStack).toEqual(["task_1"]);
    expect(pushSpy).toHaveBeenCalledTimes(1);

    // Pushing a second entity adds to stack and pushes history state
    act(() => {
      result.current.pushInspect("gate_2");
    });
    expect(result.current.route.inspectId).toBe("gate_2");
    expect(result.current.drawerStack).toEqual(["task_1", "gate_2"]);
    expect(window.location.hash).toBe("#/focus/do-now?inspect=gate_2");
    expect(pushSpy).toHaveBeenCalledTimes(2);

    // popInspect uses window.history.back() to pop [task_1, gate_2] -> [task_1] without duplicate history entries
    act(() => {
      result.current.popInspect();
    });
    expect(backSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(result.current.route.inspectId).toBe("task_1");
      expect(result.current.drawerStack).toEqual(["task_1"]);
      expect(window.location.hash).toBe("#/focus/do-now?inspect=task_1");
    });

    // Second popInspect uses window.history.back() to pop [task_1] -> closed cleanly
    act(() => {
      result.current.popInspect();
    });
    expect(backSpy).toHaveBeenCalledTimes(2);
    await waitFor(() => {
      expect(result.current.route.inspectId).toBeNull();
      expect(result.current.drawerStack).toEqual([]);
      expect(window.location.hash).toBe("#/focus/do-now");
    });

    // Re-open and test browser popstate synchronization
    act(() => {
      result.current.openInspect("task_1");
      result.current.pushInspect("gate_2");
    });
    expect(result.current.drawerStack).toEqual(["task_1", "gate_2"]);

    act(() => {
      window.history.replaceState(
        {
          casaopsDrawerStack: ["task_1"],
          focusSegment: "do-now",
          casaopsPushedInspectDepth: 1,
        },
        "",
        "/CasaOps/#/focus/do-now?inspect=task_1",
      );
      window.dispatchEvent(
        new PopStateEvent("popstate", {
          state: {
            casaopsDrawerStack: ["task_1"],
            focusSegment: "do-now",
            casaopsPushedInspectDepth: 1,
          },
        }),
      );
    });
    expect(result.current.route.inspectId).toBe("task_1");
    expect(result.current.drawerStack).toEqual(["task_1"]);

    act(() => {
      result.current.closeInspect();
    });
    expect(result.current.route.inspectId).toBeNull();
    expect(result.current.drawerStack).toEqual([]);
    expect(window.location.hash).toBe("#/focus/do-now");
  });

  it("falls back to replaceState when popping a deep-linked or pruned inspect entry without calling history.back()", () => {
    window.history.replaceState(null, "", "/CasaOps/#/focus/do-now?inspect=deep_task");
    const backSpy = vi.spyOn(window.history, "back");
    const replaceSpy = vi.spyOn(window.history, "replaceState");

    const { result } = renderHook(() => useHashRouter());
    expect(result.current.route.inspectId).toBe("deep_task");
    expect(result.current.drawerStack).toEqual(["deep_task"]);

    // Deep-linked entry closes via replaceState rather than exiting the app via history.back()
    act(() => {
      result.current.popInspect();
    });
    expect(backSpy).not.toHaveBeenCalled();
    expect(replaceSpy).toHaveBeenCalled();
    expect(result.current.route.inspectId).toBeNull();
    expect(result.current.drawerStack).toEqual([]);
    expect(window.location.hash).toBe("#/focus/do-now");

    // Pruned stack also falls back to replaceState instead of stepping back onto deleted entities
    act(() => {
      result.current.openInspect("task_1");
      result.current.pushInspect("gate_2");
      result.current.pruneInspectIds((id) => id === "task_1");
    });
    expect(result.current.drawerStack).toEqual(["task_1"]);

    act(() => {
      result.current.popInspect();
    });
    expect(backSpy).not.toHaveBeenCalled();
    expect(result.current.route.inspectId).toBeNull();
    expect(result.current.drawerStack).toEqual([]);
    expect(window.location.hash).toBe("#/focus/do-now");
  });

  it("prunes deleted inspect IDs silently via replaceState and closes drawer when empty", () => {
    window.history.replaceState(null, "", "/CasaOps/#/focus/do-now");
    const { result } = renderHook(() => useHashRouter());

    act(() => {
      result.current.openInspect("task_1");
      result.current.pushInspect("gate_2");
    });

    const replaceSpy = vi.spyOn(window.history, "replaceState");

    // Delete gate_2 only -> falls back to task_1
    act(() => {
      result.current.pruneInspectIds((id) => id === "task_1");
    });
    expect(result.current.drawerStack).toEqual(["task_1"]);
    expect(result.current.route.inspectId).toBe("task_1");
    expect(window.location.hash).toBe("#/focus/do-now?inspect=task_1");
    expect(replaceSpy).toHaveBeenCalled();

    // Delete remaining task_1 -> closes drawer cleanly
    act(() => {
      result.current.pruneInspectIds(() => false);
    });
    expect(result.current.drawerStack).toEqual([]);
    expect(result.current.route.inspectId).toBeNull();
    expect(window.location.hash).toBe("#/focus/do-now");

    // Repeated popInspect / closeInspect / same-route navigation are clean no-ops
    const pushSpy = vi.spyOn(window.history, "pushState");
    act(() => {
      result.current.popInspect();
      result.current.closeInspect();
      result.current.navigatePillar("focus");
      result.current.navigateFocusSegment("do-now");
    });
    expect(pushSpy).not.toHaveBeenCalled();

    // Manual hashchange to an invalid hash normalizes silently via replaceState
    act(() => {
      window.location.hash = "#/unknown-destination";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(result.current.route).toEqual({
      pillar: "focus",
      focusMode: "queues",
      focusSegment: "do-now",
      calendarStart: null,
      explorePerspective: "spaces",
      inspectId: null,
      graphFocusId: null,
      graphMode: null,
    });
    expect(window.location.hash).toBe("#/focus/do-now");
  });

  it("normalizes #/graph?mode=map and #/graph?mode=chain aliases on mount via replaceState (AC-1)", () => {
    window.history.replaceState(null, "", "/CasaOps/#/graph?focus=space_bath_1&mode=map");
    const replaceSpy = vi.spyOn(window.history, "replaceState");
    const pushSpy = vi.spyOn(window.history, "pushState");

    const { result, unmount } = renderHook(() => useHashRouter());

    expect(result.current.route).toEqual({
      pillar: "graph",
      focusMode: "queues",
      focusSegment: "do-now",
      calendarStart: null,
      explorePerspective: "spaces",
      inspectId: null,
      graphFocusId: "space_bath_1",
      graphMode: "canvas",
    });
    expect(result.current.graphFocusStack).toEqual(["space_bath_1"]);
    expect(replaceSpy).toHaveBeenCalled();
    expect(pushSpy).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("#/graph?focus=space_bath_1&mode=canvas");
    unmount();

    window.history.replaceState(null, "", "/CasaOps/#/graph?mode=chain");
    const { result: chainResult } = renderHook(() => useHashRouter());
    expect(chainResult.current.route.graphMode).toBe("lineage");
    expect(window.location.hash).toBe("#/graph?mode=lineage");
  });

  it("supports navigateToGraph, pushGraphFocus, popGraphFocus via history.back() + popstate, setGraphFocus, setGraphMode, and pruneGraphFocusIds (AC-1)", async () => {
    window.history.replaceState(null, "", "/CasaOps/#/focus/do-now");
    const pushSpy = vi.spyOn(window.history, "pushState");
    const backSpy = vi.spyOn(window.history, "back");

    const { result } = renderHook(() => useHashRouter());

    // Open inspect first, then navigateToGraph with closeInspect: true
    act(() => {
      result.current.openInspect("task_1");
    });
    expect(result.current.route.inspectId).toBe("task_1");

    pushSpy.mockClear();
    act(() => {
      result.current.navigateToGraph({
        focusId: "task_1",
        mode: "lineage",
        closeInspect: true,
      });
    });
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(result.current.route.pillar).toBe("graph");
    expect(result.current.route.graphFocusId).toBe("task_1");
    expect(result.current.route.graphMode).toBe("lineage");
    expect(result.current.route.inspectId).toBeNull();
    expect(result.current.drawerStack).toEqual([]);
    expect(result.current.graphFocusStack).toEqual(["task_1"]);
    expect(window.location.hash).toBe("#/graph?focus=task_1&mode=lineage");

    // Consecutive duplicate pushGraphFocus is ignored
    act(() => {
      result.current.pushGraphFocus("task_1");
    });
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(result.current.graphFocusStack).toEqual(["task_1"]);

    // Push a second focus onto the chain stack
    act(() => {
      result.current.pushGraphFocus("gate_2");
    });
    expect(pushSpy).toHaveBeenCalledTimes(2);
    expect(result.current.route.graphFocusId).toBe("gate_2");
    expect(result.current.graphFocusStack).toEqual(["task_1", "gate_2"]);
    expect(window.location.hash).toBe("#/graph?focus=gate_2&mode=lineage");

    // popGraphFocus uses window.history.back() to pop [task_1, gate_2] -> [task_1]
    act(() => {
      result.current.popGraphFocus();
    });
    expect(backSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(result.current.route.graphFocusId).toBe("task_1");
      expect(result.current.graphFocusStack).toEqual(["task_1"]);
      expect(window.location.hash).toBe("#/graph?focus=task_1&mode=lineage");
    });

    // Second popGraphFocus steps back to #/focus/do-now?inspect=task_1 cleanly
    act(() => {
      result.current.popGraphFocus();
    });
    expect(backSpy).toHaveBeenCalledTimes(2);
    await waitFor(() => {
      expect(result.current.route.pillar).toBe("focus");
      expect(window.location.hash).toBe("#/focus/do-now?inspect=task_1");
    });

    // navigateToGraph with push: false replaces without adding history entry and preserves inspect
    pushSpy.mockClear();
    const replaceSpy = vi.spyOn(window.history, "replaceState");
    act(() => {
      result.current.navigateToGraph({ focusId: "space_1", mode: "canvas", push: false });
    });
    expect(pushSpy).not.toHaveBeenCalled();
    expect(replaceSpy).toHaveBeenCalled();
    expect(result.current.route.pillar).toBe("graph");
    expect(result.current.route.graphFocusId).toBe("space_1");
    expect(result.current.route.graphMode).toBe("canvas");
    expect(result.current.route.inspectId).toBe("task_1");
    expect(window.location.hash).toBe("#/graph?focus=space_1&mode=canvas&inspect=task_1");

    // setGraphMode updates mode via replace or push; same mode is no-op
    act(() => {
      result.current.setGraphMode("canvas", { replace: true });
    });
    act(() => {
      result.current.setGraphMode(null, { replace: true });
    });
    expect(result.current.route.graphMode).toBeNull();
    expect(window.location.hash).toBe("#/graph?focus=space_1&inspect=task_1");

    // setGraphFocus updates focus and clearStack resets stack
    act(() => {
      result.current.setGraphFocus("deliv_3", { replace: true, clearStack: true });
    });
    expect(result.current.route.graphFocusId).toBe("deliv_3");
    expect(result.current.graphFocusStack).toEqual(["deliv_3"]);

    // Switching away to Focus must NEVER serialize ?focus= or ?mode=
    act(() => {
      result.current.navigatePillar("focus");
    });
    expect(window.location.hash).toBe("#/focus/do-now?inspect=task_1");
  });

  it("falls back to replaceState when popping deep-linked or pruned graph focus, and prunes deleted focus IDs cleanly (AC-1)", () => {
    window.history.replaceState(null, "", "/CasaOps/#/graph?focus=deep_gate");
    const backSpy = vi.spyOn(window.history, "back");
    const replaceSpy = vi.spyOn(window.history, "replaceState");

    const { result } = renderHook(() => useHashRouter());
    expect(result.current.route.graphFocusId).toBe("deep_gate");
    expect(result.current.graphFocusStack).toEqual(["deep_gate"]);

    // Deep-linked focus pops via replaceState without calling history.back()
    act(() => {
      result.current.popGraphFocus();
    });
    expect(backSpy).not.toHaveBeenCalled();
    expect(replaceSpy).toHaveBeenCalled();
    expect(result.current.route.graphFocusId).toBeNull();
    expect(result.current.graphFocusStack).toEqual([]);
    expect(window.location.hash).toBe("#/graph");

    // Push two focus entries and prune active ID -> falls back to previous ID
    act(() => {
      result.current.pushGraphFocus("task_1");
      result.current.pushGraphFocus("task_2");
      result.current.pushGraphFocus("task_3");
    });
    expect(result.current.graphFocusStack).toEqual(["task_1", "task_2", "task_3"]);

    // Prune non-active ancestor task_1 only -> removedFocusId is null, stack shrinks
    let pruneResult: {
      readonly removedFocusId: string | null;
      readonly nextFocusId: string | null;
    } = { removedFocusId: null, nextFocusId: null };
    act(() => {
      pruneResult = result.current.pruneGraphFocusIds((id) => id !== "task_1");
    });
    expect(pruneResult).toEqual({ removedFocusId: null, nextFocusId: "task_3" });
    expect(result.current.graphFocusStack).toEqual(["task_2", "task_3"]);

    // Prune active task_3 -> falls back to task_2 via replaceState
    act(() => {
      pruneResult = result.current.pruneGraphFocusIds((id) => id === "task_2");
    });
    expect(pruneResult).toEqual({ removedFocusId: "task_3", nextFocusId: "task_2" });
    expect(result.current.route.graphFocusId).toBe("task_2");
    expect(result.current.graphFocusStack).toEqual(["task_2"]);
    expect(window.location.hash).toBe("#/graph?focus=task_2");

    // Popping after prune falls back to replaceState instead of history.back() onto deleted entity
    act(() => {
      result.current.popGraphFocus();
    });
    expect(backSpy).not.toHaveBeenCalled();
    expect(result.current.route.graphFocusId).toBeNull();
    expect(result.current.graphFocusStack).toEqual([]);
    expect(window.location.hash).toBe("#/graph");

    // Pruning when nothing is focused is a clean no-op
    act(() => {
      pruneResult = result.current.pruneGraphFocusIds(() => false);
    });
    expect(pruneResult).toEqual({ removedFocusId: null, nextFocusId: null });
  });

  it("parses, serializes, and navigates #/explore/space/map routes with floor and focus query params", () => {
    const parsedBare = parseHashRoute("#/explore/space/map");
    expect(parsedBare.needsNormalization).toBe(false);
    expect(parsedBare.route).toEqual({
      pillar: "explore",
      focusMode: "queues",
      focusSegment: "do-now",
      calendarStart: null,
      explorePerspective: "spaces",
      inspectId: null,
      graphFocusId: null,
      graphMode: null,
      spaceViewMode: "map",
      blueprintFloorId: null,
      blueprintFocusId: null,
    });

    const parsedDeep = parseHashRoute("#/explore/space/map?floor=fl_1&focus=reg_kitchen");
    expect(parsedDeep.needsNormalization).toBe(false);
    expect(parsedDeep.route.blueprintFloorId).toBe("fl_1");
    expect(parsedDeep.route.blueprintFocusId).toBe("reg_kitchen");
    expect(serializeHashRoute(parsedDeep.route)).toBe(
      "#/explore/space/map?floor=fl_1&focus=reg_kitchen",
    );

    const parsedAlias = parseHashRoute("#/explore/spaces/map?floor=fl_1");
    expect(parsedAlias.needsNormalization).toBe(true);
    expect(serializeHashRoute(parsedAlias.route)).toBe("#/explore/space/map?floor=fl_1");

    window.history.replaceState(null, "", "/CasaOps/#/explore/spaces");
    const { result } = renderHook(() => useHashRouter());
    const replaceSpy = vi.spyOn(window.history, "replaceState");

    act(() => {
      result.current.navigateToBlueprintMap({ floorId: "fl_1", focusId: "reg_1" });
    });
    expect(window.location.hash).toBe("#/explore/space/map?floor=fl_1&focus=reg_1");
    expect(result.current.route.spaceViewMode).toBe("map");
    expect(result.current.route.blueprintFloorId).toBe("fl_1");
    expect(result.current.route.blueprintFocusId).toBe("reg_1");

    replaceSpy.mockClear();
    act(() => {
      result.current.navigateToBlueprintMap({ floorId: null, focusId: null, replace: true });
    });
    expect(replaceSpy).toHaveBeenCalled();
    expect(window.location.hash).toBe("#/explore/space/map");

    act(() => {
      result.current.navigateToSpacesList();
    });
    expect(window.location.hash).toBe("#/explore/spaces");
    expect(result.current.route.spaceViewMode).toBeUndefined();
  });

  it("parses, serializes, and normalizes #/focus/calendar routes with ?start= and ?inspect= (AC-3)", () => {
    expect(parseHashRoute("#/focus/calendar")).toEqual({
      route: {
        pillar: "focus",
        focusMode: "calendar",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: false,
    });

    expect(parseHashRoute("#/focus/calendar?start=2026-05-12")).toEqual({
      route: {
        pillar: "focus",
        focusMode: "calendar",
        focusSegment: "do-now",
        calendarStart: "2026-05-12",
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: false,
    });

    expect(parseHashRoute("#/focus/calendar?inspect=task_visit_1")).toEqual({
      route: {
        pillar: "focus",
        focusMode: "calendar",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: "task_visit_1",
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: false,
    });

    expect(parseHashRoute("#/focus/calendar?start=2026-05-12&inspect=task_visit_1")).toEqual({
      route: {
        pillar: "focus",
        focusMode: "calendar",
        focusSegment: "do-now",
        calendarStart: "2026-05-12",
        explorePerspective: "spaces",
        inspectId: "task_visit_1",
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: false,
    });

    // Invalid ?start= normalizes cleanly while preserving valid ?inspect=
    expect(parseHashRoute("#/focus/calendar?start=2026-02-30&inspect=task_visit_1")).toEqual({
      route: {
        pillar: "focus",
        focusMode: "calendar",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: "task_visit_1",
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: true,
    });

    expect(parseHashRoute("#/focus/calendar?start=not-a-date")).toEqual({
      route: {
        pillar: "focus",
        focusMode: "calendar",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: true,
    });

    expect(
      serializeHashRoute({
        pillar: "focus",
        focusMode: "calendar",
        focusSegment: "waiting",
        calendarStart: "2026-05-18",
        explorePerspective: "spaces",
        inspectId: "task_1",
        graphFocusId: null,
        graphMode: null,
      }),
    ).toBe("#/focus/calendar?start=2026-05-18&inspect=task_1");
  });

  it("normalizes invalid ?start= via replaceState (not pushState) while preserving ?inspect=, and restores last Focus segment on Calendar -> Queues (AC-3)", () => {
    window.history.replaceState(
      null,
      "",
      "/CasaOps/#/focus/calendar?start=2026-99-99&inspect=task_42",
    );
    const replaceSpy = vi.spyOn(window.history, "replaceState");
    const pushSpy = vi.spyOn(window.history, "pushState");

    const { result, unmount } = renderHook(() => useHashRouter());

    expect(result.current.route.pillar).toBe("focus");
    expect(result.current.route.focusMode).toBe("calendar");
    expect(result.current.route.calendarStart).toBeNull();
    expect(result.current.route.inspectId).toBe("task_42");
    expect(replaceSpy).toHaveBeenCalled();
    expect(pushSpy).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("#/focus/calendar?inspect=task_42");
    unmount();

    // Visit Waiting -> switch to Calendar -> change window start -> switch back to Queues restores Waiting
    window.history.replaceState(null, "", "/CasaOps/#/focus/do-now");
    const { result: flow } = renderHook(() => useHashRouter());

    act(() => {
      flow.current.navigateFocusSegment("waiting");
    });
    expect(window.location.hash).toBe("#/focus/waiting");

    act(() => {
      flow.current.navigateFocusCalendar();
    });
    expect(flow.current.route.focusMode).toBe("calendar");
    expect(flow.current.route.focusSegment).toBe("waiting");
    expect(window.location.hash).toBe("#/focus/calendar");

    act(() => {
      flow.current.setCalendarStart("2026-05-20", { replace: true });
    });
    expect(flow.current.route.calendarStart).toBe("2026-05-20");
    expect(window.location.hash).toBe("#/focus/calendar?start=2026-05-20");

    act(() => {
      flow.current.navigateFocusQueues();
    });
    expect(flow.current.route.focusMode).toBe("queues");
    expect(flow.current.route.focusSegment).toBe("waiting");
    expect(flow.current.route.calendarStart).toBeNull();
    expect(window.location.hash).toBe("#/focus/waiting");

    // Notification deep-link to Calendar with inspectId
    act(() => {
      flow.current.navigateFocusCalendar({ start: null, inspectId: "gate_7" });
    });
    expect(flow.current.route.focusMode).toBe("calendar");
    expect(flow.current.route.inspectId).toBe("gate_7");
    expect(flow.current.drawerStack).toEqual(["gate_7"]);
    expect(window.location.hash).toBe("#/focus/calendar?inspect=gate_7");
  });

  it("parses and serializes #/focus/routines and #/focus/routines?inspect=<id> and restores last Focus segment (AC-7)", () => {
    expect(parseHashRoute("#/focus/routines")).toEqual({
      route: {
        pillar: "focus",
        focusMode: "routines",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: false,
    });

    expect(parseHashRoute("#/focus/routines?inspect=task_filter")).toEqual({
      route: {
        pillar: "focus",
        focusMode: "routines",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: "task_filter",
        graphFocusId: null,
        graphMode: null,
      },
      needsNormalization: false,
    });

    expect(
      serializeHashRoute({
        pillar: "focus",
        focusMode: "routines",
        focusSegment: "blocked",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: "task_filter",
        graphFocusId: null,
        graphMode: null,
      }),
    ).toBe("#/focus/routines?inspect=task_filter");

    // Visit Blocked -> switch to Routines -> open inspect -> switch back to Queues restores Blocked
    window.history.replaceState(null, "", "/CasaOps/#/focus/do-now");
    const { result } = renderHook(() => useHashRouter());

    act(() => {
      result.current.navigateFocusSegment("blocked");
    });
    expect(window.location.hash).toBe("#/focus/blocked");

    act(() => {
      result.current.navigateFocusRoutines();
    });
    expect(result.current.route.pillar).toBe("focus");
    expect(result.current.route.focusMode).toBe("routines");
    expect(result.current.route.focusSegment).toBe("blocked");
    expect(window.location.hash).toBe("#/focus/routines");

    act(() => {
      result.current.openInspect("task_filter");
    });
    expect(window.location.hash).toBe("#/focus/routines?inspect=task_filter");

    act(() => {
      result.current.navigateFocusQueues();
    });
    expect(result.current.route.focusMode).toBe("queues");
    expect(result.current.route.focusSegment).toBe("blocked");
    expect(window.location.hash).toBe("#/focus/blocked?inspect=task_filter");
  });
});

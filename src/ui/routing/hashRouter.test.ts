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
        focusSegment: "do-now",
        explorePerspective: "spaces",
        inspectId: null,
      });
      expect(parsed.needsNormalization).toBe(true);
    }
  });

  it("normalizes bare #/explore, #/explore/, and #/explore/<unknown> to fallback perspective while preserving ?inspect", () => {
    for (const raw of ["#/explore", "#/explore/", "#/explore/extra", "#/explore/spaces/extra"]) {
      const parsedDefault = parseHashRoute(raw);
      expect(parsedDefault.route).toEqual({
        pillar: "explore",
        focusSegment: "do-now",
        explorePerspective: "spaces",
        inspectId: null,
      });
      expect(parsedDefault.needsNormalization).toBe(true);

      const parsedFallback = parseHashRoute(`${raw}?inspect=bundle_1`, "bundles");
      expect(parsedFallback.route).toEqual({
        pillar: "explore",
        focusSegment: "do-now",
        explorePerspective: "bundles",
        inspectId: "bundle_1",
      });
      expect(parsedFallback.needsNormalization).toBe(true);
    }
  });

  it("parses canonical routes across focus, all 6 explore perspectives, and graph without flagging normalization", () => {
    expect(parseHashRoute("#/focus/do-now")).toEqual({
      route: {
        pillar: "focus",
        focusSegment: "do-now",
        explorePerspective: "spaces",
        inspectId: null,
      },
      needsNormalization: false,
    });
    expect(parseHashRoute("#/focus/waiting")).toEqual({
      route: {
        pillar: "focus",
        focusSegment: "waiting",
        explorePerspective: "spaces",
        inspectId: null,
      },
      needsNormalization: false,
    });
    expect(parseHashRoute("#/focus/blocked?inspect=task_123")).toEqual({
      route: {
        pillar: "focus",
        focusSegment: "blocked",
        explorePerspective: "spaces",
        inspectId: "task_123",
      },
      needsNormalization: false,
    });
    for (const perspective of EXPLORE_PERSPECTIVES) {
      expect(parseHashRoute(`#/explore/${perspective}`)).toEqual({
        route: {
          pillar: "explore",
          focusSegment: "do-now",
          explorePerspective: perspective,
          inspectId: null,
        },
        needsNormalization: false,
      });
    }
    expect(parseHashRoute("#/explore/bundles?inspect=bundle_glazing")).toEqual({
      route: {
        pillar: "explore",
        focusSegment: "do-now",
        explorePerspective: "bundles",
        inspectId: "bundle_glazing",
      },
      needsNormalization: false,
    });
    expect(parseHashRoute("#/graph?inspect=gate_9")).toEqual({
      route: {
        pillar: "graph",
        focusSegment: "do-now",
        explorePerspective: "spaces",
        inspectId: "gate_9",
      },
      needsNormalization: false,
    });
  });

  it("normalizes empty inspect params and extra query params", () => {
    expect(parseHashRoute("#/focus/waiting?inspect=")).toEqual({
      route: {
        pillar: "focus",
        focusSegment: "waiting",
        explorePerspective: "spaces",
        inspectId: null,
      },
      needsNormalization: true,
    });
    expect(parseHashRoute("#/focus/do-now?extra=1&inspect=task_1")).toEqual({
      route: {
        pillar: "focus",
        focusSegment: "do-now",
        explorePerspective: "spaces",
        inspectId: "task_1",
      },
      needsNormalization: true,
    });
  });

  it("serializes routes canonically and encodes inspectId", () => {
    expect(
      serializeHashRoute({
        pillar: "focus",
        focusSegment: "do-now",
        explorePerspective: "spaces",
        inspectId: null,
      }),
    ).toBe("#/focus/do-now");
    expect(
      serializeHashRoute({
        pillar: "explore",
        focusSegment: "waiting",
        explorePerspective: "contacts",
        inspectId: null,
      }),
    ).toBe("#/explore/contacts");
    expect(
      serializeHashRoute({
        pillar: "graph",
        focusSegment: "blocked",
        explorePerspective: "gates",
        inspectId: "task_a b",
      }),
    ).toBe("#/graph?inspect=task_a%20b");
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
      focusSegment: "do-now",
      explorePerspective: "spaces",
      inspectId: null,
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
      focusSegment: "do-now",
      explorePerspective: "bundles",
      inspectId: "bundle_glazing",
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
      focusSegment: "do-now",
      explorePerspective: "spaces",
      inspectId: null,
    });
    expect(window.location.hash).toBe("#/focus/do-now");
  });
});

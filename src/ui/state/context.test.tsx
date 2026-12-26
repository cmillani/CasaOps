import { act, render, renderHook } from "@testing-library/react";
import { ReactFlow } from "@xyflow/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { installReactFlowTestStubs } from "../../test/reactFlowStub";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, useCasaOpsApp, useIsDesktop } from "./context";

describe("CasaOpsAppContext and useIsDesktop", () => {
  let restoreViewport: (() => void) | null = null;

  afterEach(() => {
    if (restoreViewport !== null) {
      restoreViewport();
      restoreViewport = null;
    }
  });

  it("throws a helpful error when useCasaOpsApp is called outside a provider", () => {
    expect(() => renderHook(() => useCasaOpsApp())).toThrow(
      /useCasaOpsApp must be used within a CasaOpsAppProvider/,
    );
  });

  it("returns the provided context value including S0 graph routing, dirty drawer, and sync contracts", () => {
    const mockCtx = createMockAppContext({ isDemoActive: true });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <CasaOpsAppContext.Provider value={mockCtx}>{children}</CasaOpsAppContext.Provider>
    );

    const { result } = renderHook(() => useCasaOpsApp(), { wrapper });
    expect(result.current).toBe(mockCtx);
    expect(result.current.isDemoActive).toBe(true);
    expect(result.current.route.graphFocusId).toBeNull();
    expect(result.current.route.graphMode).toBeNull();
    expect(result.current.graphFocusStack).toEqual([]);
    expect(result.current.isDrawerDirty).toBe(false);
    expect(result.current.lastExternalSyncSeq).toBe(0);
    expect(result.current.lastLocalDeletedIds).toEqual([]);
    expect(result.current.pruneGraphFocusIds(() => true)).toEqual({
      removedFocusId: null,
      nextFocusId: null,
    });
  });

  it("handles missing window.matchMedia safely and reflects desktop vs mobile viewports", () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    try {
      const { result } = renderHook(() => useIsDesktop());
      expect(result.current).toBe(false);
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }

    restoreViewport = mockViewport("desktop");
    const desktopHook = renderHook(() => useIsDesktop());
    expect(desktopHook.result.current).toBe(true);
    restoreViewport();

    restoreViewport = mockViewport("mobile");
    const mobileHook = renderHook(() => useIsDesktop());
    expect(mobileHook.result.current).toBe(false);
    restoreViewport();
    restoreViewport = null;

    // Responds dynamically to matchMedia change events
    let changeHandler: ((event: MediaQueryListEvent) => void) | null = null;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
          changeHandler = listener;
        },
        removeEventListener: () => {
          changeHandler = null;
        },
        dispatchEvent: () => false,
      }),
    });
    restoreViewport = () => {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    };

    const dynamicHook = renderHook(() => useIsDesktop());
    expect(dynamicHook.result.current).toBe(false);
    const triggerChange = changeHandler as ((event: MediaQueryListEvent) => void) | null;
    expect(triggerChange).not.toBeNull();
    act(() => {
      triggerChange?.({ matches: true } as MediaQueryListEvent);
    });
    expect(dynamicHook.result.current).toBe(true);
    dynamicHook.unmount();
    expect(changeHandler).toBeNull();
  });

  it("installs and cleanly tears down ReactFlow jsdom stubs so @xyflow/react mounts cleanly", () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    const teardown = installReactFlowTestStubs();

    try {
      const matrix = new DOMMatrixReadOnly("matrix(1.5, 0, 0, 1.5, 40, 20)");
      expect(matrix.m22).toBe(1.5);
      expect(matrix.m41).toBe(40);
      expect(matrix.m42).toBe(20);

      const { container, unmount } = render(
        <div style={{ width: 800, height: 600 }}>
          <ReactFlow
            nodes={[
              {
                id: "n1",
                position: { x: 0, y: 0 },
                data: { label: "Sample Node" },
              },
            ]}
            edges={[]}
          />
        </div>,
      );

      expect(container.querySelector(".react-flow")).not.toBeNull();
      unmount();
    } finally {
      teardown();
      // Idempotent teardown does not throw
      teardown();
    }

    expect(globalThis.ResizeObserver).toBe(originalResizeObserver);
  });
});

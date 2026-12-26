import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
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

  it("returns the provided context value when wrapped in CasaOpsAppContext.Provider", () => {
    const mockCtx = createMockAppContext({ isDemoActive: true });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <CasaOpsAppContext.Provider value={mockCtx}>{children}</CasaOpsAppContext.Provider>
    );

    const { result } = renderHook(() => useCasaOpsApp(), { wrapper });
    expect(result.current).toBe(mockCtx);
    expect(result.current.isDemoActive).toBe(true);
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
});

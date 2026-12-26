import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePwaUpdate } from "./usePwaUpdate";

const mockUpdateServiceWorker = vi.fn<(_reloadPage?: boolean) => Promise<void>>();
const mockSetOfflineReady = vi.fn();
const mockSetNeedRefresh = vi.fn();

let mockOfflineReady = false;
let mockNeedRefresh = false;

vi.mock("virtual:pwa-register/react", () => ({
  useRegisterSW: () => ({
    offlineReady: [mockOfflineReady, mockSetOfflineReady],
    needRefresh: [mockNeedRefresh, mockSetNeedRefresh],
    updateServiceWorker: mockUpdateServiceWorker,
  }),
}));

describe("usePwaUpdate", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    mockUpdateServiceWorker.mockReset();
    mockSetOfflineReady.mockReset();
    mockSetNeedRefresh.mockReset();
  });

  it("exposes prompt state and triggers deterministic fallback reload when applyUpdate runs", async () => {
    vi.useFakeTimers();
    mockOfflineReady = false;
    mockNeedRefresh = true;
    mockUpdateServiceWorker.mockResolvedValueOnce(undefined);
    const reloadSpy = vi.fn();

    const { result } = renderHook(() =>
      usePwaUpdate({ reloadPage: reloadSpy, reloadFallbackMs: 500 }),
    );

    expect(result.current.needRefresh).toBe(true);
    expect(result.current.offlineReady).toBe(false);
    expect(mockUpdateServiceWorker).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.applyUpdate();
    });
    expect(mockUpdateServiceWorker).toHaveBeenCalledWith(true);

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("posts SKIP_WAITING to a waiting registration and reloads immediately on controllerchange", async () => {
    mockOfflineReady = false;
    mockNeedRefresh = true;
    mockUpdateServiceWorker.mockResolvedValueOnce(undefined);
    const reloadSpy = vi.fn();
    const postMessageSpy = vi.fn();

    const listeners = new Set<EventListener>();
    const fakeServiceWorker = {
      addEventListener: vi.fn((type: string, cb: EventListener) => {
        if (type === "controllerchange") listeners.add(cb);
      }),
      removeEventListener: vi.fn((type: string, cb: EventListener) => {
        if (type === "controllerchange") listeners.delete(cb);
      }),
      getRegistration: vi.fn(async () => ({
        waiting: { postMessage: postMessageSpy },
      })),
    };

    const originalDescriptor = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: fakeServiceWorker,
    });

    try {
      const { result } = renderHook(() =>
        usePwaUpdate({ reloadPage: reloadSpy, reloadFallbackMs: 2000 }),
      );

      await act(async () => {
        await result.current.applyUpdate();
      });

      expect(postMessageSpy).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
      expect(reloadSpy).not.toHaveBeenCalled();

      act(() => {
        for (const cb of listeners) {
          cb(new Event("controllerchange"));
        }
      });

      expect(reloadSpy).toHaveBeenCalledTimes(1);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(navigator, "serviceWorker", originalDescriptor);
      } else {
        Reflect.deleteProperty(navigator, "serviceWorker");
      }
    }
  });

  it("clears both prompt flags when dismissed without reloading", () => {
    mockOfflineReady = true;
    mockNeedRefresh = true;
    const reloadSpy = vi.fn();

    const { result } = renderHook(() => usePwaUpdate({ reloadPage: reloadSpy }));
    act(() => {
      result.current.dismiss();
    });

    expect(mockSetOfflineReady).toHaveBeenCalledWith(false);
    expect(mockSetNeedRefresh).toHaveBeenCalledWith(false);
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it("ignores concurrent applyUpdate calls while an update reload is already in flight", async () => {
    vi.useFakeTimers();
    mockOfflineReady = false;
    mockNeedRefresh = true;
    let resolveUpdate: (() => void) | undefined;
    mockUpdateServiceWorker.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveUpdate = resolve;
        }),
    );
    const reloadSpy = vi.fn();

    const { result } = renderHook(() =>
      usePwaUpdate({ reloadPage: reloadSpy, reloadFallbackMs: 500 }),
    );

    const first = result.current.applyUpdate();
    const second = result.current.applyUpdate();
    expect(mockUpdateServiceWorker).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveUpdate?.();
      await Promise.all([first, second]);
    });

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("disarms a pending fallback reload when dismiss is called before reload fires", async () => {
    vi.useFakeTimers();
    mockOfflineReady = false;
    mockNeedRefresh = true;
    mockUpdateServiceWorker.mockResolvedValueOnce(undefined);
    const reloadSpy = vi.fn();

    const { result } = renderHook(() =>
      usePwaUpdate({ reloadPage: reloadSpy, reloadFallbackMs: 500 }),
    );

    await act(async () => {
      await result.current.applyUpdate();
    });

    act(() => {
      result.current.dismiss();
    });

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(reloadSpy).not.toHaveBeenCalled();
    expect(mockSetOfflineReady).toHaveBeenCalledWith(false);
    expect(mockSetNeedRefresh).toHaveBeenCalledWith(false);
  });
});

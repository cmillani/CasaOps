import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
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
  it("exposes prompt state and triggers reload only on explicit applyUpdate", async () => {
    mockOfflineReady = false;
    mockNeedRefresh = true;
    mockUpdateServiceWorker.mockResolvedValueOnce(undefined);

    const { result } = renderHook(() => usePwaUpdate());

    expect(result.current.needRefresh).toBe(true);
    expect(result.current.offlineReady).toBe(false);
    expect(mockUpdateServiceWorker).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.applyUpdate();
    });
    expect(mockUpdateServiceWorker).toHaveBeenCalledWith(true);
  });

  it("clears both prompt flags when dismissed", () => {
    mockOfflineReady = true;
    mockNeedRefresh = true;
    mockSetOfflineReady.mockClear();
    mockSetNeedRefresh.mockClear();

    const { result } = renderHook(() => usePwaUpdate());
    act(() => {
      result.current.dismiss();
    });

    expect(mockSetOfflineReady).toHaveBeenCalledWith(false);
    expect(mockSetNeedRefresh).toHaveBeenCalledWith(false);
  });
});

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CasaOpsSyncContext,
  type CasaOpsSyncContextValue,
  DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
  DEFAULT_UNCONFIGURED_SYNC_STATE,
} from "../state/syncContext";
import { SyncToast } from "./SyncToast";

function makeSyncContext(
  seq: number,
  overrides: Partial<CasaOpsSyncContextValue> = {},
): CasaOpsSyncContextValue {
  return {
    ...DEFAULT_UNCONFIGURED_SYNC_CONTEXT,
    isConfigured: true,
    isConnected: true,
    isSignedIn: true,
    sync: {
      ...DEFAULT_UNCONFIGURED_SYNC_STATE,
      status: "synced",
      queued_sync_completed_seq: seq,
    },
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("SyncToast", () => {
  it("renders nothing initially even when mounted with a non-zero sequence number", () => {
    render(
      <CasaOpsSyncContext.Provider value={makeSyncContext(3)}>
        <SyncToast />
      </CasaOpsSyncContext.Provider>,
    );

    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/Offline changes synced/i)).toBeNull();
  });

  it("shows 'Offline changes synced' when queued_sync_completed_seq increments and auto-dismisses after 3000ms", () => {
    vi.useFakeTimers();

    const { rerender } = render(
      <CasaOpsSyncContext.Provider value={makeSyncContext(0)}>
        <SyncToast />
      </CasaOpsSyncContext.Provider>,
    );

    expect(screen.queryByRole("status")).toBeNull();

    rerender(
      <CasaOpsSyncContext.Provider value={makeSyncContext(1)}>
        <SyncToast />
      </CasaOpsSyncContext.Provider>,
    );

    const statusEl = screen.getByRole("status");
    expect(statusEl.getAttribute("aria-live")).toBe("polite");
    expect(statusEl.textContent).toContain("Offline changes synced");

    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(screen.getByRole("status")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("respects custom durationMs and restarts the timer on consecutive increments", () => {
    vi.useFakeTimers();

    const { rerender } = render(
      <CasaOpsSyncContext.Provider value={makeSyncContext(1)}>
        <SyncToast durationMs={1500} />
      </CasaOpsSyncContext.Provider>,
    );

    rerender(
      <CasaOpsSyncContext.Provider value={makeSyncContext(2)}>
        <SyncToast durationMs={1500} />
      </CasaOpsSyncContext.Provider>,
    );
    expect(screen.getByRole("status")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByRole("status")).toBeTruthy();

    // Increment again before expiration -> timer restarts for full 1500ms
    rerender(
      <CasaOpsSyncContext.Provider value={makeSyncContext(3)}>
        <SyncToast durationMs={1500} />
      </CasaOpsSyncContext.Provider>,
    );

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByRole("status")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("does not show the toast if queued_sync_completed_seq resets downward", () => {
    const { rerender } = render(
      <CasaOpsSyncContext.Provider value={makeSyncContext(2)}>
        <SyncToast />
      </CasaOpsSyncContext.Provider>,
    );

    rerender(
      <CasaOpsSyncContext.Provider value={makeSyncContext(0)}>
        <SyncToast />
      </CasaOpsSyncContext.Provider>,
    );

    expect(screen.queryByRole("status")).toBeNull();
  });
});

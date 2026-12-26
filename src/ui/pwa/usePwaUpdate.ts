import { useRegisterSW } from "virtual:pwa-register/react";
import { useCallback, useEffect, useRef } from "react";

export interface PwaUpdateState {
  readonly needRefresh: boolean;
  readonly offlineReady: boolean;
  readonly applyUpdate: () => Promise<void>;
  readonly dismiss: () => void;
}

export interface UsePwaUpdateOptions {
  /** Override reload trigger in unit tests (defaults to `window.location.reload()`). */
  readonly reloadPage?: () => void;
  /** Safety fallback timeout (ms) if `controllerchange` does not fire after `SKIP_WAITING`. */
  readonly reloadFallbackMs?: number;
}

const DEFAULT_RELOAD_FALLBACK_MS = 1500;

function defaultReloadPage(): void {
  window.location.reload();
}

/**
 * Wraps vite-plugin-pwa prompt-mode registration so updates are applied only when
 * explicitly confirmed by the user, avoiding abrupt reloads during local edits.
 *
 * Hardens `applyUpdate` against workbox-window `isExternal`/`isUpdate` edge cases by
 * sending `SKIP_WAITING` directly to any waiting worker, listening once for
 * `navigator.serviceWorker` `controllerchange`, and falling back to a deterministic reload.
 */
export function usePwaUpdate(options?: UsePwaUpdateOptions): PwaUpdateState {
  const reloadPage = options?.reloadPage ?? defaultReloadPage;
  const reloadFallbackMs = options?.reloadFallbackMs ?? DEFAULT_RELOAD_FALLBACK_MS;

  const {
    offlineReady: [offlineReady, setOfflineReady],
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();

  const reloadTriggeredRef = useRef(false);
  const isApplyingRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
      isApplyingRef.current = false;
    };
  }, []);

  const applyUpdate = useCallback(async () => {
    if (reloadTriggeredRef.current || isApplyingRef.current) {
      return;
    }
    isApplyingRef.current = true;

    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    const swContainer =
      typeof navigator !== "undefined" && "serviceWorker" in navigator
        ? navigator.serviceWorker
        : undefined;

    const triggerReloadOnce = () => {
      if (reloadTriggeredRef.current) {
        return;
      }
      reloadTriggeredRef.current = true;
      isApplyingRef.current = false;
      cleanupRef.current?.();
      cleanupRef.current = null;
      reloadPage();
    };

    const handleControllerChange = () => {
      triggerReloadOnce();
    };

    cleanupRef.current?.();
    if (swContainer !== undefined) {
      swContainer.addEventListener("controllerchange", handleControllerChange);
    }
    fallbackTimer = setTimeout(triggerReloadOnce, reloadFallbackMs);

    cleanupRef.current = () => {
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (swContainer !== undefined) {
        swContainer.removeEventListener("controllerchange", handleControllerChange);
      }
    };

    try {
      await updateServiceWorker(true);
      if (!isApplyingRef.current) {
        return;
      }
      if (swContainer !== undefined && typeof swContainer.getRegistration === "function") {
        const registration = await swContainer.getRegistration();
        if (isApplyingRef.current && registration?.waiting) {
          registration.waiting.postMessage({ type: "SKIP_WAITING" });
        }
      }
    } catch {
      if (isApplyingRef.current) {
        triggerReloadOnce();
      }
    }
  }, [reloadFallbackMs, reloadPage, updateServiceWorker]);

  const dismiss = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    isApplyingRef.current = false;
    setOfflineReady(false);
    setNeedRefresh(false);
  }, [setNeedRefresh, setOfflineReady]);

  return {
    needRefresh,
    offlineReady,
    applyUpdate,
    dismiss,
  };
}

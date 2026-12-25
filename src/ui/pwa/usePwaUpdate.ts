import { useRegisterSW } from "virtual:pwa-register/react";
import { useCallback } from "react";

export interface PwaUpdateState {
  readonly needRefresh: boolean;
  readonly offlineReady: boolean;
  readonly applyUpdate: () => Promise<void>;
  readonly dismiss: () => void;
}

/**
 * Wraps vite-plugin-pwa prompt-mode registration so updates are applied only when
 * explicitly confirmed by the user, avoiding abrupt reloads during local edits.
 */
export function usePwaUpdate(): PwaUpdateState {
  const {
    offlineReady: [offlineReady, setOfflineReady],
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();

  const applyUpdate = useCallback(async () => {
    await updateServiceWorker(true);
  }, [updateServiceWorker]);

  const dismiss = useCallback(() => {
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

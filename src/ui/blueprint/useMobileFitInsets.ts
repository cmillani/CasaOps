import type React from "react";
import { useLayoutEffect, useState } from "react";
import type { EntityId } from "../../domain";
import type { ViewportInsets } from "./viewportEngine";

const DEFAULT_INSET_PX = 12;
const DESKTOP_RIGHT_INSET_PX = 64;
const MOBILE_TOP_INSET_PX = 52;
const MOBILE_BOTTOM_NAV_CLEARANCE_PX = 68;
const MOBILE_SHEET_GAP_PX = 12;
const FALLBACK_SHEET_INSET_PX = 160;
const MIN_AVAILABLE_CANVAS_HEIGHT_PX = 24;

export interface UseMobileFitInsetsParams {
  readonly canvasFrameRef: React.RefObject<HTMLDivElement | null>;
  readonly isDesktop: boolean;
  readonly showMobilePanel: boolean;
  readonly selectedRegionId: EntityId | null;
  readonly panelTab: "details" | "unmapped";
  readonly mode: "explore" | "edit";
}

export function useMobileFitInsets({
  canvasFrameRef,
  isDesktop,
  showMobilePanel,
  selectedRegionId,
  panelTab,
  mode,
}: UseMobileFitInsetsParams): Partial<ViewportInsets> {
  const [fitInsets, setFitInsets] = useState<Partial<ViewportInsets>>({
    top: DEFAULT_INSET_PX,
    bottom: DEFAULT_INSET_PX,
    left: DEFAULT_INSET_PX,
    right: isDesktop ? DESKTOP_RIGHT_INSET_PX : DEFAULT_INSET_PX,
  });

  useLayoutEffect(() => {
    const measure = () => {
      const topInset = isDesktop ? DEFAULT_INSET_PX : MOBILE_TOP_INSET_PX;
      const rightInset = isDesktop ? DESKTOP_RIGHT_INSET_PX : DEFAULT_INSET_PX;
      let bottomInset = DEFAULT_INSET_PX;

      if (!isDesktop) {
        const canvasRect = canvasFrameRef.current?.getBoundingClientRect();
        const sheetEl = showMobilePanel
          ? document.querySelector<HTMLElement>('[aria-label="Blueprint region panel"]')
          : null;
        const sheetRect = sheetEl?.getBoundingClientRect();

        if (canvasRect !== undefined && canvasRect.height > 0) {
          const viewportHeight =
            typeof window !== "undefined" && window.innerHeight > 0
              ? window.innerHeight
              : canvasRect.bottom;
          const navEl = document.querySelector<HTMLElement>('nav[aria-label="Primary navigation"]');
          const navRect = navEl?.getBoundingClientRect();
          const navTop =
            navRect !== undefined && navRect.height > 0
              ? navRect.top - DEFAULT_INSET_PX
              : viewportHeight - MOBILE_BOTTOM_NAV_CLEARANCE_PX;

          let visibleBottom = navTop;
          if (showMobilePanel && sheetRect !== undefined && sheetRect.height > 0) {
            visibleBottom = Math.min(visibleBottom, sheetRect.top - MOBILE_SHEET_GAP_PX);
          }

          const rawBottomInset = Math.round(canvasRect.bottom - visibleBottom);
          const maxBottomInset = Math.max(
            DEFAULT_INSET_PX,
            Math.round(canvasRect.height - topInset - MIN_AVAILABLE_CANVAS_HEIGHT_PX),
          );
          bottomInset = Math.max(DEFAULT_INSET_PX, Math.min(rawBottomInset, maxBottomInset));
        } else if (showMobilePanel) {
          bottomInset = FALLBACK_SHEET_INSET_PX;
        }
      }

      setFitInsets((prev) =>
        prev.top === topInset && prev.bottom === bottomInset && prev.right === rightInset
          ? prev
          : {
              top: topInset,
              bottom: bottomInset,
              left: DEFAULT_INSET_PX,
              right: rightInset,
            },
      );
    };

    measure();

    if (isDesktop || typeof ResizeObserver !== "function") {
      return undefined;
    }

    const observer = new ResizeObserver(measure);
    if (canvasFrameRef.current !== null) {
      observer.observe(canvasFrameRef.current);
    }
    const sheetEl = showMobilePanel
      ? document.querySelector<HTMLElement>('[aria-label="Blueprint region panel"]')
      : null;
    if (sheetEl !== null) {
      observer.observe(sheetEl);
    }

    return () => observer.disconnect();
  }, [canvasFrameRef, isDesktop, showMobilePanel, selectedRegionId, panelTab, mode]);

  return fitInsets;
}

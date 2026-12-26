import type { RefObject } from "react";
import { useEffect, useRef } from "react";

export interface UseDismissiblePopoverOptions {
  /** Whether the popover or dropdown is currently open. */
  readonly isOpen: boolean;
  /**
   * Ref to the active popover scope ONLY (active trigger + its panel).
   * Do NOT attach this ref to an entire full-width toolbar row, or clicking empty
   * space inside the toolbar will fail to dismiss the popover.
   */
  readonly containerRef: RefObject<HTMLElement | null>;
  /**
   * Optional ref to portaled popover panel content rendered outside `containerRef`
   * (e.g. via `createPortal(..., document.body)`). Clicks inside either `containerRef`
   * or `portalContentRef` count as inside clicks.
   */
  readonly portalContentRef?: RefObject<HTMLElement | null>;
  /** Called when the user clicks/taps outside `containerRef` (and `portalContentRef`) or presses `Escape`. */
  readonly onDismiss: () => void;
  /**
   * When true, listens for `Escape` on `window` in the capture phase and stops
   * propagation so parent canvas shortcuts (e.g. React Flow) do not also fire.
   */
  readonly captureEscape?: boolean;
  /** Optional trigger element to focus when dismissed via `Escape`. */
  readonly returnFocusOnEscapeRef?: RefObject<HTMLElement | null>;
}

/**
 * Canonical light-dismiss hook for CasaOps desktop filter dropdowns and popovers
 * (docs/design-system.md Section 4.6).
 *
 * Uses capture-phase `pointerdown` (with capture-phase `mousedown` fallback for
 * non-PointerEvent environments) so clicks inside pan/zoom canvases (React Flow)
 * or elements that stop bubble-phase propagation still close open popovers cleanly.
 */
export function useDismissiblePopover({
  isOpen,
  containerRef,
  portalContentRef,
  onDismiss,
  captureEscape = false,
  returnFocusOnEscapeRef,
}: UseDismissiblePopoverOptions): void {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }

    const handleOutsideEvent = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      const container = containerRef.current;
      const portalContent = portalContentRef?.current ?? null;
      const insideContainer = container?.contains(target) === true;
      const insidePortal = portalContent?.contains(target) === true;
      if (!insideContainer && !insidePortal && (container !== null || portalContent !== null)) {
        onDismissRef.current();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      if (captureEscape) {
        event.preventDefault();
        event.stopImmediatePropagation();
      } else if (returnFocusOnEscapeRef !== undefined) {
        event.preventDefault();
      }
      onDismissRef.current();
      returnFocusOnEscapeRef?.current?.focus();
    };

    document.addEventListener("pointerdown", handleOutsideEvent, true);
    document.addEventListener("mousedown", handleOutsideEvent, true);
    if (captureEscape) {
      window.addEventListener("keydown", handleKeyDown, true);
    } else {
      document.addEventListener("keydown", handleKeyDown);
    }

    return () => {
      document.removeEventListener("pointerdown", handleOutsideEvent, true);
      document.removeEventListener("mousedown", handleOutsideEvent, true);
      if (captureEscape) {
        window.removeEventListener("keydown", handleKeyDown, true);
      } else {
        document.removeEventListener("keydown", handleKeyDown);
      }
    };
  }, [isOpen, containerRef, portalContentRef, captureEscape, returnFocusOnEscapeRef]);
}

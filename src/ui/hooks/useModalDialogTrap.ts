import type React from "react";
import { useEffect, useRef } from "react";

export const MODAL_FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE_SELECTOR));
}

export interface UseModalDialogTrapOptions {
  /** Container element for focus containment and fallback focus target. */
  readonly containerRef: React.RefObject<HTMLElement | null>;
  /** Whether the dialog/drawer is currently open. Defaults to true. */
  readonly enabled?: boolean;
  /**
   * When true, suspends keyboard interception (Escape, Tab, and onKeyDown) without tearing down
   * focus-restore bookkeeping (e.g., while a higher-layer Layer 5 picker/modal is open above).
   */
  readonly suspended?: boolean;
  /** Disables Escape dismissal independently of Tab trapping (e.g., while an async submit runs). */
  readonly escapeDisabled?: boolean;
  /** Whether Tab / Shift+Tab focus cycling is trapped inside containerRef. Defaults to true. */
  readonly trapTab?: boolean;
  /**
   * Automatic initial focus behavior when `enabled` becomes true or `focusResetKey` changes:
   * - `"first-focusable"` (default): focuses `initialFocusRef` if set, else first focusable element, else container.
   * - `"container"`: focuses `initialFocusRef` if set, else container.
   * - `"none"`: skips automatic initial focus.
   */
  readonly initialFocus?: "first-focusable" | "container" | "none";
  /** Optional explicit initial focus target (takes precedence over `initialFocus` heuristic). */
  readonly initialFocusRef?: React.RefObject<HTMLElement | null>;
  /** Passes `{ preventScroll: true }` when applying automatic initial focus. */
  readonly preventScroll?: boolean;
  /** Optional key that re-runs initial focus while the dialog stays open (e.g., active modal mode). */
  readonly focusResetKey?: unknown;
  /** Restores focus to the previously active element on close/unmount. Defaults to true. */
  readonly restoreFocus?: boolean;
  /** Escape key dismissal handler. */
  readonly onEscape?: () => void;
  /**
   * Listens on `window` in capture phase and stops Escape propagation so higher-layer dialogs
   * never leak Escape to underlying drawers or views. Defaults to true.
   */
  readonly capture?: boolean;
  /** Optional additional keydown handler invoked when not suspended and not handled by Escape/Tab. */
  readonly onKeyDown?: (event: KeyboardEvent) => void;
}

/**
 * Canonical accessibility hook for CasaOps modal dialogs, sheets, and drawers:
 * - Captures and restores focus to the triggering element across open/close lifecycles.
 * - Moves initial focus cleanly into the dialog (explicit ref, first focusable, or container).
 * - Traps Tab / Shift+Tab inside the container (including when focus is on the container or document.body).
 * - Handles Escape dismissal with optional capture-phase isolation and suspension when higher layers open.
 */
export function useModalDialogTrap({
  containerRef,
  enabled = true,
  suspended = false,
  escapeDisabled = false,
  trapTab = true,
  initialFocus = "first-focusable",
  initialFocusRef,
  preventScroll = false,
  focusResetKey,
  restoreFocus = true,
  onEscape,
  capture = true,
  onKeyDown,
}: UseModalDialogTrapOptions): void {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  const onKeyDownRef = useRef(onKeyDown);
  onKeyDownRef.current = onKeyDown;

  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;

  const escapeDisabledRef = useRef(escapeDisabled);
  escapeDisabledRef.current = escapeDisabled;

  const trapTabRef = useRef(trapTab);
  trapTabRef.current = trapTab;

  // Capture triggering element on open and restore it on close/unmount.
  useEffect(() => {
    if (!enabled || !restoreFocus) {
      return;
    }
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    return () => {
      if (previouslyFocused?.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, [enabled, restoreFocus]);

  // Move initial focus into the dialog on open or when focusResetKey changes.
  useEffect(() => {
    void focusResetKey;
    if (!enabled || initialFocus === "none") {
      return;
    }
    const focusOpts = preventScroll ? { preventScroll: true } : undefined;
    const explicitTarget = initialFocusRef?.current ?? null;
    if (explicitTarget !== null) {
      explicitTarget.focus(focusOpts);
      return;
    }
    const container = containerRef.current;
    if (container === null) {
      return;
    }
    if (initialFocus === "container") {
      container.focus(focusOpts);
      return;
    }
    const focusables = getFocusableElements(container);
    const first = focusables[0];
    if (first !== undefined) {
      first.focus(focusOpts);
    } else {
      container.focus(focusOpts);
    }
  }, [enabled, initialFocus, focusResetKey, preventScroll, containerRef, initialFocusRef]);

  // Keyboard Escape + Tab trap listener.
  useEffect(() => {
    if (!enabled) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (suspendedRef.current) {
        return;
      }

      if (event.key === "Escape") {
        if (onEscapeRef.current !== undefined || escapeDisabledRef.current) {
          event.preventDefault();
          if (capture) {
            event.stopPropagation();
            event.stopImmediatePropagation();
          }
          if (!escapeDisabledRef.current) {
            onEscapeRef.current?.();
          }
        }
        return;
      }

      if (event.key === "Tab" && trapTabRef.current && containerRef.current !== null) {
        const container = containerRef.current;
        const active = document.activeElement;
        const activeModal =
          active instanceof HTMLElement
            ? active.closest('[role="dialog"][aria-modal="true"]')
            : null;
        if (activeModal !== null && activeModal !== container && !container.contains(activeModal)) {
          return;
        }
        const focusables = getFocusableElements(container);
        if (focusables.length === 0) {
          event.preventDefault();
          container.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (first === undefined || last === undefined) {
          return;
        }
        const activeInside = active !== null && container.contains(active);

        if (!activeInside) {
          event.preventDefault();
          if (event.shiftKey) {
            last.focus();
          } else {
            first.focus();
          }
          return;
        }

        if (event.shiftKey && (active === first || active === container)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
        return;
      }

      onKeyDownRef.current?.(event);
    };

    window.addEventListener("keydown", handleKeyDown, capture);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, capture);
    };
  }, [enabled, capture, containerRef]);
}

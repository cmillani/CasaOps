import type React from "react";
import { useEffect, useRef } from "react";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface UseLayer5DialogTrapOptions {
  readonly dialogRef: React.RefObject<HTMLDivElement | null>;
  readonly initialFocusRef?: React.RefObject<HTMLElement | null>;
  readonly onEscape: () => void;
}

/**
 * Shared Layer 5 modal dialog accessibility hook:
 * - Moves focus into the dialog on open and restores focus to the triggering element on close.
 * - Traps Tab / Shift+Tab inside the dialog (even if focus falls onto document.body).
 * - Handles capture-phase Escape strictly at Layer 5 so underlying Layer 4 / Layer 2 drawers stay open.
 */
export function useLayer5DialogTrap({
  dialogRef,
  initialFocusRef,
  onEscape,
}: UseLayer5DialogTrapOptions): void {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (initialFocusRef?.current !== null && initialFocusRef?.current !== undefined) {
      initialFocusRef.current.focus();
    } else {
      dialogRef.current?.focus();
    }

    return () => {
      if (previouslyFocused?.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, [dialogRef, initialFocusRef]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        onEscapeRef.current();
        return;
      }

      if (event.key === "Tab" && dialogRef.current !== null) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (focusable.length === 0) {
          event.preventDefault();
          dialogRef.current.focus();
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const activeInsideDialog =
          document.activeElement !== null && dialogRef.current.contains(document.activeElement);

        if (!activeInsideDialog) {
          event.preventDefault();
          if (event.shiftKey) {
            last?.focus();
          } else {
            first?.focus();
          }
          return;
        }

        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [dialogRef]);
}

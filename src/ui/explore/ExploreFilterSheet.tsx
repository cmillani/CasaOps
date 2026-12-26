import { X } from "lucide-react";
import type React from "react";
import { useEffect, useId, useRef } from "react";
import styles from "./ExploreFilterSheet.module.css";

export interface ExploreFilterSheetProps {
  readonly isOpen: boolean;
  readonly title: string;
  readonly activeCount: number;
  readonly onClearAll: () => void;
  readonly onClose: () => void;
  readonly children: React.ReactNode;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

export function ExploreFilterSheet({
  isOpen,
  title,
  activeCount,
  onClearAll,
  onClose,
  children,
}: ExploreFilterSheetProps): React.JSX.Element | null {
  const titleId = useId();
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef<boolean>(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      wasOpenRef.current = true;
    } else if (!isOpen && wasOpenRef.current) {
      wasOpenRef.current = false;
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (target?.isConnected) {
        target.focus();
      }
    }
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        const target = previousFocusRef.current;
        previousFocusRef.current = null;
        if (target?.isConnected) {
          target.focus();
        }
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }

    const sheetEl = sheetRef.current;
    if (sheetEl !== null) {
      const focusables = sheetEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      const firstFocusable = focusables.item(0);
      if (firstFocusable !== null) {
        firstFocusable.focus();
      } else {
        sheetEl.focus();
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== "Tab" || sheetRef.current === null) {
        return;
      }

      const focusables = Array.from(
        sheetRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (first === undefined || last === undefined) {
        return;
      }

      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !sheetRef.current.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !sheetRef.current.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  if (!isOpen) {
    return null;
  }

  return (
    <div className={styles.backdrop}>
      <button
        type="button"
        className={styles.backdropDismiss}
        aria-label="Dismiss filter sheet"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={sheetRef}
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            {title}
          </h2>
          <div className={styles.headerActions}>
            {activeCount > 0 ? (
              <button type="button" className={styles.clearButton} onClick={onClearAll}>
                Clear all
              </button>
            ) : null}
            <button
              type="button"
              className={styles.closeButton}
              aria-label="Close filters"
              onClick={onClose}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className={styles.body}>{children}</div>
        <div className={styles.footer}>
          <button type="button" className={styles.doneButton} onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

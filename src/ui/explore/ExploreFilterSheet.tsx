import { X } from "lucide-react";
import type React from "react";
import { useId, useRef } from "react";
import { useModalDialogTrap } from "../hooks/useModalDialogTrap";
import styles from "./ExploreFilterSheet.module.css";

export interface ExploreFilterSheetProps {
  readonly isOpen: boolean;
  readonly title: string;
  readonly activeCount: number;
  readonly onClearAll: () => void;
  readonly onClose: () => void;
  readonly children: React.ReactNode;
}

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

  useModalDialogTrap({
    containerRef: sheetRef,
    enabled: isOpen,
    onEscape: onClose,
  });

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

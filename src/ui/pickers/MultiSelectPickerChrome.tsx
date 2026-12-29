import { AlertTriangle } from "lucide-react";
import type React from "react";
import styles from "./MultiSelectPickerChrome.module.css";

export interface MultiSelectDirtyGuardProps {
  readonly promptTitle: string;
  readonly confirmLabel: string;
  readonly isBusy?: boolean;
  readonly onConfirm: () => void;
  readonly onDiscard: () => void;
  readonly onKeepSelecting: () => void;
}

export function MultiSelectDirtyGuard({
  promptTitle,
  confirmLabel,
  isBusy = false,
  onConfirm,
  onDiscard,
  onKeepSelecting,
}: MultiSelectDirtyGuardProps): React.JSX.Element {
  return (
    <div className={styles.dirtyGuard} role="alertdialog" aria-label="Unsaved selections">
      <div className={styles.dirtyHeader}>
        <AlertTriangle size={16} aria-hidden="true" className={styles.impactIcon} />
        <p className={styles.dirtyTitle}>{promptTitle}</p>
      </div>
      <p className={styles.dirtyDescription}>
        Confirm your staged selections or discard them before closing.
      </p>
      <div className={styles.dirtyActions}>
        <button
          type="button"
          className={styles.primaryButton}
          disabled={isBusy}
          onPointerDown={(event) => event.preventDefault()}
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          className={styles.dangerButton}
          disabled={isBusy}
          onPointerDown={(event) => event.preventDefault()}
          onClick={onDiscard}
        >
          Discard
        </button>
        <button
          type="button"
          className={styles.secondaryButton}
          disabled={isBusy}
          onPointerDown={(event) => event.preventDefault()}
          onClick={onKeepSelecting}
        >
          Keep selecting
        </button>
      </div>
    </div>
  );
}

export interface MultiSelectPickerFooterProps {
  readonly confirmLabel: string;
  readonly isDirty: boolean;
  readonly isBusy?: boolean;
  readonly impactPreview?: string | null;
  readonly leadingAction?: React.ReactNode;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function MultiSelectPickerFooter({
  confirmLabel,
  isDirty,
  isBusy = false,
  impactPreview = null,
  leadingAction,
  onConfirm,
  onCancel,
}: MultiSelectPickerFooterProps): React.JSX.Element {
  return (
    <div className={styles.footer} data-testid="multi-select-picker-footer">
      {impactPreview !== null && (
        <div className={styles.impactPreview} role="status">
          <AlertTriangle size={14} aria-hidden="true" className={styles.impactIcon} />
          <span>{impactPreview}</span>
        </div>
      )}
      <div className={styles.footerRow}>
        {leadingAction !== undefined ? (
          <div className={styles.leadingSlot}>{leadingAction}</div>
        ) : null}
        <div className={styles.actionGroup}>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={isBusy}
            onPointerDown={(event) => event.preventDefault()}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className={styles.primaryButton}
            disabled={!isDirty || isBusy}
            onPointerDown={(event) => event.preventDefault()}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

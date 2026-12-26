import {
  AlertTriangle,
  Download,
  HardDrive,
  History,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import type { CasaOpsPayloadSummary } from "../../storage";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import styles from "./DataBackupMenu.module.css";

function countSummaryEntities(summary: CasaOpsPayloadSummary): number {
  return (
    summary.spaces +
    summary.gates +
    summary.deliverables +
    summary.tasks +
    summary.bundles +
    summary.contacts
  );
}

function formatSummaryBreakdown(summary: CasaOpsPayloadSummary): string {
  const total = countSummaryEntities(summary);
  return `${total} ${total === 1 ? "item" : "items"} (${summary.tasks} tasks, ${summary.spaces} spaces, ${summary.contacts} contacts)`;
}

function formatDateShort(isoTimestamp: string): string {
  return isoTimestamp.slice(0, 10);
}

export function DataBackupMenu(): React.JSX.Element {
  const {
    meta,
    freshness,
    persistenceMode,
    isEmpty,
    unsavedState,
    databaseVersionChanged,
    isDemoActive,
    preImportBackup,
    exportBackupJson,
    downloadUnsavedBackup,
    dismissBackupNudge,
    openImportModal,
    requestRestorePreImportBackup,
    clearSampleData,
    requestClearLocalData,
  } = useCasaOpsApp();

  const isDesktop = useIsDesktop();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverId = useId();

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current !== null &&
        event.target instanceof Node &&
        !containerRef.current.contains(event.target)
      ) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const isUnsaved = unsavedState !== null;
  const isVolatile = persistenceMode === "volatile";
  const changeCount = meta.unexported_change_count;
  const showNudgeDot = !isUnsaved && !isVolatile && freshness.should_nudge;

  let desktopLabel: string;
  let triggerAriaLabel: string;

  if (isUnsaved) {
    desktopLabel = "Unsaved";
    triggerAriaLabel = "Unsaved — browser storage is full, backup needed";
  } else if (isVolatile) {
    desktopLabel = isEmpty ? "Temporary" : "Temporary · Backup";
    triggerAriaLabel = isEmpty
      ? "Temporary browser session"
      : "Temporary browser session — export backup";
  } else if (changeCount === 0) {
    desktopLabel = "Backup · Up to date";
    triggerAriaLabel = "Backup — Up to date";
  } else {
    const noun = changeCount === 1 ? "change" : "changes";
    desktopLabel = `Backup · ${changeCount} ${noun}`;
    triggerAriaLabel = `Backup — ${changeCount} ${noun} since last backup`;
  }

  let freshnessLine: string;
  if (changeCount === 0) {
    freshnessLine = "Backup up to date (0 changes since last backup)";
  } else {
    const noun = changeCount === 1 ? "change" : "changes";
    if (meta.last_exported_at !== null) {
      freshnessLine = `${changeCount} ${noun} since last backup on ${formatDateShort(meta.last_exported_at)}`;
    } else {
      freshnessLine = `${changeCount} ${noun} since last backup · No backup file saved yet`;
    }
  }

  const triggerClassName = isUnsaved
    ? `${isDesktop ? styles.triggerDesktop : styles.triggerMobile} ${styles.triggerUnsaved}`
    : isVolatile
      ? `${isDesktop ? styles.triggerDesktop : styles.triggerMobile} ${styles.triggerVolatile}`
      : isDesktop
        ? styles.triggerDesktop
        : styles.triggerMobile;

  return (
    <div ref={containerRef} className={styles.container}>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName}
        aria-label={triggerAriaLabel}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
      >
        {isUnsaved ? (
          <>
            <AlertTriangle size={16} aria-hidden="true" />
            <span>Unsaved</span>
          </>
        ) : isDesktop ? (
          <>
            {isVolatile ? (
              <AlertTriangle size={15} aria-hidden="true" />
            ) : (
              <HardDrive size={15} aria-hidden="true" />
            )}
            <span>{desktopLabel}</span>
          </>
        ) : (
          <>
            {isVolatile ? (
              <AlertTriangle size={18} aria-hidden="true" />
            ) : (
              <HardDrive size={18} aria-hidden="true" />
            )}
            {showNudgeDot ? (
              <span className={styles.nudgeDot} data-nudge-dot="true" aria-hidden="true" />
            ) : null}
          </>
        )}
      </button>

      {open ? (
        <div id={popoverId} role="dialog" aria-label="Data and Backup" className={styles.popover}>
          <div className={styles.headerRow}>
            <h2 className={styles.title}>Data &amp; Backup</h2>
            <button
              type="button"
              className={styles.closeButton}
              aria-label="Close Data and Backup menu"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
              }}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div className={styles.summaryBlock}>
            {isUnsaved ? (
              <>
                <p className={styles.summaryLead}>Browser storage is full</p>
                <p className={styles.summaryDetail}>
                  Your latest edits are held in memory. Download an unsaved backup before closing
                  this tab.
                </p>
              </>
            ) : isVolatile ? (
              <>
                <p className={styles.summaryLead}>Temporary browser session</p>
                <p className={styles.summaryDetail}>
                  Temporary browser session (local storage unavailable). Save a backup file before
                  closing this tab.
                </p>
              </>
            ) : (
              <>
                <p className={styles.summaryLead}>Stored locally on this device</p>
                <p className={styles.summaryDetail}>{freshnessLine}</p>
                <p className={styles.summaryDetail}>
                  Clearing browser site data permanently erases local storage.
                </p>
              </>
            )}
          </div>

          {!isUnsaved && !isVolatile && freshness.should_nudge ? (
            <div className={styles.nudgeBox} role="status">
              <p className={styles.nudgeText}>
                It has been a while since your last backup file. Save a quick JSON copy to keep your
                household plan safe.
              </p>
              <button
                type="button"
                className={styles.nudgeDismissButton}
                onClick={() => {
                  void dismissBackupNudge();
                }}
              >
                Remind me later
              </button>
            </div>
          ) : null}

          <div className={styles.actionGroup}>
            {!isEmpty || isUnsaved ? (
              <button
                type="button"
                className={`${styles.actionButton} ${styles.primaryButton}`}
                onClick={() => {
                  if (isUnsaved) {
                    downloadUnsavedBackup();
                  } else {
                    void exportBackupJson();
                  }
                }}
              >
                <Download size={16} aria-hidden="true" />
                <span>
                  {isUnsaved ? "Download Unsaved Backup (JSON)" : "Save Backup File (JSON)"}
                </span>
              </button>
            ) : null}

            <button
              type="button"
              className={styles.actionButton}
              disabled={databaseVersionChanged}
              onClick={() => {
                setOpen(false);
                openImportModal();
              }}
            >
              <Upload size={16} aria-hidden="true" />
              <span>Import Backup File</span>
            </button>
          </div>

          {preImportBackup !== null ? (
            <div className={styles.rollbackCard}>
              <p className={styles.rollbackTitle}>
                {preImportBackup.kind === "pre_import_backup"
                  ? "Previous Household Backup Available"
                  : "Imported Backup Redo Available"}
              </p>
              {isVolatile ? (
                <p className={styles.rollbackMeta}>Session-only undo (lost if tab closes)</p>
              ) : null}
              <p className={styles.rollbackMeta}>
                Saved {formatDateShort(preImportBackup.saved_at)}
                {preImportBackup.summary !== null
                  ? ` · ${formatSummaryBreakdown(preImportBackup.summary)}`
                  : ""}
              </p>
              <button
                type="button"
                className={styles.actionButton}
                disabled={databaseVersionChanged}
                onClick={() => {
                  setOpen(false);
                  void requestRestorePreImportBackup();
                }}
              >
                <History size={16} aria-hidden="true" />
                <span>
                  {preImportBackup.kind === "pre_import_backup"
                    ? "Restore Previous Data"
                    : "Re-apply Imported Backup"}
                </span>
              </button>
            </div>
          ) : null}

          {isDemoActive || !isEmpty ? <div className={styles.divider} /> : null}

          <div className={styles.actionGroup}>
            {isDemoActive ? (
              <button
                type="button"
                className={styles.actionButton}
                disabled={databaseVersionChanged}
                onClick={() => {
                  setOpen(false);
                  void clearSampleData();
                }}
              >
                <Sparkles size={16} aria-hidden="true" />
                <span>Clear sample data</span>
              </button>
            ) : null}

            {!isEmpty ? (
              <button
                type="button"
                className={`${styles.actionButton} ${styles.dangerButton}`}
                disabled={databaseVersionChanged}
                onClick={() => {
                  setOpen(false);
                  requestClearLocalData();
                }}
              >
                <Trash2 size={16} aria-hidden="true" />
                <span>Clear All Local Data</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

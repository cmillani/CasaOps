import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Download,
  RefreshCw,
  Upload,
  X,
} from "lucide-react";
import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import type { CasaOpsPayloadSummary, ImportPreview, StorageError } from "../../storage";
import { useCasaOpsApp } from "../state/context";
import { useCasaOpsSync } from "../state/syncContext";
import styles from "./ImportBackupModal.module.css";

function readFileText(file: File): Promise<string> {
  if (typeof file.text === "function") {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === "string" ? reader.result : "");
    };
    reader.onerror = () => {
      reject(new Error("Could not read the selected file."));
    };
    reader.readAsText(file);
  });
}

function describeImportErrorPlainEnglish(error: StorageError): string {
  switch (error.code) {
    case "INVALID_JSON":
      return "The file is not valid JSON.";
    case "PAYLOAD_TOO_LARGE":
      return "The backup file is too large to import.";
    case "UNSUPPORTED_SCHEMA_VERSION":
      return "This backup was created by a newer version of CasaOps.";
    case "MIGRATION_FAILED":
      return "This older backup format could not be upgraded safely.";
    case "INVALID_SNAPSHOT": {
      const issues = error.issues ?? [];
      if (
        issues.some(
          (issue) =>
            issue.message.toLowerCase().includes("cycle") ||
            issue.message.toLowerCase().includes("circular"),
        ) ||
        error.message.toLowerCase().includes("cycle")
      ) {
        return "Circular dependency found in the backup file.";
      }
      if (
        issues.some(
          (issue) =>
            (issue.allowed_fields !== undefined && issue.allowed_fields.length > 0) ||
            issue.message.toLowerCase().includes("unexpected") ||
            issue.message.toLowerCase().includes("unknown"),
        )
      ) {
        return "Some fields aren't recognized.";
      }
      return "Some required household data is missing or invalid.";
    }
    default:
      return error.message;
  }
}

function renderSummaryCounts(summary: CasaOpsPayloadSummary): React.JSX.Element {
  return (
    <ul className={styles.countList}>
      <li>Tasks: {summary.tasks}</li>
      <li>Deliverables: {summary.deliverables}</li>
      <li>Gates: {summary.gates}</li>
      <li>Spaces: {summary.spaces}</li>
      <li>Bundles: {summary.bundles}</li>
      <li>Contacts: {summary.contacts}</li>
    </ul>
  );
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector = [
    "a[href]",
    "button:not([disabled])",
    "input:not([disabled])",
    "textarea:not([disabled])",
    "select:not([disabled])",
    '[tabindex]:not([tabindex="-1"])',
  ].join(",");
  return Array.from(container.querySelectorAll<HTMLElement>(selector));
}

export function ImportBackupModal(): React.JSX.Element | null {
  const {
    importModalOpen,
    closeImportModal,
    previewImportJson,
    commitImportJson,
    exportRawRecoveryJson,
    reloadFromStorage,
  } = useCasaOpsApp();
  const {
    sync,
    isConnected,
    isSignedIn,
    syncNow,
    reopenSyncConflict,
    disconnectSyncForLocalAction,
  } = useCasaOpsSync();
  const isSyncActive = isConnected || isSignedIn;

  const [rawJson, setRawJson] = useState("");
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreview<CasaOpsPayloadSummary> | null>(null);
  const [validationError, setValidationError] = useState<StorageError | null>(null);
  const [commitNotice, setCommitNotice] = useState<string | null>(null);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const [exportCurrentFirst, setExportCurrentFirst] = useState(true);
  const [isBusy, setIsBusy] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousActiveRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const detailsPanelId = useId();
  const fileInputId = useId();
  const pasteInputId = useId();

  useEffect(() => {
    if (!importModalOpen) return;
    previousActiveRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setRawJson("");
    setSelectedFileName(null);
    setPreview(null);
    setValidationError(null);
    setCommitNotice(null);
    setShowTechDetails(false);
    setExportCurrentFirst(true);
    setIsBusy(false);

    if (dialogRef.current !== null) {
      const focusable = getFocusableElements(dialogRef.current);
      if (focusable.length > 0) {
        focusable[0]?.focus();
      } else {
        dialogRef.current.focus();
      }
    }

    return () => {
      const prev = previousActiveRef.current;
      previousActiveRef.current = null;
      if (prev?.isConnected) {
        prev.focus();
      }
    };
  }, [importModalOpen]);

  useEffect(() => {
    if (!importModalOpen) return;
    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isBusy) {
        event.preventDefault();
        closeImportModal();
      }
    };
    document.addEventListener("keydown", handleDocumentKeyDown);
    return () => {
      document.removeEventListener("keydown", handleDocumentKeyDown);
    };
  }, [importModalOpen, isBusy, closeImportModal]);

  if (!importModalOpen) {
    return null;
  }

  const runPreview = async (inputJson: string) => {
    setIsBusy(true);
    setValidationError(null);
    setCommitNotice(null);
    setShowTechDetails(false);
    try {
      const result = await previewImportJson(inputJson);
      if (result.ok) {
        setPreview(result.value);
        setExportCurrentFirst(result.value.current_state === "valid");
      } else {
        setPreview(null);
        setValidationError(result.error);
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file === undefined) return;
    setSelectedFileName(file.name);
    try {
      const text = await readFileText(file);
      setRawJson(text);
      await runPreview(text);
    } catch {
      setValidationError({
        code: "INVALID_JSON",
        message: "Could not read selected file.",
      });
    }
  };

  const handleCommit = async (mode: "local" | "sync_all" | "disconnect_local" = "local") => {
    if (preview === null || preview.current_state === "unsupported_version") {
      return;
    }
    setIsBusy(true);
    setCommitNotice(null);
    try {
      if (mode === "disconnect_local") {
        const disconnected = await disconnectSyncForLocalAction();
        if (!disconnected) {
          setCommitNotice(
            "Could not disconnect Cloud Sync before importing. Try again or sign out first.",
          );
          return;
        }
      }
      const result = await commitImportJson(rawJson, {
        expectedRevision: preview.current_revision,
        exportCurrentFirst: preview.current_state === "valid" ? exportCurrentFirst : false,
      });
      if (result.ok) {
        closeImportModal();
        if (mode === "sync_all") {
          if (sync.conflict !== null) {
            void reopenSyncConflict();
          } else {
            void syncNow();
          }
        }
        return;
      }
      if (result.error.code === "REVISION_CONFLICT") {
        await reloadFromStorage();
        const refreshed = await previewImportJson(rawJson);
        if (refreshed.ok) {
          setPreview(refreshed.value);
          setExportCurrentFirst(refreshed.value.current_state === "valid");
          setCommitNotice(
            "Data changed in another tab — preview refreshed. Review and confirm again.",
          );
        } else {
          setPreview(null);
          setValidationError(refreshed.error);
        }
      } else {
        setCommitNotice(result.error.message);
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleReloadPage = () => {
    window.location.reload();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab" && dialogRef.current !== null) {
      const focusable = getFocusableElements(dialogRef.current);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  };

  const issueCount = validationError?.issues?.length ?? 0;

  return (
    <div className={styles.backdrop}>
      <button
        type="button"
        className={styles.backdropButton}
        aria-label="Close Import Backup backdrop"
        tabIndex={-1}
        onClick={() => {
          if (!isBusy) {
            closeImportModal();
          }
        }}
      />
      <div
        ref={dialogRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={handleKeyDown}
      >
        <div className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            Import Backup File
          </h2>
          <button
            type="button"
            className={styles.closeButton}
            aria-label="Close Import Backup dialog"
            disabled={isBusy}
            onClick={closeImportModal}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className={styles.body}>
          {preview === null ? (
            <>
              <p className={styles.stepLabel}>Step 1 of 4 — Select &amp; Validate Backup</p>

              <div className={styles.uploadArea}>
                <label htmlFor={fileInputId} className={styles.fileLabel}>
                  Choose a CasaOps JSON backup file (.json)
                </label>
                <input
                  id={fileInputId}
                  type="file"
                  accept=".json,application/json"
                  className={styles.fileInput}
                  disabled={isBusy}
                  onChange={(event) => {
                    void handleFileChange(event);
                  }}
                />
                {selectedFileName !== null ? (
                  <span className={styles.compareMeta}>Selected: {selectedFileName}</span>
                ) : null}
              </div>

              <div className={styles.pasteField}>
                <label htmlFor={pasteInputId} className={styles.fileLabel}>
                  Paste backup JSON
                </label>
                <textarea
                  id={pasteInputId}
                  className={styles.textarea}
                  placeholder='{"schema_version": 1, ...}'
                  value={rawJson}
                  disabled={isBusy}
                  onChange={(event) => setRawJson(event.target.value)}
                />
              </div>

              {validationError !== null ? (
                <div className={styles.alertBox} role="alert">
                  <p className={styles.errorLead}>
                    <AlertCircle size={15} aria-hidden="true" /> This file couldn&apos;t be imported
                    — your current household data was not changed.
                  </p>
                  <p className={styles.errorReason}>
                    {describeImportErrorPlainEnglish(validationError)}
                  </p>
                  <button
                    type="button"
                    className={styles.detailsToggle}
                    aria-expanded={showTechDetails}
                    aria-controls={detailsPanelId}
                    onClick={() => setShowTechDetails((prev) => !prev)}
                  >
                    <span>
                      {issueCount > 0
                        ? `Technical details (${issueCount} ${issueCount === 1 ? "issue" : "issues"})`
                        : "Technical details"}
                    </span>
                    {showTechDetails ? (
                      <ChevronUp size={14} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={14} aria-hidden="true" />
                    )}
                  </button>
                  {showTechDetails ? (
                    <div id={detailsPanelId}>
                      {validationError.issues !== undefined && validationError.issues.length > 0 ? (
                        <ul className={styles.issueList}>
                          {validationError.issues.map((issue, idx) => (
                            <li key={`${issue.path}-${idx}`}>
                              <strong>{issue.path}</strong>: {issue.message}
                              {issue.allowed_fields !== undefined && issue.allowed_fields.length > 0
                                ? ` (Allowed fields: ${issue.allowed_fields.join(", ")})`
                                : ""}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className={styles.errorReason}>
                          {validationError.code}: {validationError.message}
                        </p>
                      )}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : (
            <>
              <p className={styles.stepLabel}>
                Step 2–4 — Compare, Review Replace Warning &amp; Confirm
              </p>

              {commitNotice !== null ? (
                <div className={styles.warningBox} role="alert">
                  <p className={styles.errorLead}>{commitNotice}</p>
                </div>
              ) : null}

              {preview.is_incoming_older_than_current ? (
                <div className={styles.warningBox} role="status">
                  <p className={styles.errorLead}>
                    <AlertTriangle size={15} aria-hidden="true" /> Incoming backup appears older
                    than data on this device
                  </p>
                </div>
              ) : null}

              {preview.is_identical_to_current ? (
                <div className={styles.infoBox} role="status">
                  <p className={styles.errorLead}>Backup matches your current data</p>
                </div>
              ) : null}

              {preview.migrated_from_version !== null ? (
                <div className={styles.infoBox} role="status">
                  <p className={styles.errorLead}>
                    Will upgrade from backup format v{preview.migrated_from_version} to v
                    {preview.incoming_schema_version}
                  </p>
                </div>
              ) : null}

              <div className={styles.comparisonGrid}>
                <section className={styles.compareCard} aria-label="Current Device summary">
                  <h3 className={styles.compareTitle}>Current Device</h3>
                  {preview.current_summary !== null ? (
                    <>
                      {renderSummaryCounts(preview.current_summary)}
                      {preview.current_last_modified_at !== null ? (
                        <p className={styles.compareMeta}>
                          Last modified: {preview.current_last_modified_at.slice(0, 10)}
                        </p>
                      ) : null}
                      {preview.current_unexported_change_count !== null ? (
                        <p className={styles.compareMeta}>
                          Unexported changes: {preview.current_unexported_change_count}
                        </p>
                      ) : null}
                    </>
                  ) : (
                    <p className={styles.compareMeta}>
                      Current storage state: {preview.current_state}
                    </p>
                  )}
                </section>

                <section className={styles.compareCard} aria-label="Incoming Backup summary">
                  <h3 className={styles.compareTitle}>Incoming Backup</h3>
                  {preview.incoming_summary !== null ? (
                    renderSummaryCounts(preview.incoming_summary)
                  ) : (
                    <p className={styles.compareMeta}>Summary unavailable</p>
                  )}
                  {preview.incoming_exported_at !== null ? (
                    <p className={styles.compareMeta}>
                      Exported: {preview.incoming_exported_at.slice(0, 10)}
                    </p>
                  ) : null}
                  <p className={styles.compareMeta}>Format: v{preview.incoming_schema_version}</p>
                </section>
              </div>

              <div className={styles.warningBox}>
                <p className={styles.errorLead}>Step 3 — Full Replace Notice</p>
                <p className={styles.errorReason}>
                  {isSyncActive
                    ? "Replaces your household plan on this device and all synced devices. CasaOps does not merge backups across devices."
                    : "Importing replaces all local data on this device. CasaOps does not merge backups across devices."}
                </p>
              </div>

              {preview.current_state === "valid" ? (
                <label className={styles.checkboxLabel}>
                  <input
                    type="checkbox"
                    checked={exportCurrentFirst}
                    disabled={isBusy}
                    onChange={(event) => setExportCurrentFirst(event.target.checked)}
                  />
                  <span>Download current device backup before replacing</span>
                </label>
              ) : null}

              {preview.current_state === "corrupt" ||
              preview.current_state === "migration_failed" ? (
                <div className={styles.infoBox}>
                  <p className={styles.errorReason}>
                    Current local data cannot be exported as a standard backup. You can optionally
                    download a raw recovery copy before replacing it.
                  </p>
                  <div>
                    <button
                      type="button"
                      className={styles.button}
                      disabled={isBusy}
                      onClick={() => {
                        void exportRawRecoveryJson();
                      }}
                    >
                      <Download size={16} aria-hidden="true" />
                      <span>Download raw recovery copy first</span>
                    </button>
                  </div>
                </div>
              ) : null}

              {preview.current_state === "unsupported_version" ? (
                <div className={styles.alertBox} role="alert">
                  <p className={styles.errorLead}>
                    Stored data belongs to a newer version of CasaOps — reload the app to update
                    before importing.
                  </p>
                  <div className={styles.footer}>
                    <button
                      type="button"
                      className={styles.button}
                      onClick={() => {
                        void exportRawRecoveryJson();
                      }}
                    >
                      <Download size={16} aria-hidden="true" />
                      <span>Download Raw Recovery File</span>
                    </button>
                    <button
                      type="button"
                      className={`${styles.button} ${styles.primaryButton}`}
                      onClick={handleReloadPage}
                    >
                      <RefreshCw size={16} aria-hidden="true" />
                      <span>Reload App</span>
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>

        <div className={styles.footer}>
          {preview === null ? (
            <>
              <button
                type="button"
                className={styles.button}
                disabled={isBusy}
                onClick={closeImportModal}
              >
                Cancel
              </button>
              <button
                type="button"
                className={`${styles.button} ${styles.primaryButton}`}
                disabled={isBusy || rawJson.trim() === ""}
                onClick={() => {
                  void runPreview(rawJson);
                }}
              >
                <Upload size={16} aria-hidden="true" />
                <span>Validate Backup</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className={styles.button}
                disabled={isBusy}
                onClick={() => {
                  setPreview(null);
                  setCommitNotice(null);
                }}
              >
                <ArrowLeft size={16} aria-hidden="true" />
                <span>Choose Different File</span>
              </button>
              {isSyncActive ? (
                <>
                  <button
                    type="button"
                    className={styles.button}
                    disabled={isBusy || preview.current_state === "unsupported_version"}
                    onClick={() => {
                      void handleCommit("disconnect_local");
                    }}
                  >
                    <span>Disconnect Sync &amp; Import Locally</span>
                  </button>
                  <button
                    type="button"
                    className={`${styles.button} ${styles.dangerButton}`}
                    disabled={isBusy || preview.current_state === "unsupported_version"}
                    onClick={() => {
                      void handleCommit("sync_all");
                    }}
                  >
                    <span>Import &amp; Sync to All Devices</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className={`${styles.button} ${styles.dangerButton}`}
                  disabled={isBusy || preview.current_state === "unsupported_version"}
                  onClick={() => {
                    void handleCommit("local");
                  }}
                >
                  <span>Replace Local Data</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  RefreshCw,
  Upload,
  X,
} from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { CasaOpsPayloadSummary, ImportPreview, StorageError } from "../../storage";
import { ProgressSpinner, StageStatusPanel } from "../components/ProgressIndicator";
import { useCasaOpsApp } from "../state/context";
import { useCasaOpsSync } from "../state/syncContext";
import styles from "./ImportBackupModal.module.css";

export type ImportProgressStage =
  | "reading_file"
  | "validating_backup"
  | "disconnecting_sync"
  | "exporting_safety_copy"
  | "saving_local"
  | "uploading_cloud";

export interface ImportBackupModalProps {
  readonly slowUploadHintMs?: number;
}

type CommitMode = "local" | "sync_all" | "disconnect_local";

interface CloudPendingState {
  readonly kind: "offline_or_network" | "payload_too_large" | "error";
  readonly errorMessage: string | null;
  readonly retryable: boolean;
  readonly preImportBackupSaved: boolean;
}

const DEFAULT_SLOW_UPLOAD_HINT_MS = 5_000;

const STAGE_PANEL_MESSAGE: Record<ImportProgressStage, string> = {
  reading_file: "Reading household backup file…",
  validating_backup: "Checking household backup…",
  disconnecting_sync: "Disconnecting Cloud Sync…",
  exporting_safety_copy: "Downloading safety copy of your current household…",
  saving_local: "Saving household backup to this device…",
  uploading_cloud: "Saved on this device — uploading household to Cloud Sync…",
};

const STAGE_BUTTON_LABEL: Record<ImportProgressStage, string> = {
  reading_file: "Reading…",
  validating_backup: "Checking…",
  disconnecting_sync: "Disconnecting…",
  exporting_safety_copy: "Saving safety copy…",
  saving_local: "Importing…",
  uploading_cloud: "Uploading…",
};

const SLOW_UPLOAD_DETAIL =
  "Still working — waiting for Cloud Sync. Your household is already saved on this device.";

function yieldForPaint(): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      const rafId = window.requestAnimationFrame(() => {
        window.clearTimeout(fallbackId);
        finish();
      });
      const fallbackId = window.setTimeout(() => {
        window.cancelAnimationFrame(rafId);
        finish();
      }, 50);
      return;
    }
    setTimeout(finish, 0);
  });
}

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
      reject(new Error("Could not read selected file."));
    };
    reader.readAsText(file);
  });
}

function describeImportErrorPlainEnglish(error: StorageError): string {
  if (error.message === "Could not read selected file.") {
    return error.message;
  }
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

export function ImportBackupModal(props: ImportBackupModalProps = {}): React.JSX.Element | null {
  const { slowUploadHintMs = DEFAULT_SLOW_UPLOAD_HINT_MS } = props;
  const {
    graph,
    importModalOpen,
    importModalMode,
    closeImportModal,
    previewImportJson,
    commitImportJson,
    importMediaOnlyJson,
    exportRawRecoveryJson,
    reloadFromStorage,
  } = useCasaOpsApp();
  const {
    isConnected,
    isSignedIn,
    getLatestSyncSnapshot,
    setPostImportConflictContext,
    markBackgroundImportUpload,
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
  const [mediaOnlyMode, setMediaOnlyMode] = useState<boolean>(false);
  const [mediaOnlyResult, setMediaOnlyResult] = useState<{
    readonly importedCount: number;
    readonly skippedUnmatchedCount: number;
    readonly skippedInvalidHashCount: number;
  } | null>(null);
  const [mediaOnlyError, setMediaOnlyError] = useState<string | null>(null);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const [exportCurrentFirst, setExportCurrentFirst] = useState(true);
  const [stage, setStage] = useState<ImportProgressStage | null>(null);
  const [commitMode, setCommitMode] = useState<CommitMode | null>(null);
  const [cloudPending, setCloudPending] = useState<CloudPendingState | null>(null);
  const [showSlowUploadHint, setShowSlowUploadHint] = useState(false);

  const opSeqRef = useRef(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previousActiveRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const detailsPanelId = useId();
  const fileInputId = useId();
  const pasteInputId = useId();

  const isBusy = stage !== null;
  const canDismiss = stage === null || stage === "reading_file";

  useEffect(() => {
    if (!importModalOpen) return;
    previousActiveRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    opSeqRef.current += 1;
    setRawJson("");
    setSelectedFileName(null);
    setPreview(null);
    setValidationError(null);
    setCommitNotice(null);
    setMediaOnlyMode(importModalMode === "media_only");
    setMediaOnlyResult(null);
    setMediaOnlyError(null);
    setShowTechDetails(false);
    setExportCurrentFirst(true);
    setStage(null);
    setCommitMode(null);
    setCloudPending(null);
    setShowSlowUploadHint(false);
    if (fileInputRef.current !== null) {
      fileInputRef.current.value = "";
    }

    if (dialogRef.current !== null) {
      const focusable = getFocusableElements(dialogRef.current);
      if (focusable.length > 0) {
        focusable[0]?.focus();
      } else {
        dialogRef.current.focus();
      }
    }

    return () => {
      opSeqRef.current += 1;
      const prev = previousActiveRef.current;
      previousActiveRef.current = null;
      if (prev?.isConnected) {
        prev.focus();
      }
    };
  }, [importModalMode, importModalOpen]);

  useEffect(() => {
    if (stage !== "uploading_cloud") {
      setShowSlowUploadHint(false);
      return;
    }
    setShowSlowUploadHint(false);
    const timerId = window.setTimeout(() => {
      setShowSlowUploadHint(true);
    }, slowUploadHintMs);
    return () => {
      window.clearTimeout(timerId);
    };
  }, [stage, slowUploadHintMs]);

  const handleDismiss = useCallback(() => {
    if (!canDismiss) return;
    opSeqRef.current += 1;
    if (stage === "reading_file") {
      setStage(null);
      setSelectedFileName(null);
      if (fileInputRef.current !== null) {
        fileInputRef.current.value = "";
      }
    }
    closeImportModal();
  }, [canDismiss, stage, closeImportModal]);

  useEffect(() => {
    if (!importModalOpen) return;
    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && canDismiss) {
        event.preventDefault();
        handleDismiss();
      }
    };
    document.addEventListener("keydown", handleDocumentKeyDown);
    return () => {
      document.removeEventListener("keydown", handleDocumentKeyDown);
    };
  }, [importModalOpen, canDismiss, handleDismiss]);

  if (!importModalOpen) {
    return null;
  }

  const handleContinueInBackground = () => {
    opSeqRef.current += 1;
    setStage(null);
    setCommitMode(null);
    markBackgroundImportUpload();
    closeImportModal();
  };

  const runValidationWithSeq = async (inputJson: string, seq: number) => {
    setStage("validating_backup");
    setValidationError(null);
    setCommitNotice(null);
    setShowTechDetails(false);
    try {
      await yieldForPaint();
      if (seq !== opSeqRef.current) return;
      const result = await previewImportJson(inputJson);
      if (seq !== opSeqRef.current) return;
      if (result.ok) {
        setPreview(result.value);
        setExportCurrentFirst(result.value.current_state === "valid");
      } else {
        setPreview(null);
        setValidationError(result.error);
      }
    } catch {
      if (seq !== opSeqRef.current) return;
      setPreview(null);
      setValidationError({
        code: "INVALID_JSON",
        message: "Could not validate the backup file.",
      });
    } finally {
      if (seq === opSeqRef.current) {
        setStage(null);
      }
    }
  };

  const handleValidateClick = async () => {
    const seq = ++opSeqRef.current;
    await runValidationWithSeq(rawJson, seq);
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file === undefined) return;
    const seq = ++opSeqRef.current;
    setSelectedFileName(file.name);
    setValidationError(null);
    setCommitNotice(null);
    setShowTechDetails(false);
    setStage("reading_file");
    try {
      const text = await readFileText(file);
      if (seq !== opSeqRef.current) return;
      setRawJson(text);
      await runValidationWithSeq(text, seq);
    } catch {
      if (seq !== opSeqRef.current) return;
      setStage(null);
      setValidationError({
        code: "INVALID_JSON",
        message: "Could not read selected file.",
      });
    }
  };

  const runPostImportCloudUpload = async (seq: number, preImportBackupSaved: boolean) => {
    setCloudPending(null);
    setCommitNotice(null);
    setPostImportConflictContext(true);

    const beforeSnapshot = getLatestSyncSnapshot();
    if (beforeSnapshot.status === "conflict" || beforeSnapshot.conflict !== null) {
      opSeqRef.current += 1;
      setStage(null);
      setCommitMode(null);
      closeImportModal();
      void reopenSyncConflict();
      return;
    }

    setStage("uploading_cloud");
    let syncSucceeded = false;
    let thrownErrorMessage: string | null = null;
    try {
      syncSucceeded = await syncNow();
    } catch (error) {
      syncSucceeded = false;
      thrownErrorMessage =
        error instanceof Error && error.message.length > 0 ? error.message : null;
    }

    if (seq !== opSeqRef.current) {
      return;
    }

    const latest = getLatestSyncSnapshot();

    if (latest.status === "conflict" || latest.conflict !== null) {
      opSeqRef.current += 1;
      setStage(null);
      setCommitMode(null);
      closeImportModal();
      void reopenSyncConflict();
      return;
    }

    if (syncSucceeded && latest.status === "synced") {
      opSeqRef.current += 1;
      setStage(null);
      setCommitMode(null);
      closeImportModal();
      return;
    }

    setStage(null);
    setCommitMode(null);

    const errorCode = latest.last_error?.code ?? null;
    if (errorCode === "PAYLOAD_TOO_LARGE_FOR_SYNC") {
      setCloudPending({
        kind: "payload_too_large",
        errorMessage: latest.last_error?.message ?? null,
        retryable: false,
        preImportBackupSaved,
      });
      return;
    }

    if (
      latest.status === "offline_pending" ||
      errorCode === "TIMEOUT" ||
      errorCode === "NETWORK_ERROR" ||
      errorCode === "OFFLINE"
    ) {
      setCloudPending({
        kind: "offline_or_network",
        errorMessage: latest.last_error?.message ?? null,
        retryable: true,
        preImportBackupSaved,
      });
      return;
    }

    setCloudPending({
      kind: "error",
      errorMessage: latest.last_error?.message ?? thrownErrorMessage,
      retryable: false,
      preImportBackupSaved,
    });
  };

  const handleRetryCloudUpload = async () => {
    if (cloudPending === null) return;
    const seq = ++opSeqRef.current;
    await runPostImportCloudUpload(seq, cloudPending.preImportBackupSaved);
  };

  const handleCommit = async (mode: CommitMode = "local") => {
    if (preview === null || preview.current_state === "unsupported_version") {
      return;
    }
    const seq = ++opSeqRef.current;
    setCommitMode(mode);
    setCommitNotice(null);
    try {
      if (mode === "disconnect_local") {
        setStage("disconnecting_sync");
        const disconnected = await disconnectSyncForLocalAction();
        if (seq !== opSeqRef.current) return;
        if (!disconnected) {
          setCommitNotice(
            "Could not disconnect Cloud Sync before importing. Try again or sign out first.",
          );
          return;
        }
      }

      const willExportSafetyCopy = preview.current_state === "valid" && exportCurrentFirst;
      setStage(willExportSafetyCopy ? "exporting_safety_copy" : "saving_local");
      await yieldForPaint();
      if (seq !== opSeqRef.current) return;

      const result = await commitImportJson(rawJson, {
        expectedRevision: preview.current_revision,
        exportCurrentFirst: willExportSafetyCopy,
        onStageChange: (nextStage) => {
          if (seq === opSeqRef.current) {
            setStage(nextStage);
          }
        },
      });
      if (seq !== opSeqRef.current) return;

      if (result.ok) {
        if (mode === "sync_all") {
          await runPostImportCloudUpload(seq, result.preImportBackupSaved);
          return;
        }
        opSeqRef.current += 1;
        setStage(null);
        setCommitMode(null);
        closeImportModal();
        return;
      }

      if (result.error.code === "REVISION_CONFLICT") {
        await reloadFromStorage();
        if (seq !== opSeqRef.current) return;
        const refreshed = await previewImportJson(rawJson);
        if (seq !== opSeqRef.current) return;
        if (refreshed.ok) {
          setPreview(refreshed.value);
          setExportCurrentFirst(refreshed.value.current_state === "valid");
          setCommitNotice(
            "Data changed in another window — preview refreshed. Review and confirm again.",
          );
        } else {
          setPreview(null);
          setValidationError(refreshed.error);
        }
      } else {
        setCommitNotice(result.error.message);
      }
    } catch (error) {
      if (seq !== opSeqRef.current) return;
      setCommitNotice(
        error instanceof Error && error.message.length > 0
          ? error.message
          : "Could not complete household backup import.",
      );
    } finally {
      if (seq === opSeqRef.current) {
        setStage(null);
        setCommitMode(null);
      }
    }
  };

  const handleImportMediaOnly = async (jsonSource: string) => {
    const seq = ++opSeqRef.current;
    setStage("saving_local");
    setMediaOnlyError(null);
    setMediaOnlyResult(null);
    try {
      const res = await importMediaOnlyJson(jsonSource);
      if (seq !== opSeqRef.current) return;
      if (!res.ok) {
        setMediaOnlyError(res.message);
      } else {
        setMediaOnlyResult({
          importedCount: res.importedCount,
          skippedUnmatchedCount: res.skippedUnmatchedCount,
          skippedInvalidHashCount: res.skippedInvalidHashCount,
        });
      }
    } finally {
      if (seq === opSeqRef.current) {
        setStage(null);
      }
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
  const stagePanelDetail =
    stage === "uploading_cloud" && showSlowUploadHint ? SLOW_UPLOAD_DETAIL : null;

  const isPhaseBCommitStage =
    stage === "disconnecting_sync" || stage === "exporting_safety_copy" || stage === "saving_local";
  const hasFloorPlans = graph.floor_plans.length > 0;

  return (
    <div className={styles.backdrop}>
      <button
        type="button"
        className={styles.backdropButton}
        aria-label="Close Import Backup backdrop"
        tabIndex={-1}
        onClick={handleDismiss}
      />
      <div
        ref={dialogRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-busy={isBusy}
        aria-labelledby={titleId}
        onKeyDown={handleKeyDown}
      >
        <div className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            {mediaOnlyMode ? "Import Images from Backup" : "Import Backup File"}
          </h2>
          <button
            type="button"
            className={styles.closeButton}
            aria-label="Close Import Backup dialog"
            disabled={!canDismiss}
            onClick={handleDismiss}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className={styles.body}>
          {stage !== null ? (
            <StageStatusPanel message={STAGE_PANEL_MESSAGE[stage]} detail={stagePanelDetail} />
          ) : null}

          {mediaOnlyMode ? (
            <>
              <p className={styles.stepLabel}>
                Storage-only import — writes matching floor plan images without modifying household
                data or triggering a cloud sync write.
              </p>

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
                    const file = event.target.files?.[0];
                    if (!file) return;
                    setSelectedFileName(file.name);
                    void readFileText(file)
                      .then((text) => {
                        setRawJson(text);
                        setMediaOnlyError(null);
                        setMediaOnlyResult(null);
                      })
                      .catch(() => {
                        setMediaOnlyError("Could not read the selected file.");
                      });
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
                  placeholder='{"schema_version": 2, "media": { ... }}'
                  value={rawJson}
                  disabled={isBusy}
                  onChange={(event) => setRawJson(event.target.value)}
                />
              </div>

              {mediaOnlyError !== null ? (
                <div className={styles.alertBox} role="alert">
                  <p className={styles.errorLead}>
                    <AlertCircle size={15} aria-hidden="true" /> {mediaOnlyError}
                  </p>
                </div>
              ) : null}

              {mediaOnlyResult !== null ? (
                <div className={styles.infoBox} role="status">
                  <p className={styles.errorLead}>
                    Imported {mediaOnlyResult.importedCount} floor{" "}
                    {mediaOnlyResult.importedCount === 1 ? "image" : "images"} ·{" "}
                    {mediaOnlyResult.skippedUnmatchedCount} unmatched ·{" "}
                    {mediaOnlyResult.skippedInvalidHashCount} invalid hash skipped.
                  </p>
                </div>
              ) : null}
            </>
          ) : cloudPending !== null ? (
            <>
              <div className={styles.successBox} role="status">
                <p className={styles.errorLead}>
                  <CheckCircle2 size={15} aria-hidden="true" /> Household backup saved on this
                  device.
                </p>
              </div>

              {cloudPending.kind === "offline_or_network" ? (
                <div className={styles.warningBox}>
                  <p className={styles.errorReason}>
                    Cloud Sync is paused while offline or waiting for a connection. Your imported
                    household is active here and will sync automatically when you&apos;re back
                    online.
                  </p>
                </div>
              ) : cloudPending.kind === "payload_too_large" ? (
                <div className={styles.warningBox} role="alert">
                  <p className={styles.errorReason}>
                    Saved on this device, but your household backup exceeds Cloud Sync&apos;s 900 KB
                    limit. Shorten long notes or remove old items to resume Cloud Sync.
                  </p>
                </div>
              ) : (
                <div className={styles.alertBox} role="alert">
                  <p className={styles.errorLead}>
                    Your imported household is active on this device, but couldn&apos;t upload to
                    Cloud Sync yet.
                  </p>
                  {cloudPending.errorMessage !== null && cloudPending.errorMessage.length > 0 ? (
                    <p className={styles.errorReason}>{cloudPending.errorMessage}</p>
                  ) : null}
                </div>
              )}

              {cloudPending.preImportBackupSaved ? (
                <p className={styles.undoHint}>
                  Need to undo? Your previous household is still available in Data &amp; Sync →
                  Restore Previous Data.
                </p>
              ) : null}
            </>
          ) : stage === "uploading_cloud" ? (
            <p className={styles.compareMeta}>
              Your household backup is already saved safely on this device. You can wait for Cloud
              Sync to finish or continue in the background.
            </p>
          ) : preview === null ? (
            <>
              <p className={styles.stepLabel}>Step 1 of 4 — Select &amp; Validate Backup</p>

              {hasFloorPlans ? (
                <div className={styles.infoBox}>
                  <p className={styles.errorReason}>
                    Only restoring missing floor plan images?{" "}
                    <button
                      type="button"
                      className={styles.detailsToggle}
                      onClick={() => {
                        setMediaOnlyMode(true);
                        setValidationError(null);
                      }}
                    >
                      Import images only
                    </button>
                  </p>
                </div>
              ) : null}

              <div className={styles.uploadArea}>
                <label htmlFor={fileInputId} className={styles.fileLabel}>
                  Choose a CasaOps JSON backup file (.json)
                </label>
                <input
                  ref={fileInputRef}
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
          {mediaOnlyMode ? (
            <>
              <button
                type="button"
                className={styles.button}
                disabled={isBusy}
                onClick={closeImportModal}
              >
                Close
              </button>
              <button
                type="button"
                className={`${styles.button} ${styles.primaryButton}`}
                disabled={isBusy || rawJson.trim() === ""}
                onClick={() => {
                  void handleImportMediaOnly(rawJson);
                }}
              >
                <Upload size={16} aria-hidden="true" />
                <span>Import Images Only</span>
              </button>
            </>
          ) : cloudPending !== null ? (
            <>
              {cloudPending.retryable ? (
                <button
                  type="button"
                  className={styles.button}
                  onClick={() => {
                    void handleRetryCloudUpload();
                  }}
                >
                  <RefreshCw size={16} aria-hidden="true" />
                  <span>Retry Cloud Upload</span>
                </button>
              ) : null}
              <button
                type="button"
                className={`${styles.button} ${styles.primaryButton}`}
                onClick={handleDismiss}
              >
                <span>Done</span>
              </button>
            </>
          ) : stage === "uploading_cloud" ? (
            <>
              <button type="button" className={styles.button} onClick={handleContinueInBackground}>
                <span>Continue in Background</span>
              </button>
              <button type="button" className={`${styles.button} ${styles.primaryButton}`} disabled>
                <ProgressSpinner size="sm" />
                <span>{STAGE_BUTTON_LABEL.uploading_cloud}</span>
              </button>
            </>
          ) : preview === null ? (
            <>
              <button
                type="button"
                className={styles.button}
                disabled={!canDismiss}
                onClick={handleDismiss}
              >
                Cancel
              </button>
              <button
                type="button"
                className={`${styles.button} ${styles.primaryButton}`}
                disabled={isBusy || rawJson.trim() === ""}
                onClick={() => {
                  void handleValidateClick();
                }}
              >
                {stage === "reading_file" || stage === "validating_backup" ? (
                  <>
                    <ProgressSpinner size="sm" />
                    <span>{STAGE_BUTTON_LABEL[stage]}</span>
                  </>
                ) : (
                  <>
                    <Upload size={16} aria-hidden="true" />
                    <span>Validate Backup</span>
                  </>
                )}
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
                  {hasFloorPlans ? (
                    <button
                      type="button"
                      className={styles.button}
                      disabled={isBusy}
                      onClick={() => {
                        setMediaOnlyMode(true);
                        void handleImportMediaOnly(rawJson);
                      }}
                    >
                      <span>Import Images Only</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={styles.button}
                    disabled={isBusy || preview.current_state === "unsupported_version"}
                    onClick={() => {
                      void handleCommit("disconnect_local");
                    }}
                  >
                    {isPhaseBCommitStage && commitMode === "disconnect_local" && stage !== null ? (
                      <>
                        <ProgressSpinner size="sm" />
                        <span>{STAGE_BUTTON_LABEL[stage]}</span>
                      </>
                    ) : (
                      <span>Disconnect Sync &amp; Import Locally</span>
                    )}
                  </button>
                  <button
                    type="button"
                    className={`${styles.button} ${styles.dangerButton}`}
                    disabled={isBusy || preview.current_state === "unsupported_version"}
                    onClick={() => {
                      void handleCommit("sync_all");
                    }}
                  >
                    {isPhaseBCommitStage && commitMode === "sync_all" && stage !== null ? (
                      <>
                        <ProgressSpinner size="sm" />
                        <span>{STAGE_BUTTON_LABEL[stage]}</span>
                      </>
                    ) : (
                      <span>Import &amp; Sync to All Devices</span>
                    )}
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
                  {isPhaseBCommitStage && commitMode === "local" && stage !== null ? (
                    <>
                      <ProgressSpinner size="sm" />
                      <span>{STAGE_BUTTON_LABEL[stage]}</span>
                    </>
                  ) : (
                    <span>Replace Local Data</span>
                  )}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

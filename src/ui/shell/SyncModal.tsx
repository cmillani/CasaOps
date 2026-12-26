import {
  AlertTriangle,
  Check,
  CloudUpload,
  Copy,
  Download,
  LogOut,
  RefreshCw,
  Users,
} from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { DiffItemHighlight, GraphDiffSummary, SyncStatus } from "../../domain";
import type { CasaOpsPayloadSummary } from "../../storage";
import type { SyncConflictState } from "../../storage/syncAdapter";
import { useCasaOpsApp } from "../state/context";
import { useCasaOpsSync } from "../state/syncContext";
import styles from "./SyncModal.module.css";

const MAX_DIFF_ROWS = 5;

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

interface DiffRowEntry {
  readonly key: string;
  readonly pill: "only" | "edited";
  readonly pillLabel: string;
  readonly title: string;
}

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

function formatUploadSummary(summary: CasaOpsPayloadSummary): string {
  const total = countSummaryEntities(summary);
  const itemNoun = total === 1 ? "item" : "items";
  const taskNoun = summary.tasks === 1 ? "task" : "tasks";
  const spaceNoun = summary.spaces === 1 ? "space" : "spaces";
  const contactNoun = summary.contacts === 1 ? "contact" : "contacts";
  return `${total} ${itemNoun}: ${summary.tasks} ${taskNoun}, ${summary.spaces} ${spaceNoun}, ${summary.contacts} ${contactNoun}`;
}

function formatCompactCountSummary(summary: CasaOpsPayloadSummary): string {
  const total = countSummaryEntities(summary);
  const itemNoun = total === 1 ? "item" : "items";
  const taskNoun = summary.tasks === 1 ? "task" : "tasks";
  const spaceNoun = summary.spaces === 1 ? "space" : "spaces";
  const contactNoun = summary.contacts === 1 ? "contact" : "contacts";
  return `${total} ${itemNoun} (${summary.tasks} ${taskNoun}, ${summary.spaces} ${spaceNoun}, ${summary.contacts} ${contactNoun})`;
}

function formatShortTimestamp(isoTimestamp: string | null): string {
  if (isoTimestamp === null || isoTimestamp.length < 16) {
    return "Not recorded";
  }
  return isoTimestamp.slice(0, 16).replace("T", " ");
}

function formatMemberCount(count: number): string {
  return `${count} ${count === 1 ? "member" : "members"}`;
}

function buildSideDiffRows(
  diff: GraphDiffSummary | null,
  side: "local" | "remote",
): {
  readonly rows: readonly DiffRowEntry[];
  readonly remainingCount: number;
  readonly nonEntitySummary: string | null;
} {
  if (diff === null) {
    return { rows: [], remainingCount: 0, nonEntitySummary: null };
  }

  const uniqueBucket = side === "local" ? diff.only_in_local : diff.only_in_remote;
  const onlyLabel = side === "local" ? "Only here" : "Only in Cloud";
  const totalEntityDiffs = uniqueBucket.total + diff.modified_in_both.total;

  const combined: DiffRowEntry[] = [];
  const pushItems = (
    items: readonly DiffItemHighlight[],
    pill: "only" | "edited",
    pillLabel: string,
  ) => {
    for (const item of items) {
      if (combined.length >= MAX_DIFF_ROWS) {
        break;
      }
      combined.push({
        key: `${pill}:${item.entity_kind}:${item.id}`,
        pill,
        pillLabel,
        title: item.label,
      });
    }
  };

  pushItems(uniqueBucket.items, "only", onlyLabel);
  pushItems(diff.modified_in_both.items, "edited", "Edited");

  const remainingCount = Math.max(0, totalEntityDiffs - combined.length);

  const noteCount = side === "local" ? diff.note_diff.only_in_local : diff.note_diff.only_in_remote;
  const edgeCount = side === "local" ? diff.edge_diff.only_in_local : diff.edge_diff.only_in_remote;
  const parts: string[] = [];
  if (noteCount > 0) {
    parts.push(`${noteCount} ${noteCount === 1 ? "note" : "notes"}`);
  }
  if (edgeCount > 0) {
    parts.push(`${edgeCount} ${edgeCount === 1 ? "link" : "links"}`);
  }

  return {
    rows: combined,
    remainingCount,
    nonEntitySummary: parts.length > 0 ? parts.join(" · ") : null,
  };
}

type ResolvedModalView =
  | { readonly mode: "sign_out" }
  | { readonly mode: "access_pending" }
  | { readonly mode: "household_select" }
  | { readonly mode: "upload"; readonly conflict: SyncConflictState }
  | { readonly mode: "compare"; readonly conflict: SyncConflictState };

function resolveModalView(
  syncModalMode: "auto" | "sign_out" | null,
  status: SyncStatus,
  conflict: SyncConflictState | null,
): ResolvedModalView | null {
  if (syncModalMode === "sign_out") {
    return { mode: "sign_out" };
  }
  if (status === "access_pending") {
    return { mode: "access_pending" };
  }
  if (status === "household_select") {
    return { mode: "household_select" };
  }
  if (
    conflict !== null &&
    (conflict.kind === "initial_link_upload" || conflict.kind === "remote_reset_upload")
  ) {
    return { mode: "upload", conflict };
  }
  if (
    conflict !== null &&
    (conflict.kind === "concurrent_conflict" || conflict.kind === "initial_link_both")
  ) {
    return { mode: "compare", conflict };
  }
  return null;
}

export function SyncModal(): React.JSX.Element | null {
  const { errorNotice, dismissErrorNotice } = useCasaOpsApp();
  const {
    sync,
    hasUnsyncedLocalChanges,
    syncModalMode,
    isSyncModalOpen,
    openSyncModal,
    closeSyncModal,
    confirmSignOutSync,
    selectSyncHousehold,
    checkSyncAccessAgain,
    decideLaterSyncConflict,
    resolveSyncWithCloud,
    resolveSyncWithLocal,
    downloadBothSyncBackups,
    reloadAppForSync,
  } = useCasaOpsSync();

  const headingId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const [eraseLocal, setEraseLocal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");

  const resolvedView = isSyncModalOpen
    ? resolveModalView(syncModalMode, sync.status, sync.conflict)
    : null;

  const isVisible = resolvedView !== null;

  // Reset local dialog form state whenever opening or switching modes
  const resolvedMode = resolvedView?.mode ?? null;
  useEffect(() => {
    if (resolvedMode === "sign_out") {
      setEraseLocal(false);
    }
    setCopyStatus("idle");
  }, [resolvedMode]);

  // Cleanup clipboard feedback timer on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const handleDismiss = useCallback(() => {
    if (busy || resolvedView === null) {
      return;
    }
    if (resolvedView.mode === "upload" || resolvedView.mode === "compare") {
      decideLaterSyncConflict();
    } else {
      closeSyncModal();
    }
  }, [busy, resolvedView, decideLaterSyncConflict, closeSyncModal]);

  // Save opener focus once on open and restore it on close (never overwritten across mode switches)
  useEffect(() => {
    if (!isVisible) {
      return;
    }
    const activeEl = document.activeElement;
    previousFocusRef.current = activeEl instanceof HTMLElement ? activeEl : null;

    return () => {
      const previous = previousFocusRef.current;
      previousFocusRef.current = null;
      if (previous?.isConnected) {
        previous.focus();
      }
    };
  }, [isVisible]);

  // Move focus to the first focusable control whenever the modal opens or switches modes
  useEffect(() => {
    if (!isVisible || resolvedMode === null) {
      return;
    }
    const dialogEl = dialogRef.current;
    if (dialogEl === null) {
      return;
    }
    const focusables = dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
    const firstFocusable = focusables[0];
    if (firstFocusable !== undefined) {
      firstFocusable.focus();
    } else {
      dialogEl.focus();
    }
  }, [isVisible, resolvedMode]);

  // Keyboard Escape + focus trap inside dialog
  useEffect(() => {
    if (!isVisible) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        handleDismiss();
        return;
      }

      if (event.key !== "Tab") {
        return;
      }
      const dialogEl = dialogRef.current;
      if (dialogEl === null) {
        return;
      }
      const focusables = Array.from(dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusables.length === 0) {
        event.preventDefault();
        dialogEl.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (first === undefined || last === undefined) {
        return;
      }
      const current = document.activeElement;
      if (event.shiftKey) {
        if (current === first || !dialogEl.contains(current)) {
          event.preventDefault();
          last.focus();
        }
      } else if (current === last || !dialogEl.contains(current)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [isVisible, handleDismiss]);

  if (resolvedView === null) {
    return null;
  }

  const runAsync = async (action: () => Promise<boolean>): Promise<void> => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  const handleCopyUid = async (uid: string): Promise<void> => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    try {
      if (
        typeof navigator !== "undefined" &&
        navigator.clipboard !== undefined &&
        typeof navigator.clipboard.writeText === "function"
      ) {
        await navigator.clipboard.writeText(uid);
        setCopyStatus("copied");
      } else {
        setCopyStatus("failed");
      }
    } catch {
      setCopyStatus("failed");
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopyStatus("idle");
    }, 2500);
  };

  const inlineSyncError =
    sync.last_error !== null && sync.last_error.message !== errorNotice
      ? sync.last_error.message
      : null;

  const isCompact = resolvedView.mode !== "compare";
  const accountLabel = sync.user?.display_name || sync.user?.email || "your account";

  return (
    <div className={styles.backdrop}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
        className={`${styles.dialog} ${isCompact ? styles.dialogCompact : ""}`}
      >
        {errorNotice !== null ? (
          <div className={styles.alertNotice} role="alert">
            <p className={styles.alertText}>{errorNotice}</p>
            <button
              type="button"
              className={styles.alertDismissButton}
              aria-label="Dismiss notice"
              onClick={dismissErrorNotice}
            >
              Dismiss
            </button>
          </div>
        ) : null}

        {inlineSyncError !== null ? (
          <div className={styles.alertNotice} role="alert">
            <p className={styles.alertText}>{inlineSyncError}</p>
          </div>
        ) : null}

        {resolvedView.mode === "sign_out" ? (
          <>
            <div className={styles.header}>
              <h2 id={headingId} className={styles.heading}>
                Sign Out of Cloud Sync?
              </h2>
            </div>

            <p className={styles.intro}>
              Your household data stays saved on this device. Your Cloud copy also remains in your
              Firebase household (you can delete it anytime in Firebase Console).
            </p>

            <label className={styles.checkboxLabel}>
              <input
                type="checkbox"
                className={styles.checkboxInput}
                checked={eraseLocal}
                disabled={busy}
                onChange={(event) => setEraseLocal(event.target.checked)}
              />
              <span>Also erase household data from this device (for shared computers)</span>
            </label>

            {hasUnsyncedLocalChanges ? (
              <div
                className={`${styles.alertNotice} ${eraseLocal ? "" : styles.alertNoticeWarning}`}
                role="alert"
              >
                <AlertTriangle size={18} aria-hidden="true" />
                <p className={styles.alertText}>
                  {eraseLocal
                    ? "Warning: you have unsynced changes on this device that will be permanently deleted if you erase this device."
                    : "You have unsynced changes on this device — they will stay only on this device until you sign in again."}
                </p>
              </div>
            ) : null}

            <div className={styles.actionRow}>
              <button
                type="button"
                className={styles.button}
                disabled={busy}
                onClick={() => closeSyncModal()}
              >
                Cancel
              </button>
              <button
                type="button"
                className={`${styles.button} ${eraseLocal ? styles.buttonDanger : styles.buttonPrimary}`}
                disabled={busy}
                onClick={() => {
                  void runAsync(() => confirmSignOutSync({ eraseLocalDevice: eraseLocal }));
                }}
              >
                <LogOut size={16} aria-hidden="true" />
                <span>{eraseLocal ? "Sign Out & Erase Device" : "Sign Out"}</span>
              </button>
            </div>
          </>
        ) : null}

        {resolvedView.mode === "access_pending" ? (
          <>
            <div className={styles.header}>
              <h2 id={headingId} className={styles.heading}>
                Connect Your Account to a Household
              </h2>
            </div>

            <p className={styles.intro}>
              Signed in as {accountLabel}. Send your Account ID below to your household owner so
              they can add you, then tap Check Again.
            </p>

            <div className={styles.accountChipRow}>
              <p className={styles.accountChipLabel}>Account ID</p>
              <div className={styles.accountChipBox}>
                <span className={styles.accountIdValue} title={sync.user?.uid ?? ""}>
                  {sync.user?.uid ?? ""}
                </span>
                <button
                  type="button"
                  className={`${styles.button} ${styles.buttonInline}`}
                  disabled={busy || !sync.user?.uid}
                  onClick={() => {
                    if (sync.user?.uid) {
                      void handleCopyUid(sync.user.uid);
                    }
                  }}
                >
                  {copyStatus === "copied" ? (
                    <Check size={16} aria-hidden="true" />
                  ) : (
                    <Copy size={16} aria-hidden="true" />
                  )}
                  <span>{copyStatus === "copied" ? "Copied" : "Copy Account ID"}</span>
                </button>
              </div>
              {copyStatus === "copied" ? (
                <p className={styles.copyFeedback} role="status">
                  Account ID copied to clipboard.
                </p>
              ) : null}
              {copyStatus === "failed" ? (
                <p className={`${styles.copyFeedback} ${styles.copyFeedbackWarning}`} role="status">
                  Could not copy automatically — select the Account ID above to copy it manually.
                </p>
              ) : null}
            </div>

            <p className={styles.mutedNote}>
              Setting up your own household for the first time? Add this Account ID to your
              household&apos;s <code className={styles.inlineCode}>member_uids</code> list in
              Firebase Console, then tap Check Again.
            </p>

            <div className={styles.actionRow}>
              <button
                type="button"
                className={styles.button}
                disabled={busy}
                onClick={() => openSyncModal("sign_out")}
              >
                <LogOut size={16} aria-hidden="true" />
                <span>Sign Out</span>
              </button>
              <button
                type="button"
                className={`${styles.button} ${styles.buttonPrimary}`}
                disabled={busy}
                onClick={() => {
                  void runAsync(checkSyncAccessAgain);
                }}
              >
                <RefreshCw size={16} aria-hidden="true" />
                <span>Check Again</span>
              </button>
            </div>
          </>
        ) : null}

        {resolvedView.mode === "household_select" ? (
          <>
            <div className={styles.header}>
              <h2 id={headingId} className={styles.heading}>
                Choose a Household
              </h2>
            </div>

            <p className={styles.intro}>
              Your account has access to multiple households. Choose which one to sync on this
              device.
            </p>

            <div className={styles.householdList}>
              {sync.available_households.map((household) => (
                <button
                  key={household.household_id}
                  type="button"
                  className={styles.householdCard}
                  disabled={busy}
                  onClick={() => {
                    void runAsync(() => selectSyncHousehold(household.household_id));
                  }}
                >
                  <Users size={18} aria-hidden="true" />
                  <span className={styles.householdName} title={household.name}>
                    {household.name}
                  </span>
                  <span className={styles.householdMeta}>
                    {formatMemberCount(household.member_count)}
                  </span>
                </button>
              ))}
            </div>

            <div className={styles.actionRow}>
              <button
                type="button"
                className={styles.button}
                disabled={busy}
                onClick={() => openSyncModal("sign_out")}
              >
                <LogOut size={16} aria-hidden="true" />
                <span>Sign Out</span>
              </button>
            </div>
          </>
        ) : null}

        {resolvedView.mode === "upload" ? (
          <>
            <div className={styles.header}>
              <h2 id={headingId} className={styles.heading}>
                {resolvedView.conflict.kind === "remote_reset_upload"
                  ? "Cloud Household Was Reset — Re-upload Plan?"
                  : "Upload Household Plan to Cloud Sync?"}
              </h2>
            </div>

            <p className={styles.intro}>
              {resolvedView.conflict.kind === "remote_reset_upload"
                ? `No remote snapshot currently exists for ${resolvedView.conflict.household_name}. Re-upload the household plan on this device to restore Cloud Sync?`
                : `Your Cloud household ${resolvedView.conflict.household_name} is currently empty. Upload the household plan from this device to start syncing?`}
            </p>

            <div className={styles.summaryCard}>
              <div className={styles.summaryRow}>
                <span className={styles.summaryLabel}>Target household</span>
                <span className={styles.summaryValue} title={resolvedView.conflict.household_name}>
                  {resolvedView.conflict.household_name}
                </span>
              </div>
              <div className={styles.summaryRow}>
                <span className={styles.summaryLabel}>On this device</span>
                <span
                  className={styles.summaryValue}
                  title={formatUploadSummary(resolvedView.conflict.local.summary)}
                >
                  {formatUploadSummary(resolvedView.conflict.local.summary)}
                </span>
              </div>
            </div>

            {resolvedView.conflict.local_exceeds_cloud_limit ? (
              <div className={styles.alertNotice} role="alert">
                <AlertTriangle size={18} aria-hidden="true" />
                <p className={styles.alertText}>
                  This device&apos;s household plan exceeds the cloud sync size limit (900 KB) and
                  cannot be uploaded yet. Trim old notes or archive completed items, or save a local
                  backup file.
                </p>
              </div>
            ) : null}

            <div className={styles.actionRow}>
              <button
                type="button"
                className={styles.button}
                disabled={busy}
                onClick={() => openSyncModal("sign_out")}
              >
                <LogOut size={16} aria-hidden="true" />
                <span>Sign Out</span>
              </button>
              <button
                type="button"
                className={styles.button}
                disabled={busy}
                onClick={() => decideLaterSyncConflict()}
              >
                Decide Later
              </button>
              <button
                type="button"
                className={`${styles.button} ${styles.buttonPrimary}`}
                disabled={busy || resolvedView.conflict.local_exceeds_cloud_limit}
                onClick={() => {
                  void runAsync(resolveSyncWithLocal);
                }}
              >
                <CloudUpload size={16} aria-hidden="true" />
                <span>Upload to Cloud</span>
              </button>
            </div>
          </>
        ) : null}

        {resolvedView.mode === "compare" ? (
          <ConflictComparisonContent
            headingId={headingId}
            conflict={resolvedView.conflict}
            busy={busy}
            onDownloadBoth={downloadBothSyncBackups}
            onUseCloud={() => {
              void runAsync(resolveSyncWithCloud);
            }}
            onKeepLocal={() => {
              void runAsync(resolveSyncWithLocal);
            }}
            onDecideLater={decideLaterSyncConflict}
            onSignOut={() => openSyncModal("sign_out")}
            onReloadApp={reloadAppForSync}
          />
        ) : null}
      </div>
    </div>
  );
}

interface ConflictComparisonContentProps {
  readonly headingId: string;
  readonly conflict: SyncConflictState;
  readonly busy: boolean;
  readonly onDownloadBoth: () => void;
  readonly onUseCloud: () => void;
  readonly onKeepLocal: () => void;
  readonly onDecideLater: () => void;
  readonly onSignOut: () => void;
  readonly onReloadApp: () => void;
}

function ConflictComparisonContent({
  headingId,
  conflict,
  busy,
  onDownloadBoth,
  onUseCloud,
  onKeepLocal,
  onDecideLater,
  onSignOut,
  onReloadApp,
}: ConflictComparisonContentProps): React.JSX.Element {
  const localDiff = buildSideDiffRows(conflict.diff, "local");
  const remoteDiff = buildSideDiffRows(conflict.diff, "remote");
  const useCloudDisabled = busy || conflict.remote === null || conflict.remote_schema_unsupported;
  const keepLocalDisabled =
    busy || conflict.local_exceeds_cloud_limit || conflict.remote_schema_unsupported;

  return (
    <>
      <div className={styles.header}>
        <h2 id={headingId} className={styles.heading}>
          {conflict.kind === "initial_link_both"
            ? "Choose Which Household Plan to Keep"
            : "Two Versions Found"}
        </h2>
      </div>

      <p className={styles.intro}>
        Both this device and {conflict.household_name} have changes. Review the differences below —
        nothing is overwritten until you choose.
      </p>

      <div className={styles.comparisonGrid}>
        <section className={styles.compareCard} data-testid="sync-compare-local">
          <div className={styles.compareHeader}>
            <h3 className={styles.compareTitle} title="This Device">
              This Device
            </h3>
          </div>
          <p className={styles.compareMeta}>
            Last edited: {formatShortTimestamp(conflict.local.last_modified_at)}
          </p>
          <p className={styles.compareMeta}>{formatCompactCountSummary(conflict.local.summary)}</p>

          <p className={styles.diffSectionTitle}>Differences</p>
          {localDiff.rows.length > 0 ? (
            <ul className={styles.diffList}>
              {localDiff.rows.map((row) => (
                <li key={row.key} className={styles.diffRow}>
                  <span
                    className={row.pill === "only" ? styles.diffPillOnly : styles.diffPillEdited}
                  >
                    {row.pillLabel}
                  </span>
                  <span className={styles.diffItemTitle} title={row.title}>
                    {row.title}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.diffExtra}>
              {conflict.diff?.has_non_entity_changes
                ? "Notes, links, or metadata differ on this device."
                : "No item-level differences highlighted on this side."}
            </p>
          )}

          {localDiff.remainingCount > 0 ? (
            <p className={styles.diffExtra}>+{localDiff.remainingCount} more</p>
          ) : null}
          {localDiff.nonEntitySummary !== null ? (
            <p className={styles.diffExtra}>{localDiff.nonEntitySummary}</p>
          ) : null}
        </section>

        <section className={styles.compareCard} data-testid="sync-compare-remote">
          <div className={styles.compareHeader}>
            <h3
              className={styles.compareTitle}
              title={`Cloud Household (${conflict.household_name})`}
            >
              Cloud Household ({conflict.household_name})
            </h3>
          </div>
          <p className={styles.compareMeta}>
            Last updated: {formatShortTimestamp(conflict.remote?.last_modified_at ?? null)}
            {conflict.remote?.updated_by_label ? ` · by ${conflict.remote.updated_by_label}` : ""}
          </p>
          {conflict.remote !== null ? (
            <p className={styles.compareMeta}>
              {formatCompactCountSummary(conflict.remote.summary)}
            </p>
          ) : null}

          <p className={styles.diffSectionTitle}>Differences</p>
          {remoteDiff.rows.length > 0 ? (
            <ul className={styles.diffList}>
              {remoteDiff.rows.map((row) => (
                <li key={row.key} className={styles.diffRow}>
                  <span
                    className={row.pill === "only" ? styles.diffPillOnly : styles.diffPillEdited}
                  >
                    {row.pillLabel}
                  </span>
                  <span className={styles.diffItemTitle} title={row.title}>
                    {row.title}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.diffExtra}>
              {conflict.diff?.has_non_entity_changes
                ? "Notes, links, or metadata differ in Cloud."
                : "No item-level differences highlighted on this side."}
            </p>
          )}

          {remoteDiff.remainingCount > 0 ? (
            <p className={styles.diffExtra}>+{remoteDiff.remainingCount} more</p>
          ) : null}
          {remoteDiff.nonEntitySummary !== null ? (
            <p className={styles.diffExtra}>{remoteDiff.nonEntitySummary}</p>
          ) : null}
        </section>
      </div>

      <div>
        <button type="button" className={styles.button} disabled={busy} onClick={onDownloadBoth}>
          <Download size={16} aria-hidden="true" />
          <span>Download Both Copies</span>
        </button>
      </div>

      {conflict.remote_schema_unsupported ? (
        <div className={styles.alertNotice} role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <p className={styles.alertText}>
            Cloud uses a newer version of CasaOps. Reload to update this app before choosing a
            version so nothing is downgraded or lost.
          </p>
          <button
            type="button"
            className={`${styles.button} ${styles.buttonPrimary} ${styles.buttonInline}`}
            disabled={busy}
            onClick={onReloadApp}
          >
            <RefreshCw size={16} aria-hidden="true" />
            <span>Reload App</span>
          </button>
        </div>
      ) : null}

      {conflict.local_exceeds_cloud_limit ? (
        <div className={styles.alertNotice} role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <p className={styles.alertText}>
            This device&apos;s household plan exceeds the cloud sync size limit (900 KB). Use Cloud
            Version or trim local notes before uploading.
          </p>
        </div>
      ) : null}

      <div className={styles.resolutionGrid}>
        <div className={styles.resolutionOption}>
          <button
            type="button"
            className={`${styles.button} ${styles.buttonPrimary}`}
            disabled={useCloudDisabled}
            onClick={onUseCloud}
          >
            Use Cloud Version
          </button>
          <p className={styles.helperText}>
            Saves this device&apos;s version in Data &amp; Sync → Restore Previous Data.
          </p>
        </div>

        <div className={styles.resolutionOption}>
          <button
            type="button"
            className={styles.button}
            disabled={keepLocalDisabled}
            onClick={onKeepLocal}
          >
            Keep This Device
          </button>
          <p className={styles.helperText}>
            Saves the Cloud version in Data &amp; Sync → Restore Previous Data.
          </p>
        </div>
      </div>

      <div className={styles.secondaryFooter}>
        <div className={styles.decideLaterBlock}>
          <button type="button" className={styles.button} disabled={busy} onClick={onDecideLater}>
            Decide Later
          </button>
          <p className={styles.helperText}>Pauses sync; edits stay on this device</p>
        </div>

        <button type="button" className={styles.button} disabled={busy} onClick={onSignOut}>
          <LogOut size={16} aria-hidden="true" />
          <span>Sign Out</span>
        </button>
      </div>
    </>
  );
}

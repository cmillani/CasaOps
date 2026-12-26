import { AlertTriangle, Download, X } from "lucide-react";
import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import { type EntityId, getEntityTitle } from "../../domain";
import type { CasaOpsPayloadSummary } from "../../storage";
import { useCasaOpsApp } from "../state/context";
import { useCasaOpsSync } from "../state/syncContext";
import styles from "./ImpactConfirmDialogs.module.css";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function formatSnapshotSummary(summary: CasaOpsPayloadSummary): string {
  const total =
    summary.spaces +
    summary.gates +
    summary.deliverables +
    summary.tasks +
    summary.bundles +
    summary.contacts;
  const other = total - (summary.tasks + summary.spaces + summary.contacts);
  const taskNoun = summary.tasks === 1 ? "task" : "tasks";
  const spaceNoun = summary.spaces === 1 ? "space" : "spaces";
  const contactNoun = summary.contacts === 1 ? "contact" : "contacts";
  const base = `${summary.tasks} ${taskNoun}, ${summary.spaces} ${spaceNoun}, ${summary.contacts} ${contactNoun}`;
  const breakdown = other > 0 ? `${base}, ${other} other` : base;
  return `${total} ${total === 1 ? "item" : "items"} (${breakdown})`;
}

export function ImpactConfirmDialogs(): React.JSX.Element | null {
  const {
    pendingDialog,
    closePendingDialog,
    graph,
    preImportBackup,
    confirmDeferEntity,
    confirmCancelEntity,
    completeOrUnlock,
    confirmRestorePreImportBackup,
    confirmClearLocalData,
    confirmDiscardUnsaved,
    exportBackupJson,
    downloadUnsavedBackup,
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

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descId = useId();

  const isOpen = pendingDialog !== null;
  const pendingKind = pendingDialog?.kind ?? null;

  // Capture/restore focus and initialize focus inside dialog.
  useEffect(() => {
    void pendingKind;
    setActionError(null);
    if (!isOpen) {
      setIsSubmitting(false);
      return;
    }

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
    const first = focusables?.[0];
    if (first !== undefined) {
      first.focus();
    } else {
      dialogRef.current?.focus();
    }

    return () => {
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (target?.isConnected) {
        target.focus();
      }
    };
  }, [isOpen, pendingKind]);

  // Escape closes the active confirmation dialog (blocked while submitting).
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isSubmitting) {
        event.preventDefault();
        closePendingDialog();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, isSubmitting, closePendingDialog]);

  if (pendingDialog === null) {
    return null;
  }

  const labelFor = (id: EntityId): string => getEntityTitle(graph, id) ?? id;

  const handleTrapTab = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") {
      return;
    }
    const dialogEl = dialogRef.current;
    if (dialogEl === null) {
      return;
    }
    const focusables = Array.from(dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    if (focusables.length === 0) {
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (first === undefined || last === undefined) {
      return;
    }
    if (event.shiftKey) {
      if (document.activeElement === first || !dialogEl.contains(document.activeElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !dialogEl.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  };

  const runConfirm = async (action: () => Promise<unknown>) => {
    setIsSubmitting(true);
    setActionError(null);
    try {
      await action();
    } finally {
      setIsSubmitting(false);
    }
  };

  let heading = "";
  let lead = "";
  let body: React.ReactNode = null;
  let actions: React.ReactNode = null;

  switch (pendingDialog.kind) {
    case "defer": {
      const title = labelFor(pendingDialog.entityId);
      const { impact } = pendingDialog;
      heading = `Pause "${title}"?`;
      lead = "Pausing this item affects active work downstream:";
      body = (
        <>
          {impact.blocked_active_dependents.length > 0 && (
            <div className={styles.section}>
              <h3 className={styles.sectionHeading}>Active dependents that will become blocked</h3>
              <ul className={styles.itemList}>
                {impact.blocked_active_dependents.map((item) => (
                  <li key={item.dependent_id}>{labelFor(item.dependent_id)}</li>
                ))}
              </ul>
            </div>
          )}
          {impact.stalled_active_deliverable_ids.length > 0 && (
            <div className={styles.section}>
              <h3 className={styles.sectionHeading}>Active deliverables that will stall</h3>
              <ul className={styles.itemList}>
                {impact.stalled_active_deliverable_ids.map((id) => (
                  <li key={id}>{labelFor(id)}</li>
                ))}
              </ul>
            </div>
          )}
          {impact.stalled_active_parent_task_ids.length > 0 && (
            <div className={styles.section}>
              <h3 className={styles.sectionHeading}>Active parent tasks that will stall</h3>
              <ul className={styles.itemList}>
                {impact.stalled_active_parent_task_ids.map((id) => (
                  <li key={id}>{labelFor(id)}</li>
                ))}
              </ul>
            </div>
          )}
          {impact.undelegated_locked_gate_ids.length > 0 && (
            <div className={styles.section}>
              <h3 className={styles.sectionHeading}>
                Locked gates that will lose active delegation
              </h3>
              <ul className={styles.itemList}>
                {impact.undelegated_locked_gate_ids.map((id) => (
                  <li key={id}>{labelFor(id)}</li>
                ))}
              </ul>
            </div>
          )}
          {impact.newly_effectively_deferred_task_ids.length > 0 && (
            <div className={styles.sectionMuted}>
              <h3 className={styles.sectionHeading}>
                Subtasks or delivery steps that will also pause
              </h3>
              <ul className={styles.itemList}>
                {impact.newly_effectively_deferred_task_ids.map((id) => (
                  <li key={id}>{labelFor(id)}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      );
      actions = (
        <>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={isSubmitting}
            onClick={closePendingDialog}
          >
            Keep Active
          </button>
          <button
            type="button"
            className={styles.dangerButton}
            disabled={isSubmitting}
            onClick={() => {
              void runConfirm(() => confirmDeferEntity(pendingDialog.entityId));
            }}
          >
            Defer Anyway
          </button>
        </>
      );
      break;
    }

    case "cancel": {
      const title = labelFor(pendingDialog.entityId);
      const { impact } = pendingDialog;
      heading = `Cancel "${title}"?`;
      lead = "Other items depend on this item. Review how canceling it changes their status:";
      body = (
        <>
          {impact.direct_dependents_becoming_unblocked_ids.length > 0 && (
            <div className={styles.section}>
              <h3 className={styles.sectionHeading}>Becomes unblocked now</h3>
              <ul className={styles.itemList}>
                {impact.direct_dependents_becoming_unblocked_ids.map((id) => (
                  <li key={id}>{labelFor(id)}</li>
                ))}
              </ul>
            </div>
          )}
          {impact.direct_dependents_remaining_blocked_ids.length > 0 && (
            <div className={styles.section}>
              <h3 className={styles.sectionHeading}>Still blocked by other open prerequisites</h3>
              <ul className={styles.itemList}>
                {impact.direct_dependents_remaining_blocked_ids.map((id) => (
                  <li key={id}>{labelFor(id)}</li>
                ))}
              </ul>
            </div>
          )}
          {impact.deferred_direct_dependent_ids.length > 0 && (
            <div className={styles.sectionMuted}>
              <h3 className={styles.sectionHeading}>Paused (deferred) direct dependents</h3>
              <ul className={styles.itemList}>
                {impact.deferred_direct_dependent_ids.map((id) => (
                  <li key={id}>{labelFor(id)}</li>
                ))}
              </ul>
              <p className={styles.mutedNote}>
                Their prerequisite review banner will appear if they are opened or resumed.
              </p>
            </div>
          )}
          {impact.transitive_downstream_count > 0 && (
            <p className={styles.mutedNote}>
              Affects {impact.transitive_downstream_count} total downstream{" "}
              {impact.transitive_downstream_count === 1 ? "item" : "items"} — direct dependents will
              receive a review alert.
            </p>
          )}
        </>
      );
      actions = (
        <>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={isSubmitting}
            onClick={closePendingDialog}
          >
            Keep Active
          </button>
          <button
            type="button"
            className={styles.dangerButton}
            disabled={isSubmitting}
            onClick={() => {
              void runConfirm(() => confirmCancelEntity(pendingDialog.entityId));
            }}
          >
            Cancel Item
          </button>
        </>
      );
      break;
    }

    case "empty_deliverable_done": {
      const title = labelFor(pendingDialog.entityId);
      heading = `Mark "${title}" done?`;
      lead =
        "This deliverable has no completed delivery steps (DIY, Purchase, or Vendor) recorded yet. Confirm if the outcome is already finished.";
      actions = (
        <>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={isSubmitting}
            onClick={closePendingDialog}
          >
            Keep Open
          </button>
          <button
            type="button"
            className={styles.primaryButton}
            disabled={isSubmitting}
            onClick={() => {
              void runConfirm(async () => {
                await completeOrUnlock(pendingDialog.entityId, {
                  skipEmptyDeliverableConfirm: true,
                });
                closePendingDialog();
              });
            }}
          >
            Mark Done Anyway
          </button>
        </>
      );
      break;
    }

    case "rollback": {
      const count = pendingDialog.unexportedChangeCount;
      heading = "Restore previous data?";
      lead =
        count > 0
          ? `Restoring your previous household snapshot will overwrite ${count} newer ${count === 1 ? "change" : "changes"} on this device.`
          : "Restoring your previous household snapshot will replace the current data on this device.";
      body = (
        <>
          {preImportBackup !== null ? (
            <div className={styles.sectionMuted}>
              <h3 className={styles.sectionHeading}>Previous household snapshot</h3>
              <p className={styles.mutedNote}>
                Saved {preImportBackup.saved_at.slice(0, 10)}
                {preImportBackup.summary !== null
                  ? ` · ${formatSnapshotSummary(preImportBackup.summary)}`
                  : ""}
              </p>
            </div>
          ) : null}
          {isSyncActive ? (
            <div className={styles.section}>
              <h3 className={styles.sectionHeading}>Cloud Sync active</h3>
              <p className={styles.mutedNote}>
                Restoring and syncing replaces your household plan on this device and all synced
                devices.
              </p>
            </div>
          ) : null}
        </>
      );
      actions = (
        <>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={isSubmitting}
            onClick={() => {
              void exportBackupJson();
            }}
          >
            <Download size={16} aria-hidden="true" />
            <span>Save Backup File (JSON)</span>
          </button>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={isSubmitting}
            onClick={closePendingDialog}
          >
            Cancel
          </button>
          {isSyncActive ? (
            <>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={isSubmitting}
                onClick={() => {
                  void runConfirm(async () => {
                    const disconnected = await disconnectSyncForLocalAction();
                    if (!disconnected) {
                      setActionError(
                        "Could not disconnect Cloud Sync before restoring. Try again or sign out first.",
                      );
                      return;
                    }
                    await confirmRestorePreImportBackup();
                  });
                }}
              >
                Disconnect Sync &amp; Restore Locally
              </button>
              <button
                type="button"
                className={styles.dangerButton}
                disabled={isSubmitting}
                onClick={() => {
                  void runConfirm(async () => {
                    const restored = await confirmRestorePreImportBackup();
                    if (restored) {
                      if (sync.conflict !== null) {
                        void reopenSyncConflict();
                      } else {
                        void syncNow();
                      }
                    }
                  });
                }}
              >
                Restore &amp; Sync to All Devices
              </button>
            </>
          ) : (
            <button
              type="button"
              className={styles.dangerButton}
              disabled={isSubmitting}
              onClick={() => {
                void runConfirm(() => confirmRestorePreImportBackup());
              }}
            >
              Restore Previous Data
            </button>
          )}
        </>
      );
      break;
    }

    case "clear_all": {
      const handleConfirmClear = async () => {
        if (isSignedIn) {
          const disconnected = await disconnectSyncForLocalAction();
          if (!disconnected) {
            setActionError(
              "Could not disconnect Cloud Sync before clearing local data. Try again or sign out first.",
            );
            return;
          }
        }
        await confirmClearLocalData();
      };

      if (isSignedIn) {
        body = (
          <div className={styles.section}>
            <h3 className={styles.sectionHeading}>Cloud Sync will disconnect first</h3>
            <p className={styles.mutedNote}>
              Your Cloud household data stays safe, but any offline edits not yet synced from this
              device will be permanently lost.
            </p>
          </div>
        );
      }

      if (pendingDialog.isUnmodifiedDemo) {
        heading = "Clear sample household data?";
        lead = "This removes the built-in sample demo items so you can start with an empty plan.";
        actions = (
          <>
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={isSubmitting}
              onClick={closePendingDialog}
            >
              Cancel
            </button>
            <button
              type="button"
              className={styles.dangerButton}
              disabled={isSubmitting}
              onClick={() => {
                void runConfirm(handleConfirmClear);
              }}
            >
              {isSignedIn ? "Disconnect & Clear Local Data" : "Clear Sample Data"}
            </button>
          </>
        );
      } else {
        const count = pendingDialog.unexportedChangeCount;
        heading = "Clear all local data?";
        lead =
          count > 0
            ? `You have ${count} unbacked-up ${count === 1 ? "change" : "changes"}. Clearing removes everything stored on this device.`
            : "This permanently removes all items stored on this device.";
        actions = (
          <>
            {count > 0 && (
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={isSubmitting}
                onClick={() => {
                  void exportBackupJson();
                }}
              >
                <Download size={16} aria-hidden="true" />
                <span>Save Backup File (JSON)</span>
              </button>
            )}
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={isSubmitting}
              onClick={closePendingDialog}
            >
              Cancel
            </button>
            <button
              type="button"
              className={styles.dangerButton}
              disabled={isSubmitting}
              onClick={() => {
                void runConfirm(handleConfirmClear);
              }}
            >
              {isSignedIn ? "Disconnect & Clear Local Data" : "Clear All Data"}
            </button>
          </>
        );
      }
      break;
    }

    case "discard_unsaved": {
      heading = "Discard unsaved changes?";
      lead =
        "Reloading from storage will permanently discard your unsaved edits. Download a backup first if you want to keep them.";
      actions = (
        <>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={isSubmitting}
            onClick={() => {
              downloadUnsavedBackup();
            }}
          >
            <Download size={16} aria-hidden="true" />
            <span>Download Unsaved Backup</span>
          </button>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={isSubmitting}
            onClick={closePendingDialog}
          >
            Keep Editing
          </button>
          <button
            type="button"
            className={styles.dangerButton}
            disabled={isSubmitting}
            onClick={() => {
              void runConfirm(() => confirmDiscardUnsaved());
            }}
          >
            Discard & Reload
          </button>
        </>
      );
      break;
    }
  }

  return (
    <div className={styles.backdrop}>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Dismiss overlay"
        className={styles.backdropButton}
        onClick={() => {
          if (!isSubmitting) {
            closePendingDialog();
          }
        }}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        className={styles.dialog}
        onKeyDown={handleTrapTab}
      >
        <div className={styles.header}>
          <div className={styles.titleRow}>
            <AlertTriangle size={20} className={styles.titleIcon} aria-hidden="true" />
            <h2 id={titleId} className={styles.title}>
              {heading}
            </h2>
          </div>
          <button
            type="button"
            className={styles.closeButton}
            aria-label="Close dialog"
            disabled={isSubmitting}
            onClick={() => {
              if (!isSubmitting) {
                closePendingDialog();
              }
            }}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <p id={descId} className={styles.lead}>
          {lead}
        </p>

        {actionError !== null ? (
          <p className={styles.errorNotice} role="alert">
            {actionError}
          </p>
        ) : null}

        {body}

        <div className={styles.actions}>{actions}</div>
      </div>
    </div>
  );
}

import { AlertTriangle, Download, X } from "lucide-react";
import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import { type EntityId, getEntityTitle } from "../../domain";
import { useCasaOpsApp } from "../state/context";
import { useCasaOpsSync } from "../state/syncContext";
import styles from "./ImpactConfirmDialogs.module.css";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function ImpactConfirmDialogs(): React.JSX.Element | null {
  const {
    pendingDialog,
    closePendingDialog,
    graph,
    confirmDeferEntity,
    confirmCancelEntity,
    completeOrUnlock,
    confirmRestorePreImportBackup,
    confirmClearLocalData,
    confirmDiscardUnsaved,
    exportBackupJson,
    downloadUnsavedBackup,
  } = useCasaOpsApp();
  const { isConnected, isSignedIn, syncNow, disconnectSyncForLocalAction } = useCasaOpsSync();

  const [isSubmitting, setIsSubmitting] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descId = useId();

  const isOpen = pendingDialog !== null;

  // Capture/restore focus and initialize focus inside dialog.
  useEffect(() => {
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
  }, [isOpen]);

  // Escape closes the active confirmation dialog.
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closePendingDialog();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, closePendingDialog]);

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
          ? `Restoring your pre-import snapshot will overwrite ${count} newer ${count === 1 ? "change" : "changes"} made since the import.`
          : "Restoring your previous snapshot will replace the current data on this device.";
      if (isConnected) {
        body = (
          <div className={styles.section}>
            <h3 className={styles.sectionHeading}>Cloud Sync active</h3>
            <p className={styles.mutedNote}>
              This replaces your household plan on all synced devices.
            </p>
          </div>
        );
      }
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
          {isConnected ? (
            <>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={isSubmitting}
                onClick={() => {
                  void runConfirm(async () => {
                    const disconnected = await disconnectSyncForLocalAction();
                    if (disconnected) {
                      await confirmRestorePreImportBackup();
                    }
                  });
                }}
              >
                Disconnect Sync &amp; Keep Local Only
              </button>
              <button
                type="button"
                className={styles.dangerButton}
                disabled={isSubmitting}
                onClick={() => {
                  void runConfirm(async () => {
                    const restored = await confirmRestorePreImportBackup();
                    if (restored) {
                      void syncNow();
                    }
                  });
                }}
              >
                Sync to All Devices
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
              Clear Sample Data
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
              Clear All Data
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
        onClick={closePendingDialog}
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
            onClick={closePendingDialog}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <p id={descId} className={styles.lead}>
          {lead}
        </p>

        {body}

        <div className={styles.actions}>{actions}</div>
      </div>
    </div>
  );
}

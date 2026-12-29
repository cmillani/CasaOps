import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Download,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import type React from "react";
import { useId, useState } from "react";
import { ProgressSpinner } from "../components/ProgressIndicator";
import { useCasaOpsApp } from "../state/context";
import styles from "./StorageRecoveryView.module.css";

export function StorageRecoveryView(): React.JSX.Element | null {
  const {
    bootStatus,
    bootError,
    exportRawRecoveryJson,
    openImportModal,
    confirmClearLocalData,
    reloadFromStorage,
  } = useCasaOpsApp();

  const [confirmFreshOpen, setConfirmFreshOpen] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);
  const diagId = useId();

  if (
    bootStatus !== "recovery_corrupt" &&
    bootStatus !== "recovery_unsupported" &&
    bootStatus !== "recovery_migration_failed" &&
    bootStatus !== "recovery_upgrade_blocked" &&
    bootStatus !== "recovery_timeout"
  ) {
    return null;
  }

  const handleReload = () => {
    window.location.reload();
  };

  const handleRetry = async () => {
    if (isRetrying) {
      return;
    }
    setIsRetrying(true);
    try {
      await reloadFromStorage();
    } finally {
      setIsRetrying(false);
    }
  };

  if (bootStatus === "recovery_corrupt") {
    return (
      <main className={styles.wrapper} aria-label="Storage recovery">
        <section className={styles.card} aria-busy={isRetrying}>
          <div className={styles.header}>
            <span className={styles.iconBadge} aria-hidden="true">
              <AlertTriangle size={22} />
            </span>
            <h1 className={styles.title}>Local Storage Recovery</h1>
          </div>
          <p className={styles.description}>
            Stored household data on this device could not be validated. CasaOps kept your existing
            local storage intact so you can recover or replace it safely.
          </p>
          <div className={styles.actions}>
            <button
              type="button"
              className={`${styles.button} ${styles.primaryButton}`}
              disabled={isRetrying}
              onClick={() => {
                void exportRawRecoveryJson();
              }}
            >
              <Download size={16} aria-hidden="true" />
              <span>Download Raw Recovery File</span>
            </button>
            <button
              type="button"
              className={styles.button}
              disabled={isRetrying}
              onClick={openImportModal}
            >
              <Upload size={16} aria-hidden="true" />
              <span>Import Valid JSON Backup</span>
            </button>
            {!confirmFreshOpen ? (
              <button
                type="button"
                className={`${styles.button} ${styles.dangerButton}`}
                disabled={isRetrying}
                onClick={() => setConfirmFreshOpen(true)}
              >
                <Trash2 size={16} aria-hidden="true" />
                <span>Start Fresh</span>
              </button>
            ) : (
              <div className={styles.confirmBox} role="alert">
                <p className={styles.description}>
                  This permanently clears the unreadable data in this browser. Download a raw
                  recovery file first if you want to keep a copy.
                </p>
                <div className={styles.confirmRow}>
                  <button
                    type="button"
                    className={styles.button}
                    disabled={isRetrying}
                    onClick={() => setConfirmFreshOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className={`${styles.button} ${styles.dangerButton}`}
                    disabled={isRetrying}
                    onClick={() => {
                      void confirmClearLocalData();
                    }}
                  >
                    Confirm Start Fresh
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      </main>
    );
  }

  if (bootStatus === "recovery_unsupported") {
    const versionDetail =
      bootError?.found_version !== undefined && bootError?.supported_version !== undefined
        ? ` Found data format v${bootError.found_version}, while this tab supports up to v${bootError.supported_version}.`
        : "";

    return (
      <main className={styles.wrapper} aria-label="Storage recovery">
        <section className={styles.card} aria-busy={isRetrying}>
          <div className={styles.header}>
            <span className={styles.iconBadge} aria-hidden="true">
              <AlertTriangle size={22} />
            </span>
            <h1 className={styles.title}>Newer Data Version Detected</h1>
          </div>
          <p className={styles.description}>
            Local data on this device was written by a newer version of CasaOps.{versionDetail}{" "}
            Destructive writes are blocked to keep your household data safe. Reload to load the
            latest app version.
          </p>
          <div className={styles.actions}>
            <button
              type="button"
              className={`${styles.button} ${styles.primaryButton}`}
              disabled={isRetrying}
              onClick={handleReload}
            >
              <RefreshCw size={16} aria-hidden="true" />
              <span>Reload App</span>
            </button>
            <button
              type="button"
              className={styles.button}
              disabled={isRetrying}
              onClick={() => {
                void exportRawRecoveryJson();
              }}
            >
              <Download size={16} aria-hidden="true" />
              <span>Download Raw Recovery File</span>
            </button>
          </div>
        </section>
      </main>
    );
  }

  if (bootStatus === "recovery_migration_failed") {
    return (
      <main className={styles.wrapper} aria-label="Storage recovery">
        <section className={styles.card} aria-busy={isRetrying}>
          <div className={styles.header}>
            <span className={styles.iconBadge} aria-hidden="true">
              <AlertTriangle size={22} />
            </span>
            <h1 className={styles.title}>Upgrade Error</h1>
          </div>
          <p className={styles.description}>
            CasaOps could not automatically upgrade your stored household data to the current
            format. Your stored data has not been erased.
          </p>
          <button
            type="button"
            className={styles.detailsToggle}
            aria-expanded={diagOpen}
            aria-controls={diagId}
            onClick={() => setDiagOpen((prev) => !prev)}
          >
            <span>Diagnostic details</span>
            {diagOpen ? (
              <ChevronUp size={14} aria-hidden="true" />
            ) : (
              <ChevronDown size={14} aria-hidden="true" />
            )}
          </button>
          {diagOpen ? (
            <pre id={diagId} className={styles.diagnosticBox}>
              {bootError !== null ? `${bootError.code}: ${bootError.message}` : "Unknown error"}
            </pre>
          ) : null}
          <div className={styles.actions}>
            <button
              type="button"
              className={`${styles.button} ${styles.primaryButton}`}
              disabled={isRetrying}
              onClick={() => {
                void exportRawRecoveryJson();
              }}
            >
              <Download size={16} aria-hidden="true" />
              <span>Download Raw Recovery File</span>
            </button>
            <button
              type="button"
              className={styles.button}
              disabled={isRetrying}
              onClick={openImportModal}
            >
              <Upload size={16} aria-hidden="true" />
              <span>Import Valid JSON Backup</span>
            </button>
          </div>
        </section>
      </main>
    );
  }

  if (bootStatus === "recovery_timeout") {
    return (
      <main className={styles.wrapper} aria-label="Storage recovery">
        <section className={styles.card} aria-busy={isRetrying}>
          <div className={styles.header}>
            <span className={styles.iconBadge} aria-hidden="true">
              <AlertTriangle size={22} />
            </span>
            <h1 className={styles.title}>Local Storage Not Responding</h1>
          </div>
          <p className={styles.description}>
            CasaOps could not reach local browser storage in time. On mobile, this usually happens
            when other CasaOps tabs or a paused browser session are holding the local database. Your
            saved data has not been erased — close any other CasaOps tabs, then tap Retry.
          </p>
          <button
            type="button"
            className={styles.detailsToggle}
            aria-expanded={diagOpen}
            aria-controls={diagId}
            onClick={() => setDiagOpen((prev) => !prev)}
          >
            <span>Diagnostic details</span>
            {diagOpen ? (
              <ChevronUp size={14} aria-hidden="true" />
            ) : (
              <ChevronDown size={14} aria-hidden="true" />
            )}
          </button>
          {diagOpen ? (
            <pre id={diagId} className={styles.diagnosticBox}>
              {bootError !== null ? `${bootError.code}: ${bootError.message}` : "Unknown error"}
            </pre>
          ) : null}
          <div className={styles.actions}>
            <button
              type="button"
              className={`${styles.button} ${styles.primaryButton}`}
              disabled={isRetrying}
              onClick={() => {
                void handleRetry();
              }}
            >
              {isRetrying ? (
                <ProgressSpinner size="sm" />
              ) : (
                <RefreshCw size={16} aria-hidden="true" />
              )}
              <span>{isRetrying ? "Retrying…" : "Retry"}</span>
            </button>
            <button
              type="button"
              className={styles.button}
              disabled={isRetrying}
              onClick={handleReload}
            >
              <RefreshCw size={16} aria-hidden="true" />
              <span>Reload Page</span>
            </button>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className={styles.wrapper} aria-label="Storage recovery">
      <section className={styles.card} aria-busy={isRetrying}>
        <div className={styles.header}>
          <span className={styles.iconBadge} aria-hidden="true">
            <AlertTriangle size={22} />
          </span>
          <h1 className={styles.title}>Another Tab Needs Reload</h1>
        </div>
        <p className={styles.description}>
          Another open CasaOps tab is holding an older or newer local database version. Close or
          reload other CasaOps tabs, then retry or reload this page.
        </p>
        <div className={styles.actions}>
          <button
            type="button"
            className={`${styles.button} ${styles.primaryButton}`}
            disabled={isRetrying}
            onClick={() => {
              void handleRetry();
            }}
          >
            {isRetrying ? (
              <ProgressSpinner size="sm" />
            ) : (
              <RefreshCw size={16} aria-hidden="true" />
            )}
            <span>{isRetrying ? "Retrying…" : "Retry"}</span>
          </button>
          <button
            type="button"
            className={styles.button}
            disabled={isRetrying}
            onClick={handleReload}
          >
            <RefreshCw size={16} aria-hidden="true" />
            <span>Reload Page</span>
          </button>
        </div>
      </section>
    </main>
  );
}

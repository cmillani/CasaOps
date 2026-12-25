import { SCHEMA_VERSION } from "../domain";
import styles from "./App.module.css";
import { PwaUpdateBanner } from "./components/PwaUpdateBanner";
import { usePwaUpdate } from "./pwa/usePwaUpdate";

export function App() {
  const { needRefresh, offlineReady, applyUpdate, dismiss } = usePwaUpdate();

  return (
    <main className={styles.shell}>
      <section className={styles.card} aria-labelledby="casaops-title">
        <span className={styles.badge}>Offline-First PWA Baseline</span>
        <h1 id="casaops-title" className={styles.title}>
          CasaOps
        </h1>
        <p className={styles.subtitle}>
          Zero-backend personal home-operations, renovation, and purchasing tracker.
        </p>

        <dl className={styles.metaList}>
          <div className={styles.metaItem}>
            <dt>Snapshot Schema</dt>
            <dd>v{SCHEMA_VERSION}</dd>
          </div>
          <div className={styles.metaItem}>
            <dt>Persistence</dt>
            <dd>Local Browser (Phase 1)</dd>
          </div>
        </dl>
      </section>

      <PwaUpdateBanner
        needRefresh={needRefresh}
        offlineReady={offlineReady}
        onApplyUpdate={applyUpdate}
        onDismiss={dismiss}
      />
    </main>
  );
}

import { CloudCheck } from "lucide-react";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { useCasaOpsSync } from "../state/syncContext";
import styles from "./SyncToast.module.css";

export interface SyncToastProps {
  readonly durationMs?: number;
}

const DEFAULT_TOAST_DURATION_MS = 3000;

export function SyncToast(props?: SyncToastProps): React.JSX.Element | null {
  const durationMs = props?.durationMs ?? DEFAULT_TOAST_DURATION_MS;
  const { sync } = useCasaOpsSync();
  const seq = sync.queued_sync_completed_seq;
  const prevSeqRef = useRef<number>(seq);
  const timerRef = useRef<number | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (seq > prevSeqRef.current) {
      prevSeqRef.current = seq;
      setVisible(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setVisible(false);
      }, durationMs);
    } else if (seq < prevSeqRef.current) {
      prevSeqRef.current = seq;
    }
  }, [seq, durationMs]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  if (!visible) {
    return null;
  }

  return (
    <div className={styles.toastContainer} role="status" aria-live="polite" aria-atomic="true">
      <div className={styles.toast}>
        <CloudCheck size={16} aria-hidden="true" className={styles.icon} />
        <span className={styles.message} title="Offline changes synced">
          Offline changes synced
        </span>
      </div>
    </div>
  );
}

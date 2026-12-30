import type React from "react";
import { useId } from "react";
import styles from "./BlueprintEditOverlay.module.css";

export interface BlueprintEditVertexBarProps {
  readonly vertexIndex: number;
  readonly vertexCount: number;
  readonly canRemove: boolean;
  readonly onNudge: (dxPx: number, dyPx: number) => void;
  readonly onRemoveVertex: () => void;
  readonly onDone: () => void;
}

export function BlueprintEditVertexBar({
  vertexIndex,
  vertexCount,
  canRemove,
  onNudge,
  onRemoveVertex,
  onDone,
}: BlueprintEditVertexBarProps): React.JSX.Element {
  const removeHintId = useId();
  const disabledReason =
    vertexCount <= 3 ? "Min 3 corners required" : "Removal would invalidate shape";

  return (
    <fieldset
      className={styles.vertexBar}
      aria-label="Selected corner precision controls"
      data-testid="blueprint-vertex-bar"
    >
      <span className={styles.vertexBarLabel}>
        Corner {vertexIndex + 1} of {vertexCount}
      </span>
      <div className={styles.nudgeGroup}>
        <button
          type="button"
          className={styles.nudgeBtn}
          aria-label="Nudge corner left"
          onClick={() => onNudge(-2, 0)}
        >
          ←
        </button>
        <button
          type="button"
          className={styles.nudgeBtn}
          aria-label="Nudge corner up"
          onClick={() => onNudge(0, -2)}
        >
          ↑
        </button>
        <button
          type="button"
          className={styles.nudgeBtn}
          aria-label="Nudge corner down"
          onClick={() => onNudge(0, 2)}
        >
          ↓
        </button>
        <button
          type="button"
          className={styles.nudgeBtn}
          aria-label="Nudge corner right"
          onClick={() => onNudge(2, 0)}
        >
          →
        </button>
      </div>
      <button
        type="button"
        className={styles.dangerBtn}
        disabled={!canRemove}
        title={!canRemove ? disabledReason : undefined}
        aria-describedby={!canRemove ? removeHintId : undefined}
        onClick={onRemoveVertex}
      >
        Remove point
      </button>
      {!canRemove && (
        <span id={removeHintId} className={styles.vertexDisabledNote}>
          {disabledReason}
        </span>
      )}
      <button type="button" className={styles.secondaryBtn} onClick={onDone}>
        Done
      </button>
    </fieldset>
  );
}

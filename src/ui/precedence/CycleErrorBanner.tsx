import { AlertTriangle } from "lucide-react";
import type React from "react";
import type { CasaOpsGraph, CycleDiagnostic, EntityId } from "../../domain";
import { formatCycleDiagnostic } from "./cycleFormatting";
import styles from "./PrecedencePicker.module.css";

export interface CycleErrorBannerProps {
  readonly cycle: CycleDiagnostic;
  readonly graph: CasaOpsGraph;
  readonly labelOverrides?: Readonly<Record<EntityId, string>>;
  readonly compact?: boolean;
}

export function CycleErrorBanner({
  cycle,
  graph,
  labelOverrides,
  compact = false,
}: CycleErrorBannerProps): React.JSX.Element {
  const formatted = formatCycleDiagnostic(cycle, { graph, labelOverrides });

  return (
    <div
      role="alert"
      className={`${styles.cycleBanner} ${compact ? styles.cycleBannerCompact : ""}`}
    >
      <div className={styles.cycleHeader}>
        <AlertTriangle size={16} aria-hidden="true" className={styles.cycleHeaderIcon} />
        <span>{formatted.headline}</span>
      </div>
      {formatted.steps.length > 0 && (
        <ol className={styles.cycleSteps}>
          {formatted.steps.map((step, index) => (
            <li
              key={`${index}-${step.fromLabel}-${step.connectorPhrase}-${step.toLabel}`}
              className={styles.cycleStepItem}
            >
              <strong className={styles.cycleStepEntity}>{step.fromLabel}</strong>{" "}
              <span className={styles.cycleStepArrow} aria-hidden="true">
                →
              </span>{" "}
              <em className={styles.cycleStepRelation}>{step.connectorPhrase}</em>{" "}
              <span className={styles.cycleStepArrow} aria-hidden="true">
                →
              </span>{" "}
              <strong className={styles.cycleStepEntity}>{step.toLabel}</strong>
            </li>
          ))}
        </ol>
      )}
      <p className={styles.cycleTip}>{formatted.tip}</p>
    </div>
  );
}

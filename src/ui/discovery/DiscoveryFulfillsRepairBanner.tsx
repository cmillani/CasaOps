import type React from "react";
import { useMemo, useState } from "react";
import { type CycleDiagnostic, type EntityId, getOwnRecordValue } from "../../domain";
import { CycleErrorBanner } from "../precedence/CycleErrorBanner";
import { useCasaOpsApp } from "../state/context";
import styles from "./DiscoveryExpansionDrawer.module.css";
import { getDiscoveryFulfillsTargets } from "./discoveryExpansionLogic";

export interface DiscoveryFulfillsRepairBannerProps {
  readonly discoveryId: EntityId;
  readonly presentation: "detail" | "drawer";
  readonly onConverted?: (deliverableTitle: string) => void;
  readonly onUnlinked?: (deliverableTitle: string) => void;
}

interface ActionErrorState {
  readonly deliverableId: EntityId;
  readonly message: string;
  readonly cycle?: CycleDiagnostic;
}

export function DiscoveryFulfillsRepairBanner({
  discoveryId,
  presentation,
  onConverted,
  onUnlinked,
}: DiscoveryFulfillsRepairBannerProps): React.JSX.Element | null {
  const { graph, switchDiscoveryFulfillsToPrerequisite, unlinkDiscoveryFulfills } = useCasaOpsApp();
  const [busyDeliverableId, setBusyDeliverableId] = useState<EntityId | null>(null);
  const [actionError, setActionError] = useState<ActionErrorState | null>(null);

  const discoveryTask = getOwnRecordValue(graph.tasks, discoveryId);

  const targets = useMemo(() => {
    if (
      discoveryTask === undefined ||
      discoveryTask.execution_type !== "discovery" ||
      discoveryTask.status === "canceled"
    ) {
      return [];
    }
    return getDiscoveryFulfillsTargets(graph, discoveryId);
  }, [discoveryTask, graph, discoveryId]);

  if (discoveryTask === undefined || targets.length === 0) {
    return null;
  }

  const suppressRefinementBar = presentation === "drawer";

  const handleSwitchToPrerequisite = async (
    deliverableId: EntityId,
    deliverableTitle: string,
  ): Promise<void> => {
    setBusyDeliverableId(deliverableId);
    setActionError(null);
    const result = await switchDiscoveryFulfillsToPrerequisite(discoveryId, deliverableId, {
      suppressRefinementBar,
    });
    setBusyDeliverableId(null);

    if (result.ok) {
      onConverted?.(deliverableTitle);
      return;
    }

    setActionError({
      deliverableId,
      message: result.message,
      cycle: result.domainError?.code === "G_PREC_CYCLE" ? result.domainError.cycle : undefined,
    });
  };

  const handleUnlink = async (deliverableId: EntityId, deliverableTitle: string): Promise<void> => {
    setBusyDeliverableId(deliverableId);
    setActionError(null);
    const result = await unlinkDiscoveryFulfills(discoveryId, deliverableId, {
      suppressRefinementBar,
    });
    setBusyDeliverableId(null);

    if (result.ok) {
      onUnlinked?.(deliverableTitle);
      return;
    }

    setActionError({
      deliverableId,
      message: result.message,
    });
  };

  return (
    <section className={styles.repairBanner} aria-label="Discovery prerequisite link suggestion">
      {targets.map((target) => {
        const isCycleBlocked = !target.conversionCheck.allowed;
        const isBusy = busyDeliverableId === target.deliverableId;
        const inlineError =
          actionError?.deliverableId === target.deliverableId ? actionError : null;

        return (
          <div key={target.deliverableId} className={styles.repairItem}>
            <p className={styles.repairText}>
              {`"${discoveryTask.title}" is currently linked as a delivery step for "${target.deliverableTitle}" instead of a prerequisite. Switching to a prerequisite link lets research finish independently and allows newly added tasks or deliverables to hold "${target.deliverableTitle}" cleanly.`}
            </p>

            <div className={styles.repairActions}>
              <button
                type="button"
                className={styles.primaryButton}
                disabled={isCycleBlocked || isBusy}
                onClick={() =>
                  void handleSwitchToPrerequisite(target.deliverableId, target.deliverableTitle)
                }
              >
                Switch to Prerequisite Link
              </button>

              {isCycleBlocked ? (
                <button
                  type="button"
                  className={styles.secondaryButton}
                  disabled={isBusy}
                  onClick={() => void handleUnlink(target.deliverableId, target.deliverableTitle)}
                >
                  Unlink from {target.deliverableTitle}
                </button>
              ) : null}
            </div>

            {isCycleBlocked && !target.conversionCheck.allowed ? (
              target.conversionCheck.cycle !== undefined ? (
                <CycleErrorBanner cycle={target.conversionCheck.cycle} graph={graph} compact />
              ) : (
                <p role="alert" className={styles.fieldErrorText}>
                  {target.conversionCheck.message}
                </p>
              )
            ) : null}

            {inlineError !== null ? (
              inlineError.cycle !== undefined ? (
                <CycleErrorBanner cycle={inlineError.cycle} graph={graph} compact />
              ) : (
                <p role="alert" className={styles.fieldErrorText}>
                  {inlineError.message}
                </p>
              )
            ) : null}
          </div>
        );
      })}
    </section>
  );
}

import { Repeat } from "lucide-react";
import type React from "react";
import styles from "./BlueprintRegionMaintenanceBadge.module.css";

export interface BlueprintRegionMaintenanceBadgeProps {
  readonly recurringDueCount: number;
  readonly recurringOverdueCount: number;
}

export function BlueprintRegionMaintenanceBadge({
  recurringDueCount,
  recurringOverdueCount,
}: BlueprintRegionMaintenanceBadgeProps): React.JSX.Element | null {
  if (recurringDueCount <= 0) {
    return null;
  }

  const isOverdue = recurringOverdueCount > 0;
  const label = isOverdue
    ? `${recurringOverdueCount} maintenance overdue`
    : `${recurringDueCount} maintenance due`;

  return (
    <span
      className={`${styles.badge} ${isOverdue ? styles.badgeOverdue : styles.badgeDue}`}
      data-maintenance-tone={isOverdue ? "overdue" : "due"}
      title={label}
    >
      <Repeat size={12} aria-hidden="true" />
      <span className={styles.badgeText}>{label}</span>
    </span>
  );
}

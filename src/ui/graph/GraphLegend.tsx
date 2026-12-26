import type React from "react";
import styles from "./GraphCanvas.module.css";

export interface GraphLegendProps {
  readonly isOpen: boolean;
  readonly onToggle: () => void;
}

interface EdgeLegendItem {
  readonly key: string;
  readonly label: string;
  readonly description: string;
  readonly stroke: string;
  readonly dashArray?: string;
  readonly marker: "filled" | "hollow" | "chevron" | "diamond";
}

const EDGE_LEGEND_ITEMS: readonly EdgeLegendItem[] = [
  {
    key: "depends_on",
    label: "Blocks",
    description: "must finish before",
    stroke: "var(--color-graph-edge-depends, #334155)",
    marker: "filled",
  },
  {
    key: "fulfills",
    label: "Delivers",
    description: "execution step for outcome",
    stroke: "var(--color-graph-edge-fulfills, #0f766e)",
    dashArray: "6 4",
    marker: "hollow",
  },
  {
    key: "advances",
    label: "Pushes Gate",
    description: "moves gate forward; stays unblocked",
    stroke: "var(--color-graph-edge-advances, #0369a1)",
    dashArray: "2 4",
    marker: "chevron",
  },
  {
    key: "parent_of",
    label: "Part of",
    description: "subtask or sub-gate rollup",
    stroke: "var(--color-graph-edge-parent, #6d28d9)",
    marker: "diamond",
  },
];

interface NodeLegendItem {
  readonly key: string;
  readonly label: string;
  readonly bg: string;
  readonly border: string;
  readonly borderStyle?: "solid" | "dashed" | "dotted";
}

const NODE_LEGEND_ITEMS: readonly NodeLegendItem[] = [
  {
    key: "actionable",
    label: "Actionable now",
    bg: "var(--color-priority-p2-bg, #e0f2fe)",
    border: "var(--color-accent-strong, #0369a1)",
  },
  {
    key: "ready",
    label: "Ready",
    bg: "var(--color-status-ready-bg, #f0fdfa)",
    border: "var(--color-status-ready-ink, #0f766e)",
  },
  {
    key: "waiting_external",
    label: "Waiting on <Contact>",
    bg: "var(--color-surface, #ffffff)",
    border: "var(--color-status-nudge-ink, #92400e)",
  },
  {
    key: "upcoming_date",
    label: "Wait date",
    bg: "var(--color-status-calendar-bg, #eff6ff)",
    border: "var(--color-status-calendar-ink, #1d4ed8)",
  },
  {
    key: "blocked",
    label: "Blocked",
    bg: "var(--color-status-blocked-bg, #fefce8)",
    border: "var(--color-status-blocked-ink, #854d0e)",
  },
  {
    key: "deferred_conflict",
    label: "Paused · Blocking work",
    bg: "var(--color-status-overdue-bg, #fef2f2)",
    border: "var(--color-status-overdue-ink, #b91c1c)",
    borderStyle: "dashed",
  },
  {
    key: "boundary",
    label: "Cross-room boundary",
    bg: "var(--color-graph-boundary-bg, #f8fafc)",
    border: "var(--color-graph-boundary-border, #5a687c)",
    borderStyle: "dotted",
  },
];

function EdgeSwatch({ item }: { readonly item: EdgeLegendItem }): React.JSX.Element {
  return (
    <svg width="34" height="14" viewBox="0 0 34 14" aria-hidden="true">
      <line
        x1="2"
        y1="7"
        x2="26"
        y2="7"
        stroke={item.stroke}
        strokeWidth={item.key === "parent_of" ? 1.5 : 2}
        strokeDasharray={item.dashArray}
      />
      {item.marker === "filled" && <polygon points="24,3 32,7 24,11" fill={item.stroke} />}
      {item.marker === "hollow" && (
        <polygon
          points="24,3 32,7 24,11"
          fill="var(--color-surface, #ffffff)"
          stroke={item.stroke}
          strokeWidth="1.5"
        />
      )}
      {item.marker === "chevron" && (
        <polyline points="25,3 31,7 25,11" fill="none" stroke={item.stroke} strokeWidth="1.75" />
      )}
      {item.marker === "diamond" && (
        <polygon
          points="27,3 32,7 27,11 22,7"
          fill="var(--color-surface, #ffffff)"
          stroke={item.stroke}
          strokeWidth="1.4"
        />
      )}
    </svg>
  );
}

export function GraphLegendContent(): React.JSX.Element {
  return (
    <div>
      <h4 className={styles.legendSectionTitle}>Relationships</h4>
      <ul className={styles.legendList}>
        {EDGE_LEGEND_ITEMS.map((item) => (
          <li key={item.key} className={styles.legendItem}>
            <EdgeSwatch item={item} />
            <span>
              <strong>{item.label}</strong>{" "}
              <span className={styles.legendDesc}>— {item.description}</span>
            </span>
          </li>
        ))}
      </ul>

      <h4 className={styles.legendSectionTitle}>Node States</h4>
      <ul className={styles.legendList}>
        {NODE_LEGEND_ITEMS.map((item) => (
          <li key={item.key} className={styles.legendItem}>
            <span
              className={styles.legendSwatch}
              style={{
                backgroundColor: item.bg,
                borderColor: item.border,
                borderStyle: item.borderStyle ?? "solid",
              }}
              aria-hidden="true"
            />
            <span>{item.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function GraphLegend({ isOpen, onToggle }: GraphLegendProps): React.JSX.Element {
  return (
    <div className={styles.legendAnchor}>
      {isOpen && (
        <section id="graph-legend-panel" aria-label="Graph legend" className={styles.legendPanel}>
          <GraphLegendContent />
        </section>
      )}
      <button
        type="button"
        className={styles.legendToggle}
        aria-expanded={isOpen}
        aria-controls="graph-legend-panel"
        onClick={onToggle}
      >
        Legend
      </button>
    </div>
  );
}

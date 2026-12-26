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
    stroke: "#d97706",
    marker: "filled",
  },
  {
    key: "fulfills",
    label: "Delivers",
    description: "execution step for outcome",
    stroke: "#475569",
    dashArray: "6 4",
    marker: "hollow",
  },
  {
    key: "advances",
    label: "Pushes Gate",
    description: "moves gate forward; stays unblocked",
    stroke: "#0f766e",
    dashArray: "2 4",
    marker: "chevron",
  },
  {
    key: "parent_of",
    label: "Part of",
    description: "subtask or sub-gate rollup",
    stroke: "#94a3b8",
    marker: "diamond",
  },
];

interface NodeLegendItem {
  readonly key: string;
  readonly label: string;
  readonly bg: string;
  readonly border: string;
  readonly dashed?: boolean;
}

const NODE_LEGEND_ITEMS: readonly NodeLegendItem[] = [
  { key: "actionable", label: "Actionable now", bg: "#eff6ff", border: "#2563eb" },
  { key: "ready", label: "Ready", bg: "#f0fdfa", border: "#0f766e" },
  { key: "waiting_external", label: "Waiting on <Contact>", bg: "#ffffff", border: "#d97706" },
  { key: "upcoming_date", label: "Wait date", bg: "#eff6ff", border: "#1d4ed8" },
  { key: "blocked", label: "Blocked", bg: "#fef3c7", border: "#b45309" },
  {
    key: "deferred_conflict",
    label: "Paused · Blocking work",
    bg: "#fff7ed",
    border: "#c2410c",
    dashed: true,
  },
  {
    key: "boundary",
    label: "Cross-room boundary",
    bg: "#f8fafc",
    border: "#64748b",
    dashed: true,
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
        <polygon points="24,3 32,7 24,11" fill="#ffffff" stroke={item.stroke} strokeWidth="1.5" />
      )}
      {item.marker === "chevron" && (
        <polyline points="25,3 31,7 25,11" fill="none" stroke={item.stroke} strokeWidth="1.75" />
      )}
      {item.marker === "diamond" && (
        <polygon
          points="27,3 32,7 27,11 22,7"
          fill="#ffffff"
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
                borderStyle: item.dashed ? "dashed" : "solid",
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

import { Check, ChevronDown, ChevronRight, Lock, Repeat, Search, X } from "lucide-react";
import type React from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { CandidateEdgeCheck, CasaOpsGraph, EntityId } from "../../domain";
import { ENTITY_TYPE_LABELS } from "../format/labels";
import { CycleErrorBanner } from "./CycleErrorBanner";
import {
  type CandidateDimReason,
  getCandidateDimReason,
  type ParentOfCandidateRole,
} from "./cycleFormatting";
import styles from "./PrecedencePicker.module.css";

export interface PrecedenceCandidateOption {
  readonly id: EntityId;
  readonly entityType: "space" | "gate" | "deliverable" | "task";
  readonly title: string;
  readonly statusLabel: string;
  readonly isResolved?: boolean;
  readonly depth?: number;
  readonly badgeText?: string;
  readonly check: CandidateEdgeCheck;
  readonly isSelected: boolean;
}

export interface PrecedenceCandidatePickerProps {
  readonly title: string;
  readonly graph: CasaOpsGraph;
  readonly options: readonly PrecedenceCandidateOption[];
  readonly labelOverrides?: Readonly<Record<EntityId, string>>;
  readonly parentOfRole?: ParentOfCandidateRole;
  readonly isParentPicker?: boolean;
  readonly multiSelect?: boolean;
  readonly helperNote?: string;
  readonly emptyText?: string;
  readonly onToggleOption: (id: EntityId) => void;
  readonly onClose: () => void;
}

interface PreparedOption {
  readonly option: PrecedenceCandidateOption;
  readonly dimReason: CandidateDimReason | null;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function PrecedenceCandidatePicker({
  title,
  graph,
  options,
  labelOverrides,
  parentOfRole,
  isParentPicker = false,
  multiSelect = false,
  helperNote,
  emptyText = "No matching items found.",
  onToggleOption,
  onClose,
}: PrecedenceCandidatePickerProps): React.JSX.Element {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [query, setQuery] = useState("");
  const [expandedId, setExpandedId] = useState<EntityId | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);

  // Move focus into Layer 5 sheet on open and restore focus to trigger on close
  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    searchInputRef.current?.focus();

    return () => {
      if (previouslyFocused?.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  const preparedOptions = useMemo((): readonly PreparedOption[] => {
    const result: PreparedOption[] = [];
    for (const option of options) {
      const dimReason = getCandidateDimReason(option.check, {
        candidateId: option.id,
        parentOfRole,
        isParentPicker,
      });
      if (dimReason?.hidden) {
        continue;
      }
      result.push({ option, dimReason });
    }
    return result;
  }, [options, parentOfRole, isParentPicker]);

  const trimmedQuery = query.trim().toLowerCase();

  const { activeOptions, resolvedOptions } = useMemo(() => {
    const filtered =
      trimmedQuery === ""
        ? preparedOptions
        : preparedOptions.filter(({ option }) => {
            const typeLabel = ENTITY_TYPE_LABELS[option.entityType].toLowerCase();
            return (
              option.title.toLowerCase().includes(trimmedQuery) ||
              option.statusLabel.toLowerCase().includes(trimmedQuery) ||
              typeLabel.includes(trimmedQuery) ||
              (option.badgeText?.toLowerCase().includes(trimmedQuery) ?? false)
            );
          });

    const active: PreparedOption[] = [];
    const resolved: PreparedOption[] = [];
    for (const entry of filtered) {
      if (entry.option.isResolved === true) {
        resolved.push(entry);
      } else {
        active.push(entry);
      }
    }
    return { activeOptions: active, resolvedOptions: resolved };
  }, [preparedOptions, trimmedQuery]);

  // Layer-scoped capture-phase Escape + Tab focus trap (including when focus falls on document.body)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        onClose();
        return;
      }

      if (event.key === "Tab" && dialogRef.current !== null) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (focusable.length === 0) {
          event.preventDefault();
          dialogRef.current.focus();
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const activeInsideDialog =
          document.activeElement !== null && dialogRef.current.contains(document.activeElement);

        if (!activeInsideDialog) {
          event.preventDefault();
          if (event.shiftKey) {
            last?.focus();
          } else {
            first?.focus();
          }
          return;
        }

        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [onClose]);

  const handleOptionActivate = (entry: PreparedOption) => {
    if (entry.dimReason !== null) {
      setExpandedId((prev) => (prev === entry.option.id ? null : entry.option.id));
      return;
    }
    onToggleOption(entry.option.id);
  };

  const renderOptionItem = (entry: PreparedOption) => {
    const { option, dimReason } = entry;
    const isDimmed = dimReason !== null;
    const isExpanded = isDimmed && expandedId === option.id;
    const indentPx = Math.min(option.depth ?? 0, 4) * 14;
    const isCycleDim =
      !option.check.allowed &&
      (option.check.code === "G_PREC_CYCLE" || option.check.code === "FOREST_CYCLE");

    return (
      <li key={option.id} className={styles.listItem}>
        <button
          type="button"
          className={`${styles.optionButton} ${
            option.isSelected && !isDimmed ? styles.optionSelected : ""
          } ${isDimmed ? styles.optionDimmed : ""}`}
          style={indentPx > 0 ? { paddingLeft: `${12 + indentPx}px` } : undefined}
          aria-disabled={isDimmed ? "true" : undefined}
          aria-expanded={isDimmed ? isExpanded : undefined}
          aria-pressed={!isDimmed ? option.isSelected : undefined}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => handleOptionActivate(entry)}
        >
          <span className={styles.optionMain}>
            <span className={styles.optionTitleRow}>
              <span className={styles.optionTitle}>{option.title}</span>
            </span>
            <span className={styles.optionStatus}>{option.statusLabel}</span>
            {dimReason !== null && (
              <span className={styles.dimSubtitle}>
                {isCycleDim ? (
                  <Repeat size={13} aria-hidden="true" className={styles.warningIcon} />
                ) : (
                  <Lock size={13} aria-hidden="true" className={styles.warningIcon} />
                )}
                <span>{dimReason.subtitle}</span>
              </span>
            )}
          </span>
          <span className={styles.optionMeta}>
            {option.badgeText !== undefined && (
              <span className={styles.badge}>{option.badgeText}</span>
            )}
            {!isDimmed && option.isSelected && (
              <span className={styles.selectedCheck} aria-hidden="true">
                <Check size={16} />
              </span>
            )}
          </span>
        </button>

        {isExpanded &&
          (!option.check.allowed && option.check.cycle !== undefined ? (
            <CycleErrorBanner
              cycle={option.check.cycle}
              graph={graph}
              labelOverrides={labelOverrides}
              compact
            />
          ) : (
            <div className={styles.explanationNote} role="note">
              {dimReason.explanationMessage}
            </div>
          ))}
      </li>
    );
  };

  const hasNoMatches = activeOptions.length === 0 && resolvedOptions.length === 0;

  return (
    <div className={styles.backdrop}>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className={styles.backdropScrim}
        onClick={onClose}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={styles.sheet}
      >
        <div className={styles.header}>
          <h3 id={titleId} className={styles.title}>
            {title}
          </h3>
          <button
            type="button"
            className={styles.closeButton}
            aria-label={multiSelect ? "Done selecting" : "Close picker"}
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {helperNote !== undefined && <p className={styles.helperNote}>{helperNote}</p>}

        <div className={styles.searchRow}>
          <Search size={16} aria-hidden="true" className={styles.searchIcon} />
          <input
            ref={searchInputRef}
            type="search"
            aria-label="Filter candidates"
            className={styles.searchInput}
            placeholder="Search items..."
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                const firstAllowed = activeOptions.find((entry) => entry.option.check.allowed);
                if (firstAllowed !== undefined) {
                  handleOptionActivate(firstAllowed);
                }
              }
            }}
          />
        </div>

        <div className={styles.scrollArea}>
          {hasNoMatches ? (
            <p className={styles.emptyText}>{emptyText}</p>
          ) : (
            <>
              {activeOptions.length > 0 && (
                <ul className={styles.list}>{activeOptions.map(renderOptionItem)}</ul>
              )}

              {resolvedOptions.length > 0 && (
                <div className={styles.completedSection}>
                  <button
                    type="button"
                    className={styles.completedToggle}
                    aria-expanded={showCompleted}
                    onClick={() => setShowCompleted((prev) => !prev)}
                  >
                    <span>Show already completed items ({resolvedOptions.length})</span>
                    {showCompleted ? (
                      <ChevronDown size={16} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={16} aria-hidden="true" />
                    )}
                  </button>
                  {showCompleted && (
                    <ul className={styles.list}>{resolvedOptions.map(renderOptionItem)}</ul>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

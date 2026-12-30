import { Check, Search, X } from "lucide-react";
import type React from "react";
import { useId, useMemo, useRef, useState } from "react";
import type { EntityId } from "../../domain";
import { useModalDialogTrap } from "../hooks/useModalDialogTrap";
import styles from "../precedence/PrecedencePicker.module.css";
import { MultiSelectDirtyGuard, MultiSelectPickerFooter } from "./MultiSelectPickerChrome";
import { useStagedMultiSelect } from "./useStagedMultiSelect";

export interface StagedPickerOption {
  readonly id: EntityId;
  readonly label: string;
  readonly subtitle?: string;
  readonly depth?: number;
}

export interface StagedOptionPickerSheetProps {
  readonly title: string;
  readonly searchLabel: string;
  readonly searchPlaceholder: string;
  readonly emptyText: string;
  readonly options: readonly StagedPickerOption[];
  readonly initialSelectedIds: readonly EntityId[];
  readonly initialStagedIds?: readonly EntityId[];
  readonly confirmVerb?: string;
  readonly leadingAction?:
    | React.ReactNode
    | ((ctx: {
        readonly stagedIds: readonly EntityId[];
        readonly isDirty: boolean;
      }) => React.ReactNode);
  readonly onConfirm: (selectedIds: readonly EntityId[]) => void;
  readonly onClose: () => void;
}

/**
 * Canonical Layer 5 multi-select option sheet (e.g. Contacts, Spaces, Bundles inside
 * QuickCaptureDrawer & DiscoveryExpansionDrawer) enforcing staged selection, sticky confirm CTA,
 * dirty-close guard, --z-picker elevation, and mobile soft-keyboard tap preservation.
 */
export function StagedOptionPickerSheet({
  title,
  searchLabel,
  searchPlaceholder,
  emptyText,
  options,
  initialSelectedIds,
  initialStagedIds,
  confirmVerb = "Link",
  leadingAction,
  onConfirm,
  onClose,
}: StagedOptionPickerSheetProps): React.JSX.Element {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");

  const staged = useStagedMultiSelect({
    initialSelectedIds,
    initialStagedIds,
    confirmVerb,
    onClose,
  });

  useModalDialogTrap({
    containerRef: dialogRef,
    initialFocusRef: searchInputRef,
    onEscape: () => {
      if (staged.showDirtyPrompt) {
        staged.cancelDirtyPrompt();
        return;
      }
      staged.requestClose();
    },
  });

  const trimmedQuery = query.trim().toLowerCase();
  const filteredOptions = useMemo(() => {
    if (trimmedQuery === "") {
      return options;
    }
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(trimmedQuery) ||
        (opt.subtitle?.toLowerCase().includes(trimmedQuery) ?? false),
    );
  }, [options, trimmedQuery]);

  const handleConfirm = () => {
    onConfirm(staged.stagedIds);
    onClose();
  };

  return (
    <div className={styles.backdrop}>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className={styles.backdropScrim}
        onClick={staged.requestClose}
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
            aria-label="Close picker"
            onPointerDown={(event) => event.preventDefault()}
            onClick={staged.requestClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {staged.showDirtyPrompt && (
          <MultiSelectDirtyGuard
            promptTitle={staged.dirtyPromptTitle}
            confirmLabel={staged.confirmLabel}
            onConfirm={handleConfirm}
            onDiscard={staged.discardAndClose}
            onKeepSelecting={staged.cancelDirtyPrompt}
          />
        )}

        <div className={styles.searchRow}>
          <Search size={16} aria-hidden="true" className={styles.searchIcon} />
          <input
            ref={searchInputRef}
            type="search"
            aria-label={searchLabel}
            className={styles.searchInput}
            placeholder={searchPlaceholder}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                const first = filteredOptions[0];
                if (first !== undefined) {
                  staged.toggleId(first.id);
                }
              }
            }}
          />
        </div>

        <div className={styles.scrollArea}>
          {filteredOptions.length === 0 ? (
            <p className={styles.emptyText}>{emptyText}</p>
          ) : (
            <ul className={styles.list}>
              {filteredOptions.map((option) => {
                const isSelected = staged.stagedSet.has(option.id);
                const indentPx = Math.min(option.depth ?? 0, 4) * 14;
                return (
                  <li key={option.id} className={styles.listItem}>
                    <button
                      type="button"
                      className={`${styles.optionButton} ${
                        isSelected ? styles.optionSelected : ""
                      }`}
                      style={indentPx > 0 ? { paddingLeft: `${12 + indentPx}px` } : undefined}
                      aria-pressed={isSelected}
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => staged.toggleId(option.id)}
                    >
                      <span className={styles.optionMain}>
                        <span className={styles.optionTitle}>{option.label}</span>
                        {option.subtitle !== undefined && option.subtitle !== "" ? (
                          <span className={styles.optionStatus}>{option.subtitle}</span>
                        ) : null}
                      </span>
                      <span className={styles.optionMeta}>
                        {isSelected ? (
                          <span className={styles.selectedCheck} aria-hidden="true">
                            <Check size={16} />
                          </span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <MultiSelectPickerFooter
          confirmLabel={staged.confirmLabel}
          isDirty={staged.isDirty}
          leadingAction={
            typeof leadingAction === "function"
              ? leadingAction({ stagedIds: staged.stagedIds, isDirty: staged.isDirty })
              : leadingAction
          }
          onConfirm={handleConfirm}
          onCancel={staged.requestClose}
        />
      </div>
    </div>
  );
}

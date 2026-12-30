import type React from "react";
import { useId, useMemo, useRef } from "react";
import {
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  normalizeLabel,
  type Space,
} from "../../domain";
import { useModalDialogTrap } from "../hooks/useModalDialogTrap";
import styles from "./BlueprintSpacePickerModal.module.css";

/**
 * Filters and deterministically sorts spaces for blueprint room/component pickers,
 * prioritizing an exact normalized match to `targetLabel` when provided.
 */
export function sortSpacesForBlueprintPicker(
  spaces: readonly Space[],
  targetLabel: string,
  query: string,
): readonly Space[] {
  const normTarget = normalizeLabel(targetLabel);
  const normQuery = normalizeLabel(query);

  const filtered = spaces.filter((space) =>
    normQuery.length === 0 ? true : normalizeLabel(space.title).includes(normQuery),
  );

  filtered.sort((a, b) => {
    const aExact = normTarget.length > 0 && normalizeLabel(a.title) === normTarget ? 0 : 1;
    const bExact = normTarget.length > 0 && normalizeLabel(b.title) === normTarget ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    const cmp = compareStringsDeterministic(a.title.toLowerCase(), b.title.toLowerCase());
    return cmp !== 0 ? cmp : compareIds(a.id, b.id);
  });

  return filtered;
}

export interface BlueprintSpaceSearchListProps {
  readonly spaces: readonly Space[];
  readonly targetLabel?: string;
  readonly query: string;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly onSelectSpace: (space: Space) => void;
  readonly selectedSpaceId?: EntityId | null;
  readonly placeholder?: string;
  readonly searchAriaLabel?: string;
  readonly emptyMessage?: string;
  readonly searchInputRef?: React.RefObject<HTMLInputElement | null>;
}

export function BlueprintSpaceSearchList({
  spaces,
  targetLabel = "",
  query,
  onQueryChange,
  onSelectSpace,
  selectedSpaceId = null,
  placeholder = "Search spaces...",
  searchAriaLabel = "Search spaces",
  emptyMessage = "No matching spaces.",
  searchInputRef,
}: BlueprintSpaceSearchListProps): React.JSX.Element {
  const sortedSpaces = useMemo(
    () => sortSpacesForBlueprintPicker(spaces, targetLabel, query),
    [spaces, targetLabel, query],
  );

  return (
    <>
      <input
        ref={searchInputRef}
        type="search"
        className={styles.searchInput}
        placeholder={placeholder}
        aria-label={searchAriaLabel}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
      />
      <div className={styles.list}>
        {sortedSpaces.map((space) => (
          <button
            key={space.id}
            type="button"
            className={`${styles.option}${selectedSpaceId === space.id ? ` ${styles.optionSelected}` : ""}`}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => onSelectSpace(space)}
          >
            <span className={styles.optionLabel} title={space.title}>
              {space.title}
            </span>
          </button>
        ))}
        {sortedSpaces.length === 0 && <p className={styles.emptyText}>{emptyMessage}</p>}
      </div>
    </>
  );
}

export interface BlueprintSpacePickerModalProps {
  readonly title: string;
  readonly titleId?: string;
  readonly spaces: readonly Space[];
  readonly targetLabel?: string;
  readonly query: string;
  readonly onQueryChange: (nextQuery: string) => void;
  readonly onSelectSpace: (space: Space) => void;
  readonly onCancel: () => void;
  readonly emptyMessage?: string;
  readonly extraContent?: React.ReactNode;
}

export function BlueprintSpacePickerModal({
  title,
  titleId,
  spaces,
  targetLabel = "",
  query,
  onQueryChange,
  onSelectSpace,
  onCancel,
  emptyMessage = "No matching spaces.",
  extraContent,
}: BlueprintSpacePickerModalProps): React.JSX.Element {
  const generatedTitleId = useId();
  const resolvedTitleId = titleId ?? generatedTitleId;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useModalDialogTrap({
    containerRef: dialogRef,
    initialFocusRef: searchInputRef,
    onEscape: onCancel,
  });

  return (
    <div className={styles.backdrop} role="presentation">
      <div
        ref={dialogRef}
        className={styles.card}
        role="dialog"
        aria-modal="true"
        aria-labelledby={resolvedTitleId}
        tabIndex={-1}
      >
        <h3 id={resolvedTitleId} className={styles.title}>
          {title}
        </h3>
        <BlueprintSpaceSearchList
          spaces={spaces}
          targetLabel={targetLabel}
          query={query}
          onQueryChange={onQueryChange}
          onSelectSpace={onSelectSpace}
          emptyMessage={emptyMessage}
          searchInputRef={searchInputRef}
        />
        {extraContent}
        <div className={styles.actions}>
          <button type="button" className={styles.cancelButton} onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

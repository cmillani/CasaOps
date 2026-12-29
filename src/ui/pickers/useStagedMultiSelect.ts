import { useCallback, useMemo, useState } from "react";
import type { EntityId } from "../../domain";

export interface StagedMultiSelectLabels {
  readonly confirmLabel: string;
  readonly dirtyPromptTitle: string;
}

/**
 * Formats the primary confirm CTA and dirty-close prompt headline for a staged multi-select picker.
 */
export function formatStagedMultiSelectLabels(
  addedCount: number,
  removedCount: number,
  confirmVerb = "Link",
): StagedMultiSelectLabels {
  const totalChanges = addedCount + removedCount;
  if (totalChanges === 0) {
    return {
      confirmLabel: `${confirmVerb} items`,
      dirtyPromptTitle: `${confirmVerb} items?`,
    };
  }
  if (removedCount === 0) {
    const label = `${confirmVerb} ${addedCount} ${addedCount === 1 ? "item" : "items"}`;
    return {
      confirmLabel: label,
      dirtyPromptTitle: `${label}?`,
    };
  }
  if (addedCount === 0) {
    const label = `Remove ${removedCount} ${removedCount === 1 ? "item" : "items"}`;
    return {
      confirmLabel: label,
      dirtyPromptTitle: `${label}?`,
    };
  }
  const label = `Apply ${totalChanges} ${totalChanges === 1 ? "change" : "changes"}`;
  return {
    confirmLabel: label,
    dirtyPromptTitle: `${label}?`,
  };
}

export interface UseStagedMultiSelectOptions {
  readonly initialSelectedIds: readonly EntityId[];
  readonly initialStagedIds?: readonly EntityId[];
  readonly confirmVerb?: string;
  readonly onClose: () => void;
}

export interface StagedMultiSelectState {
  readonly stagedIds: readonly EntityId[];
  readonly stagedSet: ReadonlySet<EntityId>;
  readonly addedIds: readonly EntityId[];
  readonly removedIds: readonly EntityId[];
  readonly changeCount: number;
  readonly isDirty: boolean;
  readonly confirmLabel: string;
  readonly dirtyPromptTitle: string;
  readonly showDirtyPrompt: boolean;
  readonly toggleId: (id: EntityId) => void;
  readonly stageId: (id: EntityId) => void;
  readonly unstageId: (id: EntityId) => void;
  readonly requestClose: () => void;
  readonly cancelDirtyPrompt: () => void;
  readonly discardAndClose: () => void;
}

export function useStagedMultiSelect({
  initialSelectedIds,
  initialStagedIds,
  confirmVerb = "Link",
  onClose,
}: UseStagedMultiSelectOptions): StagedMultiSelectState {
  // Capture baseline selection when picker mounts
  const [baselineIds] = useState<readonly EntityId[]>(() => [...initialSelectedIds]);
  const [stagedIds, setStagedIds] = useState<readonly EntityId[]>(() => [
    ...(initialStagedIds ?? initialSelectedIds),
  ]);
  const [showDirtyPrompt, setShowDirtyPrompt] = useState(false);

  const baselineSet = useMemo(() => new Set(baselineIds), [baselineIds]);
  const stagedSet = useMemo(() => new Set(stagedIds), [stagedIds]);

  const addedIds = useMemo(
    () => stagedIds.filter((id) => !baselineSet.has(id)),
    [stagedIds, baselineSet],
  );
  const removedIds = useMemo(
    () => baselineIds.filter((id) => !stagedSet.has(id)),
    [baselineIds, stagedSet],
  );

  const changeCount = addedIds.length + removedIds.length;
  const isDirty = changeCount > 0;

  const { confirmLabel, dirtyPromptTitle } = useMemo(
    () => formatStagedMultiSelectLabels(addedIds.length, removedIds.length, confirmVerb),
    [addedIds.length, removedIds.length, confirmVerb],
  );

  const toggleId = useCallback((id: EntityId) => {
    setShowDirtyPrompt(false);
    setStagedIds((prev) =>
      prev.includes(id) ? prev.filter((existing) => existing !== id) : [...prev, id],
    );
  }, []);

  const stageId = useCallback((id: EntityId) => {
    setShowDirtyPrompt(false);
    setStagedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  }, []);

  const unstageId = useCallback((id: EntityId) => {
    setShowDirtyPrompt(false);
    setStagedIds((prev) => prev.filter((existing) => existing !== id));
  }, []);

  const requestClose = useCallback(() => {
    if (!isDirty) {
      onClose();
      return;
    }
    setShowDirtyPrompt(true);
  }, [isDirty, onClose]);

  const cancelDirtyPrompt = useCallback(() => {
    setShowDirtyPrompt(false);
  }, []);

  const discardAndClose = useCallback(() => {
    setShowDirtyPrompt(false);
    onClose();
  }, [onClose]);

  return {
    stagedIds,
    stagedSet,
    addedIds,
    removedIds,
    changeCount,
    isDirty,
    confirmLabel,
    dirtyPromptTitle,
    showDirtyPrompt,
    toggleId,
    stageId,
    unstageId,
    requestClose,
    cancelDirtyPrompt,
    discardAndClose,
  };
}

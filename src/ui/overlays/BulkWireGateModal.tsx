import { AlertTriangle, ChevronDown, ChevronRight, Info, Link2, Plus, X } from "lucide-react";
import type React from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type BulkWireCycleItem,
  type BulkWireInheritsItem,
  type Bundle,
  type CasaOpsGraph,
  checkCandidateEdge,
  compareIds,
  compareStringsDeterministic,
  type DerivedGraphState,
  type EntityId,
  type Gate,
  getEntityTitle,
  getOwnRecordValue,
  type PrecedenceRelation,
  previewBulkWireGateToBundle,
  rankPriority,
} from "../../domain";
import { CYCLE_HINT_CODE_GUIDANCE, ENTITY_TYPE_LABELS } from "../format/labels";
import { useCasaOpsApp } from "../state/context";
import styles from "./BulkWireGateModal.module.css";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const RELATION_LABELS: Record<PrecedenceRelation, string> = {
  depends_on: "waits on",
  inherited_blocking: "inherits blocker from",
  task_parent_of: "contains subtask",
  fulfills: "delivers",
  gate_parent_of: "contains sub-gate",
  advances: "pushes",
};

interface ComputedStatusDisplay {
  readonly label: string;
  readonly tone: "neutral" | "ready" | "blocked";
}

function getEntityStatusDisplay(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  entityId: EntityId,
  entityType: "deliverable" | "task",
): ComputedStatusDisplay {
  if (entityType === "deliverable") {
    const deliverable = getOwnRecordValue(graph.deliverables, entityId);
    const derivedDeliv = getOwnRecordValue(derived.deliverables, entityId);
    if (deliverable === undefined) {
      return { label: "Planned", tone: "neutral" };
    }
    if (deliverable.status === "done") {
      return { label: "Done", tone: "ready" };
    }
    if (deliverable.status === "canceled") {
      return { label: "Canceled", tone: "neutral" };
    }
    if (deliverable.status === "deferred" || derivedDeliv?.is_effectively_deferred) {
      return { label: "Paused", tone: "neutral" };
    }
    if (derivedDeliv?.is_ready_to_complete) {
      return { label: "Ready", tone: "ready" };
    }
    if (derivedDeliv?.is_blocked) {
      return { label: "Blocked", tone: "blocked" };
    }
    if (deliverable.status === "in_progress") {
      return { label: "In Progress", tone: "neutral" };
    }
    return { label: "Planned", tone: "neutral" };
  }

  const task = getOwnRecordValue(graph.tasks, entityId);
  const derivedTask = getOwnRecordValue(derived.tasks, entityId);
  if (task === undefined) {
    return { label: "To Do", tone: "neutral" };
  }
  if (task.status === "done") {
    return { label: "Done", tone: "ready" };
  }
  if (task.status === "canceled") {
    return { label: "Canceled", tone: "neutral" };
  }
  if (task.status === "deferred" || derivedTask?.is_effectively_deferred) {
    return { label: "Paused", tone: "neutral" };
  }
  if (derivedTask?.is_ready_to_complete) {
    return { label: "Ready", tone: "ready" };
  }
  if (derivedTask?.is_blocked) {
    return { label: "Blocked", tone: "blocked" };
  }
  if (task.status === "in_progress") {
    return { label: "In Progress", tone: "neutral" };
  }
  return { label: "To Do", tone: "neutral" };
}

function sortLockedGates(gates: readonly Gate[], derived: DerivedGraphState): readonly Gate[] {
  return [...gates].sort((a, b) => {
    const aPrio = getOwnRecordValue(derived.gates, a.id)?.effective_priority ?? a.priority ?? "P3";
    const bPrio = getOwnRecordValue(derived.gates, b.id)?.effective_priority ?? b.priority ?? "P3";
    const prioDiff = rankPriority(aPrio) - rankPriority(bPrio);
    if (prioDiff !== 0) {
      return prioDiff;
    }
    if (a.unlock_date !== null && b.unlock_date !== null) {
      if (a.unlock_date < b.unlock_date) return -1;
      if (a.unlock_date > b.unlock_date) return 1;
    } else if (a.unlock_date !== null) {
      return -1;
    } else if (b.unlock_date !== null) {
      return 1;
    }
    const titleDiff = compareStringsDeterministic(a.title, b.title);
    return titleDiff !== 0 ? titleDiff : compareIds(a.id, b.id);
  });
}

function sortUnlockedGates(gates: readonly Gate[]): readonly Gate[] {
  return [...gates].sort((a, b) => {
    const titleDiff = compareStringsDeterministic(a.title, b.title);
    return titleDiff !== 0 ? titleDiff : compareIds(a.id, b.id);
  });
}

function sortBundlesAlphabetical(bundles: readonly Bundle[]): readonly Bundle[] {
  return [...bundles].sort((a, b) => {
    const titleDiff = compareStringsDeterministic(a.title, b.title);
    return titleDiff !== 0 ? titleDiff : compareIds(a.id, b.id);
  });
}

function statusPillClassName(tone: ComputedStatusDisplay["tone"]): string {
  const base = styles.statusPill ?? "";
  if (tone === "ready") {
    return `${base} ${styles.statusReady ?? ""}`.trim();
  }
  if (tone === "blocked") {
    return `${base} ${styles.statusBlocked ?? ""}`.trim();
  }
  return base;
}

export function BulkWireGateModal(): React.JSX.Element | null {
  const {
    bulkWireModal,
    closeBulkWireModal,
    graph,
    derived,
    commitBulkWireGateToBundle,
    openCapture,
    openCreateModal,
  } = useCasaOpsApp();

  const titleId = useId();
  const gateSearchId = useId();
  const bundleSearchId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const [selectedGateId, setSelectedGateId] = useState<EntityId | null>(
    bulkWireModal?.gateId ?? null,
  );
  const [selectedBundleId, setSelectedBundleId] = useState<EntityId | null>(
    bulkWireModal?.bundleId ?? null,
  );
  const [gateSearch, setGateSearch] = useState("");
  const [bundleSearch, setBundleSearch] = useState("");
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<EntityId>>(() => new Set());
  const [expandedCycleIds, setExpandedCycleIds] = useState<ReadonlySet<EntityId>>(() => new Set());
  const [expandedChainIds, setExpandedChainIds] = useState<ReadonlySet<EntityId>>(() => new Set());
  const [resolvedExpanded, setResolvedExpanded] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const initializedPairKeyRef = useRef<string | null>(null);

  // Sync modal entry state when opened or reopened
  useEffect(() => {
    if (bulkWireModal === null) {
      initializedPairKeyRef.current = null;
      return;
    }
    setSelectedGateId(bulkWireModal.gateId ?? null);
    setSelectedBundleId(bulkWireModal.bundleId ?? null);
    setGateSearch("");
    setBundleSearch("");
    setExpandedCycleIds(new Set());
    setExpandedChainIds(new Set());
    setResolvedExpanded(false);
    setSubmitError(null);
  }, [bulkWireModal]);

  const allGates = useMemo(() => Object.values(graph.gates), [graph.gates]);
  const allBundles = useMemo(
    () => sortBundlesAlphabetical(Object.values(graph.bundles)),
    [graph.bundles],
  );

  const bundleMemberCounts = useMemo(() => {
    const counts = new Map<EntityId, number>();
    for (const edge of graph.edges.in_bundle) {
      counts.set(edge.bundle_id, (counts.get(edge.bundle_id) ?? 0) + 1);
    }
    return counts;
  }, [graph.edges.in_bundle]);

  const lockedGates = useMemo(() => {
    const query = gateSearch.trim().toLowerCase();
    const locked = allGates.filter(
      (gate) =>
        gate.status === "locked" &&
        (query.length === 0 || gate.title.toLowerCase().includes(query)),
    );
    return sortLockedGates(locked, derived);
  }, [allGates, derived, gateSearch]);

  const unlockedGates = useMemo(() => {
    const query = gateSearch.trim().toLowerCase();
    const unlocked = allGates.filter(
      (gate) =>
        gate.status === "unlocked" &&
        (query.length === 0 || gate.title.toLowerCase().includes(query)),
    );
    return sortUnlockedGates(unlocked);
  }, [allGates, gateSearch]);

  const filteredBundles = useMemo(() => {
    const query = bundleSearch.trim().toLowerCase();
    if (query.length === 0) {
      return allBundles;
    }
    return allBundles.filter((bundle) => bundle.title.toLowerCase().includes(query));
  }, [allBundles, bundleSearch]);

  const previewResult = useMemo(() => {
    if (selectedGateId === null || selectedBundleId === null) {
      return null;
    }
    return previewBulkWireGateToBundle(graph, selectedGateId, selectedBundleId);
  }, [graph, selectedGateId, selectedBundleId]);

  const preview = previewResult?.ok ? previewResult.value : null;

  // Initialize checkedIds from preview.pre_checked whenever the selected (gate, bundle) pair changes
  useEffect(() => {
    if (preview === null || selectedGateId === null || selectedBundleId === null) {
      setCheckedIds(new Set());
      initializedPairKeyRef.current = null;
      return;
    }
    const pairKey = `${selectedGateId}::${selectedBundleId}`;
    if (initializedPairKeyRef.current !== pairKey) {
      initializedPairKeyRef.current = pairKey;
      setCheckedIds(new Set(preview.pre_checked.map((item) => item.entity_id)));
      setExpandedCycleIds(new Set());
      setExpandedChainIds(new Set());
      setSubmitError(null);
    }
  }, [preview, selectedGateId, selectedBundleId]);

  // Dynamic classification of inherits_via_deliverable based on live checkbox state
  const dynamicInherits = useMemo(() => {
    const activeInherits: BulkWireInheritsItem[] = [];
    const releasedCheckable: BulkWireInheritsItem[] = [];
    const releasedCycleItems: BulkWireCycleItem[] = [];

    if (preview === null || selectedGateId === null) {
      return { activeInherits, releasedCheckable, releasedCycleItems };
    }

    const alreadyLinkedSet = new Set<EntityId>(preview.already_linked_ids);

    for (const item of preview.inherits_via_deliverable) {
      const stillCovered = item.via_deliverable_ids.some(
        (delivId) => checkedIds.has(delivId) || alreadyLinkedSet.has(delivId),
      );
      if (stillCovered) {
        activeInherits.push(item);
        continue;
      }

      const candidateCheck = checkCandidateEdge(graph, {
        type: "depends_on",
        from_id: item.task_id,
        to_id: selectedGateId,
      });

      if (!candidateCheck.allowed) {
        releasedCycleItems.push({
          entity_id: item.task_id,
          entity_type: "task",
          cycle: candidateCheck.cycle ?? {
            steps: [],
            hint_code: "existing_precedence_conflict",
            message: candidateCheck.message,
          },
        });
      } else {
        releasedCheckable.push(item);
      }
    }

    return { activeInherits, releasedCheckable, releasedCycleItems };
  }, [graph, preview, selectedGateId, checkedIds]);

  const effectiveCycleItems = useMemo(() => {
    if (preview === null) {
      return [];
    }
    return [...preview.would_create_cycle, ...dynamicInherits.releasedCycleItems];
  }, [preview, dynamicInherits.releasedCycleItems]);

  const selectableIdSet = useMemo(() => {
    const ids = new Set<EntityId>();
    if (preview === null) {
      return ids;
    }
    for (const item of preview.pre_checked) {
      ids.add(item.entity_id);
    }
    for (const taskId of preview.unchecked_early_work_ids) {
      ids.add(taskId);
    }
    for (const item of dynamicInherits.releasedCheckable) {
      ids.add(item.task_id);
    }
    return ids;
  }, [preview, dynamicInherits.releasedCheckable]);

  const selectedEntityIds = useMemo(() => {
    const result: EntityId[] = [];
    for (const id of selectableIdSet) {
      if (checkedIds.has(id)) {
        result.push(id);
      }
    }
    return result;
  }, [selectableIdSet, checkedIds]);

  // Focus trap, focus restore, and Escape dismissal
  useEffect(() => {
    if (bulkWireModal === null) {
      return undefined;
    }

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const dialogEl = dialogRef.current;
    if (dialogEl !== null) {
      const firstFocusable = dialogEl.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      firstFocusable?.focus();
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeBulkWireModal();
        return;
      }
      if (event.key === "Tab" && dialogRef.current !== null) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (focusables.length === 0) {
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (first === undefined || last === undefined) {
          return;
        }
        if (event.shiftKey) {
          if (
            document.activeElement === first ||
            !dialogRef.current.contains(document.activeElement)
          ) {
            event.preventDefault();
            last.focus();
          }
        } else if (
          document.activeElement === last ||
          !dialogRef.current.contains(document.activeElement)
        ) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [bulkWireModal, closeBulkWireModal]);

  if (bulkWireModal === null) {
    return null;
  }

  const selectedGate =
    selectedGateId !== null ? getOwnRecordValue(graph.gates, selectedGateId) : undefined;
  const selectedBundle =
    selectedBundleId !== null ? getOwnRecordValue(graph.bundles, selectedBundleId) : undefined;

  const showGatePicker = bulkWireModal.gateId === undefined;
  const showBundlePicker = bulkWireModal.bundleId === undefined;

  const toggleEntityChecked = (entityId: EntityId) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(entityId)) {
        next.delete(entityId);
      } else {
        next.add(entityId);
        // If re-checking a deliverable, uncheck any released task now covered by it so no redundant edge is queued
        if (preview !== null) {
          for (const item of preview.inherits_via_deliverable) {
            if (item.via_deliverable_ids.includes(entityId)) {
              next.delete(item.task_id);
            }
          }
        }
      }
      return next;
    });
  };

  const toggleCycleExpanded = (entityId: EntityId) => {
    setExpandedCycleIds((prev) => {
      const next = new Set(prev);
      if (next.has(entityId)) {
        next.delete(entityId);
      } else {
        next.add(entityId);
      }
      return next;
    });
  };

  const toggleChainExpanded = (entityId: EntityId) => {
    setExpandedChainIds((prev) => {
      const next = new Set(prev);
      if (next.has(entityId)) {
        next.delete(entityId);
      } else {
        next.add(entityId);
      }
      return next;
    });
  };

  const handleCommit = async () => {
    if (
      selectedGateId === null ||
      selectedBundleId === null ||
      selectedEntityIds.length === 0 ||
      isSubmitting
    ) {
      return;
    }
    setSubmitError(null);
    setIsSubmitting(true);
    try {
      const result = await commitBulkWireGateToBundle(
        selectedGateId,
        selectedBundleId,
        selectedEntityIds,
      );
      if (result.ok) {
        closeBulkWireModal();
      } else {
        setSubmitError(result.message);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const selectedCount = selectedEntityIds.length;
  const inheritsCount = dynamicInherits.activeInherits.length;
  const alreadyLinkedCount = preview?.already_linked_ids.length ?? 0;
  const skippedCount = effectiveCycleItems.length + (preview?.resolved_skipped_ids.length ?? 0);

  return (
    <div className={styles.backdrop}>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Dismiss Link Gate to Bundle modal"
        className={styles.scrim}
        onClick={closeBulkWireModal}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={styles.modal}
      >
        <div className={styles.header}>
          <div className={styles.headerTitleGroup}>
            <h2 id={titleId} className={styles.title}>
              Link Gate to Bundle
            </h2>
            <p className={styles.subtitle}>
              {selectedGate !== undefined && selectedBundle !== undefined
                ? `${selectedGate.title} → ${selectedBundle.title}`
                : selectedBundle !== undefined
                  ? `Bundle: ${selectedBundle.title}`
                  : selectedGate !== undefined
                    ? `Gate: ${selectedGate.title}`
                    : "Choose a Gate and Bundle to preview which items should wait."}
            </p>
          </div>
          <button
            type="button"
            className={styles.iconButton}
            aria-label="Close Link Gate to Bundle modal"
            onClick={closeBulkWireModal}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className={styles.body}>
          {showGatePicker && (
            <div className={styles.selectorSection}>
              <label htmlFor={gateSearchId} className={styles.selectorLabel}>
                Select Gate
              </label>

              {allGates.length === 0 ? (
                <div className={styles.emptyPicker}>
                  <span>No gates exist yet.</span>
                  <button
                    type="button"
                    className={styles.primaryButton}
                    onClick={() => {
                      closeBulkWireModal();
                      openCapture({
                        initialEntityType: "gate",
                        bundleId: selectedBundleId ?? undefined,
                      });
                    }}
                  >
                    <Plus size={14} aria-hidden="true" />+ Create Gate
                  </button>
                </div>
              ) : (
                <>
                  <input
                    id={gateSearchId}
                    type="search"
                    className={styles.searchInput}
                    value={gateSearch}
                    onChange={(event) => setGateSearch(event.target.value)}
                    placeholder="Search gates..."
                  />

                  <div className={styles.optionGroups} role="listbox" aria-label="Available gates">
                    {lockedGates.length > 0 && (
                      <div className={styles.optionGroup}>
                        <span className={styles.optionGroupTitle}>Locked Gates</span>
                        <div className={styles.optionList}>
                          {lockedGates.map((gate) => {
                            const derivedGate = getOwnRecordValue(derived.gates, gate.id);
                            const effPriority =
                              derivedGate?.effective_priority ?? gate.priority ?? "P3";
                            const isSelected = selectedGateId === gate.id;

                            return (
                              <button
                                key={gate.id}
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                className={`${styles.optionButton} ${isSelected ? styles.optionButtonSelected : ""}`}
                                onClick={() => setSelectedGateId(gate.id)}
                              >
                                <span>{gate.title}</span>
                                <span className={styles.optionMeta}>
                                  <span>{effPriority}</span>
                                  {gate.unlock_date !== null && <span>{gate.unlock_date}</span>}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {unlockedGates.length > 0 && (
                      <div className={styles.optionGroup}>
                        <span className={styles.optionGroupTitle}>Unlocked Gates</span>
                        <div className={styles.optionList}>
                          {unlockedGates.map((gate) => {
                            const isSelected = selectedGateId === gate.id;
                            return (
                              <button
                                key={gate.id}
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                className={`${styles.optionButton} ${styles.optionButtonMuted} ${isSelected ? styles.optionButtonSelected : ""}`}
                                onClick={() => setSelectedGateId(gate.id)}
                              >
                                <span>{gate.title}</span>
                                <span className={styles.optionMeta}>Unlocked</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {lockedGates.length === 0 && unlockedGates.length === 0 && (
                      <span className={styles.bucketHint}>No gates match your search.</span>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {showBundlePicker && (
            <div className={styles.selectorSection}>
              <label htmlFor={bundleSearchId} className={styles.selectorLabel}>
                Select Bundle
              </label>

              {allBundles.length === 0 ? (
                <div className={styles.emptyPicker}>
                  <span>No bundles exist yet.</span>
                  <button
                    type="button"
                    className={styles.primaryButton}
                    onClick={() => {
                      closeBulkWireModal();
                      openCreateModal({ kind: "bundle" });
                    }}
                  >
                    <Plus size={14} aria-hidden="true" />+ Create Bundle
                  </button>
                </div>
              ) : (
                <>
                  <input
                    id={bundleSearchId}
                    type="search"
                    className={styles.searchInput}
                    value={bundleSearch}
                    onChange={(event) => setBundleSearch(event.target.value)}
                    placeholder="Search bundles..."
                  />

                  <div
                    className={styles.optionGroups}
                    role="listbox"
                    aria-label="Available bundles"
                  >
                    <div className={styles.optionList}>
                      {filteredBundles.map((bundle) => {
                        const memberCount = bundleMemberCounts.get(bundle.id) ?? 0;
                        const isSelected = selectedBundleId === bundle.id;

                        return (
                          <button
                            key={bundle.id}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            className={`${styles.optionButton} ${isSelected ? styles.optionButtonSelected : ""}`}
                            onClick={() => setSelectedBundleId(bundle.id)}
                          >
                            <span>{bundle.title}</span>
                            <span className={styles.optionMeta}>
                              {`${memberCount} ${memberCount === 1 ? "item" : "items"}`}
                            </span>
                          </button>
                        );
                      })}
                      {filteredBundles.length === 0 && (
                        <span className={styles.bucketHint}>No bundles match your search.</span>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {selectedGate !== undefined && selectedGate.status === "unlocked" && (
            <div className={styles.unlockedNotice} role="status">
              <Info size={16} aria-hidden="true" />
              <span>
                This gate is already unlocked — items won&apos;t be held unless it is reopened
              </span>
            </div>
          )}

          {preview !== null && (
            <>
              {/* Bucket 1: Selected by Default */}
              {preview.pre_checked.length > 0 && (
                <section className={styles.bucket} aria-label="Selected by default">
                  <div className={styles.bucketHeader}>
                    <h3 className={styles.bucketTitle}>
                      {`Selected by Default (${preview.pre_checked.length})`}
                    </h3>
                  </div>
                  <ul className={styles.itemList}>
                    {preview.pre_checked.map((item) => {
                      const title = getEntityTitle(graph, item.entity_id) ?? item.entity_id;
                      const status = getEntityStatusDisplay(
                        graph,
                        derived,
                        item.entity_id,
                        item.entity_type,
                      );
                      const isChecked = checkedIds.has(item.entity_id);

                      return (
                        <li key={item.entity_id} className={styles.checkRow}>
                          <label className={styles.checkLabel}>
                            <input
                              type="checkbox"
                              className={styles.checkbox}
                              checked={isChecked}
                              onChange={() => toggleEntityChecked(item.entity_id)}
                            />
                            <div className={styles.rowContent}>
                              <div className={styles.rowHeader}>
                                <span className={styles.itemTitle}>{title}</span>
                                <span className={styles.badge}>
                                  {ENTITY_TYPE_LABELS[item.entity_type]}
                                </span>
                                <span className={statusPillClassName(status.tone)}>
                                  {status.label}
                                </span>
                              </div>
                              {item.is_tbd && (
                                <span className={styles.tbdBadge}>
                                  Type not set (TBD) — uncheck if this can start before the gate
                                  opens
                                </span>
                              )}
                            </div>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              {/* Bucket 2: Unchecked by Default — Optional (early work + released FULFILLS tasks) */}
              {(preview.unchecked_early_work_ids.length > 0 ||
                dynamicInherits.releasedCheckable.length > 0) && (
                <section className={styles.bucket} aria-label="Unchecked by default — optional">
                  <div className={styles.bucketHeader}>
                    <h3 className={styles.bucketTitle}>
                      {`Unchecked by Default — Optional (${preview.unchecked_early_work_ids.length + dynamicInherits.releasedCheckable.length})`}
                    </h3>
                    {preview.unchecked_early_work_ids.length > 0 && (
                      <p className={styles.bucketHint}>
                        Quotes and research can usually start before a gate opens.
                      </p>
                    )}
                  </div>
                  <ul className={styles.itemList}>
                    {preview.unchecked_early_work_ids.map((taskId) => {
                      const title = getEntityTitle(graph, taskId) ?? taskId;
                      const status = getEntityStatusDisplay(graph, derived, taskId, "task");
                      const isChecked = checkedIds.has(taskId);

                      return (
                        <li key={taskId} className={styles.checkRow}>
                          <label className={styles.checkLabel}>
                            <input
                              type="checkbox"
                              className={styles.checkbox}
                              checked={isChecked}
                              onChange={() => toggleEntityChecked(taskId)}
                            />
                            <div className={styles.rowContent}>
                              <div className={styles.rowHeader}>
                                <span className={styles.itemTitle}>{title}</span>
                                <span className={styles.badge}>{ENTITY_TYPE_LABELS.task}</span>
                                <span className={statusPillClassName(status.tone)}>
                                  {status.label}
                                </span>
                              </div>
                            </div>
                          </label>
                        </li>
                      );
                    })}

                    {dynamicInherits.releasedCheckable.map((item) => {
                      const title = getEntityTitle(graph, item.task_id) ?? item.task_id;
                      const status = getEntityStatusDisplay(graph, derived, item.task_id, "task");
                      const isChecked = checkedIds.has(item.task_id);

                      return (
                        <li key={item.task_id} className={styles.checkRow}>
                          <label className={styles.checkLabel}>
                            <input
                              type="checkbox"
                              className={styles.checkbox}
                              checked={isChecked}
                              onChange={() => toggleEntityChecked(item.task_id)}
                            />
                            <div className={styles.rowContent}>
                              <div className={styles.rowHeader}>
                                <span className={styles.itemTitle}>{title}</span>
                                <span className={styles.badge}>{ENTITY_TYPE_LABELS.task}</span>
                                <span className={statusPillClassName(status.tone)}>
                                  {status.label}
                                </span>
                                {!item.is_direct_bundle_member && (
                                  <span className={styles.nonBundleBadge}>
                                    Not directly in bundle
                                  </span>
                                )}
                              </div>
                            </div>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              {/* Bucket 3: Already Waits via Deliverable */}
              {dynamicInherits.activeInherits.length > 0 && (
                <section className={styles.bucket} aria-label="Already waits via deliverable">
                  <div className={styles.bucketHeader}>
                    <h3 className={styles.bucketTitle}>
                      {`Already Waits via Deliverable (${dynamicInherits.activeInherits.length})`}
                    </h3>
                  </div>
                  <ul className={styles.itemList}>
                    {dynamicInherits.activeInherits.map((item) => {
                      const title = getEntityTitle(graph, item.task_id) ?? item.task_id;
                      const status = getEntityStatusDisplay(graph, derived, item.task_id, "task");
                      const alreadyLinkedSet = new Set(preview.already_linked_ids);
                      const activeDeliverableTitles = item.via_deliverable_ids
                        .filter((id) => checkedIds.has(id) || alreadyLinkedSet.has(id))
                        .map((id) => getEntityTitle(graph, id) ?? id);
                      const viaLabel = activeDeliverableTitles.join(", ");

                      return (
                        <li
                          key={item.task_id}
                          className={`${styles.checkRow} ${styles.checkRowMuted}`}
                        >
                          <div className={styles.rowContent}>
                            <div className={styles.rowHeader}>
                              <span className={styles.itemTitle}>{title}</span>
                              <span className={styles.badge}>{ENTITY_TYPE_LABELS.task}</span>
                              <span className={statusPillClassName(status.tone)}>
                                {status.label}
                              </span>
                              <span className={styles.inheritsBadge}>
                                {`Already waits via ${viaLabel}`}
                              </span>
                              {!item.is_direct_bundle_member && (
                                <span className={styles.nonBundleBadge}>
                                  Not directly in bundle
                                </span>
                              )}
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              {/* Bucket 4: Already Linked */}
              {preview.already_linked_ids.length > 0 && (
                <section className={styles.bucket} aria-label="Already linked">
                  <div className={styles.bucketHeader}>
                    <h3 className={styles.bucketTitle}>
                      {`Already Linked (${preview.already_linked_ids.length})`}
                    </h3>
                  </div>
                  <ul className={styles.itemList}>
                    {preview.already_linked_ids.map((entityId) => {
                      const entityType =
                        getOwnRecordValue(graph.deliverables, entityId) !== undefined
                          ? "deliverable"
                          : "task";
                      const title = getEntityTitle(graph, entityId) ?? entityId;
                      const status = getEntityStatusDisplay(graph, derived, entityId, entityType);

                      return (
                        <li key={entityId} className={`${styles.checkRow} ${styles.checkRowMuted}`}>
                          <div className={styles.rowContent}>
                            <div className={styles.rowHeader}>
                              <span className={styles.itemTitle}>{title}</span>
                              <span className={styles.badge}>{ENTITY_TYPE_LABELS[entityType]}</span>
                              <span className={statusPillClassName(status.tone)}>
                                {status.label}
                              </span>
                              <span className={styles.badge}>Already linked</span>
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              {/* Bucket 5: Skipped — Would Create a Loop */}
              {effectiveCycleItems.length > 0 && (
                <section className={styles.bucket} aria-label="Skipped — would create a loop">
                  <div className={styles.bucketHeader}>
                    <h3 className={styles.bucketTitle}>
                      {`Skipped — Would Create a Loop (${effectiveCycleItems.length})`}
                    </h3>
                  </div>
                  <ul className={styles.itemList}>
                    {effectiveCycleItems.map((item) => {
                      const title = getEntityTitle(graph, item.entity_id) ?? item.entity_id;
                      const status = getEntityStatusDisplay(
                        graph,
                        derived,
                        item.entity_id,
                        item.entity_type,
                      );
                      const isExpanded = expandedCycleIds.has(item.entity_id);
                      const isChainExpanded = expandedChainIds.has(item.entity_id);

                      return (
                        <li
                          key={item.entity_id}
                          className={`${styles.checkRow} ${styles.checkRowMuted}`}
                        >
                          <div className={styles.rowContent}>
                            <div className={styles.rowHeader}>
                              <span className={styles.itemTitle}>{title}</span>
                              <span className={styles.badge}>
                                {ENTITY_TYPE_LABELS[item.entity_type]}
                              </span>
                              <span className={statusPillClassName(status.tone)}>
                                {status.label}
                              </span>
                              <span className={styles.cycleBadge}>
                                <AlertTriangle size={12} aria-hidden="true" />
                                Skipped — would create a loop
                              </span>
                            </div>

                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              aria-label={`Why skipped? ${title}`}
                              className={styles.disclosureButton}
                              onClick={() => toggleCycleExpanded(item.entity_id)}
                            >
                              {isExpanded ? (
                                <ChevronDown size={14} aria-hidden="true" />
                              ) : (
                                <ChevronRight size={14} aria-hidden="true" />
                              )}
                              Why skipped?
                            </button>

                            {isExpanded && (
                              <div className={styles.cycleDetails}>
                                <p className={styles.cycleMessage}>{item.cycle.message}</p>
                                <p className={styles.cycleGuidance}>
                                  {CYCLE_HINT_CODE_GUIDANCE[item.cycle.hint_code]}
                                </p>
                                {item.cycle.steps.length > 0 && (
                                  <>
                                    <button
                                      type="button"
                                      aria-expanded={isChainExpanded}
                                      className={styles.disclosureButton}
                                      onClick={() => toggleChainExpanded(item.entity_id)}
                                    >
                                      {isChainExpanded ? (
                                        <ChevronDown size={14} aria-hidden="true" />
                                      ) : (
                                        <ChevronRight size={14} aria-hidden="true" />
                                      )}
                                      View chain
                                    </button>
                                    {isChainExpanded && (
                                      <ol className={styles.chainList}>
                                        {item.cycle.steps.map((step, idx) => {
                                          const fromTitle =
                                            getEntityTitle(graph, step.from_id) ?? step.from_id;
                                          const toTitle =
                                            getEntityTitle(graph, step.to_id) ?? step.to_id;
                                          return (
                                            <li
                                              key={`${step.from_id}-${step.to_id}-${step.relation}-${idx}`}
                                            >
                                              {`${fromTitle} ${RELATION_LABELS[step.relation]} ${toTitle}`}
                                            </li>
                                          );
                                        })}
                                      </ol>
                                    )}
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              {/* Bucket 6: Resolved Items */}
              {preview.resolved_skipped_ids.length > 0 && (
                <section className={styles.bucket} aria-label="Resolved items skipped">
                  <button
                    type="button"
                    aria-expanded={resolvedExpanded}
                    className={styles.resolvedToggle}
                    onClick={() => setResolvedExpanded((prev) => !prev)}
                  >
                    {resolvedExpanded ? (
                      <ChevronDown size={14} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={14} aria-hidden="true" />
                    )}
                    {`${preview.resolved_skipped_ids.length} completed/canceled ${preview.resolved_skipped_ids.length === 1 ? "item" : "items"} skipped`}
                  </button>

                  {resolvedExpanded && (
                    <ul className={styles.itemList}>
                      {preview.resolved_skipped_ids.map((entityId) => {
                        const entityType =
                          getOwnRecordValue(graph.deliverables, entityId) !== undefined
                            ? "deliverable"
                            : "task";
                        const title = getEntityTitle(graph, entityId) ?? entityId;
                        const status = getEntityStatusDisplay(graph, derived, entityId, entityType);
                        return (
                          <li
                            key={entityId}
                            className={`${styles.checkRow} ${styles.checkRowMuted}`}
                          >
                            <div className={styles.rowHeader}>
                              <span className={styles.itemTitle}>{title}</span>
                              <span className={styles.badge}>{ENTITY_TYPE_LABELS[entityType]}</span>
                              <span className={statusPillClassName(status.tone)}>
                                {status.label}
                              </span>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              )}
            </>
          )}

          {submitError !== null && (
            <div className={styles.errorBanner} role="alert">
              {submitError}
            </div>
          )}
        </div>

        <div className={styles.footer}>
          {preview !== null && selectedGate !== undefined && (
            <p className={styles.footerSummary} aria-live="polite">
              {`Will make ${selectedCount} item(s) wait on ${selectedGate.title} · ${inheritsCount} already wait via deliverable · ${alreadyLinkedCount} already linked · ${skippedCount} skipped`}
            </p>
          )}
          <div className={styles.footerActions}>
            <button type="button" className={styles.button} onClick={closeBulkWireModal}>
              Cancel
            </button>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={
                selectedGateId === null ||
                selectedBundleId === null ||
                selectedCount === 0 ||
                isSubmitting
              }
              onClick={() => void handleCommit()}
            >
              <Link2 size={15} aria-hidden="true" />
              {`Wait on Gate (${selectedCount})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

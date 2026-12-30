import { Plus, RotateCcw, X } from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type CycleDiagnostic,
  type EntityId,
  getOwnRecordValue,
  type IsoTimestamp,
  type Priority,
} from "../../domain";
import type { PendingContactDraft } from "../capture/types";
import { PRIORITY_LABELS } from "../format/labels";
import { useModalDialogTrap } from "../hooks/useModalDialogTrap";
import { CycleErrorBanner } from "../precedence/CycleErrorBanner";
import { type RefinementPromotionAction, useCasaOpsApp, useIsDesktop } from "../state/context";
import { DiscoveryDraftRowCard } from "./DiscoveryDraftRowCard";
import styles from "./DiscoveryExpansionDrawer.module.css";
import { DiscoveryFulfillsRepairBanner } from "./DiscoveryFulfillsRepairBanner";
import { DiscoveryLayer5Pickers } from "./DiscoveryLayer5Pickers";
import {
  applyDiscoveryExpansionBatch,
  applyStandaloneDiscoveryRescue,
  buildDiscoveryPreviewGraph,
  createInitialDiscoveryRow,
  type DiscoveryDraftRow,
  formatDiscoveryDomainError,
  getDiscoveryCloseOutEligibility,
  getEligibleHoldDeliverables,
  reconcileDiscoveryDraftRows,
  removeDiscoveryDraftRow,
  switchDiscoveryRowKind,
} from "./discoveryExpansionLogic";
import {
  type ActivePickerState,
  buildAfterPickerData,
  buildDeliversPickerData,
  sameIdOrderInsensitive,
} from "./discoveryPickerBuilders";

export interface DiscoveryExpansionDrawerProps {
  readonly aiAssistSlot?: React.ReactNode;
}

interface DrawerUndoBannerState {
  readonly message: string;
}

interface SubmitErrorState {
  readonly message: string;
  readonly cycle?: CycleDiagnostic;
}

function priorityClassName(priority: Priority): string {
  switch (priority) {
    case "P0":
      return styles.priorityP0 ?? "";
    case "P1":
      return styles.priorityP1 ?? "";
    case "P2":
      return styles.priorityP2 ?? "";
    case "P3":
      return styles.priorityP3 ?? "";
  }
}

export function DiscoveryExpansionDrawer(
  props: DiscoveryExpansionDrawerProps = {},
): React.JSX.Element | null {
  const { aiAssistSlot } = props;
  const {
    graph,
    derived,
    today,
    clock,
    lastExternalSyncSeq,
    discoveryExpansionTaskId,
    closeDiscoveryExpansion,
    commitAtomicGraphChange,
    undoLastAction,
  } = useCasaOpsApp();
  const isDesktop = useIsDesktop();

  const titleId = useId();
  const discardTitleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const firstTitleInputRef = useRef<HTMLInputElement | null>(null);
  const titleInputRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  const rowSeqRef = useRef<number>(1);
  const contactSeqRef = useRef<number>(0);
  const previewTimestampRef = useRef<IsoTimestamp>(clock());
  const prevExternalSyncSeqRef = useRef<number>(lastExternalSyncSeq);
  const isLocalInDrawerUndoRef = useRef<boolean>(false);

  const [rows, setRows] = useState<readonly DiscoveryDraftRow[]>([]);
  const [pendingContacts, setPendingContacts] = useState<readonly PendingContactDraft[]>([]);
  const [discoveryTitleSnapshot, setDiscoveryTitleSnapshot] = useState<string>("");
  const [initialDefaults, setInitialDefaults] = useState<{
    readonly priority: Priority;
    readonly spaceIds: readonly EntityId[];
    readonly bundleIds: readonly EntityId[];
  }>({ priority: "P2", spaceIds: [], bundleIds: [] });

  const [markDoneChoice, setMarkDoneChoice] = useState<boolean | null>(null);
  const [touchedTitleKeys, setTouchedTitleKeys] = useState<ReadonlySet<string>>(new Set());
  const [submitAttempted, setSubmitAttempted] = useState<boolean>(false);
  const [expandedMoreKeys, setExpandedMoreKeys] = useState<ReadonlySet<string>>(new Set());
  const [dismissedHints, setDismissedHints] = useState<ReadonlySet<string>>(new Set());
  const [expandedCycleKeys, setExpandedCycleKeys] = useState<ReadonlySet<string>>(new Set());

  const [activePicker, setActivePicker] = useState<ActivePickerState | null>(null);
  const [preservedContactStagedIds, setPreservedContactStagedIds] = useState<
    readonly EntityId[] | null
  >(null);
  const [drawerUndoBanner, setDrawerUndoBanner] = useState<DrawerUndoBannerState | null>(null);
  const [externalSyncNotices, setExternalSyncNotices] = useState<readonly string[]>([]);
  const [warningRowTempKeys, setWarningRowTempKeys] = useState<ReadonlySet<string>>(new Set());
  const [submitError, setSubmitError] = useState<SubmitErrorState | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState<boolean>(false);

  // Ref for stable capture-phase Escape handler
  const showDiscardConfirmRef = useRef<boolean>(false);
  showDiscardConfirmRef.current = showDiscardConfirm;

  // Initialize state whenever discoveryExpansionTaskId opens or changes
  useEffect(() => {
    if (discoveryExpansionTaskId === null) {
      const toRestore = previouslyFocusedRef.current;
      previouslyFocusedRef.current = null;
      if (toRestore?.isConnected) {
        toRestore.focus();
      }
      return;
    }

    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    previewTimestampRef.current = clock();
    prevExternalSyncSeqRef.current = lastExternalSyncSeq;
    isLocalInDrawerUndoRef.current = false;
    rowSeqRef.current = 1;
    contactSeqRef.current = 0;

    const initialRow = createInitialDiscoveryRow(
      graph,
      derived,
      discoveryExpansionTaskId,
      "row_1",
      "task",
    );
    const task = getOwnRecordValue(graph.tasks, discoveryExpansionTaskId);

    setRows([initialRow]);
    setPendingContacts([]);
    setDiscoveryTitleSnapshot(task?.title ?? "Discovery Task");
    setInitialDefaults({
      priority: initialRow.priority,
      spaceIds: initialRow.spaceIds,
      bundleIds: initialRow.bundleIds,
    });
    setMarkDoneChoice(null);
    setTouchedTitleKeys(new Set());
    setSubmitAttempted(false);
    setExpandedMoreKeys(new Set());
    setDismissedHints(new Set());
    setExpandedCycleKeys(new Set());
    setActivePicker(null);
    setDrawerUndoBanner(null);
    setExternalSyncNotices([]);
    setWarningRowTempKeys(new Set());
    setSubmitError(null);
    setIsSubmitting(false);
    setShowDiscardConfirm(false);

    // Focus Step #1 title input on open
    const focusTimer = window.setTimeout(() => {
      firstTitleInputRef.current?.focus();
    }, 0);

    return () => {
      window.clearTimeout(focusTimer);
    };
    // Intentionally reset only when opening a new discoveryExpansionTaskId
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discoveryExpansionTaskId]);

  // Continuous reconciliation on EVERY graph update while drawer is open
  useEffect(() => {
    if (discoveryExpansionTaskId === null) {
      return;
    }

    const currentTask = getOwnRecordValue(graph.tasks, discoveryExpansionTaskId);
    if (currentTask !== undefined) {
      setDiscoveryTitleSnapshot(currentTask.title);
    }

    const externalSyncOccurred = lastExternalSyncSeq !== prevExternalSyncSeqRef.current;
    if (externalSyncOccurred) {
      prevExternalSyncSeqRef.current = lastExternalSyncSeq;
      setDrawerUndoBanner(null);
    }

    const wasLocalUndo = isLocalInDrawerUndoRef.current;
    if (wasLocalUndo) {
      isLocalInDrawerUndoRef.current = false;
    }

    setRows((prevRows) => {
      if (prevRows.length === 0) {
        return prevRows;
      }
      const reconciled = reconcileDiscoveryDraftRows(prevRows, graph, discoveryExpansionTaskId);
      if (reconciled.affectedNotices.length === 0) {
        return prevRows;
      }
      if (externalSyncOccurred && !wasLocalUndo) {
        setExternalSyncNotices(reconciled.affectedNotices);
        setWarningRowTempKeys((prevWarnings) => {
          const next = new Set(prevWarnings);
          for (const tempKey of reconciled.affectedRowTempKeys) {
            next.add(tempKey);
          }
          return next;
        });
      }
      return reconciled.rows;
    });
  }, [graph, discoveryExpansionTaskId, lastExternalSyncSeq]);

  const discoveryTask =
    discoveryExpansionTaskId !== null
      ? getOwnRecordValue(graph.tasks, discoveryExpansionTaskId)
      : undefined;
  const discoveryDerived =
    discoveryExpansionTaskId !== null
      ? getOwnRecordValue(derived.tasks, discoveryExpansionTaskId)
      : undefined;

  const isDiscoveryMissingOrCanceled =
    discoveryExpansionTaskId !== null &&
    (discoveryTask === undefined || discoveryTask.status === "canceled");
  const discoveryLostReason: "deleted" | "canceled" | null =
    discoveryExpansionTaskId === null
      ? null
      : discoveryTask === undefined
        ? "deleted"
        : discoveryTask.status === "canceled"
          ? "canceled"
          : null;

  const discoveryTitle = discoveryTask?.title ?? discoveryTitleSnapshot;
  const discoveryPriority: Priority =
    discoveryDerived?.effective_priority ?? discoveryTask?.priority ?? initialDefaults.priority;

  const inheritedSpaces = useMemo(() => {
    if (discoveryExpansionTaskId === null) return [];
    const seen = new Set<EntityId>();
    const list: { readonly id: EntityId; readonly title: string }[] = [];
    for (const edge of graph.edges.in_space) {
      if (edge.entity_id !== discoveryExpansionTaskId || seen.has(edge.space_id)) continue;
      const space = getOwnRecordValue(graph.spaces, edge.space_id);
      if (space !== undefined) {
        seen.add(space.id);
        list.push({ id: space.id, title: space.title });
      }
    }
    return list;
  }, [graph, discoveryExpansionTaskId]);

  const inheritedBundles = useMemo(() => {
    if (discoveryExpansionTaskId === null) return [];
    const seen = new Set<EntityId>();
    const list: { readonly id: EntityId; readonly title: string }[] = [];
    for (const edge of graph.edges.in_bundle) {
      if (edge.entity_id !== discoveryExpansionTaskId || seen.has(edge.bundle_id)) continue;
      const bundle = getOwnRecordValue(graph.bundles, edge.bundle_id);
      if (bundle !== undefined) {
        seen.add(bundle.id);
        list.push({ id: bundle.id, title: bundle.title });
      }
    }
    return list;
  }, [graph, discoveryExpansionTaskId]);

  const eligibleHoldDeliverables = useMemo(() => {
    if (discoveryExpansionTaskId === null) return [];
    return getEligibleHoldDeliverables(graph, discoveryExpansionTaskId);
  }, [graph, discoveryExpansionTaskId]);

  const downstreamDeliverableTitles = useMemo(
    () => eligibleHoldDeliverables.filter((d) => d.status !== "done").map((d) => d.title),
    [eligibleHoldDeliverables],
  );

  // Single-pass materialized previewGraph once per draft state
  const previewContext = useMemo(() => {
    if (discoveryExpansionTaskId === null) {
      return {
        previewGraph: graph,
        previewIdByTempKey: {},
        labelOverrides: {},
      };
    }
    return buildDiscoveryPreviewGraph(
      graph,
      discoveryExpansionTaskId,
      rows,
      previewTimestampRef.current,
      today,
    );
  }, [graph, discoveryExpansionTaskId, rows, today]);

  const closeOutEligibility = useMemo(() => {
    if (discoveryExpansionTaskId === null) {
      return { mode: "disabled" as const, disabledReason: null };
    }
    return getDiscoveryCloseOutEligibility(graph, derived, discoveryExpansionTaskId);
  }, [graph, derived, discoveryExpansionTaskId]);

  const validTitledRows = useMemo(() => rows.filter((row) => row.title.trim().length > 0), [rows]);
  const hasAnyTitledRow = validTitledRows.length > 0;
  const hasTypedContent =
    hasAnyTitledRow ||
    rows.some((row) => row.description.trim().length > 0) ||
    pendingContacts.length > 0;

  const isDirty = useMemo(() => {
    if (pendingContacts.length > 0 || rows.length > 1) {
      return true;
    }
    const first = rows[0];
    if (first === undefined) return false;
    return (
      first.kind !== "task" ||
      first.title.trim().length > 0 ||
      first.description.trim().length > 0 ||
      first.priority !== initialDefaults.priority ||
      first.executionType !== null ||
      first.ballInCourt !== "me" ||
      first.followUpDate !== null ||
      first.contactIds.length > 0 ||
      first.pendingContactTempIds.length > 0 ||
      first.fulfillsTargetIds.length > 0 ||
      first.fulfillsTempKeys.length > 0 ||
      first.prerequisiteForDeliverableIds.length > 0 ||
      first.dependsOnTempKeys.length > 0 ||
      first.dependsOnTargetIds.length > 0 ||
      first.wireExistingDependentDeliverableIds.length > 0 ||
      !sameIdOrderInsensitive(first.spaceIds, initialDefaults.spaceIds) ||
      !sameIdOrderInsensitive(first.bundleIds, initialDefaults.bundleIds)
    );
  }, [rows, pendingContacts, initialDefaults]);

  const isDirtyRef = useRef<boolean>(isDirty);
  isDirtyRef.current = isDirty;

  const effectiveMarkDone =
    closeOutEligibility.mode === "eligible" && (markDoneChoice ?? hasAnyTitledRow);

  const requestClose = useCallback(() => {
    if (isDirtyRef.current) {
      setShowDiscardConfirm(true);
      return;
    }
    closeDiscoveryExpansion();
  }, [closeDiscoveryExpansion]);

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  // Layer 4 capture-phase Escape (strictly guarded when Layer 5 picker is open) + Tab focus trap
  useModalDialogTrap({
    containerRef: dialogRef,
    enabled: discoveryExpansionTaskId !== null,
    suspended: activePicker !== null,
    initialFocus: "none",
    restoreFocus: false,
    onEscape: () => {
      if (showDiscardConfirmRef.current) {
        setShowDiscardConfirm(false);
        return;
      }
      requestCloseRef.current();
    },
  });

  const updateRow = useCallback(
    (tempKey: string, updater: (row: DiscoveryDraftRow) => DiscoveryDraftRow) => {
      setRows((prev) => prev.map((row) => (row.tempKey === tempKey ? updater(row) : row)));
      setSubmitError(null);
    },
    [],
  );

  const handleAddRow = (kind: "task" | "deliverable"): void => {
    if (discoveryExpansionTaskId === null) return;
    rowSeqRef.current += 1;
    const tempKey = `row_${rowSeqRef.current}`;
    const newRow = createInitialDiscoveryRow(
      graph,
      derived,
      discoveryExpansionTaskId,
      tempKey,
      kind,
    );
    setRows((prev) => [...prev, newRow]);
    window.setTimeout(() => {
      titleInputRefs.current.get(tempKey)?.focus();
    }, 0);
  };

  const handleRemoveRow = (tempKey: string): void => {
    if (discoveryExpansionTaskId === null) return;
    if (rows.length <= 1) {
      const resetRow = createInitialDiscoveryRow(
        graph,
        derived,
        discoveryExpansionTaskId,
        "row_1",
        "task",
      );
      rowSeqRef.current = 1;
      setRows([resetRow]);
      setTouchedTitleKeys(new Set());
      setSubmitAttempted(false);
      setSubmitError(null);
      return;
    }
    setRows((prev) => removeDiscoveryDraftRow(prev, tempKey));
    setWarningRowTempKeys((prev) => {
      if (!prev.has(tempKey)) return prev;
      const next = new Set(prev);
      next.delete(tempKey);
      return next;
    });
  };

  const handleSwitchRowKind = (tempKey: string, nextKind: "task" | "deliverable"): void => {
    setRows((prev) => switchDiscoveryRowKind(prev, tempKey, nextKind));
    setSubmitError(null);
  };

  const toggleMoreOptions = (tempKey: string): void => {
    setExpandedMoreKeys((prev) => {
      const next = new Set(prev);
      if (next.has(tempKey)) {
        next.delete(tempKey);
      } else {
        next.add(tempKey);
      }
      return next;
    });
  };

  const toggleCycleExplanation = (key: string, rowTempKey?: string): void => {
    setExpandedCycleKeys((prev) => {
      const next = new Set(prev);
      const willOpen = !next.has(key);
      if (willOpen) {
        next.add(key);
      } else {
        next.delete(key);
      }
      if (willOpen && rowTempKey !== undefined) {
        setExpandedMoreKeys((prevMore) => {
          if (prevMore.has(rowTempKey)) return prevMore;
          const nextMore = new Set(prevMore);
          nextMore.add(rowTempKey);
          return nextMore;
        });
      }
      return next;
    });
  };

  const handleInDrawerUndo = async (): Promise<void> => {
    isLocalInDrawerUndoRef.current = true;
    const undone = await undoLastAction();
    if (undone) {
      setDrawerUndoBanner(null);
    } else {
      isLocalInDrawerUndoRef.current = false;
    }
  };

  const handleSubmitExpansion = async (): Promise<void> => {
    if (discoveryExpansionTaskId === null || isDiscoveryMissingOrCanceled || isSubmitting) {
      return;
    }

    setSubmitAttempted(true);
    setSubmitError(null);

    const firstBlankRow = rows.find((row) => row.title.trim().length === 0);
    if (firstBlankRow !== undefined) {
      titleInputRefs.current.get(firstBlankRow.tempKey)?.focus();
      return;
    }

    setIsSubmitting(true);
    const result = await commitAtomicGraphChange(
      (currentGraph, ctx, currentToday) =>
        applyDiscoveryExpansionBatch(
          currentGraph,
          discoveryExpansionTaskId,
          rows,
          pendingContacts,
          effectiveMarkDone,
          ctx,
          currentToday,
        ),
      (output) => {
        const count = output.spawned_ids.length;
        const summary = `Expanded "${discoveryTitle}" into ${count} ${count === 1 ? "item" : "items"}${
          output.discovery_marked_done ? " & marked Done" : ""
        }`;

        const promotions: RefinementPromotionAction[] = [];
        for (const promotedId of output.transition_signals?.promoted_ready_ids ?? []) {
          const deliv = getOwnRecordValue(output.graph.deliverables, promotedId);
          if (deliv !== undefined) {
            promotions.push({
              label: `Mark "${deliv.title}" Done`,
              kind: "complete_entity",
              entityId: promotedId,
            });
            continue;
          }
          const task = getOwnRecordValue(output.graph.tasks, promotedId);
          if (task !== undefined) {
            promotions.push({
              label: `Mark "${task.title}" Done`,
              kind: "complete_entity",
              entityId: promotedId,
            });
            continue;
          }
          const gate = getOwnRecordValue(output.graph.gates, promotedId);
          if (gate !== undefined) {
            promotions.push({
              label: `Unlock "${gate.title}"`,
              kind: "unlock_gate",
              entityId: promotedId,
            });
          }
        }

        return {
          undoLabel: `Undo expansion of "${discoveryTitle}"`,
          refinement: {
            summary,
            targetEntityId: discoveryExpansionTaskId,
            targetEntityType: "task",
            showDatePresets: false,
            showNoteAction: false,
            promotions,
          },
        };
      },
    );
    setIsSubmitting(false);

    if (result.ok) {
      closeDiscoveryExpansion();
      return;
    }

    // Auto-expand any row whose collapsed fields might carry a validation error
    if (
      result.domainError?.code === "INVALID_FIELD" ||
      result.domainError?.code === "INVALID_DATE"
    ) {
      setExpandedMoreKeys(new Set(rows.map((r) => r.tempKey)));
    }

    setSubmitError({
      message:
        result.domainError !== undefined
          ? formatDiscoveryDomainError(result.domainError)
          : result.message,
      cycle: result.domainError?.code === "G_PREC_CYCLE" ? result.domainError.cycle : undefined,
    });
  };

  const handleStandaloneRescue = async (): Promise<void> => {
    if (isSubmitting || validTitledRows.length === 0) {
      return;
    }
    setSubmitError(null);
    setIsSubmitting(true);

    const result = await commitAtomicGraphChange(
      (currentGraph, ctx, currentToday) =>
        applyStandaloneDiscoveryRescue(currentGraph, rows, pendingContacts, ctx, currentToday),
      (output) => {
        const count = output.createdIds.length;
        const promotions: RefinementPromotionAction[] =
          count === 1 && output.createdIds[0] !== undefined
            ? [{ label: "Open", kind: "open_entity", entityId: output.createdIds[0] }]
            : [];
        return {
          undoLabel: "Undo standalone save",
          refinement: {
            summary: `Saved ${count} standalone ${count === 1 ? "item" : "items"}`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions,
          },
        };
      },
    );
    setIsSubmitting(false);

    if (result.ok) {
      closeDiscoveryExpansion();
      return;
    }

    setSubmitError({
      message:
        result.domainError !== undefined
          ? formatDiscoveryDomainError(result.domainError)
          : result.message,
      cycle: result.domainError?.code === "G_PREC_CYCLE" ? result.domainError.cycle : undefined,
    });
  };

  // Build Layer 5 PrecedenceCandidatePicker options for active Delivers / After picker
  const deliversPickerData = useMemo(() => {
    if (activePicker?.kind !== "delivers" || discoveryExpansionTaskId === null) {
      return null;
    }
    return buildDeliversPickerData(
      graph,
      rows,
      activePicker.rowTempKey,
      previewContext,
      eligibleHoldDeliverables,
    );
  }, [
    activePicker,
    discoveryExpansionTaskId,
    rows,
    previewContext,
    eligibleHoldDeliverables,
    graph,
  ]);

  const afterPickerData = useMemo(() => {
    if (activePicker?.kind !== "after" || discoveryExpansionTaskId === null) {
      return null;
    }
    return buildAfterPickerData(
      graph,
      discoveryExpansionTaskId,
      rows,
      activePicker.rowTempKey,
      previewContext,
    );
  }, [activePicker, discoveryExpansionTaskId, rows, previewContext, graph]);

  if (discoveryExpansionTaskId === null) {
    return null;
  }

  const allSpaces = Object.values(graph.spaces);
  const allBundles = Object.values(graph.bundles);
  const allContacts = Object.values(graph.contacts);

  const primaryButtonLabel = effectiveMarkDone
    ? `Save ${validTitledRows.length} ${validTitledRows.length === 1 ? "Item" : "Items"} & Mark Done`
    : `Save ${validTitledRows.length} Follow-up ${validTitledRows.length === 1 ? "Item" : "Items"}`;

  return (
    <div className={styles.backdrop}>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className={styles.backdropScrim}
        onClick={requestClose}
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={styles.dialog}
      >
        <div className={styles.header}>
          <div className={styles.headerTitleGroup}>
            <h2 id={titleId} className={styles.title}>
              Expand into Follow-up Work
            </h2>
          </div>
          <div className={styles.headerActions}>
            {aiAssistSlot !== undefined ? aiAssistSlot : null}
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Close discovery expansion"
              onClick={requestClose}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className={styles.body}>
          {/* Layer 4 Top Inline Banner for in-drawer Switch to Prerequisite Link / Unlink confirmation + Undo */}
          {drawerUndoBanner !== null ? (
            <div className={styles.statusBanner} role="status">
              <span>{drawerUndoBanner.message}</span>
              <div className={styles.bannerActions}>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => void handleInDrawerUndo()}
                >
                  <RotateCcw size={14} aria-hidden="true" />
                  <span>Undo</span>
                </button>
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label="Dismiss confirmation"
                  onClick={() => setDrawerUndoBanner(null)}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}

          {/* Standalone Draft Rescue Banner (Discovery Deleted or Canceled in Another Tab) */}
          {isDiscoveryMissingOrCanceled ? (
            <div className={styles.warningBanner} role="alert">
              <p className={styles.repairText}>
                {`"${discoveryTitle}" was ${
                  discoveryLostReason === "canceled" ? "canceled" : "deleted"
                } in another tab. ${
                  hasTypedContent
                    ? "Your drafted steps are still safe."
                    : "You can close this drawer safely."
                }`}
              </p>
              <div className={styles.bannerActions}>
                {hasTypedContent ? (
                  <button
                    type="button"
                    className={styles.primaryButton}
                    disabled={validTitledRows.length === 0 || isSubmitting}
                    onClick={() => void handleStandaloneRescue()}
                  >
                    Save {validTitledRows.length} {validTitledRows.length === 1 ? "Step" : "Steps"}{" "}
                    as Standalone Items
                  </button>
                ) : null}
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={closeDiscoveryExpansion}
                >
                  {hasTypedContent ? "Discard" : "Close"}
                </button>
              </div>
            </div>
          ) : null}

          {/* External SNAPSHOT_UPDATED Reconciliation Notice */}
          {externalSyncNotices.length > 0 ? (
            <div className={styles.warningBanner} role="status">
              <p className={styles.repairText}>
                Updated in another tab: {externalSyncNotices.join("; ")} — review before saving.
              </p>
              <div className={styles.bannerActions}>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => setExternalSyncNotices([])}
                >
                  Dismiss notice
                </button>
              </div>
            </div>
          ) : null}

          {/* Discard Confirmation Guard */}
          {showDiscardConfirm ? (
            <div
              className={styles.discardGuard}
              role="alertdialog"
              aria-labelledby={discardTitleId}
            >
              <p id={discardTitleId} className={styles.discardTitle}>
                Discard unsaved follow-up steps?
              </p>
              <p className={styles.discardCopy}>
                {pendingContacts.length > 0
                  ? `You have unsaved follow-up steps and ${pendingContacts.length} unsaved new ${
                      pendingContacts.length === 1 ? "contact" : "contacts"
                    }.`
                  : "Closing now will discard your drafted follow-up steps."}
              </p>
              <div className={styles.bannerActions}>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => setShowDiscardConfirm(false)}
                >
                  Keep Editing
                </button>
                <button
                  type="button"
                  className={styles.dangerButton}
                  onClick={() => {
                    setShowDiscardConfirm(false);
                    closeDiscoveryExpansion();
                  }}
                >
                  Discard Draft
                </button>
              </div>
            </div>
          ) : null}

          {/* Top Submit Error Banner */}
          {submitError !== null ? (
            submitError.cycle !== undefined ? (
              <CycleErrorBanner
                cycle={submitError.cycle}
                graph={previewContext.previewGraph}
                labelOverrides={previewContext.labelOverrides}
              />
            ) : (
              <div className={styles.errorBanner} role="alert">
                <span>{submitError.message}</span>
              </div>
            )
          ) : null}

          {/* Discovery Context Header Card */}
          <section className={styles.contextCard} aria-label="Discovery task context">
            <div className={styles.contextTitleRow}>
              <span className={styles.contextTitle}>{discoveryTitle}</span>
              <span className={`${styles.priorityBadge} ${priorityClassName(discoveryPriority)}`}>
                {PRIORITY_LABELS[discoveryPriority].short}
              </span>
            </div>

            {inheritedSpaces.length > 0 || inheritedBundles.length > 0 ? (
              <div className={styles.contextMetaRow}>
                {inheritedSpaces.map((space) => (
                  <span key={space.id} className={styles.metaPill}>
                    {space.title}
                  </span>
                ))}
                {inheritedBundles.map((bundle) => (
                  <span key={bundle.id} className={styles.metaPill}>
                    {bundle.title}
                  </span>
                ))}
              </div>
            ) : null}

            {downstreamDeliverableTitles.length > 0 ? (
              <p className={styles.contextDownstream}>
                Downstream deliverables waiting on this research:{" "}
                {downstreamDeliverableTitles.join(", ")}
              </p>
            ) : null}
          </section>

          {/* Legacy discovery --FULFILLS--> Deliverable Repair Callout */}
          {!isDiscoveryMissingOrCanceled ? (
            <DiscoveryFulfillsRepairBanner
              discoveryId={discoveryExpansionTaskId}
              presentation="drawer"
              onConverted={(deliverableTitle) =>
                setDrawerUndoBanner({
                  message: `Switched to prerequisite for "${deliverableTitle}"`,
                })
              }
              onUnlinked={(deliverableTitle) =>
                setDrawerUndoBanner({
                  message: `Unlinked from "${deliverableTitle}"`,
                })
              }
            />
          ) : null}

          {/* Dynamic 1-to-N Follow-up Row Builder */}
          <div className={styles.rowsList}>
            {rows.map((row, rowIndex) => {
              const titleError =
                (touchedTitleKeys.has(row.tempKey) || submitAttempted) &&
                row.title.trim().length === 0
                  ? "Step title is required (or remove this step)."
                  : null;
              return (
                <DiscoveryDraftRowCard
                  key={row.tempKey}
                  graph={graph}
                  today={today}
                  isDesktop={isDesktop}
                  discoveryTitle={discoveryTitle}
                  rows={rows}
                  row={row}
                  rowIndex={rowIndex}
                  pendingContacts={pendingContacts}
                  initialDefaults={initialDefaults}
                  previewContext={previewContext}
                  eligibleHoldDeliverables={eligibleHoldDeliverables}
                  hasSpaces={allSpaces.length > 0}
                  hasBundles={allBundles.length > 0}
                  titleError={titleError}
                  isMoreExpanded={expandedMoreKeys.has(row.tempKey)}
                  hasSyncWarning={warningRowTempKeys.has(row.tempKey)}
                  dismissedHints={dismissedHints}
                  expandedCycleKeys={expandedCycleKeys}
                  onTitleInputRef={(el) => {
                    if (el !== null) {
                      titleInputRefs.current.set(row.tempKey, el);
                      if (rowIndex === 0) {
                        firstTitleInputRef.current = el;
                      }
                    } else {
                      titleInputRefs.current.delete(row.tempKey);
                    }
                  }}
                  onTitleBlur={() =>
                    setTouchedTitleKeys((prev) => {
                      if (prev.has(row.tempKey)) return prev;
                      const next = new Set(prev);
                      next.add(row.tempKey);
                      return next;
                    })
                  }
                  onSwitchRowKind={(nextKind) => handleSwitchRowKind(row.tempKey, nextKind)}
                  onRemoveRow={() => handleRemoveRow(row.tempKey)}
                  onUpdateRow={(updater) => updateRow(row.tempKey, updater)}
                  onConvertRows={setRows}
                  onDismissHint={(hintKey) =>
                    setDismissedHints((prev) => {
                      const next = new Set(prev);
                      next.add(hintKey);
                      return next;
                    })
                  }
                  onToggleMoreOptions={() => toggleMoreOptions(row.tempKey)}
                  onToggleCycleExplanation={toggleCycleExplanation}
                  onSetActivePicker={setActivePicker}
                />
              );
            })}
          </div>

          <div className={styles.addRowToolbar}>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => handleAddRow("task")}
            >
              <Plus size={16} aria-hidden="true" />
              <span>+ Add Task</span>
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => handleAddRow("deliverable")}
            >
              <Plus size={16} aria-hidden="true" />
              <span>+ Add Deliverable</span>
            </button>
          </div>
        </div>

        {/* Sticky Footer with Close-Out Guard & Primary Save */}
        <div className={styles.footer}>
          {!isDiscoveryMissingOrCanceled ? (
            <div className={styles.closeOutBlock}>
              {closeOutEligibility.mode === "already_done" ? (
                <p className={styles.closeOutNote}>
                  {`"${discoveryTitle}" is already Done — new items will link as follow-ups.`}
                </p>
              ) : (
                <>
                  <label
                    className={`${styles.closeOutLabel} ${
                      closeOutEligibility.mode === "disabled" ? styles.closeOutLabelDisabled : ""
                    }`}
                  >
                    <input
                      type="checkbox"
                      className={styles.holdCheckbox}
                      disabled={closeOutEligibility.mode === "disabled"}
                      checked={effectiveMarkDone}
                      onChange={(event) => setMarkDoneChoice(event.target.checked)}
                    />
                    <span>{`Mark "${discoveryTitle}" Done on save`}</span>
                  </label>
                  {closeOutEligibility.mode === "disabled" &&
                  closeOutEligibility.disabledReason !== null ? (
                    <p className={styles.closeOutNote}>{closeOutEligibility.disabledReason}</p>
                  ) : null}
                </>
              )}
            </div>
          ) : null}

          <div className={styles.footerActions}>
            <button type="button" className={styles.secondaryButton} onClick={requestClose}>
              Cancel
            </button>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={!hasAnyTitledRow || isDiscoveryMissingOrCanceled || isSubmitting}
              onClick={() => void handleSubmitExpansion()}
            >
              {primaryButtonLabel}
            </button>
          </div>
        </div>
      </div>

      <DiscoveryLayer5Pickers
        activePicker={activePicker}
        rows={rows}
        previewContext={previewContext}
        deliversPickerData={deliversPickerData}
        afterPickerData={afterPickerData}
        allContacts={allContacts}
        allSpaces={allSpaces}
        allBundles={allBundles}
        pendingContacts={pendingContacts}
        preservedContactStagedIds={preservedContactStagedIds}
        nextContactTempId={() => {
          contactSeqRef.current += 1;
          return `pending_contact_${contactSeqRef.current}`;
        }}
        onUpdateRow={updateRow}
        onSetPendingContacts={setPendingContacts}
        onSetPreservedContactStagedIds={setPreservedContactStagedIds}
        onSetActivePicker={setActivePicker}
      />
    </div>
  );
}

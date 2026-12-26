import { AlertTriangle, Check, ChevronDown, ChevronRight, Plus, RotateCcw, X } from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type CandidateEdgeCheck,
  type CycleDiagnostic,
  checkCandidateEdge,
  type EntityId,
  type ExecutionType,
  getEntityTitle,
  getOwnRecordValue,
  type IsoTimestamp,
  type Priority,
  type TaskBallInCourt,
} from "../../domain";
import { InlineNewContactForm } from "../capture/InlineNewContactForm";
import type { PendingContactDraft } from "../capture/types";
import { BALL_IN_COURT_LABELS, EXECUTION_TYPE_LABELS, PRIORITY_LABELS } from "../format/labels";
import { CycleErrorBanner } from "../precedence/CycleErrorBanner";
import {
  type PrecedenceCandidateOption,
  PrecedenceCandidatePicker,
} from "../precedence/PrecedenceCandidatePicker";
import { type RefinementPromotionAction, useCasaOpsApp, useIsDesktop } from "../state/context";
import styles from "./DiscoveryExpansionDrawer.module.css";
import { DiscoveryFulfillsRepairBanner } from "./DiscoveryFulfillsRepairBanner";
import {
  addDaysToIsoDate,
  applyDiscoveryExpansionBatch,
  applyStandaloneDiscoveryRescue,
  buildDiscoveryPreviewGraph,
  checkTaskDeliversToPrerequisiteConversion,
  convertTaskDeliversToPrerequisite,
  countCollapsedNonDefaultFields,
  createInitialDiscoveryRow,
  type DiscoveryDraftRow,
  formatDiscoveryDomainError,
  getDiscoveryCloseOutEligibility,
  getEligibleHoldDeliverables,
  getInheritedHoldTaskTitles,
  reconcileDiscoveryDraftRows,
  removeDiscoveryDraftRow,
  switchDiscoveryRowKind,
} from "./discoveryExpansionLogic";

export interface DiscoveryExpansionDrawerProps {
  readonly aiAssistSlot?: React.ReactNode;
}

type ActivePickerState =
  | { readonly kind: "delivers"; readonly rowTempKey: string }
  | { readonly kind: "after"; readonly rowTempKey: string }
  | {
      readonly kind: "contact";
      readonly rowTempKey: string;
      readonly mode: "list" | "new" | "edit";
      readonly editingTempId?: string;
    }
  | { readonly kind: "space"; readonly rowTempKey: string }
  | { readonly kind: "bundle"; readonly rowTempKey: string };

interface DrawerUndoBannerState {
  readonly message: string;
}

interface SubmitErrorState {
  readonly message: string;
  readonly cycle?: CycleDiagnostic;
}

const EXECUTION_TYPES: readonly ExecutionType[] = [
  "diy",
  "outreach",
  "purchase",
  "vendor",
  "coordination",
  "discovery",
];

const PRIORITIES: readonly Priority[] = ["P0", "P1", "P2", "P3"];

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const ALLOWED_CHECK: CandidateEdgeCheck = { allowed: true };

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

function sameIdOrderInsensitive(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  if (setA.size !== b.length) return false;
  for (const item of b) {
    if (!setA.has(item)) return false;
  }
  return true;
}

function statusDisplayLabel(status: string): string {
  switch (status) {
    case "todo":
      return "To Do";
    case "in_progress":
      return "In Progress";
    case "planned":
      return "Planned";
    case "deferred":
      return "Paused";
    case "done":
      return "Done";
    case "locked":
      return "Locked";
    case "unlocked":
      return "Unlocked";
    default:
      return status;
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
  const [pickerSearch, setPickerSearch] = useState<string>("");
  const [drawerUndoBanner, setDrawerUndoBanner] = useState<DrawerUndoBannerState | null>(null);
  const [externalSyncNotices, setExternalSyncNotices] = useState<readonly string[]>([]);
  const [warningRowTempKeys, setWarningRowTempKeys] = useState<ReadonlySet<string>>(new Set());
  const [submitError, setSubmitError] = useState<SubmitErrorState | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState<boolean>(false);

  // Refs for stable capture-phase Escape handler
  const activePickerRef = useRef<ActivePickerState | null>(null);
  activePickerRef.current = activePicker;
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
    setPickerSearch("");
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
  useEffect(() => {
    if (discoveryExpansionTaskId === null) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      // Never intercept keyboard events while a Layer 5 picker/sheet is open
      if (activePickerRef.current !== null) {
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (showDiscardConfirmRef.current) {
          setShowDiscardConfirm(false);
          return;
        }
        requestCloseRef.current();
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
        const activeInside =
          document.activeElement !== null && dialogRef.current.contains(document.activeElement);

        if (!activeInside) {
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
  }, [discoveryExpansionTaskId]);

  // Capture-phase Escape for simple Layer 5 sheets (Contact list, Space, Bundle)
  const isSimpleLayer5Open =
    activePicker !== null &&
    (activePicker.kind === "space" ||
      activePicker.kind === "bundle" ||
      (activePicker.kind === "contact" && activePicker.mode === "list"));

  useEffect(() => {
    if (!isSimpleLayer5Open) {
      return;
    }
    const handleLayer5KeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setActivePicker(null);
        setPickerSearch("");
      }
    };
    window.addEventListener("keydown", handleLayer5KeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleLayer5KeyDown, true);
    };
  }, [isSimpleLayer5Open]);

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
    const row = rows.find((r) => r.tempKey === activePicker.rowTempKey);
    if (row === undefined || row.kind !== "task") return null;
    const rowPreviewId = previewContext.previewIdByTempKey[row.tempKey];
    if (rowPreviewId === undefined) return null;

    const options: PrecedenceCandidateOption[] = [];
    const previewIdToTempKey = new Map<EntityId, string>();

    // (a) Newly drafted Deliverable rows at top with "New" pill
    for (let i = 0; i < rows.length; i += 1) {
      const candidateRow = rows[i];
      if (candidateRow === undefined || candidateRow.kind !== "deliverable") continue;
      const candidatePreviewId = previewContext.previewIdByTempKey[candidateRow.tempKey];
      if (candidatePreviewId === undefined) continue;
      previewIdToTempKey.set(candidatePreviewId, candidateRow.tempKey);
      const isSelected = row.fulfillsTempKeys.includes(candidateRow.tempKey);
      const check = isSelected
        ? ALLOWED_CHECK
        : checkCandidateEdge(previewContext.previewGraph, {
            type: "fulfills",
            task_id: rowPreviewId,
            deliverable_id: candidatePreviewId,
          });
      options.push({
        id: candidatePreviewId,
        entityType: "deliverable",
        title: candidateRow.title.trim() || `Step #${i + 1} (Untitled)`,
        statusLabel: "Draft Deliverable",
        badgeText: "New",
        check,
        isSelected,
      });
    }

    // (b) Existing active deliverables (downstream deliverables pinned first) + (c) done deliverables collapsed
    const downstreamIds = new Set(eligibleHoldDeliverables.map((d) => d.id));
    const allExisting = Object.values(graph.deliverables).filter((d) => d.status !== "canceled");
    const pinnedActive = allExisting.filter((d) => d.status !== "done" && downstreamIds.has(d.id));
    const otherActive = allExisting.filter((d) => d.status !== "done" && !downstreamIds.has(d.id));
    const doneDeliverables = allExisting.filter((d) => d.status === "done");

    for (const deliv of [...pinnedActive, ...otherActive, ...doneDeliverables]) {
      const isSelected = row.fulfillsTargetIds.includes(deliv.id);
      const check = isSelected
        ? ALLOWED_CHECK
        : checkCandidateEdge(previewContext.previewGraph, {
            type: "fulfills",
            task_id: rowPreviewId,
            deliverable_id: deliv.id,
          });
      options.push({
        id: deliv.id,
        entityType: "deliverable",
        title: deliv.title,
        statusLabel: statusDisplayLabel(deliv.status),
        isResolved: deliv.status === "done",
        badgeText: downstreamIds.has(deliv.id) && deliv.status !== "done" ? "Related" : undefined,
        check,
        isSelected,
      });
    }

    return { row, options, previewIdToTempKey };
  }, [
    activePicker,
    discoveryExpansionTaskId,
    rows,
    previewContext,
    eligibleHoldDeliverables,
    graph.deliverables,
  ]);

  const afterPickerData = useMemo(() => {
    if (activePicker?.kind !== "after" || discoveryExpansionTaskId === null) {
      return null;
    }
    const row = rows.find((r) => r.tempKey === activePicker.rowTempKey);
    if (row === undefined) return null;
    const rowPreviewId = previewContext.previewIdByTempKey[row.tempKey];
    if (rowPreviewId === undefined) return null;

    const options: PrecedenceCandidateOption[] = [];
    const previewIdToTempKey = new Map<EntityId, string>();

    // Other draft rows in this drawer
    for (let i = 0; i < rows.length; i += 1) {
      const other = rows[i];
      if (other === undefined || other.tempKey === row.tempKey) continue;
      const otherPreviewId = previewContext.previewIdByTempKey[other.tempKey];
      if (otherPreviewId === undefined) continue;
      previewIdToTempKey.set(otherPreviewId, other.tempKey);
      const isSelected = row.dependsOnTempKeys.includes(other.tempKey);
      const check = isSelected
        ? ALLOWED_CHECK
        : checkCandidateEdge(previewContext.previewGraph, {
            type: "depends_on",
            from_id: rowPreviewId,
            to_id: otherPreviewId,
          });
      options.push({
        id: otherPreviewId,
        entityType: other.kind,
        title: other.title.trim() || `Step #${i + 1} (Untitled)`,
        statusLabel: other.kind === "task" ? "Draft Task" : "Draft Deliverable",
        badgeText: `Step #${i + 1}`,
        check,
        isSelected,
      });
    }

    // Existing blockable entities (Tasks, Deliverables, Gates; exclude discoveryId and canceled)
    for (const deliv of Object.values(graph.deliverables)) {
      if (deliv.status === "canceled") continue;
      const isSelected = row.dependsOnTargetIds.includes(deliv.id);
      const check = isSelected
        ? ALLOWED_CHECK
        : checkCandidateEdge(previewContext.previewGraph, {
            type: "depends_on",
            from_id: rowPreviewId,
            to_id: deliv.id,
          });
      options.push({
        id: deliv.id,
        entityType: "deliverable",
        title: deliv.title,
        statusLabel: statusDisplayLabel(deliv.status),
        isResolved: deliv.status === "done",
        check,
        isSelected,
      });
    }

    for (const gate of Object.values(graph.gates)) {
      const isSelected = row.dependsOnTargetIds.includes(gate.id);
      const check = isSelected
        ? ALLOWED_CHECK
        : checkCandidateEdge(previewContext.previewGraph, {
            type: "depends_on",
            from_id: rowPreviewId,
            to_id: gate.id,
          });
      options.push({
        id: gate.id,
        entityType: "gate",
        title: gate.title,
        statusLabel: statusDisplayLabel(gate.status),
        isResolved: gate.status === "unlocked",
        check,
        isSelected,
      });
    }

    for (const task of Object.values(graph.tasks)) {
      if (task.id === discoveryExpansionTaskId || task.status === "canceled") continue;
      const isSelected = row.dependsOnTargetIds.includes(task.id);
      const check = isSelected
        ? ALLOWED_CHECK
        : checkCandidateEdge(previewContext.previewGraph, {
            type: "depends_on",
            from_id: rowPreviewId,
            to_id: task.id,
          });
      options.push({
        id: task.id,
        entityType: "task",
        title: task.title,
        statusLabel: statusDisplayLabel(task.status),
        isResolved: task.status === "done",
        check,
        isSelected,
      });
    }

    return { row, options, previewIdToTempKey };
  }, [
    activePicker,
    discoveryExpansionTaskId,
    rows,
    previewContext,
    graph.deliverables,
    graph.gates,
    graph.tasks,
  ]);

  if (discoveryExpansionTaskId === null) {
    return null;
  }

  const allSpaces = Object.values(graph.spaces);
  const allBundles = Object.values(graph.bundles);
  const allContacts = Object.values(graph.contacts);

  const primaryButtonLabel = effectiveMarkDone
    ? `Save ${validTitledRows.length} ${validTitledRows.length === 1 ? "Item" : "Items"} & Mark Done`
    : `Save ${validTitledRows.length} Follow-up ${validTitledRows.length === 1 ? "Item" : "Items"}`;

  const renderSpaceAndBundleControls = (row: DiscoveryDraftRow, rowIndex: number) => (
    <div className={styles.controlsRow}>
      <div className={styles.chipList}>
        {row.spaceIds.map((spaceId) => {
          const space = getOwnRecordValue(graph.spaces, spaceId);
          if (space === undefined) return null;
          return (
            <span key={spaceId} className={styles.chip}>
              <span>Space: {space.title}</span>
              <button
                type="button"
                className={styles.chipRemoveButton}
                aria-label={`Remove Space ${space.title} from Step #${rowIndex + 1}`}
                onClick={() =>
                  updateRow(row.tempKey, (r) => ({
                    ...r,
                    spaceIds: r.spaceIds.filter((id) => id !== spaceId),
                  }))
                }
              >
                <X size={13} aria-hidden="true" />
              </button>
            </span>
          );
        })}
        {allSpaces.length > 0 ? (
          <button
            type="button"
            className={styles.chipButton}
            onClick={() => {
              setPickerSearch("");
              setActivePicker({ kind: "space", rowTempKey: row.tempKey });
            }}
          >
            + Space
          </button>
        ) : null}

        {row.bundleIds.map((bundleId) => {
          const bundle = getOwnRecordValue(graph.bundles, bundleId);
          if (bundle === undefined) return null;
          return (
            <span key={bundleId} className={styles.chip}>
              <span>Bundle: {bundle.title}</span>
              <button
                type="button"
                className={styles.chipRemoveButton}
                aria-label={`Remove Bundle ${bundle.title} from Step #${rowIndex + 1}`}
                onClick={() =>
                  updateRow(row.tempKey, (r) => ({
                    ...r,
                    bundleIds: r.bundleIds.filter((id) => id !== bundleId),
                  }))
                }
              >
                <X size={13} aria-hidden="true" />
              </button>
            </span>
          );
        })}
        {allBundles.length > 0 ? (
          <button
            type="button"
            className={styles.chipButton}
            onClick={() => {
              setPickerSearch("");
              setActivePicker({ kind: "bundle", rowTempKey: row.tempKey });
            }}
          >
            + Bundle
          </button>
        ) : null}
      </div>
    </div>
  );

  const renderAfterControls = (row: DiscoveryDraftRow, rowIndex: number) => {
    const prevRow = rowIndex > 0 ? rows[rowIndex - 1] : undefined;
    const rowPreviewId = previewContext.previewIdByTempKey[row.tempKey];
    const prevPreviewId =
      prevRow !== undefined ? previewContext.previewIdByTempKey[prevRow.tempKey] : undefined;
    const isAfterPrevSelected =
      prevRow !== undefined && row.dependsOnTempKeys.includes(prevRow.tempKey);

    const afterPrevCheck: CandidateEdgeCheck =
      prevRow === undefined ||
      rowPreviewId === undefined ||
      prevPreviewId === undefined ||
      isAfterPrevSelected
        ? ALLOWED_CHECK
        : checkCandidateEdge(previewContext.previewGraph, {
            type: "depends_on",
            from_id: rowPreviewId,
            to_id: prevPreviewId,
          });
    const afterPrevCycleKey = `after_prev:${row.tempKey}`;
    const isAfterPrevExpanded = expandedCycleKeys.has(afterPrevCycleKey);

    return (
      <div className={styles.fieldGroup}>
        <div className={styles.chipList}>
          {prevRow !== undefined ? (
            <button
              type="button"
              className={`${styles.chipButton} ${
                isAfterPrevSelected ? styles.chipButtonActive : ""
              } ${!afterPrevCheck.allowed ? styles.chipButtonDisabled : ""}`}
              aria-pressed={afterPrevCheck.allowed ? isAfterPrevSelected : undefined}
              aria-disabled={!afterPrevCheck.allowed ? "true" : undefined}
              onClick={() => {
                if (!afterPrevCheck.allowed) {
                  toggleCycleExplanation(afterPrevCycleKey, row.tempKey);
                  return;
                }
                updateRow(row.tempKey, (r) => ({
                  ...r,
                  dependsOnTempKeys: isAfterPrevSelected
                    ? r.dependsOnTempKeys.filter((k) => k !== prevRow.tempKey)
                    : [...r.dependsOnTempKeys, prevRow.tempKey],
                }));
              }}
            >
              After #{rowIndex}
            </button>
          ) : null}

          <button
            type="button"
            className={styles.chipButton}
            onClick={() => setActivePicker({ kind: "after", rowTempKey: row.tempKey })}
          >
            {rowIndex > 0 ? "More dependencies…" : "After…"}
          </button>

          {row.dependsOnTempKeys.map((depKey) => {
            const depIdx = rows.findIndex((r) => r.tempKey === depKey);
            const depRow = depIdx >= 0 ? rows[depIdx] : undefined;
            if (depRow === undefined) return null;
            const depLabel = depRow.title.trim() || `Step #${depIdx + 1}`;
            return (
              <span key={depKey} className={styles.chip}>
                <span>After: {depLabel}</span>
                <button
                  type="button"
                  className={styles.chipRemoveButton}
                  aria-label={`Remove dependency ${depLabel}`}
                  onClick={() =>
                    updateRow(row.tempKey, (r) => ({
                      ...r,
                      dependsOnTempKeys: r.dependsOnTempKeys.filter((k) => k !== depKey),
                    }))
                  }
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </span>
            );
          })}

          {row.dependsOnTargetIds.map((targetId) => {
            const label = getEntityTitle(graph, targetId);
            if (label === null) return null;
            return (
              <span key={targetId} className={styles.chip}>
                <span>After: {label}</span>
                <button
                  type="button"
                  className={styles.chipRemoveButton}
                  aria-label={`Remove dependency ${label}`}
                  onClick={() =>
                    updateRow(row.tempKey, (r) => ({
                      ...r,
                      dependsOnTargetIds: r.dependsOnTargetIds.filter((id) => id !== targetId),
                    }))
                  }
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </span>
            );
          })}
        </div>

        {!afterPrevCheck.allowed && isAfterPrevExpanded && afterPrevCheck.cycle !== undefined ? (
          <CycleErrorBanner
            cycle={afterPrevCheck.cycle}
            graph={previewContext.previewGraph}
            labelOverrides={previewContext.labelOverrides}
            compact
          />
        ) : null}
      </div>
    );
  };

  const renderCheckInDateControl = (row: DiscoveryDraftRow, rowIndex: number) => (
    <div className={styles.compactField}>
      <label htmlFor={`checkin-${row.tempKey}`} className={styles.label}>
        Check-In Date
      </label>
      <div className={styles.controlsRow}>
        <button
          type="button"
          className={styles.chipButton}
          onClick={() =>
            updateRow(row.tempKey, (r) => ({ ...r, followUpDate: addDaysToIsoDate(today, 2) }))
          }
        >
          +2d
        </button>
        <button
          type="button"
          className={styles.chipButton}
          onClick={() =>
            updateRow(row.tempKey, (r) => ({ ...r, followUpDate: addDaysToIsoDate(today, 7) }))
          }
        >
          +1w
        </button>
        <input
          id={`checkin-${row.tempKey}`}
          type="date"
          aria-label={`Step #${rowIndex + 1} check-in date`}
          className={styles.input}
          value={row.followUpDate ?? ""}
          onChange={(event) => {
            const nextVal = event.target.value.trim();
            updateRow(row.tempKey, (r) => ({
              ...r,
              followUpDate: nextVal.length > 0 ? nextVal : null,
            }));
          }}
        />
        {row.followUpDate !== null ? (
          <button
            type="button"
            className={styles.chipButton}
            onClick={() => updateRow(row.tempKey, (r) => ({ ...r, followUpDate: null }))}
          >
            Clear
          </button>
        ) : null}
      </div>
    </div>
  );

  const renderTaskContactsControl = (row: DiscoveryDraftRow, rowIndex: number) => (
    <div className={styles.chipList}>
      {row.contactIds.map((contactId) => {
        const contact = getOwnRecordValue(graph.contacts, contactId);
        if (contact === undefined) return null;
        return (
          <span key={contactId} className={styles.chip}>
            <span>{contact.name}</span>
            <button
              type="button"
              className={styles.chipRemoveButton}
              aria-label={`Remove contact ${contact.name} from Step #${rowIndex + 1}`}
              onClick={() =>
                updateRow(row.tempKey, (r) => ({
                  ...r,
                  contactIds: r.contactIds.filter((id) => id !== contactId),
                }))
              }
            >
              <X size={13} aria-hidden="true" />
            </button>
          </span>
        );
      })}

      {row.pendingContactTempIds.map((tempId) => {
        const draft = pendingContacts.find((c) => c.tempId === tempId);
        if (draft === undefined) return null;
        return (
          <span key={tempId} className={styles.chip}>
            <button
              type="button"
              className={styles.chipRemoveButton}
              style={{ width: "auto", padding: "0 4px", color: "inherit" }}
              onClick={() =>
                setActivePicker({
                  kind: "contact",
                  rowTempKey: row.tempKey,
                  mode: "edit",
                  editingTempId: tempId,
                })
              }
            >
              New: {draft.name}
            </button>
            <button
              type="button"
              className={styles.chipRemoveButton}
              aria-label={`Remove new contact ${draft.name} from Step #${rowIndex + 1}`}
              onClick={() =>
                updateRow(row.tempKey, (r) => ({
                  ...r,
                  pendingContactTempIds: r.pendingContactTempIds.filter((id) => id !== tempId),
                }))
              }
            >
              <X size={13} aria-hidden="true" />
            </button>
          </span>
        );
      })}

      <button
        type="button"
        className={styles.chipButton}
        onClick={() => {
          setPickerSearch("");
          setActivePicker({ kind: "contact", rowTempKey: row.tempKey, mode: "list" });
        }}
      >
        + Contact
      </button>
    </div>
  );

  const renderNotesField = (row: DiscoveryDraftRow, rowIndex: number) => (
    <div className={styles.fieldGroup}>
      <label htmlFor={`notes-${row.tempKey}`} className={styles.label}>
        Notes
      </label>
      <textarea
        id={`notes-${row.tempKey}`}
        rows={2}
        aria-label={`Step #${rowIndex + 1} notes`}
        className={styles.textarea}
        placeholder="Optional scope notes or details..."
        value={row.description}
        onChange={(event) =>
          updateRow(row.tempKey, (r) => ({ ...r, description: event.target.value }))
        }
      />
    </div>
  );

  const renderPrioritySelect = (row: DiscoveryDraftRow, rowIndex: number) => (
    <div className={styles.compactField}>
      <label htmlFor={`priority-${row.tempKey}`} className={styles.label}>
        Priority
      </label>
      <select
        id={`priority-${row.tempKey}`}
        aria-label={`Step #${rowIndex + 1} priority`}
        className={styles.select}
        value={row.priority}
        onChange={(event) =>
          updateRow(row.tempKey, (r) => ({ ...r, priority: event.target.value as Priority }))
        }
      >
        {PRIORITIES.map((p) => (
          <option key={p} value={p}>
            {PRIORITY_LABELS[p].full}
          </option>
        ))}
      </select>
    </div>
  );

  const renderTurnToggle = (row: DiscoveryDraftRow) => (
    <div className={styles.compactField}>
      <span className={styles.label}>Turn</span>
      <div className={styles.controlsRow}>
        {(["me", "external"] as readonly TaskBallInCourt[]).map((owner) => (
          <button
            key={owner}
            type="button"
            className={`${styles.chipButton} ${
              row.ballInCourt === owner ? styles.chipButtonActive : ""
            }`}
            aria-pressed={row.ballInCourt === owner}
            onClick={() => updateRow(row.tempKey, (r) => ({ ...r, ballInCourt: owner }))}
          >
            {BALL_IN_COURT_LABELS[owner]}
          </button>
        ))}
      </div>
    </div>
  );

  const renderDiscoveryOutreachHints = (row: DiscoveryDraftRow) => {
    if (
      row.kind !== "task" ||
      (row.executionType !== "discovery" && row.executionType !== "outreach")
    ) {
      return null;
    }
    const rowPreviewId = previewContext.previewIdByTempKey[row.tempKey];
    if (rowPreviewId === undefined) return null;

    const hintTargets: Array<{
      readonly key: string;
      readonly title: string;
      readonly previewOrEntityId: EntityId;
      readonly convertTarget:
        | { readonly kind: "draft_deliverable"; readonly tempKey: string }
        | { readonly kind: "existing_deliverable"; readonly deliverableId: EntityId };
    }> = [];

    for (const delivKey of row.fulfillsTempKeys) {
      const idx = rows.findIndex((r) => r.tempKey === delivKey);
      const delivRow = idx >= 0 ? rows[idx] : undefined;
      const delivPreviewId = previewContext.previewIdByTempKey[delivKey];
      if (delivRow === undefined || delivPreviewId === undefined) continue;
      const hintKey = `${row.tempKey}:temp:${delivKey}`;
      if (dismissedHints.has(hintKey)) continue;
      hintTargets.push({
        key: hintKey,
        title: delivRow.title.trim() || `Step #${idx + 1} (Untitled)`,
        previewOrEntityId: delivPreviewId,
        convertTarget: { kind: "draft_deliverable", tempKey: delivKey },
      });
    }

    for (const delivId of row.fulfillsTargetIds) {
      const deliv = getOwnRecordValue(graph.deliverables, delivId);
      if (deliv === undefined) continue;
      const hintKey = `${row.tempKey}:existing:${delivId}`;
      if (dismissedHints.has(hintKey)) continue;
      hintTargets.push({
        key: hintKey,
        title: deliv.title,
        previewOrEntityId: delivId,
        convertTarget: { kind: "existing_deliverable", deliverableId: delivId },
      });
    }

    if (hintTargets.length === 0) return null;

    return (
      <div className={styles.modelingHint}>
        {hintTargets.map((target) => {
          const check = checkTaskDeliversToPrerequisiteConversion(
            previewContext.previewGraph,
            rowPreviewId,
            target.previewOrEntityId,
          );
          return (
            <div key={target.key} className={styles.repairItem}>
              <p className={styles.modelingHintText}>
                {`${EXECUTION_TYPE_LABELS[row.executionType ?? "tbd"]} tasks usually happen before delivering "${target.title}". Switch to a prerequisite link instead?`}
              </p>
              <div className={styles.repairActions}>
                <button
                  type="button"
                  className={styles.primaryButton}
                  disabled={!check.allowed}
                  onClick={() =>
                    setRows((prev) =>
                      convertTaskDeliversToPrerequisite(prev, row.tempKey, target.convertTarget),
                    )
                  }
                >
                  Switch to Prerequisite
                </button>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() =>
                    setDismissedHints((prev) => {
                      const next = new Set(prev);
                      next.add(target.key);
                      return next;
                    })
                  }
                >
                  Keep as delivery step
                </button>
              </div>
              {!check.allowed && check.cycle !== undefined ? (
                <CycleErrorBanner
                  cycle={check.cycle}
                  graph={previewContext.previewGraph}
                  labelOverrides={previewContext.labelOverrides}
                  compact
                />
              ) : null}
            </div>
          );
        })}
      </div>
    );
  };

  const renderDeliverableHoldControls = (row: DiscoveryDraftRow) => {
    if (eligibleHoldDeliverables.length === 0) {
      return null;
    }
    const rowPreviewId = previewContext.previewIdByTempKey[row.tempKey];

    return (
      <div className={styles.holdSection}>
        {eligibleHoldDeliverables.map((deliv) => {
          if (deliv.status === "done") {
            return (
              <div key={deliv.id} className={styles.holdItem}>
                <label className={`${styles.holdLabel} ${styles.holdLabelDisabled}`}>
                  <input
                    type="checkbox"
                    className={styles.holdCheckbox}
                    disabled
                    checked={false}
                    readOnly
                  />
                  <span>{deliv.title} — Already completed</span>
                </label>
              </div>
            );
          }

          const isChecked = row.wireExistingDependentDeliverableIds.includes(deliv.id);
          const holdCheck: CandidateEdgeCheck =
            isChecked || rowPreviewId === undefined
              ? ALLOWED_CHECK
              : checkCandidateEdge(previewContext.previewGraph, {
                  type: "depends_on",
                  from_id: deliv.id,
                  to_id: rowPreviewId,
                });
          const isCycleBlocked = !holdCheck.allowed;
          const holdCycleKey = `hold:${row.tempKey}:${deliv.id}`;
          const isCycleExpanded = expandedCycleKeys.has(holdCycleKey);
          const inheritedTaskTitles = isChecked
            ? getInheritedHoldTaskTitles(graph, rows, deliv.id)
            : [];

          return (
            <div key={deliv.id} className={styles.holdItem}>
              <label
                className={`${styles.holdLabel} ${isCycleBlocked ? styles.holdLabelDisabled : ""}`}
              >
                <input
                  type="checkbox"
                  className={styles.holdCheckbox}
                  checked={isChecked}
                  disabled={isCycleBlocked}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    updateRow(row.tempKey, (r) => ({
                      ...r,
                      wireExistingDependentDeliverableIds: checked
                        ? [...r.wireExistingDependentDeliverableIds, deliv.id]
                        : r.wireExistingDependentDeliverableIds.filter((id) => id !== deliv.id),
                    }));
                  }}
                />
                <span>{`Hold "${deliv.title}" until this deliverable is done`}</span>
              </label>

              <p className={styles.holdHelper}>
                {`Off by default so side ideas don't block your plan. Turn on if "${deliv.title}" can't finish without this.`}
              </p>

              {isCycleBlocked ? (
                <>
                  <button
                    type="button"
                    className={styles.cycleExplainButton}
                    aria-expanded={isCycleExpanded}
                    onClick={() => toggleCycleExplanation(holdCycleKey)}
                  >
                    Would create loop — tap for details
                  </button>
                  {isCycleExpanded && holdCheck.cycle !== undefined ? (
                    <CycleErrorBanner
                      cycle={holdCheck.cycle}
                      graph={previewContext.previewGraph}
                      labelOverrides={previewContext.labelOverrides}
                      compact
                    />
                  ) : null}
                </>
              ) : null}

              {isChecked && inheritedTaskTitles.length > 0 ? (
                <div className={styles.inheritedBlockPill} role="note">
                  {`Also holds ${inheritedTaskTitles.join(", ")} until this deliverable is done (delivery steps inherit "${deliv.title}"'s blockers).`}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    );
  };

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
              const titleErrorId = `step-title-err-${row.tempKey}`;
              const isMoreExpanded = expandedMoreKeys.has(row.tempKey);
              const collapsedCount = countCollapsedNonDefaultFields(
                row,
                initialDefaults,
                isDesktop,
              );

              return (
                <article
                  key={row.tempKey}
                  className={styles.rowCard}
                  aria-label={`Step #${rowIndex + 1}`}
                >
                  <div className={styles.rowHeader}>
                    <div className={styles.rowHeaderLeft}>
                      <span className={styles.stepBadge}>#{rowIndex + 1}</span>
                      <div
                        className={styles.segmentedTabs}
                        role="tablist"
                        aria-label={`Step #${rowIndex + 1} item type`}
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={row.kind === "task"}
                          className={`${styles.segmentTab} ${
                            row.kind === "task" ? styles.segmentTabActive : ""
                          }`}
                          onClick={() => handleSwitchRowKind(row.tempKey, "task")}
                        >
                          Task
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={row.kind === "deliverable"}
                          className={`${styles.segmentTab} ${
                            row.kind === "deliverable" ? styles.segmentTabActive : ""
                          }`}
                          onClick={() => handleSwitchRowKind(row.tempKey, "deliverable")}
                        >
                          Deliverable
                        </button>
                      </div>
                      <span className={styles.followsPill}>Follows: {discoveryTitle}</span>
                      {warningRowTempKeys.has(row.tempKey) ? (
                        <span className={styles.syncRowPill}>
                          <AlertTriangle size={12} aria-hidden="true" />
                          <span>Updated in another tab</span>
                        </span>
                      ) : null}
                    </div>

                    <button
                      type="button"
                      className={styles.iconButton}
                      aria-label={`Remove step #${rowIndex + 1}`}
                      onClick={() => handleRemoveRow(row.tempKey)}
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>

                  {/* Title Input */}
                  <div className={styles.fieldGroup}>
                    <label htmlFor={`title-${row.tempKey}`} className={styles.srOnly}>
                      Step #{rowIndex + 1} title
                    </label>
                    <input
                      ref={(el) => {
                        if (el !== null) {
                          titleInputRefs.current.set(row.tempKey, el);
                          if (rowIndex === 0) {
                            firstTitleInputRef.current = el;
                          }
                        } else {
                          titleInputRefs.current.delete(row.tempKey);
                        }
                      }}
                      id={`title-${row.tempKey}`}
                      type="text"
                      className={`${styles.input} ${titleError !== null ? styles.inputError : ""}`}
                      placeholder={
                        row.kind === "task"
                          ? "What needs to happen next?"
                          : "What finished outcome or item is needed?"
                      }
                      value={row.title}
                      aria-required="true"
                      aria-invalid={titleError !== null ? "true" : undefined}
                      aria-describedby={titleError !== null ? titleErrorId : undefined}
                      onBlur={() =>
                        setTouchedTitleKeys((prev) => {
                          if (prev.has(row.tempKey)) return prev;
                          const next = new Set(prev);
                          next.add(row.tempKey);
                          return next;
                        })
                      }
                      onChange={(event) =>
                        updateRow(row.tempKey, (r) => ({ ...r, title: event.target.value }))
                      }
                    />
                    {titleError !== null ? (
                      <p id={titleErrorId} role="alert" className={styles.fieldErrorText}>
                        {titleError}
                      </p>
                    ) : null}
                  </div>

                  {/* Entity-Adaptive Row Controls */}
                  {row.kind === "task" ? (
                    <>
                      {/* Core Controls (Always visible on mobile & desktop) */}
                      <div className={styles.controlsRow}>
                        <div className={styles.compactField}>
                          <label htmlFor={`type-${row.tempKey}`} className={styles.label}>
                            Type
                          </label>
                          <select
                            id={`type-${row.tempKey}`}
                            aria-label={`Step #${rowIndex + 1} type`}
                            className={styles.select}
                            value={row.executionType ?? "tbd"}
                            onChange={(event) => {
                              const val = event.target.value;
                              updateRow(row.tempKey, (r) => ({
                                ...r,
                                executionType: val === "tbd" ? null : (val as ExecutionType),
                              }));
                            }}
                          >
                            <option value="tbd">{EXECUTION_TYPE_LABELS.tbd}</option>
                            {EXECUTION_TYPES.map((t) => (
                              <option key={t} value={t}>
                                {EXECUTION_TYPE_LABELS[t]}
                              </option>
                            ))}
                          </select>
                        </div>

                        {isDesktop ? renderPrioritySelect(row, rowIndex) : null}
                      </div>

                      {/* Delivers + Prerequisite chips */}
                      <div className={styles.chipList}>
                        <button
                          type="button"
                          className={styles.chipButton}
                          onClick={() =>
                            setActivePicker({ kind: "delivers", rowTempKey: row.tempKey })
                          }
                        >
                          Delivers…
                        </button>

                        {row.fulfillsTempKeys.map((tempKey) => {
                          const idx = rows.findIndex((r) => r.tempKey === tempKey);
                          const targetRow = idx >= 0 ? rows[idx] : undefined;
                          if (targetRow === undefined) return null;
                          const label = targetRow.title.trim() || `Step #${idx + 1} (Untitled)`;
                          return (
                            <span key={tempKey} className={styles.chip}>
                              <span>Delivers (New): {label}</span>
                              <button
                                type="button"
                                className={styles.chipRemoveButton}
                                aria-label={`Remove Delivers ${label}`}
                                onClick={() =>
                                  updateRow(row.tempKey, (r) => ({
                                    ...r,
                                    fulfillsTempKeys: r.fulfillsTempKeys.filter(
                                      (k) => k !== tempKey,
                                    ),
                                  }))
                                }
                              >
                                <X size={13} aria-hidden="true" />
                              </button>
                            </span>
                          );
                        })}

                        {row.fulfillsTargetIds.map((delivId) => {
                          const deliv = getOwnRecordValue(graph.deliverables, delivId);
                          if (deliv === undefined) return null;
                          return (
                            <span key={delivId} className={styles.chip}>
                              <span>Delivers: {deliv.title}</span>
                              <button
                                type="button"
                                className={styles.chipRemoveButton}
                                aria-label={`Remove Delivers ${deliv.title}`}
                                onClick={() =>
                                  updateRow(row.tempKey, (r) => ({
                                    ...r,
                                    fulfillsTargetIds: r.fulfillsTargetIds.filter(
                                      (id) => id !== delivId,
                                    ),
                                  }))
                                }
                              >
                                <X size={13} aria-hidden="true" />
                              </button>
                            </span>
                          );
                        })}

                        {row.prerequisiteForDeliverableIds.map((delivId) => {
                          const deliv = getOwnRecordValue(graph.deliverables, delivId);
                          if (deliv === undefined) return null;
                          return (
                            <span key={delivId} className={styles.chip}>
                              <span>Prerequisite for: {deliv.title}</span>
                              <button
                                type="button"
                                className={styles.chipRemoveButton}
                                aria-label={`Remove Prerequisite for ${deliv.title}`}
                                onClick={() =>
                                  updateRow(row.tempKey, (r) => ({
                                    ...r,
                                    prerequisiteForDeliverableIds:
                                      r.prerequisiteForDeliverableIds.filter(
                                        (id) => id !== delivId,
                                      ),
                                  }))
                                }
                              >
                                <X size={13} aria-hidden="true" />
                              </button>
                            </span>
                          );
                        })}
                      </div>

                      {renderDiscoveryOutreachHints(row)}

                      {renderAfterControls(row, rowIndex)}

                      {/* Desktop shows Turn, External Check-In Date, Contact, Space/Bundle directly */}
                      {isDesktop ? (
                        <>
                          <div className={styles.controlsRow}>
                            {renderTurnToggle(row)}
                            {row.ballInCourt === "external"
                              ? renderCheckInDateControl(row, rowIndex)
                              : null}
                          </div>
                          {renderTaskContactsControl(row, rowIndex)}
                          {renderSpaceAndBundleControls(row, rowIndex)}
                        </>
                      ) : null}

                      {/* Progressive Disclosure Toggle */}
                      <button
                        type="button"
                        className={styles.moreOptionsToggle}
                        aria-expanded={isMoreExpanded}
                        onClick={() => toggleMoreOptions(row.tempKey)}
                      >
                        {isMoreExpanded ? (
                          <ChevronDown size={15} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={15} aria-hidden="true" />
                        )}
                        <span>
                          {collapsedCount > 0 && !isMoreExpanded
                            ? `More options (${collapsedCount})`
                            : "+ More options"}
                        </span>
                      </button>

                      {isMoreExpanded ? (
                        <div className={styles.moreOptionsPanel}>
                          {!isDesktop ? (
                            <>
                              {renderPrioritySelect(row, rowIndex)}
                              {renderTurnToggle(row)}
                              {renderCheckInDateControl(row, rowIndex)}
                              {renderTaskContactsControl(row, rowIndex)}
                              {renderSpaceAndBundleControls(row, rowIndex)}
                            </>
                          ) : row.ballInCourt === "me" ? (
                            renderCheckInDateControl(row, rowIndex)
                          ) : null}
                          {renderNotesField(row, rowIndex)}
                        </div>
                      ) : null}
                    </>
                  ) : (
                    /* Deliverable Row */
                    <>
                      <div className={styles.controlsRow}>
                        {renderPrioritySelect(row, rowIndex)}
                      </div>

                      {renderDeliverableHoldControls(row)}

                      {isDesktop ? (
                        <>
                          {renderAfterControls(row, rowIndex)}
                          {renderSpaceAndBundleControls(row, rowIndex)}
                        </>
                      ) : null}

                      <button
                        type="button"
                        className={styles.moreOptionsToggle}
                        aria-expanded={isMoreExpanded}
                        onClick={() => toggleMoreOptions(row.tempKey)}
                      >
                        {isMoreExpanded ? (
                          <ChevronDown size={15} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={15} aria-hidden="true" />
                        )}
                        <span>
                          {collapsedCount > 0 && !isMoreExpanded
                            ? `More options (${collapsedCount})`
                            : "+ More options"}
                        </span>
                      </button>

                      {isMoreExpanded ? (
                        <div className={styles.moreOptionsPanel}>
                          {!isDesktop ? (
                            <>
                              {renderAfterControls(row, rowIndex)}
                              {renderSpaceAndBundleControls(row, rowIndex)}
                            </>
                          ) : null}
                          {renderNotesField(row, rowIndex)}
                        </div>
                      ) : null}
                    </>
                  )}
                </article>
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

      {/* Layer 5: Delivers Picker */}
      {activePicker?.kind === "delivers" && deliversPickerData !== null ? (
        <PrecedenceCandidatePicker
          title="Delivers (Deliverable)"
          graph={previewContext.previewGraph}
          options={deliversPickerData.options}
          labelOverrides={previewContext.labelOverrides}
          multiSelect
          helperNote="Choose which deliverable(s) this task helps complete."
          onToggleOption={(selectedId) => {
            const tempKey = deliversPickerData.previewIdToTempKey.get(selectedId);
            updateRow(deliversPickerData.row.tempKey, (r) => {
              if (tempKey !== undefined) {
                const exists = r.fulfillsTempKeys.includes(tempKey);
                return {
                  ...r,
                  fulfillsTempKeys: exists
                    ? r.fulfillsTempKeys.filter((k) => k !== tempKey)
                    : [...r.fulfillsTempKeys, tempKey],
                };
              }
              const exists = r.fulfillsTargetIds.includes(selectedId);
              return {
                ...r,
                fulfillsTargetIds: exists
                  ? r.fulfillsTargetIds.filter((id) => id !== selectedId)
                  : [...r.fulfillsTargetIds, selectedId],
              };
            });
          }}
          onClose={() => setActivePicker(null)}
        />
      ) : null}

      {/* Layer 5: After / Dependencies Picker */}
      {activePicker?.kind === "after" && afterPickerData !== null ? (
        <PrecedenceCandidatePicker
          title="After (Dependencies)"
          graph={previewContext.previewGraph}
          options={afterPickerData.options}
          labelOverrides={previewContext.labelOverrides}
          multiSelect
          helperNote="Select steps or existing items that must finish before this step."
          onToggleOption={(selectedId) => {
            const tempKey = afterPickerData.previewIdToTempKey.get(selectedId);
            updateRow(afterPickerData.row.tempKey, (r) => {
              if (tempKey !== undefined) {
                const exists = r.dependsOnTempKeys.includes(tempKey);
                return {
                  ...r,
                  dependsOnTempKeys: exists
                    ? r.dependsOnTempKeys.filter((k) => k !== tempKey)
                    : [...r.dependsOnTempKeys, tempKey],
                };
              }
              const exists = r.dependsOnTargetIds.includes(selectedId);
              return {
                ...r,
                dependsOnTargetIds: exists
                  ? r.dependsOnTargetIds.filter((id) => id !== selectedId)
                  : [...r.dependsOnTargetIds, selectedId],
              };
            });
          }}
          onClose={() => setActivePicker(null)}
        />
      ) : null}

      {/* Layer 5: Contact Picker + Staged InlineNewContactForm */}
      {activePicker?.kind === "contact" ? (
        <div className={styles.layer5Backdrop}>
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className={styles.backdropScrim}
            onClick={() => {
              if (activePicker.mode === "list") {
                setActivePicker(null);
              }
            }}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Select Contact"
            className={styles.layer5Sheet}
          >
            {activePicker.mode === "list" ? (
              <>
                <div className={styles.header} style={{ padding: 0, borderBottom: 0 }}>
                  <h3 className={styles.title}>Select Contact</h3>
                  <button
                    type="button"
                    className={styles.iconButton}
                    aria-label="Close contact picker"
                    onClick={() => setActivePicker(null)}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>

                <input
                  type="search"
                  className={styles.input}
                  aria-label="Search contacts"
                  placeholder="Search contacts..."
                  value={pickerSearch}
                  onChange={(event) => setPickerSearch(event.target.value)}
                />

                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={() =>
                    setActivePicker({
                      kind: "contact",
                      rowTempKey: activePicker.rowTempKey,
                      mode: "new",
                    })
                  }
                >
                  + New Contact
                </button>

                <ul className={styles.layer5List}>
                  {allContacts
                    .filter((c) => {
                      const q = pickerSearch.trim().toLowerCase();
                      if (q.length === 0) return true;
                      return (
                        c.name.toLowerCase().includes(q) ||
                        c.role_or_trade.toLowerCase().includes(q)
                      );
                    })
                    .map((contact) => {
                      const row = rows.find((r) => r.tempKey === activePicker.rowTempKey);
                      const isSelected = row?.contactIds.includes(contact.id) ?? false;
                      return (
                        <li key={contact.id}>
                          <button
                            type="button"
                            className={`${styles.layer5OptionButton} ${
                              isSelected ? styles.layer5OptionSelected : ""
                            }`}
                            onClick={() => {
                              updateRow(activePicker.rowTempKey, (r) => ({
                                ...r,
                                contactIds: isSelected
                                  ? r.contactIds.filter((id) => id !== contact.id)
                                  : [...r.contactIds, contact.id],
                              }));
                            }}
                          >
                            <span>
                              {contact.name}
                              {contact.role_or_trade ? ` · ${contact.role_or_trade}` : ""}
                            </span>
                            {isSelected ? <Check size={16} aria-hidden="true" /> : null}
                          </button>
                        </li>
                      );
                    })}
                </ul>
              </>
            ) : (
              <InlineNewContactForm
                targetLabel={`Step #${Math.max(
                  1,
                  rows.findIndex((r) => r.tempKey === activePicker.rowTempKey) + 1,
                )}`}
                existingContacts={allContacts}
                initialDraft={
                  activePicker.mode === "edit" && activePicker.editingTempId !== undefined
                    ? (pendingContacts.find((c) => c.tempId === activePicker.editingTempId) ?? null)
                    : null
                }
                nextTempId={() => {
                  contactSeqRef.current += 1;
                  return `pending_contact_${contactSeqRef.current}`;
                }}
                onSaveDraft={(draft) => {
                  setPendingContacts((prev) => {
                    const exists = prev.some((c) => c.tempId === draft.tempId);
                    if (exists) {
                      return prev.map((c) => (c.tempId === draft.tempId ? draft : c));
                    }
                    return [...prev, draft];
                  });
                  updateRow(activePicker.rowTempKey, (r) => ({
                    ...r,
                    pendingContactTempIds: r.pendingContactTempIds.includes(draft.tempId)
                      ? r.pendingContactTempIds
                      : [...r.pendingContactTempIds, draft.tempId],
                  }));
                  setActivePicker(null);
                }}
                onSelectExisting={(contactId) => {
                  updateRow(activePicker.rowTempKey, (r) => ({
                    ...r,
                    contactIds: r.contactIds.includes(contactId)
                      ? r.contactIds
                      : [...r.contactIds, contactId],
                  }));
                  setActivePicker(null);
                }}
                onCancel={() =>
                  setActivePicker(
                    activePicker.mode === "edit"
                      ? null
                      : { kind: "contact", rowTempKey: activePicker.rowTempKey, mode: "list" },
                  )
                }
              />
            )}
          </div>
        </div>
      ) : null}

      {/* Layer 5: Space / Bundle Picker Sheet */}
      {activePicker?.kind === "space" || activePicker?.kind === "bundle" ? (
        <div className={styles.layer5Backdrop}>
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className={styles.backdropScrim}
            onClick={() => setActivePicker(null)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={activePicker.kind === "space" ? "Select Spaces" : "Select Bundles"}
            className={styles.layer5Sheet}
          >
            <div className={styles.header} style={{ padding: 0, borderBottom: 0 }}>
              <h3 className={styles.title}>
                {activePicker.kind === "space" ? "Select Spaces" : "Select Bundles"}
              </h3>
              <button
                type="button"
                className={styles.iconButton}
                aria-label="Close selector"
                onClick={() => setActivePicker(null)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <ul className={styles.layer5List}>
              {(activePicker.kind === "space" ? allSpaces : allBundles).map((item) => {
                const row = rows.find((r) => r.tempKey === activePicker.rowTempKey);
                const isSelected =
                  activePicker.kind === "space"
                    ? (row?.spaceIds.includes(item.id) ?? false)
                    : (row?.bundleIds.includes(item.id) ?? false);
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={`${styles.layer5OptionButton} ${
                        isSelected ? styles.layer5OptionSelected : ""
                      }`}
                      onClick={() => {
                        if (activePicker.kind === "space") {
                          updateRow(activePicker.rowTempKey, (r) => ({
                            ...r,
                            spaceIds: isSelected
                              ? r.spaceIds.filter((id) => id !== item.id)
                              : [...r.spaceIds, item.id],
                          }));
                        } else {
                          updateRow(activePicker.rowTempKey, (r) => ({
                            ...r,
                            bundleIds: isSelected
                              ? r.bundleIds.filter((id) => id !== item.id)
                              : [...r.bundleIds, item.id],
                          }));
                        }
                      }}
                    >
                      <span>{item.title}</span>
                      {isSelected ? <Check size={16} aria-hidden="true" /> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      ) : null}
    </div>
  );
}

import { Check, ChevronDown, ChevronRight, Link2, Plus, X } from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type CasaOpsGraph,
  type CycleDiagnostic,
  checkCandidateEdge,
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  type ExecutionType,
  type GateBallInCourt,
  getEntityTitle,
  getOwnRecordValue,
  isResolvedDeliverable,
  isResolvedGate,
  isResolvedTask,
  type Priority,
  validateIsoDate,
} from "../../domain";
import {
  BALL_IN_COURT_LABELS,
  EXECUTION_TYPE_HINTS,
  EXECUTION_TYPE_LABELS,
  PRIORITY_LABELS,
} from "../format/labels";
import { CycleErrorBanner } from "../precedence/CycleErrorBanner";
import {
  type PrecedenceCandidateOption,
  PrecedenceCandidatePicker,
} from "../precedence/PrecedenceCandidatePicker";
import {
  type CaptureContext,
  type RefinementPromotionAction,
  useCasaOpsApp,
  useIsDesktop,
} from "../state/context";
import { InlineNewContactForm } from "./InlineNewContactForm";
import styles from "./QuickCaptureDrawer.module.css";
import {
  addDaysToIsoDate,
  applyQuickCaptureDraft,
  buildQuickCapturePreviewGraph,
  type CaptureDraft,
  countCollapsedMoreOptions,
  createInitialCaptureDraft,
  isCaptureDraftDirty,
  makeInheritedKey,
  reconcileCaptureDraftWithGraph,
  resetDraftForAddAnother,
  setDraftBallInCourt,
  setDraftUnlockDate,
  switchDraftFulfillsToPrerequisite,
} from "./quickCaptureLogic";
import type { CaptureEntityType, PendingContactDraft } from "./types";

export interface QuickCaptureDrawerProps {
  readonly headerAccessorySlot?: React.ReactNode;
}

const ENTITY_TABS: readonly {
  readonly id: CaptureEntityType;
  readonly label: string;
  readonly hint: string;
}[] = [
  {
    id: "task",
    label: "Task",
    hint: "A concrete action to do, buy, ask, or research",
  },
  {
    id: "deliverable",
    label: "Deliverable",
    hint: "A physical outcome or installation to exist in the house",
  },
  {
    id: "gate",
    label: "Gate",
    hint: "An external blocker, approval, or future calendar unlock date",
  },
  {
    id: "contact",
    label: "Contact",
    hint: "A vendor, contractor, utility provider, or helper",
  },
];

const PRIORITIES: readonly Priority[] = ["P0", "P1", "P2", "P3"];

const EXECUTION_TYPE_OPTIONS: readonly (ExecutionType | null)[] = [
  null,
  "diy",
  "outreach",
  "purchase",
  "vendor",
  "coordination",
  "discovery",
];

const AUTO_PRIORITY_LABEL = "Auto (matches blocked items, or P3)";
const SAVED_BANNER_TIMEOUT_MS = 5000;
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

type ActiveLayer5Picker = "contact" | "space" | "bundle" | "blocked_by" | null;
type ActiveInlinePopover = "priority" | "type" | null;

type PendingDismissIntent =
  | { readonly kind: "close" }
  | { readonly kind: "open_entity"; readonly entityId: EntityId; readonly label: string };

interface SavedInlineBanner {
  readonly createdId: EntityId;
  readonly createdTitle: string;
  readonly singleNewContactId: EntityId | null;
  readonly singleNewContactName: string | null;
}

interface TreeSpaceItem {
  readonly id: EntityId;
  readonly title: string;
  readonly depth: number;
}

function buildIndentedSpaceList(graph: CasaOpsGraph): readonly TreeSpaceItem[] {
  const childrenByParent = new Map<EntityId | null, EntityId[]>();
  const allSpaces = Object.values(graph.spaces);

  for (const space of allSpaces) {
    const parentId =
      space.parent_id !== null && getOwnRecordValue(graph.spaces, space.parent_id) !== undefined
        ? space.parent_id
        : null;
    const list = childrenByParent.get(parentId) ?? [];
    list.push(space.id);
    childrenByParent.set(parentId, list);
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => {
      const titleA = getOwnRecordValue(graph.spaces, a)?.title ?? "";
      const titleB = getOwnRecordValue(graph.spaces, b)?.title ?? "";
      const cmp = compareStringsDeterministic(titleA, titleB);
      return cmp !== 0 ? cmp : compareIds(a, b);
    });
  }

  const ordered: TreeSpaceItem[] = [];
  const visited = new Set<EntityId>();

  const walk = (parentId: EntityId | null, depth: number) => {
    for (const id of childrenByParent.get(parentId) ?? []) {
      if (visited.has(id)) continue;
      visited.add(id);
      const space = getOwnRecordValue(graph.spaces, id);
      if (space === undefined) continue;
      ordered.push({ id: space.id, title: space.title, depth });
      walk(space.id, depth + 1);
    }
  };

  walk(null, 0);
  return ordered;
}

function getEntityStatusLabel(
  graph: CasaOpsGraph,
  entityType: "gate" | "deliverable" | "task",
  id: EntityId,
): string {
  if (entityType === "gate") {
    const gate = getOwnRecordValue(graph.gates, id);
    return gate?.status === "unlocked" ? "Unlocked" : "Locked";
  }
  if (entityType === "deliverable") {
    const deliv = getOwnRecordValue(graph.deliverables, id);
    switch (deliv?.status) {
      case "done":
        return "Done";
      case "in_progress":
        return "In Progress";
      case "deferred":
        return "Paused";
      case "canceled":
        return "Canceled";
      default:
        return "Planned";
    }
  }
  const task = getOwnRecordValue(graph.tasks, id);
  switch (task?.status) {
    case "done":
      return "Done";
    case "in_progress":
      return "In Progress";
    case "deferred":
      return "Paused";
    case "canceled":
      return "Canceled";
    default:
      return "To Do";
  }
}

export function QuickCaptureDrawer(props: QuickCaptureDrawerProps = {}): React.JSX.Element | null {
  const { captureContext } = useCasaOpsApp();
  if (captureContext === null) {
    return null;
  }
  return (
    <QuickCaptureDrawerContent
      captureContext={captureContext}
      headerAccessorySlot={props.headerAccessorySlot}
    />
  );
}

interface QuickCaptureDrawerContentProps {
  readonly captureContext: CaptureContext;
  readonly headerAccessorySlot?: React.ReactNode;
}

function QuickCaptureDrawerContent({
  captureContext,
  headerAccessorySlot,
}: QuickCaptureDrawerContentProps): React.JSX.Element {
  const {
    graph,
    today,
    clock,
    closeCapture,
    openDiscoveryExpansion,
    inspectEntity,
    commitAtomicGraphChange,
    undoLastAction,
    lastExternalSyncSeq,
  } = useCasaOpsApp();
  const isDesktop = useIsDesktop();

  const [draft, setDraft] = useState<CaptureDraft>(() =>
    createInitialCaptureDraft(captureContext, graph),
  );
  const [baseline, setBaseline] = useState<CaptureDraft>(() =>
    createInitialCaptureDraft(captureContext, graph),
  );

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitCycle, setSubmitCycle] = useState<CycleDiagnostic | null>(null);
  const [moreExpanded, setMoreExpanded] = useState(false);
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);
  const [inlinePopover, setInlinePopover] = useState<ActiveInlinePopover>(null);
  const [activePicker, setActivePicker] = useState<ActiveLayer5Picker>(null);
  const [pickerSearch, setPickerSearch] = useState("");
  const [showInlineNewContact, setShowInlineNewContact] = useState(false);
  const [editingPendingContact, setEditingPendingContact] = useState<PendingContactDraft | null>(
    null,
  );
  const [inlineContactDirty, setInlineContactDirty] = useState(false);
  const [layer5BackdropGuard, setLayer5BackdropGuard] = useState(false);
  const [pendingDismiss, setPendingDismiss] = useState<PendingDismissIntent | null>(null);
  const [savedBanner, setSavedBanner] = useState<SavedInlineBanner | null>(null);
  const [detachedNotice, setDetachedNotice] = useState<string | null>(null);
  const [guardrailNote, setGuardrailNote] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const pendingCounterRef = useRef<number>(1);
  const skipFocusRestoreRef = useRef<boolean>(false);
  const prevSyncSeqRef = useRef<number>(lastExternalSyncSeq);
  const prevGraphRef = useRef<CasaOpsGraph>(graph);

  const drawerId = useId();
  const headingId = `${drawerId}-heading`;
  const titleInputId = `${drawerId}-title`;
  const titleErrorId = `${drawerId}-title-error`;
  const descInputId = `${drawerId}-desc`;
  const roleInputId = `${drawerId}-role`;
  const phoneInputId = `${drawerId}-phone`;
  const emailInputId = `${drawerId}-email`;
  const unlockDateId = `${drawerId}-unlock-date`;
  const checkInDateId = `${drawerId}-checkin-date`;
  const layer5TitleId = `${drawerId}-layer5-title`;

  const isDirty = useMemo(() => isCaptureDraftDirty(draft, baseline), [draft, baseline]);
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  const activePickerRef = useRef(activePicker);
  activePickerRef.current = activePicker;

  const pendingDismissRef = useRef(pendingDismiss);
  pendingDismissRef.current = pendingDismiss;

  // Focus Title immediately on open and restore previous focus on close
  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    titleInputRef.current?.focus();

    return () => {
      if (!skipFocusRestoreRef.current && previouslyFocused?.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  // Auto-clear Layer 4 Save & Add Another inline banner after 5000ms
  useEffect(() => {
    if (savedBanner === null) {
      return;
    }
    const timer = window.setTimeout(() => {
      setSavedBanner(null);
    }, SAVED_BANNER_TIMEOUT_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [savedBanner]);

  // Multi-tab sync (SNAPSHOT_UPDATED): preserve typed text & staged contacts, detach deleted IDs
  useEffect(() => {
    if (lastExternalSyncSeq !== prevSyncSeqRef.current) {
      const previousGraph = prevGraphRef.current;
      prevSyncSeqRef.current = lastExternalSyncSeq;

      setDraft((currentDraft) => {
        const reconciled = reconcileCaptureDraftWithGraph(currentDraft, graph, previousGraph);
        if (reconciled.detachedLabels.length > 0) {
          setDetachedNotice(
            `Removed in another tab and detached from this draft: ${reconciled.detachedLabels.join(", ")}`,
          );
        }
        return reconciled.draft;
      });
      setBaseline((currentBaseline) => {
        return reconcileCaptureDraftWithGraph(currentBaseline, graph, previousGraph).draft;
      });
    }
    prevGraphRef.current = graph;
  }, [graph, lastExternalSyncSeq]);

  const requestClose = useCallback(() => {
    if (!isDirtyRef.current) {
      closeCapture();
      return;
    }
    setPendingDismiss({ kind: "close" });
  }, [closeCapture]);

  const requestOpenEntity = useCallback(
    (entityId: EntityId, label: string) => {
      if (!isDirtyRef.current) {
        skipFocusRestoreRef.current = true;
        closeCapture();
        inspectEntity(entityId);
        return;
      }
      setPendingDismiss({ kind: "open_entity", entityId, label });
    },
    [closeCapture, inspectEntity],
  );

  // Ephemeral preview graph for Blocked By proactive dimming & CycleErrorBanner labelOverrides
  const previewBundle = useMemo(
    () => buildQuickCapturePreviewGraph(graph, draft, clock()),
    [graph, draft, clock],
  );

  const handleSubmit = useCallback(
    async (mode: "save" | "save_and_add_another") => {
      if (isSubmitting) {
        return;
      }

      setSubmitError(null);
      setSubmitCycle(null);

      const trimmedTitle = draft.title.trim();
      if (trimmedTitle.length === 0) {
        setTitleError(draft.entityType === "contact" ? "Name is required." : "Title is required.");
        titleInputRef.current?.focus();
        return;
      }

      if (draft.entityType === "gate" && draft.unlockDate !== null) {
        const dateRes = validateIsoDate(draft.unlockDate);
        if (!dateRes.ok) {
          setSubmitError("Unlock Date must be a valid YYYY-MM-DD date.");
          return;
        }
      }

      if (
        (draft.entityType === "task" || draft.entityType === "gate") &&
        draft.followUpDate !== null
      ) {
        const dateRes = validateIsoDate(draft.followUpDate);
        if (!dateRes.ok) {
          setSubmitError("Check-In Date must be a valid YYYY-MM-DD date.");
          setMoreExpanded(true);
          return;
        }
      }

      setTitleError(null);
      setIsSubmitting(true);

      const result = await commitAtomicGraphChange(
        (currentGraph, ctx, currentToday) =>
          applyQuickCaptureDraft(currentGraph, draft, ctx, currentToday),
        (output) => {
          if (mode === "save_and_add_another") {
            return {
              undoLabel: `Added "${output.createdTitle}"`,
              suppressRefinementBar: true,
              refinement: null,
            };
          }

          const promotions: RefinementPromotionAction[] = [
            { label: "Open", kind: "open_entity", entityId: output.createdId },
          ];
          if (output.createdContactIds.length === 1 && output.singleNewContactName !== null) {
            promotions.push({
              label: `Open ${output.singleNewContactName}`,
              kind: "open_entity",
              entityId: output.createdContactIds[0],
            });
          }

          return {
            undoLabel: `Added "${output.createdTitle}"`,
            suppressRefinementBar: false,
            refinement: {
              summary: `Added "${output.createdTitle}"`,
              targetEntityId: output.entityType === "contact" ? null : output.createdId,
              targetEntityType: output.entityType === "contact" ? null : output.entityType,
              showDatePresets: false,
              showNoteAction: false,
              promotions,
            },
          };
        },
      );

      setIsSubmitting(false);

      if (!result.ok) {
        if (result.domainError?.cycle !== undefined) {
          setSubmitCycle(result.domainError.cycle);
          setMoreExpanded(true);
        } else {
          setSubmitError(result.message);
        }
        return;
      }

      captureContext.onSaved?.(result.output.createdId, result.output.entityType);

      if (mode === "save") {
        closeCapture();
        return;
      }

      // Save & Add Another: reset manual overrides & inputs, preserve active tab + inherited context
      const nextDraft = resetDraftForAddAnother(draft, captureContext, result.output.graph);
      setDraft(nextDraft);
      setBaseline(nextDraft);
      setInlinePopover(null);
      setDetachedNotice(null);
      setGuardrailNote(null);
      setPendingDismiss(null);
      setSavedBanner({
        createdId: result.output.createdId,
        createdTitle: result.output.createdTitle,
        singleNewContactId:
          result.output.createdContactIds.length === 1
            ? (result.output.createdContactIds[0] ?? null)
            : null,
        singleNewContactName: result.output.singleNewContactName,
      });
      titleInputRef.current?.focus();
    },
    [captureContext, closeCapture, commitAtomicGraphChange, draft, isSubmitting],
  );

  const handleSubmitRef = useRef(handleSubmit);
  handleSubmitRef.current = handleSubmit;

  // Layer 4 capture-phase Escape + desktop shortcuts + Tab focus trap (strictly guarded when Layer 5 is open)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (activePickerRef.current !== null) {
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (pendingDismissRef.current !== null) {
          setPendingDismiss(null);
          titleInputRef.current?.focus();
          return;
        }
        requestClose();
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        void handleSubmitRef.current(event.shiftKey ? "save_and_add_another" : "save");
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
        const inside =
          document.activeElement !== null && dialogRef.current.contains(document.activeElement);
        if (!inside) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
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
  }, [requestClose]);

  // Layer 5 capture-phase Escape handler for Space / Bundle / Contact list pickers (yields to InlineNewContactForm when open)
  useEffect(() => {
    if (
      activePicker === null ||
      activePicker === "blocked_by" ||
      (activePicker === "contact" && showInlineNewContact)
    ) {
      return;
    }

    const handleLayer5KeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      setActivePicker(null);
      setPickerSearch("");
      setLayer5BackdropGuard(false);
    };

    window.addEventListener("keydown", handleLayer5KeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleLayer5KeyDown, true);
    };
  }, [activePicker, showInlineNewContact]);

  const activeTabHint =
    ENTITY_TABS.find((t) => t.id === draft.entityType)?.hint ??
    "A concrete action to do, buy, ask, or research";

  // Discovery task guardrail shortcut (AC-1)
  const sourceDiscoveryTask = useMemo(() => {
    if (draft.entityType !== "task" || draft.sourceTaskId === null) {
      return null;
    }
    const task = getOwnRecordValue(graph.tasks, draft.sourceTaskId);
    if (task !== undefined && task.execution_type === "discovery") {
      return task;
    }
    return null;
  }, [draft.entityType, draft.sourceTaskId, graph.tasks]);

  // Resolved parent inline warning (AC-5)
  const resolvedParentWarning = useMemo(() => {
    if (draft.entityType === "task") {
      if (draft.fulfillsDeliverableId !== null) {
        const deliv = getOwnRecordValue(graph.deliverables, draft.fulfillsDeliverableId);
        if (deliv !== undefined && deliv.status === "done") {
          return `"${deliv.title}" is already marked Done — unlink it or reopen "${deliv.title}" first.`;
        }
      }
      if (draft.parentTaskId !== null) {
        const parentTask = getOwnRecordValue(graph.tasks, draft.parentTaskId);
        if (parentTask !== undefined && parentTask.status === "done") {
          return `"${parentTask.title}" is already marked Done — unlink it or reopen "${parentTask.title}" first.`;
        }
      }
    }
    if (draft.entityType === "gate" && draft.parentGateId !== null) {
      const parentGate = getOwnRecordValue(graph.gates, draft.parentGateId);
      if (parentGate !== undefined && parentGate.status === "unlocked") {
        return `"${parentGate.title}" is already marked Unlocked — unlink it or reopen "${parentGate.title}" first.`;
      }
    }
    return null;
  }, [
    draft.entityType,
    draft.fulfillsDeliverableId,
    draft.parentTaskId,
    draft.parentGateId,
    graph.deliverables,
    graph.tasks,
    graph.gates,
  ]);

  // FULFILLS vs Prerequisite guardrail visibility (AC-5)
  const showFulfillsGuardrail =
    draft.entityType === "task" &&
    draft.fulfillsDeliverableId !== null &&
    (draft.executionType === "discovery" || draft.executionType === "outreach") &&
    !draft.fulfillsGuardrailDismissed;

  const fulfillsDeliverableTitle =
    draft.fulfillsDeliverableId !== null
      ? (getEntityTitle(graph, draft.fulfillsDeliverableId) ?? "Deliverable")
      : null;

  // Duplicate contact nudge on Contact tab
  const duplicateContactOnContactTab = useMemo(() => {
    if (draft.entityType !== "contact") {
      return null;
    }
    const normalized = draft.title.trim().toLowerCase();
    if (normalized.length === 0) {
      return null;
    }
    return (
      Object.values(graph.contacts).find((c) => c.name.trim().toLowerCase() === normalized) ?? null
    );
  }, [draft.entityType, draft.title, graph.contacts]);

  // Indented spaces for Space picker
  const indentedSpaces = useMemo(() => buildIndentedSpaceList(graph), [graph]);

  // Sorted bundles & contacts
  const sortedBundles = useMemo(
    () =>
      Object.values(graph.bundles).sort((a, b) => {
        const cmp = compareStringsDeterministic(a.title, b.title);
        return cmp !== 0 ? cmp : compareIds(a.id, b.id);
      }),
    [graph.bundles],
  );

  const sortedContacts = useMemo(
    () =>
      Object.values(graph.contacts).sort((a, b) => {
        const cmp = compareStringsDeterministic(a.name, b.name);
        return cmp !== 0 ? cmp : compareIds(a.id, b.id);
      }),
    [graph.contacts],
  );

  // Blocked By options for PrecedenceCandidatePicker
  const blockedByOptions = useMemo((): readonly PrecedenceCandidateOption[] => {
    if (activePicker !== "blocked_by" || draft.entityType === "contact") {
      return [];
    }
    const { previewGraph, draftEntityId } = previewBundle;
    const options: PrecedenceCandidateOption[] = [];

    for (const gate of Object.values(graph.gates)) {
      options.push({
        id: gate.id,
        entityType: "gate",
        title: gate.title,
        statusLabel: getEntityStatusLabel(graph, "gate", gate.id),
        isResolved: isResolvedGate(gate),
        badgeText: "Gate",
        check: checkCandidateEdge(previewGraph, {
          type: "depends_on",
          from_id: draftEntityId,
          to_id: gate.id,
        }),
        isSelected: draft.blockedByIds.includes(gate.id),
      });
    }

    for (const deliverable of Object.values(graph.deliverables)) {
      options.push({
        id: deliverable.id,
        entityType: "deliverable",
        title: deliverable.title,
        statusLabel: getEntityStatusLabel(graph, "deliverable", deliverable.id),
        isResolved: isResolvedDeliverable(deliverable),
        badgeText: "Deliverable",
        check: checkCandidateEdge(previewGraph, {
          type: "depends_on",
          from_id: draftEntityId,
          to_id: deliverable.id,
        }),
        isSelected: draft.blockedByIds.includes(deliverable.id),
      });
    }

    for (const task of Object.values(graph.tasks)) {
      options.push({
        id: task.id,
        entityType: "task",
        title: task.title,
        statusLabel: getEntityStatusLabel(graph, "task", task.id),
        isResolved: isResolvedTask(task),
        badgeText: "Task",
        check: checkCandidateEdge(previewGraph, {
          type: "depends_on",
          from_id: draftEntityId,
          to_id: task.id,
        }),
        isSelected: draft.blockedByIds.includes(task.id),
      });
    }

    options.sort((a, b) => {
      const cmp = compareStringsDeterministic(a.title, b.title);
      return cmp !== 0 ? cmp : compareIds(a.id, b.id);
    });
    return options;
  }, [activePicker, draft.blockedByIds, draft.entityType, graph, previewBundle]);

  // Inherited / active relationship chips per entity tab
  const contextChips = useMemo(() => {
    const chips: {
      readonly key: string;
      readonly label: string;
      readonly onRemove: () => void;
    }[] = [];

    if (draft.entityType === "task" || draft.entityType === "deliverable") {
      for (const spaceId of draft.spaceIds) {
        const title = getEntityTitle(graph, spaceId);
        if (title === null) continue;
        chips.push({
          key: `space:${spaceId}`,
          label: `Location: ${title}`,
          onRemove: () => {
            setDraft((prev) => ({
              ...prev,
              spaceIds: prev.spaceIds.filter((id) => id !== spaceId),
              removedInheritedKeys:
                captureContext.spaceId === spaceId
                  ? [...prev.removedInheritedKeys, makeInheritedKey("space", spaceId)]
                  : prev.removedInheritedKeys,
            }));
          },
        });
      }

      for (const bundleId of draft.bundleIds) {
        const title = getEntityTitle(graph, bundleId);
        if (title === null) continue;
        chips.push({
          key: `bundle:${bundleId}`,
          label: `Bundle: ${title}`,
          onRemove: () => {
            setDraft((prev) => ({
              ...prev,
              bundleIds: prev.bundleIds.filter((id) => id !== bundleId),
              removedInheritedKeys:
                captureContext.bundleId === bundleId
                  ? [...prev.removedInheritedKeys, makeInheritedKey("bundle", bundleId)]
                  : prev.removedInheritedKeys,
            }));
          },
        });
      }
    }

    if (draft.entityType === "task") {
      if (draft.fulfillsDeliverableId !== null) {
        const delivId = draft.fulfillsDeliverableId;
        const title = getEntityTitle(graph, delivId);
        if (title !== null) {
          chips.push({
            key: `fulfills:${delivId}`,
            label: `Delivers: ${title}`,
            onRemove: () => {
              setDraft((prev) => ({
                ...prev,
                fulfillsDeliverableId: null,
                removedInheritedKeys:
                  captureContext.fulfillsDeliverableId === delivId
                    ? [...prev.removedInheritedKeys, makeInheritedKey("fulfills", delivId)]
                    : prev.removedInheritedKeys,
              }));
            },
          });
        }
      }

      if (draft.prerequisiteForDeliverableId !== null) {
        const delivId = draft.prerequisiteForDeliverableId;
        const title = getEntityTitle(graph, delivId);
        if (title !== null) {
          chips.push({
            key: `prereq:${delivId}`,
            label: `Prerequisite for: ${title}`,
            onRemove: () => {
              setDraft((prev) => ({
                ...prev,
                prerequisiteForDeliverableId: null,
                removedInheritedKeys:
                  captureContext.fulfillsDeliverableId === delivId
                    ? [...prev.removedInheritedKeys, makeInheritedKey("fulfills", delivId)]
                    : prev.removedInheritedKeys,
              }));
            },
          });
        }
      }

      if (draft.advancesGateId !== null) {
        const gateId = draft.advancesGateId;
        const title = getEntityTitle(graph, gateId);
        if (title !== null) {
          chips.push({
            key: `advances:${gateId}`,
            label: `Pushes: ${title}`,
            onRemove: () => {
              setDraft((prev) => ({
                ...prev,
                advancesGateId: null,
                removedInheritedKeys:
                  captureContext.advancesGateId === gateId
                    ? [...prev.removedInheritedKeys, makeInheritedKey("advances", gateId)]
                    : prev.removedInheritedKeys,
              }));
            },
          });
        }
      }

      if (draft.parentTaskId !== null) {
        const parentId = draft.parentTaskId;
        const title = getEntityTitle(graph, parentId);
        if (title !== null) {
          chips.push({
            key: `parentTask:${parentId}`,
            label: `Part of: ${title}`,
            onRemove: () => {
              setDraft((prev) => ({
                ...prev,
                parentTaskId: null,
                removedInheritedKeys:
                  captureContext.parentTaskId === parentId
                    ? [...prev.removedInheritedKeys, makeInheritedKey("parentTask", parentId)]
                    : prev.removedInheritedKeys,
              }));
            },
          });
        }
      }
    }

    if (draft.entityType === "gate" && draft.parentGateId !== null) {
      const parentId = draft.parentGateId;
      const title = getEntityTitle(graph, parentId);
      if (title !== null) {
        chips.push({
          key: `parentGate:${parentId}`,
          label: `Part of: ${title}`,
          onRemove: () => {
            setDraft((prev) => ({
              ...prev,
              parentGateId: null,
              removedInheritedKeys:
                captureContext.parentGateId === parentId
                  ? [...prev.removedInheritedKeys, makeInheritedKey("parentGate", parentId)]
                  : prev.removedInheritedKeys,
            }));
          },
        });
      }
    }

    if (draft.entityType === "task" || draft.entityType === "gate") {
      for (const contactId of draft.contactIds) {
        const name = getEntityTitle(graph, contactId);
        if (name === null) continue;
        chips.push({
          key: `contact:${contactId}`,
          label: `Contact: ${name}`,
          onRemove: () => {
            setDraft((prev) => ({
              ...prev,
              contactIds: prev.contactIds.filter((id) => id !== contactId),
              removedInheritedKeys:
                captureContext.contactId === contactId
                  ? [...prev.removedInheritedKeys, makeInheritedKey("contact", contactId)]
                  : prev.removedInheritedKeys,
            }));
          },
        });
      }
    }

    if (draft.entityType === "contact") {
      if (draft.sourceTaskId !== null) {
        const taskId = draft.sourceTaskId;
        const title = getEntityTitle(graph, taskId);
        if (title !== null) {
          chips.push({
            key: `sourceTask:${taskId}`,
            label: `Linked to: ${title}`,
            onRemove: () => {
              setDraft((prev) => ({
                ...prev,
                sourceTaskId: null,
                removedInheritedKeys: [
                  ...prev.removedInheritedKeys,
                  makeInheritedKey("sourceTask", taskId),
                ],
              }));
            },
          });
        }
      }

      const gateTargetId = draft.advancesGateId ?? draft.parentGateId;
      if (gateTargetId !== null) {
        const title = getEntityTitle(graph, gateTargetId);
        if (title !== null) {
          chips.push({
            key: `contactGate:${gateTargetId}`,
            label: `Linked to: ${title}`,
            onRemove: () => {
              setDraft((prev) => ({
                ...prev,
                advancesGateId: prev.advancesGateId === gateTargetId ? null : prev.advancesGateId,
                parentGateId: prev.parentGateId === gateTargetId ? null : prev.parentGateId,
                removedInheritedKeys: [
                  ...prev.removedInheritedKeys,
                  makeInheritedKey("advances", gateTargetId),
                  makeInheritedKey("parentGate", gateTargetId),
                ],
              }));
            },
          });
        }
      }

      for (const bundleId of draft.bundleIds) {
        const title = getEntityTitle(graph, bundleId);
        if (title === null) continue;
        chips.push({
          key: `contactBundle:${bundleId}`,
          label: `Candidate for: ${title}`,
          onRemove: () => {
            setDraft((prev) => ({
              ...prev,
              bundleIds: prev.bundleIds.filter((id) => id !== bundleId),
              removedInheritedKeys:
                captureContext.bundleId === bundleId
                  ? [...prev.removedInheritedKeys, makeInheritedKey("bundle", bundleId)]
                  : prev.removedInheritedKeys,
            }));
          },
        });
      }
    }

    return chips;
  }, [captureContext, draft, graph]);

  const effectiveTaskTurn: "me" | "external" = draft.ballInCourt === "external" ? "external" : "me";

  const showMobileCollapsedToggle = !isDesktop && draft.entityType !== "contact";
  const showSecondarySection = isDesktop || moreExpanded;
  const collapsedCount = useMemo(() => countCollapsedMoreOptions(draft), [draft]);

  const showTaskCheckInInCore =
    draft.entityType === "task" && (isDesktop || effectiveTaskTurn === "external");

  const priorityChipLabel =
    draft.entityType === "gate"
      ? draft.priority === null
        ? AUTO_PRIORITY_LABEL
        : PRIORITY_LABELS[draft.priority].full
      : PRIORITY_LABELS[draft.priority ?? "P2"].full;

  const typeChipLabel = EXECUTION_TYPE_LABELS[draft.executionType ?? "tbd"];

  const contactCount = draft.contactIds.length + draft.pendingContacts.length;
  const spaceCount = draft.spaceIds.length;
  const bundleCount = draft.bundleIds.length;
  const blockedByCount = draft.blockedByIds.length;

  const showBundleOnGateGuidance =
    draft.entityType === "gate" &&
    captureContext.bundleId !== undefined &&
    getOwnRecordValue(graph.bundles, captureContext.bundleId) !== undefined;

  const handleSaveStagedContact = (staged: PendingContactDraft) => {
    setDraft((prev) => {
      const exists = prev.pendingContacts.some((c) => c.tempId === staged.tempId);
      return {
        ...prev,
        pendingContacts: exists
          ? prev.pendingContacts.map((c) => (c.tempId === staged.tempId ? staged : c))
          : [...prev.pendingContacts, staged],
      };
    });
    setShowInlineNewContact(false);
    setEditingPendingContact(null);
    setInlineContactDirty(false);
    setLayer5BackdropGuard(false);
    setActivePicker(null);
  };

  const handleCloseLayer5 = () => {
    if (activePicker === "contact" && showInlineNewContact && inlineContactDirty) {
      setLayer5BackdropGuard(true);
      return;
    }
    setActivePicker(null);
    setShowInlineNewContact(false);
    setEditingPendingContact(null);
    setInlineContactDirty(false);
    setLayer5BackdropGuard(false);
    setPickerSearch("");
  };

  const renderCheckInControl = () => (
    <div className={styles.dateControlRow}>
      <div className={styles.dateFieldInline}>
        <label htmlFor={checkInDateId} className={styles.label}>
          Check-In Date
        </label>
        <input
          id={checkInDateId}
          type="date"
          className={styles.dateInput}
          value={draft.followUpDate ?? ""}
          onChange={(event) =>
            setDraft((prev) => ({
              ...prev,
              followUpDate: event.target.value !== "" ? event.target.value : null,
            }))
          }
        />
      </div>
      <button
        type="button"
        className={styles.compactActionButton}
        onClick={() =>
          setDraft((prev) => ({
            ...prev,
            followUpDate: addDaysToIsoDate(today, 2),
          }))
        }
      >
        +2d
      </button>
      <button
        type="button"
        className={styles.compactActionButton}
        onClick={() =>
          setDraft((prev) => ({
            ...prev,
            followUpDate: addDaysToIsoDate(today, 7),
          }))
        }
      >
        +1w
      </button>
      {draft.followUpDate !== null ? (
        <button
          type="button"
          className={styles.compactActionButton}
          aria-label="Clear check-in date"
          onClick={() => setDraft((prev) => ({ ...prev, followUpDate: null }))}
        >
          Clear
        </button>
      ) : null}
    </div>
  );

  const renderPriorityPopover = () => {
    if (inlinePopover !== "priority") return null;
    return (
      <fieldset className={styles.inlinePickerPanel} aria-label="Choose priority">
        {draft.entityType === "gate" ? (
          <button
            type="button"
            className={`${styles.inlineOptionButton} ${
              draft.priority === null ? styles.inlineOptionActive : ""
            }`}
            onClick={() => {
              setDraft((prev) => ({ ...prev, priority: null }));
              setInlinePopover(null);
            }}
          >
            <span>{AUTO_PRIORITY_LABEL}</span>
          </button>
        ) : null}
        {PRIORITIES.map((priority) => {
          const isActive =
            draft.entityType === "gate"
              ? draft.priority === priority
              : (draft.priority ?? "P2") === priority;
          return (
            <button
              key={priority}
              type="button"
              className={`${styles.inlineOptionButton} ${
                isActive ? styles.inlineOptionActive : ""
              }`}
              onClick={() => {
                setDraft((prev) => ({ ...prev, priority }));
                setInlinePopover(null);
              }}
            >
              <span>{PRIORITY_LABELS[priority].full}</span>
            </button>
          );
        })}
      </fieldset>
    );
  };

  const renderTypePopover = () => {
    if (inlinePopover !== "type" || draft.entityType !== "task") return null;
    return (
      <fieldset className={styles.inlinePickerPanel} aria-label="Choose execution type">
        {EXECUTION_TYPE_OPTIONS.map((opt) => {
          const key = opt ?? "tbd";
          const isActive = draft.executionType === opt;
          return (
            <button
              key={key}
              type="button"
              className={`${styles.inlineOptionButton} ${
                isActive ? styles.inlineOptionActive : ""
              }`}
              onClick={() => {
                setDraft((prev) => ({
                  ...prev,
                  executionType: opt,
                  fulfillsGuardrailDismissed:
                    opt === "discovery" || opt === "outreach"
                      ? false
                      : prev.fulfillsGuardrailDismissed,
                }));
                setInlinePopover(null);
              }}
            >
              <span>{EXECUTION_TYPE_LABELS[key]}</span>
              <span className={styles.optionHint}>{EXECUTION_TYPE_HINTS[key]}</span>
            </button>
          );
        })}
      </fieldset>
    );
  };

  const filteredContacts = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    if (q === "") return sortedContacts;
    return sortedContacts.filter(
      (c) => c.name.toLowerCase().includes(q) || c.role_or_trade.toLowerCase().includes(q),
    );
  }, [pickerSearch, sortedContacts]);

  const filteredSpaces = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    if (q === "") return indentedSpaces;
    return indentedSpaces.filter((s) => s.title.toLowerCase().includes(q));
  }, [indentedSpaces, pickerSearch]);

  const filteredBundles = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    if (q === "") return sortedBundles;
    return sortedBundles.filter((b) => b.title.toLowerCase().includes(q));
  }, [pickerSearch, sortedBundles]);

  return (
    <>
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
          aria-labelledby={headingId}
          tabIndex={-1}
          className={styles.sheet}
        >
          <div className={styles.handleBarWrap} aria-hidden="true">
            <span className={styles.handleBar} />
          </div>

          <div className={styles.header}>
            <div className={styles.headerLeft}>
              <h2 id={headingId} className={styles.title}>
                Quick Capture
              </h2>
              {headerAccessorySlot}
            </div>
            <div className={styles.headerRight}>
              <button
                type="button"
                className={styles.closeButton}
                aria-label="Close quick capture"
                onClick={requestClose}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          </div>

          {(pendingDismiss !== null ||
            savedBanner !== null ||
            detachedNotice !== null ||
            guardrailNote !== null ||
            submitError !== null ||
            submitCycle !== null) && (
            <div className={styles.topBannerStack}>
              {pendingDismiss !== null ? (
                <div className={styles.discardBar} role="alertdialog" aria-label="Confirm discard">
                  <p className={styles.discardText}>
                    {pendingDismiss.kind === "open_entity"
                      ? `Discard your current draft to open "${pendingDismiss.label}"?`
                      : draft.pendingContacts.length >= 1
                        ? `Discard unsaved draft and ${draft.pendingContacts.length} unsaved new ${
                            draft.pendingContacts.length === 1 ? "contact" : "contacts"
                          }?`
                        : "Discard unsaved draft?"}
                  </p>
                  <div className={styles.bannerActions}>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      onClick={() => {
                        setPendingDismiss(null);
                        titleInputRef.current?.focus();
                      }}
                    >
                      Keep Editing
                    </button>
                    <button
                      type="button"
                      className={styles.dangerButton}
                      onClick={() => {
                        const intent = pendingDismiss;
                        setPendingDismiss(null);
                        if (intent.kind === "open_entity") {
                          skipFocusRestoreRef.current = true;
                          closeCapture();
                          inspectEntity(intent.entityId);
                        } else {
                          closeCapture();
                        }
                      }}
                    >
                      {pendingDismiss.kind === "open_entity" ? "Discard & Open" : "Discard"}
                    </button>
                  </div>
                </div>
              ) : null}

              {savedBanner !== null ? (
                <div className={styles.savedBanner} role="status">
                  <span className={styles.savedBannerText}>
                    {`Saved "${savedBanner.createdTitle}"`}
                  </span>
                  <div className={styles.bannerActions}>
                    <button
                      type="button"
                      className={styles.bannerButton}
                      onClick={() =>
                        requestOpenEntity(savedBanner.createdId, savedBanner.createdTitle)
                      }
                    >
                      Open
                    </button>
                    {savedBanner.singleNewContactId !== null &&
                    savedBanner.singleNewContactName !== null ? (
                      <button
                        type="button"
                        className={styles.bannerButton}
                        onClick={() => {
                          if (
                            savedBanner.singleNewContactId !== null &&
                            savedBanner.singleNewContactName !== null
                          ) {
                            requestOpenEntity(
                              savedBanner.singleNewContactId,
                              savedBanner.singleNewContactName,
                            );
                          }
                        }}
                      >
                        Open {savedBanner.singleNewContactName}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={styles.bannerButton}
                      onClick={() => {
                        void undoLastAction().then(() => {
                          setSavedBanner(null);
                        });
                      }}
                    >
                      Undo
                    </button>
                  </div>
                </div>
              ) : null}

              {detachedNotice !== null ? (
                <div className={styles.noticeBanner} role="status">
                  {detachedNotice}
                </div>
              ) : null}

              {guardrailNote !== null ? (
                <div className={styles.noticeBanner} role="status">
                  {guardrailNote}
                </div>
              ) : null}

              {submitError !== null ? (
                <div className={styles.errorBanner} role="alert">
                  {submitError}
                </div>
              ) : null}

              {submitCycle !== null ? (
                <CycleErrorBanner
                  cycle={submitCycle}
                  graph={previewBundle.previewGraph}
                  labelOverrides={previewBundle.labelOverrides}
                />
              ) : null}
            </div>
          )}

          <div className={styles.body}>
            {/* 4-entity non-destructive tab switcher */}
            <div role="tablist" aria-label="Item type" className={styles.tablist}>
              {ENTITY_TABS.map((tab) => {
                const selected = draft.entityType === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    className={`${styles.tab} ${selected ? styles.tabActive : ""}`}
                    onClick={() => {
                      setDraft((prev) => ({ ...prev, entityType: tab.id }));
                      setInlinePopover(null);
                      setTitleError(null);
                      setSubmitError(null);
                      setSubmitCycle(null);
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
            <p className={styles.entityHint}>{activeTabHint}</p>

            {/* Primary Title / Name input */}
            <div className={styles.fieldGroup}>
              <label htmlFor={titleInputId} className={styles.label}>
                {draft.entityType === "contact" ? "Name" : "Title"}
                <span className={styles.requiredMark} aria-hidden="true">
                  *
                </span>
              </label>
              <input
                ref={titleInputRef}
                id={titleInputId}
                type="text"
                className={styles.titleInput}
                value={draft.title}
                onChange={(event) => {
                  const nextVal = event.target.value;
                  setDraft((prev) => ({ ...prev, title: nextVal }));
                  if (titleError !== null && nextVal.trim().length > 0) {
                    setTitleError(null);
                  }
                  if (savedBanner !== null && nextVal.length > 0) {
                    setSavedBanner(null);
                  }
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.metaKey &&
                    !event.ctrlKey &&
                    pendingDismiss === null &&
                    activePicker === null
                  ) {
                    event.preventDefault();
                    void handleSubmit("save");
                  }
                }}
                aria-required="true"
                aria-invalid={titleError !== null ? "true" : undefined}
                aria-describedby={titleError !== null ? titleErrorId : undefined}
                placeholder={
                  draft.entityType === "contact"
                    ? "e.g., Jordan Lee"
                    : draft.entityType === "gate"
                      ? "e.g., City permit approval"
                      : draft.entityType === "deliverable"
                        ? "e.g., Shower enclosure"
                        : "What needs to get done?"
                }
              />
              {titleError !== null ? (
                <p id={titleErrorId} role="alert" className={styles.fieldError}>
                  {titleError}
                </p>
              ) : null}
            </div>

            {/* Duplicate Contact Nudge on Contact tab */}
            {duplicateContactOnContactTab !== null ? (
              <div className={styles.duplicateNudge} role="status">
                <span>{`"${duplicateContactOnContactTab.name}" is already in your Contacts`}</span>
                <button
                  type="button"
                  className={styles.compactActionButton}
                  onClick={() =>
                    requestOpenEntity(
                      duplicateContactOnContactTab.id,
                      duplicateContactOnContactTab.name,
                    )
                  }
                >
                  Open existing
                </button>
              </div>
            ) : null}

            {/* Active Inherited Context Chips + Staged New Contact Chips */}
            {(contextChips.length > 0 ||
              ((draft.entityType === "task" || draft.entityType === "gate") &&
                draft.pendingContacts.length > 0)) && (
              <div className={styles.contextChipsRow}>
                {contextChips.map((chip) => (
                  <span key={chip.key} className={styles.contextChip}>
                    <Link2 size={13} aria-hidden="true" />
                    <span>{chip.label}</span>
                    <button
                      type="button"
                      className={styles.chipRemoveButton}
                      aria-label={`Remove ${chip.label}`}
                      onClick={chip.onRemove}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </span>
                ))}

                {(draft.entityType === "task" || draft.entityType === "gate") &&
                  draft.pendingContacts.map((staged) => (
                    <span key={staged.tempId} className={styles.stagedContactChip}>
                      <button
                        type="button"
                        className={styles.stagedContactEditBtn}
                        aria-label={`Edit staged contact ${staged.name}`}
                        onClick={() => {
                          setEditingPendingContact(staged);
                          setShowInlineNewContact(true);
                          setActivePicker("contact");
                        }}
                      >
                        New: {staged.name}
                      </button>
                      <button
                        type="button"
                        className={styles.chipRemoveButton}
                        aria-label={`Remove staged contact ${staged.name}`}
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            pendingContacts: prev.pendingContacts.filter(
                              (c) => c.tempId !== staged.tempId,
                            ),
                          }))
                        }
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    </span>
                  ))}
              </div>
            )}

            {/* Discovery task guardrail link (AC-1) */}
            {sourceDiscoveryTask !== null ? (
              <div className={styles.discoveryNotice} role="status">
                <span>Adding follow-up steps? Use</span>
                <button
                  type="button"
                  className={styles.compactActionButton}
                  onClick={() => {
                    skipFocusRestoreRef.current = true;
                    closeCapture();
                    openDiscoveryExpansion(sourceDiscoveryTask.id);
                  }}
                >
                  Expand into Follow-up Work
                </button>
              </div>
            ) : null}

            {/* Bundle-on-Gate calm guidance (AC-1) */}
            {showBundleOnGateGuidance ? (
              <div className={styles.noticeBanner} role="note">
                Gates don&apos;t join a bundle directly. Save this gate first, then use{" "}
                <strong>Link Gate to Bundle</strong> on the Bundle/Gate page or add it under an
                item&apos;s Blocked By field.
              </div>
            ) : null}

            {/* Resolved parent warning (AC-5) */}
            {resolvedParentWarning !== null ? (
              <div className={styles.noticeBanner} role="alert">
                {resolvedParentWarning}
              </div>
            ) : null}

            {/* Contact tab stacked fields */}
            {draft.entityType === "contact" ? (
              <div className={styles.contactStack}>
                <div className={styles.fieldGroup}>
                  <label htmlFor={roleInputId} className={styles.label}>
                    Role / Trade
                  </label>
                  <input
                    id={roleInputId}
                    type="text"
                    className={styles.textInput}
                    value={draft.roleOrTrade}
                    onChange={(event) =>
                      setDraft((prev) => ({ ...prev, roleOrTrade: event.target.value }))
                    }
                    placeholder="e.g., Glazier, Electrician"
                  />
                </div>
                <div className={styles.fieldGroup}>
                  <label htmlFor={phoneInputId} className={styles.label}>
                    Phone
                  </label>
                  <input
                    id={phoneInputId}
                    type="tel"
                    className={styles.textInput}
                    value={draft.phone}
                    onChange={(event) =>
                      setDraft((prev) => ({ ...prev, phone: event.target.value }))
                    }
                    placeholder="Optional"
                  />
                </div>
                <div className={styles.fieldGroup}>
                  <label htmlFor={emailInputId} className={styles.label}>
                    Email
                  </label>
                  <input
                    id={emailInputId}
                    type="email"
                    className={styles.textInput}
                    value={draft.email}
                    onChange={(event) =>
                      setDraft((prev) => ({ ...prev, email: event.target.value }))
                    }
                    placeholder="Optional"
                  />
                </div>
                <div className={styles.fieldGroup}>
                  <label htmlFor={descInputId} className={styles.label}>
                    Notes
                  </label>
                  <textarea
                    id={descInputId}
                    rows={2}
                    className={styles.textarea}
                    value={draft.description}
                    onChange={(event) =>
                      setDraft((prev) => ({ ...prev, description: event.target.value }))
                    }
                    placeholder="Optional notes"
                  />
                </div>
              </div>
            ) : null}

            {/* Task Core Controls */}
            {draft.entityType === "task" ? (
              <div className={styles.inlineSection}>
                <fieldset className={styles.turnRow} aria-label="Turn">
                  {(["me", "external"] as const).map((turn) => (
                    <button
                      key={turn}
                      type="button"
                      aria-pressed={effectiveTaskTurn === turn}
                      className={`${styles.chipButton} ${
                        effectiveTaskTurn === turn ? styles.chipButtonActive : ""
                      }`}
                      onClick={() => setDraft((prev) => setDraftBallInCourt(prev, turn))}
                    >
                      {BALL_IN_COURT_LABELS[turn]}
                    </button>
                  ))}
                </fieldset>

                <div className={styles.chipsRow}>
                  <button
                    type="button"
                    className={styles.chipButton}
                    aria-expanded={inlinePopover === "priority"}
                    onClick={() =>
                      setInlinePopover((prev) => (prev === "priority" ? null : "priority"))
                    }
                  >
                    Priority: {priorityChipLabel}
                  </button>
                  <button
                    type="button"
                    className={styles.chipButton}
                    aria-expanded={inlinePopover === "type"}
                    onClick={() => setInlinePopover((prev) => (prev === "type" ? null : "type"))}
                  >
                    Type: {typeChipLabel}
                  </button>
                  <button
                    type="button"
                    className={`${styles.chipButton} ${
                      contactCount > 0 ? styles.chipButtonActive : ""
                    }`}
                    onClick={() => {
                      setEditingPendingContact(null);
                      setShowInlineNewContact(false);
                      setPickerSearch("");
                      setActivePicker("contact");
                    }}
                  >
                    Contact{contactCount > 0 ? ` (${contactCount})` : ""}
                  </button>
                </div>

                {renderPriorityPopover()}
                {renderTypePopover()}

                {/* FULFILLS vs Prerequisite Modeling Guardrail (AC-5) */}
                {showFulfillsGuardrail && fulfillsDeliverableTitle !== null ? (
                  <div className={styles.guardrailCard} role="status">
                    <p className={styles.guardrailText}>
                      {`Research and quoting usually finish before a deliverable starts — link this as a prerequisite for "${fulfillsDeliverableTitle}" so "${fulfillsDeliverableTitle}"'s blockers don't hold it back?`}
                    </p>
                    <div className={styles.guardrailActions}>
                      <button
                        type="button"
                        className={styles.compactActionButton}
                        onClick={() => {
                          const switched = switchDraftFulfillsToPrerequisite(draft, graph);
                          setDraft(switched.draft);
                          if (switched.removedBlockedByTitle !== null) {
                            setGuardrailNote(
                              `Removed "${switched.removedBlockedByTitle}" from Blocked By to prevent a circular wait`,
                            );
                          }
                        }}
                      >
                        Switch to Prerequisite
                      </button>
                      <button
                        type="button"
                        className={styles.compactActionButton}
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            fulfillsGuardrailDismissed: true,
                          }))
                        }
                      >
                        Keep as delivery step
                      </button>
                    </div>
                  </div>
                ) : null}

                {showTaskCheckInInCore ? renderCheckInControl() : null}
              </div>
            ) : null}

            {/* Deliverable Core Controls */}
            {draft.entityType === "deliverable" ? (
              <div className={styles.inlineSection}>
                <div className={styles.chipsRow}>
                  <button
                    type="button"
                    className={styles.chipButton}
                    aria-expanded={inlinePopover === "priority"}
                    onClick={() =>
                      setInlinePopover((prev) => (prev === "priority" ? null : "priority"))
                    }
                  >
                    Priority: {priorityChipLabel}
                  </button>
                  <button
                    type="button"
                    className={`${styles.chipButton} ${
                      spaceCount > 0 ? styles.chipButtonActive : ""
                    }`}
                    onClick={() => {
                      setPickerSearch("");
                      setActivePicker("space");
                    }}
                  >
                    Space{spaceCount > 0 ? ` (${spaceCount})` : ""}
                  </button>
                </div>
                {renderPriorityPopover()}
              </div>
            ) : null}

            {/* Gate Core Controls */}
            {draft.entityType === "gate" ? (
              <div className={styles.inlineSection}>
                <div className={styles.dateControlRow}>
                  <div className={styles.dateFieldInline}>
                    <label htmlFor={unlockDateId} className={styles.label}>
                      Unlock Date
                    </label>
                    <input
                      id={unlockDateId}
                      type="date"
                      className={styles.dateInput}
                      value={draft.unlockDate ?? ""}
                      onChange={(event) => {
                        const val = event.target.value !== "" ? event.target.value : null;
                        setDraft((prev) => setDraftUnlockDate(prev, val, captureContext));
                      }}
                    />
                  </div>
                  {draft.unlockDate !== null ? (
                    <button
                      type="button"
                      className={styles.compactActionButton}
                      aria-label="Clear unlock date"
                      onClick={() =>
                        setDraft((prev) => setDraftUnlockDate(prev, null, captureContext))
                      }
                    >
                      Clear
                    </button>
                  ) : null}
                </div>

                <fieldset className={styles.turnRow} aria-label="Turn">
                  {(["me", "external", "none"] as readonly GateBallInCourt[]).map((turn) => (
                    <button
                      key={turn}
                      type="button"
                      aria-pressed={draft.ballInCourt === turn}
                      className={`${styles.chipButton} ${
                        draft.ballInCourt === turn ? styles.chipButtonActive : ""
                      }`}
                      onClick={() => setDraft((prev) => setDraftBallInCourt(prev, turn))}
                    >
                      {BALL_IN_COURT_LABELS[turn]}
                    </button>
                  ))}
                </fieldset>
                {draft.ballInCourt === "none" ? (
                  <p className={styles.inlineHelper}>
                    Waits for date or outside event (no active turn)
                  </p>
                ) : null}

                <div className={styles.chipsRow}>
                  <button
                    type="button"
                    className={`${styles.chipButton} ${
                      contactCount > 0 ? styles.chipButtonActive : ""
                    }`}
                    onClick={() => {
                      setEditingPendingContact(null);
                      setShowInlineNewContact(false);
                      setPickerSearch("");
                      setActivePicker("contact");
                    }}
                  >
                    Contact{contactCount > 0 ? ` (${contactCount})` : ""}
                  </button>
                </div>
              </div>
            ) : null}

            {/* Mobile (< 768px) Progressive Disclosure Toggle */}
            {showMobileCollapsedToggle ? (
              <button
                type="button"
                className={styles.moreToggle}
                aria-expanded={moreExpanded}
                onClick={() => setMoreExpanded((prev) => !prev)}
              >
                <span>
                  {collapsedCount > 0 ? `More options (${collapsedCount})` : "+ More options"}
                </span>
                {moreExpanded ? (
                  <ChevronDown size={16} aria-hidden="true" />
                ) : (
                  <ChevronRight size={16} aria-hidden="true" />
                )}
              </button>
            ) : null}

            {/* Secondary Chips & Description */}
            {draft.entityType !== "contact" && showSecondarySection ? (
              <div className={styles.inlineSection}>
                <div className={styles.chipsRow}>
                  {draft.entityType === "task" ? (
                    <button
                      type="button"
                      className={`${styles.chipButton} ${
                        spaceCount > 0 ? styles.chipButtonActive : ""
                      }`}
                      onClick={() => {
                        setPickerSearch("");
                        setActivePicker("space");
                      }}
                    >
                      Space{spaceCount > 0 ? ` (${spaceCount})` : ""}
                    </button>
                  ) : null}

                  {draft.entityType === "task" || draft.entityType === "deliverable" ? (
                    <button
                      type="button"
                      className={`${styles.chipButton} ${
                        bundleCount > 0 ? styles.chipButtonActive : ""
                      }`}
                      onClick={() => {
                        setPickerSearch("");
                        setActivePicker("bundle");
                      }}
                    >
                      Bundle{bundleCount > 0 ? ` (${bundleCount})` : ""}
                    </button>
                  ) : null}

                  {draft.entityType === "gate" ? (
                    <button
                      type="button"
                      className={styles.chipButton}
                      aria-expanded={inlinePopover === "priority"}
                      onClick={() =>
                        setInlinePopover((prev) => (prev === "priority" ? null : "priority"))
                      }
                    >
                      Priority: {priorityChipLabel}
                    </button>
                  ) : null}

                  <button
                    type="button"
                    className={`${styles.chipButton} ${
                      blockedByCount > 0 ? styles.chipButtonActive : ""
                    }`}
                    onClick={() => setActivePicker("blocked_by")}
                  >
                    Blocked By{blockedByCount > 0 ? ` (${blockedByCount})` : ""}
                  </button>
                </div>

                {draft.entityType === "gate" ? renderPriorityPopover() : null}

                {((draft.entityType === "task" && !showTaskCheckInInCore) ||
                  draft.entityType === "gate") &&
                  renderCheckInControl()}

                {isDesktop && !descriptionExpanded && draft.description === "" ? (
                  <div>
                    <button
                      type="button"
                      className={styles.compactActionButton}
                      onClick={() => setDescriptionExpanded(true)}
                    >
                      + Description
                    </button>
                  </div>
                ) : (
                  <div className={styles.fieldGroup}>
                    <label htmlFor={descInputId} className={styles.label}>
                      Description
                    </label>
                    <textarea
                      id={descInputId}
                      rows={2}
                      className={styles.textarea}
                      value={draft.description}
                      onChange={(event) =>
                        setDraft((prev) => ({ ...prev, description: event.target.value }))
                      }
                      placeholder="Optional details or links"
                    />
                  </div>
                )}
              </div>
            ) : null}
          </div>

          <div className={styles.footer}>
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={isSubmitting}
              onClick={() => void handleSubmit("save_and_add_another")}
            >
              Save &amp; Add Another
            </button>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={isSubmitting}
              onClick={() => void handleSubmit("save")}
            >
              Save
            </button>
          </div>
        </div>
      </div>

      {/* Layer 5: Blocked By (PrecedenceCandidatePicker) */}
      {activePicker === "blocked_by" ? (
        <PrecedenceCandidatePicker
          title="Blocked By"
          graph={previewBundle.previewGraph}
          options={blockedByOptions}
          labelOverrides={previewBundle.labelOverrides}
          multiSelect
          helperNote="Select items that must finish before this item can start."
          onToggleOption={(id) => {
            setDraft((prev) => ({
              ...prev,
              blockedByIds: prev.blockedByIds.includes(id)
                ? prev.blockedByIds.filter((existing) => existing !== id)
                : [...prev.blockedByIds, id],
            }));
          }}
          onClose={() => setActivePicker(null)}
        />
      ) : null}

      {/* Layer 5: Contact Picker + Inline + New Contact */}
      {activePicker === "contact" ? (
        <div className={styles.layer5Backdrop}>
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className={styles.backdropScrim}
            onClick={handleCloseLayer5}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={layer5TitleId}
            className={styles.layer5Sheet}
          >
            {showInlineNewContact ? (
              <div className={styles.layer5Body}>
                {layer5BackdropGuard ? (
                  <div
                    className={styles.discardBar}
                    role="alertdialog"
                    aria-label="Discard contact"
                  >
                    <p className={styles.discardText}>Discard unsaved contact?</p>
                    <div className={styles.bannerActions}>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() => setLayer5BackdropGuard(false)}
                      >
                        Keep Editing
                      </button>
                      <button
                        type="button"
                        className={styles.dangerButton}
                        onClick={() => {
                          setLayer5BackdropGuard(false);
                          setShowInlineNewContact(false);
                          setEditingPendingContact(null);
                          setInlineContactDirty(false);
                          setActivePicker(null);
                        }}
                      >
                        Discard Contact
                      </button>
                    </div>
                  </div>
                ) : null}
                <InlineNewContactForm
                  targetLabel={draft.entityType === "gate" ? "Gate" : "Task"}
                  existingContacts={sortedContacts}
                  initialDraft={editingPendingContact}
                  nextTempId={() => {
                    const id = `pending_contact_${pendingCounterRef.current}`;
                    pendingCounterRef.current += 1;
                    return id;
                  }}
                  onSaveDraft={handleSaveStagedContact}
                  onSelectExisting={(contactId) => {
                    setDraft((prev) => ({
                      ...prev,
                      contactIds: prev.contactIds.includes(contactId)
                        ? prev.contactIds
                        : [...prev.contactIds, contactId],
                    }));
                    setShowInlineNewContact(false);
                    setEditingPendingContact(null);
                    setInlineContactDirty(false);
                    setActivePicker(null);
                  }}
                  onCancel={() => {
                    const wasEditing = editingPendingContact !== null;
                    setShowInlineNewContact(false);
                    setEditingPendingContact(null);
                    setInlineContactDirty(false);
                    setLayer5BackdropGuard(false);
                    if (wasEditing) {
                      setActivePicker(null);
                    }
                  }}
                  onDirtyChange={setInlineContactDirty}
                />
              </div>
            ) : (
              <>
                <div className={styles.layer5Header}>
                  <h3 id={layer5TitleId} className={styles.layer5Title}>
                    Select Contacts
                  </h3>
                  <button
                    type="button"
                    className={styles.closeButton}
                    aria-label="Close contact picker"
                    onClick={handleCloseLayer5}
                  >
                    <X size={18} aria-hidden="true" />
                  </button>
                </div>
                <div className={styles.layer5Body}>
                  <input
                    type="search"
                    aria-label="Search contacts"
                    className={styles.textInput}
                    placeholder="Search contacts..."
                    value={pickerSearch}
                    onChange={(event) => setPickerSearch(event.target.value)}
                  />
                  {filteredContacts.length === 0 ? (
                    <p className={styles.layer5Empty}>No matching contacts.</p>
                  ) : (
                    <ul className={styles.layer5List}>
                      {filteredContacts.map((contact) => {
                        const selected = draft.contactIds.includes(contact.id);
                        return (
                          <li key={contact.id}>
                            <button
                              type="button"
                              aria-pressed={selected}
                              className={`${styles.layer5Option} ${
                                selected ? styles.layer5OptionSelected : ""
                              }`}
                              onClick={() =>
                                setDraft((prev) => ({
                                  ...prev,
                                  contactIds: prev.contactIds.includes(contact.id)
                                    ? prev.contactIds.filter((id) => id !== contact.id)
                                    : [...prev.contactIds, contact.id],
                                }))
                              }
                            >
                              <span>
                                <span>{contact.name}</span>
                                {contact.role_or_trade !== "" ? (
                                  <span className={styles.layer5OptionSub}>
                                    {" "}
                                    · {contact.role_or_trade}
                                  </span>
                                ) : null}
                              </span>
                              {selected ? <Check size={16} aria-hidden="true" /> : null}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
                <div className={styles.layer5Footer}>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() => {
                      setEditingPendingContact(null);
                      setShowInlineNewContact(true);
                    }}
                  >
                    <Plus size={15} aria-hidden="true" /> + New Contact
                  </button>
                  <button
                    type="button"
                    className={styles.primaryButton}
                    onClick={handleCloseLayer5}
                  >
                    Done
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}

      {/* Layer 5: Space Picker (tree-indented multi-select) */}
      {activePicker === "space" ? (
        <div className={styles.layer5Backdrop}>
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className={styles.backdropScrim}
            onClick={handleCloseLayer5}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={layer5TitleId}
            className={styles.layer5Sheet}
          >
            <div className={styles.layer5Header}>
              <h3 id={layer5TitleId} className={styles.layer5Title}>
                Select Spaces
              </h3>
              <button
                type="button"
                className={styles.closeButton}
                aria-label="Close space picker"
                onClick={handleCloseLayer5}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className={styles.layer5Body}>
              <input
                type="search"
                aria-label="Search spaces"
                className={styles.textInput}
                placeholder="Search spaces..."
                value={pickerSearch}
                onChange={(event) => setPickerSearch(event.target.value)}
              />
              {filteredSpaces.length === 0 ? (
                <p className={styles.layer5Empty}>No matching spaces.</p>
              ) : (
                <ul className={styles.layer5List}>
                  {filteredSpaces.map((space) => {
                    const selected = draft.spaceIds.includes(space.id);
                    const indentPx = Math.min(space.depth, 4) * 14;
                    return (
                      <li key={space.id}>
                        <button
                          type="button"
                          aria-pressed={selected}
                          style={indentPx > 0 ? { paddingLeft: `${12 + indentPx}px` } : undefined}
                          className={`${styles.layer5Option} ${
                            selected ? styles.layer5OptionSelected : ""
                          }`}
                          onClick={() =>
                            setDraft((prev) => ({
                              ...prev,
                              spaceIds: prev.spaceIds.includes(space.id)
                                ? prev.spaceIds.filter((id) => id !== space.id)
                                : [...prev.spaceIds, space.id],
                            }))
                          }
                        >
                          <span>{space.title}</span>
                          {selected ? <Check size={16} aria-hidden="true" /> : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            <div className={styles.layer5Footer}>
              <span />
              <button type="button" className={styles.primaryButton} onClick={handleCloseLayer5}>
                Done
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Layer 5: Bundle Picker */}
      {activePicker === "bundle" ? (
        <div className={styles.layer5Backdrop}>
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className={styles.backdropScrim}
            onClick={handleCloseLayer5}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={layer5TitleId}
            className={styles.layer5Sheet}
          >
            <div className={styles.layer5Header}>
              <h3 id={layer5TitleId} className={styles.layer5Title}>
                Select Bundles
              </h3>
              <button
                type="button"
                className={styles.closeButton}
                aria-label="Close bundle picker"
                onClick={handleCloseLayer5}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className={styles.layer5Body}>
              <input
                type="search"
                aria-label="Search bundles"
                className={styles.textInput}
                placeholder="Search bundles..."
                value={pickerSearch}
                onChange={(event) => setPickerSearch(event.target.value)}
              />
              {filteredBundles.length === 0 ? (
                <p className={styles.layer5Empty}>No matching bundles.</p>
              ) : (
                <ul className={styles.layer5List}>
                  {filteredBundles.map((bundle) => {
                    const selected = draft.bundleIds.includes(bundle.id);
                    return (
                      <li key={bundle.id}>
                        <button
                          type="button"
                          aria-pressed={selected}
                          className={`${styles.layer5Option} ${
                            selected ? styles.layer5OptionSelected : ""
                          }`}
                          onClick={() =>
                            setDraft((prev) => ({
                              ...prev,
                              bundleIds: prev.bundleIds.includes(bundle.id)
                                ? prev.bundleIds.filter((id) => id !== bundle.id)
                                : [...prev.bundleIds, bundle.id],
                            }))
                          }
                        >
                          <span>{bundle.title}</span>
                          {selected ? <Check size={16} aria-hidden="true" /> : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            <div className={styles.layer5Footer}>
              <span />
              <button type="button" className={styles.primaryButton} onClick={handleCloseLayer5}>
                Done
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

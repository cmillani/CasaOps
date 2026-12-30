import { AlertTriangle, ArrowLeft, Maximize2, Minimize2, X } from "lucide-react";
import type React from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type BatchRelationshipEdge,
  type DerivedBlockableBase,
  type EntityId,
  getEntity,
  getEntityTitle,
  type IsoDate,
  isResolvedNode,
  updateTask,
} from "../../domain";
import { formatShortDate } from "../format/dates";
import { getLiveStatusPill } from "../format/status";
import { useModalDialogTrap } from "../hooks/useModalDialogTrap";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import { ActivityTimelineSection } from "../timeline/ActivityTimelineSection";
import styles from "./EntityInspectionDrawer.module.css";
import { InspectorBundleSection } from "./inspector/InspectorBundleSection";
import { InspectorContactSection } from "./inspector/InspectorContactSection";
import { InspectorDeletedRecovery } from "./inspector/InspectorDeletedRecovery";
import { InspectorDetailsSection } from "./inspector/InspectorDetailsSection";
import { InspectorHeaderAndBanners } from "./inspector/InspectorHeaderAndBanners";
import { InspectorMaintenanceHistory } from "./inspector/InspectorMaintenanceHistory";
import { InspectorRelationshipsSection } from "./inspector/InspectorRelationshipsSection";
import {
  InspectorFixtureSection,
  InspectorSpaceSection,
} from "./inspector/InspectorSpaceAndFixtureSections";
import {
  type ContactDraftState,
  type ContactDraftValues,
  isContactDraftDifferent,
  type TextDraftState,
} from "./inspector/inspectorHelpers";
import type { RelationshipPickerCommit, RelationshipPickerMode } from "./RelationshipPicker";

export interface EntityInspectionDrawerProps {
  readonly extraSectionsSlot?: (entityId: EntityId) => React.ReactNode;
}

export function EntityInspectionDrawer({
  extraSectionsSlot,
}: EntityInspectionDrawerProps): React.JSX.Element | null {
  const {
    graph,
    derived,
    today,
    drawerStack,
    drawerScrollTarget,
    clearDrawerScrollTarget,
    setDrawerDirty,
    pushInspectEntity,
    popInspectEntity,
    closeInspectEntity,
    refinement,
    errorNotice,
    dismissErrorNotice,
    bulkWireModal,
    deleteEntityModalId,
    createModal,
    specsPreviewTarget,
    pendingDialog,
    captureContext,
    discoveryExpansionTaskId,
    hasLayer4ModalOpen,
    quickSearchOpen,
    importModalOpen,
    updateCheckInDates,
    updateEntityTitle,
    updateSpaceFields,
    updateGateFields,
    updateDeliverableFields,
    updateTaskFields,
    updateBundleFields,
    updateContactFields,
    commitAtomicGraphChange,
    addDependencyEdge,
    addFulfillsEdge,
    addAdvancesEdge,
    addInSpaceEdge,
    addInBundleEdge,
    addRelationshipEdges,
  } = useCasaOpsApp();

  const isDesktop = useIsDesktop();
  const entityId = drawerStack.length > 0 ? (drawerStack[drawerStack.length - 1] ?? null) : null;
  const previousEntityId =
    drawerStack.length > 1 ? (drawerStack[drawerStack.length - 2] ?? null) : null;
  const lookup = entityId !== null ? getEntity(graph, entityId) : null;

  const [isExpanded, setIsExpanded] = useState(false);
  const [titleEditor, setTitleEditor] = useState<TextDraftState | null>(null);
  const [descEditor, setDescEditor] = useState<TextDraftState | null>(null);
  const [notesEditor, setNotesEditor] = useState<TextDraftState | null>(null);
  const [contactEditor, setContactEditor] = useState<ContactDraftState | null>(null);
  const [isSpecsCardDirty, setIsSpecsCardDirty] = useState(false);
  const [isTimelineDirty, setIsTimelineDirty] = useState(false);
  const [timelineDraftText, setTimelineDraftText] = useState("");
  const [isTargetsPickerOpen, setIsTargetsPickerOpen] = useState(false);
  const [isFixtureTargetPickerOpen, setIsFixtureTargetPickerOpen] = useState(false);
  const [fixtureNotesDraft, setFixtureNotesDraft] = useState("");
  const [fixtureNotesEntityId, setFixtureNotesEntityId] = useState<EntityId | null>(null);

  const [confirmDiscardAction, setConfirmDiscardAction] = useState<"pop" | "close" | null>(null);
  const [isOverflowOpen, setIsOverflowOpen] = useState(false);
  const [isCheckInEditorOpen, setIsCheckInEditorOpen] = useState(false);
  const [activePicker, setActivePicker] = useState<RelationshipPickerMode | null>(null);
  const [contactRowCheckInId, setContactRowCheckInId] = useState<EntityId | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const drawerRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const lastEntityIdRef = useRef<EntityId | null>(null);
  const blocksSectionRef = useRef<HTMLElement | null>(null);
  const contactsSectionRef = useRef<HTMLElement | null>(null);
  const cancellationSectionRef = useRef<HTMLElement | null>(null);
  const advancesSectionRef = useRef<HTMLElement | null>(null);
  const activitySectionRef = useRef<HTMLElement | null>(null);

  const headingId = useId();
  const isOpen = entityId !== null;
  const hasRefinementClearance = refinement !== null;

  // Reset edit & menu state ONLY when inspected entityId changes (never on remote deletion or unrelated updates).
  useEffect(() => {
    if (lastEntityIdRef.current !== entityId) {
      lastEntityIdRef.current = entityId;
      setTitleEditor(null);
      setDescEditor(null);
      setNotesEditor(null);
      setContactEditor(null);
      setIsSpecsCardDirty(false);
      setIsTimelineDirty(false);
      setTimelineDraftText("");
      setIsTargetsPickerOpen(false);
      setIsFixtureTargetPickerOpen(false);
      setFixtureNotesEntityId(null);
      setFixtureNotesDraft("");
      setConfirmDiscardAction(null);
      setIsOverflowOpen(false);
      setIsCheckInEditorOpen(false);
      setActivePicker(null);
      setContactRowCheckInId(null);
    }
  }, [entityId]);

  const isEditingTitle = titleEditor !== null;
  // Focus title input when entering inline edit mode.
  useEffect(() => {
    if (isEditingTitle) {
      titleInputRef.current?.focus();
    }
  }, [isEditingTitle]);

  // Capture/restore focus when opening/closing drawer.
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!isDesktop) {
      drawerRef.current?.focus();
    }

    return () => {
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (target?.isConnected) {
        target.focus();
      }
    };
  }, [isOpen, isDesktop]);

  const isTitleDirty = titleEditor !== null && titleEditor.draft !== titleEditor.baseline;
  const isDescDirty = descEditor !== null && descEditor.draft !== descEditor.baseline;
  const isNotesDirty = notesEditor !== null && notesEditor.draft !== notesEditor.baseline;
  const isContactDirty =
    contactEditor !== null && isContactDraftDifferent(contactEditor.draft, contactEditor.baseline);
  const isFixtureNotesDirty =
    lookup?.type === "fixture" &&
    fixtureNotesEntityId === entityId &&
    fixtureNotesDraft !== (lookup.entity.notes ?? "");
  const hasTimelineDraftText = timelineDraftText.trim() !== "";
  const hasFixtureNotesRecoveryDraft =
    fixtureNotesEntityId === entityId && fixtureNotesDraft.trim() !== "";
  const isAnyEditorDirty =
    isTitleDirty ||
    isDescDirty ||
    isNotesDirty ||
    isContactDirty ||
    isFixtureNotesDirty ||
    isSpecsCardDirty ||
    isTimelineDirty;
  const hasRecoveryDraftOpen =
    lookup === null &&
    (titleEditor !== null ||
      descEditor !== null ||
      notesEditor !== null ||
      contactEditor !== null ||
      hasFixtureNotesRecoveryDraft ||
      hasTimelineDraftText);
  const isEffectiveDirty = isOpen && (isAnyEditorDirty || hasRecoveryDraftOpen);

  useEffect(() => {
    setDrawerDirty(isEffectiveDirty);
  }, [isEffectiveDirty, setDrawerDirty]);

  useEffect(() => {
    return () => {
      setDrawerDirty(false);
    };
  }, [setDrawerDirty]);

  const hasHigherModalOpen =
    bulkWireModal !== null ||
    deleteEntityModalId !== null ||
    createModal !== null ||
    specsPreviewTarget !== null ||
    pendingDialog !== null ||
    captureContext !== null ||
    discoveryExpansionTaskId !== null ||
    hasLayer4ModalOpen ||
    quickSearchOpen ||
    importModalOpen;

  const requestClose = () => {
    if (lookup !== null && isAnyEditorDirty) {
      setConfirmDiscardAction("close");
      return;
    }
    closeInspectEntity();
  };

  const requestPop = () => {
    if (lookup !== null && isAnyEditorDirty) {
      setConfirmDiscardAction("pop");
      return;
    }
    popInspectEntity();
  };

  const confirmDiscardAndProceed = () => {
    const action = confirmDiscardAction;
    setConfirmDiscardAction(null);
    setTitleEditor(null);
    setDescEditor(null);
    setNotesEditor(null);
    setContactEditor(null);
    setFixtureNotesEntityId(null);
    setFixtureNotesDraft("");
    setIsSpecsCardDirty(false);
    setIsTimelineDirty(false);
    setTimelineDraftText("");
    if (action === "pop") {
      popInspectEntity();
    } else if (action === "close") {
      closeInspectEntity();
    }
  };

  // Escape closes confirmation -> picker -> overflow -> check-in -> open free-text editors -> drawer,
  // yielding to higher-layer modals.
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      if (hasHigherModalOpen) {
        return;
      }
      event.preventDefault();
      if (confirmDiscardAction !== null) {
        setConfirmDiscardAction(null);
        return;
      }
      if (activePicker !== null) {
        return;
      }
      if (isOverflowOpen) {
        setIsOverflowOpen(false);
        return;
      }
      if (isCheckInEditorOpen) {
        setIsCheckInEditorOpen(false);
        return;
      }
      if (contactRowCheckInId !== null) {
        setContactRowCheckInId(null);
        return;
      }
      if (lookup === null) {
        const hasRecoveryDraft =
          titleEditor !== null ||
          descEditor !== null ||
          notesEditor !== null ||
          contactEditor !== null ||
          hasFixtureNotesRecoveryDraft ||
          hasTimelineDraftText;
        if (hasRecoveryDraft) {
          return;
        }
        closeInspectEntity();
        return;
      }
      if (isTargetsPickerOpen) {
        setIsTargetsPickerOpen(false);
        return;
      }
      if (isFixtureTargetPickerOpen) {
        setIsFixtureTargetPickerOpen(false);
        return;
      }
      if (titleEditor !== null) {
        setTitleEditor(null);
        return;
      }
      if (descEditor !== null) {
        setDescEditor(null);
        return;
      }
      if (notesEditor !== null) {
        setNotesEditor(null);
        return;
      }
      if (contactEditor !== null) {
        setContactEditor(null);
        return;
      }
      if (isFixtureNotesDirty) {
        setFixtureNotesEntityId(null);
        setFixtureNotesDraft("");
        return;
      }
      if (isSpecsCardDirty || isTimelineDirty) {
        setConfirmDiscardAction("close");
        return;
      }
      closeInspectEntity();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    isOpen,
    hasHigherModalOpen,
    confirmDiscardAction,
    activePicker,
    isOverflowOpen,
    isCheckInEditorOpen,
    contactRowCheckInId,
    isTargetsPickerOpen,
    isFixtureTargetPickerOpen,
    titleEditor,
    descEditor,
    notesEditor,
    contactEditor,
    lookup,
    isFixtureNotesDirty,
    hasFixtureNotesRecoveryDraft,
    isSpecsCardDirty,
    isTimelineDirty,
    hasTimelineDraftText,
    closeInspectEntity,
  ]);

  // Scroll to drawerScrollTarget and clear it.
  useEffect(() => {
    if (entityId === null || drawerScrollTarget === null) {
      return;
    }
    const targetRef =
      drawerScrollTarget === "blocks-unlocks"
        ? blocksSectionRef
        : drawerScrollTarget === "contacts"
          ? contactsSectionRef
          : drawerScrollTarget === "advances-actions"
            ? advancesSectionRef
            : drawerScrollTarget === "activity-timeline"
              ? activitySectionRef
              : cancellationSectionRef;
    const element = targetRef.current;
    if (element !== null && typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    clearDrawerScrollTarget();
  }, [entityId, drawerScrollTarget, clearDrawerScrollTarget]);

  const sortedContacts = useMemo(
    () => Object.values(graph.contacts).sort((a, b) => a.name.localeCompare(b.name)),
    [graph.contacts],
  );

  useModalDialogTrap({
    containerRef: drawerRef,
    enabled: entityId !== null,
    suspended: activePicker !== null || hasHigherModalOpen,
    trapTab: !isDesktop,
    initialFocus: "none",
    restoreFocus: false,
    capture: false,
  });

  if (entityId === null) {
    return null;
  }

  const previousEntityTitle =
    previousEntityId !== null ? (getEntityTitle(graph, previousEntityId) ?? previousEntityId) : "";

  if (lookup === null) {
    return (
      <InspectorDeletedRecovery
        drawerRef={drawerRef}
        isDesktop={isDesktop}
        isExpanded={isExpanded}
        previousEntityTitle={previousEntityTitle}
        hasRefinementClearance={hasRefinementClearance}
        titleEditor={titleEditor}
        descEditor={descEditor}
        notesEditor={notesEditor}
        contactEditor={contactEditor}
        timelineDraftText={timelineDraftText}
      />
    );
  }

  const currentTitle = lookup.type === "contact" ? lookup.entity.name : lookup.entity.title;
  const currentDescription = "description" in lookup.entity ? lookup.entity.description : null;
  const currentBundleNotes = lookup.type === "bundle" ? lookup.entity.notes : null;
  const currentContactDetails: ContactDraftValues | null =
    lookup.type === "contact"
      ? {
          role_or_trade: lookup.entity.role_or_trade,
          phone: lookup.entity.phone,
          email: lookup.entity.email,
          notes: lookup.entity.notes,
        }
      : null;

  const titleRemoteChanged = titleEditor !== null && currentTitle !== titleEditor.baseline;
  const descRemoteChanged =
    descEditor !== null &&
    currentDescription !== null &&
    currentDescription !== descEditor.baseline;
  const notesRemoteChanged =
    notesEditor !== null &&
    currentBundleNotes !== null &&
    currentBundleNotes !== notesEditor.baseline;
  const contactRemoteChanged =
    contactEditor !== null &&
    currentContactDetails !== null &&
    isContactDraftDifferent(currentContactDetails, contactEditor.baseline);

  const startTitleEdit = () => {
    setTitleEditor({ baseline: currentTitle, draft: currentTitle });
  };

  const canSaveTitle =
    titleEditor !== null &&
    titleEditor.draft.trim() !== "" &&
    (titleEditor.draft.trim() !== currentTitle.trim() || titleRemoteChanged) &&
    !isBusy;

  const submitTitleEdit = async (event?: React.FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (!canSaveTitle || titleEditor === null) {
      return;
    }
    setIsBusy(true);
    try {
      const ok = await updateEntityTitle(entityId, titleEditor.draft.trim());
      if (ok) {
        setTitleEditor(null);
      }
    } finally {
      setIsBusy(false);
    }
  };

  const submitDescriptionEdit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (descEditor === null || isBusy) return;
    setIsBusy(true);
    try {
      const patch = { description: descEditor.draft };
      const ok =
        lookup.type === "space"
          ? await updateSpaceFields(entityId, patch)
          : lookup.type === "gate"
            ? await updateGateFields(entityId, patch)
            : lookup.type === "deliverable"
              ? await updateDeliverableFields(entityId, patch)
              : lookup.type === "task"
                ? await updateTaskFields(entityId, patch)
                : lookup.type === "bundle"
                  ? await updateBundleFields(entityId, patch)
                  : false;
      if (ok) setDescEditor(null);
    } finally {
      setIsBusy(false);
    }
  };

  const submitBundleNotesEdit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (notesEditor === null || lookup.type !== "bundle" || isBusy) return;
    setIsBusy(true);
    try {
      if (await updateBundleFields(entityId, { notes: notesEditor.draft })) {
        setNotesEditor(null);
      }
    } finally {
      setIsBusy(false);
    }
  };

  const submitContactDetailsEdit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (contactEditor === null || lookup.type !== "contact" || isBusy) return;
    setIsBusy(true);
    try {
      if (await updateContactFields(entityId, contactEditor.draft)) {
        setContactEditor(null);
      }
    } finally {
      setIsBusy(false);
    }
  };

  const renderEntityChip = (
    targetId: EntityId,
    extraBadge?: string,
    keyPrefix = "chip",
    onUnlink?: () => void,
  ): React.JSX.Element => {
    const label = getEntityTitle(graph, targetId) ?? targetId;
    const statusPill = getLiveStatusPill(graph, derived, targetId);
    const chip = (
      <button
        type="button"
        className={styles.entityChip}
        onClick={() => pushInspectEntity(targetId)}
      >
        <span>{label}</span>
        <span className={styles.chipMeta}>
          {extraBadge !== undefined && <span className={styles.statusPill}>{extraBadge}</span>}
          <span className={styles.statusPill}>{statusPill}</span>
        </span>
      </button>
    );

    if (onUnlink === undefined) {
      return <div key={`${keyPrefix}-${targetId}`}>{chip}</div>;
    }

    return (
      <div key={`${keyPrefix}-${targetId}`} className={styles.chipRow}>
        {chip}
        <button
          type="button"
          className={styles.unlinkButton}
          aria-label="Remove link"
          title={`Unlink ${label}`}
          disabled={isBusy}
          onClick={onUnlink}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>
    );
  };

  const togglePicker = (mode: RelationshipPickerMode) => {
    setActivePicker((prev) => (prev === mode ? null : mode));
  };

  const closePicker = () => {
    setActivePicker(null);
  };

  const commitRelationshipPicker = async (
    mode: Exclude<RelationshipPickerMode, "parent_of">,
    commit: RelationshipPickerCommit,
  ): Promise<boolean> => {
    const mapEdge = (candId: EntityId): BatchRelationshipEdge => {
      switch (mode) {
        case "blocked_by":
          return { kind: "depends_on", fromId: entityId, toId: candId };
        case "blocks_unlocks":
          return { kind: "depends_on", fromId: candId, toId: entityId };
        case "work_to_deliver":
          return { kind: "fulfills", taskId: candId, deliverableId: entityId };
        case "delivers":
          return { kind: "fulfills", taskId: entityId, deliverableId: candId };
        case "actions_pushing_gate":
          return { kind: "advances", taskId: candId, gateId: entityId };
        case "pushes":
          return { kind: "advances", taskId: entityId, gateId: candId };
        case "in_space":
          return { kind: "in_space", entityId, spaceId: candId };
        case "in_bundle":
          return { kind: "in_bundle", entityId, bundleId: candId };
        case "bundle_members":
          return { kind: "in_bundle", entityId: candId, bundleId: entityId };
      }
    };
    const edges: BatchRelationshipEdge[] = [
      ...commit.candidateIds.map(mapEdge),
      ...commit.blockedByOverrides.map(
        (o): BatchRelationshipEdge => ({
          kind: "depends_on",
          fromId: o.deliverableId,
          toId: o.taskId,
        }),
      ),
    ];

    if (edges.length === 0) return true;

    if (edges.length === 1 && edges[0] !== undefined) {
      const only = edges[0];
      const ok =
        only.kind === "depends_on"
          ? await addDependencyEdge(only.fromId, only.toId)
          : only.kind === "fulfills"
            ? await addFulfillsEdge(only.taskId, only.deliverableId)
            : only.kind === "advances"
              ? await addAdvancesEdge(only.taskId, only.gateId)
              : only.kind === "in_space"
                ? await addInSpaceEdge(only.entityId, only.spaceId)
                : await addInBundleEdge(only.entityId, only.bundleId);
      if (ok) setActivePicker(null);
      return ok;
    }

    const count = edges.length;
    const summaryByMode: Record<Exclude<RelationshipPickerMode, "parent_of">, string> = {
      blocked_by: `Linked ${count} prerequisites`,
      blocks_unlocks: `Linked ${count} dependents`,
      work_to_deliver: `Linked ${count} items`,
      delivers: `Linked ${count} items`,
      actions_pushing_gate: `Linked ${count} advancing actions`,
      pushes: `Linked ${count} gates`,
      in_space: `Added to ${count} spaces`,
      in_bundle: `Added to ${count} bundles`,
      bundle_members: `Added ${count} items to bundle`,
    };
    const targetEntityType =
      lookup.type === "task" || lookup.type === "deliverable" || lookup.type === "gate"
        ? lookup.type
        : null;
    const ok = await addRelationshipEdges(edges, {
      summary: summaryByMode[mode],
      undoLabel: `Link ${count} items`,
      targetEntityId: entityId,
      targetEntityType,
    });
    if (ok) setActivePicker(null);
    return ok;
  };

  const derivedNode: DerivedBlockableBase | null =
    lookup.type === "task"
      ? (derived.tasks[entityId] ?? null)
      : lookup.type === "deliverable"
        ? (derived.deliverables[entityId] ?? null)
        : lookup.type === "gate"
          ? (derived.gates[entityId] ?? null)
          : null;

  const derivedTask = lookup.type === "task" ? (derived.tasks[entityId] ?? null) : null;
  const derivedDeliverable =
    lookup.type === "deliverable" ? (derived.deliverables[entityId] ?? null) : null;
  const derivedGate = lookup.type === "gate" ? (derived.gates[entityId] ?? null) : null;

  const isResolved =
    lookup.type === "task" || lookup.type === "deliverable" || lookup.type === "gate"
      ? isResolvedNode(graph, entityId)
      : false;

  const isDirectlyDeferred =
    (lookup.type === "task" || lookup.type === "deliverable") &&
    lookup.entity.status === "deferred";

  const checkInEntityType =
    lookup.type === "task" ? "task" : lookup.type === "gate" ? "gate" : null;

  const applyCheckIn = async (nextDate: string | null) => {
    if (checkInEntityType === null) return;
    setIsBusy(true);
    try {
      const ok = await updateCheckInDates(
        [{ id: entityId, entityType: checkInEntityType }],
        nextDate,
      );
      if (ok) {
        setIsCheckInEditorOpen(false);
      }
    } finally {
      setIsBusy(false);
    }
  };

  const applyScheduledDate = async (nextDate: IsoDate | null) => {
    if (lookup.type !== "task") return;
    const taskEntity = lookup.entity;
    const taskTitle = taskEntity.title;
    const snappedRecurrence =
      nextDate !== null &&
      taskEntity.scheduled_date === null &&
      taskEntity.recurrence !== null &&
      taskEntity.recurrence.mode === "fixed_calendar"
        ? { ...taskEntity.recurrence, anchor_date: nextDate }
        : undefined;
    setIsBusy(true);
    try {
      await commitAtomicGraphChange(
        (currentGraph, ctx) =>
          updateTask(
            currentGraph,
            entityId,
            {
              scheduled_date: nextDate,
              ...(snappedRecurrence !== undefined ? { recurrence: snappedRecurrence } : {}),
            },
            ctx,
          ),
        () => {
          const label =
            nextDate !== null
              ? `Scheduled "${taskTitle}" for ${formatShortDate(nextDate, today)}`
              : `Cleared scheduled date for "${taskTitle}"`;
          return {
            undoLabel: label,
            refinement: {
              summary: label,
              targetEntityId: entityId,
              targetEntityType: "task",
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className={styles.backdrop}>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Dismiss overlay"
        className={styles.backdropButton}
        onClick={requestClose}
      />
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal={!isDesktop}
        aria-labelledby={headingId}
        tabIndex={-1}
        className={`${styles.drawer} ${isDesktop && isExpanded ? styles.drawerExpanded : ""}`}
      >
        <div className={styles.topBar}>
          <div className={styles.topBarGroup}>
            {drawerStack.length > 1 && (
              <button type="button" className={styles.backButton} onClick={requestPop}>
                <ArrowLeft size={16} aria-hidden="true" />
                <span className={styles.backLabel}>← Back to {previousEntityTitle}</span>
              </button>
            )}
          </div>
          <div className={styles.topBarGroup}>
            {isDesktop && (
              <button
                type="button"
                className={styles.iconButton}
                aria-pressed={isExpanded}
                aria-label={isExpanded ? "Collapse to Drawer" : "Expand to Full Page"}
                onClick={() => setIsExpanded((prev) => !prev)}
              >
                {isExpanded ? (
                  <>
                    <Minimize2 size={16} aria-hidden="true" />
                    <span>Collapse to Drawer</span>
                  </>
                ) : (
                  <>
                    <Maximize2 size={16} aria-hidden="true" />
                    <span>Expand to Full Page</span>
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Close drawer"
              onClick={requestClose}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        {confirmDiscardAction !== null && (
          <div
            className={styles.confirmBar}
            role="alertdialog"
            aria-label="Discard unsaved changes"
          >
            <span>Discard unsaved changes?</span>
            <div className={styles.confirmActions}>
              <button
                type="button"
                className={styles.dangerButton}
                onClick={confirmDiscardAndProceed}
              >
                Discard
              </button>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => setConfirmDiscardAction(null)}
              >
                Keep Editing
              </button>
            </div>
          </div>
        )}

        <div
          className={`${styles.body} ${hasRefinementClearance ? styles.bodyWithRefinement : ""}`}
        >
          {errorNotice !== null && (
            <div className={styles.errorNoticeBanner} role="alert">
              <div className={styles.errorNoticeText}>
                <AlertTriangle size={16} aria-hidden="true" />
                <span>{errorNotice}</span>
              </div>
              <button
                type="button"
                className={styles.errorNoticeDismiss}
                aria-label="Dismiss error notice"
                onClick={dismissErrorNotice}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          )}

          <InspectorHeaderAndBanners
            entityId={entityId}
            lookup={lookup}
            headingId={headingId}
            isDesktop={isDesktop}
            isBusy={isBusy}
            isResolved={isResolved}
            isDirectlyDeferred={isDirectlyDeferred}
            derivedNode={derivedNode}
            derivedTask={derivedTask}
            derivedDeliverable={derivedDeliverable}
            derivedGate={derivedGate}
            currentTitle={currentTitle}
            titleEditor={titleEditor}
            setTitleEditor={setTitleEditor}
            titleRemoteChanged={titleRemoteChanged}
            canSaveTitle={canSaveTitle}
            startTitleEdit={startTitleEdit}
            submitTitleEdit={submitTitleEdit}
            titleInputRef={titleInputRef}
            isOverflowOpen={isOverflowOpen}
            setIsOverflowOpen={setIsOverflowOpen}
            activitySectionRef={activitySectionRef}
            cancellationSectionRef={cancellationSectionRef}
            applyScheduledDate={applyScheduledDate}
            renderEntityChip={renderEntityChip}
          />

          {lookup.type === "task" &&
            (lookup.entity.recurrence !== null || derivedTask?.has_occurrence_history === true) && (
              <InspectorMaintenanceHistory taskId={entityId} isBusy={isBusy} />
            )}

          {lookup.type === "space" && (
            <InspectorSpaceSection
              space={lookup.entity}
              entityId={entityId}
              activePicker={activePicker}
              onTogglePicker={togglePicker}
              onClosePicker={closePicker}
              onSpecsDirtyChange={setIsSpecsCardDirty}
              renderEntityChip={renderEntityChip}
            />
          )}

          {lookup.type === "fixture" && (
            <InspectorFixtureSection
              fixture={lookup.entity}
              isBusy={isBusy}
              isFixtureTargetPickerOpen={isFixtureTargetPickerOpen}
              setIsFixtureTargetPickerOpen={setIsFixtureTargetPickerOpen}
              fixtureNotesDraft={fixtureNotesDraft}
              fixtureNotesEntityId={fixtureNotesEntityId}
              onChangeFixtureNotes={(nextId, nextDraft) => {
                setFixtureNotesEntityId(nextId);
                setFixtureNotesDraft(nextDraft);
              }}
              renderEntityChip={renderEntityChip}
            />
          )}

          <InspectorRelationshipsSection
            entityId={entityId}
            lookup={lookup}
            derivedNode={derivedNode}
            derivedTask={derivedTask}
            derivedGate={derivedGate}
            isResolved={isResolved}
            sortedContacts={sortedContacts}
            isBusy={isBusy}
            activePicker={activePicker}
            isTargetsPickerOpen={isTargetsPickerOpen}
            setIsTargetsPickerOpen={setIsTargetsPickerOpen}
            blocksSectionRef={blocksSectionRef}
            advancesSectionRef={advancesSectionRef}
            contactsSectionRef={contactsSectionRef}
            onTogglePicker={togglePicker}
            onClosePicker={closePicker}
            onCommitRelationshipPicker={commitRelationshipPicker}
            renderEntityChip={renderEntityChip}
          />

          {lookup.type === "bundle" && (
            <InspectorBundleSection
              entityId={entityId}
              sortedContacts={sortedContacts}
              isBusy={isBusy}
              activePicker={activePicker}
              onTogglePicker={togglePicker}
              onClosePicker={closePicker}
              onCommitRelationshipPicker={commitRelationshipPicker}
              renderEntityChip={renderEntityChip}
            />
          )}

          {lookup.type === "contact" && (
            <InspectorContactSection
              contact={lookup.entity}
              entityId={entityId}
              isBusy={isBusy}
              setIsBusy={setIsBusy}
              contactRowCheckInId={contactRowCheckInId}
              setContactRowCheckInId={setContactRowCheckInId}
              activitySectionRef={activitySectionRef}
              onTimelineDirtyChange={setIsTimelineDirty}
              onTimelineDraftTextChange={setTimelineDraftText}
              renderEntityChip={renderEntityChip}
            />
          )}

          <InspectorDetailsSection
            entityId={entityId}
            lookup={lookup}
            derivedTask={derivedTask}
            derivedGate={derivedGate}
            isResolved={isResolved}
            isBusy={isBusy}
            currentDescription={currentDescription}
            currentBundleNotes={currentBundleNotes}
            currentContactDetails={currentContactDetails}
            descEditor={descEditor}
            setDescEditor={setDescEditor}
            isDescDirty={isDescDirty}
            descRemoteChanged={descRemoteChanged}
            submitDescriptionEdit={submitDescriptionEdit}
            notesEditor={notesEditor}
            setNotesEditor={setNotesEditor}
            isNotesDirty={isNotesDirty}
            notesRemoteChanged={notesRemoteChanged}
            submitBundleNotesEdit={submitBundleNotesEdit}
            contactEditor={contactEditor}
            setContactEditor={setContactEditor}
            isContactDirty={isContactDirty}
            contactRemoteChanged={contactRemoteChanged}
            submitContactDetailsEdit={submitContactDetailsEdit}
            isCheckInEditorOpen={isCheckInEditorOpen}
            setIsCheckInEditorOpen={setIsCheckInEditorOpen}
            applyCheckIn={applyCheckIn}
            applyScheduledDate={applyScheduledDate}
          />

          {extraSectionsSlot?.(entityId)}

          {lookup.type !== "contact" && (
            <section ref={activitySectionRef} className={styles.section}>
              <h3 className={styles.sectionTitle}>Activity Timeline</h3>
              <ActivityTimelineSection
                entityId={entityId}
                entityType={lookup.type}
                entityTitle={currentTitle}
                onDirtyChange={setIsTimelineDirty}
                onDraftTextChange={setTimelineDraftText}
              />
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

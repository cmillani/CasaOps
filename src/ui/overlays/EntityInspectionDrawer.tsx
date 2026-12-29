import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Filter,
  GitFork,
  Link2,
  Mail,
  MapPin,
  Maximize2,
  MessageCircle,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Phone,
  Pin,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import type React from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type BundleContactRole,
  type BundleKind,
  type CasaOpsGraph,
  type Contact,
  compareIds,
  compareStringsDeterministic,
  type DerivedBlockableBase,
  type DerivedGraphState,
  type EntityId,
  type ExecutionType,
  type FixtureKind,
  type GateBallInCourt,
  getContactAggregatedTimeline,
  getEntity,
  getEntityRegions,
  getEntityTitle,
  getFixtureRoomMismatchWarnings,
  getOwnRecordValue,
  getTaskInheritedSpaceSpecs,
  type IsoDate,
  isResolvedNode,
  type Priority,
  updateTask,
} from "../../domain";
import { computeScheduleConflict } from "../../domain/calendar";
import { DiscoveryFulfillsRepairBanner } from "../discovery/DiscoveryFulfillsRepairBanner";
import { buildContactChannels } from "../format/contacts";
import { addIsoDays, formatCheckInDate, formatShortDate, formatUnlockDate } from "../format/dates";
import {
  BALL_IN_COURT_LABELS,
  BUNDLE_CONTACT_ROLE_LABELS,
  BUNDLE_KIND_LABELS,
  describeBlockingReasons,
  ENTITY_TYPE_LABELS,
  EXECUTION_TYPE_LABELS,
  PRIORITY_LABELS,
} from "../format/labels";
import { getLiveStatusPill } from "../format/status";
import type { BatchRelationshipEdge } from "../pickers/relationshipBatch";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import { ActivityTimelineSection } from "../timeline/ActivityTimelineSection";
import styles from "./EntityInspectionDrawer.module.css";
import { ReferenceSpecsCard } from "./ReferenceSpecsCard";
import {
  RelationshipPicker,
  type RelationshipPickerCommit,
  type RelationshipPickerMode,
} from "./RelationshipPicker";

export interface EntityInspectionDrawerProps {
  readonly extraSectionsSlot?: (entityId: EntityId) => React.ReactNode;
}

interface TextDraftState {
  readonly baseline: string;
  readonly draft: string;
}

interface ContactDraftValues {
  readonly role_or_trade: string;
  readonly phone: string;
  readonly email: string;
  readonly notes: string;
}

interface ContactDraftState {
  readonly baseline: ContactDraftValues;
  readonly draft: ContactDraftValues;
}

type ContactWorkBucket = "overdue" | "waiting" | "my_turn" | "locked_gates" | "blocked_paused";

interface ContactRowHoldState {
  readonly sourceBucket: ContactWorkBucket;
  readonly expectedBallInCourt: GateBallInCourt;
}

interface ContactWorkItem {
  readonly id: EntityId;
  readonly entityType: "task" | "gate";
  readonly title: string;
  readonly ballInCourt: GateBallInCourt;
  readonly followUpDate: string | null;
  readonly viaBundleTitle: string | null;
  readonly blockerSummary: string | null;
  readonly isPaused: boolean;
  readonly unlockDate: string | null;
  readonly holdsCount: number;
  readonly naturalBucket: ContactWorkBucket;
}

const CONTACT_ROW_HOLD_MS = 4000;

const CONTACT_BUCKET_LABELS: Record<ContactWorkBucket, string> = {
  overdue: "Overdue",
  waiting: "Waiting on Them",
  my_turn: "My Turn",
  locked_gates: "Locked Gates",
  blocked_paused: "Blocked & Paused",
};

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function formatMonthDay(isoDate: string): string {
  const parts = isoDate.split("-");
  const monthIndex = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const monthName = SHORT_MONTHS[monthIndex];
  if (monthName === undefined || !Number.isFinite(day)) {
    return isoDate;
  }
  return `${monthName} ${day}`;
}

function getTaskCompleteDisabledReason(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  taskId: EntityId,
): string | null {
  const task = graph.tasks[taskId];
  const derivedTask = derived.tasks[taskId];
  if (task === undefined || derivedTask === undefined) {
    return null;
  }
  if (task.status === "deferred") {
    return "Paused (deferred) — resume first";
  }
  const reasons: string[] = [];
  if (derivedTask.is_blocked) {
    reasons.push(describeBlockingReasons(derivedTask.blocking_reasons, 0));
  }
  if (derivedTask.is_effectively_deferred) {
    const causes = derivedTask.deferred_via_ids
      .map((id) => getEntityTitle(graph, id) ?? id)
      .join(", ");
    reasons.push(`Paused via ${causes}`);
  }
  const activeOpenChildCount = Math.max(
    0,
    derivedTask.unresolved_child_count - derivedTask.deferred_child_ids.length,
  );
  if (activeOpenChildCount > 0) {
    reasons.push(
      `${activeOpenChildCount} open ${activeOpenChildCount === 1 ? "subtask" : "subtasks"}`,
    );
  }
  if (derivedTask.deferred_child_ids.length > 0) {
    reasons.push(
      `${derivedTask.deferred_child_ids.length} paused ${derivedTask.deferred_child_ids.length === 1 ? "subtask" : "subtasks"}`,
    );
  }
  return reasons.length > 0 ? reasons.join(" · ") : null;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const PRIORITIES: readonly Priority[] = ["P0", "P1", "P2", "P3"];

const EXECUTION_TYPES: readonly ExecutionType[] = [
  "diy",
  "outreach",
  "purchase",
  "vendor",
  "coordination",
  "discovery",
];

const BUNDLE_KINDS: readonly BundleKind[] = ["vendor_quote", "work_window", "purchase_batch"];

const BUNDLE_ROLES: readonly BundleContactRole[] = ["selected", "candidate", "rejected"];

const PRIORITY_RANK: Record<Priority, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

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

function resolveRootDeferredIds(
  derived: DerivedGraphState,
  candidateIds: readonly EntityId[],
): EntityId[] {
  const roots = new Set<EntityId>();
  for (const id of candidateIds) {
    const taskState = derived.tasks[id];
    if (taskState !== undefined && taskState.deferred_via_ids.length > 0) {
      for (const viaId of taskState.deferred_via_ids) {
        roots.add(viaId);
      }
    } else {
      roots.add(id);
    }
  }
  return Array.from(roots);
}

function diffIsoDays(laterIso: string, earlierIso: string): number {
  const diffMs = Date.parse(`${laterIso}T00:00:00Z`) - Date.parse(`${earlierIso}T00:00:00Z`);
  if (Number.isNaN(diffMs)) return 0;
  return Math.max(0, Math.round(diffMs / 86_400_000));
}

function isContactDraftDifferent(a: ContactDraftValues, b: ContactDraftValues): boolean {
  return (
    a.role_or_trade !== b.role_or_trade ||
    a.phone !== b.phone ||
    a.email !== b.email ||
    a.notes !== b.notes
  );
}

function ContactChannelButtons({ contact }: { readonly contact: Contact }): React.JSX.Element {
  const channels = buildContactChannels(contact);
  if (channels.whatsappHref === null && channels.telHref === null && channels.mailtoHref === null) {
    return <span className={styles.mutedText}>No phone or email saved</span>;
  }
  return (
    <div className={styles.channelRow}>
      {channels.whatsappHref !== null && (
        <a
          href={channels.whatsappHref}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.channelLink}
        >
          <MessageCircle size={14} aria-hidden="true" />
          <span>WhatsApp</span>
        </a>
      )}
      {channels.telHref !== null && (
        <a href={channels.telHref} className={styles.channelLink}>
          <Phone size={14} aria-hidden="true" />
          <span>Call</span>
        </a>
      )}
      {channels.mailtoHref !== null && (
        <a href={channels.mailtoHref} className={styles.channelLink}>
          <Mail size={14} aria-hidden="true" />
          <span>Email</span>
        </a>
      )}
    </div>
  );
}

export function EntityInspectionDrawer({
  extraSectionsSlot,
}: EntityInspectionDrawerProps): React.JSX.Element | null {
  const {
    route,
    navigateToGraph,
    setDrawerDirty,
    drawerStack,
    drawerScrollTarget,
    clearDrawerScrollTarget,
    popInspectEntity,
    closeInspectEntity,
    pushInspectEntity,
    graph,
    derived,
    today,
    filterFocusToSpace,
    completeOrUnlock,
    setTaskOrDeliverableInProgress,
    reopenEntity,
    handOffEntity,
    takeTurnEntity,
    setEntityBallInCourt,
    setEntityParent,
    updateCheckInDates,
    updateGateUnlockDate,
    dismissCancellationReviewItem,
    dismissAllCancellationReviews,
    resumeDeferredTargets,
    requestDeferEntity,
    requestCancelEntity,
    linkContactToEntity,
    unlinkContactFromEntity,
    updateBundleVendorRole,
    updateEntityTitle,
    updateSpaceFields,
    updateGateFields,
    updateDeliverableFields,
    updateTaskFields,
    updateBundleFields,
    updateContactFields,
    commitAtomicGraphChange,
    addDependencyEdge,
    removeDependencyEdge,
    addFulfillsEdge,
    removeFulfillsEdge,
    addAdvancesEdge,
    removeAdvancesEdge,
    addInSpaceEdge,
    removeInSpaceEdge,
    addInBundleEdge,
    removeInBundleEdge,
    addRelationshipEdges,
    navigateToBlueprintMap,
    startLinkOnMap,
    updateFixtureFields,
    addTargetsEdge,
    removeTargetsEdge,
    moveBlueprintFixtureToSpace,
    openCapture,
    openDiscoveryExpansion,
    openBulkWireModal,
    openDeleteEntityModal,
    openCreateModal,
    openSpecsPreview,
    copyText,
    onViewInGraph,
    onExpandDiscovery,
    refinement,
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
    errorNotice,
    dismissErrorNotice,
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
  const [selectedContactId, setSelectedContactId] = useState("");
  const [selectedBundleVendorId, setSelectedBundleVendorId] = useState("");
  const [showCompletedBundleMembers, setShowCompletedBundleMembers] = useState(false);
  const [showContactBlockedPaused, setShowContactBlockedPaused] = useState(false);
  const [showContactResolved, setShowContactResolved] = useState(false);
  const [expandedContactBundles, setExpandedContactBundles] = useState<Record<EntityId, boolean>>(
    {},
  );
  const [contactRowCheckInId, setContactRowCheckInId] = useState<EntityId | null>(null);
  const [heldContactRows, setHeldContactRows] = useState<Record<EntityId, ContactRowHoldState>>({});
  const [copiedRecovery, setCopiedRecovery] = useState(false);
  const [isBusy, setIsBusy] = useState(false);

  const drawerRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const lastEntityIdRef = useRef<EntityId | null>(null);
  const contactHoldTimersRef = useRef<Map<EntityId, number>>(new Map());
  const blocksSectionRef = useRef<HTMLElement | null>(null);
  const contactsSectionRef = useRef<HTMLElement | null>(null);
  const cancellationSectionRef = useRef<HTMLElement | null>(null);
  const advancesSectionRef = useRef<HTMLElement | null>(null);
  const activitySectionRef = useRef<HTMLElement | null>(null);

  const headingId = useId();
  const contactSelectId = useId();
  const bundleVendorSelectId = useId();
  const isOpen = entityId !== null;
  const hasRefinementClearance = refinement !== null;

  // Ensure all No-Teleport Row Hold timers are cleared on unmount.
  useEffect(() => {
    return () => {
      for (const timerId of contactHoldTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      contactHoldTimersRef.current.clear();
    };
  }, []);

  // Reset edit & menu state ONLY when inspected entityId changes (never on remote deletion or unrelated updates).
  useEffect(() => {
    if (lastEntityIdRef.current !== entityId) {
      lastEntityIdRef.current = entityId;
      for (const timerId of contactHoldTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      contactHoldTimersRef.current.clear();
      setHeldContactRows({});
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
      setSelectedContactId("");
      setSelectedBundleVendorId("");
      setShowCompletedBundleMembers(false);
      setShowContactBlockedPaused(false);
      setShowContactResolved(false);
      setExpandedContactBundles({});
      setContactRowCheckInId(null);
      setCopiedRecovery(false);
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

  if (entityId === null) {
    return null;
  }

  const previousEntityTitle =
    previousEntityId !== null ? (getEntityTitle(graph, previousEntityId) ?? previousEntityId) : "";

  const handleTrapTab = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isDesktop || activePicker !== null || event.key !== "Tab") {
      return;
    }
    const drawerEl = drawerRef.current;
    if (drawerEl === null) {
      return;
    }
    const focusables = Array.from(drawerEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (first === undefined || last === undefined) {
      return;
    }
    if (event.shiftKey) {
      if (document.activeElement === first || !drawerEl.contains(document.activeElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !drawerEl.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  };

  // Remote-deleted entity handling (AC-9 recovery banner if user had an open draft!)
  if (lookup === null) {
    const recoveredDraftParts: string[] = [];
    if (titleEditor !== null && titleEditor.draft.trim() !== "") {
      recoveredDraftParts.push(titleEditor.draft);
    }
    if (descEditor !== null && descEditor.draft.trim() !== "") {
      recoveredDraftParts.push(descEditor.draft);
    }
    if (notesEditor !== null && notesEditor.draft.trim() !== "") {
      recoveredDraftParts.push(notesEditor.draft);
    }
    if (contactEditor !== null) {
      const contactLines = [
        contactEditor.draft.role_or_trade,
        contactEditor.draft.phone,
        contactEditor.draft.email,
        contactEditor.draft.notes,
      ].filter((part) => part.trim() !== "");
      if (contactLines.length > 0) {
        recoveredDraftParts.push(contactLines.join("\n"));
      }
    }
    if (hasTimelineDraftText) {
      recoveredDraftParts.push(timelineDraftText);
    }
    const hasOpenDraft =
      titleEditor !== null ||
      descEditor !== null ||
      notesEditor !== null ||
      contactEditor !== null ||
      hasTimelineDraftText;
    const recoveredText = recoveredDraftParts.join("\n\n");

    return (
      <div className={styles.backdrop}>
        <div
          ref={drawerRef}
          role="dialog"
          aria-modal={!isDesktop}
          aria-label="Entity not found"
          tabIndex={-1}
          className={`${styles.drawer} ${isDesktop && isExpanded ? styles.drawerExpanded : ""}`}
          onKeyDown={handleTrapTab}
        >
          <div className={styles.topBar}>
            <div className={styles.topBarGroup}>
              {drawerStack.length > 1 && (
                <button type="button" className={styles.backButton} onClick={popInspectEntity}>
                  <ArrowLeft size={16} aria-hidden="true" />
                  <span className={styles.backLabel}>← Back to {previousEntityTitle}</span>
                </button>
              )}
            </div>
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Close drawer"
              onClick={closeInspectEntity}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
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
            {hasOpenDraft ? (
              <div className={styles.staleBanner} role="alert">
                <p className={styles.staleBannerText}>
                  This item was deleted in another tab — copy your text before closing
                </p>
                <textarea
                  readOnly
                  aria-label="Recovered unsaved draft"
                  className={styles.textarea}
                  value={recoveredText}
                />
                <div className={styles.titleEditActions}>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() => {
                      void copyText(recoveredText).then((ok) => {
                        if (ok) setCopiedRecovery(true);
                      });
                    }}
                  >
                    <Copy size={15} aria-hidden="true" />
                    <span>{copiedRecovery ? "Copied" : "Copy"}</span>
                  </button>
                  <button type="button" className={styles.primaryButton} disabled>
                    Save
                  </button>
                </div>
              </div>
            ) : (
              <p className={styles.mutedText}>This item no longer exists.</p>
            )}
          </div>
        </div>
      </div>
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
      let ok = false;
      const patch = { description: descEditor.draft };
      switch (lookup.type) {
        case "space":
          ok = await updateSpaceFields(entityId, patch);
          break;
        case "gate":
          ok = await updateGateFields(entityId, patch);
          break;
        case "deliverable":
          ok = await updateDeliverableFields(entityId, patch);
          break;
        case "task":
          ok = await updateTaskFields(entityId, patch);
          break;
        case "bundle":
          ok = await updateBundleFields(entityId, patch);
          break;
        case "contact":
          break;
      }
      if (ok) {
        setDescEditor(null);
      }
    } finally {
      setIsBusy(false);
    }
  };

  const submitBundleNotesEdit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (notesEditor === null || lookup.type !== "bundle" || isBusy) return;
    setIsBusy(true);
    try {
      const ok = await updateBundleFields(entityId, { notes: notesEditor.draft });
      if (ok) {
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
      const ok = await updateContactFields(entityId, {
        role_or_trade: contactEditor.draft.role_or_trade,
        phone: contactEditor.draft.phone,
        email: contactEditor.draft.email,
        notes: contactEditor.draft.notes,
      });
      if (ok) {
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

  const commitRelationshipPicker = async (
    mode: Exclude<RelationshipPickerMode, "parent_of">,
    commit: RelationshipPickerCommit,
  ): Promise<boolean> => {
    const edges: BatchRelationshipEdge[] = [];
    for (const candId of commit.candidateIds) {
      switch (mode) {
        case "blocked_by":
          edges.push({ kind: "depends_on", fromId: entityId, toId: candId });
          break;
        case "blocks_unlocks":
          edges.push({ kind: "depends_on", fromId: candId, toId: entityId });
          break;
        case "work_to_deliver":
          edges.push({ kind: "fulfills", taskId: candId, deliverableId: entityId });
          break;
        case "delivers":
          edges.push({ kind: "fulfills", taskId: entityId, deliverableId: candId });
          break;
        case "actions_pushing_gate":
          edges.push({ kind: "advances", taskId: candId, gateId: entityId });
          break;
        case "pushes":
          edges.push({ kind: "advances", taskId: entityId, gateId: candId });
          break;
        case "in_space":
          edges.push({ kind: "in_space", entityId, spaceId: candId });
          break;
        case "in_bundle":
          edges.push({ kind: "in_bundle", entityId, bundleId: candId });
          break;
        case "bundle_members":
          edges.push({ kind: "in_bundle", entityId: candId, bundleId: entityId });
          break;
      }
    }
    for (const override of commit.blockedByOverrides) {
      edges.push({
        kind: "depends_on",
        fromId: override.deliverableId,
        toId: override.taskId,
      });
    }

    if (edges.length === 0) {
      return true;
    }

    // Preserve single-edge helpers when linking 1 edge (1 storage.save + tailored Undo label)
    if (edges.length === 1) {
      const only = edges[0];
      if (only !== undefined) {
        let ok = false;
        switch (only.kind) {
          case "depends_on":
            ok = await addDependencyEdge(only.fromId, only.toId);
            break;
          case "fulfills":
            ok = await addFulfillsEdge(only.taskId, only.deliverableId);
            break;
          case "advances":
            ok = await addAdvancesEdge(only.taskId, only.gateId);
            break;
          case "in_space":
            ok = await addInSpaceEdge(only.entityId, only.spaceId);
            break;
          case "in_bundle":
            ok = await addInBundleEdge(only.entityId, only.bundleId);
            break;
        }
        if (ok) setActivePicker(null);
        return ok;
      }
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

  // Blockable derived state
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

  // Inline disabled reason for blocked / containment-locked items
  let completeDisabledReason: string | null = null;
  if (!isResolved && !isDirectlyDeferred && derivedNode !== null) {
    const reasons: string[] = [];
    if (lookup.type === "gate" && derivedGate !== null) {
      const nonDateReasons = derivedGate.blocking_reasons.filter(
        (reason) => reason.kind !== "unlock_date",
      );
      if (nonDateReasons.length > 0 || derivedGate.locked_sub_gate_count > 0) {
        reasons.push(describeBlockingReasons(nonDateReasons, derivedGate.locked_sub_gate_count));
      }
    } else if (derivedNode.is_blocked) {
      reasons.push(describeBlockingReasons(derivedNode.blocking_reasons, 0));
    }

    if (derivedTask !== null) {
      if (derivedTask.is_effectively_deferred) {
        const causes = derivedTask.deferred_via_ids
          .map((id) => getEntityTitle(graph, id) ?? id)
          .join(", ");
        reasons.push(`Paused via ${causes}`);
      }
      const activeOpenChildCount = Math.max(
        0,
        derivedTask.unresolved_child_count - derivedTask.deferred_child_ids.length,
      );
      if (activeOpenChildCount > 0) {
        reasons.push(
          `${activeOpenChildCount} open ${activeOpenChildCount === 1 ? "subtask" : "subtasks"}`,
        );
      }
      if (derivedTask.deferred_child_ids.length > 0) {
        reasons.push(
          `${derivedTask.deferred_child_ids.length} paused ${derivedTask.deferred_child_ids.length === 1 ? "subtask" : "subtasks"}`,
        );
      }
    }

    if (derivedDeliverable !== null) {
      const activeOpenFulfillsCount = Math.max(
        0,
        derivedDeliverable.unresolved_fulfills_count -
          derivedDeliverable.deferred_fulfills_ids.length,
      );
      if (activeOpenFulfillsCount > 0) {
        reasons.push(
          `${activeOpenFulfillsCount} open delivery ${activeOpenFulfillsCount === 1 ? "step" : "steps"}`,
        );
      }
      if (derivedDeliverable.deferred_fulfills_ids.length > 0) {
        reasons.push(
          `${derivedDeliverable.deferred_fulfills_ids.length} paused delivery ${derivedDeliverable.deferred_fulfills_ids.length === 1 ? "step" : "steps"}`,
        );
      }
    }

    if (reasons.length > 0) {
      completeDisabledReason = reasons.join(" · ");
    }
  }

  const isGateEarlyUnlock =
    lookup.type === "gate" &&
    !isResolved &&
    completeDisabledReason === null &&
    lookup.entity.unlock_date !== null &&
    lookup.entity.unlock_date > today;

  // Active undismissed CancellationReviews for this entity (AC-3)
  const activeCancellationReviews = graph.cancellation_reviews.filter(
    (review) => review.dependent_id === entityId && review.dismissed_at === null,
  );

  // Needs Next Action entry if applicable
  const needsNextActionEntry =
    derived.queues.needs_next_action.find((entry) => entry.entity_id === entityId) ?? null;
  const isReadyInQueue = derived.queues.ready_to_complete_or_unlock.includes(entityId);
  const deferredQueueEntry =
    derived.queues.deferred.find((entry) => entry.entity_id === entityId) ?? null;

  // Common relationship edges for blockable entities
  const upstreamDeps = graph.edges.depends_on
    .filter((edge) => edge.from_id === entityId)
    .map((edge) => edge.to_id);
  const downstreamDeps = graph.edges.depends_on
    .filter((edge) => edge.to_id === entityId)
    .map((edge) => edge.from_id);

  const directSpaceIds = graph.edges.in_space
    .filter((edge) => edge.entity_id === entityId)
    .map((edge) => edge.space_id);

  const inheritedSpaceIds: EntityId[] = [];
  if (lookup.type === "task") {
    const directSet = new Set(directSpaceIds);
    const seenInherited = new Set<EntityId>();
    const fulfilledDelivIds = graph.edges.fulfills
      .filter((edge) => edge.task_id === entityId)
      .map((edge) => edge.deliverable_id);
    for (const delivId of fulfilledDelivIds) {
      for (const edge of graph.edges.in_space) {
        if (
          edge.entity_id === delivId &&
          !directSet.has(edge.space_id) &&
          !seenInherited.has(edge.space_id)
        ) {
          seenInherited.add(edge.space_id);
          inheritedSpaceIds.push(edge.space_id);
        }
      }
    }
    let parentCursor = lookup.entity.parent_id;
    while (parentCursor !== null) {
      for (const edge of graph.edges.in_space) {
        if (
          edge.entity_id === parentCursor &&
          !directSet.has(edge.space_id) &&
          !seenInherited.has(edge.space_id)
        ) {
          seenInherited.add(edge.space_id);
          inheritedSpaceIds.push(edge.space_id);
        }
      }
      parentCursor = graph.tasks[parentCursor]?.parent_id ?? null;
    }
  }

  // Room Specs count for Task / Deliverable Specs (N) chip (AC-2)
  let roomSpecsCount = 0;
  if (lookup.type === "task") {
    const inheritedSpecsRes = getTaskInheritedSpaceSpecs(graph, entityId);
    if (inheritedSpecsRes.ok) {
      roomSpecsCount = inheritedSpecsRes.value.length;
    }
  } else if (lookup.type === "deliverable") {
    const directSpaceSet = new Set(directSpaceIds);
    roomSpecsCount = graph.reference_specs.filter((spec) =>
      directSpaceSet.has(spec.entity_id),
    ).length;
  }

  const bundleIds = graph.edges.in_bundle
    .filter((edge) => edge.entity_id === entityId)
    .map((edge) => edge.bundle_id);

  // Contacts on Task / Gate
  const directContactIds =
    lookup.type === "task" || lookup.type === "gate"
      ? graph.edges.has_contact
          .filter((edge) => edge.entity_id === entityId)
          .map((edge) => edge.contact_id)
      : [];
  const directContactIdSet = new Set(directContactIds);
  const unlinkedContacts = sortedContacts.filter((contact) => !directContactIdSet.has(contact.id));

  // Inherited bundle contacts for Task without direct contacts
  const inheritedTaskContacts: {
    readonly contact: Contact;
    readonly bundleTitle: string;
  }[] = [];
  if (lookup.type === "task" && directContactIds.length === 0) {
    const fallback = derived.task_contact_fallbacks[entityId];
    if (fallback !== undefined && fallback.kind !== "direct" && fallback.kind !== "none") {
      const candidateIds =
        fallback.kind === "inherited_single_candidate"
          ? [fallback.contact_id]
          : fallback.contact_ids;
      const fallbackBundleIds =
        fallback.kind === "inherited_single_candidate" ? [fallback.bundle_id] : fallback.bundle_ids;
      for (const cid of candidateIds) {
        const contact = graph.contacts[cid];
        if (contact === undefined) continue;
        const matchingBundleId =
          fallbackBundleIds.find((bid) =>
            graph.edges.has_contact.some((e) => e.entity_id === bid && e.contact_id === cid),
          ) ?? fallbackBundleIds[0];
        const bTitle =
          matchingBundleId !== undefined
            ? (getEntityTitle(graph, matchingBundleId) ?? matchingBundleId)
            : "Bundle";
        inheritedTaskContacts.push({ contact, bundleTitle: bTitle });
      }
    }
  }

  // Contact header Activity (N) jump chip count
  const contactAllLinkedRes =
    lookup.type === "contact" ? getContactAggregatedTimeline(graph, entityId, "all_linked") : null;
  const contactAllLinkedTimeline = contactAllLinkedRes?.ok ? contactAllLinkedRes.value : [];

  const canDeferOrCancel = (lookup.type === "task" || lookup.type === "deliverable") && !isResolved;

  const checkInEntityType =
    lookup.type === "task" ? "task" : lookup.type === "gate" ? "gate" : null;
  const currentFollowUpDate =
    lookup.type === "task" || lookup.type === "gate" ? lookup.entity.follow_up_date : null;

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

  const scheduleConflict =
    lookup.type === "task" &&
    (lookup.entity.status === "todo" || lookup.entity.status === "in_progress") &&
    derivedNode !== null &&
    !derivedNode.is_effectively_deferred
      ? computeScheduleConflict(graph, derived, entityId)
      : null;

  const applyScheduledDate = async (nextDate: IsoDate | null) => {
    if (lookup.type !== "task") return;
    const taskTitle = lookup.entity.title;
    setIsBusy(true);
    try {
      await commitAtomicGraphChange(
        (currentGraph, ctx) =>
          updateTask(currentGraph, entityId, { scheduled_date: nextDate }, ctx),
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

  // Highest effective priority across active members of a Bundle
  let bundleHighestPriority: Priority | null = null;
  if (lookup.type === "bundle") {
    const memberIds = graph.edges.in_bundle
      .filter((edge) => edge.bundle_id === entityId)
      .map((edge) => edge.entity_id);
    for (const memberId of memberIds) {
      if (isResolvedNode(graph, memberId)) continue;
      const memberPriority =
        derived.tasks[memberId]?.effective_priority ??
        derived.deliverables[memberId]?.effective_priority ??
        null;
      if (
        memberPriority !== null &&
        (bundleHighestPriority === null ||
          PRIORITY_RANK[memberPriority] < PRIORITY_RANK[bundleHighestPriority])
      ) {
        bundleHighestPriority = memberPriority;
      }
    }
  }

  const renderOverflowMenu = () => (
    <div className={styles.overflowWrapper}>
      <button
        type="button"
        className={styles.secondaryButton}
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={isOverflowOpen}
        onClick={() => setIsOverflowOpen((prev) => !prev)}
      >
        <MoreHorizontal size={18} aria-hidden="true" />
      </button>
      {isOverflowOpen && (
        <div role="menu" className={styles.overflowMenu}>
          {canDeferOrCancel && !isDirectlyDeferred && (
            <button
              type="button"
              role="menuitem"
              className={styles.overflowMenuItem}
              onClick={() => {
                setIsOverflowOpen(false);
                void requestDeferEntity(entityId);
              }}
            >
              Pause (Defer)
            </button>
          )}
          {canDeferOrCancel && (
            <button
              type="button"
              role="menuitem"
              className={`${styles.overflowMenuItem} ${styles.overflowMenuDanger}`}
              onClick={() => {
                setIsOverflowOpen(false);
                void requestCancelEntity(entityId);
              }}
            >
              Cancel
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className={`${styles.overflowMenuItem} ${styles.overflowMenuDanger}`}
            onClick={() => {
              setIsOverflowOpen(false);
              openDeleteEntityModal(entityId);
            }}
          >
            <Trash2 size={15} aria-hidden="true" />
            <span>Delete {ENTITY_TYPE_LABELS[lookup.type]}</span>
          </button>
        </div>
      )}
    </div>
  );

  const scheduleContactRowHold = (
    itemId: EntityId,
    sourceBucket: ContactWorkBucket,
    expectedBallInCourt: GateBallInCourt,
  ) => {
    const existingTimer = contactHoldTimersRef.current.get(itemId);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
    }
    setHeldContactRows((prev) => ({
      ...prev,
      [itemId]: { sourceBucket, expectedBallInCourt },
    }));
    const timerId = window.setTimeout(() => {
      contactHoldTimersRef.current.delete(itemId);
      setHeldContactRows((prev) => {
        if (!Object.hasOwn(prev, itemId)) {
          return prev;
        }
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
    }, CONTACT_ROW_HOLD_MS);
    contactHoldTimersRef.current.set(itemId, timerId);
  };

  const handleContactRowTurnToggle = async (
    item: ContactWorkItem,
    bucket: ContactWorkBucket,
  ): Promise<void> => {
    setIsBusy(true);
    try {
      let ok = false;
      let nextOwner: GateBallInCourt = "me";
      if (item.ballInCourt === "me") {
        nextOwner = "external";
        ok = await handOffEntity(item.id);
      } else if (item.ballInCourt === "external") {
        nextOwner = "me";
        ok = await takeTurnEntity(item.id);
      } else {
        nextOwner = "me";
        ok = await setEntityBallInCourt(item.id, "me", { preserveFollowUpDate: true });
      }
      if (ok) {
        const rawHold = heldContactRows[item.id];
        const activeSourceBucket =
          rawHold !== undefined && item.ballInCourt === rawHold.expectedBallInCourt
            ? rawHold.sourceBucket
            : bucket;
        scheduleContactRowHold(item.id, activeSourceBucket, nextOwner);
      }
    } finally {
      setIsBusy(false);
    }
  };

  // Contact Detail operational partition helper (covers all 5 buckets + 4000ms No-Teleport Row Hold)
  const renderContactWorkRow = (
    item: ContactWorkItem,
    bucket: ContactWorkBucket,
  ): React.JSX.Element => {
    const isRowCheckInOpen = contactRowCheckInId === item.id;
    const isOverdueRow = bucket === "overdue";
    const rawHold = heldContactRows[item.id];
    const activeHold =
      rawHold !== undefined && item.ballInCourt === rawHold.expectedBallInCourt
        ? rawHold
        : undefined;
    const movedBadgeLabel =
      activeHold !== undefined
        ? item.naturalBucket !== activeHold.sourceBucket
          ? `Moved to ${CONTACT_BUCKET_LABELS[item.naturalBucket]}`
          : item.ballInCourt === "external"
            ? "Turn: Waiting on Them"
            : "Turn: My Turn"
        : null;
    const turnButtonLabel =
      item.ballInCourt === "me"
        ? "Hand Off"
        : item.ballInCourt === "external"
          ? "My Turn"
          : "Take Turn";

    return (
      <div
        key={`${bucket}-${item.id}`}
        className={`${styles.contactWorkRow} ${isOverdueRow ? styles.contactWorkRowOverdue : ""}`}
      >
        <div className={styles.contactWorkHeader}>
          <button
            type="button"
            className={styles.contactNameButton}
            onClick={() => pushInspectEntity(item.id)}
          >
            {item.title}
          </button>
          <span className={styles.chipMeta}>
            {movedBadgeLabel !== null && (
              <span className={styles.movedBadge}>{movedBadgeLabel}</span>
            )}
            {item.viaBundleTitle !== null && (
              <span className={styles.statusPill}>via {item.viaBundleTitle}</span>
            )}
            {bucket === "overdue" && <span className={styles.statusPill}>Overdue</span>}
            {bucket === "locked_gates" && item.unlockDate !== null && (
              <span className={styles.statusPill}>
                {formatUnlockDate(item.unlockDate, today).text}
              </span>
            )}
            {bucket === "locked_gates" && item.holdsCount > 0 && (
              <span className={styles.statusPill}>
                Holds {item.holdsCount} {item.holdsCount === 1 ? "item" : "items"}
              </span>
            )}
            {bucket === "blocked_paused" && (
              <span className={styles.statusPill}>
                {item.isPaused ? "Paused" : (item.blockerSummary ?? "Blocked")}
              </span>
            )}
            {bucket !== "blocked_paused" && (
              <span className={styles.statusPill}>
                {getLiveStatusPill(graph, derived, item.id)}
              </span>
            )}
          </span>
        </div>

        <div className={styles.contactWorkActions}>
          <button
            type="button"
            className={styles.compactButton}
            disabled={isBusy}
            onClick={(event) => {
              event.stopPropagation();
              void handleContactRowTurnToggle(item, bucket);
            }}
          >
            {turnButtonLabel}
          </button>
          {(bucket === "overdue" || bucket === "waiting") && (
            <button
              type="button"
              className={styles.compactButton}
              disabled={isBusy}
              onClick={(event) => {
                event.stopPropagation();
                setContactRowCheckInId((prev) => (prev === item.id ? null : item.id));
              }}
            >
              <Calendar size={13} aria-hidden="true" />
              <span>Check-In</span>
            </button>
          )}
          {item.viaBundleTitle !== null && (
            <button
              type="button"
              className={styles.compactButton}
              disabled={isBusy}
              onClick={(event) => {
                event.stopPropagation();
                void linkContactToEntity(item.id, entityId, null);
              }}
            >
              <Pin size={13} aria-hidden="true" />
              <span>Pin to contact</span>
            </button>
          )}
        </div>

        {isRowCheckInOpen && (
          <div className={styles.dateEditor}>
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={isBusy}
              onClick={() => {
                void updateCheckInDates(
                  [{ id: item.id, entityType: item.entityType }],
                  addIsoDays(today, 2),
                ).then((ok) => {
                  if (ok) setContactRowCheckInId(null);
                });
              }}
            >
              +2d
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={isBusy}
              onClick={() => {
                void updateCheckInDates(
                  [{ id: item.id, entityType: item.entityType }],
                  addIsoDays(today, 7),
                ).then((ok) => {
                  if (ok) setContactRowCheckInId(null);
                });
              }}
            >
              +1w
            </button>
            <input
              type="date"
              aria-label={`Check-in date for ${item.title}`}
              className={styles.dateInput}
              value={item.followUpDate ?? ""}
              onChange={(event) => {
                const value = event.target.value;
                if (ISO_DATE_RE.test(value)) {
                  void updateCheckInDates(
                    [{ id: item.id, entityType: item.entityType }],
                    value,
                  ).then((ok) => {
                    if (ok) setContactRowCheckInId(null);
                  });
                }
              }}
            />
            {item.followUpDate !== null && (
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={isBusy}
                onClick={() => {
                  void updateCheckInDates(
                    [{ id: item.id, entityType: item.entityType }],
                    null,
                  ).then((ok) => {
                    if (ok) setContactRowCheckInId(null);
                  });
                }}
              >
                Clear
              </button>
            )}
          </div>
        )}
      </div>
    );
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
        onKeyDown={handleTrapTab}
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

          {/* Header, Inline Title Edit & Computed Status Bar */}
          <div className={styles.headerSection}>
            <div className={styles.badgeRow}>
              <span className={styles.typeBadge}>{ENTITY_TYPE_LABELS[lookup.type]}</span>
              {derivedNode !== null && (
                <span
                  className={`${styles.priorityBadge} ${priorityClassName(derivedNode.effective_priority)}`}
                >
                  {PRIORITY_LABELS[derivedNode.effective_priority].full}
                </span>
              )}
              {lookup.type === "bundle" && bundleHighestPriority !== null && (
                <span
                  className={`${styles.priorityBadge} ${priorityClassName(bundleHighestPriority)}`}
                >
                  {PRIORITY_LABELS[bundleHighestPriority].full}
                </span>
              )}
              <span className={styles.statusPill}>
                {getLiveStatusPill(graph, derived, entityId)}
              </span>
              {(lookup.type === "task" || lookup.type === "deliverable") && roomSpecsCount > 0 && (
                <button
                  type="button"
                  className={styles.jumpChip}
                  onClick={() =>
                    openSpecsPreview({
                      entityType: lookup.type,
                      entityId,
                    })
                  }
                >
                  <FileText size={13} aria-hidden="true" />
                  <span>Specs ({roomSpecsCount})</span>
                </button>
              )}
              {lookup.type === "contact" && (
                <button
                  type="button"
                  className={styles.jumpChip}
                  onClick={() => {
                    const el = activitySectionRef.current;
                    if (el !== null && typeof el.scrollIntoView === "function") {
                      el.scrollIntoView({ behavior: "smooth", block: "start" });
                    }
                  }}
                >
                  <Activity size={13} aria-hidden="true" />
                  <span>Activity ({contactAllLinkedTimeline.length})</span>
                </button>
              )}
            </div>

            {titleEditor !== null ? (
              <form
                className={styles.titleEditForm}
                onSubmit={(event) => {
                  void submitTitleEdit(event);
                }}
              >
                {titleRemoteChanged && (
                  <div className={styles.staleBanner} role="status">
                    <p className={styles.staleBannerText}>
                      Updated in another tab — Save replaces the newer text, or Discard &amp; Load
                      Latest.
                    </p>
                    <div className={styles.titleEditActions}>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() =>
                          setTitleEditor({ baseline: currentTitle, draft: currentTitle })
                        }
                      >
                        Discard &amp; Load Latest
                      </button>
                    </div>
                  </div>
                )}
                <input
                  ref={titleInputRef}
                  type="text"
                  aria-label="Title"
                  className={styles.titleInput}
                  value={titleEditor.draft}
                  onChange={(event) =>
                    setTitleEditor((prev) =>
                      prev !== null ? { ...prev, draft: event.target.value } : prev,
                    )
                  }
                />
                <div className={styles.titleEditActions}>
                  <button type="submit" className={styles.primaryButton} disabled={!canSaveTitle}>
                    Save
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() => setTitleEditor(null)}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <div className={styles.titleRow}>
                <h2 id={headingId} className={styles.title}>
                  {currentTitle}
                </h2>
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label="Edit title"
                  onClick={startTitleEdit}
                >
                  <Pencil size={16} aria-hidden="true" />
                </button>
              </div>
            )}

            {derivedNode?.is_priority_inherited && derivedNode.priority_source_id !== null && (
              <button
                type="button"
                className={styles.elevationButton}
                onClick={() => {
                  if (derivedNode.priority_source_id !== null) {
                    pushInspectEntity(derivedNode.priority_source_id);
                  }
                }}
              >
                Raised to {derivedNode.effective_priority} because it blocks{" "}
                {getEntityTitle(graph, derivedNode.priority_source_id) ??
                  derivedNode.priority_source_id}
              </button>
            )}

            {derivedNode !== null && derivedNode.blast_radius.total > 0 && (
              <p className={styles.blastRadius}>
                Unblocks {derivedNode.blast_radius.immediately_unblocks_ids.length} right away ·
                Helps move{" "}
                {Math.max(
                  0,
                  derivedNode.blast_radius.total -
                    derivedNode.blast_radius.immediately_unblocks_ids.length,
                )}{" "}
                others ({derivedNode.blast_radius.total} total downstream)
              </p>
            )}

            {/* Space-specific header action & progress */}
            {lookup.type === "space" &&
              (() => {
                const boundRoomRegion = graph.regions.find(
                  (r) =>
                    r.kind === "room" &&
                    r.status === "confirmed" &&
                    r.bound_entity_id === lookup.entity.id,
                );
                return (
                  <div className={styles.actionBar}>
                    <button
                      type="button"
                      className={styles.primaryButton}
                      onClick={() => {
                        filterFocusToSpace(lookup.entity.id);
                        if (!isDesktop) {
                          closeInspectEntity();
                        }
                      }}
                    >
                      <Filter size={16} aria-hidden="true" />
                      <span>Filter Focus to {lookup.entity.title}</span>
                    </button>
                    {boundRoomRegion !== undefined && (
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() =>
                          navigateToBlueprintMap({
                            floorId: boundRoomRegion.floor_id,
                            focusId: boundRoomRegion.id,
                            closeInspect: true,
                          })
                        }
                      >
                        <MapPin size={16} aria-hidden="true" />
                        <span>Show on map</span>
                      </button>
                    )}
                    {renderOverflowMenu()}
                    {(() => {
                      const rollup = derived.space_rollups[lookup.entity.id];
                      if (rollup === undefined || !rollup.has_active_or_done) {
                        return (
                          <span className={styles.mutedText}>
                            No active items
                            {rollup !== undefined && rollup.deferred > 0
                              ? ` · ${rollup.deferred} paused`
                              : ""}
                          </span>
                        );
                      }
                      return (
                        <span className={styles.mutedText}>
                          {rollup.done} / {rollup.done + rollup.active} done
                          {rollup.deferred > 0 ? ` · ${rollup.deferred} paused` : ""}
                        </span>
                      );
                    })()}
                  </div>
                );
              })()}

            {/* Fixture-specific header actions */}
            {lookup.type === "fixture" &&
              (() => {
                const boundCompRegion = graph.regions.find(
                  (r) =>
                    r.kind === "component" &&
                    r.status === "confirmed" &&
                    r.bound_entity_id === lookup.entity.id,
                );
                return (
                  <div className={styles.actionBar}>
                    {boundCompRegion !== undefined && (
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() =>
                          navigateToBlueprintMap({
                            floorId: boundCompRegion.floor_id,
                            focusId: boundCompRegion.id,
                            closeInspect: true,
                          })
                        }
                      >
                        <MapPin size={16} aria-hidden="true" />
                        <span>Show on map</span>
                      </button>
                    )}
                    {renderOverflowMenu()}
                  </div>
                );
              })()}

            {/* Bundle-specific header actions */}
            {lookup.type === "bundle" && (
              <div className={styles.actionBar}>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => openBulkWireModal({ bundleId: entityId })}
                >
                  <Link2 size={16} aria-hidden="true" />
                  <span>Link Gate</span>
                </button>
                {renderOverflowMenu()}
              </div>
            )}

            {/* Contact-specific header actions */}
            {lookup.type === "contact" && (
              <div className={styles.actionBar}>{renderOverflowMenu()}</div>
            )}

            {/* Blockable entity primary operational actions */}
            {derivedNode !== null && (
              <>
                <div className={styles.actionBar}>
                  {isResolved ? (
                    <button
                      type="button"
                      className={styles.primaryButton}
                      disabled={isBusy}
                      onClick={() => {
                        void reopenEntity(entityId);
                      }}
                    >
                      <RotateCcw size={16} aria-hidden="true" />
                      <span>Reopen</span>
                    </button>
                  ) : isDirectlyDeferred ? (
                    <button
                      type="button"
                      className={styles.primaryButton}
                      disabled={isBusy}
                      onClick={() => {
                        void resumeDeferredTargets([entityId]);
                      }}
                    >
                      Resume
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={styles.primaryButton}
                        disabled={isBusy || completeDisabledReason !== null}
                        onClick={() => {
                          void completeOrUnlock(entityId);
                        }}
                      >
                        <Check size={16} aria-hidden="true" />
                        <span>
                          {lookup.type === "gate"
                            ? isGateEarlyUnlock
                              ? "Unlock Early"
                              : "Unlock Gate"
                            : "Mark Done"}
                        </span>
                      </button>

                      {(lookup.type === "task" || lookup.type === "deliverable") && (
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          disabled={isBusy}
                          onClick={() => {
                            void setTaskOrDeliverableInProgress(
                              entityId,
                              lookup.entity.status !== "in_progress",
                            );
                          }}
                        >
                          {lookup.entity.status === "in_progress"
                            ? lookup.type === "task"
                              ? "Back to To Do"
                              : "Back to Planned"
                            : "Start"}
                        </button>
                      )}

                      {(lookup.type === "task" ||
                        (lookup.type === "gate" && lookup.entity.ball_in_court !== "none")) &&
                        (lookup.entity.ball_in_court === "me" ? (
                          <button
                            type="button"
                            className={styles.secondaryButton}
                            disabled={isBusy}
                            onClick={() => {
                              void handOffEntity(entityId);
                            }}
                          >
                            Hand Off
                          </button>
                        ) : (
                          <button
                            type="button"
                            className={styles.secondaryButton}
                            disabled={isBusy}
                            onClick={() => {
                              void takeTurnEntity(entityId);
                            }}
                          >
                            My Turn
                          </button>
                        ))}
                    </>
                  )}

                  {lookup.type === "gate" && (
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      onClick={() => openBulkWireModal({ gateId: entityId })}
                    >
                      <Link2 size={16} aria-hidden="true" />
                      <span>Link to Bundle</span>
                    </button>
                  )}

                  {renderOverflowMenu()}
                </div>

                {isGateEarlyUnlock &&
                  lookup.type === "gate" &&
                  lookup.entity.unlock_date !== null && (
                    <p className={styles.helperNote}>
                      Scheduled for {formatMonthDay(lookup.entity.unlock_date)} — you can unlock
                      early
                    </p>
                  )}

                {completeDisabledReason !== null && (
                  <p className={styles.disabledReason}>{completeDisabledReason}</p>
                )}
              </>
            )}

            <div className={styles.actionBar}>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => {
                  if (onViewInGraph !== undefined) {
                    onViewInGraph(entityId);
                  } else {
                    navigateToGraph({
                      focusId: entityId,
                      push: true,
                      closeInspect: !isDesktop,
                    });
                  }
                }}
              >
                <GitFork size={16} aria-hidden="true" />
                <span>
                  {route.pillar === "graph" &&
                  route.graphFocusId !== null &&
                  route.graphFocusId !== entityId
                    ? "Focus only this item"
                    : "View in Graph"}
                </span>
              </button>
              {(lookup.type === "task" || lookup.type === "deliverable") &&
                (() => {
                  const mappedRegions = getEntityRegions(graph, entityId);
                  const firstRegion = mappedRegions[0];
                  return (
                    <>
                      {firstRegion !== undefined && (
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          onClick={() =>
                            navigateToBlueprintMap({
                              floorId: firstRegion.floor_id,
                              focusId: entityId,
                              closeInspect: true,
                            })
                          }
                        >
                          <MapPin size={16} aria-hidden="true" />
                          <span>Show on map</span>
                        </button>
                      )}
                      {graph.floor_plans.length > 0 && (
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          onClick={() => startLinkOnMap(entityId)}
                        >
                          <Link2 size={16} aria-hidden="true" />
                          <span>Link on map</span>
                        </button>
                      )}
                    </>
                  );
                })()}
            </div>
          </div>

          {lookup.type === "task" &&
            lookup.entity.execution_type === "discovery" &&
            lookup.entity.status !== "canceled" && (
              <DiscoveryFulfillsRepairBanner discoveryId={entityId} presentation="detail" />
            )}

          {/* Contextual State & Blocking Banners */}
          {activeCancellationReviews.length > 0 && (
            <section
              ref={cancellationSectionRef}
              aria-label="Prerequisite Canceled Alert"
              className={`${styles.banner} ${styles.bannerAlert}`}
            >
              <div className={styles.bannerHeader}>
                <h3 className={styles.bannerTitle}>Prerequisite Canceled</h3>
                {activeCancellationReviews.length >= 2 && (
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    disabled={isBusy}
                    onClick={() => {
                      void dismissAllCancellationReviews(entityId);
                    }}
                  >
                    Dismiss all ({activeCancellationReviews.length})
                  </button>
                )}
              </div>
              {activeCancellationReviews.map((review) => {
                const prereqTitle =
                  getEntityTitle(graph, review.canceled_prerequisite_id) ??
                  review.canceled_prerequisite_id;
                return (
                  <div key={review.id} className={styles.reviewRow}>
                    <button
                      type="button"
                      className={styles.contactNameButton}
                      onClick={() => pushInspectEntity(review.canceled_prerequisite_id)}
                    >
                      {prereqTitle}
                    </button>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      disabled={isBusy}
                      onClick={() => {
                        void dismissCancellationReviewItem(
                          entityId,
                          review.canceled_prerequisite_id,
                        );
                      }}
                    >
                      Dismiss
                    </button>
                  </div>
                );
              })}
            </section>
          )}

          {lookup.type === "task" && scheduleConflict !== null && (
            <section
              aria-label="Schedule date clash"
              className={`${styles.banner} ${styles.bannerNudge}`}
            >
              <h3 className={styles.bannerTitle}>Schedule Date Clash</h3>
              <p className={styles.bannerText}>
                Scheduled for{" "}
                {lookup.entity.scheduled_date !== null
                  ? formatShortDate(lookup.entity.scheduled_date, today)
                  : ""}{" "}
                — blocked by <strong>{scheduleConflict.blocker_title}</strong> (
                {scheduleConflict.blocker_type === "gate" ? "unlocks" : "scheduled"}{" "}
                {formatShortDate(scheduleConflict.blocker_date, today)})
                {scheduleConflict.additional_blocker_count > 0
                  ? ` · +${scheduleConflict.additional_blocker_count} other ${
                      scheduleConflict.additional_blocker_count === 1 ? "blocker" : "blockers"
                    }`
                  : ""}
              </p>
              <div className={styles.actionBar}>
                <button
                  type="button"
                  className={styles.primaryButton}
                  disabled={isBusy}
                  onClick={() => {
                    void applyScheduledDate(scheduleConflict.recommended_clear_date);
                  }}
                >
                  Move to {formatShortDate(scheduleConflict.recommended_clear_date, today)}
                </button>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => pushInspectEntity(scheduleConflict.blocker_id)}
                >
                  Inspect Blocker
                </button>
              </div>
            </section>
          )}

          {derivedNode !== null &&
            (derivedNode.is_blocked ||
              (derivedGate !== null && derivedGate.locked_sub_gate_count > 0)) && (
              <section
                aria-label="Blocking details"
                className={`${styles.banner} ${styles.bannerWarning}`}
              >
                <h3 className={styles.bannerTitle}>Currently Blocked</h3>
                <p className={styles.bannerText}>
                  {describeBlockingReasons(
                    derivedNode.blocking_reasons,
                    derivedGate?.locked_sub_gate_count ?? 0,
                  )}
                </p>
                {derivedNode.root_blockers.length > 0 && (
                  <div className={styles.chipList}>
                    {derivedNode.root_blockers.map((blocker) =>
                      renderEntityChip(blocker.node_id, undefined, "blocker"),
                    )}
                  </div>
                )}
              </section>
            )}

          {isReadyInQueue && (
            <section
              aria-label="Ready to complete"
              className={`${styles.banner} ${styles.bannerReady}`}
            >
              <h3 className={styles.bannerTitle}>
                {lookup.type === "gate" ? "Ready to Unlock" : "Ready to Complete"}
              </h3>
              <p className={styles.bannerText}>
                All child work is resolved and prerequisites are clear.
              </p>
            </section>
          )}

          {needsNextActionEntry !== null && (
            <section
              aria-label="Needs next action"
              className={`${styles.banner} ${styles.bannerWarning}`}
            >
              <h3 className={styles.bannerTitle}>Needs Next Action</h3>
              {needsNextActionEntry.reason === "no_delivery_step_yet" ? (
                <>
                  <p className={styles.bannerText}>
                    0 delivery steps · {derivedDeliverable?.done_prep_task_count ?? 0} prep done
                  </p>
                  <div className={styles.actionBar}>
                    <button
                      type="button"
                      className={styles.primaryButton}
                      onClick={() =>
                        openCapture({
                          initialEntityType: "task",
                          fulfillsDeliverableId: entityId,
                          sourceView: "deliverable_detail",
                        })
                      }
                    >
                      + Add Next Step
                    </button>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      onClick={() => {
                        void completeOrUnlock(entityId);
                      }}
                    >
                      Mark Done
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className={styles.bannerText}>
                    Stalled because remaining steps are paused (deferred).
                  </p>
                  <div className={styles.actionBar}>
                    <button
                      type="button"
                      className={styles.primaryButton}
                      onClick={() => {
                        const rawIds =
                          derivedDeliverable !== null
                            ? derivedDeliverable.deferred_fulfills_ids
                            : (derivedTask?.deferred_child_ids ?? []);
                        const roots = resolveRootDeferredIds(derived, rawIds);
                        if (roots.length > 0) {
                          void resumeDeferredTargets(roots);
                        }
                      }}
                    >
                      Resume Deferred Step
                    </button>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      onClick={() =>
                        openCapture(
                          lookup.type === "deliverable"
                            ? {
                                initialEntityType: "task",
                                fulfillsDeliverableId: entityId,
                                sourceView: "deliverable_detail",
                              }
                            : {
                                initialEntityType: "task",
                                parentTaskId: entityId,
                                sourceTaskId: entityId,
                                sourceView: "task_detail",
                              },
                        )
                      }
                    >
                      + Add Next Step
                    </button>
                  </div>
                </>
              )}
            </section>
          )}

          {isDirectlyDeferred && (
            <section
              aria-label="Paused status"
              className={`${styles.banner} ${styles.bannerWarning}`}
            >
              <h3 className={styles.bannerTitle}>
                Paused (Deferred)
                {deferredQueueEntry !== null &&
                deferredQueueEntry.active_blocked_dependent_ids.length > 0
                  ? ` — blocking ${deferredQueueEntry.active_blocked_dependent_ids.length} active ${deferredQueueEntry.active_blocked_dependent_ids.length === 1 ? "item" : "items"}`
                  : ""}
              </h3>
              {lookup.type === "task" &&
                (lookup.entity.scheduled_date !== null ||
                  lookup.entity.follow_up_date !== null) && (
                  <p className={styles.bannerText}>
                    Deferred — hidden from Calendar and reminders until resumed.
                  </p>
                )}
              <div className={styles.actionBar}>
                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={() => {
                    void resumeDeferredTargets([entityId]);
                  }}
                >
                  Resume
                </button>
              </div>
            </section>
          )}

          {!isDirectlyDeferred &&
            derivedNode !== null &&
            derivedNode.is_effectively_deferred &&
            derivedNode.deferred_via_ids.length > 0 && (
              <section
                aria-label="Effectively paused status"
                className={`${styles.banner} ${styles.bannerWarning}`}
              >
                <h3 className={styles.bannerTitle}>
                  Paused via{" "}
                  {derivedNode.deferred_via_ids
                    .map((id) => getEntityTitle(graph, id) ?? id)
                    .join(", ")}
                </h3>
                {lookup.type === "task" &&
                  (lookup.entity.scheduled_date !== null ||
                    lookup.entity.follow_up_date !== null) && (
                    <p className={styles.bannerText}>
                      Deferred — hidden from Calendar and reminders until resumed.
                    </p>
                  )}
                <div className={styles.chipList}>
                  {derivedNode.deferred_via_ids.map((id) =>
                    renderEntityChip(id, "Paused cause", "paused-via"),
                  )}
                </div>
                <div className={styles.actionBar}>
                  <button
                    type="button"
                    className={styles.primaryButton}
                    onClick={() => {
                      void resumeDeferredTargets(derivedNode.deferred_via_ids);
                    }}
                  >
                    Resume Causing Item
                  </button>
                </div>
              </section>
            )}

          {/* Space-specific sections + Pinned Reference Specs (AC-2) */}
          {lookup.type === "space" &&
            (() => {
              const spaceDeliverableIds = graph.edges.in_space
                .filter(
                  (edge) =>
                    edge.space_id === entityId && Object.hasOwn(graph.deliverables, edge.entity_id),
                )
                .map((edge) => edge.entity_id);
              const spaceTaskIds = graph.edges.in_space
                .filter(
                  (edge) =>
                    edge.space_id === entityId && Object.hasOwn(graph.tasks, edge.entity_id),
                )
                .map((edge) => edge.entity_id);
              const subSpaceIds = Object.values(graph.spaces)
                .filter((space) => space.parent_id === entityId)
                .map((space) => space.id);

              return (
                <>
                  <ReferenceSpecsCard
                    spaceId={lookup.entity.id}
                    onDirtyChange={setIsSpecsCardDirty}
                  />

                  <section className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <h3 className={styles.sectionTitle}>Part of</h3>
                      <button
                        type="button"
                        className={styles.compactButton}
                        onClick={() => togglePicker("parent_of")}
                      >
                        {lookup.entity.parent_id !== null ? "Change" : "Set Parent"}
                      </button>
                    </div>
                    {lookup.entity.parent_id !== null ? (
                      <div className={styles.chipList}>
                        {renderEntityChip(lookup.entity.parent_id, undefined, "parent-space")}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>Top-level space</p>
                    )}
                    {activePicker === "parent_of" && (
                      <RelationshipPicker
                        entityId={entityId}
                        mode="parent_of"
                        onSelectCandidate={async (candId) => {
                          const ok = await setEntityParent(entityId, candId);
                          if (ok) setActivePicker(null);
                          return ok;
                        }}
                        onClose={() => setActivePicker(null)}
                      />
                    )}
                  </section>

                  <section className={styles.section}>
                    <h3 className={styles.sectionTitle}>Deliverables in this Space</h3>
                    {spaceDeliverableIds.length > 0 ? (
                      <div className={styles.chipList}>
                        {spaceDeliverableIds.map((id) =>
                          renderEntityChip(id, undefined, "space-deliv"),
                        )}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>No deliverables linked to this space.</p>
                    )}
                  </section>

                  <section className={styles.section}>
                    <h3 className={styles.sectionTitle}>Standalone Tasks</h3>
                    {spaceTaskIds.length > 0 ? (
                      <div className={styles.chipList}>
                        {spaceTaskIds.map((id) => renderEntityChip(id, undefined, "space-task"))}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>No standalone tasks linked to this space.</p>
                    )}
                  </section>

                  <section className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <h3 className={styles.sectionTitle}>Sub-spaces</h3>
                      <button
                        type="button"
                        className={styles.compactButton}
                        onClick={() => openCreateModal({ kind: "space", parentSpaceId: entityId })}
                      >
                        <Plus size={14} aria-hidden="true" />
                        <span>+ Add Sub-space</span>
                      </button>
                    </div>
                    {subSpaceIds.length > 0 ? (
                      <div className={styles.chipList}>
                        {subSpaceIds.map((id) => renderEntityChip(id, undefined, "sub-space"))}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>No sub-spaces yet.</p>
                    )}
                  </section>

                  {(() => {
                    const spaceFixtures = Object.values(graph.fixtures)
                      .filter((fixture) => fixture.space_id === entityId)
                      .sort((a, b) => {
                        const cmp = compareStringsDeterministic(a.title, b.title);
                        return cmp !== 0 ? cmp : compareIds(a.id, b.id);
                      });
                    return (
                      <section className={styles.section} aria-label="Fixtures in this Space">
                        <h3 className={styles.sectionTitle}>Fixtures</h3>
                        {spaceFixtures.length > 0 ? (
                          <div className={styles.chipList}>
                            {spaceFixtures.map((fixture) =>
                              renderEntityChip(
                                fixture.id,
                                fixture.kind.replace(/_/g, " "),
                                "space-fixture",
                              ),
                            )}
                          </div>
                        ) : (
                          <p className={styles.mutedText}>No fixtures in this space yet.</p>
                        )}
                      </section>
                    );
                  })()}
                </>
              );
            })()}

          {/* Fixture-specific detail & editors (§2.1, §6.4, §13) */}
          {lookup.type === "fixture" &&
            (() => {
              const fixture = lookup.entity;
              const sortedSpaces = Object.values(graph.spaces).sort((a, b) => {
                const cmp = compareStringsDeterministic(a.title, b.title);
                return cmp !== 0 ? cmp : compareIds(a.id, b.id);
              });
              const mismatch = getFixtureRoomMismatchWarnings(graph).find(
                (w) => w.fixture_id === fixture.id,
              );
              const expectedRoomTitle =
                mismatch !== undefined
                  ? (getOwnRecordValue(graph.spaces, mismatch.expected_space_id)?.title ??
                    mismatch.expected_space_id)
                  : null;
              const targetingDeliverableIds = graph.edges.targets
                .filter((e) => e.fixture_id === fixture.id)
                .map((e) => e.deliverable_id);
              const fixtureKindOptions: readonly {
                readonly value: FixtureKind;
                readonly label: string;
              }[] = [
                { value: "appliance", label: "Appliance" },
                { value: "cabinetry", label: "Cabinetry" },
                { value: "furniture", label: "Furniture" },
                { value: "plumbing_fixture", label: "Plumbing fixture" },
                { value: "lighting", label: "Lighting" },
                { value: "electrical", label: "Electrical" },
                { value: "opening", label: "Opening" },
                { value: "other", label: "Other" },
              ];
              const notesValue =
                fixtureNotesEntityId === fixture.id ? fixtureNotesDraft : (fixture.notes ?? "");

              return (
                <>
                  <section className={styles.section}>
                    <h3 className={styles.sectionTitle}>Fixture Details</h3>
                    <div className={styles.metaGrid}>
                      <div className={styles.metaItem}>
                        <label className={styles.metaLabel}>
                          <span>Fixture kind</span>
                          <select
                            aria-label="Fixture kind"
                            className={styles.select}
                            value={fixture.kind}
                            disabled={isBusy}
                            onChange={(event) => {
                              void updateFixtureFields(fixture.id, {
                                kind: event.target.value as FixtureKind,
                              });
                            }}
                          >
                            {fixtureKindOptions.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      <div className={styles.metaItem}>
                        <label className={styles.metaLabel}>
                          <span>Room / Space</span>
                          <select
                            aria-label="Fixture space"
                            className={styles.select}
                            value={fixture.space_id}
                            disabled={isBusy}
                            onChange={(event) => {
                              void updateFixtureFields(fixture.id, {
                                space_id: event.target.value,
                              });
                            }}
                          >
                            {sortedSpaces.map((sp) => (
                              <option key={sp.id} value={sp.id}>
                                {sp.title}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    </div>

                    {mismatch !== undefined && expectedRoomTitle !== null && (
                      <div className={styles.actionBar}>
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          onClick={() => {
                            void moveBlueprintFixtureToSpace(
                              fixture.id,
                              mismatch.expected_space_id,
                            );
                          }}
                        >
                          Move to {expectedRoomTitle}
                        </button>
                      </div>
                    )}
                  </section>

                  <section className={styles.section}>
                    <h3 className={styles.sectionTitle}>Notes</h3>
                    <textarea
                      aria-label="Fixture notes"
                      className={styles.textarea}
                      rows={3}
                      value={notesValue}
                      onChange={(event) => {
                        setFixtureNotesEntityId(fixture.id);
                        setFixtureNotesDraft(event.target.value);
                      }}
                    />
                    {fixtureNotesEntityId === fixture.id &&
                      fixtureNotesDraft !== (fixture.notes ?? "") && (
                        <div className={styles.actionBar}>
                          <button
                            type="button"
                            className={styles.primaryButton}
                            disabled={isBusy}
                            onClick={() => {
                              void updateFixtureFields(fixture.id, {
                                notes: fixtureNotesDraft,
                              }).then((okRes) => {
                                if (okRes) setFixtureNotesEntityId(null);
                              });
                            }}
                          >
                            Save Notes
                          </button>
                          <button
                            type="button"
                            className={styles.secondaryButton}
                            disabled={isBusy}
                            onClick={() => {
                              setFixtureNotesEntityId(null);
                              setFixtureNotesDraft("");
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                  </section>

                  <section className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <h3 className={styles.sectionTitle}>Deliverables targeting this fixture</h3>
                      <button
                        type="button"
                        className={styles.compactButton}
                        disabled={isBusy}
                        onClick={() => setIsFixtureTargetPickerOpen((prev) => !prev)}
                      >
                        {isFixtureTargetPickerOpen ? "Close" : "+ Link"}
                      </button>
                    </div>
                    {isFixtureTargetPickerOpen &&
                      (() => {
                        const linkedSet = new Set(targetingDeliverableIds);
                        const availableDeliverables = Object.values(graph.deliverables)
                          .filter(
                            (d) =>
                              !linkedSet.has(d.id) &&
                              d.status !== "done" &&
                              d.status !== "canceled",
                          )
                          .sort((a, b) => a.title.localeCompare(b.title));
                        return availableDeliverables.length > 0 ? (
                          <div className={styles.actionBar}>
                            <select
                              aria-label="Link deliverable to fixture"
                              className={styles.select}
                              defaultValue=""
                              disabled={isBusy}
                              onChange={(event) => {
                                const delivId = event.target.value;
                                if (delivId !== "") {
                                  void addTargetsEdge(delivId, fixture.id).then((okRes) => {
                                    if (okRes) setIsFixtureTargetPickerOpen(false);
                                  });
                                }
                              }}
                            >
                              <option value="">Choose deliverable to link…</option>
                              {availableDeliverables.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.title}
                                </option>
                              ))}
                            </select>
                          </div>
                        ) : (
                          <p className={styles.mutedText}>
                            All open deliverables are already linked to this fixture.
                          </p>
                        );
                      })()}
                    {targetingDeliverableIds.length > 0 ? (
                      <div className={styles.chipList}>
                        {targetingDeliverableIds.map((delivId) =>
                          renderEntityChip(delivId, undefined, "fixture-target-deliv", () => {
                            void removeTargetsEdge(delivId, fixture.id);
                          }),
                        )}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>No deliverables target this fixture yet.</p>
                    )}
                  </section>
                </>
              );
            })()}

          {/* Blockable Entity Relationship Editors (AC-10) */}
          {derivedNode !== null && (
            <>
              <section className={styles.section}>
                <div className={styles.sectionHeader}>
                  <h3 className={styles.sectionTitle}>Blocked By</h3>
                  <button
                    type="button"
                    className={styles.compactButton}
                    onClick={() => togglePicker("blocked_by")}
                  >
                    + Link
                  </button>
                </div>
                {upstreamDeps.length > 0 ? (
                  <div className={styles.chipList}>
                    {upstreamDeps.map((id) =>
                      renderEntityChip(id, undefined, "blocked-by", () => {
                        void removeDependencyEdge(entityId, id);
                      }),
                    )}
                  </div>
                ) : (
                  <p className={styles.mutedText}>No prerequisites linked.</p>
                )}
                {activePicker === "blocked_by" && (
                  <RelationshipPicker
                    entityId={entityId}
                    mode="blocked_by"
                    onSelectCandidate={async (candId) => {
                      if (candId === null) return false;
                      const ok = await addDependencyEdge(entityId, candId);
                      if (ok) setActivePicker(null);
                      return ok;
                    }}
                    onConfirmCandidates={(commit) => commitRelationshipPicker("blocked_by", commit)}
                    onClose={() => setActivePicker(null)}
                  />
                )}
              </section>

              <section ref={blocksSectionRef} className={styles.section}>
                <div className={styles.sectionHeader}>
                  <h3 className={styles.sectionTitle}>Blocks / Unlocks</h3>
                  <button
                    type="button"
                    className={styles.compactButton}
                    onClick={() => togglePicker("blocks_unlocks")}
                  >
                    + Link
                  </button>
                </div>
                {downstreamDeps.length > 0 ? (
                  <div className={styles.chipList}>
                    {downstreamDeps.map((id) => {
                      const extraBadge =
                        !isResolved && !isResolvedNode(graph, id)
                          ? derivedNode.blast_radius.immediately_unblocks_ids.includes(id)
                            ? "Unblocks right away"
                            : derivedNode.blast_radius.partially_unblocks_ids.includes(id)
                              ? "Still blocked"
                              : undefined
                          : undefined;
                      return renderEntityChip(id, extraBadge, "blocks-unlocks", () => {
                        void removeDependencyEdge(id, entityId);
                      });
                    })}
                  </div>
                ) : (
                  <p className={styles.mutedText}>Nothing depends on this yet.</p>
                )}
                {activePicker === "blocks_unlocks" && (
                  <RelationshipPicker
                    entityId={entityId}
                    mode="blocks_unlocks"
                    onSelectCandidate={async (candId) => {
                      if (candId === null) return false;
                      const ok = await addDependencyEdge(candId, entityId);
                      if (ok) setActivePicker(null);
                      return ok;
                    }}
                    onConfirmCandidates={(commit) =>
                      commitRelationshipPicker("blocks_unlocks", commit)
                    }
                    onClose={() => setActivePicker(null)}
                  />
                )}
              </section>

              {lookup.type === "deliverable" &&
                (() => {
                  const fulfillsTaskIds = graph.edges.fulfills
                    .filter((edge) => edge.deliverable_id === entityId)
                    .map((edge) => edge.task_id);
                  return (
                    <section className={styles.section}>
                      <div className={styles.sectionHeader}>
                        <h3 className={styles.sectionTitle}>Work to Deliver This</h3>
                        <div className={styles.sectionActions}>
                          <button
                            type="button"
                            className={styles.compactButton}
                            onClick={() =>
                              openCapture({
                                initialEntityType: "task",
                                fulfillsDeliverableId: entityId,
                                sourceView: "deliverable_detail",
                              })
                            }
                          >
                            Create new task
                          </button>
                          <button
                            type="button"
                            className={styles.compactButton}
                            onClick={() => togglePicker("work_to_deliver")}
                          >
                            Link existing task
                          </button>
                        </div>
                      </div>
                      {fulfillsTaskIds.length > 0 ? (
                        <div className={styles.chipList}>
                          {fulfillsTaskIds.map((id) =>
                            renderEntityChip(id, undefined, "fulfills", () => {
                              void removeFulfillsEdge(id, entityId);
                            }),
                          )}
                        </div>
                      ) : (
                        <p className={styles.mutedText}>No tasks linked to deliver this yet.</p>
                      )}
                      {activePicker === "work_to_deliver" && (
                        <RelationshipPicker
                          entityId={entityId}
                          mode="work_to_deliver"
                          onSelectCandidate={async (candId) => {
                            if (candId === null) return false;
                            const ok = await addFulfillsEdge(candId, entityId);
                            if (ok) setActivePicker(null);
                            return ok;
                          }}
                          onConfirmCandidates={(commit) =>
                            commitRelationshipPicker("work_to_deliver", commit)
                          }
                          onLinkAsBlockedByInstead={async (delivId, taskId) => {
                            const ok = await addDependencyEdge(delivId, taskId);
                            if (ok) setActivePicker(null);
                            return ok;
                          }}
                          onClose={() => setActivePicker(null)}
                        />
                      )}
                    </section>
                  );
                })()}

              {lookup.type === "task" &&
                (() => {
                  const deliveredIds = graph.edges.fulfills
                    .filter((edge) => edge.task_id === entityId)
                    .map((edge) => edge.deliverable_id);
                  const pushedGateIds = graph.edges.advances
                    .filter((edge) => edge.task_id === entityId)
                    .map((edge) => edge.gate_id);
                  const subtaskIds = Object.values(graph.tasks)
                    .filter((task) => task.parent_id === entityId)
                    .map((task) => task.id);
                  const isDiscoveryTask = lookup.entity.execution_type === "discovery";
                  const isEligibleDiscovery =
                    isDiscoveryTask && lookup.entity.status !== "canceled";

                  return (
                    <>
                      <section className={styles.section}>
                        <div className={styles.sectionHeader}>
                          <h3 className={styles.sectionTitle}>Delivers</h3>
                          <button
                            type="button"
                            className={styles.compactButton}
                            onClick={() => togglePicker("delivers")}
                          >
                            + Link
                          </button>
                        </div>
                        {deliveredIds.length > 0 ? (
                          <div className={styles.chipList}>
                            {deliveredIds.map((id) =>
                              renderEntityChip(id, undefined, "delivers", () => {
                                void removeFulfillsEdge(entityId, id);
                              }),
                            )}
                          </div>
                        ) : (
                          <p className={styles.mutedText}>Not linked to a deliverable.</p>
                        )}
                        {activePicker === "delivers" && (
                          <RelationshipPicker
                            entityId={entityId}
                            mode="delivers"
                            onSelectCandidate={async (candId) => {
                              if (candId === null) return false;
                              const ok = await addFulfillsEdge(entityId, candId);
                              if (ok) setActivePicker(null);
                              return ok;
                            }}
                            onConfirmCandidates={(commit) =>
                              commitRelationshipPicker("delivers", commit)
                            }
                            onLinkAsBlockedByInstead={async (delivId, taskId) => {
                              const ok = await addDependencyEdge(delivId, taskId);
                              if (ok) setActivePicker(null);
                              return ok;
                            }}
                            onClose={() => setActivePicker(null)}
                          />
                        )}
                      </section>

                      <section className={styles.section}>
                        <div className={styles.sectionHeader}>
                          <h3 className={styles.sectionTitle}>Pushes</h3>
                          <button
                            type="button"
                            className={styles.compactButton}
                            onClick={() => togglePicker("pushes")}
                          >
                            + Link
                          </button>
                        </div>
                        {pushedGateIds.length > 0 ? (
                          <div className={styles.chipList}>
                            {pushedGateIds.map((id) =>
                              renderEntityChip(
                                id,
                                derivedTask?.overdue_pushed_gate_ids.includes(id)
                                  ? "Overdue"
                                  : undefined,
                                "pushes",
                                () => {
                                  void removeAdvancesEdge(entityId, id);
                                },
                              ),
                            )}
                          </div>
                        ) : (
                          <p className={styles.mutedText}>Does not push any gate.</p>
                        )}
                        {activePicker === "pushes" && (
                          <RelationshipPicker
                            entityId={entityId}
                            mode="pushes"
                            onSelectCandidate={async (candId) => {
                              if (candId === null) return false;
                              const ok = await addAdvancesEdge(entityId, candId);
                              if (ok) setActivePicker(null);
                              return ok;
                            }}
                            onConfirmCandidates={(commit) =>
                              commitRelationshipPicker("pushes", commit)
                            }
                            onClose={() => setActivePicker(null)}
                          />
                        )}
                      </section>

                      <section className={styles.section}>
                        <div className={styles.sectionHeader}>
                          <h3 className={styles.sectionTitle}>Part of</h3>
                          <button
                            type="button"
                            className={styles.compactButton}
                            onClick={() => togglePicker("parent_of")}
                          >
                            {lookup.entity.parent_id !== null ? "Change" : "Set Parent"}
                          </button>
                        </div>
                        {lookup.entity.parent_id !== null ? (
                          <div className={styles.chipList}>
                            {renderEntityChip(lookup.entity.parent_id, undefined, "parent-task")}
                          </div>
                        ) : (
                          <p className={styles.mutedText}>Top-level task</p>
                        )}
                        {activePicker === "parent_of" && (
                          <RelationshipPicker
                            entityId={entityId}
                            mode="parent_of"
                            onSelectCandidate={async (candId) => {
                              const ok = await setEntityParent(entityId, candId);
                              if (ok) setActivePicker(null);
                              return ok;
                            }}
                            onClose={() => setActivePicker(null)}
                          />
                        )}
                      </section>

                      <section className={styles.section}>
                        <div className={styles.sectionHeader}>
                          <h3 className={styles.sectionTitle}>Subtasks</h3>
                          {isEligibleDiscovery ? (
                            <button
                              type="button"
                              className={styles.primaryButton}
                              onClick={() => {
                                if (onExpandDiscovery !== undefined) {
                                  onExpandDiscovery(entityId);
                                } else {
                                  openDiscoveryExpansion(entityId);
                                }
                              }}
                            >
                              Expand into Follow-up Work
                            </button>
                          ) : !isDiscoveryTask ? (
                            <button
                              type="button"
                              className={styles.compactButton}
                              onClick={() =>
                                openCapture({
                                  initialEntityType: "task",
                                  parentTaskId: entityId,
                                  sourceTaskId: entityId,
                                  sourceView: "task_detail",
                                })
                              }
                            >
                              + Add Subtask
                            </button>
                          ) : null}
                        </div>
                        {isEligibleDiscovery && (
                          <p className={styles.helperNote}>
                            Create follow-up steps via <strong>Expand into Follow-up Work</strong>{" "}
                            so research can close cleanly. Keep small checks needed during research
                            in Notes or Description.
                          </p>
                        )}
                        {subtaskIds.length > 0 ? (
                          <div className={styles.chipList}>
                            {subtaskIds.map((id) => renderEntityChip(id, undefined, "subtask"))}
                          </div>
                        ) : (
                          !isDiscoveryTask && <p className={styles.mutedText}>No subtasks yet.</p>
                        )}
                      </section>
                    </>
                  );
                })()}

              {lookup.type === "gate" &&
                (() => {
                  const advancingTaskIds = graph.edges.advances
                    .filter((edge) => edge.gate_id === entityId)
                    .map((edge) => edge.task_id);
                  const subGateIds = Object.values(graph.gates)
                    .filter((gate) => gate.parent_id === entityId)
                    .map((gate) => gate.id);
                  const unlockedCleanupTaskIds =
                    lookup.entity.status === "unlocked"
                      ? advancingTaskIds.filter((taskId) => {
                          const task = graph.tasks[taskId];
                          if (
                            task === undefined ||
                            task.status === "done" ||
                            task.status === "canceled"
                          ) {
                            return false;
                          }
                          const pushesOtherLockedGate = graph.edges.advances.some(
                            (edge) =>
                              edge.task_id === taskId &&
                              edge.gate_id !== entityId &&
                              graph.gates[edge.gate_id]?.status === "locked",
                          );
                          return !pushesOtherLockedGate;
                        })
                      : [];

                  return (
                    <>
                      <section ref={advancesSectionRef} className={styles.section}>
                        <div className={styles.sectionHeader}>
                          <h3 className={styles.sectionTitle}>Actions Pushing This Gate</h3>
                          <div className={styles.sectionActions}>
                            <button
                              type="button"
                              className={styles.compactButton}
                              onClick={() =>
                                openCapture({
                                  initialEntityType: "task",
                                  advancesGateId: entityId,
                                  sourceView: "gate_detail",
                                })
                              }
                            >
                              Create new action
                            </button>
                            <button
                              type="button"
                              className={styles.compactButton}
                              onClick={() => togglePicker("actions_pushing_gate")}
                            >
                              Link existing task
                            </button>
                          </div>
                        </div>
                        <p className={styles.helperNote}>
                          Advancing actions stay unblocked while this gate is locked and won&apos;t
                          auto-unlock it.
                        </p>
                        {unlockedCleanupTaskIds.length > 0 && (
                          <section
                            aria-label="Open advancing actions cleanup"
                            className={`${styles.banner} ${styles.bannerWarning}`}
                          >
                            <h4 className={styles.bannerTitle}>
                              This gate is unlocked — {unlockedCleanupTaskIds.length}{" "}
                              {unlockedCleanupTaskIds.length === 1 ? "action" : "actions"} pushing
                              this gate {unlockedCleanupTaskIds.length === 1 ? "is" : "are"} still
                              open
                            </h4>
                            <div className={styles.cleanupList}>
                              {unlockedCleanupTaskIds.map((taskId) => {
                                const cleanupTask = graph.tasks[taskId];
                                if (cleanupTask === undefined) return null;
                                const taskDisabledReason = getTaskCompleteDisabledReason(
                                  graph,
                                  derived,
                                  taskId,
                                );
                                return (
                                  <div
                                    key={`cleanup-${taskId}`}
                                    data-cleanup-row="true"
                                    className={styles.cleanupRow}
                                  >
                                    <div className={styles.cleanupRowHeader}>
                                      <button
                                        type="button"
                                        className={styles.contactNameButton}
                                        onClick={() => pushInspectEntity(taskId)}
                                      >
                                        {cleanupTask.title}
                                      </button>
                                      <div className={styles.contactWorkActions}>
                                        <button
                                          type="button"
                                          className={styles.compactButton}
                                          disabled={isBusy || taskDisabledReason !== null}
                                          onClick={() => {
                                            void completeOrUnlock(taskId);
                                          }}
                                        >
                                          Mark Done
                                        </button>
                                        <button
                                          type="button"
                                          className={styles.compactButton}
                                          disabled={isBusy}
                                          onClick={() => {
                                            void requestCancelEntity(taskId);
                                          }}
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    </div>
                                    {taskDisabledReason !== null && (
                                      <p className={styles.disabledReason}>{taskDisabledReason}</p>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </section>
                        )}
                        {advancingTaskIds.length > 0 ? (
                          <div className={styles.chipList}>
                            {advancingTaskIds.map((id) =>
                              renderEntityChip(
                                id,
                                derivedGate?.delegated_to_task_ids.includes(id)
                                  ? "Delegated"
                                  : undefined,
                                "advances",
                                () => {
                                  void removeAdvancesEdge(id, entityId);
                                },
                              ),
                            )}
                          </div>
                        ) : (
                          <p className={styles.mutedText}>No advancing actions linked yet.</p>
                        )}
                        {activePicker === "actions_pushing_gate" && (
                          <RelationshipPicker
                            entityId={entityId}
                            mode="actions_pushing_gate"
                            onSelectCandidate={async (candId) => {
                              if (candId === null) return false;
                              const ok = await addAdvancesEdge(candId, entityId);
                              if (ok) setActivePicker(null);
                              return ok;
                            }}
                            onConfirmCandidates={(commit) =>
                              commitRelationshipPicker("actions_pushing_gate", commit)
                            }
                            onClose={() => setActivePicker(null)}
                          />
                        )}
                      </section>

                      <section className={styles.section}>
                        <div className={styles.sectionHeader}>
                          <h3 className={styles.sectionTitle}>Part of</h3>
                          <button
                            type="button"
                            className={styles.compactButton}
                            onClick={() => togglePicker("parent_of")}
                          >
                            {lookup.entity.parent_id !== null ? "Change" : "Set Parent"}
                          </button>
                        </div>
                        {lookup.entity.parent_id !== null ? (
                          <div className={styles.chipList}>
                            {renderEntityChip(lookup.entity.parent_id, undefined, "parent-gate")}
                          </div>
                        ) : (
                          <p className={styles.mutedText}>Top-level gate</p>
                        )}
                        {activePicker === "parent_of" && (
                          <RelationshipPicker
                            entityId={entityId}
                            mode="parent_of"
                            onSelectCandidate={async (candId) => {
                              const ok = await setEntityParent(entityId, candId);
                              if (ok) setActivePicker(null);
                              return ok;
                            }}
                            onClose={() => setActivePicker(null)}
                          />
                        )}
                      </section>

                      <section className={styles.section}>
                        <div className={styles.sectionHeader}>
                          <h3 className={styles.sectionTitle}>Sub-gates</h3>
                          <button
                            type="button"
                            className={styles.compactButton}
                            onClick={() =>
                              openCapture({
                                initialEntityType: "gate",
                                parentGateId: entityId,
                                sourceView: "gate_detail",
                              })
                            }
                          >
                            + Add Sub-gate
                          </button>
                        </div>
                        {subGateIds.length > 0 ? (
                          <div className={styles.chipList}>
                            {subGateIds.map((id) => renderEntityChip(id, undefined, "sub-gate"))}
                          </div>
                        ) : (
                          <p className={styles.mutedText}>No sub-gates yet.</p>
                        )}
                      </section>
                    </>
                  );
                })()}

              {(lookup.type === "deliverable" || lookup.type === "task") &&
                (() => {
                  const targetedFixtureIds =
                    lookup.type === "deliverable"
                      ? graph.edges.targets
                          .filter((edge) => edge.deliverable_id === entityId)
                          .map((edge) => edge.fixture_id)
                      : [];
                  const derivedFixtureSpaceIds =
                    lookup.type === "deliverable"
                      ? Array.from(
                          new Set(
                            targetedFixtureIds
                              .map((fid) => getOwnRecordValue(graph.fixtures, fid)?.space_id)
                              .filter(
                                (sid): sid is EntityId =>
                                  sid !== undefined &&
                                  !directSpaceIds.includes(sid) &&
                                  !inheritedSpaceIds.includes(sid),
                              ),
                          ),
                        )
                      : [];
                  const availableFixturesToTarget =
                    lookup.type === "deliverable"
                      ? Object.values(graph.fixtures)
                          .filter((f) => !targetedFixtureIds.includes(f.id))
                          .sort((a, b) => {
                            const cmp = compareStringsDeterministic(a.title, b.title);
                            return cmp !== 0 ? cmp : compareIds(a.id, b.id);
                          })
                      : [];

                  return (
                    <>
                      <section className={styles.section}>
                        <div className={styles.sectionHeader}>
                          <h3 className={styles.sectionTitle}>Spaces</h3>
                          <button
                            type="button"
                            className={styles.compactButton}
                            onClick={() => togglePicker("in_space")}
                          >
                            + Add Space
                          </button>
                        </div>
                        {directSpaceIds.length > 0 ||
                        inheritedSpaceIds.length > 0 ||
                        derivedFixtureSpaceIds.length > 0 ? (
                          <div className={styles.chipList}>
                            {directSpaceIds.map((id) =>
                              renderEntityChip(id, undefined, "direct-space", () => {
                                void removeInSpaceEdge(entityId, id);
                              }),
                            )}
                            {inheritedSpaceIds.map((id) =>
                              renderEntityChip(id, "Inherited", "inherited-space"),
                            )}
                            {derivedFixtureSpaceIds.map((id) =>
                              renderEntityChip(id, "Via fixture", "derived-fixture-space"),
                            )}
                          </div>
                        ) : (
                          <p className={styles.mutedText}>Not assigned to a space yet.</p>
                        )}
                        {activePicker === "in_space" && (
                          <RelationshipPicker
                            entityId={entityId}
                            mode="in_space"
                            onSelectCandidate={async (candId) => {
                              if (candId === null) return false;
                              const ok = await addInSpaceEdge(entityId, candId);
                              if (ok) setActivePicker(null);
                              return ok;
                            }}
                            onConfirmCandidates={(commit) =>
                              commitRelationshipPicker("in_space", commit)
                            }
                            onClose={() => setActivePicker(null)}
                          />
                        )}
                      </section>

                      {lookup.type === "deliverable" && (
                        <section className={styles.section}>
                          <div className={styles.sectionHeader}>
                            <h3 className={styles.sectionTitle}>Fixtures this delivers</h3>
                            {availableFixturesToTarget.length > 0 && (
                              <button
                                type="button"
                                className={styles.compactButton}
                                onClick={() => setIsTargetsPickerOpen((prev) => !prev)}
                              >
                                + Add Fixture
                              </button>
                            )}
                          </div>
                          {targetedFixtureIds.length > 0 ? (
                            <div className={styles.chipList}>
                              {targetedFixtureIds.map((fid) =>
                                renderEntityChip(fid, undefined, "target-fixture", () => {
                                  void removeTargetsEdge(entityId, fid);
                                }),
                              )}
                            </div>
                          ) : (
                            <p className={styles.mutedText}>No fixtures targeted yet.</p>
                          )}
                          {isTargetsPickerOpen && availableFixturesToTarget.length > 0 && (
                            <select
                              aria-label="Select fixture to target"
                              className={styles.select}
                              defaultValue=""
                              onChange={(event) => {
                                const nextFixtureId = event.target.value;
                                if (nextFixtureId !== "") {
                                  void addTargetsEdge(entityId, nextFixtureId).then((okRes) => {
                                    if (okRes) setIsTargetsPickerOpen(false);
                                  });
                                }
                              }}
                            >
                              <option value="">Choose a fixture…</option>
                              {availableFixturesToTarget.map((f) => {
                                const spTitle = getOwnRecordValue(graph.spaces, f.space_id)?.title;
                                return (
                                  <option key={f.id} value={f.id}>
                                    {spTitle !== undefined ? `${f.title} (${spTitle})` : f.title}
                                  </option>
                                );
                              })}
                            </select>
                          )}
                        </section>
                      )}

                      <section className={styles.section}>
                        <div className={styles.sectionHeader}>
                          <h3 className={styles.sectionTitle}>Bundles</h3>
                          <button
                            type="button"
                            className={styles.compactButton}
                            onClick={() => togglePicker("in_bundle")}
                          >
                            + Add Bundle
                          </button>
                        </div>
                        <p className={styles.helperNote}>
                          Bundles group related items without blocking them.
                        </p>
                        {bundleIds.length > 0 ? (
                          <div className={styles.chipList}>
                            {bundleIds.map((id) =>
                              renderEntityChip(id, undefined, "bundle", () => {
                                void removeInBundleEdge(entityId, id);
                              }),
                            )}
                          </div>
                        ) : (
                          <p className={styles.mutedText}>Not in any bundle yet.</p>
                        )}
                        {activePicker === "in_bundle" && (
                          <RelationshipPicker
                            entityId={entityId}
                            mode="in_bundle"
                            onSelectCandidate={async (candId) => {
                              if (candId === null) return false;
                              const ok = await addInBundleEdge(entityId, candId);
                              if (ok) setActivePicker(null);
                              return ok;
                            }}
                            onConfirmCandidates={(commit) =>
                              commitRelationshipPicker("in_bundle", commit)
                            }
                            onClose={() => setActivePicker(null)}
                          />
                        )}
                      </section>
                    </>
                  );
                })()}
            </>
          )}

          {/* Interactive Contacts section on Task / Gate */}
          {(lookup.type === "task" || lookup.type === "gate") && (
            <section ref={contactsSectionRef} className={styles.section}>
              <div className={styles.sectionHeader}>
                <h3 className={styles.sectionTitle}>Contacts</h3>
                <button
                  type="button"
                  className={styles.compactButton}
                  onClick={() =>
                    openCreateModal({
                      kind: "contact",
                      autoLinkEntityId: entityId,
                      autoLinkRole: null,
                    })
                  }
                >
                  + Create New Contact
                </button>
              </div>
              {directContactIds.map((cid) => {
                const contact = graph.contacts[cid];
                if (contact === undefined) return null;
                return (
                  <div key={`direct-contact-${cid}`} className={styles.contactCard}>
                    <div className={styles.contactCardHeader}>
                      <button
                        type="button"
                        className={styles.contactNameButton}
                        onClick={() => pushInspectEntity(cid)}
                      >
                        {contact.name}
                      </button>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        disabled={isBusy}
                        onClick={() => {
                          void unlinkContactFromEntity(entityId, cid);
                        }}
                      >
                        Unlink
                      </button>
                    </div>
                    <ContactChannelButtons contact={contact} />
                  </div>
                );
              })}

              {inheritedTaskContacts.map(({ contact, bundleTitle }) => (
                <div key={`inherited-contact-${contact.id}`} className={styles.contactCard}>
                  <div className={styles.contactCardHeader}>
                    <div>
                      <button
                        type="button"
                        className={styles.contactNameButton}
                        onClick={() => pushInspectEntity(contact.id)}
                      >
                        {contact.name}
                      </button>
                      <p className={styles.mutedText}>From {bundleTitle}</p>
                    </div>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      disabled={isBusy}
                      onClick={() => {
                        void linkContactToEntity(entityId, contact.id);
                      }}
                    >
                      Save to this task
                    </button>
                  </div>
                  <ContactChannelButtons contact={contact} />
                </div>
              ))}

              <div className={styles.linkerRow}>
                {unlinkedContacts.length > 0 ? (
                  <>
                    <select
                      id={contactSelectId}
                      aria-label="Link existing contact"
                      className={styles.select}
                      value={selectedContactId}
                      onChange={(event) => setSelectedContactId(event.target.value)}
                    >
                      <option value="">+ Link existing contact…</option>
                      {unlinkedContacts.map((contact) => (
                        <option key={contact.id} value={contact.id}>
                          {contact.name}
                          {contact.role_or_trade !== "" ? ` (${contact.role_or_trade})` : ""}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      disabled={isBusy || selectedContactId === ""}
                      onClick={() => {
                        if (selectedContactId === "") return;
                        void (async () => {
                          const ok = await linkContactToEntity(entityId, selectedContactId);
                          if (ok) {
                            setSelectedContactId("");
                          }
                        })();
                      }}
                    >
                      Link Contact
                    </button>
                  </>
                ) : (
                  <p className={styles.mutedText}>
                    {sortedContacts.length === 0
                      ? "No contacts available yet."
                      : "All contacts are already linked."}
                  </p>
                )}
              </div>
            </section>
          )}

          {/* Bundle-specific sections (AC-6) */}
          {lookup.type === "bundle" &&
            (() => {
              const rollup = derived.bundle_rollups[entityId];
              const memberIds = graph.edges.in_bundle
                .filter((edge) => edge.bundle_id === entityId)
                .map((edge) => edge.entity_id);
              const memberIdSet = new Set(memberIds);
              const activeMemberIds = memberIds.filter((id) => !isResolvedNode(graph, id));
              const resolvedMemberIds = memberIds.filter((id) => isResolvedNode(graph, id));

              const vendorEdges = graph.edges.has_contact.filter(
                (edge) => edge.entity_id === entityId,
              );
              const linkedVendorIdSet = new Set(vendorEdges.map((edge) => edge.contact_id));
              const unlinkedVendors = sortedContacts.filter(
                (contact) => !linkedVendorIdSet.has(contact.id),
              );

              const vendorGroups: readonly {
                readonly key: "selected" | "candidates" | "rejected";
                readonly heading: string;
                readonly edges: readonly (typeof vendorEdges)[number][];
              }[] = [
                {
                  key: "selected",
                  heading: "Selected",
                  edges: vendorEdges.filter((edge) => edge.role === "selected"),
                },
                {
                  key: "candidates",
                  heading: "Candidates",
                  edges: vendorEdges.filter(
                    (edge) => edge.role === "candidate" || edge.role === null,
                  ),
                },
                {
                  key: "rejected",
                  heading: "Rejected",
                  edges: vendorEdges.filter((edge) => edge.role === "rejected"),
                },
              ];

              const bundleRelevantTaskIds = new Set<EntityId>();
              for (const id of memberIds) {
                if (Object.hasOwn(graph.tasks, id)) {
                  bundleRelevantTaskIds.add(id);
                }
              }
              for (const edge of graph.edges.fulfills) {
                if (memberIdSet.has(edge.deliverable_id)) {
                  bundleRelevantTaskIds.add(edge.task_id);
                }
              }

              return (
                <>
                  <section className={styles.section}>
                    <h3 className={styles.sectionTitle}>Bundle Progress</h3>
                    <p className={styles.mutedText}>
                      {rollup?.has_active_or_done
                        ? `${rollup.done} / ${rollup.done + rollup.active} done${rollup.deferred > 0 ? ` · ${rollup.deferred} paused` : ""}`
                        : "No active items in this bundle"}
                    </p>
                  </section>

                  <section className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <h3 className={styles.sectionTitle}>Items in this Bundle</h3>
                      <button
                        type="button"
                        className={styles.compactButton}
                        onClick={() => togglePicker("bundle_members")}
                      >
                        + Add Items
                      </button>
                    </div>
                    {activePicker === "bundle_members" && (
                      <RelationshipPicker
                        entityId={entityId}
                        mode="bundle_members"
                        onSelectCandidate={async (candId) => {
                          if (candId === null) return false;
                          const ok = await addInBundleEdge(candId, entityId);
                          if (ok) setActivePicker(null);
                          return ok;
                        }}
                        onConfirmCandidates={(commit) =>
                          commitRelationshipPicker("bundle_members", commit)
                        }
                        onClose={() => setActivePicker(null)}
                      />
                    )}
                    {activeMemberIds.length > 0 ? (
                      <div className={styles.chipList}>
                        {activeMemberIds.map((id) => {
                          const spaceNames = graph.edges.in_space
                            .filter((edge) => edge.entity_id === id)
                            .map((edge) => getEntityTitle(graph, edge.space_id))
                            .filter((title): title is string => title !== null);
                          return renderEntityChip(id, spaceNames[0], "bundle-member", () => {
                            void removeInBundleEdge(id, entityId);
                          });
                        })}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>
                        {resolvedMemberIds.length > 0
                          ? "All items in this bundle are resolved."
                          : "No items linked to this bundle yet."}
                      </p>
                    )}

                    {resolvedMemberIds.length > 0 && (
                      <>
                        <button
                          type="button"
                          className={styles.disclosureButton}
                          aria-expanded={showCompletedBundleMembers}
                          onClick={() => setShowCompletedBundleMembers((prev) => !prev)}
                        >
                          <span className={styles.disclosureLabel}>
                            {showCompletedBundleMembers ? (
                              <ChevronDown size={15} aria-hidden="true" />
                            ) : (
                              <ChevronRight size={15} aria-hidden="true" />
                            )}
                            <span>Completed &amp; Canceled ({resolvedMemberIds.length})</span>
                          </span>
                        </button>
                        {showCompletedBundleMembers && (
                          <div className={styles.chipList}>
                            {resolvedMemberIds.map((id) =>
                              renderEntityChip(id, undefined, "bundle-member-resolved", () => {
                                void removeInBundleEdge(id, entityId);
                              }),
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </section>

                  <section className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <h3 className={styles.sectionTitle}>Vendors &amp; Contacts</h3>
                      <button
                        type="button"
                        className={styles.compactButton}
                        onClick={() =>
                          openCreateModal({
                            kind: "contact",
                            autoLinkEntityId: entityId,
                            autoLinkRole: "candidate",
                          })
                        }
                      >
                        + Create New Contact
                      </button>
                    </div>

                    {vendorEdges.length === 0 ? (
                      <p className={styles.mutedText}>No vendors linked to this bundle yet.</p>
                    ) : (
                      vendorGroups.map((group) => {
                        if (group.edges.length === 0) return null;
                        return (
                          <div key={`vendor-group-${group.key}`} className={styles.chipList}>
                            <h4 className={styles.subGroupTitle}>{group.heading}</h4>
                            {group.edges.map((edge) => {
                              const contact = graph.contacts[edge.contact_id];
                              if (contact === undefined) return null;

                              // Live quote/waiting cues & rejected open outreach check
                              const vendorBundleTasks = Array.from(bundleRelevantTaskIds)
                                .map((tid) => graph.tasks[tid])
                                .filter(
                                  (task): task is NonNullable<typeof task> =>
                                    task !== undefined &&
                                    task.status !== "done" &&
                                    task.status !== "canceled" &&
                                    graph.edges.has_contact.some(
                                      (hc) =>
                                        hc.entity_id === task.id && hc.contact_id === contact.id,
                                    ),
                                );

                              const activeVendorTasks = vendorBundleTasks.filter(
                                (task) =>
                                  task.status !== "deferred" &&
                                  !(derived.tasks[task.id]?.is_effectively_deferred ?? false),
                              );

                              const overdueTask = activeVendorTasks.find(
                                (task) =>
                                  task.follow_up_date !== null && task.follow_up_date <= today,
                              );
                              const waitingTask = activeVendorTasks.find(
                                (task) => task.ball_in_court === "external",
                              );

                              let quoteCue: string | null = null;
                              if (
                                overdueTask !== undefined &&
                                overdueTask.follow_up_date !== null
                              ) {
                                const days = diffIsoDays(today, overdueTask.follow_up_date);
                                const prefix =
                                  overdueTask.ball_in_court === "external" ? "Waiting" : "My Turn";
                                quoteCue =
                                  days > 0 ? `${prefix} · Overdue ${days}d` : `${prefix} · Overdue`;
                              } else if (waitingTask !== undefined) {
                                quoteCue = "Waiting on quote";
                              } else if (activeVendorTasks.length > 0) {
                                quoteCue = `${activeVendorTasks.length} open ${activeVendorTasks.length === 1 ? "task" : "tasks"}`;
                              } else if (vendorBundleTasks.length > 0) {
                                quoteCue = `${vendorBundleTasks.length} paused ${vendorBundleTasks.length === 1 ? "task" : "tasks"}`;
                              }

                              const rejectedOutreachTasks =
                                edge.role === "rejected"
                                  ? vendorBundleTasks.filter(
                                      (task) => task.execution_type === "outreach",
                                    )
                                  : [];

                              return (
                                <div
                                  key={`bundle-vendor-${contact.id}`}
                                  className={styles.contactCard}
                                >
                                  <div className={styles.contactCardHeader}>
                                    <button
                                      type="button"
                                      className={styles.contactNameButton}
                                      onClick={() => pushInspectEntity(contact.id)}
                                    >
                                      {contact.name}
                                    </button>
                                    <span className={styles.chipMeta}>
                                      {edge.role === null && (
                                        <span className={styles.statusPill}>Role not set</span>
                                      )}
                                      {quoteCue !== null && (
                                        <span className={styles.statusPill}>{quoteCue}</span>
                                      )}
                                    </span>
                                  </div>

                                  {rejectedOutreachTasks.length > 0 && (
                                    <div className={styles.warningCue}>
                                      <span>
                                        {rejectedOutreachTasks.length} open outreach{" "}
                                        {rejectedOutreachTasks.length === 1 ? "task" : "tasks"}{" "}
                                        still linked
                                      </span>
                                      {rejectedOutreachTasks[0] !== undefined && (
                                        <button
                                          type="button"
                                          className={styles.compactButton}
                                          onClick={() => {
                                            const firstTask = rejectedOutreachTasks[0];
                                            if (firstTask !== undefined) {
                                              pushInspectEntity(firstTask.id);
                                            }
                                          }}
                                        >
                                          Open {rejectedOutreachTasks[0].title}
                                        </button>
                                      )}
                                    </div>
                                  )}

                                  <ContactChannelButtons contact={contact} />

                                  <div className={styles.vendorControls}>
                                    <select
                                      aria-label={`Role for ${contact.name}`}
                                      className={styles.select}
                                      value={edge.role ?? ""}
                                      disabled={isBusy}
                                      onChange={(event) => {
                                        const raw = event.target.value;
                                        if (
                                          raw === "selected" ||
                                          raw === "candidate" ||
                                          raw === "rejected"
                                        ) {
                                          void updateBundleVendorRole(entityId, contact.id, raw);
                                        }
                                      }}
                                    >
                                      {edge.role === null && (
                                        <option value="" disabled>
                                          Role not set
                                        </option>
                                      )}
                                      {BUNDLE_ROLES.map((r) => (
                                        <option key={r} value={r}>
                                          {BUNDLE_CONTACT_ROLE_LABELS[r]}
                                        </option>
                                      ))}
                                    </select>
                                    <button
                                      type="button"
                                      className={styles.secondaryButton}
                                      disabled={isBusy}
                                      onClick={() => {
                                        void unlinkContactFromEntity(entityId, contact.id);
                                      }}
                                    >
                                      Unlink
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })
                    )}

                    <div className={styles.linkerRow}>
                      {unlinkedVendors.length > 0 ? (
                        <>
                          <select
                            id={bundleVendorSelectId}
                            aria-label="Add vendor or contact"
                            className={styles.select}
                            value={selectedBundleVendorId}
                            onChange={(event) => setSelectedBundleVendorId(event.target.value)}
                          >
                            <option value="">+ Add Vendor / Contact…</option>
                            {unlinkedVendors.map((contact) => (
                              <option key={contact.id} value={contact.id}>
                                {contact.name}
                                {contact.role_or_trade !== "" ? ` (${contact.role_or_trade})` : ""}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className={styles.secondaryButton}
                            disabled={isBusy || selectedBundleVendorId === ""}
                            onClick={() => {
                              if (selectedBundleVendorId === "") return;
                              void linkContactToEntity(
                                entityId,
                                selectedBundleVendorId,
                                "candidate",
                              ).then((ok) => {
                                if (ok) setSelectedBundleVendorId("");
                              });
                            }}
                          >
                            Add Vendor
                          </button>
                        </>
                      ) : (
                        <p className={styles.mutedText}>
                          {sortedContacts.length === 0
                            ? "No contacts available yet."
                            : "All contacts are already linked to this bundle."}
                        </p>
                      )}
                    </div>
                  </section>
                </>
              );
            })()}

          {/* Contact-specific operational grouping (AC-8) */}
          {lookup.type === "contact" &&
            (() => {
              const linkedEdges = graph.edges.has_contact.filter(
                (edge) => edge.contact_id === entityId,
              );
              const directTaskIdSet = new Set<EntityId>();
              const overdueItems: ContactWorkItem[] = [];
              const waitingItems: ContactWorkItem[] = [];
              const myTurnItems: ContactWorkItem[] = [];
              const lockedGateItems: ContactWorkItem[] = [];
              const blockedPausedItems: ContactWorkItem[] = [];
              const linkedBundles: {
                readonly id: EntityId;
                readonly role: BundleContactRole | null;
              }[] = [];
              const resolvedIds: EntityId[] = [];

              const pushContactItem = (item: ContactWorkItem) => {
                const rawHold = heldContactRows[item.id];
                const activeHold =
                  rawHold !== undefined && item.ballInCourt === rawHold.expectedBallInCourt
                    ? rawHold
                    : undefined;
                const effectiveBucket =
                  activeHold !== undefined ? activeHold.sourceBucket : item.naturalBucket;
                switch (effectiveBucket) {
                  case "overdue":
                    overdueItems.push(item);
                    break;
                  case "waiting":
                    waitingItems.push(item);
                    break;
                  case "my_turn":
                    myTurnItems.push(item);
                    break;
                  case "locked_gates":
                    lockedGateItems.push(item);
                    break;
                  case "blocked_paused":
                    blockedPausedItems.push(item);
                    break;
                }
              };

              const partitionTask = (taskId: EntityId, viaBundleTitle: string | null) => {
                const task = graph.tasks[taskId];
                if (task === undefined) return;
                if (task.status === "done" || task.status === "canceled") {
                  if (viaBundleTitle === null) {
                    resolvedIds.push(task.id);
                  }
                  return;
                }
                const dTask = derived.tasks[task.id];
                const isPaused =
                  task.status === "deferred" || (dTask?.is_effectively_deferred ?? false);
                const isBlocked = dTask?.is_blocked ?? false;
                const firstBlockerId = dTask?.root_blockers[0]?.node_id ?? null;
                const blockerSummary =
                  firstBlockerId !== null
                    ? `Blocked by ${getEntityTitle(graph, firstBlockerId) ?? firstBlockerId}`
                    : null;

                const isOverdue =
                  !isPaused &&
                  ((task.follow_up_date !== null && task.follow_up_date <= today) ||
                    (dTask !== undefined && dTask.overdue_pushed_gate_ids.length > 0));

                const naturalBucket: ContactWorkBucket = isOverdue
                  ? "overdue"
                  : isPaused || isBlocked
                    ? "blocked_paused"
                    : task.ball_in_court === "external"
                      ? "waiting"
                      : "my_turn";

                pushContactItem({
                  id: task.id,
                  entityType: "task",
                  title: task.title,
                  ballInCourt: task.ball_in_court,
                  followUpDate: task.follow_up_date,
                  viaBundleTitle,
                  blockerSummary,
                  isPaused,
                  unlockDate: null,
                  holdsCount: 0,
                  naturalBucket,
                });
              };

              for (const edge of linkedEdges) {
                const target = getEntity(graph, edge.entity_id);
                if (target === null) continue;
                if (target.type === "bundle") {
                  linkedBundles.push({ id: target.entity.id, role: edge.role });
                  continue;
                }
                if (target.type === "task") {
                  directTaskIdSet.add(target.entity.id);
                  partitionTask(target.entity.id, null);
                } else if (target.type === "gate") {
                  const gate = target.entity;
                  if (gate.status === "unlocked") {
                    resolvedIds.push(gate.id);
                    continue;
                  }
                  const dGate = derived.gates[gate.id];
                  const isOverdue = gate.follow_up_date !== null && gate.follow_up_date <= today;
                  const naturalBucket: ContactWorkBucket = isOverdue
                    ? "overdue"
                    : !dGate?.is_blocked && gate.ball_in_court === "external"
                      ? "waiting"
                      : !dGate?.is_blocked && gate.ball_in_court === "me"
                        ? "my_turn"
                        : "locked_gates";

                  pushContactItem({
                    id: gate.id,
                    entityType: "gate",
                    title: gate.title,
                    ballInCourt: gate.ball_in_court,
                    followUpDate: gate.follow_up_date,
                    viaBundleTitle: null,
                    blockerSummary: null,
                    isPaused: false,
                    unlockDate: gate.unlock_date,
                    holdsCount: dGate?.blast_radius.total ?? 0,
                    naturalBucket,
                  });
                }
              }

              // Add unresolved tasks resolved via inherited_selected or inherited_single_candidate
              for (const task of Object.values(graph.tasks)) {
                if (directTaskIdSet.has(task.id)) continue;
                if (task.status === "done" || task.status === "canceled") continue;
                const fallback = derived.task_contact_fallbacks[task.id];
                if (fallback === undefined) continue;

                let matchingBundleId: EntityId | null = null;
                if (
                  fallback.kind === "inherited_selected" &&
                  fallback.contact_ids.includes(entityId)
                ) {
                  matchingBundleId =
                    fallback.bundle_ids.find((bid) =>
                      graph.edges.has_contact.some(
                        (e) =>
                          e.entity_id === bid && e.contact_id === entityId && e.role === "selected",
                      ),
                    ) ??
                    fallback.bundle_ids[0] ??
                    null;
                } else if (
                  fallback.kind === "inherited_single_candidate" &&
                  fallback.contact_id === entityId
                ) {
                  matchingBundleId = fallback.bundle_id;
                }

                if (matchingBundleId !== null) {
                  const bundleTitle = getEntityTitle(graph, matchingBundleId) ?? matchingBundleId;
                  partitionTask(task.id, bundleTitle);
                }
              }

              // Sort bundles so Rejected bundles appear at the bottom
              const sortedLinkedBundles = [...linkedBundles].sort((a, b) => {
                const aRej = a.role === "rejected" ? 1 : 0;
                const bRej = b.role === "rejected" ? 1 : 0;
                if (aRej !== bRej) return aRej - bRej;
                const titleA = getEntityTitle(graph, a.id) ?? a.id;
                const titleB = getEntityTitle(graph, b.id) ?? b.id;
                return titleA.localeCompare(titleB);
              });

              const hasAnyOperationalWork =
                overdueItems.length > 0 ||
                waitingItems.length > 0 ||
                myTurnItems.length > 0 ||
                lockedGateItems.length > 0 ||
                blockedPausedItems.length > 0 ||
                sortedLinkedBundles.length > 0;

              return (
                <>
                  <section className={styles.section}>
                    <h3 className={styles.sectionTitle}>Quick Contact</h3>
                    <ContactChannelButtons contact={lookup.entity} />
                  </section>

                  <section className={styles.section}>
                    <h3 className={styles.sectionTitle}>Linked Work</h3>

                    {overdueItems.length > 0 && (
                      <div className={styles.chipList}>
                        <h4 className={styles.subGroupTitle}>Overdue ({overdueItems.length})</h4>
                        {overdueItems.map((item) => renderContactWorkRow(item, "overdue"))}
                      </div>
                    )}

                    {waitingItems.length > 0 && (
                      <div className={styles.chipList}>
                        <h4 className={styles.subGroupTitle}>
                          Waiting on Them ({waitingItems.length})
                        </h4>
                        {waitingItems.map((item) => renderContactWorkRow(item, "waiting"))}
                      </div>
                    )}

                    {myTurnItems.length > 0 && (
                      <div className={styles.chipList}>
                        <h4 className={styles.subGroupTitle}>My Turn ({myTurnItems.length})</h4>
                        {myTurnItems.map((item) => renderContactWorkRow(item, "my_turn"))}
                      </div>
                    )}

                    {lockedGateItems.length > 0 && (
                      <div className={styles.chipList}>
                        <h4 className={styles.subGroupTitle}>
                          Locked Gates ({lockedGateItems.length})
                        </h4>
                        {lockedGateItems.map((item) => renderContactWorkRow(item, "locked_gates"))}
                      </div>
                    )}

                    {blockedPausedItems.length > 0 && (
                      <div className={styles.chipList}>
                        <button
                          type="button"
                          className={styles.disclosureButton}
                          aria-expanded={showContactBlockedPaused}
                          onClick={() => setShowContactBlockedPaused((prev) => !prev)}
                        >
                          <span className={styles.disclosureLabel}>
                            {showContactBlockedPaused ? (
                              <ChevronDown size={15} aria-hidden="true" />
                            ) : (
                              <ChevronRight size={15} aria-hidden="true" />
                            )}
                            <span>Blocked &amp; Paused ({blockedPausedItems.length})</span>
                          </span>
                        </button>
                        {showContactBlockedPaused &&
                          blockedPausedItems.map((item) =>
                            renderContactWorkRow(item, "blocked_paused"),
                          )}
                      </div>
                    )}

                    {sortedLinkedBundles.length > 0 && (
                      <div className={styles.chipList}>
                        <h4 className={styles.subGroupTitle}>
                          Bundles ({sortedLinkedBundles.length})
                        </h4>
                        {sortedLinkedBundles.map(({ id: bundleId, role }) => {
                          const bTitle = getEntityTitle(graph, bundleId) ?? bundleId;
                          const bRollup = derived.bundle_rollups[bundleId];
                          const bMembers = graph.edges.in_bundle
                            .filter((edge) => edge.bundle_id === bundleId)
                            .map((edge) => edge.entity_id);
                          const isBundleExpanded = expandedContactBundles[bundleId] === true;
                          return (
                            <div
                              key={`contact-bundle-${bundleId}`}
                              className={styles.bundleSummaryCard}
                            >
                              <div className={styles.contactCardHeader}>
                                <button
                                  type="button"
                                  className={styles.contactNameButton}
                                  onClick={() => pushInspectEntity(bundleId)}
                                >
                                  {bTitle}
                                </button>
                                <span className={styles.chipMeta}>
                                  <span className={styles.statusPill}>
                                    {role !== null
                                      ? BUNDLE_CONTACT_ROLE_LABELS[role]
                                      : "Role not set"}
                                  </span>
                                  {bRollup?.has_active_or_done && (
                                    <span className={styles.statusPill}>
                                      {bRollup.done}/{bRollup.done + bRollup.active} done
                                    </span>
                                  )}
                                </span>
                              </div>
                              <button
                                type="button"
                                className={styles.disclosureButton}
                                aria-expanded={isBundleExpanded}
                                aria-label={`${isBundleExpanded ? "Hide" : "Show"} items in ${bTitle}`}
                                onClick={() =>
                                  setExpandedContactBundles((prev) => ({
                                    ...prev,
                                    [bundleId]: !isBundleExpanded,
                                  }))
                                }
                              >
                                <span className={styles.disclosureLabel}>
                                  {isBundleExpanded ? (
                                    <ChevronDown size={14} aria-hidden="true" />
                                  ) : (
                                    <ChevronRight size={14} aria-hidden="true" />
                                  )}
                                  <span>
                                    {bMembers.length} {bMembers.length === 1 ? "item" : "items"} in
                                    bundle
                                  </span>
                                </span>
                              </button>
                              {isBundleExpanded &&
                                (bMembers.length > 0 ? (
                                  <div className={styles.chipList}>
                                    {bMembers.map((mid) =>
                                      renderEntityChip(mid, undefined, `cb-${bundleId}`),
                                    )}
                                  </div>
                                ) : (
                                  <p className={styles.mutedText}>No items in this bundle yet.</p>
                                ))}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {!hasAnyOperationalWork && resolvedIds.length === 0 && (
                      <p className={styles.mutedText}>No items linked to this contact yet.</p>
                    )}
                  </section>

                  {/* Elevated Aggregated Activity Timeline directly above Completed & Canceled (AC-8) */}
                  <section ref={activitySectionRef} className={styles.section}>
                    <h3 className={styles.sectionTitle}>Aggregated Activity Timeline</h3>
                    <ActivityTimelineSection
                      entityId={entityId}
                      entityType="contact"
                      entityTitle={lookup.entity.name}
                      onDirtyChange={setIsTimelineDirty}
                      onDraftTextChange={setTimelineDraftText}
                    />
                  </section>

                  {resolvedIds.length > 0 && (
                    <section className={styles.section}>
                      <button
                        type="button"
                        className={styles.disclosureButton}
                        aria-expanded={showContactResolved}
                        onClick={() => setShowContactResolved((prev) => !prev)}
                      >
                        <span className={styles.disclosureLabel}>
                          {showContactResolved ? (
                            <ChevronDown size={15} aria-hidden="true" />
                          ) : (
                            <ChevronRight size={15} aria-hidden="true" />
                          )}
                          <span>Completed &amp; Canceled ({resolvedIds.length})</span>
                        </span>
                      </button>
                      {showContactResolved && (
                        <div className={styles.chipList}>
                          {resolvedIds.map((id) =>
                            renderEntityChip(id, undefined, "contact-resolved"),
                          )}
                        </div>
                      )}
                    </section>
                  )}
                </>
              );
            })()}

          {/* Details & Hybrid Calm Editing (AC-9) */}
          {lookup.type !== "fixture" && (
            <section className={styles.section}>
              <div className={styles.sectionHeader}>
                <h3 className={styles.sectionTitle}>Details</h3>
                {lookup.type === "contact" &&
                  contactEditor === null &&
                  currentContactDetails !== null && (
                    <button
                      type="button"
                      className={styles.compactButton}
                      onClick={() =>
                        setContactEditor({
                          baseline: currentContactDetails,
                          draft: { ...currentContactDetails },
                        })
                      }
                    >
                      Edit Contact Details
                    </button>
                  )}
              </div>

              {/* Free-text Description editor for non-Contact entities */}
              {lookup.type !== "contact" && currentDescription !== null && (
                <div>
                  {descEditor !== null ? (
                    <form
                      className={styles.fieldForm}
                      onSubmit={(event) => {
                        void submitDescriptionEdit(event);
                      }}
                    >
                      {descRemoteChanged && (
                        <div className={styles.staleBanner} role="status">
                          <p className={styles.staleBannerText}>
                            Updated in another tab — Save replaces the newer text, or Discard &amp;
                            Load Latest.
                          </p>
                          <div className={styles.titleEditActions}>
                            <button
                              type="button"
                              className={styles.secondaryButton}
                              onClick={() =>
                                setDescEditor({
                                  baseline: currentDescription,
                                  draft: currentDescription,
                                })
                              }
                            >
                              Discard &amp; Load Latest
                            </button>
                          </div>
                        </div>
                      )}
                      <label className={styles.metaLabel} htmlFor={`desc-${entityId}`}>
                        Description
                      </label>
                      <textarea
                        id={`desc-${entityId}`}
                        aria-label="Description"
                        className={styles.textarea}
                        value={descEditor.draft}
                        onChange={(event) =>
                          setDescEditor((prev) =>
                            prev !== null ? { ...prev, draft: event.target.value } : prev,
                          )
                        }
                      />
                      <div className={styles.titleEditActions}>
                        <button
                          type="submit"
                          className={styles.primaryButton}
                          disabled={isBusy || (!isDescDirty && !descRemoteChanged)}
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          onClick={() => setDescEditor(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className={styles.sectionHeader}>
                      {currentDescription.trim() !== "" ? (
                        <p className={styles.metaValue}>{currentDescription}</p>
                      ) : (
                        <span className={styles.mutedText}>No description yet.</span>
                      )}
                      <button
                        type="button"
                        className={styles.compactButton}
                        aria-label="Edit description"
                        onClick={() =>
                          setDescEditor({
                            baseline: currentDescription,
                            draft: currentDescription,
                          })
                        }
                      >
                        {currentDescription.trim() !== ""
                          ? "Edit description"
                          : "+ Add description"}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Structured Controls Grid (Immediate Commit + [Undo]) */}
              <div className={styles.metaGrid}>
                {(lookup.type === "task" ||
                  lookup.type === "deliverable" ||
                  lookup.type === "gate") && (
                  <div className={styles.metaItem}>
                    <label className={styles.metaLabel} htmlFor={`priority-${entityId}`}>
                      Priority
                    </label>
                    <select
                      id={`priority-${entityId}`}
                      aria-label="Priority"
                      className={styles.select}
                      value={lookup.entity.priority ?? ""}
                      disabled={isBusy}
                      onChange={(event) => {
                        const raw = event.target.value;
                        if (lookup.type === "task") {
                          void updateTaskFields(entityId, { priority: raw as Priority });
                        } else if (lookup.type === "deliverable") {
                          void updateDeliverableFields(entityId, { priority: raw as Priority });
                        } else {
                          void updateGateFields(entityId, {
                            priority: raw === "" ? null : (raw as Priority),
                          });
                        }
                      }}
                    >
                      {lookup.type === "gate" && <option value="">None (Inherited)</option>}
                      {PRIORITIES.map((p) => (
                        <option key={p} value={p}>
                          {PRIORITY_LABELS[p].short}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {lookup.type === "task" && (
                  <>
                    <div className={styles.metaItem}>
                      <label className={styles.metaLabel} htmlFor={`exec-${entityId}`}>
                        Execution Type
                      </label>
                      <select
                        id={`exec-${entityId}`}
                        aria-label="Execution Type"
                        className={styles.select}
                        value={lookup.entity.execution_type ?? ""}
                        disabled={isBusy}
                        onChange={(event) => {
                          const raw = event.target.value;
                          void updateTaskFields(entityId, {
                            execution_type: raw === "" ? null : (raw as ExecutionType),
                          });
                        }}
                      >
                        <option value="">{EXECUTION_TYPE_LABELS.tbd}</option>
                        {EXECUTION_TYPES.map((type) => (
                          <option key={type} value={type}>
                            {EXECUTION_TYPE_LABELS[type]}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className={`${styles.metaItem} ${styles.fullWidthMeta}`}>
                      <span className={styles.metaLabel}>Turn</span>
                      <fieldset className={styles.turnSegmentedControl} aria-label="Turn">
                        {(["me", "external"] as const).map((owner) => {
                          const isActive = lookup.entity.ball_in_court === owner;
                          return (
                            <button
                              key={owner}
                              type="button"
                              aria-pressed={isActive}
                              disabled={isBusy || isResolved}
                              className={`${styles.turnSegmentButton} ${
                                isActive ? styles.turnSegmentButtonActive : ""
                              }`}
                              onClick={() => {
                                if (!isActive) {
                                  void setEntityBallInCourt(entityId, owner);
                                }
                              }}
                            >
                              {BALL_IN_COURT_LABELS[owner]}
                            </button>
                          );
                        })}
                      </fieldset>
                    </div>
                  </>
                )}

                {lookup.type === "gate" && (
                  <>
                    <div className={`${styles.metaItem} ${styles.fullWidthMeta}`}>
                      <span className={styles.metaLabel}>Turn</span>
                      <fieldset className={styles.turnSegmentedControl} aria-label="Turn">
                        {(["me", "external", "none"] as const).map((owner) => {
                          const isActive = lookup.entity.ball_in_court === owner;
                          return (
                            <button
                              key={owner}
                              type="button"
                              aria-pressed={isActive}
                              disabled={isBusy || isResolved}
                              className={`${styles.turnSegmentButton} ${
                                isActive ? styles.turnSegmentButtonActive : ""
                              }`}
                              onClick={() => {
                                if (isActive) {
                                  return;
                                }
                                const currentOwner = lookup.entity.ball_in_court;
                                if (
                                  (currentOwner === "me" && owner === "none") ||
                                  (currentOwner === "none" && owner === "me")
                                ) {
                                  void setEntityBallInCourt(entityId, owner, {
                                    preserveFollowUpDate: true,
                                  });
                                } else {
                                  void setEntityBallInCourt(entityId, owner);
                                }
                              }}
                            >
                              {BALL_IN_COURT_LABELS[owner]}
                            </button>
                          );
                        })}
                      </fieldset>
                      <span className={styles.helperNote}>Waits for date or outside event</span>
                    </div>

                    <div className={styles.metaItem}>
                      <label className={styles.metaLabel} htmlFor={`unlock-date-${entityId}`}>
                        Unlock Date
                      </label>
                      <div className={styles.actionBar}>
                        <input
                          id={`unlock-date-${entityId}`}
                          type="date"
                          aria-label="Unlock Date"
                          className={styles.dateInput}
                          value={lookup.entity.unlock_date ?? ""}
                          disabled={isBusy || isResolved}
                          onChange={(event) => {
                            const val = event.target.value;
                            if (val === "") {
                              void updateGateUnlockDate(entityId, null);
                            } else if (ISO_DATE_RE.test(val)) {
                              void updateGateUnlockDate(entityId, val);
                            }
                          }}
                        />
                        {lookup.entity.unlock_date !== null && (
                          <button
                            type="button"
                            className={styles.compactButton}
                            disabled={isBusy || isResolved}
                            onClick={() => {
                              void updateGateUnlockDate(entityId, null);
                            }}
                          >
                            Clear date
                          </button>
                        )}
                      </div>
                      {lookup.entity.unlock_date !== null && (
                        <span className={styles.helperNote}>
                          {formatUnlockDate(lookup.entity.unlock_date, today).text}
                        </span>
                      )}
                    </div>
                  </>
                )}

                {lookup.type === "bundle" && (
                  <div className={styles.metaItem}>
                    <label className={styles.metaLabel} htmlFor={`bundle-kind-${entityId}`}>
                      Bundle Type
                    </label>
                    <select
                      id={`bundle-kind-${entityId}`}
                      aria-label="Bundle Type"
                      className={styles.select}
                      value={lookup.entity.kind}
                      disabled={isBusy}
                      onChange={(event) => {
                        void updateBundleFields(entityId, {
                          kind: event.target.value as BundleKind,
                        });
                      }}
                    >
                      {BUNDLE_KINDS.map((kind) => (
                        <option key={kind} value={kind}>
                          {BUNDLE_KIND_LABELS[kind]}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {lookup.type === "task" && (
                  <div className={`${styles.metaItem} ${styles.fullWidthMeta}`}>
                    <label className={styles.metaLabel} htmlFor={`scheduled-date-${entityId}`}>
                      Scheduled Date
                    </label>
                    <div className={styles.actionBar}>
                      <input
                        id={`scheduled-date-${entityId}`}
                        type="date"
                        aria-label="Scheduled Date"
                        className={styles.dateInput}
                        value={lookup.entity.scheduled_date ?? ""}
                        disabled={isBusy || isResolved}
                        onChange={(event) => {
                          const val = event.target.value;
                          if (val === "") {
                            void applyScheduledDate(null);
                          } else if (ISO_DATE_RE.test(val)) {
                            void applyScheduledDate(val);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className={styles.compactButton}
                        disabled={isBusy || isResolved}
                        onClick={() => {
                          void applyScheduledDate(today);
                        }}
                      >
                        Today
                      </button>
                      <button
                        type="button"
                        className={styles.compactButton}
                        disabled={isBusy || isResolved}
                        onClick={() => {
                          void applyScheduledDate(addIsoDays(today, 1));
                        }}
                      >
                        Tomorrow
                      </button>
                      <button
                        type="button"
                        className={styles.compactButton}
                        aria-label="Schedule +1w"
                        disabled={isBusy || isResolved}
                        onClick={() => {
                          void applyScheduledDate(addIsoDays(today, 7));
                        }}
                      >
                        +1w
                      </button>
                      {lookup.entity.scheduled_date !== null && (
                        <button
                          type="button"
                          className={styles.compactButton}
                          aria-label="Clear scheduled date"
                          disabled={isBusy || isResolved}
                          onClick={() => {
                            void applyScheduledDate(null);
                          }}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <span className={styles.helperNote}>
                      Planned visit or work date — can still be prepped or finished early.
                    </span>
                  </div>
                )}

                {checkInEntityType !== null && (
                  <div className={styles.metaItem}>
                    <span className={styles.metaLabel}>Check-In Date</span>
                    <div className={styles.actionBar}>
                      <span className={styles.metaValue}>
                        {currentFollowUpDate !== null
                          ? formatCheckInDate(currentFollowUpDate, today, "waiting").text
                          : "None set"}
                      </span>
                      <button
                        type="button"
                        className={styles.iconButton}
                        aria-label="Edit check-in date"
                        disabled={isBusy || isResolved}
                        onClick={() => setIsCheckInEditorOpen((prev) => !prev)}
                      >
                        <Calendar size={15} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {lookup.type === "gate" && derivedGate?.is_delegated === true && (
                <p className={styles.helperNote}>
                  Tracked by action(s) below — update follow-ups there unless setting a gate
                  reminder.
                </p>
              )}

              {/* Bundle Notes calm free-text editor */}
              {lookup.type === "bundle" && currentBundleNotes !== null && (
                <div>
                  {notesEditor !== null ? (
                    <form
                      className={styles.fieldForm}
                      onSubmit={(event) => {
                        void submitBundleNotesEdit(event);
                      }}
                    >
                      {notesRemoteChanged && (
                        <div className={styles.staleBanner} role="status">
                          <p className={styles.staleBannerText}>
                            Updated in another tab — Save replaces the newer text, or Discard &amp;
                            Load Latest.
                          </p>
                          <div className={styles.titleEditActions}>
                            <button
                              type="button"
                              className={styles.secondaryButton}
                              onClick={() =>
                                setNotesEditor({
                                  baseline: currentBundleNotes,
                                  draft: currentBundleNotes,
                                })
                              }
                            >
                              Discard &amp; Load Latest
                            </button>
                          </div>
                        </div>
                      )}
                      <label className={styles.metaLabel} htmlFor={`bundle-notes-${entityId}`}>
                        Notes
                      </label>
                      <textarea
                        id={`bundle-notes-${entityId}`}
                        aria-label="Bundle notes"
                        className={styles.textarea}
                        value={notesEditor.draft}
                        onChange={(event) =>
                          setNotesEditor((prev) =>
                            prev !== null ? { ...prev, draft: event.target.value } : prev,
                          )
                        }
                      />
                      <div className={styles.titleEditActions}>
                        <button
                          type="submit"
                          className={styles.primaryButton}
                          disabled={isBusy || (!isNotesDirty && !notesRemoteChanged)}
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          onClick={() => setNotesEditor(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className={styles.sectionHeader}>
                      <div className={styles.metaItem}>
                        <span className={styles.metaLabel}>Notes</span>
                        <span className={styles.metaValue}>
                          {currentBundleNotes.trim() !== "" ? currentBundleNotes : "No notes yet."}
                        </span>
                      </div>
                      <button
                        type="button"
                        className={styles.compactButton}
                        onClick={() =>
                          setNotesEditor({
                            baseline: currentBundleNotes,
                            draft: currentBundleNotes,
                          })
                        }
                      >
                        {currentBundleNotes.trim() !== "" ? "Edit notes" : "+ Add notes"}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Contact multi-field details display & calm editor */}
              {lookup.type === "contact" &&
                (contactEditor !== null && currentContactDetails !== null ? (
                  <form
                    className={styles.fieldForm}
                    onSubmit={(event) => {
                      void submitContactDetailsEdit(event);
                    }}
                  >
                    {contactRemoteChanged && (
                      <div className={styles.staleBanner} role="status">
                        <p className={styles.staleBannerText}>
                          Updated in another tab — Save replaces the newer text, or Discard &amp;
                          Load Latest.
                        </p>
                        <div className={styles.titleEditActions}>
                          <button
                            type="button"
                            className={styles.secondaryButton}
                            onClick={() =>
                              setContactEditor({
                                baseline: currentContactDetails,
                                draft: { ...currentContactDetails },
                              })
                            }
                          >
                            Discard &amp; Load Latest
                          </button>
                        </div>
                      </div>
                    )}
                    <div className={styles.formField}>
                      <label className={styles.metaLabel} htmlFor={`contact-role-${entityId}`}>
                        Role / Trade
                      </label>
                      <input
                        id={`contact-role-${entityId}`}
                        type="text"
                        className={styles.textInput}
                        value={contactEditor.draft.role_or_trade}
                        onChange={(event) =>
                          setContactEditor((prev) =>
                            prev !== null
                              ? {
                                  ...prev,
                                  draft: { ...prev.draft, role_or_trade: event.target.value },
                                }
                              : prev,
                          )
                        }
                      />
                    </div>
                    <div className={styles.formField}>
                      <label className={styles.metaLabel} htmlFor={`contact-phone-${entityId}`}>
                        Phone
                      </label>
                      <input
                        id={`contact-phone-${entityId}`}
                        type="tel"
                        className={styles.textInput}
                        value={contactEditor.draft.phone}
                        onChange={(event) =>
                          setContactEditor((prev) =>
                            prev !== null
                              ? { ...prev, draft: { ...prev.draft, phone: event.target.value } }
                              : prev,
                          )
                        }
                      />
                    </div>
                    <div className={styles.formField}>
                      <label className={styles.metaLabel} htmlFor={`contact-email-${entityId}`}>
                        Email
                      </label>
                      <input
                        id={`contact-email-${entityId}`}
                        type="email"
                        className={styles.textInput}
                        value={contactEditor.draft.email}
                        onChange={(event) =>
                          setContactEditor((prev) =>
                            prev !== null
                              ? { ...prev, draft: { ...prev.draft, email: event.target.value } }
                              : prev,
                          )
                        }
                      />
                    </div>
                    <div className={styles.formField}>
                      <label className={styles.metaLabel} htmlFor={`contact-notes-${entityId}`}>
                        Notes
                      </label>
                      <textarea
                        id={`contact-notes-${entityId}`}
                        className={styles.textarea}
                        value={contactEditor.draft.notes}
                        onChange={(event) =>
                          setContactEditor((prev) =>
                            prev !== null
                              ? { ...prev, draft: { ...prev.draft, notes: event.target.value } }
                              : prev,
                          )
                        }
                      />
                    </div>
                    <div className={styles.titleEditActions}>
                      <button
                        type="submit"
                        className={styles.primaryButton}
                        disabled={isBusy || (!isContactDirty && !contactRemoteChanged)}
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() => setContactEditor(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className={styles.metaGrid}>
                    {lookup.entity.role_or_trade.trim() !== "" && (
                      <div className={styles.metaItem}>
                        <span className={styles.metaLabel}>Role / Trade</span>
                        <span className={styles.metaValue}>{lookup.entity.role_or_trade}</span>
                      </div>
                    )}
                    {lookup.entity.phone.trim() !== "" && (
                      <div className={styles.metaItem}>
                        <span className={styles.metaLabel}>Phone</span>
                        <span className={styles.metaValue}>{lookup.entity.phone}</span>
                      </div>
                    )}
                    {lookup.entity.email.trim() !== "" && (
                      <div className={styles.metaItem}>
                        <span className={styles.metaLabel}>Email</span>
                        <span className={styles.metaValue}>{lookup.entity.email}</span>
                      </div>
                    )}
                    {lookup.entity.notes.trim() !== "" && (
                      <div className={styles.metaItem}>
                        <span className={styles.metaLabel}>Notes</span>
                        <span className={styles.metaValue}>{lookup.entity.notes}</span>
                      </div>
                    )}
                  </div>
                ))}

              {isCheckInEditorOpen && checkInEntityType !== null && !isResolved && (
                <div className={styles.dateEditor}>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    disabled={isBusy}
                    onClick={() => {
                      void applyCheckIn(addIsoDays(today, 2));
                    }}
                  >
                    +2d
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    disabled={isBusy}
                    onClick={() => {
                      void applyCheckIn(addIsoDays(today, 7));
                    }}
                  >
                    +1w
                  </button>
                  <input
                    type="date"
                    aria-label="Check-in date"
                    className={styles.dateInput}
                    value={currentFollowUpDate ?? ""}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (ISO_DATE_RE.test(value)) {
                        void applyCheckIn(value);
                      }
                    }}
                  />
                  {currentFollowUpDate !== null && (
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      disabled={isBusy}
                      onClick={() => {
                        void applyCheckIn(null);
                      }}
                    >
                      Clear
                    </button>
                  )}
                </div>
              )}
            </section>
          )}

          {/* Extension Slot */}
          {extraSectionsSlot?.(entityId)}

          {/* Full Append-Only Activity Timeline (non-Contact entities; Contact has elevated timeline above Completed) */}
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

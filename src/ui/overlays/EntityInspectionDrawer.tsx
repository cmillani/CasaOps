import {
  ArrowLeft,
  Calendar,
  Check,
  Filter,
  GitFork,
  Mail,
  Maximize2,
  MessageCircle,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Phone,
  RotateCcw,
  X,
} from "lucide-react";
import type React from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type BundleContactRole,
  type CasaOpsGraph,
  type Contact,
  type DerivedBlockableBase,
  type DerivedGraphState,
  type EntityId,
  getContactAggregatedTimeline,
  getEntity,
  getEntityTitle,
  isResolvedNode,
  type Priority,
} from "../../domain";
import { buildContactChannels } from "../format/contacts";
import { addIsoDays, formatCheckInDate, formatUnlockDate } from "../format/dates";
import {
  BALL_IN_COURT_LABELS,
  describeBlockingReasons,
  ENTITY_TYPE_LABELS,
  EXECUTION_TYPE_LABELS,
  formatTimelineEntry,
  PRIORITY_LABELS,
} from "../format/labels";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import styles from "./EntityInspectionDrawer.module.css";

export interface EntityInspectionDrawerProps {
  readonly extraSectionsSlot?: (entityId: EntityId) => React.ReactNode;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const BUNDLE_KIND_LABELS = {
  vendor_quote: "Vendor Quote",
  work_window: "Work Window",
  purchase_batch: "Purchase Batch",
} as const;

const VENDOR_ROLE_LABELS: Record<BundleContactRole, string> = {
  selected: "Selected",
  candidate: "Candidate",
  rejected: "Rejected",
};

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

function getLiveStatusPill(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  entityId: EntityId,
): string {
  const lookup = getEntity(graph, entityId);
  if (lookup === null) {
    return "Missing";
  }
  switch (lookup.type) {
    case "task": {
      const task = lookup.entity;
      const d = derived.tasks[entityId];
      if (task.status === "done") return "Done";
      if (task.status === "canceled") return "Canceled";
      if (task.status === "deferred") return "Paused";
      if (d?.is_effectively_deferred) return "Paused";
      if (d?.is_blocked) return "Blocked";
      if (task.ball_in_court === "external") return "Waiting";
      return task.status === "in_progress" ? "In Progress" : "To Do";
    }
    case "deliverable": {
      const deliv = lookup.entity;
      const d = derived.deliverables[entityId];
      if (deliv.status === "done") return "Done";
      if (deliv.status === "canceled") return "Canceled";
      if (deliv.status === "deferred") return "Paused";
      if (d?.is_blocked) return "Blocked";
      return deliv.status === "in_progress" ? "In Progress" : "Planned";
    }
    case "gate": {
      const gate = lookup.entity;
      const d = derived.gates[entityId];
      if (gate.status === "unlocked") return "Unlocked";
      if (d?.is_blocked || (d !== undefined && d.locked_sub_gate_count > 0)) return "Blocked";
      return "Locked";
    }
    case "space":
      return "Space";
    case "bundle":
      return "Bundle";
    case "contact":
      return "Contact";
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
    reopenEntity,
    handOffEntity,
    takeTurnEntity,
    updateCheckInDates,
    dismissCancellationReviewItem,
    dismissAllCancellationReviews,
    resumeDeferredTargets,
    requestDeferEntity,
    requestCancelEntity,
    linkContactToEntity,
    unlinkContactFromEntity,
    updateEntityTitle,
    openCapture,
    onViewInGraph,
    pendingDialog,
    captureContext,
    quickSearchOpen,
    importModalOpen,
  } = useCasaOpsApp();

  const isDesktop = useIsDesktop();
  const entityId = drawerStack.length > 0 ? (drawerStack[drawerStack.length - 1] ?? null) : null;
  const lookup = entityId !== null ? getEntity(graph, entityId) : null;

  const [isExpanded, setIsExpanded] = useState(false);
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [isOverflowOpen, setIsOverflowOpen] = useState(false);
  const [isCheckInEditorOpen, setIsCheckInEditorOpen] = useState(false);
  const [selectedContactId, setSelectedContactId] = useState("");
  const [isBusy, setIsBusy] = useState(false);

  const drawerRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const lastEntityIdRef = useRef<EntityId | null>(null);
  const blocksSectionRef = useRef<HTMLElement | null>(null);
  const contactsSectionRef = useRef<HTMLElement | null>(null);
  const cancellationSectionRef = useRef<HTMLElement | null>(null);

  const headingId = useId();
  const contactSelectId = useId();
  const isOpen = entityId !== null;
  const entityExists = lookup !== null;

  // Reset edit & menu state only when inspected entityId changes or disappears (deleted externally).
  // Intentionally does NOT reset titleDraft on unrelated graph updates to preserve typed draft.
  useEffect(() => {
    if (lastEntityIdRef.current !== entityId) {
      lastEntityIdRef.current = entityId;
      setIsEditingTitle(false);
      setTitleDraft("");
      setIsOverflowOpen(false);
      setIsCheckInEditorOpen(false);
      setSelectedContactId("");
    }
  }, [entityId]);

  useEffect(() => {
    if (isOpen && !entityExists) {
      setIsEditingTitle(false);
      setTitleDraft("");
    }
  }, [isOpen, entityExists]);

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

  const hasHigherModalOpen =
    pendingDialog !== null || captureContext !== null || quickSearchOpen || importModalOpen;

  // Escape closes inline title edit -> overflow menu -> check-in editor -> drawer,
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
      if (isEditingTitle) {
        setIsEditingTitle(false);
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
      closeInspectEntity();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    isOpen,
    hasHigherModalOpen,
    isEditingTitle,
    isOverflowOpen,
    isCheckInEditorOpen,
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

  const handleTrapTab = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isDesktop || event.key !== "Tab") {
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

  if (lookup === null) {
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
                <button type="button" className={styles.iconButton} onClick={popInspectEntity}>
                  <ArrowLeft size={16} aria-hidden="true" />
                  <span>Back</span>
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
          <div className={styles.body}>
            <p className={styles.mutedText}>This item no longer exists.</p>
          </div>
        </div>
      </div>
    );
  }

  const currentTitle = lookup.type === "contact" ? lookup.entity.name : lookup.entity.title;

  const startTitleEdit = () => {
    setTitleDraft(currentTitle);
    setIsEditingTitle(true);
  };

  const canSaveTitle =
    titleDraft.trim() !== "" && titleDraft.trim() !== currentTitle.trim() && !isBusy;

  const submitTitleEdit = async (event?: React.FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (!canSaveTitle) {
      return;
    }
    setIsBusy(true);
    try {
      const ok = await updateEntityTitle(entityId, titleDraft.trim());
      if (ok) {
        setIsEditingTitle(false);
      }
    } finally {
      setIsBusy(false);
    }
  };

  const renderEntityChip = (
    targetId: EntityId,
    extraBadge?: string,
    keyPrefix = "chip",
  ): React.JSX.Element => {
    const label = getEntityTitle(graph, targetId) ?? targetId;
    const statusPill = getLiveStatusPill(graph, derived, targetId);
    return (
      <button
        key={`${keyPrefix}-${targetId}`}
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

  // Timeline entries (newest first)
  const aggregatedContactTimelineResult =
    lookup.type === "contact" ? getContactAggregatedTimeline(graph, entityId, "all_linked") : null;
  const aggregatedContactTimeline = aggregatedContactTimelineResult?.ok
    ? aggregatedContactTimelineResult.value
    : null;
  const directTimelineEntries =
    lookup.type !== "contact"
      ? graph.timeline
          .filter((entry) => entry.entity_id === entityId)
          .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      : [];

  const canShowOverflow = (lookup.type === "task" || lookup.type === "deliverable") && !isResolved;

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

  return (
    <div className={styles.backdrop}>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Dismiss overlay"
        className={styles.backdropButton}
        onClick={closeInspectEntity}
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
              <button type="button" className={styles.iconButton} onClick={popInspectEntity}>
                <ArrowLeft size={16} aria-hidden="true" />
                <span>Back</span>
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
              onClick={closeInspectEntity}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className={styles.body}>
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
              <span className={styles.statusPill}>
                {getLiveStatusPill(graph, derived, entityId)}
              </span>
            </div>

            {isEditingTitle ? (
              <form
                className={styles.titleEditForm}
                onSubmit={(event) => {
                  void submitTitleEdit(event);
                }}
              >
                <input
                  ref={titleInputRef}
                  type="text"
                  aria-label="Title"
                  className={styles.titleInput}
                  value={titleDraft}
                  onChange={(event) => setTitleDraft(event.target.value)}
                />
                <div className={styles.titleEditActions}>
                  <button type="submit" className={styles.primaryButton} disabled={!canSaveTitle}>
                    Save
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() => setIsEditingTitle(false)}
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
            {lookup.type === "space" && (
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
                        <span>{lookup.type === "gate" ? "Unlock Gate" : "Mark Done"}</span>
                      </button>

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

                  {canShowOverflow && (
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
                          {!isDirectlyDeferred && (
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
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {completeDisabledReason !== null && (
                  <p className={styles.disabledReason}>{completeDisabledReason}</p>
                )}
              </>
            )}

            {onViewInGraph !== undefined && (
              <div className={styles.actionBar}>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => onViewInGraph(entityId)}
                >
                  <GitFork size={16} aria-hidden="true" />
                  <span>View in Graph</span>
                </button>
              </div>
            )}
          </div>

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
                            ? { initialEntityType: "task", fulfillsDeliverableId: entityId }
                            : { initialEntityType: "task", parentTaskId: entityId },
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

          {/* Entity-type specific relationship sections */}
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
                  {lookup.entity.parent_id !== null && (
                    <section className={styles.section}>
                      <h3 className={styles.sectionTitle}>Parent Space</h3>
                      <div className={styles.chipList}>
                        {renderEntityChip(lookup.entity.parent_id, undefined, "parent-space")}
                      </div>
                    </section>
                  )}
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
                  {subSpaceIds.length > 0 && (
                    <section className={styles.section}>
                      <h3 className={styles.sectionTitle}>Sub-spaces</h3>
                      <div className={styles.chipList}>
                        {subSpaceIds.map((id) => renderEntityChip(id, undefined, "sub-space"))}
                      </div>
                    </section>
                  )}
                </>
              );
            })()}

          {derivedNode !== null && (
            <>
              {upstreamDeps.length > 0 && (
                <section className={styles.section}>
                  <h3 className={styles.sectionTitle}>Blocked By</h3>
                  <div className={styles.chipList}>
                    {upstreamDeps.map((id) => renderEntityChip(id, undefined, "blocked-by"))}
                  </div>
                </section>
              )}

              {downstreamDeps.length > 0 && (
                <section ref={blocksSectionRef} className={styles.section}>
                  <h3 className={styles.sectionTitle}>Blocks / Unlocks</h3>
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
                      return renderEntityChip(id, extraBadge, "blocks-unlocks");
                    })}
                  </div>
                </section>
              )}

              {lookup.type === "deliverable" &&
                (() => {
                  const fulfillsTaskIds = graph.edges.fulfills
                    .filter((edge) => edge.deliverable_id === entityId)
                    .map((edge) => edge.task_id);
                  return (
                    <section className={styles.section}>
                      <h3 className={styles.sectionTitle}>Work to Deliver This</h3>
                      {fulfillsTaskIds.length > 0 ? (
                        <div className={styles.chipList}>
                          {fulfillsTaskIds.map((id) => renderEntityChip(id, undefined, "fulfills"))}
                        </div>
                      ) : (
                        <p className={styles.mutedText}>No tasks linked to deliver this yet.</p>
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

                  return (
                    <>
                      {deliveredIds.length > 0 && (
                        <section className={styles.section}>
                          <h3 className={styles.sectionTitle}>Delivers</h3>
                          <div className={styles.chipList}>
                            {deliveredIds.map((id) => renderEntityChip(id, undefined, "delivers"))}
                          </div>
                        </section>
                      )}
                      {pushedGateIds.length > 0 && (
                        <section className={styles.section}>
                          <h3 className={styles.sectionTitle}>Pushes</h3>
                          <div className={styles.chipList}>
                            {pushedGateIds.map((id) =>
                              renderEntityChip(
                                id,
                                derivedTask?.overdue_pushed_gate_ids.includes(id)
                                  ? "Overdue"
                                  : undefined,
                                "pushes",
                              ),
                            )}
                          </div>
                        </section>
                      )}
                      {lookup.entity.parent_id !== null && (
                        <section className={styles.section}>
                          <h3 className={styles.sectionTitle}>Part of</h3>
                          <div className={styles.chipList}>
                            {renderEntityChip(lookup.entity.parent_id, undefined, "parent-task")}
                          </div>
                        </section>
                      )}
                      {subtaskIds.length > 0 && (
                        <section className={styles.section}>
                          <h3 className={styles.sectionTitle}>Subtasks</h3>
                          <div className={styles.chipList}>
                            {subtaskIds.map((id) => renderEntityChip(id, undefined, "subtask"))}
                          </div>
                        </section>
                      )}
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

                  return (
                    <>
                      {advancingTaskIds.length > 0 && (
                        <section className={styles.section}>
                          <h3 className={styles.sectionTitle}>Actions Pushing This Gate</h3>
                          <div className={styles.chipList}>
                            {advancingTaskIds.map((id) =>
                              renderEntityChip(
                                id,
                                derivedGate?.delegated_to_task_ids.includes(id)
                                  ? "Delegated"
                                  : undefined,
                                "advances",
                              ),
                            )}
                          </div>
                        </section>
                      )}
                      {lookup.entity.parent_id !== null && (
                        <section className={styles.section}>
                          <h3 className={styles.sectionTitle}>Part of</h3>
                          <div className={styles.chipList}>
                            {renderEntityChip(lookup.entity.parent_id, undefined, "parent-gate")}
                          </div>
                        </section>
                      )}
                      {subGateIds.length > 0 && (
                        <section className={styles.section}>
                          <h3 className={styles.sectionTitle}>Sub-gates</h3>
                          <div className={styles.chipList}>
                            {subGateIds.map((id) => renderEntityChip(id, undefined, "sub-gate"))}
                          </div>
                        </section>
                      )}
                    </>
                  );
                })()}

              {(directSpaceIds.length > 0 || inheritedSpaceIds.length > 0) && (
                <section className={styles.section}>
                  <h3 className={styles.sectionTitle}>Spaces</h3>
                  <div className={styles.chipList}>
                    {directSpaceIds.map((id) => renderEntityChip(id, undefined, "direct-space"))}
                    {inheritedSpaceIds.map((id) =>
                      renderEntityChip(id, "Inherited", "inherited-space"),
                    )}
                  </div>
                </section>
              )}

              {bundleIds.length > 0 && (
                <section className={styles.section}>
                  <h3 className={styles.sectionTitle}>Bundles</h3>
                  <div className={styles.chipList}>
                    {bundleIds.map((id) => renderEntityChip(id, undefined, "bundle"))}
                  </div>
                </section>
              )}
            </>
          )}

          {/* Interactive Contacts section on Task / Gate */}
          {(lookup.type === "task" || lookup.type === "gate") && (
            <section ref={contactsSectionRef} className={styles.section}>
              <h3 className={styles.sectionTitle}>Contacts</h3>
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

          {/* Bundle-specific sections */}
          {lookup.type === "bundle" &&
            (() => {
              const rollup = derived.bundle_rollups[entityId];
              const memberIds = graph.edges.in_bundle
                .filter((edge) => edge.bundle_id === entityId)
                .map((edge) => edge.entity_id);
              const vendorEdges = graph.edges.has_contact.filter(
                (edge) => edge.entity_id === entityId,
              );
              const roleOrder: readonly BundleContactRole[] = ["selected", "candidate", "rejected"];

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
                    <h3 className={styles.sectionTitle}>Items in this Bundle</h3>
                    {memberIds.length > 0 ? (
                      <div className={styles.chipList}>
                        {memberIds.map((id) => renderEntityChip(id, undefined, "bundle-member"))}
                      </div>
                    ) : (
                      <p className={styles.mutedText}>No items linked to this bundle yet.</p>
                    )}
                  </section>

                  <section className={styles.section}>
                    <h3 className={styles.sectionTitle}>Vendors & Contacts</h3>
                    {vendorEdges.length === 0 ? (
                      <p className={styles.mutedText}>No vendors linked to this bundle yet.</p>
                    ) : (
                      roleOrder.map((role) => {
                        const matches = vendorEdges.filter((edge) => edge.role === role);
                        if (matches.length === 0) return null;
                        return (
                          <div key={`vendor-group-${role}`} className={styles.chipList}>
                            <h4 className={styles.subGroupTitle}>{VENDOR_ROLE_LABELS[role]}</h4>
                            {matches.map((edge) => {
                              const contact = graph.contacts[edge.contact_id];
                              if (contact === undefined) return null;
                              return (
                                <div
                                  key={`bundle-vendor-${contact.id}`}
                                  className={styles.contactCard}
                                >
                                  <button
                                    type="button"
                                    className={styles.contactNameButton}
                                    onClick={() => pushInspectEntity(contact.id)}
                                  >
                                    {contact.name}
                                  </button>
                                  <ContactChannelButtons contact={contact} />
                                </div>
                              );
                            })}
                          </div>
                        );
                      })
                    )}
                  </section>
                </>
              );
            })()}

          {/* Contact-specific operational grouping */}
          {lookup.type === "contact" &&
            (() => {
              const linkedEdges = graph.edges.has_contact.filter(
                (edge) => edge.contact_id === entityId,
              );
              const overdueIds: EntityId[] = [];
              const waitingIds: EntityId[] = [];
              const myTurnIds: EntityId[] = [];
              const lockedGateIds: EntityId[] = [];
              const linkedBundles: {
                readonly id: EntityId;
                readonly role: BundleContactRole | null;
              }[] = [];
              const resolvedIds: EntityId[] = [];

              for (const edge of linkedEdges) {
                const target = getEntity(graph, edge.entity_id);
                if (target === null) continue;
                if (target.type === "bundle") {
                  linkedBundles.push({ id: target.entity.id, role: edge.role });
                  continue;
                }
                if (target.type === "task") {
                  const task = target.entity;
                  if (task.status === "done" || task.status === "canceled") {
                    resolvedIds.push(task.id);
                    continue;
                  }
                  const dTask = derived.tasks[task.id];
                  const isOverdue =
                    (task.follow_up_date !== null && task.follow_up_date <= today) ||
                    (dTask !== undefined && dTask.overdue_pushed_gate_ids.length > 0);
                  if (isOverdue) {
                    overdueIds.push(task.id);
                  } else if (task.ball_in_court === "external") {
                    waitingIds.push(task.id);
                  } else {
                    myTurnIds.push(task.id);
                  }
                } else if (target.type === "gate") {
                  const gate = target.entity;
                  if (gate.status === "unlocked") {
                    resolvedIds.push(gate.id);
                    continue;
                  }
                  const isOverdue = gate.follow_up_date !== null && gate.follow_up_date <= today;
                  if (isOverdue) {
                    overdueIds.push(gate.id);
                  } else if (gate.ball_in_court === "external") {
                    waitingIds.push(gate.id);
                  } else if (gate.ball_in_court === "me") {
                    myTurnIds.push(gate.id);
                  } else {
                    lockedGateIds.push(gate.id);
                  }
                }
              }

              return (
                <>
                  <section className={styles.section}>
                    <h3 className={styles.sectionTitle}>Quick Contact</h3>
                    <ContactChannelButtons contact={lookup.entity} />
                  </section>

                  <section className={styles.section}>
                    <h3 className={styles.sectionTitle}>Linked Work</h3>
                    {overdueIds.length > 0 && (
                      <div className={styles.chipList}>
                        <h4 className={styles.subGroupTitle}>Overdue</h4>
                        {overdueIds.map((id) => renderEntityChip(id, "Overdue", "contact-overdue"))}
                      </div>
                    )}
                    {waitingIds.length > 0 && (
                      <div className={styles.chipList}>
                        <h4 className={styles.subGroupTitle}>Waiting on Them</h4>
                        {waitingIds.map((id) => renderEntityChip(id, undefined, "contact-waiting"))}
                      </div>
                    )}
                    {myTurnIds.length > 0 && (
                      <div className={styles.chipList}>
                        <h4 className={styles.subGroupTitle}>My Turn</h4>
                        {myTurnIds.map((id) => renderEntityChip(id, undefined, "contact-myturn"))}
                      </div>
                    )}
                    {lockedGateIds.length > 0 && (
                      <div className={styles.chipList}>
                        <h4 className={styles.subGroupTitle}>Locked Gates</h4>
                        {lockedGateIds.map((id) => renderEntityChip(id, undefined, "contact-gate"))}
                      </div>
                    )}
                    {linkedBundles.length > 0 && (
                      <div className={styles.chipList}>
                        <h4 className={styles.subGroupTitle}>Bundles</h4>
                        {linkedBundles.map(({ id, role }) =>
                          renderEntityChip(
                            id,
                            role !== null ? VENDOR_ROLE_LABELS[role] : undefined,
                            "contact-bundle",
                          ),
                        )}
                      </div>
                    )}
                    {resolvedIds.length > 0 && (
                      <div className={styles.chipList}>
                        <h4 className={styles.subGroupTitle}>Completed</h4>
                        {resolvedIds.map((id) => renderEntityChip(id, undefined, "contact-done"))}
                      </div>
                    )}
                    {linkedEdges.length === 0 && (
                      <p className={styles.mutedText}>No items linked to this contact yet.</p>
                    )}
                  </section>
                </>
              );
            })()}

          {/* Details & Metadata */}
          <section className={styles.section}>
            <h3 className={styles.sectionTitle}>Details</h3>
            {"description" in lookup.entity && lookup.entity.description.trim() !== "" && (
              <p className={styles.metaValue}>{lookup.entity.description}</p>
            )}

            <div className={styles.metaGrid}>
              {lookup.type === "task" && (
                <>
                  <div className={styles.metaItem}>
                    <span className={styles.metaLabel}>Execution Type</span>
                    <span className={styles.metaValue}>
                      {lookup.entity.execution_type !== null
                        ? EXECUTION_TYPE_LABELS[lookup.entity.execution_type]
                        : EXECUTION_TYPE_LABELS.tbd}
                    </span>
                  </div>
                  <div className={styles.metaItem}>
                    <span className={styles.metaLabel}>Turn</span>
                    <span className={styles.metaValue}>
                      {BALL_IN_COURT_LABELS[lookup.entity.ball_in_court]}
                    </span>
                  </div>
                </>
              )}

              {lookup.type === "gate" && (
                <>
                  <div className={styles.metaItem}>
                    <span className={styles.metaLabel}>Turn</span>
                    <span className={styles.metaValue}>
                      {BALL_IN_COURT_LABELS[lookup.entity.ball_in_court]}
                    </span>
                  </div>
                  {lookup.entity.unlock_date !== null && (
                    <div className={styles.metaItem}>
                      <span className={styles.metaLabel}>Unlock Date</span>
                      <span className={styles.metaValue}>
                        {formatUnlockDate(lookup.entity.unlock_date, today).text}
                      </span>
                    </div>
                  )}
                </>
              )}

              {lookup.type === "bundle" && (
                <>
                  <div className={styles.metaItem}>
                    <span className={styles.metaLabel}>Bundle Type</span>
                    <span className={styles.metaValue}>
                      {BUNDLE_KIND_LABELS[lookup.entity.kind]}
                    </span>
                  </div>
                  {lookup.entity.notes.trim() !== "" && (
                    <div className={styles.metaItem}>
                      <span className={styles.metaLabel}>Notes</span>
                      <span className={styles.metaValue}>{lookup.entity.notes}</span>
                    </div>
                  )}
                </>
              )}

              {lookup.type === "contact" && (
                <>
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
                </>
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
                      onClick={() => setIsCheckInEditorOpen((prev) => !prev)}
                    >
                      <Calendar size={15} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </div>

            {isCheckInEditorOpen && checkInEntityType !== null && (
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

          {/* Extension Slot */}
          {extraSectionsSlot?.(entityId)}

          {/* Read-only Activity Timeline Preview */}
          <section className={styles.section}>
            <h3 className={styles.sectionTitle}>Activity Timeline</h3>
            {aggregatedContactTimeline !== null ? (
              aggregatedContactTimeline.length > 0 ? (
                <ul className={styles.timelineList}>
                  {aggregatedContactTimeline.map((item) => (
                    <li key={item.entry.id} className={styles.timelineItem}>
                      <p className={styles.timelineText}>
                        {formatTimelineEntry(item.entry, graph)}
                      </p>
                      <p className={styles.timelineMeta}>
                        {!item.is_direct ? `${item.source_entity_title} · ` : ""}
                        {item.entry.created_at}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.mutedText}>No activity recorded yet.</p>
              )
            ) : directTimelineEntries.length > 0 ? (
              <ul className={styles.timelineList}>
                {directTimelineEntries.map((entry) => (
                  <li key={entry.id} className={styles.timelineItem}>
                    <p className={styles.timelineText}>{formatTimelineEntry(entry, graph)}</p>
                    <p className={styles.timelineMeta}>{entry.created_at}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.mutedText}>No activity recorded yet.</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

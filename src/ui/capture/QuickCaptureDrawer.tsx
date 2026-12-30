import { Link2, X } from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  buildSpaceTreeOptions,
  type CasaOpsGraph,
  type CycleDiagnostic,
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  getOwnRecordValue,
  validateIsoDate,
} from "../../domain";
import { useModalDialogTrap } from "../hooks/useModalDialogTrap";
import { CycleErrorBanner } from "../precedence/CycleErrorBanner";
import {
  type CaptureContext,
  type RefinementPromotionAction,
  useCasaOpsApp,
  useIsDesktop,
} from "../state/context";
import { CaptureEntityFields } from "./CaptureEntityFields";
import { CaptureLayer5Pickers } from "./CaptureLayer5Pickers";
import {
  type ActiveInlinePopover,
  type ActiveLayer5Picker,
  buildBlockedByOptions,
  buildCaptureContextChips,
  buildCaptureFixtureOptions,
  CAPTURE_ENTITY_TABS,
  getResolvedParentWarning,
} from "./captureViewHelpers";
import { FixtureAddWorkCaptureContent } from "./FixtureAddWorkCaptureContent";
import styles from "./QuickCaptureDrawer.module.css";
import {
  applyQuickCaptureDraft,
  buildDoneTodayCaptureInput,
  buildQuickCapturePreviewGraph,
  type CaptureDraft,
  createInitialCaptureDraft,
  hasUnresolvedBlocker,
  isCaptureDraftDirty,
  reconcileCaptureDraftWithGraph,
  resetDraftForAddAnother,
  switchCaptureEntityType,
} from "./quickCaptureLogic";
import type { PendingContactDraft } from "./types";

export interface QuickCaptureDrawerProps {
  readonly headerAccessorySlot?: React.ReactNode;
}

const SAVED_BANNER_TIMEOUT_MS = 5000;

type PendingDismissIntent =
  | { readonly kind: "close" }
  | { readonly kind: "open_entity"; readonly entityId: EntityId; readonly label: string };

interface SavedInlineBanner {
  readonly createdId: EntityId;
  readonly createdTitle: string;
  readonly singleNewContactId: EntityId | null;
  readonly singleNewContactName: string | null;
}

export function QuickCaptureDrawer(props: QuickCaptureDrawerProps = {}): React.JSX.Element | null {
  const { captureContext } = useCasaOpsApp();
  if (captureContext === null) {
    return null;
  }
  if (captureContext.fixtureId !== undefined) {
    return (
      <FixtureAddWorkCaptureContent
        captureContext={captureContext}
        fixtureId={captureContext.fixtureId}
      />
    );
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
    createRecurringTaskDoneToday,
    undoLastAction,
    lastExternalSyncSeq,
  } = useCasaOpsApp();
  const isDesktop = useIsDesktop();

  const [draft, setDraft] = useState<CaptureDraft>(() =>
    createInitialCaptureDraft(captureContext, graph, today),
  );
  const [baseline, setBaseline] = useState<CaptureDraft>(() =>
    createInitialCaptureDraft(captureContext, graph, today),
  );

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitCycle, setSubmitCycle] = useState<CycleDiagnostic | null>(null);
  const [moreExpanded, setMoreExpanded] = useState(false);
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);
  const [inlinePopover, setInlinePopover] = useState<ActiveInlinePopover>(null);
  const [activePicker, setActivePicker] = useState<ActiveLayer5Picker>(null);
  const [preservedContactStagedIds, setPreservedContactStagedIds] = useState<
    readonly EntityId[] | null
  >(null);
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

  const isDirty = useMemo(() => isCaptureDraftDirty(draft, baseline), [draft, baseline]);
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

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
    if (savedBanner === null) return;
    const timer = window.setTimeout(() => setSavedBanner(null), SAVED_BANNER_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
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
      setBaseline((b) => reconcileCaptureDraftWithGraph(b, graph, previousGraph).draft);
    }
    prevGraphRef.current = graph;
  }, [graph, lastExternalSyncSeq]);

  const requestClose = useCallback(() => {
    if (!isDirtyRef.current) closeCapture();
    else setPendingDismiss({ kind: "close" });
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
      if (
        draft.entityType === "gate" &&
        draft.unlockDate !== null &&
        !validateIsoDate(draft.unlockDate).ok
      ) {
        setSubmitError("Unlock Date must be a valid YYYY-MM-DD date.");
        return;
      }
      if (
        draft.entityType === "task" &&
        draft.scheduledDate !== null &&
        !validateIsoDate(draft.scheduledDate).ok
      ) {
        setSubmitError("Scheduled Date must be a valid YYYY-MM-DD date.");
        return;
      }
      if (
        (draft.entityType === "task" || draft.entityType === "gate") &&
        draft.followUpDate !== null &&
        !validateIsoDate(draft.followUpDate).ok
      ) {
        setSubmitError("Check-In Date must be a valid YYYY-MM-DD date.");
        setMoreExpanded(true);
        return;
      }

      setTitleError(null);
      setIsSubmitting(true);

      if (
        mode === "save" &&
        draft.entityType === "task" &&
        draft.recurrence !== null &&
        draft.alreadyDoneToday &&
        draft.pendingContacts.length === 0 &&
        !hasUnresolvedBlocker(graph, draft.blockedByIds)
      ) {
        const doneResult = await createRecurringTaskDoneToday({
          ...buildDoneTodayCaptureInput(draft),
          recurrence: draft.recurrence,
        });
        setIsSubmitting(false);
        if (!doneResult.ok) {
          setSubmitError(doneResult.message);
          return;
        }
        captureContext.onSaved?.(doneResult.output.task.id, "task");
        closeCapture();
        return;
      }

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
      const nextDraft = resetDraftForAddAnother(draft, captureContext, result.output.graph, today);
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
    [
      captureContext,
      closeCapture,
      commitAtomicGraphChange,
      createRecurringTaskDoneToday,
      draft,
      graph,
      isSubmitting,
      today,
    ],
  );

  const handleSubmitRef = useRef(handleSubmit);
  handleSubmitRef.current = handleSubmit;

  // Layer 4 capture-phase Escape + desktop shortcuts + Tab focus trap (strictly guarded when Layer 5 is open)
  useModalDialogTrap({
    containerRef: dialogRef,
    suspended: activePicker !== null,
    initialFocus: "none",
    restoreFocus: false,
    onEscape: () => {
      if (pendingDismissRef.current !== null) {
        setPendingDismiss(null);
        titleInputRef.current?.focus();
        return;
      }
      requestClose();
    },
    onKeyDown: (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        void handleSubmitRef.current(event.shiftKey ? "save_and_add_another" : "save");
      }
    },
  });

  const activeTabHint =
    CAPTURE_ENTITY_TABS.find((t) => t.id === draft.entityType)?.hint ??
    "A concrete action to do, buy, ask, or research";

  const sourceDiscoveryTask = useMemo(() => {
    if (draft.entityType !== "task" || draft.sourceTaskId === null) {
      return null;
    }
    const task = getOwnRecordValue(graph.tasks, draft.sourceTaskId);
    return task !== undefined && task.execution_type === "discovery" ? task : null;
  }, [draft.entityType, draft.sourceTaskId, graph.tasks]);

  const resolvedParentWarning = useMemo(
    () => getResolvedParentWarning(graph, draft),
    [draft, graph],
  );

  const duplicateContactOnContactTab = useMemo(() => {
    if (draft.entityType !== "contact") return null;
    const normalized = draft.title.trim().toLowerCase();
    if (normalized.length === 0) return null;
    return (
      Object.values(graph.contacts).find((c) => c.name.trim().toLowerCase() === normalized) ?? null
    );
  }, [draft.entityType, draft.title, graph.contacts]);

  const indentedSpaces = useMemo(() => buildSpaceTreeOptions(graph), [graph]);
  const sortedFixtures = useMemo(() => buildCaptureFixtureOptions(graph), [graph]);

  const sortedBundles = useMemo(
    () =>
      Object.values(graph.bundles).sort(
        (a, b) => compareStringsDeterministic(a.title, b.title) || compareIds(a.id, b.id),
      ),
    [graph.bundles],
  );

  const sortedContacts = useMemo(
    () =>
      Object.values(graph.contacts).sort(
        (a, b) => compareStringsDeterministic(a.name, b.name) || compareIds(a.id, b.id),
      ),
    [graph.contacts],
  );

  const blockedByOptions = useMemo(() => {
    if (activePicker !== "blocked_by" || draft.entityType === "contact") {
      return [];
    }
    return buildBlockedByOptions(
      graph,
      previewBundle.previewGraph,
      previewBundle.draftEntityId,
      draft.blockedByIds,
    );
  }, [activePicker, draft.blockedByIds, draft.entityType, graph, previewBundle]);

  const contextChips = useMemo(
    () => buildCaptureContextChips(graph, draft, captureContext, setDraft),
    [captureContext, draft, graph],
  );

  const showBundleOnGateGuidance =
    draft.entityType === "gate" &&
    captureContext.bundleId !== undefined &&
    getOwnRecordValue(graph.bundles, captureContext.bundleId) !== undefined;

  const handleSaveStagedContact = (staged: PendingContactDraft) => {
    setDraft((prev) => {
      const exists = prev.pendingContacts.some((c) => c.tempId === staged.tempId);
      return {
        ...prev,
        contactIds:
          preservedContactStagedIds !== null ? [...preservedContactStagedIds] : prev.contactIds,
        pendingContacts: exists
          ? prev.pendingContacts.map((c) => (c.tempId === staged.tempId ? staged : c))
          : [...prev.pendingContacts, staged],
      };
    });
    setPreservedContactStagedIds(null);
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
    setPreservedContactStagedIds(null);
    setShowInlineNewContact(false);
    setEditingPendingContact(null);
    setInlineContactDirty(false);
    setLayer5BackdropGuard(false);
  };

  const handleOpenContactPicker = () => {
    setEditingPendingContact(null);
    setShowInlineNewContact(false);
    setActivePicker("contact");
  };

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
                {captureContext.initialRecurrence !== undefined ||
                captureContext.sourceView === "focus_routines"
                  ? "New Routine"
                  : "Quick Capture"}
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
            {/* 4-entity non-destructive tab switcher (hidden in dedicated New Routine mode) */}
            {!(
              captureContext.initialRecurrence !== undefined ||
              captureContext.sourceView === "focus_routines"
            ) && (
              <>
                <div role="tablist" aria-label="Item type" className={styles.tablist}>
                  {CAPTURE_ENTITY_TABS.map((tab) => {
                    const selected = draft.entityType === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        className={`${styles.tab} ${selected ? styles.tabActive : ""}`}
                        onClick={() => {
                          setDraft((prev) => switchCaptureEntityType(prev, tab.id, captureContext));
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
              </>
            )}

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
                  <span
                    key={chip.key}
                    className={`${styles.contextChip} ${chip.removable === false ? styles.contextChipReadOnly : ""}`}
                  >
                    <Link2 size={13} aria-hidden="true" />
                    <span>{chip.label}</span>
                    {chip.removable !== false ? (
                      <button
                        type="button"
                        className={styles.chipRemoveButton}
                        aria-label={`Remove ${chip.label}`}
                        onClick={chip.onRemove}
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    ) : null}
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

            {showBundleOnGateGuidance ? (
              <div className={styles.noticeBanner} role="note">
                Gates don&apos;t join a bundle directly. Save this gate first, then use{" "}
                <strong>Link Gate to Bundle</strong> on the Bundle/Gate page or add it under an
                item&apos;s Blocked By field.
              </div>
            ) : null}

            {resolvedParentWarning !== null ? (
              <div className={styles.noticeBanner} role="alert">
                {resolvedParentWarning}
              </div>
            ) : null}

            <CaptureEntityFields
              drawerId={drawerId}
              graph={graph}
              today={today}
              isDesktop={isDesktop}
              captureContext={captureContext}
              draft={draft}
              setDraft={setDraft}
              inlinePopover={inlinePopover}
              setInlinePopover={setInlinePopover}
              moreExpanded={moreExpanded}
              setMoreExpanded={setMoreExpanded}
              descriptionExpanded={descriptionExpanded}
              setDescriptionExpanded={setDescriptionExpanded}
              onOpenContactPicker={handleOpenContactPicker}
              onOpenPicker={setActivePicker}
              onSetGuardrailNote={setGuardrailNote}
            />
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

      <CaptureLayer5Pickers
        activePicker={activePicker}
        graph={graph}
        today={today}
        draft={draft}
        setDraft={setDraft}
        previewGraph={previewBundle.previewGraph}
        previewLabelOverrides={previewBundle.labelOverrides}
        blockedByOptions={blockedByOptions}
        sortedContacts={sortedContacts}
        indentedSpaces={indentedSpaces}
        sortedFixtures={sortedFixtures}
        sortedBundles={sortedBundles}
        showInlineNewContact={showInlineNewContact}
        editingPendingContact={editingPendingContact}
        preservedContactStagedIds={preservedContactStagedIds}
        layer5BackdropGuard={layer5BackdropGuard}
        nextPendingContactTempId={() => {
          const id = `pending_contact_${pendingCounterRef.current}`;
          pendingCounterRef.current += 1;
          return id;
        }}
        onSaveStagedContact={handleSaveStagedContact}
        onCloseLayer5={handleCloseLayer5}
        onSetActivePicker={setActivePicker}
        onSetShowInlineNewContact={setShowInlineNewContact}
        onSetEditingPendingContact={setEditingPendingContact}
        onSetPreservedContactStagedIds={setPreservedContactStagedIds}
        onSetInlineContactDirty={setInlineContactDirty}
        onSetLayer5BackdropGuard={setLayer5BackdropGuard}
      />
    </>
  );
}

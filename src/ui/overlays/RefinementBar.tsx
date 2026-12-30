import { Calendar, Plus, Undo2, X } from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { getEntityTitle } from "../../domain";
import { addIsoDays, formatShortDate } from "../format/dates";
import { type RefinementPromotionAction, useCasaOpsApp } from "../state/context";
import { useCasaOpsSync } from "../state/syncContext";
import styles from "./RefinementBar.module.css";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function RefinementBar(): React.JSX.Element | null {
  const { isConnected, isSignedIn } = useCasaOpsSync();
  const {
    refinement,
    refinementAutoDismissMs,
    dismissRefinement,
    isRefinementNoteFocused,
    setRefinementNoteFocused,
    restoredRefinementNote,
    clearRestoredRefinementNote,
    pendingDialog,
    captureContext,
    discoveryExpansionTaskId,
    hasLayer4ModalOpen,
    quickSearchOpen,
    importModalOpen,
    bulkWireModal,
    deleteEntityModalId,
    createModal,
    specsPreviewTarget,
    drawerStack,
    today,
    graph,
    updateCheckInDates,
    setEntityBallInCourt,
    addNoteToEntity,
    undoRefinementNote,
    undoLastAction,
    completeOrUnlock,
    openCapture,
    requestCancelEntity,
    inspectEntity,
    navigateFocusCalendar,
    requestRestorePreImportBackup,
    rejectOtherBundleCandidates,
    openOccurrenceNotePopover,
  } = useCasaOpsApp();

  const [isHovered, setIsHovered] = useState(false);
  const [isFocusWithin, setIsFocusWithin] = useState(false);
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [pickedDate, setPickedDate] = useState("");
  const [isNoteOpen, setIsNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteFocusSeq, setNoteFocusSeq] = useState(0);
  const [statusOverride, setStatusOverride] = useState<{
    readonly text: string;
    readonly baseSummary: string;
  } | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [timerRevision, setTimerRevision] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const noteInputRef = useRef<HTMLInputElement | null>(null);
  const dateInputRef = useRef<HTMLInputElement | null>(null);
  const lastRefinementIdRef = useRef<number | null>(null);

  const refinementId = refinement?.id ?? null;
  const isLayer4Open =
    hasLayer4ModalOpen ||
    captureContext !== null ||
    discoveryExpansionTaskId !== null ||
    importModalOpen;

  // Reset local interaction state only when refinement session id changes or clears.
  // Preserves open note drafts if only canUndo flips on the same refinement id (external sync).
  useEffect(() => {
    if (lastRefinementIdRef.current !== refinementId) {
      lastRefinementIdRef.current = refinementId;
      setIsDatePickerOpen(false);
      setPickedDate("");
      setIsNoteOpen(false);
      setNoteDraft("");
      setStatusOverride(null);
      setIsBusy(false);
      setIsHovered(false);
      setIsFocusWithin(false);
      setRefinementNoteFocused(false);
      setTimerRevision((prev) => prev + 1);
    }
  }, [refinementId, setRefinementNoteFocused]);

  // Clear local statusOverride whenever the provider updates refinement.summary on the same session.
  const currentSummary = refinement?.summary ?? null;
  useEffect(() => {
    if (
      statusOverride !== null &&
      currentSummary !== null &&
      currentSummary !== statusOverride.baseSummary
    ) {
      setStatusOverride(null);
    }
  }, [currentSummary, statusOverride]);

  // Reset hover/focus pause flags while hidden behind a Layer 4 modal so the timer resumes cleanly on close.
  useEffect(() => {
    if (isLayer4Open) {
      setIsHovered(false);
      setIsFocusWithin(false);
      setRefinementNoteFocused(false);
    }
  }, [isLayer4Open, setRefinementNoteFocused]);

  // Consume restoredRefinementNote signal after [Undo Note] to reopen and focus the inline input prefilled.
  useEffect(() => {
    if (
      refinement !== null &&
      refinement.targetEntityId !== null &&
      restoredRefinementNote !== null &&
      !isLayer4Open
    ) {
      setIsDatePickerOpen(false);
      setIsNoteOpen(true);
      setNoteDraft(restoredRefinementNote.text);
      setStatusOverride(null);
      setNoteFocusSeq((prev) => prev + 1);
      clearRestoredRefinementNote();
    }
  }, [refinement, restoredRefinementNote, isLayer4Open, clearRestoredRefinementNote]);

  // Ensure keyboard protection flag is always cleared on unmount.
  useEffect(() => {
    return () => {
      setRefinementNoteFocused(false);
    };
  }, [setRefinementNoteFocused]);

  // Focus inline note input when opened, restored, or once async action finishes.
  useEffect(() => {
    if (isNoteOpen && !isLayer4Open && !isBusy) {
      void noteFocusSeq;
      noteInputRef.current?.focus();
    }
  }, [isNoteOpen, isLayer4Open, isBusy, noteFocusSeq]);

  // Focus date input when opened.
  useEffect(() => {
    if (isDatePickerOpen && !isLayer4Open) {
      dateInputRef.current?.focus();
    }
  }, [isDatePickerOpen, isLayer4Open]);

  // Resync focus-within state when inline controls close or async mutations finish so
  // unmounted/disabled elements cannot leave isFocusWithin stuck true and stall auto-dismiss.
  useEffect(() => {
    if (isBusy) {
      if (
        document.activeElement instanceof HTMLButtonElement &&
        document.activeElement.disabled &&
        containerRef.current?.contains(document.activeElement)
      ) {
        document.activeElement.blur();
      }
      return;
    }
    if (!isNoteOpen && !isDatePickerOpen) {
      setIsFocusWithin(containerRef.current?.contains(document.activeElement) ?? false);
    }
  }, [isNoteOpen, isDatePickerOpen, isBusy]);

  const closeNoteInput = useCallback(() => {
    setIsNoteOpen(false);
    setNoteDraft("");
    setRefinementNoteFocused(false);
    setTimerRevision((prev) => prev + 1);
  }, [setRefinementNoteFocused]);

  const hasHigherModalOpen =
    pendingDialog !== null ||
    isLayer4Open ||
    quickSearchOpen ||
    importModalOpen ||
    bulkWireModal !== null ||
    deleteEntityModalId !== null ||
    createModal !== null ||
    specsPreviewTarget !== null;
  const hasDrawerOpen = drawerStack.length > 0;

  // Escape closes inline note first, then date picker, then dismisses the bar,
  // yielding to higher-layer modals and drawers.
  useEffect(() => {
    if (refinement === null || isLayer4Open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      if (hasHigherModalOpen) {
        return;
      }
      const focusInsideBar = containerRef.current?.contains(document.activeElement) ?? false;
      if (hasDrawerOpen && !isNoteOpen && !isDatePickerOpen && !focusInsideBar) {
        return;
      }
      event.preventDefault();
      if (isNoteOpen) {
        closeNoteInput();
        return;
      }
      if (isDatePickerOpen) {
        setIsDatePickerOpen(false);
        setTimerRevision((prev) => prev + 1);
        return;
      }
      dismissRefinement();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    refinement,
    isLayer4Open,
    hasHigherModalOpen,
    hasDrawerOpen,
    isNoteOpen,
    isDatePickerOpen,
    closeNoteInput,
    dismissRefinement,
  ]);

  // Non-racing auto-dismiss idle timer (pauses automatically while Layer 4 is open).
  const isPaused =
    isLayer4Open || isHovered || isFocusWithin || isDatePickerOpen || isNoteOpen || isBusy;
  useEffect(() => {
    if (refinement === null || refinementAutoDismissMs <= 0 || isPaused) {
      return;
    }
    const timer = window.setTimeout(() => {
      dismissRefinement();
    }, refinementAutoDismissMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [refinement, refinementAutoDismissMs, isPaused, dismissRefinement, timerRevision]);

  if (refinement === null || isLayer4Open) {
    return null;
  }

  const targetEntityId = refinement.targetEntityId;
  const targetEntityType = refinement.targetEntityType;
  const canSetDate =
    refinement.showDatePresets &&
    targetEntityId !== null &&
    (targetEntityType === "task" || targetEntityType === "gate");
  const canAddNote = refinement.showNoteAction && targetEntityId !== null;
  const targetTitle = targetEntityId !== null ? getEntityTitle(graph, targetEntityId) : null;
  const noteButtonLabel =
    refinement.noteActionLabel !== undefined &&
    refinement.noteActionLabel !== null &&
    refinement.noteActionLabel.trim() !== ""
      ? refinement.noteActionLabel
      : "+ Note";
  const hasDualUndo = refinement.canUndoNote === true;

  const applyCheckInDate = async (isoDate: string) => {
    if (!canSetDate || targetEntityId === null) {
      return;
    }
    if (targetEntityType !== "task" && targetEntityType !== "gate") {
      return;
    }
    setIsBusy(true);
    try {
      const ok = await updateCheckInDates(
        [{ id: targetEntityId, entityType: targetEntityType }],
        isoDate,
        { preserveRefinementChain: true },
      );
      if (ok) {
        const formatted = formatShortDate(isoDate, today);
        setStatusOverride({
          text:
            targetTitle !== null
              ? `Check-in set to ${formatted} · ${targetTitle}`
              : `Check-in set to ${formatted}`,
          baseSummary: refinement.summary,
        });
        setIsDatePickerOpen(false);
        setTimerRevision((prev) => prev + 1);
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleSaveNote = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = noteDraft.trim();
    if (trimmed === "" || targetEntityId === null) {
      return;
    }
    setIsBusy(true);
    try {
      const ok = await addNoteToEntity(targetEntityId, trimmed, { source: "refinement_bar" });
      if (ok) {
        setStatusOverride({
          text: targetTitle !== null ? `Note added to "${targetTitle}"` : "Note added",
          baseSummary: refinement.summary,
        });
        setIsNoteOpen(false);
        setNoteDraft("");
        setRefinementNoteFocused(false);
        setTimerRevision((prev) => prev + 1);
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handlePromotion = async (promo: RefinementPromotionAction) => {
    setIsBusy(true);
    try {
      switch (promo.kind) {
        case "complete_entity":
        case "unlock_gate":
          if (promo.entityId !== undefined) {
            await completeOrUnlock(promo.entityId);
          }
          break;
        case "add_step":
          if (promo.entityId !== undefined) {
            if (Object.hasOwn(graph.deliverables, promo.entityId)) {
              openCapture({
                initialEntityType: "task",
                fulfillsDeliverableId: promo.entityId,
              });
            } else {
              openCapture({
                initialEntityType: "task",
                parentTaskId: promo.entityId,
              });
            }
          }
          break;
        case "cancel_entity":
          if (promo.entityId !== undefined) {
            await requestCancelEntity(promo.entityId);
          }
          break;
        case "inspect_entity":
        case "open_entity":
          if (promo.entityId !== undefined) {
            inspectEntity(promo.entityId);
          }
          break;
        case "set_gate_turn":
          if (promo.entityId !== undefined && promo.gateTurn !== undefined) {
            await setEntityBallInCourt(promo.entityId, promo.gateTurn, {
              preserveFollowUpDate: true,
              preserveRefinementChain: true,
            });
          }
          break;
        case "restore_pre_import":
          await requestRestorePreImportBackup({ forceConfirm: isConnected || isSignedIn });
          break;
        case "reject_other_candidates":
          if (
            promo.bundleId !== undefined &&
            promo.candidateContactIds !== undefined &&
            promo.candidateContactIds.length > 0
          ) {
            await rejectOtherBundleCandidates(promo.bundleId, promo.candidateContactIds);
          }
          break;
        case "jump_calendar_date":
          if (promo.calendarDate !== undefined) {
            navigateFocusCalendar({
              start: promo.calendarDate === today ? null : promo.calendarDate,
            });
          }
          break;
        case "add_occurrence_note":
          if (promo.entityId !== undefined && promo.entryId !== undefined) {
            openOccurrenceNotePopover({
              taskId: promo.entityId,
              entryId: promo.entryId,
              ...(promo.initialNote !== undefined ? { initialNote: promo.initialNote } : {}),
            });
          }
          break;
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleUndo = async () => {
    setIsBusy(true);
    try {
      await undoLastAction();
    } finally {
      setIsBusy(false);
    }
  };

  const handleUndoNote = async () => {
    setIsBusy(true);
    try {
      setStatusOverride(null);
      await undoRefinementNote();
    } finally {
      setIsBusy(false);
    }
  };

  const hasSecondaryRow =
    hasDualUndo ||
    canSetDate ||
    canAddNote ||
    refinement.promotions.length > 0 ||
    isDatePickerOpen ||
    isNoteOpen;

  const undoAriaLabel =
    refinement.undoLabel !== null && refinement.undoLabel.trim() !== ""
      ? `Undo ${refinement.undoLabel}`
      : "Undo";

  const dualUndoSessionLabel =
    refinement.flipUndoLabel !== undefined &&
    refinement.flipUndoLabel !== null &&
    refinement.flipUndoLabel.trim() !== ""
      ? refinement.flipUndoLabel.trim()
      : refinement.undoLabel !== null && refinement.undoLabel.trim() !== ""
        ? /^undo\b/i.test(refinement.undoLabel.trim())
          ? refinement.undoLabel.trim()
          : `Undo ${refinement.undoLabel.trim()}`
        : "Undo";

  const showPrimaryUndo = refinement.canUndo && (!hasDualUndo || isNoteOpen);

  return (
    <div
      ref={containerRef}
      role="status"
      aria-live="polite"
      className={`${styles.container} ${isRefinementNoteFocused ? styles.containerNoteActive : ""}`}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onFocus={() => setIsFocusWithin(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setIsFocusWithin(false);
        }
      }}
    >
      <div className={styles.rowPrimary}>
        <p className={styles.summary}>{statusOverride?.text ?? refinement.summary}</p>
        <div className={styles.primaryActions}>
          {showPrimaryUndo && (
            <button
              type="button"
              className={styles.undoButton}
              aria-label={undoAriaLabel}
              title={undoAriaLabel}
              disabled={isBusy}
              onClick={() => {
                void handleUndo();
              }}
            >
              <Undo2 size={16} aria-hidden="true" />
              <span>Undo</span>
            </button>
          )}
          <button
            type="button"
            className={styles.dismissButton}
            aria-label="Dismiss"
            onClick={dismissRefinement}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      </div>

      {hasSecondaryRow && (
        <div className={styles.rowSecondary}>
          {isNoteOpen ? (
            <form
              className={styles.inlineForm}
              onSubmit={(event) => {
                void handleSaveNote(event);
              }}
            >
              <input
                ref={noteInputRef}
                type="text"
                className={styles.inlineInput}
                aria-label="Add a note"
                placeholder="Add a quick note…"
                value={noteDraft}
                onChange={(event) => setNoteDraft(event.target.value)}
                onFocus={() => setRefinementNoteFocused(true)}
                onBlur={() => setRefinementNoteFocused(false)}
              />
              <button
                type="submit"
                className={styles.promotionButton}
                disabled={isBusy || noteDraft.trim() === ""}
              >
                Save
              </button>
              <button type="button" className={styles.actionButton} onClick={closeNoteInput}>
                Cancel
              </button>
            </form>
          ) : (
            <>
              {hasDualUndo && (
                <>
                  <button
                    type="button"
                    className={styles.undoButton}
                    disabled={isBusy}
                    onClick={() => {
                      void handleUndoNote();
                    }}
                  >
                    <Undo2 size={15} aria-hidden="true" />
                    <span>Undo Note</span>
                  </button>
                  {refinement.canUndo && (
                    <button
                      type="button"
                      className={styles.actionButton}
                      disabled={isBusy}
                      onClick={() => {
                        void handleUndo();
                      }}
                    >
                      <Undo2 size={15} aria-hidden="true" />
                      <span>{dualUndoSessionLabel}</span>
                    </button>
                  )}
                </>
              )}

              {canSetDate && (
                <>
                  <button
                    type="button"
                    className={styles.actionButton}
                    disabled={isBusy}
                    onClick={() => {
                      void applyCheckInDate(addIsoDays(today, 2));
                    }}
                  >
                    +2d
                  </button>
                  <button
                    type="button"
                    className={styles.actionButton}
                    disabled={isBusy}
                    onClick={() => {
                      void applyCheckInDate(addIsoDays(today, 7));
                    }}
                  >
                    +1w
                  </button>
                  {isDatePickerOpen ? (
                    <>
                      <input
                        ref={dateInputRef}
                        type="date"
                        className={styles.dateInput}
                        aria-label="Pick check-in date"
                        value={pickedDate}
                        onChange={(event) => {
                          const next = event.target.value;
                          setPickedDate(next);
                          if (ISO_DATE_RE.test(next)) {
                            void applyCheckInDate(next);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className={styles.actionButton}
                        onClick={() => {
                          setIsDatePickerOpen(false);
                          setTimerRevision((prev) => prev + 1);
                        }}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className={styles.actionButton}
                      disabled={isBusy}
                      onClick={() => {
                        setIsDatePickerOpen(true);
                      }}
                    >
                      <Calendar size={15} aria-hidden="true" />
                      <span>Pick Date</span>
                    </button>
                  )}
                </>
              )}

              {canAddNote && (
                <button
                  type="button"
                  className={styles.actionButton}
                  disabled={isBusy}
                  onClick={() => {
                    setIsDatePickerOpen(false);
                    setIsNoteOpen(true);
                  }}
                >
                  <Plus size={15} aria-hidden="true" />
                  <span>{noteButtonLabel}</span>
                </button>
              )}

              {refinement.promotions.map((promo, index) => (
                <button
                  key={`${promo.kind}-${promo.entityId ?? promo.bundleId ?? "global"}-${index}`}
                  type="button"
                  className={styles.promotionButton}
                  disabled={isBusy}
                  onClick={() => {
                    void handlePromotion(promo);
                  }}
                >
                  {promo.label}
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

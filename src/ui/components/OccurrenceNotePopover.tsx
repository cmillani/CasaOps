import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type CasaOpsGraph, getEntityTitle } from "../../domain";
import { useDismissiblePopover } from "../hooks/useDismissiblePopover";
import styles from "./OccurrenceNotePopover.module.css";

interface OccurrenceNotePopoverProps {
  readonly isOpen: boolean;
  readonly taskTitle: string;
  readonly initialNote?: string;
  readonly onSave: (note: string | null) => Promise<boolean>;
  readonly onClose: () => void;
}

function OccurrenceNotePopover({
  isOpen,
  taskTitle,
  initialNote = "",
  onSave,
  onClose,
}: OccurrenceNotePopoverProps): React.JSX.Element | null {
  const headingId = useId();
  const helperId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState<string>(initialNote);
  const [isSaving, setIsSaving] = useState<boolean>(false);

  useEffect(() => {
    if (isOpen) {
      setDraft(initialNote);
      setIsSaving(false);
    }
  }, [isOpen, initialNote]);

  useEffect(() => {
    if (isOpen) {
      inputRef.current?.focus();
    }
  }, [isOpen]);

  useDismissiblePopover({
    isOpen,
    containerRef,
    portalContentRef: panelRef,
    onDismiss: onClose,
  });

  if (!isOpen) {
    return null;
  }

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving) {
      return;
    }
    setIsSaving(true);
    try {
      const trimmed = draft.trim();
      const saved = await onSave(trimmed.length > 0 ? trimmed : null);
      if (saved) {
        onClose();
      }
    } finally {
      setIsSaving(false);
    }
  };

  const dialog = (
    <div ref={containerRef} className={styles.backdrop}>
      <button
        type="button"
        className={styles.backdropScrim}
        aria-label="Close maintenance note dialog"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
      >
        <div className={styles.header}>
          <div className={styles.headerText}>
            <h3 id={headingId} className={styles.heading}>
              Add maintenance note
            </h3>
            <p className={styles.taskTitle} title={taskTitle}>
              {taskTitle}
            </p>
          </div>
          <button
            type="button"
            className={styles.closeButton}
            aria-label="Close maintenance note"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <form
          className={styles.form}
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          <textarea
            ref={inputRef}
            className={styles.textarea}
            aria-label="Maintenance note"
            aria-describedby={helperId}
            placeholder="e.g., Replaced with MERV 11 filter, cleaned intake grille…"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <p id={helperId} className={styles.helperTip}>
            Tip: Save reusable part specs in Description or Specs
          </p>
          <div className={styles.footer}>
            <button type="button" className={styles.cancelButton} onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className={styles.saveButton} disabled={isSaving}>
              Save note
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(dialog, document.body) : dialog;
}

export interface OccurrenceNotePopoverHostProps {
  readonly graph: CasaOpsGraph;
  readonly target: {
    readonly taskId: string;
    readonly entryId: string;
    readonly initialNote?: string;
  } | null;
  readonly onEditNote: (
    taskId: string,
    entryId: string,
    note: string | null,
  ) => Promise<{ readonly ok: boolean }>;
  readonly onClose: () => void;
}

export function OccurrenceNotePopoverHost({
  graph,
  target,
  onEditNote,
  onClose,
}: OccurrenceNotePopoverHostProps): React.JSX.Element | null {
  if (target === null) {
    return null;
  }
  const taskTitle = getEntityTitle(graph, target.taskId) ?? "Routine";
  return (
    <OccurrenceNotePopover
      isOpen
      taskTitle={taskTitle}
      initialNote={target.initialNote ?? ""}
      onSave={async (note) => {
        const res = await onEditNote(target.taskId, target.entryId, note);
        return res.ok;
      }}
      onClose={onClose}
    />
  );
}
